import { createSessionSwrCache, type SessionSwrCache } from '@trada/ui/sessionDataCache'
import type { AuditEntry, PassAuthAccount, StatePayload } from './api/client'

export interface ExpensesBootstrapCachePayload {
  state: StatePayload
  account: PassAuthAccount
}

const expensesBootstrapCache: SessionSwrCache<ExpensesBootstrapCachePayload> = createSessionSwrCache({
  key: 'expenses.bootstrap.v1',
})

const endpointCaches = new Map<string, SessionSwrCache<unknown>>()

function getExpensesEndpointCache<T>(endpointKey: string): SessionSwrCache<T> {
  let cache = endpointCaches.get(endpointKey) as SessionSwrCache<T> | undefined
  if (!cache) {
    if (endpointCaches.size > 40) {
      const oldest = endpointCaches.keys().next().value
      if (oldest !== undefined) endpointCaches.delete(oldest)
    }
    cache = createSessionSwrCache<T>({
      key: `expenses.endpoint.${endpointKey}.v1`,
    })
    endpointCaches.set(endpointKey, cache as SessionSwrCache<unknown>)
  }
  return cache
}

export function readCachedExpensesBootstrap(expectedAuthUserId?: string | null): ExpensesBootstrapCachePayload | null {
  if (!expectedAuthUserId) return null
  return expensesBootstrapCache.read(expectedAuthUserId)
}

export function writeCachedExpensesBootstrap(payload: ExpensesBootstrapCachePayload): void {
  const authUserId = payload.account.id
  if (!authUserId) return
  expensesBootstrapCache.write(payload, authUserId)
}

export function readCachedExpensesEndpoint<T>(
  authUserId: string | null | undefined,
  endpointKey: string,
): { data: T; etag?: string } | null {
  if (!authUserId || !endpointKey) return null
  const record = getExpensesEndpointCache<T>(endpointKey).readWithMeta(authUserId)
  if (!record) return null
  return {
    data: record.data,
    ...(record.etag ? { etag: record.etag } : {}),
  }
}

export function writeCachedExpensesEndpoint<T>(
  authUserId: string | null | undefined,
  endpointKey: string,
  data: T,
  etag?: string | null,
): void {
  if (!authUserId || !endpointKey) return
  getExpensesEndpointCache<T>(endpointKey).write(data, authUserId, etag)
}

export function readCachedExpensesAudit(authUserId?: string | null): AuditEntry[] | null {
  return readCachedExpensesEndpoint<{ audit: AuditEntry[] }>(authUserId, '/api/audit')?.data.audit ?? null
}

export function writeCachedExpensesAudit(authUserId: string, audit: AuditEntry[], etag?: string | null): void {
  writeCachedExpensesEndpoint(authUserId, '/api/audit', { audit }, etag)
}

export function clearExpensesSessionCache(): void {
  expensesBootstrapCache.clear()
  for (const cache of endpointCaches.values()) {
    cache.clear()
  }
}
