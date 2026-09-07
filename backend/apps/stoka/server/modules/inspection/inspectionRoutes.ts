import type { Request } from 'express'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { badRequest } from '../../shared/errors.js'
import { assertCanAccessCustomer, requireAuth, requirePermission, resolveCustomerIdFilter } from '../auth/permissions.js'
import { getFullMatrix, getFullMatrixDetail, getSkuTrend, parsePlanScenario } from './inspectionService.js'
import { createSupplyDemandTableRoutes } from './supplyDemandTableRoutes.js'

async function scopedQuery(request: Request) {
  const query: Record<string, unknown> = { ...request.query }
  if (query.customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, String(query.customerId))
  }
  const customerIds = await resolveCustomerIdFilter(request.pool, request.currentUser, query.customerIds)
  if (customerIds) query.customerIds = customerIds
  else delete query.customerIds
  const planScenario = parsePlanScenario(query.planScenario, { includeBaseline: true })
  for (const customerId of Object.keys(planScenario)) {
    // 与其它 inspection 客户筛选相同，先按当前用户范围拒绝越权目标。
    await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
    const customer = await request.pool.query('select 1 from customers where id = $1', [customerId])
    if (customer.rowCount === 0) badRequest('计划推演客户不存在')
  }
  query.planScenario = planScenario
  return query
}

export function createInspectionRoutes() {
  const router = createMutationAwareRouter()
  const readWorkbench = requirePermission('workbench.full_matrix.read')
  router.use('/inspection/supply-demand-table', createSupplyDemandTableRoutes())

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
