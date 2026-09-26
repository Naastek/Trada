import { feishuShipmentSnapshotsSql } from '../feishuSheets/feishuSourceSql.js'
import { addDays, dateOnly, endOfIsoWeek, getIsoWeek, isDateOnly, startOfIsoWeek, stokaBusinessDate as today } from '../../shared/dates.js'
import { badRequest, HttpError, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import {
  DEFAULT_PLAN_MODEL,
  PLAN_MODELS,
  listPlanWeeklyDemandRows,
  parsePlanModel,
  planModelLabel,
  type PlanModel,
} from '../customerPlan/customerPlanService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { PLAN_CALCULATION_SEMANTICS, assertCurrentCalculation, calculationRunFreshness, currentSourceFingerprint } from '../calculation/calculationFreshness.js'
import { calculateReadOnlyProjection, inventoryBaselineIssueReason } from '../calculation/readOnlyCalculation.js'
import { personalPlanViewIdentity } from '../customerPlan/personalPlanView.js'
import { shipmentSnapshotProductDate } from '../shipment/shipmentSnapshotDates.js'

export type CoverageLens = 'customer_product' | 'warehouse_product' | 'customer_warehouse'
export type CoverageStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none' | 'unknown'

type Period = { key: string; label: string; start: string; end: string }

type AllocationLookupRow = {
  id: string
  plan_model: PlanModel
  demand_id: string
  customer_id: string
  product_id: string
  source_type: string
  source_id: string
  source_warehouse_id: string
  required_date: unknown
  available_date: unknown
  allocated_qty_ton: string
  status: string
  customer_name: string
  product_name: string
  warehouse_name: string
}

type ShortageLookupRow = {
  id: string
  plan_model: PlanModel
  demand_id: string
  customer_id: string
  warehouse_id: string
  product_id: string
  demand_date: unknown
  required_qty_ton: string
  allocated_qty_ton: string
  shortage_qty_ton: string
  affected_warehouse_id: string | null
  reason: string
  risk_level: string
  suggested_action: string
  owner: string | null
  status: string
  customer_name: string
  product_name: string
  warehouse_name: string | null
}

type AlertLookupRow = {
  id: string
  plan_model: PlanModel
  alert_type: string
  risk_level: string
  customer_id: string | null
  warehouse_id: string | null
  product_id: string | null
  affected_qty_ton: string | null
  affected_date: unknown
  reason: string
  suggested_action: string
  status: string
  created_at: unknown
  customer_name?: string | null
  product_name?: string | null
  warehouse_name?: string | null
}

type ReplenishmentRequirementRow = {
  id: string
  calculation_run_id: string | null
  plan_model: PlanModel
  demand_id: string | null
  customer_id: string
  warehouse_id: string
  product_id: string
  period_start: unknown
  period_end: unknown
  required_qty_ton: string
  reserved_qty_ton: string
  shortage_qty_ton: string
  source: string
  status: string
  customer_name: string
  warehouse_name: string
  product_name: string
}

type CoverageCellRow = {
  plan_model: PlanModel
  period_key: string
  period_label: string
  period_start: unknown
  period_end: unknown
  lens: CoverageLens
  row_key: string
  row_label_primary: string
  row_label_secondary: string
  customer_id: string | null
  warehouse_id: string | null
  product_id: string | null
  required_qty_ton: string
  allocated_qty_ton: string
  shortage_qty_ton: string
  coverage_percent: string
  open_alert_count: number
  total_alert_count: number
  status: CoverageStatus
  forecast_known?: boolean
}

type LoadCoverageDataOptions = {
  requirementCalculationRunId?: string | null
  customerIds?: string[]
  asOf?: string
  planModel?: unknown
}

function inClause(params: unknown[], expression: string, values: string[]) {
  if (!values.length) return
  const placeholders = values.map((_, index) => `$${params.length + index + 1}`).join(', ')
  params.push(...values)
  return `${expression} in (${placeholders})`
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

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) {
    return work(pool)
  }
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

function addMonths(date: string, months: number) {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + months)
  return value.toISOString().slice(0, 10)
}

function endOfMonth(date: string) {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + 1)
  value.setUTCDate(0)
  return value.toISOString().slice(0, 10)
}

export function coveragePeriods(asOf = today()): Period[] {
  const thisWeekStart = startOfIsoWeek(asOf)
  const nextWeekStart = addDays(thisWeekStart, 7)
  const thisMonthStart = asOf
  const nextMonthStart = addMonths(asOf, 1)
  return [
    { key: 'this_week', label: `本周 (W${getIsoWeek(thisWeekStart).isoWeek})`, start: thisWeekStart, end: endOfIsoWeek(asOf) },
    { key: 'next_week', label: `下周 (W${getIsoWeek(nextWeekStart).isoWeek})`, start: nextWeekStart, end: addDays(nextWeekStart, 6) },
    { key: 'this_month', label: `${thisMonthStart.slice(0, 7)}`, start: thisMonthStart, end: endOfMonth(asOf) },
    { key: 'next_month', label: `${nextMonthStart.slice(0, 7)}`, start: nextMonthStart, end: endOfMonth(nextMonthStart) },
  ]
}

function within(date: unknown, period: Pick<Period, 'start' | 'end'>) {
  const value = dateOnly(date)
  return value >= period.start && value <= period.end
}

function overlaps(start: unknown, end: unknown, period: Pick<Period, 'start' | 'end'>) {
  return dateOnly(start) <= period.end && dateOnly(end) >= period.start
}

export function coverageStatus(coveragePercent: number, requiredQtyTon = 1): CoverageStatus {
  if (requiredQtyTon <= 0) return 'none'
  if (coveragePercent >= 100) return 'covered'
  if (coveragePercent >= 80) return 'warning'
  if (coveragePercent >= 50) return 'risk'
  if (coveragePercent > 0) return 'critical'
  return 'missing'
}

function percent(allocated: number, required: number) {
  if (required <= 0) return 100
  return Math.min((allocated / required) * 100, 999)
}

function formatNumber(value: number) {
  return toFixedTon(Math.max(value, 0))
}

function splitLabel(label: string) {
  const [primary, ...rest] = label.split(' / ')
  return { primary: primary || label, secondary: rest.join(' / ') }
}

function lensKey(lens: CoverageLens, row: { customer_id?: string | null; product_id?: string | null; warehouse_id?: string | null; source_warehouse_id?: string | null; affected_warehouse_id?: string | null }) {
  if (lens === 'warehouse_product') return `${row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? ''}::${row.product_id ?? ''}`
  if (lens === 'customer_warehouse') return `${row.customer_id ?? ''}::${row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? ''}`
  return `${row.customer_id ?? ''}::${row.product_id ?? ''}`
}

function groupMeta(
  lens: CoverageLens,
  row: {
    customer_id?: string | null
    product_id?: string | null
    warehouse_id?: string | null
    source_warehouse_id?: string | null
    affected_warehouse_id?: string | null
    customer_name?: string | null
    product_name?: string | null
    warehouse_name?: string | null
  },
) {
  if (lens === 'warehouse_product') {
    return {
      warehouseId: row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? '',
      productId: row.product_id ?? '',
      label: `${row.warehouse_name ?? row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? '未配置仓'} / ${row.product_name ?? row.product_id ?? '未配置 SKU'}`,
    }
  }
  if (lens === 'customer_warehouse') {
    return {
      customerId: row.customer_id ?? '',
      warehouseId: row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? '',
      label: `${row.customer_name ?? row.customer_id ?? '未配置客户'} / ${row.warehouse_name ?? row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? '未配置仓'}`,
    }
  }
  return {
    customerId: row.customer_id ?? '',
    productId: row.product_id ?? '',
    label: `${row.customer_name ?? row.customer_id ?? '未配置客户'} / ${row.product_name ?? row.product_id ?? '未配置 SKU'}`,
  }
}

async function loadCoverageData(pool: Queryable, options: LoadCoverageDataOptions = {}) {
  const planModel = parsePlanModel(options.planModel)
  const scopedRequirements = Object.prototype.hasOwnProperty.call(options, 'requirementCalculationRunId')
  const requirementRunId = options.requirementCalculationRunId
  const requirementFilters = ['r.plan_model = $1']
  const requirementValues: unknown[] = [planModel]
  if (scopedRequirements) {
    if (requirementRunId) {
      requirementValues.push(requirementRunId)
      requirementFilters.push(`r.calculation_run_id = $${requirementValues.length}`)
    } else {
      requirementFilters.push('false')
    }
  }
  const requirementWhere = `where ${requirementFilters.join(' and ')}`
  const [demands, allocations, shortages, alerts, requirements, shipmentSnapshot] = await Promise.all([
    listPlanWeeklyDemandRows(pool, { today: options.asOf ?? today(), validOnly: true, planModel }),
    pool.query<AllocationLookupRow>(
      `select a.*, c.customer_name, p.product_name, w.warehouse_name
       from allocations a
       join customers c on c.id = a.customer_id
       join products p on p.id = a.product_id
       join warehouses w on w.id = a.source_warehouse_id
       where a.plan_model = $1`,
      [planModel],
    ),
    pool.query<ShortageLookupRow>(
      `select s.*, c.customer_name, p.product_name, w.warehouse_name
       from shortages s
       join customers c on c.id = s.customer_id
       join products p on p.id = s.product_id
       left join warehouses w on w.id = s.affected_warehouse_id
       where s.plan_model = $1`,
      [planModel],
    ),
    pool.query<AlertLookupRow>(
      `select a.*, c.customer_name, p.product_name, w.warehouse_name
       from alerts a
       left join customers c on c.id = a.customer_id
       left join products p on p.id = a.product_id
       left join warehouses w on w.id = a.warehouse_id
       where a.plan_model = $1`,
      [planModel],
    ),
    pool.query<ReplenishmentRequirementRow>(
      `select r.*, c.customer_name, w.warehouse_name, p.product_name
       from warehouse_replenishment_requirements r
       join customers c on c.id = r.customer_id
       join warehouses w on w.id = r.warehouse_id
       join products p on p.id = r.product_id
       ${requirementWhere}`,
      requirementValues,
    ),
    pool.query<{ id: string; snapshot_date: unknown; sheet_sources: unknown }>(
      `select id, snapshot_date, sheet_sources
       from ${feishuShipmentSnapshotsSql()} shipment_schedule_snapshots
       where is_current = true
       limit 1`,
    ),
  ])
  const currentShipmentSnapshot = shipmentSnapshot.rows[0] ?? null
  const transitSnapshotAvailable = Boolean(currentShipmentSnapshot)
  const transitKnownForProduct = (productId: string | null | undefined) => Boolean(
    currentShipmentSnapshot && productId && shipmentSnapshotProductDate(currentShipmentSnapshot, productId),
  )
  if (!options.customerIds?.length) {
    return {
      demands,
      allocations: allocations.rows,
      shortages: shortages.rows,
      alerts: alerts.rows,
      requirements: requirements.rows,
      transitSnapshotAvailable,
      transitKnownForProduct,
    }
  }
  const allowedCustomers = new Set(options.customerIds)
  const allowedProducts = new Set(await acceptedProductIdsForCustomers(pool, options.customerIds))
  return {
    demands: demands.filter((row) => allowedCustomers.has(row.customer_id)),
    allocations: allocations.rows.filter((row) => allowedCustomers.has(row.customer_id)),
    shortages: shortages.rows.filter((row) => allowedCustomers.has(row.customer_id)),
    alerts: alerts.rows.filter((row) => (
      row.customer_id !== null
        ? allowedCustomers.has(row.customer_id)
        : Boolean(row.product_id && allowedProducts.has(row.product_id))
    )),
    requirements: requirements.rows.filter((row) => allowedCustomers.has(row.customer_id)),
    transitSnapshotAvailable,
    transitKnownForProduct,
  }
}

async function loadNameMaps(pool: Queryable, input: {
  customerIds: string[]
  warehouseIds: string[]
  productIds: string[]
}) {
  const load = async (
    table: 'customers' | 'warehouses' | 'products',
    nameColumn: 'customer_name' | 'warehouse_name' | 'product_name',
    ids: string[],
  ) => {
    const uniqueIds = [...new Set(ids.filter(Boolean))]
    if (!uniqueIds.length) return new Map<string, string>()
    const params: unknown[] = []
    const clause = inClause(params, 'id', uniqueIds)
    const result = await pool.query<{ id: string; name: string }>(
      `select id, ${nameColumn} as name from ${table} where ${clause ?? 'false'}`,
      params,
    )
    return new Map(result.rows.map((row) => [row.id, row.name]))
  }
  const [customers, warehouses, products] = await Promise.all([
    load('customers', 'customer_name', input.customerIds),
    load('warehouses', 'warehouse_name', input.warehouseIds),
    load('products', 'product_name', input.productIds),
  ])
  return { customers, warehouses, products }
}

function personalRowId(kind: string, index: number) {
  return `PERSONAL-${kind}-${index + 1}`
}

function requirementIdentity(row: {
  customer_id: string
  warehouse_id: string
  product_id: string
  period_start: unknown
}) {
  return `${row.customer_id}::${row.warehouse_id}::${row.product_id}::${dateOnly(row.period_start)}`
}

async function loadPersonalCoverageData(pool: Queryable, options: LoadCoverageDataOptions = {}) {
  const planModel = parsePlanModel(options.planModel)
  const asOf = options.asOf ?? today()
  const base = await loadCoverageData(pool, options)
  const projection = await calculateReadOnlyProjection(pool, { today: asOf, planModel })
  const customerIds = [
    ...projection.result.allocations.map((row) => row.customerId),
    ...projection.result.shortages.map((row) => row.customerId),
    ...projection.result.alerts.flatMap((row) => row.customerId ? [row.customerId] : []),
    ...projection.result.replenishmentRequirements.map((row) => row.customerId),
    ...projection.inputs.invalidCustomerPlanSplits.map((row) => row.customer_id),
    ...projection.inputs.invalidCustomerOrders.map((row) => row.customer_id),
  ]
  const warehouseIds = [
    ...projection.result.allocations.map((row) => row.sourceWarehouseId),
    ...projection.result.shortages.map((row) => row.warehouseId),
    ...projection.result.alerts.flatMap((row) => row.warehouseId ? [row.warehouseId] : []),
    ...projection.result.replenishmentRequirements.map((row) => row.warehouseId),
    ...projection.inputs.inventoryBaselineIssues.map((row) => row.warehouseId),
    ...projection.inputs.unknownTransitBuckets.map((row) => row.warehouseId),
    ...projection.inputs.invalidCustomerPlanSplits.map((row) => row.warehouse_id),
    ...projection.inputs.invalidCustomerOrders.map((row) => row.warehouse_id),
  ]
  const productIds = [
    ...projection.result.allocations.map((row) => row.productId),
    ...projection.result.shortages.map((row) => row.productId),
    ...projection.result.alerts.flatMap((row) => row.productId ? [row.productId] : []),
    ...projection.result.replenishmentRequirements.map((row) => row.productId),
    ...projection.inputs.inventoryBaselineIssues.map((row) => row.productId),
    ...projection.inputs.unknownTransitBuckets.map((row) => row.productId),
    ...projection.inputs.invalidCustomerPlanSplits.map((row) => row.product_id),
    ...projection.inputs.invalidCustomerOrders.map((row) => row.product_id),
  ]
  const names = await loadNameMaps(pool, { customerIds, warehouseIds, productIds })
  const customerName = (id: string | null) => id ? names.customers.get(id) ?? id : null
  const warehouseName = (id: string | null) => id ? names.warehouses.get(id) ?? id : null
  const productName = (id: string | null) => id ? names.products.get(id) ?? id : null

  const allocations: AllocationLookupRow[] = projection.result.allocations.map((row, index) => ({
    id: personalRowId('ALLOC', index),
    plan_model: planModel,
    demand_id: row.demandId,
    customer_id: row.customerId,
    product_id: row.productId,
    source_type: row.sourceType,
    source_id: row.sourceId,
    source_warehouse_id: row.sourceWarehouseId,
    required_date: row.requiredDate,
    available_date: row.availableDate,
    allocated_qty_ton: toFixedTon(row.allocatedQtyTon),
    status: 'suggested',
    customer_name: customerName(row.customerId)!,
    product_name: productName(row.productId)!,
    warehouse_name: warehouseName(row.sourceWarehouseId)!,
  }))
  const shortages: ShortageLookupRow[] = projection.result.shortages.map((row, index) => ({
    id: personalRowId('SHORT', index),
    plan_model: planModel,
    demand_id: row.demandId,
    customer_id: row.customerId,
    warehouse_id: row.warehouseId,
    product_id: row.productId,
    demand_date: row.demandDate,
    required_qty_ton: toFixedTon(row.requiredQtyTon),
    allocated_qty_ton: toFixedTon(row.allocatedQtyTon),
    shortage_qty_ton: toFixedTon(row.shortageQtyTon),
    affected_warehouse_id: row.affectedWarehouseId,
    reason: row.reason,
    risk_level: row.riskLevel,
    suggested_action: row.suggestedAction,
    owner: null,
    status: 'open',
    customer_name: customerName(row.customerId)!,
    product_name: productName(row.productId)!,
    warehouse_name: warehouseName(row.affectedWarehouseId ?? row.warehouseId),
  }))
  const alertRows: AlertLookupRow[] = []
  const addAlert = (row: Omit<AlertLookupRow, 'id' | 'plan_model' | 'status' | 'created_at'>) => {
    alertRows.push({
      ...row,
      id: personalRowId('ALERT', alertRows.length),
      plan_model: planModel,
      status: 'open',
      created_at: asOf,
    })
  }
  projection.result.alerts.forEach((row) => addAlert({
    alert_type: row.alertType,
    risk_level: row.riskLevel,
    customer_id: row.customerId,
    warehouse_id: row.warehouseId,
    product_id: row.productId,
    affected_qty_ton: row.affectedQtyTon == null ? null : toFixedTon(row.affectedQtyTon),
    affected_date: row.affectedDate,
    reason: row.reason,
    suggested_action: row.suggestedAction,
    customer_name: customerName(row.customerId),
    warehouse_name: warehouseName(row.warehouseId),
    product_name: productName(row.productId),
  }))
  projection.inputs.inventoryBaselineIssues.forEach((row) => addAlert({
    alert_type: 'master_data_missing', risk_level: 'P1',
    customer_id: null, warehouse_id: row.warehouseId, product_id: row.productId,
    affected_qty_ton: null, affected_date: row.balanceDate,
    reason: inventoryBaselineIssueReason(row.status), suggested_action: '确认库存有效日期并重新计算',
    customer_name: null, warehouse_name: warehouseName(row.warehouseId), product_name: productName(row.productId),
  }))
  projection.inputs.unknownTransitBuckets.forEach((row) => addAlert({
    alert_type: 'master_data_missing', risk_level: 'P1',
    customer_id: null, warehouse_id: row.warehouseId, product_id: row.productId,
    affected_qty_ton: null, affected_date: null,
    reason: projection.inputs.hasCurrentShipmentSnapshot
      ? '当前在途快照未包含该 SKU，无法完整计算库存预测'
      : '缺少当前在途快照，无法完整计算库存预测',
    suggested_action: '确认库存与在途完整快照后重新计算',
    customer_name: null, warehouse_name: warehouseName(row.warehouseId), product_name: productName(row.productId),
  }))
  projection.inputs.invalidCustomerPlanSplits.forEach((row) => addAlert({
    alert_type: 'master_data_invalid', risk_level: 'P1',
    customer_id: row.customer_id, warehouse_id: row.warehouse_id, product_id: row.product_id,
    affected_qty_ton: row.split_qty_ton, affected_date: row.plan_start_date,
    reason: row.invalid_reason, suggested_action: '修正计划仓库或客户供应产品后系统会自动刷新计算',
    customer_name: customerName(row.customer_id), warehouse_name: warehouseName(row.warehouse_id), product_name: productName(row.product_id),
  }))
  projection.inputs.invalidCustomerOrders.forEach((row) => addAlert({
    alert_type: 'master_data_invalid', risk_level: 'P1',
    customer_id: row.customer_id, warehouse_id: row.warehouse_id, product_id: row.product_id,
    affected_qty_ton: row.qty_ton, affected_date: row.outbound_date,
    reason: row.invalid_reason, suggested_action: '修正客户订单仓库或客户供应产品后系统会自动刷新计算',
    customer_name: customerName(row.customer_id), warehouse_name: warehouseName(row.warehouse_id), product_name: productName(row.product_id),
  }))

  const currentRequirements = new Map(base.requirements.map((row) => [requirementIdentity(row), row]))
  const requirements: ReplenishmentRequirementRow[] = projection.result.replenishmentRequirements.map((row, index) => {
    const candidate = {
      customer_id: row.customerId,
      warehouse_id: row.warehouseId,
      product_id: row.productId,
      period_start: row.periodStart,
    }
    const current = currentRequirements.get(requirementIdentity(candidate))
    const preserveManual = current?.source === 'manual' || current?.status === 'locked'
    const requiredQtyTon = preserveManual ? toNumber(current.required_qty_ton) : row.requiredQtyTon
    return {
      id: personalRowId('REQ', index),
      calculation_run_id: null,
      plan_model: planModel,
      demand_id: row.demandId,
      customer_id: row.customerId,
      warehouse_id: row.warehouseId,
      product_id: row.productId,
      period_start: row.periodStart,
      period_end: row.periodEnd,
      required_qty_ton: toFixedTon(requiredQtyTon),
      reserved_qty_ton: toFixedTon(row.reservedQtyTon),
      shortage_qty_ton: toFixedTon(preserveManual ? Math.max(requiredQtyTon - row.reservedQtyTon, 0) : row.shortageQtyTon),
      source: preserveManual ? current.source : 'auto',
      status: preserveManual ? current.status : 'open',
      customer_name: customerName(row.customerId)!,
      warehouse_name: warehouseName(row.warehouseId)!,
      product_name: productName(row.productId)!,
    }
  })

  if (!options.customerIds?.length) {
    return { ...base, allocations, shortages, alerts: alertRows, requirements }
  }
  const allowedCustomers = new Set(options.customerIds)
  const allowedProducts = new Set(await acceptedProductIdsForCustomers(pool, options.customerIds))
  return {
    ...base,
    allocations: allocations.filter((row) => allowedCustomers.has(row.customer_id)),
    shortages: shortages.filter((row) => allowedCustomers.has(row.customer_id)),
    alerts: alertRows.filter((row) => row.customer_id !== null
      ? allowedCustomers.has(row.customer_id)
      : Boolean(row.product_id && allowedProducts.has(row.product_id))),
    requirements: requirements.filter((row) => allowedCustomers.has(row.customer_id)),
  }
}

async function loadEffectiveCoverageData(pool: Queryable, options: LoadCoverageDataOptions = {}) {
  return personalPlanViewIdentity()
    ? loadPersonalCoverageData(pool, options)
    : loadCoverageData(pool, options)
}

function buildCellsForPeriod(data: Awaited<ReturnType<typeof loadCoverageData>>, period: Period, lens: CoverageLens) {
  const groups = new Map<string, {
    key: string
    label: string
    meta: ReturnType<typeof groupMeta>
    required: number
    allocated: number
    shortage: number
    forecastKnown: boolean
  }>()
  const ensure = (key: string, meta: ReturnType<typeof groupMeta>) => {
    const current = groups.get(key) ?? {
      key,
      label: meta.label,
      meta,
      required: 0,
      allocated: 0,
      shortage: 0,
      forecastKnown: data.transitSnapshotAvailable && ('productId' in meta ? data.transitKnownForProduct(meta.productId) : true),
    }
    groups.set(key, current)
    return current
  }
  const seedGroup = (row: Record<string, unknown>) => {
    const key = lensKey(lens, row)
    if (!key.replace(/:/g, '')) return
    ensure(key, groupMeta(lens, row))
  }

  const unavailableBuckets = new Set(data.alerts
    .filter((row) => (
      (row.alert_type === 'master_data_missing' || row.alert_type === 'master_data_invalid')
      && row.warehouse_id
      && row.product_id
    ))
    .map((row) => `${row.warehouse_id}::${row.product_id}`))
  const demandForecastKnown = (row: { warehouse_id: string; product_id: string }) => (
    data.transitSnapshotAvailable && data.transitKnownForProduct(row.product_id) && !unavailableBuckets.has(`${row.warehouse_id}::${row.product_id}`)
  )

  if (lens === 'warehouse_product') {
    for (const row of data.requirements) seedGroup(row as unknown as Record<string, unknown>)
    for (const row of data.demands) seedGroup(row as unknown as Record<string, unknown>)
  } else {
    for (const row of data.demands) seedGroup(row as unknown as Record<string, unknown>)
    for (const row of data.allocations) seedGroup(row as unknown as Record<string, unknown>)
    for (const row of data.shortages) seedGroup(row as unknown as Record<string, unknown>)
  }

  if (lens === 'warehouse_product') {
    for (const row of data.demands) {
      if (!within(row.demand_date, period) || demandForecastKnown(row)) continue
      const group = ensure(lensKey(lens, row), groupMeta(lens, row))
      group.forecastKnown = false
      group.required += toNumber(row.quantity_ton)
    }
    for (const row of data.requirements) {
      if (!overlaps(row.period_start, row.period_end, period)) continue
      const group = ensure(lensKey(lens, row), groupMeta(lens, row))
      if (group.forecastKnown) {
        group.required += toNumber(row.required_qty_ton)
        group.allocated += toNumber(row.reserved_qty_ton)
        group.shortage += toNumber(row.shortage_qty_ton)
      }
    }
  } else {
    for (const row of data.demands) {
      if (!within(row.demand_date, period)) continue
      const group = ensure(lensKey(lens, row), groupMeta(lens, row))
      group.required += toNumber(row.quantity_ton)
      if (!demandForecastKnown(row)) group.forecastKnown = false
    }
    for (const row of data.allocations) {
      if (!within(row.required_date, period)) continue
      ensure(lensKey(lens, row), groupMeta(lens, row)).allocated += toNumber(row.allocated_qty_ton)
    }
    for (const row of data.shortages) {
      if (!within(row.demand_date, period)) continue
      ensure(lensKey(lens, row), groupMeta(lens, row)).shortage += toNumber(row.shortage_qty_ton)
    }
  }

  const alertCounts = new Map<string, { open: number; total: number }>()
  for (const alert of data.alerts) {
    if (alert.alert_type === 'overstock') continue
    const affectedDate = dateOnly(alert.affected_date)
    if (affectedDate && (affectedDate < period.start || affectedDate > period.end)) continue
    const key = lensKey(lens, alert)
    if (!key.replace(/:/g, '')) continue
    // Order-only demand is represented by the current calculation's shortage
    // alert.  It is a coverage input; unrelated alerts never affect quantities.
    if (alert.alert_type === 'order_coverage_shortage') {
      const group = ensure(key, groupMeta(lens, alert))
      const affectedQtyTon = toNumber(alert.affected_qty_ton)
      group.required += affectedQtyTon
      group.shortage += affectedQtyTon
    }
    const current = alertCounts.get(key) ?? { open: 0, total: 0 }
    current.total += 1
    if (alert.status === 'open') current.open += 1
    alertCounts.set(key, current)
  }

  return [...groups.values()].map((group) => {
    const forecastKnown = group.forecastKnown
    const coveragePercent = forecastKnown ? percent(group.allocated, group.required) : 0
    const shortage = forecastKnown ? group.shortage || Math.max(group.required - group.allocated, 0) : 0
    const alertCount = alertCounts.get(group.key) ?? { open: 0, total: 0 }
    const label = splitLabel(group.label)
    return {
      period,
      lens,
      rowKey: group.key,
      rowLabelPrimary: label.primary,
      rowLabelSecondary: label.secondary,
      customerId: 'customerId' in group.meta ? group.meta.customerId : null,
      warehouseId: 'warehouseId' in group.meta ? group.meta.warehouseId : null,
      productId: 'productId' in group.meta ? group.meta.productId : null,
      requiredQtyTon: formatNumber(group.required),
      allocatedQtyTon: formatNumber(group.allocated),
      shortageQtyTon: formatNumber(shortage),
      coveragePercent: coveragePercent.toFixed(1),
      openAlertCount: alertCount.open,
      totalAlertCount: alertCount.total,
      status: forecastKnown ? coverageStatus(coveragePercent, group.required) : 'unknown' as const,
      forecastKnown,
    }
  })
}

function builtCellToRow(cell: ReturnType<typeof buildCellsForPeriod>[number], planModel: PlanModel): CoverageCellRow {
  return {
    plan_model: planModel,
    period_key: cell.period.key,
    period_label: cell.period.key === 'custom' ? `${cell.period.start} 至 ${cell.period.end}` : cell.period.label,
    period_start: cell.period.start,
    period_end: cell.period.end,
    lens: cell.lens,
    row_key: cell.rowKey,
    row_label_primary: cell.rowLabelPrimary,
    row_label_secondary: cell.rowLabelSecondary,
    customer_id: cell.customerId || null,
    warehouse_id: cell.warehouseId || null,
    product_id: cell.productId || null,
    required_qty_ton: cell.requiredQtyTon,
    allocated_qty_ton: cell.allocatedQtyTon,
    shortage_qty_ton: cell.shortageQtyTon,
    coverage_percent: cell.coveragePercent,
    open_alert_count: cell.openAlertCount,
    total_alert_count: cell.totalAlertCount,
    status: cell.status,
    forecast_known: cell.forecastKnown,
  }
}

function buildRowsForPeriods(data: Awaited<ReturnType<typeof loadCoverageData>>, periods: Period[], lens: CoverageLens, planModel: PlanModel) {
  return periods.flatMap((period) => buildCellsForPeriod(data, period, lens).map((cell) => builtCellToRow(cell, planModel)))
}

async function latestCalculationRunId(pool: Queryable) {
  const result = await pool.query<{ id: string }>('select id from calculation_runs order by created_at desc limit 1')
  return result.rows[0]?.id ?? null
}

export async function refreshCoveragePeriodCells(pool: Queryable, calculationRunId: string, asOf = today()) {
  const periods = coveragePeriods(asOf)
  await pool.query('delete from coverage_period_cells where calculation_run_id = $1', [calculationRunId])
  const cellsByModel = new Map<PlanModel, Array<ReturnType<typeof buildCellsForPeriod>[number]>>()
  let transitSnapshotAvailable = false
  for (const planModel of PLAN_MODELS) {
    const data = await loadCoverageData(pool, { requirementCalculationRunId: calculationRunId, asOf, planModel })
    transitSnapshotAvailable = data.transitSnapshotAvailable
    const cells = periods.flatMap((period) => (
      (['customer_product', 'warehouse_product', 'customer_warehouse'] as CoverageLens[])
        .flatMap((lens) => buildCellsForPeriod(data, period, lens))
    ))
    cellsByModel.set(planModel, cells)
    for (const cell of cells) {
      await pool.query(
        `insert into coverage_period_cells
          (id, calculation_run_id, plan_model, period_key, period_label, period_start, period_end, lens, row_key,
           row_label_primary, row_label_secondary, customer_id, warehouse_id, product_id,
           required_qty_ton, allocated_qty_ton, shortage_qty_ton, coverage_percent,
           open_alert_count, total_alert_count, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
        [
          createId('COV'),
          calculationRunId,
          planModel,
          cell.period.key,
          cell.period.label,
          cell.period.start,
          cell.period.end,
          cell.lens,
          cell.rowKey,
          cell.rowLabelPrimary,
          cell.rowLabelSecondary,
          cell.customerId || null,
          cell.warehouseId || null,
          cell.productId || null,
          cell.requiredQtyTon,
          cell.allocatedQtyTon,
          cell.shortageQtyTon,
          cell.coveragePercent,
          cell.openAlertCount,
          cell.totalAlertCount,
          cell.status,
        ],
      )
    }
  }
  const summary = summarizeCells(cellsByModel.get(DEFAULT_PLAN_MODEL) ?? [], transitSnapshotAvailable)
  await pool.query('update calculation_runs set summary_json = $2 where id = $1', [calculationRunId, JSON.stringify({
    ...summary,
    transitSnapshotAvailable,
    planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
    sourceFingerprint: await currentSourceFingerprint(pool),
    runDate: asOf,
  })])
  return { periods, cells: cellsByModel.get(DEFAULT_PLAN_MODEL) ?? [], cellsByModel: Object.fromEntries(cellsByModel), summary }
}

function summarizeCells(
  cells: Array<ReturnType<typeof buildCellsForPeriod>[number]>,
  transitSnapshotAvailable: boolean,
) {
  const primaryCells = cells.filter((cell) => cell.lens === 'warehouse_product' && cell.period.key === 'this_week')
  const forecastKnown = transitSnapshotAvailable && primaryCells.every((cell) => cell.forecastKnown)
  const totals = primaryCells.reduce(
    (summary, cell) => ({
      requiredQtyTon: summary.requiredQtyTon + Number(cell.requiredQtyTon),
      allocatedQtyTon: summary.allocatedQtyTon + Number(cell.allocatedQtyTon),
      shortageQtyTon: summary.shortageQtyTon + Number(cell.shortageQtyTon),
      openAlerts: summary.openAlerts + cell.openAlertCount,
    }),
    { requiredQtyTon: 0, allocatedQtyTon: 0, shortageQtyTon: 0, openAlerts: 0 },
  )
  return {
    periodKey: 'this_week',
    requiredQtyTon: formatNumber(totals.requiredQtyTon),
    allocatedQtyTon: forecastKnown ? formatNumber(totals.allocatedQtyTon) : null,
    shortageQtyTon: forecastKnown ? formatNumber(totals.shortageQtyTon) : null,
    coveragePercent: forecastKnown
      ? percent(totals.allocatedQtyTon, totals.requiredQtyTon).toFixed(1)
      : null,
    openAlerts: totals.openAlerts,
    forecastKnown,
  }
}

function cellDto(row: CoverageCellRow) {
  const forecastKnown = row.forecast_known !== false
  return {
    planModel: row.plan_model,
    periodKey: row.period_key,
    periodLabel: row.period_label,
    periodStart: dateOnly(row.period_start),
    periodEnd: dateOnly(row.period_end),
    lens: row.lens,
    rowKey: row.row_key,
    labelPrimary: row.row_label_primary,
    labelSecondary: row.row_label_secondary,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    requiredQtyTon: formatNumber(toNumber(row.required_qty_ton)),
    allocatedQtyTon: forecastKnown ? formatNumber(toNumber(row.allocated_qty_ton)) : null,
    shortageQtyTon: forecastKnown ? formatNumber(toNumber(row.shortage_qty_ton)) : null,
    coveragePercent: forecastKnown ? Number(row.coverage_percent).toFixed(1) : null,
    openAlertCount: Number(row.open_alert_count ?? 0),
    totalAlertCount: Number(row.total_alert_count ?? 0),
    status: row.status,
    forecastKnown,
  }
}

function periodDto(row: Pick<CoverageCellRow, 'period_key' | 'period_label' | 'period_start' | 'period_end'>): Period {
  return {
    key: row.period_key,
    label: row.period_label,
    start: dateOnly(row.period_start),
    end: dateOnly(row.period_end),
  }
}

export async function getCoverageOverview(
  pool: Queryable,
  lens: CoverageLens,
  options: { period?: unknown; from?: unknown; to?: unknown; asOf?: unknown; customerIds?: string[]; planModel?: unknown } = {},
) {
  const isPersonalView = Boolean(personalPlanViewIdentity())
  const asOf = typeof options.asOf === 'string' && isDateOnly(options.asOf) ? options.asOf : today()
  const planModel = parsePlanModel(options.planModel)
  const latestRunId = await latestCalculationRunId(pool)
  if (!latestRunId && !isPersonalView) {
    const shipmentSnapshot = await pool.query<{ id: string }>(
      `select id
       from ${feishuShipmentSnapshotsSql()} shipment_schedule_snapshots
       where is_current = true
       limit 1`,
    )
    return {
      calculationRunId: null,
      planModel,
      planModelLabel: planModelLabel(planModel),
      transitSnapshotAvailable: Boolean(shipmentSnapshot.rows[0]),
      periods: coveragePeriods(asOf),
      rows: [],
      isPersonalView,
      readOnly: isPersonalView,
    }
  }

  const isCustom = options.period === 'custom'
  if (isCustom) {
    if (typeof options.from !== 'string' || typeof options.to !== 'string' || !options.from || !options.to || options.to < options.from) {
      badRequest('自定义周期格式不正确')
    }
  }
  const periods = isCustom
    ? [{
      key: 'custom',
      label: `${String(options.from)} 至 ${String(options.to)}`,
      start: String(options.from ?? ''),
      end: String(options.to ?? ''),
    }]
    : coveragePeriods(asOf)
  const data = await loadEffectiveCoverageData(pool, {
    requirementCalculationRunId: latestRunId,
    customerIds: options.customerIds,
    asOf,
    planModel,
  })
  const rows = buildRowsForPeriods(data, periods, lens, planModel)
  const rowsByKey = new Map<string, ReturnType<typeof cellDto> & { cells: Record<string, ReturnType<typeof cellDto>> }>()
  for (const row of rows) {
    const cell = cellDto(row)
    const current = rowsByKey.get(cell.rowKey) ?? { ...cell, cells: {} }
    current.cells[cell.periodKey] = cell
    rowsByKey.set(cell.rowKey, current)
  }
  const overviewRows = [...rowsByKey.values()]
    .map((row) => ({
      rowKey: row.rowKey,
      labelPrimary: row.labelPrimary,
      labelSecondary: row.labelSecondary,
      customerId: row.customerId,
      warehouseId: row.warehouseId,
      productId: row.productId,
      cells: row.cells,
    }))
    .sort((left, right) => {
      const leftShortage = Object.values(left.cells).reduce((sum, cell) => sum + Number(cell.shortageQtyTon), 0)
      const rightShortage = Object.values(right.cells).reduce((sum, cell) => sum + Number(cell.shortageQtyTon), 0)
      return rightShortage - leftShortage || left.labelPrimary.localeCompare(right.labelPrimary)
    })

  return {
    calculationRunId: latestRunId,
    planModel,
    planModelLabel: planModelLabel(planModel),
    transitSnapshotAvailable: data.transitSnapshotAvailable,
    periods,
    rows: overviewRows,
    isPersonalView,
    readOnly: isPersonalView,
  }
}

async function periodFromQuery(pool: Queryable, lens: CoverageLens, rowKey: string, periodKey: unknown, from?: unknown, to?: unknown, planModelInput?: unknown): Promise<Period> {
  if (periodKey === 'custom') {
    if (typeof from !== 'string' || typeof to !== 'string' || !from || !to || to < from) {
      badRequest('自定义周期格式不正确')
    }
    return { key: 'custom', label: `${from} 至 ${to}`, start: from, end: to }
  }
  if (typeof periodKey !== 'string' || !periodKey) badRequest('周期参数不支持')
  if (typeof from === 'string' && typeof to === 'string' && from && to && to >= from) {
    return { key: periodKey, label: `${from} 至 ${to}`, start: from, end: to }
  }
  const latestRunId = await latestCalculationRunId(pool)
  const planModel = parsePlanModel(planModelInput)
  if (latestRunId) {
    const stored = await pool.query<CoverageCellRow>(
      `select period_key, period_label, period_start, period_end
       from coverage_period_cells
       where calculation_run_id = $1 and plan_model = $2 and lens = $3 and row_key = $4 and period_key = $5
       limit 1`,
      [latestRunId, planModel, lens, rowKey, periodKey],
    )
    if (stored.rows[0]) return periodDto(stored.rows[0])
  }
  badRequest('周期参数不支持')
}

async function periodFromDetailQuery(pool: Queryable, lens: CoverageLens, periodKey: unknown, from?: unknown, to?: unknown, planModelInput?: unknown): Promise<Period> {
  if (periodKey === 'custom') {
    if (typeof from !== 'string' || typeof to !== 'string' || !from || !to || to < from) {
      badRequest('自定义周期格式不正确')
    }
    return { key: 'custom', label: `${from} 至 ${to}`, start: from, end: to }
  }
  if (typeof periodKey !== 'string' || !periodKey) badRequest('周期参数不支持')
  if (typeof from === 'string' && typeof to === 'string' && from && to && to >= from) {
    return { key: periodKey, label: `${from} 至 ${to}`, start: from, end: to }
  }
  const latestRunId = await latestCalculationRunId(pool)
  const planModel = parsePlanModel(planModelInput)
  if (latestRunId) {
    const stored = await pool.query<CoverageCellRow>(
      `select period_key, period_label, period_start, period_end
       from coverage_period_cells
       where calculation_run_id = $1 and plan_model = $2 and lens = $3 and period_key = $4
       limit 1`,
      [latestRunId, planModel, lens, periodKey],
    )
    if (stored.rows[0]) return periodDto(stored.rows[0])
  }
  badRequest('周期参数不支持')
}

export async function getCoveragePeriodDetail(pool: Queryable, lens: CoverageLens, query: Record<string, unknown>) {
  const isPersonalView = Boolean(personalPlanViewIdentity())
  const planModel = parsePlanModel(query.planModel)
  const period = await periodFromDetailQuery(pool, lens, query.periodKey, query.from, query.to, planModel)
  const data = await loadEffectiveCoverageData(pool, {
    requirementCalculationRunId: await latestCalculationRunId(pool),
    customerIds: Array.isArray(query.customerIds) ? query.customerIds.map(String) : undefined,
    asOf: typeof query.asOf === 'string' && isDateOnly(query.asOf) ? query.asOf : undefined,
    planModel,
  })
  const demands = data.demands.filter((row) => within(row.demand_date, period))
  const allocations = data.allocations.filter((row) => within(row.required_date, period))
  const shortages = data.shortages.filter((row) => within(row.demand_date, period))
  const replenishmentRequirements = data.requirements.filter((row) => overlaps(row.period_start, row.period_end, period))
  const alerts = data.alerts.filter((row) => {
    if (row.status !== 'open') return false
    if (row.alert_type === 'overstock') return false
    const affectedDate = dateOnly(row.affected_date)
    return !affectedDate || (affectedDate >= period.start && affectedDate <= period.end)
  })

  return {
    lens,
    planModel,
    planModelLabel: planModelLabel(planModel),
    period,
    demands,
    allocations: allocations.map((row) => ({ ...row, required_date: dateOnly(row.required_date), available_date: dateOnly(row.available_date) })),
    shortages: shortages.map((row) => ({ ...row, demand_date: dateOnly(row.demand_date) })),
    replenishmentRequirements: replenishmentRequirements.map((row) => ({ ...row, period_start: dateOnly(row.period_start), period_end: dateOnly(row.period_end) })),
    alerts: alerts.map((row) => ({ ...row, affected_date: dateOnly(row.affected_date), created_at: dateOnly(row.created_at) })),
    isPersonalView,
    readOnly: isPersonalView,
  }
}

export async function getCoverageDrill(pool: Queryable, lens: CoverageLens, query: Record<string, unknown>) {
  const isPersonalView = Boolean(personalPlanViewIdentity())
  const rowKey = typeof query.rowKey === 'string' ? query.rowKey : ''
  if (!rowKey) badRequest('rowKey 参数缺失')
  const planModel = parsePlanModel(query.planModel)
  const period = await periodFromQuery(pool, lens, rowKey, query.periodKey, query.from, query.to, planModel)
  const [first, second] = rowKey.split('::')
  const expectedKey = rowKey
  const data = await loadEffectiveCoverageData(pool, {
    requirementCalculationRunId: await latestCalculationRunId(pool),
    customerIds: Array.isArray(query.customerIds) ? query.customerIds.map(String) : undefined,
    asOf: typeof query.asOf === 'string' && isDateOnly(query.asOf) ? query.asOf : undefined,
    planModel,
  })
  const matches = (row: Record<string, unknown>) => lensKey(lens, row) === expectedKey
  const demands = data.demands.filter((row) => lens !== 'warehouse_product' && matches(row) && within(row.demand_date, period))
  const allocations = data.allocations.filter((row) => matches(row as unknown as Record<string, unknown>) && within(row.required_date, period))
  const shortages = data.shortages.filter((row) => {
    const source = lens === 'warehouse_product' ? { ...row, warehouse_id: row.affected_warehouse_id } : row
    return matches(source as unknown as Record<string, unknown>) && within(row.demand_date, period)
  })
  const replenishmentRequirements = data.requirements.filter((row) => matches(row as unknown as Record<string, unknown>) && overlaps(row.period_start, row.period_end, period))
  const alerts = data.alerts.filter((row) => {
    if (row.status !== 'open') return false
    if (row.alert_type === 'overstock') return false
    const affectedDate = dateOnly(row.affected_date)
    if (affectedDate && (affectedDate < period.start || affectedDate > period.end)) return false
    if (lens === 'warehouse_product') {
      return row.alert_type === 'order_coverage_shortage' && row.warehouse_id === first && row.product_id === second
    }
    if (lens === 'customer_warehouse') return row.customer_id === first && row.warehouse_id === second
    return row.customer_id === first && row.product_id === second
  })
  const contextSource = demands[0] ?? allocations[0] ?? shortages[0] ?? replenishmentRequirements[0] ?? alerts[0]
  if (!contextSource) notFound('覆盖明细不存在')
  return {
    lens,
    planModel,
    planModelLabel: planModelLabel(planModel),
    period,
    context: {
      customerId: lens === 'warehouse_product' ? null : first,
      warehouseId: lens === 'warehouse_product' ? first : lens === 'customer_warehouse' ? second : null,
      productId: lens === 'customer_warehouse' ? null : second,
      customerName: 'customer_name' in contextSource ? contextSource.customer_name ?? null : null,
      warehouseName: 'warehouse_name' in contextSource ? contextSource.warehouse_name ?? null : null,
      productName: 'product_name' in contextSource ? contextSource.product_name ?? null : null,
    },
    demands,
    allocations: allocations.map((row) => ({ ...row, required_date: dateOnly(row.required_date), available_date: dateOnly(row.available_date) })),
    shortages: shortages.map((row) => ({ ...row, demand_date: dateOnly(row.demand_date) })),
    replenishmentRequirements: replenishmentRequirements.map((row) => ({ ...row, period_start: dateOnly(row.period_start), period_end: dateOnly(row.period_end) })),
    alerts: alerts.map((row) => ({ ...row, affected_date: dateOnly(row.affected_date), created_at: dateOnly(row.created_at) })),
    isPersonalView,
    readOnly: isPersonalView,
  }
}

function appendWorklistFilters(
  filters: string[],
  values: unknown[],
  query: Record<string, unknown>,
  columns: { customer: string; warehouse: string; product: string; date: string },
) {
  const addFilter = (column: string, value: unknown) => {
    if (typeof value !== 'string' || !value) return
    values.push(value)
    filters.push(`${column} = $${values.length}`)
  }
  addFilter(columns.customer, query.customerId)
  if (Array.isArray(query.customerIds) && query.customerIds.length > 0) {
    const customerIds = query.customerIds.map((value) => String(value)).filter(Boolean)
    if (customerIds.length > 0) {
      const placeholders = customerIds.map((_, index) => `$${values.length + index + 1}`).join(', ')
      values.push(...customerIds)
      filters.push(`${columns.customer} in (${placeholders})`)
    }
  }
  addFilter(columns.warehouse, query.warehouseId)
  addFilter(columns.product, query.productId)
  addFilter(columns.date, query.date)
  if (typeof query.from === 'string' && query.from) {
    values.push(query.from)
    filters.push(`${columns.date} >= $${values.length}`)
  }
  if (typeof query.to === 'string' && query.to) {
    values.push(query.to)
    filters.push(`${columns.date} <= $${values.length}`)
  }
}

function sortShortageWorklistRows(left: ShortageWorklistQueryRow, right: ShortageWorklistQueryRow) {
  const leftDate = dateOnly(left.demand_date)
  const rightDate = dateOnly(right.demand_date)
  if (leftDate !== rightDate) return leftDate.localeCompare(rightDate)
  if (left.risk_level !== right.risk_level) return left.risk_level.localeCompare(right.risk_level)
  const customerDiff = left.customer_name.localeCompare(right.customer_name, 'zh-Hans-CN')
  if (customerDiff !== 0) return customerDiff
  return left.product_name.localeCompare(right.product_name, 'zh-Hans-CN')
}

async function listPlanShortageWorklistRows(pool: Queryable, query: Record<string, unknown>, planModel: PlanModel) {
  const filters: string[] = ['s.plan_model = $1']
  const values: unknown[] = [planModel]
  appendWorklistFilters(filters, values, query, {
    customer: 's.customer_id',
    warehouse: 's.warehouse_id',
    product: 's.product_id',
    date: 's.demand_date',
  })
  const result = await pool.query<ShortageWorklistQueryRow>(
    `select s.*, c.customer_name, w.warehouse_name, p.product_name
     from shortages s
     join customers c on c.id = s.customer_id
     join warehouses w on w.id = s.warehouse_id
     join products p on p.id = s.product_id
     where ${filters.join(' and ')}
     order by s.demand_date, s.risk_level, c.customer_name, p.product_name`,
    values,
  )
  return result.rows
}

async function listOrderCoverageWorklistRows(pool: Queryable, query: Record<string, unknown>, planModel: PlanModel) {
  const filters: string[] = ["a.plan_model = $1", "a.alert_type = 'order_coverage_shortage'"]
  const values: unknown[] = [planModel]
  appendWorklistFilters(filters, values, query, {
    customer: 'a.customer_id',
    warehouse: 'a.warehouse_id',
    product: 'a.product_id',
    date: 'a.affected_date',
  })
  const result = await pool.query<ShortageWorklistQueryRow>(
    `select a.id,
            a.plan_model,
            a.id as demand_id,
            a.customer_id,
            a.warehouse_id,
            a.product_id,
            a.affected_date as demand_date,
            coalesce(a.affected_qty_ton, 0) as required_qty_ton,
            0 as allocated_qty_ton,
            coalesce(a.affected_qty_ton, 0) as shortage_qty_ton,
            a.risk_level,
            a.reason,
            a.suggested_action,
            a.owner,
            a.status,
            c.customer_name,
            w.warehouse_name,
            p.product_name
     from alerts a
     join customers c on c.id = a.customer_id
     join warehouses w on w.id = a.warehouse_id
     join products p on p.id = a.product_id
     where ${filters.join(' and ')}
     order by a.affected_date, a.risk_level, c.customer_name, p.product_name`,
    values,
  )
  return result.rows
}

function matchesShortageWorklistQuery(row: ShortageWorklistQueryRow, query: Record<string, unknown>) {
  const matchesText = (actual: string, expected: unknown) => (
    typeof expected !== 'string' || !expected || actual === expected
  )
  if (!matchesText(row.customer_id, query.customerId)) return false
  if (Array.isArray(query.customerIds) && query.customerIds.length > 0) {
    const allowed = new Set(query.customerIds.map(String))
    if (!allowed.has(row.customer_id)) return false
  }
  if (!matchesText(row.warehouse_id, query.warehouseId)) return false
  if (!matchesText(row.product_id, query.productId)) return false
  const demandDate = dateOnly(row.demand_date)
  if (!matchesText(demandDate, query.date)) return false
  if (typeof query.from === 'string' && query.from && demandDate < query.from) return false
  if (typeof query.to === 'string' && query.to && demandDate > query.to) return false
  return true
}

export async function getShortageWorklist(pool: Queryable, query: Record<string, unknown>) {
  const planModel = parsePlanModel(query.planModel)
  const isPersonalView = Boolean(personalPlanViewIdentity())
  if (isPersonalView) {
    const data = await loadPersonalCoverageData(pool, {
      requirementCalculationRunId: await latestCalculationRunId(pool),
      customerIds: Array.isArray(query.customerIds) ? query.customerIds.map(String) : undefined,
      asOf: typeof query.asOf === 'string' && isDateOnly(query.asOf) ? query.asOf : undefined,
      planModel,
    })
    const shortageRows: ShortageWorklistQueryRow[] = data.shortages.map((row) => ({
      ...row,
      warehouse_id: row.warehouse_id,
      warehouse_name: row.warehouse_name ?? row.warehouse_id,
    }))
    const orderRows: ShortageWorklistQueryRow[] = data.alerts
      .filter((row) => row.alert_type === 'order_coverage_shortage' && row.customer_id && row.warehouse_id && row.product_id)
      .map((row) => ({
        id: row.id,
        plan_model: row.plan_model,
        demand_id: row.id,
        customer_id: row.customer_id!,
        warehouse_id: row.warehouse_id!,
        product_id: row.product_id!,
        demand_date: row.affected_date,
        required_qty_ton: row.affected_qty_ton ?? '0',
        allocated_qty_ton: '0',
        shortage_qty_ton: row.affected_qty_ton ?? '0',
        risk_level: row.risk_level,
        reason: row.reason,
        suggested_action: row.suggested_action,
        owner: null,
        status: 'open',
        customer_name: row.customer_name ?? row.customer_id!,
        warehouse_name: row.warehouse_name ?? row.warehouse_id!,
        product_name: row.product_name ?? row.product_id!,
      }))
    return {
      planModel,
      planModelLabel: planModelLabel(planModel),
      rows: [...shortageRows, ...orderRows]
        .filter((row) => matchesShortageWorklistQuery(row, query))
        .sort(sortShortageWorklistRows)
        .map(shortageWorklistDto),
      isPersonalView: true,
      readOnly: true,
    }
  }
  const [shortageRows, orderRows] = await Promise.all([
    listPlanShortageWorklistRows(pool, query, planModel),
    listOrderCoverageWorklistRows(pool, query, planModel),
  ])
  return {
    planModel,
    planModelLabel: planModelLabel(planModel),
    rows: [...shortageRows, ...orderRows].sort(sortShortageWorklistRows).map(shortageWorklistDto),
    isPersonalView: false,
    readOnly: false,
  }
}

type ShortageWorklistQueryRow = {
  id: string
  plan_model: PlanModel
  demand_id: string
  customer_id: string
  warehouse_id: string
  product_id: string
  demand_date: unknown
  required_qty_ton: string
  allocated_qty_ton: string
  shortage_qty_ton: string
  risk_level: string
  reason: string
  suggested_action: string
  owner: string | null
  status: string
  customer_name: string
  warehouse_name: string
  product_name: string
}

const shortageWorklistStatuses = new Set(['open', 'in_progress', 'waiting', 'resolved', 'dismissed'])

function normalizeShortageOwner(value: unknown, fallback: string | null) {
  if (value === undefined) return fallback
  if (value === null) return null
  if (typeof value !== 'string') badRequest('负责人格式不正确')
  const owner = value.trim()
  if (owner.length > 80) badRequest('负责人最多 80 个字符')
  return owner || null
}

function normalizeShortageStatus(value: unknown, fallback: string) {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !shortageWorklistStatuses.has(value)) {
    badRequest('补货状态不支持')
  }
  return value
}

function shortageWorklistDto(row: ShortageWorklistQueryRow) {
  return {
    id: row.id,
    planModel: row.plan_model,
    demandId: row.demand_id,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    customerName: row.customer_name,
    warehouseName: row.warehouse_name,
    productName: row.product_name,
    demandDate: dateOnly(row.demand_date),
    requiredQtyTon: formatNumber(toNumber(row.required_qty_ton)),
    allocatedQtyTon: formatNumber(toNumber(row.allocated_qty_ton)),
    shortageQtyTon: formatNumber(toNumber(row.shortage_qty_ton)),
    riskLevel: row.risk_level,
    reason: row.reason,
    suggestedAction: row.suggested_action,
    owner: row.owner,
    status: row.status,
    rowKey: `${row.customer_id}::${row.product_id}`,
  }
}

export async function updateShortageWorklistItem(
  pool: Queryable,
  userId: string | null | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  if (!id) badRequest('缺口 ID 缺失')
  return withTransaction(pool, async (client) => {
    const currentShortage = await client.query<{ id: string; owner: string | null; status: string }>(
      'select id, owner, status from shortages where id = $1',
      [id],
    )
    const currentAlert = currentShortage.rows[0] ? null : await client.query<{ id: string; owner: string | null; status: string }>(
      "select id, owner, status from alerts where id = $1 and alert_type = 'order_coverage_shortage'",
      [id],
    )
    const oldValue = currentShortage.rows[0] ?? currentAlert?.rows[0]
    if (!oldValue) notFound('缺口不存在')

    const nextOwner = normalizeShortageOwner(input.owner, oldValue.owner)
    const nextStatus = normalizeShortageStatus(input.status, oldValue.status)

    const isAlert = !currentShortage.rows[0]
    if (isAlert) {
      await client.query(
        `update alerts
         set owner = $2, status = $3
         where id = $1 and alert_type = 'order_coverage_shortage'`,
        [id, nextOwner, nextStatus],
      )
    } else {
      await client.query(
        `update shortages
         set owner = $2, status = $3
         where id = $1`,
        [id, nextOwner, nextStatus],
      )
    }
    await logOperation(client, {
      userId,
      actionType: 'shortage_worklist_update',
      objectType: isAlert ? 'alert' : 'shortage',
      objectId: id,
      oldValue,
      newValue: { id, owner: nextOwner, status: nextStatus },
    })

    const result = isAlert
      ? await client.query<ShortageWorklistQueryRow>(
          `select a.id,
                  a.plan_model,
                  a.id as demand_id,
                  a.customer_id,
                  a.warehouse_id,
                  a.product_id,
                  a.affected_date as demand_date,
                  coalesce(a.affected_qty_ton, 0) as required_qty_ton,
                  0 as allocated_qty_ton,
                  coalesce(a.affected_qty_ton, 0) as shortage_qty_ton,
                  a.risk_level,
                  a.reason,
                  a.suggested_action,
                  a.owner,
                  a.status,
                  c.customer_name,
                  w.warehouse_name,
                  p.product_name
           from alerts a
           join customers c on c.id = a.customer_id
           join warehouses w on w.id = a.warehouse_id
           join products p on p.id = a.product_id
           where a.id = $1 and a.alert_type = 'order_coverage_shortage'`,
          [id],
        )
      : await client.query<ShortageWorklistQueryRow>(
          `select s.*, c.customer_name, w.warehouse_name, p.product_name
           from shortages s
           join customers c on c.id = s.customer_id
           join warehouses w on w.id = s.warehouse_id
           join products p on p.id = s.product_id
           where s.id = $1`,
          [id],
        )
    const row = result.rows[0]
    if (!row) notFound('缺口不存在')
    return { row: shortageWorklistDto(row) }
  })
}

export async function getCalculationHistory(pool: Queryable) {
  const result = await pool.query<{
    id: string
    created_at: unknown
    pinned: boolean
    summary_json: unknown
  }>('select id, created_at, pinned, summary_json from calculation_runs order by created_at desc limit 50')
  const sourceFingerprint = await currentSourceFingerprint(pool)
  return { rows: result.rows.filter((row) => {
    const summary = row.summary_json as Record<string, unknown> | null
    return summary?.planCalculationSemantics === PLAN_CALCULATION_SEMANTICS && summary.sourceFingerprint === sourceFingerprint
  }).map((row) => {
    const summary = row.summary_json
    const semantics = summary && typeof summary === 'object' && 'planCalculationSemantics' in summary
      ? summary.planCalculationSemantics : null
    return {
      id: row.id, createdAt: row.created_at, pinned: row.pinned, summary,
      planCalculationSemantics: typeof semantics === 'string' ? semantics : null,
      calculationFreshness: calculationRunFreshness(row),
    }
  }) }
}

export async function getCalculationHistoryDiff(pool: Queryable, baselineId: unknown, targetId: unknown, planModelInput?: unknown) {
  const planModel = parsePlanModel(planModelInput)
  const target = typeof targetId === 'string' && targetId
    ? targetId
    : (await pool.query<{ id: string }>('select id from calculation_runs order by created_at desc limit 1')).rows[0]?.id
  const baseline = typeof baselineId === 'string' && baselineId
    ? baselineId
    : (await pool.query<{ id: string }>('select id from calculation_runs where id <> $1 order by created_at desc limit 1', [target])).rows[0]?.id
  if (!target || !baseline) badRequest('至少需要两个计算批次才能比较')
  await assertCurrentCalculation(pool, baseline)
  await assertCurrentCalculation(pool, target)
  type DiffCellRow = {
    row_key: string
    row_label_primary: string
    row_label_secondary: string
    period_key: string
    period_start: unknown
    coverage_percent: string
    shortage_qty_ton: string
    status: CoverageStatus
  }
  const [baselineRows, targetRows] = await Promise.all([
    pool.query<DiffCellRow>(
      `select row_key, row_label_primary, row_label_secondary, period_key, period_start,
              coverage_percent, shortage_qty_ton, status
       from coverage_period_cells
       where calculation_run_id = $1 and plan_model = $2 and lens = 'warehouse_product'`,
      [baseline, planModel],
    ),
    pool.query<DiffCellRow>(
      `select row_key, row_label_primary, row_label_secondary, period_key, period_start,
              coverage_percent, shortage_qty_ton, status
       from coverage_period_cells
       where calculation_run_id = $1 and plan_model = $2 and lens = 'warehouse_product'`,
      [target, planModel],
    ),
  ])
  if ([...baselineRows.rows, ...targetRows.rows].some((row) => row.status === 'unknown')) {
    throw new HttpError(409, '所选计算批次包含待确认的库存预测，暂不能比较覆盖率变化。', {
      code: 'STOKA_COVERAGE_DIFF_UNKNOWN',
    })
  }
  const pairs = new Map<string, { baseline?: DiffCellRow; target?: DiffCellRow }>()
  const keyOf = (row: DiffCellRow) => `${row.period_key}::${row.row_key}`
  for (const row of baselineRows.rows) {
    pairs.set(keyOf(row), { ...(pairs.get(keyOf(row)) ?? {}), baseline: row })
  }
  for (const row of targetRows.rows) {
    pairs.set(keyOf(row), { ...(pairs.get(keyOf(row)) ?? {}), target: row })
  }
  const rows = [...pairs.values()].sort((left, right) => {
    const leftRow = left.target ?? left.baseline
    const rightRow = right.target ?? right.baseline
    return dateOnly(leftRow?.period_start).localeCompare(dateOnly(rightRow?.period_start)) ||
      String(leftRow?.row_label_primary ?? '').localeCompare(String(rightRow?.row_label_primary ?? ''))
  })
  return {
    baseline,
    target,
    planModel,
    planModelLabel: planModelLabel(planModel),
    rows: rows.map((pair) => {
      const row = pair.target ?? pair.baseline
      return {
        rowKey: row?.row_key ?? '',
        labelPrimary: row?.row_label_primary ?? '',
        labelSecondary: row?.row_label_secondary ?? '',
        periodKey: row?.period_key ?? '',
        fromCoveragePercent: Number(pair.baseline?.coverage_percent ?? 0),
        toCoveragePercent: Number(pair.target?.coverage_percent ?? 0),
        fromShortageQtyTon: formatNumber(toNumber(pair.baseline?.shortage_qty_ton ?? 0)),
        toShortageQtyTon: formatNumber(toNumber(pair.target?.shortage_qty_ton ?? 0)),
      }
    }),
  }
}
