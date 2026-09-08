import {
  isDateFilterActive,
  isNumberFilterActive,
  matchDateFilter,
  matchNumberFilter,
  matchSelectedIds,
  matchTextQuery,
  type DateColumnFilter,
  type NumberColumnFilter,
} from './tableColumnFilters'

export type TransitSortField = 'product' | 'warehouse' | 'week' | 'available' | 'quantity' | 'snapshot'
export type TransitSortDirection = 'asc' | 'desc'

export type TransitTableRow = {
  product_id: string
  target_warehouse_id: string
  product_name: string
  warehouse_name: string
  schedule_year: number
  schedule_week: number
  available_date: string
  quantity_ton: string | number
  snapshot_date: string | null
}

export type TransitTableFilters = {
  query: string
  productIds: string[]
  warehouseIds: string[]
  weekKeys: string[]
  availableDate: DateColumnFilter | null
  quantity: NumberColumnFilter | null
  snapshotDate: DateColumnFilter | null
}

export type TransitTableSort = {
  field: TransitSortField
  direction: TransitSortDirection
}

export type TransitTableSortStack = TransitTableSort[]

export const emptyTransitFilters: TransitTableFilters = {
  query: '',
  productIds: [],
  warehouseIds: [],
  weekKeys: [],
  availableDate: null,
  quantity: null,
  snapshotDate: null,
}

export const defaultTransitSorts: TransitTableSort[] = [
  { field: 'available', direction: 'asc' },
  { field: 'product', direction: 'asc' },
]

export const transitSortFields = [
  'product',
  'warehouse',
  'week',
  'available',
  'quantity',
  'snapshot',
] as const satisfies readonly TransitSortField[]

export function transitWeekKey(row: Pick<TransitTableRow, 'schedule_year' | 'schedule_week'>) {
  return `${row.schedule_year}-W${String(row.schedule_week).padStart(2, '0')}`
}

export function transitWeekLabel(row: Pick<TransitTableRow, 'schedule_year' | 'schedule_week'>) {
  return `${row.schedule_year} 年第 ${row.schedule_week} 周`
}

export function isTransitFilterActive(filters: TransitTableFilters) {
  return Boolean(
    filters.query.trim()
    || filters.productIds.length
    || filters.warehouseIds.length
    || filters.weekKeys.length
    || isDateFilterActive(filters.availableDate)
    || isNumberFilterActive(filters.quantity)
    || isDateFilterActive(filters.snapshotDate),
  )
}

export function filterAndSortTransitRows<T extends TransitTableRow>(
  rows: T[],
  options: { filters: TransitTableFilters; sort: TransitTableSort | TransitTableSortStack },
): T[] {
  const { filters, sort } = options
  const sortStack = Array.isArray(sort) ? sort : [sort]
  const filteredRows = rows.filter((row) => {
    if (!matchSelectedIds(row.product_id, filters.productIds)) return false
    if (!matchSelectedIds(row.target_warehouse_id, filters.warehouseIds)) return false
    if (!matchSelectedIds(transitWeekKey(row), filters.weekKeys)) return false
    if (!matchDateFilter(row.available_date, filters.availableDate)) return false
    if (!matchNumberFilter(row.quantity_ton, filters.quantity)) return false
    if (!matchDateFilter(row.snapshot_date, filters.snapshotDate)) return false
    return matchTextQuery(filters.query, [
      row.product_name,
      row.warehouse_name,
      transitWeekLabel(row),
      row.available_date,
      row.snapshot_date,
    ])
  })

  return [...filteredRows].sort((left, right) => compareTransitRows(left, right, sortStack))
}

function compareTransitRows<T extends TransitTableRow>(
  left: T,
  right: T,
  sortStack: TransitTableSortStack,
) {
  for (const sort of sortStack) {
    const compared = compareTransitRowsBySort(left, right, sort)
    if (compared !== 0) return compared
  }
  return 0
}

function compareTransitRowsBySort<T extends TransitTableRow>(left: T, right: T, sort: TransitTableSort) {
  const direction = sort.direction === 'asc' ? 1 : -1
  switch (sort.field) {
    case 'week':
      return ((left.schedule_year - right.schedule_year) || (left.schedule_week - right.schedule_week)) * direction
    case 'available':
      return compareDateValues(left.available_date, right.available_date, sort.direction)
    case 'quantity':
      return compareNumberValues(left.quantity_ton, right.quantity_ton, sort.direction)
    case 'snapshot':
      return compareDateValues(left.snapshot_date, right.snapshot_date, sort.direction)
    case 'product':
      return left.product_name.localeCompare(right.product_name, 'zh-Hans-CN') * direction
    case 'warehouse':
      return left.warehouse_name.localeCompare(right.warehouse_name, 'zh-Hans-CN') * direction
    default: {
      const exhaustive: never = sort.field
      return exhaustive
    }
  }
}

function compareNumberValues(
  left: string | number | null | undefined,
  right: string | number | null | undefined,
  direction: TransitSortDirection,
) {
  const first = Number(left ?? 0)
  const second = Number(right ?? 0)
  const compared = first === second ? 0 : first > second ? 1 : -1
  return direction === 'asc' ? compared : -compared
}

function compareDateValues(
  left: string | null | undefined,
  right: string | null | undefined,
  direction: TransitSortDirection,
) {
  if (!left && !right) return 0
  if (!left) return 1
  if (!right) return -1
  const first = Date.parse(left)
  const second = Date.parse(right)
  const compared = first === second ? 0 : first > second ? 1 : -1
  return direction === 'asc' ? compared : -compared
}
