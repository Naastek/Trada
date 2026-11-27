import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'

const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'
const SHELL_SESSION_TTL_MS = 30 * 60 * 1000
const SWR_STORAGE_PREFIX = 'trada.swr.'
const DEFAULT_TTL_MS = 15 * 60 * 1000
const DEFAULT_MAX_BYTES = 1_500_000

interface StoredSwrEntry<T> {
  version: 1
  authUserId: string
  savedAt: number
  data: T
}

interface MemorySwrEntry<T> {
  authUserId: string | null
  savedAt: number
  data: T
}

const clearCallbacks = new Set<() => void>()
let globalListenersBound = false

export function clearAllSwrCaches(): void {
  for (const clear of clearCallbacks) {
    try {
      clear()
    } catch {
      // Ignore cleanup errors.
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
  if (typeof window === 'undefined' || isReadOnlyPreviewActive()) return null
  try {
    const raw = window.localStorage.getItem(SHELL_SESSION_STORAGE_KEY)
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
    if (now - parsed.savedAt > SHELL_SESSION_TTL_MS || parsed.savedAt < readRevokedAtMs()) {
      return null
    }
    return parsed.authUserId
  } catch {
    return null
  }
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

function evictOtherSwrEntries(keepPrefix: string): void {
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i)
      if (k && k.startsWith(SWR_STORAGE_PREFIX) && !k.startsWith(keepPrefix)) {
        keysToRemove.push(k)
      }
    }
    for (const k of keysToRemove) {
      window.sessionStorage.removeItem(k)
    }
  } catch {
    // Ignore storage errors.
  }
}

export interface SessionSwrCache<T> {
  read: (expectedAuthUserId?: string | null) => T | null
  write: (data: T, authUserId?: string | null) => void
  clear: () => void
  isFresh: (withinMs: number, expectedAuthUserId?: string | null) => boolean
}

export function createSessionSwrCache<T>(options: {
  key: string
  ttlMs?: number
  maxBytes?: number
}): SessionSwrCache<T> {
  const { key, ttlMs = DEFAULT_TTL_MS, maxBytes = DEFAULT_MAX_BYTES } = options
  const keyPrefix = `${SWR_STORAGE_PREFIX}${key}:`
  let memory: MemorySwrEntry<T> | null = null

  const storageKey = (authUserId: string) => `${keyPrefix}${authUserId}`

  const removeStorageForKey = () => {
    if (typeof window === 'undefined') return
    try {
      const keysToRemove: string[] = []
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i)
        if (k && k.startsWith(keyPrefix)) {
          keysToRemove.push(k)
        }
      }
      for (const k of keysToRemove) {
        window.sessionStorage.removeItem(k)
      }
    } catch {
      // Ignore storage errors.
    }
  }

  const clear = () => {
    memory = null
    removeStorageForKey()
  }

  clearCallbacks.add(clear)
  bindGlobalInvalidationListeners()

  const readEntry = (expectedAuthUserId?: string | null): MemorySwrEntry<T> | null => {
    if (typeof window === 'undefined' || isReadOnlyPreviewActive()) {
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
      memory = null
    }

    if (!authUserId) return null

    try {
      const raw = window.sessionStorage.getItem(storageKey(authUserId))
      if (!raw) return null
      const parsed = JSON.parse(raw) as Partial<StoredSwrEntry<T>> | null
      if (
        !parsed ||
        parsed.version !== 1 ||
        parsed.authUserId !== authUserId ||
        typeof parsed.savedAt !== 'number' ||
        !Number.isFinite(parsed.savedAt)
      ) {
        window.sessionStorage.removeItem(storageKey(authUserId))
        return null
      }
      if (now - parsed.savedAt > ttlMs || parsed.savedAt < revokedAt) {
        window.sessionStorage.removeItem(storageKey(authUserId))
        return null
      }
      if (parsed.data === undefined) return null
      memory = {
        authUserId,
        savedAt: parsed.savedAt,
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

  const isFresh = (withinMs: number, expectedAuthUserId?: string | null): boolean => {
    const entry = readEntry(expectedAuthUserId)
    if (!entry) return false
    return Date.now() - entry.savedAt <= withinMs
  }

  const write = (data: T, authUserId?: string | null): void => {
    if (typeof window === 'undefined' || isReadOnlyPreviewActive()) return
    const resolvedAuthUserId = authUserId !== undefined ? authUserId : readActiveShellAuthUserId()
    const now = Date.now()
    memory = {
      authUserId: resolvedAuthUserId ?? null,
      savedAt: now,
      data,
    }
    if (!resolvedAuthUserId) return
    try {
      const payload: StoredSwrEntry<T> = {
        version: 1,
        authUserId: resolvedAuthUserId,
        savedAt: now,
        data,
      }
      const serialized = JSON.stringify(payload)
      if (serialized.length > maxBytes) {
        return
      }
      const targetKey = storageKey(resolvedAuthUserId)
      try {
        window.sessionStorage.setItem(targetKey, serialized)
      } catch {
        evictOtherSwrEntries(keyPrefix)
        window.sessionStorage.setItem(targetKey, serialized)
      }
    } catch {
      // Gracefully degrade to memory-only on QuotaExceededError or private mode.
    }
  }

  return { read, write, clear, isFresh }
}
