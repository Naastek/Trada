import { dateOnly, isDateOnly } from '../../shared/dates'
import { badRequest, badRequestWithDetails, notFound } from '../../shared/errors'
import { createId } from '../../shared/ids'
import { toFixedTon, toNumber } from '../../shared/numbers'
import { positiveTon, tonToBoxQty } from '../../shared/quantity'
import type { Queryable, TransactionCapable } from '../../shared/types'
import {
  assertCustomerOwnsDc,
  assertCustomerProductBinding,
  assertProductActive,
  resolveActiveWarehouseRoute,
} from '../masterData/masterDataService'
import { logOperation } from '../operationLog/operationLogService'

type ProductRow = {
  id: string
  box_conversion_rate: string
}

type ActualPickupRow = {
  id: string
  customer_id: string
  dc_id: string
  warehouse_id: string
  product_id: string
  outbound_date: unknown
  qty_ton: string
  box_qty: number
  status: string
  source: string
  created_by: string | null
  created_at: unknown
  cancelled_by: string | null
  cancelled_at: unknown
  remark: string | null
}

type ResolvedPickupInput = {
  customerId: string
  dcId: string
  productId: string
  warehouseId: string
  outboundDate: string
  qtyTon: number
  boxQty: number
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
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

function requiredDate(value: unknown, label: string) {
  const text = dateOnly(value)
  if (!isDateOnly(text)) {
    badRequest(`${label}格式不正确`)
  }
  return text
}

function optionalText(value: unknown) {
  const text = String(value ?? '').trim()
  return text || null
}

async function getProduct(pool: Queryable, productId: string): Promise<ProductRow> {
  const result = await pool.query<ProductRow>(
    "select id, box_conversion_rate from products where id = $1 and status = 'active'",
    [productId],
  )
  const product = result.rows[0]
  if (!product) {
    badRequest('产品已停用')
  }
  return product
}

function pickupDto(row: ActualPickupRow) {
  return {
    id: row.id,
    customerId: row.customer_id,
    dcId: row.dc_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    outboundDate: dateOnly(row.outbound_date),
    qtyTon: toFixedTon(toNumber(row.qty_ton)),
    boxQty: Number(row.box_qty),
    status: row.status,
    source: row.source,
    createdBy: row.created_by,
    createdAt: row.created_at,
    cancelledBy: row.cancelled_by,
    cancelledAt: row.cancelled_at,
    remark: row.remark,
  }
}

async function resolvePickupInput(pool: Queryable, input: Record<string, unknown>) {
  const customerId = String(input.customerId ?? '')
  const dcId = String(input.dcId ?? '')
  const productId = String(input.productId ?? '')
  const outboundDate = requiredDate(input.outboundDate ?? input.pickupDate ?? input.occurredOn, '发货日期')
  const qtyTon = positiveTon(input.qtyTon ?? input.quantityTon, '实际提货量')
  await assertCustomerOwnsDc(pool, customerId, dcId)
  await assertCustomerProductBinding(pool, customerId, productId)
  await assertProductActive(pool, productId)
  const product = await getProduct(pool, productId)
  const boxQty = tonToBoxQty(qtyTon, product, '实际提货量')
  const route = await resolveActiveWarehouseRoute(pool, customerId, dcId)
  return {
    customerId,
    dcId,
    productId,
    warehouseId: route.warehouseId,
    outboundDate,
    qtyTon,
    boxQty,
  }
}

async function lockPickupBucket(pool: Queryable, resolved: ResolvedPickupInput) {
  try {
    await pool.query('select pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
      `${resolved.warehouseId}:${resolved.productId}`,
      'actual_pickup_stream',
    ])
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (!message.includes('pg_advisory_xact_lock') && !message.includes('hashtext')) {
      throw error
    }
  }
}

async function getActualPickupFeasibilityForResolved(pool: Queryable, resolved: ResolvedPickupInput) {
  const stock = await pool.query<{ qty: string }>(
    `select coalesce(sum(on_hand_qty_ton - allocated_qty_ton - frozen_qty_ton), 0) as qty
     from inventories
     where warehouse_id = $1
       and product_id = $2
       and status = 'normal'`,
    [resolved.warehouseId, resolved.productId],
  )
  const inbound = await pool.query<{ qty: string }>(
    `select coalesce(sum(quantity_ton), 0) as qty
     from shipments
     where target_warehouse_id = $1
       and product_id = $2
       and status not in ('cancelled', 'deleted')
       and coalesce(expected_warehouse_date, expected_available_date) <= $3`,
    [resolved.warehouseId, resolved.productId, resolved.outboundDate],
  )
  const used = await pool.query<{ qty: string }>(
    `select coalesce(sum(qty_ton), 0) as qty
     from actual_pickups
     where warehouse_id = $1
       and product_id = $2
       and status = 'posted'
       and outbound_date <= $3`,
    [resolved.warehouseId, resolved.productId, resolved.outboundDate],
  )
  const available = Math.max(0, toNumber(stock.rows[0]?.qty) + toNumber(inbound.rows[0]?.qty) - toNumber(used.rows[0]?.qty))
  const shortage = Math.max(0, resolved.qtyTon - available)
  return {
    canSave: shortage <= 0.0005,
    customerId: resolved.customerId,
    dcId: resolved.dcId,
    warehouseId: resolved.warehouseId,
    productId: resolved.productId,
    outboundDate: resolved.outboundDate,
    requestedQtyTon: toFixedTon(resolved.qtyTon),
    boxQty: resolved.boxQty,
    availableQtyTon: toFixedTon(available),
    shortageQtyTon: toFixedTon(shortage),
    currentStockQtyTon: toFixedTon(toNumber(stock.rows[0]?.qty)),
    inboundBeforeOutboundQtyTon: toFixedTon(toNumber(inbound.rows[0]?.qty)),
    alreadyPostedPickupQtyTon: toFixedTon(toNumber(used.rows[0]?.qty)),
  }
}

export async function getActualPickupFeasibility(pool: Queryable, input: Record<string, unknown>) {
  return getActualPickupFeasibilityForResolved(pool, await resolvePickupInput(pool, input))
}

export async function createActualPickup(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  return withTransaction(pool, async (client) => {
    const resolved = await resolvePickupInput(client, input)
    await lockPickupBucket(client, resolved)
    const feasibility = await getActualPickupFeasibilityForResolved(client, resolved)
    if (!feasibility.canSave) {
      badRequestWithDetails('库存不足，不能保存实际提货；请先手动调拨或修改大仓库存', feasibility)
    }
    const id = String(input.id || createId('PICKUP'))
    const row = await client.query<ActualPickupRow>(
      `insert into actual_pickups
        (id, customer_id, dc_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, created_by, remark)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'posted', $9, $10, $11)
       returning *`,
      [
        id,
        feasibility.customerId,
        feasibility.dcId,
        feasibility.warehouseId,
        feasibility.productId,
        feasibility.outboundDate,
        feasibility.requestedQtyTon,
        feasibility.boxQty,
        String(input.source ?? 'manual'),
        userId ?? null,
        optionalText(input.remark),
      ],
    )
    const dto = pickupDto(row.rows[0])
    await logOperation(client, {
      userId,
      actionType: 'create',
      objectType: 'actual_pickup',
      objectId: id,
      newValue: { ...dto, feasibility },
    })
    return { ...dto, feasibility }
  })
}

export async function listActualPickups(pool: Queryable, filters: Record<string, unknown>) {
  const clauses = ["status <> 'deleted'"]
  const params: unknown[] = []
  for (const [field, column] of [
    ['customerId', 'customer_id'],
    ['dcId', 'dc_id'],
    ['warehouseId', 'warehouse_id'],
    ['productId', 'product_id'],
  ] as const) {
    if (filters[field]) {
      params.push(String(filters[field]))
      clauses.push(`${column} = $${params.length}`)
    }
  }
  const result = await pool.query<ActualPickupRow>(
    `select *
     from actual_pickups
     where ${clauses.join(' and ')}
     order by outbound_date desc, created_at desc`,
    params,
  )
  return result.rows.map(pickupDto)
}

export async function cancelActualPickup(pool: Queryable, userId: string | undefined, id: string) {
  const row = await pool.query<ActualPickupRow>('select * from actual_pickups where id = $1', [id])
  const current = row.rows[0]
  if (!current) notFound('实际提货不存在')
  await pool.query(
    `update actual_pickups
     set status = 'cancelled',
         cancelled_by = $2,
         cancelled_at = now()
     where id = $1`,
    [id, userId ?? null],
  )
  await logOperation(pool, {
    userId,
    actionType: 'cancel',
    objectType: 'actual_pickup',
    objectId: id,
    oldValue: current,
    newValue: { id, status: 'cancelled' },
  })
  return { id, cancelled: true }
}
