import { describe, expect, it } from 'vitest'

import type { Execution, LegalContract, OtherCostItem, SettlementPeriod, TradeDeal } from './domain.js'
import { buildFullCyclePortfolio, buildReportingAnalytics, calculateContributionMarginRate, calculateEstimatedPeakCashOccupation, classifyBusinessHealth, deriveCashBaseDates, HEALTHY_MARGIN_RATE_THRESHOLD_PERCENT } from './reporting.js'

const deal: TradeDeal = {
  id: 'deal-1', code: '20260811-KH-001', productId: 'product-1', productName: '薯条', category: '冻品', customerGroupId: 'group-1', customerGroupName: '客户集团', customerPartyId: 'customer-1', customerName: '客户甲', ownerAuthUserId: 'sales-1',
  committedQuantity: null, executionStartDate: null, executionEndDate: null, currency: null, status: 'active', currentTermsVersion: 0, terms: [],
  createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
}

function execution(id: string, date: string, quantity: string, revenue: string, purchase: string, freight = '0.00', direct = '0.00', margin = '0.00'): Execution {
  return {
    id, dealId: deal.id, termsVersion: null, purchaseContractId: 'purchase', saleContractId: 'sale', purchaseContractRevisionId: 'purchase-r1', saleContractRevisionId: 'sale-r1',
    executionDate: date, quantity, reference: '', status: 'posted', createdByAuthUserId: 'sales-1', createdAt: `${date}T00:00:00.000Z`,
    profitSnapshot: {
      id: `${id}-profit`, executionId: id, dealId: deal.id, termsVersion: null, revision: 1, policyVersion: 'richer-contribution-v1', taxBasis: 'tax_inclusive', quantity,
      revenueAmount: revenue, purchaseCostAmount: purchase, freightCostAmount: freight, allocatedDirectCostAmount: direct,
      contributionMarginAmount: margin, contributionMarginRate: '0.00', inputHash: id, createdAt: `${date}T00:00:00.000Z`,
    },
  }
}

function settlement(direction: SettlementPeriod['direction'], status: SettlementPeriod['status'], periodEnd: string): SettlementPeriod {
  const id = `${direction}-${status}`
  return {
    id, dealId: deal.id, contractId: direction === 'payable' ? 'purchase' : 'sale', partyId: direction, direction,
    periodStart: '2026-08-01', periodEnd, status, currentRevision: 1,
    revisions: [{ id: `${id}-r1`, periodId: id, revisionNumber: 1, status: 'confirmed', totalConfirmedAmount: '1.00', confirmedByAuthUserId: 'finance', confirmedAt: '2026-08-16T00:00:00.000Z', lines: [{ id: `${id}-line`, revisionId: `${id}-r1`, executionId: 'e1', estimatedAmount: '1.00', confirmedAmount: '1.00', adjustmentAmount: '0.00' }] }],
    adjustments: [], createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-16T00:00:00.000Z',
  }
}

function contract(id: string, direction: LegalContract['direction'], quantity: string, unitPrice: string, directCost: string, priceBasis: LegalContract['priceBasis'] = 'delivered'): LegalContract {
  return {
    id, dealId: deal.id, direction, contractStructure: 'complete', ownEntityId: 'own-1', partyId: `${direction}-party`, customerTitleId: null,
    contractNumber: id, currency: 'CNY', quantity, quantityUnit: '吨', pricingMode: 'unit_price', unitPrice, totalAmount: null,
    taxBasis: 'tax_inclusive', taxRate: '13.00', priceBasis, paymentDays: direction === 'purchase' ? 0 : 30,
    executionStartDate: '2026-08-01', executionEndDate: '2026-12-31', directCosts: directCost === '0.00' ? [] : [{ id: `${id}-cost`, label: '合同其他费用', amount: directCost, allocationPolicy: 'quantity' }],
    signedDate: '2026-07-01', effectiveDate: '2026-08-01', expiryDate: '2026-12-31', status: 'effective', currentRevision: 1, updatedAt: '2026-08-01T00:00:00.000Z', revisions: [], createdAt: '2026-08-01T00:00:00.000Z',
  }
}

describe('Richer reporting analytics', () => {
  it('uses an explicit five-percent threshold for loss, thin, and healthy business health', () => {
    expect(HEALTHY_MARGIN_RATE_THRESHOLD_PERCENT).toBe('5.00')
    expect(classifyBusinessHealth('-0.01', '-0.01')).toBe('loss')
    expect(classifyBusinessHealth('1.00', '4.99')).toBe('thin')
    expect(classifyBusinessHealth('1.00', '5.00')).toBe('healthy')
  })

  it('calculates the portfolio rate centrally and declines mixed or zero-revenue precision', () => {
    expect(calculateContributionMarginRate('1000.00', '92.00')).toBe('9.20')
    expect(calculateContributionMarginRate('0.00', '0.00')).toBeNull()
    expect(calculateContributionMarginRate(null, null)).toBeNull()
  })

  it('uses confirmed settlement period ends independently by cash direction', () => {
    const row = execution('e1', '2026-08-05', '1.000', '100.00', '80.00')
    expect(deriveCashBaseDates(row, [settlement('payable', 'confirmed', '2026-08-10'), settlement('receivable', 'under_review', '2026-08-15')])).toEqual({
      purchaseCashBaseDate: '2026-08-10',
      confirmedPurchaseAmount: '1.00',
      saleCashBaseDate: '2026-08-05',
    })
    expect(deriveCashBaseDates(row, [settlement('payable', 'reopened', '2026-08-10'), settlement('receivable', 'confirmed', '2026-08-15')])).toEqual({
      purchaseCashBaseDate: '2026-08-05',
      saleCashBaseDate: '2026-08-15',
      confirmedSaleAmount: '1.00',
    })
  })

  it('includes dated warehousing and replaces purchase estimates with confirmed settlement amounts', () => {
    const row = execution('e1', '2026-08-01', '1.000', '150.00', '100.00')
    const payable = settlement('payable', 'confirmed', '2026-08-01')
    payable.revisions[0]!.lines[0]!.confirmedAmount = '125.00'
    const item: OtherCostItem = {
      id: 'warehouse', dealId: deal.id, contractLinkId: 'link', purchaseContractId: 'purchase', saleContractId: 'sale',
      costType: 'warehousing', label: '仓储费', currency: 'CNY', periodStart: null, periodEnd: null,
      expectedPaymentDate: '2026-08-02', notes: '', entries: [], estimatedAmount: '30.00', actualAmount: '0.00',
      offsetAmount: '0.00', effectiveAmount: '30.00', varianceAmount: null, status: 'estimated',
      createdByAuthUserId: 'finance', createdAt: row.createdAt, updatedAt: row.createdAt,
    }
    for (const [periods, peakAmount] of [[[], '130.00'], [[payable], '155.00']] as const) {
      const context = {
        execution: row, deal, currency: 'CNY' as const, quantityUnit: '吨',
        purchasePaymentDays: 0, salePaymentDays: 10, ...deriveCashBaseDates(row, [...periods]),
      }
      const analytics = buildReportingAnalytics([context], [], [{ item, deal, quantityUnit: '吨' }])
      expect(analytics.estimatedPeakCashOccupation).toMatchObject({ peakAmount, coverage: 'complete' })
      expect(analytics.portfolio[0]?.cashOccupation).toMatchObject({ peakAmount, coverage: 'complete' })
      const undated = [
        { item: { ...item, expectedPaymentDate: null }, deal, quantityUnit: '吨' },
        { item: { ...item, id: 'offset', expectedPaymentDate: null, effectiveAmount: '-30.00' }, deal, quantityUnit: '吨' },
      ]
      const partial = buildReportingAnalytics([context], [], undated).estimatedPeakCashOccupation
      expect(partial.coverage).toBe('partial')
      expect(partial.excludedComponents).toHaveLength(2)
    }
  })

  it('aggregates deal health and daily margin trend with decimal-string outputs', () => {
    const contexts = [
      { execution: execution('e1', '2026-08-01', '10000.000', '870000.00', '710000.00', '80000.00', '0.00', '80000.00'), deal, currency: 'CNY' as const, quantityUnit: '吨', purchasePaymentDays: 0, salePaymentDays: 15, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' },
      { execution: execution('e2', '2026-08-01', '7000.000', '609000.00', '497000.00', '56000.00', '0.00', '56000.00'), deal, currency: 'CNY' as const, quantityUnit: '吨', purchasePaymentDays: 0, salePaymentDays: 15, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' },
    ]
    const result = buildReportingAnalytics(contexts)
    expect(result.portfolio).toEqual([expect.objectContaining({
      dealId: deal.id, quantityUnit: '吨', quantity: '17000.000', revenueAmount: '1479000.00', purchaseCostAmount: '1207000.00', freightCostAmount: '136000.00',
      contributionMarginAmount: '136000.00', marginRate: '9.20', unitMargin: '8.00', health: 'healthy',
      cashOccupation: expect.objectContaining({ currency: 'CNY', peakAmount: '1207000.00', peakDate: '2026-08-01', coverage: 'partial' }),
    })])
    expect(result.marginTrend).toEqual([{ date: '2026-08-01', currency: 'CNY', quantityUnit: '吨', quantity: '17000.000', contributionMarginAmount: '136000.00', unitMargin: '8.00' }])
  })

  it('keeps current-progress quantities in separate rows when frozen units differ', () => {
    const common = { deal, currency: 'CNY' as const, purchasePaymentDays: 0, salePaymentDays: 10, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' }
    const result = buildReportingAnalytics([
      { ...common, execution: execution('e-ton', '2026-08-01', '1.000', '100.00', '80.00', '0.00', '0.00', '20.00'), quantityUnit: '吨' },
      { ...common, execution: execution('e-box', '2026-08-01', '2.000', '200.00', '160.00', '0.00', '0.00', '40.00'), quantityUnit: '箱' },
    ])
    expect(result.portfolio).toHaveLength(2)
    expect(result.portfolio).toEqual(expect.arrayContaining([
      expect.objectContaining({ quantityUnit: '吨', quantity: '1.000', cashOccupation: expect.objectContaining({ peakAmount: '240.00', peakDate: '2026-08-01' }) }),
      expect.objectContaining({ quantityUnit: '箱', quantity: '2.000', cashOccupation: expect.objectContaining({ peakAmount: '240.00', peakDate: '2026-08-01' }) }),
    ]))
    expect(result.marginTrend).toEqual(expect.arrayContaining([
      expect.objectContaining({ quantityUnit: '吨', quantity: '1.000', unitMargin: '20.00' }),
      expect.objectContaining({ quantityUnit: '箱', quantity: '2.000', unitMargin: '20.00' }),
    ]))
  })

  it('does not present row-level cash occupation when a core cash timing is missing', () => {
    const result = buildReportingAnalytics([{
      execution: execution('e-untimed', '2026-08-01', '1.000', '100.00', '80.00', '0.00', '0.00', '20.00'),
      deal,
      currency: 'CNY',
      quantityUnit: '吨',
      purchasePaymentDays: null,
      salePaymentDays: 0,
      purchaseCashBaseDate: '2026-08-01',
      saleCashBaseDate: '2026-08-01',
    }])
    expect(result.portfolio[0]!.cashOccupation).toMatchObject({ coverage: 'unavailable', peakAmount: null, peakDate: null })
    expect(result.portfolio[0]!.cashOccupation.warnings).toContain('部分采购成本缺少冻结的付款账期，未纳入预计峰值现金占用')
  })

  it('builds a full-cycle contract projection while requiring an execution plan for cash occupation', () => {
    const rows = buildFullCyclePortfolio([deal], [
      contract('purchase-1', 'purchase', '100.000', '80.00', '100.00'),
      contract('sale-1', 'sale', '100.000', '100.00', '50.00'),
    ])
    expect(rows).toEqual([expect.objectContaining({
      dealId: deal.id,
      currency: 'CNY',
      quantityUnit: '吨',
      purchaseQuantity: '100.000',
      saleQuantity: '100.000',
      revenueAmount: '10000.00',
      purchaseCostAmount: '8000.00',
      directCostAmount: '150.00',
      contributionMarginAmount: '1850.00',
      marginRate: '18.50',
      health: 'healthy',
      coverage: 'partial',
      notes: ['均为到货价，不产生运费'],
      cashOccupation: { currency: 'CNY', peakAmount: null, peakDate: null, coverage: 'execution_plan_required', warnings: ['缺少预计执行日期或分批计划，暂无法测算全周期最大资金占用'] },
    })])
    expect(rows[0]!.warnings).not.toEqual(expect.arrayContaining([expect.stringContaining('计划运费')]))
  })

  it('discloses separately priced freight only when an effective contract uses an ex-works price', () => {
    const rows = buildFullCyclePortfolio([deal], [
      contract('purchase-1', 'purchase', '100.000', '80.00', '0.00', 'ex_works'),
      contract('sale-1', 'sale', '100.000', '100.00', '0.00'),
    ])
    expect(rows[0]!.notes).toEqual([])
    expect(rows[0]!.warnings).toContain('存在出厂价合同，预计毛利尚未包含另计运费')
  })

  it('does not invent full-cycle income or margin while one contract direction is missing', () => {
    const rows = buildFullCyclePortfolio([deal], [contract('purchase-1', 'purchase', '100.000', '80.00', '0.00')])
    expect(rows[0]).toMatchObject({ revenueAmount: null, purchaseCostAmount: '8000.00', contributionMarginAmount: null, marginRate: null, health: null, coverage: 'partial' })
    expect(rows[0]!.warnings).toContain('缺少已生效销售合同')
  })

  it('nets same-day Shanghai calendar cash events and reports excluded untimed costs as partial coverage', () => {
    const contexts = [
      { execution: execution('e1', '2026-08-01', '10.000', '1000.00', '800.00', '50.00', '20.00', '130.00'), deal, currency: 'CNY' as const, quantityUnit: '吨', purchasePaymentDays: 0, salePaymentDays: 15, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' },
      { execution: execution('e2', '2026-08-16', '5.000', '500.00', '400.00', '0.00', '0.00', '100.00'), deal, currency: 'CNY' as const, quantityUnit: '吨', purchasePaymentDays: 0, salePaymentDays: 0, purchaseCashBaseDate: '2026-08-16', saleCashBaseDate: '2026-08-16' },
    ]
    const cash = calculateEstimatedPeakCashOccupation(contexts)
    expect(cash).toMatchObject({ coverage: 'partial', peakAmount: '800.00', peakDate: '2026-08-01', observationStartDate: '2026-08-01', observationEndDate: '2026-08-16' })
    expect(cash.timeline).toEqual([
      { date: '2026-08-01', netFlowAmount: '-800.00', cumulativePosition: '-800.00' },
      { date: '2026-08-16', netFlowAmount: '1100.00', cumulativePosition: '300.00' },
    ])
    expect(cash.excludedComponents).toEqual(expect.arrayContaining([
      { component: 'freight', amount: '50.00', reason: '缺少明确付款日期' },
      { component: 'direct_cost', amount: '20.00', reason: '缺少明确付款日期' },
    ]))
    expect(cash.peakComponents).toEqual([{ executionId: 'e1', dealId: deal.id, component: 'purchase_cost', date: '2026-08-01', amount: '800.00', direction: 'outflow', status: 'estimated' }])
  })

  it('includes structured contract extra amounts in cash without folding them into order prices', () => {
    const cash = calculateEstimatedPeakCashOccupation([
      { execution: execution('e1', '2026-08-01', '1.000', '100.00', '80.00'), deal, currency: 'CNY', quantityUnit: '吨', purchasePaymentDays: 0, salePaymentDays: 0, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' },
    ], [{ deal, item: { id: 'amount-1', contractId: 'purchase-1', legalEventId: null, executionId: null, settlementPeriodId: null, amountType: 'penalty', financialEffect: 'increase_payable', amount: '50.00', currency: 'CNY', occurredOn: '2026-08-01', expectedPaymentDate: '2026-08-01', status: 'confirmed', reason: '逾期违约金', notes: '', evidenceDocumentId: null, createdByAuthUserId: 'finance-1', createdAt: '2026-08-01T00:00:00Z' } }])
    expect(cash).toMatchObject({ coverage: 'complete', peakAmount: '30.00', peakDate: '2026-08-01', observationStartDate: '2026-08-01', observationEndDate: '2026-08-01' })
    expect(cash.timeline).toEqual([{ date: '2026-08-01', netFlowAmount: '-30.00', cumulativePosition: '-30.00' }])
    expect(cash.peakComponents).toContainEqual({ executionId: null, contractAmountItemId: 'amount-1', dealId: deal.id, component: 'contract_amount', date: '2026-08-01', amount: '50.00', direction: 'outflow', status: 'confirmed' })
    expect(cash.includedComponents).toContain('contract_amount')
  })
})
