import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import type { Server } from 'node:http'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import { createTestDeal } from '../tests/fixtures/memoryRepo/businessTestFactory.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { MemoryProfileRepository } from './profileRepository.js'
import type { ApiSettingsStore } from './apiSettings.js'

const httpServers = createTestServerRegistry()

const admin: RicherActor = { authUserId: 'admin-1', username: 'admin', displayName: '管理员', role: 'admin', isPlatformAdmin: true }
const finance: RicherActor = { authUserId: 'finance-1', username: 'finance', displayName: '财务', role: 'finance', isPlatformAdmin: false }
const sales: RicherActor = { authUserId: 'sales-1', username: 'sales', displayName: '业务员', role: 'sales', isPlatformAdmin: false }
const otherSales: RicherActor = { authUserId: 'sales-2', username: 'sales2', displayName: '其他业务员', role: 'sales', isPlatformAdmin: false }

describe('Richer first vertical business slice', () => {
  const routeTestNow = new Date('2026-09-15T04:00:00.000Z')
  let repository: MemoryRicherBusinessRepository
  let storage: MemoryDocumentStorage
  let profiles: MemoryProfileRepository
  let productId: string
  let ownEntityId: string
  let appServers = new Map<string, Server>()
  let apiSettingsStoreIds = new WeakMap<object, number>()
  let nextApiSettingsStoreId = 0

  const appKey = (actor: RicherActor, apiSettingsStore?: ApiSettingsStore) => {
    let settingsKey = 'settings:none'
    if (apiSettingsStore) {
      let settingsId = apiSettingsStoreIds.get(apiSettingsStore)
      if (settingsId === undefined) {
        settingsId = nextApiSettingsStoreId += 1
        apiSettingsStoreIds.set(apiSettingsStore, settingsId)
      }
      settingsKey = `settings:${settingsId}`
    }
    return `${JSON.stringify(actor)}:${settingsKey}`
  }

  const closeServer = async (server: Server) => {
    if (!server.listening) return
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (!error || error.code === 'ERR_SERVER_NOT_RUNNING') {
          resolve()
          return
        }
        reject(error)
      })
    })
  }

  const startAppFor = async (actor: RicherActor, apiSettingsStore?: ApiSettingsStore) => {
    const key = appKey(actor, apiSettingsStore)
    const existing = appServers.get(key)
    if (existing) return existing
    const server = createApp({ profileRepository: profiles, businessRepository: repository, documentStorage: storage, apiSettingsStore, auth: { authOverride: actor } }).listen(0, '127.0.0.1')
    appServers.set(key, server)
    try {
      await new Promise<void>((resolve, reject) => {
        const onListening = () => { server.off('error', onError); resolve() }
        const onError = (error: Error) => { server.off('listening', onListening); reject(error) }
        server.once('listening', onListening)
        server.once('error', onError)
      })
      return server
    } catch (error) {
      appServers.delete(key)
      await closeServer(server)
      throw error
    }
  }
  const appFor = (actor: RicherActor, apiSettingsStore?: ApiSettingsStore) => {
    const server = appServers.get(appKey(actor, apiSettingsStore))
    if (!server) throw new Error('Test server must be started before making requests')
    return server
  }

  beforeEach(async () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(routeTestNow); appServers = new Map(); apiSettingsStoreIds = new WeakMap(); nextApiSettingsStoreId = 0; repository = new MemoryRicherBusinessRepository(); storage = new MemoryDocumentStorage(); profiles = new MemoryProfileRepository(); await profiles.provision({ authUserId: sales.authUserId, displayName: sales.displayName, defaultRole: 'sales', targetIsPlatformAdmin: false, actor: admin }); const category = await repository.createCategory('工业原料', admin); productId = (await repository.createProduct({ name: '标准原料', categoryId: category.id }, admin)).id; ownEntityId = (await repository.createOwnEntity({ name: '集团交易主体', taxId: 'ENTITY-1' }, admin)).id; repository.audit.length = 0; await Promise.all([startAppFor(admin), startAppFor(finance), startAppFor(sales), startAppFor(otherSales)]) })
  afterEach(async () => {
    try {
      const servers = [...appServers.values()]
      appServers.clear()
      const results = await Promise.allSettled([httpServers.closeAll(), ...servers.map(closeServer)])
      const errors = results.filter(result => result.status === 'rejected').map(result => result.reason)
      if (errors.length) throw new AggregateError(errors, 'Failed to close Richer business test servers')
    } finally { vi.useRealTimers() }
  })

  async function createDeal(includeLegacyFields = false) {
    const app = appFor(admin)
    const supplier = await repository.createParty({ name: '上游公司', taxId: 'SUP-1', roles: ['supplier'] }, admin)
    const customerGroup = await repository.createCustomerGroup({ name: '下游集团' }, admin)
    const businessPortfolio = (await request(app).post('/api/business-portfolios').send({ customerGroupId: customerGroup.id, name: '常规业务组' }).expect(201)).body.businessPortfolio
    const customer = await repository.createParty({ name: '下游公司', taxId: 'CUS-1', customerGroupId: customerGroup.id, roles: ['customer'] }, admin)
    const carrier = await repository.createParty({ name: '物流公司', taxId: 'CAR-1', roles: ['carrier'] }, admin)
    const deal = (await request(app).post('/api/trade-deals').send({ productId, businessPortfolioId: businessPortfolio.id, customerGroupId: customerGroup.id, ownerAuthUserId: sales.authUserId, ...(includeLegacyFields ? { currency: 'CNY', committedQuantity: '100.000', executionStartDate: '2026-08-01', executionEndDate: '2026-09-30', terms: { taxBasis: 'tax_inclusive' } } : {}) }).expect(201)).body.tradeDeal
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId, currency: 'CNY', quantity: '100.000', quantityUnit: '吨', taxBasis: 'tax_inclusive', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-09-30' }
    const purchaseContract = (await request(appFor(sales)).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-BASE', unitPrice: '80', taxRate: '9', priceBasis: 'ex_works' }).expect(201)).body.legalContract
    const saleContract = (await request(appFor(sales)).post('/api/legal-contracts').send({ ...common, direction: 'sale', partyId: customer.id, contractNumber: 'SO-BASE', pricingMode: 'total_amount', totalAmount: '10000', taxRate: '13', priceBasis: 'delivered' }).expect(201)).body.legalContract
    expect(saleContract).toMatchObject({ quantityUnit: '吨', pricingMode: 'total_amount', unitPrice: null, totalAmount: '10000.00' })
    for (const contract of [purchaseContract, saleContract]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: contract.id, storageKey: contract.id, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: sales.authUserId, documentKind: 'main_contract' }, sales)
      await repository.activateLegalContract(contract.id, admin)
    }
    const contractLink = (await request(appFor(sales)).post('/api/contract-links').send({ purchaseContractId: purchaseContract.id, saleContractId: saleContract.id }).expect(201)).body.contractLink
    expect((await request(appFor(sales)).get('/api/contract-links').expect(200)).body.contractLinks).toContainEqual(expect.objectContaining({ id: contractLink.id, dealId: deal.id, purchaseContractId: purchaseContract.id, saleContractId: saleContract.id }))
    const projected = (await request(app).get(`/api/trade-deals/${deal.id}`).expect(200)).body.tradeDeal
    expect(projected.contractClosureStatus).toEqual({
      directions: {
        purchase: { status: 'currently_usable', contractCount: 1, currentlyUsableCount: 1 },
        sale: { status: 'currently_usable', contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'linked_currently_executable',
      confirmedLinkCount: 1,
      executableLinkCount: 1,
      reasonCodes: [],
    })
    return { deal: projected, customerGroup, businessPortfolio, carrier, supplier, customer, common, executionPair: { purchaseContractId: purchaseContract.id, saleContractId: saleContract.id }, purchaseContract, saleContract, contractLink }
  }

  it('creates a Party → Deal → Execution → explainable Profit Snapshot workflow', async () => {
    const { deal, executionPair, purchaseContract } = await createDeal(true)
    expect(deal).toMatchObject({ committedQuantity: null, executionStartDate: null, executionEndDate: null, currency: null, currentTermsVersion: 0, terms: [] })
    await request(appFor(sales)).post(`/api/trade-deals/${deal.id}/terms`).send({}).expect(404)
    const executionResponse = await request(appFor(sales)).post('/api/executions').set('Idempotency-Key', 'exec-1').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '25', reference: 'DEL-1' }).expect(201)
    expect(executionResponse.body.execution.profitSnapshot).toMatchObject({ revenueAmount: '2500.00', purchaseCostAmount: '2000.00', allocatedDirectCostAmount: '0.00', contributionMarginAmount: '500.00' })
    const orderFile = (await request(appFor(sales)).post('/api/documents').send({ fileName: 'DEL-1.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-order').toString('base64'), linkedType: 'execution', linkedId: executionResponse.body.execution.id, documentKind: 'order' }).expect(201)).body.document
    expect(orderFile).toMatchObject({ linkedType: 'execution', linkedId: executionResponse.body.execution.id, documentKind: 'order' })
    await request(appFor(sales)).post('/api/documents').send({ fileName: 'wrong-order.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-order').toString('base64'), linkedType: 'legal_contract', linkedId: executionPair.purchaseContractId, documentKind: 'order' }).expect(400, { message: '订单文件必须关联订单执行记录' })
    const replay = await request(appFor(sales)).post('/api/executions').set('Idempotency-Key', 'exec-1').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '25', reference: 'DEL-1' }).expect(201)
    expect(replay.body.execution.id).toBe(executionResponse.body.execution.id)
    await request(appFor(sales)).delete(`/api/legal-contracts/${purchaseContract.id}`).expect(409, { message: '合同已有订单、对账、其他成本或其他财务证据，不能删除；请改用归档' })
    await request(appFor(sales)).post('/api/executions').set('Idempotency-Key', 'exec-1').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '99' }).expect(409)
    await request(appFor(sales)).post('/api/executions').set('Idempotency-Key', 'exec-over').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-06', quantity: '80' }).expect(409, { message: '执行数量超过采购合同的剩余数量' })
  })

  it('scopes, validates, and guards removal of back-to-back contract relationships', async () => {
    const { deal, executionPair, purchaseContract, contractLink } = await createDeal()
    expect((await request(appFor(otherSales)).get('/api/contract-links').expect(200)).body.contractLinks).toEqual([])
    await request(appFor(otherSales)).post('/api/contract-links').send(executionPair).expect(404)
    await request(appFor(otherSales)).delete(`/api/contract-links/${contractLink.id}`).expect(404)
    await request(appFor(sales)).post('/api/contract-links').send({ purchaseContractId: purchaseContract.id, saleContractId: purchaseContract.id }).expect(400)
    await request(appFor(sales)).delete(`/api/contract-links/${contractLink.id}`).expect(204)
    const recreated = (await request(appFor(sales)).post('/api/contract-links').send(executionPair).expect(201)).body.contractLink
    await request(appFor(sales)).post('/api/executions').set('Idempotency-Key', 'linked-removal-guard').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '1' }).expect(201)
    await request(appFor(sales)).delete(`/api/contract-links/${recreated.id}`).expect(409, { message: '该背靠背关系已有订单执行记录，不能解除' })
  })

  it('keeps other costs on the back-to-back relationship and reconciles evidence append-only', async () => {
    const { contractLink, purchaseContract } = await createDeal()
    const app = appFor(sales)
    const estimate = (await request(app).post(`/api/contract-links/${contractLink.id}/other-costs`).set('Idempotency-Key', 'route-cost-estimate').send({ costType: 'freight', label: '8 月干线运费', currency: 'CNY', entryType: 'estimate', amount: '28000', occurredOn: '2026-08-05', periodStart: '2026-08-01', periodEnd: '2026-08-31', expectedPaymentDate: '2026-09-10' }).expect(201)).body.otherCost
    expect(estimate).toMatchObject({ contractLinkId: contractLink.id, status: 'estimated', estimatedAmount: '28000.00', effectiveAmount: '28000.00' })
    await request(app).delete(`/api/legal-contracts/${purchaseContract.id}`).expect(409, { message: '合同已有订单、对账、其他成本或其他财务证据，不能删除；请改用归档' })
    expect((await request(appFor(otherSales)).get('/api/other-costs').expect(200)).body.otherCosts).toEqual([])
    const source = Buffer.from('%PDF-freight-statement').toString('base64')
    const reconciled = (await request(app).post(`/api/other-costs/${estimate.id}/reconcile`).set('Idempotency-Key', 'route-cost-actual').send({ actualAmount: '26480', occurredOn: '2026-09-02', fileName: '运费对账单.pdf', mimeType: 'application/pdf', base64: source }).expect(200)).body.otherCost
    expect(reconciled).toMatchObject({ status: 'reconciled', estimatedAmount: '28000.00', actualAmount: '26480.00', offsetAmount: '28000.00', effectiveAmount: '26480.00' })
    expect(reconciled.entries.map((entry: { entryType: string }) => entry.entryType)).toEqual(['estimate', 'actual', 'offset'])
    const storedFileCount = storage.files.size
    const replayed = (await request(app).post(`/api/other-costs/${estimate.id}/reconcile`).set('Idempotency-Key', 'route-cost-actual').send({ actualAmount: '26480', occurredOn: '2026-09-02', fileName: '运费对账单.pdf', mimeType: 'application/pdf', base64: source }).expect(200)).body.otherCost
    expect(replayed.id).toBe(reconciled.id)
    expect(storage.files.size).toBe(storedFileCount)
    const directActualPayload = { costType: 'insurance', label: '实际保险费', currency: 'CNY', entryType: 'actual', amount: '800', occurredOn: '2026-09-03', fileName: '保险费凭证.pdf', mimeType: 'application/pdf', base64: source }
    const directActual = (await request(app).post(`/api/contract-links/${contractLink.id}/other-costs`).set('Idempotency-Key', 'route-cost-direct-actual').send(directActualPayload).expect(201)).body.otherCost
    expect(directActual).toMatchObject({ status: 'actual', actualAmount: '800.00', effectiveAmount: '800.00' })
    const actualFileCount = storage.files.size
    const directActualReplay = (await request(app).post(`/api/contract-links/${contractLink.id}/other-costs`).set('Idempotency-Key', 'route-cost-direct-actual').send(directActualPayload).expect(201)).body.otherCost
    expect(directActualReplay.id).toBe(directActual.id)
    expect(storage.files.size).toBe(actualFileCount)
    await request(app).delete(`/api/contract-links/${contractLink.id}`).expect(409, { message: '该背靠背关系已有其他成本记录，不能解除' })
  })

  it('rejects back-to-back relationship writes after the business is archived', async () => {
    const { deal, executionPair, contractLink, purchaseContract } = await createDeal()
    await request(appFor(sales)).post(`/api/trade-deals/${deal.id}/archive`).expect(200)
    await request(appFor(sales)).post('/api/contract-links').send(executionPair).expect(409, { message: '已归档业务不能维护背靠背关系' })
    await request(appFor(sales)).delete(`/api/contract-links/${contractLink.id}`).expect(409, { message: '已归档业务不能维护背靠背关系' })
    await request(appFor(sales)).delete(`/api/legal-contracts/${purchaseContract.id}`).expect(409, { message: '已归档业务中的合同不能删除；请先恢复业务' })
  })

  it('allocates freight exactly by quantity and creates a new immutable profit evidence revision', async () => {
    const { deal, carrier, executionPair } = await createDeal(); const app = appFor(sales)
    const first = (await request(app).post('/api/executions').set('Idempotency-Key', 'exec-a').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '1' }).expect(201)).body.execution
    const second = (await request(app).post('/api/executions').set('Idempotency-Key', 'exec-b').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-06', quantity: '2' }).expect(201)).body.execution
    const freight = (await request(app).post('/api/freight-orders').set('Idempotency-Key', 'freight-a').send({ carrierPartyId: carrier.id, reference: 'FR-1', amount: '100.00', executionIds: [first.id, second.id] }).expect(201)).body.freightOrder
    expect(Object.fromEntries(freight.allocations.map((row: { executionId: string; amount: string }) => [row.executionId, row.amount]))).toEqual({ [first.id]: '33.33', [second.id]: '66.67' })
    const executions = (await request(app).get('/api/executions').expect(200)).body.executions
    expect(executions.find((row: { id: string }) => row.id === first.id).profitSnapshot).toMatchObject({ revision: 2, freightCostAmount: '33.33' })
  })

  it('enforces owner-only sales scope and blocks IDOR reads and writes', async () => {
    const { deal, executionPair } = await createDeal()
    await request(appFor(otherSales)).get(`/api/trade-deals/${deal.id}`).expect(404)
    await request(appFor(otherSales)).post('/api/executions').set('Idempotency-Key', 'idor').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '1' }).expect(404)
    expect((await request(appFor(otherSales)).get('/api/trade-deals').expect(200)).body.tradeDeals).toEqual([])
    const financeDeals = (await request(appFor(finance)).get('/api/trade-deals').expect(200)).body.tradeDeals
    expect(financeDeals).toHaveLength(1)
    expect(financeDeals[0].contractClosureStatus).toMatchObject({ confirmedLinkCount: 1, executableLinkCount: 1 })
  })

  it('manages business portfolios without widening sales deal scope or moving evidence across customer groups', async () => {
    const { deal, customerGroup, businessPortfolio } = await createDeal()
    const salesBootstrap = await request(appFor(sales)).get('/api/bootstrap').expect(200)
    expect(salesBootstrap.body.capabilities).toMatchObject({ createBusinessPortfolios: true, manageBusinessPortfolios: false })
    expect(salesBootstrap.body.businessPortfolios).toContainEqual(expect.objectContaining({ id: businessPortfolio.id, customerGroupId: customerGroup.id, dealCount: 1, activeDealCount: 1 }))
    expect((await request(appFor(otherSales)).get('/api/business-portfolios').expect(200)).body.businessPortfolios).toEqual([])

    const second = (await request(appFor(sales)).post('/api/business-portfolios').send({ customerGroupId: customerGroup.id, name: '同集团第二业务组' }).expect(201)).body.businessPortfolio
    expect((await request(appFor(sales)).get('/api/business-portfolios').expect(200)).body.businessPortfolios).toContainEqual(expect.objectContaining({ id: second.id, dealCount: 0, activeDealCount: 0 }))
    expect((await request(appFor(otherSales)).get('/api/business-portfolios').expect(200)).body.businessPortfolios).toEqual([])
    const noPermissionSales: RicherActor = { ...sales, permissionKeys: [] }
    const masterDataOnlyFinance: RicherActor = { ...finance, permissionKeys: ['master_data.manage'] }
    await Promise.all([startAppFor(noPermissionSales), startAppFor(masterDataOnlyFinance)])
    await request(appFor(noPermissionSales)).post('/api/business-portfolios').send({ customerGroupId: customerGroup.id, name: '无权限业务组' }).expect(403, { message: '没有 Richer 业务维护权限' })
    await request(appFor(sales)).patch(`/api/business-portfolios/${second.id}`).send({ name: '销售越权改名', status: 'active' }).expect(403, { message: '只有 Richer 管理员或财务可以管理业务组' })
    await request(appFor(masterDataOnlyFinance)).patch(`/api/business-portfolios/${second.id}`).send({ name: '财务无业务权限改名', status: 'active' }).expect(403, { message: '没有 Richer 业务维护权限' })
    await request(appFor(sales)).delete(`/api/business-portfolios/${second.id}`).expect(403, { message: '只有 Richer 管理员或财务可以管理业务组' })
    await request(appFor(masterDataOnlyFinance)).delete(`/api/business-portfolios/${second.id}`).expect(403, { message: '没有 Richer 业务维护权限' })
    await request(appFor(otherSales)).patch(`/api/trade-deals/${deal.id}`).send({ businessPortfolioId: second.id }).expect(404)
    const moved = await request(appFor(sales)).patch(`/api/trade-deals/${deal.id}`).send({ businessPortfolioId: second.id }).expect(200)
    expect(moved.body.tradeDeal).toMatchObject({ id: deal.id, customerGroupId: customerGroup.id, businessPortfolioId: second.id, businessPortfolioName: second.name, status: 'active' })

    const archived = await request(appFor(finance)).patch(`/api/business-portfolios/${businessPortfolio.id}`).send({ name: '常规业务组（归档）', status: 'archived' }).expect(200)
    expect(archived.body.businessPortfolio).toMatchObject({ id: businessPortfolio.id, status: 'archived', dealCount: 0 })
    await request(appFor(admin)).post('/api/trade-deals').send({ productId, businessPortfolioId: businessPortfolio.id, ownerAuthUserId: sales.authUserId }).expect(400, { message: '请选择启用的业务组' })
    await request(appFor(sales)).patch(`/api/trade-deals/${deal.id}`).send({ businessPortfolioId: businessPortfolio.id }).expect(409, { message: '归档业务组不能接收业务' })

    const otherGroup = await repository.createCustomerGroup({ name: '跨集团测试' }, admin)
    const otherPortfolio = (await request(appFor(admin)).post('/api/business-portfolios').send({ customerGroupId: otherGroup.id, name: '同集团第二业务组' }).expect(201)).body.businessPortfolio
    await request(appFor(sales)).patch(`/api/trade-deals/${deal.id}`).send({ businessPortfolioId: otherPortfolio.id }).expect(409, { message: '业务只能移动到同一客户集团的业务组' })
    await request(appFor(admin)).post('/api/business-portfolios').send({ customerGroupId: customerGroup.id, name: second.name }).expect(409, { message: '该客户集团下业务组名称已存在' })
    await request(appFor(finance)).patch(`/api/customer-groups/${otherGroup.id}/business-settings`).send({ status: 'inactive' }).expect(409, { message: '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用' })
    await request(appFor(finance)).patch(`/api/business-portfolios/${otherPortfolio.id}`).send({ name: otherPortfolio.name, status: 'archived' }).expect(200)
    await request(appFor(finance)).patch(`/api/customer-groups/${otherGroup.id}/business-settings`).send({ status: 'inactive' }).expect(200)
    await request(appFor(finance)).patch(`/api/business-portfolios/${otherPortfolio.id}`).send({ name: otherPortfolio.name, status: 'active' }).expect(409, { message: '停用客户集团下的业务组不能启用' })
    await request(appFor(finance)).delete(`/api/business-portfolios/${second.id}`).expect(409, { message: '业务组已有业务引用，不能删除' })
    const emptyPortfolio = (await request(appFor(admin)).post('/api/business-portfolios').send({ customerGroupId: customerGroup.id, name: '可删除空业务组' }).expect(201)).body.businessPortfolio
    await request(appFor(finance)).delete(`/api/business-portfolios/${emptyPortfolio.id}`).expect(204)
    expect((await request(appFor(admin)).get('/api/business-portfolios').expect(200)).body.businessPortfolios).not.toContainEqual(expect.objectContaining({ id: emptyPortfolio.id }))
    expect(repository.audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'business_portfolio.created', targetType: 'business_portfolio', targetId: second.id }),
      expect.objectContaining({ action: 'business_portfolio.updated', targetType: 'business_portfolio', targetId: businessPortfolio.id }),
      expect.objectContaining({ action: 'business_portfolio.deleted', targetType: 'business_portfolio', targetId: emptyPortfolio.id }),
      expect.objectContaining({ action: 'trade_deal.updated', targetType: 'trade_deal', targetId: deal.id }),
    ]))
  })

  it('blocks order and receivable routes while a historical business has no bound customer', async () => {
    const { deal, executionPair, saleContract } = await createDeal()
    const storedDeal = repository.deals.get(deal.id)!
    storedDeal.customerGroupId = null
    storedDeal.customerGroupName = null
    storedDeal.businessPortfolioId = null
    storedDeal.businessPortfolioName = null
    await request(appFor(sales)).post('/api/executions').set('Idempotency-Key', 'route-unbound-order').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '1' }).expect(409, { message: '历史业务必须先补绑客户集团，才能登记订单' })
    await request(appFor(finance)).post('/api/settlement-periods').send({ dealId: deal.id, contractId: saleContract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }).expect(409, { message: '历史业务必须先补绑客户集团，才能创建应收结算' })
  })

  it('allows cross-group sales contracts while guarding business group changes', async () => {
    const { deal, customer, common, businessPortfolio } = await createDeal()
    const otherGroup = await repository.createCustomerGroup({ name: '其他集团' }, admin)
    const otherCustomer = await repository.createParty({ name: '其他客户', customerGroupId: otherGroup.id, roles: ['customer'] }, admin)
    await request(appFor(sales)).patch(`/api/trade-deals/${deal.id}`).send({ customerGroupId: otherGroup.id }).expect(400)
    await request(appFor(sales)).patch(`/api/trade-deals/${deal.id}`).send({ ownerAuthUserId: otherSales.authUserId }).expect(403)
    await request(appFor(sales)).post('/api/legal-contracts').send({ ...common, direction: 'sale', partyId: otherCustomer.id, contractNumber: 'SO-OTHER-GROUP', unitPrice: '100', taxRate: '13', priceBasis: 'delivered' }).expect(201)
    const salesContract = (await request(appFor(sales)).post('/api/legal-contracts').send({ ...common, direction: 'sale', partyId: customer.id, contractNumber: 'SO-EDIT', unitPrice: '100', taxRate: '13', priceBasis: 'delivered' }).expect(201)).body.legalContract
    await request(appFor(sales)).post(`/api/legal-contracts/${salesContract.id}/revisions`).send({ amendmentType: 'content_update', changeReason: '更正签约主体', contractNumber: salesContract.contractNumber, partyId: otherCustomer.id, fileName: 'wrong-customer.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-revision').toString('base64') }).expect(201)
    await request(appFor(finance)).patch(`/api/trade-deals/${deal.id}`).send({ ownerAuthUserId: otherSales.authUserId }).expect(400)
    await profiles.provision({ authUserId: otherSales.authUserId, displayName: otherSales.displayName, defaultRole: 'sales', targetIsPlatformAdmin: false, actor: admin })
    const reassigned = await request(appFor(finance)).patch(`/api/trade-deals/${deal.id}`).send({ ownerAuthUserId: otherSales.authUserId }).expect(200)
    expect(reassigned.body.tradeDeal).toMatchObject({ ownerAuthUserId: otherSales.authUserId })

    const legacy = await createTestDeal(repository, { productId, customerPartyId: customer.id, ownerAuthUserId: sales.authUserId }, admin)
    legacy.customerGroupId = null
    legacy.customerGroupName = null
    legacy.businessPortfolioId = null
    legacy.businessPortfolioName = null
    await request(appFor(sales)).post('/api/legal-contracts').send({ ...common, dealId: legacy.id, direction: 'sale', partyId: customer.id, contractNumber: 'SO-UNBOUND', unitPrice: '100', taxRate: '13', priceBasis: 'delivered' }).expect(409, { message: '历史业务必须先补绑客户集团，才能新增销售合同' })
    await request(appFor(sales)).patch(`/api/trade-deals/${legacy.id}`).send({ businessPortfolioId: businessPortfolio.id }).expect(403)
    const bound = await request(appFor(finance)).patch(`/api/trade-deals/${legacy.id}`).send({ businessPortfolioId: businessPortfolio.id }).expect(200)
    expect(bound.body.tradeDeal).toMatchObject({ customerGroupId: customer.customerGroupId, businessPortfolioId: businessPortfolio.id })
  })

  it('deletes an empty owner-visible business and rejects deletion after evidence exists', async () => {
    const customer = await repository.createParty({ name: '待删除客户', roles: ['customer'] }, admin)
    const empty = await createTestDeal(repository, { productId, customerPartyId: customer.id, ownerAuthUserId: sales.authUserId }, admin)

    await request(appFor(otherSales)).delete(`/api/trade-deals/${empty.id}`).expect(404)
    await request(appFor(sales)).delete(`/api/trade-deals/${empty.id}`).expect(204)
    await request(appFor(admin)).get(`/api/trade-deals/${empty.id}`).expect(404)

    const { deal } = await createDeal()
    await request(appFor(sales)).delete(`/api/trade-deals/${deal.id}`).expect(409, { message: '业务已有合同、订单、费用、对账、核实利润或文件，不能删除' })
  })

  it('archives an owner-visible business and exposes the closed state', async () => {
    const customer = await repository.createParty({ name: '待归档客户', roles: ['customer'] }, admin)
    const active = await createTestDeal(repository, { productId, customerPartyId: customer.id, ownerAuthUserId: sales.authUserId }, admin)

    await request(appFor(otherSales)).post(`/api/trade-deals/${active.id}/archive`).expect(404)
    const archived = await request(appFor(sales)).post(`/api/trade-deals/${active.id}/archive`).expect(200)
    expect(archived.body.tradeDeal).toMatchObject({ id: active.id, status: 'closed' })
    await request(appFor(sales)).post(`/api/trade-deals/${active.id}/archive`).expect(409, { message: '只有进行中的业务可以归档' })
    await request(appFor(sales)).delete(`/api/trade-deals/${active.id}`).expect(409, { message: '只有进行中的空业务可以删除' })
  })

  it('deletes an owner-visible draft contract and removes its uploaded files', async () => {
    const { deal, supplier, purchaseContract, saleContract, contractLink } = await createDeal()
    const formalUpload = (await request(appFor(sales)).post('/api/documents').send({ fileName: 'formal-supporting.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-formal-supporting').toString('base64'), linkedType: 'legal_contract', linkedId: purchaseContract.id, documentKind: 'supporting' }).expect(201)).body.document
    expect(storage.files.has(formalUpload.storageKey)).toBe(true)
    await request(appFor(sales)).delete(`/api/legal-contracts/${purchaseContract.id}`).expect(204)
    expect(storage.files.has(formalUpload.storageKey)).toBe(false)
    expect((await request(appFor(admin)).get('/api/legal-contracts').expect(200)).body.legalContracts).toContainEqual(expect.objectContaining({ id: saleContract.id }))
    expect((await request(appFor(admin)).get('/api/contract-links').expect(200)).body.contractLinks).not.toContainEqual(expect.objectContaining({ id: contractLink.id }))
    const draft = (await request(appFor(sales)).post('/api/legal-contracts').send({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId, partyId: supplier.id, contractNumber: 'PO-DRAFT-DELETE' }).expect(201)).body.legalContract
    const uploaded = (await request(appFor(sales)).post('/api/documents').send({ fileName: 'draft.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-draft').toString('base64'), linkedType: 'legal_contract', linkedId: draft.id, documentKind: 'main_contract' }).expect(201)).body.document
    expect(storage.files.has(uploaded.storageKey)).toBe(true)

    await request(appFor(otherSales)).delete(`/api/legal-contracts/${draft.id}`).expect(404)
    await request(appFor(sales)).delete(`/api/legal-contracts/${draft.id}`).expect(204)
    expect(storage.files.has(uploaded.storageKey)).toBe(false)
    expect((await request(appFor(admin)).get('/api/legal-contracts').expect(200)).body.legalContracts).not.toContainEqual(expect.objectContaining({ id: draft.id }))
  })

  it('exposes audit only to administrators', async () => {
    const adminResponse = await request(appFor(admin)).get('/api/audit').expect(200)
    expect(adminResponse.body.auditEvents).toEqual([])
    await request(appFor(finance)).get('/api/audit').expect(403)
    await request(appFor(sales)).get('/api/audit').expect(403)
  })

  it('enforces user function permissions on the server without widening role-fixed data scope', async () => {
    const dealOnlySales: RicherActor = {
      ...sales,
      permissionKeys: ['deals.manage'],
    }
    await startAppFor(dealOnlySales)
    const bootstrap = await request(appFor(dealOnlySales)).get('/api/bootstrap').expect(200)
    expect(bootstrap.body.capabilities).toMatchObject({
      createDeals: true,
      createParties: false,
      manageContracts: false,
      settle: false,
      globalReporting: false,
      viewAudit: false,
    })
    await request(appFor(dealOnlySales)).get('/api/parties').expect(200)
    const party = await repository.createParty({ name: '权限测试供应商', roles: ['supplier'] }, admin)
    await request(appFor(dealOnlySales))
      .patch(`/api/parties/${party.id}/business-settings`)
      .send({ contactName: '越权联系人' })
      .expect(403, { message: '没有 Richer 基础资料维护权限' })
    await request(appFor(dealOnlySales)).get('/api/profiles').expect(403)
    await request(appFor(dealOnlySales)).get('/api/audit').expect(403)

    const financeWithoutSettlement: RicherActor = {
      ...finance,
      permissionKeys: ['master_data.manage'],
    }
    await startAppFor(financeWithoutSettlement)
    await request(appFor(financeWithoutSettlement))
      .post('/api/settlement-periods')
      .send({})
      .expect(403, { message: '没有 Richer 结算管理权限' })
  })

  it('keeps API settings admin-only, never returns the key, and audits successful updates', async () => {
    const status = { provider: 'qwen' as const, configured: false, enabled: false, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-max', timeoutMs: 45_000, source: 'none' as const, updatedAt: null, models: [{ id: 'qwen3.8-max', label: 'Qwen 3.8 Max', family: 'Qwen 3.8' }] }
    const received: unknown[] = []
    const apiSettingsStore: ApiSettingsStore = {
      getStatus: async () => status,
      getEffectiveQwen: async () => null,
      updateQwen: async (input) => { received.push(input); return { ...status, configured: true, enabled: true, source: 'system_settings', updatedAt: '2026-08-12T00:00:00.000Z' } },
      testQwen: async (input) => { received.push(input); return { ok: true, provider: 'qwen', model: input.model, checkedAt: '2026-08-12T00:00:01.000Z' } },
    }
    await Promise.all([startAppFor(finance, apiSettingsStore), startAppFor(sales, apiSettingsStore), startAppFor(admin, apiSettingsStore)])
    await request(appFor(finance, apiSettingsStore)).get('/api/settings/api').expect(403)
    await request(appFor(sales, apiSettingsStore)).patch('/api/settings/api/qwen').send({ enabled: true, apiKey: 'secret-key-value-1234', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 45_000 }).expect(403)
    const bootstrap = await request(appFor(sales, apiSettingsStore)).get('/api/bootstrap').expect(200)
    expect(bootstrap.body.contractRecognition).toEqual({ provider: 'qwen', model: 'qwen3.8-max' })
    expect(JSON.stringify(bootstrap.body)).not.toContain('apiKey')
    const read = await request(appFor(admin, apiSettingsStore)).get('/api/settings/api').expect(200)
    expect(read.body.apiSettings).toEqual(status)
    const updated = await request(appFor(admin, apiSettingsStore)).patch('/api/settings/api/qwen').send({ enabled: true, apiKey: 'secret-key-value-1234', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 45_000 }).expect(200)
    expect(JSON.stringify(updated.body)).not.toContain('secret-key-value-1234')
    const tested = await request(appFor(admin, apiSettingsStore)).post('/api/settings/api/qwen/test').send({ enabled: true, apiKey: '', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 45_000 }).expect(200)
    expect(tested.body.connection).toMatchObject({ ok: true, provider: 'qwen', model: 'qwen3.7-plus' })
    expect(received).toHaveLength(2)
    expect(repository.audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'api_settings.updated', actorAuthUserId: admin.authUserId, targetType: 'system_setting', targetId: 'qwen', reason: 'Richer business operation' })]))
  })

  it('preserves confirmed settlement revisions through reopen and correction', async () => {
    const { deal, executionPair, saleContract } = await createDeal()
    const execution = (await request(appFor(sales)).post('/api/executions').set('Idempotency-Key', 'settle-exec').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '10' }).expect(201)).body.execution
    await request(appFor(finance)).post('/api/settlement-periods').send({ dealId: deal.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }).expect(400)
    const period = (await request(appFor(finance)).post('/api/settlement-periods').send({ dealId: deal.id, contractId: saleContract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }).expect(201)).body.settlementPeriod
    await request(appFor(finance)).post(`/api/settlement-periods/${period.id}/review`).expect(200)
    const confirmed = (await request(appFor(finance)).post(`/api/settlement-periods/${period.id}/confirm`).set('Idempotency-Key', 'confirm-1').send({}).expect(200)).body.settlementPeriod
    expect(confirmed.revisions).toHaveLength(1); expect(confirmed.revisions[0].totalConfirmedAmount).toBe('1000.00')
    await request(appFor(finance)).post(`/api/settlement-periods/${period.id}/confirm`).set('Idempotency-Key', 'confirm-2').send({}).expect(409)
    await request(appFor(finance)).post(`/api/settlement-periods/${period.id}/reopen`).send({ reason: '客户对账修正 999999.99' }).expect(200)
    await request(appFor(finance)).post(`/api/settlement-periods/${period.id}/adjustments`).send({ executionId: execution.id, amount: '-10.00', reason: '尾差' }).expect(201)
    await request(appFor(finance)).post(`/api/settlement-periods/${period.id}/review`).expect(200)
    const revised = (await request(appFor(finance)).post(`/api/settlement-periods/${period.id}/confirm`).set('Idempotency-Key', 'confirm-2').send({}).expect(200)).body.settlementPeriod
    expect(revised.revisions).toHaveLength(2); expect(revised.revisions[0].totalConfirmedAmount).toBe('1000.00'); expect(revised.revisions[1].totalConfirmedAmount).toBe('990.00')
    expect(JSON.stringify(repository.audit)).not.toContain('999999.99')
  })

  it('moves only the confirmed settlement direction to the period-end cash base date', async () => {
    const { deal, executionPair, purchaseContract, saleContract } = await createDeal()
    await request(appFor(sales)).post('/api/executions').set('Idempotency-Key', 'cash-base-exec').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '10' }).expect(201)
    const payable = (await request(appFor(finance)).post('/api/settlement-periods').send({ dealId: deal.id, contractId: purchaseContract.id, direction: 'payable', periodStart: '2026-08-01', periodEnd: '2026-08-10' }).expect(201)).body.settlementPeriod
    await request(appFor(finance)).post(`/api/settlement-periods/${payable.id}/review`).expect(200)
    await request(appFor(finance)).post(`/api/settlement-periods/${payable.id}/confirm`).set('Idempotency-Key', 'cash-base-payable').send({}).expect(200)
    const receivable = (await request(appFor(finance)).post('/api/settlement-periods').send({ dealId: deal.id, contractId: saleContract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }).expect(201)).body.settlementPeriod
    await request(appFor(finance)).post(`/api/settlement-periods/${receivable.id}/review`).expect(200)

    const cash = (await request(appFor(sales)).get('/api/reporting/summary').expect(200)).body.summary.estimatedPeakCashOccupation
    expect(cash).toMatchObject({ dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting', peakAmount: '0.00', peakDate: null })
    expect(cash.timeline).toEqual([
      { date: '2026-09-04', netFlowAmount: '1000.00', cumulativePosition: '1000.00' },
      { date: '2026-09-09', netFlowAmount: '-800.00', cumulativePosition: '200.00' },
    ])
  })

  it('authorizes document upload/download and reports estimated positions', async () => {
    const { deal, executionPair } = await createDeal()
    const app = appFor(sales)
    await request(app).post('/api/executions').set('Idempotency-Key', 'report-exec').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-05', quantity: '10' }).expect(201)
    const document = (await request(app).post('/api/documents').send({ fileName: '合同.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-test').toString('base64'), linkedType: 'trade_deal', linkedId: deal.id }).expect(201)).body.document
    await request(app).get(`/api/documents/${document.id}/download`).expect(200).expect('Content-Type', /application\/pdf/)
    await request(appFor(otherSales)).get(`/api/documents/${document.id}/download`).expect(404)
    expect((await request(app).get('/api/reporting/summary').expect(200)).body.summary).toMatchObject({
      scope: 'owner', executionCount: 1, estimatedContributionMarginAmount: '200.00', estimatedContributionMarginRate: '20.00',
      portfolio: [expect.objectContaining({ dealId: deal.id, quantity: '10.000', contributionMarginAmount: '200.00', unitMargin: '20.00', health: 'healthy' })],
      marginTrend: [{ date: '2026-08-05', currency: 'CNY', quantity: '10.000', contributionMarginAmount: '200.00', unitMargin: '20.00' }],
      estimatedPeakCashOccupation: expect.objectContaining({ currency: 'CNY', coverage: 'complete', peakAmount: '0.00', peakDate: null }),
    })
  })

  it('rejects malformed bodies, impossible dates, excessive precision, and mismatched file signatures', async () => {
    const app = appFor(admin)
    const { deal, supplier, common, executionPair } = await createDeal()
    await request(app).post('/api/freight-orders').send({}).expect(400)
    await request(app).post('/api/trade-deals').send({ productId }).expect(400)
    await request(app).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'BAD-DATE', unitPrice: '1', taxRate: '13', priceBasis: 'ex_works', executionStartDate: '2026-02-31' }).expect(400)
    await request(app).post('/api/legal-contracts').send({ ...common, contractStructure: 'invalid', direction: 'purchase', partyId: supplier.id, contractNumber: 'INVALID-STRUCTURE', unitPrice: '1', taxRate: '13', priceBasis: 'ex_works' }).expect(400, { message: 'contractStructure 无效' })
    await request(app).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'MISSING-TAX-RATE', unitPrice: '1', taxRate: undefined, priceBasis: 'ex_works' }).expect(400)
    await request(app).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'BAD-TAX-RATE', unitPrice: '1', taxRate: '100.01', priceBasis: 'ex_works' }).expect(400)
    await request(app).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'BLANK-PRODUCT', productIds: [productId, ''], unitPrice: '1', taxRate: '13', priceBasis: 'ex_works' }).expect(400, { message: 'productIds 必须是字符串数组' })
    await request(app).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'DUPLICATE-PRODUCT', productIds: [productId, productId], unitPrice: '1', taxRate: '13', priceBasis: 'ex_works' }).expect(400, { message: '同一个合同产品不能重复关联' })
    await request(app).post('/api/executions').set('Idempotency-Key', 'precision').send({ dealId: deal.id, ...executionPair, executionDate: '2026-08-01', quantity: '1.0001' }).expect(400)
    await request(app).post('/api/documents').send({ fileName: 'fake.pdf', mimeType: 'application/pdf', base64: Buffer.from('not a pdf').toString('base64'), linkedType: 'trade_deal', linkedId: deal.id }).expect(400)
    expect(storage.files.size).toBe(0)
    await request(app).post('/api/documents').send({ fileName: 'orphan.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-valid').toString('base64'), linkedType: 'trade_deal', linkedId: 'missing' }).expect(404)
    expect(storage.files.size).toBe(0)
  })

  it('keeps purchase and sale legal contracts separate and owner scoped', async () => {
    const { deal, supplier, common } = await createDeal(); const app = appFor(sales)
    const baseProduct = (await repository.listProducts(admin))[0]!
    const secondProduct = await repository.createProduct({ name: '合同第二产品', categoryId: baseProduct.categoryId }, admin)
    const contract = (await request(app).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-001', productIds: [productId, secondProduct.id], signedDate: '2026-08-01', unitPrice: '81', taxRate: '9', priceBasis: 'ex_works' }).expect(201)).body.legalContract
    expect(contract).toMatchObject({ dealId: deal.id, direction: 'purchase', contractNumber: 'PO-001', productIds: [productId, secondProduct.id], revisions: [expect.objectContaining({ productIds: [productId, secondProduct.id] })] })
    expect((await request(app).get(`/api/legal-contracts?dealId=${deal.id}`).expect(200)).body.legalContracts).toHaveLength(3)
    await request(appFor(otherSales)).get(`/api/legal-contracts?dealId=${deal.id}`).expect(200, { legalContracts: [] })
    const document = (await request(app).post('/api/documents').send({ fileName: '采购合同.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-contract').toString('base64'), linkedType: 'legal_contract', linkedId: contract.id }).expect(201)).body.document
    expect(document.linkedType).toBe('legal_contract')
    await request(appFor(otherSales)).get(`/api/documents/${document.id}/download`).expect(404)
  })

  it('routes direct editing only to owner-visible contract drafts', async () => {
    const { supplier, common, purchaseContract } = await createDeal()
    const salesApp = appFor(sales)
    const draft = (await request(salesApp).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: 'PO-DRAFT-ROUTE', unitPrice: '81', taxRate: '9', priceBasis: 'ex_works' }).expect(201)).body.legalContract
    const payload = { contractNumber: 'PO-DRAFT-ROUTE-A', ownEntityId, partyId: supplier.id, currency: 'CNY', quantity: '125.000', quantityUnit: '吨', pricingMode: 'unit_price', unitPrice: '82', taxBasis: 'tax_inclusive', taxRate: '9', priceBasis: 'delivered', paymentDays: 45, executionStartDate: '2026-08-02', executionEndDate: '2026-09-01' }
    const updated = (await request(salesApp).patch(`/api/legal-contracts/${draft.id}`).send(payload).expect(200)).body.legalContract
    expect(updated).toMatchObject({ status: 'draft', currentRevision: 1, contractNumber: 'PO-DRAFT-ROUTE-A', quantity: '125.000', priceBasis: 'delivered' })
    await request(appFor(otherSales)).patch(`/api/legal-contracts/${draft.id}`).send(payload).expect(404)
    await request(salesApp).patch(`/api/legal-contracts/${purchaseContract.id}`).send(payload).expect(409, { message: '只有录入草稿可以直接编辑' })
  })

  it('routes execution bases, legal cutoff evidence, and separately reported contract amounts', async () => {
    const { purchaseContract } = await createDeal()
    const source = Buffer.from('%PDF-evidence').toString('base64')
    const basisResponse = await request(appFor(sales)).post(`/api/legal-contracts/${purchaseContract.id}/execution-bases`).send({
      basisNumber: 'PO-QUOTE-02', sourceType: 'quotation', purpose: 'independent', quantity: '20', quantityUnit: '吨', validFrom: '2026-08-01', validTo: '2026-08-31', currency: 'CNY', pricingMode: 'unit_price', unitPrice: '82', taxBasis: 'tax_inclusive', taxRate: '9', priceBasis: 'ex_works', paymentDays: 30, priceStartDate: '2026-08-01', priceEndDate: '2026-08-31', fileName: 'quote-02.pdf', mimeType: 'application/pdf', base64: source,
    }).expect(201)
    expect(basisResponse.body.executionBasis).toMatchObject({ basisNumber: 'PO-QUOTE-02', sourceType: 'quotation', entryStatus: 'completed', priceIntervals: [expect.objectContaining({ unitPrice: '82.000000' })] })
    expect((await request(appFor(sales)).get('/api/documents').expect(200)).body.documents).toContainEqual(expect.objectContaining({ fileName: 'quote-02.pdf', documentKind: 'quotation' }))

    await request(appFor(sales)).post(`/api/legal-contracts/${purchaseContract.id}/legal-events`).send({ eventType: 'termination', lastExecutableDate: '2026-08-25', reason: '双方终止', fileName: 'termination.pdf', mimeType: 'application/pdf', base64: source }).expect(403)
    const legalEvent = (await request(appFor(finance)).post(`/api/legal-contracts/${purchaseContract.id}/legal-events`).send({ eventType: 'termination', lastExecutableDate: '2026-08-25', reason: '双方终止', fileName: 'termination.pdf', mimeType: 'application/pdf', base64: source }).expect(201)).body.legalEvent
    await request(appFor(sales)).post(`/api/legal-contracts/${purchaseContract.id}/amount-items`).send({ amountType: 'termination_compensation', financialEffect: 'increase_payable', amount: '50', currency: 'CNY', occurredOn: '2026-08-25', status: 'confirmed', reason: '终止补偿' }).expect(403)
    await request(appFor(finance)).post(`/api/legal-contracts/${purchaseContract.id}/amount-items`).send({ legalEventId: legalEvent.id, amountType: 'termination_compensation', financialEffect: 'increase_payable', amount: '50', currency: 'CNY', occurredOn: '2026-08-25', expectedPaymentDate: '2026-09-05', status: 'confirmed', reason: '终止补偿' }).expect(201)
    await request(appFor(finance)).delete(`/api/legal-contracts/${purchaseContract.id}`).expect(409, { message: '合同已有订单、对账、其他成本或其他财务证据，不能删除；请改用归档' })

    expect((await request(appFor(finance)).get('/api/reporting/summary').expect(200)).body.summary).toMatchObject({ contractAmountSummary: { count: 1, payableAdjustmentAmount: '50.00', contributionMarginImpactAmount: '-50.00' }, estimatedNetReceivablePosition: '-50.00', estimatedPeakCashOccupation: { includedComponents: expect.arrayContaining(['contract_amount']) } })
  })

  it('closes the Party and contract lifecycle through guarded routes', async () => {
    const { customer, common } = await createDeal(); const salesApp = appFor(sales)
    const updated = (await request(appFor(finance)).patch(`/api/parties/${customer.id}/business-settings`).send({ roles: ['customer', 'supplier'], contactName: '采购联系人' }).expect(200)).body.party
    expect(updated.roles).toEqual(expect.arrayContaining(['customer', 'supplier']))
    const contract = (await request(salesApp).post('/api/legal-contracts').send({ ...common, direction: 'sale', partyId: customer.id, contractNumber: 'SO-LIFE', unitPrice: '100', taxRate: '13', priceBasis: 'delivered', effectiveDate: '2026-08-01', expiryDate: '2027-08-01' }).expect(201)).body.legalContract
    await request(appFor(finance)).post(`/api/legal-contracts/${contract.id}/activate`).expect(409, { message: '启用前必须上传合同主件' })
    const first = (await request(salesApp).post('/api/documents').send({ fileName: '销售合同-v1.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-contract-v1').toString('base64'), linkedType: 'legal_contract', linkedId: contract.id, documentKind: 'main_contract' }).expect(201)).body.document
    await request(appFor(finance)).post(`/api/legal-contracts/${contract.id}/activate`).expect(200)
    await request(salesApp).post(`/api/legal-contracts/${contract.id}/deactivate`).expect(403)
    expect((await request(appFor(finance)).post(`/api/legal-contracts/${contract.id}/deactivate`).expect(200)).body.legalContract).toMatchObject({ status: 'archived' })
    await request(salesApp).post(`/api/legal-contracts/${contract.id}/execution-bases`).send({ basisNumber: 'SO-ARCHIVED-PRICE', sourceType: 'quotation', saveAsDraft: true, fileName: 'archived-price.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-archived-price').toString('base64') }).expect(409, { message: '只有生效中的合同可以维护执行依据' })
    expect((await request(appFor(finance)).post(`/api/legal-contracts/${contract.id}/activate`).expect(200)).body.legalContract).toMatchObject({ status: 'effective' })
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'legal_contract.deactivated', targetId: contract.id }))
    expect(repository.audit).toContainEqual(expect.objectContaining({ action: 'legal_contract.reactivated', targetId: contract.id }))
    await request(salesApp).post(`/api/legal-contracts/${contract.id}/revisions`).send({ amendmentType: 'content_update', changeReason: '调整交付约定', contractNumber: 'SO-LIFE' }).expect(400, { message: '内容变更必须上传报价单、补充协议或新版合同主件' })
    const revised = (await request(salesApp).post(`/api/legal-contracts/${contract.id}/revisions`).send({ amendmentType: 'content_update', changeReason: '调整交付约定', contractNumber: 'SO-LIFE', effectiveDate: '2026-08-02', expiryDate: '2027-08-01', fileName: '销售合同-v2.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-contract-v2').toString('base64') }).expect(201)).body.legalContract
    expect(revised).toMatchObject({ status: 'effective', currentRevision: 2 })
    const second = (await request(salesApp).get('/api/documents').expect(200)).body.documents.find((document: { fileName: string }) => document.fileName === '销售合同-v2.pdf')
    expect(second).toMatchObject({ rootDocumentId: first.id, version: 2, isCurrent: true })
    const storedCount = storage.files.size
    await request(salesApp).post('/api/legal-contracts/missing/revisions').send({ amendmentType: 'content_update', changeReason: '无效目标', contractNumber: 'MISSING', fileName: 'orphan.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-orphan').toString('base64') }).expect(404)
    expect(storage.files.size).toBe(storedCount)
    await request(salesApp).post('/api/documents').send({ fileName: '销售合同-v3.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-contract-v3').toString('base64'), linkedType: 'legal_contract', linkedId: contract.id, documentKind: 'main_contract', replacesDocumentId: second.id, changeReason: '绕过修订' }).expect(409, { message: '合同主件更新必须通过合同修订完成' })
    expect(storage.files.size).toBe(2)
  })

  it('keeps Folio-managed data read-only while retaining local business settings and categories', async () => {
    const app = appFor(finance)
    const group = await repository.createCustomerGroup({ name: '抬头测试客户集团' }, admin)
    const customer = await repository.createParty({ name: '抬头测试客户上海公司', taxId: 'TITLE-ROUTE-1', customerGroupId: group.id, roles: ['customer'] }, admin)
    const category = await repository.createCategory('精矿', admin)
    const entity = await repository.createOwnEntity({ name: '上海自有贸易有限公司', shortName: '上海自营', taxId: '91310000TEST' }, admin)
    const product = await repository.createProduct({ name: '标准铜精矿', categoryId: category.id, specification: 'Cu 25%' }, admin)
    const customerTitle = await repository.createCustomerTitle({ customerPartyId: customer.id, name: '抬头测试客户上海公司', taxId: '91310000TITLE-ROUTE' }, admin)
    await request(appFor(sales)).get('/api/customer-titles').expect(403, { message: '没有 Richer 基础资料维护权限' })
    await request(appFor(sales)).delete(`/api/customer-titles/${customerTitle.id}`).expect(403, { message: '没有 Richer 基础资料维护权限' })
    expect((await request(app).get('/api/customer-titles').expect(200)).body).toEqual({ customerTitles: [{ id: customerTitle.id, customerPartyId: customer.id, name: customerTitle.name, status: 'active' }] })
    await request(app).delete(`/api/customer-titles/${customerTitle.id}`).expect(204)
    await request(app).delete(`/api/customer-titles/${customerTitle.id}`).expect(404, { message: '客户抬头不存在' })
    expect((await request(app).get('/api/customer-groups').expect(200)).body.customerGroups).toContainEqual(expect.objectContaining({ id: group.id }))
    expect((await request(app).get('/api/parties').expect(200)).body.parties).toContainEqual(expect.objectContaining({ id: customer.id, customerGroupId: group.id }))
    await request(app).post('/api/parties').send({ name: '仅 Folio 新增单位', roles: ['supplier'] }).expect(409, { message: '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Richer 业务资料' })
    await request(app).patch(`/api/parties/${customer.id}`).send({ name: '仅 Folio 修改单位' }).expect(409, { message: '共同资料已由 Folio 维护，请在资料中心修改' })
    await request(app).delete(`/api/parties/${customer.id}`).expect(409, { message: '共同资料已由 Folio 维护，不能在 Richer 删除' })
    expect((await request(app).patch(`/api/parties/${customer.id}/business-settings`).send({ roles: ['customer', 'supplier'], contactName: '采购联系人' }).expect(200)).body.party).toMatchObject({ id: customer.id, name: customer.name, taxId: customer.taxId, roles: ['customer', 'supplier'], contactName: '采购联系人' })
    expect(product.code).toMatch(/^PRD-\d{6}$/)
    expect((await request(app).get('/api/own-entities').expect(200)).body.ownEntities).toContainEqual(expect.objectContaining({ id: entity.id, shortName: '上海自营' }))
    expect((await request(app).get('/api/products').expect(200)).body.products).toEqual(expect.arrayContaining([expect.not.objectContaining({ unit: expect.anything() })]))
    await request(app).post('/api/customer-groups').send({ name: '仅 Folio 新建客户集团' }).expect(409, { message: '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Richer 业务资料' })
    await request(app).post('/api/own-entities').send({ name: '仅 Folio 新建主体' }).expect(409, { message: '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Richer 业务资料' })
    await request(app).post('/api/products').send({ name: '仅 Folio 新建产品', categoryId: category.id }).expect(409, { message: '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Richer 业务资料' })
    expect((await request(app).patch(`/api/products/${product.id}/business-settings`).send({ status: 'inactive' }).expect(200)).body.product).toMatchObject({ id: product.id, name: product.name, specification: product.specification, status: 'inactive' })
    expect((await request(app).patch(`/api/own-entities/${entity.id}/business-settings`).send({ status: 'inactive' }).expect(200)).body.ownEntity).toMatchObject({ id: entity.id, name: entity.name, shortName: entity.shortName, taxId: entity.taxId, status: 'inactive' })
    await request(app).delete(`/api/categories/${category.id}`).expect(409, { message: '品类已有产品或业务引用，不能删除' })
  })

  it('allows an unreferenced customer to become supplier-only and clear its customer group', async () => {
    const group = await repository.createCustomerGroup({ name: '可解除客户集团' }, admin)
    const party = await repository.createParty({ name: '可转换往来单位', taxId: 'PARTY-CLEAR-1', customerGroupId: group.id, roles: ['customer'] }, admin)

    const response = await request(appFor(finance))
      .patch(`/api/parties/${party.id}/business-settings`)
      .send({ roles: ['supplier'], customerGroupId: null })
      .expect(200)

    expect(response.body.party).toMatchObject({
      id: party.id,
      name: party.name,
      taxId: party.taxId,
      roles: ['supplier'],
      customerGroupId: null,
      customerGroupName: null,
    })
  })

  it('clears local party contact details without changing Folio identity fields', async () => {
    const party = await repository.createParty({ name: '可清空联系人单位', taxId: 'PARTY-CONTACT-CLEAR-1', roles: ['supplier'], contactName: '原联系人', contactPhone: '13800000000' }, admin)

    const response = await request(appFor(finance))
      .patch(`/api/parties/${party.id}/business-settings`)
      .send({ contactName: null, contactPhone: '' })
      .expect(200)

    expect(response.body.party).toMatchObject({
      id: party.id,
      name: party.name,
      taxId: party.taxId,
      contactName: null,
      contactPhone: null,
    })
  })

  it('requires PassAuth for every public business route', async () => {
    const app = createApp({ profileRepository: new MemoryProfileRepository(), businessRepository: repository, documentStorage: storage, auth: { platformAuthMode: 'required' } })
    await request(await httpServers.listen(app)).get('/api/bootstrap').expect(401, { message: '请先登录 PassAuth' })
    await request(await httpServers.listen(app)).get('/api/health').expect(200)
  })

  it('resolves a verified PassAuth session to the active Richer local profile', async () => {
    const profiles = new MemoryProfileRepository()
    await profiles.provision({ authUserId: 'sales-auth', displayName: '业务员', defaultRole: 'sales', targetIsPlatformAdmin: false, actor: { authUserId: 'platform-admin' } })
    await profiles.updatePermissions({
      authUserId: 'sales-auth',
      overrides: { allow: ['settlements.manage'], deny: ['master_data.parties.create'] },
      targetIsPlatformAdmin: false,
      actor: { authUserId: 'platform-admin' },
      reason: '权限回归测试',
    })
    const app = createApp({
      profileRepository: profiles, businessRepository: repository, documentStorage: storage,
      auth: { platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: 'sales-auth', username: 'sales', displayName: '业务员', isPlatformAdmin: false, moduleKey: 'richer' }) },
    })
    const response = await request(await httpServers.listen(app)).get('/api/bootstrap').set('Cookie', 'passauth_session=session-value').expect(200)
    expect(response.body.actor).toMatchObject({ authUserId: 'sales-auth', role: 'sales', isPlatformAdmin: false })
    expect(response.body.actor.permissionKeys).toContain('settlements.manage')
    expect(response.body.actor.permissionKeys).not.toContain('master_data.parties.create')
    expect(response.body.capabilities).toMatchObject({ createParties: false, settle: true, globalReporting: false })
  })

  it('auto-provisions a verified platform administrator and prevents local downgrade', async () => {
    const profiles = new MemoryProfileRepository()
    const app = createApp({
      profileRepository: profiles, businessRepository: repository, documentStorage: storage,
      auth: { platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: 'platform-admin', username: 'admin', displayName: '平台管理员', isPlatformAdmin: true, moduleKey: 'richer' }) },
    })
    const response = await request(await httpServers.listen(app)).get('/api/bootstrap').set('Cookie', 'passauth_session=session-value').expect(200)
    expect(response.body.actor).toMatchObject({ authUserId: 'platform-admin', role: 'admin', isPlatformAdmin: true })
    expect((await profiles.getByAuthUserId('platform-admin'))?.role).toBe('admin')
  })

  it('does not let an inactive local profile reduce a platform administrator', async () => {
    const profiles = new MemoryProfileRepository()
    await profiles.provision({ authUserId: 'platform-admin', displayName: '平台管理员', defaultRole: 'sales', targetIsPlatformAdmin: false, actor: { authUserId: 'older-admin' } })
    await profiles.updateRole({ authUserId: 'platform-admin', role: 'sales', status: 'inactive', targetIsPlatformAdmin: false, actor: { authUserId: 'older-admin' }, reason: 'legacy state' })
    const app = createApp({
      profileRepository: profiles, businessRepository: repository, documentStorage: storage,
      auth: { platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: 'platform-admin', username: 'admin', isPlatformAdmin: true, moduleKey: 'richer' }) },
    })
    const response = await request(await httpServers.listen(app)).get('/api/bootstrap').set('Cookie', 'passauth_session=session-value').expect(200)
    expect(response.body.actor.role).toBe('admin')
  })

  it('supports contract-level sample/other costs, tradeType grouping, contract reassignment, and rejects empty contractIds', async () => {
    const { deal, supplier, customerGroup } = await createDeal()
    const app = appFor(admin)
    // 1. Create an ungrouped purchase contract
    const ungrouped = (await request(app).post('/api/legal-contracts').send({
      dealId: null,
      productIds: [productId],
      direction: 'purchase',
      contractStructure: 'complete',
      ownEntityId,
      partyId: supplier.id,
      contractNumber: 'PO-UNGROUPED-1',
      currency: 'CNY',
      quantity: '10',
      quantityUnit: '吨',
      pricingMode: 'unit_price',
      unitPrice: '100',
      taxBasis: 'tax_inclusive',
      taxRate: '13',
      priceBasis: 'delivered',
      paymentDays: 0,
      executionStartDate: '2026-08-01',
      executionEndDate: '2026-09-30',
    }).expect(201)).body.legalContract

    // 2. Attach a sample fee directly to the ungrouped contract
    const createdCost = (await request(app).post(`/api/legal-contracts/${ungrouped.id}/other-costs`).set('Idempotency-Key', 'sample-cost-1').send({
      costType: 'sample',
      label: '首批样品费',
      currency: 'CNY',
      entryType: 'estimate',
      amount: '250.00',
      occurredOn: '2026-08-01',
      expectedPaymentDate: '2026-08-03',
    }).expect(201)).body.otherCost
    expect(createdCost).toMatchObject({ contractId: ungrouped.id, dealId: null, costType: 'sample', effectiveAmount: '250.00' })

    // 3. Creating a contract group with empty contractIds is rejected
    await request(app).post('/api/trade-deals').send({
      customerGroupId: customerGroup.id,
      name: '空合同组',
      tradeType: '进口',
      contractIds: [],
    }).expect(400)

    // 4. Creating a contract group with contractIds binds both the contract and its attached other costs
    const newGroup = (await request(app).post('/api/trade-deals').send({
      customerGroupId: customerGroup.id,
      name: '进口样品组',
      tradeType: '进口',
      ownerAuthUserId: sales.authUserId,
      contractIds: [ungrouped.id],
    }).expect(201)).body.tradeDeal
    expect(newGroup.tradeType).toBe('进口')

    const costsAfterGroup = (await request(app).get(`/api/other-costs?contractId=${ungrouped.id}`).expect(200)).body.otherCosts
    expect(costsAfterGroup).toEqual([expect.objectContaining({ id: createdCost.id, dealId: newGroup.id, contractId: ungrouped.id })])

    // 5. Reassigning the contract to another group moves its attached other costs as well
    const moved = (await request(app).patch(`/api/legal-contracts/${ungrouped.id}/deal`).send({ dealId: deal.id }).expect(200)).body.legalContract
    expect(moved.dealId).toBe(deal.id)
    const costsAfterMove = (await request(app).get(`/api/other-costs?contractId=${ungrouped.id}`).expect(200)).body.otherCosts
    expect(costsAfterMove).toEqual([expect.objectContaining({ id: createdCost.id, dealId: deal.id, contractId: ungrouped.id })])
  })

  it('persists payment reminder settled/unsettled status and exposes it in /api/bootstrap', async () => {
    const app = appFor(admin)
    const settleRes = await request(app)
      .post('/api/finance-reminders/settle')
      .send({ reminderKey: 'contract:lc-1', direction: 'payable', note: '已对公打款' })
      .expect(201)
    expect(settleRes.body.settlement).toMatchObject({
      reminderKey: 'contract:lc-1',
      direction: 'payable',
      note: '已对公打款',
    })

    const bootAfterSettle = (await request(app).get('/api/bootstrap').expect(200)).body
    expect(bootAfterSettle.reminderSettlements).toEqual([
      expect.objectContaining({ reminderKey: 'contract:lc-1', direction: 'payable' }),
    ])

    await request(app)
      .post('/api/finance-reminders/unsettle')
      .send({ reminderKey: 'contract:lc-1' })
      .expect(204)

    const bootAfterUnsettle = (await request(app).get('/api/bootstrap').expect(200)).body
    expect(bootAfterUnsettle.reminderSettlements).toEqual([])
  })
})
