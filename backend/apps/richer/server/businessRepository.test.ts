import { describe, expect, it } from 'vitest'

import { MemoryRicherBusinessRepository } from './businessRepository.js'
import type { RicherActor } from './domain.js'

const admin: RicherActor = { authUserId: 'admin', username: 'admin', displayName: '管理员', role: 'admin', isPlatformAdmin: true }
const salesA: RicherActor = { authUserId: 'sales-a', username: 'a', displayName: 'A', role: 'sales', isPlatformAdmin: false }
const salesB: RicherActor = { authUserId: 'sales-b', username: 'b', displayName: 'B', role: 'sales', isPlatformAdmin: false }

async function fixture(committedQuantity = '3.000', directCost = '0.01') {
  const repository = new MemoryRicherBusinessRepository()
  const supplier = await repository.createParty({ name: '上游', roles: ['supplier'] }, admin)
  const customer = await repository.createParty({ name: '下游', roles: ['customer'] }, admin)
  const customerTitle = await repository.createCustomerTitle({ customerPartyId: customer.id, name: '下游上海抬头', taxId: '91310000CUSTOMER' }, admin)
  const carrier = await repository.createParty({ name: '承运商', roles: ['carrier'] }, admin)
  const category = await repository.createCategory('品类', admin)
  const ownEntity = await repository.createOwnEntity({ name: '集团一号公司', shortName: '一号公司', taxId: '91310000TEST' }, admin)
  const product = await repository.createProduct({ code: 'TEST-PRODUCT', name: '测试品名', categoryId: category.id, unit: '吨' }, admin)
  const createDeal = (code: string, ownerAuthUserId: string, currency: 'CNY' | 'USD' = 'CNY') => repository.createDeal({ code, productId: product.id, customerPartyId: customer.id, currency, ownerAuthUserId, committedQuantity, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered', directCosts: [{ label: '直接费用', amount: directCost }] } }, admin)
  const createEffectiveContract = async (dealId: string, number: string, direction: 'purchase' | 'sale' = 'sale') => {
    const contract = await repository.createLegalContract({ dealId, direction, contractNumber: number, effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }, admin)
    await repository.insertDocument({ fileName: `${number}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: number, storageKey: `contract-${contract.id}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: admin.authUserId, documentKind: 'main_contract' }, admin)
    await repository.activateLegalContract(contract.id, admin); return contract
  }
  return { repository, supplier, customer, customerTitle, carrier, ownEntity, product, createDeal, createEffectiveContract }
}

describe('Richer business invariants', () => {
  it('requires an active product and derives the deal category from product master data', async () => {
    const { repository, product, createDeal } = await fixture()
    await expect(createDeal('PRODUCT-LINK', salesA.authUserId)).resolves.toMatchObject({ productId: product.id, productName: '测试品名', category: '品类' })
    await repository.updateProduct(product.id, { code: product.code, name: product.name, categoryId: product.categoryId, unit: product.unit, status: 'inactive' }, admin)
    await expect(createDeal('INACTIVE-PRODUCT', salesA.authUserId)).rejects.toMatchObject({ status: 400, message: '请选择启用的品名' })
  })

  it('deletes only an owner-visible empty business and preserves linked business evidence', async () => {
    const { repository, supplier, customer, ownEntity, product, createDeal } = await fixture()
    const empty = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)

    await expect(repository.deleteDeal(empty.id, salesB)).rejects.toMatchObject({ status: 404 })
    await expect(repository.deleteDeal(empty.id, salesA)).resolves.toBeUndefined()
    expect(await repository.getDeal(empty.id, admin)).toBeNull()
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'trade_deal.deleted', targetType: 'trade_deal', targetId: empty.id, actorAuthUserId: salesA.authUserId }))

    const withTerms = await createDeal('DELETE-TERMS', salesA.authUserId)
    await expect(repository.deleteDeal(withTerms.id, salesA)).rejects.toMatchObject({ status: 409, message: '业务已有合同、订单、对账或文件，不能删除' })

    const withContract = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    await repository.createLegalContract({ dealId: withContract.id, direction: 'purchase', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: 'PO-DELETE-BLOCKED', currency: 'CNY', quantity: '1.000', unitPrice: '1', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, salesA)
    await expect(repository.deleteDeal(withContract.id, salesA)).rejects.toMatchObject({ status: 409 })

    const withDocument = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    await repository.insertDocument({ fileName: 'deal.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'delete-deal-document', storageKey: 'delete-deal-document', linkedType: 'trade_deal', linkedId: withDocument.id, ownerAuthUserId: salesA.authUserId }, salesA)
    await expect(repository.deleteDeal(withDocument.id, salesA)).rejects.toMatchObject({ status: 409 })
  })

  it('locks the customer-derived identity, permits only safe active-business edits, and keeps sale contracts on that customer', async () => {
    const { repository, supplier, customer, customerTitle, ownEntity, product } = await fixture()
    const replacementCustomer = await repository.createParty({ name: '另一客户', roles: ['customer'] }, admin)
    const replacementProduct = await repository.createProduct({ code: 'REPLACEMENT', name: '替换品名', categoryId: product.categoryId, unit: '吨' }, admin)
    await expect(repository.createDeal({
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
    }, admin)).rejects.toMatchObject({ status: 400, message: '销售条款客户必须与业务客户一致' })
    const deal = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    await expect(repository.updateDeal(deal.id, { customerPartyId: replacementCustomer.id }, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.updateDeal(deal.id, { ownerAuthUserId: salesB.authUserId }, salesA)).rejects.toMatchObject({ status: 403 })
    await expect(repository.updateDeal(deal.id, { productId: replacementProduct.id }, salesA)).resolves.toMatchObject({ productId: replacementProduct.id, category: '品类' })
    const common = { dealId: deal.id, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '1.000', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', unitPrice: '2', priceBasis: 'delivered' as const }
    await expect(repository.createLegalContract({ ...common, direction: 'sale', partyId: replacementCustomer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-WRONG' }, salesA)).rejects.toMatchObject({ status: 400 })
    const sale = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-RIGHT' }, salesA)
    await expect(repository.reviseLegalContract(sale.id, { amendmentType: 'content_update', changeReason: '错误客户', contractNumber: sale.contractNumber, partyId: replacementCustomer.id }, salesA, { fileName: 'sale-v2.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'sale-v2', storageKey: 'sale-v2' })).rejects.toMatchObject({ status: 400 })
    await expect(repository.updateDeal(deal.id, { productId: product.id }, admin)).rejects.toMatchObject({ status: 409 })
    await expect(repository.updateDeal(deal.id, { ownerAuthUserId: salesB.authUserId }, admin)).resolves.toMatchObject({ ownerAuthUserId: salesB.authUserId })
    expect(supplier.id).toBeTruthy()
  })

  it('requires a controlled one-time customer binding before historical sales writes', async () => {
    const { repository, supplier, customer, customerTitle, ownEntity, product } = await fixture()
    const replacementCustomer = await repository.createParty({ name: '历史替代客户', roles: ['customer'] }, admin)
    const legacy = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    legacy.customerPartyId = null
    legacy.customerName = null
    const common = { dealId: legacy.id, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '1.000', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', unitPrice: '2', priceBasis: 'delivered' as const }
    await expect(repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-LEGACY' }, salesA)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户，才能新增销售合同' })
    await expect(repository.addDealTerms(legacy.id, { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' }, salesA)).rejects.toMatchObject({ status: 409 })
    await expect(repository.updateDeal(legacy.id, { customerPartyId: customer.id }, salesA)).rejects.toMatchObject({ status: 403 })
    await expect(repository.updateDeal(legacy.id, { customerPartyId: customer.id }, admin)).resolves.toMatchObject({ customerPartyId: customer.id, customerName: customer.name })
    await expect(repository.updateDeal(legacy.id, { customerPartyId: replacementCustomer.id }, admin)).rejects.toMatchObject({ status: 409 })

    const evidenced = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const sale = await repository.createLegalContract({ ...common, dealId: evidenced.id, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-EVIDENCED' }, salesA)
    evidenced.customerPartyId = null
    evidenced.customerName = null
    await expect(repository.reviseLegalContract(sale.id, { amendmentType: 'administrative', changeReason: '历史信息修正', contractNumber: sale.contractNumber }, salesA)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户，才能修订销售合同' })
    await expect(repository.updateDeal(evidenced.id, { customerPartyId: replacementCustomer.id }, admin)).rejects.toMatchObject({ status: 409, message: '所选客户与历史销售条款或合同不一致，不能补绑' })
    sale.revisions[0]!.partyId = replacementCustomer.id
    await expect(repository.updateDeal(evidenced.id, { customerPartyId: customer.id }, admin)).rejects.toMatchObject({ status: 409, message: '所选客户与历史销售条款或合同不一致，不能补绑' })
    sale.revisions[0]!.partyId = customer.id
    await expect(repository.updateDeal(evidenced.id, { customerPartyId: customer.id }, admin)).resolves.toMatchObject({ customerPartyId: customer.id })

    const atomic = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    atomic.customerPartyId = null
    atomic.customerName = null
    await expect(repository.updateDeal(atomic.id, { customerPartyId: customer.id, productId: 'missing-product' }, admin)).rejects.toMatchObject({ status: 400 })
    expect(atomic).toMatchObject({ customerPartyId: null, customerName: null, productId: product.id, ownerAuthUserId: salesA.authUserId })
  })

  it('blocks downstream sales activation, orders, and receivable settlement until a historical deal is bound', async () => {
    const { repository, customer, createDeal, createEffectiveContract } = await fixture()
    const mismatchCustomer = await repository.createParty({ name: '历史错绑客户', roles: ['customer'] }, admin)
    const deal = await createDeal('LEGACY-DOWNSTREAM', salesA.authUserId)
    const purchase = await createEffectiveContract(deal.id, 'PO-LEGACY-DOWNSTREAM', 'purchase')
    const sale = await createEffectiveContract(deal.id, 'SO-LEGACY-DOWNSTREAM')
    const draftSale = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', contractNumber: 'SO-LEGACY-DRAFT', effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }, admin)
    await repository.insertDocument({ fileName: 'SO-LEGACY-DRAFT.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'legacy-draft', storageKey: 'legacy-draft', linkedType: 'legal_contract', linkedId: draftSale.id, ownerAuthUserId: admin.authUserId, documentKind: 'main_contract' }, admin)
    deal.customerPartyId = null
    deal.customerName = null

    await expect(repository.activateLegalContract(draftSale.id, admin)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户，才能启用销售合同' })
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'legacy-unbound-order' }, salesA)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户，才能登记订单' })
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: sale.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)).rejects.toMatchObject({ status: 409, message: '历史业务必须先补绑客户，才能创建应收结算' })
    await expect(repository.updateDeal(deal.id, { customerPartyId: customer.id }, admin)).resolves.toMatchObject({ customerPartyId: customer.id })
    draftSale.partyId = mismatchCustomer.id
    await expect(repository.activateLegalContract(draftSale.id, admin)).rejects.toMatchObject({ status: 400, message: '销售合同客户必须与业务客户一致' })
    sale.partyId = mismatchCustomer.id
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'legacy-mismatch-order' }, salesA)).rejects.toMatchObject({ status: 400, message: '销售合同客户必须与业务客户一致' })
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: sale.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, admin)).rejects.toMatchObject({ status: 400, message: '销售合同客户必须与业务客户一致' })
  })

  it('filters reporting by bound customer, product, and execution calendar month without widening sales scope', async () => {
    const { repository, customer, product, createDeal } = await fixture('2.000', '0')
    const deal = await createDeal('FILTERS', salesA.authUserId)
    await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-01', quantity: '1', idempotencyKey: 'filter-august' }, salesA)
    await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-02', quantity: '1', idempotencyKey: 'filter-august-2' }, salesA)
    expect(await repository.reportingSummary(salesA, { customerPartyId: customer.id, productId: product.id, month: '2026-08' })).toMatchObject({ scope: 'owner', executionCount: 2, portfolio: [expect.objectContaining({ customerPartyId: customer.id, customerName: customer.name, productId: product.id, productName: product.name })] })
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

  it('keeps a new business as a header and owns commercial facts and direct costs on contracts', async () => {
    const { repository, supplier, customer, customerTitle, ownEntity, product } = await fixture()
    const deal = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    expect(deal).toMatchObject({ code: expect.stringMatching(/^\d{8}-XY-\d{3}$/), customerPartyId: customer.id, customerName: customer.name, committedQuantity: null, executionStartDate: null, executionEndDate: null, currency: null, currentTermsVersion: 0, terms: [] })
    const common = { ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '20.000', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }
    const purchase = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-NEW', unitPrice: '80', priceBasis: 'ex_works', directCosts: [{ label: '采购服务费', amount: '50.00' }], ...common }, salesA)
    expect(purchase).toMatchObject({ ownEntityId: ownEntity.id, partyId: supplier.id, quantity: '20.000', unitPrice: '80.000000', directCosts: [expect.objectContaining({ label: '采购服务费', amount: '50.00' })] })
    expect(deal.currentTermsVersion).toBe(0)
    const sale = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-NEW', unitPrice: '100', priceBasis: 'delivered', directCosts: [{ label: '销售服务费', amount: '30.00' }], ...common }, salesA)
    expect(sale.directCosts).toEqual([expect.objectContaining({ label: '销售服务费', amount: '30.00' })])
    expect(deal).toMatchObject({ committedQuantity: null, currency: null, currentTermsVersion: 0, terms: [] })
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-10', quantity: '5', idempotencyKey: 'draft-pair' }, salesA)).rejects.toMatchObject({ status: 409, message: '执行只能关联已生效且主件齐备的采购合同和销售合同' })
    for (const contract of [purchase, sale]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contract.id, storageKey: contract.id, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: admin.authUserId, documentKind: 'main_contract' }, admin)
      await repository.activateLegalContract(contract.id, admin)
    }
    const execution = await repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-10', quantity: '5', idempotencyKey: 'contract-pair' }, salesA)
    expect(execution).toMatchObject({ purchaseContractId: purchase.id, saleContractId: sale.id, purchaseContractRevisionId: purchase.revisions[0]!.id, saleContractRevisionId: sale.revisions[0]!.id, profitSnapshot: { allocatedDirectCostAmount: '20.00' } })
    expect(await repository.reportingSummary(salesA)).toMatchObject({ currency: 'CNY', executionCount: 1 })
    await expect(repository.reviseLegalContract(sale.id, { amendmentType: 'administrative', changeReason: '试图更改价格', contractNumber: sale.contractNumber, unitPrice: '120' }, salesA)).rejects.toMatchObject({ status: 400, message: '商业内容变更必须选择内容变更或续签，并上传新版合同主件' })
    await repository.reviseLegalContract(purchase.id, { amendmentType: 'administrative', changeReason: '仅补充内部备注', contractNumber: purchase.contractNumber }, salesA)
    await repository.reviseLegalContract(sale.id, { amendmentType: 'administrative', changeReason: '仅补充内部备注', contractNumber: sale.contractNumber }, salesA)
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-11', quantity: '16', idempotencyKey: 'revision-cap-bypass' }, salesA)).rejects.toMatchObject({ status: 409, message: '执行数量超过所选合同组合的剩余数量' })
    await repository.reviseLegalContract(sale.id, { amendmentType: 'termination', changeReason: '合同终止', contractNumber: sale.contractNumber }, salesA)
    await expect(repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-11', quantity: '1', idempotencyKey: 'terminated-pair' }, salesA)).rejects.toMatchObject({ status: 409 })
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
    const deal = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const common = { dealId: deal.id, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '10.000', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }
    const purchaseA = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-PAIR-A', unitPrice: '80', priceBasis: 'ex_works' }, salesA)
    const purchaseB = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-PAIR-B', unitPrice: '90', priceBasis: 'ex_works' }, salesA)
    const saleA = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-PAIR-A', unitPrice: '100', priceBasis: 'delivered' }, salesA)
    const saleB = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, customerTitleId: customerTitle.id, contractNumber: 'SO-PAIR-B', unitPrice: '110', priceBasis: 'delivered' }, salesA)
    for (const contract of [purchaseA, purchaseB, saleA, saleB]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contract.id, storageKey: contract.id, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: admin.authUserId, documentKind: 'main_contract' }, admin)
      await repository.activateLegalContract(contract.id, admin)
    }
    const executionA = await repository.createExecution({ dealId: deal.id, purchaseContractId: purchaseA.id, saleContractId: saleA.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: 'pair-a' }, salesA)
    const executionB = await repository.createExecution({ dealId: deal.id, purchaseContractId: purchaseB.id, saleContractId: saleB.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: 'pair-b' }, salesA)
    expect(executionA.profitSnapshot.revenueAmount).toBe('100.00'); expect(executionB.profitSnapshot.revenueAmount).toBe('110.00')
    const period = await repository.createSettlementPeriod({ dealId: deal.id, contractId: saleA.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-31' }, admin)
    await expect(repository.createSettlementPeriod({ dealId: deal.id, contractId: saleB.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-31' }, admin)).resolves.toMatchObject({ contractId: saleB.id })
    await repository.markSettlementUnderReview(period.id, admin)
    const confirmed = await repository.confirmSettlement(period.id, { idempotencyKey: 'pair-settlement' }, admin)
    expect(confirmed.revisions[0]!.lines).toEqual([expect.objectContaining({ executionId: executionA.id, confirmedAmount: '100.00' })])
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
    await repository.addDealTerms(deal.id, { taxBasis: current.taxBasis, purchasePartyId: current.purchasePartyId, salePartyId: current.salePartyId, purchaseUnitPrice: current.purchaseUnitPrice, saleUnitPrice: current.saleUnitPrice, purchaseTaxRate: '9', saleTaxRate: '13', purchasePriceBasis: current.purchasePriceBasis, salePriceBasis: current.salePriceBasis, directCosts: [{ label: 'v2', amount: '6.00' }] }, salesA)
    const second = await repository.createExecution({ dealId: deal.id, executionDate: '2026-08-02', quantity: '1', idempotencyKey: 'v2' }, salesA)
    expect(first.profitSnapshot.allocatedDirectCostAmount).toBe('1.00')
    expect(second.profitSnapshot.allocatedDirectCostAmount).toBe('2.00')
  })

  it('returns stable 400 errors for derived-profit and settlement-total numeric overflow', async () => {
    const { repository, customer, product, createDeal, createEffectiveContract } = await fixture('100000.000', '0'); const overflowDeal = await createDeal('OVERFLOW-PROFIT', salesA.authUserId)
    const terms = overflowDeal.terms[0]!; await repository.addDealTerms(overflowDeal.id, { taxBasis: terms.taxBasis, purchasePartyId: terms.purchasePartyId, salePartyId: terms.salePartyId, purchaseUnitPrice: '1', saleUnitPrice: '999999999999', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: terms.purchasePriceBasis, salePriceBasis: terms.salePriceBasis }, salesA)
    await expect(repository.createExecution({ dealId: overflowDeal.id, executionDate: '2026-08-01', quantity: '100000', idempotencyKey: 'overflow-profit' }, salesA)).rejects.toMatchObject({ status: 400 })

    const totalDeal = await repository.createDeal({ code: 'OVERFLOW-TOTAL', productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId, committedQuantity: '20000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: terms.taxBasis, purchasePartyId: terms.purchasePartyId, salePartyId: terms.salePartyId, purchaseUnitPrice: '1', saleUnitPrice: '600000000000', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: terms.purchasePriceBasis, salePriceBasis: terms.salePriceBasis } }, admin)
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
    await repository.updateParty(customer.id, { name: customer.name, roles: ['customer', 'supplier'], status: 'active', contactName: '新联系人', contactPhone: '13800000000' }, admin)
    expect(await repository.listParties(admin)).toContainEqual(expect.objectContaining({ id: customer.id, roles: ['customer', 'supplier'], contactName: '新联系人' }))
    await createDeal('PARTY-REF', salesA.authUserId)
    await expect(repository.updateParty(customer.id, { name: customer.name, roles: ['supplier'], status: 'active' }, admin)).rejects.toMatchObject({ status: 409 })
    await expect(repository.updateParty(customer.id, { name: customer.name, roles: ['customer', 'supplier'], status: 'inactive' }, admin)).rejects.toMatchObject({ status: 409 })
  })

  it('manages multiple titles under one customer and freezes the selected title on sale contracts', async () => {
    const { repository, customer, customerTitle, ownEntity, product } = await fixture()
    const second = await repository.createCustomerTitle({ customerPartyId: customer.id, name: '下游广州抬头', taxId: '91440000CUSTOMER' }, admin)
    expect(await repository.listCustomerTitles(admin, customer.id)).toEqual(expect.arrayContaining([expect.objectContaining({ id: customerTitle.id, customerPartyId: customer.id }), expect.objectContaining({ id: second.id, customerPartyId: customer.id })]))
    const otherCustomer = await repository.createParty({ name: '其他客户', roles: ['customer'] }, admin)
    const otherTitle = await repository.createCustomerTitle({ customerPartyId: otherCustomer.id, name: '其他客户抬头' }, admin)
    await expect(repository.updateParty(otherCustomer.id, { name: otherCustomer.name, roles: ['supplier'], status: 'active' }, admin)).rejects.toMatchObject({ status: 409, message: '已被业务引用的单位角色不能移除' })
    const deal = await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId }, admin)
    const common = { dealId: deal.id, direction: 'sale' as const, ownEntityId: ownEntity.id, partyId: customer.id, contractNumber: 'SO-TITLE', currency: 'CNY' as const, quantity: '1.000', unitPrice: '2', taxBasis: 'tax_inclusive' as const, taxRate: '13', priceBasis: 'delivered' as const, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }
    await expect(repository.createLegalContract(common, salesA)).rejects.toMatchObject({ status: 400, message: '请选择该客户名下的启用抬头' })
    await expect(repository.createLegalContract({ ...common, customerTitleId: otherTitle.id }, salesA)).rejects.toMatchObject({ status: 400, message: '请选择该客户名下的启用抬头' })
    const contract = await repository.createLegalContract({ ...common, customerTitleId: second.id }, salesA)
    expect(contract).toMatchObject({ partyId: customer.id, customerTitleId: second.id, revisions: [expect.objectContaining({ customerTitleId: second.id })] })
    await expect(repository.updateCustomerTitle(second.id, { customerPartyId: customer.id, name: '试图改写历史抬头', status: 'active' }, admin)).rejects.toMatchObject({ status: 409, message: '客户抬头已有合同引用，不能修改名称或税号；请新增抬头' })
    await repository.insertDocument({ fileName: 'title.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'title', storageKey: 'title', linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    await repository.activateLegalContract(contract.id, admin)
    await expect(repository.updateCustomerTitle(second.id, { customerPartyId: customer.id, name: second.name, status: 'inactive' }, admin)).rejects.toMatchObject({ status: 409, message: '客户抬头仍被生效合同使用，不能停用' })
    const dormant = await repository.createCustomerTitle({ customerPartyId: customer.id, name: '待停用抬头' }, admin)
    const dormantContract = await repository.createLegalContract({ ...common, contractNumber: 'SO-DORMANT-TITLE', customerTitleId: dormant.id }, salesA)
    await repository.insertDocument({ fileName: 'dormant.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'dormant', storageKey: 'dormant', linkedType: 'legal_contract', linkedId: dormantContract.id, ownerAuthUserId: salesA.authUserId, documentKind: 'main_contract' }, salesA)
    await repository.updateCustomerTitle(dormant.id, { customerPartyId: customer.id, name: dormant.name, status: 'inactive' }, admin)
    await expect(repository.activateLegalContract(dormantContract.id, admin)).rejects.toMatchObject({ status: 409, message: '销售合同的客户抬头已停用，不能启用合同' })
    await expect(repository.updateCustomerTitle(customerTitle.id, { customerPartyId: otherCustomer.id, name: customerTitle.name, status: 'active' }, admin)).rejects.toMatchObject({ status: 409, message: '客户抬头创建后不能改归属客户' })
  })

  it('keeps contract metadata and main-file revisions immutable and requires a main file before activation', async () => {
    const { repository, createDeal } = await fixture(); const deal = await createDeal('CONTRACT', salesA.authUserId)
    const contract = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', contractNumber: 'SO-1', signedDate: '2026-08-01', effectiveDate: '2026-08-02', expiryDate: '2027-08-01' }, salesA)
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
})
