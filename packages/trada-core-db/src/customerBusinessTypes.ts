export const ALL_CUSTOMERS_KEY = '__all__'
export const STOCKPILE_PURCHASE_BUCKET_KEY = '__stockpile_purchase__'
export const PENDING_ATTRIBUTION_BUCKET_KEY = '__pending_attribution__'
export const UNGROUPED_SUB_BUSINESS_ID = '__ungrouped__'

export type CustomerBusinessScope =
  | { mode: 'all' }
  | { mode: 'customer_groups'; allowedFolioGroupIds: readonly string[] }
  | { mode: 'owners'; visibleOwnerAuthUserIds: readonly string[] }

export type CustomerKeyKind = 'all' | 'group' | 'standalone_entity' | 'stockpile_purchase' | 'pending_attribution'

export type CustomerBusinessStatusFilter = 'active' | 'archived' | 'all'

export interface CurrencyAmountItem {
  currency: string
  amount: string
}

export interface CustomerDirectoryItem {
  key: string
  kind: 'group' | 'standalone_entity'
  recordId: string
  code: string | null
  name: string
  dealCount: number
  saleContractCount: number
  purchaseContractCount: number
  saleTotalTon: number | null
  saleMissingTonCount: number
  saleAmountsByCurrency: CurrencyAmountItem[]
  saleAmountMissingCount: number
}

export interface SpecialBucketSummary {
  key: typeof STOCKPILE_PURCHASE_BUCKET_KEY | typeof PENDING_ATTRIBUTION_BUCKET_KEY
  label: string
  dealCount: number
  contractCount: number
  saleContractCount: number
  purchaseContractCount: number
}

export interface CustomerDirectoryPayload {
  customers: CustomerDirectoryItem[]
  specialBuckets: {
    stockpilePurchase: SpecialBucketSummary
    pendingAttribution: SpecialBucketSummary
  }
  allSummary: {
    totalCustomerCount: number
    totalDealCount: number
    totalContractCount: number
    saleContractCount: number
    purchaseContractCount: number
  }
}

export interface SubBusinessCurrencyShare {
  currency: string
  amount: string
  sharePercent: number | null
}

export interface SubBusinessShareItem {
  id: string
  code: string | null
  name: string
  tradeType: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  ownerAuthUserId: string | null
  ownerDisplayName: string | null
  status: 'draft' | 'active' | 'closed'
  isVirtual: boolean
  isWritableTarget: boolean
  isSlicedAcrossCustomers: boolean
  saleContractCount: number
  purchaseContractCount: number
  orderCount: number
  costCount: number
  dealOnlyCostCount: number
  saleTon: number | null
  saleTonCoveredCount: number
  saleTonMissingCount: number
  saleTonSharePercent: number | null
  saleAmountsByCurrency: SubBusinessCurrencyShare[]
  saleAmountMissingCount: number
  canDelete: boolean
}

export interface TonnageShareSegment {
  subBusinessId: string
  name: string
  valueTon: number
  sharePercent: number
  isVirtual: boolean
}

export interface CurrencyShareSegment {
  subBusinessId: string
  name: string
  amount: string
  sharePercent: number
  isVirtual: boolean
}

export interface CurrencyShareBar {
  currency: string
  totalAmount: string
  coveredCount: number
  segments: CurrencyShareSegment[]
}

export interface CustomerShareSummary {
  tonnage: {
    totalTon: number | null
    coveredCount: number
    missingCount: number
    segments: TonnageShareSegment[]
  }
  currencies: CurrencyShareBar[]
  amountMissingCount: number
}

export type SupplyEvidenceKind = 'fulfilled' | 'supply_link' | 'contract_link'

export interface LinkedSaleContractRef {
  folioContractId: string
  legalContractId: string | null
  code: string
  title: string
  /** Highest-priority verified evidence connecting this purchase contract to the sale contract */
  evidenceKind: SupplyEvidenceKind
  /** All verified evidence kinds ordered by priority: fulfilled > supply_link > contract_link */
  evidenceKinds: SupplyEvidenceKind[]
  /** Verified fulfilled tonnage when unambiguously paired (null when multi-to-multi or not yet fulfilled) */
  fulfilledTon: number | null
  /** Active supply link reservation details when present */
  plannedQuantity: number | null
  plannedUnit: string | null
  productName: string | null
  tierLabel: string | null
  deliveryMode: 'port_warehouse' | 'direct_ship' | null
  targetWarehouseName: string | null
}

export interface PanoramaContractFinanceMicroStatus {
  reconciliationStatus: 'unreconciled' | 'reconciling' | 'reconciled'
  invoiceStatus: 'uninvoiced' | 'partially_invoiced' | 'invoiced'
  settlementStatus: 'unsettled' | 'partially_settled' | 'settled'
  isLocked: boolean
}

export interface PanoramaContractRow {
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
  customerKey: string
  customerGroupId: string | null
  customerGroupName: string | null
  dealId: string | null
  dealCode: string | null
  dealName: string | null
  subBusinessId: string
  ownEntityIds: string[]
  ownEntityNames: string[]
  counterpartyEntityIds: string[]
  counterpartyEntityNames: string[]
  productIds: string[]
  productNames: string[]
  currency: string | null
  totalTaxInclusiveAmount: string | null
  amountMissingReason: string | null
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedTon: number | null
  tonMissingReason: string | null
  isFrameworkUnlimited: boolean
  isExcludedFromDenominator: boolean
  denominatorExclusionReason: string | null
  pendingPickupBoxQty: number
  inTransitBoxQty: number
  receivedBoxQty: number
  pendingPickupTon: number
  inTransitTon: number
  receivedTon: number
  orderCount: number
  costCount: number
  financeStatus: PanoramaContractFinanceMicroStatus | null
  linkedSaleContracts: LinkedSaleContractRef[]
  isSharedAcrossCustomers: boolean
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  createdAt: string
  version: number
}

export interface CustomerBusinessWorkspacePayload {
  customer: {
    key: string
    kind: CustomerKeyKind
    recordId: string | null
    code: string | null
    name: string
    entityNames: string[]
  }
  statusFilter: CustomerBusinessStatusFilter
  subBusinesses: SubBusinessShareItem[]
  shareSummary: CustomerShareSummary
  salesContracts: PanoramaContractRow[]
  purchaseContracts: PanoramaContractRow[]
  productOptions: Array<{ id: string; name: string }>
}

export interface PanoramaOrderContractAllocation {
  allocationId: string
  direction: 'purchase' | 'sale'
  /** True when the counterparty contract falls outside the actor's authorization scope */
  isMaskedOutOfScope: boolean
  folioContractId: string | null
  legalContractId: string | null
  contractCode: string | null
  contractTitle: string | null
  counterpartyName: string | null
  tierLabel: string | null
  orderedBoxQty: number | null
  pickupBoxQty: number | null
  receivedBoxQty: number | null
  orderedQtyTon: number | null
  pickupQtyTon: number | null
  receivedQtyTon: number | null
  currency: string | null
  unitPrice: string | null
  amount: string | null
  amountMissingReason: string | null
  costSourceMode: 'contract_tier' | 'warehouse_pool_mwac' | null
  targetWarehouseName: string | null
}

export interface PanoramaOrderRow {
  id: string
  sourceKind: 'pacta_line' | 'legacy_execution'
  dispatchBatchId: string | null
  batchCode: string
  vehicleGroupId: string | null
  vehicleGroupCode: string | null
  vehicleNumber: string | null
  fulfillmentLineId: string | null
  executionId: string | null
  dispatchDate: string | null
  actualReceivedDate: string | null
  productId: string | null
  productName: string
  packageUnit: string
  orderedBoxQty: number | null
  pickupBoxQty: number | null
  receivedBoxQty: number | null
  orderedQtyTon: number | null
  pickupQtyTon: number | null
  receivedQtyTon: number | null
  contractDirection: 'sale' | 'purchase' | 'both' | 'other'
  saleContractId: string | null
  saleContractCode: string | null
  purchaseContractId: string | null
  purchaseContractCode: string | null
  /** Full in-scope purchase allocations for this order line (never truncated to first) */
  purchaseAllocations: PanoramaOrderContractAllocation[]
  /** Full in-scope sale allocations for this order line (never truncated to first) */
  saleAllocations: PanoramaOrderContractAllocation[]
  /** Count of out-of-scope purchase allocations masked to prevent IDOR */
  maskedPurchaseAllocationCount: number
  /** Count of out-of-scope sale allocations masked to prevent IDOR */
  maskedSaleAllocationCount: number
  dealId: string | null
  dealName: string | null
  currency: string | null
  orderContractAmount: string | null
  orderAmountMissingReason: string | null
  costCount: number
  fulfillmentStatus: string
  receiptStatus: string
  financeStatus: {
    reconciliationStatus: 'unreconciled' | 'reconciling' | 'reconciled'
    invoiceStatus: 'uninvoiced' | 'partially_invoiced' | 'invoiced'
    settlementStatus: 'unsettled' | 'partially_settled' | 'settled'
    isLocked: boolean
  } | null
}

export interface CustomerBusinessOrdersPayload {
  scopeKind: 'customer' | 'deal' | 'contract' | 'batch'
  scopeId: string
  scopeLabel: string
  customerName: string | null
  parentDeal: { id: string; code: string; name: string } | null
  orders: PanoramaOrderRow[]
  summary: {
    totalOrderCount: number
    totalOrderedTon: number | null
    totalReceivedTon: number | null
    contractAmountsByCurrency: CurrencyAmountItem[]
    missingAmountCount: number
  }
}

export type PanoramaCostSourceScope = 'deal_bundle' | 'contract_direct' | 'order_allocated'

export interface PanoramaCostAllocationLine {
  id: string
  targetKind: 'fulfillment_line' | 'legacy_execution'
  dispatchBatchId: string | null
  batchCode: string | null
  fulfillmentLineId: string | null
  executionId: string | null
  contractCodes: string[]
  productName: string | null
  allocatedAmount: string | null
  inCurrentScope: boolean
}

export interface PanoramaCostRow {
  id: string
  code: string | null
  costType: string
  label: string
  sourceScope: PanoramaCostSourceScope
  allocationScope: 'contract_only' | 'order_allocated'
  borneBy: 'company' | 'supplier' | 'customer'
  currency: string
  /** Null when cross-group truncated so unauthorized whole-bill totals never leak */
  effectiveAmount: string | null
  estimatedAmount: string | null
  actualAmount: string | null
  offsetAmount: string | null
  /** Amount attributed/allocated strictly to the queried scope & visible authorization */
  scopedAmount: string | null
  isScopeTruncated: boolean
  status: 'estimated' | 'actual' | 'reconciled'
  isLocked: boolean
  reconciliationStatus: 'unreconciled' | 'reconciling' | 'reconciled'
  invoiceStatus: 'uninvoiced' | 'partially_invoiced' | 'invoiced'
  settlementStatus: 'unsettled' | 'partially_settled' | 'settled'
  payeePartyName: string | null
  ownEntityName: string | null
  dealId: string | null
  dealName: string | null
  contractRefs: Array<{ legalContractId: string | null; folioContractId: string | null; code: string; title: string | null }>
  /** Authorized order/execution allocation breakdown lines for this cost item */
  allocationLines: PanoramaCostAllocationLine[]
  /** Count of out-of-scope allocation lines masked (never reveals unauthorized contract/amount) */
  maskedAllocationCount: number
  matchedAllocationCount: number
  periodStart: string | null
  periodEnd: string | null
  expectedPaymentDate: string | null
  notes: string
  createdAt: string
}

export interface PanoramaCostSummaryItem {
  borneBy: 'company' | 'supplier' | 'customer'
  currency: string
  totalScopedAmount: string
  itemCount: number
}

export interface CustomerBusinessCostsPayload {
  scopeKind: 'customer' | 'deal' | 'contract' | 'batch'
  scopeId: string
  scopeLabel: string
  customerName: string | null
  parentDeal: { id: string; code: string; name: string } | null
  /** Number of deal-level bundle costs (contract_id IS NULL, deal_id = parentDeal.id) when viewing a single contract */
  dealBundleCostCount: number
  costs: PanoramaCostRow[]
  summaryByBorneAndCurrency: PanoramaCostSummaryItem[]
}

/* ============================================================================
 * 4-Ring Customer Business Lineage (Left Purchase -> Hub -> Right Sales -> Attribution)
 * ============================================================================ */

export type LineageEvidenceKind = 'fulfilled' | 'supply_link' | 'contract_link' | 'same_deal'

export type LineageAnchorKind = 'customer' | 'deal' | 'contract' | 'batch'

export interface LineageAnchorInfo {
  anchorKind: LineageAnchorKind
  anchorId: string
  folioContractId: string | null
  contractKind: 'sale' | 'purchase' | 'transport' | 'tripartite' | 'other' | null
  dealId: string | null
  dispatchBatchId?: string | null
  code: string | null
  title: string
  customerKey: string
  customerName: string
}

export interface LineageContractAddendumRef {
  folioContractId: string
  code: string
  title: string
  documentNature: 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
  addendumMode: 'incremental' | 'override' | null
  agreedTon: number | null
  currency: string | null
  totalTaxInclusiveAmount: string | null
  isIncludedInDenominator: boolean
  exclusionReason: string | null
}

export interface LineagePurchaseDestinationRef {
  folioContractId: string
  code: string
  title: string
  customerName: string | null
  evidenceKind: SupplyEvidenceKind
  fulfilledTon: number | null
  plannedQuantity: number | null
  plannedUnit: string | null
  inCurrentCustomer: boolean
}

export interface LineageUpstreamPurchaseNode {
  nodeId: string
  kind: 'purchase_contract' | 'warehouse_pool'
  isAnchor: boolean
  folioContractId: string | null
  legalContractId: string | null
  code: string
  title: string
  documentNature: 'formal' | 'framework' | 'addendum' | 'quotation' | 'other' | null
  addendumMode: 'incremental' | 'override' | null
  parentContractId: string | null
  parentContractCode: string | null
  supplierNames: string[]
  ownEntityNames: string[]
  productNames: string[]
  agreedTon: number | null
  agreedQuantity: number | null
  agreedUnit: string | null
  isFrameworkUnlimited?: boolean
  pendingPickupTon?: number
  inTransitTon?: number
  receivedTon?: number
  currency: string | null
  totalTaxInclusiveAmount: string | null
  amountMissingReason: string | null
  evidenceKind: LineageEvidenceKind
  linkedFulfilledTon: number | null
  linkedPlannedQty: number | null
  linkedPlannedUnit: string | null
  relatedAddendums: LineageContractAddendumRef[]
  otherDestinations: LineagePurchaseDestinationRef[]
  /** Count of out-of-scope destinations masked (zero unauthorized contract/customer/amount leakage) */
  outOfScopeDestinationCount: number
}

export interface LineageCostBrief {
  id: string
  code: string | null
  costType: string
  label: string
  sourceScope: PanoramaCostSourceScope
  borneBy: 'company' | 'supplier' | 'customer'
  currency: string
  effectiveAmount: string | null
  scopedAmount: string | null
  isScopeTruncated: boolean
  allocationLines: PanoramaCostAllocationLine[]
  maskedAllocationCount: number
}

export type LineageOrderFulfillmentMode =
  | 'stockpile_inbound'
  | 'warehouse_outbound'
  | 'direct_ship'
  | 'transfer_or_sample'

export interface LineageBatchVehicleInfo {
  id: string
  code: string | null
  vehicleNumber: string | null
  vehicleType: string | null
  driverName: string | null
  driverPhone: string | null
  externalSharedTonnage: number | null
  isAssignedToLine: boolean
}

export interface LineageFulfillmentBatchNode {
  nodeId: string
  isAnchor?: boolean
  sourceKind: 'pacta_line' | 'legacy_execution'
  dispatchBatchId: string | null
  fulfillmentLineId: string | null
  executionId: string | null
  batchCode: string
  fulfillmentMode: LineageOrderFulfillmentMode
  businessType: string | null
  shipFromWarehouseKind: string | null
  vehicleGroupCode: string | null
  vehicleNumber: string | null
  dispatchDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  productName: string
  packageUnit: string
  orderedBoxQty: number | null
  pickupBoxQty: number | null
  receivedBoxQty: number | null
  orderedQtyTon: number | null
  pickupQtyTon: number | null
  receivedQtyTon: number | null
  pickupStatus: string | null
  receiptStatus: string | null
  varianceBoxQty: number | null
  varianceReason: string | null
  fulfillmentStatus: string
  shipFromWarehouseName: string | null
  shipToWarehouseName: string | null
  receivingCompanyName: string | null
  receiverName: string | null
  receiverPhone: string | null
  receiverAddress: string | null
  notes: string | null
  vehicles: LineageBatchVehicleInfo[]
  purchaseAllocations: PanoramaOrderContractAllocation[]
  maskedPurchaseAllocationCount: number
  saleAllocations: PanoramaOrderContractAllocation[]
  maskedSaleAllocationCount: number
  costCount: number
  costsByCurrency: CurrencyAmountItem[]
  costItems: LineageCostBrief[]
}

export interface LineageSupplyPlanNode {
  nodeId: string
  supplyLinkId: string
  purchaseNodeId: string | null
  purchaseContractId: string | null
  purchaseContractCode: string | null
  salesContractId: string
  salesContractCode: string
  productName: string
  tierLabel: string | null
  deliveryMode: 'port_warehouse' | 'direct_ship'
  costSourceMode: 'contract_tier' | 'warehouse_pool_mwac'
  targetWarehouseName: string | null
  plannedQuantity: number | null
  plannedUnit: string | null
  note: string | null
}

export interface LineageContractLinkBridgeNode {
  nodeId: string
  purchaseNodeId: string
  purchaseContractCode: string
  salesContractId: string
  salesContractCode: string
}

export interface LineageFulfillmentHub {
  batches: LineageFulfillmentBatchNode[]
  totalBatchCount: number
  hasMoreBatches: boolean
  batchLimit: number
  supplyPlans: LineageSupplyPlanNode[]
  contractLinkBridges: LineageContractLinkBridgeNode[]
  costSummaryByBorneAndCurrency: PanoramaCostSummaryItem[]
  costs: LineageCostBrief[]
  dealBundleCostCount: number
}

export interface LineageDownstreamSaleNode {
  nodeId: string
  isAnchor: boolean
  folioContractId: string
  legalContractId: string | null
  code: string
  title: string
  documentNature: 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
  addendumMode: 'incremental' | 'override' | null
  parentContractId: string | null
  parentContractCode: string | null
  customerKey: string
  customerDisplayName: string
  customerEntityNames: string[]
  ownEntityNames: string[]
  productNames: string[]
  dealId: string | null
  dealName: string | null
  subBusinessId: string
  agreedTon: number | null
  agreedQuantity: number | null
  agreedUnit: string | null
  isFrameworkUnlimited: boolean
  currency: string | null
  totalTaxInclusiveAmount: string | null
  amountMissingReason: string | null
  isExcludedFromDenominator: boolean
  denominatorExclusionReason: string | null
  pendingPickupTon: number
  inTransitTon: number
  receivedTon: number
  orderCount: number
  relatedAddendums: LineageContractAddendumRef[]
  evidenceKind: LineageEvidenceKind
}

export interface LineageSubBusinessNode {
  nodeId: string
  subBusinessId: string
  isVirtual: boolean
  isAnchor: boolean
  code: string | null
  name: string
  tradeType: string | null
  status: 'draft' | 'active' | 'closed'
  ownerDisplayName: string | null
  saleContractCount: number
  purchaseContractCount: number
  saleTon: number | null
  saleTonSharePercent: number | null
  saleAmountsByCurrency: SubBusinessCurrencyShare[]
  costSummaryByBorneAndCurrency: PanoramaCostSummaryItem[]
  saleNodeIds: string[]
}

export interface LineageInvolvedCustomer {
  customerKey: string
  name: string
  code: string | null
}

export interface LineageCustomerAttribution {
  nodeId: string
  customerKey: string
  kind: CustomerKeyKind
  code: string | null
  name: string
  entityNames: string[]
  involvedCustomers: LineageInvolvedCustomer[]
  shareSummary: CustomerShareSummary
  subBusinesses: LineageSubBusinessNode[]
}

export interface LineageEdge {
  id: string
  fromNodeId: string
  toNodeId: string
  kind: 'fulfilled' | 'supply_plan' | 'contract_link' | 'attribution'
  label: string | null
}

export interface CustomerBusinessLineagePayload {
  anchor: LineageAnchorInfo
  upstreamPurchases: LineageUpstreamPurchaseNode[]
  fulfillmentHub: LineageFulfillmentHub
  downstreamSales: LineageDownstreamSaleNode[]
  attribution: LineageCustomerAttribution
  edges: LineageEdge[]
}

/* ============================================================================
 * Lineage Board Cascading Filter Options (Customer / Deal / Contract / Batch)
 * ============================================================================ */

export interface LineageOptionCustomer {
  key: string
  kind: 'group' | 'standalone_entity' | 'stockpile_purchase' | 'pending_attribution'
  code: string | null
  name: string
  dealCount: number
  saleContractCount: number
  purchaseContractCount: number
}

export interface LineageOptionDeal {
  id: string
  code: string | null
  name: string
  customerKey: string
  customerName: string
  saleContractCount: number
  purchaseContractCount: number
  orderCount: number
}

export interface LineageOptionContract {
  folioContractId: string
  code: string
  contractNumber: string
  title: string
  kind: 'sale' | 'purchase'
  counterpartyName: string | null
  dealId: string | null
  dealName: string | null
  customerKey: string
  quantityTon: number | null
}

export interface LineageOptionBatch {
  batchId: string
  batchCode: string
  dispatchDate: string | null
  status: string
  shipToWarehouseName: string | null
  summaryLabel: string
  saleContractNumbers: string[]
  purchaseContractNumbers: string[]
  quantityTon: number | null
}

export interface LineageDefaultAnchor {
  anchorKind: LineageAnchorKind
  anchorId: string
  label: string
  customerKey: string
}

export interface CustomerBusinessLineageOptionsPayload {
  customers: LineageOptionCustomer[]
  deals: LineageOptionDeal[]
  contracts: LineageOptionContract[]
  batches: LineageOptionBatch[]
  defaultAnchor: LineageDefaultAnchor | null
}
