import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { afterEach as afterHttpTest } from 'vitest'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { appendLegacyTestTerms, createTestDeal, type LegacyDealFixtureInput, type LegacyDealFixtureSeeder } from '../tests/fixtures/memoryRepo/businessTestFactory.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'

const httpServers = createTestServerRegistry()
afterHttpTest(() => httpServers.closeAll())

const databaseUrl = process.env.RICHER_TEST_DATABASE_URL?.trim()
const testDatabaseName = databaseUrl ? new URL(databaseUrl).pathname.replace(/^\//, '') : ''
const enabled = Boolean(databaseUrl && testDatabaseName.toLowerCase().includes('richer_test'))
const frameworkRecoveryMigration = readFileSync(fileURLToPath(new URL('../drizzle/0019_recover-framework-contract-structure.sql', import.meta.url)), 'utf8')
const contractPricingMigration = readFileSync(fileURLToPath(new URL('../drizzle/0020_melodic_wither.sql', import.meta.url)), 'utf8')
const contractProductsMigration = readFileSync(fileURLToPath(new URL('../drizzle/0025_busy_masque.sql', import.meta.url)), 'utf8')
const businessPortfolioMigration = readFileSync(fileURLToPath(new URL('../drizzle/0027_fantastic_ender_wiggin.sql', import.meta.url)), 'utf8')
const businessPortfolioBackfillStatements = businessPortfolioMigration.split('--> statement-breakpoint').map((statement) => statement.trim()).filter((statement) => statement.includes('legacy_portfolio_candidates'))

function createPostgresLegacyFixture(pool: pg.Pool): LegacyDealFixtureSeeder {
  const insertTerms = async (client: pg.PoolClient, dealId: string, version: number, input: LegacyDealFixtureInput['terms'], actor: RicherActor) => {
    const termsId = randomUUID()
    await client.query('insert into deal_terms_versions(id,deal_id,version,tax_basis,created_by_auth_user_id) values($1,$2,$3,$4,$5)', [termsId, dealId, version, input.taxBasis, actor.authUserId])
    await client.query(
      `insert into deal_leg_terms(id,terms_version_id,direction,party_id,unit_price,tax_rate,price_basis,payment_days) values
      ($1,$2,'purchase',$3,$4,$5,$6,$7),($8,$2,'sale',$9,$10,$11,$12,$13)`,
      [randomUUID(), termsId, input.purchasePartyId, input.purchaseUnitPrice, input.purchaseTaxRate, input.purchasePriceBasis, input.purchasePaymentDays ?? 0, randomUUID(), input.salePartyId, input.saleUnitPrice, input.saleTaxRate, input.salePriceBasis, input.salePaymentDays ?? 0],
    )
    for (const cost of input.directCosts ?? []) await client.query('insert into direct_costs(id,terms_version_id,label,amount) values($1,$2,$3,$4)', [randomUUID(), termsId, cost.label.trim(), cost.amount])
  }
  const append = async (dealId: string, input: LegacyDealFixtureInput['terms'], actor: RicherActor) => {
    const client = await pool.connect()
    try {
      await client.query('begin')
      const row = (await client.query<{ current_terms_version: number }>('select current_terms_version from trade_deals where id=$1 for update', [dealId])).rows[0]
      if (!row) throw new Error('测试历史业务不存在')
      const version = row.current_terms_version + 1
      await insertTerms(client, dealId, version, input, actor)
      await client.query('update trade_deals set current_terms_version=$2,updated_at=now() where id=$1', [dealId, version])
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
  }
  return {
    async seed(dealId, input, actor) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const row = (await client.query<{ current_terms_version: number }>('select current_terms_version from trade_deals where id=$1 for update', [dealId])).rows[0]
        if (!row || row.current_terms_version !== 0) throw new Error('测试历史业务必须从无条款记录开始')
        await client.query('update trade_deals set committed_quantity=$2,execution_start_date=$3,execution_end_date=$4,currency=$5 where id=$1', [dealId, input.committedQuantity, input.executionStartDate, input.executionEndDate, input.currency ?? 'CNY'])
        await insertTerms(client, dealId, 1, input.terms, actor)
        await client.query('update trade_deals set current_terms_version=1,updated_at=now() where id=$1', [dealId])
        await client.query('commit')
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },
    append,
  }
}

describe.skipIf(!enabled)('Richer PostgreSQL restart persistence', () => {
  const pool = new pg.Pool({ connectionString: databaseUrl })
  const actor: RicherActor = { authUserId: `integration-${Date.now()}`, username: 'integration', displayName: '集成测试', role: 'admin', isPlatformAdmin: true }
  beforeAll(async () => {
    await migrate(drizzle(pool), { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) })
  })
  afterAll(async () => { await pool.end() })

  it('lists all historical terms in order while enforcing owner visibility after indexed assembly', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = randomUUID()
    const owner: RicherActor = { ...actor, authUserId: `list-owner-${suffix}`, role: 'sales', isPlatformAdmin: false }
    const other: RicherActor = { ...owner, authUserId: `list-other-${suffix}` }
    const customer = await repository.createParty({ name: `List customer ${suffix}`, roles: ['customer'] }, actor)
    const supplier = await repository.createParty({ name: `List supplier ${suffix}`, roles: ['supplier'] }, actor)
    const category = await repository.createCategory(`List category ${suffix}`, actor)
    const product = await repository.createProduct({ name: `List product ${suffix}`, categoryId: category.id }, actor)
    const terms: LegacyDealFixtureInput['terms'] = { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '10', saleUnitPrice: '20', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered', directCosts: [{ label: 'First cost', amount: '3' }, { label: 'Second cost', amount: '4' }] }
    const options = { legacyFixture: createPostgresLegacyFixture(pool) }
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: owner.authUserId, committedQuantity: '10', executionStartDate: '2026-01-01', executionEndDate: '2026-12-31', currency: 'CNY', terms }, actor, options)
    await appendLegacyTestTerms(repository, deal.id, { ...terms, saleUnitPrice: '25', directCosts: [] }, actor, options)
    const rows = await repository.listDeals(owner)
    expect(rows).toHaveLength(1)
    expect(rows[0].terms.map(term => [term.version, term.saleUnitPrice])).toEqual([[1, '20.000000'], [2, '25.000000']])
    expect(rows[0].terms[0].directCosts.map(cost => cost.label).sort()).toEqual(['First cost', 'Second cost'])
    expect(rows[0].terms[1].directCosts).toEqual([])
    expect(await repository.listDeals(other)).toEqual([])
    expect(await repository.getDeal(deal.id, other)).toBeNull()
    const app = createApp({ profileRepository: new PostgresProfileRepository(pool), businessRepository: repository, documentStorage: new MemoryDocumentStorage(), auth: { authOverride: owner } })
    const response = await request(await httpServers.listen(app)).get('/api/trade-deals').expect(200)
    expect(response.body.tradeDeals.map((row: { id: string }) => row.id)).toEqual([deal.id])
    expect(response.body.tradeDeals[0].contractClosureStatus.relationship).toBe('missing_direction')
  })

  it('rejects implicit customer assignment when a same-name customer group is inactive', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const name = `停用客户集团-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const group = await repository.createCustomerGroup({ name }, actor)
    await repository.updateCustomerGroup(group.id, { name, status: 'inactive' }, actor)

    await expect(repository.createParty({ name, roles: ['customer'] }, actor)).rejects.toMatchObject({
      status: 400,
      message: '客户往来单位必须归属启用的客户集团',
    })
  })

  it('keeps a customer title when it is referenced only by a historical contract revision', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const customer = await repository.createParty({ name: `客户抬头历史客户-${suffix}`, roles: ['customer'] }, actor)
    const title = await repository.createCustomerTitle({ customerPartyId: customer.id, name: `客户抬头历史记录-${suffix}`, taxId: `TITLE-HISTORY-${suffix}` }, actor)
    const category = await repository.createCategory(`客户抬头历史品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `客户抬头历史品名-${suffix}`, categoryId: category.id }, actor)
    const entity = await repository.createOwnEntity({ name: `客户抬头历史主体-${suffix}` }, actor)
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const contract = await repository.createLegalContract({ dealId: deal.id, direction: 'sale', contractStructure: 'complete', ownEntityId: entity.id, partyId: customer.id, contractNumber: `SO-TITLE-HISTORY-${suffix}`, currency: 'CNY', quantity: '1.000', quantityUnit: '吨', unitPrice: '2', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'delivered', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, actor)
    await pool.query('update legal_contract_revisions set customer_title_id=$2 where contract_id=$1 and revision_number=1', [contract.id, title.id])

    await expect(repository.deleteCustomerTitle(title.id, actor)).rejects.toMatchObject({ status: 409, message: '客户抬头已有合同引用，不能删除' })
    expect((await pool.query<{ customer_title_id: string | null }>('select customer_title_id from legal_contracts where id=$1', [contract.id])).rows).toEqual([{ customer_title_id: null }])
    expect((await pool.query<{ customer_title_id: string | null }>('select customer_title_id from legal_contract_revisions where contract_id=$1 and revision_number=1', [contract.id])).rows).toEqual([{ customer_title_id: title.id }])
  })

  it('persists business portfolios, enforces same-group assignment, archive guards, and sales-scoped counts', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const group = await repository.createCustomerGroup({ name: `业务组集团-${suffix}` }, actor)
    const otherGroup = await repository.createCustomerGroup({ name: `其他业务组集团-${suffix}` }, actor)
    const portfolio = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: '食品业务组' }, actor)
    const second = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: '渠道业务组' }, actor)
    const otherPortfolio = await repository.createBusinessPortfolio({ customerGroupId: otherGroup.id, name: '食品业务组' }, actor)
    await expect(repository.createBusinessPortfolio({ customerGroupId: group.id, name: portfolio.name }, actor)).rejects.toMatchObject({ status: 409 })
    const customer = await repository.createParty({ name: `业务组客户-${suffix}`, customerGroupId: group.id, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`业务组品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `业务组品名-${suffix}`, categoryId: category.id }, actor)
    const owner: RicherActor = { authUserId: `portfolio-owner-${suffix}`, username: 'portfolio-owner', displayName: '业务组负责人', role: 'sales', isPlatformAdmin: false }
    const otherSales: RicherActor = { authUserId: `portfolio-other-${suffix}`, username: 'portfolio-other', displayName: '其他负责人', role: 'sales', isPlatformAdmin: false }
    const deal = await repository.createDeal({ productId: product.id, businessPortfolioId: portfolio.id, customerGroupId: group.id, customerPartyId: customer.id, ownerAuthUserId: owner.authUserId }, actor)
    expect(deal).toMatchObject({ customerGroupId: group.id, businessPortfolioId: portfolio.id, businessPortfolioName: portfolio.name })
    expect(await repository.listBusinessPortfolios(owner)).toContainEqual(expect.objectContaining({ id: portfolio.id, dealCount: 1, activeDealCount: 1 }))
    expect(await repository.listBusinessPortfolios(otherSales)).toEqual([])
    const ownerEmptyPortfolio = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: '负责人待建业务' }, owner)
    expect(await repository.listBusinessPortfolios(owner)).toContainEqual(expect.objectContaining({ id: ownerEmptyPortfolio.id, dealCount: 0, activeDealCount: 0 }))
    expect(await repository.listBusinessPortfolios(otherSales)).toEqual([])
    await repository.createDeal({ productId: product.id, businessPortfolioId: ownerEmptyPortfolio.id, customerPartyId: customer.id, ownerAuthUserId: otherSales.authUserId }, actor)
    expect(await repository.listBusinessPortfolios(owner)).not.toContainEqual(expect.objectContaining({ id: ownerEmptyPortfolio.id }))
    expect(await repository.listBusinessPortfolios(otherSales)).toContainEqual(expect.objectContaining({ id: ownerEmptyPortfolio.id, dealCount: 1, activeDealCount: 1 }))
    await expect(repository.updateDeal(deal.id, { businessPortfolioId: otherPortfolio.id }, owner)).rejects.toMatchObject({ status: 409, message: '业务只能移动到同一客户集团的业务组' })
    await expect(pool.query('update trade_deals set customer_group_id=null where id=$1', [deal.id])).rejects.toMatchObject({ code: '23514' })
    await expect(pool.query('update trade_deals set customer_group_id=$2 where id=$1', [deal.id, otherGroup.id])).rejects.toMatchObject({ code: '23503' })
    await expect(repository.updateDeal(deal.id, { businessPortfolioId: second.id }, owner)).resolves.toMatchObject({ businessPortfolioId: second.id, customerGroupId: group.id })
    await repository.updateBusinessPortfolio(portfolio.id, { name: '食品业务组（归档）', status: 'archived' }, actor)
    await expect(repository.createDeal({ productId: product.id, businessPortfolioId: portfolio.id, ownerAuthUserId: owner.authUserId }, actor)).rejects.toMatchObject({ status: 400, message: '请选择启用的业务组' })
    await expect(repository.updateDeal(deal.id, { businessPortfolioId: portfolio.id }, owner)).rejects.toMatchObject({ status: 409, message: '归档业务组不能接收业务' })
    await expect(repository.updateCustomerGroup(otherGroup.id, { name: otherGroup.name, status: 'inactive' }, actor)).rejects.toMatchObject({ status: 409, message: '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用' })
    await repository.updateBusinessPortfolio(otherPortfolio.id, { name: otherPortfolio.name, status: 'archived' }, actor)
    await expect(repository.updateCustomerGroup(otherGroup.id, { name: otherGroup.name, status: 'inactive' }, actor)).resolves.toMatchObject({ status: 'inactive' })
    await expect(repository.updateBusinessPortfolio(otherPortfolio.id, { name: otherPortfolio.name, status: 'active' }, actor)).rejects.toMatchObject({ status: 409, message: '停用客户集团下的业务组不能启用' })
  })

  it('backfills 0027 portfolios by customer group and category without duplicating or rewriting evidence', async () => {
    expect(businessPortfolioBackfillStatements).toHaveLength(2)
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const groupA = await repository.createCustomerGroup({ name: `回填集团甲-${suffix}` }, actor)
    const groupB = await repository.createCustomerGroup({ name: `回填集团乙-${suffix}` }, actor)
    const categoryA = await repository.createCategory(`回填品类甲-${suffix}`, actor)
    const categoryB = await repository.createCategory(`回填品类乙-${suffix}`, actor)
    const productA = await repository.createProduct({ name: `回填品名甲-${suffix}`, categoryId: categoryA.id }, actor)
    const supplier = await repository.createParty({ name: `回填证据供应商-${suffix}`, roles: ['supplier'] }, actor)
    const dealIds = [`legacy-a1-${suffix}`, `legacy-a2-${suffix}`, `legacy-b-${suffix}`, `legacy-c-${suffix}`, `legacy-null-${suffix}`]
    await pool.query(
      `insert into trade_deals(id,code,category_id,customer_group_id,owner_auth_user_id) values
       ($1,$2,$3,$4,$11),($5,$6,$3,$4,$11),($7,$8,$9,$4,$11),($10,$12,$3,$13,$11),($14,$15,$3,null,$11)`,
      [dealIds[0], `LEGACY-A1-${suffix}`, categoryA.id, groupA.id, dealIds[1], `LEGACY-A2-${suffix}`, dealIds[2], `LEGACY-B-${suffix}`, categoryB.id, dealIds[3], actor.authUserId, `LEGACY-C-${suffix}`, groupB.id, dealIds[4], `LEGACY-NULL-${suffix}`]
    )
    const evidenceId = `legacy-evidence-${suffix}`
    await pool.query('update trade_deals set product_id=$2 where id=$1', [dealIds[0], productA.id])
    await pool.query("insert into legal_contracts(id,deal_id,direction,contract_structure,party_id,contract_number,owner_auth_user_id) values($1,$2,'purchase','framework',$3,$4,$5)", [evidenceId, dealIds[0], supplier.id, `PO-LEGACY-${suffix}`, actor.authUserId])
    const evidenceBefore = (await pool.query<{ id: string; deal_id: string }>('select id,deal_id from legal_contracts where id=$1', [evidenceId])).rows

    for (const statement of businessPortfolioBackfillStatements) await pool.query(statement)
    const firstMappings = (await pool.query<{ id: string; customer_group_id: string | null; business_portfolio_id: string | null }>('select id,customer_group_id,business_portfolio_id from trade_deals where id=any($1::text[]) order by id', [dealIds])).rows
    const firstPortfolios = (await pool.query<{ id: string; customer_group_id: string; name: string }>("select id,customer_group_id,name from business_portfolios where created_by_auth_user_id='migration:0027' and customer_group_id=any($1::text[]) order by customer_group_id,name", [[groupA.id, groupB.id]])).rows
    expect(firstPortfolios).toHaveLength(3)
    const mapping = new Map(firstMappings.map((row) => [row.id, row.business_portfolio_id]))
    expect(mapping.get(dealIds[0])).toBeTruthy()
    expect(mapping.get(dealIds[1])).toBe(mapping.get(dealIds[0]))
    expect(mapping.get(dealIds[2])).not.toBe(mapping.get(dealIds[0]))
    expect(mapping.get(dealIds[3])).not.toBe(mapping.get(dealIds[0]))
    expect(mapping.get(dealIds[4])).toBeNull()

    for (const statement of businessPortfolioBackfillStatements) await pool.query(statement)
    expect((await pool.query('select id,customer_group_id,business_portfolio_id from trade_deals where id=any($1::text[]) order by id', [dealIds])).rows).toEqual(firstMappings)
    expect((await pool.query("select id,customer_group_id,name from business_portfolios where created_by_auth_user_id='migration:0027' and customer_group_id=any($1::text[]) order by customer_group_id,name", [[groupA.id, groupB.id]])).rows).toEqual(firstPortfolios)
    expect((await pool.query('select id,deal_id from legal_contracts where id=$1', [evidenceId])).rows).toEqual(evidenceBefore)
  })

  it('deletes unused master data while preserving referenced records', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const group = await repository.createCustomerGroup({ name: `删除主数据集团-${suffix}` }, actor)
    const portfolio = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: `删除主数据业务组-${suffix}` }, actor)
    const party = await repository.createParty({ name: `删除主数据单位-${suffix}`, roles: ['supplier'] }, actor)
    const entity = await repository.createOwnEntity({ name: `删除主数据主体-${suffix}` }, actor)
    const category = await repository.createCategory(`删除主数据品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `删除主数据产品-${suffix}`, categoryId: category.id }, actor)

    await expect(repository.deleteCategory(category.id, actor)).rejects.toMatchObject({ status: 409, message: '品类已有产品或业务引用，不能删除' })
    await expect(repository.deleteProduct(product.id, actor)).resolves.toBeUndefined()
    await expect(repository.deleteCategory(category.id, actor)).resolves.toBeUndefined()
    await expect(repository.deleteParty(party.id, actor)).resolves.toBeUndefined()
    await expect(repository.deleteOwnEntity(entity.id, actor)).resolves.toBeUndefined()
    await expect(repository.deleteBusinessPortfolio(portfolio.id, actor)).resolves.toBeUndefined()
    await expect(repository.deleteCustomerGroup(group.id, actor)).resolves.toBeUndefined()
    expect(await repository.listAudit(actor)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'product.deleted', targetId: product.id }),
      expect.objectContaining({ action: 'business_portfolio.deleted', targetId: portfolio.id }),
      expect.objectContaining({ action: 'customer_group.deleted', targetId: group.id }),
    ]))
  })

  it('keeps closed business references when a business portfolio deletion is rejected', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const group = await repository.createCustomerGroup({ name: `业务组删除拦截集团-${suffix}` }, actor)
    const category = await repository.createCategory(`业务组删除拦截品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `业务组删除拦截品名-${suffix}`, categoryId: category.id }, actor)
    const portfolio = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: `业务组删除拦截-${suffix}` }, actor)
    const deal = await createTestDeal(repository, { productId: product.id, customerGroupId: group.id, businessPortfolioId: portfolio.id, ownerAuthUserId: actor.authUserId }, actor)
    await repository.archiveDeal(deal.id, actor)

    await expect(repository.deleteBusinessPortfolio(portfolio.id, actor)).rejects.toMatchObject({ status: 409, message: '业务组已有业务引用，不能删除' })
    expect((await pool.query<{ status: string; business_portfolio_id: string }>('select status,business_portfolio_id from trade_deals where id=$1', [deal.id])).rows).toEqual([{ status: 'closed', business_portfolio_id: portfolio.id }])
    expect((await pool.query<{ id: string }>('select id from business_portfolios where id=$1', [portfolio.id])).rows).toEqual([{ id: portfolio.id }])
  })

  it('serializes own-entity deletion against contract creation without surfacing a foreign-key error', async () => {
    const deleteRepository = new PostgresRicherBusinessRepository(pool)
    const contractRepository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await deleteRepository.createParty({ name: `主体并发供应商-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await deleteRepository.createParty({ name: `主体并发客户-${suffix}`, roles: ['customer'] }, actor)
    const entity = await deleteRepository.createOwnEntity({ name: `主体并发自有主体-${suffix}` }, actor)
    const category = await deleteRepository.createCategory(`主体并发品类-${suffix}`, actor)
    const product = await deleteRepository.createProduct({ name: `主体并发产品-${suffix}`, categoryId: category.id }, actor)
    const deal = await createTestDeal(deleteRepository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const blocker = await pool.connect()
    let blockerCommitted = false

    try {
      await blocker.query('begin')
      await blocker.query('select id from own_entities where id=$1 for update', [entity.id])
      const deletion = deleteRepository.deleteOwnEntity(entity.id, actor)
      const creation = contractRepository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: entity.id, partyId: supplier.id, contractNumber: `PO-ENTITY-RACE-${suffix}` }, actor)

      let blockedWriters = 0
      for (let attempt = 0; attempt < 100 && blockedWriters < 2; attempt += 1) {
        blockedWriters = Number((await pool.query<{ count: string }>("select count(*)::text count from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock' and query like '%own_entities where id=%for update%'")).rows[0]!.count)
        if (blockedWriters < 2) await new Promise((resolve) => setTimeout(resolve, 10))
      }
      await blocker.query('commit')
      blockerCommitted = true

      const results = await Promise.allSettled([deletion, creation])
      expect(blockedWriters).toBeGreaterThanOrEqual(2)
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      const rejection = results.find((result) => result.status === 'rejected')
      expect(rejection).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ status: expect.any(Number) }) })
      if (rejection?.status === 'rejected') expect([400, 409]).toContain((rejection.reason as { status?: number }).status)
      const entityCount = Number((await pool.query<{ count: string }>('select count(*)::text count from own_entities where id=$1', [entity.id])).rows[0]!.count)
      const contractCount = Number((await pool.query<{ count: string }>('select count(*)::text count from legal_contracts where own_entity_id=$1', [entity.id])).rows[0]!.count)
      expect({ entityCount, contractCount }).toEqual(entityCount === 0 ? { entityCount: 0, contractCount: 0 } : { entityCount: 1, contractCount: 1 })
    } finally {
      if (!blockerCommitted) await blocker.query('rollback').catch(() => undefined)
      blocker.release()
    }
  })

  it('deletes only empty businesses without losing the deletion audit trail', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const customer = await repository.createParty({ name: `删除测试客户-${suffix}`, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`删除测试品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `删除测试品名-${suffix}`, categoryId: category.id }, actor)
    const empty = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)

    await expect(repository.deleteDeal(empty.id, actor)).resolves.toBeUndefined()
    await expect(repository.getDeal(empty.id, actor)).resolves.toBeNull()
    expect(await repository.listAudit(actor)).toContainEqual(expect.objectContaining({ action: 'trade_deal.deleted', targetId: empty.id }))

    const documented = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    await repository.insertDocument({ fileName: 'business.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: `delete-${suffix}`, storageKey: `delete-${suffix}`, linkedType: 'trade_deal', linkedId: documented.id, ownerAuthUserId: actor.authUserId }, actor)
    await expect(repository.deleteDeal(documented.id, actor)).rejects.toMatchObject({ status: 409, message: '业务已有合同、订单、费用、对账、核实利润或文件，不能删除' })
  })

  it('deletes a formal contract, its empty relationship, pricing evidence, and exclusively linked document metadata atomically', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await repository.createParty({ name: `删除合同供应商-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await repository.createParty({ name: `删除合同客户-${suffix}`, roles: ['customer'] }, actor)
    const ownEntity = await repository.createOwnEntity({ name: `删除合同主体-${suffix}` }, actor)
    const category = await repository.createCategory(`删除合同品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `删除合同品名-${suffix}`, categoryId: category.id }, actor)
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '10', quantityUnit: '吨', taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }
    const formal = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: `PO-DELETE-${suffix}`, unitPrice: '80', priceBasis: 'ex_works' }, actor)
    const sale = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, contractNumber: `SO-KEEP-${suffix}`, unitPrice: '100', priceBasis: 'delivered' }, actor)
    const storageKey = `contract-delete-${suffix}`
    await repository.insertDocument({ fileName: 'formal.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: storageKey, storageKey, linkedType: 'legal_contract', linkedId: formal.id, ownerAuthUserId: actor.authUserId, documentKind: 'main_contract' }, actor)
    await repository.insertDocument({ fileName: 'sale.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: `${storageKey}-sale`, storageKey: `${storageKey}-sale`, linkedType: 'legal_contract', linkedId: sale.id, ownerAuthUserId: actor.authUserId, documentKind: 'main_contract' }, actor)
    await repository.activateLegalContract(formal.id, actor)
    await repository.activateLegalContract(sale.id, actor)
    const link = await repository.createContractLink({ purchaseContractId: formal.id, saleContractId: sale.id }, actor)
    const basisIds = (await repository.listLegalContracts(actor)).find((contract) => contract.id === formal.id)?.executionBases?.map((basis) => basis.id) ?? []

    await expect(repository.deleteLegalContract(formal.id, actor)).resolves.toEqual([storageKey])
    expect(Number((await pool.query<{ count: string }>('select count(*)::text count from legal_contracts where id=$1', [formal.id])).rows[0]!.count)).toBe(0)
    expect(Number((await pool.query<{ count: string }>('select count(*)::text count from legal_contract_revisions where contract_id=$1', [formal.id])).rows[0]!.count)).toBe(0)
    expect(Number((await pool.query<{ count: string }>('select count(*)::text count from legal_contracts where id=$1', [sale.id])).rows[0]!.count)).toBe(1)
    expect(Number((await pool.query<{ count: string }>('select count(*)::text count from contract_links where id=$1', [link.id])).rows[0]!.count)).toBe(0)
    expect(Number((await pool.query<{ count: string }>('select count(*)::text count from execution_bases where id=any($1::text[])', [basisIds])).rows[0]!.count)).toBe(0)
    expect(Number((await pool.query<{ count: string }>('select count(*)::text count from price_intervals where basis_id=any($1::text[])', [basisIds])).rows[0]!.count)).toBe(0)
    expect(Number((await pool.query<{ count: string }>('select count(*)::text count from documents where storage_key=$1', [storageKey])).rows[0]!.count)).toBe(0)
    expect(await repository.listAudit(actor)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'contract_link.deleted', targetId: link.id }),
      expect.objectContaining({ action: 'legal_contract.deleted', targetId: formal.id }),
    ]))

    await repository.reviseLegalContract(sale.id, { amendmentType: 'termination', changeReason: '双方终止', contractNumber: sale.contractNumber }, actor)
    await expect(repository.deleteLegalContract(sale.id, actor)).rejects.toMatchObject({ status: 409, message: '终止或解约合同属于法律历史，不能删除' })
  })

  it('serializes draft-contract deletion against supporting-document insertion without orphaning metadata', async () => {
    const deleteRepository = new PostgresRicherBusinessRepository(pool)
    const documentRepository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await deleteRepository.createParty({ name: `并发合同供应商-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await deleteRepository.createParty({ name: `并发合同客户-${suffix}`, roles: ['customer'] }, actor)
    const ownEntity = await deleteRepository.createOwnEntity({ name: `并发合同主体-${suffix}` }, actor)
    const category = await deleteRepository.createCategory(`并发合同品类-${suffix}`, actor)
    const product = await deleteRepository.createProduct({ name: `并发合同品名-${suffix}`, categoryId: category.id }, actor)
    const deal = await createTestDeal(deleteRepository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const draft = await deleteRepository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: `PO-RACE-${suffix}` }, actor)
    const storageKey = `contract-race-${suffix}`
    const blocker = await pool.connect()
    let blockerCommitted = false

    try {
      await blocker.query('begin')
      await blocker.query('select id from legal_contracts where id=$1 for update', [draft.id])
      const deletion = deleteRepository.deleteLegalContract(draft.id, actor)
      const insertion = documentRepository.insertDocument({ fileName: 'race.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: storageKey, storageKey, linkedType: 'legal_contract', linkedId: draft.id, ownerAuthUserId: actor.authUserId, documentKind: 'supporting' }, actor)

      let blockedWriters = 0
      for (let attempt = 0; attempt < 100 && blockedWriters < 2; attempt += 1) {
        blockedWriters = Number((await pool.query<{ count: string }>("select count(*)::text count from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock' and query like '%legal_contracts lc join trade_deals td%for update of lc%'")).rows[0]!.count)
        if (blockedWriters < 2) await new Promise((resolve) => setTimeout(resolve, 10))
      }
      await blocker.query('commit')
      blockerCommitted = true
      const [deletionResult, insertionResult] = await Promise.allSettled([deletion, insertion])

      expect(blockedWriters).toBeGreaterThanOrEqual(2)
      expect(deletionResult.status).toBe('fulfilled')
      if (insertionResult.status === 'rejected') expect(insertionResult.reason).toMatchObject({ status: 404 })
      expect(Number((await pool.query<{ count: string }>("select count(*)::text count from document_links where linked_type='legal_contract' and linked_id=$1", [draft.id])).rows[0]!.count)).toBe(0)
      expect(Number((await pool.query<{ count: string }>('select count(*)::text count from documents where storage_key=$1', [storageKey])).rows[0]!.count)).toBe(0)
    } finally {
      if (!blockerCommitted) await blocker.query('rollback').catch(() => undefined)
      blocker.release()
    }
  })

  it('serializes business deletion against direct document insertion without orphaning links', async () => {
    const deleteRepository = new PostgresRicherBusinessRepository(pool)
    const documentRepository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const customer = await deleteRepository.createParty({ name: `并发删除客户-${suffix}`, roles: ['customer'] }, actor)
    const category = await deleteRepository.createCategory(`并发删除品类-${suffix}`, actor)
    const product = await deleteRepository.createProduct({ name: `并发删除品名-${suffix}`, categoryId: category.id }, actor)
    const deal = await createTestDeal(deleteRepository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const storageKey = `delete-race-${suffix}`
    const blocker = await pool.connect()
    let blockerCommitted = false

    try {
      await blocker.query('begin')
      await blocker.query('select id from trade_deals where id=$1 for update', [deal.id])
      const deletion = deleteRepository.deleteDeal(deal.id, actor)
      const insertion = documentRepository.insertDocument({ fileName: 'race.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: storageKey, storageKey, linkedType: 'trade_deal', linkedId: deal.id, ownerAuthUserId: actor.authUserId }, actor)

      let blockedWriters = 0
      for (let attempt = 0; attempt < 100 && blockedWriters < 2; attempt += 1) {
        blockedWriters = Number((await pool.query<{ count: string }>("select count(*)::text count from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock' and query like '%trade_deals td where%'")).rows[0]!.count)
        if (blockedWriters < 2) await new Promise((resolve) => setTimeout(resolve, 10))
      }
      await blocker.query('commit')
      blockerCommitted = true

      const results = await Promise.allSettled([deletion, insertion])
      expect(blockedWriters).toBeGreaterThanOrEqual(2)
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      const dealCount = Number((await pool.query<{ count: string }>('select count(*)::text count from trade_deals where id=$1', [deal.id])).rows[0]!.count)
      const linkCount = Number((await pool.query<{ count: string }>("select count(*)::text count from document_links where linked_type='trade_deal' and linked_id=$1", [deal.id])).rows[0]!.count)
      const documentCount = Number((await pool.query<{ count: string }>('select count(*)::text count from documents where storage_key=$1', [storageKey])).rows[0]!.count)

      if (results[0].status === 'fulfilled') {
        expect(results[1]).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ status: 404 }) })
        expect({ dealCount, linkCount, documentCount }).toEqual({ dealCount: 0, linkCount: 0, documentCount: 0 })
      } else {
        expect(results[0]).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ status: 409 }) })
        expect({ dealCount, linkCount, documentCount }).toEqual({ dealCount: 1, linkCount: 1, documentCount: 1 })
      }
    } finally {
      if (!blockerCommitted) await blocker.query('rollback').catch(() => undefined)
      blocker.release()
    }
  })

  it('updates the current PostgreSQL contract draft without appending a revision', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await repository.createParty({ name: `草稿供应商-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await repository.createParty({ name: `草稿客户-${suffix}`, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`草稿品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `草稿品名-${suffix}`, categoryId: category.id }, actor)
    const ownEntity = await repository.createOwnEntity({ name: `草稿主体-${suffix}` }, actor)
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const draft = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'complete', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: `PO-DRAFT-${suffix}`, currency: 'CNY', quantity: '10', quantityUnit: '吨', unitPrice: '80', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, actor)
    const updated = await repository.updateDraftLegalContract(draft.id, { contractNumber: `PO-DRAFT-A-${suffix}`, ownEntityId: ownEntity.id, partyId: supplier.id, currency: 'CNY', quantity: '12', quantityUnit: '吨', unitPrice: '82', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'delivered', paymentDays: 45, executionStartDate: '2026-08-02', executionEndDate: '2026-09-01' }, actor)
    expect(updated).toMatchObject({ status: 'draft', currentRevision: 1, contractNumber: `PO-DRAFT-A-${suffix}`, quantity: '12.000', unitPrice: '82.000000', priceBasis: 'delivered', revisions: [expect.objectContaining({ revisionNumber: 1, contractNumber: `PO-DRAFT-A-${suffix}` })] })
    expect(Number((await pool.query<{ count: string }>('select count(*)::text count from legal_contract_revisions where contract_id=$1', [draft.id])).rows[0]!.count)).toBe(1)
  })

  it('persists a framework contract and binds each quotation to its commercial revision', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await repository.createParty({ name: `框架供应商-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await repository.createParty({ name: `框架客户-${suffix}`, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`框架品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `框架合同品名-${suffix}`, categoryId: category.id }, actor)
    const secondProduct = await repository.createProduct({ name: `框架合同第二品名-${suffix}`, categoryId: category.id }, actor)
    const ownEntity = await repository.createOwnEntity({ name: `框架主体-${suffix}` }, actor)
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const framework = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: `PO-FRAMEWORK-${suffix}`, productIds: [product.id, secondProduct.id] }, actor)
    expect(framework).toMatchObject({ productIds: [product.id, secondProduct.id], revisions: [expect.objectContaining({ productIds: [product.id, secondProduct.id] })] })
    const main = await repository.insertDocument({ fileName: 'framework.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: `framework-${suffix}`, storageKey: `framework-${suffix}`, linkedType: 'legal_contract', linkedId: framework.id, ownerAuthUserId: actor.authUserId, documentKind: 'main_contract' }, actor)
    await expect(repository.activateLegalContract(framework.id, actor)).resolves.toMatchObject({ status: 'effective', entryStatus: 'completed', executionStatus: 'no_basis' })
    const revised = await repository.reviseLegalContract(framework.id, { amendmentType: 'content_update', changeReason: '补充报价', contractNumber: framework.contractNumber, productIds: [secondProduct.id, product.id], currency: 'CNY', quantity: '20', quantityUnit: '吨', unitPrice: '80', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, actor, { fileName: 'quotation.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: `quotation-${suffix}`, storageKey: `quotation-${suffix}`, documentKind: 'addendum' })
    expect(revised.productIds).toEqual([secondProduct.id, product.id])
    expect(revised.revisions[0]?.productIds).toEqual([product.id, secondProduct.id])
    expect(revised.revisions.at(-1)?.productIds).toEqual([secondProduct.id, product.id])
    await pool.query("update legal_contracts set contract_structure='complete' where id=$1", [framework.id])
    await pool.query(frameworkRecoveryMigration)
    const restarted = new PostgresRicherBusinessRepository(pool)
    const documents = await restarted.listDocuments(actor)
    const persistedFramework = (await restarted.listLegalContracts(actor)).find(row => row.id === framework.id)
    expect(main.contractRevisionId).toBe(framework.revisions[0]!.id)
    expect(documents.find(document => document.storageKey === `quotation-${suffix}`)).toMatchObject({ contractRevisionId: revised.revisions.at(-1)!.id, documentKind: 'addendum' })
    expect(persistedFramework).toMatchObject({ productIds: [secondProduct.id, product.id], revisions: [expect.objectContaining({ productIds: [product.id, secondProduct.id] }), expect.objectContaining({ productIds: [secondProduct.id, product.id] })] })
    await expect(restarted.listLegalContracts(actor)).resolves.toContainEqual(expect.objectContaining({ id: framework.id, status: 'effective', entryStatus: 'completed', executionStatus: 'no_basis', contractStructure: 'framework', unitPrice: '80.000000' }))
    await pool.query("update legal_contract_revisions set change_reason='历史合同迁移' where id=$1", [framework.revisions[0]!.id])
    await pool.query("update legal_contracts set contract_structure='complete' where id=$1", [framework.id])
    await pool.query(frameworkRecoveryMigration)
    expect((await restarted.listLegalContracts(actor)).find(row => row.id === framework.id)?.contractStructure).toBe('complete')
  })

  it('backfills quantity units for existing contracts and revisions with the actual 0020 SQL', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await repository.createParty({ name: `升级供应商-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await repository.createParty({ name: `升级客户-${suffix}`, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`升级品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `升级品名-${suffix}`, categoryId: category.id }, actor)
    await pool.query('update products set unit=$2 where id=$1', [product.id, 'KG'])
    const ownEntity = await repository.createOwnEntity({ name: `升级主体-${suffix}` }, actor)
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const contract = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'complete', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: `PO-UPGRADE-${suffix}`, currency: 'CNY', quantity: '10', quantityUnit: 'KG', unitPrice: '8', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'ex_works', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }, actor)
    await pool.query('update legal_contracts set quantity_unit=null where id=$1', [contract.id])
    await pool.query('update legal_contract_revisions set quantity_unit=null where contract_id=$1', [contract.id])
    const backfillStatements = contractPricingMigration.split('--> statement-breakpoint').map(statement => statement.trim()).filter(statement => statement.startsWith('UPDATE '))
    expect(backfillStatements).toHaveLength(2)
    for (const statement of backfillStatements) await pool.query(statement)
    expect((await pool.query<{ quantity_unit: string | null }>('select quantity_unit from legal_contracts where id=$1', [contract.id])).rows[0]?.quantity_unit).toBe('KG')
    expect((await pool.query<{ quantity_unit: string | null }>('select quantity_unit from legal_contract_revisions where contract_id=$1', [contract.id])).rows[0]?.quantity_unit).toBe('KG')
  })

  it('backfills legacy contract and revision products with the actual 0025 SQL', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await repository.createParty({ name: `产品升级供应商-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await repository.createParty({ name: `产品升级客户-${suffix}`, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`产品升级品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `产品升级品名-${suffix}`, categoryId: category.id }, actor)
    const ownEntity = await repository.createOwnEntity({ name: `产品升级主体-${suffix}` }, actor)
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const contract = await repository.createLegalContract({ dealId: deal.id, direction: 'purchase', contractStructure: 'framework', ownEntityId: ownEntity.id, partyId: supplier.id, contractNumber: `PO-PRODUCT-UPGRADE-${suffix}` }, actor)
    await pool.query('delete from legal_contract_revision_products where contract_revision_id in (select id from legal_contract_revisions where contract_id=$1)', [contract.id])
    await pool.query('delete from legal_contract_products where contract_id=$1', [contract.id])
    const guardStatements = contractProductsMigration.split('--> statement-breakpoint').map(statement => statement.trim()).filter(statement => statement.startsWith('DO $$'))
    expect(guardStatements).toHaveLength(1)
    await pool.query('update trade_deals set product_id=null where id=$1', [deal.id])
    await expect(pool.query(guardStatements[0]!)).rejects.toThrow(/backfill the business product manually before retrying/)
    expect((await pool.query<{ count: string }>('select count(*)::text count from legal_contract_products where contract_id=$1', [contract.id])).rows[0]?.count).toBe('0')
    await pool.query('update trade_deals set product_id=$2 where id=$1', [deal.id, product.id])
    await expect(pool.query(guardStatements[0]!)).resolves.toBeDefined()
    const backfillStatements = contractProductsMigration.split('--> statement-breakpoint').map(statement => statement.trim()).filter(statement => statement.startsWith('INSERT INTO'))
    expect(backfillStatements).toHaveLength(2)
    for (const statement of backfillStatements) await pool.query(statement)
    const restarted = new PostgresRicherBusinessRepository(pool)
    const backfilled = (await restarted.listLegalContracts(actor)).find(row => row.id === contract.id)
    expect(backfilled).toMatchObject({ productIds: [product.id], revisions: [expect.objectContaining({ productIds: [product.id] })] })
  })

  it('allocates a non-divisible total price to exact cents across persisted executions', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await repository.createParty({ name: `总价供应商-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await repository.createParty({ name: `总价客户-${suffix}`, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`总价品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `总价品名-${suffix}`, categoryId: category.id }, actor)
    const ownEntity = await repository.createOwnEntity({ name: `总价主体-${suffix}` }, actor)
    const deal = await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY' as const, quantity: '3', quantityUnit: '箱', pricingMode: 'total_amount' as const, taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 0, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }
    const purchase = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: `PO-TOTAL-${suffix}`, totalAmount: '1', priceBasis: 'ex_works' }, actor)
    const sale = await repository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, contractNumber: `SO-TOTAL-${suffix}`, totalAmount: '2', priceBasis: 'delivered' }, actor)
    for (const contract of [purchase, sale]) {
      await repository.insertDocument({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: `${contract.id}-main`, storageKey: `${contract.id}-main`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: actor.authUserId, documentKind: 'main_contract' }, actor)
      await repository.activateLegalContract(contract.id, actor)
    }
    await repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: sale.id }, actor)
    for (let index = 1; index <= 3; index += 1) {
      await repository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: `2026-08-1${index}`, quantity: '1', idempotencyKey: `pg-total-${suffix}-${index}` }, actor)
    }
    const executions = await new PostgresRicherBusinessRepository(pool).listExecutions(actor, deal.id)
    expect(executions).toHaveLength(3)
    expect(executions.reduce((total, row) => total + Number(row.profitSnapshot.purchaseCostAmount), 0)).toBe(1)
    expect(executions.reduce((total, row) => total + Number(row.profitSnapshot.revenueAmount), 0)).toBe(2)
    expect(executions.some(row => row.profitSnapshot.purchaseCostAmount === '0.34')).toBe(true)
  })

  it('persists the complete first slice across repository instances', async () => {
    const profiles = new PostgresProfileRepository(pool)
    const firstRepository = new PostgresRicherBusinessRepository(pool)
    const app = createApp({ profileRepository: profiles, businessRepository: firstRepository, documentStorage: new MemoryDocumentStorage(), auth: { authOverride: actor } })
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const ownerAuthUserId = `integration-owner-${suffix}`
    await profiles.provision({ authUserId: ownerAuthUserId, displayName: '集成测试业务员', defaultRole: 'sales', targetIsPlatformAdmin: false, actor })
    // Shared master records are now provisioned by Folio. Seed existing app identities
    // in this persistence fixture; keep the retired public write endpoint closed.
    await request(await httpServers.listen(app)).post('/api/parties').send({ name: `集成上游-${suffix}`, roles: ['supplier'] }).expect(409)
    const supplier = await firstRepository.createParty({ name: `集成上游-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await firstRepository.createParty({ name: `集成下游-${suffix}`, roles: ['customer'] }, actor)
    const businessPortfolio = (await request(await httpServers.listen(app)).post('/api/business-portfolios').send({ customerGroupId: customer.customerGroupId, name: `集成业务组-${suffix}` }).expect(201)).body.businessPortfolio
    const category = (await request(await httpServers.listen(app)).post('/api/categories').send({ name: `集成品类-${suffix}` }).expect(201)).body.category
    const product = await firstRepository.createProduct({ name: `集成品名-${suffix}`, categoryId: category.id }, actor)
    const ownEntity = await firstRepository.createOwnEntity({ name: `集成集团主体-${suffix}`, taxId: `INT-ENTITY-${suffix}` }, actor)
    const dealResponse = await request(await httpServers.listen(app)).post('/api/trade-deals').send({ productId: product.id, businessPortfolioId: businessPortfolio.id, customerPartyId: customer.id, ownerAuthUserId })
    expect(dealResponse.status, dealResponse.body?.message).toBe(201)
    const deal = dealResponse.body.tradeDeal
    const concurrentDeals = await Promise.all([
      createTestDeal(firstRepository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId }, actor),
      createTestDeal(firstRepository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId }, actor),
    ])
    expect(new Set([deal.code, ...concurrentDeals.map(row => row.code)]).size).toBe(3)
    const common = { dealId: deal.id, contractStructure: 'complete' as const, ownEntityId: ownEntity.id, currency: 'CNY', quantity: '10.000', quantityUnit: '吨', taxBasis: 'tax_inclusive', taxRate: '13', paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }
    const purchase = (await request(await httpServers.listen(app)).post('/api/legal-contracts').send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: `PO-${suffix}`, unitPrice: '8', priceBasis: 'ex_works' }).expect(201)).body.legalContract
    const sale = (await request(await httpServers.listen(app)).post('/api/legal-contracts').send({ ...common, direction: 'sale', partyId: customer.id, contractNumber: `SO-${suffix}`, unitPrice: '10', priceBasis: 'delivered' }).expect(201)).body.legalContract
    const activationSale = (await request(await httpServers.listen(app)).post('/api/legal-contracts').send({ ...common, direction: 'sale', partyId: customer.id, contractNumber: `SO-ACTIVATE-${suffix}`, unitPrice: '10', priceBasis: 'delivered' }).expect(201)).body.legalContract
    await request(await httpServers.listen(app)).post('/api/documents').send({ fileName: `${activationSale.contractNumber}.pdf`, mimeType: 'application/pdf', base64: Buffer.from('%PDF-activation').toString('base64'), linkedType: 'legal_contract', linkedId: activationSale.id, documentKind: 'main_contract' }).expect(201)
    const otherCustomer = await firstRepository.createParty({ name: `集成其他客户-${suffix}`, roles: ['customer'] }, actor)
    await pool.query('update trade_deals set customer_party_id=null,customer_group_id=null,business_portfolio_id=null where id=$1', [deal.id])
    await expect(firstRepository.createLegalContract({ ...common, direction: 'sale', partyId: customer.id, contractNumber: `SO-UNBOUND-${suffix}`, unitPrice: '10', priceBasis: 'delivered' }, actor)).rejects.toMatchObject({ status: 409 })
    await expect(firstRepository.reviseLegalContract(sale.id, { amendmentType: 'administrative', changeReason: '历史客户未补绑', contractNumber: sale.contractNumber }, actor)).rejects.toMatchObject({ status: 409 })
    await request(await httpServers.listen(app)).post(`/api/legal-contracts/${activationSale.id}/activate`).expect(409, { message: '历史业务必须先补绑客户集团，才能启用销售合同' })
    const otherPortfolio = await firstRepository.createBusinessPortfolio({ customerGroupId: otherCustomer.customerGroupId!, name: `集成其他业务组-${suffix}` }, actor)
    await expect(firstRepository.updateDeal(deal.id, { businessPortfolioId: otherPortfolio.id, customerPartyId: otherCustomer.id }, actor)).rejects.toMatchObject({ status: 409 })
    await pool.query('update legal_contract_revisions set party_id=$2 where contract_id=$1 and revision_number=1', [sale.id, otherCustomer.id])
    await expect(firstRepository.updateDeal(deal.id, { businessPortfolioId: businessPortfolio.id, customerPartyId: customer.id }, actor)).rejects.toMatchObject({ status: 409 })
    await pool.query('update legal_contract_revisions set party_id=$2 where contract_id=$1 and revision_number=1', [sale.id, customer.id])
    await expect(firstRepository.updateDeal(deal.id, { businessPortfolioId: businessPortfolio.id, customerPartyId: customer.id }, actor)).resolves.toMatchObject({ customerGroupId: customer.customerGroupId, businessPortfolioId: businessPortfolio.id })
    const ownerActor: RicherActor = { ...actor, authUserId: ownerAuthUserId, role: 'sales', isPlatformAdmin: false }
    await expect(firstRepository.updateDeal(deal.id, { productId: product.id }, ownerActor)).resolves.toMatchObject({ id: deal.id })
    await expect(firstRepository.updateDeal(deal.id, { productId: product.id }, { ...ownerActor, authUserId: `other-owner-${suffix}` })).rejects.toMatchObject({ status: 404 })
    for (const contract of [purchase, sale]) {
      await request(await httpServers.listen(app)).post('/api/documents').send({ fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', base64: Buffer.from('%PDF-integration').toString('base64'), linkedType: 'legal_contract', linkedId: contract.id, documentKind: 'main_contract' }).expect(201)
      await request(await httpServers.listen(app)).post(`/api/legal-contracts/${contract.id}/activate`).expect(200)
    }
    const contractLink = (await request(await httpServers.listen(app)).post('/api/contract-links').send({ purchaseContractId: purchase.id, saleContractId: sale.id }).expect(201)).body.contractLink
    expect((await request(await httpServers.listen(app)).get('/api/contract-links').expect(200)).body.contractLinks).toContainEqual(expect.objectContaining({ id: contractLink.id, purchaseContractId: purchase.id, saleContractId: sale.id }))
    await pool.query('update trade_deals set customer_party_id=null,customer_group_id=null,business_portfolio_id=null where id=$1', [deal.id])
    await expect(firstRepository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-05', quantity: '1', idempotencyKey: `unbound-order-${suffix}` }, actor)).rejects.toMatchObject({ status: 409 })
    await expect(firstRepository.createSettlementPeriod({ dealId: deal.id, contractId: sale.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, actor)).rejects.toMatchObject({ status: 409 })
    await expect(firstRepository.updateDeal(deal.id, { businessPortfolioId: businessPortfolio.id, customerPartyId: customer.id }, actor)).resolves.toMatchObject({ customerGroupId: customer.customerGroupId, businessPortfolioId: businessPortfolio.id })
    await request(await httpServers.listen(app)).patch(`/api/legal-contracts/${activationSale.id}`).send({ contractNumber: activationSale.contractNumber, ownEntityId: ownEntity.id, partyId: otherCustomer.id }).expect(200)
    expect((await firstRepository.listLegalContracts(actor, deal.id)).find(row => row.id === activationSale.id)).toMatchObject({
      partyId: otherCustomer.id,
      revisions: [expect.objectContaining({ partyId: otherCustomer.id })],
    })
    await request(await httpServers.listen(app)).post(`/api/legal-contracts/${activationSale.id}/activate`).expect(200)
    await pool.query('update legal_contracts set party_id=$2 where id=$1', [sale.id, otherCustomer.id])
    await expect(firstRepository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-05', quantity: '1', idempotencyKey: `mismatch-order-${suffix}` }, actor)).rejects.toMatchObject({ status: 400 })
    await expect(firstRepository.createSettlementPeriod({ dealId: deal.id, contractId: sale.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, actor)).rejects.toMatchObject({ status: 400 })
    await pool.query('update legal_contracts set party_id=$2 where id=$1', [sale.id, customer.id])
    const execution = (await request(await httpServers.listen(app)).post('/api/executions').set('Idempotency-Key', `execution-${suffix}`).send({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-05', quantity: '2' }).expect(201)).body.execution
    const frozenPurchaseRevisionId = execution.purchaseContractRevisionId
    const repricedPurchase = await firstRepository.reviseLegalContract(purchase.id, { amendmentType: 'content_update', changeReason: '新报价调价', contractNumber: purchase.contractNumber, unitPrice: '9' }, actor, { fileName: `purchase-quotation-${suffix}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: `purchase-quotation-${suffix}`, storageKey: `purchase-quotation-${suffix}`, documentKind: 'addendum' })
    expect(repricedPurchase.revisions.at(-1)!.id).not.toBe(frozenPurchaseRevisionId)
    await expect(firstRepository.reportingSummary(ownerActor, { customerGroupId: customer.customerGroupId, productId: product.id, month: '2026-08' })).resolves.toMatchObject({ scope: 'owner', executionCount: 1, portfolio: [expect.objectContaining({ dealId: deal.id })] })
    await expect(firstRepository.reportingSummary(ownerActor, { month: '2026-09' })).resolves.toMatchObject({ executionCount: 0, portfolio: [] })
    const revisedPurchase = await firstRepository.reviseLegalContract(purchase.id, { amendmentType: 'administrative', changeReason: '补充内部备注', contractNumber: purchase.contractNumber }, actor)
    const revisedSale = await firstRepository.reviseLegalContract(sale.id, { amendmentType: 'administrative', changeReason: '补充内部备注', contractNumber: sale.contractNumber }, actor)
    expect(revisedPurchase).toMatchObject({ executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', effectiveDate: '2026-08-01', expiryDate: '2026-08-31' })
    expect(revisedSale).toMatchObject({ executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', effectiveDate: '2026-08-01', expiryDate: '2026-08-31' })
    await expect(firstRepository.createExecution({ dealId: deal.id, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: '2026-08-06', quantity: '9', idempotencyKey: `revision-cap-${suffix}` }, actor)).rejects.toMatchObject({ status: 409 })
    const payable = await firstRepository.createSettlementPeriod({ dealId: deal.id, contractId: purchase.id, direction: 'payable', periodStart: '2026-08-01', periodEnd: '2026-08-10' }, actor)
    for (const [periodStart, periodEnd] of [['2026-08-01', '2026-08-10'], ['2026-08-05', '2026-08-15'], ['2026-08-02', '2026-08-08'], ['2026-08-01', '2026-08-31']]) {
      await expect(firstRepository.createSettlementPeriod({ dealId: deal.id, contractId: purchase.id, direction: 'payable', periodStart, periodEnd }, actor)).rejects.toMatchObject({ status: 409, message: '同一合同同方向的对账期间不能重叠' })
    }
    await expect(firstRepository.createSettlementPeriod({ dealId: deal.id, contractId: purchase.id, direction: 'payable', periodStart: '2026-08-11', periodEnd: '2026-08-31' }, actor)).resolves.toMatchObject({ contractId: purchase.id, periodStart: '2026-08-11' })
    await firstRepository.markSettlementUnderReview(payable.id, actor)
    await firstRepository.confirmSettlement(payable.id, { idempotencyKey: `payable-${suffix}` }, actor)
    const receivable = await firstRepository.createSettlementPeriod({ dealId: deal.id, contractId: sale.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, actor)
    await firstRepository.markSettlementUnderReview(receivable.id, actor)

    const restartedRepository = new PostgresRicherBusinessRepository(pool)
    expect(await restartedRepository.getDeal(deal.id, actor)).toMatchObject({ id: deal.id })
    expect(deal.code).toMatch(/^\d{8}-[A-Z0-9]+-\d{3}$/)
    expect((await restartedRepository.listExecutions(actor, deal.id))[0]).toMatchObject({ id: execution.id, purchaseContractId: purchase.id, saleContractId: sale.id, purchaseContractRevisionId: frozenPurchaseRevisionId, profitSnapshot: { contributionMarginAmount: '4.00' } })
    expect(await restartedRepository.reportingSummary({ ...actor, authUserId: ownerAuthUserId, role: 'sales' })).toMatchObject({
      estimatedContributionMarginRate: '20.00',
      portfolio: [expect.objectContaining({ dealId: deal.id, marginRate: '20.00' })],
      estimatedPeakCashOccupation: {
        currency: 'CNY', timezone: 'Asia/Shanghai', dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting', coverage: 'complete', peakAmount: '0.00', peakDate: null, observationStartDate: '2026-09-04', observationEndDate: '2026-09-09', peakComponents: [],
        timeline: [{ date: '2026-09-04', netFlowAmount: '20.00', cumulativePosition: '20.00' }, { date: '2026-09-09', netFlowAmount: '-16.00', cumulativePosition: '4.00' }],
        includedComponents: ['purchase_cost', 'sales_receipt'], excludedComponents: [], warnings: [],
      },
    })
  })

  it('serializes idempotent writes and settlement confirmation without losing evidence', async () => {
    const repository = new PostgresRicherBusinessRepository(pool)
    const legacyFixture = createPostgresLegacyFixture(pool)
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const supplier = await repository.createParty({ name: `并发上游-${suffix}`, roles: ['supplier'] }, actor)
    const customer = await repository.createParty({ name: `并发下游-${suffix}`, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`并发品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `并发品名-${suffix}`, categoryId: category.id }, actor)
    const createDeal = (code: string, committedQuantity: string, directCost = '0') => createTestDeal(repository, { code: `${code}-${suffix}`, productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId, committedQuantity, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered', directCosts: [{ label: '直接费用', amount: directCost }] } }, actor, { legacyFixture })
    const createEffectiveContract = async (dealId: string, number: string) => { const contract = await repository.createLegalContract({ dealId, direction: 'sale', contractStructure: 'complete', contractNumber: number, effectiveDate: '2026-08-01', expiryDate: '2026-08-31' }, actor); await repository.insertDocument({ fileName: `${number}.pdf`, mimeType: 'application/pdf', byteSize: 10, sha256: number, storageKey: `contract-${number}-${suffix}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: actor.authUserId, documentKind: 'main_contract' }, actor); await repository.activateLegalContract(contract.id, actor); return contract }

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
    await appendLegacyTestTerms(repository, versionedDeal.id, { taxBasis: versionOne.taxBasis, purchasePartyId: versionOne.purchasePartyId, salePartyId: versionOne.salePartyId, purchaseUnitPrice: versionOne.purchaseUnitPrice, saleUnitPrice: versionOne.saleUnitPrice, purchaseTaxRate: '9', saleTaxRate: '13', purchasePriceBasis: versionOne.purchasePriceBasis, salePriceBasis: versionOne.salePriceBasis, directCosts: [{ label: 'v2', amount: '6.00' }] }, actor, { legacyFixture })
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
    const ownedA = await createTestDeal(repository, { code: `OWNER-A-${suffix}`, productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesA.authUserId, committedQuantity: '1', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } }, actor, { legacyFixture })
    const ownedB = await createTestDeal(repository, { code: `OWNER-B-${suffix}`, productId: product.id, customerPartyId: customer.id, ownerAuthUserId: salesB.authUserId, committedQuantity: '1', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '2', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } }, actor, { legacyFixture })
    const ownedExecutionA = await repository.createExecution({ dealId: ownedA.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: `owner-a-${suffix}` }, salesA)
    const ownedExecutionB = await repository.createExecution({ dealId: ownedB.id, executionDate: '2026-08-10', quantity: '1', idempotencyKey: `owner-b-${suffix}` }, salesB)
    await expect(repository.createFreight({ carrierPartyId: carrier.id, reference: `SHARED-${suffix}`, amount: '10.00', executionIds: [ownedExecutionA.id, ownedExecutionB.id], idempotencyKey: `shared-${suffix}` }, actor)).rejects.toMatchObject({ status: 400 })
    const legacyOrderId = `legacy-order-${suffix}`
    await pool.query('insert into freight_orders(id,carrier_party_id,reference,amount,borne_by,idempotency_key) values($1,$2,$3,$4,$5,$6)', [legacyOrderId, carrier.id, `LEGACY-${suffix}`, '10.00', 'company', `legacy-${suffix}`])
    await pool.query('insert into freight_allocations(id,freight_order_id,execution_id,amount) values($1,$2,$3,$4),($5,$2,$6,$4)', [`legacy-a-${suffix}`, legacyOrderId, ownedExecutionA.id, '5.00', `legacy-b-${suffix}`, ownedExecutionB.id])
    expect((await repository.listFreight(salesA)).find((row) => row.reference === `LEGACY-${suffix}`)).toMatchObject({ amount: '5.00', allocations: [expect.objectContaining({ executionId: ownedExecutionA.id, amount: '5.00' })] })

    const overflowDeal = await createTestDeal(repository, { code: `OVERFLOW-PROFIT-${suffix}`, productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId, committedQuantity: '100000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '999999999999', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } }, actor, { legacyFixture })
    await expect(repository.createExecution({ dealId: overflowDeal.id, executionDate: '2026-08-11', quantity: '100000', idempotencyKey: `overflow-profit-${suffix}` }, actor)).rejects.toMatchObject({ status: 400 })

    const totalDeal = await createTestDeal(repository, { code: `OVERFLOW-TOTAL-${suffix}`, productId: product.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId, committedQuantity: '20000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', terms: { taxBasis: 'tax_inclusive', purchasePartyId: supplier.id, salePartyId: customer.id, purchaseUnitPrice: '1', saleUnitPrice: '600000000000', purchaseTaxRate: '13', saleTaxRate: '13', purchasePriceBasis: 'ex_works', salePriceBasis: 'delivered' } }, actor, { legacyFixture })
    await repository.createExecution({ dealId: totalDeal.id, executionDate: '2026-08-11', quantity: '10000', idempotencyKey: `overflow-total-1-${suffix}` }, actor)
    await repository.createExecution({ dealId: totalDeal.id, executionDate: '2026-08-12', quantity: '10000', idempotencyKey: `overflow-total-2-${suffix}` }, actor)
    const overflowContract = await createEffectiveContract(totalDeal.id, `SO-OVERFLOW-${suffix}`)
    const overflowPeriod = await repository.createSettlementPeriod({ dealId: totalDeal.id, contractId: overflowContract.id, direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-15' }, actor)
    await repository.markSettlementUnderReview(overflowPeriod.id, actor)
    await expect(repository.confirmSettlement(overflowPeriod.id, { idempotencyKey: `overflow-total-${suffix}` }, actor)).rejects.toMatchObject({ status: 400 })

    const guardedCategory = await repository.createCategory(`并发停用品类-${suffix}`, actor)
    const categoryRace = await Promise.allSettled([
      repository.updateCategory(guardedCategory.id, guardedCategory.name, 'inactive', actor),
      repository.createProduct({ name: `并发产品-${suffix}`, categoryId: guardedCategory.id }, actor),
    ])
    expect(categoryRace.some((result) => result.status === 'rejected')).toBe(true)
    const finalCategory = (await repository.listCategories()).find((row) => row.id === guardedCategory.id)!
    const activeProduct = (await repository.listProducts()).find((row) => row.categoryId === guardedCategory.id && row.status === 'active')
    expect(finalCategory.status === 'inactive' && Boolean(activeProduct)).toBe(false)
  })
})
