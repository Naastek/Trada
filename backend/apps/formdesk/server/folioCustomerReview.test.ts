import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createRepository } from './repository.js'
import { createApp } from './createApp.js'
import { createTestServerRegistry } from './testServer.js'

const servers = createTestServerRegistry()
const cleanups: Array<() => void> = []
afterEach(async () => { await servers.closeAll(); cleanups.splice(0).reverse().forEach(fn => fn()) })
async function fixture(admin = true, dynamic = true) {
  const directory = mkdtempSync(join(tmpdir(), 'formdesk-customer-review-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') })
  cleanups.push(() => repository.close())
  const user = repository.provisionPlatformUserProfile('review-admin', { username: 'review-admin', name: '核对管理员' })
  const customer = dynamic ? repository.provisionFolioRecord('customers', 'group-1', { name: '旧集团', shortName: '旧', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }, { name: 'group-1', shortName: 'group-1' }).record : repository.createRecord('customers', { name: '旧集团', shortName: '旧', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
  if (dynamic) repository.activateFolioRecord('customers', customer.id)
  const warehouse = repository.createRecord('warehouses', { warehouseName: 'QA 仓库', destinationName: 'QA 仓库', customerId: customer.id, receiverName: 'QA', receiverPhone: '000', receiverAddress: '合成地址' })
  const entity = { id: 'entity-1', kind: 'entities', version: 2, availability: 'available', fields: { 全名: 'QA 具体公司', 简称: 'QA 公司', 主体用途: ['往来主体'], 往来角色: ['客户'], 税号: 'QA-TAX', 资料状态: '使用中' } }
  const group = { id: 'group-1', kind: 'groups', version: 1, availability: 'available', fields: { 集团名称: '旧集团', 简称: '旧' } }
  let mappingId = group.id
  let fail = false
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/catalog')) return Response.json({ records: [group, entity], mappings: [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: customer.id, recordId: mappingId }] })
    const input = JSON.parse(String(init?.body))
    mappingId = entity.id // Simulate a committed remote write with a lost reply.
    if (fail) return Response.json({ message: 'synthetic unavailable' }, { status: 503 })
    return Response.json({ registered: true, sourceRecordId: input.sourceRecordId, folioRecordId: input.folioRecordId, legacyGroupId: input.legacyGroupId })
  })
  const server = await servers.listen(createApp(repository, { platformAuthMode: 'required', folioServiceToken: 'synthetic-review-service', folioApiBaseUrl: 'http://127.0.0.1:8797', folioFetch: fetcher, verifyPlatformAccess: async ({ moduleKey }) => ({ moduleKey, accountId: 'review-admin', username: 'review-admin', isPlatformAdmin: admin }) }))
  const post = () => request(server).post('/api/folio-customer-reviews').set('Cookie', 'passauth_session=test-only')
  const body = { sourceRecordId: customer.id, legacyGroupId: group.id, folioRecordId: entity.id, recordVersion: entity.version, expectedSource: { name: customer.name, shortName: customer.shortName }, confirmed: true }
  return { sqlitePath: join(directory, 'test.sqlite'), repository, server, post, body, user, customer, warehouse, entity, group, fetcher, setFailure(value: boolean) { fail = value } }
}

it.each([true, false])('confirms a legacy customer with dynamic binding=%s and preserves local identity, settings, warehouses and permissions', async dynamic => {
  const f = await fixture(true, dynamic)
  const permissions = f.repository.getUserByAuthUserId('review-admin')?.customerIds
  const response = await f.post().send(f.body).expect(200)
  expect(response.body.record).toMatchObject({ ...f.customer, name: f.entity.fields.全名, shortName: f.entity.fields.简称 })
  expect(f.repository.listRecords('warehouses').find(row => row.id === f.warehouse.id)).toEqual(f.warehouse)
  expect(f.repository.getUserByAuthUserId('review-admin')?.customerIds).toEqual(permissions)
  expect(f.repository.getFolioBindingMetadata('customers', f.customer.id)).toMatchObject({ status: 'active', folioRecordId: f.entity.id, legacyGroupId: f.group.id })
  await f.post().send(f.body).expect(200)
  const catalog = await request(f.server).get('/api/folio-catalog?resource=customers').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(catalog.body.bindings).toEqual([{ sourceRecordId: f.customer.id, folioRecordId: f.entity.id }])
})

it('keeps an interrupted review visible after remote commit and resumes without rewriting business relations', async () => {
  const f = await fixture()
  f.setFailure(true)
  await f.post().send(f.body).expect(503)
  expect(f.repository.getFolioSourceRecord('customers', f.customer.id)).toEqual(f.customer)
  expect(f.repository.getFolioBindingMetadata('customers', f.customer.id)?.status).toBe('pending')
  const catalog = await request(f.server).get('/api/folio-catalog?resource=customers').set('Cookie', 'passauth_session=test-only').expect(200)
  expect(catalog.body.bindings).toEqual([{ sourceRecordId: f.customer.id, folioRecordId: f.group.id }])
  expect(catalog.body.pendingBindings[0]).toMatchObject({ legacyGroupId: f.group.id, folioRecordId: f.entity.id })
  const projected = await request(f.server).get(`/internal/folio/projections/customers/${f.customer.id}`).set('x-folio-service-token', 'synthetic-review-service').expect(200)
  expect(projected.body.registeredBinding).toMatchObject({ legacyGroupId: f.group.id, status: 'pending', folioRecordId: f.entity.id })
  expect(projected.body.fields.name).toBe(f.entity.fields.全名)
  f.setFailure(false)
  await f.post().send(f.body).expect(200)
  expect(f.repository.getFolioBindingMetadata('customers', f.customer.id)?.status).toBe('active')
})

it('rejects non-admin review before any Folio or local mutation', async () => {
  const f = await fixture(false)
  await f.post().send(f.body).expect(403)
  expect(f.fetcher).not.toHaveBeenCalled()
  expect(f.repository.getFolioBindingMetadata('customers', f.customer.id)?.folioRecordId).toBe(f.group.id)
})

it.each(['stale', 'missing-confirmation', 'wrong-group', 'wrong-source', 'wrong-target', 'supplier-only', 'inactive'])('rejects %s without staging a change', async scenario => {
  const f = await fixture()
  const body = { ...f.body }
  if (scenario === 'stale') body.recordVersion = 1
  if (scenario === 'missing-confirmation') body.confirmed = false
  if (scenario === 'wrong-group') body.legacyGroupId = 'unrelated'
  if (scenario === 'wrong-source') body.expectedSource = { name: 'concurrent change', shortName: '旧' }
  if (scenario === 'wrong-target') body.folioRecordId = f.group.id
  if (scenario === 'supplier-only') f.entity.fields.往来角色 = ['供应商']
  if (scenario === 'inactive') f.entity.fields.资料状态 = '停用'
  const response = await f.post().send(body)
  expect([400, 409]).toContain(response.status)
  expect(f.repository.getFolioSourceRecord('customers', f.customer.id)).toEqual(f.customer)
  expect(f.repository.getFolioBindingMetadata('customers', f.customer.id)).toMatchObject({ status: 'active', folioRecordId: f.group.id })
})

it('preserves reviewed identity and historical fields when storage initialization runs again', async () => {
  const f = await fixture()
  await f.post().send(f.body).expect(200)
  const before = f.repository.getFolioBindingMetadata('customers', f.customer.id)
  const reopened = createRepository({ sqlitePath: f.sqlitePath })
  try {
    expect(reopened.getFolioBindingMetadata('customers', f.customer.id)).toEqual(before)
    expect(reopened.getFolioSourceRecord('customers', f.customer.id)?.name).toBe(f.entity.fields.全名)
    expect(reopened.listRecords('warehouses').find(row => row.id === f.warehouse.id)).toEqual(f.warehouse)
  } finally { reopened.close() }
})
