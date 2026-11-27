import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { AuditEntry, PassAuthAccount, StatePayload } from './api/client'

const EXPENSES_BOOTSTRAP_CACHE_KEY = 'trada.expenses.bootstrap.v1'
const EXPENSES_ENDPOINT_CACHE_KEY = 'trada.expenses.endpoint.v1'
const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'

export interface ExpensesBootstrapCachePayload {
  state: StatePayload
  account: PassAuthAccount
}

interface CachedExpensesEnvelope {
  version: 1
  authUserId: string
  savedAt: number
  payload: ExpensesBootstrapCachePayload
}

interface CachedEndpointEnvelope<T> {
  version: 1
  authUserId: string
  savedAt: number
  etag?: string
  data: T
}

const memoryBootstrapCache = new Map<string, CachedExpensesEnvelope>()
const memoryEndpointCache = new Map<string, CachedEndpointEnvelope<unknown>>()
let storageListenersBound = false

function bindStorageInvalidationListeners(): void {
  if (storageListenersBound || typeof window === 'undefined') return
  storageListenersBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY) {
      clearExpensesSessionCache()
      return
    }
    if (event.key === SHELL_SESSION_STORAGE_KEY && !event.newValue) {
      clearExpensesSessionCache()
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

export function readCachedExpensesBootstrap(expectedAuthUserId?: string | null): ExpensesBootstrapCachePayload | null {
  if (isCacheDisabled() || !expectedAuthUserId) return null
  bindStorageInvalidationListeners()
  const mem = memoryBootstrapCache.get(expectedAuthUserId)
  if (mem && isValidTimestamp(mem.savedAt)) return mem.payload
  if (mem) memoryBootstrapCache.delete(expectedAuthUserId)
  try {
    const raw = window.localStorage.getItem(`${EXPENSES_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedExpensesEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== expectedAuthUserId || !parsed.payload || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt)) {
      window.localStorage.removeItem(`${EXPENSES_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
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

export function writeCachedExpensesBootstrap(payload: ExpensesBootstrapCachePayload): void {
  if (isCacheDisabled()) return
  const authUserId = payload.account.id
  if (!authUserId) return
  bindStorageInvalidationListeners()
  const envelope: CachedExpensesEnvelope = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    payload,
  }
  memoryBootstrapCache.set(authUserId, envelope)
  try {
    window.localStorage.setItem(`${EXPENSES_BOOTSTRAP_CACHE_KEY}:${authUserId}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function readCachedExpensesEndpoint<T>(
  authUserId: string | null | undefined,
  endpointKey: string,
): { data: T; etag?: string } | null {
  if (isCacheDisabled() || !authUserId || !endpointKey) return null
  bindStorageInvalidationListeners()
  const storageKey = `${EXPENSES_ENDPOINT_CACHE_KEY}:${authUserId}:${endpointKey}`
  const mem = memoryEndpointCache.get(storageKey) as CachedEndpointEnvelope<T> | undefined
  if (mem && mem.authUserId === authUserId && isValidTimestamp(mem.savedAt)) {
    return { data: mem.data, etag: mem.etag }
  }
  if (mem) memoryEndpointCache.delete(storageKey)
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedEndpointEnvelope<T>> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== authUserId || parsed.data === undefined || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt)) {
      window.localStorage.removeItem(storageKey)
      return null
    }
    const etag = typeof parsed.etag === 'string' && parsed.etag ? parsed.etag : undefined
    memoryEndpointCache.set(storageKey, {
      version: 1,
      authUserId,
      savedAt: parsed.savedAt,
      ...(etag ? { etag } : {}),
      data: parsed.data,
    })
    return { data: parsed.data, etag }
  } catch {
    return null
  }
}

export function writeCachedExpensesEndpoint<T>(
  authUserId: string | null | undefined,
  endpointKey: string,
  data: T,
  etag?: string | null,
): void {
  if (isCacheDisabled() || !authUserId || !endpointKey) return
  bindStorageInvalidationListeners()
  const storageKey = `${EXPENSES_ENDPOINT_CACHE_KEY}:${authUserId}:${endpointKey}`
  const normalizedEtag = typeof etag === 'string' && etag ? etag : undefined
  const envelope: CachedEndpointEnvelope<T> = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    ...(normalizedEtag ? { etag: normalizedEtag } : {}),
    data,
  }
  if (memoryEndpointCache.size > 40) {
    const oldest = memoryEndpointCache.keys().next().value
    if (oldest !== undefined) memoryEndpointCache.delete(oldest)
  }
  memoryEndpointCache.set(storageKey, envelope)
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function readCachedExpensesAudit(authUserId?: string | null): AuditEntry[] | null {
  return readCachedExpensesEndpoint<{ audit: AuditEntry[] }>(authUserId, '/api/audit')?.data.audit ?? null
}

export function writeCachedExpensesAudit(authUserId: string, audit: AuditEntry[], etag?: string | null): void {
  writeCachedExpensesEndpoint(authUserId, '/api/audit', { audit }, etag)
}

export function clearExpensesSessionCache(): void {
  memoryBootstrapCache.clear()
  memoryEndpointCache.clear()
  if (typeof window === 'undefined') return
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      const keysToRemove: string[] = []
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (
          key &&
          (key.startsWith(`${EXPENSES_BOOTSTRAP_CACHE_KEY}:`) || key.startsWith(`${EXPENSES_ENDPOINT_CACHE_KEY}:`))
        ) {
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
