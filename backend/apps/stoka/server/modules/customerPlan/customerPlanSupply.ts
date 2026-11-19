import { addDays, dateOnly, daysBetween, endOfIsoWeek, startOfIsoWeek } from '../../shared/dates.js'
import { toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { amplifiedPlanBoxes, remainingPlanPackageShareInRange } from './planPackageSchedule.js'
import { effectivePlanAmplification, loadEffectivePlanAmplifications } from './personalPlanView.js'
import {
  type PlanModel,
  DEFAULT_PLAN_MODEL,
  type CycleSplit,
  allocateCycleOrders,
  loadCycleOrderedBoxes,
} from './customerPlanService.js'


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
  /** Allocated posted orders from the exact plan cycle, counted once across same-cycle plans. */
  orderedBoxQty: number
  /** Immutable distribution anchor; display and inventory windows only clip remainingStartDate. */
  scheduleStartDate: string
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
  today: string
  orderedBoxQty?: number
  effectiveBoxQty?: number
  allSplitsFulfilled?: boolean
}): PlanLifecycleStatus {
  if (input.planEndDate < input.today) return 'expired'
  if (input.allSplitsFulfilled === true) return 'superseded'
  if (input.allSplitsFulfilled === undefined
    && input.effectiveBoxQty !== undefined && input.effectiveBoxQty > 0 && input.orderedBoxQty !== undefined
    && input.orderedBoxQty >= input.effectiveBoxQty) return 'superseded'
  if (input.planStartDate <= input.today) return 'in_progress'
  return 'not_started'
}


export function derivePlanRemainingWindow(input: {
  planStartDate: string
  planEndDate: string
  today: string
}): { start: string; end: string } | null {
  const start = input.planStartDate >= input.today ? input.planStartDate : input.today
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
  const { plans: currentPlanSource, orders: currentOrderSource } = await loadCurrentFeishuSourceKeys(pool)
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
            coalesce(p.package_weight_kg, product.box_weight_kg) as box_weight_kg,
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
  const cycleSplits: CycleSplit[] = result.rows.map((row) => ({
    splitId: row.split_id,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    planStartDate: dateOnly(row.plan_start_date),
    planEndDate: dateOnly(row.plan_end_date),
    splitBoxQty: Number(row.split_box_qty),
    amplificationPct: toNumber(effectivePlanAmplification(row.plan_id, effectiveAmplifications)),
  }))
  const orderedBySplit = allocateCycleOrders(cycleSplits, await loadCycleOrderedBoxes(pool, cycleSplits, currentOrderSource))
  return result.rows.map((row) => {
    const planStartDate = dateOnly(row.plan_start_date)
    const planEndDate = dateOnly(row.plan_end_date)
    const splitBoxQty = Number(row.split_box_qty)
    const amplificationPct = toNumber(effectivePlanAmplification(row.plan_id, effectiveAmplifications))
    const orderedBoxQty = orderedBySplit.get(row.split_id) ?? 0
    const lifecycle = {
      planStartDate, planEndDate, today: options.today,
      orderedBoxQty, effectiveBoxQty: amplifiedPlanBoxes(splitBoxQty, amplificationPct),
    }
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
      splitBoxQty,
      packageWeightKg: Number(row.box_weight_kg),
      bufferedQtyTon: amplifiedPlanBoxes(splitBoxQty, amplificationPct) * Number(row.box_weight_kg) / 1000,
      amplificationPct,
      orderedBoxQty,
      scheduleStartDate: remaining?.start ?? (planStartDate > options.today ? planStartDate : options.today),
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
        const share = remainingPlanPackageShareInRange(row, cursor, cursor)
        if (share.bufferedBoxQty === 0 && share.splitBoxQty === 0) continue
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
        const share = remainingPlanPackageShareInRange(row, segmentStart, remainingSegmentEnd)
        if (share.bufferedBoxQty === 0 && share.splitBoxQty === 0) {
          cursor = addDays(weekEnd, 1)
          continue
        }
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
