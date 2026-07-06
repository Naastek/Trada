import { Router } from 'express'
import { requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { listParameters, updateParameter } from './parameterService.js'

export function createParameterRoutes() {
  const router = Router()
  router.get('/parameters', requireAuth, async (request, response, next) => {
    try {
      response.json({ rows: await listParameters(request.pool) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/parameters/:key', requireAuth, requirePermission('system.parameters.manage'), async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, { row: await updateParameter(request.pool, request.currentUser?.id, String(request.params.key), request.body.value) }))
    } catch (error) {
      next(error)
    }
  })
  return router
}
