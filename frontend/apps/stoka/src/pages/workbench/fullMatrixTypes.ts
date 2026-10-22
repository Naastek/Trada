import type { PlanProgress } from './PeriodPlanProgress'
import type { PlanModel } from '../../planModel'


export type MatrixStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'
export type MatrixCardStatus = 'ok' | 'risk' | 'critical' | 'missing' | 'pending'
export type MatrixAlertKind = 'missing' | 'plan_risk' | 'critical' | 'risk'

export type FullMatrixPeriod = {
  key: string
  label: string
  start: string
  end: string
}

export type FullMatrixInboundEvent = {
  date: string
  qtyTon: string
}

export type FullMatrixCell = {
  periodKey: string
  periodLabel: string
  periodStart: string
  periodEnd: string
  openingBalanceQtyTon: string | null
  inboundQtyTon: string | null
  inboundEvents?: FullMatrixInboundEvent[]
  intraPeriodLowestBalanceQtyTon?: string | null
  intraPeriodStockoutDate?: string | null
  intraPeriodStockoutGapQtyTon?: string | null
  customerOrderQtyTon: string
  actualPickupQtyTon: string
  plannedQtyTon: string
  bufferedPlannedQtyTon: string
  uncoveredPlannedQtyTon: string
  projectedDemandQtyTon: string
  shortageQtyTon: string
  openAlertCount: number
  alertRiskLevel: string | null
  riskLevel: string | null
  status: MatrixStatus
  netChangeQtyTon: string | null
  projectedBalanceQtyTon: string | null
  planProgress?: PlanProgress
  planRisk?: boolean | null
  orderOnlyProjectedBalanceQtyTon?: string | null
  orderOnlyStockoutDate?: string | null
  orderOnlyLowestBalanceQtyTon?: string | null
  runwayDays: number | null
  runwayCensored?: boolean
}

export type FullMatrixRow = {
  rowKey: string
  productId: string
  productCode: string
  productName: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  currentInventoryQtyTon: string
  dailyConsumptionQtyTon: string
  currentRunwayDays: number | null
  lowestProjectedBalanceQtyTon: string | null
  earliestRiskDate: string | null
  earliestStockoutDate?: string | null
  nearestRiskLevel: string | null
  hasRisk: boolean
  projectionAvailable?: boolean
  inventoryBalanceDate?: string | null
  cells: Record<string, FullMatrixCell>
}

export type FullMatrixResponse = {
  progressMonth?: string
  monthElapsedPct?: number
  isPersonalView?: boolean
  readOnly?: boolean
  from: string
  to: string
  grain: 'week' | 'day'
  planModel?: PlanModel
  planModelLabel?: string
  planPostingMode: PlanModel | 'linear' | 'plan_start_date'
  calculationRunId: string | null
  asOf: string | null
  calculationFreshness?: { status: 'stale' | 'current' | 'missing'; message: string | null }
  transitSnapshotAvailable?: boolean
  periods: FullMatrixPeriod[]
  summary: {
    comboCount: number
    totalRowCount: number
    riskComboCount: number
    p0p1ComboCount: number
    openAlertCount: number
    lowestProjectedBalanceQtyTon: string | null
    earliestStockoutDate: string | null
  }
  rows: FullMatrixRow[]
  truncated: boolean
  totalRowCount: number
}

export type FullMatrixDetailOrder = {
  id: string
  customerId: string
  customerName: string
  outboundDate: string
  qtyTon: string
  boxQty: number
  status: string
  source: string
  remark: string | null
  createdAt: string
}

export type FullMatrixDetailPlan = {
  splitId: string
  planId: string
  planModel?: PlanModel
  customerId: string
  customerName?: string
  warehouseId: string
  productId: string
  planStartDate: string
  planEndDate: string
  lifecycleStatus: string
  remainingStartDate: string
  remainingEndDate: string
  periodStart: string
  periodEnd: string
  periodPlannedQtyTon: string
  periodBufferedQtyTon: string
  splitQtyTon: string
  bufferedQtyTon: string
}

export type FullMatrixDetailInventory = {
  id: string
  onHandQtyTon: string
  balanceDate: string | null
  updateSource: string
  updateTime: string
  status: string
}

export type FullMatrixDetailShipment = {
  id: string
  shipmentCode: string
  inboundDate: string
  quantityTon: string
  eta: string | null
  expectedWarehouseDate: string | null
  expectedAvailableDate: string
  status: string
  remark: string | null
  updatedAt: string
}

export type FullMatrixDetailResponse = {
  context: {
    customerId: string | null
    customerIds?: string[]
    productId: string
    warehouseId: string
    from: string
    to: string
    today: string
    planModel?: PlanModel
    planModelLabel?: string
  }
  orders: FullMatrixDetailOrder[]
  plans: FullMatrixDetailPlan[]
  inventories: FullMatrixDetailInventory[]
  shipments: FullMatrixDetailShipment[]
}
