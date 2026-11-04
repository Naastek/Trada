import {
permissionDebugCookieName,
type PlatformAuthMode
} from '@trada/shared/moduleAccess'
import { TRADA_DEPLOY_BASE_PATHS,withoutTrailingSlash } from '@trada/shared/runtimeTopology'
import express from 'express'
import { verifyAuthBridgeToken } from './authBridge.js'
import { buildBootstrapForUsers,withModulePermissions,type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

export function registerFormdeskAuthRoutes(app: express.Express, ctx: {
  repository: Repository
  authBridgeSecret: string
  sessionCookieName: string
  sessionCookiePath: string
  secureSessionCookie: boolean
  platformAuthMode: PlatformAuthMode
}) {
  const { repository, authBridgeSecret, sessionCookieName, sessionCookiePath, secureSessionCookie, platformAuthMode } = ctx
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
    response.json({ user: withModulePermissions(repository, user) })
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

  app.delete('/api/auth/permission-debug', (_request, response) => {
    response.clearCookie(permissionDebugCookieName('formdesk'), {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.formdesk),
    })
    response.json({ ok: true })
  })

}
