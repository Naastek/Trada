import type { QueryResultRow } from 'pg'
import type { Queryable } from './sequences.js'

/**
 * Zero-amount return reason codes visible to Pacta salespeople (P0-1).
 * Financial free-text notes containing amounts/prices/margins are strictly forbidden here.
 */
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

export function isInvoiceReturnReasonCode(value: unknown): value is InvoiceReturnReasonCode {
  return typeof value === 'string' && (INVOICE_RETURN_REASON_CODES as readonly string[]).includes(value)
}

export type PactaSubmissionKind = 'sale_invoice' | 'purchase_invoice' | 'freight_invoice'
export type PactaSubmissionStatus = 'pending_verification' | 'posted' | 'returned' | 'withdrawn'
export type PactaSubmissionLinkKind =
  | 'dispatch_batch'
  | 'fulfillment_line'
  | 'vehicle_group'
  | 'folio_contract'
  | 'other_cost_item'
export type PactaFinanceProjectionTargetKind = 'fulfillment_line' | 'vehicle_group' | 'other_cost_item'

export type PactaReconciliationStatus = 'unreconciled' | 'reconciling' | 'reconciled'
export type PactaInvoiceMicroStatus = 'uninvoiced' | 'partially_invoiced' | 'invoiced'
export type PactaSettlementMicroStatus = 'unsettled' | 'partially_settled' | 'settled'

/**
 * Strictly zero-amount micro-status projected from Richer into Pacta.
 * Contains no amount, ratio, percentage, price, or margin fields.
 */
export interface PactaOrderFinanceMicroStatus {
  reconciliationStatus: PactaReconciliationStatus
  invoiceStatus: PactaInvoiceMicroStatus
  settlementStatus: PactaSettlementMicroStatus
  isLocked: boolean
  updatedAt: string
}

export interface PactaTargetFinanceStatusBundle {
  receivable: PactaOrderFinanceMicroStatus | null
  payable: PactaOrderFinanceMicroStatus | null
}

export interface PactaInvoicePreviewField {
  value: string | null
  sourceText: string | null
  confidence: 'high' | 'medium' | 'low'
}

/**
 * 1B Semi-assisted invoice recognition payload returned to Pacta.
 * STRICTLY excludes all financial fields (amount, totalAmount, taxAmount,
 * taxExclusiveAmount, taxRate, unitPrice, currency, items).
 */
export interface PactaInvoicePreviewPayload {
  invoiceKind: PactaInvoicePreviewField
  invoiceCode: PactaInvoicePreviewField
  invoiceNumber: PactaInvoicePreviewField
  issueDate: PactaInvoicePreviewField
  sellerName: PactaInvoicePreviewField
  sellerTaxId: PactaInvoicePreviewField
  buyerName: PactaInvoicePreviewField
  buyerTaxId: PactaInvoicePreviewField
  warnings: string[]
  provider: 'qwen'
  model: string
}

export interface PactaInvoicePreviewRecognitionClient {
  getStatus(): Promise<{ available: boolean; provider: 'qwen'; model: string | null }>
  recognizePreview(input: {
    base64: string
    fileName: string
    mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
  }): Promise<PactaInvoicePreviewPayload>
}

const VALID_PREVIEW_INVOICE_KINDS = new Set([
  'vat_digital_special',
  'vat_digital_normal',
  'vat_paper_special',
  'vat_paper_normal',
  'overseas_commercial',
  'other',
])

const PREVIEW_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const PREVIEW_MODEL_RE = /^[A-Za-z0-9._:/-]{1,80}$/

/**
 * Zero-tolerance financial/amount leak detector applied to EVERY allowed preview text field value.
 * Blocks Arabic money literals, Chinese uppercase/lowercase amount expressions (e.g. "应付一百元", "壹仟元整"),
 * currency names/symbols, and financial/tax labels (e.g. "合计 100.00 元").
 */
const AMOUNT_LEAK_RE =
  /(?:价税合计|合计|小计|总计|税额|不含税|含税|总金额|总额|单价|税率|金额|应付|应收|实付|实收|付款|收款|折扣|尾款|人民币|美元|港币|欧元|CNY|USD|HKD|EUR|RMB|[¥￥$€]|(?:\d{1,3}(?:,\d{3})+|\d+)\.\d+|\d+\s*(?:元|圆|块|角|分)|[零一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟萬億]+\s*(?:元|圆|块|角|分))/iu

function isValidPreviewDate(value: string): boolean {
  const m = PREVIEW_DATE_RE.exec(value)
  if (!m) return false
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return (
    dt.getUTCFullYear() === Number(m[1]) &&
    dt.getUTCMonth() === Number(m[2]) - 1 &&
    dt.getUTCDate() === Number(m[3])
  )
}

function sanitizePreviewValue(
  fieldName:
    | 'invoiceKind'
    | 'invoiceCode'
    | 'invoiceNumber'
    | 'issueDate'
    | 'sellerName'
    | 'sellerTaxId'
    | 'buyerName'
    | 'buyerTaxId',
  rawValue: unknown,
): string | null {
  if (typeof rawValue !== 'string') return null
  const originalTrimmed = rawValue.trim()
  const trimmed = originalTrimmed.normalize('NFKC')
  if (!trimmed || /[\r\n\t\x00-\x1f]/u.test(trimmed)) return null

  switch (fieldName) {
    case 'invoiceKind':
      return VALID_PREVIEW_INVOICE_KINDS.has(trimmed) ? trimmed : null
    case 'invoiceCode': {
      const compact = trimmed.replace(/\s+/gu, '')
      return /^\d{10,12}$/.test(compact) ? compact : null
    }
    case 'invoiceNumber': {
      const compact = trimmed.replace(/\s+/gu, '')
      if (AMOUNT_LEAK_RE.test(compact)) return null
      if (/^\d{20}$/.test(compact) || /^\d{8}$/.test(compact) || /^[A-Za-z0-9/_-]{3,40}$/.test(compact)) {
        return compact
      }
      return null
    }
    case 'issueDate':
      return isValidPreviewDate(trimmed) ? trimmed : null
    case 'sellerTaxId':
    case 'buyerTaxId': {
      const compact = trimmed.replace(/\s+/gu, '').toUpperCase()
      return /^[A-Z0-9-]{8,30}$/.test(compact) ? compact : null
    }
    case 'sellerName':
    case 'buyerName': {
      if (originalTrimmed.length > 120) return null
      if (AMOUNT_LEAK_RE.test(trimmed) || AMOUNT_LEAK_RE.test(originalTrimmed)) return null
      // Preserve authentic full-width company punctuation (e.g. "顺新晖（东莞）...") after NFKC leak check passes
      return originalTrimmed
    }
  }
}

function sanitizePreviewField(
  fieldName:
    | 'invoiceKind'
    | 'invoiceCode'
    | 'invoiceNumber'
    | 'issueDate'
    | 'sellerName'
    | 'sellerTaxId'
    | 'buyerName'
    | 'buyerTaxId',
  raw: unknown,
): PactaInvoicePreviewField {
  const rec = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const value = sanitizePreviewValue(fieldName, rec.value)
  const confidence =
    value !== null && (rec.confidence === 'high' || rec.confidence === 'medium' || rec.confidence === 'low')
      ? rec.confidence
      : 'low'
  // 1B hard rule: ALWAYS drop raw OCR sourceText evidence to prevent any financial text leakage into Pacta!
  return { value, sourceText: null, confidence }
}

/**
 * Strict allowlist sanitizer for 1B Pacta invoice preview payloads.
 * - Strips ALL financial fields (amount/tax/price/currency/items).
 * - Unconditionally drops arbitrary OCR `warnings` (`[]`) and `sourceText` (`null`).
 * - Strictly validates every allowed field value against format & amount-leak rules.
 */
export function sanitizePactaInvoicePreviewPayload(raw: unknown): PactaInvoicePreviewPayload {
  const rec = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const fields =
    typeof rec.fields === 'object' && rec.fields !== null && !Array.isArray(rec.fields)
      ? (rec.fields as Record<string, unknown>)
      : rec

  const rawModel = typeof rec.model === 'string' ? rec.model.trim() : ''
  const model = PREVIEW_MODEL_RE.test(rawModel) ? rawModel : 'qwen'

  return {
    invoiceKind: sanitizePreviewField('invoiceKind', fields.invoiceKind),
    invoiceCode: sanitizePreviewField('invoiceCode', fields.invoiceCode),
    invoiceNumber: sanitizePreviewField('invoiceNumber', fields.invoiceNumber),
    issueDate: sanitizePreviewField('issueDate', fields.issueDate),
    sellerName: sanitizePreviewField('sellerName', fields.sellerName),
    sellerTaxId: sanitizePreviewField('sellerTaxId', fields.sellerTaxId),
    buyerName: sanitizePreviewField('buyerName', fields.buyerName),
    buyerTaxId: sanitizePreviewField('buyerTaxId', fields.buyerTaxId),
    // 1B hard rule: ALWAYS discard arbitrary OCR warnings so no prose/amount hints can ever leak to Pacta!
    warnings: [],
    provider: 'qwen',
    model,
  }
}

export class InvoicePreviewClientError extends Error {
  readonly status: number
  constructor(message: string, status = 502) {
    super(message)
    this.name = 'InvoicePreviewClientError'
    this.status = status
  }
}

/**
 * Server-to-server HTTP client from Pacta to Richer's internal zero-amount
 * invoice preview recognition endpoint. Applies double allowlist stripping on receipt.
 */
export function createRicherInvoicePreviewClient(options: {
  internalBaseUrl?: string | null
  internalToken?: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): PactaInvoicePreviewRecognitionClient {
  const baseUrl = options.internalBaseUrl?.trim().replace(/\/+$/, '') || ''
  const token = options.internalToken?.trim() || ''
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 90_000

  return {
    async getStatus() {
      if (!baseUrl || !token) return { available: false, provider: 'qwen', model: null }
      try {
        const res = await fetchImpl(`${baseUrl}/invoice-recognition/status`, {
          method: 'GET',
          headers: { 'x-trada-internal-token': token, accept: 'application/json' },
          signal: AbortSignal.timeout(3_000),
        })
        if (!res.ok) return { available: false, provider: 'qwen', model: null }
        const data = (await res.json()) as { available?: boolean; model?: string | null }
        return {
          available: Boolean(data.available),
          provider: 'qwen',
          model: typeof data.model === 'string' ? data.model : null,
        }
      } catch {
        return { available: false, provider: 'qwen', model: null }
      }
    },

    async recognizePreview(input): Promise<PactaInvoicePreviewPayload> {
      if (!baseUrl || !token) {
        throw new InvoicePreviewClientError('发票 AI 识别服务尚未配置', 503)
      }
      let response: Response
      try {
        response = await fetchImpl(`${baseUrl}/invoice-recognition/preview`, {
          method: 'POST',
          headers: {
            'x-trada-internal-token': token,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        throw new InvoicePreviewClientError('无法连接发票识别服务，请稍后重试', 503)
      }
      if (!response.ok) {
        let message = '发票识别失败，请人工核对后提交'
        try {
          const errBody = (await response.json()) as { message?: string }
          if (typeof errBody.message === 'string' && errBody.message.trim() && !AMOUNT_LEAK_RE.test(errBody.message)) {
            message = errBody.message.trim()
          }
        } catch {
          // ignore
        }
        throw new InvoicePreviewClientError(message, response.status >= 400 && response.status < 600 ? response.status : 502)
      }
      const data = (await response.json()) as { preview?: unknown }
      if (!data.preview) {
        throw new InvoicePreviewClientError('发票识别服务未返回有效结果', 502)
      }
      return sanitizePactaInvoicePreviewPayload(data.preview)
    },
  }
}

/**
 * Reads zero-amount finance micro-status projections strictly from `pacta.order_finance_status_projections`.
 * Never queries any `public.ar_ap_*` table.
 */
export async function loadPactaFinanceStatusProjections(
  client: Queryable,
  targetKind: PactaFinanceProjectionTargetKind,
  targetIds: ReadonlyArray<string>,
): Promise<Map<string, PactaTargetFinanceStatusBundle>> {
  const result = new Map<string, PactaTargetFinanceStatusBundle>()
  const uniqueIds = [...new Set(targetIds.filter((id) => typeof id === 'string' && id.trim().length > 0))]
  if (uniqueIds.length === 0) return result

  const ph = uniqueIds.map((_, i) => `$${i + 2}`).join(', ')
  const rows = (
    await client
      .query<
        QueryResultRow & {
          target_id: string
          direction: 'receivable' | 'payable'
          reconciliation_status: PactaReconciliationStatus
          invoice_status: PactaInvoiceMicroStatus
          settlement_status: PactaSettlementMicroStatus
          is_locked: boolean
          updated_at: Date | string
        }
      >(
        `SELECT target_id, direction, reconciliation_status, invoice_status, settlement_status, is_locked, updated_at
         FROM pacta.order_finance_status_projections
         WHERE target_kind = $1 AND target_id IN (${ph})`,
        [targetKind, ...uniqueIds],
      )
      .catch(() => ({ rows: [] }))
  ).rows

  for (const row of rows) {
    let bundle = result.get(row.target_id)
    if (!bundle) {
      bundle = { receivable: null, payable: null }
      result.set(row.target_id, bundle)
    }
    const status: PactaOrderFinanceMicroStatus = {
      reconciliationStatus: row.reconciliation_status,
      invoiceStatus: row.invoice_status,
      settlementStatus: row.settlement_status,
      isLocked: Boolean(row.is_locked),
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    }
    if (row.direction === 'receivable') bundle.receivable = status
    else if (row.direction === 'payable') bundle.payable = status
  }

  return result
}
