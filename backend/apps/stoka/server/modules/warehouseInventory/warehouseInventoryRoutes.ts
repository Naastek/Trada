import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { getCustomerScope, requireAuth, requirePermission } from '../auth/permissions.js'
import { getWarehouseInventoryHistory, getWarehouseInventoryOverview } from './warehouseInventoryService.js'

export function createWarehouseInventoryRoutes() {
  const router = createMutationAwareRouter()
  const readWorkbench = requirePermission('workbench.full_matrix.read')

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

  router.get('/warehouses/:id/inventory-history', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      const scope = request.currentUser ? await getCustomerScope(request.pool, request.currentUser) : { restricted: false, customerIds: [] }
      response.json(await getWarehouseInventoryHistory(request.pool, String(request.params.id), {
        ...request.query,
        ...(scope.restricted ? { customerIds: scope.customerIds } : {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
