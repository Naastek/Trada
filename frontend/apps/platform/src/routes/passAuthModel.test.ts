import { describe, expect, it } from 'vitest'
import { classifyAccountActivity, compareAccountActivity, formatFullDateTime, formatShortDateTime } from './passAuthModel'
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

  it('classifies disabled and online accounts cleanly with 当前在线 label and Asia/Shanghai tooltip', () => {
    const iso = '2026-11-28T23:30:00.000Z' // 2026-11-29 07:30 Shanghai
    const now = new Date('2026-11-29T04:00:00.000Z')

    expect(classifyAccountActivity({
      status: 'disabled',
      isOnline: false,
      lastActiveAt: iso,
      lastLoginAt: iso,
    }, now).label).toBe('2026-11-29')

    const online = classifyAccountActivity({
      status: 'active',
      isOnline: true,
      lastActiveAt: iso,
      lastLoginAt: iso,
      lastLoginDevice: 'Mac · Chrome',
    }, now)
    expect(online.label).toBe('当前在线')
    expect(online.tooltip).toContain('2026-11-29 07:30')
    expect(online.tooltip).toContain('Mac · Chrome')
  })

  it('sorts online accounts to the top in both asc and desc order while sorting offline accounts by timestamp and placing never-logged-in last', () => {
    const online = { status: 'active' as const, isOnline: true, lastActiveAt: '2026-12-11T04:00:00.000Z', lastLoginAt: '2026-12-11T04:00:00.000Z' }
    const older = { status: 'active' as const, isOnline: false, lastActiveAt: '2026-12-09T04:00:00.000Z', lastLoginAt: '2026-12-09T04:00:00.000Z' }
    const newer = { status: 'active' as const, isOnline: false, lastActiveAt: '2026-12-10T16:30:00.000Z', lastLoginAt: '2026-12-10T16:30:00.000Z' }
    const never = { status: 'active' as const, isOnline: false, lastActiveAt: null, lastLoginAt: null }

    const list = [never, older, online, newer]
    expect([...list].sort((a, b) => compareAccountActivity(a, b, 'desc'))).toEqual([online, newer, older, never])
    expect([...list].sort((a, b) => compareAccountActivity(a, b, 'asc'))).toEqual([online, older, newer, never])
  })
})
