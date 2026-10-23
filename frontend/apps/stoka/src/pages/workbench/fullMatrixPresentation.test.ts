import { describe, expect, it } from 'vitest'
import type { FullMatrixCell, FullMatrixPeriod, FullMatrixRow } from './fullMatrixTypes'
import {
  addDays, addMonths, alertMatchesCell, cardStatus, compactDateRange, compactMonthDateRange,
  forecastBalanceLabel, hasForecastRiskInWindow, hasNegativeBalance, hasTodayForecastRisk,
  hasUnattributedForecastRiskInWindow, hasUndatedRiskInWindow, inboundLabelText,
  isDailyCellForDate, isRecordedInventoryBalanceCell, overlapsWindow, periodDateLabel,
  periodHeaderAccessibleLabel, periodStatusSummary, periodWeekLabel, remarkText, runwayText,
  shortDate, shortYearDate, signedBalanceDelta, signedConsumption, signedInbound,
  startOfIsoWeek, startOfMonth, statusLabel, statusText, stockoutLabelText,
} from './fullMatrixPresentation'

function cell(patch: Partial<FullMatrixCell> = {}): FullMatrixCell {
  return {
    periodKey: 'week-1', periodLabel: 'W23', periodStart: '2026-06-01', periodEnd: '2026-06-07',
    openingBalanceQtyTon: '20', inboundQtyTon: '0', customerOrderQtyTon: '5', actualPickupQtyTon: '0',
    plannedQtyTon: '10', bufferedPlannedQtyTon: '10', uncoveredPlannedQtyTon: '5', projectedDemandQtyTon: '10',
    shortageQtyTon: '0', openAlertCount: 0, alertRiskLevel: null, riskLevel: null, status: 'covered',
    netChangeQtyTon: '-10', projectedBalanceQtyTon: '10', runwayDays: 7, ...patch,
  }
}

function row(patch: Partial<FullMatrixRow> = {}): FullMatrixRow {
  return {
    rowKey: 'product::warehouse', productId: 'product', productCode: 'P', productName: '产品',
    warehouseId: 'warehouse', warehouseCode: 'W', warehouseName: '仓库', currentInventoryQtyTon: '20',
    dailyConsumptionQtyTon: '1', currentRunwayDays: 20, lowestProjectedBalanceQtyTon: '10',
    earliestRiskDate: null, nearestRiskLevel: null, hasRisk: false, cells: { 'week-1': cell() }, ...patch,
  }
}

const period: FullMatrixPeriod = { key: 'week-1', label: ' W23\r\n06-01~06-07 ', start: '2026-06-01', end: '2026-06-07' }

describe('full matrix presentation', () => {
  it('formats same-day, same-month, cross-month and cross-year ranges without reordering', () => {
    expect(shortDate('2026-06-01')).toBe('06/01')
    expect(shortYearDate('2026-06-01')).toBe('26/06/01')
    expect(compactDateRange('2026-06-01', '2026-06-01')).toBe('26/06/01')
    expect(compactMonthDateRange('2026-06-01', '2026-06-07')).toBe('06/01-07')
    expect(compactMonthDateRange('2026-06-30', '2026-07-01')).toBe('06/30-07/01')
    expect(compactMonthDateRange('2026-12-31', '2027-01-01')).toBe('26/12/31-27/01/01')
    expect(compactMonthDateRange('2026-06-07', '2026-06-01')).toBe('06/07-01')
    expect(shortDate('')).toBe('')
  })

  it('uses the first supplied inbound date, retains duplicate batches and does not sort', () => {
    const events = [{ date: '', qtyTon: '1' }, { date: '2026-06-05', qtyTon: '1' }, { date: '2026-06-01', qtyTon: '1' }, { date: '2026-06-05', qtyTon: '1' }]
    expect(inboundLabelText(cell({ inboundEvents: events }))).toBe('06/05 等4批到货')
    expect(events.map(event => event.date)).toEqual(['', '2026-06-05', '2026-06-01', '2026-06-05'])
    expect(inboundLabelText(cell({ inboundEvents: [{ date: '', qtyTon: '1' }] }))).toBe('到货')
    expect(inboundLabelText(cell())).toBe('到货')
    expect(inboundLabelText(cell({ inboundEvents: [{ date: '2026-06-01', qtyTon: '1' }] }))).toBe('06/01 到货')
  })

  it('keeps date headers and explicit UTC weekday labels stable', () => {
    expect(periodWeekLabel(period)).toBe('W23')
    expect(periodWeekLabel({ ...period, label: '' })).toBe('week-1')
    expect(periodDateLabel(period, 'day')).toBe('星期一')
    expect(periodHeaderAccessibleLabel(period, 'week')).toBe('W23 26/06/01-26/06/07')
    expect(periodHeaderAccessibleLabel({ ...period, end: period.start }, 'day')).toBe('26/06/01 星期一')
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(startOfIsoWeek('2026-06-07')).toBe('2026-06-01')
    expect(startOfMonth('2026-06-29')).toBe('2026-06-01')
    expect(addMonths('2026-01-31', -1)).toBe('2025-12-01')
    expect(() => addDays('', 1)).toThrow(RangeError)
  })

  it.each([
    [null, '—', '待确认'], [undefined, '—', '待确认'], ['0', '—', '—'],
    ['NaN', '—', '—'], ['-2.5', '− 2.5', '+ 2.5'], ['3', '− 3', '+ 3'],
  ])('preserves quantity display for %j', (value, consumption, inbound) => {
    expect(signedConsumption(value)).toBe(consumption)
    expect(signedInbound(value)).toBe(inbound)
  })

  it('keeps missing balances distinct from zero and reports signed movement without mutating cells', () => {
    expect(forecastBalanceLabel(null)).toBe('待确认')
    expect(forecastBalanceLabel(undefined)).toBe('待确认')
    expect(forecastBalanceLabel('0')).toBe('0')
    expect(signedBalanceDelta(cell({ openingBalanceQtyTon: null }))).toEqual({ icon: '—', label: '待确认' })
    expect(signedBalanceDelta(cell({ projectedBalanceQtyTon: '20' }))).toEqual({ icon: '—', label: '持平' })
    expect(signedBalanceDelta(cell({ projectedBalanceQtyTon: '25' }))).toEqual({ icon: '▲', label: '增加' })
    expect(signedBalanceDelta(cell())).toEqual({ icon: '▼', label: '减少' })
    expect(statusText('posted')).toBe('已保存')
    expect(statusText('unknown-status')).toBe('unknown-status')
    expect(statusText(null)).toBe('-')
    expect(remarkText(' \r\n ')).toBe('-')
    expect(remarkText(' A\r\nB ')).toBe('A\r\nB')
  })

  it('retains stockout gap fallback precedence and supplied date formatting', () => {
    expect(stockoutLabelText(cell(), shortDate)).toBe('')
    const base = cell({ intraPeriodStockoutDate: '2026-06-03', intraPeriodStockoutGapQtyTon: '2', intraPeriodLowestBalanceQtyTon: '-5', shortageQtyTon: '8' })
    expect(stockoutLabelText(base, shortDate)).toBe('06/03断货｜缺口 2吨')
    expect(stockoutLabelText({ ...base, intraPeriodStockoutGapQtyTon: '0' }, shortDate)).toBe('06/03断货｜缺口 5吨')
    expect(stockoutLabelText({ ...base, intraPeriodStockoutGapQtyTon: null, intraPeriodLowestBalanceQtyTon: '0' }, shortDate)).toBe('06/03断货｜缺口 8吨')
    expect(stockoutLabelText({ ...base, intraPeriodStockoutGapQtyTon: null, intraPeriodLowestBalanceQtyTon: null, shortageQtyTon: '0' }, shortDate)).toBe('06/03断货')
  })

  it('uses inclusive window boundaries but does not attribute an undated weekly minimum to a partial window', () => {
    const week = cell({ projectedBalanceQtyTon: '-2', intraPeriodLowestBalanceQtyTon: '-3' })
    const partial = { from: '2026-06-02', to: '2026-06-04' }
    expect(overlapsWindow(week, { from: '2026-06-07', to: '2026-06-08' })).toBe(true)
    expect(overlapsWindow(week, { from: '2026-06-08', to: '2026-06-09' })).toBe(false)
    expect(hasForecastRiskInWindow(week, partial)).toBe(false)
    expect(hasUnattributedForecastRiskInWindow(week, partial)).toBe(true)
    expect(hasForecastRiskInWindow(week, { from: '2026-06-07', to: '2026-06-08' })).toBe(true)
    expect(hasForecastRiskInWindow(week, { from: '2026-06-01', to: '2026-06-07' })).toBe(true)
    const recovered = { ...week, projectedBalanceQtyTon: '2', intraPeriodStockoutDate: '2026-06-03' }
    expect(hasForecastRiskInWindow(recovered, partial)).toBe(true)
    expect(hasUnattributedForecastRiskInWindow(recovered, partial)).toBe(false)
    expect(hasForecastRiskInWindow(recovered, { from: '2026-06-04', to: '2026-06-05' })).toBe(false)
    expect(hasUndatedRiskInWindow({ ...week, projectedBalanceQtyTon: '2' }, { from: '2026-06-01', to: '2026-06-07' })).toBe(true)
  })

  it('keeps null or invalid balances neutral and distinguishes daily risk from future weekly risk', () => {
    for (const value of [null, undefined, 'NaN', '0']) expect(hasNegativeBalance(value)).toBe(false)
    expect(hasNegativeBalance('-0.001')).toBe(true)
    const daily = cell({ periodStart: '2026-06-03', periodEnd: '2026-06-03', projectedBalanceQtyTon: '-1' })
    expect(isDailyCellForDate(daily, '2026-06-03')).toBe(true)
    expect(hasTodayForecastRisk(daily, '2026-06-03')).toBe(true)
    expect(hasTodayForecastRisk(cell({ projectedBalanceQtyTon: '-1' }), '2026-06-03')).toBe(false)
    expect(isRecordedInventoryBalanceCell(row({ inventoryBalanceDate: '2026-06-03', projectionAvailable: false }), daily)).toBe(true)
    expect(isRecordedInventoryBalanceCell(row({ inventoryBalanceDate: '2026-06-03' }), { ...daily, projectedBalanceQtyTon: null })).toBe(false)
  })

  it('retains status folding, plan-risk independence and summary precedence without deduplicating rows', () => {
    expect((['covered', 'none', 'warning', 'risk', 'critical', 'missing'] as const).map(cardStatus)).toEqual(['ok', 'ok', 'risk', 'risk', 'critical', 'missing'])
    expect(statusLabel('pending')).toBe('待确认')
    expect(alertMatchesCell('plan_risk', cell({ status: 'covered', planRisk: true }))).toBe(true)
    expect(alertMatchesCell('plan_risk', cell({ status: 'missing', planRisk: false }))).toBe(false)
    expect(alertMatchesCell('risk', cell({ status: 'warning' }))).toBe(true)
    const critical = row({ cells: { 'week-1': cell({ status: 'missing' }) } })
    const risk = row({ cells: { 'week-1': cell({ status: 'warning' }) } })
    const pending = row({ projectionAvailable: false })
    expect(periodStatusSummary([risk, pending, critical, critical], 'week-1')).toEqual({ tone: 'critical', label: '2 项紧急' })
    expect(periodStatusSummary([risk, pending], 'week-1')).toEqual({ tone: 'risk', label: '1 项风险' })
    expect(periodStatusSummary([pending], 'week-1')).toEqual({ tone: 'neutral', label: '预测待确认' })
    expect(periodStatusSummary([row({ cells: {} })], 'week-1')).toEqual({ tone: 'ok', label: '全部充足' })
  })

  it('shows lower-bounded runway without converting unknown values into zero days', () => {
    expect(runwayText(null)).toBe('—')
    expect(runwayText(Number.POSITIVE_INFINITY)).toBe('—')
    expect(runwayText(-1)).toBe('0 天')
    expect(runwayText(1.1, true)).toBe('≥ 2 天')
  })
})
