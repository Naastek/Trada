import { addDays } from '../../shared/dates.js'
import { badRequest, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { addBusinessDays } from '../businessCalendar/businessCalendarService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { assertProductActive } from '../masterData/masterDataService.js'
import { getParameterNumber } from '../parameters/parameterService.js'

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  const maybePool = pool as Partial<TransactionCapable> & { release?: unknown }
  return typeof maybePool.connect === 'function' && typeof maybePool.release !== 'function'
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!canConnect(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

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

function currentLocalDateCompact(): string {
  const date = new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

async function generateShipmentCode(pool: Queryable): Promise<string> {
  const prefix = `SUP-${currentLocalDateCompact()}-`
  const existing = await pool.query<{ shipment_code: string }>(
    'select shipment_code from shipments where shipment_code like $1',
    [`${prefix}%`],
  )
  const maxSequence = existing.rows.reduce((max, row) => {
    const suffix = row.shipment_code.slice(prefix.length)
    return /^\d+$/.test(suffix) ? Math.max(max, Number(suffix)) : max
  }, 0)
  return `${prefix}${String(maxSequence + 1).padStart(3, '0')}`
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
  const shipmentCode = optionalText(input.shipmentCode) ?? (await generateShipmentCode(pool))
  const productId = String(input.productId)
  const targetWarehouseId = String(input.targetWarehouseId)
  await assertProductActive(pool, productId)
  const destinationPort = await getActiveWarehousePortName(pool, targetWarehouseId)
  const dates = await calculateShipmentDates(pool, input)
  const origin = '印尼'
  const payload = {
    id,
    shipmentCode,
    productId,
    quantityTon: positiveQuantityTon(input.quantityTon),
    origin,
    destinationPort,
    targetWarehouseId,
    eta: optionalDateText(input.eta, 'ETA'),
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
    remark: optionalText(input.remark),
  }
  await pool.query(
    `insert into shipments
      (id, shipment_code, product_id, quantity_ton, origin, destination_port, target_warehouse_id,
       eta, arrival_delay_days, customs_days, customs_inspection_days, ciq_days, port_to_warehouse_days,
       expected_arrival_date, expected_customs_complete_date, expected_customs_inspection_complete_date,
       expected_ciq_certification_date, expected_warehouse_date, expected_available_date, remark)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
             $14, $15, $16, $17, $18, $19, $20)`,
    [
      payload.id,
      payload.shipmentCode,
      payload.productId,
      payload.quantityTon,
      payload.origin,
      payload.destinationPort,
      payload.targetWarehouseId,
      payload.eta,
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
  const nextShipmentCode = optionalText(input.shipmentCode) ?? String(oldValue.shipment_code)
  const merged = {
    shipmentCode: nextShipmentCode,
    productId: input.productId ?? oldValue.product_id,
    quantityTon: input.quantityTon ?? oldValue.quantity_ton,
    origin: oldValue.origin,
    destinationPort: input.destinationPort ?? oldValue.destination_port,
    targetWarehouseId: input.targetWarehouseId ?? oldValue.target_warehouse_id,
    eta: input.eta === undefined ? oldValue.eta : input.eta,
    arrivalDelayDays: input.arrivalDelayDays ?? oldValue.arrival_delay_days,
    customsDays: input.customsDays ?? oldValue.customs_days,
    customsInspectionDays: input.customsInspectionDays ?? oldValue.customs_inspection_days,
    ciqDays: input.ciqDays ?? oldValue.ciq_days,
    portToWarehouseDays: input.portToWarehouseDays ?? oldValue.port_to_warehouse_days,
    remark: input.remark === undefined ? oldValue.remark : input.remark,
  }
  const dates = await calculateShipmentDates(pool, merged)
  await assertProductActive(pool, String(merged.productId))
  const destinationPort = await getActiveWarehousePortName(pool, String(merged.targetWarehouseId))
  const payload = {
    id,
    shipmentCode: String(merged.shipmentCode),
    productId: String(merged.productId),
    quantityTon: positiveQuantityTon(merged.quantityTon),
    origin: merged.origin ? String(merged.origin) : null,
    destinationPort,
    targetWarehouseId: String(merged.targetWarehouseId),
    eta: optionalDateText(merged.eta, 'ETA'),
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
    remark: optionalText(merged.remark),
  }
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
         etd = null,
         atd = null,
         eta = $8,
         ata = null,
         arrival_delay_days = $9,
         customs_days = $10,
         customs_inspection_days = $11,
         ciq_days = $12,
         port_to_warehouse_days = $13,
         expected_arrival_date = $14,
         expected_customs_complete_date = $15,
         expected_customs_inspection_complete_date = $16,
         expected_ciq_certification_date = $17,
         expected_warehouse_date = $18,
         expected_available_date = $19,
         remark = $20,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.shipmentCode,
      payload.productId,
      payload.quantityTon,
      payload.origin,
      payload.destinationPort,
      payload.targetWarehouseId,
      payload.eta,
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

export async function deleteShipments(pool: Queryable, userId: string | undefined, ids: string[]) {
  return withTransaction(pool, async (client) => {
    const rows = []
    for (const id of ids) {
      rows.push(await deleteShipment(client, userId, id))
    }
    return { deletedCount: rows.length, rows }
  })
}
