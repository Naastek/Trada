import { Router } from 'express'
import { requireAuth, requirePermission } from '../auth/permissions.js'

export function createOperationLogRoutes() {
  const router = Router()

  router.get('/operation-logs', requireAuth, requirePermission('system.operation_logs.read'), async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select l.*, u.username, u.display_name
         from operation_logs l
         left join users u on u.id = l.user_id
         order by l.created_at desc
         limit 300`,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  return router
}
