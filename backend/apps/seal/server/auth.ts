import type express from 'express'

import {
  createPlatformModuleAccessVerifier,
  normalizePlatformModuleAccessError,
  parsePlatformAuthMode,
  permissionDebugCookieName,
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

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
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
        try {
          return [name, decodeURIComponent(valueParts.join('='))]
        } catch {
          return [name, '']
        }
      })
      .filter(([name]) => Boolean(name)),
  )
}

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

  const platformAuthMode = parsePlatformAuthMode(options.platformAuthMode, 'required')
  if (platformAuthMode !== 'required') {
    throw new HttpError(503, 'Seal 仅支持 PassAuth required 模式')
  }
  const cookies = parseCookies(request.headers.cookie)
  const platformSessionToken = cookies[options.platformSessionCookieName ?? 'passauth_session'] ?? ''

  if (!platformSessionToken) {
    throw new HttpError(401, '请先登录 PassAuth')
  }

  const verifyPlatformAccess =
    options.verifyPlatformAccess ??
    (options.platformAuthVerifyUrl
      ? createPlatformModuleAccessVerifier({
          endpointBaseUrl: options.platformAuthVerifyUrl,
          sessionCookieName: options.platformSessionCookieName ?? 'passauth_session',
        })
      : null)

  if (!verifyPlatformAccess) {
    throw new HttpError(503, 'PassAuth 模块访问校验未配置')
  }

  let access
  try {
    access = await verifyPlatformAccess({
      moduleKey: 'seal',
      sessionToken: platformSessionToken,
      debugToken: cookies[permissionDebugCookieName('seal')] ?? undefined,
    })
  } catch (error) {
    throw normalizePlatformModuleAccessError(error)
  }
  const profile = repository.getProfileByAuthUserId(access.accountId)

  if (!profile || profile.status !== 'active') {
    throw new HttpError(403, 'Seal 本地账号不存在或已停用')
  }

  const isPlatformAdmin = access.isPlatformAdmin === true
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
