import type { CustomerPlanRow } from './types'
import {
  isNumberFilterActive,
  matchNumberFilter,
  parseIdList,
  parseNumberFilter,
  parseSortStack,
  serializeIdList,
  serializeNumberFilter,
  serializeSortStack,
  type NumberColumnFilter,
} from './tableColumnFilters'
import type { SearchParamUpdates } from '@trada/shared/navigationState'

export type PlanTableSortField =
  | 'customer'
  | 'month'
  | 'warehouse'
  | 'original'
  | 'remaining'
  | 'amplification'
  | 'adjusted'
  | 'extra'
  | 'lifecycle'
  | 'achievement'

export type PlanTableSort = {
  field: PlanTableSortField
  direction: 'asc' | 'desc'
}

export type PlanTableFilters = {
  customerIds: string[]
  productIds: string[]
  months: string[]
  warehouseIds: string[]
  lifecycleStatuses: string[]
  originalQtyTon: NumberColumnFilter | null
  remainingQtyTon: NumberColumnFilter | null
  amplificationPct: NumberColumnFilter | null
  adjustedQtyTon: NumberColumnFilter | null
  extraQtyTon: NumberColumnFilter | null
  achievementRatePct: NumberColumnFilter | null
}

export type PlanTableRow = Record<string, unknown> & {
  id: string
  planId: string
  plan: CustomerPlanRow
  split: CustomerPlanRow['splits'][number] | null
  isPlanFirstRow: boolean
  customerName: string
  productName: string
  warehouseName: string
  lifecycleStatus: string
  originalQtyTon: number | null
  remainingQtyTon: number | null
  adjustedQtyTon: number | null
  extraQtyTon: number | null
  amplificationPct: number | null
  achievementOriginalQtyTon: number | null
  achievementOrderedQtyTon: number | null
  achievementRatePct: number | null
}

export const emptyPlanTableFilters: PlanTableFilters = {
  customerIds: [],
  productIds: [],
  months: [],
  warehouseIds: [],
  lifecycleStatuses: [],
  originalQtyTon: null,
  remainingQtyTon: null,
  amplificationPct: null,
  adjustedQtyTon: null,
  extraQtyTon: null,
  achievementRatePct: null,
}

/** No sort means retain the page's customer-priority and source order. */
export const defaultPlanTableSorts: PlanTableSort[] = []

export const planTableSortFields = [
  'customer',
  'month',
  'warehouse',
  'original',
  'remaining',
  'amplification',
  'adjusted',
  'extra',
  'lifecycle',
  'achievement',
] as const satisfies readonly PlanTableSortField[]

function searchParams(search?: string) {
  return new URLSearchParams(search ?? (typeof window === 'undefined' ? '' : window.location.search))
}

function validNumberText(value: string | undefined) {
  if (value === undefined || value.trim() === '') return true
  return Number.isFinite(Number(value))
}

/** URL input is untrusted: an invalid numeric condition is cleared instead of matching no rows. */
function parsePlanNumberFilter(raw: string | null) {
  const filter = parseNumberFilter(raw)
  if (!filter) return null
  if (filter.op === 'empty') return filter
  if (filter.op === 'between') {
    if (!validNumberText(filter.min) || !validNumberText(filter.max)) return null
    return filter
  }
  return validNumberText(filter.value) && Boolean(filter.value?.trim()) ? filter : null
}

function parseUniquePlanSorts(raw: string | null) {
  const parsed = parseSortStack(raw, planTableSortFields, defaultPlanTableSorts)
  const seen = new Set<PlanTableSortField>()
  return parsed.filter((item) => {
    if (seen.has(item.field)) return false
    seen.add(item.field)
    return true
  })
}

export function readPlanTableState(search?: string): { filters: PlanTableFilters; sort: PlanTableSort[] } {
  const params = searchParams(search)
  return {
    filters: {
      customerIds: parseIdList(params.get('planCustomerId')),
      productIds: parseIdList(params.get('planProductId')),
      months: parseIdList(params.get('planMonth')),
      warehouseIds: parseIdList(params.get('planWarehouseId')),
      lifecycleStatuses: parseIdList(params.get('planLifecycle')),
      originalQtyTon: parsePlanNumberFilter(params.get('planOriginal')),
      remainingQtyTon: parsePlanNumberFilter(params.get('planRemaining')),
      amplificationPct: parsePlanNumberFilter(params.get('planAmplification')),
      adjustedQtyTon: parsePlanNumberFilter(params.get('planAdjusted')),
      extraQtyTon: parsePlanNumberFilter(params.get('planExtra')),
      achievementRatePct: parsePlanNumberFilter(params.get('planAchievement')),
    },
    sort: parseUniquePlanSorts(params.get('planSort')),
  }
}

export function planTableStateUpdates(filters: PlanTableFilters, sort: readonly PlanTableSort[]): SearchParamUpdates {
  return {
    planCustomerId: serializeIdList(filters.customerIds),
    planProductId: serializeIdList(filters.productIds),
    planMonth: serializeIdList(filters.months),
    planWarehouseId: serializeIdList(filters.warehouseIds),
    planLifecycle: serializeIdList(filters.lifecycleStatuses),
    planOriginal: serializeNumberFilter(filters.originalQtyTon),
    planRemaining: serializeNumberFilter(filters.remainingQtyTon),
    planAmplification: serializeNumberFilter(filters.amplificationPct),
    planAdjusted: serializeNumberFilter(filters.adjustedQtyTon),
    planExtra: serializeNumberFilter(filters.extraQtyTon),
    planAchievement: serializeNumberFilter(filters.achievementRatePct),
    planSort: serializeSortStack(sort, defaultPlanTableSorts),
  }
}

export function isPlanTableFilterActive(filters: PlanTableFilters) {
  return Boolean(
    filters.customerIds.length ||
    filters.productIds.length ||
    filters.months.length ||
    filters.warehouseIds.length ||
    filters.lifecycleStatuses.length ||
    isNumberFilterActive(filters.originalQtyTon) ||
    isNumberFilterActive(filters.remainingQtyTon) ||
    isNumberFilterActive(filters.amplificationPct) ||
    isNumberFilterActive(filters.adjustedQtyTon) ||
    isNumberFilterActive(filters.extraQtyTon) ||
    isNumberFilterActive(filters.achievementRatePct),
  )
}

function matchesSelected(value: string, selectedValues: readonly string[]) {
  return selectedValues.length === 0 || selectedValues.includes(value)
}

function displayMonth(row: PlanTableRow) {
  return row.plan.planStartDate.slice(0, 7)
}

function compareText(left: string, right: string) {
  return left.localeCompare(right, 'zh-Hans-CN')
}

function compareOptionalNumber(left: number | null, right: number | null) {
  if (left === null && right === null) return 0
  if (left === null) return 1
  if (right === null) return -1
  return left === right ? 0 : left > right ? 1 : -1
}

function comparePlanRows(left: PlanTableRow, right: PlanTableRow, sort: readonly PlanTableSort[]) {
  for (const item of sort) {
    let compared = 0
    switch (item.field) {
      case 'month': compared = compareText(displayMonth(left), displayMonth(right)); break
      case 'customer': compared = compareText(left.customerName, right.customerName); break
      case 'warehouse': compared = compareText(left.warehouseName, right.warehouseName); break
      case 'original': compared = compareOptionalNumber(left.originalQtyTon, right.originalQtyTon); break
      case 'remaining': compared = compareOptionalNumber(left.remainingQtyTon, right.remainingQtyTon); break
      case 'amplification': compared = compareOptionalNumber(left.amplificationPct, right.amplificationPct); break
      case 'adjusted': compared = compareOptionalNumber(left.adjustedQtyTon, right.adjustedQtyTon); break
      case 'extra': compared = compareOptionalNumber(left.extraQtyTon, right.extraQtyTon); break
      case 'lifecycle': compared = compareText(left.lifecycleStatus, right.lifecycleStatus); break
      case 'achievement': compared = compareOptionalNumber(left.achievementRatePct, right.achievementRatePct); break
      default: {
        const exhaustive: never = item.field
        return exhaustive
      }
    }
    if (compared !== 0) {
      // Missing values always remain after known values, regardless of direction.
      const leftMissing = numericSortValue(left, item.field) === null
      const rightMissing = numericSortValue(right, item.field) === null
      if (leftMissing || rightMissing) return compared
      return item.direction === 'asc' ? compared : -compared
    }
  }
  return 0
}

function numericSortValue(row: PlanTableRow, field: PlanTableSortField) {
  switch (field) {
    case 'original': return row.originalQtyTon
    case 'remaining': return row.remainingQtyTon
    case 'amplification': return row.amplificationPct
    case 'adjusted': return row.adjustedQtyTon
    case 'extra': return row.extraQtyTon
    case 'achievement': return row.achievementRatePct
    default: return 0
  }
}

/**
 * Filters and sorts visible warehouse splits directly. A plan's identity is
 * repeated at the start of every contiguous segment after sorting, so a split
 * can never lose its customer, period or SKU context.
 */
export function filterAndSortPlanRows(
  rows: readonly PlanTableRow[],
  options: { filters: PlanTableFilters; sort: readonly PlanTableSort[] },
): PlanTableRow[] {
  const { filters, sort } = options
  const filtered = rows.filter((row) => (
    matchesSelected(row.plan.customerId, filters.customerIds) &&
    matchesSelected(row.plan.productId, filters.productIds) &&
    matchesSelected(displayMonth(row), filters.months) &&
    matchesSelected(row.split?.warehouseId ?? 'unassigned', filters.warehouseIds) &&
    matchesSelected(row.lifecycleStatus, filters.lifecycleStatuses) &&
    matchNumberFilter(row.originalQtyTon, filters.originalQtyTon) &&
    matchNumberFilter(row.remainingQtyTon, filters.remainingQtyTon) &&
    matchNumberFilter(row.amplificationPct, filters.amplificationPct) &&
    matchNumberFilter(row.adjustedQtyTon, filters.adjustedQtyTon) &&
    matchNumberFilter(row.extraQtyTon, filters.extraQtyTon) &&
    matchNumberFilter(row.achievementRatePct, filters.achievementRatePct)
  ))

  const sorted = sort.length ? [...filtered].sort((left, right) => comparePlanRows(left, right, sort)) : filtered
  return sorted.map((row, index) => ({ ...row, isPlanFirstRow: index === 0 || sorted[index - 1]?.planId !== row.planId }))
}
