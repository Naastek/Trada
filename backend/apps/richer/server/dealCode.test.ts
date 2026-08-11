import { describe, expect, it } from 'vitest'
import { customerInitials, dealCodePrefix, nextDealCode } from './dealCode.js'

describe('Richer business code generation', () => {
  it('uses the creation date and customer pinyin initials', () => {
    expect(customerInitials('广州客户')).toBe('GZKH')
    expect(dealCodePrefix(new Date('2026-08-11T03:00:00Z'), '上海 ACME')).toBe('20260811-SHACME')
  })

  it('uses the Shanghai creation date around UTC midnight', () => {
    expect(dealCodePrefix(new Date('2026-08-10T16:30:00Z'), '广州客户')).toBe('20260811-GZKH')
  })

  it('allocates the next sequence inside the same prefix', () => {
    expect(nextDealCode('20260811-GZKH', ['20260811-GZKH-001', '20260811-GZKH-003', '20260810-GZKH-009'])).toBe('20260811-GZKH-004')
  })
})
