import { createId } from '../../shared/ids'
import type { Queryable } from '../../shared/types'
import { badRequest, notFound } from '../../shared/errors'
import { logOperation } from '../operationLog/operationLogService'
import { assertProductActive, assertWarehouseActive } from '../masterData/masterDataService'

function optionalText(value: unknown): string | null {
  return value === undefined || value === null || value === '' ? null : String(value)
}

function numberField(value: unknown, fallback = 0): number {
  if (value === '') return fallback
  const parsed = Number(value ?? fallback)
  if (!Number.isFinite(parsed)) {
    badRequest('库存数字字段格式不正确')
  }
  if (parsed < 0) {
    badRequest('库存数字字段不能小于 0')
  }
  return parsed
}

export async function upsertInventory(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  const id = String(input.id || createId('INV'))
  const warehouseId = String(input.warehouseId)
  const productId = String(input.productId)
  await assertWarehouseActive(pool, warehouseId)
  await assertProductActive(pool, productId)
  const onHand = numberField(input.onHandQtyTon)
  const allocated = numberField(input.allocatedQtyTon)
  const safety = numberField(input.safetyStockQtyTon)
  const available = onHand - allocated - safety
  if (available < 0) {
    badRequest('可用库存不能小于 0')
  }
  const payload = {
    id,
    warehouseId,
    productId,
    onHandQtyTon: onHand.toFixed(3),
    allocatedQtyTon: allocated.toFixed(3),
    safetyStockQtyTon: safety.toFixed(3),
    availableQtyTon: available.toFixed(3),
    expiryDate: optionalText(input.expiryDate),
    updateSource: String(input.updateSource ?? 'manual'),
    status: String(input.status ?? 'normal'),
  }
  await pool.query(
    `insert into inventories
      (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton,
       frozen_qty_ton, safety_stock_qty_ton, expiry_date, update_source, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     on conflict (id) do update set
       warehouse_id = excluded.warehouse_id,
       product_id = excluded.product_id,
       on_hand_qty_ton = excluded.on_hand_qty_ton,
       available_qty_ton = excluded.available_qty_ton,
       allocated_qty_ton = excluded.allocated_qty_ton,
       frozen_qty_ton = excluded.frozen_qty_ton,
       safety_stock_qty_ton = excluded.safety_stock_qty_ton,
       expiry_date = excluded.expiry_date,
       update_source = excluded.update_source,
       status = excluded.status,
       update_time = now(),
       updated_at = now()`,
    [
      payload.id,
      payload.warehouseId,
      payload.productId,
      payload.onHandQtyTon,
      payload.availableQtyTon,
      payload.allocatedQtyTon,
      '0.000',
      payload.safetyStockQtyTon,
      payload.expiryDate,
      payload.updateSource,
      payload.status,
    ],
  )
  await logOperation(pool, { userId, actionType: 'upsert', objectType: 'inventory', objectId: id, newValue: payload })
  return payload
}

export async function updateInventory(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  const current = await pool.query<Record<string, string | null>>('select * from inventories where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('库存记录不存在')
  const payload = await upsertInventory(pool, userId, {
    id,
    warehouseId: input.warehouseId ?? oldValue.warehouse_id,
    productId: input.productId ?? oldValue.product_id,
    onHandQtyTon: input.onHandQtyTon ?? oldValue.on_hand_qty_ton,
    allocatedQtyTon: input.allocatedQtyTon ?? oldValue.allocated_qty_ton,
    safetyStockQtyTon: input.safetyStockQtyTon ?? oldValue.safety_stock_qty_ton,
    expiryDate: input.expiryDate === undefined ? oldValue.expiry_date : input.expiryDate,
    updateSource: input.updateSource ?? oldValue.update_source,
    status: input.status ?? oldValue.status,
  })
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'inventory',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
}

export async function deleteInventory(pool: Queryable, userId: string | undefined, id: string) {
  const current = await pool.query<Record<string, unknown>>('select * from inventories where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('库存记录不存在')
  await pool.query('delete from inventories where id = $1', [id])
  await logOperation(pool, {
    userId,
    actionType: 'delete',
    objectType: 'inventory',
    objectId: id,
    newValue: { id, deleted: true },
  })
  return { id, deleted: true }
}
