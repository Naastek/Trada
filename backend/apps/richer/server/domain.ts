import type { PriceBasis, ProfitSnapshot, TaxBasis } from './profit.js'
import type { RicherRole } from './profile.js'

export type RicherActor = {
  authUserId: string
  username: string
  displayName: string
  role: RicherRole
  isPlatformAdmin: boolean
}

export type PartyRole = 'customer' | 'supplier' | 'carrier'
export type Currency = 'CNY' | 'USD' | 'HKD' | 'EUR'
export type Category = { id: string; name: string; status: 'active' | 'inactive' }
export type OwnEntity = { id: string; name: string; shortName: string | null; taxId: string | null; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type Product = { id: string; code: string; name: string; categoryId: string; specification: string | null; unit: string; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type CustomerGroup = { id: string; name: string; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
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
  productId: string | null
  productName: string | null
  category: string
  customerGroupId: string | null
  customerGroupName: string | null
  customerPartyId: string | null
  customerName: string | null
  ownerAuthUserId: string
  committedQuantity: string | null
  executionStartDate: string | null
  executionEndDate: string | null
  currency: Currency | null
  status: 'draft' | 'active' | 'closed'
  currentTermsVersion: number
  terms: DealTerms[]
  createdAt: string
  updatedAt: string
}

export type LegalContract = {
  id: string
  dealId: string
  direction: 'purchase' | 'sale'
  contractStructure: 'complete' | 'framework'
  ownEntityId: string | null
  partyId: string
  customerTitleId: string | null
  contractNumber: string
  currency: Currency | null
  quantity: string | null
  quantityUnit: string | null
  pricingMode: 'unit_price' | 'total_amount'
  unitPrice: string | null
  totalAmount: string | null
  taxBasis: TaxBasis | null
  taxRate: string | null
  priceBasis: PriceBasis | null
  paymentDays: number | null
  executionStartDate: string | null
  executionEndDate: string | null
  directCosts: DirectCost[]
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  status: 'draft' | 'effective' | 'terminated' | 'expired' | 'archived'
  currentRevision: number
  updatedAt: string
  revisions: LegalContractRevision[]
  createdAt: string
}

export type ContractAmendmentType = 'initial' | 'administrative' | 'content_update' | 'renewal' | 'termination'
export type LegalContractRevision = {
  id: string
  contractId: string
  revisionNumber: number
  amendmentType: ContractAmendmentType
  changeReason: string
  contractNumber: string
  ownEntityId: string | null
  partyId: string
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
}

export type ContractLink = {
  id: string
  dealId: string
  purchaseContractId: string
  saleContractId: string
  createdByAuthUserId: string
  createdAt: string
}

export type Execution = {
  id: string
  dealId: string
  termsVersion: number | null
  purchaseContractId: string | null
  saleContractId: string | null
  purchaseContractRevisionId: string | null
  saleContractRevisionId: string | null
  executionDate: string
  quantity: string
  reference: string
  status: 'posted'
  createdByAuthUserId: string
  createdAt: string
  profitSnapshot: ProfitSnapshot
}

export type FreightAllocation = { id: string; executionId: string; amount: string; basis: 'quantity' }
export type FreightOrder = {
  id: string
  carrierPartyId: string
  reference: string
  amount: string
  borneBy: 'company' | 'supplier' | 'customer'
  allocations: FreightAllocation[]
  status: 'allocated'
  createdAt: string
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
  dealId: string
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
  documentKind: 'main_contract' | 'addendum' | 'supporting' | 'reconciliation_statement'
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
  executionCount: number
  portfolio: PortfolioHealthRow[]
  fullCyclePortfolio: FullCycleProjectionRow[]
  marginTrend: MarginTrendPoint[]
  estimatedPeakCashOccupation: EstimatedPeakCashOccupation
  generatedAt: string
}

export type ReportingFilters = {
  customerGroupId?: string
  customerPartyId?: string
  productId?: string
  month?: string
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
  warnings: string[]
  cashOccupation: BusinessCashOccupation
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
  component: 'purchase_cost' | 'sales_receipt' | 'freight' | 'direct_cost' | 'special_compensation' | 'non_cny'
  amount: string | null
  reason: string
}

export type CashPeakComponent = {
  executionId: string
  dealId: string
  component: 'purchase_cost' | 'sales_receipt'
  date: string
  amount: string
  direction: 'outflow' | 'inflow'
  status: 'estimated'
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
  includedComponents: Array<'purchase_cost' | 'sales_receipt'>
  excludedComponents: CashExcludedComponent[]
  warnings: string[]
}

export function canManageMasterData(actor: RicherActor) { return actor.role === 'admin' || actor.role === 'finance' }
export function canSettle(actor: RicherActor) { return actor.role === 'admin' || actor.role === 'finance' }
export function isGlobalReader(actor: RicherActor) { return actor.role === 'admin' || actor.role === 'finance' }
