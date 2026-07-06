import { Router, type Response } from 'express'
import multer from 'multer'
import { badRequest } from '../../shared/errors.js'
import { assertCanAccessCustomer, getCustomerScope, requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import {
  createCustomerOrder,
  deleteCustomerOrder,
  deleteCustomerOrders,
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

async function scopedFilters(request: Parameters<typeof withAutomaticCalculation>[0]) {
  const filters: Record<string, unknown> = { ...request.query }
  if (filters.customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, String(filters.customerId))
  }
  if (request.currentUser) {
    const scope = await getCustomerScope(request.pool, request.currentUser)
    if (scope.restricted) filters.customerIds = scope.customerIds
  }
  return filters
}

async function assertCurrentOrderCustomerScope(request: Parameters<typeof withAutomaticCalculation>[0], orderId: string) {
  const result = await request.pool.query<{ customer_id: string }>(
    "select customer_id from actual_pickups where id = $1 and status <> 'deleted'",
    [orderId],
  )
  const customerId = result.rows[0]?.customer_id
  if (customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
  }
}

export function createActualPickupRoutes() {
  const router = Router()
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })
  const readOrders = requirePermission('entry.outbound_registration.read')
  const writeOrders = [requireAuth, requirePermission('entry.outbound_registration.write')]

  router.get('/customer-orders', requireAuth, readOrders, async (request, response, next) => {
    try {
      response.json({ rows: await listActualPickups(request.pool, await scopedFilters(request)) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/feasibility', requireAuth, readOrders, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.body?.customerId ?? ''))
      response.json(await getActualPickupFeasibility(request.pool, request.body ?? {}))
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-orders/template', ...writeOrders, async (request, response, next) => {
    try {
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      const buffer = await createActualPickupTemplateWorkbook(request.pool, customerId)
      sendXlsx(response, buffer, `stoka-customer-order-template-${customerId}.xlsx`)
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/import/preview', ...writeOrders, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写客户订单数据文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      response.json(await previewActualPickupImport(request.pool, customerId, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/import/confirm', ...writeOrders, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写客户订单数据文件' })
        return
      }
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      response.json(await withAutomaticCalculation(request, await confirmActualPickupImport(request.pool, request.currentUser?.id, customerId, request.file.buffer)))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders', ...writeOrders, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.body?.customerId ?? ''))
      response.status(201).json(await withAutomaticCalculation(request, {
        row: await createCustomerOrder(request.pool, request.currentUser?.id, request.body ?? {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  router.patch('/customer-orders/:id', ...writeOrders, async (request, response, next) => {
    try {
      await assertCurrentOrderCustomerScope(request, String(request.params.id))
      if (request.body?.customerId) {
        await assertCanAccessCustomer(request.pool, request.currentUser, String(request.body.customerId))
      }
      response.json(await withAutomaticCalculation(request, {
        row: await updateCustomerOrder(request.pool, request.currentUser?.id, String(request.params.id), request.body ?? {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/bulk-delete', ...writeOrders, async (request, response, next) => {
    try {
      const ids = Array.isArray(request.body?.ids)
        ? request.body.ids.map((id: unknown) => String(id ?? '').trim()).filter(Boolean)
        : []
      if (!ids.length) badRequest('请选择要删除的客户订单')
      for (const id of ids) {
        await assertCurrentOrderCustomerScope(request, id)
      }
      response.json(await withAutomaticCalculation(request, await deleteCustomerOrders(request.pool, request.currentUser?.id, ids)))
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-orders/:id', ...writeOrders, async (request, response, next) => {
    try {
      await assertCurrentOrderCustomerScope(request, String(request.params.id))
      response.json(await withAutomaticCalculation(request, {
        row: await deleteCustomerOrder(request.pool, request.currentUser?.id, String(request.params.id)),
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
