import { describe, expect, it } from 'vitest'
import { filterAndSortInventoryRows, type InventoryTableRow } from './inventoryTable'

const rows: InventoryTableRow[] = [
  {
    warehouse_id: 'WH-2',
    product_id: 'SKU-2',
    status: 'low_stock',
    update_time: '2026-04-29T08:00:00.000Z',
    warehouse_name: '上海仓',
    product_name: 'B 产品',
  },
  {
    warehouse_id: 'WH-1',
    product_id: 'SKU-1',
    status: 'normal',
    update_time: '2026-04-30T08:00:00.000Z',
    warehouse_name: '宁波仓',
    product_name: 'A 产品',
  },
  {
    warehouse_id: 'WH-1',
    product_id: 'SKU-2',
    status: 'normal',
    update_time: '',
    warehouse_name: '宁波仓',
    product_name: 'B 产品',
  },
]

describe('filterAndSortInventoryRows', () => {
  it('filters inventory rows by warehouse, product, and status', () => {
    const visibleRows = filterAndSortInventoryRows(rows, {
      filters: { warehouseId: 'WH-1', productId: 'SKU-2', status: 'normal' },
      sort: { field: 'warehouse', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.product_id)).toEqual(['SKU-2'])
  })

  it('sorts inventory rows by update time with blank values last', () => {
    const visibleRows = filterAndSortInventoryRows(rows, {
      filters: { warehouseId: '', productId: '', status: '' },
      sort: { field: 'updated', direction: 'desc' },
    })

    expect(visibleRows.map((row) => row.update_time)).toEqual([
      '2026-04-30T08:00:00.000Z',
      '2026-04-29T08:00:00.000Z',
      '',
    ])
  })
})
