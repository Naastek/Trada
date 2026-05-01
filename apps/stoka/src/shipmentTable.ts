export type ShipmentSortField =
  | 'vessel'
  | 'product'
  | 'quantity'
  | 'origin'
  | 'destination'
  | 'warehouse'
  | 'etd'
  | 'eta_available'
  | 'eta'
  | 'available'
  | 'status'
  | 'updated'
export type ShipmentSortDirection = 'asc' | 'desc'

export type ShipmentTableRow = {
  vessel_code: string
  product_id: string
  quantity_ton: string
  origin: string | null
  target_warehouse_id: string
  destination_port: string
  warehouse_name: string
  product_name: string
  etd: string | null
  eta: string | null
  expected_available_date: string
  status: string
  updated_at: string
}

export type ShipmentTableFilters = {
  vesselCode: string
  productId: string
  origin: string
  destinationPort: string
  warehouseId: string
  status: string
}

export type ShipmentTableSort = {
  field: ShipmentSortField
  direction: ShipmentSortDirection
}

export function filterAndSortShipmentRows<T extends ShipmentTableRow>(
  rows: T[],
  options: { filters: ShipmentTableFilters; sort: ShipmentTableSort },
): T[] {
  const { filters, sort } = options
  const filteredRows = rows.filter((row) => {
    if (filters.vesselCode && row.vessel_code !== filters.vesselCode) return false
    if (filters.productId && row.product_id !== filters.productId) return false
    if (filters.origin && String(row.origin ?? '') !== filters.origin) return false
    if (filters.destinationPort && row.destination_port !== filters.destinationPort) return false
    if (filters.warehouseId && row.target_warehouse_id !== filters.warehouseId) return false
    if (filters.status && row.status !== filters.status) return false
    return true
  })

  return [...filteredRows].sort((a, b) => compareShipmentRows(a, b, sort))
}

function compareShipmentRows<T extends ShipmentTableRow>(a: T, b: T, sort: ShipmentTableSort): number {
  const direction = sort.direction === 'asc' ? 1 : -1
  if (sort.field === 'eta_available') {
    return (
      compareDateValues(a.eta, b.eta, sort.direction) ||
      compareDateValues(a.expected_available_date, b.expected_available_date, sort.direction)
    )
  }
  if (sort.field === 'eta') return compareDateValues(a.eta, b.eta, sort.direction)
  if (sort.field === 'available') return compareDateValues(a.expected_available_date, b.expected_available_date, sort.direction)
  if (sort.field === 'updated') return compareDateValues(a.updated_at, b.updated_at, sort.direction)
  if (sort.field === 'etd') return compareDateValues(a.etd, b.etd, sort.direction)
  if (sort.field === 'quantity') return compareNumberValues(a.quantity_ton, b.quantity_ton, sort.direction)

  const first = valueForSort(a, sort.field)
  const second = valueForSort(b, sort.field)
  return first.localeCompare(second, 'zh-Hans-CN') * direction
}

function valueForSort(row: ShipmentTableRow, field: ShipmentSortField): string {
  if (field === 'vessel') return row.vessel_code
  if (field === 'product') return row.product_name
  if (field === 'origin') return String(row.origin ?? '')
  if (field === 'destination') return row.destination_port
  if (field === 'warehouse') return row.warehouse_name
  return row.status
}

function compareNumberValues(a: string | number | null | undefined, b: string | number | null | undefined, direction: ShipmentSortDirection): number {
  const first = Number(a ?? 0)
  const second = Number(b ?? 0)
  const compared = first === second ? 0 : first > second ? 1 : -1
  return direction === 'asc' ? compared : -compared
}

function compareDateValues(
  a: string | null | undefined,
  b: string | null | undefined,
  direction: ShipmentSortDirection,
): number {
  if (!a && !b) return 0
  if (!a) return 1
  if (!b) return -1
  const first = Date.parse(a)
  const second = Date.parse(b)
  const compared = first === second ? 0 : first > second ? 1 : -1
  return direction === 'asc' ? compared : -compared
}
