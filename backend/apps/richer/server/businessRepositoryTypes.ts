import type {
  BusinessPortfolio,
  Category,
  Currency,
  AuditEvent,
  ContractAmendmentType,
  ContractAmountEffect,
  ContractAmountItem,
  ContractAmountStatus,
  ContractAmountType,
  ContractDocumentNature,
  ContractLegalEvent,
  ContractLegalEventType,
  ContractLink,
  ContributionFilters,
  ContributionReport,
  CreateVerifiedProfitDeclarationInput,
  CustomerGroup,
  CustomerTitle,
  Execution,
  ExecutionBasis,
  ExecutionBasisPurpose,
  ExecutionBasisSourceType,
  FolioReferenceSnapshot,
  FreightAllocationBasis,
  FreightOrder,
  LegalContract,
  OtherCostItem,
  OtherCostType,
  OwnEntity,
  Party,
  PartyRole,
  Product,
  QuotaDeductionBasis,
  ReportingFilters,
  ReportingSummary,
  RicherActor,
  RicherDocument,
  RicherFulfillmentOverview,
  SettlementDirection,
  SettlementPeriod,
  SyncPactaFulfillmentsResult,
  TradeDeal,
  TradeTerm,
  VerifiedProfitDeclaration,
  VerifiedProfitReview,
} from './domain.js'
import type { PriceBasis, TaxBasis } from './profit.js'

export type CreatePartyInput = { name: string; taxId?: string; customerGroupId?: string; roles: PartyRole[]; contactName?: string; contactPhone?: string }
export type UpdatePartyInput = CreatePartyInput & { status: Party['status'] }
export type CustomerGroupInput = { name: string; status?: CustomerGroup['status'] }
export type BusinessPortfolioInput = { customerGroupId: string; name: string }
export type UpdateBusinessPortfolioInput = { name: string; status: BusinessPortfolio['status'] }
export type CustomerTitleInput = { customerPartyId: string; name: string; taxId?: string; status?: CustomerTitle['status'] }
export type OwnEntityInput = { name: string; shortName?: string; taxId?: string; status?: OwnEntity['status'] }
export type CreateProductInput = { name: string; categoryId: string; specification?: string }
export type UpdateProductInput = CreateProductInput & { status: Product['status'] }
export type CreateTradeDealInput = {
  name?: string
  tradeType?: string | null
  contractIds?: string[]
  productId?: string
  businessPortfolioId?: string
  customerGroupId?: string
  customerPartyId?: string
  ownerAuthUserId?: string
  /** Server-resolved Folio evidence; public request parsers never accept it. */
  folioReferences?: FolioReferenceSnapshot[]
}
export type UpdateTradeDealInput = {
  name?: string
  tradeType?: string | null
  contractIds?: string[]
  businessPortfolioId?: string
  customerGroupId?: string
  customerPartyId?: string
  productId?: string
  ownerAuthUserId?: string
  folioReferences?: FolioReferenceSnapshot[]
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
  taxBasis?: TaxBasis | null
  tradeTerm?: TradeTerm | null
  priceBasis?: PriceBasis | null
  paymentDays?: number | null
  validFrom?: string | null
  validTo?: string | null
  sourceFileId?: string | null
  changeReason?: string
}
export type DuplicateContractLookupResult = {
  legalContract: LegalContract | null
  folioContractId: string | null
  folioCode: string | null
  title: string | null
}
export type CreateExecutionInput = { dealId: string; purchaseContractId?: string; saleContractId?: string; purchaseExecutionBasisId?: string; saleExecutionBasisId?: string; executionDate: string; quantity: string; reference?: string; idempotencyKey: string }
export type CreateContractLinkInput = { purchaseContractId: string; saleContractId: string }
export type CreateOtherCostInput = {
  costType: OtherCostType
  label: string
  currency: Currency
  entryType: 'estimate' | 'actual'
  amount: string
  occurredOn: string
  periodStart?: string
  periodEnd?: string
  expectedPaymentDate?: string
  notes?: string
  idempotencyKey: string
}
export type ReconcileOtherCostInput = { actualAmount: string; occurredOn: string; expectedPaymentDate?: string; notes?: string; idempotencyKey: string }
export type OtherCostWriteResult = { otherCost: OtherCostItem; replayed: boolean }
export type CreateFreightInput = {
  carrierPartyId: string
  reference: string
  amount: string
  currency?: Currency
  expectedPaymentDate?: string | null
  borneBy?: 'company' | 'supplier' | 'customer'
  executionIds: string[]
  idempotencyKey: string
  folioReferences?: FolioReferenceSnapshot[]
}
export type AllocateVehicleFreightInput = {
  vehicleGroupId: string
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
  idempotencyKey: string
  folioReferences?: FolioReferenceSnapshot[]
}
export type SyncPactaFulfillmentsInput = {
  folioContractId?: string
  vehicleGroupId?: string
}
export type ResolveVarianceSpecialLossInput = {
  contractId: string
  amountType?: ContractAmountType
  financialEffect: ContractAmountEffect
  amount: string
  currency: Currency
  occurredOn: string
  expectedPaymentDate?: string | null
  status: ContractAmountStatus
  reason: string
  notes?: string
}
export type CreateSettlementPeriodInput = { dealId: string; contractId: string; direction: SettlementDirection; periodStart: string; periodEnd: string }
export type ConfirmSettlementInput = { idempotencyKey: string; lines?: Array<{ executionId: string; confirmedAmount: string }> }
export type ContractCommercialInput = {
  ownEntityId: string
  partyId: string
  customerTitleId?: string
  currency?: Currency
  quantity?: string
  quantityUnit?: string
  pricingMode?: 'unit_price' | 'total_amount'
  unitPrice?: string
  totalAmount?: string
  taxBasis?: TaxBasis
  taxRate?: string
  priceBasis?: PriceBasis
  tradeTerm?: TradeTerm
  paymentDays?: number
  executionStartDate?: string
  executionEndDate?: string
  directCosts?: Array<{ label: string; amount: string }>
}
export type CreateLegalContractInput = ContractCommercialInput & { dealId?: string | null; productIds?: string[]; lines?: ContractLineInput[]; direction: 'purchase' | 'sale'; contractStructure?: LegalContract['contractStructure']; documentNature?: ContractDocumentNature; title?: string; contractNumber: string; folioContractId?: string; mainDocument?: ContractMainDocumentInput; signedDate?: string; effectiveDate?: string; expiryDate?: string; folioReferences?: FolioReferenceSnapshot[] }
export type UpdateDraftLegalContractInput = ContractCommercialInput & { dealId?: string | null; productIds?: string[]; lines?: ContractLineInput[]; documentNature?: ContractDocumentNature; title?: string; contractNumber: string; signedDate?: string; effectiveDate?: string; expiryDate?: string; folioReferences?: FolioReferenceSnapshot[] }
export type ReviseLegalContractInput = Partial<ContractCommercialInput> & { productIds?: string[]; lines?: ContractLineInput[]; amendmentType: Exclude<ContractAmendmentType, 'initial'>; changeReason: string; contractNumber: string; signedDate?: string; effectiveDate?: string; expiryDate?: string; folioReferences?: FolioReferenceSnapshot[] }
export type ContractMainDocumentInput = { fileName: string; mimeType: string; byteSize: number; sha256: string; storageKey: string; documentKind?: 'main_contract' | 'quotation' | 'addendum' }
export type ContractEvidenceDocumentInput = { fileName: string; mimeType: string; byteSize: number; sha256: string; storageKey: string; documentKind: 'main_contract' | 'quotation' | 'addendum' | 'order' | 'supporting' }
export type ExecutionBasisInput = {
  basisNumber: string
  sourceType: ExecutionBasisSourceType
  purpose?: ExecutionBasisPurpose
  targetBasisId?: string
  quantity?: string
  quantityUnit?: string
  validFrom?: string
  validTo?: string
  currency?: Currency
  pricingMode?: 'unit_price' | 'total_amount'
  unitPrice?: string
  totalAmount?: string
  taxBasis?: TaxBasis
  taxRate?: string
  priceBasis?: PriceBasis
  paymentDays?: number
  directCosts?: Array<{ label: string; amount: string }>
  priceStartDate?: string
  priceEndDate?: string
  changeReason?: string
  saveAsDraft?: boolean
}
export type CreateContractLegalEventInput = { eventType: ContractLegalEventType; lastExecutableDate: string; reason: string }
export type CreateContractAmountItemInput = {
  legalEventId?: string
  executionId?: string
  settlementPeriodId?: string
  amountType: ContractAmountType
  financialEffect: ContractAmountEffect
  amount: string
  currency: Currency
  occurredOn: string
  expectedPaymentDate?: string
  status: ContractAmountStatus
  reason: string
  notes?: string
}
export type InsertDocumentInput = Omit<RicherDocument, 'id' | 'createdAt' | 'contractRevisionId' | 'rootDocumentId' | 'version' | 'isCurrent' | 'documentKind' | 'changeReason'> & { replacesDocumentId?: string; documentKind?: RicherDocument['documentKind']; changeReason?: string }
export type PartyBusinessSettingsInput = Omit<Partial<Pick<UpdatePartyInput, 'customerGroupId' | 'roles' | 'contactName' | 'contactPhone' | 'status'>>, 'customerGroupId' | 'contactName' | 'contactPhone'> & { customerGroupId?: string | null; contactName?: string | null; contactPhone?: string | null }
export type CustomerGroupBusinessSettingsInput = Partial<Pick<CustomerGroup, 'status'>>
export type OwnEntityBusinessSettingsInput = Partial<Pick<OwnEntity, 'status'>>
export type ProductBusinessSettingsInput = Partial<Pick<UpdateProductInput, 'categoryId' | 'status'>>

export type ReadSyncOptions = { readonlyPreview?: unknown }
export type ExternalSyncOptions = { scope?: 'all' | 'master' | 'contracts'; force?: boolean }

export interface RicherBusinessRepository {
  listCategories(actor: RicherActor): Promise<Category[]>
  createCategory(name: string, actor: RicherActor): Promise<Category>
  updateCategory(id: string, name: string, status: Category['status'], actor: RicherActor): Promise<Category>
  deleteCategory(id: string, actor: RicherActor): Promise<void>
  listOwnEntities(actor: RicherActor, options?: ReadSyncOptions): Promise<OwnEntity[]>
  createOwnEntity(input: OwnEntityInput, actor: RicherActor): Promise<OwnEntity>
  updateOwnEntity(id: string, input: OwnEntityInput & { status: OwnEntity['status'] }, actor: RicherActor): Promise<OwnEntity>
  updateOwnEntityBusinessSettings(id: string, input: OwnEntityBusinessSettingsInput, actor: RicherActor): Promise<OwnEntity>
  deleteOwnEntity(id: string, actor: RicherActor): Promise<void>
  listProducts(actor: RicherActor, options?: ReadSyncOptions): Promise<Product[]>
  createProduct(input: CreateProductInput, actor: RicherActor): Promise<Product>
  updateProduct(id: string, input: UpdateProductInput, actor: RicherActor): Promise<Product>
  updateProductBusinessSettings(id: string, input: ProductBusinessSettingsInput, actor: RicherActor): Promise<Product>
  deleteProduct(id: string, actor: RicherActor): Promise<void>
  listParties(actor: RicherActor, options?: ReadSyncOptions): Promise<Party[]>
  createParty(input: CreatePartyInput, actor: RicherActor): Promise<Party>
  updateParty(id: string, input: UpdatePartyInput, actor: RicherActor): Promise<Party>
  updatePartyBusinessSettings(id: string, input: PartyBusinessSettingsInput, actor: RicherActor): Promise<Party>
  deleteParty(id: string, actor: RicherActor): Promise<void>
  listCustomerGroups(actor: RicherActor, options?: ReadSyncOptions): Promise<CustomerGroup[]>
  createCustomerGroup(input: CustomerGroupInput, actor: RicherActor): Promise<CustomerGroup>
  updateCustomerGroup(id: string, input: CustomerGroupInput & { status: CustomerGroup['status'] }, actor: RicherActor): Promise<CustomerGroup>
  updateCustomerGroupBusinessSettings(id: string, input: CustomerGroupBusinessSettingsInput, actor: RicherActor): Promise<CustomerGroup>
  deleteCustomerGroup(id: string, actor: RicherActor): Promise<void>
  listBusinessPortfolios(actor: RicherActor, options?: ReadSyncOptions): Promise<BusinessPortfolio[]>
  createBusinessPortfolio(input: BusinessPortfolioInput, actor: RicherActor): Promise<BusinessPortfolio>
  updateBusinessPortfolio(id: string, input: UpdateBusinessPortfolioInput, actor: RicherActor): Promise<BusinessPortfolio>
  deleteBusinessPortfolio(id: string, actor: RicherActor): Promise<void>
  listCustomerTitles(actor: RicherActor, customerPartyId?: string): Promise<CustomerTitle[]>
  createCustomerTitle(input: CustomerTitleInput, actor: RicherActor): Promise<CustomerTitle>
  updateCustomerTitle(id: string, input: CustomerTitleInput & { status: CustomerTitle['status'] }, actor: RicherActor): Promise<CustomerTitle>
  deleteCustomerTitle(id: string, actor: RicherActor): Promise<void>
  listDeals(actor: RicherActor): Promise<TradeDeal[]>
  getDeal(id: string, actor: RicherActor): Promise<TradeDeal | null>
  createDeal(input: CreateTradeDealInput, actor: RicherActor): Promise<TradeDeal>
  updateDeal(id: string, input: UpdateTradeDealInput, actor: RicherActor): Promise<TradeDeal>
  archiveDeal(id: string, actor: RicherActor): Promise<TradeDeal>
  deleteDeal(id: string, actor: RicherActor): Promise<void>
  listExecutions(actor: RicherActor, dealId?: string, options?: ReadSyncOptions): Promise<Execution[]>
  createExecution(input: CreateExecutionInput, actor: RicherActor): Promise<Execution>
  listFreight(actor: RicherActor): Promise<FreightOrder[]>
  createFreight(input: CreateFreightInput, actor: RicherActor): Promise<FreightOrder>
  updateContractQuotaDeductionBasis(contractId: string, basis: QuotaDeductionBasis, actor: RicherActor): Promise<LegalContract>
  getFulfillmentOverview(actor: RicherActor, options?: ReadSyncOptions): Promise<RicherFulfillmentOverview>
  syncPactaFulfillments(input: SyncPactaFulfillmentsInput, actor: RicherActor): Promise<SyncPactaFulfillmentsResult>
  allocateVehicleGroupFreight(input: AllocateVehicleFreightInput, actor: RicherActor): Promise<FreightOrder>
  resolveExecutionVariance(executionId: string, input: ResolveVarianceSpecialLossInput, actor: RicherActor, document?: ContractEvidenceDocumentInput): Promise<{ amountItem: ContractAmountItem; execution: Execution }>
  listLegalContracts(actor: RicherActor, dealId?: string, options?: ReadSyncOptions): Promise<LegalContract[]>
  listContractLinks(actor: RicherActor, dealId?: string): Promise<ContractLink[]>
  createContractLink(input: CreateContractLinkInput, actor: RicherActor): Promise<ContractLink>
  deleteContractLink(id: string, actor: RicherActor): Promise<void>
  listOtherCosts(actor: RicherActor, filters?: { dealId?: string; contractId?: string; contractLinkId?: string }): Promise<OtherCostItem[]>
  createOtherCost(contractLinkId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput): Promise<OtherCostWriteResult>
  createDealOtherCost(dealId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput): Promise<OtherCostWriteResult>
  createContractOtherCost(contractId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput): Promise<OtherCostWriteResult>
  reconcileOtherCost(id: string, input: ReconcileOtherCostInput, actor: RicherActor, document: ContractEvidenceDocumentInput): Promise<OtherCostWriteResult>
  assignLegalContractDeal(id: string, dealId: string | null, actor: RicherActor): Promise<LegalContract>
  createLegalContract(input: CreateLegalContractInput, actor: RicherActor): Promise<LegalContract>
  updateDraftLegalContract(id: string, input: UpdateDraftLegalContractInput, actor: RicherActor): Promise<LegalContract>
  reviseLegalContract(id: string, input: ReviseLegalContractInput, actor: RicherActor, document?: ContractMainDocumentInput): Promise<LegalContract>
  upsertContractLines(contractId: string, lines: ContractLineInput[], actor: RicherActor, options?: { mode?: 'replace' | 'quote_update'; sourceDocument?: ContractEvidenceDocumentInput }): Promise<LegalContract>
  findContractByFileSha256(sha256: string, actor: RicherActor): Promise<DuplicateContractLookupResult>
  activateLegalContract(id: string, actor: RicherActor): Promise<LegalContract>
  deactivateLegalContract(id: string, actor: RicherActor): Promise<LegalContract>
  createExecutionBasis(contractId: string, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput): Promise<ExecutionBasis>
  updateExecutionBasis(id: string, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput): Promise<ExecutionBasis>
  createContractLegalEvent(contractId: string, input: CreateContractLegalEventInput, actor: RicherActor, document: ContractEvidenceDocumentInput): Promise<ContractLegalEvent>
  createContractAmountItem(contractId: string, input: CreateContractAmountItemInput, actor: RicherActor, document?: ContractEvidenceDocumentInput): Promise<ContractAmountItem>
  deleteLegalContract(id: string, actor: RicherActor): Promise<string[]>
  listPendingDocumentCleanup(): Promise<string[]>
  completeDocumentCleanup(storageKey: string): Promise<void>
  failDocumentCleanup(storageKey: string, message: string): Promise<void>
  listSettlementPeriods(actor: RicherActor): Promise<SettlementPeriod[]>
  createSettlementPeriod(input: CreateSettlementPeriodInput, actor: RicherActor): Promise<SettlementPeriod>
  markSettlementUnderReview(periodId: string, actor: RicherActor): Promise<SettlementPeriod>
  confirmSettlement(periodId: string, input: ConfirmSettlementInput, actor: RicherActor): Promise<SettlementPeriod>
  reopenSettlement(periodId: string, reason: string, actor: RicherActor): Promise<SettlementPeriod>
  addAdjustment(periodId: string, input: { executionId: string; amount: string; reason: string }, actor: RicherActor): Promise<SettlementPeriod>
  assertDocumentTarget(linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor): Promise<void>
  insertDocument(input: InsertDocumentInput, actor: RicherActor): Promise<RicherDocument>
  listDocuments(actor: RicherActor): Promise<RicherDocument[]>
  getDocument(id: string, actor: RicherActor): Promise<RicherDocument | null>
  reportingSummary(actor: RicherActor, filters?: ReportingFilters, options?: ReadSyncOptions): Promise<ReportingSummary>
  contributionReport(actor: RicherActor, filters: ContributionFilters, options?: ReadSyncOptions): Promise<ContributionReport>
  listVerifiedProfitDeclarations(actor: RicherActor, filters?: { dealId?: string; month?: string; currency?: Currency }): Promise<VerifiedProfitDeclaration[]>
  createVerifiedProfitDeclaration(dealId: string, input: CreateVerifiedProfitDeclarationInput, actor: RicherActor): Promise<VerifiedProfitDeclaration>
  verifiedProfitReview(dealId: string, filters: { month: string; currency: Currency }, actor: RicherActor): Promise<VerifiedProfitReview>
  rebuildReporting(actor: RicherActor): Promise<ReportingSummary>
  recordAudit(action: string, targetType: string, targetId: string, actor: RicherActor): Promise<void>
  listAudit(actor: RicherActor): Promise<AuditEvent[]>
  ensureExternalDataSynced?(options?: ExternalSyncOptions): Promise<void>
  getBootstrapWatermark?(): Promise<string>
  listReminderSettlements(actor: RicherActor): Promise<import('./domain.js').PaymentReminderSettlement[]>
  settleReminder(input: { reminderKey: string; direction: 'payable' | 'receivable'; note?: string }, actor: RicherActor): Promise<import('./domain.js').PaymentReminderSettlement>
  unsettleReminder(reminderKey: string, actor: RicherActor): Promise<void>
}
