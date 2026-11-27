import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'

const BUTTERCHECK_ACTOR_CACHE_KEY = 'trada.buttercheck.actor.v1'
const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'

export interface ButtercheckActorCachePayload {
  authUserId: string
  displayName: string
  isPlatformAdmin?: boolean
}

interface CachedButtercheckEnvelope {
  version: 1
  authUserId: string
  savedAt: number
  payload: ButtercheckActorCachePayload
}

// Buttercheck business tasks, files, and results are strictly session-isolated on the server
// and must never be persisted to browser storage; only the actor identity shell is cached here.
const memoryActorCache = new Map<string, CachedButtercheckEnvelope>()
let storageListenersBound = false

function bindStorageInvalidationListeners(): void {
  if (storageListenersBound || typeof window === 'undefined') return
  storageListenersBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY) {
      clearButtercheckSessionCache()
      return
    }
    if (event.key === SHELL_SESSION_STORAGE_KEY && !event.newValue) {
      clearButtercheckSessionCache()
    }
  })
}

function readRevokedAtMs(): number {
  if (typeof window === 'undefined') return 0
  try {
    const raw = window.localStorage.getItem(SESSION_REVOKED_STORAGE_KEY)
    if (!raw) return 0
    const ts = Number(raw.split(':')[0])
    return Number.isFinite(ts) ? ts : 0
  } catch {
    return 0
  }
}

function isCacheDisabled(): boolean {
  if (typeof window === 'undefined') return true
  if (isReadOnlyPreviewActive()) return true
  try {
    const params = new URLSearchParams(window.location.search)
    if (params.has('passauthDebug') || params.get('integrationEmbed') === '1') return true
  } catch {
    return true
  }
  return false
}

function isValidTimestamp(savedAt: number): boolean {
  return Number.isFinite(savedAt) && savedAt >= readRevokedAtMs()
}

export function readCachedButtercheckActor(expectedAuthUserId?: string | null): ButtercheckActorCachePayload | null {
  if (isCacheDisabled() || !expectedAuthUserId) return null
  bindStorageInvalidationListeners()
  const mem = memoryActorCache.get(expectedAuthUserId)
  if (mem && isValidTimestamp(mem.savedAt)) return mem.payload
  if (mem) memoryActorCache.delete(expectedAuthUserId)
  try {
    const raw = window.localStorage.getItem(`${BUTTERCHECK_ACTOR_CACHE_KEY}:${expectedAuthUserId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedButtercheckEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== expectedAuthUserId || !parsed.payload || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt)) {
      window.localStorage.removeItem(`${BUTTERCHECK_ACTOR_CACHE_KEY}:${expectedAuthUserId}`)
      return null
    }
    memoryActorCache.set(expectedAuthUserId, {
      version: 1,
      authUserId: expectedAuthUserId,
      savedAt: parsed.savedAt,
      payload: parsed.payload,
    })
    return parsed.payload
  } catch {
    return null
  }
}

export function writeCachedButtercheckActor(payload: ButtercheckActorCachePayload): void {
  if (isCacheDisabled()) return
  const authUserId = payload.authUserId
  if (!authUserId) return
  bindStorageInvalidationListeners()
  const envelope: CachedButtercheckEnvelope = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    payload,
  }
  memoryActorCache.set(authUserId, envelope)
  try {
    window.localStorage.setItem(`${BUTTERCHECK_ACTOR_CACHE_KEY}:${authUserId}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function clearButtercheckSessionCache(): void {
  memoryActorCache.clear()
  if (typeof window === 'undefined') return
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      const keysToRemove: string[] = []
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (key && key.startsWith(`${BUTTERCHECK_ACTOR_CACHE_KEY}:`)) {
          keysToRemove.push(key)
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key)
      }
    } catch {
      // Ignore storage errors.
    }
  }
}
