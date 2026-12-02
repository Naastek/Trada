import {
  createSessionSwrCache,
  isSwrCacheDisabled,
  readActiveShellAuthUserId,
  readRevokedAtMs,
  type SessionSwrCache,
} from '@trada/ui/sessionDataCache'
import type { AppData, BackupRow, OperationLogRow, User } from './types'
import type { OperationLogActor } from './api/client'
import { isPassAuthDebugInLocation } from './shellSessionSnapshot'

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

const stokaUserCache: SessionSwrCache<User> = createSessionSwrCache({
  key: 'stoka.user.v1',
})

const stokaAppDataCache: SessionSwrCache<AppData> = createSessionSwrCache({
  key: 'stoka.appData.v1',
  maxBytes: 3_500_000,
})

const rowsCaches = new Map<string, SessionSwrCache<unknown[]>>()
const endpointCaches = new Map<string, SessionSwrCache<unknown>>()
const memoryLogsCache = new Map<string, CachedLogsPageData>()
const memoryBackupsCache = new Map<string, CachedBackupsData>()

function getStokaRowsCache<T>(url: string): SessionSwrCache<T[]> {
  let cache = rowsCaches.get(url) as SessionSwrCache<T[]> | undefined
  if (!cache) {
    if (rowsCaches.size > 40) {
      const oldest = rowsCaches.keys().next().value
      if (oldest !== undefined) rowsCaches.delete(oldest)
    }
    cache = createSessionSwrCache<T[]>({
      key: `stoka.rows.${url}.v1`,
    })
    rowsCaches.set(url, cache as SessionSwrCache<unknown[]>)
  }
  return cache
}

function getStokaEndpointCache<T>(endpointKey: string): SessionSwrCache<T> {
  let cache = endpointCaches.get(endpointKey) as SessionSwrCache<T> | undefined
  if (!cache) {
    if (endpointCaches.size > 40) {
      const oldest = endpointCaches.keys().next().value
      if (oldest !== undefined) endpointCaches.delete(oldest)
    }
    cache = createSessionSwrCache<T>({
      key: `stoka.endpoint.${endpointKey}.v1`,
      maxBytes: 3_500_000,
    })
    endpointCaches.set(endpointKey, cache as SessionSwrCache<unknown>)
  }
  return cache
}

export function isStokaCacheDisabled(user?: User | null): boolean {
  if (isSwrCacheDisabled() || isPassAuthDebugInLocation()) return true
  if (user?.permissionDebug) return true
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
  const shellUserId = readActiveShellAuthUserId()
  if (shellUserId) return shellUserId
  const cachedUser = readCachedStokaUser()
  if (cachedUser?.authUserId) return cachedUser.authUserId
  if (cachedUser?.id) return cachedUser.id
  return null
}

export function readCachedStokaUser(expectedAuthUserId?: string | null): User | null {
  if (isStokaCacheDisabled()) return null
  const targetUserId = expectedAuthUserId ?? readActiveShellAuthUserId()
  if (!targetUserId) return null
  const user = stokaUserCache.read(targetUserId)
  if (!user || user.permissionDebug) return null
  if (expectedAuthUserId && user.authUserId && user.authUserId !== expectedAuthUserId) {
    return null
  }
  return user
}

export function writeCachedStokaUser(user: User): void {
  if (isStokaCacheDisabled(user)) return
  const targetUserId = user.authUserId ?? user.id
  if (!targetUserId) return
  stokaUserCache.write(user, targetUserId)
}

export function readCachedStokaAppData(user: User): AppData | null {
  if (isStokaCacheDisabled(user)) return null
  return stokaAppDataCache.read(stokaAccountKey(user))
}

export function writeCachedStokaAppData(user: User, data: AppData): void {
  if (isStokaCacheDisabled(user)) return
  stokaAppDataCache.write(data, stokaAccountKey(user))
}

export function readCachedStokaRows<T>(
  authUserId: string | null | undefined,
  url: string,
): { rows: T[]; etag?: string } | null {
  if (isStokaCacheDisabled() || !authUserId || !url) return null
  const record = getStokaRowsCache<T>(url).readWithMeta(authUserId)
  if (!record || !Array.isArray(record.data)) return null
  return {
    rows: record.data,
    ...(record.etag ? { etag: record.etag } : {}),
  }
}

export function writeCachedStokaRows<T>(
  authUserId: string | null | undefined,
  url: string,
  rows: T[],
  etag?: string | null,
): void {
  if (isStokaCacheDisabled() || !authUserId || !url) return
  getStokaRowsCache<T>(url).write(rows, authUserId, etag)
}

export function readCachedStokaEndpoint<T>(
  authUserId: string | null | undefined,
  endpointKey: string,
): { data: T; etag?: string; savedAt: number } | null {
  if (isStokaCacheDisabled() || !authUserId || !endpointKey) return null
  const record = getStokaEndpointCache<T>(endpointKey).readWithMeta(authUserId)
  if (!record) return null
  return {
    data: record.data,
    savedAt: record.savedAt,
    ...(record.etag ? { etag: record.etag } : {}),
  }
}

export function writeCachedStokaEndpoint<T>(
  authUserId: string | null | undefined,
  endpointKey: string,
  data: T,
  etag?: string | null,
): void {
  if (isStokaCacheDisabled() || !authUserId || !endpointKey) return
  getStokaEndpointCache<T>(endpointKey).write(data, authUserId, etag)
}

export function invalidateStokaEndpointCaches(): void {
  for (const cache of endpointCaches.values()) {
    cache.clear()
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
  stokaUserCache.clear()
  stokaAppDataCache.clear()
  for (const cache of rowsCaches.values()) {
    cache.clear()
  }
  for (const cache of endpointCaches.values()) {
    cache.clear()
  }
  memoryLogsCache.clear()
  memoryBackupsCache.clear()
}
