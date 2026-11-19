import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankDraftValues, createEmptyLineItem } from '../shared/draftModel.js'
import { createApp } from './createApp.js'
import { migrateFolioProductReferences, readFolioProductAliases } from './migrateFolioProductReferences.js'
import { createRepository } from './repository.js'
import { HttpError } from './httpError.js'
import { createTestServerRegistry } from './testServer.js'

const testServers = createTestServerRegistry()
const cleanup: Array<() => void> = []
function customerPermissions(sqlitePath: string, customerId: string) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true })
  try {
    return db.prepare(
      'select user_id as userId, customer_id as customerId from user_customer_permissions where customer_id = ? order by user_id',
    ).all(customerId) as Array<{ userId: string; customerId: string }>
  } finally { db.close() }
}
function assignSyntheticCustomer(sqlitePath: string, userId: string, customerId: string) {
  const db = new DatabaseSync(sqlitePath)
  try {
    db.prepare('insert into user_customer_permissions(user_id, customer_id) values(?, ?)').run(userId, customerId)
  } finally { db.close() }
}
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
  const sqlitePath = join(directory, 'formdesk.sqlite')
  const repository = createRepository({ sqlitePath })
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
  return { app, repository, sqlitePath, fetcher, post, body, previewCalls, setFailure(value: boolean) { registrationFailed = value } }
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

it('reports an existing FormDesk customer without a stable Folio mapping as unmapped', async () => {
  const f = await fixture()
  const legacy = f.repository.createRecord('customers', {
    name: '合成历史客户',
    shortName: '历史客户',
    pickupServiceCompanyId: '',
    deliveryServiceCompanyId: '',
  })
  f.fetcher.mockResolvedValue(new Response(JSON.stringify({ records: [], mappings: [] })))

  const catalog = await request(f.app)
    .get('/api/folio-catalog?resource=customers')
    .set('Cookie', 'passauth_session=test-only')
    .expect(200)

  expect(catalog.body.unmappedSourceIds).toContain(legacy.id)
  expect(catalog.body.bindings).toEqual([])
})

it('associates an explicitly selected Folio entity with an existing customer and safely resumes registration', async () => {
  const f = await fixture()
  const legacy = f.repository.createRecord('customers', {
    name: '合成历史客户',
    shortName: '历史客户',
    pickupServiceCompanyId: '',
    deliveryServiceCompanyId: '',
  })
  const assigned = f.repository.provisionPlatformUserProfile('auth-existing-assignee', { username: 'existing-assignee', displayName: '原客户负责人' })
  assignSyntheticCustomer(f.sqlitePath, assigned.id, legacy.id)
  const originalPermissions = customerPermissions(f.sqlitePath, legacy.id)
  expect(originalPermissions).toEqual([{ userId: assigned.id, customerId: legacy.id }])
  let group = {
    id: 'folio-existing-customer',
    kind: 'entities',
    version: 4,
    availability: 'available',
    code: 'GRP-004',
    fields: { 全名: '人工确认后的客户', 简称: '确认客户', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' },
  }
  let registrationFails = true
  let externallyMapped = false
  f.fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/catalog')) return new Response(JSON.stringify({
      records: [group],
      mappings: externallyMapped ? [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: legacy.id, recordId: group.id }] : [],
    }))
    if (registrationFails) {
      externallyMapped = true
      return new Response('{}', { status: 503 })
    }
    const body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ registered: true, sourceSystem: 'formdesk', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId }))
  })
  const payload = { sourceRecordId: legacy.id, folioRecordId: group.id, recordVersion: group.version }

  await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send(payload).expect(503)
  expect(f.repository.listRecords('customers').find((record) => record.id === legacy.id)).toMatchObject({
    name: '合成历史客户',
    shortName: '历史客户',
    pickupServiceCompanyId: '',
    deliveryServiceCompanyId: '',
  })
  expect(f.repository.getFolioBindingMetadata('customers', legacy.id)).toMatchObject({
    status: 'pending',
    folioRecordId: group.id,
    bindingOrigin: 'existing',
    pendingValues: { name: '人工确认后的客户', shortName: '确认客户' },
  })
  expect(customerPermissions(f.sqlitePath, legacy.id)).toEqual(originalPermissions)

  const readback = await request(f.app)
    .get(`/internal/folio/projections/customers/${legacy.id}`)
    .set('x-folio-service-token', 'test-only-service')
    .expect(200)
  expect(readback.body.fields).toEqual({ name: '人工确认后的客户', shortName: '确认客户' })
  expect(readback.body.registeredBinding).toEqual({
    status: 'pending',
    folioRecordId: group.id,
    fieldRecords: { name: group.id, shortName: group.id },
    fieldNames: { name: '全名', shortName: '简称' },
    recordLinks: [],
  })

  group = {
    ...group,
    version: 5,
    code: 'GRP-005',
    fields: { ...group.fields, 全名: '升版后的客户名称', 简称: '升版简称' },
  }
  const pendingCatalog = await request(f.app).get('/api/folio-catalog?resource=customers').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(pendingCatalog.body.unmappedSourceIds).toContain(legacy.id)
  expect(pendingCatalog.body.bindings).toEqual([])
  expect(pendingCatalog.body.boundRecordIds).not.toContain(group.id)
  expect(pendingCatalog.body.pendingBindings).toEqual([{ folioRecordId: group.id, sourceRecordId: legacy.id }])
  expect(pendingCatalog.body.records).toContainEqual(expect.objectContaining({ id: group.id, version: 5, code: 'GRP-005' }))
  expect(f.repository.getFolioSourceRecord('customers', legacy.id)).toMatchObject({ name: '合成历史客户', shortName: '历史客户' })
  expect(customerPermissions(f.sqlitePath, legacy.id)).toEqual(originalPermissions)

  registrationFails = false
  const retry = await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({
    ...payload,
    recordVersion: group.version,
  }).expect(200)
  expect(retry.body.record.id).toBe(legacy.id)
  expect(f.repository.findFolioBindingSource('customers', group.id)).toBe(legacy.id)
  expect(f.repository.getFolioBindingMetadata('customers', legacy.id)?.status).toBe('active')
  expect(f.repository.getFolioSourceRecord('customers', legacy.id)).toMatchObject({
    name: '升版后的客户名称',
    shortName: '升版简称',
  })
  expect(customerPermissions(f.sqlitePath, legacy.id)).toEqual(originalPermissions)
  await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({
    ...payload,
    recordVersion: group.version,
  }).expect(200)
  expect(customerPermissions(f.sqlitePath, legacy.id)).toEqual(originalPermissions)
  const inspected = new DatabaseSync(f.sqlitePath, { readOnly: true })
  const stagedAudits = inspected.prepare(
    `select pending_values_json as pendingValues
     from folio_source_binding_audit_logs
     where resource_type = 'customers' and source_id = ? and action_type = 'provisioned'
     order by rowid`,
  ).all(legacy.id) as Array<{ pendingValues: string }>
  expect(stagedAudits.map((row) => JSON.parse(row.pendingValues))).toMatchObject([
    { name: '人工确认后的客户', shortName: '确认客户' },
    { name: '升版后的客户名称', shortName: '升版简称' },
  ])
  inspected.close()
  const activeCatalog = await request(f.app).get('/api/folio-catalog?resource=customers').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(activeCatalog.body).toMatchObject({
    boundRecordIds: [group.id],
    bindings: [{ folioRecordId: group.id, sourceRecordId: legacy.id }],
    pendingBindings: [],
  })
  expect(activeCatalog.body.records).toContainEqual(expect.objectContaining({ id: group.id, code: 'GRP-005' }))
  const registration = JSON.parse(String(f.fetcher.mock.calls.find(([url]) => String(url).endsWith('/bindings') && !registrationFails)![1]?.body))
  expect(registration).toMatchObject({ sourceTable: 'customers', sourceRecordId: legacy.id })
})

it('keeps an existing customer unchanged and pending when activation finds a later name conflict', async () => {
  const f = await fixture()
  const legacy = f.repository.createRecord('customers', {
    name: '原客户名称', shortName: '原简称', pickupServiceCompanyId: '', deliveryServiceCompanyId: '',
  })
  const assigned = f.repository.provisionPlatformUserProfile('auth-conflict-assignee', { username: 'conflict-assignee', displayName: '冲突客户负责人' })
  assignSyntheticCustomer(f.sqlitePath, assigned.id, legacy.id)
  const originalPermissions = customerPermissions(f.sqlitePath, legacy.id)
  f.repository.provisionExistingFolioRecord(
    'customers', legacy.id, 'folio-customer-late-conflict',
    { name: '稍后冲突名称', shortName: '新简称' },
    legacy as unknown as Record<string, unknown>,
    { name: 'folio-customer-late-conflict', shortName: 'folio-customer-late-conflict' },
    { ...f.repository.getUserByAuthUserId('auth-test')!, role: 'admin' },
  )
  f.repository.createRecord('customers', {
    name: '稍后冲突名称', shortName: '', pickupServiceCompanyId: '', deliveryServiceCompanyId: '',
  })

  expect(() => f.repository.activateFolioRecord('customers', legacy.id)).toThrow('客户已存在')
  expect(f.repository.getFolioSourceRecord('customers', legacy.id)).toMatchObject({ name: '原客户名称', shortName: '原简称' })
  expect(f.repository.getFolioBindingMetadata('customers', legacy.id)).toMatchObject({
    status: 'pending',
    pendingValues: { name: '稍后冲突名称', shortName: '新简称' },
  })
  expect(customerPermissions(f.sqlitePath, legacy.id)).toEqual(originalPermissions)
})

it('still grants the creator access when activating a newly created Folio customer', async () => {
  const f = await fixture()
  const group = {
    id: 'folio-new-customer', kind: 'entities', version: 1, availability: 'available',
    fields: { 全名: '合成新客户', 简称: '新客户', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' },
  }
  f.fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/catalog')) return new Response(JSON.stringify({ records: [group], mappings: [] }))
    const body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ registered: true, sourceSystem: 'formdesk', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId }))
  })
  const creatorId = f.repository.getUserByAuthUserId('auth-test')!.id
  const response = await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({
    folioRecordId: group.id, recordVersion: group.version, settings: {},
  }).expect(201)
  const customerId = response.body.record.id as string
  expect(f.repository.getFolioBindingMetadata('customers', customerId)).toMatchObject({ status: 'active', bindingOrigin: 'new' })
  expect(customerPermissions(f.sqlitePath, customerId)).toEqual([{ userId: creatorId, customerId }])
})

it('rejects associating an existing customer when Folio already maps either identity elsewhere', async () => {
  const f = await fixture()
  const legacy = f.repository.createRecord('customers', {
    name: '待核对历史客户',
    shortName: '',
    pickupServiceCompanyId: '',
    deliveryServiceCompanyId: '',
  })
  const group = {
    id: 'folio-customer-already-used',
    kind: 'entities',
    version: 2,
    availability: 'available',
    fields: { 全名: '已由别处使用', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' },
  }
  f.fetcher.mockResolvedValue(new Response(JSON.stringify({
    records: [group],
    mappings: [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'other-source', recordId: group.id }],
  })))

  await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({
    sourceRecordId: legacy.id,
    folioRecordId: group.id,
    recordVersion: group.version,
  }).expect(409)
  expect(f.repository.getFolioBindingMetadata('customers', legacy.id)).toBeUndefined()
  expect(f.repository.getFolioSourceRecord('customers', legacy.id)?.name).toBe('待核对历史客户')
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

it('binds FormDesk customers to Folio entities named 全名 and returns catalog bindings', async () => {
  const f = await fixture()
  const group = {
    id: 'folio-group-test',
    kind: 'entities',
    version: 1,
    availability: 'available',
    code: 'FE-0001',
    fields: { 全名: '合成客户集团', 简称: '合成', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' },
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
    name: { recordId: 'folio-group-test', fieldName: '全名' },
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
  expect(catalog.body.records[0]).toMatchObject({ id: group.id, code: 'FE-0001', kind: 'entities' })
})

it('rejects supplier-only groups and untagged counterparty entities as FormDesk customers', async () => {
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

it.each(['customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'warehouses'] as const)('associates old %s on the same identity and retains local settings after a lost receipt', async resource => {
  const f = await fixture()
  const old = f.repository.listRecords(resource)[0]!
  const sourceId = old.id
  const count = f.repository.listRecords(resource).length
  const id = `numbering-${resource}`
  const records = resource === 'products'
    ? [{ id: id + '-product', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '核对后的产品', 资料状态: '使用中' } }, { id, kind: 'skus', version: 1, availability: 'available', fields: { 所属产品: [id + '-product'], 规格名称: '核对后的规格', 资料状态: '使用中' } }]
    : [{ id, kind: resource === 'warehouses' ? 'locations' : 'entities', version: 1, availability: 'available', fields: { 集团名称: '核对后的集团', 全名: '核对后的主体', 简称: '核对简称', 往来角色: ['客户','供应商'], 主体用途: ['我方主体','往来主体'], 仓库名称: '核对仓库', 联系人: '业务联系人', 联系电话: '000', 详细地址: '验收地址', 资料状态: '使用中' } }]
  let failed = true
  f.fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/catalog')) return Response.json({ records, mappings: [] })
    const body = JSON.parse(String(init?.body))
    const readback = await request(f.app).get(`/internal/folio/projections/${body.sourceTable}/${sourceId}`).set('x-folio-service-token', 'test-only-service').expect(200)
    expect(readback.body.fields).toMatchObject(body.fields)
    return failed ? Response.json({}, { status: 503 }) : Response.json({ registered: true, sourceSystem: 'formdesk', sourceTable: body.sourceTable, sourceRecordId: sourceId })
  })
  const body = { sourceRecordId: sourceId, folioRecordId: id, recordVersion: 1, recordVersions: Object.fromEntries(records.map(row => [row.id, row.version])), expectedSource: old }
  const endpoint = `/api/folio-existing-bindings/${resource}`
  await request(f.app).post(endpoint).set('Cookie', 'passauth_session=test-only').send(body).expect(503)
  expect(f.repository.getFolioSourceRecord(resource, sourceId)).toEqual(old)
  expect(f.repository.listRecords(resource)).toHaveLength(count)
  failed = false
  await request(f.app).post(endpoint).set('Cookie', 'passauth_session=test-only').send(body).expect(200)
  await request(f.app).post(endpoint).set('Cookie', 'passauth_session=test-only').send(body).expect(200)
  const current = f.repository.getFolioSourceRecord(resource, sourceId) as unknown as Record<string, unknown>
  const common = resource === 'products' ? ['officialName','specification'] : resource === 'warehouses' ? ['warehouseName','receiverName','receiverPhone','receiverAddress'] : ['name','shortName']
  for (const [key,value] of Object.entries(old)) if (!common.includes(key)) expect(current[key]).toEqual(value)
  expect(f.repository.listRecords(resource)).toHaveLength(count)
  expect(f.repository.getFolioBindingMetadata(resource, sourceId)?.status).toBe('active')
})

it('rejects a changed product parent even when the selected SKU version is unchanged', async () => {
  const f = await fixture()
  const old = f.repository.listRecords('products')[0]!
  f.fetcher.mockImplementation(async (url, init) => String(url).endsWith('/catalog') ? Response.json({ records: [
    { id: 'stale-parent', kind: 'products', version: 2, availability: 'available', fields: { 产品名称: '用户尚未确认的新名称', 资料状态: '使用中' } },
    { id: 'stable-sku', kind: 'skus', version: 1, availability: 'available', fields: { 所属产品: ['stale-parent'], 规格名称: '原规格', 资料状态: '使用中' } },
  ], mappings: [] }) : Response.json({ registered: true, sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: JSON.parse(String(init?.body)).sourceRecordId }))
  await request(f.app).post('/api/folio-existing-bindings/products').set('Cookie', 'passauth_session=test-only').send({ sourceRecordId: old.id, folioRecordId: 'stable-sku', recordVersion: 1, recordVersions: { 'stale-parent': 1, 'stable-sku': 1 }, expectedSource: old }).expect(409)
  expect(f.repository.getFolioSourceRecord('products', old.id)).toEqual(old)
  expect(f.repository.getFolioBindingMetadata('products', old.id)).toBeUndefined()
})

it('selects a customer-tagged counterparty entity using its full legal name', async () => {
  const f = await fixture()
  const entity = { id: 'new-customer-entity', kind: 'entities', version: 3, availability: 'available', code: 'FE-TEST', fields: { 全名: '应选用的法律主体全名', 集团名称: '不能采用的集团名称', 简称: '主体简称', 主体用途: ['往来主体'], 往来角色: ['客户', '供应商'], 资料状态: '使用中' } }
  f.fetcher.mockImplementation(async (url, init) => String(url).endsWith('/catalog')
    ? Response.json({ records: [entity], mappings: [] })
    : Response.json({ registered: true, sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: JSON.parse(String(init?.body)).sourceRecordId }))
  await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: entity.id, recordVersion: entity.version - 1 }).expect(409)
  const selected = await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: entity.id, recordVersion: entity.version }).expect(201)
  expect(selected.body.record).toMatchObject({ name: entity.fields.全名, shortName: entity.fields.简称 })
  const registration = JSON.parse(String(f.fetcher.mock.calls.find(([url]) => String(url).endsWith('/bindings'))![1]?.body))
  expect(registration.fieldBindings.name).toEqual({ recordId: entity.id, fieldName: '全名' })
})

it('rejects groups, missing customer role, wrong purpose and inactive entities at direct customer selection', async () => {
  const f = await fixture()
  const base = { id: 'candidate', kind: 'entities', version: 1, availability: 'available', fields: { 全名: '主体', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' } }
  const rejected = [
    { ...base, id: 'group-customer', kind: 'groups', fields: { 集团名称: '集团', 往来角色: ['客户'], 资料状态: '使用中' } },
    { ...base, id: 'no-role', fields: { ...base.fields, 往来角色: [] } },
    { ...base, id: 'supplier-only', fields: { ...base.fields, 往来角色: ['供应商'] } },
    { ...base, id: 'own-only', fields: { ...base.fields, 主体用途: ['我方主体'] } },
    { ...base, id: 'inactive', fields: { ...base.fields, 资料状态: '停用' } },
    { ...base, id: 'archived', fields: { ...base.fields, 资料状态: '归档' } },
  ]
  f.fetcher.mockImplementation(async () => Response.json({ records: rejected, mappings: [] }))
  for (const record of rejected) await request(f.app).post('/api/folio-bindings/customers').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: record.id, recordVersion: record.version }).expect(409)
  expect(f.fetcher.mock.calls.every(([url]) => String(url).endsWith('/catalog'))).toBe(true)
})

it('requires the supplier entity role for upstream selection while retaining own-entity purpose selection', async () => {
  const f = await fixture()
  const entity = { id: 'supplier-entity', kind: 'entities', version: 1, availability: 'available', fields: { 全名: '供应商主体', 简称: '', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' } }
  f.fetcher.mockImplementation(async (url, init) => String(url).endsWith('/catalog') ? Response.json({ records: [entity], mappings: [] }) : Response.json({ registered: true, sourceSystem: 'formdesk', sourceTable: 'upstream_companies', sourceRecordId: JSON.parse(String(init?.body)).sourceRecordId }))
  await request(f.app).post('/api/folio-bindings/upstreamCompanies').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: entity.id, recordVersion: 1 }).expect(409)
  entity.fields.往来角色 = ['供应商']
  const selected = await request(f.app).post('/api/folio-bindings/upstreamCompanies').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: entity.id, recordVersion: 1 }).expect(201)
  expect(selected.body.record.name).toBe('供应商主体')
})

it('keeps existing group mappings and untagged entities readable without rewriting warehouse relationships or rebinding', async () => {
  const f = await fixture()
  const sources = f.repository.listRecords('customers')
  const groupSource = sources[0]!, entitySource = sources[1]!
  const warehouses = f.repository.listRecords('warehouses')
  const group = { id: 'legacy-group', kind: 'groups', version: 2, availability: 'available', code: 'FG-OLD', fields: { 集团名称: '历史集团', 往来角色: ['客户'], 资料状态: '使用中' } }
  const entity = { id: 'legacy-fe', kind: 'entities', version: 3, availability: 'available', code: 'FE-OLD', fields: { 全名: '历史无标签主体', 主体用途: ['往来主体'], 资料状态: '使用中' } }
  const selectable = { ...entity, id: 'eligible-fe', fields: { ...entity.fields, 全名: '可选客户主体', 往来角色: ['客户'] } }
  const mappings = [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: groupSource.id, recordId: group.id }, { sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: entitySource.id, recordId: entity.id }]
  f.fetcher.mockImplementation(async () => Response.json({ records: [group, entity, selectable, { ...group, id: 'unbound-group' }, { ...entity, id: 'unbound-fe' }], mappings }))
  const catalog = await request(f.app).get('/api/folio-catalog?resource=customers').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(catalog.body.records.map((record: { id: string }) => record.id)).toEqual([group.id, entity.id, selectable.id])
  await request(f.app).post('/api/folio-existing-bindings/customers').set('Cookie', 'passauth_session=test-only').send({ sourceRecordId: groupSource.id, folioRecordId: selectable.id, recordVersion: 3, recordVersions: { [selectable.id]: 3 }, expectedSource: groupSource }).expect(409)
  expect(f.repository.listRecords('warehouses')).toEqual(warehouses)
  expect(f.repository.listRecords('customers')).toEqual(sources)
})

it('reads all shared draft customer identities without exposing fields', async () => {
  const f = await fixture(false, false)
  const user = f.repository.getUserByUsername('consumer-test')!
  const visible = f.repository.createRecord('customers', { name: '历史集团', shortName: '历史' })
  const hidden = f.repository.createRecord('customers', { name: '不可见集团', shortName: '' })
  assignSyntheticCustomer(f.sqlitePath, user.id, visible.id)
  const group = { id: 'draft-group', kind: 'groups', version: 1, availability: 'available', fields: { 集团名称: '历史集团', secret: 'must-not-leak' } }
  f.fetcher.mockImplementation(async () => Response.json({ records: [group, { ...group, id: 'hidden-group' }], mappings: [
    { sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: visible.id, recordId: group.id },
    { sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: hidden.id, recordId: 'hidden-group' },
  ] }))
  const response = await request(f.app).get('/api/draft-customer-catalog').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(response.body.bindings).toEqual([{ sourceRecordId: visible.id, folioRecordId: group.id }, { sourceRecordId: hidden.id, folioRecordId: 'hidden-group' }])
  expect(response.body.records).toEqual([{ id: group.id, kind: 'groups', version: 1, availability: 'available', fields: {} }, { id: 'hidden-group', kind: 'groups', version: 1, availability: 'available', fields: {} }])
  expect(response.headers['cache-control']).toBe('private, no-store')
  expect(f.previewCalls.some(call => call.moduleKey === 'folio')).toBe(false)
  expect(customerPermissions(f.sqlitePath, visible.id)).toEqual([{ userId: user.id, customerId: visible.id }])
  expect(f.repository.listRecords('customers').find(row => row.id === visible.id)?.name).toBe('历史集团')
  f.fetcher.mockImplementation(async () => Response.json({ records: [], mappings: [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: visible.id, recordId: group.id }] }))
  await request(f.app).get('/api/draft-customer-catalog').set('Cookie', 'passauth_session=test-only').expect(503)
  f.fetcher.mockImplementation(async () => new Response('{}', { status: 503 }))
  await request(f.app).get('/api/draft-customer-catalog').set('Cookie', 'passauth_session=test-only').expect(503)
})

it('selects and enrolls independent products through one Folio record while preserving the document name', async () => {
  const f = await fixture()
  const products = ['16KG/箱', '8KG/箱', '12KG/箱'].map((specification, index) => ({
    id: `product-${index}`,
    kind: 'products',
    version: 4,
    availability: 'available',
    legacySkuRecordIds: [`old-sku-${index}`],
    fields: { 产品名称: '合成黄油', 产品全名: `合成黄油 ${specification}`, 规格名称: specification },
  }))
  const migrated = products[2]
  const sku = migrated.legacySkuRecordIds[0]
  const local = f.repository.provisionFolioRecord('products', sku, {
    officialName: '合成黄油', specification: '12KG/箱', aliasName: '', unit: '箱', requiresContract: false,
  }, { officialName: migrated.id, specification: sku }).record
  f.repository.activateFolioRecord('products', local.id)
  const db = new DatabaseSync(f.sqlitePath)
  try {
    migrateFolioProductReferences(db, readFolioProductAliases({ records: products }), true)
  } finally { db.close() }
  const evidenceAt = '2026-11-19T00:00:00Z'
  const sources = [{ sourceTable: 'products', sourceRecordId: local.id }]
  const currentRefs = {
    officialName: { recordId: migrated.id, kind: 'products', version: 4, fieldName: '产品名称' },
    specification: { recordId: migrated.id, kind: 'products', version: 4, fieldName: '规格名称' },
  }
  const archivedRefs = {
    officialName: { ...currentRefs.officialName, version: 2 },
    specification: { ...currentRefs.specification, recordId: sku, kind: 'skus', version: 3 },
  }
  const mappings: Array<{ sourceSystem: string; sourceTable: string; sourceRecordId: string; recordId: string }> = [{ sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: local.id, recordId: migrated.id }]
  f.fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/catalog')) return new Response(JSON.stringify({ records: products, mappings }))
    if (String(url).endsWith('/source-snapshots')) {
      expect(JSON.parse(String(init?.body))).toEqual({ sources })
      return Response.json({ snapshots: [{
        ...sources[0], managed: true, selectable: true, resolvedAt: evidenceAt, revisions: [], selectionIssues: [],
        fields: { officialName: '合成黄油', specification: '12KG/箱' }, fieldRefs: currentRefs,
      }] })
    }
    if (String(url).includes('/revisions/')) {
      const fields = String(url).endsWith(`/skus/${sku}/revisions/3`)
        ? { ...archivedRefs.specification, fields: { 规格名称: '原包装 12KG/箱' } }
        : { ...archivedRefs.officialName, fields: { 产品名称: '原合成黄油' } }
      return Response.json({ ...fields, evidenceAt, source: 'history', metadataCompleteness: 'full', code: null, availability: 'available' })
    }
    const body = JSON.parse(String(init?.body))
    const recordId = body.fieldBindings.officialName.recordId
    expect(body.fieldBindings).toEqual({
      officialName: { recordId, fieldName: '产品名称' },
      specification: { recordId, fieldName: '规格名称' },
    })
    expect(body.recordVersions).toEqual({ [recordId]: 4 })
    mappings.push({ sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: body.sourceRecordId, recordId })
    return new Response(JSON.stringify({ registered: true, sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: body.sourceRecordId }))
  })

  const catalog = await request(f.app).get('/api/folio-catalog?resource=products').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(catalog.body.records).toMatchObject(products)

  const first = await f.post().send({ folioRecordId: products[0].id, recordVersion: 4 }).expect(201)
  const second = await request(f.app).post('/internal/folio/ensure/products')
    .set('x-folio-service-token', 'test-only-service')
    .send({ folioRecordId: products[1].id, recordVersion: 4 }).expect(200)
  expect(second.body.sourceRecordId).not.toBe(first.body.record.id)
  expect(first.body.record).toMatchObject({ officialName: '合成黄油', specification: '16KG/箱' })
  expect(f.repository.getFolioSourceRecord('products', second.body.sourceRecordId)).toMatchObject({ officialName: '合成黄油', specification: '8KG/箱' })
  expect(f.repository.getFolioBindings('products', second.body.sourceRecordId)).toEqual({ officialName: products[1].id, specification: products[1].id })
  await f.post().send({ folioRecordId: products[0].legacySkuRecordIds[0], recordVersion: 1 }).expect(409)

  const cookie = 'passauth_session=test-only'
  const bootstrap = await request(f.app).get('/api/bootstrap').set('Cookie', cookie).expect(200)
  const draft = {
    ...createBlankDraftValues(bootstrap.body),
    productId: local.id,
    lineItems: [{ ...createEmptyLineItem(), productId: local.id, vehicleNumber: '苏A10001', pickupQuantity: '3', deliveryQuantity: '3' }],
  }
  const captured = await request(f.app).post('/api/folio-document-snapshots').set('Cookie', cookie).send({ draft, sources }).expect(200)
  expect(captured.body.snapshots[0].fieldRefs).toEqual(currentRefs)
  const current = await request(f.app).post('/api/document/resolve').set('Cookie', cookie).send({ draft }).expect(200)
  expect(current.body.pickupDocument).toMatchObject({ productName: '合成黄油', productSpecification: '12KG/箱' })
  const archived = await request(f.app).post('/api/document/resolve').set('Cookie', cookie)
    .send({ draft, folioSnapshots: [{ ...sources[0], fieldRefs: archivedRefs }] }).expect(200)
  expect(archived.body.pickupDocument).toMatchObject({ productName: '原合成黄油', productSpecification: '原包装 12KG/箱' })
})
