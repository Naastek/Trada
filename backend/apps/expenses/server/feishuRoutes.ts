import type express from 'express'
import { HttpError } from './httpError.js'
import type { ExpensesFeishuIntegration } from './feishuIntegration.js'

interface FeishuIngressRouteOptions {
  feishuIntegration?: ExpensesFeishuIntegration
  requireInternalToken(request: express.Request): void
  connectionId(request: express.Request): string
}
export function registerFeishuIngressRoutes(app: express.Express, options: FeishuIngressRouteOptions) {
  app.get('/internal/feishu/promotion-plan/:connectionId', (request, response) => {
    options.requireInternalToken(request)
    if (!options.feishuIntegration) throw new HttpError(404, '飞书集成未配置')
    response.set('Cache-Control', 'no-store').json(options.feishuIntegration.canonicalPromotionPlan(options.connectionId(request)))
  })
  app.post('/internal/feishu/promote/:connectionId', async (request, response, next) => {
    try {
      options.requireInternalToken(request)
      if (!options.feishuIntegration) throw new HttpError(404, '飞书集成未配置')
      const connectionId = options.connectionId(request)
      const result = await options.feishuIntegration.promoteCanonicalCredentials(connectionId, request.body)
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) { next(error) }
  })
  app.get('/internal/feishu/event-targets', (request, response) => {
    options.requireInternalToken(request)
    if (!options.feishuIntegration) throw new HttpError(404, '飞书集成未配置')
    response.set('Cache-Control', 'no-store').json(options.feishuIntegration.canonicalEventTargets())
  })
  app.post('/internal/feishu/verified-events/:connectionId', (request, response, next) => {
    try {
      options.requireInternalToken(request)
      if (!options.feishuIntegration) throw new HttpError(404, '飞书集成未配置')
      const connectionId = options.connectionId(request)
      const result = options.feishuIntegration.queueVerifiedEvent(request.body, connectionId)
      response.set('Cache-Control', 'no-store').json({ durable: true, eventId: result.eventId,
        idempotencyKey: result.idempotencyKey, configRevision: result.configRevision })
      void options.feishuIntegration.processQueuedEvent(result.queued).catch((error: unknown) => {
        console.error('expenses.verified_feishu_event_processing_failed', { connectionId, message: error instanceof Error ? error.message : '未知错误' })
      })
    } catch (error) { next(error) }
  })
  const handleFeishuEvent = (connectionId: string): express.RequestHandler => (request, response, next) => {
    try {
      if (!options.feishuIntegration) throw new HttpError(404, '飞书集成未配置')
      const resolvedConnectionId = connectionId || options.connectionId(request)
      const payload = options.feishuIntegration.verifyEvent(request.body, resolvedConnectionId)
      const challenge = typeof payload.challenge === 'string' ? payload.challenge.trim() : ''
      if (challenge) { response.json({ challenge }); return }
      const queued = options.feishuIntegration.queueEvent(request.body, resolvedConnectionId)
      response.json({ code: 0 })
      if (queued) void options.feishuIntegration.processQueuedEvent(queued).catch((error: unknown) => { console.error('expenses.feishu_event_processing_failed', { message: error instanceof Error ? error.message : '未知错误' }) })
    } catch (error) { next(error) }
  }
  app.post('/api/integrations/feishu/events/:connectionId', handleFeishuEvent(''))
  app.post('/api/integrations/feishu/events', handleFeishuEvent('primary'))
}
