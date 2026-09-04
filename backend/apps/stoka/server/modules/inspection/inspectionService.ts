import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { addDays, dateOnly, daysBetween, endOfIsoWeek, getIsoWeek, isDateOnly, startOfIsoWeek, today as currentDate } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import {
  enteredShipmentArrivalPredicate,
} from '../shared/shipmentArrival.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { planningBufferPercent } from '../shared/inputValidation.js'
import type { Queryable } from '../../shared/types.js'
import {
  expandPlanSupplyDemands,
  listPlanSupplyInputs,
  parsePlanModel,
  planModelLabel,
  type PlanModel,
  type PlanSupplyInputRow,
} from '../customerPlan/customerPlanService.js'
import { getConsumptionRate } from '../inventory/inventoryService.js'
import { getCalculationFreshness } from '../calculation/calculationFreshness.js'

type SkuTrendOrderContributorRow = {
  id: string
  customer_id: string
  customer_name: string
  date: unknown
  qty_ton: string
  box_qty: number
  status: string
  source: string
  remark: string | null
  created_at: unknown
}

type SkuTrendShipmentContributorRow = {
  id: string
  shipment_code: string
  date: unknown
  quantity_ton: string
  eta: unknown
  expected_warehouse_date: unknown
  expected_available_date: unknown
  status: string
  remark: string | null
  updated_at: unknown
}

type FullMatrixGrain = 'week' | 'day'
type MatrixStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'
type RiskLevel = 'P0' | 'P1' | 'P2' | 'P3'

type FullMatrixPeriod = {
  key: string
  label: string
  start: string
  end: string
  isoYear?: number
  isoWeek?: number
}

type RowMeta = {
  productId: string
  productCode: string
  productName: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
}

type FullMatrixSourceRow = RowMeta & {
  event_date: unknown
  qty: string
  buffered_qty?: string | null
  risk_level?: RiskLevel | string | null
  open_alert_count?: number | string | null
}

type FullMatrixInventoryRow = RowMeta & {
  current_inventory_qty_ton: string
}

type FullMatrixDetailOrderRow = {
  id: string
  customer_id: string
  customer_name: string
  outbound_date: unknown
  qty_ton: string
  box_qty: number
  status: string
  source: string
  remark: string | null
  created_at: unknown
}

type FullMatrixDetailInventoryRow = {
  id: string
  on_hand_qty_ton: string
  available_qty_ton: string
  allocated_qty_ton: string
  frozen_qty_ton: string
  safety_stock_qty_ton: string
  balance_date: unknown
  update_source: string
  update_time: unknown
  status: string
}

type FullMatrixDetailShipmentRow = {
  id: string
  shipment_code: string
  quantity_ton: string
  eta: unknown
  expected_warehouse_date: unknown
  expected_available_date: unknown
  inbound_date: unknown
  status: string
  remark: string | null
  updated_at: unknown
}

type FullMatrixAlertRow = {
  id: string
  customer_id: string | null
  product_id: string
  warehouse_id: string
  event_date: unknown
  qty: string
  risk_level: RiskLevel | string | null
}

type ProductMetaRow = {
  id: string
  product_code: string
  product_name: string
}

type WarehouseMetaRow = {
  id: string
  warehouse_code: string
  warehouse_name: string
}

type CellAccumulator = {
  openingBalanceQty: number
  inboundQty: number
  inboundEvents: Map<string, number>
  customerOrderQty: number
  plannedQty: number
  bufferedPlannedQty: number
  uncoveredPlannedQty: number
  projectedDemandQty: number
  shortageQty: number
  projectedBalanceQty: number
  intraPeriodLowestBalanceQty: number
  intraPeriodStockoutDate: string | null
  intraPeriodStockoutGapQty: number
  openAlertCount: number
  alertRiskLevel: RiskLevel | null
  shortageRiskLevel: RiskLevel | null
  riskLevel: RiskLevel | null
  runwayDays: number | null
  status: MatrixStatus
}

type RowAccumulator = RowMeta & {
  rowKey: string
  currentInventoryQty: number
  dailyConsumptionQty: number
  cells: Record<string, CellAccumulator>
  dailyInboundQty: Map<string, number>
  dailyDemandQty: Map<string, number>
  lowestProjectedBalanceQty: number
  earliestRiskDate: string | null
  nearestRiskLevel: RiskLevel | null
  hasRisk: boolean
}

export type PlanScenario = Record<string, string>

const MAX_PLAN_SCENARIO_CUSTOMERS = 100

// 周粒度下整周轧差会掩盖“出库日早于到货日”的透支；逐日走余额才能暴露这种断供
const INTRA_PERIOD_STOCKOUT_EPSILON = 0.0005

function addDailyQty(bucket: Map<string, number>, date: string, qty: number) {
  bucket.set(date, (bucket.get(date) ?? 0) + qty)
}

function addGroupedItem<T>(bucket: Map<string, T[]>, date: unknown, item: T) {
  const key = dateOnly(date)
  bucket.set(key, [...(bucket.get(key) ?? []), item])
}

const riskRank: Record<RiskLevel, number> = { P0: 0, P1: 1, P2: 2, P3: 3 }

function parseFilterList(value: unknown) {
  if (value === undefined || value === null || value === '') return []
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseBoolean(value: unknown) {
  if (value === undefined || value === null || value === '') return false
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase())
}

// 推演参数只存在于本次读取中；使用 100% 原计划基准和精确十进制百分比边界。
export function parsePlanScenario(value: unknown, options: { includeBaseline?: boolean } = {}): PlanScenario {
  if (value === undefined || value === null || value === '') return {}

  let candidate: unknown = value
  if (typeof value === 'string') {
    try {
      candidate = JSON.parse(value)
    } catch {
      badRequest('计划推演参数必须是 JSON 对象')
    }
  }
  if (!candidate || Array.isArray(candidate) || typeof candidate !== 'object') {
    badRequest('计划推演参数必须是 JSON 对象')
  }
  const prototype = Object.getPrototypeOf(candidate)
  if (prototype !== Object.prototype && prototype !== null) {
    badRequest('计划推演参数必须是 JSON 对象')
  }

  const entries = Object.entries(candidate)
  if (entries.length > MAX_PLAN_SCENARIO_CUSTOMERS) {
    badRequest(`计划推演客户不能超过 ${MAX_PLAN_SCENARIO_CUSTOMERS} 个`)
  }

  const normalized: PlanScenario = Object.create(null) as PlanScenario
  for (const [customerId, percent] of entries.sort(([left], [right]) => left.localeCompare(right))) {
    if (!customerId.trim() || customerId.length > 128 || customerId !== customerId.trim()) {
      badRequest('计划推演客户标识不正确')
    }
    const normalizedPercent = planningBufferPercent(percent, '计划推演比例')
    if (options.includeBaseline || normalizedPercent !== '100.00') normalized[customerId] = normalizedPercent
  }
  return normalized
}

function scenarioPlanShares(
  scenario: PlanScenario,
  customerId: string,
  splitShare: number,
) {
  const factor = Number(scenario[customerId] ?? '100.00') / 100
  const plannedQty = splitShare * factor
  // 客户倍率是唯一放大来源，不叠加历史预留；订单接管已在剩余时间窗处理。
  const bufferedQty = plannedQty
  return { plannedQty, bufferedQty }
}

function inClause(params: unknown[], expression: string, values: string[]) {
  if (!values.length) return
  const placeholders = values.map((_, index) => `$${params.length + index + 1}`).join(', ')
  params.push(...values)
  return `${expression} in (${placeholders})`
}

function addListFilter(params: unknown[], clause: string[], expression: string, values: string[]) {
  const clauseText = inClause(params, expression, values)
  if (clauseText) clause.push(clauseText)
}

function addProductScopeValues(params: unknown[], productIds: string[] | null) {
  if (productIds === null) return null
  if (productIds.length === 0) return []
  const placeholders = productIds.map((_, index) => `$${params.length + index + 1}`)
  params.push(...productIds)
  return placeholders
}

function productScopeCondition(expression: string, placeholders: string[] | null) {
  if (placeholders === null) return null
  if (placeholders.length === 0) return 'false'
  return `${expression} in (${placeholders.join(', ')})`
}

function addProductScopeFilter(params: unknown[], filters: string[], expression: string, productIds: string[] | null) {
  const condition = productScopeCondition(expression, addProductScopeValues(params, productIds))
  if (condition) filters.push(condition)
}

async function acceptedProductIdsForCustomers(pool: Queryable, customerIds: string[]) {
  if (customerIds.length === 0) return []
  const params: unknown[] = []
  const customerClause = inClause(params, 'customer_id', customerIds)
  const result = await pool.query<{ product_id: string }>(
    `select distinct product_id
     from (
       select product_id
       from product_customer_bindings
       where ${customerClause ?? 'false'}
       union
       select substitute_product_id as product_id
       from product_customer_substitutions
       where ${customerClause ?? 'false'}
     ) visible_products
     order by product_id`,
    params,
  )
  return result.rows.map((row) => row.product_id)
}

async function canSeeProductForCustomers(pool: Queryable, productId: string, customerIds: string[]) {
  if (customerIds.length === 0) return true
  const scopedProductIds = await acceptedProductIdsForCustomers(pool, customerIds)
  return scopedProductIds.includes(productId)
}

// 未接管计划尾段按整周期日速率线性分摊到 [from, to] 内的每一天；
// 接管段与过去日期不再产生计划需求，由真实订单表达。
function accumulatePlanDailyShares(input: {
  rows: PlanSupplyInputRow[]
  planModel: PlanModel
  from: string
  to: string
  add: (row: PlanSupplyInputRow, date: string, splitShare: number, bufferedShare: number) => void
}) {
  const rowBySplit = new Map(input.rows.map((row) => [row.splitId, row]))
  for (const point of expandPlanSupplyDemands(input.rows, input.planModel)) {
    if (point.demandDate < input.from || point.demandDate > input.to) continue
    const row = rowBySplit.get(point.splitId)
    if (!row) continue
    input.add(row, point.demandDate, point.splitQtyTon, point.bufferedQtyTon)
  }
}

function buildFullMatrixPeriods(from: string, to: string, grain: FullMatrixGrain): FullMatrixPeriod[] {
  const totalDays = daysBetween(from, to)
  if (totalDays < 0) {
    badRequest('结束日期不能早于开始日期')
  }

  if (grain === 'day') {
    if (totalDays > 91) {
      badRequest('按日检视时间段不能超过 92 天')
    }
    return Array.from({ length: totalDays + 1 }, (_, index) => {
      const day = addDays(from, index)
      return { key: day, label: `${day.slice(5, 7)}/${day.slice(8, 10)}`, start: day, end: day }
    })
  }

  const periods: FullMatrixPeriod[] = []
  for (let cursor = startOfIsoWeek(from); cursor <= to; cursor = addDays(cursor, 7)) {
    const end = endOfIsoWeek(cursor)
    const { isoYear, isoWeek } = getIsoWeek(cursor)
    periods.push({
      key: cursor,
      label: `W${isoWeek} ${cursor.slice(5)}~${end.slice(5)}`,
      start: cursor,
      end,
      isoYear,
      isoWeek,
    })
  }
  if (periods.length > 13) {
    badRequest('按周检视时间段不能超过 13 周')
  }
  return periods
}

function periodKeyForDate(date: unknown, periods: FullMatrixPeriod[]) {
  const value = dateOnly(date)
  return periods.find((period) => value >= period.start && value <= period.end)?.key ?? null
}

function emptyCell(): CellAccumulator {
  return {
    openingBalanceQty: 0,
    inboundQty: 0,
    inboundEvents: new Map(),
    customerOrderQty: 0,
    plannedQty: 0,
    bufferedPlannedQty: 0,
    uncoveredPlannedQty: 0,
    projectedDemandQty: 0,
    shortageQty: 0,
    projectedBalanceQty: 0,
    intraPeriodLowestBalanceQty: 0,
    intraPeriodStockoutDate: null,
    intraPeriodStockoutGapQty: 0,
    openAlertCount: 0,
    alertRiskLevel: null,
    shortageRiskLevel: null,
    riskLevel: null,
    runwayDays: null,
    status: 'none',
  }
}

function normalizeRiskLevel(value: unknown): RiskLevel | null {
  if (value === 'P0' || value === 'P1' || value === 'P2' || value === 'P3') return value
  return null
}

function minRiskLevel(left: RiskLevel | null, right: RiskLevel | null): RiskLevel | null {
  if (!left) return right
  if (!right) return left
  return riskRank[left] <= riskRank[right] ? left : right
}

function statusFromCell(cell: CellAccumulator, simulatedFromBalancesOnly = false): MatrixStatus {
  // 期末余量为负即断供，优先级最高，保持与汇总“最早断货”口径一致；
  // 周期内任一日透支（如出库日早于到货日）同样按断供处理
  if (cell.projectedBalanceQty < 0 || cell.intraPeriodStockoutDate) return 'missing'
  if (simulatedFromBalancesOnly) {
    return cell.plannedQty > 0 || cell.customerOrderQty > 0 || cell.inboundQty > 0 ? 'covered' : 'none'
  }
  if (cell.shortageQty > 0) {
    if (cell.shortageRiskLevel === 'P0') return 'missing'
    if (cell.shortageRiskLevel === 'P1') return 'critical'
    if (cell.shortageRiskLevel === 'P2') return 'risk'
    return 'warning'
  }
  if (cell.alertRiskLevel === 'P0' || cell.alertRiskLevel === 'P1') return 'risk'
  if (cell.alertRiskLevel === 'P2' || cell.alertRiskLevel === 'P3') return 'warning'
  if (cell.runwayDays !== null) {
    if (cell.runwayDays <= 0) return 'missing'
    if (cell.runwayDays <= 7) return 'critical'
    if (cell.runwayDays <= 14) return 'risk'
    if (cell.runwayDays <= 30) return 'warning'
    return 'covered'
  }
  return cell.plannedQty > 0 || cell.customerOrderQty > 0 || cell.inboundQty > 0 ? 'covered' : 'none'
}

function publicCell(cell: CellAccumulator, period: FullMatrixPeriod) {
  return {
    periodKey: period.key,
    periodLabel: period.label,
    periodStart: period.start,
    periodEnd: period.end,
    openingBalanceQtyTon: toFixedTon(cell.openingBalanceQty),
    inboundQtyTon: toFixedTon(cell.inboundQty),
    inboundEvents: [...cell.inboundEvents.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, qty]) => ({ date, qtyTon: toFixedTon(qty) })),
    intraPeriodLowestBalanceQtyTon: toFixedTon(cell.intraPeriodLowestBalanceQty),
    intraPeriodStockoutDate: cell.intraPeriodStockoutDate,
    intraPeriodStockoutGapQtyTon: toFixedTon(cell.intraPeriodStockoutGapQty),
    customerOrderQtyTon: toFixedTon(cell.customerOrderQty),
    actualPickupQtyTon: toFixedTon(cell.customerOrderQty),
    plannedQtyTon: toFixedTon(cell.plannedQty),
    bufferedPlannedQtyTon: toFixedTon(cell.bufferedPlannedQty),
    uncoveredPlannedQtyTon: toFixedTon(cell.uncoveredPlannedQty),
    projectedDemandQtyTon: toFixedTon(cell.projectedDemandQty),
    shortageQtyTon: toFixedTon(cell.shortageQty),
    openAlertCount: cell.openAlertCount,
    alertRiskLevel: cell.alertRiskLevel,
    riskLevel: cell.riskLevel,
    status: cell.status,
    netChangeQtyTon: toFixedTon(cell.inboundQty - cell.projectedDemandQty),
    projectedBalanceQtyTon: toFixedTon(cell.projectedBalanceQty),
    runwayDays: cell.runwayDays === null ? null : Number(cell.runwayDays.toFixed(1)),
  }
}

function requiredDate(value: unknown, label: string) {
  const text = dateOnly(value)
  if (!isDateOnly(text)) {
    badRequest(`${label}格式不正确`)
  }
  return text
}

function requiredText(value: unknown, label: string) {
  const text = String(value ?? '').trim()
  if (!text) {
    badRequest(`请选择${label}`)
  }
  return text
}

// 观察日决定计划生命周期与接管截断；默认取服务端当天，测试与复盘可显式传入。
function observationDate(value: unknown) {
  if (value === undefined || value === null || value === '') return currentDate()
  return requiredDate(value, '观察日期')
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
  const planScenario = parsePlanScenario(query.planScenario)
  const productId = query.productId ? String(query.productId) : null
  const from = requiredDate(query.from, '开始日期')
  const to = requiredDate(query.to, '结束日期')
  const planModel = parsePlanModel(query.planModel)
  const customerId = query.customerId ? String(query.customerId) : null
  const customerIds = parseFilterList(query.customerIds)
  const warehouseId = query.warehouseId ? String(query.warehouseId) : null
  const visibilityCustomerIds = customerId ? [customerId] : customerIds
  const scopedProductIds = visibilityCustomerIds.length
    ? await acceptedProductIdsForCustomers(pool, visibilityCustomerIds)
    : null
  if (productId && scopedProductIds !== null && !scopedProductIds.includes(productId)) {
    badRequest('该客户未供应该产品')
  }
  const dates = dateRange(from, to)
  const today = observationDate(query.today)
  const openingValues: unknown[] = [productId, warehouseId]
  const openingFilters: string[] = []
  addProductScopeFilter(openingValues, openingFilters, 'i.product_id', scopedProductIds)
  const openingScopeClause = openingFilters.length ? `and ${openingFilters.join(' and ')}` : ''

  const opening = await pool.query<{ qty: string }>(
    `select coalesce(sum(on_hand_qty_ton - allocated_qty_ton - frozen_qty_ton), 0) as qty
     from inventories i
     where ($1::text is null or i.product_id = $1)
       ${openingScopeClause}
       and i.status = 'normal'
       and ($2::text is null or i.warehouse_id = $2)`,
    openingValues,
  )
  const currentInventoryQty = toNumber(opening.rows[0]?.qty)
  const snapshotValues: unknown[] = [productId, warehouseId, from]
  const snapshotFilters: string[] = []
  addProductScopeFilter(snapshotValues, snapshotFilters, 'i.product_id', scopedProductIds)
  const snapshotScopeClause = snapshotFilters.length ? `and ${snapshotFilters.join(' and ')}` : ''
  const openingSnapshot = await pool.query<{ qty: string; snapshot_count: string; expected_count: string }>(
    `with scoped_inventory as (
       select distinct i.warehouse_id, i.product_id
       from inventories i
       where ($1::text is null or i.product_id = $1)
         ${snapshotScopeClause}
         and i.status = 'normal'
         and ($2::text is null or i.warehouse_id = $2)
     ),
     latest as (
       select snap.warehouse_id, snap.product_id, max(snap.snapshot_at) as snapshot_at
       from inventory_snapshots snap
       join scoped_inventory scoped on scoped.warehouse_id = snap.warehouse_id
         and scoped.product_id = snap.product_id
       where snap.balance_date = $3::date
       group by snap.warehouse_id, snap.product_id
     )
     select coalesce(sum(snap.on_hand_qty_ton - snap.allocated_qty_ton - snap.frozen_qty_ton), 0) as qty,
            count(snap.id)::int as snapshot_count,
            (select count(*)::int from scoped_inventory) as expected_count
     from scoped_inventory scoped
     left join latest on latest.warehouse_id = scoped.warehouse_id
       and latest.product_id = scoped.product_id
     left join inventory_snapshots snap on snap.warehouse_id = latest.warehouse_id
       and snap.product_id = latest.product_id
       and snap.snapshot_at = latest.snapshot_at`,
    snapshotValues,
  )
  const snapshotCount = Number(openingSnapshot.rows[0]?.snapshot_count ?? 0)
  const expectedSnapshotCount = Number(openingSnapshot.rows[0]?.expected_count ?? 0)
  const hasCompleteOpeningSnapshot = from < today && expectedSnapshotCount > 0 && snapshotCount === expectedSnapshotCount

  const planSupply = (await listPlanSupplyInputs(pool, {
    today,
    productId: productId ?? undefined,
    warehouseId: warehouseId ?? undefined,
    customerId: customerId ?? undefined,
    validOnly: true,
  })).filter((row) =>
    (!customerIds.length || customerIds.includes(row.customerId)) &&
    (scopedProductIds === null || scopedProductIds.includes(row.productId)))
  const plannedByDate = new Map<string, number>()
  const bufferedByDate = new Map<string, number>()
  accumulatePlanDailyShares({
    rows: planSupply,
    planModel,
    from,
    to,
    add: (row, date, splitShare) => {
      const shares = scenarioPlanShares(planScenario, row.customerId, splitShare)
      plannedByDate.set(date, (plannedByDate.get(date) ?? 0) + shares.plannedQty)
      bufferedByDate.set(date, (bufferedByDate.get(date) ?? 0) + shares.bufferedQty)
    },
  })

  const pickupParams: unknown[] = [productId, from, to]
  const pickupFilters: string[] = []
  addProductScopeFilter(pickupParams, pickupFilters, 'ap.product_id', scopedProductIds)
  if (warehouseId) {
    pickupParams.push(warehouseId)
    pickupFilters.push(`warehouse_id = $${pickupParams.length}`)
  }
  if (customerId) {
    pickupParams.push(customerId)
    pickupFilters.push(`ap.customer_id = $${pickupParams.length}`)
  } else if (customerIds.length) {
    addListFilter(pickupParams, pickupFilters, 'ap.customer_id', customerIds)
  }
  const pickupFilterClause = pickupFilters.length ? `and ${pickupFilters.join(' and ')}` : ''
  const orderRows = await pool.query<SkuTrendOrderContributorRow>(
    `select ap.id, ap.customer_id, c.customer_name, ap.outbound_date as date, ap.qty_ton,
            ap.box_qty, ap.status, ap.source, ap.remark, ap.created_at
     from actual_pickups ap
     join customers c on c.id = ap.customer_id
     where ($1::text is null or ap.product_id = $1)
       and ap.status = 'posted'
       and ap.outbound_date >= $2
       and ap.outbound_date <= $3
       ${pickupFilterClause}
     order by ap.outbound_date, c.customer_name, ap.created_at, ap.id`,
    pickupParams,
  )
  const customerOrdersByDate = new Map<string, Array<{
    id: string
    customerId: string
    customerName: string
    qtyTon: string
    boxQty: number
    outboundDate: string
    status: string
    source: string
    remark: string | null
  }>>()
  const orderByDate = new Map<string, number>()
  for (const row of orderRows.rows) {
    const date = dateOnly(row.date)
    addDailyQty(orderByDate, date, toNumber(row.qty_ton))
    addGroupedItem(customerOrdersByDate, date, {
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      qtyTon: toFixedTon(toNumber(row.qty_ton)),
      boxQty: Number(row.box_qty ?? 0),
      outboundDate: date,
      status: row.status,
      source: row.source,
      remark: row.remark,
    })
  }

  const usesBackCalculatedOpening = from < today && !hasCompleteOpeningSnapshot
  const enteredShipmentDateExpression = 'coalesce(entry_snap.balance_date, s.inventory_entered_at::date)'
  const enteredShipmentDateClause = hasCompleteOpeningSnapshot
    ? `and $5::date < ${enteredShipmentDateExpression}`
    : usesBackCalculatedOpening
      ? `and $5::date <= ${enteredShipmentDateExpression}`
      : 'and false'
  const inboundValues: unknown[] = [productId, from, to, warehouseId, from]
  const inboundFilters: string[] = []
  addProductScopeFilter(inboundValues, inboundFilters, 's.product_id', scopedProductIds)
  const inboundScopeClause = inboundFilters.length ? `and ${inboundFilters.join(' and ')}` : ''
  const inboundRows = await pool.query<SkuTrendShipmentContributorRow>(
    `with scoped_shipments as (
       select s.id, s.shipment_code,
              coalesce(s.expected_warehouse_date, s.expected_available_date) as date,
              s.quantity_ton, s.eta, s.expected_warehouse_date, s.expected_available_date,
              s.status, s.remark, s.updated_at
       from ${weeklyShipmentSupplySql()} s
       where ($1::text is null or s.product_id = $1)
         ${inboundScopeClause}
         and s.status not in ('cancelled', 'deleted')
         and ($4::text is null or s.target_warehouse_id = $4)
       union all
       select s.id, s.shipment_code,
              coalesce(entry_snap.balance_date, s.inventory_entered_at::date) as date,
              s.quantity_ton, s.eta, s.expected_warehouse_date, s.expected_available_date,
              s.status, s.remark, s.updated_at
       from shipments s
       left join inventory_snapshots entry_snap on entry_snap.id = s.inventory_entry_snapshot_id
       where ($1::text is null or s.product_id = $1)
         ${inboundScopeClause}
         and s.status not in ('cancelled', 'deleted')
         and ${enteredShipmentArrivalPredicate('s')}
         ${enteredShipmentDateClause}
         and ($4::text is null or s.target_warehouse_id = $4)
     )
     select id, shipment_code, to_char(date, 'YYYY-MM-DD') as date, quantity_ton, to_char(eta, 'YYYY-MM-DD') as eta,
            to_char(expected_warehouse_date, 'YYYY-MM-DD') as expected_warehouse_date,
            to_char(expected_available_date, 'YYYY-MM-DD') as expected_available_date, status, remark, updated_at
     from scoped_shipments
     where date >= $2
       and date <= $3
     order by date, shipment_code, id`,
    inboundValues,
  )
  const inboundShipmentsByDate = new Map<string, Array<{
    id: string
    shipmentCode: string
    qtyTon: string
    inboundDate: string
    eta: string
    expectedWarehouseDate: string
    expectedAvailableDate: string
    status: string
    remark: string | null
  }>>()
  const inboundByDate = new Map<string, number>()
  for (const row of inboundRows.rows) {
    const date = dateOnly(row.date)
    addDailyQty(inboundByDate, date, toNumber(row.quantity_ton))
    addGroupedItem(inboundShipmentsByDate, date, {
      id: row.id,
      shipmentCode: row.shipment_code,
      qtyTon: toFixedTon(toNumber(row.quantity_ton)),
      inboundDate: date,
      eta: dateOnly(row.eta),
      expectedWarehouseDate: dateOnly(row.expected_warehouse_date),
      expectedAvailableDate: dateOnly(row.expected_available_date),
      status: row.status,
      remark: row.remark,
    })
  }

  let openingInventoryQty = hasCompleteOpeningSnapshot ? toNumber(openingSnapshot.rows[0]?.qty) : currentInventoryQty
  if (from < today && !hasCompleteOpeningSnapshot) {
    const fallbackValues: unknown[] = [productId, from, today, warehouseId]
    const fallbackProductPlaceholders = addProductScopeValues(fallbackValues, scopedProductIds)
    const fallbackInboundProductScope = productScopeCondition('ship.product_id', fallbackProductPlaceholders)
    const fallbackOrderProductScope = productScopeCondition('ap.product_id', fallbackProductPlaceholders)
    const fallbackOrderFilters: string[] = []
    if (customerId) {
      fallbackValues.push(customerId)
      fallbackOrderFilters.push(`ap.customer_id = $${fallbackValues.length}`)
    } else if (customerIds.length) {
      addListFilter(fallbackValues, fallbackOrderFilters, 'ap.customer_id', customerIds)
    }
    const fallbackOrderFilterClause = fallbackOrderFilters.length ? `and ${fallbackOrderFilters.join(' and ')}` : ''
    const fallbackRows = await pool.query<{ inbound_qty: string; order_qty: string }>(
      `select
         coalesce((
           select sum(ship.quantity_ton)
           from shipments ship
           left join inventory_snapshots entry_snap on entry_snap.id = ship.inventory_entry_snapshot_id
           where ($1::text is null or ship.product_id = $1)
             ${fallbackInboundProductScope ? `and ${fallbackInboundProductScope}` : ''}
             and ship.status not in ('cancelled', 'deleted')
             and ${enteredShipmentArrivalPredicate('ship')}
             and coalesce(entry_snap.balance_date, ship.inventory_entered_at::date) >= $2
             and coalesce(entry_snap.balance_date, ship.inventory_entered_at::date) < $3
             and ($4::text is null or ship.target_warehouse_id = $4)
         ), 0) as inbound_qty,
         coalesce((
           select sum(qty_ton)
           from actual_pickups ap
           where ($1::text is null or ap.product_id = $1)
             ${fallbackOrderProductScope ? `and ${fallbackOrderProductScope}` : ''}
             and ap.status = 'posted'
             and ap.outbound_date >= $2
             and ap.outbound_date < $3
             and ($4::text is null or ap.warehouse_id = $4)
             ${fallbackOrderFilterClause}
         ), 0) as order_qty`,
      fallbackValues,
    )
    const netChangeSinceFrom = toNumber(fallbackRows.rows[0]?.inbound_qty) - toNumber(fallbackRows.rows[0]?.order_qty)
    openingInventoryQty = currentInventoryQty - netChangeSinceFrom
  }

  let inventoryBalance = openingInventoryQty
  const points = dates.map((date) => {
    const openingBalance = inventoryBalance
    const inboundQty = inboundByDate.get(date) ?? 0
    const plannedQty = plannedByDate.get(date) ?? 0
    const customerOrderQty = orderByDate.get(date) ?? 0
    const uncoveredPlannedQty = plannedQty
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
      inboundShipments: inboundShipmentsByDate.get(date) ?? [],
      customerOrders: customerOrdersByDate.get(date) ?? [],
      netChangeQtyTon: toFixedTon(inboundQty - projectedDemandQty),
      inventoryBalanceQtyTon: toFixedTon(inventoryBalance),
    }
  })

  return {
    productId,
    customerId,
    warehouseId,
    planModel,
    planModelLabel: planModelLabel(planModel),
    from,
    to,
    openingInventoryQtyTon: toFixedTon(openingInventoryQty),
    planScenario,
    openingInventoryWarning: !hasCompleteOpeningSnapshot
      ? '当前时间段没有期初库存快照，库存余量以当前库存倒推，仅供参考'
      : null,
    points,
  }
}

export async function getFullMatrixDetail(pool: Queryable, query: Record<string, unknown>) {
  const customerId = query.customerId ? String(query.customerId) : null
  const customerIds = parseFilterList(query.customerIds)
  const productId = requiredText(query.productId, '产品')
  const warehouseId = requiredText(query.warehouseId, '大仓')
  const from = requiredDate(query.from, '开始日期')
  const to = requiredDate(query.to, '结束日期')
  const planModel = parsePlanModel(query.planModel)
  const today = observationDate(query.today)
  const planScenario = parsePlanScenario(query.planScenario)

  if (daysBetween(from, to) < 0) {
    badRequest('结束日期不能早于开始日期')
  }

  if (customerId) {
    const binding = await pool.query(
      `select 1
       from product_customer_bindings
       where customer_id = $1 and product_id = $2`,
      [customerId, productId],
    )
    if (binding.rowCount === 0) {
      badRequest('该客户未供应该产品')
    }
  } else if (!(await canSeeProductForCustomers(pool, productId, customerIds))) {
    badRequest('该客户未供应该产品')
  }

  const scopedCustomerIds = customerId ? [customerId] : customerIds
  const orderParams: unknown[] = [productId, warehouseId, from, to]
  const orderFilters: string[] = []
  addListFilter(orderParams, orderFilters, 'ap.customer_id', scopedCustomerIds)
  const customerFilterClause = orderFilters.length ? `and ${orderFilters.join(' and ')}` : ''
  const orders = await pool.query<FullMatrixDetailOrderRow>(
    `select ap.id, ap.customer_id, c.customer_name, ap.outbound_date, ap.qty_ton, ap.box_qty,
            ap.status, ap.source, ap.remark, ap.created_at
     from actual_pickups ap
     join customers c on c.id = ap.customer_id
     join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
     where ap.product_id = $1
       and ap.warehouse_id = $2
       and ap.status = 'posted'
       and ap.outbound_date >= $3
       and ap.outbound_date <= $4
       ${customerFilterClause}
     order by ap.outbound_date, c.customer_name, ap.created_at, ap.id`,
    orderParams,
  )

  const planRows = (await listPlanSupplyInputs(pool, {
    today,
    customerId: customerId ?? undefined,
    productId,
    warehouseId,
    validOnly: true,
  })).filter((row) => !customerIds.length || customerIds.includes(row.customerId))
  const planRowsBySplit = new Map(planRows.map((row) => [row.splitId, row]))
  const plans = expandPlanSupplyDemands(planRows, planModel).flatMap((point) => {
    if (point.demandDate < from || point.demandDate > to) return []
    const row = planRowsBySplit.get(point.splitId)
    if (!row) return []
    const scenarioShares = scenarioPlanShares(planScenario, row.customerId, point.splitQtyTon)
    return [{
      splitId: row.splitId,
      planId: row.planId,
      planModel,
      customerId: row.customerId,
      customerName: row.customerName ?? row.customerId,
      warehouseId: row.warehouseId,
      productId: row.productId,
      planStartDate: row.planStartDate,
      planEndDate: row.planEndDate,
      lifecycleStatus: row.lifecycleStatus,
      orderHorizon: row.horizon,
      remainingStartDate: row.remainingStartDate,
      remainingEndDate: row.remainingEndDate,
      periodStart: point.demandDate,
      periodEnd: point.demandDate,
      periodPlannedQtyTon: toFixedTon(scenarioShares.plannedQty),
      periodBufferedQtyTon: toFixedTon(scenarioShares.bufferedQty),
      splitQtyTon: toFixedTon(row.splitQtyTon),
      bufferedQtyTon: toFixedTon(row.bufferedQtyTon),
    }]
  })

  const inventories = await pool.query<FullMatrixDetailInventoryRow>(
    `select id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
            safety_stock_qty_ton, balance_date, update_source, update_time, status
     from inventories
     where product_id = $1
       and warehouse_id = $2
       and status = 'normal'
     order by update_time desc, id`,
    [productId, warehouseId],
  )

  const shipments = await pool.query<FullMatrixDetailShipmentRow>(
    `select id, shipment_code, quantity_ton, to_char(eta, 'YYYY-MM-DD') as eta,
            to_char(expected_warehouse_date, 'YYYY-MM-DD') as expected_warehouse_date,
            to_char(expected_available_date, 'YYYY-MM-DD') as expected_available_date,
            to_char(coalesce(expected_warehouse_date, expected_available_date), 'YYYY-MM-DD') as inbound_date,
            status, remark, updated_at
     from ${weeklyShipmentSupplySql()} shipments
     where product_id = $1
       and target_warehouse_id = $2
       and status not in ('cancelled', 'deleted')
       and coalesce(expected_warehouse_date, expected_available_date) >= $3
       and coalesce(expected_warehouse_date, expected_available_date) <= $4
     order by coalesce(expected_warehouse_date, expected_available_date), shipment_code, id`,
    [productId, warehouseId, from, to],
  )

  return {
    context: {
      customerId,
      customerIds: scopedCustomerIds,
      productId,
      warehouseId,
      from,
      to,
      today,
      planModel,
      planModelLabel: planModelLabel(planModel),
      planScenario,
    },
    orders: orders.rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      outboundDate: dateOnly(row.outbound_date),
      qtyTon: toFixedTon(toNumber(row.qty_ton)),
      boxQty: Number(row.box_qty),
      status: row.status,
      source: row.source,
      remark: row.remark,
      createdAt: row.created_at,
    })),
    plans,
    inventories: inventories.rows.map((row) => ({
      id: row.id,
      onHandQtyTon: toFixedTon(toNumber(row.on_hand_qty_ton)),
      availableQtyTon: toFixedTon(toNumber(row.available_qty_ton)),
      allocatedQtyTon: toFixedTon(toNumber(row.allocated_qty_ton)),
      frozenQtyTon: toFixedTon(toNumber(row.frozen_qty_ton)),
      safetyStockQtyTon: toFixedTon(toNumber(row.safety_stock_qty_ton)),
      balanceDate: row.balance_date ? dateOnly(row.balance_date) : null,
      updateSource: row.update_source,
      updateTime: row.update_time,
      status: row.status,
    })),
    shipments: shipments.rows.map((row) => ({
      id: row.id,
      shipmentCode: row.shipment_code,
      inboundDate: dateOnly(row.inbound_date),
      quantityTon: toFixedTon(toNumber(row.quantity_ton)),
      eta: row.eta ? dateOnly(row.eta) : null,
      expectedWarehouseDate: row.expected_warehouse_date ? dateOnly(row.expected_warehouse_date) : null,
      expectedAvailableDate: dateOnly(row.expected_available_date),
      status: row.status,
      remark: row.remark,
      updatedAt: row.updated_at,
    })),
  }
}

export async function getFullMatrix(pool: Queryable, query: Record<string, unknown>) {
  const planModel = parsePlanModel(query.planModel)
  const from = requiredDate(query.from, '开始日期')
  const to = requiredDate(query.to, '结束日期')
  const grainText = String(query.grain ?? 'week')
  if (grainText !== 'week' && grainText !== 'day') {
    badRequest('检视颗粒度只能是 week 或 day')
  }
  const grain = grainText as FullMatrixGrain
  const periods = buildFullMatrixPeriods(from, to, grain)
  const planScenario = parsePlanScenario(query.planScenario)
  const hasPlanScenario = Object.keys(planScenario).length > 0
  const calculationFreshness = await getCalculationFreshness(pool)
  const customerIds = parseFilterList(query.customerIds)
  const productIds = parseFilterList(query.productIds)
  const warehouseIds = parseFilterList(query.warehouseIds)
  const riskOnly = parseBoolean(query.riskOnly)
  const rows = new Map<string, RowAccumulator>()

  const ensureRow = (meta: RowMeta) => {
    const rowKey = `${meta.productId}::${meta.warehouseId}`
    const existing = rows.get(rowKey)
    if (existing) return existing
    const cells = Object.fromEntries(periods.map((period) => [period.key, emptyCell()]))
    const row: RowAccumulator = {
      ...meta,
      rowKey,
      currentInventoryQty: 0,
      dailyConsumptionQty: 0,
      cells,
      dailyInboundQty: new Map(),
      dailyDemandQty: new Map(),
      lowestProjectedBalanceQty: 0,
      earliestRiskDate: null,
      nearestRiskLevel: null,
      hasRisk: false,
    }
    rows.set(rowKey, row)
    return row
  }

  const planSupply = (await listPlanSupplyInputs(pool, { today: observationDate(query.today), validOnly: true })).filter((row) => (
    (!customerIds.length || customerIds.includes(row.customerId)) &&
    (!productIds.length || productIds.includes(row.productId)) &&
    (!warehouseIds.length || warehouseIds.includes(row.warehouseId))
  ))

  const orderValues: unknown[] = [from, to]
  const orderFilters: string[] = []
  addListFilter(orderValues, orderFilters, 'ap.customer_id', customerIds)
  addListFilter(orderValues, orderFilters, 'ap.product_id', productIds)
  addListFilter(orderValues, orderFilters, 'ap.warehouse_id', warehouseIds)
  const orderFilterClause = orderFilters.length ? `and ${orderFilters.join(' and ')}` : ''
  const orders = await pool.query<FullMatrixSourceRow>(
    `select ap.product_id as "productId",
            p.product_code as "productCode",
            p.product_name as "productName",
            ap.warehouse_id as "warehouseId",
            w.warehouse_code as "warehouseCode",
            w.warehouse_name as "warehouseName",
            ap.outbound_date as event_date,
            coalesce(sum(ap.qty_ton), 0) as qty
     from actual_pickups ap
     join products p on p.id = ap.product_id
     join warehouses w on w.id = ap.warehouse_id
     join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
     where ap.status = 'posted'
       and p.status = 'active'
       and w.status = 'active'
       and ap.outbound_date >= $1
       and ap.outbound_date <= $2
       ${orderFilterClause}
     group by ap.product_id, p.product_code, p.product_name,
              ap.warehouse_id, w.warehouse_code, w.warehouse_name, ap.outbound_date`,
    orderValues,
  )

  const inventoryValues: unknown[] = []
  const inventoryFilters: string[] = []
  addListFilter(inventoryValues, inventoryFilters, 'i.product_id', productIds)
  addListFilter(inventoryValues, inventoryFilters, 'i.warehouse_id', warehouseIds)
  if (customerIds.length) {
    const scopedProductIds = await acceptedProductIdsForCustomers(pool, customerIds)
    if (scopedProductIds.length) {
      addListFilter(inventoryValues, inventoryFilters, 'i.product_id', scopedProductIds)
    } else {
      inventoryFilters.push('false')
    }
  }
  const inventoryFilterClause = inventoryFilters.length ? `and ${inventoryFilters.join(' and ')}` : ''
  const inventories = await pool.query<FullMatrixInventoryRow>(
    `select i.product_id as "productId",
            p.product_code as "productCode",
            p.product_name as "productName",
            i.warehouse_id as "warehouseId",
            w.warehouse_code as "warehouseCode",
            w.warehouse_name as "warehouseName",
            coalesce(sum(i.on_hand_qty_ton - i.allocated_qty_ton - i.frozen_qty_ton), 0) as current_inventory_qty_ton
     from inventories i
     join products p on p.id = i.product_id
     join warehouses w on w.id = i.warehouse_id
     where i.status = 'normal'
       and p.status = 'active'
       and w.status = 'active'
       ${inventoryFilterClause}
     group by i.product_id, p.product_code, p.product_name,
              i.warehouse_id, w.warehouse_code, w.warehouse_name`,
    inventoryValues,
  )

  const inboundValues: unknown[] = [from, to]
  const inboundFilters: string[] = []
  addListFilter(inboundValues, inboundFilters, 'sh.product_id', productIds)
  addListFilter(inboundValues, inboundFilters, 'sh.target_warehouse_id', warehouseIds)
  if (customerIds.length) {
    const scopedProductIds = await acceptedProductIdsForCustomers(pool, customerIds)
    if (scopedProductIds.length) {
      addListFilter(inboundValues, inboundFilters, 'sh.product_id', scopedProductIds)
    } else {
      inboundFilters.push('false')
    }
  }
  const inboundFilterClause = inboundFilters.length ? `and ${inboundFilters.join(' and ')}` : ''
  const inbounds = await pool.query<FullMatrixSourceRow>(
    `select sh.product_id as "productId",
            p.product_code as "productCode",
            p.product_name as "productName",
            sh.target_warehouse_id as "warehouseId",
            w.warehouse_code as "warehouseCode",
            w.warehouse_name as "warehouseName",
            to_char(coalesce(sh.expected_warehouse_date, sh.expected_available_date), 'YYYY-MM-DD') as event_date,
            coalesce(sum(sh.quantity_ton), 0) as qty
     from ${weeklyShipmentSupplySql()} sh
     join products p on p.id = sh.product_id
     join warehouses w on w.id = sh.target_warehouse_id
     where sh.status not in ('cancelled', 'deleted')
       and p.status = 'active'
       and w.status = 'active'
       and coalesce(sh.expected_warehouse_date, sh.expected_available_date) >= $1
       and coalesce(sh.expected_warehouse_date, sh.expected_available_date) <= $2
       ${inboundFilterClause}
     group by sh.product_id, p.product_code, p.product_name,
              sh.target_warehouse_id, w.warehouse_code, w.warehouse_name,
              coalesce(sh.expected_warehouse_date, sh.expected_available_date)`,
    inboundValues,
  )

  const shortageValues: unknown[] = [from, to, planModel]
  const shortageFilters: string[] = []
  addListFilter(shortageValues, shortageFilters, 'sg.customer_id', customerIds)
  addListFilter(shortageValues, shortageFilters, 'sg.product_id', productIds)
  addListFilter(shortageValues, shortageFilters, 'sg.warehouse_id', warehouseIds)
  const shortageFilterClause = shortageFilters.length ? `and ${shortageFilters.join(' and ')}` : ''
  const shortages = await pool.query<FullMatrixSourceRow>(
    `select sg.product_id as "productId",
            p.product_code as "productCode",
            p.product_name as "productName",
            sg.warehouse_id as "warehouseId",
            w.warehouse_code as "warehouseCode",
            w.warehouse_name as "warehouseName",
            sg.demand_date as event_date,
            coalesce(sum(sg.shortage_qty_ton), 0) as qty,
            min(sg.risk_level) as risk_level
     from shortages sg
     join products p on p.id = sg.product_id
     join warehouses w on w.id = sg.warehouse_id
     where sg.status = 'open'
       and sg.plan_model = $3
       and p.status = 'active'
       and w.status = 'active'
       and sg.demand_date >= $1
       and sg.demand_date <= $2
       ${shortageFilterClause}
     group by sg.product_id, p.product_code, p.product_name,
              sg.warehouse_id, w.warehouse_code, w.warehouse_name, sg.demand_date`,
    shortageValues,
  )

  const alertValues: unknown[] = [planModel]
  const alertFilters: string[] = []
  if (customerIds.length) {
    const scopedProductIds = await acceptedProductIdsForCustomers(pool, customerIds)
    const customerClause = inClause(alertValues, 'al.customer_id', customerIds)
    const productClause = inClause(alertValues, 'al.product_id', scopedProductIds)
    alertFilters.push(productClause
      ? `(${customerClause} or (al.customer_id is null and ${productClause}))`
      : String(customerClause))
  }
  addListFilter(alertValues, alertFilters, 'al.product_id', productIds)
  addListFilter(alertValues, alertFilters, 'al.warehouse_id', warehouseIds)
  const alertFilterClause = alertFilters.length ? `and ${alertFilters.join(' and ')}` : ''
  const alerts = await pool.query<FullMatrixAlertRow>(
    `select al.id,
            al.customer_id,
            al.product_id,
            al.warehouse_id,
            al.affected_date as event_date,
            al.risk_level,
            al.affected_qty_ton as qty
     from alerts al
     where al.status = 'open'
       and al.plan_model = $1
       ${alertFilterClause}`,
    alertValues,
  )
  const productMetaValues: unknown[] = []
  const productMetaFilters = ["status = 'active'"]
  addListFilter(productMetaValues, productMetaFilters, 'id', productIds)
  const productsMeta = await pool.query<ProductMetaRow>(
    `select id, product_code, product_name
     from products
     where ${productMetaFilters.join(' and ')}`,
    productMetaValues,
  )
  const productMetaById = new Map(productsMeta.rows.map((product) => [product.id, product]))
  const warehouseMetaValues: unknown[] = []
  const warehouseMetaFilters = ["status = 'active'"]
  addListFilter(warehouseMetaValues, warehouseMetaFilters, 'id', warehouseIds)
  const warehousesMeta = await pool.query<WarehouseMetaRow>(
    `select id, warehouse_code, warehouse_name
     from warehouses
     where ${warehouseMetaFilters.join(' and ')}`,
    warehouseMetaValues,
  )
  const warehouseMetaById = new Map(warehousesMeta.rows.map((warehouse) => [warehouse.id, warehouse]))

  for (const inventory of inventories.rows) {
    ensureRow(inventory).currentInventoryQty += toNumber(inventory.current_inventory_qty_ton)
  }

  accumulatePlanDailyShares({
    rows: planSupply,
    planModel,
    from,
    to,
    add: (planRow, date, splitShare) => {
      const periodKey = periodKeyForDate(date, periods)
      if (!periodKey) return
      const product = productMetaById.get(planRow.productId)
      const warehouse = warehouseMetaById.get(planRow.warehouseId)
      if (!product || !warehouse) return
      const row = ensureRow({
        productId: planRow.productId,
        productCode: product.product_code,
        productName: product.product_name,
        warehouseId: planRow.warehouseId,
        warehouseCode: warehouse.warehouse_code,
        warehouseName: warehouse.warehouse_name,
      })
      const scenarioShares = scenarioPlanShares(planScenario, planRow.customerId, splitShare)
      row.cells[periodKey].plannedQty += scenarioShares.plannedQty
      row.cells[periodKey].bufferedPlannedQty += scenarioShares.bufferedQty
      addDailyQty(row.dailyDemandQty, date, scenarioShares.plannedQty)
    },
  })

  for (const order of orders.rows) {
    const periodKey = periodKeyForDate(order.event_date, periods)
    if (!periodKey) continue
    const row = ensureRow(order)
    row.cells[periodKey].customerOrderQty += toNumber(order.qty)
    addDailyQty(row.dailyDemandQty, dateOnly(order.event_date), toNumber(order.qty))
  }

  for (const inbound of inbounds.rows) {
    const periodKey = periodKeyForDate(inbound.event_date, periods)
    if (!periodKey) continue
    const row = ensureRow(inbound)
    const inboundDate = dateOnly(inbound.event_date)
    row.cells[periodKey].inboundQty += toNumber(inbound.qty)
    addDailyQty(row.cells[periodKey].inboundEvents, inboundDate, toNumber(inbound.qty))
    addDailyQty(row.dailyInboundQty, inboundDate, toNumber(inbound.qty))
  }

  const countedAlertIds = new Set<string>()
  // 缺口和告警是持久化的基准计算结果；客户计划推演不写库，不能把基准风险伪装成推演结果。
  if (!hasPlanScenario && calculationFreshness.status !== 'stale') {
    for (const shortage of shortages.rows) {
      const periodKey = periodKeyForDate(shortage.event_date, periods)
      if (!periodKey) continue
      const cell = ensureRow(shortage).cells[periodKey]
      cell.shortageQty += toNumber(shortage.qty)
      cell.shortageRiskLevel = minRiskLevel(cell.shortageRiskLevel, normalizeRiskLevel(shortage.risk_level))
    }

    for (const alert of alerts.rows) {
      const periodKey = periodKeyForDate(alert.event_date ?? from, periods)
      if (!periodKey) continue
      const product = productMetaById.get(alert.product_id)
      const warehouse = warehouseMetaById.get(alert.warehouse_id)
      if (!product || !warehouse) continue
      const cell = ensureRow({
        productId: product.id,
        productCode: product.product_code,
        productName: product.product_name,
        warehouseId: warehouse.id,
        warehouseCode: warehouse.warehouse_code,
        warehouseName: warehouse.warehouse_name,
      }).cells[periodKey]
      cell.openAlertCount += 1
      cell.alertRiskLevel = minRiskLevel(cell.alertRiskLevel, normalizeRiskLevel(alert.risk_level))
      countedAlertIds.add(alert.id)
    }
  }

  const warehouseProductKeys = new Map<string, { warehouseId: string; productId: string }>()
  for (const row of rows.values()) {
    warehouseProductKeys.set(`${row.warehouseId}::${row.productId}`, { warehouseId: row.warehouseId, productId: row.productId })
  }
  const dailyConsumptionByWarehouseProduct = new Map<string, number>()
  await Promise.all([...warehouseProductKeys.values()].map(async ({ warehouseId, productId }) => {
    const value = await getConsumptionRate(pool, warehouseId, productId, 30, from)
    dailyConsumptionByWarehouseProduct.set(`${warehouseId}::${productId}`, value)
  }))

  for (const row of rows.values()) {
    row.dailyConsumptionQty = dailyConsumptionByWarehouseProduct.get(`${row.warehouseId}::${row.productId}`) ?? 0
    let balance = row.currentInventoryQty
    row.lowestProjectedBalanceQty = periods.length ? Number.POSITIVE_INFINITY : balance
    for (const period of periods) {
      const cell = row.cells[period.key]
      cell.openingBalanceQty = balance
      const uncoveredPlannedQty = cell.plannedQty
      const projectedDemandQty = cell.customerOrderQty + uncoveredPlannedQty

      // 周期内逐日走余额：同一周先出库后到货时，整周轧差为正也可能在某天透支
      let intraBalance = balance
      let intraLowestBalance = balance
      let intraStockoutDate: string | null = null
      let intraStockoutGapQty = 0
      for (let day = period.start; day <= period.end; day = addDays(day, 1)) {
        intraBalance += row.dailyInboundQty.get(day) ?? 0
        intraBalance -= row.dailyDemandQty.get(day) ?? 0
        if (intraBalance < intraLowestBalance) intraLowestBalance = intraBalance
        if (intraBalance < -INTRA_PERIOD_STOCKOUT_EPSILON && !intraStockoutDate) {
          intraStockoutDate = day
          intraStockoutGapQty = Math.abs(intraBalance)
        }
      }
      cell.intraPeriodLowestBalanceQty = intraLowestBalance
      cell.intraPeriodStockoutDate = intraStockoutDate
      cell.intraPeriodStockoutGapQty = intraStockoutGapQty

      balance += cell.inboundQty
      balance -= projectedDemandQty
      // Do not label sub-precision floating-point residuals as scenario stockouts.
      if (hasPlanScenario && Math.abs(balance) < INTRA_PERIOD_STOCKOUT_EPSILON) balance = 0
      cell.uncoveredPlannedQty = uncoveredPlannedQty
      cell.projectedDemandQty = projectedDemandQty
      cell.projectedBalanceQty = balance
      cell.runwayDays = cell.intraPeriodStockoutDate
        ? daysBetween(period.start, cell.intraPeriodStockoutDate)
        : row.dailyConsumptionQty > 0
          ? balance / row.dailyConsumptionQty
          : null
      cell.riskLevel = hasPlanScenario
        ? (balance < 0 || cell.intraPeriodStockoutDate ? 'P1' : null)
        : minRiskLevel(
          minRiskLevel(cell.shortageRiskLevel, cell.alertRiskLevel),
          balance < 0 || cell.intraPeriodStockoutDate ? 'P1' : null,
        )
      cell.status = statusFromCell(cell, hasPlanScenario)

      if (cell.projectedBalanceQty < row.lowestProjectedBalanceQty) {
        row.lowestProjectedBalanceQty = cell.projectedBalanceQty
      }
      if ((cell.riskLevel || cell.status === 'critical' || cell.status === 'missing') && !row.earliestRiskDate) {
        row.earliestRiskDate = cell.intraPeriodStockoutDate ?? period.start
      }
      row.nearestRiskLevel = minRiskLevel(row.nearestRiskLevel, cell.riskLevel)
      if (cell.riskLevel || cell.status === 'critical' || cell.status === 'missing' || cell.shortageQty > 0 || cell.openAlertCount > 0) {
        row.hasRisk = true
      }
    }
    if (!Number.isFinite(row.lowestProjectedBalanceQty)) {
      row.lowestProjectedBalanceQty = balance
    }
  }

  const filteredRows = [...rows.values()].filter((row) => !riskOnly || row.hasRisk)
  filteredRows.sort((left, right) => {
    const leftRank = left.nearestRiskLevel ? riskRank[left.nearestRiskLevel] : 4
    const rightRank = right.nearestRiskLevel ? riskRank[right.nearestRiskLevel] : 4
    if (leftRank !== rightRank) return leftRank - rightRank
    if (left.lowestProjectedBalanceQty !== right.lowestProjectedBalanceQty) return left.lowestProjectedBalanceQty - right.lowestProjectedBalanceQty
    return `${left.productName}${left.warehouseName}`.localeCompare(
      `${right.productName}${right.warehouseName}`,
      'zh-Hans-CN',
    )
  })

  const dimensionFiltered = productIds.length > 0 || warehouseIds.length > 0
  const visibleRows = dimensionFiltered ? filteredRows : filteredRows.slice(0, 300)
  const openAlertCount = countedAlertIds.size
  const lowestProjected = visibleRows.reduce<number | null>((lowest, row) => {
    if (lowest === null) return row.lowestProjectedBalanceQty
    return Math.min(lowest, row.lowestProjectedBalanceQty)
  }, null)

  return {
    from,
    to,
    grain,
    planModel,
    planModelLabel: planModelLabel(planModel),
    planPostingMode: 'linear',
    planScenario,
    calculationRunId: calculationFreshness.calculationRunId,
    asOf: calculationFreshness.asOf,
    calculationFreshness,
    filters: { customerIds, productIds, warehouseIds, riskOnly },
    periods,
    summary: {
      comboCount: visibleRows.length,
      totalRowCount: filteredRows.length,
      riskComboCount: visibleRows.filter((row) => row.hasRisk).length,
      p0p1ComboCount: visibleRows.filter((row) => row.nearestRiskLevel === 'P0' || row.nearestRiskLevel === 'P1').length,
      openAlertCount,
      lowestProjectedBalanceQtyTon: lowestProjected === null ? null : toFixedTon(lowestProjected),
      earliestStockoutDate: visibleRows
        .flatMap((row) => periods.flatMap((period) => {
          const cell = row.cells[period.key]
          return cell.intraPeriodStockoutDate ? [cell.intraPeriodStockoutDate] : []
        }))
        .sort()[0] ?? null,
    },
    rows: visibleRows.map((row) => ({
      rowKey: row.rowKey,
      productId: row.productId,
      productCode: row.productCode,
      productName: row.productName,
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouseCode,
      warehouseName: row.warehouseName,
      currentInventoryQtyTon: toFixedTon(row.currentInventoryQty),
      dailyConsumptionQtyTon: toFixedTon(row.dailyConsumptionQty),
      currentRunwayDays: row.dailyConsumptionQty > 0 ? Number((row.currentInventoryQty / row.dailyConsumptionQty).toFixed(1)) : null,
      lowestProjectedBalanceQtyTon: toFixedTon(row.lowestProjectedBalanceQty),
      earliestRiskDate: row.earliestRiskDate,
      nearestRiskLevel: row.nearestRiskLevel,
      hasRisk: row.hasRisk,
      cells: Object.fromEntries(periods.map((period) => [period.key, publicCell(row.cells[period.key], period)])),
    })),
    truncated: !dimensionFiltered && filteredRows.length > visibleRows.length,
    totalRowCount: filteredRows.length,
  }
}
