import type express from 'express'
import { requireActor, type AuthenticatedRequest } from './auth.js'
import type { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { HttpError } from './httpError.js'

export function explicitConnectionId(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, '请选择飞书连接')
  return value.trim()
}

export function registerFeishuTargetRoutes(app: express.Express, integration: ExpensesFeishuIntegration | undefined, sharedEnabled = false) {
  app.get('/api/feishu/targets', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!integration) throw new HttpError(503, '飞书集成尚未启用')
    response.set('Cache-Control', 'no-store').json(integration.listTargets(actor, sharedEnabled))
  })
  app.patch('/api/batches/:id/feishu/target', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!integration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {}
      const batchId = typeof request.params.id === 'string' ? request.params.id : ''
      response.json({ batch: integration.selectBatchTarget(batchId, payload.connectionId, payload.expectedUpdatedAt, actor, sharedEnabled) })
    } catch (error) { next(error) }
  })
}
