import { addDays } from '../../shared/dates.js'
import { badRequest, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { addBusinessDays } from '../businessCalendar/businessCalendarService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { assertProductActive } from '../masterData/masterDataService.js'
import { adjustInventoryOnHand, lockInventoryBucket } from '../inventory/inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { optionalCalendarDate, positiveNumeric12Scale3, supplyCycleDay } from '../shared/inputValidation.js'
import { isShipmentInventoryEntered } from '../shared/shipmentArrival.js'
import {
  clearShipmentInventoryEntry,
  clearShipmentInventoryReminderNotification,
  deleteShipmentById,
  findActiveWarehousePortNameById,
  findShipmentById,
  insertShipment,
  listActiveShipments,
  listShipmentCodesByPrefix,
  markShipmentInventoryEntered,
  markShipmentInventoryReminderNotified,
  type ShipmentPersistenceInput,
  updateShipmentById,
} from './shipmentRepository.js'

type ShipmentSourceFields = {
  etd?: unknown
  bookingNo?: unknown
  vesselName?: unknown
}

type ShipmentWriteOptions = {
  sourceFields?: ShipmentSourceFields
}

export async function listShipments(pool: Queryable) {
  return listActiveShipments(pool)
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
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
  const portName = await findActiveWarehousePortNameById(pool, warehouseId)
  if (portName === undefined) {
    badRequest('仓库已停用')
  }
  return String(portName ?? '未设置')
}

function optionalDateText(value: unknown, label: string): string | null {
  // PostgreSQL returns absent optional dates as null.
  if (value === null) return null
  return optionalCalendarDate(value, label)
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
  const existingCodes = await listShipmentCodesByPrefix(pool, prefix)
  const maxSequence = existingCodes.reduce((max, shipmentCode) => {
    const suffix = shipmentCode.slice(prefix.length)
    return /^\d+$/.test(suffix) ? Math.max(max, Number(suffix)) : max
  }, 0)
  return `${prefix}${String(maxSequence + 1).padStart(3, '0')}`
}

function hasOwn(input: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(input, key)
}

function dayCount(input: Record<string, unknown>, key: string, fallback: number): number {
  return supplyCycleDay(hasOwn(input, key) ? input[key] : fallback, '供应周期天数')
}

function ownValueOrFallback(input: Record<string, unknown>, key: string, fallback: unknown): unknown {
  return hasOwn(input, key) ? input[key] : fallback
}

function sourceValueOrFallback(input: ShipmentSourceFields, key: keyof ShipmentSourceFields, fallback: unknown) {
  return hasOwn(input, key) ? input[key] : fallback
}

function publicShipmentWriteResult(payload: ShipmentPersistenceInput) {
  const result: Partial<ShipmentPersistenceInput> = { ...payload }
  delete result.etd
  delete result.bookingNo
  delete result.vesselName
  return result as Omit<ShipmentPersistenceInput, 'etd' | 'bookingNo' | 'vesselName'>
}

function positiveQuantityTon(value: unknown): string {
  return positiveNumeric12Scale3(value, '船期安排数量')
}

function shipmentQty(row: Record<string, unknown>): number {
  const parsed = Number(row.quantity_ton ?? 0)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    badRequest('船期安排数量必须大于 0')
  }
  return parsed
}

function shipmentCanChangeInventoryFields(oldValue: Record<string, unknown>, input: Record<string, unknown>) {
  if (!hasShipmentInventoryEntry(oldValue)) return true
  const nextProductId = input.productId ?? oldValue.product_id
  const nextWarehouseId = input.targetWarehouseId ?? oldValue.target_warehouse_id
  const nextQuantityTon = input.quantityTon ?? oldValue.quantity_ton
  return String(nextProductId) === String(oldValue.product_id) &&
    String(nextWarehouseId) === String(oldValue.target_warehouse_id) &&
    Number(nextQuantityTon) === Number(oldValue.quantity_ton)
}

function hasShipmentInventoryEntry(row: Record<string, unknown> | undefined) {
  return isShipmentInventoryEntered(row)
}

function compactShipmentInventoryState(row: Record<string, unknown> | undefined) {
  return {
    shipmentId: String(row?.id ?? ''),
    inventoryEntered: hasShipmentInventoryEntry(row),
    inventoryEnteredAt: row?.inventory_entered_at ?? null,
    inventoryEnteredBy: row?.inventory_entered_by ?? null,
    inventoryEntrySnapshotId: row?.inventory_entry_snapshot_id ?? null,
    inventoryReminderNotifiedAt: row?.inventory_reminder_notified_at ?? null,
    inventoryReminderNotifiedBy: row?.inventory_reminder_notified_by ?? null,
  }
}

async function findShipmentForInventoryMutation(pool: Queryable, id: string) {
  const result = await pool.query<Record<string, unknown>>(
    `select *
     from shipments
     where id = $1
     for update`,
    [id],
  )
  return result.rows[0] ?? null
}

async function assertUndoNotCoveredByNewerInventorySnapshot(pool: Queryable, shipment: Record<string, unknown>) {
  const result = await pool.query<{ has_newer: boolean | string | number }>(
    `select exists(
       select 1
       from inventory_snapshots newer
       where newer.warehouse_id = $1
         and newer.product_id = $2
         and newer.id <> coalesce($3::text, '')
         and newer.snapshot_at > coalesce(
           (
             select entry.snapshot_at
             from inventory_snapshots entry
             where entry.id = $3::text
               and entry.warehouse_id = $1
               and entry.product_id = $2
           ),
           $4::timestamptz
         )
     ) as has_newer`,
    [
      String(shipment.target_warehouse_id),
      String(shipment.product_id),
      shipment.inventory_entry_snapshot_id ? String(shipment.inventory_entry_snapshot_id) : null,
      shipment.inventory_entered_at,
    ],
  )
  const value = result.rows[0]?.has_newer
  if (value === true || value === 'true' || value === 1 || value === '1') {
    badRequest('该库存已被后续调整覆盖，请先手动核对后再撤销')
  }
}

async function undoInventoryEntryForLockedShipment(
  pool: Queryable,
  userId: string | undefined,
  shipment: Record<string, unknown>,
) {
  if (!hasShipmentInventoryEntry(shipment)) {
    return {
      shipment,
      inventory: null,
      inventoryCleared: false,
      inventoryAdjustment: null,
    }
  }

  const shipmentId = String(shipment.id)
  const warehouseId = String(shipment.target_warehouse_id)
  const productId = String(shipment.product_id)
  const quantityTon = shipmentQty(shipment)
  await lockInventoryBucket(pool, warehouseId, productId)
  await assertUndoNotCoveredByNewerInventorySnapshot(pool, shipment)
  const inventory = await adjustInventoryOnHand(pool, userId, {
    warehouseId,
    productId,
    deltaQtyTon: -quantityTon,
    source: `shipment:${shipmentId}:undo`,
  })
  const newValue = await clearShipmentInventoryEntry(pool, shipmentId)
  if (!newValue) notFound('船期安排记录不存在')

  return {
    shipment: newValue,
    inventory,
    inventoryCleared: true,
    inventoryAdjustment: {
      warehouseId,
      productId,
      quantityTon: quantityTon.toFixed(3),
      inventoryId: inventory.id,
      inventorySnapshotId: inventory.inventorySnapshotId,
      updateSource: inventory.updateSource,
    },
  }
}

async function resolveShipmentTiming(pool: Queryable, input: Record<string, unknown>) {
  return {
    arrivalDelayDays: dayCount(input, 'arrivalDelayDays', await getParameterNumber(pool, 'arrival_delay_days', 0)),
    customsInspectionDays: dayCount(input, 'customsInspectionDays', await getParameterNumber(pool, 'customs_inspection_days', 0)),
    customsDays: dayCount(input, 'customsDays', await getParameterNumber(pool, 'customs_days', 7)),
    ciqDays: dayCount(input, 'ciqDays', await getParameterNumber(pool, 'ciq_days', 0)),
    portToWarehouseDays: dayCount(input, 'portToWarehouseDays', await getParameterNumber(pool, 'port_to_warehouse_days', 3)),
  }
}

function assertNonNegativeDays(timing: Record<string, number>) {
  Object.values(timing).forEach((value) => supplyCycleDay(value, '供应周期天数'))
}

export async function calculateShipmentDates(pool: Queryable, input: Record<string, unknown>) {
  const timing = await resolveShipmentTiming(pool, input)
  assertNonNegativeDays(timing)
  const expectedArrivalDate = optionalDateText(input.eta, '预计到港日期')
  if (!expectedArrivalDate) {
    badRequest('请填写预计到港日期')
  }
  const delayedArrivalDate = addDays(expectedArrivalDate, timing.arrivalDelayDays)
  const expectedCustomsInspectionCompleteDate = await addBusinessDays(pool, delayedArrivalDate, timing.customsInspectionDays)
  const expectedCustomsCompleteDate = await addBusinessDays(pool, expectedCustomsInspectionCompleteDate, timing.customsDays)
  const expectedCiqCertificationDate = await addBusinessDays(pool, expectedCustomsCompleteDate, timing.ciqDays)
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

export async function createShipment(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
  options: ShipmentWriteOptions = {},
) {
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
    etd: optionalDateText(options.sourceFields?.etd, 'ETD'),
    eta: optionalDateText(input.eta, 'ETA'),
    bookingNo: optionalText(options.sourceFields?.bookingNo),
    vesselName: optionalText(options.sourceFields?.vesselName),
    arrivalDelayDays: dates.arrivalDelayDays,
    customsInspectionDays: dates.customsInspectionDays,
    customsDays: dates.customsDays,
    ciqDays: dates.ciqDays,
    portToWarehouseDays: dates.portToWarehouseDays,
    expectedArrivalDate: dates.expectedArrivalDate,
    expectedCustomsInspectionCompleteDate: dates.expectedCustomsInspectionCompleteDate,
    expectedCustomsCompleteDate: dates.expectedCustomsCompleteDate,
    expectedCiqCertificationDate: dates.expectedCiqCertificationDate,
    expectedWarehouseDate: dates.expectedWarehouseDate,
    expectedAvailableDate: dates.expectedAvailableDate,
    remark: optionalText(input.remark),
  }
  await insertShipment(pool, payload)
  await logOperation(pool, { userId, actionType: 'create', objectType: 'shipment', objectId: id, newValue: payload })
  return publicShipmentWriteResult(payload)
}

export async function updateShipment(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
  options: ShipmentWriteOptions = {},
) {
  return withTransaction(pool, async (client) => {
    const oldValue = await findShipmentForInventoryMutation(client, id)
    if (!oldValue) notFound('船期安排记录不存在')
    if (!shipmentCanChangeInventoryFields(oldValue, input)) {
      badRequest('船期已录入库存，请先撤销库存录入后再修改产品、数量或目标仓')
    }
    const nextShipmentCode = optionalText(input.shipmentCode) ?? String(oldValue.shipment_code)
    const sourceFields = options.sourceFields
    const preserveImportedSourceFields = Boolean(oldValue.import_source_key)
    const merged = {
      shipmentCode: nextShipmentCode,
      productId: input.productId ?? oldValue.product_id,
      quantityTon: input.quantityTon ?? oldValue.quantity_ton,
      origin: oldValue.origin,
      destinationPort: input.destinationPort ?? oldValue.destination_port,
      targetWarehouseId: input.targetWarehouseId ?? oldValue.target_warehouse_id,
      etd: sourceFields
        ? sourceValueOrFallback(sourceFields, 'etd', oldValue.etd)
        : preserveImportedSourceFields ? oldValue.etd : null,
      eta: input.eta === undefined ? oldValue.eta : input.eta,
      bookingNo: sourceFields
        ? sourceValueOrFallback(sourceFields, 'bookingNo', oldValue.booking_no)
        : oldValue.booking_no,
      vesselName: sourceFields
        ? sourceValueOrFallback(sourceFields, 'vesselName', oldValue.vessel_name)
        : oldValue.vessel_name,
      arrivalDelayDays: ownValueOrFallback(input, 'arrivalDelayDays', oldValue.arrival_delay_days),
      customsInspectionDays: ownValueOrFallback(input, 'customsInspectionDays', oldValue.customs_inspection_days),
      customsDays: ownValueOrFallback(input, 'customsDays', oldValue.customs_days),
      ciqDays: ownValueOrFallback(input, 'ciqDays', oldValue.ciq_days),
      portToWarehouseDays: ownValueOrFallback(input, 'portToWarehouseDays', oldValue.port_to_warehouse_days),
      remark: input.remark === undefined ? oldValue.remark : input.remark,
    }
    const dates = await calculateShipmentDates(client, merged)
    await assertProductActive(client, String(merged.productId))
    const destinationPort = await getActiveWarehousePortName(client, String(merged.targetWarehouseId))
    const payload = {
      id,
      shipmentCode: String(merged.shipmentCode),
      productId: String(merged.productId),
      quantityTon: positiveQuantityTon(merged.quantityTon),
      origin: merged.origin ? String(merged.origin) : null,
      destinationPort,
      targetWarehouseId: String(merged.targetWarehouseId),
      etd: optionalDateText(merged.etd, 'ETD'),
      eta: optionalDateText(merged.eta, 'ETA'),
      bookingNo: optionalText(merged.bookingNo),
      vesselName: optionalText(merged.vesselName),
      arrivalDelayDays: dates.arrivalDelayDays,
      customsInspectionDays: dates.customsInspectionDays,
      customsDays: dates.customsDays,
      ciqDays: dates.ciqDays,
      portToWarehouseDays: dates.portToWarehouseDays,
      expectedArrivalDate: dates.expectedArrivalDate,
      expectedCustomsInspectionCompleteDate: dates.expectedCustomsInspectionCompleteDate,
      expectedCustomsCompleteDate: dates.expectedCustomsCompleteDate,
      expectedCiqCertificationDate: dates.expectedCiqCertificationDate,
      expectedWarehouseDate: dates.expectedWarehouseDate,
      expectedAvailableDate: dates.expectedAvailableDate,
      remark: optionalText(merged.remark),
    }
    await updateShipmentById(client, payload)
    await logOperation(client, {
      userId,
      actionType: 'update',
      objectType: 'shipment',
      objectId: id,
      oldValue,
      newValue: payload,
    })
    return publicShipmentWriteResult(payload)
  })
}

export async function notifyShipmentInventoryReminder(
  pool: Queryable,
  userId: string | undefined,
  id: string,
) {
  const oldValue = await findShipmentById(pool, id)
  if (!oldValue) notFound('船期安排记录不存在')
  if (oldValue.inventory_reminder_notified_at) {
    return oldValue
  }

  const newValue = await markShipmentInventoryReminderNotified(pool, id, userId)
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

export async function enterShipmentInventory(
  pool: Queryable,
  userId: string | undefined,
  id: string,
) {
  return withTransaction(pool, async (client) => {
    const oldValue = await findShipmentForInventoryMutation(client, id)
    if (!oldValue) notFound('船期安排记录不存在')
    if (oldValue.status === 'cancelled' || oldValue.status === 'deleted') {
      badRequest('已取消或删除的船期不能录入库存')
    }
    if (hasShipmentInventoryEntry(oldValue)) {
      return { shipment: compactShipmentInventoryState(oldValue), inventory: null, alreadyEntered: true }
    }

    const shipmentId = String(oldValue.id)
    const inventory = await adjustInventoryOnHand(client, userId, {
      warehouseId: String(oldValue.target_warehouse_id),
      productId: String(oldValue.product_id),
      deltaQtyTon: shipmentQty(oldValue),
      source: `shipment:${shipmentId}`,
    })
    let newValue = await markShipmentInventoryEntered(client, shipmentId, userId, inventory.inventorySnapshotId)
    if (!newValue) notFound('船期安排记录不存在')
    const confirmedInventoryReminder = !oldValue.inventory_reminder_notified_at
    if (confirmedInventoryReminder) {
      newValue = await markShipmentInventoryReminderNotified(client, shipmentId, userId)
      if (!newValue) notFound('船期安排记录不存在')
    }
    await logOperation(client, {
      userId,
      actionType: 'shipment_enter_inventory',
      objectType: 'shipment',
      objectId: shipmentId,
      oldValue,
      newValue: {
        ...newValue,
        inventory,
        actionDetail: confirmedInventoryReminder ? '录入并确认到货' : '录入库存',
        inventoryReminderConfirmed: confirmedInventoryReminder,
      },
    })
    return { shipment: compactShipmentInventoryState(newValue), inventory, alreadyEntered: false }
  })
}

export async function undoShipmentInventoryEntry(
  pool: Queryable,
  userId: string | undefined,
  id: string,
) {
  return withTransaction(pool, async (client) => {
    const oldValue = await findShipmentForInventoryMutation(client, id)
    if (!oldValue) notFound('船期安排记录不存在')
    if (!hasShipmentInventoryEntry(oldValue)) {
      return { shipment: compactShipmentInventoryState(oldValue), inventory: null, alreadyCleared: true }
    }

    const shipmentId = String(oldValue.id)
    const undoResult = await undoInventoryEntryForLockedShipment(client, userId, oldValue)
    await logOperation(client, {
      userId,
      actionType: 'shipment_undo_inventory_entry',
      objectType: 'shipment',
      objectId: shipmentId,
      oldValue,
      newValue: {
        ...undoResult.shipment,
        inventory: undoResult.inventory,
      },
    })
    return { shipment: compactShipmentInventoryState(undoResult.shipment), inventory: undoResult.inventory, alreadyCleared: false }
  })
}

export async function removeShipmentFromHistory(
  pool: Queryable,
  userId: string | undefined,
  id: string,
) {
  return withTransaction(pool, async (client) => {
    const oldValue = await findShipmentForInventoryMutation(client, id)
    if (!oldValue) notFound('船期安排记录不存在')
    if (!oldValue.inventory_reminder_notified_at) {
      badRequest('船期尚未确认到货，不能移出历史')
    }

    const shipmentId = String(oldValue.id)
    const undoResult = await undoInventoryEntryForLockedShipment(client, userId, oldValue)
    const newValue = await clearShipmentInventoryReminderNotification(client, shipmentId)
    if (!newValue) notFound('船期安排记录不存在')

    await logOperation(client, {
      userId,
      actionType: 'shipment_remove_from_history',
      objectType: 'shipment',
      objectId: shipmentId,
      oldValue,
      newValue: {
        ...newValue,
        actionDetail: undoResult.inventoryCleared ? '移出历史并回减库存' : '移出历史',
        inventoryAdjustment: undoResult.inventoryAdjustment,
      },
    })
    return newValue
  })
}

export async function deleteShipment(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    const oldValue = await findShipmentForInventoryMutation(client, id)
    if (!oldValue) notFound('船期安排记录不存在')
    if (hasShipmentInventoryEntry(oldValue)) {
      badRequest('船期已录入库存，请先撤销库存录入后再删除')
    }
    await deleteShipmentById(client, id)
    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'shipment',
      objectId: id,
      newValue: { id, deleted: true },
    })
    return { id, deleted: true }
  })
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
