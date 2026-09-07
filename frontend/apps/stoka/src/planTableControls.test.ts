import { describe, expect, it } from 'vitest'
import type { CustomerPlanRow } from './types'
import {
  emptyPlanTableFilters,
  filterAndSortPlanRows,
  planTableStateUpdates,
  readPlanTableState,
  type PlanTableRow,
} from './planTableControls'

function row(overrides: Partial<PlanTableRow> = {}): PlanTableRow {
  const plan = {
    id: 'P1', customerId: 'C1', productId: 'SKU1', planStartDate: '2026-08-01', planEndDate: '2026-08-31',
    lifecycleStatus: 'in_progress', splits: [],
  } as unknown as CustomerPlanRow
  return {
    id: 'P1:S1', planId: 'P1', plan, split: null, isPlanFirstRow: true,
    customerName: '客户一', productName: '产品一', warehouseName: '上海仓', lifecycleStatus: 'in_progress',
    originalQtyTon: 10, remainingQtyTon: 6, adjustedQtyTon: 9, extraQtyTon: 3, amplificationPct: 150,
    achievementOriginalQtyTon: 10, achievementOrderedQtyTon: 5, achievementRatePct: 50,
    ...overrides,
  }
}

describe('plan table controls', () => {
  it('sorts months chronologically across years and filters by start month', () => {
    const dates = ['2027-01-01', '2026-12-20', '2026-02-01']
    const rows = dates.map((date, index) => row({ id: String(index), planId: String(index), plan: { ...row().plan, planStartDate: date } }))
    const ascending = filterAndSortPlanRows(rows, { filters: emptyPlanTableFilters, sort: [{ field: 'month', direction: 'asc' }] })
    expect(ascending.map((item) => item.id)).toEqual(['2', '1', '0'])
    const descending = filterAndSortPlanRows(rows, { filters: emptyPlanTableFilters, sort: [{ field: 'month', direction: 'desc' }] })
    expect(descending.map((item) => item.id)).toEqual(['0', '1', '2'])
    const filtered = filterAndSortPlanRows(rows, { filters: { ...emptyPlanTableFilters, months: ['2026-12'] }, sort: [] })
    expect(filtered.map((item) => item.id)).toEqual(['1'])
  })

  it('round-trips filters and explicit multi-sort through the URL', () => {
    const filters = {
      ...emptyPlanTableFilters,
      customerIds: ['C1'],
      months: ['2026-08'],
      warehouseIds: ['W1'],
      achievementRatePct: { op: 'between' as const, min: '20', max: '90' },
    }
    const sort = [{ field: 'month' as const, direction: 'asc' as const }, { field: 'warehouse' as const, direction: 'desc' as const }]
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(planTableStateUpdates(filters, sort))) {
      if (typeof value === 'string') params.set(key, value)
    }
    expect(readPlanTableState(`?${params.toString()}`)).toEqual({ filters, sort })
  })

  it('clears invalid numeric conditions and duplicate sort fields from untrusted URLs', () => {
    const state = readPlanTableState('?planOriginal=gte:not-a-number&planAchievement=between:10:bad&planSort=warehouse.asc,warehouse.desc,unknown.desc')
    expect(state.filters.originalQtyTon).toBeNull()
    expect(state.filters.achievementRatePct).toBeNull()
    expect(state.sort).toEqual([{ field: 'warehouse', direction: 'asc' }])
  })

  it('filters individual warehouse splits and repeats a plan identity when direct row sorting separates its splits', () => {
    const firstA = row({ id: 'P1:S1', warehouseName: '上海仓', planId: 'P1', split: { id: 'S1', warehouseId: 'W1' } as CustomerPlanRow['splits'][number], originalQtyTon: 100, isPlanFirstRow: true })
    const firstB = row({ id: 'P1:S2', warehouseName: '广州仓', planId: 'P1', split: { id: 'S2', warehouseId: 'W2' } as CustomerPlanRow['splits'][number], originalQtyTon: 50, isPlanFirstRow: false })
    const second = row({ id: 'P2:S1', planId: 'P2', split: { id: 'S3', warehouseId: 'W1' } as CustomerPlanRow['splits'][number], plan: { ...firstA.plan, id: 'P2', customerId: 'C2' }, customerName: '客户二', warehouseName: '北京仓', originalQtyTon: 70 })
    const result = filterAndSortPlanRows([firstA, firstB, second], {
      filters: { ...emptyPlanTableFilters, warehouseIds: ['W1'] },
      sort: [{ field: 'customer', direction: 'desc' }],
    })
    expect(result.map((item) => item.planId)).toEqual(['P1', 'P2'])
    expect(result.map((item) => item.isPlanFirstRow)).toEqual([true, true])
    const directRows = filterAndSortPlanRows([firstA, firstB, second], {
      filters: emptyPlanTableFilters,
      sort: [{ field: 'original', direction: 'asc' }],
    })
    expect(directRows.map((item) => item.id)).toEqual(['P1:S2', 'P2:S1', 'P1:S1'])
    expect(directRows.map((item) => item.isPlanFirstRow)).toEqual([true, true, true])
  })

  it('does not use a missing metric as zero in number filters or group ordering', () => {
    const incomplete = row({ id: 'P1:S1', originalQtyTon: null, remainingQtyTon: null })
    const complete = row({ id: 'P2:S1', planId: 'P2', plan: { ...incomplete.plan, id: 'P2' }, originalQtyTon: 4, remainingQtyTon: 2 })
    const filtered = filterAndSortPlanRows([incomplete, complete], {
      filters: { ...emptyPlanTableFilters, remainingQtyTon: { op: 'gte', value: '0' } }, sort: [],
    })
    expect(filtered.map((item) => item.planId)).toEqual(['P2'])
    const sorted = filterAndSortPlanRows([incomplete, complete], {
      filters: emptyPlanTableFilters, sort: [{ field: 'original', direction: 'asc' }],
    })
    expect(sorted.map((item) => item.planId)).toEqual(['P2', 'P1'])
    const descending = filterAndSortPlanRows([incomplete, complete], {
      filters: emptyPlanTableFilters, sort: [{ field: 'original', direction: 'desc' }],
    })
    expect(descending.map((item) => item.planId)).toEqual(['P2', 'P1'])
  })
})
