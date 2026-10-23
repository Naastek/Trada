import { addDays, daysBetween, isDateOnly } from '../../shared/dates.js'
import type { PlanSupplyInputRow } from '../customerPlan/customerPlanService.js'

export type MatrixStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'
export type RiskLevel = 'P0' | 'P1' | 'P2' | 'P3'
export type CellAccumulator = {
  openingBalanceQty: number
  inboundQty: number
  inboundEvents: Map<string, number>
  customerOrderQty: number
  plannedQty: number
  bufferedPlannedQty: number
  uncoveredPlannedQty: number
  projectedDemandQty: number
  shortageQty: number
  projectedBalanceQty: number
  intraPeriodLowestBalanceQty: number
  intraPeriodStockoutDate: string | null
  intraPeriodStockoutGapQty: number
  orderOnlyProjectedBalanceQty: number
  orderOnlyLowestBalanceQty: number
  orderOnlyStockoutDate: string | null
  planRisk: boolean
  /** Continuous negative-balance episodes touched by this card, or the next
   * episode responsible for its runway warning. Dates are scoped to this view. */
  riskEventStarts: string[]
  openAlertCount: number
  alertRiskLevel: RiskLevel | null
  shortageRiskLevel: RiskLevel | null
  riskLevel: RiskLevel | null
  runwayDays: number | null
  runwayCensored: boolean
  status: MatrixStatus
}

export const riskRank: Record<RiskLevel, number> = { P0: 0, P1: 1, P2: 2, P3: 3 }

export function hasUsableInventoryBaselineDate(balanceDate: string | null | undefined, today: string) {
  return Boolean(
    balanceDate
      && isDateOnly(balanceDate)
      && balanceDate <= today
      && daysBetween(balanceDate, today) <= 366,
  )
}

// The current inventory balance is the end-of-day fact for its own warehouse
// and SKU.  Apply D+1 before expanding a plan so weekly expansion can retain
// the remaining days of D's ISO week instead of dropping the entire week.
export function clipPlanRowsToInventoryBaselines(
  rows: PlanSupplyInputRow[],
  balanceDates: ReadonlyMap<string, string | null>,
  today: string,
) {
  return rows.map((row) => {
    const balanceDate = balanceDates.get(`${row.warehouseId}::${row.productId}`)
    if (!hasUsableInventoryBaselineDate(balanceDate, today) || !row.remainingStartDate || !row.remainingEndDate) {
      return row
    }
    const remainingStartDate = addDays(balanceDate!, 1) > row.remainingStartDate
      ? addDays(balanceDate!, 1)
      : row.remainingStartDate
    return remainingStartDate > row.remainingEndDate
      ? { ...row, remainingStartDate: null, remainingEndDate: null }
      : { ...row, remainingStartDate }
  })
}

export function emptyCell(): CellAccumulator {
  return {
    openingBalanceQty: 0,
    inboundQty: 0,
    inboundEvents: new Map(),
    customerOrderQty: 0,
    plannedQty: 0,
    bufferedPlannedQty: 0,
    uncoveredPlannedQty: 0,
    projectedDemandQty: 0,
    shortageQty: 0,
    projectedBalanceQty: 0,
    intraPeriodLowestBalanceQty: 0,
    intraPeriodStockoutDate: null,
    intraPeriodStockoutGapQty: 0,
    orderOnlyProjectedBalanceQty: 0,
    orderOnlyLowestBalanceQty: 0,
    orderOnlyStockoutDate: null,
    planRisk: false,
    riskEventStarts: [],
    openAlertCount: 0,
    alertRiskLevel: null,
    shortageRiskLevel: null,
    riskLevel: null,
    runwayDays: null,
    runwayCensored: false,
    status: 'none',
  }
}

export function normalizeRiskLevel(value: unknown): RiskLevel | null {
  if (value === 'P0' || value === 'P1' || value === 'P2' || value === 'P3') return value
  return null
}

export function minRiskLevel(left: RiskLevel | null, right: RiskLevel | null): RiskLevel | null {
  if (!left) return right
  if (!right) return left
  return riskRank[left] <= riskRank[right] ? left : right
}

export function statusFromCell(cell: CellAccumulator): MatrixStatus {
  // 期末余量为负即断供，优先级最高，保持与汇总“最早断货”口径一致；
  // 周期内任一日透支（如出库日早于到货日）同样按断供处理
  if (cell.projectedBalanceQty < 0 || cell.intraPeriodStockoutDate) return 'missing'
  // Stockout color is a forecast result, never a saved alert/work-item status.
  // In particular, overstock and historical shortage records cannot create a
  // stockout that is absent from the current daily supply/demand projection.
  if (cell.runwayDays !== null && !cell.runwayCensored) {
    return cell.runwayDays <= 0 ? 'missing'
      : cell.runwayDays <= 7 ? 'critical'
        : cell.runwayDays <= 14 ? 'risk'
          : cell.runwayDays <= 30 ? 'warning' : 'covered'
  }
  return cell.plannedQty > 0 || cell.customerOrderQty > 0 || cell.inboundQty > 0 ? 'covered' : 'none'
}

export function forecastRiskLevel(status: MatrixStatus): RiskLevel | null {
  if (status === 'missing' || status === 'critical') return 'P1'
  if (status === 'risk') return 'P2'
  if (status === 'warning') return 'P3'
  return null
}

export const MATRIX_ALERT_KINDS = ['missing', 'plan_risk', 'critical', 'risk'] as const
export type MatrixAlertKind = typeof MATRIX_ALERT_KINDS[number]

export function matchesMatrixAlert(cell: Pick<CellAccumulator, 'status' | 'planRisk'>, kind: MatrixAlertKind) {
  return kind === 'plan_risk' ? cell.planRisk : kind === 'risk'
    ? cell.status === 'risk' || cell.status === 'warning' : cell.status === kind
}
