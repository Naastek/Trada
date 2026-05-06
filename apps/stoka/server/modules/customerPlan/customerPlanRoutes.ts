import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import { createCustomerPlan, deleteCustomerPlan, listCustomerPlans } from './customerPlanService'

export function createCustomerPlanRoutes() {
  const router = Router()
  const manage = [requireAuth, requireRole('admin', 'planner')]

  router.get('/customer-plans', requireAuth, async (request, response, next) => {
    try {
      response.json({ rows: await listCustomerPlans(request.pool, request.query as Record<string, unknown>) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-plans', ...manage, async (request, response, next) => {
    try {
      response.status(201).json({
        row: await createCustomerPlan(request.pool, request.currentUser?.id, request.body ?? {}),
      })
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-plans/:id', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await deleteCustomerPlan(request.pool, request.currentUser?.id, String(request.params.id)),
      })
    } catch (error) {
      next(error)
    }
  })

  return router
}
