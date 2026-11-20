import type { ActualPickupRow } from './types'
import { replaceSearchParams, type SearchParamUpdates } from '@trada/shared/navigationState'
import {
  isDateFilterActive,
  isNumberFilterActive,
  matchDateFilter,
  matchNumberFilter,
  matchSelectedIds,
  matchTextQuery,
  parseDateFilter,
  parseIdList,
  parseNumberFilter,
  parseSortStack,
  serializeDateFilter,
  serializeIdList,
  serializeNumberFilter,
  serializeSortStack,
  type DateColumnFilter,
  type NumberColumnFilter,
} from './tableColumnFilters'

export type OrderTableSortField = 'date' | 'customer' | 'warehouse' | 'product' | 'qty' | 'boxes' | 'status' | 'coverage'

export type OrderTableSort = {
  field: OrderTableSortField
  direction: 'asc' | 'desc'
}

export type OrderTableFilters = {
  query: string
  customerIds: string[]
  warehouseIds: string[]
  productIds: string[]
  statuses: string[]
  coverage: string[]
  arrivalDate: DateColumnFilter | null
  qtyTon: NumberColumnFilter | null
  boxQty: NumberColumnFilter | null
}

export type OrderTableRow = ActualPickupRow & {
  customerName: string
  warehouseName: string
  productName: string
  statusLabel: string
  coverageLabel: string
}

export const emptyOrderTableFilters: OrderTableFilters = {
  query: '',
  customerIds: [],
  warehouseIds: [],
  productIds: [],
  statuses: [],
  coverage: [],
  arrivalDate: null,
  qtyTon: null,
  boxQty: null,
}

/** The empty stack deliberately preserves the customer-priority/date order supplied by the workspace. */
export const defaultOrderTableSorts: OrderTableSort[] = []

export const orderTableSortFields = [
  'date',
  'customer',
  'warehouse',
  'product',
  'qty',
  'boxes',
  'status',
  'coverage',
] as const satisfies readonly OrderTableSortField[]

export function orderRowStatus(row: ActualPickupRow) {
  if (row.isExpired) return 'expired'
  if (row.status === 'posted') return 'posted'
  if (row.status === 'cancelled') return 'cancelled'
  return row.status
}

export function orderRowCoverage(row: ActualPickupRow) {
  if (row.isExpired || row.status !== 'posted') return 'not_applicable'
  if (row.coverageKnown !== true) return 'unknown'
  return row.hasCoverageRisk ? 'risk' : 'covered'
}

export function isOrderTableFilterActive(filters: OrderTableFilters) {
  return Boolean(
    filters.query.trim()
    || filters.customerIds.length
    || filters.warehouseIds.length
    || filters.productIds.length
    || filters.statuses.length
    || filters.coverage.length
    || isDateFilterActive(filters.arrivalDate)
    || isNumberFilterActive(filters.qtyTon)
    || isNumberFilterActive(filters.boxQty),
  )
}

export function filterAndSortOrderRows<T extends OrderTableRow>(
  rows: readonly T[],
  options: { filters: OrderTableFilters; sort: readonly OrderTableSort[] },
): T[] {
  const { filters, sort } = options
  const filtered = rows.filter((row) => {
    if (!matchSelectedIds(row.warehouseId, filters.warehouseIds)) return false
    if (!matchSelectedIds(row.customerId, filters.customerIds)) return false
    if (!matchSelectedIds(row.productId, filters.productIds)) return false
    if (!matchSelectedIds(orderRowStatus(row), filters.statuses)) return false
    if (!matchSelectedIds(orderRowCoverage(row), filters.coverage)) return false
    if (!matchDateFilter(row.arrivalDate ?? '', filters.arrivalDate)) return false
    if (!matchNumberFilter(row.qtyTon, filters.qtyTon)) return false
    if (!matchNumberFilter(row.boxQty, filters.boxQty)) return false
    return matchTextQuery(filters.query, [
      row.customerName,
      row.warehouseName,
      row.productName,
      row.remark,
      row.statusLabel,
      row.coverageLabel,
      row.arrivalDate,
    ])
  })

  if (!sort.length) return filtered
  return [...filtered].sort((left, right) => compareOrderRows(left, right, sort))
}

function compareOrderRows(left: OrderTableRow, right: OrderTableRow, sort: readonly OrderTableSort[]) {
  for (const item of sort) {
    let compared = 0
    let missingLast = false
    switch (item.field) {
      case 'date': compared = (left.arrivalDate ?? '').localeCompare(right.arrivalDate ?? ''); break
      case 'customer': compared = left.customerName.localeCompare(right.customerName, 'zh-Hans-CN'); break
      case 'warehouse': compared = left.warehouseName.localeCompare(right.warehouseName, 'zh-Hans-CN'); break
      case 'product': compared = left.productName.localeCompare(right.productName, 'zh-Hans-CN'); break
      case 'qty': ({ compared, missingLast } = compareNumber(left.qtyTon, right.qtyTon)); break
      case 'boxes': ({ compared, missingLast } = compareNumber(left.boxQty, right.boxQty)); break
      case 'status': compared = orderRowStatus(left).localeCompare(orderRowStatus(right), 'zh-Hans-CN'); break
      case 'coverage': compared = orderRowCoverage(left).localeCompare(orderRowCoverage(right), 'zh-Hans-CN'); break
      default: {
        const exhaustive: never = item.field
        return exhaustive
      }
    }
    if (compared !== 0) return missingLast ? compared : compared * (item.direction === 'asc' ? 1 : -1)
  }
  return 0
}

function compareNumber(left: string | number | null | undefined, right: string | number | null | undefined) {
  const a = finiteNumber(left)
  const b = finiteNumber(right)
  if (a === null && b === null) return { compared: 0, missingLast: true }
  if (a === null) return { compared: 1, missingLast: true }
  if (b === null) return { compared: -1, missingLast: true }
  return { compared: a === b ? 0 : a > b ? 1 : -1, missingLast: false }
}

export function orderCoverageSummary(rows: readonly ActualPickupRow[]) {
  const groups = new Map<string, number>()
  for (const row of rows) {
    if (orderRowCoverage(row) !== 'risk') continue
    const key = [row.customerId, row.warehouseId, row.productId, row.arrivalDate].join(':')
    groups.set(key, Math.max(groups.get(key) ?? 0, Number(row.coverageShortageQtyTon ?? 0)))
  }
  return {
    riskGroupCount: groups.size,
    shortageQtyTon: [...groups.values()].reduce((sum, quantity) => sum + quantity, 0),
    unknownOrderCount: rows.filter((row) => orderRowCoverage(row) === 'unknown').length,
  }
}

export function numericOrderTotals(rows: readonly ActualPickupRow[]) {
  return rows.reduce((totals, row) => {
    const qtyTon = finiteNumber(row.qtyTon)
    const boxQty = finiteNumber(row.boxQty)
    return {
      qtyTon: totals.qtyTon + (qtyTon ?? 0),
      qtyMissingCount: totals.qtyMissingCount + (qtyTon === null ? 1 : 0),
      boxQty: totals.boxQty + (boxQty ?? 0),
      boxMissingCount: totals.boxMissingCount + (boxQty === null ? 1 : 0),
    }
  }, { qtyTon: 0, qtyMissingCount: 0, boxQty: 0, boxMissingCount: 0 })
}

function finiteNumber(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function searchParams(search?: string) {
  return new URLSearchParams(search ?? (typeof window === 'undefined' ? '' : window.location.search))
}

export function readOrderTableState(search?: string): { filters: OrderTableFilters; sort: OrderTableSort[] } {
  const params = searchParams(search)
  return {
    filters: {
      query: params.get('orderQ') ?? '',
      customerIds: parseIdList(params.get('orderCu')),
      warehouseIds: parseIdList(params.get('orderWh')),
      productIds: parseIdList(params.get('orderPr')),
      statuses: parseIdList(params.get('orderSt')).filter((value) => orderStatusValues.has(value)),
      coverage: parseIdList(params.get('orderCov')).filter((value) => orderCoverageValues.has(value)),
      arrivalDate: validDateFilter(parseDateFilter(params.get('orderDate'))),
      qtyTon: validNumberFilter(parseNumberFilter(params.get('orderQty'))),
      boxQty: validNumberFilter(parseNumberFilter(params.get('orderBoxes'))),
    },
    sort: uniqueSortStack(parseSortStack(params.get('orderSort'), orderTableSortFields, defaultOrderTableSorts)),
  }
}

export function orderTableStateUpdates(filters: OrderTableFilters, sort: readonly OrderTableSort[]): SearchParamUpdates {
  return {
    orderQ: filters.query.trim() || null,
    orderCu: serializeIdList(filters.customerIds),
    orderWh: serializeIdList(filters.warehouseIds),
    orderPr: serializeIdList(filters.productIds),
    orderSt: serializeIdList(filters.statuses),
    orderCov: serializeIdList(filters.coverage),
    orderDate: serializeDateFilter(filters.arrivalDate),
    orderQty: serializeNumberFilter(filters.qtyTon),
    orderBoxes: serializeNumberFilter(filters.boxQty),
    orderSort: serializeSortStack(sort, defaultOrderTableSorts),
  }
}

const orderStatusValues = new Set(['posted', 'cancelled', 'expired'])
const orderCoverageValues = new Set(['risk', 'covered', 'unknown', 'not_applicable'])

function validNumberFilter(filter: NumberColumnFilter | null) {
  if (!filter) return null
  if (filter.op === 'empty') return filter
  const values = filter.op === 'between' ? [filter.min, filter.max] : [filter.value]
  return values.some((value) => value !== '' && value !== undefined && !Number.isFinite(Number(value))) ? null : filter
}

function validDateFilter(filter: DateColumnFilter | null) {
  if (!filter) return null
  if (filter.empty) return filter
  return [filter.from, filter.to].some((value) => value && !isIsoDate(value)) ? null : filter
}

function isIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function uniqueSortStack(sort: readonly OrderTableSort[]) {
  const seen = new Set<OrderTableSortField>()
  return sort.filter((item) => {
    if (seen.has(item.field)) return false
    seen.add(item.field)
    return true
  })
}

export function replaceOrderTableSearchParams(updates: SearchParamUpdates) {
  replaceSearchParams(updates)
}
