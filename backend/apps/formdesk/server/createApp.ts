import { authorizePassAuthPreviewRequest } from '@trada/backend-kit/passauthRequest'
import {
createPlatformModuleAccessVerifier,
normalizePlatformModuleAccessError,
parsePlatformAuthMode,
permissionDebugCookieName,READ_ONLY_PREVIEW_COOKIE,type PlatformAuthMode,
type VerifyPlatformModuleAccess
} from '@trada/shared/moduleAccess'
import { getTradaApp } from '@trada/shared/appManifest'
import { tradaAuthRecoveryPath } from '@trada/shared/runtimeTopology'
import express from 'express'
import { resolveDocument } from '../shared/documentResolver.js'
import type {
AssignableUserAccount,
ExportDocumentSide
} from '../shared/types.js'
import { createDocumentFolioSnapshotResolver } from './documentFolioSnapshots.js'
import { renderDocumentPdf } from './documentPdfRenderer.js'
import {
fetchCoreFolioCatalog,
type CoreQueryable,
type FolioConsumerCatalog
} from './coreFolioReader.js'
import { bridgeAuthErrorStatus,frameworkRequestError,isLocalAuthCompatibilityPath,isRetiredApiPath,parseCookies,requirePreferenceAdministrator,requireUser,shouldRecoverBrowserAuthNavigation,type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import { requestTimingMiddleware } from './metrics.js'
import { createModuleAdminRoutes } from './moduleAdminRoutes.js'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'
import { registerFormdeskAccountRoutes } from './registerFormdeskAccountRoutes.js'
import { registerFormdeskAuthRoutes } from './registerFormdeskAuthRoutes.js'
import { registerFormdeskDocumentRoutes } from './registerFormdeskDocumentRoutes.js'
import { registerFormdeskMasterDataRoutes } from './registerFormdeskMasterDataRoutes.js'
import { registerFormdeskPreferenceRoutes } from './registerFormdeskPreferenceRoutes.js'
import type { Repository } from './repository.js'


export interface CreateAppOptions {
  authBridgeSecret?: string
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  internalPlatformToken?: string
  corePool?: CoreQueryable
  verifyPlatformAccess?: VerifyPlatformModuleAccess
  listAssignableUsers?: () => Promise<AssignableUserAccount[]>
  renderPdf?: (input: ReturnType<typeof resolveDocument>, side: ExportDocumentSide) => Promise<Buffer>
}


export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  const authBridgeSecret = options.authBridgeSecret ?? 'dev-session-secret'
  const sessionCookieName = options.sessionCookieName ?? 'formdesk_session'
  const sessionCookiePath = options.sessionCookiePath ?? '/'
  const secureSessionCookie = options.secureSessionCookie ?? false
  const platformAuthMode = parsePlatformAuthMode(options.platformAuthMode)
  const platformSessionCookieName = options.platformSessionCookieName ?? 'passauth_session'
  const internalPlatformToken = options.internalPlatformToken ?? 'dev-internal-token'
  const verifyPlatformAccess = options.verifyPlatformAccess ?? (
    options.platformAuthVerifyUrl
      ? createPlatformModuleAccessVerifier({
          endpointBaseUrl: options.platformAuthVerifyUrl,
          sessionCookieName: platformSessionCookieName,
        })
      : undefined
  )
  const renderPdf = options.renderPdf ?? renderDocumentPdf
  const listAssignableUsers = options.listAssignableUsers
  const corePool = options.corePool
  const folioDocumentSnapshots = createDocumentFolioSnapshotResolver(repository, corePool)
  async function loadPreferenceFolioCatalog(): Promise<FolioConsumerCatalog | undefined> {
    if (!corePool) return undefined
    return fetchCoreFolioCatalog(corePool, repository)
  }

  const appDefinition = getTradaApp('formdesk')
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })
  app.use('/api', requestTimingMiddleware())
  app.use(express.json({ limit: '12mb' }))
  app.use('/internal', createModuleAdminRoutes(repository, internalPlatformToken, { corePool }))
  app.use('/api', (request, response, next) => {
    if (isRetiredApiPath(request.path)) {
      response.status(404).json({ message: '接口不存在' })
      return
    }
    next()
  })

  app.use((request, _, next) => {
    const authRequest = request as AuthenticatedRequest
    const token = parseCookies(request.headers.cookie)[sessionCookieName] ?? ''

    authRequest.sessionToken = token
    authRequest.currentUser = repository.getUserBySessionToken(token)
    authRequest.previewUser = null
    authRequest.permissionDebug = null
    authRequest.platformAccess = null
    next()
  })

  app.use('/api', async (request, response, next) => {
    try {
      if (platformAuthMode === 'off') {
        next()
        return
      }

      if (request.method === 'POST' && request.path === '/auth/logout') {
        next()
        return
      }

      if (request.path === '/auth/permission-debug') {
        next()
        return
      }

      const cookies = parseCookies(request.headers.cookie)
      const platformSessionToken = cookies[platformSessionCookieName] ?? ''

      if (!platformSessionToken) {
        if (platformAuthMode === 'required') {
          throw new HttpError(401, '请先登录 PassAuth')
        }
        next()
        return
      }

      if (!verifyPlatformAccess) {
        if (platformAuthMode === 'required') {
          throw new HttpError(503, 'PassAuth 模块访问校验未配置')
        }
        next()
        return
      }

      const access = await verifyPlatformAccess({
        moduleKey: 'formdesk',
        sessionToken: platformSessionToken,
        debugToken: cookies[permissionDebugCookieName('formdesk')] ?? undefined,
        ...(cookies[READ_ONLY_PREVIEW_COOKIE] ? { previewToken: String(cookies[READ_ONLY_PREVIEW_COOKIE]) } : {}),
      })
      authorizePassAuthPreviewRequest({ access, moduleKey: 'formdesk', method: request.method, expectedPreviewId: request.get('x-trada-preview-id'), hasPreviewToken: Boolean(cookies[READ_ONLY_PREVIEW_COOKIE]), read: readonlyPreviewRead(request.path), createHttpError: (status, message) => new HttpError(status, message) })
      if (access.readonlyPreview && request.get('x-formdesk-preview-user')) throw new HttpError(403, '只读模拟不能叠加其他用户视图')
      if (access.readonlyPreview && !repository.getUserByAuthUserId(access.readonlyPreview.actor.accountId)) throw new HttpError(403, '当前管理员尚未开通 FormDesk，不能模拟此应用')
      const user = platformAuthMode === 'required'
        ? repository.getUserByAuthUserId(access.accountId)
        : repository.getUserByUsername(access.username)

      if (!user) {
        throw new HttpError(403, 'FormDesk 本地账号不存在')
      }

      const authRequest = request as AuthenticatedRequest
      authRequest.currentUser = {
        ...user,
        ...(access.isPlatformAdmin === true ? { role: 'admin' as const } : {}),
        ...(access.roleLabel ? { roleLabel: access.roleLabel } : {}),
      }
      authRequest.platformAccess = { accountId: access.accountId, isPlatformAdmin: access.isPlatformAdmin === true }
      authRequest.readonlyPreview = access.readonlyPreview
      if (access.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
      authRequest.permissionDebug = access.permissionDebug ?? null
      next()
    } catch (error) {
      const verifierError = error instanceof HttpError ? error : normalizePlatformModuleAccessError(error)
      const bridgeStatus =
        platformAuthMode === 'bridge' && !isLocalAuthCompatibilityPath(request.path)
          ? bridgeAuthErrorStatus(verifierError)
          : null
      if (bridgeStatus) {
        next(new HttpError(bridgeStatus, verifierError.message))
        return
      }

      if (platformAuthMode !== 'required' && !parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE]) {
        next()
        return
      }
      next(new HttpError(verifierError.status, verifierError.message))
    }
  })

  app.use('/api', async (request, _, next) => {
    try {
      const targetUserId = request.get('x-formdesk-preview-user')?.trim()
      if (!targetUserId) {
        next()
        return
      }
      if (targetUserId.length > 128) {
        throw new HttpError(400, '预览用户无效')
      }

      const authRequest = request as AuthenticatedRequest
      requirePreferenceAdministrator(repository, authRequest)
      const eligibleAccounts = await listAssignableUsers?.()
      const target = repository.listAssignableUsers(eligibleAccounts).find((user) => user.id === targetUserId)
      const previewUser = target ? repository.listUsers().find((user) => user.id === target.id) : undefined
      if (!previewUser || previewUser.role !== 'user') {
        throw new HttpError(404, '预览用户不存在或已无 FormDesk 访问权限')
      }

      authRequest.previewUser = previewUser
      if (request.path === '/auth/switch-token') {
        throw new HttpError(403, '用户预览模式下不能生成跨应用切换凭据')
      }
      const isReadRequest = request.method === 'GET' || request.method === 'HEAD'
      const isPureDocumentResolve = request.method === 'POST' && request.path === '/document/resolve'
      if (!isReadRequest && !isPureDocumentResolve) {
        throw new HttpError(403, '用户预览模式下不能修改数据')
      }
      next()
    } catch (error) {
      next(error)
    }
  })

  registerFormdeskAuthRoutes(app, { repository, authBridgeSecret, sessionCookieName, sessionCookiePath, secureSessionCookie, platformAuthMode })

  app.use('/api', (request, _, next) => {
    if (request.path === '/auth/login' || request.path === '/auth/bridge-login') {
      next()
      return
    }

    requireUser(request as AuthenticatedRequest)
    next()
  })

  registerFormdeskAccountRoutes(app, { repository, authBridgeSecret, corePool, ...(corePool ? { loadReceivingCatalog: () => fetchCoreFolioCatalog(corePool, repository) } : {}) })

  registerFormdeskPreferenceRoutes(app, { repository, listAssignableUsers, loadPreferenceFolioCatalog })

  registerFormdeskMasterDataRoutes(app, { repository, corePool })

  registerFormdeskDocumentRoutes(app, { repository, renderPdf, folioDocumentSnapshots, corePool })

  app.use('/api', (_request, response) => {
    response.status(404).json({ message: '接口不存在' })
  })

  app.use(
    (
      error: unknown,
      request: express.Request,
      response: express.Response,
      next: express.NextFunction,
    ) => {
      void next
      const frameworkError = frameworkRequestError(error)
      const status = error instanceof HttpError ? error.status : frameworkError?.status ?? 500
      if (shouldRecoverBrowserAuthNavigation(request, status)) {
        response.redirect(tradaAuthRecoveryPath('formdesk', status))
        return
      }
      response.status(status).json({
        message: error instanceof HttpError
          ? error.message
          : frameworkError?.message ?? 'FormDesk 服务暂时不可用，请稍后重试。',
      })
    },
  )

  return app
}
