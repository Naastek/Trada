import type { QueryResultRow } from 'pg'
import {
  formatFenToMoney,
  parseMoneyToFen,
  safeCoreTableColumns,
  safeCoreTableExists,
} from './businessCosts.js'
import {
  computeCustomerShareSummary,
  round3,
  summarizePanoramaCosts,
  type DenominatorContractCandidate,
} from './customerBusinessMath.js'
import { toDateOnly } from './contracts.js'
import {
  collectCustomerPurchases,
  computeScopedLineTonnage,
  getCustomerDisplayInfo,
  isCustomerKeyAllowedByScope,
  isScopeEmpty,
  loadScopedGraph,
  normalizeCustomerKey,
  placeholders,
  queryCustomerBusinessCosts,
  queryCustomerBusinessOrders,
  resolveAnchorContracts,
  toNumberOrNull,
  type CustomerBusinessRequestCache,
  type EnrichedContract,
  type LoadedCoreGraph,
} from './customerBusiness.js'
import {
  ALL_CUSTOMERS_KEY,
  PENDING_ATTRIBUTION_BUCKET_KEY,
  STOCKPILE_PURCHASE_BUCKET_KEY,
  UNGROUPED_SUB_BUSINESS_ID,
  type CurrencyAmountItem,
  type CustomerBusinessLineageOptionsPayload,
  type CustomerBusinessLineagePayload,
  type CustomerBusinessScope,
  type CustomerBusinessStatusFilter,
  type LineageAnchorKind,
  type LineageBatchVehicleInfo,
  type LineageContractAddendumRef,
  type LineageContractLinkBridgeNode,
  type LineageCostBrief,
  type LineageDefaultAnchor,
  type LineageDownstreamSaleNode,
  type LineageEdge,
  type LineageEvidenceKind,
  type LineageFulfillmentBatchNode,
  type LineageInvolvedCustomer,
  type LineageOptionBatch,
  type LineageOptionContract,
  type LineageOptionCustomer,
  type LineageOptionDeal,
  type LineageOrderFulfillmentMode,
  type LineagePurchaseDestinationRef,
  type LineageSubBusinessNode,
  type LineageSupplyPlanNode,
  type LineageUpstreamPurchaseNode,
  type PanoramaCostRow,
  type PanoramaOrderContractAllocation,
  type SupplyEvidenceKind,
} from './customerBusinessTypes.js'
import type { Queryable } from './sequences.js'

const DEFAULT_BATCH_LIMIT = 5
const MAX_BATCH_LIMIT = 50

const EVIDENCE_PRIORITY: Record<LineageEvidenceKind, number> = {
  fulfilled: 3,
  supply_link: 2,
  contract_link: 1,
  same_deal: 0,
}

function upgradeEvidence(prev: LineageEvidenceKind | undefined, next: LineageEvidenceKind): LineageEvidenceKind {
  if (!prev) return next
  return EVIDENCE_PRIORITY[next] > EVIDENCE_PRIORITY[prev] ? next : prev
}

function toTrimmedOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function isBatchHeaderOutOfScope(params: {
  scope: CustomerBusinessScope
  customerGroupId: string | null
  customerEntityId: string | null
  createdByAuthUserId: string | null
  resolveEntityGroupIds: (entityId: string) => readonly string[]
}): boolean {
  const { scope, customerGroupId, customerEntityId, createdByAuthUserId, resolveEntityGroupIds } = params
  if (scope.mode === 'all') return false
  if (scope.mode === 'customer_groups') {
    const allowed = new Set(scope.allowedFolioGroupIds)
    if (customerGroupId) {
      return !allowed.has(customerGroupId)
    }
    if (customerEntityId) {
      const groupIds = resolveEntityGroupIds(customerEntityId)
      return !groupIds.some((gid) => allowed.has(gid))
    }
    return false
  }
  const visibleOwners = new Set(scope.visibleOwnerAuthUserIds)
  if (createdByAuthUserId && !visibleOwners.has(createdByAuthUserId)) {
    return true
  }
  return false
}

function deriveLineageOrderFulfillmentMode(params: {
  businessType: string | null
  shipFromWarehouseKind: string | null
  purchaseAllocations: PanoramaOrderContractAllocation[]
  maskedPurchaseAllocationCount: number
  saleAllocations: PanoramaOrderContractAllocation[]
  maskedSaleAllocationCount: number
}): LineageOrderFulfillmentMode {
  const {
    businessType,
    shipFromWarehouseKind,
    purchaseAllocations,
    maskedPurchaseAllocationCount,
    saleAllocations,
    maskedSaleAllocationCount,
  } = params
  if (businessType === 'transfer' || businessType === 'sample') {
    return 'transfer_or_sample'
  }
  const hasPurchase = purchaseAllocations.length > 0 || maskedPurchaseAllocationCount > 0
  const hasSale = saleAllocations.length > 0 || maskedSaleAllocationCount > 0
  if (businessType === 'stockpile' || (hasPurchase && !hasSale)) {
    return 'stockpile_inbound'
  }
  const hasWarehousePoolMwac =
    purchaseAllocations.some((a) => a.costSourceMode === 'warehouse_pool_mwac') ||
    saleAllocations.some((a) => a.costSourceMode === 'warehouse_pool_mwac')
  if ((shipFromWarehouseKind === 'xsy_port_warehouse' && !hasPurchase) || hasWarehousePoolMwac) {
    return 'warehouse_outbound'
  }
  return 'direct_ship'
}

function formatTonEdgeLabel(ton: number | null, boxQty: number | null, unit: string): string | null {
  if (ton !== null && Number.isFinite(ton) && ton > 0) {
    return `${round3(ton)}吨`
  }
  if (boxQty !== null && Number.isFinite(boxQty) && boxQty > 0) {
    return `${boxQty}${unit}`
  }
  return null
}

function formatPlanEdgeLabel(qty: number | null, unit: string | null): string | null {
  if (qty !== null && Number.isFinite(qty) && qty > 0) {
    return `预占 ${round3(qty)}${unit ?? ''}`
  }
  return '计划预占'
}

function toCostBrief(c: PanoramaCostRow): LineageCostBrief {
  return {
    id: c.id,
    code: c.code,
    costType: c.costType,
    label: c.label,
    sourceScope: c.sourceScope,
    borneBy: c.borneBy,
    currency: c.currency,
    effectiveAmount: c.effectiveAmount,
    scopedAmount: c.scopedAmount,
    isScopeTruncated: c.isScopeTruncated,
    allocationLines: c.allocationLines,
    maskedAllocationCount: c.maskedAllocationCount,
  }
}

function buildRelatedAddendums(
  contract: EnrichedContract,
  allContracts: Iterable<EnrichedContract>,
  eligibility: Map<string, { included: boolean; reason: string | null }>,
): LineageContractAddendumRef[] {
  const familyRootId = contract.parentContractId ?? contract.folioContractId
  const out: LineageContractAddendumRef[] = []
  for (const candidate of allContracts) {
    if (candidate.folioContractId === contract.folioContractId) continue
    const isChild = candidate.parentContractId === contract.folioContractId
    const isSiblingOrParent =
      contract.parentContractId !== null &&
      (candidate.folioContractId === familyRootId || candidate.parentContractId === familyRootId)
    if (!isChild && !isSiblingOrParent) continue
    const elig = eligibility.get(candidate.folioContractId)
    out.push({
      folioContractId: candidate.folioContractId,
      code: candidate.code,
      title: candidate.title,
      documentNature: candidate.documentNature,
      addendumMode: candidate.addendumMode,
      agreedTon: candidate.agreedTon,
      currency: candidate.currency,
      totalTaxInclusiveAmount: candidate.totalTaxInclusiveAmount,
      isIncludedInDenominator: candidate.contractKind === 'sale' ? (elig?.included ?? true) : false,
      exclusionReason: candidate.contractKind === 'sale' ? (elig?.reason ?? null) : null,
    })
  }
  return out
}

async function countOutOfScopePurchaseDestinations(
  pool: Queryable,
  purchaseFolioIds: string[],
  visibleFolioIds: Set<string>,
  scope: CustomerBusinessScope,
): Promise<Map<string, number>> {
  const result = new Map<string, number>()
  if (scope.mode === 'all' || purchaseFolioIds.length === 0) return result

  const outSaleIdsByPurchase = new Map<string, Set<string>>()
  const recordExternal = (pFid: string, sFid: string) => {
    if (!pFid || !sFid || visibleFolioIds.has(sFid)) return
    const set = outSaleIdsByPurchase.get(pFid) ?? new Set<string>()
    set.add(sFid)
    outSaleIdsByPurchase.set(pFid, set)
  }

  const [hasSupplyLinks, hasContractLinks, hasLegalContracts, hasPactaAllocs] = await Promise.all([
    safeCoreTableExists(pool, 'folio', 'contract_supply_links'),
    safeCoreTableExists(pool, 'public', 'contract_links'),
    safeCoreTableExists(pool, 'public', 'legal_contracts'),
    safeCoreTableExists(pool, 'pacta', 'contract_allocations'),
  ])

  const pPh = placeholders(purchaseFolioIds.length)

  if (hasSupplyLinks) {
    const res = await pool.query<QueryResultRow & { purchase_contract_id: string; sales_contract_id: string }>(
      `SELECT purchase_contract_id, sales_contract_id
       FROM folio.contract_supply_links
       WHERE status = 'active'
         AND purchase_contract_id IN (${pPh})
         AND sales_contract_id IS NOT NULL`,
      purchaseFolioIds,
    )
    for (const r of res.rows) {
      recordExternal(String(r.purchase_contract_id), String(r.sales_contract_id))
    }
  }

  if (hasContractLinks && hasLegalContracts) {
    const res = await pool.query<QueryResultRow & { p_fid: string; s_fid: string | null; s_lid: string }>(
      `SELECT lc_p.folio_contract_id AS p_fid, lc_s.folio_contract_id AS s_fid, cl.sale_contract_id AS s_lid
       FROM public.contract_links cl
       JOIN public.legal_contracts lc_p ON lc_p.id = cl.purchase_contract_id
       LEFT JOIN public.legal_contracts lc_s ON lc_s.id = cl.sale_contract_id
       WHERE lc_p.folio_contract_id IN (${pPh})`,
      purchaseFolioIds,
    )
    for (const r of res.rows) {
      recordExternal(String(r.p_fid), String(r.s_fid ?? `legal:${r.s_lid}`))
    }
  }

  if (hasPactaAllocs) {
    const res = await pool.query<QueryResultRow & { p_fid: string; s_fid: string }>(
      `SELECT DISTINCT ca_p.folio_contract_id AS p_fid, ca_s.folio_contract_id AS s_fid
       FROM pacta.contract_allocations ca_p
       JOIN pacta.contract_allocations ca_s
         ON ca_s.fulfillment_line_id = ca_p.fulfillment_line_id
        AND ca_s.contract_direction = 'sale'
        AND ca_s.allocation_status <> 'cancelled'
       WHERE ca_p.contract_direction = 'purchase'
         AND ca_p.allocation_status <> 'cancelled'
         AND ca_p.folio_contract_id IN (${pPh})`,
      purchaseFolioIds,
    )
    for (const r of res.rows) {
      recordExternal(String(r.p_fid), String(r.s_fid))
    }
  }

  for (const [pFid, set] of outSaleIdsByPurchase.entries()) {
    if (set.size > 0) result.set(pFid, set.size)
  }
  return result
}

/**
 * Structured 4-ring lineage query centered on a single deal (sub-business), contract, or dispatch batch:
 * Ring 1 (Left): Upstream purchase contracts & warehouse stockpile pools
 * Ring 2 (Mid-left): Fulfillment batches (full multi-contract splits, paginated) + active supply plans + deduplicated costs
 * Ring 3 (Mid-right): Downstream sales contracts & parent/addendum breakdown
 * Ring 4 (Right): Sub-business attribution & 100% customer group sales share summary
 */
export async function queryCustomerBusinessLineage(
  pool: Queryable,
  scope: CustomerBusinessScope,
  options: {
    anchorKind: LineageAnchorKind
    anchorId: string
    customerKey?: string | null
    batchLimit?: number
    statusFilter?: CustomerBusinessStatusFilter
  },
): Promise<CustomerBusinessLineagePayload | null> {
  if (isScopeEmpty(scope)) return null
  if (!isCustomerKeyAllowedByScope(options.customerKey, scope)) return null
  const anchorId = options.anchorId.trim()
  if (!anchorId) return null

  const statusFilter: CustomerBusinessStatusFilter = options.statusFilter ?? 'all'
  const isCustomerAnchor = options.anchorKind === 'customer'
  const normalizedCustomerAnchorId = isCustomerAnchor ? normalizeCustomerKey(anchorId) : null
  const isAllCustomersAnchor = isCustomerAnchor && normalizedCustomerAnchorId === ALL_CUSTOMERS_KEY
  if (isCustomerAnchor) {
    if (!normalizedCustomerAnchorId) return null
    if (!isCustomerKeyAllowedByScope(normalizedCustomerAnchorId, scope)) return null
  }

  const batchLimit = Math.min(
    MAX_BATCH_LIMIT,
    Math.max(1, Math.floor(options.batchLimit ?? DEFAULT_BATCH_LIMIT)),
  )

  // Step 1: Load bounded anchor graph (with fulfillment & supply links; costs are loaded once by queryCustomerBusinessCosts)
  const anchorGraph = await loadScopedGraph(pool, scope, statusFilter, {
    anchorContractId: options.anchorKind === 'contract' ? anchorId : null,
    anchorDealId: options.anchorKind === 'deal' ? anchorId : null,
    anchorBatchId: options.anchorKind === 'batch' ? anchorId : null,
    targetCustomerKey: isCustomerAnchor ? normalizedCustomerAnchorId : (options.customerKey ?? null),
    skipCosts: true,
  })

  if (isCustomerAnchor && !isCustomerKeyAllowedByScope(normalizedCustomerAnchorId, scope, anchorGraph)) {
    return null
  }

  const isBatchAnchor = options.anchorKind === 'batch'
  let sharedAuthAllGraphPromise: Promise<LoadedCoreGraph> | null = null
  const getSharedAuthAllGraph = (): Promise<LoadedCoreGraph> => {
    if (statusFilter === 'all' && isAllCustomersAnchor) {
      return Promise.resolve(anchorGraph)
    }
    if (!sharedAuthAllGraphPromise) {
      sharedAuthAllGraphPromise =
        scope.mode === 'all' &&
        options.anchorKind === 'deal' &&
        anchorId !== UNGROUPED_SUB_BUSINESS_ID
          ? loadScopedGraph(pool, scope, 'all', {
              anchorDealId: anchorId,
              skipFulfillmentAndCosts: true,
            })
          : scope.mode === 'all' &&
              isCustomerAnchor &&
              !isAllCustomersAnchor &&
              normalizedCustomerAnchorId
            ? loadScopedGraph(pool, scope, 'all', {
                targetCustomerKey: normalizedCustomerAnchorId,
                skipFulfillmentAndCosts: true,
              })
            : loadScopedGraph(pool, scope, 'all', {
                skipFulfillmentAndCosts: true,
              })
    }
    return sharedAuthAllGraphPromise
  }
  const reusableAuthAllGraph: LoadedCoreGraph | (() => Promise<LoadedCoreGraph>) =
    statusFilter === 'all' && isAllCustomersAnchor ? anchorGraph : getSharedAuthAllGraph
  const sharedRequestCache: CustomerBusinessRequestCache = {
    dealCoverage: new Map(),
    targetLineIds: new Map(),
    batchWarehouses: new Map(),
    lineDetails: new Map(),
    orderCostAllocs: new Map(),
    executionRows: new Map(),
  }

  let preloadedBatchOrders: Awaited<ReturnType<typeof queryCustomerBusinessOrders>> = null
  let anchorResolved: ReturnType<typeof resolveAnchorContracts>

  if (options.anchorKind === 'batch') {
    preloadedBatchOrders = await queryCustomerBusinessOrders(pool, scope, {
      scopeKind: 'batch',
      scopeId: anchorId,
      customerKey: options.customerKey,
      statusFilter,
      preloadedGraph: anchorGraph,
      preloadedAuthAllGraph: reusableAuthAllGraph,
      requestCache: sharedRequestCache,
      includeFinanceStatus: false,
      includeOrderCostCount: false,
    })
    if (!preloadedBatchOrders || preloadedBatchOrders.orders.length === 0) return null

    const batchContracts = new Map<string, EnrichedContract>()
    for (const o of preloadedBatchOrders.orders) {
      for (const pa of o.purchaseAllocations) {
        if (pa.folioContractId) {
          const c = anchorGraph.contractsByFolioId.get(pa.folioContractId)
          if (c) batchContracts.set(c.folioContractId, c)
        }
      }
      for (const sa of o.saleAllocations) {
        if (sa.folioContractId) {
          const c = anchorGraph.contractsByFolioId.get(sa.folioContractId)
          if (c) batchContracts.set(c.folioContractId, c)
        }
      }
    }
    if (batchContracts.size === 0) return null
    const targetContracts = [...batchContracts.values()]
    anchorResolved = {
      found: true,
      scopeLabel: preloadedBatchOrders.scopeLabel,
      customerName: preloadedBatchOrders.customerName,
      parentDeal: preloadedBatchOrders.parentDeal,
      targetContracts,
      targetDealId: preloadedBatchOrders.parentDeal?.id ?? null,
    }
  } else {
    anchorResolved = resolveAnchorContracts(
      anchorGraph,
      options.anchorKind,
      isCustomerAnchor ? normalizedCustomerAnchorId! : anchorId,
      isCustomerAnchor ? normalizedCustomerAnchorId : options.customerKey,
    )
    if (!anchorResolved.found) return null
    if (
      isCustomerAnchor &&
      anchorResolved.targetContracts.length === 0 &&
      (anchorResolved.targetDealIds?.length ?? 0) === 0
    ) {
      return null
    }
  }

  const anchorContract =
    options.anchorKind === 'contract'
      ? (anchorGraph.contractsByFolioId.get(anchorId) ?? anchorGraph.contractsByLegalId.get(anchorId) ?? null)
      : null
  const anchorDeal =
    options.anchorKind === 'deal' && anchorId !== UNGROUPED_SUB_BUSINESS_ID
      ? (anchorGraph.dealsById.get(anchorId) ?? null)
      : anchorContract?.dealId
        ? (anchorGraph.dealsById.get(anchorContract.dealId) ?? null)
        : anchorResolved.targetDealId
          ? (anchorGraph.dealsById.get(anchorResolved.targetDealId) ?? null)
          : null

  // Determine the customer key for Ring 4 100% customer denominator
  const requestedCustKey =
    options.customerKey && options.customerKey.trim()
      ? (() => {
          const norm = normalizeCustomerKey(options.customerKey)
          return norm === ALL_CUSTOMERS_KEY ? null : norm
        })()
      : null

  const isConcreteKey = (key: string): boolean => key.startsWith('group:') || key.startsWith('entity:')

  let effectiveCustomerKey = isCustomerAnchor ? normalizedCustomerAnchorId! : requestedCustKey
  if (!effectiveCustomerKey) {
    if (isBatchAnchor) {
      const concreteKeys = new Set<string>()
      const batchSales = anchorResolved.targetContracts.filter((c) => c.contractKind === 'sale')
      for (const s of batchSales) {
        if (isConcreteKey(s.resolvedCustomerKey)) concreteKeys.add(s.resolvedCustomerKey)
      }
      if (concreteKeys.size === 0) {
        for (const c of anchorResolved.targetContracts) {
          if (isConcreteKey(c.resolvedCustomerKey)) concreteKeys.add(c.resolvedCustomerKey)
        }
      }
      // Single customer -> single-customer banner; 0 or >=2 customers -> honest cross-customer banner (ALL_CUSTOMERS_KEY)
      effectiveCustomerKey = concreteKeys.size === 1 ? [...concreteKeys][0]! : ALL_CUSTOMERS_KEY
    } else if (anchorContract) {
      const concreteKeys = new Set<string>()
      if (isConcreteKey(anchorContract.resolvedCustomerKey)) {
        concreteKeys.add(anchorContract.resolvedCustomerKey)
      }
      if (anchorContract.contractKind === 'purchase') {
        const candidateSaleIds = new Set<string>([
          ...anchorContract.linkedSaleFolioIds,
          ...(anchorGraph.fulfilledPairsByPurchase.get(anchorContract.folioContractId)?.keys() ?? []),
          ...(anchorGraph.contractLinkPairs.get(anchorContract.folioContractId) ?? []),
        ])
        for (const sl of anchorGraph.supplyLinkDetails) {
          if (sl.purchaseContractId === anchorContract.folioContractId) {
            candidateSaleIds.add(sl.salesContractId)
          }
        }
        if (anchorContract.dealId) {
          for (const dc of anchorGraph.contractsByDealId.get(anchorContract.dealId) ?? []) {
            if (dc.contractKind === 'sale') candidateSaleIds.add(dc.folioContractId)
          }
        }
        for (const sid of candidateSaleIds) {
          const sc = anchorGraph.contractsByFolioId.get(sid)
          if (sc && isConcreteKey(sc.resolvedCustomerKey)) {
            concreteKeys.add(sc.resolvedCustomerKey)
          }
        }
      }
      // Single customer -> single-customer banner; 0 (stockpile) or >=2 (multi-customer) -> honest ALL_CUSTOMERS_KEY
      effectiveCustomerKey = concreteKeys.size === 1 ? [...concreteKeys][0]! : ALL_CUSTOMERS_KEY
    } else if (anchorDeal) {
      effectiveCustomerKey = anchorGraph.dealPrimaryBucket.get(anchorDeal.id) ?? ALL_CUSTOMERS_KEY
    } else {
      effectiveCustomerKey = ALL_CUSTOMERS_KEY
    }
  }

  // Step 2: Load full customer graph (single-customer bounded SQL) so Ring 4 100% sales denominator is exact
  const isConcreteCustomer = isConcreteKey(effectiveCustomerKey)
  const customerGraph: LoadedCoreGraph =
    isConcreteCustomer && !isCustomerAnchor
      ? await loadScopedGraph(pool, scope, statusFilter, {
          targetCustomerKey: effectiveCustomerKey,
          skipCosts: true,
        })
      : anchorGraph

  // Enforce strict scope check on explicitly requested customerKey or customer anchor (prevents cross-group / cross-owner name probing)
  if (requestedCustKey && !isCustomerKeyAllowedByScope(requestedCustKey, scope, customerGraph)) {
    return null
  }
  if (isCustomerAnchor && !isCustomerKeyAllowedByScope(effectiveCustomerKey, scope, customerGraph)) {
    return null
  }

  // Merge lookup maps across anchorGraph & customerGraph (both strictly scope-filtered!)
  const mergedContractsByFolioId = new Map<string, EnrichedContract>(customerGraph.contractsByFolioId)
  for (const [fid, c] of anchorGraph.contractsByFolioId.entries()) {
    if (!mergedContractsByFolioId.has(fid)) mergedContractsByFolioId.set(fid, c)
  }
  const mergedContractsByLegalId = new Map<string, EnrichedContract>(customerGraph.contractsByLegalId)
  for (const [lid, c] of anchorGraph.contractsByLegalId.entries()) {
    if (!mergedContractsByLegalId.has(lid)) mergedContractsByLegalId.set(lid, c)
  }
  const mergedDealsById = new Map(customerGraph.dealsById)
  for (const [did, d] of anchorGraph.dealsById.entries()) {
    if (!mergedDealsById.has(did)) mergedDealsById.set(did, d)
  }

  // Step 3: Reuse queryCustomerBusinessOrders & queryCustomerBusinessCosts for 100% consistent splits & cost redaction
  const queryAnchorId = isCustomerAnchor ? effectiveCustomerKey : anchorId
  const reusableAnchorGraph: LoadedCoreGraph =
    options.anchorKind === 'deal' && anchorId === UNGROUPED_SUB_BUSINESS_ID && isConcreteCustomer
      ? customerGraph
      : anchorGraph
  const [ordersPayload, costsPayload] = await Promise.all([
    preloadedBatchOrders
      ? Promise.resolve(preloadedBatchOrders)
      : queryCustomerBusinessOrders(pool, scope, {
          scopeKind: options.anchorKind,
          scopeId: queryAnchorId,
          customerKey: isConcreteCustomer ? effectiveCustomerKey : options.customerKey,
          statusFilter,
          preloadedGraph: reusableAnchorGraph,
          preloadedAuthAllGraph: reusableAuthAllGraph,
          requestCache: sharedRequestCache,
          includeFinanceStatus: false,
          includeOrderCostCount: false,
        }),
    queryCustomerBusinessCosts(pool, scope, {
      scopeKind: options.anchorKind,
      scopeId: queryAnchorId,
      customerKey: isConcreteCustomer ? effectiveCustomerKey : options.customerKey,
      statusFilter,
      preloadedGraph: reusableAnchorGraph,
      preloadedAuthAllGraph: reusableAuthAllGraph,
      requestCache: sharedRequestCache,
      includeFinanceStatus: false,
    }),
  ])

  const allOrders = ordersPayload?.orders ?? []
  const allCosts = costsPayload?.costs ?? []

  // Fetch ship_from_warehouse, ship_to_location, mode, schedule & receiver metadata for batches in one bounded query
  interface DispatchBatchLineageMeta {
    warehouseId: string | null
    warehouseName: string | null
    shipToWarehouseName: string | null
    businessType: string | null
    shipFromWarehouseKind: string | null
    customerGroupId: string | null
    customerEntityId: string | null
    createdByAuthUserId: string | null
    pickupDate: string | null
    shippingDate: string | null
    arrivalDate: string | null
    receivingCompanyName: string | null
    receiverName: string | null
    receiverPhone: string | null
    receiverAddress: string | null
    notes: string | null
  }
  const batchWarehouseByBatchId = new Map<
    string,
    { warehouseId: string | null; warehouseName: string | null; shipToWarehouseName: string | null }
  >(sharedRequestCache.batchWarehouses)
  const batchMetaByBatchId = new Map<string, DispatchBatchLineageMeta>()
  for (const [bid, snap] of sharedRequestCache.batchWarehouses?.entries() ?? []) {
    batchMetaByBatchId.set(bid, {
      warehouseId: snap.warehouseId,
      warehouseName: snap.warehouseName,
      shipToWarehouseName: snap.shipToWarehouseName,
      businessType: snap.businessType ?? null,
      shipFromWarehouseKind: snap.shipFromWarehouseKind ?? null,
      customerGroupId: snap.customerGroupId ?? null,
      customerEntityId: snap.customerEntityId ?? null,
      createdByAuthUserId: snap.createdByAuthUserId ?? null,
      pickupDate: snap.pickupDate ?? null,
      shippingDate: snap.shippingDate ?? null,
      arrivalDate: snap.arrivalDate ?? null,
      receivingCompanyName: snap.receivingCompanyName ?? null,
      receiverName: snap.receiverName ?? null,
      receiverPhone: snap.receiverPhone ?? null,
      receiverAddress: snap.receiverAddress ?? null,
      notes: snap.notes ?? null,
    })
  }
  const allBatchIds = [
    ...new Set(
      allOrders
        .map((o) => o.dispatchBatchId)
        .filter((id): id is string => Boolean(id && !batchMetaByBatchId.has(id))),
    ),
  ]
  if (allBatchIds.length > 0 && (await safeCoreTableExists(pool, 'pacta', 'dispatch_batches'))) {
    const dbCols = await safeCoreTableColumns(pool, 'pacta', 'dispatch_batches')
    const hasWhId = dbCols.has('ship_from_warehouse_id')
    const hasWhRaw = dbCols.has('ship_from_warehouse_raw')
    const hasShipToId = dbCols.has('ship_to_location_id')
    const hasShipToRaw = dbCols.has('ship_to_warehouse_raw')
    const hasDestCity = dbCols.has('destination_city')
    const hasBusinessType = dbCols.has('business_type')
    const hasWhKind = dbCols.has('ship_from_warehouse_kind')
    const hasCustGroupId = dbCols.has('customer_group_id')
    const hasCustEntityId = dbCols.has('customer_entity_id')
    const hasCreatedBy = dbCols.has('created_by_auth_user_id')
    const hasPickupDate = dbCols.has('pickup_date')
    const hasShippingDate = dbCols.has('shipping_date')
    const hasArrivalDate = dbCols.has('arrival_date')
    const hasReceivingCo = dbCols.has('receiving_company_name')
    const hasReceiverName = dbCols.has('receiver_name')
    const hasReceiverPhone = dbCols.has('receiver_phone')
    const hasReceiverAddr = dbCols.has('receiver_address')
    const hasNotes = dbCols.has('notes')
    const whRes = await pool.query<QueryResultRow>(
      `SELECT id,
              ${hasWhId ? 'ship_from_warehouse_id' : 'NULL::text AS ship_from_warehouse_id'},
              ${hasWhRaw ? 'ship_from_warehouse_raw' : 'NULL::text AS ship_from_warehouse_raw'},
              ${hasShipToId ? 'ship_to_location_id' : 'NULL::text AS ship_to_location_id'},
              ${hasShipToRaw ? 'ship_to_warehouse_raw' : 'NULL::text AS ship_to_warehouse_raw'},
              ${hasDestCity ? 'destination_city' : 'NULL::text AS destination_city'},
              ${hasBusinessType ? 'business_type' : 'NULL::text AS business_type'},
              ${hasWhKind ? 'ship_from_warehouse_kind' : 'NULL::text AS ship_from_warehouse_kind'},
              ${hasCustGroupId ? 'customer_group_id' : 'NULL::text AS customer_group_id'},
              ${hasCustEntityId ? 'customer_entity_id' : 'NULL::text AS customer_entity_id'},
              ${hasCreatedBy ? 'created_by_auth_user_id' : 'NULL::text AS created_by_auth_user_id'},
              ${hasPickupDate ? 'pickup_date' : 'NULL::text AS pickup_date'},
              ${hasShippingDate ? 'shipping_date' : 'NULL::text AS shipping_date'},
              ${hasArrivalDate ? 'arrival_date' : 'NULL::text AS arrival_date'},
              ${hasReceivingCo ? 'receiving_company_name' : 'NULL::text AS receiving_company_name'},
              ${hasReceiverName ? 'receiver_name' : 'NULL::text AS receiver_name'},
              ${hasReceiverPhone ? 'receiver_phone' : 'NULL::text AS receiver_phone'},
              ${hasReceiverAddr ? 'receiver_address' : 'NULL::text AS receiver_address'},
              ${hasNotes ? 'notes' : 'NULL::text AS notes'}
       FROM pacta.dispatch_batches
       WHERE id IN (${placeholders(allBatchIds.length)})`,
      allBatchIds,
    )
    for (const r of whRes.rows) {
      const bid = String(r.id)
      const whId = r.ship_from_warehouse_id ? String(r.ship_from_warehouse_id) : null
      const whRaw = toTrimmedOrNull(r.ship_from_warehouse_raw)
      const whName =
        (whId ? (anchorGraph.catalog.locationsById.get(whId)?.name ?? customerGraph.catalog.locationsById.get(whId)?.name ?? null) : null) ??
        whRaw
      const shipToId = r.ship_to_location_id ? String(r.ship_to_location_id) : null
      const shipToRaw = toTrimmedOrNull(r.ship_to_warehouse_raw)
      const destCity = toTrimmedOrNull(r.destination_city)
      const shipToName =
        (shipToId
          ? (anchorGraph.catalog.locationsById.get(shipToId)?.name ??
            customerGraph.catalog.locationsById.get(shipToId)?.name ??
            null)
          : null) ??
        shipToRaw ??
        destCity
      batchWarehouseByBatchId.set(bid, {
        warehouseId: whId,
        warehouseName: whName,
        shipToWarehouseName: shipToName,
      })
      batchMetaByBatchId.set(bid, {
        warehouseId: whId,
        warehouseName: whName,
        shipToWarehouseName: shipToName,
        businessType: toTrimmedOrNull(r.business_type),
        shipFromWarehouseKind: toTrimmedOrNull(r.ship_from_warehouse_kind),
        customerGroupId: r.customer_group_id ? String(r.customer_group_id) : null,
        customerEntityId: r.customer_entity_id ? String(r.customer_entity_id) : null,
        createdByAuthUserId: toTrimmedOrNull(r.created_by_auth_user_id),
        pickupDate: toDateOnly(r.pickup_date),
        shippingDate: toDateOnly(r.shipping_date),
        arrivalDate: toDateOnly(r.arrival_date),
        receivingCompanyName: toTrimmedOrNull(r.receiving_company_name),
        receiverName: toTrimmedOrNull(r.receiver_name),
        receiverPhone: toTrimmedOrNull(r.receiver_phone),
        receiverAddress: toTrimmedOrNull(r.receiver_address),
        notes: toTrimmedOrNull(r.notes),
      })
    }
  }

  // Step 4: Identify all contracts participating in this lineage and their documentary evidence level
  const purchaseEvidence = new Map<string, LineageEvidenceKind>()
  const saleEvidence = new Map<string, LineageEvidenceKind>()
  const warehousePools = new Map<string, { id: string; name: string; evidenceKind: LineageEvidenceKind }>()

  const registerWarehousePool = (whId: string | null, whName: string | null, evidence: LineageEvidenceKind): string => {
    const key = whId ? `warehouse:${whId}` : `warehouse:raw:${whName || 'unknown'}`
    const existing = warehousePools.get(key)
    const displayName = whName || '仓库备货池'
    if (existing) {
      existing.evidenceKind = upgradeEvidence(existing.evidenceKind, evidence)
    } else {
      warehousePools.set(key, { id: key, name: displayName, evidenceKind: evidence })
    }
    return key
  }

  // Anchor contracts seed (for batch anchor, contracts come strictly from the batch's own allocations below)
  if (!isBatchAnchor) {
    for (const tc of anchorResolved.targetContracts) {
      if (tc.contractKind === 'purchase') {
        purchaseEvidence.set(tc.folioContractId, upgradeEvidence(purchaseEvidence.get(tc.folioContractId), 'same_deal'))
      } else if (tc.contractKind === 'sale') {
        saleEvidence.set(tc.folioContractId, upgradeEvidence(saleEvidence.get(tc.folioContractId), 'same_deal'))
      }
    }
  }

  // From actual fulfillment orders (highest evidence: 'fulfilled')
  for (const order of allOrders) {
    for (const pa of order.purchaseAllocations) {
      if (pa.folioContractId && mergedContractsByFolioId.has(pa.folioContractId)) {
        purchaseEvidence.set(pa.folioContractId, upgradeEvidence(purchaseEvidence.get(pa.folioContractId), 'fulfilled'))
      }
      if (pa.costSourceMode === 'warehouse_pool_mwac') {
        registerWarehousePool(null, pa.targetWarehouseName, 'fulfilled')
      }
    }
    for (const sa of order.saleAllocations) {
      if (sa.folioContractId && mergedContractsByFolioId.has(sa.folioContractId)) {
        saleEvidence.set(sa.folioContractId, upgradeEvidence(saleEvidence.get(sa.folioContractId), 'fulfilled'))
      }
      if (sa.costSourceMode === 'warehouse_pool_mwac') {
        registerWarehousePool(null, sa.targetWarehouseName, 'fulfilled')
      }
    }
    // Direct dispatch from warehouse stockpile pool without upstream purchase contract allocation
    if (
      order.purchaseAllocations.length === 0 &&
      order.maskedPurchaseAllocationCount === 0 &&
      order.saleAllocations.length > 0 &&
      order.dispatchBatchId
    ) {
      const wh = batchWarehouseByBatchId.get(order.dispatchBatchId)
      if (wh && (wh.warehouseId || wh.warehouseName)) {
        registerWarehousePool(wh.warehouseId, wh.warehouseName, 'fulfilled')
      }
    }
  }

  // From active folio.contract_supply_links (evidence: 'supply_link') — skipped when focused on a concrete batch
  const anchorFolioSet = new Set(anchorResolved.targetContracts.map((c) => c.folioContractId))
  const seenSupplyLinkIds = new Set<string>()
  const supplyPlans: LineageSupplyPlanNode[] = []

  const allSupplyLinkDetails = [...anchorGraph.supplyLinkDetails, ...customerGraph.supplyLinkDetails]
  if (!isBatchAnchor) {
    for (const sl of allSupplyLinkDetails) {
    if (seenSupplyLinkIds.has(sl.id)) continue
    const saleContract = mergedContractsByFolioId.get(sl.salesContractId)
    const purchaseContract = sl.purchaseContractId ? mergedContractsByFolioId.get(sl.purchaseContractId) : undefined
    // Keep only supply links touching the anchor (or already included contracts) AND strictly within actor scope
    const touchesAnchor =
      anchorFolioSet.has(sl.salesContractId) ||
      (sl.purchaseContractId !== null && anchorFolioSet.has(sl.purchaseContractId))
    if (!touchesAnchor) continue
    if (!saleContract) continue
    if (sl.costSourceMode === 'contract_tier' && !purchaseContract) continue

    seenSupplyLinkIds.add(sl.id)
    saleEvidence.set(saleContract.folioContractId, upgradeEvidence(saleEvidence.get(saleContract.folioContractId), 'supply_link'))

    let purchaseNodeId: string | null = null
    const whName = sl.targetWarehouseFolioId
      ? (anchorGraph.catalog.locationsById.get(sl.targetWarehouseFolioId)?.name ??
        customerGraph.catalog.locationsById.get(sl.targetWarehouseFolioId)?.name ??
        null)
      : null
    if (sl.costSourceMode === 'warehouse_pool_mwac') {
      purchaseNodeId = registerWarehousePool(sl.targetWarehouseFolioId, whName, 'supply_link')
    } else if (purchaseContract) {
      purchaseNodeId = `purchase:${purchaseContract.folioContractId}`
      purchaseEvidence.set(
        purchaseContract.folioContractId,
        upgradeEvidence(purchaseEvidence.get(purchaseContract.folioContractId), 'supply_link'),
      )
    }

    const tierMeta =
      (sl.purchaseContractProductId
        ? (anchorGraph.contractProductMetaById.get(sl.purchaseContractProductId) ??
          customerGraph.contractProductMetaById.get(sl.purchaseContractProductId))
        : undefined) ??
      (sl.salesContractProductId
        ? (anchorGraph.contractProductMetaById.get(sl.salesContractProductId) ??
          customerGraph.contractProductMetaById.get(sl.salesContractProductId))
        : undefined)

    const prodName =
      anchorGraph.catalog.productsById.get(sl.productId)?.name ??
      customerGraph.catalog.productsById.get(sl.productId)?.name ??
      '未指定产品'

    supplyPlans.push({
      nodeId: `plan:${sl.id}`,
      supplyLinkId: sl.id,
      purchaseNodeId,
      purchaseContractId: purchaseContract?.folioContractId ?? null,
      purchaseContractCode: purchaseContract?.code ?? null,
      salesContractId: saleContract.folioContractId,
      salesContractCode: saleContract.code,
      productName: prodName,
      tierLabel: tierMeta?.tierLabel ?? null,
      deliveryMode: sl.deliveryMode,
      costSourceMode: sl.costSourceMode,
      targetWarehouseName: whName,
      plannedQuantity: sl.plannedQuantity,
      plannedUnit: sl.plannedUnit,
      note: sl.note,
    })
  }
  }

  // From explicit public.contract_links (evidence: 'contract_link') — skipped when focused on a concrete batch
  const explicitContractLinkPairs: Array<{ purchaseFolioId: string; saleFolioId: string }> = []
  const seenClPair = new Set<string>()
  if (!isBatchAnchor) {
    for (const pairMap of [anchorGraph.contractLinkPairs, customerGraph.contractLinkPairs]) {
      for (const [pFid, sSet] of pairMap.entries()) {
        for (const sFid of sSet) {
          const key = `${pFid}::${sFid}`
          if (seenClPair.has(key)) continue
          if (!anchorFolioSet.has(pFid) && !anchorFolioSet.has(sFid)) continue
          if (!mergedContractsByFolioId.has(pFid) || !mergedContractsByFolioId.has(sFid)) continue
          seenClPair.add(key)
          explicitContractLinkPairs.push({ purchaseFolioId: pFid, saleFolioId: sFid })
          purchaseEvidence.set(pFid, upgradeEvidence(purchaseEvidence.get(pFid), 'contract_link'))
          saleEvidence.set(sFid, upgradeEvidence(saleEvidence.get(sFid), 'contract_link'))
        }
      }
    }
  }

  // Also include same-deal peer contracts (marked honestly as 'same_deal', NEVER falsely labeled as 'supply'!)
  if (!isBatchAnchor && anchorDeal) {
    for (const c of mergedContractsByFolioId.values()) {
      if (c.dealId !== anchorDeal.id) continue
      if (c.contractKind === 'purchase' && !purchaseEvidence.has(c.folioContractId)) {
        purchaseEvidence.set(c.folioContractId, 'same_deal')
      } else if (c.contractKind === 'sale' && !saleEvidence.has(c.folioContractId)) {
        if (!isConcreteCustomer || c.resolvedCustomerKey === effectiveCustomerKey) {
          saleEvidence.set(c.folioContractId, 'same_deal')
        }
      }
    }
  }

  // Step 5: Compute Ring 4 exact 100% customer sales share summary (strictly sales-only denominator!)
  const customerSalesForDenom = [...customerGraph.contracts].filter((c) => {
    if (c.contractKind !== 'sale') return false
    if (isConcreteCustomer) return c.resolvedCustomerKey === effectiveCustomerKey
    return saleEvidence.has(c.folioContractId)
  })
  const customerScopedDealIds = new Set<string>()
  for (const s of customerSalesForDenom) {
    if (s.dealId && customerGraph.dealsById.has(s.dealId)) customerScopedDealIds.add(s.dealId)
  }
  const shouldIncludeCustomerDeal = (did: string): boolean => {
    const deal = customerGraph.dealsById.get(did)
    if (!deal) return false
    const dealContracts = customerGraph.contractsByDealId.get(did) ?? []
    return dealContracts.length > 0 || deal.status !== 'closed'
  }
  if (isConcreteCustomer) {
    for (const did of customerGraph.dealIdsByCustomerKey.get(effectiveCustomerKey) ?? []) {
      if (shouldIncludeCustomerDeal(did)) customerScopedDealIds.add(did)
    }
  }
  if (effectiveCustomerKey !== ALL_CUSTOMERS_KEY) {
    for (const [did, bucket] of customerGraph.dealPrimaryBucket.entries()) {
      if (bucket === effectiveCustomerKey && shouldIncludeCustomerDeal(did)) {
        customerScopedDealIds.add(did)
      }
    }
  }
  if (anchorDeal && mergedDealsById.has(anchorDeal.id)) {
    customerScopedDealIds.add(anchorDeal.id)
  }
  const hasVirtualUngrouped = customerSalesForDenom.some((s) => !s.dealId)
  const subMetaList: Array<{ id: string; name: string; isVirtual: boolean }> = []
  for (const did of customerScopedDealIds) {
    const d = mergedDealsById.get(did)
    if (d) subMetaList.push({ id: d.id, name: d.name, isVirtual: false })
  }
  if (hasVirtualUngrouped) {
    subMetaList.push({ id: UNGROUPED_SUB_BUSINESS_ID, name: '未归组合同', isVirtual: true })
  }

  const denomCandidates: DenominatorContractCandidate[] = customerSalesForDenom.map((s) => ({
    folioContractId: s.folioContractId,
    subBusinessId: s.dealId && customerScopedDealIds.has(s.dealId) ? s.dealId : UNGROUPED_SUB_BUSINESS_ID,
    subBusinessName:
      s.dealId && customerScopedDealIds.has(s.dealId)
        ? (mergedDealsById.get(s.dealId)?.name ?? '未命名子业务')
        : '未归组合同',
    isVirtualSubBusiness: !(s.dealId && customerScopedDealIds.has(s.dealId)),
    contractKind: s.contractKind,
    documentNature: s.documentNature,
    addendumMode: s.addendumMode,
    parentContractId: s.parentContractId,
    agreedTon: s.agreedTon,
    isFrameworkUnlimited: s.isFrameworkUnlimited,
    currency: s.currency,
    taxInclusiveAmountFen: s.taxInclusiveAmountFen,
  }))
  const { eligibility, bySubBusiness, shareSummary } = computeCustomerShareSummary(denomCandidates, subMetaList)

  // Step 6: Build Ring 2 batches (paginated to batchLimit; batch anchor shows all lines of that batch up to MAX_BATCH_LIMIT)
  const effectiveBatchLimit = isBatchAnchor
    ? Math.min(MAX_BATCH_LIMIT, Math.max(batchLimit, allOrders.length))
    : batchLimit
  const visibleBatchesRaw = allOrders.slice(0, effectiveBatchLimit)
  const costsByLineId = new Map<string, PanoramaCostRow[]>()
  const costsByExecId = new Map<string, PanoramaCostRow[]>()
  for (const cost of allCosts) {
    for (const al of cost.allocationLines) {
      if (al.fulfillmentLineId) {
        const list = costsByLineId.get(al.fulfillmentLineId) ?? []
        if (!list.some((x) => x.id === cost.id)) list.push(cost)
        costsByLineId.set(al.fulfillmentLineId, list)
      }
      if (al.executionId) {
        const list = costsByExecId.get(al.executionId) ?? []
        if (!list.some((x) => x.id === cost.id)) list.push(cost)
        costsByExecId.set(al.executionId, list)
      }
    }
  }

  const visibleBatchIds = [
    ...new Set(
      visibleBatchesRaw
        .map((o) => o.dispatchBatchId)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const visibleLineIds = [
    ...new Set(
      visibleBatchesRaw
        .map((o) => o.fulfillmentLineId)
        .filter((id): id is string => Boolean(id)),
    ),
  ]

  interface RawVehicleRow {
    id: string
    dispatchBatchId: string
    code: string | null
    vehicleNumber: string | null
    vehicleType: string | null
    driverName: string | null
    driverPhone: string | null
    externalSharedTonnage: number | null
  }
  const vehiclesByBatchId = new Map<string, RawVehicleRow[]>()
  if (visibleBatchIds.length > 0 && (await safeCoreTableExists(pool, 'pacta', 'vehicle_groups'))) {
    const vgCols = await safeCoreTableColumns(pool, 'pacta', 'vehicle_groups')
    const hasVgCode = vgCols.has('code')
    const hasVgNumber = vgCols.has('vehicle_number')
    const hasVgType = vgCols.has('vehicle_type')
    const hasVgDriverName = vgCols.has('driver_name')
    const hasVgDriverPhone = vgCols.has('driver_phone')
    const hasVgExtTon = vgCols.has('external_shared_tonnage')
    const hasVgCreatedAt = vgCols.has('created_at')
    // Security redline: NEVER query driver_id_card!
    const vgRes = await pool.query<QueryResultRow>(
      `SELECT id,
              dispatch_batch_id,
              ${hasVgCode ? 'code' : 'NULL::text AS code'},
              ${hasVgNumber ? 'vehicle_number' : 'NULL::text AS vehicle_number'},
              ${hasVgType ? 'vehicle_type' : 'NULL::text AS vehicle_type'},
              ${hasVgDriverName ? 'driver_name' : 'NULL::text AS driver_name'},
              ${hasVgDriverPhone ? 'driver_phone' : 'NULL::text AS driver_phone'},
              ${hasVgExtTon ? 'external_shared_tonnage' : 'NULL::numeric AS external_shared_tonnage'}
       FROM pacta.vehicle_groups
       WHERE dispatch_batch_id IN (${placeholders(visibleBatchIds.length)})
       ORDER BY ${hasVgCreatedAt ? 'created_at ASC, id ASC' : 'id ASC'}`,
      visibleBatchIds,
    )
    for (const r of vgRes.rows) {
      const bid = String(r.dispatch_batch_id)
      const list = vehiclesByBatchId.get(bid) ?? []
      list.push({
        id: String(r.id),
        dispatchBatchId: bid,
        code: toTrimmedOrNull(r.code),
        vehicleNumber: toTrimmedOrNull(r.vehicle_number),
        vehicleType: toTrimmedOrNull(r.vehicle_type),
        driverName: toTrimmedOrNull(r.driver_name),
        driverPhone: toTrimmedOrNull(r.driver_phone),
        externalSharedTonnage: toNumberOrNull(r.external_shared_tonnage),
      })
      vehiclesByBatchId.set(bid, list)
    }
  }

  interface LineDetailMeta {
    pickupStatus: string | null
    receiptStatus: string | null
    varianceBoxQty: number | null
    varianceReason: string | null
  }
  const lineDetailByLineId = new Map<string, LineDetailMeta>(sharedRequestCache.lineDetails)
  const missingLineIds = visibleLineIds.filter((id) => !lineDetailByLineId.has(id))
  if (missingLineIds.length > 0 && (await safeCoreTableExists(pool, 'pacta', 'fulfillment_lines'))) {
    const flCols = await safeCoreTableColumns(pool, 'pacta', 'fulfillment_lines')
    const hasPickupStatus = flCols.has('pickup_status')
    const hasReceiptStatus = flCols.has('receipt_status')
    const hasVarBox = flCols.has('variance_box_qty')
    const hasVarReason = flCols.has('variance_reason')
    if (hasPickupStatus || hasReceiptStatus || hasVarBox || hasVarReason) {
      const flRes = await pool.query<QueryResultRow>(
        `SELECT id,
                ${hasPickupStatus ? 'pickup_status' : 'NULL::text AS pickup_status'},
                ${hasReceiptStatus ? 'receipt_status' : 'NULL::text AS receipt_status'},
                ${hasVarBox ? 'variance_box_qty' : 'NULL::integer AS variance_box_qty'},
                ${hasVarReason ? 'variance_reason' : 'NULL::text AS variance_reason'}
         FROM pacta.fulfillment_lines
         WHERE id IN (${placeholders(missingLineIds.length)})`,
        missingLineIds,
      )
      for (const r of flRes.rows) {
        lineDetailByLineId.set(String(r.id), {
          pickupStatus: toTrimmedOrNull(r.pickup_status),
          receiptStatus: toTrimmedOrNull(r.receipt_status),
          varianceBoxQty: toNumberOrNull(r.variance_box_qty),
          varianceReason: toTrimmedOrNull(r.variance_reason),
        })
      }
    }
  }

  const batchHasHiddenSaleIds = new Set<string>()
  const batchHasAnyHiddenAllocIds = new Set<string>()
  const visibleLineVehicleGroupIdsByBatch = new Map<string, Set<string>>()
  const hiddenLineVehicleGroupIdsByBatch = new Map<string, Set<string>>()
  const taintedVehicleGroupIds = new Set<string>()

  if (
    scope.mode !== 'all' &&
    visibleBatchIds.length > 0 &&
    (await safeCoreTableExists(pool, 'pacta', 'fulfillment_lines')) &&
    (await safeCoreTableExists(pool, 'pacta', 'contract_allocations'))
  ) {
    const authGraph =
      typeof reusableAuthAllGraph === 'function' ? await reusableAuthAllGraph() : reusableAuthAllGraph
    const visibleContractFolioSet = new Set<string>([
      ...mergedContractsByFolioId.keys(),
      ...authGraph.contractsByFolioId.keys(),
    ])
    const flCols = await safeCoreTableColumns(pool, 'pacta', 'fulfillment_lines')
    const hasFlPickupStatus = flCols.has('pickup_status')
    const hasFlVehicleGroupId = flCols.has('vehicle_group_id')
    const scanRes = await pool.query<QueryResultRow>(
      `SELECT fl.id AS line_id,
              fl.dispatch_batch_id,
              ${hasFlVehicleGroupId ? 'fl.vehicle_group_id' : 'NULL::text AS vehicle_group_id'},
              ca.contract_direction,
              ca.folio_contract_id
       FROM pacta.fulfillment_lines fl
       LEFT JOIN pacta.contract_allocations ca
         ON ca.fulfillment_line_id = fl.id
        AND ca.allocation_status <> 'cancelled'
       WHERE fl.dispatch_batch_id IN (${placeholders(visibleBatchIds.length)})
         ${hasFlPickupStatus ? "AND COALESCE(fl.pickup_status, '') <> 'cancelled'" : ''}`,
      visibleBatchIds,
    )

    interface ScannedLineState {
      batchId: string
      vehicleGroupId: string | null
      hasVisibleAlloc: boolean
      hasHiddenAlloc: boolean
      hasHiddenSale: boolean
    }
    const lineStates = new Map<string, ScannedLineState>()
    for (const r of scanRes.rows) {
      const lineId = String(r.line_id)
      const bid = String(r.dispatch_batch_id)
      const vgId = r.vehicle_group_id ? String(r.vehicle_group_id) : null
      let st = lineStates.get(lineId)
      if (!st) {
        st = {
          batchId: bid,
          vehicleGroupId: vgId,
          hasVisibleAlloc: false,
          hasHiddenAlloc: false,
          hasHiddenSale: false,
        }
        lineStates.set(lineId, st)
      }
      if (r.folio_contract_id) {
        const fid = String(r.folio_contract_id)
        if (visibleContractFolioSet.has(fid)) {
          st.hasVisibleAlloc = true
        } else {
          st.hasHiddenAlloc = true
          if (r.contract_direction === 'sale') {
            st.hasHiddenSale = true
          }
        }
      }
    }

    for (const st of lineStates.values()) {
      if (st.hasHiddenSale) batchHasHiddenSaleIds.add(st.batchId)
      if (st.hasHiddenAlloc) batchHasAnyHiddenAllocIds.add(st.batchId)
      if (st.vehicleGroupId) {
        if (st.hasVisibleAlloc) {
          const visSet = visibleLineVehicleGroupIdsByBatch.get(st.batchId) ?? new Set<string>()
          visSet.add(st.vehicleGroupId)
          visibleLineVehicleGroupIdsByBatch.set(st.batchId, visSet)
        }
        if (st.hasHiddenAlloc || !st.hasVisibleAlloc) {
          const hidSet = hiddenLineVehicleGroupIdsByBatch.get(st.batchId) ?? new Set<string>()
          hidSet.add(st.vehicleGroupId)
          hiddenLineVehicleGroupIdsByBatch.set(st.batchId, hidSet)
          taintedVehicleGroupIds.add(st.vehicleGroupId)
        }
      }
    }

    // Shared/unassigned vehicles on a batch that contains hidden allocations are also tainted
    for (const bid of batchHasAnyHiddenAllocIds) {
      const visSet = visibleLineVehicleGroupIdsByBatch.get(bid)
      for (const v of vehiclesByBatchId.get(bid) ?? []) {
        if (!visSet?.has(v.id)) {
          taintedVehicleGroupIds.add(v.id)
        }
      }
    }
  }

  const resolveEntityGroupIds = (entityId: string): readonly string[] =>
    anchorGraph.catalog.entitiesById.get(entityId)?.groupIds ??
    customerGraph.catalog.entitiesById.get(entityId)?.groupIds ??
    []

  const batches: LineageFulfillmentBatchNode[] = visibleBatchesRaw.map((order) => {
    const matchedCosts = [
      ...(order.fulfillmentLineId ? (costsByLineId.get(order.fulfillmentLineId) ?? []) : []),
      ...(order.executionId ? (costsByExecId.get(order.executionId) ?? []) : []),
    ]
    const dedupedBatchCosts = new Map<string, PanoramaCostRow>()
    for (const c of matchedCosts) dedupedBatchCosts.set(c.id, c)

    const curFenMap = new Map<string, bigint>()
    for (const c of dedupedBatchCosts.values()) {
      for (const al of c.allocationLines) {
        const match =
          (order.fulfillmentLineId && al.fulfillmentLineId === order.fulfillmentLineId) ||
          (order.executionId && al.executionId === order.executionId)
        if (!match || !al.allocatedAmount) continue
        try {
          const fen = parseMoneyToFen(al.allocatedAmount)
          curFenMap.set(c.currency, (curFenMap.get(c.currency) ?? 0n) + fen)
        } catch {
          // ignore unparseable
        }
      }
    }
    const costsByCurrency: CurrencyAmountItem[] = [...curFenMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, fen]) => ({ currency, amount: formatFenToMoney(fen) }))

    const batchId = order.dispatchBatchId
    const wh = batchId ? batchWarehouseByBatchId.get(batchId) : undefined
    const meta = batchId ? batchMetaByBatchId.get(batchId) : undefined
    const lineMeta = order.fulfillmentLineId ? lineDetailByLineId.get(order.fulfillmentLineId) : undefined
    // Redline: For restricted scopes (customer_groups or owners), redact batch-header delivery warehouse,
    // receiver contact details, notes, variance, and driver PII whenever the batch header belongs out-of-scope
    // or ANY line of the batch contains a masked cross-scope allocation (single-line or cross-line carpool!).
    const hasOnlyMaskedSales =
      order.saleAllocations.length === 0 && order.maskedSaleAllocationCount > 0
    const hasAnyMaskedAllocation =
      order.maskedSaleAllocationCount > 0 || order.maskedPurchaseAllocationCount > 0
    const batchHasHiddenSale = Boolean(batchId && batchHasHiddenSaleIds.has(batchId))
    const batchHasAnyHiddenAlloc = Boolean(batchId && batchHasAnyHiddenAllocIds.has(batchId))
    const batchHeaderOutOfScope = isBatchHeaderOutOfScope({
      scope,
      customerGroupId: meta?.customerGroupId ?? null,
      customerEntityId: meta?.customerEntityId ?? null,
      createdByAuthUserId: meta?.createdByAuthUserId ?? null,
      resolveEntityGroupIds,
    })
    const shouldRedactBatchReceiverHeader =
      scope.mode !== 'all' &&
      (hasOnlyMaskedSales ||
        order.maskedSaleAllocationCount > 0 ||
        batchHasHiddenSale ||
        batchHeaderOutOfScope)

    const fallbackSaleTargetWh =
      order.saleAllocations.find((a) => a.targetWarehouseName)?.targetWarehouseName ?? null
    const shipToWarehouseName = shouldRedactBatchReceiverHeader
      ? (hasOnlyMaskedSales ? null : fallbackSaleTargetWh)
      : (meta?.shipToWarehouseName ?? wh?.shipToWarehouseName ?? fallbackSaleTargetWh)

    const rawBatchVehicles = batchId ? (vehiclesByBatchId.get(batchId) ?? []) : []
    const visVgSet = batchId ? visibleLineVehicleGroupIdsByBatch.get(batchId) : undefined
    const hidVgSet = batchId ? hiddenLineVehicleGroupIdsByBatch.get(batchId) : undefined
    const visibleBatchVehicles =
      scope.mode === 'all'
        ? rawBatchVehicles
        : rawBatchVehicles.filter((v) => {
            if (order.vehicleGroupId && v.id === order.vehicleGroupId) return true
            if (hidVgSet?.has(v.id) && !visVgSet?.has(v.id)) return false
            return true
          })
    const mappedVehicles: LineageBatchVehicleInfo[] = visibleBatchVehicles.map((v) => {
      const shouldRedactThisVehicleDriver =
        scope.mode !== 'all' &&
        (batchHasAnyHiddenAlloc ||
          hasAnyMaskedAllocation ||
          batchHeaderOutOfScope ||
          taintedVehicleGroupIds.has(v.id))
      return {
        id: v.id,
        code: v.code,
        vehicleNumber: v.vehicleNumber,
        vehicleType: v.vehicleType,
        driverName: shouldRedactThisVehicleDriver ? null : v.driverName,
        driverPhone: shouldRedactThisVehicleDriver ? null : v.driverPhone,
        externalSharedTonnage: v.externalSharedTonnage,
        isAssignedToLine: Boolean(order.vehicleGroupId && v.id === order.vehicleGroupId),
      }
    })
    if (order.vehicleGroupId && mappedVehicles.length > 1) {
      const assignedIdx = mappedVehicles.findIndex((v) => v.isAssignedToLine)
      if (assignedIdx > 0) {
        const [assigned] = mappedVehicles.splice(assignedIdx, 1)
        mappedVehicles.unshift(assigned!)
      }
    }

    const fulfillmentMode = deriveLineageOrderFulfillmentMode({
      businessType: meta?.businessType ?? null,
      shipFromWarehouseKind: meta?.shipFromWarehouseKind ?? null,
      purchaseAllocations: order.purchaseAllocations,
      maskedPurchaseAllocationCount: order.maskedPurchaseAllocationCount,
      saleAllocations: order.saleAllocations,
      maskedSaleAllocationCount: order.maskedSaleAllocationCount,
    })

    return {
      nodeId: order.fulfillmentLineId ? `batch:${order.fulfillmentLineId}` : `exec:${order.executionId ?? order.id}`,
      isAnchor: isBatchAnchor && order.dispatchBatchId === anchorId,
      sourceKind: order.sourceKind,
      dispatchBatchId: order.dispatchBatchId,
      fulfillmentLineId: order.fulfillmentLineId,
      executionId: order.executionId,
      batchCode: order.batchCode,
      fulfillmentMode,
      businessType: meta?.businessType ?? null,
      shipFromWarehouseKind: meta?.shipFromWarehouseKind ?? null,
      vehicleGroupCode: order.vehicleGroupCode,
      vehicleNumber: order.vehicleNumber,
      dispatchDate: order.dispatchDate,
      pickupDate: meta?.pickupDate ?? null,
      shippingDate: meta?.shippingDate ?? null,
      arrivalDate: meta?.arrivalDate ?? null,
      actualReceivedDate: order.actualReceivedDate,
      productName: order.productName,
      packageUnit: order.packageUnit,
      orderedBoxQty: order.orderedBoxQty,
      pickupBoxQty: order.pickupBoxQty,
      receivedBoxQty: order.receivedBoxQty,
      orderedQtyTon: order.orderedQtyTon,
      pickupQtyTon: order.pickupQtyTon,
      receivedQtyTon: order.receivedQtyTon,
      pickupStatus: lineMeta?.pickupStatus ?? null,
      receiptStatus: order.receiptStatus || lineMeta?.receiptStatus || null,
      varianceBoxQty: shouldRedactBatchReceiverHeader ? null : (lineMeta?.varianceBoxQty ?? null),
      varianceReason: shouldRedactBatchReceiverHeader ? null : (lineMeta?.varianceReason ?? null),
      fulfillmentStatus: order.fulfillmentStatus,
      shipFromWarehouseName: meta?.warehouseName ?? wh?.warehouseName ?? null,
      shipToWarehouseName,
      receivingCompanyName: shouldRedactBatchReceiverHeader ? null : (meta?.receivingCompanyName ?? null),
      receiverName: shouldRedactBatchReceiverHeader ? null : (meta?.receiverName ?? null),
      receiverPhone: shouldRedactBatchReceiverHeader ? null : (meta?.receiverPhone ?? null),
      receiverAddress: shouldRedactBatchReceiverHeader ? null : (meta?.receiverAddress ?? null),
      notes: shouldRedactBatchReceiverHeader ? null : (meta?.notes ?? null),
      vehicles: mappedVehicles,
      purchaseAllocations: order.purchaseAllocations,
      maskedPurchaseAllocationCount: order.maskedPurchaseAllocationCount,
      saleAllocations: order.saleAllocations,
      maskedSaleAllocationCount: order.maskedSaleAllocationCount,
      costCount: dedupedBatchCosts.size,
      costsByCurrency,
      costItems: [...dedupedBatchCosts.values()].map(toCostBrief),
    }
  })

  // Step 7: Build Ring 1 upstream purchase & warehouse pool nodes
  const purchaseIds = [...purchaseEvidence.keys()]
  const visibleFolioSet = new Set(mergedContractsByFolioId.keys())
  const outOfScopeDestCounts = await countOutOfScopePurchaseDestinations(
    pool,
    purchaseIds,
    visibleFolioSet,
    scope,
  )

  const linkedFulfilledTonByPurchase = new Map<string, number>()
  for (const order of allOrders) {
    for (const pa of order.purchaseAllocations) {
      if (!pa.folioContractId) continue
      const ton = pa.receivedQtyTon ?? pa.pickupQtyTon ?? pa.orderedQtyTon
      if (ton !== null && Number.isFinite(ton)) {
        linkedFulfilledTonByPurchase.set(
          pa.folioContractId,
          round3((linkedFulfilledTonByPurchase.get(pa.folioContractId) ?? 0) + ton),
        )
      }
    }
  }

  const upstreamPurchases: LineageUpstreamPurchaseNode[] = []

  for (const [pFid, evidenceKind] of purchaseEvidence.entries()) {
    const c = mergedContractsByFolioId.get(pFid)
    if (!c) continue
    const parentContract = c.parentContractId ? mergedContractsByFolioId.get(c.parentContractId) : undefined

    // Summarize planned supply link quantity touching this lineage
    const relatedPlans = supplyPlans.filter((sp) => sp.purchaseContractId === pFid)
    let linkedPlannedQty: number | null = null
    let linkedPlannedUnit: string | null = null
    if (relatedPlans.length > 0) {
      const units = new Set(relatedPlans.map((p) => p.plannedUnit).filter((u): u is string => Boolean(u)))
      if (units.size <= 1) {
        let sum = 0
        let hasQty = false
        for (const p of relatedPlans) {
          if (p.plannedQuantity !== null) {
            sum += p.plannedQuantity
            hasQty = true
          }
        }
        linkedPlannedQty = hasQty ? round3(sum) : null
        linkedPlannedUnit = units.size === 1 ? [...units][0]! : null
      }
    }

    // Build authorized other destinations for this purchase contract
    const otherDestinations: LineagePurchaseDestinationRef[] = []
    const destSaleIds = new Set<string>([
      ...c.linkedSaleFolioIds,
      ...(anchorGraph.fulfilledPairsByPurchase.get(pFid)?.keys() ?? []),
      ...(customerGraph.fulfilledPairsByPurchase.get(pFid)?.keys() ?? []),
      ...(anchorGraph.contractLinkPairs.get(pFid) ?? []),
      ...(customerGraph.contractLinkPairs.get(pFid) ?? []),
    ])
    for (const sl of allSupplyLinkDetails) {
      if (sl.purchaseContractId === pFid) destSaleIds.add(sl.salesContractId)
    }

    for (const sFid of destSaleIds) {
      const sc = mergedContractsByFolioId.get(sFid)
      if (!sc) continue
      const fStats =
        anchorGraph.fulfilledPairsByPurchase.get(pFid)?.get(sFid) ??
        customerGraph.fulfilledPairsByPurchase.get(pFid)?.get(sFid) ??
        null
      const slMatch = allSupplyLinkDetails.find((sl) => sl.purchaseContractId === pFid && sl.salesContractId === sFid)
      const hasCl =
        anchorGraph.contractLinkPairs.get(pFid)?.has(sFid) ||
        customerGraph.contractLinkPairs.get(pFid)?.has(sFid)
      const destEvidence: SupplyEvidenceKind = fStats ? 'fulfilled' : slMatch ? 'supply_link' : hasCl ? 'contract_link' : 'contract_link'
      const custInfo = getCustomerDisplayInfo(sc.resolvedCustomerKey, customerGraph)
      otherDestinations.push({
        folioContractId: sc.folioContractId,
        code: sc.code,
        title: sc.title,
        customerName: custInfo.name,
        evidenceKind: destEvidence,
        fulfilledTon: fStats?.ton ?? null,
        plannedQuantity: slMatch?.plannedQuantity ?? null,
        plannedUnit: slMatch?.plannedUnit ?? null,
        inCurrentCustomer: !isConcreteCustomer || sc.resolvedCustomerKey === effectiveCustomerKey,
      })
    }

    const purchaseFulfillment =
      anchorGraph.fulfillmentByFolioContractId.get(c.folioContractId) ??
      customerGraph.fulfillmentByFolioContractId.get(c.folioContractId)

    upstreamPurchases.push({
      nodeId: `purchase:${c.folioContractId}`,
      kind: 'purchase_contract',
      isAnchor: anchorContract?.folioContractId === c.folioContractId,
      folioContractId: c.folioContractId,
      legalContractId: c.legalContractId,
      code: c.code,
      title: c.title,
      documentNature: c.documentNature,
      addendumMode: c.addendumMode,
      parentContractId: c.parentContractId,
      parentContractCode: parentContract?.code ?? null,
      supplierNames: c.counterpartyEntityNames,
      ownEntityNames: c.ownEntityNames,
      productNames: c.productNames,
      agreedTon: c.agreedTon,
      agreedQuantity: c.agreedQuantity,
      agreedUnit: c.agreedUnit,
      isFrameworkUnlimited: c.isFrameworkUnlimited,
      pendingPickupTon: purchaseFulfillment?.pendingPickupTon ?? 0,
      inTransitTon: purchaseFulfillment?.inTransitTon ?? 0,
      receivedTon: purchaseFulfillment?.receivedTon ?? 0,
      currency: c.currency,
      totalTaxInclusiveAmount: c.totalTaxInclusiveAmount,
      amountMissingReason: c.amountMissingReason,
      evidenceKind,
      linkedFulfilledTon:
        anchorContract?.contractKind === 'sale'
          ? (anchorGraph.fulfilledPairsByPurchase.get(c.folioContractId)?.get(anchorContract.folioContractId)?.ton ??
            customerGraph.fulfilledPairsByPurchase.get(c.folioContractId)?.get(anchorContract.folioContractId)?.ton ??
            null)
          : (linkedFulfilledTonByPurchase.get(c.folioContractId) ?? null),
      linkedPlannedQty,
      linkedPlannedUnit,
      relatedAddendums: buildRelatedAddendums(c, mergedContractsByFolioId.values(), eligibility),
      otherDestinations,
      outOfScopeDestinationCount: outOfScopeDestCounts.get(c.folioContractId) ?? 0,
    })
  }

  // Append warehouse stockpile pool nodes if present
  for (const poolNode of warehousePools.values()) {
    upstreamPurchases.push({
      nodeId: poolNode.id,
      kind: 'warehouse_pool',
      isAnchor: false,
      folioContractId: null,
      legalContractId: null,
      code: '仓库备货池',
      title: poolNode.name,
      documentNature: null,
      addendumMode: null,
      parentContractId: null,
      parentContractCode: null,
      supplierNames: [],
      ownEntityNames: [],
      productNames: [],
      agreedTon: null,
      agreedQuantity: null,
      agreedUnit: null,
      isFrameworkUnlimited: false,
      pendingPickupTon: 0,
      inTransitTon: 0,
      receivedTon: 0,
      currency: null,
      totalTaxInclusiveAmount: null,
      amountMissingReason: null,
      evidenceKind: poolNode.evidenceKind,
      linkedFulfilledTon: null,
      linkedPlannedQty: null,
      linkedPlannedUnit: null,
      relatedAddendums: [],
      otherDestinations: [],
      outOfScopeDestinationCount: 0,
    })
  }

  upstreamPurchases.sort((a, b) => {
    if (a.isAnchor !== b.isAnchor) return a.isAnchor ? -1 : 1
    const evDiff = EVIDENCE_PRIORITY[b.evidenceKind] - EVIDENCE_PRIORITY[a.evidenceKind]
    if (evDiff !== 0) return evDiff
    return a.code.localeCompare(b.code)
  })

  // Step 8: Build Ring 3 downstream sales contract nodes
  const downstreamSales: LineageDownstreamSaleNode[] = []
  for (const [sFid, evidenceKind] of saleEvidence.entries()) {
    const c = mergedContractsByFolioId.get(sFid)
    if (!c) continue
    const f =
      anchorGraph.fulfillmentByFolioContractId.get(sFid) ??
      customerGraph.fulfillmentByFolioContractId.get(sFid)
    const deal = c.dealId ? mergedDealsById.get(c.dealId) ?? null : null
    const subBusinessId = c.dealId && mergedDealsById.has(c.dealId) ? c.dealId : UNGROUPED_SUB_BUSINESS_ID
    const parentContract = c.parentContractId ? mergedContractsByFolioId.get(c.parentContractId) : undefined
    const elig = eligibility.get(c.folioContractId)
    const saleCustomerInfo = getCustomerDisplayInfo(c.resolvedCustomerKey, customerGraph)

    downstreamSales.push({
      nodeId: `sale:${c.folioContractId}`,
      isAnchor: anchorContract?.folioContractId === c.folioContractId,
      folioContractId: c.folioContractId,
      legalContractId: c.legalContractId,
      code: c.code,
      title: c.title,
      documentNature: c.documentNature,
      addendumMode: c.addendumMode,
      parentContractId: c.parentContractId,
      parentContractCode: parentContract?.code ?? null,
      customerKey: c.resolvedCustomerKey,
      customerDisplayName: saleCustomerInfo.name,
      customerEntityNames: c.counterpartyEntityNames,
      ownEntityNames: c.ownEntityNames,
      productNames: c.productNames,
      dealId: deal?.id ?? null,
      dealName: deal?.name ?? null,
      subBusinessId,
      agreedTon: c.agreedTon,
      agreedQuantity: c.agreedQuantity,
      agreedUnit: c.agreedUnit,
      isFrameworkUnlimited: c.isFrameworkUnlimited,
      currency: c.currency,
      totalTaxInclusiveAmount: c.totalTaxInclusiveAmount,
      amountMissingReason: c.amountMissingReason,
      isExcludedFromDenominator: !(elig?.included ?? true),
      denominatorExclusionReason: elig?.reason ?? null,
      pendingPickupTon: f?.pendingPickupTon ?? 0,
      inTransitTon: f?.inTransitTon ?? 0,
      receivedTon: f?.receivedTon ?? 0,
      orderCount: f?.orderIds.size ?? 0,
      relatedAddendums: buildRelatedAddendums(c, mergedContractsByFolioId.values(), eligibility),
      evidenceKind,
    })
  }

  downstreamSales.sort((a, b) => {
    if (a.isAnchor !== b.isAnchor) return a.isAnchor ? -1 : 1
    const evDiff = EVIDENCE_PRIORITY[b.evidenceKind] - EVIDENCE_PRIORITY[a.evidenceKind]
    if (evDiff !== 0) return evDiff
    return a.code.localeCompare(b.code)
  })

  // Step 9: Build complete visible sub-business list for the current customer (so top attribution switcher always offers every visible sub-business!)
  const touchedSubIds = new Set<string>()
  for (const sm of subMetaList) touchedSubIds.add(sm.id)
  for (const s of downstreamSales) touchedSubIds.add(s.subBusinessId)
  if (anchorDeal) touchedSubIds.add(anchorDeal.id)
  if (options.anchorKind === 'deal' && anchorId === UNGROUPED_SUB_BUSINESS_ID) {
    touchedSubIds.add(UNGROUPED_SUB_BUSINESS_ID)
  }

  const EXTERNAL_SUB_SENTINEL = '__EXTERNAL__'
  interface SubBusinessPrecomputed {
    subId: string
    isVirtual: boolean
    deal: LoadedCoreGraph['dealsById'] extends Map<string, infer D> ? D | null : never
    bucket: ReturnType<typeof computeCustomerShareSummary>['bySubBusiness'] extends Map<string, infer B> ? B | undefined : never
    saleNodesInSub: LineageDownstreamSaleNode[]
    allSalesInSub: EnrichedContract[]
    subSaleFolioIdSet: Set<string>
    hasOtherCustSaleInDeal: boolean
    allPurchasesInSub: EnrichedContract[]
    subPurchaseFolioIdSet: Set<string>
    subFolioIds: Set<string>
    subLegalIds: Set<string>
  }

  const subPrecomputedById = new Map<string, SubBusinessPrecomputed>()
  for (const subId of touchedSubIds) {
    const isVirtual = subId === UNGROUPED_SUB_BUSINESS_ID
    const deal = isVirtual ? null : mergedDealsById.get(subId) ?? null
    const bucket = bySubBusiness.get(subId)
    const saleNodesInSub = downstreamSales.filter((s) => s.subBusinessId === subId)
    const allSalesInSub = customerSalesForDenom.filter(
      (s) => (s.dealId && customerScopedDealIds.has(s.dealId) ? s.dealId : UNGROUPED_SUB_BUSINESS_ID) === subId,
    )
    const subSaleFolioIdSet = new Set<string>([
      ...allSalesInSub.map((s) => s.folioContractId),
      ...saleNodesInSub.map((s) => s.folioContractId),
    ])
    const dealContractsAll = isVirtual
      ? []
      : [...mergedContractsByFolioId.values()].filter((c) => c.dealId === subId)
    const hasOtherCustSaleInDeal =
      !isVirtual &&
      isConcreteCustomer &&
      dealContractsAll.some((c) => c.contractKind === 'sale' && c.resolvedCustomerKey !== effectiveCustomerKey)
    const allPurchasesInSub = isVirtual
      ? [...mergedContractsByFolioId.values()].filter(
          (c) =>
            c.contractKind === 'purchase' &&
            !c.dealId &&
            (!isConcreteCustomer || c.resolvedCustomerKey === effectiveCustomerKey),
        )
      : dealContractsAll.filter(
          (c) =>
            c.contractKind === 'purchase' &&
            (!hasOtherCustSaleInDeal ||
              c.resolvedCustomerKey === effectiveCustomerKey ||
              [...c.linkedSaleFolioIds].some((sid) => subSaleFolioIdSet.has(sid))),
        )
    const subPurchaseFolioIdSet = new Set<string>(allPurchasesInSub.map((p) => p.folioContractId))

    const subFolioIds = new Set<string>(subSaleFolioIdSet)
    const subLegalIds = new Set<string>()
    for (const s of allSalesInSub) {
      if (s.legalContractId) subLegalIds.add(s.legalContractId)
    }
    for (const sn of saleNodesInSub) {
      if (sn.legalContractId) subLegalIds.add(sn.legalContractId)
    }
    for (const p of allPurchasesInSub) {
      subFolioIds.add(p.folioContractId)
      if (p.legalContractId) subLegalIds.add(p.legalContractId)
    }

    subPrecomputedById.set(subId, {
      subId,
      isVirtual,
      deal,
      bucket,
      saleNodesInSub,
      allSalesInSub,
      subSaleFolioIdSet,
      hasOtherCustSaleInDeal,
      allPurchasesInSub,
      subPurchaseFolioIdSet,
      subFolioIds,
      subLegalIds,
    })
  }

  // Compute exclusive sub-business owner for every fulfillmentLineId and executionId so each order-allocated cost line
  // can hit AT MOST ONE sub-business (preventing cross-sub-business carpool double-counting and shared-purchase cross-bleed).
  interface LineOwnershipSignals {
    saleSubIds: Set<string>
    purchaseSubIds: Set<string>
    dealSubIds: Set<string>
    hasMaskedSale: boolean
    hasMaskedPurchase: boolean
  }
  const lineSignals = new Map<string, LineOwnershipSignals>()
  const execSignals = new Map<string, LineOwnershipSignals>()
  const ensureSignals = (map: Map<string, LineOwnershipSignals>, id: string): LineOwnershipSignals => {
    let entry = map.get(id)
    if (!entry) {
      entry = {
        saleSubIds: new Set<string>(),
        purchaseSubIds: new Set<string>(),
        dealSubIds: new Set<string>(),
        hasMaskedSale: false,
        hasMaskedPurchase: false,
      }
      map.set(id, entry)
    }
    return entry
  }

  const resolveSaleSubId = (c: EnrichedContract): string => {
    if (!isConcreteCustomer || c.resolvedCustomerKey === effectiveCustomerKey) {
      const subId = c.dealId && customerScopedDealIds.has(c.dealId) ? c.dealId : UNGROUPED_SUB_BUSINESS_ID
      return touchedSubIds.has(subId) ? subId : EXTERNAL_SUB_SENTINEL
    }
    return EXTERNAL_SUB_SENTINEL
  }

  const recordPurchaseOwner = (sig: LineOwnershipSignals, fid: string) => {
    let matchedAny = false
    for (const pre of subPrecomputedById.values()) {
      if (pre.subPurchaseFolioIdSet.has(fid)) {
        sig.purchaseSubIds.add(pre.subId)
        matchedAny = true
      }
    }
    if (!matchedAny) {
      sig.purchaseSubIds.add(EXTERNAL_SUB_SENTINEL)
    }
  }

  for (const fulfillmentMap of [anchorGraph.fulfillmentByFolioContractId, customerGraph.fulfillmentByFolioContractId]) {
    for (const [fid, f] of fulfillmentMap.entries()) {
      const c = mergedContractsByFolioId.get(fid)
      if (!c) continue
      if (c.contractKind === 'sale') {
        const saleSub = resolveSaleSubId(c)
        for (const lid of f.lineIds) ensureSignals(lineSignals, lid).saleSubIds.add(saleSub)
        for (const eid of f.execIds) ensureSignals(execSignals, eid).saleSubIds.add(saleSub)
      } else if (c.contractKind === 'purchase') {
        for (const lid of f.lineIds) recordPurchaseOwner(ensureSignals(lineSignals, lid), fid)
        for (const eid of f.execIds) recordPurchaseOwner(ensureSignals(execSignals, eid), fid)
      }
    }
  }

  for (const order of allOrders) {
    const targets: LineOwnershipSignals[] = []
    if (order.fulfillmentLineId) targets.push(ensureSignals(lineSignals, order.fulfillmentLineId))
    if (order.executionId) targets.push(ensureSignals(execSignals, order.executionId))
    if (targets.length === 0) continue

    for (const sig of targets) {
      if (order.maskedSaleAllocationCount > 0) sig.hasMaskedSale = true
      if (order.maskedPurchaseAllocationCount > 0) sig.hasMaskedPurchase = true

      for (const sa of order.saleAllocations) {
        if (!sa.folioContractId) {
          sig.saleSubIds.add(EXTERNAL_SUB_SENTINEL)
          continue
        }
        const sc = mergedContractsByFolioId.get(sa.folioContractId)
        sig.saleSubIds.add(sc ? resolveSaleSubId(sc) : EXTERNAL_SUB_SENTINEL)
      }
      for (const pa of order.purchaseAllocations) {
        if (pa.folioContractId) {
          recordPurchaseOwner(sig, pa.folioContractId)
        }
      }
      if (order.dealId) {
        const pre = subPrecomputedById.get(order.dealId)
        if (pre && !pre.hasOtherCustSaleInDeal) {
          sig.dealSubIds.add(order.dealId)
        } else {
          sig.dealSubIds.add(EXTERNAL_SUB_SENTINEL)
        }
      }
    }
  }

  const resolveExclusiveOwner = (sig: LineOwnershipSignals): string | null => {
    if (sig.saleSubIds.size > 0 || sig.hasMaskedSale) {
      if (!sig.hasMaskedSale && sig.saleSubIds.size === 1) {
        const [only] = sig.saleSubIds
        return only && only !== EXTERNAL_SUB_SENTINEL ? only : null
      }
      return null
    }
    if (sig.purchaseSubIds.size > 0 || sig.hasMaskedPurchase) {
      if (!sig.hasMaskedPurchase && sig.purchaseSubIds.size === 1) {
        const [only] = sig.purchaseSubIds
        return only && only !== EXTERNAL_SUB_SENTINEL ? only : null
      }
      return null
    }
    if (sig.dealSubIds.size === 1) {
      const [only] = sig.dealSubIds
      return only && only !== EXTERNAL_SUB_SENTINEL ? only : null
    }
    return null
  }

  const exclusiveOwnerByLineId = new Map<string, string | null>()
  for (const [lid, sig] of lineSignals.entries()) {
    exclusiveOwnerByLineId.set(lid, resolveExclusiveOwner(sig))
  }
  const exclusiveOwnerByExecId = new Map<string, string | null>()
  for (const [eid, sig] of execSignals.entries()) {
    exclusiveOwnerByExecId.set(eid, resolveExclusiveOwner(sig))
  }

  const attributionSubBusinesses: LineageSubBusinessNode[] = []
  for (const pre of subPrecomputedById.values()) {
    const {
      subId,
      isVirtual,
      deal,
      bucket,
      saleNodesInSub,
      allSalesInSub,
      allPurchasesInSub,
      subFolioIds,
      subLegalIds,
    } = pre

    // Strictly evaluate each cost against THIS single sub-business boundary:
    // - order_allocated: sum ONLY allocationLines whose fulfillmentLineId/executionId is exclusively owned by this sub-business
    // - non-order-allocated: NEVER double-count unsplit costs spanning multiple sub-businesses or external contracts
    const subCostRows: Array<Pick<PanoramaCostRow, 'borneBy' | 'currency' | 'scopedAmount'>> = []
    for (const cost of allCosts) {
      const hasOrderAllocations =
        cost.allocationScope === 'order_allocated' ||
        cost.allocationLines.length > 0 ||
        cost.maskedAllocationCount > 0

      if (hasOrderAllocations) {
        const matchedLines = cost.allocationLines.filter((al) => {
          if (al.fulfillmentLineId !== null) {
            return exclusiveOwnerByLineId.get(al.fulfillmentLineId) === subId
          }
          if (al.executionId !== null) {
            return exclusiveOwnerByExecId.get(al.executionId) === subId
          }
          return false
        })
        if (matchedLines.length === 0) continue
        let sumFen = 0n
        let allValid = true
        for (const al of matchedLines) {
          if (al.allocatedAmount === null || al.allocatedAmount === '') {
            allValid = false
            break
          }
          try {
            sumFen += parseMoneyToFen(al.allocatedAmount)
          } catch {
            allValid = false
            break
          }
        }
        if (!allValid) continue
        subCostRows.push({
          borneBy: cost.borneBy,
          currency: cost.currency,
          scopedAmount: formatFenToMoney(sumFen),
        })
        continue
      }

      if (cost.isScopeTruncated || cost.scopedAmount === null || cost.scopedAmount === '') continue

      if (cost.contractRefs.length > 0) {
        let hasAnyInSub = false
        let hasExternalRef = false
        for (const ref of cost.contractRefs) {
          const lid = ref.legalContractId
          const resolvedFid =
            ref.folioContractId ?? (lid ? (mergedContractsByLegalId.get(lid)?.folioContractId ?? null) : null)
          const inSub = Boolean(
            (resolvedFid && subFolioIds.has(resolvedFid)) || (lid && subLegalIds.has(lid)),
          )
          if (inSub) hasAnyInSub = true
          else hasExternalRef = true
        }
        if (!hasAnyInSub || hasExternalRef) continue
        subCostRows.push({
          borneBy: cost.borneBy,
          currency: cost.currency,
          scopedAmount: cost.scopedAmount,
        })
        continue
      }

      if (!isVirtual && cost.dealId === subId) {
        subCostRows.push({
          borneBy: cost.borneBy,
          currency: cost.currency,
          scopedAmount: cost.scopedAmount,
        })
      }
    }

    const saleAmountsByCurrency = bucket
      ? [...bucket.saleAmountsByCurrency.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([currency, v]) => ({
            currency,
            amount: formatFenToMoney(v.fen),
            sharePercent: v.sharePercent,
          }))
      : []

    attributionSubBusinesses.push({
      nodeId: `sub:${subId}`,
      subBusinessId: subId,
      isVirtual,
      isAnchor: options.anchorKind === 'deal' && anchorId === subId,
      code: deal?.code ?? null,
      name: isVirtual ? '未归组合同' : (deal?.name ?? subId),
      tradeType: deal?.tradeType ?? null,
      status: deal?.status ?? 'active',
      ownerDisplayName: deal?.ownerDisplayName ?? null,
      saleContractCount: Math.max(allSalesInSub.length, saleNodesInSub.length),
      purchaseContractCount: allPurchasesInSub.length,
      saleTon: bucket?.saleTon ?? null,
      saleTonSharePercent: bucket?.saleTonSharePercent ?? null,
      saleAmountsByCurrency,
      costSummaryByBorneAndCurrency: summarizePanoramaCosts(subCostRows),
      saleNodeIds: saleNodesInSub.map((s) => s.nodeId),
    })
  }

  attributionSubBusinesses.sort((a, b) => {
    if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1
    const tonDiff = (b.saleTon ?? -1) - (a.saleTon ?? -1)
    if (tonDiff !== 0) return tonDiff
    const amtA = a.saleAmountsByCurrency[0]?.amount ? parseMoneyToFen(a.saleAmountsByCurrency[0].amount) : -1n
    const amtB = b.saleAmountsByCurrency[0]?.amount ? parseMoneyToFen(b.saleAmountsByCurrency[0].amount) : -1n
    if (amtA !== amtB) return amtB > amtA ? 1 : -1
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  // Step 10: Build contract-link bridge nodes ONLY for explicit contract_links pairs that have neither batch nor supplyPlan
  const pairsCoveredByBatchOrPlan = new Set<string>()
  for (const b of batches) {
    for (const pa of b.purchaseAllocations) {
      for (const sa of b.saleAllocations) {
        if (pa.folioContractId && sa.folioContractId) {
          pairsCoveredByBatchOrPlan.add(`${pa.folioContractId}::${sa.folioContractId}`)
        }
      }
    }
  }
  for (const sp of supplyPlans) {
    if (sp.purchaseContractId) {
      pairsCoveredByBatchOrPlan.add(`${sp.purchaseContractId}::${sp.salesContractId}`)
    }
  }

  const contractLinkBridges: LineageContractLinkBridgeNode[] = []
  for (const pair of explicitContractLinkPairs) {
    const key = `${pair.purchaseFolioId}::${pair.saleFolioId}`
    if (pairsCoveredByBatchOrPlan.has(key)) continue
    const pc = mergedContractsByFolioId.get(pair.purchaseFolioId)
    const sc = mergedContractsByFolioId.get(pair.saleFolioId)
    if (!pc || !sc) continue
    contractLinkBridges.push({
      nodeId: `clink:${pc.folioContractId}:${sc.folioContractId}`,
      purchaseNodeId: `purchase:${pc.folioContractId}`,
      purchaseContractCode: pc.code,
      salesContractId: sc.folioContractId,
      salesContractCode: sc.code,
    })
  }

  // Step 11: Build strictly adjacent-column edges (Ring 1 -> Ring 2 -> Ring 3 -> Ring 4)
  // Zero cross-column edges ensures SVG bezier paths NEVER cross over intermediate cards!
  const edges: LineageEdge[] = []
  const seenEdgeIds = new Set<string>()
  const pushEdge = (edge: LineageEdge) => {
    if (seenEdgeIds.has(edge.id)) return
    seenEdgeIds.add(edge.id)
    edges.push(edge)
  }

  const upstreamNodeIdSet = new Set(upstreamPurchases.map((u) => u.nodeId))
  const saleNodeIdSet = new Set(downstreamSales.map((s) => s.nodeId))

  // Edges for fulfillment batches
  for (const b of batches) {
    for (const pa of b.purchaseAllocations) {
      if (!pa.folioContractId) continue
      const fromId = `purchase:${pa.folioContractId}`
      if (!upstreamNodeIdSet.has(fromId)) continue
      const ton = pa.receivedQtyTon ?? pa.pickupQtyTon ?? pa.orderedQtyTon
      const box = pa.receivedBoxQty ?? pa.pickupBoxQty ?? pa.orderedBoxQty
      pushEdge({
        id: `e:${fromId}->${b.nodeId}`,
        fromNodeId: fromId,
        toNodeId: b.nodeId,
        kind: 'fulfilled',
        label: formatTonEdgeLabel(ton, box, b.packageUnit),
      })
    }
    // Direct dispatch from warehouse pool (when no purchase allocation)
    if (b.purchaseAllocations.length === 0 && b.maskedPurchaseAllocationCount === 0 && b.dispatchBatchId) {
      const wh = batchWarehouseByBatchId.get(b.dispatchBatchId)
      if (wh && (wh.warehouseId || wh.warehouseName)) {
        const whNodeId = wh.warehouseId ? `warehouse:${wh.warehouseId}` : `warehouse:raw:${wh.warehouseName || 'unknown'}`
        if (upstreamNodeIdSet.has(whNodeId)) {
          pushEdge({
            id: `e:${whNodeId}->${b.nodeId}`,
            fromNodeId: whNodeId,
            toNodeId: b.nodeId,
            kind: 'fulfilled',
            label: formatTonEdgeLabel(b.receivedQtyTon ?? b.pickupQtyTon ?? b.orderedQtyTon, b.orderedBoxQty, b.packageUnit),
          })
        }
      }
    }
    for (const sa of b.saleAllocations) {
      if (!sa.folioContractId) continue
      const toId = `sale:${sa.folioContractId}`
      if (!saleNodeIdSet.has(toId)) continue
      const ton = sa.receivedQtyTon ?? sa.pickupQtyTon ?? sa.orderedQtyTon
      const box = sa.receivedBoxQty ?? sa.pickupBoxQty ?? sa.orderedBoxQty
      pushEdge({
        id: `e:${b.nodeId}->${toId}`,
        fromNodeId: b.nodeId,
        toNodeId: toId,
        kind: 'fulfilled',
        label: formatTonEdgeLabel(ton, box, b.packageUnit),
      })
    }
  }

  // Edges for active supply plan nodes
  for (const sp of supplyPlans) {
    const planLabel = formatPlanEdgeLabel(sp.plannedQuantity, sp.plannedUnit)
    if (sp.purchaseNodeId && upstreamNodeIdSet.has(sp.purchaseNodeId)) {
      pushEdge({
        id: `e:${sp.purchaseNodeId}->${sp.nodeId}`,
        fromNodeId: sp.purchaseNodeId,
        toNodeId: sp.nodeId,
        kind: 'supply_plan',
        label: planLabel,
      })
    }
    const saleId = `sale:${sp.salesContractId}`
    if (saleNodeIdSet.has(saleId)) {
      pushEdge({
        id: `e:${sp.nodeId}->${saleId}`,
        fromNodeId: sp.nodeId,
        toNodeId: saleId,
        kind: 'supply_plan',
        label: planLabel,
      })
    }
  }

  // Edges for contract_link bridge nodes
  for (const clb of contractLinkBridges) {
    if (upstreamNodeIdSet.has(clb.purchaseNodeId)) {
      pushEdge({
        id: `e:${clb.purchaseNodeId}->${clb.nodeId}`,
        fromNodeId: clb.purchaseNodeId,
        toNodeId: clb.nodeId,
        kind: 'contract_link',
        label: '合同关联',
      })
    }
    const saleId = `sale:${clb.salesContractId}`
    if (saleNodeIdSet.has(saleId)) {
      pushEdge({
        id: `e:${clb.nodeId}->${saleId}`,
        fromNodeId: clb.nodeId,
        toNodeId: saleId,
        kind: 'contract_link',
        label: '合同关联',
      })
    }
  }

  // Edges for Ring 3 -> Ring 4 attribution
  for (const sub of attributionSubBusinesses) {
    for (const saleNodeId of sub.saleNodeIds) {
      const sn = downstreamSales.find((s) => s.nodeId === saleNodeId)
      const label = sn
        ? sn.addendumMode === 'override'
          ? '覆盖不累加'
          : sn.agreedTon !== null
            ? `${round3(sn.agreedTon)}吨`
            : '归属'
        : '归属'
      pushEdge({
        id: `e:${saleNodeId}->${sub.nodeId}`,
        fromNodeId: saleNodeId,
        toNodeId: sub.nodeId,
        kind: 'attribution',
        label,
      })
    }
  }

  const involvedCustomerKeySet = new Set<string>()
  for (const s of downstreamSales) {
    if (isConcreteKey(s.customerKey)) {
      involvedCustomerKeySet.add(s.customerKey)
    }
  }
  if (anchorContract && isConcreteKey(anchorContract.resolvedCustomerKey)) {
    involvedCustomerKeySet.add(anchorContract.resolvedCustomerKey)
  }
  if (isCustomerAnchor && isConcreteCustomer) {
    involvedCustomerKeySet.add(effectiveCustomerKey)
  }
  const involvedCustomers: LineageInvolvedCustomer[] = [...involvedCustomerKeySet]
    .map((key) => {
      const info = getCustomerDisplayInfo(key, customerGraph)
      return {
        customerKey: info.key,
        name: info.name,
        code: info.code,
      }
    })
    .sort((a, b) => {
      if (a.customerKey === effectiveCustomerKey) return -1
      if (b.customerKey === effectiveCustomerKey) return 1
      return a.name.localeCompare(b.name, 'zh-CN')
    })

  const customerInfo = getCustomerDisplayInfo(effectiveCustomerKey, customerGraph)
  const batchProducts = isBatchAnchor
    ? [...new Set(batches.map((b) => b.productName).filter((name) => Boolean(name && name !== '未指定产品')))]
    : []
  const batchAnchorTitle = isBatchAnchor
    ? (batchProducts.length > 0 ? `${anchorResolved.scopeLabel} · ${batchProducts.join('、')}` : anchorResolved.scopeLabel)
    : null

  return {
    anchor: {
      anchorKind: options.anchorKind,
      anchorId: isCustomerAnchor ? effectiveCustomerKey : anchorId,
      folioContractId: anchorContract?.folioContractId ?? null,
      contractKind: anchorContract?.contractKind ?? null,
      dealId: anchorDeal?.id ?? null,
      dispatchBatchId: isBatchAnchor ? anchorId : null,
      code: isBatchAnchor
        ? anchorResolved.scopeLabel
        : isAllCustomersAnchor
          ? null
          : isCustomerAnchor
            ? customerInfo.code
            : (anchorContract?.code ?? anchorDeal?.code ?? null),
      title: isBatchAnchor
        ? (batchAnchorTitle ?? anchorResolved.scopeLabel)
        : isAllCustomersAnchor
          ? '全部客户'
          : isCustomerAnchor
            ? `${customerInfo.name} · 全部子业务`
            : anchorContract
              ? `${anchorContract.code} · ${anchorContract.title}`
              : anchorDeal
                ? anchorDeal.name
                : anchorResolved.scopeLabel,
      customerKey: customerInfo.key,
      customerName: isAllCustomersAnchor ? '全部客户' : customerInfo.name,
    },
    upstreamPurchases,
    fulfillmentHub: {
      batches,
      totalBatchCount: allOrders.length,
      hasMoreBatches: allOrders.length > batches.length,
      batchLimit: effectiveBatchLimit,
      supplyPlans,
      contractLinkBridges,
      costSummaryByBorneAndCurrency: costsPayload?.summaryByBorneAndCurrency ?? [],
      costs: allCosts.map(toCostBrief),
      dealBundleCostCount: costsPayload?.dealBundleCostCount ?? 0,
    },
    downstreamSales,
    attribution: {
      nodeId: `customer:${customerInfo.key}`,
      customerKey: customerInfo.key,
      kind: customerInfo.kind,
      code: customerInfo.code,
      name: isAllCustomersAnchor ? '全部客户' : customerInfo.name,
      entityNames: customerInfo.entityNames,
      involvedCustomers,
      shareSummary,
      subBusinesses: attributionSubBusinesses,
    },
    edges,
  }
}

const MAX_LINEAGE_OPTION_CONTRACTS = 100
const MAX_LINEAGE_OPTION_BATCHES = 80

/**
 * Lightweight cascading filter directory for the standalone Business Lineage Board.
 * Strictly respects CustomerBusinessScope and never leaks out-of-scope customers, deals, contracts, or batches.
 */
export async function queryCustomerBusinessLineageOptions(
  pool: Queryable,
  scope: CustomerBusinessScope,
  options: {
    customerKey?: string | null
    dealId?: string | null
    contractId?: string | null
    query?: string | null
    statusFilter?: CustomerBusinessStatusFilter
  } = {},
): Promise<CustomerBusinessLineageOptionsPayload> {
  const emptyPayload: CustomerBusinessLineageOptionsPayload = {
    customers: [],
    deals: [],
    contracts: [],
    batches: [],
    defaultAnchor: null,
  }
  if (isScopeEmpty(scope)) return emptyPayload

  const statusFilter: CustomerBusinessStatusFilter = options.statusFilter ?? 'active'
  const graph = await loadScopedGraph(pool, scope, statusFilter)

  const allowedGroupSet =
    scope.mode === 'customer_groups' ? new Set(scope.allowedFolioGroupIds) : null
  const isConcreteCustomerAuthorized = (key: string): boolean => {
    if (!key.startsWith('group:') && !key.startsWith('entity:')) return false
    if (allowedGroupSet && key.startsWith('group:')) {
      return allowedGroupSet.has(key.slice('group:'.length))
    }
    return true
  }

  // 1. Build full authorized customer list (always returned so user can switch customers)
  const customerKeySet = new Set<string>()
  for (const c of graph.contracts) {
    if (isConcreteCustomerAuthorized(c.resolvedCustomerKey)) {
      customerKeySet.add(c.resolvedCustomerKey)
    }
  }
  for (const keys of graph.dealCustomerKeys.values()) {
    for (const k of keys) {
      if (isConcreteCustomerAuthorized(k)) customerKeySet.add(k)
    }
  }

  const customers: LineageOptionCustomer[] = []
  for (const key of customerKeySet) {
    const info = getCustomerDisplayInfo(key, graph)
    const sales = graph.salesByCustomerKey.get(key) ?? []
    const customerDealIds = graph.dealIdsByCustomerKey.get(key) ?? new Set<string>()
    const purchases = collectCustomerPurchases(graph, key, customerDealIds, sales)
    customers.push({
      key,
      kind: info.kind === 'standalone_entity' ? 'standalone_entity' : 'group',
      code: info.code,
      name: info.name,
      dealCount: customerDealIds.size,
      saleContractCount: sales.length,
      purchaseContractCount: purchases.length,
    })
  }
  customers.sort((a, b) => {
    const cntDiff = (b.saleContractCount + b.purchaseContractCount) - (a.saleContractCount + a.purchaseContractCount)
    if (cntDiff !== 0) return cntDiff
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  // Append non-empty special fallback buckets
  const stockpileDeals = [...graph.dealPrimaryBucket.entries()].filter(([, b]) => b === STOCKPILE_PURCHASE_BUCKET_KEY)
  const stockpileContracts = graph.contractsByCustomerKey.get(STOCKPILE_PURCHASE_BUCKET_KEY) ?? []
  if (stockpileDeals.length > 0 || stockpileContracts.length > 0) {
    customers.push({
      key: STOCKPILE_PURCHASE_BUCKET_KEY,
      kind: 'stockpile_purchase',
      code: null,
      name: '备货与公共采购',
      dealCount: stockpileDeals.length,
      saleContractCount: stockpileContracts.filter((c) => c.contractKind === 'sale').length,
      purchaseContractCount: stockpileContracts.filter((c) => c.contractKind === 'purchase').length,
    })
  }

  const pendingDeals = [...graph.dealPrimaryBucket.entries()].filter(([, b]) => b === PENDING_ATTRIBUTION_BUCKET_KEY)
  const pendingContracts = graph.contractsByCustomerKey.get(PENDING_ATTRIBUTION_BUCKET_KEY) ?? []
  if (pendingDeals.length > 0 || pendingContracts.length > 0) {
    customers.push({
      key: PENDING_ATTRIBUTION_BUCKET_KEY,
      kind: 'pending_attribution',
      code: null,
      name: '待确认归属',
      dealCount: pendingDeals.length,
      saleContractCount: pendingContracts.filter((c) => c.contractKind === 'sale').length,
      purchaseContractCount: pendingContracts.filter((c) => c.contractKind === 'purchase').length,
    })
  }

  // 2. Validate & apply optional customerKey filter
  const requestedCustKey = options.customerKey?.trim()
    ? normalizeCustomerKey(options.customerKey)
    : ALL_CUSTOMERS_KEY

  if (requestedCustKey !== ALL_CUSTOMERS_KEY) {
    if (!isCustomerKeyAllowedByScope(requestedCustKey, scope, graph)) {
      return {
        customers,
        deals: [],
        contracts: [],
        batches: [],
        defaultAnchor: null,
      }
    }
    const isSpecial =
      requestedCustKey === STOCKPILE_PURCHASE_BUCKET_KEY ||
      requestedCustKey === PENDING_ATTRIBUTION_BUCKET_KEY
    if (!isSpecial && !customerKeySet.has(requestedCustKey)) {
      return {
        customers,
        deals: [],
        contracts: [],
        batches: [],
        defaultAnchor: null,
      }
    }
  }

  // Resolve contracts scoped to requestedCustKey
  let customerScopedContracts: EnrichedContract[]
  let customerScopedDealIdSet: Set<string>

  if (requestedCustKey === ALL_CUSTOMERS_KEY) {
    customerScopedContracts = graph.contracts.filter(
      (c) => c.contractKind === 'sale' || c.contractKind === 'purchase',
    )
    customerScopedDealIdSet = new Set(graph.dealsById.keys())
  } else if (
    requestedCustKey === STOCKPILE_PURCHASE_BUCKET_KEY ||
    requestedCustKey === PENDING_ATTRIBUTION_BUCKET_KEY
  ) {
    customerScopedContracts = (graph.contractsByCustomerKey.get(requestedCustKey) ?? []).filter(
      (c) => c.contractKind === 'sale' || c.contractKind === 'purchase',
    )
    customerScopedDealIdSet = new Set(
      [...graph.dealPrimaryBucket.entries()]
        .filter(([, bucket]) => bucket === requestedCustKey)
        .map(([did]) => did),
    )
  } else {
    const sales = graph.salesByCustomerKey.get(requestedCustKey) ?? []
    const dealIds = graph.dealIdsByCustomerKey.get(requestedCustKey) ?? new Set<string>()
    const purchases = collectCustomerPurchases(graph, requestedCustKey, dealIds, sales)
    const dedup = new Map<string, EnrichedContract>()
    for (const s of sales) dedup.set(s.folioContractId, s)
    for (const p of purchases) dedup.set(p.folioContractId, p)
    customerScopedContracts = [...dedup.values()]
    customerScopedDealIdSet = new Set(dealIds)
  }

  // 3. Build deals list scoped to requestedCustKey
  const deals: LineageOptionDeal[] = []
  for (const dealId of customerScopedDealIdSet) {
    const deal = graph.dealsById.get(dealId)
    if (!deal) continue
    const primaryKey =
      requestedCustKey !== ALL_CUSTOMERS_KEY
        ? requestedCustKey
        : (graph.dealPrimaryBucket.get(dealId) ?? PENDING_ATTRIBUTION_BUCKET_KEY)
    const custInfo = getCustomerDisplayInfo(primaryKey, graph)
    const dealContracts = customerScopedContracts.filter((c) => c.dealId === dealId)
    const saleCount = dealContracts.filter((c) => c.contractKind === 'sale').length
    const purchaseCount = dealContracts.filter((c) => c.contractKind === 'purchase').length
    const orderIdSet = new Set<string>()
    for (const c of dealContracts) {
      const f = graph.fulfillmentByFolioContractId.get(c.folioContractId)
      if (f) {
        for (const oid of f.orderIds) orderIdSet.add(oid)
      }
    }
    deals.push({
      id: deal.id,
      code: deal.code,
      name: deal.name,
      customerKey: primaryKey,
      customerName: custInfo.name,
      saleContractCount: saleCount,
      purchaseContractCount: purchaseCount,
      orderCount: orderIdSet.size,
    })
  }
  deals.sort((a, b) => {
    const ordDiff = b.orderCount - a.orderCount
    if (ordDiff !== 0) return ordDiff
    const cntDiff = (b.saleContractCount + b.purchaseContractCount) - (a.saleContractCount + a.purchaseContractCount)
    if (cntDiff !== 0) return cntDiff
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  // 4. Filter contracts by dealId (and keep pre-query set for batch lookup!)
  const requestedDealId = options.dealId?.trim() || null
  let dealScopedContracts: EnrichedContract[]
  if (requestedDealId) {
    if (requestedDealId === UNGROUPED_SUB_BUSINESS_ID) {
      dealScopedContracts = customerScopedContracts.filter((c) => !c.dealId)
    } else if (!customerScopedDealIdSet.has(requestedDealId)) {
      dealScopedContracts = []
    } else {
      const directInDeal = customerScopedContracts.filter((c) => c.dealId === requestedDealId)
      const saleIdsInDeal = new Set(
        directInDeal.filter((c) => c.contractKind === 'sale').map((c) => c.folioContractId),
      )
      const dedup = new Map<string, EnrichedContract>()
      for (const c of directInDeal) dedup.set(c.folioContractId, c)
      // Include visible purchase contracts linked to sales in this deal
      for (const c of customerScopedContracts) {
        if (c.contractKind === 'purchase' && [...c.linkedSaleFolioIds].some((sid) => saleIdsInDeal.has(sid))) {
          dedup.set(c.folioContractId, c)
        }
      }
      dealScopedContracts = [...dedup.values()]
    }
  } else {
    dealScopedContracts = customerScopedContracts
  }

  const searchQ = options.query?.trim().toLowerCase() ?? ''
  const sortedContracts = [...dealScopedContracts].sort((a, b) => {
    const ordA = graph.fulfillmentByFolioContractId.get(a.folioContractId)?.orderIds.size ?? 0
    const ordB = graph.fulfillmentByFolioContractId.get(b.folioContractId)?.orderIds.size ?? 0
    if (ordB !== ordA) return ordB - ordA
    if (a.contractKind !== b.contractKind) return a.contractKind === 'sale' ? -1 : 1
    return a.code.localeCompare(b.code)
  })

  const allMappedContracts: LineageOptionContract[] = sortedContracts.map((c) => ({
    folioContractId: c.folioContractId,
    code: c.code,
    contractNumber: c.contractNumber,
    title: c.title,
    kind: c.contractKind === 'purchase' ? 'purchase' : 'sale',
    counterpartyName: c.counterpartyEntityNames.length > 0 ? c.counterpartyEntityNames.join('、') : null,
    dealId: c.dealId,
    dealName: c.dealId ? (graph.dealsById.get(c.dealId)?.name ?? null) : null,
    customerKey: c.resolvedCustomerKey,
    quantityTon: c.agreedTon,
  }))

  const filteredContracts = searchQ
    ? allMappedContracts.filter(
        (c) =>
          c.code.toLowerCase().includes(searchQ) ||
          c.contractNumber.toLowerCase().includes(searchQ) ||
          c.title.toLowerCase().includes(searchQ) ||
          (c.counterpartyName && c.counterpartyName.toLowerCase().includes(searchQ)) ||
          (c.dealName && c.dealName.toLowerCase().includes(searchQ)),
      )
    : allMappedContracts
  const contracts = filteredContracts.slice(0, MAX_LINEAGE_OPTION_CONTRACTS)

  // 5. Query visible dispatch batches matching customerKey / dealId / contractId (strictly scope-filtered)
  const requestedContractId = options.contractId?.trim() || null
  let batchSeedFolioIds: string[]
  if (requestedContractId) {
    const matched = dealScopedContracts.find(
      (c) => c.folioContractId === requestedContractId || c.legalContractId === requestedContractId,
    )
    batchSeedFolioIds = matched ? [matched.folioContractId] : []
  } else {
    batchSeedFolioIds = dealScopedContracts.map((c) => c.folioContractId)
  }

  const batches: LineageOptionBatch[] = []
  if (
    batchSeedFolioIds.length > 0 &&
    (await safeCoreTableExists(pool, 'pacta', 'dispatch_batches')) &&
    (await safeCoreTableExists(pool, 'pacta', 'fulfillment_lines')) &&
    (await safeCoreTableExists(pool, 'pacta', 'contract_allocations'))
  ) {
    const [dbCols, caCols, flCols, hasVehicles] = await Promise.all([
      safeCoreTableColumns(pool, 'pacta', 'dispatch_batches'),
      safeCoreTableColumns(pool, 'pacta', 'contract_allocations'),
      safeCoreTableColumns(pool, 'pacta', 'fulfillment_lines'),
      safeCoreTableExists(pool, 'pacta', 'vehicle_groups'),
    ])
    const hasDbDeleted = dbCols.has('deleted_at')
    const hasDbCreatedAt = dbCols.has('created_at')
    const hasCustGroupId = dbCols.has('customer_group_id')
    const hasCustEntityId = dbCols.has('customer_entity_id')
    const hasCreatedBy = dbCols.has('created_by_auth_user_id')
    const hasShipToId = dbCols.has('ship_to_location_id')
    const hasShipToRaw = dbCols.has('ship_to_warehouse_raw')
    const hasDestCity = dbCols.has('destination_city')
    const hasCaTargetWh = caCols.has('target_warehouse_folio_id')

    // Step 5a: Bounded lookup of matching dispatch_batch IDs touching candidate visible contracts
    const matchedBatchRes = await pool.query<QueryResultRow & { dispatch_batch_id: string }>(
      `SELECT DISTINCT fl.dispatch_batch_id
       FROM pacta.contract_allocations ca
       JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
       JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
       WHERE ca.folio_contract_id IN (${placeholders(batchSeedFolioIds.length)})
         AND ca.allocation_status <> 'cancelled'
         AND db.fulfillment_status <> 'cancelled'
         ${hasDbDeleted ? 'AND db.deleted_at IS NULL' : ''}`,
      batchSeedFolioIds,
    )
    const matchedBatchIds = matchedBatchRes.rows.map((r) => String(r.dispatch_batch_id))

    if (matchedBatchIds.length > 0) {
      // Step 5b: Load batch metadata + allocations for matched batches, computing visible contract numbers & tonnage
      // strictly against actor scope (`graph.contractsByFolioId`) so dropdown & batch canvas share 100% identical numbers.
      const rows = (
        await pool.query<QueryResultRow>(
          `SELECT db.id AS batch_id,
                  db.code AS batch_code,
                  db.fulfillment_status,
                  db.order_date,
                  db.pickup_date,
                  db.shipping_date,
                  ${hasDbCreatedAt ? 'db.created_at' : 'NULL::timestamptz AS created_at'},
                  ${hasCustGroupId ? 'db.customer_group_id' : 'NULL::text AS customer_group_id'},
                  ${hasCustEntityId ? 'db.customer_entity_id' : 'NULL::text AS customer_entity_id'},
                  ${hasCreatedBy ? 'db.created_by_auth_user_id' : 'NULL::text AS created_by_auth_user_id'},
                  ${hasShipToId ? 'db.ship_to_location_id' : 'NULL::text AS ship_to_location_id'},
                  ${hasShipToRaw ? 'db.ship_to_warehouse_raw' : 'NULL::text AS ship_to_warehouse_raw'},
                  ${hasDestCity ? 'db.destination_city' : 'NULL::text AS destination_city'},
                  fl.id AS fulfillment_line_id,
                  fl.product_id,
                  fl.ordered_qty_ton,
                  fl.pickup_qty_ton,
                  fl.received_qty_ton,
                  ${flCols.has('receipt_status') ? 'fl.receipt_status' : 'NULL::text AS receipt_status'},
                  ${flCols.has('return_disposition') ? 'fl.return_disposition' : 'NULL::text AS return_disposition'},
                  ${hasVehicles ? 'vg.vehicle_number' : 'NULL::text AS vehicle_number'},
                  ca.contract_direction,
                  ca.folio_contract_id,
                  ${hasCaTargetWh ? 'ca.target_warehouse_folio_id' : 'NULL::text AS target_warehouse_folio_id'},
                  ca.allocated_ordered_qty_ton,
                  ca.allocated_pickup_qty_ton,
                  ca.allocated_received_qty_ton
           FROM pacta.dispatch_batches db
           JOIN pacta.fulfillment_lines fl ON fl.dispatch_batch_id = db.id
           JOIN pacta.contract_allocations ca ON ca.fulfillment_line_id = fl.id
           ${hasVehicles ? 'LEFT JOIN pacta.vehicle_groups vg ON vg.id = fl.vehicle_group_id' : ''}
           WHERE db.id IN (${placeholders(matchedBatchIds.length)})
             AND ca.allocation_status <> 'cancelled'
             AND db.fulfillment_status <> 'cancelled'
             ${hasDbDeleted ? 'AND db.deleted_at IS NULL' : ''}`,
          matchedBatchIds,
        )
      ).rows

      interface LineAllocTons {
        saleTons: Array<number | null>
        purchaseTons: Array<number | null>
        lineFallbackTon: number | null
      }
      interface BatchAgg {
        batchId: string
        batchCode: string
        dispatchDate: string | null
        sortTs: string
        status: string
        rawShipToWarehouseName: string | null
        visibleSaleTargetWarehouseName: string | null
        isBatchHeaderOutOfScope: boolean
        products: Set<string>
        vehicles: Set<string>
        saleContractNumbers: Set<string>
        purchaseContractNumbers: Set<string>
        lineAllocsByLineId: Map<string, LineAllocTons>
      }
      const byBatch = new Map<string, BatchAgg>()
      const hiddenLineIds = new Set<string>()
      const hiddenBatchIds = new Set<string>()
      const hiddenSaleBatchIds = new Set<string>()
      const resolveOptEntityGroupIds = (entityId: string): readonly string[] =>
        graph.catalog.entitiesById.get(entityId)?.groupIds ?? []

      for (const r of rows) {
        const lineId = String(r.fulfillment_line_id)
        const bid = String(r.batch_id)
        const fid = String(r.folio_contract_id)
        const contract = graph.contractsByFolioId.get(fid)
        if (!contract) {
          hiddenLineIds.add(lineId)
          hiddenBatchIds.add(bid)
          if (r.contract_direction === 'sale') {
            hiddenSaleBatchIds.add(bid)
          }
          continue
        }

        let agg = byBatch.get(bid)
        if (!agg) {
          const dispatchDate =
            toDateOnly(r.shipping_date) ?? toDateOnly(r.pickup_date) ?? toDateOnly(r.order_date)
          const createdIso =
            r.created_at instanceof Date
              ? r.created_at.toISOString()
              : typeof r.created_at === 'string'
                ? r.created_at
                : ''
          const shipToId = r.ship_to_location_id ? String(r.ship_to_location_id) : null
          const shipToRaw = r.ship_to_warehouse_raw ? String(r.ship_to_warehouse_raw).trim() || null : null
          const destCity = r.destination_city ? String(r.destination_city).trim() || null : null
          const rawShipToWarehouseName =
            (shipToId ? (graph.catalog.locationsById.get(shipToId)?.name ?? null) : null) ??
            shipToRaw ??
            destCity
          const headerOutOfScope = isBatchHeaderOutOfScope({
            scope,
            customerGroupId: r.customer_group_id ? String(r.customer_group_id) : null,
            customerEntityId: r.customer_entity_id ? String(r.customer_entity_id) : null,
            createdByAuthUserId: toTrimmedOrNull(r.created_by_auth_user_id),
            resolveEntityGroupIds: resolveOptEntityGroupIds,
          })
          agg = {
            batchId: bid,
            batchCode: String(r.batch_code ?? bid),
            dispatchDate,
            sortTs: `${dispatchDate ?? '0000-00-00'}|${createdIso}|${String(r.batch_code ?? bid)}`,
            status: String(r.fulfillment_status ?? 'ordered'),
            rawShipToWarehouseName,
            visibleSaleTargetWarehouseName: null,
            isBatchHeaderOutOfScope: headerOutOfScope,
            products: new Set<string>(),
            vehicles: new Set<string>(),
            saleContractNumbers: new Set<string>(),
            purchaseContractNumbers: new Set<string>(),
            lineAllocsByLineId: new Map<string, LineAllocTons>(),
          }
          byBatch.set(bid, agg)
        }

        const pid = r.product_id ? String(r.product_id) : null
        if (pid) {
          const prodName = graph.catalog.productsById.get(pid)?.name
          if (prodName) agg.products.add(prodName)
        }
        if (r.vehicle_number && String(r.vehicle_number).trim()) {
          agg.vehicles.add(String(r.vehicle_number).trim())
        }
        const contractLabel = contract.contractNumber || contract.code
        if (r.contract_direction === 'purchase') {
          agg.purchaseContractNumbers.add(contractLabel)
        } else {
          agg.saleContractNumbers.add(contractLabel)
          if (!agg.visibleSaleTargetWarehouseName && r.target_warehouse_folio_id) {
            const targetWh = graph.catalog.locationsById.get(String(r.target_warehouse_folio_id))?.name ?? null
            if (targetWh) agg.visibleSaleTargetWarehouseName = targetWh
          }
        }

        let lineAllocs = agg.lineAllocsByLineId.get(lineId)
        if (!lineAllocs) {
          const lineFallbackTon =
            toNumberOrNull(r.received_qty_ton) ??
            toNumberOrNull(r.pickup_qty_ton) ??
            toNumberOrNull(r.ordered_qty_ton)
          lineAllocs = { saleTons: [], purchaseTons: [], lineFallbackTon }
          agg.lineAllocsByLineId.set(lineId, lineAllocs)
        }
        const isPurchaseDamagedLoss =
          r.contract_direction === 'purchase' &&
          (r.receipt_status === 'partial_receipt' || r.return_disposition === 'damaged_loss')
        const allocTon = isPurchaseDamagedLoss
          ? (toNumberOrNull(r.allocated_pickup_qty_ton) ?? toNumberOrNull(r.allocated_ordered_qty_ton))
          : (toNumberOrNull(r.allocated_received_qty_ton) ??
              toNumberOrNull(r.allocated_pickup_qty_ton) ??
              toNumberOrNull(r.allocated_ordered_qty_ton))
        if (r.contract_direction === 'purchase') {
          lineAllocs.purchaseTons.push(allocTon)
        } else {
          lineAllocs.saleTons.push(allocTon)
        }
      }

      const aggList = [...byBatch.values()].sort((a, b) => b.sortTs.localeCompare(a.sortTs))
      for (const agg of aggList) {
        // Redline: Never leak or search out-of-scope batch-header delivery warehouse when restricted actor
        // sees a mixed-carpool batch, masked allocation, or external-owner/external-group batch header.
        const hasOnlyMaskedSales =
          agg.saleContractNumbers.size === 0 && hiddenSaleBatchIds.has(agg.batchId)
        const hasHiddenAllocInBatch =
          hiddenSaleBatchIds.has(agg.batchId) ||
          hiddenBatchIds.has(agg.batchId) ||
          [...agg.lineAllocsByLineId.keys()].some((lid) => hiddenLineIds.has(lid))
        const shouldRedactHeaderWarehouse =
          scope.mode !== 'all' &&
          (hasOnlyMaskedSales || hasHiddenAllocInBatch || agg.isBatchHeaderOutOfScope)
        const shipToWarehouseName = shouldRedactHeaderWarehouse
          ? (hasOnlyMaskedSales ? null : agg.visibleSaleTargetWarehouseName)
          : (agg.rawShipToWarehouseName ?? agg.visibleSaleTargetWarehouseName)

        const prodSummary = [...agg.products].join('、')
        const vehicleSummary = [...agg.vehicles].join('/')
        const summaryLabel =
          [shipToWarehouseName, prodSummary, vehicleSummary].filter(Boolean).join(' · ') || '发运批次'

        let tonSum = 0
        let hasMatchedLine = false
        let hasMissingTon = false
        for (const [lineId, lineAllocs] of agg.lineAllocsByLineId.entries()) {
          const lineTon = computeScopedLineTonnage({
            visibleSaleTons: lineAllocs.saleTons,
            visiblePurchaseTons: lineAllocs.purchaseTons,
            hasHiddenAllocation: hiddenLineIds.has(lineId),
            lineFallbackTon: lineAllocs.lineFallbackTon,
          })
          hasMatchedLine = true
          if (lineTon === null) {
            hasMissingTon = true
            break
          }
          tonSum += lineTon
        }
        const saleNumbers = [...agg.saleContractNumbers]
        const purchaseNumbers = [...agg.purchaseContractNumbers]

        if (searchQ) {
          const matchesSearch =
            agg.batchCode.toLowerCase().includes(searchQ) ||
            summaryLabel.toLowerCase().includes(searchQ) ||
            (shipToWarehouseName !== null && shipToWarehouseName.toLowerCase().includes(searchQ)) ||
            saleNumbers.some((n) => n.toLowerCase().includes(searchQ)) ||
            purchaseNumbers.some((n) => n.toLowerCase().includes(searchQ))
          if (!matchesSearch) continue
        }

        batches.push({
          batchId: agg.batchId,
          batchCode: agg.batchCode,
          dispatchDate: agg.dispatchDate,
          status: agg.status,
          shipToWarehouseName,
          summaryLabel,
          saleContractNumbers: saleNumbers,
          purchaseContractNumbers: purchaseNumbers,
          quantityTon: hasMatchedLine && !hasMissingTon ? round3(tonSum) : null,
        })
        if (batches.length >= MAX_LINEAGE_OPTION_BATCHES) break
      }
    }
  }

  // 6. Compute automatic defaultAnchor so first entry renders immediately
  let defaultAnchor: LineageDefaultAnchor | null = null
  if (requestedCustKey === ALL_CUSTOMERS_KEY) {
    const hasVisibleData =
      contracts.length > 0 ||
      batches.length > 0 ||
      deals.some((d) => d.saleContractCount + d.purchaseContractCount > 0) ||
      (statusFilter !== 'archived' && deals.length > 0)
    if (hasVisibleData) {
      defaultAnchor = {
        anchorKind: 'customer',
        anchorId: ALL_CUSTOMERS_KEY,
        label: '全部客户',
        customerKey: ALL_CUSTOMERS_KEY,
      }
    }
  } else {
    const preferredDeal =
      deals.find((d) => d.orderCount > 0) ??
      deals.find((d) => d.saleContractCount + d.purchaseContractCount > 0) ??
      null
    if (preferredDeal) {
      defaultAnchor = {
        anchorKind: 'deal',
        anchorId: preferredDeal.id,
        label: preferredDeal.name,
        customerKey: preferredDeal.customerKey,
      }
    } else if (contracts.length > 0) {
      const preferredContract = contracts[0]!
      defaultAnchor = {
        anchorKind: 'contract',
        anchorId: preferredContract.folioContractId,
        label: preferredContract.code,
        customerKey: preferredContract.customerKey,
      }
    } else if (batches.length > 0) {
      const preferredBatch = batches[0]!
      defaultAnchor = {
        anchorKind: 'batch',
        anchorId: preferredBatch.batchId,
        label: preferredBatch.batchCode,
        customerKey: requestedCustKey,
      }
    }
  }

  return {
    customers,
    deals,
    contracts,
    batches,
    defaultAnchor,
  }
}
