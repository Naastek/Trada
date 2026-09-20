import { createHash, randomUUID } from 'node:crypto'

import type {
  Adjustment, BusinessPortfolio, Category, Currency,
  AuditEvent,
  ContractAmendmentType,
  ContractAmountEffect,
  ContractAmountItem,
  ContractAmountStatus,
  ContractAmountType,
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
  FreightOrder,
  LegalContract,
  OtherCostItem,
  OtherCostType,
  OwnEntity,
  Party,
  PartyRole,
  Product,
  ReportingFilters,
  ReportingSummary,
  RicherActor,
  RicherDocument,
  SettlementDirection,
  SettlementPeriod,
  TradeDeal,
  VerifiedProfitDeclaration,
  VerifiedProfitReview,
} from './domain.js'
import { isGlobalReader } from './domain.js'
import { assertContractExecutableOn, deriveContractLifecycle, priceIntervalAppliesOn } from './contractLifecycle.js'
import { allocateMoneyByWeights, DecimalValue, sumDecimals } from './decimal.js'
import { HttpError } from './httpError.js'
import { calculateProfitSnapshot, type PriceBasis, type ProfitSnapshotInput, type TaxBasis } from './profit.js'
import { decimalString } from './validation.js'
import { dealCodePrefix, nextDealCode } from './dealCode.js'
import { nextProductCode } from './productCode.js'
import { buildContractAmountSummary, buildFullCyclePortfolio, buildReportingAnalytics, calculateContributionMarginRate, deriveCashBaseDates } from './reporting.js'
import { otherCostForReportingMonth, withOtherCostAmounts } from './otherCosts.js'
import { buildContributionReport, buildVerifiedProfitReview, prepareVerifiedProfitComponents, type ContributionSourceData } from './verifiedProfit.js'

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
  productId: string
  businessPortfolioId: string
  customerGroupId?: string
  customerPartyId?: string
  ownerAuthUserId?: string
  /** Server-resolved Folio evidence; public request parsers never accept it. */
  folioReferences?: FolioReferenceSnapshot[]
}
export type UpdateTradeDealInput = { businessPortfolioId?: string; customerGroupId?: string; customerPartyId?: string; productId?: string; ownerAuthUserId?: string; folioReferences?: FolioReferenceSnapshot[] }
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
  borneBy?: 'company' | 'supplier' | 'customer'
  executionIds: string[]
  idempotencyKey: string
  folioReferences?: FolioReferenceSnapshot[]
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
  paymentDays?: number
  executionStartDate?: string
  executionEndDate?: string
  directCosts?: Array<{ label: string; amount: string }>
}
export type CreateLegalContractInput = ContractCommercialInput & { dealId: string; productIds?: string[]; direction: 'purchase' | 'sale'; contractStructure: LegalContract['contractStructure']; contractNumber: string; signedDate?: string; effectiveDate?: string; expiryDate?: string; folioReferences?: FolioReferenceSnapshot[] }
export type UpdateDraftLegalContractInput = ContractCommercialInput & { productIds?: string[]; contractNumber: string; signedDate?: string; effectiveDate?: string; expiryDate?: string; folioReferences?: FolioReferenceSnapshot[] }
export type ReviseLegalContractInput = Partial<ContractCommercialInput> & { productIds?: string[]; amendmentType: Exclude<ContractAmendmentType, 'initial'>; changeReason: string; contractNumber: string; signedDate?: string; effectiveDate?: string; expiryDate?: string; folioReferences?: FolioReferenceSnapshot[] }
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

export interface RicherBusinessRepository {
  listCategories(actor: RicherActor): Promise<Category[]>
  createCategory(name: string, actor: RicherActor): Promise<Category>
  updateCategory(id: string, name: string, status: Category['status'], actor: RicherActor): Promise<Category>
  deleteCategory(id: string, actor: RicherActor): Promise<void>
  listOwnEntities(actor: RicherActor): Promise<OwnEntity[]>
  createOwnEntity(input: OwnEntityInput, actor: RicherActor): Promise<OwnEntity>
  updateOwnEntity(id: string, input: OwnEntityInput & { status: OwnEntity['status'] }, actor: RicherActor): Promise<OwnEntity>
  updateOwnEntityBusinessSettings(id: string, input: OwnEntityBusinessSettingsInput, actor: RicherActor): Promise<OwnEntity>
  deleteOwnEntity(id: string, actor: RicherActor): Promise<void>
  listProducts(actor: RicherActor): Promise<Product[]>
  createProduct(input: CreateProductInput, actor: RicherActor): Promise<Product>
  updateProduct(id: string, input: UpdateProductInput, actor: RicherActor): Promise<Product>
  updateProductBusinessSettings(id: string, input: ProductBusinessSettingsInput, actor: RicherActor): Promise<Product>
  deleteProduct(id: string, actor: RicherActor): Promise<void>
  listParties(actor: RicherActor): Promise<Party[]>
  createParty(input: CreatePartyInput, actor: RicherActor): Promise<Party>
  updateParty(id: string, input: UpdatePartyInput, actor: RicherActor): Promise<Party>
  updatePartyBusinessSettings(id: string, input: PartyBusinessSettingsInput, actor: RicherActor): Promise<Party>
  deleteParty(id: string, actor: RicherActor): Promise<void>
  listCustomerGroups(actor: RicherActor): Promise<CustomerGroup[]>
  createCustomerGroup(input: CustomerGroupInput, actor: RicherActor): Promise<CustomerGroup>
  updateCustomerGroup(id: string, input: CustomerGroupInput & { status: CustomerGroup['status'] }, actor: RicherActor): Promise<CustomerGroup>
  updateCustomerGroupBusinessSettings(id: string, input: CustomerGroupBusinessSettingsInput, actor: RicherActor): Promise<CustomerGroup>
  deleteCustomerGroup(id: string, actor: RicherActor): Promise<void>
  listBusinessPortfolios(actor: RicherActor): Promise<BusinessPortfolio[]>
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
  listExecutions(actor: RicherActor, dealId?: string): Promise<Execution[]>
  createExecution(input: CreateExecutionInput, actor: RicherActor): Promise<Execution>
  listFreight(actor: RicherActor): Promise<FreightOrder[]>
  createFreight(input: CreateFreightInput, actor: RicherActor): Promise<FreightOrder>
  listLegalContracts(actor: RicherActor, dealId?: string): Promise<LegalContract[]>
  listContractLinks(actor: RicherActor, dealId?: string): Promise<ContractLink[]>
  createContractLink(input: CreateContractLinkInput, actor: RicherActor): Promise<ContractLink>
  deleteContractLink(id: string, actor: RicherActor): Promise<void>
  listOtherCosts(actor: RicherActor, filters?: { dealId?: string; contractLinkId?: string }): Promise<OtherCostItem[]>
  createOtherCost(contractLinkId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput): Promise<OtherCostWriteResult>
  reconcileOtherCost(id: string, input: ReconcileOtherCostInput, actor: RicherActor, document: ContractEvidenceDocumentInput): Promise<OtherCostWriteResult>
  createLegalContract(input: CreateLegalContractInput, actor: RicherActor): Promise<LegalContract>
  updateDraftLegalContract(id: string, input: UpdateDraftLegalContractInput, actor: RicherActor): Promise<LegalContract>
  reviseLegalContract(id: string, input: ReviseLegalContractInput, actor: RicherActor, document?: ContractMainDocumentInput): Promise<LegalContract>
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
  reportingSummary(actor: RicherActor, filters?: ReportingFilters): Promise<ReportingSummary>
  contributionReport(actor: RicherActor, filters: ContributionFilters): Promise<ContributionReport>
  listVerifiedProfitDeclarations(actor: RicherActor, filters?: { dealId?: string; month?: string; currency?: Currency }): Promise<VerifiedProfitDeclaration[]>
  createVerifiedProfitDeclaration(dealId: string, input: CreateVerifiedProfitDeclarationInput, actor: RicherActor): Promise<VerifiedProfitDeclaration>
  verifiedProfitReview(dealId: string, filters: { month: string; currency: Currency }, actor: RicherActor): Promise<VerifiedProfitReview>
  rebuildReporting(actor: RicherActor): Promise<ReportingSummary>
  recordAudit(action: string, targetType: string, targetId: string, actor: RicherActor): Promise<void>
  listAudit(actor: RicherActor): Promise<AuditEvent[]>
}

function cleanText(value: string, field: string, max = 200) {
  const normalized = value.trim()
  if (!normalized) throw new HttpError(400, `${field} 不能为空`)
  if (normalized.length > max) throw new HttpError(400, `${field} 过长`)
  return normalized
}

function dateValue(value: string, field: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new HttpError(400, `${field} 必须是有效日期`)
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (parsed.getUTCFullYear() !== Number(match[1]) || parsed.getUTCMonth() !== Number(match[2]) - 1 || parsed.getUTCDate() !== Number(match[3])) throw new HttpError(400, `${field} 必须是有效日期`)
  return value
}

function normalizedReportingFilters(filters: ReportingFilters = {}) {
  const customerGroupId = filters.customerGroupId?.trim() || undefined
  const businessPortfolioId = filters.businessPortfolioId?.trim() || undefined
  const dealId = filters.dealId?.trim() || undefined
  const customerPartyId = filters.customerPartyId?.trim() || undefined
  const productId = filters.productId?.trim() || undefined
  const month = filters.month?.trim() || undefined
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
  return { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, month }
}

function decimal(value: string, field: string, positive = false, scale = 6) {
  try { return DecimalValue.parse(decimalString(value, field, scale, { positive, nonNegative: !positive }), { field, positive, nonNegative: !positive }) }
  catch (error) { throw new HttpError(400, error instanceof Error ? error.message : `${field} 无效`) }
}

function taxRate(value: string, field: string) {
  const rate = decimal(value, field, false, 2)
  if (rate.isGreaterThan(DecimalValue.parse('100'))) throw new HttpError(400, `${field} 不能超过 100%`)
  return rate.toString(2)
}

function redactReason() {
  return 'Richer business operation'
}

function businessProfitSnapshot(input: ProfitSnapshotInput) {
  try { return calculateProfitSnapshot(input) }
  catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, error instanceof Error ? error.message : '利润计算输入无效') }
}

function effectiveContractUnitPrice(value: Pick<LegalContract, 'pricingMode' | 'unitPrice' | 'totalAmount' | 'quantity'>) {
  if (value.pricingMode === 'unit_price') return value.unitPrice
  if (!value.totalAmount || !value.quantity) return null
  return DecimalValue.parse(value.totalAmount).divide(DecimalValue.parse(value.quantity)).toString(6)
}

function totalPriceAllocations(
  contract: Pick<LegalContract, 'pricingMode' | 'totalAmount' | 'quantity'>,
  executions: Array<Pick<Execution, 'id' | 'quantity'>>,
) {
  if (contract.pricingMode !== 'total_amount' || !contract.totalAmount || !contract.quantity) return null
  const consumed = sumDecimals(executions.map((row) => DecimalValue.parse(row.quantity)))
  const accrued = DecimalValue.parse(contract.totalAmount).multiply(consumed).divide(DecimalValue.parse(contract.quantity))
  return allocateMoneyByWeights(accrued, executions.map((row) => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })))
}

function directCostAllocations(
  contract: Pick<LegalContract, 'directCosts' | 'quantity'>,
  executions: Array<Pick<Execution, 'id' | 'quantity'>>,
) {
  if (!contract.quantity) return new Map<string, string>()
  const total = sumDecimals(contract.directCosts.map((cost) => DecimalValue.parse(cost.amount)))
  const consumed = sumDecimals(executions.map((row) => DecimalValue.parse(row.quantity)))
  const accrued = total.multiply(consumed).divide(DecimalValue.parse(contract.quantity))
  return allocateMoneyByWeights(accrued, executions.map((row) => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })))
}

export class MemoryRicherBusinessRepository implements RicherBusinessRepository {
  readonly categories = new Map<string, Category>()
  readonly ownEntities = new Map<string, OwnEntity>()
  readonly products = new Map<string, Product>()
  readonly parties = new Map<string, Party>()
  readonly customerGroups = new Map<string, CustomerGroup>()
  readonly businessPortfolios = new Map<string, BusinessPortfolio>()
  readonly customerTitles = new Map<string, CustomerTitle>()
  readonly deals = new Map<string, TradeDeal>()
  readonly executions = new Map<string, Execution>()
  readonly freight = new Map<string, FreightOrder>()
  readonly legalContracts = new Map<string, LegalContract>()
  readonly executionBases = new Map<string, ExecutionBasis>()
  readonly contractLegalEvents = new Map<string, ContractLegalEvent>()
  readonly contractAmountItems = new Map<string, ContractAmountItem>()
  readonly contractLinks = new Map<string, ContractLink>()
  readonly otherCosts = new Map<string, OtherCostItem>()
  readonly settlements = new Map<string, SettlementPeriod>()
  readonly verifiedProfitDeclarations = new Map<string, VerifiedProfitDeclaration>()
  readonly documents = new Map<string, RicherDocument>()
  readonly audit: AuditEvent[] = []
  readonly documentCleanupJobs = new Map<string, { attempts: number; lastError: string }>()
  private readonly idempotency = new Map<string, { type: string; id: string; actorAuthUserId: string; fingerprint: string }>()

  private requestFingerprint(value: unknown) {
    const canonical = (input: unknown): unknown => Array.isArray(input)
      ? input.map(canonical)
      : input && typeof input === 'object'
        ? Object.fromEntries(Object.entries(input as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, canonical(entry)]))
        : input
    return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
  }

  private replay(type: string, key: string, actor: RicherActor, fingerprint: string) {
    const prior = this.idempotency.get(`${type}:${key}`)
    if (!prior) return null
    if (prior.actorAuthUserId !== actor.authUserId || prior.fingerprint !== fingerprint) throw new HttpError(409, 'Idempotency-Key 已用于不同请求')
    return prior
  }

  private auditEvent(action: string, targetType: string, targetId: string, actor: RicherActor, reason = '') {
    void reason
    this.audit.push({ id: randomUUID(), action, actorAuthUserId: actor.authUserId, targetType, targetId, reason: redactReason(), createdAt: new Date().toISOString() })
  }

  private visibleDeal(deal: TradeDeal, actor: RicherActor) {
    return isGlobalReader(actor) || deal.ownerAuthUserId === actor.authUserId
  }

  private requiredDeal(id: string, actor: RicherActor) {
    const deal = this.deals.get(id)
    if (!deal || !this.visibleDeal(deal, actor)) throw new HttpError(404, '业务不存在')
    return deal
  }

  private requiredPartyRole(id: string, role: PartyRole) {
    const party = this.parties.get(id)
    if (!party || party.status !== 'active' || !party.roles.includes(role)) throw new HttpError(400, `所选往来单位不具备 ${role} 角色`)
    return party
  }

  private contractCommercial(input: Partial<ContractCommercialInput>, direction: 'purchase' | 'sale', current?: LegalContract) {
    if (input.directCosts !== undefined) throw new HttpError(400, '其他成本不属于合同内容，请在背靠背关系中追加')
    const ownEntityId = input.ownEntityId ?? current?.ownEntityId ?? null
    const ownEntity = ownEntityId ? this.ownEntities.get(ownEntityId) : undefined
    if ((!ownEntityId && !current) || (ownEntityId && (!ownEntity || (ownEntity.status !== 'active' && ownEntityId !== current?.ownEntityId)))) throw new HttpError(400, '请选择启用的合同抬头')
    const partyId = input.partyId ?? current?.partyId ?? ''
    this.requiredPartyRole(partyId, direction === 'purchase' ? 'supplier' : 'customer')
    // customer_title_id is retained only as a historical compatibility field.
    const customerTitleId = current?.customerTitleId ?? null
    const currency = input.currency ?? current?.currency ?? null
    if (currency && !['CNY', 'USD', 'HKD', 'EUR'].includes(currency)) throw new HttpError(400, '合同币种无效')
    const quantitySource = input.quantity ?? current?.quantity
    const quantity = quantitySource ? decimal(quantitySource, '合同数量', true, 3).toString(3) : null
    const quantityUnit = (input.quantityUnit ?? current?.quantityUnit ?? '').trim() || null
    if (quantityUnit && quantityUnit.length > 40) throw new HttpError(400, '合同数量单位过长')
    const pricingMode = input.pricingMode ?? current?.pricingMode ?? 'unit_price'
    if (pricingMode !== 'unit_price' && pricingMode !== 'total_amount') throw new HttpError(400, '合同计价方式无效')
    const unitPriceSource = pricingMode === 'unit_price' ? input.unitPrice ?? (current?.pricingMode === 'unit_price' ? current.unitPrice : null) : null
    const totalAmountSource = pricingMode === 'total_amount' ? input.totalAmount ?? (current?.pricingMode === 'total_amount' ? current.totalAmount : null) : null
    const unitPrice = unitPriceSource ? decimal(unitPriceSource, '合同单价').toString(6) : null
    const totalAmount = totalAmountSource ? decimal(totalAmountSource, '合同总价', false, 2).toString(2) : null
    const contractTaxBasis = input.taxBasis ?? current?.taxBasis ?? null
    if (contractTaxBasis && !['tax_inclusive', 'tax_exclusive'].includes(contractTaxBasis)) throw new HttpError(400, '合同计价税基无效')
    const taxRateSource = input.taxRate ?? current?.taxRate
    const contractTaxRate = taxRateSource ? taxRate(taxRateSource, '合同税点') : null
    const priceBasis = input.priceBasis ?? current?.priceBasis ?? null
    if (priceBasis && !['delivered', 'ex_works'].includes(priceBasis)) throw new HttpError(400, '合同价格基准无效')
    const paymentDays = input.paymentDays ?? current?.paymentDays ?? null
    if (paymentDays !== null && (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 3650)) throw new HttpError(400, '合同账期天数无效')
    const executionStartSource = input.executionStartDate ?? current?.executionStartDate
    const executionEndSource = input.executionEndDate ?? current?.executionEndDate
    const executionStartDate = executionStartSource ? dateValue(executionStartSource, '合同履行开始日期') : null
    const executionEndDate = executionEndSource ? dateValue(executionEndSource, '合同履行结束日期') : null
    if (executionStartDate && executionEndDate && executionEndDate < executionStartDate) throw new HttpError(400, '合同履行结束日期不能早于开始日期')
    const directCosts = (current?.directCosts ?? []).map((cost) => ({ id: randomUUID(), label: cost.label, amount: cost.amount, allocationPolicy: 'quantity' as const }))
    return { ownEntityId, partyId, customerTitleId, currency, quantity, quantityUnit, pricingMode, unitPrice, totalAmount, taxBasis: contractTaxBasis, taxRate: contractTaxRate, priceBasis, paymentDays, executionStartDate, executionEndDate, directCosts }
  }

  private contractProductIds(inputProductIds: string[] | undefined, deal: TradeDeal, current?: LegalContract) {
    const productIds = (inputProductIds ?? current?.productIds ?? (deal.productId ? [deal.productId] : [])).map((id) => id.trim())
    if (!productIds.length) throw new HttpError(400, '请至少选择一个合同产品')
    if (productIds.some((id) => !id)) throw new HttpError(400, '合同产品不能为空')
    if (new Set(productIds).size !== productIds.length) throw new HttpError(400, '同一个合同产品不能重复关联')
    if (productIds.length > 50) throw new HttpError(400, '一份合同最多关联 50 个产品')
    for (const productId of productIds) {
      const product = this.products.get(productId)
      if (!product || (product.status !== 'active' && !current?.productIds.includes(productId))) throw new HttpError(400, '请选择启用的合同产品')
    }
    return productIds
  }

  private executionBasisView(basis: ExecutionBasis) {
    const consumed = sumDecimals([...this.executions.values()]
      .filter((execution) => execution.purchaseExecutionBasisId === basis.id || execution.saleExecutionBasisId === basis.id)
      .map((execution) => DecimalValue.parse(execution.quantity)))
    const remaining = basis.quantity ? DecimalValue.parse(basis.quantity).subtract(consumed) : null
    return { ...basis, consumedQuantity: consumed.toString(3), remainingQuantity: remaining?.toString(3) ?? null }
  }

  private legalContractView(contract: LegalContract) {
    const executionBases = [...this.executionBases.values()].filter((basis) => basis.contractId === contract.id).map((basis) => this.executionBasisView(basis))
    const legalEvents = [...this.contractLegalEvents.values()].filter((event) => event.contractId === contract.id)
    const amountItems = [...this.contractAmountItems.values()].filter((item) => item.contractId === contract.id)
    const hasCurrentMainDocument = [...this.documents.values()].some((document) => document.linkedType === 'legal_contract' && document.linkedId === contract.id && document.documentKind === 'main_contract' && document.isCurrent)
    Object.assign(contract, deriveContractLifecycle(contract, { hasCurrentMainDocument, legalEvents, executionBases }), { legalEvents, executionBases, amountItems })
    return contract
  }

  private insertContractEvidence(contract: LegalContract, input: ContractEvidenceDocumentInput, actor: RicherActor, contractRevisionId = contract.revisions.at(-1)!.id) {
    const id = randomUUID()
    const document: RicherDocument = {
      id,
      fileName: cleanText(input.fileName, '文件名', 255),
      mimeType: input.mimeType,
      byteSize: input.byteSize,
      sha256: input.sha256,
      storageKey: input.storageKey,
      linkedType: 'legal_contract',
      linkedId: contract.id,
      ownerAuthUserId: actor.authUserId,
      contractRevisionId,
      rootDocumentId: id,
      version: 1,
      isCurrent: true,
      documentKind: input.documentKind,
      changeReason: '',
      createdAt: new Date().toISOString(),
    }
    this.documents.set(id, document)
    this.auditEvent('document.created', 'document', id, actor)
    return document
  }

  private normalizeExecutionBasisInput(contract: LegalContract, input: ExecutionBasisInput) {
    if (input.directCosts !== undefined) throw new HttpError(400, '其他成本不属于合同内容，请在背靠背关系中追加')
    const saveAsDraft = input.saveAsDraft === true
    const basisNumber = cleanText(input.basisNumber, '执行依据编号', 120)
    if (!['contract', 'quotation', 'addendum', 'confirmed_order'].includes(input.sourceType)) throw new HttpError(400, '执行依据来源无效')
    const purpose = input.purpose ?? 'independent'
    if (purpose !== 'independent' && purpose !== 'price_change') throw new HttpError(400, '执行依据作用无效')
    const quantity = input.quantity ? decimal(input.quantity, '可执行数量', true, 3).toString(3) : null
    const quantityUnit = input.quantityUnit?.trim() || null
    if (quantityUnit && quantityUnit.length > 40) throw new HttpError(400, '数量单位过长')
    const validFrom = input.validFrom ? dateValue(input.validFrom, '履行开始日期') : null
    const validTo = input.validTo ? dateValue(input.validTo, '履行结束日期') : null
    if (validFrom && validTo && validTo < validFrom) throw new HttpError(400, '履行结束日期不能早于开始日期')
    const priceStartDate = input.priceStartDate ? dateValue(input.priceStartDate, '价格生效日期') : null
    const priceEndDate = input.priceEndDate ? dateValue(input.priceEndDate, '价格结束日期') : null
    if (priceStartDate && priceEndDate && priceEndDate < priceStartDate) throw new HttpError(400, '价格结束日期不能早于生效日期')
    const currency = input.currency ?? null
    if (currency && !['CNY', 'USD', 'HKD', 'EUR'].includes(currency)) throw new HttpError(400, '币种无效')
    const pricingMode = input.pricingMode ?? 'unit_price'
    if (pricingMode !== 'unit_price' && pricingMode !== 'total_amount') throw new HttpError(400, '计价方式无效')
    const unitPrice = pricingMode === 'unit_price' && input.unitPrice ? decimal(input.unitPrice, '单价').toString(6) : null
    const totalAmount = pricingMode === 'total_amount' && input.totalAmount ? decimal(input.totalAmount, '合同总价', false, 2).toString(2) : null
    const basisTax = input.taxBasis ?? null
    if (basisTax && basisTax !== 'tax_inclusive' && basisTax !== 'tax_exclusive') throw new HttpError(400, '计价税基无效')
    const basisTaxRate = input.taxRate ? taxRate(input.taxRate, '增值税率') : null
    const basisPrice = input.priceBasis ?? null
    if (basisPrice && basisPrice !== 'delivered' && basisPrice !== 'ex_works') throw new HttpError(400, '报价交付方式无效')
    const paymentDays = input.paymentDays ?? null
    if (paymentDays !== null && (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 3650)) throw new HttpError(400, '账期天数无效')
    const directCosts: LegalContract['directCosts'] = []
    if (!saveAsDraft) {
      if (!quantity || !quantityUnit || !validFrom || !validTo || !priceStartDate || !currency || !basisTax || basisTaxRate === null || !basisPrice || paymentDays === null || (pricingMode === 'unit_price' ? unitPrice === null : totalAmount === null)) throw new HttpError(400, '完成执行依据前必须补齐数量、期间、价格、税率、账期和交付方式')
      if (purpose === 'price_change' && !input.targetBasisId) throw new HttpError(400, '调整现有执行依据时必须选择目标执行依据')
      if (contract.status === 'draft') throw new HttpError(409, '合同录入尚未完成，不能完成执行依据')
    }
    return { saveAsDraft, basisNumber, purpose, quantity, quantityUnit, validFrom, validTo, priceStartDate, priceEndDate, currency, pricingMode, unitPrice, totalAmount, taxBasis: basisTax, taxRate: basisTaxRate, priceBasis: basisPrice, paymentDays, directCosts }
  }

  private previousDate(value: string) {
    const date = new Date(`${value}T00:00:00.000Z`)
    date.setUTCDate(date.getUTCDate() - 1)
    return date.toISOString().slice(0, 10)
  }

  private ensureInitialExecutionBasis(contract: LegalContract, actor: RicherActor) {
    if ([...this.executionBases.values()].some((basis) => basis.contractId === contract.id && basis.entryStatus === 'completed')) return
    const revision = contract.revisions.at(-1)!
    const evidence = [...this.documents.values()]
      .filter((document) => document.linkedType === 'legal_contract' && document.linkedId === contract.id && (document.contractRevisionId === revision.id || document.documentKind === 'main_contract'))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]
    if (!evidence || !contract.quantity || !contract.quantityUnit || !contract.currency || !contract.taxBasis || contract.taxRate === null || !contract.priceBasis || contract.paymentDays === null || !contract.executionStartDate || !contract.executionEndDate) return
    const now = new Date().toISOString()
    const id = randomUUID()
    const sourceType = evidence.documentKind === 'quotation' ? 'quotation' : evidence.documentKind === 'addendum' ? 'addendum' : evidence.documentKind === 'order' ? 'confirmed_order' : 'contract'
    const interval = {
      id: randomUUID(), basisId: id, originDraftBasisId: null, contractRevisionId: revision.id, sourceDocumentId: evidence.id,
      startDate: contract.executionStartDate, endDate: contract.executionEndDate, currency: contract.currency, pricingMode: contract.pricingMode, unitPrice: contract.unitPrice, totalAmount: contract.totalAmount,
      taxBasis: contract.taxBasis, taxRate: contract.taxRate, priceBasis: contract.priceBasis, paymentDays: contract.paymentDays, directCosts: revision.directCosts,
      entryStatus: 'completed' as const, changeReason: '完成合同录入时生成初始执行价格', createdByAuthUserId: actor.authUserId, createdAt: now,
    }
    this.executionBases.set(id, {
      id, contractId: contract.id, basisNumber: contract.contractNumber, sourceType, sourceDocumentId: evidence.id, contractRevisionId: revision.id,
      purpose: 'independent', targetBasisId: null, entryStatus: 'completed', quantity: contract.quantity, quantityUnit: contract.quantityUnit, validFrom: contract.executionStartDate, validTo: contract.executionEndDate,
      consumedQuantity: '0.000', remainingQuantity: contract.quantity, priceIntervals: [interval], createdByAuthUserId: actor.authUserId, completedAt: now, createdAt: now, updatedAt: now,
    })
    this.auditEvent('execution_basis.completed', 'execution_basis', id, actor)
  }

  async listParties() { return [...this.parties.values()] }
  async listCustomerGroups() { return [...this.customerGroups.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) }
  async createCustomerGroup(input: CustomerGroupInput, actor: RicherActor) {
    const name = cleanText(input.name, '客户集团名称')
    if ([...this.customerGroups.values()].some((row) => row.name === name)) throw new HttpError(409, '客户集团名称已存在')
    const now = new Date().toISOString()
    const group: CustomerGroup = { id: randomUUID(), name, status: 'active', createdAt: now, updatedAt: now }
    this.customerGroups.set(group.id, group); this.auditEvent('customer_group.created', 'customer_group', group.id, actor)
    return group
  }
  async updateCustomerGroup(id: string, input: CustomerGroupInput & { status: CustomerGroup['status'] }, actor: RicherActor) {
    const current = this.customerGroups.get(id)
    if (!current) throw new HttpError(404, '客户集团不存在')
    const name = cleanText(input.name, '客户集团名称')
    if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '客户集团状态无效')
    if ([...this.customerGroups.values()].some((row) => row.id !== id && row.name === name)) throw new HttpError(409, '客户集团名称已存在')
    if (input.status === 'inactive' && ([...this.parties.values()].some((row) => row.customerGroupId === id && row.status === 'active') || [...this.businessPortfolios.values()].some((row) => row.customerGroupId === id && row.status === 'active') || [...this.deals.values()].some((row) => row.customerGroupId === id && row.status === 'active'))) throw new HttpError(409, '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用')
    const group = { ...current, name, status: input.status, updatedAt: new Date().toISOString() }
    this.customerGroups.set(id, group)
    for (const [partyId, party] of this.parties) if (party.customerGroupId === id) this.parties.set(partyId, { ...party, customerGroupName: name, updatedAt: group.updatedAt })
    for (const [portfolioId, portfolio] of this.businessPortfolios) if (portfolio.customerGroupId === id) this.businessPortfolios.set(portfolioId, { ...portfolio, customerGroupName: name, updatedAt: group.updatedAt })
    for (const [dealId, deal] of this.deals) if (deal.customerGroupId === id) this.deals.set(dealId, { ...deal, customerGroupName: name, updatedAt: group.updatedAt })
    this.auditEvent('customer_group.updated', 'customer_group', id, actor)
    return group
  }
  async updateCustomerGroupBusinessSettings(id: string, input: CustomerGroupBusinessSettingsInput, actor: RicherActor) {
    const current = this.customerGroups.get(id)
    if (!current) throw new HttpError(404, '客户集团不存在')
    const status = input.status ?? current.status
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '客户集团状态无效')
    if (status === 'inactive' && ([...this.parties.values()].some((row) => row.customerGroupId === id && row.status === 'active') || [...this.businessPortfolios.values()].some((row) => row.customerGroupId === id && row.status === 'active') || [...this.deals.values()].some((row) => row.customerGroupId === id && row.status === 'active'))) throw new HttpError(409, '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用')
    const group = { ...current, status, updatedAt: new Date().toISOString() }
    this.customerGroups.set(id, group)
    this.auditEvent('customer_group.updated', 'customer_group', id, actor)
    return group
  }
  async deleteCustomerGroup(id: string, actor: RicherActor) {
    if (!this.customerGroups.has(id)) throw new HttpError(404, '客户集团不存在')
    if ([...this.parties.values()].some((party) => party.customerGroupId === id) || [...this.businessPortfolios.values()].some((portfolio) => portfolio.customerGroupId === id) || [...this.deals.values()].some((deal) => deal.customerGroupId === id)) throw new HttpError(409, '客户集团已有往来单位、业务组或业务引用，不能删除')
    this.customerGroups.delete(id)
    this.auditEvent('customer_group.deleted', 'customer_group', id, actor)
  }
  async listBusinessPortfolios(actor: RicherActor) {
    return [...this.businessPortfolios.values()].filter((portfolio) => {
      if (actor.role !== 'sales') return true
      const portfolioDeals = [...this.deals.values()].filter((deal) => deal.businessPortfolioId === portfolio.id)
      return portfolioDeals.some((deal) => this.visibleDeal(deal, actor)) || (portfolio.createdByAuthUserId === actor.authUserId && portfolioDeals.length === 0)
    }).map((portfolio) => {
      const visibleDeals = [...this.deals.values()].filter((deal) => deal.businessPortfolioId === portfolio.id && this.visibleDeal(deal, actor))
      return { ...portfolio, dealCount: visibleDeals.length, activeDealCount: visibleDeals.filter((deal) => deal.status === 'active').length }
    }).sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  }
  async createBusinessPortfolio(input: BusinessPortfolioInput, actor: RicherActor) {
    const customerGroupId = cleanText(input.customerGroupId, '客户集团', 120)
    const customerGroup = this.customerGroups.get(customerGroupId)
    if (!customerGroup || customerGroup.status !== 'active') throw new HttpError(400, '请选择启用的客户集团')
    const name = cleanText(input.name, '业务组名称')
    if ([...this.businessPortfolios.values()].some((row) => row.customerGroupId === customerGroupId && row.name === name)) throw new HttpError(409, '该客户集团下业务组名称已存在')
    const now = new Date().toISOString()
    const portfolio: BusinessPortfolio = { id: randomUUID(), customerGroupId, customerGroupName: customerGroup.name, name, status: 'active', createdByAuthUserId: actor.authUserId, dealCount: 0, activeDealCount: 0, createdAt: now, updatedAt: now }
    this.businessPortfolios.set(portfolio.id, portfolio)
    this.auditEvent('business_portfolio.created', 'business_portfolio', portfolio.id, actor)
    return portfolio
  }
  async updateBusinessPortfolio(id: string, input: UpdateBusinessPortfolioInput, actor: RicherActor) {
    const current = this.businessPortfolios.get(id)
    if (!current) throw new HttpError(404, '业务组不存在')
    const name = cleanText(input.name, '业务组名称')
    if (!['active', 'archived'].includes(input.status)) throw new HttpError(400, '业务组状态无效')
    if (input.status === 'active' && this.customerGroups.get(current.customerGroupId)?.status !== 'active') throw new HttpError(409, '停用客户集团下的业务组不能启用')
    if ([...this.businessPortfolios.values()].some((row) => row.id !== id && row.customerGroupId === current.customerGroupId && row.name === name)) throw new HttpError(409, '该客户集团下业务组名称已存在')
    const portfolio = { ...current, name, status: input.status, updatedAt: new Date().toISOString() }
    this.businessPortfolios.set(id, portfolio)
    for (const [dealId, deal] of this.deals) if (deal.businessPortfolioId === id) this.deals.set(dealId, { ...deal, businessPortfolioName: name })
    this.auditEvent('business_portfolio.updated', 'business_portfolio', id, actor)
    const deals = [...this.deals.values()].filter((deal) => deal.businessPortfolioId === id)
    return { ...portfolio, dealCount: deals.length, activeDealCount: deals.filter((deal) => deal.status === 'active').length }
  }
  async deleteBusinessPortfolio(id: string, actor: RicherActor) {
    if (!this.businessPortfolios.has(id)) throw new HttpError(404, '业务组不存在')
    if ([...this.deals.values()].some((deal) => deal.businessPortfolioId === id)) throw new HttpError(409, '业务组已有业务引用，不能删除')
    this.businessPortfolios.delete(id)
    this.auditEvent('business_portfolio.deleted', 'business_portfolio', id, actor)
  }
  async listCategories() { return [...this.categories.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) }
  async createCategory(value: string, actor: RicherActor) {
    const name = cleanText(value, '品类名称', 120)
    if ([...this.categories.values()].some((row) => row.name === name)) throw new HttpError(409, '品类已存在')
    const category = { id: randomUUID(), name, status: 'active' as const }
    this.categories.set(category.id, category); this.auditEvent('category.created', 'category', category.id, actor)
    return category
  }
  async updateCategory(id: string, value: string, status: Category['status'], actor: RicherActor) {
    const current = this.categories.get(id)
    if (!current) throw new HttpError(404, '品类不存在')
    const name = cleanText(value, '品类名称', 120)
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '品类状态无效')
    if ([...this.categories.values()].some((row) => row.id !== id && row.name === name)) throw new HttpError(409, '品类已存在')
    if (status === 'inactive' && ([...this.deals.values()].some((deal) => deal.category === current.name && deal.status === 'active') || [...this.products.values()].some((product) => product.categoryId === id && product.status === 'active'))) throw new HttpError(409, '品类仍被进行中业务或启用产品使用，不能停用')
    for (const [dealId, deal] of this.deals) if (deal.category === current.name) this.deals.set(dealId, { ...deal, category: name, updatedAt: new Date().toISOString() })
    const category = { ...current, name, status }
    this.categories.set(id, category); this.auditEvent('category.updated', 'category', id, actor)
    return category
  }
  async deleteCategory(id: string, actor: RicherActor) {
    const category = this.categories.get(id)
    if (!category) throw new HttpError(404, '品类不存在')
    if ([...this.products.values()].some((product) => product.categoryId === id) || [...this.deals.values()].some((deal) => deal.category === category.name)) throw new HttpError(409, '品类已有产品或业务引用，不能删除')
    this.categories.delete(id)
    this.auditEvent('category.deleted', 'category', id, actor)
  }
  async listOwnEntities() { return [...this.ownEntities.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) }
  async createOwnEntity(input: OwnEntityInput, actor: RicherActor) {
    const entity = this.buildOwnEntity(randomUUID(), input)
    if ([...this.ownEntities.values()].some((row) => row.name === entity.name || (entity.taxId && row.taxId === entity.taxId))) throw new HttpError(409, '自有主体名称或税号已存在')
    this.ownEntities.set(entity.id, entity); this.auditEvent('own_entity.created', 'own_entity', entity.id, actor)
    return entity
  }
  async updateOwnEntity(id: string, input: OwnEntityInput & { status: OwnEntity['status'] }, actor: RicherActor) {
    const current = this.ownEntities.get(id)
    if (!current) throw new HttpError(404, '自有主体不存在')
    const entity = this.buildOwnEntity(id, input, current.createdAt)
    if ([...this.ownEntities.values()].some((row) => row.id !== id && (row.name === entity.name || (entity.taxId && row.taxId === entity.taxId)))) throw new HttpError(409, '自有主体名称或税号已存在')
    if (entity.status === 'inactive' && [...this.legalContracts.values()].some((contract) => contract.ownEntityId === id && contract.status === 'effective')) throw new HttpError(409, '自有主体仍被生效合同作为抬头使用，不能停用')
    this.ownEntities.set(id, entity); this.auditEvent('own_entity.updated', 'own_entity', id, actor)
    return entity
  }
  async updateOwnEntityBusinessSettings(id: string, input: OwnEntityBusinessSettingsInput, actor: RicherActor) {
    const current = this.ownEntities.get(id)
    if (!current) throw new HttpError(404, '自有主体不存在')
    const status = input.status ?? current.status
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '自有主体状态无效')
    if (status === 'inactive' && [...this.legalContracts.values()].some((contract) => contract.ownEntityId === id && contract.status === 'effective')) throw new HttpError(409, '自有主体仍被生效合同作为抬头使用，不能停用')
    const entity = { ...current, status, updatedAt: new Date().toISOString() }
    this.ownEntities.set(id, entity)
    this.auditEvent('own_entity.updated', 'own_entity', id, actor)
    return entity
  }
  async deleteOwnEntity(id: string, actor: RicherActor) {
    if (!this.ownEntities.has(id)) throw new HttpError(404, '自有主体不存在')
    if ([...this.legalContracts.values()].some((contract) => contract.ownEntityId === id || contract.revisions.some((revision) => revision.ownEntityId === id))) throw new HttpError(409, '自有主体已有合同引用，不能删除')
    this.ownEntities.delete(id)
    this.auditEvent('own_entity.deleted', 'own_entity', id, actor)
  }
  private buildOwnEntity(id: string, input: OwnEntityInput, createdAt = new Date().toISOString()): OwnEntity {
    const status = input.status ?? 'active'
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '自有主体状态无效')
    return { id, name: cleanText(input.name, '主体名称'), shortName: input.shortName?.trim() || null, taxId: input.taxId?.trim() || null, status, createdAt, updatedAt: new Date().toISOString() }
  }
  async listProducts() { return [...this.products.values()].sort((a, b) => a.code.localeCompare(b.code, 'zh-CN')) }
  async createProduct(input: CreateProductInput, actor: RicherActor) {
    const product = this.buildProduct(randomUUID(), nextProductCode([...this.products.values()].map((row) => row.code)), input)
    this.products.set(product.id, product); this.auditEvent('product.created', 'product', product.id, actor)
    return product
  }
  async updateProduct(id: string, input: UpdateProductInput, actor: RicherActor) {
    const current = this.products.get(id)
    if (!current) throw new HttpError(404, '产品不存在')
    const product = this.buildProduct(id, current.code, input, current.createdAt)
    this.products.set(id, product)
    for (const [dealId, deal] of this.deals) if (deal.productId === id) this.deals.set(dealId, { ...deal, productName: product.name, updatedAt: new Date().toISOString() })
    this.auditEvent('product.updated', 'product', id, actor)
    return product
  }
  async updateProductBusinessSettings(id: string, input: ProductBusinessSettingsInput, actor: RicherActor) {
    const current = this.products.get(id)
    if (!current) throw new HttpError(404, '产品不存在')
    const categoryId = input.categoryId ?? current.categoryId
    const category = this.categories.get(categoryId)
    if (!category || category.status !== 'active') throw new HttpError(400, '请选择有效品类')
    const status = input.status ?? current.status
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '产品状态无效')
    const product = { ...current, categoryId, status, updatedAt: new Date().toISOString() }
    this.products.set(id, product)
    this.auditEvent('product.updated', 'product', id, actor)
    return product
  }
  async deleteProduct(id: string, actor: RicherActor) {
    if (!this.products.has(id)) throw new HttpError(404, '产品不存在')
    if ([...this.deals.values()].some((deal) => deal.productId === id) || [...this.legalContracts.values()].some((contract) => contract.productIds.includes(id) || contract.revisions.some((revision) => revision.productIds.includes(id)))) throw new HttpError(409, '产品已有业务或合同引用，不能删除')
    this.products.delete(id)
    this.auditEvent('product.deleted', 'product', id, actor)
  }
  private buildProduct(id: string, code: string, input: CreateProductInput & { status?: Product['status'] }, createdAt = new Date().toISOString()): Product {
    const category = this.categories.get(input.categoryId)
    if (!category || category.status !== 'active') throw new HttpError(400, '请选择有效品类')
    const status = input.status ?? 'active'
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '产品状态无效')
    return { id, code, name: cleanText(input.name, '品名'), categoryId: category.id, specification: input.specification?.trim() || null, status, createdAt, updatedAt: new Date().toISOString() }
  }

  async createParty(input: CreatePartyInput, actor: RicherActor) {
    const name = cleanText(input.name, '往来单位名称')
    if (!Array.isArray(input.roles) || input.roles.length === 0 || input.roles.some((role) => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
    if ([...this.parties.values()].some((party) => party.name === name || (input.taxId && party.taxId === input.taxId.trim()))) throw new HttpError(409, '往来单位名称或税号已存在')
    let customerGroup = input.customerGroupId ? this.customerGroups.get(input.customerGroupId) : undefined
    if (input.roles.includes('customer') && !input.customerGroupId) {
      customerGroup = [...this.customerGroups.values()].find((row) => row.name === name)
      if (!customerGroup) {
        const now = new Date().toISOString()
        customerGroup = { id: randomUUID(), name, status: 'active', createdAt: now, updatedAt: now }
        this.customerGroups.set(customerGroup.id, customerGroup)
      }
    }
    if (input.roles.includes('customer') && (!customerGroup || customerGroup.status !== 'active')) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
    if (!input.roles.includes('customer') && input.customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
    const now = new Date().toISOString()
    const party: Party = {
      id: randomUUID(), name, taxId: input.taxId?.trim() || null, customerGroupId: customerGroup?.id ?? null, customerGroupName: customerGroup?.name ?? null, roles: [...new Set(input.roles)],
      contactName: input.contactName?.trim() || null, contactPhone: input.contactPhone?.trim() || null,
      status: 'active', createdAt: now, updatedAt: now,
    }
    this.parties.set(party.id, party)
    this.auditEvent('party.created', 'party', party.id, actor)
    return party
  }

  async updateParty(id: string, input: UpdatePartyInput, actor: RicherActor) {
    const party = this.parties.get(id)
    if (!party) throw new HttpError(404, '往来单位不存在')
    const name = cleanText(input.name, '往来单位名称')
    const roles = [...new Set(input.roles)]
    if (!roles.length || roles.some((role) => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
    if (input.status !== 'active' && input.status !== 'inactive') throw new HttpError(400, '往来单位状态无效')
    if ([...this.parties.values()].some((row) => row.id !== id && (row.name === name || (input.taxId?.trim() && row.taxId === input.taxId.trim())))) throw new HttpError(409, '往来单位名称或税号已存在')
    const customerGroup = input.customerGroupId ? this.customerGroups.get(input.customerGroupId) : undefined
    if (roles.includes('customer') && (!customerGroup || customerGroup.status !== 'active')) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
    if (!roles.includes('customer') && input.customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
    if (party.customerGroupId && party.customerGroupId !== customerGroup?.id && [...this.legalContracts.values()].some((contract) => contract.direction === 'sale' && contract.partyId === id)) throw new HttpError(409, '该往来单位已有销售合同，不能更换客户集团')
    const referencedRoles = new Set<PartyRole>()
    for (const deal of this.deals.values()) for (const terms of deal.terms) {
      if (terms.purchasePartyId === id) referencedRoles.add('supplier')
      if (terms.salePartyId === id) referencedRoles.add('customer')
    }
    if ([...this.deals.values()].some(deal => deal.customerPartyId === id)) referencedRoles.add('customer')
    if ([...this.customerTitles.values()].some((title) => title.customerPartyId === id)) referencedRoles.add('customer')
    if ([...this.freight.values()].some((row) => row.carrierPartyId === id)) referencedRoles.add('carrier')
    if ([...referencedRoles].some((role) => !roles.includes(role))) throw new HttpError(409, '已被业务引用的单位角色不能移除')
    if (input.status === 'inactive' && ([...this.deals.values()].some((deal) => deal.status === 'active' && (deal.customerPartyId === id || deal.terms.some((terms) => terms.purchasePartyId === id || terms.salePartyId === id))) || [...this.legalContracts.values()].some((contract) => contract.partyId === id && contract.status === 'effective'))) throw new HttpError(409, '存在进行中业务或生效合同，不能停用该单位')
    Object.assign(party, { name, taxId: input.taxId?.trim() || null, customerGroupId: customerGroup?.id ?? null, customerGroupName: customerGroup?.name ?? null, roles, contactName: input.contactName?.trim() || null, contactPhone: input.contactPhone?.trim() || null, status: input.status, updatedAt: new Date().toISOString() })
    this.auditEvent('party.updated', 'party', party.id, actor)
    return party
  }
  async updatePartyBusinessSettings(id: string, input: PartyBusinessSettingsInput, actor: RicherActor) {
    const party = this.parties.get(id)
    if (!party) throw new HttpError(404, '往来单位不存在')
    const roles = input.roles ?? party.roles
    if (!roles.length || roles.some((role) => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
    const customerGroupId = input.customerGroupId === undefined ? party.customerGroupId : input.customerGroupId
    const customerGroup = customerGroupId ? this.customerGroups.get(customerGroupId) : undefined
    if (roles.includes('customer') && (!customerGroup || customerGroup.status !== 'active')) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
    if (!roles.includes('customer') && customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
    if (party.customerGroupId && party.customerGroupId !== customerGroup?.id && [...this.legalContracts.values()].some((contract) => contract.direction === 'sale' && contract.partyId === id)) throw new HttpError(409, '该往来单位已有销售合同，不能更换客户集团')
    const referencedRoles = new Set<PartyRole>()
    for (const deal of this.deals.values()) for (const terms of deal.terms) {
      if (terms.purchasePartyId === id) referencedRoles.add('supplier')
      if (terms.salePartyId === id) referencedRoles.add('customer')
    }
    if ([...this.deals.values()].some(deal => deal.customerPartyId === id)) referencedRoles.add('customer')
    if ([...this.customerTitles.values()].some((title) => title.customerPartyId === id)) referencedRoles.add('customer')
    if ([...this.freight.values()].some((row) => row.carrierPartyId === id)) referencedRoles.add('carrier')
    if ([...referencedRoles].some((role) => !roles.includes(role))) throw new HttpError(409, '已被业务引用的单位角色不能移除')
    const status = input.status ?? party.status
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '往来单位状态无效')
    if (status === 'inactive' && ([...this.deals.values()].some((deal) => deal.status === 'active' && (deal.customerPartyId === id || deal.terms.some((terms) => terms.purchasePartyId === id || terms.salePartyId === id))) || [...this.legalContracts.values()].some((contract) => contract.partyId === id && contract.status === 'effective'))) throw new HttpError(409, '存在进行中业务或生效合同，不能停用该单位')
    Object.assign(party, { customerGroupId: customerGroup?.id ?? null, customerGroupName: customerGroup?.name ?? null, roles: [...new Set(roles)], contactName: input.contactName === undefined ? party.contactName : input.contactName, contactPhone: input.contactPhone === undefined ? party.contactPhone : input.contactPhone, status, updatedAt: new Date().toISOString() })
    this.auditEvent('party.updated', 'party', party.id, actor)
    return party
  }

  async deleteParty(id: string, actor: RicherActor) {
    if (!this.parties.has(id)) throw new HttpError(404, '往来单位不存在')
    const referenced = [...this.deals.values()].some((deal) => deal.customerPartyId === id || deal.terms.some((terms) => terms.purchasePartyId === id || terms.salePartyId === id))
      || [...this.legalContracts.values()].some((contract) => contract.partyId === id || contract.revisions.some((revision) => revision.partyId === id))
      || [...this.customerTitles.values()].some((title) => title.customerPartyId === id)
      || [...this.freight.values()].some((row) => row.carrierPartyId === id)
      || [...this.settlements.values()].some((period) => period.partyId === id)
      || [...this.documents.values()].some((document) => document.linkedType === 'party' && document.linkedId === id)
    if (referenced) throw new HttpError(409, '往来单位已有业务、合同、对账或文件引用，不能删除')
    this.parties.delete(id)
    this.auditEvent('party.deleted', 'party', id, actor)
  }

  async listCustomerTitles(_actor: RicherActor, customerPartyId?: string) {
    return [...this.customerTitles.values()].filter((title) => !customerPartyId || title.customerPartyId === customerPartyId).sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  }

  async createCustomerTitle(input: CustomerTitleInput, actor: RicherActor) {
    const customer = this.requiredPartyRole(cleanText(input.customerPartyId, '客户', 120), 'customer')
    const name = cleanText(input.name, '客户抬头')
    const taxId = input.taxId?.trim() || null
    if ([...this.customerTitles.values()].some((title) => (title.customerPartyId === customer.id && title.name === name) || (taxId && title.taxId === taxId))) throw new HttpError(409, '该客户抬头或税号已存在')
    const now = new Date().toISOString()
    const title: CustomerTitle = { id: randomUUID(), customerPartyId: customer.id, name, taxId, status: 'active', createdAt: now, updatedAt: now }
    this.customerTitles.set(title.id, title)
    this.auditEvent('customer_title.created', 'customer_title', title.id, actor)
    return title
  }

  async updateCustomerTitle(id: string, input: CustomerTitleInput & { status: CustomerTitle['status'] }, actor: RicherActor) {
    const current = this.customerTitles.get(id)
    if (!current) throw new HttpError(404, '客户抬头不存在')
    if (input.customerPartyId !== current.customerPartyId) throw new HttpError(409, '客户抬头创建后不能改归属客户')
    this.requiredPartyRole(current.customerPartyId, 'customer')
    if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '客户抬头状态无效')
    if (input.status === 'inactive' && [...this.legalContracts.values()].some((contract) => contract.customerTitleId === id && contract.status === 'effective')) throw new HttpError(409, '客户抬头仍被生效合同使用，不能停用')
    const name = cleanText(input.name, '客户抬头')
    const taxId = input.taxId?.trim() || null
    if ((name !== current.name || taxId !== current.taxId) && [...this.legalContracts.values()].some((contract) => contract.customerTitleId === id)) throw new HttpError(409, '客户抬头已有合同引用，不能修改名称或税号；请新增抬头')
    if ([...this.customerTitles.values()].some((title) => title.id !== id && ((title.customerPartyId === current.customerPartyId && title.name === name) || (taxId && title.taxId === taxId)))) throw new HttpError(409, '该客户抬头或税号已存在')
    const title = { ...current, name, taxId, status: input.status, updatedAt: new Date().toISOString() }
    this.customerTitles.set(id, title)
    this.auditEvent('customer_title.updated', 'customer_title', id, actor)
    return title
  }

  async deleteCustomerTitle(id: string, actor: RicherActor) {
    if (!this.customerTitles.has(id)) throw new HttpError(404, '客户抬头不存在')
    if ([...this.legalContracts.values()].some((contract) => contract.customerTitleId === id || contract.revisions.some((revision) => revision.customerTitleId === id))) throw new HttpError(409, '客户抬头已有合同引用，不能删除')
    this.customerTitles.delete(id)
    this.auditEvent('customer_title.deleted', 'customer_title', id, actor)
  }

  private presentDeal(deal: TradeDeal): TradeDeal {
    if (!deal.folioReferences?.length) return deal
    const name = (table: FolioReferenceSnapshot['sourceTable'], id: string | null, fallback: string | null) => {
      const reference = deal.folioReferences?.find(item => item.sourceTable === table && item.sourceRecordId === id)
      return reference ? reference.fields.name?.trim() || '当时名称未记录' : fallback
    }
    return { ...deal, productName: name('products', deal.productId, deal.productName), customerGroupName: name('customer_groups', deal.customerGroupId, deal.customerGroupName), customerName: name('parties', deal.customerPartyId, deal.customerName) }
  }
  async listDeals(actor: RicherActor) { return [...this.deals.values()].filter((deal) => this.visibleDeal(deal, actor)).map(deal => this.presentDeal(deal)) }
  async getDeal(id: string, actor: RicherActor) { const deal = this.deals.get(id); return deal && this.visibleDeal(deal, actor) ? this.presentDeal(deal) : null }

  async createDeal(input: CreateTradeDealInput, actor: RicherActor) {
    const legacyCustomer = input.customerPartyId ? this.requiredPartyRole(input.customerPartyId, 'customer') : undefined
    const portfolio = this.businessPortfolios.get(cleanText(input.businessPortfolioId ?? '', '业务组', 120))
    if (!portfolio || portfolio.status !== 'active') throw new HttpError(400, '请选择启用的业务组')
    const customerGroup = this.customerGroups.get(portfolio.customerGroupId)
    if (!customerGroup || customerGroup.status !== 'active') throw new HttpError(400, '请选择启用的客户集团')
    if (input.customerGroupId && input.customerGroupId !== customerGroup.id) throw new HttpError(400, '客户集团必须与业务组归属一致')
    if (legacyCustomer && legacyCustomer.customerGroupId !== customerGroup.id) throw new HttpError(400, '客户往来单位必须属于业务组的客户集团')
    const prefix = dealCodePrefix(new Date(), customerGroup.name)
    const code = nextDealCode(prefix, [...this.deals.values()].map((deal) => deal.code))
    const product = this.products.get(cleanText(input.productId, '品名', 120))
    if (!product || product.status !== 'active') throw new HttpError(400, '请选择启用的品名')
    const category = this.categories.get(product.categoryId)
    if (!category || category.status !== 'active') throw new HttpError(400, '所选品名未归入启用的品类')
    const ownerAuthUserId = actor.role === 'sales' ? actor.authUserId : cleanText(input.ownerAuthUserId ?? actor.authUserId, '负责人')
    const now = new Date().toISOString()
    const deal: TradeDeal = {
      id: randomUUID(), code, productId: product.id, productName: product.name, category: category.name, customerGroupId: customerGroup.id, customerGroupName: customerGroup.name, customerPartyId: input.customerPartyId ?? null, customerName: input.customerPartyId ? this.parties.get(input.customerPartyId)?.name ?? null : null, ownerAuthUserId,
      businessPortfolioId: portfolio.id, businessPortfolioName: portfolio.name,
      committedQuantity: null, executionStartDate: null, executionEndDate: null,
      currency: null, status: 'active', currentTermsVersion: 0, ...(input.folioReferences?.length ? { folioReferences: structuredClone(input.folioReferences) } : {}), terms: [],
      createdAt: now, updatedAt: now,
    }
    this.deals.set(deal.id, deal)
    this.auditEvent('trade_deal.created', 'trade_deal', deal.id, actor)
    return this.presentDeal(deal)
  }

  async updateDeal(id: string, input: UpdateTradeDealInput, actor: RicherActor) {
    const deal = this.requiredDeal(id, actor)
    if (deal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以编辑')
    let customerGroupId = deal.customerGroupId
    let customerGroupName = deal.customerGroupName
    let businessPortfolioId = deal.businessPortfolioId
    let businessPortfolioName = deal.businessPortfolioName
    let ownerAuthUserId = deal.ownerAuthUserId
    let productId = deal.productId
    let productName = deal.productName
    let customerPartyId = deal.customerPartyId
    let customerName = deal.customerName
    let category = deal.category
    if (input.businessPortfolioId !== undefined) {
      const portfolio = this.businessPortfolios.get(cleanText(input.businessPortfolioId, '业务组', 120))
      if (!portfolio) throw new HttpError(400, '业务组不存在')
      const moving = portfolio.id !== deal.businessPortfolioId
      if (moving && portfolio.status !== 'active') throw new HttpError(409, '归档业务组不能接收业务')
      if (deal.customerGroupId && portfolio.customerGroupId !== deal.customerGroupId) throw new HttpError(409, '业务只能移动到同一客户集团的业务组')
      if (!deal.customerGroupId) {
        if (actor.role !== 'admin' && actor.role !== 'finance') throw new HttpError(403, '只有管理员或财务可以为历史业务补绑客户集团')
        const group = this.customerGroups.get(portfolio.customerGroupId)
        if (!group || group.status !== 'active') throw new HttpError(400, '请选择启用的客户集团')
        const saleContracts = [...this.legalContracts.values()].filter(contract => contract.dealId === deal.id && contract.direction === 'sale')
        const historicalSalePartyIds = [
          ...(deal.customerPartyId ? [deal.customerPartyId] : []),
          ...deal.terms.map(terms => terms.salePartyId),
          ...saleContracts.flatMap(contract => [contract.partyId, ...contract.revisions.map(revision => revision.partyId)]),
        ]
        if (historicalSalePartyIds.some(partyId => this.parties.get(partyId)?.customerGroupId !== group.id)) throw new HttpError(409, '所选客户集团与历史销售往来单位不一致，不能补绑')
        customerGroupId = group.id
        customerGroupName = group.name
      }
      businessPortfolioId = portfolio.id
      businessPortfolioName = portfolio.name
    }
    if (input.customerGroupId !== undefined && input.customerGroupId !== customerGroupId) throw new HttpError(400, '客户集团必须与业务组归属一致')
    if (input.customerPartyId !== undefined) {
      const legacyCustomer = this.requiredPartyRole(input.customerPartyId, 'customer')
      if (legacyCustomer.customerGroupId !== customerGroupId) throw new HttpError(400, '客户往来单位必须属于业务组的客户集团')
    }
    if (input.ownerAuthUserId !== undefined) {
      if (actor.role === 'sales') throw new HttpError(403, '业务员不能更换业务负责人')
      ownerAuthUserId = cleanText(input.ownerAuthUserId, '负责人')
    }
    if (input.productId !== undefined && input.productId !== deal.productId) {
      if ([...this.legalContracts.values()].some(contract => contract.dealId === deal.id) || [...this.executions.values()].some(execution => execution.dealId === deal.id) || [...this.settlements.values()].some(period => period.dealId === deal.id)) throw new HttpError(409, '已有合同、执行或结算证据的业务不能更换品名')
      const product = this.products.get(cleanText(input.productId, '品名', 120))
      if (!product || product.status !== 'active') throw new HttpError(400, '请选择启用的品名')
      const productCategory = this.categories.get(product.categoryId)
      if (!productCategory || productCategory.status !== 'active') throw new HttpError(400, '所选品名未归入启用品类')
      productId = product.id
      productName = product.name
      category = productCategory.name
    }
    if (input.customerPartyId !== undefined) { customerPartyId = input.customerPartyId; customerName = customerPartyId ? this.parties.get(customerPartyId)?.name ?? null : null }
    Object.assign(deal, { customerGroupId, customerGroupName, businessPortfolioId, businessPortfolioName, customerPartyId, customerName, ownerAuthUserId, productId, productName, category, ...(input.folioReferences !== undefined ? { folioReferences: structuredClone(input.folioReferences) } : {}), updatedAt: new Date().toISOString() })
    this.auditEvent('trade_deal.updated', 'trade_deal', deal.id, actor)
    return this.presentDeal(deal)
  }

  async deleteDeal(id: string, actor: RicherActor) {
    const deal = this.requiredDeal(id, actor)
    if (deal.status !== 'active') throw new HttpError(409, '只有进行中的空业务可以删除')
    const hasEvidence = deal.currentTermsVersion > 0
      || deal.terms.length > 0
      || [...this.legalContracts.values()].some((contract) => contract.dealId === id)
      || [...this.executions.values()].some((execution) => execution.dealId === id)
      || [...this.settlements.values()].some((period) => period.dealId === id)
      || [...this.documents.values()].some((document) => document.linkedType === 'trade_deal' && document.linkedId === id)
    if (hasEvidence) throw new HttpError(409, '业务已有合同、订单、对账或文件，不能删除')
    this.deals.delete(id)
    this.auditEvent('trade_deal.deleted', 'trade_deal', id, actor)
  }

  async archiveDeal(id: string, actor: RicherActor) {
    const deal = this.requiredDeal(id, actor)
    if (deal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以归档')
    deal.status = 'closed'
    deal.updatedAt = new Date().toISOString()
    this.auditEvent('trade_deal.archived', 'trade_deal', id, actor)
    return deal
  }

  async listExecutions(actor: RicherActor, dealId?: string) {
    return [...this.executions.values()].filter((execution) => (!dealId || execution.dealId === dealId) && this.visibleDeal(this.deals.get(execution.dealId)!, actor))
  }

  async createExecution(input: CreateExecutionInput, actor: RicherActor) {
    const key = cleanText(input.idempotencyKey, 'Idempotency-Key', 160)
    const fingerprint = this.requestFingerprint({ ...input, idempotencyKey: undefined })
    const prior = this.replay('execution', key, actor, fingerprint)
    if (prior) return this.executions.get(prior.id)!
    const deal = this.requiredDeal(input.dealId, actor)
    if (deal.status !== 'active') throw new HttpError(409, '仅进行中的业务可以录入执行')
    if (!deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能登记订单')
    if (input.purchaseExecutionBasisId || input.saleExecutionBasisId) {
      if (!input.purchaseExecutionBasisId || !input.saleExecutionBasisId) throw new HttpError(400, '必须同时选择采购执行依据和销售执行依据')
      const purchaseBasis = this.executionBases.get(input.purchaseExecutionBasisId)
      const saleBasis = this.executionBases.get(input.saleExecutionBasisId)
      const purchase = purchaseBasis ? this.legalContracts.get(purchaseBasis.contractId) : null
      const sale = saleBasis ? this.legalContracts.get(saleBasis.contractId) : null
      if (!purchaseBasis || !saleBasis || !purchase || !sale || purchase.dealId !== deal.id || sale.dealId !== deal.id || purchase.direction !== 'purchase' || sale.direction !== 'sale' || purchaseBasis.entryStatus !== 'completed' || saleBasis.entryStatus !== 'completed') throw new HttpError(400, '所选采购或销售执行依据与业务不匹配')
      if (this.parties.get(sale.partyId)?.customerGroupId !== deal.customerGroupId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
      if (![...this.contractLinks.values()].some((row) => row.purchaseContractId === purchase.id && row.saleContractId === sale.id)) throw new HttpError(409, '请先在合同台账确认所选采购合同和销售合同的背靠背关系')
      const date = dateValue(input.executionDate, '执行日期')
      assertContractExecutableOn(purchase, [...this.contractLegalEvents.values()].filter((event) => event.contractId === purchase.id), date)
      assertContractExecutableOn(sale, [...this.contractLegalEvents.values()].filter((event) => event.contractId === sale.id), date)
      if ((purchaseBasis.validFrom && date < purchaseBasis.validFrom) || (purchaseBasis.validTo && date > purchaseBasis.validTo) || (saleBasis.validFrom && date < saleBasis.validFrom) || (saleBasis.validTo && date > saleBasis.validTo)) throw new HttpError(400, '订单履行日期不在所选执行依据期间')
      const purchaseInterval = priceIntervalAppliesOn(purchaseBasis, date)
      const saleInterval = priceIntervalAppliesOn(saleBasis, date)
      if (!purchaseInterval || !saleInterval) throw new HttpError(409, '订单履行日期没有唯一有效的采购或销售价格区间')
      if (!purchaseBasis.quantity || !saleBasis.quantity || !purchaseBasis.quantityUnit || purchaseBasis.quantityUnit !== saleBasis.quantityUnit || !purchaseInterval.currency || purchaseInterval.currency !== saleInterval.currency || !purchaseInterval.taxBasis || !saleInterval.taxBasis || !purchaseInterval.priceBasis || !saleInterval.priceBasis) throw new HttpError(409, '所选执行依据的币种、数量单位或价格条款不完整/不一致')
      if ([...this.settlements.values()].some((period) => period.currentRevision > 0 && (period.contractId === purchase.id || period.contractId === sale.id) && date >= period.periodStart && date <= period.periodEnd)) throw new HttpError(409, '所选合同对应期间已确认结算，不能新增订单')
      const quantity = decimal(input.quantity, '执行数量', true, 3)
      const purchaseConsumed = sumDecimals([...this.executions.values()].filter((row) => row.purchaseExecutionBasisId === purchaseBasis.id).map((row) => DecimalValue.parse(row.quantity)))
      const saleConsumed = sumDecimals([...this.executions.values()].filter((row) => row.saleExecutionBasisId === saleBasis.id).map((row) => DecimalValue.parse(row.quantity)))
      if (purchaseConsumed.add(quantity).isGreaterThan(DecimalValue.parse(purchaseBasis.quantity))) throw new HttpError(409, '订单数量超过采购执行依据的剩余数量')
      if (saleConsumed.add(quantity).isGreaterThan(DecimalValue.parse(saleBasis.quantity))) throw new HttpError(409, '订单数量超过销售执行依据的剩余数量')
      const purchaseUnitPrice = effectiveContractUnitPrice({ ...purchaseInterval, quantity: purchaseBasis.quantity })
      const saleUnitPrice = effectiveContractUnitPrice({ ...saleInterval, quantity: saleBasis.quantity })
      if (!purchaseUnitPrice || !saleUnitPrice) throw new HttpError(409, '所选价格区间无法形成订单计价依据')
      const id = randomUUID()
      const candidate = { id, quantity: quantity.toString(3) }
      const purchaseExecutions = [...this.executions.values()].filter((row) => row.purchasePriceIntervalId === purchaseInterval.id).map((row) => ({ id: row.id, quantity: row.quantity }))
      const saleExecutions = [...this.executions.values()].filter((row) => row.salePriceIntervalId === saleInterval.id).map((row) => ({ id: row.id, quantity: row.quantity }))
      const affectedExecutionIds = new Set([...purchaseExecutions, ...saleExecutions].map((row) => row.id))
      const touchesConfirmedSettlement = [...this.settlements.values()].some((period) =>
        period.revisions.some((revision) => revision.status === 'confirmed'
          && revision.lines.some((line) => affectedExecutionIds.has(line.executionId))),
      )
      if (touchesConfirmedSettlement) {
        const reallocates = purchaseInterval.pricingMode === 'total_amount' || saleInterval.pricingMode === 'total_amount' || purchaseInterval.directCosts.length > 0 || saleInterval.directCosts.length > 0
        if (reallocates) throw new HttpError(409, '所选价格区间已有已确认结算的订单，不能新增会重分摊历史金额的订单')
      }
      const nextPurchaseExecutions = [...purchaseExecutions, candidate]
      const nextSaleExecutions = [...saleExecutions, candidate]
      const purchaseAmounts = totalPriceAllocations({ ...purchaseInterval, quantity: purchaseBasis.quantity }, nextPurchaseExecutions)
      const saleAmounts = totalPriceAllocations({ ...saleInterval, quantity: saleBasis.quantity }, nextSaleExecutions)
      const purchaseDirect = directCostAllocations({ ...purchaseInterval, quantity: purchaseBasis.quantity }, nextPurchaseExecutions)
      const saleDirect = directCostAllocations({ ...saleInterval, quantity: saleBasis.quantity }, nextSaleExecutions)
      const allocatedDirectCostAmount = DecimalValue.parse(purchaseDirect.get(id) ?? '0').add(DecimalValue.parse(saleDirect.get(id) ?? '0')).toString(2)
      const snapshot = businessProfitSnapshot({ executionId: id, dealId: deal.id, termsVersion: null, taxBasis: saleInterval.taxBasis, quantity: quantity.toString(3), committedQuantity: saleBasis.quantity, purchaseUnitPrice, saleUnitPrice, purchaseCostAmount: purchaseAmounts?.get(id), revenueAmount: saleAmounts?.get(id), purchasePriceBasis: purchaseInterval.priceBasis, salePriceBasis: saleInterval.priceBasis, directCosts: [...purchaseInterval.directCosts, ...saleInterval.directCosts], allocatedDirectCostAmount })
      const execution: Execution = {
        id, dealId: deal.id, termsVersion: null, purchaseContractId: purchase.id, saleContractId: sale.id, purchaseContractRevisionId: purchaseInterval.contractRevisionId, saleContractRevisionId: saleInterval.contractRevisionId,
        purchaseExecutionBasisId: purchaseBasis.id, saleExecutionBasisId: saleBasis.id, purchasePriceIntervalId: purchaseInterval.id, salePriceIntervalId: saleInterval.id,
        executionDate: date, quantity: quantity.toString(3), reference: input.reference?.trim() || '', status: 'posted', createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString(), profitSnapshot: snapshot,
      }
      this.executions.set(id, execution)
      const directAllocationFor = (row: Execution, direction: 'purchase' | 'sale') => {
        const intervalId = direction === 'purchase' ? row.purchasePriceIntervalId : row.salePriceIntervalId
        if (!intervalId) return '0'
        if (direction === 'purchase' && intervalId === purchaseInterval.id) return purchaseDirect.get(row.id) ?? '0'
        if (direction === 'sale' && intervalId === saleInterval.id) return saleDirect.get(row.id) ?? '0'
        const basisId = direction === 'purchase' ? row.purchaseExecutionBasisId : row.saleExecutionBasisId
        const basis = basisId ? this.executionBases.get(basisId) : undefined
        const interval = basis?.priceIntervals.find((candidateInterval) => candidateInterval.id === intervalId)
        if (!basis?.quantity || !interval) throw new HttpError(409, '历史订单冻结的执行依据或价格区间证据不完整')
        const sameInterval = [...this.executions.values()].filter((candidateExecution) => (direction === 'purchase' ? candidateExecution.purchasePriceIntervalId : candidateExecution.salePriceIntervalId) === intervalId)
        return directCostAllocations({ ...interval, quantity: basis.quantity }, sameInterval).get(row.id) ?? '0'
      }
      for (const previousId of affectedExecutionIds) {
        const previous = this.executions.get(previousId)!
        const nextPurchaseCost = previous.purchasePriceIntervalId === purchaseInterval.id ? purchaseAmounts?.get(previous.id) : undefined
        const nextRevenue = previous.salePriceIntervalId === saleInterval.id ? saleAmounts?.get(previous.id) : undefined
        const nextDirect = DecimalValue.parse(directAllocationFor(previous, 'purchase')).add(DecimalValue.parse(directAllocationFor(previous, 'sale'))).toString(2)
        this.refreshSnapshot(previous, { purchaseCostAmount: nextPurchaseCost, revenueAmount: nextRevenue, allocatedDirectCostAmount: nextDirect })
      }
      this.idempotency.set(`execution:${key}`, { type: 'execution', id, actorAuthUserId: actor.authUserId, fingerprint })
      this.auditEvent('execution.posted', 'execution', id, actor)
      return execution
    }
    if (input.purchaseContractId || input.saleContractId) {
      if (!input.purchaseContractId || !input.saleContractId) throw new HttpError(400, '必须同时选择采购合同和销售合同')
      const purchase = this.legalContracts.get(input.purchaseContractId); const sale = this.legalContracts.get(input.saleContractId)
      if (!purchase || !sale || purchase.dealId !== deal.id || sale.dealId !== deal.id || purchase.direction !== 'purchase' || sale.direction !== 'sale') throw new HttpError(400, '所选采购合同或销售合同与业务不匹配')
      if (deal.customerGroupId ? this.parties.get(sale.partyId)?.customerGroupId !== deal.customerGroupId : sale.partyId !== deal.customerPartyId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
      const hasMain = (contractId: string) => [...this.documents.values()].some((document) => document.linkedType === 'legal_contract' && document.linkedId === contractId && document.documentKind === 'main_contract' && document.isCurrent)
      if (purchase.status !== 'effective' || sale.status !== 'effective' || !hasMain(purchase.id) || !hasMain(sale.id)) throw new HttpError(409, '执行只能关联已生效且主件齐备的采购合同和销售合同')
      const purchaseUnitPrice = effectiveContractUnitPrice(purchase)
      const saleUnitPrice = effectiveContractUnitPrice(sale)
      if (!purchase.quantity || !sale.quantity || purchase.quantity !== sale.quantity || !purchase.quantityUnit || purchase.quantityUnit !== sale.quantityUnit || !purchase.currency || purchase.currency !== sale.currency || !purchaseUnitPrice || !saleUnitPrice || !purchase.taxBasis || !sale.taxBasis || !purchase.priceBasis || !sale.priceBasis || !purchase.executionStartDate || !purchase.executionEndDate || !sale.executionStartDate || !sale.executionEndDate) throw new HttpError(409, '所选合同条款不完整，或采购与销售合同的币种、数量单位、数量不一致')
      const date = dateValue(input.executionDate, '执行日期')
      if (date < purchase.executionStartDate || date > purchase.executionEndDate || date < sale.executionStartDate || date > sale.executionEndDate || (purchase.effectiveDate && date < purchase.effectiveDate) || (purchase.expiryDate && date > purchase.expiryDate) || (sale.effectiveDate && date < sale.effectiveDate) || (sale.expiryDate && date > sale.expiryDate)) throw new HttpError(400, '执行日期不在所选合同共同有效及履行区间')
      if ([...this.settlements.values()].some((period) => period.currentRevision > 0 && (period.contractId === purchase.id || period.contractId === sale.id) && date >= period.periodStart && date <= period.periodEnd)) throw new HttpError(409, '所选合同对应期间已确认结算，不能新增执行')
      const quantity = decimal(input.quantity, '执行数量', true, 3)
      if (![...this.contractLinks.values()].some((row) => row.purchaseContractId === purchase.id && row.saleContractId === sale.id)) throw new HttpError(409, '请先在合同台账确认所选采购合同和销售合同的背靠背关系')
      const purchaseConsumed = sumDecimals([...this.executions.values()].filter((row) => row.purchaseContractId === purchase.id).map((row) => DecimalValue.parse(row.quantity)))
      const saleConsumed = sumDecimals([...this.executions.values()].filter((row) => row.saleContractId === sale.id).map((row) => DecimalValue.parse(row.quantity)))
      if (purchaseConsumed.add(quantity).isGreaterThan(DecimalValue.parse(purchase.quantity))) throw new HttpError(409, '执行数量超过采购合同的剩余数量')
      if (saleConsumed.add(quantity).isGreaterThan(DecimalValue.parse(sale.quantity))) throw new HttpError(409, '执行数量超过销售合同的剩余数量')
      const id = randomUUID(); const directCosts = [...purchase.directCosts, ...sale.directCosts]
      const purchaseRevision = purchase.revisions.at(-1)!
      const saleRevision = sale.revisions.at(-1)!
      const candidate = { id, quantity: quantity.toString(3), purchaseContractRevisionId: purchaseRevision.id, saleContractRevisionId: saleRevision.id }
      const dealExecutions = [...this.executions.values()].filter((row) => row.dealId === deal.id)
      const purchaseReallocates = purchaseRevision.pricingMode === 'total_amount' || purchaseRevision.directCosts.some((cost) => DecimalValue.parse(cost.amount).isGreaterThan(DecimalValue.parse('0')))
      const saleReallocates = saleRevision.pricingMode === 'total_amount' || saleRevision.directCosts.some((cost) => DecimalValue.parse(cost.amount).isGreaterThan(DecimalValue.parse('0')))
      const affectedExecutionIds = new Set(dealExecutions.filter((row) => (purchaseReallocates && row.purchaseContractRevisionId === purchaseRevision.id) || (saleReallocates && row.saleContractRevisionId === saleRevision.id)).map((row) => row.id))
      if ([...this.settlements.values()].some((period) => period.revisions.some((revision) => revision.status === 'confirmed' && revision.lines.some((line) => affectedExecutionIds.has(line.executionId))))) throw new HttpError(409, '所选合同已有已确认结算的订单，不能新增会重分摊历史金额的订单')
      const revision = (revisionId: string) => [...this.legalContracts.values()].flatMap((contract) => contract.revisions).find((row) => row.id === revisionId)!
      const revisionExecutions = (direction: 'purchase' | 'sale', revisionId: string) => [
        ...dealExecutions.filter((row) => direction === 'purchase' ? row.purchaseContractRevisionId === revisionId : row.saleContractRevisionId === revisionId),
        ...((direction === 'purchase' ? candidate.purchaseContractRevisionId : candidate.saleContractRevisionId) === revisionId ? [candidate] : []),
      ]
      const purchaseExecutions = revisionExecutions('purchase', purchaseRevision.id)
      const saleExecutions = revisionExecutions('sale', saleRevision.id)
      const purchaseAmounts = totalPriceAllocations(purchaseRevision, purchaseExecutions)
      const saleAmounts = totalPriceAllocations(saleRevision, saleExecutions)
      const purchaseDirect = directCostAllocations(purchaseRevision, purchaseExecutions)
      const saleDirect = directCostAllocations(saleRevision, saleExecutions)
      const allocatedDirectCostAmount = DecimalValue.parse(purchaseDirect.get(id) ?? '0').add(DecimalValue.parse(saleDirect.get(id) ?? '0')).toString(2)
      const snapshot = businessProfitSnapshot({ executionId: id, dealId: deal.id, termsVersion: null, taxBasis: sale.taxBasis, quantity: quantity.toString(3), committedQuantity: sale.quantity, purchaseUnitPrice, saleUnitPrice, purchaseCostAmount: purchaseAmounts?.get(id), revenueAmount: saleAmounts?.get(id), purchasePriceBasis: purchase.priceBasis, salePriceBasis: sale.priceBasis, directCosts, allocatedDirectCostAmount })
      const execution: Execution = { id, dealId: deal.id, termsVersion: null, purchaseContractId: purchase.id, saleContractId: sale.id, purchaseContractRevisionId: purchaseRevision.id, saleContractRevisionId: saleRevision.id, executionDate: date, quantity: quantity.toString(3), reference: input.reference?.trim() || '', status: 'posted', createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString(), profitSnapshot: snapshot }
      this.executions.set(id, execution)
      const affected = dealExecutions.filter((row) => row.purchaseContractRevisionId === purchaseRevision.id || row.saleContractRevisionId === saleRevision.id)
      for (const previous of affected) {
        const previousPurchase = revision(previous.purchaseContractRevisionId!)
        const previousSale = revision(previous.saleContractRevisionId!)
        const previousPurchaseExecutions = revisionExecutions('purchase', previousPurchase.id)
        const previousSaleExecutions = revisionExecutions('sale', previousSale.id)
        const nextPurchaseCost = totalPriceAllocations(previousPurchase, previousPurchaseExecutions)?.get(previous.id)
        const nextRevenue = totalPriceAllocations(previousSale, previousSaleExecutions)?.get(previous.id)
        const nextDirectCost = DecimalValue.parse(directCostAllocations(previousPurchase, previousPurchaseExecutions).get(previous.id) ?? '0').add(DecimalValue.parse(directCostAllocations(previousSale, previousSaleExecutions).get(previous.id) ?? '0')).toString(2)
        if (previous.profitSnapshot.allocatedDirectCostAmount !== nextDirectCost || (nextPurchaseCost !== undefined && previous.profitSnapshot.purchaseCostAmount !== nextPurchaseCost) || (nextRevenue !== undefined && previous.profitSnapshot.revenueAmount !== nextRevenue)) {
          this.refreshSnapshot(previous, { allocatedDirectCostAmount: nextDirectCost, purchaseCostAmount: nextPurchaseCost, revenueAmount: nextRevenue })
        }
      }
      this.idempotency.set(`execution:${key}`, { type: 'execution', id, actorAuthUserId: actor.authUserId, fingerprint }); this.auditEvent('execution.posted', 'execution', id, actor)
      return execution
    }
    if (await this.isDealLocked(deal.id)) throw new HttpError(409, '已确认结算期间的业务不能新增执行')
    if (!deal.committedQuantity || !deal.executionStartDate || !deal.executionEndDate || deal.currentTermsVersion === 0) throw new HttpError(409, '请先在业务下完整建立采购合同和销售合同')
    const date = dateValue(input.executionDate, '执行日期')
    if (date < deal.executionStartDate || date > deal.executionEndDate) throw new HttpError(400, '执行日期不在业务执行区间')
    const quantity = decimal(input.quantity, '执行数量', true, 3)
    const consumed = sumDecimals([...this.executions.values()].filter((row) => row.dealId === deal.id).map((row) => DecimalValue.parse(row.quantity)))
    if (consumed.add(quantity).isGreaterThan(DecimalValue.parse(deal.committedQuantity))) throw new HttpError(409, '执行数量超过业务剩余数量')
    const terms = deal.terms.find((row) => row.version === deal.currentTermsVersion)!
    const id = randomUUID()
    const sameTermsExecutions = [...this.executions.values()].filter((row) => row.dealId === deal.id && row.termsVersion === terms.version)
    const directCostTotal = sumDecimals(terms.directCosts.map((cost) => DecimalValue.parse(cost.amount)))
    const accruedDirectCost = directCostTotal.multiply(sumDecimals([...sameTermsExecutions.map((row) => DecimalValue.parse(row.quantity)), quantity])).divide(DecimalValue.parse(deal.committedQuantity))
    const directAllocations = allocateMoneyByWeights(accruedDirectCost, [
      ...sameTermsExecutions.map((row) => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })),
      { key: id, weight: quantity },
    ])
    const snapshot = businessProfitSnapshot({
      executionId: id, dealId: deal.id, termsVersion: terms.version, taxBasis: terms.taxBasis,
      quantity: quantity.toString(3), committedQuantity: deal.committedQuantity,
      purchaseUnitPrice: terms.purchaseUnitPrice, saleUnitPrice: terms.saleUnitPrice,
      purchasePriceBasis: terms.purchasePriceBasis, salePriceBasis: terms.salePriceBasis, directCosts: terms.directCosts,
      allocatedDirectCostAmount: directAllocations.get(id),
    })
    const execution: Execution = { id, dealId: deal.id, termsVersion: terms.version, purchaseContractId: null, saleContractId: null, purchaseContractRevisionId: null, saleContractRevisionId: null, executionDate: date, quantity: quantity.toString(3), reference: input.reference?.trim() || '', status: 'posted', createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString(), profitSnapshot: snapshot }
    this.executions.set(id, execution)
    for (const previous of sameTermsExecutions) {
      const allocated = directAllocations.get(previous.id)!
      if (previous.profitSnapshot.allocatedDirectCostAmount !== allocated) this.refreshSnapshot(previous, { allocatedDirectCostAmount: allocated })
    }
    this.idempotency.set(`execution:${key}`, { type: 'execution', id, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('execution.posted', 'execution', id, actor)
    return execution
  }

  async listFreight(actor: RicherActor) {
    return [...this.freight.values()].flatMap((order) => {
      const allocations = order.allocations.filter((allocation) => {
        const execution = this.executions.get(allocation.executionId)
        return execution && this.visibleDeal(this.deals.get(execution.dealId)!, actor)
      })
      const amount = isGlobalReader(actor) ? order.amount : sumDecimals(allocations.map((allocation) => DecimalValue.parse(allocation.amount))).toString(2)
      return allocations.length ? [{ ...order, amount, allocations }] : []
    })
  }

  async createFreight(input: CreateFreightInput, actor: RicherActor) {
    const key = cleanText(input.idempotencyKey, 'Idempotency-Key', 160)
    if (!Array.isArray(input.executionIds)) throw new HttpError(400, 'executionIds 必须是数组')
    if (input.borneBy !== undefined && !['company', 'supplier', 'customer'].includes(input.borneBy)) throw new HttpError(400, 'borneBy 无效')
    const fingerprint = this.requestFingerprint({ ...input, executionIds: [...new Set(input.executionIds)].sort(), idempotencyKey: undefined })
    const prior = this.replay('freight', key, actor, fingerprint)
    if (prior) return this.freight.get(prior.id)!
    this.requiredPartyRole(input.carrierPartyId, 'carrier')
    const total = decimal(input.amount, '运费金额', true, 2)
    const ids = [...new Set(input.executionIds)].sort()
    if (ids.length === 0) throw new HttpError(400, '至少选择一条执行记录')
    const executions = ids.map((id) => {
      const execution = this.executions.get(id)
      if (!execution) throw new HttpError(404, '执行记录不存在')
      this.requiredDeal(execution.dealId, actor)
      return execution
    })
    if (new Set(executions.map((execution) => this.deals.get(execution.dealId)!.ownerAuthUserId)).size !== 1) throw new HttpError(400, '一张运费单不能跨业务负责人分摊')
    if (new Set(executions.map((execution) => execution.saleContractId ? this.legalContracts.get(execution.saleContractId)?.currency : this.deals.get(execution.dealId)!.currency)).size !== 1) throw new HttpError(400, '一张运费单不能跨币种分摊')
    if (executions.some((execution) => this.isExecutionLocked(execution))) throw new HttpError(409, '已确认结算期间禁止新增运费分摊')
    const shares = allocateMoneyByWeights(total, executions.map((execution) => ({ key: execution.id, weight: DecimalValue.parse(execution.quantity) })))
    const allocations = executions.map((execution) => ({ id: randomUUID(), executionId: execution.id, amount: shares.get(execution.id)!, basis: 'quantity' as const }))
    const order: FreightOrder = { id: randomUUID(), carrierPartyId: input.carrierPartyId, reference: cleanText(input.reference, '运费单号', 120), amount: total.toString(2), borneBy: input.borneBy ?? 'company', allocations, status: 'allocated', createdAt: new Date().toISOString(), ...(input.folioReferences?.length ? { folioReferences: structuredClone(input.folioReferences) } : {}) }
    this.freight.set(order.id, order)
    if (order.borneBy === 'company') {
      for (const execution of executions) this.refreshSnapshot(execution)
    }
    this.idempotency.set(`freight:${key}`, { type: 'freight', id: order.id, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('freight.allocated', 'freight_order', order.id, actor)
    return order
  }

  private refreshSnapshot(execution: Execution, overrides: { allocatedDirectCostAmount?: string; purchaseCostAmount?: string; revenueAmount?: string } = {}) {
    const deal = this.deals.get(execution.dealId)!
    if (execution.purchaseExecutionBasisId && execution.saleExecutionBasisId && execution.purchasePriceIntervalId && execution.salePriceIntervalId) {
      const purchaseBasis = this.executionBases.get(execution.purchaseExecutionBasisId)
      const saleBasis = this.executionBases.get(execution.saleExecutionBasisId)
      const purchase = purchaseBasis?.priceIntervals.find((interval) => interval.id === execution.purchasePriceIntervalId)
      const sale = saleBasis?.priceIntervals.find((interval) => interval.id === execution.salePriceIntervalId)
      if (!purchaseBasis?.quantity || !saleBasis?.quantity || !purchase || !sale || !purchase.taxBasis || !sale.taxBasis || !purchase.priceBasis || !sale.priceBasis) throw new HttpError(409, '订单冻结的执行依据或价格区间证据不完整')
      const purchaseUnitPrice = effectiveContractUnitPrice({ ...purchase, quantity: purchaseBasis.quantity })
      const saleUnitPrice = effectiveContractUnitPrice({ ...sale, quantity: saleBasis.quantity })
      if (!purchaseUnitPrice || !saleUnitPrice) throw new HttpError(409, '订单冻结的价格区间无法计价')
      const amounts = [...this.freight.values()].filter((order) => order.borneBy === 'company').flatMap((order) => order.allocations.filter((allocation) => allocation.executionId === execution.id).map((allocation) => allocation.amount))
      execution.profitSnapshot = businessProfitSnapshot({
        executionId: execution.id, dealId: deal.id, termsVersion: null, taxBasis: sale.taxBasis, quantity: execution.quantity, committedQuantity: saleBasis.quantity,
        purchaseUnitPrice, saleUnitPrice, purchaseCostAmount: purchase.pricingMode === 'total_amount' ? overrides.purchaseCostAmount ?? execution.profitSnapshot.purchaseCostAmount : undefined,
        revenueAmount: sale.pricingMode === 'total_amount' ? overrides.revenueAmount ?? execution.profitSnapshot.revenueAmount : undefined,
        purchasePriceBasis: purchase.priceBasis, salePriceBasis: sale.priceBasis, companyFreightAmounts: amounts, directCosts: [...purchase.directCosts, ...sale.directCosts],
        allocatedDirectCostAmount: overrides.allocatedDirectCostAmount ?? execution.profitSnapshot.allocatedDirectCostAmount, revision: execution.profitSnapshot.revision + 1,
      })
      return
    }
    if (execution.purchaseContractId && execution.saleContractId && execution.purchaseContractRevisionId && execution.saleContractRevisionId) {
      const purchase = this.legalContracts.get(execution.purchaseContractId)?.revisions.find((revision) => revision.id === execution.purchaseContractRevisionId)
      const sale = this.legalContracts.get(execution.saleContractId)?.revisions.find((revision) => revision.id === execution.saleContractRevisionId)
      const purchaseUnitPrice = purchase ? effectiveContractUnitPrice(purchase) : null
      const saleUnitPrice = sale ? effectiveContractUnitPrice(sale) : null
      if (!purchase?.quantity || !purchaseUnitPrice || !purchase.priceBasis || !sale?.quantity || !saleUnitPrice || !sale.priceBasis || !sale.taxBasis) throw new HttpError(409, '执行关联的合同修订证据不完整')
      const amounts = [...this.freight.values()].filter((order) => order.borneBy === 'company').flatMap((order) => order.allocations.filter((allocation) => allocation.executionId === execution.id).map((allocation) => allocation.amount))
      execution.profitSnapshot = businessProfitSnapshot({ executionId: execution.id, dealId: deal.id, termsVersion: null, taxBasis: sale.taxBasis, quantity: execution.quantity, committedQuantity: sale.quantity, purchaseUnitPrice, saleUnitPrice, purchaseCostAmount: purchase.pricingMode === 'total_amount' ? overrides.purchaseCostAmount ?? execution.profitSnapshot.purchaseCostAmount : undefined, revenueAmount: sale.pricingMode === 'total_amount' ? overrides.revenueAmount ?? execution.profitSnapshot.revenueAmount : undefined, purchasePriceBasis: purchase.priceBasis, salePriceBasis: sale.priceBasis, companyFreightAmounts: amounts, directCosts: [...purchase.directCosts, ...sale.directCosts], allocatedDirectCostAmount: overrides.allocatedDirectCostAmount ?? execution.profitSnapshot.allocatedDirectCostAmount, revision: execution.profitSnapshot.revision + 1 })
      return
    }
    const terms = deal.terms.find((row) => row.version === execution.termsVersion)!
    const amounts = [...this.freight.values()].filter((order) => order.borneBy === 'company').flatMap((order) => order.allocations.filter((allocation) => allocation.executionId === execution.id).map((allocation) => allocation.amount))
    execution.profitSnapshot = businessProfitSnapshot({
      executionId: execution.id, dealId: deal.id, termsVersion: terms.version, taxBasis: terms.taxBasis,
      quantity: execution.quantity, committedQuantity: deal.committedQuantity!, purchaseUnitPrice: terms.purchaseUnitPrice,
      saleUnitPrice: terms.saleUnitPrice, purchasePriceBasis: terms.purchasePriceBasis, salePriceBasis: terms.salePriceBasis,
      companyFreightAmounts: amounts, directCosts: terms.directCosts, allocatedDirectCostAmount: overrides.allocatedDirectCostAmount ?? execution.profitSnapshot.allocatedDirectCostAmount, revision: execution.profitSnapshot.revision + 1,
    })
  }

  async listLegalContracts(actor: RicherActor, dealId?: string) { return [...this.legalContracts.values()].filter((contract) => (!dealId || contract.dealId === dealId) && this.visibleDeal(this.deals.get(contract.dealId)!, actor)).map((contract) => this.legalContractView(contract)) }

  async listContractLinks(actor: RicherActor, dealId?: string) {
    return [...this.contractLinks.values()].filter((link) => (!dealId || link.dealId === dealId) && this.visibleDeal(this.deals.get(link.dealId)!, actor))
  }

  async createContractLink(input: CreateContractLinkInput, actor: RicherActor) {
    const purchase = this.legalContracts.get(input.purchaseContractId)
    const sale = this.legalContracts.get(input.saleContractId)
    if (!purchase || !sale || !this.visibleDeal(this.deals.get(purchase.dealId)!, actor) || !this.visibleDeal(this.deals.get(sale.dealId)!, actor)) throw new HttpError(404, '合同不存在或无权访问')
    if (purchase.direction !== 'purchase' || sale.direction !== 'sale') throw new HttpError(400, '背靠背关系必须连接采购合同和销售合同')
    if (purchase.dealId !== sale.dealId) throw new HttpError(400, '背靠背合同必须属于同一业务')
    if (this.deals.get(purchase.dealId)!.status !== 'active') throw new HttpError(409, '已归档业务不能维护背靠背关系')
    if ([...this.contractLinks.values()].some((row) => row.purchaseContractId === purchase.id && row.saleContractId === sale.id)) throw new HttpError(409, '该背靠背关系已经存在')
    const link: ContractLink = { id: randomUUID(), dealId: purchase.dealId, purchaseContractId: purchase.id, saleContractId: sale.id, createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString() }
    this.contractLinks.set(link.id, link)
    this.auditEvent('contract_link.created', 'contract_link', link.id, actor)
    return link
  }

  async deleteContractLink(id: string, actor: RicherActor) {
    const link = this.contractLinks.get(id)
    if (!link || !this.visibleDeal(this.deals.get(link.dealId)!, actor)) throw new HttpError(404, '背靠背关系不存在')
    if (this.deals.get(link.dealId)!.status !== 'active') throw new HttpError(409, '已归档业务不能维护背靠背关系')
    if ([...this.executions.values()].some((row) => row.purchaseContractId === link.purchaseContractId && row.saleContractId === link.saleContractId)) throw new HttpError(409, '该背靠背关系已有订单执行记录，不能解除')
    if ([...this.otherCosts.values()].some((row) => row.contractLinkId === id)) throw new HttpError(409, '该背靠背关系已有其他成本记录，不能解除')
    this.contractLinks.delete(id)
    this.auditEvent('contract_link.deleted', 'contract_link', id, actor)
  }

  async listOtherCosts(actor: RicherActor, filters: { dealId?: string; contractLinkId?: string } = {}) {
    return [...this.otherCosts.values()]
      .filter((item) => {
        const link = this.contractLinks.get(item.contractLinkId)
        const deal = link ? this.deals.get(link.dealId) : undefined
        return Boolean(link && deal && this.visibleDeal(deal, actor) && (!filters.dealId || link.dealId === filters.dealId) && (!filters.contractLinkId || link.id === filters.contractLinkId))
      })
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  private requiredOtherCostLink(id: string, actor: RicherActor) {
    const link = this.contractLinks.get(id)
    const deal = link ? this.deals.get(link.dealId) : undefined
    if (!link || !deal || !this.visibleDeal(deal, actor)) throw new HttpError(404, '背靠背关系不存在')
    if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能维护其他成本')
    if ([...this.settlements.values()].some((period) => period.status === 'confirmed' && (period.contractId === link.purchaseContractId || period.contractId === link.saleContractId))) throw new HttpError(409, '该背靠背关系存在已确认结算，请先重开相关期间')
    return link
  }

  async createOtherCost(contractLinkId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    const link = this.requiredOtherCostLink(contractLinkId, actor)
    if (!['freight', 'warehousing', 'handling', 'customs', 'inspection', 'insurance', 'commission', 'other'].includes(input.costType)) throw new HttpError(400, '其他成本类型无效')
    if (!['CNY', 'USD', 'HKD', 'EUR'].includes(input.currency)) throw new HttpError(400, '其他成本币种无效')
    if (input.entryType !== 'estimate' && input.entryType !== 'actual') throw new HttpError(400, '其他成本金额类型无效')
    if (input.entryType === 'actual' && !document) throw new HttpError(400, '登记实际成本必须上传对账单或费用凭证')
    const label = cleanText(input.label, '其他成本名称', 120)
    const amount = decimal(input.amount, '其他成本金额', false, 2).toString(2)
    const occurredOn = dateValue(input.occurredOn, '成本发生日期')
    const periodStart = input.periodStart ? dateValue(input.periodStart, '成本周期开始日期') : null
    const periodEnd = input.periodEnd ? dateValue(input.periodEnd, '成本周期结束日期') : null
    if (periodStart && periodEnd && periodEnd < periodStart) throw new HttpError(400, '成本周期结束日期不能早于开始日期')
    const expectedPaymentDate = input.expectedPaymentDate ? dateValue(input.expectedPaymentDate, '预计付款日期') : null
    const notes = input.notes?.trim() || ''
    const key = cleanText(input.idempotencyKey, 'Idempotency-Key', 200)
    const fingerprint = this.requestFingerprint({ contractLinkId, ...input, document: document ? { sha256: document.sha256, fileName: document.fileName } : null })
    const prior = this.replay(`other-cost:${contractLinkId}`, key, actor, fingerprint)
    if (prior) return { otherCost: this.otherCosts.get(prior.id)!, replayed: true }
    const evidenceDocumentId = document ? (await this.insertDocument({ ...document, linkedType: 'legal_contract', linkedId: link.saleContractId, ownerAuthUserId: actor.authUserId }, actor)).id : null
    const now = new Date().toISOString()
    const itemId = randomUUID()
    const item = withOtherCostAmounts({
      id: itemId, contractLinkId, dealId: link.dealId, purchaseContractId: link.purchaseContractId, saleContractId: link.saleContractId, costType: input.costType, label, currency: input.currency,
      periodStart, periodEnd, expectedPaymentDate, notes, createdByAuthUserId: actor.authUserId,
      createdAt: now, updatedAt: now,
      entries: [{ id: randomUUID(), costItemId: itemId, entryType: input.entryType, amount, occurredOn, evidenceDocumentId, notes, createdByAuthUserId: actor.authUserId, createdAt: now }],
    })
    this.otherCosts.set(item.id, item)
    this.idempotency.set(`other-cost:${contractLinkId}:${key}`, { type: 'other_cost', id: item.id, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('other_cost.created', 'other_cost', item.id, actor)
    return { otherCost: item, replayed: false }
  }

  async reconcileOtherCost(id: string, input: ReconcileOtherCostInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    const current = this.otherCosts.get(id)
    if (!current) throw new HttpError(404, '其他成本不存在')
    const link = this.requiredOtherCostLink(current.contractLinkId, actor)
    const actualAmount = decimal(input.actualAmount, '实际成本金额', false, 2).toString(2)
    const occurredOn = dateValue(input.occurredOn, '实际成本发生日期')
    const expectedPaymentDate = input.expectedPaymentDate ? dateValue(input.expectedPaymentDate, '预计付款日期') : current.expectedPaymentDate
    const notes = input.notes?.trim() || ''
    const key = cleanText(input.idempotencyKey, 'Idempotency-Key', 200)
    const fingerprint = this.requestFingerprint({ id, ...input, document: { sha256: document.sha256, fileName: document.fileName } })
    const prior = this.replay(`other-cost-reconcile:${id}`, key, actor, fingerprint)
    if (prior) return { otherCost: this.otherCosts.get(prior.id)!, replayed: true }
    if (current.entries.some(entry => entry.entryType === 'actual')) throw new HttpError(409, '该其他成本已登记实际金额')
    const evidenceDocumentId = (await this.insertDocument({ ...document, linkedType: 'legal_contract', linkedId: link.saleContractId, ownerAuthUserId: actor.authUserId }, actor)).id
    const now = new Date().toISOString()
    const entries = [...current.entries,
      { id: randomUUID(), costItemId: id, entryType: 'actual' as const, amount: actualAmount, occurredOn, evidenceDocumentId, notes, createdByAuthUserId: actor.authUserId, createdAt: now },
      { id: randomUUID(), costItemId: id, entryType: 'offset' as const, amount: current.estimatedAmount, occurredOn, evidenceDocumentId, notes: '实际成本入账后冲抵预估', createdByAuthUserId: actor.authUserId, createdAt: now },
    ]
    const item = withOtherCostAmounts({ ...current, expectedPaymentDate, notes: notes || current.notes, updatedAt: now, entries })
    this.otherCosts.set(id, item)
    this.idempotency.set(`other-cost-reconcile:${id}:${key}`, { type: 'other_cost', id, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('other_cost.reconciled', 'other_cost', id, actor)
    return { otherCost: item, replayed: false }
  }

  async createLegalContract(input: CreateLegalContractInput, actor: RicherActor) {
    const deal = this.requiredDeal(input.dealId, actor); if (input.direction !== 'purchase' && input.direction !== 'sale') throw new HttpError(400, '合同方向无效')
    if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能新增合同')
    const contractNumber = cleanText(input.contractNumber, '合同编号', 120)
    if ([...this.legalContracts.values()].some((row) => row.dealId === deal.id && row.direction === input.direction && row.contractNumber === contractNumber)) throw new HttpError(409, '法律合同已存在')
    const effectiveDate = input.effectiveDate ? dateValue(input.effectiveDate, '生效日期') : null
    const expiryDate = input.expiryDate ? dateValue(input.expiryDate, '到期日期') : null
    if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
    const legacyTerms = deal.terms.find((row) => row.version === deal.currentTermsVersion)
    const commercial = input.ownEntityId ? this.contractCommercial(input, input.direction) : (() => {
      if (!legacyTerms || !deal.currency || !deal.committedQuantity || !deal.executionStartDate || !deal.executionEndDate) throw new HttpError(400, '请选择合同抬头并完整填写合同条款')
      return { ownEntityId: null, partyId: input.direction === 'purchase' ? legacyTerms.purchasePartyId : legacyTerms.salePartyId, customerTitleId: null, currency: deal.currency, quantity: deal.committedQuantity, quantityUnit: '件', pricingMode: 'unit_price' as const, unitPrice: input.direction === 'purchase' ? legacyTerms.purchaseUnitPrice : legacyTerms.saleUnitPrice, totalAmount: null, taxBasis: legacyTerms.taxBasis, taxRate: (input.direction === 'purchase' ? legacyTerms.purchaseTaxRate : legacyTerms.saleTaxRate) ?? '0.00', priceBasis: input.direction === 'purchase' ? legacyTerms.purchasePriceBasis : legacyTerms.salePriceBasis, paymentDays: input.direction === 'purchase' ? legacyTerms.purchasePaymentDays : legacyTerms.salePaymentDays, executionStartDate: deal.executionStartDate, executionEndDate: deal.executionEndDate, directCosts: [] }
    })()
    if (input.direction === 'sale' && deal.customerGroupId) {
      const customer = this.requiredPartyRole(commercial.partyId, 'customer')
      if (customer.customerGroupId !== deal.customerGroupId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
    } else if (input.direction === 'sale') throw new HttpError(409, '历史业务必须先补绑客户集团，才能新增销售合同')
    const completeCommercialTerms = Boolean(commercial.currency && commercial.quantity && commercial.quantityUnit && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null) && commercial.taxBasis && commercial.taxRate !== null && commercial.priceBasis && commercial.paymentDays !== null && commercial.executionStartDate && commercial.executionEndDate)
    const contractStructure = input.contractStructure
    if (contractStructure !== 'complete' && contractStructure !== 'framework') throw new HttpError(400, '合同结构无效')
    if (contractStructure === 'complete' && !completeCommercialTerms) throw new HttpError(400, '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同')
    const productIds = this.contractProductIds(input.productIds, deal)
    const now = new Date().toISOString(); const id = randomUUID(); const signedDate = input.signedDate ? dateValue(input.signedDate, '签署日期') : null
    const revision = { id: randomUUID(), contractId: id, productIds, revisionNumber: 1, amendmentType: 'initial' as const, changeReason: '初始版本', contractNumber, ...commercial, signedDate, effectiveDate, expiryDate, status: 'draft' as const, createdByAuthUserId: actor.authUserId, createdAt: now, ...(input.folioReferences?.length ? { folioReferences: structuredClone(input.folioReferences) } : {}) }
    const contract: LegalContract = { id, dealId: deal.id, productIds, direction: input.direction, contractStructure, ...commercial, contractNumber, signedDate, effectiveDate, expiryDate, status: 'draft', currentRevision: 1, revisions: [revision], createdAt: now, updatedAt: now }
    this.legalContracts.set(contract.id, contract); this.auditEvent('legal_contract.created', 'legal_contract', contract.id, actor); return this.legalContractView(contract)
  }

  async updateDraftLegalContract(id: string, input: UpdateDraftLegalContractInput, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleDeal(this.deals.get(contract.dealId)!, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status !== 'draft') throw new HttpError(409, '只有录入草稿可以直接编辑')
    const deal = this.requiredDeal(contract.dealId, actor)
    if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能编辑合同草稿')
    const contractNumber = cleanText(input.contractNumber, '合同编号', 120)
    if ([...this.legalContracts.values()].some((row) => row.id !== id && row.dealId === deal.id && row.direction === contract.direction && row.contractNumber === contractNumber)) throw new HttpError(409, '法律合同已存在')
    const signedDate = input.signedDate ? dateValue(input.signedDate, '签署日期') : null
    const effectiveDate = input.effectiveDate ? dateValue(input.effectiveDate, '生效日期') : null
    const expiryDate = input.expiryDate ? dateValue(input.expiryDate, '到期日期') : null
    if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
    const commercial = this.contractCommercial(input, contract.direction, contract)
    const productIds = this.contractProductIds(input.productIds, deal, contract)
    if (contract.direction === 'sale' && deal.customerGroupId) {
      const customer = this.requiredPartyRole(commercial.partyId, 'customer')
      if (customer.customerGroupId !== deal.customerGroupId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
    } else if (contract.direction === 'sale') throw new HttpError(409, '历史业务必须先补绑客户集团，才能编辑销售合同草稿')
    const completeCommercialTerms = Boolean(commercial.currency && commercial.quantity && commercial.quantityUnit && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null) && commercial.taxBasis && commercial.taxRate !== null && commercial.priceBasis && commercial.paymentDays !== null && commercial.executionStartDate && commercial.executionEndDate)
    if (contract.contractStructure === 'complete' && !completeCommercialTerms) throw new HttpError(400, '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同')
    const now = new Date().toISOString()
    Object.assign(contract, commercial, { productIds, contractNumber, signedDate, effectiveDate, expiryDate, updatedAt: now })
    const revision = contract.revisions.find((row) => row.revisionNumber === contract.currentRevision) ?? contract.revisions.at(-1)!
    Object.assign(revision, commercial, { productIds, contractNumber, signedDate, effectiveDate, expiryDate, status: 'draft' as const, ...(input.folioReferences !== undefined ? { folioReferences: structuredClone(input.folioReferences) } : {}) })
    this.auditEvent('legal_contract.draft_updated', 'legal_contract', id, actor)
    return this.legalContractView(contract)
  }

  async reviseLegalContract(id: string, input: ReviseLegalContractInput, actor: RicherActor, documentInput?: ContractMainDocumentInput) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleDeal(this.deals.get(contract.dealId)!, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status === 'archived' || contract.status === 'terminated') throw new HttpError(409, '已终止或归档合同不能继续修订')
    if (!['administrative', 'content_update', 'renewal', 'termination'].includes(input.amendmentType)) throw new HttpError(400, '修订类型无效')
    if ((input.amendmentType === 'content_update' || input.amendmentType === 'renewal') && !documentInput) throw new HttpError(400, '内容变更或续签必须上传报价单、补充协议或新版合同主件')
    if (documentInput) cleanText(documentInput.fileName, '文件名', 255)
    const changeReason = cleanText(input.changeReason, '修订原因', 500); const contractNumber = cleanText(input.contractNumber, '合同编号', 120)
    const signedDate = input.signedDate === undefined ? contract.signedDate : dateValue(input.signedDate, '签署日期')
    const effectiveDate = input.effectiveDate === undefined ? contract.effectiveDate : dateValue(input.effectiveDate, '生效日期')
    const expiryDate = input.expiryDate === undefined ? contract.expiryDate : dateValue(input.expiryDate, '到期日期')
    if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
    const commercial = this.contractCommercial(input, contract.direction, contract)
    const deal = this.deals.get(contract.dealId)!
    const productIds = this.contractProductIds(input.productIds, deal, contract)
    if (contract.direction === 'sale' && deal.customerGroupId) {
      const customer = this.requiredPartyRole(commercial.partyId, 'customer')
      if (customer.customerGroupId !== deal.customerGroupId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
    } else if (contract.direction === 'sale') throw new HttpError(409, '历史业务必须先补绑客户集团，才能修订销售合同')
    const comparable = (value: typeof commercial | LegalContract) => JSON.stringify({ ownEntityId: value.ownEntityId, partyId: value.partyId, customerTitleId: value.customerTitleId, currency: value.currency, quantity: value.quantity, quantityUnit: value.quantityUnit, pricingMode: value.pricingMode, unitPrice: value.unitPrice, totalAmount: value.totalAmount, taxBasis: value.taxBasis, taxRate: value.taxRate, priceBasis: value.priceBasis, paymentDays: value.paymentDays, executionStartDate: value.executionStartDate, executionEndDate: value.executionEndDate, directCosts: value.directCosts.map(({ label, amount }) => ({ label, amount })) })
    const contentChanged = comparable(commercial) !== comparable(contract) || JSON.stringify(productIds) !== JSON.stringify(contract.productIds) || contractNumber !== contract.contractNumber || signedDate !== contract.signedDate || effectiveDate !== contract.effectiveDate || expiryDate !== contract.expiryDate
    if (contentChanged && input.amendmentType !== 'content_update' && input.amendmentType !== 'renewal') throw new HttpError(400, '商业内容变更必须选择内容变更或续签，并上传新版合同主件')
    const status = input.amendmentType === 'termination' ? 'terminated' : contract.status; const now = new Date().toISOString(); const revisionNumber = contract.currentRevision + 1
    const currentMain = [...this.documents.values()].find((document) => document.linkedType === 'legal_contract' && document.linkedId === id && document.documentKind === 'main_contract' && document.isCurrent)
    const revisionId = randomUUID()
    contract.revisions.push({ id: revisionId, contractId: id, productIds, revisionNumber, amendmentType: input.amendmentType, changeReason, contractNumber, ...commercial, signedDate, effectiveDate, expiryDate, status, createdByAuthUserId: actor.authUserId, createdAt: now, ...(input.folioReferences?.length ? { folioReferences: structuredClone(input.folioReferences) } : {}) })
    Object.assign(contract, { ...commercial, productIds, contractNumber, signedDate, effectiveDate, expiryDate, status, currentRevision: revisionNumber, updatedAt: now })
    if (documentInput) {
      const documentKind = documentInput.documentKind ?? 'main_contract'
      if (documentKind === 'main_contract' && currentMain) currentMain.isCurrent = false
      const documentId = randomUUID(); const document: RicherDocument = { ...documentInput, id: documentId, linkedType: 'legal_contract', linkedId: id, ownerAuthUserId: actor.authUserId, contractRevisionId: revisionId, rootDocumentId: documentKind === 'main_contract' ? currentMain?.rootDocumentId ?? documentId : documentId, version: documentKind === 'main_contract' && currentMain ? currentMain.version + 1 : 1, isCurrent: true, documentKind, changeReason, createdAt: now }
      this.documents.set(document.id, document); this.auditEvent(documentKind === 'main_contract' && currentMain ? 'document.versioned' : 'document.created', 'document', document.id, actor)
    }
    this.auditEvent(input.amendmentType === 'termination' ? 'legal_contract.terminated' : 'legal_contract.revised', 'legal_contract', id, actor)
    return this.legalContractView(contract)
  }

  async activateLegalContract(id: string, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleDeal(this.deals.get(contract.dealId)!, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status !== 'draft' && contract.status !== 'archived') throw new HttpError(409, '只有草稿或已停用合同可以启用')
    const deal = this.deals.get(contract.dealId)!
    if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能启用合同')
    if (contract.direction === 'sale' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能启用销售合同')
    if (contract.direction === 'sale' && this.parties.get(contract.partyId)?.customerGroupId !== deal.customerGroupId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
    if (contract.direction === 'sale' && contract.customerTitleId && this.customerTitles.get(contract.customerTitleId)?.status !== 'active') throw new HttpError(409, '销售合同的客户抬头已停用，不能启用合同')
    const commercialTermsComplete = Boolean(contract.currency && contract.quantity && contract.quantityUnit && (contract.pricingMode === 'unit_price' ? contract.unitPrice !== null : contract.totalAmount !== null) && contract.taxBasis && contract.taxRate !== null && contract.priceBasis && contract.paymentDays !== null && contract.executionStartDate && contract.executionEndDate)
    if (contract.contractStructure === 'complete' && !commercialTermsComplete) throw new HttpError(409, '完整合同商业条款尚未完整，不能完成录入')
    if (![...this.documents.values()].some((document) => document.linkedType === 'legal_contract' && document.linkedId === id && document.documentKind === 'main_contract' && document.isCurrent)) throw new HttpError(409, '启用前必须上传合同主件')
    const reactivating = contract.status === 'archived'
    contract.status = 'effective'; contract.updatedAt = new Date().toISOString()
    this.ensureInitialExecutionBasis(contract, actor)
    this.auditEvent(reactivating ? 'legal_contract.reactivated' : 'legal_contract.activated', 'legal_contract', id, actor)
    return this.legalContractView(contract)
  }

  async deactivateLegalContract(id: string, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleDeal(this.deals.get(contract.dealId)!, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status !== 'effective') throw new HttpError(409, '只有生效中的合同可以停用')
    if (this.deals.get(contract.dealId)!.status !== 'active') throw new HttpError(409, '已归档业务不能停用合同')
    contract.status = 'archived'; contract.updatedAt = new Date().toISOString()
    this.auditEvent('legal_contract.deactivated', 'legal_contract', id, actor)
    return this.legalContractView(contract)
  }

  private saveExecutionBasis(contract: LegalContract, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput | undefined, existing?: ExecutionBasis) {
    if (this.deals.get(contract.dealId)!.status !== 'active') throw new HttpError(409, '已归档业务不能维护执行依据')
    if (contract.status !== 'effective') throw new HttpError(409, '只有生效中的合同可以维护执行依据')
    if (existing && existing.entryStatus !== 'draft') throw new HttpError(409, '只有未完成的执行依据草稿可以继续编辑')
    const normalized = this.normalizeExecutionBasisInput(contract, input)
    if ([...this.executionBases.values()].some((basis) => basis.id !== existing?.id && basis.contractId === contract.id && basis.basisNumber === normalized.basisNumber)) throw new HttpError(409, '执行依据编号已存在')
    const target = normalized.purpose === 'price_change' && input.targetBasisId ? this.executionBases.get(input.targetBasisId) : null
    if (normalized.purpose === 'price_change' && (!target || target.contractId !== contract.id || target.entryStatus !== 'completed')) throw new HttpError(400, '目标执行依据不存在或尚未完成')
    if (!document && !existing) throw new HttpError(400, '执行依据必须上传报价单、补充协议、合同正文或已确认订单')

    let overlappingInterval: ExecutionBasis['priceIntervals'][number] | null = null
    if (!normalized.saveAsDraft && target) {
      const start = normalized.priceStartDate!
      overlappingInterval = target.priceIntervals.find((interval) => interval.entryStatus === 'completed' && (!interval.startDate || interval.startDate <= start) && (!interval.endDate || interval.endDate >= start)) ?? null
      if (overlappingInterval?.startDate === start) throw new HttpError(409, '该日期已经有价格区间；请调整生效日期或新建独立执行依据')
      const affected = [...this.executions.values()].filter((execution) => (execution.purchaseExecutionBasisId === target.id || execution.saleExecutionBasisId === target.id) && execution.executionDate >= start)
      if (affected.length) throw new HttpError(409, `价格生效日会影响已有订单：${affected.map((execution) => execution.reference || execution.id).join('、')}；请先核对并重新选择边界`)
      const proposedEnd = normalized.priceEndDate
      if (target.priceIntervals.some((interval) => interval !== overlappingInterval && interval.entryStatus === 'completed' && (!proposedEnd || !interval.startDate || interval.startDate <= proposedEnd) && (!interval.endDate || interval.endDate >= start))) throw new HttpError(409, '新价格区间与已有区间重叠')
    }

    const evidence = document ? this.insertContractEvidence(contract, document, actor) : this.documents.get(existing!.sourceDocumentId)!
    const now = new Date().toISOString()
    const id = existing?.id ?? randomUUID()
    const interval = {
      id: existing?.priceIntervals[0]?.id ?? randomUUID(),
      basisId: target && !normalized.saveAsDraft ? target.id : id,
      originDraftBasisId: target && !normalized.saveAsDraft ? id : null,
      contractRevisionId: contract.revisions.at(-1)!.id,
      sourceDocumentId: evidence.id,
      startDate: normalized.priceStartDate,
      endDate: normalized.priceEndDate,
      currency: normalized.currency,
      pricingMode: normalized.pricingMode,
      unitPrice: normalized.unitPrice,
      totalAmount: normalized.totalAmount,
      taxBasis: normalized.taxBasis,
      taxRate: normalized.taxRate,
      priceBasis: normalized.priceBasis,
      paymentDays: normalized.paymentDays,
      directCosts: normalized.directCosts,
      entryStatus: normalized.saveAsDraft ? 'draft' as const : 'completed' as const,
      changeReason: input.changeReason?.trim() || (normalized.purpose === 'price_change' ? '价格调整' : '新增执行依据'),
      createdByAuthUserId: actor.authUserId,
      createdAt: existing?.priceIntervals[0]?.createdAt ?? now,
    }
    const basis: ExecutionBasis = {
      id,
      contractId: contract.id,
      basisNumber: normalized.basisNumber,
      sourceType: input.sourceType,
      sourceDocumentId: evidence.id,
      contractRevisionId: contract.revisions.at(-1)!.id,
      purpose: normalized.purpose,
      targetBasisId: target?.id ?? null,
      entryStatus: normalized.saveAsDraft ? 'draft' : target ? 'applied' : 'completed',
      quantity: normalized.quantity,
      quantityUnit: normalized.quantityUnit,
      validFrom: normalized.validFrom,
      validTo: normalized.validTo,
      consumedQuantity: '0.000',
      remainingQuantity: normalized.quantity,
      priceIntervals: target && !normalized.saveAsDraft ? [] : [interval],
      createdByAuthUserId: existing?.createdByAuthUserId ?? actor.authUserId,
      completedAt: normalized.saveAsDraft ? null : now,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    if (target && !normalized.saveAsDraft) {
      if (overlappingInterval) overlappingInterval.endDate = this.previousDate(normalized.priceStartDate!)
      target.priceIntervals.push(interval)
      target.updatedAt = now
    }
    this.executionBases.set(id, basis)
    this.auditEvent(existing ? 'execution_basis.updated' : 'execution_basis.created', 'execution_basis', id, actor)
    if (!normalized.saveAsDraft) this.auditEvent(target ? 'price_interval.created' : 'execution_basis.completed', target ? 'price_interval' : 'execution_basis', target ? interval.id : id, actor)
    return this.executionBasisView(basis)
  }

  async createExecutionBasis(contractId: string, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    const contract = this.legalContracts.get(contractId)
    if (!contract || !this.visibleDeal(this.deals.get(contract.dealId)!, actor)) throw new HttpError(404, '法律合同不存在')
    return this.saveExecutionBasis(contract, input, actor, document)
  }

  async updateExecutionBasis(id: string, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    const current = this.executionBases.get(id)
    const contract = current ? this.legalContracts.get(current.contractId) : null
    if (!current || !contract || !this.visibleDeal(this.deals.get(contract.dealId)!, actor)) throw new HttpError(404, '执行依据草稿不存在')
    return this.saveExecutionBasis(contract, input, actor, document, current)
  }

  async createContractLegalEvent(contractId: string, input: CreateContractLegalEventInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    const contract = this.legalContracts.get(contractId)
    if (!contract || !this.visibleDeal(this.deals.get(contract.dealId)!, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status === 'draft') throw new HttpError(409, '合同录入完成后才能登记终止或解约')
    if (this.deals.get(contract.dealId)!.status !== 'active') throw new HttpError(409, '已归档业务不能登记合同法律事件')
    if (input.eventType !== 'termination' && input.eventType !== 'rescission') throw new HttpError(400, '法律事件类型无效')
    const lastExecutableDate = dateValue(input.lastExecutableDate, '最后可执行日期')
    if (contract.effectiveDate && lastExecutableDate < contract.effectiveDate) throw new HttpError(400, '最后可执行日期不能早于合同生效日期')
    if ([...this.contractLegalEvents.values()].some((event) => event.contractId === contract.id)) throw new HttpError(409, '合同已经登记终止或解约；如需纠正请走法务更正流程')
    const evidence = this.insertContractEvidence(contract, document, actor)
    const event: ContractLegalEvent = { id: randomUUID(), contractId, eventType: input.eventType, lastExecutableDate, reason: cleanText(input.reason, '原因', 500), evidenceDocumentId: evidence.id, createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString() }
    this.contractLegalEvents.set(event.id, event)
    this.auditEvent(input.eventType === 'termination' ? 'legal_contract.termination_scheduled' : 'legal_contract.rescission_scheduled', 'legal_contract', contract.id, actor)
    return event
  }

  async createContractAmountItem(contractId: string, input: CreateContractAmountItemInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    const contract = this.legalContracts.get(contractId)
    if (!contract || !this.visibleDeal(this.deals.get(contract.dealId)!, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status === 'draft') throw new HttpError(409, '合同录入完成后才能登记附加金额')
    const receivable = input.financialEffect === 'increase_receivable' || input.financialEffect === 'decrease_receivable'
    if (contract.direction === 'sale' ? !receivable : receivable) throw new HttpError(400, `${contract.direction === 'sale' ? '销售' : '采购'}合同的财务影响方向不正确`)
    if (!['compensation', 'penalty', 'price_difference', 'discount_refund', 'termination_compensation', 'rescission_compensation', 'other'].includes(input.amountType)) throw new HttpError(400, '附加金额类型无效')
    if (!['expected', 'confirmed', 'received', 'paid'].includes(input.status)) throw new HttpError(400, '附加金额状态无效')
    if ((input.status === 'received' && contract.direction !== 'sale') || (input.status === 'paid' && contract.direction !== 'purchase')) throw new HttpError(400, '收款/付款状态与合同方向不一致')
    const legalEvent = input.legalEventId ? this.contractLegalEvents.get(input.legalEventId) : null
    if (input.legalEventId && legalEvent?.contractId !== contract.id) throw new HttpError(400, '关联法律事件不属于当前合同')
    const execution = input.executionId ? this.executions.get(input.executionId) : null
    if (input.executionId && execution?.purchaseContractId !== contract.id && execution?.saleContractId !== contract.id) throw new HttpError(400, '关联订单不属于当前合同')
    const settlement = input.settlementPeriodId ? this.settlements.get(input.settlementPeriodId) : null
    if (input.settlementPeriodId && settlement?.contractId !== contract.id) throw new HttpError(400, '关联对账期间不属于当前合同')
    const evidence = document ? this.insertContractEvidence(contract, document, actor) : null
    const item: ContractAmountItem = {
      id: randomUUID(), contractId, legalEventId: legalEvent?.id ?? null, executionId: execution?.id ?? null, settlementPeriodId: settlement?.id ?? null,
      amountType: input.amountType, financialEffect: input.financialEffect, amount: decimal(input.amount, '附加金额', true, 2).toString(2), currency: input.currency,
      occurredOn: dateValue(input.occurredOn, '发生日期'), expectedPaymentDate: input.expectedPaymentDate ? dateValue(input.expectedPaymentDate, '预计收付日期') : null,
      status: input.status, reason: cleanText(input.reason, '原因', 500), notes: input.notes?.trim().slice(0, 2000) ?? '', evidenceDocumentId: evidence?.id ?? null,
      createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString(),
    }
    this.contractAmountItems.set(item.id, item)
    this.auditEvent('contract_amount_item.created', 'contract_amount_item', item.id, actor)
    return item
  }

  async deleteLegalContract(id: string, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    const deal = contract ? this.deals.get(contract.dealId) : undefined
    if (!contract || !deal || !this.visibleDeal(deal, actor)) throw new HttpError(404, '法律合同不存在')
    if (deal.status !== 'active') throw new HttpError(409, '已归档业务中的合同不能删除；请先恢复业务')
    if (!['draft', 'effective', 'archived'].includes(contract.status)) throw new HttpError(409, '终止或解约合同属于法律历史，不能删除')
    const links = [...this.contractLinks.values()].filter((link) => link.purchaseContractId === id || link.saleContractId === id)
    const hasBusinessEvidence = [...this.executions.values()].some((execution) => execution.purchaseContractId === id || execution.saleContractId === id)
      || [...this.settlements.values()].some((period) => period.contractId === id)
      || [...this.contractLegalEvents.values()].some((event) => event.contractId === id)
      || [...this.contractAmountItems.values()].some((item) => item.contractId === id)
      || links.some((link) => [...this.otherCosts.values()].some((item) => item.contractLinkId === link.id))
    if (hasBusinessEvidence) throw new HttpError(409, '合同已有订单、对账、其他成本或其他财务证据，不能删除；请改用归档')
    for (const link of links) {
      this.contractLinks.delete(link.id)
      this.auditEvent('contract_link.deleted', 'contract_link', link.id, actor)
    }
    const documents = [...this.documents.values()].filter((document) => document.linkedType === 'legal_contract' && document.linkedId === id)
    for (const document of documents) this.documents.delete(document.id)
    for (const [basisId, basis] of this.executionBases) if (basis.contractId === id) this.executionBases.delete(basisId)
    this.legalContracts.delete(id)
    this.auditEvent('legal_contract.deleted', 'legal_contract', id, actor)
    const storageKeys = documents.map((document) => document.storageKey)
    for (const storageKey of storageKeys) this.documentCleanupJobs.set(storageKey, { attempts: 0, lastError: '' })
    return storageKeys
  }

  async listPendingDocumentCleanup() { return [...this.documentCleanupJobs.keys()] }
  async completeDocumentCleanup(storageKey: string) { this.documentCleanupJobs.delete(storageKey) }
  async failDocumentCleanup(storageKey: string, message: string) { const current = this.documentCleanupJobs.get(storageKey); if (current) this.documentCleanupJobs.set(storageKey, { attempts: current.attempts + 1, lastError: message.slice(0, 500) }) }

  async listSettlementPeriods(actor: RicherActor) { return [...this.settlements.values()].filter((period) => this.visibleDeal(this.deals.get(period.dealId)!, actor)) }

  async createSettlementPeriod(input: CreateSettlementPeriodInput, actor: RicherActor) {
    const deal = this.requiredDeal(input.dealId, actor)
    if (input.direction !== 'receivable' && input.direction !== 'payable') throw new HttpError(400, '结算方向无效')
    const start = dateValue(input.periodStart, '期间开始日期'); const end = dateValue(input.periodEnd, '期间结束日期')
    if (start > end) throw new HttpError(400, '期间结束日期不能早于开始日期')
    const contract = this.legalContracts.get(input.contractId)
    if (!contract || contract.dealId !== deal.id || (input.direction === 'receivable' ? contract.direction !== 'sale' : contract.direction !== 'purchase')) throw new HttpError(400, '所选合同与业务或对账方向不匹配')
    if (input.direction === 'receivable' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能创建应收结算')
    if (input.direction === 'receivable' && this.parties.get(contract.partyId)?.customerGroupId !== deal.customerGroupId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
    if (contract.status !== 'effective' || ![...this.documents.values()].some((document) => document.linkedType === 'legal_contract' && document.linkedId === contract.id && document.documentKind === 'main_contract' && document.isCurrent)) throw new HttpError(409, '只能为已生效且主件齐备的合同创建对账周期')
    if ((contract?.effectiveDate && start < contract.effectiveDate) || (contract?.expiryDate && end > contract.expiryDate)) throw new HttpError(400, '对账期间必须位于所选合同有效期内')
    const hasLegacyExecutions = deal.currentTermsVersion > 0 && [...this.executions.values()].some((execution) => execution.dealId === deal.id && !execution.purchaseContractId && !execution.saleContractId && execution.executionDate >= start && execution.executionDate <= end)
    if (hasLegacyExecutions && [...this.settlements.values()].some((period) => period.dealId === deal.id && period.direction === input.direction && period.contractId !== contract.id && period.periodStart <= end && period.periodEnd >= start)) throw new HttpError(409, '历史执行未标注合同，同方向重叠期间不能分配给多份合同')
    if ([...this.settlements.values()].some((row) => row.contractId === contract.id && row.dealId === deal.id && row.direction === input.direction && row.periodStart <= end && row.periodEnd >= start)) throw new HttpError(409, '同一合同同方向的对账期间不能重叠')
    const now = new Date().toISOString()
    const period: SettlementPeriod = { id: randomUUID(), dealId: deal.id, contractId: contract.id, partyId: contract.partyId, direction: input.direction, periodStart: start, periodEnd: end, status: 'open', currentRevision: 0, revisions: [], adjustments: [], createdAt: now, updatedAt: now }
    this.settlements.set(period.id, period)
    this.auditEvent('settlement_period.created', 'settlement_period', period.id, actor)
    return period
  }

  async markSettlementUnderReview(periodId: string, actor: RicherActor) {
    const period = this.settlements.get(periodId)
    if (!period || !this.visibleDeal(this.deals.get(period.dealId)!, actor)) throw new HttpError(404, '结算期间不存在')
    if (period.status !== 'open' && period.status !== 'reopened') throw new HttpError(409, '仅待核对或已重开的结算期间可以提交核对')
    period.status = 'under_review'
    period.updatedAt = new Date().toISOString()
    this.auditEvent('settlement_period.review_started', 'settlement_period', period.id, actor)
    return period
  }

  async confirmSettlement(periodId: string, input: ConfirmSettlementInput, actor: RicherActor) {
    const period = this.settlements.get(periodId)
    if (!period || !this.visibleDeal(this.deals.get(period.dealId)!, actor)) throw new HttpError(404, '结算期间不存在')
    const key = cleanText(input.idempotencyKey, 'Idempotency-Key', 160)
    if (input.lines !== undefined && !Array.isArray(input.lines)) throw new HttpError(400, 'lines 必须是数组')
    if (input.lines && new Set(input.lines.map((line) => line.executionId)).size !== input.lines.length) throw new HttpError(400, '确认明细不能重复')
    const fingerprint = this.requestFingerprint({ periodId, lines: [...(input.lines ?? [])].sort((left, right) => left.executionId.localeCompare(right.executionId)) })
    const prior = this.replay(`settlement:${periodId}`, key, actor, fingerprint)
    if (prior) return period
    if (period.status !== 'under_review') throw new HttpError(409, '结算期间必须先提交核对再确认')
    const executions = [...this.executions.values()].filter((row) => this.executionBelongsToPeriod(row, period))
    if (executions.length === 0) throw new HttpError(409, '结算期间没有可确认的执行记录')
    const legacyIds = new Set(executions.filter((execution) => !execution.purchaseContractId && !execution.saleContractId).map((execution) => execution.id))
    if (legacyIds.size && [...this.settlements.values()].some((other) => other.id !== period.id && other.revisions.some((revision) => revision.lines.some((line) => legacyIds.has(line.executionId))))) throw new HttpError(409, '历史执行已归属其他结算期间，不能重复结算')
    const supplied = new Map((input.lines ?? []).map((line) => [line.executionId, decimal(line.confirmedAmount, '确认金额', false, 2).toString(2)]))
    if ([...supplied.keys()].some((id) => !executions.some((execution) => execution.id === id))) throw new HttpError(400, '确认明细包含期间外执行记录')
    const revisionId = randomUUID()
    const lines = executions.map((execution) => {
      const estimated = period.direction === 'receivable' ? execution.profitSnapshot.revenueAmount : execution.profitSnapshot.purchaseCostAmount
      const adjustments = period.adjustments.filter((row) => row.executionId === execution.id)
      const adjustment = sumDecimals(adjustments.map((row) => DecimalValue.parse(row.amount))).toString(2)
      const confirmedAmount = decimalString(supplied.get(execution.id) ?? DecimalValue.parse(estimated).add(DecimalValue.parse(adjustment)).toString(2), '确认金额', 2, { nonNegative: true })
      return { id: randomUUID(), revisionId, executionId: execution.id, estimatedAmount: estimated, confirmedAmount, adjustmentAmount: adjustment }
    })
    const total = decimalString(sumDecimals(lines.map((line) => DecimalValue.parse(line.confirmedAmount))).toString(2), '确认合计', 2, { nonNegative: true })
    period.currentRevision += 1
    period.revisions.push({ id: revisionId, periodId, revisionNumber: period.currentRevision, status: 'confirmed', totalConfirmedAmount: total, confirmedByAuthUserId: actor.authUserId, confirmedAt: new Date().toISOString(), lines })
    period.status = 'confirmed'; period.updatedAt = new Date().toISOString()
    this.idempotency.set(`settlement:${periodId}:${key}`, { type: 'settlement_revision', id: revisionId, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('settlement.confirmed', 'settlement_period', period.id, actor)
    return period
  }

  async reopenSettlement(periodId: string, reason: string, actor: RicherActor) {
    const period = this.settlements.get(periodId)
    if (!period || !this.visibleDeal(this.deals.get(period.dealId)!, actor)) throw new HttpError(404, '结算期间不存在')
    if (period.status !== 'confirmed') throw new HttpError(409, '只有已确认期间可以重开')
    cleanText(reason, '重开原因', 500)
    period.status = 'reopened'; period.updatedAt = new Date().toISOString()
    this.auditEvent('settlement.reopened', 'settlement_period', period.id, actor, reason)
    return period
  }

  async addAdjustment(periodId: string, input: { executionId: string; amount: string; reason: string }, actor: RicherActor) {
    const period = this.settlements.get(periodId)
    if (!period || !this.visibleDeal(this.deals.get(period.dealId)!, actor)) throw new HttpError(404, '结算期间不存在')
    if (period.status !== 'reopened') throw new HttpError(409, '只有重开的期间可以增加调整')
    const execution = this.executions.get(input.executionId)
    if (!execution || !this.executionBelongsToPeriod(execution, period)) throw new HttpError(400, '调整执行记录不属于该期间')
    const adjustment: Adjustment = { id: randomUUID(), executionId: execution.id, amount: DecimalValue.parse(decimalString(input.amount, '调整金额', 2), { field: '调整金额' }).toString(2), reason: cleanText(input.reason, '调整原因', 500), createdAt: new Date().toISOString() }
    period.adjustments.push(adjustment); period.updatedAt = new Date().toISOString()
    this.auditEvent('settlement.adjustment_added', 'settlement_period', period.id, actor, input.reason)
    return period
  }

  private async isDealLocked(dealId: string) { return [...this.settlements.values()].some((period) => period.dealId === dealId && period.currentRevision > 0) }
  private executionBelongsToPeriod(execution: Execution, period: SettlementPeriod) { const legacy = !execution.purchaseContractId && !execution.saleContractId && this.deals.get(execution.dealId)!.currentTermsVersion > 0; return execution.dealId === period.dealId && execution.executionDate >= period.periodStart && execution.executionDate <= period.periodEnd && (!period.contractId || legacy || (period.direction === 'receivable' ? execution.saleContractId === period.contractId : execution.purchaseContractId === period.contractId)) }
  private isExecutionLocked(execution: Execution) { return [...this.settlements.values()].some((period) => period.currentRevision > 0 && this.executionBelongsToPeriod(execution, period)) }

  async insertDocument(input: InsertDocumentInput, actor: RicherActor) {
    await this.assertDocumentTarget(input.linkedType, input.linkedId, actor)
    const prior = input.replacesDocumentId ? this.documents.get(input.replacesDocumentId) : undefined
    if (input.replacesDocumentId && (!prior || prior.linkedType !== input.linkedType || prior.linkedId !== input.linkedId || !prior.isCurrent)) throw new HttpError(409, '被替换的文件版本无效')
    const documentKind = input.documentKind ?? 'supporting'
    if (!['main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement'].includes(documentKind)) throw new HttpError(400, '资料类型无效')
    if (documentKind === 'main_contract' && input.linkedType !== 'legal_contract') throw new HttpError(400, '合同主件必须关联法律合同')
    if ((documentKind === 'quotation' || documentKind === 'addendum') && input.linkedType !== 'legal_contract') throw new HttpError(400, '报价单或补充协议必须关联法律合同')
    if (documentKind === 'order' && input.linkedType !== 'execution') throw new HttpError(400, '订单文件必须关联订单执行记录')
    if (documentKind === 'reconciliation_statement' && input.linkedType !== 'settlement_period') throw new HttpError(400, '对账单备份必须关联对账周期')
    if (prior && input.linkedType === 'legal_contract' && documentKind === 'main_contract') throw new HttpError(409, '合同主件更新必须通过合同修订完成')
    if (!prior && input.linkedType === 'legal_contract' && documentKind === 'main_contract' && [...this.documents.values()].some((document) => document.linkedType === 'legal_contract' && document.linkedId === input.linkedId && document.documentKind === 'main_contract' && document.isCurrent)) throw new HttpError(409, '合同已存在当前主件，请使用更新版本')
    if (prior && prior.documentKind !== documentKind) throw new HttpError(400, '新版本必须保持相同资料类型')
    if (prior && !input.changeReason?.trim()) throw new HttpError(400, '上传新版本必须填写变更原因')
    if (prior) prior.isCurrent = false
    const contractRevisionId = input.linkedType === 'legal_contract' ? this.legalContracts.get(input.linkedId)?.revisions.at(-1)?.id ?? null : null
    const id = randomUUID(); const document: RicherDocument = { fileName: input.fileName, mimeType: input.mimeType, byteSize: input.byteSize, sha256: input.sha256, storageKey: input.storageKey, linkedType: input.linkedType, linkedId: input.linkedId, ownerAuthUserId: actor.authUserId, contractRevisionId, id, rootDocumentId: prior?.rootDocumentId ?? id, version: prior ? prior.version + 1 : 1, isCurrent: true, documentKind, changeReason: input.changeReason?.trim() || '', createdAt: new Date().toISOString() }
    this.documents.set(document.id, document)
    this.auditEvent(prior ? 'document.versioned' : 'document.created', 'document', document.id, actor)
    return document
  }

  async assertDocumentTarget(linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) {
    if (linkedType === 'party') {
      if (!this.parties.has(linkedId)) throw new HttpError(404, '文件关联对象不存在')
      return
    }
    const dealId = linkedType === 'trade_deal' ? linkedId : linkedType === 'execution' ? this.executions.get(linkedId)?.dealId : linkedType === 'settlement_period' ? this.settlements.get(linkedId)?.dealId : this.legalContracts.get(linkedId)?.dealId
    if (!dealId) throw new HttpError(404, '文件关联对象不存在')
    this.requiredDeal(dealId, actor)
  }

  async listDocuments(actor: RicherActor) { const visible = await Promise.all([...this.documents.values()].map(async (document) => await this.getDocument(document.id, actor))); return visible.filter((document): document is RicherDocument => Boolean(document)) }
  async getDocument(id: string, actor: RicherActor) {
    const document = this.documents.get(id)
    if (!document) return null
    if (isGlobalReader(actor) || document.ownerAuthUserId === actor.authUserId) return document
    const dealId = document.linkedType === 'trade_deal' ? document.linkedId : document.linkedType === 'execution' ? this.executions.get(document.linkedId)?.dealId : document.linkedType === 'settlement_period' ? this.settlements.get(document.linkedId)?.dealId : document.linkedType === 'legal_contract' ? this.legalContracts.get(document.linkedId)?.dealId : undefined
    return dealId && this.deals.get(dealId)?.ownerAuthUserId === actor.authUserId ? document : null
  }

  private async contributionSourceData(actor: RicherActor): Promise<ContributionSourceData> {
    const deals = await this.listDeals(actor)
    const dealIds = new Set(deals.map(deal => deal.id))
    const contracts = (await this.listLegalContracts(actor)).filter(contract => dealIds.has(contract.dealId))
    const executions = (await this.listExecutions(actor)).map(execution => {
      const deal = this.deals.get(execution.dealId)!
      const sale = execution.saleContractRevisionId
        ? this.legalContracts.get(execution.saleContractId!)?.revisions.find(revision => revision.id === execution.saleContractRevisionId)
        : undefined
      const currency = sale?.currency ?? deal.currency
      if (!currency) throw new HttpError(409, '执行记录缺少冻结的币种证据')
      return { execution, currency }
    })
    return {
      deals,
      executions,
      freightOrders: await this.listFreight(actor),
      settlements: await this.listSettlementPeriods(actor),
      otherCosts: await this.listOtherCosts(actor),
      contractAmountItems: contracts.flatMap(contract => (contract.amountItems ?? []).map(item => ({ item, dealId: contract.dealId }))),
      declarations: await this.listVerifiedProfitDeclarations(actor),
    }
  }

  async listVerifiedProfitDeclarations(actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) {
    if (filters.month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    return [...this.verifiedProfitDeclarations.values()]
      .filter(row => this.visibleDeal(this.deals.get(row.dealId)!, actor) && (!filters.dealId || row.dealId === filters.dealId) && (!filters.month || row.month === filters.month) && (!filters.currency || row.currency === filters.currency))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.revision - left.revision)
  }

  async createVerifiedProfitDeclaration(dealId: string, input: CreateVerifiedProfitDeclarationInput, actor: RicherActor) {
    if (actor.role !== 'admin' && actor.role !== 'finance') throw new HttpError(403, '只有 Richer 管理员或财务可以核实业务利润')
    const deal = this.requiredDeal(dealId, actor)
    if (deal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以新增已核实利润声明')
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    if (!['CNY', 'USD', 'HKD', 'EUR'].includes(input.currency)) throw new HttpError(400, '币种无效')
    const reason = cleanText(input.reason, '核实说明', 500)
    const key = cleanText(input.idempotencyKey, 'Idempotency-Key', 200)
    const evidenceDocumentIds = [...new Set(input.evidenceDocumentIds)]
    const componentEvidenceDocumentIds = [...new Set([input.components.freight, input.components.directCost, input.components.otherCost, input.components.adjustments, input.components.specialLoss].flatMap(component => component.evidenceDocumentIds))]
    if (componentEvidenceDocumentIds.some(id => !evidenceDocumentIds.includes(id))) throw new HttpError(400, '组件核实凭证必须同时列入声明总凭证')
    const fingerprint = this.requestFingerprint({ dealId, ...input, evidenceDocumentIds })
    const prior = this.replay(`verified-profit:${dealId}`, key, actor, fingerprint)
    if (prior) return this.verifiedProfitDeclarations.get(prior.id)!
    const current = (await this.listVerifiedProfitDeclarations(actor, { dealId, month: input.month, currency: input.currency }))[0]
    if ((input.baseRevision ?? 0) !== (current?.revision ?? 0)) throw new HttpError(409, '核实声明版本已变化，请刷新后重试')

    const documents = await this.listDocuments(actor)
    const evidence = evidenceDocumentIds.map(id => documents.find(document => document.id === id))
    if (evidence.some(document => !document)) throw new HttpError(400, '核实凭证不存在或无权访问')
    const documentDealId = (document: RicherDocument) => document.linkedType === 'trade_deal' ? document.linkedId : document.linkedType === 'execution' ? this.executions.get(document.linkedId)?.dealId : document.linkedType === 'settlement_period' ? this.settlements.get(document.linkedId)?.dealId : document.linkedType === 'legal_contract' ? this.legalContracts.get(document.linkedId)?.dealId : undefined
    if (evidence.some(document => document && documentDealId(document) !== deal.id)) throw new HttpError(400, '核实凭证必须属于当前业务')

    const data = await this.contributionSourceData(actor)
    const scopedExecutions = data.executions.filter(row => row.execution.dealId === deal.id && row.execution.executionDate.startsWith(`${input.month}-`) && row.currency === input.currency).map(row => row.execution)
    let components: VerifiedProfitDeclaration['components']
    try {
      components = prepareVerifiedProfitComponents({ deal, currency: input.currency, executions: scopedExecutions }, data, { ...input, reason, evidenceDocumentIds, idempotencyKey: key })
    } catch (error) {
      throw new HttpError(409, error instanceof Error ? error.message : '当前业务证据不足以完成利润核实')
    }
    const declaration: VerifiedProfitDeclaration = {
      id: randomUUID(), dealId, month: input.month, currency: input.currency, revision: (current?.revision ?? 0) + 1,
      components, reason, evidenceDocumentIds, createdByAuthUserId: actor.authUserId, idempotencyKey: key, inputHash: fingerprint, createdAt: new Date().toISOString(),
    }
    this.verifiedProfitDeclarations.set(declaration.id, declaration)
    this.idempotency.set(`verified-profit:${dealId}:${key}`, { type: 'verified_profit_declaration', id: declaration.id, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('verified_profit.declared', 'trade_deal', dealId, actor)
    return declaration
  }

  async verifiedProfitReview(dealId: string, filters: { month: string; currency: Currency }, actor: RicherActor): Promise<VerifiedProfitReview> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    const deal = this.requiredDeal(dealId, actor)
    const data = await this.contributionSourceData(actor)
    const executions = data.executions.filter(row => row.execution.dealId === dealId && row.execution.executionDate.startsWith(`${filters.month}-`) && row.currency === filters.currency).map(row => row.execution)
    return buildVerifiedProfitReview({ deal, currency: filters.currency, executions }, data, filters.month)
  }

  async contributionReport(actor: RicherActor, filters: ContributionFilters) {
    try {
      return buildContributionReport(await this.contributionSourceData(actor), filters, isGlobalReader(actor) ? 'global' : 'owner')
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, error instanceof Error ? error.message : '经营贡献查询条件无效')
    }
  }

  async reportingSummary(actor: RicherActor, filters: ReportingFilters = {}) {
    const { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, month } = normalizedReportingFilters(filters)
    const deals = (await this.listDeals(actor)).filter(deal => (!customerGroupId || deal.customerGroupId === customerGroupId) && (!businessPortfolioId || deal.businessPortfolioId === businessPortfolioId) && (!dealId || deal.id === dealId) && (!customerPartyId || deal.customerPartyId === customerPartyId) && (!productId || deal.productId === productId))
    const dealIds = new Set(deals.map(deal => deal.id))
    const executions = (await this.listExecutions(actor)).filter(execution => dealIds.has(execution.dealId) && (!month || execution.executionDate.startsWith(`${month}-`)))
    const contracts = (await this.listLegalContracts(actor)).filter(contract => dealIds.has(contract.dealId))
    const amountContexts = contracts.flatMap(contract => (contract.amountItems ?? []).filter(item => !month || item.occurredOn.startsWith(`${month}-`)).map(item => ({ item, deal: this.deals.get(contract.dealId)! })))
    const otherCostContexts = (await this.listOtherCosts(actor)).flatMap(item => {
      if (!dealIds.has(item.dealId)) return []
      const reportingItem = otherCostForReportingMonth(item, month)
      return reportingItem ? [{ item: reportingItem, deal: this.deals.get(item.dealId)!, quantityUnit: this.legalContracts.get(item.saleContractId)?.quantityUnit ?? this.legalContracts.get(item.purchaseContractId)?.quantityUnit ?? '件' }] : []
    })
    const settlements = (await this.listSettlementPeriods(actor)).filter(period => dealIds.has(period.dealId))
    const contexts = executions.map((execution) => {
      const deal = this.deals.get(execution.dealId)!
      const cashBaseDates = deriveCashBaseDates(execution, settlements)
      if (execution.purchaseContractRevisionId && execution.saleContractRevisionId) {
        const purchase = this.legalContracts.get(execution.purchaseContractId!)?.revisions.find(revision => revision.id === execution.purchaseContractRevisionId)
        const sale = this.legalContracts.get(execution.saleContractId!)?.revisions.find(revision => revision.id === execution.saleContractRevisionId)
        const currency = sale?.currency ?? deal.currency
        const quantityUnit = sale?.quantityUnit ?? purchase?.quantityUnit
        if (!currency || !quantityUnit) throw new HttpError(409, '执行记录缺少冻结的币种或数量单位证据')
        return { execution, deal, currency, quantityUnit, purchasePaymentDays: purchase?.paymentDays ?? null, salePaymentDays: sale?.paymentDays ?? null, ...cashBaseDates }
      }
      const terms = deal.terms.find(row => row.version === execution.termsVersion)
      if (!deal.currency || !terms) throw new HttpError(409, '历史执行记录缺少冻结的条款证据')
      return { execution, deal, currency: deal.currency, quantityUnit: '件', purchasePaymentDays: terms.purchasePaymentDays, salePaymentDays: terms.salePaymentDays, ...cashBaseDates }
    })
    const executionIds = new Set(executions.map(execution => execution.id))
    const confirmedPeriods = settlements.filter(period => period.status === 'confirmed')
    const currencies = new Set([...executions.map((execution) => execution.saleContractId ? this.legalContracts.get(execution.saleContractId)?.currency : this.deals.get(execution.dealId)!.currency), ...amountContexts.map(context => context.item.currency), ...otherCostContexts.map(context => context.item.currency)].filter((value): value is Currency => Boolean(value)))
    const currency = currencies.size > 1 ? 'MIXED' : currencies.values().next().value ?? 'CNY'
    const mixed = currency === 'MIXED'
    const sum = (selector: (execution: Execution) => string) => sumDecimals(executions.map((execution) => DecimalValue.parse(selector(execution)))).toString(2)
    const confirmedAmounts = (direction: SettlementDirection) => confirmedPeriods.filter(period => period.direction === direction).flatMap(period => (period.revisions.find(revision => revision.revisionNumber === period.currentRevision)?.lines ?? []).filter(line => executionIds.has(line.executionId)).map(line => line.confirmedAmount))
    const confirmedReceivable = confirmedAmounts('receivable')
    const confirmedPayable = confirmedAmounts('payable')
    const estimatedRevenueAmount = mixed ? null : sum((row) => row.profitSnapshot.revenueAmount)
    const contractAmountSummary = buildContractAmountSummary(amountContexts, currency)
    const baseContributionMarginAmount = mixed ? null : sum((row) => row.profitSnapshot.contributionMarginAmount)
    const otherCostAmount = mixed ? null : sumDecimals(otherCostContexts.map(context => DecimalValue.parse(context.item.effectiveAmount))).toString(2)
    const estimatedContributionMarginAmount = mixed ? null : DecimalValue.parse(baseContributionMarginAmount!).add(DecimalValue.parse(contractAmountSummary.contributionMarginImpactAmount ?? '0')).subtract(DecimalValue.parse(otherCostAmount!)).toString(2)
    const estimatedContributionMarginRate = calculateContributionMarginRate(estimatedRevenueAmount, estimatedContributionMarginAmount)
    return {
      scope: isGlobalReader(actor) ? 'global' : 'owner', currency, estimatedRevenueAmount, estimatedPurchaseCostAmount: mixed ? null : sum((row) => row.profitSnapshot.purchaseCostAmount),
      estimatedFreightCostAmount: mixed ? null : sum((row) => row.profitSnapshot.freightCostAmount), estimatedDirectCostAmount: mixed ? null : DecimalValue.parse(sum((row) => row.profitSnapshot.allocatedDirectCostAmount)).add(DecimalValue.parse(otherCostAmount!)).toString(2), estimatedContributionMarginAmount, estimatedContributionMarginRate,
      estimatedNetReceivablePosition: mixed ? null : sumDecimals(confirmedReceivable.map((value) => DecimalValue.parse(value)).concat(confirmedPayable.map((value) => DecimalValue.parse(value).multiply(DecimalValue.parse('-1')))).concat(DecimalValue.parse(contractAmountSummary.contributionMarginImpactAmount ?? '0')).concat(DecimalValue.parse(otherCostAmount!).multiply(DecimalValue.parse('-1')))).toString(2),
      contractAmountSummary,
      executionCount: executions.length, fullCyclePortfolio: buildFullCyclePortfolio(deals, contracts, otherCostContexts), ...buildReportingAnalytics(contexts, amountContexts, otherCostContexts), generatedAt: new Date().toISOString(),
    } satisfies ReportingSummary
  }
  async rebuildReporting(actor: RicherActor) { this.auditEvent('reporting.rebuilt', 'reporting_projection', 'all', actor); return this.reportingSummary(actor) }
  async recordAudit(action: string, targetType: string, targetId: string, actor: RicherActor) { this.auditEvent(action, targetType, targetId, actor) }
  async listAudit() { return [...this.audit].reverse() }
}

export function sha256Buffer(buffer: Buffer) { return createHash('sha256').update(buffer).digest('hex') }
