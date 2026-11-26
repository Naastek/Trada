import { randomUUID } from 'node:crypto'
import pg, { type QueryResultRow } from 'pg'
import { nextFolioCode, type Queryable } from './sequences.js'

// Keep PostgreSQL DATE values as literal YYYY-MM-DD strings so local/UTC
// timezone conversions can never shift calendar dates backward by 1 day.
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value)

export type FolioContractKind = 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other'
export type FolioDocumentNature = 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
export type FolioContractStatus = 'active' | 'archived'
export type FolioCurrency = 'CNY' | 'USD' | 'HKD' | 'EUR'

export const CONTRACT_KIND_TO_LABEL: Record<FolioContractKind, string> = {
  purchase: '采购合同',
  sale: '销售合同',
  transport: '运输合同',
  tripartite: '三方协议',
  other: '合作/其他协议',
}

export const LABEL_TO_CONTRACT_KIND: Record<string, FolioContractKind> = {
  采购合同: 'purchase',
  销售合同: 'sale',
  运输合同: 'transport',
  三方协议: 'tripartite',
  '合作/其他协议': 'other',
}

export const DOCUMENT_NATURE_TO_LABEL: Record<FolioDocumentNature, string> = {
  formal: '正式合同',
  framework: '框架合同',
  addendum: '补充协议',
  quotation: '报价单',
  other: '其他',
}

export const LABEL_TO_DOCUMENT_NATURE: Record<string, FolioDocumentNature> = {
  正式合同: 'formal',
  框架合同: 'framework',
  补充协议: 'addendum',
  报价单: 'quotation',
  其他: 'other',
}

export interface FolioFileRecord {
  id: string
  fileName: string
  mimeType: string
  byteSize: number
  sha256: string
  storageKey: string
  ownerAuthUserId: string
  createdAt: string
}

export interface FolioContractParty {
  entityId: string
  partySide: 'own' | 'counterparty'
  roleLabel: string | null
  sortOrder: number
}

export interface FolioContract {
  id: string
  code: string
  title: string
  originalContractNumber: string | null
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  parties: FolioContractParty[]
  customerGroupId: string | null
  productIds: string[]
  parentContractId: string | null
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  currency: FolioCurrency | null
  totalAmount: number | null
  status: FolioContractStatus
  partyRolesSummary: string | null
  notes: string | null
  files: FolioFileRecord[]
  version: number
  createdAt: string
  updatedAt: string
}

export interface CreateFolioContractInput {
  id?: string
  code?: string | null
  title: string
  originalContractNumber?: string | null
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  partyRolesSummary?: string | null
  customerGroupId?: string | null
  productIds?: string[]
  parentContractId?: string | null
  signedDate?: string | null
  effectiveDate?: string | null
  expiryDate?: string | null
  currency?: FolioCurrency | null
  totalAmount?: number | null
  status?: FolioContractStatus
  notes?: string | null
  fileIds?: string[]
  actorAuthUserId: string
  actorDisplayName?: string | null
  originApp?: string
}

export interface UpsertFolioFileInput {
  id?: string
  fileName: string
  mimeType: string
  byteSize: number
  sha256: string
  storageKey: string
  ownerAuthUserId: string
}

export interface UpsertRicherContractInput {
  folioContractId?: string | null
  direction: 'purchase' | 'sale'
  contractStructure: 'complete' | 'framework'
  documentNature?: FolioDocumentNature
  title: string
  originalContractNumber?: string | null
  ownEntityId: string
  counterpartyEntityId: string
  customerGroupId?: string | null
  productIds?: string[]
  signedDate?: string | null
  effectiveDate?: string | null
  expiryDate?: string | null
  currency?: FolioCurrency | null
  totalAmount?: number | null
  mainFile?: UpsertFolioFileInput | null
  actorAuthUserId: string
  actorDisplayName?: string | null
  /** When true, authoritatively replaces parties, products, and customerGroupId on an existing 1:1 Folio contract. */
  replaceRelations?: boolean
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return new Date().toISOString()
}

export function toDateOnly(value: unknown): string | null {
  if (!value) return null
  if (typeof value === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim())
    return match ? match[1]! : null
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    const year = value.getFullYear().toString().padStart(4, '0')
    const month = (value.getMonth() + 1).toString().padStart(2, '0')
    const day = value.getDate().toString().padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  return null
}

export type FolioBindingSourceTable = 'customer_groups' | 'own_entities' | 'parties' | 'products'

const FOLIO_BINDING_MATCH_SPEC: Record<FolioBindingSourceTable, { kind: 'groups' | 'entities' | 'products'; fieldKey: string }> = {
  customer_groups: { kind: 'groups', fieldKey: '集团名称' },
  own_entities: { kind: 'entities', fieldKey: '全名' },
  parties: { kind: 'entities', fieldKey: '全名' },
  products: { kind: 'products', fieldKey: '产品名称' },
}

async function hasPublicTable(client: Queryable, tableName: string): Promise<boolean> {
  const res = await client.query<QueryResultRow & { exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1
     ) AS exists`,
    [tableName],
  )
  return Boolean(res.rows[0]?.exists)
}

/**
 * Resolves either a canonical `folio.records.id` or a Richer-local UUID (via
 * `public.folio_source_bindings` or exact name fallback against `folio.records`)
 * to the verified `folio.records.id`.
 */
export async function resolveFolioRecordId(
  client: Queryable,
  sourceTable: FolioBindingSourceTable,
  localOrFolioId: string | null | undefined,
): Promise<string | null> {
  const candidate = localOrFolioId?.trim()
  if (!candidate) return null

  const direct = await client.query<QueryResultRow & { id: string }>(
    `SELECT id FROM folio.records WHERE id = $1 LIMIT 1`,
    [candidate],
  )
  if (direct.rows[0]?.id) return direct.rows[0].id

  if (await hasPublicTable(client, 'folio_source_bindings')) {
    const bound = await client.query<QueryResultRow & { folio_record_id: string }>(
      `SELECT fsb.folio_record_id
       FROM folio_source_bindings fsb
       JOIN folio.records fr ON fr.id = fsb.folio_record_id
       WHERE fsb.source_table = $1 AND fsb.source_id = $2
       ORDER BY CASE WHEN fsb.status = 'active' THEN 0 ELSE 1 END, fsb.updated_at DESC
       LIMIT 1`,
      [sourceTable, candidate],
    )
    if (bound.rows[0]?.folio_record_id) return bound.rows[0].folio_record_id
  }

  // Fallback for pre-Folio legacy Richer records that were never registered in folio_source_bindings:
  // look up the local record's exact trimmed name and match it against canonical folio.records.
  if (await hasPublicTable(client, sourceTable)) {
    const localRow = (
      await client.query<QueryResultRow & { name: string | null }>(
        `SELECT name FROM ${sourceTable} WHERE id = $1 LIMIT 1`,
        [candidate],
      )
    ).rows[0]
    const trimmedName = localRow?.name?.trim()
    if (trimmedName) {
      const spec = FOLIO_BINDING_MATCH_SPEC[sourceTable]
      const candidates = (
        await client.query<QueryResultRow & { id: string; record_name: string | null }>(
          `SELECT id, fields->>$2 AS record_name
           FROM folio.records
           WHERE kind = $1
           ORDER BY CASE WHEN availability = 'available' THEN 0 ELSE 1 END, code ASC NULLS LAST, id ASC`,
          [spec.kind, spec.fieldKey],
        )
      ).rows
      const matched = candidates.find((row) => row.record_name?.trim() === trimmedName)
      if (matched?.id) return matched.id
    }
  }

  return null
}

/**
 * Reverse lookup: resolves a `folio.records.id` to Richer's local `source_id`
 * via `public.folio_source_bindings`, direct ID presence, or exact trimmed name
 * fallback in the target Richer table (`customer_groups`, `own_entities`, `parties`, `products`).
 */
export async function resolveLocalSourceId(
  client: Queryable,
  sourceTable: FolioBindingSourceTable,
  folioRecordId: string | null | undefined,
): Promise<string | null> {
  const candidate = folioRecordId?.trim()
  if (!candidate) return null

  const hasTargetTable = await hasPublicTable(client, sourceTable)

  if (await hasPublicTable(client, 'folio_source_bindings')) {
    const bound = await client.query<QueryResultRow & { source_id: string }>(
      hasTargetTable
        ? `SELECT fsb.source_id
           FROM folio_source_bindings fsb
           JOIN ${sourceTable} local_row ON local_row.id = fsb.source_id
           WHERE fsb.source_table = $1 AND fsb.folio_record_id = $2
           ORDER BY CASE WHEN fsb.status = 'active' THEN 0 ELSE 1 END, fsb.updated_at DESC
           LIMIT 1`
        : `SELECT source_id
           FROM folio_source_bindings
           WHERE source_table = $1 AND folio_record_id = $2
           ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, updated_at DESC
           LIMIT 1`,
      [sourceTable, candidate],
    )
    if (bound.rows[0]?.source_id) return bound.rows[0].source_id
  }

  if (hasTargetTable) {
    const direct = await client.query<QueryResultRow & { id: string }>(
      `SELECT id FROM ${sourceTable} WHERE id = $1 LIMIT 1`,
      [candidate],
    )
    if (direct.rows[0]?.id) return direct.rows[0].id

    const spec = FOLIO_BINDING_MATCH_SPEC[sourceTable]
    const folioRow = (
      await client.query<QueryResultRow & { record_name: string | null }>(
        `SELECT fields->>$2 AS record_name
         FROM folio.records
         WHERE id = $1 AND kind = $3
         LIMIT 1`,
        [candidate, spec.fieldKey, spec.kind],
      )
    ).rows[0]
    const recordName = folioRow?.record_name?.trim()
    if (recordName) {
      const localCandidates = (
        await client.query<QueryResultRow & { id: string; name: string | null }>(
          `SELECT id, name
           FROM ${sourceTable}
           ORDER BY CASE WHEN id LIKE 'FOLIO-%' THEN 0 ELSE 1 END, id ASC`,
        )
      ).rows
      const localMatch = localCandidates.find((row) => row.name?.trim() === recordName)
      if (localMatch?.id) return localMatch.id
    }
  }

  return null
}

/**
 * Deduplicates a file into `folio.files` by SHA-256 and attaches it to an existing `folio.contracts` row.
 */
export async function attachFolioContractFile(
  client: Queryable,
  folioContractId: string,
  fileInput: UpsertFolioFileInput,
): Promise<FolioFileRecord> {
  const fileRecord = await upsertFolioFile(client, fileInput)
  const existing = await client.query<QueryResultRow & { cnt: string | number }>(
    `SELECT count(*) AS cnt FROM folio.contract_files WHERE contract_id = $1`,
    [folioContractId],
  )
  const sortOrder = Number(existing.rows[0]?.cnt ?? 0)
  await client.query(
    `INSERT INTO folio.contract_files (contract_id, file_id, sort_order)
     VALUES ($1, $2, $3)
     ON CONFLICT (contract_id, file_id) DO NOTHING`,
    [folioContractId, fileRecord.id, sortOrder],
  )
  await client.query(`UPDATE folio.contracts SET updated_at = now() WHERE id = $1`, [folioContractId])
  return fileRecord
}

export async function findFolioContractByFileSha256(
  client: Queryable,
  sha256: string,
): Promise<FolioContract | null> {
  const normalized = sha256.trim()
  if (!normalized) return null
  const row = (
    await client.query<QueryResultRow & { contract_id: string }>(
      `SELECT cf.contract_id
       FROM folio.files f
       JOIN folio.contract_files cf ON cf.file_id = f.id
       JOIN folio.contracts c ON c.id = cf.contract_id
       WHERE f.sha256 = $1
       ORDER BY CASE WHEN c.status = 'active' THEN 0 ELSE 1 END, cf.sort_order ASC, c.created_at ASC
       LIMIT 1`,
      [normalized],
    )
  ).rows[0]
  if (!row?.contract_id) return null
  return getFolioContract(client, row.contract_id)
}

/**
 * Deduplicates by SHA-256: if an identical file already exists in `folio.files`,
 * returns that existing row rather than storing a second metadata entry.
 */
export async function upsertFolioFile(client: Queryable, input: UpsertFolioFileInput): Promise<FolioFileRecord> {
  const existing = (
    await client.query<QueryResultRow & {
      id: string
      file_name: string
      mime_type: string
      byte_size: number
      sha256: string
      storage_key: string
      owner_auth_user_id: string
      created_at: Date | string
    }>(`SELECT * FROM folio.files WHERE sha256 = $1 ORDER BY created_at ASC LIMIT 1`, [input.sha256])
  ).rows[0]

  if (existing) {
    return {
      id: existing.id,
      fileName: existing.file_name,
      mimeType: existing.mime_type,
      byteSize: Number(existing.byte_size),
      sha256: existing.sha256,
      storageKey: existing.storage_key,
      ownerAuthUserId: existing.owner_auth_user_id,
      createdAt: toIso(existing.created_at),
    }
  }

  const id = input.id ?? randomUUID()
  const inserted = (
    await client.query<QueryResultRow & {
      id: string
      file_name: string
      mime_type: string
      byte_size: number
      sha256: string
      storage_key: string
      owner_auth_user_id: string
      created_at: Date | string
    }>(
      `INSERT INTO folio.files (id, file_name, mime_type, byte_size, sha256, storage_key, owner_auth_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [id, input.fileName, input.mimeType, input.byteSize, input.sha256, input.storageKey, input.ownerAuthUserId],
    )
  ).rows[0]!

  return {
    id: inserted.id,
    fileName: inserted.file_name,
    mimeType: inserted.mime_type,
    byteSize: Number(inserted.byte_size),
    sha256: inserted.sha256,
    storageKey: inserted.storage_key,
    ownerAuthUserId: inserted.owner_auth_user_id,
    createdAt: toIso(inserted.created_at),
  }
}

export async function createFolioContract(client: Queryable, input: CreateFolioContractInput): Promise<FolioContract> {
  const id = input.id ?? randomUUID()
  const code = input.code?.trim() || (await nextFolioCode(client, 'contracts'))
  const status: FolioContractStatus = input.status ?? 'active'
  const ownEntityIds = [...new Set(input.ownEntityIds.filter(Boolean))]
  const counterpartyEntityIds = [...new Set(input.counterpartyEntityIds.filter(Boolean))]
  const productIds = [...new Set((input.productIds ?? []).filter(Boolean))]
  const fileIds = [...new Set((input.fileIds ?? []).filter(Boolean))]
  const currency = input.totalAmount != null ? (input.currency ?? 'CNY') : (input.currency ?? null)
  const originalNumber = input.originalContractNumber?.trim() || null

  if (input.parentContractId && input.parentContractId === id) {
    throw new Error('前序合同不能指向自身')
  }
  if (input.effectiveDate && input.expiryDate && input.expiryDate < input.effectiveDate) {
    throw new Error('合同到期日不能早于约定生效日')
  }

  await client.query(
    `INSERT INTO folio.contracts (
      id, code, title, original_contract_number, contract_kind, document_nature,
      customer_group_id, parent_contract_id, signed_date, effective_date, expiry_date,
      currency, total_amount, status, party_roles_summary, notes, version
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,1)`,
    [
      id,
      code,
      input.title.trim(),
      originalNumber,
      input.contractKind,
      input.documentNature,
      input.customerGroupId ?? null,
      input.parentContractId ?? null,
      input.signedDate ?? null,
      input.effectiveDate ?? null,
      input.expiryDate ?? null,
      currency,
      input.totalAmount ?? null,
      status,
      input.partyRolesSummary?.trim() || null,
      input.notes?.trim() || null,
    ],
  )

  for (const [idx, entityId] of ownEntityIds.entries()) {
    await client.query(
      `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
       VALUES ($1, $2, $3, 'own', NULL, $4)`,
      [randomUUID(), id, entityId, idx],
    )
  }
  for (const [idx, entityId] of counterpartyEntityIds.entries()) {
    await client.query(
      `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
       VALUES ($1, $2, $3, 'counterparty', NULL, $4)`,
      [randomUUID(), id, entityId, idx],
    )
  }
  for (const [idx, productId] of productIds.entries()) {
    await client.query(
      `INSERT INTO folio.contract_products (contract_id, product_id, sort_order)
       VALUES ($1, $2, $3)`,
      [id, productId, idx],
    )
  }
  for (const [idx, fileId] of fileIds.entries()) {
    await client.query(
      `INSERT INTO folio.contract_files (contract_id, file_id, sort_order)
       VALUES ($1, $2, $3)`,
      [id, fileId, idx],
    )
  }

  await client.query(
    `INSERT INTO folio.record_changes (
      id, record_id, kind, code, label, version, action, origin_system, origin_app,
      actor_auth_user_id, actor_display_name, field_changes, evidence
    ) VALUES ($1, $2, 'contracts', $3, $4, 1, 'created', $5, $6, $7, $8, '[]'::jsonb, '{"kind":"local","exactFieldEvidence":true}'::jsonb)`,
    [
      randomUUID(),
      id,
      code,
      input.title.trim(),
      input.originApp ? 'application' : 'folio',
      input.originApp ?? null,
      input.actorAuthUserId,
      input.actorDisplayName ?? null,
    ],
  )

  return (await getFolioContract(client, id))!
}

export interface UpdateFolioContractInput {
  expectedVersion: number
  title: string
  originalContractNumber?: string | null
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  partyRolesSummary?: string | null
  customerGroupId?: string | null
  productIds?: string[]
  parentContractId?: string | null
  signedDate?: string | null
  effectiveDate?: string | null
  expiryDate?: string | null
  currency?: FolioCurrency | null
  totalAmount?: number | null
  status: FolioContractStatus
  notes?: string | null
  fileIds?: string[]
  actorAuthUserId: string
  actorDisplayName?: string | null
  originApp?: string
}

export async function updateFolioContract(
  client: Queryable,
  id: string,
  input: UpdateFolioContractInput,
): Promise<FolioContract> {
  const existing = await getFolioContract(client, id)
  if (!existing) throw new Error('合同不存在')
  if (existing.version !== input.expectedVersion) throw new Error('合同已被其他人修改，请刷新后重试')
  if (input.parentContractId && input.parentContractId === id) {
    throw new Error('前序合同不能指向自身')
  }
  if (input.effectiveDate && input.expiryDate && input.expiryDate < input.effectiveDate) {
    throw new Error('合同到期日不能早于约定生效日')
  }

  const nextVersion = existing.version + 1
  const currency = input.totalAmount != null ? (input.currency ?? 'CNY') : (input.currency ?? null)
  const originalNumber = input.originalContractNumber?.trim() || null

  await client.query(
    `UPDATE folio.contracts
     SET title = $2,
         original_contract_number = $3,
         contract_kind = $4,
         document_nature = $5,
         customer_group_id = $6,
         parent_contract_id = $7,
         signed_date = $8,
         effective_date = $9,
         expiry_date = $10,
         currency = $11,
         total_amount = $12,
         status = $13,
         party_roles_summary = $14,
         notes = $15,
         version = $16,
         updated_at = now()
     WHERE id = $1`,
    [
      id,
      input.title.trim(),
      originalNumber,
      input.contractKind,
      input.documentNature,
      input.customerGroupId ?? null,
      input.parentContractId ?? null,
      input.signedDate ?? null,
      input.effectiveDate ?? null,
      input.expiryDate ?? null,
      currency,
      input.totalAmount ?? null,
      input.status,
      input.partyRolesSummary?.trim() || null,
      input.notes?.trim() || null,
      nextVersion,
    ],
  )

  const ownEntityIds = [...new Set(input.ownEntityIds.filter(Boolean))]
  const counterpartyEntityIds = [...new Set(input.counterpartyEntityIds.filter(Boolean))]
  const productIds = [...new Set((input.productIds ?? []).filter(Boolean))]
  const fileIds = [...new Set((input.fileIds ?? []).filter(Boolean))]

  await client.query(`DELETE FROM folio.contract_parties WHERE contract_id = $1`, [id])
  for (const [idx, entityId] of ownEntityIds.entries()) {
    await client.query(
      `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
       VALUES ($1, $2, $3, 'own', NULL, $4)`,
      [randomUUID(), id, entityId, idx],
    )
  }
  for (const [idx, entityId] of counterpartyEntityIds.entries()) {
    await client.query(
      `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
       VALUES ($1, $2, $3, 'counterparty', NULL, $4)`,
      [randomUUID(), id, entityId, idx],
    )
  }

  await client.query(`DELETE FROM folio.contract_products WHERE contract_id = $1`, [id])
  for (const [idx, productId] of productIds.entries()) {
    await client.query(
      `INSERT INTO folio.contract_products (contract_id, product_id, sort_order) VALUES ($1, $2, $3)`,
      [id, productId, idx],
    )
  }

  await client.query(`DELETE FROM folio.contract_files WHERE contract_id = $1`, [id])
  for (const [idx, fileId] of fileIds.entries()) {
    await client.query(
      `INSERT INTO folio.contract_files (contract_id, file_id, sort_order) VALUES ($1, $2, $3)`,
      [id, fileId, idx],
    )
  }

  await client.query(
    `INSERT INTO folio.record_changes (
      id, record_id, kind, code, label, version, action, origin_system, origin_app,
      actor_auth_user_id, actor_display_name, field_changes, evidence
    ) VALUES ($1, $2, 'contracts', $3, $4, $5, 'updated', $6, $7, $8, $9, '[]'::jsonb, '{"kind":"local","exactFieldEvidence":true}'::jsonb)`,
    [
      randomUUID(),
      id,
      existing.code,
      input.title.trim(),
      nextVersion,
      input.originApp ? 'application' : 'folio',
      input.originApp ?? null,
      input.actorAuthUserId,
      input.actorDisplayName ?? null,
    ],
  )

  return (await getFolioContract(client, id))!
}

export async function getFolioContract(client: Queryable, id: string): Promise<FolioContract | null> {
  const list = await listFolioContracts(client, { id })
  return list[0] ?? null
}

export async function listFolioContracts(
  client: Queryable,
  filters: {
    id?: string
    status?: FolioContractStatus
    contractKinds?: FolioContractKind[]
    query?: string
  } = {},
): Promise<FolioContract[]> {
  const conditions: string[] = []
  const params: unknown[] = []
  let idx = 1

  if (filters.id) {
    conditions.push(`c.id = $${idx++}`)
    params.push(filters.id)
  }
  if (filters.status) {
    conditions.push(`c.status = $${idx++}`)
    params.push(filters.status)
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const rows = (
    await client.query<QueryResultRow & {
      id: string
      code: string
      title: string
      original_contract_number: string | null
      contract_kind: FolioContractKind
      document_nature: FolioDocumentNature
      customer_group_id: string | null
      parent_contract_id: string | null
      signed_date: Date | string | null
      effective_date: Date | string | null
      expiry_date: Date | string | null
      currency: FolioCurrency | null
      total_amount: string | number | null
      status: FolioContractStatus
      party_roles_summary: string | null
      notes: string | null
      version: number
      created_at: Date | string
      updated_at: Date | string
    }>(`SELECT * FROM folio.contracts c ${where} ORDER BY c.updated_at DESC, c.code DESC`, params)
  ).rows

  if (!rows.length) return []

  const ids = rows.map((r) => r.id)
  const inPlaceholders = ids.map((_, i) => `$${i + 1}`).join(', ')
  const [partyRows, productRows, fileRows] = await Promise.all([
    client.query<QueryResultRow & {
      contract_id: string
      entity_id: string
      party_side: 'own' | 'counterparty'
      role_label: string | null
      sort_order: number
    }>(
      `SELECT contract_id, entity_id, party_side, role_label, sort_order
       FROM folio.contract_parties
       WHERE contract_id IN (${inPlaceholders})
       ORDER BY sort_order ASC, entity_id ASC`,
      ids,
    ),
    client.query<QueryResultRow & { contract_id: string; product_id: string; sort_order: number }>(
      `SELECT contract_id, product_id, sort_order
       FROM folio.contract_products
       WHERE contract_id IN (${inPlaceholders})
       ORDER BY sort_order ASC, product_id ASC`,
      ids,
    ),
    client.query<QueryResultRow & {
      contract_id: string
      id: string
      file_name: string
      mime_type: string
      byte_size: number
      sha256: string
      storage_key: string
      owner_auth_user_id: string
      created_at: Date | string
    }>(
      `SELECT cf.contract_id, f.id, f.file_name, f.mime_type, f.byte_size, f.sha256, f.storage_key, f.owner_auth_user_id, f.created_at
       FROM folio.contract_files cf
       JOIN folio.files f ON f.id = cf.file_id
       WHERE cf.contract_id IN (${inPlaceholders})
       ORDER BY cf.sort_order ASC, f.created_at ASC`,
      ids,
    ),
  ])

  const partiesByContract = new Map<string, FolioContractParty[]>()
  for (const row of partyRows.rows) {
    const list = partiesByContract.get(row.contract_id) ?? []
    list.push({
      entityId: row.entity_id,
      partySide: row.party_side,
      roleLabel: row.role_label,
      sortOrder: Number(row.sort_order),
    })
    partiesByContract.set(row.contract_id, list)
  }

  const productsByContract = new Map<string, string[]>()
  for (const row of productRows.rows) {
    const list = productsByContract.get(row.contract_id) ?? []
    list.push(row.product_id)
    productsByContract.set(row.contract_id, list)
  }

  const filesByContract = new Map<string, FolioFileRecord[]>()
  for (const row of fileRows.rows) {
    const list = filesByContract.get(row.contract_id) ?? []
    list.push({
      id: row.id,
      fileName: row.file_name,
      mimeType: row.mime_type,
      byteSize: Number(row.byte_size),
      sha256: row.sha256,
      storageKey: row.storage_key,
      ownerAuthUserId: row.owner_auth_user_id,
      createdAt: toIso(row.created_at),
    })
    filesByContract.set(row.contract_id, list)
  }

  const q = filters.query?.trim().toLowerCase() ?? ''
  return rows
    .map((row): FolioContract => {
      const parties = partiesByContract.get(row.id) ?? []
      return {
        id: row.id,
        code: row.code,
        title: row.title,
        originalContractNumber: row.original_contract_number,
        contractKind: row.contract_kind,
        documentNature: row.document_nature,
        ownEntityIds: parties.filter((p) => p.partySide === 'own').map((p) => p.entityId),
        counterpartyEntityIds: parties.filter((p) => p.partySide === 'counterparty').map((p) => p.entityId),
        parties,
        customerGroupId: row.customer_group_id,
        productIds: productsByContract.get(row.id) ?? [],
        parentContractId: row.parent_contract_id,
        signedDate: toDateOnly(row.signed_date),
        effectiveDate: toDateOnly(row.effective_date),
        expiryDate: toDateOnly(row.expiry_date),
        currency: row.currency,
        totalAmount: row.total_amount == null ? null : Number(row.total_amount),
        status: row.status,
        partyRolesSummary: row.party_roles_summary,
        notes: row.notes,
        files: filesByContract.get(row.id) ?? [],
        version: Number(row.version),
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
      }
    })
    .filter((contract) => {
      if (filters.contractKinds?.length && !filters.contractKinds.includes(contract.contractKind)) {
        return false
      }
      if (!q) return true
      return (
        contract.code.toLowerCase().includes(q) ||
        contract.title.toLowerCase().includes(q) ||
        (contract.originalContractNumber?.toLowerCase().includes(q) ?? false) ||
        (contract.notes?.toLowerCase().includes(q) ?? false)
      )
    })
}

/**
 * Called by Richer inside its `BEGIN ... COMMIT` transaction when registering or revising a legal contract.
 * - If `folioContractId` is provided: binds to that existing Folio contract, unions `productIds`, and
 *   dedup-attaches `mainFile` if provided.
 * - If `folioContractId` is omitted: creates a new `folio.contracts` row with a native `FC-xxxxxx` code
 *   in the exact same database transaction.
 */
export async function upsertFolioContractFromRicher(
  client: Queryable,
  input: UpsertRicherContractInput,
): Promise<FolioContract> {
  let fileRecord: FolioFileRecord | null = null
  if (input.mainFile) {
    fileRecord = await upsertFolioFile(client, input.mainFile)
  }

  if (input.folioContractId) {
    const existing = await getFolioContract(client, input.folioContractId)
    if (!existing) {
      throw new Error(`Folio 合同不存在：${input.folioContractId}`)
    }

    const replaceRelations = Boolean(input.replaceRelations)
    if (replaceRelations) {
      if (input.ownEntityId) {
        await client.query(`DELETE FROM folio.contract_parties WHERE contract_id = $1 AND party_side = 'own'`, [existing.id])
        await client.query(
          `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
           VALUES ($1, $2, $3, 'own', NULL, 0)`,
          [randomUUID(), existing.id, input.ownEntityId],
        )
      }
      if (input.counterpartyEntityId) {
        await client.query(`DELETE FROM folio.contract_parties WHERE contract_id = $1 AND party_side = 'counterparty'`, [existing.id])
        await client.query(
          `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
           VALUES ($1, $2, $3, 'counterparty', NULL, 0)`,
          [randomUUID(), existing.id, input.counterpartyEntityId],
        )
      }
    } else {
      if (input.ownEntityId && !existing.ownEntityIds.includes(input.ownEntityId)) {
        await client.query(
          `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
           VALUES ($1, $2, $3, 'own', NULL, $4)`,
          [randomUUID(), existing.id, input.ownEntityId, existing.ownEntityIds.length],
        )
      }
      if (input.counterpartyEntityId && !existing.counterpartyEntityIds.includes(input.counterpartyEntityId)) {
        await client.query(
          `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
           VALUES ($1, $2, $3, 'counterparty', NULL, $4)`,
          [randomUUID(), existing.id, input.counterpartyEntityId, existing.counterpartyEntityIds.length],
        )
      }
    }

    const nextTitle = input.title?.trim() || existing.title
    const nextDocumentNature = input.documentNature ?? existing.documentNature
    const nextGroupId = replaceRelations
      ? (input.customerGroupId !== undefined ? input.customerGroupId : existing.customerGroupId)
      : (existing.customerGroupId ?? input.customerGroupId ?? null)
    const nextSignedDate = input.signedDate !== undefined ? input.signedDate : existing.signedDate
    const nextEffectiveDate = input.effectiveDate !== undefined ? input.effectiveDate : existing.effectiveDate
    const nextExpiryDate = input.expiryDate !== undefined ? input.expiryDate : existing.expiryDate
    const nextCurrency = input.currency !== undefined ? input.currency : existing.currency
    const nextTotalAmount = input.totalAmount !== undefined ? input.totalAmount : existing.totalAmount
    const nextOriginalNumber =
      input.originalContractNumber !== undefined ? (input.originalContractNumber?.trim() || null) : existing.originalContractNumber

    await client.query(
      `UPDATE folio.contracts
       SET title = $2,
           document_nature = $3,
           customer_group_id = $4,
           original_contract_number = $5,
           signed_date = $6,
           effective_date = $7,
           expiry_date = $8,
           currency = $9,
           total_amount = $10,
           updated_at = now()
       WHERE id = $1`,
      [
        existing.id,
        nextTitle,
        nextDocumentNature,
        nextGroupId,
        nextOriginalNumber,
        nextSignedDate ?? null,
        nextEffectiveDate ?? null,
        nextExpiryDate ?? null,
        nextCurrency ?? null,
        nextTotalAmount ?? null,
      ],
    )

    if (replaceRelations && input.productIds !== undefined) {
      await client.query(`DELETE FROM folio.contract_products WHERE contract_id = $1`, [existing.id])
      const uniqueProducts = [...new Set(input.productIds.filter(Boolean))]
      for (const [sortOrder, productId] of uniqueProducts.entries()) {
        await client.query(
          `INSERT INTO folio.contract_products (contract_id, product_id, sort_order)
           VALUES ($1, $2, $3)
           ON CONFLICT (contract_id, product_id) DO NOTHING`,
          [existing.id, productId, sortOrder],
        )
      }
    } else {
      const existingProducts = new Set(existing.productIds)
      let nextSort = existing.productIds.length
      for (const productId of input.productIds ?? []) {
        if (!productId || existingProducts.has(productId)) continue
        await client.query(
          `INSERT INTO folio.contract_products (contract_id, product_id, sort_order)
           VALUES ($1, $2, $3)
           ON CONFLICT (contract_id, product_id) DO NOTHING`,
          [existing.id, productId, nextSort++],
        )
        existingProducts.add(productId)
      }
    }

    if (fileRecord && !existing.files.some((f) => f.id === fileRecord!.id)) {
      await client.query(
        `INSERT INTO folio.contract_files (contract_id, file_id, sort_order)
         VALUES ($1, $2, $3)
         ON CONFLICT (contract_id, file_id) DO NOTHING`,
        [existing.id, fileRecord.id, existing.files.length],
      )
    }

    return (await getFolioContract(client, existing.id))!
  }

  return createFolioContract(client, {
    title: input.title,
    originalContractNumber: input.originalContractNumber ?? null,
    contractKind: input.direction === 'purchase' ? 'purchase' : 'sale',
    documentNature: input.documentNature ?? (input.contractStructure === 'framework' ? 'framework' : 'formal'),
    ownEntityIds: [input.ownEntityId],
    counterpartyEntityIds: [input.counterpartyEntityId],
    customerGroupId: input.customerGroupId ?? null,
    productIds: input.productIds ?? [],
    signedDate: input.signedDate ?? null,
    effectiveDate: input.effectiveDate ?? null,
    expiryDate: input.expiryDate ?? null,
    currency: input.currency ?? null,
    totalAmount: input.totalAmount ?? null,
    fileIds: fileRecord ? [fileRecord.id] : [],
    actorAuthUserId: input.actorAuthUserId,
    actorDisplayName: input.actorDisplayName ?? null,
    originApp: 'richer',
  })
}
