import { OWNED_WAREHOUSE_TYPE, LEGACY_OWNED_WAREHOUSE_TYPE, Product, WarehouseRow, ParameterRow, DemandRow, AppData } from '../types'
export function dateOnly(value: string | null | undefined) {
  return value ? String(value).slice(0, 10) : ''
}

export function todayLocalDate() {
  const date = new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function n(value: unknown) {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

export function numberInputText(value: unknown) {
  if (value === null || value === undefined || value === '') return ''
  const parsed = Number(value)
  return Number.isFinite(parsed) ? String(parsed) : String(value)
}

export function ton(value: unknown) {
  return Math.round(n(value)).toLocaleString('zh-CN')
}

export function kg(value: unknown) {
  return n(value).toLocaleString('zh-CN', { maximumFractionDigits: 3 })
}

export function boxRate(value: unknown) {
  return n(value).toLocaleString('zh-CN', { maximumFractionDigits: 3 })
}

export function ratio(value: unknown) {
  return n(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

export function box(valueTon: unknown, product: Product | undefined) {
  if (!product) return '-'
  return Math.round(n(valueTon) * n(product.box_conversion_rate)).toLocaleString('zh-CN')
}

export function productSpec(product: Product | undefined) {
  if (!product) return '-'
  return `${product.specification}，${kg(product.box_weight_kg)} kg/箱，${boxRate(product.box_conversion_rate)} 箱/吨`
}

export function parameterLabel(row: ParameterRow | Record<string, unknown>) {
  return String(row.key) === 'production_days' ? '上游准备周期' : String(row.label)
}

export function parameterNumber(data: AppData, key: string, fallback: number) {
  const value = data.parameters.find((row) => row.key === key)?.value_json
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function parameterInputText(data: AppData, key: string, fallback: number) {
  return numberInputText(parameterNumber(data, key, fallback))
}

export function demandRangeText(row: DemandRow | Record<string, unknown>) {
  const start = dateOnly(String(row.demand_start_date ?? row.demand_date ?? ''))
  const end = dateOnly(String(row.demand_end_date ?? row.demand_date ?? ''))
  if (!start && !end) return '-'
  return start === end || !end ? start : `${start} 至 ${end}`
}

export function compactDateTime(value: string | null | undefined) {
  if (!value) return '-'
  const text = String(value)
  return text.length > 10 ? text.slice(5, 16).replace('T', ' ') : dateOnly(text)
}

export const statusLabels: Record<string, string> = {
  active: '启用',
  inactive: '停用',
  normal: '正常',
  stale: '过期',
  planned: '计划',
  in_transit: '在途',
  customs: '清关',
  inspection: '查验',
  stored: '入库',
  exception: '异常',
  deleted: '已删除',
  confirmed: '已确认',
  superseded: '已覆盖',
  suggested: '建议',
  open: '未处理',
  locked: '已锁定',
  completed: '已完成',
  cancelled: '已取消',
  posted: '已保存',
  manual: '手动',
  default: '默认',
  estimated: '预估',
  precise: '精确',
}

export const activeStatusOptions = [
  { value: 'active', label: '启用' },
  { value: 'inactive', label: '停用' },
]

export const productSupplyStatusOptions = [
  { value: 'active', label: '供应中' },
  { value: 'inactive', label: '停止供应' },
]

export const inventoryStatusOptions = [
  { value: 'normal', label: '正常' },
  { value: 'stale', label: '待确认' },
  { value: 'exception', label: '异常' },
]

export const shipmentStatusOptions = [
  { value: 'planned', label: '计划' },
  { value: 'in_transit', label: '在途' },
  { value: 'customs', label: '清关' },
  { value: 'inspection', label: '查验' },
  { value: 'stored', label: '入库' },
  { value: 'exception', label: '异常' },
  { value: 'cancelled', label: '已取消' },
]

export const alertRiskOptions = [
  { value: 'P0', label: 'P0' },
  { value: 'P1', label: 'P1' },
  { value: 'P2', label: 'P2' },
  { value: 'P3', label: 'P3' },
]

export const alertTypeOptions = [
  { value: 'current_shortage', label: '当前缺口' },
  { value: 'future_shortage', label: '未来缺口' },
  { value: 'master_data_missing', label: '主数据缺失' },
  { value: 'master_data_invalid', label: '主数据异常' },
  { value: 'inventory_runway', label: '库存见底' },
  { value: 'overstock', label: '压仓库存' },
  { value: 'shipment_delay', label: '船期延误' },
]

export const alertStatusOptions = [
  { value: 'open', label: '未处理' },
  { value: 'completed', label: '已完成' },
  { value: 'cancelled', label: '已取消' },
]

export function findName<T extends { id: string }>(items: T[], id: string | null | undefined, pick: (item: T) => string) {
  if (!id) return '-'
  return items.find((item) => item.id === id) ? pick(items.find((item) => item.id === id) as T) : id
}

export function productName(data: AppData, id: string | null | undefined) {
  return findName(data.products, id, (item) => item.product_name)
}

export function customerName(data: AppData, id: string | null | undefined) {
  return findName(data.customers, id, (item) => item.customer_name)
}

export function cleanDcDisplay(name: string | null | undefined, customer?: string | null) {
  const original = String(name ?? '').trim()
  if (!original) return '-'
  let text = original
  if (customer && text.startsWith(customer)) {
    text = text.slice(customer.length).trim()
  }
  text = text.replace(/\s*DC$/i, '').trim()
  return text || original
}

export function dcName(data: AppData, id: string | null | undefined) {
  if (!id) return '-'
  const dc = data.dcs.find((item) => item.id === id)
  if (!dc) return id
  return cleanDcDisplay(dc.dc_name, customerName(data, dc.customer_id))
}

export function warehouseNameFromPort(portName: string | null | undefined) {
  const port = String(portName ?? '').trim().replace(/港口$/, '')
  if (!port) return ''
  return port.endsWith('仓') ? port : `${port}仓`
}

export function formatWarehouseName(warehouse: Pick<WarehouseRow, 'warehouse_name' | 'port_name'> | undefined) {
  if (!warehouse) return '-'
  const port = String(warehouse.port_name ?? '').trim()
  const name = String(warehouse.warehouse_name ?? '').trim()
  if (name && name !== OWNED_WAREHOUSE_TYPE && name !== LEGACY_OWNED_WAREHOUSE_TYPE) return name
  return warehouseNameFromPort(port) || name || port || '-'
}

export function warehouseName(data: AppData, id: string | null | undefined) {
  if (!id) return '-'
  const warehouse = data.warehouses.find((item) => item.id === id)
  return warehouse ? formatWarehouseName(warehouse) : id
}

export function warehousePortName(data: AppData, id: string | null | undefined) {
  if (!id) return ''
  return String(data.warehouses.find((item) => item.id === id)?.port_name ?? '')
}

export function formatWarehouseType(type: string | null | undefined) {
  const text = String(type ?? '').trim()
  return text === LEGACY_OWNED_WAREHOUSE_TYPE || !text ? OWNED_WAREHOUSE_TYPE : text
}

export function valueText(value: unknown) {
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value ?? '')
}

export function activeProducts(data: AppData) {
  return data.products.filter((product) => product.status === 'active')
}

export function activeCustomers(data: AppData) {
  return data.customers
}

export function activeWarehouses(data: AppData) {
  return data.warehouses.filter((warehouse) => warehouse.status === 'active')
}

export function includeSelectedById<T extends { id: string }>(options: T[], allRows: T[], selectedId: string | null | undefined) {
  if (!selectedId || options.some((row) => row.id === selectedId)) return options
  const selected = allRows.find((row) => row.id === selectedId)
  return selected ? [...options, selected] : options
}

export function customerDcs(data: AppData, customerId: string) {
  return data.dcs.filter((dc) => dc.customer_id === customerId && dc.status === 'active')
}

export function allCustomerDcs(data: AppData, customerId: string) {
  return data.dcs.filter((dc) => dc.customer_id === customerId)
}

export function customerProducts(data: AppData, customerId: string) {
  const productIds = new Set(
    data.bindings.filter((binding) => binding.customer_id === customerId).map((binding) => binding.product_id),
  )
  return data.products.filter((product) => productIds.has(product.id) && product.status === 'active')
}

export function optionLabel(options: Array<{ value: string; label: string }>, value: string) {
  return options.find((option) => option.value === value)?.label ?? value
}

export function alertTypeLabel(value: unknown) {
  return optionLabel(alertTypeOptions, String(value))
}

export function demandSourceLabel(value: unknown) {
  if (value === 'historical_manual') return '历史+人工'
  if (value === 'customer_total_estimate_split') return '总量预估分摊'
  return '手动录入'
}

export function demandTierLabel(value: unknown) {
  if (value === 'rough_midterm' || value === 'detailed_nearterm') return '历史计划'
  if (value === 'actual_pickup') return '历史提货'
  if (value === 'customer_plan') return '客户计划'
  return String(value ?? '-')
}

export function granularityLabel(value: unknown) {
  if (value === 'quarter') return '季度'
  if (value === 'month') return '月'
  if (value === 'week') return '周'
  if (value === 'day') return '日'
  return String(value ?? '-')
}
