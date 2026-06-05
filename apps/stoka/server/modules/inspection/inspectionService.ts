import { addDays, dateOnly, daysBetween, isDateOnly } from '../../shared/dates'
import { badRequest } from '../../shared/errors'
import { toFixedTon, toNumber } from '../../shared/numbers'
import type { Queryable } from '../../shared/types'

type PlanSplitTrendRow = {
  plan_start_date: unknown
  plan_end_date: unknown
  split_qty_ton: string
  buffered_qty_ton: string
}

type DailyQtyRow = {
  date: unknown
  qty: string
}

function requiredDate(value: unknown, label: string) {
  const text = dateOnly(value)
  if (!isDateOnly(text)) {
    badRequest(`${label}格式不正确`)
  }
  return text
}

function dateRange(from: string, to: string) {
  const total = daysBetween(from, to)
  if (total < 0) {
    badRequest('结束日期不能早于开始日期')
  }
  if (total > 366) {
    badRequest('检视时间段不能超过 366 天')
  }
  return Array.from({ length: total + 1 }, (_, index) => addDays(from, index))
}

export async function getSkuTrend(pool: Queryable, query: Record<string, unknown>) {
  const productId = query.productId ? String(query.productId) : null
  const from = requiredDate(query.from, '开始日期')
  const to = requiredDate(query.to, '结束日期')
  const customerId = query.customerId ? String(query.customerId) : null
  const warehouseId = query.warehouseId ? String(query.warehouseId) : null
  const dates = dateRange(from, to)
  const openingValues: unknown[] = [productId, warehouseId]

  const opening = await pool.query<{ qty: string }>(
    `select coalesce(sum(on_hand_qty_ton - allocated_qty_ton - frozen_qty_ton), 0) as qty
     from inventories i
     where ($1::text is null or i.product_id = $1)
       and i.status = 'normal'
       and ($2::text is null or i.warehouse_id = $2)`,
    openingValues,
  )
  const snapshotValues: unknown[] = [productId, from, warehouseId]
  const openingSnapshot = await pool.query<{ count: string }>(
    `select count(*)::int as count
     from inventory_snapshots snap
     where ($1::text is null or snap.product_id = $1)
       and snap.snapshot_at::date <= $2
       and ($3::text is null or snap.warehouse_id = $3)`,
    snapshotValues,
  )

  const planParams: unknown[] = [productId, from, to]
  const planFilters: string[] = []
  if (warehouseId) {
    planParams.push(warehouseId)
    planFilters.push(`s.warehouse_id = $${planParams.length}`)
  }
  if (customerId) {
    planParams.push(customerId)
    planFilters.push(`s.customer_id = $${planParams.length}`)
  }
  const planFilterClause = planFilters.length ? `and ${planFilters.join(' and ')}` : ''
  const plans = await pool.query<PlanSplitTrendRow>(
    `select p.plan_start_date, p.plan_end_date, s.split_qty_ton, s.buffered_qty_ton
     from customer_plan_splits s
     join customer_plans p on p.id = s.plan_id
     where ($1::text is null or p.product_id = $1)
       and p.status = 'active'
       and p.plan_start_date <= $3
       and p.plan_end_date >= $2
       ${planFilterClause}`,
    planParams,
  )
  const plannedByDate = new Map<string, number>()
  const bufferedByDate = new Map<string, number>()
  for (const plan of plans.rows) {
    const start = dateOnly(plan.plan_start_date)
    const end = dateOnly(plan.plan_end_date)
    const divisor = Math.max(daysBetween(start, end) + 1, 1)
    const dailyPlan = toNumber(plan.split_qty_ton) / divisor
    const dailyBuffered = toNumber(plan.buffered_qty_ton) / divisor
    for (const date of dates) {
      if (date < start || date > end) continue
      plannedByDate.set(date, (plannedByDate.get(date) ?? 0) + dailyPlan)
      bufferedByDate.set(date, (bufferedByDate.get(date) ?? 0) + dailyBuffered)
    }
  }

  const pickupParams: unknown[] = [productId, from, to]
  const pickupFilters: string[] = []
  if (warehouseId) {
    pickupParams.push(warehouseId)
    pickupFilters.push(`warehouse_id = $${pickupParams.length}`)
  }
  if (customerId) {
    pickupParams.push(customerId)
    pickupFilters.push(`customer_id = $${pickupParams.length}`)
  }
  const pickupFilterClause = pickupFilters.length ? `and ${pickupFilters.join(' and ')}` : ''
  const orderRows = await pool.query<DailyQtyRow>(
    `select outbound_date as date, coalesce(sum(qty_ton), 0) as qty
     from actual_pickups
     where ($1::text is null or product_id = $1)
       and status = 'posted'
       and outbound_date >= $2
       and outbound_date <= $3
       ${pickupFilterClause}
     group by outbound_date`,
    pickupParams,
  )
  const orderByDate = new Map(orderRows.rows.map((row) => [dateOnly(row.date), toNumber(row.qty)]))

  const inboundValues: unknown[] = [productId, from, to, warehouseId]
  const inboundRows = await pool.query<DailyQtyRow>(
    `select coalesce(expected_warehouse_date, expected_available_date) as date, coalesce(sum(quantity_ton), 0) as qty
     from shipments
     where ($1::text is null or product_id = $1)
       and status not in ('cancelled', 'deleted')
       and coalesce(expected_warehouse_date, expected_available_date) >= $2
       and coalesce(expected_warehouse_date, expected_available_date) <= $3
       and ($4::text is null or target_warehouse_id = $4)
     group by coalesce(expected_warehouse_date, expected_available_date)`,
    inboundValues,
  )
  const inboundByDate = new Map(inboundRows.rows.map((row) => [dateOnly(row.date), toNumber(row.qty)]))

  let inventoryBalance = toNumber(opening.rows[0]?.qty)
  const points = dates.map((date) => {
    const openingBalance = inventoryBalance
    const inboundQty = inboundByDate.get(date) ?? 0
    const plannedQty = plannedByDate.get(date) ?? 0
    const customerOrderQty = orderByDate.get(date) ?? 0
    const uncoveredPlannedQty = Math.max(plannedQty - customerOrderQty, 0)
    const projectedDemandQty = customerOrderQty + uncoveredPlannedQty
    inventoryBalance += inboundQty
    inventoryBalance -= projectedDemandQty
    const customerOrderQtyTon = toFixedTon(customerOrderQty)
    return {
      date,
      openingBalanceQtyTon: toFixedTon(openingBalance),
      plannedQtyTon: toFixedTon(plannedQty),
      bufferedPlannedQtyTon: toFixedTon(bufferedByDate.get(date) ?? 0),
      customerOrderQtyTon,
      actualPickupQtyTon: customerOrderQtyTon,
      uncoveredPlannedQtyTon: toFixedTon(uncoveredPlannedQty),
      projectedDemandQtyTon: toFixedTon(projectedDemandQty),
      inboundQtyTon: toFixedTon(inboundQty),
      netChangeQtyTon: toFixedTon(inboundQty - projectedDemandQty),
      inventoryBalanceQtyTon: toFixedTon(inventoryBalance),
    }
  })

  return {
    productId,
    customerId,
    warehouseId,
    from,
    to,
    openingInventoryQtyTon: toFixedTon(toNumber(opening.rows[0]?.qty)),
    openingInventoryWarning: Number(openingSnapshot.rows[0]?.count ?? 0) > 0
      ? null
      : '当前时间段没有期初库存快照，库存余量以当前库存倒推，仅供参考',
    points,
  }
}
