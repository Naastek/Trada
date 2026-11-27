import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { SavedCalculation } from './api'

const CALCULATOR_BOOTSTRAP_CACHE_KEY = 'trada.calculator.bootstrap.v1'
const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'

export interface CalculatorBootstrapCachePayload {
  actor: {
    authUserId: string
    displayName: string
    isPlatformAdmin: boolean
  }
  calculations: SavedCalculation[]
}

export interface CalculatorBootstrapCacheEntry {
  payload: CalculatorBootstrapCachePayload
  etag?: string
}

interface CachedCalculatorEnvelope {
  version: 1
  authUserId: string
  savedAt: number
  etag?: string
  payload: CalculatorBootstrapCachePayload
}

const memoryBootstrapCache = new Map<string, CachedCalculatorEnvelope>()
let storageListenersBound = false

function bindStorageInvalidationListeners(): void {
  if (storageListenersBound || typeof window === 'undefined') return
  storageListenersBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY) {
      clearCalculatorSessionCache()
      return
    }
    if (event.key === SHELL_SESSION_STORAGE_KEY && !event.newValue) {
      clearCalculatorSessionCache()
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

export function readCachedCalculatorBootstrapEntry(expectedAuthUserId?: string | null): CalculatorBootstrapCacheEntry | null {
  if (isCacheDisabled() || !expectedAuthUserId) return null
  bindStorageInvalidationListeners()
  const mem = memoryBootstrapCache.get(expectedAuthUserId)
  if (mem && isValidTimestamp(mem.savedAt)) {
    return { payload: mem.payload, etag: mem.etag }
  }
  if (mem) memoryBootstrapCache.delete(expectedAuthUserId)
  try {
    const raw = window.localStorage.getItem(`${CALCULATOR_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedCalculatorEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== expectedAuthUserId || !parsed.payload || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt)) {
      window.localStorage.removeItem(`${CALCULATOR_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
      return null
    }
    const etag = typeof parsed.etag === 'string' && parsed.etag ? parsed.etag : undefined
    const envelope: CachedCalculatorEnvelope = {
      version: 1,
      authUserId: expectedAuthUserId,
      savedAt: parsed.savedAt,
      ...(etag ? { etag } : {}),
      payload: parsed.payload,
    }
    memoryBootstrapCache.set(expectedAuthUserId, envelope)
    return { payload: parsed.payload, etag }
  } catch {
    return null
  }
}

export function readCachedCalculatorBootstrap(expectedAuthUserId?: string | null): CalculatorBootstrapCachePayload | null {
  return readCachedCalculatorBootstrapEntry(expectedAuthUserId)?.payload ?? null
}

export function writeCachedCalculatorBootstrap(payload: CalculatorBootstrapCachePayload, etag?: string | null): void {
  if (isCacheDisabled()) return
  const authUserId = payload.actor.authUserId
  if (!authUserId) return
  bindStorageInvalidationListeners()
  const normalizedEtag = typeof etag === 'string' && etag ? etag : undefined
  const envelope: CachedCalculatorEnvelope = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    ...(normalizedEtag ? { etag: normalizedEtag } : {}),
    payload,
  }
  memoryBootstrapCache.set(authUserId, envelope)
  try {
    window.localStorage.setItem(`${CALCULATOR_BOOTSTRAP_CACHE_KEY}:${authUserId}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function clearCalculatorSessionCache(): void {
  memoryBootstrapCache.clear()
  if (typeof window === 'undefined') return
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      const keysToRemove: string[] = []
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (key && key.startsWith(`${CALCULATOR_BOOTSTRAP_CACHE_KEY}:`)) {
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
