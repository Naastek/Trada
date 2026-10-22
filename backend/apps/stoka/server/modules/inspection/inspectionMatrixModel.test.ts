import { describe, expect, it } from 'vitest'
import type { PlanSupplyInputRow } from '../customerPlan/customerPlanService'
import {
  clipPlanRowsToInventoryBaselines,
  emptyCell,
  forecastRiskLevel,
  hasUsableInventoryBaselineDate,
  matchesMatrixAlert,
  minRiskLevel,
  normalizeRiskLevel,
  statusFromCell,
} from './inspectionMatrixModel'

const plan: PlanSupplyInputRow = {
  splitId: 'S1', planId: 'P1', customerId: 'C1', warehouseId: 'W1', productId: 'SKU1',
  planStartDate: '2026-06-01', planEndDate: '2026-06-30',
  splitQtyTon: 10, splitBoxQty: 1000, packageWeightKg: 10, bufferedQtyTon: 10,
  orderedBoxQty: 0, scheduleStartDate: '2026-06-01', lifecycleStatus: 'in_progress',
  remainingStartDate: '2026-06-10', remainingEndDate: '2026-06-20',
}

describe('inspection matrix pure model', () => {
  it('clips remaining plan supply at the day after a usable end-of-day balance', () => {
    const result = clipPlanRowsToInventoryBaselines([plan], new Map([['W1::SKU1', '2026-06-15']]), '2026-06-16')
    expect(result[0]).toMatchObject({ remainingStartDate: '2026-06-16', remainingEndDate: '2026-06-20' })
    expect(result[0].scheduleStartDate).toBe('2026-06-01')
    expect(plan.remainingStartDate).toBe('2026-06-10')

    const afterEnd = clipPlanRowsToInventoryBaselines([plan], new Map([['W1::SKU1', '2026-06-20']]), '2026-06-20')
    expect(afterEnd[0]).toMatchObject({ remainingStartDate: null, remainingEndDate: null })
  })

  it('preserves empty, missing and duplicate plan rows in source order', () => {
    const dates = new Map<string, string | null>()
    expect(clipPlanRowsToInventoryBaselines([], dates, '2026-06-16')).toEqual([])
    const second = { ...plan, splitId: 'S0', productId: 'SKU0' }
    const input = [plan, second, plan]
    const result = clipPlanRowsToInventoryBaselines(input, dates, '2026-06-16')
    expect(result.map(row => row.splitId)).toEqual(['S1', 'S0', 'S1'])
    expect(result[0]).toBe(plan)
    expect(input).toEqual([plan, second, plan])
    expect(hasUsableInventoryBaselineDate(null, '2026-06-16')).toBe(false)
    expect(hasUsableInventoryBaselineDate(undefined, '2026-06-16')).toBe(false)
  })

  it('ignores stale, future and malformed balance dates', () => {
    for (const date of ['2025-06-14', '2026-06-17', 'not-a-date']) {
      expect(hasUsableInventoryBaselineDate(date, '2026-06-16')).toBe(false)
      expect(clipPlanRowsToInventoryBaselines([plan], new Map([['W1::SKU1', date]]), '2026-06-16')[0]).toBe(plan)
    }
  })

  it('derives stockout color from projection before runway or saved alert risk', () => {
    const cell = emptyCell()
    cell.alertRiskLevel = 'P0'
    expect(statusFromCell(cell)).toBe('none')
    cell.runwayDays = 8
    expect(statusFromCell(cell)).toBe('risk')
    cell.projectedBalanceQty = -0.1
    expect(statusFromCell(cell)).toBe('missing')
    cell.projectedBalanceQty = 1
    cell.intraPeriodStockoutDate = '2026-06-16'
    expect(statusFromCell(cell)).toBe('missing')
    cell.intraPeriodStockoutDate = null
    cell.runwayCensored = true
    cell.plannedQty = 1
    expect(statusFromCell(cell)).toBe('covered')
    expect(forecastRiskLevel('missing')).toBe('P1')
    expect(forecastRiskLevel('risk')).toBe('P2')
    expect(forecastRiskLevel('none')).toBeNull()
  })

  it('keeps risk severity and alert matching boundaries distinct', () => {
    expect(normalizeRiskLevel('P0')).toBe('P0')
    expect(normalizeRiskLevel('p0')).toBeNull()
    expect(minRiskLevel('P3', 'P1')).toBe('P1')
    expect(minRiskLevel(null, 'P2')).toBe('P2')
    expect(minRiskLevel('P2', null)).toBe('P2')
    expect(minRiskLevel(null, null)).toBeNull()
    expect(matchesMatrixAlert({ status: 'warning', planRisk: false }, 'risk')).toBe(true)
    expect(matchesMatrixAlert({ status: 'risk', planRisk: false }, 'plan_risk')).toBe(false)
    expect(matchesMatrixAlert({ status: 'covered', planRisk: true }, 'plan_risk')).toBe(true)
    expect(matchesMatrixAlert({ status: 'critical', planRisk: false }, 'missing')).toBe(false)
  })

  it('creates independent mutable buckets for each matrix cell', () => {
    const first = emptyCell()
    const second = emptyCell()
    first.inboundEvents.set('2026-06-16', 2)
    first.riskEventStarts.push('2026-06-16')
    expect(second.inboundEvents.size).toBe(0)
    expect(second.riskEventStarts).toEqual([])
  })
})
