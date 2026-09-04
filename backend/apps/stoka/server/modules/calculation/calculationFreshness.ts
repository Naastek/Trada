import type { RequestHandler } from 'express'
import { HttpError, notFound } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'

// Read-model version only: historical rows and snapshots are never rewritten on read.
export const PLAN_CALCULATION_SEMANTICS = 'shared-plan-amplification-v2'
export const STALE_CALCULATION_MESSAGE = '计划计算口径已更新，历史计算结果已暂停展示，请重新计算。'

export function calculationRunFreshness(run: { id: string; created_at: unknown; summary_json: unknown } | undefined) {
  const summary = run?.summary_json
  const semantics = summary && typeof summary === 'object' && 'planCalculationSemantics' in summary
    ? summary.planCalculationSemantics : null
  const status: 'missing' | 'current' | 'stale' = !run ? 'missing'
    : semantics === PLAN_CALCULATION_SEMANTICS ? 'current' : 'stale'
  return {
    status,
    calculationRunId: run?.id ?? null,
    asOf: run?.created_at ?? null,
    message: status === 'stale' ? STALE_CALCULATION_MESSAGE : null,
  }
}

export async function getCalculationFreshness(pool: Queryable, runId?: string) {
  const result = await pool.query<{ id: string; created_at: unknown; summary_json: Record<string, unknown> | null }>(
    runId ? 'select id, created_at, summary_json from calculation_runs where id = $1'
      : 'select id, created_at, summary_json from calculation_runs order by created_at desc, id desc limit 1',
    runId ? [runId] : [],
  )
  const run = result.rows[0]
  if (runId && !run) notFound('计算批次不存在')
  return calculationRunFreshness(run)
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
