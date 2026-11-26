import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import pg from 'pg'
import { listPriceFreeFolioContracts, normalizeContractNumberForMatch, type PactaAttributionStatus } from '@trada/core-db'
import type { ExportDocumentSide, FolioManagedMasterDataResource } from '../../shared/types.js'
import { fetchCoreFolioCatalog, type CoreQueryable, type FolioConsumerCatalog } from '../coreFolioReader.js'
import { readDocumentEvidence } from '../documentEvidenceStorage.js'
import {
  buildFormDeskExportSyncPayload,
  ensurePactaExportSyncStorage,
  resolveSessionIdForExport,
  syncRecordedExportFileToPacta,
} from '../pactaExportSync.js'
import type {
  DocumentExportEvidence,
  PactaExportSyncRecord,
  PactaExportSyncUpsertInput,
  Repository,
} from '../repositoryContracts.js'

export class PactaBackfillError extends Error {
  constructor(public readonly code: string) {
    super(code)
  }
}

export interface PactaExportBackfillOptions {
  databasePath: string
  coreDatabaseUrl?: string
  corePool?: CoreQueryable
  since?: string
  days?: number
  all?: boolean
  apply?: boolean
  limit?: number
}

export interface PactaExportBackfillResult {
  mode: 'dry-run' | 'apply'
  database: string
  cutoffIso: string | null
  coreDatabaseConfigured: boolean
  totalFileRecords: number
  alreadySynced: number
  invalidEvidence: number
  wouldSync: number
  wouldMatchContracts: number
  wouldPendingAttribution: number
  synced: number
  matchedContracts: number
  pendingAttribution: number
  skipped: number
  failed: number
}

interface CandidateFileRow {
  exportId: string
  actorUserId: string
  requestFingerprint: string
  side: ExportDocumentSide
  deliveryIndex: number | null
  filename: string
  sha256: string
  createdAt: string
}

function assertCanonicalRegularSqliteFile(path: string): void {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new PactaBackfillError('DATABASE_MUST_BE_CANONICAL_REGULAR_FILE')
  }
  try {
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) {
      throw new PactaBackfillError('DATABASE_MUST_BE_CANONICAL_REGULAR_FILE')
    }
  } catch (error) {
    if (error instanceof PactaBackfillError) throw error
    throw new PactaBackfillError('DATABASE_MUST_BE_CANONICAL_REGULAR_FILE')
  }
}

function validateSqliteSchema(db: DatabaseSync): {
  hasSyncTable: boolean
  hasAliasTable: boolean
  hasWarehouseLinksTable: boolean
  hasUsersTable: boolean
} {
  for (const table of ['document_export_evidence', 'document_export_file_evidence']) {
    const row = db.prepare('select type from sqlite_schema where name = ?').get(table) as { type?: string } | undefined
    if (row?.type !== 'table') {
      throw new PactaBackfillError('FORMDESK_SCHEMA_NOT_READY')
    }
  }
  const hasTable = (name: string) =>
    (db.prepare('select type from sqlite_schema where name = ?').get(name) as { type?: string } | undefined)?.type === 'table'
  const integrity = db.prepare('pragma integrity_check').get() as { integrity_check?: string } | undefined
  if (integrity?.integrity_check !== 'ok') {
    throw new PactaBackfillError('DATABASE_INTEGRITY_FAILED')
  }
  return {
    hasSyncTable: hasTable('pacta_export_sync_records'),
    hasAliasTable: hasTable('legacy_folio_id_aliases'),
    hasWarehouseLinksTable: hasTable('warehouse_customer_links'),
    hasUsersTable: hasTable('users'),
  }
}

export function resolveBackfillCutoffIso(options: Pick<PactaExportBackfillOptions, 'since' | 'days' | 'all'>): string | null {
  if (options.all) return null
  if (options.since !== undefined) {
    const parsed = new Date(options.since)
    if (Number.isNaN(parsed.getTime())) {
      throw new PactaBackfillError('INVALID_SINCE_TIMESTAMP')
    }
    return parsed.toISOString()
  }
  const days = options.days ?? 90
  if (!Number.isFinite(days) || days <= 0) {
    throw new PactaBackfillError('INVALID_DAYS')
  }
  return new Date(Date.now() - days * 86_400_000).toISOString()
}

function createSqliteAdapter(
  db: DatabaseSync,
  flags: { hasSyncTable: boolean; hasAliasTable: boolean; hasWarehouseLinksTable: boolean; hasUsersTable: boolean },
  writable: boolean,
): Pick<
  Repository,
  | 'getPactaExportSyncRecord'
  | 'upsertPactaExportSyncRecord'
  | 'resolveLegacyFolioAlias'
  | 'listWarehouseCustomerLinks'
> & { lookupAuthUserId: (userId: string) => string | null } {
  const warehouseLinks = flags.hasWarehouseLinksTable
    ? Object.fromEntries(
        (
          db.prepare('select warehouse_id as warehouseId, customer_id as customerId from warehouse_customer_links').all() as Array<{
            warehouseId: string
            customerId: string
          }>
        ).map((row) => [row.warehouseId, row.customerId]),
      )
    : {}

  const authUsersById = new Map<string, string | null>()
  if (flags.hasUsersTable) {
    const cols = new Set(
      (db.prepare('pragma table_info(users)').all() as Array<{ name: string }>).map((row) => row.name),
    )
    if (cols.has('auth_user_id')) {
      for (const row of db.prepare('select id, auth_user_id as authUserId from users').all() as Array<{
        id: string
        authUserId: string | null
      }>) {
        authUsersById.set(row.id, row.authUserId ?? null)
      }
    }
  }

  return {
    lookupAuthUserId(userId: string) {
      return authUsersById.get(userId) ?? null
    },
    resolveLegacyFolioAlias(resourceType: FolioManagedMasterDataResource, legacySourceId: string) {
      if (!flags.hasAliasTable) return null
      const row = db
        .prepare(
          'select folio_record_id as folioRecordId from legacy_folio_id_aliases where resource_type = ? and legacy_source_id = ?',
        )
        .get(resourceType, legacySourceId) as { folioRecordId?: string } | undefined
      return row?.folioRecordId ?? null
    },
    listWarehouseCustomerLinks() {
      return warehouseLinks
    },
    getPactaExportSyncRecord(exportId: string, side: ExportDocumentSide, deliveryIndex: number | null) {
      if (!flags.hasSyncTable) return undefined
      const row = db
        .prepare(
          `select
             export_id as exportId,
             side,
             delivery_index as rawDeliveryIndex,
             session_id as sessionId,
             file_name as fileName,
             sha256,
             actor_user_id as actorUserId,
             actor_auth_user_id as actorAuthUserId,
             status,
             attempt_count as attemptCount,
             last_attempt_at as lastAttemptAt,
             synced_at as syncedAt,
             last_error as lastError,
             dispatch_batch_id as dispatchBatchId,
             batch_code as batchCode,
             export_revision as exportRevision,
             attribution_status as attributionStatus,
             attribution_reason as attributionReason,
             created_at as createdAt,
             updated_at as updatedAt
           from pacta_export_sync_records
           where export_id = ? and side = ? and delivery_index = ?`,
        )
        .get(exportId, side, deliveryIndex ?? -1) as
        | (Omit<PactaExportSyncRecord, 'deliveryIndex' | 'attributionStatus'> & {
            rawDeliveryIndex: number
            attributionStatus: string | null
          })
        | undefined
      if (!row) return undefined
      return {
        ...row,
        deliveryIndex: row.rawDeliveryIndex < 0 ? null : row.rawDeliveryIndex,
        attributionStatus: (row.attributionStatus as PactaAttributionStatus | null) ?? null,
      }
    },
    upsertPactaExportSyncRecord(input: PactaExportSyncUpsertInput) {
      if (!writable || !flags.hasSyncTable) {
        throw new PactaBackfillError('BACKFILL_READ_ONLY_WRITE_ATTEMPT')
      }
      const now = new Date().toISOString()
      const increment = input.attemptIncrement ?? 0
      db.prepare(
        `insert into pacta_export_sync_records (
           export_id, side, delivery_index, session_id, file_name, sha256,
           actor_user_id, actor_auth_user_id, status, attempt_count,
           last_attempt_at, synced_at, last_error, dispatch_batch_id, batch_code,
           export_revision, attribution_status, attribution_reason, created_at, updated_at
         ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(export_id, side, delivery_index) do update set
           session_id = excluded.session_id,
           file_name = excluded.file_name,
           sha256 = coalesce(excluded.sha256, pacta_export_sync_records.sha256),
           actor_auth_user_id = coalesce(excluded.actor_auth_user_id, pacta_export_sync_records.actor_auth_user_id),
           status = excluded.status,
           attempt_count = pacta_export_sync_records.attempt_count + ?,
           last_attempt_at = excluded.last_attempt_at,
           synced_at = coalesce(excluded.synced_at, pacta_export_sync_records.synced_at),
           last_error = excluded.last_error,
           dispatch_batch_id = coalesce(excluded.dispatch_batch_id, pacta_export_sync_records.dispatch_batch_id),
           batch_code = coalesce(excluded.batch_code, pacta_export_sync_records.batch_code),
           export_revision = coalesce(excluded.export_revision, pacta_export_sync_records.export_revision),
           attribution_status = coalesce(excluded.attribution_status, pacta_export_sync_records.attribution_status),
           attribution_reason = excluded.attribution_reason,
           updated_at = excluded.updated_at`,
      ).run(
        input.exportId,
        input.side,
        input.deliveryIndex ?? -1,
        input.sessionId,
        input.fileName,
        input.sha256,
        input.actorUserId,
        input.actorAuthUserId,
        input.status,
        increment,
        input.lastAttemptAt,
        input.syncedAt,
        input.lastError,
        input.dispatchBatchId ?? null,
        input.batchCode ?? null,
        input.exportRevision ?? null,
        input.attributionStatus ?? null,
        input.attributionReason ?? null,
        now,
        now,
        increment,
      )
      return this.getPactaExportSyncRecord(input.exportId, input.side, input.deliveryIndex)!
    },
  }
}

export async function runPactaExportBackfill(
  options: PactaExportBackfillOptions,
): Promise<PactaExportBackfillResult> {
  const apply = Boolean(options.apply)
  assertCanonicalRegularSqliteFile(options.databasePath)
  const cutoffIso = resolveBackfillCutoffIso(options)
  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit <= 0)) {
    throw new PactaBackfillError('INVALID_LIMIT')
  }

  let ownPool: pg.Pool | undefined
  const corePool =
    options.corePool ??
    (options.coreDatabaseUrl ? (ownPool = new pg.Pool({ connectionString: options.coreDatabaseUrl })) : undefined)

  if (apply && !corePool) {
    throw new PactaBackfillError('CORE_DATABASE_REQUIRED_FOR_APPLY')
  }

  const db = new DatabaseSync(options.databasePath, { readOnly: !apply })
  db.exec('pragma foreign_keys = on; pragma busy_timeout = 5000')

  try {
    const schemaFlags = validateSqliteSchema(db)
    if (apply && !schemaFlags.hasSyncTable) {
      ensurePactaExportSyncStorage(db)
      schemaFlags.hasSyncTable = true
    }

    const adapter = createSqliteAdapter(db, schemaFlags, apply)

    const limitSql = options.limit !== undefined ? `limit ${options.limit}` : ''
    const whereClause = cutoffIso ? 'where e.created_at >= ?' : ''
    const querySql = `
      select
        f.export_id as exportId,
        e.actor_user_id as actorUserId,
        e.request_fingerprint as requestFingerprint,
        f.side as side,
        f.delivery_index as deliveryIndex,
        f.filename as filename,
        f.sha256 as sha256,
        e.created_at as createdAt
      from document_export_file_evidence f
      join document_export_evidence e on e.export_id = f.export_id
      ${whereClause}
      order by e.created_at asc, f.export_id asc, case when f.side = 'pickup' then 0 else 1 end asc, coalesce(f.delivery_index, -1) asc
      ${limitSql}
    `
    const rows = (
      cutoffIso ? db.prepare(querySql).all(cutoffIso) : db.prepare(querySql).all()
    ) as unknown as CandidateFileRow[]

    let catalog: FolioConsumerCatalog | undefined
    const existingRemoteDocs = new Set<string>()
    let activeContractNumbers: Set<string> | undefined

    if (corePool) {
      catalog = await fetchCoreFolioCatalog(corePool, adapter as unknown as Repository)
      const remoteDocRows = await corePool
        .query<{ export_id: string; side: string; sha256: string | null }>(
          `select export_id, side, sha256 from pacta.dispatch_documents`,
        )
        .then((res) => res.rows)
        .catch(() => [] as Array<{ export_id: string; side: string; sha256: string | null }>)
      for (const doc of remoteDocRows) {
        existingRemoteDocs.add(`${doc.export_id}:${doc.side}:${doc.sha256 ?? ''}`)
      }
      if (!apply) {
        const contracts = await listPriceFreeFolioContracts(corePool, { status: 'active' }).catch(() => [])
        activeContractNumbers = new Set(
          contracts
            .flatMap((c) => [c.originalContractNumber, c.code])
            .map((value) => normalizeContractNumberForMatch(value))
            .filter(Boolean),
        )
      }
    }

    const evidenceCache = new Map<string, DocumentExportEvidence | null>()
    const loadEvidence = (row: CandidateFileRow): DocumentExportEvidence | null => {
      if (evidenceCache.has(row.exportId)) return evidenceCache.get(row.exportId)!
      try {
        const loaded =
          readDocumentEvidence(db, row.exportId, {
            actorUserId: row.actorUserId,
            requestFingerprint: row.requestFingerprint,
            assertCurrentAccess: () => {},
          }) ?? null
        evidenceCache.set(row.exportId, loaded)
        return loaded
      } catch {
        evidenceCache.set(row.exportId, null)
        return null
      }
    }

    let alreadySynced = 0
    let invalidEvidence = 0
    let wouldSync = 0
    let wouldMatchContracts = 0
    let wouldPendingAttribution = 0
    let synced = 0
    let matchedContracts = 0
    let pendingAttribution = 0
    let skipped = 0
    let failed = 0

    for (const row of rows) {
      const localRecord = adapter.getPactaExportSyncRecord(row.exportId, row.side, row.deliveryIndex)
      if (localRecord?.status === 'synced' && (!row.sha256 || localRecord.sha256 === row.sha256)) {
        alreadySynced++
        continue
      }

      const remoteDocKey = `${row.exportId}:${row.side}:${row.sha256 ?? ''}`
      if (existingRemoteDocs.has(remoteDocKey)) {
        const evidence = loadEvidence(row)
        if (apply && evidence) {
          const now = new Date().toISOString()
          adapter.upsertPactaExportSyncRecord({
            exportId: row.exportId,
            side: row.side,
            deliveryIndex: row.deliveryIndex,
            sessionId: resolveSessionIdForExport(evidence),
            fileName: row.filename,
            sha256: row.sha256,
            actorUserId: row.actorUserId,
            actorAuthUserId: adapter.lookupAuthUserId(row.actorUserId),
            status: 'synced',
            attemptIncrement: 0,
            lastAttemptAt: now,
            syncedAt: now,
            lastError: null,
          })
        }
        alreadySynced++
        continue
      }

      const evidence = loadEvidence(row)
      if (!evidence) {
        invalidEvidence++
        continue
      }

      if (!apply) {
        if (!catalog) {
          wouldSync++
          continue
        }
        const built = buildFormDeskExportSyncPayload({
          catalog,
          repository: adapter,
          evidence,
          side: row.side,
          fileName: row.filename,
          sha256: row.sha256,
          actorAuthUserId: adapter.lookupAuthUserId(row.actorUserId),
        })
        if (!built.payload) {
          skipped++
          continue
        }
        wouldSync++
        const upNorm = normalizeContractNumberForMatch(built.payload.rawUpstreamContractNumber)
        const downNorm = normalizeContractNumberForMatch(built.payload.rawDownstreamContractNumber)
        const hasContractInput = Boolean(upNorm || downNorm)
        const matched =
          hasContractInput &&
          activeContractNumbers &&
          (!upNorm || activeContractNumbers.has(upNorm)) &&
          (!downNorm || activeContractNumbers.has(downNorm))
        if (matched) wouldMatchContracts++
        else wouldPendingAttribution++
        continue
      }

      const outcome = await syncRecordedExportFileToPacta({
        repository: adapter,
        corePool,
        exportId: row.exportId,
        side: row.side,
        deliveryIndex: row.deliveryIndex,
        evidence,
        fileName: row.filename,
        sha256: row.sha256,
        actorAuthUserId: adapter.lookupAuthUserId(row.actorUserId),
        coreCatalog: catalog,
      })
      if (outcome.status === 'synced') {
        synced++
        existingRemoteDocs.add(remoteDocKey)
        if (outcome.attributionStatus === 'matched') matchedContracts++
        else pendingAttribution++
      } else if (outcome.status === 'skipped') {
        skipped++
      } else {
        failed++
      }
    }

    return {
      mode: apply ? 'apply' : 'dry-run',
      database: options.databasePath,
      cutoffIso,
      coreDatabaseConfigured: Boolean(corePool),
      totalFileRecords: rows.length,
      alreadySynced,
      invalidEvidence,
      wouldSync,
      wouldMatchContracts,
      wouldPendingAttribution,
      synced,
      matchedContracts,
      pendingAttribution,
      skipped,
      failed,
    }
  } finally {
    db.close()
    await ownPool?.end().catch(() => {})
  }
}
