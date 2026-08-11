import { fileURLToPath } from 'node:url'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'

const databaseUrl = process.env.RICHER_TEST_DATABASE_URL?.trim()
const testDatabaseName = databaseUrl ? new URL(databaseUrl).pathname.replace(/^\//, '') : ''
const enabled = Boolean(databaseUrl && testDatabaseName.toLowerCase().includes('richer_test'))

describe.skipIf(!enabled)('Richer PostgreSQL restart persistence', () => {
  const pool = new pg.Pool({ connectionString: databaseUrl })
  const actor: RicherActor = { authUserId: `integration-${Date.now()}`, username: 'integration', displayName: '集成测试', role: 'admin', isPlatformAdmin: true }
  beforeAll(async () => {
    await migrate(drizzle(pool), { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) })
  })
  afterAll(async () => { await pool.end() })

  it('persists the complete first slice across repository instances', async () => {
    const profiles = new PostgresProfileRepository(pool)
    const firstRepository = new PostgresRicherBusinessRepository(pool)
    const app = createApp({ profileRepository: profiles, businessRepository: firstRepository, documentStorage: new MemoryDocumentStorage(), auth: { authOverride: actor } })
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const ownerAuthUserId = `integration-owner-${suffix}`
    await profiles.provision({ authUserId: ownerAuthUserId, displayName: '集成测试业务员', defaultRole: 'sales', targetIsPlatformAdmin: false, actor })
    const supplier = (await request(app).post('/api/parties').send({ name: `集成上游-${suffix}`, roles: ['supplier'] }).expect(201)).body.party
    const customer = (await request(app).post('/api/parties').send({ name: `集成下游-${suffix}`, roles: ['customer'] }).expect(201)).body.party
    const category = (await request(app).post('/api/categories').send({ name: `集成品类-${suffix}` }).expect(201)).body.category
    const product = (await request(app).post('/api/products').send({ code: `INT-PRODUCT-${suffix}`, name: '集成品名', categoryId: category.id, unit: '吨' }).expect(201)).body.product
    const dealResponse = await request(app).post('/api/trade-deals').send({ code: `INT-${suffix}`, productId: product.id, ownerAuthUserId, committedQuantity: '10.000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '8', saleUnitPrice: '10', purchaseTaxRate: '9', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } })
    expect(dealResponse.status, dealResponse.body?.message).toBe(201)
    const deal = dealResponse.body.tradeDeal
    const execution = (await request(app).post('/api/executions').set('Idempotency-Key', `execution-${suffix}`).send({ dealId: deal.id, executionDate: '2026-08-05', quantity: '2' }).expect(201)).body.execution

    const restartedRepository = new PostgresRicherBusinessRepository(pool)
    expect(await restartedRepository.getDeal(deal.id, actor)).toMatchObject({ id: deal.id })
    expect(deal.code).toMatch(/^\d{8}-[A-Z0-9]+-\d{3}$/)
    expect((await restartedRepository.listExecutions(actor, deal.id))[0]).toMatchObject({ id: execution.id, profitSnapshot: { contributionMarginAmount: '4.00' } })
  })

  it('serializes idempotent writes and settlement confirmation without losing evidence', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await repository.createParty({ name: `并发上游-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await repository.createParty({ name: `并发下游-${suffix}`, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`并发品类-${suffix}`, actor)
    const product = await repository.createProduct({ code: `CONCURRENT-PRODUCT-${suffix}`, name: '并发品名', categoryId: category.id, unit: '吨' }, actor)
    const createDeal = (code: string, committedQuantity: string, directCost = '0') => repository.createDeal({ code: `${code}-${suffix}`, productId: product.id, ownerAuthUserId: actor.authUserId, committedQuantity, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered', directCosts: [{ label: '直接费用', amount: directCost }] } }, actor)
    const createEffectiveContract = async (dealId: string, number: string) => { const contract = await repository.createLegalContract({ dealId, direction: 'sale', contractNumber: number, effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }, actor); await repository.insertDocument({ fileName: `${number}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: number, storageKey: `contract-${number}-${suffix}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: actor.authUserId, documentKind: 'main_contract' }, actor); await repository.activateLegalContract(contract.id, actor); return contract }

    const quantityDeal = await createDeal('QTY', '1.000')
    const competing = await Promise.allSettled([
      repository.createExecution({ dealId: quantityDeal.id, executionDate: '2026-08-01', quantity: '0.750', idempotencyKey: `qty-a-${suffix}` }, actor),
      repository.createExecution({ dealId: quantityDeal.id, executionDate: '2026-08-01', quantity: '0.750', idempotencyKey: `qty-b-${suffix}` }, actor),
    ])
    expect(competing.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(competing.filter((result) => result.status === 'rejected').map((result) => (result as PromiseRejectedResult).reason)).toEqual([expect.objectContaining({ status: 409 })])

    const replayDeal = await createDeal('REPLAY', '2.000')
    const replayInput = { dealId: replayDeal.id, executionDate: '2026-08-02', quantity: '1.000', idempotencyKey: `replay-${suffix}` }
    const [first, second] = await Promise.all([repository.createExecution(replayInput, actor), repository.createExecution(replayInput, actor)])
    expect(second.id).toBe(first.id)
    await expect(repository.createExecution({ ...replayInput, quantity: '0.500' }, actor)).rejects.toMatchObject({ status: 409 })

    const directDeal = await createDeal('DIRECT', '3.000', '0.01')
    for (const key of ['a', 'b', 'c']) await repository.createExecution({ dealId: directDeal.id, executionDate: '2026-08-03', quantity: '1.000', idempotencyKey: `direct-${key}-${suffix}` }, actor)
    expect((await repository.listExecutions(actor, directDeal.id)).map((row) => row.profitSnapshot.allocatedDirectCostAmount).sort()).toEqual(['0.00', '0.00', '0.01'])

    const versionedDeal = await createDeal('VERSIONED', '3.000', '3.00'); const versionOne = versionedDeal.terms[0]!
    const versionOneExecution = await repository.createExecution({ dealId: versionedDeal.id, executionDate: '2026-08-03', quantity: '1', idempotencyKey: `version-1-${suffix}` }, actor)
    await repository.addDealTerms(versionedDeal.id, { taxBasis: versionOne.taxBasis, purchasePartyId: versionOne.purchasePartyId, salePartyId: versionOne.salePartyId, purchaseUnitPrice: versionOne.purchaseUnitPrice, saleUnitPrice: versionOne.saleUnitPrice, purchaseTaxRate: '9', saleTaxRate: '13', purchasePriceBasis: versionOne.purchasePriceBasis, salePriceBasis: versionOne.salePriceBasis, directCosts: [{ label: 'v2', amount: '6.00' }] }, actor)
    const versionTwoExecution = await repository.createExecution({ dealId: versionedDeal.id, executionDate: '2026-08-04', quantity: '1', idempotencyKey: `version-2-${suffix}` }, actor)
    expect(versionOneExecution.profitSnapshot.allocatedDirectCostAmount).toBe('1.00')
    expect(versionTwoExecution.profitSnapshot.allocatedDirectCostAmount).toBe('2.00')

    const settlementDeal = await createDeal('SETTLE', '2.000')
    await repository.createExecution({ dealId: settlementDeal.id, executionDate: '2026-08-05', quantity: '1.000', idempotencyKey: `settle-first-${suffix}` }, actor)
    const settlementContract = await createEffectiveContract(settlementDeal.id, `SO-SETTLE-${suffix}`)
    const period = await repository.createSettlementPeriod({ dealId: settlementDeal.id, contractId: settlementContract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, actor)
    await repository.markSettlementUnderReview(period.id, actor)
    const race = await Promise.allSettled([
      repository.confirmSettlement(period.id, { idempotencyKey: `confirm-${suffix}` }, actor),
      repository.createExecution({ dealId: settlementDeal.id, executionDate: '2026-08-06', quantity: '1.000', idempotencyKey: `settle-second-${suffix}` }, actor),
    ])
    expect(race[0].status).toBe('fulfilled')
    if (race[1].status === 'rejected') expect(race[1].reason).toMatchObject({ status: 409 })
    const confirmed = (await repository.listSettlementPeriods(actor)).find((row) => row.id === period.id)!
    expect(confirmed.status).toBe('confirmed')
    expect(confirmed.revisions[0]!.lines).toHaveLength((await repository.listExecutions(actor, settlementDeal.id)).length)

    const carrier = await repository.createParty({ name: `并发承运-${suffix}`, roles: ['carrier'] }, actor)
    const salesA: RicherActor = { ...actor, authUserId: `sales-a-${suffix}`, role: 'sales', isPlatformAdmin: false }
    const salesB: RicherActor = { ...actor, authUserId: `sales-b-${suffix}`, role: 'sales', isPlatformAdmin: false }
    const ownedA = await repository.createDeal({ code: `OWNER-A-${suffix}`, productId: product.id, ownerAuthUserId: salesA.authUserId, committedQuantity: '1', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } }, actor)
    const ownedB = await repository.createDeal({ code: `OWNER-B-${suffix}`, productId: product.id, ownerAuthUserId: salesB.authUserId, committedQuantity: '1', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } }, actor)
    const ownedExecutionA = await repository.createExecution({ dealId: ownedA.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: `owner-a-${suffix}` }, salesA)
    const ownedExecutionB = await repository.createExecution({ dealId: ownedB.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: `owner-b-${suffix}` }, salesB)
    await expect(repository.createFreight({ carrierPartyId: carrier.id, reference: `SHARED-${suffix}`, amount: '10.00', executionIds: [ownedExecutionA.id, ownedExecutionB.id], idempotencyKey: `shared-${suffix}` }, actor)).rejects.toMatchObject({ status: 400 })
    const legacyOrderId = `legacy-order-${suffix}`
    await pool.query('insert into freight_orders(id,carrier_party_id,reference,amount,borne_by,idempotency_key) values($1,$2,$3,$4,$5,$6)', [legacyOrderId, carrier.id, `LEGACY-${suffix}`, '10.00', 'company', `legacy-${suffix}`])
    await pool.query('insert into freight_allocations(id,freight_order_id,execution_id,amount) values($1,$2,$3,$4),($5,$2,$6,$4)', [`legacy-a-${suffix}`, legacyOrderId, ownedExecutionA.id, '5.00', `legacy-b-${suffix}`, ownedExecutionB.id])
    expect((await repository.listFreight(salesA)).find((row) => row.reference === `LEGACY-${suffix}`)).toMatchObject({ amount: '5.00', allocations: [expect.objectContaining({ executionId: ownedExecutionA.id, amount: '5.00' })] })

    const overflowDeal = await repository.createDeal({ code: `OVERFLOW-PROFIT-${suffix}`, productId: product.id, ownerAuthUserId: actor.authUserId, committedQuantity: '100000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '999999999999', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } }, actor)
    await expect(repository.createExecution({ dealId: overflowDeal.id, executionDate: '2026-08-11', quantity: '100000', idempotencyKey: `overflow-profit-${suffix}` }, actor)).rejects.toMatchObject({ status: 400 })

    const totalDeal = await repository.createDeal({ code: `OVERFLOW-TOTAL-${suffix}`, productId: product.id, ownerAuthUserId: actor.authUserId, committedQuantity: '20000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '600000000000', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } }, actor)
    await repository.createExecution({ dealId: totalDeal.id, executionDate: '2026-08-11', quantity: '10000', idempotencyKey: `overflow-total-1-${suffix}` }, actor)
    await repository.createExecution({ dealId: totalDeal.id, executionDate: '2026-08-12', quantity: '10000', idempotencyKey: `overflow-total-2-${suffix}` }, actor)
    const overflowContract = await createEffectiveContract(totalDeal.id, `SO-OVERFLOW-${suffix}`)
    const overflowPeriod = await repository.createSettlementPeriod({ dealId: totalDeal.id, contractId: overflowContract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, actor)
    await repository.markSettlementUnderReview(overflowPeriod.id, actor)
    await expect(repository.confirmSettlement(overflowPeriod.id, { idempotencyKey: `overflow-total-${suffix}` }, actor)).rejects.toMatchObject({ status: 400 })

    const guardedCategory = await repository.createCategory(`并发停用品类-${suffix}`, actor)
    const categoryRace = await Promise.allSettled([
      repository.updateCategory(guardedCategory.id, guardedCategory.name, 'inactive', actor),
      repository.createProduct({ code: `RACE-${suffix}`, name: '并发产品', categoryId: guardedCategory.id, unit: '吨' }, actor),
    ])
    expect(categoryRace.some((result) => result.status === 'rejected')).toBe(true)
    const finalCategory = (await repository.listCategories()).find((row) => row.id === guardedCategory.id)!
    const activeProduct = (await repository.listProducts()).find((row) => row.categoryId === guardedCategory.id && row.status === 'active')
    expect(finalCategory.status === 'inactive' && Boolean(activeProduct)).toBe(false)
  })
})
