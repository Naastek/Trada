import { DecimalValue, sumDecimals } from './decimal.js'
export { buildContractAnalysis } from './contractAnalysis.js'
import { otherCostForReportingMonth } from './otherCosts.js'
import type {
  BusinessHealth,
  ContractAmountItem,
  Currency,
  EstimatedPeakCashOccupation,
  Execution,
  FreightOrder,
  FullCycleProjectionRow,
  LegalContract,
  MarginTrendPoint,
  OtherCostItem,
  Party,
  PortfolioHealthRow,
  ReportingContractAmountSummary,
  SettlementPeriod,
  TradeDeal,
} from './domain.js'

export const HEALTHY_MARGIN_RATE_THRESHOLD_PERCENT = '5.00'

export type ReportingExecutionContext = {
  execution: Execution
  deal: TradeDeal | null
  currency: Currency
  quantityUnit: string
  purchasePaymentDays: number | null
  salePaymentDays: number | null
  purchaseCashBaseDate: string
  saleCashBaseDate: string
  confirmedPurchaseAmount?: string
  confirmedSaleAmount?: string
}

export type ReportingContractAmountContext = {
  item: ContractAmountItem
  deal: TradeDeal | null
}

export type ReportingOtherCostContext = {
  item: OtherCostItem
  deal: TradeDeal | null
  quantityUnit: string
}

export function filterContractsForReporting(
  contracts: LegalContract[],
  dealsById: Map<string, TradeDeal>,
  filters: {
    customerGroupId?: string | null
    businessPortfolioId?: string | null
    dealId?: string | null
    customerPartyId?: string | null
    productId?: string | null
    tradeType?: string | null
  },
  partyById: Map<string, Party>,
): LegalContract[] {
  return contracts.filter(contract => {
    if (contract.dealId) return dealsById.has(contract.dealId)
    if (filters.dealId || filters.businessPortfolioId) return false
    if (filters.tradeType && filters.tradeType !== '__unclassified__') return false
    if (filters.customerPartyId && contract.partyId !== filters.customerPartyId) return false
    if (filters.customerGroupId && (!contract.partyId || partyById.get(contract.partyId)?.customerGroupId !== filters.customerGroupId)) return false
    if (filters.productId && !(contract.productIds ?? []).includes(filters.productId) && !(contract.lines ?? []).some(line => line.productId === filters.productId)) return false
    return true
  })
}

export function buildReportingOtherCostContexts(
  otherCosts: OtherCostItem[],
  dealsById: Map<string, TradeDeal>,
  contractsById: Map<string, LegalContract>,
  visibleContractIds: Set<string>,
  month?: string,
): {
  dealContexts: Array<ReportingOtherCostContext & { deal: TradeDeal }>
  analysisContexts: ReportingOtherCostContext[]
} {
  const dealContexts: Array<ReportingOtherCostContext & { deal: TradeDeal }> = []
  const analysisContexts: ReportingOtherCostContext[] = []
  for (const item of otherCosts) {
    if (item.borneBy && item.borneBy !== 'company') continue
    const hasCrossMonthLedgerInMonth =
      Boolean(month) &&
      (item.allocationLedgerEntries ?? []).some((l) => l.effectiveMonth === month)
    const reportingItem =
      otherCostForReportingMonth(item, month) ??
      (hasCrossMonthLedgerInMonth ? item : null)
    if (!reportingItem) continue
    const linkedContract = item.contractId ? contractsById.get(item.contractId) : undefined
    const quantityUnit = linkedContract?.quantityUnit
      ?? (item.saleContractId ? contractsById.get(item.saleContractId)?.quantityUnit : undefined)
      ?? (item.purchaseContractId ? contractsById.get(item.purchaseContractId)?.quantityUnit : undefined)
      ?? '件'
    if (item.dealId && dealsById.has(item.dealId)) {
      const deal = dealsById.get(item.dealId)!
      const context = { item: reportingItem, deal, quantityUnit }
      dealContexts.push(context)
      analysisContexts.push(context)
      continue
    }
    // Cross-deal order_allocated costs without header dealId still belong to analysis & cash curves
    if ((item.allocationScope === 'order_allocated') && (item.orderAllocations?.length || item.allocationLedgerEntries?.length)) {
      const ledgerDealIds = new Set(
        (item.allocationLedgerEntries ?? [])
          .map((l) => l.dealId)
          .filter((id): id is string => Boolean(id && dealsById.has(id))),
      )
      if (ledgerDealIds.size > 0) {
        for (const did of ledgerDealIds) {
          const deal = dealsById.get(did)!
          dealContexts.push({ item: reportingItem, deal, quantityUnit })
        }
        analysisContexts.push({ item: reportingItem, deal: dealsById.get([...ledgerDealIds][0]!) ?? null, quantityUnit })
      } else {
        analysisContexts.push({ item: reportingItem, deal: null, quantityUnit })
      }
      continue
    }
    const attachedContractId = item.contractId ?? item.saleContractId ?? item.purchaseContractId ?? null
    if (!item.dealId && attachedContractId && visibleContractIds.has(attachedContractId)) {
      analysisContexts.push({ item: reportingItem, deal: null, quantityUnit })
    }
  }
  return { dealContexts, analysisContexts }
}

export function buildContractAmountSummary(contexts: ReportingContractAmountContext[], fallbackCurrency: Currency | 'MIXED' = 'CNY'): ReportingContractAmountSummary {
  const items = contexts.map(context => context.item).sort((left, right) => left.occurredOn.localeCompare(right.occurredOn) || left.createdAt.localeCompare(right.createdAt))
  const currencies = new Set(items.map(item => item.currency))
  const currency = currencies.size > 1 ? 'MIXED' : currencies.values().next().value ?? fallbackCurrency
  const mixed = currency === 'MIXED'
  const signed = (item: ContractAmountItem, positiveEffect: ContractAmountItem['financialEffect']) => DecimalValue.parse(item.amount).multiply(DecimalValue.parse(item.financialEffect === positiveEffect ? '1' : '-1'))
  const receivable = items.filter(item => item.financialEffect === 'increase_receivable' || item.financialEffect === 'decrease_receivable').map(item => signed(item, 'increase_receivable'))
  const payable = items.filter(item => item.financialEffect === 'increase_payable' || item.financialEffect === 'decrease_payable').map(item => signed(item, 'increase_payable'))
  const receivableTotal = sumDecimals(receivable)
  const payableTotal = sumDecimals(payable)
  return {
    count: items.length,
    currency,
    receivableAdjustmentAmount: mixed ? null : receivableTotal.toString(2),
    payableAdjustmentAmount: mixed ? null : payableTotal.toString(2),
    contributionMarginImpactAmount: mixed ? null : receivableTotal.subtract(payableTotal).toString(2),
    items,
  }
}

function confirmedSettlementCash(execution: Execution, direction: SettlementPeriod['direction'], periods: SettlementPeriod[]) {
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
  const period = matching.sort((left, right) => left.periodEnd.localeCompare(right.periodEnd))[0]!
  const revision = period.revisions.find(row => row.revisionNumber === period.currentRevision)!
  return { date: period.periodEnd, amount: revision.lines.find(line => line.executionId === execution.id)!.confirmedAmount }
}

export function deriveCashBaseDates(execution: Execution, periods: SettlementPeriod[]) {
  const purchase = confirmedSettlementCash(execution, 'payable', periods)
  const sale = confirmedSettlementCash(execution, 'receivable', periods)
  return {
    purchaseCashBaseDate: purchase?.date ?? execution.pickupDate ?? execution.executionDate,
    saleCashBaseDate: sale?.date ?? execution.actualReceivedDate ?? execution.arrivalDate ?? execution.executionDate,
    ...(purchase?.amount !== undefined ? { confirmedPurchaseAmount: purchase.amount } : {}),
    ...(sale?.amount !== undefined ? { confirmedSaleAmount: sale.amount } : {}),
  }
}

export function classifyBusinessHealth(contributionMarginAmount: string, marginRate: string | null): BusinessHealth {
  const margin = DecimalValue.parse(contributionMarginAmount)
  if (DecimalValue.fromUnits(0n).isGreaterThan(margin)) return 'loss'
  if (marginRate === null) return 'healthy'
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

export function calculateEstimatedPeakCashOccupation(
  contexts: ReportingExecutionContext[],
  contractAmounts: ReportingContractAmountContext[] = [],
  otherCosts: ReportingOtherCostContext[] = [],
  freightOrders: FreightOrder[] = [],
): EstimatedPeakCashOccupation {
  const dailyFlows = new Map<string, DecimalValue>()
  const includedEvents: EstimatedPeakCashOccupation['peakComponents'] = []
  const warnings = new Set<string>()
  const excludedComponents: EstimatedPeakCashOccupation['excludedComponents'] = []
  const cnyContexts = contexts.filter(context => context.currency === 'CNY')
  const nonCnyCount = contexts.length - cnyContexts.length
  const cnyContractAmounts = contractAmounts.filter(context => context.item.currency === 'CNY')
  const nonCnyContractAmountCount = contractAmounts.length - cnyContractAmounts.length
  const cnyExecutionIds = new Set(cnyContexts.map(context => context.execution.id))
  const cnyExecutionById = new Map(cnyContexts.map(context => [context.execution.id, context]))
  let excludedFreight = DecimalValue.fromUnits(0n)
  let excludedDirect = DecimalValue.fromUnits(0n)
  let missingPurchaseTiming = DecimalValue.fromUnits(0n)
  let missingSaleTiming = DecimalValue.fromUnits(0n)

  const addFlow = (date: string, amount: DecimalValue) => {
    dailyFlows.set(date, (dailyFlows.get(date) ?? DecimalValue.fromUnits(0n)).add(amount))
  }

  const addEvent = (context: ReportingExecutionContext, component: 'purchase_cost' | 'sales_receipt', date: string, amount: DecimalValue, direction: 'outflow' | 'inflow') => {
    addFlow(date, direction === 'outflow' ? amount.multiply(DecimalValue.parse('-1')) : amount)
    includedEvents.push({ executionId: context.execution.id, dealId: context.deal?.id ?? null, component, date, amount: amount.toString(2), direction, status: (component === 'purchase_cost' ? context.confirmedPurchaseAmount : context.confirmedSaleAmount) === undefined ? 'estimated' : 'confirmed' })
  }

  // Track company-borne freight orders & unified order-allocated business costs with explicit expectedPaymentDate.
  // Hard Constraint #2:
  //  - Deduplicate migrated freight_orders so they are NEVER double-counted with unified other_cost_items.
  //  - Cross-deal pooled expenses only enter each deal's cash curve for that deal's allocated share,
  //    and enter the global cash curve ONCE per cost item.
  //  - Missing expectedPaymentDate is ALWAYS reported explicitly in excludedComponents & warnings.
  const migratedFreightIds = new Set(
    otherCosts
      .map(({ item }) => item.legacyFreightOrderId)
      .filter((id): id is string => Boolean(id)),
  )
  const datedFreightByExecution = new Map<string, DecimalValue>()
  const datedDirectByExecution = new Map<string, DecimalValue>()
  const explicitlyExcludedFreightByExecution = new Map<string, DecimalValue>()
  const explicitlyExcludedDirectByExecution = new Map<string, DecimalValue>()
  let includesFreight = false
  let includesOtherCost = false
  let nonCnyFreightCount = 0

  for (const order of freightOrders) {
    if (order.borneBy !== 'company') continue
    if (migratedFreightIds.has(order.id)) continue
    const relevantAllocs = order.allocations.filter(alloc => cnyExecutionIds.has(alloc.executionId))
    if (!relevantAllocs.length) continue
    const orderCurrency = order.currency ?? 'CNY'
    if (orderCurrency !== 'CNY') {
      nonCnyFreightCount += 1
      continue
    }
    if (!order.expectedPaymentDate) continue
    const matchedTotal = sumDecimals(relevantAllocs.map(alloc => DecimalValue.parse(alloc.amount)))
    if (matchedTotal.isZero()) continue
    for (const alloc of relevantAllocs) {
      datedFreightByExecution.set(
        alloc.executionId,
        (datedFreightByExecution.get(alloc.executionId) ?? DecimalValue.fromUnits(0n)).add(DecimalValue.parse(alloc.amount)),
      )
    }
    const firstDealId = cnyExecutionById.get(relevantAllocs[0]!.executionId)?.deal?.id ?? null
    addFlow(order.expectedPaymentDate, matchedTotal.multiply(DecimalValue.parse('-1')))
    includedEvents.push({
      executionId: relevantAllocs.length === 1 ? relevantAllocs[0]!.executionId : null,
      freightOrderId: order.id,
      dealId: firstDealId,
      component: 'freight',
      date: order.expectedPaymentDate,
      amount: matchedTotal.toString(2),
      direction: 'outflow',
      status: 'allocated',
    })
    includesFreight = true
  }

  // Deduplicate otherCosts globally by item.id (Hard Constraint #2: global cash counts each cost item ONCE)
  const uniqueOtherCosts: ReportingOtherCostContext[] = []
  const seenCostIds = new Set<string>()
  for (const ctx of otherCosts) {
    if (ctx.item.borneBy && ctx.item.borneBy !== 'company') continue
    if (seenCostIds.has(ctx.item.id)) continue
    seenCostIds.add(ctx.item.id)
    uniqueOtherCosts.push(ctx)
  }

  let nonCnyOtherCosts = 0
  for (const { item, deal } of uniqueOtherCosts) {
    if (item.currency !== 'CNY') {
      nonCnyOtherCosts += 1
      continue
    }
    if (item.allocationScope === 'order_allocated') {
      const relevantAllocs = (item.orderAllocations ?? []).filter(
        (a) => Boolean(a.legacyExecutionId && cnyExecutionIds.has(a.legacyExecutionId)),
      )
      if (!relevantAllocs.length) continue
      const scopedAmount = sumDecimals(relevantAllocs.map((a) => DecimalValue.parse(a.allocatedAmount)))
      if (scopedAmount.isZero()) continue
      const isFreight = item.costType === 'freight'
      if (!item.expectedPaymentDate) {
        warnings.add('部分其他费用缺少预计收付日期，未纳入预计峰值现金占用')
        excludedComponents.push({
          component: isFreight ? 'freight' : 'other_cost',
          amount: scopedAmount.toString(2),
          reason: `费用“${item.label}”缺少预计收付日期`,
        })
        for (const a of relevantAllocs) {
          if (!a.legacyExecutionId) continue
          const targetMap = isFreight ? explicitlyExcludedFreightByExecution : explicitlyExcludedDirectByExecution
          targetMap.set(
            a.legacyExecutionId,
            (targetMap.get(a.legacyExecutionId) ?? DecimalValue.fromUnits(0n)).add(DecimalValue.parse(a.allocatedAmount)),
          )
        }
        continue
      }
      for (const a of relevantAllocs) {
        if (!a.legacyExecutionId) continue
        const targetMap = isFreight ? datedFreightByExecution : datedDirectByExecution
        targetMap.set(
          a.legacyExecutionId,
          (targetMap.get(a.legacyExecutionId) ?? DecimalValue.fromUnits(0n)).add(DecimalValue.parse(a.allocatedAmount)),
        )
      }
      const cashFlow = DecimalValue.fromUnits(0n).subtract(scopedAmount)
      const direction = cashFlow.isGreaterThan(DecimalValue.fromUnits(0n)) ? 'inflow' : 'outflow'
      const firstDealId = cnyExecutionById.get(relevantAllocs[0]!.legacyExecutionId!)?.deal?.id ?? deal?.id ?? null
      addFlow(item.expectedPaymentDate, cashFlow)
      includedEvents.push({
        executionId: relevantAllocs.length === 1 ? relevantAllocs[0]!.legacyExecutionId : null,
        otherCostItemId: item.id,
        dealId: firstDealId,
        component: isFreight ? 'freight' : 'other_cost',
        date: item.expectedPaymentDate,
        amount: (direction === 'inflow' ? cashFlow : scopedAmount).toString(2),
        direction,
        status: item.status,
      })
      if (isFreight) includesFreight = true
      else includesOtherCost = true
      continue
    }

    if (!deal) continue
    const amount = DecimalValue.parse(item.effectiveAmount)
    if (amount.isZero()) continue
    if (!item.expectedPaymentDate) {
      warnings.add('部分其他费用缺少预计收付日期，未纳入预计峰值现金占用')
      excludedComponents.push({ component: 'other_cost', amount: amount.toString(2), reason: `费用“${item.label}”缺少预计收付日期` })
      continue
    }
    const cashFlow = DecimalValue.fromUnits(0n).subtract(amount)
    const direction = cashFlow.isGreaterThan(DecimalValue.fromUnits(0n)) ? 'inflow' : 'outflow'
    addFlow(item.expectedPaymentDate, cashFlow)
    includedEvents.push({
      executionId: null, otherCostItemId: item.id, dealId: deal.id, component: 'other_cost',
      date: item.expectedPaymentDate, amount: (direction === 'inflow' ? cashFlow : amount).toString(2), direction, status: item.status,
    })
    includesOtherCost = true
  }

  for (const context of cnyContexts) {
    const { execution, purchasePaymentDays, salePaymentDays, purchaseCashBaseDate, saleCashBaseDate } = context
    const snapshot = execution.profitSnapshot
    const purchase = DecimalValue.parse(context.confirmedPurchaseAmount ?? snapshot.purchaseCostAmount)
    const revenue = DecimalValue.parse(context.confirmedSaleAmount ?? snapshot.revenueAmount)
    const freight = DecimalValue.parse(snapshot.freightCostAmount)
    const datedFreight = datedFreightByExecution.get(execution.id) ?? DecimalValue.fromUnits(0n)
    const alreadyExcludedFreight = explicitlyExcludedFreightByExecution.get(execution.id) ?? DecimalValue.fromUnits(0n)
    const remainingUndatedFreight = freight.subtract(datedFreight).subtract(alreadyExcludedFreight)
    const direct = DecimalValue.parse(snapshot.allocatedDirectCostAmount)
    const datedDirect = datedDirectByExecution.get(execution.id) ?? DecimalValue.fromUnits(0n)
    const alreadyExcludedDirect = explicitlyExcludedDirectByExecution.get(execution.id) ?? DecimalValue.fromUnits(0n)
    const remainingUndatedDirect = direct.subtract(datedDirect).subtract(alreadyExcludedDirect)
    if (remainingUndatedFreight.isGreaterThan(DecimalValue.fromUnits(0n))) {
      excludedFreight = excludedFreight.add(remainingUndatedFreight)
    }
    if (remainingUndatedDirect.isGreaterThan(DecimalValue.fromUnits(0n))) {
      excludedDirect = excludedDirect.add(remainingUndatedDirect)
    }
    if (!purchase.isZero() || execution.purchaseContractId) {
      if (purchasePaymentDays === null) missingPurchaseTiming = missingPurchaseTiming.add(purchase)
      else if (!purchase.isZero()) addEvent(context, 'purchase_cost', addShanghaiCalendarDays(purchaseCashBaseDate, purchasePaymentDays), purchase, 'outflow')
    }
    if (!revenue.isZero() || execution.saleContractId) {
      if (salePaymentDays === null) missingSaleTiming = missingSaleTiming.add(revenue)
      else if (!revenue.isZero()) addEvent(context, 'sales_receipt', addShanghaiCalendarDays(saleCashBaseDate, salePaymentDays), revenue, 'inflow')
    }
  }

  for (const context of cnyContractAmounts) {
    const { item, deal } = context
    const cashDate = item.expectedPaymentDate ?? ((item.status === 'received' || item.status === 'paid') ? item.occurredOn : null)
    if (!cashDate) {
      warnings.add('部分合同额外金额缺少预计收付日期，未纳入预计峰值现金占用')
      excludedComponents.push({ component: 'contract_amount', amount: item.amount, reason: `额外金额“${item.reason}”缺少预计收付日期` })
      continue
    }
    const direction = item.financialEffect === 'increase_receivable' || item.financialEffect === 'decrease_payable' ? 'inflow' : 'outflow'
    const amount = DecimalValue.parse(item.amount)
    addFlow(cashDate, direction === 'outflow' ? amount.multiply(DecimalValue.parse('-1')) : amount)
    includedEvents.push({ executionId: null, contractAmountItemId: item.id, dealId: deal?.id ?? null, component: 'contract_amount', date: cashDate, amount: amount.toString(2), direction, status: item.status })
  }

  if (!excludedFreight.isZero()) {
    warnings.add('运费没有明确付款日期，未纳入预计峰值现金占用')
    excludedComponents.push({ component: 'freight', amount: excludedFreight.toString(2), reason: '缺少明确付款日期' })
  }
  if (!excludedDirect.isZero()) {
    warnings.add('其他费用没有明确付款日期，未纳入预计峰值现金占用')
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
  if (nonCnyCount > 0 || nonCnyContractAmountCount > 0 || nonCnyOtherCosts > 0 || nonCnyFreightCount > 0) {
    warnings.add('非 CNY 执行按币种隔离，暂未纳入 CNY 峰值现金占用')
    excludedComponents.push({ component: 'non_cny', amount: null, reason: `排除 ${nonCnyCount} 条非 CNY 执行和 ${nonCnyContractAmountCount} 条非 CNY 合同额外金额、${nonCnyOtherCosts} 条非 CNY 其他费用` })
  }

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
    : includedEvents.filter(event => event.date <= date).sort((left, right) => left.date.localeCompare(right.date) || (left.executionId ?? left.contractAmountItemId ?? left.otherCostItemId ?? left.freightOrderId ?? '').localeCompare(right.executionId ?? right.contractAmountItemId ?? right.otherCostItemId ?? right.freightOrderId ?? '') || left.component.localeCompare(right.component))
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
    includedComponents: ['purchase_cost', 'sales_receipt', ...(contractAmounts.length ? ['contract_amount' as const] : []), ...(includesOtherCost ? ['other_cost' as const] : []), ...(includesFreight ? ['freight' as const] : [])],
    excludedComponents,
    warnings: [...warnings],
  }
}

export const UNGROUPED_CARRIER_CLAIM_DEAL_ID = '__ungrouped_carrier_claims__'

/**
 * Mirrors `arApSourceValuation.ts` anti-double-deduction rule so `reporting.ts` and `verifiedProfit.ts`
 * NEVER double-deduct a contract amount item already reflected in an execution's received-qty settlement:
 * - Sale `decrease_receivable` on `exec.saleContractId` linked via `varianceResolvedAmountItemId`
 * - Purchase `decrease_payable` on `exec.purchaseContractId` linked via `varianceResolvedAmountItemId`
 *   ONLY when purchase cost was already shrunk to received qty (never `damaged_loss` / `partial_receipt`).
 * NEVER skips independent logistics carrier claims (`item.contractId === null`) or `increase_*` items.
 */
export function isContractAmountReflectedInExecutions(
  item: ContractAmountItem,
  executions: ReadonlyArray<Execution>,
  contractsById?: ReadonlyMap<string, LegalContract>,
): boolean {
  if (item.contractId === null) return false
  if (item.financialEffect !== 'decrease_receivable' && item.financialEffect !== 'decrease_payable') {
    return false
  }
  const exec = executions.find((e) => e.varianceResolvedAmountItemId === item.id)
  if (!exec) return false
  if (item.financialEffect === 'decrease_receivable' && item.contractId === exec.saleContractId) {
    return true
  }
  if (item.financialEffect === 'decrease_payable' && item.contractId === exec.purchaseContractId) {
    if (exec.frozenPurchaseUnitPrice && exec.receivedQuantity && exec.pickupQuantity) {
      const unitPrice = DecimalValue.parse(exec.frozenPurchaseUnitPrice)
      const receivedCost = DecimalValue.parse(exec.receivedQuantity).multiply(unitPrice)
      const pickupCost = DecimalValue.parse(exec.pickupQuantity).multiply(unitPrice)
      const actualPurchaseCost = DecimalValue.parse(exec.profitSnapshot.purchaseCostAmount)
      if (receivedCost.units !== pickupCost.units) {
        const abs = (u: bigint) => (u < 0n ? -u : u)
        return abs(actualPurchaseCost.units - receivedCost.units) <= abs(actualPurchaseCost.units - pickupCost.units)
      }
    }
    const purchaseContract = exec.purchaseContractId ? contractsById?.get(exec.purchaseContractId) : undefined
    return purchaseContract?.quotaDeductionBasis === 'received'
  }
  return false
}

export interface ReportingAnalyticsOptions {
  month?: string
  allDealsById?: Map<string, TradeDeal>
  executionMonthById?: Map<string, string>
  executionDealIdById?: Map<string, string>
  allExecutions?: ReadonlyArray<Execution>
  contractsById?: ReadonlyMap<string, LegalContract>
}

/**
 * Hard Constraint #2:
 * Computes cross-month allocation ledger deltas strictly grouped by
 * `(execution, currency, effective_month)` and rolled up per `(dealId, currency)`.
 * - When `month` is provided, ONLY deltas whose `effectiveMonth === month` are included
 *   (so locked prior months are NEVER polluted by later-month adjustments, and the adjustment
 *   month ALWAYS shows its net delta even with zero new executions in that month).
 * - When `month` is omitted (full-cycle), ALL cross-month deltas (`effectiveMonth !== execMonth`)
 *   are included so full-cycle profit = execution snapshots + subsequent cross-month deltas.
 */
export function summarizeReportingOtherCostAdjustments(
  otherCosts: ReportingOtherCostContext[],
  options: ReportingAnalyticsOptions = {},
): {
  uniqueOtherCosts: ReportingOtherCostContext[]
  contractOnlyByDealCurrency: Map<string, DecimalValue>
  crossMonthDeltaByDealCurrency: Map<string, DecimalValue>
  crossMonthLedgerBuckets: Map<string, { executionId: string | null; dealId: string | null; currency: Currency; effectiveMonth: string; delta: DecimalValue }>
  totalContractOnlyByCurrency: Map<Currency, DecimalValue>
  totalCrossMonthDeltaByCurrency: Map<Currency, DecimalValue>
} {
  const uniqueOtherCosts: ReportingOtherCostContext[] = []
  const seenIds = new Set<string>()
  for (const ctx of otherCosts) {
    if (ctx.item.borneBy && ctx.item.borneBy !== 'company') continue
    if (seenIds.has(ctx.item.id)) continue
    seenIds.add(ctx.item.id)
    uniqueOtherCosts.push(ctx)
  }

  const contractOnlyByDealCurrency = new Map<string, DecimalValue>()
  const crossMonthDeltaByDealCurrency = new Map<string, DecimalValue>()
  const crossMonthLedgerBuckets = new Map<
    string,
    { executionId: string | null; dealId: string | null; currency: Currency; effectiveMonth: string; delta: DecimalValue }
  >()
  const totalContractOnlyByCurrency = new Map<Currency, DecimalValue>()
  const totalCrossMonthDeltaByCurrency = new Map<Currency, DecimalValue>()

  const addMap = <K>(map: Map<K, DecimalValue>, key: K, val: DecimalValue) => {
    const prev = map.get(key)
    map.set(key, prev ? prev.add(val) : val)
  }

  for (const ctx of uniqueOtherCosts) {
    const { item } = ctx
    const scope = item.allocationScope ?? 'contract_only'
    if (scope === 'contract_only') {
      const amt = DecimalValue.parse(item.effectiveAmount)
      if (!amt.isZero()) {
        addMap(totalContractOnlyByCurrency, item.currency, amt)
        const did = ctx.deal?.id ?? item.dealId ?? null
        if (did) {
          addMap(contractOnlyByDealCurrency, `${did}\u0000${item.currency}`, amt)
        }
      }
      continue
    }

    // order_allocated: aggregate ledger deltas strictly by (execution, currency, effective_month)
    for (const ledger of item.allocationLedgerEntries ?? []) {
      if (ledger.entryKind === 'initial' || ledger.entryKind === 'migration') continue
      if (options.month && ledger.effectiveMonth !== options.month) continue
      const execMonth = ledger.executionId ? options.executionMonthById?.get(ledger.executionId) : undefined
      // Same-month adjustments on unlocked executions are already reflected in execution-month profit_snapshots
      if (execMonth && ledger.effectiveMonth === execMonth) continue

      const delta = DecimalValue.parse(ledger.deltaAmount)
      if (delta.isZero()) continue

      const resolvedDealId =
        ledger.dealId ??
        (ledger.executionId ? options.executionDealIdById?.get(ledger.executionId) : undefined) ??
        item.dealId ??
        ctx.deal?.id ??
        null
      const bucketKey = `${ledger.executionId ?? ''}\u0000${ledger.currency}\u0000${ledger.effectiveMonth}`
      const existingBucket = crossMonthLedgerBuckets.get(bucketKey)
      if (existingBucket) {
        existingBucket.delta = existingBucket.delta.add(delta)
      } else {
        crossMonthLedgerBuckets.set(bucketKey, {
          executionId: ledger.executionId ?? null,
          dealId: resolvedDealId,
          currency: ledger.currency,
          effectiveMonth: ledger.effectiveMonth,
          delta,
        })
      }

      addMap(totalCrossMonthDeltaByCurrency, ledger.currency, delta)
      if (resolvedDealId) {
        addMap(crossMonthDeltaByDealCurrency, `${resolvedDealId}\u0000${ledger.currency}`, delta)
      }
    }
  }

  return {
    uniqueOtherCosts,
    contractOnlyByDealCurrency,
    crossMonthDeltaByDealCurrency,
    crossMonthLedgerBuckets,
    totalContractOnlyByCurrency,
    totalCrossMonthDeltaByCurrency,
  }
}

export function buildReportingAnalytics(
  contexts: ReportingExecutionContext[],
  contractAmounts: ReportingContractAmountContext[] = [],
  otherCosts: ReportingOtherCostContext[] = [],
  freightOrders: FreightOrder[] = [],
  options: ReportingAnalyticsOptions = {},
) {
  const portfolioBuckets = new Map<string, ReportingExecutionContext[]>()
  const cashBuckets = new Map<string, ReportingExecutionContext[]>()
  const trendBuckets = new Map<string, ReportingExecutionContext[]>()
  const fallbackExecMonthById = new Map<string, string>(options.executionMonthById ?? [])
  const fallbackExecDealIdById = new Map<string, string>(options.executionDealIdById ?? [])
  const dealLookup = new Map<string, TradeDeal>(options.allDealsById ?? [])

  const executionsForAntiDouble = options.allExecutions ?? contexts.map((c) => c.execution)
  const effectiveContractAmounts = contractAmounts.filter(
    (ctx) => !isContractAmountReflectedInExecutions(ctx.item, executionsForAntiDouble, options.contractsById),
  )

  for (const ctx of otherCosts) {
    if (ctx.deal && !dealLookup.has(ctx.deal.id)) dealLookup.set(ctx.deal.id, ctx.deal)
  }
  for (const ctx of effectiveContractAmounts) {
    if (ctx.deal && !dealLookup.has(ctx.deal.id)) dealLookup.set(ctx.deal.id, ctx.deal)
  }

  for (const context of contexts) {
    if (!fallbackExecMonthById.has(context.execution.id)) {
      fallbackExecMonthById.set(context.execution.id, context.execution.executionDate.slice(0, 7))
    }
    if (context.deal) {
      if (!dealLookup.has(context.deal.id)) dealLookup.set(context.deal.id, context.deal)
      if (!fallbackExecDealIdById.has(context.execution.id)) {
        fallbackExecDealIdById.set(context.execution.id, context.deal.id)
      }
      const portfolioKey = `${context.deal.id}\u0000${context.currency}\u0000${context.quantityUnit}`
      portfolioBuckets.set(portfolioKey, [...(portfolioBuckets.get(portfolioKey) ?? []), context])
      const cashKey = `${context.deal.id}\u0000${context.currency}`
      cashBuckets.set(cashKey, [...(cashBuckets.get(cashKey) ?? []), context])
    }
    const trendKey = `${context.execution.executionDate}\u0000${context.currency}\u0000${context.quantityUnit}`
    trendBuckets.set(trendKey, [...(trendBuckets.get(trendKey) ?? []), context])
  }

  const signedContractAmountImpact = (item: ContractAmountItem): DecimalValue => {
    const raw = DecimalValue.parse(item.amount)
    return item.financialEffect === 'increase_receivable' || item.financialEffect === 'decrease_payable'
      ? raw
      : raw.multiply(DecimalValue.parse('-1'))
  }
  const contractAmountImpactByDealCurrency = new Map<string, DecimalValue>()
  const contractAmountImpactByTrendKey = new Map<string, DecimalValue>()
  const orphanTrendImpacts = new Map<string, { date: string; currency: Currency; impact: DecimalValue }>()
  for (const ctx of effectiveContractAmounts) {
    const impact = signedContractAmountImpact(ctx.item)
    if (impact.isZero()) continue
    const rawResolvedDealId =
      ctx.deal?.id ??
      ctx.item.dealId ??
      (ctx.item.executionId ? fallbackExecDealIdById.get(ctx.item.executionId) : undefined) ??
      null
    // Final #5: Route ungrouped (dealId == null or not in dealLookup) independent claims to an explicit
    // synthetic portfolio bucket so `sum(portfolio.contributionMarginAmount) === total` ALWAYS holds!
    const resolvedDealId =
      rawResolvedDealId && dealLookup.has(rawResolvedDealId)
        ? rawResolvedDealId
        : UNGROUPED_CARRIER_CLAIM_DEAL_ID
    const key = `${resolvedDealId}\u0000${ctx.item.currency}`
    const prev = contractAmountImpactByDealCurrency.get(key)
    contractAmountImpactByDealCurrency.set(key, prev ? prev.add(impact) : impact)
    // Final #5: Match marginTrend STRICTLY by (occurredOn, currency) — NEVER cross dates or sum across currencies!
    const matchedDateTrendKey = [...trendBuckets.keys()].find((k) =>
      k.startsWith(`${ctx.item.occurredOn}\u0000${ctx.item.currency}\u0000`),
    )
    if (matchedDateTrendKey) {
      const prevTrend = contractAmountImpactByTrendKey.get(matchedDateTrendKey)
      contractAmountImpactByTrendKey.set(matchedDateTrendKey, prevTrend ? prevTrend.add(impact) : impact)
    } else {
      const oKey = `${ctx.item.occurredOn}\u0000${ctx.item.currency}`
      const prevOrphan = orphanTrendImpacts.get(oKey)
      orphanTrendImpacts.set(
        oKey,
        prevOrphan
          ? { ...prevOrphan, impact: prevOrphan.impact.add(impact) }
          : { date: ctx.item.occurredOn, currency: ctx.item.currency, impact },
      )
    }
  }

  const adjSummary = summarizeReportingOtherCostAdjustments(otherCosts, {
    ...options,
    executionMonthById: fallbackExecMonthById,
    executionDealIdById: fallbackExecDealIdById,
  })
  const uniqueOtherCostsList = adjSummary.uniqueOtherCosts
  const appliedDealCurrencyCosts = new Set<string>()

  const portfolio: PortfolioHealthRow[] = [...portfolioBuckets.values()].map(rows => {
    const first = rows[0]!
    const deal = first.deal!
    const quantity = sum(rows.map(({ execution }) => execution.quantity))
    const revenue = sum(rows.map(({ execution }) => execution.profitSnapshot.revenueAmount))
    const purchase = sum(rows.map(({ execution }) => execution.profitSnapshot.purchaseCostAmount))
    const freight = sum(rows.map(({ execution }) => execution.profitSnapshot.freightCostAmount))

    // Apply contract_only same-currency costs & cross-month ledger deltas once per (deal, currency)
    // without dropping multi-unit deals, and NEVER double-deduct order_allocated costs already in profit_snapshots!
    const dealCurrencyKey = `${deal.id}\u0000${first.currency}`
    const shouldApplyDealLevel = !appliedDealCurrencyCosts.has(dealCurrencyKey)
    appliedDealCurrencyCosts.add(dealCurrencyKey)

    const dealExecIds = new Set(rows.map(({ execution }) => execution.id))

    const relationshipCosts = shouldApplyDealLevel
      ? (adjSummary.contractOnlyByDealCurrency.get(dealCurrencyKey) ?? DecimalValue.parse('0'))
      : DecimalValue.parse('0')
    const crossMonthDeltaTotal = shouldApplyDealLevel
      ? (adjSummary.crossMonthDeltaByDealCurrency.get(dealCurrencyKey) ?? DecimalValue.parse('0'))
      : DecimalValue.parse('0')
    const dealContractAmountImpact = shouldApplyDealLevel
      ? (contractAmountImpactByDealCurrency.get(dealCurrencyKey) ?? DecimalValue.parse('0'))
      : DecimalValue.parse('0')

    // Policy A-2: Foreign-currency costs are strictly isolated and returned side-by-side (never FX-guessed)
    const foreignByCurrency = new Map<Currency, { amount: DecimalValue; count: number }>()
    for (const { item } of uniqueOtherCostsList) {
      if (item.currency === first.currency) continue
      let foreignAmt: DecimalValue | null = null
      if (item.allocationScope === 'order_allocated') {
        const matched = (item.orderAllocations ?? []).filter(
          (a) => Boolean(a.legacyExecutionId && dealExecIds.has(a.legacyExecutionId)),
        )
        if (matched.length > 0) {
          foreignAmt = sumDecimals(matched.map((a) => DecimalValue.parse(a.allocatedAmount)))
        }
      } else if (shouldApplyDealLevel && item.dealId === deal.id) {
        foreignAmt = DecimalValue.parse(item.effectiveAmount)
      }
      if (foreignAmt && !foreignAmt.isZero()) {
        const prev = foreignByCurrency.get(item.currency)
        foreignByCurrency.set(item.currency, {
          amount: prev ? prev.amount.add(foreignAmt) : foreignAmt,
          count: (prev?.count ?? 0) + 1,
        })
      }
    }
    const foreignCurrencyCosts = [...foreignByCurrency.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, info]) => ({ currency, amount: info.amount.toString(2), count: info.count }))

    const direct = sum(rows.map(({ execution }) => execution.profitSnapshot.allocatedDirectCostAmount))
      .add(relationshipCosts)
      .add(crossMonthDeltaTotal)
    const margin = sum(rows.map(({ execution }) => execution.profitSnapshot.contributionMarginAmount))
      .add(dealContractAmountImpact)
      .subtract(relationshipCosts)
      .subtract(crossMonthDeltaTotal)
    const marginRate = marginRateAmount(margin, revenue)
    const cashContexts = cashBuckets.get(`${deal.id}\u0000${first.currency}`) ?? rows
    const dealCashOtherCosts = uniqueOtherCostsList.filter((context) => {
      if (context.item.currency !== first.currency) return false
      if (context.item.allocationScope === 'order_allocated') {
        return (context.item.orderAllocations ?? []).some(
          (a) => Boolean(a.legacyExecutionId && cashContexts.some((c) => c.execution.id === a.legacyExecutionId)),
        )
      }
      return context.deal?.id === deal.id
    })
    const cash = first.currency === 'CNY'
      ? calculateEstimatedPeakCashOccupation(cashContexts, effectiveContractAmounts.filter(context => context.deal?.id === deal.id), dealCashOtherCosts, freightOrders)
      : null
    const missingCoreCashTiming = cash?.excludedComponents.some(component => component.component === 'purchase_cost' || component.component === 'sales_receipt') ?? false
    return {
      dealId: deal.id,
      code: deal.code,
      category: deal.category,
      productId: deal.productId,
      productName: deal.productName,
      customerPartyId: deal.customerPartyId,
      customerName: deal.customerName,
      customerGroupId: deal.customerGroupId,
      customerGroupName: deal.customerGroupName,
      ownerAuthUserId: deal.ownerAuthUserId,
      currency: first.currency,
      quantityUnit: first.quantityUnit,
      quantity: quantity.toString(3),
      revenueAmount: revenue.toString(2),
      purchaseCostAmount: purchase.toString(2),
      freightCostAmount: freight.toString(2),
      directCostAmount: direct.toString(2),
      contributionMarginAmount: margin.toString(2),
      marginRate,
      unitMargin: ratioAmount(margin, quantity),
      ...(!crossMonthDeltaTotal.isZero() ? { crossMonthCostAdjustmentAmount: crossMonthDeltaTotal.toString(2) } : {}),
      ...(foreignCurrencyCosts.length > 0 ? { foreignCurrencyCosts } : {}),
      health: classifyBusinessHealth(margin.toString(2), marginRate),
      cashOccupation: cash && !missingCoreCashTiming ? {
        currency: first.currency,
        peakAmount: cash.peakAmount,
        peakDate: cash.peakDate,
        coverage: cash.coverage,
        warnings: cash.warnings,
      } : cash ? {
        currency: first.currency,
        peakAmount: null,
        peakDate: null,
        coverage: 'unavailable' as const,
        warnings: cash.warnings,
      } : {
        currency: first.currency,
        peakAmount: null,
        peakDate: null,
        coverage: 'unavailable' as const,
        warnings: [`${first.currency} 资金占用暂未建立独立现金事件口径`],
      },
    }
  })

  // Hard Constraint #2 & P0 #9: Emit adjustment-only portfolio rows for deals that have cross-month cost deltas
  // or contract-amount / carrier-claim adjustments in the queried period even when that deal has ZERO new executions!
  const pendingAdjustmentKeys = new Set<string>([
    ...adjSummary.crossMonthDeltaByDealCurrency.keys(),
    ...contractAmountImpactByDealCurrency.keys(),
  ])
  for (const dealCurrencyKey of pendingAdjustmentKeys) {
    if (appliedDealCurrencyCosts.has(dealCurrencyKey)) continue
    const crossMonthDeltaTotal = adjSummary.crossMonthDeltaByDealCurrency.get(dealCurrencyKey) ?? DecimalValue.parse('0')
    const dealContractAmountImpact = contractAmountImpactByDealCurrency.get(dealCurrencyKey) ?? DecimalValue.parse('0')
    if (crossMonthDeltaTotal.isZero() && dealContractAmountImpact.isZero()) continue
    const [dealId, currencyStr] = dealCurrencyKey.split('\u0000')
    const isUngroupedCarrierClaim = dealId === UNGROUPED_CARRIER_CLAIM_DEAL_ID
    const deal = dealId ? dealLookup.get(dealId) : undefined
    if (!deal && !isUngroupedCarrierClaim) continue
    const rowCurrency = currencyStr as Currency
    const relationshipCosts = adjSummary.contractOnlyByDealCurrency.get(dealCurrencyKey) ?? DecimalValue.parse('0')
    appliedDealCurrencyCosts.add(dealCurrencyKey)
    const direct = relationshipCosts.add(crossMonthDeltaTotal)
    const margin = dealContractAmountImpact.subtract(direct)
    portfolio.push({
      dealId: deal ? deal.id : UNGROUPED_CARRIER_CLAIM_DEAL_ID,
      code: deal ? deal.code : 'UNGROUPED-CLAIM',
      category: deal ? deal.category : '未归属业务赔款',
      productId: deal ? deal.productId : null,
      productName: deal ? deal.productName : '独立物流赔款',
      customerPartyId: deal ? deal.customerPartyId : null,
      customerName: deal ? deal.customerName : null,
      customerGroupId: deal ? deal.customerGroupId : null,
      customerGroupName: deal ? deal.customerGroupName : null,
      ownerAuthUserId: deal ? deal.ownerAuthUserId : '',
      currency: rowCurrency,
      quantityUnit: '件',
      quantity: '0.000',
      revenueAmount: '0.00',
      purchaseCostAmount: '0.00',
      freightCostAmount: '0.00',
      directCostAmount: direct.toString(2),
      contributionMarginAmount: margin.toString(2),
      marginRate: '0.00',
      unitMargin: '0.00',
      ...(!crossMonthDeltaTotal.isZero() ? { crossMonthCostAdjustmentAmount: crossMonthDeltaTotal.toString(2) } : {}),
      health: classifyBusinessHealth(margin.toString(2), null),
      cashOccupation: {
        currency: rowCurrency,
        peakAmount: null,
        peakDate: null,
        coverage: 'unavailable' as const,
        warnings: [isUngroupedCarrierClaim ? '无业务归属的独立物流赔款，单独归组统计' : '本月仅含业务费用或赔款调整，无新增执行现金流'],
      },
    })
  }

  portfolio.sort((left, right) => left.code.localeCompare(right.code) || left.currency.localeCompare(right.currency) || left.quantityUnit.localeCompare(right.quantityUnit))

  const marginTrend: MarginTrendPoint[] = [
    ...[...trendBuckets.entries()].map(([trendKey, rows]) => {
      const quantity = sum(rows.map(({ execution }) => execution.quantity))
      const adjustmentImpact = contractAmountImpactByTrendKey.get(trendKey) ?? DecimalValue.parse('0')
      const margin = sum(rows.map(({ execution }) => execution.profitSnapshot.contributionMarginAmount)).add(adjustmentImpact)
      return {
        date: rows[0]!.execution.executionDate,
        currency: rows[0]!.currency,
        quantityUnit: rows[0]!.quantityUnit,
        quantity: quantity.toString(3),
        contributionMarginAmount: margin.toString(2),
        unitMargin: ratioAmount(margin, quantity),
      }
    }),
    ...[...orphanTrendImpacts.values()].map(({ date, currency, impact }) => ({
      date,
      currency,
      quantityUnit: '件',
      quantity: '0.000',
      contributionMarginAmount: impact.toString(2),
      unitMargin: ratioAmount(impact, DecimalValue.parse('0')),
    })),
  ].sort((left, right) => left.date.localeCompare(right.date) || left.currency.localeCompare(right.currency) || left.quantityUnit.localeCompare(right.quantityUnit))

  return { portfolio, marginTrend, estimatedPeakCashOccupation: calculateEstimatedPeakCashOccupation(contexts, effectiveContractAmounts, otherCosts, freightOrders) }
}

function contractAmount(contract: LegalContract) {
  if (!contract.quantity) return null
  if (contract.pricingMode === 'total_amount') return contract.totalAmount ? DecimalValue.parse(contract.totalAmount) : null
  return contract.unitPrice ? DecimalValue.parse(contract.quantity).multiply(DecimalValue.parse(contract.unitPrice)) : null
}

export function buildFullCyclePortfolio(deals: TradeDeal[], contracts: LegalContract[], otherCosts: ReportingOtherCostContext[] = []): FullCycleProjectionRow[] {
  const visibleDeals = new Map(deals.map(deal => [deal.id, deal]))
  const buckets = new Map<string, LegalContract[]>()
  for (const contract of contracts) {
    if (contract.status !== 'effective' || !contract.dealId || !visibleDeals.has(contract.dealId) || !contract.currency || !contract.quantityUnit) continue
    const key = `${contract.dealId}\u0000${contract.currency}\u0000${contract.quantityUnit}`
    buckets.set(key, [...(buckets.get(key) ?? []), contract])
  }
  return [...buckets.values()].map(rows => {
    const first = rows[0]!
    const deal = visibleDeals.get(first.dealId!)!
    const purchases = rows.filter(row => row.direction === 'purchase')
    const sales = rows.filter(row => row.direction === 'sale')
    const purchaseQuantity = sum(purchases.map(row => row.quantity!))
    const saleQuantity = sum(sales.map(row => row.quantity!))
    const purchaseAmounts = purchases.map(contractAmount)
    const saleAmounts = sales.map(contractAmount)
    const purchaseCost = purchases.length > 0 && purchaseAmounts.every((amount): amount is DecimalValue => amount !== null) ? sumDecimals(purchaseAmounts) : null
    const revenue = sales.length > 0 && saleAmounts.every((amount): amount is DecimalValue => amount !== null) ? sumDecimals(saleAmounts) : null
    const relationshipCosts = otherCosts
      .filter(
        (context) =>
          (!context.item.borneBy || context.item.borneBy === 'company') &&
          (context.item.allocationScope ?? 'contract_only') === 'contract_only' &&
          context.deal?.id === deal.id &&
          context.item.currency === first.currency,
      )
      .map(context => DecimalValue.parse(context.item.effectiveAmount))
    const direct = sumDecimals([...rows.flatMap(row => row.directCosts.map(cost => DecimalValue.parse(cost.amount))), ...relationshipCosts])
    const margin = revenue && purchaseCost ? revenue.subtract(purchaseCost).subtract(direct) : null
    const marginRate = margin && revenue ? marginRateAmount(margin, revenue) : null
    const notes: string[] = []
    const warnings: string[] = []
    if (!purchases.length) warnings.push('缺少已生效采购合同')
    if (!sales.length) warnings.push('缺少已生效销售合同')
    if (!purchaseQuantity.subtract(saleQuantity).isZero()) warnings.push('采购与销售合同数量不一致')
    if (purchaseAmounts.some(amount => amount === null) || saleAmounts.some(amount => amount === null)) warnings.push('部分合同金额条款不完整')
    if (rows.every(row => row.priceBasis === 'delivered')) notes.push('均为到货价，不产生运费')
    else if (rows.some(row => row.priceBasis === 'ex_works')) warnings.push('存在出厂价合同，预计毛利尚未包含另计运费')
    else warnings.push('部分合同报价交付方式不完整，无法判断是否另计运费')
    warnings.push('缺少预计执行日期或分批计划，暂无法测算全周期最大资金占用')
    return {
      dealId: deal.id,
      code: deal.code,
      category: deal.category,
      productId: deal.productId,
      productName: deal.productName,
      customerGroupId: deal.customerGroupId,
      customerGroupName: deal.customerGroupName,
      ownerAuthUserId: deal.ownerAuthUserId,
      currency: first.currency!,
      quantityUnit: first.quantityUnit!,
      purchaseQuantity: purchaseQuantity.toString(3),
      saleQuantity: saleQuantity.toString(3),
      revenueAmount: revenue?.toString(2) ?? null,
      purchaseCostAmount: purchaseCost?.toString(2) ?? null,
      directCostAmount: direct.toString(2),
      contributionMarginAmount: margin?.toString(2) ?? null,
      marginRate,
      health: margin && marginRate ? classifyBusinessHealth(margin.toString(2), marginRate) : null,
      coverage: warnings.length ? 'partial' as const : 'complete' as const,
      notes,
      warnings,
      cashOccupation: {
        currency: first.currency!,
        peakAmount: null,
        peakDate: null,
        coverage: 'execution_plan_required' as const,
        warnings: ['缺少预计执行日期或分批计划，暂无法测算全周期最大资金占用'],
      },
    }
  }).sort((left, right) => left.code.localeCompare(right.code) || left.currency.localeCompare(right.currency) || left.quantityUnit.localeCompare(right.quantityUnit))
}
