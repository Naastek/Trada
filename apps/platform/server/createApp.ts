import express from 'express'

import { verifyPassword } from './auth/password.js'
import { toPublicAccount, type PlatformRepository } from './db/repository.js'

interface AuthenticatedRequest extends express.Request {
  currentAccount?: ReturnType<PlatformRepository['getAccountBySessionToken']>
  sessionToken?: string
}

export interface CreateAppOptions {
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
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

function requireAccount(request: AuthenticatedRequest) {
  if (!request.currentAccount) {
    throw new HttpError(401, '请先登录 PassAuth')
  }

  return request.currentAccount
}

export function createApp(repository: PlatformRepository, options: CreateAppOptions = {}) {
  const app = express()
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
    const payload = request.body as { username?: string; password?: string }
    const account = repository.authenticateAccount(payload.username ?? '', payload.password ?? '')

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
    const payload = request.body as { currentPassword?: string; newPassword?: string }
    const newPassword = payload.newPassword?.trim() ?? ''

    if (!verifyPassword(payload.currentPassword ?? '', account.passwordHash)) {
      throw new HttpError(400, '当前密码错误')
    }

    if (newPassword.length < 8) {
      throw new HttpError(400, '新密码至少需要 8 个字符')
    }

    repository.setAccountPassword(account.id, newPassword)
    response.json({ ok: true })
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

    response.status(500).json({ message: 'PassAuth 服务异常' })
  })

  return app
}
