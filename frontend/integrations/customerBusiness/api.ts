import { createBrowserTransport } from '@trada/shared/browserTransport'
import type {
  CustomerBusinessApiClient,
  CustomerBusinessCostsPayload,
  CustomerBusinessLineageOptionsPayload,
  CustomerBusinessLineagePayload,
  CustomerBusinessOrdersPayload,
  CustomerBusinessStatusFilter,
  CustomerBusinessWorkspacePayload,
  CustomerDirectoryPayload,
  LineageAnchorKind,
} from './types'

export interface CreateCustomerBusinessApiOptions {
  apiBasePath?: string
  sessionExpiredEventName?: string
}

function buildQuery(params: Record<string, string | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && val !== null && val.trim() !== '') {
      sp.set(key, val.trim())
    }
  }
  const qs = sp.toString()
  return qs ? `?${qs}` : ''
}

export function createCustomerBusinessApi(
  options: CreateCustomerBusinessApiOptions = {},
): CustomerBusinessApiClient {
  const apiBasePath = (options.apiBasePath ?? '/api').replace(/\/+$/, '')
  const sessionExpiredEventName = options.sessionExpiredEventName
  const transport = createBrowserTransport({
    apiBasePath,
    pathMode: 'relative',
    defaultErrorMessage: '请求失败，请稍后重试',
    ...(sessionExpiredEventName
      ? {
          onSessionExpired: () => {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new Event(sessionExpiredEventName))
            }
          },
        }
      : {}),
  })

  return {
    fetchCustomers(params?: { q?: string; status?: CustomerBusinessStatusFilter }) {
      const qs = buildQuery({ q: params?.q, status: params?.status })
      return transport.requestJson<CustomerDirectoryPayload>(`/customer-business/customers${qs}`)
    },

    fetchWorkspace(params: {
      customerKey: string
      status?: CustomerBusinessStatusFilter
      q?: string
      productId?: string
    }) {
      const qs = buildQuery({
        customerKey: params.customerKey,
        status: params.status,
        q: params.q,
        productId: params.productId,
      })
      return transport.requestJson<CustomerBusinessWorkspacePayload>(`/customer-business/workspace${qs}`)
    },

    fetchOrders(params: { scopeKind: 'deal' | 'contract'; scopeId: string; customerKey?: string }) {
      const qs = buildQuery({
        scopeKind: params.scopeKind,
        scopeId: params.scopeId,
        customerKey: params.customerKey,
      })
      return transport.requestJson<CustomerBusinessOrdersPayload>(`/customer-business/orders${qs}`)
    },

    fetchCosts(params: { scopeKind: 'deal' | 'contract'; scopeId: string; customerKey?: string }) {
      const qs = buildQuery({
        scopeKind: params.scopeKind,
        scopeId: params.scopeId,
        customerKey: params.customerKey,
      })
      return transport.requestJson<CustomerBusinessCostsPayload>(`/customer-business/costs${qs}`)
    },

    fetchLineage(params: {
      anchorKind: LineageAnchorKind
      anchorId: string
      customerKey?: string
      batchLimit?: number
      status?: CustomerBusinessStatusFilter
    }) {
      const qs = buildQuery({
        anchorKind: params.anchorKind,
        anchorId: params.anchorId,
        customerKey: params.customerKey,
        batchLimit: params.batchLimit !== undefined ? String(params.batchLimit) : undefined,
        status: params.status,
      })
      return transport.requestJson<CustomerBusinessLineagePayload>(`/customer-business/lineage${qs}`)
    },

    fetchLineageOptions(params?: {
      customerKey?: string
      dealId?: string
      contractId?: string
      q?: string
      status?: CustomerBusinessStatusFilter
    }) {
      const qs = buildQuery({
        customerKey: params?.customerKey,
        dealId: params?.dealId,
        contractId: params?.contractId,
        q: params?.q,
        status: params?.status,
      })
      return transport.requestJson<CustomerBusinessLineageOptionsPayload>(`/customer-business/lineage-options${qs}`)
    },
  }
}
