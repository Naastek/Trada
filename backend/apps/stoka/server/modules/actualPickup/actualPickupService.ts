import { dateOnly, daysBetween, stokaBusinessDate } from '../../shared/dates.js'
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
import { captureFolioBusinessSnapshot, folioBusinessSnapshotFields, reselectFolioBusinessSnapshot } from '../masterData/folioBusinessSnapshotService.js'
import { enrichProductsWithCoreFolio } from '../masterData/coreFolioCatalog.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { getCalculationFreshness } from '../calculation/calculationFreshness.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { effectiveWarehouseNetOutboundQty, loadPactaOrdersForStoka } from './pactaOrderReader.js'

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
  arrival_date: unknown
  qty_ton: string
  box_qty: number
  status: string
  source: string
  created_by: string | null
  created_at: unknown
  cancelled_by: string | null
  cancelled_at: unknown
  remark: string | null
  coverage_shortage_qty_ton?: string | null
}

// PostgreSQL DATE is a calendar day. Return it before pg can decode it as local midnight.
function pickupColumns(prefix = '') {
  const columns = [
    'id', 'customer_id', 'warehouse_id', 'product_id', 'qty_ton', 'box_qty',
    'status', 'source', 'created_by', 'created_at',
    'cancelled_by', 'cancelled_at', 'remark',
  ]
  return `${columns.map(column => prefix + column).join(', ')},
    to_char(${prefix}arrival_date, 'YYYY-MM-DD') as arrival_date`
}

type ResolvedPickupInput = {
  customerId: string
  productId: string
  warehouseId: string
  arrivalDate: string | null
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

async function getProduct(pool: Queryable, productId: string): Promise<ProductRow> {
  const result = await pool.query<ProductRow>(
    "select id, box_weight_kg, package_unit from products where id = $1 and status = 'active' for share",
    [productId],
  )
  const product = result.rows[0]
  if (!product) {
    badRequest('产品已停用')
  }
  const [enriched] = await enrichProductsWithCoreFolio(pool, [product as unknown as Record<string, unknown>])
  return (enriched as unknown as ProductRow) ?? product
}

function pickupDto(row: ActualPickupRow, coverageKnown?: boolean) {
  const arrivalDate = row.arrival_date == null ? null : dateOnly(row.arrival_date)
  const coverageShortageQtyTon = coverageKnown
    ? toFixedTon(toNumber(row.coverage_shortage_qty_ton))
    : null
  return {
    id: row.id,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    arrivalDate,
    qtyTon: toFixedTon(toNumber(row.qty_ton)),
    boxQty: Number(row.box_qty),
    status: row.status,
    isExpired: row.status === 'posted' && arrivalDate !== null && arrivalDate < stokaBusinessDate(),
    ...(coverageKnown === undefined ? {} : { coverageKnown }),
    coverageShortageQtyTon,
    hasCoverageRisk: coverageKnown === true && toNumber(coverageShortageQtyTon) > 0,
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
  const warehouseId = String(input.warehouseId ?? input.mappedWarehouseId ?? '')
  const productId = String(input.productId ?? '')
  const arrivalDate = input.arrivalDate == null ? null : requiredDate(input.arrivalDate, '到货日期')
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
    arrivalDate,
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

export async function createCustomerOrder(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  return withTransaction(pool, async (client) => {
    const resolved = await resolvePickupInput(client, input)
    await lockPickupBucket(client, resolved)
    const id = String(input.id || createId('PICKUP'))
    const row = await client.query<ActualPickupRow>(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, arrival_date, qty_ton, box_qty, status, source, created_by, remark)
       values ($1, $2, $3, $4, $5, $6, $7, 'posted', $8, $9, $10)
       returning ${pickupColumns()}`,
      [
        id,
        resolved.customerId,
        resolved.warehouseId,
        resolved.productId,
        resolved.arrivalDate,
        toFixedTon(resolved.qtyTon),
        resolved.boxQty,
        String(input.source ?? 'manual'),
        userId ?? null,
        optionalText(input.remark),
      ],
    )
    const dto = pickupDto(row.rows[0])
    await captureFolioBusinessSnapshot(client, { sourceTable: 'actual_pickups', sourceRecordId: id, actorId: userId, customerId: resolved.customerId, productId: resolved.productId, warehouseId: resolved.warehouseId })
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

  const scopedCustomerIds = filters.customerId
    ? [String(filters.customerId)]
    : Array.isArray(filters.customerIds) && filters.customerIds.length > 0
      ? filters.customerIds.map((v) => String(v)).filter(Boolean)
      : undefined
  const pactaResult = await loadPactaOrdersForStoka(pool, {
    customerIds: scopedCustomerIds,
    warehouseIds: filters.warehouseId ? [String(filters.warehouseId)] : undefined,
    productIds: filters.productId ? [String(filters.productId)] : undefined,
  })
  if (pactaResult.active) {
    const alertMap = new Map<string, number>()
    if (calculationDate) {
      const alertRows = (
        await pool.query<{
          customer_id: string
          warehouse_id: string
          product_id: string
          affected_date: unknown
          coverage_shortage_qty_ton: string
        }>(
          `select customer_id, warehouse_id, product_id,
                  to_char(affected_date, 'YYYY-MM-DD') as affected_date,
                  sum(affected_qty_ton) as coverage_shortage_qty_ton
           from alerts
           where alert_type = 'order_coverage_shortage' and status = 'open' and plan_model = $1
           group by customer_id, warehouse_id, product_id, affected_date`,
          [planModel],
        )
      ).rows
      for (const a of alertRows) {
        if (a.affected_date != null) {
          alertMap.set(
            `${a.customer_id}::${a.warehouse_id}::${a.product_id}::${dateOnly(a.affected_date)}`,
            toNumber(a.coverage_shortage_qty_ton),
          )
        }
      }
    }
    const today = stokaBusinessDate()
    return pactaResult.orders.map((order) => {
      const arrivalDate = order.arrivalDate
      const deductionDate = order.warehouseDeductionDate ?? arrivalDate
      const daysFromCalculation = calculationDate && deductionDate != null
        ? daysBetween(calculationDate, deductionDate)
        : null
      const coverageKnown = daysFromCalculation !== null
        && coverageLeadDays !== null
        && daysFromCalculation >= 0
        && daysFromCalculation <= coverageLeadDays
      const alertKey = deductionDate
        ? `${order.customerId}::${order.warehouseId}::${order.productId}::${deductionDate}`
        : null
      const shortageNum = alertKey ? alertMap.get(alertKey) ?? 0 : 0
      const coverageShortageQtyTon = coverageKnown ? toFixedTon(shortageNum) : null
      return {
        id: order.id,
        batchCode: order.batchCode,
        customerId: order.customerId,
        warehouseId: order.warehouseId,
        productId: order.productId,
        orderDate: order.orderDate,
        pickupDate: order.pickupDate,
        shippingDate: order.shippingDate,
        arrivalDate,
        warehouseDeductionDate: order.warehouseDeductionDate,
        actualReceivedDate: order.actualReceivedDate,
        pickupStatus: order.pickupStatus,
        receiptStatus: order.receiptStatus,
        attributionStatus: order.attributionStatus,
        qtyTon: toFixedTon(order.outboundQtyTon),
        boxQty: order.outboundBoxQty,
        orderedBoxQty: order.orderedBoxQty,
        orderedQtyTon: toFixedTon(order.orderedQtyTon),
        outboundBoxQty: order.outboundBoxQty,
        outboundQtyTon: toFixedTon(order.outboundQtyTon),
        receivedBoxQty: order.receivedBoxQty,
        receivedQtyTon: order.receivedQtyTon == null ? null : toFixedTon(order.receivedQtyTon),
        shipToLocationName: order.shipToLocationName,
        destinationCity: order.destinationCity,
        saleContracts: order.saleContracts,
        status: 'posted',
        isExpired: arrivalDate !== null && arrivalDate < today,
        coverageKnown,
        coverageShortageQtyTon,
        hasCoverageRisk: coverageKnown && shortageNum > 0,
        source: 'pacta',
        createdBy: null,
        createdAt: order.createdAt,
        cancelledBy: null,
        cancelledAt: null,
        remark: order.remark,
        folioSnapshot: null,
      }
    })
  }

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
    `select ${pickupColumns('ap.')}, alert.coverage_shortage_qty_ton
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
      and alert.affected_date = ap.arrival_date
     where ${clauses.join(' and ')}
     order by ap.arrival_date desc nulls last, ap.created_at desc`,
    params,
  )
  const snapshots = await folioBusinessSnapshotFields(pool, 'actual_pickups', result.rows.map((row) => row.id))
  return result.rows.map((row) => {
    const daysFromCalculation = calculationDate && row.arrival_date != null
      ? daysBetween(calculationDate, dateOnly(row.arrival_date))
      : null
    const coverageKnown = daysFromCalculation !== null
      && coverageLeadDays !== null
      && row.status === 'posted'
      && daysFromCalculation >= 0
      && daysFromCalculation <= coverageLeadDays
    return { ...pickupDto(row, coverageKnown), folioSnapshot: snapshots.get(row.id) ?? null }
  })
}

export type OrderCoverageOrderInput = {
  id: string
  customerId: string
  warehouseId: string
  productId: string
  arrivalDate: string
  warehouseDeductionDate?: string
  pickupStatus?: 'pending_pickup' | 'picked_up'
  quantityTon: number
  boxQty?: number
  customerName?: string
  source?: string
  remark?: string | null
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

export async function listOrderCoverageOrders(
  pool: Queryable,
  options: OrderCoverageInputOptions,
): Promise<OrderCoverageOrderInput[]> {
  const pactaResult = await loadPactaOrdersForStoka(pool, {
    customerIds: options.customerIds,
    warehouseIds: options.warehouseIds,
    productIds: options.productIds,
    activeMasterDataOnly: true,
    requireSupplyBinding: true,
  })
  if (pactaResult.active) {
    const matched: OrderCoverageOrderInput[] = []
    for (const order of pactaResult.orders) {
      const baseDeductionDate = order.warehouseDeductionDate ?? order.arrivalDate
      if (!baseDeductionDate) continue
      let effectiveDeductionDate = baseDeductionDate
      if (order.pickupStatus === 'pending_pickup') {
        if (baseDeductionDate < options.today) {
          // Overdue unpicked orders are future demand (never replayed in a closed historical window).
          if (options.to) continue
          effectiveDeductionDate = options.today
        }
      } else {
        if (baseDeductionDate < options.today) continue
      }
      if (options.to && effectiveDeductionDate > options.to) continue
      matched.push({
        id: order.id,
        customerId: order.customerId,
        warehouseId: order.warehouseId,
        productId: order.productId,
        arrivalDate: order.arrivalDate ?? effectiveDeductionDate,
        warehouseDeductionDate: effectiveDeductionDate,
        pickupStatus: order.pickupStatus,
        quantityTon: effectiveWarehouseNetOutboundQty(order).qtyTon,
        boxQty: effectiveWarehouseNetOutboundQty(order).boxQty,
        customerName: order.customerName,
        source: 'pacta',
        remark: order.remark,
      })
    }
    return matched.sort(
      (a, b) =>
        (a.warehouseDeductionDate ?? a.arrivalDate).localeCompare(b.warehouseDeductionDate ?? b.arrivalDate) ||
        a.id.localeCompare(b.id),
    )
  }

  const params: unknown[] = [options.today]
  const clauses = ["ap.status = 'posted'", 'ap.arrival_date >= $1']
  if (options.to) {
    params.push(options.to)
    clauses.push(`ap.arrival_date <= $${params.length}`)
  }
  addCoverageListFilter(params, clauses, 'ap.customer_id', options.customerIds)
  addCoverageListFilter(params, clauses, 'ap.warehouse_id', options.warehouseIds)
  addCoverageListFilter(params, clauses, 'ap.product_id', options.productIds)
  const result = await pool.query<{
    id: string
    customer_id: string
    warehouse_id: string
    product_id: string
    arrival_date: unknown
    qty_ton: string
  }>(
    `select ap.id, ap.customer_id, ap.warehouse_id, ap.product_id,
            to_char(ap.arrival_date, 'YYYY-MM-DD') as arrival_date, ap.qty_ton
     from actual_pickups ap
     join customers c on c.id = ap.customer_id
     join products p on p.id = ap.product_id and p.status = 'active'
     join warehouses w on w.id = ap.warehouse_id and w.status = 'active'
     join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
     where ${clauses.join(' and ')}
     order by ap.arrival_date, ap.id`,
    params,
  )
  return result.rows.map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    arrivalDate: dateOnly(row.arrival_date),
    quantityTon: toNumber(row.qty_ton),
  }))
}

export async function listOrderCoverageInputs(pool: Queryable, options: OrderCoverageInputOptions) {
  const orders = await listOrderCoverageOrders(pool, options)
  return { orders }
}

export async function updateCustomerOrder(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  return withTransaction(pool, async (client) => {
    const currentResult = await client.query<ActualPickupRow>(
      `select ${pickupColumns()} from actual_pickups ap where id = $1 and status <> 'deleted' for update`,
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
      arrivalDate: input.arrivalDate === undefined ? current.arrival_date : input.arrivalDate,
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
           arrival_date = $5,
           qty_ton = $6,
           box_qty = $7,
           status = 'posted',
           cancelled_by = null,
           cancelled_at = null,
           remark = $8,
           source = $9
       where id = $1
       returning ${pickupColumns()}`,
      [
        id,
        resolved.customerId,
        resolved.warehouseId,
        resolved.productId,
        resolved.arrivalDate,
        toFixedTon(resolved.qtyTon),
        resolved.boxQty,
        optionalText(input.remark ?? current.remark),
        String(input.source ?? current.source),
      ],
    )
    await reselectFolioBusinessSnapshot(client, { sourceTable: 'actual_pickups', sourceRecordId: id, actorId: userId, customerId: resolved.customerId, productId: resolved.productId, warehouseId: resolved.warehouseId }, { customerId: current.customer_id, productId: current.product_id, warehouseId: current.warehouse_id })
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
      `select ${pickupColumns()} from actual_pickups ap where id = $1 and status <> 'deleted' for update`,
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
       returning ${pickupColumns()}`,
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
  const row = await pool.query<ActualPickupRow>(`select ${pickupColumns()} from actual_pickups ap where id = $1`, [id])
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
