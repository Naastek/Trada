import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'
import type { ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import type express from 'express'
import { authenticatePassAuthModuleRequest } from '@trada/backend-kit/passauthRequest'
import type { PlatformAuthMode, VerifyPlatformModuleAccess } from '@trada/shared/moduleAccess'

import { HttpError } from './httpError.js'

export interface FolioActor { authUserId: string; username: string; displayName: string; isPlatformAdmin: boolean; canEdit: boolean }
export interface AuthenticatedRequest extends express.Request { readonlyPreview?: ReadOnlyPreviewContext; actor?: FolioActor }
export interface AuthOptions {
  internalToken?: string
 authOverride?: FolioActor; platformAuthMode?: PlatformAuthMode; platformAuthVerifyUrl?: string; platformSessionCookieName?: string; verifyPlatformAccess?: VerifyPlatformModuleAccess }

export async function attachActor(request: AuthenticatedRequest, options: AuthOptions) {
  if (options.authOverride) { request.actor = options.authOverride; return }
  const access = await authenticatePassAuthModuleRequest({ cookieHeader: request.headers.cookie, requestMethod: request.method, requestPreviewId: request.get('x-trada-preview-id') ?? (typeof request.query.readonlyPreview === 'string' ? request.query.readonlyPreview : undefined), authorizePreviewRead: () => readonlyPreviewRead(request.path), moduleKey: 'folio', appLabel: 'Folio 资料中心', platformAuthMode: options.platformAuthMode, platformAuthVerifyUrl: options.platformAuthVerifyUrl, platformSessionCookieName: options.platformSessionCookieName, verifyPlatformAccess: options.verifyPlatformAccess, createHttpError: (status, message) => new HttpError(status, message) })
  request.readonlyPreview = access.readonlyPreview
  request.actor = { authUserId: access.accountId, username: access.username, displayName: access.displayName?.trim() || access.username, isPlatformAdmin: access.isPlatformAdmin === true, canEdit: true }
}
export function requireActor(request: AuthenticatedRequest) { if (!request.actor) throw new HttpError(401, '请先登录 PassAuth'); return request.actor }
export function requireEditor(request: AuthenticatedRequest) { const actor = requireActor(request); if (!actor.canEdit) throw new HttpError(403, '当前账号仅可查看资料'); return actor }
