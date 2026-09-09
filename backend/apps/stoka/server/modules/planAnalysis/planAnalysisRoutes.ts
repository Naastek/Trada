import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { requireAllPermissions, requireAuth } from '../auth/permissions.js'
import { getPlanAnalysis } from './planAnalysisService.js'
import { withPlanAnalysisReadSnapshot } from './planAnalysisReadSnapshot.js'

export function createPlanAnalysisRoutes() {
  const router = createMutationAwareRouter()
  const readPlanAndOrders = requireAllPermissions(
    'entry.demands.read',
    'entry.outbound_registration.read',
  )

  router.get('/plan-analysis', requireAuth, readPlanAndOrders, async (request, response, next) => {
    try {
      response.json(await withPlanAnalysisReadSnapshot(request.pool, (client) =>
        getPlanAnalysis(client, request.query, request.currentUser)))
    } catch (error) {
      next(error)
    }
  })

  return router
}
