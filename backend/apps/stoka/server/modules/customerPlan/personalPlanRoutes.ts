import { HttpError, notFound } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { assertCanAccessCustomer, requireAnyPermission, requireAuth } from '../auth/permissions.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { parsePlanAmplificationChanges } from './planAmplificationService.js'
import { personalPlanViewStore } from './personalPlanView.js'

export function createPersonalPlanRoutes() {
  const router = createMutationAwareRouter()
  router.post('/plan-amplifications/scenarios', requireAuth, requireAnyPermission(
    'entry.demands.read', 'workbench.full_matrix.read', 'workbench.sku_timeline.read',
  ), async (request, response, next) => {
    try {
      const changes = parsePlanAmplificationChanges(request.body?.items)
      const { plans: currentPlanSource } = await loadCurrentFeishuSourceKeys(request.pool)
      const placeholders = changes.map((_, index) => `$${index + 1}`).join(', ')
      const result = await request.pool.query<{
        id: string
        customer_id: string
        amplification_revision: number
      }>(`select id, customer_id, amplification_revision
          from customer_plans
          where id in (${placeholders})
            and status = 'active'
            and source = $${changes.length + 1}
            and feishu_record_id is not null`,
      [...changes.map((change) => change.planId), currentPlanSource])
      const rows = new Map(result.rows.map((row) => [row.id, row]))
      for (const change of changes) {
        const row = rows.get(change.planId)
        if (!row) notFound('计划已失效或已从飞书删除，请刷新后重试')
        await assertCanAccessCustomer(request.pool, request.currentUser, row.customer_id)
        if (Number(row.amplification_revision) !== change.expectedRevision) {
          throw new HttpError(409, '计划已被其他人或飞书同步更新，请刷新后重新调整；本次未创建个人视图。', {
            code: 'STOKA_PLAN_AMPLIFICATION_CONFLICT', planId: change.planId,
          })
        }
      }
      const created = personalPlanViewStore.create({
        ownerId: request.currentUser!.id,
        sessionFingerprint: request.platformAuth?.sessionFingerprint ?? request.sessionID,
        planSource: currentPlanSource,
        expectedRevisions: new Map(changes.map((change) => [change.planId, change.expectedRevision])),
        amplificationOverrides: new Map(changes.map((change) => [change.planId, change.amplificationPct])),
      })
      response.setHeader('Cache-Control', 'no-store')
      response.status(201).json({
        viewToken: created.token,
        expiresAt: new Date(created.expiresAt).toISOString(),
        itemCount: changes.length,
      })
    } catch (error) { next(error) }
  })
  return router
}
