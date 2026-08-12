import { DecimalValue, sumDecimals } from './decimal.js'
import type {
  BusinessHealth,
  Currency,
  EstimatedPeakCashOccupation,
  Execution,
  MarginTrendPoint,
  PortfolioHealthRow,
  SettlementPeriod,
  TradeDeal,
} from './domain.js'

export const HEALTHY_MARGIN_RATE_THRESHOLD_PERCENT = '5.00'

export type ReportingExecutionContext = {
  execution: Execution
  deal: TradeDeal
  currency: Currency
  purchasePaymentDays: number | null
  salePaymentDays: number | null
  purchaseCashBaseDate: string
  saleCashBaseDate: string
}

function confirmedSettlementPeriodEnd(execution: Execution, direction: SettlementPeriod['direction'], periods: SettlementPeriod[]) {
  const contractId = direction === 'payable' ? execution.purchaseContractId : execution.saleContractId
  const isLegacyExecution = !execution.purchaseContractId && !execution.saleContractId
  const matching = periods.filter(period => {
    if (period.status !== 'confirmed' || period.dealId !== execution.dealId || period.direction !== direction) return false
    if (execution.executionDate < period.periodStart || execution.executionDate > period.periodEnd) return false
    if (contractId ? period.contractId !== contractId : !isLegacyExecution) return false
    const currentRevision = period.revisions.find(revision => revision.revisionNumber === period.currentRevision)
    return Boolean(currentRevision?.lines.some(line => line.executionId === execution.id))
  })
  if (matching.length === 0) return null
  return matching.sort((left, right) => left.periodEnd.localeCompare(right.periodEnd))[0]!.periodEnd
}

export function deriveCashBaseDates(execution: Execution, periods: SettlementPeriod[]) {
  return {
    purchaseCashBaseDate: confirmedSettlementPeriodEnd(execution, 'payable', periods) ?? execution.executionDate,
    saleCashBaseDate: confirmedSettlementPeriodEnd(execution, 'receivable', periods) ?? execution.executionDate,
  }
}

export function classifyBusinessHealth(contributionMarginAmount: string, marginRate: string): BusinessHealth {
  const margin = DecimalValue.parse(contributionMarginAmount)
  if (DecimalValue.fromUnits(0n).isGreaterThan(margin)) return 'loss'
  if (DecimalValue.parse(HEALTHY_MARGIN_RATE_THRESHOLD_PERCENT).isGreaterThan(DecimalValue.parse(marginRate))) return 'thin'
  return 'healthy'
}

export function calculateContributionMarginRate(revenueAmount: string | null, contributionMarginAmount: string | null) {
  if (revenueAmount === null || contributionMarginAmount === null) return null
  const revenue = DecimalValue.parse(revenueAmount)
  if (revenue.isZero()) return null
  return DecimalValue.parse(contributionMarginAmount).divide(revenue).multiply(DecimalValue.parse('100')).toString(2)
}

function ratioAmount(numerator: DecimalValue, denominator: DecimalValue) {
  if (denominator.isZero()) return '0.00'
  return numerator.divide(denominator).toString(2)
}

function marginRateAmount(margin: DecimalValue, revenue: DecimalValue) {
  if (revenue.isZero()) return '0.00'
  return margin.divide(revenue).multiply(DecimalValue.parse('100')).toString(2)
}

function addShanghaiCalendarDays(date: string, days: number) {
  const [year, month, day] = date.split('-').map(Number)
  const value = new Date(Date.UTC(year!, month! - 1, day! + days))
  return `${value.getUTCFullYear().toString().padStart(4, '0')}-${(value.getUTCMonth() + 1).toString().padStart(2, '0')}-${value.getUTCDate().toString().padStart(2, '0')}`
}

function sum(values: string[]) {
  return sumDecimals(values.map(value => DecimalValue.parse(value)))
}

export function calculateEstimatedPeakCashOccupation(contexts: ReportingExecutionContext[]): EstimatedPeakCashOccupation {
  const dailyFlows = new Map<string, DecimalValue>()
  const includedEvents: EstimatedPeakCashOccupation['peakComponents'] = []
  const warnings = new Set<string>()
  const excludedComponents: EstimatedPeakCashOccupation['excludedComponents'] = []
  const cnyContexts = contexts.filter(context => context.currency === 'CNY')
  const nonCnyCount = contexts.length - cnyContexts.length
  let excludedFreight = DecimalValue.fromUnits(0n)
  let excludedDirect = DecimalValue.fromUnits(0n)
  let missingPurchaseTiming = DecimalValue.fromUnits(0n)
  let missingSaleTiming = DecimalValue.fromUnits(0n)

  const addFlow = (date: string, amount: DecimalValue) => {
    dailyFlows.set(date, (dailyFlows.get(date) ?? DecimalValue.fromUnits(0n)).add(amount))
  }

  const addEvent = (context: ReportingExecutionContext, component: 'purchase_cost' | 'sales_receipt', date: string, amount: DecimalValue, direction: 'outflow' | 'inflow') => {
    addFlow(date, direction === 'outflow' ? amount.multiply(DecimalValue.parse('-1')) : amount)
    includedEvents.push({ executionId: context.execution.id, dealId: context.deal.id, component, date, amount: amount.toString(2), direction, status: 'estimated' })
  }

  for (const context of cnyContexts) {
    const { execution, purchasePaymentDays, salePaymentDays, purchaseCashBaseDate, saleCashBaseDate } = context
    const snapshot = execution.profitSnapshot
    const purchase = DecimalValue.parse(snapshot.purchaseCostAmount)
    const revenue = DecimalValue.parse(snapshot.revenueAmount)
    const freight = DecimalValue.parse(snapshot.freightCostAmount)
    const direct = DecimalValue.parse(snapshot.allocatedDirectCostAmount)
    excludedFreight = excludedFreight.add(freight)
    excludedDirect = excludedDirect.add(direct)
    if (purchasePaymentDays === null) missingPurchaseTiming = missingPurchaseTiming.add(purchase)
    else addEvent(context, 'purchase_cost', addShanghaiCalendarDays(purchaseCashBaseDate, purchasePaymentDays), purchase, 'outflow')
    if (salePaymentDays === null) missingSaleTiming = missingSaleTiming.add(revenue)
    else addEvent(context, 'sales_receipt', addShanghaiCalendarDays(saleCashBaseDate, salePaymentDays), revenue, 'inflow')
  }

  if (!excludedFreight.isZero()) {
    warnings.add('运费没有明确付款日期，未纳入预计峰值现金占用')
    excludedComponents.push({ component: 'freight', amount: excludedFreight.toString(2), reason: '缺少明确付款日期' })
  }
  if (!excludedDirect.isZero()) {
    warnings.add('直接费用没有明确付款日期，未纳入预计峰值现金占用')
    excludedComponents.push({ component: 'direct_cost', amount: excludedDirect.toString(2), reason: '缺少明确付款日期' })
  }
  if (!missingPurchaseTiming.isZero()) {
    warnings.add('部分采购成本缺少冻结的付款账期，未纳入预计峰值现金占用')
    excludedComponents.push({ component: 'purchase_cost', amount: missingPurchaseTiming.toString(2), reason: '缺少冻结的采购付款账期' })
  }
  if (!missingSaleTiming.isZero()) {
    warnings.add('部分销售回款缺少冻结的回款账期，未纳入预计峰值现金占用')
    excludedComponents.push({ component: 'sales_receipt', amount: missingSaleTiming.toString(2), reason: '缺少冻结的销售回款账期' })
  }
  if (nonCnyCount > 0) {
    warnings.add('非 CNY 执行按币种隔离，暂未纳入 CNY 峰值现金占用')
    excludedComponents.push({ component: 'non_cny', amount: null, reason: `排除 ${nonCnyCount} 条非 CNY 执行` })
  }
  warnings.add('当前阶段尚无结构化特殊单现金事件，无法确认特殊赔付现金流是否完整')
  excludedComponents.push({ component: 'special_compensation', amount: null, reason: '当前阶段尚无结构化特殊单现金事件' })

  let cumulative = DecimalValue.fromUnits(0n)
  let minimum = DecimalValue.fromUnits(0n)
  let peakDate: string | null = null
  const timeline = [...dailyFlows.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([date, net]) => {
    cumulative = cumulative.add(net)
    if (minimum.isGreaterThan(cumulative)) {
      minimum = cumulative
      peakDate = date
    }
    return { date, netFlowAmount: net.toString(2), cumulativePosition: cumulative.toString(2) }
  })
  const eventsThrough = (date: string | null): EstimatedPeakCashOccupation['peakComponents'] => date === null
    ? []
    : includedEvents.filter(event => event.date <= date).sort((left, right) => left.date.localeCompare(right.date) || left.executionId.localeCompare(right.executionId) || left.component.localeCompare(right.component))
  const peakComponents = eventsThrough(peakDate)

  return {
    currency: 'CNY',
    timezone: 'Asia/Shanghai',
    dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting',
    coverage: warnings.size ? 'partial' : 'complete',
    peakAmount: DecimalValue.fromUnits(0n).subtract(minimum).toString(2),
    peakDate,
    observationStartDate: timeline[0]?.date ?? null,
    observationEndDate: timeline.at(-1)?.date ?? null,
    timeline,
    peakComponents,
    includedComponents: ['purchase_cost', 'sales_receipt'],
    excludedComponents,
    warnings: [...warnings],
  }
}

export function buildReportingAnalytics(contexts: ReportingExecutionContext[]) {
  const portfolioBuckets = new Map<string, ReportingExecutionContext[]>()
  const trendBuckets = new Map<string, ReportingExecutionContext[]>()
  for (const context of contexts) {
    const portfolioKey = `${context.deal.id}\u0000${context.currency}`
    portfolioBuckets.set(portfolioKey, [...(portfolioBuckets.get(portfolioKey) ?? []), context])
    const trendKey = `${context.execution.executionDate}\u0000${context.currency}`
    trendBuckets.set(trendKey, [...(trendBuckets.get(trendKey) ?? []), context])
  }

  const portfolio: PortfolioHealthRow[] = [...portfolioBuckets.values()].map(rows => {
    const first = rows[0]!
    const quantity = sum(rows.map(({ execution }) => execution.quantity))
    const revenue = sum(rows.map(({ execution }) => execution.profitSnapshot.revenueAmount))
    const purchase = sum(rows.map(({ execution }) => execution.profitSnapshot.purchaseCostAmount))
    const freight = sum(rows.map(({ execution }) => execution.profitSnapshot.freightCostAmount))
    const direct = sum(rows.map(({ execution }) => execution.profitSnapshot.allocatedDirectCostAmount))
    const margin = sum(rows.map(({ execution }) => execution.profitSnapshot.contributionMarginAmount))
    const marginRate = marginRateAmount(margin, revenue)
    return {
      dealId: first.deal.id,
      code: first.deal.code,
      category: first.deal.category,
      productId: first.deal.productId,
      productName: first.deal.productName,
      customerPartyId: first.deal.customerPartyId,
      customerName: first.deal.customerName,
      customerGroupId: first.deal.customerGroupId,
      customerGroupName: first.deal.customerGroupName,
      ownerAuthUserId: first.deal.ownerAuthUserId,
      currency: first.currency,
      quantity: quantity.toString(3),
      revenueAmount: revenue.toString(2),
      purchaseCostAmount: purchase.toString(2),
      freightCostAmount: freight.toString(2),
      directCostAmount: direct.toString(2),
      contributionMarginAmount: margin.toString(2),
      marginRate,
      unitMargin: ratioAmount(margin, quantity),
      health: classifyBusinessHealth(margin.toString(2), marginRate),
    }
  }).sort((left, right) => left.code.localeCompare(right.code) || left.currency.localeCompare(right.currency))

  const marginTrend: MarginTrendPoint[] = [...trendBuckets.values()].map(rows => {
    const quantity = sum(rows.map(({ execution }) => execution.quantity))
    const margin = sum(rows.map(({ execution }) => execution.profitSnapshot.contributionMarginAmount))
    return {
      date: rows[0]!.execution.executionDate,
      currency: rows[0]!.currency,
      quantity: quantity.toString(3),
      contributionMarginAmount: margin.toString(2),
      unitMargin: ratioAmount(margin, quantity),
    }
  }).sort((left, right) => left.date.localeCompare(right.date) || left.currency.localeCompare(right.currency))

  return { portfolio, marginTrend, estimatedPeakCashOccupation: calculateEstimatedPeakCashOccupation(contexts) }
}
