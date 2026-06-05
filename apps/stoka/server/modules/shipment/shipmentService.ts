import { addDays } from '../../shared/dates'
import { badRequest, notFound } from '../../shared/errors'
import { createId } from '../../shared/ids'
import type { Queryable } from '../../shared/types'
import { addBusinessDays } from '../businessCalendar/businessCalendarService'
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

function optionalDateText(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  const text = String(value).trim()
  if (!text) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    badRequest(`${label}格式不正确`)
  }
  const [year, month, day] = text.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    badRequest(`${label}格式不正确`)
  }
  return text
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null
  const text = String(value).trim()
  return text || null
}

function dayCount(value: unknown, fallback: number): number {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (!Number.isInteger(fallback) || fallback < 0) {
      badRequest('供应周期天数必须是非负整数')
    }
    return fallback
  }
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 0) {
    badRequest('供应周期天数必须是非负整数')
  }
  return parsed
}

function positiveQuantityTon(value: unknown): string {
  if (value === undefined || value === null || String(value).trim() === '') {
    badRequest('未来供应数量必须大于 0')
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    badRequest('未来供应数量必须大于 0')
  }
  return String(value)
}

async function resolveShipmentTiming(pool: Queryable, input: Record<string, unknown>) {
  return {
    arrivalDelayDays: dayCount(input.arrivalDelayDays, await getParameterNumber(pool, 'arrival_delay_days', 0)),
    customsDays: dayCount(input.customsDays, await getParameterNumber(pool, 'customs_days', 7)),
    customsInspectionDays: dayCount(input.customsInspectionDays, await getParameterNumber(pool, 'customs_inspection_days', 0)),
    ciqDays: dayCount(input.ciqDays, await getParameterNumber(pool, 'ciq_days', 0)),
    portToWarehouseDays: dayCount(input.portToWarehouseDays, await getParameterNumber(pool, 'port_to_warehouse_days', 3)),
  }
}

function assertNonNegativeDays(timing: Record<string, number>) {
  if (Object.values(timing).some((value) => !Number.isFinite(value) || value < 0)) {
    badRequest('供应周期天数不能小于 0')
  }
}

export async function calculateShipmentDates(pool: Queryable, input: Record<string, unknown>) {
  const timing = await resolveShipmentTiming(pool, input)
  assertNonNegativeDays(timing)
  const expectedArrivalDate = optionalDateText(input.eta, '预计到港日期')
  if (!expectedArrivalDate) {
    badRequest('请填写预计到港日期')
  }
  const delayedArrivalDate = addDays(expectedArrivalDate, timing.arrivalDelayDays)
  const expectedCustomsCompleteDate = await addBusinessDays(pool, delayedArrivalDate, timing.customsDays)
  const expectedCustomsInspectionCompleteDate = await addBusinessDays(
    pool,
    expectedCustomsCompleteDate,
    timing.customsInspectionDays,
  )
  const expectedCiqCertificationDate = await addBusinessDays(
    pool,
    expectedCustomsInspectionCompleteDate,
    timing.ciqDays,
  )
  const expectedWarehouseDate = addDays(expectedCiqCertificationDate, timing.portToWarehouseDays)
  return {
    ...timing,
    expectedArrivalDate: delayedArrivalDate,
    expectedCustomsCompleteDate,
    expectedCustomsInspectionCompleteDate,
    expectedCiqCertificationDate,
    expectedWarehouseDate,
    expectedAvailableDate: expectedWarehouseDate,
  }
}

export async function calculateExpectedAvailableDate(pool: Queryable, input: Record<string, unknown>) {
  return (await calculateShipmentDates(pool, input)).expectedAvailableDate
}

export async function createShipment(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  const id = String(input.id || createId('SHIP'))
  const shipmentCode = String(input.shipmentCode || id)
  const productId = String(input.productId)
  const targetWarehouseId = String(input.targetWarehouseId)
  await assertProductActive(pool, productId)
  const destinationPort = await getActiveWarehousePortName(pool, targetWarehouseId)
  const dates = await calculateShipmentDates(pool, input)
  const origin = String(input.origin ?? '').trim() || '印尼'
  const payload = {
    id,
    shipmentCode,
    vesselCode: String(input.vesselCode || shipmentCode),
    productId,
    quantityTon: positiveQuantityTon(input.quantityTon),
    origin,
    destinationPort,
    targetWarehouseId,
    plannedProductionDate: optionalDateText(input.plannedProductionDate, '计划生产日期'),
    productionFinishDate: optionalDateText(input.productionFinishDate, '生产完成日期'),
    etd: optionalDateText(input.etd, 'ETD'),
    atd: optionalDateText(input.atd, 'ATD'),
    eta: optionalDateText(input.eta, 'ETA'),
    ata: optionalDateText(input.ata, 'ATA'),
    arrivalDelayDays: dates.arrivalDelayDays,
    customsDays: dates.customsDays,
    customsInspectionDays: dates.customsInspectionDays,
    ciqDays: dates.ciqDays,
    portToWarehouseDays: dates.portToWarehouseDays,
    expectedArrivalDate: dates.expectedArrivalDate,
    expectedCustomsCompleteDate: dates.expectedCustomsCompleteDate,
    expectedCustomsInspectionCompleteDate: dates.expectedCustomsInspectionCompleteDate,
    expectedCiqCertificationDate: dates.expectedCiqCertificationDate,
    expectedWarehouseDate: dates.expectedWarehouseDate,
    expectedAvailableDate: dates.expectedAvailableDate,
    status: String(input.status ?? 'planned'),
    remark: optionalText(input.remark),
  }
  await pool.query(
    `insert into shipments
      (id, shipment_code, vessel_code, product_id, quantity_ton, origin, destination_port, target_warehouse_id,
       planned_production_date, production_finish_date, etd, atd, eta, ata,
       arrival_delay_days, customs_days, customs_inspection_days, ciq_days, port_to_warehouse_days,
       expected_arrival_date, expected_customs_complete_date, expected_customs_inspection_complete_date,
       expected_ciq_certification_date, expected_warehouse_date, expected_available_date, status, remark)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)`,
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
      payload.arrivalDelayDays,
      payload.customsDays,
      payload.customsInspectionDays,
      payload.ciqDays,
      payload.portToWarehouseDays,
      payload.expectedArrivalDate,
      payload.expectedCustomsCompleteDate,
      payload.expectedCustomsInspectionCompleteDate,
      payload.expectedCiqCertificationDate,
      payload.expectedWarehouseDate,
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
    arrivalDelayDays: input.arrivalDelayDays ?? oldValue.arrival_delay_days,
    customsDays: input.customsDays ?? oldValue.customs_days,
    customsInspectionDays: input.customsInspectionDays ?? oldValue.customs_inspection_days,
    ciqDays: input.ciqDays ?? oldValue.ciq_days,
    portToWarehouseDays: input.portToWarehouseDays ?? oldValue.port_to_warehouse_days,
    status: input.status ?? oldValue.status,
    remark: input.remark === undefined ? oldValue.remark : input.remark,
  }
  const dates = await calculateShipmentDates(pool, merged)
  await assertProductActive(pool, String(merged.productId))
  const destinationPort = await getActiveWarehousePortName(pool, String(merged.targetWarehouseId))
  const payload = {
    id,
    shipmentCode: String(merged.shipmentCode),
    vesselCode: String(merged.vesselCode || merged.shipmentCode),
    productId: String(merged.productId),
    quantityTon: positiveQuantityTon(merged.quantityTon),
    origin: merged.origin ? String(merged.origin) : null,
    destinationPort,
    targetWarehouseId: String(merged.targetWarehouseId),
    plannedProductionDate: optionalDateText(merged.plannedProductionDate, '计划生产日期'),
    productionFinishDate: optionalDateText(merged.productionFinishDate, '生产完成日期'),
    etd: optionalDateText(merged.etd, 'ETD'),
    atd: optionalDateText(merged.atd, 'ATD'),
    eta: optionalDateText(merged.eta, 'ETA'),
    ata: optionalDateText(merged.ata, 'ATA'),
    arrivalDelayDays: dates.arrivalDelayDays,
    customsDays: dates.customsDays,
    customsInspectionDays: dates.customsInspectionDays,
    ciqDays: dates.ciqDays,
    portToWarehouseDays: dates.portToWarehouseDays,
    expectedArrivalDate: dates.expectedArrivalDate,
    expectedCustomsCompleteDate: dates.expectedCustomsCompleteDate,
    expectedCustomsInspectionCompleteDate: dates.expectedCustomsInspectionCompleteDate,
    expectedCiqCertificationDate: dates.expectedCiqCertificationDate,
    expectedWarehouseDate: dates.expectedWarehouseDate,
    expectedAvailableDate: dates.expectedAvailableDate,
    status: String(merged.status),
    remark: optionalText(merged.remark),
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
         arrival_delay_days = $15,
         customs_days = $16,
         customs_inspection_days = $17,
         ciq_days = $18,
         port_to_warehouse_days = $19,
         expected_arrival_date = $20,
         expected_customs_complete_date = $21,
         expected_customs_inspection_complete_date = $22,
         expected_ciq_certification_date = $23,
         expected_warehouse_date = $24,
         expected_available_date = $25,
         status = $26,
         remark = $27,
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
      payload.arrivalDelayDays,
      payload.customsDays,
      payload.customsInspectionDays,
      payload.ciqDays,
      payload.portToWarehouseDays,
      payload.expectedArrivalDate,
      payload.expectedCustomsCompleteDate,
      payload.expectedCustomsInspectionCompleteDate,
      payload.expectedCiqCertificationDate,
      payload.expectedWarehouseDate,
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

export async function notifyShipmentInventoryReminder(
  pool: Queryable,
  userId: string | undefined,
  id: string,
) {
  const current = await pool.query<Record<string, unknown>>('select * from shipments where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('未来供应记录不存在')
  if (oldValue.inventory_reminder_notified_at) {
    return oldValue
  }

  const updated = await pool.query<Record<string, unknown>>(
    `update shipments
     set inventory_reminder_notified_at = now(),
         inventory_reminder_notified_by = $2,
         updated_at = now()
     where id = $1
     returning *`,
    [id, userId ?? null],
  )
  const newValue = updated.rows[0]
  await logOperation(pool, {
    userId,
    actionType: 'notify_inventory_reminder',
    objectType: 'shipment',
    objectId: id,
    oldValue,
    newValue,
  })
  return newValue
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
