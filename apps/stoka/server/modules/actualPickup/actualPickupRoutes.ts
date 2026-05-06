import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import {
  cancelActualPickup,
  createActualPickup,
  getActualPickupFeasibility,
  listActualPickups,
} from './actualPickupService'

export function createActualPickupRoutes() {
  const router = Router()
  const manage = [requireAuth, requireRole('admin', 'planner')]

  router.get('/actual-pickups', requireAuth, async (request, response, next) => {
    try {
      response.json({ rows: await listActualPickups(request.pool, request.query as Record<string, unknown>) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/actual-pickups/feasibility', requireAuth, async (request, response, next) => {
    try {
      response.json(await getActualPickupFeasibility(request.pool, request.body ?? {}))
    } catch (error) {
      next(error)
    }
  })

  router.post('/actual-pickups', ...manage, async (request, response, next) => {
    try {
      response.status(201).json({
        row: await createActualPickup(request.pool, request.currentUser?.id, request.body ?? {}),
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/actual-pickups/:id/cancel', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await cancelActualPickup(request.pool, request.currentUser?.id, String(request.params.id)),
      })
    } catch (error) {
      next(error)
    }
  })

  return router
}
