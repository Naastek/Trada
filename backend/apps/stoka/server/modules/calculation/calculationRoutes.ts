import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { customerScopeQuery, requireAuth, requirePermission } from '../auth/permissions.js'
import { parsePlanModel, planModelLabel } from '../customerPlan/customerPlanService.js'
import type { Queryable } from '../../shared/types.js'
import { runCalculation } from './calculationService.js'
import { requireCurrentCalculation } from './calculationFreshness.js'

async function latestCalculationRunId(pool: Queryable) {
  const result = await pool.query<{ id: string }>(
    'select id from calculation_runs order by created_at desc, id desc limit 1',
  )
  return result.rows[0]?.id ?? null
}

export function createCalculationRoutes() {
  const router = createMutationAwareRouter()
  const readWorkbench = requirePermission('workbench.full_matrix.read')

  router.post('/calculation/run', requireAuth, requirePermission('system.calculation.run'), async (request, response, next) => {
    try {
      response.json(await runCalculation(request.pool, {
        actorId: request.currentUser?.id ?? null,
        trigger: 'manual',
        today: (request.body as Record<string, unknown> | undefined)?.today,
      }))
    } catch (error) {
      next(error)
    }
  })

  router.get('/allocations', requireAuth, readWorkbench, requireCurrentCalculation, async (request, response, next) => {
    try {
      const planModel = parsePlanModel(request.query.planModel)
      const calculationRunId = await latestCalculationRunId(request.pool)
      if (!calculationRunId) {
        response.json({ planModel, planModelLabel: planModelLabel(planModel), calculationRunId: null, rows: [] })
        return
      }
      const scope = await customerScopeQuery(request.pool, request.currentUser, 'customer_id', [planModel, calculationRunId])
      const result = await request.pool.query(
        `select *
         from allocations
         where plan_model = $1
           and calculation_run_id = $2
           and ${scope.clause}
         order by required_date`,
        scope.params,
      )
      response.json({ planModel, planModelLabel: planModelLabel(planModel), calculationRunId, rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.get('/shortages', requireAuth, readWorkbench, requireCurrentCalculation, async (request, response, next) => {
    try {
      const planModel = parsePlanModel(request.query.planModel)
      const calculationRunId = await latestCalculationRunId(request.pool)
      if (!calculationRunId) {
        response.json({ planModel, planModelLabel: planModelLabel(planModel), calculationRunId: null, rows: [] })
        return
      }
      const scope = await customerScopeQuery(request.pool, request.currentUser, 'customer_id', [planModel, calculationRunId])
      const result = await request.pool.query(
        `select *
         from shortages
         where plan_model = $1
           and calculation_run_id = $2
           and ${scope.clause}
         order by demand_date`,
        scope.params,
      )
      response.json({ planModel, planModelLabel: planModelLabel(planModel), calculationRunId, rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.get('/alerts', requireAuth, readWorkbench, requireCurrentCalculation, async (request, response, next) => {
    try {
      const planModel = parsePlanModel(request.query.planModel)
      const calculationRunId = await latestCalculationRunId(request.pool)
      if (!calculationRunId) {
        response.json({ planModel, planModelLabel: planModelLabel(planModel), calculationRunId: null, rows: [] })
        return
      }
      const scope = await customerScopeQuery(request.pool, request.currentUser, 'customer_id', [planModel, calculationRunId])
      const result = await request.pool.query(
        `select *
         from alerts
         where plan_model = $1
           and calculation_run_id = $2
           and ${scope.clause}
         order by created_at desc`,
        scope.params,
      )
      response.json({ planModel, planModelLabel: planModelLabel(planModel), calculationRunId, rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  return router
}
