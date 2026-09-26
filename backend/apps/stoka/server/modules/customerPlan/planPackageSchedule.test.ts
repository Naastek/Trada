import { describe, expect, it } from 'vitest'
import { addDays } from '../../shared/dates'
import { planPackageShareInRange, remainingPlanPackageShareInRange } from './planPackageSchedule'
import { expandPlanSupplyDemands, type PlanSupplyInputRow } from './customerPlanService'
import { calculationRunFreshness } from '../calculation/calculationFreshness'

const plan = { planStartDate: '2026-09-01', planEndDate: '2026-09-30', splitBoxQty: 100, packageWeightKg: 10 }
const share = (from: string, to = from, changes = {}) => planPackageShareInRange({ ...plan, ...changes }, from, to)

describe('whole-package calendar plan shares', () => {
  it.each([['2026-02-01', 28], ['2028-02-01', 29], ['2026-09-01', 30], ['2026-10-01', 31]] as const)(
    'conserves the exact monthly packages for %s', (start, days) => {
      const end = addDays(start, days - 1)
      const rows = Array.from({ length: days }, (_, index) => planPackageShareInRange({ ...plan, planStartDate: start, planEndDate: end }, addDays(start, index), addDays(start, index)))
      expect(rows.slice(0, -2).every(row => row.splitBoxQty === Math.floor(100 / days))).toBe(true)
      expect(rows.at(-1)?.splitBoxQty).toBe(Math.ceil((100 - Math.floor(100 / days) * (days - 2)) / 2))
      expect(Math.abs(rows.at(-1)!.splitBoxQty - rows.at(-2)!.splitBoxQty)).toBeLessThanOrEqual(1)
      expect(rows.reduce((sum, row) => sum + row.splitBoxQty, 0)).toBe(100)
    },
  )
  it('uses 3 boxes on ordinary dates and 8 on each final date', () => {
    expect(share('2026-09-08').splitBoxQty).toBe(3)
    expect(share('2026-09-30')).toMatchObject({ splitBoxQty: 8, splitQtyTon: 0.08 })
  })
  it('converts tonnage through the actual package specification before rounding daily quantities', () => {
    // 100 tons / 10kg per box = 10,000 boxes; the last dates differ by only 50kg.
    expect(share('2026-09-28', '2026-09-28', { splitBoxQty: 10000 })).toMatchObject({ splitBoxQty: 333, splitQtyTon: 3.33 })
    expect(share('2026-09-29', '2026-09-29', { splitBoxQty: 10000 })).toMatchObject({ splitBoxQty: 338, splitQtyTon: 3.38 })
    expect(share('2026-09-30', '2026-09-30', { splitBoxQty: 10000 })).toMatchObject({ splitBoxQty: 338, splitQtyTon: 3.38 })
    const threeDays = { splitBoxQty: 10, planEndDate: '2026-09-03' }
    expect(['01', '02', '03'].map(day => share(`2026-09-${day}`, `2026-09-${day}`, threeDays).splitBoxQty)).toEqual([3, 3, 4])
  })
  it('does not move compensation onto the last visible day or redistribute a clipped tail', () => {
    expect(share('2026-09-08', '2026-09-29').splitBoxQty).toBe(71)
    expect(share('2026-09-20', '2026-09-30').splitBoxQty).toBe(43)
    const all = share('2026-09-08', '2026-09-30', { amplificationPct: 150 })
    const early = share('2026-09-08', '2026-09-19', { amplificationPct: 150 })
    const late = share('2026-09-20', '2026-09-30', { amplificationPct: 150 })
    expect(all.bufferedBoxQty).toBe(115)
    expect(early.bufferedBoxQty + late.bufferedBoxQty).toBe(115)
    expect(share('2026-09-30', '2026-09-30', { amplificationPct: 150 }).bufferedBoxQty).toBe(5)
  })
  it('uses the same integer package counts for barrels and gram-precision weights', () => {
    expect(share('2026-09-30', '2026-09-30', { packageWeightKg: 20 }).splitQtyTon).toBe(0.16)
    expect(share('2026-09-01', '2026-09-01', { packageWeightKg: 0.333 }).splitQtyTon).toBe(0.000999)
  })
  it('keeps zero plans empty, splits small plans between the final dates, and supports a one-day plan', () => {
    expect(share('2026-09-01', '2026-09-30', { splitBoxQty: 0 }).splitBoxQty).toBe(0)
    expect(share('2026-09-01', '2026-09-29', { splitBoxQty: 2 }).splitBoxQty).toBe(1)
    expect(share('2026-09-30', '2026-09-30', { splitBoxQty: 2 }).splitBoxQty).toBe(1)
    expect(share('2026-09-01', '2026-09-01', { planEndDate: '2026-09-01' }).splitBoxQty).toBe(100)
    expect(() => share('2026-09-01', '2026-09-30', { packageWeightKg: NaN })).toThrow('重量')
    expect(() => share('2026-09-01', '2026-09-30', { splitBoxQty: undefined })).toThrow('包装数量')
  })
  it('makes ISO weeks exact sums of the same daily package schedule including the final compensation', () => {
    const row: PlanSupplyInputRow = { ...plan, splitId:'S', planId:'P', customerId:'C', warehouseId:'W', productId:'SKU',
      splitQtyTon:1, bufferedQtyTon:1, amplificationPct:150, orderedBoxQty: 31, scheduleStartDate: '2026-09-08',
      lifecycleStatus:'in_progress', remainingStartDate:'2026-09-08', remainingEndDate:'2026-09-30' }
    const daily = expandPlanSupplyDemands([row], 'daily_linear')
    const weekly = expandPlanSupplyDemands([row], 'iso_week_linear')
    for (const week of weekly) {
      const expected = daily.filter(point => point.demandDate >= week.demandDate && point.demandDate <= week.weekEnd)
        .reduce((sum, point) => sum + point.bufferedQtyTon, 0)
      expect(week.bufferedQtyTon).toBeCloseTo(expected, 6)
    }
    expect(weekly.reduce((sum, point) => sum + point.bufferedQtyTon, 0)).toBeCloseTo(1.19, 6)
  })
  it('amplifies first, subtracts all period orders and distributes without moving the anchor', () => {
    const remaining = {
      ...plan, amplificationPct: 150, orderedBoxQty: 80, scheduleStartDate: '2026-09-20',
    }
    expect(remainingPlanPackageShareInRange(remaining, '2026-09-20', '2026-09-30')).toMatchObject({
      splitBoxQty: 20, bufferedBoxQty: 70,
    })
    const early = remainingPlanPackageShareInRange(remaining, '2026-09-20', '2026-09-25')
    const late = remainingPlanPackageShareInRange(remaining, '2026-09-26', '2026-09-30')
    expect(early.bufferedBoxQty + late.bufferedBoxQty).toBe(70)
    expect(remainingPlanPackageShareInRange(remaining, '2026-09-25', '2026-09-25').bufferedBoxQty).toBe(7)
    expect(remainingPlanPackageShareInRange({ ...remaining, orderedBoxQty: 200 }, '2026-09-20', '2026-09-30').bufferedBoxQty).toBe(0)
  })
  it('keeps the quantity left after a month-end order on the last plan day', () => {
    const remaining = { ...plan, orderedBoxQty: 80, scheduleStartDate: '2026-09-30' }
    expect(remainingPlanPackageShareInRange(remaining, '2026-09-30', '2026-09-30')).toMatchObject({
      splitBoxQty: 20,
      bufferedBoxQty: 20,
    })
  })
  it('marks pre-package calculation runs stale without rewriting their history', () => {
    expect(calculationRunFreshness({ id:'old', created_at:null, summary_json:{ planCalculationSemantics:'inventory-day-end-shared-supply-v3' } }).status).toBe('stale')
  })
})
