import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool, isTransactionClient } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { badRequest, notFound } from '../../shared/errors.js'
import { parseDateOnly } from '../../shared/dates.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { assertProductActive, assertWarehouseActive } from '../masterData/masterDataService.js'
import { DEFAULT_PLAN_MODEL } from '../customerPlan/customerPlanService.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { nonNegativeNumeric12Scale3 } from '../shared/inputValidation.js'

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

function signedNumberFieldMillis(value: unknown, fallback = 0): number {
  const raw = value === '' || value === undefined || value === null ? fallback : value
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    badRequest('库存数字字段格式不正确')
  }
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(raw))
  if (!match || (match[3] ?? '').length > 3) {
    badRequest('库存数字字段格式不正确')
  }
  const integer = match[2].replace(/^0+(?=\d)/, '')
  if (integer.length > 9) {
    badRequest('库存数字字段不能超过 999999999.999')
  }
  const absoluteMillis = Number(integer) * 1000 + Number((match[3] ?? '').padEnd(3, '0'))
  return match[1] === '-' ? -absoluteMillis : absoluteMillis
}

function scale3MillisText(value: number): string {
  const absolute = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  return `${sign}${Math.trunc(absolute / 1000)}.${String(absolute % 1000).padStart(3, '0')}`
}

function requiredText(value: unknown, message: string): string {
  const text = String(value ?? '').trim()
  if (!text) badRequest(message)
  return text
}

export type InventoryCurrentRow = {
  id: string
  warehouse_id: string
  product_id: string
  on_hand_qty_ton: string
  allocated_qty_ton: string
  frozen_qty_ton: string
  safety_stock_qty_ton: string
  expiry_date: string | null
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
            allocated_qty_ton,
            frozen_qty_ton,
            safety_stock_qty_ton,
            expiry_date,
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
    const allocatedMillis = numberFieldMillis(input.allocatedQtyTon)
    const frozenMillis = numberFieldMillis(input.frozenQtyTon)
    const safetyMillis = numberFieldMillis(input.safetyStockQtyTon)
    const availableMillis = onHandMillis - allocatedMillis - frozenMillis
    if (availableMillis < 0) {
      badRequest('可用库存不能小于 0')
    }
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
      allocatedQtyTon: scale3MillisText(allocatedMillis),
      safetyStockQtyTon: scale3MillisText(safetyMillis),
      availableQtyTon: scale3MillisText(availableMillis),
      frozenQtyTon: scale3MillisText(frozenMillis),
      expiryDate: optionalText(input.expiryDate),
      balanceDate: optionalDate(input.balanceDate === undefined && input.onHandQtyTon !== undefined ? currentLocalDate() : input.balanceDate),
      updateSource: String(input.updateSource ?? 'manual'),
      status,
    }
    const snapshotId = String(input.inventorySnapshotId || createId('IS'))
    const snapshotReason = optionalText(input.snapshotReason ?? input.reason)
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
        (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
         safety_stock_qty_ton, balance_date, source, operator_id, reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        snapshotId,
        payload.warehouseId,
        payload.productId,
        payload.onHandQtyTon,
        payload.allocatedQtyTon,
        payload.frozenQtyTon,
        payload.safetyStockQtyTon,
        payload.balanceDate,
        payload.updateSource,
        userId ?? null,
        snapshotReason,
      ],
    )
    if (!options.skipOperationLog) {
      await logOperation(client, { userId, actionType: 'upsert', objectType: 'inventory', objectId: id, newValue: payload })
    }
    return { ...payload, inventorySnapshotId: snapshotId }
  })
}

export async function adjustInventoryOnHand(
  pool: Queryable,
  userId: string | undefined,
  input: {
    warehouseId: string
    productId: string
    deltaQtyTon: unknown
    source: string
    balanceDate?: unknown
  },
) {
  return withTransaction(pool, async (client) => {
    const warehouseId = requiredText(input.warehouseId, '仓库不能为空')
    const productId = requiredText(input.productId, '产品不能为空')
    const source = requiredText(input.source, '库存来源不能为空')
    await lockInventoryBucket(client, warehouseId, productId)
    await assertWarehouseActive(client, warehouseId)
    await assertProductActive(client, productId)

    const current = await findLatestInventoryForPair(client, warehouseId, productId)
    const deltaMillis = signedNumberFieldMillis(input.deltaQtyTon)
    const currentOnHandMillis = numberFieldMillis(current?.on_hand_qty_ton ?? 0)
    const nextOnHandMillis = currentOnHandMillis + deltaMillis
    if (nextOnHandMillis < 0) {
      badRequest('撤销后库存余量不能小于 0')
    }

    return upsertInventory(client, userId, {
      id: current?.id ?? createId('INV'),
      warehouseId,
      productId,
      onHandQtyTon: scale3MillisText(nextOnHandMillis),
      allocatedQtyTon: current?.allocated_qty_ton ?? 0,
      frozenQtyTon: current?.frozen_qty_ton ?? 0,
      safetyStockQtyTon: current?.safety_stock_qty_ton ?? 0,
      expiryDate: current?.expiry_date ?? null,
      balanceDate: input.balanceDate ?? currentLocalDate(),
      updateSource: source,
      status: current?.status ?? 'normal',
    }, { skipOperationLog: true, assumeInventoryBucketLocked: true })
  })
}

export async function alignInventory(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
) {
  return withTransaction(pool, async (client) => {
    const reason = requiredText(input.reason, '请填写库存对齐原因')
    const id = input.id === undefined || input.id === null || input.id === '' ? undefined : String(input.id)
    const warehouseId = requiredText(input.warehouseId, '仓库不能为空')
    const productId = requiredText(input.productId, '产品不能为空')
    await lockInventoryBucket(client, warehouseId, productId)
    const current = id
      ? (await client.query<InventoryCurrentRow>('select * from inventories where id = $1 for update', [id])).rows[0] ?? null
      : await findLatestInventoryForPair(client, warehouseId, productId)

    if (current && (current.warehouse_id !== warehouseId || current.product_id !== productId)) {
      badRequest('库存记录与仓库或产品不匹配')
    }

    const payload = await upsertInventory(client, userId, {
      id: current?.id ?? id ?? createId('INV'),
      warehouseId,
      productId,
      onHandQtyTon: input.onHandQtyTon,
      allocatedQtyTon: current?.allocated_qty_ton ?? 0,
      frozenQtyTon: current?.frozen_qty_ton ?? 0,
      safetyStockQtyTon: current?.safety_stock_qty_ton ?? 0,
      expiryDate: current?.expiry_date ?? null,
      balanceDate: input.balanceDate ?? currentLocalDate(),
      updateSource: 'manual_alignment',
      status: current?.status ?? 'normal',
      snapshotReason: reason,
    }, { skipOperationLog: true, assumeInventoryBucketLocked: true })

    await logOperation(client, {
      userId,
      actionType: 'inventory_manual_alignment',
      objectType: 'inventory',
      objectId: payload.id,
      oldValue: current,
      newValue: payload,
      reason,
    })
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

export type ConsumptionRateSource = 'actual_pickups' | 'allocations' | 'none'

export type ConsumptionRateDetail = {
  dailyRate: number
  source: ConsumptionRateSource
}

function consumptionRateMapKey(warehouseId: string, productId: string) {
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
  asOfDate = new Date().toISOString().slice(0, 10),
): Promise<Map<string, ConsumptionRateDetail>> {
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
  const rates = new Map<string, ConsumptionRateDetail>()
  for (const key of uniqueKeys.keys()) {
    const actualRate = actualRates.get(key) ?? 0
    const allocatedRate = allocatedRates.get(key) ?? 0
    rates.set(key, actualRate > 0
      ? { dailyRate: actualRate, source: 'actual_pickups' }
      : allocatedRate > 0
        ? { dailyRate: allocatedRate, source: 'allocations' }
        : { dailyRate: 0, source: 'none' })
  }
  return rates
}

export async function getConsumptionRates(
  pool: Queryable,
  keys: ConsumptionRateKey[],
  lookbackDays: number,
  asOfDate = new Date().toISOString().slice(0, 10),
): Promise<Map<string, number>> {
  const details = await getConsumptionRateDetails(pool, keys, lookbackDays, asOfDate)
  return new Map([...details].map(([key, detail]) => [key, detail.dailyRate]))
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

type InventoryDeleteTarget = Pick<InventoryCurrentRow, 'id' | 'warehouse_id' | 'product_id'>

function compareInventoryDeleteTargets(left: InventoryDeleteTarget, right: InventoryDeleteTarget) {
  return left.warehouse_id.localeCompare(right.warehouse_id)
    || left.product_id.localeCompare(right.product_id)
    || left.id.localeCompare(right.id)
}

async function lockInventoriesForDeletion(client: Queryable, ids: string[]) {
  if (!ids.length) badRequest('请选择要删除的库存记录')
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(', ')
  const initial = await client.query<InventoryDeleteTarget>(
    `select id, warehouse_id, product_id
     from inventories
     where id in (${placeholders})`,
    ids,
  )
  const initialById = new Map(initial.rows.map((row) => [row.id, row]))
  for (const id of ids) {
    if (!initialById.has(id)) notFound('库存记录不存在')
  }
  const targets = ids.map((id) => initialById.get(id)!).sort(compareInventoryDeleteTargets)

  let previousBucket = ''
  for (const target of targets) {
    const bucket = `${target.warehouse_id}\u0000${target.product_id}`
    if (bucket === previousBucket) continue
    await lockInventoryBucket(client, target.warehouse_id, target.product_id)
    previousBucket = bucket
  }

  const lockedRows: InventoryCurrentRow[] = []
  for (const target of targets) {
    const current = await client.query<InventoryCurrentRow>(
      'select * from inventories where id = $1 for update',
      [target.id],
    )
    const row = current.rows[0]
    if (!row) notFound('库存记录不存在')
    if (row.warehouse_id !== target.warehouse_id || row.product_id !== target.product_id) {
      badRequest('库存记录已变化，请刷新后重试')
    }
    lockedRows.push(row)
  }
  return lockedRows
}

async function deleteLockedInventory(client: Queryable, userId: string | undefined, oldValue: InventoryCurrentRow) {
  if (numberFieldMillis(oldValue.allocated_qty_ton) > 0 || numberFieldMillis(oldValue.frozen_qty_ton) > 0) {
    badRequest('已分配或冻结的库存不能删除')
  }
  await client.query(
    `insert into inventory_snapshots
      (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
       safety_stock_qty_ton, balance_date, source, operator_id, reason)
     values ($1, $2, $3, 0, 0, 0, 0, $4, 'manual_deletion', $5, '删除当前库存记录')`,
    [createId('IS'), oldValue.warehouse_id, oldValue.product_id, currentLocalDate(), userId ?? null],
  )
  await client.query('delete from inventories where id = $1', [oldValue.id])
  const deleted = { id: oldValue.id, deleted: true }
  await logOperation(client, {
    userId,
    actionType: 'delete',
    objectType: 'inventory',
    objectId: oldValue.id,
    oldValue,
    newValue: deleted,
  })
  return deleted
}

export async function deleteInventories(pool: Queryable, userId: string | undefined, ids: string[]) {
  return withTransaction(pool, async (client) => {
    const lockedRows = await lockInventoriesForDeletion(client, ids)
    const rows = []
    for (const row of lockedRows) {
      rows.push(await deleteLockedInventory(client, userId, row))
    }
    return rows
  })
}

export async function deleteInventory(pool: Queryable, userId: string | undefined, id: string) {
  const rows = await deleteInventories(pool, userId, [id])
  return rows[0]
}
