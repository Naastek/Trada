export type InventorySortField = 'warehouse' | 'product' | 'onHand' | 'allocated' | 'available' | 'updated' | 'status'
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
}

export type InventoryTableFilters = {
  warehouseId: string
  productId: string
  status: string
}

export type InventoryTableSort = {
  field: InventorySortField
  direction: InventorySortDirection
}

export type InventoryTableSortStack = InventoryTableSort[]

export function filterAndSortInventoryRows<T extends InventoryTableRow>(
  rows: T[],
  options: { filters: InventoryTableFilters; sort: InventoryTableSort | InventoryTableSortStack },
): T[] {
  const { filters, sort } = options
  const sortStack = Array.isArray(sort) ? sort : [sort]
  const filteredRows = rows.filter((row) => {
    if (filters.warehouseId && row.warehouse_id !== filters.warehouseId) return false
    if (filters.productId && row.product_id !== filters.productId) return false
    if (filters.status && row.status !== filters.status) return false
    return true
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
  if (sort.field === 'updated') {
    return compareUpdateTime(a.update_time, b.update_time, sort.direction)
  }
  if (sort.field === 'onHand') return compareNumberValues(a.on_hand_qty_ton, b.on_hand_qty_ton, sort.direction)
  if (sort.field === 'allocated') return compareNumberValues(a.allocated_qty_ton, b.allocated_qty_ton, sort.direction)
  if (sort.field === 'available') return compareNumberValues(a.available_qty_ton, b.available_qty_ton, sort.direction)
  const first = valueForSort(a, sort.field)
  const second = valueForSort(b, sort.field)
  return first.localeCompare(second, 'zh-Hans-CN') * direction
}

function valueForSort(row: InventoryTableRow, field: InventorySortField): string {
  if (field === 'warehouse') return row.warehouse_name
  if (field === 'product') return row.product_name
  return row.status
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
