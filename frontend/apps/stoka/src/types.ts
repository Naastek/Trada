import type { PermissionDebugContext } from '@trada/shared/moduleAccess'
import type { PlanModel } from './planModel'

export const OWNED_WAREHOUSE_TYPE = '星双耀港口大仓'

export type User = {
  id: string
  authUserId?: string | null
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
  folio_record_id?: string | null
  product_code: string
  product_name: string
  folio_snapshot?: FolioBusinessSnapshot | null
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
  planning_enabled?: boolean
  planning_sort_order?: number | null
}

export type Customer = {
  id: string
  folio_record_id?: string | null
  customer_code: string
  customer_name: string
  planning_enabled?: boolean
  planning_sort_order?: number | null
}

export type WarehouseRow = {
  id: string
  folio_record_id?: string | null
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
  /** Original plan quantity still unfulfilled by this warehouse's posted orders. */
  remainingQtyTon?: string
  adjustedQtyTon?: string
  extraQtyTon?: string
  folioSnapshot?: FolioBusinessSnapshot | null
}

export type PlanLifecycleStatus = 'not_started' | 'in_progress' | 'superseded' | 'expired'
export type FolioBusinessSnapshot = { customerName?: string | null; productName?: string | null; warehouseName?: string | null; region?: string | null }

export type CustomerPlanRow = {
  id: string
  customerId: string
  productId: string
  planStartDate: string
  planEndDate: string
  totalQtyTon: string
  totalBoxQty: number
  /** Shared per-plan forecast ratio; never changes source quantities. */
  amplificationPct?: string
  amplificationRevision?: number
  source: string
  status: string
  feishuRecordId?: string | null
  lifecycleStatus?: PlanLifecycleStatus
  orderedQtyTon?: string
  createdBy: string | null
  createdAt: string
  updatedAt: string
  /** Labels frozen with the business fact; absent means legacy evidence is unavailable. */
  folioSnapshot?: FolioBusinessSnapshot | null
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

export type SaleContractRef = {
  allocationId: string
  folioContractId: string
  contractCode: string
  contractTitle: string | null
  allocatedOrderedBoxQty: number
  allocatedReceivedBoxQty: number | null
  allocationStatus: string
}

export type ActualPickupRow = {
  id: string
  batchCode?: string | null
  customerId: string
  warehouseId: string
  productId: string
  orderDate?: string | null
  pickupDate?: string | null
  shippingDate?: string | null
  arrivalDate: string | null
  warehouseDeductionDate?: string | null
  actualReceivedDate?: string | null
  pickupStatus?: 'pending_pickup' | 'picked_up'
  receiptStatus?: 'pending_receipt' | 'received' | 'partial_receipt' | 'partial_return' | 'rejected' | 'received_with_variance'
  attributionStatus?: string | null
  qtyTon: string
  boxQty: number
  orderedBoxQty?: number
  orderedQtyTon?: string | null
  outboundBoxQty?: number
  outboundQtyTon?: string | null
  receivedBoxQty?: number | null
  receivedQtyTon?: string | null
  shipToLocationName?: string | null
  destinationCity?: string | null
  saleContracts?: SaleContractRef[]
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
  folioSnapshot?: FolioBusinessSnapshot | null
}

export type ContractProgressDetail = {
  contractId: string
  contractCode: string
  title: string
  documentNature: string
  status: string
  effectiveDate: string | null
  expiryDate: string | null
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedQtyTon: number | null
  isFrameworkUnlimited: boolean
  cumulativeOrderedPendingPickupBoxQty: number
  cumulativeOrderedPendingPickupTon: string
  cumulativePickedUpInTransitBoxQty: number
  cumulativePickedUpInTransitTon: string
  cumulativeActualPickedUpBoxQty: number
  cumulativeActualPickedUpTon: string
  cumulativeReceivedBoxQty: number
  cumulativeReceivedTon: string
  remainingAvailableQty: number | null
  remainingAvailableTon: string | null
  periodOrderedBoxQty: number
  periodOrderedTon: string
  periodPickedUpBoxQty: number
  periodPickedUpTon: string
  periodReceivedBoxQty: number
  periodReceivedTon: string
}

export type CustomerOrderContractSummaryRow = {
  key: string
  customerId: string
  customerName: string
  productId: string
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  agreedQtyTon: string | null
  hasFrameworkContract: boolean
  contractCount: number
  contractRemainingTon: string | null
  periodOrderedBoxQty: number
  periodOrderedTon: string
  periodPendingPickupBoxQty: number
  periodPendingPickupTon: string
  periodPickedUpInTransitBoxQty: number
  periodPickedUpInTransitTon: string
  periodReceivedBoxQty: number
  periodReceivedTon: string
  periodVarianceBoxQty: number
  periodPlanTon: string
  planFulfillmentPct: number | null
  contracts: ContractProgressDetail[]
}

export type CustomerOrderOverviewRow = {
  id: string
  batchCode: string | null
  customerId: string
  customerName: string
  warehouseId: string
  warehouseName: string
  productId: string
  productName: string
  productSpec: string
  packageUnit: string
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  warehouseDeductionDate: string | null
  actualReceivedDate: string | null
  pickupStatus: 'pending_pickup' | 'picked_up'
  receiptStatus: 'pending_receipt' | 'received' | 'partial_receipt' | 'partial_return' | 'rejected' | 'received_with_variance'
  attributionStatus: string
  orderedBoxQty: number
  orderedQtyTon: string
  outboundBoxQty: number
  outboundQtyTon: string
  receivedBoxQty: number | null
  receivedQtyTon: string | null
  shipToLocationName: string | null
  destinationCity: string | null
  saleContracts: SaleContractRef[]
  coverageKnown: boolean
  coverageShortageQtyTon: string | null
  hasCoverageRisk: boolean
  source: 'pacta' | 'legacy_actual_pickups'
}

export type CustomerOrdersOverviewResponse = {
  period: { startDate: string; endDate: string }
  source: 'pacta' | 'legacy_actual_pickups'
  summary: {
    contractCount: number
    frameworkContractCount: number
    totalContractAgreedTon: string | null
    periodOrderedBoxQty: number
    periodOrderedTon: string
    periodPendingPickupBoxQty: number
    periodPendingPickupTon: string
    periodPickedUpInTransitBoxQty: number
    periodPickedUpInTransitTon: string
    periodReceivedBoxQty: number
    periodReceivedTon: string
    periodPlanTon: string
    orderCount: number
  }
  contractProgressRows: CustomerOrderContractSummaryRow[]
  orders: CustomerOrderOverviewRow[]
}

export type InventoryRow = {
  id: string
  warehouse_id: string
  product_id: string
  on_hand_qty_ton: string
  balance_date?: string | null
  update_source: string
  update_time: string
  status: string
  warehouse_name: string
  product_name: string
  folio_snapshot?: FolioBusinessSnapshot | null
}

export type ShipmentRow = {
  id: string
  snapshot_id: string
  product_id: string
  target_warehouse_id: string
  quantity_ton: string | number
  schedule_year: number
  schedule_week: number
  delay_days?: number
  available_date: string
  product_name: string
  warehouse_name: string
  /** Per-SKU transit source date; null means this mixed-date snapshot has no source for the SKU. */
  snapshot_date: string | null
  folio_snapshot?: FolioBusinessSnapshot | null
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
  /** 当前飞书库存事实；不再扣减已分配、冻结或安全库存。 */
  currentInventoryQtyTon: string | null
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
  /** 当前飞书库存事实之和；不再使用“可用库存”旧模型。 */
  currentInventoryQtyTon: string | null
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

export type AppData = {
  products: Product[]
  customers: Customer[]
  warehouses: WarehouseRow[]
  bindings: Binding[]
  parameters: ParameterRow[]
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
  customerPlans: [],
  actualPickups: [],
  inventories: [],
  shipments: [],
  backups: [],
  logs: [],
}
