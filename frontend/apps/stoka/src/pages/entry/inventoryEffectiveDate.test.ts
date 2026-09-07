import { describe, expect, it } from 'vitest'
import { defaultInventoryEffectiveDate } from './inventoryEffectiveDate'

describe('defaultInventoryEffectiveDate', () => {
  it.each([
    ['2026-09-07T04:00:00Z', '2026-09-06'],
    ['2026-09-06T15:59:59Z', '2026-09-05'],
    ['2026-09-06T16:00:00Z', '2026-09-06'],
    ['2025-12-31T16:00:00Z', '2025-12-31'],
    ['2024-02-29T16:00:00Z', '2024-02-29'],
  ])('uses the last completed Shanghai day at %s', (instant, expected) => {
    expect(defaultInventoryEffectiveDate(new Date(instant))).toBe(expected)
  })
})
