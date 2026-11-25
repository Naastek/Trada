import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'
import type { ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import type express from 'express'
import { authenticatePassAuthModuleRequest } from '@trada/backend-kit/passauthRequest'
import type { PermissionDebugContext, PlatformAuthMode, VerifyPlatformModuleAccess } from '@trada/shared/moduleAccess'

import type { RicherActor } from './domain.js'
import { HttpError } from './httpError.js'
import { resolveRicherPermissionKeys } from './permissions.js'
import { effectiveRicherRole } from './profile.js'
import type { ProfileRepository } from './profileRepository.js'

export interface RicherAuthenticatedRequest extends express.Request { readonlyPreview?: ReadOnlyPreviewContext; actor?: RicherActor; permissionDebug?: PermissionDebugContext | null }
export type RicherAuthOptions = {
  authOverride?: RicherActor
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
}

export async function attachRicherActor(request: RicherAuthenticatedRequest, profiles: ProfileRepository, options: RicherAuthOptions) {
  if (options.authOverride) { request.actor = options.authOverride; request.permissionDebug = null; return }
  const access = await authenticatePassAuthModuleRequest({
    cookieHeader: request.headers.cookie, requestMethod: request.method, requestPreviewId: request.get('x-trada-preview-id') ?? (typeof request.query.readonlyPreview === 'string' ? request.query.readonlyPreview : undefined), authorizePreviewRead: () => readonlyPreviewRead(request.path),
    moduleKey: 'richer',
    appLabel: 'Richer',
    platformAuthMode: options.platformAuthMode,
    platformAuthVerifyUrl: options.platformAuthVerifyUrl,
    platformSessionCookieName: options.platformSessionCookieName,
    verifyPlatformAccess: options.verifyPlatformAccess,
    createHttpError: (status, message) => new HttpError(status, message),
  })
  request.readonlyPreview = access.readonlyPreview
  request.permissionDebug = access.permissionDebug ?? null
  if (access.readonlyPreview && !await profiles.getByAuthUserId(access.readonlyPreview.actor.accountId)) {
    throw new HttpError(403, '当前管理员尚未开通 Richer，不能模拟此应用')
  }
  const isPlatformAdmin = access.isPlatformAdmin === true
  let profile = await profiles.getByAuthUserId(access.accountId)
  if (!profile && isPlatformAdmin && !access.readonlyPreview) {
    profile = await profiles.provision({
      authUserId: access.accountId,
      displayName: access.displayName?.trim() || access.username,
      defaultRole: 'admin', targetIsPlatformAdmin: true,
      actor: { authUserId: access.accountId, displayName: access.displayName },
    })
  }
  if (!profile || (!isPlatformAdmin && profile.status !== 'active')) throw new HttpError(403, 'Richer 本地账号不存在或已停用')
  const role = effectiveRicherRole(profile, isPlatformAdmin)
  request.actor = {
    authUserId: profile.authUserId,
    username: access.username,
    displayName: access.displayName?.trim() || profile.displayName,
    role,
    isPlatformAdmin,
    ...(access.subordinateAccountIds?.length ? { subordinateAuthUserIds: access.subordinateAccountIds } : {}),
    permissionKeys: resolveRicherPermissionKeys(role, profile.permissionOverrides, { locked: isPlatformAdmin }),
  }
}

export function requireRicherActor(request: RicherAuthenticatedRequest) {
  if (!request.actor) throw new HttpError(401, '请先登录 PassAuth')
  return request.actor
}
