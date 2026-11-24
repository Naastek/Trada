import { randomUUID } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import { nextFolioCode, type Queryable } from './sequences.js'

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
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return new Date().toISOString()
}

function toDateOnly(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'string') return value.slice(0, 10)
  return null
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
       WHERE contract_id = ANY($1::text[])
       ORDER BY sort_order ASC, entity_id ASC`,
      [ids],
    ),
    client.query<QueryResultRow & { contract_id: string; product_id: string; sort_order: number }>(
      `SELECT contract_id, product_id, sort_order
       FROM folio.contract_products
       WHERE contract_id = ANY($1::text[])
       ORDER BY sort_order ASC, product_id ASC`,
      [ids],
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
       WHERE cf.contract_id = ANY($1::text[])
       ORDER BY cf.sort_order ASC, f.created_at ASC`,
      [ids],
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

    const existingProducts = new Set(existing.productIds)
    let nextSort = existing.productIds.length
    for (const productId of input.productIds ?? []) {
      if (!productId || existingProducts.has(productId)) continue
      await client.query(
        `INSERT INTO folio.contract_products (contract_id, product_id, sort_order)
         VALUES ($1, $2, $3)`,
        [existing.id, productId, nextSort++],
      )
      existingProducts.add(productId)
    }

    if (fileRecord && !existing.files.some((f) => f.id === fileRecord!.id)) {
      await client.query(
        `INSERT INTO folio.contract_files (contract_id, file_id, sort_order)
         VALUES ($1, $2, $3)`,
        [existing.id, fileRecord.id, existing.files.length],
      )
    }

    return (await getFolioContract(client, existing.id))!
  }

  return createFolioContract(client, {
    title: input.title,
    originalContractNumber: input.originalContractNumber ?? null,
    contractKind: input.direction === 'purchase' ? 'purchase' : 'sale',
    documentNature: input.contractStructure === 'framework' ? 'framework' : 'formal',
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
