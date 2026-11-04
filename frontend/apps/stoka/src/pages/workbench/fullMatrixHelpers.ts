import type { User } from '../../types'
import { displayDate, n } from '../../utils/format'
import type { MatrixAlertKind, FullMatrixPeriod, FullMatrixCell, FullMatrixRow, FullMatrixResponse } from './fullMatrixTypes'
import { addDays, hasForecastRiskInWindow, hasNegativeBalance } from './fullMatrixPresentation'

export function buildQuery(params: Record<string, string | string[] | boolean>) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      if (value.length) search.set(key, value.join(','))
      continue
    }
    if (typeof value === 'boolean') {
      if (value) search.set(key, 'true')
      continue
    }
    if (value) search.set(key, value)
  }
  return search.toString()
}

export function readMatrixAlertKind(): MatrixAlertKind | null {
  const value = new URLSearchParams(window.location.search).get('matrixAlert')
  return value === 'missing' || value === 'plan_risk' || value === 'critical' || value === 'risk' ? value : null
}

export function readMatrixAlertWindow() {
  const params = new URLSearchParams(window.location.search)
  const from = params.get('matrixAlertFrom')
  const to = params.get('matrixAlertTo')
  const grain = params.get('matrixAlertGrain')
  return from && to && grain === 'week' && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to
    ? { from, to, grain: 'week' as const }
    : null
}

export function readMatrixTarget() {
  const raw = new URLSearchParams(window.location.search).get('matrixTarget')
  if (!raw) return null
  try {
    const target = JSON.parse(raw) as Partial<{ rowKey: string; productId: string; warehouseId: string; periodKey: string }>
    return typeof target.rowKey === 'string' && typeof target.productId === 'string' && typeof target.warehouseId === 'string' && typeof target.periodKey === 'string' ? target : null
  } catch { return null }
}

export function validUrlCustomerIds(customers: Array<{ id: string }>) {
  const requested = new URLSearchParams(window.location.search).get('customerIds')
  if (!requested) return []
  const knownIds = new Set(customers.map((customer) => customer.id))
  return [...new Set(requested.split(',').map((id) => id.trim()).filter((id) => knownIds.has(id)))]
}

export function defaultMatrixCustomerIds(customers: Array<{ id: string }>, user?: User) {
  if (user?.defaultAllCustomers || user?.defaultCustomerIds === null) return []
  const knownIds = new Set(customers.map((customer) => customer.id))
  return [...new Set((user?.defaultCustomerIds ?? []).filter((id) => knownIds.has(id)))]
}

export function calculationVersionKey({ calculationRunId, asOf }: Pick<FullMatrixResponse, 'calculationRunId' | 'asOf'>) {
  return `${calculationRunId ?? 'none'}:${asOf ?? 'none'}`
}

export function cellContext(row: FullMatrixRow, cell: FullMatrixCell): FullMatrixContext {
  return {
    warehouseId: row.warehouseId,
    productId: row.productId,
    periodKey: cell.periodKey,
    from: cell.periodStart,
    to: cell.periodEnd,
    rowKey: row.rowKey,
  }
}

export function compareLowestBalance(left: FullMatrixRow, right: FullMatrixRow) {
  return (left.lowestProjectedBalanceQtyTon === null ? Infinity : n(left.lowestProjectedBalanceQtyTon))
    - (right.lowestProjectedBalanceQtyTon === null ? Infinity : n(right.lowestProjectedBalanceQtyTon))
}

export function stockoutDate(row: FullMatrixRow) {
  if (row.projectionAvailable === false) return null
  return row.earliestStockoutDate
    ?? Object.values(row.cells).flatMap((cell) => cell.intraPeriodStockoutDate ? [cell.intraPeriodStockoutDate] : []).sort()[0]
    ?? null
}

export function hasCompleteWindowCoverage(periods: FullMatrixPeriod[], window: { from: string; to: string }) {
  let cursor = window.from
  for (const period of [...periods].sort((left, right) => left.start.localeCompare(right.start))) {
    if (period.end < cursor || period.start > window.to) continue
    if (period.start > cursor) return false
    if (period.end >= cursor) cursor = addDays(period.end, 1)
    if (cursor > window.to) return true
  }
  return false
}

export function riskDateInWindow(row: FullMatrixRow, window: { from: string; to: string }) {
  const dates = Object.values(row.cells)
    .filter((cell) => hasForecastRiskInWindow(cell, window))
    .flatMap((cell) => cell.intraPeriodStockoutDate && cell.intraPeriodStockoutDate >= window.from && cell.intraPeriodStockoutDate <= window.to
      ? [cell.intraPeriodStockoutDate]
      : hasNegativeBalance(cell.projectedBalanceQtyTon) && cell.periodEnd >= window.from && cell.periodEnd <= window.to ? [cell.periodEnd] : [])
    .sort((left, right) => left.localeCompare(right))
  return dates[0] ?? null
}

export function compactDateSummary(dates: Array<string | null | undefined>) {
  const uniqueDates = [...new Set(dates.filter((date): date is string => Boolean(date)))]
    .sort((left, right) => left.localeCompare(right))
  if (uniqueDates.length === 0) return '—'
  if (uniqueDates.length <= 2) return uniqueDates.map((date) => displayDate(date)).join(' / ')
  return `${uniqueDates.slice(0, 2).map((date) => displayDate(date)).join(' / ')} 等 ${uniqueDates.length} 批`
}

export type SummaryDrawerState = {
  title: string
  description: string
  rows: FullMatrixRow[]
  cellForRow: (row: FullMatrixRow) => FullMatrixCell | null
  dateKind: 'risk' | 'stockout'
}


export type FullMatrixContext = {
  customerId?: string | null
  warehouseId?: string | null
  productId?: string | null
  periodKey?: string
  from?: string
  to?: string
  rowKey?: string
}

