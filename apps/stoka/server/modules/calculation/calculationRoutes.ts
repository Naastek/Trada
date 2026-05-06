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
import { logOperation } from '../operationLog/operationLogService'
import { createPlanSnapshot } from '../snapshots/snapshotService'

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

async function getParameterText(pool: Queryable, key: string, fallback: string): Promise<string> {
  const result = await pool.query<{ value_json: unknown }>('select value_json from parameters where key = $1', [key])
  const value = result.rows[0]?.value_json
  return typeof value === 'string' ? value : fallback
}

async function getAlertParams(pool: Queryable): Promise<AlertParams> {
  const quotaPeriodGranularity = await getParameterText(pool, 'quota_period_granularity', 'week')
  return {
    p0LeadDays: await getParameterNumber(pool, 'risk_lead_p0_days', 7),
    p1LeadDays: await getParameterNumber(pool, 'risk_lead_p1_days', 14),
    p2LeadDays: await getParameterNumber(pool, 'risk_lead_p2_days', 30),
    runwayWarningDays: await getParameterNumber(pool, 'alert_runway_warning_days', 14),
    runwayCriticalDays: await getParameterNumber(pool, 'alert_runway_critical_days', 7),
    overstockDosThresholdDays: await getParameterNumber(pool, 'overstock_dos_threshold_days', 60),
    shipmentDelayWarnDays: await getParameterNumber(pool, 'shipment_delay_warn_days', 5),
    quotaPeriodGranularity: quotaPeriodGranularity === 'month' ? 'month' : 'week',
  }
}

function csvCell(value: unknown): string {
  const text = String(value ?? '')
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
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
            sourceTier: row.source_tier,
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

        for (const quota of result.quotaSuggestions) {
          await client.query(
            `insert into dc_warehouse_quotas
              (id, calculation_run_id, demand_id, customer_id, dc_id, warehouse_id, product_id,
               period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'auto','open')
             on conflict (customer_id, dc_id, warehouse_id, product_id, period_start)
             do update set
               calculation_run_id = excluded.calculation_run_id,
               demand_id = excluded.demand_id,
               period_end = excluded.period_end,
               required_qty_ton = case
                 when dc_warehouse_quotas.source = 'manual' or dc_warehouse_quotas.status = 'locked'
                   then dc_warehouse_quotas.required_qty_ton
                 else excluded.required_qty_ton
               end,
               reserved_qty_ton = excluded.reserved_qty_ton,
               shortage_qty_ton = case
                 when dc_warehouse_quotas.source = 'manual' or dc_warehouse_quotas.status = 'locked'
                   then greatest(dc_warehouse_quotas.required_qty_ton - excluded.reserved_qty_ton, 0)
                 else excluded.shortage_qty_ton
               end,
               source = case
                 when dc_warehouse_quotas.source = 'manual' or dc_warehouse_quotas.status = 'locked'
                   then dc_warehouse_quotas.source
                 else 'auto'
               end,
               status = case
                 when dc_warehouse_quotas.source = 'manual' or dc_warehouse_quotas.status = 'locked'
                   then dc_warehouse_quotas.status
                 else 'open'
               end,
               updated_at = now()`,
            [
              createId('QUOTA'),
              runId,
              null,
              quota.customerId,
              quota.dcId,
              quota.warehouseId,
              quota.productId,
              quota.periodStart,
              quota.periodEnd,
              toFixedTon(quota.requiredQtyTon),
              toFixedTon(quota.reservedQtyTon),
              toFixedTon(quota.shortageQtyTon),
            ],
          )
        }

        const snapshot = await createPlanSnapshot(client, runId, runDate)
        return { calculationRunId: runId, snapshot, result }
      })

      response.json(payload)
    } catch (error) {
      next(error)
    }
  })

  router.get('/calculation/result', requireAuth, async (request, response, next) => {
    try {
      const filters: string[] = []
      const values: string[] = []
      const addFilter = (column: string, value: unknown) => {
        if (typeof value !== 'string' || value.length === 0) return
        values.push(value)
        filters.push(`${column} = $${values.length}`)
      }
      addFilter('s.demand_date', request.query.date)
      addFilter('s.customer_id', request.query.customerId)
      addFilter('s.dc_id', request.query.dcId)
      addFilter('s.product_id', request.query.productId)
      const whereClause = filters.length > 0 ? `where ${filters.join(' and ')}` : ''
      const result = await request.pool.query(
        `select s.demand_id as "demandId", c.customer_name as "customerName", dc.dc_name as "dcName",
                p.product_name as "productName", s.demand_date as "demandDate",
                s.required_qty_ton as "requiredQtyTon", s.allocated_qty_ton as "allocatedQtyTon",
                s.shortage_qty_ton as "shortageQtyTon", s.risk_level as "riskLevel",
                s.reason, s.suggested_action as "suggestedAction"
         from shortages s
         join customers c on c.id = s.customer_id
         join customer_dcs dc on dc.id = s.dc_id
         join products p on p.id = s.product_id
         ${whereClause}
         order by s.demand_date, c.customer_name, dc.dc_name, p.product_name`,
        values,
      )
      response.json({
        rows: result.rows.map((row) => ({
          ...row,
          demandDate: dateOnly(row.demandDate),
          requiredQtyTon: toFixedTon(toNumber(row.requiredQtyTon)),
          allocatedQtyTon: toFixedTon(toNumber(row.allocatedQtyTon)),
          shortageQtyTon: toFixedTon(toNumber(row.shortageQtyTon)),
        })),
      })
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

  router.get('/quotas', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select q.*, c.customer_name, dc.dc_name, w.warehouse_name, p.product_name
         from dc_warehouse_quotas q
         join customers c on c.id = q.customer_id
         join customer_dcs dc on dc.id = q.dc_id
         join warehouses w on w.id = q.warehouse_id
         join products p on p.id = q.product_id
         order by q.period_start, c.customer_name, dc.dc_name, w.warehouse_name, p.product_name`,
      )
      response.json({ rows: result.rows.map((row) => ({
        ...row,
        period_start: dateOnly(row.period_start),
        period_end: dateOnly(row.period_end),
      })) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/quotas/:id/lock', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `update dc_warehouse_quotas
         set source = 'manual', status = 'locked', updated_at = now()
         where id = $1
         returning *`,
        [String(request.params.id)],
      )
      if (result.rowCount === 0) {
        response.status(404).json({ message: '仓库额度不存在' })
        return
      }
      await logOperation(request.pool, {
        userId: request.currentUser?.id,
        actionType: 'quota_lock',
        objectType: 'dc_warehouse_quota',
        objectId: String(request.params.id),
        newValue: result.rows[0],
      })
      response.json({ row: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })

  router.post('/quotas/:id/unlock', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `update dc_warehouse_quotas
         set source = 'auto', status = 'open', updated_at = now()
         where id = $1
         returning *`,
        [String(request.params.id)],
      )
      if (result.rowCount === 0) {
        response.status(404).json({ message: '仓库额度不存在' })
        return
      }
      await logOperation(request.pool, {
        userId: request.currentUser?.id,
        actionType: 'quota_unlock',
        objectType: 'dc_warehouse_quota',
        objectId: String(request.params.id),
        newValue: result.rows[0],
      })
      response.json({ row: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })

  router.get('/quotas/export.csv', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select q.period_start, q.period_end, c.customer_name, dc.dc_name, w.warehouse_name, p.product_name,
                q.required_qty_ton, q.reserved_qty_ton, q.shortage_qty_ton, q.source, q.status
         from dc_warehouse_quotas q
         join customers c on c.id = q.customer_id
         join customer_dcs dc on dc.id = q.dc_id
         join warehouses w on w.id = q.warehouse_id
         join products p on p.id = q.product_id
         order by q.period_start, c.customer_name, dc.dc_name, w.warehouse_name, p.product_name`,
      )
      const header = ['period_start', 'period_end', 'customer', 'dc', 'warehouse', 'product', 'required_qty_ton', 'reserved_qty_ton', 'shortage_qty_ton', 'source', 'status']
      const lines = [
        header.join(','),
        ...result.rows.map((row) => [
          dateOnly(row.period_start),
          dateOnly(row.period_end),
          row.customer_name,
          row.dc_name,
          row.warehouse_name,
          row.product_name,
          row.required_qty_ton,
          row.reserved_qty_ton,
          row.shortage_qty_ton,
          row.source,
          row.status,
        ].map(csvCell).join(',')),
      ]
      response.setHeader('content-type', 'text/csv; charset=utf-8')
      response.send(lines.join('\n'))
    } catch (error) {
      next(error)
    }
  })

  return router
}
