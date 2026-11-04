import { feishuShipmentSnapshotsSql } from '../feishuSheets/feishuSourceSql.js'
import {
  addDays,
  dateOnly,
  endOfIsoWeek,
  getIsoWeek,
  startOfIsoWeek,
  stokaBusinessDate as today,
} from '../../shared/dates.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import {
listPlanWeeklyDemandRows,
parsePlanModel
} from '../customerPlan/customerPlanService.js'
import {
  calculateReadOnlyProjection,
  inventoryBaselineIssueReason,
} from '../calculation/readOnlyCalculation.js'
import { personalPlanViewIdentity } from '../customerPlan/personalPlanView.js'
import { shipmentSnapshotProductDate } from '../shipment/shipmentSnapshotDates.js'
import {
type AlertLookupRow,
type AllocationLookupRow,type Period,
type ReplenishmentRequirementRow,
type ShortageLookupRow
} from './coverageCellModel.js'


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


export async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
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


export async function loadCoverageData(pool: Queryable, options: LoadCoverageDataOptions = {}) {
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


export async function loadPersonalCoverageData(pool: Queryable, options: LoadCoverageDataOptions = {}) {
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


export async function loadEffectiveCoverageData(pool: Queryable, options: LoadCoverageDataOptions = {}) {
  return personalPlanViewIdentity()
    ? loadPersonalCoverageData(pool, options)
    : loadCoverageData(pool, options)
}


export async function latestCalculationRunId(pool: Queryable) {
  const result = await pool.query<{ id: string }>('select id from calculation_runs order by created_at desc limit 1')
  return result.rows[0]?.id ?? null
}
