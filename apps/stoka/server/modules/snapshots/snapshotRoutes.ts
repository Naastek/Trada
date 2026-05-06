import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import { getPlanSnapshotDiff, listPlanSnapshots, setSnapshotPinned } from './snapshotService'

export function createSnapshotRoutes() {
  const router = Router()

  router.get('/snapshots', requireAuth, async (request, response, next) => {
    try {
      response.json({ rows: await listPlanSnapshots(request.pool, request.query) })
    } catch (error) {
      next(error)
    }
  })

  router.get('/snapshots/diff', requireAuth, async (request, response, next) => {
    try {
      response.json(await getPlanSnapshotDiff(
        request.pool,
        request.query.baseline ?? request.query.fromId,
        request.query.target ?? request.query.toId,
      ))
    } catch (error) {
      next(error)
    }
  })

  router.post('/snapshots/:id/pin', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.json({ row: await setSnapshotPinned(request.pool, request.currentUser?.id, String(request.params.id), true) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/snapshots/:id/unpin', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.json({ row: await setSnapshotPinned(request.pool, request.currentUser?.id, String(request.params.id), false) })
    } catch (error) {
      next(error)
    }
  })

  return router
}
