import { isReadOnlyPreviewActive, requestErrorStatus } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'

const sessionPath = `${TRADA_API_BASE_PATHS.passauth}/auth/session`
const mePath = `${TRADA_API_BASE_PATHS.passauth}/auth/me`
const logoutPath = `${TRADA_API_BASE_PATHS.passauth}/auth/logout`

function createSessionError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

export async function checkPassAuthSession(renew: boolean, signal: AbortSignal): Promise<{ trusted: boolean } | null> {
  const response = await fetch(sessionPath, {
    method: renew ? 'POST' : 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal,
  })
  if (response.status === 401) return null
  if (!response.ok) throw new Error('无法核验 PassAuth 会话')
  const result = await response.json()
  if (typeof result?.trusted !== 'boolean') throw new Error('PassAuth 会话状态无效')
  return { trusted: result.trusted }
}

export interface RefreshPassAuthSessionOptions {
  onExpired: () => void
  signal?: AbortSignal
  throwOnError?: boolean
  errorMessage?: string
  createError?: (message: string, status: number) => Error
}

export async function refreshPassAuthSession({
  onExpired,
  signal,
  throwOnError = false,
  errorMessage = '会话检查失败，请重试。',
  createError = createSessionError,
}: RefreshPassAuthSessionOptions): Promise<void> {
  try {
    const response = await fetch(mePath, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal,
    })

    if (response.status === 401) {
      onExpired()
      return
    }

    if (!response.ok) {
      if (throwOnError) {
        throw createError(errorMessage, response.status)
      }
      console.warn(`PassAuth session refresh failed with status ${response.status}; will retry.`)
      return
    }

    const payload = (await response.json()) as { account?: unknown } | null
    if (!payload || typeof payload !== 'object' || !payload.account || typeof payload.account !== 'object') {
      onExpired()
    }
  } catch (error) {
    if (throwOnError) {
      throw error
    }
    const status = requestErrorStatus(error)
    if (status === 401 || (error instanceof DOMException && error.name === 'AbortError')) {
      return
    }
    console.warn(
      status
        ? `PassAuth session refresh failed with status ${status}; will retry.`
        : 'PassAuth session refresh failed; will retry.',
    )
  }
}

export interface RevokePassAuthSessionOptions {
  fallbackMessage?: string
  createError?: (message: string, status: number) => Error
  formatMessage?: (rawMessage: unknown, fallback: string) => string
}

export async function revokePassAuthSession({
  fallbackMessage = 'PassAuth 退出失败',
  createError = createSessionError,
  formatMessage,
}: RevokePassAuthSessionOptions = {}): Promise<void> {
  const response = await fetch(logoutPath, {
    method: 'POST',
    credentials: 'include',
  })

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null
    const message = formatMessage
      ? formatMessage(body?.message, fallbackMessage)
      : (typeof body?.message === 'string' && body.message.trim() ? body.message : fallbackMessage)
    throw createError(message, response.status)
  }
}

const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'
const SHELL_SESSION_TTL_MS = 30 * 60 * 1000

export interface ShellSessionSnapshot {
  version: 1
  authUserId: string | null
  displayName: string
  isPlatformAdmin: boolean
  savedAt: number
}

function readRevokedAtMs(): number {
  try {
    const raw = window.localStorage.getItem(SESSION_REVOKED_STORAGE_KEY)
    if (!raw) return 0
    const ts = Number(raw.split(':')[0])
    return Number.isFinite(ts) ? ts : 0
  } catch {
    return 0
  }
}

export function readShellSessionSnapshot(disabled = false): ShellSessionSnapshot | null {
  if (disabled || typeof window === 'undefined' || isReadOnlyPreviewActive()) return null
  try {
    const raw = window.localStorage.getItem(SHELL_SESSION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ShellSessionSnapshot> | null
    if (!parsed || parsed.version !== 1 || typeof parsed.displayName !== 'string' || !parsed.displayName.trim()) {
      return null
    }
    if (typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt)) return null
    const now = Date.now()
    if (now - parsed.savedAt > SHELL_SESSION_TTL_MS || parsed.savedAt < readRevokedAtMs()) {
      window.localStorage.removeItem(SHELL_SESSION_STORAGE_KEY)
      return null
    }
    return {
      version: 1,
      authUserId: typeof parsed.authUserId === 'string' ? parsed.authUserId : null,
      displayName: parsed.displayName,
      isPlatformAdmin: parsed.isPlatformAdmin === true,
      savedAt: parsed.savedAt,
    }
  } catch {
    return null
  }
}

export function writeShellSessionSnapshot(
  snapshot: Omit<ShellSessionSnapshot, 'version' | 'savedAt'>,
  disabled = false,
): void {
  if (disabled || typeof window === 'undefined' || isReadOnlyPreviewActive()) return
  if (!snapshot.displayName.trim()) return
  try {
    const payload: ShellSessionSnapshot = {
      version: 1,
      authUserId: snapshot.authUserId ?? null,
      displayName: snapshot.displayName,
      isPlatformAdmin: snapshot.isPlatformAdmin === true,
      savedAt: Date.now(),
    }
    window.localStorage.setItem(SHELL_SESSION_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}

export function clearShellSessionSnapshot(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(SHELL_SESSION_STORAGE_KEY)
  } catch {
    // Ignore storage errors.
  }
}
