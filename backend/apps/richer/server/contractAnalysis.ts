import { DecimalValue, sumDecimals } from './decimal.js'
import {
  tradeTermToPriceBasis,
  type ContractAnalysisContractRow,
  type ContractAnalysisSummary,
  type ContractCashEvent,
  type ContractCurrencyCashSummary,
  type ContractCurrencyOverview,
  type ContractCustomerRow,
  type ContractDealRow,
  type ContractMonthRow,
  type ContractTradeTypeRow,
  type Currency,
  type FreightOrder,
  type LegalContract,
  type Party,
  type Product,
  type TradeDeal,
} from './domain.js'
import type { PriceBasis, TaxBasis } from './profit.js'
import { classifyBusinessHealth, type ReportingOtherCostContext } from './reporting.js'

function addShanghaiCalendarDays(date: string, days: number) {
  const [year, month, day] = date.split('-').map(Number)
  const value = new Date(Date.UTC(year!, month! - 1, day! + days))
  return `${value.getUTCFullYear().toString().padStart(4, '0')}-${(value.getUTCMonth() + 1).toString().padStart(2, '0')}-${value.getUTCDate().toString().padStart(2, '0')}`
}

function marginRateAmount(margin: DecimalValue, revenue: DecimalValue) {
  if (revenue.isZero()) return '0.00'
  return margin.divide(revenue).multiply(DecimalValue.parse('100')).toString(2)
}

function expandMonthsBetween(startDate: string, endDate: string, limit = 36): string[] {
  const startYear = Number(startDate.slice(0, 4))
  const startMonth = Number(startDate.slice(5, 7))
  const endYear = Number(endDate.slice(0, 4))
  const endMonth = Number(endDate.slice(5, 7))
  if (!Number.isInteger(startYear) || !Number.isInteger(startMonth) || !Number.isInteger(endYear) || !Number.isInteger(endMonth)) {
    return []
  }
  const result: string[] = []
  let year = startYear
  let month = startMonth
  while ((year < endYear || (year === endYear && month <= endMonth)) && result.length < limit) {
    result.push(`${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}`)
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return result
}

type EvaluatedContract = {
  contract: LegalContract
  deal: TradeDeal | null
  row: ContractAnalysisContractRow
  rawAmount: DecimalValue | null
  cashAmount: DecimalValue | null
  taxExclusiveAmount: DecimalValue | null
  hasMixedLineTaxBasis: boolean
  cashEvents: Array<{ date: string; amount: DecimalValue }>
}

function selectEffectivePricedLines(lines: NonNullable<LegalContract['lines']>, referenceDate: string) {
  const priced = lines.filter((line) =>
    line.pricingMode === 'total_amount'
      ? Boolean(line.totalAmount)
      : Boolean(line.quantity && line.unitPrice),
  )
  if (priced.length <= 1) return priced

  const byProduct = new Map<string, NonNullable<LegalContract['lines']>>()
  for (const line of priced) {
    byProduct.set(line.productId, [...(byProduct.get(line.productId) ?? []), line])
  }

  const pickBest = (candidates: NonNullable<LegalContract['lines']>) => {
    if (candidates.length === 1) return candidates[0]!
    const activeOnRef = candidates.filter(
      (line) => (!line.validFrom || line.validFrom <= referenceDate) && (!line.validTo || line.validTo >= referenceDate),
    )
    const openEnded = candidates.filter((line) => !line.validTo)
    const pool = activeOnRef.length > 0 ? activeOnRef : openEnded.length > 0 ? openEnded : candidates
    return [...pool].sort((left, right) => {
      const fromCmp = (right.validFrom ?? '').localeCompare(left.validFrom ?? '')
      if (fromCmp !== 0) return fromCmp
      const toCmp = (right.validTo ?? '9999-99-99').localeCompare(left.validTo ?? '9999-99-99')
      if (toCmp !== 0) return toCmp
      return (right.sortOrder - left.sortOrder) || right.createdAt.localeCompare(left.createdAt)
    })[0]!
  }

  return [...byProduct.values()].map(pickBest)
}

function evaluateContract(
  contract: LegalContract,
  deal: TradeDeal | null,
  contractOtherCosts: ReportingOtherCostContext[] = [],
  partyById?: Map<string, Party>,
  productById?: Map<string, Product>,
): EvaluatedContract {
  const gaps: string[] = []
  const isFramework = contract.contractStructure === 'framework'
  if (contract.status === 'draft') gaps.push('合同待核对生效')
  if (!contract.currency) gaps.push('缺少币种')

  let rawAmount: DecimalValue | null = null
  const referenceDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  const pricedLines = selectEffectivePricedLines(contract.lines ?? [], referenceDate)
  let resolvedQuantity = contract.quantity
  let resolvedQuantityUnit = contract.quantityUnit
  if (pricedLines.length > 0) {
    rawAmount = sumDecimals(
      pricedLines.map((line) =>
        line.pricingMode === 'total_amount'
          ? DecimalValue.parse(line.totalAmount!)
          : DecimalValue.parse(line.quantity!).multiply(DecimalValue.parse(line.unitPrice!)),
      ),
    )
    const lineUnits = new Set(pricedLines.map((line) => line.quantityUnit).filter((u): u is string => Boolean(u)))
    if (!resolvedQuantityUnit && lineUnits.size === 1) {
      resolvedQuantityUnit = [...lineUnits][0]!
    }
    if (!resolvedQuantity && lineUnits.size <= 1 && pricedLines.every((line) => Boolean(line.quantity))) {
      resolvedQuantity = sumDecimals(pricedLines.map((line) => DecimalValue.parse(line.quantity!))).toString(3)
    }
  } else if (contract.pricingMode === 'total_amount') {
    if (contract.totalAmount) rawAmount = DecimalValue.parse(contract.totalAmount)
    else gaps.push(isFramework ? '框架合同缺少合同总额' : '缺少合同总额')
  } else {
    if (!contract.quantity) gaps.push(isFramework ? '框架合同缺少数量' : '缺少合同数量')
    if (!contract.unitPrice) gaps.push(isFramework ? '框架合同缺少单价' : '缺少合同单价')
    if (contract.quantity && contract.unitPrice) {
      rawAmount = DecimalValue.parse(contract.quantity).multiply(DecimalValue.parse(contract.unitPrice))
    }
  }

  let cashAmount: DecimalValue | null = null
  let taxExclusiveAmount: DecimalValue | null = null
  let resolvedTaxBasis: TaxBasis | null = contract.taxBasis
  let resolvedPriceBasis: PriceBasis | null = contract.priceBasis
  let resolvedPaymentDays: number | null = contract.paymentDays
  let hasMixedLineTaxBasis = false
  let cashEvents: Array<{ date: string; amount: DecimalValue }> = []

  const cashBaseDate = contract.executionStartDate ?? contract.effectiveDate ?? null
  const cashBaseDateSource = contract.executionStartDate
    ? 'execution_start' as const
    : contract.effectiveDate
      ? 'effective_date' as const
      : 'none' as const

  if (!cashBaseDate) {
    gaps.push(isFramework ? '框架合同缺少履行或生效日期，暂无法排入资金时间线' : '缺少履行开始日或生效日期，暂无法排入资金时间线')
  }

  if (pricedLines.length > 0 && rawAmount !== null) {
    const lineCashAmounts: DecimalValue[] = []
    const lineTaxExclAmounts: DecimalValue[] = []
    const effectiveTaxBases = new Set<TaxBasis>()
    const effectivePriceBases = new Set<PriceBasis>()
    const effectivePaymentDaysSet = new Set<number>()
    const lineCashByDate = new Map<string, DecimalValue>()
    let missingTaxBasis = false
    let missingTaxRateForCash = false
    let missingTaxRateForExcl = false
    let missingPaymentDays = false

    for (const line of pricedLines) {
      const lineRaw = line.pricingMode === 'total_amount'
        ? DecimalValue.parse(line.totalAmount!)
        : DecimalValue.parse(line.quantity!).multiply(DecimalValue.parse(line.unitPrice!))
      const effectiveTaxBasis = line.taxBasis ?? contract.taxBasis
      const effectiveRate = line.taxRate ?? contract.taxRate
      const effectivePriceBasis = line.priceBasis ?? (line.tradeTerm ? tradeTermToPriceBasis(line.tradeTerm) : null) ?? contract.priceBasis
      const effectivePaymentDays = line.paymentDays ?? contract.paymentDays

      if (effectivePriceBasis) effectivePriceBases.add(effectivePriceBasis)
      if (effectivePaymentDays !== null) effectivePaymentDaysSet.add(effectivePaymentDays)
      else missingPaymentDays = true

      let lineCash: DecimalValue | null = null
      if (effectiveTaxBasis === 'tax_inclusive') {
        effectiveTaxBases.add('tax_inclusive')
        lineCash = lineRaw
        lineCashAmounts.push(lineRaw)
        if (effectiveRate !== null) {
          const factor = DecimalValue.parse('100').add(DecimalValue.parse(effectiveRate)).divide(DecimalValue.parse('100'))
          lineTaxExclAmounts.push(lineRaw.divide(factor))
        } else {
          missingTaxRateForExcl = true
        }
      } else if (effectiveTaxBasis === 'tax_exclusive') {
        effectiveTaxBases.add('tax_exclusive')
        lineTaxExclAmounts.push(lineRaw)
        if (effectiveRate !== null) {
          const factor = DecimalValue.parse('100').add(DecimalValue.parse(effectiveRate)).divide(DecimalValue.parse('100'))
          lineCash = lineRaw.multiply(factor)
          lineCashAmounts.push(lineCash)
        } else {
          missingTaxRateForCash = true
        }
      } else {
        missingTaxBasis = true
      }

      if (cashBaseDate && effectivePaymentDays !== null && lineCash !== null) {
        const lineDate = addShanghaiCalendarDays(cashBaseDate, effectivePaymentDays)
        lineCashByDate.set(lineDate, (lineCashByDate.get(lineDate) ?? DecimalValue.fromUnits(0n)).add(lineCash))
      }
    }

    hasMixedLineTaxBasis = effectiveTaxBases.size > 1
    resolvedTaxBasis = effectiveTaxBases.size === 1 ? [...effectiveTaxBases][0]! : null
    resolvedPriceBasis = effectivePriceBases.has('ex_works')
      ? 'ex_works'
      : effectivePriceBases.size === 1
        ? [...effectivePriceBases][0]!
        : contract.priceBasis
    resolvedPaymentDays = !missingPaymentDays && effectivePaymentDaysSet.size === 1
      ? [...effectivePaymentDaysSet][0]!
      : null

    if (missingTaxBasis) {
      gaps.push('缺少含税/不含税口径')
    } else {
      if (missingTaxRateForCash) gaps.push('不含税合同缺少税率，暂无法计算含税资金额')
      else cashAmount = sumDecimals(lineCashAmounts)
      if (missingTaxRateForExcl && !missingTaxRateForCash) gaps.push('缺少税率')
      else if (!missingTaxRateForExcl) taxExclusiveAmount = sumDecimals(lineTaxExclAmounts)
    }

    if (missingPaymentDays) {
      gaps.push('缺少账期天数，暂无法测算预计收付日期')
    } else if (cashBaseDate && cashAmount !== null) {
      cashEvents = [...lineCashByDate.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([date, amount]) => ({ date, amount }))
    }
  } else if (rawAmount !== null) {
    const taxFactor = contract.taxRate !== null
      ? DecimalValue.parse('100').add(DecimalValue.parse(contract.taxRate)).divide(DecimalValue.parse('100'))
      : null
    if (contract.taxBasis === 'tax_inclusive') {
      cashAmount = rawAmount
      taxExclusiveAmount = taxFactor ? rawAmount.divide(taxFactor) : null
      if (contract.taxRate === null) gaps.push('缺少税率')
    } else if (contract.taxBasis === 'tax_exclusive') {
      taxExclusiveAmount = rawAmount
      if (taxFactor) {
        cashAmount = rawAmount.multiply(taxFactor)
      } else {
        gaps.push('不含税合同缺少税率，暂无法计算含税资金额')
      }
    } else {
      gaps.push('缺少含税/不含税口径')
    }
    if (contract.paymentDays === null) {
      gaps.push('缺少账期天数，暂无法测算预计收付日期')
    } else if (cashBaseDate && cashAmount !== null) {
      cashEvents = [{ date: addShanghaiCalendarDays(cashBaseDate, contract.paymentDays), amount: cashAmount }]
    }
  } else {
    if (!contract.taxBasis) gaps.push('缺少含税/不含税口径')
    if (contract.paymentDays === null) gaps.push('缺少账期天数，暂无法测算预计收付日期')
  }

  const expectedCashDate = cashEvents[0]?.date ?? (cashBaseDate && resolvedPaymentDays !== null ? addShanghaiCalendarDays(cashBaseDate, resolvedPaymentDays) : null)
  const cashTimingReady = Boolean(contract.currency && cashAmount !== null && cashEvents.length > 0)

  const contractOtherCostTotal = sumDecimals(
    contractOtherCosts
      .filter(context => !contract.currency || context.item.currency === contract.currency)
      .map(context => DecimalValue.parse(context.item.effectiveAmount)),
  )

  const party = contract.partyId ? partyById?.get(contract.partyId) : undefined
  const primaryProductId = contract.productIds?.[0] ?? contract.lines?.[0]?.productId ?? null
  const resolvedProduct = primaryProductId ? productById?.get(primaryProductId) : undefined

  const row: ContractAnalysisContractRow = {
    contractId: contract.id,
    dealId: deal?.id ?? null,
    dealCode: deal?.code ?? '未归组合同',
    dealName: deal?.name ?? null,
    tradeType: deal?.tradeType ?? null,
    contractNumber: contract.contractNumber,
    direction: contract.direction,
    contractStructure: contract.contractStructure,
    status: contract.status,
    entryStatus: contract.entryStatus ?? (contract.status === 'draft' ? 'draft' : 'completed'),
    customerGroupId: deal?.customerGroupId ?? party?.customerGroupId ?? null,
    customerGroupName: deal ? (deal.customerGroupName ?? deal.customerName ?? null) : (party ? (party.customerGroupName ?? party.name ?? null) : null),
    partyId: contract.partyId,
    productIds: contract.productIds ?? [],
    productName: deal?.productName ?? resolvedProduct?.name ?? null,
    category: deal?.category ?? '',
    ownerAuthUserId: deal?.ownerAuthUserId ?? contract.ownerAuthUserId ?? '',
    currency: contract.currency,
    quantity: resolvedQuantity,
    quantityUnit: resolvedQuantityUnit,
    pricingMode: contract.pricingMode,
    unitPrice: contract.unitPrice,
    totalAmount: contract.totalAmount,
    taxBasis: resolvedTaxBasis,
    taxRate: contract.taxRate,
    priceBasis: resolvedPriceBasis,
    paymentDays: resolvedPaymentDays,
    executionStartDate: contract.executionStartDate,
    executionEndDate: contract.executionEndDate,
    effectiveDate: contract.effectiveDate,
    expiryDate: contract.expiryDate,
    signedDate: contract.signedDate,
    contractAmount: rawAmount ? rawAmount.toString(2) : null,
    cashAmount: cashAmount ? cashAmount.toString(2) : null,
    taxExclusiveAmount: taxExclusiveAmount ? taxExclusiveAmount.toString(2) : null,
    otherCostAmount: contractOtherCostTotal.toString(2),
    cashBaseDate,
    cashBaseDateSource,
    expectedCashDate,
    cashTimingReady,
    gaps,
  }

  return { contract, deal, row, rawAmount, cashAmount, taxExclusiveAmount, hasMixedLineTaxBasis, cashEvents }
}

function contractMatchesMonth(item: EvaluatedContract, month: string) {
  const { row } = item
  if (item.cashEvents.some(event => event.date.startsWith(`${month}-`))) return true
  if (row.expectedCashDate?.startsWith(`${month}-`)) return true
  if (row.executionStartDate && row.executionEndDate) {
    if (row.executionStartDate.slice(0, 7) <= month && row.executionEndDate.slice(0, 7) >= month) return true
  }
  if (row.cashBaseDate?.startsWith(`${month}-`)) return true
  if (row.signedDate?.startsWith(`${month}-`)) return true
  return false
}

function collectAvailableMonths(items: EvaluatedContract[]) {
  const months = new Set<string>()
  for (const item of items) {
    const { row } = item
    for (const event of item.cashEvents) months.add(event.date.slice(0, 7))
    if (row.expectedCashDate) months.add(row.expectedCashDate.slice(0, 7))
    if (row.cashBaseDate) months.add(row.cashBaseDate.slice(0, 7))
    if (row.signedDate) months.add(row.signedDate.slice(0, 7))
    if (row.executionStartDate && row.executionEndDate) {
      for (const month of expandMonthsBetween(row.executionStartDate, row.executionEndDate)) {
        months.add(month)
      }
    }
  }
  return [...months].filter(value => /^\d{4}-\d{2}$/.test(value)).sort((left, right) => right.localeCompare(left))
}

function computeCurrencyCash(currency: Currency, items: EvaluatedContract[], scopedOtherCosts: ReportingOtherCostContext[] = [], scopedFreightOrders: FreightOrder[] = []): ContractCurrencyCashSummary {
  const dailyFlows = new Map<string, DecimalValue>()
  const events: ContractCashEvent[] = []
  const warnings = new Set<string>()
  let totalOutflow = DecimalValue.fromUnits(0n)
  let totalInflow = DecimalValue.fromUnits(0n)
  let includedContractCount = 0
  let excludedContractCount = 0

  for (const item of items) {
    const { row, cashEvents } = item
    if (!row.cashTimingReady || cashEvents.length === 0) {
      excludedContractCount += 1
      continue
    }
    includedContractCount += 1
    const direction = row.direction === 'purchase' ? 'outflow' as const : 'inflow' as const
    for (const event of cashEvents) {
      if (direction === 'outflow') {
        totalOutflow = totalOutflow.add(event.amount)
        dailyFlows.set(event.date, (dailyFlows.get(event.date) ?? DecimalValue.fromUnits(0n)).subtract(event.amount))
      } else {
        totalInflow = totalInflow.add(event.amount)
        dailyFlows.set(event.date, (dailyFlows.get(event.date) ?? DecimalValue.fromUnits(0n)).add(event.amount))
      }
      events.push({
        sourceType: 'contract',
        contractId: row.contractId,
        contractNumber: row.contractNumber,
        dealId: row.dealId,
        dealCode: row.dealCode,
        customerGroupId: row.customerGroupId,
        customerGroupName: row.customerGroupName,
        direction,
        date: event.date,
        amount: event.amount.toString(2),
        currency,
        status: row.status === 'effective' ? 'effective' : 'draft',
      })
    }
  }

  let unscheduledOtherCostCount = 0
  const seenOtherCostIds = new Set<string>()
  const migratedFreightOrderIds = new Set<string>()
  for (const { item, deal } of scopedOtherCosts) {
    if (item.borneBy && item.borneBy !== 'company') continue
    if (item.legacyFreightOrderId) migratedFreightOrderIds.add(item.legacyFreightOrderId)
    if (seenOtherCostIds.has(item.id)) continue
    seenOtherCostIds.add(item.id)
    if (item.currency !== currency) continue
    const amount = DecimalValue.parse(item.effectiveAmount)
    if (amount.isZero()) continue
    if (!item.expectedPaymentDate) {
      unscheduledOtherCostCount += 1
      continue
    }
    const linkedRow = item.contractId ? items.find(entry => entry.row.contractId === item.contractId)?.row : undefined
    totalOutflow = totalOutflow.add(amount)
    dailyFlows.set(item.expectedPaymentDate, (dailyFlows.get(item.expectedPaymentDate) ?? DecimalValue.fromUnits(0n)).subtract(amount))
    events.push({
      sourceType: item.costType === 'freight' ? 'freight' : 'other_cost',
      contractId: item.contractId ?? null,
      otherCostItemId: item.id,
      contractNumber: item.label,
      dealId: deal?.id ?? linkedRow?.dealId ?? null,
      dealCode: deal?.code ?? linkedRow?.dealCode ?? '未归组合同',
      customerGroupId: deal?.customerGroupId ?? linkedRow?.customerGroupId ?? null,
      customerGroupName: deal ? (deal.customerGroupName ?? deal.customerName ?? null) : (linkedRow?.customerGroupName ?? null),
      direction: 'outflow',
      date: item.expectedPaymentDate,
      amount: amount.toString(2),
      currency,
      status: item.status,
    })
  }

  for (const order of scopedFreightOrders) {
    if (order.borneBy !== 'company') continue
    if (migratedFreightOrderIds.has(order.id)) continue
    if ((order.currency ?? 'CNY') !== currency) continue
    if (!order.expectedPaymentDate) continue
    const amount = DecimalValue.parse(order.amount)
    if (amount.isZero()) continue
    totalOutflow = totalOutflow.add(amount)
    dailyFlows.set(order.expectedPaymentDate, (dailyFlows.get(order.expectedPaymentDate) ?? DecimalValue.fromUnits(0n)).subtract(amount))
    events.push({
      sourceType: 'freight',
      contractId: null,
      freightOrderId: order.id,
      contractNumber: order.pactaVehicleGroupCode ? `${order.reference} (${order.pactaVehicleGroupCode})` : order.reference,
      dealId: null,
      dealCode: order.pactaVehicleGroupCode ?? '整车运费',
      customerGroupId: null,
      customerGroupName: null,
      direction: 'outflow',
      date: order.expectedPaymentDate,
      amount: amount.toString(2),
      currency,
      status: 'allocated',
    })
  }

  if (excludedContractCount > 0) {
    warnings.add(`${excludedContractCount} 份合同缺少数量、价格、日期或账期，未纳入资金占用时间线`)
  }
  if (unscheduledOtherCostCount > 0) {
    warnings.add(`${unscheduledOtherCostCount} 笔其他费用缺少预计付款日，未纳入资金占用时间线`)
  }
  if (items.some(item => item.row.status === 'draft' && item.row.cashTimingReady)) {
    warnings.add('包含待核对草稿合同，核对生效前仅供参考')
  }
  if (items.some(item => item.row.priceBasis === 'ex_works')) {
    warnings.add('存在出厂价合同，另计运费尚未纳入资金测算')
  }

  events.sort((left, right) => left.date.localeCompare(right.date) || left.contractNumber.localeCompare(right.contractNumber))

  let cumulative = DecimalValue.fromUnits(0n)
  let minimum = DecimalValue.fromUnits(0n)
  let peakDate: string | null = null
  const timeline = [...dailyFlows.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, net]) => {
      cumulative = cumulative.add(net)
      if (minimum.isGreaterThan(cumulative)) {
        minimum = cumulative
        peakDate = date
      }
      return {
        date,
        netFlowAmount: net.toString(2),
        cumulativePosition: cumulative.toString(2),
      }
    })

  const peakCashOccupationAmount = DecimalValue.fromUnits(0n).subtract(minimum).toString(2)
  const coverage: ContractCurrencyCashSummary['coverage'] = includedContractCount === 0 && events.length === 0
    ? 'unavailable'
    : excludedContractCount > 0 || unscheduledOtherCostCount > 0
      ? 'partial'
      : 'complete'

  return {
    currency,
    peakCashOccupationAmount,
    peakDate,
    totalPurchaseOutflowAmount: totalOutflow.toString(2),
    totalSaleInflowAmount: totalInflow.toString(2),
    netCashFlowAmount: totalInflow.subtract(totalOutflow).toString(2),
    observationStartDate: timeline[0]?.date ?? null,
    observationEndDate: timeline.at(-1)?.date ?? null,
    timeline,
    events,
    includedContractCount,
    excludedContractCount,
    coverage,
    warnings: [...warnings],
  }
}

export function buildContractAnalysis(
  deals: TradeDeal[],
  contracts: LegalContract[],
  otherCosts: ReportingOtherCostContext[] = [],
  options: { month?: string; tradeType?: string; parties?: Party[]; products?: Product[]; freightOrders?: FreightOrder[] } = {},
): ContractAnalysisSummary {
  const dealsById = new Map(deals.map(deal => [deal.id, deal]))
  const partyById = new Map((options.parties ?? []).map(party => [party.id, party]))
  const productById = new Map((options.products ?? []).map(product => [product.id, product]))
  const otherCostsByContract = new Map<string, ReportingOtherCostContext[]>()
  for (const context of otherCosts) {
    if (!context.item.contractId) continue
    otherCostsByContract.set(context.item.contractId, [...(otherCostsByContract.get(context.item.contractId) ?? []), context])
  }
  const allEvaluated = contracts
    .filter(contract => (contract.status === 'effective' || contract.status === 'draft') && (!contract.dealId || dealsById.has(contract.dealId)))
    .map(contract => evaluateContract(contract, contract.dealId ? dealsById.get(contract.dealId)! : null, otherCostsByContract.get(contract.id) ?? [], partyById, productById))

  const availableMonths = collectAvailableMonths(allEvaluated)
  const availableTradeTypes = [...new Set(deals.map(deal => deal.tradeType?.trim()).filter((value): value is string => Boolean(value)))].sort((left, right) => left.localeCompare(right, 'zh-CN'))
  const tradeTypeFiltered = options.tradeType
    ? allEvaluated.filter(item => (item.deal?.tradeType?.trim() || '未分类') === options.tradeType)
    : allEvaluated
  const filtered = options.month
    ? tradeTypeFiltered.filter(item => contractMatchesMonth(item, options.month!))
    : tradeTypeFiltered

  const sortedContracts = filtered
    .map(item => item.row)
    .sort((left, right) =>
      (left.expectedCashDate ?? '9999-99-99').localeCompare(right.expectedCashDate ?? '9999-99-99')
      || left.dealCode.localeCompare(right.dealCode)
      || left.contractNumber.localeCompare(right.contractNumber),
    )

  const unscheduledContracts = sortedContracts.filter(row => !row.cashTimingReady)

  const byDealBuckets = new Map<string, EvaluatedContract[]>()
  for (const item of filtered) {
    if (!item.row.currency || !item.deal) continue
    const key = `${item.deal.id}\u0000${item.row.currency}`
    byDealBuckets.set(key, [...(byDealBuckets.get(key) ?? []), item])
  }

  const byDeal: ContractDealRow[] = [...byDealBuckets.values()].map(items => {
    const first = items[0]!
    const deal = first.deal!
    const currency = first.row.currency!
    const purchases = items.filter(item => item.row.direction === 'purchase')
    const sales = items.filter(item => item.row.direction === 'sale')
    const notes: string[] = []
    const warnings: string[] = []

    const units = new Set(items.map(item => item.row.quantityUnit).filter((unit): unit is string => Boolean(unit)))
    const quantityUnit = units.size === 1 ? [...units][0]! : null
    if (units.size > 1) warnings.push('同一业务下合同计量单位不一致')

    const purchaseQuantities = purchases.map(item => item.row.quantity)
    const saleQuantities = sales.map(item => item.row.quantity)
    const purchaseQuantity = purchases.length > 0 && purchaseQuantities.every((value): value is string => value !== null) && units.size <= 1
      ? sumDecimals(purchaseQuantities.map(value => DecimalValue.parse(value)))
      : null
    const saleQuantity = sales.length > 0 && saleQuantities.every((value): value is string => value !== null) && units.size <= 1
      ? sumDecimals(saleQuantities.map(value => DecimalValue.parse(value)))
      : null

    const taxBases = new Set(items.map(item => item.row.taxBasis).filter(Boolean))
    const mixedTaxBasis = taxBases.size > 1 || items.some(item => item.hasMixedLineTaxBasis)
    let useTaxExclusiveForProfit = false
    if (mixedTaxBasis) {
      if (items.every(item => item.taxExclusiveAmount !== null)) {
        useTaxExclusiveForProfit = true
        notes.push('采销含税口径不同，预计毛利按不含税口径折算对比')
      } else {
        warnings.push('采销含税口径不一致且部分合同缺少税率，暂无法计算毛利')
      }
    }

    const pickAmount = (item: EvaluatedContract) => useTaxExclusiveForProfit ? item.taxExclusiveAmount : item.rawAmount
    const purchaseAmounts = purchases.map(pickAmount)
    const saleAmounts = sales.map(pickAmount)
    const purchaseCost = purchases.length > 0 && purchaseAmounts.every((value): value is DecimalValue => value !== null)
      ? sumDecimals(purchaseAmounts)
      : null
    const revenue = sales.length > 0 && saleAmounts.every((value): value is DecimalValue => value !== null)
      ? sumDecimals(saleAmounts)
      : null

    const dealOtherCosts = otherCosts.filter(
      (context) =>
        (!context.item.borneBy || context.item.borneBy === 'company') &&
        context.deal?.id === deal.id &&
        context.item.currency === currency,
    )
    const relationshipCosts = dealOtherCosts.map(context => DecimalValue.parse(context.item.effectiveAmount))
    const otherCostTotal = sumDecimals(relationshipCosts)
    const directCost = sumDecimals([
      ...items.flatMap(item => item.contract.directCosts.map(cost => DecimalValue.parse(cost.amount))),
      ...relationshipCosts,
    ])

    const canCalculateMargin = Boolean(revenue && purchaseCost && !(mixedTaxBasis && !useTaxExclusiveForProfit))
    const margin = canCalculateMargin ? revenue!.subtract(purchaseCost!).subtract(directCost) : null
    const marginRate = margin && revenue ? marginRateAmount(margin, revenue) : null

    if (!purchases.length) warnings.push('缺少采购合同')
    if (!sales.length) warnings.push('缺少销售合同')
    if (purchaseQuantity && saleQuantity && !purchaseQuantity.subtract(saleQuantity).isZero()) {
      warnings.push('采购与销售合同数量不一致')
    }
    if (items.some(item => item.rawAmount === null)) warnings.push('存在框架或条款未完整合同，部分金额暂缺')
    if (items.some(item => item.row.status === 'draft')) warnings.push('包含待核对草稿合同')
    if (items.every(item => item.row.priceBasis === 'delivered')) notes.push('均为到货价，不产生运费')
    else if (items.some(item => item.row.priceBasis === 'ex_works')) warnings.push('存在出厂价合同，预计毛利尚未包含另计运费')
    else warnings.push('部分合同交付方式未填，无法判断是否另计运费')

    const cash = computeCurrencyCash(currency, items, dealOtherCosts)
    if (cash.coverage === 'unavailable') warnings.push('缺少履行/生效日期或账期，暂无法测算资金占用')
    else if (cash.coverage === 'partial') warnings.push('部分合同或费用缺少日期/账期，资金占用仅为部分覆盖')

    return {
      dealId: deal.id,
      code: deal.code,
      name: deal.name ?? null,
      tradeType: deal.tradeType ?? null,
      category: deal.category,
      productId: deal.productId,
      productName: deal.productName,
      customerGroupId: deal.customerGroupId,
      customerGroupName: deal.customerGroupName ?? deal.customerName ?? null,
      ownerAuthUserId: deal.ownerAuthUserId,
      currency,
      quantityUnit,
      purchaseContractCount: purchases.length,
      saleContractCount: sales.length,
      purchaseQuantity: purchaseQuantity?.toString(3) ?? null,
      saleQuantity: saleQuantity?.toString(3) ?? null,
      revenueAmount: revenue?.toString(2) ?? null,
      purchaseCostAmount: purchaseCost?.toString(2) ?? null,
      otherCostAmount: otherCostTotal.toString(2),
      directCostAmount: directCost.toString(2),
      contributionMarginAmount: margin?.toString(2) ?? null,
      marginRate,
      health: margin && marginRate ? classifyBusinessHealth(margin.toString(2), marginRate) : null,
      peakCashOccupationAmount: cash.coverage === 'unavailable' ? null : cash.peakCashOccupationAmount,
      peakDate: cash.peakDate,
      cashCoverage: cash.coverage,
      coverage: warnings.length ? 'partial' as const : 'complete' as const,
      notes,
      warnings,
    }
  }).sort((left, right) => left.code.localeCompare(right.code) || left.currency.localeCompare(right.currency))

  const currencies = [...new Set(filtered.map(item => item.row.currency).filter((value): value is Currency => Boolean(value)))].sort()

  const scopeOtherCostsFor = (currency: Currency, scopeDealIds: Set<string>, scopeContractIds: Set<string>) =>
    otherCosts.filter(context =>
      context.item.currency === currency
      && ((context.deal && scopeDealIds.has(context.deal.id)) || (context.item.contractId && scopeContractIds.has(context.item.contractId))),
    )

  const byCurrency: ContractCurrencyOverview[] = currencies.map(currency => {
    const currencyItems = filtered.filter(item => item.row.currency === currency)
    const currencyDeals = byDeal.filter(row => row.currency === currency)
    const currencyDealIds = new Set(currencyDeals.map(row => row.dealId))
    const currencyContractIds = new Set(currencyItems.map(item => item.row.contractId))
    const currencyOtherCosts = scopeOtherCostsFor(currency, currencyDealIds, currencyContractIds)
    const currencyFreightOrders = (options.freightOrders ?? []).filter(order =>
      order.borneBy === 'company'
      && (order.currency ?? 'CNY') === currency
      && Boolean(order.expectedPaymentDate)
      && (!options.month || order.expectedPaymentDate!.startsWith(`${options.month}-`)),
    )
    const cash = computeCurrencyCash(currency, currencyItems, currencyOtherCosts, currencyFreightOrders)
    const warnings = new Set<string>(cash.warnings)

    // Exclude pure framework contracts (documentNature === 'framework') and override addendums from
    // executable revenue/purchase sums to strictly eliminate parent-child double counting (TRADA-15 Rule 2.2).
    const isFrameworkPool = (item: EvaluatedContract) => item.contract.documentNature === 'framework'
    const isOverrideAddendum = (item: EvaluatedContract) =>
      item.contract.documentNature === 'addendum' && item.contract.addendumMode === 'override'
    const executableItems = currencyItems.filter((item) => !isFrameworkPool(item) && !isOverrideAddendum(item))
    const frameworkItems = currencyItems.filter((item) => isFrameworkPool(item))

    const saleRawAmounts = executableItems.filter(item => item.row.direction === 'sale' && item.rawAmount !== null).map(item => item.rawAmount!)
    const purchaseRawAmounts = executableItems.filter(item => item.row.direction === 'purchase' && item.rawAmount !== null).map(item => item.rawAmount!)
    const hasSaleMissing = executableItems.some(item => item.row.direction === 'sale' && item.rawAmount === null)
    const hasPurchaseMissing = executableItems.some(item => item.row.direction === 'purchase' && item.rawAmount === null)

    const frameworkPoolAmounts = frameworkItems.filter(item => item.rawAmount !== null).map(item => item.rawAmount!)
    const frameworkPoolScale = frameworkPoolAmounts.length > 0 ? sumDecimals(frameworkPoolAmounts) : null
    const frameworkIdsInCurrency = new Set(frameworkItems.map(item => item.contract.id))
    const childrenOfFrameworksAmounts = executableItems
      .filter(item => item.contract.parentContractId && frameworkIdsInCurrency.has(item.contract.parentContractId) && item.rawAmount !== null)
      .map(item => item.rawAmount!)
    const frameworkRemainingUnconverted = frameworkPoolScale
      ? frameworkPoolScale.subtract(sumDecimals(childrenOfFrameworksAmounts))
      : null

    const estimatedRevenue = saleRawAmounts.length > 0 ? sumDecimals(saleRawAmounts) : null
    const estimatedPurchaseCost = purchaseRawAmounts.length > 0 ? sumDecimals(purchaseRawAmounts) : null
    const estimatedOtherCost = sumDecimals(currencyOtherCosts.map(context => DecimalValue.parse(context.item.effectiveAmount)))
    const estimatedDirectCost = sumDecimals([
      ...currencyItems.flatMap(item => item.contract.directCosts.map(cost => DecimalValue.parse(cost.amount))),
      ...currencyOtherCosts.map(context => DecimalValue.parse(context.item.effectiveAmount)),
    ])

    const pricedDeals = currencyDeals.filter(row => row.contributionMarginAmount !== null)
    const unpricedDealCount = currencyDeals.length - pricedDeals.length
    const estimatedMargin = pricedDeals.length > 0
      ? sumDecimals(pricedDeals.map(row => DecimalValue.parse(row.contributionMarginAmount!)))
      : null
    const pricedRevenue = pricedDeals.length > 0
      ? sumDecimals(pricedDeals.map(row => DecimalValue.parse(row.revenueAmount ?? '0')))
      : null
    const estimatedMarginRate = estimatedMargin && pricedRevenue && !pricedRevenue.isZero()
      ? marginRateAmount(estimatedMargin, pricedRevenue)
      : null

    if (hasSaleMissing || hasPurchaseMissing) warnings.add('部分框架或未填完整合同缺少金额，汇总金额仅含已明确条款')
    if (unpricedDealCount > 0) warnings.add(`${unpricedDealCount} 笔业务缺少采销完整条款，未计入预计毛利汇总`)

    return {
      currency,
      contractCount: currencyItems.length,
      purchaseContractCount: currencyItems.filter(item => item.row.direction === 'purchase').length,
      saleContractCount: currencyItems.filter(item => item.row.direction === 'sale').length,
      effectiveContractCount: currencyItems.filter(item => item.row.status === 'effective').length,
      draftContractCount: currencyItems.filter(item => item.row.status === 'draft').length,
      frameworkContractCount: currencyItems.filter(item => item.row.contractStructure === 'framework').length,
      gapContractCount: currencyItems.filter(item => item.row.gaps.length > 0).length,
      estimatedRevenueAmount: estimatedRevenue?.toString(2) ?? null,
      estimatedPurchaseCostAmount: estimatedPurchaseCost?.toString(2) ?? null,
      estimatedOtherCostAmount: estimatedOtherCost.toString(2),
      estimatedDirectCostAmount: estimatedDirectCost.toString(2),
      estimatedContributionMarginAmount: estimatedMargin?.toString(2) ?? null,
      estimatedContributionMarginRate: estimatedMarginRate,
      frameworkPoolScaleAmount: frameworkPoolScale?.toString(2) ?? null,
      frameworkRemainingUnconvertedAmount: frameworkRemainingUnconverted?.toString(2) ?? null,
      cash,
      warnings: [...warnings],
    }
  })

  const customerBuckets = new Map<string, EvaluatedContract[]>()
  for (const item of filtered) {
    if (!item.row.currency) continue
    const groupKey = item.row.customerGroupId ?? '__unassigned__'
    const key = `${groupKey}\u0000${item.row.currency}`
    customerBuckets.set(key, [...(customerBuckets.get(key) ?? []), item])
  }

  const byCustomer: ContractCustomerRow[] = [...customerBuckets.values()].map(items => {
    const first = items[0]!
    const currency = first.row.currency!
    const customerGroupId = first.row.customerGroupId
    const customerGroupName = first.row.customerGroupName ?? '未归类往来集团'
    const customerDealIds = new Set(items.filter(item => item.deal !== null).map(item => item.deal!.id))
    const customerContractIds = new Set(items.map(item => item.row.contractId))
    const customerDeals = byDeal.filter(row => row.currency === currency && customerDealIds.has(row.dealId))
    const customerOtherCosts = scopeOtherCostsFor(currency, customerDealIds, customerContractIds)
    const cash = computeCurrencyCash(currency, items, customerOtherCosts)
    const warnings = new Set<string>(cash.warnings)

    const saleAmounts = items.filter(item => item.row.direction === 'sale' && item.rawAmount !== null).map(item => item.rawAmount!)
    const purchaseAmounts = items.filter(item => item.row.direction === 'purchase' && item.rawAmount !== null).map(item => item.rawAmount!)
    const estimatedRevenue = saleAmounts.length > 0 ? sumDecimals(saleAmounts) : null
    const estimatedPurchaseCost = purchaseAmounts.length > 0 ? sumDecimals(purchaseAmounts) : null
    const estimatedOtherCost = sumDecimals(customerOtherCosts.map(context => DecimalValue.parse(context.item.effectiveAmount)))
    const estimatedDirectCost = sumDecimals([
      ...items.flatMap(item => item.contract.directCosts.map(cost => DecimalValue.parse(cost.amount))),
      ...customerOtherCosts.map(context => DecimalValue.parse(context.item.effectiveAmount)),
    ])

    const pricedDeals = customerDeals.filter(row => row.contributionMarginAmount !== null)
    const estimatedMargin = pricedDeals.length > 0
      ? sumDecimals(pricedDeals.map(row => DecimalValue.parse(row.contributionMarginAmount!)))
      : null
    const pricedRevenue = pricedDeals.length > 0
      ? sumDecimals(pricedDeals.map(row => DecimalValue.parse(row.revenueAmount ?? '0')))
      : null
    const estimatedMarginRate = estimatedMargin && pricedRevenue && !pricedRevenue.isZero()
      ? marginRateAmount(estimatedMargin, pricedRevenue)
      : null

    if (customerDeals.length > pricedDeals.length) {
      warnings.add(`${customerDeals.length - pricedDeals.length} 笔业务缺少采销完整条款，未计入利润汇总`)
    }

    return {
      customerGroupId,
      customerGroupName,
      currency,
      dealCount: customerDealIds.size,
      contractCount: items.length,
      purchaseContractCount: items.filter(item => item.row.direction === 'purchase').length,
      saleContractCount: items.filter(item => item.row.direction === 'sale').length,
      frameworkContractCount: items.filter(item => item.row.contractStructure === 'framework').length,
      gapContractCount: items.filter(item => item.row.gaps.length > 0).length,
      estimatedRevenueAmount: estimatedRevenue?.toString(2) ?? null,
      estimatedPurchaseCostAmount: estimatedPurchaseCost?.toString(2) ?? null,
      estimatedOtherCostAmount: estimatedOtherCost.toString(2),
      estimatedDirectCostAmount: estimatedDirectCost.toString(2),
      estimatedContributionMarginAmount: estimatedMargin?.toString(2) ?? null,
      estimatedContributionMarginRate: estimatedMarginRate,
      health: estimatedMargin && estimatedMarginRate ? classifyBusinessHealth(estimatedMargin.toString(2), estimatedMarginRate) : null,
      totalPurchaseOutflowAmount: cash.totalPurchaseOutflowAmount,
      totalSaleInflowAmount: cash.totalSaleInflowAmount,
      peakCashOccupationAmount: cash.coverage === 'unavailable' ? null : cash.peakCashOccupationAmount,
      peakDate: cash.peakDate,
      cashCoverage: cash.coverage,
      warnings: [...warnings],
    }
  }).sort((left, right) => left.customerGroupName.localeCompare(right.customerGroupName, 'zh-CN') || left.currency.localeCompare(right.currency))

  const tradeTypeBuckets = new Map<string, EvaluatedContract[]>()
  for (const item of filtered) {
    if (!item.row.currency) continue
    const rawType = item.deal?.tradeType?.trim() || '__unclassified__'
    const key = `${rawType}\u0000${item.row.currency}`
    tradeTypeBuckets.set(key, [...(tradeTypeBuckets.get(key) ?? []), item])
  }

  const byTradeType: ContractTradeTypeRow[] = [...tradeTypeBuckets.entries()].map(([bucketKey, items]) => {
    const rawType = bucketKey.split('\u0000')[0]!
    const isUnclassified = rawType === '__unclassified__'
    const tradeType = isUnclassified ? '未分类' : rawType
    const currency = items[0]!.row.currency!
    const typeDealIds = new Set(items.filter(item => item.deal !== null).map(item => item.deal!.id))
    const typeContractIds = new Set(items.map(item => item.row.contractId))
    const typeDeals = byDeal.filter(row => row.currency === currency && typeDealIds.has(row.dealId))
    const typeOtherCosts = scopeOtherCostsFor(currency, typeDealIds, typeContractIds)
    const cash = computeCurrencyCash(currency, items, typeOtherCosts)
    const warnings = new Set<string>(cash.warnings)

    const saleAmounts = items.filter(item => item.row.direction === 'sale' && item.rawAmount !== null).map(item => item.rawAmount!)
    const purchaseAmounts = items.filter(item => item.row.direction === 'purchase' && item.rawAmount !== null).map(item => item.rawAmount!)
    const estimatedRevenue = saleAmounts.length > 0 ? sumDecimals(saleAmounts) : null
    const estimatedPurchaseCost = purchaseAmounts.length > 0 ? sumDecimals(purchaseAmounts) : null
    const estimatedOtherCost = sumDecimals(typeOtherCosts.map(context => DecimalValue.parse(context.item.effectiveAmount)))
    const estimatedDirectCost = sumDecimals([
      ...items.flatMap(item => item.contract.directCosts.map(cost => DecimalValue.parse(cost.amount))),
      ...typeOtherCosts.map(context => DecimalValue.parse(context.item.effectiveAmount)),
    ])

    const pricedDeals = typeDeals.filter(row => row.contributionMarginAmount !== null)
    const estimatedMargin = pricedDeals.length > 0
      ? sumDecimals(pricedDeals.map(row => DecimalValue.parse(row.contributionMarginAmount!)))
      : null
    const pricedRevenue = pricedDeals.length > 0
      ? sumDecimals(pricedDeals.map(row => DecimalValue.parse(row.revenueAmount ?? '0')))
      : null
    const estimatedMarginRate = estimatedMargin && pricedRevenue && !pricedRevenue.isZero()
      ? marginRateAmount(estimatedMargin, pricedRevenue)
      : null

    if (typeDeals.length > pricedDeals.length) {
      warnings.add(`${typeDeals.length - pricedDeals.length} 个合同组缺少采销完整条款，未计入利润汇总`)
    }

    return {
      tradeType,
      isUnclassified,
      currency,
      dealCount: typeDealIds.size,
      contractCount: items.length,
      purchaseContractCount: items.filter(item => item.row.direction === 'purchase').length,
      saleContractCount: items.filter(item => item.row.direction === 'sale').length,
      estimatedRevenueAmount: estimatedRevenue?.toString(2) ?? null,
      estimatedPurchaseCostAmount: estimatedPurchaseCost?.toString(2) ?? null,
      estimatedOtherCostAmount: estimatedOtherCost.toString(2),
      estimatedDirectCostAmount: estimatedDirectCost.toString(2),
      estimatedContributionMarginAmount: estimatedMargin?.toString(2) ?? null,
      estimatedContributionMarginRate: estimatedMarginRate,
      health: estimatedMargin && estimatedMarginRate ? classifyBusinessHealth(estimatedMargin.toString(2), estimatedMarginRate) : null,
      totalPurchaseOutflowAmount: cash.totalPurchaseOutflowAmount,
      totalSaleInflowAmount: cash.totalSaleInflowAmount,
      peakCashOccupationAmount: cash.coverage === 'unavailable' ? null : cash.peakCashOccupationAmount,
      peakDate: cash.peakDate,
      cashCoverage: cash.coverage,
      warnings: [...warnings],
    }
  }).sort((left, right) => {
    if (left.isUnclassified !== right.isUnclassified) return left.isUnclassified ? 1 : -1
    return left.tradeType.localeCompare(right.tradeType, 'zh-CN') || left.currency.localeCompare(right.currency)
  })

  const byMonth: ContractMonthRow[] = []
  for (const currencyOverview of byCurrency) {
    const currency = currencyOverview.currency
    const currencyItems = filtered.filter(item => item.row.currency === currency)
    const months = new Set<string>()
    for (const item of currencyItems) {
      if (item.cashEvents.length > 0) {
        for (const event of item.cashEvents) months.add(event.date.slice(0, 7))
      } else if (item.row.expectedCashDate) months.add(item.row.expectedCashDate.slice(0, 7))
      else if (item.row.cashBaseDate) months.add(item.row.cashBaseDate.slice(0, 7))
    }
    const sortedMonths = [...months].sort()
    const timelineByMonth = new Map<string, typeof currencyOverview.cash.timeline>()
    for (const point of currencyOverview.cash.timeline) {
      const m = point.date.slice(0, 7)
      timelineByMonth.set(m, [...(timelineByMonth.get(m) ?? []), point])
    }

    let runningEndPosition = DecimalValue.fromUnits(0n)
    for (const month of sortedMonths) {
      const monthEvents = currencyOverview.cash.events.filter(event => event.date.startsWith(`${month}-`))
      const purchaseOutflow = sumDecimals(monthEvents.filter(event => event.direction === 'outflow').map(event => DecimalValue.parse(event.amount)))
      const saleInflow = sumDecimals(monthEvents.filter(event => event.direction === 'inflow').map(event => DecimalValue.parse(event.amount)))
      const netCashFlow = saleInflow.subtract(purchaseOutflow)

      const monthTimeline = timelineByMonth.get(month) ?? []
      let minPosition = runningEndPosition
      let peakDate: string | null = minPosition.isGreaterThan(DecimalValue.fromUnits(0n)) || minPosition.isZero() ? null : `${month}-01`
      for (const point of monthTimeline) {
        const position = DecimalValue.parse(point.cumulativePosition)
        if (minPosition.isGreaterThan(position)) {
          minPosition = position
          peakDate = point.date
        }
        runningEndPosition = position
      }
      const monthPeak = DecimalValue.fromUnits(0n).subtract(minPosition)
      const peakOccupation = monthPeak.isGreaterThan(DecimalValue.fromUnits(0n)) ? monthPeak : DecimalValue.fromUnits(0n)
      if (peakOccupation.isZero()) peakDate = null

      const monthContracts = currencyItems.filter(item => {
        const anchor = item.row.expectedCashDate ?? item.row.cashBaseDate
        return anchor?.startsWith(`${month}-`)
      })
      const monthRevenue = sumDecimals(monthContracts.filter(item => item.row.direction === 'sale' && item.rawAmount !== null).map(item => item.rawAmount!))
      const monthPurchase = sumDecimals(monthContracts.filter(item => item.row.direction === 'purchase' && item.rawAmount !== null).map(item => item.rawAmount!))
      const monthDirect = sumDecimals(monthContracts.flatMap(item => item.contract.directCosts.map(cost => DecimalValue.parse(cost.amount))))
      const hasSale = monthContracts.some(item => item.row.direction === 'sale' && item.rawAmount !== null)
      const hasPurchase = monthContracts.some(item => item.row.direction === 'purchase' && item.rawAmount !== null)
      const monthMargin = hasSale && hasPurchase ? monthRevenue.subtract(monthPurchase).subtract(monthDirect) : null
      const warnings: string[] = []
      if (monthContracts.some(item => !item.row.cashTimingReady)) warnings.push('当月含缺少账期或金额的合同，资金流未完整计入')
      if (!hasSale || !hasPurchase) warnings.push('当月仅含单边采销合同，暂不计算当月利润')

      byMonth.push({
        month,
        currency,
        contractCount: monthContracts.length,
        purchaseOutflowAmount: purchaseOutflow.toString(2),
        saleInflowAmount: saleInflow.toString(2),
        netCashFlowAmount: netCashFlow.toString(2),
        monthPeakCashOccupationAmount: peakOccupation.toString(2),
        monthPeakDate: peakDate,
        estimatedRevenueAmount: monthRevenue.toString(2),
        estimatedPurchaseCostAmount: monthPurchase.toString(2),
        estimatedDirectCostAmount: monthDirect.toString(2),
        estimatedContributionMarginAmount: monthMargin?.toString(2) ?? null,
        warnings,
      })
    }
  }

  return {
    availableMonths,
    availableTradeTypes,
    totalContractCount: sortedContracts.length,
    effectiveContractCount: sortedContracts.filter(row => row.status === 'effective').length,
    draftContractCount: sortedContracts.filter(row => row.status === 'draft').length,
    frameworkContractCount: sortedContracts.filter(row => row.contractStructure === 'framework').length,
    gapContractCount: sortedContracts.filter(row => row.gaps.length > 0).length,
    byCurrency,
    byDeal,
    byCustomer,
    byTradeType,
    byMonth,
    contracts: sortedContracts,
    unscheduledContracts,
  }
}
