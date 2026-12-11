import express from 'express'

import { READ_ONLY_PREVIEW_COOKIE } from '@trada/shared/moduleAccess'
import { isPlainObject, stringField } from './accountFieldParsers.js'
import { toCurrentAccount } from './accountPresentation.js'
import type { AppContext } from './appContext.js'
import { hashSessionToken } from './auth/session.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import { AccountMutationConflictError } from './db/repository.js'
import { parseBrowserDeviceName, resolveLoginDeviceName } from './deviceInfo.js'
import { AUXILIARY_PRESENCE_CLIENT_IDS, registerOnlinePresenceRoutes } from './onlinePresence.js'
import { permissionDebugAccount, requireStrongPassword } from './profileSupport.js'
import { HttpError, parseCookies, requireAccount } from './routeSupport.js'
import { registerThemePreferenceRoutes } from './themePreferenceRoutes.js'
import { registerTableViewPreferenceRoutes } from './tableViewPreferenceRoutes.js'

export function registerAuthRoutes(app: express.Express, ctx: AppContext) {
  const { repository, sessionCookieName, sessionCookiePath, secureSessionCookie, moduleAdminClient, loginRateLimiter, loginIpRateLimiter, loginAccountRateLimiter, onlinePresence, serializeAccountMutation, setSessionCookie, previewContext } = ctx
  app.post('/api/auth/login', async (request, response) => {
    const payload = isPlainObject(request.body) ? request.body : {}
    const username = stringField(payload, 'username')
    const password = stringField(payload, 'password')
    const previousToken = (request as AuthenticatedRequest).sessionToken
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

      const resolvedDeviceName = resolveLoginDeviceName(request.get('user-agent') ?? '')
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
      }, {
        ...(previousToken ? { previousToken } : {}),
        loginDevice: resolvedDeviceName,
        ...(payload.trustDevice === true && !account.mustChangePassword
          ? { trustedDeviceName: resolvedDeviceName }
          : {}),
      })
      return { account, token, trusted: payload.trustDevice === true && !account.mustChangePassword }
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
    setSessionCookie(response, authenticatedLogin.token, authenticatedLogin.trusted)
    response.set('Cache-Control', 'no-store')
    response.json({
      account: await toCurrentAccount(repository, moduleAdminClient, authenticatedLogin.account),
    })
  })

  app.post('/api/auth/logout', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    repository.readonlyPreview().end(parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE] ?? '', authRequest.sessionToken ?? '')
    onlinePresence.clearSession(authRequest.sessionToken ?? '')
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

  app.all('/api/auth/session', (request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'POST') return next()
    const auth = request as AuthenticatedRequest
    response.set('Cache-Control', 'no-store')
    requireAccount(auth)
    const trusted = auth.trustedSession === true
    if (trusted && request.method === 'POST') {
      const token = auth.sessionToken ?? ''
      if (!repository.refreshSessionToken(token, true)) throw new HttpError(401, '登录已过期，请重新登录')
      const account = auth.currentAccount!
      const rawUa = request.get('user-agent') ?? ''
      const browserDevice = parseBrowserDeviceName(rawUa)
      const nowIso = new Date().toISOString()
      repository.touchAccountLastOnlineAt(account.id, nowIso, {
        sessionTokenHash: hashSessionToken(token),
        deviceName: browserDevice,
        userAgent: browserDevice ? rawUa : undefined,
        clientIp: request.ip ?? request.socket.remoteAddress ?? '',
      })
      setSessionCookie(response, token, true)
    }
    response.json({ trusted })
  })

  app.get('/api/auth/trusted-devices', (request, response) => {
    const auth = request as AuthenticatedRequest
    const account = requireAccount(auth)
    response.set('Cache-Control', 'no-store').json({ devices: repository.listTrustedDevices(account.id, auth.sessionToken ?? '') })
  })

  app.delete('/api/auth/trusted-devices/:deviceId', (request, response) => {
    const auth = request as AuthenticatedRequest
    const account = requireAccount(auth)
    const removed = repository.revokeTrustedDevice(account.id, request.params.deviceId, auth.sessionToken ?? '')
    if (!removed) throw new HttpError(404, '信任设备已失效或不存在')
    onlinePresence.clearSessionByTokenHash(removed.tokenHash)
    if (removed.current) {
      response.clearCookie(sessionCookieName, {
        httpOnly: true, sameSite: 'lax', secure: secureSessionCookie, path: sessionCookiePath,
      })
    }
    response.set('Cache-Control', 'no-store').json({ current: removed.current })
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
    const auth = request as AuthenticatedRequest
    response.set('Cache-Control', 'no-store').json({
      account: await toCurrentAccount(repository, moduleAdminClient, auth.currentAccount ?? null),
      ...(auth.trustedSession ? { trusted: true } : {}),
    })
  })

  registerThemePreferenceRoutes(app, repository, requireAccount)
  registerTableViewPreferenceRoutes(app, repository, requireAccount)
  registerOnlinePresenceRoutes(app, repository, onlinePresence)

  app.post('/api/auth/password', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const account = requireAccount(authRequest)
    const payload = request.body

    if (!isPlainObject(payload)) {
      throw new HttpError(400, '请求内容无效')
    }

    const currentPassword = stringField(payload, 'currentPassword')
    const newPassword = stringField(payload, 'newPassword')
    const trustDevice = payload.trustDevice === true
    requireStrongPassword(newPassword)
    const rawUserAgent = request.get('user-agent') ?? ''
    const resolvedDeviceName = resolveLoginDeviceName(rawUserAgent)

    const rotated = await serializeAccountMutation(account.id, async () => {
      const currentAccount = repository.getAccountById(account.id)
      if (!currentAccount || currentAccount.status !== 'active') {
        throw new AccountMutationConflictError()
      }

      const authenticatedAccount = await repository.authenticateAccount(currentAccount.username, currentPassword)
      if (authenticatedAccount?.id !== currentAccount.id) {
        throw new HttpError(400, '当前密码错误')
      }

      return repository.changeOwnPasswordAndRotateSession(currentAccount.id, newPassword, {
        expectedPasswordHash: authenticatedAccount.passwordHash,
        expectedStatus: authenticatedAccount.status,
        loginDevice: resolvedDeviceName,
        ...(trustDevice ? { trustedDeviceName: resolvedDeviceName } : {}),
      }, {
        actorAccountId: currentAccount.id,
        targetAccountId: currentAccount.id,
        action: 'change_own_shared_password',
        detail: {
          username: currentAccount.username,
          mustChangePassword: false,
          trustDevice,
        },
      })
    })
    onlinePresence.clearAccount(account.id)
    onlinePresence.heartbeat({
      accountId: rotated.account.id,
      sessionToken: rotated.sessionToken,
      clientId: AUXILIARY_PRESENCE_CLIENT_IDS.PASSWORD_CHANGE,
      auxiliary: true,
      userAgent: rawUserAgent,
      clientIp: request.ip ?? request.socket.remoteAddress ?? '',
    })
    setSessionCookie(response, rotated.sessionToken, trustDevice)
    response.set('Cache-Control', 'no-store')
    response.json({
      ok: true,
      account: await toCurrentAccount(repository, moduleAdminClient, rotated.account),
      ...(trustDevice ? { trusted: true } : {}),
    })
  })

}
