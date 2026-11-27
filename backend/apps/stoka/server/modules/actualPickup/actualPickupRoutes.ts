import type { Request } from 'express'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { sendConditionalJson } from '../../shared/conditionalJson.js'
import { assertCanAccessCustomer, getCustomerScope, requireAuth, requirePermission } from '../auth/permissions.js'
import {
  listActualPickups,
} from './actualPickupService.js'
import { getCustomerOrdersOverview } from './pactaOrderReader.js'
const retiredManualCustomerOrderMessage = '客户订单已统一由合同履约（Pacta）同步，计划（Stoka）内仅提供只读查看；本地录入、编辑与导入接口已停用'

async function scopedFilters(request: Request) {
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

export function createActualPickupRoutes() {
  const router = createMutationAwareRouter()
  const readOrders = requirePermission('entry.outbound_registration.read')
  const writeOrders = [requireAuth, requirePermission('entry.outbound_registration.write')]

  router.get('/customer-orders', requireAuth, readOrders, async (request, response, next) => {
    try {
      sendConditionalJson(request, response, { rows: await listActualPickups(request.pool, await scopedFilters(request)) }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-orders/overview', requireAuth, readOrders, async (request, response, next) => {
    try {
      const filters = await scopedFilters(request)
      const overview = await getCustomerOrdersOverview(request.pool, {
        startDate: typeof filters.startDate === 'string' ? filters.startDate : undefined,
        endDate: typeof filters.endDate === 'string' ? filters.endDate : undefined,
        customerId: typeof filters.customerId === 'string' ? filters.customerId : undefined,
        customerIds: Array.isArray(filters.customerIds)
          ? filters.customerIds.map((v) => String(v)).filter(Boolean)
          : undefined,
        productId: typeof filters.productId === 'string' ? filters.productId : undefined,
        warehouseId: typeof filters.warehouseId === 'string' ? filters.warehouseId : undefined,
      })
      response.json(overview)
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/feasibility', requireAuth, readOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  router.get('/customer-orders/template', ...writeOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  router.post('/customer-orders/import/preview', ...writeOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  router.post('/customer-orders/import/confirm', ...writeOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  router.post('/customer-orders', ...writeOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  router.patch('/customer-orders/:id', ...writeOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  router.post('/customer-orders/bulk-delete', ...writeOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  router.post('/customer-orders/bulk-update', ...writeOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  router.delete('/customer-orders/:id', ...writeOrders, (_request, response) => {
    response.status(410).json({ message: retiredManualCustomerOrderMessage })
  })

  return router
}
