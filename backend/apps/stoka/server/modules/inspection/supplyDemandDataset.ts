import { getPlanningProductScope, sortAndFilterPlanningProducts } from '../masterData/planningProductsService.js'
import { getPlanningCustomerScope } from '../masterData/planningCustomersService.js'
import { enrichProductsWithCoreFolio, enrichWarehousesWithCoreFolio } from '../masterData/coreFolioCatalog.js'
import { activeInventoriesSql, activeShipmentSnapshotsSql } from '../inventory/inventorySourceSql.js'
import { addDays, dateOnly, daysBetween } from '../../shared/dates.js'
import { toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { listOrderCoverageInputs } from '../actualPickup/actualPickupService.js'
import { getCalculationFreshness } from '../calculation/calculationFreshness.js'
import { calculateReadOnlyProjection } from '../calculation/readOnlyCalculation.js'
import {
  expandPlanSupplyDemands,
  listPlanSupplyInputs,
} from '../customerPlan/customerPlanService.js'
import { personalPlanViewIdentity } from '../customerPlan/personalPlanView.js'
import { getConsumptionRateDetails } from '../inventory/inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import type {
  SupplyDemandAlert,
  SupplyDemandCell,
  SupplyDemandDataset,
  SupplyDemandPeriod,
  SupplyDemandQuery,
  SupplyDemandRow,
  SupplyDemandSource,
  SupplyDemandStatus,
} from './supplyDemandTypes.js'

const STOCKOUT_EPSILON = 0.0005
const MAX_INVENTORY_REPLAY_DAYS = 366

type ProductRow = {
  id: string
  product_code: string
  product_name: string
  product_family: string | null
  specification: string | null
  base_unit: string
}

type WarehouseRow = {
  id: string
  warehouse_code: string
  warehouse_name: string
}

type InventoryRow = {
  id: string
  warehouse_id: string
  product_id: string
  on_hand_qty_ton: string
  balance_date: unknown
  update_source: string
  update_time: unknown
}

type InboundRow = {
  id: string
  shipment_code: string
  warehouse_id: string
  product_id: string
  inbound_date: unknown
  quantity_ton: string
  updated_at: unknown
}

type AlertRow = {
  id: string
  calculation_run_id: string | null
  alert_type: string
  risk_level: string | null
  customer_id: string | null
  warehouse_id: string
  product_id: string
  affected_qty_ton: string | null
  affected_date: unknown
  reason: string
  suggested_action: string
  owner: string | null
  status: string
}

type RowAccumulator = {
  product: ProductRow
  warehouse: WarehouseRow
  rowKey: string
  inventories: InventoryRow[]
  dailyOrders: Float64Array
  dailyPlans: Float64Array
  dailyInbounds: Float64Array
  alerts: SupplyDemandAlert[]
  hasRecord: boolean
}

type MutablePeriod = {
  isInventoryBaseline: boolean
  hasStarted: boolean
  hasUnknownProjection: boolean
  openingBalanceQtyTon: number | null
  customerOrderQtyTon: number
  uncoveredPlannedQtyTon: number
  inboundQtyTon: number
  projectedBalanceQtyTon: number | null
  intraPeriodLowestBalanceQtyTon: number | null
  intraPeriodStockoutDate: string | null
  intraPeriodStockoutGapQtyTon: number | null
}

function rowKey(productId: string, warehouseId: string) {
  // Preserve the established matrix identity so existing drill-down URLs remain stable.
  return `${productId}::${warehouseId}`
}

function addInFilter(params: unknown[], clauses: string[], expression: string, values: string[]) {
  if (!values.length) return
  const placeholders = values.map((value) => {
    params.push(value)
    return `$${params.length}`
  })
  clauses.push(`${expression} in (${placeholders.join(', ')})`)
}

function validDate(value: unknown) {
  const date = dateOnly(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null
}

function usableInventoryCutoff(inventories: InventoryRow[], businessDate: string) {
  const dates = inventories.map((inventory) => validDate(inventory.balance_date))
  const presentDates = dates.filter((date): date is string => date !== null)
  const distinctDates = new Set(presentDates)
  if (inventories.length === 0 || dates.some((date) => date === null) || distinctDates.size !== 1) return null
  const cutoff = presentDates[0]
  if (cutoff > businessDate || daysBetween(cutoff, businessDate) > MAX_INVENTORY_REPLAY_DAYS) return null
  return cutoff
}

function eventStartForRow(row: RowAccumulator, businessDate: string) {
  const cutoff = usableInventoryCutoff(row.inventories, businessDate)
  return cutoff ? addDays(cutoff, 1) : businessDate
}

function timestamp(value: unknown) {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString()
  }
  return null
}

function roundTon(value: number) {
  return Number(value.toFixed(3))
}

function roundRunway(value: number) {
  return Number(value.toFixed(1))
}

const riskRank: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 }

function highestRisk(values: Array<string | null | undefined>) {
  return values.filter((value): value is string => Boolean(value)).sort((left, right) => (
    (riskRank[left] ?? 100) - (riskRank[right] ?? 100) || left.localeCompare(right)
  ))[0] ?? null
}

function statusForCell(input: {
  dataStatus: SupplyDemandRow['dataStatus']
  forecastUnavailableReason: string | null
  hasRecord: boolean
  cell: MutablePeriod
  periodStart: string
  nextStockoutDate: string | null
}) {
  if (input.dataStatus === 'missing' || input.dataStatus === 'mixed_dates') return 'missing' as const
  if (!input.hasRecord) return 'none' as const
  // A physical end-of-day balance remains known even when the following
  // projection is unavailable.  Every later period is still fail-closed.
  if (input.forecastUnavailableReason && (input.cell.hasUnknownProjection || !input.cell.isInventoryBaseline)) return 'missing' as const
  if (input.cell.hasUnknownProjection) return 'missing' as const
  if (!input.nextStockoutDate) return 'covered' as const
  const daysToStockout = Math.max(0, daysBetween(input.periodStart, input.nextStockoutDate))
  if (daysToStockout <= 7) return 'critical' as const
  if (daysToStockout <= 14) return 'risk' as const
  if (daysToStockout <= 30) return 'warning' as const
  return 'covered' as const
}

function forecastRiskLevel(status: SupplyDemandStatus) {
  if (status === 'critical') return 'P1'
  if (status === 'risk') return 'P2'
  if (status === 'warning') return 'P3'
  return null
}

function periodForDate(date: string, periods: SupplyDemandPeriod[]) {
  return periods.find((period) => date >= period.start && date <= period.end) ?? null
}

function customerAllowed(customerId: string | null, customerIds: Set<string>) {
  return customerIds.size === 0 || (customerId !== null && customerIds.has(customerId))
}

function compareSources(left: SupplyDemandSource, right: SupplyDemandSource) {
  const kindRank: Record<SupplyDemandSource['kind'], number> = { inventory: 0, order: 1, plan: 2, inbound: 3 }
  return left.rowKey.localeCompare(right.rowKey)
    || kindRank[left.kind] - kindRank[right.kind]
    || (left.date ?? '').localeCompare(right.date ?? '')
    || left.id.localeCompare(right.id)
}

export async function loadSupplyDemandDataset(
  pool: Queryable,
  query: SupplyDemandQuery,
  periods: SupplyDemandPeriod[],
  businessDate: string,
): Promise<SupplyDemandDataset> {
  const readAt = new Date().toISOString()
  const isPersonalPlanView = Boolean(personalPlanViewIdentity())
  const [planningScope, planningCustomerScope] = await Promise.all([
    getPlanningProductScope(pool),
    getPlanningCustomerScope(pool),
  ])
  const effectiveProductIds = query.productIds.length > 0
    ? query.productIds
    : (planningScope.configured ? planningScope.enabledIds : [])
  const effectiveCustomerIds = query.customerIds.length > 0
    ? query.customerIds
    : (planningCustomerScope.configured ? planningCustomerScope.enabledIds : [])
  const productParams: unknown[] = []
  const productClauses = ["p.status = 'active'"]
  addInFilter(productParams, productClauses, 'p.id', effectiveProductIds)
  if (effectiveCustomerIds.length) {
    const placeholders = effectiveCustomerIds.map((customerId) => {
      productParams.push(customerId)
      return `$${productParams.length}`
    }).join(', ')
    productClauses.push(`p.id in (
      select binding.product_id
      from product_customer_bindings binding
      where binding.customer_id in (${placeholders})
      union
      select substitution.substitute_product_id
      from product_customer_substitutions substitution
      where substitution.customer_id in (${placeholders})
    )`)
  }
  const rawProductsResult = await pool.query<ProductRow>(
    `select p.id, p.product_code, p.product_name, p.product_family, p.specification, p.base_unit
     from products p
     where ${productClauses.join(' and ')}
     order by p.id`,
    productParams,
  )
  const enrichedProductRows = await enrichProductsWithCoreFolio(
    pool,
    rawProductsResult.rows as unknown as Record<string, unknown>[],
  ) as unknown as ProductRow[]
  const products = {
    rows: planningScope.configured && query.productIds.length === 0
      ? sortAndFilterPlanningProducts(enrichedProductRows, planningScope)
      : enrichedProductRows,
  }

  const warehouseParams: unknown[] = []
  const warehouseClauses = ["w.status = 'active'"]
  addInFilter(warehouseParams, warehouseClauses, 'w.id', query.warehouseIds)
  const rawWarehouses = await pool.query<WarehouseRow>(
    `select w.id, w.warehouse_code, w.warehouse_name
     from warehouses w
     where ${warehouseClauses.join(' and ')}
     order by w.id`,
    warehouseParams,
  )
  const warehouses = {
    rows: await enrichWarehousesWithCoreFolio(
      pool,
      rawWarehouses.rows as unknown as Record<string, unknown>[],
    ) as unknown as WarehouseRow[],
  }

  const productById = new Map(products.rows.map((product) => [product.id, product]))
  const warehouseById = new Map(warehouses.rows.map((warehouse) => [warehouse.id, warehouse]))
  const inventoryParams: unknown[] = []
  const inventoryClauses = ["i.status = 'normal'"]
  addInFilter(inventoryParams, inventoryClauses, 'i.product_id', products.rows.map((product) => product.id))
  addInFilter(inventoryParams, inventoryClauses, 'i.warehouse_id', warehouses.rows.map((warehouse) => warehouse.id))
  const inventoryRows = products.rows.length && warehouses.rows.length
    ? await pool.query<InventoryRow>(
      `select i.id, i.warehouse_id, i.product_id, i.on_hand_qty_ton,
              to_char(i.balance_date, 'YYYY-MM-DD') as balance_date,
              i.update_source, i.update_time
       from ${activeInventoriesSql()} i
       where ${inventoryClauses.join(' and ')}
       order by i.warehouse_id, i.product_id, i.update_time, i.id`,
      inventoryParams,
    )
    : { rows: [] as InventoryRow[] }
  const shipmentSnapshotResult = await pool.query<{ id: string }>(
    `select id
     from ${activeShipmentSnapshotsSql()} shipment_schedule_snapshots
     where is_current = true
     limit 1`,
  )
  const currentShipmentSnapshot = shipmentSnapshotResult.rows[0] ?? null
  const replayCutoffs = inventoryRows.rows.flatMap((inventory) => {
    const cutoff = validDate(inventory.balance_date)
    return cutoff && cutoff <= businessDate && daysBetween(cutoff, businessDate) <= MAX_INVENTORY_REPLAY_DAYS
      ? [cutoff]
      : []
  })
  const earliestEventDate = replayCutoffs.length
    ? addDays(replayCutoffs.sort()[0], 1)
    : businessDate
  const simulationStart = earliestEventDate < businessDate ? earliestEventDate : businessDate
  const totalDays = daysBetween(simulationStart, query.to) + 1
  const allDates = Array.from({ length: totalDays }, (_, index) => addDays(simulationStart, index))
  const dateIndex = new Map(allDates.map((date, index) => [date, index]))
  const periodByDate = new Map(allDates.flatMap((date) => {
    if (date < query.from) return []
    const period = periodForDate(date, periods)
    return period ? [[date, period] as const] : []
  }))
  const rows = new Map<string, RowAccumulator>()

  const ensureRow = (productId: string, warehouseId: string) => {
    const product = productById.get(productId)
    const warehouse = warehouseById.get(warehouseId)
    if (!product || !warehouse) return null
    const key = rowKey(productId, warehouseId)
    const existing = rows.get(key)
    if (existing) return existing
    const row: RowAccumulator = {
      product,
      warehouse,
      rowKey: key,
      inventories: [],
      dailyOrders: new Float64Array(totalDays),
      dailyPlans: new Float64Array(totalDays),
      dailyInbounds: new Float64Array(totalDays),
      alerts: [],
      hasRecord: false,
    }
    rows.set(key, row)
    return row
  }

  if (query.includeEmpty) {
    for (const product of products.rows) {
      for (const warehouse of warehouses.rows) ensureRow(product.id, warehouse.id)
    }
  }

  const sources: SupplyDemandSource[] = []
  for (const inventory of inventoryRows.rows) {
    const row = ensureRow(inventory.product_id, inventory.warehouse_id)
    if (!row) continue
    row.inventories.push(inventory)
    row.hasRecord = true
    const onHand = toNumber(inventory.on_hand_qty_ton)
    const inventoryBalanceDate = validDate(inventory.balance_date)
    const replayAgeDays = inventoryBalanceDate && inventoryBalanceDate <= businessDate
      ? daysBetween(inventoryBalanceDate, businessDate)
      : null
    const inventoryDateFacts = inventoryBalanceDate === null
      ? [{ label: '预测采用状态', value: '库存截止日缺失，预测余额不可用' }]
      : inventoryBalanceDate > businessDate
        ? [{ label: '预测采用状态', value: `库存截止日晚于业务日 ${businessDate}，预测余额不可用` }]
        : replayAgeDays !== null && replayAgeDays > MAX_INVENTORY_REPLAY_DAYS
          ? [{ label: '预测采用状态', value: `库存截止日距业务日超过 ${MAX_INVENTORY_REPLAY_DAYS} 天，预测余额不可用` }]
          : !currentShipmentSnapshot
            ? [{ label: '预测采用状态', value: '缺少当前在途快照，无法完整推演库存余额' }]
          : inventoryBalanceDate < businessDate
            ? [
                { label: '历史推演', value: inventoryBalanceDate < addDays(businessDate, -1)
                  ? `${addDays(inventoryBalanceDate, 1)} 至 ${addDays(businessDate, -1)} 已按订单与可用入仓事件推演`
                  : '业务日前无额外历史日期需要推演' },
                { label: '预测起算日', value: businessDate },
                { label: '实盘可撑天数口径', value: '按飞书日终实盘库存估算' },
              ]
            : [
                { label: '预测起算日', value: addDays(businessDate, 1) },
                { label: '预测采用状态', value: '业务日库存为当日日终实盘，当日需求与入仓不再重复计入' },
                { label: '实盘可撑天数口径', value: '按飞书日终实盘库存估算' },
              ]
    sources.push({
      id: inventory.id,
      kind: 'inventory',
      rowKey: row.rowKey,
      date: inventoryBalanceDate,
      label: `库存记录 ${inventory.id}`,
      qtyTon: roundTon(onHand),
      facts: [
        { label: '当前库存（吨）', value: roundTon(onHand) },
        { label: '库存截止日', value: inventoryBalanceDate },
        { label: '更新来源', value: inventory.update_source },
        { label: '更新时间', value: timestamp(inventory.update_time) },
        ...inventoryDateFacts,
      ],
    })
  }

  const customerScope = new Set(effectiveCustomerIds)
  const orderInput = await listOrderCoverageInputs(pool, {
    today: simulationStart,
    to: query.to,
    customerIds: effectiveCustomerIds.length ? effectiveCustomerIds : undefined,
    productIds: products.rows.map((product) => product.id),
    warehouseIds: warehouses.rows.map((warehouse) => warehouse.id),
  })
  const visibleOrders = orderInput.orders.filter((order) => (
    order.arrivalDate <= query.to
    && productById.has(order.productId)
    && warehouseById.has(order.warehouseId)
    && customerAllowed(order.customerId, customerScope)
  ))
  const customerIds = [...new Set(visibleOrders.map((order) => order.customerId))]
  const customerParams: unknown[] = []
  const customerClauses = ['true']
  addInFilter(customerParams, customerClauses, 'id', customerIds)
  const customerRows = customerIds.length
    ? await pool.query<{ id: string; customer_name: string }>(
      `select id, customer_name from customers where ${customerClauses.join(' and ')}`,
      customerParams,
    )
    : { rows: [] as Array<{ id: string; customer_name: string }> }
  const customerNameById = new Map(customerRows.rows.map((customer) => [customer.id, customer.customer_name]))
  for (const order of visibleOrders) {
    const index = dateIndex.get(order.arrivalDate)
    const row = ensureRow(order.productId, order.warehouseId)
    if (index === undefined || !row || order.arrivalDate < eventStartForRow(row, businessDate)) continue
    row.dailyOrders[index] += order.quantityTon
    row.hasRecord = true
    const customerName = customerNameById.get(order.customerId) ?? order.customerId
    sources.push({
      id: order.id,
      kind: 'order',
      rowKey: row.rowKey,
      date: order.arrivalDate,
      label: `客户订单 ${order.id}`,
      customerId: order.customerId,
      customerName,
      qtyTon: roundTon(order.quantityTon),
      contributions: [{ date: order.arrivalDate, qtyTon: roundTon(order.quantityTon) }],
      facts: [
        { label: '客户', value: customerName },
        { label: '到货日期', value: order.arrivalDate },
        { label: '订单状态', value: 'posted' },
      ],
    })
  }

  const planRows = (await listPlanSupplyInputs(pool, {
    today: businessDate,
    to: query.to,
    customerIds: effectiveCustomerIds.length ? effectiveCustomerIds : undefined,
    productIds: products.rows.map((product) => product.id),
    warehouseIds: warehouses.rows.map((warehouse) => warehouse.id),
    validOnly: true,
  })).filter((plan) => (
    productById.has(plan.productId)
    && warehouseById.has(plan.warehouseId)
    && customerAllowed(plan.customerId, customerScope)
  ))
  const planBySplitId = new Map(planRows.map((plan) => [plan.splitId, plan]))
  const planContributions = new Map<string, Array<{ date: string; qtyTon: number }>>()
  for (const plan of planRows) {
    const row = ensureRow(plan.productId, plan.warehouseId)
    if (!row) continue
    for (const point of expandPlanSupplyDemands([plan], query.planModel, {
      outputFrom: eventStartForRow(row, businessDate),
      outputTo: query.to,
    })) {
      const index = dateIndex.get(point.demandDate)
      if (index === undefined) continue
      row.dailyPlans[index] += point.bufferedQtyTon
      row.hasRecord = true
      const contributions = planContributions.get(point.splitId) ?? []
      contributions.push({ date: point.demandDate, qtyTon: point.bufferedQtyTon })
      planContributions.set(point.splitId, contributions)
    }
  }
  for (const [splitId, contributions] of planContributions) {
    const plan = planBySplitId.get(splitId)
    if (!plan || !contributions.length) continue
    const row = rows.get(rowKey(plan.productId, plan.warehouseId))
    if (!row) continue
    const quantity = contributions.reduce((sum, contribution) => sum + contribution.qtyTon, 0)
    sources.push({
      id: splitId,
      kind: 'plan',
      rowKey: row.rowKey,
      date: contributions[0].date,
      endDate: contributions.at(-1)?.date ?? contributions[0].date,
      label: `客户计划 ${plan.planId}`,
      customerId: plan.customerId,
      customerName: plan.customerName ?? plan.customerId,
      qtyTon: roundTon(quantity),
      contributions,
      facts: [
        { label: '计划 ID', value: plan.planId },
        { label: '计划开始日', value: plan.planStartDate },
        { label: '计划结束日', value: plan.planEndDate },
        { label: '原始大仓拆分（吨）', value: roundTon(plan.splitQtyTon) },
        { label: '计划放大比例（%）', value: plan.amplificationPct ?? 100 },
        { label: '余量分摊起日', value: plan.scheduleStartDate },
        { label: '生命周期', value: plan.lifecycleStatus },
      ],
    })
  }

  const inboundParams: unknown[] = [simulationStart, query.to]
  const inboundClauses = [
    's.expected_warehouse_date >= $1',
    's.expected_warehouse_date <= $2',
  ]
  addInFilter(inboundParams, inboundClauses, 's.product_id', products.rows.map((product) => product.id))
  addInFilter(inboundParams, inboundClauses, 's.target_warehouse_id', warehouses.rows.map((warehouse) => warehouse.id))
  const inboundRows = products.rows.length && warehouses.rows.length
    ? await pool.query<InboundRow>(
      `select s.id, s.shipment_code, s.target_warehouse_id as warehouse_id, s.product_id,
              to_char(s.expected_warehouse_date, 'YYYY-MM-DD') as inbound_date,
              s.quantity_ton, s.updated_at
       from ${weeklyShipmentSupplySql()} s
       where ${inboundClauses.join(' and ')}
       order by s.expected_warehouse_date, s.target_warehouse_id, s.product_id, s.id`,
      inboundParams,
    )
    : { rows: [] as InboundRow[] }
  for (const inbound of inboundRows.rows) {
    const date = validDate(inbound.inbound_date)
    const index = date ? dateIndex.get(date) : undefined
    const row = ensureRow(inbound.product_id, inbound.warehouse_id)
    if (!date || index === undefined || !row || date < eventStartForRow(row, businessDate)) continue
    const quantity = toNumber(inbound.quantity_ton)
    row.dailyInbounds[index] += quantity
    row.hasRecord = true
    sources.push({
      id: inbound.id,
      kind: 'inbound',
      rowKey: row.rowKey,
      date,
      label: `预计入仓 ${inbound.shipment_code}`,
      qtyTon: roundTon(quantity),
      contributions: [{ date, qtyTon: roundTon(quantity) }],
      facts: [
        { label: '周度到货标识', value: inbound.shipment_code },
        { label: '预计可用日期', value: date },
        { label: '来源更新时间', value: timestamp(inbound.updated_at) },
      ],
    })
  }

  const freshness = await getCalculationFreshness(pool)
  const personalProjection = isPersonalPlanView
    ? await calculateReadOnlyProjection(pool, { today: businessDate, planModel: query.planModel })
    : null
  const alertParams: unknown[] = [query.planModel, query.from, query.to, freshness.calculationRunId]
  const alertClauses = [
    'a.plan_model = $1',
    '(a.affected_date is null or a.affected_date between $2 and $3)',
    'a.calculation_run_id = $4',
  ]
  addInFilter(alertParams, alertClauses, 'a.product_id', products.rows.map((product) => product.id))
  addInFilter(alertParams, alertClauses, 'a.warehouse_id', warehouses.rows.map((warehouse) => warehouse.id))
  const alertRows = !isPersonalPlanView && freshness.status === 'current' && products.rows.length && warehouses.rows.length
    ? await pool.query<AlertRow>(
      `select a.id, a.calculation_run_id, a.alert_type, a.risk_level, a.customer_id,
              a.warehouse_id, a.product_id, a.affected_qty_ton,
              to_char(a.affected_date, 'YYYY-MM-DD') as affected_date,
              a.reason, a.suggested_action, a.owner, a.status
       from alerts a
       where ${alertClauses.join(' and ')}
       order by a.affected_date nulls last, a.id`,
      alertParams,
    )
    : { rows: [] as AlertRow[] }
  const effectiveAlertRows: AlertRow[] = personalProjection
    ? personalProjection.result.alerts.flatMap((alert, index) => (
        alert.productId && alert.warehouseId ? [{
          id: `personal-${index}`,
          calculation_run_id: null,
          alert_type: alert.alertType,
          risk_level: alert.riskLevel,
          customer_id: alert.customerId,
          warehouse_id: alert.warehouseId,
          product_id: alert.productId,
          affected_qty_ton: alert.affectedQtyTon === null ? null : String(alert.affectedQtyTon),
          affected_date: alert.affectedDate,
          reason: alert.reason,
          suggested_action: alert.suggestedAction,
          owner: null,
          status: 'open',
        }] : []
      ))
    : alertRows.rows
  const alertCustomerIds = [...new Set(effectiveAlertRows.flatMap((alert) => (
    alert.customer_id && customerAllowed(alert.customer_id, customerScope) ? [alert.customer_id] : []
  )))]
  const missingAlertCustomerIds = alertCustomerIds.filter((customerId) => !customerNameById.has(customerId))
  if (missingAlertCustomerIds.length) {
    const params: unknown[] = []
    const clauses = ['true']
    addInFilter(params, clauses, 'id', missingAlertCustomerIds)
    const alertCustomers = await pool.query<{ id: string; customer_name: string }>(
      `select id, customer_name from customers where ${clauses.join(' and ')}`,
      params,
    )
    for (const customer of alertCustomers.rows) customerNameById.set(customer.id, customer.customer_name)
  }
  const alerts: SupplyDemandAlert[] = []
  for (const alert of effectiveAlertRows) {
    if (alert.customer_id && !customerAllowed(alert.customer_id, customerScope)) continue
    const affectedDate = validDate(alert.affected_date)
    if (affectedDate !== null && (affectedDate < query.from || affectedDate > query.to)) continue
    const row = ensureRow(alert.product_id, alert.warehouse_id)
    if (!row) continue
    const item: SupplyDemandAlert = {
      id: alert.id,
      rowKey: row.rowKey,
      type: alert.alert_type,
      riskLevel: alert.risk_level,
      status: alert.status,
      affectedDate,
      qtyTon: alert.affected_qty_ton === null ? null : roundTon(toNumber(alert.affected_qty_ton)),
      reason: alert.reason,
      suggestedAction: alert.suggested_action,
      customerId: alert.customer_id,
      customerName: alert.customer_id ? customerNameById.get(alert.customer_id) ?? null : null,
      owner: alert.owner,
      calculationRunId: alert.calculation_run_id,
    }
    row.alerts.push(item)
    row.hasRecord = true
    alerts.push(item)
  }

  for (const [key, row] of rows) {
    if (!query.includeEmpty && !row.hasRecord) rows.delete(key)
  }

  const consumptionLookbackDays = await getParameterNumber(pool, 'demand_consumption_lookback_days', 30)
  const consumptionDetails = await getConsumptionRateDetails(
    pool,
    [...rows.values()].map((row) => ({ warehouseId: row.warehouse.id, productId: row.product.id })),
    consumptionLookbackDays,
    businessDate,
  )

  const publicRows: SupplyDemandRow[] = []
  for (const row of rows.values()) {
    const inventoryDates = row.inventories.map((inventory) => validDate(inventory.balance_date))
    const presentInventoryDates = inventoryDates.filter((date): date is string => date !== null).sort()
    const distinctInventoryDates = new Set(presentInventoryDates)
    const dataStatus: SupplyDemandRow['dataStatus'] = row.inventories.length === 0
      ? row.hasRecord ? 'missing' : 'no_records'
      : inventoryDates.some((date) => date === null)
        ? 'missing'
        : distinctInventoryDates.size > 1
          ? 'mixed_dates'
          : presentInventoryDates[0] > businessDate
            ? 'missing'
            : presentInventoryDates[0] < businessDate
              ? 'dated'
              : 'complete'
    const inventoryEffectiveDate = inventoryDates.length > 0
      && !inventoryDates.some((date) => date === null)
      && distinctInventoryDates.size === 1
      ? presentInventoryDates[0]
      : null
    const replayAgeDays = inventoryEffectiveDate && inventoryEffectiveDate <= businessDate
      ? daysBetween(inventoryEffectiveDate, businessDate)
      : null
    const forecastUnavailableReason = row.inventories.length === 0
      ? '缺少库存实盘，预测余额不可用'
      : inventoryDates.some((date) => date === null)
        ? '库存截止日缺失，预测余额不可用'
        : distinctInventoryDates.size > 1
          ? '同一仓库与产品存在多个库存截止日，无法确定预测基线'
          : inventoryEffectiveDate && inventoryEffectiveDate > businessDate
            ? `库存截止日晚于业务日 ${businessDate}，预测余额不可用`
            : replayAgeDays !== null && replayAgeDays > MAX_INVENTORY_REPLAY_DAYS
              ? `库存截止日距业务日超过 ${MAX_INVENTORY_REPLAY_DAYS} 天，超出历史推演上限`
              : !currentShipmentSnapshot
                ? '缺少当前在途快照，无法完整推演库存余额'
                : null
    const hasUsableForecast = inventoryEffectiveDate !== null
      && inventoryEffectiveDate <= businessDate
      && replayAgeDays !== null
      && replayAgeDays <= MAX_INVENTORY_REPLAY_DAYS
      && currentShipmentSnapshot !== null
    const projectionStartDate = inventoryEffectiveDate !== null
      && inventoryEffectiveDate <= businessDate
      && replayAgeDays !== null
      && replayAgeDays <= MAX_INVENTORY_REPLAY_DAYS
      ? inventoryEffectiveDate < businessDate ? businessDate : addDays(businessDate, 1)
      : null
    const replayedUntil = inventoryEffectiveDate === businessDate
      ? businessDate
      : hasUsableForecast && inventoryEffectiveDate && inventoryEffectiveDate < businessDate
        ? addDays(businessDate, -1)
        : null
    const onHandQtyTon = row.inventories.length
      ? row.inventories.reduce((sum, inventory) => sum + toNumber(inventory.on_hand_qty_ton), 0)
      : null
    const currentInventoryQtyTon = onHandQtyTon
    const consumption = consumptionDetails.get(`${row.warehouse.id}::${row.product.id}`)
      ?? { dailyRate: 0, source: 'none' as const }
    const currentRunwayDays = !['complete', 'dated'].includes(dataStatus)
      || onHandQtyTon === null || consumption.dailyRate <= 0
      ? null
      : roundRunway(onHandQtyTon / consumption.dailyRate)
    const periodState = new Map<string, MutablePeriod>(periods.map((period) => [period.key, {
      isInventoryBaseline: false,
      hasStarted: false,
      hasUnknownProjection: false,
      openingBalanceQtyTon: null,
      customerOrderQtyTon: 0,
      uncoveredPlannedQtyTon: 0,
      inboundQtyTon: 0,
      projectedBalanceQtyTon: null,
      intraPeriodLowestBalanceQtyTon: null,
      intraPeriodStockoutDate: null,
      intraPeriodStockoutGapQtyTon: null,
    }]))
    let balance = hasUsableForecast || inventoryEffectiveDate === businessDate ? currentInventoryQtyTon : null
    let projectedCurrentInventoryQtyTon: number | null = null
    let hasObservedDemand = false
    let hasObservedInbound = false
    for (let index = 0; index < allDates.length; index += 1) {
      const date = allDates[index]
      const period = periodByDate.get(date) ?? null
      const state = period ? periodState.get(period.key) : null
      const isInventoryBaseline = inventoryEffectiveDate === businessDate && date === businessDate
      if (date === businessDate && inventoryEffectiveDate !== businessDate) {
        projectedCurrentInventoryQtyTon = balance
      }
      if (state && !state.hasStarted) {
        state.hasStarted = true
        state.isInventoryBaseline = isInventoryBaseline
        if (!isInventoryBaseline && balance !== null) {
          state.openingBalanceQtyTon = balance
          state.intraPeriodLowestBalanceQtyTon = balance
        }
      }
      if (isInventoryBaseline) {
        if (state) {
          state.projectedBalanceQtyTon = balance
          state.intraPeriodLowestBalanceQtyTon = balance
        }
        if (!hasUsableForecast) balance = null
        continue
      }
      const inbound = row.dailyInbounds[index]
      const order = row.dailyOrders[index]
      const plan = row.dailyPlans[index]
      if (balance !== null) {
        balance += inbound
        balance -= order + plan
        if (Math.abs(balance) < STOCKOUT_EPSILON) balance = 0
      }
      if (!state) continue
      if (order !== 0 || plan !== 0) hasObservedDemand = true
      if (inbound !== 0) hasObservedInbound = true
      state.inboundQtyTon += inbound
      state.customerOrderQtyTon += order
      state.uncoveredPlannedQtyTon += plan
      state.projectedBalanceQtyTon = balance
      if (balance !== null) {
        state.intraPeriodLowestBalanceQtyTon = state.intraPeriodLowestBalanceQtyTon === null
          ? balance
          : Math.min(state.intraPeriodLowestBalanceQtyTon, balance)
        if (balance < -STOCKOUT_EPSILON && !state.intraPeriodStockoutDate) {
          state.intraPeriodStockoutDate = date
          state.intraPeriodStockoutGapQtyTon = Math.abs(balance)
        }
      } else {
        state.hasUnknownProjection = true
        state.intraPeriodLowestBalanceQtyTon = null
      }
    }
    const currentProjectedRunwayDays = projectedCurrentInventoryQtyTon === null || consumption.dailyRate <= 0
      ? null
      : roundRunway(projectedCurrentInventoryQtyTon / consumption.dailyRate)

    const cells: Record<string, SupplyDemandCell> = {}
    const openDatedAlertsByPeriod = new Map<string, SupplyDemandAlert[]>()
    for (const alert of row.alerts) {
      if (alert.status !== 'open' || alert.affectedDate === null) continue
      const period = periodForDate(alert.affectedDate, periods)
      if (!period) continue
      openDatedAlertsByPeriod.set(period.key, [...(openDatedAlertsByPeriod.get(period.key) ?? []), alert])
    }
    const nextStockoutByPeriod = new Map<string, string | null>()
    let nextStockoutDate: string | null = null
    for (const period of [...periods].reverse()) {
      nextStockoutDate = periodState.get(period.key)!.intraPeriodStockoutDate ?? nextStockoutDate
      nextStockoutByPeriod.set(period.key, nextStockoutDate)
    }
    for (const period of periods) {
      const state = periodState.get(period.key)!
      const periodAlerts = openDatedAlertsByPeriod.get(period.key) ?? []
      const alertRiskLevel = highestRisk(periodAlerts.map((alert) => alert.riskLevel))
      cells[period.key] = {
        isInventoryBaseline: state.isInventoryBaseline || undefined,
        openingBalanceQtyTon: state.openingBalanceQtyTon === null ? null : roundTon(state.openingBalanceQtyTon),
        customerOrderQtyTon: roundTon(state.customerOrderQtyTon),
        uncoveredPlannedQtyTon: roundTon(state.uncoveredPlannedQtyTon),
        projectedDemandQtyTon: roundTon(state.customerOrderQtyTon + state.uncoveredPlannedQtyTon),
        inboundQtyTon: roundTon(state.inboundQtyTon),
        projectedBalanceQtyTon: state.projectedBalanceQtyTon === null ? null : roundTon(state.projectedBalanceQtyTon),
        intraPeriodLowestBalanceQtyTon: state.intraPeriodLowestBalanceQtyTon === null
          ? null : roundTon(state.intraPeriodLowestBalanceQtyTon),
        intraPeriodStockoutDate: state.intraPeriodStockoutDate,
        intraPeriodStockoutGapQtyTon: state.intraPeriodStockoutGapQtyTon === null
          ? null : roundTon(state.intraPeriodStockoutGapQtyTon),
        status: statusForCell({
          dataStatus,
          forecastUnavailableReason,
          hasRecord: row.hasRecord,
          cell: state,
          periodStart: period.start,
          nextStockoutDate: nextStockoutByPeriod.get(period.key) ?? null,
        }),
        openAlertCount: periodAlerts.length,
        alertTypes: [...new Set(periodAlerts.map((alert) => alert.type))].sort(),
        alertRiskLevel,
        alertIds: periodAlerts.map((alert) => alert.id).sort(),
      }
    }

    const openAlerts = row.alerts.filter((alert) => alert.status === 'open')
    const earliestStockoutDate = periods.flatMap((period) => {
      const date = cells[period.key].intraPeriodStockoutDate
      return date ? [date] : []
    }).sort()[0] ?? null
    const projectedBalances = periods.flatMap((period) => {
      const value = cells[period.key].intraPeriodLowestBalanceQtyTon
      return value === null ? [] : [value]
    })
    const updatedTimes = row.inventories.map((inventory) => timestamp(inventory.update_time))
      .filter((value): value is string => value !== null).sort()
    // Persisted alerts are audit/history facts.  A row becomes a supply risk only
    // from the current request's daily trajectory and its first negative balance.
    const forecastRiskCells = periods.filter((period) => ['warning', 'risk', 'critical'].includes(cells[period.key].status))
    const earliestRiskDate = forecastRiskCells[0]?.start ?? null
    const nearestRiskLevel = highestRisk(forecastRiskCells.map((period) => forecastRiskLevel(cells[period.key].status)))

    publicRows.push({
      rowKey: row.rowKey,
      warehouseId: row.warehouse.id,
      warehouseCode: row.warehouse.warehouse_code,
      warehouseName: row.warehouse.warehouse_name,
      productId: row.product.id,
      productCode: row.product.product_code,
      productName: row.product.product_name,
      productFamily: row.product.product_family,
      specification: row.product.specification,
      unit: row.product.base_unit,
      currentInventoryQtyTon: currentInventoryQtyTon === null ? null : roundTon(currentInventoryQtyTon),
      projectedCurrentInventoryQtyTon: projectedCurrentInventoryQtyTon === null
        ? null
        : roundTon(projectedCurrentInventoryQtyTon),
      balanceDate: presentInventoryDates[0] ?? null,
      balanceDateTo: presentInventoryDates.at(-1) ?? null,
      inventoryEffectiveDate,
      projectionStartDate,
      replayedUntil,
      forecastUnavailableReason,
      updateSource: [...new Set(row.inventories.map((inventory) => inventory.update_source))].sort(),
      inventoryUpdatedAt: updatedTimes.at(-1) ?? null,
      dailyConsumptionQtyTon: roundTon(consumption.dailyRate),
      consumptionSource: consumption.source,
      consumptionLookbackDays,
      consumptionBaseDate: businessDate,
      currentRunwayDays,
      currentProjectedRunwayDays,
      dataStatus,
      earliestRiskDate,
      earliestStockoutDate,
      lowestProjectedBalanceQtyTon: projectedBalances.length ? Math.min(...projectedBalances) : null,
      openAlertCount: openAlerts.length,
      alertTypes: [...new Set(row.alerts.map((alert) => alert.type))].sort(),
      alertStatuses: [...new Set(row.alerts.map((alert) => alert.status))].sort(),
      nearestRiskLevel,
      hasRisk: forecastRiskCells.length > 0,
      hasDemand: hasObservedDemand,
      hasInbound: hasObservedInbound,
      undatedAlertCount: openAlerts.filter((alert) => alert.affectedDate === null).length,
      alertIds: row.alerts.map((alert) => alert.id).sort(),
      cells,
    })
  }

  publicRows.sort((left, right) => left.rowKey.localeCompare(right.rowKey))
  alerts.sort((left, right) => left.rowKey.localeCompare(right.rowKey) || (left.affectedDate ?? '').localeCompare(right.affectedDate ?? '') || left.id.localeCompare(right.id))
  sources.sort(compareSources)
  const responseFreshness = isPersonalPlanView
    ? { status: 'current' as const, message: null }
    : { status: freshness.status, message: freshness.message }
  return {
    businessDate,
    readAt,
    planModel: query.planModel,
    isPersonalView: isPersonalPlanView,
    readOnly: isPersonalPlanView,
    calculationFreshness: responseFreshness,
    calculationRunId: isPersonalPlanView ? null : freshness.calculationRunId,
    calculatedAt: isPersonalPlanView ? null : timestamp(freshness.asOf),
    periods,
    rows: publicRows,
    alerts,
    sources,
  }
}
