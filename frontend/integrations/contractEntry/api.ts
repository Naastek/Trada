import { createBrowserTransport } from '@trada/shared/browserTransport'
import { createSessionSwrCache, type SessionSwrCache } from '@trada/ui/sessionDataCache'

export type ContractKind = 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other'
export type DocumentNature = 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
export type ContractStatus = 'active' | 'archived' | 'deleted'
export type Currency = 'CNY' | 'USD' | 'HKD' | 'EUR'
export type PricingMode = 'unit_price' | 'total_amount'
export type TaxBasis = 'tax_inclusive' | 'tax_exclusive'
export type PriceBasis = 'delivered' | 'ex_works'
export type CommercialTermsScope = 'unified' | 'per_product'
export type TradeTerm = 'EXW' | 'FCA' | 'FAS' | 'FOB' | 'CFR' | 'CIF' | 'CPT' | 'CIP' | 'DAP' | 'DPU' | 'DDP'
export type AddendumMode = 'incremental' | 'override'
export type SettlementCycle = 'prepaid' | 'per_order' | 'weekly' | 'semi_monthly' | 'monthly'
export type PaymentAnchor = 'outbound_date' | 'received_date' | 'reconciliation_date' | 'invoice_date'

export interface ContractEditorParentOption {
  id: string
  code: string
  title: string
  contractKind: ContractKind
  documentNature: DocumentNature
  status: string
  parentContractId: string | null
  depth: number
  maxDepth: number
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
}

export interface ParentTermsFieldResolution {
  source: 'parent' | 'self'
  parentValue: unknown
  selfDraftValue: unknown
  effectiveValue: unknown
}

export interface ParentTermsResolution {
  parentContractId: string
  confirmedAt: string
  confirmedByUserId: string
  headerResolutions: Record<string, ParentTermsFieldResolution>
  lineResolutions: Array<{
    productId: string
    tierIndex: number
    fields: Record<string, ParentTermsFieldResolution>
  }>
}

export interface ContractHierarchyPreview {
  contractId: string | null
  candidateParentId: string | null
  ancestors: Array<{
    id: string
    code: string
    title: string
    contractKind: ContractKind
    documentNature: DocumentNature
    status: ContractStatus
    depth: number
  }>
  resultingDepth: number
  maxDepth: number
  canAttach: boolean
  blockReason: string | null
  parentContract: ContractEditorContract | null
}

export interface ParentOverrideImpactReport {
  parentContractId: string
  parentCode: string
  parentTitle: string
  products: Array<{
    productId: string
    currentAgreedQuantity: number | null
    agreedUnit: string | null
    lockedBoxQty: number
    inTransitUnlockedBoxQty: number
    totalFulfilledBoxQty: number
    remainingUnshippedQty: number | null
  }>
  lockedBatches: Array<{
    fulfillmentLineId: string
    dispatchBatchId: string
    batchCode: string
    productId: string
    pickupDate: string | null
    allocatedBoxQty: number
    executionId: string | null
    isFinanciallyLocked: boolean
    lockReason: string | null
  }>
  inTransitUnlockedBatches: Array<{
    fulfillmentLineId: string
    dispatchBatchId: string
    batchCode: string
    productId: string
    pickupDate: string | null
    allocatedBoxQty: number
    executionId: string | null
    isFinanciallyLocked: boolean
    lockReason: string | null
  }>
}

export interface ContractEditorEntityOption {
  id: string
  code: string | null
  name: string
  shortName: string
  taxId: string | null
  usage: string[]
  roles: string[]
  supplierSubtypes?: string[]
  groupIds: string[]
}

export interface ContractEditorGroupOption {
  id: string
  code: string | null
  name: string
}

export interface ContractEditorProductOption {
  id: string
  code: string | null
  name: string
  specification: string
  packageUnit: string | null
  unitWeightKg: number | null
}

export interface ContractEditorFileRecord {
  id: string
  fileName: string
  mimeType: string
  byteSize: number
  sha256: string
  storageKey: string
  ownerAuthUserId: string
  createdAt: string
}

export interface ContractEditorProductQuota {
  id: string
  productId: string
  tierIndex?: number
  tierLabel?: string | null
  ratioPercent?: number | null
  agreedQuantity: number | null
  agreedUnit: string | null
  unitWeightKg: number | null
  agreedQtyTon: number | null
  quotaDeductionBasis: 'auto_direction' | 'outbound' | 'received'
  pricingMode: PricingMode
  unitPrice: number | null
  lineTotalAmount: number | null
  taxRate: number | null
  taxBasis: TaxBasis | null
  tradeTerm: TradeTerm | null
  priceBasis: PriceBasis | null
  paymentDays: number | null
  sortOrder: number
}

export interface ContractEditorContract {
  id: string
  code: string
  title: string
  contractKind: ContractKind
  documentNature: DocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  customerGroupId: string | null
  productIds: string[]
  productQuotas: ContractEditorProductQuota[]
  parentContractId: string | null
  addendumMode?: AddendumMode | null
  effectiveBoundaryDate?: string | null
  parentTermsResolution?: ParentTermsResolution | null
  amountDiscrepancyConfirmed?: boolean
  amountDiscrepancyNote?: string | null
  settlementCycle?: SettlementCycle | null
  reconciliationDay?: number | null
  reconciliationDaySecondary?: number | null
  paymentAnchor?: PaymentAnchor | null
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  currency: Currency | null
  totalAmount: number | null
  commercialTermsScope: CommercialTermsScope
  taxBasis: TaxBasis | null
  tradeTerm: TradeTerm | null
  priceBasis: PriceBasis | null
  paymentDays: number | null
  status: ContractStatus
  deletedAt?: string | null
  purgeAt?: string | null
  deletedByDisplayName?: string | null
  preDeleteStatus?: 'active' | 'archived' | null
  createdByAuthUserId?: string | null
  createdByDisplayName?: string | null
  partyRolesSummary: string | null
  notes: string | null
  files: ContractEditorFileRecord[]
  version: number
  createdAt: string
  updatedAt: string
}

export interface ContractEditorBootstrap {
  nextCode: string
  nextSequence: number
  currencies: Currency[]
  groups: ContractEditorGroupOption[]
  entities: ContractEditorEntityOption[]
  products: ContractEditorProductOption[]
  parentContracts?: ContractEditorParentOption[]
  recognition: {
    available: boolean
    visionReady: boolean
    provider: 'qwen'
    model: string | null
  }
  permissions: {
    canCreate: boolean
    canEdit: boolean
    canUpload: boolean
  }
}

export interface RecognizedField {
  value: string | null
  sourceText: string | null
  confidence: 'high' | 'medium' | 'low'
}

export interface ContractRecognitionResponse {
  recognition: {
    fields: {
      contractTitle: RecognizedField
      contractNumber: RecognizedField
      orderReference: RecognizedField
      ownEntityName: RecognizedField
      ownEntityTaxId: RecognizedField
      counterpartyName: RecognizedField
      counterpartyTaxId: RecognizedField
      signedDate: RecognizedField
      effectiveDate: RecognizedField
      expiryDate: RecognizedField
      currency: RecognizedField
      quantity: RecognizedField
      quantityUnit: RecognizedField
      unitPrice: RecognizedField
      totalAmount: RecognizedField
      taxBasis: RecognizedField
      taxRate: RecognizedField
      priceBasis: RecognizedField
      paymentDays: RecognizedField
      executionStartDate: RecognizedField
      executionEndDate: RecognizedField
    }
    directCosts: Array<{ label: RecognizedField; amount: RecognizedField }>
    warnings: string[]
    provider: 'qwen'
    model: string
    direction: 'purchase' | 'sale'
    documentType: 'contract' | 'addendum' | 'quotation' | 'order'
  }
  matches: {
    ownEntityId: string | null
    counterpartyEntityId: string | null
    customerGroupId: string | null
  }
}

export interface ContractEditorDraft {
  id: string
  ownerAuthUserId: string
  originApp: string
  title: string
  contractKind: ContractKind
  payload: Record<string, unknown>
  status: 'editing' | 'completed' | 'archived'
  completedContractId: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface ContractEditorSavePayload {
  title: string
  contractKind: ContractKind
  documentNature: DocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  customerGroupId: string | null
  parentContractId?: string | null
  addendumMode?: AddendumMode | null
  effectiveBoundaryDate?: string | null
  parentTermsResolution?: ParentTermsResolution | null
  amountDiscrepancyConfirmed?: boolean
  amountDiscrepancyNote?: string | null
  settlementCycle?: SettlementCycle | null
  reconciliationDay?: number | null
  reconciliationDaySecondary?: number | null
  paymentAnchor?: PaymentAnchor | null
  recalculateInTransitExecutionIds?: string[]
  totalAmount?: number | null
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  currency: Currency | null
  commercialTermsScope: CommercialTermsScope
  taxBasis: TaxBasis | null
  tradeTerm: TradeTerm | null
  priceBasis: PriceBasis | null
  paymentDays: number | null
  status?: ContractStatus
  notes: string | null
  fileIds: string[]
  draftId?: string | null
  expectedVersion?: number
  lines: Array<{
    id?: string
    productId: string
    tierIndex?: number
    tierLabel?: string | null
    ratioPercent?: number | null
    agreedQuantity: number | null
    agreedUnit: string | null
    unitWeightKg: number | null
    pricingMode: PricingMode
    unitPrice: number | null
    lineTotalAmount: number | null
    taxRate: number | null
    taxBasis: TaxBasis | null
    tradeTerm: TradeTerm | null
    priceBasis: PriceBasis | null
    paymentDays: number | null
  }>
}

export class ContractEditorApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ContractEditorApiError'
    this.status = status
  }
}

export function createContractEditorApi(apiBasePath: string, sessionExpiredEventName?: string) {
  const normalizedRoot = apiBasePath.replace(/\/+$/, '')
  const transport = createBrowserTransport({
    apiBasePath: normalizedRoot,
    pathMode: 'relative',
    defaultErrorMessage: '请求未完成，请稍后重试',
    onSessionExpired: () => {
      if (sessionExpiredEventName) window.dispatchEvent(new Event(sessionExpiredEventName))
    },
    onErrorResponse: ({ response, message }) => new ContractEditorApiError(message || '请求未完成，请稍后重试', response.status),
  })

  return {
    bootstrap: (signal?: AbortSignal) =>
      transport.requestJson<ContractEditorBootstrap>('/contract-editor/bootstrap', { signal }),

    getContract: (id: string, signal?: AbortSignal) =>
      transport.requestJson<{ contract: ContractEditorContract }>(`/contract-editor/contracts/${encodeURIComponent(id)}`, { signal }),

    getHierarchyPreview: (
      id: string,
      params: { candidateParentId?: string | null; contractKind?: ContractKind } = {},
      signal?: AbortSignal,
    ) => {
      const qs = new URLSearchParams()
      if (params.candidateParentId) qs.set('candidateParentId', params.candidateParentId)
      if (params.contractKind) qs.set('contractKind', params.contractKind)
      const suffix = qs.toString() ? `?${qs.toString()}` : ''
      return transport.requestJson<{ preview: ContractHierarchyPreview }>(
        `/contract-editor/contracts/${encodeURIComponent(id)}/hierarchy-preview${suffix}`,
        { signal },
      )
    },

    getOverrideImpact: (parentId: string, signal?: AbortSignal) =>
      transport.requestJson<{ impact: ParentOverrideImpactReport }>(
        `/contract-editor/contracts/${encodeURIComponent(parentId)}/override-impact`,
        { signal },
      ),

    archiveContract: (id: string, payload: { expectedVersion?: number; archiveIdleChildren?: boolean }) =>
      transport.requestJson<{
        contract: ContractEditorContract
        archivedChildIds: string[]
        skippedActiveChildIds: Array<{ id: string; code: string; title: string; reason: string }>
      }>(`/contract-editor/contracts/${encodeURIComponent(id)}/archive`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),

    createContract: (payload: ContractEditorSavePayload) =>
      transport.requestJson<{ contract: ContractEditorContract; parentChangeNotice?: string }>('/contract-editor/contracts', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),

    updateContract: (id: string, payload: ContractEditorSavePayload) =>
      transport.requestJson<{ contract: ContractEditorContract; parentChangeNotice?: string }>(
        `/contract-editor/contracts/${encodeURIComponent(id)}`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        },
      ),

    uploadAttachment: (file: File) =>
      transport.requestJson<{
        file: ContractEditorFileRecord
        duplicateContract: { id: string; code: string; title: string; status?: ContractStatus } | null
        duplicateProtected?: boolean
      }>('/contract-editor/attachments', {
        method: 'POST',
        body: file,
        headers: {
          'x-file-name': encodeURIComponent(file.name),
          'content-type': file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
        },
      }),

    attachmentUrl: (fileId: string, inline = false) =>
      `${normalizedRoot}/contract-editor/attachments/${encodeURIComponent(fileId)}${inline ? '?inline=1' : ''}`,

    downloadAttachment: (fileId: string, inline = false) =>
      transport.requestBlob(
        `/contract-editor/attachments/${encodeURIComponent(fileId)}${inline ? '?inline=1' : ''}`,
        undefined,
        '获取附件失败，请稍后重试',
      ),

    recognizeAttachment: (
      input: { fileId: string; direction: 'purchase' | 'sale'; documentType?: 'contract' | 'addendum' | 'quotation' | 'order' },
      signal?: AbortSignal,
    ) =>
      transport.requestJson<ContractRecognitionResponse>('/contract-editor/recognize', {
        method: 'POST',
        body: JSON.stringify(input),
        signal,
      }),

    listDrafts: (signal?: AbortSignal) =>
      transport.requestJson<{ drafts: ContractEditorDraft[] }>('/contract-editor/drafts', { signal }),

    saveDraft: (input: { id?: string | null; title: string; contractKind: ContractKind; payload: Record<string, unknown> }) =>
      transport.requestJson<{ draft: ContractEditorDraft }>('/contract-editor/drafts', {
        method: 'POST',
        body: JSON.stringify(input),
      }),

    archiveDraft: (id: string) =>
      transport.requestJson<void>(`/contract-editor/drafts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
  }
}

const bootstrapCachesByRoot = new Map<string, SessionSwrCache<ContractEditorBootstrap>>()
const draftsCachesByRoot = new Map<string, SessionSwrCache<ContractEditorDraft[]>>()
const contractCachesByKey = new Map<string, SessionSwrCache<ContractEditorContract>>()

function normalizeApiRoot(apiBasePath: string): string {
  return apiBasePath.replace(/\/+$/, '') || 'default'
}

function getBootstrapCache(apiBasePath: string): SessionSwrCache<ContractEditorBootstrap> {
  const root = normalizeApiRoot(apiBasePath)
  let cache = bootstrapCachesByRoot.get(root)
  if (!cache) {
    cache = createSessionSwrCache<ContractEditorBootstrap>({
      key: `contract-entry.bootstrap.${root}.v1`,
    })
    bootstrapCachesByRoot.set(root, cache)
  }
  return cache
}

function getDraftsCache(apiBasePath: string): SessionSwrCache<ContractEditorDraft[]> {
  const root = normalizeApiRoot(apiBasePath)
  let cache = draftsCachesByRoot.get(root)
  if (!cache) {
    cache = createSessionSwrCache<ContractEditorDraft[]>({
      key: `contract-entry.drafts.${root}.v1`,
    })
    draftsCachesByRoot.set(root, cache)
  }
  return cache
}

function getContractCache(apiBasePath: string, contractId: string): SessionSwrCache<ContractEditorContract> {
  const root = normalizeApiRoot(apiBasePath)
  const key = `${root}:${contractId}`
  let cache = contractCachesByKey.get(key)
  if (!cache) {
    if (contractCachesByKey.size > 40) {
      const oldest = contractCachesByKey.keys().next().value
      if (oldest !== undefined) contractCachesByKey.delete(oldest)
    }
    cache = createSessionSwrCache<ContractEditorContract>({
      key: `contract-entry.contract.${key}.v1`,
    })
    contractCachesByKey.set(key, cache)
  }
  return cache
}

export function readCachedContractEditorBootstrap(apiBasePath: string): ContractEditorBootstrap | null {
  return getBootstrapCache(apiBasePath).read()
}

export function writeCachedContractEditorBootstrap(apiBasePath: string, data: ContractEditorBootstrap): void {
  getBootstrapCache(apiBasePath).write(data)
}

export function readCachedContractEditorDrafts(apiBasePath: string): ContractEditorDraft[] | null {
  return getDraftsCache(apiBasePath).read()
}

export function writeCachedContractEditorDrafts(apiBasePath: string, drafts: ContractEditorDraft[]): void {
  getDraftsCache(apiBasePath).write(drafts)
}

export function readCachedContractEditorContract(apiBasePath: string, contractId: string): ContractEditorContract | null {
  if (!contractId) return null
  return getContractCache(apiBasePath, contractId).read()
}

export function writeCachedContractEditorContract(apiBasePath: string, contractId: string, contract: ContractEditorContract): void {
  if (!contractId) return
  getContractCache(apiBasePath, contractId).write(contract)
}

export async function prefetchContractEditorBootstrap(apiBasePath: string, sessionExpiredEventName?: string): Promise<void> {
  const cache = getBootstrapCache(apiBasePath)
  if (cache.isFresh(60_000)) return
  try {
    const api = createContractEditorApi(apiBasePath, sessionExpiredEventName)
    const data = await api.bootstrap()
    cache.write(data)
  } catch {
    // Non-blocking background warm-up.
  }
}

export type ContractEditorApi = ReturnType<typeof createContractEditorApi>
