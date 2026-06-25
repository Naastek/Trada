import { createId } from '../../shared/ids.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { badRequest, notFound } from '../../shared/errors.js'
import { parseDateOnly } from '../../shared/dates.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { assertProductActive, assertWarehouseActive } from '../masterData/masterDataService.js'
import { DEFAULT_PLAN_MODEL } from '../customerPlan/customerPlanService.js'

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

function optionalText(value: unknown): string | null {
  return value === undefined || value === null || value === '' ? null : String(value)
}

function currentLocalDate(): string {
  const date = new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function optionalDate(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  const normalized = parseDateOnly(value)
  if (!normalized) {
    badRequest('余量日期格式不正确')
  }
  return normalized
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

export async function upsertInventory(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
  options: { skipOperationLog?: boolean } = {},
) {
  return withTransaction(pool, async (client) => {
    const id = String(input.id || createId('INV'))
    const warehouseId = String(input.warehouseId)
    const productId = String(input.productId)
    await assertWarehouseActive(client, warehouseId)
    await assertProductActive(client, productId)
    const onHand = numberField(input.onHandQtyTon)
    const allocated = numberField(input.allocatedQtyTon)
    const frozen = numberField(input.frozenQtyTon)
    const safety = numberField(input.safetyStockQtyTon)
    const available = onHand - allocated - frozen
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
      frozenQtyTon: frozen.toFixed(3),
      expiryDate: optionalText(input.expiryDate),
      balanceDate: optionalDate(input.balanceDate === undefined && input.onHandQtyTon !== undefined ? currentLocalDate() : input.balanceDate),
      updateSource: String(input.updateSource ?? 'manual'),
      status: String(input.status ?? 'normal'),
    }
    await client.query(
      `insert into inventories
        (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton,
         frozen_qty_ton, safety_stock_qty_ton, expiry_date, balance_date, update_source, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (id) do update set
         warehouse_id = excluded.warehouse_id,
         product_id = excluded.product_id,
         on_hand_qty_ton = excluded.on_hand_qty_ton,
         available_qty_ton = excluded.available_qty_ton,
         allocated_qty_ton = excluded.allocated_qty_ton,
         frozen_qty_ton = excluded.frozen_qty_ton,
         safety_stock_qty_ton = excluded.safety_stock_qty_ton,
         expiry_date = excluded.expiry_date,
         balance_date = excluded.balance_date,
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
        payload.frozenQtyTon,
        payload.safetyStockQtyTon,
        payload.expiryDate,
        payload.balanceDate,
        payload.updateSource,
        payload.status,
      ],
    )
    await client.query(
      `insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        createId('IS'),
        payload.warehouseId,
        payload.productId,
        payload.onHandQtyTon,
        payload.allocatedQtyTon,
        payload.frozenQtyTon,
        payload.safetyStockQtyTon,
        payload.balanceDate,
        payload.updateSource,
      ],
    )
    if (!options.skipOperationLog) {
      await logOperation(client, { userId, actionType: 'upsert', objectType: 'inventory', objectId: id, newValue: payload })
    }
    return payload
  })
}

export async function updateInventory(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  return withTransaction(pool, async (client) => {
    const current = await client.query<Record<string, string | null>>('select * from inventories where id = $1', [id])
    const oldValue = current.rows[0]
    if (!oldValue) notFound('库存记录不存在')
    const payload = await upsertInventory(client, userId, {
      id,
      warehouseId: input.warehouseId ?? oldValue.warehouse_id,
      productId: input.productId ?? oldValue.product_id,
      onHandQtyTon: input.onHandQtyTon ?? oldValue.on_hand_qty_ton,
      allocatedQtyTon: input.allocatedQtyTon ?? oldValue.allocated_qty_ton,
      frozenQtyTon: input.frozenQtyTon ?? oldValue.frozen_qty_ton,
      safetyStockQtyTon: input.safetyStockQtyTon ?? oldValue.safety_stock_qty_ton,
      expiryDate: input.expiryDate === undefined ? oldValue.expiry_date : input.expiryDate,
      balanceDate: input.balanceDate === undefined
        ? input.onHandQtyTon !== undefined
          ? currentLocalDate()
          : oldValue.balance_date
        : input.balanceDate,
      updateSource: input.updateSource ?? oldValue.update_source,
      status: input.status ?? oldValue.status,
    }, { skipOperationLog: true })
    await logOperation(client, {
      userId,
      actionType: 'update',
      objectType: 'inventory',
      objectId: id,
      oldValue,
      newValue: payload,
    })
    return payload
  })
}

type ConsumptionRateKey = {
  warehouseId: string
  productId: string
}

function consumptionRateMapKey(warehouseId: string, productId: string) {
  return `${warehouseId}::${productId}`
}

function consumptionRateStartDate(asOfDate: string, lookbackDays: number) {
  const parsed = new Date(`${asOfDate}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() - lookbackDays)
  return parsed.toISOString().slice(0, 10)
}

export async function getConsumptionRates(
  pool: Queryable,
  keys: ConsumptionRateKey[],
  lookbackDays: number,
  asOfDate = new Date().toISOString().slice(0, 10),
): Promise<Map<string, number>> {
  const uniqueKeys = new Map<string, ConsumptionRateKey>()
  for (const key of keys) {
    uniqueKeys.set(consumptionRateMapKey(key.warehouseId, key.productId), key)
  }
  if (uniqueKeys.size === 0) return new Map()

  const pairs = [...uniqueKeys.values()]
  const pairValuesSql = pairs
    .map((_, index) => `($${index * 2 + 1}::text, $${index * 2 + 2}::text)`)
    .join(', ')
  const pairParams = pairs.flatMap((key) => [key.warehouseId, key.productId])
  const lookbackParam = pairParams.length + 1
  const startDateParam = pairParams.length + 2
  const asOfDateParam = pairParams.length + 3
  const planModelParam = pairParams.length + 4
  const startDate = consumptionRateStartDate(asOfDate, lookbackDays)
  const queryParams = [...pairParams, lookbackDays, startDate, asOfDate]
  const allocatedQueryParams = [...queryParams, DEFAULT_PLAN_MODEL]

  const actual = await pool.query<{ warehouse_id: string; product_id: string; daily_rate: string }>(
    `with requested as (select * from (values ${pairValuesSql}) as v(warehouse_id, product_id))
     select r.warehouse_id, r.product_id, coalesce(sum(p.qty_ton), 0) / $${lookbackParam}::numeric as daily_rate
     from requested r
     left join actual_pickups p
       on p.status = 'posted'
      and p.warehouse_id = r.warehouse_id
      and p.product_id = r.product_id
      and p.outbound_date >= $${startDateParam}
      and p.outbound_date <= $${asOfDateParam}
     group by r.warehouse_id, r.product_id`,
    queryParams,
  )
  const allocated = await pool.query<{ warehouse_id: string; product_id: string; daily_rate: string }>(
    `with requested as (select * from (values ${pairValuesSql}) as v(warehouse_id, product_id))
     select r.warehouse_id, r.product_id, coalesce(sum(a.allocated_qty_ton), 0) / $${lookbackParam}::numeric as daily_rate
     from requested r
     left join allocations a
       on a.source_warehouse_id = r.warehouse_id
      and a.product_id = r.product_id
      and a.plan_model = $${planModelParam}
      and a.required_date >= $${startDateParam}
      and a.required_date <= $${asOfDateParam}
     group by r.warehouse_id, r.product_id`,
    allocatedQueryParams,
  )

  const actualRates = new Map(
    actual.rows.map((row) => [consumptionRateMapKey(row.warehouse_id, row.product_id), Number(row.daily_rate ?? 0)]),
  )
  const allocatedRates = new Map(
    allocated.rows.map((row) => [consumptionRateMapKey(row.warehouse_id, row.product_id), Number(row.daily_rate ?? 0)]),
  )
  const rates = new Map<string, number>()
  for (const key of uniqueKeys.keys()) {
    const actualRate = actualRates.get(key) ?? 0
    rates.set(key, actualRate > 0 ? actualRate : allocatedRates.get(key) ?? 0)
  }
  return rates
}

export async function getConsumptionRate(
  pool: Queryable,
  warehouseId: string,
  productId: string,
  lookbackDays: number,
  asOfDate = new Date().toISOString().slice(0, 10),
): Promise<number> {
  const rates = await getConsumptionRates(pool, [{ warehouseId, productId }], lookbackDays, asOfDate)
  return rates.get(consumptionRateMapKey(warehouseId, productId)) ?? 0
}

export async function deleteInventory(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    const current = await client.query<Record<string, unknown>>('select * from inventories where id = $1', [id])
    const oldValue = current.rows[0]
    if (!oldValue) notFound('库存记录不存在')
    await client.query('delete from inventories where id = $1', [id])
    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'inventory',
      objectId: id,
      newValue: { id, deleted: true },
    })
    return { id, deleted: true }
  })
}
