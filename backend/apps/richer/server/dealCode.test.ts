import { describe, expect, it } from 'vitest'
import { dealCodePrefix, nextDealCode } from './dealCode.js'

describe('Richer business code generation', () => {
  it('uses the creation date without requiring contract-side customer data', () => {
    expect(dealCodePrefix(new Date('2026-08-11T03:00:00Z'))).toBe('20260811-YW')
  })

  it('uses the Shanghai creation date around UTC midnight', () => {
    expect(dealCodePrefix(new Date('2026-08-10T16:30:00Z'))).toBe('20260811-YW')
  })

  it('allocates the next sequence inside the same prefix', () => {
    expect(nextDealCode('20260811-YW', ['20260811-YW-001', '20260811-YW-003', '20260810-YW-009'])).toBe('20260811-YW-004')
  })
})
