// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { stokaBusinessDate } from './dates.js'

describe('stokaBusinessDate', () => {
  it.each([
    ['2026-06-15T15:59:59.999Z', '2026-06-15'],
    ['2026-06-15T16:00:00.000Z', '2026-06-16'],
  ])('uses the Asia/Shanghai day at %s', (instant, expected) => {
    expect(stokaBusinessDate(new Date(instant))).toBe(expected)
  })
})
