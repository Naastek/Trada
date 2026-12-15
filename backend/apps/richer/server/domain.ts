import type { PriceBasis, ProfitSnapshot, TaxBasis } from './profit.js'
import { hasRicherGlobalScope, hasRicherPermission, type RicherPermissionKey } from './permissions.js'
import type { RicherRole } from './profile.js'

export type RicherActor = {
  authUserId: string
  username: string
  displayName: string
  role: RicherRole
  isPlatformAdmin: boolean
  subordinateAuthUserIds?: string[]
  permissionKeys?: RicherPermissionKey[]
}

export type PartyRole = 'customer' | 'supplier' | 'carrier'
export type Currency = 'CNY' | 'USD' | 'HKD' | 'EUR'
export type ContractDocumentNature = 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
export const CONTRACT_DOCUMENT_NATURES = ['formal', 'framework', 'addendum', 'quotation', 'other'] as const
export type QuotaDeductionBasis = 'auto_direction' | 'outbound' | 'received'
export const QUOTA_DEDUCTION_BASES = ['auto_direction', 'outbound', 'received'] as const
export type SettlementQtyStatus = 'estimated_in_transit' | 'actual_received'
export type FreightAllocationBasis = 'quantity' | 'received_tonnage' | 'dispatched_tonnage'

export type ContractFulfillmentProductProgress = {
  quotaId: string
  productId: string
  localProductId?: string | null
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string | null
  unitWeightKg: number | null
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedQtyTon: number | null
  isFrameworkUnlimited: boolean
  quotaDeductionBasis: QuotaDeductionBasis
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

export type ContractFulfillmentOrderSummary = {
  allocationId: string
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  fulfillmentStatus: string
  pickupStatus: string
  receiptStatus: string
  contractDirection: 'purchase' | 'sale'
  productId: string
  productName: string
  packageUnit: string
  vehicleGroupCode: string | null
  vehicleNumber: string | null
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  allocatedOrderedBoxQty: number
  allocatedPickupBoxQty: number | null
  allocatedReceivedBoxQty: number | null
  varianceBoxQty: number | null
  varianceReason: string | null
}

export type ContractFulfillmentProgressSummary = {
  folioContractId: string
  quotaDeductionBasis: QuotaDeductionBasis
  isFrameworkUnlimited: boolean
  agreedTotal: number | null
  agreedUnit: string | null
  orderedPendingPickupTotal: number
  inTransitTotal: number
  pickedUpTotal: number
  receivedTotal: number
  remainingTotal: number | null
  completionRate: number | null
  isOverDispatched: boolean
  summary: {
    totalOrderLines: number
    pendingPickupLines: number
    pickedUpInTransitLines: number
    receivedLines: number
  }
  productProgress: ContractFulfillmentProductProgress[]
  orders: ContractFulfillmentOrderSummary[]
}
export type TradeTerm = 'EXW' | 'FCA' | 'FAS' | 'FOB' | 'CFR' | 'CIF' | 'CPT' | 'CIP' | 'DAP' | 'DPU' | 'DDP'
export const TRADE_TERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'] as const
export function tradeTermToPriceBasis(term: TradeTerm): PriceBasis {
  return term === 'EXW' || term === 'FCA' || term === 'FAS' || term === 'FOB' ? 'ex_works' : 'delivered'
}
/** Immutable Folio evidence captured by Richer at an explicit selection. */
export type FolioReferenceSnapshot = {
  sourceTable: 'customer_groups' | 'own_entities' | 'parties' | 'products'
  sourceRecordId: string
  selectedAt: string
  selectionMode: 'initial' | 'reselect'
  fields: Record<string, string | null>
  revisions: Array<{
    recordId: string
    kind: string
    version: number
    evidenceAt: string
    source: string
    metadataCompleteness: 'current' | 'full' | 'legacy-partial'
    code: string | null
    availability: 'available' | 'archived' | null
    fields: Record<string, string | number | string[] | null>
  }>
}
export type Category = { id: string; name: string; status: 'active' | 'inactive' }
export type OwnEntity = { id: string; name: string; shortName: string | null; taxId: string | null; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type Product = { id: string; code: string; name: string; categoryId: string; specification: string | null; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type CustomerGroup = { id: string; name: string; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type BusinessPortfolio = {
  id: string
  customerGroupId: string
  customerGroupName: string
  name: string
  status: 'active' | 'archived'
  createdByAuthUserId: string
  dealCount: number
  activeDealCount: number
  createdAt: string
  updatedAt: string
}
export type Party = {
  id: string
  name: string
  taxId: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  roles: PartyRole[]
  contactName: string | null
  contactPhone: string | null
  status: 'active' | 'inactive'
  createdAt: string
  updatedAt: string
}
export type CustomerTitle = {
  id: string
  customerPartyId: string
  name: string
  taxId: string | null
  status: 'active' | 'inactive'
  createdAt: string
  updatedAt: string
}

export type DirectCost = { id: string; label: string; amount: string; allocationPolicy: 'quantity' }
export type DealTerms = {
  version: number
  taxBasis: TaxBasis
  purchasePartyId: string
  salePartyId: string
  purchaseUnitPrice: string
  saleUnitPrice: string
  purchaseTaxRate: string | null
  saleTaxRate: string | null
  purchasePriceBasis: PriceBasis
  salePriceBasis: PriceBasis
  purchasePaymentDays: number
  salePaymentDays: number
  directCosts: DirectCost[]
  createdAt: string
}
export type TradeDeal = {
  id: string
  code: string
  name?: string | null
  tradeType?: string | null
  productId: string | null
  productName: string | null
  category: string
  customerGroupId: string | null
  customerGroupName: string | null
  businessPortfolioId: string | null
  businessPortfolioName: string | null
  customerPartyId: string | null
  customerName: string | null
  ownerAuthUserId: string
  committedQuantity: string | null
  executionStartDate: string | null
  executionEndDate: string | null
  currency: Currency | null
  status: 'draft' | 'active' | 'closed'
  currentTermsVersion: number
  folioReferences?: FolioReferenceSnapshot[]
  terms: DealTerms[]
  createdAt: string
  updatedAt: string
}

export type ContractLine = {
  id: string
  contractId: string
  productId: string
  folioContractProductId?: string | null
  tierIndex?: number
  tierLabel?: string | null
  ratioPercent?: string | null
  quantity: string | null
  quantityUnit: string | null
  unitWeightKg: string | null
  pricingMode: 'unit_price' | 'total_amount'
  unitPrice: string | null
  totalAmount: string | null
  taxRate: string | null
  taxBasis?: TaxBasis | null
  tradeTerm?: TradeTerm | null
  priceBasis?: PriceBasis | null
  paymentDays?: number | null
  validFrom: string | null
  validTo: string | null
  sourceFileId: string | null
  changeReason: string
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export type LegalContract = {
  id: string
  dealId: string | null
  parentContractId?: string | null
  addendumMode?: 'incremental' | 'override' | null
  effectiveBoundaryDate?: string | null
  settlementCycle?: 'prepaid' | 'per_order' | 'weekly' | 'semi_monthly' | 'monthly' | null
  reconciliationDay?: number | null
  reconciliationDaySecondary?: number | null
  paymentAnchor?: 'outbound_date' | 'received_date' | 'reconciliation_date' | 'invoice_date' | null
  productIds: string[]
  lines?: ContractLine[]
  direction: 'purchase' | 'sale' | 'other'
  folioContractKind?: 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other' | null
  contractStructure: 'complete' | 'framework'
  documentNature?: ContractDocumentNature | null
  title?: string | null
  ownEntityId: string | null
  partyId: string | null
  customerTitleId: string | null
  contractNumber: string
  folioContractId?: string | null
  folioCode?: string | null
  quotaDeductionBasis?: QuotaDeductionBasis
  fulfillmentProgress?: ContractFulfillmentProgressSummary | null
  currency: Currency | null
  quantity: string | null
  quantityUnit: string | null
  pricingMode: 'unit_price' | 'total_amount'
  unitPrice: string | null
  totalAmount: string | null
  taxBasis: TaxBasis | null
  taxRate: string | null
  priceBasis: PriceBasis | null
  tradeTerm?: TradeTerm | null
  paymentDays: number | null
  executionStartDate: string | null
  executionEndDate: string | null
  directCosts: DirectCost[]
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  status: 'draft' | 'effective' | 'terminated' | 'expired' | 'archived'
  ownerAuthUserId?: string
  entryStatus?: ContractEntryStatus
  dateStatus?: ContractDateStatus
  executionStatus?: ContractExecutionStatus
  scheduledLegalEvent?: ContractLegalEvent | null
  legalEvents?: ContractLegalEvent[]
  executionBases?: ExecutionBasis[]
  amountItems?: ContractAmountItem[]
  currentRevision: number
  updatedAt: string
  revisions: LegalContractRevision[]
  createdAt: string
}

export type ContractEntryStatus = 'draft' | 'completed'
export type ContractDateStatus = 'pending' | 'active' | 'expired' | 'terminated' | 'rescinded'
export type ContractExecutionStatus = 'no_basis' | 'no_current_price' | 'executable' | 'quantity_exhausted' | 'stopped'
export type ContractLegalEventType = 'termination' | 'rescission'
export type ContractLegalEvent = {
  id: string
  contractId: string
  eventType: ContractLegalEventType
  lastExecutableDate: string
  reason: string
  evidenceDocumentId: string
  createdByAuthUserId: string
  createdAt: string
}

export type ExecutionBasisSourceType = 'contract' | 'quotation' | 'addendum' | 'confirmed_order'
export type ExecutionBasisPurpose = 'independent' | 'price_change'
export type ExecutionBasisEntryStatus = 'draft' | 'completed' | 'applied'
export type PriceInterval = {
  id: string
  basisId: string
  originDraftBasisId: string | null
  contractRevisionId: string
  sourceDocumentId: string
  startDate: string | null
  endDate: string | null
  currency: Currency | null
  pricingMode: 'unit_price' | 'total_amount'
  unitPrice: string | null
  totalAmount: string | null
  taxBasis: TaxBasis | null
  taxRate: string | null
  priceBasis: PriceBasis | null
  tradeTerm?: TradeTerm | null
  paymentDays: number | null
  directCosts: DirectCost[]
  entryStatus: 'draft' | 'completed'
  changeReason: string
  createdByAuthUserId: string
  createdAt: string
}
export type ExecutionBasis = {
  id: string
  contractId: string
  basisNumber: string
  sourceType: ExecutionBasisSourceType
  sourceDocumentId: string
  contractRevisionId: string
  purpose: ExecutionBasisPurpose
  targetBasisId: string | null
  entryStatus: ExecutionBasisEntryStatus
  quantity: string | null
  quantityUnit: string | null
  validFrom: string | null
  validTo: string | null
  consumedQuantity: string
  remainingQuantity: string | null
  priceIntervals: PriceInterval[]
  createdByAuthUserId: string
  completedAt: string | null
  createdAt: string
  updatedAt: string
}

export type ContractAmountType = 'compensation' | 'penalty' | 'price_difference' | 'discount_refund' | 'termination_compensation' | 'rescission_compensation' | 'other'
export type ContractAmountEffect = 'increase_receivable' | 'decrease_receivable' | 'increase_payable' | 'decrease_payable'
export type ContractAmountStatus = 'expected' | 'confirmed' | 'received' | 'paid'
export type ContractAmountItem = {
  id: string
  contractId: string | null
  partyId?: string | null
  ownEntityId?: string | null
  dealId?: string | null
  fulfillmentLineId?: string | null
  legalEventId: string | null
  executionId: string | null
  settlementPeriodId: string | null
  amountType: ContractAmountType
  financialEffect: ContractAmountEffect
  amount: string
  currency: Currency
  occurredOn: string
  expectedPaymentDate: string | null
  status: ContractAmountStatus
  reason: string
  notes: string
  evidenceDocumentId: string | null
  createdByAuthUserId: string
  createdAt: string
}

export type PaymentReminderSettlement = {
  reminderKey: string
  direction: 'payable' | 'receivable'
  settledAt: string
  settledByAuthUserId: string
  note: string
}

export type ContractAmendmentType = 'initial' | 'administrative' | 'content_update' | 'renewal' | 'termination'
export type LegalContractRevision = {
  id: string
  contractId: string
  productIds: string[]
  revisionNumber: number
  amendmentType: ContractAmendmentType
  changeReason: string
  contractNumber: string
  ownEntityId: string | null
  partyId: string | null
  customerTitleId: string | null
  currency: Currency | null
  quantity: string | null
  quantityUnit: string | null
  pricingMode: 'unit_price' | 'total_amount'
  unitPrice: string | null
  totalAmount: string | null
  taxBasis: TaxBasis | null
  taxRate: string | null
  priceBasis: PriceBasis | null
  tradeTerm?: TradeTerm | null
  paymentDays: number | null
  executionStartDate: string | null
  executionEndDate: string | null
  directCosts: DirectCost[]
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  status: LegalContract['status']
  createdByAuthUserId: string
  createdAt: string
  folioReferences?: FolioReferenceSnapshot[]
}

export type ContractLink = {
  id: string
  dealId: string
  purchaseContractId: string
  saleContractId: string
  createdByAuthUserId: string
  createdAt: string
}

export type OtherCostType = 'freight' | 'warehousing' | 'handling' | 'customs' | 'inspection' | 'insurance' | 'commission' | 'sample' | 'other'
export const OTHER_COST_TYPES = ['freight', 'warehousing', 'handling', 'customs', 'inspection', 'insurance', 'commission', 'sample', 'other'] as const
export type OtherCostEntry = {
  id: string
  costItemId: string
  entryType: 'estimate' | 'actual' | 'offset'
  amount: string
  occurredOn: string
  evidenceDocumentId: string | null
  sourceStatementId?: string | null
  sourceStatementRevision?: number | null
  reversalOfEntryId?: string | null
  idempotencyKey?: string | null
  notes: string
  createdByAuthUserId: string
  createdAt: string
}
export type OtherCostOrderAllocation = {
  id: string
  costItemId: string
  dispatchBatchId: string | null
  fulfillmentLineId: string | null
  legacyExecutionId: string | null
  weightTon: string | null
  weightSource: string
  allocatedAmount: string
  isManualOverride: boolean
}
export type OtherCostAllocationLedgerEntry = {
  id: string
  costItemId: string
  targetKey: string
  dispatchBatchId: string | null
  fulfillmentLineId: string | null
  executionId: string | null
  dealId: string | null
  currency: Currency
  effectiveMonth: string
  deltaAmount: string
  entryKind: 'initial' | 'reallocation' | 'reconcile_delta' | 'reopen_reversal' | 'void_reversal' | 'migration'
  sourceEntryId: string | null
  sourceStatementId: string | null
  sourceStatementRevision: number | null
  idempotencyKey: string
  createdAt: string
}
export type OtherCostItem = {
  id: string
  code?: string | null
  referenceNo?: string | null
  contractId?: string | null
  contractLinkId: string | null
  dealId: string | null
  purchaseContractId: string | null
  saleContractId: string | null
  costType: OtherCostType
  label: string
  currency: Currency
  allocationScope?: 'contract_only' | 'order_allocated'
  allocationBasis?: 'auto_tonnage' | 'received_tonnage' | 'dispatched_tonnage' | 'manual_override' | 'quantity' | null
  borneBy?: 'company' | 'supplier' | 'customer'
  ownEntityId?: string | null
  payeePartyId?: string | null
  grossAmount?: string | null
  externalSharedTonnage?: string | null
  externalSharedAmount?: string | null
  externalTonnageNote?: string | null
  legacyFreightOrderId?: string | null
  legacyVehicleGroupId?: string | null
  legacyExecutionId?: string | null
  deletedAt?: string | null
  periodStart: string | null
  periodEnd: string | null
  expectedPaymentDate: string | null
  notes: string
  entries: OtherCostEntry[]
  orderAllocations?: OtherCostOrderAllocation[]
  allocationLedgerEntries?: OtherCostAllocationLedgerEntry[]
  contractIds?: string[]
  estimatedAmount: string
  actualAmount: string
  offsetAmount: string
  effectiveAmount: string
  varianceAmount: string | null
  status: 'estimated' | 'actual' | 'reconciled'
  createdByAuthUserId: string
  createdAt: string
  updatedAt: string
}

export type Execution = {
  id: string
  dealId: string | null
  termsVersion: number | null
  purchaseContractId: string | null
  saleContractId: string | null
  purchaseContractRevisionId: string | null
  saleContractRevisionId: string | null
  purchaseExecutionBasisId?: string | null
  saleExecutionBasisId?: string | null
  purchasePriceIntervalId?: string | null
  salePriceIntervalId?: string | null
  pactaSyncKey?: string | null
  pactaFulfillmentLineId?: string | null
  pactaPurchaseAllocationId?: string | null
  pactaSaleAllocationId?: string | null
  purchaseFulfillmentRole?: 'direct_fulfillment' | 'inventory_cost_trace' | null
  costSourceMode?: 'contract_tier' | 'warehouse_pool_mwac' | null
  explicitFxRate?: string | null
  targetWarehouseFolioId?: string | null
  frozenPurchasePaymentDays?: number | null
  frozenSalePaymentDays?: number | null
  frozenPurchaseSettlementJson?: Record<string, unknown> | null
  frozenSaleSettlementJson?: Record<string, unknown> | null
  frozenPurchaseUnitPrice?: string | null
  frozenSaleUnitPrice?: string | null
  overrideRetroactiveAddendumId?: string | null
  overrideRetroactiveAuthorizedAt?: string | null
  pactaVehicleGroupId?: string | null
  pactaBatchCode?: string | null
  pactaVehicleGroupCode?: string | null
  productId?: string | null
  purchaseContractLineId?: string | null
  saleContractLineId?: string | null
  orderedQuantity?: string | null
  pickupQuantity?: string | null
  receivedQuantity?: string | null
  quantityUnit?: string | null
  unitWeightKg?: string | null
  settlementQtyStatus?: SettlementQtyStatus | null
  pickupDate?: string | null
  arrivalDate?: string | null
  actualReceivedDate?: string | null
  varianceQuantity?: string | null
  varianceReason?: string | null
  varianceResolvedAmountItemId?: string | null
  executionDate: string
  quantity: string
  reference: string
  status: 'posted'
  createdByAuthUserId: string
  createdAt: string
  profitSnapshot: ProfitSnapshot
}

export type FreightAllocation = {
  id: string
  executionId: string
  amount: string
  basis: FreightAllocationBasis
  weightValue?: string | null
}
export type FreightOrder = {
  id: string
  carrierPartyId: string
  reference: string
  amount: string
  currency?: Currency
  expectedPaymentDate?: string | null
  allocationBasis?: FreightAllocationBasis
  pactaVehicleGroupId?: string | null
  pactaVehicleGroupCode?: string | null
  grossVehicleAmount?: string | null
  externalSharedTonnage?: string | null
  externalSharedAmount?: string | null
  externalTonnageNote?: string | null
  borneBy: 'company' | 'supplier' | 'customer'
  allocations: FreightAllocation[]
  status: 'allocated'
  createdAt: string
  folioReferences?: FolioReferenceSnapshot[]
}

export type RicherFulfillmentSyncItem = {
  syncKey: string
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  businessType: string
  pickupStatus: string
  receiptStatus: string
  productId: string | null
  folioProductId: string
  productName: string
  packageUnit: string
  unitWeightKg: number | null
  orderedQty: string
  pickupQty: string | null
  receivedQty: string | null
  dispatchedTonnage: string | null
  receivedTonnage: string | null
  varianceQty: string | null
  varianceReason: string | null
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  vehicleGroupId: string | null
  vehicleGroupCode: string | null
  vehicleNumber: string | null
  driverName: string | null
  purchaseContractId: string | null
  purchaseContractNumber: string | null
  purchaseOwnerAuthUserId: string | null
  saleContractId: string | null
  saleContractNumber: string | null
  saleOwnerAuthUserId: string | null
  currency: Currency | null
  stage: 'pending_pickup' | 'estimated_in_transit' | 'actual_received'
  syncStatus: 'pending_pickup' | 'ready_to_sync' | 'synced' | 'needs_resync' | 'pending_quote' | 'locked'
  missingQuoteDirection: 'purchase' | 'sale' | 'both' | null
  missingQuoteReason: string | null
  executionId: string | null
  snapshotRevision: number | null
  revenueAmount: string | null
  purchaseCostAmount: string | null
  freightCostAmount: string | null
  contributionMarginAmount: string | null
  varianceResolvedAmountItemId: string | null
}

export type RicherVehicleGroupFreightCandidate = {
  vehicleGroupId: string
  vehicleGroupCode: string
  vehicleNumber: string | null
  vehicleType: string | null
  driverName: string | null
  batchCodes: string[]
  lineCount: number
  executionIds: string[]
  readyLineCount: number
  syncedExecutionCount: number
  pendingQuoteCount: number
  ownerAuthUserIds: string[]
  isCrossOwner: boolean
  currency: Currency | null
  hasCurrencyConflict: boolean
  businessDispatchedTonnage: string
  businessReceivedTonnage: string
  hasAllReceivedTonnage: boolean
  externalSharedTonnage: string
  externalTonnageNote: string | null
  totalWeightWithExternal: string
  existingFreightOrder: FreightOrder | null
  needsFreightRecalculation: boolean
}

export type RicherVarianceSpecialLossCandidate = {
  executionId: string
  syncKey: string
  batchCode: string
  vehicleGroupCode: string | null
  productId: string | null
  productName: string
  purchaseContractId: string | null
  purchaseContractNumber: string | null
  saleContractId: string | null
  saleContractNumber: string | null
  orderedQty: string
  pickupQty: string
  receivedQty: string
  varianceQty: string
  quantityUnit: string
  varianceReason: string | null
  actualReceivedDate: string | null
  currency: Currency
  estimatedUnitLossAmount: string | null
  resolvedAmountItemId: string | null
}

export type RicherFulfillmentOverview = {
  items: RicherFulfillmentSyncItem[]
  vehicleGroups: RicherVehicleGroupFreightCandidate[]
  pendingQuoteItems: RicherFulfillmentSyncItem[]
  varianceCandidates: RicherVarianceSpecialLossCandidate[]
  summary: {
    totalFeedCount: number
    pendingPickupCount: number
    syncedCount: number
    readyToSyncCount: number
    pendingQuoteCount: number
    unallocatedVehicleCount: number
    unresolvedVarianceCount: number
    inTransitCount: number
    actualReceivedCount: number
  }
  generatedAt: string
}

export type SyncPactaFulfillmentsResult = {
  createdCount: number
  updatedCount: number
  unchangedCount: number
  pendingQuoteCount: number
  skippedLockedCount: number
  executionIds: string[]
}

export type SettlementDirection = 'receivable' | 'payable'
export type SettlementLine = {
  id: string
  revisionId: string
  executionId: string
  estimatedAmount: string
  confirmedAmount: string
  adjustmentAmount: string
}
export type SettlementRevision = {
  id: string
  periodId: string
  revisionNumber: number
  status: 'confirmed'
  totalConfirmedAmount: string
  confirmedByAuthUserId: string
  confirmedAt: string
  lines: SettlementLine[]
}
export type Adjustment = { id: string; executionId: string; amount: string; reason: string; createdAt: string }
export type SettlementPeriod = {
  id: string
  dealId: string | null
  contractId: string | null
  partyId: string
  direction: SettlementDirection
  periodStart: string
  periodEnd: string
  status: 'open' | 'under_review' | 'confirmed' | 'reopened'
  currentRevision: number
  revisions: SettlementRevision[]
  adjustments: Adjustment[]
  createdAt: string
  updatedAt: string
}

export type RicherDocument = {
  id: string
  fileName: string
  mimeType: string
  byteSize: number
  sha256: string
  storageKey: string
  linkedType: 'party' | 'trade_deal' | 'execution' | 'settlement_period' | 'legal_contract'
  linkedId: string
  ownerAuthUserId: string
  contractRevisionId: string | null
  rootDocumentId: string
  version: number
  isCurrent: boolean
  documentKind: 'main_contract' | 'quotation' | 'addendum' | 'order' | 'supporting' | 'reconciliation_statement'
  changeReason: string
  createdAt: string
}

export type AuditEvent = {
  id: string
  action: string
  actorAuthUserId: string
  targetType: string
  targetId: string
  reason: string
  createdAt: string
}

export type ReportingSummary = {
  scope: 'global' | 'owner'
  currency: Currency | 'MIXED'
  estimatedRevenueAmount: string | null
  estimatedPurchaseCostAmount: string | null
  estimatedFreightCostAmount: string | null
  estimatedDirectCostAmount: string | null
  estimatedContributionMarginAmount: string | null
  estimatedContributionMarginRate: string | null
  estimatedNetReceivablePosition: string | null
  contractAmountSummary: ReportingContractAmountSummary
  executionCount: number
  portfolio: PortfolioHealthRow[]
  fullCyclePortfolio: FullCycleProjectionRow[]
  contractAnalysis: ContractAnalysisSummary
  marginTrend: MarginTrendPoint[]
  estimatedPeakCashOccupation: EstimatedPeakCashOccupation
  generatedAt: string
}

export type ReportingContractAmountSummary = {
  count: number
  currency: Currency | 'MIXED'
  receivableAdjustmentAmount: string | null
  payableAdjustmentAmount: string | null
  contributionMarginImpactAmount: string | null
  items: ContractAmountItem[]
}

export type ReportingFilters = {
  customerGroupId?: string
  businessPortfolioId?: string
  dealId?: string
  customerPartyId?: string
  productId?: string
  tradeType?: string
  month?: string
}

export type ContributionMode = 'estimated' | 'verified'
export type ContributionDimension = 'customer_group' | 'business_portfolio' | 'trade_deal'
export type VerifiedProfitComponentState = 'verified_complete' | 'verified_zero' | 'not_applicable'
export type VerifiedProfitSource = 'freight_orders' | 'profit_snapshots' | 'other_costs' | 'contract_amount_items' | 'none'
export type VerifiedProfitAdjustmentTreatment =
  | 'included_in_receivable'
  | 'included_in_payable'
  | 'sales_adjustment'
  | 'purchase_adjustment'
  | 'profit_increase'
  | 'profit_decrease'

export type VerifiedProfitComponentDeclaration = {
  state: VerifiedProfitComponentState
  source: VerifiedProfitSource
  sourceIds: string[]
  verificationBasis: string
  evidenceDocumentIds: string[]
}

export type VerifiedProfitDeclarationComponents = {
  settlements: { receivableLineIds: string[]; payableLineIds: string[] }
  freight: VerifiedProfitComponentDeclaration
  directCost: VerifiedProfitComponentDeclaration
  otherCost: VerifiedProfitComponentDeclaration
  adjustments: VerifiedProfitComponentDeclaration & {
    decisions: Array<{ itemId: string; treatment: VerifiedProfitAdjustmentTreatment }>
  }
  specialLoss: VerifiedProfitComponentDeclaration
}

export type VerifiedProfitDeclaration = {
  id: string
  dealId: string
  month: string
  currency: Currency
  revision: number
  components: VerifiedProfitDeclarationComponents
  reason: string
  evidenceDocumentIds: string[]
  createdByAuthUserId: string
  idempotencyKey: string
  inputHash: string
  createdAt: string
}

export type CreateVerifiedProfitDeclarationInput = {
  month: string
  currency: Currency
  baseRevision?: number
  reason: string
  evidenceDocumentIds: string[]
  components: Omit<VerifiedProfitDeclarationComponents, 'settlements'>
  idempotencyKey: string
}

export type VerifiedProfitReviewCandidate = {
  source: VerifiedProfitSource
  sourceIds: string[]
  evidenceDocumentIds: string[]
  amount: string
}

export type VerifiedProfitReview = {
  dealId: string
  month: string
  currency: Currency
  executionIds: string[]
  settlement: {
    receivableLineIds: string[]
    payableLineIds: string[]
    revenueAmount: string
    purchaseAmount: string
  }
  components: {
    freight: { candidates: VerifiedProfitReviewCandidate[] }
    directCost: { candidates: VerifiedProfitReviewCandidate[] }
    otherCost: { candidates: VerifiedProfitReviewCandidate[] }
    adjustments: {
      sourceIds: string[]
      items: Array<{
        id: string
        amount: string
        financialEffect: ContractAmountItem['financialEffect']
        status: ContractAmountItem['status']
        evidenceDocumentId: string | null
        allowedTreatments: VerifiedProfitAdjustmentTreatment[]
      }>
    }
    specialLoss: { allowedStates: Array<'verified_zero' | 'not_applicable'> }
  }
  currentDeclaration: VerifiedProfitDeclaration | null
  baseRevision: number
  blockers: ContributionBlocker[]
  canSubmit: boolean
}

export type ContributionFilters = ReportingFilters & {
  mode: ContributionMode
  dimension: ContributionDimension
  currency?: Currency
}

export type ContributionBlocker = {
  code: string
  message: string
  dealId?: string
  executionId?: string
  sourceId?: string
}

export type ContributionRow = {
  id: string
  label: string
  customerGroupId: string | null
  businessPortfolioId: string | null
  dealId: string | null
  currency: Currency
  salesAmount: string
  profitAmount: string
  profitRate: string | null
  salesShareRate: string | null
  profitShareRate: string | null
  selectedDealCount: number
  includedDealCount: number
  selectedExecutionCount: number
  includedExecutionCount: number
  coverage: 'complete' | 'partial' | 'unavailable'
  blockers: ContributionBlocker[]
}

export type ContributionBucket = {
  currency: Currency
  totalSalesAmount: string
  totalProfitAmount: string
  totalProfitRate: string | null
  salesShareAvailable: boolean
  profitShareAvailable: boolean
  selectedDealCount: number
  includedDealCount: number
  selectedExecutionCount: number
  includedExecutionCount: number
  rows: ContributionRow[]
}

export type ContributionReport = {
  mode: ContributionMode
  dimension: ContributionDimension
  month: string
  scope: 'global' | 'owner'
  buckets: ContributionBucket[]
  generatedAt: string
}

export type BusinessHealth = 'loss' | 'thin' | 'healthy'

export type PortfolioHealthRow = {
  dealId: string
  code: string
  category: string
  productId: string | null
  productName: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  customerPartyId: string | null
  customerName: string | null
  ownerAuthUserId: string
  currency: Currency
  quantityUnit: string
  quantity: string
  revenueAmount: string
  purchaseCostAmount: string
  freightCostAmount: string
  directCostAmount: string
  contributionMarginAmount: string
  marginRate: string
  unitMargin: string
  crossMonthCostAdjustmentAmount?: string
  foreignCurrencyCosts?: Array<{ currency: Currency; amount: string; count: number }>
  health: BusinessHealth
  cashOccupation: BusinessCashOccupation
}

export type BusinessCashOccupation = {
  currency: Currency
  peakAmount: string | null
  peakDate: string | null
  coverage: 'complete' | 'partial' | 'unavailable' | 'execution_plan_required'
  warnings: string[]
}

export type FullCycleProjectionRow = {
  dealId: string
  code: string
  category: string
  productId: string | null
  productName: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  ownerAuthUserId: string
  currency: Currency
  quantityUnit: string
  purchaseQuantity: string
  saleQuantity: string
  revenueAmount: string | null
  purchaseCostAmount: string | null
  directCostAmount: string
  contributionMarginAmount: string | null
  marginRate: string | null
  health: BusinessHealth | null
  coverage: 'complete' | 'partial'
  notes: string[]
  warnings: string[]
  cashOccupation: BusinessCashOccupation
}

export type ContractCashBaseDateSource = 'execution_start' | 'effective_date' | 'none'

export type ContractAnalysisContractRow = {
  contractId: string
  dealId: string | null
  dealCode: string
  dealName?: string | null
  tradeType?: string | null
  contractNumber: string
  direction: 'purchase' | 'sale' | 'other'
  contractStructure: 'complete' | 'framework'
  status: LegalContract['status']
  entryStatus: ContractEntryStatus
  customerGroupId: string | null
  customerGroupName: string | null
  partyId: string | null
  productIds: string[]
  productName: string | null
  category: string
  ownerAuthUserId: string
  currency: Currency | null
  quantity: string | null
  quantityUnit: string | null
  pricingMode: 'unit_price' | 'total_amount'
  unitPrice: string | null
  totalAmount: string | null
  taxBasis: TaxBasis | null
  taxRate: string | null
  priceBasis: PriceBasis | null
  tradeTerm?: TradeTerm | null
  paymentDays: number | null
  executionStartDate: string | null
  executionEndDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  signedDate: string | null
  contractAmount: string | null
  cashAmount: string | null
  taxExclusiveAmount: string | null
  otherCostAmount?: string
  cashBaseDate: string | null
  cashBaseDateSource: ContractCashBaseDateSource
  expectedCashDate: string | null
  cashTimingReady: boolean
  gaps: string[]
}

export type ContractCashEvent = {
  sourceType?: 'contract' | 'other_cost' | 'freight'
  contractId: string | null
  otherCostItemId?: string | null
  freightOrderId?: string | null
  contractNumber: string
  dealId: string | null
  dealCode: string
  customerGroupId: string | null
  customerGroupName: string | null
  direction: 'outflow' | 'inflow'
  date: string
  amount: string
  currency: Currency
  status: 'effective' | 'draft' | 'estimated' | 'actual' | 'reconciled' | 'allocated'
}

export type ContractCurrencyCashSummary = {
  currency: Currency
  peakCashOccupationAmount: string
  peakDate: string | null
  totalPurchaseOutflowAmount: string
  totalSaleInflowAmount: string
  netCashFlowAmount: string
  observationStartDate: string | null
  observationEndDate: string | null
  timeline: CashTimelinePoint[]
  events: ContractCashEvent[]
  includedContractCount: number
  excludedContractCount: number
  coverage: 'complete' | 'partial' | 'unavailable'
  warnings: string[]
}

export type ContractCurrencyOverview = {
  currency: Currency
  contractCount: number
  purchaseContractCount: number
  saleContractCount: number
  effectiveContractCount: number
  draftContractCount: number
  frameworkContractCount: number
  gapContractCount: number
  estimatedRevenueAmount: string | null
  estimatedPurchaseCostAmount: string | null
  estimatedOtherCostAmount?: string
  estimatedDirectCostAmount: string
  estimatedContributionMarginAmount: string | null
  estimatedContributionMarginRate: string | null
  frameworkPoolScaleAmount?: string | null
  frameworkRemainingUnconvertedAmount?: string | null
  cash: ContractCurrencyCashSummary
  warnings: string[]
}

export type ContractDealRow = {
  dealId: string
  code: string
  name?: string | null
  tradeType?: string | null
  category: string
  productId: string | null
  productName: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  ownerAuthUserId: string
  currency: Currency
  quantityUnit: string | null
  purchaseContractCount: number
  saleContractCount: number
  purchaseQuantity: string | null
  saleQuantity: string | null
  revenueAmount: string | null
  purchaseCostAmount: string | null
  otherCostAmount?: string
  directCostAmount: string
  contributionMarginAmount: string | null
  marginRate: string | null
  health: BusinessHealth | null
  peakCashOccupationAmount: string | null
  peakDate: string | null
  cashCoverage: 'complete' | 'partial' | 'unavailable'
  coverage: 'complete' | 'partial'
  notes: string[]
  warnings: string[]
}

export type ContractCustomerRow = {
  customerGroupId: string | null
  customerGroupName: string
  currency: Currency
  dealCount: number
  contractCount: number
  purchaseContractCount: number
  saleContractCount: number
  frameworkContractCount: number
  gapContractCount: number
  estimatedRevenueAmount: string | null
  estimatedPurchaseCostAmount: string | null
  estimatedOtherCostAmount?: string
  estimatedDirectCostAmount: string
  estimatedContributionMarginAmount: string | null
  estimatedContributionMarginRate: string | null
  health: BusinessHealth | null
  totalPurchaseOutflowAmount: string
  totalSaleInflowAmount: string
  peakCashOccupationAmount: string | null
  peakDate: string | null
  cashCoverage: 'complete' | 'partial' | 'unavailable'
  warnings: string[]
}

export type ContractTradeTypeRow = {
  tradeType: string
  isUnclassified: boolean
  currency: Currency
  dealCount: number
  contractCount: number
  purchaseContractCount: number
  saleContractCount: number
  estimatedRevenueAmount: string | null
  estimatedPurchaseCostAmount: string | null
  estimatedOtherCostAmount: string
  estimatedDirectCostAmount: string
  estimatedContributionMarginAmount: string | null
  estimatedContributionMarginRate: string | null
  health: BusinessHealth | null
  totalPurchaseOutflowAmount: string
  totalSaleInflowAmount: string
  peakCashOccupationAmount: string | null
  peakDate: string | null
  cashCoverage: 'complete' | 'partial' | 'unavailable'
  warnings: string[]
}

export type ContractMonthRow = {
  month: string
  currency: Currency
  contractCount: number
  purchaseOutflowAmount: string
  saleInflowAmount: string
  netCashFlowAmount: string
  monthPeakCashOccupationAmount: string
  monthPeakDate: string | null
  estimatedRevenueAmount: string
  estimatedPurchaseCostAmount: string
  estimatedDirectCostAmount: string
  estimatedContributionMarginAmount: string | null
  warnings: string[]
}

export type ContractAnalysisSummary = {
  availableMonths: string[]
  availableTradeTypes?: string[]
  totalContractCount: number
  effectiveContractCount: number
  draftContractCount: number
  frameworkContractCount: number
  gapContractCount: number
  byCurrency: ContractCurrencyOverview[]
  byDeal: ContractDealRow[]
  byCustomer: ContractCustomerRow[]
  byTradeType?: ContractTradeTypeRow[]
  byMonth: ContractMonthRow[]
  contracts: ContractAnalysisContractRow[]
  unscheduledContracts: ContractAnalysisContractRow[]
}

export type MarginTrendPoint = {
  date: string
  currency: Currency
  quantityUnit: string
  quantity: string
  contributionMarginAmount: string
  unitMargin: string
}

export type CashTimelinePoint = {
  date: string
  netFlowAmount: string
  cumulativePosition: string
}

export type CashExcludedComponent = {
  component: 'purchase_cost' | 'sales_receipt' | 'freight' | 'direct_cost' | 'contract_amount' | 'other_cost' | 'non_cny'
  amount: string | null
  reason: string
}

export type CashPeakComponent = {
  executionId: string | null
  contractAmountItemId?: string
  otherCostItemId?: string
  freightOrderId?: string
  dealId: string | null
  component: 'purchase_cost' | 'sales_receipt' | 'contract_amount' | 'other_cost' | 'freight'
  date: string
  amount: string
  direction: 'outflow' | 'inflow'
  status: OtherCostItem['status'] | ContractAmountStatus | 'allocated'
}

export type EstimatedPeakCashOccupation = {
  currency: 'CNY'
  timezone: 'Asia/Shanghai'
  dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting'
  coverage: 'complete' | 'partial'
  peakAmount: string
  peakDate: string | null
  observationStartDate: string | null
  observationEndDate: string | null
  timeline: CashTimelinePoint[]
  peakComponents: CashPeakComponent[]
  includedComponents: Array<'purchase_cost' | 'sales_receipt' | 'contract_amount' | 'other_cost' | 'freight'>
  excludedComponents: CashExcludedComponent[]
  warnings: string[]
}

export function canManageMasterData(actor: RicherActor) { return hasRicherPermission(actor, 'master_data.manage') }
export function canSettle(actor: RicherActor) { return hasRicherPermission(actor, 'settlements.manage') }
export function isGlobalReader(actor: RicherActor) { return hasRicherGlobalScope(actor) }
export function visibleOwnerAuthUserIds(actor: RicherActor): string[] {
  const seen = new Set<string>([actor.authUserId])
  for (const id of actor.subordinateAuthUserIds ?? []) {
    if (id) seen.add(id)
  }
  return [...seen]
}
export function isOwnerVisibleToActor(ownerAuthUserId: string, actor: RicherActor): boolean {
  if (isGlobalReader(actor)) return true
  if (ownerAuthUserId === actor.authUserId) return true
  return (actor.subordinateAuthUserIds ?? []).includes(ownerAuthUserId)
}
