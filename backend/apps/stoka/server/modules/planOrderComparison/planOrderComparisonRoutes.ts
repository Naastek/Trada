import { Router } from 'express'
import { CUSTOMER_OPERATION_ROLES, requireAuth, requireRole } from '../auth/permissions.js'
import { getPlanOrderComparison } from './planOrderComparisonService.js'

export function createPlanOrderComparisonRoutes() {
  const router = Router()
  const customerOperation = requireRole(...CUSTOMER_OPERATION_ROLES)

  router.get('/plan-order-comparison', requireAuth, customerOperation, async (request, response, next) => {
    try {
      response.json(await getPlanOrderComparison(request.pool, request.query, request.currentUser))
    } catch (error) {
      next(error)
    }
  })

  return router
}
