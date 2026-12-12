import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import { MemoryProfileRepository } from './profileRepository.js'

describe('Richer reporting hierarchy visibility', () => {
  it('allows a sales manager to view subordinate deals, contracts, and reporting while isolating peer sales', async () => {
    const repository = new MemoryRicherBusinessRepository()
    const storage = new MemoryDocumentStorage()
    const profiles = new MemoryProfileRepository()

    await profiles.provision({
      authUserId: 'sales-rep',
      displayName: '下属业务员',
      defaultRole: 'sales',
      actor: { authUserId: 'admin-1', displayName: '管理员' },
    })
    await profiles.provision({
      authUserId: 'sales-manager',
      displayName: '销售主管',
      defaultRole: 'sales',
      actor: { authUserId: 'admin-1', displayName: '管理员' },
    })
    await profiles.provision({
      authUserId: 'sales-peer',
      displayName: '同级业务员',
      defaultRole: 'sales',
      actor: { authUserId: 'admin-1', displayName: '管理员' },
    })

    const adminActor = { authUserId: 'admin-1', username: 'admin', displayName: '管理员', role: 'admin' as const, isPlatformAdmin: true }
    const category = await repository.createCategory('纸浆', adminActor)
    const product = await repository.createProduct({ name: '阔叶浆', categoryId: category.id }, adminActor)
    const ownEntity = await repository.createOwnEntity({ name: '我方贸易公司' }, adminActor)
    const group = await repository.createCustomerGroup({ name: '华东客户集团' }, adminActor)
    const portfolio = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: '华东浆纸业务组' }, adminActor)
    const supplier = await repository.createParty({ name: '上游供应商', roles: ['supplier'] }, adminActor)
    const customer = await repository.createParty({ name: '下游客户', customerGroupId: group.id, roles: ['customer'] }, adminActor)

    const repActor = { authUserId: 'sales-rep', username: 'rep', displayName: '下属业务员', role: 'sales' as const, isPlatformAdmin: false }
    const deal = await repository.createDeal({ productId: product.id, businessPortfolioId: portfolio.id, customerPartyId: customer.id }, repActor)
    await repository.createLegalContract({
      dealId: deal.id,
      direction: 'purchase',
      contractStructure: 'complete',
      contractNumber: 'PO-SUB-001',
      ownEntityId: ownEntity.id,
      partyId: supplier.id,
      currency: 'CNY',
      quantity: '100.000',
      quantityUnit: '吨',
      pricingMode: 'unit_price',
      unitPrice: '5000.000000',
      taxBasis: 'tax_inclusive',
      taxRate: '13.00',
      priceBasis: 'delivered',
      paymentDays: 30,
      executionStartDate: '2026-09-01',
      executionEndDate: '2026-09-30',
    }, repActor)

    const app = createApp({
      businessRepository: repository,
      documentStorage: storage,
      profileRepository: profiles,
      auth: {
        platformAuthMode: 'required',
        verifyPlatformAccess: async ({ sessionToken }) => {
          if (sessionToken === 'manager-token') {
            return {
              accountId: 'sales-manager',
              username: 'manager',
              displayName: '销售主管',
              isPlatformAdmin: false,
              moduleKey: 'richer',
              subordinateAccountIds: ['sales-rep'],
            }
          }
          return {
            accountId: 'sales-peer',
            username: 'peer',
            displayName: '同级业务员',
            isPlatformAdmin: false,
            moduleKey: 'richer',
          }
        },
      },
    })

    // Manager sees subordinate's deal and contract
    const managerDeals = await request(app)
      .get('/api/trade-deals')
      .set('Cookie', 'passauth_session=manager-token')
      .expect(200)
    expect(managerDeals.body.tradeDeals).toHaveLength(1)
    expect(managerDeals.body.tradeDeals[0].id).toBe(deal.id)

    const managerContracts = await request(app)
      .get('/api/legal-contracts')
      .set('Cookie', 'passauth_session=manager-token')
      .expect(200)
    expect(managerContracts.body.legalContracts).toHaveLength(1)
    expect(managerContracts.body.legalContracts[0].contractNumber).toBe('PO-SUB-001')

    // Peer sales cannot see the subordinate's deal or contract
    const peerDeals = await request(app)
      .get('/api/trade-deals')
      .set('Cookie', 'passauth_session=peer-token')
      .expect(200)
    expect(peerDeals.body.tradeDeals).toHaveLength(0)

    const peerContracts = await request(app)
      .get('/api/legal-contracts')
      .set('Cookie', 'passauth_session=peer-token')
      .expect(200)
    expect(peerContracts.body.legalContracts).toHaveLength(0)
  })
})
