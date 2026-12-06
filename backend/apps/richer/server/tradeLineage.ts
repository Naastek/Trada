import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  safeCoreTableColumns,
  safeCoreTableExists,
  toDateOnly,
} from '@trada/core-db/folio-read'
import { isCompanyContractOnlyBusinessCost } from '@trada/core-db/richer-finance'
import {
  parseMoney,
  roundToMoney,
  ZERO_DEC,
} from './arApLedgerMath.js'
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
    collapsedKind: Exclude<LineageNodeKind, 'collapsed_group'>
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

type ExecutionRow = QueryResultRow & {
  id: string
  deal_id: string | null
  purchase_contract_id: string | null
  sale_contract_id: string | null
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
  contract_id: string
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

function nodeIdOf(kind: Exclude<LineageNodeKind, 'collapsed_group'>, id: string): string {
  return `${kind}:${id}`
}

function toMoneyStr(value: ReturnType<typeof parseMoney>): string {
  return roundToMoney(value).toString(2)
}

function safeMoneyStr(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null
  return toMoneyStr(parseMoney(String(value)))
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


async function queryIn<T extends QueryResultRow>(
  pool: LineageQueryable,
  sqlTemplate: string,
  values: readonly string[],
): Promise<T[]> {
  if (!values.length) return []
  const placeholders = values.map((_, i) => `$${i + 1}`).join(', ')
  const sql = sqlTemplate.replaceAll('= ANY($1::text[])', `IN (${placeholders})`)
  return (await pool.query<T>(sql, [...values])).rows
}

function uniq(values: Iterable<string | null | undefined>): string[] {
  const set = new Set<string>()
  for (const v of values) {
    if (v && v.trim()) set.add(v.trim())
  }
  return [...set]
}

interface SchemaCapabilities {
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
  hasProfitSnapshots: boolean
  hasVerifiedProfit: boolean
  hasArApStatements: boolean
  hasArApInvoices: boolean
  hasArApPayments: boolean
  hasContractLinks: boolean
  hasFolioSupplyLinks: boolean
  hasPactaProjections: boolean
  hasPactaSubmissions: boolean
}

async function detectSchemaCapabilities(pool: LineageQueryable): Promise<SchemaCapabilities> {
  const [
    otherCostCols,
    otherCostEntryCols,
    hasOtherCostOrderAllocs,
    hasOtherCostLedger,
    hasOtherCostContracts,
    amountItemCols,
    execCols,
    contractCols,
    hasProfitSnapshots,
    hasVerifiedProfit,
    hasArApStatements,
    hasArApInvoices,
    hasArApPayments,
    hasContractLinks,
    hasFolioSupplyLinks,
    hasPactaProjections,
    hasPactaSubmissions,
  ] = await Promise.all([
    safeCoreTableColumns(pool, 'public', 'other_cost_items'),
    safeCoreTableColumns(pool, 'public', 'other_cost_entries'),
    safeCoreTableExists(pool, 'public', 'other_cost_order_allocations'),
    safeCoreTableExists(pool, 'public', 'other_cost_allocation_ledger'),
    safeCoreTableExists(pool, 'public', 'other_cost_contracts'),
    safeCoreTableColumns(pool, 'public', 'contract_amount_items'),
    safeCoreTableColumns(pool, 'public', 'executions'),
    safeCoreTableColumns(pool, 'public', 'legal_contracts'),
    safeCoreTableExists(pool, 'public', 'profit_snapshots'),
    safeCoreTableExists(pool, 'public', 'verified_profit_declarations'),
    safeCoreTableExists(pool, 'public', 'ar_ap_statements'),
    safeCoreTableExists(pool, 'public', 'ar_ap_invoices'),
    safeCoreTableExists(pool, 'public', 'ar_ap_payments'),
    safeCoreTableExists(pool, 'public', 'contract_links'),
    safeCoreTableExists(pool, 'folio', 'contract_supply_links'),
    safeCoreTableExists(pool, 'pacta', 'order_finance_status_projections'),
    safeCoreTableExists(pool, 'pacta', 'invoice_submissions'),
  ])

  return {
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
    hasProfitSnapshots,
    hasVerifiedProfit,
    hasArApStatements,
    hasArApInvoices,
    hasArApPayments,
    hasContractLinks,
    hasFolioSupplyLinks,
    hasPactaProjections,
    hasPactaSubmissions,
  }
}

interface RawLineageBundle {
  deals: Map<string, DealRow>
  contracts: Map<string, ContractRow>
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
  verifiedProfitDeals: Set<string> // `${dealId}:${YYYY-MM}`
  ownEntityNames: Map<string, string>
  partyNames: Map<string, string>
}

function emptyBundle(): RawLineageBundle {
  return {
    deals: new Map(),
    contracts: new Map(),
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
    verifiedProfitDeals: new Set(),
    ownEntityNames: new Map(),
    partyNames: new Map(),
  }
}

function contractSelectSql(cols: Set<string>): string {
  const col = (name: string, fallback = 'NULL::text') => (cols.has(name) ? name : `${fallback} AS ${name}`)
  return `
    SELECT id, deal_id, direction,
      ${col('document_nature')},
      ${col('contract_structure')},
      ${col('parent_contract_id')},
      ${col('addendum_mode')},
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

async function fetchBoundedNeighborhood(
  pool: LineageQueryable,
  caps: SchemaCapabilities,
  anchorType: LineageAnchorType,
  anchorId: string,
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

  const loadDealsByIds = async (ids: string[]) => {
    const missing = ids.filter((id) => id && !bundle.deals.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const dealCols = await safeCoreTableColumns(pool, 'public', 'trade_deals')
    const hasName = dealCols.has('name')
    const hasTradeType = dealCols.has('trade_type')
    const hasCommitted = dealCols.has('committed_quantity')
    const hasStart = dealCols.has('execution_start_date')
    const hasEnd = dealCols.has('execution_end_date')
    const hasCurr = dealCols.has('currency')
    const rows = await queryIn<DealRow>(pool, `SELECT id, code,
          ${hasName ? 'name' : 'NULL::text AS name'},
          ${hasTradeType ? 'trade_type' : 'NULL::text AS trade_type'},
          owner_auth_user_id,
          ${hasCurr ? 'currency' : 'NULL::text AS currency'},
          status,
          ${hasCommitted ? 'committed_quantity' : 'NULL::numeric AS committed_quantity'},
          ${hasStart ? 'execution_start_date' : 'NULL::date AS execution_start_date'},
          ${hasEnd ? 'execution_end_date' : 'NULL::date AS execution_end_date'}
         FROM trade_deals WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, missing)
    for (const r of rows) {
      bundle.deals.set(r.id, r)
      dealIds.add(r.id)
    }
  }

  const loadContractsByIds = async (ids: string[]) => {
    const missing = ids.filter((id) => id && !bundle.contracts.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<ContractRow>(pool, `${contractSelectSql(caps.contractCols)} WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, missing)
    for (const r of rows) {
      bundle.contracts.set(r.id, r)
      contractIds.add(r.id)
      if (r.deal_id) dealIds.add(r.deal_id)
    }
  }

  const loadExecutionsByIds = async (ids: string[]) => {
    const missing = ids.filter((id) => id && !bundle.executions.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<ExecutionRow>(pool, `${executionSelectSql(caps.execCols)} WHERE id = ANY($1::text[])${execAlive} LIMIT ${HARD_FETCH_LIMIT}`, missing)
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
    const missing = ids.filter((id) => id && !bundle.otherCosts.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<OtherCostRow>(pool, `${otherCostSelectSql(caps.otherCostCols)} WHERE id = ANY($1::text[])${costAlive} LIMIT ${HARD_FETCH_LIMIT}`, missing)
    for (const r of rows) {
      bundle.otherCosts.set(r.id, r)
      costIds.add(r.id)
      if (r.deal_id) dealIds.add(r.deal_id)
      if (r.contract_id) contractIds.add(r.contract_id)
    }
  }

  const loadAmountItemsByIds = async (ids: string[]) => {
    if (!caps.hasContractAmountItems) return
    const missing = ids.filter((id) => id && !bundle.amountItems.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<ContractAmountItemRow>(pool, `SELECT id, contract_id, execution_id, amount_type, financial_effect, amount, currency, occurred_on, status, reason, created_by_auth_user_id
         FROM contract_amount_items WHERE id = ANY($1::text[])${amountAlive} LIMIT ${HARD_FETCH_LIMIT}`, missing)
    for (const r of rows) {
      bundle.amountItems.set(r.id, r)
      amountItemIds.add(r.id)
      contractIds.add(r.contract_id)
      if (r.execution_id) executionIds.add(r.execution_id)
    }
  }

  const loadStatementsByIds = async (ids: string[]) => {
    if (!caps.hasArApStatements) return
    const missing = ids.filter((id) => id && !bundle.statements.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<StatementRow>(pool, `SELECT id, code, direction, own_entity_id, party_id, currency, period_start, period_end, due_date,
                status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id
         FROM ar_ap_statements WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, missing)
    for (const r of rows) {
      bundle.statements.set(r.id, r)
      statementIds.add(r.id)
    }
  }

  const loadInvoicesByIds = async (ids: string[]) => {
    if (!caps.hasArApInvoices) return
    const missing = ids.filter((id) => id && !bundle.invoices.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<InvoiceRow>(pool, `SELECT id, code, direction, invoice_nature, original_invoice_id, invoice_kind, invoice_code, invoice_number,
                issue_date, due_date, own_entity_id, party_id, currency, tax_exclusive_amount, tax_amount, tax_rate,
                total_amount, allocated_amount, settled_amount, status, source_channel, pacta_submission_id, created_by_auth_user_id
         FROM ar_ap_invoices WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, missing)
    for (const r of rows) {
      bundle.invoices.set(r.id, r)
      invoiceIds.add(r.id)
    }
  }

  const loadPaymentsByIds = async (ids: string[]) => {
    if (!caps.hasArApPayments) return
    const missing = ids.filter((id) => id && !bundle.payments.has(id)).slice(0, HARD_FETCH_LIMIT)
    if (!missing.length) return
    const rows = await queryIn<PaymentRow>(pool, `SELECT id, code, direction, payment_kind, original_payment_id, payment_date, own_entity_id, party_id,
                currency, total_amount, allocated_amount, refunded_amount, prelinked_contract_id, payment_method,
                bank_reference, status, created_by_auth_user_id
         FROM ar_ap_payments WHERE id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, missing)
    for (const r of rows) {
      bundle.payments.set(r.id, r)
      paymentIds.add(r.id)
      if (r.prelinked_contract_id) contractIds.add(r.prelinked_contract_id)
    }
  }

  // =========================================================================
  // Layer 0: Seed Anchor
  // =========================================================================
  if (anchorType === 'deal') await loadDealsByIds([anchorId])
  else if (anchorType === 'contract') await loadContractsByIds([anchorId])
  else if (anchorType === 'execution') await loadExecutionsByIds([anchorId])
  else if (anchorType === 'business_cost') await loadOtherCostsByIds([anchorId])
  else if (anchorType === 'contract_amount_item') await loadAmountItemsByIds([anchorId])
  else if (anchorType === 'statement') await loadStatementsByIds([anchorId])
  else if (anchorType === 'invoice') await loadInvoicesByIds([anchorId])
  else if (anchorType === 'payment') await loadPaymentsByIds([anchorId])

  // Verify anchor exists
  const anchorExists =
    (anchorType === 'deal' && bundle.deals.has(anchorId)) ||
    (anchorType === 'contract' && bundle.contracts.has(anchorId)) ||
    (anchorType === 'execution' && bundle.executions.has(anchorId)) ||
    (anchorType === 'business_cost' && bundle.otherCosts.has(anchorId)) ||
    (anchorType === 'contract_amount_item' && bundle.amountItems.has(anchorId)) ||
    (anchorType === 'statement' && bundle.statements.has(anchorId)) ||
    (anchorType === 'invoice' && bundle.invoices.has(anchorId)) ||
    (anchorType === 'payment' && bundle.payments.has(anchorId))

  if (!anchorExists) {
    throw new HttpError(404, '目标单据不存在或无权查看')
  }

  // =========================================================================
  // Layer 1: Expand from financial anchor (Payment -> Invoice/Statement -> Sources)
  // =========================================================================
  if (paymentIds.size > 0 && caps.hasArApPayments) {
    const pIds = [...paymentIds]
    // Related refund/original payments
    const relatedPayRows = await queryIn<{ id: string; original_payment_id: string | null }>(pool, `SELECT id, original_payment_id FROM ar_ap_payments
         WHERE original_payment_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, pIds)
    const extraPayIds = uniq([
      ...relatedPayRows.map((r) => r.id),
      ...[...bundle.payments.values()].map((p) => p.original_payment_id),
    ])
    await loadPaymentsByIds(extraPayIds)

    const pAllocs = await queryIn<PaymentAllocRow>(pool, `SELECT id, payment_id, target_kind, entry_kind, invoice_id, statement_id, source_type, source_id,
                target_payment_id, allocated_amount, effective_date, is_active
         FROM ar_ap_payment_allocations
         WHERE is_active = true AND (payment_id = ANY($1::text[]) OR target_payment_id = ANY($1::text[]))
         LIMIT ${HARD_FETCH_LIMIT}`, [...paymentIds])
    for (const a of pAllocs) {
      if (a.invoice_id) invoiceIds.add(a.invoice_id)
      if (a.statement_id) statementIds.add(a.statement_id)
      if (a.target_payment_id) paymentIds.add(a.target_payment_id)
      if (a.payment_id) paymentIds.add(a.payment_id)
      if (a.source_type && a.source_id) {
        if (a.source_type === 'execution_sale' || a.source_type === 'execution_purchase') executionIds.add(a.source_id)
        else if (a.source_type === 'other_cost_item') costIds.add(a.source_id)
        else if (a.source_type === 'contract_amount_item') amountItemIds.add(a.source_id)
      }
    }
    await Promise.all([
      loadPaymentsByIds([...paymentIds]),
      loadInvoicesByIds([...invoiceIds]),
      loadStatementsByIds([...statementIds]),
    ])
  }

  if (invoiceIds.size > 0 && caps.hasArApInvoices) {
    // Blue <-> Red invoice bidirectional lookup (uses idx_ar_ap_invoices_original_invoice)
    const curInvIds = [...invoiceIds]
    const origIds = uniq([...bundle.invoices.values()].map((i) => i.original_invoice_id))
    if (origIds.length) await loadInvoicesByIds(origIds)
    const redRows = await queryIn<{ id: string }>(pool, `SELECT id FROM ar_ap_invoices WHERE original_invoice_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, [...invoiceIds])
    if (redRows.length) await loadInvoicesByIds(redRows.map((r) => r.id))

    const invAllocs = await queryIn<InvoiceAllocRow>(pool, `SELECT id, invoice_id, allocation_mode, statement_id, statement_line_id, source_type, source_id,
                legal_contract_id, allocated_amount, is_active
         FROM ar_ap_invoice_allocations
         WHERE is_active = true AND invoice_id = ANY($1::text[])
         LIMIT ${HARD_FETCH_LIMIT}`, [...invoiceIds])
    for (const a of invAllocs) {
      if (a.statement_id) statementIds.add(a.statement_id)
      if (a.legal_contract_id) contractIds.add(a.legal_contract_id)
      if (a.source_type && a.source_id) {
        if (a.source_type === 'execution_sale' || a.source_type === 'execution_purchase') executionIds.add(a.source_id)
        else if (a.source_type === 'other_cost_item') costIds.add(a.source_id)
        else if (a.source_type === 'contract_amount_item') amountItemIds.add(a.source_id)
      }
    }
    if (curInvIds.length) await loadStatementsByIds([...statementIds])
  }

  if (statementIds.size > 0 && caps.hasArApStatements) {
    const sLines = await queryIn<StatementLineRow>(pool, `SELECT id, statement_id, revision_number, is_active_head, source_type, source_id,
                legal_contract_id, deal_id, system_estimated_amount, adjustment_amount, confirmed_line_amount
         FROM ar_ap_statement_lines
         WHERE statement_id = ANY($1::text[]) AND is_active_head = true
         LIMIT ${HARD_FETCH_LIMIT}`, [...statementIds])
    for (const l of sLines) {
      if (l.deal_id) dealIds.add(l.deal_id)
      if (l.legal_contract_id) contractIds.add(l.legal_contract_id)
      if (l.source_type === 'execution_sale' || l.source_type === 'execution_purchase') executionIds.add(l.source_id)
      else if (l.source_type === 'other_cost_item') costIds.add(l.source_id)
      else if (l.source_type === 'contract_amount_item') amountItemIds.add(l.source_id)
    }
  }

  // Load any discovered sources so far
  await Promise.all([
    loadExecutionsByIds([...executionIds]),
    loadOtherCostsByIds([...costIds]),
    loadAmountItemsByIds([...amountItemIds]),
  ])

  // If anchored on business_cost, discover linked executions and contracts first
  if (costIds.size > 0 && caps.hasOtherCostItems) {
    if (caps.hasOtherCostOrderAllocs) {
      const allocRows = await queryIn<OtherCostOrderAllocRow>(pool, `SELECT id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id, weight_ton, allocated_amount, effective_month
           FROM other_cost_order_allocations
           WHERE cost_item_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, [...costIds])
      const flIds = uniq(allocRows.map((a) => a.fulfillment_line_id))
      for (const a of allocRows) {
        if (a.legacy_execution_id) executionIds.add(a.legacy_execution_id)
      }
      if (flIds.length && caps.execCols.has('pacta_fulfillment_line_id')) {
        const execByFl = await queryIn<{ id: string }>(pool, `SELECT id FROM executions WHERE pacta_fulfillment_line_id = ANY($1::text[])${execAlive} LIMIT ${HARD_FETCH_LIMIT}`, flIds)
        for (const r of execByFl) executionIds.add(r.id)
      }
    }
    if (caps.hasOtherCostContracts) {
      const ccRows = await queryIn<OtherCostContractRow>(pool, `SELECT cost_item_id, legal_contract_id, source_role FROM other_cost_contracts
           WHERE cost_item_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, [...costIds])
      for (const r of ccRows) contractIds.add(r.legal_contract_id)
    }
    await loadExecutionsByIds([...executionIds])
  }

  // =========================================================================
  // Layer 2: Deal <-> Contract Hierarchy <-> M2M Supply Links <-> Executions
  // =========================================================================
  await loadContractsByIds([...contractIds])
  await loadDealsByIds([...dealIds])

  // If anchored on deal, pull all contracts and executions of that deal
  if (anchorType === 'deal' && dealIds.size > 0) {
    const dealContracts = await queryIn<ContractRow>(
      pool,
      `${contractSelectSql(caps.contractCols)} WHERE deal_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
      [...dealIds],
    )
    for (const c of dealContracts) {
      bundle.contracts.set(c.id, c)
      contractIds.add(c.id)
    }
    const dealExecs = await queryIn<ExecutionRow>(pool, `${executionSelectSql(caps.execCols)} WHERE deal_id = ANY($1::text[])${execAlive} LIMIT ${HARD_FETCH_LIMIT}`, [...dealIds])
    for (const e of dealExecs) {
      bundle.executions.set(e.id, e)
      executionIds.add(e.id)
      if (e.purchase_contract_id) contractIds.add(e.purchase_contract_id)
      if (e.sale_contract_id) contractIds.add(e.sale_contract_id)
    }
  }

  // Contract hierarchy: parent_contract_id (framework/main) <-> children (addendums incremental/override)
  if (contractIds.size > 0 && caps.contractCols.has('parent_contract_id')) {
    const parentIds = uniq([...bundle.contracts.values()].map((c) => c.parent_contract_id))
    if (parentIds.length) await loadContractsByIds(parentIds)

    const childRows = await queryIn<ContractRow>(pool, `${contractSelectSql(caps.contractCols)} WHERE parent_contract_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, [...contractIds])
    for (const c of childRows) {
      bundle.contracts.set(c.id, c)
      contractIds.add(c.id)
      if (c.deal_id) dealIds.add(c.deal_id)
    }
  }

  // M2M contract_links & folio.contract_supply_links (purchase <-> sale)
  if (contractIds.size > 0 && caps.hasContractLinks) {
    const links = await queryIn<ContractLinkRow>(pool, `SELECT id, deal_id, purchase_contract_id, sale_contract_id
         FROM contract_links
         WHERE purchase_contract_id = ANY($1::text[]) OR sale_contract_id = ANY($1::text[])
         LIMIT ${HARD_FETCH_LIMIT}`, [...contractIds])
    bundle.contractLinks = links
    const linkedContractIds = uniq([
      ...links.map((l) => l.purchase_contract_id),
      ...links.map((l) => l.sale_contract_id),
    ])
    for (const l of links) dealIds.add(l.deal_id)
    await loadContractsByIds(linkedContractIds)
  }

  if (contractIds.size > 0 && caps.hasFolioSupplyLinks) {
    const folioIds = uniq([...bundle.contracts.values()].map((c) => c.folio_contract_id))
    if (folioIds.length) {
      const fLinks = await queryIn<FolioSupplyLinkRow>(pool, `SELECT id, purchase_contract_id, sales_contract_id, planned_quantity, planned_unit, cost_source_mode
           FROM folio.contract_supply_links
           WHERE status = 'active' AND (purchase_contract_id = ANY($1::text[]) OR sales_contract_id = ANY($1::text[]))
           LIMIT ${HARD_FETCH_LIMIT}`, folioIds)
      bundle.folioSupplyLinks = fLinks
      const linkedFolioIds = uniq([
        ...fLinks.map((l) => l.purchase_contract_id),
        ...fLinks.map((l) => l.sales_contract_id),
      ]).filter((fid) => ![...bundle.contracts.values()].some((c) => c.folio_contract_id === fid))
      if (linkedFolioIds.length) {
        const extraC = await queryIn<ContractRow>(pool, `${contractSelectSql(caps.contractCols)} WHERE folio_contract_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, linkedFolioIds)
        for (const c of extraC) {
          bundle.contracts.set(c.id, c)
          contractIds.add(c.id)
          if (c.deal_id) dealIds.add(c.deal_id)
        }
      }
    }
  }

  // Pull executions for discovered contracts (only when anchored at deal/contract, to avoid hairball explosion from a single invoice)
  if ((anchorType === 'deal' || anchorType === 'contract') && contractIds.size > 0) {
    const execRows = await queryIn<ExecutionRow>(pool, `${executionSelectSql(caps.execCols)}
         WHERE (purchase_contract_id = ANY($1::text[]) OR sale_contract_id = ANY($1::text[]))${execAlive}
         LIMIT ${HARD_FETCH_LIMIT}`, [...contractIds])
    for (const e of execRows) {
      bundle.executions.set(e.id, e)
      executionIds.add(e.id)
      if (e.deal_id) dealIds.add(e.deal_id)
      if (e.purchase_contract_id) contractIds.add(e.purchase_contract_id)
      if (e.sale_contract_id) contractIds.add(e.sale_contract_id)
    }
  }

  // Ensure all contracts & deals referenced by executions are loaded
  await loadContractsByIds([...contractIds])
  await loadDealsByIds([...dealIds])

  // =========================================================================
  // Layer 3: Business Costs & Contract Amount Items linked to executions/contracts/deals
  // =========================================================================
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
      const allocByLine = await queryIn<{ cost_item_id: string }>(pool, `SELECT DISTINCT cost_item_id FROM other_cost_order_allocations
           WHERE fulfillment_line_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, allFulfillmentLineIds)
      for (const r of allocByLine) discoveredCostIds.add(r.cost_item_id)
    }
    if (allContractIds.length && caps.hasOtherCostContracts) {
      const costByContract = await queryIn<{ cost_item_id: string }>(pool, `SELECT DISTINCT cost_item_id FROM other_cost_contracts
           WHERE legal_contract_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, allContractIds)
      for (const r of costByContract) discoveredCostIds.add(r.cost_item_id)
    }
    if (allContractIds.length) {
      const directCostByContract = await queryIn<{ id: string }>(pool, `SELECT id FROM other_cost_items WHERE contract_id = ANY($1::text[])${costAlive} LIMIT ${HARD_FETCH_LIMIT}`, allContractIds)
      for (const r of directCostByContract) discoveredCostIds.add(r.id)
    }
    if (allDealIds.length) {
      const directCostByDeal = await queryIn<{ id: string }>(pool, `SELECT id FROM other_cost_items WHERE deal_id = ANY($1::text[])${costAlive} LIMIT ${HARD_FETCH_LIMIT}`, allDealIds)
      for (const r of directCostByDeal) discoveredCostIds.add(r.id)
    }
    await loadOtherCostsByIds([...discoveredCostIds])

    const allCostIds = [...bundle.otherCosts.keys()]
    if (allCostIds.length) {
      if (caps.hasOtherCostEntries) {
        const hasSourceStmt = caps.otherCostEntryCols.has('source_statement_id')
        const entryRows = await queryIn<OtherCostEntryRow>(pool, `SELECT id, cost_item_id, entry_type, amount, occurred_on,
                    ${hasSourceStmt ? 'source_statement_id' : 'NULL::text AS source_statement_id'}
             FROM other_cost_entries
             WHERE cost_item_id = ANY($1::text[])
             ORDER BY occurred_on ASC, created_at ASC
             LIMIT ${HARD_FETCH_LIMIT}`, allCostIds)
        for (const e of entryRows) {
          const list = bundle.otherCostEntriesByItem.get(e.cost_item_id) ?? []
          list.push(e)
          bundle.otherCostEntriesByItem.set(e.cost_item_id, list)
          if (e.source_statement_id) statementIds.add(e.source_statement_id)
        }
      }
      if (caps.hasOtherCostOrderAllocs) {
        const allocRows = await queryIn<OtherCostOrderAllocRow>(pool, `SELECT id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id, weight_ton, allocated_amount, effective_month
             FROM other_cost_order_allocations
             WHERE cost_item_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, allCostIds)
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
        // Load co-allocated sibling executions on shared cross-deal business costs (for cross-group masking accuracy!)
        if (extraExecIds.size > 0) await loadExecutionsByIds([...extraExecIds])
        if (extraFlIds.size > 0 && caps.execCols.has('pacta_fulfillment_line_id')) {
          const siblingExecs = await queryIn<{ id: string }>(pool, `SELECT id FROM executions WHERE pacta_fulfillment_line_id = ANY($1::text[])${execAlive} LIMIT ${HARD_FETCH_LIMIT}`, [...extraFlIds])
          await loadExecutionsByIds(siblingExecs.map((r) => r.id))
        }
      }
      if (caps.hasOtherCostLedger) {
        const ledgerRows = await queryIn<OtherCostLedgerRow>(
          pool,
          `SELECT cost_item_id, execution_id, fulfillment_line_id, deal_id, currency, effective_month, delta_amount, entry_kind
           FROM other_cost_allocation_ledger
           WHERE cost_item_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`,
          allCostIds,
        )
        for (const l of ledgerRows) {
          const list = bundle.otherCostLedgerByItem.get(l.cost_item_id) ?? []
          list.push(l)
          bundle.otherCostLedgerByItem.set(l.cost_item_id, list)
        }
      }
      if (caps.hasOtherCostContracts) {
        const ccRows = await queryIn<OtherCostContractRow>(pool, `SELECT cost_item_id, legal_contract_id, source_role FROM other_cost_contracts
             WHERE cost_item_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, allCostIds)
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
      const byExec = await queryIn<{ id: string }>(pool, `SELECT id FROM contract_amount_items WHERE execution_id = ANY($1::text[])${amountAlive} LIMIT ${HARD_FETCH_LIMIT}`, allExecIds)
      for (const r of byExec) caiIds.add(r.id)
    }
    if (allContractIds.length) {
      const byContract = await queryIn<{ id: string }>(pool, `SELECT id FROM contract_amount_items WHERE contract_id = ANY($1::text[])${amountAlive} LIMIT ${HARD_FETCH_LIMIT}`, allContractIds)
      for (const r of byContract) caiIds.add(r.id)
    }
    await loadAmountItemsByIds([...caiIds])
  }

  // Ensure deals & contracts for any newly discovered sibling executions are loaded (for ownership checks)
  await loadContractsByIds([...contractIds])
  await loadDealsByIds([...dealIds])

  // =========================================================================
  // Layer 4: Downstream AR/AP (Statements, Invoices + Red Credit, Payments)
  // =========================================================================
  const finalExecIds = [...bundle.executions.keys()]
  const finalCostIds = [...bundle.otherCosts.keys()]
  const finalAmountIds = [...bundle.amountItems.keys()]
  const finalContractIds = [...bundle.contracts.keys()]
  const allSourceIds = uniq([...finalExecIds, ...finalCostIds, ...finalAmountIds])

  if (caps.hasArApStatements) {
    if (allSourceIds.length) {
      const stmtLineBySrc = await queryIn<StatementLineRow>(pool, `SELECT id, statement_id, revision_number, is_active_head, source_type, source_id,
                  legal_contract_id, deal_id, system_estimated_amount, adjustment_amount, confirmed_line_amount
           FROM ar_ap_statement_lines
           WHERE is_active_head = true AND source_id = ANY($1::text[])
           LIMIT ${HARD_FETCH_LIMIT}`, allSourceIds)
      for (const l of stmtLineBySrc) statementIds.add(l.statement_id)
    }
    await loadStatementsByIds([...statementIds])

    if (statementIds.size > 0) {
      // Load ALL active lines of discovered statements (so we know if a statement is cross-group / partially masked!)
      const allStmtLines = await queryIn<StatementLineRow>(pool, `SELECT id, statement_id, revision_number, is_active_head, source_type, source_id,
                  legal_contract_id, deal_id, system_estimated_amount, adjustment_amount, confirmed_line_amount
           FROM ar_ap_statement_lines
           WHERE statement_id = ANY($1::text[]) AND is_active_head = true
           LIMIT ${HARD_FETCH_LIMIT}`, [...statementIds])
      bundle.statementLines = allStmtLines
      // Load ownership metadata for any cross-group sources referenced inside these statements
      const extraExecs: string[] = []
      const extraCosts: string[] = []
      const extraAmounts: string[] = []
      const extraDeals: string[] = []
      const extraContracts: string[] = []
      for (const l of allStmtLines) {
        if (l.deal_id && !bundle.deals.has(l.deal_id)) extraDeals.push(l.deal_id)
        if (l.legal_contract_id && !bundle.contracts.has(l.legal_contract_id)) extraContracts.push(l.legal_contract_id)
        if ((l.source_type === 'execution_sale' || l.source_type === 'execution_purchase') && !bundle.executions.has(l.source_id)) {
          extraExecs.push(l.source_id)
        } else if (l.source_type === 'other_cost_item' && !bundle.otherCosts.has(l.source_id)) {
          extraCosts.push(l.source_id)
        } else if (l.source_type === 'contract_amount_item' && !bundle.amountItems.has(l.source_id)) {
          extraAmounts.push(l.source_id)
        }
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
      // Uses idx_ar_ap_invoice_allocations_statement
      const invByStmt = await queryIn<{ invoice_id: string }>(
        pool,
        `SELECT DISTINCT invoice_id FROM ar_ap_invoice_allocations
         WHERE statement_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`,
        stmtList,
      )
      for (const r of invByStmt) discoveredInvIds.add(r.invoice_id)
    }
    const expandedSrcIds = uniq([
      ...bundle.executions.keys(),
      ...bundle.otherCosts.keys(),
      ...bundle.amountItems.keys(),
    ])
    if (expandedSrcIds.length) {
      const invBySrc = await queryIn<{ invoice_id: string }>(pool, `SELECT DISTINCT invoice_id FROM ar_ap_invoice_allocations
           WHERE source_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`, expandedSrcIds)
      for (const r of invBySrc) discoveredInvIds.add(r.invoice_id)
    }
    if (finalContractIds.length) {
      const invByContract = await queryIn<{ invoice_id: string }>(pool, `SELECT DISTINCT invoice_id FROM ar_ap_invoice_allocations
           WHERE legal_contract_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`, finalContractIds)
      for (const r of invByContract) discoveredInvIds.add(r.invoice_id)
    }
    await loadInvoicesByIds([...discoveredInvIds])

    // Bidirectional blue <-> red invoice lookup (uses idx_ar_ap_invoices_original_invoice)
    if (bundle.invoices.size > 0) {
      const origIds = uniq([...bundle.invoices.values()].map((i) => i.original_invoice_id))
      if (origIds.length) await loadInvoicesByIds(origIds)
      const redRows = await queryIn<{ id: string }>(pool, `SELECT id FROM ar_ap_invoices WHERE original_invoice_id = ANY($1::text[]) LIMIT ${HARD_FETCH_LIMIT}`, [...bundle.invoices.keys()])
      if (redRows.length) await loadInvoicesByIds(redRows.map((r) => r.id))

      bundle.invoiceAllocs = await queryIn<InvoiceAllocRow>(
        pool,
        `SELECT id, invoice_id, allocation_mode, statement_id, statement_line_id, source_type, source_id,
                legal_contract_id, allocated_amount, is_active
         FROM ar_ap_invoice_allocations
         WHERE invoice_id = ANY($1::text[]) AND is_active = true
         LIMIT ${HARD_FETCH_LIMIT}`,
        [...bundle.invoices.keys()],
      )

      // Ensure referenced sources/contracts/deals for cross-group invoices are loaded
      const extraExecs: string[] = []
      const extraCosts: string[] = []
      const extraAmounts: string[] = []
      const extraContracts: string[] = []
      for (const a of bundle.invoiceAllocs) {
        if (a.legal_contract_id && !bundle.contracts.has(a.legal_contract_id)) extraContracts.push(a.legal_contract_id)
        if ((a.source_type === 'execution_sale' || a.source_type === 'execution_purchase') && a.source_id && !bundle.executions.has(a.source_id)) {
          extraExecs.push(a.source_id)
        } else if (a.source_type === 'other_cost_item' && a.source_id && !bundle.otherCosts.has(a.source_id)) {
          extraCosts.push(a.source_id)
        } else if (a.source_type === 'contract_amount_item' && a.source_id && !bundle.amountItems.has(a.source_id)) {
          extraAmounts.push(a.source_id)
        }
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
    const expandedSrcIds = uniq([
      ...bundle.executions.keys(),
      ...bundle.otherCosts.keys(),
      ...bundle.amountItems.keys(),
    ])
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
      const pByStmt = await queryIn<{ payment_id: string }>(pool, `SELECT DISTINCT payment_id FROM ar_ap_payment_allocations
           WHERE statement_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`, allStmtIds)
      for (const r of pByStmt) discoveredPayIds.add(r.payment_id)
    }
    if (expandedSrcIds.length) {
      const pBySrc = await queryIn<{ payment_id: string }>(pool, `SELECT DISTINCT payment_id FROM ar_ap_payment_allocations
           WHERE source_id = ANY($1::text[]) AND is_active = true LIMIT ${HARD_FETCH_LIMIT}`, expandedSrcIds)
      for (const r of pBySrc) discoveredPayIds.add(r.payment_id)
    }
    await loadPaymentsByIds([...discoveredPayIds])

    if (bundle.payments.size > 0) {
      bundle.paymentAllocs = await queryIn<PaymentAllocRow>(pool, `SELECT id, payment_id, target_kind, entry_kind, invoice_id, statement_id, source_type, source_id,
                  target_payment_id, allocated_amount, effective_date, is_active
           FROM ar_ap_payment_allocations
           WHERE payment_id = ANY($1::text[]) AND is_active = true
           LIMIT ${HARD_FETCH_LIMIT}`, [...bundle.payments.keys()])
    }
  }

  // =========================================================================
  // Layer 5: Profit Snapshots, Verified Profit Locks, Pacta Projections, Master Names
  // =========================================================================
  const finalExecList = [...bundle.executions.keys()]
  if (caps.hasProfitSnapshots && finalExecList.length) {
    const snapRows = await queryIn<ProfitSnapshotRow>(
      pool,
      `SELECT execution_id, revision, tax_basis, quantity, revenue_amount, purchase_cost_amount,
              freight_cost_amount, allocated_direct_cost_amount, contribution_margin_amount, contribution_margin_rate
       FROM profit_snapshots
       WHERE execution_id = ANY($1::text[])
       ORDER BY execution_id ASC, revision DESC`,
      finalExecList,
    )
    for (const row of snapRows) {
      if (!bundle.profitSnapshots.has(row.execution_id)) {
        bundle.profitSnapshots.set(row.execution_id, row)
      }
    }
  }

  const finalDealList = [...bundle.deals.keys()]
  if (caps.hasVerifiedProfit && finalDealList.length) {
    const vpRows = await queryIn<{ deal_id: string; month: string | Date }>(pool, `SELECT DISTINCT deal_id, month FROM verified_profit_declarations WHERE deal_id = ANY($1::text[])`, finalDealList)
    for (const r of vpRows) {
      const m = toMonthStr(r.month)
      if (m) bundle.verifiedProfitDeals.add(`${r.deal_id}:${m}`)
    }
  }

  if (caps.hasPactaProjections) {
    const targetIds = uniq([
      ...[...bundle.executions.values()].map((e) => e.pacta_fulfillment_line_id),
      ...[...bundle.executions.values()].map((e) => e.pacta_vehicle_group_id),
      ...bundle.otherCosts.keys(),
    ])
    if (targetIds.length) {
      bundle.pactaProjections = await queryIn<PactaProjectionRow>(pool, `SELECT target_kind, target_id, direction, reconciliation_status, invoice_status, settlement_status, is_locked
           FROM pacta.order_finance_status_projections
           WHERE target_id = ANY($1::text[])`, targetIds)
    }
  }

  if (caps.hasPactaSubmissions) {
    const subIds = uniq([...bundle.invoices.values()].map((i) => i.pacta_submission_id))
    if (subIds.length) {
      const subRows = await queryIn<{ id: string; code: string }>(pool, `SELECT id, code FROM pacta.invoice_submissions WHERE id = ANY($1::text[])`, subIds)
      for (const s of subRows) bundle.submissionCodeById.set(s.id, s.code)
    }
  }

  // Own entities & parties display names
  const ownIds = uniq([
    ...[...bundle.contracts.values()].map((c) => c.own_entity_id),
    ...[...bundle.otherCosts.values()].map((c) => c.own_entity_id),
    ...[...bundle.statements.values()].map((s) => s.own_entity_id),
    ...[...bundle.invoices.values()].map((i) => i.own_entity_id),
    ...[...bundle.payments.values()].map((p) => p.own_entity_id),
  ])
  if (ownIds.length) {
    const ownRows = await queryIn<{ id: string; name: string }>(pool, `SELECT id, name FROM own_entities WHERE id = ANY($1::text[])`, ownIds)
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
    const partyRows = await queryIn<{ id: string; name: string }>(pool, `SELECT id, name FROM parties WHERE id = ANY($1::text[])`, partyIds)
    for (const r of partyRows) bundle.partyNames.set(r.id, r.name)
  }

  return bundle
}

// =========================================================================
// Visibility & Partial Masking Evaluator (Red Line 2)
// =========================================================================

type EntityVisibility = 'visible' | 'partially_masked' | 'masked'

interface VisibilityMap {
  isGlobal: boolean
  deals: Map<string, EntityVisibility>
  contracts: Map<string, EntityVisibility>
  executions: Map<string, EntityVisibility>
  otherCosts: Map<string, EntityVisibility>
  amountItems: Map<string, EntityVisibility>
  statements: Map<string, EntityVisibility>
  invoices: Map<string, EntityVisibility>
  payments: Map<string, EntityVisibility>
}

function evaluateVisibility(bundle: RawLineageBundle, actor: RicherActor): VisibilityMap {
  const isGlobal = isGlobalReader(actor)
  const vis: VisibilityMap = {
    isGlobal,
    deals: new Map(),
    contracts: new Map(),
    executions: new Map(),
    otherCosts: new Map(),
    amountItems: new Map(),
    statements: new Map(),
    invoices: new Map(),
    payments: new Map(),
  }

  const ownerVisible = (ownerId: string | null | undefined) =>
    isGlobal || (Boolean(ownerId) && isOwnerVisibleToActor(ownerId!, actor))

  for (const [id, deal] of bundle.deals) {
    vis.deals.set(id, ownerVisible(deal.owner_auth_user_id) ? 'visible' : 'masked')
  }

  for (const [id, contract] of bundle.contracts) {
    const dealOwner = contract.deal_id ? bundle.deals.get(contract.deal_id)?.owner_auth_user_id : null
    const effectiveOwner = dealOwner ?? contract.owner_auth_user_id
    vis.contracts.set(id, ownerVisible(effectiveOwner) ? 'visible' : 'masked')
  }

  for (const [id, exec] of bundle.executions) {
    const dealOwner = exec.deal_id ? bundle.deals.get(exec.deal_id)?.owner_auth_user_id : null
    const saleOwner = exec.sale_contract_id ? bundle.contracts.get(exec.sale_contract_id)?.owner_auth_user_id : null
    const buyOwner = exec.purchase_contract_id ? bundle.contracts.get(exec.purchase_contract_id)?.owner_auth_user_id : null
    const effectiveOwner = dealOwner ?? saleOwner ?? buyOwner ?? exec.created_by_auth_user_id
    vis.executions.set(id, ownerVisible(effectiveOwner) ? 'visible' : 'masked')
  }

  // Map fulfillment_line_id -> execution ids
  const execsByFulfillmentLine = new Map<string, string[]>()
  for (const exec of bundle.executions.values()) {
    if (exec.pacta_fulfillment_line_id) {
      const list = execsByFulfillmentLine.get(exec.pacta_fulfillment_line_id) ?? []
      list.push(exec.id)
      execsByFulfillmentLine.set(exec.pacta_fulfillment_line_id, list)
    }
  }

  for (const [id, cost] of bundle.otherCosts) {
    if (isGlobal) {
      vis.otherCosts.set(id, 'visible')
      continue
    }
    const allocs = bundle.otherCostAllocsByItem.get(id) ?? []
    const linkedExecIds = new Set<string>()
    for (const a of allocs) {
      if (a.legacy_execution_id) linkedExecIds.add(a.legacy_execution_id)
      if (a.fulfillment_line_id) {
        for (const eid of execsByFulfillmentLine.get(a.fulfillment_line_id) ?? []) linkedExecIds.add(eid)
      }
    }
    const linkedContractIds = new Set<string>()
    if (cost.contract_id) linkedContractIds.add(cost.contract_id)
    for (const cc of bundle.otherCostContractsByItem.get(id) ?? []) linkedContractIds.add(cc.legal_contract_id)

    if (linkedExecIds.size > 0) {
      let visibleCount = 0
      let maskedCount = 0
      for (const eid of linkedExecIds) {
        if (vis.executions.get(eid) === 'visible') visibleCount += 1
        else maskedCount += 1
      }
      if (visibleCount > 0 && maskedCount === 0) vis.otherCosts.set(id, 'visible')
      else if (visibleCount > 0 && maskedCount > 0) vis.otherCosts.set(id, 'partially_masked')
      else vis.otherCosts.set(id, 'masked')
    } else if (linkedContractIds.size > 0) {
      let visibleCount = 0
      let maskedCount = 0
      for (const cid of linkedContractIds) {
        if (vis.contracts.get(cid) === 'visible') visibleCount += 1
        else maskedCount += 1
      }
      if (visibleCount > 0 && maskedCount === 0) vis.otherCosts.set(id, 'visible')
      else if (visibleCount > 0 && maskedCount > 0) vis.otherCosts.set(id, 'partially_masked')
      else vis.otherCosts.set(id, 'masked')
    } else if (cost.deal_id) {
      vis.otherCosts.set(id, vis.deals.get(cost.deal_id) === 'visible' ? 'visible' : 'masked')
    } else {
      vis.otherCosts.set(id, ownerVisible(cost.created_by_auth_user_id) ? 'visible' : 'masked')
    }
  }

  for (const [id, item] of bundle.amountItems) {
    if (isGlobal) {
      vis.amountItems.set(id, 'visible')
      continue
    }
    if (item.execution_id && vis.executions.has(item.execution_id)) {
      vis.amountItems.set(id, vis.executions.get(item.execution_id)!)
    } else if (vis.contracts.has(item.contract_id)) {
      vis.amountItems.set(id, vis.contracts.get(item.contract_id)!)
    } else {
      vis.amountItems.set(id, ownerVisible(item.created_by_auth_user_id) ? 'visible' : 'masked')
    }
  }

  const isSourceVis = (sourceType: string | null, sourceId: string | null): EntityVisibility => {
    if (isGlobal) return 'visible'
    if (!sourceType || !sourceId) return 'masked'
    if (sourceType === 'execution_sale' || sourceType === 'execution_purchase') {
      return vis.executions.get(sourceId) ?? 'masked'
    }
    if (sourceType === 'other_cost_item') {
      return vis.otherCosts.get(sourceId) ?? 'masked'
    }
    if (sourceType === 'contract_amount_item') {
      return vis.amountItems.get(sourceId) ?? 'masked'
    }
    return 'masked'
  }

  // Statements
  const linesByStmt = new Map<string, StatementLineRow[]>()
  for (const l of bundle.statementLines) {
    const arr = linesByStmt.get(l.statement_id) ?? []
    arr.push(l)
    linesByStmt.set(l.statement_id, arr)
  }
  for (const [id, stmt] of bundle.statements) {
    if (isGlobal) {
      vis.statements.set(id, 'visible')
      continue
    }
    const lines = linesByStmt.get(id) ?? []
    if (!lines.length) {
      vis.statements.set(id, ownerVisible(stmt.created_by_auth_user_id) ? 'visible' : 'masked')
      continue
    }
    let visibleLines = 0
    let maskedLines = 0
    for (const l of lines) {
      const sv = isSourceVis(l.source_type, l.source_id)
      if (sv === 'visible') visibleLines += 1
      else if (sv === 'partially_masked') {
        visibleLines += 1
        maskedLines += 1
      } else {
        maskedLines += 1
      }
    }
    if (visibleLines > 0 && maskedLines === 0) vis.statements.set(id, 'visible')
    else if (visibleLines > 0 && maskedLines > 0) vis.statements.set(id, 'partially_masked')
    else vis.statements.set(id, ownerVisible(stmt.created_by_auth_user_id) ? 'partially_masked' : 'masked')
  }

  // Invoices
  const allocsByInv = new Map<string, InvoiceAllocRow[]>()
  for (const a of bundle.invoiceAllocs) {
    const arr = allocsByInv.get(a.invoice_id) ?? []
    arr.push(a)
    allocsByInv.set(a.invoice_id, arr)
  }
  for (const [id, inv] of bundle.invoices) {
    if (isGlobal) {
      vis.invoices.set(id, 'visible')
      continue
    }
    const allocs = allocsByInv.get(id) ?? []
    if (!allocs.length) {
      vis.invoices.set(id, ownerVisible(inv.created_by_auth_user_id) ? 'visible' : 'masked')
      continue
    }
    let visibleCount = 0
    let maskedCount = 0
    for (const a of allocs) {
      let av: EntityVisibility = 'masked'
      if (a.source_type && a.source_id) av = isSourceVis(a.source_type, a.source_id)
      else if (a.statement_id) av = vis.statements.get(a.statement_id) ?? 'masked'
      else if (a.legal_contract_id) av = vis.contracts.get(a.legal_contract_id) ?? 'masked'
      if (av === 'visible') visibleCount += 1
      else if (av === 'partially_masked') {
        visibleCount += 1
        maskedCount += 1
      } else {
        maskedCount += 1
      }
    }
    if (visibleCount > 0 && maskedCount === 0) vis.invoices.set(id, 'visible')
    else if (visibleCount > 0 && maskedCount > 0) vis.invoices.set(id, 'partially_masked')
    else vis.invoices.set(id, ownerVisible(inv.created_by_auth_user_id) ? 'partially_masked' : 'masked')
  }

  // Payments
  const allocsByPay = new Map<string, PaymentAllocRow[]>()
  for (const a of bundle.paymentAllocs) {
    const arr = allocsByPay.get(a.payment_id) ?? []
    arr.push(a)
    allocsByPay.set(a.payment_id, arr)
  }
  for (const [id, pay] of bundle.payments) {
    if (isGlobal) {
      vis.payments.set(id, 'visible')
      continue
    }
    const allocs = allocsByPay.get(id) ?? []
    if (!allocs.length) {
      vis.payments.set(id, ownerVisible(pay.created_by_auth_user_id) ? 'visible' : 'masked')
      continue
    }
    let visibleCount = 0
    let maskedCount = 0
    for (const a of allocs) {
      let av: EntityVisibility = 'masked'
      if (a.invoice_id) av = vis.invoices.get(a.invoice_id) ?? 'masked'
      else if (a.statement_id) av = vis.statements.get(a.statement_id) ?? 'masked'
      else if (a.source_type && a.source_id) av = isSourceVis(a.source_type, a.source_id)
      if (av === 'visible') visibleCount += 1
      else if (av === 'partially_masked') {
        visibleCount += 1
        maskedCount += 1
      } else {
        maskedCount += 1
      }
    }
    if (visibleCount > 0 && maskedCount === 0) vis.payments.set(id, 'visible')
    else if (visibleCount > 0 && maskedCount > 0) vis.payments.set(id, 'partially_masked')
    else vis.payments.set(id, ownerVisible(pay.created_by_auth_user_id) ? 'partially_masked' : 'masked')
  }

  return vis
}

function makeMaskedNode(
  kind: Exclude<LineageNodeKind, 'collapsed_group'>,
  rawId: string,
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
    id: nodeIdOf(kind, rawId),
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
      { label: '可见范围', value: '超出当前账号及下属汇报树范围，单号、主体与金额已局部遮罩' },
    ],
  }
}

interface FullGraphState {
  anchorNodeId: string
  allNodes: Map<string, LineageNodeDto>
  allEdges: LineageEdgeDto[]
  summary: LineageSummaryDto
  scopeMode: 'global' | 'reporting_tree'
  hasMaskedNodes: boolean
  collapsedBuckets: Map<string, {
    groupKey: string
    collapsedKind: Exclude<LineageNodeKind, 'collapsed_group'>
    parentAnchorNodeId: string
    sortedNodeIds: string[]
  }>
}

function buildFullGraph(
  bundle: RawLineageBundle,
  vis: VisibilityMap,
  anchorType: LineageAnchorType,
  anchorId: string,
): FullGraphState {
  const anchorNodeId = nodeIdOf(anchorType, anchorId)

  // Verify anchor visibility — block IDOR enumeration with 404
  const anchorVis =
    anchorType === 'deal'
      ? vis.deals.get(anchorId)
      : anchorType === 'contract'
        ? vis.contracts.get(anchorId)
        : anchorType === 'execution'
          ? vis.executions.get(anchorId)
          : anchorType === 'business_cost'
            ? vis.otherCosts.get(anchorId)
            : anchorType === 'contract_amount_item'
              ? vis.amountItems.get(anchorId)
              : anchorType === 'statement'
                ? vis.statements.get(anchorId)
                : anchorType === 'invoice'
                  ? vis.invoices.get(anchorId)
                  : vis.payments.get(anchorId)

  if (!anchorVis || anchorVis === 'masked') {
    throw new HttpError(404, '目标单据不存在或无权查看')
  }

  // Build fast lookup indexes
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
      const key = `${l.source_type}:${l.source_id}`
      const sArr = confirmedStmtBySourceKey.get(key) ?? []
      sArr.push(stmt)
      confirmedStmtBySourceKey.set(key, sArr)
    }
  }

  const settledSourceKeys = new Set<string>()
  const settledInvoiceIds = new Set<string>()
  for (const pa of bundle.paymentAllocs) {
    if (!pa.is_active) continue
    if (pa.invoice_id) settledInvoiceIds.add(pa.invoice_id)
    if (pa.source_type && pa.source_id) settledSourceKeys.add(`${pa.source_type}:${pa.source_id}`)
  }

  const projectionByTarget = new Map<string, PactaProjectionRow[]>()
  for (const p of bundle.pactaProjections) {
    const arr = projectionByTarget.get(p.target_id) ?? []
    arr.push(p)
    projectionByTarget.set(p.target_id, arr)
  }

  // Determine primary currency (from anchor or most frequent visible currency)
  const visibleCurrencies = new Set<string>()
  for (const [id, c] of bundle.contracts) {
    if (vis.contracts.get(id) === 'visible' && c.currency) visibleCurrencies.add(c.currency)
  }
  for (const [id, c] of bundle.otherCosts) {
    if (vis.otherCosts.get(id) !== 'masked' && c.currency) visibleCurrencies.add(c.currency)
  }
  for (const [id, s] of bundle.statements) {
    if (vis.statements.get(id) !== 'masked' && s.currency) visibleCurrencies.add(s.currency)
  }
  for (const [id, inv] of bundle.invoices) {
    if (vis.invoices.get(id) !== 'masked' && inv.currency) visibleCurrencies.add(inv.currency)
  }
  for (const [id, pay] of bundle.payments) {
    if (vis.payments.get(id) !== 'masked' && pay.currency) visibleCurrencies.add(pay.currency)
  }
  const currencyList = [...visibleCurrencies].sort()
  const primaryCurrency =
    (anchorType === 'deal' ? bundle.deals.get(anchorId)?.currency : null) ??
    (anchorType === 'contract' ? bundle.contracts.get(anchorId)?.currency : null) ??
    (anchorType === 'business_cost' ? bundle.otherCosts.get(anchorId)?.currency : null) ??
    (anchorType === 'statement' ? bundle.statements.get(anchorId)?.currency : null) ??
    (anchorType === 'invoice' ? bundle.invoices.get(anchorId)?.currency : null) ??
    (anchorType === 'payment' ? bundle.payments.get(anchorId)?.currency : null) ??
    (currencyList.includes('CNY') ? 'CNY' : currencyList[0] ?? null)

  const allNodes = new Map<string, LineageNodeDto>()
  const edgeMap = new Map<string, LineageEdgeDto>()
  const addEdge = (edge: LineageEdgeDto) => {
    if (!allNodes.has(edge.source) || !allNodes.has(edge.target)) return
    if (edge.source === edge.target) return
    if (!edgeMap.has(edge.id)) edgeMap.set(edge.id, edge)
  }

  // -------------------------------------------------------------------------
  // 1. Deals
  // -------------------------------------------------------------------------
  for (const [id, deal] of bundle.deals) {
    const v = vis.deals.get(id) ?? 'masked'
    if (v === 'masked') {
      allNodes.set(nodeIdOf('deal', id), makeMaskedNode('deal', id, 'richer', 'contract'))
      continue
    }
    const locks: LineageLockTag[] = []
    for (const key of bundle.verifiedProfitDeals) {
      if (key.startsWith(`${id}:`)) {
        locks.push({ code: 'verified_profit_locked', label: `核实利润已封账(${key.slice(id.length + 1)})` })
      }
    }
    allNodes.set(nodeIdOf('deal', id), {
      id: nodeIdOf('deal', id),
      kind: 'deal',
      entityId: id,
      lane: 'richer',
      dimension: 'contract',
      isAnchor: anchorNodeId === nodeIdOf('deal', id),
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
      isForeignCurrency: Boolean(deal.currency && primaryCurrency && deal.currency !== primaryCurrency),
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
    })
  }

  // -------------------------------------------------------------------------
  // 2. Contracts (Folio / Legal Contracts + Framework / Incremental / Override)
  // -------------------------------------------------------------------------
  const consumedByContract = new Map<string, string>()
  for (const e of bundle.executions.values()) {
    if (e.purchase_fulfillment_role === 'inventory_cost_trace') continue
    const qty = e.received_quantity ?? e.pickup_quantity ?? e.quantity
    if (e.purchase_contract_id) {
      consumedByContract.set(e.purchase_contract_id, addMoneyStr(consumedByContract.get(e.purchase_contract_id), qty))
    }
    if (e.sale_contract_id) {
      consumedByContract.set(e.sale_contract_id, addMoneyStr(consumedByContract.get(e.sale_contract_id), qty))
    }
  }

  for (const [id, c] of bundle.contracts) {
    const v = vis.contracts.get(id) ?? 'masked'
    if (v === 'masked') {
      allNodes.set(nodeIdOf('contract', id), makeMaskedNode('contract', id, 'folio', 'contract'))
      continue
    }
    const statusMeta = CONTRACT_STATUS_META[c.status] ?? { label: c.status, tone: 'neutral' as const }
    const dirLabel = c.direction === 'purchase' ? '采购' : c.direction === 'sale' ? '销售' : '其他'
    const natureLabel =
      c.document_nature === 'framework' || c.contract_structure === 'framework'
        ? '框架合同'
        : c.document_nature === 'addendum'
          ? c.addendum_mode === 'override'
            ? '修订补充协议'
            : '增量补充协议'
          : '正式合同'

    const consumed = consumedByContract.get(id) ?? null
    const totalQty = c.quantity ? String(c.quantity) : null
    const remainingQty = totalQty && consumed ? subMoneyStr(totalQty, consumed) : totalQty
    const overDispatched = Boolean(remainingQty && parseMoney(remainingQty).units < 0n)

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
    } else if (c.unit_price === null && c.document_nature !== 'framework') {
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
    if (overDispatched) badges.push({ label: '超发预警', tone: 'danger' })
    if (c.currency && primaryCurrency && c.currency !== primaryCurrency) {
      badges.push({ label: `异币 ${c.currency}`, tone: 'warning' })
    }

    allNodes.set(nodeIdOf('contract', id), {
      id: nodeIdOf('contract', id),
      kind: 'contract',
      entityId: id,
      lane: 'folio',
      dimension: 'contract',
      isAnchor: anchorNodeId === nodeIdOf('contract', id),
      masked: false,
      partiallyMasked: false,
      code: c.folio_code || c.contract_number,
      title: c.title?.trim() || c.contract_number,
      subtitle: c.folio_code && c.folio_code !== c.contract_number ? `合同号：${c.contract_number}` : `${dirLabel}${natureLabel}`,
      statusLabel: statusMeta.label,
      statusTone: statusMeta.tone,
      dateLabel: toDateOnly(c.effective_date ?? c.signed_date),
      ownEntityName: c.own_entity_id ? bundle.ownEntityNames.get(c.own_entity_id) ?? null : null,
      counterpartyName: c.party_id ? bundle.partyNames.get(c.party_id) ?? null : null,
      currency: c.currency,
      isForeignCurrency: Boolean(c.currency && primaryCurrency && c.currency !== primaryCurrency),
      hasMissingValue: amounts.some((a) => a.amount === null),
      waterline: totalQty
        ? {
            label: '履约额度',
            unit: c.quantity_unit ?? '吨',
            total: totalQty,
            filled: consumed ?? '0.00',
            remaining: remainingQty,
            percent: computePercent(consumed ?? '0', totalQty),
            overDispatched,
          }
        : null,
      amounts,
      locks: [],
      badges,
      details: [
        { label: 'Folio 编号', value: c.folio_code ?? '—' },
        { label: '合同编号', value: c.contract_number },
        { label: '性质', value: `${dirLabel} · ${natureLabel}` },
        { label: '税基/税率', value: c.tax_basis ? `${c.tax_basis === 'tax_inclusive' ? '含税' : '不含税'}${c.tax_rate ? ` ${c.tax_rate}%` : ''}` : '—' },
        { label: '币种', value: c.currency ?? '—' },
      ],
    })
  }

  // -------------------------------------------------------------------------
  // 3. Executions (Orders / Fulfillment + Profit Snapshot + Locks)
  // -------------------------------------------------------------------------
  for (const [id, e] of bundle.executions) {
    const v = vis.executions.get(id) ?? 'masked'
    if (v === 'masked') {
      allNodes.set(nodeIdOf('execution', id), makeMaskedNode('execution', id, 'pacta', 'fulfillment'))
      continue
    }
    const snap = bundle.profitSnapshots.get(id) ?? null
    const saleContract = e.sale_contract_id ? bundle.contracts.get(e.sale_contract_id) ?? null : null
    const buyContract = e.purchase_contract_id ? bundle.contracts.get(e.purchase_contract_id) ?? null : null
    const saleCurrency = saleContract?.currency ?? null
    const buyCurrency = buyContract?.currency ?? null
    const isCrossCurrency = Boolean(saleCurrency && buyCurrency && saleCurrency !== buyCurrency)
    const missingFx = isCrossCurrency && !e.explicit_fx_rate
    const execCurrency = saleCurrency ?? buyCurrency ?? (e.deal_id ? bundle.deals.get(e.deal_id)?.currency ?? null : null)

    const locks: LineageLockTag[] = []
    const saleStmts = confirmedStmtBySourceKey.get(`execution_sale:${id}`) ?? []
    const buyStmts = confirmedStmtBySourceKey.get(`execution_purchase:${id}`) ?? []
    if (saleStmts.length > 0 || buyStmts.length > 0) {
      locks.push({ code: 'statement_confirmed', label: '对账单已确认锁账' })
    }
    if (settledSourceKeys.has(`execution_sale:${id}`) || settledSourceKeys.has(`execution_purchase:${id}`)) {
      locks.push({ code: 'payment_settled', label: '票款已核销锁账' })
    }
    const execMonth = toMonthStr(e.execution_date)
    if (e.deal_id && execMonth && bundle.verifiedProfitDeals.has(`${e.deal_id}:${execMonth}`)) {
      locks.push({ code: 'verified_profit_locked', label: `月度核实利润封账(${execMonth})` })
    }

    // Pacta micro-status projection badges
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
      const projs = projectionByTarget.get(e.pacta_fulfillment_line_id) ?? []
      for (const p of projs) {
        if (p.is_locked && !locks.some((lk) => lk.code === 'pacta_projection_locked')) {
          locks.push({ code: 'pacta_projection_locked', label: '财务锁账已同步 Pacta' })
        }
      }
    }

    const amounts: LineageMoneyItem[] = []
    let hasMissingValue = false
    if (snap && !missingFx) {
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
    const qtyStatusTone: LineageTone =
      e.settlement_qty_status === 'actual_received' ? 'ok' : 'info'

    allNodes.set(nodeIdOf('execution', id), {
      id: nodeIdOf('execution', id),
      kind: 'execution',
      entityId: id,
      lane: 'pacta',
      dimension: 'fulfillment',
      isAnchor: anchorNodeId === nodeIdOf('execution', id),
      masked: false,
      partiallyMasked: false,
      code: e.pacta_batch_code || e.reference || `EX-${id.slice(0, 8)}`,
      title: e.pacta_vehicle_group_code ? `${e.pacta_batch_code ?? e.reference} · ${e.pacta_vehicle_group_code}` : (e.reference || e.pacta_batch_code || '履约执行单'),
      subtitle: `数量 ${e.quantity}${e.quantity_unit ? ` ${e.quantity_unit}` : ''}${e.received_quantity ? ` (实收 ${e.received_quantity})` : ''}`,
      statusLabel: qtyStatusLabel,
      statusTone: qtyStatusTone,
      dateLabel: toDateOnly(e.execution_date),
      ownEntityName: saleContract?.own_entity_id
        ? bundle.ownEntityNames.get(saleContract.own_entity_id) ?? null
        : buyContract?.own_entity_id
          ? bundle.ownEntityNames.get(buyContract.own_entity_id) ?? null
          : null,
      counterpartyName: saleContract?.party_id
        ? bundle.partyNames.get(saleContract.party_id) ?? null
        : buyContract?.party_id
          ? bundle.partyNames.get(buyContract.party_id) ?? null
          : null,
      currency: execCurrency,
      isForeignCurrency: Boolean(execCurrency && primaryCurrency && execCurrency !== primaryCurrency) || isCrossCurrency,
      hasMissingValue,
      waterline: e.ordered_quantity
        ? {
            label: '实收进度',
            unit: e.quantity_unit ?? '箱',
            total: String(e.ordered_quantity),
            filled: e.received_quantity ?? '0',
            inTransit: e.pickup_quantity && !e.received_quantity ? String(e.pickup_quantity) : null,
            remaining: e.received_quantity ? subMoneyStr(String(e.ordered_quantity), String(e.received_quantity)) : String(e.ordered_quantity),
            percent: computePercent(e.received_quantity ?? '0', String(e.ordered_quantity)),
          }
        : null,
      amounts,
      locks,
      badges,
      details: [
        { label: '执行日期', value: toDateOnly(e.execution_date) ?? '—' },
        { label: '批次 / 车次', value: [e.pacta_batch_code, e.pacta_vehicle_group_code].filter(Boolean).join(' / ') || '—' },
        { label: '结算数量', value: `${e.quantity}${e.quantity_unit ? ` ${e.quantity_unit}` : ''}` },
        { label: '采购冻结单价', value: e.frozen_purchase_unit_price ? `${safeMoneyStr(e.frozen_purchase_unit_price)} ${buyCurrency ?? ''}`.trim() : '—' },
        { label: '销售冻结单价', value: e.frozen_sale_unit_price ? `${safeMoneyStr(e.frozen_sale_unit_price)} ${saleCurrency ?? ''}`.trim() : '—' },
        { label: '锁汇汇率', value: e.explicit_fx_rate ?? (isCrossCurrency ? '—（未锁汇）' : '同币无需锁汇') },
      ],
    })
  }

  // -------------------------------------------------------------------------
  // 4. Business Costs (other_cost_items + non-negative estimate/actual/offset entries)
  // -------------------------------------------------------------------------
  for (const [id, cost] of bundle.otherCosts) {
    const v = vis.otherCosts.get(id) ?? 'masked'
    if (v === 'masked') {
      allNodes.set(nodeIdOf('business_cost', id), makeMaskedNode('business_cost', id, 'pacta', 'cost'))
      continue
    }
    const entries = bundle.otherCostEntriesByItem.get(id) ?? []
    const allocs = bundle.otherCostAllocsByItem.get(id) ?? []
    const ledgers = bundle.otherCostLedgerByItem.get(id) ?? []

    let estimateSum = ZERO_DEC
    let actualSum = ZERO_DEC
    let offsetSum = ZERO_DEC
    for (const ent of entries) {
      const amt = parseMoney(ent.amount)
      if (ent.entry_type === 'estimate') estimateSum = estimateSum.add(amt)
      else if (ent.entry_type === 'actual') actualSum = actualSum.add(amt)
      else if (ent.entry_type === 'offset') offsetSum = offsetSum.add(amt)
    }
    const effectiveNet = toMoneyStr(estimateSum.add(actualSum).subtract(offsetSum))
    const isReconciled = actualSum.units > 0n
    const isPartiallyMasked = v === 'partially_masked'

    const locks: LineageLockTag[] = []
    if (isReconciled) locks.push({ code: 'cost_reconciled', label: '费用已实绩对账锁账' })
    if ((confirmedStmtBySourceKey.get(`other_cost_item:${id}`) ?? []).length > 0) {
      locks.push({ code: 'statement_confirmed', label: '对账单已确认锁账' })
    }

    // Compute visible-only allocated share when partially masked (prevent subtraction side-channel!)
    let visibleAllocatedShare = ZERO_DEC
    for (const a of allocs) {
      const targetExecIds = uniq([
        a.legacy_execution_id,
        ...(a.fulfillment_line_id ? execsByFulfillmentLine.get(a.fulfillment_line_id) ?? [] : []),
      ])
      if (targetExecIds.some((eid) => vis.executions.get(eid) === 'visible')) {
        visibleAllocatedShare = visibleAllocatedShare.add(parseMoney(a.allocated_amount))
      }
    }

    const amounts: LineageMoneyItem[] = isPartiallyMasked
      ? [
          {
            label: '本权限范围分摊额',
            amount: toMoneyStr(visibleAllocatedShare),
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
    if (cost.currency && primaryCurrency && cost.currency !== primaryCurrency) {
      badges.push({ label: `异币 ${cost.currency}`, tone: 'warning' })
    }

    const details: Array<{ label: string; value: string }> = [
      { label: '费用编号', value: cost.code ?? id.slice(0, 8) },
      { label: '类型 / 承担方', value: `${typeLabel} · ${borneLabel}` },
      { label: '挂靠方式', value: scopeLabel },
    ]
    if (!isPartiallyMasked) {
      details.push({
        label: '追加分录 (预估+实绩-冲抵)',
        value: `${toMoneyStr(estimateSum)} + ${toMoneyStr(actualSum)} - ${toMoneyStr(offsetSum)} = ${effectiveNet} ${cost.currency}`,
      })
      if (ledgers.length > 0) {
        const crossMonthAdjust = ledgers.filter((l) => l.entry_kind === 'reconcile_delta')
        if (crossMonthAdjust.length > 0) {
          const deltaSum = crossMonthAdjust.reduce((acc, row) => acc.add(parseMoney(row.delta_amount)), ZERO_DEC)
          details.push({ label: '跨月核平调差', value: `${toMoneyStr(deltaSum)} ${cost.currency}` })
        }
      }
    } else {
      details.push({ label: '权限说明', value: '该费用跨多归组拼车分摊，已隐去他组明细与整单总额' })
    }

    allNodes.set(nodeIdOf('business_cost', id), {
      id: nodeIdOf('business_cost', id),
      kind: 'business_cost',
      entityId: id,
      lane: 'pacta',
      dimension: 'cost',
      isAnchor: anchorNodeId === nodeIdOf('business_cost', id),
      masked: false,
      partiallyMasked: isPartiallyMasked,
      code: cost.code || cost.reference_no || `BC-${id.slice(0, 6)}`,
      title: cost.label || typeLabel,
      subtitle: `${borneLabel} · ${scopeLabel}`,
      statusLabel: isReconciled ? '已实绩核平' : '预估态',
      statusTone: isReconciled ? 'ok' : 'warning',
      dateLabel: entries[0] ? toDateOnly(entries[0].occurred_on) : null,
      ownEntityName: cost.own_entity_id ? bundle.ownEntityNames.get(cost.own_entity_id) ?? null : null,
      counterpartyName: cost.payee_party_id ? bundle.partyNames.get(cost.payee_party_id) ?? null : null,
      currency: cost.currency,
      isForeignCurrency: Boolean(cost.currency && primaryCurrency && cost.currency !== primaryCurrency),
      hasMissingValue: entries.length === 0,
      waterline: null,
      amounts,
      locks,
      badges,
      details,
    })
  }

  // -------------------------------------------------------------------------
  // 5. Contract Amount Items (Special compensations / penalties / adjustments)
  // -------------------------------------------------------------------------
  for (const [id, item] of bundle.amountItems) {
    const v = vis.amountItems.get(id) ?? 'masked'
    if (v === 'masked') {
      allNodes.set(nodeIdOf('contract_amount_item', id), makeMaskedNode('contract_amount_item', id, 'richer', 'settlement'))
      continue
    }
    const statusMeta = AMOUNT_STATUS_META[item.status] ?? { label: item.status, tone: 'neutral' as const }
    const locks: LineageLockTag[] =
      item.status === 'confirmed' || item.status === 'received' || item.status === 'paid'
        ? [{ code: 'amount_item_confirmed', label: '特殊单已财务确认锁账' }]
        : []
    allNodes.set(nodeIdOf('contract_amount_item', id), {
      id: nodeIdOf('contract_amount_item', id),
      kind: 'contract_amount_item',
      entityId: id,
      lane: 'richer',
      dimension: 'settlement',
      isAnchor: anchorNodeId === nodeIdOf('contract_amount_item', id),
      masked: false,
      partiallyMasked: false,
      code: `SP-${id.slice(0, 6)}`,
      title: AMOUNT_TYPE_LABELS[item.amount_type] ?? item.amount_type,
      subtitle: item.reason || null,
      statusLabel: statusMeta.label,
      statusTone: statusMeta.tone,
      dateLabel: toDateOnly(item.occurred_on),
      ownEntityName: null,
      counterpartyName: null,
      currency: item.currency,
      isForeignCurrency: Boolean(item.currency && primaryCurrency && item.currency !== primaryCurrency),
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
    })
  }

  // -------------------------------------------------------------------------
  // 6. AR/AP Statements
  // -------------------------------------------------------------------------
  for (const [id, stmt] of bundle.statements) {
    const v = vis.statements.get(id) ?? 'masked'
    if (v === 'masked') {
      allNodes.set(nodeIdOf('statement', id), makeMaskedNode('statement', id, 'richer', 'settlement'))
      continue
    }
    const isPartiallyMasked = v === 'partially_masked'
    const lines = stmtLinesByStmtId.get(id) ?? []
    const statusMeta = STATEMENT_STATUS_META[stmt.status] ?? { label: stmt.status, tone: 'neutral' as const }
    const dirLabel = stmt.direction === 'receivable' ? '应收对账单' : '应付对账单'

    let visibleLineSum = ZERO_DEC
    for (const l of lines) {
      const sv =
        l.source_type === 'execution_sale' || l.source_type === 'execution_purchase'
          ? vis.executions.get(l.source_id)
          : l.source_type === 'other_cost_item'
            ? vis.otherCosts.get(l.source_id)
            : l.source_type === 'contract_amount_item'
              ? vis.amountItems.get(l.source_id)
              : 'masked'
      if (sv === 'visible') {
        visibleLineSum = visibleLineSum.add(parseMoney(l.confirmed_line_amount))
      }
    }

    const totalAmt = stmt.confirmed_gross_amount ?? toMoneyStr(lines.reduce((acc, l) => acc.add(parseMoney(l.confirmed_line_amount)), ZERO_DEC))
    const remainingAmt = subMoneyStr(totalAmt, stmt.settled_amount)

    const amounts: LineageMoneyItem[] = isPartiallyMasked
      ? [
          { label: '本权限范围对账额', amount: toMoneyStr(visibleLineSum), currency: stmt.currency, emphasis: 'primary' },
          { label: '对账单总额', amount: null, currency: stmt.currency, missingReason: '跨归组合包对账单，整单总额已局部遮罩' },
        ]
      : [
          { label: '对账总额', amount: safeMoneyStr(totalAmt), currency: stmt.currency, emphasis: 'primary' },
          { label: '已开票', amount: safeMoneyStr(stmt.invoiced_amount), currency: stmt.currency, emphasis: 'secondary' },
          { label: '已核销', amount: safeMoneyStr(stmt.settled_amount), currency: stmt.currency, emphasis: 'positive' },
          { label: '剩余敞口', amount: remainingAmt, currency: stmt.currency, emphasis: parseMoney(remainingAmt).units > 0n ? 'negative' : 'secondary' },
        ]

    const locks: LineageLockTag[] =
      stmt.status === 'confirmed' ? [{ code: 'statement_confirmed', label: `已确认锁账 v${stmt.current_revision}` }] : []

    allNodes.set(nodeIdOf('statement', id), {
      id: nodeIdOf('statement', id),
      kind: 'statement',
      entityId: id,
      lane: 'richer',
      dimension: 'settlement',
      isAnchor: anchorNodeId === nodeIdOf('statement', id),
      masked: false,
      partiallyMasked: isPartiallyMasked,
      code: stmt.code,
      title: `${dirLabel} · ${stmt.code}`,
      subtitle: `${toDateOnly(stmt.period_start) ?? '—'} ~ ${toDateOnly(stmt.period_end) ?? '—'}`,
      statusLabel: statusMeta.label,
      statusTone: statusMeta.tone,
      dateLabel: toDateOnly(stmt.period_end),
      ownEntityName: bundle.ownEntityNames.get(stmt.own_entity_id) ?? null,
      counterpartyName: bundle.partyNames.get(stmt.party_id) ?? null,
      currency: stmt.currency,
      isForeignCurrency: Boolean(stmt.currency && primaryCurrency && stmt.currency !== primaryCurrency),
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
    })
  }

  // -------------------------------------------------------------------------
  // 7. AR/AP Invoices (Normal Blue & Red Credit)
  // -------------------------------------------------------------------------
  const allocsByInv = new Map<string, InvoiceAllocRow[]>()
  for (const a of bundle.invoiceAllocs) {
    const arr = allocsByInv.get(a.invoice_id) ?? []
    arr.push(a)
    allocsByInv.set(a.invoice_id, arr)
  }

  for (const [id, inv] of bundle.invoices) {
    const v = vis.invoices.get(id) ?? 'masked'
    if (v === 'masked') {
      allNodes.set(nodeIdOf('invoice', id), makeMaskedNode('invoice', id, 'richer', 'invoice'))
      continue
    }
    const isPartiallyMasked = v === 'partially_masked'
    const isRed = inv.invoice_nature === 'red_credit'
    const statusMeta = INVOICE_STATUS_META[inv.status] ?? { label: inv.status, tone: 'neutral' as const }
    const allocs = allocsByInv.get(id) ?? []
    const submissionCode = inv.pacta_submission_id ? bundle.submissionCodeById.get(inv.pacta_submission_id) ?? null : null

    let visibleAllocSum = ZERO_DEC
    for (const a of allocs) {
      let av: EntityVisibility = 'masked'
      if (a.source_type && a.source_id) {
        if (a.source_type === 'execution_sale' || a.source_type === 'execution_purchase') av = vis.executions.get(a.source_id) ?? 'masked'
        else if (a.source_type === 'other_cost_item') av = vis.otherCosts.get(a.source_id) ?? 'masked'
        else if (a.source_type === 'contract_amount_item') av = vis.amountItems.get(a.source_id) ?? 'masked'
      } else if (a.statement_id) av = vis.statements.get(a.statement_id) ?? 'masked'
      else if (a.legal_contract_id) av = vis.contracts.get(a.legal_contract_id) ?? 'masked'
      if (av === 'visible') visibleAllocSum = visibleAllocSum.add(parseMoney(a.allocated_amount))
    }

    const totalAmt = safeMoneyStr(inv.total_amount)
    const unallocatedAmt = totalAmt ? subMoneyStr(totalAmt, inv.allocated_amount) : null

    const amounts: LineageMoneyItem[] = isPartiallyMasked
      ? [
          { label: '本权限范围拆挂额', amount: toMoneyStr(visibleAllocSum), currency: inv.currency, emphasis: 'primary' },
          { label: '价税合计', amount: null, currency: inv.currency, missingReason: '跨归组拆票，整票总额已局部遮罩' },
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
            ? [{ label: `税额${inv.tax_rate ? ` (${inv.tax_rate}%)` : ''}`, amount: safeMoneyStr(inv.tax_amount), currency: inv.currency, emphasis: 'secondary' as const }]
            : []),
          { label: '已核销', amount: safeMoneyStr(inv.settled_amount), currency: inv.currency, emphasis: 'positive' },
        ]

    const locks: LineageLockTag[] = settledInvoiceIds.has(id)
      ? [{ code: 'payment_settled', label: '发票已核销收付款' }]
      : []

    const badges: Array<{ label: string; tone: LineageTone }> = [
      { label: isRed ? '红字发票(红冲)' : inv.direction === 'receivable' ? '销项蓝票' : '进项蓝票', tone: isRed ? 'danger' : 'info' },
    ]
    if (submissionCode) badges.push({ label: `Pacta 交票 ${submissionCode}`, tone: 'neutral' })
    if (isPartiallyMasked) badges.push({ label: '跨组拆票局部遮罩', tone: 'warning' })

    allNodes.set(nodeIdOf('invoice', id), {
      id: nodeIdOf('invoice', id),
      kind: 'invoice',
      entityId: id,
      lane: 'richer',
      dimension: 'invoice',
      isAnchor: anchorNodeId === nodeIdOf('invoice', id),
      masked: false,
      partiallyMasked: isPartiallyMasked,
      code: inv.code,
      title: `发票 ${inv.invoice_number}`,
      subtitle: submissionCode ? `来源交票 ${submissionCode}` : inv.invoice_code ? `代码 ${inv.invoice_code}` : null,
      statusLabel: isRed ? '红字冲销' : statusMeta.label,
      statusTone: isRed ? 'danger' : statusMeta.tone,
      dateLabel: toDateOnly(inv.issue_date),
      ownEntityName: bundle.ownEntityNames.get(inv.own_entity_id) ?? null,
      counterpartyName: bundle.partyNames.get(inv.party_id) ?? null,
      currency: inv.currency,
      isForeignCurrency: Boolean(inv.currency && primaryCurrency && inv.currency !== primaryCurrency),
      hasMissingValue: totalAmt === null,
      waterline: !isPartiallyMasked && totalAmt && !isRed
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
        { label: '来源渠道', value: inv.source_channel === 'pacta_submission' ? `Pacta 交票 (${submissionCode ?? '—'})` : inv.source_channel },
        ...(!isPartiallyMasked && inv.tax_exclusive_amount !== null
          ? [{ label: '不含税金额', value: `${safeMoneyStr(inv.tax_exclusive_amount)} ${inv.currency}` }]
          : []),
      ],
    })
  }

  // -------------------------------------------------------------------------
  // 8. AR/AP Payments
  // -------------------------------------------------------------------------
  const allocsByPay = new Map<string, PaymentAllocRow[]>()
  for (const a of bundle.paymentAllocs) {
    const arr = allocsByPay.get(a.payment_id) ?? []
    arr.push(a)
    allocsByPay.set(a.payment_id, arr)
  }

  for (const [id, pay] of bundle.payments) {
    const v = vis.payments.get(id) ?? 'masked'
    if (v === 'masked') {
      allNodes.set(nodeIdOf('payment', id), makeMaskedNode('payment', id, 'richer', 'settlement'))
      continue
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
    const allocs = allocsByPay.get(id) ?? []
    let visibleAllocSum = ZERO_DEC
    for (const a of allocs) {
      let av: EntityVisibility = 'masked'
      if (a.invoice_id) av = vis.invoices.get(a.invoice_id) ?? 'masked'
      else if (a.statement_id) av = vis.statements.get(a.statement_id) ?? 'masked'
      else if (a.source_type && a.source_id) {
        if (a.source_type === 'execution_sale' || a.source_type === 'execution_purchase') av = vis.executions.get(a.source_id) ?? 'masked'
        else if (a.source_type === 'other_cost_item') av = vis.otherCosts.get(a.source_id) ?? 'masked'
        else if (a.source_type === 'contract_amount_item') av = vis.amountItems.get(a.source_id) ?? 'masked'
      }
      if (av === 'visible') visibleAllocSum = visibleAllocSum.add(parseMoney(a.allocated_amount))
    }

    const totalAmt = safeMoneyStr(pay.total_amount)
    const remainingAmt = subMoneyStr(pay.total_amount, addMoneyStr(pay.allocated_amount, pay.refunded_amount))

    const amounts: LineageMoneyItem[] = isPartiallyMasked
      ? [
          { label: '本权限范围核销额', amount: toMoneyStr(visibleAllocSum), currency: pay.currency, emphasis: 'primary' },
          { label: '水单总额', amount: null, currency: pay.currency, missingReason: '跨归组核销水单，整单总额已局部遮罩' },
        ]
      : [
          { label: '水单总额', amount: totalAmt, currency: pay.currency, emphasis: 'primary' },
          { label: '已核销', amount: safeMoneyStr(pay.allocated_amount), currency: pay.currency, emphasis: 'positive' },
          { label: '未核销余额', amount: remainingAmt, currency: pay.currency, emphasis: 'secondary' },
        ]

    allNodes.set(nodeIdOf('payment', id), {
      id: nodeIdOf('payment', id),
      kind: 'payment',
      entityId: id,
      lane: 'richer',
      dimension: 'settlement',
      isAnchor: anchorNodeId === nodeIdOf('payment', id),
      masked: false,
      partiallyMasked: isPartiallyMasked,
      code: pay.code,
      title: `${kindLabel} · ${pay.code}`,
      subtitle: pay.bank_reference ? `流水号 ${pay.bank_reference}` : null,
      statusLabel: statusMeta.label,
      statusTone: statusMeta.tone,
      dateLabel: toDateOnly(pay.payment_date),
      ownEntityName: bundle.ownEntityNames.get(pay.own_entity_id) ?? null,
      counterpartyName: bundle.partyNames.get(pay.party_id) ?? null,
      currency: pay.currency,
      isForeignCurrency: Boolean(pay.currency && primaryCurrency && pay.currency !== primaryCurrency),
      hasMissingValue: false,
      waterline: !isPartiallyMasked && totalAmt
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
    })
  }

  // =========================================================================
  // Build Edges (strictly masking labels when touching masked nodes)
  // =========================================================================
  const isNodeMasked = (nodeId: string) => allNodes.get(nodeId)?.masked === true

  // Deal -> Contract
  for (const c of bundle.contracts.values()) {
    if (c.deal_id) {
      const s = nodeIdOf('deal', c.deal_id)
      const t = nodeIdOf('contract', c.id)
      const m = isNodeMasked(s) || isNodeMasked(t)
      addEdge({
        id: `e:deal_contract:${c.deal_id}:${c.id}`,
        source: s,
        target: t,
        relation: 'deal_contains_contract',
        label: m ? '跨权限关联' : c.direction === 'purchase' ? '采购合同' : '销售合同',
        style: 'solid',
        dimension: 'contract',
        masked: m,
      })
    }
    // Parent -> Addendum / Child contract
    if (c.parent_contract_id) {
      const s = nodeIdOf('contract', c.parent_contract_id)
      const t = nodeIdOf('contract', c.id)
      const m = isNodeMasked(s) || isNodeMasked(t)
      const isOverride = c.addendum_mode === 'override'
      addEdge({
        id: `e:contract_parent:${c.parent_contract_id}:${c.id}`,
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

  // Contract M2M links (Purchase <-> Sale)
  for (const link of bundle.contractLinks) {
    const s = nodeIdOf('contract', link.purchase_contract_id)
    const t = nodeIdOf('contract', link.sale_contract_id)
    const m = isNodeMasked(s) || isNodeMasked(t)
    addEdge({
      id: `e:contract_link:${link.purchase_contract_id}:${link.sale_contract_id}`,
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
  for (const c of bundle.contracts.values()) {
    if (c.folio_contract_id) contractIdByFolioId.set(c.folio_contract_id, c.id)
  }
  for (const fl of bundle.folioSupplyLinks) {
    if (!fl.purchase_contract_id) continue
    const buyId = contractIdByFolioId.get(fl.purchase_contract_id)
    const saleId = contractIdByFolioId.get(fl.sales_contract_id)
    if (!buyId || !saleId) continue
    const s = nodeIdOf('contract', buyId)
    const t = nodeIdOf('contract', saleId)
    const m = isNodeMasked(s) || isNodeMasked(t)
    addEdge({
      id: `e:supply_link:${buyId}:${saleId}`,
      source: s,
      target: t,
      relation: 'supply_allocation',
      label: m ? '跨权限关联' : fl.planned_quantity ? `计划配货 ${fl.planned_quantity}${fl.planned_unit ?? ''}` : '计划配货',
      style: 'dashed',
      dimension: 'contract',
      masked: m,
    })
  }

  // Contract -> Execution
  for (const e of bundle.executions.values()) {
    const execNodeId = nodeIdOf('execution', e.id)
    const isTrace = e.purchase_fulfillment_role === 'inventory_cost_trace'
    if (e.purchase_contract_id) {
      const s = nodeIdOf('contract', e.purchase_contract_id)
      const m = isNodeMasked(s) || isNodeMasked(execNodeId)
      addEdge({
        id: `e:buy_exec:${e.purchase_contract_id}:${e.id}`,
        source: s,
        target: execNodeId,
        relation: isTrace ? 'inventory_cost_trace' : 'purchase_fulfillment',
        label: m ? '跨权限关联' : isTrace ? '备库溯源(不扣额)' : `采购履约 ${e.quantity}${e.quantity_unit ?? ''}`,
        style: isTrace ? 'dashed' : 'solid',
        dimension: 'fulfillment',
        masked: m,
      })
    }
    if (e.sale_contract_id) {
      const s = nodeIdOf('contract', e.sale_contract_id)
      const m = isNodeMasked(s) || isNodeMasked(execNodeId)
      addEdge({
        id: `e:sale_exec:${e.sale_contract_id}:${e.id}`,
        source: s,
        target: execNodeId,
        relation: 'sale_fulfillment',
        label: m ? '跨权限关联' : `销售履约 ${e.quantity}${e.quantity_unit ?? ''}`,
        style: 'solid',
        dimension: 'fulfillment',
        masked: m,
      })
    } else if (!e.purchase_contract_id && e.deal_id) {
      const s = nodeIdOf('deal', e.deal_id)
      const m = isNodeMasked(s) || isNodeMasked(execNodeId)
      addEdge({
        id: `e:deal_exec:${e.deal_id}:${e.id}`,
        source: s,
        target: execNodeId,
        relation: 'deal_execution',
        label: m ? '跨权限关联' : '归组执行',
        style: 'solid',
        dimension: 'fulfillment',
        masked: m,
      })
    }
  }

  // Business Costs -> Executions / Contracts / Deals
  for (const cost of bundle.otherCosts.values()) {
    const costNodeId = nodeIdOf('business_cost', cost.id)
    const entries = bundle.otherCostEntriesByItem.get(cost.id) ?? []
    const isReconciled = entries.some((e) => e.entry_type === 'actual')
    const allocs = bundle.otherCostAllocsByItem.get(cost.id) ?? []
    let linkedAnyOrder = false

    for (const a of allocs) {
      const targetExecIds = uniq([
        a.legacy_execution_id,
        ...(a.fulfillment_line_id ? execsByFulfillmentLine.get(a.fulfillment_line_id) ?? [] : []),
      ])
      for (const eid of targetExecIds) {
        const t = nodeIdOf('execution', eid)
        const m = isNodeMasked(costNodeId) || isNodeMasked(t)
        linkedAnyOrder = true
        addEdge({
          id: `e:cost_exec:${cost.id}:${eid}`,
          source: costNodeId,
          target: t,
          relation: 'cost_allocated_to_order',
          label: m ? '跨权限分摊' : `分摊 ${safeMoneyStr(a.allocated_amount) ?? '—'} ${cost.currency}`,
          style: isReconciled ? 'solid' : 'dashed',
          dimension: 'cost',
          masked: m,
        })
      }
    }

    const contractLinks = bundle.otherCostContractsByItem.get(cost.id) ?? []
    const costContractIds = uniq([cost.contract_id, ...contractLinks.map((r) => r.legal_contract_id)])
    for (const cid of costContractIds) {
      if (linkedAnyOrder && cost.allocation_scope === 'order_allocated') continue
      const s = nodeIdOf('contract', cid)
      const m = isNodeMasked(s) || isNodeMasked(costNodeId)
      addEdge({
        id: `e:contract_cost:${cid}:${cost.id}`,
        source: s,
        target: costNodeId,
        relation: 'cost_attached_to_contract',
        label: m ? '跨权限关联' : '合同费用',
        style: isReconciled ? 'solid' : 'dashed',
        dimension: 'cost',
        masked: m,
      })
    }

    if (!linkedAnyOrder && costContractIds.length === 0 && cost.deal_id) {
      const s = nodeIdOf('deal', cost.deal_id)
      const m = isNodeMasked(s) || isNodeMasked(costNodeId)
      addEdge({
        id: `e:deal_cost:${cost.deal_id}:${cost.id}`,
        source: s,
        target: costNodeId,
        relation: 'cost_attached_to_deal',
        label: m ? '跨权限关联' : '归组费用',
        style: isReconciled ? 'solid' : 'dashed',
        dimension: 'cost',
        masked: m,
      })
    }
  }

  // Contract Amount Items -> Execution / Contract
  for (const item of bundle.amountItems.values()) {
    const itemNodeId = nodeIdOf('contract_amount_item', item.id)
    const srcNodeId = item.execution_id ? nodeIdOf('execution', item.execution_id) : nodeIdOf('contract', item.contract_id)
    const m = isNodeMasked(srcNodeId) || isNodeMasked(itemNodeId)
    addEdge({
      id: `e:src_amount_item:${srcNodeId}:${item.id}`,
      source: srcNodeId,
      target: itemNodeId,
      relation: 'special_amount_adjustment',
      label: m ? '跨权限关联' : `${safeMoneyStr(item.amount) ?? '—'} ${item.currency}`,
      style: 'solid',
      dimension: 'settlement',
      masked: m,
    })
  }

  const sourceNodeIdFromRef = (sourceType: string | null, sourceId: string | null): string | null => {
    if (!sourceType || !sourceId) return null
    if (sourceType === 'execution_sale' || sourceType === 'execution_purchase') return nodeIdOf('execution', sourceId)
    if (sourceType === 'other_cost_item') return nodeIdOf('business_cost', sourceId)
    if (sourceType === 'contract_amount_item') return nodeIdOf('contract_amount_item', sourceId)
    return null
  }

  // Sources -> Statements (+ Reverse Lock Edge when confirmed!)
  for (const l of bundle.statementLines) {
    const stmt = bundle.statements.get(l.statement_id)
    if (!stmt) continue
    const srcNode = sourceNodeIdFromRef(l.source_type, l.source_id)
    if (!srcNode) continue
    const stmtNode = nodeIdOf('statement', l.statement_id)
    const m = isNodeMasked(srcNode) || isNodeMasked(stmtNode)
    addEdge({
      id: `e:src_stmt:${srcNode}:${l.statement_id}:${l.source_type}`,
      source: srcNode,
      target: stmtNode,
      relation: 'statement_includes_source',
      label: m ? '跨权限入账' : `${safeMoneyStr(l.confirmed_line_amount) ?? '—'} ${stmt.currency}`,
      style: 'solid',
      dimension: 'settlement',
      masked: m,
    })
    if (stmt.status === 'confirmed' && !m) {
      addEdge({
        id: `e:lock_stmt:${l.statement_id}:${srcNode}`,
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

  // Invoices <-> Sources / Statements / Contracts & Red Credit -> Original Blue Invoice
  for (const inv of bundle.invoices.values()) {
    const invNode = nodeIdOf('invoice', inv.id)
    if (inv.original_invoice_id) {
      const origNode = nodeIdOf('invoice', inv.original_invoice_id)
      const m = isNodeMasked(invNode) || isNodeMasked(origNode)
      addEdge({
        id: `e:red_invoice:${inv.id}:${inv.original_invoice_id}`,
        source: invNode,
        target: origNode,
        relation: 'red_credit_offsets_invoice',
        label: m ? '红字冲销' : `红冲 ${safeMoneyStr(inv.total_amount) ?? '—'} ${inv.currency}`,
        style: 'dashdot',
        dimension: 'invoice',
        masked: m,
      })
    }
  }
  for (const a of bundle.invoiceAllocs) {
    const inv = bundle.invoices.get(a.invoice_id)
    if (!inv) continue
    const invNode = nodeIdOf('invoice', a.invoice_id)
    const targetNode =
      sourceNodeIdFromRef(a.source_type, a.source_id) ??
      (a.statement_id ? nodeIdOf('statement', a.statement_id) : null) ??
      (a.legal_contract_id ? nodeIdOf('contract', a.legal_contract_id) : null)
    if (!targetNode) continue
    const m = isNodeMasked(invNode) || isNodeMasked(targetNode)
    addEdge({
      id: `e:src_inv:${targetNode}:${a.invoice_id}:${a.id}`,
      source: targetNode,
      target: invNode,
      relation: 'invoice_allocation',
      label: m ? '跨权限拆票' : `拆票 ${safeMoneyStr(a.allocated_amount) ?? '—'} ${inv.currency}`,
      style: 'solid',
      dimension: 'invoice',
      masked: m,
    })
  }

  // Payments -> Invoices / Statements / Sources / Refund target
  for (const a of bundle.paymentAllocs) {
    const pay = bundle.payments.get(a.payment_id)
    if (!pay) continue
    const payNode = nodeIdOf('payment', a.payment_id)
    const targetNode =
      (a.invoice_id ? nodeIdOf('invoice', a.invoice_id) : null) ??
      (a.statement_id ? nodeIdOf('statement', a.statement_id) : null) ??
      sourceNodeIdFromRef(a.source_type, a.source_id) ??
      (a.target_payment_id ? nodeIdOf('payment', a.target_payment_id) : null)
    if (!targetNode) continue
    const m = isNodeMasked(payNode) || isNodeMasked(targetNode)
    addEdge({
      id: `e:target_pay:${targetNode}:${a.payment_id}:${a.id}`,
      source: targetNode,
      target: payNode,
      relation: 'payment_settlement',
      label: m ? '跨权限核销' : `核销 ${safeMoneyStr(a.allocated_amount) ?? '—'} ${pay.currency}`,
      style: 'solid',
      dimension: 'settlement',
      masked: m,
    })
  }

  // =========================================================================
  // Summary Calculation (Strict currency separation & null never coerced to 0!)
  // =========================================================================
  const revBuckets = new Map<string, ReturnType<typeof parseMoney>>()
  const buyBuckets = new Map<string, ReturnType<typeof parseMoney>>()
  const costBuckets = new Map<string, ReturnType<typeof parseMoney>>()
  const marginBuckets = new Map<string, ReturnType<typeof parseMoney> | null>()
  const marginMissingReason = new Map<string, string>()
  const invBuckets = new Map<string, ReturnType<typeof parseMoney>>()
  const settleBuckets = new Map<string, ReturnType<typeof parseMoney>>()
  let hasMissingValuation = false

  const addBucket = (map: Map<string, ReturnType<typeof parseMoney>>, currency: string, amount: string) => {
    const prev = map.get(currency) ?? ZERO_DEC
    map.set(currency, prev.add(parseMoney(amount)))
  }

  for (const [id, exec] of bundle.executions) {
    if (vis.executions.get(id) !== 'visible') continue
    const snap = bundle.profitSnapshots.get(id)
    const saleC = exec.sale_contract_id ? bundle.contracts.get(exec.sale_contract_id) : null
    const buyC = exec.purchase_contract_id ? bundle.contracts.get(exec.purchase_contract_id) : null
    const curr = saleC?.currency ?? buyC?.currency ?? (exec.deal_id ? bundle.deals.get(exec.deal_id)?.currency : null)
    const crossCurrNoFx = Boolean(saleC?.currency && buyC?.currency && saleC.currency !== buyC.currency && !exec.explicit_fx_rate)

    if (!snap || !curr || crossCurrNoFx) {
      hasMissingValuation = true
      if (curr) {
        marginBuckets.set(curr, null)
        marginMissingReason.set(curr, crossCurrNoFx ? '存在异币未锁汇单据，毛利置空不补 0' : '存在待补定价/缺利润快照单据，毛利置空不补 0')
      }
      continue
    }
    addBucket(revBuckets, curr, snap.revenue_amount)
    addBucket(buyBuckets, curr, snap.purchase_cost_amount)
    if (parseMoney(snap.freight_cost_amount).units > 0n) {
      addBucket(costBuckets, curr, snap.freight_cost_amount)
    }
    if (marginBuckets.get(curr) !== null) {
      const prev = marginBuckets.get(curr) ?? ZERO_DEC
      marginBuckets.set(curr, prev.add(parseMoney(snap.contribution_margin_amount)))
    }
  }

  // Contract-only company business costs (anti-double-counting via isCompanyContractOnlyBusinessCost)
  for (const [id, cost] of bundle.otherCosts) {
    if (vis.otherCosts.get(id) !== 'visible') continue
    const entries = bundle.otherCostEntriesByItem.get(id) ?? []
    if (!entries.length) continue
    let net = ZERO_DEC
    for (const ent of entries) {
      const amt = parseMoney(ent.amount)
      if (ent.entry_type === 'estimate' || ent.entry_type === 'actual') net = net.add(amt)
      else if (ent.entry_type === 'offset') net = net.subtract(amt)
    }
    if (
      isCompanyContractOnlyBusinessCost({
        borneBy: cost.borne_by,
        allocationScope: cost.allocation_scope,
      })
    ) {
      addBucket(costBuckets, cost.currency, toMoneyStr(net))
      if (marginBuckets.has(cost.currency) && marginBuckets.get(cost.currency) !== null) {
        marginBuckets.set(cost.currency, marginBuckets.get(cost.currency)!.subtract(net))
      }
    }
  }

  for (const [id, inv] of bundle.invoices) {
    if (vis.invoices.get(id) !== 'visible' || inv.status === 'voided') continue
    if (inv.total_amount !== null) addBucket(invBuckets, inv.currency, inv.total_amount)
  }
  for (const [id, pay] of bundle.payments) {
    if (vis.payments.get(id) !== 'visible' || pay.status === 'voided') continue
    addBucket(settleBuckets, pay.currency, pay.allocated_amount)
  }

  const toBuckets = (map: Map<string, ReturnType<typeof parseMoney>>): CurrencyBucketTotal[] =>
    [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, val]) => ({ currency, amount: toMoneyStr(val) }))

  const grossMarginByCurrency: CurrencyBucketTotal[] = [...marginBuckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, val]) => ({
      currency,
      amount: val === null ? null : toMoneyStr(val),
      missingReason: val === null ? (marginMissingReason.get(currency) ?? '存在缺失口径，毛利置空不补 0') : null,
    }))

  const maskedNodeCount = [...allNodes.values()].filter((n) => n.masked || n.partiallyMasked).length

  // =========================================================================
  // Deterministic grouping for collapsing (>5 homogeneous non-anchor nodes)
  // =========================================================================
  const nonAnchorByKind = new Map<Exclude<LineageNodeKind, 'collapsed_group'>, LineageNodeDto[]>()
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
      collapsedKind: Exclude<LineageNodeKind, 'collapsed_group'>
      parentAnchorNodeId: string
      sortedNodeIds: string[]
    }
  >()

  for (const [kind, list] of nonAnchorByKind) {
    // Deterministic priority: unmasked first, locked/warning first, newest date first, code asc
    list.sort((a, b) => {
      if (a.masked !== b.masked) return a.masked ? 1 : -1
      if (a.locks.length !== b.locks.length) return b.locks.length - a.locks.length
      if ((a.dateLabel ?? '') !== (b.dateLabel ?? '')) return (b.dateLabel ?? '').localeCompare(a.dateLabel ?? '')
      return a.code.localeCompare(b.code)
    })
    if (list.length > DEFAULT_GROUP_VISIBLE_LIMIT) {
      const groupKey = `${kind}:all`
      collapsedBuckets.set(groupKey, {
        groupKey,
        collapsedKind: kind,
        parentAnchorNodeId: anchorNodeId,
        sortedNodeIds: list.map((n) => n.id),
      })
    }
  }

  const summary: LineageSummaryDto = {
    totalDiscoveredNodes: allNodes.size,
    returnedNodes: allNodes.size,
    collapsedNodeCount: 0,
    maskedNodeCount,
    truncated: false,
    truncationReason: null,
    isMultiCurrency: currencyList.length > 1,
    currencies: currencyList,
    hasMissingValuation,
    revenueByCurrency: toBuckets(revBuckets),
    purchaseCostByCurrency: toBuckets(buyBuckets),
    businessCostByCurrency: toBuckets(costBuckets),
    grossMarginByCurrency,
    invoicedByCurrency: toBuckets(invBuckets),
    settledByCurrency: toBuckets(settleBuckets),
  }

  return {
    anchorNodeId,
    allNodes,
    allEdges: [...edgeMap.values()],
    summary,
    scopeMode: vis.isGlobal ? 'global' : 'reporting_tree',
    hasMaskedNodes: maskedNodeCount > 0,
    collapsedBuckets,
  }
}

const KIND_LABELS: Record<Exclude<LineageNodeKind, 'collapsed_group'>, string> = {
  deal: '合同归组',
  contract: '合同',
  execution: '履约订单',
  business_cost: '业务费用',
  contract_amount_item: '特殊单',
  invoice: '财务发票',
  statement: '账期对账单',
  payment: '收付款水单',
}

const KIND_LANE: Record<Exclude<LineageNodeKind, 'collapsed_group'>, LineageLane> = {
  deal: 'richer',
  contract: 'folio',
  execution: 'pacta',
  business_cost: 'pacta',
  contract_amount_item: 'richer',
  invoice: 'richer',
  statement: 'richer',
  payment: 'richer',
}

const KIND_DIMENSION: Record<Exclude<LineageNodeKind, 'collapsed_group'>, LineageDimension> = {
  deal: 'contract',
  contract: 'contract',
  execution: 'fulfillment',
  business_cost: 'cost',
  contract_amount_item: 'settlement',
  invoice: 'invoice',
  statement: 'settlement',
  payment: 'settlement',
}

function applyCollapseAndCap(state: FullGraphState, maxNodes: number): TradeLineageGraphDto {
  const hiddenNodeIds = new Set<string>()
  const collapsedCards: LineageNodeDto[] = []
  const collapsedEdges: LineageEdgeDto[] = []
  let collapsedNodeCount = 0

  for (const bucket of state.collapsedBuckets.values()) {
    const hiddenIds = bucket.sortedNodeIds.slice(DEFAULT_GROUP_VISIBLE_LIMIT)
    if (!hiddenIds.length) continue
    collapsedNodeCount += hiddenIds.length

    let maskedCount = 0
    const totals = new Map<string, ReturnType<typeof parseMoney>>()
    for (const hid of hiddenIds) {
      hiddenNodeIds.add(hid)
      const n = state.allNodes.get(hid)
      if (!n) continue
      if (n.masked || n.partiallyMasked) {
        maskedCount += 1
        continue
      }
      const primaryAmt = n.amounts.find((a) => a.emphasis === 'primary' && a.amount !== null && a.currency)
      if (primaryAmt && primaryAmt.amount && primaryAmt.currency) {
        const prev = totals.get(primaryAmt.currency) ?? ZERO_DEC
        totals.set(primaryAmt.currency, prev.add(parseMoney(primaryAmt.amount)))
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
      code: `其余 ${hiddenIds.length} 笔${kindLabel}`,
      title: `同构${kindLabel}汇总折叠卡`,
      subtitle: `已展示前 ${DEFAULT_GROUP_VISIBLE_LIMIT} 笔，共 ${bucket.sortedNodeIds.length} 笔`,
      statusLabel: `可展开 +${hiddenIds.length}`,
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
        { label: `折叠 ${hiddenIds.length} 笔`, tone: 'info' },
        ...(maskedCount > 0 ? [{ label: `含 ${maskedCount} 笔已脱敏`, tone: 'neutral' as const }] : []),
      ],
      details: [
        { label: '同类总笔数', value: String(bucket.sortedNodeIds.length) },
        { label: '已展示代表节点', value: String(DEFAULT_GROUP_VISIBLE_LIMIT) },
        { label: '剩余待展开', value: String(hiddenIds.length) },
      ],
      collapsed: {
        groupKey: bucket.groupKey,
        collapsedKind: bucket.collapsedKind,
        totalCount: bucket.sortedNodeIds.length,
        shownCount: DEFAULT_GROUP_VISIBLE_LIMIT,
        remainingCount: hiddenIds.length,
        maskedCount,
        totalsByCurrency,
      },
    })

    collapsedEdges.push({
      id: `e:collapsed:${bucket.parentAnchorNodeId}:${cardId}`,
      source: bucket.parentAnchorNodeId,
      target: cardId,
      relation: 'collapsed_group_summary',
      label: `其余 ${hiddenIds.length} 笔`,
      style: 'dashed',
      dimension: KIND_DIMENSION[bucket.collapsedKind],
      masked: false,
    })
  }

  let keptNodes = [...state.allNodes.values()].filter((n) => !hiddenNodeIds.has(n.id))
  keptNodes = [...keptNodes, ...collapsedCards]

  let truncated = false
  let truncationReason: string | null = null
  if (keptNodes.length > maxNodes) {
    // Always preserve anchor and collapsed cards first, then remaining nodes up to maxNodes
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

export async function queryRicherTradeLineage(
  pool: LineageQueryable,
  actor: RicherActor,
  params: {
    anchorType: string
    anchorId: string
    maxNodes?: number
  },
): Promise<TradeLineageGraphDto> {
  if (!VALID_LINEAGE_ANCHOR_TYPES.has(params.anchorType as LineageAnchorType)) {
    throw new HttpError(400, 'anchorType 无效')
  }
  const anchorType = params.anchorType as LineageAnchorType
  const anchorId = params.anchorId.trim()
  if (!anchorId) throw new HttpError(400, 'anchorId 不能为空')

  const requestedMax = Number.isFinite(params.maxNodes) ? Math.floor(params.maxNodes!) : DEFAULT_MAX_NODES
  const maxNodes = Math.max(10, Math.min(HARD_MAX_NODES, requestedMax))

  const caps = await detectSchemaCapabilities(pool)
  const bundle = await fetchBoundedNeighborhood(pool, caps, anchorType, anchorId)
  const vis = evaluateVisibility(bundle, actor)
  const state = buildFullGraph(bundle, vis, anchorType, anchorId)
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
  if (!VALID_LINEAGE_ANCHOR_TYPES.has(params.anchorType as LineageAnchorType)) {
    throw new HttpError(400, 'anchorType 无效')
  }
  const anchorType = params.anchorType as LineageAnchorType
  const anchorId = params.anchorId.trim()
  const groupKey = params.groupKey.trim()
  if (!anchorId || !groupKey) throw new HttpError(400, 'anchorId 与 groupKey 不能为空')

  const offset = Math.max(0, Number.isFinite(params.offset) ? Math.floor(params.offset!) : DEFAULT_GROUP_VISIBLE_LIMIT)
  const limit = Math.max(1, Math.min(MAX_GROUP_PAGE_LIMIT, Number.isFinite(params.limit) ? Math.floor(params.limit!) : DEFAULT_GROUP_PAGE_LIMIT))

  const caps = await detectSchemaCapabilities(pool)
  const bundle = await fetchBoundedNeighborhood(pool, caps, anchorType, anchorId)
  const vis = evaluateVisibility(bundle, actor)
  const state = buildFullGraph(bundle, vis, anchorType, anchorId)

  const bucket = state.collapsedBuckets.get(groupKey)
  if (!bucket) {
    return {
      groupKey,
      offset,
      limit,
      totalCount: 0,
      remainingCount: 0,
      nodes: [],
      edges: [],
    }
  }

  const pageIds = bucket.sortedNodeIds.slice(offset, offset + limit)
  const pageIdSet = new Set(pageIds)
  const pageNodes = pageIds
    .map((id) => state.allNodes.get(id))
    .filter((n): n is LineageNodeDto => Boolean(n))

  // Return edges touching any newly expanded node
  const pageEdges = state.allEdges.filter((e) => pageIdSet.has(e.source) || pageIdSet.has(e.target))
  const remainingCount = Math.max(0, bucket.sortedNodeIds.length - (offset + pageNodes.length))

  return {
    groupKey,
    offset,
    limit,
    totalCount: bucket.sortedNodeIds.length,
    remainingCount,
    nodes: pageNodes,
    edges: pageEdges,
  }
}
