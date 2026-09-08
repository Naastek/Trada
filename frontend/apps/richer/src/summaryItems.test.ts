import { describe, expect, it } from 'vitest'
import type { Bootstrap, ReportingSummary, TradeDeal } from './api'
import { analysisSummaryItems, businessSituationSummaryItems, dealSummaryItems, globalLedgerSummaryItems, nonReadyAnalysisSummaryItems } from './summaryItems'

const reporting = (overrides: Partial<ReportingSummary> = {}): ReportingSummary => ({
  scope: 'global',
  currency: 'CNY',
  estimatedRevenueAmount: '1000.00',
  estimatedPurchaseCostAmount: '800.00',
  estimatedFreightCostAmount: '20.00',
  estimatedDirectCostAmount: '30.00',
  estimatedContributionMarginAmount: '150.00',
  estimatedContributionMarginRate: '0.15',
  estimatedNetReceivablePosition: '0.00',
  contractAmountSummary: { count: 0, currency: 'CNY', receivableAdjustmentAmount: '0.00', payableAdjustmentAmount: '0.00', contributionMarginImpactAmount: '0.00', items: [] },
  executionCount: 1,
  generatedAt: '2026-09-08T04:00:00.000Z',
  portfolio: [],
  fullCyclePortfolio: [],
  marginTrend: [],
  estimatedPeakCashOccupation: { currency: 'CNY', timezone: 'Asia/Shanghai', dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting', coverage: 'complete', observationStartDate: null, observationEndDate: null, peakAmount: '500.00', peakDate: '2026-09-12', timeline: [], peakComponents: [], includedComponents: [], excludedComponents: [], warnings: [] },
  ...overrides,
})

const boot = (overrides: Partial<Bootstrap> = {}): Bootstrap => ({
  actor: { authUserId: 'user-1', username: 'finance', displayName: '财务', role: 'finance', isPlatformAdmin: false },
  capabilities: {} as Bootstrap['capabilities'],
  contractRecognition: null,
  currencies: ['CNY', 'USD'],
  taxBasisRequired: true,
  profiles: [], customerGroups: [], businessPortfolios: [], businessPortfoliosSupported: true,
  parties: [], categories: [], ownEntities: [], products: [], deals: [], legalContracts: [], contractLinks: [], otherCosts: [], executions: [], freightOrders: [], settlementPeriods: [], documents: [], audit: [],
  reporting: reporting(),
  ...overrides,
})

const deal = (overrides: Partial<TradeDeal> = {}): TradeDeal => ({
  id: 'deal-1', code: 'D-1', customerGroupId: null, customerGroupName: null, businessPortfolioId: null, businessPortfolioName: null, customerPartyId: null, customerName: null, productId: null, productName: null, category: '测试', ownerAuthUserId: 'user-1', committedQuantity: null, executionStartDate: null, executionEndDate: null, currency: null, status: 'active', currentTermsVersion: 0, terms: [], createdAt: '2026-09-01', updatedAt: '2026-09-01',
  ...overrides,
})

describe('Richer 动态摘要口径', () => {
  it('多币种经营毛利保持待核对，不显示伪造合计', () => {
    const items = analysisSummaryItems(reporting({ currency: 'MIXED', estimatedContributionMarginAmount: null }), 0)
    expect(items.find((item) => item.id === 'margin')).toMatchObject({ value: '待核对', state: 'unknown' })
  })

  it('现金覆盖不完整时提升为待核对告警并保留峰值日期', () => {
    const items = analysisSummaryItems(reporting({ estimatedPeakCashOccupation: { ...reporting().estimatedPeakCashOccupation, coverage: 'partial', peakDate: '2026-09-10' } }), 0)
    expect(items.find((item) => item.id === 'cash')).toMatchObject({ severity: 'warning', state: 'unknown', dueAt: '2026-09-10' })
  })

  it.each([
    ['loading', '正在更新'],
    ['error', '读取失败'],
  ] as const)('经营摘要处于 %s 时不保留上一口径的展示与排序元数据', (state, statusLabel) => {
    const items = nonReadyAnalysisSummaryItems(analysisSummaryItems(reporting(), 2), state)
    expect(items).toHaveLength(5)
    expect(items.every((item) => item.value === '' && item.state === state && item.statusLabel === statusLabel && item.active)).toBe(true)
    expect(items.find((item) => item.id === 'cash')).toEqual({
      id: 'cash', label: '预计最大现金占用', value: '', state, statusLabel, active: true, priority: 2,
    })
    expect(items.find((item) => item.id === 'margin')).not.toHaveProperty('hint')
    expect(items.some((item) => 'description' in item || 'dueAt' in item || 'severity' in item || 'unit' in item)).toBe(false)
  })

  it('同一业务多个币种或单位只统计经营结果口径数，不合并利润', () => {
    const rows = [
      { dealId: 'deal-1', health: 'healthy', currency: 'CNY', quantityUnit: '吨', cashOccupation: { coverage: 'complete' } },
      { dealId: 'deal-1', health: 'loss', currency: 'USD', quantityUnit: '箱', cashOccupation: { coverage: 'complete' } },
    ] as Bootstrap['reporting']['portfolio']
    const currentBoot = boot({ deals: [deal()], reporting: reporting({ portfolio: rows }) })
    expect(businessSituationSummaryItems(currentBoot, currentBoot.deals, 'current').find((item) => item.id === 'loss')?.value).toBe('1 笔')
    expect(dealSummaryItems(currentBoot, currentBoot.deals[0]!, 0, false).find((item) => item.id === 'results')?.value).toBe('2 个')
  })

  it('全局台账只按现有记录状态形成待办，不计算金额', () => {
    const currentBoot = boot({
      legalContracts: [{ id: 'contract-1', entryStatus: 'draft', executionStatus: 'no_basis', scheduledLegalEvent: { lastExecutableDate: '2026-09-11' } }] as Bootstrap['legalContracts'],
      settlementPeriods: [{ status: 'under_review' }] as Bootstrap['settlementPeriods'],
      otherCosts: [{ status: 'estimated' }] as Bootstrap['otherCosts'],
    })
    const items = globalLedgerSummaryItems(currentBoot)
    expect(items.find((item) => item.id === 'contracts-needing-evidence')).toMatchObject({ value: '1 份', severity: 'warning' })
    expect(items.find((item) => item.id === 'scheduled-legal-events')?.dueAt).toBe('2026-09-11')
  })
})
