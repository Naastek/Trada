export const ALL_CUSTOMERS_KEY = '__all__'
export const STOCKPILE_PURCHASE_BUCKET_KEY = '__stockpile_purchase__'
export const PENDING_ATTRIBUTION_BUCKET_KEY = '__pending_attribution__'
export const UNGROUPED_SUB_BUSINESS_ID = '__ungrouped__'

export type CustomerBusinessHost = 'pacta' | 'richer'
export type CustomerBusinessMetric = 'sale_tonnage' | 'sale_tax_inclusive_amount'
export type CustomerBusinessStatusFilter = 'active' | 'archived' | 'all'
export type CustomerKeyKind = 'all' | 'group' | 'standalone_entity' | 'stockpile_purchase' | 'pending_attribution'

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

export interface PanoramaHostCapabilities {
  canAccessPacta?: boolean
  canWriteContracts?: boolean
  canAssignOwner?: boolean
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
  hostCapabilities?: PanoramaHostCapabilities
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
  financeStatus: PanoramaContractFinanceMicroStatus | null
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
  effectiveAmount: string | null
  estimatedAmount: string | null
  actualAmount: string | null
  offsetAmount: string | null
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
  contractRefs: Array<{
    legalContractId: string | null
    folioContractId: string | null
    code: string
    title: string | null
  }>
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
  dealBundleCostCount: number
  costs: PanoramaCostRow[]
  summaryByBorneAndCurrency: PanoramaCostSummaryItem[]
}

export interface CustomerBusinessApiClient {
  fetchCustomers: (params?: { q?: string; status?: CustomerBusinessStatusFilter }) => Promise<CustomerDirectoryPayload>
  fetchWorkspace: (params: {
    customerKey: string
    status?: CustomerBusinessStatusFilter
    q?: string
    productId?: string
  }) => Promise<CustomerBusinessWorkspacePayload>
  fetchOrders: (params: {
    scopeKind: 'deal' | 'contract'
    scopeId: string
    customerKey?: string
  }) => Promise<CustomerBusinessOrdersPayload>
  fetchCosts: (params: {
    scopeKind: 'deal' | 'contract'
    scopeId: string
    customerKey?: string
  }) => Promise<CustomerBusinessCostsPayload>
}

export interface CustomerBusinessHostContext {
  customerKey: string
  customerGroupId: string | null
  customerName: string
  subBusinessId: string | null
  subBusinessName: string | null
}

export interface CustomerBusinessHostActions {
  /** Pacta: create new sub-business (TradeDeal) prefilled with current customer */
  onCreateSubBusiness?: (ctx: CustomerBusinessHostContext) => void
  /** Pacta: create new contract prefilled with current customer/sub-business */
  onCreateContract?: (ctx: CustomerBusinessHostContext & { direction?: 'sale' | 'purchase' }) => void
  /** Pacta: edit sub-business settings */
  onEditSubBusiness?: (sub: SubBusinessShareItem, ctx: CustomerBusinessHostContext) => void
  /** Pacta: archive sub-business */
  onArchiveSubBusiness?: (sub: SubBusinessShareItem, ctx: CustomerBusinessHostContext) => void
  /** Pacta: delete empty sub-business (host handles confirmMode="hold") */
  onDeleteSubBusiness?: (sub: SubBusinessShareItem, ctx: CustomerBusinessHostContext) => void
  /** Pacta: open contract detail tab (keep-alive ContractDetailTabPanel) */
  onOpenContractDetail?: (contract: PanoramaContractRow) => void
  /** Pacta: open contract detail tab directly in inline edit mode */
  onEditContract?: (contract: PanoramaContractRow) => void
  /** Pacta: create addendum prefilled with parent contract */
  onCreateAddendum?: (contract: PanoramaContractRow) => void
  /** Pacta: move contract to a target sub-business (or null to unassign) via menu or drag-drop */
  onAssignContractToSubBusiness?: (
    contract: PanoramaContractRow,
    targetSubBusinessId: string | null,
  ) => Promise<void> | void
  /** Pacta: open move-to-sub-business picker modal */
  onOpenAssignSubBusinessModal?: (contract: PanoramaContractRow) => void
  /** Pacta: dispatch / create fulfillment order from contract */
  onDispatchContract?: (contract: PanoramaContractRow) => void
  /** Pacta: record business cost prefilled with contract or sub-business */
  onRecordCost?: (anchor: { scopeKind: 'deal' | 'contract'; scopeId: string; label: string }) => void
  /** Pacta or Richer: view fulfillment / trade lineage */
  onOpenLineage?: (anchor: { scopeKind: 'deal' | 'contract'; scopeId: string; label: string }) => void
  /** Pacta: move contract into 30-day recycle bin */
  onDeleteContract?: (contract: PanoramaContractRow) => void
  /** Pacta: switch to 30-day recycle bin view */
  onOpenRecycleBin?: () => void
  recycleBinCount?: number
  /** Richer: open sub-business finance/attachments/lineage detail tab */
  onOpenSubBusinessFinance?: (sub: SubBusinessShareItem) => void
  /** Richer: deep-link to Pacta with customer/sub-business/contract context */
  onOpenInPacta?: (params: {
    customerKey?: string
    dealId?: string | null
    contractId?: string | null
    action?: 'view' | 'create_contract' | 'create_deal' | 'record_cost' | 'dispatch'
  }) => void
  /** Override whether Pacta deep-link is available (falls back to directory hostCapabilities.canAccessPacta) */
  canAccessPacta?: boolean
  /** Override whether write controls are enabled on Pacta host */
  canWrite?: boolean
}
