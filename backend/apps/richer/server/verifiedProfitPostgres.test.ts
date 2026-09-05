import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { RicherActor, VerifiedProfitDeclarationComponents } from './domain.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'

const databaseUrl = process.env.RICHER_TEST_DATABASE_URL?.trim()
const testDatabaseName = databaseUrl ? new URL(databaseUrl).pathname.replace(/^\//, '') : ''
const enabled = Boolean(databaseUrl && testDatabaseName.toLowerCase().includes('richer_test'))

describe.skipIf(!enabled)('verified profit PostgreSQL contract', () => {
  const pool = new pg.Pool({ connectionString: databaseUrl })
  const actor: RicherActor = { authUserId: `verified-${Date.now()}`, username: 'verified', displayName: '核实测试', role: 'admin', isPlatformAdmin: true }

  beforeAll(async () => { await migrate(drizzle(pool), { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) }) })
  afterAll(async () => { await pool.end() })

  it('reuses a caller PoolClient and leaves commit or rollback to the outer transaction', async () => {
    const name = `外层回滚-${randomUUID()}`
    const client = await pool.connect()
    try {
      await client.query('begin')
      await new PostgresRicherBusinessRepository(client).createCategory(name, actor)
      await client.query('rollback')
    } finally {
      client.release()
    }
    expect((await pool.query<{ count: string }>('select count(*)::text count from categories where name=$1', [name])).rows[0]!.count).toBe('0')
  })

  it('persists and reloads append-only verification declaration JSON through the generated schema', async () => {
    const suffix = randomUUID()
    const repository = new PostgresRicherBusinessRepository(pool)
    const group = await repository.createCustomerGroup({ name: `核实集团-${suffix}` }, actor)
    const portfolio = await repository.createBusinessPortfolio({ customerGroupId: group.id, name: `核实业务组-${suffix}` }, actor)
    const customer = await repository.createParty({ name: `核实客户-${suffix}`, customerGroupId: group.id, roles: ['customer'] }, actor)
    const category = await repository.createCategory(`核实品类-${suffix}`, actor)
    const product = await repository.createProduct({ name: `核实产品-${suffix}`, categoryId: category.id }, actor)
    const deal = await repository.createDeal({ productId: product.id, businessPortfolioId: portfolio.id, customerGroupId: group.id, customerPartyId: customer.id, ownerAuthUserId: actor.authUserId }, actor)
    const components: VerifiedProfitDeclarationComponents = {
      settlements: { receivableLineIds: [], payableLineIds: [] },
      freight: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无运费', evidenceDocumentIds: [] },
      directCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无直接费用', evidenceDocumentIds: [] },
      otherCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无其他费用', evidenceDocumentIds: [] },
      adjustments: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无调整', evidenceDocumentIds: [], decisions: [] },
      specialLoss: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无特殊损失', evidenceDocumentIds: [] },
    }
    const id = randomUUID()
    await pool.query(
      'insert into verified_profit_declarations(id,deal_id,month,currency,revision,components,reason,evidence_document_ids,created_by_auth_user_id,idempotency_key,input_hash) values($1,$2,$3::date,$4,1,$5::jsonb,$6,$7::jsonb,$8,$9,$10)',
      [id, deal.id, '2026-08-01', 'CNY', JSON.stringify(components), '迁移与读取验证', '[]', actor.authUserId, `verify-${suffix}`, suffix],
    )
    await expect(repository.listVerifiedProfitDeclarations(actor, { dealId: deal.id, month: '2026-08', currency: 'CNY' })).resolves.toContainEqual(expect.objectContaining({ id, dealId: deal.id, month: '2026-08', currency: 'CNY', revision: 1, components }))
    await pool.query("update trade_deals set status='closed' where id=$1", [deal.id])
    const { settlements: _settlements, ...inputComponents } = components
    void _settlements
    await expect(repository.createVerifiedProfitDeclaration(deal.id, {
      month: '2026-08', currency: 'CNY', baseRevision: 1, reason: '关闭后不得新增', evidenceDocumentIds: [], components: inputComponents, idempotencyKey: `closed-${suffix}`,
    }, actor)).rejects.toMatchObject({ status: 409, message: '只有进行中的业务可以新增已核实利润声明' })
  })
})
