import { describe, expect, it } from 'vitest'

import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import type {
  ContractAmountEffect,
  CreateVerifiedProfitDeclarationInput,
  Execution,
  OtherCostItem,
  SettlementPeriod,
  TradeDeal,
  VerifiedProfitDeclaration,
} from './domain.js'
import { buildContributionReport, buildVerifiedProfitReview, prepareVerifiedProfitComponents, type ContributionSourceData } from './verifiedProfit.js'

const deal = (id = 'deal-1'): TradeDeal => ({
  id, code: id, productId: 'product-1', productName: '产品', category: '品类', customerGroupId: 'group-1', customerGroupName: '集团',
  businessPortfolioId: 'portfolio-1', businessPortfolioName: '业务组', customerPartyId: 'customer-1', customerName: '客户', ownerAuthUserId: 'sales-1',
  committedQuantity: null, executionStartDate: null, executionEndDate: null, currency: 'CNY', status: 'active', currentTermsVersion: 0, terms: [],
  createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
})

const execution = (dealId = 'deal-1', id = 'execution-1', revenue = '100.00', purchase = '60.00', direct = '5.00'): Execution => ({
  id, dealId, termsVersion: null, purchaseContractId: 'purchase-1', saleContractId: 'sale-1', purchaseContractRevisionId: 'purchase-r1', saleContractRevisionId: 'sale-r1',
  executionDate: '2026-08-12', quantity: '1.000', reference: '', status: 'posted', createdByAuthUserId: 'sales-1', createdAt: '2026-08-12T00:00:00.000Z',
  profitSnapshot: {
    id: `${id}-snapshot`, executionId: id, dealId, termsVersion: null, revision: 1, policyVersion: 'richer-contribution-v1', taxBasis: 'tax_inclusive', quantity: '1.000',
    revenueAmount: revenue, purchaseCostAmount: purchase, freightCostAmount: '0.00', allocatedDirectCostAmount: direct,
    contributionMarginAmount: '35.00', contributionMarginRate: '35.00', inputHash: id, createdAt: '2026-08-12T00:00:00.000Z',
  },
})

const settlement = (direction: 'receivable' | 'payable', amount: string, status: SettlementPeriod['status'] = 'confirmed'): SettlementPeriod => ({
  id: `${direction}-period`, dealId: 'deal-1', contractId: direction === 'receivable' ? 'sale-1' : 'purchase-1', partyId: `${direction}-party`, direction,
  periodStart: '2026-09-01', periodEnd: '2026-09-30', status, currentRevision: 1,
  revisions: [{
    id: `${direction}-revision`, periodId: `${direction}-period`, revisionNumber: 1, status: 'confirmed', totalConfirmedAmount: amount,
    confirmedByAuthUserId: 'finance-1', confirmedAt: '2026-09-30T00:00:00.000Z',
    lines: [{ id: `${direction}-line`, revisionId: `${direction}-revision`, executionId: 'execution-1', estimatedAmount: amount, confirmedAmount: amount, adjustmentAmount: '0.00' }],
  }],
  adjustments: [], createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-30T00:00:00.000Z',
})

const data = (overrides: Partial<ContributionSourceData> = {}): ContributionSourceData => ({
  deals: [deal()], executions: [{ execution: execution(), currency: 'CNY' }], freightOrders: [],
  settlements: [settlement('receivable', '90.00'), settlement('payable', '55.00')], otherCosts: [], contractAmountItems: [], declarations: [], ...overrides,
})

const baseInput = (): CreateVerifiedProfitDeclarationInput => ({
  month: '2026-08', currency: 'CNY', baseRevision: 0, reason: '财务逐项核实', evidenceDocumentIds: ['evidence-1'], idempotencyKey: 'verify-1',
  components: {
    freight: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '本月本业务不发生运费', evidenceDocumentIds: [] },
    directCost: { state: 'verified_complete', source: 'profit_snapshots', sourceIds: ['execution-1-snapshot'], verificationBasis: '按合同直接费用逐项核对', evidenceDocumentIds: ['evidence-1'] },
    otherCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '费用台账与业务负责人核对为零', evidenceDocumentIds: [] },
    adjustments: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '合同及对账无额外调整', evidenceDocumentIds: [], decisions: [] },
    specialLoss: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '业务负责人确认无未结构化损失', evidenceDocumentIds: [] },
  },
})

describe('verified operating profit', () => {
  it.each([
    ['increase_receivable', 'profit_increase', 'profit_decrease', '80.00'],
    ['decrease_payable', 'profit_increase', 'profit_decrease', '80.00'],
    ['decrease_receivable', 'profit_decrease', 'profit_increase', '-20.00'],
    ['increase_payable', 'profit_decrease', 'profit_increase', '-20.00'],
  ] as const)('preserves the evidence direction for %s profit adjustments', (effect: ContractAmountEffect, treatment, opposite, profit) => {
    const source = data({ contractAmountItems: [{ dealId: 'deal-1', item: {
      id: 'adjustment-1', contractId: 'purchase-1', legalEventId: null, executionId: 'execution-1', settlementPeriodId: null, amountType: 'penalty', financialEffect: effect,
      amount: '50.00', currency: 'CNY', occurredOn: '2026-08-20', expectedPaymentDate: null, status: 'confirmed', evidenceDocumentId: 'adjustment-doc',
      reason: '按合同确认', notes: '', createdByAuthUserId: 'finance-1', createdAt: '2026-08-20T00:00:00.000Z',
    } }] })
    const scope = { deal: source.deals[0]!, currency: 'CNY' as const, executions: [source.executions[0]!.execution] }
    const input = baseInput()
    input.components.adjustments = { state: 'verified_complete', source: 'contract_amount_items', sourceIds: ['adjustment-1'], verificationBasis: '按已确认合同金额核对', evidenceDocumentIds: ['adjustment-doc'], decisions: [{ itemId: 'adjustment-1', treatment }] }
    const components = prepareVerifiedProfitComponents(scope, source, input)
    const declaration = { ...input, id: 'declaration-adjustment', dealId: 'deal-1', revision: 1, components, createdByAuthUserId: 'finance-1', inputHash: 'hash', createdAt: '2026-09-30T00:00:00.000Z' }
    const report = buildContributionReport({ ...source, declarations: [declaration] }, { mode: 'verified', dimension: 'trade_deal', month: '2026-08' }, 'global')
    expect(report.buckets[0]!.rows[0]).toMatchObject({ salesAmount: '90.00', profitAmount: profit, coverage: 'complete' })
    const review = buildVerifiedProfitReview(scope, source, '2026-08')
    expect(review.components.adjustments.items[0]!.allowedTreatments).toContain(treatment)
    expect(review.components.adjustments.items[0]!.allowedTreatments).not.toContain(opposite)
    input.components.adjustments.decisions[0]!.treatment = opposite
    expect(() => prepareVerifiedProfitComponents(scope, source, input)).toThrow('合同额外金额处置与应收应付方向不匹配')
    const invalid = { ...declaration, components: { ...components, adjustments: input.components.adjustments } }
    const stale = buildContributionReport({ ...source, declarations: [invalid] }, { mode: 'verified', dimension: 'trade_deal', month: '2026-08' }, 'global')
    expect(stale.buckets[0]!.rows[0]!.blockers.map(row => row.code)).toContain('verification_sources_changed')
  })

  it('uses confirmed settlement lines even when confirmation occurs in a later month', () => {
    const source = data()
    const scope = { deal: source.deals[0]!, currency: 'CNY' as const, executions: [source.executions[0]!.execution] }
    const components = prepareVerifiedProfitComponents(scope, source, baseInput())
    const declaration: VerifiedProfitDeclaration = {
      id: 'declaration-1', dealId: 'deal-1', month: '2026-08', currency: 'CNY', revision: 1, components,
      reason: '财务逐项核实', evidenceDocumentIds: ['evidence-1'], createdByAuthUserId: 'finance-1', idempotencyKey: 'verify-1', inputHash: 'hash', createdAt: '2026-09-30T00:00:00.000Z',
    }
    const report = buildContributionReport({ ...source, declarations: [declaration] }, { mode: 'verified', dimension: 'trade_deal', month: '2026-08' }, 'global')
    expect(report.buckets[0]!.rows[0]).toMatchObject({ salesAmount: '90.00', profitAmount: '30.00', profitRate: '33.33', coverage: 'complete' })
  })

  it('invalidates a prior declaration when a settlement is reopened', () => {
    const source = data()
    const scope = { deal: source.deals[0]!, currency: 'CNY' as const, executions: [source.executions[0]!.execution] }
    const declaration = { ...baseInput(), id: 'declaration-1', dealId: 'deal-1', revision: 1, components: prepareVerifiedProfitComponents(scope, source, baseInput()), createdByAuthUserId: 'finance-1', inputHash: 'hash', createdAt: '2026-09-30T00:00:00.000Z' }
    const reopened = source.settlements.map(row => row.direction === 'receivable' ? { ...row, status: 'reopened' as const } : row)
    const report = buildContributionReport({ ...source, settlements: reopened, declarations: [declaration] }, { mode: 'verified', dimension: 'trade_deal', month: '2026-08' }, 'global')
    expect(report.buckets[0]!.rows[0]).toMatchObject({ salesAmount: '0.00', profitAmount: '0.00', coverage: 'unavailable' })
    expect(report.buckets[0]!.rows[0]!.blockers.map(row => row.code)).toContain('settlement_revision_changed')
  })

  it('attributes unperiodized actual costs only to their occurrence month and exposes source evidence', () => {
    const cost: OtherCostItem = {
      id: 'cost-1', contractLinkId: 'link-1', dealId: 'deal-1', purchaseContractId: 'purchase-1', saleContractId: 'sale-1', costType: 'handling', label: '装卸', currency: 'CNY',
      periodStart: null, periodEnd: null, expectedPaymentDate: null, notes: '',
      entries: [
        { id: 'entry-aug', costItemId: 'cost-1', entryType: 'actual', amount: '3.00', occurredOn: '2026-08-20', evidenceDocumentId: 'doc-aug', notes: '', createdByAuthUserId: 'finance-1', createdAt: '2026-08-20T00:00:00.000Z' },
        { id: 'entry-sep', costItemId: 'cost-1', entryType: 'actual', amount: '7.00', occurredOn: '2026-09-01', evidenceDocumentId: 'doc-sep', notes: '', createdByAuthUserId: 'finance-1', createdAt: '2026-09-01T00:00:00.000Z' },
      ], estimatedAmount: '0.00', actualAmount: '10.00', offsetAmount: '0.00', effectiveAmount: '10.00', varianceAmount: null, status: 'actual', createdByAuthUserId: 'finance-1', createdAt: '2026-08-20T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
    }
    const source = data({ otherCosts: [cost] })
    const review = buildVerifiedProfitReview({ deal: source.deals[0]!, currency: 'CNY', executions: [source.executions[0]!.execution] }, source, '2026-08')
    expect(review.components.otherCost.candidates).toEqual([{ source: 'other_costs', sourceIds: ['entry-aug'], evidenceDocumentIds: ['doc-aug'], amount: '3.00' }])
  })

  it('invalidates a declaration when a new actual cost entry is appended to the same cost item', () => {
    const cost: OtherCostItem = {
      id: 'cost-1', contractLinkId: 'link-1', dealId: 'deal-1', purchaseContractId: 'purchase-1', saleContractId: 'sale-1', costType: 'handling', label: '装卸', currency: 'CNY', periodStart: null, periodEnd: null, expectedPaymentDate: null, notes: '',
      entries: [{ id: 'entry-1', costItemId: 'cost-1', entryType: 'actual', amount: '3.00', occurredOn: '2026-08-20', evidenceDocumentId: 'doc-1', notes: '', createdByAuthUserId: 'finance-1', createdAt: '2026-08-20T00:00:00.000Z' }],
      estimatedAmount: '0.00', actualAmount: '3.00', offsetAmount: '0.00', effectiveAmount: '3.00', varianceAmount: null, status: 'actual', createdByAuthUserId: 'finance-1', createdAt: '2026-08-20T00:00:00.000Z', updatedAt: '2026-08-20T00:00:00.000Z',
    }
    const source = data({ otherCosts: [cost] })
    const input = baseInput()
    input.components.otherCost = { state: 'verified_complete', source: 'other_costs', sourceIds: ['entry-1'], verificationBasis: '按装卸费实际流水核对', evidenceDocumentIds: ['doc-1'] }
    const scope = { deal: source.deals[0]!, currency: 'CNY' as const, executions: [source.executions[0]!.execution] }
    const wrongEvidence = { ...input, components: { ...input.components, otherCost: { ...input.components.otherCost, evidenceDocumentIds: ['unrelated-doc'] } } }
    expect(() => prepareVerifiedProfitComponents(scope, source, wrongEvidence)).toThrow('其他直接费用必须绑定来源记录的全部凭证')
    const declaration = { ...input, id: 'declaration-cost', dealId: 'deal-1', revision: 1, components: prepareVerifiedProfitComponents(scope, source, input), createdByAuthUserId: 'finance-1', inputHash: 'hash', createdAt: '2026-09-30T00:00:00.000Z' }
    const changedCost = { ...cost, entries: [...cost.entries, { ...cost.entries[0]!, id: 'entry-2', amount: '2.00', evidenceDocumentId: 'doc-2' }] }
    const row = buildContributionReport({ ...source, otherCosts: [changedCost], declarations: [declaration] }, { mode: 'verified', dimension: 'trade_deal', month: '2026-08' }, 'global').buckets[0]!.rows[0]!
    expect(row.coverage).toBe('unavailable')
    expect(row.blockers.map(blocker => blocker.code)).toContain('verification_sources_changed')
  })

  it('keeps negative sales and profit while disabling misleading contribution shares', () => {
    const source = data({
      settlements: [settlement('receivable', '5.00'), settlement('payable', '1.00')],
      executions: [{ execution: execution('deal-1', 'execution-1', '5.00', '1.00', '0.00'), currency: 'CNY' }],
      contractAmountItems: [{ dealId: 'deal-1', item: {
        id: 'return-1', contractId: 'sale-1', legalEventId: null, executionId: 'execution-1', settlementPeriodId: null, amountType: 'discount_refund',
        financialEffect: 'decrease_receivable', amount: '10.00', currency: 'CNY', occurredOn: '2026-08-20', expectedPaymentDate: null,
        status: 'confirmed', reason: '退货冲减', notes: '', evidenceDocumentId: 'return-doc', createdByAuthUserId: 'finance-1', createdAt: '2026-08-20T00:00:00.000Z',
      } }],
    })
    const zeroInput = baseInput()
    zeroInput.components.directCost = { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '合同无其他直接费用', evidenceDocumentIds: [] }
    zeroInput.components.adjustments = { state: 'verified_complete', source: 'contract_amount_items', sourceIds: ['return-1'], verificationBasis: '按退货确认单冲减销售', evidenceDocumentIds: ['return-doc'], decisions: [{ itemId: 'return-1', treatment: 'sales_adjustment' }] }
    const scope = { deal: source.deals[0]!, currency: 'CNY' as const, executions: [source.executions[0]!.execution] }
    const declaration = { ...zeroInput, id: 'declaration-1', dealId: 'deal-1', revision: 1, components: prepareVerifiedProfitComponents(scope, source, zeroInput), createdByAuthUserId: 'finance-1', inputHash: 'hash', createdAt: '2026-09-30T00:00:00.000Z' }
    const bucket = buildContributionReport({ ...source, declarations: [declaration] }, { mode: 'verified', dimension: 'trade_deal', month: '2026-08' }, 'global').buckets[0]!
    expect(bucket).toMatchObject({ totalSalesAmount: '-5.00', totalProfitAmount: '-6.00', salesShareAvailable: false, profitShareAvailable: false })
    expect(bucket.rows[0]!.salesShareRate).toBeNull()
  })

  it('keeps zero revenue rates null and blocks an unmatched reconciliation direction', () => {
    const unmatched = data({ settlements: [settlement('receivable', '0.00')], executions: [{ execution: execution('deal-1', 'execution-1', '0.00', '5.00', '0.00'), currency: 'CNY' }] })
    const review = buildVerifiedProfitReview({ deal: unmatched.deals[0]!, currency: 'CNY', executions: [unmatched.executions[0]!.execution] }, unmatched, '2026-08')
    expect(review.canSubmit).toBe(false)
    expect(review.blockers.map(row => row.code)).toContain('missing_payable_confirmation')

    const source = { ...unmatched, settlements: [settlement('receivable', '0.00'), settlement('payable', '5.00')] }
    const input = baseInput()
    input.components.directCost = { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '合同无其他直接费用', evidenceDocumentIds: [] }
    const scope = { deal: source.deals[0]!, currency: 'CNY' as const, executions: [source.executions[0]!.execution] }
    const declaration = { ...input, id: 'declaration-zero', dealId: 'deal-1', revision: 1, components: prepareVerifiedProfitComponents(scope, source, input), createdByAuthUserId: 'finance-1', inputHash: 'hash', createdAt: '2026-09-30T00:00:00.000Z' }
    const row = buildContributionReport({ ...source, declarations: [declaration] }, { mode: 'verified', dimension: 'trade_deal', month: '2026-08' }, 'global').buckets[0]!.rows[0]!
    expect(row).toMatchObject({ salesAmount: '0.00', profitAmount: '-5.00', profitRate: null })
  })

  it('requires a component-level basis for manual zero confirmation', () => {
    const source = data({ executions: [{ execution: execution('deal-1', 'execution-1', '100.00', '60.00', '0.00'), currency: 'CNY' }] })
    const input = baseInput()
    input.components.directCost = { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '', evidenceDocumentIds: [] }
    const scope = { deal: source.deals[0]!, currency: 'CNY' as const, executions: [source.executions[0]!.execution] }
    expect(() => prepareVerifiedProfitComponents(scope, source, input)).toThrow('合同直接成本必须填写逐项核实依据')
    input.components.directCost.verificationBasis = '合同与业务负责人共同确认无其他直接费用'
    expect(() => prepareVerifiedProfitComponents(scope, source, input)).not.toThrow()
  })

  it('requires freight-order amounts to carry evidence bound to the freight component', () => {
    const source = data({ freightOrders: [{ id: 'freight-1', carrierPartyId: 'carrier-1', reference: 'F-1', amount: '8.00', borneBy: 'company', allocations: [{ id: 'allocation-1', executionId: 'execution-1', amount: '8.00', basis: 'quantity' }], status: 'allocated', createdAt: '2026-08-15T00:00:00.000Z' }] })
    const input = baseInput()
    input.components.freight = { state: 'verified_complete', source: 'freight_orders', sourceIds: ['freight-1'], verificationBasis: '按承运商对账单核对', evidenceDocumentIds: [] }
    const scope = { deal: source.deals[0]!, currency: 'CNY' as const, executions: [source.executions[0]!.execution] }
    expect(() => prepareVerifiedProfitComponents(scope, source, input)).toThrow('运费存在金额时必须绑定本组件的人工核实凭证')
    input.components.freight.evidenceDocumentIds = ['freight-proof']
    expect(() => prepareVerifiedProfitComponents(scope, source, input)).not.toThrow()
  })

  it('rejects new declarations for closed deals before accepting evidence', async () => {
    const repository = new MemoryRicherBusinessRepository()
    repository.deals.set('deal-1', { ...deal(), status: 'closed' })
    const source = data({ deals: [{ ...deal(), status: 'closed' }] })
    const review = buildVerifiedProfitReview({ deal: source.deals[0]!, currency: 'CNY', executions: [source.executions[0]!.execution] }, source, '2026-08')
    expect(review).toMatchObject({ canSubmit: false, blockers: expect.arrayContaining([expect.objectContaining({ code: 'deal_not_active' })]) })
    await expect(repository.createVerifiedProfitDeclaration('deal-1', baseInput(), { authUserId: 'finance-1', username: 'finance', displayName: '财务', role: 'finance', isPlatformAdmin: false })).rejects.toMatchObject({ status: 409 })
  })

  it('requires every component evidence reference to be part of the declaration evidence set', async () => {
    const repository = new MemoryRicherBusinessRepository()
    repository.deals.set('deal-1', deal())
    const input = baseInput()
    input.components.freight.evidenceDocumentIds = ['freight-proof']
    await expect(repository.createVerifiedProfitDeclaration('deal-1', input, { authUserId: 'finance-1', username: 'finance', displayName: '财务', role: 'finance', isPlatformAdmin: false })).rejects.toMatchObject({ status: 400, message: '组件核实凭证必须同时列入声明总凭证' })
  })
})
