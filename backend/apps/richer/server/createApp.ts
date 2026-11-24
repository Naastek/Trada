import { createAutomaticFolioRoutes } from './automaticFolioRoutes.js'
import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'
import { createInternalPlatformTokenGuard } from '@trada/backend-kit/internalToken'

import { HttpError } from './httpError.js'
import {
  isRicherPermissionKey,
  normalizeRicherPermissionOverrides,
  richerPagePermissionState,
  richerRolePermissionDefaults,
  type RicherPermissionKey,
} from './permissions.js'
import { effectiveRicherRole, isRicherRole, type RicherProfileStatus } from './profile.js'
import type { ProfileRepository } from './profileRepository.js'
import { attachRicherActor, type RicherAuthenticatedRequest, type RicherAuthOptions } from './auth.js'
import { runWithPermissionDebug } from './permissionDebugContext.js'
import type { RicherBusinessRepository } from './businessRepository.js'
import { createBusinessRouter } from './businessRoutes.js'
import type { DocumentStorage } from './documentStorage.js'
import type { ContractRecognizer } from './contractRecognition.js'
import type { ContractVisionPreparer } from './contractVision.js'
import type { ApiSettingsStore } from './apiSettings.js'
import type { InputDraftRepository } from './inputDraftRepository.js'
import { createDraftRecognitionFileLoader, createInputDraftRouter } from './inputDraftRoutes.js'
import type { Pool, PoolClient } from 'pg'
import { createFolioProjectionRoutes } from './folioProjectionRoutes.js'
import { createFolioManagedSourceGuard, loadFolioManagedSources } from './folioManagedSources.js'
import { createFolioBindingRoutes } from './folioBindingRoutes.js'
import { FolioReferenceResolver } from './folioReferenceResolver.js'

const appDefinition = getTradaApp("richer")

export type CreateAppOptions = {
  internalPlatformToken?: string
  folioServiceToken?: string
  folioApiBaseUrl?: string
  folioManagedSourcesPath?: string
  folioProjectionPool?: Pick<Pool, 'connect'>
  profileRepository?: ProfileRepository
  businessRepository?: RicherBusinessRepository
  documentStorage?: DocumentStorage
  contractRecognizer?: ContractRecognizer
  contractVisionPreparer?: ContractVisionPreparer
  apiSettingsStore?: ApiSettingsStore
  inputDraftRepository?: InputDraftRepository
  createBusinessRepositoryForTransaction?: (client: PoolClient) => RicherBusinessRepository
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

function permissionKeys(value: unknown, fieldName: string): RicherPermissionKey[] {
  if (!Array.isArray(value) || value.some((item) => !isRicherPermissionKey(item))) {
    throw new HttpError(400, `${fieldName} 包含无效的 Richer 权限`)
  }
  return [...new Set(value)]
}

function richerBusinessPermissions(
  profile: NonNullable<Awaited<ReturnType<ProfileRepository['getByAuthUserId']>>>,
  targetIsPlatformAdmin: boolean,
) {
  return {
    profile,
    effectiveRole: effectiveRicherRole(profile, targetIsPlatformAdmin),
    pagePermissions: richerPagePermissionState({
      role: profile.role,
      overrides: profile.permissionOverrides,
      targetIsPlatformAdmin,
    }),
    rolePermissionDefaults: richerRolePermissionDefaults,
    note: '数据范围随角色固定：业务员仅本人业务，财务和管理员为全局范围；审计、权限和 API 密钥只允许管理员。',
  }
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express()
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() })
  app.disable('x-powered-by')
  app.use(express.json({ limit: '14mb' }))
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })

  const automaticFolio = options.folioProjectionPool ? createAutomaticFolioRoutes({ token: options.folioServiceToken, baseUrl: options.folioApiBaseUrl, pool: options.folioProjectionPool }) : null
  if (automaticFolio) app.use('/internal/folio', automaticFolio.internal)
  if (options.folioProjectionPool && options.createBusinessRepositoryForTransaction) {
    app.use('/internal/folio', createFolioProjectionRoutes({
      token: options.folioServiceToken,
      managedSourcesPath: options.folioManagedSourcesPath,
      pool: options.folioProjectionPool,
      repositoryForTransaction: options.createBusinessRepositoryForTransaction,
    }))
  }

  if (options.profileRepository && options.businessRepository && options.documentStorage) {
    app.use('/api', async (request: RicherAuthenticatedRequest, _response, next) => {
      try {
        await attachRicherActor(request, options.profileRepository!, options.auth ?? {})
        if (request.permissionDebug) { runWithPermissionDebug(request.permissionDebug, next); return }
        next()
      } catch (error) { next(error) }
    })
    if (automaticFolio) app.use('/api', automaticFolio.api)
    if (options.folioManagedSourcesPath || (options.folioProjectionPool && options.createBusinessRepositoryForTransaction)) {
      if (!options.folioProjectionPool || !options.createBusinessRepositoryForTransaction) throw new Error('Folio 受管来源需要 Richer 事务连接')
      app.use('/api/:collection/:sourceId', createFolioManagedSourceGuard({
        path: options.folioManagedSourcesPath,
        pool: options.folioProjectionPool,
        repositoryForTransaction: options.createBusinessRepositoryForTransaction,
      }))
    }
    if (options.folioProjectionPool && options.createBusinessRepositoryForTransaction) {
      app.use('/api', createFolioBindingRoutes({
        token: options.folioServiceToken,
        baseUrl: options.folioApiBaseUrl,
        pool: options.folioProjectionPool,
        repositoryForTransaction: options.createBusinessRepositoryForTransaction,
        auth: options.auth ?? {},
      }))
    }
    const configuredFolioSources = loadFolioManagedSources(options.folioManagedSourcesPath)
    const folioReferences = options.folioProjectionPool
      ? new FolioReferenceResolver({
          token: options.folioServiceToken,
          baseUrl: options.folioApiBaseUrl,
          isKnownManaged: async source => {
            const client = await options.folioProjectionPool!.connect()
            try {
              const result = await client.query("select 1 from folio_source_bindings where source_table=$1 and source_id=$2 and status='active'", [source.sourceTable, source.sourceRecordId])
              return Boolean(result.rowCount) || Boolean(configuredFolioSources.get(source.sourceTable)?.has(source.sourceRecordId))
            } finally { client.release() }
          },
        })
      : undefined
    const loadDraftRecognitionFile = options.inputDraftRepository
      ? createDraftRecognitionFileLoader({
          repository: options.inputDraftRepository,
          businessRepository: options.businessRepository,
          documentStorage: options.documentStorage,
        })
      : undefined
    if (options.inputDraftRepository) {
      app.use('/api', createInputDraftRouter({
        repository: options.inputDraftRepository,
        businessRepository: options.businessRepository,
        documentStorage: options.documentStorage,
        createBusinessRepositoryForTransaction: options.createBusinessRepositoryForTransaction,
        folioReferences,
        profiles: options.profileRepository,
      }))
    }
    app.use('/api', createBusinessRouter(options.businessRepository, options.documentStorage, options.profileRepository, options.contractRecognizer, options.contractVisionPreparer, options.apiSettingsStore, loadDraftRecognitionFile, folioReferences))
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
      response.json(richerBusinessPermissions(profile, isPlatformAdmin))
    })
    app.get('/internal/platform/users/:authUserId/business-permissions', async (request, response) => {
      const authUserId = requiredString(request.params.authUserId, 'authUserId')
      const profile = await repository.getByAuthUserId(authUserId)
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      response.json(richerBusinessPermissions(profile, booleanValue(request.query.targetIsPlatformAdmin)))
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
      response.json(richerBusinessPermissions(profile, booleanValue(body.targetIsPlatformAdmin)))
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
      response.json(richerBusinessPermissions(profile, false))
    })
    app.put('/internal/platform/users/:authUserId/permission-overrides', async (request, response) => {
      const body = request.body as Record<string, unknown>
      if (booleanValue(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Richer 中始终拥有完整权限')
      }
      const allow = permissionKeys(body.allow ?? [], 'allow')
      const deny = permissionKeys(body.deny ?? [], 'deny')
      if (allow.some((key) => deny.includes(key))) {
        throw new HttpError(400, '同一 Richer 权限不能同时允许和禁用')
      }
      const profile = await repository.updatePermissions({
        authUserId: requiredString(request.params.authUserId, 'authUserId'),
        overrides: normalizeRicherPermissionOverrides({ allow, deny }),
        targetIsPlatformAdmin: false,
        actor: actorFromBody(body),
        reason: 'PassAuth 账号中心调整 Richer 权限',
      })
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      response.json(richerBusinessPermissions(profile, false))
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
