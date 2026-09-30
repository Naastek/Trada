import { planProgressForPeriods } from './monthlyPlanProgress.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { getCalculationFreshness } from '../calculation/calculationFreshness.js'
import { calculateReadOnlyProjection } from '../calculation/readOnlyCalculation.js'
import { feishuInventoriesSql, feishuShipmentSnapshotsSql } from '../feishuSheets/feishuSourceSql.js'
import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { addDays, dateOnly, daysBetween, endOfIsoWeek, getIsoWeek, isDateOnly, startOfIsoWeek, stokaBusinessDate as currentDate } from '../../shared/dates.js'
import { badRequest, HttpError } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { planAmplificationPercent } from '../shared/inputValidation.js'
import type { Queryable } from '../../shared/types.js'
import {
  expandPlanSupplyDemands,
  listPlanSupplyInputs,
  parsePlanModel,
  planModelLabel,
  type PlanModel,
  type PlanSupplyInputRow,
} from '../customerPlan/customerPlanService.js'
import { personalPlanViewIdentity } from '../customerPlan/personalPlanView.js'
import { listOrderCoverageOrders } from '../actualPickup/actualPickupService.js'
import { getConsumptionRate } from '../inventory/inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'

type SkuTrendOrderContributorRow = {
  id: string
  customer_id: string
  warehouse_id: string
  product_id: string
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
  warehouse_id: string
  product_id: string
  date: unknown
  quantity_ton: string
  eta: unknown
  expected_warehouse_date: unknown
  expected_available_date: unknown
  status: string
  remark: string | null
  updated_at: unknown
}

type SkuTrendInventoryBaselineRow = {
  warehouse_id: string
  product_id: string
  qty: string
  balance_date: string | null
}

type FullMatrixGrain = 'week' | 'day'
type MatrixStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'
type RiskLevel = 'P0' | 'P1' | 'P2' | 'P3'
type FullMatrixSort = 'urgency'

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
  balance_date: unknown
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
  orderOnlyProjectedBalanceQty: number
  orderOnlyLowestBalanceQty: number
  orderOnlyStockoutDate: string | null
  planRisk: boolean
  /** Continuous negative-balance episodes touched by this card, or the next
   * episode responsible for its runway warning. Dates are scoped to this view. */
  riskEventStarts: string[]
  openAlertCount: number
  alertRiskLevel: RiskLevel | null
  shortageRiskLevel: RiskLevel | null
  riskLevel: RiskLevel | null
  runwayDays: number | null
  runwayCensored: boolean
  status: MatrixStatus
}

type RowAccumulator = RowMeta & {
  rowKey: string
  currentInventoryQty: number
  inventoryBalanceDate: string | null
  projectionAvailable: boolean
  dailyConsumptionQty: number
  cells: Record<string, CellAccumulator>
  dailyInboundQty: Map<string, number>
  dailyDemandQty: Map<string, number>
  dailyOrderQty: Map<string, number>
  dailyPlanQty: Map<string, number>
  dailyBufferedPlanQty: Map<string, number>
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

function sumDailyQtyBetween(bucket: ReadonlyMap<string, number>, from: string, to: string) {
  let total = 0
  for (let date = from; date <= to; date = addDays(date, 1)) {
    total += bucket.get(date) ?? 0
  }
  return total
}

async function hasCurrentShipmentScheduleSnapshot(pool: Queryable) {
  const result = await pool.query<{ id: string }>(
    `select id
     from ${feishuShipmentSnapshotsSql()} shipment_schedule_snapshots
     where is_current = true
     limit 1`,
  )
  return Boolean(result.rows[0])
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

function parseFullMatrixSort(value: unknown): FullMatrixSort | null {
  if (value === undefined || value === null || value === '') return null
  if (value === 'urgency') return value
  badRequest('全盘透视排序方式无效')
}

type MatrixUrgencyRank = 0 | 1 | 2 | 3 | 4

function urgencyRankForMatrixCell(
  row: RowAccumulator,
  cell: CellAccumulator,
  transitSnapshotAvailable: boolean,
): MatrixUrgencyRank {
  // The card can expose a same-day physical balance while its forecast is
  // unavailable. That fact must not make an unknown projection sort as safe.
  if (!row.projectionAvailable || !transitSnapshotAvailable || !Number.isFinite(cell.projectedBalanceQty)) return 3
  if (cell.status === 'missing') return 0
  if (cell.status === 'critical') return 1
  if (cell.status === 'warning' || cell.status === 'risk') return 2
  return 4
}

function sortMatrixRowsByUrgency(
  rows: RowAccumulator[],
  periods: FullMatrixPeriod[],
  transitSnapshotAvailable: boolean,
  from: string,
) {
  // Each warehouse/SKU is independent. First compare the most severe status
  // reached in the selected window, then when it is first reached. Warehouse
  // grouping and weekly card boundaries must not hide an earlier stockout.
  const indexedRows = rows.map((row, index) => {
    let rank: MatrixUrgencyRank = 4
    let firstDate: string | null = null
    for (const period of periods) {
      const cell = row.cells[period.key]
      const cellRank = urgencyRankForMatrixCell(row, cell, transitSnapshotAvailable)
      const periodStart = period.start < from ? from : period.start
      const date = cellRank === 0 ? cell.intraPeriodStockoutDate ?? periodStart : periodStart
      if (cellRank < rank || (cellRank === rank && (firstDate === null || date < firstDate))) {
        rank = cellRank
        firstDate = date
      }
    }
    return { row, index, rank, firstDate }
  })
  return indexedRows.sort((left, right) =>
    left.rank - right.rank
      || (left.firstDate ?? '').localeCompare(right.firstDate ?? '')
      || left.index - right.index,
  ).map(({ row }) => row)
}

// Retired URL input is validated, then rejected when it would override shared ratios.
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
    const normalizedPercent = planAmplificationPercent(percent, '计划推演比例')
    if (options.includeBaseline || normalizedPercent !== '100.00') normalized[customerId] = normalizedPercent
  }
  if (Object.values(normalized).some((percent) => percent !== '100.00')) {
    throw new HttpError(410, '个人计划推演已停用，请通过全局计划放大按具体计划调整并共享。', { code: 'STOKA_PERSONAL_PLAN_SCENARIO_RETIRED' })
  }
  return normalized
}

function savedPlanShares(plannedQty: number) {
  // 整包装分配器已应用逐计划倍率和期末补偿，不能再次按倍率推导。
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
     from product_customer_bindings
     where ${customerClause ?? 'false'}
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

// 数量抵扣后的余量按固定业务日起均摊；from/to 仅裁剪展示区间。
// 已过期计划不作历史消耗回放，订单按已登记日期表达。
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

function hasUsableInventoryBaselineDate(balanceDate: string | null | undefined, today: string) {
  return Boolean(
    balanceDate
      && isDateOnly(balanceDate)
      && balanceDate <= today
      && daysBetween(balanceDate, today) <= 366,
  )
}

// The current inventory balance is the end-of-day fact for its own warehouse
// and SKU.  Apply D+1 before expanding a plan so weekly expansion can retain
// the remaining days of D's ISO week instead of dropping the entire week.
function clipPlanRowsToInventoryBaselines(
  rows: PlanSupplyInputRow[],
  balanceDates: ReadonlyMap<string, string | null>,
  today: string,
) {
  return rows.map((row) => {
    const balanceDate = balanceDates.get(`${row.warehouseId}::${row.productId}`)
    if (!hasUsableInventoryBaselineDate(balanceDate, today) || !row.remainingStartDate || !row.remainingEndDate) {
      return row
    }
    const remainingStartDate = addDays(balanceDate!, 1) > row.remainingStartDate
      ? addDays(balanceDate!, 1)
      : row.remainingStartDate
    return remainingStartDate > row.remainingEndDate
      ? { ...row, remainingStartDate: null, remainingEndDate: null }
      : { ...row, remainingStartDate }
  })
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
    orderOnlyProjectedBalanceQty: 0,
    orderOnlyLowestBalanceQty: 0,
    orderOnlyStockoutDate: null,
    planRisk: false,
    riskEventStarts: [],
    openAlertCount: 0,
    alertRiskLevel: null,
    shortageRiskLevel: null,
    riskLevel: null,
    runwayDays: null,
    runwayCensored: false,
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

function statusFromCell(cell: CellAccumulator): MatrixStatus {
  // 期末余量为负即断供，优先级最高，保持与汇总“最早断货”口径一致；
  // 周期内任一日透支（如出库日早于到货日）同样按断供处理
  if (cell.projectedBalanceQty < 0 || cell.intraPeriodStockoutDate) return 'missing'
  // Stockout color is a forecast result, never a saved alert/work-item status.
  // In particular, overstock and historical shortage records cannot create a
  // stockout that is absent from the current daily supply/demand projection.
  if (cell.runwayDays !== null && !cell.runwayCensored) {
    return cell.runwayDays <= 0 ? 'missing'
      : cell.runwayDays <= 7 ? 'critical'
        : cell.runwayDays <= 14 ? 'risk'
          : cell.runwayDays <= 30 ? 'warning' : 'covered'
  }
  return cell.plannedQty > 0 || cell.customerOrderQty > 0 || cell.inboundQty > 0 ? 'covered' : 'none'
}

function forecastRiskLevel(status: MatrixStatus): RiskLevel | null {
  if (status === 'missing' || status === 'critical') return 'P1'
  if (status === 'risk') return 'P2'
  if (status === 'warning') return 'P3'
  return null
}

function publicCell(
  cell: CellAccumulator,
  period: FullMatrixPeriod,
  projectionAvailable = true,
  inboundAvailable = true,
  inventoryBalanceDate: string | null = null,
) {
  // A day-grain cell exactly on D is a recorded end-of-day physical fact.
  // It remains displayable when future inbound is unknown, but it is not
  // evidence of that day's opening balance and cannot make D+1 a projection.
  const isInventoryBaselineDay = Boolean(
    inventoryBalanceDate
      && period.start === inventoryBalanceDate
      && period.end === inventoryBalanceDate,
  )
  const projectedBalanceAvailable = projectionAvailable || isInventoryBaselineDay
  return {
    periodKey: period.key,
    periodLabel: period.label,
    periodStart: period.start,
    periodEnd: period.end,
    openingBalanceQtyTon: projectionAvailable && !isInventoryBaselineDay ? toFixedTon(cell.openingBalanceQty) : null,
    inboundQtyTon: inboundAvailable ? toFixedTon(cell.inboundQty) : null,
    inboundEvents: [...cell.inboundEvents.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, qty]) => ({ date, qtyTon: toFixedTon(qty) })),
    intraPeriodLowestBalanceQtyTon: projectionAvailable ? toFixedTon(cell.intraPeriodLowestBalanceQty) : null,
    intraPeriodStockoutDate: projectionAvailable ? cell.intraPeriodStockoutDate : null,
    intraPeriodStockoutGapQtyTon: projectionAvailable ? toFixedTon(cell.intraPeriodStockoutGapQty) : null,
    orderOnlyProjectedBalanceQtyTon: projectionAvailable ? toFixedTon(cell.orderOnlyProjectedBalanceQty) : null,
    orderOnlyLowestBalanceQtyTon: projectionAvailable ? toFixedTon(cell.orderOnlyLowestBalanceQty) : null,
    orderOnlyStockoutDate: projectionAvailable ? cell.orderOnlyStockoutDate : null,
    planRisk: projectionAvailable ? cell.planRisk : null,
    riskEventStarts: projectionAvailable ? cell.riskEventStarts : [],
    customerOrderQtyTon: toFixedTon(cell.customerOrderQty),
    actualPickupQtyTon: toFixedTon(cell.customerOrderQty),
    plannedQtyTon: toFixedTon(cell.plannedQty),
    bufferedPlannedQtyTon: toFixedTon(cell.bufferedPlannedQty),
    uncoveredPlannedQtyTon: toFixedTon(cell.uncoveredPlannedQty),
    projectedDemandQtyTon: toFixedTon(cell.projectedDemandQty),
    shortageQtyTon: toFixedTon(cell.shortageQty),
    openAlertCount: cell.openAlertCount,
    alertRiskLevel: cell.alertRiskLevel,
    riskLevel: projectionAvailable ? cell.riskLevel : null,
    status: projectionAvailable ? cell.status : 'none',
    netChangeQtyTon: inboundAvailable ? toFixedTon(cell.inboundQty - cell.projectedDemandQty) : null,
    projectedBalanceQtyTon: projectedBalanceAvailable ? toFixedTon(cell.projectedBalanceQty) : null,
    runwayDays: projectionAvailable && cell.runwayDays !== null ? Number(cell.runwayDays.toFixed(1)) : null,
    runwayCensored: projectionAvailable && cell.runwayCensored,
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

// 观察日决定计划生命周期及余量分摊起点；默认北京时间业务日。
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
  parsePlanScenario(query.planScenario)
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
  const hasCurrentShipmentSnapshot = await hasCurrentShipmentScheduleSnapshot(pool)
  const openingValues: unknown[] = [productId, warehouseId]
  const openingFilters: string[] = []
  addProductScopeFilter(openingValues, openingFilters, 'i.product_id', scopedProductIds)
  const openingScopeClause = openingFilters.length ? `and ${openingFilters.join(' and ')}` : ''

  // `inventories` is the current physical fact.  Its balance date is the end
  // of that business day, so it deliberately wins over a later-imported or
  // corrected historical snapshot when forecasting forward.
  const currentInventoryDateResult = await pool.query<SkuTrendInventoryBaselineRow>(
    `select i.warehouse_id, i.product_id,
            i.on_hand_qty_ton as qty,
            to_char(i.balance_date, 'YYYY-MM-DD') as balance_date
     from ${feishuInventoriesSql()} i
     where ($1::text is null or i.product_id = $1)
       ${openingScopeClause}
       and i.status = 'normal'
       and ($2::text is null or i.warehouse_id = $2)
     order by i.warehouse_id, i.product_id`,
    openingValues,
  )
  const inventoryBaselines = currentInventoryDateResult.rows
  const currentInventoryDate = inventoryBaselines.length === 1 ? inventoryBaselines[0]?.balance_date ?? null : null
  const validBaselineDates = inventoryBaselines
    .map((row) => row.balance_date)
    .filter((date): date is string => hasUsableInventoryBaselineDate(date, today))
  const forecastStart = validBaselineDates.length ? addDays([...validBaselineDates].sort()[0], 1) : from
  const eventFrom = forecastStart < from ? forecastStart : from
  const planSupply = clipPlanRowsToInventoryBaselines(await listPlanSupplyInputs(pool, {
    // When a physical balance is older than the requested window, replay from
    // the earliest D+1.  Per-bucket clipping below then preserves each
    // warehouse SKU's own remaining plan window.
    today,
    productId: productId ?? undefined,
    warehouseId: warehouseId ?? undefined,
    customerId: customerId ?? undefined,
    validOnly: true,
  }), new Map(inventoryBaselines.map((row) => [`${row.warehouse_id}::${row.product_id}`, row.balance_date])), today).filter((row) =>
    (!customerIds.length || customerIds.includes(row.customerId)) &&
    (scopedProductIds === null || scopedProductIds.includes(row.productId)))
  const plannedByDate = new Map<string, number>()
  const bufferedByDate = new Map<string, number>()
  const plannedByBucketDate = new Map<string, Map<string, number>>()
  const bufferedByBucketDate = new Map<string, Map<string, number>>()
  accumulatePlanDailyShares({
    rows: planSupply,
    planModel,
    from: eventFrom,
    to,
    add: (row, date, _splitShare, bufferedShare) => {
      const shares = savedPlanShares(bufferedShare)
      plannedByDate.set(date, (plannedByDate.get(date) ?? 0) + shares.plannedQty)
      bufferedByDate.set(date, (bufferedByDate.get(date) ?? 0) + shares.bufferedQty)
      const bucketKey = `${row.warehouseId}::${row.productId}`
      const plannedBucket = plannedByBucketDate.get(bucketKey) ?? new Map<string, number>()
      plannedByBucketDate.set(bucketKey, plannedBucket)
      addDailyQty(plannedBucket, date, shares.plannedQty)
      const bufferedBucket = bufferedByBucketDate.get(bucketKey) ?? new Map<string, number>()
      bufferedByBucketDate.set(bucketKey, bufferedBucket)
      addDailyQty(bufferedBucket, date, shares.bufferedQty)
    },
  })

  // Keep the contributor rows on the same active customer/product binding
  // contract as every other forecast reader.  The shared reader first
  // determines eligible order IDs; the follow-up query only enriches those
  // IDs with source-detail fields for the trend response.
  const eligibleOrders = await listOrderCoverageOrders(pool, {
    today: eventFrom,
    to,
    customerIds: customerId ? [customerId] : customerIds.length ? customerIds : undefined,
    warehouseIds: warehouseId ? [warehouseId] : undefined,
    productIds: productId ? [productId] : scopedProductIds ?? undefined,
  })
  const orderRows = eligibleOrders.length
    ? await pool.query<SkuTrendOrderContributorRow>(
        `select ap.id, ap.customer_id, ap.warehouse_id, ap.product_id, c.customer_name,
                to_char(ap.outbound_date, 'YYYY-MM-DD') as date, ap.qty_ton,
                ap.box_qty, ap.status, ap.source, ap.remark, ap.created_at
         from actual_pickups ap
         join customers c on c.id = ap.customer_id
         where ap.id in (${eligibleOrders.map((_, index) => `$${index + 1}`).join(', ')})
         order by ap.outbound_date, c.customer_name, ap.created_at, ap.id`,
        eligibleOrders.map((order) => order.id),
      )
    : { rows: [] as SkuTrendOrderContributorRow[] }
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
  const ordersByBucketDate = new Map<string, Map<string, number>>()
  for (const row of orderRows.rows) {
    const date = dateOnly(row.date)
    addDailyQty(orderByDate, date, toNumber(row.qty_ton))
    const bucket = ordersByBucketDate.get(`${row.warehouse_id}::${row.product_id}`) ?? new Map<string, number>()
    ordersByBucketDate.set(`${row.warehouse_id}::${row.product_id}`, bucket)
    addDailyQty(bucket, date, toNumber(row.qty_ton))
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

  const inboundValues: unknown[] = [productId, eventFrom, to, warehouseId]
  const inboundFilters: string[] = []
  addProductScopeFilter(inboundValues, inboundFilters, 's.product_id', scopedProductIds)
  const inboundScopeClause = inboundFilters.length ? `and ${inboundFilters.join(' and ')}` : ''
  const inboundRows = await pool.query<SkuTrendShipmentContributorRow>(
    `with scoped_shipments as (
       select s.id, s.shipment_code, s.product_id,
              s.target_warehouse_id as warehouse_id,
              coalesce(s.expected_warehouse_date, s.expected_available_date) as date,
              s.quantity_ton, s.eta, s.expected_warehouse_date, s.expected_available_date,
              s.status, s.remark, s.updated_at
       from ${weeklyShipmentSupplySql()} s
       where ($1::text is null or s.product_id = $1)
         ${inboundScopeClause}
         and s.status not in ('cancelled', 'deleted')
         and ($4::text is null or s.target_warehouse_id = $4)
     )
     select id, shipment_code, product_id, warehouse_id, to_char(date, 'YYYY-MM-DD') as date, quantity_ton, to_char(eta, 'YYYY-MM-DD') as eta,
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
  const inboundByBucketDate = new Map<string, Map<string, number>>()
  for (const row of inboundRows.rows) {
    const date = dateOnly(row.date)
    addDailyQty(inboundByDate, date, toNumber(row.quantity_ton))
    const bucket = inboundByBucketDate.get(`${row.warehouse_id}::${row.product_id}`) ?? new Map<string, number>()
    inboundByBucketDate.set(`${row.warehouse_id}::${row.product_id}`, bucket)
    addDailyQty(bucket, date, toNumber(row.quantity_ton))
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

  const baselineByBucket = new Map(inventoryBaselines.map((row) => [`${row.warehouse_id}::${row.product_id}`, row]))
  const bucketKeys = new Set([
    ...baselineByBucket.keys(),
    ...plannedByBucketDate.keys(),
    ...ordersByBucketDate.keys(),
    ...inboundByBucketDate.keys(),
  ])
  const invalidBaselineReasons: string[] = []
  const bucketState = new Map<string, { balanceDate: string | null; balance: number | null; valid: boolean }>([...bucketKeys].map((key) => {
    const baseline = baselineByBucket.get(key)
    const balanceDate = baseline?.balance_date ?? null
    const valid = Boolean(baseline && hasUsableInventoryBaselineDate(balanceDate, today))
    if (!valid) {
      invalidBaselineReasons.push(!baseline
        ? '存在无当前库存余额的仓库 SKU，预计库存待确认'
        : !balanceDate || !isDateOnly(balanceDate)
          ? '库存余额日期缺失，预计库存待确认'
          : balanceDate > today
            ? '库存余额日期晚于观察日，预计库存待确认'
            : '库存余额日期早于可回放的 366 天上限，预计库存待确认')
    }
    return [key, { balanceDate, balance: valid ? toNumber(baseline!.qty) : null, valid }]
  }))
  for (const [key, state] of bucketState) {
    if (!state.valid || !state.balanceDate || state.balanceDate >= from) continue
    for (let date = addDays(state.balanceDate, 1); date < from; date = addDays(date, 1)) {
      state.balance! += inboundByBucketDate.get(key)?.get(date) ?? 0
      state.balance! -= (ordersByBucketDate.get(key)?.get(date) ?? 0) + (plannedByBucketDate.get(key)?.get(date) ?? 0)
    }
  }
  const allInventoryBucketsAvailable = bucketState.size > 0 && [...bucketState.values()].every((state) => state.valid)
  const openingInventoryQtyForResponse = hasCurrentShipmentSnapshot
    && allInventoryBucketsAvailable
    && [...bucketState.values()].every((state) => state.balanceDate! < from)
    ? [...bucketState.values()].reduce((sum, state) => sum + (state.balance ?? 0), 0)
    : null
  const points = dates.map((date) => {
    const activeKeys = [...bucketState.entries()]
      .filter(([, state]) => state.valid && state.balanceDate! < date)
      .map(([key]) => key)
    const balanceKeys = [...bucketState.entries()]
      .filter(([, state]) => state.valid && state.balanceDate! <= date)
      .map(([key]) => key)
    // Source rows remain visible even when a physical balance is missing; only
    // their derived inventory balance is unknown.  Known D buckets begin
    // contributing on D+1.
    const sourceKeys = [...bucketState.entries()]
      .filter(([, state]) => !state.valid || state.balanceDate! < date)
      .map(([key]) => key)
    // A date containing every bucket's physical D baseline remains known. Any
    // D+1 roll-forward requires a current transit snapshot, even when that
    // snapshot explicitly contains zero lines.
    const pointAvailable = allInventoryBucketsAvailable
      && balanceKeys.length === bucketState.size
      && (hasCurrentShipmentSnapshot || activeKeys.length === 0)
    const openingBalance = pointAvailable && activeKeys.length === bucketState.size
      ? balanceKeys.reduce((sum, key) => sum + (bucketState.get(key)?.balance ?? 0), 0)
      : null
    const inboundQty = sourceKeys.reduce((sum, key) => sum + (inboundByBucketDate.get(key)?.get(date) ?? 0), 0)
    const plannedQty = sourceKeys.reduce((sum, key) => sum + (plannedByBucketDate.get(key)?.get(date) ?? 0), 0)
    const customerOrderQty = sourceKeys.reduce((sum, key) => sum + (ordersByBucketDate.get(key)?.get(date) ?? 0), 0)
    const uncoveredPlannedQty = plannedQty
    const projectedDemandQty = customerOrderQty + uncoveredPlannedQty
    for (const key of activeKeys) {
      const state = bucketState.get(key)!
      state.balance! += inboundByBucketDate.get(key)?.get(date) ?? 0
      state.balance! -= (ordersByBucketDate.get(key)?.get(date) ?? 0) + (plannedByBucketDate.get(key)?.get(date) ?? 0)
    }
    const inventoryBalance = pointAvailable
      ? balanceKeys.reduce((sum, key) => sum + (bucketState.get(key)?.balance ?? 0), 0)
      : null
    const customerOrderQtyTon = toFixedTon(customerOrderQty)
    return {
      date,
      openingBalanceQtyTon: openingBalance === null ? null : toFixedTon(openingBalance),
      plannedQtyTon: toFixedTon(plannedQty),
      bufferedPlannedQtyTon: toFixedTon(sourceKeys.reduce((sum, key) => sum + (bufferedByBucketDate.get(key)?.get(date) ?? 0), 0)),
      customerOrderQtyTon,
      actualPickupQtyTon: customerOrderQtyTon,
      uncoveredPlannedQtyTon: toFixedTon(uncoveredPlannedQty),
      projectedDemandQtyTon: toFixedTon(projectedDemandQty),
      inboundQtyTon: hasCurrentShipmentSnapshot ? toFixedTon(inboundQty) : null,
      inboundShipments: inboundShipmentsByDate.get(date) ?? [],
      customerOrders: customerOrdersByDate.get(date) ?? [],
      netChangeQtyTon: hasCurrentShipmentSnapshot ? toFixedTon(inboundQty - projectedDemandQty) : null,
      inventoryBalanceQtyTon: inventoryBalance === null ? null : toFixedTon(inventoryBalance),
      isInventoryBaseline: [...bucketState.values()].some((state) => state.valid && state.balanceDate === date),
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
    openingInventoryQtyTon: openingInventoryQtyForResponse === null ? null : toFixedTon(openingInventoryQtyForResponse),
    planScenario: {},
    inventoryBalanceDate: currentInventoryDate,
    inventoryBalanceDates: inventoryBaselines.map((row) => ({ warehouseId: row.warehouse_id, productId: row.product_id, balanceDate: row.balance_date })),
    projectionStartDate: allInventoryBucketsAvailable && hasCurrentShipmentSnapshot ? forecastStart : null,
    transitSnapshotAvailable: hasCurrentShipmentSnapshot,
    openingInventoryWarning: invalidBaselineReasons[0] ?? (!hasCurrentShipmentSnapshot
      ? '缺少当前在途快照，预计到货及预测库存余额待确认'
      : [...bucketState.values()].some((state) => state.balanceDate! < today)
      ? '库存余额已按当前计划、订单和在途从 D+1 回放至查询起点，中间为估算，不是历史事实'
      : null),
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
  parsePlanScenario(query.planScenario)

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
  const sourceKeys = await loadCurrentFeishuSourceKeys(pool)
  const orderParams: unknown[] = [productId, warehouseId, from, to, sourceKeys.orders]
  const orderFilters: string[] = []
  addListFilter(orderParams, orderFilters, 'ap.customer_id', scopedCustomerIds)
  const customerFilterClause = orderFilters.length ? `and ${orderFilters.join(' and ')}` : ''
  const orders = await pool.query<FullMatrixDetailOrderRow>(
    `select ap.id, ap.customer_id, c.customer_name, to_char(ap.outbound_date, 'YYYY-MM-DD') as outbound_date, ap.qty_ton, ap.box_qty,
            ap.status, ap.source, ap.remark, ap.created_at
     from actual_pickups ap
     join customers c on c.id = ap.customer_id
     join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
     where ap.product_id = $1
       and ap.warehouse_id = $2
       and ap.status = 'posted' and ap.source = $5 and ap.feishu_record_id is not null
       and ap.outbound_date >= $3
       and ap.outbound_date <= $4
       ${customerFilterClause}
     order by ap.outbound_date, c.customer_name, ap.created_at, ap.id`,
    orderParams,
  )

  const inventories = await pool.query<FullMatrixDetailInventoryRow>(
    `select id, on_hand_qty_ton, to_char(balance_date, 'YYYY-MM-DD') as balance_date, update_source, update_time, status
     from ${feishuInventoriesSql()} inventories
     where product_id = $1
       and warehouse_id = $2
       and status = 'normal'
     order by update_time desc, id`,
    [productId, warehouseId],
  )
  const balanceDate = inventories.rows
    .map((row) => row.balance_date ? dateOnly(row.balance_date) : null)
    .find((date): date is string => hasUsableInventoryBaselineDate(date, today)) ?? null
  const planRows = clipPlanRowsToInventoryBaselines(await listPlanSupplyInputs(pool, {
    // Remaining plans start at the business date; physical D+1 only clips output.
    today,
    customerId: customerId ?? undefined,
    productId,
    warehouseId,
    validOnly: true,
  }), new Map([[`${warehouseId}::${productId}`, balanceDate]]), today)
    .filter((row) => !customerIds.length || customerIds.includes(row.customerId))
  const planRowsBySplit = new Map(planRows.map((row) => [row.splitId, row]))
  const plans = expandPlanSupplyDemands(planRows, planModel).flatMap((point) => {
    if (point.demandDate < from || point.demandDate > to) return []
    const row = planRowsBySplit.get(point.splitId)
    if (!row) return []
    const scenarioShares = savedPlanShares(point.bufferedQtyTon)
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
      planScenario: {},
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

export const MATRIX_ALERT_KINDS = ['missing', 'plan_risk', 'critical', 'risk'] as const
export type MatrixAlertKind = typeof MATRIX_ALERT_KINDS[number]

function matchesMatrixAlert(cell: Pick<CellAccumulator, 'status' | 'planRisk'>, kind: MatrixAlertKind) {
  return kind === 'plan_risk' ? cell.planRisk : kind === 'risk'
    ? cell.status === 'risk' || cell.status === 'warning' : cell.status === kind
}

export async function getFullMatrix(pool: Queryable, query: Record<string, unknown>, options: { uncapped?: boolean } = {}) {
  const planModel = parsePlanModel(query.planModel)
  const from = requiredDate(query.from, '开始日期')
  const to = requiredDate(query.to, '结束日期')
  const sort = parseFullMatrixSort(query.sort)
  const alertKind = query.alertKind === undefined || query.alertKind === '' ? null : String(query.alertKind) as MatrixAlertKind
  if (alertKind && !MATRIX_ALERT_KINDS.includes(alertKind)) badRequest('预警类别不正确')
  const grainText = String(query.grain ?? 'week')
  if (grainText !== 'week' && grainText !== 'day') {
    badRequest('检视颗粒度只能是 week 或 day')
  }
  const grain = grainText as FullMatrixGrain
  const periods = buildFullMatrixPeriods(from, to, grain)
  parsePlanScenario(query.planScenario)
  const isPersonalPlanView = Boolean(personalPlanViewIdentity())
  const calculationFreshness = await getCalculationFreshness(pool)
  const hasCurrentShipmentSnapshot = await hasCurrentShipmentScheduleSnapshot(pool)
  const customerIds = parseFilterList(query.customerIds)
  const productIds = parseFilterList(query.productIds)
  const warehouseIds = parseFilterList(query.warehouseIds)
  const riskOnly = parseBoolean(query.riskOnly)
  const today = observationDate(query.today)
  const personalProjection = isPersonalPlanView
    ? await calculateReadOnlyProjection(pool, { today, planModel })
    : null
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
      inventoryBalanceDate: null,
      projectionAvailable: false,
      dailyConsumptionQty: 0,
      cells,
      dailyInboundQty: new Map(),
      dailyDemandQty: new Map(),
      dailyOrderQty: new Map(),
      dailyPlanQty: new Map(),
      dailyBufferedPlanQty: new Map(),
      lowestProjectedBalanceQty: 0,
      earliestRiskDate: null,
      nearestRiskLevel: null,
      hasRisk: false,
    }
    rows.set(rowKey, row)
    return row
  }

  // Read current inventory dates before fetching demand.  A stale physical
  // balance needs the intervening D+1..from-1 events for a truthful opening
  // estimate; the current `inventories` record remains the only baseline.
  const baselineValues: unknown[] = []
  const baselineFilters: string[] = []
  addListFilter(baselineValues, baselineFilters, 'i.product_id', productIds)
  addListFilter(baselineValues, baselineFilters, 'i.warehouse_id', warehouseIds)
  if (customerIds.length) {
    const scopedProductIds = await acceptedProductIdsForCustomers(pool, customerIds)
    if (scopedProductIds.length) addListFilter(baselineValues, baselineFilters, 'i.product_id', scopedProductIds)
    else baselineFilters.push('false')
  }
  const baselineFilterClause = baselineFilters.length ? `and ${baselineFilters.join(' and ')}` : ''
  const inventoryBaselines = await pool.query<{ warehouse_id: string; product_id: string; balance_date: string | null }>(
    `select i.warehouse_id, i.product_id, to_char(i.balance_date, 'YYYY-MM-DD') as balance_date
     from ${feishuInventoriesSql()} i
     where i.status = 'normal'
       ${baselineFilterClause}`,
    baselineValues,
  )
  const earliestForecastStart = inventoryBaselines.rows
    .map((row) => row.balance_date)
    .filter((date): date is string => hasUsableInventoryBaselineDate(date, today))
    .map((date) => addDays(date, 1))
    .sort()[0]
  const sourceFrom = earliestForecastStart && earliestForecastStart < from ? earliestForecastStart : from
  const baselineDatesByBucket = new Map(
    inventoryBaselines.rows.map((row) => [`${row.warehouse_id}::${row.product_id}`, row.balance_date]),
  )

  const planSupply = clipPlanRowsToInventoryBaselines(await listPlanSupplyInputs(pool, {
    today,
    validOnly: true,
  }), baselineDatesByBucket, today).filter((row) => (
    (!customerIds.length || customerIds.includes(row.customerId)) &&
    (!productIds.length || productIds.includes(row.productId)) &&
    (!warehouseIds.length || warehouseIds.includes(row.warehouseId))
  ))

  const sourceKeys = await loadCurrentFeishuSourceKeys(pool)
  const orderValues: unknown[] = [sourceFrom, to, sourceKeys.orders]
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
            to_char(ap.outbound_date, 'YYYY-MM-DD') as event_date,
            coalesce(sum(ap.qty_ton), 0) as qty
     from actual_pickups ap
     join products p on p.id = ap.product_id
     join warehouses w on w.id = ap.warehouse_id
     join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
     where ap.status = 'posted' and ap.source = $3 and ap.feishu_record_id is not null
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
            coalesce(sum(i.on_hand_qty_ton), 0) as current_inventory_qty_ton,
            to_char(i.balance_date, 'YYYY-MM-DD') as balance_date
     from ${feishuInventoriesSql()} i
     join products p on p.id = i.product_id
     join warehouses w on w.id = i.warehouse_id
     where i.status = 'normal'
       and p.status = 'active'
       and w.status = 'active'
       ${inventoryFilterClause}
     group by i.product_id, p.product_code, p.product_name,
              i.warehouse_id, w.warehouse_code, w.warehouse_name, i.balance_date`,
    inventoryValues,
  )

  const inboundValues: unknown[] = [sourceFrom, to]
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

  const savedCalculationCurrent = calculationFreshness.status === 'current'
  const shortageValues: unknown[] = [from, to, planModel]
  const shortageFilters: string[] = []
  addListFilter(shortageValues, shortageFilters, 'sg.customer_id', customerIds)
  addListFilter(shortageValues, shortageFilters, 'sg.product_id', productIds)
  addListFilter(shortageValues, shortageFilters, 'sg.warehouse_id', warehouseIds)
  const shortageFilterClause = shortageFilters.length ? `and ${shortageFilters.join(' and ')}` : ''
  const shortages = !isPersonalPlanView && savedCalculationCurrent ? await pool.query<FullMatrixSourceRow>(
    `select sg.product_id as "productId",
            p.product_code as "productCode",
            p.product_name as "productName",
            sg.warehouse_id as "warehouseId",
            w.warehouse_code as "warehouseCode",
            w.warehouse_name as "warehouseName",
            to_char(sg.demand_date, 'YYYY-MM-DD') as event_date,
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
  ) : { rows: [] as FullMatrixSourceRow[] }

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
  const alerts = !isPersonalPlanView && savedCalculationCurrent ? await pool.query<FullMatrixAlertRow>(
    `select al.id,
            al.customer_id,
            al.product_id,
            al.warehouse_id,
            to_char(al.affected_date, 'YYYY-MM-DD') as event_date,
            al.risk_level,
            al.affected_qty_ton as qty
     from alerts al
     where al.status = 'open'
       and al.plan_model = $1
       and al.alert_type <> 'overstock'
       ${alertFilterClause}`,
    alertValues,
  ) : { rows: [] as FullMatrixAlertRow[] }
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
  const personalVisibleProductIds = isPersonalPlanView && customerIds.length
    ? new Set(await acceptedProductIdsForCustomers(pool, customerIds))
    : null

  for (const inventory of inventories.rows) {
    const row = ensureRow(inventory)
    row.currentInventoryQty += toNumber(inventory.current_inventory_qty_ton)
    row.inventoryBalanceDate = typeof inventory.balance_date === 'string' && isDateOnly(inventory.balance_date)
      ? inventory.balance_date
      : null
    row.projectionAvailable = Boolean(
      hasCurrentShipmentSnapshot
        && row.inventoryBalanceDate
        && row.inventoryBalanceDate <= today
        && daysBetween(row.inventoryBalanceDate, today) <= 366,
    )
  }

  accumulatePlanDailyShares({
    rows: planSupply,
    planModel,
    from: sourceFrom,
    to,
    add: (planRow, date, _splitShare, bufferedShare) => {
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
      const scenarioShares = savedPlanShares(bufferedShare)
      const periodKey = periodKeyForDate(date, periods)
      if (date >= from && periodKey) {
        row.cells[periodKey].plannedQty += scenarioShares.plannedQty
        row.cells[periodKey].bufferedPlannedQty += scenarioShares.bufferedQty
      }
      addDailyQty(row.dailyDemandQty, date, scenarioShares.plannedQty)
      addDailyQty(row.dailyPlanQty, date, scenarioShares.plannedQty)
      addDailyQty(row.dailyBufferedPlanQty, date, scenarioShares.bufferedQty)
    },
  })

  for (const order of orders.rows) {
    const row = ensureRow(order)
    const orderDate = dateOnly(order.event_date)
    const periodKey = periodKeyForDate(order.event_date, periods)
    if (orderDate >= from && periodKey) row.cells[periodKey].customerOrderQty += toNumber(order.qty)
    addDailyQty(row.dailyDemandQty, orderDate, toNumber(order.qty))
    addDailyQty(row.dailyOrderQty, orderDate, toNumber(order.qty))
  }

  for (const inbound of inbounds.rows) {
    const row = ensureRow(inbound)
    const inboundDate = dateOnly(inbound.event_date)
    const periodKey = periodKeyForDate(inbound.event_date, periods)
    if (inboundDate >= from && periodKey) {
      row.cells[periodKey].inboundQty += toNumber(inbound.qty)
      addDailyQty(row.cells[periodKey].inboundEvents, inboundDate, toNumber(inbound.qty))
    }
    addDailyQty(row.dailyInboundQty, inboundDate, toNumber(inbound.qty))
  }

  const countedAlertIds = new Set<string>()
  // Persisted derived rows belong only to the formal published view. Personal
  // ratios are projected in-memory and must never inherit a formal run's
  // shortages, alert counts or alert ids.
  if (personalProjection) {
    for (const shortage of personalProjection.result.shortages) {
      if (shortage.demandDate < from || shortage.demandDate > to) continue
      if (customerIds.length && !customerIds.includes(shortage.customerId)) continue
      if (productIds.length && !productIds.includes(shortage.productId)) continue
      if (warehouseIds.length && !warehouseIds.includes(shortage.warehouseId)) continue
      if (personalVisibleProductIds && !personalVisibleProductIds.has(shortage.productId)) continue
      const periodKey = periodKeyForDate(shortage.demandDate, periods)
      const product = productMetaById.get(shortage.productId)
      const warehouse = warehouseMetaById.get(shortage.warehouseId)
      if (!periodKey || !product || !warehouse) continue
      const cell = ensureRow({
        productId: product.id,
        productCode: product.product_code,
        productName: product.product_name,
        warehouseId: warehouse.id,
        warehouseCode: warehouse.warehouse_code,
        warehouseName: warehouse.warehouse_name,
      }).cells[periodKey]
      cell.shortageQty += shortage.shortageQtyTon
      cell.shortageRiskLevel = minRiskLevel(cell.shortageRiskLevel, shortage.riskLevel)
    }

    personalProjection.result.alerts.forEach((alert, index) => {
      if (alert.alertType === 'overstock' || !alert.productId || !alert.warehouseId) return
      if (alert.customerId && customerIds.length && !customerIds.includes(alert.customerId)) return
      if (productIds.length && !productIds.includes(alert.productId)) return
      if (warehouseIds.length && !warehouseIds.includes(alert.warehouseId)) return
      if (personalVisibleProductIds && !personalVisibleProductIds.has(alert.productId)) return
      const periodKey = periodKeyForDate(alert.affectedDate ?? from, periods)
      const product = productMetaById.get(alert.productId)
      const warehouse = warehouseMetaById.get(alert.warehouseId)
      if (!periodKey || !product || !warehouse) return
      const cell = ensureRow({
        productId: product.id,
        productCode: product.product_code,
        productName: product.product_name,
        warehouseId: warehouse.id,
        warehouseCode: warehouse.warehouse_code,
        warehouseName: warehouse.warehouse_name,
      }).cells[periodKey]
      cell.openAlertCount += 1
      cell.alertRiskLevel = minRiskLevel(cell.alertRiskLevel, normalizeRiskLevel(alert.riskLevel))
      countedAlertIds.add(`personal-${index}`)
    })
  } else if (calculationFreshness.status !== 'stale') {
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
  const consumptionLookbackDays = await getParameterNumber(pool, 'demand_consumption_lookback_days', 30)
  const dailyConsumptionByWarehouseProduct = new Map<string, number>()
  await Promise.all([...warehouseProductKeys.values()].map(async ({ warehouseId, productId }) => {
    const value = await getConsumptionRate(pool, warehouseId, productId, consumptionLookbackDays, from)
    dailyConsumptionByWarehouseProduct.set(`${warehouseId}::${productId}`, value)
  }))

  for (const row of rows.values()) {
    row.dailyConsumptionQty = dailyConsumptionByWarehouseProduct.get(`${row.warehouseId}::${row.productId}`) ?? 0
    let balance = row.currentInventoryQty
    let orderOnlyBalance = row.currentInventoryQty
    const hasUsableCurrentBaseline = Boolean(
      row.inventoryBalanceDate
        && row.inventoryBalanceDate <= today
        && daysBetween(row.inventoryBalanceDate, today) <= 366,
    )
    const forecastStart = hasUsableCurrentBaseline ? addDays(row.inventoryBalanceDate!, 1) : from
    if (hasUsableCurrentBaseline && forecastStart < from) {
      for (let day = forecastStart; day < from; day = addDays(day, 1)) {
        balance += row.dailyInboundQty.get(day) ?? 0
        balance -= row.dailyDemandQty.get(day) ?? 0
        orderOnlyBalance += row.dailyInboundQty.get(day) ?? 0
        orderOnlyBalance -= row.dailyOrderQty.get(day) ?? 0
      }
    }
    row.lowestProjectedBalanceQty = periods.length ? Number.POSITIVE_INFINITY : balance
    let activeStockoutStart: string | null = null
    for (const period of periods) {
      const cell = row.cells[period.key]
      if (hasUsableCurrentBaseline && row.inventoryBalanceDate! >= from && row.inventoryBalanceDate! >= period.start) {
        // The physical balance on D already includes every source event up to
        // that day.  For an ISO-week cell containing D, remove all D-or-earlier
        // dates, not just D, so source totals and the projected balance agree.
        const settledThrough = row.inventoryBalanceDate! < period.end ? row.inventoryBalanceDate! : period.end
        const settledFrom = period.start < from ? from : period.start
        cell.inboundQty -= sumDailyQtyBetween(row.dailyInboundQty, settledFrom, settledThrough)
        for (let date = settledFrom; date <= settledThrough; date = addDays(date, 1)) {
          cell.inboundEvents.delete(date)
        }
        cell.customerOrderQty -= sumDailyQtyBetween(row.dailyOrderQty, settledFrom, settledThrough)
        cell.plannedQty -= sumDailyQtyBetween(row.dailyPlanQty, settledFrom, settledThrough)
        cell.bufferedPlannedQty -= sumDailyQtyBetween(row.dailyBufferedPlanQty, settledFrom, settledThrough)
      }
      cell.openingBalanceQty = balance
      const uncoveredPlannedQty = cell.plannedQty
      const projectedDemandQty = cell.customerOrderQty + uncoveredPlannedQty

      // 周期内逐日走余额：同一周先出库后到货时，整周轧差为正也可能在某天透支
      let intraBalance = balance
      let orderOnlyLowest = orderOnlyBalance
      let orderOnlyStockoutDate: string | null = null
      let intraLowestBalance = balance
      let intraStockoutDate: string | null = null
      let intraStockoutGapQty = 0
      const periodStart = period.start < from ? from : period.start
      for (let day = periodStart; day <= period.end; day = addDays(day, 1)) {
        // D is an end-of-day physical fact.  D's supply and demand are already
        // reflected in it, therefore only D+1 and later can change the forecast.
        if (hasUsableCurrentBaseline && day <= row.inventoryBalanceDate!) continue
        intraBalance += row.dailyInboundQty.get(day) ?? 0
        intraBalance -= row.dailyDemandQty.get(day) ?? 0
        orderOnlyBalance += row.dailyInboundQty.get(day) ?? 0
        orderOnlyBalance -= row.dailyOrderQty.get(day) ?? 0
        if (intraBalance < -INTRA_PERIOD_STOCKOUT_EPSILON) {
          activeStockoutStart ??= day
          if (!cell.riskEventStarts.includes(activeStockoutStart)) cell.riskEventStarts.push(activeStockoutStart)
        } else {
          // Only an actual recovery ends an episode; a new week does not.
          activeStockoutStart = null
        }
        orderOnlyLowest = Math.min(orderOnlyLowest, orderOnlyBalance)
        if (orderOnlyBalance < -INTRA_PERIOD_STOCKOUT_EPSILON && !orderOnlyStockoutDate) orderOnlyStockoutDate = day
        if (intraBalance < intraLowestBalance) intraLowestBalance = intraBalance
        if (intraBalance < -INTRA_PERIOD_STOCKOUT_EPSILON && !intraStockoutDate) {
          intraStockoutDate = day
          intraStockoutGapQty = Math.abs(intraBalance)
        }
      }
      cell.orderOnlyProjectedBalanceQty = Math.abs(orderOnlyBalance) < INTRA_PERIOD_STOCKOUT_EPSILON ? 0 : orderOnlyBalance
      cell.orderOnlyLowestBalanceQty = orderOnlyLowest
      cell.orderOnlyStockoutDate = orderOnlyStockoutDate
      // Separate plan dependence from urgency: keep the full-plan stock color.
      // Check every day, since a later arrival may hide an earlier order gap.
      cell.planRisk = intraStockoutDate !== null && orderOnlyStockoutDate === null
      cell.intraPeriodLowestBalanceQty = intraLowestBalance
      cell.intraPeriodStockoutDate = intraStockoutDate
      cell.intraPeriodStockoutGapQty = intraStockoutGapQty

      balance += cell.inboundQty
      balance -= projectedDemandQty
      // Do not label sub-precision floating-point residuals as scenario stockouts.
      if (Math.abs(balance) < INTRA_PERIOD_STOCKOUT_EPSILON) balance = 0
      cell.uncoveredPlannedQty = uncoveredPlannedQty
      cell.projectedDemandQty = projectedDemandQty
      cell.projectedBalanceQty = balance
    }

    // A card starts at its visible period boundary. Look through all remaining
    // daily projections, rather than dividing an ending balance by past demand.
    // Without a stockout, the finite observation window proves only a lower bound.
    let nextStockoutDate: string | null = null
    let nextStockoutEventStart: string | null = null
    for (const period of [...periods].reverse()) {
      const cell = row.cells[period.key]
      nextStockoutDate = cell.intraPeriodStockoutDate ?? nextStockoutDate
      nextStockoutEventStart = cell.riskEventStarts[0] ?? nextStockoutEventStart
      const runwayStart = period.start < from ? from : period.start
      cell.runwayCensored = nextStockoutDate === null
      cell.runwayDays = Math.max(0, daysBetween(runwayStart, nextStockoutDate ?? addDays(to, 1)))
      cell.status = statusFromCell(cell)
      if (cell.status !== 'missing' && nextStockoutEventStart && !cell.runwayCensored) {
        cell.riskEventStarts = [nextStockoutEventStart]
      }
      cell.riskLevel = row.projectionAvailable ? forecastRiskLevel(cell.status) : null
    }

    for (const period of periods) {
      const cell = row.cells[period.key]
      if (cell.projectedBalanceQty < row.lowestProjectedBalanceQty) {
        row.lowestProjectedBalanceQty = cell.projectedBalanceQty
      }
      if (cell.riskLevel && !row.earliestRiskDate) {
        row.earliestRiskDate = cell.intraPeriodStockoutDate ?? period.start
      }
      row.nearestRiskLevel = minRiskLevel(row.nearestRiskLevel, cell.riskLevel)
      if (cell.riskLevel) row.hasRisk = true
    }
    if (!Number.isFinite(row.lowestProjectedBalanceQty)) {
      row.lowestProjectedBalanceQty = balance
    }
  }

  const filteredRows = [...rows.values()].filter((row) => (!riskOnly || row.hasRisk)
    && (!alertKind || (row.projectionAvailable && periods.some(period => matchesMatrixAlert(row.cells[period.key], alertKind)))))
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

  const sortedRows = sort === 'urgency'
    ? sortMatrixRowsByUrgency(filteredRows, periods, hasCurrentShipmentSnapshot, from)
    : filteredRows

  const dimensionFiltered = productIds.length > 0 || warehouseIds.length > 0
  const uncapped = options.uncapped || Boolean(alertKind) || dimensionFiltered
  const visibleRows = uncapped ? sortedRows : sortedRows.slice(0, 300)
  const planProgress = await planProgressForPeriods(pool, {
    observationDate: query.today === undefined || query.today === null || query.today === '' ? undefined : today,
    customerIds,
    // Week labels deliberately retain their full ISO span, including an edge
    // week that extends beyond the requested forecast window. Progress follows
    // those displayed dates rather than the inventory forecast clipping.
    periods,
  })
  const openAlertCount = countedAlertIds.size
  const lowestProjected = visibleRows.reduce<number | null>((lowest, row) => {
    if (!row.projectionAvailable) return lowest
    if (lowest === null) return row.lowestProjectedBalanceQty
    return Math.min(lowest, row.lowestProjectedBalanceQty)
  }, null)

  const responseCalculationFreshness = isPersonalPlanView ? {
    status: 'current' as const,
    calculationRunId: null,
    asOf: null,
    runDate: today,
    message: null,
  } : calculationFreshness

  return {
    from,
    to,
    grain,
    planModel,
    planModelLabel: planModelLabel(planModel),
    planPostingMode: 'linear',
    planScenario: {},
    isPersonalView: isPersonalPlanView,
    readOnly: isPersonalPlanView,
    calculationRunId: responseCalculationFreshness.calculationRunId,
    asOf: responseCalculationFreshness.asOf,
    calculationFreshness: responseCalculationFreshness,
    transitSnapshotAvailable: hasCurrentShipmentSnapshot,
    progressMonth: planProgress.progressMonth.month,
    monthElapsedPct: planProgress.progressMonth.elapsedPct,
    filters: { customerIds, productIds, warehouseIds, riskOnly },
    periods,
    summary: {
      comboCount: visibleRows.length,
      totalRowCount: sortedRows.length,
      riskComboCount: visibleRows.filter((row) => row.hasRisk).length,
      p0p1ComboCount: visibleRows.filter((row) => row.nearestRiskLevel === 'P0' || row.nearestRiskLevel === 'P1').length,
      openAlertCount,
      lowestProjectedBalanceQtyTon: lowestProjected === null ? null : toFixedTon(lowestProjected),
      earliestStockoutDate: visibleRows
        .filter((row) => row.projectionAvailable)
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
      inventoryBalanceDate: row.inventoryBalanceDate,
      projectionAvailable: row.projectionAvailable,
      dailyConsumptionQtyTon: toFixedTon(row.dailyConsumptionQty),
      currentRunwayDays: row.projectionAvailable && row.dailyConsumptionQty > 0 ? Number((row.currentInventoryQty / row.dailyConsumptionQty).toFixed(1)) : null,
      lowestProjectedBalanceQtyTon: row.projectionAvailable ? toFixedTon(row.lowestProjectedBalanceQty) : null,
      earliestRiskDate: row.projectionAvailable ? row.earliestRiskDate : null,
      earliestStockoutDate: row.projectionAvailable
        ? periods.map((period) => row.cells[period.key].intraPeriodStockoutDate).find((date) => date !== null) ?? null
        : null,
      nearestRiskLevel: row.nearestRiskLevel,
      hasRisk: row.hasRisk,
      cells: Object.fromEntries(periods.map((period) => [period.key, {
        ...publicCell(
          row.cells[period.key],
          period,
          row.projectionAvailable,
          hasCurrentShipmentSnapshot,
          row.inventoryBalanceDate,
        ),
        planProgress: planProgress.forCell(row.rowKey, period.key),
      }])),
    })),
    truncated: !uncapped && sortedRows.length > visibleRows.length,
    totalRowCount: sortedRows.length,
  }
}
