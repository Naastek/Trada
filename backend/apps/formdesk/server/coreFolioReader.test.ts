import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { assertCoreFolioReadable, type CoreQueryable } from './coreFolioReader.js'
import type { Repository } from './repository.js'
import { loadRuntimeConfig } from './runtimeConfig.js'
import { adminUsername, initialPasswordFor, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture.js'

let repository: Repository
const { createTestApp } = registerCreateAppTestFixture({
  onSetup: (state) => {
    repository = state.repository
  },
  currentRepository: () => repository,
})

describe('FormDesk Core PG reader & authorization', () => {
  it('filters core folio.contracts by customer authorization and resolves legacy folio_source_bindings', async () => {
    const custA = repository.createRecord('customers', {
      name: '旧客户A名称',
      shortName: '旧A',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    const custB = repository.createRecord('customers', {
      name: '旧客户B名称',
      shortName: '旧B',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    // Simulate legacy binding where source_id !== folio_record_id
    const adminUser = repository.getUserByUsername(adminUsername)!
    repository.provisionExistingFolioRecord(
      'customers',
      custA.id,
      'folio-ent-A',
      { name: '核心库客户A全称', shortName: '核心A' },
      { name: custA.name, shortName: custA.shortName },
      { name: 'folio-ent-A', shortName: 'folio-ent-A' },
      adminUser,
    )
    repository.activateFolioRecord('customers', custA.id, adminUser, { name: '核心库客户A全称', shortName: '核心A' })

    // Create restricted user authorized ONLY for custA
    const userA = repository.createUser({
      username: 'user-only-a',
      name: '仅客户A同事',
      role: 'user',
      customerIds: [custA.id],
    })

    const corePool: CoreQueryable = {
      query: (async (sql: string) => {
        if (sql.includes('from folio.contracts')) {
          return {
            rows: [
              {
                id: 'core-contract-a',
                code: 'FC-000010',
                title: '客户A年度框架协议',
                original_contract_number: 'HT-A-2026',
                contract_kind: 'sale',
                signed_date: '2026-10-01',
                created_at: '2026-10-01T00:00:00Z',
                counterparty_entity_id: 'folio-ent-A',
              },
              {
                id: 'core-contract-b',
                code: 'FC-000011',
                title: '客户B机密销售合同',
                original_contract_number: 'HT-B-SECRET',
                contract_kind: 'sale',
                signed_date: '2026-10-02',
                created_at: '2026-10-02T00:00:00Z',
                counterparty_entity_id: custB.id,
              },
            ],
          }
        }
        return {
          rows: [
            {
              id: 'folio-ent-A',
              kind: 'entities',
              code: 'FE-000010',
              version: 2,
              availability: 'available',
              fields: { 全名: '核心库客户A最新名', 简称: '核心A新', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' },
            },
            {
              id: 'folio-ent-new',
              kind: 'entities',
              code: 'FE-000099',
              version: 1,
              availability: 'available',
              fields: { 全名: '新建Folio客户', 简称: '新客', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' },
            },
          ],
        }
      }) as CoreQueryable['query'],
    }

    const app = await createTestApp(repository, { corePool })
    const agentA = request.agent(app)
    await agentA.post('/api/auth/login').send({ username: userA.username, password: initialPasswordFor(userA.username) }).expect(200)

    const bootA = await agentA.get('/api/bootstrap').expect(200)
    // Legacy binding resolved live name from Core PG
    expect(bootA.body.masterData.customers.find((c: { id: string }) => c.id === custA.id)?.name).toBe('核心库客户A最新名')
    // User A sees Customer A's contract, NEVER Customer B's contract number or title
    const contractNumbersA = bootA.body.masterData.contracts.map((c: { contractNumber: string }) => c.contractNumber)
    const contractDescsA = bootA.body.masterData.contracts.map((c: { description: string }) => c.description)
    expect(contractNumbersA).toContain('HT-A-2026')
    expect(contractNumbersA).not.toContain('HT-B-SECRET')
    expect(contractDescsA).not.toContain('客户B机密销售合同')

    // Admin sees both contracts AND newly created Folio customer entity
    const agentAdmin = request.agent(app)
    await agentAdmin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const bootAdmin = await agentAdmin.get('/api/bootstrap').expect(200)
    expect(bootAdmin.body.masterData.contracts.map((c: { contractNumber: string }) => c.contractNumber)).toEqual(
      expect.arrayContaining(['HT-A-2026', 'HT-B-SECRET']),
    )
    expect(bootAdmin.body.masterData.customers.some((c: { id: string }) => c.id === 'folio-ent-new')).toBe(true)
  })

  it('requires CORE_DATABASE_URL or DATABASE_URL in production and verifies folio tables on startup', async () => {
    expect(() =>
      loadRuntimeConfig({
        NODE_ENV: 'production',
        AUTH_BRIDGE_SECRET: 'a-very-strong-production-secret-32chars',
        TRADA_INTERNAL_TOKEN: 'b-very-strong-production-token-32chars',
        PLATFORM_AUTH_MODE: 'required',
        PLATFORM_AUTH_VERIFY_URL: 'https://trada.example.com/internal/passauth',
        SESSION_COOKIE_SECURE: 'true',
      }),
    ).toThrow(/CORE_DATABASE_URL|DATABASE_URL/)

    const brokenPool: CoreQueryable = {
      query: (async () => {
        throw new Error('relation "folio.records" does not exist')
      }) as CoreQueryable['query'],
    }
    await expect(assertCoreFolioReadable(brokenPool)).rejects.toThrow(/folio\.records/)
  })
})
