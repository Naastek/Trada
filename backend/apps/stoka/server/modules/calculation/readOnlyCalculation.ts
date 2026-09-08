import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { feishuInventoriesSql, feishuShipmentSnapshotsSql } from '../feishuSheets/feishuSourceSql.js'
import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { shipmentSnapshotProductDate } from '../shipment/shipmentSnapshotDates.js'
import { addDays, isDateOnly } from '../../shared/dates.js'
import { toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { listOrderCoverageOrders } from '../actualPickup/actualPickupService.js'
import {
  expandPlanSupplyDemands,
  listPlanSupplyInputs,
  type PlanModel,
} from '../customerPlan/customerPlanService.js'
import { getConsumptionRates } from '../inventory/inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { calculateAllocationPlan } from './calculationEngine.js'
import type {
  AlertParams,
  CustomerOrderInput,
  DemandInput,
  InventoryInput,
  ShipmentInput,
} from './calculationTypes.js'
import {
  clipPlanSupplyInputsAfterInventoryBalance,
  filterOrdersAfterInventoryBalance,
  inventoryBaselineStatus,
  replayEffectiveInventoryBaseline,
  type DatedInventoryInput,
  type InventoryBaselineStatus,
} from './effectiveInventoryBaseline.js'

function dateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

async function getAlertParams(pool: Queryable): Promise<AlertParams> {
  return {
    p0LeadDays: await getParameterNumber(pool, 'risk_lead_p0_days', 7),
    p1LeadDays: await getParameterNumber(pool, 'risk_lead_p1_days', 14),
    p2LeadDays: await getParameterNumber(pool, 'risk_lead_p2_days', 30),
    runwayWarningDays: await getParameterNumber(pool, 'alert_runway_warning_days', 14),
    runwayCriticalDays: await getParameterNumber(pool, 'alert_runway_critical_days', 7),
    overstockDosThresholdDays: await getParameterNumber(pool, 'overstock_dos_threshold_days', 60),
  }
}

async function listInvalidCustomerPlanSplits(pool: Queryable, asOf: string) {
  const sources = await loadCurrentFeishuSourceKeys(pool)
  const result = await pool.query<{
    id: string
    customer_id: string
    warehouse_id: string
    product_id: string
    plan_start_date: string
    buffered_qty_ton: string
    invalid_reason: string
  }>(
    `select s.id,
            s.customer_id,
            s.warehouse_id,
            s.product_id,
            to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date,
            s.split_qty_ton as buffered_qty_ton,
            case
              when c.id is null then '客户不存在'
              when product.id is null or product.status <> 'active' then '产品已停用'
              when warehouse.id is null or warehouse.status <> 'active' then '仓库已停用'
              when pcb.id is null then '该客户未供应该产品'
              else '主数据异常'
            end as invalid_reason
     from customer_plan_splits s
     join customer_plans p on p.id = s.plan_id
     left join products product on product.id = s.product_id
     left join customers c on c.id = s.customer_id
     left join warehouses warehouse on warehouse.id = s.warehouse_id
     left join product_customer_bindings pcb on pcb.customer_id = s.customer_id and pcb.product_id = s.product_id
     where p.status = 'active' and p.source = $2 and p.feishu_record_id is not null
       and p.plan_end_date >= $1
       and (
         c.id is null
         or product.id is null
         or product.status <> 'active'
         or warehouse.id is null
         or warehouse.status <> 'active'
         or pcb.id is null
       )`,
    [asOf, sources.plans],
  )
  return result.rows
}

async function listInvalidCustomerOrders(pool: Queryable, asOf: string) {
  const sources = await loadCurrentFeishuSourceKeys(pool)
  const result = await pool.query<{
    id: string
    customer_id: string
    warehouse_id: string
    product_id: string
    outbound_date: string
    qty_ton: string
    invalid_reason: string
  }>(
    `select ap.id,
            ap.customer_id,
            ap.warehouse_id,
            ap.product_id,
            to_char(ap.outbound_date, 'YYYY-MM-DD') as outbound_date,
            ap.qty_ton,
            case
              when c.id is null then '客户不存在'
              when product.id is null or product.status <> 'active' then '产品已停用'
              when warehouse.id is null or warehouse.status <> 'active' then '仓库已停用'
              when pcb.id is null then '该客户未供应该产品'
              else '主数据异常'
            end as invalid_reason
     from actual_pickups ap
     left join customers c on c.id = ap.customer_id
     left join products product on product.id = ap.product_id
     left join warehouses warehouse on warehouse.id = ap.warehouse_id
     left join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
     where ap.status = 'posted' and ap.source = $2 and ap.feishu_record_id is not null
       and ap.outbound_date >= $1
       and (
         c.id is null
         or product.id is null
         or product.status <> 'active'
         or warehouse.id is null
         or warehouse.status <> 'active'
         or pcb.id is null
       )`,
    [asOf, sources.orders],
  )
  return result.rows
}

export function inventoryBaselineIssueReason(status: InventoryBaselineStatus | 'missing_inventory') {
  switch (status) {
    case 'future_date': return '库存有效日期晚于计算日期，无法确定当前可用库存'
    case 'stale_date': return '库存有效日期距计算日超过 366 天，无法可靠回放当前库存'
    case 'missing_date': return '库存缺少有效日期，无法确定需求起算边界'
    default: return '缺少库存基线，无法确定当前可用库存'
  }
}

export type CalculationProjectionInputs = {
  runDate: string
  invalidCustomerPlanSplits: Awaited<ReturnType<typeof listInvalidCustomerPlanSplits>>
  invalidCustomerOrders: Awaited<ReturnType<typeof listInvalidCustomerOrders>>
  inventoryBaselineIssues: Array<{
    warehouseId: string
    productId: string
    status: InventoryBaselineStatus | 'missing_inventory'
    balanceDate: string | null
  }>
  unknownTransitBuckets: Array<{ warehouseId: string; productId: string }>
  hasCurrentShipmentSnapshot: boolean
  params: AlertParams
  effectivePlanSupplyInputs: Awaited<ReturnType<typeof listPlanSupplyInputs>>
  datedInventoryInputs: DatedInventoryInput[]
  customerOrderInputs: CustomerOrderInput[]
  rawShipmentInputs: ShipmentInput[]
  historicalOrders: CustomerOrderInput[]
  consumptionRates: Map<string, number>
  transitKnownForProduct: (productId: string) => boolean
}

/**
 * Loads the canonical calculation inputs without writing calculation state.
 * Both formal runs and request-local plan views use this function so D+1
 * inventory replay, order takeover, transit completeness and parameters stay
 * on one business path.
 */
export async function loadCalculationProjectionInputs(
  pool: Queryable,
  runDate: string,
): Promise<CalculationProjectionInputs> {
  const invalidCustomerPlanSplits = await listInvalidCustomerPlanSplits(pool, runDate)
  const invalidCustomerOrders = await listInvalidCustomerOrders(pool, runDate)
  const inventories = await pool.query<InventoryInput & {
    available_qty_ton: string
    balanceDate: string | null
    onHandQtyTon: string
    allocatedQtyTon: string
    safetyStockQtyTon: string
    frozenQtyTon: string
  }>(
    `select i.id, i.warehouse_id as "warehouseId", i.product_id as "productId", i.available_qty_ton,
            to_char(i.balance_date, 'YYYY-MM-DD') as "balanceDate",
            i.on_hand_qty_ton as "onHandQtyTon", i.safety_stock_qty_ton as "safetyStockQtyTon",
            i.allocated_qty_ton as "allocatedQtyTon", i.frozen_qty_ton as "frozenQtyTon"
     from ${feishuInventoriesSql()} i
     join products p on p.id = i.product_id and p.status = 'active'
     join warehouses w on w.id = i.warehouse_id and w.status = 'active'
     where i.status = 'normal'`,
  )
  const currentShipmentSnapshot = await pool.query<{ id: string; snapshot_date: unknown; sheet_sources: unknown }>(
    `select id, snapshot_date, sheet_sources
     from ${feishuShipmentSnapshotsSql()} shipment_schedule_snapshots
     where is_current = true
     limit 1`,
  )
  const currentShipmentSnapshotRow = currentShipmentSnapshot.rows[0] ?? null
  const hasCurrentShipmentSnapshot = Boolean(currentShipmentSnapshotRow)
  const transitKnownForProduct = (productId: string) => Boolean(
    currentShipmentSnapshotRow && shipmentSnapshotProductDate(currentShipmentSnapshotRow, productId),
  )
  const shipments = await pool.query<ShipmentInput & { quantity_ton: string; expectedAvailableDate: unknown }>(
    `select s.id, s.target_warehouse_id as "warehouseId", s.product_id as "productId",
            s.quantity_ton, to_char(coalesce(s.expected_warehouse_date, s.expected_available_date), 'YYYY-MM-DD') as "expectedAvailableDate", s.eta
     from ${weeklyShipmentSupplySql()} s
     join products p on p.id = s.product_id and p.status = 'active'
     join warehouses w on w.id = s.target_warehouse_id and w.status = 'active'
     where s.status not in ('cancelled', 'deleted')`,
  )
  const customerOrders = await listOrderCoverageOrders(pool, { today: runDate })
  const lookbackDays = await getParameterNumber(pool, 'demand_consumption_lookback_days', 30)
  const consumptionRates = await getConsumptionRates(
    pool,
    inventories.rows.map((inventory) => ({
      warehouseId: inventory.warehouseId,
      productId: inventory.productId,
    })),
    lookbackDays,
    runDate,
  )
  const params = await getAlertParams(pool)
  const datedInventoryInputs: DatedInventoryInput[] = inventories.rows.map((row) => ({
    ...row,
    balanceDate: row.balanceDate == null ? null : dateOnly(row.balanceDate),
    availableQtyTon: toNumber(row.onHandQtyTon) - toNumber(row.allocatedQtyTon) - toNumber(row.frozenQtyTon),
    onHandQtyTon: toNumber(row.onHandQtyTon),
    allocatedQtyTon: toNumber(row.allocatedQtyTon),
    safetyStockQtyTon: toNumber(row.safetyStockQtyTon),
    frozenQtyTon: toNumber(row.frozenQtyTon),
  }))
  const customerOrderInputs = filterOrdersAfterInventoryBalance(customerOrders, datedInventoryInputs, runDate)
    .map((row): CustomerOrderInput => ({
      id: row.id,
      customerId: row.customerId,
      warehouseId: row.warehouseId,
      productId: row.productId,
      outboundDate: row.outboundDate,
      quantityTon: row.quantityTon,
    }))
  const rawShipmentInputs = shipments.rows.filter((row) => transitKnownForProduct(row.productId)).map((row) => ({
    ...row,
    expectedAvailableDate: dateOnly(row.expectedAvailableDate),
    quantityTon: toNumber(row.quantity_ton),
  }))
  const inventoryByBucket = new Map(datedInventoryInputs.map((inventory) => [
    `${inventory.warehouseId}::${inventory.productId}`,
    inventory,
  ]))
  const referencedBuckets = new Map<string, { warehouseId: string; productId: string }>()
  for (const row of [...datedInventoryInputs, ...customerOrders, ...rawShipmentInputs]) {
    referencedBuckets.set(`${row.warehouseId}::${row.productId}`, {
      warehouseId: row.warehouseId,
      productId: row.productId,
    })
  }
  const replayStart = datedInventoryInputs
    .map((inventory) => inventory.balanceDate)
    .filter((value): value is string => Boolean(
      value &&
      isDateOnly(value) &&
      value < runDate &&
      addDays(value, 366) >= runDate,
    ))
    .map((value) => addDays(value, 1))
    .sort()[0]
  const replayEnd = addDays(runDate, -1)
  const planTimelineStart = replayStart ?? runDate
  const planSupplyInputs = await listPlanSupplyInputs(pool, {
    today: planTimelineStart,
    validOnly: true,
  })
  const effectivePlanSupplyInputs = clipPlanSupplyInputsAfterInventoryBalance(
    planSupplyInputs,
    datedInventoryInputs,
    runDate,
  )
  for (const row of planSupplyInputs) {
    referencedBuckets.set(`${row.warehouseId}::${row.productId}`, {
      warehouseId: row.warehouseId,
      productId: row.productId,
    })
  }
  const inventoryBaselineIssues = [...referencedBuckets.entries()].flatMap(([key, bucket]) => {
    const inventory = inventoryByBucket.get(key)
    const status: InventoryBaselineStatus | 'missing_inventory' = inventory
      ? inventoryBaselineStatus(inventory, runDate)
      : 'missing_inventory'
    return status === 'valid' ? [] : [{ ...bucket, status, balanceDate: inventory?.balanceDate ?? null }]
  })
  const historicalOrders = replayStart
    ? await listOrderCoverageOrders(pool, { today: replayStart, to: replayEnd })
    : []

  return {
    runDate,
    invalidCustomerPlanSplits,
    invalidCustomerOrders,
    inventoryBaselineIssues,
    unknownTransitBuckets: [...referencedBuckets.values()].filter((bucket) => !transitKnownForProduct(bucket.productId)),
    hasCurrentShipmentSnapshot,
    params,
    effectivePlanSupplyInputs,
    datedInventoryInputs,
    customerOrderInputs,
    rawShipmentInputs,
    historicalOrders,
    consumptionRates,
    transitKnownForProduct,
  }
}

export function calculateProjectionForModel(
  input: CalculationProjectionInputs,
  planModel: PlanModel,
) {
  const planTimelineDemands = expandPlanSupplyDemands(
    input.effectivePlanSupplyInputs,
    planModel,
  ).map((point): DemandInput => ({
    id: point.demandId,
    customerId: point.customerId,
    warehouseId: point.warehouseId,
    productId: point.productId,
    demandDate: point.demandDate,
    quantityTon: point.bufferedQtyTon,
    safetyStockRatio: 0,
  }))
  const historicalPlanDemands = planTimelineDemands.filter((demand) => demand.demandDate < input.runDate)
  const effectiveBaseline = replayEffectiveInventoryBaseline({
    runDate: input.runDate,
    inventories: input.datedInventoryInputs,
    shipments: input.rawShipmentInputs,
    historicalOrders: input.historicalOrders,
    historicalPlanDemands,
  })
  const demands = planTimelineDemands.filter((demand) => demand.demandDate >= input.runDate)
  const result = calculateAllocationPlan(input.hasCurrentShipmentSnapshot ? {
    today: input.runDate,
    params: input.params,
    demands: demands.filter((demand) => input.transitKnownForProduct(demand.productId)),
    customerOrders: input.customerOrderInputs.filter((order) => input.transitKnownForProduct(order.productId)),
    inventories: effectiveBaseline.inventories.filter((inventory) => input.transitKnownForProduct(inventory.productId)),
    shipments: effectiveBaseline.shipments,
    consumptionRates: input.consumptionRates,
  } : {
    today: input.runDate,
    params: input.params,
    demands: [],
    customerOrders: [],
    inventories: [],
    shipments: [],
    consumptionRates: new Map(),
  })
  return { demands, result }
}

export async function calculateReadOnlyProjection(
  pool: Queryable,
  options: { today: string; planModel: PlanModel },
) {
  const inputs = await loadCalculationProjectionInputs(pool, options.today)
  return {
    inputs,
    ...calculateProjectionForModel(inputs, options.planModel),
  }
}
