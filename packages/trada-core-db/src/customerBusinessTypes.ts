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

export interface LinkedSaleContractRef {
  folioContractId: string
  legalContractId: string | null
  code: string
  title: string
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
  scopeKind: 'deal' | 'contract'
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
  scopeKind: 'deal' | 'contract'
  scopeId: string
  scopeLabel: string
  customerName: string | null
  parentDeal: { id: string; code: string; name: string } | null
  /** Number of deal-level bundle costs (contract_id IS NULL, deal_id = parentDeal.id) when viewing a single contract */
  dealBundleCostCount: number
  costs: PanoramaCostRow[]
  summaryByBorneAndCurrency: PanoramaCostSummaryItem[]
}
