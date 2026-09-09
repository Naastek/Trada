import { badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'

/**
 * Keys from retired shipment, stock-reserve, and planning models.
 *
 * A migration removes persisted rows. Until then, this live boundary keeps
 * every retired key out of reads and writes, including old-backup restores.
 */
export const RETIRED_PARAMETER_KEYS = [
  'safety_stock_ratio',
  'planning_buffer_pct',
  'arrival_delay_days',
  'customs_inspection_days',
  'customs_days',
  'ciq_days',
  'port_to_warehouse_days',
  'shipment_delay_warn_days',
  'planning_horizon_days',
  'safety_stock_days',
  'shipment_delay_alert_days',
  'inspection_delay_days',
  'quota_period_granularity',
  'snapshot_retention_days',
  'production_days',
  'ocean_days',
  'use_business_days_for_clearance',
] as const
const retiredParameterKeySet = new Set<string>(RETIRED_PARAMETER_KEYS)

export function isRetiredParameterKey(key: string) {
  return retiredParameterKeySet.has(key)
}
const boundedDayParameterKeys = new Set([
  'alert_runway_warning_days',
  'alert_runway_critical_days',
  'overstock_dos_threshold_days',
  'risk_lead_p0_days',
  'risk_lead_p1_days',
  'risk_lead_p2_days',
  'demand_consumption_lookback_days',
])
const riskLeadKeys = ['risk_lead_p0_days', 'risk_lead_p1_days', 'risk_lead_p2_days'] as const
function validatedParameterValue(key: string, value: unknown) {
  const parsed = Number(value)
  if (boundedDayParameterKeys.has(key)) {
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
      badRequest('周期参数必须是 1-365 的整数')
    }
    return parsed
  }
  return value
}

async function assertParameterRelationships(pool: Queryable, key: string, nextValue: unknown) {
  if (![...riskLeadKeys, 'alert_runway_warning_days', 'alert_runway_critical_days'].includes(key)) return
  const result = await pool.query<{ key: string; value_json: unknown }>(
    `select key, value_json
     from parameters
     where key in (
       'risk_lead_p0_days',
       'risk_lead_p1_days',
       'risk_lead_p2_days',
       'alert_runway_warning_days',
       'alert_runway_critical_days'
     )`,
  )
  const values: Record<string, number> = {
    risk_lead_p0_days: 7,
    risk_lead_p1_days: 14,
    risk_lead_p2_days: 30,
    alert_runway_warning_days: 14,
    alert_runway_critical_days: 7,
    ...Object.fromEntries(result.rows.map((row) => [row.key, Number(row.value_json)])),
  }
  values[key] = Number(nextValue)
  if (values.risk_lead_p0_days >= values.risk_lead_p1_days || values.risk_lead_p1_days >= values.risk_lead_p2_days) {
    badRequest('风险提前天数必须满足 P0 < P1 < P2')
  }
  if (values.alert_runway_critical_days >= values.alert_runway_warning_days) {
    badRequest('库存见底紧急天数必须小于预警天数')
  }
}

export async function getParameterNumber(pool: Queryable, key: string, fallback: number): Promise<number> {
  if (isRetiredParameterKey(key)) {
    badRequest('参数已停用')
  }
  const result = await pool.query<{ value_json: unknown }>('select value_json from parameters where key = $1', [key])
  if (!result.rows[0]) return fallback
  return Number(result.rows[0].value_json)
}

export async function listParameters(pool: Queryable) {
  const result = await pool.query(`
    select *
    from parameters
    order by
      case category
        when 'time' then 1
        when 'inventory' then 2
        when 'alert' then 3
        else 4
      end,
      key
  `)
  return result.rows.filter((row) => !isRetiredParameterKey(String(row.key)))
}

export async function updateParameter(
  pool: Queryable,
  userId: string | undefined,
  key: string,
  value: unknown,
) {
  if (isRetiredParameterKey(key)) {
    badRequest('参数已停用')
  }
  const nextValue = validatedParameterValue(key, value)
  await assertParameterRelationships(pool, key, nextValue)
  const old = await pool.query('select * from parameters where key = $1', [key])
  const result = await pool.query(
    `update parameters set value_json = $2, updated_at = now() where key = $1 returning *`,
    [key, JSON.stringify(nextValue)],
  )
  if (!result.rows[0]) {
    badRequest('参数不存在')
  }
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'parameter',
    objectId: key,
    oldValue: old.rows[0] ?? null,
    newValue: result.rows[0] ?? null,
  })
  return result.rows[0]
}
