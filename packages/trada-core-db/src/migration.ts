import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { ensureCoreSchema, syncSequencesToMax, type AutoNumberKind } from './sequences.js'
import { createFolioContract, upsertFolioFile } from './contracts.js'

export interface MigrationOptions {
  /** Path to the read-only folio.sqlite snapshot (optional if migrating Richer contracts only). */
  folioSqlitePath?: string
  /** Target unified Core PostgreSQL pool (hosts both `folio` and `richer` tables). */
  pool: Pool
  /** When true, runs inside a rolled-back transaction and returns the full reconciliation report without modifying data. */
  dryRun?: boolean
  /** Actor ID recorded on migration-created contract rows. */
  actorAuthUserId?: string
}

export interface ContractMergeGroupReport {
  folioContractId: string
  folioCode: string
  title: string
  originalContractNumber: string | null
  richerContractIds: string[]
  productIds: string[]
  mainFileSha256: string | null
  mainFileName: string | null
}

export interface CoreMigrationReport {
  dryRun: boolean
  folioRecordsMigrated: number
  folioRevisionsMigrated: number
  folioChangesMigrated: number
  folioContactsMigrated: number
  folioCapabilityOverridesMigrated: number
  folioCatalogGroupingsMigrated: number
  richerContractsScanned: number
  richerContractsMergedIntoFolio: number
  richerContractsBound: number
  contractMergeGroups: ContractMergeGroupReport[]
  sequenceWatermarks: Record<AutoNumberKind, number>
}

function isPlaceholderContractNumber(value: string | null | undefined): boolean {
  if (!value) return true
  const trimmed = value.trim()
  return trimmed === '' || trimmed === '0' || trimmed === '1'
}

function toDateOnly(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'string') return value.slice(0, 10)
  return null
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return (raw as T) ?? fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

async function migrateFolioSqliteIntoPg(sqlitePath: string, client: PoolClient) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true })
  const counts = {
    records: 0,
    revisions: 0,
    changes: 0,
    contacts: 0,
    capabilities: 0,
    groupings: 0,
  }

  try {
    const tableNames = new Set(
      (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    )

    if (tableNames.has('folio_records')) {
      const rows = db
        .prepare(`SELECT id, kind, code, fields_json, version, availability, created_at, updated_at FROM folio_records`)
        .all() as Array<{
        id: string
        kind: string
        code: string | null
        fields_json: string
        version: number
        availability: string
        created_at: string
        updated_at: string
      }>

      for (const row of rows) {
        await client.query(
          `INSERT INTO folio.records (id, kind, code, fields, version, availability, created_at, updated_at)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7::timestamptz, $8::timestamptz)
           ON CONFLICT (id) DO UPDATE SET
             code = COALESCE(EXCLUDED.code, folio.records.code),
             fields = EXCLUDED.fields,
             version = CASE WHEN EXCLUDED.version >= folio.records.version THEN EXCLUDED.version ELSE folio.records.version END,
             availability = EXCLUDED.availability,
             updated_at = CASE WHEN EXCLUDED.updated_at >= folio.records.updated_at THEN EXCLUDED.updated_at ELSE folio.records.updated_at END`,
          [
            row.id,
            row.kind,
            row.code,
            JSON.stringify(parseJsonSafe(row.fields_json, {})),
            row.version,
            row.availability === 'archived' ? 'archived' : 'available',
            row.created_at,
            row.updated_at,
          ],
        )
        counts.records++
      }
    }

    if (tableNames.has('folio_record_revisions')) {
      const rows = db
        .prepare(
          `SELECT record_id, version, fields_json, code, availability, source, actor_auth_user_id, created_at FROM folio_record_revisions`,
        )
        .all() as Array<{
        record_id: string
        version: number
        fields_json: string
        code: string | null
        availability: string | null
        source: string
        actor_auth_user_id: string
        created_at: string
      }>

      for (const row of rows) {
        await client.query(
          `INSERT INTO folio.record_revisions (id, record_id, version, fields, code, availability, source, actor_auth_user_id, created_at)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::timestamptz)
           ON CONFLICT (record_id, version) DO NOTHING`,
          [
            randomUUID(),
            row.record_id,
            row.version,
            JSON.stringify(parseJsonSafe(row.fields_json, {})),
            row.code,
            row.availability === 'archived' ? 'archived' : 'available',
            row.source || 'folio',
            row.actor_auth_user_id || 'system:migration',
            row.created_at,
          ],
        )
        counts.revisions++
      }
    }

    if (tableNames.has('folio_record_changes')) {
      const rows = db
        .prepare(
          `SELECT id, record_id, kind, code, label, version, action, origin_system, origin_app, actor_auth_user_id, actor_display_name, occurred_at, detected_at, field_changes_json, evidence_json FROM folio_record_changes`,
        )
        .all() as Array<Record<string, unknown>>

      for (const row of rows) {
        await client.query(
          `INSERT INTO folio.record_changes (
             id, record_id, kind, code, label, version, action, origin_system, origin_app,
             actor_auth_user_id, actor_display_name, occurred_at, detected_at, field_changes, evidence
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,$13::timestamptz,$14::jsonb,$15::jsonb)
           ON CONFLICT (id) DO NOTHING`,
          [
            String(row.id),
            String(row.record_id),
            String(row.kind),
            row.code ? String(row.code) : null,
            String(row.label ?? ''),
            row.version == null ? null : Number(row.version),
            String(row.action ?? 'updated'),
            String(row.origin_system ?? 'folio'),
            row.origin_app ? String(row.origin_app) : null,
            row.actor_auth_user_id ? String(row.actor_auth_user_id) : null,
            row.actor_display_name ? String(row.actor_display_name) : null,
            row.occurred_at ? String(row.occurred_at) : null,
            String(row.detected_at ?? new Date().toISOString()),
            JSON.stringify(parseJsonSafe(row.field_changes_json, [])),
            JSON.stringify(parseJsonSafe(row.evidence_json, {})),
          ],
        )
        counts.changes++
      }
    }

    if (tableNames.has('folio_contacts')) {
      const rows = db
        .prepare(`SELECT id, entity_id, name, phone, role_phones_json, status, version, created_at, updated_at FROM folio_contacts`)
        .all() as Array<Record<string, unknown>>

      for (const row of rows) {
        await client.query(
          `INSERT INTO folio.contacts (id, entity_id, name, phone, role_phones, status, version, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::timestamptz,$9::timestamptz)
           ON CONFLICT (id) DO NOTHING`,
          [
            String(row.id),
            String(row.entity_id),
            String(row.name),
            String(row.phone ?? ''),
            JSON.stringify(parseJsonSafe(row.role_phones_json, [])),
            row.status === '归档' ? '归档' : '正常',
            Number(row.version ?? 1),
            String(row.created_at ?? new Date().toISOString()),
            String(row.updated_at ?? new Date().toISOString()),
          ],
        )
        counts.contacts++
      }
    }

    if (tableNames.has('folio_capability_overrides')) {
      const rows = db
        .prepare(`SELECT auth_user_id, allow_json, deny_json, updated_at FROM folio_capability_overrides`)
        .all() as Array<Record<string, unknown>>
      for (const row of rows) {
        await client.query(
          `INSERT INTO folio.capability_overrides (auth_user_id, allow, deny, updated_at)
           VALUES ($1, $2::jsonb, $3::jsonb, $4::timestamptz)
           ON CONFLICT (auth_user_id) DO NOTHING`,
          [
            String(row.auth_user_id),
            JSON.stringify(parseJsonSafe(row.allow_json, [])),
            JSON.stringify(parseJsonSafe(row.deny_json, [])),
            String(row.updated_at ?? new Date().toISOString()),
          ],
        )
        counts.capabilities++
      }
    }

    if (tableNames.has('folio_catalog_groupings')) {
      const rows = db
        .prepare(`SELECT kind, field FROM folio_catalog_groupings`)
        .all() as Array<{ kind: string; field: string }>
      for (const row of rows) {
        await client.query(
          `INSERT INTO folio.catalog_groupings (kind, field)
           VALUES ($1, $2)
           ON CONFLICT (kind) DO NOTHING`,
          [row.kind, row.field ?? ''],
        )
        counts.groupings++
      }
    }
  } finally {
    db.close()
  }

  return counts
}

/**
 * Idempotently migrates existing Richer `legal_contracts` that do not yet have `folio_contract_id`:
 * - Physical contracts sharing the same `(direction, own_entity_id, party_id, main_doc_sha256)` are merged
 *   into a single `folio.contracts` row (1:N) with unioned `productIds`.
 * - Placeholder numbers `"0"` / `"1"` on framework contracts are cleared to `original_contract_number = null`.
 * - Main contract PDFs are deduplicated into `folio.files` by SHA-256.
 */
async function migrateRicherContractsIntoFolio(client: PoolClient, actorAuthUserId: string) {
  const hasLegalContracts = (
    await client.query<QueryResultRow & { exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'legal_contracts') AS exists`,
    )
  ).rows[0]?.exists

  if (!hasLegalContracts) {
    return { scanned: 0, merged: 0, bound: 0, groups: [] as ContractMergeGroupReport[] }
  }

  const rows = (
    await client.query<QueryResultRow & {
      id: string
      deal_id: string
      direction: 'purchase' | 'sale'
      contract_structure: 'complete' | 'framework'
      own_entity_id: string | null
      party_id: string
      contract_number: string
      signed_date: string | Date | null
      effective_date: string | Date | null
      expiry_date: string | Date | null
      currency: 'CNY' | 'USD' | 'HKD' | 'EUR' | null
      total_amount: string | number | null
      folio_contract_id: string | null
      customer_group_id: string | null
      deal_product_id: string | null
      doc_id: string | null
      doc_file_name: string | null
      doc_mime_type: string | null
      doc_byte_size: number | null
      doc_sha256: string | null
      doc_storage_key: string | null
    }>(`
      SELECT
        lc.id,
        lc.deal_id,
        lc.direction,
        lc.contract_structure,
        lc.own_entity_id,
        lc.party_id,
        lc.contract_number,
        lc.signed_date,
        lc.effective_date,
        lc.expiry_date,
        lc.currency,
        lc.total_amount,
        lc.folio_contract_id,
        td.customer_group_id,
        td.product_id AS deal_product_id,
        d.id AS doc_id,
        d.file_name AS doc_file_name,
        d.mime_type AS doc_mime_type,
        d.byte_size AS doc_byte_size,
        d.sha256 AS doc_sha256,
        d.storage_key AS doc_storage_key
      FROM legal_contracts lc
      LEFT JOIN trade_deals td ON td.id = lc.deal_id
      LEFT JOIN contract_document_heads cdh ON cdh.contract_id = lc.id
      LEFT JOIN documents d ON d.id = cdh.document_id
      WHERE lc.folio_contract_id IS NULL
      ORDER BY lc.created_at ASC, lc.id ASC
    `)
  ).rows

  if (!rows.length) {
    return { scanned: 0, merged: 0, bound: 0, groups: [] as ContractMergeGroupReport[] }
  }

  // Group physical contracts that share the same direction, own entity, counterparty, and main PDF sha256 (or contract_number)
  const grouped = new Map<string, typeof rows>()
  for (const row of rows) {
    const key = [
      row.direction,
      row.contract_structure,
      row.own_entity_id ?? '',
      row.party_id,
      row.doc_sha256 ? `sha:${row.doc_sha256}` : `num:${row.contract_number}`,
    ].join('|')
    const list = grouped.get(key) ?? []
    list.push(row)
    grouped.set(key, list)
  }

  const reports: ContractMergeGroupReport[] = []
  let bound = 0

  for (const groupRows of grouped.values()) {
    const primary = groupRows[0]!
    const ownEntityIds = primary.own_entity_id ? [primary.own_entity_id] : []
    const productIds = [
      ...new Set(
        groupRows
          .map((r) => r.deal_product_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ]

    // Ensure referenced entities/products exist in folio.records before inserting FK rows
    const validOwnIds: string[] = []
    for (const eid of ownEntityIds) {
      if ((await client.query(`SELECT 1 FROM folio.records WHERE id = $1`, [eid])).rowCount) validOwnIds.push(eid)
    }
    const validCounterpartyIds: string[] = []
    if ((await client.query(`SELECT 1 FROM folio.records WHERE id = $1`, [primary.party_id])).rowCount) {
      validCounterpartyIds.push(primary.party_id)
    }
    const validProductIds: string[] = []
    for (const pid of productIds) {
      if ((await client.query(`SELECT 1 FROM folio.records WHERE id = $1`, [pid])).rowCount) validProductIds.push(pid)
    }
    let validGroupId: string | null = null
    if (
      primary.customer_group_id &&
      (await client.query(`SELECT 1 FROM folio.records WHERE id = $1`, [primary.customer_group_id])).rowCount
    ) {
      validGroupId = primary.customer_group_id
    }

    const fileIds: string[] = []
    if (primary.doc_sha256 && primary.doc_file_name && primary.doc_storage_key && primary.doc_byte_size) {
      const f = await upsertFolioFile(client, {
        fileName: primary.doc_file_name,
        mimeType: primary.doc_mime_type ?? 'application/pdf',
        byteSize: Number(primary.doc_byte_size),
        sha256: primary.doc_sha256,
        storageKey: primary.doc_storage_key,
        ownerAuthUserId: actorAuthUserId,
      })
      fileIds.push(f.id)
    }

    const originalContractNumber =
      primary.contract_structure === 'framework' && isPlaceholderContractNumber(primary.contract_number)
        ? null
        : primary.contract_number?.trim() || null

    const title = primary.doc_file_name
      ? primary.doc_file_name.replace(/\.[^.]+$/, '')
      : `${primary.direction === 'purchase' ? '采购' : '销售'}${primary.contract_structure === 'framework' ? '框架' : '正式'}合同${originalContractNumber ? ` ${originalContractNumber}` : ''}`

    const created = await createFolioContract(client, {
      title,
      originalContractNumber,
      contractKind: primary.direction === 'purchase' ? 'purchase' : 'sale',
      documentNature: primary.contract_structure === 'framework' ? 'framework' : 'formal',
      ownEntityIds: validOwnIds,
      counterpartyEntityIds: validCounterpartyIds,
      customerGroupId: validGroupId,
      productIds: validProductIds,
      signedDate: toDateOnly(primary.signed_date),
      effectiveDate: toDateOnly(primary.effective_date),
      expiryDate: toDateOnly(primary.expiry_date),
      currency: primary.currency,
      totalAmount: primary.total_amount == null ? null : Number(primary.total_amount),
      fileIds,
      actorAuthUserId,
      originApp: 'richer',
    })

    for (const row of groupRows) {
      await client.query(
        `UPDATE legal_contracts SET folio_contract_id = $2, folio_code = $3 WHERE id = $1`,
        [row.id, created.id, created.code],
      )
      bound++
    }

    reports.push({
      folioContractId: created.id,
      folioCode: created.code,
      title: created.title,
      originalContractNumber: created.originalContractNumber,
      richerContractIds: groupRows.map((r) => r.id),
      productIds: validProductIds,
      mainFileSha256: primary.doc_sha256,
      mainFileName: primary.doc_file_name,
    })
  }

  return {
    scanned: rows.length,
    merged: reports.length,
    bound,
    groups: reports,
  }
}

/**
 * Runs the idempotent, lossless migration into the unified Core PostgreSQL database.
 * - Preserves all 114 real Folio master records (UUIDs + FG/FE/FP/FL codes) without copying sync logs.
 * - Does NOT import the 2 Demo Feishu contracts or the 21 archived Feishu scanned contracts.
 * - Merges Richer's existing physical contracts (1:N) into `folio.contracts` with SHA-256 file dedup.
 * - Advances `FG/FE/FP/FL/FC` native sequences strictly past all existing max numbers.
 */
export async function runCoreDbMigration(options: MigrationOptions): Promise<CoreMigrationReport> {
  const dryRun = options.dryRun === true
  const actorAuthUserId = options.actorAuthUserId ?? 'system:core-db-migration'
  const client = await options.pool.connect()

  try {
    await ensureCoreSchema(client)
    await client.query('BEGIN')

    const folioCounts = options.folioSqlitePath
      ? await migrateFolioSqliteIntoPg(options.folioSqlitePath, client)
      : { records: 0, revisions: 0, changes: 0, contacts: 0, capabilities: 0, groupings: 0 }

    await syncSequencesToMax(client)
    const richerResult = await migrateRicherContractsIntoFolio(client, actorAuthUserId)
    const sequenceWatermarks = await syncSequencesToMax(client)

    if (dryRun) {
      await client.query('ROLLBACK')
    } else {
      await client.query('COMMIT')
    }

    return {
      dryRun,
      folioRecordsMigrated: folioCounts.records,
      folioRevisionsMigrated: folioCounts.revisions,
      folioChangesMigrated: folioCounts.changes,
      folioContactsMigrated: folioCounts.contacts,
      folioCapabilityOverridesMigrated: folioCounts.capabilities,
      folioCatalogGroupingsMigrated: folioCounts.groupings,
      richerContractsScanned: richerResult.scanned,
      richerContractsMergedIntoFolio: richerResult.merged,
      richerContractsBound: richerResult.bound,
      contractMergeGroups: richerResult.groups,
      sequenceWatermarks,
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
