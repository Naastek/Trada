import { describe, expect, it } from 'vitest'

import { calculateProfitSnapshot } from './profit.js'

describe('calculateProfitSnapshot', () => {
  it('allocates deal direct costs by execution quantity and explains contribution margin', () => {
    const snapshot = calculateProfitSnapshot({
      executionId: 'execution-1', dealId: 'deal-1', termsVersion: 2,
      taxBasis: 'tax_inclusive', quantity: '25.000', committedQuantity: '100.000',
      purchaseUnitPrice: '80.000000', saleUnitPrice: '100.000000',
      purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered',
      companyFreightAmounts: ['125.00'],
      directCosts: [{ id: 'warehouse', amount: '200.00' }, { id: 'customs', amount: '100.00' }],
    })
    expect(snapshot).toMatchObject({
      revenueAmount: '2500.00', purchaseCostAmount: '2000.00', freightCostAmount: '125.00',
      allocatedDirectCostAmount: '75.00', contributionMarginAmount: '300.00', contributionMarginRate: '12.00',
      policyVersion: 'richer-contribution-v1', termsVersion: 2,
    })
  })

  it('is deterministic apart from evidence identity and timestamp', () => {
    const input = {
      executionId: 'execution-1', dealId: 'deal-1', termsVersion: 1,
      taxBasis: 'tax_exclusive' as const, quantity: '1', committedQuantity: '1',
      purchaseUnitPrice: '0.1', saleUnitPrice: '0.3',
      purchasePriceBasis: 'delivered' as const, salePriceBasis: 'ex_works' as const,
    }
    expect(calculateProfitSnapshot(input).inputHash).toBe(calculateProfitSnapshot(input).inputHash)
    expect(calculateProfitSnapshot(input).contributionMarginAmount).toBe('0.20')
  })

  it('rejects implicit or mismatched financial inputs', () => {
    expect(() => calculateProfitSnapshot({
      executionId: 'execution-1', dealId: 'deal-1', termsVersion: 1,
      taxBasis: 'unknown' as 'tax_inclusive', quantity: '2', committedQuantity: '1',
      purchaseUnitPrice: '1', saleUnitPrice: '2', purchasePriceBasis: 'delivered', salePriceBasis: 'delivered',
    })).toThrow()
  })
})
