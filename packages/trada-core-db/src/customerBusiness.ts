import type { QueryResultRow } from 'pg'
import { resolveFulfillmentLinePairing } from './allocationPairing.js'
import {
  formatFenToMoney,
  parseMoneyToFen,
  safeCoreTableColumns,
  safeCoreTableExists,
  summarizeBusinessCostEntries,
} from './businessCosts.js'
import {
  extractProductPackageUnitFromFields,
  extractProductUnitWeightKgFromFields,
  isTonUnit,
  toDateOnly,
} from './contracts.js'
import {
  computeContractAgreedTon,
  computeContractTaxInclusiveAmountFen,
  computeCustomerShareSummary,
  computeOrderContractAmountFen,
  round3,
  summarizePanoramaCosts,
  type ContractLinePricingInput,
  type DenominatorContractCandidate,
} from './customerBusinessMath.js'
import {
  ALL_CUSTOMERS_KEY,
  PENDING_ATTRIBUTION_BUCKET_KEY,
  STOCKPILE_PURCHASE_BUCKET_KEY,
  UNGROUPED_SUB_BUSINESS_ID,
  type CurrencyAmountItem,
  type CustomerBusinessCostsPayload,
  type CustomerBusinessOrdersPayload,
  type CustomerBusinessScope,
  type CustomerBusinessStatusFilter,
  type CustomerBusinessWorkspacePayload,
  type CustomerDirectoryItem,
  type CustomerDirectoryPayload,
  type CustomerKeyKind,
  type LinkedSaleContractRef,
  type PanoramaContractFinanceMicroStatus,
  type PanoramaContractRow,
  type PanoramaCostAllocationLine,
  type PanoramaCostRow,
  type PanoramaCostSourceScope,
  type PanoramaOrderContractAllocation,
  type PanoramaOrderRow,
  type SubBusinessShareItem,
  type SupplyEvidenceKind,
} from './customerBusinessTypes.js'
import {
  folioEntityName,
  folioEntityShortName,
  folioGroupName,
  folioLocationName,
  folioProductName,
  folioProductShortOrFullName,
  folioStringArray,
} from './folioFields.js'
import type { Queryable } from './sequences.js'

export function placeholders(count: number, startIndex = 1): string {
  return Array.from({ length: count }, (_, i) => `$${startIndex + i}`).join(', ')
}

export function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) return value
  return new Date().toISOString()
}

export function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : null
}

/**
 * Single source of truth for summarizing a fulfillment line's scoped quantity/tonnage across
 * `queryCustomerBusinessOrders` (canvas batch cards) and `queryCustomerBusinessLineageOptions` (batch selector):
 * - Sums all selected allocations when every allocation has a finite value.
 * - Falls back to the fulfillment line's whole-line value ONLY when `allowLineFallback` is true
 *   (zero out-of-scope hidden allocations on this line and no peer allocations in the chosen direction excluded).
 * - Never leaks hidden customers' tonnage and never silently coerces `null` to `0`.
 */
export function sumScopedLineField(
  values: ReadonlyArray<number | null>,
  lineFallback: number | null,
  options: { allowLineFallback: boolean; round?: boolean },
): number | null {
  if (values.length === 0) {
    return options.allowLineFallback ? lineFallback : null
  }
  let total = 0
  let hasMissing = false
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) {
      hasMissing = true
      break
    }
    total += value
  }
  if (!hasMissing) {
    return options.round ? round3(total) : total
  }
  return options.allowLineFallback ? lineFallback : null
}

export function computeScopedLineTonnage(input: {
  visibleSaleTons: ReadonlyArray<number | null>
  visiblePurchaseTons: ReadonlyArray<number | null>
  hasHiddenAllocation: boolean
  lineFallbackTon: number | null
}): number | null {
  const chosen = input.visibleSaleTons.length > 0 ? input.visibleSaleTons : input.visiblePurchaseTons
  return sumScopedLineField(chosen, input.lineFallbackTon, {
    allowLineFallback: !input.hasHiddenAllocation,
    round: true,
  })
}

export function isScopeEmpty(scope: CustomerBusinessScope): boolean {
  if (scope.mode === 'customer_groups') return scope.allowedFolioGroupIds.length === 0
  if (scope.mode === 'owners') return scope.visibleOwnerAuthUserIds.length === 0
  return false
}

export function normalizeCustomerKey(raw: string | null | undefined): string {
  const trimmed = raw?.trim() || ''
  if (!trimmed || trimmed === ALL_CUSTOMERS_KEY || trimmed === '__all_customers__') return ALL_CUSTOMERS_KEY
  if (trimmed === STOCKPILE_PURCHASE_BUCKET_KEY || trimmed === PENDING_ATTRIBUTION_BUCKET_KEY) {
    return trimmed
  }
  if (trimmed.startsWith('group:') || trimmed.startsWith('entity:')) return trimmed
  return `group:${trimmed}`
}

/**
 * Validates whether an explicit `customerKey` parameter is permitted under `scope` (and optional loaded graph).
 * Prevents cross-group IDOR where an actor supplies a visible contractId with an unauthorized `customerKey=group:other`.
 */
export function isCustomerKeyAllowedByScope(
  rawCustomerKey: string | null | undefined,
  scope: CustomerBusinessScope,
  graph?: LoadedCoreGraph,
): boolean {
  if (isScopeEmpty(scope)) return false
  const trimmed = rawCustomerKey?.trim() || ''
  if (!trimmed) return true
  const norm = normalizeCustomerKey(trimmed)
  if (
    norm === ALL_CUSTOMERS_KEY ||
    norm === STOCKPILE_PURCHASE_BUCKET_KEY ||
    norm === PENDING_ATTRIBUTION_BUCKET_KEY
  ) {
    return true
  }
  if (scope.mode === 'all') return true

  if (scope.mode === 'customer_groups') {
    const allowed = new Set(scope.allowedFolioGroupIds)
    if (norm.startsWith('group:')) {
      return allowed.has(norm.slice('group:'.length))
    }
    if (norm.startsWith('entity:')) {
      if (!graph) return true
      const eid = norm.slice('entity:'.length)
      const ent = graph.catalog.entitiesById.get(eid)
      if (ent && ent.groupIds.some((gid) => allowed.has(gid))) return true
      return (graph.contractsByCustomerKey.get(norm)?.length ?? 0) > 0
    }
    return false
  }

  if (scope.mode === 'owners') {
    if (!graph) return true
    if ((graph.contractsByCustomerKey.get(norm)?.length ?? 0) > 0) return true
    return (graph.dealIdsByCustomerKey.get(norm)?.size ?? 0) > 0
  }

  return false
}

export interface BindingMaps {
  richerGroupToFolioGroup: Map<string, string>
  folioGroupToRicherGroup: Map<string, string>
  richerPartyToFolioEntity: Map<string, string>
  richerProductToFolioProduct: Map<string, string>
}

export interface CatalogMaps {
  groupsById: Map<string, { id: string; code: string | null; name: string }>
  entitiesById: Map<string, { id: string; code: string | null; name: string; shortName: string; groupIds: string[] }>
  productsById: Map<string, { id: string; code: string | null; name: string; packageUnit: string; unitWeightKg: number | null }>
  locationsById: Map<string, { id: string; code: string | null; name: string }>
}

export interface SupplyLinkDetail {
  id: string
  purchaseContractId: string | null
  purchaseContractProductId: string | null
  salesContractId: string
  salesContractProductId: string | null
  productId: string
  deliveryMode: 'port_warehouse' | 'direct_ship'
  targetWarehouseFolioId: string | null
  costSourceMode: 'contract_tier' | 'warehouse_pool_mwac'
  plannedQuantity: number | null
  plannedUnit: string | null
  note: string | null
}

export interface FulfilledPairStats {
  ton: number | null
  unambiguous: boolean
  lineCount: number
}

export interface ContractProductMeta {
  id: string
  contractId: string
  productId: string
  tierIndex: number
  tierLabel: string | null
}

export interface DealMeta {
  id: string
  code: string
  name: string
  tradeType: string | null
  richerCustomerGroupId: string | null
  folioCustomerGroupId: string | null
  customerGroupName: string | null
  ownerAuthUserId: string
  ownerDisplayName: string
  status: 'draft' | 'active' | 'closed'
  createdAt: string
}

export interface EnrichedContract {
  folioContractId: string
  legalContractId: string | null
  code: string
  title: string
  contractNumber: string
  contractKind: 'sale' | 'purchase' | 'transport' | 'tripartite' | 'other'
  documentNature: 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
  addendumMode: 'incremental' | 'override' | null
  parentContractId: string | null
  status: 'active' | 'archived'
  rawCustomerGroupId: string | null
  dealId: string | null
  ownerAuthUserId: string | null
  ownEntityIds: string[]
  ownEntityNames: string[]
  counterpartyEntityIds: string[]
  counterpartyEntityNames: string[]
  productIds: string[]
  productNames: string[]
  lines: ContractLinePricingInput[]
  currency: string | null
  taxBasis: string | null
  taxRate: string | number | null
  totalAmount: string | number | null
  headerQuantity: string | number | null
  headerQuantityUnit: string | null
  headerPricingMode: string | null
  headerUnitPrice: string | number | null
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedTon: number | null
  tonMissingReason: string | null
  isFrameworkUnlimited: boolean
  taxInclusiveAmountFen: bigint | null
  totalTaxInclusiveAmount: string | null
  amountMissingReason: string | null
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  createdAt: string
  version: number
  /** Resolved primary customer attribution for sales/purchase contracts */
  resolvedCustomerKey: string
  resolvedCustomerGroupId: string | null
  resolvedCustomerGroupName: string | null
  /** For purchase contracts: linked sale contract IDs within visible scope (verified evidence only) */
  linkedSaleFolioIds: Set<string>
}

export interface LoadedCoreGraph {
  bindings: BindingMaps
  catalog: CatalogMaps
  dealsById: Map<string, DealMeta>
  contracts: EnrichedContract[]
  contractsByFolioId: Map<string, EnrichedContract>
  contractsByLegalId: Map<string, EnrichedContract>
  /** In-request indexes over scope-filtered visible contracts (O(D+C) lookup) */
  contractIndexByFolioId: Map<string, number>
  contractsByDealId: Map<string, EnrichedContract[]>
  ungroupedContracts: EnrichedContract[]
  contractsByCustomerKey: Map<string, EnrichedContract[]>
  salesByCustomerKey: Map<string, EnrichedContract[]>
  purchasesByCustomerKey: Map<string, EnrichedContract[]>
  purchasesByDealId: Map<string, EnrichedContract[]>
  purchasesByLinkedSaleId: Map<string, EnrichedContract[]>
  dealIdsByCustomerKey: Map<string, Set<string>>
  contractProductMetaById: Map<string, ContractProductMeta>
  /** Customer keys derived per deal (a deal may touch >1 customer if mixed sales contracts) */
  dealCustomerKeys: Map<string, Set<string>>
  /** Primary customer key for each deal (or stockpile/pending bucket) */
  dealPrimaryBucket: Map<string, string>
  /** Direct verified supply links from purchase folioContractId -> sale folioContractId[] */
  supplyLinksByPurchase: Map<string, Set<string>>
  supplyLinksBySale: Map<string, Set<string>>
  /** Detailed active folio.contract_supply_links records touching loaded contracts */
  supplyLinkDetails: SupplyLinkDetail[]
  /** Explicit public.contract_links pairs (purchaseFolioId -> Set<saleFolioId>) */
  contractLinkPairs: Map<string, Set<string>>
  /** Verified fulfilled co-allocations / co-executions (purchaseFolioId -> Map<saleFolioId, FulfilledPairStats>) */
  fulfilledPairsByPurchase: Map<string, Map<string, FulfilledPairStats>>
  /** Visible order counts & fulfillment stats per folio contract */
  fulfillmentByFolioContractId: Map<
    string,
    {
      pendingPickupBoxQty: number
      inTransitBoxQty: number
      receivedBoxQty: number
      pendingPickupTon: number
      inTransitTon: number
      receivedTon: number
      orderIds: Set<string>
      lineIds: Set<string>
      execIds: Set<string>
      financeStatus: PanoramaContractFinanceMicroStatus | null
    }
  >
  /** Cost IDs grouped by folioContractId and by dealId (strictly deduplicated) */
  costIdsByFolioContractId: Map<string, Set<string>>
  costIdsByDealId: Map<string, Set<string>>
  dealOnlyCostIdsByDealId: Map<string, Set<string>>
  hasOtherCostRefsByDealId: Map<string, boolean>
  hasExecRefsByDealId: Map<string, boolean>
  hasFulfillmentLoaded: boolean
}

async function loadBindingMaps(pool: Queryable): Promise<BindingMaps> {
  const richerGroupToFolioGroup = new Map<string, string>()
  const folioGroupToRicherGroup = new Map<string, string>()
  const richerPartyToFolioEntity = new Map<string, string>()
  const richerProductToFolioProduct = new Map<string, string>()

  if (await safeCoreTableExists(pool, 'public', 'folio_source_bindings')) {
    const res = await pool.query<
      QueryResultRow & { source_table: string; source_id: string; folio_record_id: string }
    >(
      `SELECT source_table, source_id, folio_record_id
       FROM public.folio_source_bindings
       WHERE source_table IN ('customer_groups', 'parties', 'products')`,
    )
    for (const r of res.rows) {
      const src = String(r.source_id)
      const fid = String(r.folio_record_id)
      if (r.source_table === 'customer_groups') {
        richerGroupToFolioGroup.set(src, fid)
        folioGroupToRicherGroup.set(fid, src)
      } else if (r.source_table === 'parties') {
        richerPartyToFolioEntity.set(src, fid)
      } else if (r.source_table === 'products') {
        richerProductToFolioProduct.set(src, fid)
      }
    }
  }

  return {
    richerGroupToFolioGroup,
    folioGroupToRicherGroup,
    richerPartyToFolioEntity,
    richerProductToFolioProduct,
  }
}

async function loadCatalogMaps(pool: Queryable): Promise<CatalogMaps> {
  const groupsById = new Map<string, { id: string; code: string | null; name: string }>()
  const entitiesById = new Map<
    string,
    { id: string; code: string | null; name: string; shortName: string; groupIds: string[] }
  >()
  const productsById = new Map<
    string,
    { id: string; code: string | null; name: string; packageUnit: string; unitWeightKg: number | null }
  >()
  const locationsById = new Map<string, { id: string; code: string | null; name: string }>()

  if (await safeCoreTableExists(pool, 'folio', 'records')) {
    const res = await pool.query<
      QueryResultRow & {
        id: string
        kind: string
        code: string | null
        fields: Record<string, unknown> | null
      }
    >(
      `SELECT id, kind, code, fields
       FROM folio.records
       WHERE kind IN ('groups', 'entities', 'products', 'locations')`,
    )
    for (const r of res.rows) {
      const fields = (r.fields ?? {}) as Record<string, unknown>
      if (r.kind === 'groups') {
        const name = folioGroupName(fields) || r.code || r.id
        groupsById.set(String(r.id), { id: String(r.id), code: r.code ? String(r.code) : null, name })
      } else if (r.kind === 'entities') {
        const name = folioEntityName(fields) || r.code || r.id
        const shortName = folioEntityShortName(fields) || name
        const groupIds = folioStringArray(fields['所属集团'])
        entitiesById.set(String(r.id), {
          id: String(r.id),
          code: r.code ? String(r.code) : null,
          name,
          shortName,
          groupIds,
        })
      } else if (r.kind === 'products') {
        const name = folioProductShortOrFullName(fields) || folioProductName(fields) || r.code || r.id
        const packageUnit = extractProductPackageUnitFromFields(fields) || '箱'
        const unitWeightKg = extractProductUnitWeightKgFromFields(fields)
        productsById.set(String(r.id), {
          id: String(r.id),
          code: r.code ? String(r.code) : null,
          name,
          packageUnit,
          unitWeightKg,
        })
      } else if (r.kind === 'locations') {
        const name = folioLocationName(fields) || r.code || r.id
        locationsById.set(String(r.id), { id: String(r.id), code: r.code ? String(r.code) : null, name })
      }
    }
  }

  return { groupsById, entitiesById, productsById, locationsById }
}

function mapGroupToFolioId(
  rawGroupId: string | null | undefined,
  bindings: BindingMaps,
): string | null {
  const trimmed = rawGroupId?.trim()
  if (!trimmed) return null
  return bindings.richerGroupToFolioGroup.get(trimmed) ?? trimmed
}

function mergeFinanceMicroStatus(
  prev: PanoramaContractFinanceMicroStatus | null,
  next: PanoramaContractFinanceMicroStatus,
): PanoramaContractFinanceMicroStatus {
  if (!prev) return next
  const recRank = { unreconciled: 0, reconciling: 1, reconciled: 2 }
  const invRank = { uninvoiced: 0, partially_invoiced: 1, invoiced: 2 }
  const setRank = { unsettled: 0, partially_settled: 1, settled: 2 }
  return {
    reconciliationStatus:
      recRank[next.reconciliationStatus] > recRank[prev.reconciliationStatus]
        ? next.reconciliationStatus
        : prev.reconciliationStatus,
    invoiceStatus:
      invRank[next.invoiceStatus] > invRank[prev.invoiceStatus]
        ? next.invoiceStatus
        : prev.invoiceStatus,
    settlementStatus:
      setRank[next.settlementStatus] > setRank[prev.settlementStatus]
        ? next.settlementStatus
        : prev.settlementStatus,
    isLocked: prev.isLocked || next.isLocked,
  }
}

export interface LoadScopedGraphHints {
  anchorContractId?: string | null
  anchorDealId?: string | null
  anchorBatchId?: string | null
  targetCustomerKey?: string | null
  skipFulfillmentAndCosts?: boolean
  skipCosts?: boolean
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>()

function pushToMapList<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) {
    list.push(value)
  } else {
    map.set(key, [value])
  }
}

function buildCustomerBusinessIndexes(
  visibleContracts: readonly EnrichedContract[],
  contractsByDealId: Map<string, EnrichedContract[]>,
  ungroupedContracts: EnrichedContract[],
  dealCustomerKeys: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const contractIndexByFolioId = new Map<string, number>()
  const contractsByCustomerKey = new Map<string, EnrichedContract[]>()
  const salesByCustomerKey = new Map<string, EnrichedContract[]>()
  const purchasesByCustomerKey = new Map<string, EnrichedContract[]>()
  const purchasesByDealId = new Map<string, EnrichedContract[]>()
  const purchasesByLinkedSaleId = new Map<string, EnrichedContract[]>()

  for (let index = 0; index < visibleContracts.length; index++) {
    const c = visibleContracts[index]!
    contractIndexByFolioId.set(c.folioContractId, index)
    pushToMapList(contractsByCustomerKey, c.resolvedCustomerKey, c)
    if (c.contractKind === 'sale') {
      pushToMapList(salesByCustomerKey, c.resolvedCustomerKey, c)
    } else if (c.contractKind === 'purchase') {
      pushToMapList(purchasesByCustomerKey, c.resolvedCustomerKey, c)
      if (c.dealId !== null) {
        pushToMapList(purchasesByDealId, c.dealId, c)
      }
      for (const sid of c.linkedSaleFolioIds) {
        pushToMapList(purchasesByLinkedSaleId, sid, c)
      }
    }
  }

  const dealIdsByCustomerKey = new Map<string, Set<string>>()
  for (const [did, keys] of dealCustomerKeys.entries()) {
    for (const k of keys) {
      let set = dealIdsByCustomerKey.get(k)
      if (!set) {
        set = new Set<string>()
        dealIdsByCustomerKey.set(k, set)
      }
      set.add(did)
    }
  }

  return {
    contractIndexByFolioId,
    contractsByDealId,
    ungroupedContracts,
    contractsByCustomerKey,
    salesByCustomerKey,
    purchasesByCustomerKey,
    purchasesByDealId,
    purchasesByLinkedSaleId,
    dealIdsByCustomerKey,
  }
}

export function collectCustomerPurchases(
  graph: LoadedCoreGraph,
  customerKey: string,
  customerDealIds: ReadonlySet<string>,
  sales: readonly EnrichedContract[],
): EnrichedContract[] {
  const matchedByFolioId = new Map<string, EnrichedContract>()
  for (const p of graph.purchasesByCustomerKey.get(customerKey) ?? []) {
    matchedByFolioId.set(p.folioContractId, p)
  }
  for (const did of customerDealIds) {
    for (const p of graph.purchasesByDealId.get(did) ?? []) {
      matchedByFolioId.set(p.folioContractId, p)
    }
  }
  for (const s of sales) {
    for (const p of graph.purchasesByLinkedSaleId.get(s.folioContractId) ?? []) {
      matchedByFolioId.set(p.folioContractId, p)
    }
  }
  const matched = [...matchedByFolioId.values()]
  matched.sort(
    (a, b) =>
      (graph.contractIndexByFolioId.get(a.folioContractId) ?? 0) -
      (graph.contractIndexByFolioId.get(b.folioContractId) ?? 0),
  )
  return matched
}

export async function loadScopedGraph(
  pool: Queryable,
  scope: CustomerBusinessScope,
  statusFilter: CustomerBusinessStatusFilter,
  hints: LoadScopedGraphHints = {},
): Promise<LoadedCoreGraph> {
  const emptyGraph: LoadedCoreGraph = {
    bindings: {
      richerGroupToFolioGroup: new Map(),
      folioGroupToRicherGroup: new Map(),
      richerPartyToFolioEntity: new Map(),
      richerProductToFolioProduct: new Map(),
    },
    catalog: {
      groupsById: new Map(),
      entitiesById: new Map(),
      productsById: new Map(),
      locationsById: new Map(),
    },
    dealsById: new Map(),
    contracts: [],
    contractsByFolioId: new Map(),
    contractsByLegalId: new Map(),
    contractIndexByFolioId: new Map(),
    contractsByDealId: new Map(),
    ungroupedContracts: [],
    contractsByCustomerKey: new Map(),
    salesByCustomerKey: new Map(),
    purchasesByCustomerKey: new Map(),
    purchasesByDealId: new Map(),
    purchasesByLinkedSaleId: new Map(),
    dealIdsByCustomerKey: new Map(),
    contractProductMetaById: new Map(),
    dealCustomerKeys: new Map(),
    dealPrimaryBucket: new Map(),
    supplyLinksByPurchase: new Map(),
    supplyLinksBySale: new Map(),
    supplyLinkDetails: [],
    contractLinkPairs: new Map(),
    fulfilledPairsByPurchase: new Map(),
    fulfillmentByFolioContractId: new Map(),
    costIdsByFolioContractId: new Map(),
    costIdsByDealId: new Map(),
    dealOnlyCostIdsByDealId: new Map(),
    hasOtherCostRefsByDealId: new Map(),
    hasExecRefsByDealId: new Map(),
    hasFulfillmentLoaded: false,
  }

  if (isScopeEmpty(scope)) return emptyGraph
  // Reject unauthorized customerKey early before loading any catalog/folio metadata
  if (!isCustomerKeyAllowedByScope(hints.targetCustomerKey, scope)) return emptyGraph

  const hasFolioContracts = await safeCoreTableExists(pool, 'folio', 'contracts')
  if (!hasFolioContracts) return emptyGraph

  const [
    bindings,
    catalog,
    hasTradeDeals,
    hasLegalContracts,
    hasContractLines,
    hasCustomerGroups,
    hasParties,
    hasOwnEntities,
    hasSupplyLinks,
    hasContractLinks,
    hasFolioContractProducts,
    hasFolioContractParties,
    hasPactaAllocations,
    hasPactaLines,
    hasPactaBatches,
    hasPactaProjections,
    hasExecutions,
    hasOtherCosts,
    hasOtherCostContracts,
    hasOtherCostOrderAllocs,
    hasPactaProfiles,
    hasRicherProfiles,
    hasRecordChanges,
  ] = await Promise.all([
    loadBindingMaps(pool),
    loadCatalogMaps(pool),
    safeCoreTableExists(pool, 'public', 'trade_deals'),
    safeCoreTableExists(pool, 'public', 'legal_contracts'),
    safeCoreTableExists(pool, 'public', 'contract_lines'),
    safeCoreTableExists(pool, 'public', 'customer_groups'),
    safeCoreTableExists(pool, 'public', 'parties'),
    safeCoreTableExists(pool, 'public', 'own_entities'),
    safeCoreTableExists(pool, 'folio', 'contract_supply_links'),
    safeCoreTableExists(pool, 'public', 'contract_links'),
    safeCoreTableExists(pool, 'folio', 'contract_products'),
    safeCoreTableExists(pool, 'folio', 'contract_parties'),
    safeCoreTableExists(pool, 'pacta', 'contract_allocations'),
    safeCoreTableExists(pool, 'pacta', 'fulfillment_lines'),
    safeCoreTableExists(pool, 'pacta', 'dispatch_batches'),
    safeCoreTableExists(pool, 'pacta', 'order_finance_status_projections'),
    safeCoreTableExists(pool, 'public', 'executions'),
    safeCoreTableExists(pool, 'public', 'other_cost_items'),
    safeCoreTableExists(pool, 'public', 'other_cost_contracts'),
    safeCoreTableExists(pool, 'public', 'other_cost_order_allocations'),
    safeCoreTableExists(pool, 'pacta', 'user_profiles'),
    safeCoreTableExists(pool, 'public', 'richer_profiles'),
    safeCoreTableExists(pool, 'folio', 'record_changes'),
  ])

  const ownerNameMap = new Map<string, string>()
  if (hasPactaProfiles && hasRicherProfiles) {
    const r = await pool.query<QueryResultRow & { prio: number; auth_user_id: string; display_name: string }>(
      `SELECT 1 AS prio, auth_user_id, display_name FROM pacta.user_profiles
       UNION ALL
       SELECT 2 AS prio, auth_user_id, display_name FROM public.richer_profiles`,
    )
    for (const row of r.rows) {
      if (Number(row.prio) === 1 && row.auth_user_id && row.display_name?.trim()) {
        ownerNameMap.set(String(row.auth_user_id), row.display_name.trim())
      }
    }
    for (const row of r.rows) {
      if (Number(row.prio) === 2 && row.auth_user_id && row.display_name?.trim() && !ownerNameMap.has(String(row.auth_user_id))) {
        ownerNameMap.set(String(row.auth_user_id), row.display_name.trim())
      }
    }
  } else if (hasPactaProfiles) {
    const r = await pool.query<QueryResultRow & { auth_user_id: string; display_name: string }>(
      `SELECT auth_user_id, display_name FROM pacta.user_profiles`,
    )
    for (const row of r.rows) {
      if (row.auth_user_id && row.display_name?.trim()) ownerNameMap.set(String(row.auth_user_id), row.display_name.trim())
    }
  } else if (hasRicherProfiles) {
    const r = await pool.query<QueryResultRow & { auth_user_id: string; display_name: string }>(
      `SELECT auth_user_id, display_name FROM public.richer_profiles`,
    )
    for (const row of r.rows) {
      if (row.auth_user_id && row.display_name?.trim()) ownerNameMap.set(String(row.auth_user_id), row.display_name.trim())
    }
  }

  // Load Richer customer_groups, parties, and own_entities fallback dictionaries in one round-trip
  const richerGroupNameById = new Map<string, string>()
  const partyNameById = new Map<string, { name: string; customerGroupId: string | null }>()
  const ownEntityNameById = new Map<string, string>()
  const dictUnions: string[] = []
  if (hasCustomerGroups) {
    dictUnions.push(`SELECT 'cg'::text AS src, id, name, NULL::text AS extra FROM public.customer_groups`)
  }
  if (hasParties) {
    dictUnions.push(`SELECT 'party'::text AS src, id, name, customer_group_id AS extra FROM public.parties`)
  }
  if (hasOwnEntities) {
    const oeCols = await safeCoreTableColumns(pool, 'public', 'own_entities')
    const extraCol = oeCols.has('short_name') ? 'short_name AS extra' : 'NULL::text AS extra'
    dictUnions.push(`SELECT 'own'::text AS src, id, name, ${extraCol} FROM public.own_entities`)
  }
  if (dictUnions.length > 0) {
    const r = await pool.query<QueryResultRow & { src: string; id: string; name: string; extra: string | null }>(
      dictUnions.join(' UNION ALL '),
    )
    for (const row of r.rows) {
      if (row.src === 'cg') {
        richerGroupNameById.set(String(row.id), String(row.name))
      } else if (row.src === 'party') {
        partyNameById.set(String(row.id), {
          name: String(row.name),
          customerGroupId: row.extra ? String(row.extra) : null,
        })
      } else if (row.src === 'own') {
        ownEntityNameById.set(String(row.id), (row.extra ? String(row.extra).trim() : '') || String(row.name))
      }
    }
  }

  const statusClause =
    statusFilter === 'active'
      ? `status = 'active'`
      : statusFilter === 'archived'
        ? `status = 'archived'`
        : `status IN ('active', 'archived')`

  // Bounded SQL pushdown: resolve narrow deal/contract ID sets whenever querying a drawer anchor,
  // a restricted scope (customer_groups / owners), or a single concrete customer workspace.
  let restrictedDealIds: Set<string> | null = null
  let restrictedFolioIds: Set<string> | null = null

  if (hints.anchorContractId) {
    restrictedDealIds = new Set<string>()
    restrictedFolioIds = new Set<string>()
    const rawAnchorId = hints.anchorContractId
    const directFc = await pool.query<QueryResultRow & { id: string; parent_contract_id: string | null }>(
      `SELECT id, parent_contract_id FROM folio.contracts WHERE id = $1 AND ${statusClause}`,
      [rawAnchorId],
    )
    let anchorFolioId: string | null = directFc.rows[0] ? String(directFc.rows[0].id) : null
    if (directFc.rows[0]?.parent_contract_id) {
      restrictedFolioIds.add(String(directFc.rows[0].parent_contract_id))
    }
    if (!anchorFolioId && hasLegalContracts) {
      const lcMatch = await pool.query<QueryResultRow & { folio_contract_id: string | null }>(
        `SELECT folio_contract_id FROM public.legal_contracts WHERE id = $1 AND folio_contract_id IS NOT NULL`,
        [rawAnchorId],
      )
      if (lcMatch.rows[0]?.folio_contract_id) {
        anchorFolioId = String(lcMatch.rows[0].folio_contract_id)
      }
    }
    if (!anchorFolioId) {
      return { ...emptyGraph, bindings, catalog }
    }
    restrictedFolioIds.add(anchorFolioId)
    if (hasLegalContracts) {
      const lcRes = await pool.query<QueryResultRow & { id: string; deal_id: string | null }>(
        `SELECT id, deal_id FROM public.legal_contracts WHERE folio_contract_id = $1`,
        [anchorFolioId],
      )
      for (const r of lcRes.rows) {
        if (r.deal_id) restrictedDealIds.add(String(r.deal_id))
      }
      if (restrictedDealIds.size > 0) {
        const dArr = [...restrictedDealIds]
        const sibRes = await pool.query<QueryResultRow & { folio_contract_id: string | null }>(
          `SELECT folio_contract_id FROM public.legal_contracts WHERE deal_id IN (${placeholders(dArr.length)}) AND folio_contract_id IS NOT NULL`,
          dArr,
        )
        for (const r of sibRes.rows) {
          if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
        }
      }
      if (hasContractLinks && lcRes.rows.length > 0) {
        const lid = String(lcRes.rows[0]!.id)
        const clRes = await pool.query<QueryResultRow & { sale_contract_id: string; purchase_contract_id: string }>(
          `SELECT sale_contract_id, purchase_contract_id FROM public.contract_links WHERE purchase_contract_id = $1 OR sale_contract_id = $1`,
          [lid],
        )
        const linkedLids = [...new Set(clRes.rows.flatMap((r) => [String(r.sale_contract_id), String(r.purchase_contract_id)]))]
        if (linkedLids.length > 0) {
          const lFolioRes = await pool.query<QueryResultRow & { folio_contract_id: string | null }>(
            `SELECT folio_contract_id FROM public.legal_contracts WHERE id IN (${placeholders(linkedLids.length)}) AND folio_contract_id IS NOT NULL`,
            linkedLids,
          )
          for (const r of lFolioRes.rows) {
            if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
          }
        }
      }
    }
    if (hasSupplyLinks) {
      const slRes = await pool.query<QueryResultRow & { sales_contract_id: string | null; purchase_contract_id: string | null }>(
        `SELECT sales_contract_id, purchase_contract_id FROM folio.contract_supply_links WHERE status = 'active' AND (purchase_contract_id = $1 OR sales_contract_id = $1)`,
        [anchorFolioId],
      )
      for (const r of slRes.rows) {
        if (r.sales_contract_id) restrictedFolioIds.add(String(r.sales_contract_id))
        if (r.purchase_contract_id) restrictedFolioIds.add(String(r.purchase_contract_id))
      }
    }
    if (hasPactaAllocations) {
      const peerAllocRes = await pool.query<QueryResultRow & { folio_contract_id: string }>(
        `SELECT DISTINCT ca2.folio_contract_id
         FROM pacta.contract_allocations ca1
         JOIN pacta.contract_allocations ca2 ON ca2.fulfillment_line_id = ca1.fulfillment_line_id
         WHERE ca1.folio_contract_id = $1
           AND ca1.allocation_status <> 'cancelled'
           AND ca2.allocation_status <> 'cancelled'`,
        [anchorFolioId],
      )
      for (const r of peerAllocRes.rows) {
        if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
      }
    }
  } else if (hints.anchorDealId && hints.anchorDealId !== UNGROUPED_SUB_BUSINESS_ID) {
    restrictedDealIds = new Set<string>([hints.anchorDealId])
    restrictedFolioIds = new Set<string>()
    if (hasLegalContracts) {
      const lcRes = await pool.query<QueryResultRow & { id: string; folio_contract_id: string | null }>(
        `SELECT id, folio_contract_id FROM public.legal_contracts WHERE deal_id = $1`,
        [hints.anchorDealId],
      )
      const dealLegalIds: string[] = []
      for (const r of lcRes.rows) {
        dealLegalIds.push(String(r.id))
        if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
      }
      if (hasContractLinks && dealLegalIds.length > 0) {
        const ph = placeholders(dealLegalIds.length)
        const clRes = await pool.query<QueryResultRow & { sale_contract_id: string; purchase_contract_id: string }>(
          `SELECT sale_contract_id, purchase_contract_id FROM public.contract_links WHERE purchase_contract_id IN (${ph}) OR sale_contract_id IN (${ph})`,
          dealLegalIds,
        )
        const linkedLids = [...new Set(clRes.rows.flatMap((r) => [String(r.sale_contract_id), String(r.purchase_contract_id)]))]
        if (linkedLids.length > 0) {
          const lFolioRes = await pool.query<QueryResultRow & { folio_contract_id: string | null }>(
            `SELECT folio_contract_id FROM public.legal_contracts WHERE id IN (${placeholders(linkedLids.length)}) AND folio_contract_id IS NOT NULL`,
            linkedLids,
          )
          for (const r of lFolioRes.rows) {
            if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
          }
        }
      }
    }
    if (hasSupplyLinks && restrictedFolioIds.size > 0) {
      const fArr = [...restrictedFolioIds]
      const ph = placeholders(fArr.length)
      const slRes = await pool.query<QueryResultRow & { sales_contract_id: string | null; purchase_contract_id: string | null }>(
        `SELECT sales_contract_id, purchase_contract_id FROM folio.contract_supply_links WHERE status = 'active' AND (purchase_contract_id IN (${ph}) OR sales_contract_id IN (${ph}))`,
        fArr,
      )
      for (const r of slRes.rows) {
        if (r.sales_contract_id) restrictedFolioIds.add(String(r.sales_contract_id))
        if (r.purchase_contract_id) restrictedFolioIds.add(String(r.purchase_contract_id))
      }
    }
    if (hasPactaAllocations && restrictedFolioIds.size > 0) {
      const fArr = [...restrictedFolioIds]
      const peerAllocRes = await pool.query<QueryResultRow & { folio_contract_id: string }>(
        `SELECT DISTINCT ca2.folio_contract_id
         FROM pacta.contract_allocations ca1
         JOIN pacta.contract_allocations ca2 ON ca2.fulfillment_line_id = ca1.fulfillment_line_id
         WHERE ca1.folio_contract_id IN (${placeholders(fArr.length)})
           AND ca1.allocation_status <> 'cancelled'
           AND ca2.allocation_status <> 'cancelled'`,
        fArr,
      )
      for (const r of peerAllocRes.rows) {
        if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
      }
    }
  } else if (hints.anchorBatchId) {
    restrictedDealIds = new Set<string>()
    restrictedFolioIds = new Set<string>()
    if (hasPactaAllocations && hasPactaLines && hasPactaBatches) {
      const dbColsCheck = await safeCoreTableColumns(pool, 'pacta', 'dispatch_batches')
      const hasDbDeleted = dbColsCheck.has('deleted_at')
      const batchAllocRes = await pool.query<QueryResultRow & { folio_contract_id: string }>(
        `SELECT DISTINCT ca.folio_contract_id
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE db.id = $1
           AND ca.allocation_status <> 'cancelled'
           AND db.fulfillment_status <> 'cancelled'
           ${hasDbDeleted ? 'AND db.deleted_at IS NULL' : ''}`,
        [hints.anchorBatchId],
      )
      for (const r of batchAllocRes.rows) {
        if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
      }
    }
    if (restrictedFolioIds.size === 0) {
      return { ...emptyGraph, bindings, catalog }
    }
  } else {
    const normCustKey = hints.targetCustomerKey ? normalizeCustomerKey(hints.targetCustomerKey) : null
    const singleGroupId = normCustKey?.startsWith('group:') ? normCustKey.slice('group:'.length) : null
    const singleEntityId = normCustKey?.startsWith('entity:') ? normCustKey.slice('entity:'.length) : null

    if (scope.mode === 'customer_groups' || singleGroupId || singleEntityId) {
      const targetGroupIds = new Set<string>()
      const targetEntityIds = new Set<string>()
      if (singleGroupId) {
        if (scope.mode === 'customer_groups' && !scope.allowedFolioGroupIds.includes(singleGroupId)) {
          return { ...emptyGraph, bindings, catalog }
        }
        targetGroupIds.add(singleGroupId)
      } else if (singleEntityId) {
        targetEntityIds.add(singleEntityId)
        const ent = catalog.entitiesById.get(singleEntityId)
        for (const gid of ent?.groupIds ?? []) targetGroupIds.add(gid)
      } else if (scope.mode === 'customer_groups') {
        for (const gid of scope.allowedFolioGroupIds) targetGroupIds.add(gid)
      }

      for (const [eid, ent] of catalog.entitiesById.entries()) {
        if (ent.groupIds.some((gid) => targetGroupIds.has(gid))) targetEntityIds.add(eid)
      }

      const targetRicherGroupIds = new Set<string>()
      for (const fgid of targetGroupIds) {
        targetRicherGroupIds.add(fgid)
        const rgid = bindings.folioGroupToRicherGroup.get(fgid)
        if (rgid) targetRicherGroupIds.add(rgid)
      }

      const targetRicherPartyIds = new Set<string>()
      for (const [pid, eid] of bindings.richerPartyToFolioEntity.entries()) {
        if (targetEntityIds.has(eid)) targetRicherPartyIds.add(pid)
      }
      if (hasParties && targetRicherGroupIds.size > 0) {
        const rgArr = [...targetRicherGroupIds]
        const pRes = await pool.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.parties WHERE customer_group_id IN (${placeholders(rgArr.length)})`,
          rgArr,
        )
        for (const r of pRes.rows) targetRicherPartyIds.add(String(r.id))
      }

      restrictedDealIds = new Set<string>()
      restrictedFolioIds = new Set<string>()

      if (hasTradeDeals && targetRicherGroupIds.size > 0) {
        const dealColsCheck = await safeCoreTableColumns(pool, 'public', 'trade_deals')
        if (dealColsCheck.has('customer_group_id')) {
          const rgArr = [...targetRicherGroupIds]
          const dRes = await pool.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.trade_deals WHERE customer_group_id IN (${placeholders(rgArr.length)})`,
            rgArr,
          )
          for (const r of dRes.rows) restrictedDealIds.add(String(r.id))
        }
      }
      if (targetGroupIds.size > 0) {
        const gArr = [...targetGroupIds]
        const cRes = await pool.query<QueryResultRow & { id: string }>(
          `SELECT id FROM folio.contracts WHERE ${statusClause} AND customer_group_id IN (${placeholders(gArr.length)})`,
          gArr,
        )
        for (const r of cRes.rows) restrictedFolioIds.add(String(r.id))
      }
      if (hasFolioContractParties && targetEntityIds.size > 0) {
        const eArr = [...targetEntityIds]
        const cpRes = await pool.query<QueryResultRow & { contract_id: string }>(
          `SELECT DISTINCT contract_id FROM folio.contract_parties WHERE entity_id IN (${placeholders(eArr.length)})`,
          eArr,
        )
        for (const r of cpRes.rows) restrictedFolioIds.add(String(r.contract_id))
      }
      if (hasLegalContracts && (restrictedDealIds.size > 0 || targetRicherPartyIds.size > 0)) {
        const lcConds: string[] = []
        const lcParams: unknown[] = []
        if (restrictedDealIds.size > 0) {
          const arr = [...restrictedDealIds]
          const start = lcParams.length + 1
          lcParams.push(...arr)
          lcConds.push(`deal_id IN (${placeholders(arr.length, start)})`)
        }
        if (targetRicherPartyIds.size > 0) {
          const arr = [...targetRicherPartyIds]
          const start = lcParams.length + 1
          lcParams.push(...arr)
          lcConds.push(`party_id IN (${placeholders(arr.length, start)})`)
        }
        const lcRes = await pool.query<QueryResultRow & { folio_contract_id: string | null; deal_id: string | null }>(
          `SELECT folio_contract_id, deal_id FROM public.legal_contracts WHERE ${lcConds.join(' OR ')}`,
          lcParams,
        )
        for (const r of lcRes.rows) {
          if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
          if (r.deal_id) restrictedDealIds.add(String(r.deal_id))
        }
      }
      // Pull deal IDs for seed contracts + 1-hop paired purchase contracts on the same deal or supply link
      if (hasLegalContracts && restrictedFolioIds.size > 0) {
        const fArr = [...restrictedFolioIds]
        const lcSeed = await pool.query<QueryResultRow & { id: string; deal_id: string | null }>(
          `SELECT id, deal_id FROM public.legal_contracts WHERE folio_contract_id IN (${placeholders(fArr.length)})`,
          fArr,
        )
        const seedLegalIds: string[] = []
        for (const r of lcSeed.rows) {
          seedLegalIds.push(String(r.id))
          if (r.deal_id) restrictedDealIds.add(String(r.deal_id))
        }
        if (restrictedDealIds.size > 0) {
          const dArr = [...restrictedDealIds]
          const sibRes = await pool.query<QueryResultRow & { folio_contract_id: string | null }>(
            `SELECT folio_contract_id FROM public.legal_contracts WHERE deal_id IN (${placeholders(dArr.length)}) AND folio_contract_id IS NOT NULL`,
            dArr,
          )
          for (const r of sibRes.rows) {
            if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
          }
        }
        if (hasContractLinks && seedLegalIds.length > 0) {
          const ph = placeholders(seedLegalIds.length)
          const clRes = await pool.query<QueryResultRow & { purchase_contract_id: string; sale_contract_id: string }>(
            `SELECT purchase_contract_id, sale_contract_id FROM public.contract_links WHERE sale_contract_id IN (${ph}) OR purchase_contract_id IN (${ph})`,
            seedLegalIds,
          )
          const linkedLids = [...new Set(clRes.rows.flatMap((r) => [String(r.purchase_contract_id), String(r.sale_contract_id)]))]
          if (linkedLids.length > 0) {
            const lfRes = await pool.query<QueryResultRow & { folio_contract_id: string | null }>(
              `SELECT folio_contract_id FROM public.legal_contracts WHERE id IN (${placeholders(linkedLids.length)}) AND folio_contract_id IS NOT NULL`,
              linkedLids,
            )
            for (const r of lfRes.rows) {
              if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
            }
          }
        }
      }
      if (hasSupplyLinks && restrictedFolioIds.size > 0) {
        const fArr = [...restrictedFolioIds]
        const ph = placeholders(fArr.length)
        const slRes = await pool.query<QueryResultRow & { purchase_contract_id: string | null; sales_contract_id: string | null }>(
          `SELECT purchase_contract_id, sales_contract_id FROM folio.contract_supply_links WHERE status = 'active' AND (sales_contract_id IN (${ph}) OR purchase_contract_id IN (${ph}))`,
          fArr,
        )
        for (const r of slRes.rows) {
          if (r.purchase_contract_id) restrictedFolioIds.add(String(r.purchase_contract_id))
          if (r.sales_contract_id) restrictedFolioIds.add(String(r.sales_contract_id))
        }
      }
    } else if (scope.mode === 'owners') {
      restrictedDealIds = new Set<string>()
      restrictedFolioIds = new Set<string>()
      const ownerIds = [...scope.visibleOwnerAuthUserIds]
      if (hasTradeDeals && ownerIds.length > 0) {
        const dealColsCheck = await safeCoreTableColumns(pool, 'public', 'trade_deals')
        if (dealColsCheck.has('owner_auth_user_id')) {
          const dRes = await pool.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.trade_deals WHERE owner_auth_user_id IN (${placeholders(ownerIds.length)})`,
            ownerIds,
          )
          for (const r of dRes.rows) restrictedDealIds.add(String(r.id))
        }
      }
      if (hasRecordChanges && ownerIds.length > 0) {
        const rcRes = await pool.query<QueryResultRow & { record_id: string }>(
          `SELECT DISTINCT record_id FROM folio.record_changes WHERE kind = 'contracts' AND action = 'created' AND actor_auth_user_id IN (${placeholders(ownerIds.length)})`,
          ownerIds,
        )
        for (const r of rcRes.rows) restrictedFolioIds.add(String(r.record_id))
      }
      if (hasLegalContracts && (restrictedDealIds.size > 0 || ownerIds.length > 0)) {
        const lcColsCheck = await safeCoreTableColumns(pool, 'public', 'legal_contracts')
        const lcConds: string[] = []
        const lcParams: unknown[] = []
        if (restrictedDealIds.size > 0) {
          const arr = [...restrictedDealIds]
          const start = lcParams.length + 1
          lcParams.push(...arr)
          lcConds.push(`deal_id IN (${placeholders(arr.length, start)})`)
        }
        if (lcColsCheck.has('owner_auth_user_id') && ownerIds.length > 0) {
          const start = lcParams.length + 1
          lcParams.push(...ownerIds)
          lcConds.push(`owner_auth_user_id IN (${placeholders(ownerIds.length, start)})`)
        }
        if (lcConds.length > 0) {
          const lcRes = await pool.query<QueryResultRow & { id: string; folio_contract_id: string | null; deal_id: string | null }>(
            `SELECT id, folio_contract_id, deal_id FROM public.legal_contracts WHERE ${lcConds.join(' OR ')}`,
            lcParams,
          )
          const seedLegalIds: string[] = []
          for (const r of lcRes.rows) {
            seedLegalIds.push(String(r.id))
            if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
            if (r.deal_id) restrictedDealIds.add(String(r.deal_id))
          }
          if (hasContractLinks && seedLegalIds.length > 0) {
            const ph = placeholders(seedLegalIds.length)
            const clRes = await pool.query<QueryResultRow & { purchase_contract_id: string; sale_contract_id: string }>(
              `SELECT purchase_contract_id, sale_contract_id FROM public.contract_links WHERE sale_contract_id IN (${ph}) OR purchase_contract_id IN (${ph})`,
              seedLegalIds,
            )
            const linkedLids = [...new Set(clRes.rows.flatMap((r) => [String(r.purchase_contract_id), String(r.sale_contract_id)]))]
            if (linkedLids.length > 0) {
              const lfRes = await pool.query<QueryResultRow & { folio_contract_id: string | null }>(
                `SELECT folio_contract_id FROM public.legal_contracts WHERE id IN (${placeholders(linkedLids.length)}) AND folio_contract_id IS NOT NULL`,
                linkedLids,
              )
              for (const r of lfRes.rows) {
                if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
              }
            }
          }
        }
      }
      if (hasSupplyLinks && restrictedFolioIds.size > 0) {
        const fArr = [...restrictedFolioIds]
        const ph = placeholders(fArr.length)
        const slRes = await pool.query<QueryResultRow & { purchase_contract_id: string | null; sales_contract_id: string | null }>(
          `SELECT purchase_contract_id, sales_contract_id FROM folio.contract_supply_links WHERE status = 'active' AND (sales_contract_id IN (${ph}) OR purchase_contract_id IN (${ph}))`,
          fArr,
        )
        for (const r of slRes.rows) {
          if (r.purchase_contract_id) restrictedFolioIds.add(String(r.purchase_contract_id))
          if (r.sales_contract_id) restrictedFolioIds.add(String(r.sales_contract_id))
        }
      }
    }
  }

  // 1-hop expansion for bounded graphs: include co-allocated contracts on the same fulfillment_line
  // and parent/child addendums (all candidates still undergo strict scope visibility pruning below).
  if (restrictedFolioIds !== null && restrictedFolioIds.size > 0) {
    const seedArr = [...restrictedFolioIds]
    const folioColsCheck = await safeCoreTableColumns(pool, 'folio', 'contracts')
    if (folioColsCheck.has('parent_contract_id')) {
      const famRes = await pool.query<QueryResultRow & { id: string; parent_contract_id: string | null }>(
        `SELECT id, parent_contract_id FROM folio.contracts
         WHERE ${statusClause}
           AND (parent_contract_id IN (${placeholders(seedArr.length)}) OR id IN (${placeholders(seedArr.length)}))`,
        seedArr,
      )
      for (const r of famRes.rows) {
        restrictedFolioIds.add(String(r.id))
        if (r.parent_contract_id) restrictedFolioIds.add(String(r.parent_contract_id))
      }
    }
    if (hasPactaAllocations && hasPactaLines && hasPactaBatches) {
      const fArr = [...restrictedFolioIds]
      const dbColsCheck = await safeCoreTableColumns(pool, 'pacta', 'dispatch_batches')
      const hasDbDeleted = dbColsCheck.has('deleted_at')
      const lineRes = await pool.query<QueryResultRow & { fulfillment_line_id: string }>(
        `SELECT DISTINCT ca.fulfillment_line_id
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE ca.folio_contract_id IN (${placeholders(fArr.length)})
           AND ca.allocation_status <> 'cancelled'
           AND db.fulfillment_status <> 'cancelled'
           ${hasDbDeleted ? 'AND db.deleted_at IS NULL' : ''}`,
        fArr,
      )
      const lineIds = lineRes.rows.map((r) => String(r.fulfillment_line_id))
      if (lineIds.length > 0) {
        const peerRes = await pool.query<QueryResultRow & { folio_contract_id: string }>(
          `SELECT DISTINCT folio_contract_id
           FROM pacta.contract_allocations
           WHERE fulfillment_line_id IN (${placeholders(lineIds.length)})
             AND allocation_status <> 'cancelled'`,
          lineIds,
        )
        for (const r of peerRes.rows) {
          if (r.folio_contract_id) restrictedFolioIds.add(String(r.folio_contract_id))
        }
      }
    }
    if (hasLegalContracts && restrictedDealIds !== null) {
      const fArr = [...restrictedFolioIds]
      const dealRes = await pool.query<QueryResultRow & { deal_id: string | null }>(
        `SELECT DISTINCT deal_id FROM public.legal_contracts
         WHERE folio_contract_id IN (${placeholders(fArr.length)}) AND deal_id IS NOT NULL`,
        fArr,
      )
      for (const r of dealRes.rows) {
        if (r.deal_id) restrictedDealIds.add(String(r.deal_id))
      }
    }
  }

  // Load bounded deals
  const dealsById = new Map<string, DealMeta>()
  if (hasTradeDeals && (restrictedDealIds === null || restrictedDealIds.size > 0)) {
    const dealCols = await safeCoreTableColumns(pool, 'public', 'trade_deals')
    const dealIdArr = restrictedDealIds ? [...restrictedDealIds] : null
    const r = await pool.query<QueryResultRow>(
      `SELECT id, code,
              ${dealCols.has('name') ? 'name' : 'NULL::text AS name'},
              ${dealCols.has('trade_type') ? 'trade_type' : 'NULL::text AS trade_type'},
              ${dealCols.has('customer_group_id') ? 'customer_group_id' : 'NULL::text AS customer_group_id'},
              ${dealCols.has('owner_auth_user_id') ? 'owner_auth_user_id' : `'system'::text AS owner_auth_user_id`},
              status,
              ${dealCols.has('created_at') ? 'created_at' : 'now() AS created_at'}
       FROM public.trade_deals
       ${dealIdArr ? `WHERE id IN (${placeholders(dealIdArr.length)})` : ''}
       ORDER BY created_at DESC, code DESC`,
      dealIdArr ?? [],
    )
    for (const row of r.rows) {
      const richerGid = row.customer_group_id ? String(row.customer_group_id) : null
      const folioGid = mapGroupToFolioId(richerGid, bindings)
      const groupName =
        (folioGid ? catalog.groupsById.get(folioGid)?.name : null) ??
        (richerGid ? richerGroupNameById.get(richerGid) : null) ??
        null
      const ownerId = row.owner_auth_user_id ? String(row.owner_auth_user_id) : 'system'
      dealsById.set(String(row.id), {
        id: String(row.id),
        code: String(row.code),
        name: (row.name ? String(row.name).trim() : '') || String(row.code),
        tradeType: row.trade_type ? String(row.trade_type).trim() || null : null,
        richerCustomerGroupId: richerGid,
        folioCustomerGroupId: folioGid,
        customerGroupName: groupName,
        ownerAuthUserId: ownerId,
        ownerDisplayName: ownerNameMap.get(ownerId) ?? ownerId,
        status: (row.status === 'closed' ? 'closed' : row.status === 'draft' ? 'draft' : 'active'),
        createdAt: toIso(row.created_at),
      })
    }
  }

  // Load bounded folio.contracts filtered by status (avoiding pg-mem deleted_at index pitfall!)
  const folioCols = await safeCoreTableColumns(pool, 'folio', 'contracts')
  const folioIdArr = restrictedFolioIds ? [...restrictedFolioIds] : null
  const folioContractsRes =
    folioIdArr !== null && folioIdArr.length === 0
      ? { rows: [] as QueryResultRow[] }
      : await pool.query<QueryResultRow>(
          `SELECT id, code, title, contract_kind, document_nature, customer_group_id,
                  ${folioCols.has('parent_contract_id') ? 'parent_contract_id' : 'NULL::text AS parent_contract_id'},
                  ${folioCols.has('addendum_mode') ? 'addendum_mode' : 'NULL::text AS addendum_mode'},
                  ${folioCols.has('signed_date') ? 'signed_date' : 'NULL::date AS signed_date'},
                  ${folioCols.has('effective_date') ? 'effective_date' : 'NULL::date AS effective_date'},
                  ${folioCols.has('expiry_date') ? 'expiry_date' : 'NULL::date AS expiry_date'},
                  ${folioCols.has('currency') ? 'currency' : 'NULL::text AS currency'},
                  ${folioCols.has('total_amount') ? 'total_amount' : 'NULL::numeric AS total_amount'},
                  ${folioCols.has('tax_basis') ? 'tax_basis' : 'NULL::text AS tax_basis'},
                  status,
                  ${folioCols.has('version') ? 'version' : '1 AS version'},
                  created_at
           FROM folio.contracts
           WHERE ${statusClause}
             ${folioIdArr ? `AND id IN (${placeholders(folioIdArr.length)})` : ''}
           ORDER BY created_at DESC, code DESC`,
          folioIdArr ?? [],
        )

  const folioContractIds = folioContractsRes.rows.map((r) => String(r.id))
  if (folioContractIds.length === 0 && dealsById.size === 0) {
    return { ...emptyGraph, bindings, catalog }
  }

  // Load legal_contracts bound to folio_contracts
  const legalByFolioId = new Map<string, QueryResultRow>()
  const legalById = new Map<string, QueryResultRow>()
  if (hasLegalContracts && folioContractIds.length > 0) {
    const lcCols = await safeCoreTableColumns(pool, 'public', 'legal_contracts')
    const lcRes = await pool.query<QueryResultRow>(
      `SELECT id, deal_id, direction, contract_number, title, status, folio_contract_id,
              ${lcCols.has('party_id') ? 'party_id' : 'NULL::text AS party_id'},
              ${lcCols.has('own_entity_id') ? 'own_entity_id' : 'NULL::text AS own_entity_id'},
              ${lcCols.has('owner_auth_user_id') ? 'owner_auth_user_id' : 'NULL::text AS owner_auth_user_id'},
              ${lcCols.has('currency') ? 'currency' : 'NULL::text AS currency'},
              ${lcCols.has('quantity') ? 'quantity' : 'NULL::numeric AS quantity'},
              ${lcCols.has('quantity_unit') ? 'quantity_unit' : 'NULL::text AS quantity_unit'},
              ${lcCols.has('pricing_mode') ? 'pricing_mode' : 'NULL::text AS pricing_mode'},
              ${lcCols.has('unit_price') ? 'unit_price' : 'NULL::numeric AS unit_price'},
              ${lcCols.has('total_amount') ? 'total_amount' : 'NULL::numeric AS total_amount'},
              ${lcCols.has('tax_basis') ? 'tax_basis' : 'NULL::text AS tax_basis'},
              ${lcCols.has('tax_rate') ? 'tax_rate' : 'NULL::numeric AS tax_rate'}
       FROM public.legal_contracts
       WHERE folio_contract_id IN (${placeholders(folioContractIds.length)})`,
      folioContractIds,
    )
    for (const row of lcRes.rows) {
      if (row.folio_contract_id) legalByFolioId.set(String(row.folio_contract_id), row)
      legalById.set(String(row.id), row)
    }
  }

  // Load folio.contract_parties
  const partiesByFolioContract = new Map<string, { ownIds: string[]; counterpartyIds: string[] }>()
  if (hasFolioContractParties && folioContractIds.length > 0) {
    const res = await pool.query<
      QueryResultRow & { contract_id: string; entity_id: string; party_side: string }
    >(
      `SELECT contract_id, entity_id, party_side
       FROM folio.contract_parties
       WHERE contract_id IN (${placeholders(folioContractIds.length)})
       ORDER BY sort_order ASC, id ASC`,
      folioContractIds,
    )
    for (const r of res.rows) {
      const cid = String(r.contract_id)
      const entry = partiesByFolioContract.get(cid) ?? { ownIds: [], counterpartyIds: [] }
      if (r.party_side === 'own') entry.ownIds.push(String(r.entity_id))
      else entry.counterpartyIds.push(String(r.entity_id))
      partiesByFolioContract.set(cid, entry)
    }
  }

  // Load folio.contract_products (quotas & pricing, preserving exact row ID & tier label for tier matching)
  const productsByFolioContract = new Map<string, ContractLinePricingInput[]>()
  const contractProductMetaById = new Map<string, ContractProductMeta>()
  if (hasFolioContractProducts && folioContractIds.length > 0) {
    const cpCols = await safeCoreTableColumns(pool, 'folio', 'contract_products')
    const res = await pool.query<QueryResultRow>(
      `SELECT ${cpCols.has('id') ? 'id' : 'NULL::text AS id'}, contract_id, product_id,
              ${cpCols.has('tier_index') ? 'tier_index' : '0 AS tier_index'},
              ${cpCols.has('tier_label') ? 'tier_label' : 'NULL::text AS tier_label'},
              ${cpCols.has('agreed_quantity') ? 'agreed_quantity' : 'NULL::numeric AS agreed_quantity'},
              ${cpCols.has('agreed_unit') ? 'agreed_unit' : 'NULL::text AS agreed_unit'},
              ${cpCols.has('unit_weight_kg') ? 'unit_weight_kg' : 'NULL::numeric AS unit_weight_kg'},
              ${cpCols.has('agreed_qty_ton') ? 'agreed_qty_ton' : 'NULL::numeric AS agreed_qty_ton'},
              ${cpCols.has('pricing_mode') ? 'pricing_mode' : `'unit_price'::text AS pricing_mode`},
              ${cpCols.has('unit_price') ? 'unit_price' : 'NULL::numeric AS unit_price'},
              ${cpCols.has('line_total_amount') ? 'line_total_amount' : 'NULL::numeric AS line_total_amount'},
              ${cpCols.has('tax_basis') ? 'tax_basis' : 'NULL::text AS tax_basis'},
              ${cpCols.has('tax_rate') ? 'tax_rate' : 'NULL::numeric AS tax_rate'}
       FROM folio.contract_products
       WHERE contract_id IN (${placeholders(folioContractIds.length)})
       ORDER BY sort_order ASC, tier_index ASC, product_id ASC`,
      folioContractIds,
    )
    for (const r of res.rows) {
      const cid = String(r.contract_id)
      const pid = String(r.product_id)
      const cpid = r.id ? String(r.id) : null
      if (cpid) {
        contractProductMetaById.set(cpid, {
          id: cpid,
          contractId: cid,
          productId: pid,
          tierIndex: Number(r.tier_index ?? 0),
          tierLabel: r.tier_label ? String(r.tier_label).trim() || null : null,
        })
      }
      const masterProd = catalog.productsById.get(pid)
      const list = productsByFolioContract.get(cid) ?? []
      list.push({
        contractProductId: cpid,
        contractLineId: null,
        productId: pid,
        agreedQuantity: r.agreed_quantity,
        agreedUnit: r.agreed_unit ? String(r.agreed_unit) : null,
        unitWeightKg: r.unit_weight_kg,
        agreedQtyTon: r.agreed_qty_ton,
        pricingMode: r.pricing_mode ? String(r.pricing_mode) : 'unit_price',
        unitPrice: r.unit_price,
        lineTotalAmount: r.line_total_amount,
        taxBasis: r.tax_basis ? String(r.tax_basis) : null,
        taxRate: r.tax_rate,
        productMasterUnitWeightKg: masterProd?.unitWeightKg ?? null,
      })
      productsByFolioContract.set(cid, list)
    }
  }

  // Fallback contract_lines from Richer when folio.contract_products has no lines for a legal_contract
  // (also attach contractLineId to matching folio.contract_products lines via folio_contract_product_id)
  const legalIds = [...legalById.keys()]
  if (hasContractLines && legalIds.length > 0) {
    const clCols = await safeCoreTableColumns(pool, 'public', 'contract_lines')
    const clRes = await pool.query<QueryResultRow>(
      `SELECT id, contract_id, product_id, quantity, quantity_unit, unit_weight_kg,
              ${clCols.has('folio_contract_product_id') ? 'folio_contract_product_id' : 'NULL::text AS folio_contract_product_id'},
              pricing_mode, unit_price, total_amount, tax_basis, tax_rate
       FROM public.contract_lines
       WHERE contract_id IN (${placeholders(legalIds.length)})
       ORDER BY sort_order ASC, created_at ASC`,
      legalIds,
    )
    const byLegal = new Map<string, ContractLinePricingInput[]>()
    for (const r of clRes.rows) {
      const lid = String(r.contract_id)
      const rawPid = String(r.product_id)
      const folioPid = bindings.richerProductToFolioProduct.get(rawPid) ?? rawPid
      const masterProd = catalog.productsById.get(folioPid)
      const list = byLegal.get(lid) ?? []
      list.push({
        contractProductId: r.folio_contract_product_id ? String(r.folio_contract_product_id) : null,
        contractLineId: r.id ? String(r.id) : null,
        productId: folioPid,
        agreedQuantity: r.quantity,
        agreedUnit: r.quantity_unit ? String(r.quantity_unit) : null,
        unitWeightKg: r.unit_weight_kg,
        agreedQtyTon: null,
        pricingMode: r.pricing_mode ? String(r.pricing_mode) : 'unit_price',
        unitPrice: r.unit_price,
        lineTotalAmount: r.total_amount,
        taxBasis: r.tax_basis ? String(r.tax_basis) : null,
        taxRate: r.tax_rate,
        productMasterUnitWeightKg: masterProd?.unitWeightKg ?? null,
      })
      byLegal.set(lid, list)
    }
    for (const [lid, lines] of byLegal.entries()) {
      const lc = legalById.get(lid)
      const fid = lc?.folio_contract_id ? String(lc.folio_contract_id) : null
      if (!fid) continue
      const existing = productsByFolioContract.get(fid)
      if (!existing || existing.length === 0) {
        productsByFolioContract.set(fid, lines)
      } else {
        for (const cl of lines) {
          if (cl.contractProductId && cl.contractLineId) {
            const matched = existing.find((e) => e.contractProductId === cl.contractProductId)
            if (matched && !matched.contractLineId) matched.contractLineId = cl.contractLineId
          }
        }
      }
    }
  }

  // Load record_changes creators for owners-scope visibility on newly created folio contracts
  const createdByOwnerContractIds = new Set<string>()
  if (scope.mode === 'owners' && hasRecordChanges && scope.visibleOwnerAuthUserIds.length > 0 && folioContractIds.length > 0) {
    const ownerIds = [...scope.visibleOwnerAuthUserIds]
    const r = await pool.query<QueryResultRow & { record_id: string }>(
      `SELECT DISTINCT record_id
       FROM folio.record_changes
       WHERE kind = 'contracts' AND action = 'created'
         AND actor_auth_user_id IN (${placeholders(ownerIds.length)})`,
      ownerIds,
    )
    for (const row of r.rows) createdByOwnerContractIds.add(String(row.record_id))
  }

  // Load supply links (folio.contract_supply_links with full reservation details + public.contract_links)
  const supplyLinksByPurchase = new Map<string, Set<string>>()
  const supplyLinksBySale = new Map<string, Set<string>>()
  const supplyLinkDetails: SupplyLinkDetail[] = []
  const contractLinkPairs = new Map<string, Set<string>>()
  const addSupplyEdge = (purchaseFolioId: string, saleFolioId: string) => {
    if (!purchaseFolioId || !saleFolioId) return
    const pSet = supplyLinksByPurchase.get(purchaseFolioId) ?? new Set<string>()
    pSet.add(saleFolioId)
    supplyLinksByPurchase.set(purchaseFolioId, pSet)
    const sSet = supplyLinksBySale.get(saleFolioId) ?? new Set<string>()
    sSet.add(purchaseFolioId)
    supplyLinksBySale.set(saleFolioId, sSet)
  }

  if (hasSupplyLinks && folioContractIds.length > 0) {
    const slCols = await safeCoreTableColumns(pool, 'folio', 'contract_supply_links')
    const fPh = placeholders(folioContractIds.length)
    const slRes = await pool.query<QueryResultRow>(
      `SELECT id, purchase_contract_id,
              ${slCols.has('purchase_contract_product_id') ? 'purchase_contract_product_id' : 'NULL::text AS purchase_contract_product_id'},
              sales_contract_id,
              ${slCols.has('sales_contract_product_id') ? 'sales_contract_product_id' : 'NULL::text AS sales_contract_product_id'},
              ${slCols.has('product_id') ? 'product_id' : 'NULL::text AS product_id'},
              ${slCols.has('delivery_mode') ? 'delivery_mode' : `'port_warehouse'::text AS delivery_mode`},
              ${slCols.has('target_warehouse_folio_id') ? 'target_warehouse_folio_id' : 'NULL::text AS target_warehouse_folio_id'},
              ${slCols.has('cost_source_mode') ? 'cost_source_mode' : `'contract_tier'::text AS cost_source_mode`},
              ${slCols.has('planned_quantity') ? 'planned_quantity' : 'NULL::numeric AS planned_quantity'},
              ${slCols.has('planned_unit') ? 'planned_unit' : 'NULL::text AS planned_unit'},
              ${slCols.has('note') ? 'note' : 'NULL::text AS note'}
       FROM folio.contract_supply_links
       WHERE status = 'active'
         AND (purchase_contract_id IN (${fPh}) OR sales_contract_id IN (${fPh}))`,
      folioContractIds,
    )
    for (const r of slRes.rows) {
      const pCid = r.purchase_contract_id ? String(r.purchase_contract_id) : null
      const sCid = r.sales_contract_id ? String(r.sales_contract_id) : null
      if (sCid) {
        supplyLinkDetails.push({
          id: String(r.id),
          purchaseContractId: pCid,
          purchaseContractProductId: r.purchase_contract_product_id ? String(r.purchase_contract_product_id) : null,
          salesContractId: sCid,
          salesContractProductId: r.sales_contract_product_id ? String(r.sales_contract_product_id) : null,
          productId: r.product_id ? String(r.product_id) : '',
          deliveryMode: r.delivery_mode === 'direct_ship' ? 'direct_ship' : 'port_warehouse',
          targetWarehouseFolioId: r.target_warehouse_folio_id ? String(r.target_warehouse_folio_id) : null,
          costSourceMode: r.cost_source_mode === 'warehouse_pool_mwac' ? 'warehouse_pool_mwac' : 'contract_tier',
          plannedQuantity: toNumberOrNull(r.planned_quantity),
          plannedUnit: r.planned_unit ? String(r.planned_unit).trim() || null : null,
          note: r.note ? String(r.note).trim() || null : null,
        })
      }
      if (pCid && sCid) {
        addSupplyEdge(pCid, sCid)
      }
    }
  }
  if (hasContractLinks && legalIds.length > 0) {
    const lPh = placeholders(legalIds.length)
    const clRes = await pool.query<
      QueryResultRow & { purchase_contract_id: string; sale_contract_id: string }
    >(
      `SELECT purchase_contract_id, sale_contract_id
       FROM public.contract_links
       WHERE purchase_contract_id IN (${lPh}) OR sale_contract_id IN (${lPh})`,
      legalIds,
    )
    for (const r of clRes.rows) {
      const pLc = legalById.get(String(r.purchase_contract_id))
      const sLc = legalById.get(String(r.sale_contract_id))
      if (pLc?.folio_contract_id && sLc?.folio_contract_id) {
        const pFid = String(pLc.folio_contract_id)
        const sFid = String(sLc.folio_contract_id)
        const pairSet = contractLinkPairs.get(pFid) ?? new Set<string>()
        pairSet.add(sFid)
        contractLinkPairs.set(pFid, pairSet)
        addSupplyEdge(pFid, sFid)
      }
    }
  }

  // Build preliminary enriched contracts (before scope filtering & deal customer projection)
  const allContracts: EnrichedContract[] = []
  const allByFolioId = new Map<string, EnrichedContract>()

  for (const fc of folioContractsRes.rows) {
    const fid = String(fc.id)
    const lc = legalByFolioId.get(fid)
    const dealId = lc?.deal_id ? String(lc.deal_id) : null
    const deal = dealId ? dealsById.get(dealId) ?? null : null
    const partyInfo = partiesByFolioContract.get(fid) ?? { ownIds: [], counterpartyIds: [] }
    const lines = productsByFolioContract.get(fid) ?? []

    const ownEntityNames = partyInfo.ownIds.length
      ? partyInfo.ownIds.map((id) => catalog.entitiesById.get(id)?.shortName || catalog.entitiesById.get(id)?.name || id)
      : lc?.own_entity_id && ownEntityNameById.has(String(lc.own_entity_id))
        ? [ownEntityNameById.get(String(lc.own_entity_id))!]
        : []

    const counterpartyEntityNames = partyInfo.counterpartyIds.length
      ? partyInfo.counterpartyIds.map((id) => catalog.entitiesById.get(id)?.name || id)
      : lc?.party_id && partyNameById.has(String(lc.party_id))
        ? [partyNameById.get(String(lc.party_id))!.name]
        : []

    const contractKind = (
      fc.contract_kind === 'sale' ||
      fc.contract_kind === 'purchase' ||
      fc.contract_kind === 'transport' ||
      fc.contract_kind === 'tripartite'
        ? fc.contract_kind
        : 'other'
    ) as EnrichedContract['contractKind']

    const documentNature = (
      fc.document_nature === 'framework' ||
      fc.document_nature === 'addendum' ||
      fc.document_nature === 'quotation' ||
      fc.document_nature === 'other'
        ? fc.document_nature
        : 'formal'
    ) as EnrichedContract['documentNature']

    const addendumMode =
      fc.addendum_mode === 'incremental' || fc.addendum_mode === 'override'
        ? (fc.addendum_mode as 'incremental' | 'override')
        : null

    const currency = (fc.currency ? String(fc.currency) : null) ?? (lc?.currency ? String(lc.currency) : null)
    const taxBasis = (fc.tax_basis ? String(fc.tax_basis) : null) ?? (lc?.tax_basis ? String(lc.tax_basis) : null)
    const taxRate = lc?.tax_rate ?? null
    const totalAmount = fc.total_amount ?? lc?.total_amount ?? null

    const valInput = {
      folioContractId: fid,
      contractKind,
      documentNature,
      addendumMode,
      parentContractId: fc.parent_contract_id ? String(fc.parent_contract_id) : null,
      currency,
      totalAmount,
      taxBasis,
      taxRate,
      headerQuantity: lc?.quantity ?? null,
      headerQuantityUnit: lc?.quantity_unit ? String(lc.quantity_unit) : null,
      headerPricingMode: lc?.pricing_mode ? String(lc.pricing_mode) : null,
      headerUnitPrice: lc?.unit_price ?? null,
      lines,
    }

    const tonRes = computeContractAgreedTon(valInput)
    const amtRes = computeContractTaxInclusiveAmountFen(valInput)

    // Resolve customer attribution strictly via Folio group ID / folio_source_bindings / counterparty entity
    let resolvedCustomerKey: string = PENDING_ATTRIBUTION_BUCKET_KEY
    let resolvedCustomerGroupId: string | null = null
    let resolvedCustomerGroupName: string | null = null

    if (contractKind === 'sale') {
      const candidateGroupIds = new Set<string>()
      const candidateStandaloneEntities = new Set<string>()

      if (fc.customer_group_id) {
        candidateGroupIds.add(String(fc.customer_group_id))
      }

      for (const eid of partyInfo.counterpartyIds) {
        const ent = catalog.entitiesById.get(eid)
        if (ent && ent.groupIds.length > 0) {
          for (const gid of ent.groupIds) candidateGroupIds.add(gid)
        } else {
          candidateStandaloneEntities.add(eid)
        }
      }

      if (candidateGroupIds.size === 0 && candidateStandaloneEntities.size === 0 && lc?.party_id) {
        const pId = String(lc.party_id)
        const mappedEnt = bindings.richerPartyToFolioEntity.get(pId)
        if (mappedEnt) {
          const ent = catalog.entitiesById.get(mappedEnt)
          if (ent && ent.groupIds.length > 0) {
            for (const gid of ent.groupIds) candidateGroupIds.add(gid)
          } else {
            candidateStandaloneEntities.add(mappedEnt)
          }
        } else {
          const partyInfoRow = partyNameById.get(pId)
          if (partyInfoRow?.customerGroupId) {
            const fgid = mapGroupToFolioId(partyInfoRow.customerGroupId, bindings)
            if (fgid) candidateGroupIds.add(fgid)
          }
        }
      }

      if (candidateGroupIds.size === 0 && candidateStandaloneEntities.size === 0 && deal?.folioCustomerGroupId) {
        candidateGroupIds.add(deal.folioCustomerGroupId)
      }

      if (candidateGroupIds.size === 1) {
        const gid = [...candidateGroupIds][0]!
        resolvedCustomerGroupId = gid
        resolvedCustomerGroupName = catalog.groupsById.get(gid)?.name ?? deal?.customerGroupName ?? null
        resolvedCustomerKey = `group:${gid}`
      } else if (candidateGroupIds.size > 1) {
        // Attribution conflict: multiple groups -> pending attribution bucket
        resolvedCustomerKey = PENDING_ATTRIBUTION_BUCKET_KEY
      } else if (candidateStandaloneEntities.size === 1) {
        const eid = [...candidateStandaloneEntities][0]!
        resolvedCustomerKey = `entity:${eid}`
      } else {
        resolvedCustomerKey = PENDING_ATTRIBUTION_BUCKET_KEY
      }
    } else if (contractKind === 'purchase') {
      // Purchase defaults to stockpile bucket unless bound to a customer deal or linked to customer sale contracts
      const directGroup = fc.customer_group_id ? String(fc.customer_group_id) : null
      resolvedCustomerGroupId = directGroup ?? deal?.folioCustomerGroupId ?? null
      resolvedCustomerGroupName = resolvedCustomerGroupId
        ? (catalog.groupsById.get(resolvedCustomerGroupId)?.name ?? deal?.customerGroupName ?? null)
        : null
      resolvedCustomerKey = resolvedCustomerGroupId
        ? `group:${resolvedCustomerGroupId}`
        : STOCKPILE_PURCHASE_BUCKET_KEY
    } else {
      resolvedCustomerKey = PENDING_ATTRIBUTION_BUCKET_KEY
    }

    const productIds = [...new Set(lines.map((l) => l.productId))]
    const productNames = productIds.map((pid) => catalog.productsById.get(pid)?.name ?? pid)

    const enriched: EnrichedContract = {
      folioContractId: fid,
      legalContractId: lc ? String(lc.id) : null,
      code: String(fc.code),
      title: (fc.title ? String(fc.title).trim() : '') || String(fc.code),
      contractNumber: (lc?.contract_number ? String(lc.contract_number).trim() : '') || String(fc.code),
      contractKind,
      documentNature,
      addendumMode,
      parentContractId: fc.parent_contract_id ? String(fc.parent_contract_id) : null,
      status: fc.status === 'archived' ? 'archived' : 'active',
      rawCustomerGroupId: fc.customer_group_id ? String(fc.customer_group_id) : null,
      dealId,
      ownerAuthUserId: lc?.owner_auth_user_id ? String(lc.owner_auth_user_id) : deal?.ownerAuthUserId ?? null,
      ownEntityIds: partyInfo.ownIds,
      ownEntityNames,
      counterpartyEntityIds: partyInfo.counterpartyIds,
      counterpartyEntityNames,
      productIds,
      productNames,
      lines,
      currency: amtRes.currency ?? currency,
      taxBasis,
      taxRate,
      totalAmount,
      headerQuantity: lc?.quantity ?? null,
      headerQuantityUnit: lc?.quantity_unit ? String(lc.quantity_unit) : null,
      headerPricingMode: lc?.pricing_mode ? String(lc.pricing_mode) : null,
      headerUnitPrice: lc?.unit_price ?? null,
      agreedQuantity: tonRes.agreedQuantity,
      agreedUnit: tonRes.agreedUnit,
      agreedTon: tonRes.agreedTon,
      tonMissingReason: tonRes.tonMissingReason,
      isFrameworkUnlimited: tonRes.isFrameworkUnlimited,
      taxInclusiveAmountFen: amtRes.amountFen,
      totalTaxInclusiveAmount: amtRes.amountText,
      amountMissingReason: amtRes.missingReason,
      signedDate: toDateOnly(fc.signed_date),
      effectiveDate: toDateOnly(fc.effective_date),
      expiryDate: toDateOnly(fc.expiry_date),
      createdAt: toIso(fc.created_at),
      version: Number(fc.version ?? 1),
      resolvedCustomerKey,
      resolvedCustomerGroupId,
      resolvedCustomerGroupName,
      linkedSaleFolioIds: new Set(supplyLinksByPurchase.get(fid) ?? []),
    }

    allContracts.push(enriched)
    allByFolioId.set(fid, enriched)
  }

  // Reconcile addendum attribution with its parent contract (if parent is present):
  // - Inherit parent's customer when addendum itself lacks customer info;
  // - Route conflicting parent/addendum customer attribution to pending attribution bucket.
  for (const c of allContracts) {
    if (c.contractKind !== 'sale' || c.documentNature !== 'addendum' || !c.parentContractId) continue
    const parent = allByFolioId.get(c.parentContractId)
    if (!parent) continue
    if (c.resolvedCustomerKey === PENDING_ATTRIBUTION_BUCKET_KEY && parent.resolvedCustomerKey !== PENDING_ATTRIBUTION_BUCKET_KEY) {
      c.resolvedCustomerKey = parent.resolvedCustomerKey
      c.resolvedCustomerGroupId = parent.resolvedCustomerGroupId
      c.resolvedCustomerGroupName = parent.resolvedCustomerGroupName
    } else if (
      c.resolvedCustomerKey !== PENDING_ATTRIBUTION_BUCKET_KEY &&
      parent.resolvedCustomerKey !== PENDING_ATTRIBUTION_BUCKET_KEY &&
      c.resolvedCustomerKey !== parent.resolvedCustomerKey
    ) {
      c.resolvedCustomerKey = PENDING_ATTRIBUTION_BUCKET_KEY
      c.resolvedCustomerGroupId = null
      c.resolvedCustomerGroupName = null
    }
  }

  // Scope filter contracts & deals
  const allowedGroupSet =
    scope.mode === 'customer_groups' ? new Set(scope.allowedFolioGroupIds) : null
  const visibleOwnerSet =
    scope.mode === 'owners' ? new Set(scope.visibleOwnerAuthUserIds) : null

  const isDealVisible = (deal: DealMeta, visibleContractsInDeal: boolean): boolean => {
    if (scope.mode === 'all') return true
    if (scope.mode === 'customer_groups') {
      if (deal.folioCustomerGroupId && allowedGroupSet!.has(deal.folioCustomerGroupId)) return true
      return visibleContractsInDeal
    }
    if (scope.mode === 'owners') {
      if (visibleOwnerSet!.has(deal.ownerAuthUserId)) return true
      return visibleContractsInDeal
    }
    return false
  }

  const isSaleOrOtherContractVisible = (c: EnrichedContract): boolean => {
    if (scope.mode === 'all') return true
    if (scope.mode === 'customer_groups') {
      // Strictly check the contract's OWN resolved customer group (never leak another group's sale contract just because its deal is visible!)
      if (c.resolvedCustomerGroupId) return allowedGroupSet!.has(c.resolvedCustomerGroupId)
      if (c.rawCustomerGroupId) return allowedGroupSet!.has(c.rawCustomerGroupId)
      return false
    }
    if (scope.mode === 'owners') {
      if (c.ownerAuthUserId) return visibleOwnerSet!.has(c.ownerAuthUserId) || createdByOwnerContractIds.has(c.folioContractId)
      const deal = c.dealId ? dealsById.get(c.dealId) : null
      if (deal && visibleOwnerSet!.has(deal.ownerAuthUserId)) return true
      if (createdByOwnerContractIds.has(c.folioContractId)) return true
      return false
    }
    return false
  }

  // First pass: identify visible sales/other contracts
  const visibleFolioIds = new Set<string>()
  const dealsWithVisibleContracts = new Set<string>()

  for (const c of allContracts) {
    if (c.contractKind !== 'purchase') {
      if (isSaleOrOtherContractVisible(c)) {
        visibleFolioIds.add(c.folioContractId)
        if (c.dealId) dealsWithVisibleContracts.add(c.dealId)
      }
    }
  }

  // Second pass: identify visible purchase contracts (direct scope OR same visible deal OR linked to visible sale contract)
  for (const c of allContracts) {
    if (c.contractKind !== 'purchase') continue
    if (scope.mode === 'all') {
      visibleFolioIds.add(c.folioContractId)
      if (c.dealId) dealsWithVisibleContracts.add(c.dealId)
      continue
    }
    const deal = c.dealId ? dealsById.get(c.dealId) : null
    if (scope.mode === 'customer_groups') {
      const directAllowed =
        (c.resolvedCustomerGroupId !== null && allowedGroupSet!.has(c.resolvedCustomerGroupId)) ||
        (c.rawCustomerGroupId !== null && allowedGroupSet!.has(c.rawCustomerGroupId)) ||
        (deal?.folioCustomerGroupId != null && allowedGroupSet!.has(deal.folioCustomerGroupId))
      const dealAllowed = Boolean(c.dealId && dealsWithVisibleContracts.has(c.dealId))
      const linkedSaleAllowed = [...c.linkedSaleFolioIds].some((sid) => visibleFolioIds.has(sid))
      if (directAllowed || dealAllowed || linkedSaleAllowed) {
        visibleFolioIds.add(c.folioContractId)
        if (c.dealId) dealsWithVisibleContracts.add(c.dealId)
      }
    } else if (scope.mode === 'owners') {
      const ownerAllowed =
        (deal && visibleOwnerSet!.has(deal.ownerAuthUserId)) ||
        (c.ownerAuthUserId && visibleOwnerSet!.has(c.ownerAuthUserId)) ||
        createdByOwnerContractIds.has(c.folioContractId)
      const dealAllowed = Boolean(c.dealId && dealsWithVisibleContracts.has(c.dealId))
      const linkedSaleAllowed = [...c.linkedSaleFolioIds].some((sid) => visibleFolioIds.has(sid))
      if (ownerAllowed || dealAllowed || linkedSaleAllowed) {
        visibleFolioIds.add(c.folioContractId)
        if (c.dealId) dealsWithVisibleContracts.add(c.dealId)
      }
    }
  }

  const visibleContracts = allContracts.filter((c) => visibleFolioIds.has(c.folioContractId))
  const contractsByFolioId = new Map<string, EnrichedContract>()
  const contractsByLegalId = new Map<string, EnrichedContract>()
  const contractsByDealId = new Map<string, EnrichedContract[]>()
  const ungroupedContracts: EnrichedContract[] = []

  for (const c of visibleContracts) {
    // Prune linkedSaleFolioIds to visible sales contracts only (prevent cross-group IDOR!)
    const prunedLinks = new Set<string>()
    for (const sid of c.linkedSaleFolioIds) {
      if (visibleFolioIds.has(sid)) prunedLinks.add(sid)
    }
    c.linkedSaleFolioIds = prunedLinks
    contractsByFolioId.set(c.folioContractId, c)
    if (c.legalContractId) contractsByLegalId.set(c.legalContractId, c)
    if (c.dealId) {
      pushToMapList(contractsByDealId, c.dealId, c)
    } else {
      ungroupedContracts.push(c)
    }
  }

  // Filter deals to visible set
  const visibleDealsById = new Map<string, DealMeta>()
  for (const [did, deal] of dealsById.entries()) {
    if (isDealVisible(deal, dealsWithVisibleContracts.has(did))) {
      visibleDealsById.set(did, deal)
    }
  }

  // Project customer attribution for deals:
  // 1) Explicit deal.folioCustomerGroupId -> group:<id>
  // 2) Sales contracts inside the deal -> project to each concrete customer key (if unique, primary = that customer)
  // 3) Pure purchase deals or empty deals without customerGroupId -> STOCKPILE_PURCHASE_BUCKET_KEY
  const dealCustomerKeys = new Map<string, Set<string>>()
  const dealPrimaryBucket = new Map<string, string>()

  for (const [did, deal] of visibleDealsById.entries()) {
    const dealContracts = contractsByDealId.get(did) ?? []
    const saleKeys = new Set<string>()
    for (const c of dealContracts) {
      if (c.contractKind === 'sale' && c.resolvedCustomerKey !== PENDING_ATTRIBUTION_BUCKET_KEY) {
        saleKeys.add(c.resolvedCustomerKey)
      }
    }
    const keys = new Set<string>(saleKeys)
    if (
      deal.folioCustomerGroupId &&
      (scope.mode !== 'customer_groups' || allowedGroupSet!.has(deal.folioCustomerGroupId))
    ) {
      keys.add(`group:${deal.folioCustomerGroupId}`)
    }
    dealCustomerKeys.set(did, keys)

    if (saleKeys.size === 1) {
      dealPrimaryBucket.set(did, [...saleKeys][0]!)
    } else if (saleKeys.size > 1) {
      // Multi-customer deal: sliced into each customer via dealCustomerKeys
      const dealGroupAllowed =
        deal.folioCustomerGroupId &&
        (scope.mode !== 'customer_groups' || allowedGroupSet!.has(deal.folioCustomerGroupId))
      dealPrimaryBucket.set(did, dealGroupAllowed ? `group:${deal.folioCustomerGroupId}` : [...saleKeys][0]!)
    } else if (
      deal.folioCustomerGroupId &&
      (scope.mode !== 'customer_groups' || allowedGroupSet!.has(deal.folioCustomerGroupId))
    ) {
      dealPrimaryBucket.set(did, `group:${deal.folioCustomerGroupId}`)
    } else if (dealContracts.some((c) => c.contractKind === 'sale' && c.resolvedCustomerKey === PENDING_ATTRIBUTION_BUCKET_KEY)) {
      dealPrimaryBucket.set(did, PENDING_ATTRIBUTION_BUCKET_KEY)
    } else {
      // Empty deal or pure purchase deal without customer -> stockpile bucket
      dealPrimaryBucket.set(did, STOCKPILE_PURCHASE_BUCKET_KEY)
    }
  }

  // Also refine purchase contract resolvedCustomerKey based on its deal or linked sale contracts
  for (const c of visibleContracts) {
    if (c.contractKind !== 'purchase') continue
    if (c.dealId && dealPrimaryBucket.has(c.dealId)) {
      const bucket = dealPrimaryBucket.get(c.dealId)!
      if (bucket !== STOCKPILE_PURCHASE_BUCKET_KEY && bucket !== PENDING_ATTRIBUTION_BUCKET_KEY) {
        c.resolvedCustomerKey = bucket
        continue
      }
    }
    if (c.linkedSaleFolioIds.size > 0) {
      const linkedCustomerKeys = new Set<string>()
      for (const sid of c.linkedSaleFolioIds) {
        const sale = contractsByFolioId.get(sid)
        if (sale && sale.resolvedCustomerKey !== PENDING_ATTRIBUTION_BUCKET_KEY) {
          linkedCustomerKeys.add(sale.resolvedCustomerKey)
        }
      }
      if (linkedCustomerKeys.size === 1) {
        c.resolvedCustomerKey = [...linkedCustomerKeys][0]!
        continue
      }
    }
    if (!c.resolvedCustomerGroupId) {
      c.resolvedCustomerKey = STOCKPILE_PURCHASE_BUCKET_KEY
    }
  }

  if (hints.skipFulfillmentAndCosts) {
    const indexes = buildCustomerBusinessIndexes(
      visibleContracts,
      contractsByDealId,
      ungroupedContracts,
      dealCustomerKeys,
    )
    return {
      bindings,
      catalog,
      dealsById: visibleDealsById,
      contracts: visibleContracts,
      contractsByFolioId,
      contractsByLegalId,
      ...indexes,
      contractProductMetaById,
      dealCustomerKeys,
      dealPrimaryBucket,
      supplyLinksByPurchase,
      supplyLinksBySale,
      supplyLinkDetails,
      contractLinkPairs,
      fulfilledPairsByPurchase: new Map(),
      fulfillmentByFolioContractId: new Map(),
      costIdsByFolioContractId: new Map(),
      costIdsByDealId: new Map(),
      dealOnlyCostIdsByDealId: new Map(),
      hasOtherCostRefsByDealId: new Map(),
      hasExecRefsByDealId: new Map(),
      hasFulfillmentLoaded: false,
    }
  }

  // Bounded batch query for fulfillment progress & order/cost counts for visible contracts only
  const visibleFolioIdList = visibleContracts.map((c) => c.folioContractId)
  const visibleLegalIdList = visibleContracts
    .map((c) => c.legalContractId)
    .filter((id): id is string => Boolean(id))
  const visibleDealIdList = [...visibleDealsById.keys()]

  const fulfillmentByFolioContractId = new Map<
    string,
    {
      pendingPickupBoxQty: number
      inTransitBoxQty: number
      receivedBoxQty: number
      pendingPickupTon: number
      inTransitTon: number
      receivedTon: number
      orderIds: Set<string>
      lineIds: Set<string>
      execIds: Set<string>
      financeStatus: PanoramaContractFinanceMicroStatus | null
    }
  >()
  const ensureFulfillment = (fid: string) => {
    let entry = fulfillmentByFolioContractId.get(fid)
    if (!entry) {
      entry = {
        pendingPickupBoxQty: 0,
        inTransitBoxQty: 0,
        receivedBoxQty: 0,
        pendingPickupTon: 0,
        inTransitTon: 0,
        receivedTon: 0,
        orderIds: new Set<string>(),
        lineIds: new Set<string>(),
        execIds: new Set<string>(),
        financeStatus: null,
      }
      fulfillmentByFolioContractId.set(fid, entry)
    }
    return entry
  }

  const lineIdToFolioContracts = new Map<string, Set<string>>()
  const allVisibleLineIds = new Set<string>()
  const fulfilledPairsByPurchase = new Map<string, Map<string, FulfilledPairStats>>()

  const recordFulfilledPair = (purchaseFolioId: string, saleFolioId: string, ton: number | null, unambiguous: boolean) => {
    let bySale = fulfilledPairsByPurchase.get(purchaseFolioId)
    if (!bySale) {
      bySale = new Map()
      fulfilledPairsByPurchase.set(purchaseFolioId, bySale)
    }
    const prev = bySale.get(saleFolioId)
    if (!prev) {
      bySale.set(saleFolioId, {
        ton: unambiguous && ton !== null ? round3(ton) : null,
        unambiguous,
        lineCount: 1,
      })
    } else {
      const nextUnambiguous = prev.unambiguous && unambiguous
      bySale.set(saleFolioId, {
        ton: nextUnambiguous && prev.ton !== null && ton !== null ? round3(prev.ton + ton) : null,
        unambiguous: nextUnambiguous,
        lineCount: prev.lineCount + 1,
      })
    }
  }

  if (hasPactaAllocations && hasPactaLines && hasPactaBatches && visibleFolioIdList.length > 0) {
    const [dbCols, caCols, flCols] = await Promise.all([
      safeCoreTableColumns(pool, 'pacta', 'dispatch_batches'),
      safeCoreTableColumns(pool, 'pacta', 'contract_allocations'),
      safeCoreTableColumns(pool, 'pacta', 'fulfillment_lines'),
    ])
    const hasDbDeleted = dbCols.has('deleted_at')
    const hasPairedAllocCol = caCols.has('paired_allocation_id')
    const hasFlReturnDisp = flCols.has('return_disposition')
    const allocRes = await pool.query<QueryResultRow>(
      `SELECT ca.id AS allocation_id, ca.folio_contract_id, ca.contract_direction, ca.fulfillment_line_id,
              ${hasPairedAllocCol ? 'ca.paired_allocation_id' : 'NULL::text AS paired_allocation_id'},
              ca.allocated_ordered_box_qty,
              ca.allocated_ordered_qty_ton, ca.allocated_pickup_box_qty, ca.allocated_pickup_qty_ton,
              ca.allocated_received_box_qty, ca.allocated_received_qty_ton,
              fl.pickup_status, fl.receipt_status,
              ${hasFlReturnDisp ? 'fl.return_disposition' : 'NULL::text AS return_disposition'}
       FROM pacta.contract_allocations ca
       JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
       JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
       WHERE ca.folio_contract_id IN (${placeholders(visibleFolioIdList.length)})
         AND ca.allocation_status <> 'cancelled'
         AND db.fulfillment_status <> 'cancelled'
         ${hasDbDeleted ? 'AND db.deleted_at IS NULL' : ''}`,
      visibleFolioIdList,
    )
    interface LineAllocEntry {
      allocationId: string
      fid: string
      pairedAllocationId: string | null
      ton: number | null
    }
    const lineAllocSides = new Map<string, { purchases: LineAllocEntry[]; sales: LineAllocEntry[] }>()
    for (const r of allocRes.rows) {
      const fid = String(r.folio_contract_id)
      const lineId = String(r.fulfillment_line_id)
      allVisibleLineIds.add(lineId)
      const lSet = lineIdToFolioContracts.get(lineId) ?? new Set<string>()
      lSet.add(fid)
      lineIdToFolioContracts.set(lineId, lSet)

      const entry = ensureFulfillment(fid)
      entry.orderIds.add(`line:${lineId}`)
      entry.lineIds.add(lineId)

      const orderedBox = Number(r.allocated_ordered_box_qty ?? 0)
      const orderedTon = toNumberOrNull(r.allocated_ordered_qty_ton) ?? 0
      const pickupBox = toNumberOrNull(r.allocated_pickup_box_qty) ?? orderedBox
      const pickupTon = toNumberOrNull(r.allocated_pickup_qty_ton) ?? orderedTon
      const receivedBox = toNumberOrNull(r.allocated_received_box_qty) ?? 0
      const receivedTon = toNumberOrNull(r.allocated_received_qty_ton) ?? 0
      const isPurchaseDamagedLoss =
        r.contract_direction === 'purchase' &&
        (r.receipt_status === 'partial_receipt' || r.return_disposition === 'damaged_loss')

      if (r.pickup_status === 'pending_pickup') {
        entry.pendingPickupBoxQty += orderedBox
        entry.pendingPickupTon = round3(entry.pendingPickupTon + orderedTon)
      } else if (r.receipt_status === 'pending_receipt') {
        entry.inTransitBoxQty += pickupBox
        entry.inTransitTon = round3(entry.inTransitTon + pickupTon)
      } else if (isPurchaseDamagedLoss) {
        entry.receivedBoxQty += pickupBox
        entry.receivedTon = round3(entry.receivedTon + pickupTon)
      } else {
        entry.receivedBoxQty += receivedBox
        entry.receivedTon = round3(entry.receivedTon + receivedTon)
      }

      const effTon = isPurchaseDamagedLoss
        ? (toNumberOrNull(r.allocated_pickup_qty_ton) ?? toNumberOrNull(r.allocated_ordered_qty_ton))
        : (toNumberOrNull(r.allocated_received_qty_ton) ??
            toNumberOrNull(r.allocated_pickup_qty_ton) ??
            toNumberOrNull(r.allocated_ordered_qty_ton))
      const sides = lineAllocSides.get(lineId) ?? { purchases: [], sales: [] }
      const item: LineAllocEntry = {
        allocationId: String(r.allocation_id ?? `${lineId}:${fid}`),
        fid,
        pairedAllocationId: r.paired_allocation_id ? String(r.paired_allocation_id) : null,
        ton: effTon,
      }
      if (r.contract_direction === 'purchase') sides.purchases.push(item)
      else if (r.contract_direction === 'sale') sides.sales.push(item)
      lineAllocSides.set(lineId, sides)
    }

    // Fetch TRUE total allocation counts per fulfillment_line (including out-of-scope allocations!)
    // so hidden peer allocations on a multi-purchase/multi-sale line never cause fabricated 1:1 supply tons.
    // When scope='all', statusFilter='all', and no anchor/customer restriction was applied, visibleFolioIdList already
    // holds every non-deleted contract so sides.purchases.length / sides.sales.length are already exact.
    const trueLineSideCounts = new Map<string, { purchaseCount: number; saleCount: number }>()
    const hasUnrestrictedFullContractSet =
      scope.mode === 'all' &&
      statusFilter === 'all' &&
      !restrictedFolioIds &&
      !restrictedDealIds
    if (allVisibleLineIds.size > 0 && !hasUnrestrictedFullContractSet) {
      const lineIdListForCount = [...allVisibleLineIds]
      const cntRes = await pool.query<QueryResultRow & { fulfillment_line_id: string; contract_direction: string; alloc_cnt: number | string }>(
        `SELECT fulfillment_line_id, contract_direction, COUNT(*) AS alloc_cnt
         FROM pacta.contract_allocations
         WHERE fulfillment_line_id IN (${placeholders(lineIdListForCount.length)})
           AND allocation_status <> 'cancelled'
         GROUP BY fulfillment_line_id, contract_direction`,
        lineIdListForCount,
      )
      for (const r of cntRes.rows) {
        const lid = String(r.fulfillment_line_id)
        const c = trueLineSideCounts.get(lid) ?? { purchaseCount: 0, saleCount: 0 }
        const n = Number(r.alloc_cnt ?? 0)
        if (r.contract_direction === 'purchase') c.purchaseCount = n
        else if (r.contract_direction === 'sale') c.saleCount = n
        trueLineSideCounts.set(lid, c)
      }
    }

    // Record verified fulfilled purchase-sale pairs per fulfillment_line using canonical pairing rules
    for (const [lineId, sides] of lineAllocSides.entries()) {
      if (sides.purchases.length === 0 || sides.sales.length === 0) continue

      const trueCounts = trueLineSideCounts.get(lineId) ?? {
        purchaseCount: sides.purchases.length,
        saleCount: sides.sales.length,
      }
      const pairing = resolveFulfillmentLinePairing({
        purchases: sides.purchases.map((p) => ({
          allocationId: p.allocationId,
          pairedAllocationId: p.pairedAllocationId,
          qty: p.ton,
          fid: p.fid,
        })),
        sales: sides.sales.map((s) => ({
          allocationId: s.allocationId,
          pairedAllocationId: s.pairedAllocationId,
          qty: s.ton,
          fid: s.fid,
        })),
        truePurchaseCount: trueCounts.purchaseCount,
        trueSaleCount: trueCounts.saleCount,
      })

      for (const pair of pairing.deterministicPairs) {
        recordFulfilledPair(pair.purchase.fid, pair.sale.fid, pair.qty, true)
        const pContract = contractsByFolioId.get(pair.purchase.fid)
        if (pContract) pContract.linkedSaleFolioIds.add(pair.sale.fid)
      }

      if (pairing.ambiguousPairs.length > 0) {
        // Multi-purchase (>1) x Multi-sale (>1) in DB without paired_allocation_id:
        // Mark co-fulfilled evidence, but NEVER fabricate 1:1 paired tonnage (must remain null).
        const seenPairs = new Set<string>()
        for (const pair of pairing.ambiguousPairs) {
          const dedupKey = `${pair.purchase.fid}::${pair.sale.fid}`
          if (seenPairs.has(dedupKey)) continue
          seenPairs.add(dedupKey)
          recordFulfilledPair(pair.purchase.fid, pair.sale.fid, null, false)
          const pContract = contractsByFolioId.get(pair.purchase.fid)
          if (pContract) pContract.linkedSaleFolioIds.add(pair.sale.fid)
        }
      }
    }
  }

  // Load finance micro-status projections for visible fulfillment lines (skipped when caller only needs lineage graph)
  if (!hints.skipCosts && hasPactaProjections && allVisibleLineIds.size > 0) {
    const lineIdList = [...allVisibleLineIds]
    const projRes = await pool.query<QueryResultRow>(
      `SELECT target_id, reconciliation_status, invoice_status, settlement_status, is_locked
       FROM pacta.order_finance_status_projections
       WHERE target_kind = 'fulfillment_line'
         AND target_id IN (${placeholders(lineIdList.length)})`,
      lineIdList,
    )
    for (const r of projRes.rows) {
      const lid = String(r.target_id)
      const statusObj: PanoramaContractFinanceMicroStatus = {
        reconciliationStatus: (r.reconciliation_status ?? 'unreconciled') as PanoramaContractFinanceMicroStatus['reconciliationStatus'],
        invoiceStatus: (r.invoice_status ?? 'uninvoiced') as PanoramaContractFinanceMicroStatus['invoiceStatus'],
        settlementStatus: (r.settlement_status ?? 'unsettled') as PanoramaContractFinanceMicroStatus['settlementStatus'],
        isLocked: Boolean(r.is_locked),
      }
      for (const fid of lineIdToFolioContracts.get(lid) ?? []) {
        const entry = ensureFulfillment(fid)
        entry.financeStatus = mergeFinanceMicroStatus(entry.financeStatus, statusObj)
      }
    }
  }

  // Legacy executions (deduplicated against pacta_fulfillment_line_id)
  const execIdToFolioContracts = new Map<string, Set<string>>()
  const execIdToDealId = new Map<string, string>()
  const hasExecRefsByDealId = new Map<string, boolean>()

  if (hasExecutions && (visibleLegalIdList.length > 0 || visibleDealIdList.length > 0)) {
    const execCols = await safeCoreTableColumns(pool, 'public', 'executions')
    const hasExecDeleted = execCols.has('deleted_at')
    const hasPactaLineCol = execCols.has('pacta_fulfillment_line_id')
    const conds: string[] = []
    const params: unknown[] = []
    if (visibleLegalIdList.length > 0) {
      const start = params.length + 1
      params.push(...visibleLegalIdList)
      const ph = placeholders(visibleLegalIdList.length, start)
      conds.push(`sale_contract_id IN (${ph}) OR purchase_contract_id IN (${ph})`)
    }
    if (visibleDealIdList.length > 0) {
      const start = params.length + 1
      params.push(...visibleDealIdList)
      conds.push(`deal_id IN (${placeholders(visibleDealIdList.length, start)})`)
    }
    const execRes = await pool.query<QueryResultRow>(
      `SELECT id, deal_id, sale_contract_id, purchase_contract_id,
              ${hasPactaLineCol ? 'pacta_fulfillment_line_id' : 'NULL::text AS pacta_fulfillment_line_id'},
              quantity,
              ${execCols.has('received_quantity') ? 'received_quantity' : 'NULL::numeric AS received_quantity'},
              ${execCols.has('quantity_unit') ? 'quantity_unit' : 'NULL::text AS quantity_unit'},
              ${execCols.has('unit_weight_kg') ? 'unit_weight_kg' : 'NULL::numeric AS unit_weight_kg'}
       FROM public.executions
       WHERE (${conds.join(' OR ')})
         ${hasExecDeleted ? 'AND deleted_at IS NULL' : ''}`,
      params,
    )
    for (const r of execRes.rows) {
      const eid = String(r.id)
      const did = r.deal_id ? String(r.deal_id) : null
      if (did) {
        execIdToDealId.set(eid, did)
        hasExecRefsByDealId.set(did, true)
      }
      const pactaLineId = r.pacta_fulfillment_line_id ? String(r.pacta_fulfillment_line_id) : null
      const touchedFolioIds = new Set<string>()
      for (const lid of [r.sale_contract_id, r.purchase_contract_id]) {
        if (!lid) continue
        const c = contractsByLegalId.get(String(lid))
        if (c) touchedFolioIds.add(c.folioContractId)
      }
      if (pactaLineId) {
        for (const fid of lineIdToFolioContracts.get(pactaLineId) ?? []) touchedFolioIds.add(fid)
      }
      if (touchedFolioIds.size > 0) {
        execIdToFolioContracts.set(eid, touchedFolioIds)
      }
      for (const fid of touchedFolioIds) {
        const entry = ensureFulfillment(fid)
        entry.execIds.add(eid)
        if (!pactaLineId || !entry.lineIds.has(pactaLineId)) {
          entry.orderIds.add(`exec:${eid}`)
          const qty = toNumberOrNull(r.received_quantity) ?? toNumberOrNull(r.quantity) ?? 0
          const unit = r.quantity_unit ? String(r.quantity_unit) : null
          const uw = toNumberOrNull(r.unit_weight_kg)
          const ton = isTonUnit(unit) ? qty : uw && uw > 0 ? (qty * uw) / 1000 : 0
          if (ton > 0) entry.receivedTon = round3(entry.receivedTon + ton)
        }
      }
      // Record verified fulfilled pair from pure legacy executions (when both visible sale & purchase exist)
      if (!pactaLineId && r.sale_contract_id && r.purchase_contract_id) {
        const sContract = contractsByLegalId.get(String(r.sale_contract_id))
        const pContract = contractsByLegalId.get(String(r.purchase_contract_id))
        if (sContract && pContract) {
          const qty = toNumberOrNull(r.received_quantity) ?? toNumberOrNull(r.quantity)
          const unit = r.quantity_unit ? String(r.quantity_unit) : null
          const uw = toNumberOrNull(r.unit_weight_kg)
          const ton = qty !== null ? (isTonUnit(unit) ? qty : uw && uw > 0 ? (qty * uw) / 1000 : null) : null
          recordFulfilledPair(pContract.folioContractId, sContract.folioContractId, ton, true)
          pContract.linkedSaleFolioIds.add(sContract.folioContractId)
        }
      }
    }
  }

  // Bounded 4-source cost ID index for visible contracts & deals (strictly deduplicated by other_cost_items.id)
  const costIdsByFolioContractId = new Map<string, Set<string>>()
  const costIdsByDealId = new Map<string, Set<string>>()
  const dealOnlyCostIdsByDealId = new Map<string, Set<string>>()
  const hasOtherCostRefsByDealId = new Map<string, boolean>()

  const addContractCost = (fid: string, costId: string) => {
    const s = costIdsByFolioContractId.get(fid) ?? new Set<string>()
    s.add(costId)
    costIdsByFolioContractId.set(fid, s)
    const c = contractsByFolioId.get(fid)
    if (c?.dealId && visibleDealsById.has(c.dealId)) {
      const ds = costIdsByDealId.get(c.dealId) ?? new Set<string>()
      ds.add(costId)
      costIdsByDealId.set(c.dealId, ds)
    }
  }

  if (!hints.skipCosts && hasOtherCosts && (visibleDealIdList.length > 0 || visibleLegalIdList.length > 0 || visibleFolioIdList.length > 0)) {
    const ociCols = await safeCoreTableColumns(pool, 'public', 'other_cost_items')
    const hasOciDeleted = ociCols.has('deleted_at')
    const hasAllocScopeCol = ociCols.has('allocation_scope')

    // Track costs that have explicit contract_id or other_cost_contracts
    const costIdsWithContracts = new Set<string>()

    // Source 1 & 2: direct deal_id or direct contract_id on other_cost_items
    const directConds: string[] = []
    const directParams: unknown[] = []
    if (visibleDealIdList.length > 0) {
      const start = directParams.length + 1
      directParams.push(...visibleDealIdList)
      directConds.push(`deal_id IN (${placeholders(visibleDealIdList.length, start)})`)
    }
    if (visibleLegalIdList.length > 0) {
      const start = directParams.length + 1
      directParams.push(...visibleLegalIdList)
      directConds.push(`contract_id IN (${placeholders(visibleLegalIdList.length, start)})`)
    }
    const directCosts: Array<{ id: string; dealId: string | null; contractId: string | null; allocationScope: string }> = []
    if (directConds.length > 0) {
      const r = await pool.query<QueryResultRow>(
        `SELECT id, deal_id, contract_id,
                ${hasAllocScopeCol ? 'allocation_scope' : `'contract_only'::text AS allocation_scope`}
         FROM public.other_cost_items
         WHERE (${directConds.join(' OR ')})
           ${hasOciDeleted ? 'AND deleted_at IS NULL' : ''}`,
        directParams,
      )
      for (const row of r.rows) {
        const cid = String(row.id)
        const did = row.deal_id ? String(row.deal_id) : null
        const lid = row.contract_id ? String(row.contract_id) : null
        const allocScope = String(row.allocation_scope ?? 'contract_only')
        directCosts.push({ id: cid, dealId: did, contractId: lid, allocationScope: allocScope })
        if (did && visibleDealsById.has(did)) {
          hasOtherCostRefsByDealId.set(did, true)
          const ds = costIdsByDealId.get(did) ?? new Set<string>()
          ds.add(cid)
          costIdsByDealId.set(did, ds)
        }
        if (lid) {
          costIdsWithContracts.add(cid)
          const c = contractsByLegalId.get(lid)
          if (c) addContractCost(c.folioContractId, cid)
        }
      }
    }

    // Source 3: other_cost_contracts
    if (hasOtherCostContracts && (visibleLegalIdList.length > 0 || visibleFolioIdList.length > 0)) {
      const occConds: string[] = []
      const occParams: unknown[] = []
      if (visibleLegalIdList.length > 0) {
        const start = occParams.length + 1
        occParams.push(...visibleLegalIdList)
        occConds.push(`occ.legal_contract_id IN (${placeholders(visibleLegalIdList.length, start)})`)
      }
      if (visibleFolioIdList.length > 0) {
        const start = occParams.length + 1
        occParams.push(...visibleFolioIdList)
        occConds.push(`occ.folio_contract_id IN (${placeholders(visibleFolioIdList.length, start)})`)
      }
      const r = await pool.query<QueryResultRow>(
        `SELECT occ.cost_item_id, occ.legal_contract_id, occ.folio_contract_id
         FROM public.other_cost_contracts occ
         JOIN public.other_cost_items oci ON oci.id = occ.cost_item_id
         WHERE (${occConds.join(' OR ')})
           ${hasOciDeleted ? 'AND oci.deleted_at IS NULL' : ''}`,
        occParams,
      )
      for (const row of r.rows) {
        const costId = String(row.cost_item_id)
        costIdsWithContracts.add(costId)
        const fid =
          (row.folio_contract_id ? String(row.folio_contract_id) : null) ??
          (row.legal_contract_id ? (contractsByLegalId.get(String(row.legal_contract_id))?.folioContractId ?? null) : null)
        if (fid && contractsByFolioId.has(fid)) {
          addContractCost(fid, costId)
        }
      }
    }

    // Source 4: other_cost_order_allocations (both fulfillment_line_id AND legacy_execution_id!)
    if (hasOtherCostOrderAllocs && (allVisibleLineIds.size > 0 || execIdToFolioContracts.size > 0 || execIdToDealId.size > 0)) {
      const ocaCols = await safeCoreTableColumns(pool, 'public', 'other_cost_order_allocations')
      const hasLegacyExecCol = ocaCols.has('legacy_execution_id')
      const ocaConds: string[] = []
      const ocaParams: unknown[] = []
      const visibleLineList = [...allVisibleLineIds]
      const visibleExecList = [...new Set([...execIdToFolioContracts.keys(), ...execIdToDealId.keys()])]

      if (visibleLineList.length > 0) {
        const start = ocaParams.length + 1
        ocaParams.push(...visibleLineList)
        ocaConds.push(`oca.fulfillment_line_id IN (${placeholders(visibleLineList.length, start)})`)
      }
      if (hasLegacyExecCol && visibleExecList.length > 0) {
        const start = ocaParams.length + 1
        ocaParams.push(...visibleExecList)
        ocaConds.push(`oca.legacy_execution_id IN (${placeholders(visibleExecList.length, start)})`)
      }
      if (ocaConds.length > 0) {
        const r = await pool.query<QueryResultRow>(
          `SELECT oca.cost_item_id, oca.fulfillment_line_id,
                  ${hasLegacyExecCol ? 'oca.legacy_execution_id' : 'NULL::text AS legacy_execution_id'}
           FROM public.other_cost_order_allocations oca
           JOIN public.other_cost_items oci ON oci.id = oca.cost_item_id
           WHERE (${ocaConds.join(' OR ')})
             ${hasOciDeleted ? 'AND oci.deleted_at IS NULL' : ''}`,
          ocaParams,
        )
        for (const row of r.rows) {
          const costId = String(row.cost_item_id)
          const lid = row.fulfillment_line_id ? String(row.fulfillment_line_id) : null
          const eid = row.legacy_execution_id ? String(row.legacy_execution_id) : null
          if (lid) {
            for (const fid of lineIdToFolioContracts.get(lid) ?? []) addContractCost(fid, costId)
          }
          if (eid) {
            for (const fid of execIdToFolioContracts.get(eid) ?? []) addContractCost(fid, costId)
            const did = execIdToDealId.get(eid)
            if (did && visibleDealsById.has(did)) {
              const ds = costIdsByDealId.get(did) ?? new Set<string>()
              ds.add(costId)
              costIdsByDealId.set(did, ds)
            }
          }
        }
      }
    }

    // Identify pure deal-level bundle costs (deal_id IS NOT NULL, contract_id IS NULL, contract_only, not bound in other_cost_contracts)
    for (const dc of directCosts) {
      if (dc.dealId && !dc.contractId && dc.allocationScope !== 'order_allocated' && !costIdsWithContracts.has(dc.id)) {
        const set = dealOnlyCostIdsByDealId.get(dc.dealId) ?? new Set<string>()
        set.add(dc.id)
        dealOnlyCostIdsByDealId.set(dc.dealId, set)
      }
    }
  }

  const indexes = buildCustomerBusinessIndexes(
    visibleContracts,
    contractsByDealId,
    ungroupedContracts,
    dealCustomerKeys,
  )

  return {
    bindings,
    catalog,
    dealsById: visibleDealsById,
    contracts: visibleContracts,
    contractsByFolioId,
    contractsByLegalId,
    ...indexes,
    contractProductMetaById,
    dealCustomerKeys,
    dealPrimaryBucket,
    supplyLinksByPurchase,
    supplyLinksBySale,
    supplyLinkDetails,
    contractLinkPairs,
    fulfilledPairsByPurchase,
    fulfillmentByFolioContractId,
    costIdsByFolioContractId,
    costIdsByDealId,
    dealOnlyCostIdsByDealId,
    hasOtherCostRefsByDealId,
    hasExecRefsByDealId,
    hasFulfillmentLoaded: true,
  }
}

export function getCustomerDisplayInfo(
  customerKey: string,
  graph: LoadedCoreGraph,
): {
  key: string
  kind: CustomerKeyKind
  recordId: string | null
  code: string | null
  name: string
  entityNames: string[]
} {
  if (customerKey === ALL_CUSTOMERS_KEY) {
    return { key: ALL_CUSTOMERS_KEY, kind: 'all', recordId: null, code: null, name: '全部客户与合同', entityNames: [] }
  }
  if (customerKey === STOCKPILE_PURCHASE_BUCKET_KEY) {
    return {
      key: STOCKPILE_PURCHASE_BUCKET_KEY,
      kind: 'stockpile_purchase',
      recordId: null,
      code: null,
      name: '备货与公共采购',
      entityNames: [],
    }
  }
  if (customerKey === PENDING_ATTRIBUTION_BUCKET_KEY) {
    return {
      key: PENDING_ATTRIBUTION_BUCKET_KEY,
      kind: 'pending_attribution',
      recordId: null,
      code: null,
      name: '待确认归属',
      entityNames: [],
    }
  }
  if (customerKey.startsWith('group:')) {
    const gid = customerKey.slice('group:'.length)
    const g = graph.catalog.groupsById.get(gid)
    const entities = [...graph.catalog.entitiesById.values()]
      .filter((e) => e.groupIds.includes(gid))
      .map((e) => e.name)
    return {
      key: customerKey,
      kind: 'group',
      recordId: gid,
      code: g?.code ?? null,
      name: g?.name ?? gid,
      entityNames: entities,
    }
  }
  if (customerKey.startsWith('entity:')) {
    const eid = customerKey.slice('entity:'.length)
    const e = graph.catalog.entitiesById.get(eid)
    return {
      key: customerKey,
      kind: 'standalone_entity',
      recordId: eid,
      code: e?.code ?? null,
      name: e?.name ?? eid,
      entityNames: e ? [e.name] : [],
    }
  }
  return { key: customerKey, kind: 'group', recordId: customerKey, code: null, name: customerKey, entityNames: [] }
}

/**
 * Queries left-rail customer directory & special fallback buckets (bounded, zero-drop).
 */
export async function queryCustomerBusinessCustomers(
  pool: Queryable,
  scope: CustomerBusinessScope,
  options: { statusFilter?: CustomerBusinessStatusFilter; query?: string } = {},
): Promise<CustomerDirectoryPayload> {
  const statusFilter = options.statusFilter ?? 'active'
  const graph = await loadScopedGraph(pool, scope, statusFilter)

  const allowedGroupSetForDir =
    scope.mode === 'customer_groups' ? new Set(scope.allowedFolioGroupIds) : null
  const isCustomerKeyAuthorized = (k: string): boolean => {
    if (!k.startsWith('group:') && !k.startsWith('entity:')) return false
    if (allowedGroupSetForDir && k.startsWith('group:')) {
      return allowedGroupSetForDir.has(k.slice('group:'.length))
    }
    return true
  }

  const customerKeys = new Set<string>()
  for (const c of graph.contracts) {
    if (isCustomerKeyAuthorized(c.resolvedCustomerKey)) {
      customerKeys.add(c.resolvedCustomerKey)
    }
  }
  for (const keys of graph.dealCustomerKeys.values()) {
    for (const k of keys) {
      if (isCustomerKeyAuthorized(k)) customerKeys.add(k)
    }
  }

  const customers: CustomerDirectoryItem[] = []
  for (const key of customerKeys) {
    const info = getCustomerDisplayInfo(key, graph)
    const sales = graph.salesByCustomerKey.get(key) ?? []
    const customerDealIds = graph.dealIdsByCustomerKey.get(key) ?? EMPTY_STRING_SET
    const purchases = collectCustomerPurchases(graph, key, customerDealIds, sales)

    const denomCandidates: DenominatorContractCandidate[] = sales.map((s) => ({
      folioContractId: s.folioContractId,
      subBusinessId: s.dealId ?? UNGROUPED_SUB_BUSINESS_ID,
      subBusinessName: s.dealId ? (graph.dealsById.get(s.dealId)?.name ?? '未命名子业务') : '未归组合同',
      isVirtualSubBusiness: !s.dealId,
      contractKind: s.contractKind,
      documentNature: s.documentNature,
      addendumMode: s.addendumMode,
      parentContractId: s.parentContractId,
      agreedTon: s.agreedTon,
      isFrameworkUnlimited: s.isFrameworkUnlimited,
      currency: s.currency,
      taxInclusiveAmountFen: s.taxInclusiveAmountFen,
    }))
    const { shareSummary } = computeCustomerShareSummary(denomCandidates, [])

    customers.push({
      key,
      kind: info.kind === 'standalone_entity' ? 'standalone_entity' : 'group',
      recordId: info.recordId ?? key,
      code: info.code,
      name: info.name,
      dealCount: customerDealIds.size,
      saleContractCount: sales.length,
      purchaseContractCount: purchases.length,
      saleTotalTon: shareSummary.tonnage.totalTon,
      saleMissingTonCount: shareSummary.tonnage.missingCount,
      saleAmountsByCurrency: shareSummary.currencies.map((bar) => ({
        currency: bar.currency,
        amount: bar.totalAmount,
      })),
      saleAmountMissingCount: shareSummary.amountMissingCount,
    })
  }

  customers.sort((a, b) => {
    const tonDiff = (b.saleTotalTon ?? -1) - (a.saleTotalTon ?? -1)
    if (tonDiff !== 0) return tonDiff
    const cntDiff = b.saleContractCount - a.saleContractCount
    if (cntDiff !== 0) return cntDiff
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  const search = options.query?.trim().toLowerCase() ?? ''
  const filteredCustomers = search
    ? customers.filter(
        (c) =>
          c.name.toLowerCase().includes(search) ||
          (c.code && c.code.toLowerCase().includes(search)),
      )
    : customers

  // Special buckets
  const stockpileDeals = [...graph.dealPrimaryBucket.entries()].filter(([, b]) => b === STOCKPILE_PURCHASE_BUCKET_KEY)
  const stockpileContracts = graph.contractsByCustomerKey.get(STOCKPILE_PURCHASE_BUCKET_KEY) ?? []

  const pendingDeals = [...graph.dealPrimaryBucket.entries()].filter(([, b]) => b === PENDING_ATTRIBUTION_BUCKET_KEY)
  const pendingContracts = graph.contractsByCustomerKey.get(PENDING_ATTRIBUTION_BUCKET_KEY) ?? []

  return {
    customers: filteredCustomers,
    specialBuckets: {
      stockpilePurchase: {
        key: STOCKPILE_PURCHASE_BUCKET_KEY,
        label: '备货与公共采购',
        dealCount: stockpileDeals.length,
        contractCount: stockpileContracts.length,
        saleContractCount: stockpileContracts.filter((c) => c.contractKind === 'sale').length,
        purchaseContractCount: stockpileContracts.filter((c) => c.contractKind === 'purchase').length,
      },
      pendingAttribution: {
        key: PENDING_ATTRIBUTION_BUCKET_KEY,
        label: '待确认归属',
        dealCount: pendingDeals.length,
        contractCount: pendingContracts.length,
        saleContractCount: pendingContracts.filter((c) => c.contractKind === 'sale').length,
        purchaseContractCount: pendingContracts.filter((c) => c.contractKind === 'purchase').length,
      },
    },
    allSummary: {
      totalCustomerCount: customers.length,
      totalDealCount: graph.dealsById.size,
      totalContractCount: graph.contracts.length,
      saleContractCount: graph.contracts.filter((c) => c.contractKind === 'sale').length,
      purchaseContractCount: graph.contracts.filter((c) => c.contractKind === 'purchase').length,
    },
  }
}

/**
 * Queries the full right-pane workspace for a selected customer (or special bucket / all).
 */
export async function queryCustomerBusinessWorkspace(
  pool: Queryable,
  scope: CustomerBusinessScope,
  options: {
    customerKey?: string | null
    statusFilter?: CustomerBusinessStatusFilter
    productId?: string | null
    query?: string | null
  } = {},
): Promise<CustomerBusinessWorkspacePayload | null> {
  const statusFilter = options.statusFilter ?? 'active'
  const customerKey = normalizeCustomerKey(options.customerKey)
  if (isScopeEmpty(scope) && customerKey !== ALL_CUSTOMERS_KEY) {
    return null
  }
  if (!isScopeEmpty(scope) && !isCustomerKeyAllowedByScope(customerKey, scope)) {
    return null
  }
  const graph = await loadScopedGraph(pool, scope, statusFilter, {
    targetCustomerKey: customerKey,
  })
  if (
    !isScopeEmpty(scope) &&
    customerKey !== ALL_CUSTOMERS_KEY &&
    customerKey !== STOCKPILE_PURCHASE_BUCKET_KEY &&
    customerKey !== PENDING_ATTRIBUTION_BUCKET_KEY &&
    !isCustomerKeyAllowedByScope(customerKey, scope, graph)
  ) {
    return null
  }
  const customerInfo = getCustomerDisplayInfo(customerKey, graph)

  // Determine which deals & contracts belong to this customer/bucket view
  const scopedDealIds = new Set<string>()
  let salesContractsRaw: EnrichedContract[] = []
  let purchaseContractsRaw: EnrichedContract[] = []

  if (customerKey === ALL_CUSTOMERS_KEY) {
    for (const did of graph.dealsById.keys()) scopedDealIds.add(did)
    salesContractsRaw = graph.contracts.filter((c) => c.contractKind === 'sale')
    purchaseContractsRaw = graph.contracts.filter((c) => c.contractKind === 'purchase')
  } else if (customerKey === STOCKPILE_PURCHASE_BUCKET_KEY) {
    for (const [did, bucket] of graph.dealPrimaryBucket.entries()) {
      if (bucket === STOCKPILE_PURCHASE_BUCKET_KEY) scopedDealIds.add(did)
    }
    salesContractsRaw = graph.contracts.filter(
      (c) => c.contractKind === 'sale' && c.resolvedCustomerKey === STOCKPILE_PURCHASE_BUCKET_KEY,
    )
    purchaseContractsRaw = graph.contracts.filter(
      (c) => c.contractKind === 'purchase' && c.resolvedCustomerKey === STOCKPILE_PURCHASE_BUCKET_KEY,
    )
  } else if (customerKey === PENDING_ATTRIBUTION_BUCKET_KEY) {
    for (const [did, bucket] of graph.dealPrimaryBucket.entries()) {
      if (bucket === PENDING_ATTRIBUTION_BUCKET_KEY) scopedDealIds.add(did)
    }
    salesContractsRaw = graph.contracts.filter(
      (c) =>
        (c.contractKind === 'sale' || (c.contractKind !== 'purchase')) &&
        c.resolvedCustomerKey === PENDING_ATTRIBUTION_BUCKET_KEY,
    )
    purchaseContractsRaw = graph.contracts.filter(
      (c) => c.contractKind === 'purchase' && c.resolvedCustomerKey === PENDING_ATTRIBUTION_BUCKET_KEY,
    )
  } else {
    if (customerKey.startsWith('group:')) {
      const gid = customerKey.slice('group:'.length)
      if (scope.mode === 'customer_groups' && !scope.allowedFolioGroupIds.includes(gid)) {
        return null
      }
    }
    for (const did of graph.dealIdsByCustomerKey.get(customerKey) ?? []) {
      scopedDealIds.add(did)
    }
    salesContractsRaw = graph.salesByCustomerKey.get(customerKey) ?? []
    purchaseContractsRaw = collectCustomerPurchases(graph, customerKey, scopedDealIds, salesContractsRaw)
    if (
      scope.mode !== 'all' &&
      scopedDealIds.size === 0 &&
      salesContractsRaw.length === 0 &&
      purchaseContractsRaw.length === 0
    ) {
      return null
    }
  }

  // Build sub-businesses list (real deals + virtual '__ungrouped__' when ungrouped contracts exist)
  const hasUngrouped =
    salesContractsRaw.some((c) => !c.dealId) || purchaseContractsRaw.some((c) => !c.dealId)

  const subBusinessMeta: Array<{ id: string; name: string; isVirtual: boolean }> = []
  for (const did of scopedDealIds) {
    const deal = graph.dealsById.get(did)
    if (deal) {
      subBusinessMeta.push({ id: deal.id, name: deal.name, isVirtual: false })
    }
  }
  if (hasUngrouped) {
    subBusinessMeta.push({ id: UNGROUPED_SUB_BUSINESS_ID, name: '未归组合同', isVirtual: true })
  }

  // Compute 100% customer share summary BEFORE any product/search filter (so denominator stays full customer!)
  const denomCandidates: DenominatorContractCandidate[] = [
    ...salesContractsRaw,
    ...purchaseContractsRaw,
  ].map((c) => ({
    folioContractId: c.folioContractId,
    subBusinessId: c.dealId && scopedDealIds.has(c.dealId) ? c.dealId : UNGROUPED_SUB_BUSINESS_ID,
    subBusinessName:
      c.dealId && scopedDealIds.has(c.dealId)
        ? (graph.dealsById.get(c.dealId)?.name ?? '未命名子业务')
        : '未归组合同',
    isVirtualSubBusiness: !(c.dealId && scopedDealIds.has(c.dealId)),
    contractKind: c.contractKind,
    documentNature: c.documentNature,
    addendumMode: c.addendumMode,
    parentContractId: c.parentContractId,
    agreedTon: c.agreedTon,
    isFrameworkUnlimited: c.isFrameworkUnlimited,
    currency: c.currency,
    taxInclusiveAmountFen: c.taxInclusiveAmountFen,
  }))

  const { eligibility, bySubBusiness, shareSummary } = computeCustomerShareSummary(
    denomCandidates,
    subBusinessMeta,
  )

  // Group scoped contracts by sub-business once (O(D+C)) before assembling SubBusinessShareItem[]
  const salesBySubBusinessId = new Map<string, EnrichedContract[]>()
  for (const c of salesContractsRaw) {
    const sbId = c.dealId && scopedDealIds.has(c.dealId) ? c.dealId : UNGROUPED_SUB_BUSINESS_ID
    pushToMapList(salesBySubBusinessId, sbId, c)
  }
  const purchasesBySubBusinessId = new Map<string, EnrichedContract[]>()
  for (const c of purchaseContractsRaw) {
    const sbId = c.dealId && scopedDealIds.has(c.dealId) ? c.dealId : UNGROUPED_SUB_BUSINESS_ID
    pushToMapList(purchasesBySubBusinessId, sbId, c)
  }

  // Assemble SubBusinessShareItem[]
  const subBusinesses: SubBusinessShareItem[] = []
  for (const sb of subBusinessMeta) {
    const shareBucket = bySubBusiness.get(sb.id)
    const sbSales = salesBySubBusinessId.get(sb.id) ?? []
    const sbPurchases = purchasesBySubBusinessId.get(sb.id) ?? []
    const sbContracts = [...sbSales, ...sbPurchases]

    const orderIds = new Set<string>()
    const costIds = new Set<string>()
    for (const c of sbContracts) {
      const f = graph.fulfillmentByFolioContractId.get(c.folioContractId)
      if (f) for (const oid of f.orderIds) orderIds.add(oid)
      const cCosts = graph.costIdsByFolioContractId.get(c.folioContractId)
      if (cCosts) for (const cid of cCosts) costIds.add(cid)
    }
    if (!sb.isVirtual) {
      for (const cid of graph.costIdsByDealId.get(sb.id) ?? []) costIds.add(cid)
    }

    const deal = sb.isVirtual ? null : graph.dealsById.get(sb.id) ?? null
    const dealAllCustomerKeys = deal ? graph.dealCustomerKeys.get(deal.id) : null
    const isSlicedAcrossCustomers = Boolean(
      deal &&
        customerInfo.kind !== 'all' &&
        dealAllCustomerKeys &&
        dealAllCustomerKeys.size > 1,
    )
    const dealOnlyCount = sb.isVirtual ? 0 : (graph.dealOnlyCostIdsByDealId.get(sb.id)?.size ?? 0)
    const totalContractsInDeal = deal
      ? (graph.contractsByDealId.get(deal.id)?.length ?? 0)
      : sbContracts.length
    const canDelete = Boolean(
      deal &&
        deal.status === 'active' &&
        totalContractsInDeal === 0 &&
        !graph.hasOtherCostRefsByDealId.get(deal.id) &&
        !graph.hasExecRefsByDealId.get(deal.id),
    )

    const saleAmountsByCurrency = shareBucket
      ? [...shareBucket.saleAmountsByCurrency.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([currency, v]) => ({
            currency,
            amount: formatFenToMoney(v.fen),
            sharePercent: v.sharePercent,
          }))
      : []

    subBusinesses.push({
      id: sb.id,
      code: deal?.code ?? null,
      name: sb.name,
      tradeType: deal?.tradeType ?? null,
      customerGroupId: deal?.folioCustomerGroupId ?? null,
      customerGroupName: deal?.customerGroupName ?? null,
      ownerAuthUserId: deal?.ownerAuthUserId ?? null,
      ownerDisplayName: deal?.ownerDisplayName ?? null,
      status: deal?.status ?? 'active',
      isVirtual: sb.isVirtual,
      isWritableTarget: !sb.isVirtual && deal?.status === 'active',
      isSlicedAcrossCustomers,
      saleContractCount: sbSales.length,
      purchaseContractCount: sbPurchases.length,
      orderCount: orderIds.size,
      costCount: costIds.size,
      dealOnlyCostCount: dealOnlyCount,
      saleTon: shareBucket?.saleTon ?? null,
      saleTonCoveredCount: shareBucket?.saleTonCoveredCount ?? 0,
      saleTonMissingCount: shareBucket?.saleTonMissingCount ?? 0,
      saleTonSharePercent: shareBucket?.saleTonSharePercent ?? null,
      saleAmountsByCurrency,
      saleAmountMissingCount: shareBucket?.saleAmountMissingCount ?? 0,
      canDelete,
    })
  }

  subBusinesses.sort((a, b) => {
    if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1
    if (a.status === 'closed' && b.status !== 'closed') return 1
    if (b.status === 'closed' && a.status !== 'closed') return -1
    const tonDiff = (b.saleTon ?? -1) - (a.saleTon ?? -1)
    if (tonDiff !== 0) return tonDiff
    return (b.saleContractCount + b.purchaseContractCount) - (a.saleContractCount + a.purchaseContractCount)
  })

  // Product options across the customer's contracts (quick filter, never switches attribution tree)
  const productOptionMap = new Map<string, string>()
  for (const c of [...salesContractsRaw, ...purchaseContractsRaw]) {
    for (let i = 0; i < c.productIds.length; i += 1) {
      const pid = c.productIds[i]!
      if (!productOptionMap.has(pid)) {
        productOptionMap.set(pid, c.productNames[i] ?? pid)
      }
    }
  }
  const productOptions = [...productOptionMap.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))

  // For single-customer workspaces under full scope, check whether any paired purchase contract
  // is also linked to sales contracts of OTHER customers (without pulling unrelated contracts into the graph).
  const sharedPurchaseFolioIds = new Set<string>()
  if (
    scope.mode === 'all' &&
    customerKey !== ALL_CUSTOMERS_KEY &&
    purchaseContractsRaw.length > 0
  ) {
    const missingSaleIds = new Set<string>()
    const purchaseToExternalSales = new Map<string, Set<string>>()
    for (const pc of purchaseContractsRaw) {
      const allSaleIds = graph.supplyLinksByPurchase.get(pc.folioContractId)
      if (!allSaleIds) continue
      for (const sid of allSaleIds) {
        if (!graph.contractsByFolioId.has(sid)) {
          missingSaleIds.add(sid)
          const set = purchaseToExternalSales.get(pc.folioContractId) ?? new Set<string>()
          set.add(sid)
          purchaseToExternalSales.set(pc.folioContractId, set)
        }
      }
    }
    if (missingSaleIds.size > 0) {
      const mArr = [...missingSaleIds]
      const mRes = await pool.query<QueryResultRow & { id: string; customer_group_id: string | null }>(
        `SELECT id, customer_group_id FROM folio.contracts WHERE id IN (${placeholders(mArr.length)}) AND status IN ('active', 'archived')`,
        mArr,
      )
      const extGroupById = new Map<string, string | null>()
      for (const r of mRes.rows) extGroupById.set(String(r.id), r.customer_group_id ? String(r.customer_group_id) : null)
      for (const [pFid, extSids] of purchaseToExternalSales.entries()) {
        for (const sid of extSids) {
          if (!extGroupById.has(sid)) continue
          const extGid = extGroupById.get(sid)
          const extKey = extGid ? `group:${extGid}` : null
          if (!extKey || extKey !== customerKey) {
            sharedPurchaseFolioIds.add(pFid)
            break
          }
        }
      }
    }
  }

  const saleFolioSetInView = new Set(salesContractsRaw.map((s) => s.folioContractId))

  // Index active folio.contract_supply_links by (purchaseId::saleId) for rich reservation metadata
  const supplyDetailsByPair = new Map<string, SupplyLinkDetail[]>()
  for (const sl of graph.supplyLinkDetails) {
    if (!sl.purchaseContractId || !sl.salesContractId) continue
    const key = `${sl.purchaseContractId}::${sl.salesContractId}`
    const list = supplyDetailsByPair.get(key) ?? []
    list.push(sl)
    supplyDetailsByPair.set(key, list)
  }

  const toContractRow = (c: EnrichedContract): PanoramaContractRow => {
    const f = graph.fulfillmentByFolioContractId.get(c.folioContractId)
    const deal = c.dealId ? graph.dealsById.get(c.dealId) ?? null : null
    const subBusinessId = c.dealId && scopedDealIds.has(c.dealId) ? c.dealId : UNGROUPED_SUB_BUSINESS_ID
    const elig = eligibility.get(c.folioContractId)

    // Linked sales contracts for purchase contracts — STRICTLY verified documentary evidence only!
    // NEVER infer a "supply" pairing merely from sharing the same trade_deal (deal_id).
    const linkedSaleContracts: LinkedSaleContractRef[] = []
    let isSharedAcrossCustomers = false
    if (c.contractKind === 'purchase') {
      const fulfilledMap = graph.fulfilledPairsByPurchase.get(c.folioContractId)
      const contractLinkSet = graph.contractLinkPairs.get(c.folioContractId)
      const verifiedSaleIds = new Set<string>(c.linkedSaleFolioIds)
      if (fulfilledMap) {
        for (const sid of fulfilledMap.keys()) verifiedSaleIds.add(sid)
      }
      if (contractLinkSet) {
        for (const sid of contractLinkSet) verifiedSaleIds.add(sid)
      }

      const customerKeysAcrossLinkedSales = new Set<string>()
      for (const sid of verifiedSaleIds) {
        const sc = graph.contractsByFolioId.get(sid)
        if (!sc) continue
        if (sc.resolvedCustomerKey !== PENDING_ATTRIBUTION_BUCKET_KEY) {
          customerKeysAcrossLinkedSales.add(sc.resolvedCustomerKey)
        }
        if (customerInfo.kind === 'all' || saleFolioSetInView.has(sid)) {
          const fStats = fulfilledMap?.get(sid) ?? null
          const slList = supplyDetailsByPair.get(`${c.folioContractId}::${sid}`) ?? []
          const hasContractLink = Boolean(contractLinkSet?.has(sid))

          const evidenceKinds: SupplyEvidenceKind[] = []
          if (fStats) evidenceKinds.push('fulfilled')
          if (slList.length > 0) evidenceKinds.push('supply_link')
          if (hasContractLink) evidenceKinds.push('contract_link')
          if (evidenceKinds.length === 0) continue

          const primarySl = slList[0] ?? null
          let plannedQuantity: number | null = null
          let plannedUnit: string | null = null
          if (slList.length > 0) {
            const units = new Set(slList.map((s) => s.plannedUnit).filter((u): u is string => Boolean(u)))
            if (units.size <= 1) {
              let sum = 0
              let hasQty = false
              for (const s of slList) {
                if (s.plannedQuantity !== null) {
                  sum += s.plannedQuantity
                  hasQty = true
                }
              }
              plannedQuantity = hasQty ? round3(sum) : null
              plannedUnit = units.size === 1 ? [...units][0]! : null
            } else {
              plannedQuantity = primarySl?.plannedQuantity ?? null
              plannedUnit = primarySl?.plannedUnit ?? null
            }
          }
          const prodName = primarySl?.productId
            ? (graph.catalog.productsById.get(primarySl.productId)?.name ?? null)
            : null
          const tierMeta = primarySl?.purchaseContractProductId
            ? graph.contractProductMetaById.get(primarySl.purchaseContractProductId)
            : undefined
          const targetWhName = primarySl?.targetWarehouseFolioId
            ? (graph.catalog.locationsById.get(primarySl.targetWarehouseFolioId)?.name ?? null)
            : null

          linkedSaleContracts.push({
            folioContractId: sc.folioContractId,
            legalContractId: sc.legalContractId,
            code: sc.code,
            title: sc.title,
            evidenceKind: evidenceKinds[0]!,
            evidenceKinds,
            fulfilledTon: fStats?.ton ?? null,
            plannedQuantity,
            plannedUnit,
            productName: prodName,
            tierLabel: tierMeta?.tierLabel ?? null,
            deliveryMode: primarySl?.deliveryMode ?? null,
            targetWarehouseName: targetWhName,
          })
        }
      }
      if (customerKeysAcrossLinkedSales.size > 1 || sharedPurchaseFolioIds.has(c.folioContractId)) {
        isSharedAcrossCustomers = true
      }
    }

    return {
      folioContractId: c.folioContractId,
      legalContractId: c.legalContractId,
      code: c.code,
      title: c.title,
      contractNumber: c.contractNumber,
      contractKind: c.contractKind,
      documentNature: c.documentNature,
      addendumMode: c.addendumMode,
      parentContractId: c.parentContractId,
      status: c.status,
      customerKey: c.resolvedCustomerKey,
      customerGroupId: c.resolvedCustomerGroupId,
      customerGroupName: c.resolvedCustomerGroupName,
      dealId: deal?.id ?? null,
      dealCode: deal?.code ?? null,
      dealName: deal?.name ?? null,
      subBusinessId,
      ownEntityIds: c.ownEntityIds,
      ownEntityNames: c.ownEntityNames,
      counterpartyEntityIds: c.counterpartyEntityIds,
      counterpartyEntityNames: c.counterpartyEntityNames,
      productIds: c.productIds,
      productNames: c.productNames,
      currency: c.currency,
      totalTaxInclusiveAmount: c.totalTaxInclusiveAmount,
      amountMissingReason: c.amountMissingReason,
      agreedQuantity: c.agreedQuantity,
      agreedUnit: c.agreedUnit,
      agreedTon: c.agreedTon,
      tonMissingReason: c.tonMissingReason,
      isFrameworkUnlimited: c.isFrameworkUnlimited,
      isExcludedFromDenominator: c.contractKind === 'sale' ? !(elig?.included ?? true) : true,
      denominatorExclusionReason: c.contractKind === 'sale' ? (elig?.reason ?? null) : null,
      pendingPickupBoxQty: f?.pendingPickupBoxQty ?? 0,
      inTransitBoxQty: f?.inTransitBoxQty ?? 0,
      receivedBoxQty: f?.receivedBoxQty ?? 0,
      pendingPickupTon: f?.pendingPickupTon ?? 0,
      inTransitTon: f?.inTransitTon ?? 0,
      receivedTon: f?.receivedTon ?? 0,
      orderCount: f?.orderIds.size ?? 0,
      costCount: graph.costIdsByFolioContractId.get(c.folioContractId)?.size ?? 0,
      financeStatus: f?.financeStatus ?? null,
      linkedSaleContracts,
      isSharedAcrossCustomers,
      signedDate: c.signedDate,
      effectiveDate: c.effectiveDate,
      expiryDate: c.expiryDate,
      createdAt: c.createdAt,
      version: c.version,
    }
  }

  const productFilter = options.productId?.trim() || ''
  const search = options.query?.trim().toLowerCase() || ''
  const matchesFilters = (row: PanoramaContractRow): boolean => {
    if (productFilter && !row.productIds.includes(productFilter)) return false
    if (!search) return true
    const haystack = [
      row.code,
      row.title,
      row.contractNumber,
      row.dealName ?? '',
      row.dealCode ?? '',
      ...row.counterpartyEntityNames,
      ...row.ownEntityNames,
      ...row.productNames,
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(search)
  }

  const salesContracts = salesContractsRaw.map(toContractRow).filter(matchesFilters)
  const purchaseContracts = purchaseContractsRaw.map(toContractRow).filter(matchesFilters)

  return {
    customer: customerInfo,
    statusFilter,
    subBusinesses,
    shareSummary,
    salesContracts,
    purchaseContracts,
    productOptions,
  }
}

/**
 * Resolves bounded anchor scope (deal or contract) into visible target contracts + breadcrumb metadata.
 */
export function resolveAnchorContracts(
  graph: LoadedCoreGraph,
  scopeKind: 'customer' | 'deal' | 'contract',
  scopeId: string,
  customerKey?: string | null,
): {
  found: boolean
  scopeLabel: string
  customerName: string | null
  parentDeal: { id: string; code: string; name: string } | null
  targetContracts: EnrichedContract[]
  targetDealId: string | null
  targetDealIds?: string[]
} {
  const normalizedCustomer = customerKey ? normalizeCustomerKey(customerKey) : null

  if (scopeKind === 'customer') {
    const targetCustKey = normalizeCustomerKey(scopeId)
    if (!targetCustKey) {
      return {
        found: false,
        scopeLabel: scopeId,
        customerName: null,
        parentDeal: null,
        targetContracts: [],
        targetDealId: null,
      }
    }

    let targetContracts: EnrichedContract[] = []
    let dealIdList: string[] = []
    if (targetCustKey === ALL_CUSTOMERS_KEY) {
      targetContracts = graph.contracts.filter(
        (c) => c.contractKind === 'sale' || c.contractKind === 'purchase',
      )
      dealIdList = [...graph.dealsById.keys()]
    } else if (
      targetCustKey === STOCKPILE_PURCHASE_BUCKET_KEY ||
      targetCustKey === PENDING_ATTRIBUTION_BUCKET_KEY
    ) {
      targetContracts = (graph.contractsByCustomerKey.get(targetCustKey) ?? []).filter(
        (c) => c.contractKind === 'sale' || c.contractKind === 'purchase',
      )
      dealIdList = [...graph.dealPrimaryBucket.entries()]
        .filter(([, bucket]) => bucket === targetCustKey)
        .map(([did]) => did)
    } else if (targetCustKey.startsWith('group:') || targetCustKey.startsWith('entity:')) {
      const sales = graph.salesByCustomerKey.get(targetCustKey) ?? []
      const dealIds = graph.dealIdsByCustomerKey.get(targetCustKey) ?? new Set<string>()
      const purchases = collectCustomerPurchases(graph, targetCustKey, dealIds, sales)
      const dedup = new Map<string, EnrichedContract>()
      for (const s of sales) dedup.set(s.folioContractId, s)
      for (const p of purchases) dedup.set(p.folioContractId, p)
      targetContracts = [...dedup.values()]
      dealIdList = [...dealIds]
    } else {
      return {
        found: false,
        scopeLabel: scopeId,
        customerName: null,
        parentDeal: null,
        targetContracts: [],
        targetDealId: null,
      }
    }

    if (targetContracts.length === 0 && dealIdList.length === 0) {
      return {
        found: false,
        scopeLabel: scopeId,
        customerName: null,
        parentDeal: null,
        targetContracts: [],
        targetDealId: null,
      }
    }

    const custInfo = getCustomerDisplayInfo(targetCustKey, graph)
    return {
      found: true,
      scopeLabel: targetCustKey === ALL_CUSTOMERS_KEY ? '全部客户' : `${custInfo.name} · 全部子业务`,
      customerName: targetCustKey === ALL_CUSTOMERS_KEY ? '全部客户' : custInfo.name,
      parentDeal: null,
      targetContracts,
      targetDealId: null,
      targetDealIds: dealIdList,
    }
  }

  if (scopeKind === 'deal') {
    if (scopeId === UNGROUPED_SUB_BUSINESS_ID) {
      const ungrouped = graph.ungroupedContracts.filter(
        (c) =>
          !normalizedCustomer ||
          normalizedCustomer === ALL_CUSTOMERS_KEY ||
          c.resolvedCustomerKey === normalizedCustomer,
      )
      const custInfo = normalizedCustomer ? getCustomerDisplayInfo(normalizedCustomer, graph) : null
      return {
        found: true,
        scopeLabel: '未归组合同',
        customerName: custInfo?.name ?? null,
        parentDeal: null,
        targetContracts: ungrouped,
        targetDealId: null,
      }
    }

    const deal = graph.dealsById.get(scopeId)
    if (!deal) {
      return {
        found: false,
        scopeLabel: scopeId,
        customerName: null,
        parentDeal: null,
        targetContracts: [],
        targetDealId: null,
      }
    }

    let dealContracts = graph.contractsByDealId.get(deal.id) ?? []
    if (
      normalizedCustomer &&
      normalizedCustomer !== ALL_CUSTOMERS_KEY &&
      normalizedCustomer !== STOCKPILE_PURCHASE_BUCKET_KEY &&
      normalizedCustomer !== PENDING_ATTRIBUTION_BUCKET_KEY
    ) {
      // Slice multi-customer deal to the selected customer
      const saleInCust = dealContracts.filter(
        (c) => c.contractKind === 'sale' && c.resolvedCustomerKey === normalizedCustomer,
      )
      const saleInOtherCust = dealContracts.some(
        (c) => c.contractKind === 'sale' && c.resolvedCustomerKey !== normalizedCustomer,
      )
      if (saleInOtherCust) {
        const saleIdSet = new Set(saleInCust.map((s) => s.folioContractId))
        dealContracts = dealContracts.filter(
          (c) =>
            (c.contractKind === 'sale' && c.resolvedCustomerKey === normalizedCustomer) ||
            (c.contractKind === 'purchase' &&
              (c.resolvedCustomerKey === normalizedCustomer ||
                [...c.linkedSaleFolioIds].some((sid) => saleIdSet.has(sid)))),
        )
      }
    }

    const derivedCustName =
      normalizedCustomer && normalizedCustomer !== ALL_CUSTOMERS_KEY
        ? getCustomerDisplayInfo(normalizedCustomer, graph).name
        : deal.customerGroupName ??
          (graph.dealPrimaryBucket.get(deal.id)
            ? getCustomerDisplayInfo(graph.dealPrimaryBucket.get(deal.id)!, graph).name
            : null)

    return {
      found: true,
      scopeLabel: deal.name,
      customerName: derivedCustName,
      parentDeal: { id: deal.id, code: deal.code, name: deal.name },
      targetContracts: dealContracts,
      targetDealId: deal.id,
    }
  }

  // scopeKind === 'contract' (accept either folioContractId or legalContractId)
  const contract = graph.contractsByFolioId.get(scopeId) ?? graph.contractsByLegalId.get(scopeId)
  if (!contract) {
    return {
      found: false,
      scopeLabel: scopeId,
      customerName: null,
      parentDeal: null,
      targetContracts: [],
      targetDealId: null,
    }
  }
  const deal = contract.dealId ? graph.dealsById.get(contract.dealId) ?? null : null
  const custName =
    normalizedCustomer && normalizedCustomer !== ALL_CUSTOMERS_KEY
      ? getCustomerDisplayInfo(normalizedCustomer, graph).name
      : getCustomerDisplayInfo(contract.resolvedCustomerKey, graph).name

  return {
    found: true,
    scopeLabel: `${contract.code} · ${contract.title}`,
    customerName: custName,
    parentDeal: deal ? { id: deal.id, code: deal.code, name: deal.name } : null,
    targetContracts: [contract],
    targetDealId: deal?.id ?? null,
  }
}

export function findUnitPriceForContractProduct(
  contract: EnrichedContract | undefined,
  options: {
    productId: string | null
    contractProductId?: string | null
    contractLineId?: string | null
  },
): { unitPrice: number | string | null; agreedUnit: string | null; currency: string | null; missingReason: string | null } {
  if (!contract) return { unitPrice: null, agreedUnit: null, currency: null, missingReason: '缺少对应方向合同' }

  // 1. Exact contract_product_id / contract_line_id tier match
  if (options.contractProductId || options.contractLineId) {
    const exactLine = contract.lines.find(
      (l) =>
        (options.contractProductId && l.contractProductId === options.contractProductId) ||
        (options.contractLineId && l.contractLineId === options.contractLineId),
    )
    if (exactLine) {
      if (exactLine.unitPrice != null && exactLine.unitPrice !== '') {
        return {
          unitPrice: exactLine.unitPrice,
          agreedUnit: exactLine.agreedUnit,
          currency: contract.currency,
          missingReason: null,
        }
      }
      return {
        unitPrice: null,
        agreedUnit: exactLine.agreedUnit,
        currency: contract.currency,
        missingReason: '该档位未约定落定单价',
      }
    }
  }

  // 2. Product-level match ONLY when unambiguous (never blindly pick first tier across different prices!)
  if (contract.lines.length > 0) {
    const candidateLines = options.productId
      ? contract.lines.filter((l) => l.productId === options.productId)
      : contract.lines
    if (candidateLines.length > 0) {
      const pricedLines = candidateLines.filter((l) => l.unitPrice != null && l.unitPrice !== '')
      if (pricedLines.length === 0) {
        return { unitPrice: null, agreedUnit: null, currency: contract.currency, missingReason: '合同未约定落定单价' }
      }
      if (pricedLines.length < candidateLines.length) {
        return { unitPrice: null, agreedUnit: null, currency: contract.currency, missingReason: '同产品存在多档价格且未指定档位' }
      }
      const distinctPriceKeys = new Set(
        pricedLines.map((l) => `${Number(l.unitPrice)}::${(l.agreedUnit ?? '').trim()}`),
      )
      if (distinctPriceKeys.size > 1) {
        return { unitPrice: null, agreedUnit: null, currency: contract.currency, missingReason: '同产品存在多档单价，未指定具体档位' }
      }
      const uniqueLine = pricedLines[0]!
      return {
        unitPrice: uniqueLine.unitPrice,
        agreedUnit: uniqueLine.agreedUnit,
        currency: contract.currency,
        missingReason: null,
      }
    }
  }

  // 3. Header-level unit price fallback only when contract has no product lines
  if (
    contract.lines.length === 0 &&
    contract.headerPricingMode !== 'total_amount' &&
    contract.headerUnitPrice != null &&
    contract.headerUnitPrice !== ''
  ) {
    return {
      unitPrice: contract.headerUnitPrice,
      agreedUnit: contract.headerQuantityUnit,
      currency: contract.currency,
      missingReason: null,
    }
  }
  return { unitPrice: null, agreedUnit: null, currency: contract.currency, missingReason: '合同未约定落定单价' }
}

interface DealContractCoverage {
  dealsWithUnauthorizedContracts: Set<string>
  dealsWithStatusFilteredContracts: Set<string>
  authDealCustomerCount: (dealId: string) => number
  authAllGraph: LoadedCoreGraph
}

export interface BatchWarehouseSnapshot {
  warehouseId: string | null
  warehouseName: string | null
  shipToWarehouseName: string | null
  businessType?: string | null
  shipFromWarehouseKind?: string | null
  customerGroupId?: string | null
  customerEntityId?: string | null
  createdByAuthUserId?: string | null
  pickupDate?: string | null
  shippingDate?: string | null
  arrivalDate?: string | null
  receivingCompanyName?: string | null
  receiverName?: string | null
  receiverPhone?: string | null
  receiverAddress?: string | null
  notes?: string | null
}

export interface LineDetailSnapshot {
  pickupStatus: string | null
  receiptStatus: string | null
  varianceBoxQty: number | null
  varianceReason: string | null
}

export interface CustomerBusinessRequestCache {
  dealCoverage?: Map<string, Promise<DealContractCoverage>>
  targetLineIds?: Map<string, Promise<string[]>>
  batchWarehouses?: Map<string, BatchWarehouseSnapshot>
  lineDetails?: Map<string, LineDetailSnapshot>
  orderCostAllocs?: Map<string, Promise<Array<{ cost_item_id: string; fulfillment_line_id: string | null; legacy_execution_id: string | null }>>>
  executionRows?: Map<string, Promise<QueryResultRow[]>>
}

async function loadTargetFulfillmentLineIds(
  pool: Queryable,
  graph: LoadedCoreGraph,
  targetFolioIds: string[],
  hasDbDeleted: boolean,
  cache?: Map<string, Promise<string[]>>,
): Promise<string[]> {
  if (targetFolioIds.length === 0) return []
  if (graph.hasFulfillmentLoaded) {
    const lineSet = new Set<string>()
    for (const fid of targetFolioIds) {
      for (const lid of graph.fulfillmentByFolioContractId.get(fid)?.lineIds ?? []) {
        lineSet.add(lid)
      }
    }
    return [...lineSet]
  }
  const cacheKey = cache ? `${hasDbDeleted ? '1' : '0'}:${[...targetFolioIds].sort().join('\0')}` : null
  if (cache && cacheKey) {
    const existing = cache.get(cacheKey)
    if (existing) return existing
  }
  const pending = pool
    .query<QueryResultRow & { fulfillment_line_id: string }>(
      `SELECT DISTINCT ca.fulfillment_line_id
       FROM pacta.contract_allocations ca
       JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
       JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
       WHERE ca.folio_contract_id IN (${placeholders(targetFolioIds.length)})
         AND ca.allocation_status <> 'cancelled'
         AND db.fulfillment_status <> 'cancelled'
         ${hasDbDeleted ? 'AND db.deleted_at IS NULL' : ''}`,
      targetFolioIds,
    )
    .then((res) => res.rows.map((r) => String(r.fulfillment_line_id)))
  if (cache && cacheKey) {
    cache.set(cacheKey, pending)
  }
  return pending
}

/**
 * Status-independent contract coverage check over a bounded list of deal IDs.
 * Reuses `loadScopedGraph(pool, scope, 'all', { skipFulfillmentAndCosts: true })` so `owners` and
 * `customer_groups` authorization rules stay 100% single-sourced with zero drift.
 */
async function inspectDealContractCoverage(
  pool: Queryable,
  scope: CustomerBusinessScope,
  graph: LoadedCoreGraph,
  dealIds: Iterable<string>,
  options: {
    statusFilter: CustomerBusinessStatusFilter
    scopeKind: 'customer' | 'deal' | 'contract' | 'batch'
    scopeId: string
    cachedAuthAllGraph?: LoadedCoreGraph | null
    loadAuthAllGraph?: () => Promise<LoadedCoreGraph>
    dealCoverageCache?: Map<string, Promise<DealContractCoverage>>
    existing?: DealContractCoverage | null
  },
): Promise<DealContractCoverage> {
  const uniqueDealIds = [...new Set([...dealIds].filter(Boolean))]
  const coverageCacheKey =
    options.dealCoverageCache && !options.existing && uniqueDealIds.length > 0
      ? `${options.statusFilter}:${options.scopeKind}:${options.scopeId}:${[...uniqueDealIds].sort().join('\0')}`
      : null
  if (coverageCacheKey && options.dealCoverageCache) {
    const cached = options.dealCoverageCache.get(coverageCacheKey)
    if (cached) return cached
  }

  const run = async (): Promise<DealContractCoverage> => {
  const dealsWithUnauthorizedContracts = new Set<string>(
    options.existing?.dealsWithUnauthorizedContracts ?? [],
  )
  const dealsWithStatusFilteredContracts = new Set<string>(
    options.existing?.dealsWithStatusFilteredContracts ?? [],
  )

  if (uniqueDealIds.length === 0) {
    const fallbackGraph = options.cachedAuthAllGraph ?? options.existing?.authAllGraph ?? graph
    return {
      dealsWithUnauthorizedContracts,
      dealsWithStatusFilteredContracts,
      authDealCustomerCount: (did) => fallbackGraph.dealCustomerKeys.get(did)?.size ?? 0,
      authAllGraph: fallbackGraph,
    }
  }

  const isAllCustomersScope =
    options.scopeKind === 'customer' && normalizeCustomerKey(options.scopeId) === ALL_CUSTOMERS_KEY

  // Fast-path reuse when current graph already holds full-status authorized contracts for these deals
  // (also guarantees zero unbounded table scans on single-contract/single-deal global drawers)
  const canReuseGraphAsAuthAll =
    options.statusFilter === 'all' &&
    (isAllCustomersScope ||
      (scope.mode === 'all' &&
        (options.scopeKind === 'deal' ||
          options.scopeKind === 'customer' ||
          options.scopeKind === 'contract' ||
          options.scopeKind === 'batch')))

  let authAllGraph = options.cachedAuthAllGraph ?? options.existing?.authAllGraph ?? null
  if (!authAllGraph) {
    if (canReuseGraphAsAuthAll) {
      authAllGraph = graph
    } else if (options.loadAuthAllGraph) {
      authAllGraph = await options.loadAuthAllGraph()
    } else if (scope.mode === 'all' && options.scopeKind === 'deal' && options.scopeId !== UNGROUPED_SUB_BUSINESS_ID) {
      authAllGraph = await loadScopedGraph(pool, scope, 'all', {
        anchorDealId: options.scopeId,
        skipFulfillmentAndCosts: true,
      })
    } else if (scope.mode === 'all' && options.scopeKind === 'customer' && !isAllCustomersScope) {
      authAllGraph = await loadScopedGraph(pool, scope, 'all', {
        targetCustomerKey: normalizeCustomerKey(options.scopeId),
        skipFulfillmentAndCosts: true,
      })
    } else {
      authAllGraph = await loadScopedGraph(pool, scope, 'all', {
        skipFulfillmentAndCosts: true,
      })
    }
  }

  // Global mode with statusFilter === 'all' on all-customers/contract/batch cannot have unauthorized or status-filtered contracts
  const skipDbCheck =
    scope.mode === 'all' &&
    options.statusFilter === 'all' &&
    (isAllCustomersScope || options.scopeKind === 'contract' || options.scopeKind === 'batch')

  if (!skipDbCheck && (await safeCoreTableExists(pool, 'public', 'legal_contracts'))) {
    const hasFolioTable = await safeCoreTableExists(pool, 'folio', 'contracts')
    const lcRes = await pool.query<
      QueryResultRow & {
        deal_id: string
        legal_contract_id: string
        folio_contract_id: string | null
        folio_status: string | null
      }
    >(
      `SELECT lc.deal_id,
              lc.id AS legal_contract_id,
              lc.folio_contract_id,
              ${hasFolioTable ? 'fc.status AS folio_status' : 'NULL::text AS folio_status'}
       FROM public.legal_contracts lc
       ${hasFolioTable ? 'LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id' : ''}
       WHERE lc.deal_id IN (${placeholders(uniqueDealIds.length)})`,
      uniqueDealIds,
    )
    for (const r of lcRes.rows) {
      const did = String(r.deal_id)
      const fStatus = r.folio_status ? String(r.folio_status) : null
      if (fStatus === 'deleted') continue
      const fid = r.folio_contract_id ? String(r.folio_contract_id) : null
      const lid = String(r.legal_contract_id)
      const isAuthorized = fid
        ? authAllGraph.contractsByFolioId.has(fid)
        : authAllGraph.contractsByLegalId.has(lid)
      if (!isAuthorized) {
        if (scope.mode !== 'all') {
          dealsWithUnauthorizedContracts.add(did)
        }
        continue
      }
      const inCurrentGraph = fid
        ? graph.contractsByFolioId.has(fid)
        : graph.contractsByLegalId.has(lid)
      if (!inCurrentGraph) {
        dealsWithStatusFilteredContracts.add(did)
      }
    }
  }

  return {
    dealsWithUnauthorizedContracts,
    dealsWithStatusFilteredContracts,
    authDealCustomerCount: (did) => authAllGraph.dealCustomerKeys.get(did)?.size ?? 0,
    authAllGraph,
  }
  }

  const promise = run()
  if (coverageCacheKey && options.dealCoverageCache) {
    options.dealCoverageCache.set(coverageCacheKey, promise)
  }
  return promise
}

/**
 * Bounded drawer query for Fulfillment Orders (native Pacta fulfillment_lines + legacy public.executions deduplicated).
 */
export async function queryCustomerBusinessOrders(
  pool: Queryable,
  scope: CustomerBusinessScope,
  options: {
    scopeKind: 'customer' | 'deal' | 'contract' | 'batch'
    scopeId: string
    customerKey?: string | null
    statusFilter?: CustomerBusinessStatusFilter
    /** Internal single-request reuse hint: skips reloading the scoped graph when caller already loaded it. */
    preloadedGraph?: LoadedCoreGraph
    /** Internal single-request reuse hint for status-independent deal coverage checks. */
    preloadedAuthAllGraph?: LoadedCoreGraph | (() => Promise<LoadedCoreGraph>)
    /** Internal single-request coalescing cache shared across orders & costs within one lineage query. */
    requestCache?: CustomerBusinessRequestCache
    /** Optional internal flag: skip order finance micro-status projection query when caller does not expose financeStatus. */
    includeFinanceStatus?: boolean
    /** Optional internal flag: skip order-level costCount query when caller computes costCount from costsPayload. */
    includeOrderCostCount?: boolean
  },
): Promise<CustomerBusinessOrdersPayload | null> {
  if (isScopeEmpty(scope)) return null
  if (!isCustomerKeyAllowedByScope(options.customerKey, scope)) return null
  if (options.scopeKind === 'customer') {
    const normCust = normalizeCustomerKey(options.scopeId)
    if (!normCust) return null
    if (!isCustomerKeyAllowedByScope(normCust, scope)) return null
  }
  const statusFilter: CustomerBusinessStatusFilter = options.statusFilter ?? 'all'
  const effectiveTargetCustKey =
    options.scopeKind === 'customer' ? normalizeCustomerKey(options.scopeId) : (options.customerKey ?? null)
  const graph =
    options.preloadedGraph ??
    (await loadScopedGraph(pool, scope, statusFilter, {
      anchorContractId: options.scopeKind === 'contract' ? options.scopeId : null,
      anchorDealId: options.scopeKind === 'deal' ? options.scopeId : null,
      anchorBatchId: options.scopeKind === 'batch' ? options.scopeId : null,
      targetCustomerKey: effectiveTargetCustKey,
      skipFulfillmentAndCosts: true,
    }))
  if (!isCustomerKeyAllowedByScope(options.customerKey, scope, graph)) return null
  if (options.scopeKind === 'customer' && !isCustomerKeyAllowedByScope(effectiveTargetCustKey, scope, graph)) {
    return null
  }

  const hasPactaAllocs = await safeCoreTableExists(pool, 'pacta', 'contract_allocations')
  const hasPactaLines = await safeCoreTableExists(pool, 'pacta', 'fulfillment_lines')
  const hasPactaBatches = await safeCoreTableExists(pool, 'pacta', 'dispatch_batches')
  const hasPactaVehicles = await safeCoreTableExists(pool, 'pacta', 'vehicle_groups')
  const hasPactaProjections = await safeCoreTableExists(pool, 'pacta', 'order_finance_status_projections')
  const hasExecutions = await safeCoreTableExists(pool, 'public', 'executions')
  const hasOtherCostAllocs = await safeCoreTableExists(pool, 'public', 'other_cost_order_allocations')
  const hasOtherCosts = await safeCoreTableExists(pool, 'public', 'other_cost_items')

  let anchor: ReturnType<typeof resolveAnchorContracts>
  let batchRestrictedLineIds: string[] | null = null

  if (options.scopeKind === 'batch') {
    if (!hasPactaAllocs || !hasPactaLines || !hasPactaBatches) return null
    const dbCols = await safeCoreTableColumns(pool, 'pacta', 'dispatch_batches')
    const hasDbDeleted = dbCols.has('deleted_at')
    const batchRes = await pool.query<QueryResultRow & { id: string; code: string }>(
      `SELECT id, code FROM pacta.dispatch_batches
       WHERE id = $1 AND fulfillment_status <> 'cancelled' ${hasDbDeleted ? 'AND deleted_at IS NULL' : ''}`,
      [options.scopeId],
    )
    const batchRow = batchRes.rows[0]
    if (!batchRow) return null
    const lineAllocRes = await pool.query<QueryResultRow & { fulfillment_line_id: string; folio_contract_id: string }>(
      `SELECT ca.fulfillment_line_id, ca.folio_contract_id
       FROM pacta.contract_allocations ca
       JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
       WHERE fl.dispatch_batch_id = $1
         AND ca.allocation_status <> 'cancelled'`,
      [options.scopeId],
    )
    const visibleLineSet = new Set<string>()
    const visibleContractMap = new Map<string, EnrichedContract>()
    for (const r of lineAllocRes.rows) {
      const c = graph.contractsByFolioId.get(String(r.folio_contract_id))
      if (!c) continue
      visibleLineSet.add(String(r.fulfillment_line_id))
      visibleContractMap.set(c.folioContractId, c)
    }
    if (visibleLineSet.size === 0) return null
    batchRestrictedLineIds = [...visibleLineSet]
    const visibleContracts = [...visibleContractMap.values()]
    const visibleSaleContracts = visibleContracts.filter((c) => c.contractKind === 'sale')
    const primaryContract = visibleSaleContracts[0] ?? visibleContracts[0]!
    const uniqueDealIds = new Set(
      visibleContracts.map((c) => c.dealId).filter((did): did is string => Boolean(did && graph.dealsById.has(did))),
    )
    const singleDeal = uniqueDealIds.size === 1 ? graph.dealsById.get([...uniqueDealIds][0]!) ?? null : null
    const normalizedCustomer = options.customerKey ? normalizeCustomerKey(options.customerKey) : null
    const custName =
      normalizedCustomer && normalizedCustomer !== ALL_CUSTOMERS_KEY
        ? getCustomerDisplayInfo(normalizedCustomer, graph).name
        : getCustomerDisplayInfo(primaryContract.resolvedCustomerKey, graph).name
    anchor = {
      found: true,
      scopeLabel: String(batchRow.code || batchRow.id),
      customerName: custName,
      parentDeal: singleDeal ? { id: singleDeal.id, code: singleDeal.code, name: singleDeal.name } : null,
      targetContracts: visibleContracts,
      targetDealId: singleDeal?.id ?? null,
    }
  } else {
    anchor = resolveAnchorContracts(graph, options.scopeKind, options.scopeId, options.customerKey)
    if (!anchor.found) return null
  }

  const targetFolioIds = anchor.targetContracts.map((c) => c.folioContractId)
  const targetLegalIds = anchor.targetContracts
    .map((c) => c.legalContractId)
    .filter((id): id is string => Boolean(id))

  const orders: PanoramaOrderRow[] = []
  const seenLineIds = new Set<string>()
  const lineIdToOrderIndex = new Map<string, number>()

  // 1. Native Pacta fulfillment lines
  if (hasPactaAllocs && hasPactaLines && hasPactaBatches && (targetFolioIds.length > 0 || (batchRestrictedLineIds && batchRestrictedLineIds.length > 0))) {
    const [dbCols, caCols] = await Promise.all([
      safeCoreTableColumns(pool, 'pacta', 'dispatch_batches'),
      safeCoreTableColumns(pool, 'pacta', 'contract_allocations'),
    ])
    const hasDbDeleted = dbCols.has('deleted_at')
    const hasCaProductId = caCols.has('folio_contract_product_id')
    const hasCaCostSource = caCols.has('cost_source_mode')
    const hasCaTargetWh = caCols.has('target_warehouse_folio_id')
    const hasCaSplitSeq = caCols.has('split_sequence')

    // Step 1a: Find matching fulfillment lines touching the anchor contracts (or restricted to anchor batch)
    let matchedLineIds: string[]
    if (batchRestrictedLineIds) {
      matchedLineIds = batchRestrictedLineIds
    } else {
      matchedLineIds = await loadTargetFulfillmentLineIds(
        pool,
        graph,
        targetFolioIds,
        hasDbDeleted,
        options.requestCache?.targetLineIds,
      )
    }

    const flCols = await safeCoreTableColumns(pool, 'pacta', 'fulfillment_lines')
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
    const hasArrivalDate = dbCols.has('arrival_date')
    const hasReceivingCo = dbCols.has('receiving_company_name')
    const hasReceiverName = dbCols.has('receiver_name')
    const hasReceiverPhone = dbCols.has('receiver_phone')
    const hasReceiverAddr = dbCols.has('receiver_address')
    const hasNotes = dbCols.has('notes')
    const hasFlVarBox = flCols.has('variance_box_qty')
    const hasFlVarReason = flCols.has('variance_reason')

    // Step 1b: Load ALL non-cancelled allocations on those matched lines (so multi-contract splits are never truncated)
    const allocRows =
      matchedLineIds.length === 0
        ? []
        : (
            await pool.query<QueryResultRow>(
              `SELECT ca.id AS allocation_id, ca.fulfillment_line_id, ca.contract_direction, ca.folio_contract_id,
                      ${hasCaProductId ? 'ca.folio_contract_product_id' : 'NULL::text AS folio_contract_product_id'},
                      ${hasCaCostSource ? 'ca.cost_source_mode' : 'NULL::text AS cost_source_mode'},
                      ${hasCaTargetWh ? 'ca.target_warehouse_folio_id' : 'NULL::text AS target_warehouse_folio_id'},
                      ${hasCaSplitSeq ? 'ca.split_sequence' : '0 AS split_sequence'},
                      ca.allocated_ordered_box_qty, ca.allocated_ordered_qty_ton,
                      ca.allocated_pickup_box_qty, ca.allocated_pickup_qty_ton,
                      ca.allocated_received_box_qty, ca.allocated_received_qty_ton,
                      fl.dispatch_batch_id, fl.vehicle_group_id, fl.product_id, fl.package_unit,
                      fl.ordered_box_qty, fl.ordered_qty_ton, fl.pickup_box_qty, fl.pickup_qty_ton,
                      fl.received_box_qty, fl.received_qty_ton, fl.pickup_status, fl.receipt_status,
                      ${hasFlVarBox ? 'fl.variance_box_qty' : 'NULL::integer AS variance_box_qty'},
                      ${hasFlVarReason ? 'fl.variance_reason' : 'NULL::text AS variance_reason'},
                      db.code AS batch_code, db.fulfillment_status, db.order_date, db.pickup_date,
                      db.shipping_date, db.actual_received_date,
                      ${hasArrivalDate ? 'db.arrival_date' : 'NULL::text AS arrival_date'},
                      ${hasBusinessType ? 'db.business_type' : 'NULL::text AS business_type'},
                      ${hasWhKind ? 'db.ship_from_warehouse_kind' : 'NULL::text AS ship_from_warehouse_kind'},
                      ${hasCustGroupId ? 'db.customer_group_id' : 'NULL::text AS customer_group_id'},
                      ${hasCustEntityId ? 'db.customer_entity_id' : 'NULL::text AS customer_entity_id'},
                      ${hasCreatedBy ? 'db.created_by_auth_user_id' : 'NULL::text AS created_by_auth_user_id'},
                      ${hasReceivingCo ? 'db.receiving_company_name' : 'NULL::text AS receiving_company_name'},
                      ${hasReceiverName ? 'db.receiver_name' : 'NULL::text AS receiver_name'},
                      ${hasReceiverPhone ? 'db.receiver_phone' : 'NULL::text AS receiver_phone'},
                      ${hasReceiverAddr ? 'db.receiver_address' : 'NULL::text AS receiver_address'},
                      ${hasNotes ? 'db.notes' : 'NULL::text AS notes'},
                      ${hasWhId ? 'db.ship_from_warehouse_id' : 'NULL::text AS ship_from_warehouse_id'},
                      ${hasWhRaw ? 'db.ship_from_warehouse_raw' : 'NULL::text AS ship_from_warehouse_raw'},
                      ${hasShipToId ? 'db.ship_to_location_id' : 'NULL::text AS ship_to_location_id'},
                      ${hasShipToRaw ? 'db.ship_to_warehouse_raw' : 'NULL::text AS ship_to_warehouse_raw'},
                      ${hasDestCity ? 'db.destination_city' : 'NULL::text AS destination_city'},
                      ${hasPactaVehicles ? 'vg.code AS vehicle_group_code, vg.vehicle_number' : 'NULL::text AS vehicle_group_code, NULL::text AS vehicle_number'}
               FROM pacta.contract_allocations ca
               JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
               JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
               ${hasPactaVehicles ? 'LEFT JOIN pacta.vehicle_groups vg ON vg.id = fl.vehicle_group_id' : ''}
               WHERE ca.fulfillment_line_id IN (${placeholders(matchedLineIds.length)})
                 AND ca.allocation_status <> 'cancelled'
                 AND db.fulfillment_status <> 'cancelled'
                 ${hasDbDeleted ? 'AND db.deleted_at IS NULL' : ''}
               ORDER BY COALESCE(db.shipping_date, db.pickup_date, db.order_date) DESC NULLS LAST, db.code DESC, ca.split_sequence ASC, ca.id ASC`,
              matchedLineIds,
            )
          ).rows

    const trimStr = (val: unknown): string | null =>
      typeof val === 'string' && val.trim().length > 0 ? val.trim() : null

    if (options.requestCache?.batchWarehouses) {
      for (const r of allocRows) {
        const bid = r.dispatch_batch_id ? String(r.dispatch_batch_id) : null
        if (!bid || options.requestCache.batchWarehouses.has(bid)) continue
        const whId = r.ship_from_warehouse_id ? String(r.ship_from_warehouse_id) : null
        const whRaw = trimStr(r.ship_from_warehouse_raw)
        const whName = (whId ? (graph.catalog.locationsById.get(whId)?.name ?? null) : null) ?? whRaw
        const shipToId = r.ship_to_location_id ? String(r.ship_to_location_id) : null
        const shipToRaw = trimStr(r.ship_to_warehouse_raw)
        const destCity = trimStr(r.destination_city)
        const shipToName =
          (shipToId ? (graph.catalog.locationsById.get(shipToId)?.name ?? null) : null) ?? shipToRaw ?? destCity
        options.requestCache.batchWarehouses.set(bid, {
          warehouseId: whId,
          warehouseName: whName,
          shipToWarehouseName: shipToName,
          businessType: trimStr(r.business_type),
          shipFromWarehouseKind: trimStr(r.ship_from_warehouse_kind),
          customerGroupId: r.customer_group_id ? String(r.customer_group_id) : null,
          customerEntityId: r.customer_entity_id ? String(r.customer_entity_id) : null,
          createdByAuthUserId: trimStr(r.created_by_auth_user_id),
          pickupDate: toDateOnly(r.pickup_date),
          shippingDate: toDateOnly(r.shipping_date),
          arrivalDate: toDateOnly(r.arrival_date),
          receivingCompanyName: trimStr(r.receiving_company_name),
          receiverName: trimStr(r.receiver_name),
          receiverPhone: trimStr(r.receiver_phone),
          receiverAddress: trimStr(r.receiver_address),
          notes: trimStr(r.notes),
        })
      }
    }

    if (options.requestCache?.lineDetails) {
      for (const r of allocRows) {
        const lid = r.fulfillment_line_id ? String(r.fulfillment_line_id) : null
        if (!lid || options.requestCache.lineDetails.has(lid)) continue
        options.requestCache.lineDetails.set(lid, {
          pickupStatus: trimStr(r.pickup_status),
          receiptStatus: trimStr(r.receipt_status),
          varianceBoxQty: toNumberOrNull(r.variance_box_qty),
          varianceReason: trimStr(r.variance_reason),
        })
      }
    }

    // Group ALL allocations by fulfillment_line_id
    const byLine = new Map<string, QueryResultRow[]>()
    for (const r of allocRows) {
      const lid = String(r.fulfillment_line_id)
      const list = byLine.get(lid) ?? []
      list.push(r)
      byLine.set(lid, list)
    }

    const targetFolioSet = new Set(targetFolioIds)

    for (const [lineId, rows] of byLine.entries()) {
      seenLineIds.add(lineId)
      const first = rows[0]!
      const productId = first.product_id ? String(first.product_id) : null
      const productName = productId ? (graph.catalog.productsById.get(productId)?.name ?? productId) : '未指定产品'
      const pkgUnit = first.package_unit ? String(first.package_unit) : '箱'

      // Build complete authorized purchase & sale allocation lists (strictly masking out-of-scope contracts)
      const purchaseAllocations: PanoramaOrderContractAllocation[] = []
      const saleAllocations: PanoramaOrderContractAllocation[] = []
      let maskedPurchaseAllocationCount = 0
      let maskedSaleAllocationCount = 0

      for (const r of rows) {
        const direction: 'purchase' | 'sale' = r.contract_direction === 'purchase' ? 'purchase' : 'sale'
        const fid = String(r.folio_contract_id)
        const contract = graph.contractsByFolioId.get(fid)
        if (!contract) {
          if (direction === 'purchase') maskedPurchaseAllocationCount += 1
          else maskedSaleAllocationCount += 1
          continue
        }
        const aOrderedBox = toNumberOrNull(r.allocated_ordered_box_qty)
        const aPickupBox = toNumberOrNull(r.allocated_pickup_box_qty)
        const aReceivedBox = toNumberOrNull(r.allocated_received_box_qty)
        const aOrderedTon = toNumberOrNull(r.allocated_ordered_qty_ton)
        const aPickupTon = toNumberOrNull(r.allocated_pickup_qty_ton)
        const aReceivedTon = toNumberOrNull(r.allocated_received_qty_ton)
        const cpid = r.folio_contract_product_id ? String(r.folio_contract_product_id) : null
        const tierMeta = cpid ? graph.contractProductMetaById.get(cpid) : undefined
        const aPricing = findUnitPriceForContractProduct(contract, {
          productId,
          contractProductId: cpid,
        })
        const aAmt = computeOrderContractAmountFen({
          quantity: aReceivedBox ?? aPickupBox ?? aOrderedBox,
          quantityUnit: pkgUnit,
          qtyTon: aReceivedTon ?? aPickupTon ?? aOrderedTon,
          contractUnitPrice: aPricing.unitPrice,
          contractAgreedUnit: aPricing.agreedUnit,
          currency: aPricing.currency,
        })
        const whId = r.target_warehouse_folio_id ? String(r.target_warehouse_folio_id) : null
        const allocItem: PanoramaOrderContractAllocation = {
          allocationId: String(r.allocation_id ?? `${lineId}:${fid}`),
          direction,
          isMaskedOutOfScope: false,
          folioContractId: contract.folioContractId,
          legalContractId: contract.legalContractId,
          contractCode: contract.code,
          contractTitle: contract.title,
          counterpartyName: contract.counterpartyEntityNames.length > 0 ? contract.counterpartyEntityNames.join('、') : null,
          tierLabel: tierMeta?.tierLabel ?? null,
          orderedBoxQty: aOrderedBox,
          pickupBoxQty: aPickupBox,
          receivedBoxQty: aReceivedBox,
          orderedQtyTon: aOrderedTon,
          pickupQtyTon: aPickupTon,
          receivedQtyTon: aReceivedTon,
          currency: aAmt.currency,
          unitPrice: aPricing.unitPrice != null && aPricing.unitPrice !== '' ? String(aPricing.unitPrice) : null,
          amount: aAmt.amountText,
          amountMissingReason: aAmt.amountText === null ? (aPricing.missingReason ?? aAmt.missingReason) : null,
          costSourceMode:
            r.cost_source_mode === 'warehouse_pool_mwac'
              ? 'warehouse_pool_mwac'
              : r.cost_source_mode === 'contract_tier'
                ? 'contract_tier'
                : null,
          targetWarehouseName: whId ? (graph.catalog.locationsById.get(whId)?.name ?? null) : null,
        }
        if (direction === 'purchase') purchaseAllocations.push(allocItem)
        else saleAllocations.push(allocItem)
      }

      const inTargetRows = rows.filter((r) => targetFolioSet.has(String(r.folio_contract_id)))
      const saleAlloc = inTargetRows.find((r) => r.contract_direction === 'sale') ?? rows.find((r) => r.contract_direction === 'sale' && graph.contractsByFolioId.has(String(r.folio_contract_id)))
      const purchaseAlloc = inTargetRows.find((r) => r.contract_direction === 'purchase') ?? rows.find((r) => r.contract_direction === 'purchase' && graph.contractsByFolioId.has(String(r.folio_contract_id)))
      const saleContract = saleAlloc ? graph.contractsByFolioId.get(String(saleAlloc.folio_contract_id)) : undefined
      const purchaseContract = purchaseAlloc ? graph.contractsByFolioId.get(String(purchaseAlloc.folio_contract_id)) : undefined

      // Strictly isolate sale vs purchase direction and sum ALL in-scope matching allocations on this line
      // (never truncate to allocations[0] when a deal or contract has multiple allocations on the same line!)
      const targetSaleAllocs = saleAllocations.filter(
        (a) => a.folioContractId !== null && targetFolioSet.has(a.folioContractId),
      )
      const targetPurchaseAllocs = purchaseAllocations.filter(
        (a) => a.folioContractId !== null && targetFolioSet.has(a.folioContractId),
      )
      const summaryDirection: 'purchase' | 'sale' =
        options.scopeKind === 'contract'
          ? (anchor.targetContracts[0]?.contractKind === 'purchase'
              ? 'purchase'
              : targetSaleAllocs.length > 0
                ? 'sale'
                : 'purchase')
          : (targetSaleAllocs.length > 0 ? 'sale' : 'purchase')
      const summaryAllocs: PanoramaOrderContractAllocation[] =
        summaryDirection === 'purchase' ? targetPurchaseAllocs : targetSaleAllocs

      const totalVisibleInDirection =
        summaryDirection === 'purchase' ? purchaseAllocations.length : saleAllocations.length
      const allowLineFallback =
        maskedPurchaseAllocationCount === 0 &&
        maskedSaleAllocationCount === 0 &&
        summaryAllocs.length === totalVisibleInDirection

      const orderedBox = sumScopedLineField(
        summaryAllocs.map((a) => a.orderedBoxQty),
        toNumberOrNull(first.ordered_box_qty),
        { allowLineFallback },
      )
      const pickupBox = sumScopedLineField(
        summaryAllocs.map((a) => a.pickupBoxQty),
        toNumberOrNull(first.pickup_box_qty),
        { allowLineFallback },
      )
      const receivedBox = sumScopedLineField(
        summaryAllocs.map((a) => a.receivedBoxQty),
        toNumberOrNull(first.received_box_qty),
        { allowLineFallback },
      )
      const orderedTon = sumScopedLineField(
        summaryAllocs.map((a) => a.orderedQtyTon),
        toNumberOrNull(first.ordered_qty_ton),
        { allowLineFallback, round: true },
      )
      const pickupTon = sumScopedLineField(
        summaryAllocs.map((a) => a.pickupQtyTon),
        toNumberOrNull(first.pickup_qty_ton),
        { allowLineFallback, round: true },
      )
      const receivedTon = sumScopedLineField(
        summaryAllocs.map((a) => a.receivedQtyTon),
        toNumberOrNull(first.received_qty_ton),
        { allowLineFallback, round: true },
      )

      let orderCurrency: string | null = null
      let orderAmountText: string | null = null
      let orderMissingReason: string | null = null

      if (summaryAllocs.length === 0) {
        orderMissingReason = '缺少对应方向合同'
      } else {
        const currencies = new Set<string>()
        let totalFen = 0n
        let firstMissingReason: string | null = null
        let hasMissing = false
        for (const item of summaryAllocs) {
          if (item.amount === null || !item.currency) {
            hasMissing = true
            if (!firstMissingReason) firstMissingReason = item.amountMissingReason ?? '合同未约定落定单价'
          } else {
            currencies.add(item.currency)
            totalFen += parseMoneyToFen(item.amount)
          }
        }
        if (hasMissing) {
          orderCurrency = currencies.size === 1 ? [...currencies][0]! : (summaryAllocs[0]?.currency ?? null)
          orderAmountText = null
          orderMissingReason = firstMissingReason
        } else if (currencies.size > 1) {
          orderCurrency = null
          orderAmountText = null
          orderMissingReason = '同行多份合同币种不同，请展开明细查看'
        } else {
          orderCurrency = [...currencies][0] ?? null
          orderAmountText = orderCurrency ? formatFenToMoney(totalFen) : null
          orderMissingReason = orderAmountText === null ? '合同缺少币种' : null
        }
      }

      const dealId = saleContract?.dealId ?? purchaseContract?.dealId ?? anchor.targetDealId
      const deal = dealId ? graph.dealsById.get(dealId) ?? null : null

      const hasSale = saleAllocations.length > 0 || maskedSaleAllocationCount > 0
      const hasPurchase = purchaseAllocations.length > 0 || maskedPurchaseAllocationCount > 0

      lineIdToOrderIndex.set(lineId, orders.length)
      orders.push({
        id: `line:${lineId}`,
        sourceKind: 'pacta_line',
        dispatchBatchId: first.dispatch_batch_id ? String(first.dispatch_batch_id) : null,
        batchCode: String(first.batch_code ?? ''),
        vehicleGroupId: first.vehicle_group_id ? String(first.vehicle_group_id) : null,
        vehicleGroupCode: first.vehicle_group_code ? String(first.vehicle_group_code) : null,
        vehicleNumber: first.vehicle_number ? String(first.vehicle_number) : null,
        fulfillmentLineId: lineId,
        executionId: null,
        dispatchDate: toDateOnly(first.shipping_date) ?? toDateOnly(first.pickup_date) ?? toDateOnly(first.order_date),
        actualReceivedDate: toDateOnly(first.actual_received_date),
        productId,
        productName,
        packageUnit: pkgUnit,
        orderedBoxQty: orderedBox,
        pickupBoxQty: pickupBox,
        receivedBoxQty: receivedBox,
        orderedQtyTon: orderedTon,
        pickupQtyTon: pickupTon,
        receivedQtyTon: receivedTon,
        contractDirection:
          hasSale && hasPurchase ? 'both' : hasSale ? 'sale' : hasPurchase ? 'purchase' : 'other',
        saleContractId: saleContract?.folioContractId ?? null,
        saleContractCode: saleContract?.code ?? null,
        purchaseContractId: purchaseContract?.folioContractId ?? null,
        purchaseContractCode: purchaseContract?.code ?? null,
        purchaseAllocations,
        saleAllocations,
        maskedPurchaseAllocationCount,
        maskedSaleAllocationCount,
        dealId: deal?.id ?? null,
        dealName: deal?.name ?? null,
        currency: orderCurrency,
        orderContractAmount: orderAmountText,
        orderAmountMissingReason: orderMissingReason,
        costCount: 0,
        fulfillmentStatus: String(first.fulfillment_status ?? 'ordered'),
        receiptStatus: String(first.receipt_status ?? 'pending_receipt'),
        financeStatus: null,
      })
    }
  }

  // 2. Legacy public.executions (merge executionId into matching Pacta lines, append pure legacy executions)
  const seenExecIds = new Set<string>()
  const isAllCustomersScope =
    options.scopeKind === 'customer' && normalizeCustomerKey(options.scopeId) === ALL_CUSTOMERS_KEY
  const execDealIdsToInspect =
    options.scopeKind === 'customer'
      ? (anchor.targetDealIds ?? [])
      : options.scopeKind === 'deal' && anchor.targetDealId
        ? [anchor.targetDealId]
        : []
  const preloadedAuthAllGraphObj =
    typeof options.preloadedAuthAllGraph === 'function' ? undefined : options.preloadedAuthAllGraph
  const preloadedAuthAllGraphLoader =
    typeof options.preloadedAuthAllGraph === 'function' ? options.preloadedAuthAllGraph : undefined
  const execDealCoverage = await inspectDealContractCoverage(pool, scope, graph, execDealIdsToInspect, {
    statusFilter,
    scopeKind: options.scopeKind,
    scopeId: options.scopeId,
    cachedAuthAllGraph: preloadedAuthAllGraphObj,
    loadAuthAllGraph: preloadedAuthAllGraphLoader,
    dealCoverageCache: options.requestCache?.dealCoverage,
  })
  const customerScopedDealIdsForExec =
    options.scopeKind === 'customer'
      ? (anchor.targetDealIds ?? []).filter((did) => {
          if (execDealCoverage.dealsWithUnauthorizedContracts.has(did)) return false
          if (execDealCoverage.dealsWithStatusFilteredContracts.has(did)) return false
          if (!isAllCustomersScope && execDealCoverage.authDealCustomerCount(did) > 1) return false
          return true
        })
      : []
  const normalizedReqCustomer = options.customerKey ? normalizeCustomerKey(options.customerKey) : null
  const singleCustomerSliceKey =
    options.scopeKind === 'customer' && !isAllCustomersScope
      ? effectiveTargetCustKey
      : options.scopeKind === 'deal' &&
          normalizedReqCustomer &&
          normalizedReqCustomer !== ALL_CUSTOMERS_KEY &&
          normalizedReqCustomer !== STOCKPILE_PURCHASE_BUCKET_KEY &&
          normalizedReqCustomer !== PENDING_ATTRIBUTION_BUCKET_KEY
        ? normalizedReqCustomer
        : null
  if (
    hasExecutions &&
    (targetLegalIds.length > 0 ||
      (options.scopeKind === 'deal' && anchor.targetDealId) ||
      customerScopedDealIdsForExec.length > 0 ||
      seenLineIds.size > 0)
  ) {
    const execCols = await safeCoreTableColumns(pool, 'public', 'executions')
    const hasExecDeleted = execCols.has('deleted_at')
    const hasPactaLineCol = execCols.has('pacta_fulfillment_line_id')
    const conds: string[] = []
    const params: unknown[] = []
    if (options.scopeKind !== 'batch' && targetLegalIds.length > 0) {
      const start = params.length + 1
      params.push(...targetLegalIds)
      const ph = placeholders(targetLegalIds.length, start)
      conds.push(`sale_contract_id IN (${ph}) OR purchase_contract_id IN (${ph})`)
    }
    if (options.scopeKind === 'deal' && anchor.targetDealId) {
      params.push(anchor.targetDealId)
      conds.push(`deal_id = $${params.length}`)
    } else if (customerScopedDealIdsForExec.length > 0) {
      const start = params.length + 1
      params.push(...customerScopedDealIdsForExec)
      conds.push(`deal_id IN (${placeholders(customerScopedDealIdsForExec.length, start)})`)
    }
    if (hasPactaLineCol && seenLineIds.size > 0) {
      const lineArr = [...seenLineIds]
      const start = params.length + 1
      params.push(...lineArr)
      conds.push(`pacta_fulfillment_line_id IN (${placeholders(lineArr.length, start)})`)
    }

    if (conds.length > 0) {
      const execCacheKey = options.requestCache?.executionRows
        ? [
            hasExecDeleted ? '1' : '0',
            hasPactaLineCol ? '1' : '0',
            options.scopeKind !== 'batch' ? [...targetLegalIds].sort().join(',') : '',
            options.scopeKind === 'deal' && anchor.targetDealId
              ? anchor.targetDealId
              : [...customerScopedDealIdsForExec].sort().join(','),
            hasPactaLineCol ? [...seenLineIds].sort().join(',') : '',
          ].join('|')
        : null
      const cachedExec =
        execCacheKey && options.requestCache?.executionRows
          ? options.requestCache.executionRows.get(execCacheKey)
          : undefined
      const execPromise =
        cachedExec ??
        pool
          .query<QueryResultRow>(
            `SELECT id, deal_id, sale_contract_id, purchase_contract_id, reference, execution_date, quantity,
                    ${hasPactaLineCol ? 'pacta_fulfillment_line_id' : 'NULL::text AS pacta_fulfillment_line_id'},
                    ${execCols.has('pacta_batch_code') ? 'pacta_batch_code' : 'NULL::text AS pacta_batch_code'},
                    ${execCols.has('pacta_vehicle_group_code') ? 'pacta_vehicle_group_code' : 'NULL::text AS pacta_vehicle_group_code'},
                    ${execCols.has('product_id') ? 'product_id' : 'NULL::text AS product_id'},
                    ${execCols.has('sale_contract_line_id') ? 'sale_contract_line_id' : 'NULL::text AS sale_contract_line_id'},
                    ${execCols.has('purchase_contract_line_id') ? 'purchase_contract_line_id' : 'NULL::text AS purchase_contract_line_id'},
                    ${execCols.has('ordered_quantity') ? 'ordered_quantity' : 'NULL::numeric AS ordered_quantity'},
                    ${execCols.has('pickup_quantity') ? 'pickup_quantity' : 'NULL::numeric AS pickup_quantity'},
                    ${execCols.has('received_quantity') ? 'received_quantity' : 'NULL::numeric AS received_quantity'},
                    ${execCols.has('quantity_unit') ? 'quantity_unit' : 'NULL::text AS quantity_unit'},
                    ${execCols.has('unit_weight_kg') ? 'unit_weight_kg' : 'NULL::numeric AS unit_weight_kg'},
                    ${execCols.has('actual_received_date') ? 'actual_received_date' : 'NULL::date AS actual_received_date'},
                    ${execCols.has('frozen_sale_unit_price') ? 'frozen_sale_unit_price' : 'NULL::numeric AS frozen_sale_unit_price'},
                    ${execCols.has('frozen_purchase_unit_price') ? 'frozen_purchase_unit_price' : 'NULL::numeric AS frozen_purchase_unit_price'}
             FROM public.executions
             WHERE (${conds.join(' OR ')})
               ${hasExecDeleted ? 'AND deleted_at IS NULL' : ''}
             ORDER BY execution_date DESC, id DESC`,
            params,
          )
          .then((r) => r.rows)
      if (!cachedExec && execCacheKey && options.requestCache?.executionRows) {
        options.requestCache.executionRows.set(execCacheKey, execPromise)
      }
      const execRows = await execPromise

      for (const r of execRows) {
        const eid = String(r.id)
        seenExecIds.add(eid)
        const pactaLineId = r.pacta_fulfillment_line_id ? String(r.pacta_fulfillment_line_id) : null
        if (pactaLineId && lineIdToOrderIndex.has(pactaLineId)) {
          const existing = orders[lineIdToOrderIndex.get(pactaLineId)!]!
          existing.executionId = eid
          // Strictly isolate sale vs purchase frozen price: NEVER substitute purchase price for a sale order,
          // and NEVER overwrite a multi-contract split line (mixed currency or partial missing price) with a single execution frozen price!
          const targetSaleCount = existing.saleAllocations.filter(
            (a) => a.folioContractId !== null && targetFolioIds.includes(a.folioContractId),
          ).length
          const targetPurchaseCount = existing.purchaseAllocations.filter(
            (a) => a.folioContractId !== null && targetFolioIds.includes(a.folioContractId),
          ).length
          const isSingleContractLine =
            options.scopeKind === 'contract'
              ? (anchor.targetContracts[0]?.contractKind === 'purchase' ? targetPurchaseCount <= 1 : targetSaleCount <= 1)
              : (targetSaleCount > 0 ? targetSaleCount <= 1 : targetPurchaseCount <= 1)
          if (existing.orderContractAmount === null && isSingleContractLine) {
            const saleC = existing.saleContractId ? graph.contractsByFolioId.get(existing.saleContractId) : undefined
            const purchaseC = existing.purchaseContractId ? graph.contractsByFolioId.get(existing.purchaseContractId) : undefined
            const pricingSide: 'sale' | 'purchase' | null =
              options.scopeKind === 'contract'
                ? anchor.targetContracts[0]?.contractKind === 'sale'
                  ? 'sale'
                  : anchor.targetContracts[0]?.contractKind === 'purchase'
                    ? 'purchase'
                    : null
                : existing.saleContractId || r.sale_contract_id
                  ? 'sale'
                  : existing.purchaseContractId || r.purchase_contract_id
                    ? 'purchase'
                    : null
            const frozenPrice =
              pricingSide === 'sale'
                ? r.frozen_sale_unit_price
                : pricingSide === 'purchase'
                  ? r.frozen_purchase_unit_price
                  : null
            const cur = pricingSide === 'sale' ? saleC?.currency : pricingSide === 'purchase' ? purchaseC?.currency : null
            if (frozenPrice != null && cur) {
              const unit = r.quantity_unit ? String(r.quantity_unit) : existing.packageUnit
              const amt = computeOrderContractAmountFen({
                quantity: existing.receivedBoxQty ?? existing.pickupBoxQty ?? existing.orderedBoxQty,
                quantityUnit: unit,
                qtyTon: existing.receivedQtyTon ?? existing.pickupQtyTon ?? existing.orderedQtyTon,
                contractUnitPrice: frozenPrice,
                contractAgreedUnit: unit,
                currency: cur,
              })
              if (amt.amountText !== null) {
                existing.currency = amt.currency
                existing.orderContractAmount = amt.amountText
                existing.orderAmountMissingReason = null
              }
            }
          }
          continue
        }

        // Pure legacy execution row
        const saleC = r.sale_contract_id ? graph.contractsByLegalId.get(String(r.sale_contract_id)) : undefined
        const purchaseC = r.purchase_contract_id ? graph.contractsByLegalId.get(String(r.purchase_contract_id)) : undefined
        const hasAnyContractRef = Boolean(r.sale_contract_id || r.purchase_contract_id)
        // Redline: Drop any legacy execution whose referenced contract(s) are all outside actor's visible graph
        if (hasAnyContractRef && !saleC && !purchaseC) {
          continue
        }
        // Redline: In single-customer or customer-sliced deal views, never leak another customer's sale execution
        if (
          singleCustomerSliceKey &&
          r.sale_contract_id &&
          (!saleC || saleC.resolvedCustomerKey !== singleCustomerSliceKey)
        ) {
          continue
        }
        // Redline: Drop pure deal-level legacy executions (no contract refs) on deals with unauthorized/status-filtered contracts
        // or multi-customer deals under a single-customer slice
        if (!hasAnyContractRef) {
          const execDealId = r.deal_id ? String(r.deal_id) : null
          if (
            !execDealId ||
            execDealCoverage.dealsWithUnauthorizedContracts.has(execDealId) ||
            execDealCoverage.dealsWithStatusFilteredContracts.has(execDealId) ||
            (singleCustomerSliceKey && execDealCoverage.authDealCustomerCount(execDealId) > 1)
          ) {
            continue
          }
        }
        const rawPid = r.product_id ? String(r.product_id) : null
        const folioPid = rawPid ? (graph.bindings.richerProductToFolioProduct.get(rawPid) ?? rawPid) : null
        const prod = folioPid ? graph.catalog.productsById.get(folioPid) : undefined
        const unit = r.quantity_unit ? String(r.quantity_unit) : (prod?.packageUnit ?? '吨')
        const qtyNum = toNumberOrNull(r.received_quantity) ?? toNumberOrNull(r.quantity)
        const uw = toNumberOrNull(r.unit_weight_kg) ?? prod?.unitWeightKg ?? null
        const ton = qtyNum != null ? (isTonUnit(unit) ? round3(qtyNum) : uw && uw > 0 ? round3((qtyNum * uw) / 1000) : null) : null

        const pricingSide: 'sale' | 'purchase' | null =
          options.scopeKind === 'contract'
            ? anchor.targetContracts[0]?.contractKind === 'sale'
              ? 'sale'
              : anchor.targetContracts[0]?.contractKind === 'purchase'
                ? 'purchase'
                : null
            : saleC || r.sale_contract_id
              ? 'sale'
              : purchaseC || r.purchase_contract_id
                ? 'purchase'
                : null
        const pricingContract =
          pricingSide === 'sale'
            ? (options.scopeKind === 'contract' ? anchor.targetContracts[0] : saleC)
            : pricingSide === 'purchase'
              ? (options.scopeKind === 'contract' ? anchor.targetContracts[0] : purchaseC)
              : undefined
        const pricingLineId =
          pricingSide === 'sale'
            ? (r.sale_contract_line_id ? String(r.sale_contract_line_id) : null)
            : pricingSide === 'purchase'
              ? (r.purchase_contract_line_id ? String(r.purchase_contract_line_id) : null)
              : null
        const pricing = findUnitPriceForContractProduct(pricingContract, {
          productId: folioPid,
          contractLineId: pricingLineId,
        })
        const frozenPrice =
          pricingSide === 'sale'
            ? r.frozen_sale_unit_price
            : pricingSide === 'purchase'
              ? r.frozen_purchase_unit_price
              : null
        const amt = computeOrderContractAmountFen({
          quantity: qtyNum,
          quantityUnit: unit,
          qtyTon: ton,
          contractUnitPrice: pricing.unitPrice ?? frozenPrice,
          contractAgreedUnit: pricing.agreedUnit ?? unit,
          currency: pricing.currency ?? pricingContract?.currency ?? null,
        })

        const did = r.deal_id ? String(r.deal_id) : (saleC?.dealId ?? purchaseC?.dealId ?? anchor.targetDealId)
        const deal = did ? graph.dealsById.get(did) ?? null : null
        const execOrderedBox = isTonUnit(unit) ? null : toNumberOrNull(r.ordered_quantity ?? r.quantity)
        const execPickupBox = isTonUnit(unit) ? null : toNumberOrNull(r.pickup_quantity ?? r.quantity)
        const execReceivedBox = isTonUnit(unit) ? null : qtyNum

        const execPurchaseAllocations: PanoramaOrderContractAllocation[] = []
        const execSaleAllocations: PanoramaOrderContractAllocation[] = []
        let execMaskedPurchaseCount = 0
        let execMaskedSaleCount = 0

        if (r.purchase_contract_id) {
          if (purchaseC) {
            const pPricing = findUnitPriceForContractProduct(purchaseC, {
              productId: folioPid,
              contractLineId: r.purchase_contract_line_id ? String(r.purchase_contract_line_id) : null,
            })
            const pAmt = computeOrderContractAmountFen({
              quantity: qtyNum,
              quantityUnit: unit,
              qtyTon: ton,
              contractUnitPrice: pPricing.unitPrice ?? r.frozen_purchase_unit_price,
              contractAgreedUnit: pPricing.agreedUnit ?? unit,
              currency: pPricing.currency ?? purchaseC.currency ?? null,
            })
            execPurchaseAllocations.push({
              allocationId: `exec:${eid}:purchase:${purchaseC.folioContractId}`,
              direction: 'purchase',
              isMaskedOutOfScope: false,
              folioContractId: purchaseC.folioContractId,
              legalContractId: purchaseC.legalContractId,
              contractCode: purchaseC.code,
              contractTitle: purchaseC.title,
              counterpartyName: purchaseC.counterpartyEntityNames.length > 0 ? purchaseC.counterpartyEntityNames.join('、') : null,
              tierLabel: null,
              orderedBoxQty: execOrderedBox,
              pickupBoxQty: execPickupBox,
              receivedBoxQty: execReceivedBox,
              orderedQtyTon: ton,
              pickupQtyTon: ton,
              receivedQtyTon: ton,
              currency: pAmt.currency,
              unitPrice: (pPricing.unitPrice ?? r.frozen_purchase_unit_price) != null ? String(pPricing.unitPrice ?? r.frozen_purchase_unit_price) : null,
              amount: pAmt.amountText,
              amountMissingReason: pAmt.amountText === null ? (pPricing.missingReason ?? pAmt.missingReason) : null,
              costSourceMode: 'contract_tier',
              targetWarehouseName: null,
            })
          } else {
            execMaskedPurchaseCount += 1
          }
        }
        if (r.sale_contract_id) {
          if (saleC) {
            const sPricing = findUnitPriceForContractProduct(saleC, {
              productId: folioPid,
              contractLineId: r.sale_contract_line_id ? String(r.sale_contract_line_id) : null,
            })
            const sAmt = computeOrderContractAmountFen({
              quantity: qtyNum,
              quantityUnit: unit,
              qtyTon: ton,
              contractUnitPrice: sPricing.unitPrice ?? r.frozen_sale_unit_price,
              contractAgreedUnit: sPricing.agreedUnit ?? unit,
              currency: sPricing.currency ?? saleC.currency ?? null,
            })
            execSaleAllocations.push({
              allocationId: `exec:${eid}:sale:${saleC.folioContractId}`,
              direction: 'sale',
              isMaskedOutOfScope: false,
              folioContractId: saleC.folioContractId,
              legalContractId: saleC.legalContractId,
              contractCode: saleC.code,
              contractTitle: saleC.title,
              counterpartyName: saleC.counterpartyEntityNames.length > 0 ? saleC.counterpartyEntityNames.join('、') : null,
              tierLabel: null,
              orderedBoxQty: execOrderedBox,
              pickupBoxQty: execPickupBox,
              receivedBoxQty: execReceivedBox,
              orderedQtyTon: ton,
              pickupQtyTon: ton,
              receivedQtyTon: ton,
              currency: sAmt.currency,
              unitPrice: (sPricing.unitPrice ?? r.frozen_sale_unit_price) != null ? String(sPricing.unitPrice ?? r.frozen_sale_unit_price) : null,
              amount: sAmt.amountText,
              amountMissingReason: sAmt.amountText === null ? (sPricing.missingReason ?? sAmt.missingReason) : null,
              costSourceMode: null,
              targetWarehouseName: null,
            })
          } else {
            execMaskedSaleCount += 1
          }
        }

        orders.push({
          id: `exec:${eid}`,
          sourceKind: 'legacy_execution',
          dispatchBatchId: null,
          batchCode: (r.pacta_batch_code ? String(r.pacta_batch_code) : null) || (r.reference ? String(r.reference) : null) || `EX-${eid.slice(0, 8)}`,
          vehicleGroupId: null,
          vehicleGroupCode: r.pacta_vehicle_group_code ? String(r.pacta_vehicle_group_code) : null,
          vehicleNumber: null,
          fulfillmentLineId: null,
          executionId: eid,
          dispatchDate: toDateOnly(r.execution_date),
          actualReceivedDate: toDateOnly(r.actual_received_date) ?? toDateOnly(r.execution_date),
          productId: folioPid,
          productName: prod?.name ?? '历史执行记录',
          packageUnit: unit,
          orderedBoxQty: execOrderedBox,
          pickupBoxQty: execPickupBox,
          receivedBoxQty: execReceivedBox,
          orderedQtyTon: ton,
          pickupQtyTon: ton,
          receivedQtyTon: ton,
          contractDirection: saleC && purchaseC ? 'both' : saleC ? 'sale' : purchaseC ? 'purchase' : 'other',
          saleContractId: saleC?.folioContractId ?? null,
          saleContractCode: saleC?.code ?? null,
          purchaseContractId: purchaseC?.folioContractId ?? null,
          purchaseContractCode: purchaseC?.code ?? null,
          purchaseAllocations: execPurchaseAllocations,
          saleAllocations: execSaleAllocations,
          maskedPurchaseAllocationCount: execMaskedPurchaseCount,
          maskedSaleAllocationCount: execMaskedSaleCount,
          dealId: deal?.id ?? null,
          dealName: deal?.name ?? null,
          currency: amt.currency,
          orderContractAmount: amt.amountText,
          orderAmountMissingReason: amt.amountText === null ? (pricing.missingReason ?? amt.missingReason) : null,
          costCount: 0,
          fulfillmentStatus: 'received',
          receiptStatus: 'received',
          financeStatus: null,
        })
      }
    }
  }

  // 3. Attach finance micro-status & associated cost counts to orders
  if (options.includeFinanceStatus !== false && hasPactaProjections && seenLineIds.size > 0) {
    const lineList = [...seenLineIds]
    const projRows = (
      await pool.query<QueryResultRow>(
        `SELECT target_id, reconciliation_status, invoice_status, settlement_status, is_locked
         FROM pacta.order_finance_status_projections
         WHERE target_kind = 'fulfillment_line'
           AND target_id IN (${placeholders(lineList.length)})`,
        lineList,
      )
    ).rows
    for (const p of projRows) {
      const idx = lineIdToOrderIndex.get(String(p.target_id))
      if (idx === undefined) continue
      const order = orders[idx]!
      order.financeStatus = mergeFinanceMicroStatus(order.financeStatus, {
        reconciliationStatus: (p.reconciliation_status ?? 'unreconciled') as PanoramaContractFinanceMicroStatus['reconciliationStatus'],
        invoiceStatus: (p.invoice_status ?? 'uninvoiced') as PanoramaContractFinanceMicroStatus['invoiceStatus'],
        settlementStatus: (p.settlement_status ?? 'unsettled') as PanoramaContractFinanceMicroStatus['settlementStatus'],
        isLocked: Boolean(p.is_locked),
      })
    }
  }

  if (options.includeOrderCostCount !== false && hasOtherCostAllocs && hasOtherCosts && (seenLineIds.size > 0 || seenExecIds.size > 0)) {
    const ociCols = await safeCoreTableColumns(pool, 'public', 'other_cost_items')
    const ocaCols = await safeCoreTableColumns(pool, 'public', 'other_cost_order_allocations')
    const hasOciDeleted = ociCols.has('deleted_at')
    const hasLegacyExecCol = ocaCols.has('legacy_execution_id')
    const conds: string[] = []
    const params: unknown[] = []
    if (seenLineIds.size > 0) {
      const arr = [...seenLineIds]
      const start = params.length + 1
      params.push(...arr)
      conds.push(`oca.fulfillment_line_id IN (${placeholders(arr.length, start)})`)
    }
    if (hasLegacyExecCol && seenExecIds.size > 0) {
      const arr = [...seenExecIds]
      const start = params.length + 1
      params.push(...arr)
      conds.push(`oca.legacy_execution_id IN (${placeholders(arr.length, start)})`)
    }
    if (conds.length > 0) {
      const rows = (
        await pool.query<QueryResultRow>(
          `SELECT oca.cost_item_id, oca.fulfillment_line_id,
                  ${hasLegacyExecCol ? 'oca.legacy_execution_id' : 'NULL::text AS legacy_execution_id'}
           FROM public.other_cost_order_allocations oca
           JOIN public.other_cost_items oci ON oci.id = oca.cost_item_id
           WHERE (${conds.join(' OR ')})
             ${hasOciDeleted ? 'AND oci.deleted_at IS NULL' : ''}`,
          params,
        )
      ).rows
      const costsByOrderKey = new Map<string, Set<string>>()
      const execToOrderId = new Map<string, string>()
      for (const o of orders) {
        if (o.executionId) execToOrderId.set(o.executionId, o.id)
      }
      for (const r of rows) {
        const cid = String(r.cost_item_id)
        const orderKey =
          (r.fulfillment_line_id && lineIdToOrderIndex.has(String(r.fulfillment_line_id))
            ? `line:${r.fulfillment_line_id}`
            : null) ??
          (r.legacy_execution_id ? (execToOrderId.get(String(r.legacy_execution_id)) ?? null) : null)
        if (!orderKey) continue
        const set = costsByOrderKey.get(orderKey) ?? new Set<string>()
        set.add(cid)
        costsByOrderKey.set(orderKey, set)
      }
      for (const o of orders) {
        o.costCount = costsByOrderKey.get(o.id)?.size ?? 0
      }
    }
  }

  // Summary across orders (strictly same-currency BigInt, never null -> 0)
  let totalOrderedTon = 0
  let hasOrderedTon = false
  let totalReceivedTon = 0
  let hasReceivedTon = false
  let missingAmountCount = 0
  const amountByCurrency = new Map<string, bigint>()

  for (const o of orders) {
    if (o.orderedQtyTon !== null) {
      totalOrderedTon += o.orderedQtyTon
      hasOrderedTon = true
    }
    if (o.receivedQtyTon !== null) {
      totalReceivedTon += o.receivedQtyTon
      hasReceivedTon = true
    }
    if (o.currency && o.orderContractAmount !== null) {
      const fen = parseMoneyToFen(o.orderContractAmount)
      amountByCurrency.set(o.currency, (amountByCurrency.get(o.currency) ?? 0n) + fen)
    } else {
      missingAmountCount += 1
    }
  }

  const contractAmountsByCurrency: CurrencyAmountItem[] = [...amountByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, fen]) => ({ currency, amount: formatFenToMoney(fen) }))

  return {
    scopeKind: options.scopeKind,
    scopeId: options.scopeId,
    scopeLabel: anchor.scopeLabel,
    customerName: anchor.customerName,
    parentDeal: anchor.parentDeal,
    orders,
    summary: {
      totalOrderCount: orders.length,
      totalOrderedTon: hasOrderedTon ? round3(totalOrderedTon) : null,
      totalReceivedTon: hasReceivedTon ? round3(totalReceivedTon) : null,
      contractAmountsByCurrency,
      missingAmountCount,
    },
  }
}

/**
 * Bounded drawer query for Associated Business Costs:
 * - Strictly 4-source union deduplicated by `other_cost_items.id`:
 *   (1) deal_id  ∪  (2) contract_id  ∪  (3) other_cost_contracts  ∪  (4) other_cost_order_allocations (fulfillment_line_id & legacy_execution_id)
 * - Cross-group pooled costs mask whole-bill amounts (`null` -> `—`) and only report & sum visible in-scope allocations.
 * - Single-contract view never guesses allocations for deal-level bundle costs; returns `dealBundleCostCount` for gentle breadcrumb guidance.
 */
export async function queryCustomerBusinessCosts(
  pool: Queryable,
  scope: CustomerBusinessScope,
  options: {
    scopeKind: 'customer' | 'deal' | 'contract' | 'batch'
    scopeId: string
    customerKey?: string | null
    statusFilter?: CustomerBusinessStatusFilter
    /** Internal single-request reuse hint: skips reloading the scoped graph when caller already loaded it. */
    preloadedGraph?: LoadedCoreGraph
    /** Internal single-request reuse hint for status-independent deal coverage checks. */
    preloadedAuthAllGraph?: LoadedCoreGraph | (() => Promise<LoadedCoreGraph>)
    /** Internal single-request coalescing cache shared across orders & costs within one lineage query. */
    requestCache?: CustomerBusinessRequestCache
    /** Optional internal flag: skip cost finance micro-status projection query when caller does not expose financeStatus. */
    includeFinanceStatus?: boolean
  },
): Promise<CustomerBusinessCostsPayload | null> {
  if (isScopeEmpty(scope)) return null
  if (!isCustomerKeyAllowedByScope(options.customerKey, scope)) return null
  if (options.scopeKind === 'customer') {
    const normCust = normalizeCustomerKey(options.scopeId)
    if (!normCust) return null
    if (!isCustomerKeyAllowedByScope(normCust, scope)) return null
  }
  const statusFilter: CustomerBusinessStatusFilter = options.statusFilter ?? 'all'
  const effectiveTargetCustKey =
    options.scopeKind === 'customer' ? normalizeCustomerKey(options.scopeId) : (options.customerKey ?? null)
  const graph =
    options.preloadedGraph ??
    (await loadScopedGraph(pool, scope, statusFilter, {
      anchorContractId: options.scopeKind === 'contract' ? options.scopeId : null,
      anchorDealId: options.scopeKind === 'deal' ? options.scopeId : null,
      anchorBatchId: options.scopeKind === 'batch' ? options.scopeId : null,
      targetCustomerKey: effectiveTargetCustKey,
      skipFulfillmentAndCosts: true,
    }))
  if (!isCustomerKeyAllowedByScope(options.customerKey, scope, graph)) return null
  if (options.scopeKind === 'customer' && !isCustomerKeyAllowedByScope(effectiveTargetCustKey, scope, graph)) {
    return null
  }

  const hasPactaAllocs = await safeCoreTableExists(pool, 'pacta', 'contract_allocations')
  const hasPactaLines = await safeCoreTableExists(pool, 'pacta', 'fulfillment_lines')
  const hasPactaBatches = await safeCoreTableExists(pool, 'pacta', 'dispatch_batches')
  const hasExecutions = await safeCoreTableExists(pool, 'public', 'executions')

  let anchor: ReturnType<typeof resolveAnchorContracts>
  const targetLineIds = new Set<string>()
  const targetExecIds = new Set<string>()

  if (options.scopeKind === 'batch') {
    if (!hasPactaAllocs || !hasPactaLines || !hasPactaBatches) return null
    const dbCols = await safeCoreTableColumns(pool, 'pacta', 'dispatch_batches')
    const hasDbDeleted = dbCols.has('deleted_at')
    const batchRes = await pool.query<QueryResultRow & { id: string; code: string }>(
      `SELECT id, code FROM pacta.dispatch_batches
       WHERE id = $1 AND fulfillment_status <> 'cancelled' ${hasDbDeleted ? 'AND deleted_at IS NULL' : ''}`,
      [options.scopeId],
    )
    const batchRow = batchRes.rows[0]
    if (!batchRow) return null
    const lineAllocRes = await pool.query<QueryResultRow & { fulfillment_line_id: string; folio_contract_id: string }>(
      `SELECT ca.fulfillment_line_id, ca.folio_contract_id
       FROM pacta.contract_allocations ca
       JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
       WHERE fl.dispatch_batch_id = $1
         AND ca.allocation_status <> 'cancelled'`,
      [options.scopeId],
    )
    const visibleContractMap = new Map<string, EnrichedContract>()
    for (const r of lineAllocRes.rows) {
      const c = graph.contractsByFolioId.get(String(r.folio_contract_id))
      if (!c) continue
      targetLineIds.add(String(r.fulfillment_line_id))
      visibleContractMap.set(c.folioContractId, c)
    }
    if (targetLineIds.size === 0) return null
    const visibleContracts = [...visibleContractMap.values()]
    const primaryContract = visibleContracts.find((c) => c.contractKind === 'sale') ?? visibleContracts[0]!
    const uniqueDealIds = new Set(
      visibleContracts.map((c) => c.dealId).filter((did): did is string => Boolean(did && graph.dealsById.has(did))),
    )
    const singleDeal = uniqueDealIds.size === 1 ? graph.dealsById.get([...uniqueDealIds][0]!) ?? null : null
    const normalizedCustomer = options.customerKey ? normalizeCustomerKey(options.customerKey) : null
    const custName =
      normalizedCustomer && normalizedCustomer !== ALL_CUSTOMERS_KEY
        ? getCustomerDisplayInfo(normalizedCustomer, graph).name
        : getCustomerDisplayInfo(primaryContract.resolvedCustomerKey, graph).name
    anchor = {
      found: true,
      scopeLabel: String(batchRow.code || batchRow.id),
      customerName: custName,
      parentDeal: singleDeal ? { id: singleDeal.id, code: singleDeal.code, name: singleDeal.name } : null,
      targetContracts: visibleContracts,
      targetDealId: singleDeal?.id ?? null,
    }
  } else {
    anchor = resolveAnchorContracts(graph, options.scopeKind, options.scopeId, options.customerKey)
    if (!anchor.found) return null
  }

  const hasOtherCosts = await safeCoreTableExists(pool, 'public', 'other_cost_items')
  if (!hasOtherCosts) {
    return {
      scopeKind: options.scopeKind,
      scopeId: options.scopeId,
      scopeLabel: anchor.scopeLabel,
      customerName: anchor.customerName,
      parentDeal: anchor.parentDeal,
      dealBundleCostCount: 0,
      costs: [],
      summaryByBorneAndCurrency: [],
    }
  }

  const targetFolioIds = new Set(anchor.targetContracts.map((c) => c.folioContractId))
  const targetLegalIds = new Set(
    anchor.targetContracts.map((c) => c.legalContractId).filter((id): id is string => Boolean(id)),
  )

  // Bounded direct lookup of target fulfillment lines & executions belonging to the anchor contracts/deal
  if (options.scopeKind !== 'batch' && hasPactaAllocs && hasPactaLines && hasPactaBatches && targetFolioIds.size > 0) {
    const dbCols = await safeCoreTableColumns(pool, 'pacta', 'dispatch_batches')
    const hasDbDeleted = dbCols.has('deleted_at')
    const fArr = [...targetFolioIds]
    const matchedLineIds = await loadTargetFulfillmentLineIds(
      pool,
      graph,
      fArr,
      hasDbDeleted,
      options.requestCache?.targetLineIds,
    )
    for (const lineId of matchedLineIds) targetLineIds.add(lineId)
  }

  const customerScopedDealIdsForCost =
    options.scopeKind === 'customer' ? (anchor.targetDealIds ?? []) : []
  const isAllCustomersScope =
    options.scopeKind === 'customer' && normalizeCustomerKey(options.scopeId) === ALL_CUSTOMERS_KEY

  const initialCostDealIds =
    options.scopeKind === 'customer'
      ? customerScopedDealIdsForCost
      : options.scopeKind === 'deal' && anchor.targetDealId
        ? [anchor.targetDealId]
        : []
  const preloadedAuthAllGraphObj =
    typeof options.preloadedAuthAllGraph === 'function' ? undefined : options.preloadedAuthAllGraph
  const preloadedAuthAllGraphLoader =
    typeof options.preloadedAuthAllGraph === 'function' ? options.preloadedAuthAllGraph : undefined
  let costDealCoverage = await inspectDealContractCoverage(pool, scope, graph, initialCostDealIds, {
    statusFilter,
    scopeKind: options.scopeKind,
    scopeId: options.scopeId,
    cachedAuthAllGraph: preloadedAuthAllGraphObj,
    loadAuthAllGraph: preloadedAuthAllGraphLoader,
    dealCoverageCache: options.requestCache?.dealCoverage,
  })
  const inspectedCostDealIds = new Set<string>(initialCostDealIds)

  if (
    hasExecutions &&
    ((options.scopeKind !== 'batch' &&
      (targetLegalIds.size > 0 ||
        (options.scopeKind === 'deal' && anchor.targetDealId) ||
        customerScopedDealIdsForCost.length > 0)) ||
      targetLineIds.size > 0)
  ) {
    const execCols = await safeCoreTableColumns(pool, 'public', 'executions')
    const hasExecDeleted = execCols.has('deleted_at')
    const hasPactaLineCol = execCols.has('pacta_fulfillment_line_id')
    const conds: string[] = []
    const params: unknown[] = []
    if (options.scopeKind !== 'batch' && targetLegalIds.size > 0) {
      const arr = [...targetLegalIds]
      const start = params.length + 1
      params.push(...arr)
      const ph = placeholders(arr.length, start)
      conds.push(`sale_contract_id IN (${ph}) OR purchase_contract_id IN (${ph})`)
    }
    let costExecDealIds: string[] = []
    if (
      options.scopeKind === 'deal' &&
      anchor.targetDealId &&
      !costDealCoverage.dealsWithUnauthorizedContracts.has(anchor.targetDealId) &&
      !costDealCoverage.dealsWithStatusFilteredContracts.has(anchor.targetDealId)
    ) {
      costExecDealIds = [anchor.targetDealId]
      params.push(anchor.targetDealId)
      conds.push(`deal_id = $${params.length}`)
    } else if (customerScopedDealIdsForCost.length > 0) {
      const unslicedDealIds = customerScopedDealIdsForCost.filter((did) => {
        if (costDealCoverage.dealsWithUnauthorizedContracts.has(did)) return false
        if (costDealCoverage.dealsWithStatusFilteredContracts.has(did)) return false
        if (!isAllCustomersScope && costDealCoverage.authDealCustomerCount(did) > 1) return false
        return true
      })
      if (unslicedDealIds.length > 0) {
        costExecDealIds = unslicedDealIds
        const start = params.length + 1
        params.push(...unslicedDealIds)
        conds.push(`deal_id IN (${placeholders(unslicedDealIds.length, start)})`)
      }
    }
    if (hasPactaLineCol && targetLineIds.size > 0) {
      const arr = [...targetLineIds]
      const start = params.length + 1
      params.push(...arr)
      conds.push(`pacta_fulfillment_line_id IN (${placeholders(arr.length, start)})`)
    }
    if (conds.length > 0) {
      const execCacheKey = options.requestCache?.executionRows
        ? [
            hasExecDeleted ? '1' : '0',
            hasPactaLineCol ? '1' : '0',
            options.scopeKind !== 'batch' ? [...targetLegalIds].sort().join(',') : '',
            [...costExecDealIds].sort().join(','),
            hasPactaLineCol ? [...targetLineIds].sort().join(',') : '',
          ].join('|')
        : null
      const cachedExec =
        execCacheKey && options.requestCache?.executionRows
          ? options.requestCache.executionRows.get(execCacheKey)
          : undefined
      const execPromise =
        cachedExec ??
        pool
          .query<QueryResultRow>(
            `SELECT id, deal_id, sale_contract_id, purchase_contract_id, reference, execution_date, quantity,
                    ${hasPactaLineCol ? 'pacta_fulfillment_line_id' : 'NULL::text AS pacta_fulfillment_line_id'},
                    ${execCols.has('pacta_batch_code') ? 'pacta_batch_code' : 'NULL::text AS pacta_batch_code'},
                    ${execCols.has('pacta_vehicle_group_code') ? 'pacta_vehicle_group_code' : 'NULL::text AS pacta_vehicle_group_code'},
                    ${execCols.has('product_id') ? 'product_id' : 'NULL::text AS product_id'},
                    ${execCols.has('sale_contract_line_id') ? 'sale_contract_line_id' : 'NULL::text AS sale_contract_line_id'},
                    ${execCols.has('purchase_contract_line_id') ? 'purchase_contract_line_id' : 'NULL::text AS purchase_contract_line_id'},
                    ${execCols.has('ordered_quantity') ? 'ordered_quantity' : 'NULL::numeric AS ordered_quantity'},
                    ${execCols.has('pickup_quantity') ? 'pickup_quantity' : 'NULL::numeric AS pickup_quantity'},
                    ${execCols.has('received_quantity') ? 'received_quantity' : 'NULL::numeric AS received_quantity'},
                    ${execCols.has('quantity_unit') ? 'quantity_unit' : 'NULL::text AS quantity_unit'},
                    ${execCols.has('unit_weight_kg') ? 'unit_weight_kg' : 'NULL::numeric AS unit_weight_kg'},
                    ${execCols.has('actual_received_date') ? 'actual_received_date' : 'NULL::date AS actual_received_date'},
                    ${execCols.has('frozen_sale_unit_price') ? 'frozen_sale_unit_price' : 'NULL::numeric AS frozen_sale_unit_price'},
                    ${execCols.has('frozen_purchase_unit_price') ? 'frozen_purchase_unit_price' : 'NULL::numeric AS frozen_purchase_unit_price'}
             FROM public.executions
             WHERE (${conds.join(' OR ')})
               ${hasExecDeleted ? 'AND deleted_at IS NULL' : ''}
             ORDER BY execution_date DESC, id DESC`,
            params,
          )
          .then((r) => r.rows)
      if (!cachedExec && execCacheKey && options.requestCache?.executionRows) {
        options.requestCache.executionRows.set(execCacheKey, execPromise)
      }
      for (const r of await execPromise) targetExecIds.add(String(r.id))
    }
  }

  const ociCols = await safeCoreTableColumns(pool, 'public', 'other_cost_items')
  const hasOciDeleted = ociCols.has('deleted_at')
  const hasOtherCostContracts = await safeCoreTableExists(pool, 'public', 'other_cost_contracts')
  const hasOtherCostAllocs = await safeCoreTableExists(pool, 'public', 'other_cost_order_allocations')
  const hasOtherCostEntries = await safeCoreTableExists(pool, 'public', 'other_cost_entries')
  const hasParties = await safeCoreTableExists(pool, 'public', 'parties')
  const hasOwnEntities = await safeCoreTableExists(pool, 'public', 'own_entities')
  const hasPactaProjections = await safeCoreTableExists(pool, 'pacta', 'order_finance_status_projections')

  // Collect deduplicated candidate cost item IDs from all 4 sources in a single UNION round-trip
  const matchedCostIds = new Set<string>()
  const costUnionSqls: string[] = []
  const costUnionParams: unknown[] = []

  // Source 1 (deal_id) + Source 2 (direct contract_id)
  const source12Conds: string[] = []
  if (options.scopeKind === 'deal' && anchor.targetDealId) {
    costUnionParams.push(anchor.targetDealId)
    source12Conds.push(`deal_id = $${costUnionParams.length}`)
  } else if (options.scopeKind === 'customer' && customerScopedDealIdsForCost.length > 0) {
    const start = costUnionParams.length + 1
    costUnionParams.push(...customerScopedDealIdsForCost)
    source12Conds.push(`deal_id IN (${placeholders(customerScopedDealIdsForCost.length, start)})`)
  }
  if (options.scopeKind !== 'batch' && targetLegalIds.size > 0) {
    const arr = [...targetLegalIds]
    const start = costUnionParams.length + 1
    costUnionParams.push(...arr)
    source12Conds.push(`contract_id IN (${placeholders(arr.length, start)})`)
  }
  if (source12Conds.length > 0) {
    costUnionSqls.push(
      `SELECT id AS cost_item_id FROM public.other_cost_items
       WHERE (${source12Conds.join(' OR ')})
         ${hasOciDeleted ? 'AND deleted_at IS NULL' : ''}`,
    )
  }

  // Source 3 (other_cost_contracts)
  if (options.scopeKind !== 'batch' && hasOtherCostContracts && (targetLegalIds.size > 0 || targetFolioIds.size > 0)) {
    const conds: string[] = []
    if (targetLegalIds.size > 0) {
      const arr = [...targetLegalIds]
      const start = costUnionParams.length + 1
      costUnionParams.push(...arr)
      conds.push(`occ.legal_contract_id IN (${placeholders(arr.length, start)})`)
    }
    if (targetFolioIds.size > 0) {
      const arr = [...targetFolioIds]
      const start = costUnionParams.length + 1
      costUnionParams.push(...arr)
      conds.push(`occ.folio_contract_id IN (${placeholders(arr.length, start)})`)
    }
    costUnionSqls.push(
      `SELECT occ.cost_item_id
       FROM public.other_cost_contracts occ
       JOIN public.other_cost_items oci ON oci.id = occ.cost_item_id
       WHERE (${conds.join(' OR ')})
         ${hasOciDeleted ? 'AND oci.deleted_at IS NULL' : ''}`,
    )
  }

  // Source 4 (other_cost_order_allocations — BOTH fulfillment_line_id AND legacy_execution_id!)
  if (hasOtherCostAllocs && (targetLineIds.size > 0 || targetExecIds.size > 0 || options.scopeKind === 'batch')) {
    const ocaCols = await safeCoreTableColumns(pool, 'public', 'other_cost_order_allocations')
    const hasLegacyExecCol = ocaCols.has('legacy_execution_id')
    const conds: string[] = []
    if (targetLineIds.size > 0) {
      const arr = [...targetLineIds]
      const start = costUnionParams.length + 1
      costUnionParams.push(...arr)
      conds.push(`oca.fulfillment_line_id IN (${placeholders(arr.length, start)})`)
    }
    if (options.scopeKind === 'batch') {
      costUnionParams.push(options.scopeId)
      conds.push(`oca.dispatch_batch_id = $${costUnionParams.length}`)
    }
    if (hasLegacyExecCol && targetExecIds.size > 0) {
      const arr = [...targetExecIds]
      const start = costUnionParams.length + 1
      costUnionParams.push(...arr)
      conds.push(`oca.legacy_execution_id IN (${placeholders(arr.length, start)})`)
    }
    if (conds.length > 0) {
      costUnionSqls.push(
        `SELECT oca.cost_item_id
         FROM public.other_cost_order_allocations oca
         JOIN public.other_cost_items oci ON oci.id = oca.cost_item_id
         WHERE (${conds.join(' OR ')})
           ${hasOciDeleted ? 'AND oci.deleted_at IS NULL' : ''}`,
      )
    }
  }

  if (costUnionSqls.length > 0) {
    const r = await pool.query<QueryResultRow & { cost_item_id: string }>(
      costUnionSqls.join(' UNION '),
      costUnionParams,
    )
    for (const row of r.rows) matchedCostIds.add(String(row.cost_item_id))
  }

  let dealBundleCostCount = 0
  if (options.scopeKind === 'contract' && anchor.parentDeal) {
    const hasAllocScopeCol = ociCols.has('allocation_scope')
    const bundleRows = (
      await pool.query<QueryResultRow & { id: string; allocation_scope: string }>(
        `SELECT id, ${hasAllocScopeCol ? 'allocation_scope' : `'contract_only'::text AS allocation_scope`}
         FROM public.other_cost_items
         WHERE deal_id = $1 AND contract_id IS NULL ${hasOciDeleted ? 'AND deleted_at IS NULL' : ''}`,
        [anchor.parentDeal.id],
      )
    ).rows.filter((r) => String(r.allocation_scope ?? 'contract_only') !== 'order_allocated')
    if (bundleRows.length > 0 && hasOtherCostContracts) {
      const bIds = bundleRows.map((r) => String(r.id))
      const boundRows = await pool.query<QueryResultRow & { cost_item_id: string }>(
        `SELECT DISTINCT cost_item_id FROM public.other_cost_contracts WHERE cost_item_id IN (${placeholders(bIds.length)})`,
        bIds,
      )
      const boundSet = new Set(boundRows.rows.map((r) => String(r.cost_item_id)))
      dealBundleCostCount = bIds.filter((bid) => !boundSet.has(bid)).length
    } else {
      dealBundleCostCount = bundleRows.length
    }
  }

  if (matchedCostIds.size === 0) {
    return {
      scopeKind: options.scopeKind,
      scopeId: options.scopeId,
      scopeLabel: anchor.scopeLabel,
      customerName: anchor.customerName,
      parentDeal: anchor.parentDeal,
      dealBundleCostCount,
      costs: [],
      summaryByBorneAndCurrency: [],
    }
  }

  const costIdList = [...matchedCostIds]
  const costPh = placeholders(costIdList.length)

  const [itemRows, entryRows, allocRows, occRows] = await Promise.all([
    pool
      .query<QueryResultRow>(
        `SELECT oci.id,
                ${ociCols.has('code') ? 'oci.code' : 'NULL::text AS code'},
                oci.deal_id, oci.contract_id, oci.cost_type, oci.label, oci.currency,
                ${ociCols.has('allocation_scope') ? 'oci.allocation_scope' : `'contract_only'::text AS allocation_scope`},
                ${ociCols.has('borne_by') ? 'oci.borne_by' : `'company'::text AS borne_by`},
                ${ociCols.has('legacy_vehicle_group_id') ? 'oci.legacy_vehicle_group_id' : 'NULL::text AS legacy_vehicle_group_id'},
                ${hasParties && ociCols.has('payee_party_id') ? 'p.name AS payee_party_name' : 'NULL::text AS payee_party_name'},
                ${hasOwnEntities && ociCols.has('own_entity_id') ? 'oe.name AS own_entity_name' : 'NULL::text AS own_entity_name'},
                ${ociCols.has('period_start') ? 'oci.period_start' : 'NULL::date AS period_start'},
                ${ociCols.has('period_end') ? 'oci.period_end' : 'NULL::date AS period_end'},
                ${ociCols.has('expected_payment_date') ? 'oci.expected_payment_date' : 'NULL::date AS expected_payment_date'},
                ${ociCols.has('notes') ? 'oci.notes' : `''::text AS notes`},
                oci.created_at
         FROM public.other_cost_items oci
         ${hasParties && ociCols.has('payee_party_id') ? 'LEFT JOIN public.parties p ON p.id = oci.payee_party_id' : ''}
         ${hasOwnEntities && ociCols.has('own_entity_id') ? 'LEFT JOIN public.own_entities oe ON oe.id = oci.own_entity_id' : ''}
         WHERE oci.id IN (${costPh})
         ORDER BY oci.created_at DESC, oci.id DESC`,
        costIdList,
      )
      .then((r) => r.rows),
    hasOtherCostEntries
      ? (async () => {
          const entCols = await safeCoreTableColumns(pool, 'public', 'other_cost_entries')
          return pool
            .query<QueryResultRow>(
              `SELECT id, cost_item_id, entry_type, amount,
                      ${entCols.has('idempotency_key') ? 'idempotency_key' : 'NULL::text AS idempotency_key'},
                      ${entCols.has('reversal_of_entry_id') ? 'reversal_of_entry_id' : 'NULL::text AS reversal_of_entry_id'}
               FROM public.other_cost_entries
               WHERE cost_item_id IN (${costPh})
               ORDER BY created_at ASC`,
              costIdList,
            )
            .then((r) => r.rows)
        })()
      : Promise.resolve([]),
    hasOtherCostAllocs
      ? (async () => {
          const ocaCols = await safeCoreTableColumns(pool, 'public', 'other_cost_order_allocations')
          const execColsForCost = hasExecutions ? await safeCoreTableColumns(pool, 'public', 'executions') : new Set<string>()
          const hasLegacyExecCol = ocaCols.has('legacy_execution_id')
          const hasExecDeal = hasExecutions && hasLegacyExecCol
          return pool
            .query<QueryResultRow>(
              `SELECT oca.id, oca.cost_item_id, oca.dispatch_batch_id, oca.fulfillment_line_id,
                      ${hasLegacyExecCol ? 'oca.legacy_execution_id' : 'NULL::text AS legacy_execution_id'},
                      oca.allocated_amount,
                      ${hasPactaBatches && hasPactaLines ? 'COALESCE(db1.customer_group_id, db2.customer_group_id) AS batch_customer_group_id, COALESCE(db1.code, db2.code) AS batch_code, fl.product_id AS line_product_id' : 'NULL::text AS batch_customer_group_id, NULL::text AS batch_code, NULL::text AS line_product_id'},
                      ${hasExecDeal ? `ex.deal_id AS exec_deal_id, ex.sale_contract_id AS exec_sale_contract_id, ex.purchase_contract_id AS exec_purchase_contract_id, ex.reference AS exec_reference, ${execColsForCost.has('pacta_batch_code') ? 'ex.pacta_batch_code AS exec_batch_code' : 'NULL::text AS exec_batch_code'}, ${execColsForCost.has('product_id') ? 'ex.product_id AS exec_product_id' : 'NULL::text AS exec_product_id'}` : 'NULL::text AS exec_deal_id, NULL::text AS exec_sale_contract_id, NULL::text AS exec_purchase_contract_id, NULL::text AS exec_reference, NULL::text AS exec_batch_code, NULL::text AS exec_product_id'}
               FROM public.other_cost_order_allocations oca
               ${hasPactaBatches ? 'LEFT JOIN pacta.dispatch_batches db1 ON db1.id = oca.dispatch_batch_id' : ''}
               ${hasPactaLines ? 'LEFT JOIN pacta.fulfillment_lines fl ON fl.id = oca.fulfillment_line_id' : ''}
               ${hasPactaBatches && hasPactaLines ? 'LEFT JOIN pacta.dispatch_batches db2 ON db2.id = fl.dispatch_batch_id' : ''}
               ${hasExecDeal ? 'LEFT JOIN public.executions ex ON ex.id = oca.legacy_execution_id' : ''}
               WHERE oca.cost_item_id IN (${costPh})`,
              costIdList,
            )
            .then((r) => r.rows)
        })()
      : Promise.resolve([]),
    hasOtherCostContracts
      ? pool
          .query<QueryResultRow>(
            `SELECT occ.cost_item_id, occ.legal_contract_id, occ.folio_contract_id,
                    fc1.customer_group_id AS cg1, fc2.customer_group_id AS cg2,
                    COALESCE(fc1.code, fc2.code, lc.contract_number) AS code,
                    COALESCE(fc1.title, fc2.title, lc.title) AS title
             FROM public.other_cost_contracts occ
             LEFT JOIN folio.contracts fc1 ON fc1.id = occ.folio_contract_id
             LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
             LEFT JOIN folio.contracts fc2 ON fc2.id = lc.folio_contract_id
             WHERE occ.cost_item_id IN (${costPh})`,
            costIdList,
          )
          .then((r) => r.rows)
      : Promise.resolve([]),
  ])

  const projTargetIds = [
    ...new Set([
      ...costIdList,
      ...itemRows
        .map((r) => (r.legacy_vehicle_group_id ? String(r.legacy_vehicle_group_id) : null))
        .filter((v): v is string => Boolean(v)),
    ]),
  ]
  const projRows =
    options.includeFinanceStatus !== false && hasPactaProjections && projTargetIds.length > 0
      ? (
          await pool.query<QueryResultRow>(
            `SELECT target_kind, target_id, reconciliation_status, invoice_status, settlement_status, is_locked
             FROM pacta.order_finance_status_projections
             WHERE target_kind IN ('other_cost_item', 'vehicle_group')
               AND target_id IN (${placeholders(projTargetIds.length)})`,
            projTargetIds,
          )
        ).rows
      : []

  const entriesByCost = new Map<string, QueryResultRow[]>()
  for (const e of entryRows) {
    const cid = String(e.cost_item_id)
    const list = entriesByCost.get(cid) ?? []
    list.push(e)
    entriesByCost.set(cid, list)
  }

  const allocsByCost = new Map<string, QueryResultRow[]>()
  for (const a of allocRows) {
    const cid = String(a.cost_item_id)
    const list = allocsByCost.get(cid) ?? []
    list.push(a)
    allocsByCost.set(cid, list)
  }

  const occByCost = new Map<string, QueryResultRow[]>()
  for (const c of occRows) {
    const cid = String(c.cost_item_id)
    const list = occByCost.get(cid) ?? []
    list.push(c)
    occByCost.set(cid, list)
  }

  const projByKey = new Map<string, PanoramaContractFinanceMicroStatus>()
  for (const p of projRows) {
    projByKey.set(`${p.target_kind}:${p.target_id}`, {
      reconciliationStatus: (p.reconciliation_status ?? 'unreconciled') as PanoramaContractFinanceMicroStatus['reconciliationStatus'],
      invoiceStatus: (p.invoice_status ?? 'uninvoiced') as PanoramaContractFinanceMicroStatus['invoiceStatus'],
      settlementStatus: (p.settlement_status ?? 'unsettled') as PanoramaContractFinanceMicroStatus['settlementStatus'],
      isLocked: Boolean(p.is_locked),
    })
  }

  const allowedGroupSet =
    scope.mode === 'customer_groups' ? new Set(scope.allowedFolioGroupIds) : null

  // Complete status-independent deal coverage inspection for any additional deal_id referenced by matched cost items
  const extraCostDealIds = [
    ...new Set(
      itemRows
        .map((r) => (r.deal_id ? String(r.deal_id) : null))
        .filter((v): v is string => Boolean(v && !inspectedCostDealIds.has(v))),
    ),
  ]
  if (extraCostDealIds.length > 0) {
    costDealCoverage = await inspectDealContractCoverage(pool, scope, graph, extraCostDealIds, {
      statusFilter,
      scopeKind: options.scopeKind,
      scopeId: options.scopeId,
      cachedAuthAllGraph:
        preloadedAuthAllGraphObj ?? (initialCostDealIds.length > 0 ? costDealCoverage.authAllGraph : undefined),
      loadAuthAllGraph: preloadedAuthAllGraphLoader,
      existing: costDealCoverage,
    })
  }
  const { dealsWithUnauthorizedContracts, dealsWithStatusFilteredContracts, authDealCustomerCount } = costDealCoverage

  // Map fulfillment_line_id -> visible contract codes for cost allocation breakdown lines
  const visibleContractCodesByLineId = new Map<string, string[]>()
  if (hasPactaAllocs && allocRows.length > 0) {
    const costLineIds = [
      ...new Set(
        allocRows
          .map((a) => (a.fulfillment_line_id ? String(a.fulfillment_line_id) : null))
          .filter((v): v is string => Boolean(v)),
      ),
    ]
    if (costLineIds.length > 0) {
      const caRes = await pool.query<QueryResultRow & { fulfillment_line_id: string; folio_contract_id: string }>(
        `SELECT fulfillment_line_id, folio_contract_id
         FROM pacta.contract_allocations
         WHERE fulfillment_line_id IN (${placeholders(costLineIds.length)})
           AND allocation_status <> 'cancelled'`,
        costLineIds,
      )
      for (const r of caRes.rows) {
        const c = graph.contractsByFolioId.get(String(r.folio_contract_id))
        if (!c) continue
        const lid = String(r.fulfillment_line_id)
        const list = visibleContractCodesByLineId.get(lid) ?? []
        if (!list.includes(c.code)) list.push(c.code)
        visibleContractCodesByLineId.set(lid, list)
      }
    }
  }

  const isAllocationVisibleToActor = (a: QueryResultRow): boolean => {
    if (scope.mode === 'all') return true
    const execHasContractRef = Boolean(a.exec_sale_contract_id || a.exec_purchase_contract_id)
    if (scope.mode === 'customer_groups') {
      const gid = a.batch_customer_group_id ? String(a.batch_customer_group_id) : null
      if (gid && allowedGroupSet!.has(gid)) return true
      // Check via execution's visible contract(s), or pure deal-level execution on a clean deal
      if (a.exec_sale_contract_id && graph.contractsByLegalId.has(String(a.exec_sale_contract_id))) return true
      if (a.exec_purchase_contract_id && graph.contractsByLegalId.has(String(a.exec_purchase_contract_id))) return true
      if (
        !execHasContractRef &&
        a.exec_deal_id &&
        graph.dealsById.has(String(a.exec_deal_id)) &&
        !dealsWithUnauthorizedContracts.has(String(a.exec_deal_id))
      ) {
        return true
      }
      return false
    }
    if (scope.mode === 'owners') {
      if (a.fulfillment_line_id && targetLineIds.has(String(a.fulfillment_line_id))) return true
      if (a.legacy_execution_id && targetExecIds.has(String(a.legacy_execution_id))) return true
      if (a.exec_sale_contract_id && graph.contractsByLegalId.has(String(a.exec_sale_contract_id))) return true
      if (a.exec_purchase_contract_id && graph.contractsByLegalId.has(String(a.exec_purchase_contract_id))) return true
      if (
        !execHasContractRef &&
        a.exec_deal_id &&
        graph.dealsById.has(String(a.exec_deal_id)) &&
        !dealsWithUnauthorizedContracts.has(String(a.exec_deal_id))
      ) {
        return true
      }
      return false
    }
    return false
  }

  const isContractLinkVisibleToActor = (c: QueryResultRow): boolean => {
    if (scope.mode === 'all') return true
    const fid = c.folio_contract_id ? String(c.folio_contract_id) : null
    const lid = c.legal_contract_id ? String(c.legal_contract_id) : null
    if (fid && graph.contractsByFolioId.has(fid)) return true
    if (lid && graph.contractsByLegalId.has(lid)) return true
    if (scope.mode === 'customer_groups') {
      const gid = (c.cg1 ?? c.cg2) ? String(c.cg1 ?? c.cg2) : null
      return Boolean(gid && allowedGroupSet!.has(gid))
    }
    return false
  }

  const costs: PanoramaCostRow[] = []

  for (const item of itemRows) {
    const id = String(item.id)
    const allAllocs = allocsByCost.get(id) ?? []
    const allOcc = occByCost.get(id) ?? []

    // Redline #2: Inspect EVERY linked object of this cost item to detect cross-group / cross-scope pooling
    let unauthorizedCount = 0
    let authorizedCount = 0

    for (const a of allAllocs) {
      if (isAllocationVisibleToActor(a)) authorizedCount += 1
      else unauthorizedCount += 1
    }
    for (const c of allOcc) {
      if (isContractLinkVisibleToActor(c)) authorizedCount += 1
      else unauthorizedCount += 1
    }
    if (item.contract_id && allOcc.length === 0) {
      if (graph.contractsByLegalId.has(String(item.contract_id))) authorizedCount += 1
      else unauthorizedCount += 1
    }
    const hasExplicitTargetLink =
      allAllocs.length > 0 || allOcc.length > 0 || Boolean(item.contract_id)
    const isPureDealBundle =
      !hasExplicitTargetLink && item.allocation_scope !== 'order_allocated'

    if (item.deal_id && !hasExplicitTargetLink) {
      const did = String(item.deal_id)
      if (graph.dealsById.has(did)) authorizedCount += 1
      else unauthorizedCount += 1
      if (isPureDealBundle && dealsWithUnauthorizedContracts.has(did)) {
        unauthorizedCount += 1
      }
    }

    if (scope.mode !== 'all' && authorizedCount === 0) continue
    const isScopeTruncated = scope.mode !== 'all' && unauthorizedCount > 0

    const entries = (entriesByCost.get(id) ?? []).map((e) => ({
      id: String(e.id),
      entry_type: String(e.entry_type),
      amount: String(e.amount),
      idempotency_key: e.idempotency_key ? String(e.idempotency_key) : null,
      reversal_of_entry_id: e.reversal_of_entry_id ? String(e.reversal_of_entry_id) : null,
    }))
    const entrySummary = summarizeBusinessCostEntries(entries)
    const status: 'estimated' | 'actual' | 'reconciled' =
      entrySummary.totalActualFen > 0n && entrySummary.totalEstimateFen > 0n
        ? 'reconciled'
        : entrySummary.totalActualFen > 0n
          ? 'actual'
          : 'estimated'

    const allocationScope: 'contract_only' | 'order_allocated' =
      item.allocation_scope === 'order_allocated' ? 'order_allocated' : 'contract_only'
    const borneBy: 'company' | 'supplier' | 'customer' =
      item.borne_by === 'supplier' || item.borne_by === 'customer' ? item.borne_by : 'company'

    // Compute scoped amount strictly for matched allocations within THIS queried scope & actor visibility
    const inScopeAllocs = allAllocs.filter((a) => {
      if (!isAllocationVisibleToActor(a)) return false
      const lineMatch = a.fulfillment_line_id && targetLineIds.has(String(a.fulfillment_line_id))
      const execMatch = a.legacy_execution_id && targetExecIds.has(String(a.legacy_execution_id))
      const batchMatch =
        options.scopeKind === 'batch' &&
        a.dispatch_batch_id &&
        String(a.dispatch_batch_id) === options.scopeId
      return Boolean(lineMatch || execMatch || batchMatch)
    })

    // Deduplicate allocation rows by (fulfillment_line_id || legacy_execution_id || alloc.id)
    const dedupedInScopeAllocs = new Map<string, QueryResultRow>()
    for (const a of inScopeAllocs) {
      const key = a.fulfillment_line_id
        ? `line:${a.fulfillment_line_id}`
        : a.legacy_execution_id
          ? `exec:${a.legacy_execution_id}`
          : `alloc:${a.id}`
      if (!dedupedInScopeAllocs.has(key)) dedupedInScopeAllocs.set(key, a)
    }

    const hasOrderAllocations = allocationScope === 'order_allocated' || allAllocs.length > 0
    let scopedAmountFen: bigint | null = null
    if (hasOrderAllocations) {
      // Strictly sum ONLY allocations falling into THIS contract/deal scope (0 when none landed here; NEVER fall back to whole bill!)
      let sumFen = 0n
      for (const a of dedupedInScopeAllocs.values()) {
        sumFen += parseMoneyToFen(a.allocated_amount ?? 0)
      }
      scopedAmountFen = sumFen
    } else {
      // No order allocations: avoid double-counting shared multi-contract costs in single-contract or partial-deal views
      const linkedContractKeys = new Set<string>()
      let hasExternalContractLink = false
      for (const c of allOcc) {
        const fid = c.folio_contract_id ? String(c.folio_contract_id) : null
        const lid = c.legal_contract_id ? String(c.legal_contract_id) : null
        const resolvedFid = fid ?? (lid ? (graph.contractsByLegalId.get(lid)?.folioContractId ?? null) : null)
        const normKey = resolvedFid ? `f:${resolvedFid}` : lid ? `l:${lid}` : ''
        if (normKey) linkedContractKeys.add(normKey)
        const inTarget = (resolvedFid && targetFolioIds.has(resolvedFid)) || (lid && targetLegalIds.has(lid))
        if (!inTarget) hasExternalContractLink = true
      }
      if (item.contract_id && linkedContractKeys.size === 0) {
        const lid = String(item.contract_id)
        linkedContractKeys.add(`l:${lid}`)
        if (!targetLegalIds.has(lid)) hasExternalContractLink = true
      }

      const dealIdStr = item.deal_id ? String(item.deal_id) : null
      const isMultiCustomerDeal = Boolean(dealIdStr && authDealCustomerCount(dealIdStr) > 1)
      const isStatusFilteredDeal = Boolean(dealIdStr && dealsWithStatusFilteredContracts.has(dealIdStr))

      if (isScopeTruncated) {
        scopedAmountFen = null
      } else if (options.scopeKind === 'contract' && linkedContractKeys.size > 1) {
        // Multi-contract shared cost without per-contract split: show whole-bill effectiveAmount only; scopedAmount is null ('—')
        scopedAmountFen = null
      } else if ((options.scopeKind === 'deal' || options.scopeKind === 'customer') && hasExternalContractLink) {
        scopedAmountFen = null
      } else if (
        dealIdStr &&
        linkedContractKeys.size === 0 &&
        (isStatusFilteredDeal ||
          (options.scopeKind === 'customer' && !isAllCustomersScope && isMultiCustomerDeal))
      ) {
        // Deal-level bundle cost on a status-filtered deal or multi-customer deal under a single-customer slice:
        // never claim 100% of whole-deal bundle into a partial slice
        scopedAmountFen = null
      } else {
        scopedAmountFen = entrySummary.effectiveFen
      }
    }

    // Source scope badge
    const visibleContractRefs: PanoramaCostRow['contractRefs'] = []
    for (const c of allOcc) {
      if (!isContractLinkVisibleToActor(c)) continue
      visibleContractRefs.push({
        legalContractId: c.legal_contract_id ? String(c.legal_contract_id) : null,
        folioContractId: c.folio_contract_id ? String(c.folio_contract_id) : null,
        code: String(c.code ?? c.folio_contract_id ?? c.legal_contract_id ?? ''),
        title: c.title ? String(c.title) : null,
      })
    }
    if (visibleContractRefs.length === 0 && item.contract_id) {
      const lc = graph.contractsByLegalId.get(String(item.contract_id))
      if (lc) {
        visibleContractRefs.push({
          legalContractId: lc.legalContractId,
          folioContractId: lc.folioContractId,
          code: lc.code,
          title: lc.title,
        })
      }
    }

    const sourceScope: PanoramaCostSourceScope =
      allocationScope === 'order_allocated' || dedupedInScopeAllocs.size > 0
        ? 'order_allocated'
        : visibleContractRefs.length > 0 || Boolean(item.contract_id)
          ? 'contract_direct'
          : 'deal_bundle'

    const proj =
      projByKey.get(`other_cost_item:${id}`) ??
      (item.legacy_vehicle_group_id ? projByKey.get(`vehicle_group:${item.legacy_vehicle_group_id}`) : undefined) ?? {
        reconciliationStatus: 'unreconciled' as const,
        invoiceStatus: 'uninvoiced' as const,
        settlementStatus: 'unsettled' as const,
        isLocked: false,
      }

    const dealMeta = item.deal_id ? graph.dealsById.get(String(item.deal_id)) ?? null : null

    // Build authorized allocation breakdown lines (strictly masking out-of-scope lines)
    const allocationLines: PanoramaCostAllocationLine[] = []
    let maskedAllocationCount = 0
    const seenAllocLineKeys = new Set<string>()
    for (const a of allAllocs) {
      if (!isAllocationVisibleToActor(a)) {
        maskedAllocationCount += 1
        continue
      }
      const lineId = a.fulfillment_line_id ? String(a.fulfillment_line_id) : null
      const execId = a.legacy_execution_id ? String(a.legacy_execution_id) : null
      const dedupeKey = lineId ? `line:${lineId}` : execId ? `exec:${execId}` : `alloc:${a.id}`
      if (seenAllocLineKeys.has(dedupeKey)) continue
      seenAllocLineKeys.add(dedupeKey)

      const inCurrentScope = Boolean(
        (lineId && targetLineIds.has(lineId)) || (execId && targetExecIds.has(execId)),
      )
      const contractCodes: string[] = []
      if (lineId) {
        for (const code of visibleContractCodesByLineId.get(lineId) ?? []) {
          if (!contractCodes.includes(code)) contractCodes.push(code)
        }
      }
      if (execId) {
        for (const lid of [a.exec_sale_contract_id, a.exec_purchase_contract_id]) {
          if (!lid) continue
          const c = graph.contractsByLegalId.get(String(lid))
          if (c && !contractCodes.includes(c.code)) contractCodes.push(c.code)
        }
      }
      const rawPid = a.line_product_id
        ? String(a.line_product_id)
        : a.exec_product_id
          ? (graph.bindings.richerProductToFolioProduct.get(String(a.exec_product_id)) ?? String(a.exec_product_id))
          : null
      const prodName = rawPid ? (graph.catalog.productsById.get(rawPid)?.name ?? null) : null
      const batchCode =
        (a.batch_code ? String(a.batch_code) : null) ??
        (a.exec_batch_code ? String(a.exec_batch_code) : null) ??
        (a.exec_reference ? String(a.exec_reference) : null) ??
        (execId ? `EX-${execId.slice(0, 8)}` : null)

      let allocAmtText: string | null = null
      if (a.allocated_amount !== null && a.allocated_amount !== undefined && a.allocated_amount !== '') {
        try {
          allocAmtText = formatFenToMoney(parseMoneyToFen(a.allocated_amount))
        } catch {
          allocAmtText = null
        }
      }

      allocationLines.push({
        id: String(a.id),
        targetKind: lineId ? 'fulfillment_line' : 'legacy_execution',
        dispatchBatchId: a.dispatch_batch_id ? String(a.dispatch_batch_id) : null,
        batchCode,
        fulfillmentLineId: lineId,
        executionId: execId,
        contractCodes,
        productName: prodName,
        allocatedAmount: allocAmtText,
        inCurrentScope,
      })
    }

    costs.push({
      id,
      code: item.code ? String(item.code) : null,
      costType: String(item.cost_type),
      label: String(item.label),
      sourceScope,
      allocationScope,
      borneBy,
      currency: String(item.currency ?? 'CNY'),
      effectiveAmount: isScopeTruncated ? null : formatFenToMoney(entrySummary.effectiveFen),
      estimatedAmount: isScopeTruncated ? null : formatFenToMoney(entrySummary.totalEstimateFen),
      actualAmount: isScopeTruncated ? null : formatFenToMoney(entrySummary.totalActualFen),
      offsetAmount: isScopeTruncated ? null : formatFenToMoney(entrySummary.totalOffsetFen),
      scopedAmount: scopedAmountFen !== null ? formatFenToMoney(scopedAmountFen) : null,
      isScopeTruncated,
      status,
      isLocked: proj.isLocked,
      reconciliationStatus: proj.reconciliationStatus,
      invoiceStatus: proj.invoiceStatus,
      settlementStatus: proj.settlementStatus,
      payeePartyName: item.payee_party_name ? String(item.payee_party_name) : null,
      ownEntityName: item.own_entity_name ? String(item.own_entity_name) : null,
      dealId: dealMeta?.id ?? null,
      dealName: dealMeta?.name ?? null,
      contractRefs: visibleContractRefs,
      allocationLines,
      maskedAllocationCount,
      matchedAllocationCount: dedupedInScopeAllocs.size,
      periodStart: toDateOnly(item.period_start),
      periodEnd: toDateOnly(item.period_end),
      expectedPaymentDate: toDateOnly(item.expected_payment_date),
      notes: String(item.notes ?? ''),
      createdAt: toIso(item.created_at),
    })
  }

  return {
    scopeKind: options.scopeKind,
    scopeId: options.scopeId,
    scopeLabel: anchor.scopeLabel,
    customerName: anchor.customerName,
    parentDeal: anchor.parentDeal,
    dealBundleCostCount,
    costs,
    summaryByBorneAndCurrency: summarizePanoramaCosts(costs),
  }
}
