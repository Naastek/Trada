import express from 'express'

import {
  createPlatformModuleAccessVerifier,
  parsePlatformAuthMode,
  type PlatformAuthMode,
  type VerifyPlatformModuleAccess,
} from '@trada/shared/moduleAccess'
import { resolveDocument } from '../shared/documentResolver.js'
import { applyAutomaticSigningLayers } from '../shared/signingLayers.js'
import type {
  CreateRecordInputMap,
  CreateUserInput,
  ExportDocumentInput,
  ExportDocumentSide,
  MasterDataSet,
  MasterDataResourceName,
  SetUserPasswordInput,
  SigningPresetInput,
  UpdateRecordInputMap,
  UpdateUserInput,
  UserRecord,
} from '../shared/types.js'
import { HttpError } from './httpError.js'
import { renderDocumentPdf } from './documentPdfRenderer.js'
import { requestTimingMiddleware } from './metrics.js'
import type { Repository } from './repository.js'
import { createAuthBridgeToken, verifyAuthBridgeToken } from './authBridge.js'
import { createBootstrapEtag } from './bootstrapCache.js'
import { createModuleAdminRoutes } from './moduleAdminRoutes.js'

type AuthenticatedRequest = express.Request & {
  currentUser?: UserRecord | null
  simulatedUser?: UserRecord | null
  sessionToken?: string
}

export interface CreateAppOptions {
  authBridgeSecret?: string
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  internalPlatformToken?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
  renderPdf?: (input: ReturnType<typeof resolveDocument>, side: ExportDocumentSide) => Promise<Buffer>
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {}
  }

  return Object.fromEntries(
    cookieHeader
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...valueParts] = part.split('=')
        return [name, decodeURIComponent(valueParts.join('='))]
      }),
  )
}

function statusFromError(error: unknown): number {
  if (error instanceof HttpError) {
    return error.status
  }

  if (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number') {
    return error.status
  }

  return 401
}

function requireUser(request: AuthenticatedRequest): UserRecord {
  if (!request.currentUser) {
    throw new HttpError(401, '请先登录')
  }

  return request.currentUser
}

function requireAdmin(request: AuthenticatedRequest): UserRecord {
  const user = requireUser(request)

  if (user.role !== 'admin') {
    throw new HttpError(403, '仅管理员可管理账号')
  }

  return user
}

function effectiveUser(request: AuthenticatedRequest): UserRecord {
  const user = requireUser(request)
  return request.simulatedUser ?? user
}

function requireMutableEffectiveUser(request: AuthenticatedRequest): UserRecord {
  const user = effectiveUser(request)

  if (user.role === 'guest') {
    throw new HttpError(403, '游客账号仅可浏览演示数据')
  }

  return user
}

function buildBootstrapForUsers(
  repository: Repository,
  authenticatedUser: UserRecord,
  currentUser: UserRecord,
  simulatedUser?: UserRecord,
) {
  return {
    currentUser,
    authenticatedUser,
    ...(simulatedUser ? { simulatedUser } : {}),
    masterData: repository.listMasterData(currentUser),
    documentDefaults: {
      operatorName: currentUser.name,
      operatorPhone: currentUser.phone,
    },
    signingPresets: repository.listSigningPresets(currentUser),
  }
}

function buildBootstrap(repository: Repository, request: AuthenticatedRequest) {
  const authenticatedUser = requireUser(request)
  const currentUser = effectiveUser(request)

  return buildBootstrapForUsers(repository, authenticatedUser, currentUser, request.simulatedUser ?? undefined)
}

function extractResource(resource: string): MasterDataResourceName {
  if (
    resource === 'customers' ||
    resource === 'upstreamCompanies' ||
    resource === 'serviceCompanies' ||
    resource === 'products' ||
    resource === 'contracts' ||
    resource === 'warehouses'
  ) {
    return resource
  }

  throw new HttpError(400, '不支持的资料类型')
}

function sideFromParam(value: string): ExportDocumentSide {
  if (value === 'pickup' || value === 'delivery') {
    return value
  }

  throw new HttpError(400, '不支持的导出单据类型')
}

function filenamePart(value: string | null | undefined, fallback: string): string {
  const normalized = (value ?? '').trim().replace(/[\\/:*?"<>|]+/g, '_')

  return normalized || fallback
}

function buildDocumentExportFilename(
  draft: ExportDocumentInput['draft'],
  masterData: Pick<MasterDataSet, 'serviceCompanies'>,
  side: ExportDocumentSide,
): string {
  const documentType = side === 'pickup' ? '提货单' : '送货单'
  const serviceCompanyId =
    side === 'pickup'
      ? draft.pickupServiceCompanyId || draft.serviceCompanyId
      : draft.deliveryServiceCompanyId || draft.serviceCompanyId
  const serviceCompany =
    masterData.serviceCompanies.find((company) => company.id === serviceCompanyId) ?? null
  const serviceCompanyName = serviceCompany?.shortName || serviceCompany?.name
  const date = side === 'pickup' ? draft.pickupDate : draft.arrivalDate

  return [
    documentType,
    filenamePart(serviceCompanyName, '未填抬头'),
    `${filenamePart(draft.originName, '未填起点')}至${filenamePart(draft.destinationName, '未填终点')}`,
    filenamePart(date, '未填日期'),
  ].join('-') + '.pdf'
}

export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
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

  app.use('/api', requestTimingMiddleware())
  app.use(express.json({ limit: '12mb' }))
  app.use('/internal', createModuleAdminRoutes(repository, internalPlatformToken))

  app.use((request, _, next) => {
    const authRequest = request as AuthenticatedRequest
    const token = parseCookies(request.headers.cookie)[sessionCookieName] ?? ''

    authRequest.sessionToken = token
    authRequest.currentUser = repository.getUserBySessionToken(token)
    authRequest.simulatedUser = repository.getSimulatedUserBySessionToken(token)
    next()
  })

  app.use('/api', async (request, _, next) => {
    try {
      if (platformAuthMode === 'off') {
        next()
        return
      }

      const platformSessionToken = parseCookies(request.headers.cookie)[platformSessionCookieName] ?? ''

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
      })
      const user = platformAuthMode === 'required'
        ? repository.getUserByAuthUserId(access.accountId)
        : repository.getUserByUsername(access.username)

      if (!user) {
        throw new HttpError(platformAuthMode === 'required' ? 403 : 401, 'FormDesk 本地账号不存在')
      }

      const authRequest = request as AuthenticatedRequest
      authRequest.currentUser = user
      authRequest.simulatedUser = null
      next()
    } catch (error) {
      if (platformAuthMode !== 'required') {
        next()
        return
      }
      next(new HttpError(statusFromError(error), error instanceof Error ? error.message : 'PassAuth 校验失败'))
    }
  })

  app.post('/api/auth/login', (request, response) => {
    if (platformAuthMode === 'required') {
      throw new HttpError(403, 'FormDesk 已启用 PassAuth 登录')
    }

    const payload = request.body as { username?: string; password?: string }
    const user = repository.authenticateUser(payload.username ?? '', payload.password ?? '')

    if (!user) {
      throw new HttpError(401, '用户名或密码错误')
    }

    const token = repository.createSession(user.id)
    response.cookie(sessionCookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
      maxAge: 1000 * 60 * 60 * 24 * 30,
    })
    response.json({ user })
  })

  app.post('/api/auth/bridge-login', (request, response) => {
    if (platformAuthMode === 'required') {
      throw new HttpError(403, 'FormDesk 已启用 PassAuth 登录')
    }

    const payload = request.body as { token?: string }
    let username = ''

    try {
      username = verifyAuthBridgeToken(payload.token ?? '', authBridgeSecret, 'formdesk').username
    } catch {
      throw new HttpError(401, '登录桥接已失效，请重新登录')
    }

    const user = repository.getUserByUsername(username)

    if (!user) {
      throw new HttpError(401, '账号不存在')
    }

    const token = repository.createSession(user.id)
    response.cookie(sessionCookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
      maxAge: 1000 * 60 * 60 * 24 * 30,
    })
    response.json(buildBootstrapForUsers(repository, user, user))
  })

  app.post('/api/auth/logout', (request, response) => {
    const token = (request as AuthenticatedRequest).sessionToken ?? ''

    if (token) {
      repository.revokeSession(token)
    }

    response.clearCookie(sessionCookieName, { path: sessionCookiePath })
    response.status(204).send()
  })

  app.use('/api', (request, _, next) => {
    if (request.path === '/auth/login' || request.path === '/auth/bridge-login') {
      next()
      return
    }

    requireUser(request as AuthenticatedRequest)
    next()
  })

  app.get('/api/auth/switch-token', (request, response) => {
    const target = request.query.target

    if (target !== 'stoka') {
      throw new HttpError(400, '无效目标系统')
    }

    const user = requireUser(request as AuthenticatedRequest)
    response.json({ token: createAuthBridgeToken({ target, username: user.username }, authBridgeSecret) })
  })

  app.get('/api/bootstrap', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const authenticatedUser = requireUser(authRequest)
    const etag = createBootstrapEtag({
      userId: authenticatedUser.id,
      simulatedUserId: authRequest.simulatedUser?.id ?? '',
      dataVersion: repository.getDataVersion(),
    })

    response.setHeader('ETag', etag)

    if (request.headers['if-none-match'] === etag) {
      response.status(304).send()
      return
    }

    response.json(buildBootstrap(repository, authRequest))
  })

  app.post('/api/auth/impersonation', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requireAdmin(authRequest)

    const payload = request.body as { userId?: string }
    authRequest.simulatedUser = repository.setSessionSimulatedUser(
      authRequest.sessionToken ?? '',
      payload.userId?.trim() ?? '',
    )
    response.json(buildBootstrap(repository, authRequest))
  })

  app.delete('/api/auth/impersonation', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requireAdmin(authRequest)

    repository.setSessionSimulatedUser(authRequest.sessionToken ?? '', null)
    authRequest.simulatedUser = null
    response.json(buildBootstrap(repository, authRequest))
  })

  app.get('/api/users', (request, response) => {
    requireAdmin(request as AuthenticatedRequest)
    response.json(repository.listUsers())
  })

  app.post('/api/users', (request, response) => {
    requireAdmin(request as AuthenticatedRequest)
    response.status(201).json(repository.createUser(request.body as CreateUserInput))
  })

  app.put('/api/users/:id', (request, response) => {
    requireAdmin(request as AuthenticatedRequest)
    response.json(repository.updateUser(request.params.id, request.body as UpdateUserInput))
  })

  app.put('/api/users/:id/password', (request, response) => {
    requireAdmin(request as AuthenticatedRequest)
    const payload = request.body as SetUserPasswordInput

    response.json(repository.setUserPassword(request.params.id, payload.password ?? ''))
  })

  app.post('/api/users/:id/reset-initial-password', (request, response) => {
    requireAdmin(request as AuthenticatedRequest)
    response.json(repository.resetUserToInitialPassword(request.params.id))
  })

  app.get('/api/master-data/:resource', (request, response) => {
    const currentUser = effectiveUser(request as AuthenticatedRequest)

    response.json(repository.listRecords(extractResource(request.params.resource), currentUser))
  })

  app.post('/api/master-data/:resource', (request, response) => {
    const currentUser = requireMutableEffectiveUser(request as AuthenticatedRequest)
    const resource = extractResource(request.params.resource)
    const payload = request.body as CreateRecordInputMap[typeof resource]

    response.status(201).json(repository.createRecord(resource, payload, currentUser))
  })

  app.put('/api/master-data/:resource/:id', (request, response) => {
    const currentUser = requireMutableEffectiveUser(request as AuthenticatedRequest)
    const resource = extractResource(request.params.resource)
    const payload = request.body as UpdateRecordInputMap[typeof resource]

    response.json(repository.updateRecord(resource, request.params.id, payload, currentUser))
  })

  app.delete('/api/master-data/:resource/:id', (request, response) => {
    const currentUser = requireMutableEffectiveUser(request as AuthenticatedRequest)

    repository.deleteRecord(extractResource(request.params.resource), request.params.id, currentUser)
    response.status(204).send()
  })

  app.post('/api/signing-presets', (request, response) => {
    const currentUser = requireMutableEffectiveUser(request as AuthenticatedRequest)

    response.status(201).json(repository.createSigningPreset(request.body as SigningPresetInput, currentUser))
  })

  app.put('/api/signing-presets/:id', (request, response) => {
    const currentUser = requireMutableEffectiveUser(request as AuthenticatedRequest)

    response.json(repository.updateSigningPreset(request.params.id, request.body as SigningPresetInput, currentUser))
  })

  app.delete('/api/signing-presets/:id', (request, response) => {
    const currentUser = requireMutableEffectiveUser(request as AuthenticatedRequest)

    repository.deleteSigningPreset(request.params.id, currentUser)
    response.status(204).send()
  })

  app.post('/api/document/resolve', (request, response) => {
    const currentUser = effectiveUser(request as AuthenticatedRequest)
    const payload = request.body as ExportDocumentInput
    const bootstrap = {
      currentUser,
      masterData: repository.listMasterData(currentUser),
      documentDefaults: {
        operatorName: currentUser.name,
        operatorPhone: currentUser.phone,
      },
      signingPresets: repository.listSigningPresets(currentUser),
    }

    response.json(
      resolveDocument(
        bootstrap,
        payload.draft,
        applyAutomaticSigningLayers(bootstrap, payload.draft, payload.signatureLayers),
      ),
    )
  })

  app.post('/api/document-export/pdf/:side', async (request, response, next) => {
    try {
      const currentUser = requireMutableEffectiveUser(request as AuthenticatedRequest)
      const side = sideFromParam(request.params.side)
      const payload = request.body as ExportDocumentInput
      const bootstrap = {
        currentUser,
        masterData: repository.listMasterData(currentUser),
        documentDefaults: {
          operatorName: currentUser.name,
          operatorPhone: currentUser.phone,
        },
        signingPresets: repository.listSigningPresets(currentUser),
      }
      const resolved = resolveDocument(
        bootstrap,
        payload.draft,
        applyAutomaticSigningLayers(bootstrap, payload.draft, payload.signatureLayers),
      )
      const buffer = await renderPdf(resolved, side)
      const filename = buildDocumentExportFilename(payload.draft, bootstrap.masterData, side)

      response.setHeader('Content-Type', 'application/pdf')
      response.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      )
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  app.use(
    (
      error: unknown,
      _: express.Request,
      response: express.Response,
      next: express.NextFunction,
    ) => {
      void next
      const status = error instanceof HttpError ? error.status : 400
      response.status(status).json({
        message: error instanceof Error ? error.message : '请求失败',
      })
    },
  )

  return app
}
