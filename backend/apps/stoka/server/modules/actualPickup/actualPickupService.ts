import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { dateOnly, daysBetween, today } from '../../shared/dates.js'
import { badRequest, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import { requiredCalendarDate } from '../shared/inputValidation.js'
import { resolveProductQuantity } from '../shared/productQuantity.js'
import { assertExpectedProductPackaging } from '../shared/productPackaging.js'
import type { Queryable } from '../../shared/types.js'
import {
  assertCustomerProductBinding,
  assertProductActive,
  assertWarehouseActive,
} from '../masterData/masterDataService.js'
import { parsePlanModel } from '../customerPlan/customerPlanService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { getCalculationFreshness } from '../calculation/calculationFreshness.js'
import { getParameterNumber } from '../parameters/parameterService.js'

type ProductRow = {
  id: string
  box_weight_kg: string
  package_unit?: string
}

type ActualPickupRow = {
  id: string
  customer_id: string
  warehouse_id: string
  product_id: string
  outbound_date: unknown
  qty_ton: string
  box_qty: number
  status: string
  source: string
  feishu_record_id?: string | null
  created_by: string | null
  created_at: unknown
  cancelled_by: string | null
  cancelled_at: unknown
  remark: string | null
  coverage_shortage_qty_ton?: string | null
}

type ResolvedPickupInput = {
  customerId: string
  productId: string
  warehouseId: string
  outboundDate: string
  qtyTon: number
  boxQty: number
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

function requiredDate(value: unknown, label: string) {
  return requiredCalendarDate(value, label)
}

function optionalText(value: unknown) {
  const text = String(value ?? '').trim()
  return text || null
}

function optionalFeishuRecordId(value: unknown) {
  return optionalText(value)
}

async function getProduct(pool: Queryable, productId: string): Promise<ProductRow> {
  const result = await pool.query<ProductRow>(
    "select id, box_weight_kg, package_unit from products where id = $1 and status = 'active' for share",
    [productId],
  )
  const product = result.rows[0]
  if (!product) {
    badRequest('产品已停用')
  }
  return product
}

function pickupDto(row: ActualPickupRow, coverageKnown?: boolean) {
  const outboundDate = dateOnly(row.outbound_date)
  const coverageShortageQtyTon = coverageKnown
    ? toFixedTon(toNumber(row.coverage_shortage_qty_ton))
    : null
  return {
    id: row.id,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    outboundDate,
    qtyTon: toFixedTon(toNumber(row.qty_ton)),
    boxQty: Number(row.box_qty),
    status: row.status,
    isExpired: row.status === 'posted' && outboundDate < today(),
    ...(coverageKnown === undefined ? {} : { coverageKnown }),
    coverageShortageQtyTon,
    hasCoverageRisk: coverageKnown === true && toNumber(coverageShortageQtyTon) > 0,
    source: row.source,
    feishuRecordId: row.feishu_record_id ?? null,
    createdBy: row.created_by,
    createdAt: row.created_at,
    cancelledBy: row.cancelled_by,
    cancelledAt: row.cancelled_at,
    remark: row.remark,
  }
}

async function resolvePickupInput(pool: Queryable, input: Record<string, unknown>) {
  const customerId = String(input.customerId ?? '')
  const warehouseId = String(input.warehouseId ?? input.mappedWarehouseId ?? '')
  const productId = String(input.productId ?? '')
  const outboundDate = requiredDate(input.outboundDate ?? input.pickupDate ?? input.occurredOn, '出货日期')
  await assertWarehouseActive(pool, warehouseId)
  await assertCustomerProductBinding(pool, customerId, productId)
  await assertProductActive(pool, productId)
  const product = await getProduct(pool, productId)
  assertExpectedProductPackaging(input, product)
  const quantity = resolveProductQuantity(
    { qtyTon: input.qtyTon ?? input.quantityTon, boxQty: input.boxQty },
    product,
    '订单吨数',
    '订单箱数',
  )
  return {
    customerId,
    productId,
    warehouseId,
    outboundDate,
    qtyTon: Number(quantity.qtyTon),
    boxQty: quantity.boxQty,
  }
}

type PickupBucket = Pick<ResolvedPickupInput, 'warehouseId' | 'productId'>

async function lockPickupBucket(pool: Queryable, resolved: PickupBucket) {
  try {
    await pool.query('select pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
      `${resolved.warehouseId}:${resolved.productId}`,
      'actual_pickup_stream',
    ])
  } catch (error) {
    if (!isExplicitUnsupportedAdvisoryLockError(error)) {
      throw error
    }
  }
}

export async function lockPickupBuckets(pool: Queryable, buckets: PickupBucket[]) {
  const uniqueBuckets = new Map<string, PickupBucket>()
  for (const bucket of buckets) {
    uniqueBuckets.set(`${bucket.warehouseId}\u0000${bucket.productId}`, bucket)
  }
  const orderedBuckets = [...uniqueBuckets.values()].sort((left, right) => (
    left.warehouseId.localeCompare(right.warehouseId)
      || left.productId.localeCompare(right.productId)
  ))
  for (const bucket of orderedBuckets) {
    await lockPickupBucket(pool, bucket)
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
     from ${weeklyShipmentSupplySql()} shipments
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

export async function createCustomerOrder(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  return withTransaction(pool, async (client) => {
    const resolved = await resolvePickupInput(client, input)
    await lockPickupBucket(client, resolved)
    const id = String(input.id || createId('PICKUP'))
    const row = await client.query<ActualPickupRow>(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id, created_by, remark)
       values ($1, $2, $3, $4, $5, $6, $7, 'posted', $8, $9, $10, $11)
       returning *`,
      [
        id,
        resolved.customerId,
        resolved.warehouseId,
        resolved.productId,
        resolved.outboundDate,
        toFixedTon(resolved.qtyTon),
        resolved.boxQty,
        String(input.source ?? 'manual'),
        optionalFeishuRecordId(input.feishuRecordId),
        userId ?? null,
        optionalText(input.remark),
      ],
    )
    const dto = pickupDto(row.rows[0])
    await logOperation(client, {
      userId,
      actionType: 'create',
      objectType: 'customer_order',
      objectId: id,
      newValue: dto,
    })
    return dto
  })
}

export async function listActualPickups(pool: Queryable, filters: Record<string, unknown>) {
  const planModel = parsePlanModel(filters.planModel)
  const calculationFreshness = await getCalculationFreshness(pool)
  const calculationDate = calculationFreshness.status === 'current' && calculationFreshness.runDate
    ? calculationFreshness.runDate
    : null
  const coverageLeadDays = calculationDate
    ? await getParameterNumber(pool, 'risk_lead_p1_days', 14)
    : null
  const clauses = ["ap.status <> 'deleted'"]
  const params: unknown[] = [planModel]
  for (const [field, column] of [
    ['customerId', 'ap.customer_id'],
    ['warehouseId', 'ap.warehouse_id'],
    ['productId', 'ap.product_id'],
  ] as const) {
    if (filters[field]) {
      params.push(String(filters[field]))
      clauses.push(`${column} = $${params.length}`)
    }
  }
  if (Array.isArray(filters.customerIds) && filters.customerIds.length > 0) {
    const customerIds = filters.customerIds.map((value) => String(value)).filter(Boolean)
    if (customerIds.length > 0) {
      const placeholders = customerIds.map((_, index) => `$${params.length + index + 1}`).join(', ')
      params.push(...customerIds)
      clauses.push(`ap.customer_id in (${placeholders})`)
    }
  }
  const result = await pool.query<ActualPickupRow>(
    `select ap.*, alert.coverage_shortage_qty_ton
     from actual_pickups ap
     left join (
       select customer_id, warehouse_id, product_id, affected_date,
              sum(affected_qty_ton) as coverage_shortage_qty_ton
       from alerts
       where alert_type = 'order_coverage_shortage' and status = 'open' and plan_model = $1
       group by customer_id, warehouse_id, product_id, affected_date
     ) alert
       on alert.customer_id = ap.customer_id
      and alert.warehouse_id = ap.warehouse_id
      and alert.product_id = ap.product_id
      and alert.affected_date = ap.outbound_date
     where ${clauses.join(' and ')}
     order by ap.outbound_date desc, ap.created_at desc`,
    params,
  )
  return result.rows.map((row) => {
    const daysFromCalculation = calculationDate
      ? daysBetween(calculationDate, dateOnly(row.outbound_date))
      : null
    const coverageKnown = daysFromCalculation !== null
      && coverageLeadDays !== null
      && row.status === 'posted'
      && daysFromCalculation >= 0
      && daysFromCalculation <= coverageLeadDays
    return pickupDto(row, coverageKnown)
  })
}

export type OrderCoverageOrderInput = {
  id: string
  customerId: string
  warehouseId: string
  productId: string
  outboundDate: string
  quantityTon: number
}

export type OrderCoverageScopeOptions = {
  customerIds?: readonly string[]
  warehouseIds?: readonly string[]
  productIds?: readonly string[]
}

export type OrderCoverageInputOptions = OrderCoverageScopeOptions & {
  today: string
  to?: string
}

function addCoverageListFilter(
  params: unknown[],
  clauses: string[],
  column: string,
  values: readonly string[] | undefined,
) {
  if (values === undefined) return
  const uniqueValues = [...new Set(values.filter(Boolean))]
  if (uniqueValues.length === 0) {
    clauses.push('false')
    return
  }
  const placeholders = uniqueValues.map((value) => {
    params.push(value)
    return `$${params.length}`
  })
  clauses.push(`${column} in (${placeholders.join(', ')})`)
}

export function orderCoverageBucketKey(customerId: string, warehouseId: string, productId: string) {
  return `${customerId}::${warehouseId}::${productId}`
}

export async function listOrderCoverageHorizons(
  pool: Queryable,
  options: OrderCoverageScopeOptions = {},
): Promise<Map<string, string>> {
  const params: unknown[] = []
  const clauses = ["status = 'posted'"]
  addCoverageListFilter(params, clauses, 'customer_id', options.customerIds)
  addCoverageListFilter(params, clauses, 'warehouse_id', options.warehouseIds)
  addCoverageListFilter(params, clauses, 'product_id', options.productIds)
  const result = await pool.query<{
    customer_id: string
    warehouse_id: string
    product_id: string
    horizon: unknown
  }>(
    `select customer_id, warehouse_id, product_id, to_char(max(outbound_date), 'YYYY-MM-DD') as horizon
     from actual_pickups
     where ${clauses.join(' and ')}
     group by customer_id, warehouse_id, product_id`,
    params,
  )
  return new Map(result.rows.map((row) => [
    orderCoverageBucketKey(row.customer_id, row.warehouse_id, row.product_id),
    dateOnly(row.horizon),
  ]))
}

export async function listOrderCoverageOrders(
  pool: Queryable,
  options: OrderCoverageInputOptions,
): Promise<OrderCoverageOrderInput[]> {
  const params: unknown[] = [options.today]
  const clauses = ["ap.status = 'posted'", 'ap.outbound_date >= $1']
  if (options.to) {
    params.push(options.to)
    clauses.push(`ap.outbound_date <= $${params.length}`)
  }
  addCoverageListFilter(params, clauses, 'ap.customer_id', options.customerIds)
  addCoverageListFilter(params, clauses, 'ap.warehouse_id', options.warehouseIds)
  addCoverageListFilter(params, clauses, 'ap.product_id', options.productIds)
  const result = await pool.query<{
    id: string
    customer_id: string
    warehouse_id: string
    product_id: string
    outbound_date: unknown
    qty_ton: string
  }>(
    `select ap.id, ap.customer_id, ap.warehouse_id, ap.product_id,
            to_char(ap.outbound_date, 'YYYY-MM-DD') as outbound_date, ap.qty_ton
     from actual_pickups ap
     join customers c on c.id = ap.customer_id
     join products p on p.id = ap.product_id and p.status = 'active'
     join warehouses w on w.id = ap.warehouse_id and w.status = 'active'
     join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
     where ${clauses.join(' and ')}
     order by ap.outbound_date, ap.id`,
    params,
  )
  return result.rows.map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    outboundDate: dateOnly(row.outbound_date),
    quantityTon: toNumber(row.qty_ton),
  }))
}

export async function listOrderCoverageInputs(pool: Queryable, options: OrderCoverageInputOptions) {
  const orders = await listOrderCoverageOrders(pool, options)
  const horizons = await listOrderCoverageHorizons(pool, options)
  return { orders, horizons }
}

export async function updateCustomerOrder(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  return withTransaction(pool, async (client) => {
    const currentResult = await client.query<ActualPickupRow>(
      "select * from actual_pickups where id = $1 and status <> 'deleted' for update",
      [id],
    )
    const current = currentResult.rows[0]
    if (!current) notFound('客户订单不存在')

    const hasUpdatedTonQuantity = input.qtyTon !== undefined || input.quantityTon !== undefined
    const hasUpdatedBoxQuantity = input.boxQty !== undefined
    const resolved = await resolvePickupInput(client, {
      customerId: input.customerId ?? current.customer_id,
      warehouseId: input.warehouseId ?? current.warehouse_id,
      productId: input.productId ?? current.product_id,
      outboundDate: input.outboundDate ?? current.outbound_date,
      qtyTon: hasUpdatedBoxQuantity && !hasUpdatedTonQuantity
        ? undefined
        : input.qtyTon ?? input.quantityTon ?? current.qty_ton,
      boxQty: input.boxQty ?? (hasUpdatedTonQuantity ? undefined : current.box_qty),
      expectedPackageUnit: input.expectedPackageUnit,
      expectedPackageWeightKg: input.expectedPackageWeightKg,
    })
    await lockPickupBucket(client, resolved)

    const updated = await client.query<ActualPickupRow>(
      `update actual_pickups
       set customer_id = $2,
           warehouse_id = $3,
           product_id = $4,
           outbound_date = $5,
           qty_ton = $6,
           box_qty = $7,
           status = 'posted',
           cancelled_by = null,
           cancelled_at = null,
           remark = $8,
           source = $9,
           feishu_record_id = $10
       where id = $1
       returning *`,
      [
        id,
        resolved.customerId,
        resolved.warehouseId,
        resolved.productId,
        resolved.outboundDate,
        toFixedTon(resolved.qtyTon),
        resolved.boxQty,
        optionalText(input.remark ?? current.remark),
        String(input.source ?? current.source),
        optionalFeishuRecordId(input.feishuRecordId !== undefined ? input.feishuRecordId : current.feishu_record_id),
      ],
    )
    const dto = pickupDto(updated.rows[0])
    await logOperation(client, {
      userId,
      actionType: 'update',
      objectType: 'customer_order',
      objectId: id,
      oldValue: pickupDto(current),
      newValue: dto,
    })
    return dto
  })
}

export async function deleteCustomerOrder(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    const currentResult = await client.query<ActualPickupRow>(
      "select * from actual_pickups where id = $1 and status <> 'deleted' for update",
      [id],
    )
    const current = currentResult.rows[0]
    if (!current) notFound('客户订单不存在')
    const row = await client.query<ActualPickupRow>(
      `update actual_pickups
       set status = 'deleted',
           cancelled_by = $2,
           cancelled_at = now()
       where id = $1
       returning *`,
      [id, userId ?? null],
    )
    const deleted = row.rows[0]
    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'customer_order',
      objectId: id,
      oldValue: pickupDto(current),
      newValue: { ...pickupDto(deleted), deleted: true },
    })
    return { id, deleted: true }
  })
}

export async function deleteCustomerOrders(pool: Queryable, userId: string | undefined, ids: string[]) {
  return withTransaction(pool, async (client) => {
    const rows = []
    for (const id of ids) {
      rows.push(await deleteCustomerOrder(client, userId, id))
    }
    return { deletedCount: rows.length, rows }
  })
}

export async function cancelActualPickup(pool: Queryable, userId: string | undefined, id: string) {
  const row = await pool.query<ActualPickupRow>('select * from actual_pickups where id = $1', [id])
  const current = row.rows[0]
  if (!current) notFound('客户订单不存在')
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
    objectType: 'customer_order',
    objectId: id,
    oldValue: current,
    newValue: { id, status: 'cancelled' },
  })
  return { id, cancelled: true }
}
