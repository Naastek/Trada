import { describe, expect, it } from 'vitest'
import type { ActualPickupRow, CustomerPlanRow, CustomerPlanSplitRow } from '../../types'
import { createPlanAchievementReader } from './planAchievement'

function split(overrides: Partial<CustomerPlanSplitRow> = {}): CustomerPlanSplitRow {
  return { id: 'S1', warehouseId: 'W1', splitQtyTon: '100.000', ...overrides } as CustomerPlanSplitRow
}

function plan(overrides: Partial<CustomerPlanRow> = {}): CustomerPlanRow {
  return {
    id: 'P1', customerId: 'C1', productId: 'SKU1', planStartDate: '2026-08-01', planEndDate: '2026-08-31',
    totalQtyTon: '100.000', amplificationPct: '150.00', lifecycleStatus: 'expired', splits: [split()], ...overrides,
  } as CustomerPlanRow
}

function order(overrides: Partial<ActualPickupRow> = {}): ActualPickupRow {
  return {
    id: 'O1', customerId: 'C1', productId: 'SKU1', warehouseId: 'W1', outboundDate: '2026-08-20',
    status: 'posted', qtyTon: '92.000', ...overrides,
  } as ActualPickupRow
}

describe('plan achievement from authorized, posted customer orders', () => {
  it('uses the entire original period, including boundary dates, without amplification or a 100% cap', () => {
    const subject = plan()
    const reader = createPlanAchievementReader([
      order({ qtyTon: '50.000', outboundDate: '2026-08-01' }),
      order({ id: 'O2', qtyTon: '65.000', outboundDate: '2026-08-31' }),
      order({ id: 'next', qtyTon: '400.000', outboundDate: '2026-09-01' }),
      order({ id: 'previous', qtyTon: '400.000', outboundDate: '2026-07-31' }),
    ], true)
    expect(reader.forSplit(subject, subject.splits[0])).toEqual({
      originalQtyTon: 100, orderedQtyTon: 115, ratePct: 115, reason: null,
    })
  })

  it('matches customer, actual SKU and warehouse, excludes cancelled/deleted, and retains historical posted orders', () => {
    const subject = plan()
    const reader = createPlanAchievementReader([
      order({ isExpired: true }),
      order({ id: 'other-customer', customerId: 'C2' }),
      order({ id: 'other-sku', productId: 'SKU2' }),
      order({ id: 'other-warehouse', warehouseId: 'W2' }),
      order({ id: 'cancelled', status: 'cancelled' }),
      order({ id: 'deleted', status: 'deleted' }),
    ], true)
    expect(reader.forSplit(subject, subject.splits[0]).ratePct).toBe(92)
  })

  it('counts distinct same-day same-warehouse Feishu orders separately and uses weighted footer totals', () => {
    const subject = plan({ splits: [split(), split({ id: 'S2', warehouseId: 'W2', splitQtyTon: '300.000' })] })
    const reader = createPlanAchievementReader([
      order({ qtyTon: '20.000', feishuRecordId: 'recA' }),
      order({ id: 'O2', qtyTon: '20.000', feishuRecordId: 'recB' }),
      order({ id: 'O3', warehouseId: 'W2', qtyTon: '240.000' }),
    ], true)
    expect(subject.splits.map((warehouse) => reader.forSplit(subject, warehouse).ratePct)).toEqual([40, 80])
    expect(reader.summary(subject.splits.map((warehouse) => ({ plan: subject, split: warehouse })))).toEqual({
      originalQtyTon: 400, orderedQtyTon: 280, ratePct: 70, reason: null,
    })
    expect(reader.summary([{ plan: subject, split: subject.splits[1] }]).ratePct).toBe(80)
  })

  it('deduplicates orders across overlapping plan periods and repeated displayed split rows', () => {
    const first = plan()
    const second = plan({ id: 'P2', planStartDate: '2026-08-15', splits: [split({ id: 'S2' })] })
    const reader = createPlanAchievementReader([order()], true)
    expect(reader.forSplit(first, first.splits[0]).ratePct).toBe(92)
    expect(reader.forSplit(second, second.splits[0]).ratePct).toBe(92)
    expect(reader.summary([
      { plan: first, split: first.splits[0] }, { plan: first, split: first.splits[0] },
      { plan: second, split: second.splits[0] },
    ])).toEqual({ originalQtyTon: 200, orderedQtyTon: 92, ratePct: 46, reason: null })
  })

  it('keeps zero, no orders, and missing evidence distinct', () => {
    const subject = plan()
    expect(createPlanAchievementReader([], true).forSplit(subject, subject.splits[0])).toEqual({
      originalQtyTon: 100, orderedQtyTon: 0, ratePct: 0, reason: null,
    })
    expect(createPlanAchievementReader([order()], true).forSplit(subject, split({ splitQtyTon: '0.000' }))).toEqual({
      originalQtyTon: 0, orderedQtyTon: 92, ratePct: null, reason: null,
    })
    const denied = createPlanAchievementReader([order()], false)
    expect(denied.forSplit(subject, subject.splits[0])).toEqual({
      originalQtyTon: 100, orderedQtyTon: null, ratePct: null, reason: 'orders_permission',
    })
    expect(createPlanAchievementReader([order({ qtyTon: '' })], true).forSplit(subject, subject.splits[0])).toMatchObject({
      ratePct: null, orderedQtyTon: null, reason: 'missing_data',
    })
    expect(createPlanAchievementReader([order()], true).forSplit(subject, null)).toMatchObject({
      ratePct: null, originalQtyTon: null, reason: 'missing_data',
    })
  })

  it('supports non-month and cross-year periods without treating missing dates as no call-off', () => {
    const subject = plan({ planStartDate: '2026-12-20', planEndDate: '2027-01-10' })
    expect(createPlanAchievementReader([order({ outboundDate: '2027-01-01' })], true).forSplit(subject, subject.splits[0]).ratePct).toBe(92)
    expect(createPlanAchievementReader([order({ outboundDate: '' })], true).forSplit(subject, subject.splits[0]).reason).toBe('missing_data')
    expect(createPlanAchievementReader([], true).forSplit({ ...subject, planStartDate: '2026-02-30' }, subject.splits[0]).reason).toBe('missing_data')
  })

  it('includes registered future-dated orders, updates after source corrections and never mutates the source', () => {
    const subject = plan({ lifecycleStatus: 'in_progress' })
    const orders = [order({ outboundDate: '2026-08-31' })]
    const before = JSON.stringify({ subject, orders })
    expect(createPlanAchievementReader(orders, true).forSplit(subject, subject.splits[0]).ratePct).toBe(92)
    expect(createPlanAchievementReader([order({ qtyTon: '50.000' })], true).forSplit(subject, subject.splits[0]).ratePct).toBe(50)
    expect(JSON.stringify({ subject, orders })).toBe(before)
  })
})
