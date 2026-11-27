import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'

import { attachActor, requireActor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import { calculateProfit, type CalculationInput } from './calculation.js'
import { sendConditionalJson } from './conditionalJson.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'
import { registerCapabilityRoutes } from './capabilityPermissions.js'

const appDefinition = getTradaApp('calculator')

export function createApp(repository: Repository, options: AuthOptions = {}) {
  const app = express()
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() })
  app.disable('x-powered-by')
  app.use(express.json({ limit: '256kb' }))
  registerCapabilityRoutes(app, repository.permissions, options.internalToken)
  app.get('/api/health', (_request, response) => response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled }))
  app.use('/api', async (request, _response, next) => {
    try { await attachActor(request as AuthenticatedRequest, options); next() } catch (error) { next(error) }
  })
  app.use('/api', (request, _response, next) => {
    try {
      const path = request.path.replace(/\/+$/, '').toLowerCase()
      const key = request.method === 'POST' && path === '/calculate' ? 'calculate'
        : request.method === 'POST' && path === '/calculations' ? 'records.create'
          : request.method === 'PUT' && /^\/calculations\/[^/]+$/.test(path) ? 'records.edit'
            : request.method === 'DELETE' && /^\/calculations\/[^/]+$/.test(path) ? 'records.delete' : null
      if (key) repository.permissions.assert(requireActor(request as AuthenticatedRequest), key)
      next()
    } catch (error) { next(error) }
  })
  app.get('/api/bootstrap', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const permissionKeys = repository.permissions.get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys
    sendConditionalJson(
      request,
      response,
      { actor: { ...actor, permissionKeys }, calculations: permissionKeys.includes('records.view') ? repository.list(actor.authUserId) : [] },
      { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) },
    )
  })
  app.post('/api/calculate', (request, response, next) => {
    try { requireActor(request as AuthenticatedRequest); response.json({ result: calculateProfit(request.body as CalculationInput) }) } catch (error) { next(error) }
  })
  app.post('/api/calculations', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest); const input = request.body?.input as CalculationInput; const result = calculateProfit(input)
      response.status(201).json({ calculation: repository.create(actor.authUserId, request.body?.name, input, result) })
    } catch (error) { next(error) }
  })
  app.put('/api/calculations/:id', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest); const input = request.body?.input as CalculationInput; const result = calculateProfit(input)
      const expectedVersion = request.body?.version
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new HttpError(400, '缺少有效的记录版本，请重新打开记录')
      response.json({ calculation: repository.update(actor.authUserId, String(request.params.id), expectedVersion, request.body?.name, input, result) })
    } catch (error) { next(error) }
  })
  app.delete('/api/calculations/:id', (request, response, next) => {
    try { const actor = requireActor(request as AuthenticatedRequest); repository.remove(actor.authUserId, String(request.params.id)); response.status(204).end() } catch (error) { next(error) }
  })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    const status = error instanceof HttpError ? error.status : 500
    if (status === 500) console.error('calculator.request_failed', error)
    response.status(status).json({ message: error instanceof Error && status < 500 ? error.message : 'Calculator 服务暂时不可用' })
  })
  return app
}
