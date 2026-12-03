import { addDays, dateOnly, daysBetween, isDateOnly } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { getCalculationFreshness } from '../calculation/calculationFreshness.js'
import { calculateReadOnlyProjection } from '../calculation/readOnlyCalculation.js'
import {
  listPlanSupplyInputs,
  parsePlanModel,
  planModelLabel
} from '../customerPlan/customerPlanService.js'
import { personalPlanViewIdentity } from '../customerPlan/personalPlanView.js'
import { effectiveWarehouseNetOutboundQty, loadPactaOrdersForStoka } from '../actualPickup/pactaOrderReader.js'
import { activeInventoriesSql } from '../inventory/inventorySourceSql.js'
import { getConsumptionRate } from '../inventory/inventoryService.js'
import { getPlanningProductScope } from '../masterData/planningProductsService.js'
import { getPlanningCustomerScope } from '../masterData/planningCustomersService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { buildFullMatrixPeriods, FullMatrixGrain, periodKeyForDate, publicCell, RowAccumulator, RowMeta, sortMatrixRowsByUrgency } from './fullMatrixPresentation.js'
import {
  clipPlanRowsToInventoryBaselines,
  emptyCell,
  forecastRiskLevel,
  hasUsableInventoryBaselineDate,
  matchesMatrixAlert,
  MATRIX_ALERT_KINDS,
  minRiskLevel,
  normalizeRiskLevel,
  riskRank,
  statusFromCell,
  type MatrixAlertKind,
  type RiskLevel
} from './inspectionMatrixModel.js'
import { acceptedProductIdsForCustomers, accumulatePlanDailyShares, addDailyQty, addListFilter, hasCurrentShipmentScheduleSnapshot, inClause, observationDate, parseFilterList, parsePlanScenario, requiredDate, savedPlanShares } from './inspectionShared.js'
import { planProgressForPeriods } from './monthlyPlanProgress.js'
export { getFullMatrixDetail } from './fullMatrixDetailService.js'
export { MATRIX_ALERT_KINDS } from './inspectionMatrixModel.js'
export type { MatrixAlertKind } from './inspectionMatrixModel.js'
export { parsePlanScenario } from './inspectionShared.js'
export type { PlanScenario } from './inspectionShared.js'
export { getSkuTrend } from './skuTrendService.js'

type FullMatrixSort = 'urgency'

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



// 周粒度下整周轧差会掩盖“出库日早于到货日”的透支；逐日走余额才能暴露这种断供
const INTRA_PERIOD_STOCKOUT_EPSILON = 0.0005

function sumDailyQtyBetween(bucket: ReadonlyMap<string, number>, from: string, to: string) {
  let total = 0
  for (let date = from; date <= to; date = addDays(date, 1)) {
    total += bucket.get(date) ?? 0
  }
  return total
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
  const requestedCustomerIds = parseFilterList(query.customerIds)
  const requestedProductIds = parseFilterList(query.productIds)
  const [planningScope, planningCustomerScope] = await Promise.all([
    getPlanningProductScope(pool),
    getPlanningCustomerScope(pool),
  ])
  const customerIds = requestedCustomerIds.length > 0
    ? requestedCustomerIds
    : (planningCustomerScope.configured ? planningCustomerScope.enabledIds : [])
  const productIds = requestedProductIds.length > 0
    ? requestedProductIds
    : (planningScope.configured ? planningScope.enabledIds : [])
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
     from ${activeInventoriesSql()} i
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

  const pactaOrdersResult = await loadPactaOrdersForStoka(pool, {
    customerIds: customerIds.length ? customerIds : undefined,
    productIds: productIds.length ? productIds : undefined,
    warehouseIds: warehouseIds.length ? warehouseIds : undefined,
    activeMasterDataOnly: true,
    requireSupplyBinding: true,
  })
  let orders: { rows: FullMatrixSourceRow[] }
  if (pactaOrdersResult.active) {
    const agg = new Map<string, FullMatrixSourceRow>()
    for (const order of pactaOrdersResult.orders) {
      const eventDate = order.warehouseDeductionDate ?? order.arrivalDate
      if (!eventDate || eventDate < sourceFrom || eventDate > to) continue
      const product = pactaOrdersResult.maps?.productsById.get(order.productId)
      const warehouse = pactaOrdersResult.maps?.warehousesById.get(order.warehouseId)
      const key = `${order.productId}::${order.warehouseId}::${eventDate}`
      const netOutboundTon = effectiveWarehouseNetOutboundQty(order).qtyTon
      const cur = agg.get(key)
      if (cur) {
        cur.qty = String(Number(cur.qty) + netOutboundTon)
      } else {
        agg.set(key, {
          productId: order.productId,
          productCode: product?.productCode ?? order.productId,
          productName: order.productName,
          warehouseId: order.warehouseId,
          warehouseCode: warehouse?.warehouseCode ?? order.warehouseId,
          warehouseName: order.warehouseName,
          event_date: eventDate,
          qty: String(netOutboundTon),
        })
      }
    }
    orders = { rows: [...agg.values()] }
  } else {
    const orderValues: unknown[] = [sourceFrom, to]
    const orderFilters: string[] = []
    addListFilter(orderValues, orderFilters, 'ap.customer_id', customerIds)
    addListFilter(orderValues, orderFilters, 'ap.product_id', productIds)
    addListFilter(orderValues, orderFilters, 'ap.warehouse_id', warehouseIds)
    const orderFilterClause = orderFilters.length ? `and ${orderFilters.join(' and ')}` : ''
    orders = await pool.query<FullMatrixSourceRow>(
      `select ap.product_id as "productId",
              p.product_code as "productCode",
              p.product_name as "productName",
              ap.warehouse_id as "warehouseId",
              w.warehouse_code as "warehouseCode",
              w.warehouse_name as "warehouseName",
              to_char(ap.arrival_date, 'YYYY-MM-DD') as event_date,
              coalesce(sum(ap.qty_ton), 0) as qty
       from actual_pickups ap
       join products p on p.id = ap.product_id
       join warehouses w on w.id = ap.warehouse_id
       join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
       where ap.status = 'posted'
         and p.status = 'active'
         and w.status = 'active'
         and ap.arrival_date >= $1
         and ap.arrival_date <= $2
         ${orderFilterClause}
       group by ap.product_id, p.product_code, p.product_name,
                ap.warehouse_id, w.warehouse_code, w.warehouse_name, ap.arrival_date`,
      orderValues,
    )
  }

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
     from ${activeInventoriesSql()} i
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
    if (planningScope.configured) {
      const leftOrder = planningScope.orderByProductId.get(left.productId) ?? Number.MAX_SAFE_INTEGER
      const rightOrder = planningScope.orderByProductId.get(right.productId) ?? Number.MAX_SAFE_INTEGER
      if (leftOrder !== rightOrder) return leftOrder - rightOrder
    }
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
