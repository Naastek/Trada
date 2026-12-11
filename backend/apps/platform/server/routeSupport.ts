import { hasValidInternalPlatformToken, INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import express from 'express'

import { type ModuleKey } from '@trada/shared/moduleAccess'
import type { AuthenticatedRequest } from './createAppTypes.js'
import { type PlatformRepository } from './db/repository.js'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export class InternalTokenRejectedError extends HttpError {}

export class ProfileReconciliationRequiredError extends Error {
  readonly retryable: false | undefined

  constructor(readonly committed = false) {
    super('账号资料同步需要人工核对，请稍后重试')
    this.name = 'ProfileReconciliationRequiredError'
    this.retryable = committed ? false : undefined
  }
}

export function emitProfileReconciliationEvent(input: {
  actorAccountId: string
  targetAccountId: string
  moduleKeys: readonly ModuleKey[]
  stage: 'module_sync' | 'platform_transaction' | 'platform_commit_outcome_unknown'
  status: 500 | 503
  code?: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN'
  committed?: true
}) {
  try {
    console.error(JSON.stringify({
      event: 'passauth.profile_reconciliation_required',
      actorAccountId: input.actorAccountId,
      targetAccountId: input.targetAccountId,
      moduleKeys: [...input.moduleKeys],
      stage: input.stage,
      category: 'reconciliation_required',
      status: input.status,
      ...(input.code ? { code: input.code } : {}),
      ...(input.committed ? { committed: true, retryable: false } : {}),
    }))
  } catch {
    // Reconciliation API semantics must not depend on the availability of the external logger.
  }
}

function emitProfileFailureAuditUnavailableEvent(input: {
  actorAccountId: string
  targetAccountId: string
  moduleKeys: readonly ModuleKey[]
  stage: 'module_sync' | 'platform_transaction'
  status: number
}) {
  try {
    console.error(JSON.stringify({
      event: 'passauth.profile_sync_failure_audit_unavailable',
      actorAccountId: input.actorAccountId,
      targetAccountId: input.targetAccountId,
      moduleKeys: [...input.moduleKeys],
      stage: input.stage,
      category: 'audit_unavailable',
      status: input.status,
    }))
  } catch {
    // The original request outcome must not depend on the availability of the external logger.
  }
}

export function persistProfileFailureEvidence(
  repository: PlatformRepository,
  audit: Parameters<PlatformRepository['recordAuditLog']>[0],
  fallback: Parameters<typeof emitProfileFailureAuditUnavailableEvent>[0],
) {
  try {
    repository.recordAuditLog(audit)
  } catch {
    emitProfileFailureAuditUnavailableEvent(fallback)
  }
}

export type ModulePermissionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { status: number; message: string; category: string } }

export const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
export const PASSWORD_CHANGE_ALLOWED_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/auth/session',
  '/api/auth/password',
  '/api/auth/presence/heartbeat',
  '/api/auth/presence/leave',
])

export function normalizeOrigin(value: string): string | null {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

function requestSelfOrigin(request: express.Request): string | null {
  const host = request.get('host')

  if (!host) {
    return null
  }

  return `${request.protocol}://${host}`
}

export function isAllowedMutationOrigin(request: express.Request, configuredOrigins: readonly string[]): boolean {
  const selfOrigin = requestSelfOrigin(request)
  const allowedOrigins = new Set(configuredOrigins)

  if (selfOrigin) {
    allowedOrigins.add(selfOrigin)
  }

  const origin = request.get('origin')

  if (origin) {
    const normalizedOrigin = normalizeOrigin(origin)
    return normalizedOrigin !== null && allowedOrigins.has(normalizedOrigin)
  }

  const referer = request.get('referer')

  if (referer) {
    const normalizedReferer = normalizeOrigin(referer)
    return normalizedReferer !== null && allowedOrigins.has(normalizedReferer)
  }

  return true
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {}
  }

  const cookies: Record<string, string> = {}

  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()

    if (!trimmed) {
      continue
    }

    const [name, ...valueParts] = trimmed.split('=')

    if (!name) {
      continue
    }

    try {
      cookies[name] = decodeURIComponent(valueParts.join('='))
    } catch {
      continue
    }
  }

  return cookies
}

export function requireInternalToken(request: express.Request, token: string) {
  if (!hasValidInternalPlatformToken(request.get(INTERNAL_PLATFORM_TOKEN_HEADER), token)) {
    throw new InternalTokenRejectedError(401, '内部接口认证失败')
  }
}

export function requireAccount(request: AuthenticatedRequest) {
  if (!request.currentAccount) {
    throw new HttpError(401, '请先登录 PassAuth')
  }

  return request.currentAccount
}

export function requirePlatformAdmin(request: AuthenticatedRequest) {
  const account = requireAccount(request)

  if (!account.isPlatformAdmin) {
    throw new HttpError(403, '仅 PassAuth 管理员可管理模块授权')
  }

  return account
}

