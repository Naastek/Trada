import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'
import { createInternalPlatformTokenGuard } from '@trada/backend-kit/internalToken'

import { HttpError } from './httpError.js'
import { effectiveRicherRole, isRicherRole, type RicherProfileStatus } from './profile.js'
import type { ProfileRepository } from './profileRepository.js'
import { attachRicherActor, type RicherAuthenticatedRequest, type RicherAuthOptions } from './auth.js'
import type { RicherBusinessRepository } from './businessRepository.js'
import { createBusinessRouter } from './businessRoutes.js'
import type { DocumentStorage } from './documentStorage.js'
import type { ContractRecognizer } from './contractRecognition.js'
import type { ContractTextExtractor } from './contractTextExtraction.js'
import type { ApiSettingsStore } from './apiSettings.js'

const appDefinition = getTradaApp("richer")

export type CreateAppOptions = {
  internalPlatformToken?: string
  profileRepository?: ProfileRepository
  businessRepository?: RicherBusinessRepository
  documentStorage?: DocumentStorage
  contractRecognizer?: ContractRecognizer
  contractTextExtractor?: ContractTextExtractor
  apiSettingsStore?: ApiSettingsStore
  auth?: RicherAuthOptions
}

function requiredString(value: unknown, fieldName: string) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `${fieldName} 不能为空`)
  }
  return value.trim()
}

function booleanValue(value: unknown) {
  return value === true || value === 'true'
}

function profileStatus(value: unknown): RicherProfileStatus {
  if (value === 'active' || value === 'inactive') return value
  throw new HttpError(400, 'status 必须是 active 或 inactive')
}

function actorFromBody(body: Record<string, unknown>) {
  return {
    authUserId: requiredString(body.actorAuthUserId, 'actorAuthUserId'),
    displayName: typeof body.actorDisplayName === 'string' ? body.actorDisplayName.trim() : undefined,
  }
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '14mb' }))
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })

  if (options.profileRepository && options.businessRepository && options.documentStorage) {
    app.use('/api', async (request: RicherAuthenticatedRequest, _response, next) => {
      try { await attachRicherActor(request, options.profileRepository!, options.auth ?? {}); next() }
      catch (error) { next(error) }
    })
    app.use('/api', createBusinessRouter(options.businessRepository, options.documentStorage, options.profileRepository, options.contractRecognizer, options.contractTextExtractor, options.apiSettingsStore))
  }

  if (options.profileRepository && options.internalPlatformToken) {
    const repository = options.profileRepository
    const requireInternalToken = createInternalPlatformTokenGuard({
      expectedToken: options.internalPlatformToken,
      createUnauthorizedError: () => new HttpError(401, '内部接口认证失败'),
    })

    app.use('/internal/platform', requireInternalToken)
    app.get('/internal/platform/health', (_request, response) => {
      response.json({ status: 'ok', app: appDefinition.key })
    })
    app.get('/internal/platform/users/:authUserId/profile', async (request, response) => {
      const authUserId = requiredString(request.params.authUserId, 'authUserId')
      const profile = await repository.getByAuthUserId(authUserId)
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      const isPlatformAdmin = booleanValue(request.query.targetIsPlatformAdmin)
      response.json({ profile, effectiveRole: effectiveRicherRole(profile, isPlatformAdmin) })
    })
    app.put('/internal/platform/users/:authUserId/profile', async (request, response) => {
      const body = request.body as Record<string, unknown>
      const defaultRole = body.defaultRole ?? 'sales'
      if (!isRicherRole(defaultRole)) throw new HttpError(400, 'defaultRole 无效')
      const profile = await repository.provision({
        authUserId: requiredString(request.params.authUserId, 'authUserId'),
        displayName: requiredString(body.displayName, 'displayName'),
        defaultRole,
        targetIsPlatformAdmin: booleanValue(body.targetIsPlatformAdmin),
        actor: actorFromBody(body),
      })
      response.json({
        profile,
        effectiveRole: effectiveRicherRole(profile, booleanValue(body.targetIsPlatformAdmin)),
      })
    })
    app.put('/internal/platform/users/:authUserId/role', async (request, response) => {
      const body = request.body as Record<string, unknown>
      if (booleanValue(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Richer 中始终是管理员')
      }
      if (!isRicherRole(body.role)) throw new HttpError(400, 'role 无效')
      const profile = await repository.updateRole({
        authUserId: requiredString(request.params.authUserId, 'authUserId'),
        role: body.role,
        status: profileStatus(body.status),
        targetIsPlatformAdmin: false,
        actor: actorFromBody(body),
        reason: requiredString(body.reason, 'reason'),
      })
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      response.json({ profile, effectiveRole: profile.role })
    })
  }

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    if (error instanceof HttpError) {
      response.status(error.status).json({ message: error.message })
      return
    }
    if (typeof error === 'object' && error !== null && 'status' in error && error.status === 413) {
      response.status(413).json({ message: '请求内容超过 Richer 允许的大小' })
      return
    }
    response.status(500).json({ message: 'Richer 内部错误' })
  })
  return app
}
