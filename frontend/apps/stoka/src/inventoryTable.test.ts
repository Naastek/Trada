import { describe, expect, it } from 'vitest'
import { filterAndSortInventoryRows, emptyInventoryFilters, type InventoryTableRow } from './inventoryTable'

const rows: InventoryTableRow[] = [
  {
    warehouse_id: 'WH-2',
    product_id: 'SKU-2',
    status: 'low_stock',
    update_time: '2026-04-29T08:00:00.000Z',
    warehouse_name: '上海仓',
    product_name: 'B 产品',
    on_hand_qty_ton: '50',
    allocated_qty_ton: '12',
    available_qty_ton: '38',
    balance_date: '2026-04-28',
  },
  {
    warehouse_id: 'WH-1',
    product_id: 'SKU-1',
    status: 'normal',
    update_time: '2026-04-30T08:00:00.000Z',
    warehouse_name: '宁波仓',
    product_name: 'A 产品',
    on_hand_qty_ton: '100',
    allocated_qty_ton: '20',
    available_qty_ton: '80',
    balance_date: '2026-04-30',
  },
  {
    warehouse_id: 'WH-1',
    product_id: 'SKU-2',
    status: 'normal',
    update_time: '',
    warehouse_name: '宁波仓',
    product_name: 'B 产品',
    on_hand_qty_ton: '0',
    allocated_qty_ton: '0',
    available_qty_ton: '0',
    balance_date: null,
  },
]

describe('filterAndSortInventoryRows', () => {
  it('filters inventory rows by warehouse, product, and status', () => {
    const visibleRows = filterAndSortInventoryRows(rows, {
      filters: {
        ...emptyInventoryFilters,
        warehouseIds: ['WH-1'],
        productIds: ['SKU-2'],
        statuses: ['normal'],
      },
      sort: { field: 'warehouse', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.product_id)).toEqual(['SKU-2'])
  })

  it('filters quantity ranges, empty dates, and contains search together', () => {
    const visibleRows = filterAndSortInventoryRows(rows, {
      filters: {
        ...emptyInventoryFilters,
        query: '宁波',
        onHand: { op: 'lte', value: '10' },
        balanceDate: { empty: true },
        updated: { empty: true },
      },
      sort: { field: 'product', direction: 'asc' },
    })

    expect(visibleRows.map((row) => `${row.warehouse_name}:${row.product_name}`)).toEqual(['宁波仓:B 产品'])
  })

  it('sorts inventory rows by update time with blank values last', () => {
    const visibleRows = filterAndSortInventoryRows(rows, {
      filters: emptyInventoryFilters,
      sort: { field: 'updated', direction: 'desc' },
    })

    expect(visibleRows.map((row) => row.update_time)).toEqual([
      '2026-04-30T08:00:00.000Z',
      '2026-04-29T08:00:00.000Z',
      '',
    ])
  })

  it('sorts inventory rows by every quantity column', () => {
    const byOnHand = filterAndSortInventoryRows(rows, {
      filters: emptyInventoryFilters,
      sort: { field: 'onHand', direction: 'desc' },
    })
    const byAllocated = filterAndSortInventoryRows(rows, {
      filters: emptyInventoryFilters,
      sort: { field: 'allocated', direction: 'asc' },
    })
    const byAvailable = filterAndSortInventoryRows(rows, {
      filters: emptyInventoryFilters,
      sort: { field: 'available', direction: 'desc' },
    })

    expect(byOnHand.map((row) => row.on_hand_qty_ton)).toEqual(['100', '50', '0'])
    expect(byAllocated.map((row) => row.allocated_qty_ton)).toEqual(['0', '12', '20'])
    expect(byAvailable.map((row) => row.available_qty_ton)).toEqual(['80', '38', '0'])
  })

  it('applies later sort options when earlier values are equal', () => {
    const visibleRows = filterAndSortInventoryRows(rows, {
      filters: emptyInventoryFilters,
      sort: [
        { field: 'warehouse', direction: 'asc' },
        { field: 'product', direction: 'desc' },
      ],
    })

    expect(visibleRows.map((row) => `${row.warehouse_name}:${row.product_name}`)).toEqual([
      '宁波仓:B 产品',
      '宁波仓:A 产品',
      '上海仓:B 产品',
    ])
  })
})
