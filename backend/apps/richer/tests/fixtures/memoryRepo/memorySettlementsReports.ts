import { hasRicherPermission } from '../../../server/permissions.js'
import { randomUUID } from 'node:crypto'
import type { MemoryRicherBusinessRepository } from './businessRepository.js'
import type {
ConfirmSettlementInput,
CreateSettlementPeriodInput,
InsertDocumentInput
} from '../../../server/businessRepositoryTypes.js'
import { DecimalValue,sumDecimals } from '../../../server/decimal.js'
import type {
Adjustment,
ContributionFilters,
CreateVerifiedProfitDeclarationInput,
Currency,
Execution,
ReportingFilters,
ReportingSummary,
RicherActor,
RicherDocument,
SettlementDirection,
SettlementPeriod,
VerifiedProfitDeclaration,
VerifiedProfitReview
} from '../../../server/domain.js'
import { isGlobalReader } from '../../../server/domain.js'
import { HttpError } from '../../../server/httpError.js'
import { cleanText,dateValue,decimal,normalizedReportingFilters } from './memoryRepositoryHelpers.js'
import { buildContractAmountSummary,buildContractAnalysis,buildFullCyclePortfolio,buildReportingAnalytics,buildReportingOtherCostContexts,calculateContributionMarginRate,deriveCashBaseDates,filterContractsForReporting,summarizeReportingOtherCostAdjustments } from '../../../server/reporting.js'
import { decimalString } from '../../../server/validation.js'
import { buildContributionReport,buildVerifiedProfitReview,prepareVerifiedProfitComponents,type ContributionSourceData } from '../../../server/verifiedProfit.js'

export async function repo_listPendingDocumentCleanup(this: MemoryRicherBusinessRepository) { return [...this.documentCleanupJobs.keys()] }

export async function repo_completeDocumentCleanup(this: MemoryRicherBusinessRepository, storageKey: string) { this.documentCleanupJobs.delete(storageKey) }

export async function repo_failDocumentCleanup(this: MemoryRicherBusinessRepository, storageKey: string, message: string) { const current = this.documentCleanupJobs.get(storageKey); if (current) this.documentCleanupJobs.set(storageKey, { attempts: current.attempts + 1, lastError: message.slice(0, 500) }) }

export async function repo_listSettlementPeriods(this: MemoryRicherBusinessRepository, actor: RicherActor) { return [...this.settlements.values()].filter((period) => !period.dealId || this.visibleDeal(this.deals.get(period.dealId)!, actor)) }

export async function repo_createSettlementPeriod(this: MemoryRicherBusinessRepository, input: CreateSettlementPeriodInput, actor: RicherActor) {
    const deal = this.requiredDeal(input.dealId, actor)
    if (input.direction !== 'receivable' && input.direction !== 'payable') throw new HttpError(400, '结算方向无效')
    const start = dateValue(input.periodStart, '期间开始日期'); const end = dateValue(input.periodEnd, '期间结束日期')
    if (start > end) throw new HttpError(400, '期间结束日期不能早于开始日期')
    const contract = this.legalContracts.get(input.contractId)
    if (!contract || contract.dealId !== deal.id || (input.direction === 'receivable' ? contract.direction !== 'sale' : contract.direction !== 'purchase')) throw new HttpError(400, '所选合同与业务或对账方向不匹配')
    if (contract.documentNature === 'framework') throw new HttpError(400, '框架合同不可直接创建出货对账单，请选择具体执行子单')
    if (input.direction === 'receivable' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能创建应收结算')
    if (!contract.partyId) throw new HttpError(400, '所选合同缺少往来主体')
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

export async function repo_markSettlementUnderReview(this: MemoryRicherBusinessRepository, periodId: string, actor: RicherActor) {
    const period = this.settlements.get(periodId)
    if (!period || (period.dealId && !this.visibleDeal(this.deals.get(period.dealId)!, actor))) throw new HttpError(404, '结算期间不存在')
    if (period.status !== 'open' && period.status !== 'reopened') throw new HttpError(409, '仅待核对或已重开的结算期间可以提交核对')
    period.status = 'under_review'
    period.updatedAt = new Date().toISOString()
    this.auditEvent('settlement_period.review_started', 'settlement_period', period.id, actor)
    return period
  }

export async function repo_confirmSettlement(this: MemoryRicherBusinessRepository, periodId: string, input: ConfirmSettlementInput, actor: RicherActor) {
    const period = this.settlements.get(periodId)
    if (!period || (period.dealId && !this.visibleDeal(this.deals.get(period.dealId)!, actor))) throw new HttpError(404, '结算期间不存在')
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

export async function repo_reopenSettlement(this: MemoryRicherBusinessRepository, periodId: string, reason: string, actor: RicherActor) {
    const period = this.settlements.get(periodId)
    if (!period || (period.dealId && !this.visibleDeal(this.deals.get(period.dealId)!, actor))) throw new HttpError(404, '结算期间不存在')
    if (period.status !== 'confirmed') throw new HttpError(409, '只有已确认期间可以重开')
    cleanText(reason, '重开原因', 500)
    period.status = 'reopened'; period.updatedAt = new Date().toISOString()
    this.auditEvent('settlement.reopened', 'settlement_period', period.id, actor, reason)
    return period
  }

export async function repo_addAdjustment(this: MemoryRicherBusinessRepository, periodId: string, input: { executionId: string; amount: string; reason: string }, actor: RicherActor) {
    const period = this.settlements.get(periodId)
    if (!period || (period.dealId && !this.visibleDeal(this.deals.get(period.dealId)!, actor))) throw new HttpError(404, '结算期间不存在')
    if (period.status !== 'reopened') throw new HttpError(409, '只有重开的期间可以增加调整')
    const execution = this.executions.get(input.executionId)
    if (!execution || !this.executionBelongsToPeriod(execution, period)) throw new HttpError(400, '调整执行记录不属于该期间')
    const adjustment: Adjustment = { id: randomUUID(), executionId: execution.id, amount: DecimalValue.parse(decimalString(input.amount, '调整金额', 2), { field: '调整金额' }).toString(2), reason: cleanText(input.reason, '调整原因', 500), createdAt: new Date().toISOString() }
    period.adjustments.push(adjustment); period.updatedAt = new Date().toISOString()
    this.auditEvent('settlement.adjustment_added', 'settlement_period', period.id, actor, input.reason)
    return period
  }

export async function repo_isDealLocked(this: MemoryRicherBusinessRepository, dealId: string) { return [...this.settlements.values()].some((period) => period.dealId === dealId && period.currentRevision > 0) }

export function repo_executionBelongsToPeriod(this: MemoryRicherBusinessRepository, execution: Execution, period: SettlementPeriod) { const deal = execution.dealId ? this.deals.get(execution.dealId) : undefined; const legacy = !execution.purchaseContractId && !execution.saleContractId && Boolean(deal && deal.currentTermsVersion > 0); return execution.dealId === period.dealId && execution.executionDate >= period.periodStart && execution.executionDate <= period.periodEnd && (!period.contractId || legacy || (period.direction === 'receivable' ? execution.saleContractId === period.contractId : execution.purchaseContractId === period.contractId)) }

export function repo_isExecutionLocked(this: MemoryRicherBusinessRepository, execution: Execution) { return [...this.settlements.values()].some((period) => period.currentRevision > 0 && this.executionBelongsToPeriod(execution, period)) }

export async function repo_insertDocument(this: MemoryRicherBusinessRepository, input: InsertDocumentInput, actor: RicherActor) {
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

export async function repo_assertDocumentTarget(this: MemoryRicherBusinessRepository, linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) {
    if (linkedType === 'party') {
      if (!this.parties.has(linkedId)) throw new HttpError(404, '文件关联对象不存在')
      return
    }
    if (linkedType === 'legal_contract') {
      const contract = this.legalContracts.get(linkedId)
      if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '文件关联对象不存在')
      return
    }
    const dealId = linkedType === 'trade_deal' ? linkedId : linkedType === 'execution' ? this.executions.get(linkedId)?.dealId : this.settlements.get(linkedId)?.dealId
    if (!dealId) throw new HttpError(404, '文件关联对象不存在')
    this.requiredDeal(dealId, actor)
  }

export async function repo_listDocuments(this: MemoryRicherBusinessRepository, actor: RicherActor) { const visible = await Promise.all([...this.documents.values()].map(async (document) => await this.getDocument(document.id, actor))); return visible.filter((document): document is RicherDocument => Boolean(document)) }

export async function repo_getDocument(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const document = this.documents.get(id)
    if (!document) return null
    const visibleOwners = new Set([actor.authUserId, ...(actor.subordinateAuthUserIds ?? [])])
    if (isGlobalReader(actor) || visibleOwners.has(document.ownerAuthUserId)) return document
    const dealId = document.linkedType === 'trade_deal' ? document.linkedId : document.linkedType === 'execution' ? this.executions.get(document.linkedId)?.dealId : document.linkedType === 'settlement_period' ? this.settlements.get(document.linkedId)?.dealId : document.linkedType === 'legal_contract' ? this.legalContracts.get(document.linkedId)?.dealId : undefined
    const dealOwner = dealId ? this.deals.get(dealId)?.ownerAuthUserId : undefined
    return dealOwner && visibleOwners.has(dealOwner) ? document : null
  }

export async function repo_contributionSourceData(this: MemoryRicherBusinessRepository, actor: RicherActor): Promise<ContributionSourceData> {
    const deals = await this.listDeals(actor)
    const dealIds = new Set(deals.map(deal => deal.id))
    const contracts = (await this.listLegalContracts(actor)).filter(contract => Boolean(contract.dealId) && dealIds.has(contract.dealId!))
    const executions = (await this.listExecutions(actor)).flatMap(execution => {
      if (!execution.dealId) return []
      const deal = this.deals.get(execution.dealId)
      if (!deal) return []
      const sale = execution.saleContractRevisionId
        ? this.legalContracts.get(execution.saleContractId!)?.revisions.find(revision => revision.id === execution.saleContractRevisionId)
        : undefined
      const purchase = execution.purchaseContractRevisionId
        ? this.legalContracts.get(execution.purchaseContractId!)?.revisions.find(revision => revision.id === execution.purchaseContractRevisionId)
        : undefined
      const currency = sale?.currency ?? purchase?.currency ?? deal.currency
      if (!currency) throw new HttpError(409, '执行记录缺少冻结的币种证据')
      return [{ execution, currency }]
    })
    return {
      deals,
      executions,
      freightOrders: await this.listFreight(actor),
      settlements: await this.listSettlementPeriods(actor),
      otherCosts: await this.listOtherCosts(actor),
      contractAmountItems: contracts.flatMap(contract => contract.dealId ? (contract.amountItems ?? []).map(item => ({ item, dealId: contract.dealId! })) : []),
      declarations: await this.listVerifiedProfitDeclarations(actor),
    }
  }

export async function repo_listVerifiedProfitDeclarations(this: MemoryRicherBusinessRepository, actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) {
    if (filters.month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    return [...this.verifiedProfitDeclarations.values()]
      .filter(row => this.visibleDeal(this.deals.get(row.dealId)!, actor) && (!filters.dealId || row.dealId === filters.dealId) && (!filters.month || row.month === filters.month) && (!filters.currency || row.currency === filters.currency))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.revision - left.revision)
  }

export async function repo_createVerifiedProfitDeclaration(this: MemoryRicherBusinessRepository, dealId: string, input: CreateVerifiedProfitDeclarationInput, actor: RicherActor) {
    if (!hasRicherPermission(actor, 'settlements.manage')) throw new HttpError(403, '只有 Richer 管理员或财务可以核实业务利润')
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

export async function repo_verifiedProfitReview(this: MemoryRicherBusinessRepository, dealId: string, filters: { month: string; currency: Currency }, actor: RicherActor): Promise<VerifiedProfitReview> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    const deal = this.requiredDeal(dealId, actor)
    const data = await this.contributionSourceData(actor)
    const executions = data.executions.filter(row => row.execution.dealId === dealId && row.execution.executionDate.startsWith(`${filters.month}-`) && row.currency === filters.currency).map(row => row.execution)
    return buildVerifiedProfitReview({ deal, currency: filters.currency, executions }, data, filters.month)
  }

export async function repo_contributionReport(this: MemoryRicherBusinessRepository, actor: RicherActor, filters: ContributionFilters) {
    try {
      return buildContributionReport(await this.contributionSourceData(actor), filters, isGlobalReader(actor) ? 'global' : 'owner')
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, error instanceof Error ? error.message : '经营贡献查询条件无效')
    }
  }

export async function repo_reportingSummary(this: MemoryRicherBusinessRepository, actor: RicherActor, filters: ReportingFilters = {}) {
    const { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, tradeType, month } = normalizedReportingFilters(filters)
    const allContracts = await this.listLegalContracts(actor)
    const dealsMatchingProduct = productId
      ? new Set(allContracts.filter(c => (c.productIds ?? []).includes(productId) || (c.lines ?? []).some(l => l.productId === productId)).map(c => c.dealId))
      : null
    const deals = (await this.listDeals(actor)).filter(deal =>
      (!customerGroupId || deal.customerGroupId === customerGroupId)
      && (!businessPortfolioId || deal.businessPortfolioId === businessPortfolioId)
      && (!dealId || deal.id === dealId)
      && (!customerPartyId || deal.customerPartyId === customerPartyId)
      && (!productId || deal.productId === productId || Boolean(dealsMatchingProduct?.has(deal.id)))
      && (!tradeType || (tradeType === '__unclassified__' ? !deal.tradeType?.trim() : deal.tradeType?.trim() === tradeType)),
    )
    const dealIds = new Set(deals.map(deal => deal.id))
    const dealsById = new Map(deals.map(deal => [deal.id, deal]))
    const [parties, products] = await Promise.all([this.listParties(), this.listProducts()])
    const partyById = new Map(parties.map(party => [party.id, party]))
    const allVisibleExecutions = (await this.listExecutions(actor)).filter(execution => Boolean(execution.dealId) && dealIds.has(execution.dealId!))
    const executionMonthById = new Map(allVisibleExecutions.map(e => [e.id, e.executionDate.slice(0, 7)]))
    const executionDealIdById = new Map(
      allVisibleExecutions
        .filter((e): e is typeof e & { dealId: string } => Boolean(e.dealId))
        .map(e => [e.id, e.dealId]),
    )
    const executions = month
      ? allVisibleExecutions.filter(execution => execution.executionDate.startsWith(`${month}-`))
      : allVisibleExecutions
    const contracts = filterContractsForReporting(allContracts, dealsById, { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, tradeType }, partyById)
    const visibleContractIds = new Set(contracts.map(contract => contract.id))
    const amountContexts = contracts.filter(contract => Boolean(contract.dealId)).flatMap(contract => (contract.amountItems ?? []).filter(item => !month || item.occurredOn.startsWith(`${month}-`)).map(item => ({ item, deal: dealsById.get(contract.dealId!)! })))
    const { dealContexts: otherCostContexts, analysisContexts: contractAnalysisOtherCostContexts } = buildReportingOtherCostContexts(
      await this.listOtherCosts(actor),
      dealsById,
      this.legalContracts,
      visibleContractIds,
      month,
    )
    const settlements = (await this.listSettlementPeriods(actor)).filter(period => (period.dealId ? dealIds.has(period.dealId) : (period.contractId ? visibleContractIds.has(period.contractId) : false)))
    const freightOrders = await this.listFreight(actor)
    const contexts = executions.map((execution) => {
      const deal = execution.dealId ? this.deals.get(execution.dealId) ?? null : null
      const cashBaseDates = deriveCashBaseDates(execution, settlements)
      if (execution.purchaseContractRevisionId && execution.saleContractRevisionId) {
        const purchase = this.legalContracts.get(execution.purchaseContractId!)?.revisions.find(revision => revision.id === execution.purchaseContractRevisionId)
        const sale = this.legalContracts.get(execution.saleContractId!)?.revisions.find(revision => revision.id === execution.saleContractRevisionId)
        const currency = sale?.currency ?? purchase?.currency ?? deal?.currency
        const quantityUnit = execution.quantityUnit ?? sale?.quantityUnit ?? purchase?.quantityUnit
        if (!currency || !quantityUnit) throw new HttpError(409, '执行记录缺少冻结的币种或数量单位证据')
        return { execution, deal, currency, quantityUnit, purchasePaymentDays: purchase?.paymentDays ?? null, salePaymentDays: sale?.paymentDays ?? null, ...cashBaseDates }
      }
      const terms = deal?.terms.find(row => row.version === execution.termsVersion)
      if (!deal?.currency || !terms) throw new HttpError(409, '历史执行记录缺少冻结的条款证据')
      return { execution, deal, currency: deal.currency, quantityUnit: '件', purchasePaymentDays: terms.purchasePaymentDays, salePaymentDays: terms.salePaymentDays, ...cashBaseDates }
    })
    const executionIds = new Set(executions.map(execution => execution.id))
    const confirmedPeriods = settlements.filter(period => period.status === 'confirmed')
    const analyticsOptions = { month, allDealsById: dealsById, executionMonthById, executionDealIdById }
    const otherCostAdj = summarizeReportingOtherCostAdjustments(otherCostContexts, analyticsOptions)
    const currencies = new Set<Currency>([
      ...executions.map((execution) => execution.saleContractId ? this.legalContracts.get(execution.saleContractId)?.currency : (execution.dealId ? this.deals.get(execution.dealId)?.currency : 'CNY')),
      ...amountContexts.map(context => context.item.currency),
      ...otherCostAdj.totalContractOnlyByCurrency.keys(),
      ...otherCostAdj.totalCrossMonthDeltaByCurrency.keys(),
    ].filter((value): value is Currency => Boolean(value)))
    const currency = currencies.size > 1 ? 'MIXED' : currencies.values().next().value ?? 'CNY'
    const mixed = currency === 'MIXED'
    const sum = (selector: (execution: Execution) => string) => sumDecimals(executions.map((execution) => DecimalValue.parse(selector(execution)))).toString(2)
    const confirmedAmounts = (direction: SettlementDirection) => confirmedPeriods.filter(period => period.direction === direction).flatMap(period => (period.revisions.find(revision => revision.revisionNumber === period.currentRevision)?.lines ?? []).filter(line => executionIds.has(line.executionId)).map(line => line.confirmedAmount))
    const confirmedReceivable = confirmedAmounts('receivable')
    const confirmedPayable = confirmedAmounts('payable')
    const estimatedRevenueAmount = mixed ? null : sum((row) => row.profitSnapshot.revenueAmount)
    const contractAmountSummary = buildContractAmountSummary(amountContexts, currency)
    const baseContributionMarginAmount = mixed ? null : sum((row) => row.profitSnapshot.contributionMarginAmount)
    const otherCostAmount = mixed
      ? null
      : (otherCostAdj.totalContractOnlyByCurrency.get(currency) ?? DecimalValue.parse('0'))
          .add(otherCostAdj.totalCrossMonthDeltaByCurrency.get(currency) ?? DecimalValue.parse('0'))
          .toString(2)
    const estimatedContributionMarginAmount = mixed ? null : DecimalValue.parse(baseContributionMarginAmount!).add(DecimalValue.parse(contractAmountSummary.contributionMarginImpactAmount ?? '0')).subtract(DecimalValue.parse(otherCostAmount!)).toString(2)
    const estimatedContributionMarginRate = calculateContributionMarginRate(estimatedRevenueAmount, estimatedContributionMarginAmount)
    return {
      scope: isGlobalReader(actor) ? 'global' : 'owner', currency, estimatedRevenueAmount, estimatedPurchaseCostAmount: mixed ? null : sum((row) => row.profitSnapshot.purchaseCostAmount),
      estimatedFreightCostAmount: mixed ? null : sum((row) => row.profitSnapshot.freightCostAmount), estimatedDirectCostAmount: mixed ? null : DecimalValue.parse(sum((row) => row.profitSnapshot.allocatedDirectCostAmount)).add(DecimalValue.parse(otherCostAmount!)).toString(2), estimatedContributionMarginAmount, estimatedContributionMarginRate,
      estimatedNetReceivablePosition: mixed ? null : sumDecimals(confirmedReceivable.map((value) => DecimalValue.parse(value)).concat(confirmedPayable.map((value) => DecimalValue.parse(value).multiply(DecimalValue.parse('-1')))).concat(DecimalValue.parse(contractAmountSummary.contributionMarginImpactAmount ?? '0')).concat(DecimalValue.parse(otherCostAmount!).multiply(DecimalValue.parse('-1')))).toString(2),
      contractAmountSummary,
      executionCount: executions.length, fullCyclePortfolio: buildFullCyclePortfolio(deals, contracts, otherCostContexts), contractAnalysis: buildContractAnalysis(deals, contracts, contractAnalysisOtherCostContexts, { month, parties, products }), ...buildReportingAnalytics(contexts, amountContexts, otherCostContexts, freightOrders, analyticsOptions), generatedAt: new Date().toISOString(),
    } satisfies ReportingSummary
  }

export async function repo_rebuildReporting(this: MemoryRicherBusinessRepository, actor: RicherActor) { this.auditEvent('reporting.rebuilt', 'reporting_projection', 'all', actor); return this.reportingSummary(actor) }

export async function repo_recordAudit(this: MemoryRicherBusinessRepository, action: string, targetType: string, targetId: string, actor: RicherActor) { this.auditEvent(action, targetType, targetId, actor) }

export async function repo_listAudit(this: MemoryRicherBusinessRepository) { return [...this.audit].reverse() }

