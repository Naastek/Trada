import { Router, type Response } from 'express'
import multer from 'multer'
import { badRequest } from '../../shared/errors.js'
import { requireAuth, requireRole } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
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

export function createCustomerPlanRoutes() {
  const router = Router()
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })
  const manage = [requireAuth, requireRole('admin', 'planner')]

  router.get('/customer-plans', requireAuth, async (request, response, next) => {
    try {
      response.json({ rows: await listCustomerPlans(request.pool, request.query as Record<string, unknown>) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plans', ...manage, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, {
        row: await createCustomerPlan(request.pool, request.currentUser?.id, request.body ?? {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  router.patch('/customer-plans/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, {
        row: await updateCustomerPlan(request.pool, request.currentUser?.id, String(request.params.id), request.body ?? {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-plan-split-templates', requireAuth, async (request, response, next) => {
    try {
      response.json({
        rows: await listCustomerPlanSplitTemplates(request.pool, request.query as Record<string, unknown>),
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-plan-split-templates/template', ...manage, async (request, response, next) => {
    try {
      const customerId = queryCustomerId(request.query.customerId)
      const buffer = await createCustomerPlanSplitTemplateWorkbook(request.pool, customerId)
      sendXlsx(response, buffer, 'stoka-customer-plan-split-template.xlsx')
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plan-split-templates/import/preview', ...manage, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传客户计划分摊模板文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      response.json(await previewCustomerPlanSplitTemplateImport(request.pool, customerId, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plan-split-templates/import/confirm', ...manage, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传客户计划分摊模板文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      response.json(await confirmCustomerPlanSplitTemplateImport(request.pool, request.currentUser?.id, customerId, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-plan-split-templates/:id', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await deleteCustomerPlanSplitTemplate(request.pool, request.currentUser?.id, String(request.params.id)),
      })
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-plans/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, {
        row: await deleteCustomerPlan(request.pool, request.currentUser?.id, String(request.params.id)),
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
