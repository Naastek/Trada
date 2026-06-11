import { Router } from 'express'
import { WORKBENCH_READ_ROLES, requireAuth, requireRole } from '../auth/permissions.js'
import { parsePlanModel, planModelLabel } from '../customerPlan/customerPlanService.js'
import { runCalculation } from './calculationService.js'

export function createCalculationRoutes() {
  const router = Router()
  const readWorkbench = requireRole(...WORKBENCH_READ_ROLES)

  router.post('/calculation/run', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.json(await runCalculation(request.pool, {
        userId: request.currentUser?.id ?? null,
        today: (request.body as Record<string, unknown> | undefined)?.today,
      }))
    } catch (error) {
      next(error)
    }
  })

  router.get('/allocations', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      const planModel = parsePlanModel(request.query.planModel)
      const result = await request.pool.query('select * from allocations where plan_model = $1 order by required_date', [planModel])
      response.json({ planModel, planModelLabel: planModelLabel(planModel), rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.get('/shortages', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      const planModel = parsePlanModel(request.query.planModel)
      const result = await request.pool.query('select * from shortages where plan_model = $1 order by demand_date', [planModel])
      response.json({ planModel, planModelLabel: planModelLabel(planModel), rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.get('/alerts', requireAuth, readWorkbench, async (request, response, next) => {
    try {
      const planModel = parsePlanModel(request.query.planModel)
      const result = await request.pool.query('select * from alerts where plan_model = $1 order by created_at desc', [planModel])
      response.json({ planModel, planModelLabel: planModelLabel(planModel), rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  return router
}
