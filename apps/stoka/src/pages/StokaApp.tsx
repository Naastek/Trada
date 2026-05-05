import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Cog,
  Edit3,
  FileClock,
  Home,
  ListFilter,
  LogOut,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Ship,
  SlidersHorizontal,
  Trash2,
  Users,
  Warehouse,
  X,
} from 'lucide-react'
import {
  filterAndSortCustomerDcRouteRows,
  type CustomerDcRouteSortField,
  type CustomerDcRouteTableFilters,
  type CustomerDcRouteTableRow,
  type CustomerDcRouteTableSort,
} from '../customerDcRouteTable'
import {
  filterAndSortInventoryRows,
  type InventorySortField,
  type InventoryTableFilters,
  type InventoryTableSort,
} from '../inventoryTable'
import {
  filterAndSortShipmentRows,
  type ShipmentSortField,
  type ShipmentTableFilters,
  type ShipmentTableSort,
} from '../shipmentTable'
import { nextTableSort } from '../tableControls'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../demandBulkSelection'

const OWNED_WAREHOUSE_TYPE = '星双耀港口大仓'
const LEGACY_OWNED_WAREHOUSE_TYPE = '星双耀大仓'

type User = {
  id: string
  username: string
  displayName: string
  role: string
}

type ThemeMode = 'sage' | 'blue' | 'clay'

const themeModes: readonly ThemeMode[] = ['sage', 'blue', 'clay']
const defaultThemeMode: ThemeMode = 'sage'
const themeStoragePrefix = 'stoka-theme:'
const legacyThemeStorageKey = 'stoka:theme'

type Product = {
  id: string
  product_code: string
  product_name: string
  product_family: string
  specification: string
  box_weight_kg: string
  box_conversion_rate: string
  shelf_life_days: number | null
  min_production_qty: string | null
  status: string
}

type Customer = {
  id: string
  customer_code: string
  customer_name: string
  demand_mode: string
  default_forecast_method: string | null
}

type CustomerDc = {
  id: string
  customer_id: string
  dc_code: string
  dc_name: string
  region: string
  safety_stock_ratio: string
  demand_split_ratio: string
  status: string
}

type WarehouseRow = {
  id: string
  warehouse_code: string
  warehouse_name: string
  port_name: string
  region: string
  warehouse_type: string
  status: string
}

type Binding = {
  id: string
  product_id: string
  customer_id: string
}

type RouteRow = {
  id: string
  customer_id: string
  dc_id: string
  warehouse_id: string
  route_role: string
  priority: number
  transport_days: number
  status: string
}

type ParameterRow = {
  key: string
  value_json: unknown
  label: string
  category: string
  updated_at: string
}

type DemandRow = {
  id: string
  customer_id: string
  dc_id: string
  product_id: string
  demand_type: string
  demand_tier: string
  granularity: string
  supersedes_demand_id: string | null
  demand_date: string
  demand_start_date: string
  demand_end_date: string
  quantity_ton: string
  source: string
  status: string
  customer_name: string
  dc_name: string
  product_name: string
}

type EffectiveDemandRow = {
  customer_id: string
  dc_id: string
  product_id: string
  demand_date: string
  quantity_ton: string
  source_tier: string
  source_demand_id: string
  customer_name: string
  dc_name: string
  product_name: string
}

type InventoryRow = {
  id: string
  warehouse_id: string
  product_id: string
  on_hand_qty_ton: string
  available_qty_ton: string
  allocated_qty_ton: string
  frozen_qty_ton: string
  safety_stock_qty_ton: string
  daily_consumption_ton: string
  runway_days: string | null
  update_source: string
  update_time: string
  status: string
  warehouse_name: string
  product_name: string
}

type ShipmentRow = {
  id: string
  shipment_code: string
  vessel_code: string
  product_id: string
  quantity_ton: string
  origin: string | null
  destination_port: string
  target_warehouse_id: string
  eta: string | null
  planned_production_date: string | null
  production_finish_date: string | null
  etd: string | null
  atd: string | null
  ata: string | null
  production_days: number
  ocean_days: number
  customs_days: number
  inspection_delay_days: number
  port_to_warehouse_days: number
  expected_available_date: string
  status: string
  remark: string | null
  updated_at: string
  product_name: string
  warehouse_name: string
}

type AllocationRow = {
  id: string
  demand_id: string
  customer_id: string
  dc_id: string
  product_id: string
  source_type: string
  source_id: string
  source_warehouse_id: string
  required_date: string
  available_date: string
  allocated_qty_ton: string
  status: string
}

type ShortageRow = {
  id: string
  demand_id: string
  customer_id: string
  dc_id: string
  product_id: string
  demand_date: string
  required_qty_ton: string
  allocated_qty_ton: string
  shortage_qty_ton: string
  reason: string
  risk_level: string
  suggested_action: string
  status: string
}

type AlertRow = {
  id: string
  alert_type: string
  risk_level: string
  customer_id: string | null
  dc_id: string | null
  product_id: string | null
  affected_qty_ton: string | null
  affected_date: string | null
  reason: string
  suggested_action: string
  status: string
  created_at: string
}

type QuotaRow = {
  id: string
  calculation_run_id: string | null
  demand_id: string | null
  customer_id: string
  dc_id: string
  warehouse_id: string
  product_id: string
  period_start: string
  period_end: string
  required_qty_ton: string
  reserved_qty_ton: string
  shortage_qty_ton: string
  source: string
  status: string
  customer_name: string
  dc_name: string
  warehouse_name: string
  product_name: string
}

type ResultRow = {
  demandId: string
  customerName: string
  dcName: string
  productName: string
  demandDate: string
  requiredQtyTon: string
  allocatedQtyTon: string
  shortageQtyTon: string
  riskLevel: string
  reason: string
  suggestedAction: string
}

type BackupRow = {
  id: string
  file_name: string
  file_size_bytes: string
  backup_type: string
  status: string
  created_at: string
  completed_at: string | null
  message: string | null
}

type OperationLogRow = {
  id: string
  username: string | null
  display_name: string | null
  new_value?: unknown
  action_type: string
  object_type: string
  object_id: string
  reason: string | null
  created_at: string
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function operationActorLabel(row: OperationLogRow): string {
  const localActor = row.display_name ?? row.username
  if (localActor) return localActor

  const newValue = row.new_value
  const platformActor = isObjectRecord(newValue) ? newValue.platformActor : null
  if (!isObjectRecord(platformActor)) return '-'

  const actorDisplayName = platformActor.actorDisplayName
  if (typeof actorDisplayName === 'string' && actorDisplayName.trim()) return actorDisplayName.trim()

  const actorUsername = platformActor.actorUsername
  if (typeof actorUsername === 'string' && actorUsername.trim()) return actorUsername.trim()

  const actorAuthUserId = platformActor.actorAuthUserId
  return typeof actorAuthUserId === 'string' && actorAuthUserId.trim() ? actorAuthUserId.trim() : '-'
}

type AppData = {
  products: Product[]
  customers: Customer[]
  dcs: CustomerDc[]
  warehouses: WarehouseRow[]
  bindings: Binding[]
  routes: RouteRow[]
  parameters: ParameterRow[]
  demands: DemandRow[]
  effectiveDemands: EffectiveDemandRow[]
  inventories: InventoryRow[]
  shipments: ShipmentRow[]
  allocations: AllocationRow[]
  shortages: ShortageRow[]
  alerts: AlertRow[]
  quotas: QuotaRow[]
  results: ResultRow[]
  backups: BackupRow[]
  logs: OperationLogRow[]
}

const emptyData: AppData = {
  products: [],
  customers: [],
  dcs: [],
  warehouses: [],
  bindings: [],
  routes: [],
  parameters: [],
  demands: [],
  effectiveDemands: [],
  inventories: [],
  shipments: [],
  allocations: [],
  shortages: [],
  alerts: [],
  quotas: [],
  results: [],
  backups: [],
  logs: [],
}

type NavItem = {
  id: string
  label: string
  icon: typeof Home
  adminOnly?: boolean
  roles?: string[]
}

type NavGroup = {
  label: string
  items: NavItem[]
}

const navGroups: NavGroup[] = [
  {
    label: '看板',
    items: [
      { id: 'dashboard', label: '总览看板', icon: Home },
    ],
  },
  {
    label: '数据录入',
    items: [
      { id: 'demands', label: '客户需求', icon: ClipboardList },
      { id: 'inventory', label: '当前库存', icon: Warehouse },
      { id: 'inventoryTimeline', label: '库存水位', icon: FileClock },
      { id: 'shipments', label: '未来供应', icon: Ship },
      { id: 'quotas', label: '仓库额度', icon: ListFilter },
    ],
  },
  {
    label: '结果工作区',
    items: [
      { id: 'result', label: '结果工作区', icon: Search },
    ],
  },
  {
    label: '基础配置',
    items: [
      { id: 'customers', label: '客户中心', icon: Users },
      { id: 'master', label: '产品与仓库', icon: Package },
      { id: 'parameters', label: '参数管理', icon: SlidersHorizontal },
    ],
  },
  {
    label: '系统管理',
    items: [
      { id: 'settings', label: '系统设置', icon: Cog },
      { id: 'logs', label: '操作日志', icon: FileClock, roles: ['admin', 'planner'] },
    ],
  },
]

const defaultActiveView = 'dashboard'
const APP_SWITCH_OPTIONS = [
  { href: '/stoka/', label: 'Stoka', description: '计划', current: true },
  { href: '/formdesk/', label: 'FormDesk', description: '制单' },
  { href: '/passauth/', label: 'PassAuth', description: '账号' },
]
const activeViewStoragePrefix = 'stoka:active-view:'
const resultTabStoragePrefix = 'stoka:result-tab:'
type ResultWorkspaceTab = 'shortages' | 'allocations' | 'alerts'
const resultWorkspaceTabs: readonly ResultWorkspaceTab[] = ['shortages', 'allocations', 'alerts']

const legacyResultViewTabs: Record<string, ResultWorkspaceTab> = {
  allocations: 'allocations',
  shortages: 'shortages',
  alerts: 'alerts',
}

function resultTabFromView(viewId: string): ResultWorkspaceTab | null {
  return legacyResultViewTabs[viewId] ?? null
}

function normalizeActiveView(viewId: string) {
  return resultTabFromView(viewId) ? 'result' : viewId
}

function activeViewStorageKey(user: User) {
  return `${activeViewStoragePrefix}${user.id || user.username}`
}

function resultTabStorageKey(user: User) {
  return `${resultTabStoragePrefix}${user.id || user.username}`
}

function isResultWorkspaceTab(value: string | null): value is ResultWorkspaceTab {
  return resultWorkspaceTabs.includes(value as ResultWorkspaceTab)
}

function canAccessNavItem(item: NavItem, role: string) {
  if (item.adminOnly && role !== 'admin') {
    return false
  }

  return item.roles ? item.roles.includes(role) : true
}

function canAccessView(viewId: string, role: string) {
  return navGroups.some((group) => group.items.some((item) => item.id === viewId && canAccessNavItem(item, role)))
}

function readStoredActiveView(user: User) {
  try {
    const storedView = localStorage.getItem(activeViewStorageKey(user))
    const normalizedView = storedView ? normalizeActiveView(storedView) : ''
    return normalizedView && canAccessView(normalizedView, user.role) ? normalizedView : defaultActiveView
  } catch {
    return defaultActiveView
  }
}

function readStoredResultTab(user: User): ResultWorkspaceTab {
  try {
    const storedView = localStorage.getItem(activeViewStorageKey(user))
    const legacyTab = storedView ? resultTabFromView(storedView) : null
    if (legacyTab) return legacyTab

    const storedTab = localStorage.getItem(resultTabStorageKey(user))
    return isResultWorkspaceTab(storedTab) ? storedTab : 'shortages'
  } catch {
    return 'shortages'
  }
}

function writeStoredResultTab(user: User, tab: ResultWorkspaceTab) {
  try {
    localStorage.setItem(resultTabStorageKey(user), tab)
  } catch {
    // Ignore storage failures so tab changes still work in the current page.
  }
}

function writeStoredActiveView(user: User, viewId: string) {
  try {
    localStorage.setItem(activeViewStorageKey(user), viewId)
  } catch {
    // Ignore storage failures so navigation still works in restricted browser modes.
  }
}

function themeStorageKey(user: User) {
  return `${themeStoragePrefix}${user.id || user.username}`
}

function isThemeMode(value: string | null): value is ThemeMode {
  return themeModes.includes(value as ThemeMode)
}

function readStoredTheme(user: User): ThemeMode {
  try {
    const storedTheme = localStorage.getItem(themeStorageKey(user))
    if (isThemeMode(storedTheme)) {
      return storedTheme
    }

    const legacyTheme = localStorage.getItem(legacyThemeStorageKey)
    if (isThemeMode(legacyTheme)) {
      return legacyTheme
    }

    if (legacyTheme === 'light') {
      return 'sage'
    }
    if (legacyTheme === 'dark') {
      return 'blue'
    }
  } catch {
    return defaultThemeMode
  }

  return defaultThemeMode
}

function writeStoredTheme(user: User, theme: ThemeMode) {
  try {
    localStorage.setItem(themeStorageKey(user), theme)
  } catch {
    // Ignore storage failures so theme changes still apply for the current page.
  }
}

const apiBasePath = (import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || '/api')
function apiUrl(url: string): string {
  return url.startsWith('/api') ? `${apiBasePath}${url.slice('/api'.length)}` : url
}

interface RequestError extends Error {
  status?: number
}

function createRequestError(message: string, status: number): RequestError {
  return Object.assign(new Error(message), { status })
}

function requestErrorStatus(error: unknown): number | null {
  return typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status
    : null
}

function requestErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const isForm = init?.body instanceof FormData
  const response = await fetch(apiUrl(url), {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw createRequestError(body?.message ?? '请求失败', response.status)
  }
  return (await response.json()) as T
}

async function revokePassAuthSession(): Promise<void> {
  await fetch('/passauth/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
  }).catch(() => undefined)
}

async function rows<T>(url: string): Promise<T[]> {
  return requestJson<{ rows: T[] }>(url).then((data) => data.rows)
}

async function optionalRows<T>(url: string): Promise<T[]> {
  return rows<T>(url).catch((error) => {
    const status = requestErrorStatus(error)
    if (status === 401 || status === 403) {
      throw error
    }

    return []
  })
}

function postJson<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  return requestJson<T>(url, { method: 'POST', body: JSON.stringify(payload) })
}

function patchJson<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  return requestJson<T>(url, { method: 'PATCH', body: JSON.stringify(payload) })
}

function deleteJson<T>(url: string): Promise<T> {
  return requestJson<T>(url, { method: 'DELETE' })
}

function dateOnly(value: string | null | undefined) {
  return value ? String(value).slice(0, 10) : ''
}

function todayLocalDate() {
  const date = new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function n(value: unknown) {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function numberInputText(value: unknown) {
  if (value === null || value === undefined || value === '') return ''
  const parsed = Number(value)
  return Number.isFinite(parsed) ? String(parsed) : String(value)
}

function ton(value: unknown) {
  return Math.round(n(value)).toLocaleString('zh-CN')
}

function kg(value: unknown) {
  return n(value).toLocaleString('zh-CN', { maximumFractionDigits: 3 })
}

function boxRate(value: unknown) {
  return n(value).toLocaleString('zh-CN', { maximumFractionDigits: 3 })
}

function ratio(value: unknown) {
  return n(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

function box(valueTon: unknown, product: Product | undefined) {
  if (!product) return '-'
  return Math.round(n(valueTon) * n(product.box_conversion_rate)).toLocaleString('zh-CN')
}

function productSpec(product: Product | undefined) {
  if (!product) return '-'
  return `${product.specification}，${kg(product.box_weight_kg)} kg/箱，${boxRate(product.box_conversion_rate)} 箱/吨`
}

function parameterLabel(row: ParameterRow | Record<string, unknown>) {
  return String(row.key) === 'production_days' ? '上游准备周期' : String(row.label)
}

function parameterNumber(data: AppData, key: string, fallback: number) {
  const value = data.parameters.find((row) => row.key === key)?.value_json
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function parameterInputText(data: AppData, key: string, fallback: number) {
  return numberInputText(parameterNumber(data, key, fallback))
}

function demandRangeText(row: DemandRow | Record<string, unknown>) {
  const start = dateOnly(String(row.demand_start_date ?? row.demand_date ?? ''))
  const end = dateOnly(String(row.demand_end_date ?? row.demand_date ?? ''))
  if (!start && !end) return '-'
  return start === end || !end ? start : `${start} 至 ${end}`
}

function compactDateTime(value: string | null | undefined) {
  if (!value) return '-'
  const text = String(value)
  return text.length > 10 ? text.slice(5, 16).replace('T', ' ') : dateOnly(text)
}

const statusLabels: Record<string, string> = {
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
  manual: '手动',
  default: '默认',
  estimated: '预估',
  precise: '精确',
}

const activeStatusOptions = [
  { value: 'active', label: '启用' },
  { value: 'inactive', label: '停用' },
]

const productSupplyStatusOptions = [
  { value: 'active', label: '供应中' },
  { value: 'inactive', label: '停止供应' },
]

const inventoryStatusOptions = [
  { value: 'normal', label: '正常' },
  { value: 'stale', label: '待确认' },
  { value: 'exception', label: '异常' },
]

const shipmentStatusOptions = [
  { value: 'planned', label: '计划' },
  { value: 'in_transit', label: '在途' },
  { value: 'customs', label: '清关' },
  { value: 'inspection', label: '查验' },
  { value: 'stored', label: '入库' },
  { value: 'exception', label: '异常' },
  { value: 'cancelled', label: '已取消' },
]

const alertRiskOptions = [
  { value: 'P0', label: 'P0' },
  { value: 'P1', label: 'P1' },
  { value: 'P2', label: 'P2' },
  { value: 'P3', label: 'P3' },
]

const alertTypeOptions = [
  { value: 'current_shortage', label: '当前缺口' },
  { value: 'future_shortage', label: '未来缺口' },
  { value: 'master_data_missing', label: '主数据缺失' },
  { value: 'master_data_invalid', label: '主数据异常' },
  { value: 'inventory_runway', label: '库存见底' },
  { value: 'overstock', label: '压仓库存' },
  { value: 'shipment_delay', label: '船期延误' },
]

const alertStatusOptions = [
  { value: 'open', label: '未处理' },
  { value: 'completed', label: '已完成' },
  { value: 'cancelled', label: '已取消' },
]

function findName<T extends { id: string }>(items: T[], id: string | null | undefined, pick: (item: T) => string) {
  if (!id) return '-'
  return items.find((item) => item.id === id) ? pick(items.find((item) => item.id === id) as T) : id
}

function productName(data: AppData, id: string | null | undefined) {
  return findName(data.products, id, (item) => item.product_name)
}

function customerName(data: AppData, id: string | null | undefined) {
  return findName(data.customers, id, (item) => item.customer_name)
}

function cleanDcDisplay(name: string | null | undefined, customer?: string | null) {
  const original = String(name ?? '').trim()
  if (!original) return '-'
  let text = original
  if (customer && text.startsWith(customer)) {
    text = text.slice(customer.length).trim()
  }
  text = text.replace(/\s*DC$/i, '').trim()
  return text || original
}

function dcName(data: AppData, id: string | null | undefined) {
  if (!id) return '-'
  const dc = data.dcs.find((item) => item.id === id)
  if (!dc) return id
  return cleanDcDisplay(dc.dc_name, customerName(data, dc.customer_id))
}

function warehouseNameFromPort(portName: string | null | undefined) {
  const port = String(portName ?? '').trim().replace(/港口$/, '')
  if (!port) return ''
  return port.endsWith('仓') ? port : `${port}仓`
}

function formatWarehouseName(warehouse: Pick<WarehouseRow, 'warehouse_name' | 'port_name'> | undefined) {
  if (!warehouse) return '-'
  const port = String(warehouse.port_name ?? '').trim()
  const name = String(warehouse.warehouse_name ?? '').trim()
  if (name && name !== OWNED_WAREHOUSE_TYPE && name !== LEGACY_OWNED_WAREHOUSE_TYPE) return name
  return warehouseNameFromPort(port) || name || port || '-'
}

function warehouseName(data: AppData, id: string | null | undefined) {
  if (!id) return '-'
  const warehouse = data.warehouses.find((item) => item.id === id)
  return warehouse ? formatWarehouseName(warehouse) : id
}

function warehousePortName(data: AppData, id: string | null | undefined) {
  if (!id) return ''
  return String(data.warehouses.find((item) => item.id === id)?.port_name ?? '')
}

function formatWarehouseType(type: string | null | undefined) {
  const text = String(type ?? '').trim()
  return text === LEGACY_OWNED_WAREHOUSE_TYPE || !text ? OWNED_WAREHOUSE_TYPE : text
}

function valueText(value: unknown) {
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value ?? '')
}

function activeProducts(data: AppData) {
  return data.products.filter((product) => product.status === 'active')
}

function activeCustomers(data: AppData) {
  return data.customers
}

function activeWarehouses(data: AppData) {
  return data.warehouses.filter((warehouse) => warehouse.status === 'active')
}

function includeSelectedById<T extends { id: string }>(options: T[], allRows: T[], selectedId: string | null | undefined) {
  if (!selectedId || options.some((row) => row.id === selectedId)) return options
  const selected = allRows.find((row) => row.id === selectedId)
  return selected ? [...options, selected] : options
}

function customerDcs(data: AppData, customerId: string) {
  return data.dcs.filter((dc) => dc.customer_id === customerId && dc.status === 'active')
}

function allCustomerDcs(data: AppData, customerId: string) {
  return data.dcs.filter((dc) => dc.customer_id === customerId)
}

function customerProducts(data: AppData, customerId: string) {
  const productIds = new Set(
    data.bindings.filter((binding) => binding.customer_id === customerId).map((binding) => binding.product_id),
  )
  return data.products.filter((product) => productIds.has(product.id) && product.status === 'active')
}

function PassAuthRedirectPage() {
  const loginUrl = '/login?next=/stoka/'

  useEffect(() => {
    window.location.replace(loginUrl)
  }, [loginUrl])

  return (
    <main className="login-shell">
      <section className="login-panel" aria-labelledby="passauth-login-title">
        <p className="eyebrow">STOKA</p>
        <h1 id="passauth-login-title">PassAuth 登录</h1>
        <p className="summary-copy">正在打开统一账号入口。</p>
        <a className="primary-button" href={loginUrl}>
          使用 PassAuth 登录
        </a>
        <div className="login-system-switcher" aria-label="选择登录系统">
          <a className="login-system-option" href="/login?next=/formdesk/">
            FormDesk
          </a>
          <a className="login-system-option login-system-option--active" href="/login?next=/stoka/">
            Stoka
          </a>
        </div>
      </section>
    </main>
  )
}

function AccessDeniedPage({ message }: { message: string }) {
  return (
    <main className="login-shell">
      <section className="login-panel" aria-labelledby="access-denied-title">
        <p className="eyebrow">STOKA</p>
        <h1 id="access-denied-title">Stoka access denied</h1>
        <p className="inline-error">{message}</p>
        <a className="secondary-button" href="/passauth/">
          打开 PassAuth
        </a>
      </section>
    </main>
  )
}

function Page({
  eyebrow,
  title,
  action,
  children,
}: {
  eyebrow: string
  title: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="workspace">
      <header className="workspace-header">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}

function Panel({
  title,
  hint,
  actions,
  children,
}: {
  title: string
  hint?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>{title}</h2>
        <div className="panel-tools">
          {hint ? <span className="muted">{hint}</span> : null}
          {actions}
        </div>
      </div>
      {children}
    </section>
  )
}

function CollapsiblePanel({
  title,
  hint,
  children,
  defaultOpen = false,
  actions,
}: {
  title: string
  hint?: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
  actions?: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="panel collapsible-panel">
      <div className="panel-heading">
        <button className="collapse-title" type="button" onClick={() => setOpen((value) => !value)}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <span>{title}</span>
        </button>
        <div className="panel-tools">
          {hint ? <span className="muted">{hint}</span> : null}
          {actions}
        </div>
      </div>
      {open ? children : null}
    </section>
  )
}

function Modal({
  title,
  open,
  onClose,
  children,
}: {
  title: string
  open: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  if (!open) return null
  return (
    <div className="modal-backdrop" role="presentation">
      <section className="modal-panel" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-heading">
          <h2>{title}</h2>
          <button className="icon-button icon-button--light" type="button" onClick={onClose} title="关闭">×</button>
        </div>
        {children}
      </section>
    </div>
  )
}

function DataTable({
  columns,
  rows,
  empty = '暂无数据',
  compact = true,
  controlMode,
  sort,
  onSort,
  controlSummary,
}: {
  columns: Array<{
    key: string
    title: string
    render: (row: Record<string, unknown>) => React.ReactNode
    sortField?: string
    filterControl?: React.ReactNode
    filterActive?: boolean
  }>
  rows: Record<string, unknown>[]
  empty?: string
  compact?: boolean
  controlMode?: boolean
  sort?: { field: string; direction: 'asc' | 'desc' }
  onSort?: (field: string) => void
  controlSummary?: React.ReactNode
}) {
  const [openFilterKey, setOpenFilterKey] = useState<string | null>(null)
  const tableControlsEnabled = controlMode ?? columns.some((column) => column.sortField || column.filterControl)
  const activeFilterColumn = tableControlsEnabled ? columns.find((column) => column.key === openFilterKey && column.filterControl) : undefined

  return (
    <div className="table-shell">
      {tableControlsEnabled ? (
        <div className="table-control-bar">
          <div className="table-control-copy">
            <span>点列名排序，点漏斗筛选</span>
            {controlSummary}
          </div>
          {activeFilterColumn ? (
            <label className="table-control-field">
              <span>{activeFilterColumn.title}</span>
              {activeFilterColumn.filterControl}
            </label>
          ) : null}
        </div>
      ) : null}
      <div className="table-wrap">
        <table className={compact ? 'data-table data-table--compact' : 'data-table'}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.key} className={tableControlsEnabled ? 'table-control-head' : undefined}>
                  {tableControlsEnabled ? (
                    <div className="table-header-control">
                      {column.sortField ? (
                        <button className="table-header-title table-header-title--button" type="button" onClick={() => onSort?.(column.sortField as string)}>
                          <span>{column.title}</span>
                          {sort?.field === column.sortField ? <span className="sort-indicator">{sort.direction === 'asc' ? '↑' : '↓'}</span> : null}
                        </button>
                      ) : (
                        <span className="table-header-title">{column.title}</span>
                      )}
                      {column.filterControl ? (
                        <span className="table-filter-anchor">
                          <button
                            className={column.filterActive ? 'table-filter-button table-filter-button--active' : 'table-filter-button'}
                            type="button"
                            title={`${column.title}筛选`}
                            aria-label={`${column.title}筛选`}
                            aria-pressed={openFilterKey === column.key}
                            onClick={() => setOpenFilterKey((value) => (value === column.key ? null : column.key))}
                          >
                            <ListFilter size={13} />
                          </button>
                        </span>
                      ) : (
                        <span className="table-filter-placeholder" aria-hidden="true" />
                      )}
                    </div>
                  ) : (
                    column.title
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="empty-cell">{empty}</td>
              </tr>
            ) : (
              rows.map((row, index) => (
                <tr key={String(row.id || row.key || index)}>
                  {columns.map((column) => (
                    <td key={column.key}>{column.render(row)}</td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function TableFilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel = '全部',
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  allLabel?: string
}) {
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{allLabel}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  )
}

type TableFilterChip = {
  key: string
  label: string
  onClear: () => void
}

function TableControlSummary({
  sortLabel,
  filters,
}: {
  sortLabel: string
  filters: TableFilterChip[]
}) {
  return (
    <div className="table-control-summary">
      <span className="table-state-chip table-state-chip--sort">排序：{sortLabel}</span>
      <span className="table-state-label">筛选：</span>
      {filters.length > 0 ? (
        filters.map((filter) => (
          <button className="table-state-chip table-state-chip--filter" key={filter.key} type="button" onClick={filter.onClear} title={`移除${filter.label}`}>
            {filter.label}
            <span aria-hidden="true">×</span>
          </button>
        ))
      ) : (
        <span className="table-state-chip table-state-chip--empty">无</span>
      )}
    </div>
  )
}

function optionLabel(options: Array<{ value: string; label: string }>, value: string) {
  return options.find((option) => option.value === value)?.label ?? value
}

function alertTypeLabel(value: unknown) {
  return optionLabel(alertTypeOptions, String(value))
}

function Badge({ value }: { value: string | null | undefined }) {
  const text = value ?? '-'
  return <span className={`badge badge--${text.toLowerCase()}`}>{statusLabels[text] ?? text}</span>
}

function SupplyBadge({ value }: { value: string | null | undefined }) {
  const text = value ?? '-'
  return <span className={`badge badge--${text.toLowerCase()}`}>{optionLabel(productSupplyStatusOptions, text)}</span>
}

function demandSourceLabel(value: unknown) {
  if (value === 'historical_manual') return '历史+人工'
  if (value === 'customer_total_estimate_split') return '总量预估分摊'
  return '手动录入'
}

function demandTierLabel(value: unknown) {
  if (value === 'rough_midterm') return '粗略中期'
  if (value === 'detailed_nearterm') return '详细近期'
  if (value === 'actual_pickup') return '实际提货'
  return String(value ?? '-')
}

function granularityLabel(value: unknown) {
  if (value === 'quarter') return '季度'
  if (value === 'month') return '月'
  if (value === 'week') return '周'
  if (value === 'day') return '日'
  return String(value ?? '-')
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  required = false,
  placeholder,
  disabled = false,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  required?: boolean
  placeholder?: string
  disabled?: boolean
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        required={required}
        type={type}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}

function SelectField({
  label,
  value,
  onChange,
  options,
  required = false,
  disabled = false,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  required?: boolean
  disabled?: boolean
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select required={required} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        <option value="">请选择</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  )
}

function Message({ value }: { value: string }) {
  if (!value) return null
  return <p className={value.includes('失败') || value.includes('错误') ? 'inline-error' : 'inline-success'}>{value}</p>
}

function StatGrid({ stats }: { stats: Array<{ label: string; value: React.ReactNode; tone?: string }> }) {
  return (
    <div className="stat-grid">
      {stats.map((stat) => (
        <div className={`stat-card ${stat.tone ? `stat-card--${stat.tone}` : ''}`} key={stat.label}>
          <span>{stat.label}</span>
          <strong>{stat.value}</strong>
        </div>
      ))}
    </div>
  )
}

function DashboardPage({ data, onRecalculate, busy }: { data: AppData; onRecalculate: () => Promise<void>; busy: boolean }) {
  const totalDemand = data.demands.reduce((sum, row) => sum + n(row.quantity_ton), 0)
  const available = data.inventories.reduce((sum, row) => sum + n(row.available_qty_ton), 0)
  const futureSupply = data.shipments.reduce((sum, row) => sum + n(row.quantity_ton), 0)
  const shortage = data.shortages.reduce((sum, row) => sum + n(row.shortage_qty_ton), 0)
  const highestRisk = data.alerts.find((alert) => ['P0', 'P1'].includes(alert.risk_level)) ?? data.alerts[0]
  const criticalRunwayDays = parameterNumber(data, 'alert_runway_critical_days', 7)
  const overstockDays = parameterNumber(data, 'overstock_dos_threshold_days', 60)
  const criticalRunwayCount = data.inventories.filter((row) => row.runway_days !== null && n(row.runway_days) < criticalRunwayDays).length
  const overstockCount = data.inventories.filter((row) => row.runway_days !== null && n(row.runway_days) > overstockDays).length
  const recentActualKeys = new Set(
    data.demands
      .filter((row) => row.demand_tier === 'actual_pickup')
      .map((row) => `${row.customer_id}:${row.dc_id}:${row.product_id}:${dateOnly(row.demand_date)}`),
  )
  const missingActualCount = data.demands.filter((row) =>
    row.demand_tier === 'detailed_nearterm' &&
    !recentActualKeys.has(`${row.customer_id}:${row.dc_id}:${row.product_id}:${dateOnly(row.demand_date)}`),
  ).length
  return (
    <Page
      eyebrow="OVERVIEW"
      title="首页总览看板"
      action={<button className="primary-button" onClick={() => void onRecalculate()} disabled={busy}>{busy ? '计算中' : '重新计算'}</button>}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '总需求吨数', value: ton(totalDemand) },
            { label: '当前未分配库存', value: ton(available) },
            { label: '未来在途供应', value: ton(futureSupply) },
            { label: '当前缺口', value: ton(shortage), tone: shortage > 0 ? 'danger' : 'ok' },
            { label: '预警数量', value: data.alerts.length },
            { label: '最高风险', value: highestRisk ? `${highestRisk.risk_level} ${highestRisk.reason}` : '暂无' },
            { label: `runway < ${criticalRunwayDays} 天`, value: criticalRunwayCount, tone: criticalRunwayCount > 0 ? 'danger' : 'ok' },
            { label: '压仓 SKU 数', value: overstockCount, tone: overstockCount > 0 ? 'danger' : 'ok' },
            { label: '未确认实际提货', value: missingActualCount },
          ]}
        />
        <Panel title="客户 / DC 风险">
          <DataTable
            rows={data.results as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'customerName', title: '客户', render: (row) => String(row.customerName) },
              { key: 'dcName', title: 'DC', render: (row) => cleanDcDisplay(String(row.dcName), String(row.customerName)) },
              { key: 'productName', title: '产品', render: (row) => String(row.productName) },
              { key: 'demandDate', title: '日期', render: (row) => dateOnly(String(row.demandDate)) },
              { key: 'requiredQtyTon', title: '需求', render: (row) => ton(row.requiredQtyTon) },
              { key: 'allocatedQtyTon', title: '已分配', render: (row) => ton(row.allocatedQtyTon) },
              { key: 'shortageQtyTon', title: '缺口', render: (row) => ton(row.shortageQtyTon) },
              { key: 'riskLevel', title: '等级', render: (row) => <Badge value={String(row.riskLevel)} /> },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}

function ResultPage({
  data,
  onRecalculate,
  busy,
  activeTab,
  onTabChange,
}: {
  data: AppData
  onRecalculate: (filters?: ResultFilters) => Promise<void>
  busy: boolean
  activeTab: ResultWorkspaceTab
  onTabChange: (tab: ResultWorkspaceTab) => void
}) {
  const [filters, setFilters] = useState<ResultFilters>({})
  const customerOptions = activeCustomers(data)
  const filteredDcs = filters.customerId ? customerDcs(data, filters.customerId) : data.dcs.filter((row) => row.status === 'active')
  const filteredProducts = filters.customerId ? customerProducts(data, filters.customerId) : activeProducts(data)
  const totalShortage = data.results.reduce((sum, row) => sum + n(row.shortageQtyTon), 0)
  const totalAllocated = data.allocations.reduce((sum, row) => sum + n(row.allocated_qty_ton), 0)
  const openAlerts = data.alerts.filter((alert) => alert.status === 'open')
  const urgentAlerts = data.alerts.filter((alert) => ['P0', 'P1'].includes(alert.risk_level))
  const tabs: Array<{ id: ResultWorkspaceTab; label: string }> = [
    { id: 'shortages', label: '缺口与建议' },
    { id: 'allocations', label: '分配明细' },
    { id: 'alerts', label: '预警中心' },
  ]

  return (
    <Page
      eyebrow="RESULT"
      title="结果工作区"
      action={<button className="primary-button" onClick={() => void onRecalculate(filters)} disabled={busy}>{busy ? '计算中' : '重新计算'}</button>}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '缺口条目', value: data.results.length, tone: data.results.length > 0 ? 'danger' : 'ok' },
            { label: '总缺口', value: ton(totalShortage), tone: totalShortage > 0 ? 'danger' : 'ok' },
            { label: '已分配吨数', value: ton(totalAllocated) },
            { label: '分配明细', value: data.allocations.length },
            { label: '未处理预警', value: openAlerts.length, tone: openAlerts.length > 0 ? 'danger' : 'ok' },
            { label: '高优先级', value: urgentAlerts.length, tone: urgentAlerts.length > 0 ? 'danger' : 'ok' },
          ]}
        />
        <Panel title="筛选条件">
          <div className="form-grid form-grid--filters">
            <Field label="需求日期" type="date" value={filters.date ?? ''} onChange={(date) => setFilters((prev) => ({ ...prev, date }))} />
            <SelectField
              label="客户"
              value={filters.customerId ?? ''}
              onChange={(customerId) => setFilters((prev) => ({ ...prev, customerId, dcId: '', productId: '' }))}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="DC"
              value={filters.dcId ?? ''}
              onChange={(dcId) => setFilters((prev) => ({ ...prev, dcId }))}
              options={filteredDcs.map((row) => ({ value: row.id, label: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)) }))}
            />
            <SelectField
              label="产品"
              value={filters.productId ?? ''}
              onChange={(productId) => setFilters((prev) => ({ ...prev, productId }))}
              options={filteredProducts.map((row) => ({ value: row.id, label: row.product_name }))}
            />
          </div>
        </Panel>
        <div className="result-tabs" role="tablist" aria-label="结果工作区视图">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              id={`result-tab-${tab.id}`}
              role="tab"
              type="button"
              aria-selected={activeTab === tab.id}
              aria-controls={`result-panel-${tab.id}`}
              className={activeTab === tab.id ? 'result-tab result-tab--active' : 'result-tab'}
              onClick={() => onTabChange(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {activeTab === 'shortages' ? (
          <div id="result-panel-shortages" role="tabpanel" aria-labelledby="result-tab-shortages">
            <Panel title="缺口与建议">
              <DataTable
                rows={data.results as unknown as Record<string, unknown>[]}
                columns={[
                  { key: 'customerName', title: '客户', render: (row) => String(row.customerName) },
                  { key: 'dcName', title: 'DC', render: (row) => cleanDcDisplay(String(row.dcName), String(row.customerName)) },
                  { key: 'productName', title: '产品', render: (row) => String(row.productName) },
                  { key: 'demandDate', title: '日期', render: (row) => dateOnly(String(row.demandDate)) },
                  { key: 'requiredQtyTon', title: '需求', render: (row) => ton(row.requiredQtyTon) },
                  { key: 'allocatedQtyTon', title: '已分配', render: (row) => ton(row.allocatedQtyTon) },
                  { key: 'shortageQtyTon', title: '缺口', render: (row) => ton(row.shortageQtyTon) },
                  { key: 'riskLevel', title: '等级', render: (row) => <Badge value={String(row.riskLevel)} /> },
                  { key: 'reason', title: '原因', render: (row) => String(row.reason) },
                  { key: 'suggestedAction', title: '建议动作', render: (row) => String(row.suggestedAction) },
                ]}
              />
            </Panel>
          </div>
        ) : null}
        {activeTab === 'allocations' ? (
          <div id="result-panel-allocations" role="tabpanel" aria-labelledby="result-tab-allocations">
            <AllocationPanel data={data} />
          </div>
        ) : null}
        {activeTab === 'alerts' ? (
          <div id="result-panel-alerts" role="tabpanel" aria-labelledby="result-tab-alerts">
            <AlertWorkspaceContent data={data} />
          </div>
        ) : null}
      </div>
    </Page>
  )
}

type ResultFilters = {
  date?: string
  customerId?: string
  dcId?: string
  productId?: string
}

function DemandPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const customerOptions = activeCustomers(data)
  const defaultCustomerId = customerOptions[0]?.id ?? ''
  const defaultHistoricalCustomerId = customerOptions.find((row) => row.demand_mode === 'historical_manual')?.id ?? defaultCustomerId
  const blankForm = {
    id: '',
    customerId: defaultCustomerId,
    dcId: '',
    productId: '',
    demandTier: 'rough_midterm',
    granularity: 'month',
    demandStartDate: todayLocalDate(),
    demandEndDate: todayLocalDate(),
    quantityTon: '',
  }
  const blankHistoricalForm = {
    customerId: defaultHistoricalCustomerId,
    dcId: '',
    productId: '',
    demandStartDate: todayLocalDate(),
    demandEndDate: todayLocalDate(),
    lastYearQtyTon: '',
    twoYearsAgoQtyTon: '',
    manualAdjustmentRate: '0',
  }
  const [form, setForm] = useState(blankForm)
  const [historicalForm, setHistoricalForm] = useState(blankHistoricalForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [activeDemandTab, setActiveDemandTab] = useState<'rough_midterm' | 'detailed_nearterm' | 'actual_pickup' | 'effective'>('rough_midterm')
  const [showModal, setShowModal] = useState(false)
  const [showHistoricalModal, setShowHistoricalModal] = useState(false)
  const [message, setMessage] = useState('')
  const [selectedDemandIds, setSelectedDemandIds] = useState<string[]>([])
  const demandCustomerOptions = includeSelectedById(customerOptions, data.customers, form.customerId)
  const dcOptions = includeSelectedById(customerDcs(data, form.customerId), allCustomerDcs(data, form.customerId), form.dcId)
  const productOptions = includeSelectedById(customerProducts(data, form.customerId), data.products, form.productId)
  const isCustomerTotalEstimate = !editingId && form.demandTier === 'rough_midterm'
  const historicalDcOptions = customerDcs(data, historicalForm.customerId)
  const historicalProductOptions = customerProducts(data, historicalForm.customerId)
  const historicalBase = (n(historicalForm.lastYearQtyTon) + n(historicalForm.twoYearsAgoQtyTon)) / 2
  const historicalFinal = historicalBase * (1 + n(historicalForm.manualAdjustmentRate) / 100)
  const rowsByDate = useMemo(
    () => [...data.demands].sort((a, b) => `${a.demand_start_date ?? a.demand_date}${a.customer_name}${a.dc_name}`.localeCompare(`${b.demand_start_date ?? b.demand_date}${b.customer_name}${b.dc_name}`)),
    [data.demands],
  )
  const visibleDemandRows = useMemo(
    () => activeDemandTab === 'effective' ? [] : rowsByDate.filter((row) => row.demand_tier === activeDemandTab),
    [activeDemandTab, rowsByDate],
  )
  const visibleDemandIds = useMemo(() => visibleDemandRows.map((row) => row.id), [visibleDemandRows])
  const selectedDemandCount = selectedDemandIds.length
  const allVisibleDemandsSelected = visibleDemandIds.length > 0 && visibleDemandIds.every((id) => selectedDemandIds.includes(id))

  useEffect(() => {
    if (!form.customerId && customerOptions[0]) {
      setForm((prev) => ({ ...prev, customerId: customerOptions[0].id }))
    }
  }, [customerOptions, form.customerId])

  useEffect(() => {
    if (!historicalForm.customerId && defaultHistoricalCustomerId) {
      setHistoricalForm((prev) => ({ ...prev, customerId: defaultHistoricalCustomerId }))
    }
  }, [defaultHistoricalCustomerId, historicalForm.customerId])

  useEffect(() => {
    const availableIds = data.demands.map((row) => row.id)
    setSelectedDemandIds((prev) => {
      const next = pruneSelection(prev, availableIds)
      return next.length === prev.length ? prev : next
    })
  }, [data.demands])

  function openCreate() {
    setEditingId(null)
    const demandTier = activeDemandTab === 'effective' ? 'rough_midterm' : activeDemandTab
    setForm({
      ...blankForm,
      customerId: defaultCustomerId,
      demandTier,
      granularity: demandTier === 'rough_midterm' ? 'month' : demandTier === 'detailed_nearterm' ? 'week' : 'day',
      demandStartDate: todayLocalDate(),
      demandEndDate: todayLocalDate(),
    })
    setShowModal(true)
  }

  function openHistoricalCreate() {
    setHistoricalForm({
      ...blankHistoricalForm,
      customerId: defaultHistoricalCustomerId,
      demandStartDate: todayLocalDate(),
      demandEndDate: todayLocalDate(),
    })
    setShowHistoricalModal(true)
  }

  function openEdit(row: DemandRow) {
    setEditingId(row.id)
    setForm({
      id: row.id,
      customerId: row.customer_id,
      dcId: row.dc_id,
      productId: row.product_id,
      demandTier: row.demand_tier ?? (row.demand_type === 'estimated' ? 'rough_midterm' : 'detailed_nearterm'),
      granularity: row.granularity ?? 'day',
      demandStartDate: dateOnly(row.demand_start_date ?? row.demand_date),
      demandEndDate: dateOnly(row.demand_end_date ?? row.demand_date),
      quantityTon: numberInputText(row.quantity_ton),
    })
    setShowModal(true)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      const payload = {
        customerId: form.customerId,
        dcId: isCustomerTotalEstimate ? undefined : form.dcId,
        productId: form.productId,
        demandTier: form.demandTier,
        granularity: form.granularity,
        demandStartDate: form.demandStartDate,
        demandEndDate: form.demandEndDate,
        quantityTon: form.quantityTon,
      }
      if (editingId) {
        await patchJson(`/api/demands/${editingId}`, payload)
      } else {
        await postJson('/api/demands', payload)
      }
      await reload()
      setShowModal(false)
      setMessage(editingId ? '需求已更新' : isCustomerTotalEstimate ? '预估需求已分摊到 DC' : '需求已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function submitHistorical(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      await postJson('/api/historical-forecasts', historicalForm)
      await reload()
      setShowHistoricalModal(false)
      setMessage('历史预测需求已生成')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteDemand(row: DemandRow) {
    setMessage('')
    if (!window.confirm(`确认删除 ${row.customer_name} ${demandRangeText(row)} 的需求？`)) return
    try {
      await deleteJson(`/api/demands/${row.id}`)
      await reload()
      setMessage('需求已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function deleteSelectedDemands() {
    setMessage('')
    if (selectedDemandIds.length === 0) return
    const idsToDelete = [...selectedDemandIds]
    if (!window.confirm(`确认删除选中的 ${idsToDelete.length} 条客户需求？`)) return
    try {
      await Promise.all(idsToDelete.map((id) => deleteJson(`/api/demands/${id}`)))
      await reload()
      setSelectedDemandIds([])
      setMessage(`已删除 ${idsToDelete.length} 条需求`)
    } catch (error) {
      await reload().catch(() => null)
      setMessage(error instanceof Error ? error.message : '批量删除失败')
    }
  }

  return (
    <Page
      eyebrow="DEMAND"
      title="客户需求管理"
      action={(
        <div className="page-actions">
          <button className="secondary-button" type="button" onClick={openHistoricalCreate}><Plus size={15} />历史/人工调整</button>
          <button className="primary-button" type="button" onClick={openCreate}><Plus size={15} />新增需求</button>
        </div>
      )}
    >
      <div className="stack">
        <Message value={message} />
        <Modal title={editingId ? '编辑客户需求' : '新增客户需求'} open={showModal} onClose={() => setShowModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField
              label="客户"
              required
              value={form.customerId}
              onChange={(customerId) => setForm({ ...form, customerId, dcId: '', productId: '' })}
              options={demandCustomerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            {!isCustomerTotalEstimate ? (
              <SelectField
                label="客户 DC"
                required
                value={form.dcId}
                onChange={(dcId) => setForm({ ...form, dcId })}
                options={dcOptions.map((row) => ({ value: row.id, label: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)) }))}
              />
            ) : null}
            <SelectField
              label="产品"
              required
              value={form.productId}
              onChange={(productId) => setForm({ ...form, productId })}
              options={productOptions.map((row) => ({ value: row.id, label: row.product_name }))}
            />
            <SelectField
              label="需求档位"
              value={form.demandTier}
              onChange={(demandTier) => setForm({ ...form, demandTier, dcId: !editingId && demandTier === 'rough_midterm' ? '' : form.dcId })}
              options={[
                { value: 'rough_midterm', label: '粗略中期' },
                { value: 'detailed_nearterm', label: '详细近期' },
                { value: 'actual_pickup', label: '实际提货' },
              ]}
            />
            <SelectField
              label="颗粒度"
              value={form.granularity}
              onChange={(granularity) => setForm({ ...form, granularity })}
              options={[
                { value: 'quarter', label: '季度' },
                { value: 'month', label: '月' },
                { value: 'week', label: '周' },
                { value: 'day', label: '日' },
              ]}
            />
            <Field label="需求开始日期" required type="date" value={form.demandStartDate} onChange={(demandStartDate) => setForm({ ...form, demandStartDate })} />
            <Field label="需求结束日期" required type="date" value={form.demandEndDate} onChange={(demandEndDate) => setForm({ ...form, demandEndDate })} />
            <Field label="吨数" required type="number" value={form.quantityTon} onChange={(quantityTon) => setForm({ ...form, quantityTon })} />
            <div className="form-actions">
              <button className="primary-button" type="submit">{editingId ? '保存修改' : '新增需求'}</button>
              <button className="secondary-button" type="button" onClick={() => setShowModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Modal title="历史预测 + 人工调整" open={showHistoricalModal} onClose={() => setShowHistoricalModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submitHistorical(event)}>
            <SelectField
              label="客户"
              required
              value={historicalForm.customerId}
              onChange={(customerId) => setHistoricalForm({ ...historicalForm, customerId, dcId: '', productId: '' })}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="客户 DC"
              required
              value={historicalForm.dcId}
              onChange={(dcId) => setHistoricalForm({ ...historicalForm, dcId })}
              options={historicalDcOptions.map((row) => ({ value: row.id, label: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)) }))}
            />
            <SelectField
              label="产品"
              required
              value={historicalForm.productId}
              onChange={(productId) => setHistoricalForm({ ...historicalForm, productId })}
              options={historicalProductOptions.map((row) => ({ value: row.id, label: row.product_name }))}
            />
            <Field label="需求开始日期" required type="date" value={historicalForm.demandStartDate} onChange={(demandStartDate) => setHistoricalForm({ ...historicalForm, demandStartDate })} />
            <Field label="需求结束日期" required type="date" value={historicalForm.demandEndDate} onChange={(demandEndDate) => setHistoricalForm({ ...historicalForm, demandEndDate })} />
            <Field label="去年同期吨数" required type="number" value={historicalForm.lastYearQtyTon} onChange={(lastYearQtyTon) => setHistoricalForm({ ...historicalForm, lastYearQtyTon })} />
            <Field label="前年同期吨数" required type="number" value={historicalForm.twoYearsAgoQtyTon} onChange={(twoYearsAgoQtyTon) => setHistoricalForm({ ...historicalForm, twoYearsAgoQtyTon })} />
            <Field label="人工调整%" type="number" value={historicalForm.manualAdjustmentRate} onChange={(manualAdjustmentRate) => setHistoricalForm({ ...historicalForm, manualAdjustmentRate })} />
            <div className="form-summary">系统预测：<strong>{ton(historicalBase)}</strong> 吨；调整后：<strong>{ton(historicalFinal)}</strong> 吨</div>
            <div className="form-actions">
              <button className="primary-button" type="submit">生成需求</button>
              <button className="secondary-button" type="button" onClick={() => setShowHistoricalModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <div className="result-tabs" role="tablist" aria-label="需求视图">
          {[
            { id: 'rough_midterm', label: '粗略中期' },
            { id: 'detailed_nearterm', label: '详细近期' },
            { id: 'actual_pickup', label: '实际提货' },
            { id: 'effective', label: '生效需求' },
          ].map((tab) => (
            <button
              key={tab.id}
              className={activeDemandTab === tab.id ? 'result-tab result-tab--active' : 'result-tab'}
              type="button"
              role="tab"
              aria-selected={activeDemandTab === tab.id}
              onClick={() => setActiveDemandTab(tab.id as typeof activeDemandTab)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <Panel
          title={activeDemandTab === 'effective' ? '生效需求' : `${demandTierLabel(activeDemandTab)}需求`}
          hint={activeDemandTab === 'effective' ? `显示 ${data.effectiveDemands.length} 条每日生效需求` : '同客户、DC、产品、同档位重叠时保留最新；旧行会标记为已覆盖'}
          actions={activeDemandTab !== 'effective' ? (
            <div className="bulk-actions">
              <label className="bulk-select">
                <input
                  type="checkbox"
                  checked={allVisibleDemandsSelected}
                  disabled={visibleDemandIds.length === 0}
                  onChange={() => setSelectedDemandIds((prev) => toggleAllSelection(prev, visibleDemandIds))}
                />
                <span>全选当前列表</span>
              </label>
              <span className="muted">已选 {selectedDemandCount} 项</span>
              <button className="danger-button" type="button" disabled={selectedDemandCount === 0} onClick={() => void deleteSelectedDemands()}>
                <Trash2 size={14} />批量删除
              </button>
            </div>
          ) : undefined}
        >
          {activeDemandTab !== 'effective' ? (
            <DataTable
              rows={visibleDemandRows as unknown as Record<string, unknown>[]}
              columns={[
              {
                key: 'select',
                title: '选择',
                render: (row) => {
                  const id = String(row.id)
                  return (
                    <input
                      className="row-checkbox"
                      type="checkbox"
                      aria-label={`选择 ${String(row.customer_name)} ${demandRangeText(row)}`}
                      checked={selectedDemandIds.includes(id)}
                      onChange={() => setSelectedDemandIds((prev) => toggleSelection(prev, id))}
                    />
                  )
                },
              },
              { key: 'date', title: '需求周期', render: (row) => demandRangeText(row) },
              { key: 'customer', title: '客户', render: (row) => String(row.customer_name) },
              { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(String(row.dc_name), String(row.customer_name)) },
              { key: 'product', title: '产品', render: (row) => String(row.product_name) },
              { key: 'tier', title: '档位', render: (row) => demandTierLabel(row.demand_tier) },
              { key: 'granularity', title: '颗粒度', render: (row) => granularityLabel(row.granularity) },
              { key: 'source', title: '来源', render: (row) => demandSourceLabel(row.source) },
              { key: 'qty', title: '吨数', render: (row) => ton(row.quantity_ton) },
              { key: 'box', title: '箱数', render: (row) => box(row.quantity_ton, data.products.find((product) => product.id === row.product_id)) },
              { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
              {
                key: 'action',
                title: '操作',
                render: (row) => (
                  <span className="table-actions">
                    <button className="text-action" type="button" onClick={() => openEdit(row as unknown as DemandRow)}><Edit3 size={13} />编辑</button>
                    <button className="text-action text-action--danger" type="button" onClick={() => void deleteDemand(row as unknown as DemandRow)}><Trash2 size={13} />删除</button>
                  </span>
                ),
              },
              ]}
            />
          ) : (
            <DataTable
              rows={data.effectiveDemands as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'date', title: '日期', render: (row) => dateOnly(String(row.demand_date)) },
                { key: 'customer', title: '客户', render: (row) => String(row.customer_name) },
                { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(String(row.dc_name), String(row.customer_name)) },
                { key: 'product', title: '产品', render: (row) => String(row.product_name) },
                { key: 'tier', title: '生效档位', render: (row) => demandTierLabel(row.source_tier) },
                { key: 'qty', title: '日吨数', render: (row) => ton(row.quantity_ton) },
                { key: 'sourceDemand', title: '来源需求', render: (row) => String(row.source_demand_id) },
              ]}
            />
          )}
        </Panel>
      </div>
    </Page>
  )
}

function InventoryPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  type InventoryForm = {
    id: string
    warehouseId: string
    productId: string
    onHandQtyTon: string
    allocatedQtyTon: string
    frozenQtyTon: string
    safetyStockQtyTon: string
    status: string
  }

  type InventoryDisplayRow = {
    key: string
    id: string
    warehouse_id: string
    product_id: string
    warehouse_name: string
    product_name: string
    on_hand_qty_ton: string
    available_qty_ton: string
    allocated_qty_ton: string
    frozen_qty_ton: string
    safety_stock_qty_ton: string
    daily_consumption_ton: string
    runway_days: string | null
    update_time: string
    status: string
    hasRecord: boolean
  }

  const blankForm: InventoryForm = {
    id: '',
    warehouseId: '',
    productId: '',
    onHandQtyTon: '0',
    allocatedQtyTon: '0',
    frozenQtyTon: '0',
    safetyStockQtyTon: '0',
    status: 'normal',
  }
  const [form, setForm] = useState({
    ...blankForm,
  })
  const [filters, setFilters] = useState<InventoryTableFilters>({ warehouseId: '', productId: '', status: '' })
  const [sort, setSort] = useState<InventoryTableSort>({ field: 'warehouse', direction: 'asc' })
  const [viewMode, setViewMode] = useState<'list' | 'matrix'>('list')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showModal, setShowModal] = useState(false)
  const [message, setMessage] = useState('')
  const warehouseOptions = activeWarehouses(data)
  const productOptions = activeProducts(data)
  const unallocated = n(form.onHandQtyTon) - n(form.allocatedQtyTon) - n(form.frozenQtyTon) - n(form.safetyStockQtyTon)
  const inventoryRows = useMemo<InventoryDisplayRow[]>(() => {
    const byPair = new Map<string, InventoryRow[]>()
    for (const row of data.inventories) {
      const pairKey = `${row.warehouse_id}:${row.product_id}`
      byPair.set(pairKey, [...(byPair.get(pairKey) ?? []), row])
    }
    const toDisplayRow = (existing: InventoryRow, warehouse?: WarehouseRow, product?: Product): InventoryDisplayRow => ({
      key: existing.id,
      id: existing.id,
      warehouse_id: existing.warehouse_id,
      product_id: existing.product_id,
      warehouse_name: warehouse ? formatWarehouseName(warehouse) : String(existing.warehouse_name ?? existing.warehouse_id),
      product_name: product?.product_name ?? String(existing.product_name ?? existing.product_id),
      on_hand_qty_ton: existing.on_hand_qty_ton,
      available_qty_ton: existing.available_qty_ton,
      allocated_qty_ton: existing.allocated_qty_ton,
      frozen_qty_ton: existing.frozen_qty_ton,
      safety_stock_qty_ton: existing.safety_stock_qty_ton,
      daily_consumption_ton: existing.daily_consumption_ton,
      runway_days: existing.runway_days,
      update_time: existing.update_time,
      status: existing.status,
      hasRecord: true,
    })
    const activePairs = new Set<string>()
    const activePairRows = warehouseOptions.flatMap((warehouse) =>
      productOptions.flatMap((product) => {
        const pairKey = `${warehouse.id}:${product.id}`
        activePairs.add(pairKey)
        const existingRows = byPair.get(pairKey) ?? []
        if (existingRows.length === 0) {
          const placeholder: InventoryDisplayRow = {
            key: `${warehouse.id}:${product.id}`,
            id: '',
            warehouse_id: warehouse.id,
            product_id: product.id,
            warehouse_name: warehouse.warehouse_name,
            product_name: product.product_name,
            on_hand_qty_ton: '0',
            available_qty_ton: '0',
            allocated_qty_ton: '0',
            frozen_qty_ton: '0',
            safety_stock_qty_ton: '0',
            daily_consumption_ton: '0',
            runway_days: null,
            update_time: '',
            status: 'normal',
            hasRecord: false,
          }
          return [placeholder]
        }
        return existingRows.map((existing) => toDisplayRow(existing, warehouse, product))
      }),
    )
    const inactivePairRows = data.inventories
      .filter((existing) => !activePairs.has(`${existing.warehouse_id}:${existing.product_id}`))
      .map((existing) =>
        toDisplayRow(
          existing,
          data.warehouses.find((warehouse) => warehouse.id === existing.warehouse_id),
          data.products.find((product) => product.id === existing.product_id),
        ),
      )
    return [...activePairRows, ...inactivePairRows]
  }, [data.inventories, data.products, data.warehouses, productOptions, warehouseOptions])

  function openInventory(row?: InventoryDisplayRow) {
    if (!row) {
      setEditingId(null)
      setForm({ ...blankForm, warehouseId: warehouseOptions[0]?.id ?? '', productId: productOptions[0]?.id ?? '' })
      setShowModal(true)
      return
    }
    setEditingId(row.id || null)
    setForm({
      id: row.id,
      warehouseId: row.warehouse_id,
      productId: row.product_id,
      onHandQtyTon: numberInputText(row.on_hand_qty_ton),
      allocatedQtyTon: numberInputText(row.allocated_qty_ton),
      frozenQtyTon: numberInputText(row.frozen_qty_ton),
      safetyStockQtyTon: numberInputText(row.safety_stock_qty_ton),
      status: row.status,
    })
    setShowModal(true)
  }

  const visibleInventoryRows = useMemo(
    () => filterAndSortInventoryRows(inventoryRows, { filters, sort }),
    [filters, inventoryRows, sort],
  )
  const inventorySortLabels: Record<InventorySortField, string> = {
    warehouse: '仓库',
    product: '产品',
    updated: '更新时间',
    status: '状态',
  }
  const activeInventoryFilters = [
    filters.warehouseId
      ? {
          key: 'warehouse',
          label: `仓库：${warehouseName(data, filters.warehouseId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, warehouseId: '' })),
        }
      : null,
    filters.productId
      ? {
          key: 'product',
          label: `产品：${productName(data, filters.productId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, productId: '' })),
        }
      : null,
    filters.status
      ? {
          key: 'status',
          label: `状态：${optionLabel(inventoryStatusOptions, filters.status)}`,
          onClear: () => setFilters((prev) => ({ ...prev, status: '' })),
        }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasInventoryControls = Boolean(
    filters.warehouseId ||
      filters.productId ||
      filters.status ||
      sort.field !== 'warehouse' ||
      sort.direction !== 'asc',
  )

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      const payload = {
        warehouseId: form.warehouseId,
        productId: form.productId,
        onHandQtyTon: form.onHandQtyTon,
        allocatedQtyTon: form.allocatedQtyTon,
        frozenQtyTon: form.frozenQtyTon,
        safetyStockQtyTon: form.safetyStockQtyTon,
        status: form.status,
      }
      if (!window.confirm(`确认保存 ${warehouseName(data, form.warehouseId)} / ${productName(data, form.productId)} 的库存？`)) return
      if (editingId) {
        await patchJson(`/api/inventories/${editingId}`, payload)
      } else {
        await postJson('/api/inventories', payload)
      }
      await reload()
      setShowModal(false)
      setMessage(editingId ? '库存记录已更新' : '库存记录已录入')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteRow(row: InventoryDisplayRow) {
    if (!row.id) return
    setMessage('')
    if (!window.confirm('确认删除这条库存记录？')) return
    try {
      await deleteJson(`/api/inventories/${row.id}`)
      await reload()
      setMessage('库存记录已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  return (
    <Page
      eyebrow="INVENTORY"
      title="当前库存"
      action={<button className="primary-button" type="button" onClick={() => openInventory()}><Plus size={15} />新增库存记录</button>}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '库存组合', value: inventoryRows.length },
            { label: '库存余量', value: ton(data.inventories.reduce((sum, row) => sum + n(row.on_hand_qty_ton), 0)) },
            { label: '未分配', value: ton(data.inventories.reduce((sum, row) => sum + n(row.available_qty_ton), 0)) },
          ]}
        />
        <Message value={message} />
        <Modal title={editingId ? '编辑库存记录' : '录入库存记录'} open={showModal} onClose={() => setShowModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField label="仓库" required value={form.warehouseId} onChange={(warehouseId) => setForm({ ...form, warehouseId })} options={includeSelectedById(warehouseOptions, data.warehouses, form.warehouseId).map((row) => ({ value: row.id, label: formatWarehouseName(row) }))} />
            <SelectField label="产品" required value={form.productId} onChange={(productId) => setForm({ ...form, productId })} options={includeSelectedById(productOptions, data.products, form.productId).map((row) => ({ value: row.id, label: row.product_name }))} />
            <Field label="库存余量（吨）" required type="number" value={form.onHandQtyTon} onChange={(onHandQtyTon) => setForm({ ...form, onHandQtyTon })} />
            <Field label="已分配（吨）" type="number" value={form.allocatedQtyTon} onChange={(allocatedQtyTon) => setForm({ ...form, allocatedQtyTon })} />
            <Field label="冻结（吨）" type="number" value={form.frozenQtyTon} onChange={(frozenQtyTon) => setForm({ ...form, frozenQtyTon })} />
            <Field label="安全库存（吨）" type="number" value={form.safetyStockQtyTon} onChange={(safetyStockQtyTon) => setForm({ ...form, safetyStockQtyTon })} />
            <SelectField label="状态" value={form.status} onChange={(status) => setForm({ ...form, status })} options={inventoryStatusOptions} />
            <div className="form-summary">未分配：<strong>{ton(unallocated)}</strong> 吨</div>
            <div className="form-actions">
              <button className="primary-button">保存库存</button>
              <button className="secondary-button" type="button" onClick={() => setShowModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Panel
          title="所有仓库 / 产品库存"
          hint={`显示 ${visibleInventoryRows.length} / ${inventoryRows.length} 条`}
          actions={(
            <div className="page-actions">
              <div className="result-tabs" role="tablist" aria-label="库存视图">
                <button className={viewMode === 'list' ? 'result-tab result-tab--active' : 'result-tab'} type="button" onClick={() => setViewMode('list')}>列表</button>
                <button className={viewMode === 'matrix' ? 'result-tab result-tab--active' : 'result-tab'} type="button" onClick={() => setViewMode('matrix')}>矩阵</button>
              </div>
              <button
                className="secondary-button"
                type="button"
                disabled={!hasInventoryControls}
                onClick={() => {
                  setFilters({ warehouseId: '', productId: '', status: '' })
                  setSort({ field: 'warehouse', direction: 'asc' })
                }}
              >
                清除
              </button>
            </div>
          )}
        >
          {viewMode === 'list' ? (
            <DataTable
              rows={visibleInventoryRows as unknown as Record<string, unknown>[]}
              controlMode
              sort={sort}
              onSort={(field) => setSort((prev) => nextTableSort(prev, field as InventorySortField))}
              controlSummary={(
                <TableControlSummary
                  sortLabel={`${inventorySortLabels[sort.field]}${sort.direction === 'asc' ? '升序' : '降序'}`}
                  filters={activeInventoryFilters}
                />
              )}
              columns={[
              {
                key: 'warehouse',
                title: '仓库',
                sortField: 'warehouse',
                filterActive: Boolean(filters.warehouseId),
                filterControl: (
                  <TableFilterSelect
                    label="筛选仓库"
                    value={filters.warehouseId}
                    onChange={(warehouseId) => setFilters((prev) => ({ ...prev, warehouseId }))}
                    options={data.warehouses.map((row) => ({ value: row.id, label: formatWarehouseName(row) }))}
                    allLabel="全部仓库"
                  />
                ),
                render: (row) => warehouseName(data, String(row.warehouse_id)),
              },
              {
                key: 'product',
                title: '产品',
                sortField: 'product',
                filterActive: Boolean(filters.productId),
                filterControl: (
                  <TableFilterSelect
                    label="筛选产品"
                    value={filters.productId}
                    onChange={(productId) => setFilters((prev) => ({ ...prev, productId }))}
                    options={data.products.map((row) => ({ value: row.id, label: row.product_name }))}
                    allLabel="全部产品"
                  />
                ),
                render: (row) => String(row.product_name),
              },
              { key: 'onHand', title: '库存余量', render: (row) => <button className="cell-edit-button" type="button" onClick={() => openInventory(row as unknown as InventoryDisplayRow)}>{ton(row.on_hand_qty_ton)}</button> },
              { key: 'allocated', title: '已分配', render: (row) => ton(row.allocated_qty_ton) },
              { key: 'frozen', title: '冻结', render: (row) => ton(row.frozen_qty_ton) },
              { key: 'available', title: '未分配', render: (row) => ton(row.available_qty_ton) },
              { key: 'safety', title: '安全库存', render: (row) => ton(row.safety_stock_qty_ton) },
              { key: 'consumption', title: '日消耗', render: (row) => ton(row.daily_consumption_ton) },
              { key: 'runway', title: '见底天数', render: (row) => row.runway_days ? `${row.runway_days} 天` : '-' },
              { key: 'updated', title: '更新', sortField: 'updated', render: (row) => compactDateTime(String(row.update_time)) },
              {
                key: 'status',
                title: '状态',
                sortField: 'status',
                filterActive: Boolean(filters.status),
                filterControl: (
                  <TableFilterSelect
                    label="筛选状态"
                    value={filters.status}
                    onChange={(status) => setFilters((prev) => ({ ...prev, status }))}
                    options={inventoryStatusOptions}
                    allLabel="全部状态"
                  />
                ),
                render: (row) => <Badge value={String(row.status)} />,
              },
              { key: 'action', title: '操作', render: (row) => (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => openInventory(row as unknown as InventoryDisplayRow)}><Edit3 size={13} />{row.id ? '编辑' : '录入'}</button>
                  {row.id ? <button className="text-action text-action--danger" type="button" onClick={() => void deleteRow(row as unknown as InventoryDisplayRow)}><Trash2 size={13} />删除</button> : null}
                </span>
              ) },
              ]}
            />
          ) : (
            <DataTable
              rows={productOptions as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'product', title: '产品', render: (row) => String(row.product_name) },
                ...warehouseOptions.map((warehouse) => ({
                  key: warehouse.id,
                  title: warehouse.warehouse_name,
                  render: (row: Record<string, unknown>) => {
                    const inventory = inventoryRows.find((item) => item.product_id === row.id && item.warehouse_id === warehouse.id)
                    return inventory?.runway_days ? `${inventory.runway_days} 天` : '-'
                  },
                })),
              ]}
            />
          )}
        </Panel>
      </div>
    </Page>
  )
}

function InventoryTimelinePage({ data }: { data: AppData }) {
  const rows = [...data.inventories].sort((left, right) =>
    `${left.warehouse_name}${left.product_name}`.localeCompare(`${right.warehouse_name}${right.product_name}`),
  )
  const warningDays = parameterNumber(data, 'alert_runway_warning_days', 14)
  const criticalDays = parameterNumber(data, 'alert_runway_critical_days', 7)

  return (
    <Page eyebrow="RUNWAY" title="库存水位">
      <div className="stack">
        <StatGrid
          stats={[
            { label: '低于紧急线', value: rows.filter((row) => row.runway_days !== null && n(row.runway_days) < criticalDays).length, tone: 'danger' },
            { label: '低于预警线', value: rows.filter((row) => row.runway_days !== null && n(row.runway_days) < warningDays).length },
            { label: '总库存', value: ton(rows.reduce((sum, row) => sum + n(row.on_hand_qty_ton), 0)) },
          ]}
        />
        <Panel title="仓库 / SKU 水位" hint={`紧急 ${criticalDays} 天，预警 ${warningDays} 天`}>
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name) },
              { key: 'product', title: '产品', render: (row) => String(row.product_name) },
              { key: 'onHand', title: '库存余量', render: (row) => ton(row.on_hand_qty_ton) },
              { key: 'available', title: '可用库存', render: (row) => ton(row.available_qty_ton) },
              { key: 'safety', title: '安全库存', render: (row) => ton(row.safety_stock_qty_ton) },
              { key: 'frozen', title: '冻结', render: (row) => ton(row.frozen_qty_ton) },
              { key: 'daily', title: '日消耗', render: (row) => ton(row.daily_consumption_ton) },
              { key: 'runway', title: '见底天数', render: (row) => row.runway_days ? `${row.runway_days} 天` : '-' },
              { key: 'updated', title: '更新', render: (row) => compactDateTime(String(row.update_time)) },
            ]}
          />
        </Panel>
        <Panel title="未来船期到货条" hint="按预计可用日排序，辅助判断见底点前是否有货到仓">
          <DataTable
            rows={data.shipments as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'date', title: '预计可用日', render: (row) => dateOnly(String(row.expected_available_date)) },
              { key: 'warehouse', title: '大仓', render: (row) => String(row.warehouse_name) },
              { key: 'product', title: '产品', render: (row) => String(row.product_name) },
              { key: 'qty', title: '吨数', render: (row) => ton(row.quantity_ton) },
              { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}

function QuotaPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const [message, setMessage] = useState('')
  async function setLock(row: QuotaRow, locked: boolean) {
    setMessage('')
    try {
      await postJson(`/api/quotas/${row.id}/${locked ? 'lock' : 'unlock'}`, {})
      await reload()
      setMessage(locked ? '额度已锁定' : '额度已解锁')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '额度更新失败')
    }
  }

  return (
    <Page
      eyebrow="QUOTA"
      title="DC-大仓额度"
      action={<button className="secondary-button" type="button" onClick={() => window.open(apiUrl('/api/quotas/export.csv'), '_blank')}><FileClock size={15} />导出 CSV</button>}
    >
      <div className="stack">
        <Message value={message} />
        <StatGrid
          stats={[
            { label: '额度行', value: data.quotas.length },
            { label: '已锁定', value: data.quotas.filter((row) => row.status === 'locked').length },
            { label: '缺口吨数', value: ton(data.quotas.reduce((sum, row) => sum + n(row.shortage_qty_ton), 0)), tone: data.quotas.some((row) => n(row.shortage_qty_ton) > 0) ? 'danger' : 'ok' },
          ]}
        />
        <Panel title="额度列表" hint="自动计算行会随重新计算刷新，锁定后保留人工值">
          <DataTable
            rows={data.quotas as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'period', title: '周期', render: (row) => `${dateOnly(String(row.period_start))} 至 ${dateOnly(String(row.period_end))}` },
              { key: 'customer', title: '客户', render: (row) => String(row.customer_name) },
              { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(String(row.dc_name), String(row.customer_name)) },
              { key: 'warehouse', title: '大仓', render: (row) => String(row.warehouse_name) },
              { key: 'product', title: '产品', render: (row) => String(row.product_name) },
              { key: 'required', title: '需求额度', render: (row) => ton(row.required_qty_ton) },
              { key: 'reserved', title: '已覆盖', render: (row) => ton(row.reserved_qty_ton) },
              { key: 'shortage', title: '缺口', render: (row) => ton(row.shortage_qty_ton) },
              { key: 'source', title: '来源', render: (row) => <Badge value={String(row.source)} /> },
              { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
              {
                key: 'action',
                title: '操作',
                render: (row) => {
                  const quota = row as unknown as QuotaRow
                  return quota.status === 'locked' ? (
                    <button className="text-action" type="button" onClick={() => void setLock(quota, false)}>解锁</button>
                  ) : (
                    <button className="text-action" type="button" onClick={() => void setLock(quota, true)}>锁定</button>
                  )
                },
              },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}

function ShipmentPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  type ShipmentForm = {
    shipmentCode: string
    vesselCode: string
    origin: string
    destinationPort: string
    targetWarehouseId: string
    plannedProductionDate: string
    etd: string
    atd: string
    eta: string
    ata: string
    productionDays: string
    oceanDays: string
    customsDays: string
    inspectionDelayDays: string
    portToWarehouseDays: string
    status: string
    remark: string
  }
  type ShipmentLine = {
    productId: string
    quantityTon: string
  }

  const warehouseOptions = activeWarehouses(data)
  const productOptions = activeProducts(data)
  const defaultWarehouse = warehouseOptions[0]
  const blankForm: ShipmentForm = {
    shipmentCode: '',
    vesselCode: '',
    origin: '印尼',
    destinationPort: defaultWarehouse?.port_name ?? '',
    targetWarehouseId: defaultWarehouse?.id ?? '',
    plannedProductionDate: '',
    etd: '',
    atd: '',
    eta: '',
    ata: '',
    productionDays: parameterInputText(data, 'production_days', 15),
    oceanDays: parameterInputText(data, 'ocean_days', 30),
    customsDays: parameterInputText(data, 'customs_days', 7),
    inspectionDelayDays: parameterInputText(data, 'inspection_delay_days', 0),
    portToWarehouseDays: parameterInputText(data, 'port_to_warehouse_days', 3),
    status: 'planned',
    remark: '',
  }
  const blankLine = (): ShipmentLine => ({ productId: productOptions[0]?.id ?? '', quantityTon: '' })
  const [form, setForm] = useState(blankForm)
  const [shipmentLines, setShipmentLines] = useState<ShipmentLine[]>([blankLine()])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showModal, setShowModal] = useState(false)
  const [message, setMessage] = useState('')
  const [filters, setFilters] = useState<ShipmentTableFilters>({
    vesselCode: '',
    productId: '',
    origin: '',
    destinationPort: '',
    warehouseId: '',
    status: '',
  })
  const [sort, setSort] = useState<ShipmentTableSort>({ field: 'eta_available', direction: 'asc' })
  const vesselOptions = useMemo(
    () => Array.from(new Set(data.shipments.map((row) => row.vessel_code).filter(Boolean))),
    [data.shipments],
  )
  const originOptions = useMemo(
    () => Array.from(new Set(data.shipments.map((row) => String(row.origin ?? '')).filter(Boolean))),
    [data.shipments],
  )
  const destinationPortOptions = useMemo(
    () => Array.from(new Set(warehouseOptions.map((row) => row.port_name).filter(Boolean))),
    [warehouseOptions],
  )
  const destinationPortFormOptions =
    form.destinationPort && !destinationPortOptions.includes(form.destinationPort)
      ? [...destinationPortOptions, form.destinationPort]
      : destinationPortOptions
  const shipmentRows = useMemo(
    () =>
      data.shipments.map((row) => ({
        ...row,
        destination_port: warehousePortName(data, row.target_warehouse_id) || row.destination_port,
        warehouse_name: warehouseName(data, row.target_warehouse_id),
      })),
    [data],
  )
  const visibleShipmentRows = useMemo(
    () => filterAndSortShipmentRows(shipmentRows, { filters, sort }),
    [filters, shipmentRows, sort],
  )
  const shipmentSortLabels: Record<ShipmentSortField, string> = {
    vessel: '船只编号',
    product: '产品',
    quantity: '数量吨',
    origin: '起运地',
    destination: '到港港口',
    warehouse: '目标仓',
    etd: 'ETD',
    eta_available: 'ETA + 最快可用日',
    eta: 'ETA',
    available: '最快可用日',
    status: '状态',
    updated: '更新时间',
  }
  const activeShipmentFilters = [
    filters.vesselCode
      ? {
          key: 'vessel',
          label: `船只：${filters.vesselCode}`,
          onClear: () => setFilters((prev) => ({ ...prev, vesselCode: '' })),
        }
      : null,
    filters.productId
      ? {
          key: 'product',
          label: `产品：${productName(data, filters.productId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, productId: '' })),
        }
      : null,
    filters.origin
      ? {
          key: 'origin',
          label: `起运地：${filters.origin}`,
          onClear: () => setFilters((prev) => ({ ...prev, origin: '' })),
        }
      : null,
    filters.destinationPort
      ? {
          key: 'destination',
          label: `港口：${filters.destinationPort}`,
          onClear: () => setFilters((prev) => ({ ...prev, destinationPort: '' })),
        }
      : null,
    filters.warehouseId
      ? {
          key: 'warehouse',
          label: `目标仓：${warehouseName(data, filters.warehouseId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, warehouseId: '' })),
        }
      : null,
    filters.status
      ? {
          key: 'status',
          label: `状态：${optionLabel(shipmentStatusOptions, filters.status)}`,
          onClear: () => setFilters((prev) => ({ ...prev, status: '' })),
        }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasShipmentControls = Boolean(
    filters.vesselCode ||
    filters.productId ||
      filters.origin ||
      filters.destinationPort ||
      filters.warehouseId ||
      filters.status ||
      sort.field !== 'eta_available' ||
      sort.direction !== 'asc',
  )

  function openCreate() {
    setEditingId(null)
    setForm({
      ...blankForm,
      origin: '印尼',
      destinationPort: defaultWarehouse?.port_name ?? '',
      targetWarehouseId: defaultWarehouse?.id ?? '',
      plannedProductionDate: '',
      eta: todayLocalDate(),
    })
    setShipmentLines([blankLine()])
    setShowModal(true)
  }

  function openEdit(row: ShipmentRow) {
    const targetWarehouse = data.warehouses.find((warehouse) => warehouse.id === row.target_warehouse_id)
    setEditingId(row.id)
    setForm({
      shipmentCode: row.shipment_code,
      vesselCode: row.vessel_code,
      origin: row.origin ?? '印尼',
      destinationPort: targetWarehouse?.port_name ?? row.destination_port,
      targetWarehouseId: row.target_warehouse_id,
      plannedProductionDate: dateOnly(row.planned_production_date),
      etd: dateOnly(row.etd),
      atd: dateOnly(row.atd),
      eta: dateOnly(row.eta),
      ata: dateOnly(row.ata),
      productionDays: String(row.production_days),
      oceanDays: String(row.ocean_days),
      customsDays: String(row.customs_days),
      inspectionDelayDays: String(row.inspection_delay_days),
      portToWarehouseDays: String(row.port_to_warehouse_days),
      status: row.status,
      remark: row.remark ?? '',
    })
    setShipmentLines([{ productId: row.product_id, quantityTon: numberInputText(row.quantity_ton) }])
    setShowModal(true)
  }

  function selectDestinationPort(destinationPort: string) {
    const matchedWarehouse = warehouseOptions.find((warehouse) => warehouse.port_name === destinationPort)
    setForm((prev) => ({
      ...prev,
      destinationPort,
      targetWarehouseId: matchedWarehouse?.id ?? prev.targetWarehouseId,
    }))
  }

  function selectTargetWarehouse(targetWarehouseId: string) {
    const matchedWarehouse = warehouseOptions.find((warehouse) => warehouse.id === targetWarehouseId)
    setForm((prev) => ({
      ...prev,
      targetWarehouseId,
      destinationPort: matchedWarehouse?.port_name ?? prev.destinationPort,
    }))
  }

  function updateShipmentLine(index: number, patch: Partial<ShipmentLine>) {
    setShipmentLines((prev) => prev.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line)))
  }

  function addShipmentLine() {
    setShipmentLines((prev) => [...prev, blankLine()])
  }

  function removeShipmentLine(index: number) {
    setShipmentLines((prev) => prev.filter((_, lineIndex) => lineIndex !== index))
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      const validLines = shipmentLines.filter((line) => line.productId && line.quantityTon !== '')
      if (validLines.length === 0) {
        throw new Error('请至少填写一个产品和数量')
      }
      if (editingId) {
        await patchJson(`/api/shipments/${editingId}`, { ...form, ...validLines[0] })
      } else {
        await postJson('/api/shipments/bulk', { ...form, shipmentCode: '', lines: validLines })
      }
      await reload()
      setShowModal(false)
      setMessage(editingId ? '未来供应已更新' : '未来供应已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteRow(id: string) {
    setMessage('')
    if (!window.confirm('确认删除这条未来供应记录？')) return
    try {
      await deleteJson(`/api/shipments/${id}`)
      await reload()
      setMessage('未来供应记录已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  return (
    <Page
      eyebrow="NEW SUPPLY"
      title="未来供应"
      action={<button className="primary-button" type="button" onClick={openCreate}><Plus size={15} />新增未来供应</button>}
    >
      <div className="stack">
        <Message value={message} />
        <Modal title={editingId ? '编辑未来供应' : '新增未来供应'} open={showModal} onClose={() => setShowModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <Field label="船只编号" required value={form.vesselCode} onChange={(vesselCode) => setForm({ ...form, vesselCode })} placeholder="VESSEL-001" />
            <Field label="起运地" value={form.origin} onChange={(origin) => setForm({ ...form, origin })} />
            <SelectField label="到港港口" required value={form.destinationPort} onChange={selectDestinationPort} options={destinationPortFormOptions.map((portName) => ({ value: portName, label: portName }))} />
            <SelectField label="目标仓库" required value={form.targetWarehouseId} onChange={selectTargetWarehouse} options={includeSelectedById(warehouseOptions, data.warehouses, form.targetWarehouseId).map((row) => ({ value: row.id, label: formatWarehouseName(row) }))} />
            <div className="line-items">
              <div className="line-items__header">
                <span>产品</span>
                {!editingId ? <button className="text-action" type="button" onClick={addShipmentLine}><Plus size={13} />添加产品</button> : null}
              </div>
              {shipmentLines.map((line, index) => (
                <div className="line-item-row" key={`${line.productId}-${index}`}>
                  <SelectField
                    label={`产品 ${index + 1}`}
                    required
                    value={line.productId}
                    onChange={(productId) => updateShipmentLine(index, { productId })}
                    options={includeSelectedById(productOptions, data.products, line.productId).map((row) => ({ value: row.id, label: row.product_name }))}
                  />
                  <Field
                    label="数量吨"
                    required
                    type="number"
                    value={line.quantityTon}
                    onChange={(quantityTon) => updateShipmentLine(index, { quantityTon })}
                  />
                  {!editingId && shipmentLines.length > 1 ? (
                    <button className="text-action text-action--danger line-remove" type="button" onClick={() => removeShipmentLine(index)}>
                      <Trash2 size={13} />移除
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
            <Field label="计划生产日期" type="date" value={form.plannedProductionDate} onChange={(plannedProductionDate) => setForm({ ...form, plannedProductionDate })} />
            <Field label="上游准备天数" type="number" value={form.productionDays} onChange={(productionDays) => setForm({ ...form, productionDays })} />
            <Field label="海运天数" type="number" value={form.oceanDays} onChange={(oceanDays) => setForm({ ...form, oceanDays })} />
            <Field label="ETD" type="date" value={form.etd} onChange={(etd) => setForm({ ...form, etd })} />
            <Field label="ATD" type="date" value={form.atd} onChange={(atd) => setForm({ ...form, atd })} />
            <Field label="ETA" type="date" value={form.eta} onChange={(eta) => setForm({ ...form, eta })} />
            <Field label="ATA" type="date" value={form.ata} onChange={(ata) => setForm({ ...form, ata })} />
            <Field label="清关天数" type="number" value={form.customsDays} onChange={(customsDays) => setForm({ ...form, customsDays })} />
            <Field label="查验延误" type="number" value={form.inspectionDelayDays} onChange={(inspectionDelayDays) => setForm({ ...form, inspectionDelayDays })} />
            <Field label="港到仓天数" type="number" value={form.portToWarehouseDays} onChange={(portToWarehouseDays) => setForm({ ...form, portToWarehouseDays })} />
            <SelectField label="状态" value={form.status} onChange={(status) => setForm({ ...form, status })} options={shipmentStatusOptions} />
            <Field label="备注" value={form.remark} onChange={(remark) => setForm({ ...form, remark })} />
            <div className="form-actions">
              <button className="primary-button">保存未来供应</button>
              <button className="secondary-button" type="button" onClick={() => setShowModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Panel
          title="未来供应列表"
          hint={`显示 ${visibleShipmentRows.length} / ${shipmentRows.length} 条`}
          actions={(
            <button
              className="secondary-button"
              type="button"
              disabled={!hasShipmentControls}
              onClick={() => {
                setFilters({ vesselCode: '', productId: '', origin: '', destinationPort: '', warehouseId: '', status: '' })
                setSort({ field: 'eta_available', direction: 'asc' })
              }}
            >
              清除
            </button>
          )}
        >
          <DataTable
            rows={visibleShipmentRows as unknown as Record<string, unknown>[]}
            controlMode
            sort={sort}
            onSort={(field) => setSort((prev) => nextTableSort(prev, field as ShipmentSortField))}
            controlSummary={(
              <TableControlSummary
                sortLabel={`${shipmentSortLabels[sort.field]}${sort.direction === 'asc' ? '升序' : '降序'}`}
                filters={activeShipmentFilters}
              />
            )}
            columns={[
              {
                key: 'vessel',
                title: '船只编号',
                sortField: 'vessel',
                filterActive: Boolean(filters.vesselCode),
                filterControl: (
                  <TableFilterSelect
                    label="筛选船只编号"
                    value={filters.vesselCode}
                    onChange={(vesselCode) => setFilters((prev) => ({ ...prev, vesselCode }))}
                    options={vesselOptions.map((vesselCode) => ({ value: vesselCode, label: vesselCode }))}
                    allLabel="全部船只"
                  />
                ),
                render: (row) => String(row.vessel_code || '-'),
              },
              {
                key: 'product',
                title: '产品',
                sortField: 'product',
                filterActive: Boolean(filters.productId),
                filterControl: (
                  <TableFilterSelect
                    label="筛选产品"
                    value={filters.productId}
                    onChange={(productId) => setFilters((prev) => ({ ...prev, productId }))}
                    options={data.products.map((row) => ({ value: row.id, label: row.product_name }))}
                    allLabel="全部产品"
                  />
                ),
                render: (row) => String(row.product_name),
              },
              { key: 'qty', title: '数量吨', sortField: 'quantity', render: (row) => ton(row.quantity_ton) },
              {
                key: 'origin',
                title: '起运地',
                sortField: 'origin',
                filterActive: Boolean(filters.origin),
                filterControl: (
                  <TableFilterSelect
                    label="筛选起运地"
                    value={filters.origin}
                    onChange={(origin) => setFilters((prev) => ({ ...prev, origin }))}
                    options={originOptions.map((origin) => ({ value: origin, label: origin }))}
                    allLabel="全部起运地"
                  />
                ),
                render: (row) => String(row.origin ?? '-'),
              },
              {
                key: 'destination',
                title: '到港港口',
                sortField: 'destination',
                filterActive: Boolean(filters.destinationPort),
                filterControl: (
                  <TableFilterSelect
                    label="筛选到港港口"
                    value={filters.destinationPort}
                    onChange={(destinationPort) => setFilters((prev) => ({ ...prev, destinationPort }))}
                    options={destinationPortOptions.map((portName) => ({ value: portName, label: portName }))}
                    allLabel="全部港口"
                  />
                ),
                render: (row) => String(row.destination_port),
              },
              {
                key: 'warehouse',
                title: '目标仓',
                sortField: 'warehouse',
                filterActive: Boolean(filters.warehouseId),
                filterControl: (
                  <TableFilterSelect
                    label="筛选目标仓库"
                    value={filters.warehouseId}
                    onChange={(warehouseId) => setFilters((prev) => ({ ...prev, warehouseId }))}
                    options={data.warehouses.map((row) => ({ value: row.id, label: formatWarehouseName(row) }))}
                    allLabel="全部仓库"
                  />
                ),
                render: (row) => warehouseName(data, String(row.target_warehouse_id)),
              },
              { key: 'etd', title: 'ETD', sortField: 'etd', render: (row) => dateOnly(String(row.etd ?? '')) || '-' },
              { key: 'eta', title: 'ETA', sortField: 'eta_available', render: (row) => dateOnly(String(row.eta ?? '')) || '-' },
              { key: 'available', title: '最快可用日', sortField: 'available', render: (row) => dateOnly(String(row.expected_available_date)) },
              { key: 'updated', title: '更新', sortField: 'updated', render: (row) => compactDateTime(String(row.updated_at ?? '')) },
              {
                key: 'status',
                title: '状态',
                sortField: 'status',
                filterActive: Boolean(filters.status),
                filterControl: (
                  <TableFilterSelect
                    label="筛选状态"
                    value={filters.status}
                    onChange={(status) => setFilters((prev) => ({ ...prev, status }))}
                    options={shipmentStatusOptions}
                    allLabel="全部状态"
                  />
                ),
                render: (row) => <Badge value={String(row.status)} />,
              },
              { key: 'action', title: '操作', render: (row) => (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => openEdit(row as unknown as ShipmentRow)}><Edit3 size={13} />编辑</button>
                  <button className="text-action text-action--danger" type="button" onClick={() => void deleteRow(String(row.id))}><Trash2 size={13} />删除</button>
                </span>
              ) },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}

function ParameterPage({
  data,
  reload,
}: {
  data: AppData
  reload: () => Promise<void>
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')

  useEffect(() => {
    setValues(Object.fromEntries(data.parameters.map((row) => [row.key, valueText(row.value_json)])))
  }, [data.parameters])

  async function save(key: string) {
    setMessage('')
    try {
      const raw = values[key]
      const parsed = raw === 'true' ? true : raw === 'false' ? false : Number.isNaN(Number(raw)) ? raw : Number(raw)
      await patchJson(`/api/parameters/${key}`, { value: parsed })
      await reload()
      setMessage(`${key} 已更新`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  const groupedParameters = useMemo(
    () => Array.from(new Map(data.parameters.map((row) => [row.category, data.parameters.filter((item) => item.category === row.category)]))),
    [data.parameters],
  )

  return (
    <Page eyebrow="PARAMETER" title="参数管理">
      <div className="stack">
        <Message value={message} />
        {groupedParameters.map(([category, rows]) => (
          <Panel
            key={category}
            title={`${category} 参数`}
            hint={category === 'alert' ? 'P0/P1/P2 提前天数控制缺口等级；runway 阈值控制库存见底预警' : undefined}
          >
            <DataTable
              rows={rows as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'label', title: '参数', render: (row) => parameterLabel(row) },
                {
                  key: 'value',
                  title: '值',
                  render: (row) => (
                    <input
                      className="table-input"
                      value={values[String(row.key)] ?? ''}
                      onChange={(event) => setValues((prev) => ({ ...prev, [String(row.key)]: event.target.value }))}
                    />
                  ),
                },
                { key: 'action', title: '操作', render: (row) => <button className="text-action" onClick={() => void save(String(row.key))}>保存</button> },
              ]}
            />
          </Panel>
        ))}
      </div>
    </Page>
  )
}

function SystemSettingsPage({
  data,
  reload,
  theme,
  onThemeChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  canManageBackups,
}: {
  data: AppData
  reload: () => Promise<void>
  theme: ThemeMode
  onThemeChange: (theme: ThemeMode) => void
  sidebarCollapsed: boolean
  onSidebarCollapsedChange: (collapsed: boolean) => void
  canManageBackups: boolean
}) {
  const themeOptions: Array<{ mode: ThemeMode; label: string }> = [
    { mode: 'sage', label: '松石绿' },
    { mode: 'blue', label: '海港蓝' },
    { mode: 'clay', label: '暖陶土' },
  ]

  return (
    <Page eyebrow="SYSTEM" title="系统设置">
      <div className="app-settings-layout">
        <Panel title="主题">
          <p className="muted setting-panel-copy">主题会按当前账号保存。</p>
          <div className="theme-choice-group" role="group" aria-label="主题">
            {themeOptions.map((option) => (
              <button
                key={option.mode}
                aria-pressed={theme === option.mode}
                className={theme === option.mode ? 'theme-choice theme-choice--active' : 'theme-choice'}
                type="button"
                onClick={() => onThemeChange(option.mode)}
              >
                <span aria-hidden="true" className={`theme-choice__swatch theme-choice__swatch--${option.mode}`} />
                <span>{option.label}</span>
              </button>
            ))}
          </div>
        </Panel>
        <Panel title="导航">
          <label className="setting-row setting-row--single">
            <span>
              <strong>左侧导航</strong>
              <small>会议投屏时可收起导航，扩大表格可视空间。</small>
            </span>
            <input
              type="checkbox"
              checked={sidebarCollapsed}
              onChange={(event) => onSidebarCollapsedChange(event.target.checked)}
            />
          </label>
        </Panel>
        {canManageBackups ? <BackupManagementPanels data={data} reload={reload} /> : null}
      </div>
    </Page>
  )
}

function AllocationPanel({ data }: { data: AppData }) {
  return (
    <Panel title="库存分配明细">
      <DataTable
        rows={data.allocations as unknown as Record<string, unknown>[]}
        columns={[
          { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customer_id)) },
          { key: 'dc', title: 'DC', render: (row) => dcName(data, String(row.dc_id)) },
          { key: 'product', title: '产品', render: (row) => productName(data, String(row.product_id)) },
          { key: 'source', title: '来源', render: (row) => row.source_type === 'shipment' ? '未来供应' : '当前库存' },
          { key: 'warehouse', title: '来源仓', render: (row) => warehouseName(data, String(row.source_warehouse_id)) },
          { key: 'required', title: '需求日', render: (row) => dateOnly(String(row.required_date)) },
          { key: 'available', title: '可用日', render: (row) => dateOnly(String(row.available_date)) },
          { key: 'qty', title: '分配吨数', render: (row) => ton(row.allocated_qty_ton) },
        ]}
      />
    </Panel>
  )
}

type AlertFilters = {
  riskLevel: string
  alertType: string
  status: string
}

function AlertWorkspaceContent({ data }: { data: AppData }) {
  const [filters, setFilters] = useState<AlertFilters>({ riskLevel: '', alertType: '', status: '' })
  const visibleAlerts = data.alerts.filter((alert) => {
    if (filters.riskLevel && alert.risk_level !== filters.riskLevel) return false
    if (filters.alertType && alert.alert_type !== filters.alertType) return false
    if (filters.status && alert.status !== filters.status) return false
    return true
  })
  const openAlerts = data.alerts.filter((alert) => alert.status === 'open')
  const urgentAlerts = data.alerts.filter((alert) => ['P0', 'P1'].includes(alert.risk_level))
  const masterDataAlerts = data.alerts.filter((alert) => alert.alert_type.startsWith('master_data'))

  return (
    <div className="stack">
      <StatGrid
        stats={[
          { label: '未处理预警', value: openAlerts.length, tone: openAlerts.length > 0 ? 'danger' : 'ok' },
          { label: '高优先级', value: urgentAlerts.length, tone: urgentAlerts.length > 0 ? 'danger' : 'ok' },
          { label: '主数据预警', value: masterDataAlerts.length, tone: masterDataAlerts.length > 0 ? 'danger' : 'ok' },
          { label: '当前筛选结果', value: `${visibleAlerts.length} / ${data.alerts.length}` },
        ]}
      />
      <Panel title="预警筛选">
        <div className="form-grid form-grid--filters">
          <SelectField
            label="风险等级"
            value={filters.riskLevel}
            onChange={(riskLevel) => setFilters((prev) => ({ ...prev, riskLevel }))}
            options={alertRiskOptions}
          />
          <SelectField
            label="预警类型"
            value={filters.alertType}
            onChange={(alertType) => setFilters((prev) => ({ ...prev, alertType }))}
            options={alertTypeOptions}
          />
          <SelectField
            label="处理状态"
            value={filters.status}
            onChange={(status) => setFilters((prev) => ({ ...prev, status }))}
            options={alertStatusOptions}
          />
        </div>
      </Panel>
      <Panel title="预警列表">
        <DataTable
          rows={visibleAlerts as unknown as Record<string, unknown>[]}
          empty="暂无匹配预警"
          columns={[
            { key: 'type', title: '类型', render: (row) => alertTypeLabel(row.alert_type) },
            { key: 'risk', title: '等级', render: (row) => <Badge value={String(row.risk_level)} /> },
            { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customer_id ?? '')) },
            { key: 'dc', title: 'DC', render: (row) => dcName(data, String(row.dc_id ?? '')) },
            { key: 'product', title: '产品', render: (row) => productName(data, String(row.product_id ?? '')) },
            { key: 'qty', title: '影响吨数', render: (row) => row.affected_qty_ton ? ton(row.affected_qty_ton) : '-' },
            { key: 'date', title: '影响日期', render: (row) => dateOnly(String(row.affected_date ?? '')) },
            { key: 'reason', title: '原因', render: (row) => String(row.reason) },
            { key: 'action', title: '建议动作', render: (row) => String(row.suggested_action) },
            { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
          ]}
        />
      </Panel>
    </div>
  )
}

function MasterDataPage({
  data,
  reload,
}: {
  data: AppData
  reload: () => Promise<void>
}) {
  type ProductForm = {
    id: string
    productCode: string
    productName: string
    productFamily: string
    specification: string
    boxWeightKg: string
    shelfLifeDays: string
    minProductionQty: string
    status: string
  }

  type WarehouseForm = {
    id: string
    warehouseCode: string
    warehouseName: string
    portName: string
    region: string
    warehouseType: string
    status: string
  }

  const blankProduct: ProductForm = {
    id: '',
    productCode: '',
    productName: '',
    productFamily: '起酥油系列',
    specification: '',
    boxWeightKg: '',
    shelfLifeDays: '',
    minProductionQty: '',
    status: 'active',
  }
  const blankWarehouse: WarehouseForm = {
    id: '',
    warehouseCode: '',
    warehouseName: '',
    portName: '',
    region: '未分区',
    warehouseType: OWNED_WAREHOUSE_TYPE,
    status: 'active',
  }
  const [product, setProduct] = useState(blankProduct)
  const [warehouse, setWarehouse] = useState(blankWarehouse)
  const [editingProductId, setEditingProductId] = useState<string | null>(null)
  const [editingWarehouseId, setEditingWarehouseId] = useState<string | null>(null)
  const [showProductModal, setShowProductModal] = useState(false)
  const [showWarehouseModal, setShowWarehouseModal] = useState(false)
  const [message, setMessage] = useState('')

  function openProduct(row?: Product) {
    setEditingProductId(row?.id ?? null)
    setProduct(
      row
        ? {
            id: row.id,
            productCode: row.product_code,
            productName: row.product_name,
            productFamily: row.product_family,
            specification: row.specification,
            boxWeightKg: numberInputText(row.box_weight_kg),
            shelfLifeDays: row.shelf_life_days ? String(row.shelf_life_days) : '',
            minProductionQty: row.min_production_qty ? numberInputText(row.min_production_qty) : '',
            status: row.status,
          }
        : blankProduct,
    )
    if (!row) setShowProductModal(true)
  }

  function openWarehouse(row?: WarehouseRow) {
    setEditingWarehouseId(row?.id ?? null)
    setWarehouse(
      row
        ? {
            id: row.id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            portName: row.port_name,
            region: row.region,
            warehouseType: row.warehouse_type,
            status: row.status,
          }
        : blankWarehouse,
    )
    if (!row) setShowWarehouseModal(true)
  }

  async function saveProduct(event?: React.FormEvent) {
    event?.preventDefault()
    setMessage('')
    try {
      if (!product.productName.trim()) throw new Error('请填写产品名称')
      if (!product.boxWeightKg || n(product.boxWeightKg) <= 0) throw new Error('请填写有效的单箱重量')
      if (editingProductId) {
        await patchJson(`/api/products/${editingProductId}`, product)
      } else {
        await postJson('/api/products', product)
      }
      await reload()
      setShowProductModal(false)
      setEditingProductId(null)
      setMessage(editingProductId ? '产品规格已更新' : '产品已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function saveWarehouse(event?: React.FormEvent) {
    event?.preventDefault()
    setMessage('')
    if (!warehouse.portName.trim()) {
      setMessage('请填写港口')
      return
    }
    const payload = {
      ...warehouse,
      warehouseName: warehouseNameFromPort(warehouse.portName),
      region: '未分区',
      warehouseType: OWNED_WAREHOUSE_TYPE,
    }
    try {
      if (editingWarehouseId) {
        await patchJson(`/api/warehouses/${editingWarehouseId}`, payload)
      } else {
        await postJson('/api/warehouses', payload)
      }
      await reload()
      setShowWarehouseModal(false)
      setEditingWarehouseId(null)
      setMessage(editingWarehouseId ? '仓库信息已更新' : '仓库已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteProductRow(id: string) {
    setMessage('')
    if (!window.confirm('确认删除这个 SKU？如果已有需求、库存、船期或历史销量，系统会拒绝删除。')) return
    try {
      await deleteJson(`/api/products/${id}`)
      await reload()
      setMessage('产品 SKU 已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function deleteWarehouseRow(id: string) {
    setMessage('')
    if (!window.confirm('确认删除这个仓库？')) return
    try {
      await deleteJson(`/api/warehouses/${id}`)
      await reload()
      setMessage('仓库已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  return (
    <Page
      eyebrow="MASTER"
      title="产品与仓库"
      action={(
        <div className="page-actions">
          <button className="primary-button" type="button" onClick={() => openProduct()}><Plus size={15} />新增产品</button>
          <button className="secondary-button" type="button" onClick={() => openWarehouse()}><Plus size={15} />新增仓库</button>
        </div>
      )}
    >
      <div className="stack">
        <Message value={message} />
        <Modal title={editingProductId ? '编辑产品规格' : '新增产品规格'} open={showProductModal} onClose={() => setShowProductModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => void saveProduct(event)}>
              <Field label="产品名称" required value={product.productName} onChange={(productName) => setProduct({ ...product, productName })} />
              <Field label="产品系列" value={product.productFamily} onChange={(productFamily) => setProduct({ ...product, productFamily })} />
              <Field label="规格" value={product.specification} onChange={(specification) => setProduct({ ...product, specification })} placeholder="16kg/箱" />
              <Field label="单箱重量 kg" required type="number" value={product.boxWeightKg} onChange={(boxWeightKg) => setProduct({ ...product, boxWeightKg })} />
              <Field label="保质期天数" type="number" value={product.shelfLifeDays} onChange={(shelfLifeDays) => setProduct({ ...product, shelfLifeDays })} />
              <SelectField label="供应情况" value={product.status} onChange={(status) => setProduct({ ...product, status })} options={productSupplyStatusOptions} />
              <div className="form-summary">系统换算：<strong>{n(product.boxWeightKg) > 0 ? boxRate(1000 / n(product.boxWeightKg)) : '-'}</strong> 箱/吨</div>
              <div className="form-actions">
                <button className="primary-button">{editingProductId ? '保存产品' : '新增产品'}</button>
                <button className="secondary-button" type="button" onClick={() => setShowProductModal(false)}>取消</button>
              </div>
            </form>
        </Modal>
        <Modal title={editingWarehouseId ? '编辑仓库 / 港口' : '新增仓库 / 港口'} open={showWarehouseModal} onClose={() => setShowWarehouseModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => void saveWarehouse(event)}>
              <label className="field">
                <span>仓库名称</span>
                <input value={warehouseNameFromPort(warehouse.portName)} readOnly placeholder="填写港口后自动生成" />
              </label>
              <Field label="港口" required value={warehouse.portName} onChange={(portName) => setWarehouse({ ...warehouse, portName })} />
              <label className="field">
                <span>类型</span>
                <input value={OWNED_WAREHOUSE_TYPE} readOnly />
              </label>
              <SelectField label="状态" value={warehouse.status} onChange={(status) => setWarehouse({ ...warehouse, status })} options={activeStatusOptions} />
              <div className="form-actions">
                <button className="primary-button">{editingWarehouseId ? '保存仓库' : '新增仓库'}</button>
                <button className="secondary-button" type="button" onClick={() => setShowWarehouseModal(false)}>取消</button>
              </div>
            </form>
        </Modal>
        <CollapsiblePanel title="产品规格列表" hint="箱数换算由单箱重量自动计算" defaultOpen={false}>
          <DataTable rows={data.products as unknown as Record<string, unknown>[]} columns={[
            { key: 'name', title: '产品名称', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--wide" required value={product.productName} onChange={(event) => setProduct({ ...product, productName: event.target.value })} />
            ) : String(row.product_name) },
            { key: 'family', title: '系列', render: (row) => editingProductId === row.id ? (
              <input className="table-input" value={product.productFamily} onChange={(event) => setProduct({ ...product, productFamily: event.target.value })} />
            ) : String(row.product_family) },
            { key: 'spec', title: '规格', render: (row) => editingProductId === row.id ? (
              <input className="table-input" value={product.specification} onChange={(event) => setProduct({ ...product, specification: event.target.value })} />
            ) : String(row.specification) },
            { key: 'weight', title: '单箱重量 kg', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--number" required type="number" value={product.boxWeightKg} onChange={(event) => setProduct({ ...product, boxWeightKg: event.target.value })} />
            ) : kg(row.box_weight_kg) },
            { key: 'rate', title: '箱/吨', render: (row) => editingProductId === row.id ? (n(product.boxWeightKg) > 0 ? boxRate(1000 / n(product.boxWeightKg)) : '-') : boxRate(row.box_conversion_rate) },
            { key: 'shelf', title: '保质期', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--number" type="number" value={product.shelfLifeDays} onChange={(event) => setProduct({ ...product, shelfLifeDays: event.target.value })} />
            ) : row.shelf_life_days ? `${row.shelf_life_days} 天` : '-' },
            { key: 'status', title: '供应情况', render: (row) => editingProductId === row.id ? (
              <select className="table-input" value={product.status} onChange={(event) => setProduct({ ...product, status: event.target.value })}>
                {productSupplyStatusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : <SupplyBadge value={String(row.status)} /> },
            { key: 'action', title: '操作', render: (row) => editingProductId === row.id ? (
              <span className="table-actions">
                <button className="text-action" type="button" onClick={() => void saveProduct()}>保存</button>
                <button className="text-action" type="button" onClick={() => setEditingProductId(null)}>取消</button>
              </span>
            ) : (
              <span className="table-actions">
                <button className="text-action" type="button" onClick={() => openProduct(row as unknown as Product)}><Edit3 size={13} />编辑</button>
                <button className="text-action text-action--danger" type="button" onClick={() => void deleteProductRow(String(row.id))}><Trash2 size={13} />删除</button>
              </span>
            ) },
          ]} />
        </CollapsiblePanel>
        <Panel title="我方仓库 / 港口列表">
            <DataTable rows={data.warehouses as unknown as Record<string, unknown>[]} columns={[
              { key: 'port', title: '港口', render: (row) => editingWarehouseId === row.id ? (
                <input className="table-input table-input--wide" required value={warehouse.portName} onChange={(event) => setWarehouse({ ...warehouse, portName: event.target.value })} />
              ) : String(row.port_name || '-') },
              { key: 'name', title: '仓库名称', render: (row) => editingWarehouseId === row.id ? warehouseNameFromPort(warehouse.portName) : formatWarehouseName(row as unknown as WarehouseRow) },
              { key: 'type', title: '类型', render: (row) => formatWarehouseType(String(row.warehouse_type ?? '')) },
              { key: 'status', title: '状态', render: (row) => editingWarehouseId === row.id ? (
                <select className="table-input" value={warehouse.status} onChange={(event) => setWarehouse({ ...warehouse, status: event.target.value })}>
                  {activeStatusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              ) : <Badge value={String(row.status)} /> },
              { key: 'action', title: '操作', render: (row) => editingWarehouseId === row.id ? (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => void saveWarehouse()}>保存</button>
                  <button className="text-action" type="button" onClick={() => setEditingWarehouseId(null)}>取消</button>
                </span>
              ) : (
                  <span className="table-actions">
                    <button className="text-action" type="button" onClick={() => openWarehouse(row as unknown as WarehouseRow)}><Edit3 size={13} />编辑</button>
                    <button className="text-action text-action--danger" type="button" onClick={() => void deleteWarehouseRow(String(row.id))}><Trash2 size={13} />删除</button>
                  </span>
                ) },
            ]} />
        </Panel>
      </div>
    </Page>
  )
}

function CustomerCenterPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  type CustomerForm = {
    id: string
    customerCode: string
    customerName: string
    demandMode: string
    defaultForecastMethod: string
  }
  type BindingForm = {
    productId: string
    customerId: string
  }
  type DcForm = {
    id: string
    customerId: string
    dcCode: string
    dcName: string
    region: string
    safetyStockRatio: string
    demandSplitRatio: string
    status: string
  }
  type RouteForm = {
    customerId: string
    dcId: string
    warehouseId: string
    routeRole: string
    priority: string
    transportDays: string
    status: string
  }
  type DcRouteRow = CustomerDc & CustomerDcRouteTableRow & {
    route: RouteRow | null
  }

  const [selectedCustomerId, setSelectedCustomerId] = useState(data.customers[0]?.id ?? '')
  const blankCustomer: CustomerForm = { id: '', customerCode: '', customerName: '', demandMode: 'estimated_precise', defaultForecastMethod: '' }
  const blankBinding: BindingForm = { productId: '', customerId: selectedCustomerId }
  const blankDc: DcForm = {
    id: '',
    customerId: selectedCustomerId,
    dcCode: '',
    dcName: '',
    region: '未分区',
    safetyStockRatio: parameterInputText(data, 'safety_stock_ratio', 0),
    demandSplitRatio: '0',
    status: 'active',
  }
  const blankRoute: RouteForm = { customerId: selectedCustomerId, dcId: '', warehouseId: '', routeRole: 'default', priority: '1', transportDays: '2', status: 'active' }
  const [customer, setCustomer] = useState(blankCustomer)
  const [binding, setBinding] = useState(blankBinding)
  const [dc, setDc] = useState(blankDc)
  const [route, setRoute] = useState(blankRoute)
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null)
  const [editingDcId, setEditingDcId] = useState<string | null>(null)
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null)
  const [showCustomerModal, setShowCustomerModal] = useState(false)
  const [showBindingModal, setShowBindingModal] = useState(false)
  const [showDcModal, setShowDcModal] = useState(false)
  const [routeFilters, setRouteFilters] = useState<CustomerDcRouteTableFilters>({ query: '', warehouseId: '', status: '' })
  const [routeSort, setRouteSort] = useState<CustomerDcRouteTableSort>({ field: 'dc', direction: 'asc' })
  const [message, setMessage] = useState('')
  const activeCustomerOptions = activeCustomers(data)
  const activeProductOptions = activeProducts(data)
  const activeWarehouseOptions = activeWarehouses(data)

  useEffect(() => {
    if (selectedCustomerId && data.customers.some((customerRow) => customerRow.id === selectedCustomerId)) {
      return
    }
    if (data.customers[0]) {
      setSelectedCustomerId(data.customers[0].id)
    } else if (selectedCustomerId) {
      setSelectedCustomerId('')
    }
  }, [data.customers, selectedCustomerId])

  useEffect(() => {
    setBinding((prev) => ({ ...prev, customerId: selectedCustomerId }))
    setDc((prev) => ({ ...prev, customerId: selectedCustomerId }))
    setRoute((prev) => ({ ...prev, customerId: selectedCustomerId, dcId: '' }))
  }, [selectedCustomerId])

  const selectedCustomer = data.customers.find((row) => row.id === selectedCustomerId)
  const selectedDcs = allCustomerDcs(data, selectedCustomerId)
	  const selectedBindings = data.bindings.filter((row) =>
	    row.customer_id === selectedCustomerId &&
	    data.products.some((product) => product.id === row.product_id && product.status === 'active'),
	  )
  const selectedRoutes = data.routes.filter((row) => row.customer_id === selectedCustomerId && row.route_role === 'default')
  const selectedActiveRoutes = selectedRoutes.filter((row) => row.status === 'active')
  const bindingCustomerOptions = includeSelectedById(activeCustomerOptions, data.customers, binding.customerId)
  const bindingProductOptions = includeSelectedById(activeProductOptions, data.products, binding.productId)
  const dcCustomerOptions = includeSelectedById(activeCustomerOptions, data.customers, dc.customerId)
  const routeWarehouseOptions = includeSelectedById(activeWarehouseOptions, data.warehouses, route.warehouseId)
  const selectedActiveRoutesByDc = new Map(
    selectedActiveRoutes.map((routeRow) => [routeRow.dc_id, routeRow]),
  )
  const selectedDcRouteRows: DcRouteRow[] = selectedDcs.map((dcRow) => {
    const routeRow = selectedActiveRoutesByDc.get(dcRow.id) ?? null
    return {
      ...dcRow,
      warehouse_id: routeRow?.warehouse_id ?? null,
      warehouse_name: routeRow ? warehouseName(data, routeRow.warehouse_id) : '',
      transport_days: routeRow?.transport_days ?? null,
      route: routeRow,
    }
  })
  const visibleDcRouteRows = filterAndSortCustomerDcRouteRows(
    selectedDcRouteRows.map((row) => ({
      ...row,
      dc_name: cleanDcDisplay(row.dc_name, selectedCustomer?.customer_name),
    })),
    { filters: routeFilters, sort: routeSort },
  )
  const routeSortLabels: Record<CustomerDcRouteSortField, string> = {
    dc: 'DC',
    warehouse: '默认供应商/供货仓',
    transportDays: '运输天数',
    safetyStock: '安全库存',
    demandSplit: '预估分摊',
    status: 'DC 状态',
  }
  const activeRouteFilters = [
    routeFilters.query
      ? {
          key: 'query',
          label: `关键词：${routeFilters.query}`,
          onClear: () => setRouteFilters((prev) => ({ ...prev, query: '' })),
        }
      : null,
    routeFilters.warehouseId
      ? {
          key: 'warehouse',
          label: `供货仓：${warehouseName(data, routeFilters.warehouseId)}`,
          onClear: () => setRouteFilters((prev) => ({ ...prev, warehouseId: '' })),
        }
      : null,
    routeFilters.status
      ? {
          key: 'status',
          label: `状态：${optionLabel(activeStatusOptions, routeFilters.status)}`,
          onClear: () => setRouteFilters((prev) => ({ ...prev, status: '' })),
        }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasRouteControls = Boolean(
    routeFilters.query ||
      routeFilters.warehouseId ||
      routeFilters.status ||
      routeSort.field !== 'dc' ||
      routeSort.direction !== 'asc',
  )
  function openCustomer(row?: Customer) {
    setEditingCustomerId(row?.id ?? null)
    setCustomer(
      row
        ? {
            id: row.id,
            customerCode: row.customer_code,
            customerName: row.customer_name,
            demandMode: row.demand_mode,
            defaultForecastMethod: row.default_forecast_method ?? '',
          }
        : blankCustomer,
    )
    if (!row) setShowCustomerModal(true)
  }

  function openBinding() {
    setBinding(
      { ...blankBinding, customerId: selectedCustomerId, productId: activeProductOptions[0]?.id ?? '' },
    )
    setShowBindingModal(true)
  }

  function openDc(row?: CustomerDc) {
    setEditingDcId(row?.id ?? null)
    setDc(
      row
        ? {
            id: row.id,
            customerId: row.customer_id,
            dcCode: row.dc_code,
            dcName: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)),
            region: row.region,
            safetyStockRatio: numberInputText(row.safety_stock_ratio),
            demandSplitRatio: numberInputText(row.demand_split_ratio),
            status: row.status,
          }
        : { ...blankDc, customerId: selectedCustomerId },
    )
    if (!row) setShowDcModal(true)
  }

  function openRouteForDc(dcRow: CustomerDc, routeRow?: RouteRow | null) {
    setEditingDcId(dcRow.id)
    setDc({
      id: dcRow.id,
      customerId: dcRow.customer_id,
      dcCode: dcRow.dc_code,
      dcName: cleanDcDisplay(dcRow.dc_name, customerName(data, dcRow.customer_id)),
      region: dcRow.region,
      safetyStockRatio: numberInputText(dcRow.safety_stock_ratio),
      demandSplitRatio: numberInputText(dcRow.demand_split_ratio),
      status: dcRow.status,
    })
    setEditingRouteId(null)
    setRoute({
      ...blankRoute,
      customerId: dcRow.customer_id,
      dcId: dcRow.id,
      warehouseId: routeRow?.warehouse_id ?? activeWarehouseOptions[0]?.id ?? '',
      priority: String(routeRow?.priority ?? 1),
      transportDays: String(routeRow?.transport_days ?? 2),
      status: routeRow?.status ?? 'active',
    })
    setEditingRouteId(routeRow?.id ?? null)
  }

  async function submit(endpoint: string, payload: Record<string, unknown>, reset: () => void, success: string) {
    setMessage('')
    try {
      await postJson(endpoint, payload)
      reset()
      await reload()
      setMessage(success)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function patch(endpoint: string, payload: Record<string, unknown>, success: string, after?: () => void) {
    setMessage('')
    try {
      await patchJson(endpoint, payload)
      await reload()
      after?.()
      setMessage(success)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function saveCustomerRow() {
    if (!editingCustomerId) return
    setMessage('')
    try {
      if (!customer.customerName.trim()) throw new Error('请填写客户名称')
      await patchJson(`/api/customers/${editingCustomerId}`, customer)
      await reload()
      setEditingCustomerId(null)
      setMessage('客户信息已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function remove(endpoint: string, success: string) {
    setMessage('')
    if (!window.confirm('确认删除这条记录？')) return
    try {
      await deleteJson(endpoint)
      await reload()
      setMessage(success)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  function dcPayloadForSave() {
    const current = editingDcId ? data.dcs.find((row) => row.id === editingDcId) : undefined
    const currentDisplay = current ? cleanDcDisplay(current.dc_name, customerName(data, current.customer_id)) : ''
    const nextName = dc.dcName.trim()
    const dcNameForSave = current && nextName === currentDisplay ? current.dc_name : nextName
    return { ...dc, dcName: dcNameForSave, region: '未分区' }
  }

  async function saveDcRouteRow() {
    if (!editingDcId) return
    setMessage('')
    try {
      if (!dc.dcName.trim()) throw new Error('请填写 DC 名称')
      if (dc.status === 'active' && !route.warehouseId) throw new Error('请选择默认供货仓')
      const routePayload = { ...route, routeRole: 'default', status: dc.status === 'active' ? 'active' : 'inactive' }
      if (editingRouteId && dc.status !== 'active') {
        await patchJson(`/api/customer-dc-warehouse-routes/${editingRouteId}`, routePayload)
      }
      await patchJson(`/api/customer-dcs/${editingDcId}`, dcPayloadForSave())
      if (dc.status === 'active') {
        if (editingRouteId) {
          await patchJson(`/api/customer-dc-warehouse-routes/${editingRouteId}`, routePayload)
        } else {
          await postJson('/api/customer-dc-warehouse-routes', routePayload)
        }
      }
      await reload()
      setEditingDcId(null)
      setEditingRouteId(null)
      setMessage('客户 DC 与默认供货仓已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  return (
    <Page
      eyebrow="CUSTOMER"
      title="客户中心"
    >
      <div className="stack customer-center-layout">
        <Modal title={editingCustomerId ? '编辑客户' : '新增客户'} open={showCustomerModal} onClose={() => setShowCustomerModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => {
              event.preventDefault()
              if (editingCustomerId) {
                void patch(`/api/customers/${editingCustomerId}`, customer, '客户信息已更新', () => setShowCustomerModal(false))
              } else {
                void submit('/api/customers', customer, () => {
                  setCustomer(blankCustomer)
                  setShowCustomerModal(false)
                }, '客户已保存')
              }
            }}>
              <Field label="客户名称" required value={customer.customerName} onChange={(customerName) => setCustomer({ ...customer, customerName })} />
              <SelectField label="需求模式" value={customer.demandMode} onChange={(demandMode) => setCustomer({ ...customer, demandMode })} options={[
                { value: 'estimated_precise', label: '预估 + 精确' },
                { value: 'historical_manual', label: '历史预测 + 人工调整' },
              ]} />
              <div className="form-actions">
                <button className="primary-button">{editingCustomerId ? '保存客户' : '新增客户'}</button>
                <button className="secondary-button" type="button" onClick={() => setShowCustomerModal(false)}>取消</button>
              </div>
            </form>
        </Modal>

        <Modal title="添加供应产品" open={showBindingModal} onClose={() => setShowBindingModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => {
            event.preventDefault()
            void submit('/api/product-customer-bindings', binding, () => {
              setBinding({ ...blankBinding, customerId: selectedCustomerId, productId: '' })
              setShowBindingModal(false)
            }, '供应产品已添加')
          }}>
            <SelectField label="客户" required value={binding.customerId} onChange={(customerId) => setBinding({ ...binding, customerId })} options={bindingCustomerOptions.map((row) => ({ value: row.id, label: row.customer_name }))} />
            <SelectField label="产品" required value={binding.productId} onChange={(productId) => setBinding({ ...binding, productId })} options={bindingProductOptions.map((row) => ({ value: row.id, label: `${row.product_name} / ${productSpec(row)}` }))} />
            <div className="form-actions">
              <button className="primary-button">添加供应产品</button>
              <button className="secondary-button" type="button" onClick={() => setShowBindingModal(false)}>取消</button>
            </div>
          </form>
        </Modal>

        <Modal title={editingDcId ? '编辑客户 DC' : '新建客户 DC'} open={showDcModal} onClose={() => setShowDcModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => {
            event.preventDefault()
            const dcPayload = dcPayloadForSave()
            if (editingDcId) {
              void patch(`/api/customer-dcs/${editingDcId}`, dcPayload, '客户 DC 已更新', () => setShowDcModal(false))
            } else {
              void submit('/api/customer-dcs', dcPayload, () => {
                setDc({ ...blankDc, customerId: selectedCustomerId })
                setShowDcModal(false)
              }, '客户 DC 已保存')
            }
          }}>
            <SelectField label="所属客户" required value={dc.customerId} onChange={(customerId) => setDc({ ...dc, customerId })} options={dcCustomerOptions.map((row) => ({ value: row.id, label: row.customer_name }))} />
            <Field label="DC 名称" required value={dc.dcName} onChange={(dcName) => setDc({ ...dc, dcName })} />
            <Field label="安全库存%" type="number" value={dc.safetyStockRatio} onChange={(safetyStockRatio) => setDc({ ...dc, safetyStockRatio })} />
            <Field label="预估分摊%" type="number" value={dc.demandSplitRatio} onChange={(demandSplitRatio) => setDc({ ...dc, demandSplitRatio })} />
            <SelectField label="状态" value={dc.status} onChange={(status) => setDc({ ...dc, status })} options={activeStatusOptions} />
            <div className="form-actions">
              <button className="primary-button">{editingDcId ? '保存 DC' : '新建 DC'}</button>
              <button className="secondary-button" type="button" onClick={() => setShowDcModal(false)}>取消</button>
            </div>
          </form>
        </Modal>

        <Panel
          title="客户列表"
          hint="先维护客户主数据，再在下方选择客户查看配置"
          actions={<button className="primary-button" type="button" onClick={() => openCustomer()}><Plus size={15} />新增客户</button>}
        >
            <DataTable rows={data.customers as unknown as Record<string, unknown>[]} columns={[
              { key: 'name', title: '客户名称', render: (row) => editingCustomerId === row.id ? (
                <input className="table-input table-input--wide" required value={customer.customerName} onChange={(event) => setCustomer({ ...customer, customerName: event.target.value })} />
              ) : String(row.customer_name) },
              { key: 'mode', title: '需求模式', render: (row) => editingCustomerId === row.id ? (
                <select className="table-input table-input--wide" value={customer.demandMode} onChange={(event) => setCustomer({ ...customer, demandMode: event.target.value })}>
                  <option value="estimated_precise">预估 + 精确</option>
                  <option value="historical_manual">历史预测 + 人工调整</option>
                </select>
              ) : row.demand_mode === 'historical_manual' ? '历史预测 + 人工调整' : '预估 + 精确' },
              { key: 'action', title: '操作', render: (row) => editingCustomerId === row.id ? (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => void saveCustomerRow()}>保存</button>
                  <button className="text-action" type="button" onClick={() => setEditingCustomerId(null)}>取消</button>
                </span>
              ) : (
                <span className="table-actions">
                  <button
                    className="text-action"
                    type="button"
                    aria-label={`在客户列表选择 ${String(row.customer_name)}`}
                    aria-pressed={selectedCustomerId === row.id}
                    onClick={() => setSelectedCustomerId(String(row.id))}
                  >
                    {selectedCustomerId === row.id ? '当前' : '选择'}
                  </button>
                  <button className="text-action" type="button" onClick={() => openCustomer(row as unknown as Customer)}><Edit3 size={13} />编辑</button>
                  <button className="text-action text-action--danger" type="button" onClick={() => void remove(`/api/customers/${String(row.id)}`, '客户已删除')}><Trash2 size={13} />删除</button>
                </span>
              ) },
            ]} />
        </Panel>

        <Panel title="切换客户" hint="控制下方配置与映射显示">
          <Message value={message} />
          <div className="customer-switcher" role="group" aria-label="切换客户">
            {data.customers.length === 0 ? (
              <p className="empty-inline">暂无客户，请先新增客户</p>
            ) : data.customers.map((row) => (
              <button
                key={row.id}
                className={selectedCustomerId === row.id ? 'customer-switch-option customer-switch-option--active' : 'customer-switch-option'}
                type="button"
                aria-label={`切换客户到 ${row.customer_name}`}
                aria-pressed={selectedCustomerId === row.id}
                onClick={() => setSelectedCustomerId(row.id)}
              >
                <strong>{row.customer_name}</strong>
                <span>{row.customer_code}</span>
              </button>
            ))}
          </div>
        </Panel>

        <Panel title={selectedCustomer ? `${selectedCustomer.customer_name} 配置` : '客户配置'} hint="当前客户的供应产品、客户 DC 与默认供货仓">
          <div className="section-heading-row">
            <strong>正在供应产品</strong>
            <button className="primary-button" type="button" onClick={() => openBinding()}><Plus size={15} />添加供应产品</button>
          </div>
            <DataTable rows={selectedBindings as unknown as Record<string, unknown>[]} columns={[
              { key: 'product', title: '产品', render: (row) => productName(data, String(row.product_id)) },
              { key: 'spec', title: '规格', render: (row) => productSpec(data.products.find((product) => product.id === row.product_id)) },
              { key: 'action', title: '操作', render: (row) => (
                <span className="table-actions">
                  <button className="text-action text-action--danger" type="button" onClick={() => void remove(`/api/product-customer-bindings/${String(row.id)}`, '供应产品已移除')}><Trash2 size={13} />删除</button>
                </span>
              ) },
            ]} />
        </Panel>

        <Panel
          title="客户 DC 与默认供应商映射"
          hint={`显示 ${visibleDcRouteRows.length} / ${selectedDcRouteRows.length} 条`}
          actions={(
            <>
              <button
                className="secondary-button"
                type="button"
                disabled={!hasRouteControls}
                onClick={() => {
                  setRouteFilters({ query: '', warehouseId: '', status: '' })
                  setRouteSort({ field: 'dc', direction: 'asc' })
                }}
              >
                清除
              </button>
              <button className="secondary-button" type="button" onClick={() => openDc()}><Plus size={15} />新建 DC</button>
            </>
          )}
        >
          <DataTable
            rows={visibleDcRouteRows as unknown as Record<string, unknown>[]}
            controlMode
            sort={routeSort}
            onSort={(field) => setRouteSort((prev) => nextTableSort(prev, field as CustomerDcRouteSortField))}
            controlSummary={(
              <TableControlSummary
                sortLabel={`${routeSortLabels[routeSort.field]}${routeSort.direction === 'asc' ? '升序' : '降序'}`}
                filters={activeRouteFilters}
              />
            )}
            columns={[
            {
              key: 'name',
              title: 'DC 名称',
              sortField: 'dc',
              filterActive: Boolean(routeFilters.query),
              filterControl: (
                <input
                  aria-label="筛选 DC / 仓库 / 状态"
                  value={routeFilters.query}
                  onChange={(event) => setRouteFilters((prev) => ({ ...prev, query: event.target.value }))}
                  placeholder="输入 DC / 仓库 / 状态"
                />
              ),
              render: (row) => editingDcId === row.id ? (
                <input className="table-input table-input--wide" required value={dc.dcName} onChange={(event) => setDc({ ...dc, dcName: event.target.value })} />
              ) : String(row.dc_name),
            },
            { key: 'warehouse', title: '默认供应商/供货仓', sortField: 'warehouse', filterActive: Boolean(routeFilters.warehouseId), filterControl: (
              <TableFilterSelect
                label="筛选默认供应商/供货仓"
                value={routeFilters.warehouseId}
                onChange={(warehouseId) => setRouteFilters((prev) => ({ ...prev, warehouseId }))}
                options={data.warehouses.map((row) => ({ value: row.id, label: formatWarehouseName(row) }))}
                allLabel="全部供应商/供货仓"
              />
            ), render: (row) => {
              const routeRow = row.route as RouteRow | null
              return editingDcId === row.id ? (
                <select className="table-input table-input--wide" required value={route.warehouseId} onChange={(event) => setRoute({ ...route, warehouseId: event.target.value })}>
                  {routeWarehouseOptions.map((warehouseRow) => <option key={warehouseRow.id} value={warehouseRow.id}>{formatWarehouseName(warehouseRow)}</option>)}
                </select>
              ) : routeRow ? warehouseName(data, routeRow.warehouse_id) : <span className="muted">未配置</span>
            } },
            { key: 'days', title: '运输天数', sortField: 'transportDays', render: (row) => {
              const routeRow = row.route as RouteRow | null
              return editingDcId === row.id ? (
                <input className="table-input table-input--number" type="number" value={route.transportDays} onChange={(event) => setRoute({ ...route, transportDays: event.target.value })} />
              ) : routeRow ? `${routeRow.transport_days} 天` : '-'
            } },
            { key: 'safety', title: '安全库存%', sortField: 'safetyStock', render: (row) => editingDcId === row.id ? (
              <input className="table-input table-input--number" type="number" value={dc.safetyStockRatio} onChange={(event) => setDc({ ...dc, safetyStockRatio: event.target.value })} />
            ) : ratio(row.safety_stock_ratio) },
            { key: 'demandSplit', title: '预估分摊%', sortField: 'demandSplit', render: (row) => editingDcId === row.id ? (
              <input className="table-input table-input--number" type="number" value={dc.demandSplitRatio} onChange={(event) => setDc({ ...dc, demandSplitRatio: event.target.value })} />
            ) : ratio(row.demand_split_ratio) },
            { key: 'status', title: 'DC 状态', sortField: 'status', filterActive: Boolean(routeFilters.status), filterControl: (
              <TableFilterSelect
                label="筛选 DC 状态"
                value={routeFilters.status}
                onChange={(status) => setRouteFilters((prev) => ({ ...prev, status }))}
                options={activeStatusOptions}
                allLabel="全部状态"
              />
            ), render: (row) => editingDcId === row.id ? (
              <select className="table-input" value={dc.status} onChange={(event) => setDc({ ...dc, status: event.target.value })}>
                {activeStatusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : <Badge value={String(row.status)} /> },
            { key: 'action', title: '操作', render: (row) => {
              const routeRow = row.route as RouteRow | null
              const dcRow = row as unknown as CustomerDc
              return editingDcId === row.id ? (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => void saveDcRouteRow()}>保存</button>
                  <button className="text-action" type="button" onClick={() => {
                    setEditingDcId(null)
                    setEditingRouteId(null)
                  }}>取消</button>
                </span>
              ) : (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => openRouteForDc(dcRow, routeRow)}><Edit3 size={13} />编辑</button>
                  <button className="text-action text-action--danger" type="button" onClick={() => void remove(`/api/customer-dcs/${String(row.id)}`, '客户 DC 已删除')}><Trash2 size={13} />删除</button>
                </span>
              )
            } },
          ]} />
        </Panel>

        <CollapsiblePanel title="当前客户全部映射记录" defaultOpen={false}>
          <DataTable rows={selectedRoutes as unknown as Record<string, unknown>[]} columns={[
            { key: 'dc', title: 'DC', render: (row) => dcName(data, String(row.dc_id)) },
            { key: 'warehouse', title: '仓库', render: (row) => warehouseName(data, String(row.warehouse_id)) },
            { key: 'role', title: '角色', render: (row) => String(row.route_role) },
            { key: 'priority', title: '优先级', render: (row) => String(row.priority) },
            { key: 'days', title: '运输天数', render: (row) => `${String(row.transport_days)} 天` },
            { key: 'status', title: '映射状态', render: (row) => <Badge value={String(row.status)} /> },
          ]} />
        </CollapsiblePanel>
      </div>
    </Page>
  )
}

function BackupManagementPanels({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const [message, setMessage] = useState('')
  const [file, setFile] = useState<File | null>(null)

  async function createBackup() {
    setMessage('')
    try {
      await requestJson('/api/backups', { method: 'POST', body: JSON.stringify({}) })
      await reload()
      setMessage('备份已创建')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '备份失败')
    }
  }

  async function importBackup(event: React.FormEvent) {
    event.preventDefault()
    if (!file) return
    setMessage('')
    const body = new FormData()
    body.append('file', file)
    try {
      await requestJson('/api/backups/import', { method: 'POST', body })
      await reload()
      setFile(null)
      setMessage('备份已导入')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导入失败')
    }
  }

  async function restoreBackup(id: string) {
    const confirmation = window.prompt('恢复会覆盖当前业务数据。请输入“确认恢复”继续。', '')
    if (confirmation !== '确认恢复') {
      setMessage('已取消恢复')
      return
    }
    setMessage('')
    try {
      await requestJson(`/api/backups/${id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ confirmation }),
      })
      await reload()
      setMessage('已从备份恢复')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '恢复失败')
    }
  }

  return (
    <>
      <Panel title="备份管理" hint={<Message value={message} />}>
        <div className="toolbar">
          <button className="primary-button" onClick={() => void createBackup()}>立即备份</button>
          <form className="inline-upload" onSubmit={(event) => void importBackup(event)}>
            <input type="file" accept="application/json,.json" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            <button className="secondary-button" disabled={!file}>导入备份</button>
          </form>
        </div>
      </Panel>
      <Panel title="备份文件">
        <DataTable rows={data.backups as unknown as Record<string, unknown>[]} columns={[
          { key: 'file', title: '文件', render: (row) => String(row.file_name) },
          { key: 'type', title: '类型', render: (row) => String(row.backup_type) },
          { key: 'size', title: '大小', render: (row) => `${Math.round(n(row.file_size_bytes) / 1024)} KB` },
          { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
          { key: 'created', title: '创建时间', render: (row) => String(row.created_at).slice(0, 19).replace('T', ' ') },
          { key: 'action', title: '操作', render: (row) => <button className="secondary-button" onClick={() => void restoreBackup(String(row.id))}>恢复</button> },
        ]} />
      </Panel>
    </>
  )
}

function LogsPage({ data }: { data: AppData }) {
  return (
    <Page eyebrow="LOG" title="操作日志">
      <Panel title="最近 300 条操作">
        <DataTable rows={data.logs as unknown as Record<string, unknown>[]} columns={[
          { key: 'time', title: '时间', render: (row) => String(row.created_at).slice(0, 19).replace('T', ' ') },
          { key: 'user', title: '操作人', render: (row) => operationActorLabel(row as OperationLogRow) },
          { key: 'action', title: '动作', render: (row) => String(row.action_type) },
          { key: 'object', title: '对象', render: (row) => `${row.object_type} / ${row.object_id}` },
          { key: 'reason', title: '原因', render: (row) => String(row.reason ?? '-') },
        ]} />
      </Panel>
    </Page>
  )
}

function AppShell({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [activeView, setActiveView] = useState(() => readStoredActiveView(user))
  const [resultTab, setResultTab] = useState<ResultWorkspaceTab>(() => readStoredResultTab(user))
  const [data, setData] = useState<AppData>(emptyData)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('stoka:sidebar') === 'collapsed')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme(user))
  const visibleNavGroups = useMemo(
    () =>
      navGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => canAccessNavItem(item, user.role)),
        }))
        .filter((group) => group.items.length > 0),
    [user.role],
  )
  const activeViewLabel = useMemo(
    () => visibleNavGroups.flatMap((group) => group.items).find((item) => item.id === activeView)?.label ?? '总览看板',
    [activeView, visibleNavGroups],
  )

  async function reload(filters?: ResultFilters) {
    setLoadError('')
    const params = new URLSearchParams()
    if (filters?.date) params.set('date', filters.date)
    if (filters?.customerId) params.set('customerId', filters.customerId)
    if (filters?.dcId) params.set('dcId', filters.dcId)
    if (filters?.productId) params.set('productId', filters.productId)
    const resultUrl = params.toString() ? `/api/calculation/result?${params}` : '/api/calculation/result'
    const [
      products,
      customers,
      dcs,
      warehouses,
      bindings,
      routes,
      parameters,
      demands,
      effectiveDemands,
      inventories,
      shipments,
      allocations,
      shortages,
      alerts,
      quotas,
      results,
      backups,
      logs,
    ] = await Promise.all([
      rows<Product>('/api/products'),
      rows<Customer>('/api/customers'),
      rows<CustomerDc>('/api/customer-dcs'),
      rows<WarehouseRow>('/api/warehouses'),
      rows<Binding>('/api/product-customer-bindings'),
      rows<RouteRow>('/api/customer-dc-warehouse-routes'),
      rows<ParameterRow>('/api/parameters'),
      rows<DemandRow>('/api/demands'),
      rows<EffectiveDemandRow>('/api/effective-demands'),
      rows<InventoryRow>('/api/inventories'),
      rows<ShipmentRow>('/api/shipments'),
      rows<AllocationRow>('/api/allocations'),
      rows<ShortageRow>('/api/shortages'),
      rows<AlertRow>('/api/alerts'),
      rows<QuotaRow>('/api/quotas'),
      rows<ResultRow>(resultUrl),
      user.role === 'admin' ? optionalRows<BackupRow>('/api/backups') : Promise.resolve([]),
      canAccessView('logs', user.role)
        ? activeView === 'logs'
          ? rows<OperationLogRow>('/api/operation-logs')
          : optionalRows<OperationLogRow>('/api/operation-logs')
        : Promise.resolve([]),
    ])
    setData({ products, customers, dcs, warehouses, bindings, routes, parameters, demands, effectiveDemands, inventories, shipments, allocations, shortages, alerts, quotas, results, backups, logs })
  }

  async function recalculate(filters?: ResultFilters) {
    setBusy(true)
    try {
      await requestJson('/api/calculation/run', { method: 'POST', body: JSON.stringify({}) })
      await reload(filters)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    reload()
      .catch((error) => setLoadError(requestErrorMessage(error, '数据加载失败')))
      .finally(() => setLoading(false))
    // Initial bootstrap only; reload captures the current authenticated user and active view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    writeStoredTheme(user, theme)
  }, [theme, user])

  useEffect(() => {
    localStorage.setItem('stoka:sidebar', sidebarCollapsed ? 'collapsed' : 'expanded')
  }, [sidebarCollapsed])

  useEffect(() => {
    writeStoredResultTab(user, resultTab)
  }, [resultTab, user])

  useEffect(() => {
    const normalizedView = normalizeActiveView(activeView)
    if (normalizedView !== activeView) {
      const legacyTab = resultTabFromView(activeView)
      if (legacyTab) setResultTab(legacyTab)
      setActiveView(normalizedView)
      return
    }

    if (!canAccessView(normalizedView, user.role)) {
      setActiveView(defaultActiveView)
      return
    }
    writeStoredActiveView(user, normalizedView)
  }, [activeView, user])

  useEffect(() => {
    setMobileMenuOpen(false)
  }, [activeView])

  async function logout() {
    await Promise.allSettled([
      requestJson('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) }),
      revokePassAuthSession(),
    ])
    onLogout()
  }

  function renderActiveView() {
    if (loading) return <main className="loading-screen">读取数据中</main>
    if (loadError) {
      return (
        <main className="loading-screen">
          <strong>数据加载失败</strong>
          <span>{loadError}</span>
        </main>
      )
    }

    switch (activeView) {
      case 'dashboard':
        return <DashboardPage data={data} onRecalculate={recalculate} busy={busy} />
      case 'result':
        return <ResultPage data={data} onRecalculate={recalculate} busy={busy} activeTab={resultTab} onTabChange={setResultTab} />
      case 'parameters':
        return <ParameterPage data={data} reload={reload} />
      case 'settings':
        return (
          <SystemSettingsPage
            data={data}
            reload={reload}
            theme={theme}
            onThemeChange={setTheme}
            sidebarCollapsed={sidebarCollapsed}
            onSidebarCollapsedChange={setSidebarCollapsed}
            canManageBackups={user.role === 'admin'}
          />
        )
      case 'demands':
        return <DemandPage data={data} reload={reload} />
      case 'inventory':
        return <InventoryPage data={data} reload={reload} />
      case 'inventoryTimeline':
        return <InventoryTimelinePage data={data} />
      case 'shipments':
        return <ShipmentPage data={data} reload={reload} />
      case 'quotas':
        return <QuotaPage data={data} reload={reload} />
      case 'allocations':
        return <ResultPage data={data} onRecalculate={recalculate} busy={busy} activeTab="allocations" onTabChange={setResultTab} />
      case 'shortages':
        return <ResultPage data={data} onRecalculate={recalculate} busy={busy} activeTab="shortages" onTabChange={setResultTab} />
      case 'alerts':
        return <ResultPage data={data} onRecalculate={recalculate} busy={busy} activeTab="alerts" onTabChange={setResultTab} />
      case 'master':
        return <MasterDataPage data={data} reload={reload} />
      case 'customers':
        return <CustomerCenterPage data={data} reload={reload} />
      case 'logs':
        return <LogsPage data={data} />
      default:
        return <DashboardPage data={data} onRecalculate={recalculate} busy={busy} />
    }
  }

  return (
    <div className={sidebarCollapsed ? 'app-shell app-shell--collapsed' : 'app-shell'}>
      <header className="mobile-header">
        <div className="mobile-header__brand">
          <strong>Stoka</strong>
          <span>{activeViewLabel}</span>
        </div>
        <button
          aria-expanded={mobileMenuOpen}
          aria-label={mobileMenuOpen ? '关闭手机菜单' : '打开手机菜单'}
          className="icon-button mobile-menu-toggle"
          onClick={() => setMobileMenuOpen((value) => !value)}
          type="button"
        >
          {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
        </button>
        {mobileMenuOpen ? (
          <nav aria-label="手机导航" className="mobile-menu" role="menu">
            {visibleNavGroups.flatMap((group) =>
              group.items.map((item) => {
                const Icon = item.icon
                return (
                  <button
                    key={`${group.label}-${item.id}`}
                    className={activeView === item.id ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                    onClick={() => setActiveView(item.id)}
                    role="menuitem"
                    type="button"
                  >
                    <Icon aria-hidden="true" size={16} />
                    <span>{item.label}</span>
                  </button>
                )
              }),
            )}
            {APP_SWITCH_OPTIONS.map((option) => (
              <a
                aria-current={option.current ? 'page' : undefined}
                aria-label={`${option.label} ${option.description}`}
                className="mobile-menu__item"
                href={option.href}
                key={option.label}
                onClick={option.current ? (event) => event.preventDefault() : undefined}
                role="menuitem"
              >
                <span>{option.label}</span>
                <strong>{option.description}</strong>
              </a>
            ))}
            <button
              className="mobile-menu__item mobile-menu__item--logout"
              onClick={() => void logout()}
              role="menuitem"
              type="button"
            >
              <LogOut aria-hidden="true" size={16} />
              <span>退出</span>
            </button>
          </nav>
        ) : null}
      </header>
      <aside className="sidebar">
        <div className="brand-row">
          <div className="brand-block">
            <strong>Stoka</strong>
            <span>Supply Plan</span>
          </div>
          <button
            className="icon-button"
            type="button"
            title={sidebarCollapsed ? '展开导航' : '收起导航'}
            onClick={() => setSidebarCollapsed((value) => !value)}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
        <nav className="nav-list" aria-label="主导航">
          {visibleNavGroups.map((group) => (
            <section className="nav-group" key={group.label} aria-label={group.label}>
              <div className="nav-group-title">{group.label}</div>
              <div className="nav-group-items">
                {group.items.map((item) => {
                  const Icon = item.icon
                  return (
                    <button
                      key={item.id}
                      className={activeView === item.id ? 'nav-item nav-item--active' : 'nav-item'}
                      onClick={() => setActiveView(item.id)}
                      type="button"
                    >
                      <Icon size={17} />
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </div>
            </section>
          ))}
        </nav>
        <details className="sidebar-app-switch">
          <summary className="sidebar-app-switch__summary">
            <span aria-hidden="true" className="sidebar-app-switch__icon">
              <ArrowLeftRight size={15} />
            </span>
            <span className="sidebar-app-switch__label">切换软件</span>
            <ChevronDown aria-hidden="true" className="sidebar-app-switch__chevron" size={15} />
          </summary>
          <div className="sidebar-app-switch__menu">
            <a
              className="sidebar-app-switch__option"
              href="/stoka/"
              aria-current="page"
              onClick={(event) => event.preventDefault()}
            >
              <span className="sidebar-app-switch__option-name">Stoka</span>
              <span className="sidebar-app-switch__action">计划</span>
            </a>
            <a
              className="sidebar-app-switch__option"
              href="/formdesk/"
            >
              <span className="sidebar-app-switch__option-name">FormDesk</span>
              <span className="sidebar-app-switch__action">制单</span>
            </a>
            <a className="sidebar-app-switch__option" href="/passauth/">
              <span className="sidebar-app-switch__option-name">PassAuth</span>
              <span className="sidebar-app-switch__action">账号</span>
            </a>
          </div>
        </details>
        <div className="sidebar-footer">
          <div>
            <strong>{user.displayName}</strong>
            <span>{user.role}</span>
          </div>
          <button className="icon-button" onClick={() => void logout()} title="退出" type="button">
            <LogOut size={16} />
          </button>
        </div>
      </aside>
      <main className="main-area">{renderActiveView()}</main>
    </div>
  )
}

export function App() {
  const [user, setUser] = useState<User | null>(null)
  const [accessDeniedMessage, setAccessDeniedMessage] = useState('')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    requestJson<{ user: User | null }>('/api/me')
      .then((data) => {
        setUser(data.user)
        setAccessDeniedMessage('')
      })
      .catch((error) => {
        const status = requestErrorStatus(error)
        setUser(null)
        setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, 'Stoka access denied'))
      })
      .finally(() => setReady(true))
  }, [])

  if (!ready) {
    return <main className="loading-screen">Stoka</main>
  }

  if (accessDeniedMessage) {
    return <AccessDeniedPage message={accessDeniedMessage} />
  }

  if (!user) {
    return <PassAuthRedirectPage />
  }

  return <AppShell user={user} onLogout={() => {
    setAccessDeniedMessage('')
    setUser(null)
  }} />
}

export default App
