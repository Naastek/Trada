import { Router, type Response } from 'express'
import multer from 'multer'
import { badRequest } from '../../shared/errors'
import { requireAuth, requireRole } from '../auth/permissions'
import {
  cancelActualPickup,
  createActualPickup,
  getActualPickupFeasibility,
  listActualPickups,
} from './actualPickupService'
import {
  confirmActualPickupImport,
  createActualPickupTemplateWorkbook,
  previewActualPickupImport,
} from './actualPickupXlsxService'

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

  router.get('/actual-pickups', requireAuth, async (request, response, next) => {
    try {
      response.json({ rows: await listActualPickups(request.pool, request.query as Record<string, unknown>) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/actual-pickups/feasibility', requireAuth, async (request, response, next) => {
    try {
      response.json(await getActualPickupFeasibility(request.pool, request.body ?? {}))
    } catch (error) {
      next(error)
    }
  })

  router.get('/actual-pickups/template', ...manage, async (request, response, next) => {
    try {
      const customerId = queryCustomerId(request.query.customerId)
      const buffer = await createActualPickupTemplateWorkbook(request.pool, customerId)
      sendXlsx(response, buffer, 'stoka-actual-pickup-template.xlsx')
    } catch (error) {
      next(error)
    }
  })

  router.post('/actual-pickups/import/preview', ...manage, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写实际提货数据文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      response.json(await previewActualPickupImport(request.pool, customerId, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })

  router.post('/actual-pickups/import/confirm', ...manage, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写实际提货数据文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      response.json(await confirmActualPickupImport(request.pool, request.currentUser?.id, customerId, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })

  router.post('/actual-pickups', ...manage, async (request, response, next) => {
    try {
      response.status(201).json({
        row: await createActualPickup(request.pool, request.currentUser?.id, request.body ?? {}),
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/actual-pickups/:id/cancel', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await cancelActualPickup(request.pool, request.currentUser?.id, String(request.params.id)),
      })
    } catch (error) {
      next(error)
    }
  })

  return router
}
