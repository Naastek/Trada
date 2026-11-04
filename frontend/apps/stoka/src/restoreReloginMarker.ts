import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'

type StoredRestoreReloginMarker = {
  version: 2
}

function restoreReloginStorageKey(userId: string) {
  return `stoka:restore-relogin-required:${userId}`
}

export function readStoredRestoreReloginMarker(userId: string): StoredRestoreReloginMarker | null {
  if (isReadOnlyPreviewActive()) return null
  try {
    const raw = window.localStorage.getItem(restoreReloginStorageKey(userId))
    if (!raw) return null
    const value = JSON.parse(raw) as Record<string, unknown>
    if (value.version === 2) return { version: 2 }
    if (
      value.version === 1 &&
      typeof value.passAuthRevoked === 'boolean' &&
      typeof value.localRevoked === 'boolean'
    ) return { version: 2 }
    return null
  } catch {
    return null
  }
}

export function writeStoredRestoreReloginMarker(userId: string) {
  if (isReadOnlyPreviewActive()) return
  try {
    window.localStorage.setItem(restoreReloginStorageKey(userId), JSON.stringify({
      version: 2,
    } satisfies StoredRestoreReloginMarker))
  } catch {
    // The in-memory hard gate remains authoritative if browser storage is unavailable.
  }
}

export function clearStoredRestoreReloginMarker(userId: string) {
  if (isReadOnlyPreviewActive()) return
  try {
    window.localStorage.removeItem(restoreReloginStorageKey(userId))
  } catch {
    // A stale marker is safer than unlocking a restored workspace early.
  }
}

