import { expect, it, vi } from 'vitest'
import request from 'supertest'
import type { Repository } from './repository.js'
import { adminUsername, initialPasswordFor, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture.js'
let repository: Repository
const { createTestApp } = registerCreateAppTestFixture({ onSetup: state => { repository = state.repository }, currentRepository: () => repository })

it('serves live group relations through authenticated bootstrap and reports connection failure truthfully', async () => {
  const data = repository.listMasterData()
  const warehouse = data.warehouses[0]
  const company = data.customers.find(row => row.id === warehouse.customerId)!
  let unavailable = false
  const fetcher = vi.fn<typeof fetch>(async () => {
    if (unavailable) throw new Error('synthetic connection failure')
    return Response.json({ records: [
      { id: 'group', kind: 'groups', version: 1, availability: 'available', fields: { 集团名称: '示例集团' } },
      { id: 'entity', kind: 'entities', version: 1, availability: 'available', fields: { 全名: company.name, 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: ['group'] } },
      { id: 'location', kind: 'locations', version: 1, availability: 'available', fields: { 所属集团: ['group'] } },
    ], mappings: [
      { sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: company.id, recordId: 'entity' },
      { sourceSystem: 'formdesk', sourceTable: 'warehouses', sourceRecordId: warehouse.id, recordId: 'location' },
    ] })
  })
  const app = await createTestApp(repository, { folioApiBaseUrl: 'http://127.0.0.1:8797', folioServiceToken: 'test-only-service', folioFetch: fetcher })
  await request(app).get('/api/bootstrap').expect(401)
  expect(fetcher).not.toHaveBeenCalled()
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
  const response = await agent.get('/api/bootstrap').expect(200)
  expect(response.body.receivingRelations).toContainEqual({ customerId: company.id, groupNames: ['示例集团'], warehouseIds: [warehouse.id] })
  unavailable = true
  const failure = await agent.get('/api/bootstrap').set('If-None-Match', response.headers.etag).expect(200)
  expect(failure.body.receivingRelations).toEqual([])
  expect(failure.body.receivingRelationsError).toBe('收货资料关系加载失败，请稍后重试。')
  expect(failure.headers.etag).not.toBe(response.headers.etag)
})
