import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { listBusinessCalendarDays, upsertBusinessCalendarDay } from './businessCalendarService.js'

export function createBusinessCalendarRoutes() {
  const router = createMutationAwareRouter()
  const manage = [requireAuth, requirePermission('system.business_calendar.manage')]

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
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await upsertBusinessCalendarDay(client, request.currentUser?.id, request.body ?? {}),
      })))
    } catch (error) {
      next(error)
    }
  })

  return router
}
