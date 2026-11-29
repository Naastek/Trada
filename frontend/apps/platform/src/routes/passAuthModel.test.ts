import { describe, expect, it } from 'vitest'
import { classifyAccountActivity, formatFullDateTime, formatShortDateTime } from './passAuthModel'
import { formatLoginTime } from './idManagerPresentation'

describe('PassAuth Asia/Shanghai date-time formatting', () => {
  it('formats timestamps in Asia/Shanghai with hyphen dates and returns — on invalid input', () => {
    // 2026-11-28T23:30:00Z is 2026-11-29 07:30 in Asia/Shanghai
    const iso = '2026-11-28T23:30:00.000Z'
    const nowSameDayShanghai = new Date('2026-11-29T04:00:00.000Z') // 2026-11-29 12:00 Shanghai
    const nowNextDayShanghai = new Date('2026-11-30T02:00:00.000Z') // 2026-11-30 10:00 Shanghai
    const nowSameYearLater = new Date('2026-12-05T02:00:00.000Z')
    const nowNextYear = new Date('2027-01-02T02:00:00.000Z')

    expect(formatFullDateTime(iso)).toBe('2026-11-29 07:30')
    expect(formatLoginTime(iso)).toBe('2026-11-29 07:30:00')
    expect(formatShortDateTime(iso, nowSameDayShanghai)).toBe('今天 07:30')
    expect(formatShortDateTime(iso, nowNextDayShanghai)).toBe('昨天 07:30')
    expect(formatShortDateTime(iso, nowSameYearLater)).toBe('11-29 07:30')
    expect(formatShortDateTime(iso, nowNextYear)).toBe('2026-11-29')

    expect(formatFullDateTime('invalid-date')).toBe('—')
    expect(formatFullDateTime(null)).toBe('—')
    expect(formatLoginTime('invalid-date')).toBe('—')
    expect(formatShortDateTime('invalid-date', nowSameDayShanghai)).toBe('—')
    expect(formatShortDateTime(null, nowSameDayShanghai)).toBe('从未登录')
  })

  it('classifies disabled and online accounts using Asia/Shanghai dates and times', () => {
    const iso = '2026-11-28T23:30:00.000Z' // 2026-11-29 07:30 Shanghai
    const now = new Date('2026-11-29T04:00:00.000Z')

    expect(classifyAccountActivity({
      status: 'disabled',
      isOnline: false,
      lastActiveAt: iso,
      lastLoginAt: iso,
    }, now).label).toBe('2026-11-29')

    expect(classifyAccountActivity({
      status: 'active',
      isOnline: true,
      lastActiveAt: iso,
      lastLoginAt: iso,
    }, now).label).toBe('在线 07:30')
  })
})
