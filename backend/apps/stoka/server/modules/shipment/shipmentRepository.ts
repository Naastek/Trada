import type { Queryable } from '../../shared/types.js'

export type ShipmentListRow = Record<string, unknown>
export type ShipmentPersistenceRow = Record<string, unknown>

export type ShipmentPersistenceInput = {
  id: string
  shipmentCode: string
  productId: string
  quantityTon: string
  origin: string | null
  destinationPort: string
  targetWarehouseId: string
  etd: string | null
  eta: string | null
  bookingNo: string | null
  vesselName: string | null
  arrivalDelayDays: number
  customsInspectionDays: number
  customsDays: number
  ciqDays: number
  portToWarehouseDays: number
  expectedArrivalDate: string
  expectedCustomsInspectionCompleteDate: string
  expectedCustomsCompleteDate: string
  expectedCiqCertificationDate: string
  expectedWarehouseDate: string
  expectedAvailableDate: string
  remark: string | null
}

export async function listActiveShipments(pool: Queryable): Promise<ShipmentListRow[]> {
  const result = await pool.query<ShipmentListRow>(
    `select s.*, p.product_name, w.warehouse_name
     from shipments s
     left join products p on p.id = s.product_id
     left join warehouses w on w.id = s.target_warehouse_id
     where s.status not in ('cancelled', 'deleted')
     order by s.eta nulls last, s.expected_available_date nulls last`,
  )

  return result.rows
}

export async function findActiveWarehousePortNameById(
  pool: Queryable,
  warehouseId: string,
): Promise<string | null | undefined> {
  const result = await pool.query<{ port_name: string | null }>(
    "select port_name from warehouses where id = $1 and status = 'active'",
    [warehouseId],
  )

  return result.rowCount === 0 ? undefined : result.rows[0]?.port_name ?? null
}

export async function listShipmentCodesByPrefix(pool: Queryable, prefix: string): Promise<string[]> {
  const result = await pool.query<{ shipment_code: string }>(
    'select shipment_code from shipments where shipment_code like $1',
    [`${prefix}%`],
  )

  return result.rows.map((row) => row.shipment_code)
}

export async function findShipmentById(pool: Queryable, id: string): Promise<ShipmentPersistenceRow | null> {
  const result = await pool.query<ShipmentPersistenceRow>('select * from shipments where id = $1', [id])
  return result.rows[0] ?? null
}

export async function insertShipment(pool: Queryable, input: ShipmentPersistenceInput): Promise<void> {
  await pool.query(
    `insert into shipments
      (id, shipment_code, product_id, quantity_ton, origin, destination_port, target_warehouse_id,
       etd, eta, booking_no, vessel_name, arrival_delay_days, customs_inspection_days, customs_days, ciq_days, port_to_warehouse_days,
       expected_arrival_date, expected_customs_inspection_complete_date, expected_customs_complete_date,
       expected_ciq_certification_date, expected_warehouse_date, expected_available_date, remark)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
             $16, $17, $18, $19, $20, $21, $22, $23)`,
    shipmentPersistenceValues(input),
  )
}

export async function updateShipmentById(pool: Queryable, input: ShipmentPersistenceInput): Promise<void> {
  await pool.query(
    `update shipments
     set shipment_code = $2,
         product_id = $3,
         quantity_ton = $4,
         origin = $5,
         destination_port = $6,
         target_warehouse_id = $7,
         planned_production_date = null,
         production_finish_date = null,
         etd = $8,
         atd = null,
         eta = $9,
         booking_no = $10,
         vessel_name = $11,
         ata = null,
         arrival_delay_days = $12,
         customs_inspection_days = $13,
         customs_days = $14,
         ciq_days = $15,
         port_to_warehouse_days = $16,
         expected_arrival_date = $17,
         expected_customs_inspection_complete_date = $18,
         expected_customs_complete_date = $19,
         expected_ciq_certification_date = $20,
         expected_warehouse_date = $21,
         expected_available_date = $22,
         remark = $23,
         updated_at = now()
     where id = $1`,
    shipmentPersistenceValues(input),
  )
}

export async function markShipmentInventoryReminderNotified(
  pool: Queryable,
  id: string,
  userId: string | undefined,
): Promise<ShipmentPersistenceRow | undefined> {
  const updated = await pool.query<ShipmentPersistenceRow>(
    `update shipments
     set inventory_reminder_notified_at = now(),
         inventory_reminder_notified_by = $2,
         updated_at = now()
     where id = $1
     returning *`,
    [id, userId ?? null],
  )

  return updated.rows[0]
}

export async function markShipmentInventoryEntered(
  pool: Queryable,
  id: string,
  userId: string | undefined,
  snapshotId: string,
): Promise<ShipmentPersistenceRow | undefined> {
  const updated = await pool.query<ShipmentPersistenceRow>(
    `update shipments
     set inventory_entered_at = now(),
         inventory_entered_by = $2,
         inventory_entry_snapshot_id = $3,
         updated_at = now()
     where id = $1
     returning *`,
    [id, userId ?? null, snapshotId],
  )

  return updated.rows[0]
}

export async function clearShipmentInventoryReminderNotification(
  pool: Queryable,
  id: string,
): Promise<ShipmentPersistenceRow | undefined> {
  const updated = await pool.query<ShipmentPersistenceRow>(
    `update shipments
     set inventory_reminder_notified_at = null,
         inventory_reminder_notified_by = null,
         updated_at = now()
     where id = $1
     returning *`,
    [id],
  )

  return updated.rows[0]
}

export async function clearShipmentInventoryEntry(
  pool: Queryable,
  id: string,
): Promise<ShipmentPersistenceRow | undefined> {
  const updated = await pool.query<ShipmentPersistenceRow>(
    `update shipments
     set inventory_entered_at = null,
         inventory_entered_by = null,
         inventory_entry_snapshot_id = null,
         updated_at = now()
     where id = $1
     returning *`,
    [id],
  )

  return updated.rows[0]
}

export async function deleteShipmentById(pool: Queryable, id: string): Promise<void> {
  await pool.query('delete from shipments where id = $1', [id])
}

function shipmentPersistenceValues(input: ShipmentPersistenceInput) {
  return [
    input.id,
    input.shipmentCode,
    input.productId,
    input.quantityTon,
    input.origin,
    input.destinationPort,
    input.targetWarehouseId,
    input.etd,
    input.eta,
    input.bookingNo,
    input.vesselName,
    input.arrivalDelayDays,
    input.customsInspectionDays,
    input.customsDays,
    input.ciqDays,
    input.portToWarehouseDays,
    input.expectedArrivalDate,
    input.expectedCustomsInspectionCompleteDate,
    input.expectedCustomsCompleteDate,
    input.expectedCiqCertificationDate,
    input.expectedWarehouseDate,
    input.expectedAvailableDate,
    input.remark,
  ]
}
