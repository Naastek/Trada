import { describe, expect, it } from 'vitest'
import { customerInitials, dealCodePrefix, nextDealCode } from './dealCode.js'

describe('Richer business code generation', () => {
  it('uses the creation date and bound customer initials', () => {
    expect(customerInitials('下游客户')).toBe('XYKH')
    expect(dealCodePrefix(new Date('2026-08-11T03:00:00Z'), '下游客户')).toBe('20260811-XYKH')
  })

  it('uses the Shanghai creation date around UTC midnight', () => {
    expect(dealCodePrefix(new Date('2026-08-10T16:30:00Z'), 'Acme Foods')).toBe('20260811-ACMEFOODS')
  })

  it('allocates the next sequence inside the same prefix', () => {
    expect(nextDealCode('20260811-XYKH', ['20260811-XYKH-001', '20260811-XYKH-003', '20260810-XYKH-009'])).toBe('20260811-XYKH-004')
  })
})
