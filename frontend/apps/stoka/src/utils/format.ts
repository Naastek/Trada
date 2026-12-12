import { MISSING_VALUE, type DecimalInput, formatPercent, formatQuantity } from '@trada/ui/format'
import { OWNED_WAREHOUSE_TYPE, Product, WarehouseRow, ParameterRow, AppData } from '../types'
export function dateOnly(value: unknown) {
  return value === null || value === undefined || value === '' ? '' : String(value).slice(0, 10)
}

export function displayDate(value: unknown, fallback = MISSING_VALUE) {
  const normalized = dateOnly(value)
  return normalized ? normalized.replaceAll('-', '/') : fallback
}

export function displayDateRange(from: unknown, to: unknown, fallback = MISSING_VALUE) {
  const start = displayDate(from, '')
  const end = displayDate(to, '')
  return start || end ? `${start || fallback} 至 ${end || fallback}` : fallback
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

function toDecimalInput(value: unknown): DecimalInput {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'bigint') return value
  if (typeof value === 'string') return value.trim() === '' ? null : value
  return null
}

export function ton(value: unknown) {
  return formatQuantity(toDecimalInput(value), { scale: 3, trimZeros: true })
}

export function tonWithUnit(value: unknown, options?: { compact?: boolean }) {
  const formatted = ton(value)
  if (formatted === MISSING_VALUE) return MISSING_VALUE
  return options?.compact ? `${formatted}吨` : `${formatted} 吨`
}

export function kg(value: unknown) {
  return formatQuantity(toDecimalInput(value), { scale: 3, trimZeros: true })
}

export function boxRate(value: unknown) {
  return formatQuantity(toDecimalInput(value), { scale: 3, trimZeros: true })
}

export function ratio(value: unknown) {
  return formatQuantity(toDecimalInput(value), { scale: 2, trimZeros: true })
}

export function percent(value: unknown, digits = 1) {
  if (value === null || value === undefined || value === '') return MISSING_VALUE
  return formatPercent(String(value), { input: 'percent', scale: digits, trimZeros: true })
}

export function box(valueTon: unknown, product: Product | undefined) {
  if (!product) return MISSING_VALUE
  const boxWeightKg = n(product.box_weight_kg)
  return boxWeightKg > 0 ? formatQuantity(Math.round((n(valueTon) * 1000) / boxWeightKg), { scale: 0 }) : '待配置'
}

export function productPackageUnit(product: Pick<Product, 'package_unit'> | undefined) {
  return product?.package_unit?.trim() || '箱'
}

export function productSpec(product: Product | undefined) {
  if (!product) return MISSING_VALUE
  const boxWeightKg = n(product.box_weight_kg)
  const packageUnit = productPackageUnit(product)
  if (boxWeightKg <= 0) return `${product.specification}，重量换算待配置`
  return `${product.specification}，${kg(boxWeightKg)} kg/${packageUnit}，${boxRate(boxWeightKg > 0 ? 1000 / boxWeightKg : 0)} ${packageUnit}/吨`
}

export function parameterLabel(row: ParameterRow | Record<string, unknown>) {
  return String(row.label)
}

export function parameterNumber(data: AppData, key: string, fallback: number) {
  const value = data.parameters.find((row) => row.key === key)?.value_json
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function parameterInputText(data: AppData, key: string, fallback: number) {
  return numberInputText(parameterNumber(data, key, fallback))
}

export function compactDateTime(value: string | null | undefined) {
  if (!value) return MISSING_VALUE
  const text = String(value)
  const date = displayDate(text, '')
  return text.length > 10 && date ? `${date} ${text.slice(11, 16)}` : displayDate(text)
}

export const statusLabels: Record<string, string> = {
  active: '启用',
  inactive: '停用',
  normal: '正常',
  stale: '待确认',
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

export const planLifecycleOptions = [
  { value: 'not_started', label: '未开始' },
  { value: 'in_progress', label: '进行中' },
  { value: 'superseded', label: '已落实' },
  { value: 'expired', label: '已过期' },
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

export const alertRiskOptions = [
  { value: 'P0', label: 'P0' },
  { value: 'P1', label: 'P1' },
  { value: 'P2', label: 'P2' },
  { value: 'P3', label: 'P3' },
]

export const alertTypeOptions = [
  { value: 'plan_supply_shortage', label: '计划供应缺口' },
  { value: 'master_data_missing', label: '主数据缺失' },
  { value: 'master_data_invalid', label: '主数据异常' },
  { value: 'inventory_runway', label: '库存见底' },
  { value: 'overstock', label: '压仓库存' },
  { value: 'shipment_delay', label: '船期安排延误' },
  { value: 'order_coverage_shortage', label: '订单覆盖不足' },
]

export const alertStatusOptions = [
  { value: 'open', label: '未处理' },
  { value: 'completed', label: '已完成' },
  { value: 'cancelled', label: '已取消' },
]

export function findName<T extends { id: string }>(items: T[], id: string | null | undefined, pick: (item: T) => string) {
  if (!id) return MISSING_VALUE
  return items.find((item) => item.id === id) ? pick(items.find((item) => item.id === id) as T) : id
}

export function productName(data: AppData, id: string | null | undefined) {
  return findName(data.products, id, (item) => item.product_name)
}

export function customerName(data: AppData, id: string | null | undefined) {
  return findName(data.customers, id, (item) => item.customer_name)
}

export function warehouseNameFromPort(portName: string | null | undefined) {
  const port = String(portName ?? '').trim().replace(/港口$/, '')
  if (!port) return ''
  return port.endsWith('仓') ? port : `${port}仓`
}

export function formatWarehouseName(warehouse: Pick<WarehouseRow, 'warehouse_name' | 'port_name'> | undefined) {
  if (!warehouse) return MISSING_VALUE
  const port = String(warehouse.port_name ?? '').trim()
  const name = String(warehouse.warehouse_name ?? '').trim()
  return name || warehouseNameFromPort(port) || MISSING_VALUE
}

export function warehouseName(data: AppData, id: string | null | undefined) {
  if (!id) return MISSING_VALUE
  const warehouse = data.warehouses.find((item) => item.id === id)
  return warehouse ? formatWarehouseName(warehouse) : id
}

export function warehousePortName(data: AppData, id: string | null | undefined) {
  if (!id) return ''
  return String(data.warehouses.find((item) => item.id === id)?.port_name ?? '')
}

export function formatWarehouseType(type: string | null | undefined) {
  const text = String(type ?? '').trim()
  return text || OWNED_WAREHOUSE_TYPE
}

export function valueText(value: unknown) {
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value ?? '')
}

export function activeProducts(data: Pick<AppData, 'products'>) {
  return data.products.filter((product) => product.status === 'active' && product.storage_state !== 'pending')
}

export function planningProducts(data: Pick<AppData, 'products'>) {
  return activeProducts(data)
    .filter((product) => product.planning_enabled !== false)
    .sort((left, right) => {
      const orderLeft = left.planning_sort_order ?? Number.MAX_SAFE_INTEGER
      const orderRight = right.planning_sort_order ?? Number.MAX_SAFE_INTEGER
      if (orderLeft !== orderRight) return orderLeft - orderRight
      return left.product_code.localeCompare(right.product_code, 'en')
    })
}

export function activeCustomers(data: AppData) {
  return data.customers
}

export function planningCustomers(data: Pick<AppData, 'customers'>) {
  return data.customers
    .filter((customer) => customer.planning_enabled !== false)
    .sort((left, right) => {
      const orderLeft = left.planning_sort_order ?? Number.MAX_SAFE_INTEGER
      const orderRight = right.planning_sort_order ?? Number.MAX_SAFE_INTEGER
      if (orderLeft !== orderRight) return orderLeft - orderRight
      return left.customer_code.localeCompare(right.customer_code, 'en')
    })
}

export function activeWarehouses(data: AppData) {
  return data.warehouses.filter((warehouse) => warehouse.status === 'active')
}

export function includeSelectedById<T extends { id: string }>(options: T[], allRows: T[], selectedId: string | null | undefined) {
  if (!selectedId || options.some((row) => row.id === selectedId)) return options
  const selected = allRows.find((row) => row.id === selectedId)
  return selected ? [...options, selected] : options
}

export function customerProducts(data: AppData, customerId: string) {
  const productIds = new Set(
    data.bindings.filter((binding) => binding.customer_id === customerId).map((binding) => binding.product_id),
  )
  return activeProducts(data).filter((product) => productIds.has(product.id))
}

export function optionLabel(options: Array<{ value: string; label: string }>, value: string) {
  return options.find((option) => option.value === value)?.label ?? value
}

export function alertTypeLabel(value: unknown) {
  return optionLabel(alertTypeOptions, String(value))
}
