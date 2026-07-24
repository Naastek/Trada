import { describe, expect, it, vi } from 'vitest'

import type { Queryable } from '../../shared/types.js'
import {
  clearShipmentInventoryReminderNotification,
  deleteShipmentById,
  findActiveWarehousePortNameById,
  findShipmentById,
  clearShipmentInventoryEntry,
  insertShipment,
  listActiveShipments,
  listShipmentCodesByPrefix,
  markShipmentInventoryEntered,
  markShipmentInventoryReminderNotified,
  updateShipmentById,
} from './shipmentRepository.js'

describe('shipmentRepository', () => {
  it('lists non-cancelled shipment rows with the existing ordering', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 'SHIP-001' }] })

    const rows = await listActiveShipments({ query } as unknown as Queryable)

    expect(rows).toEqual([{ id: 'SHIP-001' }])
    expect(query).toHaveBeenCalledWith(expect.stringContaining("where s.status not in ('cancelled', 'deleted')"))
    expect(query).toHaveBeenCalledWith(expect.stringContaining('order by s.eta nulls last, s.expected_available_date nulls last'))
  })

  it('reads active warehouse port names without deciding fallback behavior', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [{ port_name: null }] })

    const portName = await findActiveWarehousePortNameById({ query } as unknown as Queryable, 'WH-001')

    expect(portName).toBe(null)
    expect(query).toHaveBeenCalledWith(
      "select port_name from warehouses where id = $1 and status = 'active'",
      ['WH-001'],
    )
  })

  it('lists shipment codes by prefix for service-side code generation', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ shipment_code: 'SUP-20260617-001' }] })

    const codes = await listShipmentCodesByPrefix({ query } as unknown as Queryable, 'SUP-20260617-')

    expect(codes).toEqual(['SUP-20260617-001'])
    expect(query).toHaveBeenCalledWith('select shipment_code from shipments where shipment_code like $1', [
      'SUP-20260617-%',
    ])
  })

  it('finds a shipment row by id', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 'SHIP-001' }] })

    await expect(findShipmentById({ query } as unknown as Queryable, 'SHIP-001')).resolves.toEqual({
      id: 'SHIP-001',
    })
    expect(query).toHaveBeenCalledWith('select * from shipments where id = $1', ['SHIP-001'])
  })

  it('inserts shipments with the existing column order', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const payload = shipmentPayload()

    await insertShipment({ query } as unknown as Queryable, payload)

    expect(query).toHaveBeenCalledWith(expect.stringContaining('insert into shipments'), [
      payload.id,
      payload.shipmentCode,
      payload.productId,
      payload.quantityTon,
      payload.origin,
      payload.destinationPort,
      payload.targetWarehouseId,
      payload.etd,
      payload.eta,
      payload.bookingNo,
      payload.vesselName,
      payload.arrivalDelayDays,
      payload.customsInspectionDays,
      payload.customsDays,
      payload.ciqDays,
      payload.portToWarehouseDays,
      payload.expectedArrivalDate,
      payload.expectedCustomsInspectionCompleteDate,
      payload.expectedCustomsCompleteDate,
      payload.expectedCiqCertificationDate,
      payload.expectedWarehouseDate,
      payload.expectedAvailableDate,
      payload.remark,
    ])
  })

  it('updates shipments with the existing persistence fields', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const payload = shipmentPayload()

    await updateShipmentById({ query } as unknown as Queryable, payload)

    expect(query).toHaveBeenCalledWith(expect.stringContaining('update shipments'), [
      payload.id,
      payload.shipmentCode,
      payload.productId,
      payload.quantityTon,
      payload.origin,
      payload.destinationPort,
      payload.targetWarehouseId,
      payload.etd,
      payload.eta,
      payload.bookingNo,
      payload.vesselName,
      payload.arrivalDelayDays,
      payload.customsInspectionDays,
      payload.customsDays,
      payload.ciqDays,
      payload.portToWarehouseDays,
      payload.expectedArrivalDate,
      payload.expectedCustomsInspectionCompleteDate,
      payload.expectedCustomsCompleteDate,
      payload.expectedCiqCertificationDate,
      payload.expectedWarehouseDate,
      payload.expectedAvailableDate,
      payload.remark,
    ])
  })

  it('marks inventory reminder notifications and returns the updated row', async () => {
    const updatedRow = { id: 'SHIP-001', inventory_reminder_notified_by: 'user-1' }
    const query = vi.fn().mockResolvedValue({ rows: [updatedRow] })

    await expect(
      markShipmentInventoryReminderNotified({ query } as unknown as Queryable, 'SHIP-001', 'user-1'),
    ).resolves.toEqual(updatedRow)
    expect(query).toHaveBeenCalledWith(expect.stringContaining('set inventory_reminder_notified_at = now()'), [
      'SHIP-001',
      'user-1',
    ])
  })

  it('marks shipment inventory entry separately from reminder notifications', async () => {
    const updatedRow = { id: 'SHIP-001', inventory_entered_by: 'user-1', inventory_entry_snapshot_id: 'IS-001' }
    const query = vi.fn().mockResolvedValue({ rows: [updatedRow] })

    await expect(
      markShipmentInventoryEntered({ query } as unknown as Queryable, 'SHIP-001', 'user-1', 'IS-001'),
    ).resolves.toEqual(updatedRow)
    expect(query).toHaveBeenCalledWith(expect.stringContaining('set inventory_entered_at = now()'), [
      'SHIP-001',
      'user-1',
      'IS-001',
    ])
    expect(query.mock.calls[0]?.[0]).not.toContain('inventory_reminder_notified_at')
  })

  it('clears shipment inventory entry state for undo', async () => {
    const updatedRow = { id: 'SHIP-001', inventory_entered_by: null, inventory_entry_snapshot_id: null }
    const query = vi.fn().mockResolvedValue({ rows: [updatedRow] })

    await expect(clearShipmentInventoryEntry({ query } as unknown as Queryable, 'SHIP-001')).resolves.toEqual(updatedRow)
    expect(query).toHaveBeenCalledWith(expect.stringContaining('inventory_entry_snapshot_id = null'), ['SHIP-001'])
  })

  it('clears shipment inventory reminder notification state for history removal', async () => {
    const updatedRow = { id: 'SHIP-001', inventory_reminder_notified_by: null }
    const query = vi.fn().mockResolvedValue({ rows: [updatedRow] })

    await expect(
      clearShipmentInventoryReminderNotification({ query } as unknown as Queryable, 'SHIP-001'),
    ).resolves.toEqual(updatedRow)
    expect(query).toHaveBeenCalledWith(expect.stringContaining('inventory_reminder_notified_at = null'), ['SHIP-001'])
  })

  it('deletes shipments by id', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })

    await deleteShipmentById({ query } as unknown as Queryable, 'SHIP-001')

    expect(query).toHaveBeenCalledWith('delete from shipments where id = $1', ['SHIP-001'])
  })
})

function shipmentPayload() {
  return {
    id: 'SHIP-001',
    shipmentCode: 'SUP-20260617-001',
    productId: 'SKU-001',
    quantityTon: '10',
    origin: '印尼',
    destinationPort: '上海港',
    targetWarehouseId: 'WH-001',
    etd: '2026-06-10',
    eta: '2026-06-20',
    bookingNo: 'BC-1',
    vesselName: 'Vessel 1',
    arrivalDelayDays: 0,
    customsDays: 7,
    customsInspectionDays: 0,
    ciqDays: 0,
    portToWarehouseDays: 3,
    expectedArrivalDate: '2026-06-20',
    expectedCustomsCompleteDate: '2026-06-29',
    expectedCustomsInspectionCompleteDate: '2026-06-29',
    expectedCiqCertificationDate: '2026-06-29',
    expectedWarehouseDate: '2026-07-02',
    expectedAvailableDate: '2026-07-02',
    remark: null,
  }
}
