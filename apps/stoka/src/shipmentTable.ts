import { dateOnly } from './utils/format'

export type ShipmentSortField =
  | 'supply'
  | 'product'
  | 'quantity'
  | 'destination'
  | 'warehouse'
  | 'eta_available'
  | 'eta'
  | 'arrivalDelay'
  | 'arrival'
  | 'customs'
  | 'inspection'
  | 'ciq'
  | 'available'
  | 'updated'
export type ShipmentSortDirection = 'asc' | 'desc'

export type ShipmentTableRow = {
  shipment_code: string
  product_id: string
  quantity_ton: string
  target_warehouse_id: string
  destination_port: string
  warehouse_name: string
  product_name: string
  eta: string | null
  arrival_delay_days: number
  expected_arrival_date: string | null
  expected_customs_complete_date: string | null
  expected_customs_inspection_complete_date: string | null
  expected_ciq_certification_date: string | null
  expected_available_date: string
  expected_warehouse_date: string | null
  updated_at: string
}

export type ShipmentTableFilters = {
  supplyCode: string
  productId: string
  destinationPort: string
  warehouseId: string
  inboundAvailableDate: string
}

export type ShipmentTableSort = {
  field: ShipmentSortField
  direction: ShipmentSortDirection
}

export type ShipmentTableSortStack = ShipmentTableSort[]

export function filterAndSortShipmentRows<T extends ShipmentTableRow>(
  rows: T[],
  options: { filters: ShipmentTableFilters; sort: ShipmentTableSort | ShipmentTableSortStack },
): T[] {
  const { filters, sort } = options
  const sortStack = Array.isArray(sort) ? sort : [sort]
  const filteredRows = rows.filter((row) => {
    if (filters.supplyCode && row.shipment_code !== filters.supplyCode) return false
    if (filters.productId && row.product_id !== filters.productId) return false
    if (filters.destinationPort && row.destination_port !== filters.destinationPort) return false
    if (filters.warehouseId && row.target_warehouse_id !== filters.warehouseId) return false
    if (filters.inboundAvailableDate && dateOnly(row.expected_warehouse_date ?? row.expected_available_date) !== filters.inboundAvailableDate) return false
    return true
  })

  return [...filteredRows].sort((a, b) => compareShipmentRows(a, b, sortStack))
}

function compareShipmentRows<T extends ShipmentTableRow>(a: T, b: T, sortStack: ShipmentTableSortStack): number {
  for (const sort of sortStack) {
    const compared = compareShipmentRowsBySort(a, b, sort)
    if (compared !== 0) return compared
  }
  return 0
}

function compareShipmentRowsBySort<T extends ShipmentTableRow>(a: T, b: T, sort: ShipmentTableSort): number {
  const direction = sort.direction === 'asc' ? 1 : -1
  if (sort.field === 'eta_available') {
    return (
      compareDateValues(a.eta, b.eta, sort.direction) ||
      compareDateValues(a.expected_available_date, b.expected_available_date, sort.direction)
    )
  }
  if (sort.field === 'eta') return compareDateValues(a.eta, b.eta, sort.direction)
  if (sort.field === 'arrivalDelay') return compareNumberValues(a.arrival_delay_days, b.arrival_delay_days, sort.direction)
  if (sort.field === 'arrival') {
    return compareDateValues(a.expected_arrival_date ?? a.eta, b.expected_arrival_date ?? b.eta, sort.direction)
  }
  if (sort.field === 'customs') {
    return compareDateValues(
      a.expected_customs_complete_date ?? a.expected_available_date,
      b.expected_customs_complete_date ?? b.expected_available_date,
      sort.direction,
    )
  }
  if (sort.field === 'inspection') {
    return compareDateValues(
      a.expected_customs_inspection_complete_date ?? a.expected_customs_complete_date ?? a.expected_available_date,
      b.expected_customs_inspection_complete_date ?? b.expected_customs_complete_date ?? b.expected_available_date,
      sort.direction,
    )
  }
  if (sort.field === 'ciq') {
    return compareDateValues(
      a.expected_ciq_certification_date ?? a.expected_available_date,
      b.expected_ciq_certification_date ?? b.expected_available_date,
      sort.direction,
    )
  }
  if (sort.field === 'available') {
    return compareDateValues(
      dateOnly(a.expected_warehouse_date ?? a.expected_available_date),
      dateOnly(b.expected_warehouse_date ?? b.expected_available_date),
      sort.direction,
    )
  }
  if (sort.field === 'updated') return compareDateValues(a.updated_at, b.updated_at, sort.direction)
  if (sort.field === 'quantity') return compareNumberValues(a.quantity_ton, b.quantity_ton, sort.direction)

  const first = valueForSort(a, sort.field)
  const second = valueForSort(b, sort.field)
  return first.localeCompare(second, 'zh-Hans-CN') * direction
}

function valueForSort(row: ShipmentTableRow, field: ShipmentSortField): string {
  if (field === 'supply') return row.shipment_code
  if (field === 'product') return row.product_name
  if (field === 'destination') return row.destination_port
  if (field === 'warehouse') return row.warehouse_name
  return row.shipment_code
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
