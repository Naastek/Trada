import express from 'express'

import { MODULE_KEYS, permissionDebugCookieName, READ_ONLY_PREVIEW_COOKIE, type ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import { isPlainObject, stringField } from './accountFieldParsers.js'
import type { AppContext } from './appContext.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import { READ_ONLY_PREVIEW_TTL_MS } from './db/readOnlyPreview.js'
import { permissionDebugAccount, permissionDebugCookiePath } from './profileSupport.js'
import { parseCookies, requirePlatformAdmin } from './routeSupport.js'

export function registerPreviewRoutes(app: express.Express, ctx: AppContext) {
  const { repository, sessionCookiePath, secureSessionCookie, serializeExistingAdminAccountMutation, previewContext } = ctx
  const previewControlPath = '/api/passauth/readonly-preview'
  app.get(previewControlPath, (request, response) => {
    const actor = (request as AuthenticatedRequest).currentAccount
    if (!actor) {
      response.set('Cache-Control', 'no-store').json({ actor: null, canStart: false, context: null,
        invalid: Boolean(parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE]), accounts: [], modules: [] })
      return
    }
    let context: ReadOnlyPreviewContext | null = null
    let invalid = false
    try { context = previewContext(request) } catch { invalid = true }
    const target = context && repository.getAccountById(context.target.accountId)
    response.set('Cache-Control', 'no-store').json({
      actor: permissionDebugAccount(actor), canStart: actor.isPlatformAdmin && !actor.mustChangePassword, context, invalid,
      accounts: actor.isPlatformAdmin && !actor.mustChangePassword ? repository.listAccounts().filter((account) => account.status === 'active' && !account.mustChangePassword && account.id !== actor.id).map(permissionDebugAccount) : [],
      modules: target ? MODULE_KEYS.filter((key) => target.isPlatformAdmin || repository.getModuleGrant(target.id, key).enabled) : [],
    })
  })
  app.post(previewControlPath, async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const targetId = isPlainObject(request.body) ? stringField(request.body, 'targetAccountId') : ''
    const started = await serializeExistingAdminAccountMutation(actor.id, targetId, async () =>
      repository.readonlyPreview().start((request as AuthenticatedRequest).sessionToken ?? '', targetId))
    response.cookie(READ_ONLY_PREVIEW_COOKIE, started.token, { httpOnly: true, sameSite: 'lax', secure: secureSessionCookie,
      path: sessionCookiePath, maxAge: READ_ONLY_PREVIEW_TTL_MS })
    response.set('Cache-Control', 'no-store').json({ ok: true })
  })
  app.delete(previewControlPath, (request, response) => {
    repository.readonlyPreview().end(parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE] ?? '', (request as AuthenticatedRequest).sessionToken ?? '')
    for (const key of MODULE_KEYS) response.clearCookie(permissionDebugCookieName(key), { httpOnly: true, sameSite: 'lax', secure: secureSessionCookie, path: permissionDebugCookiePath(key) })
    response.clearCookie(READ_ONLY_PREVIEW_COOKIE, { httpOnly: true, sameSite: 'lax', secure: secureSessionCookie, path: sessionCookiePath })
    response.set('Cache-Control', 'no-store').json({ ok: true })
  })
}
