import { createId } from '../../shared/ids.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { isDateOnly, today } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { listOrderCoverageOrders } from '../actualPickup/actualPickupService.js'
import {
  DEFAULT_PLAN_MODEL,
  PLAN_MODELS,
  expandPlanSupplyDemands,
  listPlanSupplyInputs,
  type PlanModel,
} from '../customerPlan/customerPlanService.js'
import { getConsumptionRates } from '../inventory/inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { refreshCoveragePeriodCells } from '../coverage/coverageService.js'
import { pendingShipmentArrivalPredicate } from '../shared/shipmentArrival.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { calculateAllocationPlan } from './calculationEngine.js'
import type { AlertParams, CustomerOrderInput, DemandInput, InventoryInput, ShipmentInput } from './calculationTypes.js'

type RunCalculationOptions = {
  actorId?: string | null
  trigger: 'manual' | 'automatic'
  today?: unknown
}

type ProductMeta = {
  id: string
  product_family: string
}

function dateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

async function lockCalculationRun(pool: Queryable) {
  try {
    await pool.query("select pg_advisory_xact_lock(hashtext('stoka_calculation'), hashtext('run'))")
  } catch (error) {
    if (isExplicitUnsupportedAdvisoryLockError(error)) return
    throw error
  }
}

function calculationToday(value: unknown): string {
  if (value === undefined || value === null || value === '') return today()
  if (!isDateOnly(value)) {
    badRequest('计算日期必须是有效的 YYYY-MM-DD 日期')
  }
  return value
}

async function getAlertParams(pool: Queryable): Promise<AlertParams> {
  return {
    p0LeadDays: await getParameterNumber(pool, 'risk_lead_p0_days', 7),
    p1LeadDays: await getParameterNumber(pool, 'risk_lead_p1_days', 14),
    p2LeadDays: await getParameterNumber(pool, 'risk_lead_p2_days', 30),
    runwayWarningDays: await getParameterNumber(pool, 'alert_runway_warning_days', 14),
    runwayCriticalDays: await getParameterNumber(pool, 'alert_runway_critical_days', 7),
    overstockDosThresholdDays: await getParameterNumber(pool, 'overstock_dos_threshold_days', 60),
    shipmentDelayWarnDays: await getParameterNumber(pool, 'shipment_delay_warn_days', 5),
  }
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

async function listInvalidCustomerPlanSplits(pool: Queryable, asOf: string) {
  const result = await pool.query<{
    id: string
    customer_id: string
    warehouse_id: string
    product_id: string
    plan_start_date: unknown
    buffered_qty_ton: string
    invalid_reason: string
  }>(
    `select s.id,
            s.customer_id,
            s.warehouse_id,
            s.product_id,
            p.plan_start_date,
            s.buffered_qty_ton,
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
     where p.status = 'active'
       and p.plan_end_date >= $1
       and (
         c.id is null
         or product.id is null
         or product.status <> 'active'
         or warehouse.id is null
         or warehouse.status <> 'active'
         or pcb.id is null
       )`,
    [asOf],
  )
  return result.rows
}

async function listInvalidCustomerOrders(pool: Queryable, asOf: string) {
  const result = await pool.query<{
    id: string
    customer_id: string
    warehouse_id: string
    product_id: string
    outbound_date: unknown
    qty_ton: string
    invalid_reason: string
  }>(
    `select ap.id,
            ap.customer_id,
            ap.warehouse_id,
            ap.product_id,
            ap.outbound_date,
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
     where ap.status = 'posted'
       and ap.outbound_date >= $1
       and (
         c.id is null
         or product.id is null
         or product.status <> 'active'
         or warehouse.id is null
         or warehouse.status <> 'active'
         or pcb.id is null
       )`,
    [asOf],
  )
  return result.rows
}

async function loadProductSubstitutionContext(pool: Queryable) {
  const [products, substitutions] = await Promise.all([
    pool.query<ProductMeta>(
      `select id, product_family
       from products
       where status = 'active'`,
    ),
    pool.query<{
      customer_id: string
      product_id: string
      substitute_product_id: string
    }>(
      `select pcs.customer_id,
              pcs.product_id,
              pcs.substitute_product_id
       from product_customer_substitutions pcs
       join product_customer_bindings requested
         on requested.customer_id = pcs.customer_id
        and requested.product_id = pcs.product_id
       join products requested_product
         on requested_product.id = pcs.product_id
        and requested_product.status = 'active'
       join products substitute_product
         on substitute_product.id = pcs.substitute_product_id
        and substitute_product.status = 'active'
        and substitute_product.product_family = requested_product.product_family
       order by pcs.customer_id, pcs.product_id, pcs.substitution_priority, pcs.substitute_product_id`,
    ),
  ])
  const productById = new Map(products.rows.map((product) => [product.id, product]))
  const explicitByCustomerProduct = new Map<string, string[]>()
  for (const substitution of substitutions.rows) {
    const key = `${substitution.customer_id}::${substitution.product_id}`
    explicitByCustomerProduct.set(key, [
      ...(explicitByCustomerProduct.get(key) ?? []),
      substitution.substitute_product_id,
    ])
  }
  return { productById, explicitByCustomerProduct }
}

function acceptedProductIdsFor(input: {
  customerId: string
  productId: string
  productById: Map<string, ProductMeta>
  explicitByCustomerProduct: Map<string, string[]>
}) {
  const explicit = input.explicitByCustomerProduct.get(`${input.customerId}::${input.productId}`)
  if (explicit) {
    return [input.productId, ...explicit]
  }
  return [input.productId]
}

export async function runCalculation(pool: Queryable, options: RunCalculationOptions) {
  return withTransaction(pool, async (client) => {
    await lockCalculationRun(client)
    const runId = createId('RUN')
    const runDate = calculationToday(options.today)
    await client.query('insert into calculation_runs (id, triggered_by) values ($1, $2)', [
      runId,
      options.actorId ?? null,
    ])
    await client.query('delete from allocations')
    await client.query('delete from shortages')
    await client.query(
      `delete from alerts
       where alert_type in (
         'current_shortage', 'future_shortage', 'plan_supply_shortage', 'master_data_missing',
         'master_data_invalid', 'inventory_runway', 'overstock', 'shipment_delay', 'order_coverage_shortage'
       )`,
    )

    const invalidCustomerPlanSplits = await listInvalidCustomerPlanSplits(client, runDate)
    const invalidCustomerOrders = await listInvalidCustomerOrders(client, runDate)
    const planSupplyInputs = await listPlanSupplyInputs(client, { today: runDate, validOnly: true })
    const substitutionContext = await loadProductSubstitutionContext(client)
    const inventories = await client.query<InventoryInput & {
      available_qty_ton: string
      onHandQtyTon: string
      allocatedQtyTon: string
      safetyStockQtyTon: string
      frozenQtyTon: string
    }>(
      `select i.id, i.warehouse_id as "warehouseId", i.product_id as "productId", i.available_qty_ton
              , i.on_hand_qty_ton as "onHandQtyTon", i.safety_stock_qty_ton as "safetyStockQtyTon",
              i.allocated_qty_ton as "allocatedQtyTon", i.frozen_qty_ton as "frozenQtyTon"
       from inventories i
       join products p on p.id = i.product_id and p.status = 'active'
       join warehouses w on w.id = i.warehouse_id and w.status = 'active'
       where i.status = 'normal'`,
    )
    const shipments = await client.query<ShipmentInput & { quantity_ton: string; expectedAvailableDate: unknown }>(
      `select s.id, s.target_warehouse_id as "warehouseId", s.product_id as "productId",
              s.quantity_ton, coalesce(s.expected_warehouse_date, s.expected_available_date) as "expectedAvailableDate", s.eta
       from shipments s
       join products p on p.id = s.product_id and p.status = 'active'
       join warehouses w on w.id = s.target_warehouse_id and w.status = 'active'
       where s.status not in ('cancelled', 'deleted')
         and ${pendingShipmentArrivalPredicate('s')}`,
    )
    const customerOrders = await listOrderCoverageOrders(client, { today: runDate })
    const lookbackDays = await getParameterNumber(client, 'demand_consumption_lookback_days', 30)
    const consumptionRates = await getConsumptionRates(
      client,
      inventories.rows.map((inventory) => ({
        warehouseId: inventory.warehouseId,
        productId: inventory.productId,
      })),
      lookbackDays,
      runDate,
    )

    const params = await getAlertParams(client)
    const customerOrderInputs = customerOrders.map((row): CustomerOrderInput => ({
      id: row.id,
      customerId: row.customerId,
      warehouseId: row.warehouseId,
      productId: row.productId,
      outboundDate: row.outboundDate,
      quantityTon: row.quantityTon,
    }))
    const inventoryInputs = inventories.rows.map((row) => ({
      ...row,
      productFamily: substitutionContext.productById.get(row.productId)?.product_family ?? row.productId,
      availableQtyTon: Math.max(
        0,
        toNumber(row.onHandQtyTon) - toNumber(row.allocatedQtyTon) - toNumber(row.frozenQtyTon),
      ),
      onHandQtyTon: toNumber(row.onHandQtyTon),
      allocatedQtyTon: toNumber(row.allocatedQtyTon),
      safetyStockQtyTon: toNumber(row.safetyStockQtyTon),
      frozenQtyTon: toNumber(row.frozenQtyTon),
    }))
    const shipmentInputs = shipments.rows.map((row) => ({
      ...row,
      productFamily: substitutionContext.productById.get(row.productId)?.product_family ?? row.productId,
      expectedAvailableDate: dateOnly(row.expectedAvailableDate),
      quantityTon: toNumber(row.quantity_ton),
    }))
    const resultsByModel = new Map<PlanModel, ReturnType<typeof calculateAllocationPlan>>()

    for (const planModel of PLAN_MODELS) {
      for (const invalid of invalidCustomerPlanSplits) {
        await client.query(
          `insert into alerts
            (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id,
             affected_qty_ton, affected_date, reason, suggested_action)
           values ($1,$2,$3,'master_data_invalid','P1',$4,$5,$6,$7,$8,$9,$10)`,
          [
            createId('ALERT'),
            runId,
            planModel,
            invalid.customer_id,
            invalid.warehouse_id,
            invalid.product_id,
            invalid.buffered_qty_ton,
            dateOnly(invalid.plan_start_date),
            invalid.invalid_reason,
            '修正计划仓库或客户供应产品后系统会自动刷新计算',
          ],
        )
      }
      for (const invalid of invalidCustomerOrders) {
        await client.query(
          `insert into alerts
            (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id,
             affected_qty_ton, affected_date, reason, suggested_action)
           values ($1,$2,$3,'master_data_invalid','P1',$4,$5,$6,$7,$8,$9,$10)`,
          [
            createId('ALERT'),
            runId,
            planModel,
            invalid.customer_id,
            invalid.warehouse_id,
            invalid.product_id,
            invalid.qty_ton,
            dateOnly(invalid.outbound_date),
            invalid.invalid_reason,
            '修正客户订单仓库或客户供应产品后系统会自动刷新计算',
          ],
        )
      }

      const planDemands = expandPlanSupplyDemands(planSupplyInputs, planModel)
      const result = calculateAllocationPlan({
        today: runDate,
        params,
        demands: planDemands.map((point): DemandInput => ({
          id: point.demandId,
          customerId: point.customerId,
          warehouseId: point.warehouseId,
          productId: point.productId,
          productFamily: substitutionContext.productById.get(point.productId)?.product_family ?? point.productId,
          acceptedProductIds: acceptedProductIdsFor({
            customerId: point.customerId,
            productId: point.productId,
            ...substitutionContext,
          }),
          demandDate: point.demandDate,
          quantityTon: point.bufferedQtyTon,
          safetyStockRatio: 0,
        })),
        customerOrders: customerOrderInputs,
        inventories: inventoryInputs,
        shipments: shipmentInputs,
        consumptionRates,
      })
      resultsByModel.set(planModel, result)

      for (const allocation of result.allocations) {
        await client.query(
          `insert into allocations
            (id, calculation_run_id, plan_model, demand_id, customer_id, product_id, source_type, source_id,
             source_warehouse_id, required_date, available_date, allocated_qty_ton)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            createId('ALLOC'),
            runId,
            planModel,
            allocation.demandId,
            allocation.customerId,
            allocation.productId,
            allocation.sourceType,
            allocation.sourceId,
            allocation.sourceWarehouseId,
            allocation.requiredDate,
            allocation.availableDate,
            toFixedTon(allocation.allocatedQtyTon),
          ],
        )
      }

      for (const shortage of result.shortages) {
        await client.query(
          `insert into shortages
            (id, calculation_run_id, plan_model, demand_id, customer_id, warehouse_id, product_id, demand_date,
             required_qty_ton, allocated_qty_ton, shortage_qty_ton, affected_warehouse_id,
             reason, risk_level, suggested_action)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            createId('SHORT'),
            runId,
            planModel,
            shortage.demandId,
            shortage.customerId,
            shortage.warehouseId,
            shortage.productId,
            shortage.demandDate,
            toFixedTon(shortage.requiredQtyTon),
            toFixedTon(shortage.allocatedQtyTon),
            toFixedTon(shortage.shortageQtyTon),
            shortage.affectedWarehouseId,
            shortage.reason,
            shortage.riskLevel,
            shortage.suggestedAction,
          ],
        )
      }

      for (const alert of result.alerts) {
        await client.query(
          `insert into alerts
            (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id,
             affected_qty_ton, affected_date, reason, suggested_action)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            createId('ALERT'),
            runId,
            planModel,
            alert.alertType,
            alert.riskLevel,
            alert.customerId,
            alert.warehouseId,
            alert.productId,
            alert.affectedQtyTon == null ? null : toFixedTon(alert.affectedQtyTon),
            alert.affectedDate,
            alert.reason,
            alert.suggestedAction,
          ],
        )
      }

      for (const requirement of result.replenishmentRequirements) {
        await client.query(
          `insert into warehouse_replenishment_requirements
            (id, calculation_run_id, plan_model, demand_id, customer_id, warehouse_id, product_id,
             period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'auto','open')
           on conflict (plan_model, customer_id, warehouse_id, product_id, period_start)
           do update set
             calculation_run_id = excluded.calculation_run_id,
             demand_id = excluded.demand_id,
             period_end = excluded.period_end,
             required_qty_ton = case
               when warehouse_replenishment_requirements.source = 'manual' or warehouse_replenishment_requirements.status = 'locked'
                 then warehouse_replenishment_requirements.required_qty_ton
               else excluded.required_qty_ton
             end,
             reserved_qty_ton = excluded.reserved_qty_ton,
             shortage_qty_ton = case
               when warehouse_replenishment_requirements.source = 'manual' or warehouse_replenishment_requirements.status = 'locked'
                 then greatest(warehouse_replenishment_requirements.required_qty_ton - excluded.reserved_qty_ton, 0)
               else excluded.shortage_qty_ton
             end,
             source = case
               when warehouse_replenishment_requirements.source = 'manual' or warehouse_replenishment_requirements.status = 'locked'
                 then warehouse_replenishment_requirements.source
               else 'auto'
             end,
             status = case
               when warehouse_replenishment_requirements.source = 'manual' or warehouse_replenishment_requirements.status = 'locked'
                 then warehouse_replenishment_requirements.status
               else 'open'
             end,
             updated_at = now()`,
          [
            createId('WRR'),
            runId,
            planModel,
            null,
            requirement.customerId,
            requirement.warehouseId,
            requirement.productId,
            requirement.periodStart,
            requirement.periodEnd,
            toFixedTon(requirement.requiredQtyTon),
            toFixedTon(requirement.reservedQtyTon),
            toFixedTon(requirement.shortageQtyTon),
          ],
        )
      }
    }

    await client.query(
      `delete from warehouse_replenishment_requirements
       where source = 'auto'
         and status <> 'locked'
         and (calculation_run_id is null or calculation_run_id <> $1)`,
      [runId],
    )
    const coverage = await refreshCoveragePeriodCells(client, runId, runDate)
    const result = resultsByModel.get(DEFAULT_PLAN_MODEL) ?? resultsByModel.values().next().value
    await logOperation(client, {
      userId: options.actorId,
      actionType: 'run',
      objectType: 'calculation_run',
      objectId: runId,
      newValue: { trigger: options.trigger, runDate },
    })
    return { calculationRunId: runId, coverage, result, resultsByModel: Object.fromEntries(resultsByModel) }
  })
}
