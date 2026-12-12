import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool, isTransactionClient } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { badRequest } from '../../shared/errors.js'
import { parseDateOnly, stokaBusinessDate } from '../../shared/dates.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { captureFolioBusinessSnapshot } from '../masterData/folioBusinessSnapshotService.js'
import { assertProductActive, assertWarehouseActive } from '../masterData/masterDataService.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { nonNegativeNumeric12Scale3 } from '../shared/inputValidation.js'
import { effectiveWarehouseNetOutboundQty, loadPactaOrdersForStoka } from '../actualPickup/pactaOrderReader.js'

export async function lockInventoryBucket(pool: Queryable, warehouseId: string, productId: string) {
  if (!isTransactionClient(pool)) return
  try {
    await pool.query('select pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))', [
      warehouseId,
      productId,
    ])
  } catch (error) {
    if (isExplicitUnsupportedAdvisoryLockError(error)) return
    throw error
  }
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

function normalizedScale3Millis(normalized: string): number {
  const [integer, fraction = ''] = normalized.split('.')
  return Number(integer) * 1000 + Number(fraction.padEnd(3, '0'))
}

function numberFieldMillis(value: unknown, fallback = 0): number {
  const normalized = nonNegativeNumeric12Scale3(
    value === '' || value === undefined || value === null ? fallback : value,
    '库存数字字段',
  )
  return normalizedScale3Millis(normalized)
}

function scale3MillisText(value: number): string {
  const absolute = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  return `${sign}${Math.trunc(absolute / 1000)}.${String(absolute % 1000).padStart(3, '0')}`
}

export type InventoryCurrentRow = {
  id: string
  warehouse_id: string
  product_id: string
  on_hand_qty_ton: string
  balance_date: string | null
  update_source: string
  status: string
}

export async function findLatestInventoryForPair(
  pool: Queryable,
  warehouseId: string,
  productId: string,
): Promise<InventoryCurrentRow | null> {
  const result = await pool.query<InventoryCurrentRow>(
    `select id,
            warehouse_id,
            product_id,
            on_hand_qty_ton,
            balance_date,
            update_source,
            status
     from inventories
     where warehouse_id = $1
       and product_id = $2
       and status = 'normal'
     order by update_time desc, created_at desc, id desc
     limit 1
     for update`,
    [warehouseId, productId],
  )
  return result.rows[0] ?? null
}

export async function upsertInventory(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
  options: { skipOperationLog?: boolean; assumeInventoryBucketLocked?: boolean } = {},
) {
  return withTransaction(pool, async (client) => {
    let id = optionalText(input.id)
    const warehouseId = String(input.warehouseId)
    const productId = String(input.productId)
    await assertWarehouseActive(client, warehouseId)
    await assertProductActive(client, productId)
    if (!options.assumeInventoryBucketLocked) {
      await lockInventoryBucket(client, warehouseId, productId)
    }
    const onHandMillis = numberFieldMillis(input.onHandQtyTon)
    const status = String(input.status ?? 'normal')
    if (!id && status === 'normal') {
      id = (await findLatestInventoryForPair(client, warehouseId, productId))?.id ?? null
    }
    id ??= createId('INV')
    const payload = {
      id,
      warehouseId,
      productId,
      onHandQtyTon: scale3MillisText(onHandMillis),
      balanceDate: optionalDate(input.balanceDate === undefined && input.onHandQtyTon !== undefined ? currentLocalDate() : input.balanceDate),
      updateSource: String(input.updateSource ?? 'manual'),
      sourceSnapshotId: optionalText(input.sourceSnapshotId),
      status,
    }
    const snapshotId = String(input.inventorySnapshotId || createId('IS'))
    const snapshotReason = optionalText(input.snapshotReason ?? input.reason)
    await client.query(
      `insert into inventories
        (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, status, source_snapshot_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (id) do update set
         warehouse_id = excluded.warehouse_id,
         product_id = excluded.product_id,
         on_hand_qty_ton = excluded.on_hand_qty_ton,
         balance_date = excluded.balance_date,
         update_source = excluded.update_source,
         source_snapshot_id = excluded.source_snapshot_id,
         status = excluded.status,
         update_time = now(),
         updated_at = now()`,
      [
        payload.id,
        payload.warehouseId,
        payload.productId,
        payload.onHandQtyTon,
        payload.balanceDate,
        payload.updateSource,
        payload.status,
        payload.sourceSnapshotId,
      ],
    )
    await captureFolioBusinessSnapshot(client, { sourceTable: 'inventory_snapshots', sourceRecordId: snapshotId, actorId: userId, productId: payload.productId, warehouseId: payload.warehouseId })
    await client.query(
      `insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, source, operator_id, reason, source_snapshot_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        snapshotId,
        payload.warehouseId,
        payload.productId,
        payload.onHandQtyTon,
        payload.balanceDate,
        payload.updateSource,
        userId ?? null,
        snapshotReason,
        payload.sourceSnapshotId,
      ],
    )
    if (!options.skipOperationLog) {
      await logOperation(client, { userId, actionType: 'upsert', objectType: 'inventory', objectId: id, newValue: payload })
    }
    return { ...payload, inventorySnapshotId: snapshotId }
  })
}

type ConsumptionRateKey = {
  warehouseId: string
  productId: string
}

export type ConsumptionRateSource = 'actual_pickups' | 'none'

export type ConsumptionRateDetail = {
  dailyRate: number
  source: ConsumptionRateSource
}

const MAX_CONSUMPTION_RATE_SQL_PAIRS_PER_CHUNK = 500

export function consumptionRateMapKey(warehouseId: string, productId: string) {
  return `${warehouseId}::${productId}`
}

function consumptionRateStartDate(asOfDate: string, lookbackDays: number) {
  const parsed = new Date(`${asOfDate}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() - (lookbackDays - 1))
  return parsed.toISOString().slice(0, 10)
}

export async function getConsumptionRateDetails(
  pool: Queryable,
  keys: ConsumptionRateKey[],
  lookbackDays: number,
  asOfDate = stokaBusinessDate(),
): Promise<Map<string, ConsumptionRateDetail>> {
  const uniqueKeys = new Map<string, ConsumptionRateKey>()
  for (const key of keys) {
    uniqueKeys.set(consumptionRateMapKey(key.warehouseId, key.productId), key)
  }
  if (uniqueKeys.size === 0) return new Map()

  const pairs = [...uniqueKeys.values()]
  const startDate = consumptionRateStartDate(asOfDate, lookbackDays)
  const pactaOrders = await loadPactaOrdersForStoka(pool)
  let actualRates: Map<string, number>
  if (pactaOrders.active) {
    const totals = new Map<string, number>()
    for (const order of pactaOrders.orders) {
      const eventDate = order.warehouseDeductionDate ?? order.arrivalDate
      if (!eventDate || eventDate < startDate || eventDate > asOfDate) continue
      const k = consumptionRateMapKey(order.warehouseId, order.productId)
      if (!uniqueKeys.has(k)) continue
      totals.set(k, (totals.get(k) ?? 0) + effectiveWarehouseNetOutboundQty(order).qtyTon)
    }
    actualRates = new Map([...totals.entries()].map(([k, sum]) => [k, sum / lookbackDays]))
  } else {
    actualRates = new Map<string, number>()
    for (let offset = 0; offset < pairs.length; offset += MAX_CONSUMPTION_RATE_SQL_PAIRS_PER_CHUNK) {
      const chunk = pairs.slice(offset, offset + MAX_CONSUMPTION_RATE_SQL_PAIRS_PER_CHUNK)
      const pairValuesSql = chunk
        .map((_, index) => `($${index * 2 + 1}::text, $${index * 2 + 2}::text)`)
        .join(', ')
      const pairParams = chunk.flatMap((key) => [key.warehouseId, key.productId])
      const lookbackParam = pairParams.length + 1
      const startDateParam = pairParams.length + 2
      const asOfDateParam = pairParams.length + 3
      const queryParams = [...pairParams, lookbackDays, startDate, asOfDate]

      const actual = await pool.query<{ warehouse_id: string; product_id: string; daily_rate: string }>(
        `with requested as (select * from (values ${pairValuesSql}) as v(warehouse_id, product_id))
         select r.warehouse_id, r.product_id, coalesce(sum(p.qty_ton), 0) / $${lookbackParam}::numeric as daily_rate
         from requested r
         left join actual_pickups p
           on p.status = 'posted'
          and p.warehouse_id = r.warehouse_id
          and p.product_id = r.product_id
          and p.arrival_date >= $${startDateParam}
          and p.arrival_date <= $${asOfDateParam}
         group by r.warehouse_id, r.product_id`,
        queryParams,
      )
      for (const row of actual.rows) {
        actualRates.set(consumptionRateMapKey(row.warehouse_id, row.product_id), Number(row.daily_rate ?? 0))
      }
    }
  }
  const rates = new Map<string, ConsumptionRateDetail>()
  for (const key of uniqueKeys.keys()) {
    const actualRate = actualRates.get(key) ?? 0
    rates.set(key, actualRate > 0
      ? { dailyRate: actualRate, source: 'actual_pickups' }
      : { dailyRate: 0, source: 'none' })
  }
  return rates
}

export async function getConsumptionRates(
  pool: Queryable,
  keys: ConsumptionRateKey[],
  lookbackDays: number,
  asOfDate = stokaBusinessDate(),
): Promise<Map<string, number>> {
  const details = await getConsumptionRateDetails(pool, keys, lookbackDays, asOfDate)
  return new Map([...details].map(([key, detail]) => [key, detail.dailyRate]))
}

export async function getConsumptionRate(
  pool: Queryable,
  warehouseId: string,
  productId: string,
  lookbackDays: number,
  asOfDate = stokaBusinessDate(),
): Promise<number> {
  const rates = await getConsumptionRates(pool, [{ warehouseId, productId }], lookbackDays, asOfDate)
  return rates.get(consumptionRateMapKey(warehouseId, productId)) ?? 0
}
