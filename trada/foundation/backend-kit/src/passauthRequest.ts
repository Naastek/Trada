import {
  createPlatformModuleAccessVerifier,
  normalizePlatformModuleAccessError,
  parseModuleKey,
  parsePlatformAuthMode,
  permissionDebugCookieName,
  type PlatformAuthMode,
  type VerifyPlatformModuleAccess,
} from '@trada/shared/moduleAccess'
import type { ModuleKey } from '@trada/shared/appManifest'
import type { PlatformModuleAccessDto } from '@trada/contracts/passauth'

export type CreateHttpError = (status: number, message: string) => Error

export interface AuthenticatePassAuthModuleRequestOptions {
  cookieHeader: string | undefined
  moduleKey: Extract<ModuleKey, 'seal' | 'expenses' | 'richer' | 'calculator' | 'folio' | 'buttercheck' | 'label'>
  appLabel: string
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
  createHttpError: CreateHttpError
  onVerifierInfrastructureFailure?: (status: number) => void
}

export function parseRequestCookies(header: string | undefined): Record<string, string> {
  if (!header) {
    return {}
  }

  return Object.fromEntries(header.split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, ...rest] = part.split('=')
    try {
      return [name, decodeURIComponent(rest.join('='))]
    } catch {
      return [name, '']
    }
  }).filter(([name]) => Boolean(name)))
}

/**
 * Verifies only the cross-app PassAuth envelope. Local profile lookup, role
 * resolution, session reauthentication and all business permissions stay in each
 * application adapter.
 */
export async function authenticatePassAuthModuleRequest({
  cookieHeader,
  moduleKey,
  appLabel,
  platformAuthMode,
  platformAuthVerifyUrl,
  platformSessionCookieName,
  verifyPlatformAccess,
  createHttpError,
  onVerifierInfrastructureFailure,
}: AuthenticatePassAuthModuleRequestOptions): Promise<PlatformModuleAccessDto> {
  if (parsePlatformAuthMode(platformAuthMode, 'required') !== 'required') {
    throw createHttpError(503, `${appLabel} 仅支持 PassAuth required 模式`)
  }
  const grantableModuleKey = parseModuleKey(moduleKey)
  if (!grantableModuleKey) {
    throw createHttpError(503, `${appLabel} 尚未开放模块授权`)
  }

  const sessionCookieName = platformSessionCookieName ?? 'passauth_session'
  const cookies = parseRequestCookies(cookieHeader)
  const sessionToken = cookies[sessionCookieName] ?? ''
  if (!sessionToken) {
    throw createHttpError(401, '请先登录 PassAuth')
  }

  const verify = verifyPlatformAccess ?? (platformAuthVerifyUrl
    ? createPlatformModuleAccessVerifier({ endpointBaseUrl: platformAuthVerifyUrl, sessionCookieName })
    : null)
  if (!verify) {
    throw createHttpError(503, 'PassAuth 模块访问校验未配置')
  }

  try {
    return await verify({
      moduleKey: grantableModuleKey,
      sessionToken,
      debugToken: cookies[permissionDebugCookieName(grantableModuleKey)] ?? undefined,
    })
  } catch (error) {
    const normalized = normalizePlatformModuleAccessError(error)
    if (normalized.status >= 500) {
      onVerifierInfrastructureFailure?.(normalized.status)
    }
    throw createHttpError(normalized.status, normalized.message)
  }
}
