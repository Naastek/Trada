import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'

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

export function isPassAuthDebugInLocation(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return new URLSearchParams(window.location.search).has('passauthDebug')
  } catch {
    return false
  }
}

export function readShellSessionSnapshot(disabled = false): ShellSessionSnapshot | null {
  if (disabled || typeof window === 'undefined' || isReadOnlyPreviewActive() || isPassAuthDebugInLocation()) return null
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
  if (disabled || typeof window === 'undefined' || isReadOnlyPreviewActive() || isPassAuthDebugInLocation()) return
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
