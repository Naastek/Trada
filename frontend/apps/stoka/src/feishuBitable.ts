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
  { key: 'customer', title: '客户', help: '填写飞书计划表表头原文。单元格值匹配 Stoka 客户名称、编码或 ID。' },
  { key: 'product', title: '产品', help: '填写飞书计划表表头原文。单元格值匹配 Stoka 产品名称、编码或 ID。' },
  { key: 'planStartDate', title: '计划开始日期', help: '填写飞书计划表表头原文。日期列即可。' },
  { key: 'planEndDate', title: '计划结束日期', help: '填写飞书计划表表头原文。日期列即可。' },
  { key: 'totalQtyTon', title: '计划总量吨', help: '与计划总箱数至少填一列。列名须与表头一致。' },
  { key: 'totalBoxQty', title: '计划总箱数', help: '与计划总量吨至少填一列。列名须与表头一致。' },
  { key: 'templateName', title: '分摊模板', help: '可选。客户有多份模板时必填；仅一份或名为「默认模板」时可留空。' },
] as const

export const ORDER_MAPPING_FIELDS = [
  { key: 'customer', title: '客户', help: '填写飞书订单表表头原文。单元格值匹配 Stoka 客户名称、编码或 ID。' },
  { key: 'warehouse', title: '港口大仓', help: '填写飞书订单表表头原文。匹配仓库名称、编码或 ID。' },
  { key: 'product', title: '产品', help: '填写飞书订单表表头原文。匹配 Stoka 产品名称、编码或 ID。' },
  { key: 'outboundDate', title: '出货日期', help: '填写飞书订单表表头原文。日期列即可。' },
  { key: 'qtyTon', title: '订单吨数', help: '与订单箱数至少填一列。列名须与表头一致。' },
  { key: 'boxQty', title: '订单箱数', help: '与订单吨数至少填一列。列名须与表头一致。' },
  { key: 'remark', title: '备注', help: '可选。填写飞书订单表表头原文。' },
] as const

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
