import { createSessionSwrCache, type SessionSwrCache } from '../../../integrations/folioCatalog/sessionDataCache'
import type {
  PactaBootstrapResponse,
  PactaContractSummary,
  PactaDealsPayload,
  PactaDispatchBatch,
  PactaPendingAttributionItem,
} from './types'

const TTL_MS = 15 * 60 * 1000

export const pactaBootstrapCache: SessionSwrCache<PactaBootstrapResponse> = createSessionSwrCache({
  key: 'pacta.bootstrap.v1',
  ttlMs: TTL_MS,
})

const contractsCacheByKey = new Map<string, SessionSwrCache<{ contracts: PactaContractSummary[] }>>()
const dispatchesCacheByKey = new Map<string, SessionSwrCache<{ batches: PactaDispatchBatch[] }>>()

export const pactaDealsCache: SessionSwrCache<PactaDealsPayload> = createSessionSwrCache({
  key: 'pacta.deals.v1',
  ttlMs: TTL_MS,
})

export const pactaPendingCache: SessionSwrCache<{ items: PactaPendingAttributionItem[] }> = createSessionSwrCache({
  key: 'pacta.pending.v1',
  ttlMs: TTL_MS,
})

export function getContractsCache(kind: 'all' | 'sale' | 'purchase', status: 'active' | 'archived' = 'active') {
  const cacheKey = `${kind}:${status}`
  let cache = contractsCacheByKey.get(cacheKey)
  if (!cache) {
    cache = createSessionSwrCache<{ contracts: PactaContractSummary[] }>({
      key: `pacta.contracts.${cacheKey}.v1`,
      ttlMs: TTL_MS,
    })
    contractsCacheByKey.set(cacheKey, cache)
  }
  return cache
}

export function getDispatchesCache(stage: 'all' | 'pending_pickup' | 'in_transit' | 'received') {
  let cache = dispatchesCacheByKey.get(stage)
  if (!cache) {
    cache = createSessionSwrCache<{ batches: PactaDispatchBatch[] }>({
      key: `pacta.dispatches.${stage}.v1`,
      ttlMs: TTL_MS,
    })
    dispatchesCacheByKey.set(stage, cache)
  }
  return cache
}

export function clearPactaListCaches(): void {
  for (const cache of contractsCacheByKey.values()) cache.clear()
  for (const cache of dispatchesCacheByKey.values()) cache.clear()
  pactaDealsCache.clear()
  pactaPendingCache.clear()
}

export function clearAllPactaCaches(): void {
  pactaBootstrapCache.clear()
  clearPactaListCaches()
}
