import { fileToBase64, request, requestBlob, RICHER_API_ROOT, type Currency } from './api'

export type ArApDirection = 'receivable' | 'payable'
export type ArApCurrency = Currency
export type ArApSourceType =
  | 'execution_sale'
  | 'execution_purchase'
  | 'freight_order'
  | 'other_cost_item'
  | 'other_cost_entry'
  | 'contract_amount_item'

export type BillableValuationStatus =
  | 'ready'
  | 'pending_receipt'
  | 'pending_pickup'
  | 'pending_contract_basis'
  | 'pending_tax_rate'
  | 'pending_currency'
  | 'pending_own_entity'
  | 'pending_party'

export type PactaReconciliationStatus = 'unreconciled' | 'reconciling' | 'reconciled'
export type PactaInvoiceMicroStatus = 'uninvoiced' | 'partially_invoiced' | 'invoiced'
export type PactaSettlementMicroStatus = 'unsettled' | 'partially_settled' | 'settled'

export type InvoiceKind =
  | 'vat_digital_special'
  | 'vat_digital_normal'
  | 'vat_paper_special'
  | 'vat_paper_normal'
  | 'overseas_commercial'
  | 'other'

export type InvoiceNature = 'normal' | 'red_credit'
export type PaymentKind = 'regular' | 'advance' | 'refund'
export type PaymentMethod = 'bank_transfer' | 'acceptance_bill' | 'offset' | 'cash' | 'other'

export const INVOICE_KIND_LABELS: Record<InvoiceKind, string> = {
  vat_digital_special: '数电增值税专用发票',
  vat_digital_normal: '数电增值税普通发票',
  vat_paper_special: '纸质增值税专用发票',
  vat_paper_normal: '纸质增值税普通发票',
  overseas_commercial: '境外商业发票',
  other: '其他票据',
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  bank_transfer: '银行转账',
  acceptance_bill: '承兑汇票',
  offset: '往来冲抵',
  cash: '现金',
  other: '其他方式',
}

export const INVOICE_RETURN_REASON_CODES = [
  'wrong_invoice_file',
  'unclear_scan',
  'wrong_counterparty',
  'wrong_order_link',
  'duplicate_invoice',
  'missing_attachment_pages',
  'other_non_financial',
] as const

export type InvoiceReturnReasonCode = (typeof INVOICE_RETURN_REASON_CODES)[number]

export const INVOICE_RETURN_REASON_LABELS: Record<InvoiceReturnReasonCode, string> = {
  wrong_invoice_file: '上传了错误的发票文件',
  unclear_scan: '发票扫描件/图片不清晰，无法辨认',
  wrong_counterparty: '票面购销主体与关联业务不符',
  wrong_order_link: '勾选的关联订单/合同不匹配',
  duplicate_invoice: '该发票已提交或已入账（重复提交）',
  missing_attachment_pages: '发票附件缺页或缺少销货清单',
  other_non_financial: '其他非金额类资料问题，请核对后重提',
}

export const VALUATION_STATUS_LABELS: Record<BillableValuationStatus, string> = {
  ready: '已核定',
  pending_receipt: '待补签收/实收数',
  pending_pickup: '待提货',
  pending_contract_basis: '待补合同/单价依据',
  pending_tax_rate: '待补税率',
  pending_currency: '待补币种',
  pending_own_entity: '待补我方主体',
  pending_party: '待补收款服务商',
}

export interface BillableSourceValuation {
  sourceType: ArApSourceType
  sourceId: string
  direction: ArApDirection
  ownEntityId: string | null
  partyId: string | null
  customerTitleId: string | null
  currency: ArApCurrency | null
  legalContractId: string | null
  folioContractId: string | null
  dealId: string | null
  ownerAuthUserId: string | null
  sourceDate: string | null
  dueDate: string | null
  dueDateBasis: string | null
  reference: string
  productName: string | null
  billableAmount: string | null
  taxExclusiveAmount: string | null
  taxAmount: string | null
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | null
  taxRate: string | null
  settledQuantity: string | null
  quantityUnit: string | null
  unitPrice: string | null
  valuationStatus: BillableValuationStatus
  valuationNote: string | null
  pactaFulfillmentLineId: string | null
  pactaVehicleGroupId: string | null
  pactaDispatchBatchId: string | null
  legacyFreightOrderId?: string | null
  legacySettlementConflict: boolean
  legacySettlementPeriodId: string | null
}

export interface SourceLedgerRow {
  valuation: BillableSourceValuation
  statementId: string | null
  statementCode: string | null
  statementStatus: string | null
  statementLineId: string | null
  confirmedLineAmount: string | null
  reconciliationStatus: PactaReconciliationStatus
  effectiveBillableAmount: string | null
  netInvoicedAmount: string
  unbilledAmount: string | null
  directSettledAmount: string
  invoiceSettledAmount: string
  refundedFromSourceAmount: string
  settledOnSourceAmount: string
  remainingClaimAmount: string | null
  invoiceStatus: PactaInvoiceMicroStatus
  settlementStatus: PactaSettlementMicroStatus
  isLocked: boolean
}

export interface ArApCurrencySummaryBucket {
  currency: ArApCurrency
  overdueReceivable: string
  dueSoon7dReceivable: string
  totalUncollectedReceivable: string
  overduePayable: string
  dueSoon7dPayable: string
  totalUnpaidPayable: string
  receivableAdvancePool: string
  payableAdvancePool: string
}

export interface ArApReminderItem {
  authorityLevel: 'invoice' | 'confirmed_statement' | 'unbilled_source'
  id: string
  code: string
  direction: ArApDirection
  ownEntityId: string
  partyId: string
  currency: ArApCurrency
  dueDate: string | null
  remainingAmount: string
  isOverdue: boolean
  isDueSoon7d: boolean
  status: string
}

export interface ArApOverviewResult {
  asOfDate: string
  pendingSubmissionCount: number
  summaryByCurrency: ArApCurrencySummaryBucket[]
  reminderItems: ArApReminderItem[]
  pendingValuationItems: SourceLedgerRow[]
}

export interface ArApStatementLine {
  id: string
  sourceType: ArApSourceType
  sourceId: string
  legalContractId: string | null
  dealId: string | null
  settledQuantity: string | null
  quantityUnit: string | null
  unitPrice: string | null
  systemEstimatedAmount: string
  adjustmentAmount: string
  adjustmentReason: string
  confirmedLineAmount: string
}

export interface ArApStatementRevision {
  id: string
  revisionNumber: number
  totalConfirmedAmount: string
  reason: string
  confirmedByAuthUserId: string
  confirmedAt: string | null
}

export interface ArApStatement {
  id: string
  code: string
  direction: ArApDirection
  ownEntityId: string
  partyId: string
  customerTitleId: string | null
  currency: ArApCurrency
  periodStart: string
  periodEnd: string
  dueDate: string | null
  dueDateBasis: string | null
  status: 'draft' | 'under_review' | 'confirmed' | 'reopened' | 'voided' | string
  currentRevision: number
  confirmedGrossAmount: string | null
  invoicedAmount: string
  settledAmount: string
  statementDocumentId: string | null
  notes: string
  createdByAuthUserId: string
  confirmedByAuthUserId: string | null
  confirmedAt: string | null
  createdAt: string
  updatedAt: string
  lines: ArApStatementLine[]
  revisions?: ArApStatementRevision[]
}

export interface PactaInvoiceSubmission {
  id: string
  code: string
  submissionKind: 'sale_invoice' | 'purchase_invoice' | 'freight_invoice' | string
  folioFileId: string
  fileName: string
  mimeType: string
  byteSize: number
  fileSha256: string
  customerGroupId: string | null
  counterpartyEntityId: string | null
  status: 'pending_verification' | 'posted' | 'returned' | 'withdrawn' | string
  submitterNote: string
  returnReasonCode: InvoiceReturnReasonCode | null
  previewRecognition: Record<string, unknown> | null
  submittedByAuthUserId: string
  submittedByDisplayName: string | null
  reviewedByAuthUserId: string | null
  reviewedAt: string | null
  createdAt: string
  links: Array<{ linkKind: string; targetId: string }>
}

export interface RecognizedInvoiceField {
  value: string | null
  sourceText: string | null
  confidence: 'high' | 'medium' | 'low'
}

export interface RecognizedInvoiceItem {
  itemName: string
  specification: string | null
  unit: string | null
  quantity: string | null
  unitPrice: string | null
  amount: string | null
  taxRate: string | null
  taxAmount: string | null
}

export interface InvoiceRecognitionResult {
  fields: {
    invoiceKind: RecognizedInvoiceField
    invoiceCode: RecognizedInvoiceField
    invoiceNumber: RecognizedInvoiceField
    issueDate: RecognizedInvoiceField
    sellerName: RecognizedInvoiceField
    sellerTaxId: RecognizedInvoiceField
    buyerName: RecognizedInvoiceField
    buyerTaxId: RecognizedInvoiceField
    currency: RecognizedInvoiceField
    taxExclusiveAmount: RecognizedInvoiceField
    taxAmount: RecognizedInvoiceField
    totalAmount: RecognizedInvoiceField
    isRedInvoice: RecognizedInvoiceField
  }
  items: RecognizedInvoiceItem[]
  warnings: string[]
  entityMatch?: {
    inferredDirection: ArApDirection | null
    matchedOwnEntityId: string | null
    matchedPartyId: string | null
    neitherPartyMatchesOwnEntity: boolean
  }
  provider: 'qwen'
  model: string
}

export interface ArApInvoiceAllocation {
  id: string
  allocationMode: 'statement_line' | 'direct_source' | 'contract_advance' | string
  statementId: string | null
  statementLineId: string | null
  sourceType: ArApSourceType | null
  sourceId: string | null
  legalContractId: string | null
  allocatedAmount: string
}

export interface ArApInvoiceItem {
  id: string
  lineNo: number
  itemName: string
  specification: string | null
  unit: string | null
  quantity: string | null
  unitPrice: string | null
  amount: string | null
  taxRate: string | null
  taxAmount: string | null
}

export interface ArApInvoice {
  id: string
  code: string
  direction: ArApDirection
  invoiceNature: InvoiceNature
  originalInvoiceId: string | null
  invoiceKind: InvoiceKind
  invoiceCode: string | null
  invoiceNumber: string
  issueDate: string | null
  issueDateStatus: 'confirmed' | 'pending_verification' | string
  dueDate: string | null
  ownEntityId: string
  partyId: string
  customerTitleId: string | null
  currency: ArApCurrency
  taxExclusiveAmount: string | null
  taxAmount: string | null
  taxRate: string | null
  totalAmount: string | null
  totalAmountStatus: 'confirmed' | 'pending_verification' | string
  importedAllocatedSum: string | null
  redCreditedAmount: string
  effectiveNetAmount: string
  allocatedAmount: string
  settledAmount: string
  remainingAmount: string
  status: 'posted' | 'partially_settled' | 'settled' | 'voided' | string
  sourceChannel: 'richer_direct' | 'pacta_submission' | 'erp_opening_import' | string
  pactaSubmissionId: string | null
  openingBatchId: string | null
  folioFileId: string | null
  notes: string
  createdByAuthUserId: string
  createdAt: string
  allocations: ArApInvoiceAllocation[]
  items?: ArApInvoiceItem[]
}

export interface ExplicitSourceBreakdownItem {
  sourceType: ArApSourceType
  sourceId: string
  amount: string
}

export interface ArApPaymentAllocation {
  id: string
  targetKind: 'invoice' | 'statement_direct' | 'source_direct' | 'payment_refund' | string
  entryKind: 'settlement' | 'advance_offset' | 'direct_transfer' | 'refund_offset' | string
  invoiceId: string | null
  statementId: string | null
  sourceType: ArApSourceType | null
  sourceId: string | null
  targetPaymentId: string | null
  targetAllocationId: string | null
  transferredToAllocationId: string | null
  explicitSourceBreakdown: ExplicitSourceBreakdownItem[] | null
  openingSettlementStatus: 'confirmed' | 'pending_verification' | string
  allocatedAmount: string
  effectiveDate: string
  isActive: boolean
  voidReason: string | null
}

export interface ArApPayment {
  id: string
  code: string
  direction: ArApDirection
  paymentKind: PaymentKind
  originalPaymentId: string | null
  paymentDate: string
  ownEntityId: string
  partyId: string
  currency: ArApCurrency
  totalAmount: string
  allocatedAmount: string
  refundedAmount: string
  unallocatedAmount: string
  prelinkedContractId: string | null
  paymentMethod: PaymentMethod
  bankReference: string
  folioFileId: string | null
  status: 'unallocated' | 'partially_allocated' | 'allocated' | 'voided' | string
  sourceChannel: 'manual' | 'erp_opening_import' | string
  openingBatchId: string | null
  notes: string
  createdByAuthUserId: string
  createdAt: string
  allocations: ArApPaymentAllocation[]
}

export interface OpeningImportManualMapping {
  erpDocNo: string
  executionId: string
  partyId?: string
}

export interface OpeningPreviewRowResult {
  excelRowNumber: number
  erpDocNo: string
  lineKey: string
  identityKey: string
  partyName: string
  matchedPartyId: string | null
  matchedSourceType: ArApSourceType | null
  matchedSourceId: string | null
  matchedContractId: string | null
  invoiceNumber: string | null
  settledPaidRaw: string | null
  unsettledRaw: string | null
  invoicedRaw: string | null
  uninvoicedRaw: string | null
  effectiveDocTotal: string | null
  effectiveInvoiced: string | null
  effectiveSettled: string | null
  effectiveUnsettled: string | null
  errors: string[]
  warnings: string[]
}

export interface OpeningPreviewInvoiceGroup {
  invoiceNumber: string
  partyId: string | null
  partyName: string
  rowCount: number
  importedAllocatedSum: string
  issueDateStatus: 'pending_verification'
  totalAmountStatus: 'pending_verification'
  openingSettlementStatus: 'confirmed' | 'pending_verification'
  errors: string[]
}

export interface OpeningImportPreviewReport {
  fileSha256: string
  direction: ArApDirection
  ownEntityId: string
  currency: ArApCurrency
  cutoffDate: string
  canCommit: boolean
  blockingErrorCount: number
  warningCount: number
  totalRows: number
  matchedRows: number
  unmatchedRows: number
  invoiceGroups: OpeningPreviewInvoiceGroup[]
  rows: OpeningPreviewRowResult[]
  globalErrors: string[]
}

export interface OpeningImportBatch {
  id: string
  code: string
  direction: ArApDirection
  ownEntityId: string
  currency: ArApCurrency
  cutoffDate: string
  fileName: string
  fileSha256: string
  status: 'committed' | 'reverted' | string
  summary: {
    totalRows?: number
    invoiceCount?: number
    createdInvoiceCount?: number
    createdAllocationCount?: number
    createdOpeningPaymentCount?: number
  }
  createdByAuthUserId: string
  revertedByAuthUserId: string | null
  revertedAt: string | null
  revertReason: string | null
  createdAt: string
}

export interface CreateStatementPayload {
  direction: ArApDirection
  ownEntityId: string
  partyId: string
  customerTitleId?: string | null
  currency: ArApCurrency
  periodStart: string
  periodEnd: string
  dueDate?: string | null
  dueDateBasis?: string | null
  statementDocumentId?: string | null
  notes?: string
  lines: Array<{
    sourceType: ArApSourceType
    sourceId: string
    adjustmentAmount?: string
    adjustmentReason?: string
  }>
}

export interface CreateInvoiceAllocationPayload {
  allocationMode: 'statement_line' | 'direct_source' | 'contract_advance'
  statementId?: string | null
  statementLineId?: string | null
  sourceType?: ArApSourceType | null
  sourceId?: string | null
  legalContractId?: string | null
  allocatedAmount?: string | null
}

export interface CreateInvoicePayload {
  direction: ArApDirection
  invoiceNature?: InvoiceNature
  originalInvoiceId?: string | null
  invoiceKind: InvoiceKind
  invoiceCode?: string | null
  invoiceNumber: string
  issueDate: string
  dueDate?: string | null
  ownEntityId: string
  partyId: string
  customerTitleId?: string | null
  currency: ArApCurrency
  taxExclusiveAmount?: string | null
  taxAmount?: string | null
  taxRate?: string | null
  totalAmount: string
  sourceChannel?: 'richer_direct' | 'pacta_submission'
  pactaSubmissionId?: string | null
  folioFileId?: string | null
  documentId?: string | null
  recognitionSnapshot?: Record<string, unknown> | null
  notes?: string
  autoAllocateByWeights?: boolean
  transferExistingDirectPayments?: boolean
  items?: Array<{
    lineNo?: number
    itemName: string
    specification?: string | null
    unit?: string | null
    quantity?: string | null
    unitPrice?: string | null
    amount?: string | null
    taxRate?: string | null
    taxAmount?: string | null
  }>
  allocations: CreateInvoiceAllocationPayload[]
}

export interface PaymentAllocationPayload {
  targetKind: 'invoice' | 'statement_direct' | 'source_direct'
  invoiceId?: string | null
  statementId?: string | null
  sourceType?: ArApSourceType | null
  sourceId?: string | null
  allocatedAmount: string
  explicitSourceBreakdown?: ExplicitSourceBreakdownItem[] | null
}

export interface CreatePaymentPayload {
  direction: ArApDirection
  paymentKind?: PaymentKind
  originalPaymentId?: string | null
  refundTargetAllocationId?: string | null
  paymentDate: string
  ownEntityId: string
  partyId: string
  currency: ArApCurrency
  totalAmount: string
  prelinkedContractId?: string | null
  paymentMethod?: PaymentMethod
  bankReference?: string
  folioFileId?: string | null
  notes?: string
  allocations?: PaymentAllocationPayload[]
}

function nextIdempotencyKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `richer-arap-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function idempotentInit(body: Record<string, unknown>, idempotencyKey = nextIdempotencyKey()): RequestInit {
  return {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ ...body, idempotencyKey }),
  }
}

function qs(params: Record<string, string | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export function arApSubmissionFileUrl(submissionId: string): string {
  return `${RICHER_API_ROOT}/ar-ap/invoice-submissions/${encodeURIComponent(submissionId)}/file`
}

export function arApInvoiceFileUrl(invoiceId: string): string {
  return `${RICHER_API_ROOT}/ar-ap/invoices/${encodeURIComponent(invoiceId)}/file`
}

export const arApApi = {
  getOverview: (
    params: { asOfDate?: string; currency?: ArApCurrency } = {},
    signal?: AbortSignal,
  ) => request<ArApOverviewResult>(`/ar-ap/overview${qs(params)}`, { signal }),

  listBillableSources: (
    params: {
      direction?: ArApDirection
      ownEntityId?: string
      partyId?: string
      currency?: ArApCurrency
      onlyUnreconciled?: boolean
      onlyPendingValuation?: boolean
      asOfDate?: string
    } = {},
    signal?: AbortSignal,
  ) =>
    request<{ sources: SourceLedgerRow[] }>(`/ar-ap/billable-sources${qs(params)}`, { signal }).then(
      (res) => res.sources,
    ),

  listStatements: (
    params: { direction?: ArApDirection; status?: string; currency?: ArApCurrency; partyId?: string } = {},
    signal?: AbortSignal,
  ) =>
    request<{ statements: ArApStatement[] }>(`/ar-ap/statements${qs(params)}`, { signal }).then(
      (res) => res.statements,
    ),

  getStatement: (id: string, signal?: AbortSignal) =>
    request<{ statement: ArApStatement }>(`/ar-ap/statements/${encodeURIComponent(id)}`, { signal }).then(
      (res) => res.statement,
    ),

  createStatement: (payload: CreateStatementPayload) =>
    request<{ statement: ArApStatement }>('/ar-ap/statements', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((res) => res.statement),

  submitStatementReview: (id: string) =>
    request<{ statement: ArApStatement }>(`/ar-ap/statements/${encodeURIComponent(id)}/submit-review`, {
      method: 'POST',
      body: JSON.stringify({}),
    }).then((res) => res.statement),

  confirmStatement: (id: string, reason = '', idempotencyKey?: string) =>
    request<{ statement: ArApStatement }>(
      `/ar-ap/statements/${encodeURIComponent(id)}/confirm`,
      idempotentInit({ reason }, idempotencyKey),
    ).then((res) => res.statement),

  reopenStatement: (id: string, reason: string) =>
    request<{ statement: ArApStatement }>(`/ar-ap/statements/${encodeURIComponent(id)}/reopen`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }).then((res) => res.statement),

  voidStatement: (id: string, reason: string) =>
    request<{ statement: ArApStatement }>(`/ar-ap/statements/${encodeURIComponent(id)}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }).then((res) => res.statement),

  listInvoiceSubmissions: (params: { status?: string } = {}, signal?: AbortSignal) =>
    request<{ submissions: PactaInvoiceSubmission[] }>(`/ar-ap/invoice-submissions${qs(params)}`, { signal }).then(
      (res) => res.submissions,
    ),

  fetchSubmissionFileBlob: (submissionId: string, signal?: AbortSignal) =>
    requestBlob(`/ar-ap/invoice-submissions/${encodeURIComponent(submissionId)}/file`, { signal }, '获取发票原件失败'),

  recognizeSubmission: (submissionId: string) =>
    request<{
      recognition: InvoiceRecognitionResult
      input: { pagesProcessed: number; pagesTotal: number }
    }>(`/ar-ap/invoice-submissions/${encodeURIComponent(submissionId)}/recognize`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  returnSubmission: (submissionId: string, returnReasonCode: InvoiceReturnReasonCode) =>
    request<{ submissionId: string; status: 'returned'; returnReasonCode: InvoiceReturnReasonCode }>(
      `/ar-ap/invoice-submissions/${encodeURIComponent(submissionId)}/return`,
      {
        method: 'POST',
        body: JSON.stringify({ returnReasonCode }),
      },
    ),

  recognizeInvoiceFile: async (file: File) => {
    const mimeType =
      file.type ||
      (file.name.toLowerCase().endsWith('.pdf')
        ? 'application/pdf'
        : file.name.toLowerCase().endsWith('.png')
          ? 'image/png'
          : 'image/jpeg')
    const base64 = await fileToBase64(file)
    return request<{
      folioFileId: string
      fileSha256: string
      recognition: InvoiceRecognitionResult | null
      fallbackToManual: boolean
      warning?: string
      input?: { pagesProcessed: number; pagesTotal: number }
    }>('/ar-ap/invoices/recognize', {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, mimeType, base64 }),
    })
  },

  listInvoices: (
    params: {
      direction?: ArApDirection
      status?: string
      currency?: ArApCurrency
      sourceChannel?: string
      partyId?: string
      asOfDate?: string
    } = {},
    signal?: AbortSignal,
  ) =>
    request<{ invoices: ArApInvoice[] }>(`/ar-ap/invoices${qs(params)}`, { signal }).then((res) => res.invoices),

  getInvoice: (id: string, signal?: AbortSignal) =>
    request<{ invoice: ArApInvoice }>(`/ar-ap/invoices/${encodeURIComponent(id)}`, { signal }).then(
      (res) => res.invoice,
    ),

  fetchInvoiceFileBlob: (invoiceId: string, signal?: AbortSignal) =>
    requestBlob(`/ar-ap/invoices/${encodeURIComponent(invoiceId)}/file`, { signal }, '获取发票原件失败'),

  createInvoice: (payload: CreateInvoicePayload, idempotencyKey?: string) =>
    request<{ invoice: ArApInvoice }>(
      '/ar-ap/invoices',
      idempotentInit(payload as unknown as Record<string, unknown>, idempotencyKey),
    ).then((res) => res.invoice),

  reallocateAdvanceInvoice: (
    invoiceId: string,
    allocations: Array<{ sourceType: ArApSourceType; sourceId: string; allocatedAmount: string }>,
  ) =>
    request<{ invoice: ArApInvoice }>(`/ar-ap/invoices/${encodeURIComponent(invoiceId)}/reallocate`, {
      method: 'POST',
      body: JSON.stringify({ allocations }),
    }).then((res) => res.invoice),

  voidInvoice: (invoiceId: string, reason: string, effectiveDate?: string) =>
    request<{ invoice: ArApInvoice }>(`/ar-ap/invoices/${encodeURIComponent(invoiceId)}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason, effectiveDate }),
    }).then((res) => res.invoice),

  listPayments: (
    params: {
      direction?: ArApDirection
      paymentKind?: PaymentKind
      currency?: ArApCurrency
      partyId?: string
      onlyWithAdvancePool?: boolean
      includeOpening?: boolean
    } = {},
    signal?: AbortSignal,
  ) =>
    request<{ payments: ArApPayment[] }>(`/ar-ap/payments${qs(params)}`, { signal }).then((res) => res.payments),

  getPayment: (id: string, signal?: AbortSignal) =>
    request<{ payment: ArApPayment }>(`/ar-ap/payments/${encodeURIComponent(id)}`, { signal }).then(
      (res) => res.payment,
    ),

  createPayment: (payload: CreatePaymentPayload, idempotencyKey?: string) =>
    request<{ payment: ArApPayment }>(
      '/ar-ap/payments',
      idempotentInit(payload as unknown as Record<string, unknown>, idempotencyKey),
    ).then((res) => res.payment),

  allocatePayment: (
    paymentId: string,
    payload: { effectiveDate?: string; allocations: PaymentAllocationPayload[] },
    idempotencyKey?: string,
  ) =>
    request<{ payment: ArApPayment }>(
      `/ar-ap/payments/${encodeURIComponent(paymentId)}/allocate`,
      idempotentInit(payload as unknown as Record<string, unknown>, idempotencyKey),
    ).then((res) => res.payment),

  reversePaymentAllocation: (allocationId: string, payload: { reason: string; effectiveDate?: string }) =>
    request<{ payment: ArApPayment }>(
      `/ar-ap/payment-allocations/${encodeURIComponent(allocationId)}/reverse`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ).then((res) => res.payment),

  voidPayment: (paymentId: string, reason: string, effectiveDate?: string) =>
    request<{ payment: ArApPayment }>(`/ar-ap/payments/${encodeURIComponent(paymentId)}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason, effectiveDate }),
    }).then((res) => res.payment),

  listOpeningImportBatches: (signal?: AbortSignal) =>
    request<{ batches: OpeningImportBatch[] }>('/ar-ap/opening-imports', { signal }).then((res) => res.batches),

  previewOpeningImport: async (input: {
    file: File
    direction: ArApDirection
    ownEntityId: string
    currency: ArApCurrency
    cutoffDate: string
    manualMappings?: OpeningImportManualMapping[]
  }) => {
    const fileBase64 = await fileToBase64(input.file)
    return request<{ preview: OpeningImportPreviewReport }>('/ar-ap/opening-imports/preview', {
      method: 'POST',
      body: JSON.stringify({
        fileName: input.file.name,
        fileBase64,
        direction: input.direction,
        ownEntityId: input.ownEntityId,
        currency: input.currency,
        cutoffDate: input.cutoffDate,
        manualMappings: input.manualMappings,
      }),
    }).then((res) => res.preview)
  },

  commitOpeningImport: async (
    input: {
      file: File
      direction: ArApDirection
      ownEntityId: string
      currency: ArApCurrency
      cutoffDate: string
      manualMappings?: OpeningImportManualMapping[]
    },
    idempotencyKey?: string,
  ) => {
    const fileBase64 = await fileToBase64(input.file)
    return request<{
      batchId: string
      batchCode: string
      status: 'committed'
      summary: OpeningImportBatch['summary']
    }>(
      '/ar-ap/opening-imports/commit',
      idempotentInit(
        {
          fileName: input.file.name,
          fileBase64,
          direction: input.direction,
          ownEntityId: input.ownEntityId,
          currency: input.currency,
          cutoffDate: input.cutoffDate,
          manualMappings: input.manualMappings,
        },
        idempotencyKey,
      ),
    )
  },

  revertOpeningImportBatch: (batchId: string, reason: string) =>
    request<{ batchId: string; batchCode: string; status: 'reverted' }>(
      `/ar-ap/opening-imports/${encodeURIComponent(batchId)}/revert`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      },
    ),
}
