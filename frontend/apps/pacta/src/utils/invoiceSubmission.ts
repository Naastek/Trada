import type {
  PactaActor,
  PactaBusinessExpenseView,
  PactaContractDirection,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaInvoiceMicroStatus,
  PactaInvoicePreviewField,
  PactaInvoicePreviewPayload,
  PactaInvoiceSubmissionKind,
  PactaInvoiceSubmissionLinkKind,
  PactaInvoiceSubmissionStatus,
  PactaOrderFinanceMicroStatus,
  PactaSettlementMicroStatus,
  PactaTargetFinanceStatusBundle,
} from '../types'
import { BUSINESS_COST_TYPE_LABELS } from './businessExpense'

export interface InvoiceLinkOption {
  key: string
  linkKind: PactaInvoiceSubmissionLinkKind
  targetId: string
  code: string
  title: string
  meta: string
  searchText: string
}

export function buildInvoiceLinkOptions(
  contracts: ReadonlyArray<PactaContractSummary>,
  batches: ReadonlyArray<PactaDispatchBatch>,
  expenses: ReadonlyArray<PactaBusinessExpenseView> = [],
): InvoiceLinkOption[] {
  const options: InvoiceLinkOption[] = []
  const seen = new Set<string>()

  const pushOption = (opt: InvoiceLinkOption) => {
    if (seen.has(opt.key)) return
    seen.add(opt.key)
    options.push(opt)
  }

  for (const exp of expenses) {
    if (exp.borneBy !== 'company' || exp.isScopeTruncated) continue
    const costLabel = BUSINESS_COST_TYPE_LABELS[exp.costType] ?? exp.costType
    const contractCodes = exp.contracts.map((c) => c.contractNumber || c.title).filter(Boolean).join('、')
    const batchCodes = [...new Set(exp.orderAllocations.map((a) => a.batchCode).filter(Boolean))].join('、')
    const code = exp.code ?? exp.id.slice(0, 8)
    // Strictly zero-amount: never include金额 in link option labels or search text
    pushOption({
      key: `other_cost_item:${exp.id}`,
      linkKind: 'other_cost_item',
      targetId: exp.id,
      code,
      title: `${exp.label}（${costLabel}）`,
      meta: [exp.payeePartyName ?? '待补服务商', contractCodes || exp.dealName, batchCodes].filter(Boolean).join(' · '),
      searchText: `${code} ${exp.label} ${costLabel} ${exp.referenceNo ?? ''} ${exp.payeePartyName ?? ''} ${contractCodes} ${batchCodes}`.toLowerCase(),
    })
  }

  for (const batch of batches) {
    if (batch.deletedAt) continue
    const counterparty =
      batch.customerEntityName || batch.receivingCompanyName || batch.upstreamEntityName || batch.customerGroupName || ''
    for (const line of batch.lines) {
      const key = `fulfillment_line:${line.id}`
      const qtyText = `${line.orderedBoxQty}${line.packageUnit}`
      pushOption({
        key,
        linkKind: 'fulfillment_line',
        targetId: line.id,
        code: batch.code,
        title: `${line.productName}（${qtyText}）`,
        meta: [counterparty, batch.orderDate || ''].filter(Boolean).join(' · ') || '订单明细',
        searchText: `${batch.code} ${line.productName} ${counterparty} ${line.vehicleNumber || ''} ${batch.orderDate || ''}`.toLowerCase(),
      })
    }
    pushOption({
      key: `dispatch_batch:${batch.id}`,
      linkKind: 'dispatch_batch',
      targetId: batch.id,
      code: batch.code,
      title: `整批发运（${batch.lines.length} 项）`,
      meta: [counterparty, batch.orderDate || ''].filter(Boolean).join(' · ') || '发运批次',
      searchText: `${batch.code} ${counterparty} ${batch.orderDate || ''} ${batch.lines.map((l) => l.productName).join(' ')}`.toLowerCase(),
    })
    for (const vehicle of batch.vehicles) {
      pushOption({
        key: `vehicle_group:${vehicle.id}`,
        linkKind: 'vehicle_group',
        targetId: vehicle.id,
        code: vehicle.code,
        title: vehicle.vehicleNumber ? `车牌 ${vehicle.vehicleNumber}` : '待定车牌',
        meta: [batch.code, counterparty].filter(Boolean).join(' · '),
        searchText: `${vehicle.code} ${vehicle.vehicleNumber || ''} ${batch.code} ${counterparty}`.toLowerCase(),
      })
    }
  }

  for (const contract of contracts) {
    if (contract.status === 'deleted') continue
    const counterparty = contract.counterpartyEntityNames.join('、') || contract.customerGroupName || ''
    pushOption({
      key: `folio_contract:${contract.contractId}`,
      linkKind: 'folio_contract',
      targetId: contract.contractId,
      code: contract.code,
      title: contract.title || contract.code,
      meta: [
        contract.contractKind === 'purchase' ? '采购合同' : contract.contractKind === 'sale' ? '销售合同' : '合同',
        counterparty,
      ]
        .filter(Boolean)
        .join(' · '),
      searchText: `${contract.code} ${contract.title} ${counterparty}`.toLowerCase(),
    })
    for (const order of contract.orders) {
      const lineKey = `fulfillment_line:${order.fulfillmentLineId}`
      if (!seen.has(lineKey)) {
        pushOption({
          key: lineKey,
          linkKind: 'fulfillment_line',
          targetId: order.fulfillmentLineId,
          code: order.batchCode,
          title: `${order.productName}（${order.allocatedOrderedBoxQty}${order.packageUnit}）`,
          meta: [counterparty, order.orderDate || ''].filter(Boolean).join(' · ') || '订单明细',
          searchText: `${order.batchCode} ${order.productName} ${counterparty} ${order.vehicleNumber || ''}`.toLowerCase(),
        })
      }
    }
  }

  return options
}

export const MAX_INVOICE_FILE_BYTES = 10 * 1024 * 1024

export const INVOICE_SUBMISSION_KIND_LABELS: Record<PactaInvoiceSubmissionKind, string> = {
  sale_invoice: '销售开票',
  purchase_invoice: '采购收票',
  freight_invoice: '费用收票',
}

export const INVOICE_SUBMISSION_STATUS_META: Record<
  PactaInvoiceSubmissionStatus,
  { label: string; tone: 'info' | 'ok' | 'danger' | 'neutral' }
> = {
  pending_verification: { label: '待财务核验', tone: 'info' },
  posted: { label: '已入账', tone: 'ok' },
  returned: { label: '已退回', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' },
}

export const INVOICE_PREVIEW_KIND_LABELS: Record<string, string> = {
  vat_digital_special: '电子专票',
  vat_digital_normal: '电子普票',
  vat_paper_special: '纸质专票',
  vat_paper_normal: '纸质普票',
  overseas_commercial: '境外商业发票',
  other: '其他票据',
}

export const ORDER_INVOICE_MICRO_STATUS_META: Record<
  PactaInvoiceMicroStatus,
  { label: string; tone: 'neutral' | 'warning' | 'ok' }
> = {
  uninvoiced: { label: '未开票', tone: 'neutral' },
  partially_invoiced: { label: '部分开票', tone: 'warning' },
  invoiced: { label: '已开票', tone: 'ok' },
}

export const ORDER_SETTLEMENT_MICRO_STATUS_META: Record<
  PactaSettlementMicroStatus,
  { label: string; tone: 'neutral' | 'warning' | 'ok' }
> = {
  unsettled: { label: '未收付', tone: 'neutral' },
  partially_settled: { label: '部分收付', tone: 'warning' },
  settled: { label: '已结清', tone: 'ok' },
}

export function canSubmitInvoices(actor: PactaActor | null | undefined): boolean {
  if (!actor) return false
  if (actor.isPlatformAdmin) return true
  if (Array.isArray(actor.permissionKeys)) {
    return actor.permissionKeys.includes('pacta.invoices.submit')
  }
  return actor.role === 'admin' || actor.role === 'dispatcher'
}

export function resolveOrderFinanceMicroStatus(
  direction: PactaContractDirection,
  bundle: PactaTargetFinanceStatusBundle | null | undefined,
): Pick<PactaOrderFinanceMicroStatus, 'reconciliationStatus' | 'invoiceStatus' | 'settlementStatus' | 'isLocked'> {
  const side = direction === 'purchase' ? bundle?.payable : bundle?.receivable
  if (!side) {
    return {
      reconciliationStatus: 'unreconciled',
      invoiceStatus: 'uninvoiced',
      settlementStatus: 'unsettled',
      isLocked: false,
    }
  }
  return {
    reconciliationStatus: side.reconciliationStatus,
    invoiceStatus: side.invoiceStatus,
    settlementStatus: side.settlementStatus,
    isLocked: Boolean(side.isLocked),
  }
}

export function inferInvoiceMimeType(file: File): 'application/pdf' | 'image/png' | 'image/jpeg' | null {
  const rawType = file.type.trim().toLowerCase()
  if (rawType === 'application/pdf' || rawType === 'image/png' || rawType === 'image/jpeg') {
    return rawType
  }
  if (rawType === 'image/jpg') return 'image/jpeg'
  const lowerName = file.name.trim().toLowerCase()
  if (lowerName.endsWith('.pdf')) return 'application/pdf'
  if (lowerName.endsWith('.png')) return 'image/png'
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg'
  return null
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export async function readValidatedInvoiceFile(file: File): Promise<{
  base64: string
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
  fileName: string
  byteSize: number
}> {
  const mimeType = inferInvoiceMimeType(file)
  if (!mimeType) {
    throw new Error('仅支持上传 PDF、PNG 或 JPEG 格式发票文件')
  }
  if (file.size <= 0 || file.size > MAX_INVOICE_FILE_BYTES) {
    throw new Error('发票文件大小须在 1 字节至 10 MB 之间')
  }
  let buffer: ArrayBuffer
  if (typeof file.arrayBuffer === 'function') {
    buffer = await file.arrayBuffer()
  } else {
    buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(new Error('读取发票文件失败'))
      reader.readAsArrayBuffer(file)
    })
  }
  const bytes = new Uint8Array(buffer)
  if (bytes.length <= 0 || bytes.length > MAX_INVOICE_FILE_BYTES) {
    throw new Error('发票文件大小须在 1 字节至 10 MB 之间')
  }
  return {
    base64: bytesToBase64(bytes),
    mimeType,
    fileName: file.name || `invoice.${mimeType === 'application/pdf' ? 'pdf' : mimeType === 'image/png' ? 'png' : 'jpg'}`,
    byteSize: bytes.length,
  }
}

const CLIENT_AMOUNT_LEAK_RE =
  /(?:价税合计|合计|小计|总计|税额|不含税|含税|总金额|总额|单价|税率|金额|应付|应收|实付|实收|付款|收款|折扣|尾款|人民币|美元|港币|欧元|CNY|USD|HKD|EUR|RMB|[¥￥$€]|(?:\d{1,3}(?:,\d{3})+|\d+)\.\d+|\d+\s*(?:元|圆|块|角|分)|[零一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟萬億]+\s*(?:元|圆|块|角|分))/iu

function sanitizeClientPreviewField(raw: unknown, allowText: boolean): PactaInvoicePreviewField {
  const rec = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const rawVal = typeof rec.value === 'string' ? rec.value.trim() : ''
  const value =
    rawVal && (!allowText || !CLIENT_AMOUNT_LEAK_RE.test(rawVal.normalize('NFKC'))) ? rawVal : null
  const confidence =
    value !== null && (rec.confidence === 'high' || rec.confidence === 'medium' || rec.confidence === 'low')
      ? rec.confidence
      : 'low'
  return { value, sourceText: null, confidence }
}

/**
 * 1B client-side zero-amount allowlist guard:
 * Only preserves non-financial identity fields (invoiceKind, invoiceCode, invoiceNumber,
 * issueDate, sellerName, sellerTaxId, buyerName, buyerTaxId).
 */
export function sanitizeClientInvoicePreview(raw: unknown): PactaInvoicePreviewPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  return {
    invoiceKind: sanitizeClientPreviewField(rec.invoiceKind, false),
    invoiceCode: sanitizeClientPreviewField(rec.invoiceCode, false),
    invoiceNumber: sanitizeClientPreviewField(rec.invoiceNumber, false),
    issueDate: sanitizeClientPreviewField(rec.issueDate, false),
    sellerName: sanitizeClientPreviewField(rec.sellerName, true),
    sellerTaxId: sanitizeClientPreviewField(rec.sellerTaxId, false),
    buyerName: sanitizeClientPreviewField(rec.buyerName, true),
    buyerTaxId: sanitizeClientPreviewField(rec.buyerTaxId, false),
    warnings: [],
    provider: 'qwen',
    model: typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim() : 'qwen',
  }
}

export function formatInvoiceFileByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.ceil(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
