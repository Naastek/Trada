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
import { optionLabel, inventoryStatusOptions } from './utils/format'

export type InventorySortField = 'warehouse' | 'product' | 'onHand' | 'allocated' | 'available' | 'balanceDate' | 'updated' | 'status'
export type InventorySortDirection = 'asc' | 'desc'

export type InventoryTableRow = {
  warehouse_id: string
  product_id: string
  status: string
  update_time: string
  warehouse_name: string
  product_name: string
  on_hand_qty_ton: string
  allocated_qty_ton: string
  available_qty_ton: string
  balance_date?: string | null
}

export type InventoryTableFilters = {
  query: string
  warehouseIds: string[]
  productIds: string[]
  statuses: string[]
  onHand: NumberColumnFilter | null
  allocated: NumberColumnFilter | null
  available: NumberColumnFilter | null
  balanceDate: DateColumnFilter | null
  updated: DateColumnFilter | null
}

export type InventoryTableSort = {
  field: InventorySortField
  direction: InventorySortDirection
}

export type InventoryTableSortStack = InventoryTableSort[]

export const emptyInventoryFilters: InventoryTableFilters = {
  query: '',
  warehouseIds: [],
  productIds: [],
  statuses: [],
  onHand: null,
  allocated: null,
  available: null,
  balanceDate: null,
  updated: null,
}

export const defaultInventorySorts: InventoryTableSort[] = [{ field: 'warehouse', direction: 'asc' }]

export const inventorySortFields = [
  'warehouse',
  'product',
  'onHand',
  'allocated',
  'available',
  'balanceDate',
  'updated',
  'status',
] as const satisfies readonly InventorySortField[]

export function isInventoryFilterActive(filters: InventoryTableFilters) {
  return Boolean(
    filters.query.trim()
    || filters.warehouseIds.length
    || filters.productIds.length
    || filters.statuses.length
    || isNumberFilterActive(filters.onHand)
    || isNumberFilterActive(filters.allocated)
    || isNumberFilterActive(filters.available)
    || isDateFilterActive(filters.balanceDate)
    || isDateFilterActive(filters.updated),
  )
}

export function filterAndSortInventoryRows<T extends InventoryTableRow>(
  rows: T[],
  options: { filters: InventoryTableFilters; sort: InventoryTableSort | InventoryTableSortStack },
): T[] {
  const { filters, sort } = options
  const sortStack = Array.isArray(sort) ? sort : [sort]
  const filteredRows = rows.filter((row) => {
    if (!matchSelectedIds(row.warehouse_id, filters.warehouseIds)) return false
    if (!matchSelectedIds(row.product_id, filters.productIds)) return false
    if (!matchSelectedIds(row.status, filters.statuses)) return false
    if (!matchNumberFilter(row.on_hand_qty_ton, filters.onHand)) return false
    if (!matchNumberFilter(row.allocated_qty_ton, filters.allocated)) return false
    if (!matchNumberFilter(row.available_qty_ton, filters.available)) return false
    if (!matchDateFilter(row.balance_date, filters.balanceDate)) return false
    if (!matchDateFilter(row.update_time, filters.updated)) return false
    return matchTextQuery(filters.query, [
      row.warehouse_name,
      row.product_name,
      optionLabel(inventoryStatusOptions, row.status),
      row.status,
    ])
  })

  return [...filteredRows].sort((a, b) => compareInventoryRows(a, b, sortStack))
}

function compareInventoryRows<T extends InventoryTableRow>(a: T, b: T, sortStack: InventoryTableSortStack): number {
  for (const sort of sortStack) {
    const compared = compareInventoryRowsBySort(a, b, sort)
    if (compared !== 0) return compared
  }
  return 0
}

function compareInventoryRowsBySort<T extends InventoryTableRow>(a: T, b: T, sort: InventoryTableSort): number {
  const direction = sort.direction === 'asc' ? 1 : -1
  switch (sort.field) {
    case 'updated':
      return compareUpdateTime(a.update_time, b.update_time, sort.direction)
    case 'balanceDate':
      return compareUpdateTime(a.balance_date ?? '', b.balance_date ?? '', sort.direction)
    case 'onHand':
      return compareNumberValues(a.on_hand_qty_ton, b.on_hand_qty_ton, sort.direction)
    case 'allocated':
      return compareNumberValues(a.allocated_qty_ton, b.allocated_qty_ton, sort.direction)
    case 'available':
      return compareNumberValues(a.available_qty_ton, b.available_qty_ton, sort.direction)
    case 'warehouse':
      return a.warehouse_name.localeCompare(b.warehouse_name, 'zh-Hans-CN') * direction
    case 'product':
      return a.product_name.localeCompare(b.product_name, 'zh-Hans-CN') * direction
    case 'status':
      return a.status.localeCompare(b.status, 'zh-Hans-CN') * direction
    default: {
      const exhaustive: never = sort.field
      return exhaustive
    }
  }
}

function compareNumberValues(a: string | number | null | undefined, b: string | number | null | undefined, direction: InventorySortDirection): number {
  const first = Number(a ?? 0)
  const second = Number(b ?? 0)
  const compared = first === second ? 0 : first > second ? 1 : -1
  return direction === 'asc' ? compared : -compared
}

function compareUpdateTime(a: string, b: string, direction: InventorySortDirection): number {
  if (!a && !b) return 0
  if (!a) return 1
  if (!b) return -1
  const first = Date.parse(a)
  const second = Date.parse(b)
  const compared = first === second ? 0 : first > second ? 1 : -1
  return direction === 'asc' ? compared : -compared
}
