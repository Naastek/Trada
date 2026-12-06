import type { Pool, QueryResultRow } from 'pg'
import {
  folioEntityShortName,
  folioGroupName,
  folioLocationName,
  folioProductShortOrFullName,
  safeCoreTableColumns,
  safeCoreTableExists,
  toDateOnly,
  type Queryable,
} from '@trada/core-db/folio-read'
import {
  getContractFulfillmentProgress,
  INVOICE_RETURN_REASON_LABELS,
  loadPactaFinanceStatusProjections,
  type InvoiceReturnReasonCode,
  type PactaTargetFinanceStatusBundle,
} from '@trada/core-db/pacta-fulfillment'
import type { PactaActor } from './auth.js'
import { HttpError } from './httpError.js'
import { hasPactaPermission } from './permissions.js'

export type FulfillmentLineageRootKind =
  | 'folio_contract'
  | 'dispatch_batch'
  | 'fulfillment_line'
  | 'other_cost_item'

export interface PactaLineageFinanceMicroStatus {
  reconciliationStatus: 'unreconciled' | 'reconciling' | 'reconciled'
  invoiceStatus: 'uninvoiced' | 'partially_invoiced' | 'invoiced'
  settlementStatus: 'unsettled' | 'partially_settled' | 'settled'
  isLocked: boolean
}

export interface PactaLineageContractNode {
  id: string
  code: string
  title: string
  contractKind: 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other'
  documentNature: 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
  addendumMode: 'incremental' | 'override' | null
  parentContractId: string | null
  status: 'active' | 'archived' | 'deleted'
  customerGroupId: string | null
  customerGroupName: string | null
  ownEntityNames: string[]
  counterpartyEntityNames: string[]
  dealId: string | null
  dealCode: string | null
  dealName: string | null
  effectiveDate: string | null
  expiryDate: string | null
  isRoot: boolean
  products: Array<{
    productId: string
    productName: string
    productSpec: string
    packageUnit: string
    agreedQuantity: number | null
    agreedUnit: string | null
    agreedQtyTon: number | null
    isFrameworkUnlimited: boolean
    orderedPendingPickupBoxQty: number
    pickedUpInTransitBoxQty: number
    receivedBoxQty: number
    remainingAvailableQty: number | null
    remainingAvailableTon: number | null
  }>
}

export interface PactaLineageSupplyLinkEdge {
  id: string
  purchaseContractId: string | null
  salesContractId: string
  productId: string
  productName: string
  deliveryMode: 'port_warehouse' | 'direct_ship'
  costSourceMode: 'contract_tier' | 'warehouse_pool_mwac'
  warehouseName: string | null
  plannedQuantity: number | null
  plannedUnit: string | null
  status: 'active' | 'released'
}

export interface PactaLineageBatchNode {
  id: string
  code: string
  businessType: string
  fulfillmentStatus: string
  attributionStatus: string
  customerGroupId: string | null
  customerGroupName: string | null
  counterpartyName: string | null
  shipFromWarehouseName: string | null
  shipToLocationName: string | null
  orderDate: string | null
  pickupDate: string | null
  actualReceivedDate: string | null
  isRoot: boolean
  focusLineId: string | null
  orderedBoxQty: number
  orderedQtyTon: number | null
  pickupBoxQty: number | null
  pickupQtyTon: number | null
  receivedBoxQty: number | null
  receivedQtyTon: number | null
  varianceBoxQty: number | null
  vehicleCount: number
  vehicles: Array<{
    id: string
    code: string
    vehicleNumber: string | null
    externalSharedTonnage: number | null
  }>
  pickupDocumentCount: number
  deliveryDocumentCount: number
  receiptFileCount: number
  lines: Array<{
    id: string
    lineNo: number
    productId: string
    productName: string
    packageUnit: string
    orderedBoxQty: number
    pickupBoxQty: number | null
    receivedBoxQty: number | null
    varianceBoxQty: number | null
    pickupStatus: string
    receiptStatus: string
    returnDisposition: string | null
    vehicleGroupId: string | null
    vehicleCode: string | null
    financeStatus: {
      receivable: PactaLineageFinanceMicroStatus | null
      payable: PactaLineageFinanceMicroStatus | null
    }
    allocations: Array<{
      id: string
      contractDirection: 'purchase' | 'sale'
      folioContractId: string
      contractCode: string
      allocationMode: 'single' | 'cross_contract_split'
      allocatedOrderedBoxQty: number
      allocatedReceivedBoxQty: number | null
      varianceDisposition: 'keep_open' | 'close_as_fulfilled'
      fulfillmentRole: 'direct_fulfillment' | 'inventory_cost_trace'
      costSourceMode: 'contract_tier' | 'warehouse_pool_mwac'
    }>
  }>
  financeSummary: PactaLineageFinanceMicroStatus
}

export interface PactaLineageBatchCollapsedSummary {
  id: 'batches-collapsed-summary'
  totalCount: number
  visibleCount: number
  remainingCount: number
  nextOffset: number
  totalOrderedBoxQty: number
  totalReceivedBoxQty: number
  stageBreakdown: {
    pendingPickup: number
    inTransit: number
    received: number
    withVariance: number
  }
  lockedCount: number
}

export interface PactaLineageExpenseNode {
  id: string
  code: string | null
  costType: string
  label: string
  allocationScope: 'order_allocated' | 'contract_only'
  allocationBasis: string | null
  borneBy: 'company' | 'supplier' | 'customer'
  status: 'estimated' | 'actual' | 'reconciled'
  dealId: string | null
  dealName: string | null
  isRoot: boolean
  isScopeTruncated: boolean
  contractIds: string[]
  allocations: Array<{
    dispatchBatchId: string | null
    batchCode: string | null
    fulfillmentLineId: string | null
    weightTon: string | null
    weightSource: string
    sharePercent: number | null
    isManualOverride: boolean
  }>
  financeStatus: PactaLineageFinanceMicroStatus
}

export interface PactaLineageInvoiceSubmissionNode {
  id: string
  isOwnSubmission: boolean
  isRedacted: boolean
  code: string | null
  submissionKind: 'sale_invoice' | 'purchase_invoice' | 'freight_invoice'
  status: 'pending_verification' | 'posted' | 'returned' | 'withdrawn'
  returnReasonCode: string | null
  returnReasonLabel: string | null
  invoiceNumber: string | null
  issueDate: string | null
  fileName: string | null
  links: Array<{
    linkKind: 'dispatch_batch' | 'fulfillment_line' | 'vehicle_group' | 'folio_contract' | 'other_cost_item'
    targetId: string
  }>
}

export interface PactaFulfillmentLineageResponse {
  rootKind: FulfillmentLineageRootKind
  rootId: string
  rootLabel: string
  hasPrunedBranches: boolean
  isTruncatedByNodeCap: boolean
  contracts: PactaLineageContractNode[]
  supplyLinks: PactaLineageSupplyLinkEdge[]
  batches: PactaLineageBatchNode[]
  batchCollapsedSummary: PactaLineageBatchCollapsedSummary | null
  expenses: PactaLineageExpenseNode[]
  invoiceSubmissions: PactaLineageInvoiceSubmissionNode[]
}

const DEFAULT_BATCH_LIMIT = 5
const MAX_BATCH_LIMIT = 100
const MAX_CONTRACT_NODES = 40
const MAX_EXPENSE_NODES = 40
const MAX_INVOICE_NODES = 50
const MAX_FAMILY_DEPTH = 3

const DEFAULT_FINANCE_STATUS: PactaLineageFinanceMicroStatus = {
  reconciliationStatus: 'unreconciled',
  invoiceStatus: 'uninvoiced',
  settlementStatus: 'unsettled',
  isLocked: false,
}

interface RawFolioContractRow {
  id: string
  code: string
  title: string
  contractKind: 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other'
  documentNature: 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
  addendumMode: 'incremental' | 'override' | null
  parentContractId: string | null
  status: 'active' | 'archived' | 'deleted'
  customerGroupId: string | null
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  effectiveDate: string | null
  expiryDate: string | null
}

function isGlobalScope(actor: PactaActor): boolean {
  return actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.customer_scope.all')
}

function canAccessGroupStrict(actor: PactaActor, groupId: string | null | undefined): boolean {
  if (isGlobalScope(actor)) return true
  if (actor.customerGroupIds.length === 0) return true
  if (!groupId) return false
  return actor.customerGroupIds.includes(groupId)
}

function canAccessContractNode(
  actor: PactaActor,
  contract: Pick<RawFolioContractRow, 'contractKind' | 'customerGroupId'>,
): boolean {
  if (isGlobalScope(actor) || actor.customerGroupIds.length === 0) return true
  if (contract.customerGroupId) {
    return actor.customerGroupIds.includes(contract.customerGroupId)
  }
  // Shared purchase contracts without a specific customer_group_id are visible as upstream anchors,
  // while downstream sales/order branches are pruned individually by customerGroupIds.
  return contract.contractKind === 'purchase'
}

function canAccessBatch(
  actor: PactaActor,
  batchCustomerGroupId: string | null,
  linkedSaleGroupIds: ReadonlyArray<string | null>,
): boolean {
  if (isGlobalScope(actor) || actor.customerGroupIds.length === 0) return true
  if (batchCustomerGroupId && !actor.customerGroupIds.includes(batchCustomerGroupId)) {
    return false
  }
  for (const gid of linkedSaleGroupIds) {
    if (gid && !actor.customerGroupIds.includes(gid)) return false
  }
  if (!batchCustomerGroupId) {
    return linkedSaleGroupIds.some((gid) => Boolean(gid && actor.customerGroupIds.includes(gid)))
  }
  return true
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function mergeFinanceStatus(
  bundles: ReadonlyArray<PactaTargetFinanceStatusBundle | undefined>,
): PactaLineageFinanceMicroStatus {
  const candidates: PactaLineageFinanceMicroStatus[] = []
  for (const b of bundles) {
    if (b?.receivable) candidates.push(b.receivable)
    if (b?.payable) candidates.push(b.payable)
  }
  if (candidates.length === 0) return { ...DEFAULT_FINANCE_STATUS }

  const reconRank = { unreconciled: 0, reconciling: 1, reconciled: 2 } as const
  const invRank = { uninvoiced: 0, partially_invoiced: 1, invoiced: 2 } as const
  const settleRank = { unsettled: 0, partially_settled: 1, settled: 2 } as const

  let reconciliationStatus = candidates[0]!.reconciliationStatus
  let invoiceStatus = candidates[0]!.invoiceStatus
  let settlementStatus = candidates[0]!.settlementStatus
  const isLocked = candidates.some((c) => c.isLocked)

  if (candidates.some((c) => c.reconciliationStatus !== reconciliationStatus)) {
    const anyReconciledOrReconciling = candidates.some((c) => reconRank[c.reconciliationStatus] > 0)
    reconciliationStatus = anyReconciledOrReconciling ? 'reconciling' : 'unreconciled'
  }
  if (candidates.some((c) => c.invoiceStatus !== invoiceStatus)) {
    const anyInvoiced = candidates.some((c) => invRank[c.invoiceStatus] > 0)
    invoiceStatus = anyInvoiced ? 'partially_invoiced' : 'uninvoiced'
  }
  if (candidates.some((c) => c.settlementStatus !== settlementStatus)) {
    const anySettled = candidates.some((c) => settleRank[c.settlementStatus] > 0)
    settlementStatus = anySettled ? 'partially_settled' : 'unsettled'
  }

  return { reconciliationStatus, invoiceStatus, settlementStatus, isLocked }
}

async function loadRicherToFolioGroupMap(client: Queryable): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  if (!(await safeCoreTableExists(client, 'public', 'folio_source_bindings'))) return map
  const rows = (
    await client.query<QueryResultRow & { source_id: string; folio_record_id: string }>(
      `SELECT source_id, folio_record_id
       FROM public.folio_source_bindings
       WHERE source_table = 'customer_groups'`,
    )
  ).rows
  for (const r of rows) map.set(String(r.source_id), String(r.folio_record_id))
  return map
}

async function attachContractParties(
  pool: Pool,
  contracts: Map<string, RawFolioContractRow>,
): Promise<void> {
  if (contracts.size === 0) return
  const ids = [...contracts.keys()]
  const ph = ids.map((_, i) => `$${i + 1}`).join(', ')
  const partyRows = (
    await pool.query<QueryResultRow & { contract_id: string; entity_id: string; party_side: string }>(
      `SELECT contract_id, entity_id, party_side
       FROM folio.contract_parties
       WHERE contract_id IN (${ph})
       ORDER BY sort_order ASC`,
      ids,
    )
  ).rows
  for (const p of partyRows) {
    const c = contracts.get(String(p.contract_id))
    if (!c) continue
    const eid = String(p.entity_id)
    if (p.party_side === 'own' && !c.ownEntityIds.includes(eid)) {
      c.ownEntityIds.push(eid)
    } else if (p.party_side === 'counterparty' && !c.counterpartyEntityIds.includes(eid)) {
      c.counterpartyEntityIds.push(eid)
    }
  }
}

async function loadContractsByIds(
  pool: Pool,
  ids: ReadonlyArray<string>,
): Promise<Map<string, RawFolioContractRow>> {
  const map = new Map<string, RawFolioContractRow>()
  const unique = [...new Set(ids.filter((id) => id.trim().length > 0))]
  if (unique.length === 0) return map
  const ph = unique.map((_, i) => `$${i + 1}`).join(', ')
  // Strictly zero-amount projection: NEVER select total_amount, currency, tax_rate, or unit_price.
  const rows = (
    await pool.query<QueryResultRow>(
      `SELECT id, code, title, contract_kind, document_nature, addendum_mode,
              parent_contract_id, status, customer_group_id,
              effective_date, expiry_date
       FROM folio.contracts
       WHERE id IN (${ph}) AND status <> 'deleted'`,
      unique,
    )
  ).rows
  for (const r of rows) {
    map.set(String(r.id), {
      id: String(r.id),
      code: String(r.code ?? ''),
      title: String(r.title ?? ''),
      contractKind: (r.contract_kind ?? 'other') as RawFolioContractRow['contractKind'],
      documentNature: (r.document_nature ?? 'formal') as RawFolioContractRow['documentNature'],
      addendumMode: (r.addendum_mode ?? null) as RawFolioContractRow['addendumMode'],
      parentContractId: r.parent_contract_id ? String(r.parent_contract_id) : null,
      status: (r.status ?? 'active') as RawFolioContractRow['status'],
      customerGroupId: r.customer_group_id ? String(r.customer_group_id) : null,
      ownEntityIds: [],
      counterpartyEntityIds: [],
      effectiveDate: toDateOnly(r.effective_date),
      expiryDate: toDateOnly(r.expiry_date),
    })
  }
  await attachContractParties(pool, map)
  return map
}

async function expandContractFamily(
  pool: Pool,
  seedIds: ReadonlyArray<string>,
): Promise<Map<string, RawFolioContractRow>> {
  const loaded = await loadContractsByIds(pool, seedIds)
  let frontier = [...loaded.values()].map((c) => c.parentContractId).filter((id): id is string => Boolean(id && !loaded.has(id)))

  // Walk up parent chain (bounded by MAX_FAMILY_DEPTH)
  for (let depth = 0; depth < MAX_FAMILY_DEPTH && frontier.length > 0 && loaded.size < MAX_CONTRACT_NODES; depth++) {
    const parents = await loadContractsByIds(pool, frontier)
    const nextFrontier: string[] = []
    for (const [pid, p] of parents) {
      if (!loaded.has(pid)) {
        loaded.set(pid, p)
        if (p.parentContractId && !loaded.has(p.parentContractId)) {
          nextFrontier.push(p.parentContractId)
        }
      }
    }
    frontier = nextFrontier
  }

  // Walk down child contracts (bounded by MAX_FAMILY_DEPTH and MAX_CONTRACT_NODES)
  let parentFrontier = [...loaded.keys()]
  for (let depth = 0; depth < MAX_FAMILY_DEPTH && parentFrontier.length > 0 && loaded.size < MAX_CONTRACT_NODES; depth++) {
    const ph = parentFrontier.map((_, i) => `$${i + 1}`).join(', ')
    const childRows = (
      await pool.query<QueryResultRow>(
        `SELECT id, code, title, contract_kind, document_nature, addendum_mode,
                parent_contract_id, status, customer_group_id,
                effective_date, expiry_date
         FROM folio.contracts
         WHERE parent_contract_id IN (${ph}) AND status <> 'deleted'
         LIMIT ${MAX_CONTRACT_NODES}`,
        parentFrontier,
      )
    ).rows
    const nextParents: string[] = []
    for (const r of childRows) {
      const id = String(r.id)
      if (!loaded.has(id) && loaded.size < MAX_CONTRACT_NODES) {
        loaded.set(id, {
          id,
          code: String(r.code ?? ''),
          title: String(r.title ?? ''),
          contractKind: (r.contract_kind ?? 'other') as RawFolioContractRow['contractKind'],
          documentNature: (r.document_nature ?? 'formal') as RawFolioContractRow['documentNature'],
          addendumMode: (r.addendum_mode ?? null) as RawFolioContractRow['addendumMode'],
          parentContractId: r.parent_contract_id ? String(r.parent_contract_id) : null,
          status: (r.status ?? 'active') as RawFolioContractRow['status'],
          customerGroupId: r.customer_group_id ? String(r.customer_group_id) : null,
          ownEntityIds: [],
          counterpartyEntityIds: [],
          effectiveDate: toDateOnly(r.effective_date),
          expiryDate: toDateOnly(r.expiry_date),
        })
        nextParents.push(id)
      }
    }
    parentFrontier = nextParents
  }

  await attachContractParties(pool, loaded)
  return loaded
}

async function loadFolioLabels(
  pool: Pool,
  recordIds: ReadonlyArray<string>,
): Promise<{
  groupNameById: Map<string, string>
  entityNameById: Map<string, string>
  productById: Map<string, { name: string }>
  locationNameById: Map<string, string>
}> {
  const groupNameById = new Map<string, string>()
  const entityNameById = new Map<string, string>()
  const productById = new Map<string, { name: string }>()
  const locationNameById = new Map<string, string>()

  const unique = [...new Set(recordIds.filter((id) => id.trim().length > 0))]
  if (unique.length === 0) {
    return { groupNameById, entityNameById, productById, locationNameById }
  }
  const ph = unique.map((_, i) => `$${i + 1}`).join(', ')
  const rows = (
    await pool.query<QueryResultRow & { id: string; kind: string; code: string | null; fields: Record<string, unknown> | null }>(
      `SELECT id, kind, code, fields FROM folio.records WHERE id IN (${ph})`,
      unique,
    )
  ).rows
  for (const r of rows) {
    const fields = r.fields ?? {}
    if (r.kind === 'groups') {
      groupNameById.set(r.id, folioGroupName(fields) || r.code || r.id)
    } else if (r.kind === 'entities') {
      entityNameById.set(r.id, folioEntityShortName(fields) || r.code || r.id)
    } else if (r.kind === 'products') {
      productById.set(r.id, { name: folioProductShortOrFullName(fields) || r.code || r.id })
    } else if (r.kind === 'locations') {
      locationNameById.set(r.id, folioLocationName(fields) || r.code || r.id)
    }
  }
  return { groupNameById, entityNameById, productById, locationNameById }
}

function extractPreviewStringField(preview: unknown, fieldName: string): string | null {
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)) return null
  const field = (preview as Record<string, unknown>)[fieldName]
  if (!field || typeof field !== 'object' || Array.isArray(field)) return null
  const val = (field as Record<string, unknown>).value
  return typeof val === 'string' && val.trim() ? val.trim() : null
}

export async function loadFulfillmentLineage(
  pool: Pool,
  actor: PactaActor,
  input: {
    rootKind: FulfillmentLineageRootKind
    rootId: string
    batchLimit?: number
    batchOffset?: number
  },
): Promise<PactaFulfillmentLineageResponse> {
  if (!hasPactaPermission(actor, 'pacta.fulfillment.read') && !hasPactaPermission(actor, 'pacta.contracts.read')) {
    throw new HttpError(403, '没有查看履约链路的权限')
  }

  const rootId = input.rootId.trim()
  if (!rootId) {
    throw new HttpError(400, '缺少起点单据 ID（rootId）')
  }

  const batchLimit = Math.min(
    MAX_BATCH_LIMIT,
    Math.max(1, Number.isInteger(input.batchLimit) ? Number(input.batchLimit) : DEFAULT_BATCH_LIMIT),
  )
  const batchOffset = Math.max(0, Number.isInteger(input.batchOffset) ? Number(input.batchOffset) : 0)

  const [hasSupplyLinks, hasOtherCostItems, hasOtherCostEntries, hasOtherCostAllocs, hasOtherCostContracts, hasLegalContracts, hasTradeDeals, hasInvoiceSubmissions, richerToFolioGroup] =
    await Promise.all([
      safeCoreTableExists(pool, 'folio', 'contract_supply_links'),
      safeCoreTableExists(pool, 'public', 'other_cost_items'),
      safeCoreTableExists(pool, 'public', 'other_cost_entries'),
      safeCoreTableExists(pool, 'public', 'other_cost_order_allocations'),
      safeCoreTableExists(pool, 'public', 'other_cost_contracts'),
      safeCoreTableExists(pool, 'public', 'legal_contracts'),
      safeCoreTableExists(pool, 'public', 'trade_deals'),
      safeCoreTableExists(pool, 'pacta', 'invoice_submissions'),
      loadRicherToFolioGroupMap(pool),
    ])

  let hasPrunedBranches = false
  let isTruncatedByNodeCap = false
  let rootLabel = rootId
  let focusBatchId: string | null = null
  let focusLineId: string | null = null

  const seedContractIds = new Set<string>()
  const seedBatchIds = new Set<string>()
  const seedExpenseIds = new Set<string>()

  // ---------------------------------------------------------------------------
  // 1. Validate Root Anchor & Enforce Entry-Level IDOR Guard
  // ---------------------------------------------------------------------------
  if (input.rootKind === 'folio_contract') {
    const contracts = await loadContractsByIds(pool, [rootId])
    const rootContract = contracts.get(rootId)
    if (!rootContract) {
      throw new HttpError(404, '合同不存在或已删除')
    }
    if (!canAccessContractNode(actor, rootContract)) {
      throw new HttpError(403, '无权访问该客户集团的合同履约链路')
    }
    rootLabel = rootContract.title ? `${rootContract.code} · ${rootContract.title}` : rootContract.code
    seedContractIds.add(rootContract.id)
  } else if (input.rootKind === 'dispatch_batch' || input.rootKind === 'fulfillment_line') {
    let resolvedBatchId = rootId
    if (input.rootKind === 'fulfillment_line') {
      const lineRow = (
        await pool.query<QueryResultRow & { dispatch_batch_id: string }>(
          `SELECT dispatch_batch_id FROM pacta.fulfillment_lines WHERE id = $1`,
          [rootId],
        )
      ).rows[0]
      if (!lineRow) throw new HttpError(404, '履约订单明细不存在')
      resolvedBatchId = String(lineRow.dispatch_batch_id)
      focusLineId = rootId
    }
    const batchRow = (
      await pool.query<QueryResultRow>(
        `SELECT id, code, customer_group_id, deleted_at, fulfillment_status
         FROM pacta.dispatch_batches WHERE id = $1`,
        [resolvedBatchId],
      )
    ).rows[0]
    if (!batchRow || batchRow.deleted_at) {
      throw new HttpError(404, '订单批次不存在或已删除')
    }
    const batchAllocRows = (
      await pool.query<QueryResultRow>(
        `SELECT ca.folio_contract_id, ca.contract_direction, fc.customer_group_id AS contract_group_id
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN folio.contracts fc ON fc.id = ca.folio_contract_id
         WHERE fl.dispatch_batch_id = $1 AND ca.allocation_status <> 'cancelled' AND fc.status <> 'deleted'`,
        [resolvedBatchId],
      )
    ).rows
    const linkedSaleGroups = batchAllocRows
      .filter((r) => r.contract_direction === 'sale')
      .map((r) => (r.contract_group_id ? String(r.contract_group_id) : null))
    if (!canAccessBatch(actor, batchRow.customer_group_id ? String(batchRow.customer_group_id) : null, linkedSaleGroups)) {
      throw new HttpError(403, '无权访问该客户集团的订单履约链路')
    }
    focusBatchId = String(batchRow.id)
    rootLabel = String(batchRow.code)
    seedBatchIds.add(focusBatchId)
    for (const r of batchAllocRows) {
      if (r.folio_contract_id) seedContractIds.add(String(r.folio_contract_id))
    }
  } else if (input.rootKind === 'other_cost_item') {
    if (!hasOtherCostItems) {
      throw new HttpError(404, '业务费用记录不存在')
    }
    const itemCols = await safeCoreTableColumns(pool, 'public', 'other_cost_items')
    const hasDeletedCol = itemCols.has('deleted_at')
    const itemRow = (
      await pool.query<QueryResultRow>(
        `SELECT oci.id, oci.code, oci.label, oci.deal_id, oci.contract_id,
                ${hasTradeDeals ? 'td.customer_group_id AS deal_customer_group_id' : 'NULL::text AS deal_customer_group_id'}
         FROM public.other_cost_items oci
         ${hasTradeDeals ? 'LEFT JOIN public.trade_deals td ON td.id = oci.deal_id' : ''}
         WHERE oci.id = $1 ${hasDeletedCol ? 'AND oci.deleted_at IS NULL' : ''}`,
        [rootId],
      )
    ).rows[0]
    if (!itemRow) {
      throw new HttpError(404, '业务费用记录不存在或已删除')
    }

    const allocRows = hasOtherCostAllocs
      ? (
          await pool.query<QueryResultRow>(
            `SELECT a.dispatch_batch_id, a.fulfillment_line_id,
                    COALESCE(db1.id, db2.id) AS resolved_batch_id,
                    COALESCE(db1.customer_group_id, db2.customer_group_id) AS customer_group_id
             FROM public.other_cost_order_allocations a
             LEFT JOIN pacta.dispatch_batches db1 ON db1.id = a.dispatch_batch_id
             LEFT JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
             LEFT JOIN pacta.dispatch_batches db2 ON db2.id = fl.dispatch_batch_id
             WHERE a.cost_item_id = $1`,
            [rootId],
          )
        ).rows
      : []

    const contractRows = hasOtherCostContracts
      ? (
          await pool.query<QueryResultRow>(
            hasLegalContracts
              ? `SELECT occ.folio_contract_id, occ.legal_contract_id,
                        COALESCE(fc1.id, fc2.id) AS resolved_contract_id,
                        COALESCE(fc1.customer_group_id, fc2.customer_group_id) AS customer_group_id,
                        COALESCE(fc1.contract_kind, fc2.contract_kind) AS contract_kind
                 FROM public.other_cost_contracts occ
                 LEFT JOIN folio.contracts fc1 ON fc1.id = occ.folio_contract_id
                 LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
                 LEFT JOIN folio.contracts fc2 ON fc2.id = lc.folio_contract_id
                 WHERE occ.cost_item_id = $1`
              : `SELECT occ.folio_contract_id, occ.legal_contract_id,
                        fc1.id AS resolved_contract_id,
                        fc1.customer_group_id AS customer_group_id,
                        fc1.contract_kind AS contract_kind
                 FROM public.other_cost_contracts occ
                 LEFT JOIN folio.contracts fc1 ON fc1.id = occ.folio_contract_id
                 WHERE occ.cost_item_id = $1`,
            [rootId],
          )
        ).rows
      : []

    if (contractRows.length === 0 && itemRow.contract_id && hasLegalContracts) {
      const fallback = (
        await pool.query<QueryResultRow>(
          `SELECT lc.folio_contract_id AS resolved_contract_id, fc.customer_group_id, fc.contract_kind
           FROM public.legal_contracts lc
           LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
           WHERE lc.id = $1`,
          [itemRow.contract_id],
        )
      ).rows
      contractRows.push(...fallback)
    }

    const dealGroupId = itemRow.deal_customer_group_id
      ? (richerToFolioGroup.get(String(itemRow.deal_customer_group_id)) ?? String(itemRow.deal_customer_group_id))
      : null
    const dealAuthorized = Boolean(dealGroupId && canAccessGroupStrict(actor, dealGroupId))

    let visibleLinkCount = dealAuthorized ? 1 : 0
    for (const a of allocRows) {
      const gid = a.customer_group_id ? String(a.customer_group_id) : null
      if (canAccessGroupStrict(actor, gid)) {
        visibleLinkCount += 1
        if (a.resolved_batch_id) seedBatchIds.add(String(a.resolved_batch_id))
      } else {
        hasPrunedBranches = true
      }
    }
    for (const c of contractRows) {
      const cid = c.resolved_contract_id ? String(c.resolved_contract_id) : null
      if (!cid) continue
      const gid = c.customer_group_id ? String(c.customer_group_id) : null
      const kind = (c.contract_kind ?? 'other') as RawFolioContractRow['contractKind']
      if (canAccessContractNode(actor, { contractKind: kind, customerGroupId: gid })) {
        visibleLinkCount += 1
        seedContractIds.add(cid)
      } else {
        hasPrunedBranches = true
      }
    }

    if (!isGlobalScope(actor) && actor.customerGroupIds.length > 0 && visibleLinkCount === 0) {
      throw new HttpError(403, '无权访问该业务费用的关联链路')
    }

    // Also pull contracts attached to the visible batches of this expense
    if (seedBatchIds.size > 0) {
      const bPh = [...seedBatchIds].map((_, i) => `$${i + 1}`).join(', ')
      const cRows = (
        await pool.query<QueryResultRow & { folio_contract_id: string }>(
          `SELECT DISTINCT ca.folio_contract_id
           FROM pacta.contract_allocations ca
           JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
           WHERE fl.dispatch_batch_id IN (${bPh}) AND ca.allocation_status <> 'cancelled'`,
          [...seedBatchIds],
        )
      ).rows
      for (const r of cRows) {
        if (r.folio_contract_id) seedContractIds.add(String(r.folio_contract_id))
      }
    }

    seedExpenseIds.add(String(itemRow.id))
    rootLabel = itemRow.code ? `${itemRow.code} · ${itemRow.label}` : String(itemRow.label)
  } else {
    throw new HttpError(400, '不支持的链路起点类型')
  }

  // ---------------------------------------------------------------------------
  // 2. Expand Bounded Contract Family & Supply Links (with IDOR Pruning)
  // ---------------------------------------------------------------------------
  const rawFamilyMap = await expandContractFamily(pool, [...seedContractIds])
  const visibleContractMap = new Map<string, RawFolioContractRow>()
  for (const [id, c] of rawFamilyMap) {
    if (canAccessContractNode(actor, c)) {
      visibleContractMap.set(id, c)
    } else {
      hasPrunedBranches = true
    }
  }

  const rawSupplyLinks: Array<{
    id: string
    purchaseContractId: string | null
    salesContractId: string
    productId: string
    deliveryMode: 'port_warehouse' | 'direct_ship'
    costSourceMode: 'contract_tier' | 'warehouse_pool_mwac'
    targetWarehouseFolioId: string | null
    plannedQuantity: number | null
    plannedUnit: string | null
    status: 'active' | 'released'
  }> = []

  if (hasSupplyLinks && visibleContractMap.size > 0) {
    const visibleIds = [...visibleContractMap.keys()]
    const ph = visibleIds.map((_, i) => `$${i + 1}`).join(', ')
    const [asPurchaseLinks, asSalesLinks] = await Promise.all([
      pool
        .query<QueryResultRow>(
          `SELECT id, purchase_contract_id, sales_contract_id, product_id,
                  delivery_mode, target_warehouse_folio_id, cost_source_mode,
                  planned_quantity, planned_unit, status
           FROM folio.contract_supply_links
           WHERE purchase_contract_id IN (${ph})
           LIMIT 100`,
          visibleIds,
        )
        .then((r) => r.rows),
      pool
        .query<QueryResultRow>(
          `SELECT id, purchase_contract_id, sales_contract_id, product_id,
                  delivery_mode, target_warehouse_folio_id, cost_source_mode,
                  planned_quantity, planned_unit, status
           FROM folio.contract_supply_links
           WHERE sales_contract_id IN (${ph})
           LIMIT 100`,
          visibleIds,
        )
        .then((r) => r.rows),
    ])
    const linkRowById = new Map<string, QueryResultRow>()
    for (const r of [...asPurchaseLinks, ...asSalesLinks]) {
      linkRowById.set(String(r.id), r)
    }
    const linkRows = [...linkRowById.values()]

    const peerIdsToLoad = new Set<string>()
    for (const r of linkRows) {
      if (r.purchase_contract_id && !visibleContractMap.has(String(r.purchase_contract_id))) {
        peerIdsToLoad.add(String(r.purchase_contract_id))
      }
      if (r.sales_contract_id && !visibleContractMap.has(String(r.sales_contract_id))) {
        peerIdsToLoad.add(String(r.sales_contract_id))
      }
    }
    if (peerIdsToLoad.size > 0) {
      const peerContracts = await loadContractsByIds(pool, [...peerIdsToLoad])
      for (const [pid, pc] of peerContracts) {
        if (visibleContractMap.size >= MAX_CONTRACT_NODES) {
          isTruncatedByNodeCap = true
          break
        }
        if (canAccessContractNode(actor, pc)) {
          visibleContractMap.set(pid, pc)
        } else {
          hasPrunedBranches = true
        }
      }
    }

    for (const r of linkRows) {
      const pId = r.purchase_contract_id ? String(r.purchase_contract_id) : null
      const sId = String(r.sales_contract_id)
      const pOk = !pId || visibleContractMap.has(pId)
      const sOk = visibleContractMap.has(sId)
      if (!pOk || !sOk) {
        hasPrunedBranches = true
        continue
      }
      rawSupplyLinks.push({
        id: String(r.id),
        purchaseContractId: pId,
        salesContractId: sId,
        productId: String(r.product_id),
        deliveryMode: (r.delivery_mode === 'direct_ship' ? 'direct_ship' : 'port_warehouse'),
        costSourceMode: (r.cost_source_mode === 'warehouse_pool_mwac' ? 'warehouse_pool_mwac' : 'contract_tier'),
        targetWarehouseFolioId: r.target_warehouse_folio_id ? String(r.target_warehouse_folio_id) : null,
        plannedQuantity: r.planned_quantity != null ? Number(r.planned_quantity) : null,
        plannedUnit: r.planned_unit ? String(r.planned_unit) : null,
        status: r.status === 'released' ? 'released' : 'active',
      })
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Collect & Prune Related Fulfillment Batches (Bounded Pagination)
  // ---------------------------------------------------------------------------
  const candidateBatchIds = new Set<string>(seedBatchIds)
  if (visibleContractMap.size > 0) {
    const cIds = [...visibleContractMap.keys()]
    const ph = cIds.map((_, i) => `$${i + 1}`).join(', ')
    const batchIdRows = (
      await pool.query<QueryResultRow & { dispatch_batch_id: string }>(
        `SELECT fl.dispatch_batch_id
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE ca.folio_contract_id IN (${ph})
           AND ca.allocation_status <> 'cancelled'
           AND db.deleted_at IS NULL
           AND db.fulfillment_status <> 'cancelled'`,
        cIds,
      )
    ).rows
    for (const r of batchIdRows) {
      if (candidateBatchIds.size >= 500) break
      candidateBatchIds.add(String(r.dispatch_batch_id))
    }
  }

  interface CandidateBatchMeta {
    id: string
    code: string
    businessType: string
    fulfillmentStatus: string
    attributionStatus: string
    customerGroupId: string | null
    counterpartyName: string | null
    shipFromWarehouseId: string | null
    shipFromWarehouseRaw: string | null
    shipToLocationId: string | null
    shipToWarehouseRaw: string | null
    destinationCity: string | null
    orderDate: string | null
    pickupDate: string | null
    actualReceivedDate: string | null
    createdAt: string
    orderedBoxQty: number
    orderedQtyTon: number | null
    pickupBoxQty: number | null
    pickupQtyTon: number | null
    receivedBoxQty: number | null
    receivedQtyTon: number | null
    varianceBoxQty: number | null
    hasVariance: boolean
    isPendingPickup: boolean
    isInTransit: boolean
    isReceived: boolean
    lineIds: string[]
  }

  const authorizedBatches: CandidateBatchMeta[] = []
  if (candidateBatchIds.size > 0) {
    const bIds = [...candidateBatchIds]
    const bPh = bIds.map((_, i) => `$${i + 1}`).join(', ')
    const [batchRows, lineRows, allocRows] = await Promise.all([
      pool
        .query<QueryResultRow>(
          `SELECT id, code, business_type, fulfillment_status, attribution_status,
                  customer_group_id, receiving_company_name,
                  ship_from_warehouse_id, ship_from_warehouse_raw,
                  ship_to_location_id, ship_to_warehouse_raw, destination_city,
                  order_date, pickup_date, actual_received_date, created_at
           FROM pacta.dispatch_batches
           WHERE id IN (${bPh}) AND deleted_at IS NULL AND fulfillment_status <> 'cancelled'`,
          bIds,
        )
        .then((r) => r.rows),
      pool
        .query<QueryResultRow>(
          `SELECT id, dispatch_batch_id, line_no, vehicle_group_id, product_id, package_unit,
                  ordered_box_qty, ordered_qty_ton, pickup_box_qty, pickup_qty_ton, pickup_status,
                  received_box_qty, received_qty_ton, variance_box_qty, receipt_status, return_disposition
           FROM pacta.fulfillment_lines
           WHERE dispatch_batch_id IN (${bPh})
           ORDER BY line_no ASC`,
          bIds,
        )
        .then((r) => r.rows),
      pool
        .query<QueryResultRow>(
          `SELECT ca.id, fl.dispatch_batch_id, ca.fulfillment_line_id, ca.contract_direction,
                  ca.folio_contract_id, fc.code AS contract_code, fc.customer_group_id AS contract_group_id,
                  ca.allocation_mode, ca.allocated_ordered_box_qty, ca.allocated_received_box_qty,
                  ca.variance_disposition, ca.fulfillment_role, ca.cost_source_mode
           FROM pacta.contract_allocations ca
           JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
           JOIN folio.contracts fc ON fc.id = ca.folio_contract_id
           WHERE fl.dispatch_batch_id IN (${bPh}) AND ca.allocation_status <> 'cancelled' AND fc.status <> 'deleted'
           ORDER BY ca.split_sequence ASC`,
          bIds,
        )
        .then((r) => r.rows),
    ])

    const linesByBatch = new Map<string, QueryResultRow[]>()
    for (const l of lineRows) {
      const bid = String(l.dispatch_batch_id)
      const list = linesByBatch.get(bid) ?? []
      list.push(l)
      linesByBatch.set(bid, list)
    }

    const allocsByBatch = new Map<string, QueryResultRow[]>()
    for (const a of allocRows) {
      const bid = String(a.dispatch_batch_id)
      const list = allocsByBatch.get(bid) ?? []
      list.push(a)
      allocsByBatch.set(bid, list)
    }

    for (const b of batchRows) {
      const bid = String(b.id)
      const bAllocs = allocsByBatch.get(bid) ?? []
      const linkedSaleGroups = bAllocs
        .filter((a) => a.contract_direction === 'sale')
        .map((a) => (a.contract_group_id ? String(a.contract_group_id) : null))
      const batchGroupId = b.customer_group_id ? String(b.customer_group_id) : null
      if (!canAccessBatch(actor, batchGroupId, linkedSaleGroups)) {
        hasPrunedBranches = true
        continue
      }

      const bLines = linesByBatch.get(bid) ?? []
      let orderedBoxQty = 0
      let orderedTonSum = 0
      let hasOrderedTon = false
      let pickupBoxSum = 0
      let hasPickupBox = false
      let pickupTonSum = 0
      let hasPickupTon = false
      let receivedBoxSum = 0
      let hasReceivedBox = false
      let receivedTonSum = 0
      let hasReceivedTon = false
      let varianceBoxSum = 0
      let hasVarianceBox = false
      let allPendingPickup = bLines.length > 0
      let anyInTransit = false
      let allReceived = bLines.length > 0
      let anyVariance = false

      for (const l of bLines) {
        orderedBoxQty += Number(l.ordered_box_qty ?? 0)
        if (l.ordered_qty_ton != null) {
          orderedTonSum += Number(l.ordered_qty_ton)
          hasOrderedTon = true
        }
        if (l.pickup_box_qty != null) {
          pickupBoxSum += Number(l.pickup_box_qty)
          hasPickupBox = true
        }
        if (l.pickup_qty_ton != null) {
          pickupTonSum += Number(l.pickup_qty_ton)
          hasPickupTon = true
        }
        if (l.received_box_qty != null) {
          receivedBoxSum += Number(l.received_box_qty)
          hasReceivedBox = true
        }
        if (l.received_qty_ton != null) {
          receivedTonSum += Number(l.received_qty_ton)
          hasReceivedTon = true
        }
        if (l.variance_box_qty != null) {
          varianceBoxSum += Number(l.variance_box_qty)
          hasVarianceBox = true
        }
        if (l.pickup_status !== 'pending_pickup') allPendingPickup = false
        if (l.pickup_status === 'picked_up' && l.receipt_status === 'pending_receipt') anyInTransit = true
        if (l.receipt_status === 'pending_receipt') allReceived = false
        if (
          l.receipt_status === 'partial_return' ||
          l.receipt_status === 'rejected' ||
          l.receipt_status === 'received_with_variance' ||
          Number(l.variance_box_qty ?? 0) > 0
        ) {
          anyVariance = true
        }
      }

      authorizedBatches.push({
        id: bid,
        code: String(b.code),
        businessType: String(b.business_type ?? 'normal_trade'),
        fulfillmentStatus: String(b.fulfillment_status ?? 'ordered'),
        attributionStatus: String(b.attribution_status ?? 'matched'),
        customerGroupId: batchGroupId,
        counterpartyName: b.receiving_company_name ? String(b.receiving_company_name) : null,
        shipFromWarehouseId: b.ship_from_warehouse_id ? String(b.ship_from_warehouse_id) : null,
        shipFromWarehouseRaw: b.ship_from_warehouse_raw ? String(b.ship_from_warehouse_raw) : null,
        shipToLocationId: b.ship_to_location_id ? String(b.ship_to_location_id) : null,
        shipToWarehouseRaw: b.ship_to_warehouse_raw ? String(b.ship_to_warehouse_raw) : null,
        destinationCity: b.destination_city ? String(b.destination_city) : null,
        orderDate: toDateOnly(b.order_date),
        pickupDate: toDateOnly(b.pickup_date),
        actualReceivedDate: toDateOnly(b.actual_received_date),
        createdAt: b.created_at instanceof Date ? b.created_at.toISOString() : String(b.created_at ?? ''),
        orderedBoxQty,
        orderedQtyTon: hasOrderedTon ? round3(orderedTonSum) : null,
        pickupBoxQty: hasPickupBox ? pickupBoxSum : null,
        pickupQtyTon: hasPickupTon ? round3(pickupTonSum) : null,
        receivedBoxQty: hasReceivedBox ? receivedBoxSum : null,
        receivedQtyTon: hasReceivedTon ? round3(receivedTonSum) : null,
        varianceBoxQty: hasVarianceBox ? varianceBoxSum : null,
        hasVariance: anyVariance,
        isPendingPickup: allPendingPickup,
        isInTransit: anyInTransit,
        isReceived: allReceived && !allPendingPickup,
        lineIds: bLines.map((l) => String(l.id)),
      })
    }

    // Sort: focusBatchId first, then orderDate DESC, createdAt DESC, code DESC
    authorizedBatches.sort((a, b) => {
      if (focusBatchId) {
        if (a.id === focusBatchId && b.id !== focusBatchId) return -1
        if (b.id === focusBatchId && a.id !== focusBatchId) return 1
      }
      const dateCmp = (b.orderDate ?? '').localeCompare(a.orderDate ?? '')
      if (dateCmp !== 0) return dateCmp
      const createdCmp = b.createdAt.localeCompare(a.createdAt)
      if (createdCmp !== 0) return createdCmp
      return b.code.localeCompare(a.code)
    })
  }

  const totalBatchCount = authorizedBatches.length
  const visibleBatchSlice = authorizedBatches.slice(batchOffset, batchOffset + batchLimit)
  const visibleBatchIds = visibleBatchSlice.map((b) => b.id)

  // Compute collapsed summary over ALL authorized batches when truncated
  let batchCollapsedSummary: PactaLineageBatchCollapsedSummary | null = null
  if (batchOffset + visibleBatchSlice.length < totalBatchCount) {
    const allAuthorizedLineIds = authorizedBatches.flatMap((b) => b.lineIds)
    const allLineProjMap = await loadPactaFinanceStatusProjections(pool, 'fulfillment_line', allAuthorizedLineIds)
    let lockedCount = 0
    for (const b of authorizedBatches) {
      const bLocked = b.lineIds.some((lid) => {
        const p = allLineProjMap.get(lid)
        return Boolean(p?.receivable?.isLocked || p?.payable?.isLocked)
      })
      if (bLocked) lockedCount += 1
    }
    batchCollapsedSummary = {
      id: 'batches-collapsed-summary',
      totalCount: totalBatchCount,
      visibleCount: batchOffset + visibleBatchSlice.length,
      remainingCount: totalBatchCount - (batchOffset + visibleBatchSlice.length),
      nextOffset: batchOffset + visibleBatchSlice.length,
      totalOrderedBoxQty: authorizedBatches.reduce((sum, b) => sum + b.orderedBoxQty, 0),
      totalReceivedBoxQty: authorizedBatches.reduce((sum, b) => sum + (b.receivedBoxQty ?? 0), 0),
      stageBreakdown: {
        pendingPickup: authorizedBatches.filter((b) => b.isPendingPickup).length,
        inTransit: authorizedBatches.filter((b) => b.isInTransit).length,
        received: authorizedBatches.filter((b) => b.isReceived).length,
        withVariance: authorizedBatches.filter((b) => b.hasVariance).length,
      },
      lockedCount,
    }
  }

  // Ensure contracts directly allocated to visible batches are also loaded (within cap + IDOR)
  const visibleLinesMap = new Map<string, QueryResultRow[]>()
  const visibleAllocsByLine = new Map<string, QueryResultRow[]>()
  const visibleVehiclesByBatch = new Map<string, QueryResultRow[]>()
  const visibleDocCountsByBatch = new Map<string, { pickup: number; delivery: number }>()
  const visibleReceiptCountsByBatch = new Map<string, number>()

  if (visibleBatchIds.length > 0) {
    const vPh = visibleBatchIds.map((_, i) => `$${i + 1}`).join(', ')
    const [vLineRows, vAllocRows, vVehicleRows, vDocRows, vReceiptRows] = await Promise.all([
      pool
        .query<QueryResultRow>(
          `SELECT id, dispatch_batch_id, line_no, vehicle_group_id, product_id, package_unit,
                  ordered_box_qty, pickup_box_qty, pickup_status,
                  received_box_qty, variance_box_qty, receipt_status, return_disposition
           FROM pacta.fulfillment_lines
           WHERE dispatch_batch_id IN (${vPh})
           ORDER BY line_no ASC`,
          visibleBatchIds,
        )
        .then((r) => r.rows),
      pool
        .query<QueryResultRow>(
          `SELECT ca.id, ca.fulfillment_line_id, ca.contract_direction,
                  ca.folio_contract_id, fc.code AS contract_code, fc.customer_group_id AS contract_group_id,
                  fc.contract_kind, ca.allocation_mode, ca.allocated_ordered_box_qty,
                  ca.allocated_received_box_qty, ca.variance_disposition,
                  ca.fulfillment_role, ca.cost_source_mode
           FROM pacta.contract_allocations ca
           JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
           JOIN folio.contracts fc ON fc.id = ca.folio_contract_id
           WHERE fl.dispatch_batch_id IN (${vPh}) AND ca.allocation_status <> 'cancelled' AND fc.status <> 'deleted'
           ORDER BY ca.split_sequence ASC`,
          visibleBatchIds,
        )
        .then((r) => r.rows),
      pool
        .query<QueryResultRow>(
          // Strictly exclude driver_phone and driver_id_card PII
          `SELECT id, dispatch_batch_id, code, vehicle_number, external_shared_tonnage
           FROM pacta.vehicle_groups
           WHERE dispatch_batch_id IN (${vPh})
           ORDER BY created_at ASC`,
          visibleBatchIds,
        )
        .then((r) => r.rows),
      pool
        .query<QueryResultRow & { dispatch_batch_id: string; side: string }>(
          `SELECT dispatch_batch_id, side FROM pacta.dispatch_documents WHERE dispatch_batch_id IN (${vPh})`,
          visibleBatchIds,
        )
        .then((r) => r.rows),
      pool
        .query<QueryResultRow & { dispatch_batch_id: string }>(
          `SELECT dispatch_batch_id FROM pacta.fulfillment_line_receipt_files WHERE dispatch_batch_id IN (${vPh})`,
          visibleBatchIds,
        )
        .then((r) => r.rows),
    ])

    const extraContractIds = new Set<string>()
    for (const a of vAllocRows) {
      const cid = String(a.folio_contract_id)
      if (!visibleContractMap.has(cid)) extraContractIds.add(cid)
      const lid = String(a.fulfillment_line_id)
      const list = visibleAllocsByLine.get(lid) ?? []
      list.push(a)
      visibleAllocsByLine.set(lid, list)
    }
    if (extraContractIds.size > 0) {
      const loadedExtra = await loadContractsByIds(pool, [...extraContractIds])
      for (const [cid, c] of loadedExtra) {
        if (visibleContractMap.size >= MAX_CONTRACT_NODES) {
          isTruncatedByNodeCap = true
          break
        }
        if (canAccessContractNode(actor, c)) {
          visibleContractMap.set(cid, c)
        } else {
          hasPrunedBranches = true
        }
      }
    }

    for (const l of vLineRows) {
      const bid = String(l.dispatch_batch_id)
      const list = visibleLinesMap.get(bid) ?? []
      list.push(l)
      visibleLinesMap.set(bid, list)
    }
    for (const v of vVehicleRows) {
      const bid = String(v.dispatch_batch_id)
      const list = visibleVehiclesByBatch.get(bid) ?? []
      list.push(v)
      visibleVehiclesByBatch.set(bid, list)
    }
    for (const d of vDocRows) {
      const bid = String(d.dispatch_batch_id)
      const entry = visibleDocCountsByBatch.get(bid) ?? { pickup: 0, delivery: 0 }
      if (d.side === 'pickup') entry.pickup += 1
      else if (d.side === 'delivery') entry.delivery += 1
      visibleDocCountsByBatch.set(bid, entry)
    }
    for (const rf of vReceiptRows) {
      const bid = String(rf.dispatch_batch_id)
      visibleReceiptCountsByBatch.set(bid, (visibleReceiptCountsByBatch.get(bid) ?? 0) + 1)
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Collect & Sanitize Business Expenses (Strictly ZERO amount & ZERO currency)
  // ---------------------------------------------------------------------------
  const expenses: PactaLineageExpenseNode[] = []
  const expenseTargetIds = new Set<string>(seedExpenseIds)
  if (hasOtherCostItems) {
    const itemCols = await safeCoreTableColumns(pool, 'public', 'other_cost_items')
    const hasDeletedCol = itemCols.has('deleted_at')

    // Discover related other_cost_item ids from visible batches/contracts
    const allVisibleBatchIds = new Set<string>(authorizedBatches.map((b) => b.id))
    const allVisibleContractIds = new Set<string>(visibleContractMap.keys())

    if (allVisibleBatchIds.size > 0 && hasOtherCostAllocs) {
      const bIds = [...allVisibleBatchIds].slice(0, 200)
      const bPh = bIds.map((_, i) => `$${i + 1}`).join(', ')
      const [directAllocCostRows, lineAllocCostRows] = await Promise.all([
        pool
          .query<QueryResultRow & { cost_item_id: string }>(
            `SELECT cost_item_id FROM public.other_cost_order_allocations WHERE dispatch_batch_id IN (${bPh})`,
            bIds,
          )
          .then((r) => r.rows),
        pool
          .query<QueryResultRow & { cost_item_id: string }>(
            `SELECT a.cost_item_id
             FROM public.other_cost_order_allocations a
             JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
             WHERE fl.dispatch_batch_id IN (${bPh})`,
            bIds,
          )
          .then((r) => r.rows),
      ])
      for (const r of [...directAllocCostRows, ...lineAllocCostRows]) {
        if (expenseTargetIds.size >= MAX_EXPENSE_NODES) break
        expenseTargetIds.add(String(r.cost_item_id))
      }
    }
    if (allVisibleContractIds.size > 0 && hasOtherCostContracts) {
      const cIds = [...allVisibleContractIds].slice(0, 100)
      const cPh = cIds.map((_, i) => `$${i + 1}`).join(', ')
      const directContractCostRows = (
        await pool.query<QueryResultRow & { cost_item_id: string }>(
          `SELECT cost_item_id FROM public.other_cost_contracts WHERE folio_contract_id IN (${cPh})`,
          cIds,
        )
      ).rows
      const legalContractCostRows = hasLegalContracts
        ? (
            await pool.query<QueryResultRow & { cost_item_id: string }>(
              `SELECT occ.cost_item_id
               FROM public.other_cost_contracts occ
               JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
               WHERE lc.folio_contract_id IN (${cPh})`,
              cIds,
            )
          ).rows
        : []
      for (const r of [...directContractCostRows, ...legalContractCostRows]) {
        if (expenseTargetIds.size >= MAX_EXPENSE_NODES) break
        expenseTargetIds.add(String(r.cost_item_id))
      }
    }

    if (expenseTargetIds.size > 0) {
      const eIds = [...expenseTargetIds].slice(0, MAX_EXPENSE_NODES)
      if (expenseTargetIds.size > MAX_EXPENSE_NODES) isTruncatedByNodeCap = true
      const ePh = eIds.map((_, i) => `$${i + 1}`).join(', ')

      // Strictly zero-amount SQL projection: NEVER select currency, gross_amount, external_shared_amount, or allocated_amount!
      const [expRows, entryTypeRows, expAllocRows, expContractRows] = await Promise.all([
        pool
          .query<QueryResultRow>(
            `SELECT oci.id,
                    ${itemCols.has('code') ? 'oci.code' : 'NULL::text AS code'},
                    oci.cost_type, oci.label,
                    ${itemCols.has('allocation_scope') ? 'oci.allocation_scope' : `'contract_only'::text AS allocation_scope`},
                    ${itemCols.has('allocation_basis') ? 'oci.allocation_basis' : 'NULL::text AS allocation_basis'},
                    ${itemCols.has('borne_by') ? 'oci.borne_by' : `'company'::text AS borne_by`},
                    ${itemCols.has('legacy_vehicle_group_id') ? 'oci.legacy_vehicle_group_id' : 'NULL::text AS legacy_vehicle_group_id'},
                    oci.deal_id, oci.contract_id,
                    ${hasTradeDeals ? 'td.code AS deal_code, td.name AS deal_name, td.customer_group_id AS deal_customer_group_id' : 'NULL::text AS deal_code, NULL::text AS deal_name, NULL::text AS deal_customer_group_id'}
             FROM public.other_cost_items oci
             ${hasTradeDeals ? 'LEFT JOIN public.trade_deals td ON td.id = oci.deal_id' : ''}
             WHERE oci.id IN (${ePh}) ${hasDeletedCol ? 'AND oci.deleted_at IS NULL' : ''}
             ORDER BY oci.created_at DESC`,
            eIds,
          )
          .then((r) => r.rows),
        hasOtherCostEntries
          ? pool
              .query<QueryResultRow & { cost_item_id: string; entry_type: string }>(
                `SELECT DISTINCT cost_item_id, entry_type FROM public.other_cost_entries WHERE cost_item_id IN (${ePh})`,
                eIds,
              )
              .then((r) => r.rows)
          : Promise.resolve([]),
        hasOtherCostAllocs
          ? pool
              .query<QueryResultRow>(
                `SELECT a.cost_item_id, a.dispatch_batch_id, a.fulfillment_line_id,
                        a.weight_ton, a.weight_source, a.is_manual_override,
                        COALESCE(db1.id, db2.id) AS resolved_batch_id,
                        COALESCE(db1.code, db2.code) AS batch_code,
                        COALESCE(db1.customer_group_id, db2.customer_group_id) AS customer_group_id
                 FROM public.other_cost_order_allocations a
                 LEFT JOIN pacta.dispatch_batches db1 ON db1.id = a.dispatch_batch_id
                 LEFT JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
                 LEFT JOIN pacta.dispatch_batches db2 ON db2.id = fl.dispatch_batch_id
                 WHERE a.cost_item_id IN (${ePh})
                 ORDER BY a.id ASC`,
                eIds,
              )
              .then((r) => r.rows)
          : Promise.resolve([]),
        hasOtherCostContracts
          ? pool
              .query<QueryResultRow>(
                hasLegalContracts
                  ? `SELECT occ.cost_item_id,
                            COALESCE(occ.folio_contract_id, lc.folio_contract_id) AS resolved_contract_id,
                            fc.customer_group_id, fc.contract_kind
                     FROM public.other_cost_contracts occ
                     LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
                     LEFT JOIN folio.contracts fc ON fc.id = COALESCE(occ.folio_contract_id, lc.folio_contract_id)
                     WHERE occ.cost_item_id IN (${ePh})`
                  : `SELECT occ.cost_item_id,
                            occ.folio_contract_id AS resolved_contract_id,
                            fc.customer_group_id, fc.contract_kind
                     FROM public.other_cost_contracts occ
                     LEFT JOIN folio.contracts fc ON fc.id = occ.folio_contract_id
                     WHERE occ.cost_item_id IN (${ePh})`,
                eIds,
              )
              .then((r) => r.rows)
          : Promise.resolve([]),
      ])

      const entryTypesByExp = new Map<string, Set<string>>()
      for (const et of entryTypeRows) {
        const set = entryTypesByExp.get(String(et.cost_item_id)) ?? new Set<string>()
        set.add(String(et.entry_type))
        entryTypesByExp.set(String(et.cost_item_id), set)
      }

      const allocsByExp = new Map<string, QueryResultRow[]>()
      for (const a of expAllocRows) {
        const list = allocsByExp.get(String(a.cost_item_id)) ?? []
        list.push(a)
        allocsByExp.set(String(a.cost_item_id), list)
      }

      const contractsByExp = new Map<string, QueryResultRow[]>()
      for (const c of expContractRows) {
        const list = contractsByExp.get(String(c.cost_item_id)) ?? []
        list.push(c)
        contractsByExp.set(String(c.cost_item_id), list)
      }

      const expProjMap = await loadPactaFinanceStatusProjections(pool, 'other_cost_item', eIds)
      const vgFallbackIds = expRows
        .map((r) => (r.legacy_vehicle_group_id ? String(r.legacy_vehicle_group_id) : null))
        .filter((id): id is string => Boolean(id))
      const vgProjMap = await loadPactaFinanceStatusProjections(pool, 'vehicle_group', vgFallbackIds)

      for (const row of expRows) {
        const eid = String(row.id)
        const allAllocs = allocsByExp.get(eid) ?? []
        const allContracts = contractsByExp.get(eid) ?? []
        const dealGroupId = row.deal_customer_group_id
          ? (richerToFolioGroup.get(String(row.deal_customer_group_id)) ?? String(row.deal_customer_group_id))
          : null
        const dealAuthorized = !dealGroupId || canAccessGroupStrict(actor, dealGroupId)

        const visibleAllocs = allAllocs.filter((a) =>
          canAccessGroupStrict(actor, a.customer_group_id ? String(a.customer_group_id) : null),
        )
        const visibleExpContracts = allContracts.filter((c) => {
          if (!c.resolved_contract_id) return false
          return canAccessContractNode(actor, {
            contractKind: (c.contract_kind ?? 'other') as RawFolioContractRow['contractKind'],
            customerGroupId: c.customer_group_id ? String(c.customer_group_id) : null,
          })
        })

        const totalLinks = allAllocs.length + allContracts.length + (dealGroupId ? 1 : 0)
        const visibleLinks = visibleAllocs.length + visibleExpContracts.length + (dealGroupId && dealAuthorized ? 1 : 0)

        if (!isGlobalScope(actor) && actor.customerGroupIds.length > 0 && visibleLinks === 0) {
          hasPrunedBranches = true
          continue
        }
        const isScopeTruncated = !isGlobalScope(actor) && actor.customerGroupIds.length > 0 && visibleLinks < totalLinks
        if (isScopeTruncated) hasPrunedBranches = true

        const entrySet = entryTypesByExp.get(eid) ?? new Set<string>()
        const status: 'estimated' | 'actual' | 'reconciled' =
          entrySet.has('actual') && entrySet.has('estimate')
            ? 'reconciled'
            : entrySet.has('actual')
              ? 'actual'
              : 'estimated'

        // Compute weight share percentages ONLY when not cross-group truncated
        const totalWeight = !isScopeTruncated
          ? visibleAllocs.reduce((sum, a) => sum + (a.weight_ton != null ? Math.max(0, Number(a.weight_ton)) : 0), 0)
          : 0

        const projBundle =
          expProjMap.get(eid) ??
          (row.legacy_vehicle_group_id ? vgProjMap.get(String(row.legacy_vehicle_group_id)) : undefined)

        expenses.push({
          id: eid,
          code: row.code ? String(row.code) : null,
          costType: String(row.cost_type ?? 'other'),
          label: String(row.label ?? ''),
          allocationScope: row.allocation_scope === 'order_allocated' ? 'order_allocated' : 'contract_only',
          allocationBasis: row.allocation_basis ? String(row.allocation_basis) : null,
          borneBy: (row.borne_by === 'supplier' || row.borne_by === 'customer' ? row.borne_by : 'company'),
          status,
          dealId: !isScopeTruncated || dealAuthorized ? (row.deal_id ? String(row.deal_id) : null) : null,
          dealName:
            !isScopeTruncated || dealAuthorized
              ? ((row.deal_name ? String(row.deal_name).trim() : null) || (row.deal_code ? String(row.deal_code) : null))
              : null,
          isRoot: input.rootKind === 'other_cost_item' && eid === rootId,
          isScopeTruncated,
          contractIds: [...new Set(visibleExpContracts.map((c) => String(c.resolved_contract_id)))],
          allocations: visibleAllocs.map((a) => {
            const wNum = a.weight_ton != null ? Number(a.weight_ton) : null
            const sharePercent =
              !isScopeTruncated && totalWeight > 0 && wNum != null
                ? Math.round((wNum / totalWeight) * 1000) / 10
                : null
            return {
              dispatchBatchId: a.resolved_batch_id ? String(a.resolved_batch_id) : null,
              batchCode: a.batch_code ? String(a.batch_code) : null,
              fulfillmentLineId: a.fulfillment_line_id ? String(a.fulfillment_line_id) : null,
              weightTon: wNum != null ? wNum.toFixed(3) : null,
              weightSource: String(a.weight_source ?? 'manual'),
              sharePercent,
              isManualOverride: Boolean(a.is_manual_override),
            }
          }),
          financeStatus: mergeFinanceStatus([projBundle]),
        })
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Hydrate Visible Contracts, Batches, Finance Projections, & Invoice Submissions (P0-1)
  // ---------------------------------------------------------------------------
  const visibleContractsList = [...visibleContractMap.values()].slice(0, MAX_CONTRACT_NODES)
  if (visibleContractMap.size > MAX_CONTRACT_NODES) isTruncatedByNodeCap = true

  const allRecordIdsToLookup: string[] = []
  for (const c of visibleContractsList) {
    if (c.customerGroupId) allRecordIdsToLookup.push(c.customerGroupId)
    allRecordIdsToLookup.push(...c.ownEntityIds, ...c.counterpartyEntityIds)
  }
  for (const link of rawSupplyLinks) {
    allRecordIdsToLookup.push(link.productId)
    if (link.targetWarehouseFolioId) allRecordIdsToLookup.push(link.targetWarehouseFolioId)
  }
  for (const b of visibleBatchSlice) {
    if (b.customerGroupId) allRecordIdsToLookup.push(b.customerGroupId)
    if (b.shipFromWarehouseId) allRecordIdsToLookup.push(b.shipFromWarehouseId)
    if (b.shipToLocationId) allRecordIdsToLookup.push(b.shipToLocationId)
    for (const l of visibleLinesMap.get(b.id) ?? []) {
      if (l.product_id) allRecordIdsToLookup.push(String(l.product_id))
    }
  }

  const visibleLineIds = visibleBatchSlice.flatMap((b) => (visibleLinesMap.get(b.id) ?? []).map((l) => String(l.id)))

  const [folioLabels, contractProgressList, contractDealRows, lineProjMap] = await Promise.all([
    loadFolioLabels(pool, allRecordIdsToLookup),
    Promise.all(visibleContractsList.map((c) => getContractFulfillmentProgress(pool, c.id, { includeDeleted: false }))),
    hasLegalContracts && hasTradeDeals && visibleContractsList.length > 0
      ? pool
          .query<QueryResultRow>(
            `SELECT lc.folio_contract_id, td.id AS deal_id, td.code AS deal_code, td.name AS deal_name
             FROM public.legal_contracts lc
             JOIN public.trade_deals td ON td.id = lc.deal_id
             WHERE lc.folio_contract_id IN (${visibleContractsList.map((_, i) => `$${i + 1}`).join(', ')})
               AND lc.deal_id IS NOT NULL`,
            visibleContractsList.map((c) => c.id),
          )
          .then((r) => r.rows)
          .catch(() => [])
      : Promise.resolve([]),
    loadPactaFinanceStatusProjections(pool, 'fulfillment_line', visibleLineIds),
  ])

  const dealByContractId = new Map<string, { dealId: string; dealCode: string; dealName: string }>()
  for (const r of contractDealRows) {
    if (r.folio_contract_id && r.deal_id) {
      dealByContractId.set(String(r.folio_contract_id), {
        dealId: String(r.deal_id),
        dealCode: String(r.deal_code ?? ''),
        dealName: String(r.deal_name || r.deal_code || r.deal_id),
      })
    }
  }

  const contracts: PactaLineageContractNode[] = visibleContractsList.map((c, idx) => {
    const progress = contractProgressList[idx]
    const deal = dealByContractId.get(c.id) ?? null
    return {
      id: c.id,
      code: c.code,
      title: c.title,
      contractKind: c.contractKind,
      documentNature: c.documentNature,
      addendumMode: c.addendumMode,
      parentContractId: c.parentContractId,
      status: c.status,
      customerGroupId: c.customerGroupId,
      customerGroupName: c.customerGroupId ? (folioLabels.groupNameById.get(c.customerGroupId) ?? null) : null,
      ownEntityNames: c.ownEntityIds.map((id) => folioLabels.entityNameById.get(id) ?? id),
      counterpartyEntityNames: c.counterpartyEntityIds.map((id) => folioLabels.entityNameById.get(id) ?? id),
      dealId: deal?.dealId ?? null,
      dealCode: deal?.dealCode ?? null,
      dealName: deal?.dealName ?? null,
      effectiveDate: c.effectiveDate,
      expiryDate: c.expiryDate,
      isRoot: input.rootKind === 'folio_contract' && c.id === rootId,
      products: (progress?.productProgress ?? []).map((p) => ({
        productId: p.productId,
        productName: p.productName,
        productSpec: p.productSpec,
        packageUnit: p.packageUnit ?? '箱',
        agreedQuantity: p.agreedQuantity,
        agreedUnit: p.agreedUnit,
        agreedQtyTon: p.agreedQtyTon,
        isFrameworkUnlimited: p.isFrameworkUnlimited,
        orderedPendingPickupBoxQty: p.orderedPendingPickupBoxQty,
        pickedUpInTransitBoxQty: p.pickedUpInTransitBoxQty,
        receivedBoxQty: p.receivedBoxQty,
        remainingAvailableQty: p.remainingAvailableQty,
        remainingAvailableTon: p.remainingAvailableTon,
      })),
    }
  })

  const supplyLinks: PactaLineageSupplyLinkEdge[] = rawSupplyLinks.map((l) => ({
    id: l.id,
    purchaseContractId: l.purchaseContractId,
    salesContractId: l.salesContractId,
    productId: l.productId,
    productName: folioLabels.productById.get(l.productId)?.name ?? l.productId,
    deliveryMode: l.deliveryMode,
    costSourceMode: l.costSourceMode,
    warehouseName: l.targetWarehouseFolioId ? (folioLabels.locationNameById.get(l.targetWarehouseFolioId) ?? null) : null,
    plannedQuantity: l.plannedQuantity,
    plannedUnit: l.plannedUnit,
    status: l.status,
  }))

  const batches: PactaLineageBatchNode[] = visibleBatchSlice.map((b) => {
    const bLines = visibleLinesMap.get(b.id) ?? []
    const bVehicles = visibleVehiclesByBatch.get(b.id) ?? []
    const vehicleCodeById = new Map(bVehicles.map((v) => [String(v.id), String(v.code)]))
    const docCounts = visibleDocCountsByBatch.get(b.id) ?? { pickup: 0, delivery: 0 }
    const lineBundles: Array<PactaTargetFinanceStatusBundle | undefined> = []

    const mappedLines = bLines.map((l) => {
      const lid = String(l.id)
      const proj = lineProjMap.get(lid)
      lineBundles.push(proj)
      const lAllocs = (visibleAllocsByLine.get(lid) ?? []).filter((a) => visibleContractMap.has(String(a.folio_contract_id)))
      return {
        id: lid,
        lineNo: Number(l.line_no ?? 1),
        productId: String(l.product_id),
        productName: folioLabels.productById.get(String(l.product_id))?.name ?? String(l.product_id),
        packageUnit: String(l.package_unit ?? '箱'),
        orderedBoxQty: Number(l.ordered_box_qty ?? 0),
        pickupBoxQty: l.pickup_box_qty != null ? Number(l.pickup_box_qty) : null,
        receivedBoxQty: l.received_box_qty != null ? Number(l.received_box_qty) : null,
        varianceBoxQty: l.variance_box_qty != null ? Number(l.variance_box_qty) : null,
        pickupStatus: String(l.pickup_status ?? 'pending_pickup'),
        receiptStatus: String(l.receipt_status ?? 'pending_receipt'),
        returnDisposition: l.return_disposition ? String(l.return_disposition) : null,
        vehicleGroupId: l.vehicle_group_id ? String(l.vehicle_group_id) : null,
        vehicleCode: l.vehicle_group_id ? (vehicleCodeById.get(String(l.vehicle_group_id)) ?? null) : null,
        financeStatus: {
          receivable: proj?.receivable ? {
            reconciliationStatus: proj.receivable.reconciliationStatus,
            invoiceStatus: proj.receivable.invoiceStatus,
            settlementStatus: proj.receivable.settlementStatus,
            isLocked: proj.receivable.isLocked,
          } : null,
          payable: proj?.payable ? {
            reconciliationStatus: proj.payable.reconciliationStatus,
            invoiceStatus: proj.payable.invoiceStatus,
            settlementStatus: proj.payable.settlementStatus,
            isLocked: proj.payable.isLocked,
          } : null,
        },
        allocations: lAllocs.map((a) => ({
          id: String(a.id),
          contractDirection: (a.contract_direction === 'purchase' ? 'purchase' : 'sale') as 'purchase' | 'sale',
          folioContractId: String(a.folio_contract_id),
          contractCode: String(a.contract_code ?? ''),
          allocationMode: (a.allocation_mode === 'cross_contract_split' ? 'cross_contract_split' : 'single') as 'single' | 'cross_contract_split',
          allocatedOrderedBoxQty: Number(a.allocated_ordered_box_qty ?? 0),
          allocatedReceivedBoxQty: a.allocated_received_box_qty != null ? Number(a.allocated_received_box_qty) : null,
          varianceDisposition: (a.variance_disposition === 'close_as_fulfilled' ? 'close_as_fulfilled' : 'keep_open') as 'keep_open' | 'close_as_fulfilled',
          fulfillmentRole: (a.fulfillment_role === 'inventory_cost_trace' ? 'inventory_cost_trace' : 'direct_fulfillment') as 'direct_fulfillment' | 'inventory_cost_trace',
          costSourceMode: (a.cost_source_mode === 'warehouse_pool_mwac' ? 'warehouse_pool_mwac' : 'contract_tier') as 'contract_tier' | 'warehouse_pool_mwac',
        })),
      }
    })

    return {
      id: b.id,
      code: b.code,
      businessType: b.businessType,
      fulfillmentStatus: b.fulfillmentStatus,
      attributionStatus: b.attributionStatus,
      customerGroupId: b.customerGroupId,
      customerGroupName: b.customerGroupId ? (folioLabels.groupNameById.get(b.customerGroupId) ?? null) : null,
      counterpartyName: b.counterpartyName,
      shipFromWarehouseName: b.shipFromWarehouseId
        ? (folioLabels.locationNameById.get(b.shipFromWarehouseId) ?? b.shipFromWarehouseRaw)
        : b.shipFromWarehouseRaw,
      shipToLocationName: b.shipToLocationId
        ? (folioLabels.locationNameById.get(b.shipToLocationId) ?? b.shipToWarehouseRaw ?? b.destinationCity)
        : (b.shipToWarehouseRaw ?? b.destinationCity),
      orderDate: b.orderDate,
      pickupDate: b.pickupDate,
      actualReceivedDate: b.actualReceivedDate,
      isRoot: focusBatchId === b.id,
      focusLineId: focusBatchId === b.id ? focusLineId : null,
      orderedBoxQty: b.orderedBoxQty,
      orderedQtyTon: b.orderedQtyTon,
      pickupBoxQty: b.pickupBoxQty,
      pickupQtyTon: b.pickupQtyTon,
      receivedBoxQty: b.receivedBoxQty,
      receivedQtyTon: b.receivedQtyTon,
      varianceBoxQty: b.varianceBoxQty,
      vehicleCount: bVehicles.length,
      vehicles: bVehicles.map((v) => ({
        id: String(v.id),
        code: String(v.code),
        vehicleNumber: v.vehicle_number ? String(v.vehicle_number) : null,
        externalSharedTonnage: v.external_shared_tonnage != null ? Number(v.external_shared_tonnage) : null,
      })),
      pickupDocumentCount: docCounts.pickup,
      deliveryDocumentCount: docCounts.delivery,
      receiptFileCount: visibleReceiptCountsByBatch.get(b.id) ?? 0,
      lines: mappedLines,
      financeSummary: mergeFinanceStatus(lineBundles),
    }
  })

  // ---------------------------------------------------------------------------
  // 6. Invoice Submissions with P0-1 Strict Submitter-Only Isolation
  // ---------------------------------------------------------------------------
  const invoiceSubmissions: PactaLineageInvoiceSubmissionNode[] = []
  if (hasInvoiceSubmissions) {
    const visibleTargetIds = new Set<string>([
      ...visibleContractMap.keys(),
      ...visibleBatchIds,
      ...visibleLineIds,
      ...batches.flatMap((b) => b.vehicles.map((v) => v.id)),
      ...expenses.map((e) => e.id),
    ])

    if (visibleTargetIds.size > 0) {
      const tIds = [...visibleTargetIds].slice(0, 300)
      const tPh = tIds.map((_, i) => `$${i + 1}`).join(', ')
      const linkRows = (
        await pool.query<QueryResultRow & { submission_id: string; link_kind: string; target_id: string }>(
          `SELECT l.submission_id, l.link_kind, l.target_id
           FROM pacta.invoice_submission_links l
           JOIN pacta.invoice_submissions s ON s.id = l.submission_id
           WHERE l.target_id IN (${tPh}) AND s.status <> 'withdrawn'
           LIMIT ${MAX_INVOICE_NODES * 4}`,
          tIds,
        )
      ).rows

      const subIds = [...new Set(linkRows.map((r) => String(r.submission_id)))].slice(0, MAX_INVOICE_NODES)
      if (subIds.length > 0) {
        const sPh = subIds.map((_, i) => `$${i + 1}`).join(', ')
        const subRows = (
          await pool.query<QueryResultRow>(
            `SELECT s.id, s.code, s.submission_kind, s.status, s.return_reason_code,
                    s.preview_recognition, s.submitted_by_auth_user_id, f.file_name
             FROM pacta.invoice_submissions s
             LEFT JOIN folio.files f ON f.id = s.folio_file_id
             WHERE s.id IN (${sPh})
             ORDER BY s.created_at DESC`,
            subIds,
          )
        ).rows

        const visibleLinksBySub = new Map<
          string,
          Array<{
            linkKind: 'dispatch_batch' | 'fulfillment_line' | 'vehicle_group' | 'folio_contract' | 'other_cost_item'
            targetId: string
          }>
        >()
        for (const l of linkRows) {
          const sid = String(l.submission_id)
          if (!visibleTargetIds.has(String(l.target_id))) continue
          const list = visibleLinksBySub.get(sid) ?? []
          list.push({
            linkKind: l.link_kind as PactaLineageInvoiceSubmissionNode['links'][number]['linkKind'],
            targetId: String(l.target_id),
          })
          visibleLinksBySub.set(sid, list)
        }

        let redactedSeq = 0
        for (const s of subRows) {
          const realId = String(s.id)
          const links = visibleLinksBySub.get(realId) ?? []
          if (links.length === 0) continue

          // P0-1: Strict submitter-only isolation (even admins & managers CANNOT view others' PI code/invoiceNo/file!)
          const isOwnSubmission = String(s.submitted_by_auth_user_id) === actor.authUserId
          if (isOwnSubmission) {
            const reasonCode = s.return_reason_code ? (String(s.return_reason_code) as InvoiceReturnReasonCode) : null
            invoiceSubmissions.push({
              id: realId,
              isOwnSubmission: true,
              isRedacted: false,
              code: String(s.code),
              submissionKind: s.submission_kind as PactaLineageInvoiceSubmissionNode['submissionKind'],
              status: s.status as PactaLineageInvoiceSubmissionNode['status'],
              returnReasonCode: reasonCode,
              returnReasonLabel: reasonCode ? (INVOICE_RETURN_REASON_LABELS[reasonCode] ?? null) : null,
              invoiceNumber: extractPreviewStringField(s.preview_recognition, 'invoiceNumber'),
              issueDate: extractPreviewStringField(s.preview_recognition, 'issueDate'),
              fileName: s.file_name ? String(s.file_name) : null,
              links,
            })
          } else {
            redactedSeq += 1
            invoiceSubmissions.push({
              id: `redacted-submission-${redactedSeq}`,
              isOwnSubmission: false,
              isRedacted: true,
              code: null,
              submissionKind: s.submission_kind as PactaLineageInvoiceSubmissionNode['submissionKind'],
              status: s.status as PactaLineageInvoiceSubmissionNode['status'],
              returnReasonCode: null,
              returnReasonLabel: null,
              invoiceNumber: null,
              issueDate: null,
              fileName: null,
              links,
            })
          }
        }
      }
    }
  }

  return {
    rootKind: input.rootKind,
    rootId,
    rootLabel,
    hasPrunedBranches,
    isTruncatedByNodeCap,
    contracts,
    supplyLinks,
    batches,
    batchCollapsedSummary,
    expenses,
    invoiceSubmissions,
  }
}
