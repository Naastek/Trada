import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import { withAutomaticCalculation } from '../calculation/autoCalculation'
import { listBusinessCalendarDays, upsertBusinessCalendarDay } from './businessCalendarService'

export function createBusinessCalendarRoutes() {
  const router = Router()
  const manage = [requireAuth, requireRole('admin', 'planner')]

  router.get('/business-calendar', requireAuth, async (request, response, next) => {
    try {
      response.json({
        rows: await listBusinessCalendarDays(
          request.pool,
          typeof request.query.from === 'string' ? request.query.from : undefined,
          typeof request.query.to === 'string' ? request.query.to : undefined,
        ),
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/business-calendar', ...manage, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, {
        row: await upsertBusinessCalendarDay(request.pool, request.currentUser?.id, request.body ?? {}),
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
