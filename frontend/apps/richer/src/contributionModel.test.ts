import { describe, expect, it } from 'vitest'
import { buildContributionSegments, contributionCents, contributionMoney, contributionRatio, contributionUsesSignedAmounts } from './contributionModel'

describe('paired contribution data', () => {
  it('uses the sales ranking for both bars and preserves exact totals and the same Other members', () => {
    const items = [
      { id: 'a', label: '甲', salesAmount: '500.00', profitAmount: '30.00' },
      { id: 'b', label: '乙', salesAmount: '250.00', profitAmount: '36.00' },
      { id: 'c', label: '丙', salesAmount: '150.00', profitAmount: '30.00' },
      { id: 'd', label: '丁', salesAmount: '100.00', profitAmount: '24.00' },
    ]
    const rows = buildContributionSegments(items, 2)
    expect(rows.map(row => row.id)).toEqual(['a', 'b', '__others__'])
    expect(rows[2].members).toEqual(['c', 'd'])
    expect(rows.reduce((total, row) => total + row.sales, 0n)).toBe(100000n)
    expect(rows.reduce((total, row) => total + row.profit, 0n)).toBe(12000n)
    expect(contributionRatio(rows[0].sales, 100000n)).toBe(50)
    expect(contributionRatio(rows[0].profit, 12000n)).toBe(25)
  })

  it('cannot hide a loss by netting it into Other', () => {
    const rows = [
      { id: 'a', label: '甲', salesAmount: '100', profitAmount: '20' },
      { id: 'b', label: '乙', salesAmount: '50', profitAmount: '-5' },
      { id: 'c', label: '丙', salesAmount: '40', profitAmount: '10' },
    ]
    expect(buildContributionSegments(rows, 1)[1].profit).toBe(500n)
    expect(contributionUsesSignedAmounts(rows, 'profit')).toBe(true)
    expect(contributionUsesSignedAmounts(rows, 'sales')).toBe(false)
  })

  it('keeps zero and large decimal amounts exact and rejects missing inputs', () => {
    expect(contributionMoney(contributionCents('9007199254740993.01'))).toBe('9007199254740993.01')
    expect(contributionMoney(contributionCents('-0.01'))).toBe('-0.01')
    expect(contributionRatio(0n, 0n)).toBe(0)
    expect(contributionRatio(468000n, 768000n)).toBe(60.94)
    expect(contributionRatio(-22000n, 46000n)).toBe(-47.83)
    expect(() => contributionCents('')).toThrow('贡献金额格式无效')
  })
})
