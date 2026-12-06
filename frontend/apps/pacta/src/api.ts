import { createBrowserTransport } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import type {
  DraftFormValues,
  ExportDocumentSide,
  ResolvedDocumentDraft,
  SignatureLayerState,
} from '@trada/formdesk-domain/types'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../integrations/passAuthSession'
import { requestConditionalJson } from '../../../integrations/folioCatalog/conditionalFetch'
import type { SessionSwrCache } from '../../../integrations/folioCatalog/sessionDataCache'
import {
  clearPactaListCaches,
  getContractsCache,
  getDispatchesCache,
  pactaBootstrapCache,
  pactaBusinessExpensesCache,
  pactaDealsCache,
  pactaFreightCache,
  pactaInvoiceSubmissionsCache,
  pactaOtherCostsCache,
  pactaPendingCache,
  pactaPreferencesCache,
  pactaVariancesCache,
} from './dataCache'
import type {
  CrossContractSplitPreview,
  PactaAuditLog,
  PactaBootstrapResponse,
  PactaBusinessExpenseView,
  PactaBusinessType,
  PactaCompanyStamp,
  PactaContractAmountItemView,
  PactaContractDirection,
  PactaContractSummary,
  PactaCreateBusinessExpenseInput,
  PactaDealSummary,
  PactaDealsPayload,
  PactaDispatchBatch,
  PactaInvoicePreviewPayload,
  PactaInvoicePreviewRecognizeResult,
  PactaInvoiceSubmission,
  PactaInvoiceSubmissionKind,
  PactaInvoiceSubmissionLink,
  PactaOtherCostItemView,
  PactaPendingAttributionItem,
  PactaReceiptFileSummary,
  PactaReconcileBusinessExpenseInput,
  PactaRole,
  PactaRulesConfig,
  PactaShipFromWarehouseKind,
  PactaSyncStatus,
  PactaUpdateBusinessExpenseInput,
  PactaUserProfile,
  PactaVarianceCandidateView,
  PactaVehicleFreightItem,
  PersonalSignatureSummary,
} from './types'

export const SESSION_EXPIRED_EVENT = 'pacta:session-expired'
export const TOAST_EVENT = 'pacta:toast'

export function toast(message: string, tone: 'success' | 'error' | 'info' = 'success') {
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { message, tone } }))
}

export class ApiError extends Error {
  readonly status: number
  readonly body?: unknown
  constructor(message: string, status: number, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

function expire() {
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
}

const transport = createBrowserTransport({
  apiBasePath: TRADA_API_BASE_PATHS.pacta,
  pathMode: 'relative',
  jsonContentType: 'always',
  ignoreErrorBodyOn5xx: true,
  defaultErrorMessage: '请求失败，请稍后重试',
  onSessionExpired: expire,
  onErrorResponse: ({ response, message, body }) => new ApiError(message || '请求失败', response.status, body),
})

function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  return transport.requestJson<T>(path, init)
}

function conditionalGet<T>(
  path: string,
  cache: SessionSwrCache<T>,
  options: { resolveAuthUserId?: (data: T) => string | null | undefined } = {},
): Promise<T> {
  return requestConditionalJson<T>({
    url: transport.apiUrl(path),
    cache,
    defaultErrorMessage: '请求失败，请稍后重试',
    ignoreErrorBodyOn5xx: true,
    onSessionExpired: expire,
    onErrorResponse: ({ response, message }) => new ApiError(message || '请求失败', response.status),
    resolveAuthUserId: options.resolveAuthUserId,
  })
}

const inFlightReads = new Map<string, Promise<unknown>>()

function dedupedRead<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlightReads.get(key) as Promise<T> | undefined
  if (existing) return existing
  const promise = fn().finally(() => {
    inFlightReads.delete(key)
  })
  inFlightReads.set(key, promise)
  return promise
}

export const api = {
  refreshPassAuthSession: (signal: AbortSignal) =>
    sharedRefreshPassAuthSession({
      signal,
      onExpired: expire,
      throwOnError: true,
      errorMessage: '会话检查失败',
    }),
  logout: () =>
    sharedRevokePassAuthSession({
      fallbackMessage: '退出登录失败，请稍后重试',
    }),

  bootstrap: () =>
    dedupedRead('bootstrap', () =>
      conditionalGet<PactaBootstrapResponse>('/bootstrap', pactaBootstrapCache, {
        resolveAuthUserId: (data) => data.actor?.authUserId,
      }),
    ),

  listContracts: (params: { kind?: 'all' | 'sale' | 'purchase'; status?: 'active' | 'archived' | 'deleted'; query?: string } = {}) => {
    const search = new URLSearchParams()
    if (params.kind) search.set('kind', params.kind)
    if (params.status) search.set('status', params.status)
    if (params.query?.trim()) search.set('query', params.query.trim())
    const suffix = search.toString() ? `?${search.toString()}` : ''
    if (!params.query?.trim() && params.status !== 'deleted') {
      const cache = getContractsCache(params.kind ?? 'all', params.status ?? 'active')
      return dedupedRead(`contracts:${suffix}`, () =>
        conditionalGet<{ contracts: PactaContractSummary[] }>(`/contracts${suffix}`, cache),
      )
    }
    return requestJson<{ contracts: PactaContractSummary[] }>(`/contracts${suffix}`)
  },

  checkDeleteContract: (contractId: string) =>
    requestJson<import('./types').PactaContractDeleteCheckResult>(
      `/contracts/${encodeURIComponent(contractId)}/delete-check`,
    ),

  deleteContract: async (contractId: string, expectedVersion?: number) => {
    const res = await requestJson<{
      contractId: string
      code: string
      deletedAt: string
      purgeAt: string
      alreadyDeleted: boolean
    }>(`/contracts/${encodeURIComponent(contractId)}`, {
      method: 'DELETE',
      body: JSON.stringify(expectedVersion != null ? { expectedVersion } : {}),
    })
    clearPactaListCaches()
    return res
  },

  restoreContract: async (contractId: string) => {
    const res = await requestJson<{ contractId: string; code: string; alreadyRestored: boolean }>(
      `/contracts/${encodeURIComponent(contractId)}/restore`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    clearPactaListCaches()
    return res
  },

  purgeContract: async (contractId: string) => {
    const res = await requestJson<{ purged: boolean; enqueuedFiles: number }>(
      `/contracts/${encodeURIComponent(contractId)}/purge`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    clearPactaListCaches()
    return res
  },

  purgeContractRecycleBin: async () => {
    const res = await requestJson<{
      requested: number
      purged: number
      skippedBlocked: number
      skippedChanged: number
      enqueuedFiles: number
    }>('/contracts/recycle-bin/purge', {
      method: 'POST',
      body: JSON.stringify({}),
    })
    clearPactaListCaches()
    return res
  },

  previewSplit: (input: { primaryContractId: string; productId: string; requestedBoxQty: number; unitWeightKg?: number | null }) =>
    requestJson<{ preview: CrossContractSplitPreview }>('/contracts/split-preview', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  createOrder: async (input: Record<string, unknown>) => {
    const res = await requestJson<{ dispatchBatchId: string; batchCode: string; lineIds: string[]; allocationIds: string[]; batch: PactaDispatchBatch }>('/orders', {
      method: 'POST',
      body: JSON.stringify(input),
    })
    clearPactaListCaches()
    return res
  },

  createOrdersBatch: async (orders: Array<Record<string, unknown>>) => {
    const res = await requestJson<{
      createdCount: number
      pendingAttributionCount: number
      items: Array<{
        dispatchBatchId: string
        batchCode: string
        lineIds: string[]
        allocationIds: string[]
        attributionStatus: string
      }>
    }>('/orders/batch', {
      method: 'POST',
      body: JSON.stringify({ orders }),
    })
    clearPactaListCaches()
    return res
  },

  updateOrder: async (batchId: string, input: Record<string, unknown>) => {
    const res = await requestJson<{ dispatchBatchId: string; batchCode: string; lineIds: string[]; allocationIds: string[]; batch: PactaDispatchBatch }>(
      `/orders/${encodeURIComponent(batchId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      },
    )
    clearPactaListCaches()
    return res
  },

  listBatches: (params: { lifecycle?: 'active' | 'deleted'; stage?: string; query?: string } = {}) => {
    const search = new URLSearchParams()
    if (params.lifecycle) search.set('lifecycle', params.lifecycle)
    if (params.stage) search.set('stage', params.stage)
    if (params.query?.trim()) search.set('query', params.query.trim())
    const suffix = search.toString() ? `?${search.toString()}` : ''
    return requestJson<{ batches: PactaDispatchBatch[] }>(`/batches${suffix}`)
  },

  cancelBatch: async (batchId: string, reason?: string) => {
    const res = await requestJson<{ batch: PactaDispatchBatch }>(`/batches/${encodeURIComponent(batchId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
    clearPactaListCaches()
    return res
  },

  deleteBatch: async (batchId: string) => {
    const res = await requestJson<{
      batchId: string
      batchCode: string
      deletedAt: string
      purgeAt: string
      alreadyDeleted: boolean
    }>(`/batches/${encodeURIComponent(batchId)}`, {
      method: 'DELETE',
      body: JSON.stringify({}),
    })
    clearPactaListCaches()
    return res
  },

  restoreBatch: async (
    batchId: string,
    mode: 'default' | 'restore_with_contracts' | 'restore_as_pending_attribution' = 'default',
  ) => {
    const res = await requestJson<{
      outcome: string
      batchId: string
      batchCode: string
      restoredContractIds?: string[]
      detachedToPendingAttribution?: boolean
    }>(`/batches/${encodeURIComponent(batchId)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    })
    clearPactaListCaches()
    return res
  },

  purgeBatch: async (batchId: string) => {
    const res = await requestJson<{ purged: boolean; enqueuedFiles: number }>(
      `/batches/${encodeURIComponent(batchId)}/purge`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    clearPactaListCaches()
    return res
  },

  purgeBatchRecycleBin: async () => {
    const res = await requestJson<{
      requested: number
      purged: number
      skippedChanged: number
      enqueuedFiles: number
    }>('/batches/recycle-bin/purge', {
      method: 'POST',
      body: JSON.stringify({}),
    })
    clearPactaListCaches()
    return res
  },

  listDispatches: (params: { stage?: 'all' | 'pending_pickup' | 'in_transit' | 'received'; query?: string } = {}) => {
    const search = new URLSearchParams()
    if (params.stage) search.set('stage', params.stage)
    if (params.query?.trim()) search.set('query', params.query.trim())
    const suffix = search.toString() ? `?${search.toString()}` : ''
    if (!params.query?.trim()) {
      const cache = getDispatchesCache(params.stage ?? 'all')
      return dedupedRead(`dispatches:${suffix}`, () =>
        conditionalGet<{ batches: PactaDispatchBatch[] }>(`/dispatches${suffix}`, cache),
      )
    }
    return requestJson<{ batches: PactaDispatchBatch[] }>(`/dispatches${suffix}`)
  },

  getDispatch: (batchId: string) =>
    requestJson<{ batch: PactaDispatchBatch }>(`/dispatches/${encodeURIComponent(batchId)}`),

  assignDispatch: (batchId: string, input: Record<string, unknown>) =>
    requestJson<{ batch: PactaDispatchBatch }>(`/dispatches/${encodeURIComponent(batchId)}/assign`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  resolveDocument: (draft: DraftFormValues, signatureLayers?: SignatureLayerState) =>
    requestJson<ResolvedDocumentDraft>('/dispatches/document/resolve', {
      method: 'POST',
      body: JSON.stringify({ draft, signatureLayers }),
    }),

  async exportDocumentPdf(
    side: ExportDocumentSide,
    payload: {
      dispatchBatchId?: string
      vehicleGroupId?: string | null
      draft: DraftFormValues
      signatureLayers?: SignatureLayerState
      deliveryIndex?: number
    },
  ): Promise<{ blob: Blob; filename: string }> {
    const response = await fetch(`/trada/pacta/api/dispatches/document/export-pdf/${side}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (response.status === 401) {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
      throw new ApiError('登录状态已失效，请重新登录', 401)
    }
    if (!response.ok) {
      let message = '导出 PDF 失败'
      try {
        const body = (await response.json()) as { error?: string }
        if (body.error) message = body.error
      } catch {
        // ignore
      }
      throw new ApiError(message, response.status)
    }
    const disposition = response.headers.get('content-disposition') ?? ''
    const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
    const fallbackMatch = /filename="([^"]+)"/i.exec(disposition)
    const filename = utf8Match
      ? decodeURIComponent(utf8Match[1]!)
      : fallbackMatch
        ? fallbackMatch[1]!
        : `${side === 'pickup' ? '提货委托书' : '送货单'}.pdf`
    const blob = await response.blob()
    return { blob, filename }
  },

  recordReceipt: async (
    lineId: string,
    input: {
      receivedBoxQty: number
      actualReceivedDate?: string | null
      varianceReason?: string | null
      varianceDisposition?: 'keep_open' | 'close_as_fulfilled'
      returnDisposition?: 'reusable' | 'damaged_loss'
      allocationReceivedOverrides?: Array<{
        allocationId: string
        receivedBoxQty: number
        varianceDisposition?: 'keep_open' | 'close_as_fulfilled'
      }>
      receiptFileIds?: string[]
    },
  ) => {
    const res = await requestJson<{
      result: { receiptStatus: string; varianceBoxQty: number; batchFulfillmentStatus: string }
      batch: PactaDispatchBatch
    }>(`/fulfillment-lines/${encodeURIComponent(lineId)}/receipt`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
    clearPactaListCaches()
    return res
  },

  uploadReceiptFile: async (
    lineId: string,
    file: File,
  ): Promise<{ receiptFile: PactaReceiptFileSummary; batch: PactaDispatchBatch }> => {
    const response = await fetch(
      transport.apiUrl(`/fulfillment-lines/${encodeURIComponent(lineId)}/receipt-files`),
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'x-file-name': encodeURIComponent(file.name),
        },
        body: file,
      },
    )
    if (response.status === 401) {
      expire()
      throw new ApiError('登录状态已失效，请重新登录', 401)
    }
    if (!response.ok) {
      let message = '上传签收单附件失败'
      if (response.status < 500) {
        try {
          const body = (await response.json()) as { error?: string; message?: string }
          if (body.error || body.message) message = body.error || body.message || message
        } catch {
          // ignore
        }
      }
      throw new ApiError(message, response.status)
    }
    clearPactaListCaches()
    return (await response.json()) as { receiptFile: PactaReceiptFileSummary; batch: PactaDispatchBatch }
  },

  deleteReceiptFile: async (lineId: string, receiptFileId: string) => {
    const res = await requestJson<{ batch: PactaDispatchBatch }>(
      `/fulfillment-lines/${encodeURIComponent(lineId)}/receipt-files/${encodeURIComponent(receiptFileId)}`,
      { method: 'DELETE' },
    )
    clearPactaListCaches()
    return res
  },

  receiptFileUrl: (lineId: string, fileId: string, options?: { inline?: boolean }) =>
    transport.apiUrl(
      `/fulfillment-lines/${encodeURIComponent(lineId)}/receipt-files/${encodeURIComponent(fileId)}${options?.inline ? '?inline=1' : ''}`,
    ),

  listPendingAttributions: () =>
    dedupedRead('pending', () =>
      conditionalGet<{ items: PactaPendingAttributionItem[] }>('/pending-attributions', pactaPendingCache),
    ),

  confirmAttribution: (
    batchId: string,
    input:
      | {
          mode: 'assign_contracts'
          lineAllocations: Array<{
            fulfillmentLineId: string
            direction: PactaContractDirection
            allocations: Array<{
              folioContractId: string
              allocatedOrderedBoxQty: number
              allocationMode?: 'single' | 'cross_contract_split'
              splitSequence?: number
            }>
          }>
          shipFromWarehouseId?: string | null
          shipFromWarehouseKind?: PactaShipFromWarehouseKind
        }
      | { mode: 'uncontracted'; businessType?: PactaBusinessType; reason?: string }
      | {
          mode: 'confirm_warehouse'
          shipFromWarehouseId: string | null
          shipFromWarehouseKind: PactaShipFromWarehouseKind
          shipFromWarehouseRaw?: string | null
        }
      | { mode: 'auto_rematch' },
  ) =>
    requestJson<{ batch: PactaDispatchBatch }>(
      `/pending-attributions/${encodeURIComponent(batchId)}/confirm`,
      { method: 'POST', body: JSON.stringify(input) },
    ),

  getPreferences: () =>
    conditionalGet<{ profile: PactaUserProfile; signatures: PersonalSignatureSummary[] }>('/preferences', pactaPreferencesCache),

  updatePreferences: (input: {
    phone?: string
    defaultCustomerGroupId?: string | null
    customerHeaderDefaults?: Record<string, { pickupServiceEntityId: string; deliveryServiceEntityId: string }>
    favoriteWarehouseIds?: string[]
  }) =>
    requestJson<{ profile: PactaUserProfile }>('/preferences', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  uploadPersonalSignature: (input: { name?: string; imageData: string }) =>
    requestJson<{ signature: { id: string; name: string; imageUrl: string } }>('/preferences/signature', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  deletePersonalSignature: (id: string) =>
    requestJson<void>(`/preferences/signature/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Admin APIs
  listUsers: () => requestJson<{ users: PactaUserProfile[] }>('/admin/users'),

  upsertUser: (
    authUserId: string,
    input: { username?: string; displayName?: string; role: PactaRole; customerGroupIds: string[] },
  ) =>
    requestJson<{ user: PactaUserProfile }>(`/admin/users/${encodeURIComponent(authUserId)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  listStamps: () => requestJson<{ stamps: PactaCompanyStamp[] }>('/admin/stamps'),

  createStamp: (input: {
    name: string
    entityId: string
    imageData: string
    documentSides?: Array<'pickup' | 'delivery'>
    isDefault?: boolean
  }) =>
    requestJson<{ stamp: PactaCompanyStamp }>('/admin/stamps', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateStamp: (
    id: string,
    input: { name?: string; documentSides?: Array<'pickup' | 'delivery'>; isDefault?: boolean; enabled?: boolean },
  ) =>
    requestJson<{ stamp: PactaCompanyStamp }>(`/admin/stamps/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteStamp: (id: string) =>
    requestJson<void>(`/admin/stamps/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getRules: () => requestJson<{ rules: PactaRulesConfig }>('/admin/rules'),

  updateRules: (rules: PactaRulesConfig) =>
    requestJson<{ rules: PactaRulesConfig }>('/admin/rules', {
      method: 'PUT',
      body: JSON.stringify(rules),
    }),

  getSyncStatus: () =>
    requestJson<{ status: PactaSyncStatus; auditLogs: PactaAuditLog[] }>('/admin/sync-status'),

  rematchAllPending: () =>
    requestJson<{ attempted: number; matched: number }>('/admin/sync-rematch', { method: 'POST' }),

  // Contract Grouping (合同归组)
  listDeals: () => dedupedRead('deals', () => conditionalGet<PactaDealsPayload>('/deals', pactaDealsCache)),

  createDeal: (input: {
    name: string
    tradeType?: string | null
    customerGroupId?: string | null
    ownerAuthUserId?: string | null
    initialContractIds?: string[]
  }) =>
    requestJson<{ deal: PactaDealSummary }>('/deals', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateDeal: (
    id: string,
    input: {
      name?: string
      tradeType?: string | null
      customerGroupId?: string | null
      ownerAuthUserId?: string | null
    },
  ) =>
    requestJson<{ deal: PactaDealSummary }>(`/deals/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  archiveDeal: (id: string) =>
    requestJson<{ deal: PactaDealSummary }>(`/deals/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  deleteDeal: (id: string) =>
    requestJson<void>(`/deals/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  assignContractDeal: (contractId: string, dealId: string | null) =>
    requestJson<{ legalContractId: string; dealId: string | null }>('/deals/assign-contract', {
      method: 'POST',
      body: JSON.stringify({ contractId, dealId }),
    }),

  // Unified Business Expenses (统一业务费用)
  listBusinessExpenses: () =>
    dedupedRead('costs:expenses', () =>
      conditionalGet<{ items: PactaBusinessExpenseView[] }>(
        '/costs/expenses',
        pactaBusinessExpensesCache,
      ),
    ),

  getBusinessExpense: (id: string) =>
    requestJson<{ item: PactaBusinessExpenseView }>(`/costs/expenses/${encodeURIComponent(id)}`),

  createBusinessExpense: async (input: PactaCreateBusinessExpenseInput) => {
    const res = await requestJson<{ item: PactaBusinessExpenseView }>('/costs/expenses', {
      method: 'POST',
      body: JSON.stringify(input),
    })
    pactaBusinessExpensesCache.clear()
    return res
  },

  updateBusinessExpense: async (id: string, input: PactaUpdateBusinessExpenseInput) => {
    const res = await requestJson<{ item: PactaBusinessExpenseView }>(
      `/costs/expenses/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(input) },
    )
    pactaBusinessExpensesCache.clear()
    return res
  },

  reconcileBusinessExpense: async (id: string, input: PactaReconcileBusinessExpenseInput) => {
    const res = await requestJson<{ item: PactaBusinessExpenseView }>(
      `/costs/expenses/${encodeURIComponent(id)}/reconcile`,
      { method: 'POST', body: JSON.stringify(input) },
    )
    pactaBusinessExpensesCache.clear()
    return res
  },

  deleteBusinessExpense: async (id: string) => {
    const res = await requestJson<{ deleted: true; id: string }>(
      `/costs/expenses/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
    pactaBusinessExpensesCache.clear()
    return res
  },

  // Costs & Variances (费用与差额)
  listVehicleFreight: () =>
    dedupedRead('costs:freight', () =>
      conditionalGet<{ vehicleGroups: PactaVehicleFreightItem[]; carriers: Array<{ id: string; name: string }> }>(
        '/costs/freight',
        pactaFreightCache,
      ),
    ),

  saveVehicleFreight: (
    vehicleGroupId: string,
    input: {
      carrierPartyId: string
      reference?: string
      grossVehicleAmount: string | number
      currency?: string
      borneBy?: 'company' | 'supplier' | 'customer'
      allocationBasis?: 'received_tonnage' | 'dispatched_tonnage'
      expectedPaymentDate?: string | null
      includeExternalSharedTonnage?: boolean
      externalSharedTonnageOverride?: string | number | null
      externalTonnageNote?: string | null
    },
  ) =>
    requestJson<{ vehicleGroup: PactaVehicleFreightItem | null }>(
      `/costs/freight/vehicle-groups/${encodeURIComponent(vehicleGroupId)}`,
      { method: 'POST', body: JSON.stringify(input) },
    ),

  listOtherCosts: () =>
    dedupedRead('costs:other', () =>
      conditionalGet<{
        items: PactaOtherCostItemView[]
        deals: Array<{ id: string; code: string; name: string }>
        contracts: Array<{ id: string; contractNumber: string; title: string; dealId: string | null }>
      }>('/costs/other', pactaOtherCostsCache),
    ),

  createOtherCost: (input: {
    dealId?: string | null
    contractId?: string | null
    costType: string
    label: string
    currency?: string
    entryType?: 'estimate' | 'actual'
    amount: string | number
    occurredOn: string
    periodStart?: string | null
    periodEnd?: string | null
    expectedPaymentDate?: string | null
    notes?: string
  }) =>
    requestJson<{ item: PactaOtherCostItemView }>('/costs/other', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  reconcileOtherCost: (
    id: string,
    input: { actualAmount: string | number; occurredOn: string; expectedPaymentDate?: string | null; notes?: string },
  ) =>
    requestJson<{ item: PactaOtherCostItemView }>(`/costs/other/${encodeURIComponent(id)}/reconcile`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  listVariances: () =>
    dedupedRead('costs:variances', () =>
      conditionalGet<{
        candidates: PactaVarianceCandidateView[]
        amountItems: PactaContractAmountItemView[]
        contracts: Array<{ id: string; contractNumber: string; title: string; direction: string }>
      }>('/costs/variances', pactaVariancesCache),
    ),

  createVariance: (input: {
    contractId: string
    executionId?: string | null
    amountType: string
    financialEffect: string
    amount: string | number
    currency?: string
    occurredOn: string
    expectedPaymentDate?: string | null
    status?: string
    reason: string
    notes?: string
  }) =>
    requestJson<{ item: PactaContractAmountItemView }>('/costs/variances', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateVarianceStatus: (id: string, input: { status: string; expectedPaymentDate?: string | null }) =>
    requestJson<{ item: PactaContractAmountItemView }>(`/costs/variances/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  listSupplyLinks: (params: { purchaseContractId?: string; salesContractId?: string; productId?: string } = {}) => {
    const qs = new URLSearchParams()
    if (params.purchaseContractId) qs.set('purchaseContractId', params.purchaseContractId)
    if (params.salesContractId) qs.set('salesContractId', params.salesContractId)
    if (params.productId) qs.set('productId', params.productId)
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    return requestJson<{ links: import('./types').PactaSupplyLink[] }>(`/supply-links${suffix}`)
  },

  createSupplyLink: (input: Record<string, unknown>) =>
    requestJson<{ link: import('./types').PactaSupplyLink }>('/supply-links', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateSupplyLink: (id: string, patch: Record<string, unknown>) =>
    requestJson<{ link: import('./types').PactaSupplyLink }>(`/supply-links/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteSupplyLink: (id: string) =>
    requestJson<void>(`/supply-links/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  previewRatioSplit: (input: {
    totalQuantity: number
    step?: number
    mode?: 'by_ratio' | 'rebalance_overflow'
    targets: Array<{ id: string; ratioPercent?: number; remainingCapacity?: number | null }>
  }) =>
    requestJson<{
      preview: {
        items: Array<{ key: string; allocatedQty: number; ratioPercent: number }>
        remainderAssignedTo: string | null
        totalAllocated: number
      }
    }>('/orders/preview-ratio-split', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  listStockpileFifoSources: (productId: string, warehouseId?: string | null) => {
    const qs = new URLSearchParams({ productId })
    if (warehouseId) qs.set('warehouseId', warehouseId)
    return requestJson<{ sources: import('./types').PactaStockpileFifoSource[] }>(`/stockpile-sources?${qs.toString()}`)
  },

  getAllocationMatrix: (params: {
    perspective: 'purchase' | 'sales'
    query?: string
    productId?: string
    warehouseId?: string
  }) => {
    const qs = new URLSearchParams({ perspective: params.perspective })
    if (params.query?.trim()) qs.set('query', params.query.trim())
    if (params.productId) qs.set('productId', params.productId)
    if (params.warehouseId) qs.set('warehouseId', params.warehouseId)
    return requestJson<import('./types').PactaAllocationMatrixResult>(`/allocation-matrix?${qs.toString()}`)
  },

  // Invoice Submissions (1B strictly zero-amount)
  listInvoiceSubmissions: () =>
    dedupedRead('invoice-submissions', () =>
      conditionalGet<{ submissions: PactaInvoiceSubmission[] }>(
        '/invoice-submissions',
        pactaInvoiceSubmissionsCache,
      ),
    ),

  previewRecognizeInvoice: (input: { base64: string; mimeType: string; fileName: string }) =>
    requestJson<PactaInvoicePreviewRecognizeResult>('/invoice-submissions/preview-recognize', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  createInvoiceSubmission: async (input: {
    submissionKind: PactaInvoiceSubmissionKind
    base64: string
    mimeType: string
    fileName: string
    links: PactaInvoiceSubmissionLink[]
    submitterNote?: string
    previewRecognition?: PactaInvoicePreviewPayload | null
  }) => {
    const res = await requestJson<{ submission: PactaInvoiceSubmission }>('/invoice-submissions', {
      method: 'POST',
      body: JSON.stringify(input),
    })
    pactaInvoiceSubmissionsCache.clear()
    return res
  },

  withdrawInvoiceSubmission: async (submissionId: string) => {
    const res = await requestJson<{ submission: PactaInvoiceSubmission }>(
      `/invoice-submissions/${encodeURIComponent(submissionId)}/withdraw`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    pactaInvoiceSubmissionsCache.clear()
    return res
  },

  resubmitInvoiceSubmission: async (
    submissionId: string,
    input: {
      base64?: string
      mimeType?: string
      fileName?: string
      links?: PactaInvoiceSubmissionLink[]
      submitterNote?: string
      previewRecognition?: PactaInvoicePreviewPayload | null
    },
  ) => {
    const res = await requestJson<{ submission: PactaInvoiceSubmission }>(
      `/invoice-submissions/${encodeURIComponent(submissionId)}/resubmit`,
      { method: 'POST', body: JSON.stringify(input) },
    )
    pactaInvoiceSubmissionsCache.clear()
    return res
  },

  invoiceSubmissionFileUrl: (submissionId: string) =>
    transport.apiUrl(`/invoice-submissions/${encodeURIComponent(submissionId)}/file`),

  getFulfillmentLineage: (params: {
    rootKind: import('./types').PactaLineageRootKind
    rootId: string
    batchLimit?: number
    batchOffset?: number
  }) => {
    const qs = new URLSearchParams({
      rootKind: params.rootKind,
      rootId: params.rootId,
    })
    if (params.batchLimit != null) qs.set('batchLimit', String(params.batchLimit))
    if (params.batchOffset != null) qs.set('batchOffset', String(params.batchOffset))
    return requestJson<{ lineage: import('./types').PactaFulfillmentLineage }>(
      `/fulfillment-lineage?${qs.toString()}`,
    )
  },
}
