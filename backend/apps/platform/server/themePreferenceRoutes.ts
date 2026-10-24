import type express from 'express'
import type { AuthenticatedRequest } from './createAppTypes.js'
import type { PlatformRepository } from './db/repository.js'
import { isThemePreference } from './db/themePreference.js'

export class ThemePreferenceHttpError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message)
  }
}

/** The expected identity is a precondition; only the authenticated cookie selects the account. */
function requireExpectedAccount(request: AuthenticatedRequest, accountId: string) {
  const expected = request.headers['x-trada-expected-account']
  const headerCount = request.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === 'x-trada-expected-account').length
  if (headerCount !== 1 || typeof expected !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(expected)) {
    throw new ThemePreferenceHttpError(400, '预期账号标识无效')
  }
  if (expected !== accountId) throw new ThemePreferenceHttpError(401, '登录身份已变化，请重新登录', 'SESSION_IDENTITY_CHANGED')
}

function requireExpectedRevision(request: AuthenticatedRequest): number {
  const expected = request.headers['x-trada-theme-revision']
  const headerCount = request.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === 'x-trada-theme-revision').length
  if (headerCount !== 1 || typeof expected !== 'string' || !/^(0|[1-9][0-9]*)$/.test(expected)) {
    throw new ThemePreferenceHttpError(400, '主题版本无效')
  }
  const revision = Number(expected)
  if (!Number.isSafeInteger(revision)) throw new ThemePreferenceHttpError(400, '主题版本无效')
  return revision
}

/** Register after the existing authentication, Origin, password and preview guards. */
export function registerThemePreferenceRoutes(
  app: express.Express,
  repository: PlatformRepository,
  requireAccount: (request: AuthenticatedRequest) => NonNullable<AuthenticatedRequest['currentAccount']>,
) {
  app.get('/api/auth/preferences/theme', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const account = requireAccount(request as AuthenticatedRequest)
    requireExpectedAccount(request as AuthenticatedRequest, account.id)
    response.json(repository.getThemePreference(account.id))
  })

  app.put('/api/auth/preferences/theme', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const account = requireAccount(request as AuthenticatedRequest)
    requireExpectedAccount(request as AuthenticatedRequest, account.id)
    const expectedRevision = requireExpectedRevision(request as AuthenticatedRequest)
    const payload: unknown = request.body
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)
      || Object.keys(payload).length !== 1 || !('theme' in payload) || !isThemePreference(payload.theme)) {
      throw new ThemePreferenceHttpError(400, '主题预设无效')
    }
    const updated = repository.setThemePreference(account.id, payload.theme, expectedRevision)
    if (!updated) throw new ThemePreferenceHttpError(409, '主题设置已变化，请重新读取后再试', 'THEME_REVISION_CONFLICT')
    response.json(updated)
  })
}
