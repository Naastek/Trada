import { MODULE_KEYS, parseModuleKey as parseManifestModuleKey, type ModuleKey } from './appManifest.js'
import { READ_ONLY_PREVIEW_COOKIE, parseReadOnlyPreviewContext, type ReadOnlyPreviewContext } from './readOnlyPreview.js'

export { READ_ONLY_PREVIEW_COOKIE, assertReadOnlyPreviewRequest, ReadOnlyPreviewError, type ReadOnlyPreviewContext, type PreviewReadAuthorization } from './readOnlyPreview.js'

export { MODULE_KEYS, type ModuleKey }

export const PLATFORM_AUTH_MODES = ['off', 'bridge', 'required'] as const
export type PlatformAuthMode = (typeof PLATFORM_AUTH_MODES)[number]

export interface ModuleGrant {
  accountId: string
  moduleKey: ModuleKey
  enabled: boolean
  roleLabel?: string
}

export interface PlatformModuleAccess {
  accountId: string
  username: string
  displayName?: string
  roleLabel?: string
  isPlatformAdmin?: boolean
  moduleKey: ModuleKey
  subordinateAccountIds?: string[]
  permissionDebug?: PermissionDebugContext
  readonlyPreview?: ReadOnlyPreviewContext
}

export interface PermissionDebugAccount {
  accountId: string
  username: string
  displayName: string
}

export interface PermissionDebugContext {
  actor: PermissionDebugAccount
  target: PermissionDebugAccount
  moduleKey: ModuleKey
  expiresAt: string
}

export interface VerifyPlatformModuleAccessInput {
  moduleKey: ModuleKey
  sessionToken: string
  debugToken?: string
  previewToken?: string
}

export type VerifyPlatformModuleAccess = (
  input: VerifyPlatformModuleAccessInput,
) => Promise<PlatformModuleAccess>

export interface PlatformModuleAccessVerifierOptions {
  endpointBaseUrl: string
  requestTimeoutMs?: number
  sessionCookieName?: string
}

export interface PlatformSessionIdentity {
  authUserId: string
  username: string
  displayName?: string
  isPlatformAdmin?: boolean
  status: 'active'
}

export interface VerifyPlatformSessionIdentityInput {
  sessionToken: string
}

export type VerifyPlatformSessionIdentity = (
  input: VerifyPlatformSessionIdentityInput,
) => Promise<PlatformSessionIdentity>

export interface PlatformSessionVerifierOptions {
  endpointBaseUrl: string
  internalToken: string
  requestTimeoutMs?: number
  sessionCookieName?: string
}

export const DEFAULT_MODULE_HTTP_TIMEOUT_MS = 5_000
export const MIN_PRODUCTION_SECRET_BYTES = 32
/** Marks a 401 from session-identity as rejected internal credentials, not a user session denial. */
export const PLATFORM_INTERNAL_AUTH_REJECTED_HEADER = 'x-trada-internal-auth-rejected'

/** Fail closed: only an explicit local environment bypasses production secret guards. */
export function isProductionLikeEnvironment(nodeEnv: string | null | undefined): boolean {
  const normalized = nodeEnv?.trim().toLowerCase() ?? ''
  return normalized !== 'development' && normalized !== 'test'
}

const KNOWN_SECRET_PLACEHOLDERS = new Set([
  'change-me',
  'changeme',
  'default-internal-token',
  'default-session-secret',
  'dev-internal-token',
  'dev-session-secret',
  'example-secret',
  'replace-before-first-seed',
  'replace-me',
  'replace-with-long-random-password',
  'replace-with-long-random-secret',
  'replace-with-password',
  'replace-with-same-internal-token-as-passauth-and-formdesk',
  'replace-with-same-secret-as-formdesk',
  'replace-with-same-secret-as-stoka',
  'secret',
  'set-explicitly',
  'test-secret',
  'your-secret-here',
])

export class PlatformModuleAccessError extends Error {
  readonly status: number

  constructor(
    status: number,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, options)
    this.name = 'PlatformModuleAccessError'
    this.status = validErrorStatus(status) ?? 502
  }
}

export function assertStrongProductionSecret(name: string, value: string | null | undefined): string {
  const normalized = value?.trim() ?? ''

  if (!normalized) {
    throw new Error(`${name} is required in a production-like environment`)
  }

  if (KNOWN_SECRET_PLACEHOLDERS.has(normalized.toLowerCase())) {
    throw new Error(`${name} must not use a known placeholder in a production-like environment`)
  }

  if (new TextEncoder().encode(normalized).byteLength < MIN_PRODUCTION_SECRET_BYTES) {
    throw new Error(`${name} must contain at least ${MIN_PRODUCTION_SECRET_BYTES} UTF-8 bytes in a production-like environment`)
  }

  return normalized
}

function validErrorStatus(status: unknown): number | null {
  return typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
    ? status
    : null
}

function statusFromError(error: unknown): number | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error
  ) {
    return validErrorStatus(error.status)
  }

  return null
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function publicModuleAccessErrorMessage(status: number): string {
  if (status === 401) return '请先登录 PassAuth'
  if (status === 403) return '当前账号无权访问该模块'
  if (status === 504) return 'PassAuth 模块访问校验超时'
  return 'PassAuth 模块访问校验失败'
}

export function normalizePlatformModuleAccessError(error: unknown): PlatformModuleAccessError {
  const explicitStatus = statusFromError(error)
  if (explicitStatus !== null) {
    const message = publicModuleAccessErrorMessage(explicitStatus)
    if (
      error instanceof PlatformModuleAccessError &&
      error.status === explicitStatus &&
      error.message === message
    ) {
      return error
    }
    return new PlatformModuleAccessError(
      explicitStatus,
      message,
      { cause: error },
    )
  }

  if (isTimeoutError(error)) {
    return new PlatformModuleAccessError(504, publicModuleAccessErrorMessage(504), { cause: error })
  }

  return new PlatformModuleAccessError(502, publicModuleAccessErrorMessage(502), { cause: error })
}

function requestTimeout(value: number | undefined): number {
  const timeoutMs = value ?? DEFAULT_MODULE_HTTP_TIMEOUT_MS

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('Module HTTP request timeout must be a positive finite number')
  }

  return Math.ceil(timeoutMs)
}

export function parseModuleKey(value: string): ModuleKey | null {
  return parseManifestModuleKey(value)
}

export function permissionDebugCookieName(moduleKey: ModuleKey): string {
  return `passauth_debug_${moduleKey}`
}

export function parsePlatformAuthMode(value: string | undefined, fallback: PlatformAuthMode = 'bridge'): PlatformAuthMode {
  if (!value) {
    return fallback
  }

  const normalized = value.trim().toLowerCase()

  if (!normalized) {
    return fallback
  }

  if (!PLATFORM_AUTH_MODES.includes(normalized as PlatformAuthMode)) {
    throw new Error(`Invalid PLATFORM_AUTH_MODE: ${value}`)
  }

  return normalized as PlatformAuthMode
}

export function parsePlatformAuthVerifyUrl(
  value: string | undefined,
  platformAuthMode: PlatformAuthMode,
): string | undefined {
  const normalized = value?.trim()

  if (!normalized) {
    if (platformAuthMode === 'required') {
      throw new Error('PLATFORM_AUTH_VERIFY_URL is required when PLATFORM_AUTH_MODE=required')
    }
    return undefined
  }

  try {
    const url = new URL(normalized)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('unsupported protocol')
    }
  } catch {
    throw new Error('PLATFORM_AUTH_VERIFY_URL must be an absolute HTTP(S) URL')
  }

  return normalized
}

function optionalTrimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parsePermissionDebugAccount(value: unknown): PermissionDebugAccount | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const account = value as Partial<PermissionDebugAccount>

  if (
    typeof account.accountId !== 'string' ||
    typeof account.username !== 'string' ||
    typeof account.displayName !== 'string'
  ) {
    return null
  }

  return {
    accountId: account.accountId,
    username: account.username,
    displayName: account.displayName,
  }
}

function parsePermissionDebugContext(value: unknown, moduleKey: ModuleKey): PermissionDebugContext | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }

  const context = value as Partial<PermissionDebugContext>
  const actor = parsePermissionDebugAccount(context.actor)
  const target = parsePermissionDebugAccount(context.target)
  const responseModuleKey = typeof context.moduleKey === 'string' ? parseModuleKey(context.moduleKey) : null

  if (!actor || !target || responseModuleKey !== moduleKey || typeof context.expiresAt !== 'string') {
    return undefined
  }

  return {
    actor,
    target,
    moduleKey: responseModuleKey,
    expiresAt: context.expiresAt,
  }
}

export function createPlatformModuleAccessVerifier({
  endpointBaseUrl,
  requestTimeoutMs,
  sessionCookieName = 'passauth_session',
}: PlatformModuleAccessVerifierOptions): VerifyPlatformModuleAccess {
  const normalizedBaseUrl = endpointBaseUrl.trim()
  const timeoutMs = requestTimeout(requestTimeoutMs)

  return async ({ moduleKey, sessionToken, debugToken, previewToken }) => {
    const url = new URL(`/internal/passauth/module-access/${moduleKey}`, normalizedBaseUrl)
    const cookies = [`${sessionCookieName}=${encodeURIComponent(sessionToken)}`]
    if (debugToken) {
      cookies.push(`${permissionDebugCookieName(moduleKey)}=${encodeURIComponent(debugToken)}`)
    }
    if (previewToken) cookies.push(`${READ_ONLY_PREVIEW_COOKIE}=${encodeURIComponent(previewToken)}`)
    let response: Response

    try {
      response = await fetch(url, {
        headers: {
          Cookie: cookies.join('; '),
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw normalizePlatformModuleAccessError(error)
    }

    if (!response.ok) {
      const status = validErrorStatus(response.status) ?? 502
      throw new PlatformModuleAccessError(status, publicModuleAccessErrorMessage(status))
    }

    let body: { access?: Partial<PlatformModuleAccess> }
    try {
      body = await response.json() as { access?: Partial<PlatformModuleAccess> }
    } catch (error) {
      throw normalizePlatformModuleAccessError(error)
    }
    const access = body.access
    const responseModuleKey = typeof access?.moduleKey === 'string' ? parseModuleKey(access.moduleKey) : null

    if (
      typeof access?.accountId !== 'string' ||
      typeof access?.username !== 'string' ||
      responseModuleKey !== moduleKey
    ) {
      const cause = new Error('PassAuth module access response is invalid')
      throw new PlatformModuleAccessError(502, publicModuleAccessErrorMessage(502), { cause })
    }

    let readonlyPreview: ReadOnlyPreviewContext | undefined
    if (previewToken || access.readonlyPreview !== undefined) {
      try {
        readonlyPreview = parseReadOnlyPreviewContext(access.readonlyPreview, access.accountId)
      } catch (cause) {
        throw new PlatformModuleAccessError(403, '只读模拟会话不可用，请退出后重试', { cause })
      }
    }

    const subordinateAccountIds = Array.isArray(access.subordinateAccountIds)
      ? access.subordinateAccountIds.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : undefined

    return {
      accountId: access.accountId,
      username: access.username,
      displayName: typeof access.displayName === 'string' ? access.displayName : undefined,
      roleLabel: optionalTrimmedString(access.roleLabel),
      isPlatformAdmin: access.isPlatformAdmin === true,
      moduleKey: responseModuleKey,
      ...(subordinateAccountIds && subordinateAccountIds.length > 0 ? { subordinateAccountIds } : {}),
      permissionDebug: parsePermissionDebugContext(access.permissionDebug, responseModuleKey),
      ...(readonlyPreview ? { readonlyPreview } : {}),
    }
  }
}

/** Verifies a PassAuth session for internal flows that only need shared identity. */
export function createPlatformSessionVerifier({
  endpointBaseUrl,
  internalToken,
  requestTimeoutMs,
  sessionCookieName = 'passauth_session',
}: PlatformSessionVerifierOptions): VerifyPlatformSessionIdentity {
  const normalizedBaseUrl = endpointBaseUrl.trim()
  const normalizedInternalToken = internalToken.trim()
  const timeoutMs = requestTimeout(requestTimeoutMs)

  if (!normalizedInternalToken) {
    throw new Error('PassAuth internal token is required for session verification')
  }

  return async ({ sessionToken }) => {
    let response: Response
    try {
      response = await fetch(new URL('/internal/passauth/session-identity', normalizedBaseUrl), {
        headers: {
          Cookie: `${sessionCookieName}=${encodeURIComponent(sessionToken)}`,
          'x-trada-internal-token': normalizedInternalToken,
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw normalizePlatformModuleAccessError(error)
    }

    if (!response.ok) {
      const status = validErrorStatus(response.status) ?? 502
      if (status === 401 && response.headers.get(PLATFORM_INTERNAL_AUTH_REJECTED_HEADER) === '1') {
        throw new PlatformModuleAccessError(502, publicModuleAccessErrorMessage(502), {
          cause: new Error('PassAuth internal session verifier authentication failed'),
        })
      }
      // session-identity is an authentication gate for shared tools. Its only
      // authorization-style denial is a temporary-password session, which must
      // force the caller back through the PassAuth login/password-change flow.
      if (status === 403) {
        throw new PlatformModuleAccessError(401, publicModuleAccessErrorMessage(401))
      }
      throw new PlatformModuleAccessError(status, publicModuleAccessErrorMessage(status))
    }

    let body: { identity?: Partial<PlatformSessionIdentity> }
    try {
      body = await response.json() as { identity?: Partial<PlatformSessionIdentity> }
    } catch (error) {
      throw normalizePlatformModuleAccessError(error)
    }
    const identity = body.identity
    if (
      typeof identity?.authUserId !== 'string' ||
      typeof identity.username !== 'string' ||
      identity.status !== 'active'
    ) {
      throw new PlatformModuleAccessError(502, publicModuleAccessErrorMessage(502), {
        cause: new Error('PassAuth session identity response is invalid'),
      })
    }
    return {
      authUserId: identity.authUserId,
      username: identity.username,
      displayName: optionalTrimmedString(identity.displayName),
      isPlatformAdmin: identity.isPlatformAdmin === true,
      status: 'active',
    }
  }
}
