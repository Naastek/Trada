// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  derivePlanLifecycleStatus,
  derivePlanRemainingWindow,
  expandPlanSupplyWeeklyDemands,
  type PlanSupplyInputRow,
} from './customerPlanService'

function supplyRow(overrides: Partial<PlanSupplyInputRow> = {}): PlanSupplyInputRow {
  return {
    splitId: 'SPLIT-001',
    planId: 'PLAN-001',
    customerId: 'CUST-001',
    warehouseId: 'WH-001',
    productId: 'SKU-001',
    planStartDate: '2026-06-01',
    planEndDate: '2026-06-30',
    splitQtyTon: 1000,
    bufferedQtyTon: 1200,
    horizon: null,
    lifecycleStatus: 'not_started',
    remainingStartDate: '2026-06-01',
    remainingEndDate: '2026-06-30',
    ...overrides,
  }
}

describe('derivePlanLifecycleStatus', () => {
  it('marks plans ended before today as expired even when fully ordered', () => {
    expect(
      derivePlanLifecycleStatus({
        planStartDate: '2026-05-01',
        planEndDate: '2026-05-31',
        horizon: '2026-05-31',
        today: '2026-06-11',
      }),
    ).toBe('expired')
  })

  it('marks plans as superseded when the order horizon reaches the plan end', () => {
    expect(
      derivePlanLifecycleStatus({
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        horizon: '2026-06-30',
        today: '2026-05-20',
      }),
    ).toBe('superseded')
  })

  it('marks started plans as in_progress and future plans as not_started', () => {
    expect(
      derivePlanLifecycleStatus({
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        horizon: '2026-06-10',
        today: '2026-06-11',
      }),
    ).toBe('in_progress')
    expect(
      derivePlanLifecycleStatus({
        planStartDate: '2026-07-01',
        planEndDate: '2026-07-31',
        horizon: null,
        today: '2026-06-11',
      }),
    ).toBe('not_started')
  })
})

describe('derivePlanRemainingWindow', () => {
  it('keeps the full window for future plans without orders', () => {
    expect(
      derivePlanRemainingWindow({
        planStartDate: '2026-07-01',
        planEndDate: '2026-07-31',
        horizon: null,
        today: '2026-06-11',
      }),
    ).toEqual({ start: '2026-07-01', end: '2026-07-31' })
  })

  it('starts at today for in-progress plans without orders', () => {
    expect(
      derivePlanRemainingWindow({
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        horizon: null,
        today: '2026-06-11',
      }),
    ).toEqual({ start: '2026-06-11', end: '2026-06-30' })
  })

  it('starts the day after the order horizon when orders take over a leading segment', () => {
    expect(
      derivePlanRemainingWindow({
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        horizon: '2026-06-10',
        today: '2026-05-20',
      }),
    ).toEqual({ start: '2026-06-11', end: '2026-06-30' })
  })

  it('returns null when the plan is fully superseded or expired', () => {
    expect(
      derivePlanRemainingWindow({
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        horizon: '2026-06-30',
        today: '2026-05-20',
      }),
    ).toBeNull()
    expect(
      derivePlanRemainingWindow({
        planStartDate: '2026-05-01',
        planEndDate: '2026-05-31',
        horizon: null,
        today: '2026-06-11',
      }),
    ).toBeNull()
  })
})

describe('expandPlanSupplyWeeklyDemands', () => {
  it('splits a full-month window into ISO week shares using the whole-period daily rate', () => {
    const points = expandPlanSupplyWeeklyDemands([supplyRow()])
    expect(points.map((point) => point.demandDate)).toEqual([
      '2026-06-01',
      '2026-06-08',
      '2026-06-15',
      '2026-06-22',
      '2026-06-29',
    ])
    expect(points.map((point) => point.bufferedQtyTon)).toEqual([280, 280, 280, 280, 80])
    const bufferedTotal = points.reduce((sum, point) => sum + point.bufferedQtyTon, 0)
    expect(bufferedTotal).toBeCloseTo(1200, 6)
    const splitTotal = points.reduce((sum, point) => sum + point.splitQtyTon, 0)
    expect(splitTotal).toBeCloseTo(1000, 6)
  })

  it('keeps the whole-period rate for the remaining tail after order takeover', () => {
    const points = expandPlanSupplyWeeklyDemands([
      supplyRow({ horizon: '2026-06-10', remainingStartDate: '2026-06-11' }),
    ])
    expect(points.map((point) => point.demandDate)).toEqual([
      '2026-06-11',
      '2026-06-15',
      '2026-06-22',
      '2026-06-29',
    ])
    expect(points[0].weekStart).toBe('2026-06-08')
    expect(points.map((point) => point.bufferedQtyTon)).toEqual([160, 280, 280, 80])
    const bufferedTotal = points.reduce((sum, point) => sum + point.bufferedQtyTon, 0)
    expect(bufferedTotal).toBeCloseTo(800, 6)
  })

  it('emits nothing for fully superseded windows and is deterministic', () => {
    const superseded = supplyRow({ remainingStartDate: null, remainingEndDate: null })
    expect(expandPlanSupplyWeeklyDemands([superseded])).toEqual([])
    const rows = [supplyRow({ horizon: '2026-06-10', remainingStartDate: '2026-06-11' })]
    expect(expandPlanSupplyWeeklyDemands(rows)).toEqual(expandPlanSupplyWeeklyDemands(rows))
  })
})
