import { hasRicherPermission } from '../../../server/permissions.js'
import { randomUUID } from 'node:crypto'
import type { MemoryRicherBusinessRepository } from './businessRepository.js'
import type {
CreateExecutionInput,
CreateFreightInput,
CreateTradeDealInput,
UpdateTradeDealInput
} from '../../../server/businessRepositoryTypes.js'
import { assertContractExecutableOn,priceIntervalAppliesOn } from '../../../server/contractLifecycle.js'
import { dealCodePrefix,nextDealCode } from '../../../server/dealCode.js'
import { allocateMoneyByWeights,DecimalValue,sumDecimals } from '../../../server/decimal.js'
import type {
Execution,
FolioReferenceSnapshot,
FreightOrder,
RicherActor,
TradeDeal
} from '../../../server/domain.js'
import { isGlobalReader } from '../../../server/domain.js'
import { HttpError } from '../../../server/httpError.js'
import { businessProfitSnapshot,cleanText,dateValue,decimal,directCostAllocations,effectiveContractUnitPrice,totalPriceAllocations } from './memoryRepositoryHelpers.js'

export function repo_presentDeal(this: MemoryRicherBusinessRepository, deal: TradeDeal): TradeDeal {
    if (!deal.folioReferences?.length) return deal
    const name = (table: FolioReferenceSnapshot['sourceTable'], id: string | null, fallback: string | null) => {
      const reference = deal.folioReferences?.find(item => item.sourceTable === table && item.sourceRecordId === id)
      return reference ? reference.fields.name?.trim() || '当时名称未记录' : fallback
    }
    return { ...deal, productName: name('products', deal.productId, deal.productName), customerGroupName: name('customer_groups', deal.customerGroupId, deal.customerGroupName), customerName: name('parties', deal.customerPartyId, deal.customerName) }
  }

export async function repo_listDeals(this: MemoryRicherBusinessRepository, actor: RicherActor) { return [...this.deals.values()].filter((deal) => this.visibleDeal(deal, actor)).map(deal => this.presentDeal(deal)) }

export async function repo_getDeal(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) { const deal = this.deals.get(id); return deal && this.visibleDeal(deal, actor) ? this.presentDeal(deal) : null }

export async function repo_createDeal(this: MemoryRicherBusinessRepository, input: CreateTradeDealInput, actor: RicherActor) {
    const legacyCustomer = input.customerPartyId ? this.requiredPartyRole(input.customerPartyId, 'customer') : undefined
    let portfolio: { id: string; name: string; customerGroupId: string } | undefined
    let customerGroup: { id: string; name: string; status: string } | undefined
    if (input.businessPortfolioId?.trim()) {
      const found = this.businessPortfolios.get(input.businessPortfolioId.trim())
      if (!found || found.status !== 'active') throw new HttpError(400, '请选择启用的业务组')
      portfolio = found
      customerGroup = this.customerGroups.get(found.customerGroupId)
      if (!customerGroup || customerGroup.status !== 'active') throw new HttpError(400, '请选择启用的客户集团')
      if (input.customerGroupId && input.customerGroupId !== customerGroup.id) throw new HttpError(400, '客户集团必须与业务组归属一致')
    } else {
      const groupId = cleanText(input.customerGroupId ?? '', '往来集团', 120)
      customerGroup = this.customerGroups.get(groupId)
      if (!customerGroup || customerGroup.status !== 'active') throw new HttpError(400, '请选择启用的往来集团')
    }
    if (legacyCustomer && legacyCustomer.customerGroupId !== customerGroup.id) throw new HttpError(400, '客户往来单位必须属于业务项目的客户集团')
    const prefix = dealCodePrefix(new Date(), customerGroup.name)
    const code = nextDealCode(prefix, [...this.deals.values()].map((deal) => deal.code))
    let productId: string | null = null
    let productName: string | null = null
    let categoryName = '未分类'
    if (input.productId?.trim()) {
      const product = this.products.get(input.productId.trim())
      if (!product || product.status !== 'active') throw new HttpError(400, '请选择启用的品名')
      const category = this.categories.get(product.categoryId)
      if (!category || category.status !== 'active') throw new HttpError(400, '所选品名未归入启用的品类')
      productId = product.id
      productName = product.name
      categoryName = category.name
    }
    const name = input.name?.trim() || (portfolio ? `${customerGroup.name} · ${portfolio.name}` : null)
    if (!productId && !name) throw new HttpError(400, '请填写合同归组名称')
    const tradeType = input.tradeType?.trim() ? input.tradeType.trim().slice(0, 60) : null
    const contractIds = input.contractIds !== undefined ? [...new Set(input.contractIds.map(item => item.trim()).filter(Boolean))] : undefined
    if (contractIds !== undefined && contractIds.length === 0) throw new HttpError(400, '合同归组至少需要包含一份合同')
    if (contractIds?.length) {
      for (const cid of contractIds) {
        const contract = this.legalContracts.get(cid)
        if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '部分所选合同不存在或无权访问')
        if (contract.dealId) {
          const locked = [...this.contractLinks.values()].some(l => l.purchaseContractId === cid || l.saleContractId === cid)
            || [...this.executions.values()].some(e => e.purchaseContractId === cid || e.saleContractId === cid)
            || [...this.settlements.values()].some(s => s.contractId === cid)
          if (locked) throw new HttpError(409, '部分所选合同已在原归组中存在背靠背关系、订单或对账记录，暂不能直接移入新归组')
        }
      }
    }
    const ownerAuthUserId = !hasRicherPermission(actor, 'deals.assign_owner') ? actor.authUserId : cleanText(input.ownerAuthUserId ?? actor.authUserId, '负责人')
    const now = new Date().toISOString()
    const deal: TradeDeal = {
      id: randomUUID(), code, name, tradeType, productId, productName, category: categoryName, customerGroupId: customerGroup.id, customerGroupName: customerGroup.name, customerPartyId: input.customerPartyId ?? null, customerName: input.customerPartyId ? this.parties.get(input.customerPartyId)?.name ?? null : null, ownerAuthUserId,
      businessPortfolioId: portfolio?.id ?? null, businessPortfolioName: portfolio?.name ?? null,
      committedQuantity: null, executionStartDate: null, executionEndDate: null,
      currency: null, status: 'active', currentTermsVersion: 0, ...(input.folioReferences?.length ? { folioReferences: structuredClone(input.folioReferences) } : {}), terms: [],
      createdAt: now, updatedAt: now,
    }
    this.deals.set(deal.id, deal)
    if (contractIds?.length) {
      for (const cid of contractIds) {
        const contract = this.legalContracts.get(cid)!
        contract.dealId = deal.id
        contract.updatedAt = now
        for (const cost of this.otherCosts.values()) {
          if (cost.contractId === cid) cost.dealId = deal.id
        }
      }
    }
    this.auditEvent('trade_deal.created', 'trade_deal', deal.id, actor)
    return this.presentDeal(deal)
  }

export async function repo_updateDeal(this: MemoryRicherBusinessRepository, id: string, input: UpdateTradeDealInput, actor: RicherActor) {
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
    const name = input.name !== undefined ? cleanText(input.name, '合同归组名称', 200) : (deal.name ?? null)
    const tradeType = input.tradeType !== undefined ? (input.tradeType?.trim() ? input.tradeType.trim().slice(0, 60) : null) : (deal.tradeType ?? null)
    if (input.businessPortfolioId !== undefined) {
      const portfolio = this.businessPortfolios.get(cleanText(input.businessPortfolioId, '业务组', 120))
      if (!portfolio) throw new HttpError(400, '业务组不存在')
      const moving = portfolio.id !== deal.businessPortfolioId
      if (moving && portfolio.status !== 'active') throw new HttpError(409, '归档业务组不能接收业务')
      if (deal.customerGroupId && portfolio.customerGroupId !== deal.customerGroupId) throw new HttpError(409, '业务只能移动到同一客户集团的业务组')
      if (!deal.customerGroupId) {
        if (!hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '只有管理员或财务可以为历史业务补绑客户集团')
        const group = this.customerGroups.get(portfolio.customerGroupId)
        if (!group || group.status !== 'active') throw new HttpError(400, '请选择启用的客户集团')
        const saleContracts = [...this.legalContracts.values()].filter(contract => contract.dealId === deal.id && contract.direction === 'sale')
        const historicalSalePartyIds = [
          ...(deal.customerPartyId ? [deal.customerPartyId] : []),
          ...deal.terms.map(terms => terms.salePartyId),
          ...saleContracts.flatMap(contract => [contract.partyId, ...contract.revisions.map(revision => revision.partyId)]),
        ]
        if (historicalSalePartyIds.some(partyId => partyId !== null && this.parties.get(partyId)?.customerGroupId !== group.id)) throw new HttpError(409, '所选客户集团与历史销售往来单位不一致，不能补绑')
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
      if (!hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '业务员不能更换业务负责人')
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
    if (input.contractIds !== undefined) {
      const nextContractIds = [...new Set(input.contractIds.map(item => item.trim()).filter(Boolean))]
      if (nextContractIds.length === 0) throw new HttpError(400, '合同归组至少需要包含一份合同')
      const currentIds = [...this.legalContracts.values()].filter(c => c.dealId === id).map(c => c.id)
      const currentSet = new Set(currentIds)
      const nextSet = new Set(nextContractIds)
      const removedIds = currentIds.filter(cid => !nextSet.has(cid))
      const addedIds = nextContractIds.filter(cid => !currentSet.has(cid))
      for (const cid of removedIds) {
        const locked = [...this.contractLinks.values()].some(l => l.purchaseContractId === cid || l.saleContractId === cid)
          || [...this.executions.values()].some(e => e.purchaseContractId === cid || e.saleContractId === cid)
          || [...this.settlements.values()].some(s => s.contractId === cid)
        if (locked) throw new HttpError(409, '部分待移出合同已存在背靠背关系、订单或对账记录，不能移出当前归组')
      }
      for (const cid of addedIds) {
        const contract = this.legalContracts.get(cid)
        if (!contract || !this.visibleContract(contract, actor)) throw new HttpError(404, '部分所选合同不存在或无权访问')
        if (contract.dealId && contract.dealId !== id) {
          const locked = [...this.contractLinks.values()].some(l => l.purchaseContractId === cid || l.saleContractId === cid)
            || [...this.executions.values()].some(e => e.purchaseContractId === cid || e.saleContractId === cid)
            || [...this.settlements.values()].some(s => s.contractId === cid)
          if (locked) throw new HttpError(409, '部分所选合同在原归组中已存在背靠背关系、订单或对账记录，暂不能移入当前归组')
        }
      }
      const now = new Date().toISOString()
      for (const cid of removedIds) {
        const contract = this.legalContracts.get(cid)!
        contract.dealId = null
        contract.updatedAt = now
        for (const cost of this.otherCosts.values()) {
          if (cost.contractId === cid) cost.dealId = null
        }
      }
      for (const cid of addedIds) {
        const contract = this.legalContracts.get(cid)!
        contract.dealId = id
        contract.updatedAt = now
        for (const cost of this.otherCosts.values()) {
          if (cost.contractId === cid) cost.dealId = id
        }
      }
    }
    Object.assign(deal, { name, tradeType, customerGroupId, customerGroupName, businessPortfolioId, businessPortfolioName, customerPartyId, customerName, ownerAuthUserId, productId, productName, category, ...(input.folioReferences !== undefined ? { folioReferences: structuredClone(input.folioReferences) } : {}), updatedAt: new Date().toISOString() })
    this.auditEvent('trade_deal.updated', 'trade_deal', deal.id, actor)
    return this.presentDeal(deal)
  }

export async function repo_deleteDeal(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const deal = this.requiredDeal(id, actor)
    if (deal.status !== 'active') throw new HttpError(409, '只有进行中的空业务可以删除')
    const hasEvidence = deal.currentTermsVersion > 0
      || deal.terms.length > 0
      || [...this.legalContracts.values()].some((contract) => contract.dealId === id)
      || [...this.executions.values()].some((execution) => execution.dealId === id)
      || [...this.settlements.values()].some((period) => period.dealId === id)
      || [...this.otherCosts.values()].some((cost) => cost.dealId === id)
      || [...this.verifiedProfitDeclarations.values()].some((declaration) => declaration.dealId === id)
      || [...this.documents.values()].some((document) => document.linkedType === 'trade_deal' && document.linkedId === id)
    if (hasEvidence) throw new HttpError(409, '业务已有合同、订单、费用、对账、核实利润或文件，不能删除')
    this.deals.delete(id)
    this.auditEvent('trade_deal.deleted', 'trade_deal', id, actor)
  }

export async function repo_archiveDeal(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const deal = this.requiredDeal(id, actor)
    if (deal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以归档')
    deal.status = 'closed'
    deal.updatedAt = new Date().toISOString()
    this.auditEvent('trade_deal.archived', 'trade_deal', id, actor)
    return deal
  }

export async function repo_listExecutions(this: MemoryRicherBusinessRepository, actor: RicherActor, dealId?: string) {
    return [...this.executions.values()].filter((execution) => {
      if (dealId && execution.dealId !== dealId) return false
      if (execution.dealId) {
        const deal = this.deals.get(execution.dealId)
        return Boolean(deal && this.visibleDeal(deal, actor))
      }
      return isGlobalReader(actor) || execution.createdByAuthUserId === actor.authUserId
    })
  }

export async function repo_createExecution(this: MemoryRicherBusinessRepository, input: CreateExecutionInput, actor: RicherActor) {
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
      if ((input.purchaseContractId && purchase.id !== input.purchaseContractId) || (input.saleContractId && sale.id !== input.saleContractId)) throw new HttpError(400, '所选执行依据不属于订单关联合同')
      if (!sale.partyId || this.parties.get(sale.partyId)?.customerGroupId !== deal.customerGroupId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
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
      if (deal.customerGroupId ? (!sale.partyId || this.parties.get(sale.partyId)?.customerGroupId !== deal.customerGroupId) : sale.partyId !== deal.customerPartyId) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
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

export async function repo_listFreight(this: MemoryRicherBusinessRepository, actor: RicherActor) {
    return [...this.freight.values()].flatMap((order) => {
      const allocations = order.allocations.filter((allocation) => {
        const execution = this.executions.get(allocation.executionId)
        if (!execution) return false
        if (execution.dealId) {
          const deal = this.deals.get(execution.dealId)
          return Boolean(deal && this.visibleDeal(deal, actor))
        }
        return isGlobalReader(actor) || execution.createdByAuthUserId === actor.authUserId
      })
      const amount = isGlobalReader(actor) ? order.amount : sumDecimals(allocations.map((allocation) => DecimalValue.parse(allocation.amount))).toString(2)
      return allocations.length ? [{ ...order, amount, allocations }] : []
    })
  }

export async function repo_createFreight(this: MemoryRicherBusinessRepository, input: CreateFreightInput, actor: RicherActor) {
    const key = cleanText(input.idempotencyKey, 'Idempotency-Key', 160)
    if (!Array.isArray(input.executionIds)) throw new HttpError(400, 'executionIds 必须是数组')
    if (input.borneBy !== undefined && !['company', 'supplier', 'customer'].includes(input.borneBy)) throw new HttpError(400, 'borneBy 无效')
    const expectedPaymentDate = input.expectedPaymentDate ? dateValue(input.expectedPaymentDate, '预计付款日期') : null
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
      if (execution.dealId) this.requiredDeal(execution.dealId, actor)
      return execution
    })
    if (new Set(executions.map((execution) => (execution.dealId ? this.deals.get(execution.dealId)?.ownerAuthUserId : execution.createdByAuthUserId))).size !== 1) throw new HttpError(400, '一张运费单不能跨业务负责人分摊')
    const currencies = new Set(executions.map((execution) => execution.saleContractId ? this.legalContracts.get(execution.saleContractId)?.currency : (execution.dealId ? this.deals.get(execution.dealId)?.currency : 'CNY')))
    if (currencies.size !== 1) throw new HttpError(400, '一张运费单不能跨币种分摊')
    if (executions.some((execution) => this.isExecutionLocked(execution))) throw new HttpError(409, '已确认结算期间禁止新增运费分摊')
    const shares = allocateMoneyByWeights(total, executions.map((execution) => ({ key: execution.id, weight: DecimalValue.parse(execution.quantity) })))
    const allocations = executions.map((execution) => ({ id: randomUUID(), executionId: execution.id, amount: shares.get(execution.id)!, basis: 'quantity' as const }))
    const currency = input.currency ?? ([...currencies][0] ?? 'CNY')
    const order: FreightOrder = { id: randomUUID(), carrierPartyId: input.carrierPartyId, reference: cleanText(input.reference, '运费单号', 120), amount: total.toString(2), currency, expectedPaymentDate, allocationBasis: 'quantity', borneBy: input.borneBy ?? 'company', allocations, status: 'allocated', createdAt: new Date().toISOString(), ...(input.folioReferences?.length ? { folioReferences: structuredClone(input.folioReferences) } : {}) }
    this.freight.set(order.id, order)
    if (order.borneBy === 'company') {
      for (const execution of executions) this.refreshSnapshot(execution)
    }
    this.idempotency.set(`freight:${key}`, { type: 'freight', id: order.id, actorAuthUserId: actor.authUserId, fingerprint })
    this.auditEvent('freight.allocated', 'freight_order', order.id, actor)
    return order
  }

export function repo_refreshSnapshot(this: MemoryRicherBusinessRepository, execution: Execution, overrides: { allocatedDirectCostAmount?: string; purchaseCostAmount?: string; revenueAmount?: string } = {}) {
    if (execution.pactaSyncKey) {
      const amounts = [...this.freight.values()].filter((order) => order.borneBy === 'company').flatMap((order) => order.allocations.filter((allocation) => allocation.executionId === execution.id).map((allocation) => allocation.amount))
      execution.profitSnapshot = businessProfitSnapshot({
        executionId: execution.id, dealId: execution.dealId, termsVersion: null, taxBasis: execution.profitSnapshot.taxBasis,
        quantity: execution.quantity, committedQuantity: execution.quantity,
        purchaseCostAmount: overrides.purchaseCostAmount ?? execution.profitSnapshot.purchaseCostAmount,
        revenueAmount: overrides.revenueAmount ?? execution.profitSnapshot.revenueAmount,
        purchasePriceBasis: 'delivered', salePriceBasis: 'delivered', companyFreightAmounts: amounts,
        allocatedDirectCostAmount: overrides.allocatedDirectCostAmount ?? execution.profitSnapshot.allocatedDirectCostAmount,
        revision: execution.profitSnapshot.revision + 1,
      })
      return
    }
    const deal = this.deals.get(execution.dealId!)!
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

