import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'
import type { ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import type express from 'express'
import { authenticatePassAuthModuleRequest, parseRequestCookies } from '@trada/backend-kit/passauthRequest'
import type { PlatformAuthMode, VerifyPlatformModuleAccess } from '@trada/shared/moduleAccess'

import { HttpError } from './httpError.js'

export interface ExpensesActor { authUserId: string; username: string; displayName: string; isPlatformAdmin: boolean }
export interface AuthenticatedRequest extends express.Request { readonlyPreview?: ReadOnlyPreviewContext; actor?: ExpensesActor }
export interface AuthOptions { authOverride?: ExpensesActor; platformAuthMode?: PlatformAuthMode; platformAuthVerifyUrl?: string; platformSessionCookieName?: string; verifyPlatformAccess?: VerifyPlatformModuleAccess }

export const parseCookies = parseRequestCookies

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
  const access = await authenticatePassAuthModuleRequest({
    cookieHeader: request.headers.cookie, requestMethod: request.method, requestPreviewId: request.get('x-trada-preview-id') ?? (typeof request.query.readonlyPreview === 'string' ? request.query.readonlyPreview : undefined), authorizePreviewRead: () => readonlyPreviewRead(request.path),
    moduleKey: 'expenses',
    appLabel: 'Expenses',
    platformAuthMode: options.platformAuthMode,
    platformAuthVerifyUrl: options.platformAuthVerifyUrl,
    platformSessionCookieName: options.platformSessionCookieName,
    verifyPlatformAccess: options.verifyPlatformAccess,
    createHttpError: (status, message) => new HttpError(status, message),
    onVerifierInfrastructureFailure: logVerifierInfrastructureFailure,
  })
  request.readonlyPreview = access.readonlyPreview
  request.actor = { authUserId: access.accountId, username: access.username, displayName: access.displayName?.trim() || access.username, isPlatformAdmin: access.isPlatformAdmin === true }
}

export function requireActor(request: AuthenticatedRequest): ExpensesActor {
  if (!request.actor) throw new HttpError(401, '请先登录 PassAuth')
  return request.actor
}

export function requireRuleAdministrator(request: AuthenticatedRequest) {
  const actor = requireActor(request)
  if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可以管理共享规则')
  return actor
}
