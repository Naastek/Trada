import { addDays } from '../../shared/dates'
import { badRequest, notFound } from '../../shared/errors'
import { createId } from '../../shared/ids'
import type { Queryable } from '../../shared/types'
import { logOperation } from '../operationLog/operationLogService'
import { assertProductActive } from '../masterData/masterDataService'
import { getParameterNumber } from '../parameters/parameterService'

async function getActiveWarehousePortName(pool: Queryable, warehouseId: string): Promise<string> {
  const result = await pool.query<{ port_name: string }>(
    "select port_name from warehouses where id = $1 and status = 'active'",
    [warehouseId],
  )
  if (result.rowCount === 0) {
    badRequest('仓库已停用')
  }
  return String(result.rows[0]?.port_name ?? '未设置')
}

export async function calculateExpectedAvailableDate(pool: Queryable, input: Record<string, unknown>) {
  const customsDays = Number(input.customsDays ?? (await getParameterNumber(pool, 'customs_days', 7)))
  const inspectionDelayDays = Number(input.inspectionDelayDays ?? (await getParameterNumber(pool, 'inspection_delay_days', 0)))
  const portToWarehouseDays = Number(input.portToWarehouseDays ?? (await getParameterNumber(pool, 'port_to_warehouse_days', 3)))
  if (input.eta) {
    return addDays(String(input.eta), customsDays + inspectionDelayDays + portToWarehouseDays)
  }
  const plannedProductionDate = String(input.plannedProductionDate)
  const productionDays = await getParameterNumber(pool, 'production_days', 15)
  const oceanDays = await getParameterNumber(pool, 'ocean_days', 30)
  return addDays(plannedProductionDate, productionDays + oceanDays + customsDays + inspectionDelayDays + portToWarehouseDays)
}

export async function createShipment(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  const id = String(input.id || createId('SHIP'))
  const shipmentCode = String(input.shipmentCode || id)
  const productId = String(input.productId)
  const targetWarehouseId = String(input.targetWarehouseId)
  await assertProductActive(pool, productId)
  const destinationPort = await getActiveWarehousePortName(pool, targetWarehouseId)
  const expectedAvailableDate = await calculateExpectedAvailableDate(pool, input)
  const origin = String(input.origin ?? '').trim() || '印尼'
  const payload = {
    id,
    shipmentCode,
    vesselCode: String(input.vesselCode || shipmentCode),
    productId,
    quantityTon: String(input.quantityTon),
    origin,
    destinationPort,
    targetWarehouseId,
    plannedProductionDate: input.plannedProductionDate ? String(input.plannedProductionDate) : null,
    productionFinishDate: input.productionFinishDate ? String(input.productionFinishDate) : null,
    etd: input.etd ? String(input.etd) : null,
    atd: input.atd ? String(input.atd) : null,
    eta: input.eta ? String(input.eta) : null,
    ata: input.ata ? String(input.ata) : null,
    customsDays: Number(input.customsDays ?? 7),
    inspectionDelayDays: Number(input.inspectionDelayDays ?? 0),
    portToWarehouseDays: Number(input.portToWarehouseDays ?? 3),
    expectedAvailableDate,
    status: String(input.status ?? 'planned'),
    remark: input.remark ? String(input.remark) : null,
  }
  await pool.query(
    `insert into shipments
      (id, shipment_code, vessel_code, product_id, quantity_ton, origin, destination_port, target_warehouse_id,
       planned_production_date, production_finish_date, etd, atd, eta, ata, customs_days,
       inspection_delay_days, port_to_warehouse_days, expected_available_date, status, remark)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
    [
      payload.id,
      payload.shipmentCode,
      payload.vesselCode,
      payload.productId,
      payload.quantityTon,
      payload.origin,
      payload.destinationPort,
      payload.targetWarehouseId,
      payload.plannedProductionDate,
      payload.productionFinishDate,
      payload.etd,
      payload.atd,
      payload.eta,
      payload.ata,
      payload.customsDays,
      payload.inspectionDelayDays,
      payload.portToWarehouseDays,
      payload.expectedAvailableDate,
      payload.status,
      payload.remark,
    ],
  )
  await logOperation(pool, { userId, actionType: 'create', objectType: 'shipment', objectId: id, newValue: payload })
  return payload
}

export async function updateShipment(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  const current = await pool.query<Record<string, string | number | null>>('select * from shipments where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('未来供应记录不存在')
  const merged = {
    shipmentCode: input.shipmentCode ?? oldValue.shipment_code,
    vesselCode: input.vesselCode ?? oldValue.vessel_code,
    productId: input.productId ?? oldValue.product_id,
    quantityTon: input.quantityTon ?? oldValue.quantity_ton,
    origin: input.origin === undefined ? oldValue.origin : input.origin,
    destinationPort: input.destinationPort ?? oldValue.destination_port,
    targetWarehouseId: input.targetWarehouseId ?? oldValue.target_warehouse_id,
    plannedProductionDate:
      input.plannedProductionDate === undefined ? oldValue.planned_production_date : input.plannedProductionDate,
    productionFinishDate:
      input.productionFinishDate === undefined ? oldValue.production_finish_date : input.productionFinishDate,
    etd: input.etd === undefined ? oldValue.etd : input.etd,
    atd: input.atd === undefined ? oldValue.atd : input.atd,
    eta: input.eta === undefined ? oldValue.eta : input.eta,
    ata: input.ata === undefined ? oldValue.ata : input.ata,
    customsDays: input.customsDays ?? oldValue.customs_days,
    inspectionDelayDays: input.inspectionDelayDays ?? oldValue.inspection_delay_days,
    portToWarehouseDays: input.portToWarehouseDays ?? oldValue.port_to_warehouse_days,
    status: input.status ?? oldValue.status,
    remark: input.remark === undefined ? oldValue.remark : input.remark,
  }
  const expectedAvailableDate = await calculateExpectedAvailableDate(pool, merged)
  await assertProductActive(pool, String(merged.productId))
  const destinationPort = await getActiveWarehousePortName(pool, String(merged.targetWarehouseId))
  const payload = {
    id,
    shipmentCode: String(merged.shipmentCode),
    vesselCode: String(merged.vesselCode || merged.shipmentCode),
    productId: String(merged.productId),
    quantityTon: String(merged.quantityTon),
    origin: merged.origin ? String(merged.origin) : null,
    destinationPort,
    targetWarehouseId: String(merged.targetWarehouseId),
    plannedProductionDate: merged.plannedProductionDate ? String(merged.plannedProductionDate) : null,
    productionFinishDate: merged.productionFinishDate ? String(merged.productionFinishDate) : null,
    etd: merged.etd ? String(merged.etd) : null,
    atd: merged.atd ? String(merged.atd) : null,
    eta: merged.eta ? String(merged.eta) : null,
    ata: merged.ata ? String(merged.ata) : null,
    customsDays: Number(merged.customsDays),
    inspectionDelayDays: Number(merged.inspectionDelayDays),
    portToWarehouseDays: Number(merged.portToWarehouseDays),
    expectedAvailableDate,
    status: String(merged.status),
    remark: merged.remark ? String(merged.remark) : null,
  }
  await pool.query(
    `update shipments
     set shipment_code = $2,
         vessel_code = $3,
         product_id = $4,
         quantity_ton = $5,
         origin = $6,
         destination_port = $7,
         target_warehouse_id = $8,
         planned_production_date = $9,
         production_finish_date = $10,
         etd = $11,
         atd = $12,
         eta = $13,
         ata = $14,
         customs_days = $15,
         inspection_delay_days = $16,
         port_to_warehouse_days = $17,
         expected_available_date = $18,
         status = $19,
         remark = $20,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.shipmentCode,
      payload.vesselCode,
      payload.productId,
      payload.quantityTon,
      payload.origin,
      payload.destinationPort,
      payload.targetWarehouseId,
      payload.plannedProductionDate,
      payload.productionFinishDate,
      payload.etd,
      payload.atd,
      payload.eta,
      payload.ata,
      payload.customsDays,
      payload.inspectionDelayDays,
      payload.portToWarehouseDays,
      payload.expectedAvailableDate,
      payload.status,
      payload.remark,
    ],
  )
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'shipment',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
}

export async function deleteShipment(pool: Queryable, userId: string | undefined, id: string) {
  const current = await pool.query<Record<string, unknown>>('select * from shipments where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('未来供应记录不存在')
  await pool.query('delete from shipments where id = $1', [id])
  await logOperation(pool, {
    userId,
    actionType: 'delete',
    objectType: 'shipment',
    objectId: id,
    newValue: { id, deleted: true },
  })
  return { id, deleted: true }
}
