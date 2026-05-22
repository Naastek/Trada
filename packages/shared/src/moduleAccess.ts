export const MODULE_KEYS = ['formdesk', 'stoka'] as const
export type ModuleKey = (typeof MODULE_KEYS)[number]

export const PLATFORM_AUTH_MODES = ['off', 'bridge', 'required'] as const
export type PlatformAuthMode = (typeof PLATFORM_AUTH_MODES)[number]

export interface ModuleGrant {
  accountId: string
  moduleKey: ModuleKey
  enabled: boolean
}

export interface PlatformModuleAccess {
  accountId: string
  username: string
  moduleKey: ModuleKey
}

export interface VerifyPlatformModuleAccessInput {
  moduleKey: ModuleKey
  sessionToken: string
  debugToken?: string
}

export type VerifyPlatformModuleAccess = (
  input: VerifyPlatformModuleAccessInput,
) => Promise<PlatformModuleAccess>

export interface PlatformModuleAccessVerifierOptions {
  endpointBaseUrl: string
  sessionCookieName?: string
}

export function parseModuleKey(value: string): ModuleKey | null {
  return MODULE_KEYS.includes(value as ModuleKey) ? (value as ModuleKey) : null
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

export function createPlatformModuleAccessVerifier({
  endpointBaseUrl,
  sessionCookieName = 'passauth_session',
}: PlatformModuleAccessVerifierOptions): VerifyPlatformModuleAccess {
  const normalizedBaseUrl = endpointBaseUrl.trim()

  return async ({ moduleKey, sessionToken, debugToken }) => {
    const url = new URL(`/internal/passauth/module-access/${moduleKey}`, normalizedBaseUrl)
    const cookies = [`${sessionCookieName}=${encodeURIComponent(sessionToken)}`]
    if (debugToken) {
      cookies.push(`${permissionDebugCookieName(moduleKey)}=${encodeURIComponent(debugToken)}`)
    }
    const response = await fetch(url, {
      headers: {
        Cookie: cookies.join('; '),
      },
    })

    if (!response.ok) {
      const error = new Error('PassAuth module access denied')
      Object.assign(error, { status: response.status })
      throw error
    }

    const body = await response.json() as { access?: Partial<PlatformModuleAccess> }
    const access = body.access
    const responseModuleKey = typeof access?.moduleKey === 'string' ? parseModuleKey(access.moduleKey) : null

    if (
      typeof access?.accountId !== 'string' ||
      typeof access?.username !== 'string' ||
      responseModuleKey !== moduleKey
    ) {
      throw new Error('PassAuth module access response is invalid')
    }

    return {
      accountId: access.accountId,
      username: access.username,
      moduleKey: responseModuleKey,
    }
  }
}
