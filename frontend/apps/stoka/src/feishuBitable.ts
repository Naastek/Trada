export const FEISHU_CAPABILITY_STATUSES = ['unconfigured', 'pending_verification', 'connected'] as const
export type FeishuCapabilityStatus = (typeof FEISHU_CAPABILITY_STATUSES)[number]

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
    plans: Record<string, string>
    orders: Record<string, string>
  }
  tables: {
    plans: FeishuTableCapability
    orders: FeishuTableCapability
  }
  discoveredTables: Array<{ tableId: string; tableName: string; fieldNames: string[] }>
  lastProbeAt: string | null
  lastProbeStatus: string | null
  lastProbeError: string | null
  lastSyncAt: string | null
  lastSyncStatus: string | null
  lastSyncError: string | null
  lastSyncSummary: {
    plansRead: number
    plansUpserted: number
    plansRemoved: number
    ordersRead: number
    ordersUpserted: number
    ordersRemoved: number
    mappingIssues: Array<{ table: 'plans' | 'orders'; recordId?: string; message: string }>
  } | null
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
  { key: 'customer', title: '客户', required: true, help: '试连接后从飞书计划表实际列名中选择。单元格值匹配 Stoka 客户名称、编码或 ID。' },
  { key: 'product', title: '产品', required: true, help: '试连接后从下拉选择。单元格值匹配 Stoka 产品名称、编码或 ID。' },
  { key: 'planStartDate', title: '计划开始日期', required: true, help: '试连接后从下拉选择日期列。' },
  { key: 'planEndDate', title: '计划结束日期', required: true, help: '试连接后从下拉选择日期列。' },
  { key: 'totalQtyTon', title: '计划总量吨', required: false, help: '与计划总箱数至少选一列。' },
  { key: 'totalBoxQty', title: '计划总箱数', required: false, help: '与计划总量吨至少选一列。' },
  { key: 'templateName', title: '分摊模板', required: false, help: '可选。客户有多份模板时需要。' },
] as const

export const ORDER_MAPPING_FIELDS = [
  { key: 'customer', title: '客户', required: true, help: '试连接后从飞书订单表实际列名中选择。' },
  { key: 'warehouse', title: '港口大仓', required: true, help: '试连接后从下拉选择。匹配仓库名称、编码或 ID。' },
  { key: 'product', title: '产品', required: true, help: '试连接后从下拉选择。' },
  { key: 'outboundDate', title: '出货日期', required: true, help: '试连接后从下拉选择日期列。' },
  { key: 'qtyTon', title: '订单吨数', required: false, help: '与订单箱数至少选一列。' },
  { key: 'boxQty', title: '订单箱数', required: false, help: '与订单吨数至少选一列。' },
  { key: 'remark', title: '备注', required: false, help: '可选。' },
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
  return fields.every((field) => {
    if (!field.required) return true
    const value = String(mapping?.[field.key] ?? '').trim()
    return fieldNames.includes(value)
  })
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
