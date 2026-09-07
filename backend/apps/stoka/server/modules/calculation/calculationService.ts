import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { createId } from '../../shared/ids.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { addDays, isDateOnly, today } from '../../shared/dates.js'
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
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { calculateAllocationPlan } from './calculationEngine.js'
import type { AlertParams, CustomerOrderInput, DemandInput, InventoryInput, ShipmentInput } from './calculationTypes.js'
import {
  clipPlanSupplyInputsAfterInventoryBalance,
  filterOrdersAfterInventoryBalance,
  inventoryBaselineStatus,
  replayEffectiveInventoryBaseline,
  type DatedInventoryInput,
  type InventoryBaselineStatus,
} from './effectiveInventoryBaseline.js'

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

function inventoryBaselineIssueReason(status: ReturnType<typeof inventoryBaselineStatus> | 'missing_inventory') {
  switch (status) {
    case 'future_date': return '库存有效日期晚于计算日期，无法确定当前可用库存'
    case 'stale_date': return '库存有效日期距计算日超过 366 天，无法可靠回放当前库存'
    case 'missing_date': return '库存缺少有效日期，无法确定需求起算边界'
    default: return '缺少库存基线，无法确定当前可用库存'
  }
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
    const substitutionContext = await loadProductSubstitutionContext(client)
    const inventories = await client.query<InventoryInput & {
      available_qty_ton: string
      balanceDate: string | null
      onHandQtyTon: string
      allocatedQtyTon: string
      safetyStockQtyTon: string
      frozenQtyTon: string
    }>(
      `select i.id, i.warehouse_id as "warehouseId", i.product_id as "productId", i.available_qty_ton,
              to_char(i.balance_date, 'YYYY-MM-DD') as "balanceDate"
              , i.on_hand_qty_ton as "onHandQtyTon", i.safety_stock_qty_ton as "safetyStockQtyTon",
              i.allocated_qty_ton as "allocatedQtyTon", i.frozen_qty_ton as "frozenQtyTon"
       from inventories i
       join products p on p.id = i.product_id and p.status = 'active'
       join warehouses w on w.id = i.warehouse_id and w.status = 'active'
       where i.status = 'normal'`,
    )
    const currentShipmentSnapshot = await client.query<{ id: string }>(
      `select id
       from shipment_schedule_snapshots
       where is_current = true
       limit 1`,
    )
    const hasCurrentShipmentSnapshot = Boolean(currentShipmentSnapshot.rows[0])
    const shipments = await client.query<ShipmentInput & { quantity_ton: string; expectedAvailableDate: unknown }>(
      `select s.id, s.target_warehouse_id as "warehouseId", s.product_id as "productId",
              s.quantity_ton, to_char(coalesce(s.expected_warehouse_date, s.expected_available_date), 'YYYY-MM-DD') as "expectedAvailableDate", s.eta
       from ${weeklyShipmentSupplySql()} s
       join products p on p.id = s.product_id and p.status = 'active'
       join warehouses w on w.id = s.target_warehouse_id and w.status = 'active'
       where s.status not in ('cancelled', 'deleted')`,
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
    const datedInventoryInputs: DatedInventoryInput[] = inventories.rows.map((row) => ({
      ...row,
      balanceDate: row.balanceDate == null ? null : dateOnly(row.balanceDate),
      productFamily: substitutionContext.productById.get(row.productId)?.product_family ?? row.productId,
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
    const rawShipmentInputs = shipments.rows.map((row) => ({
      ...row,
      productFamily: substitutionContext.productById.get(row.productId)?.product_family ?? row.productId,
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
    const planSupplyInputs = await listPlanSupplyInputs(client, {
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
    const inventoryBaselineIssues: Array<{
      warehouseId: string
      productId: string
      status: InventoryBaselineStatus | 'missing_inventory'
      balanceDate: string | null
    }> = [...referencedBuckets.entries()].flatMap(([key, bucket]) => {
      const inventory = inventoryByBucket.get(key)
      const status: InventoryBaselineStatus | 'missing_inventory' = inventory
        ? inventoryBaselineStatus(inventory, runDate)
        : 'missing_inventory'
      return status === 'valid' ? [] : [{ ...bucket, status, balanceDate: inventory?.balanceDate ?? null }]
    })
    const historicalOrders = replayStart
      ? await listOrderCoverageOrders(client, { today: replayStart, to: replayEnd })
      : []
    const resultsByModel = new Map<PlanModel, ReturnType<typeof calculateAllocationPlan>>()

    for (const planModel of PLAN_MODELS) {
      for (const issue of inventoryBaselineIssues) {
        await client.query(
          `insert into alerts
            (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id,
             affected_qty_ton, affected_date, reason, suggested_action)
           values ($1,$2,$3,'master_data_missing','P1',null,$4,$5,null,$6,$7,$8)`,
          [
            createId('ALERT'),
            runId,
            planModel,
            issue.warehouseId,
            issue.productId,
            issue.balanceDate,
            inventoryBaselineIssueReason(issue.status),
            '确认库存有效日期并重新计算',
          ],
        )
      }
      if (!hasCurrentShipmentSnapshot) {
        for (const bucket of referencedBuckets.values()) {
          await client.query(
            `insert into alerts
              (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id,
               affected_qty_ton, affected_date, reason, suggested_action)
             values ($1,$2,$3,'master_data_missing','P1',null,$4,$5,null,null,$6,$7)`,
            [
              createId('ALERT'),
              runId,
              planModel,
              bucket.warehouseId,
              bucket.productId,
              '缺少当前在途快照，无法完整计算库存预测',
              '确认库存与在途完整快照后重新计算',
            ],
          )
        }
      }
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

      // Expand each unclaimed plan once from the bucket's D+1 boundary.  ISO
      // week demand is an absolute event: when its event date is historical,
      // the whole weekly quantity belongs to the baseline replay and must not
      // be expanded again from runDate. Daily demand remains one event per day.
      const planTimelineDemands = expandPlanSupplyDemands(
        effectivePlanSupplyInputs,
        planModel,
      ).map((point): DemandInput => ({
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
      }))
      const historicalPlanDemands = planTimelineDemands.filter((demand) => demand.demandDate < runDate)
      const effectiveBaseline = replayEffectiveInventoryBaseline({
        runDate,
        inventories: datedInventoryInputs,
        shipments: rawShipmentInputs,
        historicalOrders,
        historicalPlanDemands,
      })
      const planDemands = planTimelineDemands.filter((demand) => demand.demandDate >= runDate)
      // An absent current snapshot means inbound supply is unknown. Keep the
      // calculation run and its missing-data alerts so first-time setup remains
      // usable, but do not turn unknown inbound into zero and persist definite
      // allocations, shortages, or replenishment requirements. A current
      // snapshot with zero lines is an explicit empty snapshot and calculates
      // normally.
      const result = calculateAllocationPlan(hasCurrentShipmentSnapshot ? {
        today: runDate,
        params,
        demands: planDemands,
        customerOrders: customerOrderInputs,
        inventories: effectiveBaseline.inventories,
        shipments: effectiveBaseline.shipments,
        consumptionRates,
      } : {
        today: runDate,
        params,
        demands: [],
        customerOrders: [],
        inventories: [],
        shipments: [],
        consumptionRates: new Map(),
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
