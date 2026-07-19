import type express from 'express'
import { createPlatformModuleAccessVerifier, normalizePlatformModuleAccessError, parsePlatformAuthMode, permissionDebugCookieName, type PlatformAuthMode, type VerifyPlatformModuleAccess } from '@trada/shared/moduleAccess'

import { HttpError } from './httpError.js'

export interface ExpensesActor { authUserId: string; username: string; displayName: string; isPlatformAdmin: boolean }
export interface AuthenticatedRequest extends express.Request { actor?: ExpensesActor }
export interface AuthOptions { authOverride?: ExpensesActor; platformAuthMode?: PlatformAuthMode; platformAuthVerifyUrl?: string; platformSessionCookieName?: string; verifyPlatformAccess?: VerifyPlatformModuleAccess }

export function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {}
  return Object.fromEntries(header.split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, ...rest] = part.split('=')
    try { return [name, decodeURIComponent(rest.join('='))] } catch { return [name, ''] }
  }).filter(([name]) => Boolean(name)))
}

function logVerifierInfrastructureFailure(status: number) {
  try {
    console.error(JSON.stringify({
      event: 'expenses.passauth_session_verification_failed',
      category: 'verifier_infrastructure_failure',
      status,
    }))
  } catch {
    // Authentication responses must not depend on log availability.
  }
}

export async function attachActor(request: AuthenticatedRequest, options: AuthOptions) {
  if (options.authOverride) { request.actor = options.authOverride; return }
  if (parsePlatformAuthMode(options.platformAuthMode, 'required') !== 'required') throw new HttpError(503, 'Expenses 仅支持 PassAuth required 模式')
  const cookieName = options.platformSessionCookieName ?? 'passauth_session'
  const cookies = parseCookies(request.headers.cookie)
  const token = cookies[cookieName] ?? ''
  if (!token) throw new HttpError(401, '请先登录 PassAuth')
  const verify = options.verifyPlatformAccess ?? (options.platformAuthVerifyUrl
    ? createPlatformModuleAccessVerifier({ endpointBaseUrl: options.platformAuthVerifyUrl, sessionCookieName: cookieName })
    : null)
  if (!verify) throw new HttpError(503, 'PassAuth 模块访问校验未配置')
  try {
    const access = await verify({
      moduleKey: 'expenses',
      sessionToken: token,
      debugToken: cookies[permissionDebugCookieName('expenses')] ?? undefined,
    })
    request.actor = { authUserId: access.accountId, username: access.username, displayName: access.displayName?.trim() || access.username, isPlatformAdmin: access.isPlatformAdmin === true }
  } catch (error) {
    const normalized = normalizePlatformModuleAccessError(error)
    if (normalized.status >= 500) logVerifierInfrastructureFailure(normalized.status)
    throw new HttpError(normalized.status, normalized.message)
  }
}

export function requireActor(request: AuthenticatedRequest): ExpensesActor {
  if (!request.actor) throw new HttpError(401, '请先登录 PassAuth')
  return request.actor
}
