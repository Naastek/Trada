import { describe, expect, it } from 'vitest'
import {
  allocateRoundedQuantitiesForBoxes,
  distributeBoxesByRatio,
  resolveUniqueBoxQtyFromTon,
} from './productQuantity'

describe('frontend product quantity rules', () => {
  it('uses the same rounded scale-3 inverse candidate rule as the API', () => {
    expect(resolveUniqueBoxQtyFromTon('0.017', '16.500')).toEqual({ ok: true, boxQty: 1 })
    expect(resolveUniqueBoxQtyFromTon('0.033', '16.500')).toEqual({ ok: true, boxQty: 2 })
    expect(resolveUniqueBoxQtyFromTon('0.016', '16.500')).toEqual({ ok: false, reason: 'none' })
    expect(resolveUniqueBoxQtyFromTon('0.001', '0.400')).toEqual({ ok: false, reason: 'ambiguous' })
  })

  it('allocates scale-3 quantities by largest remainder with stable ties', () => {
    expect(allocateRoundedQuantitiesForBoxes([1, 1], '16.500')).toEqual(['0.017', '0.016'])
    expect(allocateRoundedQuantitiesForBoxes([1, 2], '16.400')).toEqual(['0.016', '0.033'])
  })

  it('distributes integer boxes by exact scale-2 ratios with stable ties', () => {
    expect(distributeBoxesByRatio(3, [
      { key: 'A', ratioPct: '50.00' },
      { key: 'B', ratioPct: '50.00' },
    ])).toEqual([{ key: 'A', boxes: 2 }, { key: 'B', boxes: 1 }])
    expect(distributeBoxesByRatio(7, [
      { key: 'A', ratioPct: '33.33' },
      { key: 'B', ratioPct: '66.67' },
    ])).toEqual([{ key: 'A', boxes: 2 }, { key: 'B', boxes: 5 }])
  })

  it.each([
    {
      totalBoxes: 30_000,
      ratios: [
        { key: 'A', ratioPct: '50.00' },
        { key: 'B', ratioPct: '49.99' },
      ],
    },
    {
      totalBoxes: 1_000_000,
      ratios: [
        { key: 'A', ratioPct: '50.01' },
        { key: 'B', ratioPct: '50.00' },
      ],
    },
  ])('rejects legacy template ratios that do not total exactly 100% for $totalBoxes boxes', ({ totalBoxes, ratios }) => {
    expect(() => distributeBoxesByRatio(totalBoxes, ratios)).toThrow('分摊模板比例合计必须等于 100%')
  })

  it.each([30_000, 1_000_000])('preserves all $totalBoxes boxes for a valid large allocation', (totalBoxes) => {
    const rows = distributeBoxesByRatio(totalBoxes, [
      { key: 'A', ratioPct: '33.33' },
      { key: 'B', ratioPct: '66.67' },
    ])
    expect(rows.reduce((sum, row) => sum + row.boxes, 0)).toBe(totalBoxes)
  })
})
