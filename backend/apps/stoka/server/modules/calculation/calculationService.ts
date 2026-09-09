import { createId } from '../../shared/ids.js'
import { toFixedTon } from '../../shared/numbers.js'
import { isDateOnly, stokaBusinessDate } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import {
  DEFAULT_PLAN_MODEL,
  PLAN_MODELS,
  type PlanModel,
} from '../customerPlan/customerPlanService.js'
import { runWithoutPersonalPlanView } from '../customerPlan/personalPlanView.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { refreshCoveragePeriodCells } from '../coverage/coverageService.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import {
  calculateProjectionForModel,
  inventoryBaselineIssueReason,
  loadCalculationProjectionInputs,
} from './readOnlyCalculation.js'

type RunCalculationOptions = {
  actorId?: string | null
  trigger: 'manual' | 'automatic'
  today?: unknown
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
  if (value === undefined || value === null || value === '') return stokaBusinessDate()
  if (!isDateOnly(value)) {
    badRequest('计算日期必须是有效的 YYYY-MM-DD 日期')
  }
  return value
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

async function runCalculationWithoutPersonalView(pool: Queryable, options: RunCalculationOptions) {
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

    const projectionInputs = await loadCalculationProjectionInputs(client, runDate)
    const {
      hasCurrentShipmentSnapshot,
      invalidCustomerOrders,
      invalidCustomerPlanSplits,
      inventoryBaselineIssues,
      unknownTransitBuckets,
    } = projectionInputs
    const resultsByModel = new Map<PlanModel, ReturnType<typeof calculateProjectionForModel>['result']>()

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
      if (unknownTransitBuckets.length) {
        for (const bucket of unknownTransitBuckets) {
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
              hasCurrentShipmentSnapshot ? '当前在途快照未包含该 SKU，无法完整计算库存预测' : '缺少当前在途快照，无法完整计算库存预测',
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
            invalid.split_qty_ton,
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

      const { result } = calculateProjectionForModel(projectionInputs, planModel)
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

/** Formal calculation is shared state and must never inherit a request-local preview. */
export function runCalculation(pool: Queryable, options: RunCalculationOptions) {
  return runWithoutPersonalPlanView(() => runCalculationWithoutPersonalView(pool, options))
}
