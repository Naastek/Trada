/** Stoka-owned read-only inspection contract. No persistence or cross-App business state. */
export type TableScalar = string | number | boolean | null
export type TableValue = TableScalar | string[]
export type SupplyDemandPeriod = { key: string; label: string; start: string; end: string }
export type SupplyDemandMode = 'horizon' | 'day' | 'week' | 'month' | 'custom'
export type SupplyDemandLayout = 'wide' | 'long'
export type SupplyDemandStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'
export type SupplyDemandRule = {
  kind: 'rule'
  field: string
  op: 'eq' | 'neq' | 'contains' | 'in' | 'not_in' | 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'empty' | 'not_empty'
  value?: TableScalar | TableScalar[]
}
export type SupplyDemandFilter = SupplyDemandRule | {
  kind: 'group'; logic: 'and' | 'or'; children: SupplyDemandFilter[]
}
export type SupplyDemandSort = { field: string; direction: 'asc' | 'desc' }
export type SupplyDemandQuery = {
  planModel: 'iso_week_linear' | 'daily_linear'
  from: string
  to: string
  mode: SupplyDemandMode
  horizonEnds: number[]
  customEnds: string[]
  layout: SupplyDemandLayout
  customerIds: string[]
  productIds: string[]
  warehouseIds: string[]
  includeEmpty: boolean
  filter: SupplyDemandFilter | null
  periodFilter: {
    quantifier: 'any' | 'all' | 'specific'
    periodKey?: string
    samePeriod: boolean
    filter: SupplyDemandFilter
  } | null
  sort: SupplyDemandSort[]
  groupBy: string[]
  groupSort: SupplyDemandSort[]
  pageSize: number
  queryId?: string
  cursor?: string
}
export type SupplyDemandCell = {
  isInventoryBaseline?: boolean
  openingBalanceQtyTon: number | null
  customerOrderQtyTon: number
  uncoveredPlannedQtyTon: number
  projectedDemandQtyTon: number
  inboundQtyTon: number
  projectedBalanceQtyTon: number | null
  intraPeriodLowestBalanceQtyTon: number | null
  intraPeriodStockoutDate: string | null
  intraPeriodStockoutGapQtyTon: number | null
  status: SupplyDemandStatus
  openAlertCount: number
  alertTypes: string[]
  alertRiskLevel: string | null
  alertIds: string[]
}
export type SupplyDemandRow = {
  rowKey: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  productId: string
  productCode: string
  productName: string
  productFamily: string | null
  specification: string | null
  unit: string
  onHandQtyTon: number | null
  allocatedQtyTon: number | null
  frozenQtyTon: number | null
  currentInventoryQtyTon: number | null
  projectedCurrentInventoryQtyTon: number | null
  balanceDate: string | null
  balanceDateTo: string | null
  inventoryEffectiveDate: string | null
  projectionStartDate: string | null
  replayedUntil: string | null
  forecastUnavailableReason: string | null
  updateSource: string[]
  inventoryUpdatedAt: string | null
  dailyConsumptionQtyTon: number | null
  consumptionSource: 'actual_pickups' | 'allocations' | 'none' | 'missing'
  consumptionLookbackDays: number
  consumptionBaseDate: string
  currentRunwayDays: number | null
  currentProjectedRunwayDays: number | null
  dataStatus: 'complete' | 'missing' | 'no_records' | 'mixed_dates' | 'dated'
  earliestRiskDate: string | null
  earliestStockoutDate: string | null
  lowestProjectedBalanceQtyTon: number | null
  openAlertCount: number
  alertTypes: string[]
  alertStatuses: string[]
  nearestRiskLevel: string | null
  hasRisk: boolean
  hasDemand: boolean
  hasInbound: boolean
  undatedAlertCount: number
  alertIds: string[]
  cells: Record<string, SupplyDemandCell>
}
export type SupplyDemandAlert = {
  id: string; rowKey: string; type: string; riskLevel: string | null; status: string
  affectedDate: string | null; qtyTon: number | null; reason: string; suggestedAction: string
  customerId: string | null; customerName: string | null; owner: string | null
  calculationRunId: string | null
}
export type SupplyDemandSource = {
  id: string; kind: 'inventory' | 'order' | 'plan' | 'inbound'; rowKey: string
  date: string | null; endDate?: string | null; label: string
  customerId?: string | null; customerName?: string | null
  qtyTon: number | null
  /** Additive dated contributions used by the same forecast. Detail filters by selected period. */
  contributions?: Array<{ date: string; qtyTon: number }>
  facts: Array<{ label: string; value: TableScalar }>
}
export type SupplyDemandDataset = {
  businessDate: string; readAt: string; planModel: string
  isPersonalView?: boolean; readOnly?: boolean
  calculationFreshness: { status: 'stale' | 'current' | 'missing'; message: string | null }
  calculationRunId: string | null; calculatedAt: string | null
  periods: SupplyDemandPeriod[]; rows: SupplyDemandRow[]
  alerts: SupplyDemandAlert[]; sources: SupplyDemandSource[]
}
export type SupplyDemandField = {
  key: string; label: string; kind: 'text' | 'number' | 'date' | 'enum' | 'boolean'
  group: string; periodKey?: string; unit?: string; options?: Array<{ value: string; label: string }>
  identity?: boolean; additive?: boolean
}
export type SupplyDemandItem = {
  key: string; rowKey: string; periodKey: string | null
  values: Record<string, TableValue>; groupPath: string[]
}
export type SupplyDemandSummary = {
  comboCount: number; recordCount: number; riskComboCount: number; stockoutComboCount: number
  openAlertCount: number; undatedAlertCount: number; earliestStockoutDate: string | null
  lowestBalanceQtyTon: number | null
  totals: Record<string, number | null>
}
export type SupplyDemandGroup = {
  key: string; parentKey: string | null; depth: number; field: string; label: string
  path: string[]; summary: SupplyDemandSummary
}
export type SupplyDemandResponse = {
  queryId: string; expiresAt: string; businessDate: string; readAt: string; planModel: string
  isPersonalView?: boolean; readOnly?: boolean
  calculationFreshness: SupplyDemandDataset['calculationFreshness']
  calculationRunId: string | null; calculatedAt: string | null
  query: SupplyDemandQuery; periods: SupplyDemandPeriod[]; fields: SupplyDemandField[]
  items: SupplyDemandItem[]; groups: SupplyDemandGroup[]; summary: SupplyDemandSummary
  totalRecords: number; page: number; pageCount: number; nextCursor: string | null; previousCursor: string | null
}
