import { addDays, dateOnly, daysBetween, endOfIsoWeek, getIsoWeek, startOfIsoWeek } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { toFixedTon } from '../../shared/numbers.js'
import {
  type CellAccumulator,
  type RiskLevel
} from './inspectionMatrixModel.js'

export type FullMatrixGrain = 'week' | 'day'

export type FullMatrixPeriod = {
  key: string
  label: string
  start: string
  end: string
  isoYear?: number
  isoWeek?: number
}

export type RowMeta = {
  productId: string
  productCode: string
  productName: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
}

export type RowAccumulator = RowMeta & {
  rowKey: string
  currentInventoryQty: number
  inventoryBalanceDate: string | null
  projectionAvailable: boolean
  dailyConsumptionQty: number
  cells: Record<string, CellAccumulator>
  dailyInboundQty: Map<string, number>
  dailyDemandQty: Map<string, number>
  dailyOrderQty: Map<string, number>
  dailyPlanQty: Map<string, number>
  dailyBufferedPlanQty: Map<string, number>
  lowestProjectedBalanceQty: number
  earliestRiskDate: string | null
  nearestRiskLevel: RiskLevel | null
  hasRisk: boolean
}

export type MatrixUrgencyRank = 0 | 1 | 2 | 3 | 4

export function urgencyRankForMatrixCell(
  row: RowAccumulator,
  cell: CellAccumulator,
  transitSnapshotAvailable: boolean,
): MatrixUrgencyRank {
  // The card can expose a same-day physical balance while its forecast is
  // unavailable. That fact must not make an unknown projection sort as safe.
  if (!row.projectionAvailable || !transitSnapshotAvailable || !Number.isFinite(cell.projectedBalanceQty)) return 3
  if (cell.status === 'missing') return 0
  if (cell.status === 'critical') return 1
  if (cell.status === 'warning' || cell.status === 'risk') return 2
  return 4
}

export function sortMatrixRowsByUrgency(
  rows: RowAccumulator[],
  periods: FullMatrixPeriod[],
  transitSnapshotAvailable: boolean,
  from: string,
) {
  // Each warehouse/SKU is independent. First compare the most severe status
  // reached in the selected window, then when it is first reached. Warehouse
  // grouping and weekly card boundaries must not hide an earlier stockout.
  const indexedRows = rows.map((row, index) => {
    let rank: MatrixUrgencyRank = 4
    let firstDate: string | null = null
    for (const period of periods) {
      const cell = row.cells[period.key]
      const cellRank = urgencyRankForMatrixCell(row, cell, transitSnapshotAvailable)
      const periodStart = period.start < from ? from : period.start
      const date = cellRank === 0 ? cell.intraPeriodStockoutDate ?? periodStart : periodStart
      if (cellRank < rank || (cellRank === rank && (firstDate === null || date < firstDate))) {
        rank = cellRank
        firstDate = date
      }
    }
    return { row, index, rank, firstDate }
  })
  return indexedRows.sort((left, right) =>
    left.rank - right.rank
      || (left.firstDate ?? '').localeCompare(right.firstDate ?? '')
      || left.index - right.index,
  ).map(({ row }) => row)
}

export function buildFullMatrixPeriods(from: string, to: string, grain: FullMatrixGrain): FullMatrixPeriod[] {
  const totalDays = daysBetween(from, to)
  if (totalDays < 0) {
    badRequest('结束日期不能早于开始日期')
  }

  if (grain === 'day') {
    if (totalDays > 91) {
      badRequest('按日检视时间段不能超过 92 天')
    }
    return Array.from({ length: totalDays + 1 }, (_, index) => {
      const day = addDays(from, index)
      return { key: day, label: `${day.slice(5, 7)}/${day.slice(8, 10)}`, start: day, end: day }
    })
  }

  const periods: FullMatrixPeriod[] = []
  for (let cursor = startOfIsoWeek(from); cursor <= to; cursor = addDays(cursor, 7)) {
    const end = endOfIsoWeek(cursor)
    const { isoYear, isoWeek } = getIsoWeek(cursor)
    periods.push({
      key: cursor,
      label: `W${isoWeek} ${cursor.slice(5)}~${end.slice(5)}`,
      start: cursor,
      end,
      isoYear,
      isoWeek,
    })
  }
  if (periods.length > 13) {
    badRequest('按周检视时间段不能超过 13 周')
  }
  return periods
}

export function periodKeyForDate(date: unknown, periods: FullMatrixPeriod[]) {
  const value = dateOnly(date)
  return periods.find((period) => value >= period.start && value <= period.end)?.key ?? null
}

export function publicCell(
  cell: CellAccumulator,
  period: FullMatrixPeriod,
  projectionAvailable = true,
  inboundAvailable = true,
  inventoryBalanceDate: string | null = null,
) {
  // A day-grain cell exactly on D is a recorded end-of-day physical fact.
  // It remains displayable when future inbound is unknown, but it is not
  // evidence of that day's opening balance and cannot make D+1 a projection.
  const isInventoryBaselineDay = Boolean(
    inventoryBalanceDate
      && period.start === inventoryBalanceDate
      && period.end === inventoryBalanceDate,
  )
  const projectedBalanceAvailable = projectionAvailable || isInventoryBaselineDay
  return {
    periodKey: period.key,
    periodLabel: period.label,
    periodStart: period.start,
    periodEnd: period.end,
    openingBalanceQtyTon: projectionAvailable && !isInventoryBaselineDay ? toFixedTon(cell.openingBalanceQty) : null,
    inboundQtyTon: inboundAvailable ? toFixedTon(cell.inboundQty) : null,
    inboundEvents: [...cell.inboundEvents.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, qty]) => ({ date, qtyTon: toFixedTon(qty) })),
    intraPeriodLowestBalanceQtyTon: projectionAvailable ? toFixedTon(cell.intraPeriodLowestBalanceQty) : null,
    intraPeriodStockoutDate: projectionAvailable ? cell.intraPeriodStockoutDate : null,
    intraPeriodStockoutGapQtyTon: projectionAvailable ? toFixedTon(cell.intraPeriodStockoutGapQty) : null,
    orderOnlyProjectedBalanceQtyTon: projectionAvailable ? toFixedTon(cell.orderOnlyProjectedBalanceQty) : null,
    orderOnlyLowestBalanceQtyTon: projectionAvailable ? toFixedTon(cell.orderOnlyLowestBalanceQty) : null,
    orderOnlyStockoutDate: projectionAvailable ? cell.orderOnlyStockoutDate : null,
    planRisk: projectionAvailable ? cell.planRisk : null,
    riskEventStarts: projectionAvailable ? cell.riskEventStarts : [],
    customerOrderQtyTon: toFixedTon(cell.customerOrderQty),
    actualPickupQtyTon: toFixedTon(cell.customerOrderQty),
    plannedQtyTon: toFixedTon(cell.plannedQty),
    bufferedPlannedQtyTon: toFixedTon(cell.bufferedPlannedQty),
    uncoveredPlannedQtyTon: toFixedTon(cell.uncoveredPlannedQty),
    projectedDemandQtyTon: toFixedTon(cell.projectedDemandQty),
    shortageQtyTon: toFixedTon(cell.shortageQty),
    openAlertCount: cell.openAlertCount,
    alertRiskLevel: cell.alertRiskLevel,
    riskLevel: projectionAvailable ? cell.riskLevel : null,
    status: projectionAvailable ? cell.status : 'none',
    netChangeQtyTon: inboundAvailable ? toFixedTon(cell.inboundQty - cell.projectedDemandQty) : null,
    projectedBalanceQtyTon: projectedBalanceAvailable ? toFixedTon(cell.projectedBalanceQty) : null,
    runwayDays: projectionAvailable && cell.runwayDays !== null ? Number(cell.runwayDays.toFixed(1)) : null,
    runwayCensored: projectionAvailable && cell.runwayCensored,
  }
}
