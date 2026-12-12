import { randomUUID } from 'node:crypto'
import type { MemoryRicherBusinessRepository } from './businessRepository.js'
import type {
ContractEvidenceDocumentInput,
ContractLineInput,
ContractMainDocumentInput,
CreateContractAmountItemInput,
CreateContractLegalEventInput,
CreateContractLinkInput,
CreateLegalContractInput,
CreateOtherCostInput,
DuplicateContractLookupResult,
ExecutionBasisInput,
ReconcileOtherCostInput,
ReviseLegalContractInput,
UpdateDraftLegalContractInput
} from '../../../server/businessRepositoryTypes.js'
import {
OTHER_COST_TYPES,
TRADE_TERMS,
tradeTermToPriceBasis,
type ContractAmountItem,
type ContractLegalEvent,
type ContractLine,
type ContractLink,
type ExecutionBasis,
type LegalContract,
type RicherActor,
type RicherDocument
} from '../../../server/domain.js'
import { HttpError } from '../../../server/httpError.js'
import { cleanText,dateValue,decimal } from './memoryRepositoryHelpers.js'
import { withOtherCostAmounts } from '../../../server/otherCosts.js'

function normalizeMemoryContractLines(
  contractId: string,
  lines: ContractLineInput[],
  now: string,
  startSort = 0,
  sourceFileId?: string | null,
): ContractLine[] {
  return lines.map((line, idx) => {
    const pricingMode = line.pricingMode === 'total_amount' ? 'total_amount' : 'unit_price'
    const validFrom = line.validFrom ? dateValue(line.validFrom, '价格生效日') : null
    const validTo = line.validTo ? dateValue(line.validTo, '价格截止日') : null
    if (validFrom && validTo && validTo < validFrom) throw new HttpError(400, '明细价格截止日不能早于生效日')
    const taxRate = line.taxRate !== undefined && line.taxRate !== null && line.taxRate !== '' ? decimal(line.taxRate, '明细税率', false, 2).toString(2) : null
    if (taxRate !== null && Number(taxRate) > 100) throw new HttpError(400, '明细税率不能超过 100')
    const taxBasis = line.taxBasis ?? null
    if (taxBasis !== null && taxBasis !== 'tax_inclusive' && taxBasis !== 'tax_exclusive') throw new HttpError(400, '明细含税口径无效')
    const tradeTerm = line.tradeTerm ?? null
    if (tradeTerm !== null && !(TRADE_TERMS as readonly string[]).includes(tradeTerm)) throw new HttpError(400, '明细贸易术语无效')
    const priceBasis = line.priceBasis ?? (tradeTerm ? tradeTermToPriceBasis(tradeTerm) : null)
    if (priceBasis !== null && priceBasis !== 'delivered' && priceBasis !== 'ex_works') throw new HttpError(400, '明细报价交付方式无效')
    const paymentDays = line.paymentDays ?? null
    if (paymentDays !== null && (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 3650)) throw new HttpError(400, '明细账期天数无效')
    return {
      id: line.id?.trim() || randomUUID(),
      contractId,
      productId: cleanText(line.productId, '明细产品', 120),
      quantity: line.quantity ? decimal(line.quantity, '明细数量', true, 3).toString(3) : null,
      quantityUnit: line.quantityUnit?.trim() || null,
      unitWeightKg: line.unitWeightKg ? decimal(line.unitWeightKg, '包装净重', true, 4).toString(4) : null,
      pricingMode,
      unitPrice: pricingMode === 'unit_price' && line.unitPrice ? decimal(line.unitPrice, '明细单价', false, 6).toString(6) : null,
      totalAmount: pricingMode === 'total_amount' && line.totalAmount ? decimal(line.totalAmount, '明细总价', false, 2).toString(2) : null,
      taxRate,
      taxBasis,
      tradeTerm,
      priceBasis,
      paymentDays,
      validFrom,
      validTo,
      sourceFileId: line.sourceFileId ?? sourceFileId ?? null,
      changeReason: line.changeReason?.trim().slice(0, 500) ?? '',
      sortOrder: startSort + idx,
      createdAt: now,
      updatedAt: now,
    }
  })
}

export async function repo_listLegalContracts(this: MemoryRicherBusinessRepository, actor: RicherActor, dealId?: string) { return [...this.legalContracts.values()].filter((contract) => (!dealId || contract.dealId === dealId) && this.visibleContract(contract, actor)).map((contract) => this.legalContractView(contract)) }

export async function repo_listContractLinks(this: MemoryRicherBusinessRepository, actor: RicherActor, dealId?: string) {
    return [...this.contractLinks.values()].filter((link) => (!dealId || link.dealId === dealId) && this.visibleDeal(this.deals.get(link.dealId)!, actor))
  }

export async function repo_createContractLink(this: MemoryRicherBusinessRepository, input: CreateContractLinkInput, actor: RicherActor) {
    const purchase = this.legalContracts.get(input.purchaseContractId)
    const sale = this.legalContracts.get(input.saleContractId)
    if (!purchase || !sale || !this.visibleContract(purchase, actor) || !this.visibleContract(sale, actor)) throw new HttpError(404, '合同不存在或无权访问')
    if (purchase.direction !== 'purchase' || sale.direction !== 'sale') throw new HttpError(400, '背靠背关系必须连接采购合同和销售合同')
    if (!purchase.dealId || !sale.dealId || purchase.dealId !== sale.dealId) throw new HttpError(400, '背靠背合同必须属于同一业务')
    if (this.deals.get(purchase.dealId)!.status !== 'active') throw new HttpError(409, '已归档业务不能维护背靠背关系')
    if ([...this.contractLinks.values()].some((row) => row.purchaseContractId === purchase.id && row.saleContractId === sale.id)) throw new HttpError(409, '该背靠背关系已经存在')
    const link: ContractLink = { id: randomUUID(), dealId: purchase.dealId, purchaseContractId: purchase.id, saleContractId: sale.id, createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString() }
    this.contractLinks.set(link.id, link)
    this.auditEvent('contract_link.created', 'contract_link', link.id, actor)
    return link
  }

export async function repo_deleteContractLink(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const link = this.contractLinks.get(id)
    if (!link || !this.visibleDeal(this.deals.get(link.dealId)!, actor)) throw new HttpError(404, '背靠背关系不存在')
    if (this.deals.get(link.dealId)!.status !== 'active') throw new HttpError(409, '已归档业务不能维护背靠背关系')
    if ([...this.executions.values()].some((row) => row.purchaseContractId === link.purchaseContractId && row.saleContractId === link.saleContractId)) throw new HttpError(409, '该背靠背关系已有订单执行记录，不能解除')
    if ([...this.otherCosts.values()].some((row) => row.contractLinkId === id)) throw new HttpError(409, '该背靠背关系已有其他成本记录，不能解除')
    this.contractLinks.delete(id)
    this.auditEvent('contract_link.deleted', 'contract_link', id, actor)
  }

export async function repo_listOtherCosts(this: MemoryRicherBusinessRepository, actor: RicherActor, filters: { dealId?: string; contractId?: string; contractLinkId?: string } = {}) {
    return [...this.otherCosts.values()]
      .map((item) => {
        const contract = item.contractId ? this.legalContracts.get(item.contractId) : undefined
        const link = item.contractLinkId ? this.contractLinks.get(item.contractLinkId) : undefined
        const resolvedDealId = contract?.dealId ?? item.dealId ?? link?.dealId ?? null
        return { ...item, dealId: resolvedDealId }
      })
      .filter((item) => {
        const contract = item.contractId ? this.legalContracts.get(item.contractId) : undefined
        const deal = item.dealId ? this.deals.get(item.dealId) : undefined
        const visible = contract ? this.visibleContract(contract, actor) : Boolean(deal && this.visibleDeal(deal, actor))
        return visible
          && (!filters.dealId || item.dealId === filters.dealId)
          && (!filters.contractId || item.contractId === filters.contractId)
          && (!filters.contractLinkId || item.contractLinkId === filters.contractLinkId)
      })
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

export function repo_requiredOtherCostLink(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const link = this.contractLinks.get(id)
    const deal = link ? this.deals.get(link.dealId) : undefined
    if (!link || !deal || !this.visibleDeal(deal, actor)) throw new HttpError(404, '背靠背关系不存在')
    if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能维护其他成本')
    if ([...this.settlements.values()].some((period) => period.status === 'confirmed' && (period.contractId === link.purchaseContractId || period.contractId === link.saleContractId))) throw new HttpError(409, '该背靠背关系存在已确认结算，请先重开相关期间')
    return link
  }

export async function repo_createOtherCost(this: MemoryRicherBusinessRepository, contractLinkId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    const link = this.requiredOtherCostLink(contractLinkId, actor)
    if (!(OTHER_COST_TYPES as readonly string[]).includes(input.costType)) throw new HttpError(400, '其他成本类型无效')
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

export async function repo_createDealOtherCost(this: MemoryRicherBusinessRepository, dealId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    const deal = this.requiredDeal(dealId, actor)
    if (deal.status !== 'active') throw new HttpError(409, '已归档业务项目不能维护费用')
    if (!(OTHER_COST_TYPES as readonly string[]).includes(input.costType)) throw new HttpError(400, '其他成本类型无效')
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
    const fingerprint = this.requestFingerprint({ dealId, ...input, document: document ? { sha256: document.sha256, fileName: document.fileName } : null })
    const prior = this.replay(`deal-other-cost:${dealId}`, key, actor, fingerprint)
    if (prior) return { otherCost: this.otherCosts.get(prior.id)!, replayed: true }
    const evidenceDocumentId = document ? (await this.insertDocument({ ...document, linkedType: 'trade_deal', linkedId: dealId, ownerAuthUserId: actor.authUserId }, actor)).id : null
    const now = new Date().toISOString()
    const itemId = randomUUID()
    const item = withOtherCostAmounts({
      id: itemId, contractLinkId: null, dealId, purchaseContractId: null, saleContractId: null, costType: input.costType, label, currency: input.currency,
      periodStart, periodEnd, expectedPaymentDate, notes, createdByAuthUserId: actor.authUserId,
      createdAt: now, updatedAt: now,
      entries: [{ id: randomUUID(), costItemId: itemId, entryType: input.entryType, amount, occurredOn, evidenceDocumentId, notes, createdByAuthUserId: actor.authUserId, createdAt: now }],
    })
    this.otherCosts.set(item.id, item)
    this.idempotency.set(`deal-other-cost:${dealId}:${key}`, { type: 'other_cost', id: item.id, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('other_cost.created', 'other_cost', item.id, actor)
    return { otherCost: item, replayed: false }
  }

export async function repo_createContractOtherCost(this: MemoryRicherBusinessRepository, contractId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    const contract = this.legalContracts.get(contractId)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在或无权访问')
    if (contract.status === 'archived' || contract.status === 'terminated') throw new HttpError(409, '已归档或终止的合同不能追加费用')
    const deal = contract.dealId ? this.deals.get(contract.dealId) : undefined
    if (deal && deal.status !== 'active') throw new HttpError(409, '已归档合同归组不能维护费用')
    if (!(OTHER_COST_TYPES as readonly string[]).includes(input.costType)) throw new HttpError(400, '其他成本类型无效')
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
    const fingerprint = this.requestFingerprint({ contractId, ...input, document: document ? { sha256: document.sha256, fileName: document.fileName } : null })
    const prior = this.replay(`contract-other-cost:${contractId}`, key, actor, fingerprint)
    if (prior) return { otherCost: this.otherCosts.get(prior.id)!, replayed: true }
    const evidenceDocumentId = document ? (await this.insertDocument({ ...document, linkedType: 'legal_contract', linkedId: contractId, ownerAuthUserId: actor.authUserId }, actor)).id : null
    const now = new Date().toISOString()
    const itemId = randomUUID()
    const item = withOtherCostAmounts({
      id: itemId, contractId, contractLinkId: null, dealId: contract.dealId, purchaseContractId: null, saleContractId: null, costType: input.costType, label, currency: input.currency,
      periodStart, periodEnd, expectedPaymentDate, notes, createdByAuthUserId: actor.authUserId,
      createdAt: now, updatedAt: now,
      entries: [{ id: randomUUID(), costItemId: itemId, entryType: input.entryType, amount, occurredOn, evidenceDocumentId, notes, createdByAuthUserId: actor.authUserId, createdAt: now }],
    })
    this.otherCosts.set(item.id, item)
    this.idempotency.set(`contract-other-cost:${contractId}:${key}`, { type: 'other_cost', id: item.id, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('other_cost.created', 'other_cost', item.id, actor)
    return { otherCost: item, replayed: false }
  }

export async function repo_assignLegalContractDeal(this: MemoryRicherBusinessRepository, id: string, dealId: string | null, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status === 'archived' || contract.status === 'terminated') throw new HttpError(409, '已归档或终止的合同不能调整所属归组')
    const nextDealId = dealId?.trim() || null
    if (nextDealId === contract.dealId) return this.legalContractView(contract)
    if (contract.dealId) {
      const locked = [...this.contractLinks.values()].some(l => l.purchaseContractId === id || l.saleContractId === id)
        || [...this.executions.values()].some(e => e.purchaseContractId === id || e.saleContractId === id)
        || [...this.settlements.values()].some(s => s.contractId === id)
      if (locked) throw new HttpError(409, '该合同在原归组中已存在背靠背关系、订单或对账记录，不能变更所属归组')
    }
    if (nextDealId) {
      const targetDeal = this.requiredDeal(nextDealId, actor)
      if (targetDeal.status !== 'active') throw new HttpError(409, '已归档合同归组不能接收合同')
    }
    const now = new Date().toISOString()
    contract.dealId = nextDealId
    contract.updatedAt = now
    for (const cost of this.otherCosts.values()) {
      if (cost.contractId === id) cost.dealId = nextDealId
    }
    this.auditEvent('legal_contract.deal_assigned', 'legal_contract', id, actor)
    return this.legalContractView(contract)
  }

export async function repo_reconcileOtherCost(this: MemoryRicherBusinessRepository, id: string, input: ReconcileOtherCostInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    const current = this.otherCosts.get(id)
    if (!current) throw new HttpError(404, '其他成本不存在')
    const link = current.contractLinkId ? this.requiredOtherCostLink(current.contractLinkId, actor) : null
    const attachedContract = !link && current.contractId ? this.legalContracts.get(current.contractId) : null
    if (!link && attachedContract) {
      if (!this.visibleContract(attachedContract, actor)) throw new HttpError(404, '其他成本不存在')
      if (attachedContract.status === 'archived' || attachedContract.status === 'terminated') throw new HttpError(409, '已归档或终止的合同不能维护其他成本')
      const deal = attachedContract.dealId ? this.deals.get(attachedContract.dealId) : undefined
      if (deal && deal.status !== 'active') throw new HttpError(409, '已归档合同归组不能维护其他成本')
    } else if (!link) {
      if (!current.dealId) throw new HttpError(404, '其他成本不存在')
      const deal = this.requiredDeal(current.dealId, actor)
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务项目不能维护其他成本')
    }
    const actualAmount = decimal(input.actualAmount, '实际成本金额', false, 2).toString(2)
    const occurredOn = dateValue(input.occurredOn, '实际成本发生日期')
    const expectedPaymentDate = input.expectedPaymentDate ? dateValue(input.expectedPaymentDate, '预计付款日期') : current.expectedPaymentDate
    const notes = input.notes?.trim() || ''
    const key = cleanText(input.idempotencyKey, 'Idempotency-Key', 200)
    const fingerprint = this.requestFingerprint({ id, ...input, document: { sha256: document.sha256, fileName: document.fileName } })
    const prior = this.replay(`other-cost-reconcile:${id}`, key, actor, fingerprint)
    if (prior) return { otherCost: this.otherCosts.get(prior.id)!, replayed: true }
    if (current.entries.some(entry => entry.entryType === 'actual')) throw new HttpError(409, '该其他成本已登记实际金额')
    const evidenceDocumentId = link
      ? (await this.insertDocument({ ...document, linkedType: 'legal_contract', linkedId: link.saleContractId, ownerAuthUserId: actor.authUserId }, actor)).id
      : attachedContract
        ? (await this.insertDocument({ ...document, linkedType: 'legal_contract', linkedId: attachedContract.id, ownerAuthUserId: actor.authUserId }, actor)).id
        : (await this.insertDocument({ ...document, linkedType: 'trade_deal', linkedId: current.dealId!, ownerAuthUserId: actor.authUserId }, actor)).id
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

export async function repo_createLegalContract(this: MemoryRicherBusinessRepository, input: CreateLegalContractInput, actor: RicherActor) {
    const requestedDealId = input.dealId?.trim() || null
    const deal = requestedDealId ? this.requiredDeal(requestedDealId, actor) : null
    if (input.direction !== 'purchase' && input.direction !== 'sale') throw new HttpError(400, '合同方向无效')
    if (deal && deal.status !== 'active') throw new HttpError(409, '已归档业务不能新增合同')
    const id = randomUUID()
    const rawContractNumber = input.contractNumber?.trim() ?? ''
    if (rawContractNumber.length > 120) throw new HttpError(400, '合同编号长度不能超过 120')
    const contractNumber = rawContractNumber || `FC-${id.slice(0, 8).toUpperCase()}`
    if (deal && [...this.legalContracts.values()].some((row) => row.dealId === deal.id && row.direction === input.direction && row.contractNumber === contractNumber)) throw new HttpError(409, '法律合同已存在')
    const customTitle = input.title?.trim() || null
    if (customTitle && customTitle.length > 200) throw new HttpError(400, '合同名称长度不能超过 200')
    const effectiveDate = input.effectiveDate ? dateValue(input.effectiveDate, '生效日期') : null
    const expiryDate = input.expiryDate ? dateValue(input.expiryDate, '到期日期') : null
    if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
    const legacyTerms = deal?.terms.find((row) => row.version === deal.currentTermsVersion)
    const commercial = input.ownEntityId ? this.contractCommercial(input, input.direction) : (() => {
      if (!deal || !legacyTerms || !deal.currency || !deal.committedQuantity || !deal.executionStartDate || !deal.executionEndDate) throw new HttpError(400, '请选择合同抬头并完整填写合同条款')
      return { ownEntityId: null, partyId: input.direction === 'purchase' ? legacyTerms.purchasePartyId : legacyTerms.salePartyId, customerTitleId: null, currency: deal.currency, quantity: deal.committedQuantity, quantityUnit: '件', pricingMode: 'unit_price' as const, unitPrice: input.direction === 'purchase' ? legacyTerms.purchaseUnitPrice : legacyTerms.saleUnitPrice, totalAmount: null, taxBasis: legacyTerms.taxBasis, taxRate: (input.direction === 'purchase' ? legacyTerms.purchaseTaxRate : legacyTerms.saleTaxRate) ?? '0.00', priceBasis: input.direction === 'purchase' ? legacyTerms.purchasePriceBasis : legacyTerms.salePriceBasis, tradeTerm: null, paymentDays: input.direction === 'purchase' ? legacyTerms.purchasePaymentDays : legacyTerms.salePaymentDays, executionStartDate: deal.executionStartDate, executionEndDate: deal.executionEndDate, directCosts: [] }
    })()
    if (deal && input.direction === 'sale' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能新增销售合同')
    if (input.direction === 'sale' && !input.ownEntityId) this.requiredActiveParty(commercial.partyId)
    const hasLines = Boolean(input.lines?.length)
    const hasPricedLines = Boolean(input.lines?.some((line) => line.pricingMode === 'total_amount' ? Boolean(line.totalAmount) : Boolean(line.unitPrice)))
    const completeCommercialTerms = Boolean(commercial.currency && (hasLines || (commercial.quantity && commercial.quantityUnit && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null))) && commercial.taxBasis && commercial.taxRate !== null && commercial.priceBasis && commercial.paymentDays !== null && commercial.executionStartDate && commercial.executionEndDate)
    const contractStructure = input.contractStructure ?? (input.documentNature === 'framework' ? 'framework' : (hasPricedLines || Boolean(commercial.quantity && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null)) ? 'complete' : 'framework'))
    if (contractStructure !== 'complete' && contractStructure !== 'framework') throw new HttpError(400, '合同结构无效')
    const documentNature = input.documentNature ?? (contractStructure === 'framework' ? 'framework' : 'formal')
    if (!hasLines && contractStructure === 'complete' && !completeCommercialTerms) throw new HttpError(400, '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同')
    const lineProductIds = input.lines?.length ? [...new Set(input.lines.map(l => l.productId.trim()).filter(Boolean))] : []
    const extraLineProductIds = lineProductIds.filter(pid => !(input.productIds ?? []).includes(pid))
    const mergedProductIds = input.productIds !== undefined
      ? [...input.productIds, ...extraLineProductIds]
      : extraLineProductIds.length > 0
        ? extraLineProductIds
        : undefined
    const productIds = this.contractProductIds(mergedProductIds, deal)
    const now = new Date().toISOString(); const signedDate = input.signedDate ? dateValue(input.signedDate, '签署日期') : null
    const lines: ContractLine[] | undefined = input.lines?.length ? normalizeMemoryContractLines(id, input.lines, now) : undefined
    const revision = { id: randomUUID(), contractId: id, productIds, revisionNumber: 1, amendmentType: 'initial' as const, changeReason: '初始版本', contractNumber, ...commercial, signedDate, effectiveDate, expiryDate, status: 'draft' as const, createdByAuthUserId: actor.authUserId, createdAt: now, ...(input.folioReferences?.length ? { folioReferences: structuredClone(input.folioReferences) } : {}) }
    const contract: LegalContract = { id, dealId: deal?.id ?? null, productIds, ...(lines ? { lines } : {}), direction: input.direction, contractStructure, documentNature, title: customTitle, ...commercial, contractNumber, signedDate, effectiveDate, expiryDate, status: 'draft', ownerAuthUserId: actor.authUserId, currentRevision: 1, revisions: [revision], createdAt: now, updatedAt: now }
    this.legalContracts.set(contract.id, contract); this.auditEvent('legal_contract.created', 'legal_contract', contract.id, actor); return this.legalContractView(contract)
  }

export async function repo_updateDraftLegalContract(this: MemoryRicherBusinessRepository, id: string, input: UpdateDraftLegalContractInput, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status !== 'draft') throw new HttpError(409, '只有录入草稿可以直接编辑')
    const nextDealId = input.dealId !== undefined ? (input.dealId?.trim() || null) : contract.dealId
    const deal = nextDealId ? this.requiredDeal(nextDealId, actor) : null
    if (deal && deal.status !== 'active') throw new HttpError(409, '已归档业务不能编辑合同草稿')
    const contractNumber = cleanText(input.contractNumber, '合同编号', 120)
    if (deal && [...this.legalContracts.values()].some((row) => row.id !== id && row.dealId === deal.id && row.direction === contract.direction && row.contractNumber === contractNumber)) throw new HttpError(409, '法律合同已存在')
    const nextTitle = input.title !== undefined ? (input.title?.trim() || null) : (contract.title ?? null)
    const nextDocumentNature = input.documentNature ?? contract.documentNature ?? (contract.contractStructure === 'framework' ? 'framework' : 'formal')
    const signedDate = input.signedDate ? dateValue(input.signedDate, '签署日期') : null
    const effectiveDate = input.effectiveDate ? dateValue(input.effectiveDate, '生效日期') : null
    const expiryDate = input.expiryDate ? dateValue(input.expiryDate, '到期日期') : null
    if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
    const commercial = this.contractCommercial(input, contract.direction, contract)
    const lineProductIds = input.lines?.length ? [...new Set(input.lines.map(l => l.productId.trim()).filter(Boolean))] : []
    const baseProductIds = input.productIds ?? contract.productIds
    const extraLineProductIds = lineProductIds.filter(pid => !baseProductIds.includes(pid))
    const requestedProductIds = input.productIds !== undefined
      ? [...input.productIds, ...extraLineProductIds]
      : extraLineProductIds.length > 0
        ? [...contract.productIds, ...extraLineProductIds]
        : undefined
    const productIds = this.contractProductIds(requestedProductIds, deal, contract)
    if (deal && contract.direction === 'sale' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能编辑销售合同草稿')
    const hasLines = input.lines !== undefined && input.lines.length > 0
    const completeCommercialTerms = Boolean(commercial.currency && commercial.quantity && commercial.quantityUnit && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null) && commercial.taxBasis && commercial.taxRate !== null && commercial.priceBasis && commercial.paymentDays !== null && commercial.executionStartDate && commercial.executionEndDate)
    if (!hasLines && contract.contractStructure === 'complete' && !completeCommercialTerms) throw new HttpError(400, '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同')
    const now = new Date().toISOString()
    const nextStructure = hasLines
      ? (input.lines!.some((line) => line.pricingMode === 'total_amount' ? Boolean(line.totalAmount) : Boolean(line.unitPrice)) ? 'complete' : 'framework')
      : contract.contractStructure
    const updatedLines: ContractLine[] | undefined = input.lines !== undefined ? normalizeMemoryContractLines(id, input.lines, now) : undefined
    Object.assign(contract, commercial, { dealId: nextDealId, contractStructure: nextStructure, documentNature: nextDocumentNature, title: nextTitle, productIds, ...(updatedLines !== undefined ? { lines: updatedLines } : {}), contractNumber, signedDate, effectiveDate, expiryDate, updatedAt: now })
    const revision = contract.revisions.find((row) => row.revisionNumber === contract.currentRevision) ?? contract.revisions.at(-1)!
    Object.assign(revision, commercial, { productIds, contractNumber, signedDate, effectiveDate, expiryDate, status: 'draft' as const, ...(input.folioReferences !== undefined ? { folioReferences: structuredClone(input.folioReferences) } : {}) })
    this.auditEvent('legal_contract.draft_updated', 'legal_contract', id, actor)
    return this.legalContractView(contract)
  }

export async function repo_reviseLegalContract(this: MemoryRicherBusinessRepository, id: string, input: ReviseLegalContractInput, actor: RicherActor, documentInput?: ContractMainDocumentInput) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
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
    const deal = contract.dealId ? this.deals.get(contract.dealId) ?? null : null
    const productIds = this.contractProductIds(input.productIds, deal, contract)
    if (deal && contract.direction === 'sale' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能修订销售合同')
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

export async function repo_activateLegalContract(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status !== 'draft' && contract.status !== 'archived') throw new HttpError(409, '只有草稿或已停用合同可以启用')
    const deal = contract.dealId ? this.deals.get(contract.dealId) ?? null : null
    if (deal && deal.status !== 'active') throw new HttpError(409, '已归档业务不能启用合同')
    if (deal && contract.direction === 'sale' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能启用销售合同')
    if (!contract.partyId) throw new HttpError(409, '启用前请先补全往来主体')
    if (contract.direction === 'sale') this.requiredActiveParty(contract.partyId)
    if (contract.direction === 'sale' && contract.customerTitleId && this.customerTitles.get(contract.customerTitleId)?.status !== 'active') throw new HttpError(409, '销售合同的客户抬头已停用，不能启用合同')
    const effectiveStartDate = contract.executionStartDate ?? contract.effectiveDate
    const effectiveEndDate = contract.executionEndDate ?? contract.expiryDate
    const commercialTermsComplete = Boolean(contract.currency && contract.quantity && contract.quantityUnit && (contract.pricingMode === 'unit_price' ? contract.unitPrice !== null : contract.totalAmount !== null) && contract.taxBasis && contract.taxRate !== null && contract.priceBasis && contract.paymentDays !== null && effectiveStartDate && effectiveEndDate)
    if (contract.contractStructure === 'complete' && !commercialTermsComplete) throw new HttpError(409, '完整合同商业条款尚未完整，不能完成录入')
    if (![...this.documents.values()].some((document) => document.linkedType === 'legal_contract' && document.linkedId === id && document.documentKind === 'main_contract' && document.isCurrent)) throw new HttpError(409, '启用前必须上传合同主件')
    const reactivating = contract.status === 'archived'
    contract.status = 'effective'; contract.updatedAt = new Date().toISOString()
    this.ensureInitialExecutionBasis(contract, actor)
    this.auditEvent(reactivating ? 'legal_contract.reactivated' : 'legal_contract.activated', 'legal_contract', id, actor)
    return this.legalContractView(contract)
  }

export async function repo_deactivateLegalContract(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status !== 'effective') throw new HttpError(409, '只有生效中的合同可以停用')
    if (contract.dealId && this.deals.get(contract.dealId)?.status !== 'active') throw new HttpError(409, '已归档业务不能停用合同')
    contract.status = 'archived'; contract.updatedAt = new Date().toISOString()
    this.auditEvent('legal_contract.deactivated', 'legal_contract', id, actor)
    return this.legalContractView(contract)
  }

export function repo_saveExecutionBasis(this: MemoryRicherBusinessRepository, contract: LegalContract, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput | undefined, existing?: ExecutionBasis) {
    if (contract.dealId && this.deals.get(contract.dealId)?.status !== 'active') throw new HttpError(409, '已归档业务不能维护执行依据')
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

export async function repo_createExecutionBasis(this: MemoryRicherBusinessRepository, contractId: string, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    const contract = this.legalContracts.get(contractId)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
    return this.saveExecutionBasis(contract, input, actor, document)
  }

export async function repo_updateExecutionBasis(this: MemoryRicherBusinessRepository, id: string, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    const current = this.executionBases.get(id)
    const contract = current ? this.legalContracts.get(current.contractId) : null
    if (!current || !contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '执行依据草稿不存在')
    return this.saveExecutionBasis(contract, input, actor, document, current)
  }

export async function repo_createContractLegalEvent(this: MemoryRicherBusinessRepository, contractId: string, input: CreateContractLegalEventInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    const contract = this.legalContracts.get(contractId)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
    if (contract.status === 'draft') throw new HttpError(409, '合同录入完成后才能登记终止或解约')
    if (contract.dealId && this.deals.get(contract.dealId)?.status !== 'active') throw new HttpError(409, '已归档业务不能登记合同法律事件')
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

export async function repo_createContractAmountItem(this: MemoryRicherBusinessRepository, contractId: string, input: CreateContractAmountItemInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    const contract = this.legalContracts.get(contractId)
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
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

export async function repo_deleteLegalContract(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const contract = this.legalContracts.get(id)
    const deal = contract?.dealId ? this.deals.get(contract.dealId) : undefined
    if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
    if (deal && deal.status !== 'active') throw new HttpError(409, '已归档业务中的合同不能删除；请先恢复业务')
    if (!['draft', 'effective', 'archived'].includes(contract.status)) throw new HttpError(409, '终止或解约合同属于法律历史，不能删除')
    const links = [...this.contractLinks.values()].filter((link) => link.purchaseContractId === id || link.saleContractId === id)
    const hasBusinessEvidence = [...this.executions.values()].some((execution) => execution.purchaseContractId === id || execution.saleContractId === id)
      || [...this.settlements.values()].some((period) => period.contractId === id)
      || [...this.contractLegalEvents.values()].some((event) => event.contractId === id)
      || [...this.contractAmountItems.values()].some((item) => item.contractId === id)
      || [...this.otherCosts.values()].some((item) => item.contractId === id)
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

function previousIsoDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

export async function repo_upsertContractLines(
  this: MemoryRicherBusinessRepository,
  contractId: string,
  lines: ContractLineInput[],
  actor: RicherActor,
  options: { mode?: 'replace' | 'quote_update'; sourceDocument?: ContractEvidenceDocumentInput } = {},
) {
  const contract = this.legalContracts.get(contractId)
  if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '法律合同不存在')
  const deal = contract.dealId ? this.deals.get(contract.dealId) ?? null : null
  if (deal && deal.status !== 'active') throw new HttpError(409, '已归档业务项目不能维护合同价格明细')
  if (contract.status === 'archived' || contract.status === 'terminated') throw new HttpError(409, '已终止或归档合同不能维护价格明细')
  if (!lines.length) throw new HttpError(400, '请至少提供一条产品与价格明细')
  const mode = options.mode ?? 'quote_update'
  if (mode === 'replace' && contract.status !== 'draft') throw new HttpError(409, '正式合同请通过追加报价/调价方式更新价格，不直接覆盖历史行')

  const lineProductIds = [...new Set(lines.map(l => cleanText(l.productId, '明细产品', 120)))]
  this.contractProductIds([...new Set([...contract.productIds, ...lineProductIds])], deal, contract)

  const sourceDoc = options.sourceDocument ? this.insertContractEvidence(contract, options.sourceDocument, actor) : null
  const now = new Date().toISOString()
  const existing = [...(contract.lines ?? [])]
  if (mode === 'quote_update') {
    for (const line of lines) {
      if (!line.validFrom) continue
      const nextStart = dateValue(line.validFrom, '价格生效日')
      const cutoff = previousIsoDate(nextStart)
      for (const prev of existing) {
        if (prev.productId === line.productId.trim() && (!prev.validFrom || prev.validFrom < nextStart) && (!prev.validTo || prev.validTo >= nextStart)) {
          prev.validTo = cutoff
          prev.updatedAt = now
        }
      }
    }
  }
  const startSort = mode === 'replace' ? 0 : existing.length
  const created: ContractLine[] = normalizeMemoryContractLines(contractId, lines, now, startSort, sourceDoc?.id ?? null)
  contract.lines = mode === 'replace' ? created : [...existing, ...created]
  contract.productIds = [...new Set([...contract.productIds, ...lineProductIds])]
  contract.updatedAt = now
  this.auditEvent(mode === 'quote_update' ? 'legal_contract.lines_quoted' : 'legal_contract.lines_replaced', 'legal_contract', contractId, actor)
  return this.legalContractView(contract)
}

export async function repo_findContractByFileSha256(
  this: MemoryRicherBusinessRepository,
  sha256: string,
  actor: RicherActor,
): Promise<DuplicateContractLookupResult> {
  const normalized = sha256.trim()
  if (!normalized) return { legalContract: null, folioContractId: null, folioCode: null, title: null }
  const doc = [...this.documents.values()].find(d => d.sha256 === normalized && d.isCurrent && d.linkedType === 'legal_contract')
  if (!doc) return { legalContract: null, folioContractId: null, folioCode: null, title: null }
  const contract = this.legalContracts.get(doc.linkedId)
  if (!contract || !this.visibleContract(contract, actor)) return { legalContract: null, folioContractId: null, folioCode: null, title: null }
  return {
    legalContract: this.legalContractView(contract),
    folioContractId: contract.folioContractId ?? null,
    folioCode: contract.folioCode ?? null,
    title: contract.title || contract.contractNumber,
  }
}

