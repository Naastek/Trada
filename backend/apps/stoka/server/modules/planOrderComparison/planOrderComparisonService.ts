import { addDays, dateOnly, daysBetween, endOfIsoWeek, getIsoWeek, isDateOnly, startOfIsoWeek, today } from '../../shared/dates.js'
import { badRequest, forbidden, unauthorized } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { getCustomerScope } from '../auth/permissions.js'
import {
  parsePlanModel,
  planModelLabel,
} from '../customerPlan/customerPlanService.js'
import { planPackageShareInRange } from '../customerPlan/planPackageSchedule.js'
import { effectivePlanAmplification, loadEffectivePlanAmplifications } from '../customerPlan/personalPlanView.js'
import { effectiveCustomerPlanQty, loadPactaOrdersForStoka } from '../actualPickup/pactaOrderReader.js'

type ComparisonGrain = 'week' | 'day'
type ComparisonStatus = 'matched' | 'under_ordered' | 'over_ordered' | 'no_order' | 'unplanned_order' | 'empty'

type ComparisonPeriod = {
  key: string
  label: string
  start: string
  end: string
}

type PlanComparisonRow = {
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
  product_name: string
  warehouse_name: string
}

type OrderComparisonRow = {
  id: string
  customer_id: string
  customer_name: string
  warehouse_id: string
  product_id: string
  arrival_date: unknown
  qty_ton: string
  product_name: string
  warehouse_name: string
}

type ComparisonOrderDetail = {
  id: string
  customerId: string
  customerName: string
  arrivalDate: string
  qtyTon: string
}

type ComparisonCellAccumulator = {
  plannedQty: number
  orderQty: number
  planIds: Set<string>
  orderIds: Set<string>
  orders: ComparisonOrderDetail[]
}

type ComparisonRowAccumulator = {
  productId: string
  productName: string
  warehouseId: string
  warehouseName: string
  cells: Map<string, ComparisonCellAccumulator>
}

function requiredDate(value: unknown, label: string) {
  const text = dateOnly(value)
  if (!isDateOnly(text)) badRequest(`${label}格式不正确`)
  return text
}

function optionalDate(value: unknown, fallback: string, label: string) {
  if (value === undefined || value === null || value === '') return fallback
  return requiredDate(value, label)
}

function monthStart(date: string) {
  return `${date.slice(0, 7)}-01`
}

function monthEnd(date: string) {
  const value = new Date(`${monthStart(date)}T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + 1)
  value.setUTCDate(0)
  return value.toISOString().slice(0, 10)
}

function parseGrain(value: unknown): ComparisonGrain {
  if (value === undefined || value === null || value === '') return 'week'
  if (value === 'week' || value === 'day') return value
  badRequest('对比汇总方式只能是 week 或 day')
}

function comparisonPeriods(from: string, to: string, grain: ComparisonGrain): ComparisonPeriod[] {
  const totalDays = daysBetween(from, to)
  if (totalDays < 0) badRequest('结束日期不能早于开始日期')
  if (grain === 'day') {
    if (totalDays > 91) badRequest(`按日最多展示 92 天；当前范围共 ${totalDays + 1} 天，请改用按周汇总或缩短日期。`)
    return Array.from({ length: totalDays + 1 }, (_, index) => {
      const day = addDays(from, index)
      return { key: day, label: `${day.slice(5, 7)}/${day.slice(8, 10)}`, start: day, end: day }
    })
  }

  const periods: ComparisonPeriod[] = []
  for (let cursor = startOfIsoWeek(from); cursor <= to; cursor = addDays(cursor, 7)) {
    const end = endOfIsoWeek(cursor)
    const { isoWeek } = getIsoWeek(cursor)
    periods.push({
      key: cursor,
      label: `W${isoWeek} ${cursor.slice(5)}~${end.slice(5)}`,
      start: cursor,
      end,
    })
  }
  if (periods.length > 13) badRequest(`按周最多展示 13 个自然周；当前范围跨 ${periods.length} 周，请缩短日期。`)
  return periods
}

function periodKeyForDate(date: string, periods: ComparisonPeriod[]) {
  return periods.find((period) => date >= period.start && date <= period.end)?.key ?? null
}

function comparisonStatus(plannedQty: number, orderQty: number): ComparisonStatus {
  if (plannedQty <= 0.0005 && orderQty <= 0.0005) return 'empty'
  if (plannedQty <= 0.0005) return 'unplanned_order'
  if (orderQty <= 0.0005) return 'no_order'
  const variance = orderQty - plannedQty
  if (Math.abs(variance) <= 0.0005) return 'matched'
  return variance < 0 ? 'under_ordered' : 'over_ordered'
}

function fillRate(orderQty: number, plannedQty: number) {
  if (plannedQty <= 0.0005) return null
  return Number(((orderQty / plannedQty) * 100).toFixed(1))
}

function emptyCell(): ComparisonCellAccumulator {
  return { plannedQty: 0, orderQty: 0, planIds: new Set(), orderIds: new Set(), orders: [] }
}

function ensureRow(
  rows: Map<string, ComparisonRowAccumulator>,
  input: { productId: string; productName: string; warehouseId: string; warehouseName: string },
) {
  const key = `${input.productId}::${input.warehouseId}`
  const current = rows.get(key)
  if (current) return current
  const row: ComparisonRowAccumulator = {
    productId: input.productId,
    productName: input.productName,
    warehouseId: input.warehouseId,
    warehouseName: input.warehouseName,
    cells: new Map(),
  }
  rows.set(key, row)
  return row
}

function ensureCell(row: ComparisonRowAccumulator, periodKey: string) {
  const current = row.cells.get(periodKey) ?? emptyCell()
  row.cells.set(periodKey, current)
  return current
}

function publicCell(cell: ComparisonCellAccumulator) {
  const varianceQty = cell.orderQty - cell.plannedQty
  return {
    plannedQtyTon: toFixedTon(cell.plannedQty),
    orderQtyTon: toFixedTon(cell.orderQty),
    varianceQtyTon: toFixedTon(varianceQty),
    fillRatePct: fillRate(cell.orderQty, cell.plannedQty),
    uncoveredPlannedQtyTon: toFixedTon(Math.max(cell.plannedQty - cell.orderQty, 0)),
    status: comparisonStatus(cell.plannedQty, cell.orderQty),
    orderCount: cell.orderIds.size,
    planCount: cell.planIds.size,
    orders: cell.orders
      .slice()
      .sort((left, right) => {
        const dateOrder = left.arrivalDate.localeCompare(right.arrivalDate)
        if (dateOrder !== 0) return dateOrder
        const customerOrder = left.customerName.localeCompare(right.customerName, 'zh-Hans-CN')
        return customerOrder !== 0 ? customerOrder : left.id.localeCompare(right.id)
      }),
  }
}

function appendCustomerFilter(
  filters: string[],
  params: unknown[],
  column: string,
  customerIds: string[] | null,
) {
  if (customerIds === null) return
  if (customerIds.length === 0) {
    filters.push('false')
    return
  }
  const placeholders = customerIds.map((_, index) => `$${params.length + index + 1}`).join(', ')
  params.push(...customerIds)
  filters.push(`${column} in (${placeholders})`)
}

async function resolveCustomerIds(pool: Queryable, user: CurrentUser | undefined, value: unknown) {
  if (!user) unauthorized()
  const requestedCustomerId = String(value ?? '').trim() || null
  const scope = await getCustomerScope(pool, user)
  if (requestedCustomerId && scope.restricted && !scope.customerIds.includes(requestedCustomerId)) {
    forbidden()
  }
  return {
    customerId: requestedCustomerId,
    customerIds: requestedCustomerId ? [requestedCustomerId] : scope.restricted ? scope.customerIds : null,
  }
}

export async function getPlanOrderComparison(pool: Queryable, query: Record<string, unknown>, user?: CurrentUser) {
  const customerScope = await resolveCustomerIds(pool, user, query.customerId)
  const effectiveAmplifications = await loadEffectivePlanAmplifications(pool, 'manual')

  const defaultToday = today()
  const from = optionalDate(query.from, monthStart(defaultToday), '开始日期')
  const to = optionalDate(query.to, monthEnd(defaultToday), '结束日期')
  if (daysBetween(from, to) < 0) badRequest('结束日期不能早于开始日期')

  const grain = parseGrain(query.grain)
  const planModel = parsePlanModel(query.planModel)
  const productId = typeof query.productId === 'string' && query.productId ? query.productId : null
  const warehouseId = typeof query.warehouseId === 'string' && query.warehouseId ? query.warehouseId : null
  const periods = comparisonPeriods(from, to, grain)
  const rows = new Map<string, ComparisonRowAccumulator>()

  const planParams: unknown[] = [from, to]
  const planFilters = [
    "p.status = 'active'",
    'p.plan_start_date <= $2',
    'p.plan_end_date >= $1',
  ]
  appendCustomerFilter(planFilters, planParams, 'p.customer_id', customerScope.customerIds)
  if (productId) {
    planParams.push(productId)
    planFilters.push(`s.product_id = $${planParams.length}`)
  }
  if (warehouseId) {
    planParams.push(warehouseId)
    planFilters.push(`s.warehouse_id = $${planParams.length}`)
  }
  const planResult = await pool.query<PlanComparisonRow>(
    `select s.id as split_id,
            s.plan_id,
            s.customer_id,
            s.warehouse_id,
            s.product_id,
            p.plan_start_date,
            p.plan_end_date,
            s.split_qty_ton,
            s.split_box_qty,
            coalesce(p.package_weight_kg, product.box_weight_kg) as box_weight_kg,
            product.product_name,
            warehouse.warehouse_name
     from customer_plan_splits s
     join customer_plans p on p.id = s.plan_id
     join products product on product.id = s.product_id
     join warehouses warehouse on warehouse.id = s.warehouse_id
     where ${planFilters.join(' and ')}
     order by product.product_name, warehouse.warehouse_name, p.plan_start_date, s.id`,
    planParams,
  )

  for (const meta of planResult.rows) {
    const planStartDate = dateOnly(meta.plan_start_date)
    const planEndDate = dateOnly(meta.plan_end_date)
    const start = planStartDate > from ? planStartDate : from
    const end = planEndDate < to ? planEndDate : to
    for (let date = start; date <= end;) {
      const segmentEnd = planModel === 'iso_week_linear'
        ? (endOfIsoWeek(date) < planEndDate ? endOfIsoWeek(date) : planEndDate)
        : date
      const demandDate = date
      date = addDays(segmentEnd, 1)
      const periodKey = periodKeyForDate(demandDate, periods)
      if (!periodKey) continue
      const share = planPackageShareInRange({
        planStartDate, planEndDate, splitBoxQty: Number(meta.split_box_qty),
        packageWeightKg: Number(meta.box_weight_kg),
        amplificationPct: toNumber(effectivePlanAmplification(meta.plan_id, effectiveAmplifications)),
      }, demandDate, segmentEnd)
      const resultRow = ensureRow(rows, {
        productId: meta.product_id,
        productName: meta.product_name,
        warehouseId: meta.warehouse_id,
        warehouseName: meta.warehouse_name,
      })
      const cell = ensureCell(resultRow, periodKey)
      cell.plannedQty += share.bufferedQtyTon
      cell.planIds.add(meta.split_id)
    }
  }

  const pactaComparisonOrders = await loadPactaOrdersForStoka(pool, {
    customerIds: customerScope.customerIds?.length ? customerScope.customerIds : undefined,
    productIds: productId ? [productId] : undefined,
    warehouseIds: warehouseId ? [warehouseId] : undefined,
  })
  let orderResult: { rows: OrderComparisonRow[] }
  if (pactaComparisonOrders.active) {
    orderResult = {
      rows: pactaComparisonOrders.orders
        .filter((o) => Boolean(o.planAttributionDate && o.planAttributionDate >= from && o.planAttributionDate <= to))
        .sort((a, b) => (a.planAttributionDate ?? '').localeCompare(b.planAttributionDate ?? '') || a.id.localeCompare(b.id))
        .map((o): OrderComparisonRow => ({
          id: o.id,
          customer_id: o.customerId,
          customer_name: o.customerName,
          warehouse_id: o.warehouseId,
          product_id: o.productId,
          arrival_date: o.planAttributionDate!,
          qty_ton: toFixedTon(effectiveCustomerPlanQty(o).qtyTon),
          product_name: o.productName,
          warehouse_name: o.warehouseName,
        })),
    }
  } else {
    const orderParams: unknown[] = [from, to]
    const orderFilters = [
      "ap.status = 'posted'",
      'ap.arrival_date >= $1',
      'ap.arrival_date <= $2',
    ]
    appendCustomerFilter(orderFilters, orderParams, 'ap.customer_id', customerScope.customerIds)
    if (productId) {
      orderParams.push(productId)
      orderFilters.push(`ap.product_id = $${orderParams.length}`)
    }
    if (warehouseId) {
      orderParams.push(warehouseId)
      orderFilters.push(`ap.warehouse_id = $${orderParams.length}`)
    }
    orderResult = await pool.query<OrderComparisonRow>(
      `select ap.id,
              ap.customer_id,
              customer.customer_name,
              ap.warehouse_id,
              ap.product_id,
              to_char(ap.arrival_date, 'YYYY-MM-DD') as arrival_date,
              ap.qty_ton,
              product.product_name,
              warehouse.warehouse_name
       from actual_pickups ap
       join customers customer on customer.id = ap.customer_id
       join products product on product.id = ap.product_id
       join warehouses warehouse on warehouse.id = ap.warehouse_id
       where ${orderFilters.join(' and ')}
       order by ap.arrival_date, customer.customer_name, product.product_name, warehouse.warehouse_name, ap.id`,
      orderParams,
    )
  }
  for (const order of orderResult.rows) {
    const arrivalDate = dateOnly(order.arrival_date)
    const periodKey = periodKeyForDate(arrivalDate, periods)
    if (!periodKey) continue
    const row = ensureRow(rows, {
      productId: order.product_id,
      productName: order.product_name,
      warehouseId: order.warehouse_id,
      warehouseName: order.warehouse_name,
    })
    const cell = ensureCell(row, periodKey)
    cell.orderQty += toNumber(order.qty_ton)
    cell.orderIds.add(order.id)
    cell.orders.push({
      id: order.id,
      customerId: order.customer_id,
      customerName: order.customer_name,
      arrivalDate,
      qtyTon: toFixedTon(toNumber(order.qty_ton)),
    })
  }

  let plannedQty = 0
  let orderQty = 0
  const publicRows = [...rows.values()]
    .sort((left, right) => `${left.productName}${left.warehouseName}`.localeCompare(`${right.productName}${right.warehouseName}`, 'zh-Hans-CN'))
    .map((row) => {
      const cells = Object.fromEntries(periods.map((period) => {
        const cell = row.cells.get(period.key) ?? emptyCell()
        plannedQty += cell.plannedQty
        orderQty += cell.orderQty
        return [period.key, publicCell(cell)]
      }))
      return {
        productId: row.productId,
        productName: row.productName,
        warehouseId: row.warehouseId,
        warehouseName: row.warehouseName,
        cells,
      }
    })

  return {
    customerId: customerScope.customerId,
    from,
    to,
    grain,
    planModel,
    planModelLabel: planModelLabel(planModel),
    summary: {
      plannedQtyTon: toFixedTon(plannedQty),
      orderQtyTon: toFixedTon(orderQty),
      varianceQtyTon: toFixedTon(orderQty - plannedQty),
      fillRatePct: fillRate(orderQty, plannedQty),
      rowCount: publicRows.length,
    },
    periods,
    rows: publicRows,
  }
}
