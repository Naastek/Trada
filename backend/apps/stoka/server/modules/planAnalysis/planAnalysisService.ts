import { dateOnly } from '../../shared/dates.js'
import { badRequest, forbidden, unauthorized } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { getCustomerScope } from '../auth/permissions.js'
import { getPlanningProductScope } from '../masterData/planningProductsService.js'
import { getPlanningCustomerScope } from '../masterData/planningCustomersService.js'
import { effectiveCustomerPlanQty, loadPactaOrdersForStoka } from '../actualPickup/pactaOrderReader.js'
import {
  buildPlanAnalysisRowsForMonths,
  planAnalysisBusinessDate,
  type StoredPlanAnalysisRow,
} from './planAnalysisBaselineService.js'
import type {
  PlanAnalysisBaseline,
  PlanAnalysisOrderDetail,
  PlanAnalysisPeriodStatus,
  PlanAnalysisResponse,
  PlanAnalysisRow,
  PlanAnalysisStatus,
} from './planAnalysisTypes.js'

const MAX_ANALYSIS_MONTHS = 24
const MAX_ANALYSIS_ROWS = 20_000
export const PLAN_ANALYSIS_MAX_SOURCE_DETAILS = 100_000

type BaselineRow = {
  month: unknown
  state: string
  source_key: string
  captured_at: unknown
  frozen_at: unknown
  rows_json: unknown
}

type OrderRow = {
  id: string
  customer_id: string
  customer_code: string
  customer_name: string
  product_id: string
  product_code: string
  product_name: string
  warehouse_id: string
  warehouse_code: string
  warehouse_name: string
  arrival_date: unknown
  qty_ton: string
  source: string
}

type Accumulator = Omit<PlanAnalysisRow,
  | 'planQtyTon'
  | 'orderQtyTon'
  | 'varianceQtyTon'
  | 'absoluteErrorQtyTon'
  | 'attainmentRatePct'
  | 'accuracyRatePct'
  | 'status'
  | 'planDetails'
  | 'orderDetails'
> & {
  planQty: number
  orderQty: number
  planDetails: StoredPlanAnalysisRow['planDetails']
  orderDetails: PlanAnalysisOrderDetail[]
}

function parseMonth(value: unknown, fallback: string, label: string) {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    badRequest(`${label}必须是 YYYY-MM`)
  }
  return value
}

function addMonths(month: string, count: number) {
  const value = new Date(`${month}-01T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + count)
  return value.toISOString().slice(0, 7)
}

function monthEnd(month: string) {
  const value = new Date(`${addMonths(month, 1)}-01T00:00:00.000Z`)
  value.setUTCDate(0)
  return value.toISOString().slice(0, 10)
}

function enumerateMonths(fromMonth: string, toMonth: string) {
  const months: string[] = []
  for (let month = fromMonth; month <= toMonth; month = addMonths(month, 1)) {
    months.push(month)
    if (months.length > MAX_ANALYSIS_MONTHS) {
      badRequest(`计划分析一次最多查询 ${MAX_ANALYSIS_MONTHS} 个月`)
    }
  }
  if (months.length === 0) badRequest('结束月份不能早于开始月份')
  return months
}

function optionalIds(value: unknown, label: string) {
  if (value === undefined || value === null || value === '') return null
  const values = Array.isArray(value) ? value : [value]
  if (values.some((item) => typeof item !== 'string')) badRequest(`${label}筛选不正确`)
  const raw = values
    .flatMap((item) => typeof item === 'string' ? item.split(',') : [])
    .map((item) => item.trim())
  if (raw.length === 0 || raw.length > 500 || raw.some((item) => !item || item.length > 128)) {
    badRequest(`${label}筛选不正确`)
  }
  return [...new Set(raw)]
}

function periodStatus(month: string, currentMonth: string): PlanAnalysisPeriodStatus {
  if (month < currentMonth) return 'closed'
  if (month === currentMonth) return 'in_progress'
  return 'future'
}

function baselineForMonth(
  month: string,
  currentMonth: string,
  currentPlanSource: string | null,
  frozen?: BaselineRow,
): PlanAnalysisBaseline {
  if (frozen?.state === 'frozen') {
    return {
      mode: 'frozen_month_start',
      frozenAt: frozen.frozen_at instanceof Date
        ? frozen.frozen_at.toISOString()
        : String(frozen.frozen_at ?? frozen.captured_at),
      sourceKey: frozen.source_key,
      warning: null,
    }
  }
  const status = periodStatus(month, currentMonth)
  return {
    mode: 'latest_plan_fallback',
    frozenAt: null,
    sourceKey: currentPlanSource || null,
    warning: status === 'closed'
      ? '该月缺少月初冻结计划，暂按当前最新 100% 计划回看'
      : status === 'in_progress'
        ? '本月尚无月初冻结计划证据，暂按当前最新 100% 计划计算'
        : null,
  }
}

function statusFor(planQty: number, orderQty: number): PlanAnalysisStatus {
  if (planQty <= 0.0000005 && orderQty <= 0.0000005) return 'empty'
  if (planQty <= 0.0000005) return 'unplanned_order'
  if (orderQty <= 0.0000005) return 'no_order'
  const variance = orderQty - planQty
  if (Math.abs(variance) <= 0.0000005) return 'matched'
  return variance < 0 ? 'under_ordered' : 'over_ordered'
}

function rate(numerator: number, denominator: number) {
  if (denominator <= 0.0000005) return null
  return Number(((numerator / denominator) * 100).toFixed(1))
}

function isStoredRows(value: unknown): value is StoredPlanAnalysisRow[] {
  return Array.isArray(value) && value.every((row) => row && typeof row === 'object'
    && typeof (row as StoredPlanAnalysisRow).month === 'string'
    && typeof (row as StoredPlanAnalysisRow).customerId === 'string'
    && typeof (row as StoredPlanAnalysisRow).productId === 'string'
    && typeof (row as StoredPlanAnalysisRow).warehouseId === 'string'
    && Number.isFinite((row as StoredPlanAnalysisRow).planQtyTon)
    && Array.isArray((row as StoredPlanAnalysisRow).planDetails))
}

function atomKey(month: string, customerId: string, productId: string, warehouseId: string) {
  return `${month}\u0000${customerId}\u0000${productId}\u0000${warehouseId}`
}

function applyDimensionFilters(
  row: Pick<StoredPlanAnalysisRow, 'customerId' | 'productId' | 'warehouseId'>,
  filters: { customerIds: string[] | null; productIds: string[] | null; warehouseIds: string[] | null },
) {
  return (filters.customerIds === null || filters.customerIds.includes(row.customerId))
    && (filters.productIds === null || filters.productIds.includes(row.productId))
    && (filters.warehouseIds === null || filters.warehouseIds.includes(row.warehouseId))
}

function appendIdFilter(filters: string[], params: unknown[], column: string, ids: string[] | null) {
  if (ids === null) return
  if (ids.length === 0) {
    filters.push('false')
    return
  }
  const placeholders = ids.map((_, index) => `$${params.length + index + 1}`).join(', ')
  params.push(...ids)
  filters.push(`${column} in (${placeholders})`)
}

export async function getPlanAnalysis(
  pool: Queryable,
  query: Record<string, unknown>,
  user?: CurrentUser,
  asOfDate = planAnalysisBusinessDate(),
  sourceDetailLimit = PLAN_ANALYSIS_MAX_SOURCE_DETAILS,
): Promise<PlanAnalysisResponse> {
  if (!user) unauthorized()
  const currentMonth = asOfDate.slice(0, 7)
  const fromMonth = parseMonth(query.fromMonth, addMonths(currentMonth, -5), '开始月份')
  const toMonth = parseMonth(query.toMonth, currentMonth, '结束月份')
  const months = enumerateMonths(fromMonth, toMonth)
  const requestedCustomerIds = optionalIds(query.customerId, '客户')
  const requestedProductIds = optionalIds(query.productId, '产品')
  const [planningScope, planningCustomerScope] = await Promise.all([
    getPlanningProductScope(pool),
    getPlanningCustomerScope(pool),
  ])
  const productIds = requestedProductIds ?? (planningScope.configured ? planningScope.enabledIds : null)
  const warehouseIds = optionalIds(query.warehouseId, '仓库')
  const scope = await getCustomerScope(pool, user)
  if (requestedCustomerIds && scope.restricted
    && requestedCustomerIds.some((customerId) => !scope.customerIds.includes(customerId))) forbidden()
  const customerIds = requestedCustomerIds
    ?? (scope.restricted && planningCustomerScope.configured
      ? scope.customerIds.filter((customerId) => planningCustomerScope.enabledSet.has(customerId))
      : scope.restricted
        ? scope.customerIds
        : planningCustomerScope.configured
          ? planningCustomerScope.enabledIds
          : null)
  const planSourceKey = 'manual'

  const baselineResult = await pool.query<BaselineRow>(
    `select to_char(month, 'YYYY-MM-DD') as month, state, source_key, captured_at, frozen_at, rows_json
     from plan_analysis_month_baselines
     where month >= $1 and month <= $2 and state = 'frozen' and source_key = $3
     order by month`,
    [`${fromMonth}-01`, `${toMonth}-01`, planSourceKey],
  )
  const frozenByMonth = new Map(baselineResult.rows.map((row) => [dateOnly(row.month).slice(0, 7), row]))
  const fallbackMonths = months.filter((month) => !frozenByMonth.has(month))
  const latestByMonthStart = await buildPlanAnalysisRowsForMonths(
    pool,
    planSourceKey,
    fallbackMonths.map((month) => `${month}-01`),
  )
  const plansByMonth = new Map<string, StoredPlanAnalysisRow[]>()
  for (const month of months) {
    const frozen = frozenByMonth.get(month)
    if (frozen) {
      if (!isStoredRows(frozen.rows_json)) throw new Error(`计划分析 ${month} 月冻结基线损坏`)
      plansByMonth.set(month, frozen.rows_json)
    } else {
      plansByMonth.set(month, latestByMonthStart.get(`${month}-01`) ?? [])
    }
  }

  const accumulators = new Map<string, Accumulator>()
  for (const month of months) {
    const frozen = frozenByMonth.get(month)
    const baseline = baselineForMonth(month, currentMonth, planSourceKey, frozen)
    for (const row of plansByMonth.get(month) ?? []) {
      if (!applyDimensionFilters(row, { customerIds, productIds, warehouseIds })) continue
      const key = atomKey(month, row.customerId, row.productId, row.warehouseId)
      accumulators.set(key, {
        month,
        periodStatus: periodStatus(month, currentMonth),
        customerId: row.customerId,
        customerCode: row.customerCode,
        customerName: row.customerName,
        productId: row.productId,
        productCode: row.productCode,
        productName: row.productName,
        warehouseId: row.warehouseId,
        warehouseCode: row.warehouseCode,
        warehouseName: row.warehouseName,
        baseline,
        planQty: row.planQtyTon,
        orderQty: 0,
        planDetails: row.planDetails,
        orderDetails: [],
      })
    }
  }

  let sourceDetailCount = [...accumulators.values()]
    .reduce((count, row) => count + row.planDetails.length, 0)
  if (sourceDetailCount > sourceDetailLimit) {
    badRequest('当前月份范围的计划与订单明细过多，请缩短月份范围或增加筛选条件')
  }

  const rangeStart = `${fromMonth}-01`
  const rangeEnd = monthEnd(toMonth)
  const pactaAnalysisOrders = await loadPactaOrdersForStoka(pool, {
    customerIds: customerIds?.length ? customerIds : undefined,
    productIds: productIds?.length ? productIds : undefined,
    warehouseIds: warehouseIds?.length ? warehouseIds : undefined,
  })
  let orders: { rows: OrderRow[] }
  if (pactaAnalysisOrders.active) {
    orders = {
      rows: pactaAnalysisOrders.orders
        .filter((o) => Boolean(o.planAttributionDate && o.planAttributionDate >= rangeStart && o.planAttributionDate <= rangeEnd))
        .sort((a, b) => (a.planAttributionDate ?? '').localeCompare(b.planAttributionDate ?? '') || a.id.localeCompare(b.id))
        .slice(0, sourceDetailLimit + 1)
        .map((o): OrderRow => {
          const customer = pactaAnalysisOrders.maps?.customersById.get(o.customerId)
          const product = pactaAnalysisOrders.maps?.productsById.get(o.productId)
          const warehouse = pactaAnalysisOrders.maps?.warehousesById.get(o.warehouseId)
          return {
            id: o.id,
            customer_id: o.customerId,
            customer_code: customer?.customerCode ?? o.customerId,
            customer_name: o.customerName,
            product_id: o.productId,
            product_code: product?.productCode ?? o.productId,
            product_name: o.productName,
            warehouse_id: o.warehouseId,
            warehouse_code: warehouse?.warehouseCode ?? o.warehouseId,
            warehouse_name: o.warehouseName,
            arrival_date: o.planAttributionDate!,
            qty_ton: toFixedTon(effectiveCustomerPlanQty(o).qtyTon),
            source: 'pacta',
          }
        }),
    }
  } else {
    const orderParams: unknown[] = [rangeStart, rangeEnd]
    const orderFilters = [
      "ap.status = 'posted'",
      'ap.arrival_date >= $1',
      'ap.arrival_date <= $2',
    ]
    appendIdFilter(orderFilters, orderParams, 'ap.customer_id', customerIds)
    appendIdFilter(orderFilters, orderParams, 'ap.product_id', productIds)
    appendIdFilter(orderFilters, orderParams, 'ap.warehouse_id', warehouseIds)
    orders = await pool.query<OrderRow>(
      `select ap.id,
              ap.customer_id,
              customer.customer_code,
              customer.customer_name,
              ap.product_id,
              product.product_code,
              product.product_name,
              ap.warehouse_id,
              warehouse.warehouse_code,
              warehouse.warehouse_name,
              to_char(ap.arrival_date, 'YYYY-MM-DD') as arrival_date,
              ap.qty_ton,
              ap.source
       from actual_pickups ap
       join customers customer on customer.id = ap.customer_id
       join products product on product.id = ap.product_id
       join warehouses warehouse on warehouse.id = ap.warehouse_id
       where ${orderFilters.join(' and ')}
       order by ap.arrival_date, ap.id
       limit ${sourceDetailLimit + 1}`,
      orderParams,
    )
  }
  if (orders.rows.length > sourceDetailLimit) {
    badRequest('当前月份范围的订单明细过多，请缩短月份范围或增加筛选条件')
  }
  const seenOrderIds = new Set<string>()
  for (const order of orders.rows) {
    if (seenOrderIds.has(order.id)) continue
    seenOrderIds.add(order.id)
    const arrivalDate = dateOnly(order.arrival_date)
    const month = arrivalDate.slice(0, 7)
    const key = atomKey(month, order.customer_id, order.product_id, order.warehouse_id)
    let row = accumulators.get(key)
    if (!row) {
      row = {
        month,
        periodStatus: periodStatus(month, currentMonth),
        customerId: order.customer_id,
        customerCode: order.customer_code,
        customerName: order.customer_name,
        productId: order.product_id,
        productCode: order.product_code,
        productName: order.product_name,
        warehouseId: order.warehouse_id,
        warehouseCode: order.warehouse_code,
        warehouseName: order.warehouse_name,
        baseline: baselineForMonth(month, currentMonth, planSourceKey, frozenByMonth.get(month)),
        planQty: 0,
        orderQty: 0,
        planDetails: [],
        orderDetails: [],
      }
      accumulators.set(key, row)
    }
    const qty = toNumber(order.qty_ton)
    row.orderQty += qty
    row.orderDetails.push({
      orderId: order.id,
      sourceKey: order.source,
      sourceRecordId: order.id,
      arrivalDate,
      qtyTon: toFixedTon(qty),
    })
    sourceDetailCount += 1
    if (sourceDetailCount > sourceDetailLimit) {
      badRequest('当前月份范围的计划与订单明细过多，请缩短月份范围或增加筛选条件')
    }
  }
  if (accumulators.size > MAX_ANALYSIS_ROWS) {
    badRequest(`分析结果超过 ${MAX_ANALYSIS_ROWS} 行，请缩短月份范围或增加筛选条件`)
  }

  const rows = [...accumulators.values()]
    .sort((left, right) => `${left.month}\u0000${left.customerName}\u0000${left.productName}\u0000${left.warehouseName}`
      .localeCompare(`${right.month}\u0000${right.customerName}\u0000${right.productName}\u0000${right.warehouseName}`, 'zh-Hans-CN'))
    .map((row): PlanAnalysisRow => {
      const variance = row.orderQty - row.planQty
      const absoluteError = Math.abs(variance)
      const attainmentRatePct = rate(row.orderQty, row.planQty)
      const accuracyRatePct = row.periodStatus !== 'closed' || row.planQty <= 0.0000005
        ? null
        : Number((Math.max(0, 1 - absoluteError / row.planQty) * 100).toFixed(1))
      return {
        month: row.month,
        periodStatus: row.periodStatus,
        customerId: row.customerId,
        customerCode: row.customerCode,
        customerName: row.customerName,
        productId: row.productId,
        productCode: row.productCode,
        productName: row.productName,
        warehouseId: row.warehouseId,
        warehouseCode: row.warehouseCode,
        warehouseName: row.warehouseName,
        planQtyTon: toFixedTon(row.planQty),
        orderQtyTon: toFixedTon(row.orderQty),
        varianceQtyTon: toFixedTon(variance),
        absoluteErrorQtyTon: toFixedTon(absoluteError),
        attainmentRatePct,
        accuracyRatePct,
        status: statusFor(row.planQty, row.orderQty),
        baseline: row.baseline,
        planDetails: row.planDetails.map((detail) => ({
          ...detail,
          qtyTon: toFixedTon(detail.qtyTon),
        })),
        orderDetails: row.orderDetails,
      }
    })

  return {
    fromMonth,
    toMonth,
    asOfDate,
    planBasis: 'original_100_percent',
    orderDateBasis: 'arrival_date',
    accuracyFormula: 'max(0,1-sum(abs(order-plan))/sum(plan))*100',
    accuracyPeriodBasis: 'closed_months_only',
    rows,
  }
}
