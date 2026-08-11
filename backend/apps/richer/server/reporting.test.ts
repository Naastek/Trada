import { describe, expect, it } from 'vitest'

import type { Execution, SettlementPeriod, TradeDeal } from './domain.js'
import { buildReportingAnalytics, calculateContributionMarginRate, calculateEstimatedPeakCashOccupation, classifyBusinessHealth, deriveCashBaseDates, HEALTHY_MARGIN_RATE_THRESHOLD_PERCENT } from './reporting.js'

const deal: TradeDeal = {
  id: 'deal-1', code: '20260811-KH-001', productId: 'product-1', productName: '薯条', category: '冻品', customerPartyId: 'customer-1', customerName: '客户甲', ownerAuthUserId: 'sales-1',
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
      saleCashBaseDate: '2026-08-05',
    })
    expect(deriveCashBaseDates(row, [settlement('payable', 'reopened', '2026-08-10'), settlement('receivable', 'confirmed', '2026-08-15')])).toEqual({
      purchaseCashBaseDate: '2026-08-05',
      saleCashBaseDate: '2026-08-15',
    })
  })

  it('aggregates deal health and daily margin trend with decimal-string outputs', () => {
    const contexts = [
      { execution: execution('e1', '2026-08-01', '10000.000', '870000.00', '710000.00', '80000.00', '0.00', '80000.00'), deal, currency: 'CNY' as const, purchasePaymentDays: 0, salePaymentDays: 15, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' },
      { execution: execution('e2', '2026-08-01', '7000.000', '609000.00', '497000.00', '56000.00', '0.00', '56000.00'), deal, currency: 'CNY' as const, purchasePaymentDays: 0, salePaymentDays: 15, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' },
    ]
    const result = buildReportingAnalytics(contexts)
    expect(result.portfolio).toEqual([expect.objectContaining({
      dealId: deal.id, quantity: '17000.000', revenueAmount: '1479000.00', purchaseCostAmount: '1207000.00', freightCostAmount: '136000.00',
      contributionMarginAmount: '136000.00', marginRate: '9.20', unitMargin: '8.00', health: 'healthy',
    })])
    expect(result.marginTrend).toEqual([{ date: '2026-08-01', currency: 'CNY', quantity: '17000.000', contributionMarginAmount: '136000.00', unitMargin: '8.00' }])
  })

  it('nets same-day Shanghai calendar cash events and reports excluded untimed costs as partial coverage', () => {
    const contexts = [
      { execution: execution('e1', '2026-08-01', '10.000', '1000.00', '800.00', '50.00', '20.00', '130.00'), deal, currency: 'CNY' as const, purchasePaymentDays: 0, salePaymentDays: 15, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' },
      { execution: execution('e2', '2026-08-16', '5.000', '500.00', '400.00', '0.00', '0.00', '100.00'), deal, currency: 'CNY' as const, purchasePaymentDays: 0, salePaymentDays: 0, purchaseCashBaseDate: '2026-08-16', saleCashBaseDate: '2026-08-16' },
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

  it('keeps coverage partial while structured special-order cash events cannot be recorded', () => {
    const cash = calculateEstimatedPeakCashOccupation([
      { execution: execution('e1', '2026-08-01', '1.000', '100.00', '80.00'), deal, currency: 'CNY', purchasePaymentDays: 0, salePaymentDays: 0, purchaseCashBaseDate: '2026-08-01', saleCashBaseDate: '2026-08-01' },
    ])
    expect(cash).toMatchObject({ coverage: 'partial', peakAmount: '0.00', peakDate: null, observationStartDate: '2026-08-01', observationEndDate: '2026-08-01', peakComponents: [] })
    expect(cash.timeline).toEqual([{ date: '2026-08-01', netFlowAmount: '20.00', cumulativePosition: '20.00' }])
    expect(cash.warnings).toContain('当前阶段尚无结构化特殊单现金事件，无法确认特殊赔付现金流是否完整')
    expect(cash.excludedComponents).toContainEqual({ component: 'special_compensation', amount: null, reason: '当前阶段尚无结构化特殊单现金事件' })
  })
})
