import type { Request } from 'express'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { badRequest } from '../../shared/errors.js'
import { assertCanAccessCustomer, requireAuth, requirePermission, resolveCustomerIdFilter } from '../auth/permissions.js'
import { getFullMatrix, getFullMatrixDetail, getSkuTrend } from './inspectionService.js'
import { createSupplyDemandTableRoutes } from './supplyDemandTableRoutes.js'
import { getMatrixRiskBadges } from './matrixRiskBadges.js'

async function scopedQuery(request: Request) {
  const query: Record<string, unknown> = { ...request.query }
  if (query.customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, String(query.customerId))
  }
  const customerIds = await resolveCustomerIdFilter(request.pool, request.currentUser, query.customerIds)
  if (customerIds) query.customerIds = customerIds
  else delete query.customerIds
  if (query.planScenario !== undefined) {
    badRequest('旧计划推演参数已停用，请重新打开计划放大设置')
  }
  return query
}

export function createInspectionRoutes() {
  const router = createMutationAwareRouter()
  const readWorkbench = requirePermission('workbench.full_matrix.read')
  router.use('/inspection/supply-demand-table', createSupplyDemandTableRoutes())

  router.get('/inspection/risk-badges', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      // Page filters are deliberately ignored; the account's permission scope is not.
      const customerIds = await resolveCustomerIdFilter(request.pool, request.currentUser, undefined)
      response.json(await getMatrixRiskBadges(request.pool, { customerIds, planModel: request.query.planModel }))
    } catch (error) { next(error) }
  })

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

  router.get('/inspection/sku-trend', requireAuth, requirePermission('workbench.sku_timeline.read'), async (request, response, next) => {
    try {
      response.json(await getSkuTrend(request.pool, await scopedQuery(request)))
    } catch (error) {
      next(error)
    }
  })

  return router
}
