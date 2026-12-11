import { describe, expect, it } from 'vitest'
import { formatExactLastOnlineTime, formatLastOnlineTime } from '../src/onlinePresence'

describe('onlinePresence Asia/Shanghai formatting', () => {
  it('formats exact timestamps strictly in Asia/Shanghai across UTC midnight', () => {
    // 2026-11-28T23:30:00.000Z is 2026-11-29 07:30 in Asia/Shanghai
    expect(formatExactLastOnlineTime('2026-11-28T23:30:00.000Z')).toBe('2026-11-29 07:30')
    // 2026-12-10T16:05:00.000Z is 2026-12-11 00:05 in Asia/Shanghai (never 24:05)
    expect(formatExactLastOnlineTime('2026-12-10T16:05:00.000Z')).toBe('2026-12-11 00:05')
    expect(formatExactLastOnlineTime('invalid')).toBe('')
  })

  it('formats older timestamps (>= 7 days) using Asia/Shanghai year/month/day/time', () => {
    const nowMs = Date.parse('2026-12-20T04:00:00.000Z')
    // 2026-12-01T16:15:00.000Z is 2026-12-02 00:15 in Asia/Shanghai
    expect(formatLastOnlineTime('2026-12-01T16:15:00.000Z', nowMs)).toBe('12-02 00:15')
    // Cross-year in Asia/Shanghai: 2025-12-31T17:00:00.000Z is 2026-01-01 01:00 in Asia/Shanghai (same year as 2026)
    expect(formatLastOnlineTime('2025-12-31T17:00:00.000Z', nowMs)).toBe('01-01 01:00')
    // 2025-12-31T15:00:00.000Z is 2025-12-31 23:00 in Asia/Shanghai (previous year)
    expect(formatLastOnlineTime('2025-12-31T15:00:00.000Z', nowMs)).toBe('2025-12-31')
  })
})
