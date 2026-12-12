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
import {
  getCustomerDisplayInfo,
  isCustomerKeyAllowedByScope,
  isScopeEmpty,
  loadScopedGraph,
  normalizeCustomerKey,
  placeholders,
  queryCustomerBusinessCosts,
  queryCustomerBusinessOrders,
  resolveAnchorContracts,
  type EnrichedContract,
  type LoadedCoreGraph,
} from './customerBusiness.js'
import {
  ALL_CUSTOMERS_KEY,
  PENDING_ATTRIBUTION_BUCKET_KEY,
  STOCKPILE_PURCHASE_BUCKET_KEY,
  UNGROUPED_SUB_BUSINESS_ID,
  type CurrencyAmountItem,
  type CustomerBusinessLineagePayload,
  type CustomerBusinessScope,
  type LineageContractAddendumRef,
  type LineageContractLinkBridgeNode,
  type LineageCostBrief,
  type LineageDownstreamSaleNode,
  type LineageEdge,
  type LineageEvidenceKind,
  type LineageFulfillmentBatchNode,
  type LineagePurchaseDestinationRef,
  type LineageSubBusinessNode,
  type LineageSupplyPlanNode,
  type LineageUpstreamPurchaseNode,
  type PanoramaCostRow,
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
 * Structured 4-ring lineage query centered on a single deal (sub-business) or contract:
 * Ring 1 (Left): Upstream purchase contracts & warehouse stockpile pools
 * Ring 2 (Mid-left): Fulfillment batches (full multi-contract splits, paginated) + active supply plans + deduplicated costs
 * Ring 3 (Mid-right): Downstream sales contracts & parent/addendum breakdown
 * Ring 4 (Right): Sub-business attribution & 100% customer group sales share summary
 */
export async function queryCustomerBusinessLineage(
  pool: Queryable,
  scope: CustomerBusinessScope,
  options: {
    anchorKind: 'deal' | 'contract'
    anchorId: string
    customerKey?: string | null
    batchLimit?: number
  },
): Promise<CustomerBusinessLineagePayload | null> {
  if (isScopeEmpty(scope)) return null
  if (!isCustomerKeyAllowedByScope(options.customerKey, scope)) return null
  const anchorId = options.anchorId.trim()
  if (!anchorId) return null

  const batchLimit = Math.min(
    MAX_BATCH_LIMIT,
    Math.max(1, Math.floor(options.batchLimit ?? DEFAULT_BATCH_LIMIT)),
  )

  // Step 1: Load bounded anchor graph (with fulfillment & supply links) to validate anchor access
  const anchorGraph = await loadScopedGraph(pool, scope, 'all', {
    anchorContractId: options.anchorKind === 'contract' ? anchorId : null,
    anchorDealId: options.anchorKind === 'deal' ? anchorId : null,
    targetCustomerKey: options.customerKey ?? null,
  })
  const anchorResolved = resolveAnchorContracts(
    anchorGraph,
    options.anchorKind,
    anchorId,
    options.customerKey,
  )
  if (!anchorResolved.found) return null

  const anchorContract =
    options.anchorKind === 'contract'
      ? (anchorGraph.contractsByFolioId.get(anchorId) ?? anchorGraph.contractsByLegalId.get(anchorId) ?? null)
      : null
  const anchorDeal =
    options.anchorKind === 'deal' && anchorId !== UNGROUPED_SUB_BUSINESS_ID
      ? (anchorGraph.dealsById.get(anchorId) ?? null)
      : anchorContract?.dealId
        ? (anchorGraph.dealsById.get(anchorContract.dealId) ?? null)
        : null

  // Determine the customer key for Ring 4 100% customer denominator
  const requestedCustKey =
    options.customerKey && options.customerKey.trim() && options.customerKey !== ALL_CUSTOMERS_KEY
      ? normalizeCustomerKey(options.customerKey)
      : null

  let effectiveCustomerKey = requestedCustKey
  if (!effectiveCustomerKey) {
    if (anchorContract) {
      if (
        anchorContract.resolvedCustomerKey !== STOCKPILE_PURCHASE_BUCKET_KEY &&
        anchorContract.resolvedCustomerKey !== PENDING_ATTRIBUTION_BUCKET_KEY
      ) {
        effectiveCustomerKey = anchorContract.resolvedCustomerKey
      } else {
        // Purchase contract in stockpile bucket: pick linked sale's customer if unique
        const linkedCustKeys = new Set<string>()
        for (const sid of anchorContract.linkedSaleFolioIds) {
          const sc = anchorGraph.contractsByFolioId.get(sid)
          if (sc && sc.resolvedCustomerKey.startsWith('group:') || sc?.resolvedCustomerKey.startsWith('entity:')) {
            linkedCustKeys.add(sc.resolvedCustomerKey)
          }
        }
        effectiveCustomerKey = linkedCustKeys.size >= 1 ? [...linkedCustKeys][0]! : anchorContract.resolvedCustomerKey
      }
    } else if (anchorDeal) {
      effectiveCustomerKey = anchorGraph.dealPrimaryBucket.get(anchorDeal.id) ?? ALL_CUSTOMERS_KEY
    } else {
      effectiveCustomerKey = ALL_CUSTOMERS_KEY
    }
  }

  // Step 2: Load full customer graph (single-customer bounded SQL) so Ring 4 100% sales denominator is exact
  const isConcreteCustomer =
    effectiveCustomerKey.startsWith('group:') || effectiveCustomerKey.startsWith('entity:')
  const customerGraph: LoadedCoreGraph = isConcreteCustomer
    ? await loadScopedGraph(pool, scope, 'all', { targetCustomerKey: effectiveCustomerKey })
    : anchorGraph

  // Enforce strict scope check on explicitly requested customerKey (prevents cross-group / cross-owner name probing)
  if (requestedCustKey && !isCustomerKeyAllowedByScope(requestedCustKey, scope, customerGraph)) {
    return null
  }

  // Merge lookup maps across anchorGraph & customerGraph (both strictly scope-filtered!)
  const mergedContractsByFolioId = new Map<string, EnrichedContract>(customerGraph.contractsByFolioId)
  for (const [fid, c] of anchorGraph.contractsByFolioId.entries()) {
    if (!mergedContractsByFolioId.has(fid)) mergedContractsByFolioId.set(fid, c)
  }
  const mergedDealsById = new Map(customerGraph.dealsById)
  for (const [did, d] of anchorGraph.dealsById.entries()) {
    if (!mergedDealsById.has(did)) mergedDealsById.set(did, d)
  }

  // Step 3: Reuse queryCustomerBusinessOrders & queryCustomerBusinessCosts for 100% consistent splits & cost redaction
  const [ordersPayload, costsPayload] = await Promise.all([
    queryCustomerBusinessOrders(pool, scope, {
      scopeKind: options.anchorKind,
      scopeId: anchorId,
      customerKey: isConcreteCustomer ? effectiveCustomerKey : options.customerKey,
    }),
    queryCustomerBusinessCosts(pool, scope, {
      scopeKind: options.anchorKind,
      scopeId: anchorId,
      customerKey: isConcreteCustomer ? effectiveCustomerKey : options.customerKey,
    }),
  ])

  const allOrders = ordersPayload?.orders ?? []
  const allCosts = costsPayload?.costs ?? []

  // Fetch ship_from_warehouse metadata for batches so warehouse stockpile pool nodes can be represented faithfully
  const batchWarehouseByBatchId = new Map<string, { warehouseId: string | null; warehouseName: string | null }>()
  const batchIds = [
    ...new Set(
      allOrders
        .map((o) => o.dispatchBatchId)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  if (batchIds.length > 0 && (await safeCoreTableExists(pool, 'pacta', 'dispatch_batches'))) {
    const dbCols = await safeCoreTableColumns(pool, 'pacta', 'dispatch_batches')
    const hasWhId = dbCols.has('ship_from_warehouse_id')
    const hasWhRaw = dbCols.has('ship_from_warehouse_raw')
    if (hasWhId || hasWhRaw) {
      const whRes = await pool.query<QueryResultRow>(
        `SELECT id,
                ${hasWhId ? 'ship_from_warehouse_id' : 'NULL::text AS ship_from_warehouse_id'},
                ${hasWhRaw ? 'ship_from_warehouse_raw' : 'NULL::text AS ship_from_warehouse_raw'}
         FROM pacta.dispatch_batches
         WHERE id IN (${placeholders(batchIds.length)})`,
        batchIds,
      )
      for (const r of whRes.rows) {
        const whId = r.ship_from_warehouse_id ? String(r.ship_from_warehouse_id) : null
        const whRaw = r.ship_from_warehouse_raw ? String(r.ship_from_warehouse_raw).trim() || null : null
        const whName =
          (whId ? (anchorGraph.catalog.locationsById.get(whId)?.name ?? customerGraph.catalog.locationsById.get(whId)?.name ?? null) : null) ??
          whRaw
        batchWarehouseByBatchId.set(String(r.id), { warehouseId: whId, warehouseName: whName })
      }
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

  // Anchor contracts seed
  for (const tc of anchorResolved.targetContracts) {
    if (tc.contractKind === 'purchase') {
      purchaseEvidence.set(tc.folioContractId, upgradeEvidence(purchaseEvidence.get(tc.folioContractId), 'same_deal'))
    } else if (tc.contractKind === 'sale') {
      saleEvidence.set(tc.folioContractId, upgradeEvidence(saleEvidence.get(tc.folioContractId), 'same_deal'))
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

  // From active folio.contract_supply_links (evidence: 'supply_link')
  const anchorFolioSet = new Set(anchorResolved.targetContracts.map((c) => c.folioContractId))
  const seenSupplyLinkIds = new Set<string>()
  const supplyPlans: LineageSupplyPlanNode[] = []

  const allSupplyLinkDetails = [...anchorGraph.supplyLinkDetails, ...customerGraph.supplyLinkDetails]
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

  // From explicit public.contract_links (evidence: 'contract_link')
  const explicitContractLinkPairs: Array<{ purchaseFolioId: string; saleFolioId: string }> = []
  const seenClPair = new Set<string>()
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

  // Also include same-deal peer contracts (marked honestly as 'same_deal', NEVER falsely labeled as 'supply'!)
  if (anchorDeal) {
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

  // Step 6: Build Ring 2 batches (paginated to batchLimit) & match order-allocated costs
  const visibleBatchesRaw = allOrders.slice(0, batchLimit)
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

    const wh = order.dispatchBatchId ? batchWarehouseByBatchId.get(order.dispatchBatchId) : undefined

    return {
      nodeId: order.fulfillmentLineId ? `batch:${order.fulfillmentLineId}` : `exec:${order.executionId ?? order.id}`,
      sourceKind: order.sourceKind,
      dispatchBatchId: order.dispatchBatchId,
      fulfillmentLineId: order.fulfillmentLineId,
      executionId: order.executionId,
      batchCode: order.batchCode,
      vehicleGroupCode: order.vehicleGroupCode,
      vehicleNumber: order.vehicleNumber,
      dispatchDate: order.dispatchDate,
      actualReceivedDate: order.actualReceivedDate,
      productName: order.productName,
      packageUnit: order.packageUnit,
      orderedBoxQty: order.orderedBoxQty,
      orderedQtyTon: order.orderedQtyTon,
      pickupQtyTon: order.pickupQtyTon,
      receivedQtyTon: order.receivedQtyTon,
      fulfillmentStatus: order.fulfillmentStatus,
      shipFromWarehouseName: wh?.warehouseName ?? null,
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

  // Step 9: Build Ring 4 sub-business & customer attribution nodes
  const touchedSubIds = new Set<string>()
  for (const s of downstreamSales) touchedSubIds.add(s.subBusinessId)
  if (anchorDeal) touchedSubIds.add(anchorDeal.id)
  if (options.anchorKind === 'deal' && anchorId === UNGROUPED_SUB_BUSINESS_ID) {
    touchedSubIds.add(UNGROUPED_SUB_BUSINESS_ID)
  }

  const attributionSubBusinesses: LineageSubBusinessNode[] = []
  for (const subId of touchedSubIds) {
    const isVirtual = subId === UNGROUPED_SUB_BUSINESS_ID
    const deal = isVirtual ? null : mergedDealsById.get(subId) ?? null
    const bucket = bySubBusiness.get(subId)
    const saleNodesInSub = downstreamSales.filter((s) => s.subBusinessId === subId)
    const allSalesInSub = customerSalesForDenom.filter(
      (s) => (s.dealId && customerScopedDealIds.has(s.dealId) ? s.dealId : UNGROUPED_SUB_BUSINESS_ID) === subId,
    )
    const allPurchasesInSub = [...mergedContractsByFolioId.values()].filter(
      (c) => c.contractKind === 'purchase' && (isVirtual ? !c.dealId : c.dealId === subId),
    )

    // Costs attributed to this sub-business from the loaded deduplicated cost list
    const subCosts = allCosts.filter((cost) => {
      if (!isVirtual && cost.dealId === subId) return true
      if (cost.contractRefs.some((ref) => saleNodesInSub.some((sn) => sn.folioContractId === ref.folioContractId))) {
        return true
      }
      return false
    })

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
      costSummaryByBorneAndCurrency: summarizePanoramaCosts(subCosts),
      saleNodeIds: saleNodesInSub.map((s) => s.nodeId),
    })
  }

  attributionSubBusinesses.sort((a, b) => {
    if (a.isAnchor !== b.isAnchor) return a.isAnchor ? -1 : 1
    if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1
    return (b.saleTon ?? -1) - (a.saleTon ?? -1)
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

  const customerInfo = getCustomerDisplayInfo(effectiveCustomerKey, customerGraph)

  return {
    anchor: {
      anchorKind: options.anchorKind,
      anchorId,
      folioContractId: anchorContract?.folioContractId ?? null,
      contractKind: anchorContract?.contractKind ?? null,
      dealId: anchorDeal?.id ?? null,
      code: anchorContract?.code ?? anchorDeal?.code ?? null,
      title: anchorContract
        ? `${anchorContract.code} · ${anchorContract.title}`
        : anchorDeal
          ? anchorDeal.name
          : anchorResolved.scopeLabel,
      customerKey: customerInfo.key,
      customerName: customerInfo.name,
    },
    upstreamPurchases,
    fulfillmentHub: {
      batches,
      totalBatchCount: allOrders.length,
      hasMoreBatches: allOrders.length > batches.length,
      batchLimit,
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
      name: customerInfo.name,
      entityNames: customerInfo.entityNames,
      shareSummary,
      subBusinesses: attributionSubBusinesses,
    },
    edges,
  }
}
