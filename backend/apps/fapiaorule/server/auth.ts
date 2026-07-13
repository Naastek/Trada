import type express from 'express'
import { createPlatformSessionVerifier, normalizePlatformModuleAccessError, parsePlatformAuthMode, type PlatformAuthMode, type VerifyPlatformSessionIdentity } from '@trada/shared/moduleAccess'

import { HttpError } from './httpError.js'

export interface FapiaoRuleActor { authUserId: string; username: string; displayName: string; isPlatformAdmin: boolean }
export interface AuthenticatedRequest extends express.Request { actor?: FapiaoRuleActor }
export interface AuthOptions { authOverride?: FapiaoRuleActor; platformAuthMode?: PlatformAuthMode; platformAuthVerifyUrl?: string; platformSessionCookieName?: string; internalPlatformToken?: string; verifyPlatformSession?: VerifyPlatformSessionIdentity }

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
      event: 'fapiaorule.passauth_session_verification_failed',
      category: 'verifier_infrastructure_failure',
      status,
    }))
  } catch {
    // Authentication responses must not depend on log availability.
  }
}

export async function attachActor(request: AuthenticatedRequest, options: AuthOptions) {
  if (options.authOverride) { request.actor = options.authOverride; return }
  if (parsePlatformAuthMode(options.platformAuthMode, 'required') !== 'required') throw new HttpError(503, 'FapiaoRule 仅支持 PassAuth required 模式')
  const cookieName = options.platformSessionCookieName ?? 'passauth_session'
  const token = parseCookies(request.headers.cookie)[cookieName] ?? ''
  if (!token) throw new HttpError(401, '请先登录 PassAuth')
  const verify = options.verifyPlatformSession ?? (options.platformAuthVerifyUrl && options.internalPlatformToken
    ? createPlatformSessionVerifier({ endpointBaseUrl: options.platformAuthVerifyUrl, internalToken: options.internalPlatformToken, sessionCookieName: cookieName })
    : null)
  if (!verify) throw new HttpError(503, 'PassAuth 会话校验未配置')
  try {
    const identity = await verify({ sessionToken: token })
    request.actor = { authUserId: identity.authUserId, username: identity.username, displayName: identity.displayName?.trim() || identity.username, isPlatformAdmin: identity.isPlatformAdmin === true }
  } catch (error) {
    const normalized = normalizePlatformModuleAccessError(error)
    if (normalized.status >= 500) logVerifierInfrastructureFailure(normalized.status)
    throw new HttpError(normalized.status, normalized.message)
  }
}

export function requireActor(request: AuthenticatedRequest): FapiaoRuleActor {
  if (!request.actor) throw new HttpError(401, '请先登录 PassAuth')
  return request.actor
}
