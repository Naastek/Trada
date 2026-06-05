import type { PermissionDebugContext } from '@trada/shared/moduleAccess'

export const OWNED_WAREHOUSE_TYPE = '星双耀港口大仓'
export const LEGACY_OWNED_WAREHOUSE_TYPE = '星双耀大仓'

export type User = {
  id: string
  username: string
  displayName: string
  role: string
  permissionDebug?: PermissionDebugContext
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

export type ParameterRow = {
  key: string
  value_json: unknown
  label: string
  category: string
  updated_at: string
}

export type CustomerPlanSplitRow = {
  id: string
  planId: string
  customerId: string
  productId: string
  mappedWarehouseId: string
  warehouseId: string
  splitQtyTon: string
  splitBoxQty: number
  bufferedQtyTon: string
  bufferedBoxQty: number
  bufferExtraQtyTon: string
}

export type CustomerPlanRow = {
  id: string
  customerId: string
  productId: string
  planStartDate: string
  planEndDate: string
  totalQtyTon: string
  totalBoxQty: number
  planningBufferPct: string
  totalBufferedQtyTon: string
  totalBufferExtraQtyTon: string
  source: string
  status: string
  createdBy: string | null
  createdAt: string
  updatedAt: string
  splits: CustomerPlanSplitRow[]
}

export type CustomerPlanSplitTemplateLineRow = {
  id: string
  templateId: string
  customerId: string
  warehouseId: string
  warehouseName?: string
  splitRatioPct: string
}

export type CustomerPlanSplitTemplateRow = {
  id: string
  customerId: string
  templateName: string
  seasonLabel: string | null
  status: string
  createdBy: string | null
  createdAt: string
  updatedAt: string
  lines: CustomerPlanSplitTemplateLineRow[]
}

export type ActualPickupRow = {
  id: string
  customerId: string
  warehouseId: string
  productId: string
  outboundDate: string
  qtyTon: string
  boxQty: number
  status: string
  isExpired?: boolean
  source: string
  createdBy: string | null
  createdAt: string
  cancelledBy: string | null
  cancelledAt: string | null
  remark: string | null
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
  balance_date?: string | null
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
  arrival_delay_days: number
  customs_days: number
  customs_inspection_days: number
  ciq_days: number
  expected_arrival_date: string | null
  expected_customs_complete_date: string | null
  expected_customs_inspection_complete_date: string | null
  expected_ciq_certification_date: string | null
  expected_warehouse_date: string | null
  port_to_warehouse_days: number
  expected_available_date: string
  inventory_reminder_notified_at: string | null
  inventory_reminder_notified_by: string | null
  status: string
  remark: string | null
  updated_at: string
  product_name: string
  warehouse_name: string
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
  warehouses: WarehouseRow[]
  bindings: Binding[]
  parameters: ParameterRow[]
  planSplitTemplates: CustomerPlanSplitTemplateRow[]
  customerPlans: CustomerPlanRow[]
  actualPickups: ActualPickupRow[]
  inventories: InventoryRow[]
  shipments: ShipmentRow[]
  backups: BackupRow[]
  logs: OperationLogRow[]
}

export const emptyData: AppData = {
  products: [],
  customers: [],
  warehouses: [],
  bindings: [],
  parameters: [],
  planSplitTemplates: [],
  customerPlans: [],
  actualPickups: [],
  inventories: [],
  shipments: [],
  backups: [],
  logs: [],
}
