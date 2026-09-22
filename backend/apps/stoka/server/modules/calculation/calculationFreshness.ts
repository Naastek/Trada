import { feishuShipmentSnapshotsSql } from '../feishuSheets/feishuSourceSql.js'
import { createHash } from 'node:crypto'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import type { RequestHandler } from 'express'
import { isDateOnly } from '../../shared/dates.js'
import { HttpError, notFound } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'

// Read-model version only: historical rows and snapshots are never rewritten on read.
export const PLAN_CALCULATION_SEMANTICS = 'published-plan-view-v7'
export const STALE_CALCULATION_MESSAGE = '数据来源或计算口径已更新，请同步飞书后重新计算。'

export async function currentSourceFingerprint(pool: Queryable): Promise<string> {
  const keys = await loadCurrentFeishuSourceKeys(pool)
  const stock = await pool.query('select last_snapshot_id, source_url, revision from feishu_inventory_settings order by id')
  const demand = await pool.query('select field_mapping_json, last_sync_at from feishu_bitable_settings order by id')
  const publication = await pool.query('select version, revision, source_key from plan_amplification_publications where id = 1')
  const delays = await pool.query(`select line.id, line.delay_days from shipment_schedule_lines line
    join ${feishuShipmentSnapshotsSql()} snapshot on snapshot.id = line.snapshot_id
    where line.delay_days <> 0 order by line.id`)
  return createHash('sha256').update(JSON.stringify({ keys, stock: stock.rows, demand: demand.rows, publication: publication.rows, ...(delays.rows.length ? { delays: delays.rows } : {}) })).digest('hex')
}

function recordedRunDate(value: unknown) {
  if (!value || typeof value !== 'object' || !('runDate' in value)) return null
  const runDate = value.runDate
  return typeof runDate === 'string' && isDateOnly(runDate) ? runDate : null
}

export function calculationRunFreshness(
  run: { id: string; created_at: unknown; summary_json: unknown } | undefined,
  auditedRunDate?: unknown,
) {
  const summary = run?.summary_json
  const semantics = summary && typeof summary === 'object' && 'planCalculationSemantics' in summary
    ? summary.planCalculationSemantics : null
  const status: 'missing' | 'current' | 'stale' = !run ? 'missing'
    : semantics === PLAN_CALCULATION_SEMANTICS ? 'current' : 'stale'
  return {
    status,
    calculationRunId: run?.id ?? null,
    asOf: run?.created_at ?? null,
    runDate: recordedRunDate(summary) ?? (typeof auditedRunDate === 'string' && isDateOnly(auditedRunDate) ? auditedRunDate : null),
    message: status === 'stale' ? STALE_CALCULATION_MESSAGE : null,
  }
}

async function getAuditedRunDate(pool: Queryable, calculationRunId: string) {
  const result = await pool.query<{ new_value: unknown }>(
    `select new_value
     from operation_logs
     where action_type = 'run'
       and object_type = 'calculation_run'
       and object_id = $1
     order by created_at desc, id desc
     limit 1`,
    [calculationRunId],
  )
  return recordedRunDate(result.rows[0]?.new_value)
}

export async function getCalculationFreshness(pool: Queryable, runId?: string) {
  const result = await pool.query<{ id: string; created_at: unknown; summary_json: Record<string, unknown> | null }>(
    runId ? 'select id, created_at, summary_json from calculation_runs where id = $1'
      : 'select id, created_at, summary_json from calculation_runs order by created_at desc, id desc limit 1',
    runId ? [runId] : [],
  )
  const run = result.rows[0]
  if (runId && !run) notFound('计算批次不存在')
  const freshness = calculationRunFreshness(run)
  if (freshness.status === 'current' && run?.summary_json?.sourceFingerprint !== await currentSourceFingerprint(pool)) {
    return { ...freshness, status: 'stale' as const, message: STALE_CALCULATION_MESSAGE }
  }
  if (freshness.status !== 'current' || freshness.runDate || !freshness.calculationRunId) return freshness
  return calculationRunFreshness(run, await getAuditedRunDate(pool, freshness.calculationRunId))
}

export async function assertCurrentCalculation(pool: Queryable, runId?: string) {
  const freshness = await getCalculationFreshness(pool, runId)
  if (freshness.status === 'stale') {
    throw new HttpError(409, STALE_CALCULATION_MESSAGE, {
      code: 'STOKA_CALCULATION_STALE', calculationFreshness: freshness,
    })
  }
  return freshness
}

export const requireCurrentCalculation: RequestHandler = async (request, _response, next) => {
  try {
    await assertCurrentCalculation(request.pool)
    next()
  } catch (error) {
    next(error)
  }
}
