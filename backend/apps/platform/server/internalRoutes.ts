import express from 'express'

import { permissionDebugCookieName, READ_ONLY_PREVIEW_COOKIE } from '@trada/shared/moduleAccess'
import { moduleKeyFromParam } from './accountFieldParsers.js'
import type { AppContext } from './appContext.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import { ensureModuleProfile, platformModuleAccessResponse } from './profileSupport.js'
import { AUXILIARY_PRESENCE_CLIENT_IDS } from './onlinePresence.js'
import { HttpError, parseCookies, requireAccount, requireInternalToken } from './routeSupport.js'

export function registerInternalRoutes(app: express.Express, ctx: AppContext) {
  const { repository, internalToken, moduleAdminClient, onlinePresence, previewContext } = ctx

  function touchRealSessionPresence(request: express.Request, accountId: string) {
    const auth = request as AuthenticatedRequest
    if (auth.readonlyPreview) return
    if (parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE]) return
    if (!auth.sessionToken) return
    onlinePresence.heartbeat({
      accountId,
      sessionToken: auth.sessionToken,
      clientId: AUXILIARY_PRESENCE_CLIENT_IDS.INTERNAL_API,
      auxiliary: true,
      userAgent: request.get('x-trada-client-user-agent') || request.get('user-agent') || '',
      clientIp: request.get('x-forwarded-for')?.split(',')[0]?.trim() || request.ip || request.socket.remoteAddress || '',
    })
  }

  app.get('/internal/passauth/module-access/:moduleKey', async (request, response) => {
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const account = requireAccount(request as AuthenticatedRequest)
    const preview = previewContext(request)
    if (preview) {
      const target = repository.getAccountById(preview.target.accountId)!
      const grant = repository.getModuleGrant(target.id, moduleKey)
      if (!target.isPlatformAdmin && !grant.enabled) throw new HttpError(403, '目标账号模块访问未启用')
      // No profile creation or grant expansion while simulating a user, and NEVER touch target presence/activity.
      repository.recordAuditLog({ actorAccountId: account.id, targetAccountId: target.id,
        action: 'verify_readonly_preview', moduleKey, detail: { previewId: preview.id } })
      const subordinateIds = repository.listSubordinateAccountIds(target.id)
      const result = platformModuleAccessResponse(target, grant, moduleKey, undefined, subordinateIds)
      result.access.readonlyPreview = preview
      response.set('Cache-Control', 'no-store').json(result)
      return
    }
    const debugToken = parseCookies(request.headers.cookie)[permissionDebugCookieName(moduleKey)] ?? ''
    if (debugToken) throw new HttpError(403, '旧权限调试已停止，请从只读模拟入口重新进入')

    const grant = repository.getModuleGrant(account.id, moduleKey)

    if (!account.isPlatformAdmin && !grant.enabled) {
      throw new HttpError(403, '模块访问未启用')
    }

    if (account.isPlatformAdmin && !grant.enabled) {
      await ensureModuleProfile(moduleKey, moduleAdminClient, account, account)
    }

    touchRealSessionPresence(request, account.id)

    const subordinateIds = repository.listSubordinateAccountIds(account.id)
    response.json(platformModuleAccessResponse(account, grant, moduleKey, undefined, subordinateIds))
  })

  app.get('/internal/passauth/module-users/:moduleKey', (request, response) => {
    requireInternalToken(request, internalToken)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const includePlatformAdmins = request.query.includePlatformAdmins === 'true'
    const accounts = repository.listAccounts()
      .filter((account) =>
        account.status === 'active' &&
        (
          (includePlatformAdmins && account.isPlatformAdmin) ||
          (!account.isPlatformAdmin && repository.getModuleGrant(account.id, moduleKey).enabled)
        ),
      )
      .map((account) => ({
        id: account.id,
        username: account.username,
        displayName: account.displayName.trim() || account.username,
        ...(includePlatformAdmins ? { isPlatformAdmin: account.isPlatformAdmin } : {}),
      }))

    response.json({ accounts })
  })

  app.get('/internal/passauth/session-identity', (request, response) => {
    requireInternalToken(request, internalToken)
    const account = requireAccount(request as AuthenticatedRequest)
    touchRealSessionPresence(request, account.id)
    response.json({
      identity: {
        authUserId: account.id,
        username: account.username,
        displayName: account.displayName.trim() || account.username,
        isPlatformAdmin: account.isPlatformAdmin,
        status: account.status,
      },
    })
  })

}
