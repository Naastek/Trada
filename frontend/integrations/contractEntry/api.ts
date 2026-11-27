import { createBrowserTransport } from '@trada/shared/browserTransport'

export type ContractKind = 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other'
export type DocumentNature = 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
export type ContractStatus = 'active' | 'archived'
export type Currency = 'CNY' | 'USD' | 'HKD' | 'EUR'
export type PricingMode = 'unit_price' | 'total_amount'
export type TaxBasis = 'tax_inclusive' | 'tax_exclusive'
export type PriceBasis = 'delivered' | 'ex_works'
export type CommercialTermsScope = 'unified' | 'per_product'
export type TradeTerm = 'EXW' | 'FCA' | 'FAS' | 'FOB' | 'CFR' | 'CIF' | 'CPT' | 'CIP' | 'DAP' | 'DPU' | 'DDP'

export interface ContractEditorEntityOption {
  id: string
  code: string | null
  name: string
  shortName: string
  taxId: string | null
  usage: string[]
  roles: string[]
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
  originalContractNumber: string | null
  contractKind: ContractKind
  documentNature: DocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  customerGroupId: string | null
  productIds: string[]
  productQuotas: ContractEditorProductQuota[]
  parentContractId: string | null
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
  originalContractNumber: string | null
  contractKind: ContractKind
  documentNature: DocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  customerGroupId: string | null
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  currency: Currency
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
    productId: string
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

    createContract: (payload: ContractEditorSavePayload) =>
      transport.requestJson<{ contract: ContractEditorContract }>('/contract-editor/contracts', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),

    updateContract: (id: string, payload: ContractEditorSavePayload) =>
      transport.requestJson<{ contract: ContractEditorContract }>(`/contract-editor/contracts/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),

    uploadAttachment: (file: File) =>
      transport.requestJson<{
        file: ContractEditorFileRecord
        duplicateContract: { id: string; code: string; title: string } | null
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

export type ContractEditorApi = ReturnType<typeof createContractEditorApi>
