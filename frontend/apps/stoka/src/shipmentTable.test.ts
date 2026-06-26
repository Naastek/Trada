import { describe, expect, it } from 'vitest'
import { filterAndSortShipmentRows, type ShipmentSortField, type ShipmentTableRow } from './shipmentTable'

const rows: ShipmentTableRow[] = [
  {
    shipment_code: 'SUP-B',
    product_id: 'SKU-2',
    quantity_ton: '80',
    target_warehouse_id: 'WH-2',
    destination_port: '上海',
    warehouse_name: '上海仓',
    product_name: 'B 产品',
    eta: '2026-05-10',
    expected_available_date: '2026-05-20',
    expected_warehouse_date: '2026-05-20',
    arrival_delay_days: 2,
    expected_arrival_date: '2026-05-12',
    expected_customs_inspection_complete_date: '2026-05-13',
    expected_customs_complete_date: '2026-05-16',
    expected_ciq_certification_date: '2026-05-18',
    updated_at: '2026-04-20T08:00:00.000Z',
  },
  {
    shipment_code: 'SUP-A',
    product_id: 'SKU-1',
    quantity_ton: '100',
    target_warehouse_id: 'WH-1',
    destination_port: '福建厦门',
    warehouse_name: '福建厦门仓',
    product_name: 'A 产品',
    eta: '2026-05-09',
    expected_available_date: '2026-05-21',
    expected_warehouse_date: null,
    arrival_delay_days: 0,
    expected_arrival_date: '2026-05-09',
    expected_customs_inspection_complete_date: '2026-05-10',
    expected_customs_complete_date: '2026-05-17',
    expected_ciq_certification_date: '2026-05-19',
    updated_at: '2026-04-21T08:00:00.000Z',
  },
  {
    shipment_code: 'SUP-C',
    product_id: 'SKU-2',
    quantity_ton: '60',
    target_warehouse_id: 'WH-1',
    destination_port: '福建厦门',
    warehouse_name: '福建厦门仓',
    product_name: 'B 产品',
    eta: '2026-05-09',
    expected_available_date: '2026-05-18',
    expected_warehouse_date: '2026-05-25',
    arrival_delay_days: 5,
    expected_arrival_date: '2026-05-14',
    expected_customs_inspection_complete_date: '2026-05-15',
    expected_customs_complete_date: '2026-05-15',
    expected_ciq_certification_date: '2026-05-17',
    updated_at: '2026-04-22T08:00:00.000Z',
  },
]

describe('filterAndSortShipmentRows', () => {
  it('filters shipment rows by product, destination port, and warehouse', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { supplyCode: '', productId: 'SKU-2', destinationPort: '福建厦门', warehouseId: 'WH-1', inboundAvailableDate: '' },
      sort: { field: 'eta', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.product_id)).toEqual(['SKU-2'])
  })

  it('filters shipment rows by supply code and destination port', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { supplyCode: 'SUP-A', productId: '', destinationPort: '福建厦门', warehouseId: '', inboundAvailableDate: '' },
      sort: { field: 'eta', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.shipment_code)).toEqual(['SUP-A'])
  })

  it('sorts shipment rows by quantity', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { supplyCode: '', productId: '', destinationPort: '', warehouseId: '', inboundAvailableDate: '' },
      sort: { field: 'quantity', direction: 'desc' },
    })

    expect(visibleRows.map((row) => row.quantity_ton)).toEqual(['100', '80', '60'])
  })

  it('sorts by expected arrival independently from inbound available date', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { supplyCode: '', productId: '', destinationPort: '', warehouseId: '', inboundAvailableDate: '' },
      sort: { field: 'eta', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.shipment_code)).toEqual(['SUP-A', 'SUP-C', 'SUP-B'])
  })

  it('sorts inbound available date independently from expected arrival', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { supplyCode: '', productId: '', destinationPort: '', warehouseId: '', inboundAvailableDate: '' },
      sort: { field: 'available', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.shipment_code)).toEqual(['SUP-B', 'SUP-A', 'SUP-C'])
  })

  it('filters shipment rows by inbound available date', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: {
        supplyCode: '',
        productId: '',
        destinationPort: '',
        warehouseId: '',
        inboundAvailableDate: '2026-05-25',
      },
      sort: { field: 'eta', direction: 'asc' },
    })

    expect(visibleRows.map((row) => row.product_id)).toEqual(['SKU-2'])
  })

  it('sorts ship schedule rows by every derived timeline column', () => {
    const sortBy = (field: ShipmentSortField) => filterAndSortShipmentRows(rows, {
      filters: { supplyCode: '', productId: '', destinationPort: '', warehouseId: '', inboundAvailableDate: '' },
      sort: { field, direction: 'asc' },
    }).map((row) => row.shipment_code)

    expect(sortBy('arrivalDelay')).toEqual(['SUP-A', 'SUP-B', 'SUP-C'])
    expect(sortBy('arrival')).toEqual(['SUP-A', 'SUP-B', 'SUP-C'])
    expect(sortBy('customs')).toEqual(['SUP-C', 'SUP-B', 'SUP-A'])
    expect(sortBy('inspection')).toEqual(['SUP-A', 'SUP-B', 'SUP-C'])
    expect(sortBy('ciq')).toEqual(['SUP-C', 'SUP-B', 'SUP-A'])
  })

  it('applies later sort options when earlier shipment values are equal', () => {
    const visibleRows = filterAndSortShipmentRows(rows, {
      filters: { supplyCode: '', productId: '', destinationPort: '', warehouseId: '', inboundAvailableDate: '' },
      sort: [
        { field: 'destination', direction: 'asc' },
        { field: 'quantity', direction: 'asc' },
      ],
    })

    expect(visibleRows.map((row) => row.shipment_code)).toEqual(['SUP-C', 'SUP-A', 'SUP-B'])
  })
})
