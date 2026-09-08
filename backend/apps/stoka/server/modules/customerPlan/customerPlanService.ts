import { addDays, dateOnly, daysBetween, endOfIsoWeek, startOfIsoWeek, today as currentDate } from '../../shared/dates.js'
import { badRequest, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { listOrderCoverageHorizons, orderCoverageBucketKey } from '../actualPickup/actualPickupService.js'
import {
  assertCustomerProductBinding,
  assertProductActive,
  assertWarehouseActive,
} from '../masterData/masterDataService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { nonNegativeNumeric12Scale3, planningBufferPercent, positiveNumeric12Scale3, requiredCalendarDate } from '../shared/inputValidation.js'
import { allocateRoundedProductQuantities, resolveProductQuantity } from '../shared/productQuantity.js'
import { assertExpectedProductPackaging } from '../shared/productPackaging.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { planPackageShareInRange } from './planPackageSchedule.js'
import { effectivePlanAmplification, loadEffectivePlanAmplifications } from './personalPlanView.js'

const postgresInt32Maximum = 2_147_483_647

export function assertPlanRevisionCanAdvance(revision: number) {
  if (!Number.isInteger(revision) || revision < 0 || revision >= postgresInt32Maximum) {
    badRequest('计划版本已达到安全上限，无法继续修改；请联系管理员处理。')
  }
}

type ProductRow = {
  id: string
  box_weight_kg: string
  package_unit?: string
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
  amplification_pct: string
  amplification_revision: number
  package_weight_kg?: string
  total_buffered_qty_ton: string
  total_buffer_extra_qty_ton: string
  source: string
  status: string
  feishu_record_id: string | null
  created_by: string | null
  created_at: unknown
  updated_at: unknown
}

type CustomerPlanSplitRow = {
  id: string
  plan_id: string
  customer_id: string
  warehouse_id: string
  product_id: string
  split_qty_ton: string
  split_box_qty: number
  buffered_qty_ton: string
  buffered_box_qty: number
  buffer_extra_qty_ton: string
}

type PreparedCustomerPlanSplit = {
  id: string
  customerId: string
  warehouseId: string
  productId: string
  splitQtyTon: string
  splitBoxQty: number
  bufferedQtyTon: string
  bufferedBoxQty: number
  bufferExtraQtyTon: string
}

type PreparedCustomerPlan = {
  payload: {
    id: string
    customerId: string
    productId: string
    planStartDate: string
    planEndDate: string
    totalQtyTon: string
    totalBoxQty: number
    planningBufferPct: string
    totalBufferedQtyTon: string
    totalBufferExtraQtyTon: string
    source: string
    status: string
    feishuRecordId: string | null
  }
  splits: PreparedCustomerPlanSplit[]
}

type CustomerPlanDefaults = {
  id?: string
  customerId?: string
  productId?: string
  planStartDate?: unknown
  planEndDate?: unknown
  totalQtyTon?: unknown
  totalBoxQty?: unknown
  source?: string
  status?: string
  feishuRecordId?: string | null
  expectedPackageUnit?: unknown
  expectedPackageWeightKg?: unknown
  splits?: Array<Record<string, unknown>>
}

export type CustomerPlanDemandRow = {
  customer_id: string
  warehouse_id: string
  product_id: string
  demand_date: string
  quantity_ton: string
  source_tier: string
  source_demand_id: string
  source_demand_ids: string[]
  safety_stock_ratio: string
  customer_name?: string
  warehouse_name?: string
  product_name?: string
}

export const PLAN_MODELS = ['iso_week_linear', 'daily_linear'] as const
export type PlanModel = typeof PLAN_MODELS[number]
export const DEFAULT_PLAN_MODEL: PlanModel = 'iso_week_linear'
export const PLAN_MODEL_LABELS: Record<PlanModel, string> = {
  iso_week_linear: '周线性',
  daily_linear: '日线性',
}

export function parsePlanModel(value: unknown): PlanModel {
  return PLAN_MODELS.includes(value as PlanModel) ? value as PlanModel : DEFAULT_PLAN_MODEL
}

export function planModelLabel(value: unknown) {
  return PLAN_MODEL_LABELS[parsePlanModel(value)]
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

function ceilBufferedBoxesExact(splitBoxQty: number, planningBufferPct: string): number {
  const [integer, fraction = ''] = planningBufferPct.split('.')
  const percentHundredths = BigInt(integer) * 100n + BigInt(fraction.padEnd(2, '0'))
  const numerator = BigInt(splitBoxQty) * percentHundredths
  const boxes = (numerator + 9_999n) / 10_000n
  if (boxes > BigInt(postgresInt32Maximum)) {
    badRequest(`放大后箱数不能超过 ${postgresInt32Maximum}`)
  }
  return Number(boxes)
}

function scale3FromMillis(value: number, label: string): string {
  const normalized = `${Math.trunc(value / 1000)}.${String(value % 1000).padStart(3, '0')}`
  return nonNegativeNumeric12Scale3(normalized, label)
}

function scale3Millis(value: string): number {
  const [integer, fraction = ''] = value.split('.')
  return Number(integer) * 1000 + Number(fraction.padEnd(3, '0'))
}

function splitInputRows(input: Record<string, unknown>): Array<Record<string, unknown>> {
  const splits = Array.isArray(input.splits) ? input.splits : []
  if (splits.length === 0) {
    badRequest('请至少填写一个大仓拆分')
  }
  return splits.map((split) => split as Record<string, unknown>)
}

async function prepareCustomerPlanInput(
  pool: Queryable,
  input: Record<string, unknown>,
  defaults: CustomerPlanDefaults = {},
): Promise<PreparedCustomerPlan> {
  const id = String(input.id ?? defaults.id ?? createId('PLAN'))
  const customerId = String(input.customerId ?? defaults.customerId ?? '')
  const productId = String(input.productId ?? defaults.productId ?? '')
  const planStartDate = requiredCalendarDate(input.planStartDate ?? defaults.planStartDate, '计划开始日期')
  const planEndDate = requiredCalendarDate(input.planEndDate ?? defaults.planEndDate, '计划结束日期')
  if (daysBetween(planStartDate, planEndDate) < 0) {
    badRequest('计划结束日期不能早于开始日期')
  }

  await assertProductActive(pool, productId)
  await assertCustomerProductBinding(pool, customerId, productId)
  const product = await getProduct(pool, productId)
  assertExpectedProductPackaging(input, product)
  const totalQtyInput = input.totalBoxQty !== undefined && input.totalQtyTon === undefined
    ? undefined
    : input.totalQtyTon ?? defaults.totalQtyTon
  const totalQuantity = resolveProductQuantity({
    qtyTon: totalQtyInput,
    boxQty: input.totalBoxQty ?? (input.totalQtyTon === undefined ? defaults.totalBoxQty : undefined),
  }, product, '计划总量', '计划总箱数', { allowZero: true })
  const allowZeroPlan = totalQuantity.boxQty === 0
  if (input.planningBufferPct !== undefined && planningBufferPercent(input.planningBufferPct, '计划比例') !== '100.00') {
    badRequest('旧预留库存比例已停用，请使用右上角计划放大；保存计划仅接受 100%')
  }
  const planningBufferPct = '100.00'

  const splitInput = Array.isArray(input.splits) ? input : { ...input, splits: defaults.splits ?? [] }
  const splitDrafts: Array<{
    id: string
    customerId: string
    warehouseId: string
    productId: string
    boxQty: number
    requestedQtyTon: string | null
  }> = []
  for (const split of splitInputRows(splitInput)) {
    const warehouseId = String(split.warehouseId ?? split.mappedWarehouseId ?? '')
    await assertWarehouseActive(pool, warehouseId)
    const requestedQtyTon = split.splitQtyTon === undefined || split.splitQtyTon === null || split.splitQtyTon === ''
      ? null
      : (allowZeroPlan ? nonNegativeNumeric12Scale3 : positiveNumeric12Scale3)(split.splitQtyTon, '大仓拆分量')
    const resolvedForBoxes = split.splitBoxQty === undefined || split.splitBoxQty === null || split.splitBoxQty === ''
      ? resolveProductQuantity({ qtyTon: requestedQtyTon }, product, '大仓拆分量', '大仓拆分箱数', { allowZero: allowZeroPlan })
      : resolveProductQuantity({ boxQty: split.splitBoxQty }, product, '大仓拆分量', '大仓拆分箱数', { allowZero: allowZeroPlan })
    splitDrafts.push({
      id: String(split.id || createId('PLAN-SPLIT')),
      customerId,
      warehouseId,
      productId,
      boxQty: resolvedForBoxes.boxQty,
      requestedQtyTon,
    })
  }
  const splitBoxTotal = splitDrafts.reduce((sum, split) => sum + split.boxQty, 0)
  if (splitBoxTotal !== totalQuantity.boxQty) {
    badRequest('计划总箱数必须等于大仓拆分箱数合计')
  }
  const splitQuantities = allocateRoundedProductQuantities(
    splitDrafts.map((split) => split.boxQty),
    product,
    '大仓拆分量',
    '大仓拆分箱数',
    { allowZero: allowZeroPlan },
  )
  splitDrafts.forEach((split, index) => {
    if (split.requestedQtyTon !== null && split.requestedQtyTon !== splitQuantities[index].qtyTon) {
      badRequest('大仓拆分量与箱数分配结果不一致')
    }
  })
  const bufferedBoxQuantities = splitQuantities.map((split) => ceilBufferedBoxesExact(split.boxQty, planningBufferPct))
  const bufferedQuantities = allocateRoundedProductQuantities(
    bufferedBoxQuantities,
    product,
    '放大后数量',
    '放大后箱数',
    { allowZero: allowZeroPlan },
  )
  const preparedSplits: PreparedCustomerPlanSplit[] = splitDrafts.map((split, index) => {
    const splitQuantity = splitQuantities[index]
    const bufferedQuantity = bufferedQuantities[index]
    const splitQuantityMillis = scale3Millis(splitQuantity.qtyTon)
    const bufferedQuantityMillis = scale3Millis(bufferedQuantity.qtyTon)
    return {
      id: split.id,
      customerId: split.customerId,
      warehouseId: split.warehouseId,
      productId: split.productId,
      splitQtyTon: splitQuantity.qtyTon,
      splitBoxQty: splitQuantity.boxQty,
      bufferedQtyTon: bufferedQuantity.qtyTon,
      bufferedBoxQty: bufferedQuantity.boxQty,
      bufferExtraQtyTon: scale3FromMillis(bufferedQuantityMillis - splitQuantityMillis, '放大增量'),
    }
  })
  const splitMillis = splitQuantities.reduce((sum, split) => sum + scale3Millis(split.qtyTon), 0)
  const totalBufferedMillis = bufferedQuantities.reduce((sum, split) => sum + scale3Millis(split.qtyTon), 0)
  const totalMillis = scale3Millis(totalQuantity.qtyTon)
  if (splitMillis !== totalMillis) {
    badRequest('大仓拆分总量必须完全等于计划总量')
  }

  return {
    payload: {
      id,
      customerId,
      productId,
      planStartDate,
      planEndDate,
      totalQtyTon: totalQuantity.qtyTon,
      totalBoxQty: totalQuantity.boxQty,
      planningBufferPct,
      totalBufferedQtyTon: scale3FromMillis(totalBufferedMillis, '放大后总量'),
      totalBufferExtraQtyTon: scale3FromMillis(totalBufferedMillis - totalMillis, '放大总增量'),
      source: String(input.source ?? defaults.source ?? 'manual'),
      status: String(input.status ?? defaults.status ?? 'active'),
      feishuRecordId: optionalFeishuRecordId(input.feishuRecordId ?? defaults.feishuRecordId),
    },
    splits: preparedSplits,
  }
}

function optionalFeishuRecordId(value: unknown): string | null {
  if (value === undefined || value === null) return null
  const text = String(value).trim()
  return text || null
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
    amplificationPct: Number(row.amplification_pct).toFixed(2),
    amplificationRevision: Number(row.amplification_revision),
    totalBufferedQtyTon: toFixedTon(toNumber(row.total_buffered_qty_ton)),
    totalBufferExtraQtyTon: toFixedTon(toNumber(row.total_buffer_extra_qty_ton)),
    source: row.source,
    status: row.status,
    feishuRecordId: row.feishu_record_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    splits: splits.map((split) => ({
      id: split.id,
      planId: split.plan_id,
      customerId: split.customer_id,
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
    const { payload, splits } = await prepareCustomerPlanInput(client, input)
    const inserted = await client.query<CustomerPlanRow>(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton,
         total_box_qty, planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton,
         source, status, feishu_record_id, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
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
        payload.feishuRecordId,
        userId ?? null,
      ],
    )
    const splitRows: CustomerPlanSplitRow[] = []
    for (const split of splits) {
      const insertedSplit = await client.query<CustomerPlanSplitRow>(
        `insert into customer_plan_splits
          (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
           buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         returning *`,
        [
          split.id,
          payload.id,
          split.customerId,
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

export async function updateCustomerPlan(pool: Queryable, userId: string | undefined, id: string, input: Record<string, unknown>) {
  return withTransaction(pool, async (client) => {
    const currentResult = await client.query<CustomerPlanRow>(
      "select * from customer_plans where id = $1 and status <> 'deleted' for update",
      [id],
    )
    const current = currentResult.rows[0]
    if (!current) notFound('客户计划不存在')
    assertPlanRevisionCanAdvance(Number(current.amplification_revision))

    const currentSplits = await client.query<CustomerPlanSplitRow>(
      'select * from customer_plan_splits where plan_id = $1 order by warehouse_id',
      [id],
    )
    const oldValue = planDto(current, currentSplits.rows)
    const { payload, splits } = await prepareCustomerPlanInput(client, { ...input, id }, {
      id,
      customerId: current.customer_id,
      productId: current.product_id,
      planStartDate: current.plan_start_date,
      planEndDate: current.plan_end_date,
      totalQtyTon: current.total_qty_ton,
      totalBoxQty: current.total_box_qty,
      source: current.source,
      status: current.status,
      feishuRecordId: current.feishu_record_id,
      splits: currentSplits.rows.map((split) => ({
        id: split.id,
        warehouseId: split.warehouse_id,
        splitQtyTon: split.split_qty_ton,
        splitBoxQty: split.split_box_qty,
      })),
    })

    const updated = await client.query<CustomerPlanRow>(
      `update customer_plans
       set customer_id = $2,
           product_id = $3,
           plan_start_date = $4,
           plan_end_date = $5,
           total_qty_ton = $6,
           total_box_qty = $7,
           planning_buffer_pct = $8,
           total_buffered_qty_ton = $9,
           total_buffer_extra_qty_ton = $10,
           source = $11,
           status = $12,
           feishu_record_id = $13,
           amplification_revision = amplification_revision + 1,
           updated_at = now()
       where id = $1
       returning *`,
      [
        id,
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
        payload.feishuRecordId,
      ],
    )

    await client.query('delete from customer_plan_splits where plan_id = $1', [id])
    const splitRows: CustomerPlanSplitRow[] = []
    for (const split of splits) {
      const insertedSplit = await client.query<CustomerPlanSplitRow>(
        `insert into customer_plan_splits
          (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
           buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         returning *`,
        [
          split.id,
          id,
          split.customerId,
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

    const dto = planDto(updated.rows[0], splitRows)
    await logOperation(client, {
      userId,
      actionType: 'update',
      objectType: 'customer_plan',
      objectId: id,
      oldValue,
      newValue: dto,
    })
    return dto
  })
}

export async function listCustomerPlans(
  pool: Queryable,
  filters: Record<string, unknown>,
  options: { amplificationOverrides?: ReadonlyMap<string, string | number> } = {},
) {
  const { plans: currentPlanSource, orders: currentOrderSource } = await loadCurrentFeishuSourceKeys(pool)
  const effectiveAmplifications = await loadEffectivePlanAmplifications(pool, currentPlanSource)
  const clauses = ["p.status <> 'deleted'", 'p.source = $1', 'p.feishu_record_id is not null']
  const params: unknown[] = [currentPlanSource]
  if (Array.isArray(filters.planIds)) {
    if (filters.planIds.length === 0) return []
    const placeholders = filters.planIds.map((id) => { params.push(String(id)); return `$${params.length}` })
    clauses.push(`p.id in (${placeholders.join(', ')})`)
  }
  for (const [field, column] of [
    ['customerId', 'p.customer_id'],
    ['productId', 'p.product_id'],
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
      clauses.push(`p.customer_id in (${placeholders})`)
    }
  }
  const planResult = await pool.query<CustomerPlanRow>(
    `select p.*, product.box_weight_kg as package_weight_kg
     from customer_plans p
     left join products product on product.id = p.product_id
     where ${clauses.join(' and ')}
     order by p.plan_start_date desc, p.created_at desc`,
    params,
  )
  const plans = planResult.rows
  if (plans.length === 0) return []
  const planIds = plans.map((row) => row.id)
  const planPlaceholders = planIds.map((_, index) => `$${index + 1}`).join(', ')
  const splitResult = await pool.query<CustomerPlanSplitRow>(
    `select *
     from customer_plan_splits
     where plan_id in (${planPlaceholders})
     order by plan_id, warehouse_id`,
    planIds,
  )
  const splitsByPlan = new Map<string, CustomerPlanSplitRow[]>()
  for (const split of splitResult.rows) {
    const rows = splitsByPlan.get(split.plan_id) ?? []
    rows.push(split)
    splitsByPlan.set(split.plan_id, rows)
  }
  const asOf = currentDate()
  const horizons = await listOrderCoverageHorizons(pool)
  const orderedTotals = await pool.query<{ plan_id: string; ordered_qty: string }>(
    `select p.id as plan_id, coalesce(sum(ap.qty_ton), 0) as ordered_qty
     from customer_plans p
     join customer_plan_splits s on s.plan_id = p.id
     left join actual_pickups ap
       on ap.customer_id = s.customer_id
      and ap.product_id = s.product_id
      and ap.warehouse_id = s.warehouse_id
      and ap.status = 'posted'
      and ap.source = $${planIds.length + 1}
      and ap.feishu_record_id is not null
      and ap.outbound_date >= p.plan_start_date
      and ap.outbound_date <= p.plan_end_date
     where p.id in (${planPlaceholders})
     group by p.id`,
    [...planIds, currentOrderSource],
  )
  const orderedByPlan = new Map(orderedTotals.rows.map((row) => [row.plan_id, toNumber(row.ordered_qty)]))
  return plans.map((row) => {
    const amplificationPct = options.amplificationOverrides?.get(row.id)
      ?? effectivePlanAmplification(row.id, effectiveAmplifications)
    const splits = splitsByPlan.get(row.id) ?? []
    const planStartDate = dateOnly(row.plan_start_date)
    const planEndDate = dateOnly(row.plan_end_date)
    const totalDays = daysBetween(planStartDate, planEndDate) + 1
    const splitHorizons = splits.map((split) =>
      horizons.get(orderCoverageBucketKey(split.customer_id, split.warehouse_id, split.product_id)) ?? null)
    // 计划级接管日取各大仓拆分的最短覆盖（瓶颈）；任一大仓没有订单则计划整体未接管
    const orderHorizon = splits.length && splitHorizons.every((value) => value !== null)
      ? splitHorizons.reduce((left, right) => ((left as string) <= (right as string) ? left : right))
      : null
    // 对比段 = 已被订单接管或已成为过去的部分；叫货率以未放大计划份额为基准
    const elapsedEnd = addDays(asOf, -1)
    let comparisonBaseline = 0
    splits.forEach((split, index) => {
      const horizon = splitHorizons[index]
      const coveredEnd = horizon && horizon > elapsedEnd ? horizon : elapsedEnd
      const comparisonEnd = coveredEnd < planEndDate ? coveredEnd : planEndDate
      if (comparisonEnd < planStartDate || totalDays <= 0) return
      comparisonBaseline += planPackageShareInRange({
        planStartDate, planEndDate, splitBoxQty: Number(split.split_box_qty),
        packageWeightKg: Number(row.package_weight_kg),
      }, planStartDate, comparisonEnd).splitQtyTon
    })
    const orderedQty = orderedByPlan.get(row.id) ?? 0
    const dto = planDto(row, splits)
    return {
      ...dto,
      splits: dto.splits.map((split, index) => {
        const remaining = derivePlanRemainingWindow({
          planStartDate, planEndDate, today: asOf, horizon: splitHorizons[index],
        })
        const shares = remaining ? planPackageShareInRange({
          planStartDate, planEndDate, splitBoxQty: Number(split.splitBoxQty),
          packageWeightKg: Number(row.package_weight_kg), amplificationPct: Number(amplificationPct),
          horizon: splitHorizons[index],
        }, remaining.start, remaining.end) : { splitQtyTon: 0, bufferedQtyTon: 0 }
        return {
          ...split,
          remainingStartDate: remaining?.start ?? null,
          remainingEndDate: remaining?.end ?? null,
          remainingQtyTon: toFixedTon(shares.splitQtyTon),
          adjustedQtyTon: toFixedTon(shares.bufferedQtyTon),
          extraQtyTon: toFixedTon(shares.bufferedQtyTon - shares.splitQtyTon),
        }
      }),
      lifecycleStatus: derivePlanLifecycleStatus({ planStartDate, planEndDate, horizon: orderHorizon, today: asOf }),
      amplificationPct: Number(amplificationPct).toFixed(2),
      orderHorizon,
      orderedQtyTon: toFixedTon(orderedQty),
      orderFillRatePct: comparisonBaseline > 0.0005
        ? Number(Math.min((orderedQty / comparisonBaseline) * 100, 999).toFixed(1))
        : null,
    }
  })
}

export async function listPlanWeeklyDemandRows(
  pool: Queryable,
  options: { today: string; customerId?: unknown; warehouseId?: unknown; productId?: unknown; validOnly?: boolean; planModel?: unknown },
): Promise<CustomerPlanDemandRow[]> {
  const supplyRows = await listPlanSupplyInputs(pool, options)
  const rowsBySplit = new Map(supplyRows.map((row) => [row.splitId, row]))
  return expandPlanSupplyDemands(supplyRows, parsePlanModel(options.planModel)).map((point) => {
    const row = rowsBySplit.get(point.splitId)
    return {
      customer_id: point.customerId,
      warehouse_id: point.warehouseId,
      product_id: point.productId,
      demand_date: point.demandDate,
      quantity_ton: point.bufferedQtyTon.toFixed(6),
      source_tier: 'customer_plan',
      source_demand_id: point.demandId,
      source_demand_ids: [point.splitId],
      safety_stock_ratio: '0',
      customer_name: row?.customerName,
      warehouse_name: row?.warehouseName,
      product_name: row?.productName,
    }
  })
}

export type PlanLifecycleStatus = 'not_started' | 'in_progress' | 'superseded' | 'expired'

export type PlanSupplyInputRow = {
  splitId: string
  planId: string
  customerId: string
  warehouseId: string
  productId: string
  planStartDate: string
  planEndDate: string
  splitQtyTon: number
  splitBoxQty: number
  packageWeightKg: number
  bufferedQtyTon: number
  amplificationPct?: number
  horizon: string | null
  lifecycleStatus: PlanLifecycleStatus
  remainingStartDate: string | null
  remainingEndDate: string | null
  customerName?: string
  warehouseName?: string
  productName?: string
}

export type PlanWeeklyDemandPoint = {
  demandId: string
  splitId: string
  customerId: string
  warehouseId: string
  productId: string
  demandDate: string
  weekStart: string
  weekEnd: string
  bufferedQtyTon: number
  splitQtyTon: number
}

function pointId(row: PlanSupplyInputRow, model: PlanModel, date: string) {
  return model === DEFAULT_PLAN_MODEL ? `${row.splitId}:${date}` : `${row.splitId}:${model}:${date}`
}

export function derivePlanLifecycleStatus(input: {
  planStartDate: string
  planEndDate: string
  horizon: string | null
  today: string
}): PlanLifecycleStatus {
  if (input.planEndDate < input.today) return 'expired'
  if (input.horizon && input.horizon >= input.planEndDate) return 'superseded'
  if (input.planStartDate <= input.today) return 'in_progress'
  return 'not_started'
}

export function derivePlanRemainingWindow(input: {
  planStartDate: string
  planEndDate: string
  horizon: string | null
  today: string
}): { start: string; end: string } | null {
  const candidates = [input.planStartDate, input.today]
  if (input.horizon) candidates.push(addDays(input.horizon, 1))
  const start = candidates.reduce((left, right) => (left >= right ? left : right))
  return start <= input.planEndDate ? { start, end: input.planEndDate } : null
}

export async function listPlanSupplyInputs(
  pool: Queryable,
  options: {
    today: string
    to?: string
    customerId?: unknown
    warehouseId?: unknown
    productId?: unknown
    customerIds?: readonly string[]
    warehouseIds?: readonly string[]
    productIds?: readonly string[]
    validOnly?: boolean
  },
): Promise<PlanSupplyInputRow[]> {
  const { plans: currentPlanSource } = await loadCurrentFeishuSourceKeys(pool)
  const effectiveAmplifications = await loadEffectivePlanAmplifications(pool, currentPlanSource)
  const params: unknown[] = [options.today, currentPlanSource]
  const clauses = ["p.status = 'active'", 'p.plan_end_date >= $1', 's.split_qty_ton > 0', 'p.source = $2', 'p.feishu_record_id is not null']
  const addFilter = (column: string, value: unknown) => {
    if (typeof value !== 'string' || value.length === 0) return
    params.push(value)
    clauses.push(`${column} = $${params.length}`)
  }
  addFilter('s.customer_id', options.customerId)
  addFilter('s.warehouse_id', options.warehouseId)
  addFilter('s.product_id', options.productId)
  const addListFilter = (column: string, values: readonly string[] | undefined) => {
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
  if (options.to) {
    params.push(options.to)
    clauses.push(`p.plan_start_date <= $${params.length}`)
  }
  addListFilter('s.customer_id', options.customerIds)
  addListFilter('s.warehouse_id', options.warehouseIds)
  addListFilter('s.product_id', options.productIds)
  if (options.validOnly) {
    clauses.push(
      'c.id is not null',
      "warehouse.id is not null and warehouse.status = 'active'",
      "product.id is not null and product.status = 'active'",
      'pcb.id is not null',
    )
  }
  const result = await pool.query<{
    split_id: string
    plan_id: string
    customer_id: string
    warehouse_id: string
    product_id: string
    plan_start_date: unknown
    plan_end_date: unknown
    split_qty_ton: string
    split_box_qty: number
    box_weight_kg: string
    buffered_qty_ton: string
    amplification_pct: string
    customer_name?: string
    warehouse_name?: string
    product_name?: string
  }>(
    `select s.id as split_id,
            s.plan_id,
            s.customer_id,
            s.warehouse_id,
            s.product_id,
            to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date,
            to_char(p.plan_end_date, 'YYYY-MM-DD') as plan_end_date,
            s.split_qty_ton,
            s.split_box_qty,
            product.box_weight_kg,
            s.buffered_qty_ton,
            p.amplification_pct,
            c.customer_name,
            warehouse.warehouse_name,
            product.product_name
     from customer_plan_splits s
     join customer_plans p on p.id = s.plan_id
     left join products product on product.id = s.product_id
     left join customers c on c.id = s.customer_id
     left join warehouses warehouse on warehouse.id = s.warehouse_id
     left join product_customer_bindings pcb on pcb.customer_id = s.customer_id and pcb.product_id = s.product_id
     where ${clauses.join(' and ')}
     order by p.plan_start_date, s.customer_id, s.warehouse_id, s.product_id`,
    params,
  )
  const horizonScope = {
    customerIds: [...new Set(result.rows.map((row) => row.customer_id))],
    warehouseIds: [...new Set(result.rows.map((row) => row.warehouse_id))],
    productIds: [...new Set(result.rows.map((row) => row.product_id))],
  }
  const horizons = result.rows.length ? await listOrderCoverageHorizons(pool, horizonScope) : new Map<string, string>()
  return result.rows.map((row) => {
    const planStartDate = dateOnly(row.plan_start_date)
    const planEndDate = dateOnly(row.plan_end_date)
    const horizon = horizons.get(orderCoverageBucketKey(row.customer_id, row.warehouse_id, row.product_id)) ?? null
    const lifecycle = { planStartDate, planEndDate, horizon, today: options.today }
    const remaining = derivePlanRemainingWindow(lifecycle)
    return {
      splitId: row.split_id,
      planId: row.plan_id,
      customerId: row.customer_id,
      warehouseId: row.warehouse_id,
      productId: row.product_id,
      planStartDate,
      planEndDate,
      splitQtyTon: toNumber(row.split_qty_ton),
      splitBoxQty: Number(row.split_box_qty),
      packageWeightKg: Number(row.box_weight_kg),
      // Historical reserve fields remain stored, but never contribute to runtime demand.
      bufferedQtyTon: toNumber(row.split_qty_ton),
      amplificationPct: toNumber(effectivePlanAmplification(row.plan_id, effectiveAmplifications)),
      horizon,
      lifecycleStatus: derivePlanLifecycleStatus(lifecycle),
      remainingStartDate: remaining?.start ?? null,
      remainingEndDate: remaining?.end ?? null,
      customerName: row.customer_name,
      warehouseName: row.warehouse_name,
      productName: row.product_name,
    }
  })
}

export function expandPlanSupplyDemands(
  rows: PlanSupplyInputRow[],
  planModel: PlanModel = DEFAULT_PLAN_MODEL,
  outputWindow: { outputFrom?: string; outputTo?: string } = {},
): PlanWeeklyDemandPoint[] {
  const points: PlanWeeklyDemandPoint[] = []
  for (const row of rows) {
    if (!row.remainingStartDate || !row.remainingEndDate) continue
    const totalDays = daysBetween(row.planStartDate, row.planEndDate) + 1
    if (totalDays <= 0) continue

    if (planModel === 'daily_linear') {
      const outputStart = outputWindow.outputFrom && outputWindow.outputFrom > row.remainingStartDate
        ? outputWindow.outputFrom
        : row.remainingStartDate
      const outputEnd = outputWindow.outputTo && outputWindow.outputTo < row.remainingEndDate
        ? outputWindow.outputTo
        : row.remainingEndDate
      for (let cursor = outputStart; cursor <= outputEnd; cursor = addDays(cursor, 1)) {
        const share = planPackageShareInRange(row, cursor, cursor)
        points.push({
          demandId: pointId(row, planModel, cursor),
          splitId: row.splitId,
          customerId: row.customerId,
          warehouseId: row.warehouseId,
          productId: row.productId,
          demandDate: cursor,
          weekStart: startOfIsoWeek(cursor),
          weekEnd: endOfIsoWeek(cursor),
          bufferedQtyTon: share.bufferedQtyTon,
          splitQtyTon: share.splitQtyTon,
        })
      }
      continue
    }

    let cursor = row.remainingStartDate
    while (cursor <= row.remainingEndDate && (!outputWindow.outputTo || cursor <= outputWindow.outputTo)) {
      const weekEnd = endOfIsoWeek(cursor)
      const remainingSegmentEnd = weekEnd <= row.remainingEndDate ? weekEnd : row.remainingEndDate
      const segmentStart = outputWindow.outputFrom && outputWindow.outputFrom > cursor
        ? outputWindow.outputFrom
        : cursor
      if (segmentStart <= remainingSegmentEnd && (!outputWindow.outputTo || segmentStart <= outputWindow.outputTo)) {
        const share = planPackageShareInRange(row, segmentStart, remainingSegmentEnd)
        points.push({
          demandId: pointId(row, planModel, segmentStart),
          splitId: row.splitId,
          customerId: row.customerId,
          warehouseId: row.warehouseId,
          productId: row.productId,
          demandDate: segmentStart,
          weekStart: startOfIsoWeek(segmentStart),
          weekEnd,
          bufferedQtyTon: share.bufferedQtyTon,
          splitQtyTon: share.splitQtyTon,
        })
      }
      cursor = addDays(weekEnd, 1)
    }
  }
  return points
}

export function expandPlanSupplyWeeklyDemands(rows: PlanSupplyInputRow[]): PlanWeeklyDemandPoint[] {
  return expandPlanSupplyDemands(rows, DEFAULT_PLAN_MODEL)
}

export async function deleteCustomerPlan(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    const result = await client.query<CustomerPlanRow>('select * from customer_plans where id = $1 for update', [id])
    const row = result.rows[0]
    if (!row) notFound('客户计划不存在')
    await client.query(
      `update customer_plans
       set status = 'deleted',
           updated_at = now()
       where id = $1`,
      [id],
    )
    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'customer_plan',
      objectId: id,
      oldValue: row,
      newValue: { id, deleted: true },
    })
    return { id, deleted: true }
  })
}
