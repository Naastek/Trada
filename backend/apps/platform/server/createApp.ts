import { isReadonlyPreviewBlockedMethod } from '@trada/backend-kit/readonlyPreviewPolicy'
import { SharedIdentityError } from '@trada/feishu-identity'
import express from 'express'

import { getTradaApp } from '@trada/shared/appManifest'
import { PLATFORM_INTERNAL_AUTH_REJECTED_HEADER, READ_ONLY_PREVIEW_COOKIE } from '@trada/shared/moduleAccess'
import { tradaAuthRecoveryPath } from '@trada/shared/runtimeTopology'
import { registerAccountPermissionRoutes } from './accountPermissionRoutes.js'
import { registerAccountRoutes } from './accountRoutes.js'
import { createAppContext } from './appContext.js'
import { registerAuthRoutes } from './authRoutes.js'
import type { AuthenticatedRequest, CreateAppOptions } from './createAppTypes.js'
import {
  PlatformAdminOperationLockReleaseError,
  PlatformAdminOperationLockTimeoutError,
  PlatformAdminOperationLockUnavailableError,
} from './db/adminOperationLock.js'
import {
  AccountMutationConflictError,
  DuplicatePlatformUsernameError,
  DuplicateRoleTemplateNameError,
  InvalidReportingHierarchyError,
  LastActivePlatformAdminError,
  PlatformCommitOutcomeUnknownError,
  PlatformRepositoryUnavailableError,
  RoleTemplateNotFoundError,
  type PlatformRepository,
} from './db/repository.js'
import { registerFeishuIdentityRoutes } from './feishuIdentityRoutes.js'
import { registerInternalRoutes } from './internalRoutes.js'
import { registerOrgRoleRoutes } from './orgRoleRoutes.js'
import { registerSoftwareAccessRoutes } from './softwareAccessRoutes.js'
import { ModuleAdminHttpError } from './moduleAdminClient.js'
import { ONLINE_PRESENCE_PATHS } from './onlinePresence.js'
import { registerPreviewRoutes } from './previewRoutes.js'
import { moduleErrorMessage, shouldRecoverBrowserAuthNavigation, statusFromError } from './profileSupport.js'
import {
  HttpError,
  InternalTokenRejectedError,
  isAllowedMutationOrigin,
  parseCookies,
  PASSWORD_CHANGE_ALLOWED_PATHS,
  ProfileReconciliationRequiredError,
  requireAccount,
  requireInternalToken,
  SAFE_HTTP_METHODS,
} from './routeSupport.js'
import { ThemePreferenceHttpError } from './themePreferenceRoutes.js'
import { TableViewPreferenceHttpError } from './tableViewPreferenceRoutes.js'
export type { CreateAppOptions } from './createAppTypes.js'

export function createApp(repository: PlatformRepository, options: CreateAppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  const ctx = createAppContext(repository, options)
  const { sessionCookieName, internalToken, allowedMutationOrigins, setSessionCookie, previewContext } = ctx
  app.set('trust proxy', options.trustProxy ?? false)
  // The encrypted Feishu signature covers the exact request bytes. Mount its
  // opaque router before any JSON parser or session middleware changes them.
  if (options.feishuIngress) app.use('/api/passauth/integrations/feishu/events', options.feishuIngress)
  const appDefinition = getTradaApp('passauth')
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })
  app.use(express.json({ limit: '1mb' }))

  app.use((request, response, next) => {
    const authRequest = request as AuthenticatedRequest
    const token = parseCookies(request.headers.cookie)[sessionCookieName] ?? ''
    const session = repository.getSession(token)
    const currentAccount = session?.account ?? null

    authRequest.sessionToken = token
    authRequest.trustedSession = session?.trusted
    authRequest.currentAccount = currentAccount
    if (session && !session.trusted && !['/api/auth/session', '/api/auth/login', '/api/auth/logout', '/api/auth/password'].includes(request.path) &&
        !ONLINE_PRESENCE_PATHS.has(request.path) &&
        repository.refreshSessionToken(token)) {
      setSessionCookie(response, token)
    }

    const previewRecovery = request.path === '/api/passauth/readonly-preview' && (request.method === 'GET' || request.method === 'DELETE')
    if (currentAccount?.mustChangePassword && !PASSWORD_CHANGE_ALLOWED_PATHS.has(request.path) && !previewRecovery) {
      next(new HttpError(401, '请先在 PassAuth 修改临时密码'))
      return
    }
    next()
  })

  app.use((request, _response, next) => {
    if (SAFE_HTTP_METHODS.has(request.method)) {
      next()
      return
    }

    if (!(request as AuthenticatedRequest).currentAccount) {
      next()
      return
    }

    if (!isAllowedMutationOrigin(request, allowedMutationOrigins)) {
      next(new HttpError(403, '请求来源无效'))
      return
    }

    next()
  })


  const BLOCKED_PASSAUTH_PREVIEW_READ_PATH = /^\/api\/(?:auth\/trusted-devices|passauth\/accounts\/[^/]+\/trusted-devices|auth\/preferences\/table-views(?:\/[^/]+)?)$/

  registerPreviewRoutes(app, ctx)
  app.use((request, response, next) => {
    if (!parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE]) {
      const expected = request.get('x-trada-preview-id')
      if (expected && expected !== 'none' && !request.path.startsWith('/internal/')) { next(new HttpError(403, '模拟视图已变化，请刷新页面')); return }
      next(); return
    }
    response.set('Cache-Control', 'no-store')
    // Session keepalive, online presence, and internal verification are control operations, not target business writes.
    if (request.path.startsWith('/internal/') || request.path === '/api/auth/session' || ONLINE_PRESENCE_PATHS.has(request.path)) { next(); return }
    if (request.method === 'POST' && request.path === '/api/auth/logout') {
      try {
        const context = previewContext(request)
        if (!context || request.get('x-trada-preview-id') !== context.id) throw new HttpError(403, '模拟视图已变化，请刷新页面')
        next()
      } catch (error) { next(error) }
      return
    }
    if (!isReadonlyPreviewBlockedMethod(request.method)) {
      if (BLOCKED_PASSAUTH_PREVIEW_READ_PATH.test(request.path)) {
        next(new HttpError(403, '此内容不在只读模拟的可查看范围内'))
        return
      }
      try {
        const context = previewContext(request)
        if (!context || request.get('x-trada-preview-id') !== context.id) throw new HttpError(403, '模拟视图已变化，请刷新页面')
        const target = repository.getAccountById(context.target.accountId)
        if (!target) throw new HttpError(403, '只读模拟会话已失效，请退出模拟')
        const authRequest = request as AuthenticatedRequest
        authRequest.readonlyPreview = context
        authRequest.currentAccount = target
        next()
      } catch (error) { next(error) }
      return
    }
    next(new HttpError(403, '只读模拟中不能执行此操作，请先退出模拟'))
  })

  registerFeishuIdentityRoutes(app, repository, options.feishuIdentity, {
    account: requireAccount,
    internal: (request) => requireInternalToken(request, internalToken),
    previewContext,
    hasPreviewCookie: (request) => Boolean(parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE]),
    error: (status, message) => new HttpError(status, message),
  })


  registerAuthRoutes(app, ctx)
  registerAccountRoutes(app, ctx)
  registerAccountPermissionRoutes(app, ctx)
  registerOrgRoleRoutes(app, ctx)
  registerSoftwareAccessRoutes(app, ctx)
  registerInternalRoutes(app, ctx)
  app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (response.headersSent) {
      next(error)
      return
    }

    if (error instanceof InternalTokenRejectedError) {
      response.set(PLATFORM_INTERNAL_AUTH_REJECTED_HEADER, '1')
    }

    if (error instanceof SharedIdentityError) {
      response.status(error.status).json({message:error.message})
      return
    }
    if (error instanceof ThemePreferenceHttpError) {
      response.status(error.status).json({ message: error.message, ...(error.code ? { code: error.code } : {}) })
      return
    }
    if (error instanceof TableViewPreferenceHttpError) {
      response.status(error.status).json({ message: error.message, ...(error.code ? { code: error.code } : {}) })
      return
    }
    if (error instanceof HttpError) {
      if (shouldRecoverBrowserAuthNavigation(request, error.status)) {
        response.redirect(tradaAuthRecoveryPath('passauth', error.status))
        return
      }
      response.status(error.status).json({ message: error.message })
      return
    }

    if (error instanceof ModuleAdminHttpError) {
      if (shouldRecoverBrowserAuthNavigation(request, error.status)) {
        response.redirect(tradaAuthRecoveryPath('passauth', error.status))
        return
      }
      response.status(error.status).json({ message: moduleErrorMessage(error) })
      return
    }

    if (error instanceof LastActivePlatformAdminError) {
      response.status(400).json({ message: error.message })
      return
    }

    if (error instanceof AccountMutationConflictError) {
      response.status(409).json({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      return
    }

    if (error instanceof DuplicatePlatformUsernameError) {
      response.status(409).json({ message: '账号用户名已存在' })
      return
    }

    if (error instanceof DuplicateRoleTemplateNameError) {
      response.status(409).json({ message: error.message })
      return
    }

    if (error instanceof RoleTemplateNotFoundError) {
      response.status(404).json({ message: error.message })
      return
    }

    if (error instanceof InvalidReportingHierarchyError) {
      response.status(400).json({ message: error.message })
      return
    }

    if (error instanceof ProfileReconciliationRequiredError) {
      response.status(503).json({
        message: error.message,
        ...(error.committed ? { committed: true, retryable: false } : {}),
      })
      return
    }

    if (error instanceof PlatformCommitOutcomeUnknownError) {
      response.status(500).json({
        message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
        code: error.code,
        retryable: error.retryable,
      })
      return
    }

    if (error instanceof PlatformRepositoryUnavailableError) {
      response.status(503).json({
        message: 'PassAuth 数据服务暂不可用，请联系管理员检查服务状态',
        code: error.code,
        retryable: error.retryable,
      })
      return
    }

    if (error instanceof PlatformAdminOperationLockTimeoutError) {
      response.status(503).json({
        message: error.message,
        code: error.code,
        retryable: error.retryable,
      })
      return
    }

    if (error instanceof PlatformAdminOperationLockReleaseError) {
      response.status(503).json({
        message: error.message,
        code: error.code,
        committed: error.committed,
        retryable: error.retryable,
      })
      return
    }

    if (error instanceof PlatformAdminOperationLockUnavailableError) {
      response.status(503).json({
        message: error.message,
        code: error.code,
        retryable: error.retryable,
      })
      return
    }

    const status = statusFromError(error)

    if (status) {
      if (shouldRecoverBrowserAuthNavigation(request, status)) {
        response.redirect(tradaAuthRecoveryPath('passauth', status))
        return
      }
      response.status(status).json({ message: '请求内容无效' })
      return
    }

    response.status(500).json({ message: 'PassAuth 服务异常' })
  })

  return app
}
