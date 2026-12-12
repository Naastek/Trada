import { isGlobalReader } from '../../../server/domain.js'
import { createHash,randomUUID } from 'node:crypto'
import { repo_activateLegalContract,repo_assignLegalContractDeal,repo_createContractAmountItem,repo_createContractLegalEvent,repo_createContractLink,repo_createContractOtherCost,repo_createDealOtherCost,repo_createExecutionBasis,repo_createLegalContract,repo_createOtherCost,repo_deactivateLegalContract,repo_deleteContractLink,repo_deleteLegalContract,repo_findContractByFileSha256,repo_listContractLinks,repo_listLegalContracts,repo_listOtherCosts,repo_reconcileOtherCost,repo_requiredOtherCostLink,repo_reviseLegalContract,repo_saveExecutionBasis,repo_updateDraftLegalContract,repo_updateExecutionBasis,repo_upsertContractLines } from './memoryContracts.js'
import { repo_archiveDeal,repo_createDeal,repo_createExecution,repo_createFreight,repo_deleteDeal,repo_getDeal,repo_listDeals,repo_listExecutions,repo_listFreight,repo_presentDeal,repo_refreshSnapshot,repo_updateDeal } from './memoryDealsExecution.js'
import { repo_buildOwnEntity,repo_buildProduct,repo_createBusinessPortfolio,repo_createCategory,repo_createCustomerGroup,repo_createCustomerTitle,repo_createOwnEntity,repo_createParty,repo_createProduct,repo_deleteBusinessPortfolio,repo_deleteCategory,repo_deleteCustomerGroup,repo_deleteCustomerTitle,repo_deleteOwnEntity,repo_deleteParty,repo_deleteProduct,repo_listBusinessPortfolios,repo_listCategories,repo_listCustomerGroups,repo_listCustomerTitles,repo_listOwnEntities,repo_listParties,repo_listProducts,repo_updateBusinessPortfolio,repo_updateCategory,repo_updateCustomerGroup,repo_updateCustomerGroupBusinessSettings,repo_updateCustomerTitle,repo_updateOwnEntity,repo_updateOwnEntityBusinessSettings,repo_updateParty,repo_updatePartyBusinessSettings,repo_updateProduct,repo_updateProductBusinessSettings } from './memoryMasterData.js'
import { cleanText,dateValue,decimal,redactReason,taxRate } from './memoryRepositoryHelpers.js'
import { repo_addAdjustment,repo_assertDocumentTarget,repo_completeDocumentCleanup,repo_confirmSettlement,repo_contributionReport,repo_contributionSourceData,repo_createSettlementPeriod,repo_createVerifiedProfitDeclaration,repo_executionBelongsToPeriod,repo_failDocumentCleanup,repo_getDocument,repo_insertDocument,repo_isDealLocked,repo_isExecutionLocked,repo_listAudit,repo_listDocuments,repo_listPendingDocumentCleanup,repo_listSettlementPeriods,repo_listVerifiedProfitDeclarations,repo_markSettlementUnderReview,repo_rebuildReporting,repo_recordAudit,repo_reopenSettlement,repo_reportingSummary,repo_verifiedProfitReview } from './memorySettlementsReports.js'


import type {
AuditEvent,
BusinessPortfolio,
Category,
ContractAmountItem,
ContractLegalEvent,
ContractLink,
ContributionFilters,
CreateVerifiedProfitDeclarationInput,
Currency,
CustomerGroup,
CustomerTitle,
Execution,
ExecutionBasis,
FreightOrder,
LegalContract,
OtherCostItem,
OwnEntity,
Party,
PartyRole,
Product,
QuotaDeductionBasis,
ReportingFilters,
RicherActor,
RicherDocument,
RicherFulfillmentOverview,
SettlementPeriod,
SyncPactaFulfillmentsResult,
TradeDeal,
VerifiedProfitDeclaration,
VerifiedProfitReview
} from '../../../server/domain.js'

import { isOwnerVisibleToActor } from '../../../server/domain.js'

import type {
AllocateVehicleFreightInput,
BusinessPortfolioInput,
ConfirmSettlementInput,
ContractCommercialInput,
ContractEvidenceDocumentInput,
ContractLineInput,
ContractMainDocumentInput,
CreateContractAmountItemInput,
CreateContractLegalEventInput,
CreateContractLinkInput,
CreateExecutionInput,
CreateFreightInput,
CreateLegalContractInput,
CreateOtherCostInput,
CreatePartyInput,
CreateProductInput,
CreateSettlementPeriodInput,
CreateTradeDealInput,
CustomerGroupBusinessSettingsInput,
CustomerGroupInput,
CustomerTitleInput,
ExecutionBasisInput,
InsertDocumentInput,
OwnEntityBusinessSettingsInput,
OwnEntityInput,
PartyBusinessSettingsInput,
ProductBusinessSettingsInput,
ReconcileOtherCostInput,
ResolveVarianceSpecialLossInput,
ReviseLegalContractInput,
RicherBusinessRepository,
SyncPactaFulfillmentsInput,
UpdateBusinessPortfolioInput,
UpdateDraftLegalContractInput,
UpdatePartyInput,
UpdateProductInput,
UpdateTradeDealInput,
} from '../../../server/businessRepositoryTypes.js'

export type {
AllocateVehicleFreightInput,BusinessPortfolioInput,ConfirmSettlementInput,
ContractCommercialInput,ContractEvidenceDocumentInput,ContractLineInput,ContractMainDocumentInput,CreateContractAmountItemInput,CreateContractLegalEventInput,CreateContractLinkInput,CreateExecutionInput,CreateFreightInput,CreateLegalContractInput,CreateOtherCostInput,CreatePartyInput,CreateProductInput,CreateSettlementPeriodInput,CreateTradeDealInput,CustomerGroupBusinessSettingsInput,CustomerGroupInput,CustomerTitleInput,DuplicateContractLookupResult,ExecutionBasisInput,InsertDocumentInput,OtherCostWriteResult,OwnEntityBusinessSettingsInput,OwnEntityInput,PartyBusinessSettingsInput,ProductBusinessSettingsInput,ReconcileOtherCostInput,ResolveVarianceSpecialLossInput,ReviseLegalContractInput,RicherBusinessRepository,SyncPactaFulfillmentsInput,UpdateBusinessPortfolioInput,UpdateDraftLegalContractInput,UpdatePartyInput,UpdateProductInput,UpdateTradeDealInput
} from '../../../server/businessRepositoryTypes.js'

import { deriveContractLifecycle } from '../../../server/contractLifecycle.js'

import { DecimalValue,sumDecimals } from '../../../server/decimal.js'

import { HttpError } from '../../../server/httpError.js'







import { type ContributionSourceData } from '../../../server/verifiedProfit.js'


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
  readonly reminderSettlements = new Map<string, import('../../../server/domain.js').PaymentReminderSettlement>()
  readonly audit: AuditEvent[] = []
  readonly documentCleanupJobs = new Map<string, { attempts: number; lastError: string }>()
   readonly idempotency = new Map<string, { type: string; id: string; actorAuthUserId: string; fingerprint: string }>()

   requestFingerprint(value: unknown) {
    const canonical = (input: unknown): unknown => Array.isArray(input)
      ? input.map(canonical)
      : input && typeof input === 'object'
        ? Object.fromEntries(Object.entries(input as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, canonical(entry)]))
        : input
    return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
  }

   replay(type: string, key: string, actor: RicherActor, fingerprint: string) {
    const prior = this.idempotency.get(`${type}:${key}`)
    if (!prior) return null
    if (prior.actorAuthUserId !== actor.authUserId || prior.fingerprint !== fingerprint) throw new HttpError(409, 'Idempotency-Key 已用于不同请求')
    return prior
  }

   auditEvent(action: string, targetType: string, targetId: string, actor: RicherActor, reason = '') {
    void reason
    this.audit.push({ id: randomUUID(), action, actorAuthUserId: actor.authUserId, targetType, targetId, reason: redactReason(), createdAt: new Date().toISOString() })
  }

   visibleDeal(deal: TradeDeal, actor: RicherActor) {
    return isOwnerVisibleToActor(deal.ownerAuthUserId, actor)
  }

   requiredDeal(id: string, actor: RicherActor) {
    const deal = this.deals.get(id)
    if (!deal || !this.visibleDeal(deal, actor)) throw new HttpError(404, '业务不存在')
    return deal
  }

   requiredActiveParty(id: string) {
    const party = this.parties.get(id)
    if (!party || party.status !== 'active') throw new HttpError(400, '请选择启用的往来主体')
    return party
  }

   requiredPartyRole(id: string, role: PartyRole) {
    const party = this.parties.get(id)
    if (!party || party.status !== 'active' || !party.roles.includes(role)) throw new HttpError(400, `所选往来单位不具备 ${role} 角色`)
    return party
  }

   contractCommercial(input: Partial<ContractCommercialInput> & { effectiveDate?: string; expiryDate?: string }, direction: 'purchase' | 'sale' | 'other', current?: LegalContract) {
    void direction
    if (input.directCosts !== undefined) throw new HttpError(400, '其他成本不属于合同内容，请在背靠背关系中追加')
    const ownEntityId = input.ownEntityId ?? current?.ownEntityId ?? null
    const ownEntity = ownEntityId ? this.ownEntities.get(ownEntityId) : undefined
    if ((!ownEntityId && !current) || (ownEntityId && (!ownEntity || (ownEntity.status !== 'active' && ownEntityId !== current?.ownEntityId)))) throw new HttpError(400, '请选择启用的合同抬头')
    const partyId = input.partyId ?? current?.partyId ?? ''
    this.requiredActiveParty(partyId)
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
    const tradeTerm = input.tradeTerm !== undefined ? (input.tradeTerm ?? null) : (current?.tradeTerm ?? null)
    if (tradeTerm && !['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'].includes(tradeTerm)) throw new HttpError(400, '贸易术语无效')
    const priceBasis = input.priceBasis ?? (tradeTerm ? (['EXW', 'FCA', 'FAS', 'FOB'].includes(tradeTerm) ? 'ex_works' as const : 'delivered' as const) : current?.priceBasis ?? null)
    if (priceBasis && !['delivered', 'ex_works'].includes(priceBasis)) throw new HttpError(400, '合同价格基准无效')
    const paymentDays = input.paymentDays ?? current?.paymentDays ?? null
    if (paymentDays !== null && (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 3650)) throw new HttpError(400, '合同账期天数无效')
    const executionStartSource = input.executionStartDate ?? input.effectiveDate ?? current?.executionStartDate ?? current?.effectiveDate
    const executionEndSource = input.executionEndDate ?? input.expiryDate ?? current?.executionEndDate ?? current?.expiryDate
    const executionStartDate = executionStartSource ? dateValue(executionStartSource, '合同履行开始日期') : null
    const executionEndDate = executionEndSource ? dateValue(executionEndSource, '合同履行结束日期') : null
    if (executionStartDate && executionEndDate && executionEndDate < executionStartDate) throw new HttpError(400, '合同履行结束日期不能早于开始日期')
    const directCosts = (current?.directCosts ?? []).map((cost) => ({ id: randomUUID(), label: cost.label, amount: cost.amount, allocationPolicy: 'quantity' as const }))
    return { ownEntityId, partyId, customerTitleId, currency, quantity, quantityUnit, pricingMode, unitPrice, totalAmount, taxBasis: contractTaxBasis, taxRate: contractTaxRate, priceBasis, tradeTerm, paymentDays, executionStartDate, executionEndDate, directCosts }
  }

   visibleContract(contract: LegalContract | undefined, actor: RicherActor) {
    if (!contract) return false
    if (contract.dealId) {
      const deal = this.deals.get(contract.dealId)
      return Boolean(deal && this.visibleDeal(deal, actor))
    }
    if (isGlobalReader(actor)) return true
    const owner = contract.ownerAuthUserId ?? ''
    return owner === actor.authUserId || Boolean(actor.subordinateAuthUserIds?.includes(owner))
  }

   contractProductIds(inputProductIds: string[] | undefined, deal: TradeDeal | null, current?: LegalContract) {
    const productIds = (inputProductIds ?? current?.productIds ?? (deal?.productId ? [deal.productId] : [])).map((id) => id.trim())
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

   executionBasisView(basis: ExecutionBasis) {
    const consumed = sumDecimals([...this.executions.values()]
      .filter((execution) => execution.purchaseExecutionBasisId === basis.id || execution.saleExecutionBasisId === basis.id)
      .map((execution) => DecimalValue.parse(execution.quantity)))
    const remaining = basis.quantity ? DecimalValue.parse(basis.quantity).subtract(consumed) : null
    return { ...basis, consumedQuantity: consumed.toString(3), remainingQuantity: remaining?.toString(3) ?? null }
  }

   legalContractView(contract: LegalContract) {
    const executionBases = [...this.executionBases.values()].filter((basis) => basis.contractId === contract.id).map((basis) => this.executionBasisView(basis))
    const legalEvents = [...this.contractLegalEvents.values()].filter((event) => event.contractId === contract.id)
    const amountItems = [...this.contractAmountItems.values()].filter((item) => item.contractId === contract.id)
    const hasCurrentMainDocument = [...this.documents.values()].some((document) => document.linkedType === 'legal_contract' && document.linkedId === contract.id && document.documentKind === 'main_contract' && document.isCurrent)
    Object.assign(contract, deriveContractLifecycle(contract, { hasCurrentMainDocument, legalEvents, executionBases }), { legalEvents, executionBases, amountItems })
    return contract
  }

   insertContractEvidence(contract: LegalContract, input: ContractEvidenceDocumentInput, actor: RicherActor, contractRevisionId = contract.revisions.at(-1)!.id) {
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

   normalizeExecutionBasisInput(contract: LegalContract, input: ExecutionBasisInput) {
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

   previousDate(value: string) {
    const date = new Date(`${value}T00:00:00.000Z`)
    date.setUTCDate(date.getUTCDate() - 1)
    return date.toISOString().slice(0, 10)
  }

   ensureInitialExecutionBasis(contract: LegalContract, actor: RicherActor) {
    if ([...this.executionBases.values()].some((basis) => basis.contractId === contract.id && basis.entryStatus === 'completed')) return
    const revision = contract.revisions.at(-1)!
    const evidence = [...this.documents.values()]
      .filter((document) => document.linkedType === 'legal_contract' && document.linkedId === contract.id && (document.contractRevisionId === revision.id || document.documentKind === 'main_contract'))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]
    const effectiveStartDate = contract.executionStartDate ?? contract.effectiveDate
    const effectiveEndDate = contract.executionEndDate ?? contract.expiryDate
    if (!evidence || !contract.quantity || !contract.quantityUnit || !contract.currency || !contract.taxBasis || contract.taxRate === null || !contract.priceBasis || contract.paymentDays === null || !effectiveStartDate || !effectiveEndDate) return
    const now = new Date().toISOString()
    const id = randomUUID()
    const sourceType = evidence.documentKind === 'quotation' ? 'quotation' : evidence.documentKind === 'addendum' ? 'addendum' : evidence.documentKind === 'order' ? 'confirmed_order' : 'contract'
    const interval = {
      id: randomUUID(), basisId: id, originDraftBasisId: null, contractRevisionId: revision.id, sourceDocumentId: evidence.id,
      startDate: effectiveStartDate, endDate: effectiveEndDate, currency: contract.currency, pricingMode: contract.pricingMode, unitPrice: contract.unitPrice, totalAmount: contract.totalAmount,
      taxBasis: contract.taxBasis, taxRate: contract.taxRate, priceBasis: contract.priceBasis, paymentDays: contract.paymentDays, directCosts: revision.directCosts,
      entryStatus: 'completed' as const, changeReason: '完成合同录入时生成初始执行价格', createdByAuthUserId: actor.authUserId, createdAt: now,
    }
    this.executionBases.set(id, {
      id, contractId: contract.id, basisNumber: contract.contractNumber, sourceType, sourceDocumentId: evidence.id, contractRevisionId: revision.id,
      purpose: 'independent', targetBasisId: null, entryStatus: 'completed', quantity: contract.quantity, quantityUnit: contract.quantityUnit, validFrom: effectiveStartDate, validTo: effectiveEndDate,
      consumedQuantity: '0.000', remainingQuantity: contract.quantity, priceIntervals: [interval], createdByAuthUserId: actor.authUserId, completedAt: now, createdAt: now, updatedAt: now,
    })
    this.auditEvent('execution_basis.completed', 'execution_basis', id, actor)
  }

  async listParties() { return repo_listParties.call(this) }
  async listCustomerGroups() { return repo_listCustomerGroups.call(this) }
  async createCustomerGroup(input: CustomerGroupInput, actor: RicherActor) { return repo_createCustomerGroup.call(this, input, actor) }
  async updateCustomerGroup(id: string, input: CustomerGroupInput & { status: CustomerGroup['status'] }, actor: RicherActor) { return repo_updateCustomerGroup.call(this, id, input, actor) }
  async updateCustomerGroupBusinessSettings(id: string, input: CustomerGroupBusinessSettingsInput, actor: RicherActor) { return repo_updateCustomerGroupBusinessSettings.call(this, id, input, actor) }
  async deleteCustomerGroup(id: string, actor: RicherActor) { return repo_deleteCustomerGroup.call(this, id, actor) }
  async listBusinessPortfolios(actor: RicherActor) { return repo_listBusinessPortfolios.call(this, actor) }
  async createBusinessPortfolio(input: BusinessPortfolioInput, actor: RicherActor) { return repo_createBusinessPortfolio.call(this, input, actor) }
  async updateBusinessPortfolio(id: string, input: UpdateBusinessPortfolioInput, actor: RicherActor) { return repo_updateBusinessPortfolio.call(this, id, input, actor) }
  async deleteBusinessPortfolio(id: string, actor: RicherActor) { return repo_deleteBusinessPortfolio.call(this, id, actor) }
  async listCategories() { return repo_listCategories.call(this) }
  async createCategory(value: string, actor: RicherActor) { return repo_createCategory.call(this, value, actor) }
  async updateCategory(id: string, value: string, status: Category['status'], actor: RicherActor) { return repo_updateCategory.call(this, id, value, status, actor) }
  async deleteCategory(id: string, actor: RicherActor) { return repo_deleteCategory.call(this, id, actor) }
  async listOwnEntities() { return repo_listOwnEntities.call(this) }
  async createOwnEntity(input: OwnEntityInput, actor: RicherActor) { return repo_createOwnEntity.call(this, input, actor) }
  async updateOwnEntity(id: string, input: OwnEntityInput & { status: OwnEntity['status'] }, actor: RicherActor) { return repo_updateOwnEntity.call(this, id, input, actor) }
  async updateOwnEntityBusinessSettings(id: string, input: OwnEntityBusinessSettingsInput, actor: RicherActor) { return repo_updateOwnEntityBusinessSettings.call(this, id, input, actor) }
  async deleteOwnEntity(id: string, actor: RicherActor) { return repo_deleteOwnEntity.call(this, id, actor) }
   buildOwnEntity(id: string, input: OwnEntityInput, createdAt = new Date().toISOString()): OwnEntity { return repo_buildOwnEntity.call(this, id, input, createdAt) }
  async listProducts() { return repo_listProducts.call(this) }
  async createProduct(input: CreateProductInput, actor: RicherActor) { return repo_createProduct.call(this, input, actor) }
  async updateProduct(id: string, input: UpdateProductInput, actor: RicherActor) { return repo_updateProduct.call(this, id, input, actor) }
  async updateProductBusinessSettings(id: string, input: ProductBusinessSettingsInput, actor: RicherActor) { return repo_updateProductBusinessSettings.call(this, id, input, actor) }
  async deleteProduct(id: string, actor: RicherActor) { return repo_deleteProduct.call(this, id, actor) }
   buildProduct(id: string, code: string, input: CreateProductInput & { status?: Product['status'] }, createdAt = new Date().toISOString()): Product { return repo_buildProduct.call(this, id, code, input, createdAt) }

  async createParty(input: CreatePartyInput, actor: RicherActor) { return repo_createParty.call(this, input, actor) }

  async updateParty(id: string, input: UpdatePartyInput, actor: RicherActor) { return repo_updateParty.call(this, id, input, actor) }
  async updatePartyBusinessSettings(id: string, input: PartyBusinessSettingsInput, actor: RicherActor) { return repo_updatePartyBusinessSettings.call(this, id, input, actor) }

  async deleteParty(id: string, actor: RicherActor) { return repo_deleteParty.call(this, id, actor) }

  async listCustomerTitles(_actor: RicherActor, customerPartyId?: string) { return repo_listCustomerTitles.call(this, _actor, customerPartyId) }

  async createCustomerTitle(input: CustomerTitleInput, actor: RicherActor) { return repo_createCustomerTitle.call(this, input, actor) }

  async updateCustomerTitle(id: string, input: CustomerTitleInput & { status: CustomerTitle['status'] }, actor: RicherActor) { return repo_updateCustomerTitle.call(this, id, input, actor) }

  async deleteCustomerTitle(id: string, actor: RicherActor) { return repo_deleteCustomerTitle.call(this, id, actor) }

   presentDeal(deal: TradeDeal): TradeDeal { return repo_presentDeal.call(this, deal) }
  async listDeals(actor: RicherActor) { return repo_listDeals.call(this, actor) }
  async getDeal(id: string, actor: RicherActor) { return repo_getDeal.call(this, id, actor) }

  async createDeal(input: CreateTradeDealInput, actor: RicherActor) { return repo_createDeal.call(this, input, actor) }

  async updateDeal(id: string, input: UpdateTradeDealInput, actor: RicherActor) { return repo_updateDeal.call(this, id, input, actor) }

  async deleteDeal(id: string, actor: RicherActor) { return repo_deleteDeal.call(this, id, actor) }

  async archiveDeal(id: string, actor: RicherActor) { return repo_archiveDeal.call(this, id, actor) }

  async listExecutions(actor: RicherActor, dealId?: string) { return repo_listExecutions.call(this, actor, dealId) }

  async createExecution(input: CreateExecutionInput, actor: RicherActor) { return repo_createExecution.call(this, input, actor) }

  async listFreight(actor: RicherActor) { return repo_listFreight.call(this, actor) }

  async createFreight(input: CreateFreightInput, actor: RicherActor) { return repo_createFreight.call(this, input, actor) }

  async updateContractQuotaDeductionBasis(contractId: string, basis: QuotaDeductionBasis, actor: RicherActor) {
    if (!['auto_direction', 'outbound', 'received'].includes(basis)) throw new HttpError(400, '合同扣量口径无效')
    const contract = this.legalContracts.get(contractId)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在或无权访问')
    if (contract.status === 'archived') throw new HttpError(409, '已归档合同不能修改扣量口径')
    contract.quotaDeductionBasis = basis
    contract.updatedAt = new Date().toISOString()
    this.auditEvent('legal_contract.quota_deduction_basis_updated', 'legal_contract', contractId, actor)
    return this.legalContractView(contract)
  }

  async getFulfillmentOverview(_actor: RicherActor): Promise<RicherFulfillmentOverview> {
    void _actor
    return {
      items: [],
      vehicleGroups: [],
      pendingQuoteItems: [],
      varianceCandidates: [],
      summary: {
        totalFeedCount: 0, pendingPickupCount: 0, syncedCount: 0, readyToSyncCount: 0,
        pendingQuoteCount: 0, unallocatedVehicleCount: 0, unresolvedVarianceCount: 0,
        inTransitCount: 0, actualReceivedCount: 0,
      },
      generatedAt: new Date().toISOString(),
    }
  }

  async syncPactaFulfillments(_input: SyncPactaFulfillmentsInput, _actor: RicherActor): Promise<SyncPactaFulfillmentsResult> {
    void _input; void _actor
    return { createdCount: 0, updatedCount: 0, unchangedCount: 0, pendingQuoteCount: 0, skippedLockedCount: 0, executionIds: [] }
  }

  async allocateVehicleGroupFreight(_input: AllocateVehicleFreightInput, _actor: RicherActor): Promise<FreightOrder> {
    void _input; void _actor
    throw new HttpError(501, '内存测试仓储不支持 Pacta 车辆分摊，请使用 Core PostgreSQL 仓储')
  }

  async resolveExecutionVariance(_executionId: string, _input: ResolveVarianceSpecialLossInput, _actor: RicherActor, _document?: ContractEvidenceDocumentInput): Promise<{ amountItem: ContractAmountItem; execution: Execution }> {
    void _executionId; void _input; void _actor; void _document
    throw new HttpError(501, '内存测试仓储不支持途损特殊单，请使用 Core PostgreSQL 仓储')
  }

   refreshSnapshot(execution: Execution, overrides: { allocatedDirectCostAmount?: string; purchaseCostAmount?: string; revenueAmount?: string } = {}) { return repo_refreshSnapshot.call(this, execution, overrides) }

  async listLegalContracts(actor: RicherActor, dealId?: string) { return repo_listLegalContracts.call(this, actor, dealId) }

  async listContractLinks(actor: RicherActor, dealId?: string) { return repo_listContractLinks.call(this, actor, dealId) }

  async createContractLink(input: CreateContractLinkInput, actor: RicherActor) { return repo_createContractLink.call(this, input, actor) }

  async deleteContractLink(id: string, actor: RicherActor) { return repo_deleteContractLink.call(this, id, actor) }

  async listOtherCosts(actor: RicherActor, filters: { dealId?: string; contractId?: string; contractLinkId?: string } = {}) { return repo_listOtherCosts.call(this, actor, filters) }

   requiredOtherCostLink(id: string, actor: RicherActor) { return repo_requiredOtherCostLink.call(this, id, actor) }

  async createOtherCost(contractLinkId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_createOtherCost.call(this, contractLinkId, input, actor, document) }

  async createDealOtherCost(dealId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_createDealOtherCost.call(this, dealId, input, actor, document) }

  async createContractOtherCost(contractId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_createContractOtherCost.call(this, contractId, input, actor, document) }

  async reconcileOtherCost(id: string, input: ReconcileOtherCostInput, actor: RicherActor, document: ContractEvidenceDocumentInput) { return repo_reconcileOtherCost.call(this, id, input, actor, document) }

  async assignLegalContractDeal(id: string, dealId: string | null, actor: RicherActor) { return repo_assignLegalContractDeal.call(this, id, dealId, actor) }

  async createLegalContract(input: CreateLegalContractInput, actor: RicherActor) { return repo_createLegalContract.call(this, input, actor) }

  async updateDraftLegalContract(id: string, input: UpdateDraftLegalContractInput, actor: RicherActor) { return repo_updateDraftLegalContract.call(this, id, input, actor) }

  async reviseLegalContract(id: string, input: ReviseLegalContractInput, actor: RicherActor, documentInput?: ContractMainDocumentInput) { return repo_reviseLegalContract.call(this, id, input, actor, documentInput) }

  async upsertContractLines(contractId: string, lines: ContractLineInput[], actor: RicherActor, options?: { mode?: 'replace' | 'quote_update'; sourceDocument?: ContractEvidenceDocumentInput }) { return repo_upsertContractLines.call(this, contractId, lines, actor, options) }

  async findContractByFileSha256(sha256: string, actor: RicherActor) { return repo_findContractByFileSha256.call(this, sha256, actor) }

  async activateLegalContract(id: string, actor: RicherActor) { return repo_activateLegalContract.call(this, id, actor) }

  async deactivateLegalContract(id: string, actor: RicherActor) { return repo_deactivateLegalContract.call(this, id, actor) }

   saveExecutionBasis(contract: LegalContract, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput | undefined, existing?: ExecutionBasis) { return repo_saveExecutionBasis.call(this, contract, input, actor, document, existing) }

  async createExecutionBasis(contractId: string, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput) { return repo_createExecutionBasis.call(this, contractId, input, actor, document) }

  async updateExecutionBasis(id: string, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_updateExecutionBasis.call(this, id, input, actor, document) }

  async createContractLegalEvent(contractId: string, input: CreateContractLegalEventInput, actor: RicherActor, document: ContractEvidenceDocumentInput) { return repo_createContractLegalEvent.call(this, contractId, input, actor, document) }

  async createContractAmountItem(contractId: string, input: CreateContractAmountItemInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_createContractAmountItem.call(this, contractId, input, actor, document) }

  async deleteLegalContract(id: string, actor: RicherActor) { return repo_deleteLegalContract.call(this, id, actor) }

  async listPendingDocumentCleanup() { return repo_listPendingDocumentCleanup.call(this) }
  async completeDocumentCleanup(storageKey: string) { return repo_completeDocumentCleanup.call(this, storageKey) }
  async failDocumentCleanup(storageKey: string, message: string) { return repo_failDocumentCleanup.call(this, storageKey, message) }

  async listSettlementPeriods(actor: RicherActor) { return repo_listSettlementPeriods.call(this, actor) }

  async createSettlementPeriod(input: CreateSettlementPeriodInput, actor: RicherActor) { return repo_createSettlementPeriod.call(this, input, actor) }

  async markSettlementUnderReview(periodId: string, actor: RicherActor) { return repo_markSettlementUnderReview.call(this, periodId, actor) }

  async confirmSettlement(periodId: string, input: ConfirmSettlementInput, actor: RicherActor) { return repo_confirmSettlement.call(this, periodId, input, actor) }

  async reopenSettlement(periodId: string, reason: string, actor: RicherActor) { return repo_reopenSettlement.call(this, periodId, reason, actor) }

  async addAdjustment(periodId: string, input: { executionId: string; amount: string; reason: string }, actor: RicherActor) { return repo_addAdjustment.call(this, periodId, input, actor) }

   async isDealLocked(dealId: string) { return repo_isDealLocked.call(this, dealId) }
   executionBelongsToPeriod(execution: Execution, period: SettlementPeriod) { return repo_executionBelongsToPeriod.call(this, execution, period) }
   isExecutionLocked(execution: Execution) { return repo_isExecutionLocked.call(this, execution) }

  async insertDocument(input: InsertDocumentInput, actor: RicherActor) { return repo_insertDocument.call(this, input, actor) }

  async assertDocumentTarget(linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) { return repo_assertDocumentTarget.call(this, linkedType, linkedId, actor) }

  async listDocuments(actor: RicherActor) { return repo_listDocuments.call(this, actor) }
  async getDocument(id: string, actor: RicherActor) { return repo_getDocument.call(this, id, actor) }

   async contributionSourceData(actor: RicherActor): Promise<ContributionSourceData> { return repo_contributionSourceData.call(this, actor) }

  async listVerifiedProfitDeclarations(actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) { return repo_listVerifiedProfitDeclarations.call(this, actor, filters) }

  async createVerifiedProfitDeclaration(dealId: string, input: CreateVerifiedProfitDeclarationInput, actor: RicherActor) { return repo_createVerifiedProfitDeclaration.call(this, dealId, input, actor) }

  async verifiedProfitReview(dealId: string, filters: { month: string; currency: Currency }, actor: RicherActor): Promise<VerifiedProfitReview> { return repo_verifiedProfitReview.call(this, dealId, filters, actor) }

  async contributionReport(actor: RicherActor, filters: ContributionFilters) { return repo_contributionReport.call(this, actor, filters) }

  async reportingSummary(actor: RicherActor, filters: ReportingFilters = {}) { return repo_reportingSummary.call(this, actor, filters) }
  async rebuildReporting(actor: RicherActor) { return repo_rebuildReporting.call(this, actor) }
  async recordAudit(action: string, targetType: string, targetId: string, actor: RicherActor) { return repo_recordAudit.call(this, action, targetType, targetId, actor) }
  async listAudit() { return repo_listAudit.call(this) }
  private async filterVisibleReminderKeys(
    items: Array<{ reminderKey: string; settledByAuthUserId?: string }>,
    actor: RicherActor,
  ): Promise<Set<string>> {
    if (!items.length) return new Set()
    if (isGlobalReader(actor)) return new Set(items.map((item) => item.reminderKey))
    const visibleExecutions = new Set((await this.listExecutions(actor)).map((row) => row.id))
    const visibleContracts = await this.listLegalContracts(actor)
    const visibleContractIds = new Set(visibleContracts.map((row) => row.id))
    const visibleAmountItemIds = new Set(visibleContracts.flatMap((row) => (row.amountItems ?? []).map((item) => item.id)))
    const visibleOtherCostIds = new Set((await this.listOtherCosts(actor)).map((row) => row.id))
    const visibleFreightIds = new Set((await this.listFreight(actor)).map((row) => row.id))
    const visibleKeys = new Set<string>()
    for (const item of items) {
      const key = item.reminderKey
      let ok = false
      if (key.startsWith('exec-pay:')) ok = visibleExecutions.has(key.slice('exec-pay:'.length))
      else if (key.startsWith('exec-rec:')) ok = visibleExecutions.has(key.slice('exec-rec:'.length))
      else if (key.startsWith('contract:')) {
        const rest = key.slice('contract:'.length)
        const colonIdx = rest.indexOf(':')
        const contractId = colonIdx >= 0 ? rest.slice(0, colonIdx) : rest
        ok = visibleContractIds.has(contractId)
      } else if (key.startsWith('amount-item:')) ok = visibleAmountItemIds.has(key.slice('amount-item:'.length))
      else if (key.startsWith('cost:')) ok = visibleOtherCostIds.has(key.slice('cost:'.length))
      else if (key.startsWith('freight:')) ok = visibleFreightIds.has(key.slice('freight:'.length))
      else ok = Boolean(item.settledByAuthUserId && isOwnerVisibleToActor(item.settledByAuthUserId, actor))
      if (ok) visibleKeys.add(key)
    }
    return visibleKeys
  }

  async listReminderSettlements(actor: RicherActor) {
    const all = [...this.reminderSettlements.values()].sort((a, b) => b.settledAt.localeCompare(a.settledAt))
    if (!all.length || isGlobalReader(actor)) return all
    const visibleKeys = await this.filterVisibleReminderKeys(all, actor)
    return all.filter((item) => visibleKeys.has(item.reminderKey))
  }
  async settleReminder(input: { reminderKey: string; direction: 'payable' | 'receivable'; note?: string }, actor: RicherActor) {
    const key = cleanText(input.reminderKey, 'reminderKey', 200)
    if (!isGlobalReader(actor)) {
      const visibleKeys = await this.filterVisibleReminderKeys([{ reminderKey: key }], actor)
      if (!visibleKeys.has(key)) throw new HttpError(404, '提醒对应的单据不存在或无权操作')
    }
    const row: import('../../../server/domain.js').PaymentReminderSettlement = {
      reminderKey: key,
      direction: input.direction,
      settledAt: new Date().toISOString(),
      settledByAuthUserId: actor.authUserId,
      note: (input.note ?? '').trim().slice(0, 500),
    }
    this.reminderSettlements.set(key, row)
    this.auditEvent('finance_reminder.settled', 'finance_reminder', key, actor)
    return row
  }
  async unsettleReminder(reminderKey: string, actor: RicherActor) {
    const key = cleanText(reminderKey, 'reminderKey', 200)
    if (!isGlobalReader(actor)) {
      const existing = this.reminderSettlements.get(key)
      const visibleKeys = await this.filterVisibleReminderKeys(
        [{ reminderKey: key, settledByAuthUserId: existing?.settledByAuthUserId }],
        actor,
      )
      if (!visibleKeys.has(key)) throw new HttpError(404, '提醒对应的单据不存在或无权操作')
    }
    this.reminderSettlements.delete(key)
    this.auditEvent('finance_reminder.unsettled', 'finance_reminder', key, actor)
  }
}


export function sha256Buffer(buffer: Buffer) { return createHash('sha256').update(buffer).digest('hex') }