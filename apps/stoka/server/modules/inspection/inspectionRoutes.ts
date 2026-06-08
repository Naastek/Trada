import { Router } from 'express'
import { requireAuth } from '../auth/permissions.js'
import { getFullMatrix, getSkuTrend } from './inspectionService.js'

export function createInspectionRoutes() {
  const router = Router()

  router.get('/inspection/full-matrix', requireAuth, async (request, response, next) => {
    try {
      response.json(await getFullMatrix(request.pool, request.query as Record<string, unknown>))
    } catch (error) {
      next(error)
    }
  })

  router.get('/inspection/sku-trend', requireAuth, async (request, response, next) => {
    try {
      response.json(await getSkuTrend(request.pool, request.query as Record<string, unknown>))
    } catch (error) {
      next(error)
    }
  })

  return router
}
