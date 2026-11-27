import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { sendConditionalJson } from '../../shared/conditionalJson.js'
import { requireAuth, requirePermission, requireRole } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { listParameters, updateParameter } from './parameterService.js'

export function createParameterRoutes() {
  const router = createMutationAwareRouter()
  router.get('/parameters', requireAuth, async (request, response, next) => {
    try {
      sendConditionalJson(request, response, { rows: await listParameters(request.pool) }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/parameters/:key', requireAuth, requireRole('admin'), requirePermission('system.parameters.manage'), async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await updateParameter(client, request.currentUser?.id, String(request.params.key), request.body.value),
      })))
    } catch (error) {
      next(error)
    }
  })
  return router
}
