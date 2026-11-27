import type express from 'express'
import {
  createPlatformModuleAccessVerifier,
  createPlatformSessionVerifier,
  normalizePlatformModuleAccessError,
  parseModuleKey,
  parsePlatformAuthMode,
  type PlatformAuthMode,
  type VerifyPlatformModuleAccess,
  type VerifyPlatformSessionIdentity,
} from '@trada/shared/moduleAccess'
import { HttpError } from './httpError.js'
import { hasPactaPermission, type PactaPermissionKey } from './permissions.js'

export type PactaRole = 'admin' | 'dispatcher'

export interface PactaActor {
  authUserId: string
  username: string
  displayName: string
  isPlatformAdmin: boolean
  role: PactaRole
  customerGroupIds: string[]
  phone: string
  permissionKeys?: PactaPermissionKey[]
}

export interface AuthenticatedRequest extends express.Request {
  actor?: PactaActor
}

export interface PactaAuthOptions {
  authOverride?: Omit<PactaActor, 'role' | 'customerGroupIds' | 'phone'> &
    Partial<Pick<PactaActor, 'role' | 'customerGroupIds' | 'phone' | 'permissionKeys'>>
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  internalToken?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
  verifySessionIdentity?: VerifyPlatformSessionIdentity
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {}
  return Object.fromEntries(
    header
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...rest] = part.split('=')
        try {
          return [name, decodeURIComponent(rest.join('='))]
        } catch {
          return [name, '']
        }
      })
      .filter(([name]) => Boolean(name)),
  )
}

export async function resolvePassAuthIdentity(
  request: express.Request,
  options: PactaAuthOptions,
): Promise<{
  authUserId: string
  username: string
  displayName: string
  isPlatformAdmin: boolean
  overrideRole?: PactaRole
  overrideCustomerGroupIds?: string[]
  overridePhone?: string
  overridePermissionKeys?: PactaPermissionKey[]
}> {
  if (options.authOverride) {
    return {
      authUserId: options.authOverride.authUserId,
      username: options.authOverride.username,
      displayName: options.authOverride.displayName,
      isPlatformAdmin: options.authOverride.isPlatformAdmin,
      overrideRole: options.authOverride.role,
      overrideCustomerGroupIds: options.authOverride.customerGroupIds,
      overridePhone: options.authOverride.phone,
      overridePermissionKeys: options.authOverride.permissionKeys,
    }
  }

  const mode = parsePlatformAuthMode(options.platformAuthMode, 'required')
  if (mode !== 'required') {
    throw new HttpError(503, 'Pacta 仅支持 PassAuth required 鉴权模式')
  }

  const cookieName = options.platformSessionCookieName ?? 'passauth_session'
  const cookies = parseCookies(request.headers.cookie)
  const sessionToken = cookies[cookieName] ?? ''
  if (!sessionToken) {
    throw new HttpError(401, '请先登录 PassAuth')
  }

  // When Pacta is grantable in app-manifest, prefer module-access verification;
  // while grantable is false (pre-activation), verify the PassAuth session identity directly.
  const grantableModuleKey = parseModuleKey('pacta')
  if (grantableModuleKey) {
    const verify =
      options.verifyPlatformAccess ??
      (options.platformAuthVerifyUrl
        ? createPlatformModuleAccessVerifier({
            endpointBaseUrl: options.platformAuthVerifyUrl,
            sessionCookieName: cookieName,
          })
        : null)
    if (!verify) {
      throw new HttpError(503, 'PassAuth 模块访问校验未配置')
    }
    try {
      const access = await verify({
        moduleKey: grantableModuleKey,
        sessionToken,
      })
      return {
        authUserId: access.accountId,
        username: access.username,
        displayName: access.displayName?.trim() || access.username,
        isPlatformAdmin: access.isPlatformAdmin === true,
      }
    } catch (error) {
      const normalized = normalizePlatformModuleAccessError(error)
      throw new HttpError(normalized.status, normalized.message)
    }
  }

  const verifySession =
    options.verifySessionIdentity ??
    (options.platformAuthVerifyUrl && options.internalToken
      ? createPlatformSessionVerifier({
          endpointBaseUrl: options.platformAuthVerifyUrl,
          internalToken: options.internalToken,
          sessionCookieName: cookieName,
        })
      : null)

  if (!verifySession) {
    throw new HttpError(503, 'Pacta 尚未开放 PassAuth 会话校验配置')
  }

  try {
    const identity = await verifySession({ sessionToken })
    return {
      authUserId: identity.authUserId,
      username: identity.username,
      displayName: identity.displayName?.trim() || identity.username,
      isPlatformAdmin: identity.isPlatformAdmin === true,
    }
  } catch (error) {
    const normalized = normalizePlatformModuleAccessError(error)
    throw new HttpError(normalized.status, normalized.message)
  }
}

export function requireActor(request: AuthenticatedRequest): PactaActor {
  if (!request.actor) {
    throw new HttpError(401, '请先登录 PassAuth')
  }
  return request.actor
}

export function requirePermission(
  request: AuthenticatedRequest,
  key: PactaPermissionKey,
  message = '没有此项 Pacta 操作权限',
): PactaActor {
  const actor = requireActor(request)
  if (!hasPactaPermission(actor, key)) {
    throw new HttpError(403, message)
  }
  return actor
}

export function requireAdmin(request: AuthenticatedRequest): PactaActor {
  const actor = requireActor(request)
  if (!actor.isPlatformAdmin && !hasPactaPermission(actor, 'pacta.admin.users')) {
    throw new HttpError(403, '仅 Pacta 管理员可执行此操作')
  }
  return actor
}
