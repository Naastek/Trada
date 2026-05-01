import { Router } from 'express'
import { createId } from '../../shared/ids'
import { toFixedTon, toNumber } from '../../shared/numbers'
import { today } from '../../shared/dates'
import { requireAuth, requireRole } from '../auth/permissions'
import { calculateAllocationPlan } from './calculationEngine'
import type { DemandInput, InventoryInput, RouteInput, ShipmentInput } from './calculationTypes'
import type { Queryable, TransactionCapable } from '../../shared/types'

function dateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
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

export function createCalculationRoutes() {
  const router = Router()

  router.post('/calculation/run', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      const payload = await withTransaction(request.pool, async (client) => {
        const runId = createId('RUN')
        await client.query('insert into calculation_runs (id, triggered_by) values ($1, $2)', [
          runId,
          request.currentUser?.id ?? null,
        ])
        await client.query('delete from allocations')
        await client.query('delete from shortages')
        await client.query(
          "delete from alerts where alert_type in ('current_shortage', 'future_shortage', 'master_data_missing', 'master_data_invalid')",
        )

        const invalidDemands = await client.query<{
          id: string
          customer_id: string
          dc_id: string
          product_id: string
          demand_date: unknown
          quantity_ton: string
          invalid_reason: string
        }>(
          `select d.id, d.customer_id, d.dc_id, d.product_id, d.demand_date, d.quantity_ton,
                  case
                    when c.id is null then '客户已停用'
                    when p.id is null then '产品已停用'
                    when dc.id is null then '客户 DC 归属不匹配'
                    when pcb.id is null then '客户未绑定该产品'
                    else '主数据异常'
                  end as invalid_reason
           from demand_plans d
           left join customers c
             on c.id = d.customer_id and c.status = 'active'
           left join products p
             on p.id = d.product_id and p.status = 'active'
           left join customer_dcs dc
             on dc.id = d.dc_id and dc.customer_id = d.customer_id and dc.status = 'active'
           left join product_customer_bindings pcb
             on pcb.customer_id = d.customer_id and pcb.product_id = d.product_id and pcb.status = 'active'
           where d.status = 'confirmed'
             and (c.id is null or p.id is null or dc.id is null or pcb.id is null)`,
        )
        for (const invalid of invalidDemands.rows) {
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
              invalid.quantity_ton,
              dateOnly(invalid.demand_date),
              invalid.invalid_reason,
              '修正客户 DC 或产品客户绑定后重新计算',
            ],
          )
        }

        const demands = await client.query<DemandInput & { quantity_ton: string; demandDate: unknown }>(
          `select d.id, d.customer_id as "customerId", d.dc_id as "dcId", d.product_id as "productId",
                  d.demand_type as "demandType", d.demand_date as "demandDate", d.quantity_ton,
                  dc.safety_stock_ratio as "safetyStockRatio"
           from demand_plans d
           join customers c
             on c.id = d.customer_id and c.status = 'active'
           join customer_dcs dc
             on dc.id = d.dc_id and dc.customer_id = d.customer_id and dc.status = 'active'
           join products p
             on p.id = d.product_id and p.status = 'active'
           join product_customer_bindings pcb
             on pcb.customer_id = d.customer_id and pcb.product_id = d.product_id and pcb.status = 'active'
           where d.status = 'confirmed'`,
        )
        const inventories = await client.query<InventoryInput & { available_qty_ton: string }>(
          `select i.id, i.warehouse_id as "warehouseId", i.product_id as "productId", i.available_qty_ton
           from inventories i
           join products p on p.id = i.product_id and p.status = 'active'
           join warehouses w on w.id = i.warehouse_id and w.status = 'active'
           where i.status = 'normal'`,
        )
        const shipments = await client.query<ShipmentInput & { quantity_ton: string; expectedAvailableDate: unknown }>(
          `select s.id, s.target_warehouse_id as "warehouseId", s.product_id as "productId",
                  s.quantity_ton, s.expected_available_date as "expectedAvailableDate"
           from shipments s
           join products p on p.id = s.product_id and p.status = 'active'
           join warehouses w on w.id = s.target_warehouse_id and w.status = 'active'
           where s.status <> 'cancelled'`,
        )
        const routes = await client.query<RouteInput>(
          `select r.customer_id as "customerId", r.dc_id as "dcId", r.warehouse_id as "warehouseId",
                  r.route_role as "routeRole", r.priority, r.transport_days as "transportDays"
           from customer_dc_warehouse_routes r
           join customers c on c.id = r.customer_id and c.status = 'active'
           join customer_dcs dc on dc.id = r.dc_id and dc.customer_id = r.customer_id and dc.status = 'active'
           join warehouses w on w.id = r.warehouse_id and w.status = 'active'
           where r.status = 'active' and r.route_role = 'default'
           order by r.customer_id, r.dc_id, r.route_role, r.priority`,
        )

        const result = calculateAllocationPlan({
          today: today(),
          demands: demands.rows.map((row) => ({
            ...row,
            demandDate: dateOnly(row.demandDate),
            quantityTon: toNumber(row.quantity_ton),
            safetyStockRatio: toNumber(row.safetyStockRatio),
          })),
          inventories: inventories.rows.map((row) => ({ ...row, availableQtyTon: toNumber(row.available_qty_ton) })),
          shipments: shipments.rows.map((row) => ({
            ...row,
            expectedAvailableDate: dateOnly(row.expectedAvailableDate),
            quantityTon: toNumber(row.quantity_ton),
          })),
          routes: routes.rows,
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

        return { calculationRunId: runId, result }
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

  return router
}
