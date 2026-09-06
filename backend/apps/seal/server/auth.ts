import type express from 'express'
import { authenticatePassAuthModuleRequest, parseRequestCookies } from '@trada/backend-kit/passauthRequest'

import {
  type PermissionDebugContext,
  type PlatformAuthMode,
  type VerifyPlatformModuleAccess,
} from '@trada/shared/moduleAccess'

import { HttpError } from './httpError.js'
import type { Repository, SealActor } from './repository.js'

export interface AuthenticatedRequest extends express.Request {
  actor?: SealActor
  permissionDebug?: PermissionDebugContext | null
}

export interface AuthOptions {
  authOverride?: SealActor
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
}

export const parseCookies = parseRequestCookies

export async function attachActor(
  request: AuthenticatedRequest,
  repository: Repository,
  options: AuthOptions,
) {
  if (options.authOverride) {
    request.actor = options.authOverride
    request.permissionDebug = null
    return
  }

  const access = await authenticatePassAuthModuleRequest({
    cookieHeader: request.headers.cookie,
    moduleKey: 'seal',
    appLabel: 'Seal',
    platformAuthMode: options.platformAuthMode,
    platformAuthVerifyUrl: options.platformAuthVerifyUrl,
    platformSessionCookieName: options.platformSessionCookieName,
    verifyPlatformAccess: options.verifyPlatformAccess,
    createHttpError: (status, message) => new HttpError(status, message),
  })
  const profile = repository.getProfileByAuthUserId(access.accountId)
  const isPlatformAdmin = access.isPlatformAdmin === true

  if (!profile || (profile.status !== 'active' && !isPlatformAdmin)) {
    throw new HttpError(403, 'Seal 本地账号不存在或已停用')
  }

  const permissionState = repository.getPermissionState(profile.authUserId, { isPlatformAdmin })

  request.actor = {
    authUserId: profile.authUserId,
    username: profile.username,
    displayName: access.displayName?.trim() || profile.displayName,
    role: permissionState.role,
    effectivePermissionKeys: permissionState.effectivePermissions,
    isPlatformAdmin,
    roleLabel: access.roleLabel,
  }
  request.permissionDebug = access.permissionDebug ?? null
}

export function requireActor(request: AuthenticatedRequest): SealActor {
  if (!request.actor) {
    throw new HttpError(401, '请先登录 Seal')
  }

  return request.actor
}
