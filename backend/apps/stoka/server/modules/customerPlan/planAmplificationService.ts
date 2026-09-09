import { badRequest, HttpError, notFound } from '../../shared/errors.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { assertCanAccessCustomer } from '../auth/permissions.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { planAmplificationPercent } from '../shared/inputValidation.js'
import { assertPlanRevisionCanAdvance, listCustomerPlans } from './customerPlanService.js'

export type PlanAmplificationChange = {
  planId: string
  amplificationPct: string
  expectedRevision: number
}

export function parsePlanAmplificationChanges(value: unknown): PlanAmplificationChange[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) {
    badRequest('请选择 1–500 条要调整的计划')
  }
  const ids = new Set<string>()
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) badRequest('计划放大调整格式不正确')
    const item = entry as Record<string, unknown>
    if (Object.keys(item).some((key) => !['planId', 'amplificationPct', 'expectedRevision'].includes(key))) {
      badRequest('计划放大调整包含不支持的字段')
    }
    if (typeof item.planId !== 'string' || !item.planId.trim() || item.planId.trim() !== item.planId || item.planId.length > 128) {
      badRequest('计划标识不正确')
    }
    if (ids.has(item.planId)) badRequest('同一计划不能重复提交')
    ids.add(item.planId)
    if (typeof item.expectedRevision !== 'number' || !Number.isInteger(item.expectedRevision)
      || item.expectedRevision < 0 || item.expectedRevision >= 2_147_483_647) badRequest('计划版本不正确，请刷新后重试')
    return {
      planId: item.planId,
      amplificationPct: planAmplificationPercent(item.amplificationPct, '计划放大比例'),
      expectedRevision: item.expectedRevision,
    }
  }).sort((left, right) => left.planId.localeCompare(right.planId))
}

/**
 * Resolves the same virtual plan row used by the plan list, without mutating
 * the persisted amplification ratio or triggering an automatic calculation.
 */
export async function previewPlanAmplification(
  pool: Queryable,
  user: CurrentUser | undefined,
  change: PlanAmplificationChange,
) {
  const { plans: currentPlanSource } = await loadCurrentFeishuSourceKeys(pool)
  const result = await pool.query<{
    customer_id: string; amplification_revision: number
  }>(`select customer_id, amplification_revision
      from customer_plans
      where id = $1 and status = 'active' and source = $2 and feishu_record_id is not null`,
  [change.planId, currentPlanSource])
  const current = result.rows[0]
  if (!current) notFound('计划已失效或已从飞书删除，请刷新后重试')
  await assertCanAccessCustomer(pool, user, current.customer_id)
  assertPlanRevisionCanAdvance(Number(current.amplification_revision))
  if (Number(current.amplification_revision) !== change.expectedRevision) {
    throw new HttpError(409, '计划已被其他人或飞书同步更新，请刷新后重新调整；本次未应用任何修改。', {
      code: 'STOKA_PLAN_AMPLIFICATION_CONFLICT', planId: change.planId,
    })
  }
  const row = (await listCustomerPlans(pool, { planIds: [change.planId] }, {
    amplificationOverrides: new Map([[change.planId, change.amplificationPct]]),
  }))[0]
  if (!row || row.status !== 'active') notFound('计划已失效或已从飞书删除，请刷新后重试')
  await assertCanAccessCustomer(pool, user, row.customerId)
  if (row.amplificationRevision !== change.expectedRevision) {
    throw new HttpError(409, '计划已被其他人或飞书同步更新，请刷新后重新调整；本次未应用任何修改。', {
      code: 'STOKA_PLAN_AMPLIFICATION_CONFLICT', planId: change.planId,
    })
  }
  // The list reader makes several queries. Recheck the persisted plan after it
  // completes so a concurrent sync cannot turn a stale virtual row into a 200.
  const latestResult = await pool.query<{
    customer_id: string; status: string; amplification_revision: number
  }>(`select customer_id, status, amplification_revision
      from customer_plans
      where id = $1 and source = $2 and feishu_record_id is not null`,
  [change.planId, currentPlanSource])
  const latest = latestResult.rows[0]
  if (!latest || latest.status !== 'active') notFound('计划已失效或已从飞书删除，请刷新后重试')
  await assertCanAccessCustomer(pool, user, latest.customer_id)
  if (Number(latest.amplification_revision) !== change.expectedRevision) {
    throw new HttpError(409, '计划已被其他人或飞书同步更新，请刷新后重新调整；本次未应用任何修改。', {
      code: 'STOKA_PLAN_AMPLIFICATION_CONFLICT', planId: change.planId,
    })
  }
  return row
}

// Caller owns the same transaction as automatic calculation and response assembly.
export async function applyPlanAmplifications(client: Queryable, user: CurrentUser | undefined, changes: PlanAmplificationChange[]) {
  const { plans: currentPlanSource } = await loadCurrentFeishuSourceKeys(client)
  const locked = []
  for (const change of changes) {
    const result = await client.query<{
      customer_id: string; amplification_pct: string; amplification_revision: number
    }>(`select customer_id, amplification_pct, amplification_revision
        from customer_plans
        where id = $1 and status = 'active' and source = $2 and feishu_record_id is not null
        for update`, [change.planId, currentPlanSource])
    const row = result.rows[0]
    if (!row) notFound('计划已失效或已从飞书删除，请刷新后重试')
    await assertCanAccessCustomer(client, user, row.customer_id)
    assertPlanRevisionCanAdvance(Number(row.amplification_revision))
    if (Number(row.amplification_revision) !== change.expectedRevision) {
      throw new HttpError(409, '计划已被其他人或飞书同步更新，请刷新后重新调整；本次未应用任何修改。', {
        code: 'STOKA_PLAN_AMPLIFICATION_CONFLICT', planId: change.planId,
      })
    }
    locked.push({ change, row })
  }
  let updatedCount = 0
  for (const { change, row } of locked) {
    if (Number(row.amplification_pct) === Number(change.amplificationPct)) continue
    await client.query(`update customer_plans set amplification_pct = $2,
      amplification_revision = amplification_revision + 1, updated_at = now() where id = $1`, [change.planId, change.amplificationPct])
    await logOperation(client, {
      userId: user?.id, actionType: 'update', objectType: 'customer_plan', objectId: change.planId,
      oldValue: { amplificationPct: Number(row.amplification_pct).toFixed(2) },
      newValue: { amplificationPct: change.amplificationPct },
    })
    updatedCount += 1
  }
  const planIds = new Set(changes.map((change) => change.planId))
  const rows = (await listCustomerPlans(client, { planIds: [...planIds] }))
  return { rows, updatedCount }
}
