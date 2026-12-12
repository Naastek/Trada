import { describe, expect, it } from 'vitest'

import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import { appendLegacyTestTerms, createTestDeal } from '../tests/fixtures/memoryRepo/businessTestFactory.js'
import type { RicherActor } from './domain.js'

const admin: RicherActor = { authUserId: 'admin', username: 'admin', displayName: '管理员', role: 'admin', isPlatformAdmin: true }
const salesA: RicherActor = { authUserId: 'sales-a', username: 'a', displayName: 'A', role: 'sales', isPlatformAdmin: false }
const salesB: RicherActor = { authUserId: 'sales-b', username: 'b', displayName: 'B', role: 'sales', isPlatformAdmin: false }

async function fixture(committedQuantity = '3.000', directCost = '0.01') {
  const repository = new MemoryRicherBusinessRepository()
  const supplier = await repository.createParty({ name: '上游', roles: ['supplier'] }, admin)
  const customerGroup = await repository.createCustomerGroup({ name: '下游集团' }, admin)
  const customer = await repository.createParty({ name: '下游', customerGroupId: customerGroup.id, roles: ['customer'] }, admin)
  const customerTitle = await repository.createCustomerTitle({ customerPartyId: customer.id, name: '下游上海抬头', taxId: '91310000CUSTOMER' }, admin)
  const carrier = await repository.createParty({ name: '承运商', roles: ['carrier'] }, admin)
  const category = await repository.createCategory('品类', admin)
  const ownEntity = await repository.createOwnEntity({ name: '集团一号公司', shortName: '一号公司', taxId: '91310000TEST' }, admin)
  const product = await repository.createProduct({ name: '测试品名', categoryId: category.id }, admin)
  const createDeal = (code: string, ownerAuthUserId: string, currency: 'CNY' | 'USD' = 'CNY') => createTestDeal(repository, { code, productId: product.id, customerGroupId: customerGroup.id, currency, ownerAuthUserId, committedQuantity, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered', directCosts: [{ label: '直接费用', amount: directCost }] } }, admin)
  const createEffectiveContract = async (dealId: string, number: string, direction: 'purchase' | 'sale' = 'sale') => {
    const contract = await repository.createLegalContract({ dealId, direction, contractStructure: 'complete', contractNumber: number, effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }, admin)
    await repository.insertDocument({ fileName: `${number}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: number, storageKey: `contract-${contract.id}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: admin.authUserId, documentKind: 'main_contract' }, admin)
    await repository.activateLegalContract(contract.id, admin); return contract
  }
  return { repository, supplier, customerGroup, customer, customerTitle, carrier, ownEntity, product, createDeal, createEffectiveContract }
}

describe('Richer business invariants', () => {
  it('uses pinned deal labels in the memory adapter after master data changes, including unknown historical names', async () => {
    const { repository, createDeal, product } = await fixture()
    const deal = await createDeal('PINNED', salesA.authUserId)
    await repository.updateDeal(deal.id, { folioReferences: [{ sourceTable: 'products', sourceRecordId: product.id, fields: { name: '历史产品 A' }, revisions: [], selectedAt: '2026-09-20T00:00:00Z', selectionMode: 'initial' }] }, admin)
    await repository.updateProduct(product.id, { name: '当前产品 B', categoryId: product.categoryId }, admin)
    expect(await repository.getDeal(deal.id, admin)).toMatchObject({ productName: '历史产品 A' })
    expect(await repository.listDeals(admin)).toEqual(expect.arrayContaining([expect.objectContaining({ id: deal.id, productName: '历史产品 A' })]))
    expect(await repository.updateDeal(deal.id, { productId: product.id }, admin)).toMatchObject({ productName: '历史产品 A' })
    await repository.updateDeal(deal.id, { folioReferences: [{ sourceTable: 'products', sourceRecordId: product.id, fields: { name: null }, revisions: [], selectedAt: '2026-09-20T00:00:00Z', selectionMode: 'initial' }] }, admin)
    expect(await repository.getDeal(deal.id, admin)).toMatchObject({ productName: '当时名称未记录' })
    await repository.updateDeal(deal.id, { folioReferences: [] }, admin)
    expect(await repository.getDeal(deal.id, admin)).toMatchObject({ productName: '当前产品 B', folioReferences: [] })
    expect(await repository.listDeals(admin)).toEqual(expect.arrayContaining([expect.objectContaining({ id: deal.id, productName: '当前产品 B', folioReferences: [] })]))
  })
  it('keeps relationship other costs outside contracts and reconciles estimates with append-only entries', async () => {
    const { repository, createDeal, createEffectiveContract } = await fixture('3.000', '0')
    const deal = await createDeal('OTHER-COST', salesA.authUserId)
    const purchase = await createEffectiveContract(deal.id, 'PO-COST', 'purchase')
    const sale = await createEffectiveContract(deal.id, 'SO-COST', 'sale')
    const link = await repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: sale.id }, salesA)
    const { otherCost: estimate } = await repository.createOtherCost(link.id, { costType: 'freight', label: '8 月干线运费', currency: 'CNY', entryType: 'estimate', amount: '28000', occurredOn: '2026-08-05', periodStart: '2026-08-01', periodEnd: '2026-08-31', expectedPaymentDate: '2026-09-10', idempotencyKey: 'cost-estimate-1' }, salesA)
    expect(estimate).toMatchObject({ contractLinkId: link.id, estimatedAmount: '28000.00', actualAmount: '0.00', effectiveAmount: '28000.00', status: 'estimated', entries: [expect.objectContaining({ entryType: 'estimate' })] })
    expect(await repository.listOtherCosts(salesB)).toEqual([])
    expect(await repository.reportingSummary(salesA)).toMatchObject({ estimatedDirectCostAmount: '28000.00', estimatedContributionMarginAmount: '-28000.00', fullCyclePortfolio: [expect.objectContaining({ directCostAmount: '28000.00' })] })
    await expect(repository.deleteContractLink(link.id, salesA)).rejects.toMatchObject({ status: 409, message: '该背靠背关系已有其他成本记录，不能解除' })

    const evidence = { fileName: 'freight-statement.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'freight-statement', storageKey: 'freight-statement', documentKind: 'supporting' as const }
    const input = { actualAmount: '26480', occurredOn: '2026-09-02', notes: '运费对账完成', idempotencyKey: 'cost-reconcile-1' }
    const { otherCost: reconciled } = await repository.reconcileOtherCost(estimate.id, input, salesA, evidence)
    expect(reconciled).toMatchObject({ estimatedAmount: '28000.00', actualAmount: '26480.00', offsetAmount: '28000.00', effectiveAmount: '26480.00', varianceAmount: '1520.00', status: 'reconciled' })
    expect(reconciled.entries.map(entry => entry.entryType)).toEqual(['estimate', 'actual', 'offset'])
    await expect(repository.reconcileOtherCost(estimate.id, input, salesA, evidence)).resolves.toMatchObject({ replayed: true, otherCost: { id: estimate.id, effectiveAmount: '26480.00' } })
    expect(await repository.reportingSummary(salesA)).toMatchObject({ estimatedDirectCostAmount: '26480.00', estimatedContributionMarginAmount: '-26480.00' })
    expect(await repository.reportingSummary(salesA, { month: '2026-08' })).toMatchObject({ estimatedDirectCostAmount: '28000.00', estimatedContributionMarginAmount: '-28000.00' })
    expect(await repository.reportingSummary(salesA, { month: '2026-09' })).toMatchObject({ estimatedDirectCostAmount: '-1520.00', estimatedContributionMarginAmount: '1520.00' })
  })

  it('generates stable sequential product codes and preserves them across updates', async () => {
    const repository = new MemoryRicherBusinessRepository()
    const category = await repository.createCategory('自动编号品类', admin)
    const first = await repository.createProduct({ name: '产品一', categoryId: category.id }, admin)
    const second = await repository.createProduct({ name: '产品二', categoryId: category.id }, admin)
    expect([first.code, second.code]).toEqual(['PRD-000001', 'PRD-000002'])
    await expect(repository.updateProduct(first.id, { name: '产品一更新', categoryId: category.id, status: 'active' }, admin)).resolves.toMatchObject({ code: 'PRD-000001', name: '产品一更新' })
  })

  it('deletes unused master data and rejects every referenced record', async () => {
    const unused = new MemoryRicherBusinessRepository()
    const unusedGroup = await unused.createCustomerGroup({ name: '未使用客户集团' }, admin)
    const unusedPortfolio = await unused.createBusinessPortfolio({ customerGroupId: unusedGroup.id, name: '未使用业务组' }, admin)
    const unusedParty = await unused.createParty({ name: '未使用往来单位', roles: ['supplier'] }, admin)
    const unusedEntity = await unused.createOwnEntity({ name: '未使用自有主体' }, admin)
    const unusedCategory = await unused.createCategory('未使用品类', admin)
    const unusedProduct = await unused.createProduct({ name: '未使用产品', categoryId: unusedCategory.id }, admin)

    await expect(unused.deleteProduct(unusedProduct.id, admin)).resolves.toBeUndefined()
    await expect(unused.deleteCategory(unusedCategory.id, admin)).resolves.toBeUndefined()
    await expect(unused.deleteParty(unusedParty.id, admin)).resolves.toBeUndefined()
    await expect(unused.deleteOwnEntity(unusedEntity.id, admin)).resolves.toBeUndefined()
    await expect(unused.deleteBusinessPortfolio(unusedPortfolio.id, admin)).resolves.toBeUndefined()
    await expect(unused.deleteCustomerGroup(unusedGroup.id, admin)).resolves.toBeUndefined()
    expect(unused.audit.map((event) => event.action)).toEqual(expect.arrayContaining([
      'product.deleted',
      'category.deleted',
      'party.deleted',
      'own_entity.deleted',
      'business_portfolio.deleted',
      'customer_group.deleted',
    ]))

    const { repository, supplier, customerGroup, customer, ownEntity, product, createDeal } = await fixture()
    const deal = await createDeal('MASTER-DATA-REFERENCES', salesA.authUserId)
    await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-MASTER-DATA' }, salesA)

    await expect(repository.deleteProduct(product.id, admin)).rejects.toMatchObject({ status: 409, message: '产品已有业务或合同引用，不能删除' })
    await expect(repository.deleteCategory(product.categoryId, admin)).rejects.toMatchObject({ status: 409, message: '品类已有产品或业务引用，不能删除' })
    await expect(repository.deleteParty(supplier.id, admin)).rejects.toMatchObject({ status: 409, message: '往来单位已有业务、合同、对账或文件引用，不能删除' })
    await expect(repository.deleteParty(customer.id, admin)).rejects.toMatchObject({ status: 409, message: '往来单位已有业务、合同、对账或文件引用，不能删除' })
    await expect(repository.deleteOwnEntity(ownEntity.id, admin)).rejects.toMatchObject({ status: 409, message: '自有主体已有合同引用，不能删除' })
    await expect(repository.deleteCustomerGroup(customerGroup.id, admin)).rejects.toMatchObject({ status: 409, message: '客户集团已有往来单位、业务组或业务引用，不能删除' })
  })

  it('deletes only an empty business portfolio and keeps closed business references intact', async () => {
    const repository = new MemoryRicherBusinessRepository()
    const group = await repository.createCustomerGroup({ name: '业务组删除集团' }, admin)
    const empty = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: '空业务组' }, admin)
    await expect(repository.deleteBusinessPortfolio(empty.id, admin)).resolves.toBeUndefined()
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'business_portfolio.deleted', targetType: 'business_portfolio', targetId: empty.id }))

    const category = await repository.createCategory('业务组删除品类', admin)
    const product = await repository.createProduct({ name: '业务组删除品名', categoryId: category.id }, admin)
    const referenced = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: '已归档业务组' }, admin)
    const deal = await createTestDeal(repository, { productId: product.id, customerGroupId: group.id, businessPortfolioId: referenced.id, ownerAuthUserId: salesA.authUserId }, admin)
    await repository.archiveDeal(deal.id, salesA)

    await expect(repository.deleteBusinessPortfolio(referenced.id, admin)).rejects.toMatchObject({ status: 409, message: '业务组已有业务引用，不能删除' })
    expect(repository.businessPortfolios.get(referenced.id)).toBeTruthy()
    expect(repository.deals.get(deal.id)).toMatchObject({ status: 'closed', businessPortfolioId: referenced.id })
  })

  it('deletes only unreferenced customer titles and retains historical contract revisions', async () => {
    const { repository, customer, customerTitle, ownEntity, product } = await fixture()
    const removable = await repository.createCustomerTitle({ customerPartyId: customer.id, name: '待删除客户抬头', taxId: '91310000REMOVABLE' }, admin)
    await expect(repository.deleteCustomerTitle(removable.id, admin)).resolves.toBeUndefined()
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'customer_title.deleted', targetType: 'customer_title', targetId: removable.id }))
    await expect(repository.deleteCustomerTitle(removable.id, admin)).rejects.toMatchObject({ status: 404, message: '客户抬头不存在' })

    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const contract = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', contractStructure: 'complete', ownEntityId: ownEntity.id, partyId: customer.id, contractNumber: 'SO-TITLE-HISTORY', currency: 'CNY', quantity: '1.000', quantityUnit: '吨', unitPrice: '2', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'delivered', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, admin)
    const stored = repository.legalContracts.get(contract.id)!
    stored.customerTitleId = null
    stored.revisions[0]!.customerTitleId = customerTitle.id

    await expect(repository.deleteCustomerTitle(customerTitle.id, admin)).rejects.toMatchObject({ status: 409, message: '客户抬头已有合同引用，不能删除' })
    expect(repository.customerTitles.get(customerTitle.id)).toBeTruthy()
    expect(stored.revisions[0]).toMatchObject({ customerTitleId: customerTitle.id })
  })

  it('requires an active product and derives the deal category from product master data', async () => {
    const { repository, product, createDeal } = await fixture()
    await expect(createDeal('PRODUCT-LINK', salesA.authUserId)).resolves.toMatchObject({ productId: product.id, productName: '测试品名', category: '品类' })
    await repository.updateProduct(product.id, { name: product.name, categoryId: product.categoryId, status: 'inactive' }, admin)
    await expect(createDeal('INACTIVE-PRODUCT', salesA.authUserId)).rejects.toMatchObject({ status: 400, message: '请选择启用的品名' })
  })

  it('associates one contract with multiple ordered products and preserves draft revision history', async () => {
    const { repository, supplier, ownEntity, product, createDeal } = await fixture()
    const secondProduct = await repository.createProduct({ name: '第二品名', categoryId: product.categoryId }, admin)
    const historicalProduct = await repository.createProduct({ name: '历史修订品名', categoryId: product.categoryId }, admin)
    const deal = await createDeal('MULTI-PRODUCT-CONTRACT', salesA.authUserId)
    const baseContract = { dealId: deal.id, direction: 'purchase' as const, contractStructure: 'framework' as const, ownEntityId: ownEntity.id, partyId: supplier.id }
    await expect(repository.createLegalContract({ ...baseContract, contractNumber: 'PO-BLANK-PRODUCT', productIds: [historicalProduct.id, ''] }, salesA)).rejects.toMatchObject({ status: 400, message: '合同产品不能为空' })
    await expect(repository.createLegalContract({ ...baseContract, contractNumber: 'PO-DUPLICATE-PRODUCT', productIds: [historicalProduct.id, historicalProduct.id] }, salesA)).rejects.toMatchObject({ status: 400, message: '同一个合同产品不能重复关联' })
    const contract = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-MULTI-PRODUCT', productIds: [historicalProduct.id, secondProduct.id] }, salesA)
    expect(contract.productIds).toEqual([historicalProduct.id, secondProduct.id])
    expect(contract.revisions[0]?.productIds).toEqual([historicalProduct.id, secondProduct.id])

    await repository.insertDocument({ fileName: 'multi-product-v1.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'multi-product-v1', storageKey: 'multi-product-v1', linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    await repository.activateLegalContract(contract.id, salesA)
    const updated = await repository.reviseLegalContract(contract.id, { amendmentType: 'content_update', changeReason: '移除不再供应的产品', contractNumber: contract.contractNumber, productIds: [secondProduct.id] }, salesA, { fileName: 'multi-product-v2.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'multi-product-v2', storageKey: 'multi-product-v2' })
    expect(updated.productIds).toEqual([secondProduct.id])
    expect(updated.revisions.map((revision) => revision.productIds)).toEqual([[historicalProduct.id, secondProduct.id], [secondProduct.id]])
    await expect(repository.deleteProduct(historicalProduct.id, admin)).rejects.toMatchObject({ status: 409, message: '产品已有业务或合同引用，不能删除' })
    await expect(repository.deleteProduct(secondProduct.id, admin)).rejects.toMatchObject({ status: 409, message: '产品已有业务或合同引用，不能删除' })
  })

  it('deletes only an owner-visible empty business and preserves linked business evidence', async () => {
    const { repository, supplier, customer, ownEntity, product, createDeal } = await fixture()
    const empty = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)

    await expect(repository.deleteDeal(empty.id, salesB)).rejects.toMatchObject({ status: 404 })
    await expect(repository.deleteDeal(empty.id, salesA)).resolves.toBeUndefined()
    expect(await repository.getDeal(empty.id, admin)).toBeNull()
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'trade_deal.deleted', targetType: 'trade_deal', targetId: empty.id, actorAuthUserId: salesA.authUserId }))

    const withTerms = await createDeal('DELETE-TERMS', salesA.authUserId)
    await expect(repository.deleteDeal(withTerms.id, salesA)).rejects.toMatchObject({ status: 409, message: '业务已有合同、订单、费用、对账、核实利润或文件，不能删除' })

    const withContract = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    await repository.createLegalContract({ dealId: withContract.id, direction: 'purchase', contractStructure: 'complete', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-DELETE-BLOCKED', currency: 'CNY', quantity: '1.000', quantityUnit: '吨', unitPrice: '1', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, salesA)
    await expect(repository.deleteDeal(withContract.id, salesA)).rejects.toMatchObject({ status: 409 })

    const withDocument = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    await repository.insertDocument({ fileName: 'deal.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'delete-deal-document', storageKey: 'delete-deal-document', linkedType: 'trade_deal', linkedId: withDocument.id, ownerAuthUserId: salesA.authUserId }, salesA)
    await expect(repository.deleteDeal(withDocument.id, salesA)).rejects.toMatchObject({ status: 409 })
  })

  it('archives an owner-visible business, preserves its evidence, and blocks new activity', async () => {
    const { repository, supplier, ownEntity, product, customer } = await fixture()
    const active = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const createLifecycleContract = async (contractNumber: string) => {
      const contract = await repository.createLegalContract({ dealId: active.id, direction: 'purchase', contractStructure: 'complete', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber, currency: 'CNY', quantity: '1.000', quantityUnit: '吨', unitPrice: '1', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, salesA)
      await repository.insertDocument({ fileName: `${contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contractNumber, storageKey: contractNumber, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
      await repository.activateLegalContract(contract.id, admin)
      return contract
    }
    const effectiveContract = await createLifecycleContract('PO-ARCHIVE-EFFECTIVE')
    const stoppedContract = await createLifecycleContract('PO-ARCHIVE-STOPPED')
    await repository.deactivateLegalContract(stoppedContract.id, admin)

    await expect(repository.archiveDeal(active.id, salesB)).rejects.toMatchObject({ status: 404 })
    await expect(repository.archiveDeal(active.id, salesA)).resolves.toMatchObject({ status: 'closed' })
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'trade_deal.archived', targetType: 'trade_deal', targetId: active.id, actorAuthUserId: salesA.authUserId }))
    await expect(repository.archiveDeal(active.id, salesA)).rejects.toMatchObject({ status: 409, message: '只有进行中的业务可以归档' })
    await expect(repository.deleteDeal(active.id, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.deactivateLegalContract(effectiveContract.id, admin)).rejects.toMatchObject({ status: 409, message: '已归档业务不能停用合同' })
    await expect(repository.activateLegalContract(stoppedContract.id, admin)).rejects.toMatchObject({ status: 409, message: '已归档业务不能启用合同' })
    await expect(repository.createLegalContract({
      dealId: active.id,
      direction: 'purchase',
      contractStructure: 'complete',
      ownEntityId: ownEntity.id,
      partyId: supplier.id,
      contractNumber: 'PO-ARCHIVED',
      currency: 'CNY',
      quantity: '1.000',
      quantityUnit: '吨',
      unitPrice: '1',
      taxBasis: 'tax_inclusive',
      taxRate: '13',
      priceBasis: 'ex_works',
      paymentDays: 0,
      executionStartDate: '2026-08-01',
      executionEndDate: '2026-08-31',
    }, salesA)).rejects.toMatchObject({ status: 409, message: '已归档业务不能新增合同' })
  })

  it('locks the business customer identity while allowing independent sale contract parties', async () => {
    const { repository, supplier, customer, customerTitle, ownEntity, product } = await fixture()
    const replacementCustomer = await repository.createParty({ name: '另一客户', roles: ['customer'] }, admin)
    const replacementProduct = await repository.createProduct({ name: '替换品名', categoryId: product.categoryId }, admin)
    await expect(createTestDeal(repository, {
      productId: product.id,
      customerPartyId: customer.id,
      ownerAuthUserId: salesA.authUserId,
      committedQuantity: '1.000',
      executionStartDate: '2026-08-01',
      executionEndDate: '2026-08-31',
      terms: {
        taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: replacementCustomer.id,
        purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13',
        purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered',
      },
    }, admin)).rejects.toMatchObject({ status: 400, message: '销售条款往来单位必须属于业务客户集团' })
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    await expect(repository.updateDeal(deal.id, { customerPartyId: replacementCustomer.id }, salesA)).rejects.toMatchObject({ status: 400 })
    await expect(repository.updateDeal(deal.id, { ownerAuthUserId: salesB.authUserId }, salesA)).rejects.toMatchObject({ status: 403 })
    await expect(repository.updateDeal(deal.id, { productId: replacementProduct.id }, salesA)).resolves.toMatchObject({ productId: replacementProduct.id, category: '品类' })
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '1.000', quantityUnit: '吨', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', unitPrice: '2', priceBasis: 'delivered' as const }
    await expect(repository.createLegalContract({ ...common, direction: 'sale', partyId: replacementCustomer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-OTHER-GROUP' }, salesA)).resolves.toMatchObject({ partyId: replacementCustomer.id })
    const sale = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-RIGHT' }, salesA)
    await expect(repository.reviseLegalContract(sale.id, { amendmentType: 'content_update', changeReason: '更正签约主体', contractNumber: sale.contractNumber, partyId: replacementCustomer.id }, salesA, { fileName: 'sale-v2.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'sale-v2', storageKey: 'sale-v2' })).resolves.toMatchObject({ partyId: replacementCustomer.id, currentRevision: 2 })
    await expect(repository.updateDeal(deal.id, { productId: product.id }, admin)).rejects.toMatchObject({ status: 409 })
    await expect(repository.updateDeal(deal.id, { ownerAuthUserId: salesB.authUserId }, admin)).resolves.toMatchObject({ ownerAuthUserId: salesB.authUserId })
    expect(supplier.id).toBeTruthy()
  })

  it('requires a controlled one-time customer binding before historical sales writes', async () => {
    const { repository, supplier, customerGroup, customer, customerTitle, ownEntity, product } = await fixture()
    const replacementCustomer = await repository.createParty({ name: '历史替代客户', roles: ['customer'] }, admin)
    const legacy = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const businessPortfolio = (await repository.listBusinessPortfolios(admin)).find((row) => row.customerGroupId === customerGroup.id)!
    const replacementPortfolio = await repository.createBusinessPortfolio({ customerGroupId: replacementCustomer.customerGroupId!, name: '历史替代业务组' }, admin)
    legacy.customerGroupId = null
    legacy.customerGroupName = null
    legacy.businessPortfolioId = null
    legacy.businessPortfolioName = null
    legacy.customerPartyId = customer.id
    legacy.customerName = customer.name
    const common = { dealId: legacy.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '1.000', quantityUnit: '吨', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', unitPrice: '2', priceBasis: 'delivered' as const }
    await expect(repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-LEGACY' }, salesA)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户集团，才能新增销售合同' })
    await expect(appendLegacyTestTerms(repository, legacy.id, { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' }, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.updateDeal(legacy.id, { businessPortfolioId: businessPortfolio.id }, salesA)).rejects.toMatchObject({ status: 403 })
    await expect(repository.updateDeal(legacy.id, { businessPortfolioId: replacementPortfolio.id }, admin)).rejects.toMatchObject({ status: 409, message: '所选客户集团与历史销售往来单位不一致，不能补绑' })
    await expect(repository.updateDeal(legacy.id, { businessPortfolioId: businessPortfolio.id }, admin)).resolves.toMatchObject({ customerGroupId: customerGroup.id, customerGroupName: customerGroup.name, businessPortfolioId: businessPortfolio.id })
    await expect(repository.updateDeal(legacy.id, { businessPortfolioId: replacementPortfolio.id }, admin)).rejects.toMatchObject({ status: 409 })

    const evidenced = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const sale = await repository.createLegalContract({ ...common, dealId: evidenced.id, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-EVIDENCED' }, salesA)
    await expect(repository.reviseLegalContract(sale.id, { amendmentType: 'administrative', changeReason: '历史信息修正', contractNumber: sale.contractNumber }, salesA)).resolves.toMatchObject({ currentRevision: 2 })
    evidenced.customerGroupId = null
    evidenced.customerGroupName = null
    evidenced.businessPortfolioId = null
    evidenced.businessPortfolioName = null
    await expect(repository.updateDeal(evidenced.id, { businessPortfolioId: replacementPortfolio.id }, admin)).rejects.toMatchObject({ status: 409 })
    sale.revisions[0]!.partyId = replacementCustomer.id
    await expect(repository.updateDeal(evidenced.id, { businessPortfolioId: businessPortfolio.id }, admin)).rejects.toMatchObject({ status: 409 })
    sale.revisions[0]!.partyId = customer.id
    await expect(repository.updateDeal(evidenced.id, { businessPortfolioId: businessPortfolio.id }, admin)).resolves.toMatchObject({ customerGroupId: customerGroup.id })

    const atomic = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    atomic.customerGroupId = null
    atomic.customerGroupName = null
    atomic.businessPortfolioId = null
    atomic.businessPortfolioName = null
    await expect(repository.updateDeal(atomic.id, { businessPortfolioId: businessPortfolio.id, productId: 'missing-product' }, admin)).rejects.toMatchObject({ status: 400 })
    expect(atomic).toMatchObject({ customerGroupId: null, customerGroupName: null, businessPortfolioId: null, productId: product.id, ownerAuthUserId: salesA.authUserId })
  })

  it('keeps historical deal binding requirements for activation, orders and receivables', async () => {
    const { repository, customerGroup, createDeal, createEffectiveContract } = await fixture()
    const mismatchCustomer = await repository.createParty({ name: '历史错绑客户', roles: ['customer'] }, admin)
    const deal = await createDeal('LEGACY-DOWNSTREAM', salesA.authUserId)
    const purchase = await createEffectiveContract(deal.id, 'PO-LEGACY-DOWNSTREAM', 'purchase')
    const sale = await createEffectiveContract(deal.id, 'SO-LEGACY-DOWNSTREAM')
    const draftSale = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', contractStructure: 'complete', contractNumber: 'SO-LEGACY-DRAFT', effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }, admin)
    await repository.insertDocument({ fileName: 'SO-LEGACY-DRAFT.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'legacy-draft', storageKey: 'legacy-draft', linkedType: 'legal_contract', linkedId: draftSale.id, ownerAuthUserId: admin.authUserId, documentKind: 'main_contract' }, admin)
    deal.customerGroupId = null
    deal.customerGroupName = null
    const businessPortfolioId = deal.businessPortfolioId!
    deal.businessPortfolioId = null
    deal.businessPortfolioName = null

    await expect(repository.activateLegalContract(draftSale.id, admin)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户集团，才能启用销售合同' })
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'legacy-unbound-order' }, salesA)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户集团，才能登记订单' })
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: sale.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户集团，才能创建应收结算' })
    await expect(repository.updateDeal(deal.id, { businessPortfolioId }, admin)).resolves.toMatchObject({ customerGroupId: customerGroup.id, businessPortfolioId })
    draftSale.partyId = mismatchCustomer.id
    await expect(repository.activateLegalContract(draftSale.id, admin)).resolves.toMatchObject({ status: 'effective', partyId: mismatchCustomer.id })
    sale.partyId = mismatchCustomer.id
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'legacy-mismatch-order' }, salesA)).rejects.toMatchObject({ status: 400, message: '销售合同往来单位必须属于业务客户集团' })
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: sale.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)).rejects.toMatchObject({ status: 400, message: '销售合同往来单位必须属于业务客户集团' })
  })

  it('filters reporting by bound customer, product, and execution calendar month without widening sales scope', async () => {
    const { repository, customerGroup, product, createDeal } = await fixture('2.000', '0')
    const deal = await createDeal('FILTERS', salesA.authUserId)
    await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'filter-august' }, salesA)
    await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-02', quantity: '1', idempotencyKey: 'filter-august-2' }, salesA)
    expect(await repository.reportingSummary(salesA, { customerGroupId: customerGroup.id, productId: product.id, month: '2026-08' })).toMatchObject({ scope: 'owner', executionCount: 2, portfolio: [expect.objectContaining({ customerGroupId: customerGroup.id, customerGroupName: customerGroup.name, productId: product.id, productName: product.name })] })
    expect(await repository.reportingSummary(salesA, { month: '2026-09' })).toMatchObject({ executionCount: 0, portfolio: [] })
    await expect(repository.reportingSummary(salesA, { month: '2026-13' })).rejects.toMatchObject({ status: 400 })
  })

  it('keeps reporting global for administrators and owner-scoped for sales', async () => {
    const { repository, createDeal } = await fixture('2.000', '0')
    const dealA = await createDeal('REPORT-A', salesA.authUserId)
    const dealB = await createDeal('REPORT-B', salesB.authUserId)
    await repository.createExecution({ dealId: dealA.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'report-a' }, salesA)
    await repository.createExecution({ dealId: dealB.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'report-b' }, salesB)

    expect(await repository.reportingSummary(salesA)).toMatchObject({ scope: 'owner', executionCount: 1, portfolio: [expect.objectContaining({ dealId: dealA.id })] })
    expect(await repository.reportingSummary(admin)).toMatchObject({ scope: 'global', executionCount: 2 })
    expect((await repository.reportingSummary(admin)).portfolio.map(row => row.dealId)).toEqual([dealA.id, dealB.id])
  })

  it('keeps a new business as a header while relationship costs stay outside contracts', async () => {
    const { repository, supplier, customerGroup, customer, customerTitle, ownEntity, product } = await fixture()
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    expect(deal).toMatchObject({ code: expect.stringMatching(/^\d{8}-XYJT-\d{3}$/), customerGroupId: customerGroup.id, customerGroupName: customerGroup.name, committedQuantity: null, executionStartDate: null, executionEndDate: null, currency: null, currentTermsVersion: 0, terms: [] })
    const common = { contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '20.000', quantityUnit: '吨', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }
    const purchase = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-NEW', unitPrice: '80', priceBasis: 'ex_works', ...common }, salesA)
    expect(purchase).toMatchObject({ ownEntityId: ownEntity.id, partyId: supplier.id, quantity: '20.000', unitPrice: '80.000000', directCosts: [] })
    expect(deal.currentTermsVersion).toBe(0)
    const sale = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-NEW', unitPrice: '100', priceBasis: 'delivered', ...common }, salesA)
    expect(sale.directCosts).toEqual([])
    expect(deal).toMatchObject({ committedQuantity: null, currency: null, currentTermsVersion: 0, terms: [] })
    const link = await repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: sale.id }, salesA)
    expect(link).toMatchObject({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id })
    await expect(repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: sale.id }, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-10', quantity: '5', idempotencyKey: 'draft-pair' }, salesA)).rejects.toMatchObject({ status: 409, message: '执行只能关联已生效且主件齐备的采购合同和销售合同' })
    for (const contract of [purchase, sale]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contract.id, storageKey: contract.id, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: admin.authUserId, documentKind: 'main_contract' }, admin)
      await repository.activateLegalContract(contract.id, admin)
    }
    const execution = await repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-10', quantity: '5', idempotencyKey: 'contract-pair' }, salesA)
    expect(execution).toMatchObject({ purchaseContractId: purchase.id, saleContractId: sale.id, purchaseContractRevisionId: purchase.revisions[0]!.id, saleContractRevisionId: sale.revisions[0]!.id, profitSnapshot: { allocatedDirectCostAmount: '0.00' } })
    await expect(repository.deleteContractLink(link.id, salesA)).rejects.toMatchObject({ status: 409, message: '该背靠背关系已有订单执行记录，不能解除' })
    const frozenPurchaseRevisionId = execution.purchaseContractRevisionId
    const frozenProfitSnapshot = structuredClone(execution.profitSnapshot)
    const repricedPurchase = await repository.reviseLegalContract(purchase.id, { amendmentType: 'content_update', changeReason: '新报价单调价', contractNumber: purchase.contractNumber, unitPrice: '90' }, salesA, { fileName: '采购报价单-v2.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'purchase-quote-v2', storageKey: 'purchase-quote-v2', documentKind: 'addendum' })
    expect(repricedPurchase).toMatchObject({ currentRevision: 2, unitPrice: '90.000000' })
    expect(execution).toMatchObject({ purchaseContractRevisionId: frozenPurchaseRevisionId, profitSnapshot: frozenProfitSnapshot })
    expect(await repository.reportingSummary(salesA)).toMatchObject({ currency: 'CNY', executionCount: 1 })
    await expect(repository.reviseLegalContract(sale.id, { amendmentType: 'administrative', changeReason: '试图更改价格', contractNumber: sale.contractNumber, unitPrice: '120' }, salesA)).rejects.toMatchObject({ status: 400, message: '商业内容变更必须选择内容变更或续签，并上传新版合同主件' })
    await repository.reviseLegalContract(purchase.id, { amendmentType: 'administrative', changeReason: '仅补充内部备注', contractNumber: purchase.contractNumber }, salesA)
    await repository.reviseLegalContract(sale.id, { amendmentType: 'administrative', changeReason: '仅补充内部备注', contractNumber: sale.contractNumber }, salesA)
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-11', quantity: '16', idempotencyKey: 'revision-cap-bypass' }, salesA)).rejects.toMatchObject({ status: 409, message: '执行数量超过采购合同的剩余数量' })
    await repository.reviseLegalContract(sale.id, { amendmentType: 'termination', changeReason: '合同终止', contractNumber: sale.contractNumber }, salesA)
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-11', quantity: '1', idempotencyKey: 'terminated-pair' }, salesA)).rejects.toMatchObject({ status: 409 })
  })

  it('freezes execution bases and price intervals while legal events stop only future orders', async () => {
    const { repository, supplier, customer, ownEntity, product } = await fixture()
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '10', quantityUnit: '吨', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }
    const purchase = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-BASIS', unitPrice: '80', priceBasis: 'ex_works' }, salesA)
    const sale = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, contractNumber: 'SO-BASIS', unitPrice: '100', priceBasis: 'delivered' }, salesA)
    for (const contract of [purchase, sale]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contract.id, storageKey: `basis-${contract.id}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
      await repository.activateLegalContract(contract.id, admin)
    }
    await repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: sale.id }, salesA)
    const contracts = await repository.listLegalContracts(salesA, deal.id)
    const purchaseBasis = contracts.find(row => row.id === purchase.id)!.executionBases![0]!
    const saleBasis = contracts.find(row => row.id === sale.id)!.executionBases![0]!
    const alternate = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-ALTERNATE', unitPrice: '80', priceBasis: 'ex_works' }, salesA)
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: alternate.id, purchaseExecutionBasisId: purchaseBasis.id, saleExecutionBasisId: saleBasis.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: 'wrong-contract-basis' }, salesA)).rejects.toThrow('所选执行依据不属于订单关联合同')
    expect(await repository.listExecutions(salesA, deal.id)).toEqual([])
    const first = await repository.createExecution({ dealId: deal.id, purchaseExecutionBasisId: purchaseBasis.id, saleExecutionBasisId: saleBasis.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: 'basis-order-1' }, salesA)
    expect(first).toMatchObject({ purchaseExecutionBasisId: purchaseBasis.id, saleExecutionBasisId: saleBasis.id, purchasePriceIntervalId: purchaseBasis.priceIntervals[0]!.id, salePriceIntervalId: saleBasis.priceIntervals[0]!.id, profitSnapshot: { purchaseCostAmount: '80.00', revenueAmount: '100.00' } })

    await repository.createExecutionBasis(sale.id, {
      basisNumber: 'QUOTE-SO-BASIS-02', sourceType: 'quotation', purpose: 'price_change', targetBasisId: saleBasis.id,
      quantity: '10', quantityUnit: '吨', validFrom: '2026-08-01', validTo: '2026-08-31', currency: 'CNY', pricingMode: 'unit_price', unitPrice: '110', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'delivered', paymentDays: 30, priceStartDate: '2026-08-16', priceEndDate: '2026-08-31', changeReason: '新报价生效',
    }, salesA, { fileName: 'quotation-02.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'quotation-02', storageKey: 'quotation-02', documentKind: 'quotation' })
    const repricedSale = (await repository.listLegalContracts(salesA, deal.id)).find(row => row.id === sale.id)!
    expect(repricedSale.executionBases![0]!.priceIntervals).toEqual([
      expect.objectContaining({ startDate: '2026-08-01', endDate: '2026-08-15', unitPrice: '100.000000' }),
      expect.objectContaining({ startDate: '2026-08-16', endDate: '2026-08-31', unitPrice: '110.000000' }),
    ])
    expect((await repository.listDocuments(salesA)).find(document => document.storageKey === 'quotation-02')).toMatchObject({ documentKind: 'quotation' })
    const second = await repository.createExecution({ dealId: deal.id, purchaseExecutionBasisId: purchaseBasis.id, saleExecutionBasisId: saleBasis.id, executionDate: '2026-08-20', quantity: '1', idempotencyKey: 'basis-order-2' }, salesA)
    expect(second.profitSnapshot.revenueAmount).toBe('110.00')

    const legalEvent = await repository.createContractLegalEvent(sale.id, { eventType: 'termination', lastExecutableDate: '2026-08-25', reason: '双方协商终止' }, admin, { fileName: 'termination.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'termination', storageKey: 'termination', documentKind: 'supporting' })
    await expect(repository.createExecution({ dealId: deal.id, purchaseExecutionBasisId: purchaseBasis.id, saleExecutionBasisId: saleBasis.id, executionDate: '2026-08-25', quantity: '1', idempotencyKey: 'basis-order-cutoff' }, salesA)).resolves.toMatchObject({ executionDate: '2026-08-25' })
    await expect(repository.createExecution({ dealId: deal.id, purchaseExecutionBasisId: purchaseBasis.id, saleExecutionBasisId: saleBasis.id, executionDate: '2026-08-26', quantity: '1', idempotencyKey: 'basis-order-after-cutoff' }, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.createContractAmountItem(sale.id, { legalEventId: legalEvent.id, amountType: 'termination_compensation', financialEffect: 'increase_receivable', amount: '200', currency: 'CNY', occurredOn: '2026-08-25', expectedPaymentDate: '2026-09-05', status: 'confirmed', reason: '终止补偿' }, admin)).resolves.toMatchObject({ amount: '200.00', legalEventId: legalEvent.id, financialEffect: 'increase_receivable' })
    expect(await repository.reportingSummary(admin)).toMatchObject({ estimatedContributionMarginAmount: '280.00', estimatedNetReceivablePosition: '200.00', contractAmountSummary: { count: 1, receivableAdjustmentAmount: '200.00', payableAdjustmentAmount: '0.00', contributionMarginImpactAmount: '200.00', items: [expect.objectContaining({ reason: '终止补偿' })] }, estimatedPeakCashOccupation: { includedComponents: expect.arrayContaining(['contract_amount']) } })
  })

  it('keeps framework contracts price-empty until a quotation revision completes the commercial terms', async () => {
    const { repository, supplier, customer, ownEntity, product } = await fixture()
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    await expect(repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'complete', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-INCOMPLETE' }, salesA)).rejects.toMatchObject({ status: 400, message: '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同' })
    const framework = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-FRAMEWORK' }, salesA)
    expect(framework).toMatchObject({ contractStructure: 'framework', currency: null, quantity: null, unitPrice: null, taxBasis: null, taxRate: null, priceBasis: null, paymentDays: null, executionStartDate: null, executionEndDate: null, status: 'draft' })
    await repository.insertDocument({ fileName: 'framework.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'framework', storageKey: 'framework', linkedType: 'legal_contract', linkedId: framework.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    await expect(repository.activateLegalContract(framework.id, admin)).resolves.toMatchObject({ status: 'effective', entryStatus: 'completed', executionStatus: 'no_basis' })

    const revised = await repository.reviseLegalContract(framework.id, { amendmentType: 'content_update', changeReason: '补充首份报价单', contractNumber: framework.contractNumber, currency: 'CNY', quantity: '20', quantityUnit: '吨', unitPrice: '80', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, salesA, { fileName: 'quotation-001.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'quotation-001', storageKey: 'quotation-001', documentKind: 'addendum' })
    expect(revised).toMatchObject({ contractStructure: 'framework', currentRevision: 2, unitPrice: '80.000000', quantity: '20.000' })
    const firstQuotationRevisionId = revised.revisions.at(-1)!.id
    const repriced = await repository.reviseLegalContract(framework.id, { amendmentType: 'content_update', changeReason: '第二份报价单调价', contractNumber: framework.contractNumber, unitPrice: '85' }, salesA, { fileName: 'quotation-002.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'quotation-002', storageKey: 'quotation-002', documentKind: 'addendum' })
    const secondQuotationRevisionId = repriced.revisions.at(-1)!.id
    expect(repriced.contractStructure).toBe('framework')
    expect(secondQuotationRevisionId).not.toBe(firstQuotationRevisionId)
    const documents = await repository.listDocuments(salesA)
    expect(documents.find(document => document.storageKey === 'framework')).toMatchObject({ documentKind: 'main_contract', contractRevisionId: framework.revisions[0]!.id, isCurrent: true })
    expect(documents.find(document => document.storageKey === 'quotation-001')).toMatchObject({ documentKind: 'addendum', contractRevisionId: firstQuotationRevisionId, isCurrent: true })
    expect(documents.find(document => document.storageKey === 'quotation-002')).toMatchObject({ documentKind: 'addendum', contractRevisionId: secondQuotationRevisionId, isCurrent: true })
    expect(repriced).toMatchObject({ status: 'effective', entryStatus: 'completed', executionStatus: 'no_basis' })
  })

  it('deletes owner-visible contracts without financial evidence and removes empty relationships', async () => {
    const { repository, supplier, customer, ownEntity, product } = await fixture()
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const draft = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-DRAFT-DELETE' }, salesA)
    await repository.insertDocument({ fileName: 'draft.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'draft-delete', storageKey: 'draft-delete', linkedType: 'legal_contract', linkedId: draft.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)

    await expect(repository.deleteLegalContract(draft.id, salesB)).rejects.toMatchObject({ status: 404 })
    await expect(repository.deleteLegalContract(draft.id, salesA)).resolves.toEqual(['draft-delete'])
    expect(await repository.listLegalContracts(admin)).not.toContainEqual(expect.objectContaining({ id: draft.id }))
    expect(await repository.listDocuments(admin)).not.toContainEqual(expect.objectContaining({ linkedId: draft.id }))
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'legal_contract.deleted', targetType: 'legal_contract', targetId: draft.id }))

    const effective = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-EFFECTIVE-DELETE' }, salesA)
    await repository.reviseLegalContract(effective.id, { amendmentType: 'content_update', changeReason: '补齐价格条款', contractNumber: effective.contractNumber, currency: 'CNY', quantity: '1', quantityUnit: '吨', unitPrice: '1', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, salesA, { fileName: 'effective.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'effective-keep', storageKey: 'effective-keep', documentKind: 'main_contract' })
    await repository.activateLegalContract(effective.id, admin)
    await expect(repository.deactivateLegalContract(effective.id, admin)).resolves.toMatchObject({ status: 'archived' })
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'legal_contract.deactivated', targetType: 'legal_contract', targetId: effective.id }))
    await expect(repository.createExecutionBasis(effective.id, { basisNumber: 'PO-ARCHIVED-PRICE', sourceType: 'quotation', saveAsDraft: true }, salesA, { fileName: 'archived-price.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'archived-price', storageKey: 'archived-price', documentKind: 'quotation' })).rejects.toMatchObject({ status: 409, message: '只有生效中的合同可以维护执行依据' })
    await expect(repository.activateLegalContract(effective.id, admin)).resolves.toMatchObject({ status: 'effective' })
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'legal_contract.reactivated', targetType: 'legal_contract', targetId: effective.id }))
    await expect(repository.deactivateLegalContract(effective.id, admin)).resolves.toMatchObject({ status: 'archived' })
    const sale = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: customer.id, contractNumber: 'SO-EFFECTIVE-KEEP' }, salesA)
    await repository.insertDocument({ fileName: 'sale.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'sale-keep', storageKey: 'sale-keep', linkedType: 'legal_contract', linkedId: sale.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    await repository.activateLegalContract(sale.id, admin)
    const link = await repository.createContractLink({ purchaseContractId: effective.id, saleContractId: sale.id }, salesA)

    await expect(repository.deleteLegalContract(effective.id, salesA)).resolves.toEqual(['effective-keep'])
    expect(await repository.listLegalContracts(admin)).not.toContainEqual(expect.objectContaining({ id: effective.id }))
    expect(await repository.listLegalContracts(admin)).toContainEqual(expect.objectContaining({ id: sale.id }))
    expect(await repository.listContractLinks(admin)).not.toContainEqual(expect.objectContaining({ id: link.id }))
    expect([...repository.executionBases.values()]).not.toContainEqual(expect.objectContaining({ contractId: effective.id }))
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'contract_link.deleted', targetId: link.id }))

    await repository.reviseLegalContract(sale.id, { amendmentType: 'termination', changeReason: '双方终止', contractNumber: sale.contractNumber }, salesA)
    await expect(repository.deleteLegalContract(sale.id, salesA)).rejects.toMatchObject({ status: 409, message: '终止或解约合同属于法律历史，不能删除' })
  })

  it('edits contract drafts in place and requires revisions after completion', async () => {
    const { repository, supplier, ownEntity, createDeal } = await fixture()
    const deal = await createDeal('EDIT-DRAFT', salesA.authUserId)
    const draft = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'complete', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-DRAFT-EDIT', currency: 'CNY', quantity: '1.000', quantityUnit: '吨', unitPrice: '80', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, salesA)
    const updated = await repository.updateDraftLegalContract(draft.id, { contractNumber: 'PO-DRAFT-EDIT-A', ownEntityId: ownEntity.id, partyId: supplier.id, currency: 'CNY', quantity: '2.000', quantityUnit: '吨', unitPrice: '85', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'delivered', paymentDays: 45, executionStartDate: '2026-08-02', executionEndDate: '2026-09-01' }, salesA)
    expect(updated).toMatchObject({ status: 'draft', currentRevision: 1, contractNumber: 'PO-DRAFT-EDIT-A', quantity: '2.000', unitPrice: '85.000000', priceBasis: 'delivered', revisions: [expect.objectContaining({ revisionNumber: 1, contractNumber: 'PO-DRAFT-EDIT-A', quantity: '2.000' })] })
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'legal_contract.draft_updated', targetId: draft.id, actorAuthUserId: salesA.authUserId }))
    await repository.insertDocument({ fileName: 'PO-DRAFT-EDIT-A.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'draft-edit-main', storageKey: 'draft-edit-main', linkedType: 'legal_contract', linkedId: draft.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    await repository.activateLegalContract(draft.id, admin)
    await expect(repository.updateDraftLegalContract(draft.id, { contractNumber: 'PO-ILLEGAL', ownEntityId: ownEntity.id, partyId: supplier.id }, salesA)).rejects.toMatchObject({ status: 409, message: '只有录入草稿可以直接编辑' })
  })

  it('allocates explicit contract totals by quantity without persisting a fabricated unit price', async () => {
    const { repository, supplier, customer, ownEntity, product } = await fixture()
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '3', quantityUnit: '箱', pricingMode: 'total_amount' as const, taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }
    const purchase = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-TOTAL', totalAmount: '1', priceBasis: 'ex_works' }, salesA)
    const sale = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, contractNumber: 'SO-TOTAL', totalAmount: '2', priceBasis: 'delivered' }, salesA)
    expect(purchase).toMatchObject({ pricingMode: 'total_amount', totalAmount: '1.00', unitPrice: null, quantityUnit: '箱' })
    for (const contract of [purchase, sale]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contract.id, storageKey: contract.id, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
      await repository.activateLegalContract(contract.id, admin)
    }
    await repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: sale.id }, salesA)
    for (let index = 1; index <= 3; index += 1) {
      await repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: `2026-08-1${index}`, quantity: '1', idempotencyKey: `total-price-execution-${index}` }, salesA)
    }
    const executions = await repository.listExecutions(salesA, deal.id)
    expect(executions).toHaveLength(3)
    expect(executions.reduce((total, row) => total + Number(row.profitSnapshot.purchaseCostAmount), 0)).toBe(1)
    expect(executions.reduce((total, row) => total + Number(row.profitSnapshot.revenueAmount), 0)).toBe(2)
    expect(executions.some((row) => row.profitSnapshot.purchaseCostAmount === '0.34')).toBe(true)
  })

  it('versions a framework main contract before commercial terms are available', async () => {
    const { repository, supplier, customer, ownEntity, product } = await fixture()
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const framework = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-FRAMEWORK-MAIN' }, salesA)
    const first = await repository.insertDocument({ fileName: 'framework-v1.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'framework-v1', storageKey: 'framework-v1', linkedType: 'legal_contract', linkedId: framework.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    const revised = await repository.reviseLegalContract(framework.id, { amendmentType: 'administrative', changeReason: '替换盖章扫描件', contractNumber: framework.contractNumber }, salesA, { fileName: 'framework-v2.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'framework-v2', storageKey: 'framework-v2', documentKind: 'main_contract' })
    expect(revised).toMatchObject({ contractStructure: 'framework', currentRevision: 2, currency: null, quantity: null, unitPrice: null })
    const documents = await repository.listDocuments(salesA)
    expect(documents.find(document => document.id === first.id)).toMatchObject({ isCurrent: false, version: 1 })
    expect(documents.find(document => document.storageKey === 'framework-v2')).toMatchObject({ isCurrent: true, version: 2, contractRevisionId: revised.revisions.at(-1)!.id })
  })

  it('rejects cross-owner freight and scopes legacy order amount with its visible allocations', async () => {
    const { repository, carrier, createDeal } = await fixture('2.000', '0')
    const dealA = await createDeal('A', salesA.authUserId); const dealB = await createDeal('B', salesB.authUserId)
    const executionA = await repository.createExecution({ dealId: dealA.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'a' }, salesA)
    const executionB = await repository.createExecution({ dealId: dealB.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'b' }, salesB)
    await expect(repository.createFreight({ carrierPartyId: carrier.id, reference: 'SHARED', amount: '10', executionIds: [executionA.id, executionB.id], idempotencyKey: 'shared' }, admin)).rejects.toMatchObject({ status: 400 })
    repository.freight.set('legacy-shared', { id: 'legacy-shared', carrierPartyId: carrier.id, reference: 'LEGACY', amount: '10.00', borneBy: 'company', status: 'allocated', createdAt: new Date().toISOString(), allocations: [{ id: 'a', executionId: executionA.id, amount: '5.00', basis: 'quantity' }, { id: 'b', executionId: executionB.id, amount: '5.00', basis: 'quantity' }] })
    expect((await repository.listFreight(salesA))[0]).toMatchObject({ amount: '5.00', allocations: [expect.objectContaining({ executionId: executionA.id, amount: '5.00' })] })
  })

  it('rejects one freight order spanning different business currencies', async () => {
    const { repository, carrier, createDeal } = await fixture('2.000', '0')
    const cnyDeal = await createDeal('CNY', salesA.authUserId, 'CNY'); const usdDeal = await createDeal('USD', salesA.authUserId, 'USD')
    const cnyExecution = await repository.createExecution({ dealId: cnyDeal.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'currency-cny' }, salesA)
    const usdExecution = await repository.createExecution({ dealId: usdDeal.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'currency-usd' }, salesA)
    await expect(repository.createFreight({ carrierPartyId: carrier.id, reference: 'MIXED', amount: '10', executionIds: [cnyExecution.id, usdExecution.id], idempotencyKey: 'currency-mixed' }, admin)).rejects.toMatchObject({ status: 400, message: '一张运费单不能跨币种分摊' })
  })

  it('links many statement periods to their contract and keeps them inside the contract term', async () => {
    const { repository, createDeal, createEffectiveContract } = await fixture(); const deal = await createDeal('CONTRACT-STATEMENTS', salesA.authUserId)
    const contract = await createEffectiveContract(deal.id, 'SO-STATEMENTS')
    const first = await repository.createSettlementPeriod({ dealId: deal.id, contractId: contract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)
    for (const [periodStart, periodEnd] of [['2026-08-01', '2026-08-15'], ['2026-08-10', '2026-08-20'], ['2026-08-02', '2026-08-10'], ['2026-08-01', '2026-08-31']]) {
      await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: contract.id, direction: 'receivable', periodStart, periodEnd }, admin)).rejects.toMatchObject({ status: 409, message: '同一合同同方向的对账期间不能重叠' })
    }
    const second = await repository.createSettlementPeriod({ dealId: deal.id, contractId: contract.id, direction: 'receivable', periodStart: '2026-08-16', periodEnd: '2026-08-31' }, admin)
    expect([first, second]).toEqual([expect.objectContaining({ contractId: contract.id }), expect.objectContaining({ contractId: contract.id })])
    await expect(repository.insertDocument({ fileName: 'statement.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'statement', storageKey: 'statement', linkedType: 'settlement_period', linkedId: first.id, ownerAuthUserId: admin.authUserId, documentKind: 'reconciliation_statement' }, admin)).resolves.toMatchObject({ documentKind: 'reconciliation_statement', linkedId: first.id })
    await expect(repository.insertDocument({ fileName: 'wrong.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'wrong', storageKey: 'wrong', linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: admin.authUserId, documentKind: 'reconciliation_statement' }, admin)).rejects.toMatchObject({ status: 400 })
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: contract.id, direction: 'receivable', periodStart: '2026-07-31', periodEnd: '2026-08-01' }, admin)).rejects.toMatchObject({ status: 400, message: '对账期间必须位于所选合同有效期内' })
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: contract.id, direction: 'payable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)).rejects.toMatchObject({ status: 400 })
  })

  it('keeps overlapping contract pairs and settlements isolated', async () => {
    const { repository, supplier, customer, customerTitle, ownEntity, product } = await fixture()
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '10.000', quantityUnit: '吨', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }
    const purchaseA = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-PAIR-A', pricingMode: 'total_amount', totalAmount: '800', priceBasis: 'ex_works' }, salesA)
    const purchaseB = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-PAIR-B', unitPrice: '90', priceBasis: 'ex_works' }, salesA)
    const saleA = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-PAIR-A', unitPrice: '100', priceBasis: 'delivered' }, salesA)
    const saleB = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-PAIR-B', unitPrice: '110', priceBasis: 'delivered' }, salesA)
    for (const contract of [purchaseA, purchaseB, saleA, saleB]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contract.id, storageKey: contract.id, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: admin.authUserId, documentKind: 'main_contract' }, admin)
      await repository.activateLegalContract(contract.id, admin)
    }
    await repository.createContractLink({ purchaseContractId: purchaseA.id, saleContractId: saleA.id }, salesA)
    await repository.createContractLink({ purchaseContractId: purchaseA.id, saleContractId: saleB.id }, salesA)
    await repository.createContractLink({ purchaseContractId: purchaseB.id, saleContractId: saleB.id }, salesA)
    expect(await repository.listContractLinks(salesA, deal.id)).toHaveLength(3)
    const executionA = await repository.createExecution({ dealId: deal.id, purchaseContractId: purchaseA.id, saleContractId: saleA.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: 'pair-a' }, salesA)
    const executionB = await repository.createExecution({ dealId: deal.id, purchaseContractId: purchaseB.id, saleContractId: saleB.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: 'pair-b' }, salesA)
    await repository.createExecution({ dealId: deal.id, purchaseContractId: purchaseA.id, saleContractId: saleB.id, executionDate: '2026-08-11', quantity: '9', idempotencyKey: 'pair-cross' }, salesA)
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchaseA.id, saleContractId: saleB.id, executionDate: '2026-08-12', quantity: '1', idempotencyKey: 'purchase-cap-across-links' }, salesA)).rejects.toMatchObject({ status: 409, message: '执行数量超过采购合同的剩余数量' })
    const purchaseAExecutions = (await repository.listExecutions(salesA, deal.id)).filter((row) => row.purchaseContractId === purchaseA.id)
    expect(purchaseAExecutions.reduce((total, row) => total + Number(row.profitSnapshot.purchaseCostAmount), 0)).toBe(800)
    expect(purchaseAExecutions.reduce((total, row) => total + Number(row.profitSnapshot.allocatedDirectCostAmount), 0)).toBe(0)
    expect(executionA.profitSnapshot.revenueAmount).toBe('100.00'); expect(executionB.profitSnapshot.revenueAmount).toBe('110.00')
    const period = await repository.createSettlementPeriod({ dealId: deal.id, contractId: saleA.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-31' }, admin)
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: saleB.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-31' }, admin)).resolves.toMatchObject({ contractId: saleB.id })
    await repository.markSettlementUnderReview(period.id, admin)
    const confirmed = await repository.confirmSettlement(period.id, { idempotencyKey: 'pair-settlement' }, admin)
    expect(confirmed.revisions[0]!.lines).toEqual([expect.objectContaining({ executionId: executionA.id, confirmedAmount: '100.00' })])
  })

  it('does not reallocate a shared contract revision after one linked execution is settled', async () => {
    const { repository, supplier, customer, ownEntity, product } = await fixture()
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '10', quantityUnit: '吨', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-09-30' }
    const purchase = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-SETTLED-LINK', pricingMode: 'total_amount', totalAmount: '800', priceBasis: 'ex_works' }, salesA)
    const saleAugust = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, contractNumber: 'SO-AUGUST-LINK', unitPrice: '100', priceBasis: 'delivered' }, salesA)
    const saleSeptember = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, contractNumber: 'SO-SEPTEMBER-LINK', unitPrice: '110', priceBasis: 'delivered' }, salesA)
    for (const contract of [purchase, saleAugust, saleSeptember]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contract.id, storageKey: contract.id, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
      await repository.activateLegalContract(contract.id, admin)
    }
    await repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: saleAugust.id }, salesA)
    await repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: saleSeptember.id }, salesA)
    const settledExecution = await repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: saleAugust.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: 'settled-link-august' }, salesA)
    const period = await repository.createSettlementPeriod({ dealId: deal.id, contractId: saleAugust.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-31' }, admin)
    await repository.markSettlementUnderReview(period.id, admin)
    await repository.confirmSettlement(period.id, { idempotencyKey: 'settled-link-confirm' }, admin)
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: saleSeptember.id, executionDate: '2026-09-10', quantity: '1', idempotencyKey: 'settled-link-september' }, salesA)).rejects.toMatchObject({ status: 409, message: '所选合同已有已确认结算的订单，不能新增会重分摊历史金额的订单' })
    expect((await repository.listExecutions(salesA, deal.id)).find((row) => row.id === settledExecution.id)?.profitSnapshot).toMatchObject({ revision: 1, purchaseCostAmount: '80.00', allocatedDirectCostAmount: '0.00' })
  })

  it('prevents legacy executions from being assigned to overlapping settlement periods twice', async () => {
    const { repository, createDeal, createEffectiveContract } = await fixture()
    const deal = await createDeal('LEGACY-SETTLEMENT', salesA.authUserId)
    const execution = await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-05', quantity: '1', idempotencyKey: 'legacy-settlement-execution' }, salesA)
    const contract = await createEffectiveContract(deal.id, 'SO-LEGACY-SETTLEMENT')
    repository.settlements.set('legacy-period', { id: 'legacy-period', dealId: deal.id, contractId: null, partyId: contract.partyId, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15', status: 'confirmed', currentRevision: 1, revisions: [{ id: 'legacy-revision', periodId: 'legacy-period', revisionNumber: 1, status: 'confirmed', totalConfirmedAmount: '2.00', confirmedByAuthUserId: admin.authUserId, confirmedAt: new Date().toISOString(), lines: [{ id: 'legacy-line', revisionId: 'legacy-revision', executionId: execution.id, estimatedAmount: '2.00', confirmedAmount: '2.00', adjustmentAmount: '0.00' }] }], adjustments: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: contract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)).rejects.toMatchObject({ status: 409, message: '历史执行未标注合同，同方向重叠期间不能分配给多份合同' })
  })

  it('conserves a one-fen direct cost when three executions fill the commitment', async () => {
    const { repository, createDeal } = await fixture()
    const deal = await createDeal('DIRECT', salesA.authUserId)
    for (const key of ['a', 'b', 'c']) await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: key }, salesA)
    const amounts = (await repository.listExecutions(salesA, deal.id)).map((row) => row.profitSnapshot.allocatedDirectCostAmount)
    expect(amounts.sort()).toEqual(['0.00', '0.00', '0.01'])
  })

  it('accrues direct cost only from executions on the same terms version', async () => {
    const { repository, createDeal } = await fixture('3.000', '3.00'); const deal = await createDeal('VERSIONED', salesA.authUserId)
    const first = await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'v1' }, salesA)
    const current = deal.terms[0]!
    await appendLegacyTestTerms(repository, deal.id, { taxBasis: current.taxBasis, purchasePartyId: current.purchasePartyId, salePartyId: current.salePartyId, purchaseUnitPrice: current.purchaseUnitPrice, saleUnitPrice: current.saleUnitPrice, purchaseTaxRate: '9', saleTaxRate: '13', purchasePriceBasis: current.purchasePriceBasis, salePriceBasis: current.salePriceBasis, directCosts: [{ label: 'v2', amount: '6.00' }] }, salesA)
    const second = await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-02', quantity: '1', idempotencyKey: 'v2' }, salesA)
    expect(first.profitSnapshot.allocatedDirectCostAmount).toBe('1.00')
    expect(second.profitSnapshot.allocatedDirectCostAmount).toBe('2.00')
  })

  it('returns stable 400 errors for derived-profit and settlement-total numeric overflow', async () => {
    const { repository, customer, product, createDeal, createEffectiveContract } = await fixture('100000.000', '0'); const overflowDeal = await createDeal('OVERFLOW-PROFIT', salesA.authUserId)
    const terms = overflowDeal.terms[0]!; await appendLegacyTestTerms(repository, overflowDeal.id, { taxBasis: terms.taxBasis, purchasePartyId: terms.purchasePartyId, salePartyId: terms.salePartyId, purchaseUnitPrice: '1', saleUnitPrice: '999999999999', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: terms.purchasePriceBasis, salePriceBasis: terms.salePriceBasis }, salesA)
    await expect(repository.createExecution({ dealId: overflowDeal.id, executionDate: '2026-08-01', quantity: '100000', idempotencyKey: 'overflow-profit' }, salesA)).rejects.toMatchObject({ status: 400 })

    const totalDeal = await createTestDeal(repository, { code: 'OVERFLOW-TOTAL', productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId, committedQuantity: '20000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: terms.taxBasis, purchasePartyId: terms.purchasePartyId, salePartyId: terms.salePartyId, purchaseUnitPrice: '1', saleUnitPrice: '600000000000', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: terms.purchasePriceBasis, salePriceBasis: terms.salePriceBasis } }, admin)
    await repository.createExecution({ dealId: totalDeal.id, executionDate: '2026-08-01', quantity: '10000', idempotencyKey: 'total-1' }, salesA)
    await repository.createExecution({ dealId: totalDeal.id, executionDate: '2026-08-02', quantity: '10000', idempotencyKey: 'total-2' }, salesA)
    const contract = await createEffectiveContract(totalDeal.id, 'SO-OVERFLOW')
    const period = await repository.createSettlementPeriod({ dealId: totalDeal.id, contractId: contract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)
    await repository.markSettlementUnderReview(period.id, admin)
    await expect(repository.confirmSettlement(period.id, { idempotencyKey: 'overflow-total' }, admin)).rejects.toMatchObject({ status: 400 })
  })

  it('binds an idempotency key to actor and request fingerprint', async () => {
    const { repository, createDeal } = await fixture()
    const deal = await createDeal('IDEMPOTENT', salesA.authUserId)
    const input = { dealId: deal.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'same-key' }
    const first = await repository.createExecution(input, salesA)
    expect((await repository.createExecution(input, salesA)).id).toBe(first.id)
    await expect(repository.createExecution({ ...input, quantity: '2' }, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.createExecution(input, admin)).rejects.toMatchObject({ status: 409 })
  })

  it('prevents later writes that would change confirmed-period evidence', async () => {
    const { repository, createDeal, createEffectiveContract } = await fixture()
    const deal = await createDeal('LOCKED', salesA.authUserId)
    const execution = await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'locked-1' }, salesA)
    const contract = await createEffectiveContract(deal.id, 'SO-LOCKED')
    const period = await repository.createSettlementPeriod({ dealId: deal.id, contractId: contract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)
    await repository.markSettlementUnderReview(period.id, admin)
    await repository.confirmSettlement(period.id, { idempotencyKey: 'confirm' }, admin)
    await expect(repository.createExecution({ dealId: deal.id, executionDate: '2026-08-20', quantity: '1', idempotencyKey: 'locked-2' }, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.createFreight({ carrierPartyId: (await repository.listParties(admin)).find((row) => row.roles.includes('carrier'))!.id, reference: 'LOCKED', amount: '1', executionIds: [execution.id], idempotencyKey: 'locked-freight' }, admin)).rejects.toMatchObject({ status: 409 })
  })

  it('updates one Party across multiple roles without breaking referenced history', async () => {
    const { repository, customer, createDeal } = await fixture()
    await repository.updateParty(customer.id, { name: customer.name, customerGroupId: customer.customerGroupId!, roles: ['customer', 'supplier'], status: 'active', contactName: '新联系人', contactPhone: '13800000000' }, admin)
    expect(await repository.listParties(admin)).toContainEqual(expect.objectContaining({ id: customer.id, roles: ['customer', 'supplier'], contactName: '新联系人' }))
    await createDeal('PARTY-REF', salesA.authUserId)
    await expect(repository.updateParty(customer.id, { name: customer.name, roles: ['supplier'], status: 'active' }, admin)).rejects.toMatchObject({ status: 409 })
    await expect(repository.updateParty(customer.id, { name: customer.name, customerGroupId: customer.customerGroupId!, roles: ['customer', 'supplier'], status: 'inactive' }, admin)).rejects.toMatchObject({ status: 409 })
  })

  it('saves sale contracts by party identity across groups and with a historical ungrouped customer', async () => {
    const { repository, customerGroup, customer, ownEntity, product } = await fixture()
    const second = await repository.createParty({ name: '下游广州公司', taxId: '91440000CUSTOMER', customerGroupId: customerGroup.id, roles: ['customer'] }, admin)
    expect(await repository.listParties(admin)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: customer.id, customerGroupId: customerGroup.id }),
      expect.objectContaining({ id: second.id, customerGroupId: customerGroup.id }),
    ]))
    const otherGroup = await repository.createCustomerGroup({ name: '其他集团' }, admin)
    const otherCustomer = await repository.createParty({ name: '其他集团公司', customerGroupId: otherGroup.id, roles: ['customer'] }, admin)
    const deal = await createTestDeal(repository, { productId: product.id, customerGroupId: customerGroup.id, ownerAuthUserId: salesA.authUserId }, admin)
    const common = { dealId: deal.id, direction: 'sale' as const, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, contractNumber: 'SO-GROUP', currency: 'CNY' as const, quantity: '1.000', quantityUnit: '吨', unitPrice: '2', taxBasis: 'tax_inclusive' as const, taxRate: '13', priceBasis: 'delivered' as const, paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }
    const contract = await repository.createLegalContract({ ...common, partyId: otherCustomer.id }, salesA)
    expect(contract).toMatchObject({ partyId: otherCustomer.id, customerTitleId: null })
    const historical = await repository.createParty({ name: '历史客户', roles: ['customer'] }, admin)
    repository.parties.set(historical.id, { ...historical, customerGroupId: null, customerGroupName: null })
    await expect(repository.updateDraftLegalContract(contract.id, { ...common, partyId: historical.id }, salesA)).resolves.toMatchObject({ partyId: historical.id })
    await expect(repository.updateDraftLegalContract(contract.id, { ...common, partyId: second.id }, salesA)).resolves.toMatchObject({ partyId: second.id })
    expect(await repository.listLegalContracts(salesA, deal.id)).toEqual([
      expect.objectContaining({ id: contract.id, partyId: second.id, revisions: [expect.objectContaining({ partyId: second.id })] }),
    ])
    expect(await repository.getDeal(deal.id, salesA)).toMatchObject({ customerGroupId: customerGroup.id })
    await expect(repository.updateParty(second.id, { name: second.name, taxId: second.taxId ?? undefined, customerGroupId: otherGroup.id, roles: ['customer'], status: 'active' }, admin)).rejects.toMatchObject({ status: 409, message: '该往来单位已有销售合同，不能更换客户集团' })
  })

  it('keeps contract metadata and main-file revisions immutable and requires a main file before activation', async () => {
    const { repository, createDeal } = await fixture(); const deal = await createDeal('CONTRACT', salesA.authUserId)
    const contract = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', contractStructure: 'complete', contractNumber: 'SO-1', signedDate: '2026-08-01', effectiveDate: '2026-08-02', expiryDate: '2027-08-01' }, salesA)
    expect(contract).toMatchObject({ status: 'draft', currentRevision: 1, revisions: [expect.objectContaining({ amendmentType: 'initial' })] })
    await expect(repository.activateLegalContract(contract.id, admin)).rejects.toMatchObject({ status: 409 })
    const first = await repository.insertDocument({ fileName: 'contract-v1.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'a', storageKey: 'one', linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    await repository.activateLegalContract(contract.id, admin)
    expect(contract.revisions[0]!.status).toBe('draft')
    const metadataRevision = await repository.reviseLegalContract(contract.id, { amendmentType: 'administrative', changeReason: '补充内部备注', contractNumber: 'SO-1' }, salesA)
    expect(metadataRevision).toMatchObject({ signedDate: '2026-08-01', effectiveDate: '2026-08-02', expiryDate: '2027-08-01', currentRevision: 2 })
    await expect(repository.insertDocument({ fileName: 'duplicate.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'duplicate', storageKey: 'duplicate', linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.reviseLegalContract(contract.id, { amendmentType: 'content_update', changeReason: '调整交付约定', contractNumber: 'SO-1' }, salesA)).rejects.toMatchObject({ status: 400 })
    const revised = await repository.reviseLegalContract(contract.id, { amendmentType: 'content_update', changeReason: '调整交付约定', contractNumber: 'SO-1', signedDate: '2026-08-03', effectiveDate: '2026-08-04', expiryDate: '2027-08-01' }, salesA, { fileName: 'contract-v2.pdf', mimeType: 'application/pdf', byteSize: 12, sha256: 'b', storageKey: 'two' })
    const second = (await repository.listDocuments(salesA)).find((document) => document.storageKey === 'two')!
    expect(revised).toMatchObject({ status: 'effective', currentRevision: 3 })
    expect(revised.revisions.map((row) => row.revisionNumber)).toEqual([1, 2, 3])
    expect(first.isCurrent).toBe(false)
    expect(second).toMatchObject({ rootDocumentId: first.id, version: 2, isCurrent: true })
    await expect(repository.insertDocument({ fileName: 'contract-v3.pdf', mimeType: 'application/pdf', byteSize: 13, sha256: 'c', storageKey: 'three', linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract', replacesDocumentId: second.id, changeReason: '绕过修订' }, salesA)).rejects.toMatchObject({ status: 409 })
  })

  it('inherits executionStartDate and executionEndDate from effectiveDate and expiryDate when omitted', async () => {
    const { repository, ownEntity, supplier, product, createDeal } = await fixture()
    const deal = await createDeal('INHERIT-DATE', salesA.authUserId)
    const contract = await repository.createLegalContract({
      dealId: deal.id,
      direction: 'purchase',
      contractStructure: 'complete',
      contractNumber: 'PO-INHERIT-DATE',
      ownEntityId: ownEntity.id,
      partyId: supplier.id,
      productIds: [product.id],
      currency: 'CNY',
      quantity: '10',
      quantityUnit: '吨',
      pricingMode: 'unit_price',
      unitPrice: '100',
      taxBasis: 'tax_inclusive',
      taxRate: '13',
      priceBasis: 'delivered',
      paymentDays: 30,
      effectiveDate: '2026-09-01',
      expiryDate: '2026-12-31',
    }, salesA)
    expect(contract.executionStartDate).toBe('2026-09-01')
    expect(contract.executionEndDate).toBe('2026-12-31')
    await repository.insertDocument({ fileName: 'po-inherit.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'inherit-sha', storageKey: 'inherit-key', linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    const activated = await repository.activateLegalContract(contract.id, admin)
    expect(activated.status).toBe('effective')
    expect(activated.executionBases).toHaveLength(1)
    expect(activated.executionBases[0]).toMatchObject({ validFrom: '2026-09-01', validTo: '2026-12-31' })
  })

  it('includes ungrouped contracts and contract-attached other costs in reportingSummary', async () => {
    const { repository, ownEntity, customer, customerGroup, product } = await fixture()
    const ungrouped = await repository.createLegalContract({
      dealId: null,
      direction: 'sale',
      contractStructure: 'complete',
      contractNumber: 'SO-SOLO-001',
      ownEntityId: ownEntity.id,
      partyId: customer.id,
      productIds: [product.id],
      currency: 'CNY',
      quantity: '10',
      quantityUnit: '吨',
      pricingMode: 'unit_price',
      unitPrice: '200',
      taxBasis: 'tax_inclusive',
      taxRate: '13',
      priceBasis: 'delivered',
      paymentDays: 10,
      executionStartDate: '2026-08-01',
      executionEndDate: '2026-08-31',
    }, salesA)
    await repository.createContractOtherCost(ungrouped.id, {
      costType: 'freight',
      label: '未归组合同运费',
      currency: 'CNY',
      entryType: 'estimate',
      amount: '300.00',
      expectedPaymentDate: '2026-08-03',
      occurredOn: '2026-08-03',
      idempotencyKey: 'ungrouped-cost-1',
    }, salesA)

    const summary = await repository.reportingSummary(salesA)
    expect(summary.contractAnalysis).toMatchObject({
      totalContractCount: 1,
      contracts: [expect.objectContaining({ contractId: ungrouped.id, dealId: null, dealCode: '未归组合同', otherCostAmount: '300.00' })],
      byCurrency: [expect.objectContaining({ currency: 'CNY', contractCount: 1, estimatedOtherCostAmount: '300.00' })],
      byCustomer: [expect.objectContaining({ customerGroupId: customerGroup.id, contractCount: 1, estimatedOtherCostAmount: '300.00' })],
    })
    const filteredByCustomer = await repository.reportingSummary(salesA, { customerGroupId: customerGroup.id })
    expect(filteredByCustomer.contractAnalysis.totalContractCount).toBe(1)
    const filteredByTradeType = await repository.reportingSummary(salesA, { tradeType: '进口' })
    expect(filteredByTradeType.contractAnalysis.totalContractCount).toBe(0)
  })
})
