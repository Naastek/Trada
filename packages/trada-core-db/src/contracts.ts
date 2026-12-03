import { randomUUID } from 'node:crypto'
import pg, { type QueryResultRow } from 'pg'
import { nextFolioCode, type Queryable } from './sequences.js'

// Keep PostgreSQL DATE values as literal YYYY-MM-DD strings so local/UTC
// timezone conversions can never shift calendar dates backward by 1 day.
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value)

export type FolioContractKind = 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other'
export type FolioDocumentNature = 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
export type FolioContractLiveStatus = 'active' | 'archived'
export type FolioContractStatus = FolioContractLiveStatus | 'deleted'
export const FOLIO_CONTRACT_RETENTION_DAYS = 30
export type FolioCurrency = 'CNY' | 'USD' | 'HKD' | 'EUR'
export type QuotaDeductionBasis = 'auto_direction' | 'outbound' | 'received'
export type FolioPricingMode = 'unit_price' | 'total_amount'
export type FolioTaxBasis = 'tax_inclusive' | 'tax_exclusive'
export type FolioPriceBasis = 'delivered' | 'ex_works'
export type FolioCommercialTermsScope = 'unified' | 'per_product'
export const FOLIO_TRADE_TERMS = [
  'EXW',
  'FCA',
  'FAS',
  'FOB',
  'CFR',
  'CIF',
  'CPT',
  'CIP',
  'DAP',
  'DPU',
  'DDP',
] as const
export type FolioTradeTerm = (typeof FOLIO_TRADE_TERMS)[number]

export function folioTradeTermToPriceBasis(term: FolioTradeTerm | string | null | undefined): FolioPriceBasis | null {
  if (!term) return null
  if (term === 'EXW' || term === 'FCA' || term === 'FAS' || term === 'FOB') return 'ex_works'
  if ((FOLIO_TRADE_TERMS as readonly string[]).includes(term)) return 'delivered'
  return null
}

export interface FolioContractProductQuota {
  id: string
  productId: string
  agreedQuantity: number | null
  agreedUnit: string | null
  unitWeightKg: number | null
  agreedQtyTon: number | null
  quotaDeductionBasis: QuotaDeductionBasis
  pricingMode: FolioPricingMode
  unitPrice: number | null
  lineTotalAmount: number | null
  taxRate: number | null
  taxBasis: FolioTaxBasis | null
  tradeTerm: FolioTradeTerm | null
  priceBasis: FolioPriceBasis | null
  paymentDays: number | null
  sortOrder: number
}

export type PriceFreeFolioContractProductQuota = Omit<
  FolioContractProductQuota,
  'pricingMode' | 'unitPrice' | 'lineTotalAmount' | 'taxRate' | 'taxBasis' | 'tradeTerm' | 'priceBasis' | 'paymentDays'
>

export interface FolioContractProductQuotaInput {
  productId: string
  agreedQuantity?: number | null
  agreedUnit?: string | null
  unitWeightKg?: number | null
  agreedQtyTon?: number | null
  quotaDeductionBasis?: QuotaDeductionBasis
  pricingMode?: FolioPricingMode
  unitPrice?: number | null
  lineTotalAmount?: number | null
  taxRate?: number | null
  taxBasis?: FolioTaxBasis | null
  tradeTerm?: FolioTradeTerm | null
  priceBasis?: FolioPriceBasis | null
  paymentDays?: number | null
}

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
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  parties: FolioContractParty[]
  customerGroupId: string | null
  productIds: string[]
  productQuotas: FolioContractProductQuota[]
  parentContractId: string | null
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  currency: FolioCurrency | null
  totalAmount: number | null
  commercialTermsScope: FolioCommercialTermsScope
  taxBasis: FolioTaxBasis | null
  tradeTerm: FolioTradeTerm | null
  priceBasis: FolioPriceBasis | null
  paymentDays: number | null
  status: FolioContractStatus
  deletedAt?: string | null
  purgeAt?: string | null
  deletedByAuthUserId?: string | null
  deletedByDisplayName?: string | null
  preDeleteStatus?: FolioContractLiveStatus | null
  createdByAuthUserId?: string | null
  createdByDisplayName?: string | null
  partyRolesSummary: string | null
  notes: string | null
  files: FolioFileRecord[]
  version: number
  createdAt: string
  updatedAt: string
}

export type PriceFreeFolioContract = Omit<
  FolioContract,
  | 'currency'
  | 'totalAmount'
  | 'commercialTermsScope'
  | 'taxBasis'
  | 'tradeTerm'
  | 'priceBasis'
  | 'paymentDays'
  | 'productQuotas'
> & {
  productQuotas: PriceFreeFolioContractProductQuota[]
}

export interface CreateFolioContractInput {
  id?: string
  code?: string | null
  title: string
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  partyRolesSummary?: string | null
  customerGroupId?: string | null
  productIds?: string[]
  productQuotas?: FolioContractProductQuotaInput[]
  parentContractId?: string | null
  signedDate?: string | null
  effectiveDate?: string | null
  expiryDate?: string | null
  currency?: FolioCurrency | null
  totalAmount?: number | null
  commercialTermsScope?: FolioCommercialTermsScope
  taxBasis?: FolioTaxBasis | null
  tradeTerm?: FolioTradeTerm | null
  priceBasis?: FolioPriceBasis | null
  paymentDays?: number | null
  status?: FolioContractLiveStatus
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
  ownEntityId: string
  counterpartyEntityId: string
  customerGroupId?: string | null
  productIds?: string[]
  productQuotas?: FolioContractProductQuotaInput[]
  signedDate?: string | null
  effectiveDate?: string | null
  expiryDate?: string | null
  currency?: FolioCurrency | null
  totalAmount?: number | null
  commercialTermsScope?: FolioCommercialTermsScope
  taxBasis?: FolioTaxBasis | null
  tradeTerm?: FolioTradeTerm | null
  priceBasis?: FolioPriceBasis | null
  paymentDays?: number | null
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
  options: { includeDeleted?: boolean } = {},
): Promise<FolioContract | null> {
  const normalized = sha256.trim()
  if (!normalized) return null
  const includeDeleted = Boolean(options.includeDeleted)
  const whereStatus = includeDeleted
    ? `(c.status IN ('active', 'archived') OR (c.status = 'deleted' AND c.deleted_at > now() - interval '30 days'))`
    : `c.status IN ('active', 'archived')`
  const orderExpr = includeDeleted
    ? `CASE WHEN c.status = 'active' THEN 0 WHEN c.status = 'archived' THEN 1 ELSE 2 END`
    : `CASE WHEN c.status = 'active' THEN 0 ELSE 1 END`
  const row = (
    await client.query<QueryResultRow & { contract_id: string }>(
      `SELECT cf.contract_id
       FROM folio.files f
       JOIN folio.contract_files cf ON cf.file_id = f.id
       JOIN folio.contracts c ON c.id = cf.contract_id
       WHERE f.sha256 = $1
         AND ${whereStatus}
       ORDER BY ${orderExpr}, cf.sort_order ASC, c.created_at ASC
       LIMIT 1`,
      [normalized],
    )
  ).rows[0]
  if (!row?.contract_id) return null
  return getFolioContract(client, row.contract_id, { includeDeleted })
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

function roundDecimals(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round((value + Number.EPSILON) * factor) / factor
}

function normalizePositiveNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  return num
}

function normalizeNonNegativeNumber(value: number | string | null | undefined, digits?: number): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num) || num < 0) return null
  return digits !== undefined ? roundDecimals(num, digits) : num
}

function normalizeTaxRate(value: number | string | null | undefined): number | null {
  const num = normalizeNonNegativeNumber(value, 2)
  if (num === null || num > 100) return null
  return num
}

function normalizePaymentDays(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(num) || num < 0 || num > 3650) return null
  return num
}

function normalizePricingMode(value: string | null | undefined): FolioPricingMode {
  return value === 'total_amount' ? 'total_amount' : 'unit_price'
}

function normalizeTaxBasis(value: string | null | undefined): FolioTaxBasis | null {
  return value === 'tax_inclusive' || value === 'tax_exclusive' ? value : null
}

function normalizePriceBasis(value: string | null | undefined): FolioPriceBasis | null {
  return value === 'delivered' || value === 'ex_works' ? value : null
}

function normalizeTradeTerm(value: string | null | undefined): FolioTradeTerm | null {
  const trimmed = value?.trim().toUpperCase()
  return trimmed && (FOLIO_TRADE_TERMS as readonly string[]).includes(trimmed) ? (trimmed as FolioTradeTerm) : null
}

function normalizeCommercialTermsScope(value: string | null | undefined): FolioCommercialTermsScope {
  return value === 'per_product' ? 'per_product' : 'unified'
}

export async function getFolioFileById(client: Queryable, fileId: string): Promise<FolioFileRecord | null> {
  const row = (
    await client.query<QueryResultRow & {
      id: string
      file_name: string
      mime_type: string
      byte_size: number
      sha256: string
      storage_key: string
      owner_auth_user_id: string
      created_at: Date | string
    }>(`SELECT * FROM folio.files WHERE id = $1 LIMIT 1`, [fileId])
  ).rows[0]
  if (!row) return null
  return {
    id: row.id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size),
    sha256: row.sha256,
    storageKey: row.storage_key,
    ownerAuthUserId: row.owner_auth_user_id,
    createdAt: toIso(row.created_at),
  }
}

export function normalizeQuotaDeductionBasis(value: string | null | undefined): QuotaDeductionBasis {
  if (value === 'outbound' || value === 'received' || value === 'auto_direction') return value
  return 'auto_direction'
}

export function isTonUnit(unit: string | null | undefined): boolean {
  const normalized = (unit ?? '').trim().toLowerCase()
  return normalized === '吨' || normalized === 't' || normalized === 'ton' || normalized === 'tons' || normalized === 'mt'
}

export function extractProductUnitWeightKgFromFields(fields: Record<string, unknown> | null | undefined): number | null {
  if (!fields) return null
  const convert = (amountRaw: unknown, unitRaw: unknown): number | null => {
    const amount = normalizePositiveNumber(amountRaw as number | string | null | undefined)
    if (amount === null) return null
    const unit = typeof unitRaw === 'string' ? unitRaw.trim().toLowerCase() : ''
    if (unit === 'kg' || unit === '千克' || unit === '公斤') return roundDecimals(amount, 4)
    if (unit === 'g' || unit === '克') return roundDecimals(amount / 1000, 4)
    if (unit === 't' || unit === '吨' || unit === 'ton' || unit === 'mt') return roundDecimals(amount * 1000, 4)
    return null
  }
  return (
    convert(fields['每包装净重'], fields['净重单位']) ??
    convert(fields['每包装净含量'], fields['计量单位']) ??
    null
  )
}

export function extractProductPackageUnitFromFields(fields: Record<string, unknown> | null | undefined): string | null {
  if (!fields) return null
  const unit = typeof fields['包装单位'] === 'string' ? fields['包装单位'].trim() : ''
  return unit || null
}

export function computeAgreedQtyTon(
  agreedQuantity: number | null | undefined,
  agreedUnit: string | null | undefined,
  unitWeightKg: number | null | undefined,
  explicitTon?: number | null | undefined,
): number | null {
  const explicit = normalizePositiveNumber(explicitTon)
  if (explicit !== null) return roundDecimals(explicit, 3)
  const qty = normalizePositiveNumber(agreedQuantity)
  if (qty === null) return null
  if (isTonUnit(agreedUnit)) return roundDecimals(qty, 3)
  const weight = normalizePositiveNumber(unitWeightKg)
  if (weight !== null) return roundDecimals((qty * weight) / 1000, 3)
  return null
}

async function loadProductPackagingMap(
  client: Queryable,
  productIds: string[],
): Promise<Map<string, { unitWeightKg: number | null; packageUnit: string | null }>> {
  const uniqueIds = [...new Set(productIds.filter(Boolean))]
  const map = new Map<string, { unitWeightKg: number | null; packageUnit: string | null }>()
  if (!uniqueIds.length) return map
  const placeholders = uniqueIds.map((_, i) => `$${i + 1}`).join(', ')
  const rows = (
    await client.query<QueryResultRow & { id: string; fields: Record<string, unknown> | null }>(
      `SELECT id, fields FROM folio.records WHERE id IN (${placeholders})`,
      uniqueIds,
    )
  ).rows
  for (const row of rows) {
    map.set(row.id, {
      unitWeightKg: extractProductUnitWeightKgFromFields(row.fields),
      packageUnit: extractProductPackageUnitFromFields(row.fields),
    })
  }
  return map
}

async function syncContractProductQuotas(
  client: Queryable,
  contractId: string,
  options: {
    productIds?: string[]
    productQuotas?: FolioContractProductQuotaInput[]
    replace: boolean
    existingQuotas?: FolioContractProductQuota[]
  },
): Promise<void> {
  const existingByProduct = new Map((options.existingQuotas ?? []).map((q) => [q.productId, q]))
  const quotaInputByProduct = new Map<string, FolioContractProductQuotaInput>()
  for (const item of options.productQuotas ?? []) {
    const pid = item.productId?.trim()
    if (!pid) continue
    quotaInputByProduct.set(pid, { ...item, productId: pid })
  }

  const orderedProductIds: string[] = []
  const appendUnique = (id: string | null | undefined) => {
    const trimmed = id?.trim()
    if (trimmed && !orderedProductIds.includes(trimmed)) orderedProductIds.push(trimmed)
  }

  if (options.replace) {
    for (const pid of options.productIds ?? []) appendUnique(pid)
    for (const pid of quotaInputByProduct.keys()) appendUnique(pid)
  } else {
    for (const q of options.existingQuotas ?? []) appendUnique(q.productId)
    for (const pid of options.productIds ?? []) appendUnique(pid)
    for (const pid of quotaInputByProduct.keys()) appendUnique(pid)
  }

  const packagingMap = await loadProductPackagingMap(client, orderedProductIds)

  if (options.replace) {
    if (orderedProductIds.length === 0) {
      await client.query(`DELETE FROM folio.contract_products WHERE contract_id = $1`, [contractId])
      return
    }
    const placeholders = orderedProductIds.map((_, i) => `$${i + 2}`).join(', ')
    await client.query(
      `DELETE FROM folio.contract_products WHERE contract_id = $1 AND product_id NOT IN (${placeholders})`,
      [contractId, ...orderedProductIds],
    )
  }

  for (const [sortOrder, productId] of orderedProductIds.entries()) {
    const prev = existingByProduct.get(productId)
    const input = quotaInputByProduct.get(productId)
    const pkg = packagingMap.get(productId)

    const id = prev?.id || randomUUID()
    const agreedQuantity =
      input !== undefined
        ? normalizePositiveNumber(input.agreedQuantity)
        : (prev?.agreedQuantity ?? null)
    const agreedUnit =
      input !== undefined
        ? (agreedQuantity !== null ? (input.agreedUnit?.trim() || prev?.agreedUnit || pkg?.packageUnit || null) : null)
        : (prev?.agreedUnit ?? null)
    const unitWeightKg =
      input !== undefined && input.unitWeightKg !== undefined
        ? normalizePositiveNumber(input.unitWeightKg)
        : (prev?.unitWeightKg ?? pkg?.unitWeightKg ?? null)
    const agreedQtyTon =
      input !== undefined
        ? computeAgreedQtyTon(agreedQuantity, agreedUnit, unitWeightKg, input.agreedQtyTon)
        : (prev?.agreedQtyTon ?? computeAgreedQtyTon(agreedQuantity, agreedUnit, unitWeightKg))
    const quotaDeductionBasis =
      input?.quotaDeductionBasis !== undefined
        ? normalizeQuotaDeductionBasis(input.quotaDeductionBasis)
        : (prev?.quotaDeductionBasis ?? 'auto_direction')

    const pricingMode =
      input?.pricingMode !== undefined
        ? normalizePricingMode(input.pricingMode)
        : (prev?.pricingMode ?? 'unit_price')
    const unitPrice =
      input?.unitPrice !== undefined
        ? normalizeNonNegativeNumber(input.unitPrice, 6)
        : (prev?.unitPrice ?? null)
    const lineTotalAmount =
      input?.lineTotalAmount !== undefined
        ? normalizeNonNegativeNumber(input.lineTotalAmount, 2)
        : (prev?.lineTotalAmount ?? null)
    const taxRate =
      input?.taxRate !== undefined
        ? normalizeTaxRate(input.taxRate)
        : (prev?.taxRate ?? null)
    const taxBasis =
      input?.taxBasis !== undefined
        ? normalizeTaxBasis(input.taxBasis)
        : (prev?.taxBasis ?? null)
    const tradeTerm =
      input?.tradeTerm !== undefined
        ? normalizeTradeTerm(input.tradeTerm)
        : (prev?.tradeTerm ?? null)
    const priceBasis =
      input?.priceBasis !== undefined
        ? (normalizePriceBasis(input.priceBasis) ?? folioTradeTermToPriceBasis(tradeTerm))
        : (prev?.priceBasis ?? folioTradeTermToPriceBasis(tradeTerm))
    const paymentDays =
      input?.paymentDays !== undefined
        ? normalizePaymentDays(input.paymentDays)
        : (prev?.paymentDays ?? null)

    await client.query(
      `INSERT INTO folio.contract_products (
        id, contract_id, product_id, agreed_quantity, agreed_unit, unit_weight_kg, agreed_qty_ton, quota_deduction_basis,
        pricing_mode, unit_price, line_total_amount, tax_rate, tax_basis, trade_term, price_basis, payment_days, sort_order
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      ON CONFLICT (contract_id, product_id) DO UPDATE SET
        id = COALESCE(folio.contract_products.id, EXCLUDED.id),
        agreed_quantity = EXCLUDED.agreed_quantity,
        agreed_unit = EXCLUDED.agreed_unit,
        unit_weight_kg = EXCLUDED.unit_weight_kg,
        agreed_qty_ton = EXCLUDED.agreed_qty_ton,
        quota_deduction_basis = EXCLUDED.quota_deduction_basis,
        pricing_mode = EXCLUDED.pricing_mode,
        unit_price = EXCLUDED.unit_price,
        line_total_amount = EXCLUDED.line_total_amount,
        tax_rate = EXCLUDED.tax_rate,
        tax_basis = EXCLUDED.tax_basis,
        trade_term = EXCLUDED.trade_term,
        price_basis = EXCLUDED.price_basis,
        payment_days = EXCLUDED.payment_days,
        sort_order = EXCLUDED.sort_order`,
      [
        id,
        contractId,
        productId,
        agreedQuantity,
        agreedUnit,
        unitWeightKg,
        agreedQtyTon,
        quotaDeductionBasis,
        pricingMode,
        unitPrice,
        lineTotalAmount,
        taxRate,
        taxBasis,
        tradeTerm,
        priceBasis,
        paymentDays,
        sortOrder,
      ],
    )
  }
}

async function assertValidParentContract(client: Queryable, parentContractId: string | null | undefined, selfId: string): Promise<void> {
  if (!parentContractId) return
  if (parentContractId === selfId) {
    throw new Error('前序合同不能指向自身')
  }
  const parentRow = (
    await client.query<QueryResultRow & { id: string; status: string }>(
      `SELECT id, status FROM folio.contracts WHERE id = $1 LIMIT 1`,
      [parentContractId],
    )
  ).rows[0]
  if (!parentRow || parentRow.status === 'deleted') {
    throw new Error('前序合同不存在或已删除，无法关联')
  }
}

export async function upsertFolioContractProductQuotas(
  client: Queryable,
  contractId: string,
  quotas: FolioContractProductQuotaInput[],
  options: { replace?: boolean } = {},
): Promise<FolioContract> {
  const existing = await getFolioContract(client, contractId, { includeDeleted: true, includeExpiredDeleted: true })
  if (!existing) throw new Error(`Folio 合同不存在：${contractId}`)
  if (existing.status === 'deleted') throw new Error('已删除的合同不可修改，请先恢复后再操作')
  await syncContractProductQuotas(client, contractId, {
    productIds: options.replace ? quotas.map((q) => q.productId) : existing.productIds,
    productQuotas: quotas,
    replace: Boolean(options.replace),
    existingQuotas: existing.productQuotas,
  })
  await client.query(`UPDATE folio.contracts SET updated_at = now() WHERE id = $1`, [contractId])
  return (await getFolioContract(client, contractId))!
}

export async function createFolioContract(client: Queryable, input: CreateFolioContractInput): Promise<FolioContract> {
  const id = input.id ?? randomUUID()
  const code = input.code?.trim() || (await nextFolioCode(client, 'contracts'))
  const status: FolioContractLiveStatus = input.status ?? 'active'
  const ownEntityIds = [...new Set(input.ownEntityIds.filter(Boolean))]
  const counterpartyEntityIds = [...new Set(input.counterpartyEntityIds.filter(Boolean))]
  const productIds = [...new Set((input.productIds ?? []).filter(Boolean))]
  const fileIds = [...new Set((input.fileIds ?? []).filter(Boolean))]
  const currency = input.totalAmount != null ? (input.currency ?? 'CNY') : (input.currency ?? null)

  await assertValidParentContract(client, input.parentContractId, id)
  if (input.effectiveDate && input.expiryDate && input.expiryDate < input.effectiveDate) {
    throw new Error('合同到期日不能早于约定生效日')
  }

  const commercialTermsScope = normalizeCommercialTermsScope(input.commercialTermsScope)
  const taxBasis = normalizeTaxBasis(input.taxBasis)
  const tradeTerm = normalizeTradeTerm(input.tradeTerm)
  const priceBasis = normalizePriceBasis(input.priceBasis) ?? folioTradeTermToPriceBasis(tradeTerm)
  const paymentDays = normalizePaymentDays(input.paymentDays)

  await client.query(
    `INSERT INTO folio.contracts (
      id, code, title, contract_kind, document_nature,
      customer_group_id, parent_contract_id, signed_date, effective_date, expiry_date,
      currency, total_amount, commercial_terms_scope, tax_basis, trade_term, price_basis, payment_days,
      status, party_roles_summary, notes, version
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,1)`,
    [
      id,
      code,
      input.title.trim(),
      input.contractKind,
      input.documentNature,
      input.customerGroupId ?? null,
      input.parentContractId ?? null,
      input.signedDate ?? null,
      input.effectiveDate ?? null,
      input.expiryDate ?? null,
      currency,
      input.totalAmount ?? null,
      commercialTermsScope,
      taxBasis,
      tradeTerm,
      priceBasis,
      paymentDays,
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
  await syncContractProductQuotas(client, id, {
    productIds,
    productQuotas: input.productQuotas,
    replace: true,
  })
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
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  partyRolesSummary?: string | null
  customerGroupId?: string | null
  productIds?: string[]
  productQuotas?: FolioContractProductQuotaInput[]
  parentContractId?: string | null
  signedDate?: string | null
  effectiveDate?: string | null
  expiryDate?: string | null
  currency?: FolioCurrency | null
  totalAmount?: number | null
  commercialTermsScope?: FolioCommercialTermsScope
  taxBasis?: FolioTaxBasis | null
  tradeTerm?: FolioTradeTerm | null
  priceBasis?: FolioPriceBasis | null
  paymentDays?: number | null
  status: FolioContractLiveStatus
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
  const existing = await getFolioContract(client, id, { includeDeleted: true, includeExpiredDeleted: true })
  if (!existing) throw new Error('合同不存在')
  if (existing.status === 'deleted') throw new Error('已删除的合同不可编辑，请先恢复后再修改')
  if (existing.version !== input.expectedVersion) throw new Error('合同已被其他人修改，请刷新后重试')
  await assertValidParentContract(client, input.parentContractId, id)
  if (input.effectiveDate && input.expiryDate && input.expiryDate < input.effectiveDate) {
    throw new Error('合同到期日不能早于约定生效日')
  }

  const nextVersion = existing.version + 1
  const currency = input.totalAmount != null ? (input.currency ?? 'CNY') : (input.currency ?? null)
  const commercialTermsScope =
    input.commercialTermsScope !== undefined
      ? normalizeCommercialTermsScope(input.commercialTermsScope)
      : existing.commercialTermsScope
  const taxBasis = input.taxBasis !== undefined ? normalizeTaxBasis(input.taxBasis) : existing.taxBasis
  const tradeTerm = input.tradeTerm !== undefined ? normalizeTradeTerm(input.tradeTerm) : existing.tradeTerm
  const priceBasis =
    input.priceBasis !== undefined
      ? (normalizePriceBasis(input.priceBasis) ?? folioTradeTermToPriceBasis(tradeTerm))
      : existing.priceBasis
  const paymentDays = input.paymentDays !== undefined ? normalizePaymentDays(input.paymentDays) : existing.paymentDays

  await client.query(
    `UPDATE folio.contracts
     SET title = $2,
         contract_kind = $3,
         document_nature = $4,
         customer_group_id = $5,
         parent_contract_id = $6,
         signed_date = $7,
         effective_date = $8,
         expiry_date = $9,
         currency = $10,
         total_amount = $11,
         commercial_terms_scope = $12,
         tax_basis = $13,
         trade_term = $14,
         price_basis = $15,
         payment_days = $16,
         status = $17,
         party_roles_summary = $18,
         notes = $19,
         version = $20,
         updated_at = now()
     WHERE id = $1`,
    [
      id,
      input.title.trim(),
      input.contractKind,
      input.documentNature,
      input.customerGroupId ?? null,
      input.parentContractId ?? null,
      input.signedDate ?? null,
      input.effectiveDate ?? null,
      input.expiryDate ?? null,
      currency,
      input.totalAmount ?? null,
      commercialTermsScope,
      taxBasis,
      tradeTerm,
      priceBasis,
      paymentDays,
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

  await syncContractProductQuotas(client, id, {
    productIds,
    productQuotas: input.productQuotas,
    replace: true,
    existingQuotas: existing.productQuotas,
  })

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

export async function getFolioContract(
  client: Queryable,
  id: string,
  options: { includeDeleted?: boolean; includeExpiredDeleted?: boolean } = {},
): Promise<FolioContract | null> {
  const list = await listFolioContracts(client, {
    id,
    includeDeleted: options.includeDeleted,
    includeExpiredDeleted: options.includeExpiredDeleted,
  })
  return list[0] ?? null
}

export async function listFolioContracts(
  client: Queryable,
  filters: {
    id?: string
    status?: FolioContractStatus
    includeDeleted?: boolean
    includeExpiredDeleted?: boolean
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
    if (filters.status === 'deleted' && !filters.includeExpiredDeleted) {
      conditions.push(`c.deleted_at > now() - interval '30 days'`)
    }
  } else if (filters.includeDeleted) {
    if (!filters.includeExpiredDeleted) {
      conditions.push(`(c.status <> 'deleted' OR c.deleted_at > now() - interval '30 days')`)
    }
  } else {
    conditions.push(`c.status <> 'deleted'`)
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const rows = (
    await client.query<QueryResultRow & {
      id: string
      code: string
      title: string
      contract_kind: FolioContractKind
      document_nature: FolioDocumentNature
      customer_group_id: string | null
      parent_contract_id: string | null
      signed_date: Date | string | null
      effective_date: Date | string | null
      expiry_date: Date | string | null
      currency: FolioCurrency | null
      total_amount: string | number | null
      commercial_terms_scope?: string | null
      tax_basis?: string | null
      trade_term?: string | null
      price_basis?: string | null
      payment_days?: number | string | null
      status: FolioContractStatus
      deleted_at?: Date | string | null
      purge_at?: Date | string | null
      deleted_by_auth_user_id?: string | null
      deleted_by_display_name?: string | null
      pre_delete_status?: FolioContractLiveStatus | null
      party_roles_summary: string | null
      notes: string | null
      version: number
      created_at: Date | string
      updated_at: Date | string
    }>(
      `SELECT c.*,
              CASE WHEN c.deleted_at IS NOT NULL THEN c.deleted_at + interval '30 days' ELSE NULL END AS purge_at
       FROM folio.contracts c
       ${where}
       ORDER BY c.updated_at DESC, c.code DESC`,
      params,
    )
  ).rows

  if (!rows.length) return []

  const ids = rows.map((r) => r.id)
  const inPlaceholders = ids.map((_, i) => `$${i + 1}`).join(', ')
  const [partyRows, productRows, fileRows, creatorRows] = await Promise.all([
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
    client.query<QueryResultRow & {
      id: string | null
      contract_id: string
      product_id: string
      agreed_quantity: string | number | null
      agreed_unit: string | null
      unit_weight_kg: string | number | null
      agreed_qty_ton: string | number | null
      quota_deduction_basis: string | null
      pricing_mode?: string | null
      unit_price?: string | number | null
      line_total_amount?: string | number | null
      tax_rate?: string | number | null
      tax_basis?: string | null
      trade_term?: string | null
      price_basis?: string | null
      payment_days?: number | string | null
      sort_order: number
    }>(
      `SELECT *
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
    client
      .query<QueryResultRow & {
        record_id: string
        actor_auth_user_id: string | null
        actor_display_name: string | null
      }>(
        `SELECT record_id, actor_auth_user_id, actor_display_name
         FROM folio.record_changes
         WHERE kind = 'contracts'
           AND action = 'created'
           AND record_id IN (${inPlaceholders})
         ORDER BY detected_at ASC, id ASC`,
        ids,
      )
      .catch(() => ({ rows: [] as Array<{ record_id: string; actor_auth_user_id: string | null; actor_display_name: string | null }> })),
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
  const productQuotasByContract = new Map<string, FolioContractProductQuota[]>()
  for (const row of productRows.rows) {
    const list = productsByContract.get(row.contract_id) ?? []
    list.push(row.product_id)
    productsByContract.set(row.contract_id, list)

    const quotas = productQuotasByContract.get(row.contract_id) ?? []
    quotas.push({
      id: row.id ?? `${row.contract_id}:${row.product_id}`,
      productId: row.product_id,
      agreedQuantity: row.agreed_quantity == null ? null : Number(row.agreed_quantity),
      agreedUnit: row.agreed_unit ?? null,
      unitWeightKg: row.unit_weight_kg == null ? null : Number(row.unit_weight_kg),
      agreedQtyTon: row.agreed_qty_ton == null ? null : Number(row.agreed_qty_ton),
      quotaDeductionBasis: normalizeQuotaDeductionBasis(row.quota_deduction_basis),
      pricingMode: normalizePricingMode(row.pricing_mode),
      unitPrice: row.unit_price == null ? null : Number(row.unit_price),
      lineTotalAmount: row.line_total_amount == null ? null : Number(row.line_total_amount),
      taxRate: row.tax_rate == null ? null : Number(row.tax_rate),
      taxBasis: normalizeTaxBasis(row.tax_basis),
      tradeTerm: normalizeTradeTerm(row.trade_term),
      priceBasis: normalizePriceBasis(row.price_basis),
      paymentDays: row.payment_days == null ? null : Number(row.payment_days),
      sortOrder: Number(row.sort_order),
    })
    productQuotasByContract.set(row.contract_id, quotas)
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

  const creatorByContract = new Map<string, { authUserId: string | null; displayName: string | null }>()
  for (const row of creatorRows.rows) {
    if (!creatorByContract.has(row.record_id)) {
      creatorByContract.set(row.record_id, {
        authUserId: row.actor_auth_user_id ?? null,
        displayName: row.actor_display_name?.trim() || null,
      })
    }
  }

  const q = filters.query?.trim().toLowerCase() ?? ''
  return rows
    .map((row): FolioContract => {
      const parties = partiesByContract.get(row.id) ?? []
      const creator = creatorByContract.get(row.id)
      return {
        id: row.id,
        code: row.code,
        title: row.title,
        contractKind: row.contract_kind,
        documentNature: row.document_nature,
        ownEntityIds: parties.filter((p) => p.partySide === 'own').map((p) => p.entityId),
        counterpartyEntityIds: parties.filter((p) => p.partySide === 'counterparty').map((p) => p.entityId),
        parties,
        customerGroupId: row.customer_group_id,
        productIds: productsByContract.get(row.id) ?? [],
        productQuotas: productQuotasByContract.get(row.id) ?? [],
        parentContractId: row.parent_contract_id,
        signedDate: toDateOnly(row.signed_date),
        effectiveDate: toDateOnly(row.effective_date),
        expiryDate: toDateOnly(row.expiry_date),
        currency: row.currency,
        totalAmount: row.total_amount == null ? null : Number(row.total_amount),
        commercialTermsScope: normalizeCommercialTermsScope(row.commercial_terms_scope),
        taxBasis: normalizeTaxBasis(row.tax_basis),
        tradeTerm: normalizeTradeTerm(row.trade_term),
        priceBasis: normalizePriceBasis(row.price_basis),
        paymentDays: row.payment_days == null ? null : Number(row.payment_days),
        status: row.status,
        deletedAt: row.deleted_at ? toIso(row.deleted_at) : null,
        purgeAt: row.purge_at ? toIso(row.purge_at) : null,
        deletedByAuthUserId: row.deleted_by_auth_user_id ?? null,
        deletedByDisplayName: row.deleted_by_display_name ?? null,
        preDeleteStatus: row.pre_delete_status ?? null,
        createdByAuthUserId: creator?.authUserId ?? null,
        createdByDisplayName: creator?.displayName ?? null,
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
        (contract.notes?.toLowerCase().includes(q) ?? false)
      )
    })
}

/**
 * Strict price-free projection of `folio.contracts` for Pacta fulfillment tables, Stoka, and non-financial views.
 * Physically strips contract-level and per-product price, amount, tax, and payment terms.
 */
export async function listPriceFreeFolioContracts(
  client: Queryable,
  filters: {
    id?: string
    status?: FolioContractStatus
    includeDeleted?: boolean
    contractKinds?: FolioContractKind[]
    query?: string
  } = {},
): Promise<PriceFreeFolioContract[]> {
  const contracts = await listFolioContracts(client, filters)
  return contracts.map(
    ({
      currency: _currency,
      totalAmount: _totalAmount,
      commercialTermsScope: _commercialTermsScope,
      taxBasis: _taxBasis,
      tradeTerm: _tradeTerm,
      priceBasis: _priceBasis,
      paymentDays: _paymentDays,
      productQuotas,
      ...rest
    }) => ({
      ...rest,
      productQuotas: productQuotas.map(
        ({
          pricingMode: _pricingMode,
          unitPrice: _unitPrice,
          lineTotalAmount: _lineTotalAmount,
          taxRate: _taxRate,
          taxBasis: _lineTaxBasis,
          tradeTerm: _lineTradeTerm,
          priceBasis: _linePriceBasis,
          paymentDays: _linePaymentDays,
          ...quotaRest
        }) => quotaRest,
      ),
    }),
  )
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
    const existing = await getFolioContract(client, input.folioContractId, {
      includeDeleted: true,
      includeExpiredDeleted: true,
    })
    if (!existing) {
      throw new Error(`Folio 合同不存在：${input.folioContractId}`)
    }
    if (existing.status === 'deleted') {
      throw new Error('已删除的合同不可修改，请先恢复后再操作')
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
    const nextCommercialTermsScope =
      input.commercialTermsScope !== undefined
        ? normalizeCommercialTermsScope(input.commercialTermsScope)
        : existing.commercialTermsScope
    const nextTaxBasis = input.taxBasis !== undefined ? normalizeTaxBasis(input.taxBasis) : existing.taxBasis
    const nextTradeTerm = input.tradeTerm !== undefined ? normalizeTradeTerm(input.tradeTerm) : existing.tradeTerm
    const nextPriceBasis =
      input.priceBasis !== undefined
        ? (normalizePriceBasis(input.priceBasis) ?? folioTradeTermToPriceBasis(nextTradeTerm))
        : existing.priceBasis
    const nextPaymentDays = input.paymentDays !== undefined ? normalizePaymentDays(input.paymentDays) : existing.paymentDays

    await client.query(
      `UPDATE folio.contracts
       SET title = $2,
           document_nature = $3,
           customer_group_id = $4,
           signed_date = $5,
           effective_date = $6,
           expiry_date = $7,
           currency = $8,
           total_amount = $9,
           commercial_terms_scope = $10,
           tax_basis = $11,
           trade_term = $12,
           price_basis = $13,
           payment_days = $14,
           updated_at = now()
       WHERE id = $1`,
      [
        existing.id,
        nextTitle,
        nextDocumentNature,
        nextGroupId,
        nextSignedDate ?? null,
        nextEffectiveDate ?? null,
        nextExpiryDate ?? null,
        nextCurrency ?? null,
        nextTotalAmount ?? null,
        nextCommercialTermsScope,
        nextTaxBasis,
        nextTradeTerm,
        nextPriceBasis,
        nextPaymentDays,
      ],
    )

    if (replaceRelations && (input.productIds !== undefined || input.productQuotas !== undefined)) {
      await syncContractProductQuotas(client, existing.id, {
        productIds: input.productIds,
        productQuotas: input.productQuotas,
        replace: true,
        existingQuotas: existing.productQuotas,
      })
    } else if (input.productIds?.length || input.productQuotas?.length) {
      await syncContractProductQuotas(client, existing.id, {
        productIds: input.productIds,
        productQuotas: input.productQuotas,
        replace: false,
        existingQuotas: existing.productQuotas,
      })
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
    contractKind: input.direction === 'purchase' ? 'purchase' : 'sale',
    documentNature: input.documentNature ?? (input.contractStructure === 'framework' ? 'framework' : 'formal'),
    ownEntityIds: [input.ownEntityId],
    counterpartyEntityIds: [input.counterpartyEntityId],
    customerGroupId: input.customerGroupId ?? null,
    productIds: input.productIds ?? [],
    productQuotas: input.productQuotas,
    signedDate: input.signedDate ?? null,
    effectiveDate: input.effectiveDate ?? null,
    expiryDate: input.expiryDate ?? null,
    currency: input.currency ?? null,
    totalAmount: input.totalAmount ?? null,
    commercialTermsScope: input.commercialTermsScope,
    taxBasis: input.taxBasis ?? null,
    tradeTerm: input.tradeTerm ?? null,
    priceBasis: input.priceBasis ?? null,
    paymentDays: input.paymentDays ?? null,
    fileIds: fileRecord ? [fileRecord.id] : [],
    actorAuthUserId: input.actorAuthUserId,
    actorDisplayName: input.actorDisplayName ?? null,
    originApp: 'richer',
  })
}

export interface FolioContractDraft {
  id: string
  ownerAuthUserId: string
  originApp: string
  title: string
  contractKind: FolioContractKind
  payload: Record<string, unknown>
  status: 'editing' | 'completed' | 'archived'
  completedContractId: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export async function listFolioContractDrafts(
  client: Queryable,
  ownerAuthUserId: string,
  options: { includeCompleted?: boolean } = {},
): Promise<FolioContractDraft[]> {
  const statuses = options.includeCompleted ? ['editing', 'completed'] : ['editing']
  const rows = (
    await client.query<QueryResultRow & {
      id: string
      owner_auth_user_id: string
      origin_app: string
      title: string
      contract_kind: FolioContractKind
      payload: Record<string, unknown>
      status: 'editing' | 'completed' | 'archived'
      completed_contract_id: string | null
      version: number
      created_at: Date | string
      updated_at: Date | string
    }>(
      `SELECT * FROM folio.contract_drafts
       WHERE owner_auth_user_id = $1 AND status = ANY($2::text[])
       ORDER BY updated_at DESC
       LIMIT 50`,
      [ownerAuthUserId, statuses],
    )
  ).rows

  return rows.map((row) => ({
    id: row.id,
    ownerAuthUserId: row.owner_auth_user_id,
    originApp: row.origin_app,
    title: row.title,
    contractKind: row.contract_kind,
    payload: row.payload ?? {},
    status: row.status,
    completedContractId: row.completed_contract_id,
    version: Number(row.version),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }))
}

export async function saveFolioContractDraft(
  client: Queryable,
  input: {
    id?: string | null
    ownerAuthUserId: string
    originApp: string
    title: string
    contractKind: FolioContractKind
    payload: Record<string, unknown>
  },
): Promise<FolioContractDraft> {
  const trimmedTitle = input.title.trim().slice(0, 200)
  const existingId = input.id?.trim() || null
  if (existingId) {
    const existing = (
      await client.query<QueryResultRow & { version: number; status: string }>(
        `SELECT version, status FROM folio.contract_drafts WHERE id = $1 AND owner_auth_user_id = $2 LIMIT 1`,
        [existingId, input.ownerAuthUserId],
      )
    ).rows[0]
    if (existing && existing.status === 'editing') {
      const nextVersion = Number(existing.version) + 1
      const updated = (
        await client.query<QueryResultRow & { created_at: Date | string; updated_at: Date | string }>(
          `UPDATE folio.contract_drafts
           SET origin_app = $3, title = $4, contract_kind = $5, payload = $6::jsonb, version = $7, updated_at = now()
           WHERE id = $1 AND owner_auth_user_id = $2
           RETURNING created_at, updated_at`,
          [existingId, input.ownerAuthUserId, input.originApp, trimmedTitle, input.contractKind, JSON.stringify(input.payload), nextVersion],
        )
      ).rows[0]!
      return {
        id: existingId,
        ownerAuthUserId: input.ownerAuthUserId,
        originApp: input.originApp,
        title: trimmedTitle,
        contractKind: input.contractKind,
        payload: input.payload,
        status: 'editing',
        completedContractId: null,
        version: nextVersion,
        createdAt: toIso(updated.created_at),
        updatedAt: toIso(updated.updated_at),
      }
    }
  }

  const id = randomUUID()
  const inserted = (
    await client.query<QueryResultRow & { created_at: Date | string; updated_at: Date | string }>(
      `INSERT INTO folio.contract_drafts (
        id, owner_auth_user_id, origin_app, title, contract_kind, payload, status, version
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'editing', 1)
      RETURNING created_at, updated_at`,
      [id, input.ownerAuthUserId, input.originApp, trimmedTitle, input.contractKind, JSON.stringify(input.payload)],
    )
  ).rows[0]!

  return {
    id,
    ownerAuthUserId: input.ownerAuthUserId,
    originApp: input.originApp,
    title: trimmedTitle,
    contractKind: input.contractKind,
    payload: input.payload,
    status: 'editing',
    completedContractId: null,
    version: 1,
    createdAt: toIso(inserted.created_at),
    updatedAt: toIso(inserted.updated_at),
  }
}

export async function archiveFolioContractDraft(
  client: Queryable,
  draftId: string,
  ownerAuthUserId: string,
): Promise<boolean> {
  const res = await client.query(
    `UPDATE folio.contract_drafts
     SET status = 'archived', updated_at = now()
     WHERE id = $1 AND owner_auth_user_id = $2 AND status <> 'archived'`,
    [draftId, ownerAuthUserId],
  )
  return (res.rowCount ?? 0) > 0
}

export async function completeFolioContractDraft(
  client: Queryable,
  draftId: string,
  ownerAuthUserId: string,
  completedContractId: string,
): Promise<void> {
  await client.query(
    `UPDATE folio.contract_drafts
     SET status = 'completed', completed_contract_id = $3, updated_at = now()
     WHERE id = $1 AND owner_auth_user_id = $2`,
    [draftId, ownerAuthUserId, completedContractId],
  )
}
