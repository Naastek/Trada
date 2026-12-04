import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Pool, QueryResultRow } from 'pg'
import {
  inspectBusinessCostFinanceLock,
  safeCoreTableColumns,
  safeCoreTableExists,
} from './businessCosts.js'
import { matchContractByRef } from './contractRef.js'
import {
  getFolioContract,
  upsertFolioFile,
  type FolioContract,
  type FolioFileRecord,
  type UpsertFolioFileInput,
} from './contracts.js'
import { acquireAdvisoryXactLock, type Queryable } from './sequences.js'

export type ContractReferenceBlockerCategory =
  | 'child_contracts'
  | 'pacta_allocations'
  | 'pacta_pending_unique_ref'
  | 'pacta_invoice_submissions'
  | 'deal_grouped'
  | 'contract_links'
  | 'executions'
  | 'settlements'
  | 'ar_ap_finance'
  | 'other_costs'
  | 'legal_events_or_amounts'
  | 'revisions_or_price_history'

export interface ContractReferenceItem {
  code?: string
  title?: string
  status?: string
  customerGroupId?: string | null
  ownerAuthUserId?: string | null
}

export interface RawContractReferenceBlocker {
  category: ContractReferenceBlockerCategory
  label: string
  count: number
  summary: string
  references: ContractReferenceItem[]
}

export interface RedactedContractReferenceBlocker {
  category: ContractReferenceBlockerCategory
  label: string
  count: number
  summary: string
  references: Array<{
    code?: string
    title?: string
    status?: string
  }>
  redactedCount: number
}

export interface ContractReferenceInspection {
  deletable: boolean
  blockers: RawContractReferenceBlocker[]
}

export interface DownstreamViewerScope {
  isPlatformAdmin: boolean
  pacta: {
    allowed: boolean
    canReadFulfillment: boolean
    allCustomerGroups: boolean
    customerGroupIds: string[]
  }
  richer: {
    allowed: boolean
    globalScope: boolean
    visibleOwnerAuthUserIds: string[]
  }
}

export type SoftDeleteFolioContractResult =
  | { outcome: 'not_found' }
  | { outcome: 'expired' }
  | { outcome: 'version_conflict' }
  | { outcome: 'blocked'; blockers: RawContractReferenceBlocker[] }
  | {
      outcome: 'already_deleted'
      contract: FolioContract
      deletedAt: string
      purgeAt: string
    }
  | {
      outcome: 'deleted'
      contract: FolioContract
      deletedAt: string
      purgeAt: string
    }

export type RestoreFolioContractResult =
  | { outcome: 'not_found' }
  | { outcome: 'expired' }
  | { outcome: 'already_restored'; contract: FolioContract }
  | { outcome: 'restored'; contract: FolioContract }

export interface SaveAndUpsertFolioFileInput extends UpsertFolioFileInput {
  bytes: Buffer
  storageDir: string
  mirrorStorageDirs?: string[]
}

export interface FileCleanupConsumeResult {
  processed: number
  deletedFiles: number
  cancelledJobs: number
  failed: number
}

export interface PurgeExpiredContractsResult {
  scanned: number
  purged: number
  skippedBlocked: number
  skippedChanged: number
  enqueuedFiles: number
}

export type PurgeSingleContractResult =
  | { outcome: 'not_found' }
  | { outcome: 'not_deleted' }
  | { outcome: 'not_expired' }
  | { outcome: 'blocked'; blockers: RawContractReferenceBlocker[] }
  | { outcome: 'purged'; enqueuedFiles: number }

export interface PurgeDeletedContractsBatchResult {
  requested: number
  purged: number
  skippedBlocked: number
  skippedChanged: number
  enqueuedFiles: number
}

function isPoolLike(client: Queryable): client is Pool {
  return typeof (client as Pool).connect === 'function'
}

async function withOptionalTransaction<T>(
  poolOrClient: Queryable,
  fn: (client: Queryable) => Promise<T>,
): Promise<T> {
  if (!isPoolLike(poolOrClient)) {
    return fn(poolOrClient)
  }
  const client = await poolOrClient.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return new Date().toISOString()
}

async function hasTable(client: Queryable, schema: string, tableName: string): Promise<boolean> {
  try {
    const res = await client.query<QueryResultRow & { exists: boolean }>(
      `SELECT to_regclass($1) IS NOT NULL AS exists`,
      [`${schema}.${tableName}`],
    )
    return Boolean(res.rows[0]?.exists)
  } catch {
    return client
      .query(`SELECT 1 FROM ${schema}.${tableName} LIMIT 0`)
      .then(() => true)
      .catch(() => false)
  }
}

function resolveSafeFilePath(storageDir: string, relativeKey: string): string | null {
  const trimmed = relativeKey.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  const root = path.resolve(storageDir)
  const target = path.resolve(root, trimmed)
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    return null
  }
  return target
}

function writeFileAtomic(storageDir: string, storageKey: string, bytes: Buffer): void {
  const targetPath = resolveSafeFilePath(storageDir, storageKey)
  if (!targetPath) {
    throw new Error(`Invalid storage key path: ${storageKey}`)
  }
  const dir = path.dirname(targetPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.tmp-${randomUUID()}`)
  writeFileSync(tmpPath, bytes)
  renameSync(tmpPath, targetPath)
}

function safeUnlinkFile(storageDir: string, storageKey: string): boolean {
  const targetPath = resolveSafeFilePath(storageDir, storageKey)
  if (!targetPath) return false
  try {
    unlinkSync(targetPath)
    return true
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') return false
    throw error
  }
}

/**
 * Acquires deterministic, lexicographically ordered transaction-scoped advisory locks
 * covering a file's SHA-256, basename, and full storage key. Prevents upload/cleanup races.
 */
export async function acquireFileStorageLocks(
  client: Queryable,
  storageKey: string,
  sha256?: string | null,
): Promise<void> {
  const keys = new Set<string>()
  const normalizedSha = sha256?.trim()
  if (normalizedSha) {
    keys.add(`folio:file-sha256:${normalizedSha}`)
  }
  const trimmedKey = storageKey.trim()
  if (trimmedKey) {
    const baseName = path.basename(trimmedKey)
    if (baseName) {
      keys.add(`folio:file-base:${baseName}`)
    }
    if (trimmedKey.includes('/') || trimmedKey.includes('\\')) {
      keys.add(`folio:file-key:${trimmedKey}`)
    }
  }
  for (const key of [...keys].sort()) {
    await acquireAdvisoryXactLock(client, key)
  }
}

/**
 * Unified, concurrency-safe file upload & metadata upsert across Folio, Pacta, and Richer.
 * Holds file advisory locks while revoking pending cleanup jobs, atomically writing bytes
 * to disk (including mirror directories), and upserting `folio.files`.
 */
export async function saveAndUpsertFolioFile(
  poolOrClient: Queryable,
  input: SaveAndUpsertFolioFileInput,
): Promise<FolioFileRecord> {
  return withOptionalTransaction(poolOrClient, async (client) => {
    const baseName = path.basename(input.storageKey)
    await acquireFileStorageLocks(client, input.storageKey, input.sha256)

    // Revoke any pending cleanup job for this key/basename/sha256 before writing disk.
    await client.query(
      `DELETE FROM folio.file_cleanup_jobs
       WHERE storage_key = $1 OR base_name = $2 OR sha256 = $3`,
      [input.storageKey, baseName, input.sha256],
    )

    const dirs = [input.storageDir, ...(input.mirrorStorageDirs ?? [])].filter(Boolean)
    const uniqueDirs = [...new Set(dirs.map((d) => path.resolve(d)))]
    for (const dir of uniqueDirs) {
      writeFileAtomic(dir, input.storageKey, input.bytes)
    }

    const record = await upsertFolioFile(client, {
      id: input.id,
      fileName: input.fileName,
      mimeType: input.mimeType,
      byteSize: input.byteSize,
      sha256: input.sha256,
      storageKey: input.storageKey,
      ownerAuthUserId: input.ownerAuthUserId,
      assetPurpose: input.assetPurpose,
    })

    // If dedup reused an existing row whose storageKey differs (e.g. legacy extension/path),
    // ensure that storageKey is also written on disk and cleared from cleanup jobs.
    if (record.storageKey !== input.storageKey) {
      await acquireFileStorageLocks(client, record.storageKey, record.sha256)
      await client.query(
        `DELETE FROM folio.file_cleanup_jobs
         WHERE storage_key = $1 OR base_name = $2 OR sha256 = $3`,
        [record.storageKey, path.basename(record.storageKey), record.sha256],
      )
      for (const dir of uniqueDirs) {
        writeFileAtomic(dir, record.storageKey, input.bytes)
      }
    }

    return record
  })
}

export async function enqueueFileCleanupJob(
  client: Queryable,
  storageKey: string,
  sha256: string,
  artifactKind: 'folio_shared' | 'pacta_export_pdf' = 'folio_shared',
): Promise<void> {
  const trimmedKey = storageKey.trim()
  if (!trimmedKey) return
  const baseName = path.basename(trimmedKey)
  const jobId = randomUUID()
  const folioCleaned = artifactKind === 'pacta_export_pdf'
  const richerCleaned = artifactKind === 'pacta_export_pdf'
  await client.query(
    `INSERT INTO folio.file_cleanup_jobs (
       job_id, storage_key, base_name, sha256, artifact_kind,
       folio_cleaned, pacta_cleaned, richer_cleaned, attempts, last_error, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, false, $7, 0, '', now(), now())
     ON CONFLICT (storage_key) DO UPDATE
       SET job_id = EXCLUDED.job_id,
           base_name = EXCLUDED.base_name,
           sha256 = EXCLUDED.sha256,
           artifact_kind = EXCLUDED.artifact_kind,
           folio_cleaned = EXCLUDED.folio_cleaned,
           pacta_cleaned = false,
           richer_cleaned = EXCLUDED.richer_cleaned,
           attempts = 0,
           last_error = '',
           updated_at = now()`,
    [jobId, trimmedKey, baseName, sha256.trim(), artifactKind, folioCleaned, richerCleaned],
  )
}

async function countLiveFileReferencesForCleanup(
  client: Queryable,
  storageKey: string,
  baseName: string,
  sha256: string,
  artifactKind: 'folio_shared' | 'pacta_export_pdf' = 'folio_shared',
): Promise<number> {
  if (artifactKind === 'pacta_export_pdf') {
    if (await hasTable(client, 'pacta', 'dispatch_documents')) {
      const docRows = await client.query<QueryResultRow & { cnt: string | number }>(
        `SELECT count(*) AS cnt
         FROM pacta.dispatch_documents
         WHERE storage_key = $1`,
        [storageKey],
      )
      return Number(docRows.rows[0]?.cnt ?? 0)
    }
    return 0
  }

  let total = 0

  const folioFileRows = await client.query<QueryResultRow & { cnt: string | number }>(
    `SELECT count(*) AS cnt
     FROM folio.files
     WHERE storage_key = $1
        OR storage_key = $2
        OR storage_key LIKE '%/' || $2
        OR ($3 <> '' AND sha256 = $3)`,
    [storageKey, baseName, sha256],
  )
  total += Number(folioFileRows.rows[0]?.cnt ?? 0)
  if (total > 0) return total

  if (await hasTable(client, 'public', 'documents')) {
    const docRows = await client.query<QueryResultRow & { cnt: string | number }>(
      `SELECT count(*) AS cnt
       FROM public.documents
       WHERE storage_key = $1
          OR storage_key = $2
          OR storage_key LIKE '%/' || $2
          OR ($3 <> '' AND sha256 = $3)`,
      [storageKey, baseName, sha256],
    )
    total += Number(docRows.rows[0]?.cnt ?? 0)
    if (total > 0) return total
  }

  if (await hasTable(client, 'public', 'input_draft_attachments')) {
    const draftRows = await client.query<QueryResultRow & { cnt: string | number }>(
      `SELECT count(*) AS cnt
       FROM public.input_draft_attachments
       WHERE storage_key = $1
          OR storage_key = $2
          OR storage_key LIKE '%/' || $2`,
      [storageKey, baseName],
    )
    total += Number(draftRows.rows[0]?.cnt ?? 0)
    if (total > 0) return total
  }

  // Protect AR/AP invoice submissions, invoices, and payment slips from orphan file cleanup.
  if (await hasTable(client, 'pacta', 'invoice_submissions')) {
    const subRows = await client
      .query<QueryResultRow & { cnt: string | number }>(
        `SELECT count(*) AS cnt
         FROM pacta.invoice_submissions s
         JOIN folio.files f ON f.id = s.folio_file_id
         WHERE f.storage_key = $1
            OR f.storage_key = $2
            OR f.storage_key LIKE '%/' || $2
            OR ($3 <> '' AND s.file_sha256 = $3)`,
        [storageKey, baseName, sha256],
      )
      .catch(() => ({ rows: [{ cnt: 0 }] }))
    total += Number(subRows.rows[0]?.cnt ?? 0)
    if (total > 0) return total
  }

  if (await hasTable(client, 'public', 'ar_ap_invoices')) {
    const invRows = await client
      .query<QueryResultRow & { cnt: string | number }>(
        `SELECT count(*) AS cnt
         FROM public.ar_ap_invoices i
         JOIN folio.files f ON f.id = i.folio_file_id
         WHERE f.storage_key = $1
            OR f.storage_key = $2
            OR f.storage_key LIKE '%/' || $2
            OR ($3 <> '' AND f.sha256 = $3)`,
        [storageKey, baseName, sha256],
      )
      .catch(() => ({ rows: [{ cnt: 0 }] }))
    total += Number(invRows.rows[0]?.cnt ?? 0)
    if (total > 0) return total
  }

  if (await hasTable(client, 'public', 'ar_ap_payments')) {
    const payRows = await client
      .query<QueryResultRow & { cnt: string | number }>(
        `SELECT count(*) AS cnt
         FROM public.ar_ap_payments p
         JOIN folio.files f ON f.id = p.folio_file_id
         WHERE f.storage_key = $1
            OR f.storage_key = $2
            OR f.storage_key LIKE '%/' || $2
            OR ($3 <> '' AND f.sha256 = $3)`,
        [storageKey, baseName, sha256],
      )
      .catch(() => ({ rows: [{ cnt: 0 }] }))
    total += Number(payRows.rows[0]?.cnt ?? 0)
  }

  return total
}

/**
 * Per-app consumer for `folio.file_cleanup_jobs`.
 * For each pending job, acquires file advisory locks, locks `job_id`, re-verifies 0 live
 * references across all apps, and only then unlinks disk files in this app's `storageDir`.
 */
export async function consumeAppFileCleanupJobs(
  poolOrClient: Queryable,
  options: {
    app: 'folio' | 'pacta' | 'richer'
    storageDir: string
    limit?: number
  },
): Promise<FileCleanupConsumeResult> {
  const column =
    options.app === 'folio'
      ? 'folio_cleaned'
      : options.app === 'pacta'
        ? 'pacta_cleaned'
        : 'richer_cleaned'
  const limit = Math.max(1, Math.min(200, options.limit ?? 50))

  const result: FileCleanupConsumeResult = {
    processed: 0,
    deletedFiles: 0,
    cancelledJobs: 0,
    failed: 0,
  }

  const candidates = (
    await poolOrClient.query<
      QueryResultRow & {
        job_id: string
        storage_key: string
        base_name: string
        sha256: string
      }
    >(
      `SELECT job_id, storage_key, base_name, sha256
       FROM folio.file_cleanup_jobs
       WHERE ${column} = false
       ORDER BY created_at ASC
       LIMIT $1`,
      [limit],
    )
  ).rows

  for (const candidate of candidates) {
    result.processed += 1
    try {
      const outcome = await withOptionalTransaction(poolOrClient, async (client) => {
        await acquireFileStorageLocks(client, candidate.storage_key, candidate.sha256)

        const locked = (
          await client.query<
            QueryResultRow & {
              job_id: string
              storage_key: string
              base_name: string
              sha256: string
              artifact_kind?: string | null
              folio_cleaned: boolean
              pacta_cleaned: boolean
              richer_cleaned: boolean
            }
          >(`SELECT * FROM folio.file_cleanup_jobs WHERE job_id = $1 FOR UPDATE`, [candidate.job_id])
        ).rows[0]

        if (!locked) {
          return 'revoked' as const
        }
        if (locked[column]) {
          return 'already_cleaned' as const
        }

        const artifactKind =
          locked.artifact_kind === 'pacta_export_pdf' ? ('pacta_export_pdf' as const) : ('folio_shared' as const)
        const liveRefs = await countLiveFileReferencesForCleanup(
          client,
          locked.storage_key,
          locked.base_name,
          locked.sha256,
          artifactKind,
        )
        if (liveRefs > 0) {
          await client.query(`DELETE FROM folio.file_cleanup_jobs WHERE job_id = $1`, [locked.job_id])
          return 'cancelled' as const
        }

        let removed = false
        if (artifactKind === 'pacta_export_pdf') {
          const exportsRoot = path.resolve(options.storageDir, 'exports')
          const resolved = resolveSafeFilePath(options.storageDir, locked.storage_key)
          if (resolved && (resolved === exportsRoot || resolved.startsWith(`${exportsRoot}${path.sep}`))) {
            if (safeUnlinkFile(options.storageDir, locked.storage_key)) {
              removed = true
            }
          }
        } else {
          if (safeUnlinkFile(options.storageDir, locked.storage_key)) {
            removed = true
          }
          if (locked.base_name && locked.base_name !== locked.storage_key) {
            if (safeUnlinkFile(options.storageDir, locked.base_name)) {
              removed = true
            }
          }
        }

        const updated = (
          await client.query<
            QueryResultRow & {
              folio_cleaned: boolean
              pacta_cleaned: boolean
              richer_cleaned: boolean
            }
          >(
            `UPDATE folio.file_cleanup_jobs
             SET ${column} = true, updated_at = now()
             WHERE job_id = $1
             RETURNING folio_cleaned, pacta_cleaned, richer_cleaned`,
            [locked.job_id],
          )
        ).rows[0]

        if (updated?.folio_cleaned && updated?.pacta_cleaned && updated?.richer_cleaned) {
          await client.query(`DELETE FROM folio.file_cleanup_jobs WHERE job_id = $1`, [locked.job_id])
        }

        return removed ? ('deleted' as const) : ('cleaned_missing' as const)
      })

      if (outcome === 'cancelled') {
        result.cancelledJobs += 1
      } else if (outcome === 'deleted') {
        result.deletedFiles += 1
      }
    } catch (error: unknown) {
      result.failed += 1
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500)
      await poolOrClient
        .query(
          `UPDATE folio.file_cleanup_jobs
           SET attempts = attempts + 1, last_error = $2, updated_at = now()
           WHERE job_id = $1`,
          [candidate.job_id, message],
        )
        .catch(() => {})
    }
  }

  return result
}

function formatChildStatusLabel(status: string, isExpired: boolean): string {
  if (status === 'active') return '正常'
  if (status === 'archived') return '归档'
  if (status === 'deleted') {
    return isExpired ? '已满 30 天待自动清理' : '已删除（回收站可恢复期内）'
  }
  return status
}

/**
 * Authoritative cross-app reference check for a Folio contract (minimal mode: no finance blocks).
 * Only blocks deletion when active (non-deleted) child contracts or active (non-deleted, non-cancelled)
 * Pacta dispatch batches still reference this contract.
 * Never queries or exposes prices, unit prices, contract amounts, costs, or profit.
 */
export async function inspectFolioContractReferences(
  client: Queryable,
  contractId: string,
): Promise<ContractReferenceInspection> {
  const blockers: RawContractReferenceBlocker[] = []

  // 1. child_contracts (only active/archived children; recycled child contracts no longer block)
  const childRows = (
    await client.query<
      QueryResultRow & {
        id: string
        code: string
        title: string
        status: string
        is_expired: boolean | null
      }
    >(
      `SELECT id, code, title, status,
              (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
       FROM folio.contracts
       WHERE parent_contract_id = $1
         AND status <> 'deleted'
       ORDER BY code ASC`,
      [contractId],
    )
  ).rows
  if (childRows.length > 0) {
    blockers.push({
      category: 'child_contracts',
      label: '前序合同关联',
      count: childRows.length,
      summary: `被 ${childRows.length} 份生效/归档合同选作前序合同，请先删除或修改子合同的前序关联`,
      references: childRows.map((row) => ({
        code: row.code,
        title: row.title,
        status: formatChildStatusLabel(row.status, Boolean(row.is_expired)),
      })),
    })
  }

  // 2. pacta_allocations (only active, non-deleted, non-cancelled batches)
  const allocatedBatchIds = new Set<string>()
  if (await hasTable(client, 'pacta', 'contract_allocations')) {
    const allocRows = (
      await client.query<
        QueryResultRow & {
          batch_id: string
          batch_code: string
          customer_group_id: string | null
          fulfillment_status: string
          allocation_status: string
        }
      >(
        `SELECT db.id AS batch_id,
                db.code AS batch_code,
                db.customer_group_id,
                db.fulfillment_status,
                ca.allocation_status
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE ca.folio_contract_id = $1
           AND db.deleted_at IS NULL
           AND db.fulfillment_status <> 'cancelled'
           AND ca.allocation_status <> 'cancelled'
         ORDER BY db.code ASC`,
        [contractId],
      )
    ).rows

    if (allocRows.length > 0) {
      const batchMap = new Map<string, { code: string; customerGroupId: string | null }>()
      for (const row of allocRows) {
        allocatedBatchIds.add(row.batch_id)
        if (!batchMap.has(row.batch_id)) {
          batchMap.set(row.batch_id, {
            code: row.batch_code,
            customerGroupId: row.customer_group_id ?? null,
          })
        }
      }
      const batches = [...batchMap.values()]
      blockers.push({
        category: 'pacta_allocations',
        label: 'Pacta 活跃订单',
        count: batches.length,
        summary: `当前关联 ${batches.length} 笔未删除订单，请先在订单管理将关联订单移入回收站后再删除本合同`,
        references: batches.slice(0, 20).map((b) => ({
          code: b.code,
          status: '有效',
          customerGroupId: b.customerGroupId,
        })),
      })
    }

    // 3. pacta_pending_unique_ref (only active, non-deleted, non-cancelled batches)
    const allRawBatchRows = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string
          customer_group_id: string | null
          attribution_status: string
          fulfillment_status: string
          raw_upstream_contract_number: string | null
          raw_downstream_contract_number: string | null
        }
      >(
        `SELECT db.id,
                db.code,
                db.customer_group_id,
                db.attribution_status,
                db.fulfillment_status,
                db.raw_upstream_contract_number,
                db.raw_downstream_contract_number
         FROM pacta.dispatch_batches db
         WHERE db.deleted_at IS NULL
           AND db.fulfillment_status <> 'cancelled'
           AND (db.raw_upstream_contract_number IS NOT NULL
             OR db.raw_downstream_contract_number IS NOT NULL)
         ORDER BY db.code ASC`,
      )
    ).rows

    let rawBatchRows = allRawBatchRows
    const uncontractedCandidateIds = allRawBatchRows
      .filter((b) => b.attribution_status === 'uncontracted_confirmed')
      .map((b) => b.id)
    if (uncontractedCandidateIds.length > 0) {
      const ph = uncontractedCandidateIds.map((_, i) => `$${i + 1}`).join(', ')
      const withAlloc = new Set(
        (
          await client.query<QueryResultRow & { dispatch_batch_id: string }>(
            `SELECT DISTINCT fl.dispatch_batch_id
             FROM pacta.fulfillment_lines fl
             JOIN pacta.contract_allocations ca ON ca.fulfillment_line_id = fl.id
             WHERE fl.dispatch_batch_id IN (${ph})`,
            uncontractedCandidateIds,
          )
        ).rows.map((r) => r.dispatch_batch_id),
      )
      rawBatchRows = allRawBatchRows.filter(
        (b) => b.attribution_status !== 'uncontracted_confirmed' || withAlloc.has(b.id),
      )
    }

    if (rawBatchRows.length > 0) {
      const liveContracts = (
        await client.query<
          QueryResultRow & {
            id: string
            code: string
            title: string
            original_contract_number: string | null
            status: 'active' | 'archived'
          }
        >(
          `SELECT id, code, title, original_contract_number, status
           FROM folio.contracts
           WHERE status IN ('active', 'archived')`,
        )
      ).rows.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        originalContractNumber: r.original_contract_number,
        status: r.status,
      }))

      const uniqueMatches: Array<{ code: string; customerGroupId: string | null; status: string }> = []
      for (const batch of rawBatchRows) {
        if (allocatedBatchIds.has(batch.id)) continue
        const refs = [batch.raw_upstream_contract_number, batch.raw_downstream_contract_number].filter(
          (v): v is string => Boolean(v && v.trim()),
        )
        let matchedThis = false
        for (const rawRef of refs) {
          const match = matchContractByRef(liveContracts, rawRef)
          if (match.status === 'matched' && match.match?.id === contractId) {
            matchedThis = true
            break
          }
        }
        if (matchedThis) {
          uniqueMatches.push({
            code: batch.code,
            customerGroupId: batch.customer_group_id ?? null,
            status: '待归属/制单',
          })
        }
      }

      if (uniqueMatches.length > 0) {
        blockers.push({
          category: 'pacta_pending_unique_ref',
          label: '制单批次合同号引用',
          count: uniqueMatches.length,
          summary: `被 ${uniqueMatches.length} 笔待归属或制单批次填写为唯一匹配合同号，请先删除相关批次`,
          references: uniqueMatches.slice(0, 20),
        })
      }
    }
  }

  // 4. pacta_invoice_submissions referencing this contract
  if (await hasTable(client, 'pacta', 'invoice_submission_links')) {
    const subRows = (
      await client
        .query<QueryResultRow & { code: string; status: string; customer_group_id: string | null }>(
          `SELECT DISTINCT s.code, s.status, s.customer_group_id
           FROM pacta.invoice_submission_links l
           JOIN pacta.invoice_submissions s ON s.id = l.submission_id
           WHERE l.link_kind = 'folio_contract'
             AND l.target_id = $1
             AND s.is_active_submission = true
           ORDER BY s.code ASC`,
          [contractId],
        )
        .catch(() => ({ rows: [] as Array<{ code: string; status: string; customer_group_id: string | null }> }))
    ).rows
    if (subRows.length > 0) {
      blockers.push({
        category: 'pacta_invoice_submissions',
        label: '发票投递关联',
        count: subRows.length,
        summary: `当前有 ${subRows.length} 笔活跃发票投递单关联此合同，请先撤回或由财务处理后再删除`,
        references: subRows.slice(0, 20).map((r) => ({
          code: r.code,
          status: r.status === 'posted' ? '已入账' : '待财务核验',
          customerGroupId: r.customer_group_id,
        })),
      })
    }
  }

  // 5. Richer AR/AP contract-level advance invoices & prelinked payments
  if (await hasTable(client, 'public', 'legal_contracts')) {
    const legalContracts = (
      await client
        .query<QueryResultRow & { id: string; owner_auth_user_id: string | null }>(
          `SELECT id, owner_auth_user_id FROM public.legal_contracts WHERE folio_contract_id = $1`,
          [contractId],
        )
        .catch(() => ({ rows: [] as Array<{ id: string; owner_auth_user_id: string | null }> }))
    ).rows
    if (legalContracts.length > 0) {
      const lcIds = legalContracts.map((r) => r.id)
      const ownerByLc = new Map(legalContracts.map((r) => [r.id, r.owner_auth_user_id ?? null]))
      const ph = lcIds.map((_, i) => `$${i + 1}`).join(', ')
      const arApRefs: Array<{ code?: string; title?: string; status?: string; ownerAuthUserId?: string | null }> = []

      if (await hasTable(client, 'public', 'ar_ap_invoice_allocations')) {
        const invAllocs = (
          await client
            .query<QueryResultRow & { legal_contract_id: string; invoice_code: string; status: string }>(
              `SELECT DISTINCT a.legal_contract_id, i.code AS invoice_code, i.status
               FROM public.ar_ap_invoice_allocations a
               JOIN public.ar_ap_invoices i ON i.id = a.invoice_id
               WHERE a.legal_contract_id IN (${ph})
                 AND a.is_active = true
                 AND i.status <> 'voided'`,
              lcIds,
            )
            .catch(() => ({ rows: [] as Array<{ legal_contract_id: string; invoice_code: string; status: string }> }))
        ).rows
        for (const r of invAllocs) {
          arApRefs.push({
            code: r.invoice_code,
            status: '发票分摊',
            ownerAuthUserId: ownerByLc.get(r.legal_contract_id) ?? null,
          })
        }
      }

      if (await hasTable(client, 'public', 'ar_ap_payments')) {
        const prePays = (
          await client
            .query<QueryResultRow & { prelinked_contract_id: string; code: string; status: string }>(
              `SELECT prelinked_contract_id, code, status
               FROM public.ar_ap_payments
               WHERE prelinked_contract_id IN (${ph})
                 AND status <> 'voided'`,
              lcIds,
            )
            .catch(() => ({ rows: [] as Array<{ prelinked_contract_id: string; code: string; status: string }> }))
        ).rows
        for (const r of prePays) {
          arApRefs.push({
            code: r.code,
            status: '预收付挂账',
            ownerAuthUserId: ownerByLc.get(r.prelinked_contract_id) ?? null,
          })
        }
      }

      if (arApRefs.length > 0) {
        blockers.push({
          category: 'ar_ap_finance',
          label: '财务发票与预收付关联',
          count: arApRefs.length,
          summary: `当前存在 ${arApRefs.length} 条财务发票分摊或预收付挂账关联此合同，请先由财务在 Richer 解除关联后再删除`,
          references: arApRefs.slice(0, 20),
        })
      }
    }
  }

  // 6. Hard Constraint #5: Unified business costs protection across direct contract_id,
  //    other_cost_contracts mapping (legal_contract_id / folio_contract_id), and legacy
  //    contract_link_id (both purchase_contract_id and sale_contract_id ends).
  if (await safeCoreTableExists(client, 'public', 'other_cost_items')) {
    const lcRows = (await safeCoreTableExists(client, 'public', 'legal_contracts'))
      ? (
          await client.query<QueryResultRow & { id: string; owner_auth_user_id: string | null }>(
            `SELECT id, owner_auth_user_id FROM public.legal_contracts WHERE folio_contract_id = $1`,
            [contractId],
          )
        ).rows
      : []
    const lcIds = lcRows.map((r) => r.id)
    const ownerByLc = new Map(lcRows.map((r) => [r.id, r.owner_auth_user_id ?? null]))

    const linkIds =
      lcIds.length > 0 && (await safeCoreTableExists(client, 'public', 'contract_links'))
        ? (
            await client.query<QueryResultRow & { id: string }>(
              `SELECT id FROM public.contract_links
               WHERE purchase_contract_id IN (${lcIds.map((_, i) => `$${i + 1}`).join(', ')})
                  OR sale_contract_id IN (${lcIds.map((_, i) => `$${i + 1}`).join(', ')})`,
              lcIds,
            )
          ).rows.map((r) => r.id)
        : []

    const relatedCostIds = new Set<string>()
    if (lcIds.length > 0) {
      const ph = lcIds.map((_, i) => `$${i + 1}`).join(', ')
      const directRows = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.other_cost_items WHERE contract_id IN (${ph})`,
          lcIds,
        )
      ).rows
      for (const r of directRows) relatedCostIds.add(String(r.id))
    }

    if (await safeCoreTableExists(client, 'public', 'other_cost_contracts')) {
      const params: unknown[] = [contractId]
      let whereClause = `folio_contract_id = $1`
      if (lcIds.length > 0) {
        const ph = lcIds.map((_, i) => `$${i + 2}`).join(', ')
        whereClause += ` OR legal_contract_id IN (${ph})`
        params.push(...lcIds)
      }
      const mappedRows = (
        await client.query<QueryResultRow & { cost_item_id: string }>(
          `SELECT DISTINCT cost_item_id FROM public.other_cost_contracts WHERE ${whereClause}`,
          params,
        )
      ).rows
      for (const r of mappedRows) relatedCostIds.add(String(r.cost_item_id))
    }

    if (linkIds.length > 0) {
      const ph = linkIds.map((_, i) => `$${i + 1}`).join(', ')
      const linkedRows = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.other_cost_items WHERE contract_link_id IN (${ph})`,
          linkIds,
        )
      ).rows
      for (const r of linkedRows) relatedCostIds.add(String(r.id))
    }

    if (relatedCostIds.size > 0) {
      const costIds = [...relatedCostIds]
      const cPh = costIds.map((_, i) => `$${i + 1}`).join(', ')
      const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
      const hasEntriesTable = await safeCoreTableExists(client, 'public', 'other_cost_entries')
      const entryCountByCost = new Map<string, number>()
      if (hasEntriesTable) {
        const entryRows = (
          await client.query<QueryResultRow & { cost_item_id: string; cnt: string | number }>(
            `SELECT cost_item_id, count(*) AS cnt
             FROM public.other_cost_entries
             WHERE cost_item_id IN (${cPh})
             GROUP BY cost_item_id`,
            costIds,
          )
        ).rows
        for (const r of entryRows) {
          entryCountByCost.set(String(r.cost_item_id), Number(r.cnt ?? 0))
        }
      }

      const itemRows = (
        await client.query<
          QueryResultRow & {
            id: string
            code?: string | null
            label: string
            contract_id: string | null
            deleted_at?: Date | string | null
          }
        >(
          `SELECT id, label, contract_id
                  ${itemCols.has('code') ? ', code' : ''}
                  ${itemCols.has('deleted_at') ? ', deleted_at' : ''}
           FROM public.other_cost_items
           WHERE id IN (${cPh})
           ORDER BY id ASC`,
          costIds,
        )
      ).rows

      const costRefs: ContractReferenceItem[] = []
      for (const item of itemRows) {
        const isDeleted = Boolean(item.deleted_at)
        const entryCount = entryCountByCost.get(item.id) ?? 0
        const financeLock = await inspectBusinessCostFinanceLock(client, item.id)
        const hasActiveEntries = !isDeleted && entryCount > 0
        if (hasActiveEntries || financeLock.locked) {
          costRefs.push({
            code: item.code ?? undefined,
            title: item.label,
            status: financeLock.locked ? '已关联财务票款或关账' : '存在有效费用流水',
            ownerAuthUserId: (item.contract_id ? ownerByLc.get(item.contract_id) : null) ?? lcRows[0]?.owner_auth_user_id ?? null,
          })
        }
      }

      if (costRefs.length > 0) {
        blockers.push({
          category: 'other_costs',
          label: '业务费用与票款关联',
          count: costRefs.length,
          summary: `当前存在 ${costRefs.length} 笔关联本合同的有效业务费用或财务票款证据，请先处理对应费用后再删除`,
          references: costRefs.slice(0, 20),
        })
      }
    }
  }

  return {
    deletable: blockers.length === 0,
    blockers,
  }
}

/**
 * Redacts downstream reference identifiers (PD-xxxxxx, TD-xxxxxx, deal names) according to
 * the caller's verified downstream module & data-scope permissions (Fail-Closed).
 */
export function redactContractReferenceBlockers(
  blockers: RawContractReferenceBlocker[],
  scope: DownstreamViewerScope,
): RedactedContractReferenceBlocker[] {
  return blockers.map((blocker) => {
    if (blocker.category === 'child_contracts') {
      return {
        category: blocker.category,
        label: blocker.label,
        count: blocker.count,
        summary: blocker.summary,
        references: blocker.references.map((ref) => ({
          code: ref.code,
          title: ref.title,
          status: ref.status,
        })),
        redactedCount: 0,
      }
    }

    if (
      blocker.category === 'pacta_allocations' ||
      blocker.category === 'pacta_pending_unique_ref' ||
      blocker.category === 'pacta_invoice_submissions'
    ) {
      const canInspectPacta = scope.isPlatformAdmin || (scope.pacta.allowed && scope.pacta.canReadFulfillment)
      const allowedGroupSet = new Set(scope.pacta.customerGroupIds)
      const visibleRefs: Array<{ code?: string; title?: string; status?: string }> = []
      let redactedCount = 0

      for (const ref of blocker.references) {
        const visible =
          canInspectPacta &&
          (scope.isPlatformAdmin ||
            scope.pacta.allCustomerGroups ||
            Boolean(ref.customerGroupId && allowedGroupSet.has(ref.customerGroupId)))
        if (visible) {
          visibleRefs.push({ code: ref.code, status: ref.status })
        } else {
          redactedCount += 1
        }
      }

      const summary =
        redactedCount > 0
          ? `${blocker.summary}（其中 ${redactedCount} 笔单据不在当前账号 Pacta 查看范围内）`
          : blocker.summary

      return {
        category: blocker.category,
        label: blocker.label,
        count: blocker.count,
        summary,
        references: visibleRefs,
        redactedCount,
      }
    }

    // Richer domain categories
    const canInspectRicher = scope.isPlatformAdmin || scope.richer.allowed
    const visibleOwners = new Set(scope.richer.visibleOwnerAuthUserIds)
    const visibleRefs: Array<{ code?: string; title?: string; status?: string }> = []
    let redactedCount = 0

    for (const ref of blocker.references) {
      const visible =
        canInspectRicher &&
        (scope.isPlatformAdmin ||
          scope.richer.globalScope ||
          Boolean(ref.ownerAuthUserId && visibleOwners.has(ref.ownerAuthUserId)))
      if (visible) {
        visibleRefs.push({ code: ref.code, title: ref.title, status: ref.status })
      } else {
        redactedCount += 1
      }
    }

    let summary = blocker.summary
    if (blocker.category === 'deal_grouped' && redactedCount > 0) {
      summary = `已划入 ${blocker.count} 个合同归组（部分或全部归组不在当前账号 Richer 查看范围内），请先移出归组`
    }

    return {
      category: blocker.category,
      label: blocker.label,
      count: blocker.count,
      summary,
      references: visibleRefs,
      redactedCount,
    }
  })
}

/**
 * Soft-deletes a Folio contract under an exclusive row lock (`FOR UPDATE`).
 * - Idempotent within the 30-day window (never resets `deleted_at` or `pre_delete_status`).
 * - Returns `expired` (410 Gone) if already past the 30-day window.
 * - Re-runs `inspectFolioContractReferences` under lock and blocks if any reference exists.
 */
export async function softDeleteFolioContract(
  poolOrClient: Queryable,
  input: {
    id: string
    expectedVersion?: number
    actorAuthUserId: string
    actorDisplayName?: string | null
  },
): Promise<SoftDeleteFolioContractResult> {
  return withOptionalTransaction(poolOrClient, async (client) => {
    const locked = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string
          title: string
          status: 'active' | 'archived' | 'deleted'
          version: number
          deleted_at: Date | string | null
          purge_at: Date | string | null
          is_expired: boolean | null
        }
      >(
        `SELECT id, code, title, status, version, deleted_at,
                CASE WHEN deleted_at IS NOT NULL THEN deleted_at + interval '30 days' ELSE NULL END AS purge_at,
                (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
         FROM folio.contracts
         WHERE id = $1
         FOR UPDATE`,
        [input.id],
      )
    ).rows[0]

    if (!locked) {
      return { outcome: 'not_found' }
    }

    if (locked.status === 'deleted') {
      if (locked.is_expired) {
        return { outcome: 'expired' }
      }
      const contract = await getFolioContract(client, input.id, { includeDeleted: true })
      if (!contract) {
        return { outcome: 'expired' }
      }
      return {
        outcome: 'already_deleted',
        contract,
        deletedAt: toIso(locked.deleted_at),
        purgeAt: toIso(locked.purge_at),
      }
    }

    if (input.expectedVersion !== undefined && Number(locked.version) !== input.expectedVersion) {
      return { outcome: 'version_conflict' }
    }

    const inspection = await inspectFolioContractReferences(client, input.id)
    if (!inspection.deletable) {
      return { outcome: 'blocked', blockers: inspection.blockers }
    }

    const updated = (
      await client.query<
        QueryResultRow & {
          deleted_at: Date | string
          purge_at: Date | string
          version: number
        }
      >(
        `UPDATE folio.contracts
         SET status = 'deleted',
             pre_delete_status = status,
             deleted_at = now(),
             deleted_by_auth_user_id = $2,
             deleted_by_display_name = $3,
             version = version + 1,
             updated_at = now()
         WHERE id = $1 AND status IN ('active', 'archived')
         RETURNING deleted_at, (deleted_at + interval '30 days') AS purge_at, version`,
        [input.id, input.actorAuthUserId, input.actorDisplayName ?? null],
      )
    ).rows[0]

    if (!updated) {
      return { outcome: 'version_conflict' }
    }

    await client.query(
      `INSERT INTO folio.record_changes (
         id, record_id, kind, code, label, version, action, origin_system, origin_app,
         actor_auth_user_id, actor_display_name, field_changes, evidence
       ) VALUES ($1, $2, 'contracts', $3, $4, $5, 'deleted', 'folio', NULL, $6, $7, '[]'::jsonb, '{"kind":"local","exactFieldEvidence":true}'::jsonb)`,
      [
        randomUUID(),
        input.id,
        locked.code,
        locked.title,
        Number(updated.version),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
      ],
    )

    await client.query(
      `INSERT INTO folio.audit_logs (
         id, actor_auth_user_id, actor_display_name, action, target_type, target_id, details
       ) VALUES ($1, $2, $3, 'contract.soft_deleted', 'contracts', $4, $5::jsonb)`,
      [
        randomUUID(),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
        input.id,
        JSON.stringify({
          code: locked.code,
          preDeleteStatus: locked.status,
          purgeAt: toIso(updated.purge_at),
        }),
      ],
    )

    const contract = (await getFolioContract(client, input.id, { includeDeleted: true }))!
    return {
      outcome: 'deleted',
      contract,
      deletedAt: toIso(updated.deleted_at),
      purgeAt: toIso(updated.purge_at),
    }
  })
}

/**
 * Restores a soft-deleted Folio contract within the strict 30-day window (`deleted_at > now() - 30d`).
 * - Idempotent if already `active`/`archived`.
 * - Returns `expired` (410 Gone) once the 30-day deadline has passed, even if the purge worker
 *   has not yet scanned the row.
 */
export async function restoreFolioContract(
  poolOrClient: Queryable,
  input: {
    id: string
    actorAuthUserId: string
    actorDisplayName?: string | null
  },
): Promise<RestoreFolioContractResult> {
  return withOptionalTransaction(poolOrClient, async (client) => {
    const locked = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string
          title: string
          status: 'active' | 'archived' | 'deleted'
          pre_delete_status: 'active' | 'archived' | null
          is_expired: boolean | null
        }
      >(
        `SELECT id, code, title, status, pre_delete_status,
                (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
         FROM folio.contracts
         WHERE id = $1
         FOR UPDATE`,
        [input.id],
      )
    ).rows[0]

    if (!locked) {
      return { outcome: 'not_found' }
    }

    if (locked.status === 'active' || locked.status === 'archived') {
      const contract = (await getFolioContract(client, input.id))!
      return { outcome: 'already_restored', contract }
    }

    if (locked.is_expired) {
      return { outcome: 'expired' }
    }

    const updated = (
      await client.query<
        QueryResultRow & {
          status: 'active' | 'archived'
          version: number
        }
      >(
        `UPDATE folio.contracts
         SET status = pre_delete_status,
             deleted_at = NULL,
             deleted_by_auth_user_id = NULL,
             deleted_by_display_name = NULL,
             pre_delete_status = NULL,
             version = version + 1,
             updated_at = now()
         WHERE id = $1
           AND status = 'deleted'
           AND deleted_at > now() - interval '30 days'
         RETURNING status, version`,
        [input.id],
      )
    ).rows[0]

    if (!updated) {
      return { outcome: 'expired' }
    }

    await client.query(
      `INSERT INTO folio.record_changes (
         id, record_id, kind, code, label, version, action, origin_system, origin_app,
         actor_auth_user_id, actor_display_name, field_changes, evidence
       ) VALUES ($1, $2, 'contracts', $3, $4, $5, 'restored', 'folio', NULL, $6, $7, '[]'::jsonb, '{"kind":"local","exactFieldEvidence":true}'::jsonb)`,
      [
        randomUUID(),
        input.id,
        locked.code,
        locked.title,
        Number(updated.version),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
      ],
    )

    await client.query(
      `INSERT INTO folio.audit_logs (
         id, actor_auth_user_id, actor_display_name, action, target_type, target_id, details
       ) VALUES ($1, $2, $3, 'contract.restored', 'contracts', $4, $5::jsonb)`,
      [
        randomUUID(),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
        input.id,
        JSON.stringify({
          code: locked.code,
          restoredStatus: updated.status,
        }),
      ],
    )

    const contract = (await getFolioContract(client, input.id))!
    return { outcome: 'restored', contract }
  })
}

async function purgeRicherEmptyMirrorTree(
  client: Queryable,
  folioContractId: string,
): Promise<Array<{ storageKey: string; sha256: string }>> {
  const orphanFilesToEnqueue: Array<{ storageKey: string; sha256: string }> = []
  if (!(await hasTable(client, 'public', 'legal_contracts'))) {
    return orphanFilesToEnqueue
  }

  const lcRows = (
    await client.query<QueryResultRow & { id: string }>(
      `SELECT id FROM public.legal_contracts WHERE folio_contract_id = $1`,
      [folioContractId],
    )
  ).rows
  if (!lcRows.length) return orphanFilesToEnqueue

  const hasDocHeads = await hasTable(client, 'public', 'contract_document_heads')
  const hasDocLinks = await hasTable(client, 'public', 'document_links')
  const hasDocs = await hasTable(client, 'public', 'documents')
  const hasDirectCosts = await hasTable(client, 'public', 'direct_costs')
  const hasPriceIntervals = await hasTable(client, 'public', 'price_intervals')
  const hasExecutionBases = await hasTable(client, 'public', 'execution_bases')
  const hasFolioRefSnapshots = await hasTable(client, 'public', 'folio_reference_snapshots')
  const hasRevProducts = await hasTable(client, 'public', 'legal_contract_revision_products')
  const hasContractProducts = await hasTable(client, 'public', 'legal_contract_products')
  const hasContractLines = await hasTable(client, 'public', 'contract_lines')
  const hasRevisions = await hasTable(client, 'public', 'legal_contract_revisions')
  const hasInputDrafts = await hasTable(client, 'public', 'input_drafts')
  const hasInputDraftRequests = await hasTable(client, 'public', 'input_draft_requests')
  const hasInputDraftAttachments = await hasTable(client, 'public', 'input_draft_attachments')
  const hasIdempotency = await hasTable(client, 'public', 'idempotency_requests')
  const hasAuditEvents = await hasTable(client, 'public', 'audit_events')
  const hasLegalEvents = await hasTable(client, 'public', 'contract_legal_events')
  const hasOtherCostItems = await hasTable(client, 'public', 'other_cost_items')
  const hasOtherCostEntries = await hasTable(client, 'public', 'other_cost_entries')
  const hasContractLinks = await hasTable(client, 'public', 'contract_links')
  const hasContractAmountItems = await hasTable(client, 'public', 'contract_amount_items')
  const hasExecutions = await hasTable(client, 'public', 'executions')
  const hasProfitSnapshots = await hasTable(client, 'public', 'profit_snapshots')
  const hasFreightAllocations = await hasTable(client, 'public', 'freight_allocations')
  const hasSettlementPeriods = await hasTable(client, 'public', 'settlement_periods')
  const hasSettlementRevisions = await hasTable(client, 'public', 'settlement_revisions')
  const hasSettlementLines = await hasTable(client, 'public', 'settlement_lines')
  const hasAdjustments = await hasTable(client, 'public', 'adjustments')

  for (const { id: lcId } of lcRows) {
    // 0. Clean Richer operational & business child rows in strict FK topological order
    const execIds = hasExecutions
      ? (
          await client.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.executions WHERE purchase_contract_id = $1 OR sale_contract_id = $1`,
            [lcId],
          )
        ).rows.map((r) => r.id)
      : []

    const periodIds = hasSettlementPeriods
      ? (
          await client.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.settlement_periods WHERE legal_contract_id = $1`,
            [lcId],
          )
        ).rows.map((r) => r.id)
      : []

    if (hasSettlementLines) {
      if (execIds.length > 0) {
        const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(`DELETE FROM public.settlement_lines WHERE execution_id IN (${ph})`, execIds)
      }
      if (periodIds.length > 0 && hasSettlementRevisions) {
        const ph = periodIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(
          `DELETE FROM public.settlement_lines WHERE revision_id IN (SELECT id FROM public.settlement_revisions WHERE period_id IN (${ph}))`,
          periodIds,
        )
      }
    }
    if (hasAdjustments) {
      if (execIds.length > 0) {
        const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(`DELETE FROM public.adjustments WHERE execution_id IN (${ph})`, execIds)
      }
      if (periodIds.length > 0) {
        const ph = periodIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(`DELETE FROM public.adjustments WHERE period_id IN (${ph})`, periodIds)
      }
    }
    if (hasContractAmountItems) {
      await client.query(`DELETE FROM public.contract_amount_items WHERE contract_id = $1`, [lcId])
      if (execIds.length > 0) {
        const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(`DELETE FROM public.contract_amount_items WHERE execution_id IN (${ph})`, execIds)
      }
      if (periodIds.length > 0) {
        const ph = periodIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(`DELETE FROM public.contract_amount_items WHERE settlement_period_id IN (${ph})`, periodIds)
      }
    }
    if (hasSettlementRevisions && periodIds.length > 0) {
      const ph = periodIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(`DELETE FROM public.settlement_revisions WHERE period_id IN (${ph})`, periodIds)
    }
    if (hasSettlementPeriods && periodIds.length > 0) {
      const ph = periodIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(`DELETE FROM public.settlement_periods WHERE id IN (${ph})`, periodIds)
    }
    if (execIds.length > 0) {
      const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
      if (hasProfitSnapshots) {
        await client.query(`DELETE FROM public.profit_snapshots WHERE execution_id IN (${ph})`, execIds)
      }
      if (hasFreightAllocations) {
        await client.query(`DELETE FROM public.freight_allocations WHERE execution_id IN (${ph})`, execIds)
      }
      await client.query(`DELETE FROM public.executions WHERE id IN (${ph})`, execIds)
    }
    if (hasOtherCostItems) {
      const linkIds = hasContractLinks
        ? (
            await client.query<QueryResultRow & { id: string }>(
              `SELECT id FROM public.contract_links WHERE purchase_contract_id = $1 OR sale_contract_id = $1`,
              [lcId],
            )
          ).rows.map((r) => r.id)
        : []
      const hasOtherCostContracts = await safeCoreTableExists(client, 'public', 'other_cost_contracts')
      const hasOtherCostOrderAllocs = await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')
      const hasOtherCostLedger = await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger')
      const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')

      const costItemIds = new Set<string>()
      for (const row of (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.other_cost_items WHERE contract_id = $1`,
          [lcId],
        )
      ).rows) {
        costItemIds.add(row.id)
      }
      if (hasOtherCostContracts) {
        for (const row of (
          await client.query<QueryResultRow & { cost_item_id: string }>(
            `SELECT DISTINCT cost_item_id
             FROM public.other_cost_contracts
             WHERE legal_contract_id = $1 OR folio_contract_id = $2`,
            [lcId, folioContractId],
          )
        ).rows) {
          costItemIds.add(row.cost_item_id)
        }
      }
      if (linkIds.length > 0) {
        const lPh = linkIds.map((_, i) => `$${i + 1}`).join(', ')
        for (const row of (
          await client.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.other_cost_items WHERE contract_link_id IN (${lPh})`,
            linkIds,
          )
        ).rows) {
          costItemIds.add(row.id)
        }
      }

      // Hard Constraint #5 defense-in-depth: never unconditionally delete business costs
      // with active entries, finance evidence, or shared links to other contracts/orders.
      for (const costId of costItemIds) {
        const itemRow = (
          await client.query<
            QueryResultRow & {
              id: string
              contract_id: string | null
              contract_link_id: string | null
              deleted_at?: Date | string | null
            }
          >(
            `SELECT id, contract_id, contract_link_id
                    ${itemCols.has('deleted_at') ? ', deleted_at' : ''}
             FROM public.other_cost_items
             WHERE id = $1`,
            [costId],
          )
        ).rows[0]
        if (!itemRow) continue

        const entryCnt = hasOtherCostEntries
          ? Number(
              (
                await client.query<QueryResultRow & { cnt: string | number }>(
                  `SELECT count(*) AS cnt FROM public.other_cost_entries WHERE cost_item_id = $1`,
                  [costId],
                )
              ).rows[0]?.cnt ?? 0,
            )
          : 0
        const financeLock = await inspectBusinessCostFinanceLock(client, costId)
        if ((!itemRow.deleted_at && entryCnt > 0) || financeLock.locked) {
          throw new Error(
            `Blocked physical purge of contract ${folioContractId}: protected business cost ${costId} still has active entries or finance evidence`,
          )
        }

        let sharedWithOthers = false
        if (hasOtherCostContracts) {
          const otherContractCnt = Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt
                 FROM public.other_cost_contracts
                 WHERE cost_item_id = $1
                   AND COALESCE(legal_contract_id, '') <> $2
                   AND COALESCE(folio_contract_id, '') <> $3`,
                [costId, lcId, folioContractId],
              )
            ).rows[0]?.cnt ?? 0,
          )
          if (otherContractCnt > 0) sharedWithOthers = true
        }
        if (!sharedWithOthers && hasOtherCostOrderAllocs) {
          const allocCnt = Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt
                 FROM public.other_cost_order_allocations
                 WHERE cost_item_id = $1`,
                [costId],
              )
            ).rows[0]?.cnt ?? 0,
          )
          if (allocCnt > 0) sharedWithOthers = true
        }
        if (!sharedWithOthers && itemRow.contract_id && itemRow.contract_id !== lcId) {
          sharedWithOthers = true
        }

        if (sharedWithOthers) {
          // Detach only this contract's references; preserve the shared cost item.
          if (hasOtherCostContracts) {
            await client.query(
              `DELETE FROM public.other_cost_contracts
               WHERE cost_item_id = $1 AND (legal_contract_id = $2 OR folio_contract_id = $3)`,
              [costId, lcId, folioContractId],
            )
          }
          if (itemRow.contract_id === lcId) {
            await client.query(`UPDATE public.other_cost_items SET contract_id = NULL WHERE id = $1`, [costId])
          }
          if (itemRow.contract_link_id && linkIds.includes(itemRow.contract_link_id)) {
            await client.query(`UPDATE public.other_cost_items SET contract_link_id = NULL WHERE id = $1`, [costId])
          }
        } else {
          // Safe to purge an isolated, non-shared, zero-finance draft/deleted cost item
          if (hasOtherCostLedger) {
            await client.query(`DELETE FROM public.other_cost_allocation_ledger WHERE cost_item_id = $1`, [costId])
          }
          if (hasOtherCostOrderAllocs) {
            await client.query(`DELETE FROM public.other_cost_order_allocations WHERE cost_item_id = $1`, [costId])
          }
          if (hasOtherCostContracts) {
            await client.query(`DELETE FROM public.other_cost_contracts WHERE cost_item_id = $1`, [costId])
          }
          if (hasOtherCostEntries) {
            await client.query(`DELETE FROM public.other_cost_entries WHERE cost_item_id = $1`, [costId])
          }
          await client.query(`DELETE FROM public.other_cost_items WHERE id = $1`, [costId])
        }
      }
    }
    if (hasContractLinks) {
      await client.query(
        `DELETE FROM public.contract_links WHERE purchase_contract_id = $1 OR sale_contract_id = $1`,
        [lcId],
      )
    }
    if (hasLegalEvents) {
      await client.query(`DELETE FROM public.contract_legal_events WHERE contract_id = $1`, [lcId])
    }
    const revIds = hasRevisions
      ? (
          await client.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.legal_contract_revisions WHERE contract_id = $1`,
            [lcId],
          )
        ).rows.map((r) => r.id)
      : []

    const linkedDocIds = new Set<string>()
    if (hasDocLinks) {
      const rows = (
        await client.query<QueryResultRow & { document_id: string }>(
          `SELECT document_id FROM public.document_links WHERE linked_type = 'legal_contract' AND linked_id = $1`,
          [lcId],
        )
      ).rows
      for (const r of rows) linkedDocIds.add(r.document_id)
    }
    if (hasDocs && revIds.length > 0) {
      const revPh = revIds.map((_, i) => `$${i + 1}`).join(', ')
      const rows = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.documents WHERE contract_revision_id IN (${revPh})`,
          revIds,
        )
      ).rows
      for (const r of rows) linkedDocIds.add(r.id)
    }

    if (hasDocHeads) {
      await client.query(`DELETE FROM public.contract_document_heads WHERE contract_id = $1`, [lcId])
    }
    if (hasDocLinks) {
      await client.query(
        `DELETE FROM public.document_links WHERE linked_type = 'legal_contract' AND linked_id = $1`,
        [lcId],
      )
    }
    if (hasDirectCosts && revIds.length > 0) {
      const revPh = revIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(`DELETE FROM public.direct_costs WHERE contract_revision_id IN (${revPh})`, revIds)
    }
    if (hasPriceIntervals && hasExecutionBases) {
      await client.query(
        `DELETE FROM public.price_intervals WHERE basis_id IN (SELECT id FROM public.execution_bases WHERE contract_id = $1)`,
        [lcId],
      )
    }
    if (hasExecutionBases) {
      await client.query(`DELETE FROM public.execution_bases WHERE contract_id = $1`, [lcId])
    }
    if (hasFolioRefSnapshots && revIds.length > 0) {
      const revPh = revIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(
        `DELETE FROM public.folio_reference_snapshots WHERE owner_type = 'legal_contract_revision' AND owner_id IN (${revPh})`,
        revIds,
      )
    }
    if (hasRevProducts && revIds.length > 0) {
      const revPh = revIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(
        `DELETE FROM public.legal_contract_revision_products WHERE contract_revision_id IN (${revPh})`,
        revIds,
      )
    }
    if (hasContractProducts) {
      await client.query(`DELETE FROM public.legal_contract_products WHERE contract_id = $1`, [lcId])
    }
    if (hasContractLines) {
      await client.query(`DELETE FROM public.contract_lines WHERE contract_id = $1`, [lcId])
    }

    const deletedDocIds: string[] = []
    if (hasDocs && linkedDocIds.size > 0) {
      for (const docId of linkedDocIds) {
        const docRow = (
          await client.query<QueryResultRow & { id: string; storage_key: string; sha256: string | null }>(
            `SELECT id, storage_key, sha256 FROM public.documents WHERE id = $1`,
            [docId],
          )
        ).rows[0]
        if (!docRow) continue

        await acquireFileStorageLocks(client, docRow.storage_key, docRow.sha256)

        let refCount = 0
        if (hasDocLinks) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.document_links WHERE document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasExecutionBases) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.execution_bases WHERE source_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasPriceIntervals) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.price_intervals WHERE source_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasLegalEvents) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.contract_legal_events WHERE evidence_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasOtherCostEntries) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.other_cost_entries WHERE evidence_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasContractAmountItems) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.contract_amount_items WHERE evidence_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }

        if (refCount === 0) {
          await client.query(`DELETE FROM public.documents WHERE id = $1`, [docId])
          deletedDocIds.push(docId)
          orphanFilesToEnqueue.push({
            storageKey: docRow.storage_key,
            sha256: docRow.sha256 ?? '',
          })
        } else {
          await client.query(`UPDATE public.documents SET contract_revision_id = NULL WHERE id = $1`, [docId])
        }
      }
    }

    if (hasRevisions) {
      await client.query(`DELETE FROM public.legal_contract_revisions WHERE contract_id = $1`, [lcId])
    }

    if (hasInputDrafts) {
      const draftIds = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.input_drafts WHERE completed_resource_id = $1 OR target_id = $1`,
          [lcId],
        )
      ).rows.map((r) => r.id)
      if (draftIds.length > 0) {
        const draftPh = draftIds.map((_, i) => `$${i + 1}`).join(', ')
        if (hasInputDraftRequests) {
          await client.query(`DELETE FROM public.input_draft_requests WHERE draft_id IN (${draftPh})`, draftIds)
        }
        if (hasInputDraftAttachments) {
          const attRows = (
            await client.query<QueryResultRow & { storage_key: string }>(
              `DELETE FROM public.input_draft_attachments WHERE draft_id IN (${draftPh}) RETURNING storage_key`,
              draftIds,
            )
          ).rows
          for (const att of attRows) {
            orphanFilesToEnqueue.push({ storageKey: att.storage_key, sha256: '' })
          }
        }
        if (hasFolioRefSnapshots) {
          await client.query(
            `DELETE FROM public.folio_reference_snapshots WHERE owner_type = 'input_draft' AND owner_id IN (${draftPh})`,
            draftIds,
          )
        }
        await client.query(`DELETE FROM public.input_drafts WHERE id IN (${draftPh})`, draftIds)
      }
    }

    if (hasIdempotency) {
      await client.query(`DELETE FROM public.idempotency_requests WHERE resource_id = $1`, [lcId])
    }

    if (hasAuditEvents) {
      await client.query(
        `DELETE FROM public.audit_events WHERE target_type = 'legal_contract' AND target_id = $1`,
        [lcId],
      )
      if (deletedDocIds.length > 0) {
        const docPh = deletedDocIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(
          `DELETE FROM public.audit_events WHERE target_type = 'document' AND target_id IN (${docPh})`,
          deletedDocIds,
        )
      }
    }

    await client.query(`DELETE FROM public.legal_contracts WHERE id = $1`, [lcId])
  }

  return orphanFilesToEnqueue
}

/**
 * Physically purges a single soft-deleted Folio contract.
 * - When `bypassRetentionWindow` is false (background auto-purge), requires `deleted_at <= now() - 30d`.
 * - When `bypassRetentionWindow` is true (manual immediate purge / empty recycle bin), any `status = 'deleted'` contract can be purged immediately.
 * - Decouples any recycled/cancelled `pacta.contract_allocations` by backfilling snapshot columns and nullifying `folio_contract_id`.
 */
export async function purgeDeletedContractById(
  poolOrClient: Queryable,
  contractId: string,
  options: {
    bypassRetentionWindow?: boolean
    skipLocked?: boolean
    onWarning?: (message: string) => void
  } = {},
): Promise<PurgeSingleContractResult> {
  const bypassRetention = Boolean(options.bypassRetentionWindow)

  return withOptionalTransaction(poolOrClient, async (client) => {
    await acquireAdvisoryXactLock(client, `folio:expired-contract-purge:${contractId}`)

    type LockedContractRow = QueryResultRow & {
      id: string
      code: string
      title: string
      status: string
      is_expired: boolean | null
    }
    let lockedRow: LockedContractRow | undefined
    if (options.skipLocked) {
      try {
        lockedRow = (
          await client.query<LockedContractRow>(
            `SELECT id, code, title, status, (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
             FROM folio.contracts
             WHERE id = $1
             FOR UPDATE SKIP LOCKED`,
            [contractId],
          )
        ).rows[0]
      } catch {
        lockedRow = (
          await client.query<LockedContractRow>(
            `SELECT id, code, title, status, (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
             FROM folio.contracts
             WHERE id = $1
             FOR UPDATE`,
            [contractId],
          )
        ).rows[0]
      }
    } else {
      lockedRow = (
        await client.query<LockedContractRow>(
          `SELECT id, code, title, status, (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
           FROM folio.contracts
           WHERE id = $1
           FOR UPDATE`,
          [contractId],
        )
      ).rows[0]
    }

    if (!lockedRow) {
      return { outcome: 'not_found' }
    }
    if (lockedRow.status !== 'deleted') {
      return { outcome: 'not_deleted' }
    }
    if (!bypassRetention && !lockedRow.is_expired) {
      return { outcome: 'not_expired' }
    }

    const inspection = await inspectFolioContractReferences(client, contractId)
    if (!inspection.deletable) {
      options.onWarning?.(
        `[folio-contract-purge] skipped contract due to active references (categories=${inspection.blockers.map((b) => b.category).join(',')})`,
      )
      return { outcome: 'blocked', blockers: inspection.blockers }
    }

    // 0. Decouple recycled/cancelled pacta.contract_allocations (preserve snapshot, clear FK) & recycled child contracts
    if (await hasTable(client, 'pacta', 'contract_allocations')) {
      await client
        .query(
          `UPDATE pacta.contract_allocations
           SET contract_code_snapshot = COALESCE(contract_code_snapshot, $2),
               contract_title_snapshot = COALESCE(contract_title_snapshot, $3),
               folio_contract_id = NULL,
               updated_at = now()
           WHERE folio_contract_id = $1`,
          [contractId, lockedRow.code, lockedRow.title],
        )
        .catch(() => {})
    }
    await client.query(
      `UPDATE folio.contracts
       SET parent_contract_id = NULL
       WHERE parent_contract_id = $1 AND status = 'deleted'`,
      [contractId],
    )

    // 1. Clean Richer contract tree (if present) and any remaining non-blocking other_cost_contracts mapping
    const richerOrphanFiles = await purgeRicherEmptyMirrorTree(client, contractId)
    if (await safeCoreTableExists(client, 'public', 'other_cost_contracts')) {
      await client.query(`DELETE FROM public.other_cost_contracts WHERE folio_contract_id = $1`, [contractId])
    }

    // 2. Collect attached folio.files before deleting link rows
    const attachedFiles = (
      await client.query<QueryResultRow & { id: string; sha256: string; storage_key: string }>(
        `SELECT f.id, f.sha256, f.storage_key
         FROM folio.contract_files cf
         JOIN folio.files f ON f.id = cf.file_id
         WHERE cf.contract_id = $1`,
        [contractId],
      )
    ).rows

    // 3. Delete Folio child tables, completed drafts, change/audit history, and contract row
    await client.query(`DELETE FROM folio.contract_files WHERE contract_id = $1`, [contractId])
    await client.query(`DELETE FROM folio.contract_parties WHERE contract_id = $1`, [contractId])
    await client.query(`DELETE FROM folio.contract_products WHERE contract_id = $1`, [contractId])
    if (await hasTable(client, 'folio', 'contract_drafts')) {
      await client.query(`DELETE FROM folio.contract_drafts WHERE completed_contract_id = $1`, [contractId])
    }
    await client.query(`DELETE FROM folio.record_changes WHERE kind = 'contracts' AND record_id = $1`, [contractId])
    await client.query(`DELETE FROM folio.record_revisions WHERE record_id = $1`, [contractId])
    await client.query(`DELETE FROM folio.audit_logs WHERE target_type = 'contracts' AND target_id = $1`, [contractId])
    await client.query(`DELETE FROM folio.contracts WHERE id = $1`, [contractId])

    // 4. Check 5 reference sources under file advisory lock and enqueue zero-ref files
    const hasPactaReceipts = await hasTable(client, 'pacta', 'fulfillment_line_receipt_files')
    const hasFolioDrafts = await hasTable(client, 'folio', 'contract_drafts')
    const hasPublicDocs = await hasTable(client, 'public', 'documents')
    const hasPublicDraftAtts = await hasTable(client, 'public', 'input_draft_attachments')

    let enqueued = 0
    for (const file of attachedFiles) {
      await acquireFileStorageLocks(client, file.storage_key, file.sha256)

      let refCount = Number(
        (
          await client.query<QueryResultRow & { cnt: string | number }>(
            `SELECT count(*) AS cnt FROM folio.contract_files WHERE file_id = $1`,
            [file.id],
          )
        ).rows[0]?.cnt ?? 0,
      )
      if (refCount === 0 && hasPactaReceipts) {
        refCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM pacta.fulfillment_line_receipt_files WHERE file_id = $1`,
              [file.id],
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (refCount === 0 && hasFolioDrafts) {
        refCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt
               FROM folio.contract_drafts
               WHERE status = 'editing' AND payload::text LIKE '%' || $1 || '%'`,
              [file.id],
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (refCount === 0 && hasPublicDocs) {
        refCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt
               FROM public.documents
               WHERE storage_key = $1 OR sha256 = $2`,
              [file.storage_key, file.sha256],
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (refCount === 0 && hasPublicDraftAtts) {
        refCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt
               FROM public.input_draft_attachments
               WHERE storage_key = $1`,
              [file.storage_key],
            )
          ).rows[0]?.cnt ?? 0,
        )
      }

      if (refCount === 0) {
        await client.query(`DELETE FROM folio.files WHERE id = $1`, [file.id])
        await enqueueFileCleanupJob(client, file.storage_key, file.sha256)
        enqueued += 1
      }
    }

    // Also enqueue any Richer-only orphan files that have zero remaining references
    for (const orphan of richerOrphanFiles) {
      if (!orphan.storageKey) continue
      await acquireFileStorageLocks(client, orphan.storageKey, orphan.sha256)
      const liveRefs = await countLiveFileReferencesForCleanup(
        client,
        orphan.storageKey,
        path.basename(orphan.storageKey),
        orphan.sha256,
      )
      if (liveRefs === 0) {
        await enqueueFileCleanupJob(client, orphan.storageKey, orphan.sha256)
        enqueued += 1
      }
    }

    return { outcome: 'purged', enqueuedFiles: enqueued }
  })
}

/**
 * Batch immediate physical purge for a caller-scoped list of soft-deleted contract IDs (empty recycle bin).
 */
export async function purgeDeletedContractsBatch(
  poolOrClient: Queryable,
  contractIds: string[],
  options: {
    onWarning?: (message: string) => void
  } = {},
): Promise<PurgeDeletedContractsBatchResult> {
  const uniqueIds = [...new Set(contractIds.filter(Boolean))].slice(0, 100)
  const result: PurgeDeletedContractsBatchResult = {
    requested: uniqueIds.length,
    purged: 0,
    skippedBlocked: 0,
    skippedChanged: 0,
    enqueuedFiles: 0,
  }
  for (const id of uniqueIds) {
    const outcome = await purgeDeletedContractById(poolOrClient, id, {
      bypassRetentionWindow: true,
      onWarning: options.onWarning,
    })
    if (outcome.outcome === 'purged') {
      result.purged += 1
      result.enqueuedFiles += outcome.enqueuedFiles
    } else if (outcome.outcome === 'blocked') {
      result.skippedBlocked += 1
    } else {
      result.skippedChanged += 1
    }
  }
  return result
}

/**
 * Physically purges soft-deleted contracts that have passed the 30-day retention window.
 */
export async function purgeExpiredDeletedContracts(
  poolOrClient: Queryable,
  options: {
    limit?: number
    onWarning?: (message: string) => void
  } = {},
): Promise<PurgeExpiredContractsResult> {
  const limit = Math.max(1, Math.min(200, options.limit ?? 50))
  const result: PurgeExpiredContractsResult = {
    scanned: 0,
    purged: 0,
    skippedBlocked: 0,
    skippedChanged: 0,
    enqueuedFiles: 0,
  }

  const candidates = (
    await poolOrClient.query<QueryResultRow & { id: string }>(
      `SELECT id
       FROM folio.contracts
       WHERE status = 'deleted'
         AND deleted_at <= now() - interval '30 days'
       ORDER BY deleted_at ASC
       LIMIT $1`,
      [limit],
    )
  ).rows

  result.scanned = candidates.length

  for (const { id: contractId } of candidates) {
    const outcome = await purgeDeletedContractById(poolOrClient, contractId, {
      bypassRetentionWindow: false,
      skipLocked: true,
      onWarning: options.onWarning,
    })
    if (outcome.outcome === 'purged') {
      result.purged += 1
      result.enqueuedFiles += outcome.enqueuedFiles
    } else if (outcome.outcome === 'blocked') {
      result.skippedBlocked += 1
    } else {
      result.skippedChanged += 1
    }
  }

  return result
}
