import type express from 'express'
import { authenticatePassAuthModuleRequest, clearPassAuthModuleVerifierCache, parseRequestCookies } from '@trada/backend-kit/passauthRequest'
import {
  createPlatformSessionVerifier,
  normalizePlatformModuleAccessError,
  parseModuleKey,
  parsePlatformAuthMode,
  READ_ONLY_PREVIEW_COOKIE,
  type PlatformAuthMode,
  type ReadOnlyPreviewContext,
  type VerifyPlatformModuleAccess,
  type VerifyPlatformSessionIdentity,
} from '@trada/shared/moduleAccess'
import { HttpError } from './httpError.js'
import { hasPactaPermission, type PactaPermissionKey } from './permissions.js'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

export type PactaRole = 'admin' | 'dispatcher'

export interface PactaActor {
  authUserId: string
  username: string
  displayName: string
  isPlatformAdmin: boolean
  role: PactaRole
  customerGroupIds: string[]
  phone: string
  subordinateAuthUserIds?: string[]
  permissionKeys?: PactaPermissionKey[]
}

export interface AuthenticatedRequest extends express.Request {
  actor?: PactaActor
  readonlyPreview?: ReadOnlyPreviewContext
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

const MAX_CACHED_VERIFIERS = 32
const cachedSessionVerifiers = new Map<string, VerifyPlatformSessionIdentity>()

function getCachedPactaSessionVerifier(
  endpointBaseUrl: string,
  internalToken: string,
  sessionCookieName: string,
): VerifyPlatformSessionIdentity {
  const key = JSON.stringify([endpointBaseUrl.trim(), internalToken.trim(), sessionCookieName])
  const existing = cachedSessionVerifiers.get(key)
  if (existing) return existing
  if (cachedSessionVerifiers.size >= MAX_CACHED_VERIFIERS) {
    const oldest = cachedSessionVerifiers.keys().next().value
    if (oldest !== undefined) cachedSessionVerifiers.delete(oldest)
  }
  const verifier = createPlatformSessionVerifier({ endpointBaseUrl, internalToken, sessionCookieName })
  cachedSessionVerifiers.set(key, verifier)
  return verifier
}

export function clearPactaPassAuthVerifierCache(): void {
  clearPassAuthModuleVerifierCache()
  cachedSessionVerifiers.clear()
}

export async function resolvePassAuthIdentity(
  request: express.Request,
  options: PactaAuthOptions,
): Promise<{
  authUserId: string
  username: string
  displayName: string
  isPlatformAdmin: boolean
  subordinateAuthUserIds?: string[]
  readonlyPreview?: ReadOnlyPreviewContext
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
      ...(options.authOverride.subordinateAuthUserIds?.length
        ? { subordinateAuthUserIds: options.authOverride.subordinateAuthUserIds }
        : {}),
      overrideRole: options.authOverride.role,
      overrideCustomerGroupIds: options.authOverride.customerGroupIds,
      overridePhone: options.authOverride.phone,
      overridePermissionKeys: options.authOverride.permissionKeys,
    }
  }

  // When Pacta is grantable in app-manifest, prefer module-access verification (with readonly preview enforcement);
  // while grantable is false (pre-activation), verify the PassAuth session identity directly and refuse preview cookies.
  const grantableModuleKey = parseModuleKey('pacta')
  if (grantableModuleKey) {
    const access = await authenticatePassAuthModuleRequest({
      cookieHeader: request.headers.cookie,
      moduleKey: 'pacta',
      appLabel: 'Pacta',
      platformAuthMode: options.platformAuthMode,
      platformAuthVerifyUrl: options.platformAuthVerifyUrl,
      platformSessionCookieName: options.platformSessionCookieName,
      verifyPlatformAccess: options.verifyPlatformAccess,
      createHttpError: (status, message) => new HttpError(status, message),
      requestMethod: request.method,
      requestPreviewId: request.get('x-trada-preview-id') ?? (typeof request.query.readonlyPreview === 'string' ? request.query.readonlyPreview : undefined),
      authorizePreviewRead: () => readonlyPreviewRead(request.path),
    })
    return {
      authUserId: access.accountId,
      username: access.username,
      displayName: access.displayName?.trim() || access.username,
      isPlatformAdmin: access.isPlatformAdmin === true,
      ...(access.subordinateAccountIds?.length ? { subordinateAuthUserIds: access.subordinateAccountIds } : {}),
      ...(access.readonlyPreview ? { readonlyPreview: access.readonlyPreview } : {}),
    }
  }

  const mode = parsePlatformAuthMode(options.platformAuthMode, 'required')
  if (mode !== 'required') {
    throw new HttpError(503, 'Pacta 仅支持 PassAuth required 鉴权模式')
  }

  const cookieName = options.platformSessionCookieName ?? 'passauth_session'
  const cookies = parseRequestCookies(request.headers.cookie)
  if (cookies[READ_ONLY_PREVIEW_COOKIE]) {
    throw new HttpError(403, '只读模拟会话不可用，请退出后重试')
  }
  const sessionToken = cookies[cookieName] ?? ''
  if (!sessionToken) {
    throw new HttpError(401, '请先登录 PassAuth')
  }

  const verifySession =
    options.verifySessionIdentity ??
    (options.platformAuthVerifyUrl && options.internalToken
      ? getCachedPactaSessionVerifier(options.platformAuthVerifyUrl, options.internalToken, cookieName)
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
