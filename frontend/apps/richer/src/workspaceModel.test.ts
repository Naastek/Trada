import { describe, expect, it } from 'vitest'
import { formatAmount, formatQuantity } from './workspaceModel'

describe('workspaceModel amount formatting', () => {
  it('never presents a missing currency as RMB', () => {
    expect(formatAmount('1234.5', null)).toBe('1,234.50（币种待补）')
    expect(formatAmount('1234.5', undefined)).not.toContain('¥')
    expect(formatAmount('1234.5', undefined)).not.toContain('CNY')
    expect(formatAmount(null, null)).toBe('—')
  })

  it('uses ISO currency suffix, pads two decimals and rounds instead of truncating', () => {
    expect(formatAmount('1234.5', 'CNY')).toBe('1,234.50 CNY')
    expect(formatAmount('-0.005', 'USD')).toBe('-0.01 USD')
    expect(formatAmount('10.129', 'HKD')).toBe('10.13 HKD')
    expect(formatAmount(12345n, 'EUR')).toBe('123.45 EUR')
  })

  it('keeps business quantity precision without forced zero padding', () => {
    expect(formatQuantity('12.500')).toBe('12.5')
    expect(formatQuantity('1000')).toBe('1,000')
  })
})
