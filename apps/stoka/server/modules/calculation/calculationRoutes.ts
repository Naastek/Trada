import { Router } from 'express'
import { createId } from '../../shared/ids'
import { toFixedTon, toNumber } from '../../shared/numbers'
import { today } from '../../shared/dates'
import { requireAuth, requireRole } from '../auth/permissions'
import { calculateAllocationPlan } from './calculationEngine'
import type { AlertParams, DemandInput, InventoryInput, RouteInput, ShipmentInput } from './calculationTypes'
import type { Queryable, TransactionCapable } from '../../shared/types'
import { listCustomerPlanDemandRows } from '../customerPlan/customerPlanService'
import { getConsumptionRate } from '../inventory/inventoryService'
import { getParameterNumber } from '../parameters/parameterService'
import { refreshCoveragePeriodCells } from '../coverage/coverageService'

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
    dc_id: string
    product_id: string
    plan_start_date: unknown
    buffered_qty_ton: string
    invalid_reason: string
  }>(
    `select s.id,
            s.customer_id,
            s.dc_id,
            s.product_id,
            p.plan_start_date,
            s.buffered_qty_ton,
            case
              when c.id is null then '客户不存在'
              when product.id is null or product.status <> 'active' then '产品已停用'
              when dc.id is null or dc.status <> 'active' then '客户 DC 归属不匹配'
              when pcb.id is null then '该客户未供应该产品'
              else '主数据异常'
            end as invalid_reason
     from customer_plan_splits s
     join customer_plans p on p.id = s.plan_id
     left join products product on product.id = s.product_id
     left join customers c on c.id = s.customer_id
     left join customer_dcs dc on dc.id = s.dc_id and dc.customer_id = s.customer_id
     left join product_customer_bindings pcb on pcb.customer_id = s.customer_id and pcb.product_id = s.product_id
     where p.status = 'active'
       and (
         c.id is null
         or product.id is null
         or product.status <> 'active'
         or dc.id is null
         or dc.status <> 'active'
         or pcb.id is null
       )`,
  )
  return result.rows
}

export function createCalculationRoutes() {
  const router = Router()

  router.post('/calculation/run', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      const payload = await withTransaction(request.pool, async (client) => {
        const runId = createId('RUN')
        const runDate = calculationToday((request.body as Record<string, unknown> | undefined)?.today)
        await client.query('insert into calculation_runs (id, triggered_by) values ($1, $2)', [
          runId,
          request.currentUser?.id ?? null,
        ])
	        await client.query('delete from allocations')
	        await client.query('delete from shortages')
	        await client.query(
	          `delete from alerts
           where alert_type in (
             'current_shortage', 'future_shortage', 'master_data_missing', 'master_data_invalid',
             'inventory_runway', 'overstock', 'shipment_delay'
           )`,
        )

        const invalidCustomerPlanSplits = await listInvalidCustomerPlanSplits(client)
        for (const invalid of invalidCustomerPlanSplits) {
          await client.query(
            `insert into alerts
              (id, calculation_run_id, alert_type, risk_level, customer_id, dc_id, product_id,
               affected_qty_ton, affected_date, reason, suggested_action)
             values ($1,$2,'master_data_invalid','P1',$3,$4,$5,$6,$7,$8,$9)`,
            [
              createId('ALERT'),
              runId,
              invalid.customer_id,
              invalid.dc_id,
              invalid.product_id,
              invalid.buffered_qty_ton,
              dateOnly(invalid.plan_start_date),
              invalid.invalid_reason,
              '修正客户 DC 或客户供应产品后重新计算',
            ],
          )
        }

        const customerPlanDemands = await listCustomerPlanDemandRows(client, { validOnly: true })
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
        const routes = await client.query<RouteInput>(
          `select r.customer_id as "customerId", r.dc_id as "dcId", r.warehouse_id as "warehouseId",
                  r.route_role as "routeRole", r.priority, r.transport_days as "transportDays"
           from customer_dc_warehouse_routes r
           join customers c on c.id = r.customer_id
           join customer_dcs dc on dc.id = r.dc_id and dc.customer_id = r.customer_id and dc.status = 'active'
           join warehouses w on w.id = r.warehouse_id and w.status = 'active'
           where r.status = 'active' and r.route_role = 'default'
           order by r.customer_id, r.dc_id, r.route_role, r.priority`,
        )
        const lookbackDays = await getParameterNumber(client, 'demand_consumption_lookback_days', 30)
        const consumptionRates = new Map<string, number>()
        for (const inventory of inventories.rows) {
          consumptionRates.set(
            `${inventory.warehouseId}::${inventory.productId}`,
            await getConsumptionRate(client, inventory.warehouseId, inventory.productId, lookbackDays, runDate),
          )
        }

        const result = calculateAllocationPlan({
          today: runDate,
          params: await getAlertParams(client),
          demands: customerPlanDemands.map((row): DemandInput => ({
            id: row.source_demand_id,
            customerId: row.customer_id,
            dcId: row.dc_id,
            productId: row.product_id,
            demandDate: row.demand_date,
            quantityTon: toNumber(row.quantity_ton),
            safetyStockRatio: toNumber(row.safety_stock_ratio ?? 0),
          })),
          inventories: inventories.rows.map((row) => ({
            ...row,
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
            expectedAvailableDate: dateOnly(row.expectedAvailableDate),
            quantityTon: toNumber(row.quantity_ton),
          })),
          routes: routes.rows,
          consumptionRates,
        })

        for (const allocation of result.allocations) {
          await client.query(
          `insert into allocations
            (id, calculation_run_id, demand_id, customer_id, dc_id, product_id, source_type, source_id,
             source_warehouse_id, target_dc_id, required_date, available_date, allocated_qty_ton)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            createId('ALLOC'),
            runId,
            allocation.demandId,
            allocation.customerId,
            allocation.dcId,
            allocation.productId,
            allocation.sourceType,
            allocation.sourceId,
            allocation.sourceWarehouseId,
            allocation.dcId,
            allocation.requiredDate,
            allocation.availableDate,
            toFixedTon(allocation.allocatedQtyTon),
          ],
        )
      }

        for (const shortage of result.shortages) {
          await client.query(
          `insert into shortages
            (id, calculation_run_id, demand_id, customer_id, dc_id, product_id, demand_date,
             required_qty_ton, allocated_qty_ton, shortage_qty_ton, affected_warehouse_id,
             reason, risk_level, suggested_action)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            createId('SHORT'),
            runId,
            shortage.demandId,
            shortage.customerId,
            shortage.dcId,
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
            (id, calculation_run_id, alert_type, risk_level, customer_id, dc_id, product_id,
             affected_qty_ton, affected_date, reason, suggested_action)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            createId('ALERT'),
            runId,
            alert.alertType,
            alert.riskLevel,
            alert.customerId,
            alert.dcId,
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
              (id, calculation_run_id, demand_id, customer_id, dc_id, warehouse_id, product_id,
               period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'auto','open')
             on conflict (customer_id, dc_id, warehouse_id, product_id, period_start)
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
              requirement.dcId,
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

      response.json(payload)
    } catch (error) {
      next(error)
    }
  })

  router.get('/allocations', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query('select * from allocations order by required_date')
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.get('/shortages', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query('select * from shortages order by demand_date')
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.get('/alerts', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query('select * from alerts order by created_at desc')
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  return router
}
