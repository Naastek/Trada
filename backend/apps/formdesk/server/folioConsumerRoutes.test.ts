import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'
import { HttpError } from './httpError.js'
import { createTestServerRegistry } from './testServer.js'

const testServers = createTestServerRegistry()
const cleanup: Array<() => void> = []
it('retains bound legacy identities and inactive codes without permitting new use or leaking unbound identities', async () => {
  const f = await fixture()
  const entity = { id: 'legacy-entity', kind: 'entities', code: 'ENT-42', version: 5, availability: 'available', fields: { 全名: '历史客户主体', 主体用途: ['往来主体'], 资料状态: '停用' } }
  f.fetcher.mockImplementation(async () => new Response(JSON.stringify({
    records: [entity, { ...entity, id: 'unbound', code: 'ENT-43' }],
    mappings: [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'legacy-customer', recordId: entity.id }],
  })))
  const response = await request(f.app).get('/api/folio-catalog?resource=customers').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(response.body.records).toEqual([entity])
  expect(response.headers['cache-control']).toBe('private, no-store')
  await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: entity.id, recordVersion: 5 }).expect(409)
})

afterEach(async () => {
  await testServers.closeAll()
  cleanup.splice(0).reverse().forEach(fn => fn())
})
async function fixture(granted = true, isPlatformAdmin = true, preview = false) {
  const directory = mkdtempSync(join(tmpdir(), 'formdesk-consumer-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repository = createRepository({ sqlitePath: join(directory, 'formdesk.sqlite') })
  cleanup.push(() => repository.close())
  repository.provisionPlatformUserProfile('auth-test', { username: 'consumer-test', name: '合成操作人' })
  if (preview) repository.provisionPlatformUserProfile('auth-actor', { username: 'preview-actor', displayName: '模拟管理员' })
  const previewCalls: Array<{ moduleKey: string; previewToken?: string }> = []
  const previewContext = { id: 'preview-catalog', readOnly: true as const, expiresAt: new Date(Date.now() + 900000).toISOString(), actor: { accountId: 'auth-actor', username: 'preview-actor', displayName: '模拟管理员', isPlatformAdmin: true as const }, target: { accountId: 'auth-test', username: 'consumer-test', displayName: '合成操作人' } }
  const product = { id: 'folio-product-test', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '合成中心产品', 资料状态: '使用中' } }
  let registrationFailed = false
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/catalog')) return new Response(JSON.stringify({ records: [product], mappings: [] }))
    if (registrationFailed) return new Response('{}', { status: 503 })
    const body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ registered: true, sourceSystem: 'formdesk', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId }))
  })
  const app = await testServers.listen(createApp(repository, { platformAuthMode: 'required', folioServiceToken: 'test-only-service', folioApiBaseUrl: 'http://127.0.0.1:8797', folioFetch: fetcher,
    verifyPlatformAccess: async ({ moduleKey, previewToken }) => {
      previewCalls.push({ moduleKey, previewToken })
      if (preview && previewToken !== 'synthetic-preview') throw new HttpError(403, 'preview missing')
      if (moduleKey === 'folio' && !granted) throw new HttpError(403, 'no grant')
      return { moduleKey, accountId: 'auth-test', username: 'consumer-test', isPlatformAdmin, ...(preview ? { readonlyPreview: previewContext } : {}) }
    },
  }))
  const post = () => request(app).post('/api/folio-bindings/products').set('Cookie', 'passauth_session=test-only')
  const body = { folioRecordId: product.id, recordVersion: 1, settings: { unit: '桶', requiresContract: false } }
  return { app, repository, fetcher, post, body, previewCalls, setFailure(value: boolean) { registrationFailed = value } }
}

it('requires a Folio grant even when the caller has FormDesk write permission', async () => {
  const f = await fixture(false)
  await request(f.app).get('/api/folio-catalog?resource=products').set('Cookie', 'passauth_session=test-only').expect(403)
  await f.post().send(f.body).expect(403)
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('does not let a normal user gain customer access by binding a Folio group', async () => {
  const f = await fixture(true, false)
  const group = {
    id: 'folio-group-test',
    kind: 'groups',
    version: 1,
    availability: 'available',
    fields: { 集团名称: '合成客户集团', 往来角色: ['客户'], 资料状态: '使用中' },
  }
  f.fetcher.mockResolvedValue(new Response(JSON.stringify({ records: [group], mappings: [] })))

  await request(f.app)
    .post('/api/folio-bindings/customers')
    .set('Cookie', 'passauth_session=test-only')
    .send({ folioRecordId: group.id, recordVersion: group.version, settings: {} })
    .expect(403)

  expect(f.repository.findFolioBindingSource('customers', group.id)).toBeUndefined()
  expect(f.repository.getUserByAuthUserId('auth-test')?.customerIds).toEqual([])
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('does not create or register a service company a normal user cannot yet use', async () => {
  const f = await fixture(true, false)
  const entity = {
    id: 'folio-service-company-test',
    kind: 'entities',
    version: 1,
    availability: 'available',
    fields: { 全名: '合成制单主体', 简称: '合成主体', 主体用途: ['我方主体'], 资料状态: '使用中' },
  }
  f.fetcher.mockResolvedValue(new Response(JSON.stringify({ records: [entity], mappings: [] })))

  await request(f.app)
    .post('/api/folio-bindings/serviceCompanies')
    .set('Cookie', 'passauth_session=test-only')
    .send({ folioRecordId: entity.id, recordVersion: entity.version })
    .expect(403)

  expect(f.repository.findFolioBindingSource('serviceCompanies', entity.id)).toBeUndefined()
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('does not expose unbound Folio customers or service companies to a normal user', async () => {
  const f = await fixture(true, false)
  const customer = {
    id: 'folio-customer-hidden', kind: 'groups', version: 1, availability: 'available',
    fields: { 集团名称: '不应暴露的客户', 往来角色: ['客户'], 资料状态: '使用中' },
  }
  const serviceCompany = {
    id: 'folio-service-hidden', kind: 'entities', version: 1, availability: 'available',
    fields: { 全名: '不应暴露的主体', 主体用途: ['我方主体'], 资料状态: '使用中' },
  }
  f.fetcher.mockImplementation(async () => new Response(JSON.stringify({ records: [customer, serviceCompany], mappings: [] })))

  const customerCatalog = await request(f.app).get('/api/folio-catalog?resource=customers').set('Cookie', 'passauth_session=test-only').expect(200)
  const serviceCatalog = await request(f.app).get('/api/folio-catalog?resource=serviceCompanies').set('Cookie', 'passauth_session=test-only').expect(200)

  expect(customerCatalog.body).toMatchObject({ records: [], boundRecordIds: [], bindings: [] })
  expect(serviceCatalog.body).toMatchObject({ records: [], boundRecordIds: [], bindings: [] })
})

it('creates an exact Folio identity, keeps local settings, and retries without duplicate records', async () => {
  const f = await fixture()
  const first = await f.post().send(f.body).expect(201)
  const retry = await f.post().send(f.body).expect(200)
  expect(retry.body.record.id).toBe(first.body.record.id)
  expect(first.body.record).toMatchObject({ officialName: '合成中心产品', unit: '桶', requiresContract: false })
  expect(f.repository.listRecords('products').filter(record => record.officialName === '合成中心产品')).toHaveLength(1)
  expect(f.repository.getFolioBindings('products', first.body.record.id)).toEqual({ officialName: 'folio-product-test' })
  const registration = JSON.parse(String(f.fetcher.mock.calls.find(([url]) => String(url).endsWith('/bindings'))![1]?.body))
  expect(registration.fieldBindings).toEqual({ officialName: { recordId: 'folio-product-test', fieldName: '产品名称' } })
  const readback = await request(f.app).get(`/internal/folio/projections/products/${first.body.record.id}`).set('x-folio-service-token', 'test-only-service').expect(200)
  expect(readback.body.registeredBinding.fieldNames).toEqual({ officialName: '产品名称' })
})

it('keeps a failed registration unavailable and resumes using the same source identity', async () => {
  const f = await fixture(); f.setFailure(true)
  await f.post().send(f.body).expect(503)
  expect(f.repository.listRecords('products').some(record => record.officialName === '合成中心产品')).toBe(false)
  const registration = JSON.parse(String(f.fetcher.mock.calls.find(([url]) => String(url).endsWith('/bindings'))![1]?.body))
  expect(f.repository.getFolioSourceRecord('products', registration.sourceRecordId)).toMatchObject({ officialName: '合成中心产品' })
  f.setFailure(false)
  const result = await f.post().send(f.body).expect(200)
  expect(result.body.record.id).toBe(registration.sourceRecordId)
})

it('rejects shared-field injection and stale Folio selections before creating a source row', async () => {
  const f = await fixture()
  await f.post().send({ ...f.body, settings: { officialName: '覆盖共同名称' } }).expect(400)
  await f.post().send({ ...f.body, recordVersion: 2 }).expect(409)
  expect(f.repository.listRecords('products').some(record => record.officialName === '合成中心产品')).toBe(false)
})

it('does not create a duplicate consumer for a Folio identity already mapped by an earlier migration', async () => {
  const f = await fixture()
  f.fetcher.mockResolvedValue(new Response(JSON.stringify({ records: [{ id: 'folio-product-test', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '合成中心产品' } }], mappings: [{ sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'legacy-product-id', recordId: 'folio-product-test' }] })))
  const retry = await f.post().send(f.body)
  expect(retry.status, JSON.stringify(retry.body)).toBe(409)
  expect(f.repository.findFolioBindingSource('products', 'folio-product-test')).toBeUndefined()
})

it('keeps sibling SKUs independently selectable and reuses the exact SKU binding', async () => {
  const f = await fixture()
  const product = { id: 'folio-product-test', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '合成中心产品', 资料状态: '使用中' } }
  const skuA = { id: 'folio-sku-a', kind: 'skus', version: 1, availability: 'available', fields: { 所属产品: [product.id], 规格名称: '16kg/箱', 资料状态: '使用中' } }
  const skuB = { id: 'folio-sku-b', kind: 'skus', version: 1, availability: 'available', fields: { 所属产品: [product.id], 规格名称: '8kg/箱', 资料状态: '使用中' } }
  const mappings = [{ sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'legacy-sku-a', recordId: skuA.id }]
  f.fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/catalog')) {
      return new Response(JSON.stringify({ records: [product, skuA, skuB], mappings }))
    }
    const body = JSON.parse(String(init?.body))
    mappings.push({ sourceSystem: 'formdesk', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId, recordId: skuB.id })
    return new Response(JSON.stringify({ registered: true, sourceSystem: 'formdesk', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId }))
  })

  const catalog = await request(f.app)
    .get('/api/folio-catalog?resource=products')
    .set('Cookie', 'passauth_session=test-only')
    .expect(200)
  expect(catalog.body.boundRecordIds).toEqual([skuA.id])
  expect(catalog.body.boundRecordIds).not.toContain(product.id)
  expect(catalog.body.boundRecordIds).not.toContain(skuB.id)

  const first = await f.post().send({ folioRecordId: skuB.id, recordVersion: skuB.version }).expect(201)
  const retry = await f.post().send({ folioRecordId: skuB.id, recordVersion: skuB.version }).expect(200)
  expect(retry.body.record.id).toBe(first.body.record.id)
  expect(first.body.record).toMatchObject({ officialName: '合成中心产品', specification: '8kg/箱', requiresContract: true })
  expect(f.repository.findFolioBindingSource('products', skuA.id)).toBeUndefined()
  expect(f.repository.findFolioBindingSource('products', skuB.id)).toBe(first.body.record.id)
  expect(f.repository.getFolioBindings('products', first.body.record.id)).toEqual({ officialName: product.id, specification: skuB.id })
})

it('binds FormDesk customers to Folio groups named 集团名称 and returns catalog bindings', async () => {
  const f = await fixture()
  const group = {
    id: 'folio-group-test',
    kind: 'groups',
    version: 1,
    availability: 'available',
    code: 'G-0001',
    fields: { 集团名称: '合成客户集团', 简称: '合成', 往来角色: ['客户'], 资料状态: '使用中' },
  }
  f.fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/catalog')) return new Response(JSON.stringify({ records: [group], mappings: [] }))
    const body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ registered: true, sourceSystem: 'formdesk', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId }))
  })
  const created = await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({
    folioRecordId: group.id,
    recordVersion: 1,
    settings: {},
  }).expect(201)
  expect(created.body.record).toMatchObject({ name: '合成客户集团', shortName: '合成' })
  const registration = JSON.parse(String(f.fetcher.mock.calls.find(([url]) => String(url).endsWith('/bindings'))![1]?.body))
  expect(registration.fieldBindings).toEqual({
    name: { recordId: 'folio-group-test', fieldName: '集团名称' },
    shortName: { recordId: 'folio-group-test', fieldName: '简称' },
  })
  f.fetcher.mockImplementation(async (url) => {
    if (String(url).endsWith('/catalog')) {
      return new Response(JSON.stringify({
        records: [group],
        mappings: [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: created.body.record.id, recordId: group.id }],
      }))
    }
    return new Response('{}', { status: 500 })
  })
  const catalog = await request(f.app).get('/api/folio-catalog?resource=customers').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(catalog.body.bindings).toEqual([{ folioRecordId: group.id, sourceRecordId: created.body.record.id }])
  expect(catalog.body.records[0]).toMatchObject({ id: group.id, code: 'G-0001', kind: 'groups' })
})

it('rejects supplier-only groups and counterparty entities as FormDesk customers', async () => {
  const f = await fixture()
  f.fetcher.mockImplementation(async () => new Response(JSON.stringify({
    records: [
      { id: 'folio-supplier-group', kind: 'groups', version: 1, availability: 'available', fields: { 集团名称: '供应商集团', 往来角色: ['供应商'], 资料状态: '使用中' } },
      { id: 'folio-entity-test', kind: 'entities', version: 1, availability: 'available', fields: { 全名: '合成往来公司', 主体用途: ['往来主体'], 资料状态: '使用中' } },
    ],
    mappings: [],
  })))
  await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: 'folio-supplier-group', recordVersion: 1 }).expect(409)
  await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: 'folio-entity-test', recordVersion: 1 }).expect(409)
  expect(f.repository.findFolioBindingSource('customers', 'folio-supplier-group')).toBeUndefined()
})

it('includes non-customer groups in the warehouse catalog so FormDesk can show 所属集团', async () => {
  const f = await fixture()
  const group = { id: 'g1', kind: 'groups', version: 1, availability: 'available', code: 'G-9', fields: { 集团名称: '星双耀集团', 往来角色: ['供应商'], 资料状态: '使用中' } }
  const location = { id: 'loc1', kind: 'locations', version: 1, availability: 'available', code: 'FL-000061', fields: { 仓库名称: '徐州', 所属集团: ['g1'], 资料状态: '使用中' } }
  f.fetcher.mockResolvedValue(new Response(JSON.stringify({ records: [group, location], mappings: [] })))
  const catalog = await request(f.app).get('/api/folio-catalog?resource=warehouses').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(catalog.body.records.map((record: { kind: string }) => record.kind).sort()).toEqual(['groups', 'locations'])
  expect(catalog.body.records.find((record: { id: string }) => record.id === 'loc1')).toMatchObject({ code: 'FL-000061' })
})
it('enforces entity purpose at the API boundary, including direct forged selection', async () => {
  const f = await fixture()
  f.fetcher.mockImplementation(async () => new Response(JSON.stringify({ records: [{ id: 'folio-entity-test', kind: 'entities', version: 1, availability: 'available', fields: { 全名: '合成往来公司', 主体用途: ['往来主体'] } }], mappings: [] })))
  await request(f.app).post('/api/folio-bindings/serviceCompanies').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: 'folio-entity-test', recordVersion: 1 }).expect(409)
  expect(f.repository.findFolioBindingSource('serviceCompanies', 'folio-entity-test')).toBeUndefined()
})

it('projects archival only for exact bound fields and retains the source for historical reads', async () => {
  const f = await fixture()
  const created = await f.post().send(f.body).expect(201)
  const path = `/internal/folio/projections/products/${created.body.record.id}/availability`
  const payload = { app: 'formdesk', availability: 'archived', fieldRecords: { officialName: 'folio-product-test' } }
  await request(f.app).put(path).send(payload).expect(401)
  await request(f.app).put(path).set('x-folio-service-token', 'test-only-service').send({ ...payload, fieldRecords: { officialName: 'wrong' } }).expect(409)
  await request(f.app).put(path).set('x-folio-service-token', 'test-only-service').send(payload).expect(200)
  expect(f.repository.listRecords('products').some(record => record.id === created.body.record.id)).toBe(false)
  expect(f.repository.getFolioSourceRecord('products', created.body.record.id)).toMatchObject({ officialName: '合成中心产品' })
})

it('carries the same preview to Folio catalogue reads and rejects binding writes before fetching', async () => {
  const f = await fixture(true, false, true)
  const headers = { Cookie: 'passauth_session=test-only; passauth_readonly_preview=synthetic-preview', 'x-trada-preview-id': 'preview-catalog' }
  await request(f.app).get('/api/folio-catalog?resource=products').set(headers).expect(200)
  expect(f.previewCalls).toEqual([{ moduleKey: 'formdesk', previewToken: 'synthetic-preview' }, { moduleKey: 'folio', previewToken: 'synthetic-preview' }])
  f.fetcher.mockClear()
  await request(f.app).post('/api/folio-bindings/products').set(headers).send(f.body).expect(403)
  expect(f.fetcher).not.toHaveBeenCalled()
})
