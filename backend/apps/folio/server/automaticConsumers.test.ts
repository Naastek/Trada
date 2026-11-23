import type { DraftFormValues } from '../../formdesk/shared/types.js'
import { createFolioDocumentSnapshotClient } from '../../formdesk/server/folioDocumentSnapshots.js'
import { createDocumentFolioSnapshotResolver } from '../../formdesk/server/documentFolioSnapshots.js'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Server } from 'node:http'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createPrimaryRuntime } from './primaryRuntime.js'
import type { ProjectionConfig } from './projectionService.js'
import { createApp as createFormdeskApp } from '../../formdesk/server/createApp.js'
import { createRepository as createFormdeskRepository } from '../../formdesk/server/repository.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const token = 'synthetic-folio-service-only'
const close = (server: Server) => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
async function fixture(configured: boolean | ProjectionConfig = true, intervalMs = 60_000) {
  const directory = mkdtempSync(join(tmpdir(), 'folio-auto-http-'))
  const formdeskPath = join(directory, 'formdesk.sqlite')
  const formdesk = createFormdeskRepository({ sqlitePath: formdeskPath })
  let folioUrl = ''
  let failRegistration = false, loseReceipt = false, corruptReadback = false, loseRegistrationReceipt = false
  const formdeskServer = createFormdeskApp(formdesk, { folioApiBaseUrl: 'http://127.0.0.1:1', folioServiceToken: token,
    folioFetch: async (input, init) => {
      if (failRegistration && String(input).endsWith('/bindings')) return new Response('{}', { status: 503 })
      const response = await fetch(String(input).replace('http://127.0.0.1:1', folioUrl), init)
      if (loseRegistrationReceipt && String(input).endsWith('/bindings')) { loseRegistrationReceipt = false; throw new Error('synthetic lost registration receipt') }
      return response
    },
  }).listen(0, '127.0.0.1')
  await once(formdeskServer, 'listening')
  const formdeskUrl = `http://127.0.0.1:${(formdeskServer.address() as { port: number }).port}`
  const runtime = createPrimaryRuntime({ sqlitePath: join(directory, 'folio.sqlite'), config: null,
    projectionConfig: typeof configured === 'object' ? configured : configured ? { formdesk: { baseUrl: formdeskUrl, token } } : null,
    paused: false, intervalMs,
    fetcher: async (input, init) => {
      const response = await fetch(input, init)
      if (loseReceipt && String(input).includes('/ensure/')) { loseReceipt = false; throw new Error('synthetic lost receipt') }
      if (corruptReadback && String(input).includes('/projections/') && !init?.method) {
        const value = await response.json() as Record<string, unknown>
        return Response.json({ ...value, registeredBinding: { ...(value.registeredBinding as object), folioRecordId: 'different-identity' } })
      }
      return response
    },
    auth: { authOverride: { authUserId: 'editor', username: 'editor', displayName: '资料维护人', isPlatformAdmin: false, canEdit: true } },
  })
  const server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening')
  folioUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  cleanups.push(async () => { runtime.pause(); await runtime.service.stop(); await close(server); await close(formdeskServer); await runtime.stop(); formdesk.close(); rmSync(directory, { recursive: true, force: true }) })
  const create = async (kind: string, fields: Record<string, unknown>) => (await request(server).post(`/api/records/${kind}`).set('x-folio-request-id', randomUUID()).send({ fields }).expect(201)).body.record
  const sync = () => request(server).post('/api/sync/run').expect(200)
  const sql = (statement: string) => { const db = new DatabaseSync(formdeskPath, { readOnly: true }); try { return db.prepare(statement).all() } finally { db.close() } }
  return { runtime, formdesk, server, formdeskServer, create, sync, sql, failRegistration(value: boolean) { failRegistration = value }, loseReceipt() { loseReceipt = true }, loseRegistrationReceipt() { loseRegistrationReceipt = true }, corruptReadback(value: boolean) { corruptReadback = value } }
}
const customerFields = { 全名: 'QA 新客户', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' }

it('receives newly created data through normal background synchronization without a browser intake or activation', async () => {
  const f = await fixture(true, 20)
  f.runtime.start()
  const entity = await f.create('entities', customerFields)
  await vi.waitFor(() => {
    const id = f.formdesk.findFolioBindingSource('customers', entity.id)
    expect(id).toBeTruthy()
    expect(f.formdesk.getFolioBindingMetadata('customers', id!)?.status).toBe('active')
  }, { interval: 20, timeout: 3000 })
})

it('automatically receives every supported FormDesk identity, backfills old records and preserves business settings and permissions', async () => {
  const f = await fixture()
  const ordinary = f.formdesk.provisionPlatformUserProfile('ordinary', { username: 'ordinary', name: '普通制单人' })
  const before = f.formdesk.listMasterData()
  const group = await f.create('groups', { 集团名称: 'QA 集团', 往来角色: ['客户'] })
  const entity = await f.create('entities', { ...customerFields, 所属集团: [group.id], 主体用途: ['往来主体', '我方主体'], 往来角色: ['客户', '供应商'] })
  const product = await f.create('products', { 产品名称: 'QA 产品' })
  const sku = await f.create('skus', { 所属产品: [product.id], 每包装净含量: 5, 计量单位: 'kg', 包装单位: '箱' })
  const sibling = await f.create('skus', { 所属产品: [product.id], 每包装净含量: 10, 计量单位: 'kg', 包装单位: '箱' })
  const standalone = await f.create('products', { 产品名称: 'QA 无规格产品' })
  const location = await f.create('locations', { 仓库名称: 'QA 共同仓库', 所属集团: [group.id], 联系人: 'QA 收货人' })
  const sent = await f.sync()
  for (const [resource, identity] of [['customers', entity.id], ['upstreamCompanies', entity.id], ['serviceCompanies', entity.id], ['products', sku.id], ['products', sibling.id], ['products', standalone.id], ['warehouses', location.id]] as const) {
    const source = f.formdesk.findFolioBindingSource(resource, identity)
    expect(source, resource).toBeTruthy()
    expect(f.formdesk.getFolioBindingMetadata(resource, source!)?.status).toBe('active')
  }
  expect(sent.body.primary.deliveries.filter((job: { target: string }) => job.target === 'projection').every((job: { state: string }) => job.state === 'succeeded')).toBe(true)
  expect(sent.body.primary.deliveries.some((job: { target: string; state: string }) => job.target === 'backup' && job.state === 'failed')).toBe(true)
  const customerId = f.formdesk.findFolioBindingSource('customers', entity.id)!
  const productId = f.formdesk.findFolioBindingSource('products', sku.id)!
  const warehouseId = f.formdesk.findFolioBindingSource('warehouses', location.id)!
  expect(f.formdesk.getFolioSourceRecord('warehouses', warehouseId)?.customerId).toBe('')
  f.formdesk.setUserCustomerPermissionsByAuthUserId('ordinary', [before.customers[0].id], { actorAuthUserId: 'synthetic-permission-admin' })
  const scoped = f.formdesk.getUserById(ordinary.id)!
  expect(f.formdesk.listRecords('warehouses', scoped)).not.toContainEqual(expect.objectContaining({ id: warehouseId }))
  expect(() => f.formdesk.updateWarehouseSettings(warehouseId, { customerId: before.customers[0].id }, scoped)).toThrow('无权访问该客户资料')
  f.formdesk.updateProductSettings(productId, { aliasName: '用户维护别称', unit: '箱', requiresContract: false })
  f.formdesk.updateCustomerSettings(customerId, { pickupServiceCompanyId: before.serviceCompanies[0].id, deliveryServiceCompanyId: '' })
  f.formdesk.updateWarehouseSettings(warehouseId, { customerId })
  const boundBefore = f.sql('select resource_type,source_id,folio_record_id from folio_source_bindings order by resource_type,source_id')
  await f.sync(); await f.sync()
  expect(f.sql('select resource_type,source_id,folio_record_id from folio_source_bindings order by resource_type,source_id')).toEqual(boundBefore)
  expect(f.formdesk.getFolioSourceRecord('products', productId)).toMatchObject({ aliasName: '用户维护别称', unit: '箱', requiresContract: false })
  expect(f.formdesk.getFolioSourceRecord('customers', customerId)?.pickupServiceCompanyId).toBe(before.serviceCompanies[0].id)
  expect(f.formdesk.getFolioSourceRecord('warehouses', warehouseId)?.customerId).toBe(customerId)
  expect(f.formdesk.listRecords('customers', f.formdesk.getUserById(ordinary.id)!)).not.toContainEqual(expect.objectContaining({ id: customerId }))
  expect(f.sql(`select * from user_customer_permissions where customer_id='${customerId}'`)).toEqual([])
  expect(f.sql(`select distinct actor_user_id from folio_source_binding_audit_logs where source_id='${customerId}'`)).toEqual([{ actor_user_id: 'folio:service' }])
  expect(f.formdesk.listRecords('customers')).toEqual(expect.arrayContaining(before.customers))
  expect(f.formdesk.findFolioBindingSource('customers', group.id)).toBeUndefined()
})

it('retries failed registration and lost responses without duplicates, including records whose job was already marked complete', async () => {
  const f = await fixture()
  const entity = await f.create('entities', customerFields)
  f.runtime.repository.primary!.finish(entity.id, 'projection', 1, 'succeeded')
  f.failRegistration(true)
  const failed = await f.sync()
  expect(failed.body.primary.deliveries.find((job: { recordId: string; target: string }) => job.recordId === entity.id && job.target === 'projection')?.state).toBe('failed')
  const source = f.formdesk.findFolioBindingSource('customers', entity.id)!
  expect(source).toBeTruthy()
  expect(f.formdesk.listRecords('customers')).not.toContainEqual(expect.objectContaining({ id: source }))
  f.failRegistration(false); f.loseReceipt()
  await f.sync()
  await f.sync()
  expect(f.formdesk.findFolioBindingSource('customers', entity.id)).toBe(source)
  expect(f.formdesk.getFolioBindingMetadata('customers', source)?.status).toBe('active')
  expect(f.formdesk.listRecords('customers').filter(row => row.id === source)).toHaveLength(1)
})

it('rejects unauthenticated, forged, stale and ineligible intake without granting permissions', async () => {
  const f = await fixture()
  const entity = await f.create('entities', customerFields)
  const post = (id: string, version = 1) => request(f.formdeskServer).post('/internal/folio/ensure/customers').send({ folioRecordId: id, recordVersion: version })
  await post(entity.id).expect(401)
  await post(entity.id).set('x-folio-service-token', 'wrong').expect(401)
  await post(entity.id, 999).set('x-folio-service-token', token).expect(409)
  await post('not-in-folio').set('x-folio-service-token', token).expect(409)
  for (const fields of [{ ...customerFields, 全名: 'QA 仅供应商', 往来角色: ['供应商'] }, { ...customerFields, 全名: 'QA 归档', 资料状态: '归档' }, { ...customerFields, 全名: 'QA 我方', 主体用途: ['我方主体'] }]) {
    const invalid = await f.create('entities', fields)
    await post(invalid.id).set('x-folio-service-token', token).expect(409)
  }
  const unavailable = await f.create('entities', { ...customerFields, 全名: 'QA 已归档' })
  const missing = f.runtime.repository.markSyncStatus(unavailable.id, { status: 'missing' })
  const archived = f.runtime.repository.archiveMissingRecord({ id: unavailable.id, expectedVersion: missing.version, actorAuthUserId: 'synthetic-admin' })
  await post(archived.id, archived.version).set('x-folio-service-token', token).expect(409)
  await f.sync()
  expect(f.formdesk.listRecords('customers').filter(row => row.name.startsWith('QA ')).map(row => row.name)).toEqual(['QA 新客户'])
})

it.each([false, { stoka: { baseUrl: 'http://127.0.0.1:1', token } }])('reports missing or unreachable consumer configuration as failed for eligible records (%j)', async configured => {
  const f = await fixture(configured)
  const group = configured ? await f.create('groups', { 集团名称: 'QA 无法连接的客户集团', 往来角色: ['客户'] }) : null
  const entity = await f.create('entities', customerFields)
  const sent = await f.sync()
  const projectionState = (id: string) => sent.body.primary.deliveries
    .find((job: { recordId: string; target: string }) => job.recordId === id && job.target === 'projection')?.state
  expect(projectionState(entity.id)).toBe(configured ? 'succeeded' : 'failed')
  if (group) expect(projectionState(group.id)).toBe('failed')
})

it('keeps available records eligible for FormDesk when an older client submits an empty status', async () => {
  const f = await fixture()
  const entity = await f.create('entities', customerFields)
  const edited = await request(f.server).put(`/api/records/entities/${entity.id}`).send({ version: 1, fields: { ...entity.fields, 资料状态: null } }).expect(200)
  expect(edited.body.record).toMatchObject({ availability: 'available', fields: { 资料状态: '正常' } })
  await f.sync()
  expect(f.formdesk.findFolioBindingSource('customers', entity.id)).toBeTruthy()
})

it('receives newly valid edited identities and projects shared changes without replacing warehouse assignments', async () => {
  const f = await fixture()
  const entity = await f.create('entities', { ...customerFields, 往来角色: [] })
  await f.sync()
  expect(f.formdesk.findFolioBindingSource('customers', entity.id)).toBeUndefined()
  await request(f.server).put(`/api/records/entities/${entity.id}`).send({ version: 1, fields: { ...entity.fields, 往来角色: ['客户'] } }).expect(200)
  const customerId = f.formdesk.findFolioBindingSource('customers', entity.id)!
  expect(customerId).toBeTruthy()
  const location = await f.create('locations', { 仓库名称: 'QA 原仓库' })
  await f.sync()
  const id = f.formdesk.findFolioBindingSource('warehouses', location.id)!
  f.formdesk.updateWarehouseSettings(id, { customerId })
  await request(f.server).put(`/api/records/locations/${location.id}`).send({ version: 1, fields: { ...location.fields, 仓库名称: 'QA 新仓库', 联系人: '新联系人' } }).expect(200)
  expect(f.formdesk.getFolioSourceRecord('warehouses', id)).toMatchObject({ customerId, warehouseName: 'QA 新仓库', destinationName: 'QA 新仓库', receiverName: '新联系人' })
  await request(f.server).put(`/api/records/entities/${entity.id}`).send({ version: 2, fields: { ...entity.fields, 往来角色: ['客户'], 全名: 'QA 客户新名称' } }).expect(200)
  expect(f.formdesk.getFolioSourceRecord('customers', customerId)?.name).toBe('QA 客户新名称')
})

it('serializes concurrent service intake and recovers a pending identity at a newer Folio version', async () => {
  const f = await fixture()
  const entity = await f.create('entities', customerFields)
  f.failRegistration(true)
  await f.sync()
  const id = f.formdesk.findFolioBindingSource('customers', entity.id)!
  await request(f.server).put(`/api/records/entities/${entity.id}`).send({ version: 1, fields: { ...entity.fields, 全名: 'QA 升版后客户' } }).expect(200)
  f.failRegistration(false)
  const results = await Promise.all(Array.from({ length: 3 }, () => request(f.formdeskServer).post('/internal/folio/ensure/customers').set('x-folio-service-token', token).send({ folioRecordId: entity.id, recordVersion: 2 })))
  expect(results.map(response => response.status)).toEqual([200, 200, 200])
  expect(results.every(response => response.body.sourceRecordId === id && response.body.state === 'active')).toBe(true)
  expect(f.formdesk.getFolioSourceRecord('customers', id)?.name).toBe('QA 升版后客户')
  expect(f.sql(`select id from customers where id='${id}'`)).toHaveLength(1)
})

it('does not merge an unrelated same-name historical customer and still receives independent records on partial failure', async () => {
  const f = await fixture()
  const historical = f.formdesk.createRecord('customers', { name: 'QA 新客户', shortName: '历史维护值' })
  const entity = await f.create('entities', customerFields)
  const supplier = await f.create('entities', { ...customerFields, 全名: 'QA 独立供应商', 往来角色: ['供应商'] })
  const sent = await f.sync()
  expect(sent.body.primary.deliveries.some((job: { target: string; state: string }) => job.target === 'projection' && job.state === 'failed')).toBe(true)
  expect(f.formdesk.findFolioBindingSource('customers', entity.id)).toBeUndefined()
  expect(f.formdesk.getFolioSourceRecord('customers', historical.id)).toEqual(historical)
  expect(f.formdesk.findFolioBindingSource('upstreamCompanies', supplier.id)).toBeTruthy()
})

it('does not mark intake complete when an active readback belongs to a different Folio identity', async () => {
  const f = await fixture()
  const entity = await f.create('entities', customerFields)
  f.corruptReadback(true)
  const failed = await f.sync()
  expect(failed.body.primary.deliveries.find((job: { recordId: string; target: string }) => job.recordId === entity.id && job.target === 'projection')?.state).toBe('failed')
  const id = f.formdesk.findFolioBindingSource('customers', entity.id)
  f.corruptReadback(false)
  const recovered = await f.sync()
  expect(f.formdesk.findFolioBindingSource('customers', entity.id)).toBe(id)
  expect(recovered.body.primary.deliveries.find((job: { recordId: string; target: string }) => job.recordId === entity.id && job.target === 'projection')?.state).toBe('succeeded')
})

it('resumes a remotely registered but locally pending identity after losing the registration response', async () => {
  const f = await fixture()
  const entity = await f.create('entities', customerFields)
  f.loseRegistrationReceipt()
  await f.sync()
  const source = f.formdesk.findFolioBindingSource('customers', entity.id)!
  expect(f.formdesk.getFolioBindingMetadata('customers', source)?.status).toBe('pending')
  expect(f.runtime.repository.listSourceMappings()).toContainEqual(expect.objectContaining({ sourceRecordId: source, recordId: entity.id }))
  expect(f.formdesk.listRecords('customers')).not.toContainEqual(expect.objectContaining({ id: source }))
  await f.sync()
  expect(f.formdesk.findFolioBindingSource('customers', entity.id)).toBe(source)
  expect(f.formdesk.getFolioBindingMetadata('customers', source)?.status).toBe('active')
})

it('reuses a historical confirmed mapping without replacing IDs, warehouse relations or permission assignments', async () => {
  const f = await fixture()
  const historical = f.formdesk.listRecords('customers')[0]
  const admin = f.formdesk.listUsers().find(user => user.role === 'admin')!
  const warehouses = f.formdesk.listRecords('warehouses')
  const permissions = f.sql('select user_id,customer_id from user_customer_permissions order by user_id,customer_id')
  const entity = await f.create('entities', { ...customerFields, 全名: 'QA 已确认历史客户', 简称: '历史客户' })
  const fields = { name: 'QA 已确认历史客户', shortName: '历史客户' }
  f.formdesk.provisionExistingFolioRecord('customers', historical.id, entity.id, fields, historical as unknown as Record<string, unknown>, { name: entity.id, shortName: entity.id }, admin)
  await request(f.server).post('/internal/consumers/formdesk/bindings').set('x-folio-service-token', token).send({
    sourceTable: 'customers', sourceRecordId: historical.id, fields, recordVersions: { [entity.id]: 1 },
    fieldBindings: { name: { recordId: entity.id, fieldName: '全名' }, shortName: { recordId: entity.id, fieldName: '简称' } },
  }).expect(201)
  f.formdesk.activateFolioRecord('customers', historical.id, admin, fields)
  await f.sync()
  expect(f.formdesk.findFolioBindingSource('customers', entity.id)).toBe(historical.id)
  expect(f.formdesk.getFolioSourceRecord('customers', historical.id)).toMatchObject({ ...historical, ...fields })
  expect(f.formdesk.listRecords('warehouses')).toEqual(warehouses)
  expect(f.sql('select user_id,customer_id from user_customer_permissions order by user_id,customer_id')).toEqual(permissions)
})

it('rejects new FormDesk capture after an automatic customer loses its role while preserving frozen evidence', async () => {
  const f = await fixture()
  const entity = await f.create('entities', { ...customerFields, 全名: 'QA 角色撤销客户' })
  await f.sync()
  const id = f.formdesk.findFolioBindingSource('customers', entity.id)!
  const user = f.formdesk.listUsers().find(row => row.role === 'admin')!
  const draft = { customerId: id, productId: '', serviceCompanyId: '', pickupServiceCompanyId: '', deliveryServiceCompanyId: '', lineItems: [] } as unknown as DraftFormValues
  const client = createFolioDocumentSnapshotClient({ baseUrl: `http://127.0.0.1:${(f.server.address() as { port: number }).port}`, token })
  const resolver = createDocumentFolioSnapshotResolver(f.formdesk, client)
  const sources = [{ sourceTable: 'customers', sourceRecordId: id }]
  const frozen = await resolver.capture(draft, user, sources)
  await request(f.server).put(`/api/records/entities/${entity.id}`).send({ version: entity.version, fields: { ...entity.fields, 往来角色: [] } }).expect(200)
  await expect(resolver.capture(draft, user, sources)).rejects.toMatchObject({ status: 409 })
  const current = await request(f.server).post('/internal/consumers/formdesk/source-snapshots').set('x-folio-service-token', token).send({ sources }).expect(200)
  expect(current.body.snapshots[0]).toMatchObject({ selectable: false, selectionIssues: [expect.objectContaining({ reason: 'ineligible-purpose' })] })
  const historical = await resolver.resolve(draft, user, frozen)
  expect(historical.folioSnapshots[0]).toMatchObject({ sourceTable: 'customers', sourceRecordId: id, fieldRefs: frozen[0].fieldRefs })
  expect(historical.folioSnapshots[0].fieldRefs.name).toMatchObject({ recordId: entity.id, version: 1, fieldName: '全名' })
  expect(historical.masterData.customers.find(row => row.id === id)?.name).toBe('QA 角色撤销客户')
})

it('rejects a supplier role removed from an automatically received FormDesk upstream identity', async () => {
  const f = await fixture()
  const entity = await f.create('entities', { ...customerFields, 全名: 'QA 角色撤销供应商', 往来角色: ['供应商'] })
  await f.sync()
  const id = f.formdesk.findFolioBindingSource('upstreamCompanies', entity.id)!
  await request(f.server).put(`/api/records/entities/${entity.id}`).send({ version: entity.version, fields: { ...entity.fields, 往来角色: ['客户'] } }).expect(200)
  const result = await request(f.server).post('/internal/consumers/formdesk/source-snapshots').set('x-folio-service-token', token).send({ sources: [{ sourceTable: 'upstream_companies', sourceRecordId: id }] }).expect(200)
  expect(result.body.snapshots[0]).toMatchObject({ selectable: false, selectionIssues: [expect.objectContaining({ reason: 'ineligible-purpose' })] })
})

it('keeps an explicitly mapped historical FormDesk entity selectable without inferring missing roles', async () => {
  const f = await fixture()
  const historical = f.formdesk.listRecords('customers')[0]
  const user = f.formdesk.listUsers().find(row => row.role === 'admin')!
  const entity = await f.create('entities', { 全名: historical.name, 简称: historical.shortName, 主体用途: ['往来主体'], 往来角色: [] })
  const fields = { name: historical.name, shortName: historical.shortName }
  f.formdesk.provisionExistingFolioRecord('customers', historical.id, entity.id, fields, historical as unknown as Record<string, unknown>, { name: entity.id, shortName: entity.id }, user)
  await request(f.server).post('/internal/consumers/formdesk/bindings').set('x-folio-service-token', token).send({ sourceTable: 'customers', sourceRecordId: historical.id, fields,
    fieldBindings: { name: { recordId: entity.id, fieldName: '全名' }, shortName: { recordId: entity.id, fieldName: '简称' } }, recordVersions: { [entity.id]: entity.version } }).expect(201)
  f.formdesk.activateFolioRecord('customers', historical.id, user, fields)
  await f.sync()
  const sources = [{ sourceTable: 'customers', sourceRecordId: historical.id }]
  const current = await request(f.server).post('/internal/consumers/formdesk/source-snapshots').set('x-folio-service-token', token).send({ sources }).expect(200)
  expect(current.body.snapshots[0].selectable).toBe(true)
  const client = createFolioDocumentSnapshotClient({ baseUrl: `http://127.0.0.1:${(f.server.address() as { port: number }).port}`, token })
  const draft = { customerId: historical.id, productId: '', serviceCompanyId: '', pickupServiceCompanyId: '', deliveryServiceCompanyId: '', lineItems: [] } as unknown as DraftFormValues
  await expect(createDocumentFolioSnapshotResolver(f.formdesk, client).capture(draft, user, sources)).resolves.toEqual([expect.objectContaining({ sourceRecordId: historical.id })])
})
