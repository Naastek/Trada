import { expect, it, vi } from 'vitest'
import request from 'supertest'
import type { Repository } from './repository.js'
import type { CoreQueryable } from './coreFolioReader.js'
import { adminUsername, initialPasswordFor, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture.js'
let repository: Repository
const { createTestApp } = registerCreateAppTestFixture({ onSetup: state => { repository = state.repository }, currentRepository: () => repository })

it('serves live group relations through authenticated bootstrap and reports connection failure truthfully', async () => {
  const data = repository.listMasterData()
  const warehouse = data.warehouses[0]
  const company = data.customers.find(row => row.id === warehouse.customerId)!
  let unavailable = false
  const query = vi.fn(async (sql: string) => {
    if (unavailable) throw new Error('synthetic connection failure')
    if (sql.includes('from folio.contracts')) {
      return { rows: [] }
    }
    return {
      rows: [
        { id: 'group', kind: 'groups', code: 'FG-000001', version: 1, availability: 'available', fields: { 集团名称: '示例集团' } },
        { id: company.id, kind: 'entities', code: 'FE-000001', version: 1, availability: 'available', fields: { 全名: company.name, 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: ['group'] } },
        { id: warehouse.id, kind: 'locations', code: 'FL-000001', version: 1, availability: 'available', fields: { 仓库名称: warehouse.warehouseName, 所属集团: ['group'] } },
      ],
    }
  })
  const corePool = { query } as unknown as CoreQueryable
  const app = await createTestApp(repository, { corePool })
  await request(app).get('/api/bootstrap').expect(401)
  expect(query).not.toHaveBeenCalled()
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
  const response = await agent.get('/api/bootstrap').expect(200)
  expect(response.body.receivingRelations).toContainEqual({ customerId: company.id, groupNames: ['示例集团'], warehouseIds: [warehouse.id] })
  unavailable = true
  const failure = await agent.get('/api/bootstrap').set('If-None-Match', response.headers.etag ?? '').expect(200)
  expect(failure.body.receivingRelations).toEqual([])
  expect(failure.body.receivingRelationsError).toBe('收货资料关系加载失败，请稍后重试。')
})
