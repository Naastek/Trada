export const FEISHU_BITABLE_SETTING_ID = 'default'
export const FEISHU_BITABLE_SOURCE = 'feishu_bitable'

export const CAPABILITY_STATUSES = ['unconfigured', 'pending_verification', 'connected'] as const
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number]

export const BITABLE_MODES = ['live', 'mock'] as const
export type BitableMode = (typeof BITABLE_MODES)[number]

export const PLAN_FIELD_KEYS = [
  'customer',
  'product',
  'planStartDate',
  'planEndDate',
  'totalQtyTon',
  'totalBoxQty',
  'templateName',
] as const
export type PlanFieldKey = (typeof PLAN_FIELD_KEYS)[number]

export const ORDER_FIELD_KEYS = [
  'customer',
  'warehouse',
  'product',
  'outboundDate',
  'qtyTon',
  'boxQty',
  'remark',
] as const
export type OrderFieldKey = (typeof ORDER_FIELD_KEYS)[number]

export const REQUIRED_PLAN_FIELD_KEYS = ['customer', 'product', 'planStartDate', 'planEndDate'] as const
export const REQUIRED_ORDER_FIELD_KEYS = ['customer', 'warehouse', 'product', 'outboundDate'] as const

export const DEFAULT_PLAN_FIELD_MAPPING: Record<PlanFieldKey, string> = {
  customer: '客户',
  product: '产品',
  planStartDate: '计划开始日期',
  planEndDate: '计划结束日期',
  totalQtyTon: '计划总量吨',
  totalBoxQty: '计划总箱数',
  templateName: '分摊模板',
}

export const DEFAULT_ORDER_FIELD_MAPPING: Record<OrderFieldKey, string> = {
  customer: '客户',
  warehouse: '港口大仓',
  product: '产品',
  outboundDate: '出货日期',
  qtyTon: '订单吨数',
  boxQty: '订单箱数',
  remark: '备注',
}

export type PlanFieldMapping = Record<PlanFieldKey, string>
export type OrderFieldMapping = Record<OrderFieldKey, string>

export type BitableFieldMapping = {
  plans: PlanFieldMapping
  orders: OrderFieldMapping
}

export type FeishuBitableRecord = {
  recordId: string
  fields: Record<string, unknown>
}

export type FeishuBitableField = {
  fieldId: string
  fieldName: string
  type: string
}

export type FeishuBitableTable = {
  tableId: string
  tableName: string
  fields: FeishuBitableField[]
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
  discoveredTables: Array<{ tableId: string; tableName: string; fieldNames: string[] }>
  lastProbeAt: string | null
  lastProbeStatus: string | null
  lastProbeError: string | null
  lastSyncAt: string | null
  lastSyncStatus: string | null
  lastSyncError: string | null
  lastSyncSummary: FeishuBitableSyncSummary | null
  notes: string[]
}

export type FeishuBitableSyncSummary = {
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
    plans: emptyKeyedMapping(PLAN_FIELD_KEYS),
    orders: emptyKeyedMapping(ORDER_FIELD_KEYS),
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

export function parseFieldMapping(value: unknown): BitableFieldMapping {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as { plans?: unknown; orders?: unknown }
    : {}
  return {
    plans: mappingFromUnknown(source.plans, PLAN_FIELD_KEYS) as PlanFieldMapping,
    orders: mappingFromUnknown(source.orders, ORDER_FIELD_KEYS) as OrderFieldMapping,
  }
}

export function unmappedRequiredFieldLabels(
  mapping: Record<string, string>,
  requiredKeys: readonly string[],
  titles: Record<string, string>,
  availableFieldNames: string[] | null,
): string[] {
  return requiredKeys.flatMap((key) => {
    const selected = String(mapping[key] ?? '').trim()
    if (!selected) return [titles[key] ?? key]
    if (!availableFieldNames) return [selected]
    return availableFieldNames.includes(selected) ? [] : [selected]
  })
}

export function requiredPlanFieldLabels(mapping: PlanFieldMapping): string[] {
  return REQUIRED_PLAN_FIELD_KEYS.map((key) => mapping[key])
}

export function requiredOrderFieldLabels(mapping: OrderFieldMapping): string[] {
  return REQUIRED_ORDER_FIELD_KEYS.map((key) => mapping[key])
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
