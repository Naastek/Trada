import express from 'express'

import { parseModuleKey, type ModuleKey } from '@trada/shared/moduleAccess'
import { toPublicAccount, type PlatformAccountStatus, type PlatformRepository } from './db/repository.js'
import { ModuleAdminHttpError, type ModuleAdminClient, type StokaLocalStatus, type StokaRole } from './moduleAdminClient.js'

interface AuthenticatedRequest extends express.Request {
  currentAccount?: ReturnType<PlatformRepository['getAccountBySessionToken']>
  sessionToken?: string
}

export interface CreateAppOptions {
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
  moduleAdminClient?: ModuleAdminClient | null
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {}
  }

  const cookies: Record<string, string> = {}

  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()

    if (!trimmed) {
      continue
    }

    const [name, ...valueParts] = trimmed.split('=')

    if (!name) {
      continue
    }

    try {
      cookies[name] = decodeURIComponent(valueParts.join('='))
    } catch {
      continue
    }
  }

  return cookies
}

function requireAccount(request: AuthenticatedRequest) {
  if (!request.currentAccount) {
    throw new HttpError(401, '请先登录 PassAuth')
  }

  return request.currentAccount
}

function requirePlatformAdmin(request: AuthenticatedRequest) {
  const account = requireAccount(request)

  if (!account.isPlatformAdmin) {
    throw new HttpError(403, '仅 PassAuth 管理员可管理模块授权')
  }

  return account
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]

  return typeof value === 'string' ? value : ''
}

function booleanField(payload: Record<string, unknown>, key: string): boolean {
  const value = payload[key]

  if (typeof value === 'boolean') {
    return value
  }

  throw new HttpError(400, '模块授权状态必须是布尔值')
}

function accountStatusField(payload: Record<string, unknown>, key: string): PlatformAccountStatus {
  const value = payload[key]

  if (value === 'active' || value === 'disabled') {
    return value
  }

  throw new HttpError(400, '账号状态无效')
}

function stokaRoleField(payload: Record<string, unknown>, key: string): StokaRole {
  const value = payload[key]

  if (
    value === 'admin' ||
    value === 'planner' ||
    value === 'upstream_china' ||
    value === 'upstream_singapore' ||
    value === 'dashboard_viewer'
  ) {
    return value
  }

  throw new HttpError(400, 'Stoka 角色无效')
}

function stokaStatusField(payload: Record<string, unknown>, key: string): StokaLocalStatus | undefined {
  const value = payload[key]

  if (value == null || value === '') {
    return undefined
  }

  if (value === 'active' || value === 'inactive') {
    return value
  }

  throw new HttpError(400, 'Stoka 本地状态无效')
}

function stringArrayField(payload: Record<string, unknown>, key: string): string[] {
  const value = payload[key]

  if (!Array.isArray(value)) {
    throw new HttpError(400, '客户权限必须是字符串数组')
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, '客户权限必须是字符串数组')
    }

    return item.trim()
  })
}

function moduleKeyFromParam(value: string): ModuleKey {
  const moduleKey = parseModuleKey(value)

  if (!moduleKey) {
    throw new HttpError(404, '模块不存在')
  }

  return moduleKey
}

function statusFromError(error: unknown): number | null {
  if (!isPlainObject(error)) {
    return null
  }

  const status = error.status ?? error.statusCode

  return typeof status === 'number' && status >= 400 && status < 500 ? status : null
}

function toCurrentAccount(repository: PlatformRepository, account: ReturnType<PlatformRepository['getAccountById']>) {
  if (!account) {
    return null
  }

  return {
    ...toPublicAccount(account),
    grants: repository.listModuleGrants(account.id),
  }
}

export function createApp(repository: PlatformRepository, options: CreateAppOptions = {}) {
  const app = express()
  const sessionCookieName = options.sessionCookieName ?? 'passauth_session'
  const sessionCookiePath = options.sessionCookiePath ?? '/'
  const secureSessionCookie = options.secureSessionCookie ?? false
  const moduleAdminClient = options.moduleAdminClient ?? null

  app.use(express.json({ limit: '1mb' }))

  app.use((request, _, next) => {
    const authRequest = request as AuthenticatedRequest
    const token = parseCookies(request.headers.cookie)[sessionCookieName] ?? ''

    authRequest.sessionToken = token
    authRequest.currentAccount = repository.getAccountBySessionToken(token)
    next()
  })

  app.post('/api/auth/login', (request, response) => {
    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.authenticateAccount(stringField(payload, 'username'), stringField(payload, 'password'))

    if (!account) {
      throw new HttpError(401, '用户名或密码错误')
    }

    const token = repository.createSession(account.id)
    response.cookie(sessionCookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
      maxAge: 1000 * 60 * 60 * 24 * 30,
    })
    response.json({ account: toCurrentAccount(repository, account) })
  })

  app.post('/api/auth/logout', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    repository.revokeSessionToken(authRequest.sessionToken ?? '')
    response.clearCookie(sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
    })
    response.json({ ok: true })
  })

  app.get('/api/auth/me', (request, response) => {
    const account = (request as AuthenticatedRequest).currentAccount
    response.json({ account: toCurrentAccount(repository, account ?? null) })
  })

  app.post('/api/auth/password', (request, response) => {
    const account = requireAccount(request as AuthenticatedRequest)
    const payload = request.body

    if (!isPlainObject(payload)) {
      throw new HttpError(400, '请求内容无效')
    }

    const currentPassword = stringField(payload, 'currentPassword')
    const newPassword = stringField(payload, 'newPassword').trim()

    if (repository.authenticateAccount(account.username, currentPassword)?.id !== account.id) {
      throw new HttpError(400, '当前密码错误')
    }

    if (newPassword.length < 8) {
      throw new HttpError(400, '新密码至少需要 8 个字符')
    }

    repository.setAccountPassword(account.id, newPassword)
    repository.revokeSessionsForAccount(account.id)
    response.clearCookie(sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
    })
    response.json({ ok: true })
  })

  app.get('/api/passauth/accounts', (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    response.json({
      accounts: repository
        .listAccounts()
        .filter((account) => !(account.username === 'admin' && account.status === 'disabled'))
        .map((account) => ({
          ...toPublicAccount(account),
          grants: repository.listModuleGrants(account.id),
        })),
    })
  })

  app.patch('/api/passauth/accounts/:id/status', (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    const status = accountStatusField(payload, 'status')

    if (status === 'disabled' && account.id === actor.id) {
      throw new HttpError(400, '当前管理员不能禁用自己的共享账号')
    }

    if (status === 'disabled' && account.isPlatformAdmin && repository.countActivePlatformAdmins() <= 1) {
      throw new HttpError(400, '不能禁用最后一个启用的 PassAuth 管理员')
    }

    response.json({ account: toPublicAccount(repository.setAccountStatus(account.id, status)) })
  })

  app.post('/api/passauth/accounts/:id/password-reset', (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)
    const newPassword = stringField(payload, 'newPassword').trim()

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (account.id === actor.id) {
      throw new HttpError(400, '当前管理员不能重置自己的共享密码')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    if (newPassword.length < 8) {
      throw new HttpError(400, '临时密码至少需要 8 个字符')
    }

    repository.setAccountPassword(account.id, newPassword)
    repository.revokeSessionsForAccount(account.id)
    response.json({ ok: true })
  })

  app.get('/api/passauth/accounts/:id/module-grants', (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    response.json({ grants: repository.listModuleGrants(account.id) })
  })

  app.get('/api/passauth/accounts/:id/business-permissions', async (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient) {
      throw new HttpError(503, '模块权限管理未配置')
    }

    const [formdesk, stoka] = await Promise.all([
      moduleAdminClient.getFormDeskPermissions(account.id),
      moduleAdminClient.getStokaPermissions(account.id),
    ])

    response.json({ formdesk, stoka })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/customer-permissions', async (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient) {
      throw new HttpError(503, '模块权限管理未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    const profile = await moduleAdminClient.setFormDeskCustomerPermissions(
      account.id,
      stringArrayField(payload, 'customerIds'),
    )

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/role', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient) {
      throw new HttpError(503, '模块权限管理未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    const profile = await moduleAdminClient.setStokaRole(account.id, {
      actorAuthUserId: actor.id,
      role: stokaRoleField(payload, 'role'),
      status: stokaStatusField(payload, 'status'),
    })

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/module-grants/:moduleKey', (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const enabled = booleanField(payload, 'enabled')

    if (!enabled && stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名后撤销模块访问')
    }

    response.json({ grant: repository.setModuleGrant(account.id, moduleKey, enabled) })
  })

  app.get('/internal/passauth/module-access/:moduleKey', (request, response) => {
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const account = requireAccount(request as AuthenticatedRequest)
    const grant = repository.getModuleGrant(account.id, moduleKey)

    if (!grant.enabled) {
      throw new HttpError(403, '模块访问未启用')
    }

    response.json({
      access: {
        accountId: account.id,
        username: account.username,
        moduleKey,
      },
    })
  })

  app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (response.headersSent) {
      next(error)
      return
    }

    if (error instanceof HttpError) {
      response.status(error.status).json({ message: error.message })
      return
    }

    if (error instanceof ModuleAdminHttpError) {
      response.status(error.status).json({ message: error.message })
      return
    }

    const status = statusFromError(error)

    if (status) {
      response.status(status).json({ message: '请求内容无效' })
      return
    }

    response.status(500).json({ message: 'PassAuth 服务异常' })
  })

  return app
}
