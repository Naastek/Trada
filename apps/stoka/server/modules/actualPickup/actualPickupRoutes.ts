import { Router, type Response } from 'express'
import multer from 'multer'
import { badRequest } from '../../shared/errors.js'
import { requireAuth, requireRole } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import {
  createCustomerOrder,
  deleteCustomerOrder,
  getActualPickupFeasibility,
  listActualPickups,
  updateCustomerOrder,
} from './actualPickupService.js'
import {
  confirmActualPickupImport,
  createActualPickupTemplateWorkbook,
  previewActualPickupImport,
} from './actualPickupXlsxService.js'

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

export function createActualPickupRoutes() {
  const router = Router()
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })
  const manage = [requireAuth, requireRole('admin', 'planner')]

  router.get('/customer-orders', requireAuth, async (request, response, next) => {
    try {
      response.json({ rows: await listActualPickups(request.pool, request.query as Record<string, unknown>) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/feasibility', requireAuth, async (request, response, next) => {
    try {
      response.json(await getActualPickupFeasibility(request.pool, request.body ?? {}))
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-orders/template', ...manage, async (request, response, next) => {
    try {
      const customerId = queryCustomerId(request.query.customerId)
      const buffer = await createActualPickupTemplateWorkbook(request.pool, customerId)
      sendXlsx(response, buffer, `stoka-customer-order-template-${customerId}.xlsx`)
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/import/preview', ...manage, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写客户订单数据文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      response.json(await previewActualPickupImport(request.pool, customerId, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/import/confirm', ...manage, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写客户订单数据文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      response.json(await withAutomaticCalculation(request, await confirmActualPickupImport(request.pool, request.currentUser?.id, customerId, request.file.buffer)))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders', ...manage, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, {
        row: await createCustomerOrder(request.pool, request.currentUser?.id, request.body ?? {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  router.patch('/customer-orders/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, {
        row: await updateCustomerOrder(request.pool, request.currentUser?.id, String(request.params.id), request.body ?? {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-orders/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, {
        row: await deleteCustomerOrder(request.pool, request.currentUser?.id, String(request.params.id)),
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
