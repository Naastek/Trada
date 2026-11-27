import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { AppData, BackupRow, OperationLogRow, User } from './types'
import type { OperationLogActor } from './api/client'
import { isPassAuthDebugInLocation } from './shellSessionSnapshot'

const STOKA_USER_CACHE_KEY = 'trada.stoka.user.v1'
const STOKA_APP_DATA_CACHE_KEY = 'trada.stoka.appData.v1'
const SESSION_CACHE_TTL_MS = 30 * 60 * 1000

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
const memoryLogsCache = new Map<string, CachedLogsPageData>()
const memoryBackupsCache = new Map<string, CachedBackupsData>()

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

function isCacheDisabled(user?: User | null): boolean {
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

function isFresh(savedAt: number): boolean {
  if (!Number.isFinite(savedAt)) return false
  const now = Date.now()
  return now - savedAt <= SESSION_CACHE_TTL_MS && savedAt >= readRevokedAtMs()
}

export function stokaAccountKey(user: Pick<User, 'id' | 'authUserId'>): string {
  return `${user.authUserId ?? ''}:${user.id}`
}

export function readCachedStokaUser(expectedAuthUserId?: string | null): User | null {
  if (isCacheDisabled()) return null
  if (memoryUserCache && isFresh(memoryUserCache.savedAt)) {
    if (!expectedAuthUserId || !memoryUserCache.user.authUserId || memoryUserCache.user.authUserId === expectedAuthUserId) {
      return memoryUserCache.user
    }
  }
  try {
    const raw = window.sessionStorage.getItem(STOKA_USER_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedUserEnvelope> | null
    if (!parsed || parsed.version !== 1 || !parsed.user || typeof parsed.user.id !== 'string' || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isFresh(parsed.savedAt) || parsed.user.permissionDebug) {
      window.sessionStorage.removeItem(STOKA_USER_CACHE_KEY)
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
  if (isCacheDisabled(user)) return
  const envelope: CachedUserEnvelope = { version: 1, savedAt: Date.now(), user }
  memoryUserCache = envelope
  try {
    window.sessionStorage.setItem(STOKA_USER_CACHE_KEY, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when sessionStorage quota is exceeded.
  }
}

export function readCachedStokaAppData(user: User): AppData | null {
  if (isCacheDisabled(user)) return null
  const accountKey = stokaAccountKey(user)
  const mem = memoryAppDataCache.get(accountKey)
  if (mem && isFresh(mem.savedAt)) {
    return mem.data
  }
  if (mem) memoryAppDataCache.delete(accountKey)
  try {
    const raw = window.sessionStorage.getItem(`${STOKA_APP_DATA_CACHE_KEY}:${accountKey}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedAppDataEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.accountKey !== accountKey || !parsed.data || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isFresh(parsed.savedAt)) {
      window.sessionStorage.removeItem(`${STOKA_APP_DATA_CACHE_KEY}:${accountKey}`)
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
  if (isCacheDisabled(user)) return
  const accountKey = stokaAccountKey(user)
  const envelope: CachedAppDataEnvelope = {
    version: 1,
    accountKey,
    savedAt: Date.now(),
    data,
  }
  memoryAppDataCache.set(accountKey, envelope)
  try {
    window.sessionStorage.setItem(`${STOKA_APP_DATA_CACHE_KEY}:${accountKey}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when sessionStorage quota is exceeded.
  }
}

export function readCachedStokaLogsPage(page: number, actorKey: string): CachedLogsPageData | null {
  if (isCacheDisabled()) return null
  const entry = memoryLogsCache.get(`${page}:${actorKey}`)
  if (!entry || !isFresh(entry.savedAt)) {
    memoryLogsCache.delete(`${page}:${actorKey}`)
    return null
  }
  return entry
}

export function writeCachedStokaLogsPage(page: number, actorKey: string, value: Omit<CachedLogsPageData, 'savedAt'>): void {
  if (isCacheDisabled()) return
  if (memoryLogsCache.size > 16) {
    const oldestKey = memoryLogsCache.keys().next().value
    if (oldestKey !== undefined) memoryLogsCache.delete(oldestKey)
  }
  memoryLogsCache.set(`${page}:${actorKey}`, { ...value, savedAt: Date.now() })
}

export function readCachedStokaBackups(scopeKey = 'default'): BackupRow[] | null {
  if (isCacheDisabled()) return null
  const entry = memoryBackupsCache.get(scopeKey)
  if (!entry || !isFresh(entry.savedAt)) {
    memoryBackupsCache.delete(scopeKey)
    return null
  }
  return entry.backups
}

export function writeCachedStokaBackups(backups: BackupRow[], scopeKey = 'default'): void {
  if (isCacheDisabled()) return
  memoryBackupsCache.set(scopeKey, { backups, savedAt: Date.now() })
}

export function clearStokaSessionCache(): void {
  memoryUserCache = null
  memoryAppDataCache.clear()
  memoryLogsCache.clear()
  memoryBackupsCache.clear()
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(STOKA_USER_CACHE_KEY)
    const keysToRemove: string[] = []
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index)
      if (key && key.startsWith(`${STOKA_APP_DATA_CACHE_KEY}:`)) {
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
