import { describe, expect, it } from 'vitest'
import { filterAndSortCustomerDcRouteRows, type CustomerDcRouteTableRow } from './customerDcRouteTable'

const rows: CustomerDcRouteTableRow[] = [
  {
    id: 'ZX-DC-JINJIANG',
    dc_name: '晋江',
    warehouse_id: 'WH-006',
    warehouse_name: '福建厦门仓',
    transport_days: 2,
    safety_stock_ratio: '0',
    demand_split_ratio: '20',
    status: 'active',
  },
  {
    id: 'ZX-DC-SHANGHAI',
    dc_name: '上海',
    warehouse_id: 'WH-001',
    warehouse_name: '上海仓',
    transport_days: 1,
    safety_stock_ratio: '5',
    demand_split_ratio: '50',
    status: 'active',
  },
  {
    id: 'ZX-DC-DRAFT',
    dc_name: '待配置',
    warehouse_id: null,
    warehouse_name: '',
    transport_days: null,
    safety_stock_ratio: '10',
    demand_split_ratio: '0',
    status: 'inactive',
  },
]

describe('filterAndSortCustomerDcRouteRows', () => {
  it('filters by keyword, warehouse, and status', () => {
    const visibleRows = filterAndSortCustomerDcRouteRows(rows, {
      filters: { query: '上海', warehouseId: 'WH-001', status: 'active' },
      sort: { field: 'dc', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.id)).toEqual(['ZX-DC-SHANGHAI'])
  })

  it('sorts configured rows by transport days and keeps missing mappings last', () => {
    const visibleRows = filterAndSortCustomerDcRouteRows(rows, {
      filters: { query: '', warehouseId: '', status: '' },
      sort: { field: 'transportDays', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.id)).toEqual(['ZX-DC-SHANGHAI', 'ZX-DC-JINJIANG', 'ZX-DC-DRAFT'])
  })

  it('sorts rows by demand split ratio', () => {
    const visibleRows = filterAndSortCustomerDcRouteRows(rows, {
      filters: { query: '', warehouseId: '', status: '' },
      sort: { field: 'demandSplit', direction: 'desc' },
    })

    expect(visibleRows.map((row) => row.id)).toEqual(['ZX-DC-SHANGHAI', 'ZX-DC-JINJIANG', 'ZX-DC-DRAFT'])
  })
})
