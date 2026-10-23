import { DEFAULT_PLAN_MODEL } from '../../planModel'
import { n, statusLabels, ton } from '../../utils/format'
import type { FullMatrixCell, FullMatrixPeriod, FullMatrixResponse, FullMatrixRow, MatrixAlertKind, MatrixCardStatus, MatrixStatus } from './fullMatrixTypes'


export const emptyMatrix: FullMatrixResponse = {
  from: '',
  to: '',
  grain: 'week',
  planModel: DEFAULT_PLAN_MODEL,
  planPostingMode: DEFAULT_PLAN_MODEL,
  calculationRunId: null,
  asOf: null,
  periods: [],
  summary: {
    comboCount: 0,
    totalRowCount: 0,
    riskComboCount: 0,
    p0p1ComboCount: 0,
    openAlertCount: 0,
    lowestProjectedBalanceQtyTon: null,
    earliestStockoutDate: null,
  },
  rows: [],
  truncated: false,
  totalRowCount: 0,
}

export function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

export function cardStatus(status: MatrixStatus): MatrixCardStatus {
  if (status === 'missing') return 'missing'
  if (status === 'critical') return 'critical'
  if (status === 'warning' || status === 'risk') return 'risk'
  return 'ok'
}

export function statusLabel(status: MatrixCardStatus) {
  return {
    ok: '没问题',
    risk: '风险',
    critical: '高风险',
    missing: '断供',
    pending: '待确认',
  }[status]
}

// 与服务端 statusFromCell 的折叠标准保持一致，图例说明用 hover/focus 轻量展示，避免点击后占用矩阵空间。
export const LEGEND_DEFINITIONS: Array<{ status: MatrixCardStatus; standard: string }> = [
  { status: 'ok', standard: '观察范围内未预测到断货，或从本列起算的首次断货在 30 天以后。' },
  { status: 'risk', standard: '从本列起算，库存可撑 8-30 天，表示 30 天内可能断货。' },
  { status: 'critical', standard: '从本列起算，库存可撑 1-7 天，表示 7 天内可能断货。' },
  { status: 'missing', standard: '本列周期内任一天预计余量为负、期末预计余量为负，或从本列起算库存可撑 0 天及以下。未来周期标红表示预计在该周期断货，不代表当前已经断货。' },
]

export const PLAN_RISK_DEFINITION = '只按已登记订单测算时无缺口，加入剩余计划后出现缺口。请核实后续需求是否落实；不表示计划已被判定不准确。'

export function alertMatchesCell(kind: MatrixAlertKind, cell: FullMatrixCell) {
  if (kind === 'plan_risk') return cell.planRisk === true
  if (kind === 'missing') return cell.status === 'missing'
  if (kind === 'critical') return cell.status === 'critical'
  return cell.status === 'warning' || cell.status === 'risk'
}

export function shortDate(date: string) {
  return date.slice(5).replace('-', '/')
}

export function shortYearDate(date: string) {
  return date.slice(2).replaceAll('-', '/')
}

export function compactDateRange(start: string, end: string) {
  return start === end ? shortYearDate(start) : `${shortYearDate(start)}-${shortYearDate(end)}`
}

export function compactMonthDateRange(start: string, end: string) {
  if (start === end) return shortDate(start)
  if (start.slice(0, 7) === end.slice(0, 7)) return `${shortDate(start)}-${end.slice(8)}`
  if (start.slice(0, 4) === end.slice(0, 4)) return `${shortDate(start)}-${shortDate(end)}`
  return compactDateRange(start, end)
}

export function inboundLabelText(cell: FullMatrixCell) {
  const events = cell.inboundEvents ?? []
  if (events.length === 0) return '到货'
  const firstDate = events.find((event) => event.date)?.date
  if (!firstDate) return '到货'
  const first = shortDate(firstDate)
  return events.length > 1 ? `${first} 等${events.length}批到货` : `${first} 到货`
}

export function stockoutLabelText(cell: FullMatrixCell, dateFormat: (date: string) => string) {
  if (!cell.intraPeriodStockoutDate) return ''
  const firstStockoutGapQty = n(cell.intraPeriodStockoutGapQtyTon)
  const intraPeriodLowestBalance = n(cell.intraPeriodLowestBalanceQtyTon)
  const stockoutGapQty = firstStockoutGapQty > 0
    ? firstStockoutGapQty
    : intraPeriodLowestBalance < 0
      ? Math.abs(intraPeriodLowestBalance)
      : Math.max(0, n(cell.shortageQtyTon))
  const gapText = stockoutGapQty > 0 ? `｜缺口 ${ton(stockoutGapQty)}吨` : ''
  return `${dateFormat(cell.intraPeriodStockoutDate)}断货${gapText}`
}

export function periodWeekLabel(period: FullMatrixPeriod) {
  const [weekLabel] = period.label.trim().split(/\s+/)
  return weekLabel || period.label || period.key
}

export function periodDateLabel(period: FullMatrixPeriod, grain: 'week' | 'day') {
  if (grain === 'day') {
    return new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'UTC' })
      .format(new Date(`${period.start}T00:00:00Z`))
  }
  return compactMonthDateRange(period.start, period.end)
}

export function periodDateAccessibleLabel(period: FullMatrixPeriod) {
  return compactDateRange(period.start, period.end)
}

export function periodHeaderAccessibleLabel(period: FullMatrixPeriod, grain: 'week' | 'day') {
  return grain === 'day'
    ? `${periodDateAccessibleLabel(period)} ${periodDateLabel(period, grain)}`
    : `${periodWeekLabel(period)} ${periodDateAccessibleLabel(period)}`
}

export const fullMatrixFormula = {
  period: '周期 = 当前筛选开始/结束日期按周或日颗粒度切分后生成。',
  currentInventory: '当前库存 = 当前产品在该港口大仓的飞书实盘库存快照。',
  highRisk: '高风险 = 当前筛选范围内状态为高风险或断供的产品 × 大仓组合数量。',
  followRisk: '风险 = 当前筛选范围内需 30 天内跟进的产品 × 大仓组合数量。',
  earliestStockout: '最早断货 = 当前筛选范围内逐日预测余量首次为负的日期，包括周中断货后又补足的情况。',
  lowestBalance: '最低期末 = 当前筛选范围内所有周期期末余量的最小值。',
  comboCount: '组合数 = 当前筛选范围内产品 × 港口大仓组合数量。',
  opening: '期初库存 = 上周期期末余量；首周期从各仓 SKU 库存有效日期的日终库存逐日推演，缺少基线时待确认。',
  order: '订单消耗 = 本周期已发布客户订单吨数合计。',
  plan: '计划消耗 = 完整计划先按当前设置放大，再扣除同周期已登记订单后的剩余需求。',
  inbound: '入仓补充 = 本周期预计入仓可发货船期吨数合计。',
  ending: '期末余量 = 期初库存 + 入仓补充 - 订单消耗 - 计划消耗。',
  runway: '可撑天数从本列起算日（首列取筛选开始日）算到后续首次断货，按实际订单、入仓日期及所选周线性或日线性计划口径推演；日／周显示只改变分组。≥ 表示截至观察结束仍未断货，仅为已确认的天数下限；资料缺失显示 —。',
}

export function statusText(value: string | null | undefined) {
  return value ? (statusLabels[value] ?? value) : '-'
}

export function remarkText(value: string | null | undefined) {
  return value?.trim() || '-'
}

export function signedConsumption(value: string | number | null | undefined) {
  const amount = n(value)
  if (amount === 0) return '—'
  return `− ${ton(Math.abs(amount))}`
}

export function signedInbound(value: string | number | null | undefined) {
  if (value === null || value === undefined) return '待确认'
  const amount = n(value)
  if (amount === 0) return '—'
  return `+ ${ton(Math.abs(amount))}`
}

export function signedBalanceDelta(cell: FullMatrixCell) {
  if (cell.projectedBalanceQtyTon === null || cell.openingBalanceQtyTon === null) return { icon: '—', label: '待确认' }
  const delta = n(cell.projectedBalanceQtyTon) - n(cell.openingBalanceQtyTon)
  if (delta === 0) return { icon: '—', label: '持平' }
  return delta > 0 ? { icon: '▲', label: '增加' } : { icon: '▼', label: '减少' }
}

export function forecastBalanceLabel(value: string | number | null | undefined) {
  return value === null || value === undefined ? '待确认' : ton(value)
}

// 在途快照缺失时，服务端仍会把当天已经记录的日终库存放在单日格中。
// 它不是可推演的预测余额，仍维持中性状态，但不能被“待确认”文本覆盖。
export function isRecordedInventoryBalanceCell(row: FullMatrixRow, cell: FullMatrixCell) {
  return row.inventoryBalanceDate === cell.periodStart
    && cell.periodStart === cell.periodEnd
    && cell.projectedBalanceQtyTon !== null
}

export function runwayText(days: number | null | undefined, censored = false) {
  if (days === null || days === undefined || !Number.isFinite(days)) return '—'
  return `${censored ? '≥ ' : ''}${Math.max(0, Math.ceil(days))} 天`
}

export function overlapsWindow(cell: FullMatrixCell, window: { from: string; to: string }) {
  return cell.periodStart <= window.to && cell.periodEnd >= window.from
}

export function hasNegativeBalance(value: string | null | undefined) {
  return value !== null && value !== undefined && n(value) < 0
}

// A recovered weekly balance can still hide a stockout inside that week; a negative
// period-end balance can also continue a shortage that began in an earlier period.
export function hasForecastRiskInWindow(cell: FullMatrixCell, window: { from: string; to: string }) {
  if (!overlapsWindow(cell, window)) return false
  if (cell.intraPeriodStockoutDate && cell.intraPeriodStockoutDate >= window.from && cell.intraPeriodStockoutDate <= window.to) return true
  // The period-end balance has a known date, unlike the period minimum.
  if (hasNegativeBalance(cell.projectedBalanceQtyTon) && cell.periodEnd >= window.from && cell.periodEnd <= window.to) return true
  // A minimum without its day can only be assigned to a window when the full period is inside it.
  return !cell.intraPeriodStockoutDate
    && hasNegativeBalance(cell.intraPeriodLowestBalanceQtyTon)
    && cell.periodStart >= window.from
    && cell.periodEnd <= window.to
}

export function hasUnattributedForecastRiskInWindow(cell: FullMatrixCell, window: { from: string; to: string }) {
  if (!overlapsWindow(cell, window) || cell.intraPeriodStockoutDate) return false
  return (hasNegativeBalance(cell.projectedBalanceQtyTon) && cell.periodEnd > window.to)
    || (hasNegativeBalance(cell.intraPeriodLowestBalanceQtyTon)
      && (cell.periodStart < window.from || cell.periodEnd > window.to))
}

export function hasUndatedRiskInWindow(cell: FullMatrixCell, window: { from: string; to: string }) {
  return hasForecastRiskInWindow(cell, window)
    && !cell.intraPeriodStockoutDate
    && !hasNegativeBalance(cell.projectedBalanceQtyTon)
}

export function isDailyCellForDate(cell: FullMatrixCell, date: string) {
  return cell.periodStart === date && cell.periodEnd === date
}

export function hasTodayForecastRisk(cell: FullMatrixCell, date: string) {
  return cell.intraPeriodStockoutDate === date
    || (isDailyCellForDate(cell, date) && hasForecastRiskInWindow(cell, { from: date, to: date }))
}

export function startOfIsoWeek(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`)
  const weekday = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - weekday + 1)
  return value.toISOString().slice(0, 10)
}

export function startOfMonth(date: string) {
  return `${date.slice(0, 7)}-01`
}

export function addMonths(date: string, months: number) {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + months)
  return value.toISOString().slice(0, 10)
}

export function periodStatusSummary(rows: FullMatrixRow[], periodKey: string) {
  let riskCount = 0
  let criticalCount = 0
  let pendingCount = 0
  for (const row of rows) {
    const cell = row.cells[periodKey]
    if (!cell) continue
    if (row.projectionAvailable === false || cell.projectedBalanceQtyTon === null) {
      pendingCount += 1
      continue
    }
    const visibleStatus = cardStatus(cell.status)
    if (visibleStatus === 'critical' || visibleStatus === 'missing') {
      criticalCount += 1
    } else if (visibleStatus === 'risk') {
      riskCount += 1
    }
  }
  if (criticalCount > 0) return { tone: 'critical', label: `${criticalCount} 项紧急` }
  if (riskCount > 0) return { tone: 'risk', label: `${riskCount} 项风险` }
  if (pendingCount > 0) return { tone: 'neutral', label: '预测待确认' }
  return { tone: 'ok', label: '全部充足' }
}
