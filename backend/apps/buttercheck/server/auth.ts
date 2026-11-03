import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'
import type { ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import { createHash } from 'node:crypto'
import type express from 'express'
import { authenticatePassAuthModuleRequest, parseRequestCookies } from '@trada/backend-kit/passauthRequest'
import type { PlatformAuthMode, VerifyPlatformModuleAccess } from '@trada/shared/moduleAccess'

import { HttpError } from './httpError.js'
import type { SessionActor } from './repository.js'

export interface AuthenticatedRequest extends express.Request { readonlyPreview?: ReadOnlyPreviewContext; actor?: SessionActor; sessionId?: string }
export interface AuthOptions {
  internalToken?: string

  authOverride?: SessionActor
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
}

export async function attachActor(request: AuthenticatedRequest, options: AuthOptions) {
  if (options.authOverride) {
    if (process.env.NODE_ENV !== 'test') throw new HttpError(503, '测试身份仅可用于测试环境')
    request.actor = { ...options.authOverride }
    return
  }

  const cookieName = options.platformSessionCookieName ?? 'passauth_session'
  const token = parseRequestCookies(request.headers.cookie)[cookieName] ?? ''
  if (token) request.sessionId = createHash('sha256').update(`buttercheck:${token}`).digest('hex')

  const access = await authenticatePassAuthModuleRequest({
    cookieHeader: request.headers.cookie, requestMethod: request.method, requestPreviewId: request.get('x-trada-preview-id') ?? (typeof request.query.readonlyPreview === 'string' ? request.query.readonlyPreview : undefined), authorizePreviewRead: () => readonlyPreviewRead(request.path),
    moduleKey: 'buttercheck',
    appLabel: '为了黄油！',
    platformAuthMode: options.platformAuthMode,
    platformAuthVerifyUrl: options.platformAuthVerifyUrl,
    platformSessionCookieName: cookieName,
    verifyPlatformAccess: options.verifyPlatformAccess,
    createHttpError: (status, message) => new HttpError(status, message),
  })
  request.readonlyPreview = access.readonlyPreview
  if (!request.sessionId) throw new HttpError(401, '请先登录 PassAuth')
  request.actor = {
    authUserId: access.accountId,
    username: access.username,
    displayName: access.displayName?.trim() || access.username,
    isPlatformAdmin: access.isPlatformAdmin === true,
    sessionId: request.sessionId,
  }
}

export function requireActor(request: AuthenticatedRequest): SessionActor {
  if (!request.actor) throw new HttpError(401, '请先登录 PassAuth')
  return request.actor
}
