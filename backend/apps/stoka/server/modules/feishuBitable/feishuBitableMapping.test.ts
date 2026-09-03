import { describe, expect, it } from 'vitest'
import { parseFeishuDate, parsePlanMonthRange } from './feishuBitableMapping.js'

describe('feishu bitable field parsing', () => {
  it('accepts date-only text and millisecond timestamps', () => {
    expect(parseFeishuDate('2026-10-01')).toBe('2026-10-01')
    expect(parseFeishuDate(Date.UTC(2026, 9, 1))).toBe('2026-10-01')
    expect(parseFeishuDate({ text: '2026-09-10' })).toBe('2026-09-10')
    expect(parseFeishuDate('')).toBeNull()
    expect(parseFeishuDate('not-a-date')).toBeNull()
  })

  it('parses month range automatically from first day or year-month string', () => {
    expect(parsePlanMonthRange('2026-09-01')).toEqual({
      start: '2026-09-01',
      end: '2026-09-30',
    })
    expect(parsePlanMonthRange('2026-10-15')).toEqual({
      start: '2026-10-01',
      end: '2026-10-31',
    })
    expect(parsePlanMonthRange('2026-02-01')).toEqual({
      start: '2026-02-01',
      end: '2026-02-28',
    })
    expect(parsePlanMonthRange('2024-02-10')).toEqual({
      start: '2024-02-01',
      end: '2024-02-29',
    })
    expect(parsePlanMonthRange('2026-09')).toEqual({
      start: '2026-09-01',
      end: '2026-09-30',
    })
    expect(parsePlanMonthRange('2026年9月')).toEqual({
      start: '2026-09-01',
      end: '2026-09-30',
    })
    expect(parsePlanMonthRange('')).toBeNull()
    expect(parsePlanMonthRange('invalid-date')).toBeNull()
  })
})
