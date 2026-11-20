import { createHash } from 'node:crypto'

export const FEISHU_BITABLE_SETTING_ID = 'default'
export const FEISHU_BITABLE_SOURCE = 'feishu_bitable'
export const FEISHU_BITABLE_SOURCE_PATTERN = `${FEISHU_BITABLE_SOURCE}:%`

/**
 * A synchronized plan/order belongs to one concrete Bitable app, table and
 * field/value mapping.
 * Keeping that identity in the source marker lets every reader fail closed as
 * soon as configuration switches, before the next successful synchronization
 * retires rows from the previous source.
 */
export function feishuBitableSourceKey(appToken: unknown, tableId: unknown, mapping: unknown): string | null {
  const normalizedAppToken = String(appToken ?? '').trim()
  const normalizedTableId = String(tableId ?? '').trim()
  if (!normalizedAppToken || !normalizedTableId) return null
  const sourceMapping = mapping && typeof mapping === 'object' && !Array.isArray(mapping)
    ? Object.fromEntries(Object.entries(mapping).filter(([key]) => !isPlanWeightField(key)))
    : mapping
  const fingerprint = createHash('sha256')
    .update(`${normalizedAppToken}\u0000${normalizedTableId}\u0000${canonicalJson(sourceMapping)}`)
    .digest('hex')
  return `${FEISHU_BITABLE_SOURCE}:${fingerprint}`
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

export const CAPABILITY_STATUSES = ['unconfigured', 'pending_verification', 'connected'] as const
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number]

export const BITABLE_MODES = ['live', 'mock'] as const
export type BitableMode = (typeof BITABLE_MODES)[number]

export const PLAN_FIELD_KEYS = [
  'customer',
  'product',
  'planDate',
  'warehouse',
  'quantity',
] as const
export type PlanFieldKey = (typeof PLAN_FIELD_KEYS)[number]

export const ORDER_FIELD_KEYS = [
  'customer',
  'warehouse',
  'product',
  'arrivalDate',
  'quantity',
  'remark',
] as const
export type OrderFieldKey = (typeof ORDER_FIELD_KEYS)[number]

export const REQUIRED_PLAN_FIELD_KEYS = ['customer', 'product', 'planDate', 'warehouse', 'quantity'] as const
export const REQUIRED_ORDER_FIELD_KEYS = ['customer', 'warehouse', 'product', 'arrivalDate', 'quantity'] as const

export const DEFAULT_PLAN_FIELD_MAPPING: Record<PlanFieldKey, string> = {
  customer: '客户',
  product: '产品',
  planDate: '月份',
  warehouse: '仓库',
  quantity: '数量（箱）',
}

export const DEFAULT_ORDER_FIELD_MAPPING: Record<OrderFieldKey, string> = {
  customer: '客户',
  warehouse: '港口大仓',
  product: '产品',
  arrivalDate: '到货日期',
  quantity: '数量（箱）',
  remark: '备注',
}

export const FOLIO_SYNC_FIELDS = {
  customer: '同步客户集团编号',
  product: '同步 Folio 产品编号',
  warehouse: '同步发货仓编号',
} as const

export const ORDER_FOLIO_LINK_FIELDS = {
  customer: '合同资料',
  product: 'Folio 产品',
  warehouse: '发货仓',
} as const

export function isOrderFolioLink(dimension: keyof typeof ORDER_FOLIO_LINK_FIELDS, field: string): boolean {
  return field === ORDER_FOLIO_LINK_FIELDS[dimension]
    || (dimension === 'customer' && field === '合同')
    || (dimension === 'warehouse' && field === 'Folio 发货仓')
}

export function usesFolioNumber(
  dimension: keyof typeof FOLIO_SYNC_FIELDS,
  field: string,
  allowOrderLinks = false,
): boolean {
  return field === FOLIO_SYNC_FIELDS[dimension]
    || (allowOrderLinks && isOrderFolioLink(dimension, field))
}

export type ProductMapping = Record<string, string>
export type CustomerMapping = Record<string, string>
export type WarehouseMapping = Record<string, string>
export const PLAN_WEIGHT_FIELDS = ['netWeight', 'productLink', 'folioCode', 'folioStatus', 'folioPackage', 'folioWeightUnit', 'folioWeight'] as const
function isPlanWeightField(key: string): boolean {
  return (PLAN_WEIGHT_FIELDS as readonly string[]).includes(key)
}

export type PlanWeightField = typeof PLAN_WEIGHT_FIELDS[number]

export type PlanFieldMapping = Record<PlanFieldKey, string> & Partial<Record<PlanWeightField, string>> & {
  productMapping?: ProductMapping
  customerMapping?: CustomerMapping
  warehouseMapping?: WarehouseMapping
}
export type OrderFieldMapping = Record<OrderFieldKey, string> & {
  productMapping?: ProductMapping
  customerMapping?: CustomerMapping
  warehouseMapping?: WarehouseMapping
}

export type BitableFieldMapping = {
  plans: PlanFieldMapping
  orders: OrderFieldMapping
}

export type FeishuBitableRecord = {
  recordId: string
  fields: Record<string, unknown>
}

export type FeishuBitableField = {
  table_id?: string
  fieldId: string
  fieldName: string
  type: string
  options?: string[]
}

export type FeishuBitableTable = {
  tableId: string
  tableName: string
  fields: FeishuBitableField[]
}

export type DiscoveredTable = {
  tableId: string
  tableName: string
  fieldNames: string[]
  fields?: FeishuBitableField[]
}

export type MappingIssue = {
  table: 'plans' | 'orders'
  recordId?: string
  field?: string
  message: string
}

export type TableCapability = {
  configured: boolean
  tableId: string | null
  tableName: string | null
  fieldMappingComplete: boolean
  missingFieldLabels: string[]
  lastReadAt: string | null
  lastReadRecordCount: number | null
  lastError: string | null
  capabilityStatus: CapabilityStatus
}

export type FeishuBitablePublicStatus = {
  capabilityStatus: CapabilityStatus
  mode: BitableMode
  credentialsConfigured: boolean
  appId: string | null
  appIdMasked: string | null
  appSecretConfigured: boolean
  bitableAppTokenConfigured: boolean
  bitableAppTokenMasked: string | null
  mapping: BitableFieldMapping
  tables: {
    plans: TableCapability
    orders: TableCapability
  }
  discoveredTables: DiscoveredTable[]
  lastProbeAt: string | null
  lastProbeStatus: string | null
  lastProbeError: string | null
  lastSyncAt: string | null
  lastSyncStatus: string | null
  lastSyncError: string | null
  lastSyncSummary: FeishuBitableSyncSummary | null
  notes: string[]
}

export type PlanWritebackFailure = {
  stage: 'write' | 'readback'
  message: string
  recordId: string
  confirmedRecordIds: string[]
}

export type FeishuBitableSyncSummary = {
  writebackFailure?: PlanWritebackFailure
  plansRead: number
  plansUpserted: number
  plansRemoved: number
  ordersRead: number
  ordersUpserted: number
  ordersRemoved: number
  mappingIssues: MappingIssue[]
}

function emptyKeyedMapping<K extends string>(keys: readonly K[]): Record<K, string> {
  return Object.fromEntries(keys.map((key) => [key, ''])) as Record<K, string>
}

export function emptyFieldMapping(): BitableFieldMapping {
  return {
    plans: {
      ...emptyKeyedMapping(PLAN_FIELD_KEYS),
      productMapping: {},
      customerMapping: {},
      warehouseMapping: {},
    },
    orders: {
      ...emptyKeyedMapping(ORDER_FIELD_KEYS),
      productMapping: {},
      customerMapping: {},
      warehouseMapping: {},
    },
  }
}

export function normalizeFieldLabel(value: unknown): string {
  return String(value ?? '').trim()
}

function mappingFromUnknown(
  value: unknown,
  keys: readonly string[],
): Record<string, string> {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const mapping: Record<string, string> = {}
  for (const key of keys) {
    mapping[key] = normalizeFieldLabel(source[key])
  }
  return mapping
}

function valueMappingFromUnknown(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const mapping: ProductMapping = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = String(k ?? '').trim()
    const targetId = String(v ?? '').trim()
    if (key && targetId) {
      mapping[key] = targetId
    }
  }
  return mapping
}

function productMappingFromUnknown(value: unknown): ProductMapping {
  return valueMappingFromUnknown(value)
}

function customerMappingFromUnknown(value: unknown): CustomerMapping {
  return valueMappingFromUnknown(value)
}

function hasRetiredQuantityConfiguration(value: Record<string, unknown>): boolean {
  return ['unit', 'unitMapping', 'totalQtyTon', 'totalBoxQty', 'qtyTon', 'boxQty'].some((key) => key in value)
}

export function parseFieldMapping(value: unknown): BitableFieldMapping {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as { plans?: unknown; orders?: unknown }
    : {}
  const plansObj = source.plans && typeof source.plans === 'object' && !Array.isArray(source.plans)
    ? source.plans as Record<string, unknown>
    : {}
  const ordersObj = source.orders && typeof source.orders === 'object' && !Array.isArray(source.orders)
    ? source.orders as Record<string, unknown>
    : {}

  return {
    plans: {
      ...mappingFromUnknown(plansObj, PLAN_FIELD_KEYS),
      ...Object.fromEntries(PLAN_WEIGHT_FIELDS.flatMap(key => typeof plansObj[key] === 'string' && plansObj[key].trim() ? [[key, plansObj[key].trim()]] : [])),
      ...(hasRetiredQuantityConfiguration(plansObj) ? { quantity: '' } : {}),
      productMapping: productMappingFromUnknown(plansObj.productMapping),
      customerMapping: customerMappingFromUnknown(plansObj.customerMapping),
      warehouseMapping: valueMappingFromUnknown(plansObj.warehouseMapping),
    } as PlanFieldMapping,
    orders: {
      ...mappingFromUnknown(ordersObj, ORDER_FIELD_KEYS),
      ...(ordersObj.warehouse === 'Folio 发货仓' ? { warehouse: '发货仓' } : {}),
      ...(normalizeFieldLabel(ordersObj.arrivalDate) === '出货日期' ? { arrivalDate: '' } : {}),
      // Switch the old standard mapping to the separate arrival field.
      ...(ordersObj.arrivalDate === undefined && ordersObj.outboundDate === '出货日期'
        ? { arrivalDate: '到货日期' }
        : {}),
      ...(hasRetiredQuantityConfiguration(ordersObj) ? { quantity: '' } : {}),
      productMapping: productMappingFromUnknown(ordersObj.productMapping),
      customerMapping: customerMappingFromUnknown(ordersObj.customerMapping),
      warehouseMapping: valueMappingFromUnknown(ordersObj.warehouseMapping),
    } as OrderFieldMapping,
  }
}

export function unmappedRequiredFieldLabels(
  mapping: Record<string, unknown>,
  requiredKeys: readonly string[],
  titles: Record<string, string>,
  availableFieldNames: string[] | null,
): string[] {
  return requiredKeys.flatMap((key) => {
    const rawVal = mapping[key]
    const selected = typeof rawVal === 'string' ? rawVal.trim() : ''
    if (!selected) return [titles[key] ?? key]
    if (!availableFieldNames) return []
    return availableFieldNames.includes(selected) ? [] : [selected]
  })
}

export function unmappedRequiredPlanFieldLabels(
  mapping: PlanFieldMapping,
  availableFieldNames: string[] | null,
): string[] {
  return unmappedRequiredFieldLabels(mapping, REQUIRED_PLAN_FIELD_KEYS, DEFAULT_PLAN_FIELD_MAPPING, availableFieldNames)
}

export function requiredPlanFieldLabels(mapping: PlanFieldMapping): string[] {
  return REQUIRED_PLAN_FIELD_KEYS.map((key) => mapping[key])
}

export function requiredOrderFieldLabels(mapping: OrderFieldMapping): string[] {
  return REQUIRED_ORDER_FIELD_KEYS.map((key) => mapping[key])
}

export function orderLinkField(
  dimension: 'customer' | 'warehouse', configured: string, available: string[] | null,
): string {
  if (available && isOrderFolioLink(dimension, configured) && !available.includes(configured)) {
    const standard = ORDER_FOLIO_LINK_FIELDS[dimension]
    const alternate = dimension === 'customer' ? '合同' : 'Folio 发货仓'
    const renamed = configured === standard ? alternate : standard
    if (available.includes(renamed)) return renamed
  }
  return configured
}

export function unmappedRequiredOrderFieldLabels(
  mapping: OrderFieldMapping,
  availableFieldNames: string[] | null,
): string[] {
  const customer = orderLinkField('customer', mapping.customer, availableFieldNames)
  const warehouse = orderLinkField('warehouse', mapping.warehouse, availableFieldNames)
  return unmappedRequiredFieldLabels({ ...mapping, customer, warehouse }, REQUIRED_ORDER_FIELD_KEYS, DEFAULT_ORDER_FIELD_MAPPING, availableFieldNames)
}

export type FeishuBitableLocatorKind = 'empty' | 'wiki' | 'base' | 'token'

export type FeishuBitableLocator = {
  kind: FeishuBitableLocatorKind
  input: string
  appToken: string | null
  wikiNodeToken: string | null
  tableId: string | null
}

function emptyLocator(input = ''): FeishuBitableLocator {
  return { kind: 'empty', input, appToken: null, wikiNodeToken: null, tableId: null }
}

function pathToken(segments: string[], key: 'wiki' | 'base'): string | null {
  const index = segments.indexOf(key)
  const token = index >= 0 ? segments[index + 1] : ''
  return token?.trim() || null
}

function parseUrlLike(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    if (!/feishu\.cn|larkoffice\.com|larksuite\.com/i.test(value)) return null
    try {
      return new URL(value.startsWith('http') ? value : `https://${value.replace(/^\/+/, '')}`)
    } catch {
      return null
    }
  }
}

export function parseFeishuBitableLocator(value: unknown): FeishuBitableLocator {
  const input = String(value ?? '').trim()
  if (!input) return emptyLocator()
  const url = parseUrlLike(input)
  if (url) {
    const tableId = url.searchParams.get('table')?.trim() || null
    const segments = url.pathname.split('/').filter(Boolean)
    const wikiNodeToken = pathToken(segments, 'wiki')
    if (wikiNodeToken) {
      return { kind: 'wiki', input, appToken: null, wikiNodeToken, tableId }
    }
    const appToken = pathToken(segments, 'base')
    if (appToken) {
      return { kind: 'base', input, appToken, wikiNodeToken: null, tableId }
    }
  }
  const tableMatch = input.match(/[?&]table=([A-Za-z0-9]+)/i)
  return {
    kind: 'token',
    input,
    appToken: input.split(/[?#]/)[0]?.trim() || null,
    wikiNodeToken: null,
    tableId: tableMatch?.[1] ?? null,
  }
}

export function storedBitableToken(locator: FeishuBitableLocator): string | null {
  switch (locator.kind) {
    case 'empty':
      return null
    case 'wiki':
      return locator.wikiNodeToken
    case 'base':
    case 'token':
      return locator.appToken
    default: {
      const exhaustive: never = locator.kind
      return exhaustive
    }
  }
}

export function missingMappedFields(requiredLabels: string[], availableFieldNames: string[]): string[] {
  const available = new Set(availableFieldNames.map((name) => name.trim()))
  return requiredLabels.filter((label) => !available.has(label))
}

export function mappingCompleteForTable(
  requiredLabels: string[],
  availableFieldNames: string[] | null,
): boolean {
  if (requiredLabels.some((label) => !label)) return false
  if (!availableFieldNames) return false
  return missingMappedFields(requiredLabels, availableFieldNames).length === 0
}

export function maskSecret(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  if (!trimmed) return null
  if (trimmed.length <= 4) return '****'
  return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`
}

export function capabilityStatusForTable(input: {
  mode: BitableMode
  credentialsConfigured: boolean
  tableConfigured: boolean
  mappingComplete: boolean
  lastReadAt: string | null
  lastError: string | null
}): CapabilityStatus {
  if (!input.credentialsConfigured || !input.tableConfigured) return 'unconfigured'
  if (input.mode === 'mock') return 'pending_verification'
  if (input.lastError || !input.mappingComplete || !input.lastReadAt) return 'pending_verification'
  return 'connected'
}

export function overallCapabilityStatus(tables: { plans: TableCapability; orders: TableCapability }): CapabilityStatus {
  const configured = [tables.plans, tables.orders].filter((table) => table.configured)
  if (configured.length === 0) return 'unconfigured'
  if (configured.every((table) => table.capabilityStatus === 'connected')) return 'connected'
  return 'pending_verification'
}
