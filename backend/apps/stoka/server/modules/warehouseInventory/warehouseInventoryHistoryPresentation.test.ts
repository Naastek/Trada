import { describe, expect, it } from 'vitest'

import { dateTimeIso, sourceLabel } from './warehouseInventoryHistoryPresentation.js'

describe('warehouse inventory history presentation', () => {
  it('preserves null, valid timestamp, and malformed source timestamp behavior', () => {
    expect(dateTimeIso(null)).toBeNull()
    expect(dateTimeIso(undefined)).toBeNull()
    expect(dateTimeIso(0)).toBeNull()
    expect(dateTimeIso('')).toBeNull()
    expect(dateTimeIso(new Date('2026-10-22T01:02:03.000Z'))).toBe('2026-10-22T01:02:03.000Z')
    expect(dateTimeIso('2026-10-22T01:02:03.000Z')).toBe('2026-10-22T01:02:03.000Z')
    expect(dateTimeIso('not-a-date\r\n')).toBe('not-a-date\r\n')
    const date = new Date('2026-10-22T01:02:03.000Z')
    const timestamp = date.getTime()
    expect(dateTimeIso(date)).toBe('2026-10-22T01:02:03.000Z')
    expect(date.getTime()).toBe(timestamp)
    expect(() => dateTimeIso(new Date('invalid'))).toThrow(RangeError)
  })

  it('maps known source codes in priority order and leaves unknown codes unchanged', () => {
    expect(sourceLabel('shipment:S-1:undo')).toBe('船期撤销库存录入')
    expect(sourceLabel('shipment:S-1')).toBe('船期录入库存')
    expect(sourceLabel('manual_date_correction')).toBe('库存有效日期更正')
    expect(sourceLabel('manual_alignment')).toBe('手动对齐')
    expect(sourceLabel('alignment')).toBe('表格对齐')
    expect(sourceLabel('manual')).toBe('库存录入')
    expect(sourceLabel('')).toBe('')
    expect(sourceLabel('future-source\r\n')).toBe('future-source\r\n')
    expect(['manual', 'shipment:S-1:undo', 'manual'].map(sourceLabel)).toEqual(['库存录入', '船期撤销库存录入', '库存录入'])
  })
})
