import { Router } from 'express'
import { requireAnyPermission, requireAuth } from '../auth/permissions.js'
import { getPlanOrderComparison } from './planOrderComparisonService.js'

export function createPlanOrderComparisonRoutes() {
  const router = Router()
  const customerOperation = requireAnyPermission('entry.demands.read', 'entry.outbound_registration.read')

  router.get('/plan-order-comparison', requireAuth, customerOperation, async (request, response, next) => {
    try {
      response.json(await getPlanOrderComparison(request.pool, request.query, request.currentUser))
    } catch (error) {
      next(error)
    }
  })

  return router
}
