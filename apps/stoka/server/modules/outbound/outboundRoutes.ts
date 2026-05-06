import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import { listOutboundLogs, registerOutbound, undoOutbound } from './outboundService'

export function createOutboundRoutes() {
  const router = Router()

  router.get('/outbound', requireAuth, async (request, response, next) => {
    try {
      response.json({ rows: await listOutboundLogs(request.pool) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/outbound', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.status(201).json({ row: await registerOutbound(request.pool, request.currentUser, request.body ?? {}) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/outbound/:id/undo', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.json({ row: await undoOutbound(request.pool, request.currentUser, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })

  return router
}
