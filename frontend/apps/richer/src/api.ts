import { createBrowserTransport } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../integrations/passAuthSession'
import { requestConditionalJson } from '../../../integrations/folioCatalog/conditionalFetch'
import type { SessionSwrCache } from '../../../integrations/folioCatalog/sessionDataCache'
import {
  richerAuditCache,
  richerBusinessPortfoliosCache,
  richerCategoriesCache,
  richerContractLinksCache,
  richerCustomerGroupsCache,
  richerCustomerTitlesCache,
  richerDealsCache,
  richerDocumentsCache,
  richerExecutionsCache,
  richerFreightOrdersCache,
  richerFulfillmentOverviewCache,
  richerLegalContractsCache,
  richerOtherCostsCache,
  richerOwnEntitiesCache,
  richerPartiesCache,
  richerProductsCache,
  richerProfilesCache,
  richerRawBootstrapCache,
  richerReportingSummaryDefaultCache,
  richerSettlementPeriodsCache,
} from './dataCache'
import { requestMessage } from './errorMessage'

export type RicherRole = 'admin' | 'finance' | 'sales'
export type PartyRole = 'customer' | 'supplier' | 'carrier'
export type RecognitionDocumentType = 'contract' | 'addendum' | 'quotation' | 'order'
export type Currency = 'CNY' | 'USD' | 'HKD' | 'EUR'
export type CustomerTitleReference = { id: string; name: string; customerPartyId: string; status: 'active' | 'inactive' }
export type Category = { id: string; name: string; status: 'active' | 'inactive' }
export type OwnEntity = { id: string; name: string; shortName: string | null; taxId: string | null; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type Product = { id: string; code: string; name: string; categoryId: string; specification: string | null; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type LinkedType = 'party' | 'trade_deal' | 'execution' | 'settlement_period' | 'legal_contract'

export type Actor = { authUserId: string; username: string; displayName: string; role: RicherRole; isPlatformAdmin: boolean }
export type Capabilities = { manageMasterData: boolean; createCustomers: boolean; createParties: boolean; createProducts: boolean; createDeals: boolean; createBusinessPortfolios?: boolean; manageBusinessPortfolios?: boolean; assignDealOwners: boolean; recordExecutions: boolean; recordFreight: boolean; manageContracts: boolean; manageApiSettings: boolean; contractVisionInput: boolean; recognizeContracts?: boolean; recognizeContractFiles?: boolean; uploadDocuments: boolean; settle: boolean; rebuildReporting: boolean; viewAudit: boolean; globalReporting: boolean }
export type OwnerProfile = { authUserId: string; displayName: string; role: RicherRole }
export type CustomerGroup = { id: string; name: string; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type BusinessPortfolio = { id: string; customerGroupId: string; name: string; status: 'active' | 'archived'; createdByAuthUserId: string; createdAt: string; updatedAt: string }
export type Party = { id: string; name: string; taxId: string | null; customerGroupId: string | null; customerGroupName: string | null; roles: PartyRole[]; contactName: string | null; contactPhone: string | null; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type DealTerms = { version: number; taxBasis: 'tax_inclusive' | 'tax_exclusive'; purchasePartyId: string; salePartyId: string; purchaseUnitPrice: string; saleUnitPrice: string; purchaseTaxRate: string | null; saleTaxRate: string | null; purchasePriceBasis: 'delivered' | 'ex_works'; salePriceBasis: 'delivered' | 'ex_works'; purchasePaymentDays: number; salePaymentDays: number; directCosts: Array<{ id: string; label: string; amount: string; allocationPolicy: 'quantity' }>; createdAt: string }
export type ContractDirectionClosureStatus = { status: 'missing' | 'recorded_not_currently_usable' | 'currently_usable'; contractCount: number; currentlyUsableCount: number }
export type ContractClosureStatus = {
  directions: { purchase: ContractDirectionClosureStatus; sale: ContractDirectionClosureStatus }
  relationship: 'missing_direction' | 'unlinked' | 'linked_not_ready' | 'linked_currently_executable'
  confirmedLinkCount: number
  executableLinkCount: number
  reasonCodes: Array<'purchase_contract_missing' | 'sale_contract_missing' | 'purchase_contract_not_currently_usable' | 'sale_contract_not_currently_usable' | 'contract_relationship_missing' | 'linked_contracts_not_currently_executable'>
}
export type FolioReferenceSnapshot = { sourceTable: 'customer_groups' | 'own_entities' | 'parties' | 'products'; sourceRecordId: string; selectedAt: string; selectionMode: 'initial' | 'reselect'; fields: Record<string, string | null>; revisions: Array<{ recordId: string; kind: string; version: number; evidenceAt: string; source: string; metadataCompleteness: 'current' | 'full' | 'legacy-partial'; code: string | null; availability: 'available' | 'archived' | null; fields: Record<string, string | number | string[] | null> }> }
export type TradeDeal = { id: string; code: string; name?: string | null; tradeType?: string | null; customerGroupId: string | null; customerGroupName: string | null; businessPortfolioId: string | null; businessPortfolioName?: string | null; customerPartyId: string | null; customerName: string | null; productId: string | null; productName: string | null; category: string; ownerAuthUserId: string; committedQuantity: string | null; executionStartDate: string | null; executionEndDate: string | null; currency: Currency | null; status: 'draft' | 'active' | 'closed'; currentTermsVersion: number; terms: DealTerms[]; folioReferences?: FolioReferenceSnapshot[]; contractClosureStatus?: ContractClosureStatus; createdAt: string; updatedAt: string }
export type ContractStatus = 'draft' | 'effective' | 'terminated' | 'expired' | 'archived'
export type ContractAmendmentType = 'initial' | 'administrative' | 'content_update' | 'renewal' | 'termination'
export type ContractDirectCost = { id: string; label: string; amount: string; allocationPolicy: 'quantity' }
export type SettlementCycle = 'prepaid' | 'per_order' | 'weekly' | 'semi_monthly' | 'monthly'
export type PaymentAnchor = 'outbound_date' | 'received_date' | 'reconciliation_date' | 'invoice_date'
export type StructuredSettlementSnapshot = {
  settlementCycle: SettlementCycle | null
  reconciliationDay: number | null
  reconciliationDaySecondary: number | null
  paymentAnchor: PaymentAnchor | null
  paymentDays: number | null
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
  taxBasis?: 'tax_inclusive' | 'tax_exclusive' | null
  tradeTerm?: TradeTerm | null
  priceBasis?: 'delivered' | 'ex_works' | null
  paymentDays?: number | null
  validFrom: string | null
  validTo: string | null
  sourceFileId: string | null
  changeReason: string
  sortOrder: number
  createdAt: string
  updatedAt: string
}
export type ContractLineInput = {
  id?: string
  productId: string
  quantity?: string | null
  quantityUnit?: string | null
  unitWeightKg?: string | null
  pricingMode?: 'unit_price' | 'total_amount'
  unitPrice?: string | null
  totalAmount?: string | null
  taxRate?: string | null
  taxBasis?: 'tax_inclusive' | 'tax_exclusive' | null
  tradeTerm?: TradeTerm | null
  priceBasis?: 'delivered' | 'ex_works' | null
  paymentDays?: number | null
  validFrom?: string | null
  validTo?: string | null
  changeReason?: string
}
export type DuplicateContractLookupResult = {
  legalContract: LegalContract | null
  folioContractId: string | null
  folioCode: string | null
  title: string | null
}
export type RecognizedContractField = { value: string | null; sourceText: string | null; confidence: 'high' | 'medium' | 'low' }
export type ContractRecognition = {
  dealId: string | null
  direction: 'purchase' | 'sale'
  documentType?: RecognitionDocumentType
  fields: Record<'contractTitle' | 'contractNumber' | 'orderReference' | 'ownEntityName' | 'ownEntityTaxId' | 'counterpartyName' | 'counterpartyTaxId' | 'signedDate' | 'effectiveDate' | 'expiryDate' | 'currency' | 'quantity' | 'quantityUnit' | 'unitPrice' | 'totalAmount' | 'taxBasis' | 'taxRate' | 'priceBasis' | 'paymentDays' | 'executionStartDate' | 'executionEndDate', RecognizedContractField>
  directCosts: Array<{ label: RecognizedContractField; amount: RecognizedContractField }>
  warnings: string[]
  provider: 'qwen'
  model: string
  input?: { method: 'provided_text' | 'qwen_vision'; pagesProcessed: number; pagesTotal: number }
  matches: { ownEntityId: string | null; partyId: string | null; partyMatchStatus: 'matched' | 'mismatch' | 'unresolved'; suggestedDealIds?: string[] }
}
export type ContractDocumentNature = 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
export type QuotaDeductionBasis = 'auto_direction' | 'outbound' | 'received'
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
export type ContractCommercial = { ownEntityId: string | null; partyId: string | null; customerTitleId: string | null; currency: Currency | null; quantity: string | null; quantityUnit: string | null; pricingMode: 'unit_price' | 'total_amount'; unitPrice: string | null; totalAmount: string | null; taxBasis: 'tax_inclusive' | 'tax_exclusive' | null; taxRate: string | null; priceBasis: 'delivered' | 'ex_works' | null; tradeTerm?: TradeTerm | null; paymentDays: number | null; executionStartDate: string | null; executionEndDate: string | null; directCosts: ContractDirectCost[] }
export type LegalContractRevision = ContractCommercial & { id: string; contractId: string; productIds: string[]; revisionNumber: number; amendmentType: ContractAmendmentType; changeReason: string; contractNumber: string; signedDate: string | null; effectiveDate: string | null; expiryDate: string | null; status: ContractStatus; createdByAuthUserId: string; createdAt: string; folioReferences?: FolioReferenceSnapshot[] }
export type PriceInterval = { id: string; basisId: string; originDraftBasisId: string | null; contractRevisionId: string; sourceDocumentId: string; startDate: string | null; endDate: string | null; currency: Currency | null; pricingMode: 'unit_price' | 'total_amount'; unitPrice: string | null; totalAmount: string | null; taxBasis: 'tax_inclusive' | 'tax_exclusive' | null; taxRate: string | null; priceBasis: 'delivered' | 'ex_works' | null; paymentDays: number | null; directCosts: ContractDirectCost[]; entryStatus: 'draft' | 'completed'; changeReason: string; createdByAuthUserId: string; createdAt: string }
export type ExecutionBasis = { id: string; contractId: string; basisNumber: string; sourceType: 'contract' | 'quotation' | 'addendum' | 'confirmed_order'; sourceDocumentId: string; contractRevisionId: string; purpose: 'independent' | 'price_change'; targetBasisId: string | null; entryStatus: 'draft' | 'completed' | 'applied'; quantity: string | null; quantityUnit: string | null; validFrom: string | null; validTo: string | null; consumedQuantity: string; remainingQuantity: string | null; priceIntervals: PriceInterval[]; createdByAuthUserId: string; completedAt: string | null; createdAt: string; updatedAt: string }
export type ContractLegalEvent = { id: string; contractId: string; eventType: 'termination' | 'rescission'; lastExecutableDate: string; reason: string; evidenceDocumentId: string; createdByAuthUserId: string; createdAt: string }
export type ContractAmountItem = { id: string; contractId: string | null; partyId?: string | null; ownEntityId?: string | null; dealId?: string | null; fulfillmentLineId?: string | null; legalEventId: string | null; executionId: string | null; settlementPeriodId: string | null; amountType: 'compensation' | 'penalty' | 'price_difference' | 'discount_refund' | 'termination_compensation' | 'rescission_compensation' | 'other'; financialEffect: 'increase_receivable' | 'decrease_receivable' | 'increase_payable' | 'decrease_payable'; amount: string; currency: Currency; occurredOn: string; expectedPaymentDate: string | null; status: 'expected' | 'confirmed' | 'received' | 'paid'; reason: string; notes: string; evidenceDocumentId: string | null; createdByAuthUserId: string; createdAt: string; folioReferences?: FolioReferenceSnapshot[] }
export type LegalContract = ContractCommercial & { id: string; dealId: string | null; productIds: string[]; lines?: ContractLine[]; direction: 'purchase' | 'sale' | 'other'; folioContractKind?: 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other' | null; contractStructure: 'complete' | 'framework'; documentNature?: ContractDocumentNature | null; parentContractId?: string | null; addendumMode?: 'incremental' | 'override' | null; settlementCycle?: SettlementCycle | null; reconciliationDay?: number | null; reconciliationDaySecondary?: number | null; paymentAnchor?: PaymentAnchor | null; title?: string | null; contractNumber: string; folioContractId?: string | null; folioCode?: string | null; quotaDeductionBasis?: QuotaDeductionBasis; fulfillmentProgress?: ContractFulfillmentProgressSummary | null; signedDate: string | null; effectiveDate: string | null; expiryDate: string | null; status: ContractStatus; entryStatus: 'draft' | 'completed'; dateStatus: 'pending' | 'active' | 'expired' | 'terminated' | 'rescinded'; executionStatus: 'no_basis' | 'no_current_price' | 'executable' | 'quantity_exhausted' | 'stopped'; scheduledLegalEvent: ContractLegalEvent | null; legalEvents: ContractLegalEvent[]; executionBases: ExecutionBasis[]; amountItems: ContractAmountItem[]; currentRevision: number; revisions: LegalContractRevision[]; createdAt: string; updatedAt: string }
export type FolioContractOption = {
  id: string
  code: string
  title: string
  contractKind: 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other'
  documentNature: 'formal' | 'framework' | 'addendum' | 'quotation' | 'other'
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  productIds?: string[]
  localOwnEntityIds?: string[]
  localCounterpartyEntityIds?: string[]
  localProductIds?: string[]
  currency?: string | null
  totalAmount?: string | number | null
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  files: Array<{ id: string; fileName: string; mimeType: string; byteSize: number; sha256: string }>
}
export type ContractLink = { id: string; dealId: string; purchaseContractId: string; saleContractId: string; createdByAuthUserId: string; createdAt: string }
export type OtherCostType = 'freight' | 'warehousing' | 'handling' | 'customs' | 'inspection' | 'insurance' | 'commission' | 'sample' | 'other'
export type OtherCostEntry = { id: string; costItemId: string; entryType: 'estimate' | 'actual' | 'offset'; amount: string; occurredOn: string; evidenceDocumentId: string | null; sourceStatementId?: string | null; sourceStatementRevision?: number | null; reversalOfEntryId?: string | null; notes: string; createdByAuthUserId: string; createdAt: string }
export type OtherCostOrderAllocation = { id: string; costItemId: string; dispatchBatchId: string | null; fulfillmentLineId: string | null; legacyExecutionId: string | null; weightTon: string | null; weightSource: string; allocatedAmount: string; isManualOverride: boolean }
export type OtherCostAllocationLedgerEntry = { id: string; costItemId: string; targetKey: string; dispatchBatchId: string | null; fulfillmentLineId: string | null; executionId: string | null; dealId: string | null; currency: Currency; effectiveMonth: string; deltaAmount: string; entryKind: string; sourceEntryId: string | null; sourceStatementId: string | null; sourceStatementRevision: number | null; idempotencyKey: string; createdAt: string }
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
export type ProfitSnapshot = { id: string; executionId: string; dealId: string | null; termsVersion: number | null; revision: number; policyVersion: string; taxBasis: 'tax_inclusive' | 'tax_exclusive'; quantity: string; revenueAmount: string; purchaseCostAmount: string; freightCostAmount: string; allocatedDirectCostAmount: string; contributionMarginAmount: string; contributionMarginRate: string; inputHash: string; createdAt: string }
export type Execution = {
  id: string
  dealId: string | null
  termsVersion: number | null
  purchaseContractId: string | null
  saleContractId: string | null
  purchaseContractRevisionId: string | null
  saleContractRevisionId: string | null
  purchaseExecutionBasisId: string | null
  saleExecutionBasisId: string | null
  purchasePriceIntervalId: string | null
  salePriceIntervalId: string | null
  pactaSyncKey?: string | null
  pactaFulfillmentLineId?: string | null
  pactaPurchaseAllocationId?: string | null
  pactaSaleAllocationId?: string | null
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
  purchaseFulfillmentRole?: 'direct_fulfillment' | 'inventory_cost_trace' | null
  costSourceMode?: 'contract_tier' | 'warehouse_pool_mwac' | null
  explicitFxRate?: string | null
  targetWarehouseFolioId?: string | null
  frozenPurchasePaymentDays?: number | null
  frozenSalePaymentDays?: number | null
  frozenPurchaseSettlementJson?: StructuredSettlementSnapshot | null
  frozenSaleSettlementJson?: StructuredSettlementSnapshot | null
  executionDate: string
  quantity: string
  reference: string
  status: 'posted'
  createdByAuthUserId: string
  createdAt: string
  profitSnapshot: ProfitSnapshot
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
  folioReferences?: FolioReferenceSnapshot[]
  allocations: Array<{ id: string; executionId: string; amount: string; basis: FreightAllocationBasis; weightValue?: string | null }>
  status: 'allocated'
  createdAt: string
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
export type SettlementRevision = { id: string; revisionNumber: number; status: 'confirmed'; totalConfirmedAmount: string; confirmedByAuthUserId: string; confirmedAt: string; lines: Array<{ id: string; executionId: string; estimatedAmount: string; confirmedAmount: string; adjustmentAmount: string }> }
export type SettlementPeriod = { id: string; dealId: string | null; contractId: string | null; partyId: string; direction: 'receivable' | 'payable'; periodStart: string; periodEnd: string; status: 'open' | 'under_review' | 'confirmed' | 'reopened'; currentRevision: number; revisions: SettlementRevision[]; adjustments: Array<{ id: string; executionId: string; amount: string; reason: string; createdAt: string }>; createdAt: string; updatedAt: string }
export type DocumentKind = 'main_contract' | 'quotation' | 'addendum' | 'order' | 'supporting' | 'reconciliation_statement'
export type BusinessDocument = { id: string; fileName: string; mimeType: string; byteSize: number; sha256: string; storageKey: string; linkedType: LinkedType; linkedId: string; ownerAuthUserId: string; contractRevisionId: string | null; rootDocumentId: string; version: number; isCurrent: boolean; documentKind: DocumentKind; changeReason: string; createdAt: string }
export type BusinessHealth = 'loss' | 'thin' | 'healthy'
export type BusinessCashOccupation = { currency: Currency; peakAmount: string | null; peakDate: string | null; coverage: 'complete' | 'partial' | 'unavailable' | 'execution_plan_required'; warnings: string[] }
export type PortfolioHealthRow = { dealId: string; code: string; customerGroupId: string | null; customerGroupName: string | null; customerPartyId: string | null; customerName: string | null; productId: string | null; productName: string | null; category: string; ownerAuthUserId: string; currency: Currency; quantityUnit: string; quantity: string; revenueAmount: string; purchaseCostAmount: string; freightCostAmount: string; directCostAmount: string; marginRate: string; unitMargin: string; crossMonthCostAdjustmentAmount?: string; foreignCurrencyCosts?: Array<{ currency: Currency; amount: string; count: number }>; health: BusinessHealth; contributionMarginAmount: string; cashOccupation: BusinessCashOccupation }
export type FullCycleProjectionRow = { dealId: string; code: string; category: string; productId: string | null; productName: string | null; customerGroupId: string | null; customerGroupName: string | null; ownerAuthUserId: string; currency: Currency; quantityUnit: string; purchaseQuantity: string; saleQuantity: string; revenueAmount: string | null; purchaseCostAmount: string | null; directCostAmount: string; contributionMarginAmount: string | null; marginRate: string | null; health: BusinessHealth | null; coverage: 'complete' | 'partial'; notes: string[]; warnings: string[]; cashOccupation: BusinessCashOccupation }
export type MarginTrendPoint = { date: string; currency: Currency; quantityUnit: string; quantity: string; contributionMarginAmount: string; unitMargin: string }
export type CashTimelinePoint = { date: string; netFlowAmount: string; cumulativePosition: string }
export type CashExcludedComponent = { component: 'purchase_cost' | 'sales_receipt' | 'freight' | 'direct_cost' | 'contract_amount' | 'other_cost' | 'non_cny'; amount: string | null; reason: string }
export type PeakCashComponent = { executionId: string | null; contractAmountItemId?: string; otherCostItemId?: string; freightOrderId?: string; dealId: string | null; component: 'purchase_cost' | 'sales_receipt' | 'contract_amount' | 'other_cost' | 'freight'; date: string; amount: string; direction: 'outflow' | 'inflow'; status: OtherCostItem['status'] | ContractAmountItem['status'] | 'allocated' }
export type EstimatedPeakCashOccupation = { currency: 'CNY'; timezone: 'Asia/Shanghai'; dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting'; coverage: 'complete' | 'partial'; observationStartDate: string | null; observationEndDate: string | null; peakAmount: string; peakDate: string | null; timeline: CashTimelinePoint[]; peakComponents: PeakCashComponent[]; includedComponents: Array<'purchase_cost' | 'sales_receipt' | 'contract_amount' | 'other_cost' | 'freight'>; excludedComponents: CashExcludedComponent[]; warnings: string[] }
export type ReportingContractAmountSummary = { count: number; currency: Currency | 'MIXED'; receivableAdjustmentAmount: string | null; payableAdjustmentAmount: string | null; contributionMarginImpactAmount: string | null; items: ContractAmountItem[] }
export type ContractCashBaseDateSource = 'execution_start' | 'effective_date' | 'none'
export type ContractAnalysisContractRow = {
  contractId: string; dealId: string | null; dealCode: string; dealName?: string | null; tradeType?: string | null; contractNumber: string; direction: 'purchase' | 'sale' | 'other'; contractStructure: 'complete' | 'framework'; status: LegalContract['status']; entryStatus: 'draft' | 'completed';
  customerGroupId: string | null; customerGroupName: string | null; partyId: string | null; productIds: string[]; productName: string | null; category: string; ownerAuthUserId: string;
  currency: Currency | null; quantity: string | null; quantityUnit: string | null; pricingMode: 'unit_price' | 'total_amount'; unitPrice: string | null; totalAmount: string | null;
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | null; taxRate: string | null; priceBasis: 'delivered' | 'ex_works' | null; paymentDays: number | null;
  executionStartDate: string | null; executionEndDate: string | null; effectiveDate: string | null; expiryDate: string | null; signedDate: string | null;
  contractAmount: string | null; cashAmount: string | null; taxExclusiveAmount: string | null; otherCostAmount?: string; cashBaseDate: string | null; cashBaseDateSource: ContractCashBaseDateSource; expectedCashDate: string | null; cashTimingReady: boolean; gaps: string[];
}
export type ContractCashEvent = { sourceType?: 'contract' | 'other_cost' | 'freight'; contractId: string | null; otherCostItemId?: string | null; freightOrderId?: string | null; contractNumber: string; dealId: string | null; dealCode: string; customerGroupId: string | null; customerGroupName: string | null; direction: 'outflow' | 'inflow'; date: string; amount: string; currency: Currency; status: 'effective' | 'draft' | 'estimated' | 'actual' | 'reconciled' | 'allocated' }
export type ContractCurrencyCashSummary = { currency: Currency; peakCashOccupationAmount: string; peakDate: string | null; totalPurchaseOutflowAmount: string; totalSaleInflowAmount: string; netCashFlowAmount: string; observationStartDate: string | null; observationEndDate: string | null; timeline: CashTimelinePoint[]; events: ContractCashEvent[]; includedContractCount: number; excludedContractCount: number; coverage: 'complete' | 'partial' | 'unavailable'; warnings: string[] }
export type ContractCurrencyOverview = { currency: Currency; contractCount: number; purchaseContractCount: number; saleContractCount: number; effectiveContractCount: number; draftContractCount: number; frameworkContractCount: number; gapContractCount: number; estimatedRevenueAmount: string | null; estimatedPurchaseCostAmount: string | null; estimatedOtherCostAmount?: string; estimatedDirectCostAmount: string; estimatedContributionMarginAmount: string | null; estimatedContributionMarginRate: string | null; cash: ContractCurrencyCashSummary; warnings: string[] }
export type ContractDealRow = { dealId: string; code: string; name?: string | null; tradeType?: string | null; category: string; productId: string | null; productName: string | null; customerGroupId: string | null; customerGroupName: string | null; ownerAuthUserId: string; currency: Currency; quantityUnit: string | null; purchaseContractCount: number; saleContractCount: number; purchaseQuantity: string | null; saleQuantity: string | null; revenueAmount: string | null; purchaseCostAmount: string | null; otherCostAmount?: string; directCostAmount: string; contributionMarginAmount: string | null; marginRate: string | null; health: BusinessHealth | null; peakCashOccupationAmount: string | null; peakDate: string | null; cashCoverage: 'complete' | 'partial' | 'unavailable'; coverage: 'complete' | 'partial'; notes: string[]; warnings: string[] }
export type ContractCustomerRow = { customerGroupId: string | null; customerGroupName: string; currency: Currency; dealCount: number; contractCount: number; purchaseContractCount: number; saleContractCount: number; frameworkContractCount: number; gapContractCount: number; estimatedRevenueAmount: string | null; estimatedPurchaseCostAmount: string | null; estimatedOtherCostAmount?: string; estimatedDirectCostAmount: string; estimatedContributionMarginAmount: string | null; estimatedContributionMarginRate: string | null; health: BusinessHealth | null; totalPurchaseOutflowAmount: string; totalSaleInflowAmount: string; peakCashOccupationAmount: string | null; peakDate: string | null; cashCoverage: 'complete' | 'partial' | 'unavailable'; warnings: string[] }
export type ContractTradeTypeRow = { tradeType: string; isUnclassified: boolean; currency: Currency; dealCount: number; contractCount: number; purchaseContractCount: number; saleContractCount: number; estimatedRevenueAmount: string | null; estimatedPurchaseCostAmount: string | null; estimatedOtherCostAmount: string; estimatedDirectCostAmount: string; estimatedContributionMarginAmount: string | null; estimatedContributionMarginRate: string | null; health: BusinessHealth | null; totalPurchaseOutflowAmount: string; totalSaleInflowAmount: string; peakCashOccupationAmount: string | null; peakDate: string | null; cashCoverage: 'complete' | 'partial' | 'unavailable'; warnings: string[] }
export type ContractMonthRow = { month: string; currency: Currency; contractCount: number; purchaseOutflowAmount: string; saleInflowAmount: string; netCashFlowAmount: string; monthPeakCashOccupationAmount: string; monthPeakDate: string | null; estimatedRevenueAmount: string; estimatedPurchaseCostAmount: string; estimatedDirectCostAmount: string; estimatedContributionMarginAmount: string | null; warnings: string[] }
export type ContractAnalysisSummary = { availableMonths: string[]; availableTradeTypes?: string[]; totalContractCount: number; effectiveContractCount: number; draftContractCount: number; frameworkContractCount: number; gapContractCount: number; byCurrency: ContractCurrencyOverview[]; byDeal: ContractDealRow[]; byCustomer: ContractCustomerRow[]; byTradeType?: ContractTradeTypeRow[]; byMonth: ContractMonthRow[]; contracts: ContractAnalysisContractRow[]; unscheduledContracts: ContractAnalysisContractRow[] }
export type ReportingSummary = { scope: 'global' | 'owner'; currency: Currency | 'MIXED'; estimatedRevenueAmount: string | null; estimatedPurchaseCostAmount: string | null; estimatedFreightCostAmount: string | null; estimatedDirectCostAmount: string | null; estimatedContributionMarginAmount: string | null; estimatedContributionMarginRate: string | null; estimatedNetReceivablePosition: string | null; contractAmountSummary: ReportingContractAmountSummary; executionCount: number; generatedAt: string; portfolio: PortfolioHealthRow[]; fullCyclePortfolio: FullCycleProjectionRow[]; contractAnalysis?: ContractAnalysisSummary; marginTrend: MarginTrendPoint[]; estimatedPeakCashOccupation: EstimatedPeakCashOccupation }
export type AuditEvent = { id: string; action: string; actorAuthUserId: string; targetType: string; targetId: string; reason: string; createdAt: string }
export type ApiSettingsStatus = { provider: 'qwen'; configured: boolean; enabled: boolean; baseUrl: string; model: string; timeoutMs: number; source: 'system_settings' | 'environment' | 'none'; updatedAt: string | null; models: Array<{ id: string; label: string; family: string }> }
export type ApiSettingsUpdate = { enabled: boolean; apiKey?: string; baseUrl: string; model: string; timeoutMs: number }
export type ApiSettingsConnection = { ok: true; provider: 'qwen'; model: string; checkedAt: string }
export type DealTermsInput = { taxBasis: 'tax_inclusive' | 'tax_exclusive'; purchasePartyId: string; salePartyId: string; purchaseUnitPrice: string; saleUnitPrice: string; purchaseTaxRate: string; saleTaxRate: string; purchasePriceBasis: 'delivered' | 'ex_works'; salePriceBasis: 'delivered' | 'ex_works'; purchasePaymentDays?: number; salePaymentDays?: number; directCosts?: Array<{ label: string; amount: string }> }
export type ContractCommercialInput = { ownEntityId: string; partyId: string; productIds?: string[]; customerTitleId?: string; currency?: Currency; quantity?: string; quantityUnit?: string; pricingMode?: 'unit_price' | 'total_amount'; unitPrice?: string; totalAmount?: string; taxBasis?: 'tax_inclusive' | 'tax_exclusive'; taxRate?: string; priceBasis?: 'delivered' | 'ex_works'; tradeTerm?: TradeTerm; paymentDays?: number; executionStartDate?: string; executionEndDate?: string }
export type ExecutionBasisInput = { basisNumber: string; sourceType: ExecutionBasis['sourceType']; purpose?: ExecutionBasis['purpose']; targetBasisId?: string; quantity?: string; quantityUnit?: string; validFrom?: string; validTo?: string; currency?: Currency; pricingMode?: 'unit_price' | 'total_amount'; unitPrice?: string; totalAmount?: string; taxBasis?: 'tax_inclusive' | 'tax_exclusive'; taxRate?: string; priceBasis?: 'delivered' | 'ex_works'; paymentDays?: number; priceStartDate?: string; priceEndDate?: string; changeReason?: string; saveAsDraft?: boolean }
export type EvidenceFilePayload = { fileName: string; mimeType: string; base64: string }

export type PaymentReminderSettlement = {
  reminderKey: string
  direction: 'payable' | 'receivable'
  settledAt: string
  settledByAuthUserId: string
  note: string
}

export type MarginCalculationStatus =
  | 'ok'
  | 'pending_price_or_tax'
  | 'missing_mwac_evidence'
  | 'fx_rate_required'
  | 'no_matched_qty'

export type RicherAllocationMatrixChildRow = {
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
  saleCurrency: Currency | null
  purchaseCurrency: Currency | null
  currency: Currency | null
  estimatedRevenueAmount: number | null
  estimatedPurchaseCostAmount: number | null
  estimatedOtherCostAmount: number
  estimatedMarginAmount: number | null
  estimatedMarginRate: number | null
  marginStatus: MarginCalculationStatus
  marginStatusNote: string | null
  costSourceLabel: string
}

export type RicherAllocationMatrixRow = {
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
  currency: Currency | null
  estimatedRevenueAmount: number | null
  estimatedPurchaseCostAmount: number | null
  estimatedOtherCostAmount: number
  estimatedMarginAmount: number | null
  estimatedMarginRate: number | null
  marginStatus: MarginCalculationStatus
  marginStatusNote: string | null
  hasUnallocatedAmountItems: boolean
  children: RicherAllocationMatrixChildRow[]
}

export type RicherAllocationMatrixResult = {
  perspective: 'purchase' | 'sales'
  summary: {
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
    byCurrency: Array<{
      currency: Currency
      estimatedRevenueAmount: number
      estimatedPurchaseCostAmount: number
      estimatedOtherCostAmount: number
      estimatedMarginAmount: number
      estimatedMarginRate: number | null
      pricedRowCount: number
      pendingRowCount: number
    }>
    pendingMarginRowCount: number
    fxBlockedRowCount: number
  }
  rows: RicherAllocationMatrixRow[]
}

export type Bootstrap = { customerTitles?: CustomerTitleReference[]; actor: Actor; capabilities: Capabilities; contractRecognition: { provider: 'qwen'; model: string } | null; currencies: Currency[]; taxBasisRequired: true; profiles: OwnerProfile[]; customerGroups: CustomerGroup[]; businessPortfolios: BusinessPortfolio[]; businessPortfoliosSupported: boolean; reminderSettlements?: PaymentReminderSettlement[]; parties: Party[]; categories: Category[]; ownEntities: OwnEntity[]; products: Product[]; deals: TradeDeal[]; legalContracts: LegalContract[]; contractLinks: ContractLink[]; otherCosts: OtherCostItem[]; executions: Execution[]; freightOrders: FreightOrder[]; settlementPeriods: SettlementPeriod[]; documents: BusinessDocument[]; reporting: ReportingSummary; audit: AuditEvent[] }

export type FolioCatalogRecord = { code?: string | null; id: string; kind: string; availability: 'available' | 'archived'; fields: Record<string, unknown>; version: number }
export type FolioCatalog = { records: FolioCatalogRecord[]; mappings: unknown[] }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = 'ApiError' }
}

export const RICHER_SESSION_EXPIRED_EVENT = 'richer:session-expired'

function notifySessionExpired() {
  window.dispatchEvent(new Event(RICHER_SESSION_EXPIRED_EVENT))
}

export const RICHER_API_ROOT = (import.meta.env.VITE_API_BASE_PATH?.trim() || TRADA_API_BASE_PATHS.richer).replace(/\/$/, '')

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null }
function requiredRecord(value: unknown): Record<string, unknown> { if (!isRecord(value)) throw new ApiError('读取的数据不完整，请刷新后重试。', 502); return value }
function requiredArray<T>(value: unknown): T[] { if (!Array.isArray(value)) throw new ApiError('读取的数据不完整，请刷新后重试。', 502); return value as T[] }
function requiredValue<T>(value: unknown): T { if (value === undefined || value === null) throw new ApiError('读取的数据不完整，请刷新后重试。', 502); return value as T }

const richerTransport = createBrowserTransport({
  apiBasePath: RICHER_API_ROOT,
  pathMode: 'relative',
  defaultErrorMessage: '请求失败，请稍后重试。',
  sanitizeErrorMessages: true,
  onSessionExpired: notifySessionExpired,
  onErrorResponse: ({ response, message }) => new ApiError(message, response.status),
})

const folioNoticeTransport = createBrowserTransport({
  apiBasePath: TRADA_API_BASE_PATHS.folio,
  pathMode: 'relative',
  defaultErrorMessage: '请求失败，请稍后重试。',
  sanitizeErrorMessages: true,
  onSessionExpired: notifySessionExpired,
  onErrorResponse: ({ response, message }) => new ApiError(message, response.status),
})

export function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  return richerTransport.requestJson<T>(path, init)
}

export function requestBlob(path: string, init: RequestInit = {}, fallbackMessage = '文件加载失败'): Promise<Blob> {
  return richerTransport.requestBlob(path, init, fallbackMessage)
}

function conditionalGet<T>(
  path: string,
  cache: SessionSwrCache<T>,
  options: {
    signal?: AbortSignal
    transform?: (raw: unknown) => T
    resolveAuthUserId?: (data: T) => string | null | undefined
  } = {},
): Promise<T> {
  return requestConditionalJson<T>({
    url: richerTransport.apiUrl(path),
    cache,
    signal: options.signal,
    defaultErrorMessage: '请求失败，请稍后重试。',
    sanitizeErrorMessages: true,
    onSessionExpired: notifySessionExpired,
    onErrorResponse: ({ response, message }) => new ApiError(message, response.status),
    transform: options.transform,
    resolveAuthUserId: options.resolveAuthUserId,
  })
}

/** Richer owns session handling while Folio owns the shared deletion-notice feed. */
export function folioNoticeRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  return folioNoticeTransport.requestJson<T>(path, init)
}

function key(): string { return globalThis.crypto?.randomUUID?.() ?? `richer-${Date.now()}-${Math.random().toString(36).slice(2)}` }
function idempotent(body: Record<string, unknown>, idempotencyKey = key()) { return { body: JSON.stringify({ ...body, idempotencyKey }), headers: { 'Idempotency-Key': idempotencyKey } } }

function unwrap<T>(payload: unknown, field: string): T { return requiredValue<T>(requiredRecord(payload)[field]) }
function listEnvelope<T>(payload: unknown, field: string): T[] { return requiredArray<T>(unwrap(payload, field)) }

export const MAX_RICHER_DOCUMENT_BYTES = 10 * 1024 * 1024

export async function fileToBase64(file: File, maxBytes = MAX_RICHER_DOCUMENT_BYTES) {
  if (file.size === 0) throw new ApiError('文件不能为空', 400)
  if (file.size > maxBytes) throw new ApiError(`文件不能超过 ${maxBytes / (1024 * 1024)} MB`, 400)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)))
  }
  return btoa(chunks.join(''))
}

export const richerApi = {
  async bootstrap(callerSignal?: AbortSignal): Promise<Bootstrap> {
    callerSignal?.throwIfAborted()
    const controller = new AbortController()
    const signal = controller.signal
    const abort = () => controller.abort()
    callerSignal?.addEventListener('abort', abort, { once: true })
    try {
      const raw = await conditionalGet<Record<string, unknown>>('/bootstrap', richerRawBootstrapCache, {
        signal,
        transform: (payload) => requiredRecord(payload),
        resolveAuthUserId: (payload) => {
          const actorValue = payload.actor
          return isRecord(actorValue) && typeof actorValue.authUserId === 'string' ? actorValue.authUserId : undefined
        },
      })
      signal.throwIfAborted()
      const actor = requiredValue<Actor>(raw.actor)
      const capabilities = requiredValue<Capabilities>(raw.capabilities)
      const contractRecognitionRaw = raw.contractRecognition == null ? null : requiredRecord(raw.contractRecognition)
      const contractRecognition = contractRecognitionRaw
        ? { provider: requiredValue<'qwen'>(contractRecognitionRaw.provider), model: requiredValue<string>(contractRecognitionRaw.model) }
        : null
      const [profiles, customerGroups, businessPortfolios, parties, categories, ownEntities, products, deals, legalContracts, contractLinks, otherCosts, executions, freightOrders, settlementPeriods, documents, reporting, audit] = await Promise.all([
        capabilities.assignDealOwners ? this.profiles(signal) : Promise.resolve([]), this.customerGroups(signal), Array.isArray(raw.businessPortfolios) ? Promise.resolve(raw.businessPortfolios as BusinessPortfolio[]) : this.businessPortfolios(signal).catch(error => { if (signal.aborted || error instanceof ApiError && error.status === 401) throw error; return [] }), this.parties(signal), this.categories(signal), this.ownEntities(signal), this.products(signal), this.deals(signal), this.legalContracts(signal), this.contractLinks(signal), this.otherCosts(signal), this.executions(signal), this.freightOrders(signal), this.settlementPeriods(signal), this.documents(signal), this.reporting({}, signal),
        capabilities.viewAudit ? this.audit(signal) : Promise.resolve([]),
      ])
      signal.throwIfAborted()
      const reminderSettlements = Array.isArray(raw.reminderSettlements) ? (raw.reminderSettlements as PaymentReminderSettlement[]) : []
      return { actor, capabilities: { ...capabilities, createBusinessPortfolios: capabilities.createBusinessPortfolios ?? false, manageBusinessPortfolios: capabilities.manageBusinessPortfolios ?? false }, contractRecognition, currencies: requiredArray<Currency>(raw.currencies), taxBasisRequired: requiredValue<true>(raw.taxBasisRequired), profiles, customerGroups, businessPortfolios, businessPortfoliosSupported: Array.isArray(raw.businessPortfolios), reminderSettlements, parties, categories, ownEntities, products, deals, legalContracts, contractLinks, otherCosts, executions, freightOrders, settlementPeriods, documents, reporting, audit }
    } catch (error) {
      controller.abort()
      throw error
    } finally {
      callerSignal?.removeEventListener('abort', abort)
    }
  },
  profiles: async (signal?: AbortSignal) => conditionalGet<OwnerProfile[]>('/profiles', richerProfilesCache, { signal, transform: (raw) => listEnvelope<OwnerProfile>(raw, 'profiles') }),
  folioCatalog: async (sourceTable: 'customer_groups' | 'own_entities' | 'parties' | 'products') => request<FolioCatalog>(`/folio-catalog?${new URLSearchParams({ sourceTable })}`),
  createFolioBinding: async (payload: { sourceTable: 'customer_groups' | 'own_entities' | 'parties' | 'products'; folioRecordId: string; folioSkuRecordId?: string; configuration: Record<string, unknown> }) => request<{ sourceTable: string; sourceId: string; status: 'active' }>('/folio-bindings', { method: 'POST', body: JSON.stringify(payload) }),
  ensureFolioRecord: async (payload: { resource: 'customer_groups' | 'own_entities' | 'parties' | 'products'; folioRecordId: string; recordVersion: number }) =>
    request<{ app: string; resource: string; sourceTable: string; sourceRecordId: string; folioRecordId: string; recordVersion: number; state: 'active'; businessReady?: boolean; missingFields?: string[] }>('/folio-intake/ensure', { method: 'POST', body: JSON.stringify(payload) }),
  parties: async (signal?: AbortSignal) => conditionalGet<Party[]>('/parties', richerPartiesCache, { signal, transform: (raw) => listEnvelope<Party>(raw, 'parties') }),
  customerGroups: async (signal?: AbortSignal) => conditionalGet<CustomerGroup[]>('/customer-groups', richerCustomerGroupsCache, { signal, transform: (raw) => listEnvelope<CustomerGroup>(raw, 'customerGroups') }),
  businessPortfolios: async (signal?: AbortSignal) => conditionalGet<BusinessPortfolio[]>('/business-portfolios', richerBusinessPortfoliosCache, { signal, transform: (raw) => listEnvelope<BusinessPortfolio>(raw, 'businessPortfolios') }),
  customerTitleReferences: async (signal?: AbortSignal) => conditionalGet<CustomerTitleReference[]>('/customer-titles', richerCustomerTitlesCache, { signal, transform: (raw) => listEnvelope<CustomerTitleReference>(raw, 'customerTitles') }),
  deleteCustomerTitle: async (id: string) => request<void>(`/customer-titles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteBusinessPortfolio: async (id: string) => request<void>(`/business-portfolios/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createBusinessPortfolio: async (payload: { customerGroupId: string; name: string }) => unwrap<BusinessPortfolio>(await request<unknown>('/business-portfolios', { method: 'POST', body: JSON.stringify(payload) }), 'businessPortfolio'),
  updateBusinessPortfolio: async (id: string, payload: { name: string; status: BusinessPortfolio['status'] }) => unwrap<BusinessPortfolio>(await request<unknown>(`/business-portfolios/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }), 'businessPortfolio'),
  updateCustomerGroupBusinessSettings: async (id: string, payload: { status: CustomerGroup['status'] }) => unwrap<CustomerGroup>(await request<unknown>(`/customer-groups/${encodeURIComponent(id)}/business-settings`, { method: 'PATCH', body: JSON.stringify(payload) }), 'customerGroup'),
  categories: async (signal?: AbortSignal) => conditionalGet<Category[]>('/categories', richerCategoriesCache, { signal, transform: (raw) => listEnvelope<Category>(raw, 'categories') }),
  createCategory: async (name: string) => unwrap<Category>(await request<unknown>('/categories', { method: 'POST', body: JSON.stringify({ name }) }), 'category'),
  updateCategory: async (id: string, payload: { name: string; status: Category['status'] }) => unwrap<Category>(await request<unknown>(`/categories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }), 'category'),
  deleteCategory: async (id: string) => request<void>(`/categories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  ownEntities: async (signal?: AbortSignal) => conditionalGet<OwnEntity[]>('/own-entities', richerOwnEntitiesCache, { signal, transform: (raw) => listEnvelope<OwnEntity>(raw, 'ownEntities') }),
  updateOwnEntityBusinessSettings: async (id: string, payload: { status: OwnEntity['status'] }) => unwrap<OwnEntity>(await request<unknown>(`/own-entities/${encodeURIComponent(id)}/business-settings`, { method: 'PATCH', body: JSON.stringify(payload) }), 'ownEntity'),
  products: async (signal?: AbortSignal) => conditionalGet<Product[]>('/products', richerProductsCache, { signal, transform: (raw) => listEnvelope<Product>(raw, 'products') }),
  updateProductBusinessSettings: async (id: string, payload: { categoryId: string; status: Product['status'] }) => unwrap<Product>(await request<unknown>(`/products/${encodeURIComponent(id)}/business-settings`, { method: 'PATCH', body: JSON.stringify(payload) }), 'product'),
  updatePartyBusinessSettings: async (id: string, payload: { roles: PartyRole[]; customerGroupId?: string | null; contactName?: string | null; contactPhone?: string | null; status: Party['status'] }) => unwrap<Party>(await request<unknown>(`/parties/${encodeURIComponent(id)}/business-settings`, { method: 'PATCH', body: JSON.stringify(payload) }), 'party'),
  deals: async (signal?: AbortSignal) => conditionalGet<TradeDeal[]>('/trade-deals', richerDealsCache, { signal, transform: (raw) => listEnvelope<TradeDeal>(raw, 'tradeDeals') }),
  createDeal: async (payload: { customerGroupId: string; name?: string; tradeType?: string | null; contractIds?: string[]; businessPortfolioId?: string; productId?: string; ownerAuthUserId?: string }) => unwrap<TradeDeal>(await request<unknown>('/trade-deals', { method: 'POST', body: JSON.stringify(payload) }), 'tradeDeal'),
  updateDeal: async (id: string, payload: { customerGroupId?: string; name?: string; tradeType?: string | null; contractIds?: string[]; businessPortfolioId?: string; productId?: string; ownerAuthUserId?: string }) => unwrap<TradeDeal>(await request<unknown>(`/trade-deals/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }), 'tradeDeal'),
  archiveDeal: async (id: string) => unwrap<TradeDeal>(await request<unknown>(`/trade-deals/${encodeURIComponent(id)}/archive`, { method: 'POST' }), 'tradeDeal'),
  deleteDeal: async (id: string) => request<void>(`/trade-deals/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  legalContracts: async (signal?: AbortSignal) => conditionalGet<LegalContract[]>('/legal-contracts', richerLegalContractsCache, { signal, transform: (raw) => listEnvelope<LegalContract>(raw, 'legalContracts') }),
  assignLegalContractDeal: async (id: string, dealId: string | null) => unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(id)}/deal`, { method: 'PATCH', body: JSON.stringify({ dealId }) }), 'legalContract'),
  contractLinks: async (signal?: AbortSignal) => conditionalGet<ContractLink[]>('/contract-links', richerContractLinksCache, { signal, transform: (raw) => listEnvelope<ContractLink>(raw, 'contractLinks') }),
  createContractLink: async (payload: { purchaseContractId: string; saleContractId: string }) => unwrap<ContractLink>(await request<unknown>('/contract-links', { method: 'POST', body: JSON.stringify(payload) }), 'contractLink'),
  deleteContractLink: async (id: string) => request<void>(`/contract-links/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  otherCosts: async (signal?: AbortSignal) => conditionalGet<OtherCostItem[]>('/other-costs', richerOtherCostsCache, { signal, transform: (raw) => listEnvelope<OtherCostItem>(raw, 'otherCosts') }),
  createOtherCost: async (contractLinkId: string, payload: { costType: OtherCostType; label: string; currency: Currency; entryType: 'estimate' | 'actual'; amount: string; occurredOn: string; periodStart?: string; periodEnd?: string; expectedPaymentDate?: string; notes?: string } & Partial<EvidenceFilePayload>, idempotencyKey?: string) => unwrap<OtherCostItem>(await request<unknown>(`/contract-links/${encodeURIComponent(contractLinkId)}/other-costs`, { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'otherCost'),
  createDealOtherCost: async (dealId: string, payload: { costType: OtherCostType; label: string; currency: Currency; entryType: 'estimate' | 'actual'; amount: string; occurredOn: string; periodStart?: string; periodEnd?: string; expectedPaymentDate?: string; notes?: string } & Partial<EvidenceFilePayload>, idempotencyKey?: string) => unwrap<OtherCostItem>(await request<unknown>(`/trade-deals/${encodeURIComponent(dealId)}/other-costs`, { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'otherCost'),
  createContractOtherCost: async (contractId: string, payload: { costType: OtherCostType; label: string; currency: Currency; entryType: 'estimate' | 'actual'; amount: string; occurredOn: string; periodStart?: string; periodEnd?: string; expectedPaymentDate?: string; notes?: string } & Partial<EvidenceFilePayload>, idempotencyKey?: string) => unwrap<OtherCostItem>(await request<unknown>(`/legal-contracts/${encodeURIComponent(contractId)}/other-costs`, { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'otherCost'),
  reconcileOtherCost: async (id: string, payload: { actualAmount: string; occurredOn: string; expectedPaymentDate?: string; notes?: string } & EvidenceFilePayload, idempotencyKey?: string) => unwrap<OtherCostItem>(await request<unknown>(`/other-costs/${encodeURIComponent(id)}/reconcile`, { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'otherCost'),
  findContractByFileSha256: async (sha256: string) => unwrap<DuplicateContractLookupResult>(await request<unknown>(`/legal-contracts/by-sha256/${encodeURIComponent(sha256)}`), 'duplicate'),
  upsertContractLines: async (contractId: string, payload: { mode?: 'replace' | 'quote_update'; lines: ContractLineInput[]; documentKind?: 'quotation' | 'addendum' | 'main_contract' | 'supporting' } & Partial<EvidenceFilePayload>) => unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(contractId)}/lines`, { method: 'PUT', body: JSON.stringify(payload) }), 'legalContract'),
  recognizeContract: async (payload: { dealId?: string; direction: 'purchase' | 'sale'; documentType: RecognitionDocumentType; contractText?: string; file?: File; draftId?: string; attachmentId?: string }, signal?: AbortSignal) => {
    const inferredMimeType = payload.file?.type || (payload.file?.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : payload.file?.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg')
    const dealPart = payload.dealId ? { dealId: payload.dealId } : {}
    const body = payload.draftId && payload.attachmentId
      ? { ...dealPart, direction: payload.direction, documentType: payload.documentType, draftId: payload.draftId, attachmentId: payload.attachmentId }
      : payload.file
      ? { ...dealPart, direction: payload.direction, documentType: payload.documentType, fileName: payload.file.name, mimeType: inferredMimeType, base64: await fileToBase64(payload.file, 10 * 1024 * 1024) }
      : { ...dealPart, direction: payload.direction, documentType: payload.documentType, contractText: payload.contractText }
    return unwrap<ContractRecognition>(await request<unknown>('/contract-recognitions', { method: 'POST', body: JSON.stringify(body), signal }), 'recognition')
  },
  folioContracts: async (direction?: 'purchase' | 'sale') =>
    listEnvelope<FolioContractOption>(
      await request<unknown>(direction ? `/folio-contracts?direction=${encodeURIComponent(direction)}` : '/folio-contracts'),
      'contracts',
    ),
  nextFolioContractCode: async (signal?: AbortSignal) =>
    request<{ nextCode: string; nextSequence: number }>('/folio-contracts/next-code', { signal }),
  createLegalContract: async (payload: ContractCommercialInput & { dealId?: string | null; direction: 'purchase' | 'sale'; contractStructure?: LegalContract['contractStructure']; documentNature?: ContractDocumentNature; title?: string; contractNumber: string; lines?: ContractLineInput[]; folioContractId?: string; signedDate?: string; effectiveDate?: string; expiryDate?: string }) => unwrap<LegalContract>(await request<unknown>('/legal-contracts', { method: 'POST', body: JSON.stringify(payload) }), 'legalContract'),
  updateDraftLegalContract: async (id: string, payload: ContractCommercialInput & { dealId?: string | null; documentNature?: ContractDocumentNature; title?: string; contractNumber: string; lines?: ContractLineInput[]; signedDate?: string; effectiveDate?: string; expiryDate?: string }) => unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }), 'legalContract'),
  reviseLegalContract: async (id: string, payload: Partial<ContractCommercialInput> & { amendmentType: Exclude<ContractAmendmentType, 'initial'>; changeReason: string; contractNumber: string; signedDate?: string; effectiveDate?: string; expiryDate?: string; fileName?: string; mimeType?: string; base64?: string; documentKind?: 'main_contract' | 'quotation' | 'addendum' }) => unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(id)}/revisions`, { method: 'POST', body: JSON.stringify(payload) }), 'legalContract'),
  activateLegalContract: async (id: string) => unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(id)}/activate`, { method: 'POST' }), 'legalContract'),
  deactivateLegalContract: async (id: string) => unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(id)}/deactivate`, { method: 'POST' }), 'legalContract'),
  createExecutionBasis: async (contractId: string, payload: ExecutionBasisInput & EvidenceFilePayload) => unwrap<ExecutionBasis>(await request<unknown>(`/legal-contracts/${encodeURIComponent(contractId)}/execution-bases`, { method: 'POST', body: JSON.stringify(payload) }), 'executionBasis'),
  updateExecutionBasis: async (basisId: string, payload: ExecutionBasisInput & Partial<EvidenceFilePayload>) => unwrap<ExecutionBasis>(await request<unknown>(`/execution-bases/${encodeURIComponent(basisId)}`, { method: 'PATCH', body: JSON.stringify(payload) }), 'executionBasis'),
  createContractLegalEvent: async (contractId: string, payload: { eventType: ContractLegalEvent['eventType']; lastExecutableDate: string; reason: string } & EvidenceFilePayload) => unwrap<ContractLegalEvent>(await request<unknown>(`/legal-contracts/${encodeURIComponent(contractId)}/legal-events`, { method: 'POST', body: JSON.stringify(payload) }), 'legalEvent'),
  createContractAmountItem: async (contractId: string, payload: { legalEventId?: string; executionId?: string; settlementPeriodId?: string; amountType: ContractAmountItem['amountType']; financialEffect: ContractAmountItem['financialEffect']; amount: string; currency: Currency; occurredOn: string; expectedPaymentDate?: string; status: ContractAmountItem['status']; reason: string; notes?: string } & Partial<EvidenceFilePayload>) => unwrap<ContractAmountItem>(await request<unknown>(`/legal-contracts/${encodeURIComponent(contractId)}/amount-items`, { method: 'POST', body: JSON.stringify(payload) }), 'amountItem'),
  deleteLegalContract: async (id: string) => request<void>(`/legal-contracts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  executions: async (signal?: AbortSignal) => conditionalGet<Execution[]>('/executions', richerExecutionsCache, { signal, transform: (raw) => listEnvelope<Execution>(raw, 'executions') }),
  createExecution: async (payload: { dealId: string; purchaseContractId?: string; saleContractId?: string; purchaseExecutionBasisId?: string; saleExecutionBasisId?: string; executionDate: string; quantity: string; reference?: string }, idempotencyKey?: string) => unwrap<Execution>(await request<unknown>('/executions', { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'execution'),
  freightOrders: async (signal?: AbortSignal) => conditionalGet<FreightOrder[]>('/freight-orders', richerFreightOrdersCache, { signal, transform: (raw) => listEnvelope<FreightOrder>(raw, 'freightOrders') }),
  createFreightOrder: async (payload: { carrierPartyId: string; reference: string; amount: string; currency?: Currency; expectedPaymentDate?: string | null; borneBy?: 'company' | 'supplier' | 'customer'; executionIds: string[] }, idempotencyKey?: string) => unwrap<FreightOrder>(await request<unknown>('/freight-orders', { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'freightOrder'),
  updateContractQuotaDeductionBasis: async (contractId: string, quotaDeductionBasis: QuotaDeductionBasis) =>
    unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(contractId)}/quota-deduction-basis`, { method: 'PATCH', body: JSON.stringify({ quotaDeductionBasis }) }), 'legalContract'),
  fulfillmentOverview: async (signal?: AbortSignal) =>
    conditionalGet<RicherFulfillmentOverview>('/fulfillment/overview', richerFulfillmentOverviewCache, { signal, transform: (raw) => unwrap<RicherFulfillmentOverview>(raw, 'overview') }),
  syncFulfillments: async (payload: { folioContractId?: string; vehicleGroupId?: string } = {}) =>
    unwrap<SyncPactaFulfillmentsResult>(await request<unknown>('/fulfillment/sync', { method: 'POST', body: JSON.stringify(payload) }), 'result'),
  allocateVehicleGroupFreight: async (
    vehicleGroupId: string,
    payload: {
      carrierPartyId: string
      reference: string
      grossVehicleAmount: string
      currency?: Currency
      borneBy?: 'company' | 'supplier' | 'customer'
      allocationBasis?: FreightAllocationBasis
      expectedPaymentDate?: string | null
      includeExternalSharedTonnage?: boolean
      externalSharedTonnageOverride?: string | null
      externalTonnageNote?: string | null
      recalculateExisting?: boolean
    },
    idempotencyKey?: string,
  ) =>
    unwrap<FreightOrder>(await request<unknown>(`/fulfillment/vehicle-groups/${encodeURIComponent(vehicleGroupId)}/freight`, { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'freightOrder'),
  resolveExecutionVariance: async (
    executionId: string,
    payload: {
      contractId: string
      amountType?: ContractAmountItem['amountType']
      financialEffect: ContractAmountItem['financialEffect']
      amount: string
      currency: Currency
      occurredOn: string
      expectedPaymentDate?: string | null
      status: ContractAmountItem['status']
      reason: string
      notes?: string
    } & Partial<EvidenceFilePayload>,
  ) =>
    request<{ amountItem: ContractAmountItem; execution: Execution }>(`/fulfillment/executions/${encodeURIComponent(executionId)}/resolve-variance`, { method: 'POST', body: JSON.stringify(payload) }),
  settlementPeriods: async (signal?: AbortSignal) => conditionalGet<SettlementPeriod[]>('/settlement-periods', richerSettlementPeriodsCache, { signal, transform: (raw) => listEnvelope<SettlementPeriod>(raw, 'settlementPeriods') }),
  createSettlementPeriod: async (payload: { dealId: string; contractId: string; direction: 'receivable' | 'payable'; periodStart: string; periodEnd: string }) => unwrap<SettlementPeriod>(await request<unknown>('/settlement-periods', { method: 'POST', body: JSON.stringify(payload) }), 'settlementPeriod'),
  markSettlementUnderReview: async (periodId: string) => unwrap<SettlementPeriod>(await request<unknown>(`/settlement-periods/${encodeURIComponent(periodId)}/review`, { method: 'POST' }), 'settlementPeriod'),
  confirmSettlement: async (periodId: string, lines: Array<{ executionId: string; confirmedAmount: string }>, idempotencyKey?: string) => unwrap<SettlementPeriod>(await request<unknown>(`/settlement-periods/${encodeURIComponent(periodId)}/confirm`, { method: 'POST', ...idempotent({ lines }, idempotencyKey) }), 'settlementPeriod'),
  reopenSettlement: async (periodId: string, reason: string) => unwrap<SettlementPeriod>(await request<unknown>(`/settlement-periods/${encodeURIComponent(periodId)}/reopen`, { method: 'POST', body: JSON.stringify({ reason }) }), 'settlementPeriod'),
  addAdjustment: async (periodId: string, payload: { executionId: string; amount: string; reason: string }) => unwrap<SettlementPeriod>(await request<unknown>(`/settlement-periods/${encodeURIComponent(periodId)}/adjustments`, { method: 'POST', body: JSON.stringify(payload) }), 'settlementPeriod'),
  documents: async (signal?: AbortSignal) => conditionalGet<BusinessDocument[]>('/documents', richerDocumentsCache, { signal, transform: (raw) => listEnvelope<BusinessDocument>(raw, 'documents') }),
  uploadDocument: async (payload: { fileName: string; mimeType: string; base64: string; linkedType: LinkedType; linkedId: string; documentKind?: DocumentKind; replacesDocumentId?: string; changeReason?: string }) => unwrap<BusinessDocument>(await request<unknown>('/documents', { method: 'POST', body: JSON.stringify(payload) }), 'document'),
  downloadDocument: (id: string) => richerTransport.requestBlob(
    `/documents/${encodeURIComponent(id)}/download`,
    undefined,
    '文件下载失败',
  ),
  reporting: async (filters: { customerGroupId?: string; customerPartyId?: string; productId?: string; tradeType?: string; month?: string } = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams()
    if (filters.customerGroupId) params.set('customerGroupId', filters.customerGroupId)
    if (filters.customerPartyId) params.set('customerPartyId', filters.customerPartyId)
    if (filters.productId) params.set('productId', filters.productId)
    if (filters.tradeType) params.set('tradeType', filters.tradeType)
    if (filters.month) params.set('month', filters.month)
    const query = params.size ? `?${params}` : ''
    if (!query) {
      return conditionalGet<ReportingSummary>('/reporting/summary', richerReportingSummaryDefaultCache, {
        signal,
        transform: (raw) => unwrap<ReportingSummary>(raw, 'summary'),
      })
    }
    return unwrap<ReportingSummary>(await request<unknown>(`/reporting/summary${query}`, { signal }), 'summary')
  },
  rebuildReporting: async () => unwrap<ReportingSummary>(await request<unknown>('/reporting/rebuild', { method: 'POST' }), 'summary'),
  getAllocationMatrix: async (
    params: { perspective: 'purchase' | 'sales'; query?: string; productId?: string; warehouseId?: string },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams({ perspective: params.perspective })
    if (params.query?.trim()) qs.set('query', params.query.trim())
    if (params.productId) qs.set('productId', params.productId)
    if (params.warehouseId) qs.set('warehouseId', params.warehouseId)
    return request<RicherAllocationMatrixResult>(`/allocation-matrix?${qs.toString()}`, { signal })
  },
  settleFinanceReminder: async (payload: { reminderKey: string; direction: 'payable' | 'receivable'; note?: string }) =>
    unwrap<PaymentReminderSettlement>(await request<unknown>('/finance-reminders/settle', { method: 'POST', body: JSON.stringify(payload) }), 'settlement'),
  unsettleFinanceReminder: async (reminderKey: string) =>
    request<void>('/finance-reminders/unsettle', { method: 'POST', body: JSON.stringify({ reminderKey }) }),
  apiSettings: async () => unwrap<ApiSettingsStatus>(await request<unknown>('/settings/api'), 'apiSettings'),
  updateQwenSettings: async (payload: ApiSettingsUpdate) => unwrap<ApiSettingsStatus>(await request<unknown>('/settings/api/qwen', { method: 'PATCH', body: JSON.stringify(payload) }), 'apiSettings'),
  testQwenSettings: async (payload: ApiSettingsUpdate) => unwrap<ApiSettingsConnection>(await request<unknown>('/settings/api/qwen/test', { method: 'POST', body: JSON.stringify(payload) }), 'connection'),
  audit: async (signal?: AbortSignal) => conditionalGet<AuditEvent[]>('/audit', richerAuditCache, { signal, transform: (raw) => listEnvelope<AuditEvent>(raw, 'auditEvents') }),
  refreshPassAuthSession: (signal: AbortSignal) => sharedRefreshPassAuthSession({
    signal,
    onExpired: notifySessionExpired,
    throwOnError: true,
    errorMessage: '登录状态刷新失败。',
    createError: (message, status) => new ApiError(message, status),
  }),
  logout: () => sharedRevokePassAuthSession({
    fallbackMessage: '退出登录失败',
    createError: (message, status) => new ApiError(message, status),
    formatMessage: (raw, fallback) => requestMessage(raw, fallback),
  }),
}
