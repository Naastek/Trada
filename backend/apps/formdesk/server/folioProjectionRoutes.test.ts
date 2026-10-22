import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import express from 'express'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, it, expect } from 'vitest'

import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'
import { createFolioManagedSourceGuard } from './folioManagedSources.js'
import { createTestServerRegistry } from './testServer.js'

const testServers = createTestServerRegistry()
let directory = ''
let repository: Repository | undefined
afterEach(async () => {
  await testServers.closeAll()
  repository?.close()
  repository = undefined
  if (directory) rmSync(directory, { recursive: true, force: true })
  directory = ''
})

it('blocks shared edits and deletes for managed IDs while leaving local fields and unknown IDs writable', async () => {
  directory = mkdtempSync(join(tmpdir(), 'formdesk-folio-'))
  repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') })
  const source = repository.createRecord('products', { officialName: '合成产品', aliasName: '', specification: '16kg/箱', unit: '箱', requiresContract: true })
  const customer = repository.createRecord('customers', { name: '合成客户', shortName: '合成', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
  const heading = repository.createRecord('serviceCompanies', { name: '合成本地主体', shortName: '' })
  const path = join(directory, 'managed.json')
  writeFileSync(path, JSON.stringify({ products: { [source.id]: { officialName: 'folio-product-1', specification: 'folio-sku-1' } }, customers: { [customer.id]: { name: 'folio-customer-1', shortName: 'folio-customer-1' } } }))
  const app = express()
  app.use(express.json())
  app.use('/api/master-data/:resource/:id', createFolioManagedSourceGuard(repository, path))
  app.put('/api/master-data/:resource/:id', (req, res) => {
    if (req.params.id === 'unmapped') { res.json({ ok: true }); return }
    const resource = req.params.resource === 'customers' ? 'customers' : 'products'
    res.json(repository!.updateRecord(resource as never, String(req.params.id), req.body))
  })
  app.delete('/api/master-data/:resource/:id', (_req, res) => res.json({ ok: true }))
  app.use((error: { status?: number }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).end() })
  const server = await testServers.listen(app)
  const url = `/api/master-data/products/${source.id}`
  await request(server).put(url).send({ officialName: '另一个产品', requiresContract: true }).expect(409)
  await request(server).delete(url).expect(409)
  await request(server).put(url).send({ officialName: '合成产品', aliasName: '内部叫法', requiresContract: false }).expect(200)
  expect(repository.listRecords('products').find((record) => record.id === source.id)).toMatchObject({ specification: '16kg/箱', aliasName: '内部叫法' })
  await request(server).put(`/api/master-data/customers/${customer.id}`).send({ name: '合成客户', pickupServiceCompanyId: heading.id }).expect(200)
  expect(repository.listRecords('customers').find((record) => record.id === customer.id)).toMatchObject({ name: '合成客户', shortName: '合成', pickupServiceCompanyId: heading.id })
  await request(server).put('/api/master-data/products/unmapped').send({ officialName: '新产品' }).expect(200)
})

it('accepts only a Folio token, exact source ID, allowed fields and matching previous values', async () => {
  directory = mkdtempSync(join(tmpdir(), 'formdesk-folio-'))
  repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') })
  const source = repository.createRecord('serviceCompanies', { name: '合成主体', shortName: '合成' })
  const path = join(directory, 'managed.json')
  writeFileSync(path, JSON.stringify({ service_companies: { [source.id]: { name: 'folio-entity-1' } } }))
  const server = await testServers.listen(createApp(repository, { folioServiceToken: 'test-folio-service-token', folioManagedSourcesPath: path }))
  const url = `/internal/folio/projections/service_companies/${source.id}`
  const payload = { app: 'formdesk', folioRecordId: 'folio-entity-1', expected: { name: '合成主体' }, fields: { name: '合成主体新名' }, fieldRecords: { name: 'folio-entity-1' } }

  await request(server).get(url).expect(401)
  const snapshot = await request(server).get(url).set('x-folio-service-token', 'test-folio-service-token').expect(200)
  expect(snapshot.body).toEqual({ app: 'formdesk', collection: 'service_companies', sourceId: source.id, fields: { name: '合成主体', shortName: '合成' } })
  await request(server).put(url).send(payload).expect(401)
  await request(server).put(url).set('x-trada-internal-token', 'test-folio-service-token').send(payload).expect(401)
  await request(server).put(url).set('x-folio-service-token', 'test-folio-service-token').send({ ...payload, fields: { customerId: 'other' }, expected: { customerId: '' } }).expect(400)
  await request(server).put(url).set('x-folio-service-token', 'test-folio-service-token').send({ ...payload, app: 'richer' }).expect(400)
  await request(server).put('/internal/folio/projections/service_companies/unknown').set('x-folio-service-token', 'test-folio-service-token').send(payload).expect(403)
  await request(server).put(url).set('x-folio-service-token', 'test-folio-service-token').send({ ...payload, fieldRecords: { name: 'wrong-folio' } }).expect(409)
  await request(server).put(url).set('x-folio-service-token', 'test-folio-service-token').send({ ...payload, expected: { name: '过时前值' } }).expect(409)
  await request(server).put(url).set('x-folio-service-token', 'test-folio-service-token').send(payload).expect(200)
  expect(repository.listRecords('serviceCompanies').find((record) => record.id === source.id)).toMatchObject({ name: '合成主体新名', shortName: '合成' })
  await request(server).put(url).set('x-folio-service-token', 'test-folio-service-token').send(payload).expect(409)
})

it('reads pending and active registered binding identity only with the Folio token', async () => {
  directory = mkdtempSync(join(tmpdir(), 'formdesk-folio-readback-'))
  repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') })
  const provision = repository.provisionFolioRecord('serviceCompanies', 'folio-entity-dynamic', { name: '合成新主体', shortName: '' }, { name: 'folio-entity-dynamic' })
  const server = await testServers.listen(createApp(repository, { folioServiceToken: 'test-folio-service-token' }))
  const url = `/internal/folio/projections/service_companies/${provision.record.id}`
  await request(server).get(url).expect(401)
  const pending = await request(server).get(url).set('x-folio-service-token', 'test-folio-service-token').expect(200)
  expect(pending.body.registeredBinding).toEqual({ status: 'pending', folioRecordId: 'folio-entity-dynamic', fieldRecords: { name: 'folio-entity-dynamic' }, fieldNames: { name: '全名' }, recordLinks: [] })
  repository.activateFolioRecord('serviceCompanies', provision.record.id)
  const active = await request(server).get(url).set('x-folio-service-token', 'test-folio-service-token').expect(200)
  expect(active.body.registeredBinding.status).toBe('active')
})

it('keeps Folio audit rows across initialization and rolls back source changes if audit insert fails', () => {
  directory = mkdtempSync(join(tmpdir(), 'formdesk-folio-audit-'))
  const sqlitePath = join(directory, 'test.sqlite')
  repository = createRepository({ sqlitePath })
  const source = repository.createRecord('serviceCompanies', { name: '合成主体', shortName: '合成' })
  repository.projectFolioRecord('serviceCompanies', source.id, { name: '合成主体' }, { name: '新主体' }, { name: 'folio-entity-1' })
  const inspect = new DatabaseSync(sqlitePath)
  const rows = () => inspect.prepare('select * from folio_projection_audit_logs').all() as Array<Record<string, unknown>>
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toMatchObject({ service_identity: 'folio:service', source_collection: 'serviceCompanies', source_id: source.id })
  expect(JSON.parse(String(rows()[0]?.field_records_json))).toEqual({ name: 'folio-entity-1' })
  repository.close()
  repository = createRepository({ sqlitePath })
  expect(rows()).toHaveLength(1)
  inspect.exec("create trigger fail_folio_audit before insert on folio_projection_audit_logs begin select raise(abort, 'audit unavailable'); end")
  expect(() => repository!.projectFolioRecord('serviceCompanies', source.id, { name: '新主体' }, { name: '应回滚' }, { name: 'folio-entity-1' })).toThrow('audit unavailable')
  expect(repository.listRecords('serviceCompanies').find((record) => record.id === source.id)?.name).toBe('新主体')
  expect(rows()).toHaveLength(1)
  inspect.close()
})

it('enforces separate product and SKU Folio identities for fields on one source row', async () => {
  directory = mkdtempSync(join(tmpdir(), 'formdesk-folio-product-'))
  repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') })
  const source = repository.createRecord('products', { officialName: '合成产品', aliasName: '内部别称', specification: '16kg/箱', unit: '箱', requiresContract: true })
  const path = join(directory, 'managed.json')
  writeFileSync(path, JSON.stringify({ products: { [source.id]: { officialName: 'folio-product-1', specification: 'folio-sku-1' } } }))
  const server = await testServers.listen(createApp(repository, { folioServiceToken: 'test-folio-service-token', folioManagedSourcesPath: path }))
  const url = `/internal/folio/projections/products/${source.id}`
  const payload = { app: 'formdesk', folioRecordId: 'folio-product-1', expected: { officialName: '合成产品', specification: '16kg/箱' }, fields: { officialName: '合成产品新名', specification: '20kg/箱' }, fieldRecords: { officialName: 'folio-product-1', specification: 'folio-sku-1' } }
  await request(server).put(url).set('x-folio-service-token', 'test-folio-service-token').send({ ...payload, fieldRecords: { officialName: 'folio-product-1', specification: 'folio-product-1' } }).expect(409)
  await request(server).put(url).set('x-folio-service-token', 'test-folio-service-token').send(payload).expect(200)
  expect(repository.listRecords('products').find((record) => record.id === source.id)).toMatchObject({ officialName: '合成产品新名', specification: '20kg/箱', aliasName: '内部别称', unit: '箱' })
})

it('projects one warehouse record\'s identity and contact fields without changing its customer binding', async () => {
  directory = mkdtempSync(join(tmpdir(), 'formdesk-folio-warehouse-'))
  repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') })
  const customer = repository.createRecord('customers', { name: 'QA客户', shortName: 'QA' })
  const warehouse = repository.createRecord('warehouses', {
    customerId: customer.id, destinationName: 'QA旧仓', warehouseName: 'QA旧仓',
    receiverName: '原收货人', receiverPhone: '000', receiverAddress: 'QA旧地址',
  })
  const path = join(directory, 'managed.json')
  writeFileSync(path, JSON.stringify({ warehouses: { [warehouse.id]: {
    warehouseName: 'folio-location-1', receiverName: 'folio-location-1', receiverPhone: 'folio-location-1', receiverAddress: 'folio-location-1',
  } } }))
  const app = express()
  app.use(express.json())
  app.use('/api/master-data/:resource/:id', createFolioManagedSourceGuard(repository, path))
  app.put('/api/master-data/:resource/:id', (req, res) => res.json(repository!.updateRecord('warehouses', String(req.params.id), req.body)))
  app.use((error: { status?: number }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).end() })
  const server = await testServers.listen(app)
  const url = `/api/master-data/warehouses/${warehouse.id}`
  await request(server).put(url).send({ ...warehouse, destinationName: '绕过 Folio', warehouseName: 'QA旧仓' }).expect(409)
  await request(server).put(url).send({ ...warehouse, receiverName: '绕过 Folio' }).expect(409)
  await request(server).put(url).send({ ...warehouse, receiverPhone: '111' }).expect(409)
  repository.projectFolioRecord('warehouses', warehouse.id,
    { warehouseName: 'QA旧仓', receiverName: '原收货人', receiverPhone: '000', receiverAddress: 'QA旧地址' },
    { warehouseName: 'QA新仓', receiverName: '新收货人', receiverPhone: '', receiverAddress: 'QA新地址' },
    { warehouseName: 'folio-location-1', receiverName: 'folio-location-1', receiverPhone: 'folio-location-1', receiverAddress: 'folio-location-1' })
  expect(repository.listRecords('warehouses').find((record) => record.id === warehouse.id)).toMatchObject({
    customerId: customer.id, destinationName: 'QA新仓', warehouseName: 'QA新仓', receiverAddress: 'QA新地址', receiverName: '新收货人', receiverPhone: '',
  })
  await request(server).put(url).send({
    ...warehouse,
    destinationName: 'QA新仓', warehouseName: 'QA新仓', receiverAddress: 'QA新地址', receiverName: '新收货人', receiverPhone: '', customerId: customer.id,
  }).expect(200)
  expect(repository.listRecords('warehouses').find((record) => record.id === warehouse.id)).toMatchObject({ customerId: customer.id, receiverName: '新收货人', receiverPhone: '' })
})

it('reads and projects warehouse contacts as optional text with field-level CAS', async () => {
  directory = mkdtempSync(join(tmpdir(), 'formdesk-folio-warehouse-contacts-'))
  repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') })
  const customer = repository.createRecord('customers', { name: 'QA客户', shortName: 'QA' })
  const warehouse = repository.createRecord('warehouses', {
    customerId: customer.id, destinationName: 'QA仓', warehouseName: 'QA仓',
    receiverName: '原收货人', receiverPhone: '000', receiverAddress: 'QA地址',
  })
  const path = join(directory, 'managed.json')
  writeFileSync(path, JSON.stringify({ warehouses: { [warehouse.id]: {
    receiverName: 'folio-location-1', receiverPhone: 'folio-location-1',
  } } }))
  const server = await testServers.listen(createApp(repository, { folioServiceToken: 'test-folio-service-token', folioManagedSourcesPath: path }))
  const url = `/internal/folio/projections/warehouses/${warehouse.id}`
  const headers = { 'x-folio-service-token': 'test-folio-service-token' }
  const payload = {
    app: 'formdesk', folioRecordId: 'folio-location-1',
    expected: { receiverName: '原收货人', receiverPhone: '000' },
    fields: { receiverName: '新收货人', receiverPhone: '' },
    fieldRecords: { receiverName: 'folio-location-1', receiverPhone: 'folio-location-1' },
  }

  const snapshot = await request(server).get(url).set(headers).expect(200)
  expect(snapshot.body.fields).toEqual({
    warehouseName: 'QA仓', receiverName: '原收货人', receiverPhone: '000', receiverAddress: 'QA地址',
  })
  await request(server).put(url).set(headers).send({ ...payload, fields: { receiverName: 123, receiverPhone: '' } }).expect(400)
  await request(server).put(url).set(headers).send({ ...payload, expected: { receiverName: '原收货人', receiverPhone: '过时电话' } }).expect(409)
  await request(server).put(url).set(headers).send({ ...payload, fieldRecords: { receiverName: 'wrong-record', receiverPhone: 'folio-location-1' } }).expect(409)
  await request(server).put(url).set(headers).send(payload).expect(200)
  expect(repository.listRecords('warehouses').find((record) => record.id === warehouse.id)).toMatchObject({
    customerId: customer.id, destinationName: 'QA仓', warehouseName: 'QA仓', receiverName: '新收货人', receiverPhone: '', receiverAddress: 'QA地址',
  })
  const auditDb = new DatabaseSync(join(directory, 'test.sqlite'))
  const audit = auditDb.prepare('select field_records_json from folio_projection_audit_logs').get() as { field_records_json: string }
  expect(JSON.parse(audit.field_records_json)).toEqual(payload.fieldRecords)
  auditDb.close()
})
