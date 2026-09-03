import { describe, expect, it } from 'vitest'
import {
  defaultTransitSorts,
  emptyTransitFilters,
  filterAndSortTransitRows,
  transitWeekKey,
  type TransitTableRow,
} from './transitTable'

const rows: TransitTableRow[] = [
  {
    product_id: 'SKU-2',
    target_warehouse_id: 'WH-2',
    product_name: 'B 产品',
    warehouse_name: '上海仓',
    schedule_year: 2026,
    schedule_week: 36,
    available_date: '2026-09-06',
    quantity_ton: '80',
    snapshot_date: '2026-09-01',
  },
  {
    product_id: 'SKU-1',
    target_warehouse_id: 'WH-1',
    product_name: 'A 产品',
    warehouse_name: '宁波仓',
    schedule_year: 2026,
    schedule_week: 35,
    available_date: '2026-08-30',
    quantity_ton: '100',
    snapshot_date: '2026-09-01',
  },
  {
    product_id: 'SKU-2',
    target_warehouse_id: 'WH-1',
    product_name: 'B 产品',
    warehouse_name: '宁波仓',
    schedule_year: 2026,
    schedule_week: 37,
    available_date: '2026-09-13',
    quantity_ton: '',
    snapshot_date: '',
  },
]

describe('filterAndSortTransitRows', () => {
  it('filters by product, warehouse, week, quantity, dates, and contains search', () => {
    const visibleRows = filterAndSortTransitRows(rows, {
      filters: {
        ...emptyTransitFilters,
        query: '宁波',
        productIds: ['SKU-2'],
        warehouseIds: ['WH-1'],
        weekKeys: [transitWeekKey(rows[2])],
        quantity: { op: 'empty' },
        snapshotDate: { empty: true },
      },
      sort: defaultTransitSorts,
    })

    expect(visibleRows.map((row) => `${row.product_id}:${row.target_warehouse_id}`)).toEqual(['SKU-2:WH-1'])
  })

  it('filters quantity by range and keeps later sort keys as tie-breakers', () => {
    const visibleRows = filterAndSortTransitRows(rows, {
      filters: {
        ...emptyTransitFilters,
        quantity: { op: 'between', min: '70', max: '120' },
      },
      sort: [
        { field: 'quantity', direction: 'desc' },
        { field: 'product', direction: 'asc' },
      ],
    })

    expect(visibleRows.map((row) => row.quantity_ton)).toEqual(['100', '80'])
  })

  it('sorts by week number then product name', () => {
    const visibleRows = filterAndSortTransitRows(rows, {
      filters: emptyTransitFilters,
      sort: [
        { field: 'week', direction: 'asc' },
        { field: 'product', direction: 'desc' },
      ],
    })

    expect(visibleRows.map((row) => transitWeekKey(row))).toEqual(['2026-W35', '2026-W36', '2026-W37'])
  })
})
