import type { PermissionDebugContext } from '@trada/shared/moduleAccess'
import type { PlanModel } from './planModel'

export const OWNED_WAREHOUSE_TYPE = '星双耀港口大仓'

export type User = {
  id: string
  username: string
  displayName: string
  role: string
  isPlatformAdmin?: boolean
  roleLabel?: string
  customerScope?: {
    restricted: boolean
    customerIds: string[]
    customers?: Array<{ customerId: string; customerName: string }>
  }
  defaultCustomerId?: string | null
  defaultAllCustomers?: boolean
  /** Ordered, self-declared responsibilities; never an access grant. */
  responsibleCustomerIds?: string[]
  /** null retains legacy single-customer behavior until the unified preferences are saved. */
  defaultCustomerIds?: string[] | null
  defaultPlanModel?: PlanModel
  defaultManagedCustomerIds?: string[]
  defaultManagedCustomers?: Array<{ customerId: string; customerName: string }>
  modulePermissions?: {
    mode?: string
    role?: string
    locked?: boolean
    permissions?: Array<{ label: string; access: string }>
    defaultPermissionKeys?: string[]
    overrides?: { allow: string[]; deny: string[] }
    effectivePermissionKeys?: string[]
  }
  permissionDebug?: PermissionDebugContext
}

export type Product = {
  id: string
  product_code: string
  product_name: string
  product_family: string
  specification: string
  /** 包装单位；旧产品未返回时按“箱”兼容。 */
  package_unit?: string
  package_quantity?: string | null
  measure_unit?: string
  specification_notes?: string
  /** 待配置资料不进入库存、计划、订单等业务计算。 */
  storage_state?: 'ready' | 'pending'
  box_weight_kg: string | null
  box_conversion_rate: string | null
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
  substitute_product_ids?: string[]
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
  /** Original, unamplified future tail after this warehouse's order takeover. */
  remainingQtyTon?: string
  adjustedQtyTon?: string
  extraQtyTon?: string
  bufferedQtyTon: string
  bufferedBoxQty: number
  bufferExtraQtyTon: string
}

export type PlanLifecycleStatus = 'not_started' | 'in_progress' | 'superseded' | 'expired'

export type CustomerPlanRow = {
  id: string
  customerId: string
  productId: string
  planStartDate: string
  planEndDate: string
  totalQtyTon: string
  totalBoxQty: number
  planningBufferPct: string
  /** Shared per-plan forecast ratio; never changes source quantities. */
  amplificationPct?: string
  amplificationRevision?: number
  totalBufferedQtyTon: string
  totalBufferExtraQtyTon: string
  source: string
  status: string
  feishuRecordId?: string | null
  lifecycleStatus?: PlanLifecycleStatus
  orderHorizon?: string | null
  orderedQtyTon?: string
  orderFillRatePct?: number | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  splits: CustomerPlanSplitRow[]
}

export type ForecastWarning = {
  planId: string
  affectedPlanIds?: string[]
  customerId: string
  customerName: string
  warehouseId: string
  warehouseName: string
  productId: string
  productName: string
  productFamily: string
  riskLevel: string
  shortageDate: string | null
  latestWarehouseDate: string | null
  requiredQtyTon: string
  allocatedQtyTon: string
  shortageQtyTon: string
  suggestedProductIds: string[]
  suggestedAction: string
}

export type CustomerPlanSaveResponse = {
  row: CustomerPlanRow
  calculation?: { calculationRunId: string }
  forecastWarnings?: ForecastWarning[]
}

export type CustomerPlanBulkSaveResponse = {
  rows: CustomerPlanRow[]
  updatedCount: number
  calculation?: { calculationRunId: string }
  forecastWarnings?: ForecastWarning[]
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
  coverageKnown?: boolean
  coverageShortageQtyTon?: string | null
  hasCoverageRisk?: boolean
  source: string
  feishuRecordId?: string | null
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
  snapshot_id: string
  product_id: string
  target_warehouse_id: string
  quantity_ton: string | number
  schedule_year: number
  schedule_week: number
  available_date: string
  product_name: string
  warehouse_name: string
  /** Per-SKU transit source date; null means this mixed-date snapshot has no source for the SKU. */
  snapshot_date: string | null
}

export type WarehouseInventoryCustomer = {
  customerId: string
  customerName: string
}

export type WarehouseInventoryDemandCustomer = WarehouseInventoryCustomer & {
  requiredQtyTon: string
  allocatedQtyTon: string
  shortageQtyTon: string
  nearestShortageDate: string | null
  acceptedProductIds: string[]
}

export type WarehouseInventoryRow = {
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  productId: string
  productCode: string
  productName: string
  productFamily: string
  currentOnHandQtyTon: string
  currentAvailableQtyTon: string
  currentAllocatedQtyTon: string
  frozenQtyTon: string
  safetyStockQtyTon: string
  futureInboundQtyTon: string
  currentShortageQtyTon: string
  futureShortageQtyTon: string
  nearestShortageDate: string | null
  nearestShortageCustomerId: string | null
  nearestShortageCustomerName: string | null
  riskLevel: 'critical' | 'warning' | 'unknown' | 'ok'
  forecastKnown: boolean
  acceptedCustomers: WarehouseInventoryCustomer[]
  demandCustomers: WarehouseInventoryDemandCustomer[]
  suggestedAction: string
}

export type WarehouseInventorySummary = {
  currentShortageCount: number
  futureShortageCount: number
  unknownCount?: number
  okCount: number
  currentShortageQtyTon: string
  futureShortageQtyTon: string
  earliestShortageDate: string | null
  affectedCustomerCount: number
}

export type WarehouseInventoryPoolRow = {
  id: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  productFamily: string
  productIds: string[]
  productLabels: string[]
  acceptedCoverageProductIds: string[]
  acceptedCoverageProductLabels: string[]
  currentAvailableQtyTon: string
  futureInboundQtyTon: string
  currentShortageQtyTon: string
  futureShortageQtyTon: string
  nearestShortageDate: string | null
  riskLevel: 'critical' | 'warning' | 'unknown' | 'ok'
  forecastKnown: boolean
  acceptedCustomers: WarehouseInventoryCustomer[]
  demandCustomers: WarehouseInventoryDemandCustomer[]
  demandCustomerCount: number
  affectedCustomerCount: number
  skuRows: WarehouseInventoryRow[]
  suggestedAction: string
}

export type WarehouseInventoryOverview = {
  today: string
  horizonEnd: string
  planModel?: PlanModel
  planModelLabel?: string
  transitSnapshotAvailable: boolean
  summary: WarehouseInventorySummary
  pools: WarehouseInventoryPoolRow[]
  rows: WarehouseInventoryRow[]
}

export type WarehouseInventoryHistoryPoint = {
  id: string
  kind: 'confirmed' | 'expected'
  source: string
  sourceLabel: string
  happenedAt: string
  effectiveDate: string
  qtyTon: string
  balanceQtyTon?: string | null
  shipmentId?: string | null
  shipmentCode?: string | null
  operatorId?: string | null
  reason?: string | null
}

export type WarehouseInventoryHistory = {
  warehouseId: string
  warehouseName: string
  productId: string
  productName: string
  points: WarehouseInventoryHistoryPoint[]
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
  old_value?: unknown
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
