import { createSessionSwrCache, type SessionSwrCache } from '@trada/ui/sessionDataCache'
import type { SavedCalculation } from './api'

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

const calculatorBootstrapCache: SessionSwrCache<CalculatorBootstrapCachePayload> = createSessionSwrCache({
  key: 'calculator.bootstrap.v1',
})

export function readCachedCalculatorBootstrapEntry(expectedAuthUserId?: string | null): CalculatorBootstrapCacheEntry | null {
  if (!expectedAuthUserId) return null
  const record = calculatorBootstrapCache.readWithMeta(expectedAuthUserId)
  if (!record) return null
  return {
    payload: record.data,
    ...(record.etag ? { etag: record.etag } : {}),
  }
}

export function readCachedCalculatorBootstrap(expectedAuthUserId?: string | null): CalculatorBootstrapCachePayload | null {
  return readCachedCalculatorBootstrapEntry(expectedAuthUserId)?.payload ?? null
}

export function writeCachedCalculatorBootstrap(payload: CalculatorBootstrapCachePayload, etag?: string | null): void {
  const authUserId = payload.actor.authUserId
  if (!authUserId) return
  calculatorBootstrapCache.write(payload, authUserId, etag)
}

export function clearCalculatorSessionCache(): void {
  calculatorBootstrapCache.clear()
}
