import { acknowledgePlanPublication, getPlanPublication, parsePublicationVersion, publishPlanAmplifications } from './planPublicationService.js'
import { badRequest } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { sendConditionalJson } from '../../shared/conditionalJson.js'
import { assertCanAccessCustomer, getCustomerScope, requireAnyPermission, requireAuth, requirePermission } from '../auth/permissions.js'
import { runCalculation } from '../calculation/calculationService.js'
import { withTransaction, withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { listCustomerPlans } from './customerPlanService.js'
import { parsePlanAmplificationChanges, previewPlanAmplification } from './planAmplificationService.js'

function previewPlanAmplificationChange(planId: unknown, query: Record<string, unknown>) {
  const revisionText = query.expectedRevision
  if (typeof revisionText !== 'string' || !/^(0|[1-9]\d*)$/.test(revisionText)) {
    badRequest('计划版本不正确，请刷新后重试')
  }
  const expectedRevision = Number(revisionText)
  if (!Number.isSafeInteger(expectedRevision)) badRequest('计划版本不正确，请刷新后重试')
  const amplificationPct = query.amplificationPct
  if (typeof amplificationPct !== 'string') badRequest('计划放大比例不正确')
  return parsePlanAmplificationChanges([{ planId, amplificationPct, expectedRevision }])[0]!
}

const retiredCustomerPlanMutationMessage = '客户计划仅以当前飞书多维表格为准；手工新增、编辑、批量编辑和旧导入接口均已退役'

async function customerScopedFilters(request: Parameters<typeof withAutomaticCalculation>[0]) {
  const filters: Record<string, unknown> = { ...request.query }
  if (filters.customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, String(filters.customerId))
  }
  if (request.currentUser) {
    const scope = await getCustomerScope(request.pool, request.currentUser)
    if (scope.restricted) {
      filters.customerIds = scope.customerIds
    }
  }
  return filters
}

export function createCustomerPlanRoutes() {
  const router = createMutationAwareRouter()
  const readPlans = requirePermission('entry.demands.read')
  const writePlans = [requireAuth, requirePermission('entry.demands.write')]

  router.get('/plan-amplifications/:planId/preview', requireAuth, requireAnyPermission(
    'entry.demands.read', 'workbench.full_matrix.read', 'workbench.sku_timeline.read',
  ), async (request, response, next) => {
    try {
      const change = previewPlanAmplificationChange(request.params.planId, request.query)
      response.json({ row: await previewPlanAmplification(request.pool, request.currentUser, change) })
    } catch (error) { next(error) }
  })

  router.get('/plan-amplifications', requireAuth, requireAnyPermission(
    'entry.demands.read', 'workbench.full_matrix.read', 'workbench.sku_timeline.read',
  ), async (request, response, next) => {
    try {
      sendConditionalJson(request, response, { rows: await listCustomerPlans(request.pool, await customerScopedFilters(request)) }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) { next(error) }
  })

  router.get('/plan-amplifications/publication', requireAuth, async (request, response, next) => {
    try { response.json(await getPlanPublication(request.pool, request.currentUser!)) } catch (error) { next(error) }
  })
  router.post('/plan-amplifications/publication/ack', requireAuth, async (request, response, next) => {
    try { response.json(await withTransaction(request.pool, (client) => acknowledgePlanPublication(client, request.currentUser!, request.body?.revision))) } catch (error) { next(error) }
  })
  router.post('/plan-amplifications/publish', ...writePlans, async (request, response, next) => {
    try {
      const changes = parsePlanAmplificationChanges(request.body?.items)
      const expectedVersion = parsePublicationVersion(request.body?.expectedVersion)
      response.json(await withTransaction(request.pool, async (client) => {
        const result = await publishPlanAmplifications(client, request.currentUser!, changes, expectedVersion)
        if (result.updatedCount === 0) return { ...result, ...await getPlanPublication(client, request.currentUser!) }
        const calculation = await runCalculation(client, { actorId: request.currentUser?.id ?? null, trigger: 'automatic' })
        return { ...result, ...await getPlanPublication(client, request.currentUser!), calculation: { calculationRunId: calculation.calculationRunId } }
      }))
    } catch (error) { next(error) }
  })
  // Old clients must not silently publish a supposedly personal edit.
  router.patch('/plan-amplifications', ...writePlans, (_request, response) => {
    response.status(410).json({ code: 'STOKA_PLAN_PUBLICATION_REQUIRED', message: '个人计划放大请在当前页面应用；全员设置请使用推送给所有人。' })
  })

  router.get('/customer-plans', requireAuth, readPlans, async (request, response, next) => {
    try {
      response.json({ rows: await listCustomerPlans(request.pool, await customerScopedFilters(request)) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plans', ...writePlans, (_request, response) => {
    response.status(410).json({ message: retiredCustomerPlanMutationMessage })
  })

  router.patch('/customer-plans/:id', ...writePlans, (_request, response) => {
    response.status(410).json({ message: retiredCustomerPlanMutationMessage })
  })

  router.post('/customer-plans/bulk-update', ...writePlans, (_request, response) => {
    response.status(410).json({ message: retiredCustomerPlanMutationMessage })
  })

  router.post('/customer-plans/bulk-delete', ...writePlans, (_request, response) => {
    response.status(410).json({ message: '请在飞书中删除计划，再同步计划与订单；此处不再提供删除。' })
  })

  const retiredSplitTemplateMessage = '客户计划分摊模板及 Excel 导入已退役；请在飞书多维表格中维护每条计划的港口大仓'
  router.get('/customer-plan-split-templates', requireAuth, readPlans, (_request, response) => {
    response.status(410).json({ message: retiredSplitTemplateMessage })
  })

  router.get('/customer-plan-split-templates/template', ...writePlans, (_request, response) => {
    response.status(410).json({ message: retiredSplitTemplateMessage })
  })

  router.post('/customer-plan-split-templates/import/preview', ...writePlans, (_request, response) => {
    response.status(410).json({ message: retiredSplitTemplateMessage })
  })

  router.post('/customer-plan-split-templates/import/confirm', ...writePlans, (_request, response) => {
    response.status(410).json({ message: retiredSplitTemplateMessage })
  })

  router.delete('/customer-plan-split-templates/:id', ...writePlans, (_request, response) => {
    response.status(410).json({ message: retiredSplitTemplateMessage })
  })

  router.delete('/customer-plans/:id', ...writePlans, (_request, response) => {
    response.status(410).json({ message: retiredCustomerPlanMutationMessage })
  })

  return router
}
