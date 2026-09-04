export const FEISHU_BITABLE_SETTING_ID = 'default'
export const FEISHU_BITABLE_SOURCE = 'feishu_bitable'

export const CAPABILITY_STATUSES = ['unconfigured', 'pending_verification', 'connected'] as const
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number]

export const BITABLE_MODES = ['live', 'mock'] as const
export type BitableMode = (typeof BITABLE_MODES)[number]

export const PLAN_FIELD_KEYS = [
  'customer',
  'product',
  'planDate',
  'warehouse',
  'totalQtyTon',
  'totalBoxQty',
  'planStartDate',
  'planEndDate',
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

export const REQUIRED_PLAN_FIELD_KEYS = ['customer', 'product', 'planDate', 'warehouse', 'totalQtyTon'] as const
export const REQUIRED_ORDER_FIELD_KEYS = ['customer', 'warehouse', 'product', 'outboundDate'] as const

export const DEFAULT_PLAN_FIELD_MAPPING: Record<PlanFieldKey, string> = {
  customer: '客户',
  product: '产品',
  planDate: '月份',
  warehouse: '仓库',
  totalQtyTon: '数量（吨）',
  totalBoxQty: '计划总箱数',
  planStartDate: '计划开始日期',
  planEndDate: '计划结束日期',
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

export type ProductMapping = Record<string, string>
export type CustomerMapping = Record<string, string>
export type WarehouseMapping = Record<string, string>
export type UnitMapping = Record<string, string>

type ManualQuantityFieldMapping = {
  /** Selected Feishu field names. Selecting either switches this table to manual quantity/unit mode. */
  quantity?: string
  unit?: string
  /** In manual mode every Feishu value must map to an exact Stoka master-data id. */
  warehouseMapping?: WarehouseMapping
  unitMapping?: UnitMapping
}

export type PlanFieldMapping = Record<PlanFieldKey, string> & ManualQuantityFieldMapping & {
  productMapping?: ProductMapping
  customerMapping?: CustomerMapping
}
export type OrderFieldMapping = Record<OrderFieldKey, string> & ManualQuantityFieldMapping & {
  productMapping?: ProductMapping
  customerMapping?: CustomerMapping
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
    plans: {
      ...emptyKeyedMapping(PLAN_FIELD_KEYS),
      productMapping: {},
      customerMapping: {},
      warehouseMapping: {},
      unitMapping: {},
    },
    orders: {
      ...emptyKeyedMapping(ORDER_FIELD_KEYS),
      productMapping: {},
      customerMapping: {},
      warehouseMapping: {},
      unitMapping: {},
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

function optionalFieldLabel(value: unknown): string | undefined {
  const normalized = normalizeFieldLabel(value)
  return normalized || undefined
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
      productMapping: productMappingFromUnknown(plansObj.productMapping),
      customerMapping: customerMappingFromUnknown(plansObj.customerMapping),
      warehouseMapping: valueMappingFromUnknown(plansObj.warehouseMapping),
      unitMapping: valueMappingFromUnknown(plansObj.unitMapping),
      quantity: optionalFieldLabel(plansObj.quantity),
      unit: optionalFieldLabel(plansObj.unit),
    } as PlanFieldMapping,
    orders: {
      ...mappingFromUnknown(ordersObj, ORDER_FIELD_KEYS),
      productMapping: productMappingFromUnknown(ordersObj.productMapping),
      customerMapping: customerMappingFromUnknown(ordersObj.customerMapping),
      warehouseMapping: valueMappingFromUnknown(ordersObj.warehouseMapping),
      unitMapping: valueMappingFromUnknown(ordersObj.unitMapping),
      quantity: optionalFieldLabel(ordersObj.quantity),
      unit: optionalFieldLabel(ordersObj.unit),
    } as OrderFieldMapping,
  }
}

export function usesManualQuantityUnit(mapping: ManualQuantityFieldMapping): boolean {
  return Boolean(mapping.quantity?.trim() || mapping.unit?.trim())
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
    if (!availableFieldNames) return [selected]
    return availableFieldNames.includes(selected) ? [] : [selected]
  })
}

export function unmappedRequiredPlanFieldLabels(
  mapping: PlanFieldMapping,
  availableFieldNames: string[] | null,
): string[] {
  const missing: string[] = []

  const hasCustomer = mapping.customer?.trim()
  if (!hasCustomer) missing.push(DEFAULT_PLAN_FIELD_MAPPING.customer)
  else if (availableFieldNames && !availableFieldNames.includes(hasCustomer)) missing.push(hasCustomer)

  const hasProduct = mapping.product?.trim()
  if (!hasProduct) missing.push(DEFAULT_PLAN_FIELD_MAPPING.product)
  else if (availableFieldNames && !availableFieldNames.includes(hasProduct)) missing.push(hasProduct)

  const hasPlanDate = mapping.planDate?.trim()
  const hasStartDate = mapping.planStartDate?.trim()
  if (!hasPlanDate && !hasStartDate) {
    missing.push(DEFAULT_PLAN_FIELD_MAPPING.planDate)
  } else if (hasPlanDate) {
    if (availableFieldNames && !availableFieldNames.includes(hasPlanDate)) missing.push(hasPlanDate)
  } else if (hasStartDate) {
    if (availableFieldNames && !availableFieldNames.includes(hasStartDate)) missing.push(hasStartDate)
  }

  const manualQuantityUnit = usesManualQuantityUnit(mapping)
  const hasWarehouse = mapping.warehouse?.trim()
  const hasTemplate = mapping.templateName?.trim()
  if (!hasWarehouse && (!hasTemplate || manualQuantityUnit)) {
    missing.push(DEFAULT_PLAN_FIELD_MAPPING.warehouse)
  } else if (hasWarehouse) {
    if (availableFieldNames && !availableFieldNames.includes(hasWarehouse)) missing.push(hasWarehouse)
  } else if (hasTemplate) {
    if (availableFieldNames && !availableFieldNames.includes(hasTemplate)) missing.push(hasTemplate)
  }

  if (manualQuantityUnit) {
    const quantity = mapping.quantity?.trim()
    const unit = mapping.unit?.trim()
    if (!quantity) missing.push('数量')
    else if (availableFieldNames && !availableFieldNames.includes(quantity)) missing.push(quantity)
    if (!unit) missing.push('单位')
    else if (availableFieldNames && !availableFieldNames.includes(unit)) missing.push(unit)
    return missing
  }

  const hasQty = mapping.totalQtyTon?.trim()
  const hasBoxes = mapping.totalBoxQty?.trim()
  if (!hasQty && !hasBoxes) {
    missing.push(DEFAULT_PLAN_FIELD_MAPPING.totalQtyTon)
  } else if (hasQty) {
    if (availableFieldNames && !availableFieldNames.includes(hasQty)) missing.push(hasQty)
  } else if (hasBoxes) {
    if (availableFieldNames && !availableFieldNames.includes(hasBoxes)) missing.push(hasBoxes)
  }

  return missing
}

export function requiredPlanFieldLabels(mapping: PlanFieldMapping): string[] {
  const labels: string[] = []
  if (mapping.customer?.trim()) labels.push(mapping.customer.trim())
  if (mapping.product?.trim()) labels.push(mapping.product.trim())
  if (mapping.planDate?.trim()) labels.push(mapping.planDate.trim())
  else if (mapping.planStartDate?.trim()) labels.push(mapping.planStartDate.trim())
  if (mapping.warehouse?.trim()) labels.push(mapping.warehouse.trim())
  else if (mapping.templateName?.trim()) labels.push(mapping.templateName.trim())
  if (usesManualQuantityUnit(mapping)) {
    if (mapping.quantity?.trim()) labels.push(mapping.quantity.trim())
    if (mapping.unit?.trim()) labels.push(mapping.unit.trim())
  } else if (mapping.totalQtyTon?.trim()) labels.push(mapping.totalQtyTon.trim())
  else if (mapping.totalBoxQty?.trim()) labels.push(mapping.totalBoxQty.trim())
  return labels
}

export function requiredOrderFieldLabels(mapping: OrderFieldMapping): string[] {
  const labels = REQUIRED_ORDER_FIELD_KEYS.map((key) => mapping[key])
  if (usesManualQuantityUnit(mapping)) {
    labels.push(mapping.quantity ?? '', mapping.unit ?? '')
  }
  return labels
}

export function unmappedRequiredOrderFieldLabels(
  mapping: OrderFieldMapping,
  availableFieldNames: string[] | null,
): string[] {
  const keys: Array<keyof OrderFieldMapping> = usesManualQuantityUnit(mapping)
    ? [...REQUIRED_ORDER_FIELD_KEYS, 'quantity', 'unit']
    : [...REQUIRED_ORDER_FIELD_KEYS]
  const titles: Record<string, string> = { ...DEFAULT_ORDER_FIELD_MAPPING, quantity: '数量', unit: '单位' }
  return keys.flatMap((key) => {
    const selected = normalizeFieldLabel(mapping[key])
    if (!selected) return [titles[key] ?? key]
    return availableFieldNames && !availableFieldNames.includes(selected) ? [selected] : []
  })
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
