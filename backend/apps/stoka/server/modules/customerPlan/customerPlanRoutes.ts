import { badRequest, notFound } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import type { Queryable } from '../../shared/types.js'
import { assertCanAccessCustomer, getCustomerScope, requireAnyPermission, requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { normalizeBulkIds, requireAllowedPatch } from '../shared/bulkInput.js'
import { createXlsxUpload, requireUploadedXlsx, sendXlsx } from '../shared/xlsxImportTransport.js'
import {
  getForecastWarningsForCustomerPlan,
  getForecastWarningsForCustomerPlans,
} from '../warehouseInventory/warehouseInventoryService.js'
import { createCustomerPlan, listCustomerPlans, updateCustomerPlan } from './customerPlanService.js'
import { applyPlanAmplifications, parsePlanAmplificationChanges, previewPlanAmplification } from './planAmplificationService.js'
import {
  confirmCustomerPlanSplitTemplateImport,
  createCustomerPlanSplitTemplateWorkbook,
  deleteCustomerPlanSplitTemplate,
  listCustomerPlanSplitTemplates,
  previewCustomerPlanSplitTemplateImport,
} from './customerPlanTemplateService.js'

function queryCustomerId(value: unknown) {
  const customerId = String(value ?? '').trim()
  if (!customerId) badRequest('请选择客户')
  return customerId
}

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

async function withCustomerPlanForecast(
  request: Parameters<typeof withAutomaticCalculation>[0],
  mutation: (client: Queryable) => Promise<Awaited<ReturnType<typeof createCustomerPlan>>>,
) {
  return withAutomaticCalculation(
    request,
    async (client) => ({ row: await mutation(client) }),
    async (client, calculated) => ({
      ...calculated,
      forecastWarnings: await getForecastWarningsForCustomerPlan(client, calculated.row, {
        today: request.query.today,
      }),
    }),
  )
}

async function withCustomerPlanBulkForecast(
  request: Parameters<typeof withAutomaticCalculation>[0],
  mutation: (client: Queryable) => Promise<{ rows: Awaited<ReturnType<typeof createCustomerPlan>>[] } & Record<string, unknown>>,
) {
  return withAutomaticCalculation(
    request,
    mutation,
    async (client, calculated) => ({
      ...calculated,
      forecastWarnings: await getForecastWarningsForCustomerPlans(client, calculated.rows, {
        today: request.query.today,
      }),
    }),
  )
}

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

async function assertCurrentPlanCustomerScope(
  pool: Queryable,
  request: Parameters<typeof withAutomaticCalculation>[0],
  planId: string,
) {
  const result = await pool.query<{ customer_id: string }>(
    "select customer_id from customer_plans where id = $1 and status <> 'deleted' for update",
    [planId],
  )
  const customerId = result.rows[0]?.customer_id
  if (!customerId) notFound('客户计划不存在')
  await assertCanAccessCustomer(pool, request.currentUser, customerId)
}

async function assertTemplateCustomerScope(
  pool: Queryable,
  request: Parameters<typeof withAutomaticCalculation>[0],
  templateId: string,
) {
  const result = await pool.query<{ customer_id: string }>(
    'select customer_id from customer_plan_split_templates where id = $1 for update',
    [templateId],
  )
  const customerId = result.rows[0]?.customer_id
  if (!customerId) notFound('分摊模板不存在')
  await assertCanAccessCustomer(pool, request.currentUser, customerId)
}

export function createCustomerPlanRoutes() {
  const router = createMutationAwareRouter()
  const upload = createXlsxUpload()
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
      response.json({ rows: await listCustomerPlans(request.pool, await customerScopedFilters(request)) })
    } catch (error) { next(error) }
  })

  router.patch('/plan-amplifications', ...writePlans, async (request, response, next) => {
    try {
      const changes = parsePlanAmplificationChanges(request.body?.items)
      response.json(await withAutomaticCalculation(request, (client) => applyPlanAmplifications(client, request.currentUser, changes)))
    } catch (error) { next(error) }
  })

  router.get('/customer-plans', requireAuth, readPlans, async (request, response, next) => {
    try {
      response.json({ rows: await listCustomerPlans(request.pool, await customerScopedFilters(request)) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plans', ...writePlans, async (request, response, next) => {
    try {
      response.status(201).json(await withCustomerPlanForecast(
        request,
        async (client) => {
          await assertCanAccessCustomer(client, request.currentUser, String(request.body?.customerId ?? ''))
          return createCustomerPlan(client, request.currentUser?.id, request.body ?? {})
        },
      ))
    } catch (error) {
      next(error)
    }
  })

  router.patch('/customer-plans/:id', ...writePlans, async (request, response, next) => {
    try {
      response.json(await withCustomerPlanForecast(
        request,
        async (client) => {
          await assertCurrentPlanCustomerScope(client, request, String(request.params.id))
          if (request.body?.customerId !== undefined) {
            await assertCanAccessCustomer(client, request.currentUser, String(request.body.customerId))
          }
          return updateCustomerPlan(
            client,
            request.currentUser?.id,
            String(request.params.id),
            request.body ?? {},
          )
        },
      ))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plans/bulk-update', ...writePlans, async (request, response, next) => {
    try {
      const ids = normalizeBulkIds(request.body?.ids, '请选择要修改的客户计划')
      const patch = requireAllowedPatch(
        request.body?.patch,
        ['planStartDate', 'planEndDate', 'planningBufferPct'],
        '请至少填写一项要修改的客户计划字段',
      )
      response.json(await withCustomerPlanBulkForecast(request, async (client) => {
        for (const id of ids) {
          await assertCurrentPlanCustomerScope(client, request, id)
        }
        const rows = []
        for (const id of ids) {
          rows.push(await updateCustomerPlan(client, request.currentUser?.id, id, patch))
        }
        return { updatedCount: rows.length, rows }
      }))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plans/bulk-delete', ...writePlans, (_request, response) => {
    response.status(410).json({ message: '请在飞书中删除计划，再同步计划与订单；此处不再提供删除。' })
  })

  router.get('/customer-plan-split-templates', requireAuth, readPlans, async (request, response, next) => {
    try {
      response.json({
        rows: await listCustomerPlanSplitTemplates(request.pool, await customerScopedFilters(request)),
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-plan-split-templates/template', ...writePlans, async (request, response, next) => {
    try {
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      const buffer = await createCustomerPlanSplitTemplateWorkbook(request.pool, customerId)
      sendXlsx(response, buffer, 'stoka-customer-plan-split-template.xlsx')
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plan-split-templates/import/preview', ...writePlans, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传客户计划分摊模板文件')
      if (!file) return
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      response.json(await previewCustomerPlanSplitTemplateImport(request.pool, customerId, file))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plan-split-templates/import/confirm', ...writePlans, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传客户计划分摊模板文件')
      if (!file) return
      const customerId = queryCustomerId(request.query.customerId)
      response.json(await withAutomaticCalculation(request, async (client) => {
        await assertCanAccessCustomer(client, request.currentUser, customerId)
        return confirmCustomerPlanSplitTemplateImport(client, request.currentUser?.id, customerId, file)
      }))
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-plan-split-templates/:id', ...writePlans, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => {
        await assertTemplateCustomerScope(client, request, String(request.params.id))
        return {
          row: await deleteCustomerPlanSplitTemplate(client, request.currentUser?.id, String(request.params.id)),
        }
      }))
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-plans/:id', ...writePlans, (_request, response) => {
    response.status(410).json({ message: '请在飞书中删除计划，再同步计划与订单；此处不再提供删除。' })
  })

  return router
}
