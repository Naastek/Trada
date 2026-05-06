import { addDays, dateOnly, daysBetween, isDateOnly } from '../../shared/dates'
import { badRequest, notFound } from '../../shared/errors'
import { createId } from '../../shared/ids'
import { toFixedTon, toNumber } from '../../shared/numbers'
import {
  boxQtyToTon,
  ceilBufferedBoxes,
  nonNegativePercent,
  positiveTon,
  tonMillis,
  tonToBoxQty,
} from '../../shared/quantity'
import type { Queryable, TransactionCapable } from '../../shared/types'
import {
  assertCustomerOwnsDc,
  assertCustomerProductBinding,
  assertProductActive,
  resolveActiveWarehouseRoute,
} from '../masterData/masterDataService'
import { logOperation } from '../operationLog/operationLogService'
import { getParameterNumber } from '../parameters/parameterService'

type ProductRow = {
  id: string
  box_conversion_rate: string
}

type CustomerPlanRow = {
  id: string
  customer_id: string
  product_id: string
  plan_start_date: unknown
  plan_end_date: unknown
  total_qty_ton: string
  total_box_qty: number
  planning_buffer_pct: string
  total_buffered_qty_ton: string
  total_buffer_extra_qty_ton: string
  source: string
  status: string
  created_by: string | null
  created_at: unknown
  updated_at: unknown
}

type CustomerPlanSplitRow = {
  id: string
  plan_id: string
  customer_id: string
  dc_id: string
  warehouse_id: string
  product_id: string
  split_qty_ton: string
  split_box_qty: number
  buffered_qty_ton: string
  buffered_box_qty: number
  buffer_extra_qty_ton: string
}

export type CustomerPlanDemandRow = {
  customer_id: string
  dc_id: string
  product_id: string
  demand_date: string
  quantity_ton: string
  source_tier: string
  source_demand_id: string
  source_demand_ids: string[]
  safety_stock_ratio: string
  customer_name?: string
  dc_name?: string
  product_name?: string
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

function splitInputRows(input: Record<string, unknown>): Array<Record<string, unknown>> {
  const splits = Array.isArray(input.splits) ? input.splits : []
  if (splits.length === 0) {
    badRequest('请至少填写一个 DC 拆分')
  }
  return splits.map((split) => split as Record<string, unknown>)
}

function planDto(row: CustomerPlanRow, splits: CustomerPlanSplitRow[]) {
  return {
    id: row.id,
    customerId: row.customer_id,
    productId: row.product_id,
    planStartDate: dateOnly(row.plan_start_date),
    planEndDate: dateOnly(row.plan_end_date),
    totalQtyTon: toFixedTon(toNumber(row.total_qty_ton)),
    totalBoxQty: Number(row.total_box_qty),
    planningBufferPct: Number(row.planning_buffer_pct).toFixed(2),
    totalBufferedQtyTon: toFixedTon(toNumber(row.total_buffered_qty_ton)),
    totalBufferExtraQtyTon: toFixedTon(toNumber(row.total_buffer_extra_qty_ton)),
    source: row.source,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    splits: splits.map((split) => ({
      id: split.id,
      planId: split.plan_id,
      customerId: split.customer_id,
      dcId: split.dc_id,
      productId: split.product_id,
      mappedWarehouseId: split.warehouse_id,
      warehouseId: split.warehouse_id,
      splitQtyTon: toFixedTon(toNumber(split.split_qty_ton)),
      splitBoxQty: Number(split.split_box_qty),
      bufferedQtyTon: toFixedTon(toNumber(split.buffered_qty_ton)),
      bufferedBoxQty: Number(split.buffered_box_qty),
      bufferExtraQtyTon: toFixedTon(toNumber(split.buffer_extra_qty_ton)),
    })),
  }
}

export async function createCustomerPlan(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  return withTransaction(pool, async (client) => {
    const id = String(input.id || createId('PLAN'))
    const customerId = String(input.customerId ?? '')
    const productId = String(input.productId ?? '')
    const planStartDate = requiredDate(input.planStartDate, '计划开始日期')
    const planEndDate = requiredDate(input.planEndDate, '计划结束日期')
    if (daysBetween(planStartDate, planEndDate) < 0) {
      badRequest('计划结束日期不能早于开始日期')
    }

    await assertProductActive(client, productId)
    await assertCustomerProductBinding(client, customerId, productId)
    const product = await getProduct(client, productId)
    const totalQtyTon = positiveTon(input.totalQtyTon, '计划总量')
    const totalBoxQty = tonToBoxQty(totalQtyTon, product, '计划总量')
    const planningBufferPct = nonNegativePercent(
      input.planningBufferPct,
      await getParameterNumber(client, 'planning_buffer_pct', 120),
      '计划放大比例',
    )

    const preparedSplits = []
    let splitMillis = 0
    let totalBufferedQtyTon = 0
    for (const split of splitInputRows(input)) {
      const dcId = String(split.dcId ?? '')
      await assertCustomerOwnsDc(client, customerId, dcId)
      const route = await resolveActiveWarehouseRoute(client, customerId, dcId)
      const splitQtyTon = positiveTon(split.splitQtyTon, 'DC 拆分量')
      const splitBoxQty = tonToBoxQty(splitQtyTon, product, 'DC 拆分量')
      const bufferedBoxQty = ceilBufferedBoxes(splitBoxQty, planningBufferPct)
      const bufferedQtyTon = boxQtyToTon(bufferedBoxQty, product)
      const bufferExtraQtyTon = Number(toFixedTon(bufferedQtyTon - splitQtyTon))
      splitMillis += tonMillis(splitQtyTon)
      totalBufferedQtyTon += bufferedQtyTon
      preparedSplits.push({
        id: String(split.id || createId('PLAN-SPLIT')),
        customerId,
        dcId,
        warehouseId: route.warehouseId,
        productId,
        splitQtyTon: toFixedTon(splitQtyTon),
        splitBoxQty,
        bufferedQtyTon: toFixedTon(bufferedQtyTon),
        bufferedBoxQty,
        bufferExtraQtyTon: toFixedTon(bufferExtraQtyTon),
      })
    }
    if (splitMillis !== tonMillis(totalQtyTon)) {
      badRequest('DC 拆分总量必须完全等于计划总量')
    }

    const payload = {
      id,
      customerId,
      productId,
      planStartDate,
      planEndDate,
      totalQtyTon: toFixedTon(totalQtyTon),
      totalBoxQty,
      planningBufferPct: planningBufferPct.toFixed(2),
      totalBufferedQtyTon: toFixedTon(totalBufferedQtyTon),
      totalBufferExtraQtyTon: toFixedTon(totalBufferedQtyTon - totalQtyTon),
      source: String(input.source ?? 'manual'),
      status: String(input.status ?? 'active'),
    }
    const inserted = await client.query<CustomerPlanRow>(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton,
         total_box_qty, planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton,
         source, status, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       returning *`,
      [
        payload.id,
        payload.customerId,
        payload.productId,
        payload.planStartDate,
        payload.planEndDate,
        payload.totalQtyTon,
        payload.totalBoxQty,
        payload.planningBufferPct,
        payload.totalBufferedQtyTon,
        payload.totalBufferExtraQtyTon,
        payload.source,
        payload.status,
        userId ?? null,
      ],
    )
    const splitRows: CustomerPlanSplitRow[] = []
    for (const split of preparedSplits) {
      const insertedSplit = await client.query<CustomerPlanSplitRow>(
        `insert into customer_plan_splits
          (id, plan_id, customer_id, dc_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
           buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         returning *`,
        [
          split.id,
          payload.id,
          split.customerId,
          split.dcId,
          split.warehouseId,
          split.productId,
          split.splitQtyTon,
          split.splitBoxQty,
          split.bufferedQtyTon,
          split.bufferedBoxQty,
          split.bufferExtraQtyTon,
        ],
      )
      splitRows.push(insertedSplit.rows[0])
    }

    const dto = planDto(inserted.rows[0], splitRows)
    await logOperation(client, {
      userId,
      actionType: 'create',
      objectType: 'customer_plan',
      objectId: payload.id,
      newValue: dto,
    })
    return dto
  })
}

export async function listCustomerPlans(pool: Queryable, filters: Record<string, unknown>) {
  const clauses = ["p.status <> 'deleted'"]
  const params: unknown[] = []
  for (const [field, column] of [
    ['customerId', 'p.customer_id'],
    ['productId', 'p.product_id'],
  ] as const) {
    if (filters[field]) {
      params.push(String(filters[field]))
      clauses.push(`${column} = $${params.length}`)
    }
  }
  const plans = await pool.query<CustomerPlanRow>(
    `select p.*
     from customer_plans p
     where ${clauses.join(' and ')}
     order by p.plan_start_date desc, p.created_at desc`,
    params,
  )
  if (plans.rows.length === 0) return []
  const splitResult = await pool.query<CustomerPlanSplitRow>(
    `select *
     from customer_plan_splits
     where plan_id = any($1)
     order by plan_id, dc_id`,
    [plans.rows.map((row) => row.id)],
  )
  const splitsByPlan = new Map<string, CustomerPlanSplitRow[]>()
  for (const split of splitResult.rows) {
    const rows = splitsByPlan.get(split.plan_id) ?? []
    rows.push(split)
    splitsByPlan.set(split.plan_id, rows)
  }
  return plans.rows.map((row) => planDto(row, splitsByPlan.get(row.id) ?? []))
}

export async function listCustomerPlanDemandRows(
  pool: Queryable,
  filters: { customerId?: unknown; dcId?: unknown; productId?: unknown; date?: unknown; validOnly?: boolean } = {},
): Promise<CustomerPlanDemandRow[]> {
  const clauses = ["p.status = 'active'"]
  const params: unknown[] = []
  const addFilter = (column: string, value: unknown) => {
    if (typeof value !== 'string' || value.length === 0) return
    params.push(value)
    clauses.push(`${column} = $${params.length}`)
  }
  addFilter('s.customer_id', filters.customerId)
  addFilter('s.dc_id', filters.dcId)
  addFilter('s.product_id', filters.productId)
  if (filters.validOnly) {
    clauses.push(
      'c.id is not null',
      "dc.id is not null and dc.status = 'active'",
      "product.id is not null and product.status = 'active'",
      'pcb.id is not null',
    )
  }
  const result = await pool.query<{
    split_id: string
    customer_id: string
    dc_id: string
    product_id: string
    plan_start_date: unknown
    plan_end_date: unknown
    buffered_qty_ton: string
    customer_name?: string
    dc_name?: string
    product_name?: string
  }>(
    `select s.id as split_id,
            s.customer_id,
            s.dc_id,
            s.product_id,
            p.plan_start_date,
            p.plan_end_date,
            s.buffered_qty_ton,
            c.customer_name,
            dc.dc_name,
            product.product_name
     from customer_plan_splits s
     join customer_plans p on p.id = s.plan_id
     left join products product on product.id = s.product_id
     left join customers c on c.id = s.customer_id
     left join customer_dcs dc on dc.id = s.dc_id and dc.customer_id = s.customer_id
     left join product_customer_bindings pcb on pcb.customer_id = s.customer_id and pcb.product_id = s.product_id
     where ${clauses.join(' and ')}
     order by p.plan_start_date, s.customer_id, s.dc_id, s.product_id`,
    params,
  )

  const rows: CustomerPlanDemandRow[] = []
  for (const row of result.rows) {
    const start = dateOnly(row.plan_start_date)
    const end = dateOnly(row.plan_end_date)
    const totalDays = Math.max(daysBetween(start, end) + 1, 1)
    const dailyQty = toNumber(row.buffered_qty_ton) / totalDays
    for (let index = 0; index < totalDays; index += 1) {
      const demandDate = addDays(start, index)
      rows.push({
        customer_id: row.customer_id,
        dc_id: row.dc_id,
        product_id: row.product_id,
        demand_date: demandDate,
        quantity_ton: toFixedTon(dailyQty),
        source_tier: 'customer_plan',
        source_demand_id: `${row.split_id}:${demandDate}`,
        source_demand_ids: [row.split_id],
        safety_stock_ratio: '0',
        customer_name: row.customer_name,
        dc_name: row.dc_name,
        product_name: row.product_name,
      })
    }
  }

  return typeof filters.date === 'string' && filters.date
    ? rows.filter((row) => row.demand_date === filters.date)
    : rows
}

export async function deleteCustomerPlan(pool: Queryable, userId: string | undefined, id: string) {
  const result = await pool.query<CustomerPlanRow>('select * from customer_plans where id = $1', [id])
  const row = result.rows[0]
  if (!row) notFound('客户计划不存在')
  await pool.query(
    `update customer_plans
     set status = 'deleted',
         updated_at = now()
     where id = $1`,
    [id],
  )
  await logOperation(pool, {
    userId,
    actionType: 'delete',
    objectType: 'customer_plan',
    objectId: id,
    oldValue: row,
    newValue: { id, deleted: true },
  })
  return { id, deleted: true }
}
