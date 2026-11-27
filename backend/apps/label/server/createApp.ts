import { registerCapabilityRoutes } from './capabilityPermissions.js'
import { requiredCapabilities } from './capabilityPolicy.js'
import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'

import { attachActor, requireActor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import { sendConditionalJson } from './conditionalJson.js'
import { readFolioCatalog, type FolioCatalogOptions } from './folioCatalog.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'
import { parseTemplate } from './template.js'

const appDefinition = getTradaApp('label')

export function createApp(repository: Repository, options: AuthOptions & { folio?: FolioCatalogOptions } = {}) {
  const app = express()
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() })
  app.disable('x-powered-by')
  app.use(express.json({ limit: '1mb' }))
  registerCapabilityRoutes(app, repository.permissions, options.internalToken)
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })
  app.use('/api', async (request, _response, next) => {
    try { await attachActor(request as AuthenticatedRequest, options); next() } catch (error) { next(error) }
  })
  app.get('/api/capabilities', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    response.json({ permissionKeys: repository.permissions.get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys })
  })
  app.use('/api', (request, _response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      for (const key of requiredCapabilities(request)) repository.permissions.assert(actor, key)
      next()
    } catch (error) { next(error) }
  })
  app.get('/api/bootstrap', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    sendConditionalJson(
      request,
      response,
      { actor: { ...actor, permissionKeys: repository.permissions.get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys } },
      { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) },
    )
  })
  app.post('/api/print-authorizations', (_request, response) => { response.json({ authorized: true }) })
  app.get('/api/catalog', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      sendConditionalJson(
        request,
        response,
        await readFolioCatalog(options.folio ?? {}),
        { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) },
      )
    } catch (error) { next(error) }
  })
  app.get('/api/template', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    sendConditionalJson(
      request,
      response,
      repository.get(actor.authUserId),
      { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) },
    )
  })
  app.put('/api/template', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body) || Object.keys(request.body).some((key) => !['template', 'version'].includes(key))) throw new HttpError(400, '标签模板请求无效')
      const version = request.body.version as unknown
      if (!Number.isSafeInteger(version) || (version as number) < 0) throw new HttpError(400, '标签模板版本无效')
      response.json(repository.put(actor.authUserId, version as number, parseTemplate(request.body.template)))
    } catch (error) { next(error) }
  })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    const parserStatus = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
    const status = error instanceof HttpError ? error.status : parserStatus === 400 || parserStatus === 413 ? parserStatus : 500
    if (status === 500) console.error('label.request_failed', error instanceof Error ? error.name : 'unknown')
    const message = error instanceof HttpError ? error.message : status === 400 ? '请求内容格式无效' : status === 413 ? '标签内容过大' : 'Label 服务暂时不可用'
    response.status(status).json({ message })
  })
  return app
}
