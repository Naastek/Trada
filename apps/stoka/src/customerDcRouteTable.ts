export type CustomerDcRouteSortField = 'dc' | 'warehouse' | 'transportDays' | 'safetyStock' | 'demandSplit' | 'status'
export type CustomerDcRouteSortDirection = 'asc' | 'desc'

export type CustomerDcRouteTableRow = {
  id: string
  dc_name: string
  warehouse_id: string | null
  warehouse_name: string
  transport_days: number | null
  safety_stock_ratio: string | number
  demand_split_ratio: string | number
  status: string
}

export type CustomerDcRouteTableFilters = {
  query: string
  warehouseId: string
  status: string
}

export type CustomerDcRouteTableSort = {
  field: CustomerDcRouteSortField
  direction: CustomerDcRouteSortDirection
}

export function filterAndSortCustomerDcRouteRows<T extends CustomerDcRouteTableRow>(
  rows: T[],
  options: { filters: CustomerDcRouteTableFilters; sort: CustomerDcRouteTableSort },
): T[] {
  const { filters, sort } = options
  const query = filters.query.trim().toLowerCase()
  const filteredRows = rows.filter((row) => {
    if (query) {
      const haystack = `${row.dc_name} ${row.warehouse_name || '未配置'} ${row.status}`.toLowerCase()
      if (!haystack.includes(query)) return false
    }
    if (filters.warehouseId && row.warehouse_id !== filters.warehouseId) return false
    if (filters.status && row.status !== filters.status) return false
    return true
  })

  return [...filteredRows].sort((a, b) => compareCustomerDcRouteRows(a, b, sort))
}

function compareCustomerDcRouteRows<T extends CustomerDcRouteTableRow>(
  a: T,
  b: T,
  sort: CustomerDcRouteTableSort,
): number {
  const direction = sort.direction === 'asc' ? 1 : -1
  if (sort.field === 'transportDays') {
    return compareOptionalNumbers(a.transport_days, b.transport_days, sort.direction)
  }
  if (sort.field === 'safetyStock') {
    return compareOptionalNumbers(a.safety_stock_ratio, b.safety_stock_ratio, sort.direction)
  }
  if (sort.field === 'demandSplit') {
    return compareOptionalNumbers(a.demand_split_ratio, b.demand_split_ratio, sort.direction)
  }
  const first = valueForSort(a, sort.field)
  const second = valueForSort(b, sort.field)
  return first.localeCompare(second, 'zh-Hans-CN') * direction
}

function valueForSort(row: CustomerDcRouteTableRow, field: CustomerDcRouteSortField): string {
  if (field === 'dc') return row.dc_name
  if (field === 'warehouse') return row.warehouse_name || '未配置'
  return row.status
}

function compareOptionalNumbers(
  a: string | number | null | undefined,
  b: string | number | null | undefined,
  direction: CustomerDcRouteSortDirection,
): number {
  if ((a === null || a === undefined || a === '') && (b === null || b === undefined || b === '')) return 0
  if (a === null || a === undefined || a === '') return 1
  if (b === null || b === undefined || b === '') return -1
  const first = Number(a)
  const second = Number(b)
  const compared = first === second ? 0 : first > second ? 1 : -1
  return direction === 'asc' ? compared : -compared
}
