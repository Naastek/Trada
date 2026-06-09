import { createId } from '../../shared/ids.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { today } from '../../shared/dates.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { listCustomerPlanDemandRows } from '../customerPlan/customerPlanService.js'
import { getConsumptionRates } from '../inventory/inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { refreshCoveragePeriodCells } from '../coverage/coverageService.js'
import { calculateAllocationPlan } from './calculationEngine.js'
import type { AlertParams, CustomerOrderInput, DemandInput, InventoryInput, ShipmentInput } from './calculationTypes.js'

type RunCalculationOptions = {
  userId?: string | null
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

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
}

function calculationToday(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return today()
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
  if (!canConnect(pool)) {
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

async function listInvalidCustomerPlanSplits(pool: Queryable) {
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
       and (
         c.id is null
         or product.id is null
         or product.status <> 'active'
         or warehouse.id is null
         or warehouse.status <> 'active'
         or pcb.id is null
       )`,
  )
  return result.rows
}

async function loadProductSubstitutionContext(pool: Queryable) {
  const [products, bindings, substitutions] = await Promise.all([
    pool.query<ProductMeta>(
      `select id, product_family
       from products
       where status = 'active'`,
    ),
    pool.query<{
      customer_id: string
      product_id: string
      product_family: string
      is_substitutable: boolean
      substitution_priority: number
    }>(
      `select pcb.customer_id,
              p.id as product_id,
              p.product_family,
              pcb.is_substitutable,
              pcb.substitution_priority
       from product_customer_bindings pcb
       join products p on p.id = pcb.product_id and p.status = 'active'
       order by pcb.customer_id, p.product_family, pcb.substitution_priority, p.id`,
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
       join product_customer_bindings substitute_binding
         on substitute_binding.customer_id = pcs.customer_id
        and substitute_binding.product_id = pcs.substitute_product_id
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
  const acceptedByCustomerFamily = new Map<string, string[]>()
  const explicitByCustomerProduct = new Map<string, string[]>()
  for (const binding of bindings.rows) {
    if (!binding.is_substitutable) continue
    const key = `${binding.customer_id}::${binding.product_family}`
    acceptedByCustomerFamily.set(key, [...(acceptedByCustomerFamily.get(key) ?? []), binding.product_id])
  }
  for (const substitution of substitutions.rows) {
    const key = `${substitution.customer_id}::${substitution.product_id}`
    explicitByCustomerProduct.set(key, [
      ...(explicitByCustomerProduct.get(key) ?? []),
      substitution.substitute_product_id,
    ])
  }
  return { productById, acceptedByCustomerFamily, explicitByCustomerProduct }
}

function acceptedProductIdsFor(input: {
  customerId: string
  productId: string
  productById: Map<string, ProductMeta>
  acceptedByCustomerFamily: Map<string, string[]>
  explicitByCustomerProduct: Map<string, string[]>
}) {
  const explicit = input.explicitByCustomerProduct.get(`${input.customerId}::${input.productId}`)
  if (explicit) {
    return [input.productId, ...explicit]
  }
  const product = input.productById.get(input.productId)
  if (!product) return [input.productId]
  const accepted = input.acceptedByCustomerFamily.get(`${input.customerId}::${product.product_family}`) ?? []
  return accepted.includes(input.productId) ? accepted : [input.productId]
}

export async function runCalculation(pool: Queryable, options: RunCalculationOptions = {}) {
  return withTransaction(pool, async (client) => {
    const runId = createId('RUN')
    const runDate = calculationToday(options.today)
    await client.query('insert into calculation_runs (id, triggered_by) values ($1, $2)', [
      runId,
      options.userId ?? null,
    ])
    await client.query('delete from allocations')
    await client.query('delete from shortages')
    await client.query('delete from warehouse_replenishment_requirements')
    await client.query(
      `delete from alerts
       where alert_type in (
         'current_shortage', 'future_shortage', 'master_data_missing', 'master_data_invalid',
         'inventory_runway', 'overstock', 'shipment_delay', 'order_coverage_shortage'
       )`,
    )

    const invalidCustomerPlanSplits = await listInvalidCustomerPlanSplits(client)
    for (const invalid of invalidCustomerPlanSplits) {
      await client.query(
        `insert into alerts
          (id, calculation_run_id, alert_type, risk_level, customer_id, warehouse_id, product_id,
           affected_qty_ton, affected_date, reason, suggested_action)
         values ($1,$2,'master_data_invalid','P1',$3,$4,$5,$6,$7,$8,$9)`,
        [
          createId('ALERT'),
          runId,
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

    const customerPlanDemands = await listCustomerPlanDemandRows(client, { validOnly: true })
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
       where s.status not in ('cancelled', 'deleted')`,
    )
    const customerOrders = await client.query<CustomerOrderInput & { quantity_ton: string; outboundDate: unknown }>(
      `select ap.id,
              ap.customer_id as "customerId",
              ap.warehouse_id as "warehouseId",
              ap.product_id as "productId",
              ap.outbound_date as "outboundDate",
              ap.qty_ton as quantity_ton
       from actual_pickups ap
       join customers c on c.id = ap.customer_id
       join products p on p.id = ap.product_id and p.status = 'active'
       join warehouses w on w.id = ap.warehouse_id and w.status = 'active'
       join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
       where ap.status = 'posted'
         and ap.outbound_date >= $1`,
      [runDate],
    )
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

    const result = calculateAllocationPlan({
      today: runDate,
      params: await getAlertParams(client),
      demands: customerPlanDemands.map((row): DemandInput => ({
        id: row.source_demand_id,
        customerId: row.customer_id,
        warehouseId: row.warehouse_id,
        productId: row.product_id,
        productFamily: substitutionContext.productById.get(row.product_id)?.product_family ?? row.product_id,
        acceptedProductIds: acceptedProductIdsFor({
          customerId: row.customer_id,
          productId: row.product_id,
          ...substitutionContext,
        }),
        demandDate: row.demand_date,
        quantityTon: toNumber(row.quantity_ton),
        safetyStockRatio: toNumber(row.safety_stock_ratio ?? 0),
      })),
      customerOrders: customerOrders.rows.map((row) => ({
        id: row.id,
        customerId: row.customerId,
        warehouseId: row.warehouseId,
        productId: row.productId,
        productFamily: substitutionContext.productById.get(row.productId)?.product_family ?? row.productId,
        acceptedProductIds: acceptedProductIdsFor({
          customerId: row.customerId,
          productId: row.productId,
          ...substitutionContext,
        }),
        outboundDate: dateOnly(row.outboundDate),
        quantityTon: toNumber(row.quantity_ton),
      })),
      inventories: inventories.rows.map((row) => ({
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
      })),
      shipments: shipments.rows.map((row) => ({
        ...row,
        productFamily: substitutionContext.productById.get(row.productId)?.product_family ?? row.productId,
        expectedAvailableDate: dateOnly(row.expectedAvailableDate),
        quantityTon: toNumber(row.quantity_ton),
      })),
      consumptionRates,
    })

    for (const allocation of result.allocations) {
      await client.query(
        `insert into allocations
          (id, calculation_run_id, demand_id, customer_id, product_id, source_type, source_id,
           source_warehouse_id, required_date, available_date, allocated_qty_ton)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          createId('ALLOC'),
          runId,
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
          (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id, demand_date,
           required_qty_ton, allocated_qty_ton, shortage_qty_ton, affected_warehouse_id,
           reason, risk_level, suggested_action)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          createId('SHORT'),
          runId,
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
          (id, calculation_run_id, alert_type, risk_level, customer_id, warehouse_id, product_id,
           affected_qty_ton, affected_date, reason, suggested_action)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          createId('ALERT'),
          runId,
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
          (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id,
           period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'auto','open')
         on conflict (customer_id, warehouse_id, product_id, period_start)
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

    const coverage = await refreshCoveragePeriodCells(client, runId, runDate)
    return { calculationRunId: runId, coverage, result }
  })
}
