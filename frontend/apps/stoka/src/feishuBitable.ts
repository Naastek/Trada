export const FEISHU_CAPABILITY_STATUSES = ['unconfigured', 'pending_verification', 'connected'] as const
export type FeishuCapabilityStatus = (typeof FEISHU_CAPABILITY_STATUSES)[number]

export type FeishuBitableField = {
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
      /** `box`、`kilogram`、`ton` 或 `package:<SKU 包装单位>`。 */
      unitMapping?: Record<string, string>
    }
    orders: Record<string, string> & {
      productMapping?: Record<string, string>
      customerMapping?: Record<string, string>
      warehouseMapping?: Record<string, string>
      /** `box`、`kilogram`、`ton` 或 `package:<SKU 包装单位>`。 */
      unitMapping?: Record<string, string>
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
  { key: 'planDate', title: '计划月份', required: true, help: '支持日期或月份，自动按月汇总' },
  { key: 'warehouse', title: '港口大仓', required: true, help: '' },
  { key: 'quantity', title: '数量', required: false, help: '新表结构：与「单位」成对选择' },
  { key: 'unit', title: '单位', required: false, help: '新表结构：与「数量」成对选择' },
  { key: 'totalQtyTon', title: '计划总量（吨，旧版）', required: false, help: '旧版映射保持原口径；切换到数量 + 单位后不再使用此列' },
] as const

export const ORDER_MAPPING_FIELDS = [
  { key: 'customer', title: '客户', required: true, help: '' },
  { key: 'warehouse', title: '港口大仓', required: true, help: '' },
  { key: 'product', title: '产品', required: true, help: '' },
  { key: 'outboundDate', title: '出货日期', required: true, help: '' },
  { key: 'quantity', title: '数量', required: false, help: '新表结构：与「单位」成对选择' },
  { key: 'unit', title: '单位', required: false, help: '新表结构：与「数量」成对选择' },
  { key: 'qtyTon', title: '订单吨数（旧版）', required: false, help: '旧版映射保持原口径；切换到数量 + 单位后不再使用此列' },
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
  const baseFields = fields.filter((field) => !['quantity', 'unit', 'totalQtyTon', 'qtyTon'].includes(field.key))
  const baseComplete = baseFields.every((field) => {
    if (!field.required) return true
    const value = String(mapping?.[field.key] ?? '').trim()
    return fieldNames.includes(value)
  })
  if (!baseComplete) return false
  const quantity = String(mapping?.quantity ?? '').trim()
  const unit = String(mapping?.unit ?? '').trim()
  if (quantity || unit) return Boolean(quantity && unit && fieldNames.includes(quantity) && fieldNames.includes(unit))
  const legacyKey = fields.some((field) => field.key === 'totalQtyTon') ? 'totalQtyTon' : 'qtyTon'
  return fieldNames.includes(String(mapping?.[legacyKey] ?? '').trim())
}

export function usesQuantityUnitMapping(mapping: Record<string, string> | undefined): boolean {
  return Boolean(String(mapping?.quantity ?? '').trim() || String(mapping?.unit ?? '').trim())
}

export function clearLegacyQuantityColumns(mapping: Record<string, string>): Record<string, string> {
  if (!usesQuantityUnitMapping(mapping)) return { ...mapping }
  return Object.fromEntries(Object.entries(mapping).filter(([key]) => !['totalQtyTon', 'totalBoxQty', 'qtyTon', 'boxQty'].includes(key)))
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
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return FEISHU_CAPABILITY_STATUSES.includes(row.capabilityStatus as FeishuCapabilityStatus)
    && (row.mode === 'live' || row.mode === 'mock')
    && Boolean(row.tables)
    && Boolean(row.mapping)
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
