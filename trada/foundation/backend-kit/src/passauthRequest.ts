import {
  createPlatformModuleAccessVerifier,
  normalizePlatformModuleAccessError,
  parseModuleKey,
  parsePlatformAuthMode,
  permissionDebugCookieName,
  READ_ONLY_PREVIEW_COOKIE,
  assertReadOnlyPreviewRequest,
  ReadOnlyPreviewError,
  type PreviewReadAuthorization,
  type PlatformAuthMode,
  type VerifyPlatformModuleAccess,
} from '@trada/shared/moduleAccess'
import type { ModuleKey } from '@trada/shared/appManifest'
import type { PlatformModuleAccessDto } from '@trada/contracts/passauth'

export type CreateHttpError = (status: number, message: string) => Error

const MAX_CACHED_VERIFIERS = 32
const cachedModuleAccessVerifiers = new Map<string, VerifyPlatformModuleAccess>()

function getCachedModuleAccessVerifier(endpointBaseUrl: string, sessionCookieName: string): VerifyPlatformModuleAccess {
  const key = JSON.stringify([endpointBaseUrl.trim(), sessionCookieName])
  const existing = cachedModuleAccessVerifiers.get(key)
  if (existing) return existing
  if (cachedModuleAccessVerifiers.size >= MAX_CACHED_VERIFIERS) {
    const oldest = cachedModuleAccessVerifiers.keys().next().value
    if (oldest !== undefined) cachedModuleAccessVerifiers.delete(oldest)
  }
  const verifier = createPlatformModuleAccessVerifier({ endpointBaseUrl, sessionCookieName })
  cachedModuleAccessVerifiers.set(key, verifier)
  return verifier
}

export function clearPassAuthModuleVerifierCache(): void {
  cachedModuleAccessVerifiers.clear()
}

export function authorizePassAuthPreviewRequest(input: {
  access: PlatformModuleAccessDto
  moduleKey: ModuleKey
  method: string
  expectedPreviewId?: string
  hasPreviewToken: boolean
  read?: PreviewReadAuthorization
  createHttpError: CreateHttpError
}) {
  const preview = input.access.readonlyPreview
  if ((input.hasPreviewToken && !preview) || (preview && input.expectedPreviewId !== preview.id) ||
    (!preview && input.expectedPreviewId && input.expectedPreviewId !== 'none')) {
    throw input.createHttpError(403, '模拟视图已变化，请刷新页面')
  }
  if (preview) assertReadOnlyPreviewRequest({ context: preview, moduleKey: input.moduleKey,
    verifiedModuleKey: input.access.moduleKey, effectiveAccountId: input.access.accountId,
    method: input.method, read: input.read })
}

export interface AuthenticatePassAuthModuleRequestOptions {
  cookieHeader: string | undefined
  moduleKey: Extract<ModuleKey, 'seal' | 'expenses' | 'richer' | 'calculator' | 'folio' | 'buttercheck' | 'label' | 'pacta'>
  appLabel: string
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
  createHttpError: CreateHttpError
  onVerifierInfrastructureFailure?: (status: number) => void
  requestMethod?: string
  requestPreviewId?: string
  /** App-owned endpoint/data authorization. Unclassified preview requests are denied. */
  authorizePreviewRead?: (access: PlatformModuleAccessDto) => PreviewReadAuthorization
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
  requestMethod,
  requestPreviewId,
  authorizePreviewRead,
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
    ? getCachedModuleAccessVerifier(platformAuthVerifyUrl, sessionCookieName)
    : null)
  if (!verify) {
    throw createHttpError(503, 'PassAuth 模块访问校验未配置')
  }

  try {
    const previewToken = cookies[READ_ONLY_PREVIEW_COOKIE]
    const access = await verify({
      moduleKey: grantableModuleKey,
      sessionToken,
      debugToken: cookies[permissionDebugCookieName(grantableModuleKey)] ?? undefined,
      ...(previewToken ? { previewToken } : {}),
    })
    if (previewToken && !access.readonlyPreview) {
      throw createHttpError(403, '只读模拟会话不可用，请退出后重试')
    }
    if (access.readonlyPreview) {
      if (requestPreviewId !== access.readonlyPreview.id) throw createHttpError(403, '模拟视图已变化，请刷新页面')
      assertReadOnlyPreviewRequest({
        context: access.readonlyPreview,
        moduleKey: grantableModuleKey,
        verifiedModuleKey: access.moduleKey,
        effectiveAccountId: access.accountId,
        method: requestMethod ?? '',
        // Never evaluate a read authorizer on a mutating request.
        read: requestMethod === 'GET' || requestMethod === 'HEAD' ? authorizePreviewRead?.(access) : undefined,
      })
    }
    if (!access.readonlyPreview && requestPreviewId && requestPreviewId !== 'none') throw createHttpError(403, '模拟视图已变化，请刷新页面')
    return access
  } catch (error) {
    if (error instanceof ReadOnlyPreviewError) throw createHttpError(error.status, error.message)
    const normalized = normalizePlatformModuleAccessError(error)
    if (normalized.status >= 500) {
      onVerifierInfrastructureFailure?.(normalized.status)
    }
    throw createHttpError(normalized.status, normalized.message)
  }
}
