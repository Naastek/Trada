import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { SavedCalculation } from './api'

const CALCULATOR_BOOTSTRAP_CACHE_KEY = 'trada.calculator.bootstrap.v1'
const SESSION_CACHE_TTL_MS = 30 * 60 * 1000

export interface CalculatorBootstrapCachePayload {
  actor: {
    authUserId: string
    displayName: string
    isPlatformAdmin: boolean
  }
  calculations: SavedCalculation[]
}

interface CachedCalculatorEnvelope {
  version: 1
  authUserId: string
  savedAt: number
  payload: CalculatorBootstrapCachePayload
}

const memoryBootstrapCache = new Map<string, CachedCalculatorEnvelope>()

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

function isFresh(savedAt: number): boolean {
  if (!Number.isFinite(savedAt)) return false
  const now = Date.now()
  return now - savedAt <= SESSION_CACHE_TTL_MS && savedAt >= readRevokedAtMs()
}

export function readCachedCalculatorBootstrap(expectedAuthUserId?: string | null): CalculatorBootstrapCachePayload | null {
  if (isCacheDisabled() || !expectedAuthUserId) return null
  const mem = memoryBootstrapCache.get(expectedAuthUserId)
  if (mem && isFresh(mem.savedAt)) return mem.payload
  if (mem) memoryBootstrapCache.delete(expectedAuthUserId)
  try {
    const raw = window.sessionStorage.getItem(`${CALCULATOR_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedCalculatorEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== expectedAuthUserId || !parsed.payload || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isFresh(parsed.savedAt)) {
      window.sessionStorage.removeItem(`${CALCULATOR_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
      return null
    }
    memoryBootstrapCache.set(expectedAuthUserId, {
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

export function writeCachedCalculatorBootstrap(payload: CalculatorBootstrapCachePayload): void {
  if (isCacheDisabled()) return
  const authUserId = payload.actor.authUserId
  if (!authUserId) return
  const envelope: CachedCalculatorEnvelope = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    payload,
  }
  memoryBootstrapCache.set(authUserId, envelope)
  try {
    window.sessionStorage.setItem(`${CALCULATOR_BOOTSTRAP_CACHE_KEY}:${authUserId}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when sessionStorage quota is exceeded.
  }
}

export function clearCalculatorSessionCache(): void {
  memoryBootstrapCache.clear()
  if (typeof window === 'undefined') return
  try {
    const keysToRemove: string[] = []
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index)
      if (key && key.startsWith(`${CALCULATOR_BOOTSTRAP_CACHE_KEY}:`)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      window.sessionStorage.removeItem(key)
    }
  } catch {
    // Ignore storage errors.
  }
}
