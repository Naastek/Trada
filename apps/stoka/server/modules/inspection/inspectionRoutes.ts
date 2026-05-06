import { Router } from 'express'
import { requireAuth } from '../auth/permissions'
import { getSkuTrend } from './inspectionService'

export function createInspectionRoutes() {
  const router = Router()

  router.get('/inspection/sku-trend', requireAuth, async (request, response, next) => {
    try {
      response.json(await getSkuTrend(request.pool, request.query as Record<string, unknown>))
    } catch (error) {
      next(error)
    }
  })

  return router
}
