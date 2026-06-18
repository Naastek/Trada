export const MODULE_KEYS = ['formdesk', 'stoka', 'seal'] as const
export type ModuleKey = (typeof MODULE_KEYS)[number]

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
  permissionDebug?: PermissionDebugContext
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
      displayName: typeof access.displayName === 'string' ? access.displayName : undefined,
      roleLabel: optionalTrimmedString(access.roleLabel),
      isPlatformAdmin: access.isPlatformAdmin === true,
      moduleKey: responseModuleKey,
      permissionDebug: parsePermissionDebugContext(access.permissionDebug, responseModuleKey),
    }
  }
}
