import { createHash, randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  acquireAdvisoryXactLock,
  loadLegacyFreightAliasMap,
  resolveCanonicalBusinessCostSource,
} from '@trada/core-db/richer-finance'
import {
  acquireCanonicalSourceAndBatchLocks,
  isInvoiceReturnReasonCode,
  type InvoiceReturnReasonCode,
  type PactaInvoiceMicroStatus,
  type PactaReconciliationStatus,
  type PactaSettlementMicroStatus,
} from '@trada/core-db/pacta-fulfillment'
import { acquireFulfillmentFinanceLocks } from '@trada/core-db/folio-master'
import {
  reconcileBusinessCostsOnStatementConfirm,
  reverseBusinessCostsOnStatementReopenOrVoid,
} from './arApBusinessCostSync.js'
import type { RicherActor } from './domain.js'
import { isOwnerVisibleToActor } from './domain.js'
import { HttpError } from './httpError.js'
import { hasRicherGlobalScope, hasRicherPermission } from './permissions.js'
import {
  absDecimal,
  allocateSignedMoneyByWeights,
  computeMaxAdditionalInvoiceSettlement,
  computeSourceLedgerState,
  maxDecimal,
  minDecimal,
  parseMoney,
  roundToMoney,
  ZERO_DEC,
  type ArApCurrency,
  type ArApDirection,
  type ArApSourceType,
} from './arApLedgerMath.js'
import {
  getTableColumns,
  loadBillableSourceValuations,
  type BillableSourceValuation,
} from './arApSourceValuation.js'
import { ensureArApSchema, nextArApCode, type ArApQueryable } from './arApSchemaBootstrap.js'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const VALID_DIRECTIONS = new Set<ArApDirection>(['receivable', 'payable'])
const VALID_CURRENCIES = new Set<ArApCurrency>(['CNY', 'USD', 'HKD', 'EUR'])
const VALID_INVOICE_KINDS = new Set([
  'vat_digital_special',
  'vat_digital_normal',
  'vat_paper_special',
  'vat_paper_normal',
  'overseas_commercial',
  'other',
])
const VALID_PAYMENT_METHODS = new Set(['bank_transfer', 'acceptance_bill', 'offset', 'cash', 'other'])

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

export interface ExplicitSourceBreakdownItem {
  sourceType: ArApSourceType
  sourceId: string
  amount: string
}

export interface CreateStatementInput {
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

export interface UpdateStatementInput {
  periodStart?: string
  periodEnd?: string
  dueDate?: string | null
  dueDateBasis?: string | null
  statementDocumentId?: string | null
  notes?: string
  lines?: Array<{
    sourceType: ArApSourceType
    sourceId: string
    adjustmentAmount?: string
    adjustmentReason?: string
  }>
}

export interface CreateInvoiceAllocationInput {
  allocationMode: 'statement_line' | 'direct_source' | 'contract_advance'
  statementId?: string | null
  statementLineId?: string | null
  sourceType?: ArApSourceType | null
  sourceId?: string | null
  legalContractId?: string | null
  allocatedAmount?: string | null
}

export interface CreateInvoiceInput {
  idempotencyKey: string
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
  allocations: CreateInvoiceAllocationInput[]
}

export interface PaymentAllocationInput {
  targetKind: 'invoice' | 'statement_direct' | 'source_direct'
  invoiceId?: string | null
  statementId?: string | null
  sourceType?: ArApSourceType | null
  sourceId?: string | null
  allocatedAmount: string
  /** 2A: Optional explicit per-source settlement breakdown for multi-order invoices */
  explicitSourceBreakdown?: ExplicitSourceBreakdownItem[] | null
}

export interface CreatePaymentInput {
  idempotencyKey: string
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
  allocations?: PaymentAllocationInput[]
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

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function toDateStr(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  const s = String(value).trim()
  return DATE_RE.test(s.slice(0, 10)) ? s.slice(0, 10) : null
}

function assertDate(value: unknown, label: string): string {
  if (typeof value !== 'string' || !DATE_RE.test(value.trim())) {
    throw new HttpError(400, `${label} 必须是 YYYY-MM-DD 格式`)
  }
  const s = value.trim()
  const parsed = new Date(`${s}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== s) {
    throw new HttpError(400, `${label} 不是有效日历日期`)
  }
  return s
}

function assertDirection(value: unknown): ArApDirection {
  if (typeof value === 'string' && VALID_DIRECTIONS.has(value as ArApDirection)) {
    return value as ArApDirection
  }
  throw new HttpError(400, 'direction 必须是 receivable 或 payable')
}

function assertCurrency(value: unknown): ArApCurrency {
  if (typeof value === 'string' && VALID_CURRENCIES.has(value as ArApCurrency)) {
    return value as ArApCurrency
  }
  throw new HttpError(400, 'currency 必须是 CNY、USD、HKD 或 EUR')
}

export function normalizeInvoiceNumber(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/gu, '').trim()
}

export function normalizeInvoiceCode(raw: string | null | undefined): string | null {
  if (!raw) return null
  const clean = raw.normalize('NFKC').replace(/\s+/gu, '').trim()
  return clean || null
}

export function computeInvoiceUniqueKeys(input: {
  isLive: boolean
  invoiceKind: string
  invoiceCode: string | null
  invoiceNumber: string
  partyId: string
}): { domesticUniqueKey: string | null; overseasUniqueKey: string | null } {
  if (!input.isLive) return { domesticUniqueKey: null, overseasUniqueKey: null }
  if (input.invoiceKind === 'overseas_commercial') {
    return {
      domesticUniqueKey: null,
      overseasUniqueKey: `${input.partyId}:${input.invoiceNumber}`,
    }
  }
  return {
    domesticUniqueKey: `${input.invoiceCode ?? ''}:${input.invoiceNumber}`,
    overseasUniqueKey: null,
  }
}

export function requestFingerprint(value: unknown): string {
  const canonical = (input: unknown): unknown =>
    Array.isArray(input)
      ? input.map(canonical)
      : input && typeof input === 'object'
        ? Object.fromEntries(
            Object.entries(input as Record<string, unknown>)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : input
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

function sourceKey(sourceType: string, sourceId: string): string {
  return `${sourceType}:${sourceId}`
}

function todayShanghaiDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d!))
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}

export class ArApRepository {
  constructor(private readonly pool: Pick<Pool, 'query' | 'connect'>) {}

  async init(): Promise<void> {
    await ensureArApSchema(this.pool)
  }

  async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  private assertManagePermission(actor: RicherActor): void {
    if (!actor.isPlatformAdmin && !hasRicherPermission(actor, 'settlements.manage')) {
      throw new HttpError(403, '没有应收应付财务操作权限（settlements.manage）')
    }
  }

  private async writeAudit(
    client: ArApQueryable,
    actor: RicherActor,
    action: string,
    targetType: string,
    targetId: string,
    reason = '',
  ): Promise<void> {
    await client
      .query(
        `INSERT INTO audit_events (id, action, actor_auth_user_id, target_type, target_id, reason)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [randomUUID(), action, actor.authUserId, targetType, targetId, reason.slice(0, 200)],
      )
      .catch(() => {})
  }

  /**
   * P0-3: Database-backed unique idempotency guard against duplicate submissions / races.
   */
  async runIdempotent<T extends Record<string, unknown>>(
    client: PoolClient,
    scope: string,
    idempotencyKey: string,
    actor: RicherActor,
    fingerprintPayload: unknown,
    fn: () => Promise<T>,
  ): Promise<T> {
    const key = idempotencyKey.trim()
    if (!key || key.length > 160) {
      throw new HttpError(400, 'idempotencyKey 不能为空且长度不超过 160 字符')
    }
    await acquireAdvisoryXactLock(client, `ar_ap:idem:${scope}:${key}`)
    const fingerprint = requestFingerprint(fingerprintPayload)
    const existing = (
      await client.query<
        QueryResultRow & {
          actor_auth_user_id: string
          request_fingerprint: string
          response_json: T
        }
      >(
        `SELECT actor_auth_user_id, request_fingerprint, response_json
         FROM ar_ap_idempotency_keys
         WHERE scope = $1 AND idempotency_key = $2`,
        [scope, key],
      )
    ).rows[0]

    if (existing) {
      if (existing.actor_auth_user_id !== actor.authUserId || existing.request_fingerprint !== fingerprint) {
        throw new HttpError(409, 'Idempotency-Key 已被用于不同的请求内容')
      }
      return existing.response_json
    }

    const result = await fn()
    await client.query(
      `INSERT INTO ar_ap_idempotency_keys (scope, idempotency_key, actor_auth_user_id, request_fingerprint, response_json)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [scope, key, actor.authUserId, fingerprint, JSON.stringify(result)],
    )
    return result
  }

  /**
   * P1-1: Unified closed-period protection on effective business date across posting,
   * reversal, opening import, and revert. Blocks backdating into closed periods while
   * allowing current-period collections against older invoices.
   */
  async assertBusinessDateNotInClosedPeriod(
    client: ArApQueryable,
    input: {
      effectiveDate: string
      direction: ArApDirection
      ownEntityId: string
      partyId?: string | null
      currency: ArApCurrency
      contractIds?: string[]
      executionIds?: string[]
      excludeStatementId?: string | null
      actionLabel?: string
    },
  ): Promise<void> {
    const label = input.actionLabel ?? '该财务写入'
    // 1. Check confirmed ar_ap_statements covering this effectiveDate
    if (input.partyId) {
      const params: unknown[] = [
        input.direction,
        input.ownEntityId,
        input.partyId,
        input.currency,
        input.effectiveDate,
      ]
      let excludeClause = ''
      if (input.excludeStatementId) {
        params.push(input.excludeStatementId)
        excludeClause = `AND id <> $6`
      }
      const closedStmt = (
        await client.query<QueryResultRow & { code: string; period_start: Date | string; period_end: Date | string }>(
          `SELECT code, period_start, period_end
           FROM ar_ap_statements
           WHERE direction = $1
             AND own_entity_id = $2
             AND party_id = $3
             AND currency = $4
             AND status = 'confirmed'
             AND $5 BETWEEN period_start AND period_end
             ${excludeClause}
           LIMIT 1`,
          params,
        )
      ).rows[0]
      if (closedStmt) {
        throw new HttpError(
          409,
          `${label}的业务生效日（${input.effectiveDate}）落入已确认关账对账单 ${closedStmt.code}（${toDateStr(closedStmt.period_start)} 至 ${toDateStr(closedStmt.period_end)}）期间，禁止倒填已关账期间`,
        )
      }
    } else {
      // Batch-level (e.g. opening import cutoff): check any confirmed statement for ownEntity+direction+currency covering cutoff
      const closedAny = (
        await client.query<QueryResultRow & { code: string; period_start: Date | string; period_end: Date | string }>(
          `SELECT code, period_start, period_end
           FROM ar_ap_statements
           WHERE direction = $1
             AND own_entity_id = $2
             AND currency = $3
             AND status = 'confirmed'
             AND $4 BETWEEN period_start AND period_end
           LIMIT 1`,
          [input.direction, input.ownEntityId, input.currency, input.effectiveDate],
        )
      ).rows[0]
      if (closedAny) {
        throw new HttpError(
          409,
          `${label}的业务生效日（${input.effectiveDate}）落入已确认关账对账单 ${closedAny.code} 期间，禁止写入已关账期间`,
        )
      }
    }

    // 2. Check legacy confirmed settlement_periods using REAL schema direction ('receivable' | 'payable')
    //    across BOTH linked contracts AND linked executions (covers legacy deal-level periods with NULL legal_contract_id).
    const spCols = await getTableColumns(client, 'public', 'settlement_periods')
    if (spCols.size === 0) return

    const contractIds = [...new Set((input.contractIds ?? []).filter(Boolean))]
    if (contractIds.length > 0) {
      const ph = contractIds.map((_, i) => `$${i + 3}`).join(', ')
      const legacyClosed = (
        await client.query<QueryResultRow & { id: string; period_start: Date | string; period_end: Date | string }>(
          `SELECT id, period_start, period_end
           FROM settlement_periods
           WHERE direction = $1
             AND status = 'confirmed'
             AND $2 BETWEEN period_start AND period_end
             AND legal_contract_id IN (${ph})
           LIMIT 1`,
          [input.direction, input.effectiveDate, ...contractIds],
        )
      ).rows[0]
      if (legacyClosed) {
        throw new HttpError(
          409,
          `${label}的业务生效日（${input.effectiveDate}）落入已确认历史结算期间（${toDateStr(legacyClosed.period_start)} 至 ${toDateStr(legacyClosed.period_end)}），请先重开对应期间`,
        )
      }
    }

    const executionIds = [...new Set((input.executionIds ?? []).filter(Boolean))]
    if (executionIds.length > 0) {
      const slCols = await getTableColumns(client, 'public', 'settlement_lines')
      if (slCols.size > 0) {
        const ph = executionIds.map((_, i) => `$${i + 3}`).join(', ')
        const legacyExecClosed = (
          await client.query<QueryResultRow & { id: string; period_start: Date | string; period_end: Date | string }>(
            `SELECT sp.id, sp.period_start, sp.period_end
             FROM settlement_lines sl
             JOIN settlement_revisions sr ON sr.id = sl.revision_id
             JOIN settlement_periods sp ON sp.id = sr.period_id
             WHERE sp.direction = $1
               AND sp.status = 'confirmed'
               AND $2 BETWEEN sp.period_start AND sp.period_end
               AND sl.execution_id IN (${ph})
             LIMIT 1`,
            [input.direction, input.effectiveDate, ...executionIds],
          )
        ).rows[0]
        if (legacyExecClosed) {
          throw new HttpError(
            409,
            `${label}的业务生效日（${input.effectiveDate}）落入已确认历史结算期间（${toDateStr(legacyExecClosed.period_start)} 至 ${toDateStr(legacyExecClosed.period_end)}），请先重开对应期间`,
          )
        }
      }
    }
  }

  /**
   * P1-1: Resolves all Pacta dispatch_batch_ids corresponding to the given target sources,
   * acquires the shared `pacta:batch-lifecycle:<batchId>` locks BEFORE reading live receipt
   * quantities / valuations / ledger balances, and verifies none of the backing batches were soft-deleted.
   */
  async resolveAndLockPactaBatchesForSources(
    client: ArApQueryable,
    targets: ReadonlyArray<{ sourceType: ArApSourceType; sourceId: string }>,
  ): Promise<void> {
    if (targets.length === 0) return

    // Hard Constraint #3: Always acquire unified canonical source locks (`ar_ap:source:<canonicalKey>`)
    // AND linked Pacta dispatch batch locks deterministically BEFORE reading valuations or ledger balances.
    const resolved = await acquireCanonicalSourceAndBatchLocks(client, targets)

    const batchIdSet = new Set<string>()
    const execIds = [
      ...new Set(
        targets
          .filter((t) => t.sourceType === 'execution_sale' || t.sourceType === 'execution_purchase')
          .map((t) => t.sourceId)
          .filter(Boolean),
      ),
    ]
    const freightIds = [
      ...new Set(
        [
          ...targets.filter((t) => t.sourceType === 'freight_order').map((t) => t.sourceId),
          ...resolved.map((r) => r.legacyFreightOrderId).filter((id): id is string => Boolean(id)),
        ].filter(Boolean),
      ),
    ]
    const costItemIds = [
      ...new Set(resolved.map((r) => r.costItemId).filter((id): id is string => Boolean(id))),
    ]

    if (costItemIds.length > 0) {
      const allocCols = await getTableColumns(client, 'public', 'other_cost_order_allocations')
      if (allocCols.has('dispatch_batch_id')) {
        const ph = costItemIds.map((_, i) => `$${i + 1}`).join(', ')
        const rows = (
          await client.query<QueryResultRow & { dispatch_batch_id: string | null }>(
            `SELECT DISTINCT dispatch_batch_id
             FROM public.other_cost_order_allocations
             WHERE cost_item_id IN (${ph}) AND dispatch_batch_id IS NOT NULL`,
            costItemIds,
          )
        ).rows
        for (const r of rows) {
          if (r.dispatch_batch_id) batchIdSet.add(String(r.dispatch_batch_id))
        }
      }
    }

    if (execIds.length > 0) {
      const pactaLineCols = await getTableColumns(client, 'pacta', 'fulfillment_lines')
      if (pactaLineCols.has('dispatch_batch_id')) {
        const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
        const rows = (
          await client.query<QueryResultRow & { dispatch_batch_id: string | null }>(
            `SELECT fl.dispatch_batch_id
             FROM executions e
             JOIN pacta.fulfillment_lines fl ON fl.id = e.pacta_fulfillment_line_id
             WHERE e.id IN (${ph}) AND fl.dispatch_batch_id IS NOT NULL`,
            execIds,
          )
        ).rows
        for (const r of rows) {
          if (r.dispatch_batch_id) batchIdSet.add(String(r.dispatch_batch_id))
        }
      }
    }

    if (freightIds.length > 0) {
      const pactaVgCols = await getTableColumns(client, 'pacta', 'vehicle_groups')
      if (pactaVgCols.has('dispatch_batch_id')) {
        const ph = freightIds.map((_, i) => `$${i + 1}`).join(', ')
        const rows = (
          await client.query<QueryResultRow & { dispatch_batch_id: string | null }>(
            `SELECT vg.dispatch_batch_id
             FROM freight_orders fo
             JOIN pacta.vehicle_groups vg ON vg.id = fo.pacta_vehicle_group_id
             WHERE fo.id IN (${ph}) AND vg.dispatch_batch_id IS NOT NULL`,
            freightIds,
          )
        ).rows
        for (const r of rows) {
          if (r.dispatch_batch_id) batchIdSet.add(String(r.dispatch_batch_id))
        }
      }
    }

    const batchIds = [...batchIdSet].sort()
    if (batchIds.length === 0) return

    await acquireFulfillmentFinanceLocks(client, batchIds)

    const batchCols = await getTableColumns(client, 'pacta', 'dispatch_batches')
    if (!batchCols.has('deleted_at')) return

    const ph = batchIds.map((_, i) => `$${i + 1}`).join(', ')
    const deletedRows = (
      await client.query<QueryResultRow & { id: string; code: string }>(
        `SELECT id, code FROM pacta.dispatch_batches WHERE id IN (${ph}) AND deleted_at IS NOT NULL`,
        batchIds,
      )
    ).rows
    if (deletedRows.length > 0) {
      throw new HttpError(
        409,
        `关联发运批次 ${deletedRows.map((r) => r.code).join('、')} 已被移入回收站，无法继续财务锁账或核销`,
      )
    }
  }

  private async verifyDirectFolioFileForArAp(
    client: ArApQueryable,
    actor: RicherActor,
    folioFileId: string,
    allowedPurposes: ReadonlyArray<'ar_ap_invoice' | 'ar_ap_payment'>,
  ): Promise<void> {
    const fileRow = (
      await client.query<QueryResultRow & { id: string; asset_purpose: string; owner_auth_user_id: string | null }>(
        `SELECT id, asset_purpose, owner_auth_user_id FROM folio.files WHERE id = $1`,
        [folioFileId],
      )
    ).rows[0]
    if (!fileRow) {
      throw new HttpError(404, '关联的票据/水单原件不存在')
    }
    if (!allowedPurposes.includes(fileRow.asset_purpose as 'ar_ap_invoice' | 'ar_ap_payment')) {
      throw new HttpError(403, '仅允许绑定专用的应收应付票据/水单原件，禁止挂接通用附件或越权文件')
    }
    if (!hasRicherGlobalScope(actor)) {
      if (!fileRow.owner_auth_user_id || !isOwnerVisibleToActor(fileRow.owner_auth_user_id, actor)) {
        throw new HttpError(403, '无权绑定不属于当前账号数据范围的原件文件')
      }
    }
    // Never allow a direct Richer posting to hijack a file owned by a Pacta submission
    const pactaSubCols = await getTableColumns(client, 'pacta', 'invoice_submissions')
    if (pactaSubCols.has('folio_file_id')) {
      const subRef = await client.query(
        `SELECT 1 FROM pacta.invoice_submissions WHERE folio_file_id = $1 LIMIT 1`,
        [folioFileId],
      )
      if (subRef.rowCount) {
        throw new HttpError(403, '该原件属于 Pacta 发票投递单，请通过对应投递单核验入账')
      }
    }
  }

  /**
   * Computes authoritative ledger state for all matching sources as of optional `asOfDate`.
   * Single calculation source powering Richer overview, API responses, validation caps,
   * and Pacta zero-amount micro-status projections (P0-2, P0-3, 2A).
   */
  async computeSourceLedgerMap(
    client: ArApQueryable,
    filter: {
      direction?: ArApDirection
      sourceType?: ArApSourceType
      sourceIds?: string[]
      ownEntityId?: string
      partyId?: string
      currency?: ArApCurrency
      asOfDate?: string | null
    } = {},
  ): Promise<Map<string, SourceLedgerRow>> {
    const valuations = await loadBillableSourceValuations(client, {
      direction: filter.direction,
      sourceType: filter.sourceType,
      sourceIds: filter.sourceIds,
      ownEntityId: filter.ownEntityId,
      partyId: filter.partyId,
      currency: filter.currency,
    })

    const map = new Map<string, SourceLedgerRow>()
    if (valuations.length === 0) return map

    const asOfDate = filter.asOfDate ?? null

    // Hard Constraint #3: Map historical `freight_order` credentials onto their migrated canonical
    // `other_cost_item` identity during ledger aggregation WITHOUT mutating historical rows.
    const { freightIdToCostItemId } = await loadLegacyFreightAliasMap(client)
    const canonicalSk = (st: string, sid: string): string => {
      if (st === 'freight_order') {
        const mapped = freightIdToCostItemId.get(sid)
        if (mapped) return sourceKey('other_cost_item', mapped)
      }
      return sourceKey(st, sid)
    }

    // 1. Active statement lines
    const stmtLines = (
      await client.query<
        QueryResultRow & {
          id: string
          statement_id: string
          statement_code: string
          statement_status: string
          source_type: string
          source_id: string
          confirmed_line_amount: string
        }
      >(
        `SELECT sl.id, sl.statement_id, s.code AS statement_code, s.status AS statement_status,
                sl.source_type, sl.source_id, sl.confirmed_line_amount
         FROM ar_ap_statement_lines sl
         JOIN ar_ap_statements s ON s.id = sl.statement_id
         WHERE sl.is_active_head = true AND s.status <> 'voided'`,
      )
    ).rows
    const stmtLineBySource = new Map<string, (typeof stmtLines)[number]>()
    for (const row of stmtLines) {
      stmtLineBySource.set(canonicalSk(row.source_type, row.source_id), row)
    }

    // 2. Active invoice allocations (normal positive + red_credit negative)
    const invAllocs = (
      await client.query<
        QueryResultRow & {
          id: string
          invoice_id: string
          invoice_nature: InvoiceNature
          original_invoice_id: string | null
          issue_date: Date | string | null
          source_type: string | null
          source_id: string | null
          allocated_amount: string
        }
      >(
        `SELECT a.id, a.invoice_id, i.invoice_nature, i.original_invoice_id, i.issue_date,
                a.source_type, a.source_id, a.allocated_amount
         FROM ar_ap_invoice_allocations a
         JOIN ar_ap_invoices i ON i.id = a.invoice_id
         WHERE a.is_active = true AND i.status <> 'voided' AND a.source_type IS NOT NULL AND a.source_id IS NOT NULL`,
      )
    ).rows

    const netInvoicedBySource = new Map<string, bigint>()
    const invoiceSourcesMap = new Map<string, Map<string, bigint>>()
    const redByOrigInvAndSource = new Map<string, bigint>()
    for (const a of invAllocs) {
      const issueStr = toDateStr(a.issue_date)
      if (asOfDate && issueStr && issueStr > asOfDate) continue
      const sk = canonicalSk(a.source_type!, a.source_id!)
      const amt = roundToMoney(parseMoney(a.allocated_amount)).units
      netInvoicedBySource.set(sk, (netInvoicedBySource.get(sk) ?? 0n) + amt)

      if (a.invoice_nature === 'normal' && amt > 0n) {
        let invMap = invoiceSourcesMap.get(a.invoice_id)
        if (!invMap) {
          invMap = new Map()
          invoiceSourcesMap.set(a.invoice_id, invMap)
        }
        invMap.set(sk, (invMap.get(sk) ?? 0n) + amt)
      } else if (a.invoice_nature === 'red_credit' && a.original_invoice_id && amt < 0n) {
        const key = `${a.original_invoice_id}::${sk}`
        redByOrigInvAndSource.set(key, (redByOrigInvAndSource.get(key) ?? 0n) + (-amt))
      }
    }

    // 3. Payment allocations respecting `asOfDate` & `reverse_effective_date` (P0: next-month reversal NEVER alters prior-month cutoff balance!)
    const payAllocRows = asOfDate
      ? (
          await client.query<
            QueryResultRow & {
              id: string
              payment_id: string
              payment_kind: PaymentKind
              target_kind: string
              entry_kind: string
              invoice_id: string | null
              statement_id: string | null
              source_type: string | null
              source_id: string | null
              transferred_to_allocation_id: string | null
              explicit_source_breakdown: ExplicitSourceBreakdownItem[] | null
              allocated_amount: string
              effective_date: Date | string
            }
          >(
            `SELECT pa.id, pa.payment_id, p.payment_kind, pa.target_kind, pa.entry_kind,
                    pa.invoice_id, pa.statement_id, pa.source_type, pa.source_id,
                    pa.transferred_to_allocation_id, pa.explicit_source_breakdown,
                    pa.allocated_amount, pa.effective_date
             FROM ar_ap_payment_allocations pa
             JOIN ar_ap_payments p ON p.id = pa.payment_id
             LEFT JOIN ar_ap_import_batches ib ON ib.id = pa.opening_batch_id
             WHERE pa.effective_date <= $1
               AND (ib.id IS NULL OR ib.status <> 'reverted')
               AND (
                 (pa.is_active = true AND p.status <> 'voided')
                 OR (pa.is_active = false AND pa.reverse_effective_date IS NOT NULL AND pa.reverse_effective_date > $1)
               )`,
            [asOfDate],
          )
        ).rows
      : (
          await client.query<
            QueryResultRow & {
              id: string
              payment_id: string
              payment_kind: PaymentKind
              target_kind: string
              entry_kind: string
              invoice_id: string | null
              statement_id: string | null
              source_type: string | null
              source_id: string | null
              transferred_to_allocation_id: string | null
              explicit_source_breakdown: ExplicitSourceBreakdownItem[] | null
              allocated_amount: string
              effective_date: Date | string
            }
          >(
            `SELECT pa.id, pa.payment_id, p.payment_kind, pa.target_kind, pa.entry_kind,
                    pa.invoice_id, pa.statement_id, pa.source_type, pa.source_id,
                    pa.transferred_to_allocation_id, pa.explicit_source_breakdown,
                    pa.allocated_amount, pa.effective_date
             FROM ar_ap_payment_allocations pa
             JOIN ar_ap_payments p ON p.id = pa.payment_id
             WHERE pa.is_active = true AND p.status <> 'voided'`,
          )
        ).rows

    const activePayAllocIds = new Set(payAllocRows.map((r) => String(r.id)))

    const directSettledBySource = new Map<string, bigint>()
    const invoiceSettledBySource = new Map<string, bigint>()
    const refundedBySource = new Map<string, bigint>()
    const linkedPartialBySource = new Set<string>()

    // Track per-(invoice, source) explicit payment totals so separate invoices on the SAME order
    // NEVER subtract each other's settled amounts when computing within-invoice weights!
    const invoiceImplicitPaid = new Map<string, bigint>()
    const invoiceExplicitPaid = new Map<string, bigint>()
    const explicitPaidByInvAndSource = new Map<string, bigint>()

    for (const pa of payAllocRows) {
      const amtUnits = roundToMoney(parseMoney(pa.allocated_amount)).units

      if (pa.target_kind === 'source_direct') {
        // Skip only if the transferred target invoice allocation is also effective as of this view
        if (pa.transferred_to_allocation_id && activePayAllocIds.has(String(pa.transferred_to_allocation_id))) {
          continue
        }
        if (pa.source_type && pa.source_id) {
          const sk = canonicalSk(pa.source_type, pa.source_id)
          directSettledBySource.set(sk, (directSettledBySource.get(sk) ?? 0n) + amtUnits)
        }
      } else if (pa.target_kind === 'statement_direct') {
        if (pa.transferred_to_allocation_id && activePayAllocIds.has(String(pa.transferred_to_allocation_id))) {
          continue
        }
        if (pa.explicit_source_breakdown && Array.isArray(pa.explicit_source_breakdown)) {
          for (const item of pa.explicit_source_breakdown) {
            const sk = canonicalSk(item.sourceType, item.sourceId)
            const u = roundToMoney(parseMoney(item.amount)).units
            directSettledBySource.set(sk, (directSettledBySource.get(sk) ?? 0n) + u)
          }
        }
      } else if (pa.target_kind === 'invoice' && pa.invoice_id) {
        if (pa.explicit_source_breakdown && Array.isArray(pa.explicit_source_breakdown) && pa.explicit_source_breakdown.length > 0) {
          invoiceExplicitPaid.set(pa.invoice_id, (invoiceExplicitPaid.get(pa.invoice_id) ?? 0n) + amtUnits)
          for (const item of pa.explicit_source_breakdown) {
            const sk = canonicalSk(item.sourceType, item.sourceId)
            const u = roundToMoney(parseMoney(item.amount)).units
            const invSrcKey = `${pa.invoice_id}::${sk}`
            explicitPaidByInvAndSource.set(invSrcKey, (explicitPaidByInvAndSource.get(invSrcKey) ?? 0n) + u)
            invoiceSettledBySource.set(sk, (invoiceSettledBySource.get(sk) ?? 0n) + u)
          }
        } else {
          invoiceImplicitPaid.set(pa.invoice_id, (invoiceImplicitPaid.get(pa.invoice_id) ?? 0n) + amtUnits)
        }
      } else if (pa.target_kind === 'payment_refund') {
        if (pa.explicit_source_breakdown && Array.isArray(pa.explicit_source_breakdown)) {
          for (const item of pa.explicit_source_breakdown) {
            const sk = canonicalSk(item.sourceType, item.sourceId)
            const u = roundToMoney(parseMoney(item.amount)).units
            refundedBySource.set(sk, (refundedBySource.get(sk) ?? 0n) + u)
          }
        } else if (pa.source_type && pa.source_id) {
          const sk = canonicalSk(pa.source_type, pa.source_id)
          refundedBySource.set(sk, (refundedBySource.get(sk) ?? 0n) + amtUnits)
        }
      }
    }

    // Distribute implicit invoice payments strictly PER (invoice, source), then roll up into each order (2A)
    for (const [invoiceId, implicitUnits] of invoiceImplicitPaid.entries()) {
      if (implicitUnits <= 0n) continue
      const srcMap = invoiceSourcesMap.get(invoiceId)
      if (!srcMap || srcMap.size === 0) continue

      const entries = [...srcMap.entries()]
        .map(([sk, grossUnits]) => {
          const redUnits = redByOrigInvAndSource.get(`${invoiceId}::${sk}`) ?? 0n
          const netUnits = grossUnits > redUnits ? grossUnits - redUnits : 0n
          return [sk, netUnits] as const
        })
        .filter(([, units]) => units > 0n)
        .sort(([a], [b]) => a.localeCompare(b))
      if (entries.length === 0) continue

      const totalNetAllocUnits = entries.reduce((sum, [, u]) => sum + u, 0n)
      const explicitUnits = invoiceExplicitPaid.get(invoiceId) ?? 0n
      const isFullyCollected = implicitUnits + explicitUnits >= totalNetAllocUnits

      // Remaining unallocated-by-explicit portion STRICTLY WITHIN THIS INVOICE
      const weightRows = entries
        .map(([sk, netAllocUnits]) => {
          const alreadyExplicitOnInv = explicitPaidByInvAndSource.get(`${invoiceId}::${sk}`) ?? 0n
          const remWeight = netAllocUnits > alreadyExplicitOnInv ? netAllocUnits - alreadyExplicitOnInv : 0n
          return { key: sk, weight: roundToMoney(parseMoney((Number(remWeight) / 1_000_000).toFixed(2))) }
        })
        .filter((r) => r.weight.units > 0n)

      if (weightRows.length === 0) continue

      const distributed = allocateSignedMoneyByWeights(
        roundToMoney(parseMoney((Number(implicitUnits) / 1_000_000).toFixed(2))),
        weightRows,
      )
      for (const [sk, amtStr] of distributed.entries()) {
        const u = roundToMoney(parseMoney(amtStr)).units
        invoiceSettledBySource.set(sk, (invoiceSettledBySource.get(sk) ?? 0n) + u)
        // 2A: When multi-order invoice is only partially paid without explicit breakdown, linked sources show partial!
        if (!isFullyCollected) {
          linkedPartialBySource.add(sk)
        }
      }
    }

    for (const val of valuations) {
      const rawSk = sourceKey(val.sourceType, val.sourceId)
      const sk = canonicalSk(val.sourceType, val.sourceId)
      const stmtLine = stmtLineBySource.get(sk) ?? null
      const reconciliationStatus: PactaReconciliationStatus = !stmtLine
        ? 'unreconciled'
        : stmtLine.statement_status === 'confirmed'
          ? 'reconciled'
          : 'reconciling'

      const effectiveBillableAmount = stmtLine
        ? roundToMoney(parseMoney(stmtLine.confirmed_line_amount)).toString(2)
        : val.billableAmount

      const netInvoiced = roundToMoney(
        parseMoney((Number(netInvoicedBySource.get(sk) ?? 0n) / 1_000_000).toFixed(2)),
      ).toString(2)
      const directSettled = roundToMoney(
        parseMoney((Number(directSettledBySource.get(sk) ?? 0n) / 1_000_000).toFixed(2)),
      ).toString(2)
      const invoiceSettled = roundToMoney(
        parseMoney((Number(invoiceSettledBySource.get(sk) ?? 0n) / 1_000_000).toFixed(2)),
      ).toString(2)
      const refunded = roundToMoney(
        parseMoney((Number(refundedBySource.get(sk) ?? 0n) / 1_000_000).toFixed(2)),
      ).toString(2)

      const computed = computeSourceLedgerState({
        effectiveBillableAmount,
        netInvoicedAmount: netInvoiced,
        directSettledAmount: directSettled,
        invoiceSettledAmount: invoiceSettled,
        refundedFromSourceAmount: refunded,
        hasLinkedInvoicePartialSettlement: linkedPartialBySource.has(sk),
        reconciliationStatus,
      })

      map.set(rawSk, {
        valuation: val,
        statementId: stmtLine?.statement_id ?? null,
        statementCode: stmtLine?.statement_code ?? null,
        statementStatus: stmtLine?.statement_status ?? null,
        statementLineId: stmtLine?.id ?? null,
        confirmedLineAmount: stmtLine ? roundToMoney(parseMoney(stmtLine.confirmed_line_amount)).toString(2) : null,
        reconciliationStatus,
        effectiveBillableAmount: computed.effectiveBillableAmount,
        netInvoicedAmount: computed.netInvoicedAmount,
        unbilledAmount: computed.unbilledAmount,
        directSettledAmount: directSettled,
        invoiceSettledAmount: invoiceSettled,
        refundedFromSourceAmount: refunded,
        settledOnSourceAmount: computed.settledOnSourceAmount,
        remainingClaimAmount: computed.remainingClaimAmount,
        invoiceStatus: computed.invoiceStatus,
        settlementStatus: computed.settlementStatus,
        isLocked: computed.isLocked,
      })
    }

    return map
  }

  /**
   * Atomically synchronizes zero-amount micro-status projections into
   * `pacta.order_finance_status_projections` within the caller's PostgreSQL transaction.
   * Uses the exact same ledger calculation as Richer APIs and reports (P0-2, 2A).
   */
  async syncPactaProjectionsForSources(
    client: ArApQueryable,
    targets: ReadonlyArray<{ sourceType: ArApSourceType; sourceId: string }>,
  ): Promise<void> {
    if (targets.length === 0) return
    const projCols = await getTableColumns(client, 'pacta', 'order_finance_status_projections')
    if (projCols.size === 0) return

    const ledgerMap = await this.computeSourceLedgerMap(client)
    const { freightIdToCostItemId } = await loadLegacyFreightAliasMap(client)

    // Collect affected (targetKind, targetId, direction) tuples
    const affectedTuples = new Map<
      string,
      { targetKind: 'fulfillment_line' | 'vehicle_group' | 'other_cost_item'; targetId: string; direction: ArApDirection }
    >()
    for (const t of targets) {
      const mappedCostId = t.sourceType === 'freight_order' ? freightIdToCostItemId.get(t.sourceId) : undefined
      const row =
        ledgerMap.get(sourceKey(t.sourceType, t.sourceId)) ??
        (mappedCostId ? ledgerMap.get(sourceKey('other_cost_item', mappedCostId)) : undefined)
      if (!row) continue
      if (row.valuation.pactaFulfillmentLineId && (t.sourceType === 'execution_sale' || t.sourceType === 'execution_purchase')) {
        const key = `fulfillment_line:${row.valuation.pactaFulfillmentLineId}:${row.valuation.direction}`
        affectedTuples.set(key, {
          targetKind: 'fulfillment_line',
          targetId: row.valuation.pactaFulfillmentLineId,
          direction: row.valuation.direction,
        })
      }
      if (row.valuation.sourceType === 'other_cost_item') {
        const costKey = `other_cost_item:${row.valuation.sourceId}:payable`
        affectedTuples.set(costKey, {
          targetKind: 'other_cost_item',
          targetId: row.valuation.sourceId,
          direction: 'payable',
        })
        if (row.valuation.pactaVehicleGroupId) {
          const vgKey = `vehicle_group:${row.valuation.pactaVehicleGroupId}:payable`
          affectedTuples.set(vgKey, {
            targetKind: 'vehicle_group',
            targetId: row.valuation.pactaVehicleGroupId,
            direction: 'payable',
          })
        }
      } else if (row.valuation.pactaVehicleGroupId && t.sourceType === 'freight_order') {
        const key = `vehicle_group:${row.valuation.pactaVehicleGroupId}:payable`
        affectedTuples.set(key, {
          targetKind: 'vehicle_group',
          targetId: row.valuation.pactaVehicleGroupId,
          direction: 'payable',
        })
      }
    }

    for (const tuple of affectedTuples.values()) {
      // Aggregate all sources sharing the same (targetKind, targetId, direction)
      const siblingRows = [...ledgerMap.values()].filter((r) => {
        if (r.valuation.direction !== tuple.direction) return false
        if (tuple.targetKind === 'fulfillment_line') {
          return (
            r.valuation.pactaFulfillmentLineId === tuple.targetId &&
            (r.valuation.sourceType === 'execution_sale' || r.valuation.sourceType === 'execution_purchase')
          )
        }
        if (tuple.targetKind === 'other_cost_item') {
          return r.valuation.sourceType === 'other_cost_item' && r.valuation.sourceId === tuple.targetId
        }
        return (
          r.valuation.pactaVehicleGroupId === tuple.targetId &&
          (r.valuation.sourceType === 'freight_order' || r.valuation.sourceType === 'other_cost_item')
        )
      })

      if (siblingRows.length === 0) continue

      const recStatus: PactaReconciliationStatus = siblingRows.every((r) => r.reconciliationStatus === 'reconciled')
        ? 'reconciled'
        : siblingRows.some((r) => r.reconciliationStatus !== 'unreconciled')
          ? 'reconciling'
          : 'unreconciled'

      const invStatus: PactaInvoiceMicroStatus = siblingRows.every((r) => r.invoiceStatus === 'invoiced')
        ? 'invoiced'
        : siblingRows.some((r) => r.invoiceStatus !== 'uninvoiced')
          ? 'partially_invoiced'
          : 'uninvoiced'

      // 2A: Strictly settled ONLY when ALL sibling rows have settledStatus === 'settled' (full claim balance == 0)
      const setStatus: PactaSettlementMicroStatus = siblingRows.every((r) => r.settlementStatus === 'settled')
        ? 'settled'
        : siblingRows.some((r) => r.settlementStatus !== 'unsettled')
          ? 'partially_settled'
          : 'unsettled'

      const isLocked = siblingRows.some((r) => r.isLocked)

      await client.query(
        `INSERT INTO pacta.order_finance_status_projections (
           target_kind, target_id, direction, reconciliation_status, invoice_status, settlement_status, is_locked, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (target_kind, target_id, direction) DO UPDATE
           SET reconciliation_status = EXCLUDED.reconciliation_status,
               invoice_status = EXCLUDED.invoice_status,
               settlement_status = EXCLUDED.settlement_status,
               is_locked = EXCLUDED.is_locked,
               updated_at = now()`,
        [tuple.targetKind, tuple.targetId, tuple.direction, recStatus, invStatus, setStatus, isLocked],
      )
    }
  }

  private isSourceVisibleToActor(row: BillableSourceValuation, actor: RicherActor): boolean {
    if (hasRicherGlobalScope(actor)) return true
    if (!row.ownerAuthUserId) return false
    return isOwnerVisibleToActor(row.ownerAuthUserId, actor)
  }

  // =========================================================================
  // 1. Billable Sources & Overview
  // =========================================================================

  async listBillableSources(
    actor: RicherActor,
    filter: {
      direction?: ArApDirection
      ownEntityId?: string
      partyId?: string
      currency?: ArApCurrency
      onlyUnreconciled?: boolean
      onlyPendingValuation?: boolean
      asOfDate?: string | null
    } = {},
  ): Promise<SourceLedgerRow[]> {
    const map = await this.computeSourceLedgerMap(this.pool, {
      direction: filter.direction,
      ownEntityId: filter.ownEntityId,
      partyId: filter.partyId,
      currency: filter.currency,
      asOfDate: filter.asOfDate ?? null,
    })

    return [...map.values()]
      .filter((row) => this.isSourceVisibleToActor(row.valuation, actor))
      .filter((row) => !filter.onlyUnreconciled || row.reconciliationStatus === 'unreconciled')
      .filter((row) => !filter.onlyPendingValuation || row.valuation.valuationStatus !== 'ready')
      .sort((a, b) => (b.valuation.sourceDate ?? '').localeCompare(a.valuation.sourceDate ?? ''))
  }

  async getOverview(
    actor: RicherActor,
    filter: { asOfDate?: string | null; currency?: ArApCurrency } = {},
  ) {
    const asOfDate = filter.asOfDate ? assertDate(filter.asOfDate, 'asOfDate') : todayShanghaiDate()
    const dueSoon7Date = addDays(asOfDate, 7)

    const sources = await this.listBillableSources(actor, {
      currency: filter.currency,
      asOfDate,
    })

    const invoices = await this.listInvoices(actor, { currency: filter.currency, asOfDate })
    const statements = await this.listStatements(actor, { currency: filter.currency })
    const payments = await this.listPayments(actor, { currency: filter.currency, includeOpening: false })

    // Pending Pacta invoice submissions count
    const submissions = await this.listPactaInvoiceSubmissions(actor, { status: 'pending_verification' })

    // Group metrics strictly by currency (never sum across currencies!)
    type CurrencyBucket = {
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
    const bucketUnits = new Map<
      ArApCurrency,
      {
        overdueRec: bigint
        dueSoonRec: bigint
        totalRec: bigint
        overduePay: bigint
        dueSoonPay: bigint
        totalPay: bigint
        advRec: bigint
        advPay: bigint
      }
    >()
    const ensureBucket = (cur: ArApCurrency) => {
      let b = bucketUnits.get(cur)
      if (!b) {
        b = { overdueRec: 0n, dueSoonRec: 0n, totalRec: 0n, overduePay: 0n, dueSoonPay: 0n, totalPay: 0n, advRec: 0n, advPay: 0n }
        bucketUnits.set(cur, b)
      }
      return b
    }

    const reminderItems: Array<{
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
    }> = []

    const sourceByKey = new Map(sources.map((s) => [sourceKey(s.valuation.sourceType, s.valuation.sourceId), s]))
    // Track per-source unsettled claim already accounted for in Level 1 (invoices) & Level 2 (confirmed statements),
    // so partially invoiced orders cleanly split into in-invoice + out-of-invoice balances without double-counting or dropping!
    const coveredUnsettledBySource = new Map<string, bigint>()
    const fmtUnits = (units: bigint) => roundToMoney(parseMoney((Number(units) / 1_000_000).toFixed(2))).toString(2)

    // Level 1 (highest authority): Unsettled live normal invoices
    for (const inv of invoices) {
      if (inv.status === 'voided' || inv.invoiceNature !== 'normal') continue
      const invRem = parseMoney(inv.remainingAmount)
      if (invRem.units <= 0n) continue

      const linkedSourceAllocs = inv.allocations.filter((a) => a.sourceType && a.sourceId)
      let effectiveInvUnsettledUnits = invRem.units

      if (linkedSourceAllocs.length > 0) {
        // Compute each linked source's remaining uncovered claim capacity on this invoice
        const entries: Array<{ sk: string; capUnits: bigint }> = []
        let totalCapUnits = 0n
        for (const a of linkedSourceAllocs) {
          const sk = sourceKey(a.sourceType!, a.sourceId!)
          const allocUnits = maxDecimal(ZERO_DEC, roundToMoney(parseMoney(a.allocatedAmount))).units
          const src = sourceByKey.get(sk)
          if (src && src.remainingClaimAmount !== null) {
            const srcRem = maxDecimal(ZERO_DEC, roundToMoney(parseMoney(src.remainingClaimAmount))).units
            const alreadyCovered = coveredUnsettledBySource.get(sk) ?? 0n
            const srcUncovered = srcRem > alreadyCovered ? srcRem - alreadyCovered : 0n
            const cap = allocUnits < srcUncovered ? allocUnits : srcUncovered
            if (cap > 0n) {
              entries.push({ sk, capUnits: cap })
              totalCapUnits += cap
            }
          } else {
            if (allocUnits > 0n) {
              entries.push({ sk, capUnits: allocUnits })
              totalCapUnits += allocUnits
            }
          }
        }
        effectiveInvUnsettledUnits = invRem.units < totalCapUnits ? invRem.units : totalCapUnits
        if (effectiveInvUnsettledUnits <= 0n) continue

        if (entries.length > 0) {
          const dist = allocateSignedMoneyByWeights(
            roundToMoney(parseMoney(fmtUnits(effectiveInvUnsettledUnits))),
            entries.map((e, idx) => ({
              key: `${idx}::${e.sk}`,
              weight: roundToMoney(parseMoney(fmtUnits(e.capUnits))),
            })),
          )
          for (let idx = 0; idx < entries.length; idx += 1) {
            const e = entries[idx]!
            const shareUnits = roundToMoney(parseMoney(dist.get(`${idx}::${e.sk}`)!)).units
            coveredUnsettledBySource.set(e.sk, (coveredUnsettledBySource.get(e.sk) ?? 0n) + shareUnits)
          }
        }
      }

      const b = ensureBucket(inv.currency)
      const isOverdue = Boolean(inv.dueDate && inv.dueDate < asOfDate)
      const isDueSoon7d = Boolean(inv.dueDate && inv.dueDate >= asOfDate && inv.dueDate <= dueSoon7Date)
      if (inv.direction === 'receivable') {
        b.totalRec += effectiveInvUnsettledUnits
        if (isOverdue) b.overdueRec += effectiveInvUnsettledUnits
        if (isDueSoon7d) b.dueSoonRec += effectiveInvUnsettledUnits
      } else {
        b.totalPay += effectiveInvUnsettledUnits
        if (isOverdue) b.overduePay += effectiveInvUnsettledUnits
        if (isDueSoon7d) b.dueSoonPay += effectiveInvUnsettledUnits
      }
      reminderItems.push({
        authorityLevel: 'invoice',
        id: inv.id,
        code: inv.code,
        direction: inv.direction,
        ownEntityId: inv.ownEntityId,
        partyId: inv.partyId,
        currency: inv.currency,
        dueDate: inv.dueDate,
        remainingAmount: fmtUnits(effectiveInvUnsettledUnits),
        isOverdue,
        isDueSoon7d,
        status: inv.status,
      })
    }

    // Level 2: Confirmed statements' remaining OUT-OF-INVOICE unsettled balance
    for (const st of statements) {
      if (st.status !== 'confirmed' || !st.confirmedGrossAmount) continue
      let stmtOutOfInvoiceUnits = 0n
      for (const l of st.lines) {
        const sk = sourceKey(l.sourceType, l.sourceId)
        const src = sourceByKey.get(sk)
        if (!src || src.remainingClaimAmount === null) continue
        const srcRem = maxDecimal(ZERO_DEC, roundToMoney(parseMoney(src.remainingClaimAmount))).units
        const alreadyCovered = coveredUnsettledBySource.get(sk) ?? 0n
        const uncovered = srcRem > alreadyCovered ? srcRem - alreadyCovered : 0n
        if (uncovered > 0n) {
          stmtOutOfInvoiceUnits += uncovered
          coveredUnsettledBySource.set(sk, alreadyCovered + uncovered)
        }
      }
      if (stmtOutOfInvoiceUnits <= 0n) continue

      const b = ensureBucket(st.currency)
      const isOverdue = Boolean(st.dueDate && st.dueDate < asOfDate)
      const isDueSoon7d = Boolean(st.dueDate && st.dueDate >= asOfDate && st.dueDate <= dueSoon7Date)
      if (st.direction === 'receivable') {
        b.totalRec += stmtOutOfInvoiceUnits
        if (isOverdue) b.overdueRec += stmtOutOfInvoiceUnits
        if (isDueSoon7d) b.dueSoonRec += stmtOutOfInvoiceUnits
      } else {
        b.totalPay += stmtOutOfInvoiceUnits
        if (isOverdue) b.overduePay += stmtOutOfInvoiceUnits
        if (isDueSoon7d) b.dueSoonPay += stmtOutOfInvoiceUnits
      }
      reminderItems.push({
        authorityLevel: 'confirmed_statement',
        id: st.id,
        code: st.code,
        direction: st.direction,
        ownEntityId: st.ownEntityId,
        partyId: st.partyId,
        currency: st.currency,
        dueDate: st.dueDate,
        remainingAmount: fmtUnits(stmtOutOfInvoiceUnits),
        isOverdue,
        isDueSoon7d,
        status: st.status,
      })
    }

    // Level 3: Confirmed-basis unbilled / out-of-invoice source balance (never dropped when partially invoiced!)
    const pendingValuationItems: SourceLedgerRow[] = []
    for (const src of sources) {
      if (src.valuation.valuationStatus !== 'ready') {
        pendingValuationItems.push(src)
        continue
      }
      const sk = sourceKey(src.valuation.sourceType, src.valuation.sourceId)
      if (!src.remainingClaimAmount || !src.valuation.currency || !src.valuation.ownEntityId || !src.valuation.partyId) continue
      const srcRem = maxDecimal(ZERO_DEC, roundToMoney(parseMoney(src.remainingClaimAmount))).units
      const alreadyCovered = coveredUnsettledBySource.get(sk) ?? 0n
      const outOfInvoiceUnits = srcRem > alreadyCovered ? srcRem - alreadyCovered : 0n
      if (outOfInvoiceUnits <= 0n) continue

      const b = ensureBucket(src.valuation.currency)
      const isOverdue = Boolean(src.valuation.dueDate && src.valuation.dueDate < asOfDate)
      const isDueSoon7d = Boolean(src.valuation.dueDate && src.valuation.dueDate >= asOfDate && src.valuation.dueDate <= dueSoon7Date)
      if (src.valuation.direction === 'receivable') {
        b.totalRec += outOfInvoiceUnits
        if (isOverdue) b.overdueRec += outOfInvoiceUnits
        if (isDueSoon7d) b.dueSoonRec += outOfInvoiceUnits
      } else {
        b.totalPay += outOfInvoiceUnits
        if (isOverdue) b.overduePay += outOfInvoiceUnits
        if (isDueSoon7d) b.dueSoonPay += outOfInvoiceUnits
      }
      reminderItems.push({
        authorityLevel: 'unbilled_source',
        id: src.valuation.sourceId,
        code: src.valuation.reference,
        direction: src.valuation.direction,
        ownEntityId: src.valuation.ownEntityId,
        partyId: src.valuation.partyId,
        currency: src.valuation.currency,
        dueDate: src.valuation.dueDate,
        remainingAmount: fmtUnits(outOfInvoiceUnits),
        isOverdue,
        isDueSoon7d,
        status: src.settlementStatus,
      })
    }

    // Advance pools (unallocated payment balances)
    for (const p of payments) {
      if (p.status === 'voided' || p.paymentKind === 'refund') continue
      const unalloc = parseMoney(p.unallocatedAmount)
      if (unalloc.units <= 0n) continue
      const b = ensureBucket(p.currency)
      if (p.direction === 'receivable') b.advRec += unalloc.units
      else b.advPay += unalloc.units
    }

    const fmt = (units: bigint) => roundToMoney(parseMoney((Number(units) / 1_000_000).toFixed(2))).toString(2)
    const summaryByCurrency: CurrencyBucket[] = [...bucketUnits.entries()].map(([currency, b]) => ({
      currency,
      overdueReceivable: fmt(b.overdueRec),
      dueSoon7dReceivable: fmt(b.dueSoonRec),
      totalUncollectedReceivable: fmt(b.totalRec),
      overduePayable: fmt(b.overduePay),
      dueSoon7dPayable: fmt(b.dueSoonPay),
      totalUnpaidPayable: fmt(b.totalPay),
      receivableAdvancePool: fmt(b.advRec),
      payableAdvancePool: fmt(b.advPay),
    }))

    return {
      asOfDate,
      pendingSubmissionCount: submissions.length,
      summaryByCurrency,
      reminderItems,
      pendingValuationItems,
    }
  }

  // =========================================================================
  // 2. Statements (账期对账单：跨合同打包 / 确认锁账 / 重开 / 作废)
  // =========================================================================

  async listStatements(
    actor: RicherActor,
    filter: { direction?: ArApDirection; status?: string; currency?: ArApCurrency; partyId?: string } = {},
  ) {
    const conds: string[] = []
    const params: unknown[] = []
    if (filter.direction) {
      params.push(filter.direction)
      conds.push(`direction = $${params.length}`)
    }
    if (filter.status) {
      params.push(filter.status)
      conds.push(`status = $${params.length}`)
    }
    if (filter.currency) {
      params.push(filter.currency)
      conds.push(`currency = $${params.length}`)
    }
    if (filter.partyId) {
      params.push(filter.partyId)
      conds.push(`party_id = $${params.length}`)
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
    const rows = (
      await this.pool.query<QueryResultRow>(
        `SELECT * FROM ar_ap_statements ${where} ORDER BY created_at DESC`,
        params,
      )
    ).rows

    const lineRows = (
      await this.pool.query<QueryResultRow>(
        `SELECT sl.*, COALESCE(lc.owner_auth_user_id, td.owner_auth_user_id) AS owner_auth_user_id
         FROM ar_ap_statement_lines sl
         LEFT JOIN legal_contracts lc ON lc.id = sl.legal_contract_id
         LEFT JOIN trade_deals td ON td.id = sl.deal_id
         WHERE sl.revision_number = 0
         ORDER BY sl.created_at ASC`,
      )
    ).rows

    const linesByStmt = new Map<string, typeof lineRows>()
    for (const l of lineRows) {
      const list = linesByStmt.get(String(l.statement_id)) ?? []
      list.push(l)
      linesByStmt.set(String(l.statement_id), list)
    }

    const isGlobal = hasRicherGlobalScope(actor)
    return rows
      .filter((r) => {
        if (isGlobal) return true
        const lines = linesByStmt.get(String(r.id)) ?? []
        if (lines.length === 0) return String(r.created_by_auth_user_id) === actor.authUserId
        return lines.some((l) => l.owner_auth_user_id && isOwnerVisibleToActor(String(l.owner_auth_user_id), actor))
      })
      .map((r) => this.formatStatementRow(r, linesByStmt.get(String(r.id)) ?? []))
  }

  async getStatement(actor: RicherActor, id: string) {
    const row = (await this.pool.query<QueryResultRow>(`SELECT * FROM ar_ap_statements WHERE id = $1`, [id])).rows[0]
    if (!row) throw new HttpError(404, '对账单不存在')
    const lines = (
      await this.pool.query<QueryResultRow>(
        `SELECT sl.*, COALESCE(lc.owner_auth_user_id, td.owner_auth_user_id) AS owner_auth_user_id
         FROM ar_ap_statement_lines sl
         LEFT JOIN legal_contracts lc ON lc.id = sl.legal_contract_id
         LEFT JOIN trade_deals td ON td.id = sl.deal_id
         WHERE sl.statement_id = $1 AND sl.revision_number = 0
         ORDER BY sl.created_at ASC`,
        [id],
      )
    ).rows
    if (!hasRicherGlobalScope(actor)) {
      const visible =
        String(row.created_by_auth_user_id) === actor.authUserId ||
        lines.some((l) => l.owner_auth_user_id && isOwnerVisibleToActor(String(l.owner_auth_user_id), actor))
      if (!visible) throw new HttpError(404, '对账单不存在')
    }
    const revisions = (
      await this.pool.query<QueryResultRow>(
        `SELECT * FROM ar_ap_statement_revisions WHERE statement_id = $1 ORDER BY revision_number DESC`,
        [id],
      )
    ).rows.map((rev) => ({
      id: String(rev.id),
      revisionNumber: Number(rev.revision_number),
      totalConfirmedAmount: roundToMoney(parseMoney(String(rev.total_confirmed_amount))).toString(2),
      reason: String(rev.reason ?? ''),
      confirmedByAuthUserId: String(rev.confirmed_by_auth_user_id),
      confirmedAt: toIso(rev.confirmed_at),
    }))
    return { ...this.formatStatementRow(row, lines), revisions }
  }

  private formatStatementRow(row: QueryResultRow, lines: QueryResultRow[]) {
    return {
      id: String(row.id),
      code: String(row.code),
      direction: row.direction as ArApDirection,
      ownEntityId: String(row.own_entity_id),
      partyId: String(row.party_id),
      customerTitleId: row.customer_title_id ? String(row.customer_title_id) : null,
      currency: row.currency as ArApCurrency,
      periodStart: toDateStr(row.period_start)!,
      periodEnd: toDateStr(row.period_end)!,
      dueDate: toDateStr(row.due_date),
      dueDateBasis: row.due_date_basis ? String(row.due_date_basis) : null,
      status: String(row.status),
      currentRevision: Number(row.current_revision),
      confirmedGrossAmount:
        row.confirmed_gross_amount !== null && row.confirmed_gross_amount !== undefined
          ? roundToMoney(parseMoney(String(row.confirmed_gross_amount))).toString(2)
          : null,
      invoicedAmount: roundToMoney(parseMoney(String(row.invoiced_amount ?? '0'))).toString(2),
      settledAmount: roundToMoney(parseMoney(String(row.settled_amount ?? '0'))).toString(2),
      statementDocumentId: row.statement_document_id ? String(row.statement_document_id) : null,
      notes: String(row.notes ?? ''),
      createdByAuthUserId: String(row.created_by_auth_user_id),
      confirmedByAuthUserId: row.confirmed_by_auth_user_id ? String(row.confirmed_by_auth_user_id) : null,
      confirmedAt: toIso(row.confirmed_at),
      createdAt: toIso(row.created_at)!,
      updatedAt: toIso(row.updated_at)!,
      lines: lines.map((l) => ({
        id: String(l.id),
        sourceType: l.source_type as ArApSourceType,
        sourceId: String(l.source_id),
        legalContractId: l.legal_contract_id ? String(l.legal_contract_id) : null,
        dealId: l.deal_id ? String(l.deal_id) : null,
        settledQuantity: l.settled_quantity != null ? String(l.settled_quantity) : null,
        quantityUnit: l.quantity_unit ? String(l.quantity_unit) : null,
        unitPrice: l.unit_price != null ? String(l.unit_price) : null,
        systemEstimatedAmount: roundToMoney(parseMoney(String(l.system_estimated_amount))).toString(2),
        adjustmentAmount: roundToMoney(parseMoney(String(l.adjustment_amount))).toString(2),
        adjustmentReason: String(l.adjustment_reason ?? ''),
        confirmedLineAmount: roundToMoney(parseMoney(String(l.confirmed_line_amount))).toString(2),
      })),
    }
  }

  async createStatement(actor: RicherActor, input: CreateStatementInput) {
    this.assertManagePermission(actor)
    const direction = assertDirection(input.direction)
    const currency = assertCurrency(input.currency)
    const periodStart = assertDate(input.periodStart, 'periodStart')
    const periodEnd = assertDate(input.periodEnd, 'periodEnd')
    if (periodEnd < periodStart) throw new HttpError(400, '对账结束日期不能早于开始日期')
    const dueDate = input.dueDate ? assertDate(input.dueDate, 'dueDate') : null
    if (!input.lines || input.lines.length === 0) {
      throw new HttpError(400, '对账单至少需要包含一条源单明细')
    }

    const statementId = await this.withTransaction(async (client) => {
      await acquireAdvisoryXactLock(client, `ar_ap:${input.ownEntityId}:${input.partyId}:${currency}`)

      // P1-1: Acquire shared `pacta:batch-lifecycle:<batchId>` locks BEFORE reading live receipt quantities & valuations!
      await this.resolveAndLockPactaBatchesForSources(
        client,
        input.lines.map((l) => ({ sourceType: l.sourceType, sourceId: l.sourceId })),
      )

      const valuations = await loadBillableSourceValuations(client, { direction })
      const valMap = new Map(valuations.map((v) => [sourceKey(v.sourceType, v.sourceId), v]))
      const slCols = await getTableColumns(client, 'public', 'ar_ap_statement_lines')
      const hasCanonicalCol = slCols.has('canonical_source_key')

      const seen = new Set<string>()
      const seenCanonical = new Set<string>()
      const selectedSources: BillableSourceValuation[] = []
      const preparedLines: Array<{
        val: BillableSourceValuation
        canonicalKey: string
        systemAmt: string
        adjAmt: string
        adjReason: string
        confirmedAmt: string
      }> = []

      for (const line of input.lines) {
        const sk = sourceKey(line.sourceType, line.sourceId)
        if (seen.has(sk)) throw new HttpError(400, '同一源单不能在同一对账单中重复添加')
        seen.add(sk)

        const canon = await resolveCanonicalBusinessCostSource(client, line.sourceType, line.sourceId)
        if (seenCanonical.has(canon.canonicalKey)) {
          throw new HttpError(400, '同一笔业务费用（含历史运费别名）不能在同一对账单中重复添加')
        }
        seenCanonical.add(canon.canonicalKey)

        const val =
          valMap.get(sk) ??
          (canon.costItemId ? valMap.get(sourceKey('other_cost_item', canon.costItemId)) : undefined)
        if (!val) throw new HttpError(404, `源单 ${line.sourceType}:${line.sourceId} 不存在或方向不匹配`)
        if (val.ownEntityId !== input.ownEntityId || val.partyId !== input.partyId || val.currency !== currency) {
          throw new HttpError(400, `源单 ${val.reference} 的我方主体、往来主体或币种与对账单不一致`)
        }
        if (val.valuationStatus !== 'ready' || val.billableAmount === null) {
          throw new HttpError(400, `源单 ${val.reference} 尚缺少核算依据（${val.valuationNote ?? val.valuationStatus}），无法进入对账单`)
        }
        // P1-1: Deduplicate legacy settlement_periods vs new ar_ap_statements
        if (val.legacySettlementConflict) {
          throw new HttpError(409, `源单 ${val.reference} 已进入历史结算期间，禁止在新对账单中重复对账`)
        }

        // Hard Constraint #3: Check unified canonical identity + all legacy aliases across active statements
        const aliasConds: string[] = []
        const aliasParams: unknown[] = []
        for (const a of canon.aliasKeys) {
          aliasParams.push(a.sourceType, a.sourceId)
          aliasConds.push(`(source_type = $${aliasParams.length - 1} AND source_id = $${aliasParams.length})`)
        }
        if (hasCanonicalCol) {
          aliasParams.push(canon.canonicalKey)
          aliasConds.push(`canonical_source_key = $${aliasParams.length}`)
        }
        const existingActive = await client.query(
          `SELECT statement_id FROM ar_ap_statement_lines
           WHERE is_active_head = true AND (${aliasConds.join(' OR ')})
           LIMIT 1`,
          aliasParams,
        )
        if (existingActive.rowCount) {
          throw new HttpError(409, `源单 ${val.reference}（或其历史关联运费单）已归属其他活跃对账单，禁止重复对账`)
        }

        const sysDec = roundToMoney(parseMoney(val.billableAmount))
        const adjDec = line.adjustmentAmount ? roundToMoney(parseMoney(line.adjustmentAmount, '调整金额')) : ZERO_DEC
        const adjReason = (line.adjustmentReason ?? '').trim()
        if (adjDec.units !== 0n && !adjReason) {
          throw new HttpError(400, `源单 ${val.reference} 存在调整金额时必须填写调整原因`)
        }
        const confirmedDec = sysDec.add(adjDec)
        selectedSources.push(val)
        preparedLines.push({
          val,
          canonicalKey: canon.canonicalKey,
          systemAmt: sysDec.toString(2),
          adjAmt: adjDec.toString(2),
          adjReason,
          confirmedAmt: confirmedDec.toString(2),
        })
      }

      const id = randomUUID()
      const code = await nextArApCode(client, 'statement')
      await client.query(
        `INSERT INTO ar_ap_statements (
           id, code, direction, own_entity_id, party_id, customer_title_id, currency,
           period_start, period_end, due_date, due_date_basis, status, statement_document_id,
           notes, created_by_auth_user_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft',$12,$13,$14)`,
        [
          id,
          code,
          direction,
          input.ownEntityId,
          input.partyId,
          input.customerTitleId ?? null,
          currency,
          periodStart,
          periodEnd,
          dueDate,
          input.dueDateBasis ?? (dueDate ? 'manual' : null),
          input.statementDocumentId ?? null,
          (input.notes ?? '').trim(),
          actor.authUserId,
        ],
      )

      for (const pl of preparedLines) {
        if (hasCanonicalCol) {
          await client.query(
            `INSERT INTO ar_ap_statement_lines (
               id, statement_id, revision_number, is_active_head, source_type, source_id, canonical_source_key,
               legal_contract_id, deal_id, settled_quantity, quantity_unit, unit_price,
               system_estimated_amount, adjustment_amount, adjustment_reason, confirmed_line_amount
             ) VALUES ($1,$2,0,true,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [
              randomUUID(),
              id,
              pl.val.sourceType,
              pl.val.sourceId,
              pl.canonicalKey,
              pl.val.legalContractId,
              pl.val.dealId,
              pl.val.settledQuantity,
              pl.val.quantityUnit,
              pl.val.unitPrice,
              pl.systemAmt,
              pl.adjAmt,
              pl.adjReason,
              pl.confirmedAmt,
            ],
          )
        } else {
          await client.query(
            `INSERT INTO ar_ap_statement_lines (
               id, statement_id, revision_number, is_active_head, source_type, source_id,
               legal_contract_id, deal_id, settled_quantity, quantity_unit, unit_price,
               system_estimated_amount, adjustment_amount, adjustment_reason, confirmed_line_amount
             ) VALUES ($1,$2,0,true,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [
              randomUUID(),
              id,
              pl.val.sourceType,
              pl.val.sourceId,
              pl.val.legalContractId,
              pl.val.dealId,
              pl.val.settledQuantity,
              pl.val.quantityUnit,
              pl.val.unitPrice,
              pl.systemAmt,
              pl.adjAmt,
              pl.adjReason,
              pl.confirmedAmt,
            ],
          )
        }
      }

      await this.syncPactaProjectionsForSources(
        client,
        selectedSources.map((s) => ({ sourceType: s.sourceType, sourceId: s.sourceId })),
      )
      await this.writeAudit(client, actor, 'ar_ap.statement.created', 'ar_ap_statement', id, code)
      return id
    })

    return this.getStatement(actor, statementId)
  }

  async updateStatement(actor: RicherActor, statementId: string, input: UpdateStatementInput) {
    this.assertManagePermission(actor)
    await this.withTransaction(async (client) => {
      const stmt = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_statements WHERE id = $1 FOR UPDATE`, [statementId])
      ).rows[0]
      if (!stmt) throw new HttpError(404, '对账单不存在')
      if (stmt.status !== 'draft' && stmt.status !== 'reopened') {
        throw new HttpError(409, '仅草稿或已重开的对账单允许修改明细或金额')
      }

      const direction = stmt.direction as ArApDirection
      const currency = stmt.currency as ArApCurrency
      const ownEntityId = String(stmt.own_entity_id)
      const partyId = String(stmt.party_id)
      const nextPeriodStart = input.periodStart ? assertDate(input.periodStart, 'periodStart') : toDateStr(stmt.period_start)!
      const nextPeriodEnd = input.periodEnd ? assertDate(input.periodEnd, 'periodEnd') : toDateStr(stmt.period_end)!
      if (nextPeriodEnd < nextPeriodStart) throw new HttpError(400, '对账结束日期不能早于开始日期')
      const nextDueDate = input.dueDate !== undefined ? (input.dueDate ? assertDate(input.dueDate, 'dueDate') : null) : toDateStr(stmt.due_date)

      await acquireAdvisoryXactLock(client, `ar_ap:${ownEntityId}:${partyId}:${currency}`)

      const existingLines = (
        await client.query<QueryResultRow>(
          `SELECT source_type, source_id FROM ar_ap_statement_lines
           WHERE statement_id = $1 AND revision_number = 0 AND is_active_head = true`,
          [statementId],
        )
      ).rows
      const prevTargets = existingLines.map((l) => ({
        sourceType: l.source_type as ArApSourceType,
        sourceId: String(l.source_id),
      }))
      const nextTargets = input.lines
        ? input.lines.map((l) => ({ sourceType: l.sourceType, sourceId: l.sourceId }))
        : prevTargets
      await this.resolveAndLockPactaBatchesForSources(client, [...prevTargets, ...nextTargets])

      await client.query(
        `UPDATE ar_ap_statements
         SET period_start = $2,
             period_end = $3,
             due_date = $4,
             due_date_basis = COALESCE($5, due_date_basis),
             statement_document_id = CASE WHEN $6::boolean THEN $7 ELSE statement_document_id END,
             notes = COALESCE($8, notes),
             updated_at = now()
         WHERE id = $1`,
        [
          statementId,
          nextPeriodStart,
          nextPeriodEnd,
          nextDueDate,
          input.dueDateBasis ?? null,
          input.statementDocumentId !== undefined,
          input.statementDocumentId ?? null,
          input.notes !== undefined ? input.notes.trim() : null,
        ],
      )

      if (input.lines) {
        if (input.lines.length === 0) throw new HttpError(400, '对账单至少需要包含一条源单明细')
        const valuations = await loadBillableSourceValuations(client, { direction })
        const valMap = new Map(valuations.map((v) => [sourceKey(v.sourceType, v.sourceId), v]))
        const slCols = await getTableColumns(client, 'public', 'ar_ap_statement_lines')
        const hasCanonicalCol = slCols.has('canonical_source_key')

        const seen = new Set<string>()
        const seenCanonical = new Set<string>()
        const preparedLines: Array<{
          sourceType: ArApSourceType
          sourceId: string
          val: BillableSourceValuation
          canonicalKey: string
          systemAmt: string
          adjAmt: string
          adjReason: string
          confirmedAmt: string
        }> = []

        for (const line of input.lines) {
          const sk = sourceKey(line.sourceType, line.sourceId)
          if (seen.has(sk)) throw new HttpError(400, '同一源单不能在同一对账单中重复添加')
          seen.add(sk)
          const canon = await resolveCanonicalBusinessCostSource(client, line.sourceType, line.sourceId)
          if (seenCanonical.has(canon.canonicalKey)) {
            throw new HttpError(400, '同一笔业务费用（含历史运费别名）不能在同一对账单中重复添加')
          }
          seenCanonical.add(canon.canonicalKey)

          const val =
            valMap.get(sk) ??
            valMap.get(canon.canonicalKey) ??
            (canon.costItemId ? valMap.get(sourceKey('other_cost_item', canon.costItemId)) : undefined)
          if (!val) throw new HttpError(404, `源单 ${line.sourceType}:${line.sourceId} 不存在或方向不匹配`)
          if (val.ownEntityId !== ownEntityId || val.partyId !== partyId || val.currency !== currency) {
            throw new HttpError(400, `源单 ${val.reference} 的我方主体、往来主体或币种与对账单不一致`)
          }
          if (val.valuationStatus !== 'ready' || val.billableAmount === null) {
            throw new HttpError(400, `源单 ${val.reference} 尚缺少核算依据（${val.valuationNote ?? val.valuationStatus}），无法进入对账单`)
          }
          if (val.legacySettlementConflict) {
            throw new HttpError(409, `源单 ${val.reference} 已进入历史结算期间，禁止在新对账单中重复对账`)
          }

          const aliasConds: string[] = []
          const aliasParams: unknown[] = [statementId]
          for (const a of canon.aliasKeys) {
            aliasParams.push(a.sourceType, a.sourceId)
            aliasConds.push(`(source_type = $${aliasParams.length - 1} AND source_id = $${aliasParams.length})`)
          }
          if (hasCanonicalCol) {
            aliasParams.push(canon.canonicalKey)
            aliasConds.push(`canonical_source_key = $${aliasParams.length}`)
          }
          const existingOther = await client.query(
            `SELECT statement_id FROM ar_ap_statement_lines
             WHERE statement_id <> $1 AND is_active_head = true AND (${aliasConds.join(' OR ')})
             LIMIT 1`,
            aliasParams,
          )
          if (existingOther.rowCount) {
            throw new HttpError(409, `源单 ${val.reference}（或其历史关联运费单）已归属其他活跃对账单，禁止重复对账`)
          }

          const sysDec = roundToMoney(parseMoney(val.billableAmount))
          const adjDec = line.adjustmentAmount ? roundToMoney(parseMoney(line.adjustmentAmount, '调整金额')) : ZERO_DEC
          const adjReason = (line.adjustmentReason ?? '').trim()
          if (adjDec.units !== 0n && !adjReason) {
            throw new HttpError(400, `源单 ${val.reference} 存在调整金额时必须填写调整原因`)
          }
          const confirmedDec = sysDec.add(adjDec)
          preparedLines.push({
            sourceType: line.sourceType,
            sourceId: line.sourceId,
            val,
            canonicalKey: canon.canonicalKey,
            systemAmt: sysDec.toString(2),
            adjAmt: adjDec.toString(2),
            adjReason,
            confirmedAmt: confirmedDec.toString(2),
          })
        }

        await client.query(
          `DELETE FROM ar_ap_statement_lines WHERE statement_id = $1 AND revision_number = 0 AND is_active_head = true`,
          [statementId],
        )
        for (const pl of preparedLines) {
          if (hasCanonicalCol) {
            await client.query(
              `INSERT INTO ar_ap_statement_lines (
                 id, statement_id, revision_number, is_active_head, source_type, source_id, canonical_source_key,
                 legal_contract_id, deal_id, settled_quantity, quantity_unit, unit_price,
                 system_estimated_amount, adjustment_amount, adjustment_reason, confirmed_line_amount
               ) VALUES ($1,$2,0,true,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
              [
                randomUUID(),
                statementId,
                pl.sourceType,
                pl.sourceId,
                pl.canonicalKey,
                pl.val.legalContractId,
                pl.val.dealId,
                pl.val.settledQuantity,
                pl.val.quantityUnit,
                pl.val.unitPrice,
                pl.systemAmt,
                pl.adjAmt,
                pl.adjReason,
                pl.confirmedAmt,
              ],
            )
          } else {
            await client.query(
              `INSERT INTO ar_ap_statement_lines (
                 id, statement_id, revision_number, is_active_head, source_type, source_id,
                 legal_contract_id, deal_id, settled_quantity, quantity_unit, unit_price,
                 system_estimated_amount, adjustment_amount, adjustment_reason, confirmed_line_amount
               ) VALUES ($1,$2,0,true,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
              [
                randomUUID(),
                statementId,
                pl.sourceType,
                pl.sourceId,
                pl.val.legalContractId,
                pl.val.dealId,
                pl.val.settledQuantity,
                pl.val.quantityUnit,
                pl.val.unitPrice,
                pl.systemAmt,
                pl.adjAmt,
                pl.adjReason,
                pl.confirmedAmt,
              ],
            )
          }
        }
        await this.syncPactaProjectionsForSources(client, [
          ...prevTargets,
          ...preparedLines.map((p) => ({ sourceType: p.val.sourceType, sourceId: p.val.sourceId })),
        ])
      }
      await this.writeAudit(client, actor, 'ar_ap.statement.updated', 'ar_ap_statement', statementId)
    })
    return this.getStatement(actor, statementId)
  }

  async submitStatementReview(actor: RicherActor, statementId: string) {
    this.assertManagePermission(actor)
    await this.withTransaction(async (client) => {
      const stmt = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_statements WHERE id = $1 FOR UPDATE`, [statementId])
      ).rows[0]
      if (!stmt) throw new HttpError(404, '对账单不存在')
      if (stmt.status !== 'draft' && stmt.status !== 'reopened') {
        throw new HttpError(409, '仅草稿或已重开的对账单可提交核对')
      }
      await client.query(`UPDATE ar_ap_statements SET status = 'under_review', updated_at = now() WHERE id = $1`, [
        statementId,
      ])
      await this.writeAudit(client, actor, 'ar_ap.statement.under_review', 'ar_ap_statement', statementId)
    })
    return this.getStatement(actor, statementId)
  }

  async confirmStatement(
    actor: RicherActor,
    statementId: string,
    input: { idempotencyKey: string; reason?: string },
  ) {
    this.assertManagePermission(actor)
    await this.withTransaction(async (client) => {
      await this.runIdempotent(
        client,
        `statement:confirm:${statementId}`,
        input.idempotencyKey,
        actor,
        { statementId, reason: input.reason ?? '' },
        async () => {
          const stmt = (
            await client.query<QueryResultRow>(`SELECT * FROM ar_ap_statements WHERE id = $1 FOR UPDATE`, [statementId])
          ).rows[0]
          if (!stmt) throw new HttpError(404, '对账单不存在')
          if (stmt.status !== 'draft' && stmt.status !== 'under_review' && stmt.status !== 'reopened') {
            throw new HttpError(409, '当前状态的对账单不允许确认锁账')
          }

          await acquireAdvisoryXactLock(
            client,
            `ar_ap:${stmt.own_entity_id}:${stmt.party_id}:${stmt.currency}`,
          )

          const lines = (
            await client.query<QueryResultRow>(
              `SELECT * FROM ar_ap_statement_lines WHERE statement_id = $1 AND revision_number = 0 AND is_active_head = true`,
              [statementId],
            )
          ).rows
          if (lines.length === 0) throw new HttpError(400, '对账单无明细行，不能确认')

          const contractIds = lines.map((l) => l.legal_contract_id).filter((id): id is string => Boolean(id))
          const executionIds = lines
            .filter((l) => l.source_type === 'execution_sale' || l.source_type === 'execution_purchase')
            .map((l) => String(l.source_id))
          await this.assertBusinessDateNotInClosedPeriod(client, {
            effectiveDate: toDateStr(stmt.period_end)!,
            direction: stmt.direction as ArApDirection,
            ownEntityId: String(stmt.own_entity_id),
            partyId: String(stmt.party_id),
            currency: stmt.currency as ArApCurrency,
            contractIds,
            executionIds,
            excludeStatementId: statementId,
            actionLabel: '对账单确认',
          })

          // P1-1: Acquire shared `pacta:batch-lifecycle:<batchId>` locks BEFORE re-reading live receipt & valuations!
          await this.resolveAndLockPactaBatchesForSources(
            client,
            lines.map((l) => ({ sourceType: l.source_type as ArApSourceType, sourceId: String(l.source_id) })),
          )

          const valuations = await loadBillableSourceValuations(client, { direction: stmt.direction as ArApDirection })
          const valMap = new Map<string, BillableSourceValuation>()
          for (const v of valuations) {
            valMap.set(sourceKey(v.sourceType, v.sourceId), v)
            if (v.legacyFreightOrderId) {
              valMap.set(sourceKey('freight_order', v.legacyFreightOrderId), v)
            }
          }
          const slCols = await getTableColumns(client, 'public', 'ar_ap_statement_lines')
          const hasCanonicalCol = slCols.has('canonical_source_key')
          const linkedVals: BillableSourceValuation[] = []
          const canonicalKeyByLineId = new Map<string, string>()
          let totalGross = ZERO_DEC

          for (const l of lines) {
            // Hard Constraint #3: Resolve live valuation via unified canonical identity while preserving legacy source_type/source_id keys!
            const canon = await resolveCanonicalBusinessCostSource(client, String(l.source_type), String(l.source_id))
            canonicalKeyByLineId.set(String(l.id), canon.canonicalKey)
            const val =
              valMap.get(sourceKey(String(l.source_type), String(l.source_id))) ??
              valMap.get(canon.canonicalKey) ??
              (canon.costItemId ? valMap.get(sourceKey('other_cost_item', canon.costItemId)) : undefined)
            if (!val) throw new HttpError(409, `源单 ${l.source_type}:${l.source_id} 已失效，请重核对账单`)
            if (val.valuationStatus !== 'ready' || val.billableAmount === null) {
              throw new HttpError(409, `源单 ${val.reference} 最新核算状态为 ${val.valuationStatus}，请刷新对账单后重新确认`)
            }
            if (val.legacySettlementConflict) {
              throw new HttpError(409, `源单 ${val.reference} 已进入历史结算期间，禁止重复锁账`)
            }
            // P1-1: Detect concurrent receipt/price change committed under Pacta batch lock before our lock acquisition
            const liveBillable = roundToMoney(parseMoney(val.billableAmount))
            const draftEstimated = roundToMoney(parseMoney(String(l.system_estimated_amount)))
            if (liveBillable.units !== draftEstimated.units) {
              throw new HttpError(
                409,
                `源单 ${val.reference} 的最新实收/应结金额已变更（原 ${draftEstimated.toString(2)}，最新 ${liveBillable.toString(2)}），请刷新对账单后重新确认`,
              )
            }
            linkedVals.push(val)
            totalGross = totalGross.add(roundToMoney(parseMoney(String(l.confirmed_line_amount))))
          }

          if (totalGross.units < 0n) {
            throw new HttpError(400, '对账单确认总额不能为负数')
          }

          const nextRevision = Number(stmt.current_revision) + 1
          await client.query(
            `INSERT INTO ar_ap_statement_revisions (
               id, statement_id, revision_number, total_confirmed_amount, reason, confirmed_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [
              randomUUID(),
              statementId,
              nextRevision,
              totalGross.toString(2),
              (input.reason ?? '').trim(),
              actor.authUserId,
              input.idempotencyKey,
            ],
          )

          // Freeze immutable snapshot lines for this revision (preserving legacy source_type/source_id keys!)
          for (const l of lines) {
            const lineCanonicalKey =
              (typeof l.canonical_source_key === 'string' && l.canonical_source_key) ||
              canonicalKeyByLineId.get(String(l.id)) ||
              sourceKey(String(l.source_type), String(l.source_id))
            if (hasCanonicalCol) {
              if (!l.canonical_source_key || l.canonical_source_key !== lineCanonicalKey) {
                await client.query(
                  `UPDATE ar_ap_statement_lines SET canonical_source_key = $2 WHERE id = $1`,
                  [l.id, lineCanonicalKey],
                )
              }
              await client.query(
                `INSERT INTO ar_ap_statement_lines (
                   id, statement_id, revision_number, is_active_head, source_type, source_id, canonical_source_key,
                   legal_contract_id, deal_id, settled_quantity, quantity_unit, unit_price,
                   system_estimated_amount, adjustment_amount, adjustment_reason, confirmed_line_amount
                 ) VALUES ($1,$2,$3,false,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
                [
                  randomUUID(),
                  statementId,
                  nextRevision,
                  l.source_type,
                  l.source_id,
                  lineCanonicalKey,
                  l.legal_contract_id,
                  l.deal_id,
                  l.settled_quantity,
                  l.quantity_unit,
                  l.unit_price,
                  l.system_estimated_amount,
                  l.adjustment_amount,
                  l.adjustment_reason,
                  l.confirmed_line_amount,
                ],
              )
            } else {
              await client.query(
                `INSERT INTO ar_ap_statement_lines (
                   id, statement_id, revision_number, is_active_head, source_type, source_id,
                   legal_contract_id, deal_id, settled_quantity, quantity_unit, unit_price,
                   system_estimated_amount, adjustment_amount, adjustment_reason, confirmed_line_amount
                 ) VALUES ($1,$2,$3,false,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                [
                  randomUUID(),
                  statementId,
                  nextRevision,
                  l.source_type,
                  l.source_id,
                  l.legal_contract_id,
                  l.deal_id,
                  l.settled_quantity,
                  l.quantity_unit,
                  l.unit_price,
                  l.system_estimated_amount,
                  l.adjustment_amount,
                  l.adjustment_reason,
                  l.confirmed_line_amount,
                ],
              )
            }
          }

          // Hard Constraints #1 & #2: Atomically reconcile linked unified business costs inside THIS confirmation tx
          await reconcileBusinessCostsOnStatementConfirm(client, {
            statementId,
            revisionNumber: nextRevision,
            confirmDate: toDateStr(stmt.period_end) ?? new Date().toISOString().slice(0, 10),
            statementOwnEntityId: String(stmt.own_entity_id),
            statementPartyId: String(stmt.party_id),
            actorAuthUserId: actor.authUserId,
            lines: lines.map((l) => ({
              sourceType: String(l.source_type),
              sourceId: String(l.source_id),
              confirmedLineAmount: String(l.confirmed_line_amount),
            })),
          })

          await client.query(
            `UPDATE ar_ap_statements
             SET status = 'confirmed',
                 current_revision = $2,
                 confirmed_gross_amount = $3,
                 confirmed_by_auth_user_id = $4,
                 confirmed_at = now(),
                 updated_at = now()
             WHERE id = $1`,
            [statementId, nextRevision, totalGross.toString(2), actor.authUserId],
          )

          await this.syncPactaProjectionsForSources(
            client,
            linkedVals.map((v) => ({ sourceType: v.sourceType, sourceId: v.sourceId })),
          )
          await this.writeAudit(client, actor, 'ar_ap.statement.confirmed', 'ar_ap_statement', statementId, `v${nextRevision}`)
          return { statementId, revisionNumber: nextRevision, confirmedGrossAmount: totalGross.toString(2) }
        },
      )
    })
    return this.getStatement(actor, statementId)
  }

  async reopenStatement(actor: RicherActor, statementId: string, reason: string) {
    this.assertManagePermission(actor)
    const cleanReason = reason.trim()
    if (!cleanReason) throw new HttpError(400, '重开对账单必须填写原因')
    await this.withTransaction(async (client) => {
      const stmt = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_statements WHERE id = $1 FOR UPDATE`, [statementId])
      ).rows[0]
      if (!stmt) throw new HttpError(404, '对账单不存在')
      if (stmt.status !== 'confirmed') throw new HttpError(409, '仅已确认的对账单可重开')

      const lines = (
        await client.query<QueryResultRow>(
          `SELECT source_type, source_id FROM ar_ap_statement_lines WHERE statement_id = $1 AND is_active_head = true`,
          [statementId],
        )
      ).rows
      const targets = lines.map((l) => ({ sourceType: l.source_type as ArApSourceType, sourceId: String(l.source_id) }))
      await this.resolveAndLockPactaBatchesForSources(client, targets)

      // Hard Constraint #1: Post exact reversal entries & allocation ledger deltas for this statement revision
      await reverseBusinessCostsOnStatementReopenOrVoid(client, {
        statementId,
        revisionNumber: Number(stmt.current_revision),
        occurredOn: toDateStr(stmt.period_end) ?? new Date().toISOString().slice(0, 10),
        mode: 'reopen',
        actorAuthUserId: actor.authUserId,
        reason: cleanReason,
      })

      await client.query(`UPDATE ar_ap_statements SET status = 'reopened', updated_at = now() WHERE id = $1`, [
        statementId,
      ])

      await this.syncPactaProjectionsForSources(client, targets)
      await this.writeAudit(client, actor, 'ar_ap.statement.reopened', 'ar_ap_statement', statementId, cleanReason)
    })
    return this.getStatement(actor, statementId)
  }

  async voidStatement(actor: RicherActor, statementId: string, reason: string) {
    this.assertManagePermission(actor)
    const cleanReason = reason.trim()
    if (!cleanReason) throw new HttpError(400, '作废对账单必须填写原因')
    await this.withTransaction(async (client) => {
      const stmt = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_statements WHERE id = $1 FOR UPDATE`, [statementId])
      ).rows[0]
      if (!stmt) throw new HttpError(404, '对账单不存在')
      if (stmt.status === 'confirmed') throw new HttpError(409, '已确认的对账单不可直接作废，请先重开')
      if (stmt.status === 'voided') return

      const invRef = await client.query(
        `SELECT 1 FROM ar_ap_invoice_allocations WHERE statement_id = $1 AND is_active = true LIMIT 1`,
        [statementId],
      )
      if (invRef.rowCount) throw new HttpError(409, '该对账单已关联有效发票分摊，不能作废')

      const lines = (
        await client.query<QueryResultRow>(
          `SELECT source_type, source_id FROM ar_ap_statement_lines WHERE statement_id = $1 AND is_active_head = true`,
          [statementId],
        )
      ).rows
      const targets = lines.map((l) => ({ sourceType: l.source_type as ArApSourceType, sourceId: String(l.source_id) }))
      await this.resolveAndLockPactaBatchesForSources(client, targets)

      // Hard Constraint #1: Defense-in-depth reversal of any unreversed business cost confirmation entries on void
      await reverseBusinessCostsOnStatementReopenOrVoid(client, {
        statementId,
        revisionNumber: null,
        occurredOn: toDateStr(stmt.period_end) ?? new Date().toISOString().slice(0, 10),
        mode: 'void',
        actorAuthUserId: actor.authUserId,
        reason: cleanReason,
      })

      await client.query(`UPDATE ar_ap_statement_lines SET is_active_head = false WHERE statement_id = $1`, [statementId])
      await client.query(`UPDATE ar_ap_statements SET status = 'voided', updated_at = now() WHERE id = $1`, [statementId])

      await this.syncPactaProjectionsForSources(client, targets)
      await this.writeAudit(client, actor, 'ar_ap.statement.voided', 'ar_ap_statement', statementId, cleanReason)
    })
    return this.getStatement(actor, statementId)
  }

  // =========================================================================
  // 3. Pacta Invoice Submissions Queue (Richer Finance Verification Side)
  // =========================================================================

  async listPactaInvoiceSubmissions(actor: RicherActor, filter: { status?: string } = {}) {
    // P0-1: Richer verification requires finance permission OR global scope; non-global scopes further narrow by visible owners
    if (!actor.isPlatformAdmin && !hasRicherPermission(actor, 'settlements.manage') && !hasRicherGlobalScope(actor)) {
      throw new HttpError(403, '没有查看待核验发票队列的权限')
    }
    const subCols = await getTableColumns(this.pool, 'pacta', 'invoice_submissions')
    if (subCols.size === 0) return []

    const params: unknown[] = []
    const where = filter.status ? (params.push(filter.status), `WHERE s.status = $1`) : ''
    const rows = (
      await this.pool.query<QueryResultRow>(
        `SELECT s.*, f.file_name, f.mime_type, f.byte_size, f.storage_key
         FROM pacta.invoice_submissions s
         JOIN folio.files f ON f.id = s.folio_file_id
         ${where}
         ORDER BY s.created_at DESC`,
        params,
      )
    ).rows

    const subIds = rows.map((r) => String(r.id))
    const linksBySub = new Map<string, Array<{ linkKind: string; targetId: string }>>()
    if (subIds.length > 0) {
      const ph = subIds.map((_, i) => `$${i + 1}`).join(', ')
      const linkRows = (
        await this.pool.query<QueryResultRow>(
          `SELECT submission_id, link_kind, target_id FROM pacta.invoice_submission_links WHERE submission_id IN (${ph})`,
          subIds,
        )
      ).rows
      for (const l of linkRows) {
        const list = linksBySub.get(String(l.submission_id)) ?? []
        list.push({ linkKind: String(l.link_kind), targetId: String(l.target_id) })
        linksBySub.set(String(l.submission_id), list)
      }
    }

    const isGlobal = hasRicherGlobalScope(actor)
    const filtered: typeof rows = []
    for (const r of rows) {
      if (
        isGlobal ||
        (await this.isSubmissionInRicherObjectScope(
          this.pool,
          actor,
          String(r.id),
          String(r.submitted_by_auth_user_id),
          linksBySub.get(String(r.id)) ?? [],
        ))
      ) {
        filtered.push(r)
      }
    }

    return filtered.map((r) => ({
      id: String(r.id),
      code: String(r.code),
      submissionKind: String(r.submission_kind),
      folioFileId: String(r.folio_file_id),
      fileName: String(r.file_name),
      mimeType: String(r.mime_type),
      byteSize: Number(r.byte_size),
      fileSha256: String(r.file_sha256),
      customerGroupId: r.customer_group_id ? String(r.customer_group_id) : null,
      counterpartyEntityId: r.counterparty_entity_id ? String(r.counterparty_entity_id) : null,
      status: String(r.status),
      submitterNote: String(r.submitter_note ?? ''),
      returnReasonCode: r.return_reason_code ? String(r.return_reason_code) : null,
      previewRecognition: r.preview_recognition ?? null,
      submittedByAuthUserId: String(r.submitted_by_auth_user_id),
      submittedByDisplayName: r.submitted_by_display_name ? String(r.submitted_by_display_name) : null,
      reviewedByAuthUserId: r.reviewed_by_auth_user_id ? String(r.reviewed_by_auth_user_id) : null,
      reviewedAt: toIso(r.reviewed_at),
      createdAt: toIso(r.created_at)!,
      links: linksBySub.get(String(r.id)) ?? [],
    }))
  }

  private async isSubmissionInRicherObjectScope(
    client: ArApQueryable,
    actor: RicherActor,
    _submissionId: string,
    submitterId: string,
    links: Array<{ linkKind: string; targetId: string }>,
  ): Promise<boolean> {
    if (hasRicherGlobalScope(actor)) return true

    // Hard Constraint #6: If linked to `other_cost_item`, EVERY underlying order/contract/deal of that cost
    // MUST belong to actor's visible scope (never allow partial cross-group/cross-owner access to bypass!)
    const costItemIds = links.filter((l) => l.linkKind === 'other_cost_item').map((l) => l.targetId)
    if (costItemIds.length > 0) {
      const ph = costItemIds.map((_, i) => `$${i + 1}`).join(', ')
      const allOwners: Array<string | null> = []

      const directOwners = (
        await client.query<QueryResultRow & { owner_auth_user_id: string | null }>(
          `SELECT COALESCE(td.owner_auth_user_id, lc.owner_auth_user_id) AS owner_auth_user_id
           FROM other_cost_items oci
           LEFT JOIN legal_contracts lc ON lc.id = oci.contract_id
           LEFT JOIN trade_deals td ON td.id = COALESCE(oci.deal_id, lc.deal_id)
           WHERE oci.id IN (${ph}) AND (oci.deal_id IS NOT NULL OR oci.contract_id IS NOT NULL)`,
          costItemIds,
        )
      ).rows
      for (const o of directOwners) allOwners.push(o.owner_auth_user_id ?? null)

      const allocCols = await getTableColumns(client, 'public', 'other_cost_order_allocations')
      if (allocCols.size > 0) {
        const allocOwners = (
          await client.query<QueryResultRow & { owner_auth_user_id: string | null }>(
            `SELECT COALESCE(td.owner_auth_user_id, sc.owner_auth_user_id, pc.owner_auth_user_id) AS owner_auth_user_id
             FROM other_cost_order_allocations oca
             LEFT JOIN executions e ON e.id = oca.legacy_execution_id
             LEFT JOIN trade_deals td ON td.id = e.deal_id
             LEFT JOIN legal_contracts sc ON sc.id = e.sale_contract_id
             LEFT JOIN legal_contracts pc ON pc.id = e.purchase_contract_id
             WHERE oca.cost_item_id IN (${ph})`,
            costItemIds,
          )
        ).rows
        for (const o of allocOwners) allOwners.push(o.owner_auth_user_id ?? null)
      }

      const costContractCols = await getTableColumns(client, 'public', 'other_cost_contracts')
      if (costContractCols.size > 0) {
        const contractOwners = (
          await client.query<QueryResultRow & { owner_auth_user_id: string | null }>(
            `SELECT COALESCE(td.owner_auth_user_id, lc.owner_auth_user_id) AS owner_auth_user_id
             FROM other_cost_contracts occ
             LEFT JOIN legal_contracts lc ON lc.id = occ.legal_contract_id
             LEFT JOIN trade_deals td ON td.id = lc.deal_id
             WHERE occ.cost_item_id IN (${ph})`,
            costItemIds,
          )
        ).rows
        for (const o of contractOwners) allOwners.push(o.owner_auth_user_id ?? null)
      }

      if (allOwners.length > 0 && allOwners.some((owner) => !owner || !isOwnerVisibleToActor(owner, actor))) {
        return false
      }
      if (allOwners.length > 0) return true
    }

    if (isOwnerVisibleToActor(submitterId, actor)) return true
    // Check if any linked folio_contract belongs to actor's visible Richer contracts
    const contractIds = links.filter((l) => l.linkKind === 'folio_contract').map((l) => l.targetId)
    if (contractIds.length > 0) {
      const ph = contractIds.map((_, i) => `$${i + 1}`).join(', ')
      const owners = (
        await client.query<QueryResultRow & { owner_auth_user_id: string | null }>(
          `SELECT COALESCE(lc.owner_auth_user_id, td.owner_auth_user_id) AS owner_auth_user_id
           FROM legal_contracts lc
           LEFT JOIN trade_deals td ON td.id = lc.deal_id
           WHERE lc.folio_contract_id IN (${ph})`,
          contractIds,
        )
      ).rows
      if (owners.some((o) => o.owner_auth_user_id && isOwnerVisibleToActor(o.owner_auth_user_id, actor))) {
        return true
      }
    }
    // Check if any linked fulfillment_line belongs to actor's visible executions/contracts
    const lineIds = links.filter((l) => l.linkKind === 'fulfillment_line').map((l) => l.targetId)
    if (lineIds.length > 0) {
      const ph = lineIds.map((_, i) => `$${i + 1}`).join(', ')
      const owners = (
        await client.query<QueryResultRow & { owner_auth_user_id: string | null }>(
          `SELECT COALESCE(td.owner_auth_user_id, sc.owner_auth_user_id, pc.owner_auth_user_id) AS owner_auth_user_id
           FROM executions e
           LEFT JOIN trade_deals td ON td.id = e.deal_id
           LEFT JOIN legal_contracts sc ON sc.id = e.sale_contract_id
           LEFT JOIN legal_contracts pc ON pc.id = e.purchase_contract_id
           WHERE e.pacta_fulfillment_line_id IN (${ph})`,
          lineIds,
        )
      ).rows
      if (owners.some((o) => o.owner_auth_user_id && isOwnerVisibleToActor(o.owner_auth_user_id, actor))) {
        return true
      }
    }
    // Check dispatch_batch links
    const batchIds = links.filter((l) => l.linkKind === 'dispatch_batch').map((l) => l.targetId)
    if (batchIds.length > 0) {
      const flCols = await getTableColumns(client, 'pacta', 'fulfillment_lines')
      if (flCols.has('dispatch_batch_id')) {
        const ph = batchIds.map((_, i) => `$${i + 1}`).join(', ')
        const owners = (
          await client.query<QueryResultRow & { owner_auth_user_id: string | null }>(
            `SELECT COALESCE(td.owner_auth_user_id, sc.owner_auth_user_id, pc.owner_auth_user_id) AS owner_auth_user_id
             FROM pacta.fulfillment_lines fl
             JOIN executions e ON e.pacta_fulfillment_line_id = fl.id
             LEFT JOIN trade_deals td ON td.id = e.deal_id
             LEFT JOIN legal_contracts sc ON sc.id = e.sale_contract_id
             LEFT JOIN legal_contracts pc ON pc.id = e.purchase_contract_id
             WHERE fl.dispatch_batch_id IN (${ph})`,
            batchIds,
          )
        ).rows
        if (owners.some((o) => o.owner_auth_user_id && isOwnerVisibleToActor(o.owner_auth_user_id, actor))) {
          return true
        }
      }
    }
    // Check vehicle_group links
    const vgIds = links.filter((l) => l.linkKind === 'vehicle_group').map((l) => l.targetId)
    if (vgIds.length > 0) {
      const ph = vgIds.map((_, i) => `$${i + 1}`).join(', ')
      const owners = (
        await client.query<QueryResultRow & { owner_auth_user_id: string | null }>(
          `SELECT COALESCE(td.owner_auth_user_id, sc.owner_auth_user_id, pc.owner_auth_user_id) AS owner_auth_user_id
           FROM executions e
           LEFT JOIN trade_deals td ON td.id = e.deal_id
           LEFT JOIN legal_contracts sc ON sc.id = e.sale_contract_id
           LEFT JOIN legal_contracts pc ON pc.id = e.purchase_contract_id
           WHERE e.pacta_vehicle_group_id IN (${ph})`,
          vgIds,
        )
      ).rows
      if (owners.some((o) => o.owner_auth_user_id && isOwnerVisibleToActor(o.owner_auth_user_id, actor))) {
        return true
      }
    }
    return false
  }

  async getPactaSubmissionFileMeta(actor: RicherActor, submissionId: string) {
    // P0-1: Richer finance verification enforces BOTH finance capability AND object scope
    this.assertManagePermission(actor)
    const row = (
      await this.pool.query<QueryResultRow>(
        `SELECT s.id, s.submitted_by_auth_user_id, f.id AS folio_file_id, f.file_name, f.mime_type, f.storage_key
         FROM pacta.invoice_submissions s
         JOIN folio.files f ON f.id = s.folio_file_id
         WHERE s.id = $1`,
        [submissionId],
      )
    ).rows[0]
    if (!row) throw new HttpError(404, '发票投递单不存在')
    const links = (
      await this.pool.query<QueryResultRow>(
        `SELECT link_kind, target_id FROM pacta.invoice_submission_links WHERE submission_id = $1`,
        [submissionId],
      )
    ).rows.map((l) => ({ linkKind: String(l.link_kind), targetId: String(l.target_id) }))

    if (!(await this.isSubmissionInRicherObjectScope(this.pool, actor, submissionId, String(row.submitted_by_auth_user_id), links))) {
      throw new HttpError(403, '该发票投递单不在当前账号的数据范围内')
    }
    return {
      submissionId: String(row.id),
      folioFileId: String(row.folio_file_id),
      fileName: String(row.file_name),
      mimeType: String(row.mime_type),
      storageKey: String(row.storage_key),
    }
  }

  async returnPactaInvoiceSubmission(
    actor: RicherActor,
    submissionId: string,
    returnReasonCode: InvoiceReturnReasonCode,
  ) {
    this.assertManagePermission(actor)
    // P0-1: Only zero-amount reason codes may be returned to Pacta salespeople!
    if (!isInvoiceReturnReasonCode(returnReasonCode)) {
      throw new HttpError(400, '退回业务员仅允许使用标准无金额原因码')
    }

    await this.withTransaction(async (client) => {
      const sub = (
        await client.query<QueryResultRow>(
          `SELECT * FROM pacta.invoice_submissions WHERE id = $1 FOR UPDATE`,
          [submissionId],
        )
      ).rows[0]
      if (!sub) throw new HttpError(404, '发票投递单不存在')
      if (sub.status !== 'pending_verification') {
        throw new HttpError(409, '仅待核验状态的发票投递单可执行退回')
      }

      const links = (
        await client.query<QueryResultRow>(
          `SELECT link_kind, target_id FROM pacta.invoice_submission_links WHERE submission_id = $1`,
          [submissionId],
        )
      ).rows.map((l) => ({ linkKind: String(l.link_kind), targetId: String(l.target_id) }))
      if (!(await this.isSubmissionInRicherObjectScope(client, actor, submissionId, String(sub.submitted_by_auth_user_id), links))) {
        throw new HttpError(403, '该发票投递单不在当前账号的数据范围内')
      }

      await client.query(
        `UPDATE pacta.invoice_submissions
         SET status = 'returned',
             is_active_submission = false,
             return_reason_code = $2,
             reviewed_by_auth_user_id = $3,
             reviewed_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [submissionId, returnReasonCode, actor.authUserId],
      )
      await this.writeAudit(client, actor, 'ar_ap.pacta_submission.returned', 'pacta_invoice_submission', submissionId, returnReasonCode)
    })

    return { submissionId, status: 'returned' as const, returnReasonCode }
  }

  // =========================================================================
  // 4. Invoices (蓝票 / 红票冲抵 / 多模式分摊 / 预开票下推 / 作废)
  // =========================================================================

  async listInvoices(
    actor: RicherActor,
    filter: {
      direction?: ArApDirection
      status?: string
      currency?: ArApCurrency
      sourceChannel?: string
      partyId?: string
      asOfDate?: string | null
    } = {},
  ) {
    const conds: string[] = []
    const params: unknown[] = []
    if (filter.direction) {
      params.push(filter.direction)
      conds.push(`direction = $${params.length}`)
    }
    if (filter.status) {
      params.push(filter.status)
      conds.push(`status = $${params.length}`)
    }
    if (filter.currency) {
      params.push(filter.currency)
      conds.push(`currency = $${params.length}`)
    }
    if (filter.sourceChannel) {
      params.push(filter.sourceChannel)
      conds.push(`source_channel = $${params.length}`)
    }
    if (filter.partyId) {
      params.push(filter.partyId)
      conds.push(`party_id = $${params.length}`)
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
    const rows = (
      await this.pool.query<QueryResultRow>(`SELECT * FROM ar_ap_invoices ${where} ORDER BY created_at DESC`, params)
    ).rows

    const allocRows = (
      await this.pool.query<QueryResultRow>(
        `SELECT a.*, COALESCE(lc.owner_auth_user_id, td.owner_auth_user_id) AS owner_auth_user_id
         FROM ar_ap_invoice_allocations a
         LEFT JOIN legal_contracts lc ON lc.id = a.legal_contract_id
         LEFT JOIN trade_deals td ON td.id = lc.deal_id
         WHERE a.is_active = true`,
      )
    ).rows
    const allocsByInv = new Map<string, typeof allocRows>()
    for (const a of allocRows) {
      const list = allocsByInv.get(String(a.invoice_id)) ?? []
      list.push(a)
      allocsByInv.set(String(a.invoice_id), list)
    }

    // As-of-date settled amounts & red credits (P0: next-month reversal NEVER alters prior-month cutoff balance!)
    const asOfDate = filter.asOfDate ?? null

    // Active red credit offset sums per original_invoice_id (respecting asOfDate)
    const redOffsetByOrig = new Map<string, bigint>()
    for (const r of rows) {
      if (r.status !== 'voided' && r.invoice_nature === 'red_credit' && r.original_invoice_id && r.total_amount !== null) {
        if (asOfDate && r.issue_date) {
          const iss = toDateStr(r.issue_date)
          if (iss && iss > asOfDate) continue
        }
        const origId = String(r.original_invoice_id)
        const u = absDecimal(roundToMoney(parseMoney(String(r.total_amount)))).units
        redOffsetByOrig.set(origId, (redOffsetByOrig.get(origId) ?? 0n) + u)
      }
    }

    const asOfSettledByInv = new Map<string, bigint>()
    if (asOfDate) {
      const paRows = (
        await this.pool.query<QueryResultRow & { invoice_id: string; target_kind: string; allocated_amount: string }>(
          `SELECT pa.invoice_id, pa.target_kind, pa.allocated_amount
           FROM ar_ap_payment_allocations pa
           JOIN ar_ap_payments p ON p.id = pa.payment_id
           LEFT JOIN ar_ap_import_batches ib ON ib.id = pa.opening_batch_id
           WHERE pa.invoice_id IS NOT NULL
             AND pa.target_kind IN ('invoice', 'payment_refund')
             AND pa.effective_date <= $1
             AND (ib.id IS NULL OR ib.status <> 'reverted')
             AND (
               (pa.is_active = true AND p.status <> 'voided')
               OR (pa.is_active = false AND pa.reverse_effective_date IS NOT NULL AND pa.reverse_effective_date > $1)
             )`,
          [asOfDate],
        )
      ).rows
      for (const pa of paRows) {
        const u = roundToMoney(parseMoney(pa.allocated_amount)).units
        const prev = asOfSettledByInv.get(pa.invoice_id) ?? 0n
        const next = pa.target_kind === 'payment_refund' ? (prev > u ? prev - u : 0n) : prev + u
        asOfSettledByInv.set(pa.invoice_id, next)
      }
    }

    const isGlobal = hasRicherGlobalScope(actor)
    return rows
      .filter((r) => {
        if (asOfDate && r.issue_date) {
          const iss = toDateStr(r.issue_date)
          if (iss && iss > asOfDate) return false
        }
        if (isGlobal) return true
        const allocs = allocsByInv.get(String(r.id)) ?? []
        if (String(r.created_by_auth_user_id) === actor.authUserId) return true
        return allocs.some((a) => a.owner_auth_user_id && isOwnerVisibleToActor(String(a.owner_auth_user_id), actor))
      })
      .map((r) => {
        const id = String(r.id)
        const allocs = allocsByInv.get(id) ?? []
        const redOffsetUnits = redOffsetByOrig.get(id) ?? 0n
        const baseTotalStr =
          r.total_amount !== null && r.total_amount !== undefined
            ? String(r.total_amount)
            : r.imported_allocated_sum !== null && r.imported_allocated_sum !== undefined
              ? String(r.imported_allocated_sum)
              : '0.00'
        const baseTotal = roundToMoney(parseMoney(baseTotalStr))
        const netTotal =
          r.invoice_nature === 'normal'
            ? maxDecimal(ZERO_DEC, baseTotal.subtract(roundToMoney(parseMoney((Number(redOffsetUnits) / 1_000_000).toFixed(2)))))
            : baseTotal
        const settled = asOfDate
          ? roundToMoney(parseMoney((Number(asOfSettledByInv.get(id) ?? 0n) / 1_000_000).toFixed(2)))
          : roundToMoney(parseMoney(String(r.settled_amount ?? '0')))
        const remaining = r.invoice_nature === 'normal' ? maxDecimal(ZERO_DEC, netTotal.subtract(settled)) : ZERO_DEC

        return {
          id,
          code: String(r.code),
          direction: r.direction as ArApDirection,
          invoiceNature: r.invoice_nature as InvoiceNature,
          originalInvoiceId: r.original_invoice_id ? String(r.original_invoice_id) : null,
          invoiceKind: r.invoice_kind as InvoiceKind,
          invoiceCode: r.invoice_code ? String(r.invoice_code) : null,
          invoiceNumber: String(r.invoice_number),
          issueDate: toDateStr(r.issue_date),
          issueDateStatus: String(r.issue_date_status),
          dueDate: toDateStr(r.due_date),
          ownEntityId: String(r.own_entity_id),
          partyId: String(r.party_id),
          customerTitleId: r.customer_title_id ? String(r.customer_title_id) : null,
          currency: r.currency as ArApCurrency,
          taxExclusiveAmount: r.tax_exclusive_amount != null ? roundToMoney(parseMoney(String(r.tax_exclusive_amount))).toString(2) : null,
          taxAmount: r.tax_amount != null ? roundToMoney(parseMoney(String(r.tax_amount))).toString(2) : null,
          taxRate: r.tax_rate != null ? String(r.tax_rate) : null,
          totalAmount: r.total_amount != null ? roundToMoney(parseMoney(String(r.total_amount))).toString(2) : null,
          totalAmountStatus: String(r.total_amount_status),
          importedAllocatedSum:
            r.imported_allocated_sum != null ? roundToMoney(parseMoney(String(r.imported_allocated_sum))).toString(2) : null,
          redCreditedAmount: roundToMoney(parseMoney((Number(redOffsetUnits) / 1_000_000).toFixed(2))).toString(2),
          effectiveNetAmount: netTotal.toString(2),
          allocatedAmount: roundToMoney(parseMoney(String(r.allocated_amount ?? '0'))).toString(2),
          settledAmount: settled.toString(2),
          remainingAmount: remaining.toString(2),
          status: String(r.status),
          sourceChannel: String(r.source_channel),
          pactaSubmissionId: r.pacta_submission_id ? String(r.pacta_submission_id) : null,
          openingBatchId: r.opening_batch_id ? String(r.opening_batch_id) : null,
          folioFileId: r.folio_file_id ? String(r.folio_file_id) : null,
          notes: String(r.notes ?? ''),
          createdByAuthUserId: String(r.created_by_auth_user_id),
          createdAt: toIso(r.created_at)!,
          allocations: allocs.map((a) => ({
            id: String(a.id),
            allocationMode: String(a.allocation_mode),
            statementId: a.statement_id ? String(a.statement_id) : null,
            statementLineId: a.statement_line_id ? String(a.statement_line_id) : null,
            sourceType: a.source_type ? (String(a.source_type) as ArApSourceType) : null,
            sourceId: a.source_id ? String(a.source_id) : null,
            legalContractId: a.legal_contract_id ? String(a.legal_contract_id) : null,
            allocatedAmount: roundToMoney(parseMoney(String(a.allocated_amount))).toString(2),
          })),
        }
      })
  }

  async getInvoice(actor: RicherActor, invoiceId: string) {
    const list = await this.listInvoices(actor)
    const found = list.find((i) => i.id === invoiceId)
    if (!found) throw new HttpError(404, '发票不存在')
    const items = (
      await this.pool.query<QueryResultRow>(
        `SELECT * FROM ar_ap_invoice_items WHERE invoice_id = $1 ORDER BY line_no ASC`,
        [invoiceId],
      )
    ).rows.map((it) => ({
      id: String(it.id),
      lineNo: Number(it.line_no),
      itemName: String(it.item_name),
      specification: it.specification ? String(it.specification) : null,
      unit: it.unit ? String(it.unit) : null,
      quantity: it.quantity != null ? String(it.quantity) : null,
      unitPrice: it.unit_price != null ? String(it.unit_price) : null,
      amount: it.amount != null ? roundToMoney(parseMoney(String(it.amount))).toString(2) : null,
      taxRate: it.tax_rate != null ? String(it.tax_rate) : null,
      taxAmount: it.tax_amount != null ? roundToMoney(parseMoney(String(it.tax_amount))).toString(2) : null,
    }))
    return { ...found, items }
  }

  async getInvoiceFileMeta(actor: RicherActor, invoiceId: string) {
    // Enforce visibility check via getInvoice
    const inv = await this.getInvoice(actor, invoiceId)
    if (!inv.folioFileId) throw new HttpError(404, '该发票未关联附件原件')
    const row = (
      await this.pool.query<QueryResultRow>(
        `SELECT id, file_name, mime_type, storage_key FROM folio.files WHERE id = $1`,
        [inv.folioFileId],
      )
    ).rows[0]
    if (!row) throw new HttpError(404, '发票附件不存在')
    return {
      folioFileId: String(row.id),
      fileName: String(row.file_name),
      mimeType: String(row.mime_type),
      storageKey: String(row.storage_key),
    }
  }

  async createInvoice(actor: RicherActor, input: CreateInvoiceInput) {
    this.assertManagePermission(actor)
    const direction = assertDirection(input.direction)
    const currency = assertCurrency(input.currency)
    const invoiceNature: InvoiceNature = input.invoiceNature ?? 'normal'
    if (invoiceNature !== 'normal' && invoiceNature !== 'red_credit') {
      throw new HttpError(400, 'invoiceNature 必须是 normal 或 red_credit')
    }
    if (!VALID_INVOICE_KINDS.has(input.invoiceKind)) {
      throw new HttpError(400, 'invoiceKind 无效')
    }
    const invoiceNumber = normalizeInvoiceNumber(input.invoiceNumber ?? '')
    if (!invoiceNumber || invoiceNumber.length > 64) {
      throw new HttpError(400, '发票号码不能为空且不超过 64 字符')
    }
    const invoiceCode = normalizeInvoiceCode(input.invoiceCode)
    const issueDate = assertDate(input.issueDate, '开票日期')
    const dueDate = input.dueDate ? assertDate(input.dueDate, '到期日期') : null
    const totalDec = roundToMoney(parseMoney(input.totalAmount, '价税合计'))
    if (invoiceNature === 'normal' && totalDec.units <= 0n) {
      throw new HttpError(400, '蓝字发票价税合计必须大于 0')
    }
    if (invoiceNature === 'red_credit' && totalDec.units >= 0n) {
      throw new HttpError(400, '红字发票价税合计必须为负数')
    }
    if (!input.allocations || input.allocations.length === 0) {
      throw new HttpError(400, '发票必须至少关联一个分摊对象（对账单、订单源单或预开票合同）')
    }

    const createdId = await this.withTransaction(async (client) => {
      const outcome = await this.runIdempotent(
        client,
        'ar_ap:invoice:create',
        input.idempotencyKey,
        actor,
        {
          direction,
          invoiceNature,
          originalInvoiceId: input.originalInvoiceId ?? null,
          invoiceKind: input.invoiceKind,
          invoiceCode,
          invoiceNumber,
          issueDate,
          ownEntityId: input.ownEntityId,
          partyId: input.partyId,
          currency,
          totalAmount: totalDec.toString(2),
          pactaSubmissionId: input.pactaSubmissionId ?? null,
          allocations: input.allocations,
        },
        async () => {
          await acquireAdvisoryXactLock(client, `ar_ap:${input.ownEntityId}:${input.partyId}:${currency}`)

          // Check invoice number uniqueness
          const uniqueKeys = computeInvoiceUniqueKeys({
            isLive: true,
            invoiceKind: input.invoiceKind,
            invoiceCode,
            invoiceNumber,
            partyId: input.partyId,
          })
          if (uniqueKeys.domesticUniqueKey) {
            const dup = await client.query(
              `SELECT code FROM ar_ap_invoices WHERE domestic_unique_key = $1 LIMIT 1`,
              [uniqueKeys.domesticUniqueKey],
            )
            if (dup.rowCount) throw new HttpError(409, `发票号 ${invoiceNumber} 已存在有效入账记录（${dup.rows[0]!.code}）`)
          }
          if (uniqueKeys.overseasUniqueKey) {
            const dup = await client.query(
              `SELECT code FROM ar_ap_invoices WHERE overseas_unique_key = $1 LIMIT 1`,
              [uniqueKeys.overseasUniqueKey],
            )
            if (dup.rowCount) throw new HttpError(409, `该往来主体的商业发票号 ${invoiceNumber} 已存在（${dup.rows[0]!.code}）`)
          }

          // P0-3: Validate red credit invoice against original normal invoice
          let origInvoice: QueryResultRow | null = null
          let origSourceRemainingMap: Map<string, bigint> | null = null
          if (invoiceNature === 'red_credit') {
            if (!input.originalInvoiceId) {
              throw new HttpError(400, '红字冲销发票必须关联原蓝字发票（originalInvoiceId）')
            }
            origInvoice = (
              await client.query<QueryResultRow>(`SELECT * FROM ar_ap_invoices WHERE id = $1 FOR UPDATE`, [
                input.originalInvoiceId,
              ])
            ).rows[0] ?? null
            if (!origInvoice || origInvoice.status === 'voided' || origInvoice.invoice_nature !== 'normal') {
              throw new HttpError(404, '关联的原蓝字发票不存在或已作废')
            }
            if (
              origInvoice.direction !== direction ||
              origInvoice.own_entity_id !== input.ownEntityId ||
              origInvoice.party_id !== input.partyId ||
              origInvoice.currency !== currency
            ) {
              throw new HttpError(409, '红字发票的方向、我方主体、往来主体和币种必须与原蓝字发票完全一致')
            }
            const origTotal = roundToMoney(parseMoney(String(origInvoice.total_amount ?? origInvoice.imported_allocated_sum ?? '0')))
            const alreadyRedRows = (
              await client.query<QueryResultRow & { total_amount: string }>(
                `SELECT total_amount FROM ar_ap_invoices
                 WHERE original_invoice_id = $1 AND invoice_nature = 'red_credit' AND status <> 'voided'`,
                [input.originalInvoiceId],
              )
            ).rows
            const alreadyRedAbs = alreadyRedRows.reduce(
              (sum, r) => sum.add(absDecimal(roundToMoney(parseMoney(r.total_amount)))),
              ZERO_DEC,
            )
            const newRedAbs = absDecimal(totalDec)
            const maxRedAllowed = origTotal.subtract(alreadyRedAbs)
            if (newRedAbs.units > maxRedAllowed.units) {
              throw new HttpError(
                409,
                `红字冲抵金额（${newRedAbs.toString(2)}）超出原蓝字发票剩余可冲抵余额（${maxRedAllowed.toString(2)}）`,
              )
            }
            // Prevent creating negative net-unsettled overhang if original invoice is already settled past post-red net
            const postRedNet = origTotal.subtract(alreadyRedAbs).subtract(newRedAbs)
            const origSettled = roundToMoney(parseMoney(String(origInvoice.settled_amount ?? '0')))
            if (origSettled.units > postRedNet.units) {
              throw new HttpError(
                409,
                `原发票已核销金额（${origSettled.toString(2)}）高于红冲后的净票额（${postRedNet.toString(2)}），请先反核销或登记退款后再开红票`,
              )
            }

            // Build per-source remaining invoiced balance on original invoice
            origSourceRemainingMap = new Map()
            const origAllocs = (
              await client.query<QueryResultRow>(
                `SELECT source_type, source_id, allocated_amount FROM ar_ap_invoice_allocations
                 WHERE invoice_id = $1 AND is_active = true AND source_type IS NOT NULL AND source_id IS NOT NULL`,
                [input.originalInvoiceId],
              )
            ).rows
            for (const a of origAllocs) {
              const sk = sourceKey(String(a.source_type), String(a.source_id))
              origSourceRemainingMap.set(sk, (origSourceRemainingMap.get(sk) ?? 0n) + roundToMoney(parseMoney(String(a.allocated_amount))).units)
            }
            const priorRedAllocs = (
              await client.query<QueryResultRow>(
                `SELECT a.source_type, a.source_id, a.allocated_amount
                 FROM ar_ap_invoice_allocations a
                 JOIN ar_ap_invoices i ON i.id = a.invoice_id
                 WHERE i.original_invoice_id = $1 AND i.invoice_nature = 'red_credit' AND i.status <> 'voided'
                   AND a.is_active = true AND a.source_type IS NOT NULL AND a.source_id IS NOT NULL`,
                [input.originalInvoiceId],
              )
            ).rows
            for (const a of priorRedAllocs) {
              const sk = sourceKey(String(a.source_type), String(a.source_id))
              origSourceRemainingMap.set(sk, (origSourceRemainingMap.get(sk) ?? 0n) + roundToMoney(parseMoney(String(a.allocated_amount))).units)
            }
          }

          // P0-1: Validate Pacta submission object scope inside transaction & lock bound original file ID (never allow override!)
          let effectiveFolioFileId: string | null = null
          let sourceChannel: 'richer_direct' | 'pacta_submission' = input.sourceChannel ?? 'richer_direct'
          if (input.pactaSubmissionId) {
            sourceChannel = 'pacta_submission'
            const sub = (
              await client.query<QueryResultRow>(
                `SELECT * FROM pacta.invoice_submissions WHERE id = $1 FOR UPDATE`,
                [input.pactaSubmissionId],
              )
            ).rows[0]
            if (!sub) throw new HttpError(404, '关联的 Pacta 发票投递单不存在')
            if (sub.status !== 'pending_verification') {
              throw new HttpError(409, '该 Pacta 发票投递单已被处理或撤回，不能重复入账')
            }
            const subLinks = (
              await client.query<QueryResultRow>(
                `SELECT link_kind, target_id FROM pacta.invoice_submission_links WHERE submission_id = $1`,
                [input.pactaSubmissionId],
              )
            ).rows.map((l) => ({ linkKind: String(l.link_kind), targetId: String(l.target_id) }))
            if (
              !(await this.isSubmissionInRicherObjectScope(
                client,
                actor,
                input.pactaSubmissionId,
                String(sub.submitted_by_auth_user_id),
                subLinks,
              ))
            ) {
              throw new HttpError(403, '该发票投递单不在当前账号的数据范围内')
            }
            const boundFileId = String(sub.folio_file_id)
            if (input.folioFileId && input.folioFileId !== boundFileId) {
              throw new HttpError(400, '核验入账 Pacta 发票投递单时必须固定绑定投递原件，禁止外部覆盖原件文件 ID')
            }
            effectiveFolioFileId = boundFileId
          } else if (input.folioFileId) {
            await this.verifyDirectFolioFileForArAp(client, actor, input.folioFileId, ['ar_ap_invoice'])
            effectiveFolioFileId = input.folioFileId
          }

          // P1-1: Pre-collect target sources & acquire shared `pacta:batch-lifecycle:<batchId>` locks BEFORE reading live receipt/valuations/balances!
          const prelockTargets: Array<{ sourceType: ArApSourceType; sourceId: string }> = []
          for (const raw of input.allocations) {
            if (raw.allocationMode === 'statement_line' && raw.statementId && !raw.sourceId) {
              const stLines = (
                await client.query<QueryResultRow>(
                  `SELECT source_type, source_id FROM ar_ap_statement_lines WHERE statement_id = $1 AND is_active_head = true`,
                  [raw.statementId],
                )
              ).rows
              for (const sl of stLines) {
                prelockTargets.push({ sourceType: sl.source_type as ArApSourceType, sourceId: String(sl.source_id) })
              }
            } else if (raw.sourceType && raw.sourceId) {
              prelockTargets.push({ sourceType: raw.sourceType, sourceId: raw.sourceId })
            }
          }
          await this.resolveAndLockPactaBatchesForSources(client, prelockTargets)

          // Recompute authoritative source ledger balances STRICTLY INSIDE the batch lock!
          const ledgerMap = await this.computeSourceLedgerMap(client, { direction })

          // Resolve & validate allocations
          const resolvedAllocs: Array<{
            allocationMode: 'statement_line' | 'direct_source' | 'contract_advance'
            statementId: string | null
            statementLineId: string | null
            sourceType: ArApSourceType | null
            sourceId: string | null
            legalContractId: string | null
            weight: ReturnType<typeof parseMoney>
            explicitAmount: ReturnType<typeof parseMoney> | null
          }> = []

          const contractIdsToCheck: string[] = []
          const executionIdsToCheck: string[] = []
          const affectedVals: BillableSourceValuation[] = []

          for (const raw of input.allocations) {
            if (raw.allocationMode === 'contract_advance') {
              if (!raw.legalContractId) throw new HttpError(400, '预开票模式必须指定合同 ID')
              const lc = (
                await client.query<QueryResultRow>(
                  `SELECT id, direction, own_entity_id, party_id, currency FROM legal_contracts WHERE id = $1`,
                  [raw.legalContractId],
                )
              ).rows[0]
              if (!lc) throw new HttpError(404, '预开票关联合同不存在')
              const expectedLcDir = direction === 'receivable' ? 'sale' : 'purchase'
              if (lc.direction !== expectedLcDir || lc.own_entity_id !== input.ownEntityId || lc.party_id !== input.partyId || lc.currency !== currency) {
                throw new HttpError(409, '预开票关联合同的方向、我方主体、往来主体或币种与发票不一致')
              }
              contractIdsToCheck.push(raw.legalContractId)
              const expAmt = raw.allocatedAmount ? roundToMoney(parseMoney(raw.allocatedAmount, '分摊金额')) : null
              resolvedAllocs.push({
                allocationMode: 'contract_advance',
                statementId: null,
                statementLineId: null,
                sourceType: null,
                sourceId: null,
                legalContractId: raw.legalContractId,
                weight: expAmt ? absDecimal(expAmt) : absDecimal(totalDec),
                explicitAmount: expAmt,
              })
            } else if (raw.allocationMode === 'statement_line' && raw.statementId && !raw.sourceId) {
              // Expand whole statement into its active lines
              const st = (
                await client.query<QueryResultRow>(`SELECT * FROM ar_ap_statements WHERE id = $1 FOR UPDATE`, [raw.statementId])
              ).rows[0]
              if (!st || st.status === 'voided') throw new HttpError(404, '关联对账单不存在或已作废')
              if (st.direction !== direction || st.own_entity_id !== input.ownEntityId || st.party_id !== input.partyId || st.currency !== currency) {
                throw new HttpError(409, '对账单的方向、我方主体、往来主体或币种与发票不一致')
              }
              const stLines = (
                await client.query<QueryResultRow>(
                  `SELECT * FROM ar_ap_statement_lines WHERE statement_id = $1 AND is_active_head = true ORDER BY created_at ASC`,
                  [raw.statementId],
                )
              ).rows
              for (const sl of stLines) {
                const sk = sourceKey(String(sl.source_type), String(sl.source_id))
                const row = ledgerMap.get(sk)
                if (!row) continue
                affectedVals.push(row.valuation)
                if (row.valuation.legalContractId) contractIdsToCheck.push(row.valuation.legalContractId)
                if (row.valuation.sourceType === 'execution_sale' || row.valuation.sourceType === 'execution_purchase') {
                  executionIdsToCheck.push(row.valuation.sourceId)
                }
                const weight =
                  invoiceNature === 'normal'
                    ? maxDecimal(ZERO_DEC, parseMoney(row.unbilledAmount ?? '0'))
                    : origSourceRemainingMap
                      ? roundToMoney(parseMoney((Number(origSourceRemainingMap.get(sk) ?? 0n) / 1_000_000).toFixed(2)))
                      : absDecimal(parseMoney(row.netInvoicedAmount))
                if (weight.units <= 0n) continue
                resolvedAllocs.push({
                  allocationMode: 'statement_line',
                  statementId: String(st.id),
                  statementLineId: String(sl.id),
                  sourceType: row.valuation.sourceType,
                  sourceId: row.valuation.sourceId,
                  legalContractId: row.valuation.legalContractId,
                  weight,
                  explicitAmount: null,
                })
              }
            } else {
              if (!raw.sourceType || !raw.sourceId) {
                throw new HttpError(400, '分摊项缺少 sourceType 或 sourceId')
              }
              const sk = sourceKey(raw.sourceType, raw.sourceId)
              const row = ledgerMap.get(sk)
              if (!row) throw new HttpError(404, `分摊源单 ${sk} 不存在或方向不匹配`)
              if (
                row.valuation.ownEntityId !== input.ownEntityId ||
                row.valuation.partyId !== input.partyId ||
                row.valuation.currency !== currency
              ) {
                throw new HttpError(409, `源单 ${row.valuation.reference} 的我方主体、往来主体或币种与发票不一致`)
              }
              if (row.effectiveBillableAmount === null) {
                throw new HttpError(400, `源单 ${row.valuation.reference} 尚缺少含税应结金额依据，不能开票分摊`)
              }
              affectedVals.push(row.valuation)
              if (row.valuation.legalContractId) contractIdsToCheck.push(row.valuation.legalContractId)
              if (row.valuation.sourceType === 'execution_sale' || row.valuation.sourceType === 'execution_purchase') {
                executionIdsToCheck.push(row.valuation.sourceId)
              }
              const expAmt = raw.allocatedAmount ? roundToMoney(parseMoney(raw.allocatedAmount, '分摊金额')) : null
              const weight =
                invoiceNature === 'normal'
                  ? maxDecimal(ZERO_DEC, parseMoney(row.unbilledAmount ?? '0'))
                  : origSourceRemainingMap
                    ? roundToMoney(parseMoney((Number(origSourceRemainingMap.get(sk) ?? 0n) / 1_000_000).toFixed(2)))
                    : absDecimal(parseMoney(row.netInvoicedAmount))
              resolvedAllocs.push({
                allocationMode: raw.allocationMode,
                statementId: raw.statementId ?? row.statementId,
                statementLineId: raw.statementLineId ?? row.statementLineId,
                sourceType: row.valuation.sourceType,
                sourceId: row.valuation.sourceId,
                legalContractId: raw.legalContractId ?? row.valuation.legalContractId,
                weight: weight.units > 0n ? weight : absDecimal(expAmt ?? ZERO_DEC),
                explicitAmount: expAmt,
              })
            }
          }

          if (resolvedAllocs.length === 0) {
            throw new HttpError(400, '没有可分摊的有效目标源单')
          }

          // P1-1: Validate issueDate not backdated into closed period (including legacy settlement_periods by contract & execution)
          await this.assertBusinessDateNotInClosedPeriod(client, {
            effectiveDate: issueDate,
            direction,
            ownEntityId: input.ownEntityId,
            partyId: input.partyId,
            currency,
            contractIds: contractIdsToCheck,
            executionIds: executionIdsToCheck,
            actionLabel: '发票入账',
          })

          // Compute exact allocation amounts (either explicit or deterministic signed weight allocation)
          const useAuto = input.autoAllocateByWeights || resolvedAllocs.some((a) => a.explicitAmount === null)
          let amountsByIndex: string[] = []
          if (useAuto) {
            const weightRows = resolvedAllocs.map((a, idx) => ({
              key: `${idx}:${a.sourceType ?? 'contract'}:${a.sourceId ?? a.legalContractId}`,
              weight: a.weight,
            }))
            const mapRes = allocateSignedMoneyByWeights(totalDec, weightRows)
            amountsByIndex = weightRows.map((w) => mapRes.get(w.key)!)
          } else {
            amountsByIndex = resolvedAllocs.map((a) => a.explicitAmount!.toString(2))
          }

          // Validate signs, total sum, and per-source cumulative caps
          let sumAllocated = ZERO_DEC
          const localBilledBySource = new Map<string, bigint>()
          for (let i = 0; i < resolvedAllocs.length; i += 1) {
            const item = resolvedAllocs[i]!
            const amtDec = roundToMoney(parseMoney(amountsByIndex[i]!))
            if (invoiceNature === 'normal' && amtDec.units <= 0n) {
              throw new HttpError(400, '蓝字发票分摊金额必须大于 0')
            }
            if (invoiceNature === 'red_credit' && amtDec.units >= 0n) {
              throw new HttpError(400, '红字发票分摊金额必须为负数')
            }
            sumAllocated = sumAllocated.add(amtDec)

            if (item.sourceType && item.sourceId) {
              const sk = sourceKey(item.sourceType, item.sourceId)
              const row = ledgerMap.get(sk)!
              const priorLocal = localBilledBySource.get(sk) ?? 0n
              if (invoiceNature === 'normal') {
                const unbilled = parseMoney(row.unbilledAmount ?? '0')
                if (priorLocal + amtDec.units > unbilled.units) {
                  throw new HttpError(
                    409,
                    `源单 ${row.valuation.reference} 分摊开票额（${amtDec.toString(2)}）超出其未开票余额（${unbilled.toString(2)}）`,
                  )
                }
                localBilledBySource.set(sk, priorLocal + amtDec.units)
              } else if (origSourceRemainingMap) {
                const origRem = origSourceRemainingMap.get(sk) ?? 0n
                if (priorLocal + absDecimal(amtDec).units > origRem) {
                  throw new HttpError(
                    409,
                    `红字发票在源单 ${row.valuation.reference} 上的冲抵额（${absDecimal(amtDec).toString(2)}）超出原蓝字发票该源单剩余可冲抵额`,
                  )
                }
                localBilledBySource.set(sk, priorLocal + absDecimal(amtDec).units)
              }
            }
          }

          if (absDecimal(sumAllocated).units > absDecimal(totalDec).units) {
            throw new HttpError(409, `分摊总额（${sumAllocated.toString(2)}）超出票面价税合计（${totalDec.toString(2)}）`)
          }

          const invoiceId = randomUUID()
          const code = await nextArApCode(client, 'invoice')
          await client.query(
            `INSERT INTO ar_ap_invoices (
               id, code, direction, invoice_nature, original_invoice_id, invoice_kind,
               invoice_code, invoice_number, domestic_unique_key, overseas_unique_key,
               issue_date, issue_date_status, due_date, own_entity_id, party_id, customer_title_id,
               currency, tax_exclusive_amount, tax_amount, tax_rate, total_amount, total_amount_status,
               allocated_amount, settled_amount, status, is_live, source_channel, pacta_submission_id,
               folio_file_id, document_id, recognition_snapshot, notes, idempotency_key, created_by_auth_user_id
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'confirmed',$12,$13,$14,$15,$16,$17,$18,$19,$20,'confirmed',
               $21,'0.00','posted',true,$22,$23,$24,$25,$26::jsonb,$27,$28,$29
             )`,
            [
              invoiceId,
              code,
              direction,
              invoiceNature,
              input.originalInvoiceId ?? null,
              input.invoiceKind,
              invoiceCode,
              invoiceNumber,
              uniqueKeys.domesticUniqueKey,
              uniqueKeys.overseasUniqueKey,
              issueDate,
              dueDate,
              input.ownEntityId,
              input.partyId,
              input.customerTitleId ?? null,
              currency,
              input.taxExclusiveAmount != null ? roundToMoney(parseMoney(input.taxExclusiveAmount)).toString(2) : null,
              input.taxAmount != null ? roundToMoney(parseMoney(input.taxAmount)).toString(2) : null,
              input.taxRate ?? null,
              totalDec.toString(2),
              sumAllocated.toString(2),
              sourceChannel,
              input.pactaSubmissionId ?? null,
              effectiveFolioFileId,
              input.documentId ?? null,
              input.recognitionSnapshot ? JSON.stringify(input.recognitionSnapshot) : null,
              (input.notes ?? '').trim(),
              input.idempotencyKey,
              actor.authUserId,
            ],
          )

          for (let i = 0; i < (input.items ?? []).length; i += 1) {
            const it = input.items![i]!
            await client.query(
              `INSERT INTO ar_ap_invoice_items (
                 id, invoice_id, line_no, item_name, specification, unit, quantity, unit_price, amount, tax_rate, tax_amount
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [
                randomUUID(),
                invoiceId,
                it.lineNo ?? i + 1,
                it.itemName.trim(),
                it.specification ?? null,
                it.unit ?? null,
                it.quantity ?? null,
                it.unitPrice ?? null,
                it.amount != null ? roundToMoney(parseMoney(it.amount)).toString(2) : null,
                it.taxRate ?? null,
                it.taxAmount != null ? roundToMoney(parseMoney(it.taxAmount)).toString(2) : null,
              ],
            )
          }

          const affectedStmtIds = new Set<string>()
          for (let i = 0; i < resolvedAllocs.length; i += 1) {
            const item = resolvedAllocs[i]!
            await client.query(
              `INSERT INTO ar_ap_invoice_allocations (
                 id, invoice_id, allocation_mode, statement_id, statement_line_id,
                 source_type, source_id, legal_contract_id, allocated_amount, is_active, created_by_auth_user_id
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10)`,
              [
                randomUUID(),
                invoiceId,
                item.allocationMode,
                item.statementId,
                item.statementLineId,
                item.sourceType,
                item.sourceId,
                item.legalContractId,
                amountsByIndex[i]!,
                actor.authUserId,
              ],
            )
            if (item.statementId) affectedStmtIds.add(item.statementId)
          }

          // P0-3: Optionally transfer existing direct source payments onto this invoice ONCE (atomic transfer, never double-transferred)
          if (invoiceNature === 'normal' && input.transferExistingDirectPayments) {
            await this.transferDirectPaymentsToInvoiceOnce(client, actor, invoiceId, resolvedAllocs, amountsByIndex, issueDate)
          }

          // Update statement invoiced_amount summary
          for (const stmtId of affectedStmtIds) {
            await this.recomputeStatementRollups(client, stmtId)
          }

          // If red credit, refresh original invoice status (e.g. if settled == post-red net, becomes settled)
          if (invoiceNature === 'red_credit' && input.originalInvoiceId) {
            await this.recomputeInvoiceStatus(client, input.originalInvoiceId)
          }

          // Mark Pacta submission as posted atomically in same transaction
          if (input.pactaSubmissionId) {
            await client.query(
              `UPDATE pacta.invoice_submissions
               SET status = 'posted',
                   reviewed_by_auth_user_id = $2,
                   reviewed_at = now(),
                   updated_at = now()
               WHERE id = $1`,
              [input.pactaSubmissionId, actor.authUserId],
            )
          }

          // Sync Pacta zero-amount micro-status projections in the same transaction
          await this.syncPactaProjectionsForSources(
            client,
            affectedVals.map((v) => ({ sourceType: v.sourceType, sourceId: v.sourceId })),
          )
          await this.writeAudit(client, actor, 'ar_ap.invoice.posted', 'ar_ap_invoice', invoiceId, code)
          return { invoiceId, code }
        },
      )
      return outcome.invoiceId
    })

    return this.getInvoice(actor, createdId)
  }

  /**
   * P0-3: Transfers untransferred direct source payment allocations onto a newly issued
   * invoice ONCE by marking `transferred_to_allocation_id` on the source_direct row.
   */
  private async transferDirectPaymentsToInvoiceOnce(
    client: PoolClient,
    actor: RicherActor,
    invoiceId: string,
    allocs: Array<{ sourceType: ArApSourceType | null; sourceId: string | null }>,
    amountsByIndex: string[],
    effectiveDate: string,
  ): Promise<void> {
    let totalTransferred = ZERO_DEC
    for (let i = 0; i < allocs.length; i += 1) {
      const a = allocs[i]!
      if (!a.sourceType || !a.sourceId) continue
      let cap = roundToMoney(parseMoney(amountsByIndex[i]!))
      if (cap.units <= 0n) continue

      const directRows = (
        await client.query<QueryResultRow>(
          `SELECT pa.* FROM ar_ap_payment_allocations pa
           JOIN ar_ap_payments p ON p.id = pa.payment_id
           WHERE pa.is_active = true AND p.status <> 'voided'
             AND pa.target_kind = 'source_direct'
             AND pa.transferred_to_allocation_id IS NULL
             AND pa.source_type = $1 AND pa.source_id = $2
           ORDER BY pa.allocated_at ASC
           FOR UPDATE`,
          [a.sourceType, a.sourceId],
        )
      ).rows

      for (const dr of directRows) {
        if (cap.units <= 0n) break
        const drAmt = roundToMoney(parseMoney(String(dr.allocated_amount)))
        if (drAmt.units > cap.units) continue // only transfer whole matching chunks cleanly; remaining stays source_direct and still caps invoice via computeMaxAdditionalInvoiceSettlement!
        const newAllocId = randomUUID()
        await client.query(
          `INSERT INTO ar_ap_payment_allocations (
             id, payment_id, target_kind, entry_kind, invoice_id, source_type, source_id,
             explicit_source_breakdown, allocated_amount, effective_date, is_active, allocated_by_auth_user_id
           ) VALUES ($1,$2,'invoice','direct_transfer',$3,$4,$5,$6::jsonb,$7,$8,true,$9)`,
          [
            newAllocId,
            dr.payment_id,
            invoiceId,
            a.sourceType,
            a.sourceId,
            JSON.stringify([{ sourceType: a.sourceType, sourceId: a.sourceId, amount: drAmt.toString(2) }]),
            drAmt.toString(2),
            toDateStr(dr.effective_date) ?? effectiveDate,
            actor.authUserId,
          ],
        )
        // Mark original direct allocation as transferred ONCE so it can never be double-counted or re-transferred
        await client.query(
          `UPDATE ar_ap_payment_allocations SET transferred_to_allocation_id = $2 WHERE id = $1`,
          [dr.id, newAllocId],
        )
        cap = cap.subtract(drAmt)
        totalTransferred = totalTransferred.add(drAmt)
      }
    }

    if (totalTransferred.units > 0n) {
      await this.recomputeInvoiceStatus(client, invoiceId)
    }
  }

  async reallocateAdvanceInvoice(
    actor: RicherActor,
    invoiceId: string,
    allocations: Array<{ sourceType: ArApSourceType; sourceId: string; allocatedAmount: string }>,
  ) {
    this.assertManagePermission(actor)
    if (!allocations.length) throw new HttpError(400, '重分摊目标源单不能为空')
    await this.withTransaction(async (client) => {
      const inv = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_invoices WHERE id = $1 FOR UPDATE`, [invoiceId])
      ).rows[0]
      if (!inv || inv.status === 'voided') throw new HttpError(404, '发票不存在或已作废')
      if (inv.invoice_nature !== 'normal') throw new HttpError(400, '仅蓝字预开票支持下推重分摊')

      const oldAdvance = (
        await client.query<QueryResultRow>(
          `SELECT * FROM ar_ap_invoice_allocations WHERE invoice_id = $1 AND allocation_mode = 'contract_advance' AND is_active = true FOR UPDATE`,
          [invoiceId],
        )
      ).rows
      if (oldAdvance.length === 0) throw new HttpError(409, '该发票没有可下推的合同预开票分摊记录')

      let advanceTotal = ZERO_DEC
      for (const r of oldAdvance) {
        advanceTotal = advanceTotal.add(roundToMoney(parseMoney(String(r.allocated_amount))))
      }

      // P1-1: Acquire shared Pacta batch lock BEFORE computing live ledger balances
      await this.resolveAndLockPactaBatchesForSources(
        client,
        allocations.map((a) => ({ sourceType: a.sourceType, sourceId: a.sourceId })),
      )
      const ledgerMap = await this.computeSourceLedgerMap(client, { direction: inv.direction as ArApDirection })

      let newSum = ZERO_DEC
      const affectedVals: BillableSourceValuation[] = []
      const localAllocBySource = new Map<string, bigint>()
      for (const a of allocations) {
        const sk = sourceKey(a.sourceType, a.sourceId)
        const row = ledgerMap.get(sk)
        if (!row) throw new HttpError(404, `目标源单 ${a.sourceType}:${a.sourceId} 不存在`)
        if (
          row.valuation.ownEntityId !== inv.own_entity_id ||
          row.valuation.partyId !== inv.party_id ||
          row.valuation.currency !== inv.currency
        ) {
          throw new HttpError(409, '目标源单的我方主体、往来主体或币种与发票不一致')
        }
        const amt = roundToMoney(parseMoney(a.allocatedAmount, '重分摊金额'))
        if (amt.units <= 0n) throw new HttpError(400, '重分摊金额必须大于 0')
        const unbilled = parseMoney(row.unbilledAmount ?? '0')
        const prior = localAllocBySource.get(sk) ?? 0n
        if (prior + amt.units > unbilled.units) {
          throw new HttpError(409, `源单 ${row.valuation.reference} 重分摊金额超出其未开票余额`)
        }
        localAllocBySource.set(sk, prior + amt.units)
        newSum = newSum.add(amt)
        affectedVals.push(row.valuation)
      }
      if (newSum.units !== advanceTotal.units) {
        throw new HttpError(400, `下推重分摊总额（${newSum.toString(2)}）必须等于原预开票分摊总额（${advanceTotal.toString(2)}）`)
      }

      const firstNewId = randomUUID()
      for (const old of oldAdvance) {
        await client.query(
          `UPDATE ar_ap_invoice_allocations SET is_active = false, superseded_by_id = $2, voided_at = now() WHERE id = $1`,
          [old.id, firstNewId],
        )
      }
      for (let i = 0; i < allocations.length; i += 1) {
        const a = allocations[i]!
        const row = ledgerMap.get(sourceKey(a.sourceType, a.sourceId))!
        await client.query(
          `INSERT INTO ar_ap_invoice_allocations (
             id, invoice_id, allocation_mode, statement_id, statement_line_id,
             source_type, source_id, legal_contract_id, allocated_amount, is_active, created_by_auth_user_id
           ) VALUES ($1,$2,'direct_source',$3,$4,$5,$6,$7,$8,true,$9)`,
          [
            i === 0 ? firstNewId : randomUUID(),
            invoiceId,
            row.statementId,
            row.statementLineId,
            a.sourceType,
            a.sourceId,
            row.valuation.legalContractId,
            roundToMoney(parseMoney(a.allocatedAmount)).toString(2),
            actor.authUserId,
          ],
        )
      }

      await this.syncPactaProjectionsForSources(
        client,
        affectedVals.map((v) => ({ sourceType: v.sourceType, sourceId: v.sourceId })),
      )
      await this.writeAudit(client, actor, 'ar_ap.invoice.reallocated', 'ar_ap_invoice', invoiceId)
    })
    return this.getInvoice(actor, invoiceId)
  }

  async voidInvoice(actor: RicherActor, invoiceId: string, reason: string, effectiveDate?: string) {
    this.assertManagePermission(actor)
    const cleanReason = reason.trim()
    if (!cleanReason) throw new HttpError(400, '作废发票必须填写原因')
    const effDate = effectiveDate ? assertDate(effectiveDate, '作废生效日') : todayShanghaiDate()

    await this.withTransaction(async (client) => {
      const inv = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_invoices WHERE id = $1 FOR UPDATE`, [invoiceId])
      ).rows[0]
      if (!inv) throw new HttpError(404, '发票不存在')
      if (inv.status === 'voided') return

      const activePay = await client.query(
        `SELECT 1 FROM ar_ap_payment_allocations WHERE invoice_id = $1 AND is_active = true LIMIT 1`,
        [invoiceId],
      )
      if (activePay.rowCount) throw new HttpError(409, '该发票存在有效收付款核销记录，请先反核销后再作废')

      const activeRed = await client.query(
        `SELECT 1 FROM ar_ap_invoices WHERE original_invoice_id = $1 AND status <> 'voided' LIMIT 1`,
        [invoiceId],
      )
      if (activeRed.rowCount) throw new HttpError(409, '该蓝字发票已被有效红字发票冲抵，请先作废红字发票')

      const allocs = (
        await client.query<QueryResultRow>(
          `SELECT statement_id, source_type, source_id, legal_contract_id FROM ar_ap_invoice_allocations WHERE invoice_id = $1 AND is_active = true`,
          [invoiceId],
        )
      ).rows

      await this.assertBusinessDateNotInClosedPeriod(client, {
        effectiveDate: effDate,
        direction: inv.direction as ArApDirection,
        ownEntityId: String(inv.own_entity_id),
        partyId: String(inv.party_id),
        currency: inv.currency as ArApCurrency,
        contractIds: allocs.map((a) => a.legal_contract_id).filter((id): id is string => Boolean(id)),
        executionIds: allocs
          .filter((a) => a.source_type === 'execution_sale' || a.source_type === 'execution_purchase')
          .map((a) => String(a.source_id)),
        actionLabel: '发票作废',
      })

      await client.query(
        `UPDATE ar_ap_invoice_allocations SET is_active = false, voided_at = now() WHERE invoice_id = $1 AND is_active = true`,
        [invoiceId],
      )
      await client.query(
        `UPDATE ar_ap_invoices
         SET status = 'voided',
             is_live = false,
             domestic_unique_key = NULL,
             overseas_unique_key = NULL,
             void_reason = $2,
             voided_at = now(),
             voided_by_auth_user_id = $3,
             updated_at = now()
         WHERE id = $1`,
        [invoiceId, cleanReason, actor.authUserId],
      )

      const stmtIds = new Set(allocs.map((a) => a.statement_id).filter((id): id is string => Boolean(id)))
      for (const sid of stmtIds) await this.recomputeStatementRollups(client, sid)
      if (inv.original_invoice_id) await this.recomputeInvoiceStatus(client, String(inv.original_invoice_id))

      await this.syncPactaProjectionsForSources(
        client,
        allocs
          .filter((a) => a.source_type && a.source_id)
          .map((a) => ({ sourceType: a.source_type as ArApSourceType, sourceId: String(a.source_id) })),
      )
      await this.writeAudit(client, actor, 'ar_ap.invoice.voided', 'ar_ap_invoice', invoiceId, cleanReason)
    })

    return this.getInvoice(actor, invoiceId)
  }

  // =========================================================================
  // 5. Payments, Settlements, Advance Pool Offset, Reversal, & Refunds
  // =========================================================================

  async listPayments(
    actor: RicherActor,
    filter: {
      direction?: ArApDirection
      paymentKind?: PaymentKind
      currency?: ArApCurrency
      partyId?: string
      onlyWithAdvancePool?: boolean
      includeOpening?: boolean
    } = {},
  ) {
    const conds: string[] = []
    const params: unknown[] = []
    if (!filter.includeOpening) {
      conds.push(`source_channel <> 'erp_opening_import'`)
    }
    if (filter.direction) {
      params.push(filter.direction)
      conds.push(`direction = $${params.length}`)
    }
    if (filter.paymentKind) {
      params.push(filter.paymentKind)
      conds.push(`payment_kind = $${params.length}`)
    }
    if (filter.currency) {
      params.push(filter.currency)
      conds.push(`currency = $${params.length}`)
    }
    if (filter.partyId) {
      params.push(filter.partyId)
      conds.push(`party_id = $${params.length}`)
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
    const rows = (
      await this.pool.query<QueryResultRow>(
        `SELECT * FROM ar_ap_payments ${where} ORDER BY payment_date DESC, created_at DESC`,
        params,
      )
    ).rows

    const allocRows = (
      await this.pool.query<QueryResultRow>(`SELECT * FROM ar_ap_payment_allocations ORDER BY allocated_at ASC`)
    ).rows
    const allocsByPay = new Map<string, typeof allocRows>()
    for (const a of allocRows) {
      const list = allocsByPay.get(String(a.payment_id)) ?? []
      list.push(a)
      allocsByPay.set(String(a.payment_id), list)
    }

    const isGlobal = hasRicherGlobalScope(actor)
    return rows
      .filter((r) => isGlobal || String(r.created_by_auth_user_id) === actor.authUserId)
      .map((r) => {
        const total = roundToMoney(parseMoney(String(r.total_amount)))
        const allocated = roundToMoney(parseMoney(String(r.allocated_amount ?? '0')))
        const refunded = roundToMoney(parseMoney(String(r.refunded_amount ?? '0')))
        const unallocated = maxDecimal(ZERO_DEC, total.subtract(allocated).subtract(refunded))
        const allocs = allocsByPay.get(String(r.id)) ?? []
        return {
          id: String(r.id),
          code: String(r.code),
          direction: r.direction as ArApDirection,
          paymentKind: r.payment_kind as PaymentKind,
          originalPaymentId: r.original_payment_id ? String(r.original_payment_id) : null,
          paymentDate: toDateStr(r.payment_date)!,
          ownEntityId: String(r.own_entity_id),
          partyId: String(r.party_id),
          currency: r.currency as ArApCurrency,
          totalAmount: total.toString(2),
          allocatedAmount: allocated.toString(2),
          refundedAmount: refunded.toString(2),
          unallocatedAmount: unallocated.toString(2),
          prelinkedContractId: r.prelinked_contract_id ? String(r.prelinked_contract_id) : null,
          paymentMethod: r.payment_method as PaymentMethod,
          bankReference: String(r.bank_reference ?? ''),
          folioFileId: r.folio_file_id ? String(r.folio_file_id) : null,
          status: String(r.status),
          sourceChannel: String(r.source_channel),
          openingBatchId: r.opening_batch_id ? String(r.opening_batch_id) : null,
          notes: String(r.notes ?? ''),
          createdByAuthUserId: String(r.created_by_auth_user_id),
          createdAt: toIso(r.created_at)!,
          allocations: allocs.map((a) => ({
            id: String(a.id),
            targetKind: String(a.target_kind),
            entryKind: String(a.entry_kind),
            invoiceId: a.invoice_id ? String(a.invoice_id) : null,
            statementId: a.statement_id ? String(a.statement_id) : null,
            sourceType: a.source_type ? (String(a.source_type) as ArApSourceType) : null,
            sourceId: a.source_id ? String(a.source_id) : null,
            targetPaymentId: a.target_payment_id ? String(a.target_payment_id) : null,
            targetAllocationId: a.target_allocation_id ? String(a.target_allocation_id) : null,
            transferredToAllocationId: a.transferred_to_allocation_id ? String(a.transferred_to_allocation_id) : null,
            explicitSourceBreakdown: a.explicit_source_breakdown ?? null,
            openingSettlementStatus: String(a.opening_settlement_status ?? 'confirmed'),
            allocatedAmount: roundToMoney(parseMoney(String(a.allocated_amount))).toString(2),
            effectiveDate: toDateStr(a.effective_date)!,
            isActive: Boolean(a.is_active),
            voidReason: a.void_reason ? String(a.void_reason) : null,
          })),
        }
      })
      .filter((p) => !filter.onlyWithAdvancePool || (p.status !== 'voided' && parseMoney(p.unallocatedAmount).units > 0n))
  }

  async getPayment(actor: RicherActor, paymentId: string) {
    const list = await this.listPayments(actor, { includeOpening: true })
    const found = list.find((p) => p.id === paymentId)
    if (!found) throw new HttpError(404, '收付款流水不存在')
    return found
  }

  private async collectLegacyScopeIdsForPaymentTargets(
    client: ArApQueryable,
    direction: ArApDirection,
    targets: {
      prelinkedContractId?: string | null
      allocations?: ReadonlyArray<PaymentAllocationInput>
      invoiceIds?: ReadonlyArray<string>
      sourceDirectTargets?: ReadonlyArray<{ sourceType: string; sourceId: string }>
    },
  ): Promise<{ contractIds: string[]; executionIds: string[] }> {
    const contractSet = new Set<string>()
    const execSet = new Set<string>()
    if (targets.prelinkedContractId) contractSet.add(targets.prelinkedContractId)

    const invIds = new Set<string>(targets.invoiceIds ?? [])
    for (const a of targets.allocations ?? []) {
      if (a.invoiceId) invIds.add(a.invoiceId)
      if ((a.sourceType === 'execution_sale' || a.sourceType === 'execution_purchase') && a.sourceId) {
        execSet.add(a.sourceId)
      }
    }
    for (const s of targets.sourceDirectTargets ?? []) {
      if ((s.sourceType === 'execution_sale' || s.sourceType === 'execution_purchase') && s.sourceId) {
        execSet.add(s.sourceId)
      }
    }

    if (invIds.size > 0) {
      const list = [...invIds]
      const ph = list.map((_, i) => `$${i + 1}`).join(', ')
      const rows = (
        await client.query<QueryResultRow>(
          `SELECT legal_contract_id, source_type, source_id
           FROM ar_ap_invoice_allocations
           WHERE invoice_id IN (${ph}) AND is_active = true`,
          list,
        )
      ).rows
      for (const r of rows) {
        if (r.legal_contract_id) contractSet.add(String(r.legal_contract_id))
        if ((r.source_type === 'execution_sale' || r.source_type === 'execution_purchase') && r.source_id) {
          execSet.add(String(r.source_id))
        }
      }
    }

    if (execSet.size > 0) {
      const list = [...execSet]
      const ph = list.map((_, i) => `$${i + 1}`).join(', ')
      const col = direction === 'receivable' ? 'sale_contract_id' : 'purchase_contract_id'
      const rows = (
        await client.query<QueryResultRow>(
          `SELECT ${col} AS cid FROM executions WHERE id IN (${ph}) AND ${col} IS NOT NULL`,
          list,
        )
      ).rows
      for (const r of rows) {
        if (r.cid) contractSet.add(String(r.cid))
      }
    }

    return { contractIds: [...contractSet], executionIds: [...execSet] }
  }

  async createPayment(actor: RicherActor, input: CreatePaymentInput) {
    this.assertManagePermission(actor)
    const direction = assertDirection(input.direction)
    const currency = assertCurrency(input.currency)
    const paymentKind: PaymentKind = input.paymentKind ?? 'regular'
    if (paymentKind !== 'regular' && paymentKind !== 'advance' && paymentKind !== 'refund') {
      throw new HttpError(400, 'paymentKind 必须是 regular、advance 或 refund')
    }
    const paymentDate = assertDate(input.paymentDate, '收付款日期')
    const totalDec = roundToMoney(parseMoney(input.totalAmount, '收付款金额'))
    if (totalDec.units <= 0n) throw new HttpError(400, '收付款金额必须大于 0')
    const method: PaymentMethod = input.paymentMethod ?? 'bank_transfer'
    if (!VALID_PAYMENT_METHODS.has(method)) throw new HttpError(400, '支付方式无效')

    const createdId = await this.withTransaction(async (client) => {
      const res = await this.runIdempotent(
        client,
        'ar_ap:payment:create',
        input.idempotencyKey,
        actor,
        {
          direction,
          paymentKind,
          originalPaymentId: input.originalPaymentId ?? null,
          refundTargetAllocationId: input.refundTargetAllocationId ?? null,
          paymentDate,
          ownEntityId: input.ownEntityId,
          partyId: input.partyId,
          currency,
          totalAmount: totalDec.toString(2),
          allocations: input.allocations ?? [],
        },
        async () => {
          await acquireAdvisoryXactLock(client, `ar_ap:${input.ownEntityId}:${input.partyId}:${currency}`)

          if (input.folioFileId) {
            await this.verifyDirectFolioFileForArAp(client, actor, input.folioFileId, [
              'ar_ap_payment',
              'ar_ap_invoice',
            ])
          }

          const legacyScope = await this.collectLegacyScopeIdsForPaymentTargets(client, direction, {
            prelinkedContractId: input.prelinkedContractId,
            allocations: input.allocations,
          })

          // P1-1: Effective date must NOT be backdated into a closed period (new statements OR legacy settlement_periods).
          // NOTE: Paying an older invoice using a CURRENT (open) paymentDate is ALLOWED!
          await this.assertBusinessDateNotInClosedPeriod(client, {
            effectiveDate: paymentDate,
            direction,
            ownEntityId: input.ownEntityId,
            partyId: input.partyId,
            currency,
            contractIds: legacyScope.contractIds,
            executionIds: legacyScope.executionIds,
            actionLabel: paymentKind === 'refund' ? '退款登记' : '收付款登记',
          })

          // Validate prelinked contract if provided
          if (input.prelinkedContractId) {
            const lc = (
              await client.query<QueryResultRow>(
                `SELECT id, direction, own_entity_id, party_id, currency FROM legal_contracts WHERE id = $1`,
                [input.prelinkedContractId],
              )
            ).rows[0]
            if (!lc) throw new HttpError(404, '预挂合同不存在')
            const expectedDir = direction === 'receivable' ? 'sale' : 'purchase'
            if (lc.direction !== expectedDir || lc.own_entity_id !== input.ownEntityId || lc.party_id !== input.partyId || lc.currency !== currency) {
              throw new HttpError(409, '预挂合同的方向、我方主体、往来主体或币种与收付款流水不一致')
            }
          }

          const paymentId = randomUUID()
          const code = await nextArApCode(client, 'payment')

          // Branch A: Refund against an existing payment (P0-3: strict per-allocation cap & exact original order attribution!)
          if (paymentKind === 'refund') {
            if (!input.originalPaymentId) {
              throw new HttpError(400, '退款流水必须指定原收付款流水（originalPaymentId）')
            }
            const orig = (
              await client.query<QueryResultRow>(`SELECT * FROM ar_ap_payments WHERE id = $1 FOR UPDATE`, [
                input.originalPaymentId,
              ])
            ).rows[0]
            if (!orig || orig.status === 'voided' || orig.payment_kind === 'refund') {
              throw new HttpError(404, '原收付款流水不存在或不可退款')
            }
            if (
              orig.direction !== direction ||
              orig.own_entity_id !== input.ownEntityId ||
              orig.party_id !== input.partyId ||
              orig.currency !== currency
            ) {
              throw new HttpError(409, '退款流水的方向、我方主体、往来主体与币种必须与原流水一致')
            }

            const origTotal = roundToMoney(parseMoney(String(orig.total_amount)))
            const origAllocated = roundToMoney(parseMoney(String(orig.allocated_amount ?? '0')))
            const origRefunded = roundToMoney(parseMoney(String(orig.refunded_amount ?? '0')))
            const maxRefundTotal = origTotal.subtract(origRefunded)
            if (totalDec.units > maxRefundTotal.units) {
              throw new HttpError(409, `退款金额（${totalDec.toString(2)}）超出原流水剩余可退上限（${maxRefundTotal.toString(2)}）`)
            }

            await client.query(
              `INSERT INTO ar_ap_payments (
                 id, code, direction, payment_kind, original_payment_id, payment_date,
                 own_entity_id, party_id, currency, total_amount, allocated_amount, status,
                 payment_method, bank_reference, folio_file_id, source_channel, notes,
                 idempotency_key, created_by_auth_user_id
               ) VALUES ($1,$2,$3,'refund',$4,$5,$6,$7,$8,$9,$9,'allocated',$10,$11,$12,'manual',$13,$14,$15)`,
              [
                paymentId,
                code,
                direction,
                input.originalPaymentId,
                paymentDate,
                input.ownEntityId,
                input.partyId,
                currency,
                totalDec.toString(2),
                method,
                (input.bankReference ?? '').trim(),
                input.folioFileId ?? null,
                (input.notes ?? '').trim(),
                input.idempotencyKey,
                actor.authUserId,
              ],
            )

            const affectedSources: Array<{ sourceType: ArApSourceType; sourceId: string }> = []
            if (input.refundTargetAllocationId) {
              // Refunding an already-settled allocation -> cap strictly by THAT allocation record & reverse along its exact order split!
              const targetAlloc = (
                await client.query<QueryResultRow>(
                  `SELECT * FROM ar_ap_payment_allocations WHERE id = $1 AND payment_id = $2 AND is_active = true FOR UPDATE`,
                  [input.refundTargetAllocationId, input.originalPaymentId],
                )
              ).rows[0]
              if (!targetAlloc) throw new HttpError(404, '指定退款的原核销记录不存在或已反核销')
              if (targetAlloc.target_kind === 'payment_refund') {
                throw new HttpError(400, '不能对退款记录再次发起退款')
              }

              // Re-check closed period against the target allocation's actual contracts/executions
              const refundLegacyScope = await this.collectLegacyScopeIdsForPaymentTargets(client, direction, {
                invoiceIds: targetAlloc.invoice_id ? [String(targetAlloc.invoice_id)] : [],
                sourceDirectTargets:
                  targetAlloc.source_type && targetAlloc.source_id
                    ? [{ sourceType: String(targetAlloc.source_type), sourceId: String(targetAlloc.source_id) }]
                    : [],
              })
              if (refundLegacyScope.contractIds.length > 0 || refundLegacyScope.executionIds.length > 0) {
                await this.assertBusinessDateNotInClosedPeriod(client, {
                  effectiveDate: paymentDate,
                  direction,
                  ownEntityId: input.ownEntityId,
                  partyId: input.partyId,
                  currency,
                  contractIds: refundLegacyScope.contractIds,
                  executionIds: refundLegacyScope.executionIds,
                  actionLabel: '退款登记',
                })
              }

              // Strict cap by `target_allocation_id` (NEVER conflate multiple allocations on the same invoice/source!)
              const priorRefundRows = (
                await client.query<
                  QueryResultRow & {
                    allocated_amount: string
                    explicit_source_breakdown: ExplicitSourceBreakdownItem[] | null
                  }
                >(
                  `SELECT allocated_amount, explicit_source_breakdown
                   FROM ar_ap_payment_allocations
                   WHERE target_kind = 'payment_refund' AND target_allocation_id = $1 AND is_active = true`,
                  [targetAlloc.id],
                )
              ).rows
              const priorRefundsOnAlloc = priorRefundRows.reduce(
                (s, r) => s.add(roundToMoney(parseMoney(r.allocated_amount))),
                ZERO_DEC,
              )
              const allocCap = roundToMoney(parseMoney(String(targetAlloc.allocated_amount))).subtract(priorRefundsOnAlloc)
              if (totalDec.units > allocCap.units) {
                throw new HttpError(409, `退款金额超出该笔已核销记录可退上限（${allocCap.toString(2)}）`)
              }

              // Track already-refunded amounts per source on this specific target allocation
              const priorRefundedBySk = new Map<string, bigint>()
              for (const pr of priorRefundRows) {
                if (Array.isArray(pr.explicit_source_breakdown)) {
                  for (const b of pr.explicit_source_breakdown) {
                    const sk = sourceKey(b.sourceType, b.sourceId)
                    priorRefundedBySk.set(sk, (priorRefundedBySk.get(sk) ?? 0n) + roundToMoney(parseMoney(b.amount)).units)
                  }
                }
              }

              // P0-3: Derive refund breakdown strictly along the original allocation's ACTUAL order attribution!
              let refundBreakdown: ExplicitSourceBreakdownItem[] | null = null
              const origExplicit = Array.isArray(targetAlloc.explicit_source_breakdown)
                ? (targetAlloc.explicit_source_breakdown as ExplicitSourceBreakdownItem[])
                : null

              if (origExplicit && origExplicit.length > 0) {
                // Case 1: Original allocation explicitly cleared designated orders (e.g. only Order A on A+B combined invoice)
                // -> Refund MUST only reverse those exact orders (never leak refund onto Order B)!
                const origBySk = new Map<string, { sourceType: ArApSourceType; sourceId: string; units: bigint }>()
                for (const item of origExplicit) {
                  const sk = sourceKey(item.sourceType, item.sourceId)
                  const u = roundToMoney(parseMoney(item.amount)).units
                  const existing = origBySk.get(sk)
                  if (existing) existing.units += u
                  else origBySk.set(sk, { sourceType: item.sourceType, sourceId: item.sourceId, units: u })
                }
                const weightRows: Array<{ key: string; sourceType: ArApSourceType; sourceId: string; weight: ReturnType<typeof parseMoney> }> = []
                for (const [sk, entry] of [...origBySk.entries()].sort(([a], [b]) => a.localeCompare(b))) {
                  const prevRef = priorRefundedBySk.get(sk) ?? 0n
                  const rem = entry.units > prevRef ? entry.units - prevRef : 0n
                  if (rem > 0n) {
                    weightRows.push({
                      key: sk,
                      sourceType: entry.sourceType,
                      sourceId: entry.sourceId,
                      weight: roundToMoney(parseMoney((Number(rem) / 1_000_000).toFixed(2))),
                    })
                  }
                }
                if (weightRows.length > 0) {
                  const dist = allocateSignedMoneyByWeights(
                    totalDec,
                    weightRows.map((w) => ({ key: w.key, weight: w.weight })),
                  )
                  refundBreakdown = weightRows.map((w) => {
                    affectedSources.push({ sourceType: w.sourceType, sourceId: w.sourceId })
                    return { sourceType: w.sourceType, sourceId: w.sourceId, amount: dist.get(w.key)! }
                  })
                }
              } else if (targetAlloc.source_type && targetAlloc.source_id) {
                // Case 2: Direct source settlement
                const st = targetAlloc.source_type as ArApSourceType
                const sid = String(targetAlloc.source_id)
                refundBreakdown = [{ sourceType: st, sourceId: sid, amount: totalDec.toString(2) }]
                affectedSources.push({ sourceType: st, sourceId: sid })
              } else if (targetAlloc.invoice_id) {
                // Case 3: Implicit invoice settlement -> distribute proportionally across this invoice's non-explicit remaining source weights
                const invAllocs = (
                  await client.query<QueryResultRow>(
                    `SELECT source_type, source_id, allocated_amount FROM ar_ap_invoice_allocations
                     WHERE invoice_id = $1 AND is_active = true AND source_type IS NOT NULL AND source_id IS NOT NULL`,
                    [targetAlloc.invoice_id],
                  )
                ).rows
                const explicitOnInvRows = (
                  await client.query<QueryResultRow & { explicit_source_breakdown: ExplicitSourceBreakdownItem[] | null }>(
                    `SELECT explicit_source_breakdown FROM ar_ap_payment_allocations
                     WHERE invoice_id = $1 AND target_kind = 'invoice' AND is_active = true AND explicit_source_breakdown IS NOT NULL`,
                    [targetAlloc.invoice_id],
                  )
                ).rows
                const explicitOnInvBySk = new Map<string, bigint>()
                for (const er of explicitOnInvRows) {
                  if (Array.isArray(er.explicit_source_breakdown)) {
                    for (const b of er.explicit_source_breakdown) {
                      const sk = sourceKey(b.sourceType, b.sourceId)
                      explicitOnInvBySk.set(sk, (explicitOnInvBySk.get(sk) ?? 0n) + roundToMoney(parseMoney(b.amount)).units)
                    }
                  }
                }
                const invSrcUnits = new Map<string, { sourceType: ArApSourceType; sourceId: string; units: bigint }>()
                for (const ia of invAllocs) {
                  const st = ia.source_type as ArApSourceType
                  const sid = String(ia.source_id)
                  const sk = sourceKey(st, sid)
                  const u = absDecimal(roundToMoney(parseMoney(String(ia.allocated_amount)))).units
                  const cur = invSrcUnits.get(sk)
                  if (cur) cur.units += u
                  else invSrcUnits.set(sk, { sourceType: st, sourceId: sid, units: u })
                }
                const weightRows: Array<{ key: string; sourceType: ArApSourceType; sourceId: string; weight: ReturnType<typeof parseMoney> }> = []
                for (const [sk, entry] of [...invSrcUnits.entries()].sort(([a], [b]) => a.localeCompare(b))) {
                  const expUsed = explicitOnInvBySk.get(sk) ?? 0n
                  const netForImplicit = entry.units > expUsed ? entry.units - expUsed : 0n
                  const prevRef = priorRefundedBySk.get(sk) ?? 0n
                  const rem = netForImplicit > prevRef ? netForImplicit - prevRef : 0n
                  if (rem > 0n) {
                    weightRows.push({
                      key: sk,
                      sourceType: entry.sourceType,
                      sourceId: entry.sourceId,
                      weight: roundToMoney(parseMoney((Number(rem) / 1_000_000).toFixed(2))),
                    })
                  }
                }
                if (weightRows.length > 0) {
                  const dist = allocateSignedMoneyByWeights(
                    totalDec,
                    weightRows.map((w) => ({ key: w.key, weight: w.weight })),
                  )
                  refundBreakdown = weightRows.map((w) => {
                    affectedSources.push({ sourceType: w.sourceType, sourceId: w.sourceId })
                    return { sourceType: w.sourceType, sourceId: w.sourceId, amount: dist.get(w.key)! }
                  })
                }
              }

              await client.query(
                `INSERT INTO ar_ap_payment_allocations (
                   id, payment_id, target_kind, entry_kind, invoice_id, source_type, source_id,
                   target_payment_id, target_allocation_id, explicit_source_breakdown, allocated_amount,
                   effective_date, is_active, allocated_by_auth_user_id
                 ) VALUES ($1,$2,'payment_refund','refund_offset',$3,$4,$5,$6,$7,$8::jsonb,$9,$10,true,$11)`,
                [
                  randomUUID(),
                  paymentId,
                  targetAlloc.invoice_id,
                  targetAlloc.source_type,
                  targetAlloc.source_id,
                  input.originalPaymentId,
                  targetAlloc.id,
                  refundBreakdown ? JSON.stringify(refundBreakdown) : null,
                  totalDec.toString(2),
                  paymentDate,
                  actor.authUserId,
                ],
              )

              // Reduce original payment allocated_amount & increase refunded_amount
              const nextOrigAllocated = maxDecimal(ZERO_DEC, origAllocated.subtract(totalDec))
              const nextOrigRefunded = origRefunded.add(totalDec)
              await client.query(
                `UPDATE ar_ap_payments
                 SET allocated_amount = $2, refunded_amount = $3, updated_at = now()
                 WHERE id = $1`,
                [input.originalPaymentId, nextOrigAllocated.toString(2), nextOrigRefunded.toString(2)],
              )
              if (targetAlloc.invoice_id) {
                await this.recomputeInvoiceStatus(client, String(targetAlloc.invoice_id))
              }
            } else {
              // Refunding from unallocated advance pool -> cap by unallocated balance!
              const unallocPool = maxDecimal(ZERO_DEC, origTotal.subtract(origAllocated).subtract(origRefunded))
              if (totalDec.units > unallocPool.units) {
                throw new HttpError(
                  409,
                  `未指定原核销记录时，退款只能从原流水的预收/预付挂账池（可用 ${unallocPool.toString(2)}）中退回`,
                )
              }
              await client.query(
                `INSERT INTO ar_ap_payment_allocations (
                   id, payment_id, target_kind, entry_kind, target_payment_id, target_allocation_id,
                   allocated_amount, effective_date, is_active, allocated_by_auth_user_id
                 ) VALUES ($1,$2,'payment_refund','refund_offset',$3,NULL,$4,$5,true,$6)`,
                [randomUUID(), paymentId, input.originalPaymentId, totalDec.toString(2), paymentDate, actor.authUserId],
              )
              await client.query(
                `UPDATE ar_ap_payments SET refunded_amount = $2, updated_at = now() WHERE id = $1`,
                [input.originalPaymentId, origRefunded.add(totalDec).toString(2)],
              )
            }

            await this.recomputePaymentStatus(client, input.originalPaymentId)
            await this.syncPactaProjectionsForSources(client, affectedSources)
            await this.writeAudit(client, actor, 'ar_ap.payment.refunded', 'ar_ap_payment', paymentId, code)
            return { paymentId, code }
          }

          // Branch B: Regular or Advance payment
          await client.query(
            `INSERT INTO ar_ap_payments (
               id, code, direction, payment_kind, payment_date, own_entity_id, party_id,
               currency, total_amount, allocated_amount, prelinked_contract_id, payment_method,
               bank_reference, folio_file_id, status, source_channel, notes, idempotency_key,
               created_by_auth_user_id
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'0.00',$10,$11,$12,$13,'unallocated','manual',$14,$15,$16)`,
            [
              paymentId,
              code,
              direction,
              paymentKind,
              paymentDate,
              input.ownEntityId,
              input.partyId,
              currency,
              totalDec.toString(2),
              input.prelinkedContractId ?? null,
              method,
              (input.bankReference ?? '').trim(),
              input.folioFileId ?? null,
              (input.notes ?? '').trim(),
              input.idempotencyKey,
              actor.authUserId,
            ],
          )

          if (input.allocations && input.allocations.length > 0) {
            await this.applyPaymentAllocationsInTx(client, actor, paymentId, paymentDate, input.allocations, 'settlement')
          }

          await this.writeAudit(client, actor, 'ar_ap.payment.created', 'ar_ap_payment', paymentId, code)
          return { paymentId, code }
        },
      )
      return res.paymentId
    })

    return this.getPayment(actor, createdId)
  }

  /**
   * Allocates remaining unallocated balance from an existing advance/regular payment pool
   * against open invoices or sources (预收/预付挂账对冲).
   */
  async allocatePayment(
    actor: RicherActor,
    paymentId: string,
    input: { idempotencyKey: string; effectiveDate?: string; allocations: PaymentAllocationInput[] },
  ) {
    this.assertManagePermission(actor)
    if (!input.allocations || input.allocations.length === 0) {
      throw new HttpError(400, '核销目标不能为空')
    }

    await this.withTransaction(async (client) => {
      await this.runIdempotent(
        client,
        `ar_ap:payment:allocate:${paymentId}`,
        input.idempotencyKey,
        actor,
        { paymentId, effectiveDate: input.effectiveDate ?? null, allocations: input.allocations },
        async () => {
          const payment = (
            await client.query<QueryResultRow>(`SELECT * FROM ar_ap_payments WHERE id = $1 FOR UPDATE`, [paymentId])
          ).rows[0]
          if (!payment || payment.status === 'voided' || payment.payment_kind === 'refund') {
            throw new HttpError(404, '收付款流水不存在或不可继续核销')
          }

          const effDate = input.effectiveDate ? assertDate(input.effectiveDate, '核销生效日') : toDateStr(payment.payment_date)!
          await acquireAdvisoryXactLock(client, `ar_ap:${payment.own_entity_id}:${payment.party_id}:${payment.currency}`)

          const legacyScope = await this.collectLegacyScopeIdsForPaymentTargets(client, payment.direction as ArApDirection, {
            prelinkedContractId: payment.prelinked_contract_id ? String(payment.prelinked_contract_id) : null,
            allocations: input.allocations,
          })

          await this.assertBusinessDateNotInClosedPeriod(client, {
            effectiveDate: effDate,
            direction: payment.direction as ArApDirection,
            ownEntityId: String(payment.own_entity_id),
            partyId: String(payment.party_id),
            currency: payment.currency as ArApCurrency,
            contractIds: legacyScope.contractIds,
            executionIds: legacyScope.executionIds,
            actionLabel: '挂账对冲核销',
          })

          await this.applyPaymentAllocationsInTx(client, actor, paymentId, effDate, input.allocations, 'advance_offset')
          await this.writeAudit(client, actor, 'ar_ap.payment.allocated', 'ar_ap_payment', paymentId)
          return { paymentId }
        },
      )
    })

    return this.getPayment(actor, paymentId)
  }

  private async applyPaymentAllocationsInTx(
    client: PoolClient,
    actor: RicherActor,
    paymentId: string,
    effectiveDate: string,
    allocations: PaymentAllocationInput[],
    entryKind: 'settlement' | 'advance_offset',
  ): Promise<void> {
    const payment = (
      await client.query<QueryResultRow>(`SELECT * FROM ar_ap_payments WHERE id = $1 FOR UPDATE`, [paymentId])
    ).rows[0]
    if (!payment) throw new HttpError(404, '收付款流水不存在')

    const direction = payment.direction as ArApDirection
    const ownEntityId = String(payment.own_entity_id)
    const partyId = String(payment.party_id)
    const currency = payment.currency as ArApCurrency

    const payTotal = roundToMoney(parseMoney(String(payment.total_amount)))
    const payAllocated = roundToMoney(parseMoney(String(payment.allocated_amount ?? '0')))
    const payRefunded = roundToMoney(parseMoney(String(payment.refunded_amount ?? '0')))
    let available = payTotal.subtract(payAllocated).subtract(payRefunded)

    // Lock target invoices in ascending ID order to prevent deadlocks
    const invoiceIds = [...new Set(allocations.map((a) => a.invoiceId).filter((id): id is string => Boolean(id)))].sort()
    const lockedInvoices = new Map<string, QueryResultRow>()
    const invAllocsByInvoice = new Map<string, QueryResultRow[]>()
    const prelockTargets: Array<{ sourceType: ArApSourceType; sourceId: string }> = []

    for (const invId of invoiceIds) {
      const inv = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_invoices WHERE id = $1 FOR UPDATE`, [invId])
      ).rows[0]
      if (!inv || inv.status === 'voided' || inv.invoice_nature !== 'normal') {
        throw new HttpError(404, '核销目标蓝字发票不存在或已作废')
      }
      if (inv.direction !== direction || inv.own_entity_id !== ownEntityId || inv.party_id !== partyId || inv.currency !== currency) {
        throw new HttpError(409, `发票 ${inv.code} 的方向、我方主体、往来主体或币种与收付款流水不一致`)
      }
      lockedInvoices.set(invId, inv)
      const invAllocs = (
        await client.query<QueryResultRow>(
          `SELECT statement_id, source_type, source_id, allocated_amount
           FROM ar_ap_invoice_allocations
           WHERE invoice_id = $1 AND is_active = true`,
          [invId],
        )
      ).rows
      invAllocsByInvoice.set(invId, invAllocs)
      for (const ia of invAllocs) {
        if (ia.source_type && ia.source_id) {
          prelockTargets.push({ sourceType: ia.source_type as ArApSourceType, sourceId: String(ia.source_id) })
        }
      }
    }
    for (const a of allocations) {
      if (a.targetKind === 'source_direct' && a.sourceType && a.sourceId) {
        prelockTargets.push({ sourceType: a.sourceType, sourceId: a.sourceId })
      }
    }

    // P1-1: Acquire shared Pacta batch lock BEFORE computing live ledger balances!
    await this.resolveAndLockPactaBatchesForSources(client, prelockTargets)

    const ledgerMap = await this.computeSourceLedgerMap(client, { direction })
    const affectedSources: Array<{ sourceType: ArApSourceType; sourceId: string }> = []
    const affectedStatementIds = new Set<string>()
    const affectedInvoiceIds = new Set<string>()
    // P0-3: Real-time cumulative consumption trackers per invoice AND per source across all lines in this request!
    const localInvoiceConsumed = new Map<string, bigint>()
    const localSourceConsumed = new Map<string, bigint>()
    const localInvSourceExplicitConsumed = new Map<string, bigint>()
    const unitsToDec = (units: bigint) => roundToMoney(parseMoney((Number(units) / 1_000_000).toFixed(2)))

    for (const item of allocations) {
      const amtDec = roundToMoney(parseMoney(item.allocatedAmount, '核销金额'))
      if (amtDec.units <= 0n) throw new HttpError(400, '核销金额必须大于 0')
      if (amtDec.units > available.units) {
        throw new HttpError(409, `核销金额（${amtDec.toString(2)}）超出该流水可用余额（${available.toString(2)}）`)
      }

      if (item.targetKind === 'invoice') {
        if (!item.invoiceId) throw new HttpError(400, '按发票核销必须指定 invoiceId')
        const inv = lockedInvoices.get(item.invoiceId)!

        // Compute effective invoice net (accounting for active red credit invoices)
        const baseTotal = roundToMoney(parseMoney(String(inv.total_amount ?? inv.imported_allocated_sum ?? '0')))
        const redRows = (
          await client.query<QueryResultRow & { total_amount: string }>(
            `SELECT total_amount FROM ar_ap_invoices WHERE original_invoice_id = $1 AND invoice_nature = 'red_credit' AND status <> 'voided'`,
            [item.invoiceId],
          )
        ).rows
        const redAbs = redRows.reduce((s, r) => s.add(absDecimal(roundToMoney(parseMoney(r.total_amount)))), ZERO_DEC)
        const invEffectiveNet = maxDecimal(ZERO_DEC, baseTotal.subtract(redAbs))
        // Include BOTH already-persisted settled_amount AND earlier lines in THIS same payment request pointing to THIS invoice!
        const priorInvConsumed = localInvoiceConsumed.get(item.invoiceId) ?? 0n
        const invSettledEffective = roundToMoney(parseMoney(String(inv.settled_amount ?? '0'))).add(
          unitsToDec(priorInvConsumed),
        )

        const invAllocs = invAllocsByInvoice.get(item.invoiceId) ?? []
        const linkedSourceInfos = invAllocs
          .filter((ia) => ia.source_type && ia.source_id)
          .map((ia) => {
            const sk = sourceKey(String(ia.source_type), String(ia.source_id))
            const sRow = ledgerMap.get(sk)
            const priorConsumed = localSourceConsumed.get(sk) ?? 0n
            let remStr: string | null = null
            if (sRow?.remainingClaimAmount !== null && sRow?.remainingClaimAmount !== undefined) {
              const remDec = maxDecimal(
                ZERO_DEC,
                roundToMoney(parseMoney(sRow.remainingClaimAmount)).subtract(unitsToDec(priorConsumed)),
              )
              remStr = remDec.toString(2)
            }
            const allocUnits = roundToMoney(parseMoney(String(ia.allocated_amount))).units
            const priorInvSrcExp = localInvSourceExplicitConsumed.get(`${item.invoiceId}::${sk}`) ?? 0n
            const effectiveAllocUnits = allocUnits > priorInvSrcExp ? allocUnits - priorInvSrcExp : 0n
            return {
              sourceKey: sk,
              sourceType: ia.source_type as ArApSourceType,
              sourceId: String(ia.source_id),
              statementId: ia.statement_id ? String(ia.statement_id) : null,
              invoiceAllocatedAmount: unitsToDec(effectiveAllocUnits).toString(2),
              sourceRemainingClaim: remStr,
            }
          })

        // P0-3: Enforce BOTH real-time invoice remaining balance AND unified remaining claim across linked sources!
        const capInfo = computeMaxAdditionalInvoiceSettlement({
          invoiceEffectiveNetAmount: invEffectiveNet.toString(2),
          invoiceSettledAmount: invSettledEffective.toString(2),
          linkedSources: linkedSourceInfos,
        })
        const maxCollectible = parseMoney(capInfo.maxCollectible)
        if (amtDec.units > maxCollectible.units) {
          throw new HttpError(
            409,
            `发票 ${inv.code} 本次核销金额（${amtDec.toString(2)}）超出可收付上限（${maxCollectible.toString(2)}；已扣除同票及同源单既有的核销与直结）`,
          )
        }

        // 2A: Validate optional explicitSourceBreakdown (finance explicitly picks which orders to clear first)
        let validatedBreakdown: ExplicitSourceBreakdownItem[] | null = null
        if (item.explicitSourceBreakdown && item.explicitSourceBreakdown.length > 0) {
          const linkedBySk = new Map(linkedSourceInfos.map((l) => [l.sourceKey, l]))
          const breakdownConsumedBySk = new Map<string, bigint>()
          let bSum = ZERO_DEC
          validatedBreakdown = []
          for (const bItem of item.explicitSourceBreakdown) {
            const sk = sourceKey(bItem.sourceType, bItem.sourceId)
            const linked = linkedBySk.get(sk)
            if (!linked) {
              throw new HttpError(400, `按单指定清分的源单 ${sk} 不属于发票 ${inv.code} 的关联源单`)
            }
            const bAmt = roundToMoney(parseMoney(bItem.amount, '按单指定核销额'))
            if (bAmt.units <= 0n) throw new HttpError(400, '按单指定核销额必须大于 0')
            const alreadyInBreakdown = breakdownConsumedBySk.get(sk) ?? 0n
            if (linked.sourceRemainingClaim !== null) {
              const sRem = parseMoney(linked.sourceRemainingClaim)
              if (alreadyInBreakdown + bAmt.units > sRem.units) {
                throw new HttpError(409, `按单指定核销额（${bAmt.toString(2)}）超出该订单剩余债权（${sRem.toString(2)}）`)
              }
            }
            const invAllocRem = parseMoney(linked.invoiceAllocatedAmount)
            if (alreadyInBreakdown + bAmt.units > invAllocRem.units) {
              throw new HttpError(409, `按单指定核销额（${bAmt.toString(2)}）超出该订单在本发票上的可核销分摊额（${invAllocRem.toString(2)}）`)
            }
            breakdownConsumedBySk.set(sk, alreadyInBreakdown + bAmt.units)
            bSum = bSum.add(bAmt)
            validatedBreakdown.push({ sourceType: bItem.sourceType, sourceId: bItem.sourceId, amount: bAmt.toString(2) })
          }
          if (bSum.units !== amtDec.units) {
            throw new HttpError(400, `按单指定核销合计（${bSum.toString(2)}）必须等于该发票本次核销总额（${amtDec.toString(2)}）`)
          }
          for (const [sk, u] of breakdownConsumedBySk.entries()) {
            localSourceConsumed.set(sk, (localSourceConsumed.get(sk) ?? 0n) + u)
            const invSrcKey = `${item.invoiceId}::${sk}`
            localInvSourceExplicitConsumed.set(invSrcKey, (localInvSourceExplicitConsumed.get(invSrcKey) ?? 0n) + u)
          }
        } else if (linkedSourceInfos.length > 0) {
          // Implicit invoice settlement: deduct proportional share from localSourceConsumed so subsequent lines in the SAME request cannot exceed source claim!
          const weightRows = linkedSourceInfos
            .map((l) => {
              const allocDec = parseMoney(l.invoiceAllocatedAmount)
              const remCap = l.sourceRemainingClaim !== null ? minDecimal(allocDec, parseMoney(l.sourceRemainingClaim)) : allocDec
              return { key: l.sourceKey, weight: remCap }
            })
            .filter((w) => w.weight.units > 0n)
          if (weightRows.length > 0) {
            const dist = allocateSignedMoneyByWeights(amtDec, weightRows)
            for (const [sk, shareStr] of dist.entries()) {
              const u = roundToMoney(parseMoney(shareStr)).units
              localSourceConsumed.set(sk, (localSourceConsumed.get(sk) ?? 0n) + u)
            }
          }
        }

        // Update real-time invoice consumption tracker immediately!
        localInvoiceConsumed.set(item.invoiceId, priorInvConsumed + amtDec.units)

        await client.query(
          `INSERT INTO ar_ap_payment_allocations (
             id, payment_id, target_kind, entry_kind, invoice_id, explicit_source_breakdown,
             allocated_amount, effective_date, is_active, allocated_by_auth_user_id
           ) VALUES ($1,$2,'invoice',$3,$4,$5::jsonb,$6,$7,true,$8)`,
          [
            randomUUID(),
            paymentId,
            entryKind,
            item.invoiceId,
            validatedBreakdown ? JSON.stringify(validatedBreakdown) : null,
            amtDec.toString(2),
            effectiveDate,
            actor.authUserId,
          ],
        )

        affectedInvoiceIds.add(item.invoiceId)
        for (const l of linkedSourceInfos) {
          affectedSources.push({ sourceType: l.sourceType, sourceId: l.sourceId })
          if (l.statementId) affectedStatementIds.add(l.statementId)
        }
      } else if (item.targetKind === 'source_direct') {
        if (!item.sourceType || !item.sourceId) {
          throw new HttpError(400, '源单直结核销必须指定 sourceType 和 sourceId')
        }
        const sk = sourceKey(item.sourceType, item.sourceId)
        const sRow = ledgerMap.get(sk)
        if (!sRow) throw new HttpError(404, `目标源单 ${sk} 不存在或方向不匹配`)
        if (
          sRow.valuation.ownEntityId !== ownEntityId ||
          sRow.valuation.partyId !== partyId ||
          sRow.valuation.currency !== currency
        ) {
          throw new HttpError(409, `源单 ${sRow.valuation.reference} 的我方主体、往来主体或币种与收付款流水不一致`)
        }
        if (sRow.remainingClaimAmount === null) {
          throw new HttpError(400, `源单 ${sRow.valuation.reference} 尚缺少含税应结金额依据，无法直接核销`)
        }
        const priorConsumed = localSourceConsumed.get(sk) ?? 0n
        const remaining = maxDecimal(
          ZERO_DEC,
          parseMoney(sRow.remainingClaimAmount).subtract(unitsToDec(priorConsumed)),
        )
        if (amtDec.units > remaining.units) {
          throw new HttpError(
            409,
            `源单 ${sRow.valuation.reference} 直结核销金额（${amtDec.toString(2)}）超出其剩余债权（${remaining.toString(2)}）`,
          )
        }

        await client.query(
          `INSERT INTO ar_ap_payment_allocations (
             id, payment_id, target_kind, entry_kind, source_type, source_id,
             allocated_amount, effective_date, is_active, allocated_by_auth_user_id
           ) VALUES ($1,$2,'source_direct',$3,$4,$5,$6,$7,true,$8)`,
          [
            randomUUID(),
            paymentId,
            entryKind,
            item.sourceType,
            item.sourceId,
            amtDec.toString(2),
            effectiveDate,
            actor.authUserId,
          ],
        )
        localSourceConsumed.set(sk, priorConsumed + amtDec.units)
        affectedSources.push({ sourceType: item.sourceType, sourceId: item.sourceId })
        if (sRow.statementId) affectedStatementIds.add(sRow.statementId)
      } else {
        throw new HttpError(400, '暂仅支持按发票（invoice）或源单（source_direct）核销')
      }

      available = available.subtract(amtDec)
    }

    for (const invId of affectedInvoiceIds) await this.recomputeInvoiceStatus(client, invId)
    await this.recomputePaymentStatus(client, paymentId)
    for (const sid of affectedStatementIds) await this.recomputeStatementRollups(client, sid)
    await this.syncPactaProjectionsForSources(client, affectedSources)
  }

  async reversePaymentAllocation(
    actor: RicherActor,
    allocationId: string,
    input: { reason: string; effectiveDate?: string },
  ) {
    this.assertManagePermission(actor)
    const cleanReason = input.reason.trim()
    if (!cleanReason) throw new HttpError(400, '反核销必须填写原因')
    const effDate = input.effectiveDate ? assertDate(input.effectiveDate, '反核销生效日') : todayShanghaiDate()

    const paymentId = await this.withTransaction(async (client) => {
      const alloc = (
        await client.query<QueryResultRow>(
          `SELECT * FROM ar_ap_payment_allocations WHERE id = $1 FOR UPDATE`,
          [allocationId],
        )
      ).rows[0]
      if (!alloc || !alloc.is_active) throw new HttpError(404, '有效核销记录不存在')
      if (alloc.transferred_to_allocation_id) {
        throw new HttpError(409, '该直结核销已结转至发票，请先反核销对应的发票核销记录')
      }

      const payment = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_payments WHERE id = $1 FOR UPDATE`, [alloc.payment_id])
      ).rows[0]
      if (!payment) throw new HttpError(404, '关联收付款流水不存在')

      await acquireAdvisoryXactLock(client, `ar_ap:${payment.own_entity_id}:${payment.party_id}:${payment.currency}`)

      const legacyScope = await this.collectLegacyScopeIdsForPaymentTargets(client, payment.direction as ArApDirection, {
        prelinkedContractId: payment.prelinked_contract_id ? String(payment.prelinked_contract_id) : null,
        invoiceIds: alloc.invoice_id ? [String(alloc.invoice_id)] : [],
        sourceDirectTargets:
          alloc.source_type && alloc.source_id
            ? [{ sourceType: String(alloc.source_type), sourceId: String(alloc.source_id) }]
            : [],
      })

      // P1-1: Block backdating reversal into a closed period (new statements OR legacy settlement_periods)!
      await this.assertBusinessDateNotInClosedPeriod(client, {
        effectiveDate: effDate,
        direction: payment.direction as ArApDirection,
        ownEntityId: String(payment.own_entity_id),
        partyId: String(payment.party_id),
        currency: payment.currency as ArApCurrency,
        contractIds: legacyScope.contractIds,
        executionIds: legacyScope.executionIds,
        actionLabel: '反核销',
      })

      await client.query(
        `UPDATE ar_ap_payment_allocations
         SET is_active = false,
             void_reason = $2,
             voided_at = now(),
             voided_by_auth_user_id = $3,
             reverse_effective_date = $4
         WHERE id = $1`,
        [allocationId, cleanReason, actor.authUserId, effDate],
      )

      // If this was a direct_transfer allocation, restore the original source_direct allocation's transfer flag?
      // No — clear transferred_to_allocation_id on the prior source_direct only if user explicitly wants to unlink;
      // Wait: if we reverse a direct_transfer invoice allocation, restoring the source_direct row would still leave it settled;
      // instead also clear transferred_to_allocation_id only if it pointed here so the direct settlement stays consistent.
      await client.query(
        `UPDATE ar_ap_payment_allocations SET transferred_to_allocation_id = NULL WHERE transferred_to_allocation_id = $1`,
        [allocationId],
      )

      const affectedSources: Array<{ sourceType: ArApSourceType; sourceId: string }> = []
      const affectedStmtIds = new Set<string>()
      if (alloc.invoice_id) {
        await this.recomputeInvoiceStatus(client, String(alloc.invoice_id))
        const invAllocs = (
          await client.query<QueryResultRow>(
            `SELECT statement_id, source_type, source_id FROM ar_ap_invoice_allocations WHERE invoice_id = $1 AND is_active = true`,
            [alloc.invoice_id],
          )
        ).rows
        for (const ia of invAllocs) {
          if (ia.source_type && ia.source_id) {
            affectedSources.push({ sourceType: ia.source_type as ArApSourceType, sourceId: String(ia.source_id) })
          }
          if (ia.statement_id) affectedStmtIds.add(String(ia.statement_id))
        }
      }
      if (alloc.source_type && alloc.source_id) {
        affectedSources.push({ sourceType: alloc.source_type as ArApSourceType, sourceId: String(alloc.source_id) })
      }

      await this.recomputePaymentStatus(client, String(alloc.payment_id))
      for (const sid of affectedStmtIds) await this.recomputeStatementRollups(client, sid)
      await this.syncPactaProjectionsForSources(client, affectedSources)
      await this.writeAudit(client, actor, 'ar_ap.payment_allocation.reversed', 'ar_ap_payment_allocation', allocationId, cleanReason)
      return String(alloc.payment_id)
    })

    return this.getPayment(actor, paymentId)
  }

  async voidPayment(actor: RicherActor, paymentId: string, reason: string, effectiveDate?: string) {
    this.assertManagePermission(actor)
    const cleanReason = reason.trim()
    if (!cleanReason) throw new HttpError(400, '作废收付款流水必须填写原因')
    const effDate = effectiveDate ? assertDate(effectiveDate, '作废生效日') : todayShanghaiDate()

    await this.withTransaction(async (client) => {
      const payment = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_payments WHERE id = $1 FOR UPDATE`, [paymentId])
      ).rows[0]
      if (!payment) throw new HttpError(404, '收付款流水不存在')
      if (payment.status === 'voided') return

      const activeAlloc = await client.query(
        `SELECT 1 FROM ar_ap_payment_allocations WHERE payment_id = $1 AND is_active = true LIMIT 1`,
        [paymentId],
      )
      if (activeAlloc.rowCount) throw new HttpError(409, '该流水存在有效核销记录，请先全部反核销后再作废')

      const activeRefund = await client.query(
        `SELECT 1 FROM ar_ap_payments WHERE original_payment_id = $1 AND status <> 'voided' LIMIT 1`,
        [paymentId],
      )
      if (activeRefund.rowCount) throw new HttpError(409, '该流水存在有效退款记录，请先处理退款后再作废')

      await this.assertBusinessDateNotInClosedPeriod(client, {
        effectiveDate: effDate,
        direction: payment.direction as ArApDirection,
        ownEntityId: String(payment.own_entity_id),
        partyId: String(payment.party_id),
        currency: payment.currency as ArApCurrency,
        actionLabel: '收付款作废',
      })

      await client.query(
        `UPDATE ar_ap_payments
         SET status = 'voided', void_reason = $2, voided_at = now(), voided_by_auth_user_id = $3, updated_at = now()
         WHERE id = $1`,
        [paymentId, cleanReason, actor.authUserId],
      )
      await this.writeAudit(client, actor, 'ar_ap.payment.voided', 'ar_ap_payment', paymentId, cleanReason)
    })

    return this.getPayment(actor, paymentId)
  }

  // =========================================================================
  // Rollup helpers (called inside active transactions)
  // =========================================================================

  async recomputeInvoiceStatus(client: ArApQueryable, invoiceId: string): Promise<void> {
    const inv = (await client.query<QueryResultRow>(`SELECT * FROM ar_ap_invoices WHERE id = $1`, [invoiceId])).rows[0]
    if (!inv || inv.status === 'voided') return

    const payRows = (
      await client.query<QueryResultRow & { allocated_amount: string }>(
        `SELECT pa.allocated_amount
         FROM ar_ap_payment_allocations pa
         JOIN ar_ap_payments p ON p.id = pa.payment_id
         WHERE pa.invoice_id = $1 AND pa.target_kind = 'invoice' AND pa.is_active = true AND p.status <> 'voided'`,
        [invoiceId],
      )
    ).rows
    const refundRows = (
      await client.query<QueryResultRow & { allocated_amount: string }>(
        `SELECT pa.allocated_amount
         FROM ar_ap_payment_allocations pa
         JOIN ar_ap_payments p ON p.id = pa.payment_id
         WHERE pa.invoice_id = $1 AND pa.target_kind = 'payment_refund' AND pa.is_active = true AND p.status <> 'voided'`,
        [invoiceId],
      )
    ).rows
    const grossSettled = payRows.reduce((s, r) => s.add(roundToMoney(parseMoney(r.allocated_amount))), ZERO_DEC)
    const refunded = refundRows.reduce((s, r) => s.add(roundToMoney(parseMoney(r.allocated_amount))), ZERO_DEC)
    const netSettled = maxDecimal(ZERO_DEC, grossSettled.subtract(refunded))

    const redRows = (
      await client.query<QueryResultRow & { total_amount: string }>(
        `SELECT total_amount FROM ar_ap_invoices
         WHERE original_invoice_id = $1 AND invoice_nature = 'red_credit' AND status <> 'voided'`,
        [invoiceId],
      )
    ).rows
    const redAbs = redRows.reduce((s, r) => s.add(absDecimal(roundToMoney(parseMoney(r.total_amount)))), ZERO_DEC)

    let nextStatus = 'posted'
    if (inv.invoice_nature === 'normal') {
      const baseTotal =
        inv.total_amount !== null && inv.total_amount !== undefined
          ? roundToMoney(parseMoney(String(inv.total_amount)))
          : null
      if (baseTotal !== null) {
        const effectiveNet = maxDecimal(ZERO_DEC, baseTotal.subtract(redAbs))
        if (netSettled.units >= effectiveNet.units && effectiveNet.units >= 0n) {
          nextStatus = 'settled'
        } else if (netSettled.units > 0n) {
          nextStatus = 'partially_settled'
        } else {
          nextStatus = 'posted'
        }
      } else {
        // Opening import invoice with pending_verification total_amount: never auto-mark settled until confirmed!
        nextStatus = netSettled.units > 0n ? 'partially_settled' : 'posted'
      }
    }

    await client.query(
      `UPDATE ar_ap_invoices SET settled_amount = $2, status = $3, updated_at = now() WHERE id = $1`,
      [invoiceId, netSettled.toString(2), nextStatus],
    )
  }

  async recomputePaymentStatus(client: ArApQueryable, paymentId: string): Promise<void> {
    const payment = (await client.query<QueryResultRow>(`SELECT * FROM ar_ap_payments WHERE id = $1`, [paymentId])).rows[0]
    if (!payment || payment.status === 'voided' || payment.payment_kind === 'refund') return

    // Count only live allocations (excluding source_direct rows already transferred to an invoice so we never double-count)
    const allocRows = (
      await client.query<QueryResultRow & { allocated_amount: string }>(
        `SELECT allocated_amount
         FROM ar_ap_payment_allocations
         WHERE payment_id = $1 AND is_active = true AND transferred_to_allocation_id IS NULL`,
        [paymentId],
      )
    ).rows
    const refundRows = (
      await client.query<QueryResultRow & { allocated_amount: string; target_allocation_id: string | null }>(
        `SELECT pa.allocated_amount, pa.target_allocation_id
         FROM ar_ap_payment_allocations pa
         JOIN ar_ap_payments p ON p.id = pa.payment_id
         WHERE pa.target_payment_id = $1 AND pa.target_kind = 'payment_refund' AND pa.is_active = true AND p.status <> 'voided'`,
        [paymentId],
      )
    ).rows

    const total = roundToMoney(parseMoney(String(payment.total_amount)))
    const grossAlloc = allocRows.reduce((s, r) => s.add(roundToMoney(parseMoney(r.allocated_amount))), ZERO_DEC)
    const refunded = refundRows.reduce((s, r) => s.add(roundToMoney(parseMoney(r.allocated_amount))), ZERO_DEC)
    const refundedFromAllocated = refundRows
      .filter((r) => Boolean(r.target_allocation_id))
      .reduce((s, r) => s.add(roundToMoney(parseMoney(r.allocated_amount))), ZERO_DEC)
    const effectiveAlloc = minDecimal(total, maxDecimal(ZERO_DEC, grossAlloc.subtract(refundedFromAllocated)))
    const used = effectiveAlloc.add(refunded)

    const nextStatus = used.units <= 0n ? 'unallocated' : used.units >= total.units ? 'allocated' : 'partially_allocated'
    await client.query(
      `UPDATE ar_ap_payments
       SET allocated_amount = $2, refunded_amount = $3, status = $4, updated_at = now()
       WHERE id = $1`,
      [paymentId, effectiveAlloc.toString(2), refunded.toString(2), nextStatus],
    )
  }

  async recomputeStatementRollups(client: ArApQueryable, statementId: string): Promise<void> {
    const stmt = (await client.query<QueryResultRow>(`SELECT * FROM ar_ap_statements WHERE id = $1`, [statementId])).rows[0]
    if (!stmt || stmt.status === 'voided') return

    const lines = (
      await client.query<QueryResultRow>(
        `SELECT source_type, source_id FROM ar_ap_statement_lines WHERE statement_id = $1 AND is_active_head = true`,
        [statementId],
      )
    ).rows
    if (lines.length === 0) return

    const ledgerMap = await this.computeSourceLedgerMap(client, { direction: stmt.direction as ArApDirection })
    let invoiced = ZERO_DEC
    let settled = ZERO_DEC
    for (const l of lines) {
      const row = ledgerMap.get(sourceKey(String(l.source_type), String(l.source_id)))
      if (!row) continue
      invoiced = invoiced.add(maxDecimal(ZERO_DEC, parseMoney(row.netInvoicedAmount)))
      settled = settled.add(maxDecimal(ZERO_DEC, parseMoney(row.settledOnSourceAmount)))
    }
    await client.query(
      `UPDATE ar_ap_statements SET invoiced_amount = $2, settled_amount = $3, updated_at = now() WHERE id = $1`,
      [statementId, invoiced.toString(2), settled.toString(2)],
    )
  }
}
