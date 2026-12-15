import { createHmac } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  safeCoreTableColumns,
  safeCoreTableExists,
  toDateOnly,
} from '@trada/core-db/folio-read'
import { isCompanyContractOnlyBusinessCost } from '@trada/core-db/richer-finance'
import {
  formatFenToMoney,
  summarizeBusinessCostEntries,
} from '@trada/core-db/pacta-fulfillment'
import {
  parseMoney,
  roundToMoney,
  ZERO_DEC,
} from './arApLedgerMath.js'
import { DecimalValue } from './decimal.js'
import {
  isGlobalReader,
  isOwnerVisibleToActor,
  type RicherActor,
} from './domain.js'
import { HttpError } from './httpError.js'

export type LineageQueryable = Pick<Pool | PoolClient, 'query'>

export type LineageAnchorType =
  | 'deal'
  | 'contract'
  | 'execution'
  | 'business_cost'
  | 'contract_amount_item'
  | 'invoice'
  | 'statement'
  | 'payment'

export const VALID_LINEAGE_ANCHOR_TYPES = new Set<LineageAnchorType>([
  'deal',
  'contract',
  'execution',
  'business_cost',
  'contract_amount_item',
  'invoice',
  'statement',
  'payment',
])

export type LineageLane = 'folio' | 'pacta' | 'richer'

export type LineageDimension =
  | 'contract'
  | 'fulfillment'
  | 'cost'
  | 'invoice'
  | 'settlement'
  | 'lock'
  | 'currency'

export type LineageNodeKind =
  | 'deal'
  | 'contract'
  | 'execution'
  | 'business_cost'
  | 'contract_amount_item'
  | 'invoice'
  | 'statement'
  | 'payment'
  | 'collapsed_group'

export type LineageEntityKind = Exclude<LineageNodeKind, 'collapsed_group'>

export type LineageTone = 'neutral' | 'info' | 'ok' | 'warning' | 'danger'

export type LineageMoneyItem = {
  label: string
  amount: string | null
  currency: string | null
  missingReason?: string | null
  emphasis?: 'primary' | 'secondary' | 'positive' | 'negative'
}

export type LineageWaterline = {
  label: string
  unit: string
  total: string | null
  filled: string | null
  inTransit?: string | null
  remaining: string | null
  percent: number | null
  overDispatched?: boolean
}

export type LineageLockTag = {
  code: string
  label: string
}

export type LineageNodeDto = {
  id: string
  kind: LineageNodeKind
  entityId: string | null
  lane: LineageLane
  dimension: LineageDimension
  isAnchor: boolean
  masked: boolean
  partiallyMasked: boolean
  code: string
  title: string
  subtitle: string | null
  statusLabel: string
  statusTone: LineageTone
  dateLabel: string | null
  ownEntityName: string | null
  counterpartyName: string | null
  currency: string | null
  isForeignCurrency: boolean
  hasMissingValue: boolean
  waterline: LineageWaterline | null
  amounts: LineageMoneyItem[]
  locks: LineageLockTag[]
  badges: Array<{ label: string; tone: LineageTone }>
  details: Array<{ label: string; value: string }>
  collapsed?: {
    groupKey: string
    collapsedKind: LineageEntityKind
    totalCount: number
    shownCount: number
    remainingCount: number
    maskedCount: number
    totalsByCurrency: Array<{ currency: string; amount: string }>
  }
}

export type LineageEdgeStyle = 'solid' | 'dashed' | 'dashdot' | 'lock' | 'broken'

export type LineageEdgeDto = {
  id: string
  source: string
  target: string
  relation: string
  label: string | null
  style: LineageEdgeStyle
  dimension: LineageDimension
  masked: boolean
}

export type CurrencyBucketTotal = {
  currency: string
  amount: string | null
  missingReason?: string | null
}

export type LineageProfitLayerDto = {
  layer: 'estimated' | 'fulfillment' | 'verified'
  label: string
  revenueByCurrency: CurrencyBucketTotal[]
  purchaseCostByCurrency: CurrencyBucketTotal[]
  businessCostByCurrency: CurrencyBucketTotal[]
  grossMarginByCurrency: CurrencyBucketTotal[]
  hasMissingValuation: boolean
  note: string | null
}

export type LineageSummaryDto = {
  totalDiscoveredNodes: number
  returnedNodes: number
  collapsedNodeCount: number
  maskedNodeCount: number
  truncated: boolean
  truncationReason: string | null
  isMultiCurrency: boolean
  currencies: string[]
  hasMissingValuation: boolean
  revenueByCurrency: CurrencyBucketTotal[]
  purchaseCostByCurrency: CurrencyBucketTotal[]
  businessCostByCurrency: CurrencyBucketTotal[]
  grossMarginByCurrency: CurrencyBucketTotal[]
  invoicedByCurrency: CurrencyBucketTotal[]
  settledByCurrency: CurrencyBucketTotal[]
  profitLayers: {
    estimated: LineageProfitLayerDto
    fulfillment: LineageProfitLayerDto
    verified: LineageProfitLayerDto
  }
}

export type TradeLineageGraphDto = {
  anchor: {
    anchorType: LineageAnchorType
    anchorId: string
    nodeId: string
    code: string
    title: string
  }
  scopeMode: 'global' | 'reporting_tree'
  hasMaskedNodes: boolean
  nodes: LineageNodeDto[]
  edges: LineageEdgeDto[]
  summary: LineageSummaryDto
}

export type LineageGroupPageDto = {
  groupKey: string
  offset: number
  limit: number
  totalCount: number
  remainingCount: number
  nodes: LineageNodeDto[]
  edges: LineageEdgeDto[]
}

const DEFAULT_MAX_NODES = 200
const HARD_MAX_NODES = 200
const DEFAULT_GROUP_VISIBLE_LIMIT = 5
const HARD_FETCH_LIMIT = 400
const DEFAULT_GROUP_PAGE_LIMIT = 20
const MAX_GROUP_PAGE_LIMIT = 50

const COST_TYPE_LABELS: Record<string, string> = {
  freight: '运费',
  warehousing: '仓储费',
  handling: '装卸搬运费',
  customs: '报关清关费',
  inspection: '检验检疫费',
  insurance: '保险费',
  commission: '佣金/代理费',
  sample: '样品费',
  other: '其他杂费',
}

const BORNE_BY_LABELS: Record<string, string> = {
  company: '我方承担',
  supplier: '供应商承担',
  customer: '客户承担',
}

const CONTRACT_STATUS_META: Record<string, { label: string; tone: LineageTone }> = {
  draft: { label: '待核对', tone: 'neutral' },
  effective: { label: '已生效', tone: 'ok' },
  terminated: { label: '已终止', tone: 'danger' },
  expired: { label: '已到期', tone: 'warning' },
  archived: { label: '已归档', tone: 'neutral' },
}

const STATEMENT_STATUS_META: Record<string, { label: string; tone: LineageTone }> = {
  draft: { label: '草稿', tone: 'neutral' },
  under_review: { label: '核对中', tone: 'info' },
  confirmed: { label: '已确认锁账', tone: 'ok' },
  reopened: { label: '已重开', tone: 'warning' },
  voided: { label: '已作废', tone: 'danger' },
}

const INVOICE_STATUS_META: Record<string, { label: string; tone: LineageTone }> = {
  draft: { label: '草稿', tone: 'neutral' },
  posted: { label: '已入账', tone: 'info' },
  partially_settled: { label: '部分核销', tone: 'warning' },
  settled: { label: '已结清', tone: 'ok' },
  voided: { label: '已作废', tone: 'danger' },
}

const PAYMENT_STATUS_META: Record<string, { label: string; tone: LineageTone }> = {
  unallocated: { label: '待核销', tone: 'neutral' },
  partially_allocated: { label: '部分核销', tone: 'warning' },
  allocated: { label: '已核销', tone: 'ok' },
  voided: { label: '已作废', tone: 'danger' },
}

const AMOUNT_TYPE_LABELS: Record<string, string> = {
  compensation: '质量/货损赔付',
  penalty: '违约金',
  price_difference: '价差调整',
  discount_refund: '折让/返利',
  termination_compensation: '终止补偿',
  rescission_compensation: '解除补偿',
  other: '其他特殊单',
}

const AMOUNT_STATUS_META: Record<string, { label: string; tone: LineageTone }> = {
  expected: { label: '待确认', tone: 'warning' },
  confirmed: { label: '已财务确认', tone: 'info' },
  received: { label: '已收款', tone: 'ok' },
  paid: { label: '已付款', tone: 'ok' },
}

const KIND_LABELS: Record<LineageEntityKind, string> = {
  deal: '合同归组',
  contract: '合同',
  execution: '履约订单',
  business_cost: '业务费用',
  contract_amount_item: '特殊单',
  invoice: '财务发票',
  statement: '账期对账单',
  payment: '收付款水单',
}

const KIND_LANE: Record<LineageEntityKind, LineageLane> = {
  deal: 'richer',
  contract: 'folio',
  execution: 'pacta',
  business_cost: 'pacta',
  contract_amount_item: 'richer',
  invoice: 'richer',
  statement: 'richer',
  payment: 'richer',
}

const KIND_DIMENSION: Record<LineageEntityKind, LineageDimension> = {
  deal: 'contract',
  contract: 'contract',
  execution: 'fulfillment',
  business_cost: 'cost',
  contract_amount_item: 'settlement',
  invoice: 'invoice',
  statement: 'settlement',
  payment: 'settlement',
}

// =========================================================================
// DB Row Types
// =========================================================================

type DealRow = QueryResultRow & {
  id: string
  code: string
  name: string | null
  trade_type: string | null
  owner_auth_user_id: string
  currency: string | null
  status: string
  committed_quantity: string | null
  execution_start_date: string | Date | null
  execution_end_date: string | Date | null
}

type ContractRow = QueryResultRow & {
  id: string
  deal_id: string | null
  direction: string
  document_nature: string | null
  contract_structure: string | null
  parent_contract_id: string | null
  addendum_mode: string | null
  quota_deduction_basis: string | null
  own_entity_id: string | null
  party_id: string | null
  contract_number: string
  title: string | null
  folio_contract_id: string | null
  folio_code: string | null
  currency: string | null
  quantity: string | null
  quantity_unit: string | null
  pricing_mode: string | null
  unit_price: string | null
  total_amount: string | null
  tax_basis: string | null
  tax_rate: string | null
  status: string
  signed_date: string | Date | null
  effective_date: string | Date | null
  owner_auth_user_id: string | null
}

type ContractRevisionRow = QueryResultRow & {
  id: string
  contract_id: string
  currency: string | null
  unit_price: string | null
  total_amount: string | null
  tax_basis: string | null
  tax_rate: string | null
}

type ContractLineRow = QueryResultRow & {
  id: string
  contract_id: string
  product_id: string
  quantity: string | null
  quantity_unit: string | null
  pricing_mode: string | null
  unit_price: string | null
  total_amount: string | null
  tax_rate: string | null
  tax_basis: string | null
  valid_from: string | Date | null
  valid_to: string | Date | null
  sort_order: number
}

type ExecutionRow = QueryResultRow & {
  id: string
  deal_id: string | null
  purchase_contract_id: string | null
  sale_contract_id: string | null
  purchase_contract_revision_id: string | null
  sale_contract_revision_id: string | null
  pacta_fulfillment_line_id: string | null
  pacta_vehicle_group_id: string | null
  pacta_batch_code: string | null
  pacta_vehicle_group_code: string | null
  purchase_fulfillment_role: string | null
  cost_source_mode: string | null
  explicit_fx_rate: string | null
  frozen_purchase_unit_price: string | null
  frozen_sale_unit_price: string | null
  ordered_quantity: string | null
  pickup_quantity: string | null
  received_quantity: string | null
  quantity: string
  quantity_unit: string | null
  unit_weight_kg: string | null
  settlement_qty_status: string | null
  execution_date: string | Date
  reference: string
  created_by_auth_user_id: string
}

type ProfitSnapshotRow = QueryResultRow & {
  execution_id: string
  revision: number
  tax_basis: string
  quantity: string
  revenue_amount: string
  purchase_cost_amount: string
  freight_cost_amount: string
  allocated_direct_cost_amount: string
  contribution_margin_amount: string
  contribution_margin_rate: string
}

type OtherCostRow = QueryResultRow & {
  id: string
  code: string | null
  reference_no: string | null
  legacy_freight_order_id: string | null
  deal_id: string | null
  contract_id: string | null
  contract_link_id: string | null
  cost_type: string
  label: string
  currency: string
  allocation_scope: string | null
  borne_by: string | null
  own_entity_id: string | null
  payee_party_id: string | null
  gross_amount: string | null
  external_shared_tonnage: string | null
  external_shared_amount: string | null
  created_by_auth_user_id: string
}

type OtherCostEntryRow = QueryResultRow & {
  id: string
  cost_item_id: string
  entry_type: string
  amount: string
  occurred_on: string | Date
  source_statement_id: string | null
  idempotency_key: string | null
  reversal_of_entry_id: string | null
}

type OtherCostOrderAllocRow = QueryResultRow & {
  id: string
  cost_item_id: string
  dispatch_batch_id: string | null
  fulfillment_line_id: string | null
  legacy_execution_id: string | null
  weight_ton: string | null
  allocated_amount: string
  effective_month: string | null
}

type OtherCostLedgerRow = QueryResultRow & {
  cost_item_id: string
  execution_id: string | null
  fulfillment_line_id: string | null
  deal_id: string | null
  currency: string
  effective_month: string
  delta_amount: string
  entry_kind: string
}

type OtherCostContractRow = QueryResultRow & {
  cost_item_id: string
  legal_contract_id: string
  source_role: string
}

type ContractAmountItemRow = QueryResultRow & {
  id: string
  contract_id: string | null
  execution_id: string | null
  amount_type: string
  financial_effect: string
  amount: string
  currency: string
  occurred_on: string | Date
  status: string
  reason: string
  created_by_auth_user_id: string
}

type StatementRow = QueryResultRow & {
  id: string
  code: string
  direction: string
  own_entity_id: string
  party_id: string
  currency: string
  period_start: string | Date
  period_end: string | Date
  due_date: string | Date | null
  status: string
  current_revision: number
  confirmed_gross_amount: string | null
  invoiced_amount: string
  settled_amount: string
  created_by_auth_user_id: string
}

type StatementLineRow = QueryResultRow & {
  id: string
  statement_id: string
  revision_number: number
  is_active_head: boolean
  source_type: string
  source_id: string
  legal_contract_id: string | null
  deal_id: string | null
  system_estimated_amount: string
  adjustment_amount: string
  confirmed_line_amount: string
}

type InvoiceRow = QueryResultRow & {
  id: string
  code: string
  direction: string
  invoice_nature: string
  original_invoice_id: string | null
  invoice_kind: string
  invoice_code: string | null
  invoice_number: string
  issue_date: string | Date | null
  due_date: string | Date | null
  own_entity_id: string
  party_id: string
  currency: string
  tax_exclusive_amount: string | null
  tax_amount: string | null
  tax_rate: string | null
  total_amount: string | null
  allocated_amount: string
  settled_amount: string
  status: string
  source_channel: string
  pacta_submission_id: string | null
  created_by_auth_user_id: string
}

type InvoiceAllocRow = QueryResultRow & {
  id: string
  invoice_id: string
  allocation_mode: string
  statement_id: string | null
  statement_line_id: string | null
  source_type: string | null
  source_id: string | null
  legal_contract_id: string | null
  allocated_amount: string
  is_active: boolean
}

type PaymentRow = QueryResultRow & {
  id: string
  code: string
  direction: string
  payment_kind: string
  original_payment_id: string | null
  payment_date: string | Date
  own_entity_id: string
  party_id: string
  currency: string
  total_amount: string
  allocated_amount: string
  refunded_amount: string
  prelinked_contract_id: string | null
  payment_method: string
  bank_reference: string
  status: string
  created_by_auth_user_id: string
}

type PaymentAllocRow = QueryResultRow & {
  id: string
  payment_id: string
  target_kind: string
  entry_kind: string
  invoice_id: string | null
  statement_id: string | null
  source_type: string | null
  source_id: string | null
  target_payment_id: string | null
  allocated_amount: string
  effective_date: string | Date
  is_active: boolean
}

type ContractLinkRow = QueryResultRow & {
  id: string
  deal_id: string
  purchase_contract_id: string
  sale_contract_id: string
}

type FolioSupplyLinkRow = QueryResultRow & {
  id: string
  purchase_contract_id: string | null
  sales_contract_id: string
  planned_quantity: string | null
  planned_unit: string | null
  cost_source_mode: string | null
}

type PactaProjectionRow = QueryResultRow & {
  target_kind: string
  target_id: string
  direction: string
  reconciliation_status: string
  invoice_status: string
  settlement_status: string
  is_locked: boolean
}

type VerifiedProfitDeclRow = QueryResultRow & {
  id: string
  deal_id: string
  month: string | Date
  currency: string
  revision: number
  components: unknown
}

type LegacySettlementLineRow = QueryResultRow & {
  id: string
  period_id: string
  deal_id: string | null
  legal_contract_id: string | null
  direction: string
  execution_id: string
  confirmed_amount: string
}

type LegacySettlementPeriodRow = QueryResultRow & {
  id: string
  legal_contract_id: string | null
  period_start: string | Date
  period_end: string | Date
}

// =========================================================================
// Pure Formatting, Precision Math & Deduction Helpers
// =========================================================================

function nodeIdOf(kind: LineageEntityKind, id: string): string {
  return `${kind}:${id}`
}

function toMoneyStr(value: DecimalValue): string {
  return roundToMoney(value).toString(2)
}

function safeMoneyStr(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null
  return toMoneyStr(parseMoney(String(value)))
}

function parseDecSafe(value: string | number | null | undefined): DecimalValue | null {
  if (value === null || value === undefined || value === '') return null
  try {
    return DecimalValue.parse(String(value).trim())
  } catch {
    return null
  }
}

/**
 * Formats quantities preserving up to 3 decimal places without 2-decimal money rounding.
 */
function toQtyStr(value: DecimalValue): string {
  const s = value.toString(3)
  return s.includes('.') ? s.replace(/\.?0+$/, '') || '0' : s
}

function addMoneyStr(a: string | null | undefined, b: string | null | undefined): string {
  const left = a ? parseMoney(a) : ZERO_DEC
  const right = b ? parseMoney(b) : ZERO_DEC
  return toMoneyStr(left.add(right))
}

function subMoneyStr(a: string | null | undefined, b: string | null | undefined): string {
  const left = a ? parseMoney(a) : ZERO_DEC
  const right = b ? parseMoney(b) : ZERO_DEC
  return toMoneyStr(left.subtract(right))
}

function computePercent(filled: string | null, total: string | null): number | null {
  if (!filled || !total) return null
  const f = Number(filled)
  const t = Number(total)
  if (!Number.isFinite(f) || !Number.isFinite(t) || t <= 0) return null
  return Math.max(0, Math.min(100, Math.round((f / t) * 1000) / 10))
}

function toMonthStr(dateVal: string | Date | null | undefined): string | null {
  const d = toDateOnly(dateVal)
  return d ? d.slice(0, 7) : null
}

function uniq(values: Iterable<string | null | undefined>): string[] {
  const set = new Set<string>()
  for (const v of values) {
    if (v && v.trim()) set.add(v.trim())
  }
  return [...set]
}

/**
 * Parameterized IN (...) helper compatible with both PostgreSQL 16+ and pg-mem.
 * Chunks large lists (> 500) to avoid parameter limit overflow.
 */
async function queryIn<T extends QueryResultRow>(
  pool: LineageQueryable,
  sqlTemplate: string,
  values: readonly string[],
): Promise<T[]> {
  if (!values.length) return []
  const uniqueVals = uniq(values)
  if (!uniqueVals.length) return []
  const CHUNK_SIZE = 500
  if (uniqueVals.length <= CHUNK_SIZE) {
    const placeholders = uniqueVals.map((_, i) => `$${i + 1}`).join(', ')
    const sql = sqlTemplate.replaceAll('= ANY($1::text[])', `IN (${placeholders})`)
    return (await pool.query<T>(sql, uniqueVals)).rows
  }
  const out: T[] = []
  for (let i = 0; i < uniqueVals.length; i += CHUNK_SIZE) {
    const chunk = uniqueVals.slice(i, i + CHUNK_SIZE)
    const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(', ')
    const sql = sqlTemplate.replaceAll('= ANY($1::text[])', `IN (${placeholders})`)
    const rows = (await pool.query<T>(sql, chunk)).rows
    out.push(...rows)
  }
  return out
}

/**
 * Resolves the exact quantity an execution deducts against a given contract
 * strictly honoring direction, quota_deduction_basis, and purchase_fulfillment_role:
 * - Purchase side: `inventory_cost_trace` skips purchase quota deduction ONLY.
 *   `received` -> received_quantity ?? pickup_quantity ?? quantity;
 *   `outbound` / `auto_direction` -> pickup_quantity ?? quantity.
 * - Sale side: NEVER skipped by `inventory_cost_trace`!
 *   `outbound` -> pickup_quantity ?? quantity;
 *   `received` / `auto_direction` -> received_quantity ?? pickup_quantity ?? quantity.
 */
export function resolveContractDeductionQty(
  exec: Pick<ExecutionRow, 'purchase_fulfillment_role' | 'pickup_quantity' | 'received_quantity' | 'quantity'>,
  contract: Pick<ContractRow, 'direction' | 'quota_deduction_basis'>,
): DecimalValue | null {
  const basis = contract.quota_deduction_basis ?? 'auto_direction'
  if (contract.direction === 'purchase') {
    if (exec.purchase_fulfillment_role === 'inventory_cost_trace') return null
    const raw =
      basis === 'received'
        ? exec.received_quantity ?? exec.pickup_quantity ?? exec.quantity
        : exec.pickup_quantity ?? exec.quantity
    return parseDecSafe(raw)
  }
  // Sale side (or other): never skipped by inventory_cost_trace
  const raw =
    basis === 'outbound'
      ? exec.pickup_quantity ?? exec.quantity
      : exec.received_quantity ?? exec.pickup_quantity ?? exec.quantity
  return parseDecSafe(raw)
}

/**
 * Resolves execution currency strictly matching `postgresReports.ts` frozen revision precedence:
 * saleRev.currency ?? saleContract.currency ?? purchaseRev.currency ?? purchaseContract.currency ?? deal.currency
 */
function resolveExecutionCurrency(
  exec: ExecutionRow,
  revisions: Map<string, ContractRevisionRow>,
  contracts: Map<string, ContractRow>,
  deals: Map<string, DealRow>,
): {
  currency: string | null
  saleCurrency: string | null
  buyCurrency: string | null
  isCrossCurrency: boolean
  missingFx: boolean
} {
  const saleRev = exec.sale_contract_revision_id ? revisions.get(exec.sale_contract_revision_id) ?? null : null
  const buyRev = exec.purchase_contract_revision_id ? revisions.get(exec.purchase_contract_revision_id) ?? null : null
  const saleC = exec.sale_contract_id ? contracts.get(exec.sale_contract_id) ?? null : null
  const buyC = exec.purchase_contract_id ? contracts.get(exec.purchase_contract_id) ?? null : null
  const deal = exec.deal_id ? deals.get(exec.deal_id) ?? null : null
  const saleCurrency = saleRev?.currency ?? saleC?.currency ?? null
  const buyCurrency = buyRev?.currency ?? buyC?.currency ?? null
  const currency = saleCurrency ?? buyCurrency ?? deal?.currency ?? null
  const isCrossCurrency = Boolean(saleCurrency && buyCurrency && saleCurrency !== buyCurrency)
  const missingFx = isCrossCurrency && !exec.explicit_fx_rate
  return { currency, saleCurrency, buyCurrency, isCrossCurrency, missingFx }
}

/**
 * Deterministic opaque node ID generator for masked entities so NO raw business primary key
 * ever leaks into node.id, edge.id, edge.source, or edge.target.
 */
function createOpaqueIdMapper(
  actor: RicherActor,
  anchorType: LineageAnchorType,
  anchorId: string,
) {
  const secret = `trada-lineage-opaque:${actor.authUserId}:${anchorType}:${anchorId}`
  const cache = new Map<string, string>()
  return (kind: LineageEntityKind, rawId: string, isMasked: boolean): string => {
    if (!isMasked) return nodeIdOf(kind, rawId)
    const key = `${kind}:${rawId}`
    const existing = cache.get(key)
    if (existing) return existing
    const digest = createHmac('sha256', secret).update(key).digest('hex').slice(0, 12)
    const opaque = `masked:${kind}:${digest}`
    cache.set(key, opaque)
    return opaque
  }
}

// =========================================================================
// Schema Capability Detection
// =========================================================================

interface SchemaCapabilities {
  dealCols: Set<string>
  hasOtherCostItems: boolean
  otherCostCols: Set<string>
  hasOtherCostEntries: boolean
  otherCostEntryCols: Set<string>
  hasOtherCostOrderAllocs: boolean
  hasOtherCostLedger: boolean
  hasOtherCostContracts: boolean
  hasContractAmountItems: boolean
  amountItemHasDeletedAt: boolean
  execHasDeletedAt: boolean
  execCols: Set<string>
  contractCols: Set<string>
  hasContractRevisions: boolean
  hasContractLines: boolean
  hasProfitSnapshots: boolean
  hasVerifiedProfit: boolean
  hasArApStatements: boolean
  hasArApInvoices: boolean
  hasArApPayments: boolean
  hasContractLinks: boolean
  hasFolioSupplyLinks: boolean
  hasPactaProjections: boolean
  hasPactaSubmissions: boolean
  hasLegacySettlementPeriods: boolean
  hasLegacySettlementLines: boolean
  hasReminderSettlements: boolean
}

async function detectSchemaCapabilities(pool: LineageQueryable): Promise<SchemaCapabilities> {
  const [
    dealCols,
    otherCostCols,
    otherCostEntryCols,
    hasOtherCostOrderAllocs,
    hasOtherCostLedger,
    hasOtherCostContracts,
    amountItemCols,
    execCols,
    contractCols,
    hasContractRevisions,
    hasContractLines,
    hasProfitSnapshots,
    hasVerifiedProfit,
    hasArApStatements,
    hasArApInvoices,
    hasArApPayments,
    hasContractLinks,
    hasFolioSupplyLinks,
    hasPactaProjections,
    hasPactaSubmissions,
    hasLegacySettlementPeriods,
    hasLegacySettlementLines,
    hasReminderSettlements,
  ] = await Promise.all([
    safeCoreTableColumns(pool, 'public', 'trade_deals'),
    safeCoreTableColumns(pool, 'public', 'other_cost_items'),
    safeCoreTableColumns(pool, 'public', 'other_cost_entries'),
    safeCoreTableExists(pool, 'public', 'other_cost_order_allocations'),
    safeCoreTableExists(pool, 'public', 'other_cost_allocation_ledger'),
    safeCoreTableExists(pool, 'public', 'other_cost_contracts'),
    safeCoreTableColumns(pool, 'public', 'contract_amount_items'),
    safeCoreTableColumns(pool, 'public', 'executions'),
    safeCoreTableColumns(pool, 'public', 'legal_contracts'),
    safeCoreTableExists(pool, 'public', 'legal_contract_revisions'),
    safeCoreTableExists(pool, 'public', 'contract_lines'),
    safeCoreTableExists(pool, 'public', 'profit_snapshots'),
    safeCoreTableExists(pool, 'public', 'verified_profit_declarations'),
    safeCoreTableExists(pool, 'public', 'ar_ap_statements'),
    safeCoreTableExists(pool, 'public', 'ar_ap_invoices'),
    safeCoreTableExists(pool, 'public', 'ar_ap_payments'),
    safeCoreTableExists(pool, 'public', 'contract_links'),
    safeCoreTableExists(pool, 'folio', 'contract_supply_links'),
    safeCoreTableExists(pool, 'pacta', 'order_finance_status_projections'),
    safeCoreTableExists(pool, 'pacta', 'invoice_submissions'),
    safeCoreTableExists(pool, 'public', 'settlement_periods'),
    safeCoreTableExists(pool, 'public', 'settlement_lines'),
    safeCoreTableExists(pool, 'public', 'payment_reminder_settlements'),
  ])

  return {
    dealCols,
    hasOtherCostItems: otherCostCols.size > 0,
    otherCostCols,
    hasOtherCostEntries: otherCostEntryCols.size > 0,
    otherCostEntryCols,
    hasOtherCostOrderAllocs,
    hasOtherCostLedger,
    hasOtherCostContracts,
    hasContractAmountItems: amountItemCols.size > 0,
    amountItemHasDeletedAt: amountItemCols.has('deleted_at'),
    execHasDeletedAt: execCols.has('deleted_at'),
    execCols,
    contractCols,
    hasContractRevisions,
    hasContractLines,
    hasProfitSnapshots,
    hasVerifiedProfit,
    hasArApStatements,
    hasArApInvoices,
    hasArApPayments,
    hasContractLinks,
    hasFolioSupplyLinks,
    hasPactaProjections,
    hasPactaSubmissions,
    hasLegacySettlementPeriods,
    hasLegacySettlementLines,
    hasReminderSettlements,
  }
}

// =========================================================================
// SQL Column Projection Builders
// =========================================================================

function dealSelectSql(cols: Set<string>): string {
  const col = (name: string, fallback = 'NULL::text') => (cols.has(name) ? name : `${fallback} AS ${name}`)
  return `
    SELECT id, code,
      ${col('name')},
      ${col('trade_type')},
      owner_auth_user_id,
      ${col('currency')},
      status,
      ${col('committed_quantity', 'NULL::numeric')},
      ${col('execution_start_date', 'NULL::date')},
      ${col('execution_end_date', 'NULL::date')}
    FROM trade_deals`
}

function contractSelectSql(cols: Set<string>): string {
  const col = (name: string, fallback = 'NULL::text') => (cols.has(name) ? name : `${fallback} AS ${name}`)
  return `
    SELECT id, deal_id, direction,
      ${col('document_nature')},
      ${col('contract_structure')},
      ${col('parent_contract_id')},
      ${col('addendum_mode')},
      ${col('quota_deduction_basis')},
      own_entity_id, party_id, contract_number,
      ${col('title')},
      ${col('folio_contract_id')},
      ${col('folio_code')},
      currency, quantity, quantity_unit,
      ${col('pricing_mode')},
      unit_price, total_amount, tax_basis, tax_rate, status,
      signed_date, effective_date,
      ${col('owner_auth_user_id')}
    FROM legal_contracts`
}

function executionSelectSql(cols: Set<string>): string {
  const col = (name: string, fallback = 'NULL::text') => (cols.has(name) ? name : `${fallback} AS ${name}`)
  return `
    SELECT id, deal_id, purchase_contract_id, sale_contract_id,
      ${col('purchase_contract_revision_id')},
      ${col('sale_contract_revision_id')},
      ${col('pacta_fulfillment_line_id')},
      ${col('pacta_vehicle_group_id')},
      ${col('pacta_batch_code')},
      ${col('pacta_vehicle_group_code')},
      ${col('purchase_fulfillment_role')},
      ${col('cost_source_mode')},
      ${col('explicit_fx_rate', 'NULL::numeric')},
      ${col('frozen_purchase_unit_price', 'NULL::numeric')},
      ${col('frozen_sale_unit_price', 'NULL::numeric')},
      ${col('ordered_quantity', 'NULL::numeric')},
      ${col('pickup_quantity', 'NULL::numeric')},
      ${col('received_quantity', 'NULL::numeric')},
      quantity,
      ${col('quantity_unit')},
      ${col('unit_weight_kg', 'NULL::numeric')},
      ${col('settlement_qty_status')},
      execution_date, reference, created_by_auth_user_id
    FROM executions`
}

function otherCostSelectSql(cols: Set<string>): string {
  const col = (name: string, fallback = 'NULL::text') => (cols.has(name) ? name : `${fallback} AS ${name}`)
  return `
    SELECT id,
      ${col('code')},
      ${col('reference_no')},
      ${col('legacy_freight_order_id')},
      deal_id, contract_id, contract_link_id, cost_type, label, currency,
      ${col('allocation_scope')},
      ${col('borne_by')},
      ${col('own_entity_id')},
      ${col('payee_party_id')},
      ${col('gross_amount', 'NULL::numeric')},
      ${col('external_shared_tonnage', 'NULL::numeric')},
      ${col('external_shared_amount', 'NULL::numeric')},
      created_by_auth_user_id
    FROM other_cost_items`
}

function otherCostEntrySelectSql(cols: Set<string>): string {
  const col = (name: string, fallback = 'NULL::text') => (cols.has(name) ? name : `${fallback} AS ${name}`)
  return `
    SELECT id, cost_item_id, entry_type, amount, occurred_on,
      ${col('source_statement_id')},
      ${col('idempotency_key')},
      ${col('reversal_of_entry_id')}
    FROM other_cost_entries`
}

// =========================================================================
// Legacy Source Alias Resolver (freight_order & other_cost_entry -> business_cost)
// =========================================================================

type NormalizedSourceRef =
  | { kind: 'execution'; id: string }
  | { kind: 'business_cost'; id: string }
  | { kind: 'contract_amount_item'; id: string }
  | { kind: 'unknown'; sourceType: string; sourceId: string }

interface SourceAliasIndex {
  costIdByLegacyFreightId: Map<string, string>
  costIdByEntryId: Map<string, string>
}

async function resolveLegacySourceAliases(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  refs: ReadonlyArray<{ source_type: string | null; source_id: string | null }>,
  existing?: SourceAliasIndex,
): Promise<SourceAliasIndex> {
  const costIdByLegacyFreightId = existing?.costIdByLegacyFreightId ?? new Map<string, string>()
  const costIdByEntryId = existing?.costIdByEntryId ?? new Map<string, string>()

  const freightIds = uniq(
    refs
      .filter((r) => r.source_type === 'freight_order' && r.source_id && !costIdByLegacyFreightId.has(r.source_id))
      .map((r) => r.source_id),
  )
  const entryIds = uniq(
    refs
      .filter((r) => r.source_type === 'other_cost_entry' && r.source_id && !costIdByEntryId.has(r.source_id))
      .map((r) => r.source_id),
  )

  if (freightIds.length && caps.hasOtherCostItems && caps.otherCostCols.has('legacy_freight_order_id')) {
    const costAlive = caps.otherCostCols.has('deleted_at') ? ' AND deleted_at IS NULL' : ''
    const rows = await queryIn<{ id: string; legacy_freight_order_id: string }>(
      pool,
      `SELECT id, legacy_freight_order_id FROM other_cost_items WHERE legacy_freight_order_id = ANY($1::text[])${costAlive}`,
      freightIds,
    )
    for (const r of rows) {
      if (r.legacy_freight_order_id) costIdByLegacyFreightId.set(r.legacy_freight_order_id, r.id)
    }
  }

  if (entryIds.length && caps.hasOtherCostEntries) {
    const rows = await queryIn<{ id: string; cost_item_id: string }>(
      pool,
      `SELECT id, cost_item_id FROM other_cost_entries WHERE id = ANY($1::text[])`,
      entryIds,
    )
    for (const r of rows) {
      costIdByEntryId.set(r.id, r.cost_item_id)
    }
  }

  return { costIdByLegacyFreightId, costIdByEntryId }
}

function normalizeSourceRef(
  sourceType: string | null,
  sourceId: string | null,
  aliases: SourceAliasIndex,
): NormalizedSourceRef | null {
  if (!sourceType || !sourceId) return null
  if (sourceType === 'execution_sale' || sourceType === 'execution_purchase') {
    return { kind: 'execution', id: sourceId }
  }
  if (sourceType === 'other_cost_item') {
    return { kind: 'business_cost', id: sourceId }
  }
  if (sourceType === 'freight_order') {
    const mapped = aliases.costIdByLegacyFreightId.get(sourceId)
    return mapped ? { kind: 'business_cost', id: mapped } : { kind: 'unknown', sourceType, sourceId }
  }
  if (sourceType === 'other_cost_entry') {
    const mapped = aliases.costIdByEntryId.get(sourceId)
    return mapped ? { kind: 'business_cost', id: mapped } : { kind: 'unknown', sourceType, sourceId }
  }
  if (sourceType === 'contract_amount_item') {
    return { kind: 'contract_amount_item', id: sourceId }
  }
  return { kind: 'unknown', sourceType, sourceId }
}

// =========================================================================
// Latest Profit Snapshot SQL Loader (1 row per execution via GROUP BY MAX)
// =========================================================================

async function loadLatestProfitSnapshots(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  executionIds: readonly string[],
): Promise<Map<string, ProfitSnapshotRow>> {
  const map = new Map<string, ProfitSnapshotRow>()
  if (!caps.hasProfitSnapshots || !executionIds.length) return map
  const uniqueIds = uniq(executionIds)
  if (!uniqueIds.length) return map

  const CHUNK_SIZE = 500
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE)
    const ph = chunk.map((_, idx) => `$${idx + 1}`).join(', ')
    const rows = (
      await pool.query<ProfitSnapshotRow>(
        `SELECT ps.execution_id, ps.revision, ps.tax_basis, ps.quantity,
                ps.revenue_amount, ps.purchase_cost_amount, ps.freight_cost_amount,
                ps.allocated_direct_cost_amount, ps.contribution_margin_amount, ps.contribution_margin_rate
         FROM profit_snapshots ps
         JOIN (
           SELECT execution_id, MAX(revision) AS max_rev
           FROM profit_snapshots
           WHERE execution_id IN (${ph})
           GROUP BY execution_id
         ) latest ON latest.execution_id = ps.execution_id AND latest.max_rev = ps.revision`,
        chunk,
      )
    ).rows
    for (const r of rows) {
      map.set(r.execution_id, r)
    }
  }
  return map
}

// =========================================================================
// Complete Ownership & Container Masking Evaluator (NO LIMIT 400 truncation!)
// =========================================================================

type EntityVisibility = 'visible' | 'partially_masked' | 'masked'

interface ContainerShareSummary {
  visibility: EntityVisibility
  /** Exact visible-only attributable amount across ALL DB rows (not capped by LIMIT 400). */
  visibleShare: DecimalValue
  /** Whether any partially_masked sub-source was excluded from visibleShare because it cannot be cleanly split. */
  hasExcludedPartialLine: boolean
}

interface ContractConsumptionSummary {
  /** Total consumption across ALL executions in DB (only used when global or fully visible). */
  allConsumed: DecimalValue
  /** Consumption across strictly visible executions in DB. */
  visibleConsumed: DecimalValue
  /** True if ANY execution under this contract belongs outside actor's visibility or has unknown owner. */
  hasInvisibleExecs: boolean
  /** True if at least one execution under this contract is visible to actor. */
  hasVisibleExecs: boolean
}

interface CompleteOwnershipAudit {
  isGlobal: boolean
  deals: Map<string, EntityVisibility>
  contracts: Map<string, EntityVisibility>
  executions: Map<string, EntityVisibility>
  otherCosts: Map<string, ContainerShareSummary>
  amountItems: Map<string, EntityVisibility>
  statements: Map<string, ContainerShareSummary>
  invoices: Map<string, ContainerShareSummary>
  payments: Map<string, ContainerShareSummary>
  contractConsumption: Map<string, ContractConsumptionSummary>
}

function ownerVisibleTo(actor: RicherActor, ownerId: string | null | undefined): boolean {
  if (isGlobalReader(actor)) return true
  return Boolean(ownerId) && isOwnerVisibleToActor(ownerId!, actor)
}

/**
 * Resolves effective ownership visibility for arbitrary sets of deals/contracts/executions/amountItems
 * directly from DB without LIMIT 400, so authorization decisions are NEVER truncated.
 */
async function resolveDirectEntityOwnersFromDb(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  actor: RicherActor,
  ids: {
    dealIds?: readonly string[]
    contractIds?: readonly string[]
    executionIds?: readonly string[]
    amountItemIds?: readonly string[]
  },
): Promise<{
  dealVis: Map<string, EntityVisibility>
  contractVis: Map<string, EntityVisibility>
  execVis: Map<string, EntityVisibility>
  amountVis: Map<string, EntityVisibility>
}> {
  const isGlobal = isGlobalReader(actor)
  const dealVis = new Map<string, EntityVisibility>()
  const contractVis = new Map<string, EntityVisibility>()
  const execVis = new Map<string, EntityVisibility>()
  const amountVis = new Map<string, EntityVisibility>()

  const execAlive = caps.execHasDeletedAt ? ' AND deleted_at IS NULL' : ''
  const amountAlive = caps.amountItemHasDeletedAt ? ' AND deleted_at IS NULL' : ''

  const needDealIds = new Set<string>(uniq(ids.dealIds ?? []))
  const needContractIds = new Set<string>(uniq(ids.contractIds ?? []))
  const needExecIds = new Set<string>(uniq(ids.executionIds ?? []))
  const needAmountIds = new Set<string>(uniq(ids.amountItemIds ?? []))

  const amountRows =
    needAmountIds.size && caps.hasContractAmountItems
      ? await queryIn<{
          id: string
          contract_id: string
          execution_id: string | null
          created_by_auth_user_id: string | null
        }>(
          pool,
          `SELECT id, contract_id, execution_id, created_by_auth_user_id
           FROM contract_amount_items WHERE id = ANY($1::text[])${amountAlive}`,
          [...needAmountIds],
        )
      : []
  for (const a of amountRows) {
    if (a.execution_id) needExecIds.add(a.execution_id)
    if (a.contract_id) needContractIds.add(a.contract_id)
  }

  const execRows = needExecIds.size
    ? await queryIn<{
        id: string
        deal_id: string | null
        sale_contract_id: string | null
        purchase_contract_id: string | null
        created_by_auth_user_id: string | null
      }>(
        pool,
        `SELECT id, deal_id, sale_contract_id, purchase_contract_id, created_by_auth_user_id
         FROM executions WHERE id = ANY($1::text[])${execAlive}`,
        [...needExecIds],
      )
    : []
  for (const e of execRows) {
    if (e.deal_id) needDealIds.add(e.deal_id)
    if (e.sale_contract_id) needContractIds.add(e.sale_contract_id)
    if (e.purchase_contract_id) needContractIds.add(e.purchase_contract_id)
  }

  const contractOwnerCol = caps.contractCols.has('owner_auth_user_id')
    ? 'owner_auth_user_id'
    : 'NULL::text AS owner_auth_user_id'
  const contractRows = needContractIds.size
    ? await queryIn<{
        id: string
        deal_id: string | null
        owner_auth_user_id: string | null
      }>(
        pool,
        `SELECT id, deal_id, ${contractOwnerCol} FROM legal_contracts WHERE id = ANY($1::text[])`,
        [...needContractIds],
      )
    : []
  for (const c of contractRows) {
    if (c.deal_id) needDealIds.add(c.deal_id)
  }

  const dealRows = needDealIds.size
    ? await queryIn<{ id: string; owner_auth_user_id: string | null }>(
        pool,
        `SELECT id, owner_auth_user_id FROM trade_deals WHERE id = ANY($1::text[])`,
        [...needDealIds],
      )
    : []
  const dealOwnerById = new Map(dealRows.map((d) => [d.id, d.owner_auth_user_id]))
  const contractById = new Map(contractRows.map((c) => [c.id, c]))

  for (const d of dealRows) {
    dealVis.set(d.id, isGlobal || ownerVisibleTo(actor, d.owner_auth_user_id) ? 'visible' : 'masked')
  }

  for (const c of contractRows) {
    const dealOwner = c.deal_id ? dealOwnerById.get(c.deal_id) ?? null : null
    const effectiveOwner = dealOwner ?? c.owner_auth_user_id
    contractVis.set(c.id, isGlobal || ownerVisibleTo(actor, effectiveOwner) ? 'visible' : 'masked')
  }

  for (const e of execRows) {
    const dealOwner = e.deal_id ? dealOwnerById.get(e.deal_id) ?? null : null
    const saleOwner = e.sale_contract_id ? contractById.get(e.sale_contract_id)?.owner_auth_user_id ?? null : null
    const buyOwner = e.purchase_contract_id ? contractById.get(e.purchase_contract_id)?.owner_auth_user_id ?? null : null
    const effectiveOwner = dealOwner ?? saleOwner ?? buyOwner ?? e.created_by_auth_user_id
    execVis.set(e.id, isGlobal || ownerVisibleTo(actor, effectiveOwner) ? 'visible' : 'masked')
  }

  for (const a of amountRows) {
    if (isGlobal) {
      amountVis.set(a.id, 'visible')
    } else if (a.execution_id && execVis.has(a.execution_id)) {
      amountVis.set(a.id, execVis.get(a.execution_id)!)
    } else if (contractVis.has(a.contract_id)) {
      amountVis.set(a.id, contractVis.get(a.contract_id)!)
    } else {
      amountVis.set(a.id, ownerVisibleTo(actor, a.created_by_auth_user_id) ? 'visible' : 'masked')
    }
  }

  return { dealVis, contractVis, execVis, amountVis }
}

/**
 * Evaluates COMPLETE ownership & masking status for containers (costs, statements, invoices, payments, contracts)
 * directly from the database WITHOUT any LIMIT 400 cap so cross-group rows beyond row 400 NEVER bypass masking.
 */
async function evaluateCompleteContainerOwnership(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  actor: RicherActor,
  targets: {
    dealIds: readonly string[]
    contractIds: readonly string[]
    executionIds: readonly string[]
    costIds: readonly string[]
    amountItemIds: readonly string[]
    statementIds: readonly string[]
    invoiceIds: readonly string[]
    paymentIds: readonly string[]
  },
  aliases: SourceAliasIndex,
): Promise<CompleteOwnershipAudit> {
  const isGlobal = isGlobalReader(actor)
  const execAlive = caps.execHasDeletedAt ? ' AND deleted_at IS NULL' : ''
  const costAlive = caps.otherCostCols.has('deleted_at') ? ' AND deleted_at IS NULL' : ''

  const allDealIds = new Set<string>(uniq(targets.dealIds))
  const allContractIds = new Set<string>(uniq(targets.contractIds))
  const allExecIds = new Set<string>(uniq(targets.executionIds))
  const allCostIds = new Set<string>(uniq(targets.costIds))
  const allAmountIds = new Set<string>(uniq(targets.amountItemIds))
  const allStmtIds = new Set<string>(uniq(targets.statementIds))
  const allInvIds = new Set<string>(uniq(targets.invoiceIds))
  const allPayIds = new Set<string>(uniq(targets.paymentIds))

  // 1. Complete payment allocations for target payments (NO LIMIT!)
  const fullPayAllocs =
    allPayIds.size && caps.hasArApPayments
      ? await queryIn<{
          id: string
          payment_id: string
          invoice_id: string | null
          statement_id: string | null
          source_type: string | null
          source_id: string | null
          target_payment_id: string | null
          allocated_amount: string
        }>(
          pool,
          `SELECT id, payment_id, invoice_id, statement_id, source_type, source_id, target_payment_id, allocated_amount
           FROM ar_ap_payment_allocations
           WHERE is_active = true AND payment_id = ANY($1::text[])`,
          [...allPayIds],
        )
      : []
  const extraTargetPayIds: string[] = []
  for (const a of fullPayAllocs) {
    if (a.invoice_id) allInvIds.add(a.invoice_id)
    if (a.statement_id) allStmtIds.add(a.statement_id)
    if (a.target_payment_id && !allPayIds.has(a.target_payment_id)) {
      allPayIds.add(a.target_payment_id)
      extraTargetPayIds.push(a.target_payment_id)
    }
  }
  if (extraTargetPayIds.length && caps.hasArApPayments) {
    const targetPayAllocs = await queryIn<{
      id: string
      payment_id: string
      invoice_id: string | null
      statement_id: string | null
      source_type: string | null
      source_id: string | null
      target_payment_id: string | null
      allocated_amount: string
    }>(
      pool,
      `SELECT id, payment_id, invoice_id, statement_id, source_type, source_id, target_payment_id, allocated_amount
       FROM ar_ap_payment_allocations
       WHERE is_active = true AND payment_id = ANY($1::text[])`,
      extraTargetPayIds,
    )
    for (const a of targetPayAllocs) {
      fullPayAllocs.push(a)
      if (a.invoice_id) allInvIds.add(a.invoice_id)
      if (a.statement_id) allStmtIds.add(a.statement_id)
    }
  }

  // 2. Complete invoices (including red <-> original blue linkage) & invoice allocations (NO LIMIT!)
  const invMetaRows =
    allInvIds.size && caps.hasArApInvoices
      ? await queryIn<{
          id: string
          original_invoice_id: string | null
          created_by_auth_user_id: string | null
        }>(
          pool,
          `SELECT id, original_invoice_id, created_by_auth_user_id FROM ar_ap_invoices WHERE id = ANY($1::text[])`,
          [...allInvIds],
        )
      : []
  const origInvIds = uniq(invMetaRows.map((i) => i.original_invoice_id)).filter((id) => !allInvIds.has(id))
  if (origInvIds.length && caps.hasArApInvoices) {
    const extraOrig = await queryIn<{
      id: string
      original_invoice_id: string | null
      created_by_auth_user_id: string | null
    }>(
      pool,
      `SELECT id, original_invoice_id, created_by_auth_user_id FROM ar_ap_invoices WHERE id = ANY($1::text[])`,
      origInvIds,
    )
    for (const r of extraOrig) {
      invMetaRows.push(r)
      allInvIds.add(r.id)
    }
  }
  const invMetaById = new Map(invMetaRows.map((r) => [r.id, r]))

  const fullInvAllocs =
    allInvIds.size && caps.hasArApInvoices
      ? await queryIn<{
          id: string
          invoice_id: string
          statement_id: string | null
          source_type: string | null
          source_id: string | null
          legal_contract_id: string | null
          allocated_amount: string
        }>(
          pool,
          `SELECT id, invoice_id, statement_id, source_type, source_id, legal_contract_id, allocated_amount
           FROM ar_ap_invoice_allocations
           WHERE is_active = true AND invoice_id = ANY($1::text[])`,
          [...allInvIds],
        )
      : []
  for (const a of fullInvAllocs) {
    if (a.statement_id) allStmtIds.add(a.statement_id)
    if (a.legal_contract_id) allContractIds.add(a.legal_contract_id)
  }

  // 3. Complete statement lines for all statements (NO LIMIT!)
  const stmtMetaRows =
    allStmtIds.size && caps.hasArApStatements
      ? await queryIn<{ id: string; created_by_auth_user_id: string | null }>(
          pool,
          `SELECT id, created_by_auth_user_id FROM ar_ap_statements WHERE id = ANY($1::text[])`,
          [...allStmtIds],
        )
      : []
  const stmtMetaById = new Map(stmtMetaRows.map((r) => [r.id, r]))

  const fullStmtLines =
    allStmtIds.size && caps.hasArApStatements
      ? await queryIn<{
          id: string
          statement_id: string
          source_type: string
          source_id: string
          confirmed_line_amount: string
        }>(
          pool,
          `SELECT id, statement_id, source_type, source_id, confirmed_line_amount
           FROM ar_ap_statement_lines
           WHERE is_active_head = true AND statement_id = ANY($1::text[])`,
          [...allStmtIds],
        )
      : []

  // Resolve legacy freight_order & other_cost_entry aliases across ALL container rows
  await resolveLegacySourceAliases(
    pool,
    caps,
    [
      ...fullStmtLines.map((l) => ({ source_type: l.source_type, source_id: l.source_id })),
      ...fullInvAllocs.map((a) => ({ source_type: a.source_type, source_id: a.source_id })),
      ...fullPayAllocs.map((a) => ({ source_type: a.source_type, source_id: a.source_id })),
    ],
    aliases,
  )

  const collectSource = (sourceType: string | null, sourceId: string | null) => {
    const norm = normalizeSourceRef(sourceType, sourceId, aliases)
    if (!norm) return
    if (norm.kind === 'execution') allExecIds.add(norm.id)
    else if (norm.kind === 'business_cost') allCostIds.add(norm.id)
    else if (norm.kind === 'contract_amount_item') allAmountIds.add(norm.id)
  }
  for (const l of fullStmtLines) collectSource(l.source_type, l.source_id)
  for (const a of fullInvAllocs) collectSource(a.source_type, a.source_id)
  for (const a of fullPayAllocs) collectSource(a.source_type, a.source_id)

  // 4. Complete business cost allocations & contract links (NO LIMIT!)
  const costMetaRows =
    allCostIds.size && caps.hasOtherCostItems
      ? await queryIn<{
          id: string
          deal_id: string | null
          contract_id: string | null
          created_by_auth_user_id: string | null
        }>(
          pool,
          `SELECT id, deal_id, contract_id, created_by_auth_user_id
           FROM other_cost_items WHERE id = ANY($1::text[])${costAlive}`,
          [...allCostIds],
        )
      : []
  const costMetaById = new Map(costMetaRows.map((c) => [c.id, c]))
  for (const c of costMetaRows) {
    if (c.deal_id) allDealIds.add(c.deal_id)
    if (c.contract_id) allContractIds.add(c.contract_id)
  }

  const fullCostAllocs =
    allCostIds.size && caps.hasOtherCostOrderAllocs
      ? await queryIn<{
          cost_item_id: string
          fulfillment_line_id: string | null
          legacy_execution_id: string | null
          allocated_amount: string
        }>(
          pool,
          `SELECT cost_item_id, fulfillment_line_id, legacy_execution_id, allocated_amount
           FROM other_cost_order_allocations
           WHERE cost_item_id = ANY($1::text[])`,
          [...allCostIds],
        )
      : []

  const flIds = uniq(fullCostAllocs.map((a) => a.fulfillment_line_id))
  const execIdsByFl = new Map<string, string[]>()
  if (flIds.length && caps.execCols.has('pacta_fulfillment_line_id')) {
    const flExecs = await queryIn<{ id: string; pacta_fulfillment_line_id: string }>(
      pool,
      `SELECT id, pacta_fulfillment_line_id FROM executions WHERE pacta_fulfillment_line_id = ANY($1::text[])${execAlive}`,
      flIds,
    )
    for (const r of flExecs) {
      allExecIds.add(r.id)
      const list = execIdsByFl.get(r.pacta_fulfillment_line_id) ?? []
      list.push(r.id)
      execIdsByFl.set(r.pacta_fulfillment_line_id, list)
    }
  }
  for (const a of fullCostAllocs) {
    if (a.legacy_execution_id) allExecIds.add(a.legacy_execution_id)
  }

  const fullCostContracts =
    allCostIds.size && caps.hasOtherCostContracts
      ? await queryIn<{ cost_item_id: string; legal_contract_id: string }>(
          pool,
          `SELECT cost_item_id, legal_contract_id FROM other_cost_contracts WHERE cost_item_id = ANY($1::text[])`,
          [...allCostIds],
        )
      : []
  for (const cc of fullCostContracts) allContractIds.add(cc.legal_contract_id)

  // 5. Complete contract executions for accurate contract waterline & shared-contract masking (NO LIMIT!)
  const contractExecRows =
    allContractIds.size
      ? await queryIn<{
          id: string
          purchase_contract_id: string | null
          sale_contract_id: string | null
          purchase_fulfillment_role: string | null
          pickup_quantity: string | null
          received_quantity: string | null
          quantity: string
        }>(
          pool,
          `SELECT id, purchase_contract_id, sale_contract_id,
                  ${caps.execCols.has('purchase_fulfillment_role') ? 'purchase_fulfillment_role' : 'NULL::text AS purchase_fulfillment_role'},
                  ${caps.execCols.has('pickup_quantity') ? 'pickup_quantity' : 'NULL::numeric AS pickup_quantity'},
                  ${caps.execCols.has('received_quantity') ? 'received_quantity' : 'NULL::numeric AS received_quantity'},
                  quantity
           FROM executions
           WHERE (purchase_contract_id = ANY($1::text[]) OR sale_contract_id = ANY($1::text[]))${execAlive}`,
          [...allContractIds],
        )
      : []
  for (const ce of contractExecRows) allExecIds.add(ce.id)

  const contractDirRows =
    allContractIds.size
      ? await queryIn<{ id: string; direction: string; quota_deduction_basis: string | null }>(
          pool,
          `SELECT id, direction,
                  ${caps.contractCols.has('quota_deduction_basis') ? 'quota_deduction_basis' : 'NULL::text AS quota_deduction_basis'}
           FROM legal_contracts WHERE id = ANY($1::text[])`,
          [...allContractIds],
        )
      : []
  const contractDirById = new Map(contractDirRows.map((c) => [c.id, c]))

  // 6. Resolve direct entity ownership from DB (NO LIMIT!)
  const { dealVis, contractVis, execVis, amountVis } = await resolveDirectEntityOwnersFromDb(pool, caps, actor, {
    dealIds: [...allDealIds],
    contractIds: [...allContractIds],
    executionIds: [...allExecIds],
    amountItemIds: [...allAmountIds],
  })

  // 7. Compute complete contract consumption & shared-contract masking
  const contractConsumption = new Map<string, ContractConsumptionSummary>()
  for (const cid of allContractIds) {
    contractConsumption.set(cid, {
      allConsumed: ZERO_DEC,
      visibleConsumed: ZERO_DEC,
      hasInvisibleExecs: false,
      hasVisibleExecs: false,
    })
  }
  for (const ce of contractExecRows) {
    const ev = execVis.get(ce.id) ?? 'masked'
    const pairs: Array<[string | null, string]> = [
      [ce.purchase_contract_id, 'purchase'],
      [ce.sale_contract_id, 'sale'],
    ]
    for (const [cid] of pairs) {
      if (!cid || !contractConsumption.has(cid)) continue
      const cMeta = contractDirById.get(cid)
      if (!cMeta) continue
      const qty = resolveContractDeductionQty(ce, cMeta)
      const bucket = contractConsumption.get(cid)!
      if (ev === 'visible') {
        bucket.hasVisibleExecs = true
        if (qty) bucket.visibleConsumed = bucket.visibleConsumed.add(qty)
      } else {
        bucket.hasInvisibleExecs = true
      }
      if (qty) bucket.allConsumed = bucket.allConsumed.add(qty)
    }
  }
  // If a visible contract has invisible executions under reporting_tree mode, mark it partially_masked!
  if (!isGlobal) {
    for (const [cid, summary] of contractConsumption) {
      const baseVis = contractVis.get(cid) ?? 'masked'
      if (baseVis === 'visible' && summary.hasInvisibleExecs) {
        contractVis.set(cid, 'partially_masked')
      }
    }
  }

  // 8. Evaluate Business Costs (complete allocations, NO LIMIT!)
  const otherCosts = new Map<string, ContainerShareSummary>()
  const allocsByCost = new Map<string, typeof fullCostAllocs>()
  for (const a of fullCostAllocs) {
    const list = allocsByCost.get(a.cost_item_id) ?? []
    list.push(a)
    allocsByCost.set(a.cost_item_id, list)
  }
  const contractsByCost = new Map<string, string[]>()
  for (const cc of fullCostContracts) {
    const list = contractsByCost.get(cc.cost_item_id) ?? []
    list.push(cc.legal_contract_id)
    contractsByCost.set(cc.cost_item_id, list)
  }

  for (const cid of allCostIds) {
    const meta = costMetaById.get(cid)
    if (isGlobal) {
      otherCosts.set(cid, { visibility: 'visible', visibleShare: ZERO_DEC, hasExcludedPartialLine: false })
      continue
    }
    if (!meta) {
      otherCosts.set(cid, { visibility: 'masked', visibleShare: ZERO_DEC, hasExcludedPartialLine: false })
      continue
    }
    const allocs = allocsByCost.get(cid) ?? []
    const linkedContracts = uniq([meta.contract_id, ...(contractsByCost.get(cid) ?? [])])
    if (allocs.length > 0) {
      let visibleCount = 0
      let invisibleCount = 0
      let visibleShare = ZERO_DEC
      for (const a of allocs) {
        const targetExecs = uniq([
          a.legacy_execution_id,
          ...(a.fulfillment_line_id ? execIdsByFl.get(a.fulfillment_line_id) ?? [] : []),
        ])
        if (!targetExecs.length) {
          // Ownership cannot be confirmed -> conservatively treat as invisible!
          invisibleCount += 1
          continue
        }
        const allVis = targetExecs.every((eid) => execVis.get(eid) === 'visible')
        const anyVis = targetExecs.some((eid) => execVis.get(eid) === 'visible')
        if (allVis) {
          visibleCount += 1
          visibleShare = visibleShare.add(parseMoney(a.allocated_amount))
        } else if (anyVis) {
          visibleCount += 1
          invisibleCount += 1
        } else {
          invisibleCount += 1
        }
      }
      const visibility: EntityVisibility =
        visibleCount > 0 && invisibleCount === 0
          ? 'visible'
          : visibleCount > 0 && invisibleCount > 0
            ? 'partially_masked'
            : 'masked'
      otherCosts.set(cid, { visibility, visibleShare, hasExcludedPartialLine: false })
    } else if (linkedContracts.length > 0) {
      let visibleCount = 0
      let invisibleCount = 0
      for (const lcid of linkedContracts) {
        const cv = contractVis.get(lcid) ?? 'masked'
        if (cv === 'visible') visibleCount += 1
        else if (cv === 'partially_masked') {
          visibleCount += 1
          invisibleCount += 1
        } else {
          invisibleCount += 1
        }
      }
      const visibility: EntityVisibility =
        visibleCount > 0 && invisibleCount === 0
          ? 'visible'
          : visibleCount > 0 && invisibleCount > 0
            ? 'partially_masked'
            : 'masked'
      otherCosts.set(cid, { visibility, visibleShare: ZERO_DEC, hasExcludedPartialLine: false })
    } else if (meta.deal_id) {
      const dv = dealVis.get(meta.deal_id) ?? 'masked'
      otherCosts.set(cid, { visibility: dv, visibleShare: ZERO_DEC, hasExcludedPartialLine: false })
    } else {
      const v: EntityVisibility = ownerVisibleTo(actor, meta.created_by_auth_user_id) ? 'visible' : 'masked'
      otherCosts.set(cid, { visibility: v, visibleShare: ZERO_DEC, hasExcludedPartialLine: false })
    }
  }

  const resolveSourceVis = (sourceType: string | null, sourceId: string | null): EntityVisibility => {
    if (isGlobal) return 'visible'
    const norm = normalizeSourceRef(sourceType, sourceId, aliases)
    if (!norm || norm.kind === 'unknown') return 'masked'
    if (norm.kind === 'execution') return execVis.get(norm.id) ?? 'masked'
    if (norm.kind === 'business_cost') return otherCosts.get(norm.id)?.visibility ?? 'masked'
    if (norm.kind === 'contract_amount_item') return amountVis.get(norm.id) ?? 'masked'
    return 'masked'
  }

  // 9. Evaluate Statements (complete active lines, NO LIMIT!)
  const statements = new Map<string, ContainerShareSummary>()
  const linesByStmt = new Map<string, typeof fullStmtLines>()
  for (const l of fullStmtLines) {
    const arr = linesByStmt.get(l.statement_id) ?? []
    arr.push(l)
    linesByStmt.set(l.statement_id, arr)
  }
  for (const sid of allStmtIds) {
    if (isGlobal) {
      statements.set(sid, { visibility: 'visible', visibleShare: ZERO_DEC, hasExcludedPartialLine: false })
      continue
    }
    const meta = stmtMetaById.get(sid)
    const lines = linesByStmt.get(sid) ?? []
    if (!lines.length) {
      const v: EntityVisibility = meta && ownerVisibleTo(actor, meta.created_by_auth_user_id) ? 'visible' : 'masked'
      statements.set(sid, { visibility: v, visibleShare: ZERO_DEC, hasExcludedPartialLine: false })
      continue
    }
    let visibleCount = 0
    let invisibleCount = 0
    let visibleShare = ZERO_DEC
    let hasExcludedPartialLine = false
    for (const l of lines) {
      const sv = resolveSourceVis(l.source_type, l.source_id)
      if (sv === 'visible') {
        visibleCount += 1
        visibleShare = visibleShare.add(parseMoney(l.confirmed_line_amount))
      } else if (sv === 'partially_masked') {
        visibleCount += 1
        invisibleCount += 1
        hasExcludedPartialLine = true
      } else {
        invisibleCount += 1
      }
    }
    const visibility: EntityVisibility =
      visibleCount > 0 && invisibleCount === 0
        ? 'visible'
        : visibleCount > 0 && invisibleCount > 0
          ? 'partially_masked'
          : 'masked'
    statements.set(sid, { visibility, visibleShare, hasExcludedPartialLine })
  }

  // 10. Evaluate Invoices (complete allocations + blue/red linkage, NO LIMIT!)
  const invoices = new Map<string, ContainerShareSummary>()
  const allocsByInv = new Map<string, typeof fullInvAllocs>()
  for (const a of fullInvAllocs) {
    const arr = allocsByInv.get(a.invoice_id) ?? []
    arr.push(a)
    allocsByInv.set(a.invoice_id, arr)
  }
  const evalSingleInvoice = (iid: string): ContainerShareSummary => {
    if (isGlobal) return { visibility: 'visible', visibleShare: ZERO_DEC, hasExcludedPartialLine: false }
    const meta = invMetaById.get(iid)
    const allocs = allocsByInv.get(iid) ?? []
    if (!allocs.length) {
      if (meta?.original_invoice_id && invMetaById.has(meta.original_invoice_id)) {
        const orig = evalSingleInvoice(meta.original_invoice_id)
        return {
          visibility: orig.visibility,
          visibleShare: ZERO_DEC,
          hasExcludedPartialLine: orig.visibility === 'partially_masked',
        }
      }
      const v: EntityVisibility = meta && ownerVisibleTo(actor, meta.created_by_auth_user_id) ? 'visible' : 'masked'
      return { visibility: v, visibleShare: ZERO_DEC, hasExcludedPartialLine: false }
    }
    let visibleCount = 0
    let invisibleCount = 0
    let visibleShare = ZERO_DEC
    let hasExcludedPartialLine = false
    for (const a of allocs) {
      let av: EntityVisibility = 'masked'
      if (a.source_type && a.source_id) av = resolveSourceVis(a.source_type, a.source_id)
      else if (a.statement_id) av = statements.get(a.statement_id)?.visibility ?? 'masked'
      else if (a.legal_contract_id) av = contractVis.get(a.legal_contract_id) ?? 'masked'

      if (av === 'visible') {
        visibleCount += 1
        visibleShare = visibleShare.add(parseMoney(a.allocated_amount))
      } else if (av === 'partially_masked') {
        visibleCount += 1
        invisibleCount += 1
        hasExcludedPartialLine = true
      } else {
        invisibleCount += 1
      }
    }
    let visibility: EntityVisibility =
      visibleCount > 0 && invisibleCount === 0
        ? 'visible'
        : visibleCount > 0 && invisibleCount > 0
          ? 'partially_masked'
          : 'masked'
    // If red invoice links to a partially_masked / masked blue invoice, never downgrade masking!
    if (meta?.original_invoice_id && meta.original_invoice_id !== iid) {
      const origVis = evalSingleInvoice(meta.original_invoice_id).visibility
      if (origVis === 'partially_masked' && visibility === 'visible') {
        visibility = 'partially_masked'
      } else if (origVis === 'masked' && visibility === 'visible') {
        visibility = 'partially_masked'
      }
    }
    return { visibility, visibleShare, hasExcludedPartialLine }
  }
  for (const iid of allInvIds) {
    invoices.set(iid, evalSingleInvoice(iid))
  }

  // 11. Evaluate Payments (complete allocations, NO LIMIT!)
  const payMetaRows =
    allPayIds.size && caps.hasArApPayments
      ? await queryIn<{ id: string; created_by_auth_user_id: string | null }>(
          pool,
          `SELECT id, created_by_auth_user_id FROM ar_ap_payments WHERE id = ANY($1::text[])`,
          [...allPayIds],
        )
      : []
  const payMetaById = new Map(payMetaRows.map((p) => [p.id, p]))
  const allocsByPay = new Map<string, typeof fullPayAllocs>()
  for (const a of fullPayAllocs) {
    const arr = allocsByPay.get(a.payment_id) ?? []
    arr.push(a)
    allocsByPay.set(a.payment_id, arr)
  }
  const payments = new Map<string, ContainerShareSummary>()
  const evalSinglePayment = (pid: string, visiting: Set<string>): ContainerShareSummary => {
    const cached = payments.get(pid)
    if (cached) return cached
    if (isGlobal) {
      const res: ContainerShareSummary = { visibility: 'visible', visibleShare: ZERO_DEC, hasExcludedPartialLine: false }
      payments.set(pid, res)
      return res
    }
    if (visiting.has(pid)) {
      return { visibility: 'masked', visibleShare: ZERO_DEC, hasExcludedPartialLine: false }
    }
    visiting.add(pid)
    const meta = payMetaById.get(pid)
    const allocs = allocsByPay.get(pid) ?? []
    if (!allocs.length) {
      const v: EntityVisibility = meta && ownerVisibleTo(actor, meta.created_by_auth_user_id) ? 'visible' : 'masked'
      const res: ContainerShareSummary = { visibility: v, visibleShare: ZERO_DEC, hasExcludedPartialLine: false }
      payments.set(pid, res)
      return res
    }
    let visibleCount = 0
    let invisibleCount = 0
    let visibleShare = ZERO_DEC
    let hasExcludedPartialLine = false
    for (const a of allocs) {
      let av: EntityVisibility = 'masked'
      if (a.invoice_id) av = invoices.get(a.invoice_id)?.visibility ?? 'masked'
      else if (a.statement_id) av = statements.get(a.statement_id)?.visibility ?? 'masked'
      else if (a.source_type && a.source_id) av = resolveSourceVis(a.source_type, a.source_id)
      else if (a.target_payment_id) av = evalSinglePayment(a.target_payment_id, visiting).visibility

      if (av === 'visible') {
        visibleCount += 1
        visibleShare = visibleShare.add(parseMoney(a.allocated_amount))
      } else if (av === 'partially_masked') {
        visibleCount += 1
        invisibleCount += 1
        hasExcludedPartialLine = true
      } else {
        invisibleCount += 1
      }
    }
    const visibility: EntityVisibility =
      visibleCount > 0 && invisibleCount === 0
        ? 'visible'
        : visibleCount > 0 && invisibleCount > 0
          ? 'partially_masked'
          : 'masked'
    const res: ContainerShareSummary = { visibility, visibleShare, hasExcludedPartialLine }
    payments.set(pid, res)
    return res
  }
  for (const pid of allPayIds) {
    evalSinglePayment(pid, new Set())
  }

  return {
    isGlobal,
    deals: dealVis,
    contracts: contractVis,
    executions: execVis,
    otherCosts,
    amountItems: amountVis,
    statements,
    invoices,
    payments,
    contractConsumption,
  }
}

// =========================================================================
// Pre-Expansion Anchor Authorization Guard (blocks IDOR before graph build!)
// =========================================================================

type PreloadedAnchorRow =
  | { anchorType: 'deal'; row: DealRow }
  | { anchorType: 'contract'; row: ContractRow }
  | { anchorType: 'execution'; row: ExecutionRow }
  | { anchorType: 'business_cost'; row: OtherCostRow }
  | { anchorType: 'contract_amount_item'; row: ContractAmountItemRow }
  | { anchorType: 'statement'; row: StatementRow }
  | { anchorType: 'invoice'; row: InvoiceRow }
  | { anchorType: 'payment'; row: PaymentRow }

function normalizeLineageAnchorParams(
  rawAnchorType: string,
  rawAnchorId: string,
): { anchorType: LineageAnchorType; anchorId: string } {
  if (!VALID_LINEAGE_ANCHOR_TYPES.has(rawAnchorType as LineageAnchorType)) {
    throw new HttpError(400, 'anchorType 无效')
  }
  const anchorType = rawAnchorType as LineageAnchorType
  const anchorId = rawAnchorId.trim()
  if (!anchorId) throw new HttpError(400, 'anchorId 不能为空')
  return { anchorType, anchorId }
}

async function loadAnchorRow(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  anchorType: LineageAnchorType,
  anchorId: string,
): Promise<PreloadedAnchorRow | null> {
  const execAlive = caps.execHasDeletedAt ? ' AND deleted_at IS NULL' : ''
  const costAlive = caps.otherCostCols.has('deleted_at') ? ' AND deleted_at IS NULL' : ''
  const amountAlive = caps.amountItemHasDeletedAt ? ' AND deleted_at IS NULL' : ''

  if (anchorType === 'deal') {
    const row = (await pool.query<DealRow>(`${dealSelectSql(caps.dealCols)} WHERE id = $1 LIMIT 1`, [anchorId])).rows[0]
    return row ? { anchorType: 'deal', row } : null
  }
  if (anchorType === 'contract') {
    const row = (await pool.query<ContractRow>(`${contractSelectSql(caps.contractCols)} WHERE id = $1 LIMIT 1`, [anchorId])).rows[0]
    return row ? { anchorType: 'contract', row } : null
  }
  if (anchorType === 'execution') {
    const row = (await pool.query<ExecutionRow>(`${executionSelectSql(caps.execCols)} WHERE id = $1${execAlive} LIMIT 1`, [anchorId])).rows[0]
    return row ? { anchorType: 'execution', row } : null
  }
  if (anchorType === 'business_cost') {
    if (!caps.hasOtherCostItems) return null
    const row = (await pool.query<OtherCostRow>(`${otherCostSelectSql(caps.otherCostCols)} WHERE id = $1${costAlive} LIMIT 1`, [anchorId])).rows[0]
    return row ? { anchorType: 'business_cost', row } : null
  }
  if (anchorType === 'contract_amount_item') {
    if (!caps.hasContractAmountItems) return null
    const row = (
      await pool.query<ContractAmountItemRow>(
        `SELECT id, contract_id, execution_id, amount_type, financial_effect, amount, currency, occurred_on, status, reason, created_by_auth_user_id
         FROM contract_amount_items WHERE id = $1${amountAlive} LIMIT 1`,
        [anchorId],
      )
    ).rows[0]
    return row ? { anchorType: 'contract_amount_item', row } : null
  }
  if (anchorType === 'statement') {
    if (!caps.hasArApStatements) return null
    const row = (
      await pool.query<StatementRow>(
        `SELECT id, code, direction, own_entity_id, party_id, currency, period_start, period_end, due_date,
                status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id
         FROM ar_ap_statements WHERE id = $1 LIMIT 1`,
        [anchorId],
      )
    ).rows[0]
    return row ? { anchorType: 'statement', row } : null
  }
  if (anchorType === 'invoice') {
    if (!caps.hasArApInvoices) return null
    const row = (
      await pool.query<InvoiceRow>(
        `SELECT id, code, direction, invoice_nature, original_invoice_id, invoice_kind, invoice_code, invoice_number,
                issue_date, due_date, own_entity_id, party_id, currency, tax_exclusive_amount, tax_amount, tax_rate,
                total_amount, allocated_amount, settled_amount, status, source_channel, pacta_submission_id, created_by_auth_user_id
         FROM ar_ap_invoices WHERE id = $1 LIMIT 1`,
        [anchorId],
      )
    ).rows[0]
    return row ? { anchorType: 'invoice', row } : null
  }
  if (!caps.hasArApPayments) return null
  const row = (
    await pool.query<PaymentRow>(
      `SELECT id, code, direction, payment_kind, original_payment_id, payment_date, own_entity_id, party_id,
              currency, total_amount, allocated_amount, refunded_amount, prelinked_contract_id, payment_method,
              bank_reference, status, created_by_auth_user_id
       FROM ar_ap_payments WHERE id = $1 LIMIT 1`,
      [anchorId],
    )
  ).rows[0]
  return row ? { anchorType: 'payment', row } : null
}

async function assertAnchorVisibleBeforeExpand(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  actor: RicherActor,
  anchorType: LineageAnchorType,
  anchorId: string,
): Promise<{ anchorRow: PreloadedAnchorRow; anchorAudit: CompleteOwnershipAudit | null }> {
  // Step 1: Load the anchor row once (cheap PK lookup reused directly by neighborhood/page builders)
  const anchorRow = await loadAnchorRow(pool, caps, anchorType, anchorId)
  if (!anchorRow) {
    throw new HttpError(404, '目标单据不存在或无权查看')
  }
  if (isGlobalReader(actor)) return { anchorRow, anchorAudit: null }

  // Step 2: Check anchor visibility directly (without expanding full graph!)
  const aliases: SourceAliasIndex = {
    costIdByLegacyFreightId: new Map(),
    costIdByEntryId: new Map(),
  }
  const audit = await evaluateCompleteContainerOwnership(
    pool,
    caps,
    actor,
    {
      dealIds: anchorType === 'deal' ? [anchorId] : [],
      contractIds: anchorType === 'contract' ? [anchorId] : [],
      executionIds: anchorType === 'execution' ? [anchorId] : [],
      costIds: anchorType === 'business_cost' ? [anchorId] : [],
      amountItemIds: anchorType === 'contract_amount_item' ? [anchorId] : [],
      statementIds: anchorType === 'statement' ? [anchorId] : [],
      invoiceIds: anchorType === 'invoice' ? [anchorId] : [],
      paymentIds: anchorType === 'payment' ? [anchorId] : [],
    },
    aliases,
  )

  const anchorVis: EntityVisibility | undefined =
    anchorType === 'deal'
      ? audit.deals.get(anchorId)
      : anchorType === 'contract'
        ? audit.contracts.get(anchorId)
        : anchorType === 'execution'
          ? audit.executions.get(anchorId)
          : anchorType === 'business_cost'
            ? audit.otherCosts.get(anchorId)?.visibility
            : anchorType === 'contract_amount_item'
              ? audit.amountItems.get(anchorId)
              : anchorType === 'statement'
                ? audit.statements.get(anchorId)?.visibility
                : anchorType === 'invoice'
                  ? audit.invoices.get(anchorId)?.visibility
                  : audit.payments.get(anchorId)?.visibility

  if (!anchorVis || anchorVis === 'masked') {
    throw new HttpError(404, '目标单据不存在或无权查看')
  }
  return { anchorRow, anchorAudit: audit }
}

// =========================================================================
// Raw Lineage Bundle & Bounded Neighborhood Fetcher
// =========================================================================

interface RawLineageBundle {
  deals: Map<string, DealRow>
  contracts: Map<string, ContractRow>
  contractRevisions: Map<string, ContractRevisionRow>
  contractLinesByContract: Map<string, ContractLineRow[]>
  executions: Map<string, ExecutionRow>
  profitSnapshots: Map<string, ProfitSnapshotRow>
  otherCosts: Map<string, OtherCostRow>
  otherCostEntriesByItem: Map<string, OtherCostEntryRow[]>
  otherCostAllocsByItem: Map<string, OtherCostOrderAllocRow[]>
  otherCostLedgerByItem: Map<string, OtherCostLedgerRow[]>
  otherCostContractsByItem: Map<string, OtherCostContractRow[]>
  amountItems: Map<string, ContractAmountItemRow>
  statements: Map<string, StatementRow>
  statementLines: StatementLineRow[]
  invoices: Map<string, InvoiceRow>
  invoiceAllocs: InvoiceAllocRow[]
  payments: Map<string, PaymentRow>
  paymentAllocs: PaymentAllocRow[]
  contractLinks: ContractLinkRow[]
  folioSupplyLinks: FolioSupplyLinkRow[]
  pactaProjections: PactaProjectionRow[]
  submissionCodeById: Map<string, string>
  /** Key: `${dealId}:${YYYY-MM}:${currency}` -> latest declaration row */
  verifiedProfitByKey: Map<string, VerifiedProfitDeclRow>
  /** Confirmed legacy settlement lines by executionId */
  legacySettlementLinesByExec: Map<string, LegacySettlementLineRow[]>
  /** Confirmed legacy settlement periods by legalContractId */
  legacySettlementPeriodsByContract: Map<string, LegacySettlementPeriodRow[]>
  /** Settled payment_reminder_settlements keys */
  settledReminderKeys: Set<string>
  aliases: SourceAliasIndex
  ownEntityNames: Map<string, string>
  partyNames: Map<string, string>
  fetchTruncatedKinds: Set<string>
  dbTotalCountsByKind: Map<LineageEntityKind, number>
}

function emptyBundle(): RawLineageBundle {
  return {
    deals: new Map(),
    contracts: new Map(),
    contractRevisions: new Map(),
    contractLinesByContract: new Map(),
    executions: new Map(),
    profitSnapshots: new Map(),
    otherCosts: new Map(),
    otherCostEntriesByItem: new Map(),
    otherCostAllocsByItem: new Map(),
    otherCostLedgerByItem: new Map(),
    otherCostContractsByItem: new Map(),
    amountItems: new Map(),
    statements: new Map(),
    statementLines: [],
    invoices: new Map(),
    invoiceAllocs: [],
    payments: new Map(),
    paymentAllocs: [],
    contractLinks: [],
    folioSupplyLinks: [],
    pactaProjections: [],
    submissionCodeById: new Map(),
    verifiedProfitByKey: new Map(),
    legacySettlementLinesByExec: new Map(),
    legacySettlementPeriodsByContract: new Map(),
    settledReminderKeys: new Set(),
    aliases: {
      costIdByLegacyFreightId: new Map(),
      costIdByEntryId: new Map(),
    },
    ownEntityNames: new Map(),
    partyNames: new Map(),
    fetchTruncatedKinds: new Set(),
    dbTotalCountsByKind: new Map(),
  }
}

async function hydrateBundleMetadata(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  bundle: RawLineageBundle,
): Promise<void> {
  const finalExecList = [...bundle.executions.keys()]
  const finalContractList = [...bundle.contracts.keys()]
  const finalDealList = [...bundle.deals.keys()]
  const finalCostList = [...bundle.otherCosts.keys()]

  // 1. Latest profit snapshot per execution (SQL GROUP BY MAX(revision), 1 row/execution!)
  if (finalExecList.length) {
    bundle.profitSnapshots = await loadLatestProfitSnapshots(pool, caps, finalExecList)
  }

  // 2. Frozen contract revisions for executions (exact currency precedence)
  if (caps.hasContractRevisions && finalExecList.length) {
    const revIds = uniq([
      ...[...bundle.executions.values()].map((e) => e.sale_contract_revision_id),
      ...[...bundle.executions.values()].map((e) => e.purchase_contract_revision_id),
    ])
    if (revIds.length) {
      const revRows = await queryIn<ContractRevisionRow>(
        pool,
        `SELECT id, contract_id, currency, unit_price, total_amount, tax_basis, tax_rate
         FROM legal_contract_revisions WHERE id = ANY($1::text[])`,
        revIds,
      )
      for (const r of revRows) bundle.contractRevisions.set(r.id, r)
    }
  }

  // 3. Contract lines for L1 estimated margin
  if (caps.hasContractLines && finalContractList.length) {
    const lineRows = await queryIn<ContractLineRow>(
      pool,
      `SELECT id, contract_id, product_id, quantity, quantity_unit, pricing_mode, unit_price, total_amount, tax_rate, tax_basis, valid_from, valid_to, sort_order
       FROM contract_lines WHERE contract_id = ANY($1::text[]) ORDER BY sort_order ASC, id ASC`,
      finalContractList,
    )
    for (const r of lineRows) {
      const list = bundle.contractLinesByContract.get(r.contract_id) ?? []
      list.push(r)
      bundle.contractLinesByContract.set(r.contract_id, list)
    }
  }

  // 4. Verified profit declarations (by deal + month + currency, latest revision per triple)
  if (caps.hasVerifiedProfit && finalDealList.length) {
    const vpRows = await queryIn<VerifiedProfitDeclRow>(
      pool,
      `SELECT id, deal_id, month, currency, revision, components
       FROM verified_profit_declarations
       WHERE deal_id = ANY($1::text[])
       ORDER BY revision DESC`,
      finalDealList,
    )
    for (const r of vpRows) {
      const m = toMonthStr(r.month)
      if (!m || !r.currency) continue
      const key = `${r.deal_id}:${m}:${r.currency}`
      if (!bundle.verifiedProfitByKey.has(key)) {
        bundle.verifiedProfitByKey.set(key, r)
      }
    }
  }

  // 5. Legacy confirmed settlement_periods & settlement_lines (Lock Type 1b + L3 verified layer)
  if (caps.hasLegacySettlementPeriods && caps.hasLegacySettlementLines && finalExecList.length) {
    const lLines = await queryIn<LegacySettlementLineRow>(
      pool,
      `SELECT sl.id, sp.id AS period_id, sp.deal_id, sp.legal_contract_id, sp.direction, sl.execution_id, sl.confirmed_amount
       FROM settlement_lines sl
       JOIN settlement_revisions sr ON sr.id = sl.revision_id
       JOIN settlement_periods sp ON sp.id = sr.period_id
       WHERE sl.execution_id = ANY($1::text[])
         AND sp.status = 'confirmed'
         AND sr.revision_number = sp.current_revision`,
      finalExecList,
    )
    for (const r of lLines) {
      const list = bundle.legacySettlementLinesByExec.get(r.execution_id) ?? []
      list.push(r)
      bundle.legacySettlementLinesByExec.set(r.execution_id, list)
    }
  }
  if (caps.hasLegacySettlementPeriods && finalContractList.length) {
    const lPeriods = await queryIn<LegacySettlementPeriodRow>(
      pool,
      `SELECT id, legal_contract_id, period_start, period_end
       FROM settlement_periods
       WHERE legal_contract_id = ANY($1::text[]) AND status = 'confirmed'`,
      finalContractList,
    )
    for (const p of lPeriods) {
      if (!p.legal_contract_id) continue
      const list = bundle.legacySettlementPeriodsByContract.get(p.legal_contract_id) ?? []
      list.push(p)
      bundle.legacySettlementPeriodsByContract.set(p.legal_contract_id, list)
    }
  }

  // 6. Manual payment reminder settlements (Lock Type 2b)
  if (caps.hasReminderSettlements && (finalExecList.length || finalCostList.length)) {
    const reminderKeys = uniq([
      ...finalExecList.flatMap((id) => [`exec-pay:${id}`, `exec-rec:${id}`]),
      ...finalCostList.map((id) => `cost:${id}`),
      ...[...bundle.otherCosts.values()]
        .filter((c) => c.legacy_freight_order_id)
        .map((c) => `freight:${c.legacy_freight_order_id}`),
    ])
    if (reminderKeys.length) {
      const rRows = await queryIn<{ reminder_key: string }>(
        pool,
        `SELECT reminder_key FROM payment_reminder_settlements WHERE reminder_key = ANY($1::text[])`,
        reminderKeys,
      )
      for (const r of rRows) bundle.settledReminderKeys.add(r.reminder_key)
    }
  }

  // 7. Pacta projections & submission codes
  if (caps.hasPactaProjections) {
    const targetIds = uniq([
      ...[...bundle.executions.values()].map((e) => e.pacta_fulfillment_line_id),
      ...[...bundle.executions.values()].map((e) => e.pacta_vehicle_group_id),
      ...finalCostList,
    ])
    if (targetIds.length) {
      bundle.pactaProjections = await queryIn<PactaProjectionRow>(
        pool,
        `SELECT target_kind, target_id, direction, reconciliation_status, invoice_status, settlement_status, is_locked
         FROM pacta.order_finance_status_projections
         WHERE target_id = ANY($1::text[])`,
        targetIds,
      )
    }
  }

  if (caps.hasPactaSubmissions) {
    const subIds = uniq([...bundle.invoices.values()].map((i) => i.pacta_submission_id))
    if (subIds.length) {
      const subRows = await queryIn<{ id: string; code: string }>(
        pool,
        `SELECT id, code FROM pacta.invoice_submissions WHERE id = ANY($1::text[])`,
        subIds,
      )
      for (const s of subRows) bundle.submissionCodeById.set(s.id, s.code)
    }
  }

  // 8. Own entity & party display names
  const ownIds = uniq([
    ...[...bundle.contracts.values()].map((c) => c.own_entity_id),
    ...[...bundle.otherCosts.values()].map((c) => c.own_entity_id),
    ...[...bundle.statements.values()].map((s) => s.own_entity_id),
    ...[...bundle.invoices.values()].map((i) => i.own_entity_id),
    ...[...bundle.payments.values()].map((p) => p.own_entity_id),
  ])
  if (ownIds.length) {
    const ownRows = await queryIn<{ id: string; name: string }>(
      pool,
      `SELECT id, name FROM own_entities WHERE id = ANY($1::text[])`,
      ownIds,
    )
    for (const r of ownRows) bundle.ownEntityNames.set(r.id, r.name)
  }

  const partyIds = uniq([
    ...[...bundle.contracts.values()].map((c) => c.party_id),
    ...[...bundle.otherCosts.values()].map((c) => c.payee_party_id),
    ...[...bundle.statements.values()].map((s) => s.party_id),
    ...[...bundle.invoices.values()].map((i) => i.party_id),
    ...[...bundle.payments.values()].map((p) => p.party_id),
  ])
  if (partyIds.length) {
    const partyRows = await queryIn<{ id: string; name: string }>(
      pool,
      `SELECT id, name FROM parties WHERE id = ANY($1::text[])`,
      partyIds,
    )
    for (const r of partyRows) bundle.partyNames.set(r.id, r.name)
  }
}

async function fetchBoundedNeighborhood(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  anchorType: LineageAnchorType,
  anchorId: string,
  preloadedAnchor?: PreloadedAnchorRow,
): Promise<RawLineageBundle> {
  const bundle = emptyBundle()
  const execAlive = caps.execHasDeletedAt ? ' AND deleted_at IS NULL' : ''
  const costAlive = caps.otherCostCols.has('deleted_at') ? ' AND deleted_at IS NULL' : ''
  const amountAlive = caps.amountItemHasDeletedAt ? ' AND deleted_at IS NULL' : ''

  const dealIds = new Set<string>()
  const contractIds = new Set<string>()
  const executionIds = new Set<string>()
  const costIds = new Set<string>()
  const amountItemIds = new Set<string>()
  const statementIds = new Set<string>()
  const invoiceIds = new Set<string>()
  const paymentIds = new Set<string>()

  const markIfTruncated = (kind: string, fetchedLen: number) => {
    if (fetchedLen >= HARD_FETCH_LIMIT) bundle.fetchTruncatedKinds.add(kind)
  }

  const loadDealsByIds = async (ids: string[]) => {
    const missing = uniq(ids).filter((id) => !bundle.deals.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<DealRow>(
      pool,
      `${dealSelectSql(caps.dealCols)} WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      missing,
    )
    for (const r of rows) {
      bundle.deals.set(r.id, r)
      dealIds.add(r.id)
    }
  }

  const loadContractsByIds = async (ids: string[]) => {
    const missing = uniq(ids).filter((id) => !bundle.contracts.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<ContractRow>(
      pool,
      `${contractSelectSql(caps.contractCols)} WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      missing,
    )
    for (const r of rows) {
      bundle.contracts.set(r.id, r)
      contractIds.add(r.id)
      if (r.deal_id) dealIds.add(r.deal_id)
    }
  }

  const loadExecutionsByIds = async (ids: string[]) => {
    const missing = uniq(ids).filter((id) => !bundle.executions.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<ExecutionRow>(
      pool,
      `${executionSelectSql(caps.execCols)} WHERE id = ANY($1::text[])${execAlive} LIMIT ${HARD_FETCH_LIMIT}`,
      missing,
    )
    for (const r of rows) {
      bundle.executions.set(r.id, r)
      executionIds.add(r.id)
      if (r.deal_id) dealIds.add(r.deal_id)
      if (r.purchase_contract_id) contractIds.add(r.purchase_contract_id)
      if (r.sale_contract_id) contractIds.add(r.sale_contract_id)
    }
  }

  const loadOtherCostsByIds = async (ids: string[]) => {
    if (!caps.hasOtherCostItems) return
    const missing = uniq(ids).filter((id) => !bundle.otherCosts.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<OtherCostRow>(
      pool,
      `${otherCostSelectSql(caps.otherCostCols)} WHERE id = ANY($1::text[])${costAlive} LIMIT ${HARD_FETCH_LIMIT}`,
      missing,
    )
    for (const r of rows) {
      bundle.otherCosts.set(r.id, r)
      costIds.add(r.id)
      if (r.legacy_freight_order_id) {
        bundle.aliases.costIdByLegacyFreightId.set(r.legacy_freight_order_id, r.id)
      }
      if (r.deal_id) dealIds.add(r.deal_id)
      if (r.contract_id) contractIds.add(r.contract_id)
    }
  }

  const loadAmountItemsByIds = async (ids: string[]) => {
    if (!caps.hasContractAmountItems) return
    const missing = uniq(ids).filter((id) => !bundle.amountItems.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<ContractAmountItemRow>(
      pool,
      `SELECT id, contract_id, execution_id, amount_type, financial_effect, amount, currency, occurred_on, status, reason, created_by_auth_user_id
       FROM contract_amount_items WHERE id = ANY($1::text[])${amountAlive} LIMIT ${HARD_FETCH_LIMIT}`,
      missing,
    )
    for (const r of rows) {
      bundle.amountItems.set(r.id, r)
      amountItemIds.add(r.id)
      if (r.contract_id) contractIds.add(r.contract_id)
      if (r.execution_id) executionIds.add(r.execution_id)
    }
  }

  const loadStatementsByIds = async (ids: string[]) => {
    if (!caps.hasArApStatements) return
    const missing = uniq(ids).filter((id) => !bundle.statements.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<StatementRow>(
      pool,
      `SELECT id, code, direction, own_entity_id, party_id, currency, period_start, period_end, due_date,
              status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id
       FROM ar_ap_statements WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      missing,
    )
    for (const r of rows) {
      bundle.statements.set(r.id, r)
      statementIds.add(r.id)
    }
  }

  const loadInvoicesByIds = async (ids: string[]) => {
    if (!caps.hasArApInvoices) return
    const missing = uniq(ids).filter((id) => !bundle.invoices.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<InvoiceRow>(
      pool,
      `SELECT id, code, direction, invoice_nature, original_invoice_id, invoice_kind, invoice_code, invoice_number,
              issue_date, due_date, own_entity_id, party_id, currency, tax_exclusive_amount, tax_amount, tax_rate,
              total_amount, allocated_amount, settled_amount, status, source_channel, pacta_submission_id, created_by_auth_user_id
       FROM ar_ap_invoices WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      missing,
    )
    for (const r of rows) {
      bundle.invoices.set(r.id, r)
      invoiceIds.add(r.id)
    }
  }

  const loadPaymentsByIds = async (ids: string[]) => {
    if (!caps.hasArApPayments) return
    const missing = uniq(ids).filter((id) => !bundle.payments.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<PaymentRow>(
      pool,
      `SELECT id, code, direction, payment_kind, original_payment_id, payment_date, own_entity_id, party_id,
              currency, total_amount, allocated_amount, refunded_amount, prelinked_contract_id, payment_method,
              bank_reference, status, created_by_auth_user_id
       FROM ar_ap_payments WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      missing,
    )
    for (const r of rows) {
      bundle.payments.set(r.id, r)
      paymentIds.add(r.id)
      if (r.prelinked_contract_id) contractIds.add(r.prelinked_contract_id)
    }
  }

  const registerNormalizedSource = (sourceType: string | null, sourceId: string | null) => {
    const norm = normalizeSourceRef(sourceType, sourceId, bundle.aliases)
    if (!norm) return
    if (norm.kind === 'execution') executionIds.add(norm.id)
    else if (norm.kind === 'business_cost') costIds.add(norm.id)
    else if (norm.kind === 'contract_amount_item') amountItemIds.add(norm.id)
  }

  // Layer 0: Seed Anchor (reuse preloaded anchor row from auth guard to save a duplicate PK lookup)
  if (preloadedAnchor && preloadedAnchor.anchorType === anchorType && preloadedAnchor.row.id === anchorId) {
    if (preloadedAnchor.anchorType === 'deal') {
      bundle.deals.set(preloadedAnchor.row.id, preloadedAnchor.row)
      dealIds.add(preloadedAnchor.row.id)
    } else if (preloadedAnchor.anchorType === 'contract') {
      bundle.contracts.set(preloadedAnchor.row.id, preloadedAnchor.row)
      contractIds.add(preloadedAnchor.row.id)
      if (preloadedAnchor.row.deal_id) dealIds.add(preloadedAnchor.row.deal_id)
    } else if (preloadedAnchor.anchorType === 'execution') {
      bundle.executions.set(preloadedAnchor.row.id, preloadedAnchor.row)
      executionIds.add(preloadedAnchor.row.id)
      if (preloadedAnchor.row.deal_id) dealIds.add(preloadedAnchor.row.deal_id)
      if (preloadedAnchor.row.purchase_contract_id) contractIds.add(preloadedAnchor.row.purchase_contract_id)
      if (preloadedAnchor.row.sale_contract_id) contractIds.add(preloadedAnchor.row.sale_contract_id)
    } else if (preloadedAnchor.anchorType === 'business_cost') {
      bundle.otherCosts.set(preloadedAnchor.row.id, preloadedAnchor.row)
      costIds.add(preloadedAnchor.row.id)
      if (preloadedAnchor.row.legacy_freight_order_id) {
        bundle.aliases.costIdByLegacyFreightId.set(preloadedAnchor.row.legacy_freight_order_id, preloadedAnchor.row.id)
      }
      if (preloadedAnchor.row.deal_id) dealIds.add(preloadedAnchor.row.deal_id)
      if (preloadedAnchor.row.contract_id) contractIds.add(preloadedAnchor.row.contract_id)
    } else if (preloadedAnchor.anchorType === 'contract_amount_item') {
      bundle.amountItems.set(preloadedAnchor.row.id, preloadedAnchor.row)
      amountItemIds.add(preloadedAnchor.row.id)
      if (preloadedAnchor.row.contract_id) contractIds.add(preloadedAnchor.row.contract_id)
      if (preloadedAnchor.row.execution_id) executionIds.add(preloadedAnchor.row.execution_id)
    } else if (preloadedAnchor.anchorType === 'statement') {
      bundle.statements.set(preloadedAnchor.row.id, preloadedAnchor.row)
      statementIds.add(preloadedAnchor.row.id)
    } else if (preloadedAnchor.anchorType === 'invoice') {
      bundle.invoices.set(preloadedAnchor.row.id, preloadedAnchor.row)
      invoiceIds.add(preloadedAnchor.row.id)
    } else if (preloadedAnchor.anchorType === 'payment') {
      bundle.payments.set(preloadedAnchor.row.id, preloadedAnchor.row)
      paymentIds.add(preloadedAnchor.row.id)
      if (preloadedAnchor.row.prelinked_contract_id) contractIds.add(preloadedAnchor.row.prelinked_contract_id)
    }
  } else if (anchorType === 'deal') await loadDealsByIds([anchorId])
  else if (anchorType === 'contract') await loadContractsByIds([anchorId])
  else if (anchorType === 'execution') await loadExecutionsByIds([anchorId])
  else if (anchorType === 'business_cost') await loadOtherCostsByIds([anchorId])
  else if (anchorType === 'contract_amount_item') await loadAmountItemsByIds([anchorId])
  else if (anchorType === 'statement') await loadStatementsByIds([anchorId])
  else if (anchorType === 'invoice') await loadInvoicesByIds([anchorId])
  else if (anchorType === 'payment') await loadPaymentsByIds([anchorId])

  // Layer 1: Expand from financial anchor
  if (paymentIds.size > 0 && caps.hasArApPayments) {
    const relatedPayRows = await queryIn<{ id: string; original_payment_id: string | null }>(
      pool,
      `SELECT id, original_payment_id FROM ar_ap_payments
       WHERE original_payment_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      [...paymentIds],
    )
    markIfTruncated('payment', relatedPayRows.length)
    await loadPaymentsByIds(
      uniq([
        ...relatedPayRows.map((r) => r.id),
        ...[...bundle.payments.values()].map((p) => p.original_payment_id),
      ]),
    )
    const pAllocs = await queryIn<PaymentAllocRow>(
      pool,
      `SELECT id, payment_id, target_kind, entry_kind, invoice_id, statement_id, source_type, source_id,
              target_payment_id, allocated_amount, effective_date, is_active
       FROM ar_ap_payment_allocations
       WHERE is_active = true AND (payment_id = ANY($1::text[]) OR target_payment_id = ANY($1::text[]))
       ORDER BY effective_date DESC, id ASC
       LIMIT ${HARD_FETCH_LIMIT}`,
      [...paymentIds],
    )
    markIfTruncated('payment_alloc', pAllocs.length)
    await resolveLegacySourceAliases(pool, caps, pAllocs, bundle.aliases)
    for (const a of pAllocs) {
      if (a.invoice_id) invoiceIds.add(a.invoice_id)
      if (a.statement_id) statementIds.add(a.statement_id)
      if (a.target_payment_id) paymentIds.add(a.target_payment_id)
      if (a.payment_id) paymentIds.add(a.payment_id)
      registerNormalizedSource(a.source_type, a.source_id)
    }
    await Promise.all([
      loadPaymentsByIds([...paymentIds]),
      loadInvoicesByIds([...invoiceIds]),
      loadStatementsByIds([...statementIds]),
    ])
  }

  if (invoiceIds.size > 0 && caps.hasArApInvoices) {
    const origIds = uniq([...bundle.invoices.values()].map((i) => i.original_invoice_id))
    if (origIds.length) await loadInvoicesByIds(origIds)
    const redRows = await queryIn<{ id: string }>(
      pool,
      `SELECT id FROM ar_ap_invoices WHERE original_invoice_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      [...invoiceIds],
    )
    if (redRows.length) await loadInvoicesByIds(redRows.map((r) => r.id))

    const invAllocs = await queryIn<InvoiceAllocRow>(
      pool,
      `SELECT id, invoice_id, allocation_mode, statement_id, statement_line_id, source_type, source_id,
              legal_contract_id, allocated_amount, is_active
       FROM ar_ap_invoice_allocations
       WHERE is_active = true AND invoice_id = ANY($1::text[])
       ORDER BY id ASC
       LIMIT ${HARD_FETCH_LIMIT}`,
      [...invoiceIds],
    )
    markIfTruncated('invoice_alloc', invAllocs.length)
    await resolveLegacySourceAliases(pool, caps, invAllocs, bundle.aliases)
    for (const a of invAllocs) {
      if (a.statement_id) statementIds.add(a.statement_id)
      if (a.legal_contract_id) contractIds.add(a.legal_contract_id)
      registerNormalizedSource(a.source_type, a.source_id)
    }
    await loadStatementsByIds([...statementIds])
  }

  if (statementIds.size > 0 && caps.hasArApStatements) {
    const sLines = await queryIn<StatementLineRow>(
      pool,
      `SELECT id, statement_id, revision_number, is_active_head, source_type, source_id,
              legal_contract_id, deal_id, system_estimated_amount, adjustment_amount, confirmed_line_amount
       FROM ar_ap_statement_lines
       WHERE statement_id = ANY($1::text[]) AND is_active_head = true
       ORDER BY id ASC
       LIMIT ${HARD_FETCH_LIMIT}`,
      [...statementIds],
    )
    markIfTruncated('statement_line', sLines.length)
    await resolveLegacySourceAliases(pool, caps, sLines, bundle.aliases)
    for (const l of sLines) {
      if (l.deal_id) dealIds.add(l.deal_id)
      if (l.legal_contract_id) contractIds.add(l.legal_contract_id)
      registerNormalizedSource(l.source_type, l.source_id)
    }
  }

  await Promise.all([
    loadExecutionsByIds([...executionIds]),
    loadOtherCostsByIds([...costIds]),
    loadAmountItemsByIds([...amountItemIds]),
  ])

  // If anchored on business_cost, discover linked executions & contracts
  if (costIds.size > 0 && caps.hasOtherCostItems) {
    if (caps.hasOtherCostOrderAllocs) {
      const allocRows = await queryIn<OtherCostOrderAllocRow>(
        pool,
        `SELECT id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id, weight_ton, allocated_amount, effective_month
         FROM other_cost_order_allocations
         WHERE cost_item_id = ANY($1::text[])
         ORDER BY id ASC
         LIMIT ${HARD_FETCH_LIMIT}`,
        [...costIds],
      )
      markIfTruncated('business_cost_alloc', allocRows.length)
      const flIds = uniq(allocRows.map((a) => a.fulfillment_line_id))
      for (const a of allocRows) {
        if (a.legacy_execution_id) executionIds.add(a.legacy_execution_id)
      }
      if (flIds.length && caps.execCols.has('pacta_fulfillment_line_id')) {
        const execByFl = await queryIn<{ id: string }>(
          pool,
          `SELECT id FROM executions WHERE pacta_fulfillment_line_id = ANY($1::text[])${execAlive} LIMIT ${HARD_FETCH_LIMIT}`,
          flIds,
        )
        for (const r of execByFl) executionIds.add(r.id)
      }
    }
    if (caps.hasOtherCostContracts) {
      const ccRows = await queryIn<OtherCostContractRow>(
        pool,
        `SELECT cost_item_id, legal_contract_id, source_role FROM other_cost_contracts
         WHERE cost_item_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
        [...costIds],
      )
      for (const r of ccRows) contractIds.add(r.legal_contract_id)
    }
    await loadExecutionsByIds([...executionIds])
  }

  // Layer 2: Deal <-> Contract Hierarchy <-> M2M Supply Links <-> Executions
  await loadContractsByIds([...contractIds])
  await loadDealsByIds([...dealIds])

  if (anchorType === 'deal' && dealIds.size > 0) {
    const dealContracts = await queryIn<ContractRow>(
      pool,
      `${contractSelectSql(caps.contractCols)} WHERE deal_id = ANY($1::text[]) ORDER BY contract_number ASC, id ASC LIMIT ${HARD_FETCH_LIMIT}`,
      [...dealIds],
    )
    markIfTruncated('contract', dealContracts.length)
    for (const c of dealContracts) {
      bundle.contracts.set(c.id, c)
      contractIds.add(c.id)
    }
    const dealExecCountRow = (
      await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM executions WHERE deal_id = $1${execAlive}`,
        [anchorId],
      )
    ).rows[0]
    const totalDealExecs = Number(dealExecCountRow?.cnt ?? 0)
    if (totalDealExecs > HARD_FETCH_LIMIT) {
      bundle.fetchTruncatedKinds.add('execution')
      bundle.dbTotalCountsByKind.set('execution', totalDealExecs)
    }
    const dealExecs = await queryIn<ExecutionRow>(
      pool,
      `${executionSelectSql(caps.execCols)} WHERE deal_id = ANY($1::text[])${execAlive} ORDER BY execution_date DESC, id ASC LIMIT ${HARD_FETCH_LIMIT}`,
      [...dealIds],
    )
    markIfTruncated('execution', dealExecs.length)
    for (const e of dealExecs) {
      bundle.executions.set(e.id, e)
      executionIds.add(e.id)
      if (e.purchase_contract_id) contractIds.add(e.purchase_contract_id)
      if (e.sale_contract_id) contractIds.add(e.sale_contract_id)
    }
  }

  if (contractIds.size > 0 && caps.contractCols.has('parent_contract_id')) {
    const parentIds = uniq([...bundle.contracts.values()].map((c) => c.parent_contract_id))
    if (parentIds.length) await loadContractsByIds(parentIds)

    const childRows = await queryIn<ContractRow>(
      pool,
      `${contractSelectSql(caps.contractCols)} WHERE parent_contract_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      [...contractIds],
    )
    for (const c of childRows) {
      bundle.contracts.set(c.id, c)
      contractIds.add(c.id)
      if (c.deal_id) dealIds.add(c.deal_id)
    }
  }

  if (contractIds.size > 0 && caps.hasContractLinks) {
    const links = await queryIn<ContractLinkRow>(
      pool,
      `SELECT id, deal_id, purchase_contract_id, sale_contract_id
       FROM contract_links
       WHERE purchase_contract_id = ANY($1::text[]) OR sale_contract_id = ANY($1::text[])
       LIMIT ${HARD_FETCH_LIMIT}`,
      [...contractIds],
    )
    bundle.contractLinks = links
    for (const l of links) dealIds.add(l.deal_id)
    await loadContractsByIds(
      uniq([...links.map((l) => l.purchase_contract_id), ...links.map((l) => l.sale_contract_id)]),
    )
  }

  if (contractIds.size > 0 && caps.hasFolioSupplyLinks) {
    const folioIds = uniq([...bundle.contracts.values()].map((c) => c.folio_contract_id))
    if (folioIds.length) {
      const fLinks = await queryIn<FolioSupplyLinkRow>(
        pool,
        `SELECT id, purchase_contract_id, sales_contract_id, planned_quantity, planned_unit, cost_source_mode
         FROM folio.contract_supply_links
         WHERE status = 'active' AND (purchase_contract_id = ANY($1::text[]) OR sales_contract_id = ANY($1::text[]))
         LIMIT ${HARD_FETCH_LIMIT}`,
        folioIds,
      )
      bundle.folioSupplyLinks = fLinks
      const linkedFolioIds = uniq([
        ...fLinks.map((l) => l.purchase_contract_id),
        ...fLinks.map((l) => l.sales_contract_id),
      ]).filter((fid) => ![...bundle.contracts.values()].some((c) => c.folio_contract_id === fid))
      if (linkedFolioIds.length) {
        const extraC = await queryIn<ContractRow>(
          pool,
          `${contractSelectSql(caps.contractCols)} WHERE folio_contract_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
          linkedFolioIds,
        )
        for (const c of extraC) {
          bundle.contracts.set(c.id, c)
          contractIds.add(c.id)
          if (c.deal_id) dealIds.add(c.deal_id)
        }
      }
    }
  }

  if ((anchorType === 'deal' || anchorType === 'contract') && contractIds.size > 0) {
    const cList = [...contractIds]
    const cntRows = await queryIn<{ cnt: string }>(
      pool,
      `SELECT COUNT(*)::text AS cnt FROM executions
       WHERE (purchase_contract_id = ANY($1::text[]) OR sale_contract_id = ANY($1::text[]))${execAlive}`,
      cList,
    )
    const totalExecCount = cntRows.reduce((acc, r) => acc + Number(r.cnt ?? 0), 0)
    if (totalExecCount > HARD_FETCH_LIMIT) {
      bundle.fetchTruncatedKinds.add('execution')
      const prev = bundle.dbTotalCountsByKind.get('execution') ?? 0
      bundle.dbTotalCountsByKind.set('execution', Math.max(prev, totalExecCount))
    }
    const execRows = await queryIn<ExecutionRow>(
      pool,
      `${executionSelectSql(caps.execCols)}
       WHERE (purchase_contract_id = ANY($1::text[]) OR sale_contract_id = ANY($1::text[]))${execAlive}
       ORDER BY execution_date DESC, id ASC
       LIMIT ${HARD_FETCH_LIMIT}`,
      cList,
    )
    markIfTruncated('execution', execRows.length)
    for (const e of execRows) {
      bundle.executions.set(e.id, e)
      executionIds.add(e.id)
      if (e.deal_id) dealIds.add(e.deal_id)
      if (e.purchase_contract_id) contractIds.add(e.purchase_contract_id)
      if (e.sale_contract_id) contractIds.add(e.sale_contract_id)
    }
  }

  await loadContractsByIds([...contractIds])
  await loadDealsByIds([...dealIds])

  // Layer 3: Business Costs & Contract Amount Items
  const allExecIds = [...executionIds]
  const allContractIds = [...contractIds]
  const allDealIds = [...dealIds]
  const allFulfillmentLineIds = uniq([...bundle.executions.values()].map((e) => e.pacta_fulfillment_line_id))

  if (caps.hasOtherCostItems) {
    const discoveredCostIds = new Set<string>(costIds)
    if (allExecIds.length && caps.hasOtherCostOrderAllocs) {
      const allocByExec = await queryIn<{ cost_item_id: string }>(
        pool,
        `SELECT DISTINCT cost_item_id FROM other_cost_order_allocations
         WHERE legacy_execution_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
        allExecIds,
      )
      for (const r of allocByExec) discoveredCostIds.add(r.cost_item_id)
    }
    if (allFulfillmentLineIds.length && caps.hasOtherCostOrderAllocs) {
      const allocByLine = await queryIn<{ cost_item_id: string }>(
        pool,
        `SELECT DISTINCT cost_item_id FROM other_cost_order_allocations
         WHERE fulfillment_line_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
        allFulfillmentLineIds,
      )
      for (const r of allocByLine) discoveredCostIds.add(r.cost_item_id)
    }
    if (allContractIds.length && caps.hasOtherCostContracts) {
      const costByContract = await queryIn<{ cost_item_id: string }>(
        pool,
        `SELECT DISTINCT cost_item_id FROM other_cost_contracts
         WHERE legal_contract_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
        allContractIds,
      )
      for (const r of costByContract) discoveredCostIds.add(r.cost_item_id)
    }
    if (allContractIds.length) {
      const directCostByContract = await queryIn<{ id: string }>(
        pool,
        `SELECT id FROM other_cost_items WHERE contract_id = ANY($1::text[])${costAlive} LIMIT ${HARD_FETCH_LIMIT}`,
        allContractIds,
      )
      for (const r of directCostByContract) discoveredCostIds.add(r.id)
    }
    if (allDealIds.length) {
      const directCostByDeal = await queryIn<{ id: string }>(
        pool,
        `SELECT id FROM other_cost_items WHERE deal_id = ANY($1::text[])${costAlive} LIMIT ${HARD_FETCH_LIMIT}`,
        allDealIds,
      )
      for (const r of directCostByDeal) discoveredCostIds.add(r.id)
    }
    await loadOtherCostsByIds([...discoveredCostIds])

    const allCostIds = [...bundle.otherCosts.keys()]
    if (allCostIds.length) {
      if (caps.hasOtherCostEntries) {
        const entryRows = await queryIn<OtherCostEntryRow>(
          pool,
          `${otherCostEntrySelectSql(caps.otherCostEntryCols)}
           WHERE cost_item_id = ANY($1::text[])
           ORDER BY occurred_on ASC, created_at ASC`,
          allCostIds,
        )
        for (const e of entryRows) {
          const list = bundle.otherCostEntriesByItem.get(e.cost_item_id) ?? []
          list.push(e)
          bundle.otherCostEntriesByItem.set(e.cost_item_id, list)
          bundle.aliases.costIdByEntryId.set(e.id, e.cost_item_id)
          if (e.source_statement_id) statementIds.add(e.source_statement_id)
        }
      }
      if (caps.hasOtherCostOrderAllocs) {
        const allocRows = await queryIn<OtherCostOrderAllocRow>(
          pool,
          `SELECT id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id, weight_ton, allocated_amount, effective_month
           FROM other_cost_order_allocations
           WHERE cost_item_id = ANY($1::text[])
           ORDER BY id ASC
           LIMIT ${HARD_FETCH_LIMIT}`,
          allCostIds,
        )
        markIfTruncated('business_cost_alloc', allocRows.length)
        const extraFlIds = new Set<string>()
        const extraExecIds = new Set<string>()
        for (const a of allocRows) {
          const list = bundle.otherCostAllocsByItem.get(a.cost_item_id) ?? []
          list.push(a)
          bundle.otherCostAllocsByItem.set(a.cost_item_id, list)
          if (a.legacy_execution_id && !bundle.executions.has(a.legacy_execution_id)) {
            extraExecIds.add(a.legacy_execution_id)
          }
          if (a.fulfillment_line_id) extraFlIds.add(a.fulfillment_line_id)
        }
        if (extraExecIds.size > 0) await loadExecutionsByIds([...extraExecIds])
        if (extraFlIds.size > 0 && caps.execCols.has('pacta_fulfillment_line_id')) {
          const siblingExecs = await queryIn<{ id: string }>(
            pool,
            `SELECT id FROM executions WHERE pacta_fulfillment_line_id = ANY($1::text[])${execAlive} LIMIT ${HARD_FETCH_LIMIT}`,
            [...extraFlIds],
          )
          await loadExecutionsByIds(siblingExecs.map((r) => r.id))
        }
      }
      if (caps.hasOtherCostLedger) {
        const ledgerRows = await queryIn<OtherCostLedgerRow>(
          pool,
          `SELECT cost_item_id, execution_id, fulfillment_line_id, deal_id, currency, effective_month, delta_amount, entry_kind
           FROM other_cost_allocation_ledger
           WHERE cost_item_id = ANY($1::text[])`,
          allCostIds,
        )
        for (const l of ledgerRows) {
          const list = bundle.otherCostLedgerByItem.get(l.cost_item_id) ?? []
          list.push(l)
          bundle.otherCostLedgerByItem.set(l.cost_item_id, list)
        }
      }
      if (caps.hasOtherCostContracts) {
        const ccRows = await queryIn<OtherCostContractRow>(
          pool,
          `SELECT cost_item_id, legal_contract_id, source_role FROM other_cost_contracts
           WHERE cost_item_id = ANY($1::text[])`,
          allCostIds,
        )
        for (const r of ccRows) {
          const list = bundle.otherCostContractsByItem.get(r.cost_item_id) ?? []
          list.push(r)
          bundle.otherCostContractsByItem.set(r.cost_item_id, list)
        }
      }
    }
  }

  if (caps.hasContractAmountItems && (allExecIds.length || allContractIds.length)) {
    const caiIds = new Set<string>(amountItemIds)
    if (allExecIds.length) {
      const byExec = await queryIn<{ id: string }>(
        pool,
        `SELECT id FROM contract_amount_items WHERE execution_id = ANY($1::text[])${amountAlive} LIMIT ${HARD_FETCH_LIMIT}`,
        allExecIds,
      )
      for (const r of byExec) caiIds.add(r.id)
    }
    if (allContractIds.length) {
      const byContract = await queryIn<{ id: string }>(
        pool,
        `SELECT id FROM contract_amount_items WHERE contract_id = ANY($1::text[])${amountAlive} LIMIT ${HARD_FETCH_LIMIT}`,
        allContractIds,
      )
      for (const r of byContract) caiIds.add(r.id)
    }
    await loadAmountItemsByIds([...caiIds])
  }

  await loadContractsByIds([...contractIds])
  await loadDealsByIds([...dealIds])

  // Layer 4: Downstream AR/AP (including legacy freight_order & other_cost_entry source_ids!)
  const collectExpandedSourceIds = () =>
    uniq([
      ...bundle.executions.keys(),
      ...bundle.otherCosts.keys(),
      ...bundle.amountItems.keys(),
      ...bundle.aliases.costIdByLegacyFreightId.keys(),
      ...bundle.aliases.costIdByEntryId.keys(),
    ])

  const allSourceIds = collectExpandedSourceIds()
  const finalContractIds = [...bundle.contracts.keys()]

  if (caps.hasArApStatements) {
    if (allSourceIds.length) {
      const stmtLineBySrc = await queryIn<{ statement_id: string }>(
        pool,
        `SELECT DISTINCT statement_id
         FROM ar_ap_statement_lines
         WHERE is_active_head = true AND source_id = ANY($1::text[])
         LIMIT ${HARD_FETCH_LIMIT}`,
        allSourceIds,
      )
      for (const l of stmtLineBySrc) statementIds.add(l.statement_id)
    }
    await loadStatementsByIds([...statementIds])

    if (statementIds.size > 0) {
      const allStmtLines = await queryIn<StatementLineRow>(
        pool,
        `SELECT id, statement_id, revision_number, is_active_head, source_type, source_id,
                legal_contract_id, deal_id, system_estimated_amount, adjustment_amount, confirmed_line_amount
         FROM ar_ap_statement_lines
         WHERE statement_id = ANY($1::text[]) AND is_active_head = true
         ORDER BY id ASC
         LIMIT ${HARD_FETCH_LIMIT}`,
        [...statementIds],
      )
      markIfTruncated('statement_line', allStmtLines.length)
      bundle.statementLines = allStmtLines
      await resolveLegacySourceAliases(pool, caps, allStmtLines, bundle.aliases)

      const extraExecs: string[] = []
      const extraCosts: string[] = []
      const extraAmounts: string[] = []
      const extraDeals: string[] = []
      const extraContracts: string[] = []
      for (const l of allStmtLines) {
        if (l.deal_id && !bundle.deals.has(l.deal_id)) extraDeals.push(l.deal_id)
        if (l.legal_contract_id && !bundle.contracts.has(l.legal_contract_id)) extraContracts.push(l.legal_contract_id)
        const norm = normalizeSourceRef(l.source_type, l.source_id, bundle.aliases)
        if (!norm) continue
        if (norm.kind === 'execution' && !bundle.executions.has(norm.id)) extraExecs.push(norm.id)
        else if (norm.kind === 'business_cost' && !bundle.otherCosts.has(norm.id)) extraCosts.push(norm.id)
        else if (norm.kind === 'contract_amount_item' && !bundle.amountItems.has(norm.id)) extraAmounts.push(norm.id)
      }
      await Promise.all([
        loadExecutionsByIds(extraExecs),
        loadOtherCostsByIds(extraCosts),
        loadAmountItemsByIds(extraAmounts),
      ])
      await loadContractsByIds([...contractIds, ...extraContracts])
      await loadDealsByIds([...dealIds, ...extraDeals])
    }
  }

  if (caps.hasArApInvoices) {
    const discoveredInvIds = new Set<string>(invoiceIds)
    const stmtList = [...bundle.statements.keys()]
    if (stmtList.length) {
      const invByStmt = await queryIn<{ invoice_id: string }>(
        pool,
        `SELECT DISTINCT invoice_id FROM ar_ap_invoice_allocations
         WHERE statement_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`,
        stmtList,
      )
      for (const r of invByStmt) discoveredInvIds.add(r.invoice_id)
    }
    const expandedSrcIds = collectExpandedSourceIds()
    if (expandedSrcIds.length) {
      const invBySrc = await queryIn<{ invoice_id: string }>(
        pool,
        `SELECT DISTINCT invoice_id FROM ar_ap_invoice_allocations
         WHERE source_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`,
        expandedSrcIds,
      )
      for (const r of invBySrc) discoveredInvIds.add(r.invoice_id)
    }
    if (finalContractIds.length) {
      const invByContract = await queryIn<{ invoice_id: string }>(
        pool,
        `SELECT DISTINCT invoice_id FROM ar_ap_invoice_allocations
         WHERE legal_contract_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`,
        finalContractIds,
      )
      for (const r of invByContract) discoveredInvIds.add(r.invoice_id)
    }
    await loadInvoicesByIds([...discoveredInvIds])

    if (bundle.invoices.size > 0) {
      const origIds = uniq([...bundle.invoices.values()].map((i) => i.original_invoice_id))
      if (origIds.length) await loadInvoicesByIds(origIds)
      const redRows = await queryIn<{ id: string }>(
        pool,
        `SELECT id FROM ar_ap_invoices WHERE original_invoice_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
        [...bundle.invoices.keys()],
      )
      if (redRows.length) await loadInvoicesByIds(redRows.map((r) => r.id))

      bundle.invoiceAllocs = await queryIn<InvoiceAllocRow>(
        pool,
        `SELECT id, invoice_id, allocation_mode, statement_id, statement_line_id, source_type, source_id,
                legal_contract_id, allocated_amount, is_active
         FROM ar_ap_invoice_allocations
         WHERE invoice_id = ANY($1::text[]) AND is_active = true
         ORDER BY id ASC
         LIMIT ${HARD_FETCH_LIMIT}`,
        [...bundle.invoices.keys()],
      )
      markIfTruncated('invoice_alloc', bundle.invoiceAllocs.length)
      await resolveLegacySourceAliases(pool, caps, bundle.invoiceAllocs, bundle.aliases)

      const extraExecs: string[] = []
      const extraCosts: string[] = []
      const extraAmounts: string[] = []
      const extraContracts: string[] = []
      for (const a of bundle.invoiceAllocs) {
        if (a.legal_contract_id && !bundle.contracts.has(a.legal_contract_id)) extraContracts.push(a.legal_contract_id)
        const norm = normalizeSourceRef(a.source_type, a.source_id, bundle.aliases)
        if (!norm) continue
        if (norm.kind === 'execution' && !bundle.executions.has(norm.id)) extraExecs.push(norm.id)
        else if (norm.kind === 'business_cost' && !bundle.otherCosts.has(norm.id)) extraCosts.push(norm.id)
        else if (norm.kind === 'contract_amount_item' && !bundle.amountItems.has(norm.id)) extraAmounts.push(norm.id)
      }
      await Promise.all([
        loadExecutionsByIds(extraExecs),
        loadOtherCostsByIds(extraCosts),
        loadAmountItemsByIds(extraAmounts),
      ])
      await loadContractsByIds([...contractIds, ...extraContracts])
      await loadDealsByIds([...dealIds])
    }
  }

  if (caps.hasArApPayments) {
    const discoveredPayIds = new Set<string>(paymentIds)
    const allInvIds = [...bundle.invoices.keys()]
    const allStmtIds = [...bundle.statements.keys()]
    const expandedSrcIds = collectExpandedSourceIds()
    if (allInvIds.length) {
      const pByInv = await queryIn<{ payment_id: string }>(
        pool,
        `SELECT DISTINCT payment_id FROM ar_ap_payment_allocations
         WHERE invoice_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`,
        allInvIds,
      )
      for (const r of pByInv) discoveredPayIds.add(r.payment_id)
    }
    if (allStmtIds.length) {
      const pByStmt = await queryIn<{ payment_id: string }>(
        pool,
        `SELECT DISTINCT payment_id FROM ar_ap_payment_allocations
         WHERE statement_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`,
        allStmtIds,
      )
      for (const r of pByStmt) discoveredPayIds.add(r.payment_id)
    }
    if (expandedSrcIds.length) {
      const pBySrc = await queryIn<{ payment_id: string }>(
        pool,
        `SELECT DISTINCT payment_id FROM ar_ap_payment_allocations
         WHERE source_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`,
        expandedSrcIds,
      )
      for (const r of pBySrc) discoveredPayIds.add(r.payment_id)
    }
    await loadPaymentsByIds([...discoveredPayIds])

    if (bundle.payments.size > 0) {
      bundle.paymentAllocs = await queryIn<PaymentAllocRow>(
        pool,
        `SELECT id, payment_id, target_kind, entry_kind, invoice_id, statement_id, source_type, source_id,
                target_payment_id, allocated_amount, effective_date, is_active
         FROM ar_ap_payment_allocations
         WHERE payment_id = ANY($1::text[]) AND is_active = true
         ORDER BY effective_date DESC, id ASC
         LIMIT ${HARD_FETCH_LIMIT}`,
        [...bundle.payments.keys()],
      )
      markIfTruncated('payment_alloc', bundle.paymentAllocs.length)
      await resolveLegacySourceAliases(pool, caps, bundle.paymentAllocs, bundle.aliases)
    }
  }

  await hydrateBundleMetadata(pool, caps, bundle)
  return bundle
}

// =========================================================================
// Node & Edge Builders (Shared by Main Graph & SQL Pagination)
// =========================================================================

function makeMaskedNode(
  kind: LineageEntityKind,
  opaqueId: string,
  lane: LineageLane,
  dimension: LineageDimension,
): LineageNodeDto {
  const kindLabel =
    kind === 'deal'
      ? '业务归组'
      : kind === 'contract'
        ? '关联调配合同'
        : kind === 'execution'
          ? '关联履约单据'
          : kind === 'business_cost'
            ? '关联业务费用'
            : kind === 'contract_amount_item'
              ? '关联特殊单'
              : kind === 'invoice'
                ? '关联财务发票'
                : kind === 'statement'
                  ? '关联对账单'
                  : '关联收付款水单'
  return {
    id: opaqueId,
    kind,
    entityId: null,
    lane,
    dimension,
    isAnchor: false,
    masked: true,
    partiallyMasked: false,
    code: '已脱敏关联单',
    title: `${kindLabel}（跨汇报树已遮罩）`,
    subtitle: null,
    statusLabel: '权限遮罩',
    statusTone: 'neutral',
    dateLabel: null,
    ownEntityName: null,
    counterpartyName: null,
    currency: null,
    isForeignCurrency: false,
    hasMissingValue: false,
    waterline: null,
    amounts: [],
    locks: [],
    badges: [{ label: '跨权限已脱敏', tone: 'neutral' }],
    details: [
      { label: '可见范围', value: '超出当前账号及下属汇报树范围，单号、主键、主体与金额已脱敏' },
    ],
  }
}

interface BuildContext {
  bundle: RawLineageBundle
  audit: CompleteOwnershipAudit
  anchorType: LineageAnchorType
  anchorId: string
  anchorNodeId: string
  primaryCurrency: string | null
  opaqueId: (kind: LineageEntityKind, rawId: string, isMasked: boolean) => string
  execsByFulfillmentLine: Map<string, string[]>
  confirmedStmtBySourceKey: Map<string, StatementRow[]>
  stmtLinesByStmtId: Map<string, StatementLineRow[]>
  settledSourceKeys: Set<string>
  settledInvoiceIds: Set<string>
  projectionByTarget: Map<string, PactaProjectionRow[]>
  overrideChildByParentId: Map<string, ContractRow[]>
}

function createBuildContext(
  bundle: RawLineageBundle,
  audit: CompleteOwnershipAudit,
  actor: RicherActor,
  anchorType: LineageAnchorType,
  anchorId: string,
): BuildContext {
  const anchorNodeId = nodeIdOf(anchorType, anchorId)
  const opaqueId = createOpaqueIdMapper(actor, anchorType, anchorId)

  const execsByFulfillmentLine = new Map<string, string[]>()
  for (const e of bundle.executions.values()) {
    if (e.pacta_fulfillment_line_id) {
      const list = execsByFulfillmentLine.get(e.pacta_fulfillment_line_id) ?? []
      list.push(e.id)
      execsByFulfillmentLine.set(e.pacta_fulfillment_line_id, list)
    }
  }

  const confirmedStmtBySourceKey = new Map<string, StatementRow[]>()
  const stmtLinesByStmtId = new Map<string, StatementLineRow[]>()
  for (const l of bundle.statementLines) {
    const arr = stmtLinesByStmtId.get(l.statement_id) ?? []
    arr.push(l)
    stmtLinesByStmtId.set(l.statement_id, arr)
    const stmt = bundle.statements.get(l.statement_id)
    if (stmt && stmt.status === 'confirmed') {
      const norm = normalizeSourceRef(l.source_type, l.source_id, bundle.aliases)
      if (norm && norm.kind !== 'unknown') {
        const key = `${norm.kind}:${norm.id}`
        const sArr = confirmedStmtBySourceKey.get(key) ?? []
        sArr.push(stmt)
        confirmedStmtBySourceKey.set(key, sArr)
      }
    }
  }

  const settledSourceKeys = new Set<string>()
  const settledInvoiceIds = new Set<string>()
  for (const pa of bundle.paymentAllocs) {
    if (!pa.is_active) continue
    if (pa.invoice_id) settledInvoiceIds.add(pa.invoice_id)
    const norm = normalizeSourceRef(pa.source_type, pa.source_id, bundle.aliases)
    if (norm && norm.kind !== 'unknown') {
      settledSourceKeys.add(`${norm.kind}:${norm.id}`)
    }
  }

  const projectionByTarget = new Map<string, PactaProjectionRow[]>()
  for (const p of bundle.pactaProjections) {
    const arr = projectionByTarget.get(p.target_id) ?? []
    arr.push(p)
    projectionByTarget.set(p.target_id, arr)
  }

  const overrideChildByParentId = new Map<string, ContractRow[]>()
  for (const c of bundle.contracts.values()) {
    if (c.parent_contract_id && c.document_nature === 'addendum' && c.addendum_mode === 'override') {
      const list = overrideChildByParentId.get(c.parent_contract_id) ?? []
      list.push(c)
      overrideChildByParentId.set(c.parent_contract_id, list)
    }
  }

  const visibleCurrencies = new Set<string>()
  for (const [id, c] of bundle.contracts) {
    if (audit.contracts.get(id) !== 'masked' && c.currency) visibleCurrencies.add(c.currency)
  }
  for (const [id, e] of bundle.executions) {
    if (audit.executions.get(id) === 'visible') {
      const ec = resolveExecutionCurrency(e, bundle.contractRevisions, bundle.contracts, bundle.deals).currency
      if (ec) visibleCurrencies.add(ec)
    }
  }
  for (const [id, c] of bundle.otherCosts) {
    if ((audit.otherCosts.get(id)?.visibility ?? 'masked') !== 'masked' && c.currency) visibleCurrencies.add(c.currency)
  }
  for (const [id, s] of bundle.statements) {
    if ((audit.statements.get(id)?.visibility ?? 'masked') !== 'masked' && s.currency) visibleCurrencies.add(s.currency)
  }
  for (const [id, inv] of bundle.invoices) {
    if ((audit.invoices.get(id)?.visibility ?? 'masked') !== 'masked' && inv.currency) visibleCurrencies.add(inv.currency)
  }
  for (const [id, pay] of bundle.payments) {
    if ((audit.payments.get(id)?.visibility ?? 'masked') !== 'masked' && pay.currency) visibleCurrencies.add(pay.currency)
  }
  const currencyList = [...visibleCurrencies].sort()

  const anchorExecCurr =
    anchorType === 'execution' && bundle.executions.has(anchorId)
      ? resolveExecutionCurrency(
          bundle.executions.get(anchorId)!,
          bundle.contractRevisions,
          bundle.contracts,
          bundle.deals,
        ).currency
      : null

  const primaryCurrency =
    (anchorType === 'deal' ? bundle.deals.get(anchorId)?.currency : null) ??
    (anchorType === 'contract' ? bundle.contracts.get(anchorId)?.currency : null) ??
    anchorExecCurr ??
    (anchorType === 'business_cost' ? bundle.otherCosts.get(anchorId)?.currency : null) ??
    (anchorType === 'statement' ? bundle.statements.get(anchorId)?.currency : null) ??
    (anchorType === 'invoice' ? bundle.invoices.get(anchorId)?.currency : null) ??
    (anchorType === 'payment' ? bundle.payments.get(anchorId)?.currency : null) ??
    (currencyList.includes('CNY') ? 'CNY' : currencyList[0] ?? null)

  return {
    bundle,
    audit,
    anchorType,
    anchorId,
    anchorNodeId,
    primaryCurrency,
    opaqueId,
    execsByFulfillmentLine,
    confirmedStmtBySourceKey,
    stmtLinesByStmtId,
    settledSourceKeys,
    settledInvoiceIds,
    projectionByTarget,
    overrideChildByParentId,
  }
}

function buildDealNode(ctx: BuildContext, deal: DealRow): LineageNodeDto {
  const v = ctx.audit.deals.get(deal.id) ?? 'masked'
  if (v === 'masked') {
    return makeMaskedNode('deal', ctx.opaqueId('deal', deal.id, true), 'richer', 'contract')
  }
  const locks: LineageLockTag[] = []
  for (const [key, decl] of ctx.bundle.verifiedProfitByKey) {
    if (key.startsWith(`${deal.id}:`)) {
      const m = toMonthStr(decl.month) ?? ''
      locks.push({ code: 'verified_profit_locked', label: `核实利润已封账(${m} ${decl.currency})` })
    }
  }
  const pubId = ctx.opaqueId('deal', deal.id, false)
  return {
    id: pubId,
    kind: 'deal',
    entityId: deal.id,
    lane: 'richer',
    dimension: 'contract',
    isAnchor: ctx.anchorNodeId === pubId,
    masked: false,
    partiallyMasked: false,
    code: deal.code,
    title: deal.name?.trim() || deal.code,
    subtitle: deal.trade_type ? `贸易类型：${deal.trade_type}` : '合同归组',
    statusLabel: deal.status === 'active' ? '进行中' : deal.status === 'closed' ? '已结案' : '草稿',
    statusTone: deal.status === 'active' ? 'info' : deal.status === 'closed' ? 'ok' : 'neutral',
    dateLabel: toDateOnly(deal.execution_start_date),
    ownEntityName: null,
    counterpartyName: null,
    currency: deal.currency,
    isForeignCurrency: Boolean(deal.currency && ctx.primaryCurrency && deal.currency !== ctx.primaryCurrency),
    hasMissingValue: false,
    waterline: null,
    amounts: [],
    locks,
    badges: deal.trade_type ? [{ label: deal.trade_type, tone: 'neutral' }] : [],
    details: [
      { label: '归组编号', value: deal.code },
      { label: '主币种', value: deal.currency ?? '—' },
      { label: '承诺数量', value: deal.committed_quantity ?? '—' },
    ],
  }
}

function buildContractNode(ctx: BuildContext, c: ContractRow): LineageNodeDto {
  const v = ctx.audit.contracts.get(c.id) ?? 'masked'
  if (v === 'masked') {
    return makeMaskedNode('contract', ctx.opaqueId('contract', c.id, true), 'folio', 'contract')
  }
  const isPartiallyMasked = v === 'partially_masked'
  const statusMeta = CONTRACT_STATUS_META[c.status] ?? { label: c.status, tone: 'neutral' as const }
  const dirLabel = c.direction === 'purchase' ? '采购' : c.direction === 'sale' ? '销售' : '其他'
  const isFramework = c.document_nature === 'framework' || c.contract_structure === 'framework'
  const isOverride = c.document_nature === 'addendum' && c.addendum_mode === 'override'
  const natureLabel = isFramework
    ? '框架合同'
    : c.document_nature === 'addendum'
      ? isOverride
        ? '修订补充协议'
        : '增量补充协议'
      : '正式合同'

  const consumption = ctx.audit.contractConsumption.get(c.id)
  const totalQtyDec = parseDecSafe(c.quantity)
  const totalQtyStr = totalQtyDec ? toQtyStr(totalQtyDec) : null
  const filledDec = consumption
    ? isPartiallyMasked
      ? consumption.visibleConsumed
      : consumption.allConsumed
    : ZERO_DEC
  const filledStr = toQtyStr(filledDec)
  const remainingDec = !isPartiallyMasked && totalQtyDec ? totalQtyDec.subtract(filledDec) : null
  const remainingStr = remainingDec ? toQtyStr(remainingDec) : null
  const overDispatched = Boolean(!isPartiallyMasked && remainingDec && remainingDec.units < 0n)

  const amounts: LineageMoneyItem[] = []
  if (c.unit_price !== null) {
    amounts.push({
      label: '合同单价',
      amount: safeMoneyStr(c.unit_price),
      currency: c.currency,
      emphasis: 'secondary',
    })
  }
  if (c.total_amount !== null) {
    amounts.push({
      label: '合同总额',
      amount: safeMoneyStr(c.total_amount),
      currency: c.currency,
      emphasis: 'primary',
    })
  } else if (c.unit_price !== null && totalQtyDec !== null) {
    amounts.push({
      label: '合同总额',
      amount: toMoneyStr(totalQtyDec.multiply(parseMoney(c.unit_price))),
      currency: c.currency,
      emphasis: 'primary',
    })
  } else if (c.unit_price === null && !isFramework) {
    amounts.push({
      label: '合同报价',
      amount: null,
      currency: c.currency,
      missingReason: '待补商业条款/单价',
    })
  }

  const badges: Array<{ label: string; tone: LineageTone }> = [
    { label: `${dirLabel} · ${natureLabel}`, tone: c.direction === 'sale' ? 'ok' : 'info' },
  ]
  if (isPartiallyMasked) badges.push({ label: '跨组共享合同（仅示本组履约）', tone: 'warning' })
  if (overDispatched) badges.push({ label: '超发预警', tone: 'danger' })
  if (c.currency && ctx.primaryCurrency && c.currency !== ctx.primaryCurrency) {
    badges.push({ label: `异币 ${c.currency}`, tone: 'warning' })
  }

  const overrideChildren = ctx.overrideChildByParentId.get(c.id) ?? []
  const deductionBasisLabel =
    c.quota_deduction_basis === 'outbound'
      ? '按提货/出库扣量'
      : c.quota_deduction_basis === 'received'
        ? '按实收扣量'
        : c.direction === 'purchase'
          ? '按方向默认（提货扣量）'
          : '按方向默认（实收扣量）'

  const details: Array<{ label: string; value: string }> = [
    { label: 'Folio 编号', value: c.folio_code ?? '—' },
    { label: '合同编号', value: c.contract_number },
    { label: '性质', value: `${dirLabel} · ${natureLabel}` },
    { label: '扣量口径', value: deductionBasisLabel },
    {
      label: '税基/税率',
      value: c.tax_basis ? `${c.tax_basis === 'tax_inclusive' ? '含税' : '不含税'}${c.tax_rate ? ` ${c.tax_rate}%` : ''}` : '—',
    },
    { label: '币种', value: c.currency ?? '—' },
  ]
  if (overrideChildren.length > 0) {
    details.push({ label: '条款修订', value: `已关联 ${overrideChildren.length} 份修订补充协议（汇总不重复累加）` })
  }
  if (isPartiallyMasked) {
    details.push({ label: '权限说明', value: '该合同含跨汇报树履约单据，水位仅展示本权限范围履约量，隐藏总剩余防反推' })
  }

  const pubId = ctx.opaqueId('contract', c.id, false)
  return {
    id: pubId,
    kind: 'contract',
    entityId: c.id,
    lane: 'folio',
    dimension: 'contract',
    isAnchor: ctx.anchorNodeId === pubId,
    masked: false,
    partiallyMasked: isPartiallyMasked,
    code: c.folio_code || c.contract_number,
    title: c.title?.trim() || c.contract_number,
    subtitle: c.folio_code && c.folio_code !== c.contract_number ? `合同号：${c.contract_number}` : `${dirLabel}${natureLabel}`,
    statusLabel: statusMeta.label,
    statusTone: statusMeta.tone,
    dateLabel: toDateOnly(c.effective_date ?? c.signed_date),
    ownEntityName: c.own_entity_id ? ctx.bundle.ownEntityNames.get(c.own_entity_id) ?? null : null,
    counterpartyName: c.party_id ? ctx.bundle.partyNames.get(c.party_id) ?? null : null,
    currency: c.currency,
    isForeignCurrency: Boolean(c.currency && ctx.primaryCurrency && c.currency !== ctx.primaryCurrency),
    hasMissingValue: amounts.some((a) => a.amount === null),
    waterline: totalQtyStr
      ? isPartiallyMasked
        ? {
            label: '本权限范围履约量',
            unit: c.quantity_unit ?? '吨',
            total: totalQtyStr,
            filled: filledStr,
            remaining: null,
            percent: null,
            overDispatched: false,
          }
        : {
            label: '履约额度',
            unit: c.quantity_unit ?? '吨',
            total: totalQtyStr,
            filled: filledStr,
            remaining: remainingStr,
            percent: computePercent(filledStr, totalQtyStr),
            overDispatched,
          }
      : null,
    amounts,
    locks: [],
    badges,
    details,
  }
}

function buildExecutionNode(ctx: BuildContext, e: ExecutionRow): LineageNodeDto {
  const v = ctx.audit.executions.get(e.id) ?? 'masked'
  if (v === 'masked') {
    return makeMaskedNode('execution', ctx.opaqueId('execution', e.id, true), 'pacta', 'fulfillment')
  }
  const snap = ctx.bundle.profitSnapshots.get(e.id) ?? null
  const saleContract = e.sale_contract_id ? ctx.bundle.contracts.get(e.sale_contract_id) ?? null : null
  const buyContract = e.purchase_contract_id ? ctx.bundle.contracts.get(e.purchase_contract_id) ?? null : null
  const {
    currency: execCurrency,
    saleCurrency,
    buyCurrency,
    isCrossCurrency,
    missingFx,
  } = resolveExecutionCurrency(e, ctx.bundle.contractRevisions, ctx.bundle.contracts, ctx.bundle.deals)

  const locks: LineageLockTag[] = []
  // Lock 1a: Confirmed new AR/AP statement
  if ((ctx.confirmedStmtBySourceKey.get(`execution:${e.id}`) ?? []).length > 0) {
    locks.push({ code: 'statement_confirmed', label: '对账单已确认锁账' })
  }
  // Lock 1b: Confirmed legacy settlement_periods (line or date-range match)
  const legacyLines = ctx.bundle.legacySettlementLinesByExec.get(e.id) ?? []
  const execDateStr = toDateOnly(e.execution_date)
  let hasLegacyPeriodRangeLock = false
  if (execDateStr) {
    for (const cid of [e.sale_contract_id, e.purchase_contract_id]) {
      if (!cid) continue
      const periods = ctx.bundle.legacySettlementPeriodsByContract.get(cid) ?? []
      if (
        periods.some((p) => {
          const s = toDateOnly(p.period_start)
          const end = toDateOnly(p.period_end)
          return Boolean(s && end && execDateStr >= s && execDateStr <= end)
        })
      ) {
        hasLegacyPeriodRangeLock = true
        break
      }
    }
  }
  if (legacyLines.length > 0 || hasLegacyPeriodRangeLock) {
    locks.push({ code: 'legacy_settlement_confirmed', label: '旧结算期间已确认锁账' })
  }
  // Lock 2a: Payment allocation settled
  if (ctx.settledSourceKeys.has(`execution:${e.id}`)) {
    locks.push({ code: 'payment_settled', label: '票款已核销锁账' })
  }
  // Lock 2b: Manual payment reminder settled
  if (ctx.bundle.settledReminderKeys.has(`exec-pay:${e.id}`) || ctx.bundle.settledReminderKeys.has(`exec-rec:${e.id}`)) {
    locks.push({ code: 'reminder_settled', label: '收付款提醒已人工结清锁账' })
  }
  // Lock 3: Verified profit declaration (strictly matched by dealId + month + currency!)
  const execMonth = toMonthStr(e.execution_date)
  if (e.deal_id && execMonth && execCurrency && ctx.bundle.verifiedProfitByKey.has(`${e.deal_id}:${execMonth}:${execCurrency}`)) {
    locks.push({ code: 'verified_profit_locked', label: `月度核实利润封账(${execMonth} ${execCurrency})` })
  }

  const badges: Array<{ label: string; tone: LineageTone }> = []
  if (e.purchase_fulfillment_role === 'inventory_cost_trace') {
    badges.push({ label: '备库溯源(不扣采额)', tone: 'info' })
  } else if (e.cost_source_mode === 'warehouse_pool_mwac') {
    badges.push({ label: '备库池 MWAC', tone: 'info' })
  }
  if (missingFx) {
    badges.push({ label: '异币待锁汇', tone: 'warning' })
  }
  if (e.pacta_fulfillment_line_id) {
    const projs = ctx.projectionByTarget.get(e.pacta_fulfillment_line_id) ?? []
    for (const p of projs) {
      if (p.is_locked && !locks.some((lk) => lk.code === 'pacta_projection_locked')) {
        locks.push({ code: 'pacta_projection_locked', label: '财务锁账已同步 Pacta' })
      }
    }
  }

  const amounts: LineageMoneyItem[] = []
  let hasMissingValue = false
  if (snap && !missingFx && execCurrency) {
    amounts.push({ label: '确认收入', amount: safeMoneyStr(snap.revenue_amount), currency: execCurrency, emphasis: 'primary' })
    amounts.push({ label: '采购成本', amount: safeMoneyStr(snap.purchase_cost_amount), currency: execCurrency, emphasis: 'secondary' })
    if (parseMoney(snap.freight_cost_amount).units > 0n) {
      amounts.push({ label: '分摊运费/费用', amount: safeMoneyStr(snap.freight_cost_amount), currency: execCurrency, emphasis: 'secondary' })
    }
    const marginVal = safeMoneyStr(snap.contribution_margin_amount)
    amounts.push({
      label: `经营毛利 (${snap.contribution_margin_rate}%)`,
      amount: marginVal,
      currency: execCurrency,
      emphasis: marginVal && parseMoney(marginVal).units < 0n ? 'negative' : 'positive',
    })
  } else {
    hasMissingValue = true
    amounts.push({
      label: '经营毛利',
      amount: null,
      currency: execCurrency,
      missingReason: missingFx ? '采销异币未填锁汇汇率' : '待补定价/利润快照',
    })
  }

  const qtyStatusLabel =
    e.settlement_qty_status === 'actual_received'
      ? '已实收'
      : e.settlement_qty_status === 'estimated_in_transit'
        ? '在途预估'
        : '已登记'
  const qtyStatusTone: LineageTone = e.settlement_qty_status === 'actual_received' ? 'ok' : 'info'

  const orderedDec = parseDecSafe(e.ordered_quantity)
  const receivedDec = parseDecSafe(e.received_quantity)
  const pickupDec = parseDecSafe(e.pickup_quantity)
  const execWaterline: LineageWaterline | null = orderedDec
    ? {
        label: '实收进度',
        unit: e.quantity_unit ?? '箱',
        total: toQtyStr(orderedDec),
        filled: receivedDec ? toQtyStr(receivedDec) : '0',
        inTransit: pickupDec && !receivedDec ? toQtyStr(pickupDec) : null,
        remaining: toQtyStr(receivedDec ? orderedDec.subtract(receivedDec) : orderedDec),
        percent: computePercent(receivedDec ? toQtyStr(receivedDec) : '0', toQtyStr(orderedDec)),
      }
    : null

  const pubId = ctx.opaqueId('execution', e.id, false)
  return {
    id: pubId,
    kind: 'execution',
    entityId: e.id,
    lane: 'pacta',
    dimension: 'fulfillment',
    isAnchor: ctx.anchorNodeId === pubId,
    masked: false,
    partiallyMasked: false,
    code: e.pacta_batch_code || e.reference || `EX-${e.id.slice(0, 8)}`,
    title: e.pacta_vehicle_group_code
      ? `${e.pacta_batch_code ?? e.reference} · ${e.pacta_vehicle_group_code}`
      : e.reference || e.pacta_batch_code || '履约执行单',
    subtitle: `数量 ${e.quantity}${e.quantity_unit ? ` ${e.quantity_unit}` : ''}${e.received_quantity ? ` (实收 ${e.received_quantity})` : ''}`,
    statusLabel: qtyStatusLabel,
    statusTone: qtyStatusTone,
    dateLabel: execDateStr,
    ownEntityName: saleContract?.own_entity_id
      ? ctx.bundle.ownEntityNames.get(saleContract.own_entity_id) ?? null
      : buyContract?.own_entity_id
        ? ctx.bundle.ownEntityNames.get(buyContract.own_entity_id) ?? null
        : null,
    counterpartyName: saleContract?.party_id
      ? ctx.bundle.partyNames.get(saleContract.party_id) ?? null
      : buyContract?.party_id
        ? ctx.bundle.partyNames.get(buyContract.party_id) ?? null
        : null,
    currency: execCurrency,
    isForeignCurrency: Boolean(execCurrency && ctx.primaryCurrency && execCurrency !== ctx.primaryCurrency) || isCrossCurrency,
    hasMissingValue,
    waterline: execWaterline,
    amounts,
    locks,
    badges,
    details: [
      { label: '执行日期', value: execDateStr ?? '—' },
      { label: '批次 / 车次', value: [e.pacta_batch_code, e.pacta_vehicle_group_code].filter(Boolean).join(' / ') || '—' },
      { label: '结算数量', value: `${e.quantity}${e.quantity_unit ? ` ${e.quantity_unit}` : ''}` },
      { label: '采购冻结单价', value: e.frozen_purchase_unit_price ? `${safeMoneyStr(e.frozen_purchase_unit_price)} ${buyCurrency ?? ''}`.trim() : '—' },
      { label: '销售冻结单价', value: e.frozen_sale_unit_price ? `${safeMoneyStr(e.frozen_sale_unit_price)} ${saleCurrency ?? ''}`.trim() : '—' },
      { label: '锁汇汇率', value: e.explicit_fx_rate ?? (isCrossCurrency ? '—（未锁汇）' : '同币无需锁汇') },
    ],
  }
}

function summarizeCostCrossMonthLedger(ledgers: readonly OtherCostLedgerRow[]): Map<string, DecimalValue> {
  const netByMonth = new Map<string, DecimalValue>()
  for (const row of ledgers) {
    if (row.entry_kind === 'initial' || row.entry_kind === 'migration') continue
    if (!row.effective_month) continue
    const prev = netByMonth.get(row.effective_month) ?? ZERO_DEC
    netByMonth.set(row.effective_month, prev.add(parseMoney(row.delta_amount)))
  }
  // Drop months whose reversals net out to zero
  for (const [m, val] of [...netByMonth.entries()]) {
    if (val.units === 0n) netByMonth.delete(m)
  }
  return netByMonth
}

function buildBusinessCostNode(ctx: BuildContext, cost: OtherCostRow): LineageNodeDto {
  const shareSummary = ctx.audit.otherCosts.get(cost.id)
  const v = shareSummary?.visibility ?? 'masked'
  if (v === 'masked') {
    return makeMaskedNode('business_cost', ctx.opaqueId('business_cost', cost.id, true), 'pacta', 'cost')
  }
  const entries = ctx.bundle.otherCostEntriesByItem.get(cost.id) ?? []
  const ledgers = ctx.bundle.otherCostLedgerByItem.get(cost.id) ?? []

  // Strictly reuse live `summarizeBusinessCostEntries` so reopen/void offset reversals clear netActualFen!
  const entrySummary = summarizeBusinessCostEntries(entries)
  const effectiveNet = formatFenToMoney(entrySummary.effectiveFen)
  const isReconciled = entrySummary.netActualFen > 0n
  const isPartiallyMasked = v === 'partially_masked'

  const locks: LineageLockTag[] = []
  if (isReconciled) locks.push({ code: 'cost_reconciled', label: '费用已实绩对账锁账' })
  if ((ctx.confirmedStmtBySourceKey.get(`business_cost:${cost.id}`) ?? []).length > 0) {
    locks.push({ code: 'statement_confirmed', label: '对账单已确认锁账' })
  }
  if (ctx.settledSourceKeys.has(`business_cost:${cost.id}`)) {
    locks.push({ code: 'payment_settled', label: '票款已核销锁账' })
  }
  if (
    ctx.bundle.settledReminderKeys.has(`cost:${cost.id}`) ||
    (cost.legacy_freight_order_id && ctx.bundle.settledReminderKeys.has(`freight:${cost.legacy_freight_order_id}`))
  ) {
    locks.push({ code: 'reminder_settled', label: '收付款提醒已人工结清锁账' })
  }

  const visibleShareStr = shareSummary ? toMoneyStr(shareSummary.visibleShare) : '0.00'
  const amounts: LineageMoneyItem[] = isPartiallyMasked
    ? [
        {
          label: '本权限范围分摊额',
          amount: visibleShareStr,
          currency: cost.currency,
          emphasis: 'primary',
        },
        {
          label: '整单有效净额',
          amount: null,
          currency: cost.currency,
          missingReason: '跨归组拼车费用，总额已局部遮罩防反推',
        },
      ]
    : [
        {
          label: '有效净额',
          amount: entries.length > 0 ? effectiveNet : null,
          currency: cost.currency,
          missingReason: entries.length === 0 ? '尚无费用分录' : null,
          emphasis: 'primary',
        },
        ...(cost.external_shared_amount && parseMoney(cost.external_shared_amount).units > 0n
          ? [
              {
                label: '表外拼车切出',
                amount: safeMoneyStr(cost.external_shared_amount),
                currency: cost.currency,
                emphasis: 'secondary' as const,
              },
            ]
          : []),
      ]

  const typeLabel = COST_TYPE_LABELS[cost.cost_type] ?? cost.cost_type
  const borneLabel = BORNE_BY_LABELS[cost.borne_by ?? 'company'] ?? '我方承担'
  const scopeLabel = cost.allocation_scope === 'order_allocated' ? '按订单分摊' : '仅挂合同'
  const badges: Array<{ label: string; tone: LineageTone }> = [
    { label: typeLabel, tone: 'info' },
    { label: borneLabel, tone: (cost.borne_by ?? 'company') === 'company' ? 'warning' : 'neutral' },
    { label: scopeLabel, tone: 'neutral' },
  ]
  if (isPartiallyMasked) badges.push({ label: '跨组拼车局部遮罩', tone: 'warning' })
  if (cost.currency && ctx.primaryCurrency && cost.currency !== ctx.primaryCurrency) {
    badges.push({ label: `异币 ${cost.currency}`, tone: 'warning' })
  }

  const details: Array<{ label: string; value: string }> = [
    { label: '费用编号', value: cost.code ?? cost.id.slice(0, 8) },
    { label: '类型 / 承担方', value: `${typeLabel} · ${borneLabel}` },
    { label: '挂靠方式', value: scopeLabel },
  ]
  if (!isPartiallyMasked) {
    details.push({
      label: '追加分录 (预估+实绩-冲抵)',
      value: `${formatFenToMoney(entrySummary.totalEstimateFen)} + ${formatFenToMoney(entrySummary.totalActualFen)} - ${formatFenToMoney(entrySummary.totalOffsetFen)} = ${effectiveNet} ${cost.currency}`,
    })
    const netAdjustByMonth = summarizeCostCrossMonthLedger(ledgers)
    if (netAdjustByMonth.size > 0) {
      const parts = [...netAdjustByMonth.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([m, val]) => `${m}: ${toMoneyStr(val)} ${cost.currency}`)
      details.push({ label: '跨月核平净调差', value: parts.join('；') })
    }
  } else {
    details.push({ label: '权限说明', value: '该费用跨多归组拼车分摊，已隐去他组明细与整单总额' })
  }

  const pubId = ctx.opaqueId('business_cost', cost.id, false)
  return {
    id: pubId,
    kind: 'business_cost',
    entityId: cost.id,
    lane: 'pacta',
    dimension: 'cost',
    isAnchor: ctx.anchorNodeId === pubId,
    masked: false,
    partiallyMasked: isPartiallyMasked,
    code: cost.code || cost.reference_no || `BC-${cost.id.slice(0, 6)}`,
    title: cost.label || typeLabel,
    subtitle: `${borneLabel} · ${scopeLabel}`,
    statusLabel: isReconciled ? '已实绩核平' : '预估态',
    statusTone: isReconciled ? 'ok' : 'warning',
    dateLabel: entries[0] ? toDateOnly(entries[0].occurred_on) : null,
    ownEntityName: cost.own_entity_id ? ctx.bundle.ownEntityNames.get(cost.own_entity_id) ?? null : null,
    counterpartyName: cost.payee_party_id ? ctx.bundle.partyNames.get(cost.payee_party_id) ?? null : null,
    currency: cost.currency,
    isForeignCurrency: Boolean(cost.currency && ctx.primaryCurrency && cost.currency !== ctx.primaryCurrency),
    hasMissingValue: entries.length === 0,
    waterline: null,
    amounts,
    locks,
    badges,
    details,
  }
}

function buildAmountItemNode(ctx: BuildContext, item: ContractAmountItemRow): LineageNodeDto {
  const v = ctx.audit.amountItems.get(item.id) ?? 'masked'
  if (v === 'masked') {
    return makeMaskedNode('contract_amount_item', ctx.opaqueId('contract_amount_item', item.id, true), 'richer', 'settlement')
  }
  const statusMeta = AMOUNT_STATUS_META[item.status] ?? { label: item.status, tone: 'neutral' as const }
  const locks: LineageLockTag[] = []
  if (item.status === 'confirmed' || item.status === 'received' || item.status === 'paid') {
    locks.push({ code: 'amount_item_confirmed', label: '特殊单已财务确认锁账' })
  }
  if ((ctx.confirmedStmtBySourceKey.get(`contract_amount_item:${item.id}`) ?? []).length > 0) {
    locks.push({ code: 'statement_confirmed', label: '对账单已确认锁账' })
  }
  if (ctx.settledSourceKeys.has(`contract_amount_item:${item.id}`)) {
    locks.push({ code: 'payment_settled', label: '票款已核销锁账' })
  }
  const pubId = ctx.opaqueId('contract_amount_item', item.id, false)
  return {
    id: pubId,
    kind: 'contract_amount_item',
    entityId: item.id,
    lane: 'richer',
    dimension: 'settlement',
    isAnchor: ctx.anchorNodeId === pubId,
    masked: false,
    partiallyMasked: false,
    code: `SP-${item.id.slice(0, 6)}`,
    title: AMOUNT_TYPE_LABELS[item.amount_type] ?? item.amount_type,
    subtitle: item.reason || null,
    statusLabel: statusMeta.label,
    statusTone: statusMeta.tone,
    dateLabel: toDateOnly(item.occurred_on),
    ownEntityName: null,
    counterpartyName: null,
    currency: item.currency,
    isForeignCurrency: Boolean(item.currency && ctx.primaryCurrency && item.currency !== ctx.primaryCurrency),
    hasMissingValue: false,
    waterline: null,
    amounts: [
      {
        label: '特殊单金额',
        amount: safeMoneyStr(item.amount),
        currency: item.currency,
        emphasis: 'primary',
      },
    ],
    locks,
    badges: [{ label: item.financial_effect, tone: 'info' }],
    details: [
      { label: '类型', value: AMOUNT_TYPE_LABELS[item.amount_type] ?? item.amount_type },
      { label: '财务影响', value: item.financial_effect },
      { label: '发生日期', value: toDateOnly(item.occurred_on) ?? '—' },
      { label: '原因', value: item.reason || '—' },
    ],
  }
}

function buildStatementNode(ctx: BuildContext, stmt: StatementRow): LineageNodeDto {
  const shareSummary = ctx.audit.statements.get(stmt.id)
  const v = shareSummary?.visibility ?? 'masked'
  if (v === 'masked') {
    return makeMaskedNode('statement', ctx.opaqueId('statement', stmt.id, true), 'richer', 'settlement')
  }
  const isPartiallyMasked = v === 'partially_masked'
  const lines = ctx.stmtLinesByStmtId.get(stmt.id) ?? []
  const statusMeta = STATEMENT_STATUS_META[stmt.status] ?? { label: stmt.status, tone: 'neutral' as const }
  const dirLabel = stmt.direction === 'receivable' ? '应收对账单' : '应付对账单'

  const totalAmt =
    stmt.confirmed_gross_amount ??
    toMoneyStr(lines.reduce((acc, l) => acc.add(parseMoney(l.confirmed_line_amount)), ZERO_DEC))
  const remainingAmt = subMoneyStr(totalAmt, stmt.settled_amount)
  const visibleShareStr = shareSummary ? toMoneyStr(shareSummary.visibleShare) : '0.00'

  const amounts: LineageMoneyItem[] = isPartiallyMasked
    ? [
        {
          label: shareSummary?.hasExcludedPartialLine ? '本权限独立对账额' : '本权限范围对账额',
          amount:
            shareSummary?.hasExcludedPartialLine && shareSummary.visibleShare.units === 0n
              ? null
              : visibleShareStr,
          currency: stmt.currency,
          missingReason:
            shareSummary?.hasExcludedPartialLine && shareSummary.visibleShare.units === 0n
              ? '仅含跨组拼车费用行，无法按对账行独立归属金额'
              : null,
          emphasis: 'primary',
        },
        {
          label: '对账单总额',
          amount: null,
          currency: stmt.currency,
          missingReason: '跨归组合包对账单，整单总额已局部遮罩',
        },
      ]
    : [
        { label: '对账总额', amount: safeMoneyStr(totalAmt), currency: stmt.currency, emphasis: 'primary' },
        { label: '已开票', amount: safeMoneyStr(stmt.invoiced_amount), currency: stmt.currency, emphasis: 'secondary' },
        { label: '已核销', amount: safeMoneyStr(stmt.settled_amount), currency: stmt.currency, emphasis: 'positive' },
        {
          label: '剩余敞口',
          amount: remainingAmt,
          currency: stmt.currency,
          emphasis: parseMoney(remainingAmt).units > 0n ? 'negative' : 'secondary',
        },
      ]

  const locks: LineageLockTag[] =
    stmt.status === 'confirmed' ? [{ code: 'statement_confirmed', label: `已确认锁账 v${stmt.current_revision}` }] : []

  const pubId = ctx.opaqueId('statement', stmt.id, false)
  return {
    id: pubId,
    kind: 'statement',
    entityId: stmt.id,
    lane: 'richer',
    dimension: 'settlement',
    isAnchor: ctx.anchorNodeId === pubId,
    masked: false,
    partiallyMasked: isPartiallyMasked,
    code: stmt.code,
    title: `${dirLabel} · ${stmt.code}`,
    subtitle: `${toDateOnly(stmt.period_start) ?? '—'} ~ ${toDateOnly(stmt.period_end) ?? '—'}`,
    statusLabel: statusMeta.label,
    statusTone: statusMeta.tone,
    dateLabel: toDateOnly(stmt.period_end),
    ownEntityName: ctx.bundle.ownEntityNames.get(stmt.own_entity_id) ?? null,
    counterpartyName: ctx.bundle.partyNames.get(stmt.party_id) ?? null,
    currency: stmt.currency,
    isForeignCurrency: Boolean(stmt.currency && ctx.primaryCurrency && stmt.currency !== ctx.primaryCurrency),
    hasMissingValue: false,
    waterline: !isPartiallyMasked
      ? {
          label: '收付核销进度',
          unit: stmt.currency,
          total: safeMoneyStr(totalAmt),
          filled: safeMoneyStr(stmt.settled_amount),
          remaining: remainingAmt,
          percent: computePercent(stmt.settled_amount, totalAmt),
        }
      : null,
    amounts,
    locks,
    badges: [
      { label: dirLabel, tone: stmt.direction === 'receivable' ? 'ok' : 'info' },
      ...(isPartiallyMasked ? [{ label: '跨组合包局部遮罩', tone: 'warning' as const }] : []),
    ],
    details: [
      { label: '对账单号', value: stmt.code },
      { label: '账期', value: `${toDateOnly(stmt.period_start) ?? '—'} ~ ${toDateOnly(stmt.period_end) ?? '—'}` },
      { label: '到期日', value: toDateOnly(stmt.due_date) ?? '—' },
      { label: '修订版本', value: `v${stmt.current_revision}` },
    ],
  }
}

function buildInvoiceNode(ctx: BuildContext, inv: InvoiceRow): LineageNodeDto {
  const shareSummary = ctx.audit.invoices.get(inv.id)
  const v = shareSummary?.visibility ?? 'masked'
  if (v === 'masked') {
    return makeMaskedNode('invoice', ctx.opaqueId('invoice', inv.id, true), 'richer', 'invoice')
  }
  const isPartiallyMasked = v === 'partially_masked'
  const isRed = inv.invoice_nature === 'red_credit'
  const statusMeta = INVOICE_STATUS_META[inv.status] ?? { label: inv.status, tone: 'neutral' as const }
  const submissionCode = inv.pacta_submission_id ? ctx.bundle.submissionCodeById.get(inv.pacta_submission_id) ?? null : null
  const totalAmt = safeMoneyStr(inv.total_amount)
  const unallocatedAmt = totalAmt ? subMoneyStr(totalAmt, inv.allocated_amount) : null
  const visibleShareStr = shareSummary ? toMoneyStr(shareSummary.visibleShare) : '0.00'

  const amounts: LineageMoneyItem[] = isPartiallyMasked
    ? [
        {
          label: '本权限范围拆挂额',
          amount: shareSummary && (!shareSummary.hasExcludedPartialLine || shareSummary.visibleShare.units !== 0n)
            ? visibleShareStr
            : null,
          currency: inv.currency,
          missingReason:
            shareSummary?.hasExcludedPartialLine && shareSummary.visibleShare.units === 0n
              ? '拆挂目标含跨组对账单/费用，无法独立归属金额'
              : null,
          emphasis: 'primary',
        },
        {
          label: '价税合计',
          amount: null,
          currency: inv.currency,
          missingReason: '跨归组拆票，整票总额已局部遮罩',
        },
      ]
    : [
        {
          label: isRed ? '红冲价税合计' : '价税合计',
          amount: totalAmt,
          currency: inv.currency,
          missingReason: totalAmt === null ? '待核验金额' : null,
          emphasis: isRed ? 'negative' : 'primary',
        },
        ...(inv.tax_amount !== null
          ? [
              {
                label: `税额${inv.tax_rate ? ` (${inv.tax_rate}%)` : ''}`,
                amount: safeMoneyStr(inv.tax_amount),
                currency: inv.currency,
                emphasis: 'secondary' as const,
              },
            ]
          : []),
        { label: '已核销', amount: safeMoneyStr(inv.settled_amount), currency: inv.currency, emphasis: 'positive' },
      ]

  const locks: LineageLockTag[] = ctx.settledInvoiceIds.has(inv.id)
    ? [{ code: 'payment_settled', label: '发票已核销收付款' }]
    : []

  const badges: Array<{ label: string; tone: LineageTone }> = [
    {
      label: isRed ? '红字发票(红冲)' : inv.direction === 'receivable' ? '销项蓝票' : '进项蓝票',
      tone: isRed ? 'danger' : 'info',
    },
  ]
  if (submissionCode) badges.push({ label: `Pacta 交票 ${submissionCode}`, tone: 'neutral' })
  if (isPartiallyMasked) badges.push({ label: '跨组拆票局部遮罩', tone: 'warning' })

  const pubId = ctx.opaqueId('invoice', inv.id, false)
  return {
    id: pubId,
    kind: 'invoice',
    entityId: inv.id,
    lane: 'richer',
    dimension: 'invoice',
    isAnchor: ctx.anchorNodeId === pubId,
    masked: false,
    partiallyMasked: isPartiallyMasked,
    code: inv.code,
    title: `发票 ${inv.invoice_number}`,
    subtitle: submissionCode ? `来源交票 ${submissionCode}` : inv.invoice_code ? `代码 ${inv.invoice_code}` : null,
    statusLabel: isRed ? '红字冲销' : statusMeta.label,
    statusTone: isRed ? 'danger' : statusMeta.tone,
    dateLabel: toDateOnly(inv.issue_date),
    ownEntityName: ctx.bundle.ownEntityNames.get(inv.own_entity_id) ?? null,
    counterpartyName: ctx.bundle.partyNames.get(inv.party_id) ?? null,
    currency: inv.currency,
    isForeignCurrency: Boolean(inv.currency && ctx.primaryCurrency && inv.currency !== ctx.primaryCurrency),
    hasMissingValue: !isPartiallyMasked && totalAmt === null,
    waterline:
      !isPartiallyMasked && totalAmt && !isRed
        ? {
            label: '发票拆挂进度',
            unit: inv.currency,
            total: totalAmt,
            filled: safeMoneyStr(inv.allocated_amount),
            remaining: unallocatedAmt,
            percent: computePercent(inv.allocated_amount, totalAmt),
          }
        : null,
    amounts,
    locks,
    badges,
    details: [
      { label: '台账编号', value: inv.code },
      { label: '发票号码', value: inv.invoice_number },
      { label: '开票日期', value: toDateOnly(inv.issue_date) ?? '—' },
      {
        label: '来源渠道',
        value: inv.source_channel === 'pacta_submission' ? `Pacta 交票 (${submissionCode ?? '—'})` : inv.source_channel,
      },
      ...(!isPartiallyMasked && inv.tax_exclusive_amount !== null
        ? [{ label: '不含税金额', value: `${safeMoneyStr(inv.tax_exclusive_amount)} ${inv.currency}` }]
        : []),
    ],
  }
}

function buildPaymentNode(ctx: BuildContext, pay: PaymentRow): LineageNodeDto {
  const shareSummary = ctx.audit.payments.get(pay.id)
  const v = shareSummary?.visibility ?? 'masked'
  if (v === 'masked') {
    return makeMaskedNode('payment', ctx.opaqueId('payment', pay.id, true), 'richer', 'settlement')
  }
  const isPartiallyMasked = v === 'partially_masked'
  const statusMeta = PAYMENT_STATUS_META[pay.status] ?? { label: pay.status, tone: 'neutral' as const }
  const kindLabel =
    pay.payment_kind === 'advance'
      ? pay.direction === 'receivable'
        ? '预收款'
        : '预付款'
      : pay.payment_kind === 'refund'
        ? '退款水单'
        : pay.direction === 'receivable'
          ? '实收水单'
          : '实付水单'

  const totalAmt = safeMoneyStr(pay.total_amount)
  const remainingAmt = subMoneyStr(pay.total_amount, addMoneyStr(pay.allocated_amount, pay.refunded_amount))
  const visibleShareStr = shareSummary ? toMoneyStr(shareSummary.visibleShare) : '0.00'

  const amounts: LineageMoneyItem[] = isPartiallyMasked
    ? [
        {
          label: '本权限范围核销额',
          amount: shareSummary && (!shareSummary.hasExcludedPartialLine || shareSummary.visibleShare.units !== 0n)
            ? visibleShareStr
            : null,
          currency: pay.currency,
          missingReason:
            shareSummary?.hasExcludedPartialLine && shareSummary.visibleShare.units === 0n
              ? '核销目标含跨组发票/对账单，无法独立归属金额'
              : null,
          emphasis: 'primary',
        },
        {
          label: '水单总额',
          amount: null,
          currency: pay.currency,
          missingReason: '跨归组核销水单，整单总额已局部遮罩',
        },
      ]
    : [
        { label: '水单总额', amount: totalAmt, currency: pay.currency, emphasis: 'primary' },
        { label: '已核销', amount: safeMoneyStr(pay.allocated_amount), currency: pay.currency, emphasis: 'positive' },
        { label: '未核销余额', amount: remainingAmt, currency: pay.currency, emphasis: 'secondary' },
      ]

  const pubId = ctx.opaqueId('payment', pay.id, false)
  return {
    id: pubId,
    kind: 'payment',
    entityId: pay.id,
    lane: 'richer',
    dimension: 'settlement',
    isAnchor: ctx.anchorNodeId === pubId,
    masked: false,
    partiallyMasked: isPartiallyMasked,
    code: pay.code,
    title: `${kindLabel} · ${pay.code}`,
    subtitle: pay.bank_reference ? `流水号 ${pay.bank_reference}` : null,
    statusLabel: statusMeta.label,
    statusTone: statusMeta.tone,
    dateLabel: toDateOnly(pay.payment_date),
    ownEntityName: ctx.bundle.ownEntityNames.get(pay.own_entity_id) ?? null,
    counterpartyName: ctx.bundle.partyNames.get(pay.party_id) ?? null,
    currency: pay.currency,
    isForeignCurrency: Boolean(pay.currency && ctx.primaryCurrency && pay.currency !== ctx.primaryCurrency),
    hasMissingValue: false,
    waterline:
      !isPartiallyMasked && totalAmt
        ? {
            label: '核销进度',
            unit: pay.currency,
            total: totalAmt,
            filled: safeMoneyStr(pay.allocated_amount),
            remaining: remainingAmt,
            percent: computePercent(pay.allocated_amount, totalAmt),
          }
        : null,
    amounts,
    locks: [],
    badges: [
      { label: kindLabel, tone: pay.direction === 'receivable' ? 'ok' : 'info' },
      ...(isPartiallyMasked ? [{ label: '跨组核销局部遮罩', tone: 'warning' as const }] : []),
    ],
    details: [
      { label: '水单号', value: pay.code },
      { label: '收付日期', value: toDateOnly(pay.payment_date) ?? '—' },
      { label: '结算方式', value: pay.payment_method },
      { label: '银行流水', value: pay.bank_reference || '—' },
    ],
  }
}

function buildEdgesForNodes(ctx: BuildContext, allNodes: Map<string, LineageNodeDto>): LineageEdgeDto[] {
  const edgeMap = new Map<string, LineageEdgeDto>()
  const pubId = (kind: LineageEntityKind, rawId: string): string => {
    const isMasked =
      kind === 'deal'
        ? (ctx.audit.deals.get(rawId) ?? 'masked') === 'masked'
        : kind === 'contract'
          ? (ctx.audit.contracts.get(rawId) ?? 'masked') === 'masked'
          : kind === 'execution'
            ? (ctx.audit.executions.get(rawId) ?? 'masked') === 'masked'
            : kind === 'business_cost'
              ? (ctx.audit.otherCosts.get(rawId)?.visibility ?? 'masked') === 'masked'
              : kind === 'contract_amount_item'
                ? (ctx.audit.amountItems.get(rawId) ?? 'masked') === 'masked'
                : kind === 'statement'
                  ? (ctx.audit.statements.get(rawId)?.visibility ?? 'masked') === 'masked'
                  : kind === 'invoice'
                    ? (ctx.audit.invoices.get(rawId)?.visibility ?? 'masked') === 'masked'
                    : (ctx.audit.payments.get(rawId)?.visibility ?? 'masked') === 'masked'
    return ctx.opaqueId(kind, rawId, isMasked)
  }

  const isNodeMasked = (nodeId: string) => allNodes.get(nodeId)?.masked === true
  const isNodeMaskedOrPartial = (nodeId: string) => {
    const n = allNodes.get(nodeId)
    return !n || n.masked || n.partiallyMasked
  }

  let maskedEdgeSeq = 0
  const makeEdgeId = (prefix: string, source: string, target: string, extra?: string, masked?: boolean) => {
    if (masked || source.startsWith('masked:') || target.startsWith('masked:')) {
      maskedEdgeSeq += 1
      return `e:${prefix}:${source}:${target}:${maskedEdgeSeq}`
    }
    return extra ? `e:${prefix}:${source}:${target}:${extra}` : `e:${prefix}:${source}:${target}`
  }

  const addEdge = (edge: LineageEdgeDto) => {
    if (!allNodes.has(edge.source) || !allNodes.has(edge.target)) return
    if (edge.source === edge.target) return
    if (!edgeMap.has(edge.id)) edgeMap.set(edge.id, edge)
  }

  const sourcePubNodeFromRef = (sourceType: string | null, sourceId: string | null): string | null => {
    const norm = normalizeSourceRef(sourceType, sourceId, ctx.bundle.aliases)
    if (!norm || norm.kind === 'unknown') return null
    return pubId(norm.kind, norm.id)
  }

  // Deal -> Contract & Parent -> Addendum
  for (const c of ctx.bundle.contracts.values()) {
    const t = pubId('contract', c.id)
    if (c.deal_id) {
      const s = pubId('deal', c.deal_id)
      const m = isNodeMasked(s) || isNodeMasked(t)
      addEdge({
        id: makeEdgeId('deal_contract', s, t, undefined, m),
        source: s,
        target: t,
        relation: 'deal_contains_contract',
        label: m ? '跨权限关联' : c.direction === 'purchase' ? '采购合同' : '销售合同',
        style: 'solid',
        dimension: 'contract',
        masked: m,
      })
    }
    if (c.parent_contract_id) {
      const s = pubId('contract', c.parent_contract_id)
      const m = isNodeMasked(s) || isNodeMasked(t)
      const isOverride = c.addendum_mode === 'override'
      addEdge({
        id: makeEdgeId('contract_parent', s, t, undefined, m),
        source: s,
        target: t,
        relation: isOverride ? 'contract_override_addendum' : 'contract_incremental_addendum',
        label: m ? '跨权限关联' : isOverride ? '条款修订(override)' : '增量补充(incremental)',
        style: isOverride ? 'dashdot' : 'solid',
        dimension: 'contract',
        masked: m,
      })
    }
  }

  // Contract M2M links
  for (const link of ctx.bundle.contractLinks) {
    const s = pubId('contract', link.purchase_contract_id)
    const t = pubId('contract', link.sale_contract_id)
    const m = isNodeMasked(s) || isNodeMasked(t)
    addEdge({
      id: makeEdgeId('contract_link', s, t, undefined, m),
      source: s,
      target: t,
      relation: 'purchase_sale_link',
      label: m ? '跨权限关联' : '采销配对',
      style: 'dashed',
      dimension: 'contract',
      masked: m,
    })
  }

  // Folio supply links
  const contractIdByFolioId = new Map<string, string>()
  for (const c of ctx.bundle.contracts.values()) {
    if (c.folio_contract_id) contractIdByFolioId.set(c.folio_contract_id, c.id)
  }
  for (const fl of ctx.bundle.folioSupplyLinks) {
    if (!fl.purchase_contract_id) continue
    const buyId = contractIdByFolioId.get(fl.purchase_contract_id)
    const saleId = contractIdByFolioId.get(fl.sales_contract_id)
    if (!buyId || !saleId) continue
    const s = pubId('contract', buyId)
    const t = pubId('contract', saleId)
    const m = isNodeMasked(s) || isNodeMasked(t)
    addEdge({
      id: makeEdgeId('supply_link', s, t, undefined, m),
      source: s,
      target: t,
      relation: 'supply_allocation',
      label: m ? '跨权限关联' : fl.planned_quantity ? `计划配货 ${fl.planned_quantity}${fl.planned_unit ?? ''}` : '计划配货',
      style: 'dashed',
      dimension: 'contract',
      masked: m,
    })
  }

  // Contract / Deal -> Execution
  for (const e of ctx.bundle.executions.values()) {
    const execNode = pubId('execution', e.id)
    const isTrace = e.purchase_fulfillment_role === 'inventory_cost_trace'
    if (e.purchase_contract_id) {
      const s = pubId('contract', e.purchase_contract_id)
      const m = isNodeMasked(s) || isNodeMasked(execNode)
      addEdge({
        id: makeEdgeId('buy_exec', s, execNode, undefined, m),
        source: s,
        target: execNode,
        relation: isTrace ? 'inventory_cost_trace' : 'purchase_fulfillment',
        label: m ? '跨权限关联' : isTrace ? '备库溯源(不扣采额)' : `采购履约 ${e.quantity}${e.quantity_unit ?? ''}`,
        style: isTrace ? 'dashed' : 'solid',
        dimension: 'fulfillment',
        masked: m,
      })
    }
    if (e.sale_contract_id) {
      const s = pubId('contract', e.sale_contract_id)
      const m = isNodeMasked(s) || isNodeMasked(execNode)
      addEdge({
        id: makeEdgeId('sale_exec', s, execNode, undefined, m),
        source: s,
        target: execNode,
        relation: 'sale_fulfillment',
        label: m ? '跨权限关联' : `销售履约 ${e.quantity}${e.quantity_unit ?? ''}`,
        style: 'solid',
        dimension: 'fulfillment',
        masked: m,
      })
    } else if (!e.purchase_contract_id && e.deal_id) {
      const s = pubId('deal', e.deal_id)
      const m = isNodeMasked(s) || isNodeMasked(execNode)
      addEdge({
        id: makeEdgeId('deal_exec', s, execNode, undefined, m),
        source: s,
        target: execNode,
        relation: 'deal_execution',
        label: m ? '跨权限关联' : '归组执行',
        style: 'solid',
        dimension: 'fulfillment',
        masked: m,
      })
    }
  }

  // Business Costs -> Executions / Contracts / Deals
  for (const cost of ctx.bundle.otherCosts.values()) {
    const costNode = pubId('business_cost', cost.id)
    const entries = ctx.bundle.otherCostEntriesByItem.get(cost.id) ?? []
    const isReconciled = summarizeBusinessCostEntries(entries).netActualFen > 0n
    const allocs = ctx.bundle.otherCostAllocsByItem.get(cost.id) ?? []
    let linkedAnyOrder = false

    for (const a of allocs) {
      const targetExecIds = uniq([
        a.legacy_execution_id,
        ...(a.fulfillment_line_id ? ctx.execsByFulfillmentLine.get(a.fulfillment_line_id) ?? [] : []),
      ])
      for (const eid of targetExecIds) {
        const t = pubId('execution', eid)
        // Visible execution's own allocation share is safe even when cost is partiallyMasked; masked execution is always masked.
        const m = isNodeMasked(costNode) || isNodeMasked(t)
        linkedAnyOrder = true
        addEdge({
          id: makeEdgeId('cost_exec', costNode, t, undefined, m),
          source: costNode,
          target: t,
          relation: 'cost_allocated_to_order',
          label: m ? '跨权限分摊' : `分摊 ${safeMoneyStr(a.allocated_amount) ?? '—'} ${cost.currency}`,
          style: isReconciled ? 'solid' : 'dashed',
          dimension: 'cost',
          masked: m,
        })
      }
    }

    const contractLinks = ctx.bundle.otherCostContractsByItem.get(cost.id) ?? []
    const costContractIds = uniq([cost.contract_id, ...contractLinks.map((r) => r.legal_contract_id)])
    for (const cid of costContractIds) {
      if (linkedAnyOrder && cost.allocation_scope === 'order_allocated') continue
      const s = pubId('contract', cid)
      const m = isNodeMasked(s) || isNodeMasked(costNode)
      addEdge({
        id: makeEdgeId('contract_cost', s, costNode, undefined, m),
        source: s,
        target: costNode,
        relation: 'cost_attached_to_contract',
        label: m ? '跨权限关联' : '合同费用',
        style: isReconciled ? 'solid' : 'dashed',
        dimension: 'cost',
        masked: m,
      })
    }

    if (!linkedAnyOrder && costContractIds.length === 0 && cost.deal_id) {
      const s = pubId('deal', cost.deal_id)
      const m = isNodeMasked(s) || isNodeMasked(costNode)
      addEdge({
        id: makeEdgeId('deal_cost', s, costNode, undefined, m),
        source: s,
        target: costNode,
        relation: 'cost_attached_to_deal',
        label: m ? '跨权限关联' : '归组费用',
        style: isReconciled ? 'solid' : 'dashed',
        dimension: 'cost',
        masked: m,
      })
    }
  }

  // Contract Amount Items -> Execution / Contract
  for (const item of ctx.bundle.amountItems.values()) {
    const itemNode = pubId('contract_amount_item', item.id)
    const srcNode = item.execution_id
      ? pubId('execution', item.execution_id)
      : item.contract_id
        ? pubId('contract', item.contract_id)
        : null
    if (!srcNode) continue
    const m = isNodeMasked(srcNode) || isNodeMasked(itemNode)
    addEdge({
      id: makeEdgeId('src_amount_item', srcNode, itemNode, undefined, m),
      source: srcNode,
      target: itemNode,
      relation: 'special_amount_adjustment',
      label: m ? '跨权限关联' : `${safeMoneyStr(item.amount) ?? '—'} ${item.currency}`,
      style: 'solid',
      dimension: 'settlement',
      masked: m,
    })
  }

  // Sources -> Statements (+ Reverse Lock Edge)
  for (const l of ctx.bundle.statementLines) {
    const stmt = ctx.bundle.statements.get(l.statement_id)
    if (!stmt) continue
    const srcNode = sourcePubNodeFromRef(l.source_type, l.source_id)
    if (!srcNode) continue
    const stmtNode = pubId('statement', l.statement_id)
    // CRITICAL (Issue 1): If source is masked OR partiallyMasked (e.g. shared cross-group business_cost),
    // the full statement line confirmed amount cannot be attributed to this permission scope -> MUST mask!
    const maskAmount = isNodeMaskedOrPartial(srcNode) || isNodeMasked(stmtNode)
    addEdge({
      id: makeEdgeId('src_stmt', srcNode, stmtNode, l.source_type, maskAmount),
      source: srcNode,
      target: stmtNode,
      relation: 'statement_includes_source',
      label: maskAmount ? '跨权限入账' : `${safeMoneyStr(l.confirmed_line_amount) ?? '—'} ${stmt.currency}`,
      style: 'solid',
      dimension: 'settlement',
      masked: maskAmount,
    })
    if (stmt.status === 'confirmed' && !isNodeMasked(srcNode) && !isNodeMasked(stmtNode)) {
      addEdge({
        id: makeEdgeId('lock_stmt', stmtNode, srcNode, undefined, false),
        source: stmtNode,
        target: srcNode,
        relation: 'finance_lock',
        label: '锁账保护',
        style: 'lock',
        dimension: 'lock',
        masked: false,
      })
    }
  }

  // Red Credit -> Original Blue Invoice
  for (const inv of ctx.bundle.invoices.values()) {
    if (!inv.original_invoice_id) continue
    const invNode = pubId('invoice', inv.id)
    const origNode = pubId('invoice', inv.original_invoice_id)
    // CRITICAL (Issue 1): If EITHER red or original blue invoice is masked OR partiallyMasked,
    // NEVER output full red credit total_amount on the edge!
    const maskAmount = isNodeMaskedOrPartial(invNode) || isNodeMaskedOrPartial(origNode)
    addEdge({
      id: makeEdgeId('red_invoice', invNode, origNode, undefined, maskAmount),
      source: invNode,
      target: origNode,
      relation: 'red_credit_offsets_invoice',
      label: maskAmount ? '跨权限红冲' : `红冲 ${safeMoneyStr(inv.total_amount) ?? '—'} ${inv.currency}`,
      style: 'dashdot',
      dimension: 'invoice',
      masked: maskAmount,
    })
  }

  // Sources / Statements / Contracts -> Invoices
  for (const a of ctx.bundle.invoiceAllocs) {
    const inv = ctx.bundle.invoices.get(a.invoice_id)
    if (!inv) continue
    const invNode = pubId('invoice', a.invoice_id)
    const targetNode =
      sourcePubNodeFromRef(a.source_type, a.source_id) ??
      (a.statement_id ? pubId('statement', a.statement_id) : null) ??
      (a.legal_contract_id ? pubId('contract', a.legal_contract_id) : null)
    if (!targetNode) continue
    // CRITICAL (Issue 1): Mask edge amount whenever allocation target is masked OR partiallyMasked
    // (e.g. allocating an invoice to a partiallyMasked cross-group statement or shared cost)!
    const maskAmount = isNodeMaskedOrPartial(targetNode) || isNodeMasked(invNode)
    addEdge({
      id: makeEdgeId('src_inv', targetNode, invNode, maskAmount ? undefined : a.id, maskAmount),
      source: targetNode,
      target: invNode,
      relation: 'invoice_allocation',
      label: maskAmount ? '跨权限拆票' : `拆票 ${safeMoneyStr(a.allocated_amount) ?? '—'} ${inv.currency}`,
      style: 'solid',
      dimension: 'invoice',
      masked: maskAmount,
    })
  }

  // Invoices / Statements / Sources -> Payments
  for (const a of ctx.bundle.paymentAllocs) {
    const pay = ctx.bundle.payments.get(a.payment_id)
    if (!pay) continue
    const payNode = pubId('payment', a.payment_id)
    const targetNode =
      (a.invoice_id ? pubId('invoice', a.invoice_id) : null) ??
      (a.statement_id ? pubId('statement', a.statement_id) : null) ??
      sourcePubNodeFromRef(a.source_type, a.source_id) ??
      (a.target_payment_id ? pubId('payment', a.target_payment_id) : null)
    if (!targetNode) continue
    // CRITICAL (Issue 1): Mask edge amount whenever settlement target is masked OR partiallyMasked!
    const maskAmount = isNodeMaskedOrPartial(targetNode) || isNodeMasked(payNode)
    addEdge({
      id: makeEdgeId('target_pay', targetNode, payNode, maskAmount ? undefined : a.id, maskAmount),
      source: targetNode,
      target: payNode,
      relation: 'payment_settlement',
      label: maskAmount ? '跨权限核销' : `核销 ${safeMoneyStr(a.allocated_amount) ?? '—'} ${pay.currency}`,
      style: 'solid',
      dimension: 'settlement',
      masked: maskAmount,
    })
  }

  return [...edgeMap.values()]
}

// =========================================================================
// 3-Layer Profit Calculation (L1 Estimated / L2 Fulfillment / L3 Verified)
// =========================================================================

function toNullableBuckets(
  map: Map<string, DecimalValue | null>,
  reasons: Map<string, string>,
  defaultMissingReason: string,
): CurrencyBucketTotal[] {
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, val]) => ({
      currency,
      amount: val === null ? null : toMoneyStr(val),
      missingReason: val === null ? (reasons.get(currency) ?? defaultMissingReason) : null,
    }))
}

function addToNullableBucket(
  map: Map<string, DecimalValue | null>,
  currency: string,
  delta: DecimalValue,
) {
  if (map.get(currency) === null) return
  map.set(currency, (map.get(currency) ?? ZERO_DEC).add(delta))
}

function poisonCurrencyBuckets(
  buckets: Array<Map<string, DecimalValue | null>>,
  reasons: Map<string, string>,
  currency: string,
  reason: string,
) {
  for (const b of buckets) b.set(currency, null)
  if (!reasons.has(currency)) reasons.set(currency, reason)
}

function evaluateContractEstimatedAmount(
  c: ContractRow,
  lines: readonly ContractLineRow[],
): {
  rawAmount: DecimalValue | null
  taxExclAmount: DecimalValue | null
  taxBasis: string | null
  missingReason: string | null
} {
  const pricedLines = lines.filter((l) =>
    l.pricing_mode === 'total_amount' ? Boolean(l.total_amount) : Boolean(l.quantity && l.unit_price),
  )

  if (pricedLines.length > 0) {
    // Pick latest effective line per product (aligned with contractAnalysis.ts)
    const byProd = new Map<string, ContractLineRow>()
    for (const l of pricedLines) {
      byProd.set(l.product_id, l)
    }
    let raw = ZERO_DEC
    let excl = ZERO_DEC
    let canExcl = true
    const bases = new Set<string>()
    for (const l of byProd.values()) {
      const lineRaw =
        l.pricing_mode === 'total_amount'
          ? parseMoney(l.total_amount!)
          : parseMoney(l.quantity!).multiply(parseMoney(l.unit_price!))
      raw = raw.add(lineRaw)
      const tb = l.tax_basis ?? c.tax_basis
      const tr = l.tax_rate ?? c.tax_rate
      if (tb) bases.add(tb)
      if (tb === 'tax_exclusive') {
        excl = excl.add(lineRaw)
      } else if (tb === 'tax_inclusive' && tr !== null) {
        const factor = DecimalValue.parse('100').add(parseMoney(tr)).divide(DecimalValue.parse('100'))
        excl = excl.add(lineRaw.divide(factor))
      } else {
        canExcl = false
      }
    }
    return {
      rawAmount: raw,
      taxExclAmount: canExcl ? excl : null,
      taxBasis: bases.size === 1 ? [...bases][0]! : 'mixed',
      missingReason: null,
    }
  }

  let raw: DecimalValue | null = null
  if (c.pricing_mode === 'total_amount') {
    raw = c.total_amount !== null ? parseMoney(c.total_amount) : null
  } else if (c.quantity !== null && c.unit_price !== null) {
    raw = parseMoney(c.quantity).multiply(parseMoney(c.unit_price))
  } else if (c.total_amount !== null) {
    raw = parseMoney(c.total_amount)
  }

  if (raw === null) {
    return { rawAmount: null, taxExclAmount: null, taxBasis: c.tax_basis, missingReason: '存在未定价可执行合同，预计金额置空不返回失真小计' }
  }
  let excl: DecimalValue | null = null
  if (c.tax_basis === 'tax_exclusive') {
    excl = raw
  } else if (c.tax_basis === 'tax_inclusive' && c.tax_rate !== null) {
    const factor = DecimalValue.parse('100').add(parseMoney(c.tax_rate)).divide(DecimalValue.parse('100'))
    excl = raw.divide(factor)
  }
  return { rawAmount: raw, taxExclAmount: excl, taxBasis: c.tax_basis, missingReason: null }
}

function computeThreeLayerProfits(ctx: BuildContext): {
  estimated: LineageProfitLayerDto
  fulfillment: LineageProfitLayerDto
  verified: LineageProfitLayerDto
  hasAnyMissingValuation: boolean
} {
  // -------------------------------------------------------------------------
  // Layer 1: Estimated (Contract / Plan level — aligned with contractAnalysis.ts)
  // -------------------------------------------------------------------------
  const estRev = new Map<string, DecimalValue | null>()
  const estBuy = new Map<string, DecimalValue | null>()
  const estCost = new Map<string, DecimalValue | null>()
  const estMargin = new Map<string, DecimalValue | null>()
  const estReasons = new Map<string, string>()
  let estMissing = false

  // Group visible executable contracts (excluding framework & override addendums to prevent double counting!)
  const execContractsByCurr = new Map<string, Array<{ contract: ContractRow; evalRes: ReturnType<typeof evaluateContractEstimatedAmount> }>>()
  for (const [id, c] of ctx.bundle.contracts) {
    if (ctx.audit.contracts.get(id) === 'masked') continue
    if (c.document_nature === 'framework' || c.contract_structure === 'framework') continue
    if (c.document_nature === 'addendum' && c.addendum_mode === 'override') continue
    if (!c.currency) {
      estMissing = true
      continue
    }
    const evalRes = evaluateContractEstimatedAmount(c, ctx.bundle.contractLinesByContract.get(id) ?? [])
    const list = execContractsByCurr.get(c.currency) ?? []
    list.push({ contract: c, evalRes })
    execContractsByCurr.set(c.currency, list)
  }

  for (const [curr, items] of execContractsByCurr) {
    const saleItems = items.filter((i) => i.contract.direction === 'sale')
    const buyItems = items.filter((i) => i.contract.direction === 'purchase')
    const hasMissingPrice = items.some((i) => i.evalRes.rawAmount === null)
    if (hasMissingPrice) {
      estMissing = true
      poisonCurrencyBuckets([estRev, estBuy, estMargin], estReasons, curr, '存在未定价可执行合同，预计金额置空不返回失真小计')
      continue
    }
    // Check if tax basis differs across sale & purchase contracts; if mixed, normalize to tax-exclusive
    const taxBases = new Set(items.map((i) => i.evalRes.taxBasis).filter(Boolean))
    const needTaxExcl = taxBases.size > 1 || taxBases.has('mixed')
    if (needTaxExcl && items.some((i) => i.evalRes.taxExclAmount === null)) {
      estMissing = true
      poisonCurrencyBuckets([estRev, estBuy, estMargin], estReasons, curr, '采销含税口径不一致且缺税率，预计金额置空不返回失真小计')
      continue
    }
    const pickAmt = (r: ReturnType<typeof evaluateContractEstimatedAmount>) => (needTaxExcl ? r.taxExclAmount! : r.rawAmount!)
    const saleSum = saleItems.reduce((acc, i) => acc.add(pickAmt(i.evalRes)), ZERO_DEC)
    const buySum = buyItems.reduce((acc, i) => acc.add(pickAmt(i.evalRes)), ZERO_DEC)
    if (saleItems.length > 0) addToNullableBucket(estRev, curr, saleSum)
    if (buyItems.length > 0) addToNullableBucket(estBuy, curr, buySum)
    if (saleItems.length > 0 && buyItems.length > 0) {
      addToNullableBucket(estMargin, curr, saleSum.subtract(buySum))
    }
  }

  // Company-borne visible costs deduct from L1 estimated margin
  for (const [id, cost] of ctx.bundle.otherCosts) {
    const share = ctx.audit.otherCosts.get(id)
    if (!share || share.visibility === 'masked') continue
    if (cost.borne_by && cost.borne_by !== 'company') continue
    const entries = ctx.bundle.otherCostEntriesByItem.get(id) ?? []
    if (!entries.length) continue
    const amt =
      share.visibility === 'partially_masked'
        ? share.visibleShare
        : parseMoney(formatFenToMoney(summarizeBusinessCostEntries(entries).effectiveFen))
    addToNullableBucket(estCost, cost.currency, amt)
    if (estMargin.has(cost.currency) && estMargin.get(cost.currency) !== null) {
      estMargin.set(cost.currency, estMargin.get(cost.currency)!.subtract(amt))
    }
  }

  // -------------------------------------------------------------------------
  // Layer 2: Fulfillment (Execution profit snapshots + contract-only costs + cross-month net deltas + special adjustments)
  // -------------------------------------------------------------------------
  const fulRev = new Map<string, DecimalValue | null>()
  const fulBuy = new Map<string, DecimalValue | null>()
  const fulCost = new Map<string, DecimalValue | null>()
  const fulMargin = new Map<string, DecimalValue | null>()
  const fulReasons = new Map<string, string>()
  let fulMissing = false

  const execMonthById = new Map<string, string>()
  for (const [id, exec] of ctx.bundle.executions) {
    const m = toMonthStr(exec.execution_date)
    if (m) execMonthById.set(id, m)
    if (ctx.audit.executions.get(id) !== 'visible') continue
    const snap = ctx.bundle.profitSnapshots.get(id)
    const { currency: curr, missingFx } = resolveExecutionCurrency(
      exec,
      ctx.bundle.contractRevisions,
      ctx.bundle.contracts,
      ctx.bundle.deals,
    )

    if (!snap || !curr || missingFx) {
      fulMissing = true
      if (curr) {
        const reason = missingFx
          ? '存在异币未锁汇单据，同币种收入/成本/毛利置空不返回失真小计'
          : '存在待补定价/缺利润快照单据，同币种收入/成本/毛利置空不返回失真小计'
        // CRITICAL (Issue 3): Poison revenue, purchaseCost, AND grossMargin together — NEVER return partial misleading subtotal!
        poisonCurrencyBuckets([fulRev, fulBuy, fulMargin], fulReasons, curr, reason)
      }
      continue
    }

    addToNullableBucket(fulRev, curr, parseMoney(snap.revenue_amount))
    addToNullableBucket(fulBuy, curr, parseMoney(snap.purchase_cost_amount))
    if (parseMoney(snap.freight_cost_amount).units > 0n) {
      addToNullableBucket(fulCost, curr, parseMoney(snap.freight_cost_amount))
    }
    addToNullableBucket(fulMargin, curr, parseMoney(snap.contribution_margin_amount))
  }

  // Contract-only company business costs (anti-double-counting via isCompanyContractOnlyBusinessCost)
  // + cross-month allocation ledger net deltas
  for (const [id, cost] of ctx.bundle.otherCosts) {
    const share = ctx.audit.otherCosts.get(id)
    if (!share || share.visibility === 'masked') continue
    const entries = ctx.bundle.otherCostEntriesByItem.get(id) ?? []
    if (
      entries.length > 0 &&
      share.visibility === 'visible' &&
      isCompanyContractOnlyBusinessCost({
        borneBy: cost.borne_by,
        allocationScope: cost.allocation_scope,
      })
    ) {
      const net = parseMoney(formatFenToMoney(summarizeBusinessCostEntries(entries).effectiveFen))
      addToNullableBucket(fulCost, cost.currency, net)
      if (fulMargin.has(cost.currency) && fulMargin.get(cost.currency) !== null) {
        fulMargin.set(cost.currency, fulMargin.get(cost.currency)!.subtract(net))
      }
    }
    // Cross-month allocation ledger net deltas (excluding initial/migration, netting out reopen/void reversals)
    if ((!cost.borne_by || cost.borne_by === 'company') && cost.allocation_scope === 'order_allocated') {
      const ledgers = ctx.bundle.otherCostLedgerByItem.get(id) ?? []
      let crossMonthNet = ZERO_DEC
      for (const l of ledgers) {
        if (l.entry_kind === 'initial' || l.entry_kind === 'migration') continue
        if (l.execution_id && ctx.audit.executions.get(l.execution_id) !== 'visible') continue
        const origMonth = l.execution_id ? execMonthById.get(l.execution_id) ?? null : null
        if (!origMonth || origMonth !== l.effective_month) {
          crossMonthNet = crossMonthNet.add(parseMoney(l.delta_amount))
        }
      }
      if (crossMonthNet.units !== 0n) {
        addToNullableBucket(fulCost, cost.currency, crossMonthNet)
        if (fulMargin.has(cost.currency) && fulMargin.get(cost.currency) !== null) {
          fulMargin.set(cost.currency, fulMargin.get(cost.currency)!.subtract(crossMonthNet))
        }
      }
    }
  }

  // Contract amount items financial effect (aligned with verifiedProfit.ts:estimatedDeal)
  for (const [id, item] of ctx.bundle.amountItems) {
    if (ctx.audit.amountItems.get(id) !== 'visible') continue
    const amt = parseMoney(item.amount)
    if (item.financial_effect === 'increase_receivable' || item.financial_effect === 'decrease_receivable') {
      const signed = item.financial_effect === 'increase_receivable' ? amt : ZERO_DEC.subtract(amt)
      if (fulRev.has(item.currency)) addToNullableBucket(fulRev, item.currency, signed)
      if (fulMargin.has(item.currency)) addToNullableBucket(fulMargin, item.currency, signed)
    } else if (item.financial_effect === 'increase_payable' || item.financial_effect === 'decrease_payable') {
      const signed = item.financial_effect === 'increase_payable' ? ZERO_DEC.subtract(amt) : amt
      if (fulMargin.has(item.currency)) addToNullableBucket(fulMargin, item.currency, signed)
    }
  }

  // -------------------------------------------------------------------------
  // Layer 3: Verified Actual Profit (aligned with verified_profit_declarations + confirmed settlements)
  // -------------------------------------------------------------------------
  const verRev = new Map<string, DecimalValue | null>()
  const verBuy = new Map<string, DecimalValue | null>()
  const verCost = new Map<string, DecimalValue | null>()
  const verMargin = new Map<string, DecimalValue | null>()
  const verReasons = new Map<string, string>()

  const visibleDecls: VerifiedProfitDeclRow[] = []
  for (const decl of ctx.bundle.verifiedProfitByKey.values()) {
    if (ctx.audit.deals.get(decl.deal_id) === 'visible') {
      visibleDecls.push(decl)
    }
  }

  if (visibleDecls.length > 0) {
    // Index confirmed settlement amounts (new ar_ap_statements & legacy settlement_lines) by (dealId, month, currency)
    for (const decl of visibleDecls) {
      const m = toMonthStr(decl.month)
      if (!m) continue
      const curr = decl.currency
      // Find visible executions in (deal_id, month, currency)
      const scopedExecs = [...ctx.bundle.executions.values()].filter((e) => {
        if (ctx.audit.executions.get(e.id) !== 'visible') return false
        if (e.deal_id !== decl.deal_id) return false
        if (toMonthStr(e.execution_date) !== m) return false
        return resolveExecutionCurrency(e, ctx.bundle.contractRevisions, ctx.bundle.contracts, ctx.bundle.deals).currency === curr
      })
      if (!scopedExecs.length) continue

      let revSum = ZERO_DEC
      let buySum = ZERO_DEC
      let costSum = ZERO_DEC
      let missingVerifiedLine = false

      for (const e of scopedExecs) {
        // Prefer legacy confirmed settlement_lines, fallback to confirmed ar_ap_statement_lines
        const lLines = ctx.bundle.legacySettlementLinesByExec.get(e.id) ?? []
        const recLines = lLines.filter((l) => l.direction === 'receivable')
        const payLines = lLines.filter((l) => l.direction === 'payable')
        const newRecLines = ctx.bundle.statementLines.filter((l) => {
          const st = ctx.bundle.statements.get(l.statement_id)
          return st?.status === 'confirmed' && l.source_type === 'execution_sale' && l.source_id === e.id
        })
        const newPayLines = ctx.bundle.statementLines.filter((l) => {
          const st = ctx.bundle.statements.get(l.statement_id)
          return st?.status === 'confirmed' && l.source_type === 'execution_purchase' && l.source_id === e.id
        })

        const hasRec = recLines.length > 0 || newRecLines.length > 0
        const hasPay = payLines.length > 0 || newPayLines.length > 0
        if (!hasRec || !hasPay) {
          missingVerifiedLine = true
          break
        }
        for (const rl of recLines) revSum = revSum.add(parseMoney(rl.confirmed_amount))
        if (!recLines.length) for (const rl of newRecLines) revSum = revSum.add(parseMoney(rl.confirmed_line_amount))
        for (const pl of payLines) buySum = buySum.add(parseMoney(pl.confirmed_amount))
        if (!payLines.length) for (const pl of newPayLines) buySum = buySum.add(parseMoney(pl.confirmed_line_amount))

        const snap = ctx.bundle.profitSnapshots.get(e.id)
        if (snap) {
          costSum = costSum.add(parseMoney(snap.allocated_direct_cost_amount))
          costSum = costSum.add(parseMoney(snap.freight_cost_amount))
        }
      }

      if (missingVerifiedLine) {
        poisonCurrencyBuckets([verRev, verBuy, verMargin], verReasons, curr, '已核实利润申报关联结算行不完整，实绩置空不补 0')
        continue
      }

      // Deduct visible company-borne contract-only actual costs in same (deal, month, currency)
      for (const [cid, cost] of ctx.bundle.otherCosts) {
        if (ctx.audit.otherCosts.get(cid)?.visibility !== 'visible') continue
        if (cost.deal_id !== decl.deal_id || cost.currency !== curr) continue
        if (!isCompanyContractOnlyBusinessCost({ borneBy: cost.borne_by, allocationScope: cost.allocation_scope })) continue
        const entries = (ctx.bundle.otherCostEntriesByItem.get(cid) ?? []).filter(
          (ent) => toMonthStr(ent.occurred_on) === m,
        )
        const s = summarizeBusinessCostEntries(entries)
        if (s.netActualFen > 0n) {
          costSum = costSum.add(parseMoney(formatFenToMoney(s.netActualFen)))
        }
      }

      addToNullableBucket(verRev, curr, revSum)
      addToNullableBucket(verBuy, curr, buySum)
      addToNullableBucket(verCost, curr, costSum)
      addToNullableBucket(verMargin, curr, revSum.subtract(buySum).subtract(costSum))
    }
  }

  const verHasMissing = verMargin.size === 0 || [...verMargin.values()].some((v) => v === null)

  return {
    estimated: {
      layer: 'estimated',
      label: '预计毛利（合同/计划层）',
      revenueByCurrency: toNullableBuckets(estRev, estReasons, '合同预计口径缺失'),
      purchaseCostByCurrency: toNullableBuckets(estBuy, estReasons, '合同预计口径缺失'),
      businessCostByCurrency: toNullableBuckets(estCost, estReasons, '费用预计口径缺失'),
      grossMarginByCurrency: toNullableBuckets(estMargin, estReasons, '合同预计口径缺失'),
      hasMissingValuation: estMissing,
      note: estMissing ? '部分可执行合同缺报价或含税口径不一致缺税率，对应币种预计额置空' : null,
    },
    fulfillment: {
      layer: 'fulfillment',
      label: '履约动态毛利（执行快照层）',
      revenueByCurrency: toNullableBuckets(fulRev, fulReasons, '履约快照口径缺失'),
      purchaseCostByCurrency: toNullableBuckets(fulBuy, fulReasons, '履约快照口径缺失'),
      businessCostByCurrency: toNullableBuckets(fulCost, fulReasons, '费用口径缺失'),
      grossMarginByCurrency: toNullableBuckets(fulMargin, fulReasons, '履约快照口径缺失'),
      hasMissingValuation: fulMissing,
      note: fulMissing ? '同币种存在缺利润快照或异币未锁汇执行单，对应币种收入/成本/毛利均置空' : null,
    },
    verified: {
      layer: 'verified',
      label: '核定实绩毛利（月度核实申报层）',
      revenueByCurrency: toNullableBuckets(verRev, verReasons, '尚无已核实利润申报'),
      purchaseCostByCurrency: toNullableBuckets(verBuy, verReasons, '尚无已核实利润申报'),
      businessCostByCurrency: toNullableBuckets(verCost, verReasons, '尚无已核实利润申报'),
      grossMarginByCurrency: toNullableBuckets(verMargin, verReasons, '尚无已核实利润申报'),
      hasMissingValuation: verHasMissing,
      note: visibleDecls.length === 0 ? '当前链路尚无月度已核实利润申报' : null,
    },
    hasAnyMissingValuation: fulMissing || estMissing,
  }
}

// =========================================================================
// Full Graph Construction & Collapsing
// =========================================================================

interface FullGraphState {
  anchorNodeId: string
  allNodes: Map<string, LineageNodeDto>
  allEdges: LineageEdgeDto[]
  summary: LineageSummaryDto
  scopeMode: 'global' | 'reporting_tree'
  hasMaskedNodes: boolean
  collapsedBuckets: Map<
    string,
    {
      groupKey: string
      collapsedKind: LineageEntityKind
      parentAnchorNodeId: string
      sortedNodeIds: string[]
      dbTotalCount: number
    }
  >
  /** Contract IDs that must be excluded from collapsed contract subtotals (framework / override). */
  excludedSubtotalNodeIds: Set<string>
}

function sortNodesForGroup(nodes: LineageNodeDto[]): LineageNodeDto[] {
  return [...nodes].sort((a, b) => {
    if (a.masked !== b.masked) return a.masked ? 1 : -1
    if ((a.dateLabel ?? '') !== (b.dateLabel ?? '')) return (b.dateLabel ?? '').localeCompare(a.dateLabel ?? '')
    return a.id.localeCompare(b.id)
  })
}

function buildFullGraph(
  bundle: RawLineageBundle,
  audit: CompleteOwnershipAudit,
  actor: RicherActor,
  anchorType: LineageAnchorType,
  anchorId: string,
): FullGraphState {
  const ctx = createBuildContext(bundle, audit, actor, anchorType, anchorId)
  const allNodes = new Map<string, LineageNodeDto>()
  const excludedSubtotalNodeIds = new Set<string>()

  for (const deal of bundle.deals.values()) {
    const node = buildDealNode(ctx, deal)
    allNodes.set(node.id, node)
  }
  for (const c of bundle.contracts.values()) {
    const node = buildContractNode(ctx, c)
    allNodes.set(node.id, node)
    // Exclude framework & override addendums from collapsed subtotal sums to prevent double counting!
    if (
      c.document_nature === 'framework' ||
      c.contract_structure === 'framework' ||
      (c.document_nature === 'addendum' && c.addendum_mode === 'override')
    ) {
      excludedSubtotalNodeIds.add(node.id)
    }
  }
  for (const e of bundle.executions.values()) {
    const node = buildExecutionNode(ctx, e)
    allNodes.set(node.id, node)
  }
  for (const cost of bundle.otherCosts.values()) {
    const node = buildBusinessCostNode(ctx, cost)
    allNodes.set(node.id, node)
  }
  for (const item of bundle.amountItems.values()) {
    const node = buildAmountItemNode(ctx, item)
    allNodes.set(node.id, node)
  }
  for (const stmt of bundle.statements.values()) {
    const node = buildStatementNode(ctx, stmt)
    allNodes.set(node.id, node)
  }
  for (const inv of bundle.invoices.values()) {
    const node = buildInvoiceNode(ctx, inv)
    allNodes.set(node.id, node)
  }
  for (const pay of bundle.payments.values()) {
    const node = buildPaymentNode(ctx, pay)
    allNodes.set(node.id, node)
  }

  const allEdges = buildEdgesForNodes(ctx, allNodes)

  // Three-layer profit summaries
  const profitLayers = computeThreeLayerProfits(ctx)

  // Invoiced & Settled summaries (using visible-only shares for partiallyMasked containers!)
  const invBuckets = new Map<string, DecimalValue>()
  const settleBuckets = new Map<string, DecimalValue>()
  const addExact = (m: Map<string, DecimalValue>, curr: string, amt: DecimalValue) => {
    m.set(curr, (m.get(curr) ?? ZERO_DEC).add(amt))
  }

  for (const [id, inv] of bundle.invoices) {
    if (inv.status === 'voided') continue
    const share = audit.invoices.get(id)
    if (!share || share.visibility === 'masked') continue
    if (share.visibility === 'visible') {
      if (inv.total_amount !== null) addExact(invBuckets, inv.currency, parseMoney(inv.total_amount))
    } else if (share.visibleShare.units !== 0n) {
      addExact(invBuckets, inv.currency, share.visibleShare)
    }
  }
  for (const [id, pay] of bundle.payments) {
    if (pay.status === 'voided') continue
    const share = audit.payments.get(id)
    if (!share || share.visibility === 'masked') continue
    if (share.visibility === 'visible') {
      addExact(settleBuckets, pay.currency, parseMoney(pay.allocated_amount))
    } else if (share.visibleShare.units !== 0n) {
      addExact(settleBuckets, pay.currency, share.visibleShare)
    }
  }

  const toSimpleBuckets = (map: Map<string, DecimalValue>): CurrencyBucketTotal[] =>
    [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, val]) => ({ currency, amount: toMoneyStr(val) }))

  const visibleCurrencies = new Set<string>()
  for (const n of allNodes.values()) {
    if (!n.masked && n.currency) visibleCurrencies.add(n.currency)
  }
  const currencyList = [...visibleCurrencies].sort()
  const maskedNodeCount = [...allNodes.values()].filter((n) => n.masked || n.partiallyMasked).length

  // Deterministic grouping for collapsing (>5 homogeneous non-anchor nodes)
  const nonAnchorByKind = new Map<LineageEntityKind, LineageNodeDto[]>()
  for (const node of allNodes.values()) {
    if (node.isAnchor || node.kind === 'collapsed_group') continue
    const list = nonAnchorByKind.get(node.kind) ?? []
    list.push(node)
    nonAnchorByKind.set(node.kind, list)
  }

  const collapsedBuckets = new Map<
    string,
    {
      groupKey: string
      collapsedKind: LineageEntityKind
      parentAnchorNodeId: string
      sortedNodeIds: string[]
      dbTotalCount: number
    }
  >()

  for (const [kind, list] of nonAnchorByKind) {
    const sorted = sortNodesForGroup(list)
    const dbTotalCount = Math.max(sorted.length, bundle.dbTotalCountsByKind.get(kind) ?? sorted.length)
    if (dbTotalCount > DEFAULT_GROUP_VISIBLE_LIMIT) {
      const groupKey = `${kind}:all`
      collapsedBuckets.set(groupKey, {
        groupKey,
        collapsedKind: kind,
        parentAnchorNodeId: ctx.anchorNodeId,
        sortedNodeIds: sorted.map((n) => n.id),
        dbTotalCount,
      })
    }
  }

  const fetchTruncated = bundle.fetchTruncatedKinds.size > 0
  const truncationReason = fetchTruncated
    ? `部分关联明细超出单次预览上限（${HARD_FETCH_LIMIT} 条），已明确标识截断；请使用折叠卡分页展开查看完整数据`
    : null

  const summary: LineageSummaryDto = {
    totalDiscoveredNodes: allNodes.size,
    returnedNodes: allNodes.size,
    collapsedNodeCount: 0,
    maskedNodeCount,
    truncated: fetchTruncated,
    truncationReason,
    isMultiCurrency: currencyList.length > 1,
    currencies: currencyList,
    hasMissingValuation: profitLayers.fulfillment.hasMissingValuation,
    revenueByCurrency: profitLayers.fulfillment.revenueByCurrency,
    purchaseCostByCurrency: profitLayers.fulfillment.purchaseCostByCurrency,
    businessCostByCurrency: profitLayers.fulfillment.businessCostByCurrency,
    grossMarginByCurrency: profitLayers.fulfillment.grossMarginByCurrency,
    invoicedByCurrency: toSimpleBuckets(invBuckets),
    settledByCurrency: toSimpleBuckets(settleBuckets),
    profitLayers: {
      estimated: profitLayers.estimated,
      fulfillment: profitLayers.fulfillment,
      verified: profitLayers.verified,
    },
  }

  return {
    anchorNodeId: ctx.anchorNodeId,
    allNodes,
    allEdges,
    summary,
    scopeMode: audit.isGlobal ? 'global' : 'reporting_tree',
    hasMaskedNodes: maskedNodeCount > 0,
    collapsedBuckets,
    excludedSubtotalNodeIds,
  }
}

function applyCollapseAndCap(state: FullGraphState, maxNodes: number): TradeLineageGraphDto {
  const hiddenNodeIds = new Set<string>()
  const collapsedCards: LineageNodeDto[] = []
  const collapsedEdges: LineageEdgeDto[] = []
  let collapsedNodeCount = 0

  for (const bucket of state.collapsedBuckets.values()) {
    const hiddenIds = bucket.sortedNodeIds.slice(DEFAULT_GROUP_VISIBLE_LIMIT)
    const shownCount = Math.min(DEFAULT_GROUP_VISIBLE_LIMIT, bucket.sortedNodeIds.length)
    const remainingCount = Math.max(0, bucket.dbTotalCount - shownCount)
    if (remainingCount <= 0) continue
    collapsedNodeCount += remainingCount

    let maskedCount = 0
    const totals = new Map<string, DecimalValue>()
    for (const hid of hiddenIds) {
      hiddenNodeIds.add(hid)
      const n = state.allNodes.get(hid)
      if (!n) continue
      if (n.masked) {
        maskedCount += 1
        continue
      }
      // Exclude framework & override addendums so collapsed subtotals never double-count overridden quotas
      if (state.excludedSubtotalNodeIds.has(hid)) continue
      if (n.partiallyMasked) {
        maskedCount += 1
        // For partiallyMasked items, ONLY add their explicit visible-scope primary share if non-null
        const visAmt = n.amounts.find((a) => a.emphasis === 'primary' && a.amount !== null && a.currency)
        if (visAmt && visAmt.amount && visAmt.currency) {
          totals.set(visAmt.currency, (totals.get(visAmt.currency) ?? ZERO_DEC).add(parseMoney(visAmt.amount)))
        }
        continue
      }
      const primaryAmt = n.amounts.find((a) => a.emphasis === 'primary' && a.amount !== null && a.currency)
      if (primaryAmt && primaryAmt.amount && primaryAmt.currency) {
        totals.set(primaryAmt.currency, (totals.get(primaryAmt.currency) ?? ZERO_DEC).add(parseMoney(primaryAmt.amount)))
      }
    }

    const totalsByCurrency = [...totals.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, val]) => ({ currency, amount: toMoneyStr(val) }))

    const cardId = `collapsed:${bucket.groupKey}`
    const kindLabel = KIND_LABELS[bucket.collapsedKind]
    collapsedCards.push({
      id: cardId,
      kind: 'collapsed_group',
      entityId: null,
      lane: KIND_LANE[bucket.collapsedKind],
      dimension: KIND_DIMENSION[bucket.collapsedKind],
      isAnchor: false,
      masked: false,
      partiallyMasked: maskedCount > 0,
      code: `其余 ${remainingCount} 笔${kindLabel}`,
      title: `同构${kindLabel}汇总折叠卡`,
      subtitle: `已展示前 ${shownCount} 笔，共 ${bucket.dbTotalCount} 笔`,
      statusLabel: `可展开 +${remainingCount}`,
      statusTone: 'info',
      dateLabel: null,
      ownEntityName: null,
      counterpartyName: null,
      currency: totalsByCurrency.length === 1 ? totalsByCurrency[0]!.currency : null,
      isForeignCurrency: totalsByCurrency.length > 1,
      hasMissingValue: false,
      waterline: null,
      amounts: totalsByCurrency.map((item) => ({
        label: `可见小计 (${item.currency})`,
        amount: item.amount,
        currency: item.currency,
        emphasis: 'primary',
      })),
      locks: [],
      badges: [
        { label: `折叠 ${remainingCount} 笔`, tone: 'info' },
        ...(maskedCount > 0 ? [{ label: `含 ${maskedCount} 笔已脱敏`, tone: 'neutral' as const }] : []),
      ],
      details: [
        { label: '同类总笔数', value: String(bucket.dbTotalCount) },
        { label: '已展示代表节点', value: String(shownCount) },
        { label: '剩余待展开', value: String(remainingCount) },
      ],
      collapsed: {
        groupKey: bucket.groupKey,
        collapsedKind: bucket.collapsedKind,
        totalCount: bucket.dbTotalCount,
        shownCount,
        remainingCount,
        maskedCount,
        totalsByCurrency,
      },
    })

    collapsedEdges.push({
      id: `e:collapsed:${bucket.parentAnchorNodeId}:${cardId}`,
      source: bucket.parentAnchorNodeId,
      target: cardId,
      relation: 'collapsed_group_summary',
      label: `其余 ${remainingCount} 笔`,
      style: 'dashed',
      dimension: KIND_DIMENSION[bucket.collapsedKind],
      masked: false,
    })
  }

  let keptNodes = [...state.allNodes.values()].filter((n) => !hiddenNodeIds.has(n.id))
  keptNodes = [...keptNodes, ...collapsedCards]

  let truncated = state.summary.truncated
  let truncationReason = state.summary.truncationReason
  if (keptNodes.length > maxNodes) {
    const anchor = keptNodes.find((n) => n.isAnchor)
    const cards = keptNodes.filter((n) => n.kind === 'collapsed_group')
    const others = keptNodes.filter((n) => !n.isAnchor && n.kind !== 'collapsed_group')
    const budget = Math.max(0, maxNodes - (anchor ? 1 : 0) - cards.length)
    keptNodes = [...(anchor ? [anchor] : []), ...others.slice(0, budget), ...cards]
    truncated = true
    truncationReason = `链路关联节点超出单次展示上限（${maxNodes} 节点），已按锚点邻近优先有界截断`
  }

  const keptIds = new Set(keptNodes.map((n) => n.id))
  const keptEdges = [
    ...state.allEdges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target)),
    ...collapsedEdges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target)),
  ]

  const anchorNode = state.allNodes.get(state.anchorNodeId)!
  return {
    anchor: {
      anchorType: anchorNode.kind as LineageAnchorType,
      anchorId: anchorNode.entityId ?? '',
      nodeId: anchorNode.id,
      code: anchorNode.code,
      title: anchorNode.title,
    },
    scopeMode: state.scopeMode,
    hasMaskedNodes: state.hasMaskedNodes,
    nodes: keptNodes,
    edges: keptEdges,
    summary: {
      ...state.summary,
      returnedNodes: keptNodes.length,
      collapsedNodeCount,
      truncated,
      truncationReason,
    },
  }
}

// =========================================================================
// DB-Side Stable Count + Offset/Limit Pagination (Issue 6)
// =========================================================================

async function collectDbScopedIdsForGroupPage(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  anchorType: LineageAnchorType,
  anchorId: string,
  targetKind: LineageEntityKind,
): Promise<{ totalCount: number; pageIds: string[] } | null> {
  const execAlive = caps.execHasDeletedAt ? ' AND deleted_at IS NULL' : ''
  const costAlive = caps.otherCostCols.has('deleted_at') ? ' AND deleted_at IS NULL' : ''
  const amountAlive = caps.amountItemHasDeletedAt ? ' AND deleted_at IS NULL' : ''

  // Direct high-cardinality SQL paths (no 400 cap!)
  if (anchorType === 'deal' && targetKind === 'execution') {
    const cRows = (
      await pool.query<{ id: string }>(`SELECT id FROM legal_contracts WHERE deal_id = $1`, [anchorId])
    ).rows
    const cIds = cRows.map((r) => r.id)
    if (cIds.length) {
      const ph = cIds.map((_, i) => `$${i + 2}`).join(', ')
      const cnt = Number(
        (
          await pool.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM executions
             WHERE (deal_id = $1 OR purchase_contract_id IN (${ph}) OR sale_contract_id IN (${ph}))${execAlive}`,
            [anchorId, ...cIds],
          )
        ).rows[0]?.cnt ?? 0,
      )
      return { totalCount: cnt, pageIds: [] }
    }
    const cnt = Number(
      (
        await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM executions WHERE deal_id = $1${execAlive}`,
          [anchorId],
        )
      ).rows[0]?.cnt ?? 0,
    )
    return { totalCount: cnt, pageIds: [] }
  }

  if (anchorType === 'contract' && targetKind === 'execution') {
    const cnt = Number(
      (
        await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM executions
           WHERE (purchase_contract_id = $1 OR sale_contract_id = $1)${execAlive}`,
          [anchorId],
        )
      ).rows[0]?.cnt ?? 0,
    )
    return { totalCount: cnt, pageIds: [] }
  }

  if (anchorType === 'deal' && targetKind === 'contract') {
    const cnt = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM legal_contracts WHERE deal_id = $1`, [anchorId])).rows[0]
        ?.cnt ?? 0,
    )
    return { totalCount: cnt, pageIds: [] }
  }

  if (anchorType === 'deal' && targetKind === 'business_cost' && caps.hasOtherCostItems) {
    const cnt = Number(
      (
        await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM other_cost_items WHERE deal_id = $1${costAlive}`,
          [anchorId],
        )
      ).rows[0]?.cnt ?? 0,
    )
    return { totalCount: cnt, pageIds: [] }
  }

  if (anchorType === 'contract' && targetKind === 'contract_amount_item' && caps.hasContractAmountItems) {
    const cnt = Number(
      (
        await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM contract_amount_items WHERE contract_id = $1${amountAlive}`,
          [anchorId],
        )
      ).rows[0]?.cnt ?? 0,
    )
    return { totalCount: cnt, pageIds: [] }
  }

  if (anchorType === 'statement' && targetKind === 'execution' && caps.hasArApStatements) {
    const cnt = Number(
      (
        await pool.query<{ cnt: string }>(
          `SELECT COUNT(DISTINCT source_id)::text AS cnt
           FROM ar_ap_statement_lines
           WHERE statement_id = $1 AND is_active_head = true AND source_type IN ('execution_sale', 'execution_purchase')`,
          [anchorId],
        )
      ).rows[0]?.cnt ?? 0,
    )
    return { totalCount: cnt, pageIds: [] }
  }

  if (anchorType === 'statement' && targetKind === 'invoice' && caps.hasArApInvoices) {
    const cnt = Number(
      (
        await pool.query<{ cnt: string }>(
          `SELECT COUNT(DISTINCT invoice_id)::text AS cnt
           FROM ar_ap_invoice_allocations
           WHERE statement_id = $1 AND is_active = true`,
          [anchorId],
        )
      ).rows[0]?.cnt ?? 0,
    )
    return { totalCount: cnt, pageIds: [] }
  }

  if (anchorType === 'invoice' && targetKind === 'payment' && caps.hasArApPayments) {
    const cnt = Number(
      (
        await pool.query<{ cnt: string }>(
          `SELECT COUNT(DISTINCT payment_id)::text AS cnt
           FROM ar_ap_payment_allocations
           WHERE invoice_id = $1 AND is_active = true`,
          [anchorId],
        )
      ).rows[0]?.cnt ?? 0,
    )
    return { totalCount: cnt, pageIds: [] }
  }

  return null
}

async function fetchDirectSqlGroupPage(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  actor: RicherActor,
  anchorType: LineageAnchorType,
  anchorId: string,
  targetKind: LineageEntityKind,
  offset: number,
  limit: number,
  preloadedAnchor?: PreloadedAnchorRow,
): Promise<LineageGroupPageDto | null> {
  const execAlive = caps.execHasDeletedAt ? ' AND deleted_at IS NULL' : ''
  const costAlive = caps.otherCostCols.has('deleted_at') ? ' AND deleted_at IS NULL' : ''
  const amountAlive = caps.amountItemHasDeletedAt ? ' AND deleted_at IS NULL' : ''

  const countProbe = await collectDbScopedIdsForGroupPage(pool, caps, anchorType, anchorId, targetKind)
  if (!countProbe) return null

  const totalCount = countProbe.totalCount
  const groupKey = `${targetKind}:all`
  if (totalCount === 0 || offset >= totalCount) {
    return { groupKey, offset, limit, totalCount, remainingCount: 0, nodes: [], edges: [] }
  }

  // Build minimal bundle containing ONLY anchor + current page slice rows!
  const bundle = emptyBundle()
  const pageRawIds: string[] = []

  // Seed anchor row (reuse preloaded anchor row from auth guard when present)
  if (preloadedAnchor && preloadedAnchor.anchorType === anchorType && preloadedAnchor.row.id === anchorId) {
    if (preloadedAnchor.anchorType === 'deal') bundle.deals.set(preloadedAnchor.row.id, preloadedAnchor.row)
    else if (preloadedAnchor.anchorType === 'contract') bundle.contracts.set(preloadedAnchor.row.id, preloadedAnchor.row)
    else if (preloadedAnchor.anchorType === 'statement') bundle.statements.set(preloadedAnchor.row.id, preloadedAnchor.row)
    else if (preloadedAnchor.anchorType === 'invoice') bundle.invoices.set(preloadedAnchor.row.id, preloadedAnchor.row)
  } else if (anchorType === 'deal') {
    const rows = (await pool.query<DealRow>(`${dealSelectSql(caps.dealCols)} WHERE id = $1`, [anchorId])).rows
    for (const r of rows) bundle.deals.set(r.id, r)
  } else if (anchorType === 'contract') {
    const rows = (await pool.query<ContractRow>(`${contractSelectSql(caps.contractCols)} WHERE id = $1`, [anchorId])).rows
    for (const r of rows) bundle.contracts.set(r.id, r)
  } else if (anchorType === 'statement' && caps.hasArApStatements) {
    const rows = (
      await pool.query<StatementRow>(
        `SELECT id, code, direction, own_entity_id, party_id, currency, period_start, period_end, due_date,
                status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id
         FROM ar_ap_statements WHERE id = $1`,
        [anchorId],
      )
    ).rows
    for (const r of rows) bundle.statements.set(r.id, r)
  } else if (anchorType === 'invoice' && caps.hasArApInvoices) {
    const rows = (
      await pool.query<InvoiceRow>(
        `SELECT id, code, direction, invoice_nature, original_invoice_id, invoice_kind, invoice_code, invoice_number,
                issue_date, due_date, own_entity_id, party_id, currency, tax_exclusive_amount, tax_amount, tax_rate,
                total_amount, allocated_amount, settled_amount, status, source_channel, pacta_submission_id, created_by_auth_user_id
         FROM ar_ap_invoices WHERE id = $1`,
        [anchorId],
      )
    ).rows
    for (const r of rows) bundle.invoices.set(r.id, r)
  }

  // Fetch exact page slice via SQL ORDER BY + LIMIT/OFFSET (NO 400 cap!)
  if (anchorType === 'deal' && targetKind === 'execution') {
    const cRows = (await pool.query<{ id: string }>(`SELECT id FROM legal_contracts WHERE deal_id = $1`, [anchorId])).rows
    const cIds = cRows.map((r) => r.id)
    let rows: ExecutionRow[]
    if (cIds.length) {
      const ph = cIds.map((_, i) => `$${i + 2}`).join(', ')
      const limitIdx = cIds.length + 2
      const offsetIdx = cIds.length + 3
      rows = (
        await pool.query<ExecutionRow>(
          `${executionSelectSql(caps.execCols)}
           WHERE (deal_id = $1 OR purchase_contract_id IN (${ph}) OR sale_contract_id IN (${ph}))${execAlive}
           ORDER BY execution_date DESC, id ASC
           LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
          [anchorId, ...cIds, limit, offset],
        )
      ).rows
    } else {
      rows = (
        await pool.query<ExecutionRow>(
          `${executionSelectSql(caps.execCols)}
           WHERE deal_id = $1${execAlive}
           ORDER BY execution_date DESC, id ASC
           LIMIT $2 OFFSET $3`,
          [anchorId, limit, offset],
        )
      ).rows
    }
    for (const r of rows) {
      bundle.executions.set(r.id, r)
      pageRawIds.push(r.id)
    }
    const relContractIds = uniq([
      ...rows.map((r) => r.purchase_contract_id),
      ...rows.map((r) => r.sale_contract_id),
    ])
    if (relContractIds.length) {
      const cList = await queryIn<ContractRow>(
        pool,
        `${contractSelectSql(caps.contractCols)} WHERE id = ANY($1::text[])`,
        relContractIds,
      )
      for (const c of cList) bundle.contracts.set(c.id, c)
    }
  } else if (anchorType === 'contract' && targetKind === 'execution') {
    const rows = (
      await pool.query<ExecutionRow>(
        `${executionSelectSql(caps.execCols)}
         WHERE (purchase_contract_id = $1 OR sale_contract_id = $1)${execAlive}
         ORDER BY execution_date DESC, id ASC
         LIMIT $2 OFFSET $3`,
        [anchorId, limit, offset],
      )
    ).rows
    for (const r of rows) {
      bundle.executions.set(r.id, r)
      pageRawIds.push(r.id)
    }
    const relDealIds = uniq(rows.map((r) => r.deal_id))
    if (relDealIds.length) {
      const dList = await queryIn<DealRow>(pool, `${dealSelectSql(caps.dealCols)} WHERE id = ANY($1::text[])`, relDealIds)
      for (const d of dList) bundle.deals.set(d.id, d)
    }
  } else if (anchorType === 'deal' && targetKind === 'contract') {
    const rows = (
      await pool.query<ContractRow>(
        `${contractSelectSql(caps.contractCols)}
         WHERE deal_id = $1
         ORDER BY contract_number ASC, id ASC
         LIMIT $2 OFFSET $3`,
        [anchorId, limit, offset],
      )
    ).rows
    for (const r of rows) {
      bundle.contracts.set(r.id, r)
      pageRawIds.push(r.id)
    }
  } else if (anchorType === 'deal' && targetKind === 'business_cost') {
    const rows = (
      await pool.query<OtherCostRow>(
        `${otherCostSelectSql(caps.otherCostCols)}
         WHERE deal_id = $1${costAlive}
         ORDER BY id ASC
         LIMIT $2 OFFSET $3`,
        [anchorId, limit, offset],
      )
    ).rows
    for (const r of rows) {
      bundle.otherCosts.set(r.id, r)
      pageRawIds.push(r.id)
    }
    if (pageRawIds.length && caps.hasOtherCostEntries) {
      const ents = await queryIn<OtherCostEntryRow>(
        pool,
        `${otherCostEntrySelectSql(caps.otherCostEntryCols)} WHERE cost_item_id = ANY($1::text[]) ORDER BY occurred_on ASC, created_at ASC`,
        pageRawIds,
      )
      for (const e of ents) {
        const list = bundle.otherCostEntriesByItem.get(e.cost_item_id) ?? []
        list.push(e)
        bundle.otherCostEntriesByItem.set(e.cost_item_id, list)
      }
    }
  } else if (anchorType === 'contract' && targetKind === 'contract_amount_item') {
    const rows = (
      await pool.query<ContractAmountItemRow>(
        `SELECT id, contract_id, execution_id, amount_type, financial_effect, amount, currency, occurred_on, status, reason, created_by_auth_user_id
         FROM contract_amount_items
         WHERE contract_id = $1${amountAlive}
         ORDER BY occurred_on DESC, id ASC
         LIMIT $2 OFFSET $3`,
        [anchorId, limit, offset],
      )
    ).rows
    for (const r of rows) {
      bundle.amountItems.set(r.id, r)
      pageRawIds.push(r.id)
    }
  } else if (anchorType === 'statement' && targetKind === 'execution') {
    const lineRows = (
      await pool.query<StatementLineRow>(
        `SELECT sl.id, sl.statement_id, sl.revision_number, sl.is_active_head, sl.source_type, sl.source_id,
                sl.legal_contract_id, sl.deal_id, sl.system_estimated_amount, sl.adjustment_amount, sl.confirmed_line_amount
         FROM ar_ap_statement_lines sl
         LEFT JOIN executions e ON e.id = sl.source_id
         WHERE sl.statement_id = $1 AND sl.is_active_head = true AND sl.source_type IN ('execution_sale', 'execution_purchase')
         ORDER BY e.execution_date DESC, sl.source_id ASC, sl.id ASC
         LIMIT $2 OFFSET $3`,
        [anchorId, limit, offset],
      )
    ).rows
    bundle.statementLines = lineRows
    const eIds = uniq(lineRows.map((l) => l.source_id))
    if (eIds.length) {
      const execRows = await queryIn<ExecutionRow>(
        pool,
        `${executionSelectSql(caps.execCols)} WHERE id = ANY($1::text[])${execAlive}`,
        eIds,
      )
      for (const e of execRows) {
        bundle.executions.set(e.id, e)
        pageRawIds.push(e.id)
      }
      const cIds = uniq([...execRows.map((e) => e.sale_contract_id), ...execRows.map((e) => e.purchase_contract_id)])
      if (cIds.length) {
        const cRows = await queryIn<ContractRow>(pool, `${contractSelectSql(caps.contractCols)} WHERE id = ANY($1::text[])`, cIds)
        for (const c of cRows) bundle.contracts.set(c.id, c)
      }
      const dIds = uniq(execRows.map((e) => e.deal_id))
      if (dIds.length) {
        const dRows = await queryIn<DealRow>(pool, `${dealSelectSql(caps.dealCols)} WHERE id = ANY($1::text[])`, dIds)
        for (const d of dRows) bundle.deals.set(d.id, d)
      }
    }
  } else if (anchorType === 'statement' && targetKind === 'invoice') {
    const allocRows = (
      await pool.query<InvoiceAllocRow>(
        `SELECT id, invoice_id, allocation_mode, statement_id, statement_line_id, source_type, source_id,
                legal_contract_id, allocated_amount, is_active
         FROM ar_ap_invoice_allocations
         WHERE statement_id = $1 AND is_active = true
         ORDER BY id ASC
         LIMIT $2 OFFSET $3`,
        [anchorId, limit, offset],
      )
    ).rows
    bundle.invoiceAllocs = allocRows
    const iIds = uniq(allocRows.map((a) => a.invoice_id))
    if (iIds.length) {
      const invRows = await queryIn<InvoiceRow>(
        pool,
        `SELECT id, code, direction, invoice_nature, original_invoice_id, invoice_kind, invoice_code, invoice_number,
                issue_date, due_date, own_entity_id, party_id, currency, tax_exclusive_amount, tax_amount, tax_rate,
                total_amount, allocated_amount, settled_amount, status, source_channel, pacta_submission_id, created_by_auth_user_id
         FROM ar_ap_invoices WHERE id = ANY($1::text[])`,
        iIds,
      )
      for (const inv of invRows) {
        bundle.invoices.set(inv.id, inv)
        pageRawIds.push(inv.id)
      }
    }
  } else if (anchorType === 'invoice' && targetKind === 'payment') {
    const allocRows = (
      await pool.query<PaymentAllocRow>(
        `SELECT id, payment_id, target_kind, entry_kind, invoice_id, statement_id, source_type, source_id,
                target_payment_id, allocated_amount, effective_date, is_active
         FROM ar_ap_payment_allocations
         WHERE invoice_id = $1 AND is_active = true
         ORDER BY effective_date DESC, id ASC
         LIMIT $2 OFFSET $3`,
        [anchorId, limit, offset],
      )
    ).rows
    bundle.paymentAllocs = allocRows
    const pIds = uniq(allocRows.map((a) => a.payment_id))
    if (pIds.length) {
      const payRows = await queryIn<PaymentRow>(
        pool,
        `SELECT id, code, direction, payment_kind, original_payment_id, payment_date, own_entity_id, party_id,
                currency, total_amount, allocated_amount, refunded_amount, prelinked_contract_id, payment_method,
                bank_reference, status, created_by_auth_user_id
         FROM ar_ap_payments WHERE id = ANY($1::text[])`,
        pIds,
      )
      for (const pay of payRows) {
        bundle.payments.set(pay.id, pay)
        pageRawIds.push(pay.id)
      }
    }
  }

  // Hydrate ONLY metadata for this small page slice (latest snapshots, locks, names)
  await hydrateBundleMetadata(pool, caps, bundle)

  // Complete ownership audit for ONLY the entities in this page + anchor (NO LIMIT 400!)
  const audit = await evaluateCompleteContainerOwnership(
    pool,
    caps,
    actor,
    {
      dealIds: [...bundle.deals.keys()],
      contractIds: [...bundle.contracts.keys()],
      executionIds: [...bundle.executions.keys()],
      costIds: [...bundle.otherCosts.keys()],
      amountItemIds: [...bundle.amountItems.keys()],
      statementIds: [...bundle.statements.keys()],
      invoiceIds: [...bundle.invoices.keys()],
      paymentIds: [...bundle.payments.keys()],
    },
    bundle.aliases,
  )

  const ctx = createBuildContext(bundle, audit, actor, anchorType, anchorId)
  const allNodes = new Map<string, LineageNodeDto>()

  for (const d of bundle.deals.values()) {
    const n = buildDealNode(ctx, d)
    allNodes.set(n.id, n)
  }
  for (const c of bundle.contracts.values()) {
    const n = buildContractNode(ctx, c)
    allNodes.set(n.id, n)
  }
  for (const e of bundle.executions.values()) {
    const n = buildExecutionNode(ctx, e)
    allNodes.set(n.id, n)
  }
  for (const c of bundle.otherCosts.values()) {
    const n = buildBusinessCostNode(ctx, c)
    allNodes.set(n.id, n)
  }
  for (const a of bundle.amountItems.values()) {
    const n = buildAmountItemNode(ctx, a)
    allNodes.set(n.id, n)
  }
  for (const s of bundle.statements.values()) {
    const n = buildStatementNode(ctx, s)
    allNodes.set(n.id, n)
  }
  for (const i of bundle.invoices.values()) {
    const n = buildInvoiceNode(ctx, i)
    allNodes.set(n.id, n)
  }
  for (const p of bundle.payments.values()) {
    const n = buildPaymentNode(ctx, p)
    allNodes.set(n.id, n)
  }

  const allEdges = buildEdgesForNodes(ctx, allNodes)
  const pagePubIds = pageRawIds.map((rawId) => {
    const isMasked =
      targetKind === 'deal'
        ? (audit.deals.get(rawId) ?? 'masked') === 'masked'
        : targetKind === 'contract'
          ? (audit.contracts.get(rawId) ?? 'masked') === 'masked'
          : targetKind === 'execution'
            ? (audit.executions.get(rawId) ?? 'masked') === 'masked'
            : targetKind === 'business_cost'
              ? (audit.otherCosts.get(rawId)?.visibility ?? 'masked') === 'masked'
              : targetKind === 'contract_amount_item'
                ? (audit.amountItems.get(rawId) ?? 'masked') === 'masked'
                : targetKind === 'statement'
                  ? (audit.statements.get(rawId)?.visibility ?? 'masked') === 'masked'
                  : targetKind === 'invoice'
                    ? (audit.invoices.get(rawId)?.visibility ?? 'masked') === 'masked'
                    : (audit.payments.get(rawId)?.visibility ?? 'masked') === 'masked'
    return ctx.opaqueId(targetKind, rawId, isMasked)
  })
  const pagePubIdSet = new Set(pagePubIds)
  const pageNodes = pagePubIds
    .map((pid) => allNodes.get(pid))
    .filter((n): n is LineageNodeDto => Boolean(n))
  const pageEdges = allEdges.filter((e) => pagePubIdSet.has(e.source) || pagePubIdSet.has(e.target))
  const remainingCount = Math.max(0, totalCount - (offset + pageNodes.length))

  return {
    groupKey,
    offset,
    limit,
    totalCount,
    remainingCount,
    nodes: pageNodes,
    edges: pageEdges,
  }
}

// =========================================================================
// Public Entrypoints
// =========================================================================

async function buildAuditedFullGraph(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  actor: RicherActor,
  anchorType: LineageAnchorType,
  anchorId: string,
  preloadedAnchor: PreloadedAnchorRow,
  anchorAudit: CompleteOwnershipAudit | null,
): Promise<FullGraphState> {
  // Step 2: Bounded neighborhood fetch + latest snapshots (1 row/exec) + legacy aliases
  const bundle = await fetchBoundedNeighborhood(pool, caps, anchorType, anchorId, preloadedAnchor)

  const totalEntities =
    bundle.deals.size +
    bundle.contracts.size +
    bundle.executions.size +
    bundle.otherCosts.size +
    bundle.amountItems.size +
    bundle.statements.size +
    bundle.invoices.size +
    bundle.payments.size

  // Step 3 (Issue 2): Complete DB-wide ownership & masking audit WITHOUT LIMIT 400!
  // Reuse the pre-expansion anchor audit directly when the neighborhood only contains the anchor itself.
  const audit =
    anchorAudit && totalEntities === 1
      ? anchorAudit
      : await evaluateCompleteContainerOwnership(
          pool,
          caps,
          actor,
          {
            dealIds: [...bundle.deals.keys()],
            contractIds: [...bundle.contracts.keys()],
            executionIds: [...bundle.executions.keys()],
            costIds: [...bundle.otherCosts.keys()],
            amountItemIds: [...bundle.amountItems.keys()],
            statementIds: [...bundle.statements.keys()],
            invoiceIds: [...bundle.invoices.keys()],
            paymentIds: [...bundle.payments.keys()],
          },
          bundle.aliases,
        )

  return buildFullGraph(bundle, audit, actor, anchorType, anchorId)
}

export async function queryRicherTradeLineage(
  pool: LineageQueryable,
  actor: RicherActor,
  params: {
    anchorType: string
    anchorId: string
    maxNodes?: number
  },
): Promise<TradeLineageGraphDto> {
  const { anchorType, anchorId } = normalizeLineageAnchorParams(params.anchorType, params.anchorId)

  const requestedMax = Number.isFinite(params.maxNodes) ? Math.floor(params.maxNodes!) : DEFAULT_MAX_NODES
  const maxNodes = Math.max(10, Math.min(HARD_MAX_NODES, requestedMax))

  const caps = await detectSchemaCapabilities(pool)
  // Step 1 (Issue 2): Early authorization check BEFORE expanding full graph!
  const { anchorRow, anchorAudit } = await assertAnchorVisibleBeforeExpand(pool, caps, actor, anchorType, anchorId)

  const state = await buildAuditedFullGraph(pool, caps, actor, anchorType, anchorId, anchorRow, anchorAudit)
  return applyCollapseAndCap(state, maxNodes)
}

export async function queryRicherTradeLineageGroupPage(
  pool: LineageQueryable,
  actor: RicherActor,
  params: {
    anchorType: string
    anchorId: string
    groupKey: string
    offset?: number
    limit?: number
  },
): Promise<LineageGroupPageDto> {
  const { anchorType, anchorId } = normalizeLineageAnchorParams(params.anchorType, params.anchorId)
  const groupKey = params.groupKey.trim()
  if (!groupKey) throw new HttpError(400, 'anchorId 与 groupKey 不能为空')

  const offset = Math.max(0, Number.isFinite(params.offset) ? Math.floor(params.offset!) : DEFAULT_GROUP_VISIBLE_LIMIT)
  const limit = Math.max(
    1,
    Math.min(MAX_GROUP_PAGE_LIMIT, Number.isFinite(params.limit) ? Math.floor(params.limit!) : DEFAULT_GROUP_PAGE_LIMIT),
  )

  const caps = await detectSchemaCapabilities(pool)
  // Step 1 (Issue 2): Early authorization check BEFORE any expansion!
  const { anchorRow, anchorAudit } = await assertAnchorVisibleBeforeExpand(pool, caps, actor, anchorType, anchorId)

  // Step 2 (Issue 6): DB-side stable count + LIMIT/OFFSET slice (no full graph rebuild, supports >400 items!)
  const match = /^([a-z_]+):all$/.exec(groupKey)
  const targetKind = match?.[1] as LineageEntityKind | undefined
  if (targetKind && VALID_LINEAGE_ANCHOR_TYPES.has(targetKind)) {
    const directPage = await fetchDirectSqlGroupPage(
      pool,
      caps,
      actor,
      anchorType,
      anchorId,
      targetKind,
      offset,
      limit,
      anchorRow,
    )
    if (directPage) return directPage
  }

  // Fallback for multi-hop indirect group keys (reuses shared audited full-graph builder & preloaded anchor)
  const state = await buildAuditedFullGraph(pool, caps, actor, anchorType, anchorId, anchorRow, anchorAudit)
  const bucket = state.collapsedBuckets.get(groupKey)
  if (!bucket) {
    return { groupKey, offset, limit, totalCount: 0, remainingCount: 0, nodes: [], edges: [] }
  }
  const pageIds = bucket.sortedNodeIds.slice(offset, offset + limit)
  const pageIdSet = new Set(pageIds)
  const pageNodes = pageIds
    .map((id) => state.allNodes.get(id))
    .filter((n): n is LineageNodeDto => Boolean(n))
  const pageEdges = state.allEdges.filter((e) => pageIdSet.has(e.source) || pageIdSet.has(e.target))
  const remainingCount = Math.max(0, bucket.dbTotalCount - (offset + pageNodes.length))

  return {
    groupKey,
    offset,
    limit,
    totalCount: bucket.dbTotalCount,
    remainingCount,
    nodes: pageNodes,
    edges: pageEdges,
  }
}
