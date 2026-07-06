import { Router, type Response } from 'express'
import multer from 'multer'
import { badRequest } from '../../shared/errors.js'
import { assertCanAccessCustomer, getCustomerScope, requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { getForecastWarningsForCustomerPlan } from '../warehouseInventory/warehouseInventoryService.js'
import { createCustomerPlan, deleteCustomerPlan, listCustomerPlans, updateCustomerPlan } from './customerPlanService.js'
import {
  confirmCustomerPlanSplitTemplateImport,
  createCustomerPlanSplitTemplateWorkbook,
  deleteCustomerPlanSplitTemplate,
  listCustomerPlanSplitTemplates,
  previewCustomerPlanSplitTemplateImport,
} from './customerPlanTemplateService.js'

function sendXlsx(response: Response, buffer: Buffer, filename: string) {
  response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  response.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  response.setHeader('Content-Length', String(buffer.length))
  response.end(buffer)
}

function queryCustomerId(value: unknown) {
  const customerId = String(value ?? '').trim()
  if (!customerId) badRequest('请选择客户')
  return customerId
}

async function withCustomerPlanForecast(
  request: Parameters<typeof withAutomaticCalculation>[0],
  row: Awaited<ReturnType<typeof createCustomerPlan>>,
) {
  const calculated = await withAutomaticCalculation(request, { row })
  return {
    ...calculated,
    forecastWarnings: await getForecastWarningsForCustomerPlan(request.pool, row, {
      today: request.query.today,
    }),
  }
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

async function assertCurrentPlanCustomerScope(request: Parameters<typeof withAutomaticCalculation>[0], planId: string) {
  const result = await request.pool.query<{ customer_id: string }>(
    "select customer_id from customer_plans where id = $1 and status <> 'deleted'",
    [planId],
  )
  const customerId = result.rows[0]?.customer_id
  if (customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
  }
}

async function assertTemplateCustomerScope(request: Parameters<typeof withAutomaticCalculation>[0], templateId: string) {
  const result = await request.pool.query<{ customer_id: string }>(
    'select customer_id from customer_plan_split_templates where id = $1',
    [templateId],
  )
  const customerId = result.rows[0]?.customer_id
  if (customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
  }
}

export function createCustomerPlanRoutes() {
  const router = Router()
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })
  const readPlans = requirePermission('entry.demands.read')
  const writePlans = [requireAuth, requirePermission('entry.demands.write')]

  router.get('/customer-plans', requireAuth, readPlans, async (request, response, next) => {
    try {
      response.json({ rows: await listCustomerPlans(request.pool, await customerScopedFilters(request)) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plans', ...writePlans, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.body?.customerId ?? ''))
      const row = await createCustomerPlan(request.pool, request.currentUser?.id, request.body ?? {})
      response.status(201).json(await withCustomerPlanForecast(request, row))
    } catch (error) {
      next(error)
    }
  })

  router.patch('/customer-plans/:id', ...writePlans, async (request, response, next) => {
    try {
      await assertCurrentPlanCustomerScope(request, String(request.params.id))
      if (request.body?.customerId) {
        await assertCanAccessCustomer(request.pool, request.currentUser, String(request.body.customerId))
      }
      const row = await updateCustomerPlan(request.pool, request.currentUser?.id, String(request.params.id), request.body ?? {})
      response.json(await withCustomerPlanForecast(request, row))
    } catch (error) {
      next(error)
    }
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
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传客户计划分摊模板文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      response.json(await previewCustomerPlanSplitTemplateImport(request.pool, customerId, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plan-split-templates/import/confirm', ...writePlans, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传客户计划分摊模板文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      response.json(await confirmCustomerPlanSplitTemplateImport(request.pool, request.currentUser?.id, customerId, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-plan-split-templates/:id', ...writePlans, async (request, response, next) => {
    try {
      await assertTemplateCustomerScope(request, String(request.params.id))
      response.json({
        row: await deleteCustomerPlanSplitTemplate(request.pool, request.currentUser?.id, String(request.params.id)),
      })
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-plans/:id', ...writePlans, async (request, response, next) => {
    try {
      await assertCurrentPlanCustomerScope(request, String(request.params.id))
      response.json(await withAutomaticCalculation(request, {
        row: await deleteCustomerPlan(request.pool, request.currentUser?.id, String(request.params.id)),
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
