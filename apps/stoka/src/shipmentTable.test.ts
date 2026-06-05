import { describe, expect, it } from 'vitest'
import { filterAndSortShipmentRows, type ShipmentTableRow } from './shipmentTable'

const rows: ShipmentTableRow[] = [
  {
    vessel_code: 'VESSEL-B',
    product_id: 'SKU-2',
    quantity_ton: '80',
    target_warehouse_id: 'WH-2',
    destination_port: '上海',
    warehouse_name: '上海仓',
    product_name: 'B 产品',
    eta: '2026-05-10',
    expected_available_date: '2026-05-20',
    expected_warehouse_date: '2026-05-20',
    updated_at: '2026-04-20T08:00:00.000Z',
  },
  {
    vessel_code: 'VESSEL-A',
    product_id: 'SKU-1',
    quantity_ton: '100',
    target_warehouse_id: 'WH-1',
    destination_port: '福建厦门',
    warehouse_name: '福建厦门仓',
    product_name: 'A 产品',
    eta: '2026-05-09',
    expected_available_date: '2026-05-21',
    expected_warehouse_date: null,
    updated_at: '2026-04-21T08:00:00.000Z',
  },
  {
    vessel_code: 'VESSEL-C',
    product_id: 'SKU-2',
    quantity_ton: '60',
    target_warehouse_id: 'WH-1',
    destination_port: '福建厦门',
    warehouse_name: '福建厦门仓',
    product_name: 'B 产品',
    eta: '2026-05-09',
    expected_available_date: '2026-05-18',
    expected_warehouse_date: '2026-05-25',
    updated_at: '2026-04-22T08:00:00.000Z',
  },
]

describe('filterAndSortShipmentRows', () => {
  it('filters shipment rows by product, destination port, and warehouse', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { vesselCode: '', productId: 'SKU-2', destinationPort: '福建厦门', warehouseId: 'WH-1', inboundAvailableDate: '' },
      sort: { field: 'eta_available', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.product_id)).toEqual(['SKU-2'])
  })

  it('filters shipment rows by vessel and destination port', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { vesselCode: 'VESSEL-A', productId: '', destinationPort: '福建厦门', warehouseId: '', inboundAvailableDate: '' },
      sort: { field: 'eta_available', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.vessel_code)).toEqual(['VESSEL-A'])
  })

  it('sorts shipment rows by quantity', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { vesselCode: '', productId: '', destinationPort: '', warehouseId: '', inboundAvailableDate: '' },
      sort: { field: 'quantity', direction: 'desc' },
    })

    expect(visibleRows.map((row) => row.quantity_ton)).toEqual(['100', '80', '60'])
  })

  it('sorts by expected arrival first and fastest available date second by default', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { vesselCode: '', productId: '', destinationPort: '', warehouseId: '', inboundAvailableDate: '' },
      sort: { field: 'eta_available', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.expected_available_date)).toEqual([
      '2026-05-18',
      '2026-05-21',
      '2026-05-20',
    ])
  })

  it('filters shipment rows by inbound available date', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: {
        vesselCode: '',
        productId: '',
        destinationPort: '',
        warehouseId: '',
        inboundAvailableDate: '2026-05-25',
      },
      sort: { field: 'eta_available', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.product_id)).toEqual(['SKU-2'])
  })
})
