import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from './sessionGuard'

const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'
const SHELL_SESSION_TTL_MS = 30 * 60 * 1000
const LAST_CACHE_USER_STORAGE_KEY = 'trada.swr.last-user.v1'
const SWR_STORAGE_PREFIX = 'trada.swr.'
/** Persistent local cache default TTL (7 days); freshness is validated on demand via HTTP ETag / 304. */
export const DEFAULT_PERSISTENT_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_MAX_BYTES = 2_500_000

interface StoredSwrEntry<T> {
  version: 2
  authUserId: string
  savedAt: number
  etag?: string | null
  data: T
}

interface MemorySwrEntry<T> {
  authUserId: string | null
  savedAt: number
  etag: string | null
  data: T
}

export interface CachedSwrRecord<T> {
  data: T
  etag: string | null
  savedAt: number
  authUserId: string | null
}

const clearCallbacks = new Set<() => void>()
let globalListenersBound = false

export function isSwrCacheDisabled(): boolean {
  if (typeof window === 'undefined') return true
  if (isReadOnlyPreviewActive()) return true
  try {
    const params = new URLSearchParams(window.location.search)
    if (params.has('passauthDebug') || params.get('integrationEmbed') === '1') {
      return true
    }
  } catch {
    return true
  }
  return false
}

function clearLastCacheUser(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(LAST_CACHE_USER_STORAGE_KEY)
  } catch {
    // Ignore storage errors.
  }
}

function writeLastCacheUser(authUserId: string, savedAt: number): void {
  if (isSwrCacheDisabled()) return
  try {
    window.localStorage.setItem(
      LAST_CACHE_USER_STORAGE_KEY,
      JSON.stringify({ version: 1, authUserId, savedAt }),
    )
  } catch {
    // Ignore storage errors.
  }
}

function readLastCacheUser(): string | null {
  if (isSwrCacheDisabled()) return null
  try {
    const raw = window.localStorage.getItem(LAST_CACHE_USER_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as {
      version?: unknown
      authUserId?: unknown
      savedAt?: unknown
    } | null
    if (!parsed || parsed.version !== 1) return null
    if (typeof parsed.authUserId !== 'string' || !parsed.authUserId.trim()) return null
    if (typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt)) return null
    const now = Date.now()
    if (now - parsed.savedAt > DEFAULT_PERSISTENT_TTL_MS || parsed.savedAt < readRevokedAtMs()) {
      window.localStorage.removeItem(LAST_CACHE_USER_STORAGE_KEY)
      return null
    }
    return parsed.authUserId
  } catch {
    return null
  }
}

export function clearAllSwrCaches(): void {
  clearLastCacheUser()
  for (const clear of clearCallbacks) {
    try {
      clear()
    } catch {
      // Ignore cleanup errors.
    }
  }
  if (typeof window !== 'undefined') {
    for (const storage of [window.localStorage, window.sessionStorage]) {
      try {
        const keysToRemove: string[] = []
        for (let i = 0; i < storage.length; i++) {
          const k = storage.key(i)
          if (k && k.startsWith(SWR_STORAGE_PREFIX)) {
            keysToRemove.push(k)
          }
        }
        for (const k of keysToRemove) {
          storage.removeItem(k)
        }
      } catch {
        // Ignore storage errors.
      }
    }
  }
}

export function readRevokedAtMs(): number {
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

export function readActiveShellAuthUserId(): string | null {
  if (isSwrCacheDisabled()) return null
  try {
    const raw = window.localStorage.getItem(SHELL_SESSION_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as {
        version?: unknown
        authUserId?: unknown
        savedAt?: unknown
      } | null
      if (
        parsed &&
        parsed.version === 1 &&
        typeof parsed.authUserId === 'string' &&
        parsed.authUserId.trim() &&
        typeof parsed.savedAt === 'number' &&
        Number.isFinite(parsed.savedAt)
      ) {
        const now = Date.now()
        if (now - parsed.savedAt <= SHELL_SESSION_TTL_MS && parsed.savedAt >= readRevokedAtMs()) {
          return parsed.authUserId
        }
      }
    }
  } catch {
    // Fall through to persistent last-user lookup.
  }
  return readLastCacheUser()
}

function bindGlobalInvalidationListeners(): void {
  if (globalListenersBound || typeof window === 'undefined') return
  globalListenersBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY) {
      clearAllSwrCaches()
      return
    }
    if (event.key === SHELL_SESSION_STORAGE_KEY && !event.newValue) {
      clearAllSwrCaches()
    }
  })
}

function evictOldestSwrEntries(keepPrefix: string): void {
  try {
    const candidates: Array<{ key: string; savedAt: number }> = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (!k || !k.startsWith(SWR_STORAGE_PREFIX) || k === LAST_CACHE_USER_STORAGE_KEY || k.startsWith(keepPrefix)) {
        continue
      }
      let savedAt = 0
      try {
        const raw = window.localStorage.getItem(k)
        if (raw) {
          const parsed = JSON.parse(raw) as { savedAt?: unknown } | null
          if (parsed && typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)) {
            savedAt = parsed.savedAt
          }
        }
      } catch {
        savedAt = 0
      }
      candidates.push({ key: k, savedAt })
    }
    candidates.sort((a, b) => a.savedAt - b.savedAt)
    for (const item of candidates) {
      window.localStorage.removeItem(item.key)
    }
  } catch {
    // Ignore storage errors.
  }
}

function removeKeysWithPrefix(storage: Storage | undefined, prefix: string): void {
  if (!storage) return
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i)
      if (k && k.startsWith(prefix)) {
        keysToRemove.push(k)
      }
    }
    for (const k of keysToRemove) {
      storage.removeItem(k)
    }
  } catch {
    // Ignore storage errors.
  }
}

export interface SessionSwrCache<T> {
  read: (expectedAuthUserId?: string | null) => T | null
  readWithMeta: (expectedAuthUserId?: string | null) => CachedSwrRecord<T> | null
  readEtag: (expectedAuthUserId?: string | null) => string | null
  write: (data: T, authUserId?: string | null, etag?: string | null) => void
  touch: (expectedAuthUserId?: string | null, etag?: string | null) => void
  clear: () => void
  isFresh: (withinMs: number, expectedAuthUserId?: string | null) => boolean
}

export function createSessionSwrCache<T>(options: {
  key: string
  ttlMs?: number
  maxBytes?: number
}): SessionSwrCache<T> {
  const { key, ttlMs = DEFAULT_PERSISTENT_TTL_MS, maxBytes = DEFAULT_MAX_BYTES } = options
  const keyPrefix = `${SWR_STORAGE_PREFIX}${key}:`
  let memory: MemorySwrEntry<T> | null = null

  const storageKey = (authUserId: string) => `${keyPrefix}${authUserId}`

  const removeStorageForKey = () => {
    if (typeof window === 'undefined') return
    removeKeysWithPrefix(window.localStorage, keyPrefix)
    removeKeysWithPrefix(window.sessionStorage, keyPrefix)
  }

  const clear = () => {
    memory = null
    removeStorageForKey()
  }

  clearCallbacks.add(clear)
  bindGlobalInvalidationListeners()

  const readEntry = (expectedAuthUserId?: string | null): MemorySwrEntry<T> | null => {
    if (isSwrCacheDisabled()) {
      clear()
      return null
    }
    const now = Date.now()
    const revokedAt = readRevokedAtMs()
    const authUserId = expectedAuthUserId !== undefined ? expectedAuthUserId : readActiveShellAuthUserId()

    if (memory) {
      const expired = now - memory.savedAt > ttlMs || memory.savedAt < revokedAt
      const userMatches = authUserId ? memory.authUserId === authUserId : true
      if (!expired && userMatches) {
        return memory
      }
      if (expired) {
        memory = null
      }
    }

    if (!authUserId) return null

    try {
      const targetKey = storageKey(authUserId)
      const raw = window.localStorage.getItem(targetKey)
      if (!raw) return null
      const parsed = JSON.parse(raw) as Partial<StoredSwrEntry<T>> | null
      if (
        !parsed ||
        (parsed.version !== 2 && (parsed.version as unknown) !== 1) ||
        parsed.authUserId !== authUserId ||
        typeof parsed.savedAt !== 'number' ||
        !Number.isFinite(parsed.savedAt)
      ) {
        window.localStorage.removeItem(targetKey)
        return null
      }
      if (now - parsed.savedAt > ttlMs || parsed.savedAt < revokedAt) {
        window.localStorage.removeItem(targetKey)
        return null
      }
      if (parsed.data === undefined) return null
      memory = {
        authUserId,
        savedAt: parsed.savedAt,
        etag: typeof parsed.etag === 'string' && parsed.etag.trim() ? parsed.etag : null,
        data: parsed.data,
      }
      return memory
    } catch {
      return null
    }
  }

  const read = (expectedAuthUserId?: string | null): T | null => {
    return readEntry(expectedAuthUserId)?.data ?? null
  }

  const readWithMeta = (expectedAuthUserId?: string | null): CachedSwrRecord<T> | null => {
    const entry = readEntry(expectedAuthUserId)
    if (!entry) return null
    return {
      data: entry.data,
      etag: entry.etag,
      savedAt: entry.savedAt,
      authUserId: entry.authUserId,
    }
  }

  const readEtag = (expectedAuthUserId?: string | null): string | null => {
    return readEntry(expectedAuthUserId)?.etag ?? null
  }

  const isFresh = (withinMs: number, expectedAuthUserId?: string | null): boolean => {
    const entry = readEntry(expectedAuthUserId)
    if (!entry) return false
    return Date.now() - entry.savedAt <= withinMs
  }

  const persistEntry = (entry: MemorySwrEntry<T>): void => {
    if (!entry.authUserId) return
    try {
      writeLastCacheUser(entry.authUserId, entry.savedAt)
      const payload: StoredSwrEntry<T> = {
        version: 2,
        authUserId: entry.authUserId,
        savedAt: entry.savedAt,
        ...(entry.etag ? { etag: entry.etag } : {}),
        data: entry.data,
      }
      const serialized = JSON.stringify(payload)
      if (serialized.length > maxBytes) {
        return
      }
      const targetKey = storageKey(entry.authUserId)
      try {
        window.localStorage.setItem(targetKey, serialized)
      } catch {
        evictOldestSwrEntries(keyPrefix)
        window.localStorage.setItem(targetKey, serialized)
      }
    } catch {
      // Gracefully degrade to memory-only on QuotaExceededError or private mode.
    }
  }

  const write = (data: T, authUserId?: string | null, etag?: string | null): void => {
    if (isSwrCacheDisabled()) return
    const resolvedAuthUserId = authUserId !== undefined ? authUserId : readActiveShellAuthUserId()
    const now = Date.now()
    const normalizedEtag =
      etag !== undefined
        ? (typeof etag === 'string' && etag.trim() ? etag.trim() : null)
        : (memory && memory.data === data && memory.authUserId === (resolvedAuthUserId ?? null) ? memory.etag : null)
    memory = {
      authUserId: resolvedAuthUserId ?? null,
      savedAt: now,
      etag: normalizedEtag,
      data,
    }
    persistEntry(memory)
  }

  const touch = (expectedAuthUserId?: string | null, etag?: string | null): void => {
    if (isSwrCacheDisabled()) return
    const existing = readEntry(expectedAuthUserId)
    if (!existing) return
    const now = Date.now()
    const nextEtag = typeof etag === 'string' && etag.trim() ? etag.trim() : existing.etag
    memory = {
      ...existing,
      savedAt: now,
      etag: nextEtag,
    }
    persistEntry(memory)
  }

  return { read, readWithMeta, readEtag, write, touch, clear, isFresh }
}
