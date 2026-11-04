import express from 'express'

import { READ_ONLY_PREVIEW_COOKIE } from '@trada/shared/moduleAccess'
import { isPlainObject, stringField } from './accountFieldParsers.js'
import { toCurrentAccount } from './accountPresentation.js'
import type { AppContext } from './appContext.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import { AccountMutationConflictError } from './db/repository.js'
import { permissionDebugAccount, requireStrongPassword } from './profileSupport.js'
import { HttpError, parseCookies, requireAccount } from './routeSupport.js'
import { registerThemePreferenceRoutes } from './themePreferenceRoutes.js'

export function registerAuthRoutes(app: express.Express, ctx: AppContext) {
  const { repository, sessionCookieName, sessionCookiePath, secureSessionCookie, moduleAdminClient, loginRateLimiter, loginIpRateLimiter, loginAccountRateLimiter, serializeAccountMutation, setSessionCookie, previewContext } = ctx
  app.post('/api/auth/login', async (request, response) => {
    const payload = isPlainObject(request.body) ? request.body : {}
    const username = stringField(payload, 'username')
    const password = stringField(payload, 'password')
    const clientIp = request.ip ?? request.socket.remoteAddress ?? ''
    const rateLimitKey = `${clientIp}\n${username.trim().toLowerCase()}`
    const ipRateLimitKey = clientIp
    const accountRateLimitKey = username.trim().toLowerCase()

    const verdict = loginRateLimiter.check(rateLimitKey)
    const ipVerdict = loginIpRateLimiter.check(ipRateLimitKey)
    const accountVerdict = loginAccountRateLimiter.check(accountRateLimitKey)

    const blockedVerdict = !ipVerdict.allowed
      ? ipVerdict
      : !accountVerdict.allowed
        ? accountVerdict
        : !verdict.allowed
          ? verdict
          : null

    if (blockedVerdict) {
      response.setHeader('Retry-After', String(blockedVerdict.retryAfterSeconds))
      throw new HttpError(429, '登录尝试过于频繁，请稍后再试')
    }

    const knownAccountBeforeAuthentication = repository.getAccountByUsername(username)
    const login = async () => {
      const account = await repository.authenticateAccount(username, password)
      if (!account) return null

      const token = repository.createSessionWithAudit(account.id, {
        passwordHash: account.passwordHash,
        status: account.status,
      }, {
        actorAccountId: account.id,
        action: 'login_success',
        detail: {
          username: account.username,
          displayName: account.displayName.trim() || account.username,
          userAgent: request.get('user-agent') ?? '',
        },
      })
      return { account, token }
    }
    const authenticatedLogin = knownAccountBeforeAuthentication
      ? await serializeAccountMutation(knownAccountBeforeAuthentication.id, login)
      : await login()

    if (!authenticatedLogin) {
      loginIpRateLimiter.recordFailure(ipRateLimitKey)
      const knownAccount = repository.getAccountByUsername(username)
      if (knownAccount) {
        loginRateLimiter.recordFailure(rateLimitKey)
        loginAccountRateLimiter.recordFailure(accountRateLimitKey)
        repository.recordAuditLog({
          actorAccountId: knownAccount.id,
          targetAccountId: knownAccount.id,
          action: 'login_failed',
          detail: {
            username: knownAccount.username,
            userAgent: request.get('user-agent') ?? '',
          },
        })
      }
      throw new HttpError(401, '用户名或密码错误')
    }

    loginRateLimiter.reset(rateLimitKey)
    loginAccountRateLimiter.reset(accountRateLimitKey)
    setSessionCookie(response, authenticatedLogin.token)
    response.json({
      account: await toCurrentAccount(repository, moduleAdminClient, authenticatedLogin.account),
    })
  })

  app.post('/api/auth/logout', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    repository.readonlyPreview().end(parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE] ?? '', authRequest.sessionToken ?? '')
    repository.revokeSessionToken(authRequest.sessionToken ?? '')
    response.clearCookie(READ_ONLY_PREVIEW_COOKIE, { httpOnly: true, sameSite: 'lax', secure: secureSessionCookie, path: sessionCookiePath })
    response.clearCookie(sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
    })
    response.json({ ok: true })
  })

  app.get('/api/auth/me', async (request, response) => {
    const preview = previewContext(request)
    if (preview) {
      const target = repository.getAccountById(preview.target.accountId)!
      response.set('Cache-Control', 'no-store').json({ account: { ...permissionDebugAccount(target), id: target.id,
        isPlatformAdmin: target.isPlatformAdmin, status: target.status,
        grants: repository.listModuleGrants(target.id), readonlyPreview: preview } })
      return
    }
    const account = (request as AuthenticatedRequest).currentAccount
    response.json({ account: await toCurrentAccount(repository, moduleAdminClient, account ?? null) })
  })

  registerThemePreferenceRoutes(app, repository, requireAccount)

  app.post('/api/auth/password', async (request, response) => {
    const account = requireAccount(request as AuthenticatedRequest)
    const payload = request.body

    if (!isPlainObject(payload)) {
      throw new HttpError(400, '请求内容无效')
    }

    const currentPassword = stringField(payload, 'currentPassword')
    const newPassword = stringField(payload, 'newPassword')
    requireStrongPassword(newPassword)

    await serializeAccountMutation(account.id, async () => {
      const currentAccount = repository.getAccountById(account.id)
      if (!currentAccount || currentAccount.status !== 'active') {
        throw new AccountMutationConflictError()
      }

      const authenticatedAccount = await repository.authenticateAccount(currentAccount.username, currentPassword)
      if (authenticatedAccount?.id !== currentAccount.id) {
        throw new HttpError(400, '当前密码错误')
      }

      await repository.setAccountPasswordWithAudit(currentAccount.id, newPassword, {
        mustChangePassword: false,
        expectedPasswordHash: authenticatedAccount.passwordHash,
        expectedStatus: authenticatedAccount.status,
      }, {
        actorAccountId: currentAccount.id,
        targetAccountId: currentAccount.id,
        action: 'change_own_shared_password',
        detail: {
          username: currentAccount.username,
          mustChangePassword: false,
        },
      })
    })
    response.clearCookie(sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
    })
    response.json({ ok: true })
  })

}
