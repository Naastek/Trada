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
export type PactaSubmissionLinkKind = 'dispatch_batch' | 'fulfillment_line' | 'vehicle_group' | 'folio_contract'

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

const AMOUNT_LEAK_RE =
  /(?:价税合计|税额|不含税|含税金额|总金额|总额|单价|税率|金额|人民币|美元|港币|欧元|CNY|USD|HKD|EUR|RMB|[¥￥$€]|(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})/iu

function sanitizePreviewField(raw: unknown, maxLen = 200): PactaInvoicePreviewField {
  const rec = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const value = typeof rec.value === 'string' && rec.value.trim() ? rec.value.trim().slice(0, maxLen) : null
  const rawSource = typeof rec.sourceText === 'string' && rec.sourceText.trim() ? rec.sourceText.trim().slice(0, 120) : null
  // Scrub sourceText if it accidentally carries an amount/currency substring
  const sourceText = rawSource && !AMOUNT_LEAK_RE.test(rawSource) ? rawSource : null
  const confidence = rec.confidence === 'high' || rec.confidence === 'medium' || rec.confidence === 'low' ? rec.confidence : 'low'
  return { value, sourceText, confidence }
}

/**
 * Strict allowlist sanitizer for 1B Pacta invoice preview payloads.
 * Guarantees zero financial fields (amount/tax/price/currency/items) can ever pass through.
 */
export function sanitizePactaInvoicePreviewPayload(raw: unknown): PactaInvoicePreviewPayload {
  const rec = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const fields =
    typeof rec.fields === 'object' && rec.fields !== null && !Array.isArray(rec.fields)
      ? (rec.fields as Record<string, unknown>)
      : rec

  const rawWarnings = Array.isArray(rec.warnings) ? rec.warnings : []
  const warnings = rawWarnings
    .filter((w): w is string => typeof w === 'string' && w.trim().length > 0 && !AMOUNT_LEAK_RE.test(w))
    .map((w) => w.trim().slice(0, 160))
    .slice(0, 10)

  return {
    invoiceKind: sanitizePreviewField(fields.invoiceKind, 40),
    invoiceCode: sanitizePreviewField(fields.invoiceCode, 40),
    invoiceNumber: sanitizePreviewField(fields.invoiceNumber, 64),
    issueDate: sanitizePreviewField(fields.issueDate, 20),
    sellerName: sanitizePreviewField(fields.sellerName, 200),
    sellerTaxId: sanitizePreviewField(fields.sellerTaxId, 64),
    buyerName: sanitizePreviewField(fields.buyerName, 200),
    buyerTaxId: sanitizePreviewField(fields.buyerTaxId, 64),
    warnings,
    provider: 'qwen',
    model: typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim().slice(0, 80) : 'qwen',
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
  targetKind: 'fulfillment_line' | 'vehicle_group',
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
