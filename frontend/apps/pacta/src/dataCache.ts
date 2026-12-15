import { createSessionSwrCache, type SessionSwrCache } from '@trada/ui/sessionDataCache'
import type {
  PactaBootstrapResponse,
  PactaBusinessExpenseView,
  PactaContractAmountItemView,
  PactaContractSummary,
  PactaDealsPayload,
  PactaDispatchBatch,
  PactaInvoiceSubmission,
  PactaOtherCostItemView,
  PactaPendingAttributionItem,
  PactaUserProfile,
  PactaVarianceCandidateView,
  PactaVehicleFreightItem,
  PersonalSignatureSummary,
} from './types'

export const pactaBootstrapCache: SessionSwrCache<PactaBootstrapResponse> = createSessionSwrCache({
  key: 'pacta.bootstrap.v2',
  maxBytes: 3_000_000,
})

const contractsCacheByKey = new Map<string, SessionSwrCache<{ contracts: PactaContractSummary[] }>>()
const dispatchesCacheByKey = new Map<string, SessionSwrCache<{ batches: PactaDispatchBatch[] }>>()

export const pactaDealsCache: SessionSwrCache<PactaDealsPayload> = createSessionSwrCache({
  key: 'pacta.deals.v2',
})

export const pactaPendingCache: SessionSwrCache<{ items: PactaPendingAttributionItem[] }> = createSessionSwrCache({
  key: 'pacta.pending.v2',
})

export const pactaFreightCache: SessionSwrCache<{
  vehicleGroups: PactaVehicleFreightItem[]
  carriers: Array<{ id: string; name: string }>
}> = createSessionSwrCache({
  key: 'pacta.costs.freight.v2',
})

export const pactaOtherCostsCache: SessionSwrCache<{
  items: PactaOtherCostItemView[]
  deals: Array<{ id: string; code: string; name: string }>
  contracts: Array<{ id: string; contractNumber: string; title: string; dealId: string | null }>
}> = createSessionSwrCache({
  key: 'pacta.costs.other.v2',
})

export const pactaVariancesCache: SessionSwrCache<{
  candidates: PactaVarianceCandidateView[]
  amountItems: PactaContractAmountItemView[]
  contracts: Array<{ id: string; contractNumber: string; title: string; direction: string }>
  carriers?: Array<{ id: string; name: string }>
  ownEntities?: Array<{ id: string; name: string }>
}> = createSessionSwrCache({
  key: 'pacta.costs.variances.v2',
})

export const pactaBusinessExpensesCache: SessionSwrCache<{
  items: PactaBusinessExpenseView[]
}> = createSessionSwrCache({
  key: 'pacta.costs.expenses.v1',
})

export const pactaPreferencesCache: SessionSwrCache<{
  profile: PactaUserProfile
  signatures: PersonalSignatureSummary[]
}> = createSessionSwrCache({
  key: 'pacta.preferences.v2',
})

export const pactaInvoiceSubmissionsCache: SessionSwrCache<{
  submissions: PactaInvoiceSubmission[]
}> = createSessionSwrCache({
  key: 'pacta.invoice_submissions.v1',
})

export function getContractsCache(
  kind: 'all' | 'sale' | 'purchase',
  status: 'active' | 'archived' | 'deleted' = 'active',
) {
  const cacheKey = `${kind}:${status}`
  let cache = contractsCacheByKey.get(cacheKey)
  if (!cache) {
    cache = createSessionSwrCache<{ contracts: PactaContractSummary[] }>({
      key: `pacta.contracts.${cacheKey}.v2`,
    })
    contractsCacheByKey.set(cacheKey, cache)
  }
  return cache
}

export function getDispatchesCache(stage: 'all' | 'pending_pickup' | 'in_transit' | 'received') {
  let cache = dispatchesCacheByKey.get(stage)
  if (!cache) {
    cache = createSessionSwrCache<{ batches: PactaDispatchBatch[] }>({
      key: `pacta.dispatches.${stage}.v2`,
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
  pactaFreightCache.clear()
  pactaOtherCostsCache.clear()
  pactaVariancesCache.clear()
  pactaBusinessExpensesCache.clear()
  pactaInvoiceSubmissionsCache.clear()
}

export function clearAllPactaCaches(): void {
  pactaBootstrapCache.clear()
  pactaPreferencesCache.clear()
  clearPactaListCaches()
}
