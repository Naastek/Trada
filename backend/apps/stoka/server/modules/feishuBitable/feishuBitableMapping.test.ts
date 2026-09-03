import { describe, expect, it } from 'vitest'
import { parseFeishuDate } from './feishuBitableMapping.js'

describe('feishu bitable field parsing', () => {
  it('accepts date-only text and millisecond timestamps', () => {
    expect(parseFeishuDate('2026-10-01')).toBe('2026-10-01')
    expect(parseFeishuDate(Date.UTC(2026, 9, 1))).toBe('2026-10-01')
    expect(parseFeishuDate({ text: '2026-09-10' })).toBe('2026-09-10')
    expect(parseFeishuDate('')).toBeNull()
    expect(parseFeishuDate('not-a-date')).toBeNull()
  })
})
