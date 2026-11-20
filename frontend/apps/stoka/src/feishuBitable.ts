export const FEISHU_CAPABILITY_STATUSES = ['unconfigured', 'pending_verification', 'connected'] as const
export type FeishuCapabilityStatus = (typeof FEISHU_CAPABILITY_STATUSES)[number]

export type FeishuBitableField = {
  table_id?: string
  fieldId: string
  fieldName: string
  type: string
  options?: string[]
}

export type DiscoveredTable = {
  tableId: string
  tableName: string
  fieldNames: string[]
  fields?: FeishuBitableField[]
}

export type FeishuBitableSyncSummary = {
  writebackFailure?: { stage: 'write' | 'readback'; message: string; recordId: string; confirmedRecordIds: string[] }
  plansRead: number
  plansUpserted: number
  plansRemoved: number
  ordersRead: number
  ordersUpserted: number
  ordersRemoved: number
  mappingIssues: Array<{ table: 'plans' | 'orders'; recordId?: string; message: string }>
}

export type FeishuBitablePublicStatus = {
  capabilityStatus: FeishuCapabilityStatus
  mode: 'live' | 'mock'
  credentialsConfigured: boolean
  appId: string | null
  appIdMasked: string | null
  appSecretConfigured: boolean
  bitableAppTokenConfigured: boolean
  bitableAppTokenMasked: string | null
  mapping: {
    plans: Record<string, string> & {
      productMapping?: Record<string, string>
      customerMapping?: Record<string, string>
      warehouseMapping?: Record<string, string>
    }
    orders: Record<string, string> & {
      productMapping?: Record<string, string>
      customerMapping?: Record<string, string>
      warehouseMapping?: Record<string, string>
    }
  }
  tables: {
    plans: FeishuTableCapability
    orders: FeishuTableCapability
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

export type FeishuTableCapability = {
  configured: boolean
  tableId: string | null
  tableName: string | null
  fieldMappingComplete: boolean
  missingFieldLabels: string[]
  lastReadAt: string | null
  lastReadRecordCount: number | null
  lastError: string | null
  capabilityStatus: FeishuCapabilityStatus
}

export const FEISHU_CAPABILITY_LABELS: Record<FeishuCapabilityStatus, string> = {
  unconfigured: '未配置',
  pending_verification: '待验证',
  connected: '已接入',
}

export const PLAN_MAPPING_FIELDS = [
  { key: 'customer', title: '客户', required: true, help: '' },
  { key: 'product', title: '产品', required: true, help: '' },
  { key: 'planDate', title: '计划月份', required: true, help: '支持日期或月份，自动识别月初和月末' },
  { key: 'warehouse', title: '港口大仓', required: true, help: '' },
  { key: 'quantity', title: '数量（箱）', required: true, help: '按产品管理中的每箱净重自动换算吨数' },
] as const

export const PLAN_WEIGHT_FIELDS = [
  { key: 'netWeight', title: '计划每箱净重', types: ['2'], target: false },
  { key: 'productLink', title: '计划关联产品', types: ['18', '21'], target: false },
  { key: 'folioCode', title: '关联产品编号', types: ['1', '1005'], target: true },
  { key: 'folioStatus', title: '关联产品状态', types: ['1', '3', '20'], target: true },
  { key: 'folioPackage', title: '关联产品包装单位', types: ['1', '3'], target: true },
  { key: 'folioWeightUnit', title: '关联产品净重单位', types: ['1', '3'], target: true },
  { key: 'folioWeight', title: '关联产品每箱净重', types: ['2'], target: true },
] as const

export function planWeightOptions(tables: DiscoveredTable[], tableId: string, mapping: Record<string, string>) {
  const fields = tables.find(table => table.tableId === tableId)?.fields ?? []
  const target = fields.find(field => field.fieldId === mapping.productLink)?.table_id
  const targetFields = tables.find(table => table.tableId === target)?.fields ?? []
  return PLAN_WEIGHT_FIELDS.map(field => ({
    ...field,
    options: (field.target ? targetFields : fields)
      .filter(item => (field.types as readonly string[]).includes(item.type)
        && (field.key !== 'productLink' || Boolean(item.table_id && item.table_id !== tableId)))
      .map(item => ({ value: item.fieldId, label: item.fieldName })),
  }))
}

export const ORDER_MAPPING_FIELDS = [
  { key: 'customer', title: '客户', required: true, help: '' },
  { key: 'warehouse', title: '港口大仓', required: true, help: '' },
  { key: 'product', title: '产品', required: true, help: '' },
  { key: 'arrivalDate', title: '到货日期', required: true, help: '日期留空的订单仍可同步，补填后才参与按日期计算。' },
  { key: 'quantity', title: '数量（箱）', required: true, help: '按产品管理中的每箱净重自动换算吨数' },
  { key: 'remark', title: '备注', required: false, help: '' },
] as const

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

export function constrainMappingToFieldNames(
  mapping: Record<string, string> | undefined,
  fieldNames: string[],
  fields: readonly { key: string; title: string }[],
): Record<string, string> {
  const available = new Set(fieldNames)
  return Object.fromEntries(fields.map((field) => {
    const value = String(mapping?.[field.key] ?? '').trim()
    return [field.key, available.has(value) ? value : '']
  }))
}

export function mappingSelectionComplete(
  mapping: Record<string, string> | undefined,
  fields: readonly { key: string; required?: boolean }[],
  fieldNames: string[],
): boolean {
  if (fieldNames.length === 0) return false
  return fields.every((field) => !field.required || fieldNames.includes(String(mapping?.[field.key] ?? '').trim()))
}

export function mappingHasSelection(
  mapping: Record<string, string> | undefined,
  fields: readonly { key: string }[],
): boolean {
  return fields.some((field) => String(mapping?.[field.key] ?? '').trim())
}

export function fieldNamesForTable(
  status: FeishuBitablePublicStatus | null,
  tableId: string,
): string[] {
  if (!status || !tableId) return []
  return status.discoveredTables.find((table) => table.tableId === tableId)?.fieldNames ?? []
}

export function fieldOptionsForTable(
  status: FeishuBitablePublicStatus | null,
  tableId: string,
  fieldName: string,
): string[] {
  if (!status || !tableId || !fieldName) return []
  const table = status.discoveredTables.find((item) => item.tableId === tableId)
  if (!table || !table.fields) return []
  const field = table.fields.find((f) => f.fieldName === fieldName)
  return field?.options ?? []
}

export function mappingWithDefaults(
  mapping: Record<string, string> | undefined,
  fields: readonly { key: string; title: string }[],
): Record<string, string> {
  return Object.fromEntries(fields.map((field) => {
    const value = String(mapping?.[field.key] ?? '').trim()
    return [field.key, value]
  }))
}

export function mappingSummary(
  mapping: Record<string, string> | undefined,
  fields: readonly { key: string; title: string }[],
): string {
  const resolved = mappingWithDefaults(mapping, fields)
  return fields.map((field) => resolved[field.key] || '未选择').join('、')
}

export function mappingsEqual(
  left: Record<string, string> | undefined,
  right: Record<string, string> | undefined,
  fields: readonly { key: string; title: string }[],
): boolean {
  return fields.every((field) => String(left?.[field.key] ?? '').trim() === String(right?.[field.key] ?? '').trim())
}

export function displayFeishuCapability(status: FeishuBitablePublicStatus): FeishuCapabilityStatus {
  if (status.mode === 'mock' && status.capabilityStatus === 'connected') return 'pending_verification'
  return status.capabilityStatus
}

export function isFeishuBitablePublicStatus(value: unknown): value is FeishuBitablePublicStatus {
  if (!isRecord(value)) return false
  const row = value
  const nullableStrings = ['appId', 'appIdMasked', 'bitableAppTokenMasked', 'lastProbeAt', 'lastProbeStatus', 'lastProbeError', 'lastSyncAt', 'lastSyncStatus', 'lastSyncError']
  const booleans = ['credentialsConfigured', 'appSecretConfigured', 'bitableAppTokenConfigured']
  return isCapability(row.capabilityStatus)
    && (row.mode === 'live' || row.mode === 'mock')
    && nullableStrings.every((key) => nullableString(row[key]))
    && booleans.every((key) => typeof row[key] === 'boolean')
    && stringArray(row.notes)
    && isRecord(row.tables) && isTableCapability(row.tables.plans) && isTableCapability(row.tables.orders)
    && isRecord(row.mapping) && isFieldMapping(row.mapping.plans) && isFieldMapping(row.mapping.orders)
    && Array.isArray(row.discoveredTables) && row.discoveredTables.every((table) => isRecord(table)
      && typeof table.tableId === 'string' && typeof table.tableName === 'string' && stringArray(table.fieldNames)
      && (table.fields === undefined || (Array.isArray(table.fields) && table.fields.every((field) => isRecord(field)
        && ['fieldId', 'fieldName', 'type'].every((key) => typeof field[key] === 'string')
        && (field.table_id === undefined || typeof field.table_id === 'string')
        && (field.options === undefined || stringArray(field.options))))))
    && (row.lastSyncSummary === null || isFeishuBitableSyncSummary(row.lastSyncSummary))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nullableString(value: unknown): boolean { return value === null || typeof value === 'string' }
function stringArray(value: unknown): boolean { return Array.isArray(value) && value.every((item) => typeof item === 'string') }
function isCapability(value: unknown): boolean { return FEISHU_CAPABILITY_STATUSES.includes(value as FeishuCapabilityStatus) }
function nonnegativeInteger(value: unknown): boolean { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }

function isTableCapability(value: unknown): boolean {
  return isRecord(value) && typeof value.configured === 'boolean' && typeof value.fieldMappingComplete === 'boolean'
    && ['tableId', 'tableName', 'lastReadAt', 'lastError'].every((key) => nullableString(value[key]))
    && stringArray(value.missingFieldLabels) && isCapability(value.capabilityStatus)
    && (value.lastReadRecordCount === null || nonnegativeInteger(value.lastReadRecordCount))
}

function isFieldMapping(value: unknown): boolean {
  // Unknown string dictionaries may be present in older responses; the form's
  // explicit field allowlist excludes them from editing/saving.
  return isRecord(value) && Object.entries(value).every(([key, item]) => {
    if ([...PLAN_MAPPING_FIELDS, ...ORDER_MAPPING_FIELDS].some((field) => field.key === key)) return typeof item === 'string'
    const dictionary = isRecord(item) && Object.values(item).every((target) => typeof target === 'string')
    return ['productMapping', 'customerMapping', 'warehouseMapping'].includes(key) ? dictionary : typeof item === 'string' || dictionary
  })
}

export function isFeishuBitableSyncSummary(value: unknown): value is FeishuBitableSyncSummary {
  return isRecord(value)
    && ['plansRead', 'plansUpserted', 'plansRemoved', 'ordersRead', 'ordersUpserted', 'ordersRemoved'].every((key) => nonnegativeInteger(value[key]))
    && (value.writebackFailure === undefined || (isRecord(value.writebackFailure)
      && ['write', 'readback'].includes(String(value.writebackFailure.stage))
      && typeof value.writebackFailure.message === 'string'
      && typeof value.writebackFailure.recordId === 'string'
      && stringArray(value.writebackFailure.confirmedRecordIds)))
    && Array.isArray(value.mappingIssues) && value.mappingIssues.every((issue) => isRecord(issue)
      && (issue.table === 'plans' || issue.table === 'orders') && typeof issue.message === 'string'
      && (issue.recordId === undefined || typeof issue.recordId === 'string'))
}

export function fallbackUnconfiguredStatus(): FeishuBitablePublicStatus {
  const table = {
    configured: false,
    tableId: null,
    tableName: null,
    fieldMappingComplete: false,
    missingFieldLabels: [] as string[],
    lastReadAt: null,
    lastReadRecordCount: null,
    lastError: null,
    capabilityStatus: 'unconfigured' as const,
  }
  return {
    capabilityStatus: 'unconfigured',
    mode: 'live',
    credentialsConfigured: false,
    appId: null,
    appIdMasked: null,
    appSecretConfigured: false,
    bitableAppTokenConfigured: false,
    bitableAppTokenMasked: null,
    mapping: { plans: {}, orders: {} },
    tables: { plans: table, orders: { ...table } },
    discoveredTables: [],
    lastProbeAt: null,
    lastProbeStatus: null,
    lastProbeError: null,
    lastSyncAt: null,
    lastSyncStatus: null,
    lastSyncError: null,
    lastSyncSummary: null,
    notes: ['尚未读取到完整接入状态，不能视为已接入。'],
  }
}

export const FOLIO_SYNC_FIELDS = {
  customer: '同步客户集团编号',
  product: '同步 Folio 产品编号',
  warehouse: '同步发货仓编号',
} as const


export function usesOrderFolioNumber(dimension: keyof typeof FOLIO_SYNC_FIELDS, field: string): boolean {
  const links = { customer: '合同资料', product: 'Folio 产品', warehouse: '发货仓' }
  return field === FOLIO_SYNC_FIELDS[dimension] || field === links[dimension]
    || (dimension === 'customer' && field === '合同')
}
