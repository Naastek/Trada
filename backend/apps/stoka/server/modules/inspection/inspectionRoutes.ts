import { Router, type Request } from 'express'
import { WORKBENCH_READ_ROLES, assertCanAccessCustomer, getCustomerScope, requireAuth, requireRole } from '../auth/permissions.js'
import { getFullMatrix, getFullMatrixDetail, getSkuTrend } from './inspectionService.js'

async function scopedQuery(request: Request) {
  const query: Record<string, unknown> = { ...request.query }
  if (query.customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, String(query.customerId))
  }
  if (request.currentUser) {
    const scope = await getCustomerScope(request.pool, request.currentUser)
    if (scope.restricted) query.customerIds = scope.customerIds
  }
  return query
}

export function createInspectionRoutes() {
  const router = Router()
  const readWorkbench = requireRole(...WORKBENCH_READ_ROLES)

  router.get('/inspection/full-matrix', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      response.json(await getFullMatrix(request.pool, await scopedQuery(request)))
    } catch (error) {
      next(error)
    }
  })

  router.get('/inspection/full-matrix-detail', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      response.json(await getFullMatrixDetail(request.pool, await scopedQuery(request)))
    } catch (error) {
      next(error)
    }
  })

  router.get('/inspection/sku-trend', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      response.json(await getSkuTrend(request.pool, await scopedQuery(request)))
    } catch (error) {
      next(error)
    }
  })

  return router
}
