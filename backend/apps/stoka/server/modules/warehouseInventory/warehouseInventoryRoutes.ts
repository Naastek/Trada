import { Router } from 'express'
import { WORKBENCH_READ_ROLES, getCustomerScope, requireAuth, requireRole } from '../auth/permissions.js'
import { getWarehouseInventoryOverview } from './warehouseInventoryService.js'

export function createWarehouseInventoryRoutes() {
  const router = Router()
  const readWorkbench = requireRole(...WORKBENCH_READ_ROLES)

  router.get('/warehouse-inventory/overview', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      const scope = request.currentUser ? await getCustomerScope(request.pool, request.currentUser) : { restricted: false, customerIds: [] }
      response.json(await getWarehouseInventoryOverview(request.pool, {
        ...request.query,
        ...(scope.restricted ? { customerIds: scope.customerIds } : {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
