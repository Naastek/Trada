import type { Request } from 'express'
import { badRequest } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { isDateOnly } from '../../shared/dates.js'
import { requireCurrentCalculation } from '../calculation/calculationFreshness.js'
import {
  assertCanAccessCustomer,
  requireAuth,
  requirePermission,
  resolveCustomerIdFilter,
} from '../auth/permissions.js'
import {
  getCalculationHistory,
  getCalculationHistoryDiff,
  getCoverageDrill,
  getCoverageOverview,
  getCoveragePeriodDetail,
  getShortageWorklist,
  updateShortageWorklistItem,
  type CoverageLens,
} from './coverageService.js'

const coverageLenses = new Set<CoverageLens>(['customer_product', 'warehouse_product', 'customer_warehouse'])

function lensFromQuery(value: unknown): CoverageLens {
  return coverageLenses.has(value as CoverageLens) ? (value as CoverageLens) : 'warehouse_product'
}

function requireDate(value: unknown, label: string): string {
  if (!isDateOnly(value)) badRequest(`${label} 必须为 YYYY-MM-DD`)
  return value
}

async function scopedQuery(request: Request) {
  const query: Record<string, unknown> = { ...request.query }
  if (query.customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, String(query.customerId))
  }
  const customerIds = await resolveCustomerIdFilter(request.pool, request.currentUser, query.customerIds)
  if (customerIds) query.customerIds = customerIds
  else delete query.customerIds
  return query
}

export function createCoverageRoutes() {
  const router = createMutationAwareRouter()
  const readWorkbench = requirePermission('workbench.full_matrix.read')
  const readReplenishmentRecommendations = requirePermission('workbench.shortage_worklist.read')

  router.get('/coverage/overview', requireAuth, readWorkbench, requireCurrentCalculation, async (request, response, next) => {
    try {
      const period = request.query.period === 'custom' ? 'custom' : undefined
      const customPeriod = period === 'custom'
        ? { from: requireDate(request.query.from, 'from'), to: requireDate(request.query.to, 'to') }
        : {}
      if (customPeriod.to && customPeriod.to < customPeriod.from) badRequest('to 不能早于 from')
      const query = await scopedQuery(request)
      response.json(await getCoverageOverview(request.pool, lensFromQuery(request.query.lens), {
        period,
        ...customPeriod,
        asOf: request.query.asOf,
        planModel: request.query.planModel,
        customerIds: Array.isArray(query.customerIds) ? query.customerIds.map(String) : undefined,
      }))
    } catch (error) {
      next(error)
    }
  })

  router.get('/coverage/period-detail', requireAuth, readWorkbench, requireCurrentCalculation, async (request, response, next) => {
    try {
      response.json(await getCoveragePeriodDetail(request.pool, lensFromQuery(request.query.lens), await scopedQuery(request)))
    } catch (error) {
      next(error)
    }
  })

  router.get('/coverage/drill', requireAuth, readReplenishmentRecommendations, requireCurrentCalculation, async (request, response, next) => {
    try {
      response.json(await getCoverageDrill(request.pool, lensFromQuery(request.query.lens), await scopedQuery(request)))
    } catch (error) {
      next(error)
    }
  })

  router.get('/shortage-worklist', requireAuth, readReplenishmentRecommendations, requireCurrentCalculation, async (request, response, next) => {
    try {
      response.json(await getShortageWorklist(request.pool, await scopedQuery(request)))
    } catch (error) {
      next(error)
    }
  })

  router.patch('/shortage-worklist/:id', requireAuth, requirePermission('workbench.shortage_worklist.write'), requireCurrentCalculation, async (request, response, next) => {
    try {
      const result = await request.pool.query<{ customer_id: string }>(
        `select customer_id from shortages where id = $1
         union all
         select customer_id from alerts where id = $1 and alert_type = 'order_coverage_shortage'
         limit 1`,
        [String(request.params.id)],
      )
      const customerId = result.rows[0]?.customer_id
      if (customerId) {
        await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      }
      response.json(await updateShortageWorklistItem(
        request.pool,
        request.currentUser?.id,
        String(request.params.id),
        request.body as Record<string, unknown>,
      ))
    } catch (error) {
      next(error)
    }
  })

  router.get('/calculation-history', requireAuth, requirePermission('system.calculation_history.read'), async (request, response, next) => {
    try {
      response.json(await getCalculationHistory(request.pool))
    } catch (error) {
      next(error)
    }
  })

  router.get('/calculation-history/diff', requireAuth, requirePermission('system.calculation_history.read'), async (request, response, next) => {
    try {
      response.json(await getCalculationHistoryDiff(request.pool, request.query.baseline, request.query.target, request.query.planModel))
    } catch (error) {
      next(error)
    }
  })

  return router
}
