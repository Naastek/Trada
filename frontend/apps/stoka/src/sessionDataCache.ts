import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { AppData, BackupRow, OperationLogRow, User } from './types'
import type { OperationLogActor } from './api/client'
import { isPassAuthDebugInLocation } from './shellSessionSnapshot'

const STOKA_USER_CACHE_KEY = 'trada.stoka.user.v1'
const STOKA_APP_DATA_CACHE_KEY = 'trada.stoka.appData.v1'
const STOKA_ROWS_CACHE_KEY = 'trada.stoka.rows.v1'
const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'

interface CachedUserEnvelope {
  version: 1
  savedAt: number
  user: User
}

interface CachedAppDataEnvelope {
  version: 1
  accountKey: string
  savedAt: number
  data: AppData
}

interface CachedRowsEnvelope<T> {
  version: 1
  authUserId: string
  savedAt: number
  etag?: string
  rows: T[]
}

export interface CachedLogsPageData {
  logs: OperationLogRow[]
  actors: OperationLogActor[]
  total: number
  totalPages: number
  savedAt: number
}

export interface CachedBackupsData {
  backups: BackupRow[]
  savedAt: number
}

let memoryUserCache: CachedUserEnvelope | null = null
const memoryAppDataCache = new Map<string, CachedAppDataEnvelope>()
const memoryRowsCache = new Map<string, CachedRowsEnvelope<unknown>>()
const memoryLogsCache = new Map<string, CachedLogsPageData>()
const memoryBackupsCache = new Map<string, CachedBackupsData>()
let storageListenersBound = false

function bindStorageInvalidationListeners(): void {
  if (storageListenersBound || typeof window === 'undefined') return
  storageListenersBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY) {
      clearStokaSessionCache()
      return
    }
    if (event.key === SHELL_SESSION_STORAGE_KEY && !event.newValue) {
      clearStokaSessionCache()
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

export function isStokaCacheDisabled(user?: User | null): boolean {
  if (typeof window === 'undefined') return true
  if (isReadOnlyPreviewActive() || isPassAuthDebugInLocation()) return true
  if (user?.permissionDebug) return true
  try {
    if (new URLSearchParams(window.location.search).get('integrationEmbed') === '1') return true
  } catch {
    return true
  }
  return false
}

function isValidTimestamp(savedAt: number): boolean {
  return Number.isFinite(savedAt) && savedAt >= readRevokedAtMs()
}

export function stokaAccountKey(user: Pick<User, 'id' | 'authUserId'>): string {
  return `${user.authUserId ?? ''}:${user.id}`
}

export function readActiveStokaAuthUserId(): string | null {
  if (isStokaCacheDisabled()) return null
  const cachedUser = readCachedStokaUser()
  if (cachedUser?.authUserId) return cachedUser.authUserId
  if (cachedUser?.id) return cachedUser.id
  try {
    const raw = window.localStorage.getItem(SHELL_SESSION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { version?: unknown; authUserId?: unknown; savedAt?: unknown } | null
    if (!parsed || parsed.version !== 1 || typeof parsed.authUserId !== 'string' || !parsed.authUserId.trim()) return null
    if (typeof parsed.savedAt === 'number' && parsed.savedAt < readRevokedAtMs()) return null
    return parsed.authUserId
  } catch {
    return null
  }
}

export function readCachedStokaUser(expectedAuthUserId?: string | null): User | null {
  if (isStokaCacheDisabled()) return null
  bindStorageInvalidationListeners()
  if (memoryUserCache && isValidTimestamp(memoryUserCache.savedAt)) {
    if (!expectedAuthUserId || !memoryUserCache.user.authUserId || memoryUserCache.user.authUserId === expectedAuthUserId) {
      return memoryUserCache.user
    }
  }
  try {
    const raw = window.localStorage.getItem(STOKA_USER_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedUserEnvelope> | null
    if (!parsed || parsed.version !== 1 || !parsed.user || typeof parsed.user.id !== 'string' || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt) || parsed.user.permissionDebug) {
      window.localStorage.removeItem(STOKA_USER_CACHE_KEY)
      return null
    }
    if (expectedAuthUserId && parsed.user.authUserId && parsed.user.authUserId !== expectedAuthUserId) {
      return null
    }
    const envelope: CachedUserEnvelope = { version: 1, savedAt: parsed.savedAt, user: parsed.user }
    memoryUserCache = envelope
    return parsed.user
  } catch {
    return null
  }
}

export function writeCachedStokaUser(user: User): void {
  if (isStokaCacheDisabled(user)) return
  bindStorageInvalidationListeners()
  const envelope: CachedUserEnvelope = { version: 1, savedAt: Date.now(), user }
  memoryUserCache = envelope
  try {
    window.localStorage.setItem(STOKA_USER_CACHE_KEY, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function readCachedStokaAppData(user: User): AppData | null {
  if (isStokaCacheDisabled(user)) return null
  bindStorageInvalidationListeners()
  const accountKey = stokaAccountKey(user)
  const mem = memoryAppDataCache.get(accountKey)
  if (mem && isValidTimestamp(mem.savedAt)) {
    return mem.data
  }
  if (mem) memoryAppDataCache.delete(accountKey)
  try {
    const raw = window.localStorage.getItem(`${STOKA_APP_DATA_CACHE_KEY}:${accountKey}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedAppDataEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.accountKey !== accountKey || !parsed.data || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt)) {
      window.localStorage.removeItem(`${STOKA_APP_DATA_CACHE_KEY}:${accountKey}`)
      return null
    }
    const envelope: CachedAppDataEnvelope = {
      version: 1,
      accountKey,
      savedAt: parsed.savedAt,
      data: parsed.data,
    }
    memoryAppDataCache.set(accountKey, envelope)
    return parsed.data
  } catch {
    return null
  }
}

export function writeCachedStokaAppData(user: User, data: AppData): void {
  if (isStokaCacheDisabled(user)) return
  bindStorageInvalidationListeners()
  const accountKey = stokaAccountKey(user)
  const envelope: CachedAppDataEnvelope = {
    version: 1,
    accountKey,
    savedAt: Date.now(),
    data,
  }
  memoryAppDataCache.set(accountKey, envelope)
  try {
    window.localStorage.setItem(`${STOKA_APP_DATA_CACHE_KEY}:${accountKey}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function readCachedStokaRows<T>(
  authUserId: string | null | undefined,
  url: string,
): { rows: T[]; etag?: string } | null {
  if (isStokaCacheDisabled() || !authUserId || !url) return null
  bindStorageInvalidationListeners()
  const storageKey = `${STOKA_ROWS_CACHE_KEY}:${authUserId}:${url}`
  const mem = memoryRowsCache.get(storageKey) as CachedRowsEnvelope<T> | undefined
  if (mem && mem.authUserId === authUserId && isValidTimestamp(mem.savedAt)) {
    return { rows: mem.rows, etag: mem.etag }
  }
  if (mem) memoryRowsCache.delete(storageKey)
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedRowsEnvelope<T>> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== authUserId || !Array.isArray(parsed.rows) || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt)) {
      window.localStorage.removeItem(storageKey)
      return null
    }
    const etag = typeof parsed.etag === 'string' && parsed.etag ? parsed.etag : undefined
    memoryRowsCache.set(storageKey, {
      version: 1,
      authUserId,
      savedAt: parsed.savedAt,
      ...(etag ? { etag } : {}),
      rows: parsed.rows,
    })
    return { rows: parsed.rows, etag }
  } catch {
    return null
  }
}

export function writeCachedStokaRows<T>(
  authUserId: string | null | undefined,
  url: string,
  rows: T[],
  etag?: string | null,
): void {
  if (isStokaCacheDisabled() || !authUserId || !url) return
  bindStorageInvalidationListeners()
  const storageKey = `${STOKA_ROWS_CACHE_KEY}:${authUserId}:${url}`
  const normalizedEtag = typeof etag === 'string' && etag ? etag : undefined
  const envelope: CachedRowsEnvelope<T> = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    ...(normalizedEtag ? { etag: normalizedEtag } : {}),
    rows,
  }
  if (memoryRowsCache.size > 40) {
    const oldest = memoryRowsCache.keys().next().value
    if (oldest !== undefined) memoryRowsCache.delete(oldest)
  }
  memoryRowsCache.set(storageKey, envelope)
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function readCachedStokaLogsPage(page: number, actorKey: string): CachedLogsPageData | null {
  if (isStokaCacheDisabled()) return null
  const entry = memoryLogsCache.get(`${page}:${actorKey}`)
  if (!entry || !isValidTimestamp(entry.savedAt)) {
    memoryLogsCache.delete(`${page}:${actorKey}`)
    return null
  }
  return entry
}

export function writeCachedStokaLogsPage(page: number, actorKey: string, value: Omit<CachedLogsPageData, 'savedAt'>): void {
  if (isStokaCacheDisabled()) return
  if (memoryLogsCache.size > 16) {
    const oldestKey = memoryLogsCache.keys().next().value
    if (oldestKey !== undefined) memoryLogsCache.delete(oldestKey)
  }
  memoryLogsCache.set(`${page}:${actorKey}`, { ...value, savedAt: Date.now() })
}

export function readCachedStokaBackups(scopeKey = 'default'): BackupRow[] | null {
  if (isStokaCacheDisabled()) return null
  const entry = memoryBackupsCache.get(scopeKey)
  if (!entry || !isValidTimestamp(entry.savedAt)) {
    memoryBackupsCache.delete(scopeKey)
    return null
  }
  return entry.backups
}

export function writeCachedStokaBackups(backups: BackupRow[], scopeKey = 'default'): void {
  if (isStokaCacheDisabled()) return
  memoryBackupsCache.set(scopeKey, { backups, savedAt: Date.now() })
}

export function clearStokaSessionCache(): void {
  memoryUserCache = null
  memoryAppDataCache.clear()
  memoryRowsCache.clear()
  memoryLogsCache.clear()
  memoryBackupsCache.clear()
  if (typeof window === 'undefined') return
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      storage.removeItem(STOKA_USER_CACHE_KEY)
      const keysToRemove: string[] = []
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (key && (key.startsWith(`${STOKA_APP_DATA_CACHE_KEY}:`) || key.startsWith(`${STOKA_ROWS_CACHE_KEY}:`))) {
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
