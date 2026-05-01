import express from 'express'

import { parseModuleKey, type ModuleKey } from '@trada/shared/moduleAccess'
import { verifyPassword } from './auth/password.js'
import { toPublicAccount, type PlatformAccountStatus, type PlatformRepository } from './db/repository.js'
import type { ModuleAdapters, ModuleAdapterResult } from './modules/moduleAdapter.js'
import { unavailableModule } from './modules/moduleAdapter.js'

interface AuthenticatedRequest extends express.Request {
  currentAccount?: ReturnType<PlatformRepository['getAccountBySessionToken']>
  sessionToken?: string
}

export interface CreateAppOptions {
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
  moduleAdapters?: ModuleAdapters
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

function stringArrayField(payload: Record<string, unknown>, key: string): string[] {
  const value = payload[key]

  if (!Array.isArray(value)) {
    throw new HttpError(400, '字段格式无效')
  }

  return value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
}

function accountStatusField(payload: Record<string, unknown>, key: string): PlatformAccountStatus {
  const value = payload[key]

  if (value === 'active' || value === 'disabled') {
    return value
  }

  throw new HttpError(400, '账号状态无效')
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

function recordModuleAdapterAudit(
  repository: PlatformRepository,
  actorAccountId: string,
  targetAccountId: string,
  action: string,
  moduleKey: ModuleKey,
  result: ModuleAdapterResult<unknown>,
) {
  repository.recordAuditLog({
    actorAccountId,
    targetAccountId,
    action,
    moduleKey,
    detail: result.available
      ? { outcome: 'success' }
      : { outcome: 'failure', status: result.status, message: result.message },
  })
}

export function createApp(repository: PlatformRepository, options: CreateAppOptions = {}) {
  const app = express()
  const moduleAdapters = options.moduleAdapters ?? {}
  const sessionCookieName = options.sessionCookieName ?? 'passauth_session'
  const sessionCookiePath = options.sessionCookiePath ?? '/'
  const secureSessionCookie = options.secureSessionCookie ?? false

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
    response.json({ account: toPublicAccount(account) })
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
    response.json({ account: account ? toPublicAccount(account) : null })
  })

  app.post('/api/auth/password', (request, response) => {
    const account = requireAccount(request as AuthenticatedRequest)
    const payload = request.body

    if (!isPlainObject(payload)) {
      throw new HttpError(400, '请求内容无效')
    }

    const currentPassword = stringField(payload, 'currentPassword')
    const newPassword = stringField(payload, 'newPassword').trim()

    if (!verifyPassword(currentPassword, account.passwordHash)) {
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
      accounts: repository.listAccounts().map((account) => ({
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

  app.get('/api/passauth/accounts/:id/module-permissions', async (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const formdesk = moduleAdapters.formdesk
      ? await moduleAdapters.formdesk.getProfile(account.id)
      : unavailableModule('formdesk')
    const stoka = moduleAdapters.stoka
      ? await moduleAdapters.stoka.getProfile(account.id)
      : unavailableModule('stoka')

    response.json({
      modules: {
        formdesk,
        stoka,
      },
    })
  })

  app.put('/api/passauth/accounts/:id/module-permissions/formdesk/profile', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const payload = isPlainObject(request.body) ? request.body : {}
    const result = moduleAdapters.formdesk
      ? await moduleAdapters.formdesk.updateProfile(account.id, {
          actorAuthUserId: actor.id,
          displayName: stringField(payload, 'displayName') || undefined,
          name: stringField(payload, 'name') || undefined,
          phone: stringField(payload, 'phone') || undefined,
          signatureImage: stringField(payload, 'signatureImage') || undefined,
        })
      : unavailableModule('formdesk')

    recordModuleAdapterAudit(repository, actor.id, account.id, 'module.formdesk.profile.update', 'formdesk', result)
    response.status(result.available ? 200 : result.status).json({ result })
  })

  app.put('/api/passauth/accounts/:id/module-permissions/formdesk/customer-permissions', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const payload = isPlainObject(request.body) ? request.body : {}

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名后修改 FormDesk 客户权限')
    }

    const result = moduleAdapters.formdesk
      ? await moduleAdapters.formdesk.updateCustomerPermissions(account.id, {
          actorAuthUserId: actor.id,
          customerIds: stringArrayField(payload, 'customerIds'),
        })
      : unavailableModule('formdesk')

    recordModuleAdapterAudit(
      repository,
      actor.id,
      account.id,
      'module.formdesk.customer_permissions.update',
      'formdesk',
      result,
    )
    response.status(result.available ? 200 : result.status).json({ result })
  })

  app.put('/api/passauth/accounts/:id/module-permissions/stoka/role', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const payload = isPlainObject(request.body) ? request.body : {}

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名后修改 Stoka 角色')
    }

    const result = moduleAdapters.stoka
      ? await moduleAdapters.stoka.updateRole(account.id, {
          actorAuthUserId: actor.id,
          displayName: stringField(payload, 'displayName') || undefined,
          role: stringField(payload, 'role'),
          status: stringField(payload, 'status') || undefined,
        })
      : unavailableModule('stoka')

    recordModuleAdapterAudit(repository, actor.id, account.id, 'module.stoka.role.update', 'stoka', result)
    response.status(result.available ? 200 : result.status).json({ result })
  })

  app.put('/api/passauth/accounts/:id/module-permissions/stoka/module-permissions', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const payload = isPlainObject(request.body) ? request.body : {}

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名后修改 Stoka 模块权限')
    }

    const result = moduleAdapters.stoka
      ? await moduleAdapters.stoka.updateModulePermissions(account.id, {
          actorAuthUserId: actor.id,
          role: stringField(payload, 'role'),
        })
      : unavailableModule('stoka')

    recordModuleAdapterAudit(repository, actor.id, account.id, 'module.stoka.module_permissions.update', 'stoka', result)
    response.status(result.available ? 200 : result.status).json({ result })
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

    const status = statusFromError(error)

    if (status) {
      response.status(status).json({ message: '请求内容无效' })
      return
    }

    response.status(500).json({ message: 'PassAuth 服务异常' })
  })

  return app
}
