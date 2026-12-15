export type PactaRole = 'admin' | 'dispatcher'
export type PactaBusinessType = 'normal_trade' | 'stockpile' | 'transfer' | 'sample'
export type PactaAttributionStatus = 'matched' | 'pending_attribution' | 'uncontracted_confirmed' | 'cancelled'
export type PactaFulfillmentStatus = 'draft' | 'ordered' | 'dispatched' | 'partially_received' | 'received' | 'rejected' | 'cancelled'
export type PactaShipFromWarehouseKind = 'xsy_port_warehouse' | 'supplier_factory' | 'external_other'
export type PactaPickupStatus = 'pending_pickup' | 'picked_up' | 'cancelled'
export type PactaReceiptStatus =
  | 'pending_receipt'
  | 'received'
  | 'partial_receipt'
  | 'partial_return'
  | 'rejected'
  | 'received_with_variance'
export type PactaReceiptMode = 'full_receipt' | 'partial_receipt' | 'partial_return' | 'rejected'
export type PactaReturnDisposition = 'reusable' | 'damaged_loss'
export type PactaAllocationMode = 'single' | 'cross_contract_split'
export type PactaVarianceDisposition = 'keep_open' | 'close_as_fulfilled'
export type PactaAllocationStatus = 'confirmed' | 'pending_confirm' | 'cancelled'
export type PactaContractDirection = 'purchase' | 'sale'

export interface PactaActor {
  authUserId: string
  username: string
  displayName: string
  isPlatformAdmin: boolean
  role: PactaRole
  customerGroupIds: string[]
  phone: string
  subordinateAuthUserIds?: string[]
  permissionKeys?: string[]
}

export interface PactaCatalogGroup {
  id: string
  code: string | null
  name: string
}

export interface PactaCatalogEntity {
  id: string
  code: string | null
  name: string
  shortName: string
  usage: string[]
  roles: string[]
  supplierSubtypes?: string[]
  groupIds: string[]
}

export interface PactaCatalogProduct {
  id: string
  code: string | null
  officialName: string
  aliasName: string
  specification: string
  packageUnit: string
  unitWeightKg: number | null
  requiresContract: boolean
}

export interface PactaCatalogLocation {
  id: string
  code: string | null
  name: string
  region: string
  address: string
  locationKind: PactaShipFromWarehouseKind
  entityIds: string[]
  groupIds: string[]
  receiverName: string
  receiverPhone: string
  receiverAddress: string
}

export interface PactaCatalog {
  groups: PactaCatalogGroup[]
  entities: PactaCatalogEntity[]
  serviceCompanies: PactaCatalogEntity[]
  customers: PactaCatalogEntity[]
  upstreamCompanies: PactaCatalogEntity[]
  products: PactaCatalogProduct[]
  locations: PactaCatalogLocation[]
  shipFromWarehouses: PactaCatalogLocation[]
  receivingWarehouses: PactaCatalogLocation[]
}

export interface PactaUserProfile {
  authUserId: string
  username: string
  displayName: string
  role: PactaRole
  phone: string
  customerGroupIds: string[]
  defaultCustomerGroupId: string | null
  customerHeaderDefaults: Record<
    string,
    { pickupServiceEntityId: string; deliveryServiceEntityId: string }
  >
  favoriteWarehouseIds: string[]
  updatedAt: string
}

export interface PersonalSignatureSummary {
  id: string
  name: string
  isDefault: boolean
  imageUrl: string
  updatedAt: string
}

export interface PactaContractProductProgress {
  quotaId: string
  productId: string
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string | null
  unitWeightKg: number | null
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedQtyTon: number | null
  isFrameworkUnlimited: boolean
  quotaDeductionBasis: 'auto_direction' | 'outbound' | 'received'
  orderedPendingPickupBoxQty: number
  orderedPendingPickupTon: number
  pickedUpInTransitBoxQty: number
  pickedUpInTransitTon: number
  inTransitPendingBoxQty: number
  inTransitPendingTon: number
  actualPickedUpBoxQty: number
  actualPickedUpTon: number
  receivedBoxQty: number
  receivedTon: number
  closedVarianceBoxQty: number
  closedVarianceTon: number
  remainingAvailableQty: number | null
  remainingAvailableTon: number | null
}

export interface PactaReceiptFileSummary {
  id: string
  fulfillmentLineId: string
  dispatchBatchId: string
  fileId: string
  fileName: string
  mimeType: string
  byteSize: number
  uploadedByAuthUserId: string | null
  createdAt: string
}

export interface PactaContractOrderItem {
  allocationId: string
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  sourceKind: 'pacta_native' | 'formdesk_sync' | 'historical_import'
  businessType: PactaBusinessType
  fulfillmentStatus: PactaFulfillmentStatus
  attributionStatus: PactaAttributionStatus
  pickupStatus: PactaPickupStatus
  receiptStatus: PactaReceiptStatus
  contractDirection: PactaContractDirection
  allocationMode: PactaAllocationMode
  splitSequence: number
  allocationStatus: PactaAllocationStatus
  productId: string
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  customerGroupName: string | null
  counterpartyName: string | null
  receivingCompanyName: string | null
  shipFromWarehouseName: string | null
  shipFromWarehouseKind: PactaShipFromWarehouseKind
  shipToLocationName: string | null
  destinationCity: string | null
  vehicleGroupCode: string | null
  vehicleNumber: string | null
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  lineOrderedBoxQty?: number
  linePickupBoxQty?: number | null
  lineReceivedBoxQty?: number | null
  allocatedOrderedBoxQty: number
  allocatedOrderedQtyTon: number | null
  allocatedPickupBoxQty: number | null
  allocatedPickupQtyTon: number | null
  allocatedReceivedBoxQty: number | null
  allocatedReceivedQtyTon: number | null
  varianceBoxQty: number | null
  varianceReason: string | null
  varianceDisposition: PactaVarianceDisposition
  returnDisposition?: PactaReturnDisposition | null
  documentCount: number
  receiptFileCount?: number
  receiptFiles?: PactaReceiptFileSummary[]
  notes: string | null
  createdByAuthUserId?: string | null
  createdByDisplayName?: string | null
  createdAt?: string
}

export interface PactaContractSummary {
  contractId: string
  code: string
  title: string
  contractKind: 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other'
  documentNature: 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
  status: 'active' | 'archived' | 'deleted'
  version?: number
  deletedAt?: string | null
  deletedByDisplayName?: string | null
  purgeAt?: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  parentContractId: string | null
  addendumMode?: 'incremental' | 'override' | null
  frameworkRollup?: {
    isFramework: boolean
    childCount: number
    byProduct: Array<{
      productId: string
      capQty: number | null
      committedByChildrenQty: number
      fulfilledViaChildrenQty: number
      remainingCapQty: number | null
      isOverCommitted: boolean
    }>
  } | null
  effectiveDate: string | null
  expiryDate: string | null
  createdAt?: string
  ownEntityIds: string[]
  ownEntityNames: string[]
  counterpartyEntityIds: string[]
  counterpartyEntityNames: string[]
  dealId?: string | null
  dealCode?: string | null
  dealName?: string | null
  productProgress: PactaContractProductProgress[]
  orders: PactaContractOrderItem[]
  summary: {
    totalOrderLines: number
    pendingPickupLines: number
    pickedUpInTransitLines: number
    receivedLines: number
  }
}

export interface CrossContractSplitPreview {
  primaryContractId: string
  requestedBoxQty: number
  primaryAvailableBoxQty: number | null
  needsSplit: boolean
  allocations: Array<{
    folioContractId: string | null
    contractCode: string | null
    contractTitle: string | null
    allocatedBoxQty: number
    allocatedTon: number | null
    allocationMode: PactaAllocationMode
    splitSequence: number
    allocationStatus: PactaAllocationStatus
  }>
  overflowPendingBoxQty: number
}

export interface PactaDispatchLineAllocation {
  allocationId: string
  contractDirection: PactaContractDirection
  folioContractId: string | null
  contractCode: string
  contractTitle: string | null
  allocationMode: PactaAllocationMode
  splitSequence: number
  allocationStatus: PactaAllocationStatus
  allocatedOrderedBoxQty: number
  allocatedOrderedQtyTon: number | null
  allocatedPickupBoxQty: number | null
  allocatedPickupQtyTon: number | null
  allocatedReceivedBoxQty: number | null
  allocatedReceivedQtyTon: number | null
  varianceDisposition: PactaVarianceDisposition
}

export interface PactaDispatchVehicle {
  id: string
  code: string
  vehicleKey: string | null
  vehicleNumber: string | null
  vehicleType: string | null
  driverName: string | null
  driverPhone: string | null
  driverIdCard: string | null
  externalSharedTonnage: number | null
  externalTonnageNote: string | null
}

export interface PactaDispatchDocument {
  id: string
  vehicleGroupId: string | null
  side: 'pickup' | 'delivery'
  documentRevision: number
  exportId: string | null
  fileName: string
  sha256: string | null
  exportedByAuthUserId: string | null
  exportedAt: string
}

export interface PactaDispatchLine {
  id: string
  lineNo: number
  vehicleGroupId: string | null
  vehicleCode: string | null
  vehicleNumber: string | null
  productId: string
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  orderedBoxQty: number
  orderedQtyTon: number | null
  pickupBoxQty: number | null
  pickupQtyTon: number | null
  pickupStatus: PactaPickupStatus
  receivedBoxQty: number | null
  receivedQtyTon: number | null
  varianceBoxQty: number | null
  varianceReason: string | null
  receiptStatus: PactaReceiptStatus
  batchText: string | null
  pickupNotes: string | null
  deliveryNotes: string | null
  allocations: PactaDispatchLineAllocation[]
  receiptFiles?: PactaReceiptFileSummary[]
  financeStatus?: PactaTargetFinanceStatusBundle
}

export interface PactaDispatchBatch {
  id: string
  code: string
  sourceKind: 'pacta_native' | 'formdesk_sync' | 'historical_import'
  sourceExportKey: string | null
  exportRevision: number
  businessType: PactaBusinessType
  attributionStatus: PactaAttributionStatus
  attributionReason: string | null
  fulfillmentStatus: PactaFulfillmentStatus
  revisionAlert: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  customerEntityId: string | null
  customerEntityName: string | null
  receivingCompanyName: string | null
  upstreamEntityId: string | null
  upstreamEntityName: string | null
  pickupServiceEntityId: string | null
  deliveryServiceEntityId: string | null
  shipFromWarehouseId: string | null
  shipFromWarehouseName: string | null
  shipFromWarehouseKind: PactaShipFromWarehouseKind
  shipFromWarehouseRaw: string | null
  shipToLocationId: string | null
  shipToLocationName: string | null
  shipToWarehouseRaw: string | null
  destinationCity: string | null
  receiverName: string | null
  receiverPhone: string | null
  receiverAddress: string | null
  customerReceivingTime: string | null
  orderDate: string | null
  fillDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  rawUpstreamContractNumber: string | null
  rawDownstreamContractNumber: string | null
  notes: string | null
  deletedAt?: string | null
  deletedByDisplayName?: string | null
  purgeAt?: string | null
  createdByAuthUserId?: string | null
  createdByDisplayName?: string | null
  createdAt: string
  updatedAt: string
  vehicles: PactaDispatchVehicle[]
  lines: PactaDispatchLine[]
  documents: PactaDispatchDocument[]
}

export interface PactaContractDeleteBlocker {
  category: string
  label: string
  count: number
  summary: string
  references: Array<{ code?: string; title?: string; status?: string }>
  redactedCount: number
}

export interface PactaContractDeleteCheckResult {
  deletable: boolean
  contract: { id: string; code: string; title: string; status: string }
  retentionDays: number
  blockers: PactaContractDeleteBlocker[]
}

export interface PactaMissingOrderContract {
  contractId: string | null
  code: string
  title: string | null
  state: 'in_recycle_bin' | 'purged_or_expired'
  canRestore: boolean
}

export interface PactaRecommendedContract {
  contractId: string
  code: string
  title: string
  contractKind: string
  customerGroupName: string | null
  counterpartyName: string | null
  remainingAvailableQty: number | null
  remainingAvailableTon: number | null
  agreedUnit: string | null
  isFrameworkUnlimited: boolean
  matchScore: number
  matchReason: string
}

export interface PactaPendingAttributionItem {
  batch: PactaDispatchBatch
  recommendations: {
    sale: PactaRecommendedContract[]
    purchase: PactaRecommendedContract[]
  }
}

export interface PactaWarehouseAliasRule {
  id: string
  alias: string
  warehouseId: string | null
  warehouseKind: PactaShipFromWarehouseKind
}

export interface PactaRulesConfig {
  warehouseAliases: PactaWarehouseAliasRule[]
  contractRequiredProductIds: string[]
}

export interface PactaCompanyStamp {
  id: string
  name: string
  entityId: string
  stampType: string
  documentSides: Array<'pickup' | 'delivery'>
  defaultLayers: Record<string, unknown> | null
  isDefault: boolean
  enabled: boolean
  imageUrl: string
  updatedAt: string
}

export interface PactaSyncStatus {
  totalBatches: number
  pactaNativeBatches: number
  formdeskSyncBatches: number
  pendingAttributionCount: number
  revisionAlertCount: number
  recentFormdeskBatches: Array<{
    id: string
    code: string
    exportRevision: number
    attributionStatus: PactaAttributionStatus
    attributionReason: string | null
    revisionAlert: string | null
    rawUpstreamContractNumber: string | null
    rawDownstreamContractNumber: string | null
    updatedAt: string
  }>
}

export interface PactaAuditLog {
  id: string
  actorAuthUserId: string
  action: string
  targetType: string
  targetId: string
  detail: Record<string, unknown>
  createdAt: string
}

export interface PactaBootstrapResponse {
  actor: PactaActor
  catalog: PactaCatalog
  preferences: PactaUserProfile
  personalSignatures: PersonalSignatureSummary[]
  signingPresets: Array<{
    id: string
    kind: 'signature' | 'stamp'
    stampType?: string
    name: string
    imageData: string
    userId?: string
    serviceCompanyId?: string
    isDefault: boolean
    documentSides?: Array<'pickup' | 'delivery'>
  }>
  pendingAttributionCount: number
}

export interface PactaGroupedContractFulfillment {
  agreedQuantity: number | null
  agreedUnit: string | null
  isFrameworkUnlimited: boolean
  orderedPendingPickupBoxQty: number
  pickedUpInTransitBoxQty: number
  actualPickedUpBoxQty: number
  receivedBoxQty: number
  remainingAvailableQty: number | null
}

export interface PactaGroupedContract {
  legalContractId: string
  folioContractId: string | null
  folioCode: string | null
  contractNumber: string
  title: string
  direction: 'purchase' | 'sale' | 'other'
  folioContractKind: string | null
  documentNature: string | null
  status: string
  partyName: string | null
  ownEntityName: string | null
  dealId: string | null
  createdAt?: string
  fulfillment: PactaGroupedContractFulfillment | null
}

export interface PactaDealSummary {
  id: string
  code: string
  name: string
  tradeType: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  ownerAuthUserId: string
  ownerDisplayName: string
  status: 'draft' | 'active' | 'closed'
  createdAt: string
  updatedAt: string
  purchaseCount: number
  saleCount: number
  otherCount: number
  otherCostCount: number
  canDelete: boolean
  contracts: PactaGroupedContract[]
}

export interface PactaDealsPayload {
  deals: PactaDealSummary[]
  ungroupedContracts: PactaGroupedContract[]
  owners: Array<{ authUserId: string; displayName: string }>
  tradeTypes: string[]
}

export interface PactaVehicleFreightItem {
  vehicleGroupId: string
  vehicleGroupCode: string
  vehicleNumber: string | null
  vehicleType: string | null
  driverName: string | null
  batchIds: string[]
  batchCodes: string[]
  lineCount: number
  businessDispatchedTonnage: string
  businessReceivedTonnage: string
  hasAllReceivedTonnage: boolean
  externalSharedTonnage: string
  externalTonnageNote: string | null
  existingFreightOrder: {
    id: string
    carrierPartyId: string
    carrierName: string
    reference: string
    amount: string
    grossVehicleAmount: string | null
    externalSharedTonnage: string | null
    externalSharedAmount: string | null
    externalTonnageNote: string | null
    currency: string
    borneBy: 'company' | 'supplier' | 'customer'
    allocationBasis: 'quantity' | 'received_tonnage' | 'dispatched_tonnage'
    expectedPaymentDate: string | null
    createdAt: string
  } | null
}

export interface PactaOtherCostItemView {
  id: string
  dealId: string | null
  dealName: string | null
  contractId: string | null
  contractNumber: string | null
  costType: string
  label: string
  currency: string
  periodStart: string | null
  periodEnd: string | null
  expectedPaymentDate: string | null
  notes: string
  estimatedAmount: string
  actualAmount: string
  offsetAmount: string
  effectiveAmount: string
  status: 'estimated' | 'actual' | 'reconciled'
  createdAt: string
  updatedAt: string
}

export interface PactaVarianceLinkedFreightExpense {
  costItemId: string
  code: string | null
  label: string
  payeePartyId: string | null
  payeePartyName: string | null
  ownEntityId: string | null
  currency: string
  effectiveAmount: string
  canEdit: boolean
}

export interface PactaVarianceCandidateView {
  fulfillmentLineId: string
  executionId: string | null
  dispatchBatchId: string
  batchCode: string
  vehicleGroupCode: string | null
  productName: string
  packageUnit: string
  pickupBoxQty: number
  receivedBoxQty: number
  varianceBoxQty: number
  varianceReason: string | null
  receiptStatus?: PactaReceiptStatus
  returnDisposition?: PactaReturnDisposition | null
  actualReceivedDate: string | null
  purchaseContractId: string | null
  purchaseContractNumber: string | null
  saleContractId: string | null
  saleContractNumber: string | null
  dealId?: string | null
  ownEntityId?: string | null
  suggestedCarrierPartyId?: string | null
  suggestedCarrierName?: string | null
  linkedFreightExpenses?: PactaVarianceLinkedFreightExpense[]
  resolvedAmountItemId: string | null
}

export interface PactaContractAmountItemView {
  id: string
  claimTargetKind?: 'contract' | 'carrier'
  contractId: string | null
  contractNumber: string | null
  partyId?: string | null
  partyName?: string | null
  ownEntityId?: string | null
  ownEntityName?: string | null
  dealId: string | null
  dealName: string | null
  executionId: string | null
  fulfillmentLineId?: string | null
  amountType: string
  financialEffect: string
  amount: string
  currency: string
  occurredOn: string
  expectedPaymentDate: string | null
  status: string
  reason: string
  notes: string
  evidenceDocumentId?: string | null
  createdAt: string
}

export interface PactaSupplyLink {
  id: string
  purchaseContractId: string | null
  purchaseContractProductId: string | null
  salesContractId: string
  salesContractProductId: string | null
  productId: string
  deliveryMode: 'port_warehouse' | 'direct_ship'
  targetWarehouseFolioId: string | null
  costSourceMode: 'contract_tier' | 'warehouse_pool_mwac'
  explicitFxRate: number | null
  plannedQuantity: number | null
  plannedRatioPercent: number | null
  status: 'active' | 'released'
  notes: string | null
  createdAt: string
  updatedAt: string
}

export interface PactaStockpileFifoSource {
  contractId: string
  contractCode: string
  contractTitle: string
  counterpartyName: string
  signedDate: string | null
  effectiveDate: string | null
  productId: string
  warehouseFolioId: string | null
  stockpileInboundQty: number
  stockpileTracedOutQty: number
  remainingStockpileQty: number
  unit: string
}

export interface PactaAllocationMatrixChildRow {
  rowKey: string
  rowType: 'contract_link' | 'warehouse_pool' | 'stockpile_exposure' | 'unmatched_gap'
  counterpartContractId: string | null
  counterpartContractCode: string | null
  counterpartContractTitle: string | null
  counterpartPartyName: string | null
  counterpartTierLabel: string | null
  costSourceMode: 'contract_tier' | 'warehouse_pool_mwac' | null
  supplyMode: 'direct_ship' | 'port_warehouse' | null
  warehouseFolioId: string | null
  warehouseName: string | null
  productId: string
  productName: string
  unit: string
  deliveredQty: number
  reservedPendingQty: number
  matchedTotalQty: number
  sharePercent: number | null
  explicitFxRate: number | null
}

export interface PactaAllocationMatrixRow {
  rowKey: string
  contractId: string
  contractCode: string
  contractTitle: string
  contractKind: 'purchase' | 'sale'
  documentNature: string
  parentContractId: string | null
  counterpartyName: string
  customerGroupId: string | null
  productId: string
  productName: string
  productSpec: string
  unit: string
  unitWeightKg: number | null
  agreedQty: number | null
  purchaseUsedQty: number
  purchasePickedUpQty: number
  purchasePendingPickupQty: number
  salesAllocatedQty: number
  salesDeliveredQty: number
  salesReservedPendingQty: number
  unallocatedBalanceQty: number | null
  isOverAllocated: boolean
  stockMode: 'port_warehouse' | 'direct_ship'
  warehouseFolioId: string | null
  warehouseName: string | null
  availableStockQtyTon: number | null
  stockBalanceDate: string | null
  stockBaselineStatus: 'ok' | 'missing' | 'stale' | 'direct_ship'
  stockBaselineNote: string | null
  matchedCoverageRatio: number | null
  children: PactaAllocationMatrixChildRow[]
}

export interface PactaAllocationMatrixSummary {
  perspective: 'purchase' | 'sales'
  contractProductRowCount: number
  totalAgreedQty: number
  openEndedRowCount: number
  totalPurchaseUsedQty: number
  totalSalesAllocatedQty: number
  totalUnallocatedBalanceQty: number
  overAllocatedRowCount: number
  deduplicatedAvailableStockTon: number | null
  deduplicatedWarehouseProductPairs: number
  stockMissingBaselinePairs: number
  stockStaleBaselinePairs: number
  asOfDate: string
}

export interface PactaAllocationMatrixResult {
  perspective: 'purchase' | 'sales'
  summary: PactaAllocationMatrixSummary
  rows: PactaAllocationMatrixRow[]
}

export type PactaReconciliationStatus = 'unreconciled' | 'reconciling' | 'reconciled'
export type PactaInvoiceMicroStatus = 'uninvoiced' | 'partially_invoiced' | 'invoiced'
export type PactaSettlementMicroStatus = 'unsettled' | 'partially_settled' | 'settled'

/**
 * Strictly zero-amount finance micro-status projected from Richer into Pacta.
 */
export interface PactaOrderFinanceMicroStatus {
  reconciliationStatus: PactaReconciliationStatus
  invoiceStatus: PactaInvoiceMicroStatus
  settlementStatus: PactaSettlementMicroStatus
  isLocked: boolean
  updatedAt: string
}

export interface PactaTargetFinanceStatusBundle {
  receivable: PactaOrderFinanceMicroStatus | null
  payable: PactaOrderFinanceMicroStatus | null
}

export type PactaBusinessCostType =
  | 'freight'
  | 'warehousing'
  | 'handling'
  | 'customs'
  | 'inspection'
  | 'insurance'
  | 'commission'
  | 'sample'
  | 'other'

export type PactaBusinessCostAllocationScope = 'order_allocated' | 'contract_only'

export type PactaBusinessCostAllocationBasis =
  | 'auto_tonnage'
  | 'received_tonnage'
  | 'dispatched_tonnage'
  | 'manual_override'
  | 'quantity'

export type PactaBusinessCostBorneBy = 'company' | 'supplier' | 'customer'

export interface PactaBusinessExpenseOrderAllocationView {
  id: string
  dispatchBatchId: string | null
  batchCode: string | null
  fulfillmentLineId: string | null
  productName: string | null
  customerGroupId: string | null
  weightTon: string | null
  weightSource: string
  allocatedAmount: string
  isManualOverride: boolean
}

export interface PactaBusinessExpenseContractView {
  legalContractId: string | null
  folioContractId: string | null
  contractNumber: string | null
  title: string | null
  customerGroupId: string | null
  dealId?: string | null
  dealName?: string | null
}

export interface PactaBusinessExpenseDealView {
  dealId: string
  dealCode: string | null
  dealName: string
  customerGroupId: string | null
}

export interface PactaBusinessExpenseFinanceStatus {
  reconciliationStatus: PactaReconciliationStatus
  invoiceStatus: PactaInvoiceMicroStatus
  settlementStatus: PactaSettlementMicroStatus
  isLocked: boolean
}

export interface PactaBusinessExpenseView {
  id: string
  code: string | null
  referenceNo: string | null
  costType: PactaBusinessCostType | string
  label: string
  allocationScope: PactaBusinessCostAllocationScope
  allocationBasis: PactaBusinessCostAllocationBasis | null
  borneBy: PactaBusinessCostBorneBy
  currency: string
  dealId: string | null
  dealName: string | null
  deals?: PactaBusinessExpenseDealView[]
  ownEntityId: string | null
  ownEntityName: string | null
  payeePartyId: string | null
  payeePartyName: string | null
  periodStart: string | null
  periodEnd: string | null
  expectedPaymentDate: string | null
  externalTonnageNote: string | null
  notes: string
  status: 'estimated' | 'actual' | 'reconciled'
  grossAmount: string | null
  externalSharedTonnage: string | null
  externalSharedAmount: string | null
  estimatedAmount: string | null
  actualAmount: string | null
  offsetAmount: string | null
  claimDeductionAmount?: string | null
  effectiveAmount: string | null
  scopedAllocatedTotal: string | null
  orderAllocations: PactaBusinessExpenseOrderAllocationView[]
  contracts: PactaBusinessExpenseContractView[]
  financeStatus: PactaBusinessExpenseFinanceStatus
  isScopeTruncated: boolean
  canEdit: boolean
  editBlockedReason: string | null
  createdAt: string
  updatedAt: string
}

export interface PactaBusinessExpenseOrderInput {
  dispatchBatchId?: string | null
  fulfillmentLineId?: string | null
  manualAllocatedAmount?: string | number | null
}

export interface PactaCreateBusinessExpenseInput {
  costType: string
  label: string
  referenceNo?: string | null
  allocationScope?: PactaBusinessCostAllocationScope
  allocationBasis?: PactaBusinessCostAllocationBasis | null
  borneBy?: PactaBusinessCostBorneBy
  currency?: string
  entryType?: 'estimate' | 'actual'
  grossAmount?: string | number
  amount?: string | number
  occurredOn: string
  dealId?: string | null
  ownEntityId?: string | null
  payeePartyId?: string | null
  periodStart?: string | null
  periodEnd?: string | null
  expectedPaymentDate?: string | null
  externalSharedTonnage?: string | number | null
  externalTonnageNote?: string | null
  notes?: string
  orderAllocations?: PactaBusinessExpenseOrderInput[]
  contractIds?: string[]
  contractId?: string | null
}

export interface PactaUpdateBusinessExpenseInput {
  costType?: string
  label?: string
  referenceNo?: string | null
  allocationBasis?: PactaBusinessCostAllocationBasis | null
  borneBy?: PactaBusinessCostBorneBy
  currency?: string
  grossAmount?: string | number
  occurredOn?: string
  dealId?: string | null
  ownEntityId?: string | null
  payeePartyId?: string | null
  periodStart?: string | null
  periodEnd?: string | null
  expectedPaymentDate?: string | null
  externalSharedTonnage?: string | number | null
  externalTonnageNote?: string | null
  notes?: string
  orderAllocations?: PactaBusinessExpenseOrderInput[]
  contractIds?: string[]
}

export interface PactaReconcileBusinessExpenseInput {
  actualAmount: string | number
  grossAmount?: string | number
  occurredOn: string
  ownEntityId?: string | null
  payeePartyId?: string | null
  expectedPaymentDate?: string | null
  allocationBasis?: PactaBusinessCostAllocationBasis | null
  externalSharedTonnage?: string | number | null
  externalTonnageNote?: string | null
  orderAllocations?: PactaBusinessExpenseOrderInput[]
  notes?: string
}

export type PactaInvoiceSubmissionKind = 'sale_invoice' | 'purchase_invoice' | 'freight_invoice'
export type PactaInvoiceSubmissionStatus = 'pending_verification' | 'posted' | 'returned' | 'withdrawn'
export type PactaInvoiceSubmissionLinkKind =
  | 'dispatch_batch'
  | 'fulfillment_line'
  | 'vehicle_group'
  | 'folio_contract'
  | 'other_cost_item'

export interface PactaInvoicePreviewField {
  value: string | null
  sourceText: null
  confidence: 'high' | 'medium' | 'low'
}

/**
 * 1B strictly zero-amount AI recognition preview payload.
 */
export interface PactaInvoicePreviewPayload {
  invoiceKind: PactaInvoicePreviewField
  invoiceCode: PactaInvoicePreviewField
  invoiceNumber: PactaInvoicePreviewField
  issueDate: PactaInvoicePreviewField
  sellerName: PactaInvoicePreviewField
  sellerTaxId: PactaInvoicePreviewField
  buyerName: PactaInvoicePreviewField
  buyerTaxId: PactaInvoicePreviewField
  warnings: string[]
  provider: 'qwen'
  model: string
}

export interface PactaInvoicePreviewRecognizeResult {
  preview: PactaInvoicePreviewPayload | null
  fileSha256: string
  duplicateWarning: string | null
  fallbackToManual: boolean
  warning: string | null
}

export interface PactaInvoiceSubmissionLink {
  linkKind: PactaInvoiceSubmissionLinkKind
  targetId: string
}

export interface PactaInvoiceSubmission {
  id: string
  code: string
  submissionKind: PactaInvoiceSubmissionKind
  fileName: string
  mimeType: string
  byteSize: number
  fileSha256: string
  customerGroupId: string | null
  counterpartyEntityId: string | null
  status: PactaInvoiceSubmissionStatus
  submitterNote: string
  returnReasonCode: string | null
  returnReasonLabel: string | null
  previewRecognition: PactaInvoicePreviewPayload | null
  submittedByAuthUserId: string
  submittedByDisplayName: string | null
  reviewedAt: string | null
  createdAt: string
  updatedAt: string
  links: PactaInvoiceSubmissionLink[]
}

export type PactaLineageRootKind =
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
  submissionKind: PactaInvoiceSubmissionKind
  status: PactaInvoiceSubmissionStatus
  returnReasonCode: string | null
  returnReasonLabel: string | null
  invoiceNumber: string | null
  issueDate: string | null
  fileName: string | null
  links: PactaInvoiceSubmissionLink[]
}

export interface PactaFulfillmentLineage {
  rootKind: PactaLineageRootKind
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
