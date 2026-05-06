export const OWNED_WAREHOUSE_TYPE = '星双耀港口大仓'
export const LEGACY_OWNED_WAREHOUSE_TYPE = '星双耀大仓'

export type User = {
  id: string
  username: string
  displayName: string
  role: string
}

export type ThemeMode = 'sage' | 'blue' | 'clay'

export const themeModes: readonly ThemeMode[] = ['sage', 'blue', 'clay']
export const defaultThemeMode: ThemeMode = 'sage'
export const themeStoragePrefix = 'stoka-theme:'
export const legacyThemeStorageKey = 'stoka:theme'

export type Product = {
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

export type Customer = {
  id: string
  customer_code: string
  customer_name: string
  demand_mode: string
  default_forecast_method: string | null
}

export type CustomerDc = {
  id: string
  customer_id: string
  dc_code: string
  dc_name: string
  region: string
  safety_stock_ratio: string
  demand_split_ratio: string
  status: string
}

export type WarehouseRow = {
  id: string
  warehouse_code: string
  warehouse_name: string
  port_name: string
  region: string
  warehouse_type: string
  status: string
}

export type Binding = {
  id: string
  product_id: string
  customer_id: string
}

export type RouteRow = {
  id: string
  customer_id: string
  dc_id: string
  warehouse_id: string
  route_role: string
  priority: number
  transport_days: number
  status: string
}

export type ParameterRow = {
  key: string
  value_json: unknown
  label: string
  category: string
  updated_at: string
}

export type DemandRow = {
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

export type EffectiveDemandRow = {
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

export type InventoryRow = {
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

export type ShipmentRow = {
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

export type AllocationRow = {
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

export type ShortageRow = {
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

export type AlertRow = {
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

export type QuotaRow = {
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

export type ResultRow = {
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

export type BackupRow = {
  id: string
  file_name: string
  file_size_bytes: string
  backup_type: string
  status: string
  created_at: string
  completed_at: string | null
  message: string | null
}

export type OperationLogRow = {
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

export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function operationActorLabel(row: OperationLogRow): string {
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

export type AppData = {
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

export const emptyData: AppData = {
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
