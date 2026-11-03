import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { createRepository } from './repository.js'
import { prepareProjectionService } from './projectionService.js'
import { createConsumerRoutes } from './consumerRoutes.js'
import { createApp } from './createApp.js'
import { normalizeFields } from './catalog.js'
import { createSourceSnapshotRoutes } from './sourceSnapshotRoutes.js'

const servers = createTestServerRegistry()
const cleanups: Array<() => void> = []
afterEach(async () => { await servers.closeAll(); cleanups.splice(0).reverse().forEach(fn => fn()) })
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'folio-customer-review-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'test.sqlite')
  const repository = createRepository(path)
  cleanups.push(() => repository.close())
  const group = repository.createRecord({ kind: 'groups', fields: normalizeFields('groups', { 集团名称: 'QA 旧集团', 简称: '旧' }), actorAuthUserId: 'qa-admin' })
  const entity = repository.createRecord({ kind: 'entities', fields: normalizeFields('entities', { 全名: 'QA 具体公司', 简称: '新', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' }), actorAuthUserId: 'qa-admin' })
  const config = { formdesk: { baseUrl: 'http://127.0.0.1:8791', token: 'synthetic-review-service' } }
  const body = { sourceRecordId: 'customer-1', legacyGroupId: group.id, folioRecordId: entity.id, recordVersion: entity.version, actorAuthUserId: 'qa-admin', fields: { name: 'QA 具体公司', shortName: '新' } }
  const source = { app: 'formdesk', collection: 'customers', sourceId: body.sourceRecordId, fields: body.fields, registeredBinding: { status: 'pending', folioRecordId: entity.id, legacyGroupId: group.id, fieldRecords: { name: entity.id, shortName: entity.id } } }
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(source))
  const service = prepareProjectionService(path, repository, config, fetcher)
  cleanups.push(() => service.close())
  repository.registerSourceMapping({ kind: 'groups', recordId: group.id, sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: body.sourceRecordId, externalId: null })
  service.registerBaseline({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: body.sourceRecordId, fields: { name: 'QA 旧集团', shortName: '旧' }, fieldBindings: { name: { recordId: group.id, fieldName: '集团名称' }, shortName: { recordId: group.id, fieldName: '简称' } } })
  const app = createApp(repository, { consumerRouter: createConsumerRoutes(repository, service, config, fetcher), versionRouter: createSourceSnapshotRoutes(repository, service, config) })
  const server = await servers.listen(app)
  const post = () => request(server).post('/internal/consumers/formdesk/customer-reviews').set('x-folio-service-token', config.formdesk.token)
  const db = new DatabaseSync(path)
  cleanups.push(() => db.close())
  return { path, config, repository, service, server, post, db, body, source, fetcher, group, entity }
}

it('atomically replaces future identity while retaining original revisions and an audit of the old binding', async () => {
  const f = await fixture()
  const oldRevisions = f.repository.listRecordRevisions('groups', f.group.id)
  await f.post().send(f.body).expect(200)
  expect(f.repository.listSourceMappings()).toEqual([expect.objectContaining({ kind: 'entities', recordId: f.entity.id, sourceRecordId: 'customer-1' })])
  expect(f.service.getBaseline('formdesk', 'customers', 'customer-1').fieldBindings.name).toEqual({ recordId: f.entity.id, fieldName: '全名' })
  expect(f.repository.listRecordRevisions('groups', f.group.id)).toEqual(oldRevisions)
  expect(f.db.prepare('select * from folio_customer_identity_reviews').all()).toEqual([expect.objectContaining({ legacy_group_id: f.group.id, entity_id: f.entity.id, actor_auth_user_id: 'qa-admin' })])
  const baseline = f.service.getBaseline('formdesk', 'customers', 'customer-1')
  await f.post().send(f.body).expect(200)
  expect(f.service.getBaseline('formdesk', 'customers', 'customer-1')).toEqual(baseline)
  const snapshot = await request(f.server).post('/internal/consumers/formdesk/source-snapshots').set('x-folio-service-token', 'synthetic-review-service').send({ sources: [{ sourceTable: 'customers', sourceRecordId: 'customer-1' }] }).expect(200)
  expect(snapshot.body.snapshots[0]).toMatchObject({ selectable: true, fields: f.body.fields, fieldRefs: { name: { kind: 'entities', recordId: f.entity.id } } })
})

it('rolls back mapping, baseline and audit together on a storage failure', async () => {
  const f = await fixture()
  f.db.exec("create trigger fail_customer_review before update on folio_projection_baselines begin select raise(abort, 'synthetic failure'); end")
  await f.post().send(f.body).expect(500)
  expect(f.repository.listSourceMappings()[0].recordId).toBe(f.group.id)
  expect(f.service.getBaseline('formdesk', 'customers', 'customer-1').fieldBindings.name.recordId).toBe(f.group.id)
  expect(f.db.prepare('select * from folio_customer_identity_reviews').all()).toEqual([])
})

it('requires consumer authentication and an explicit pending source registration, not matching names', async () => {
  const f = await fixture()
  await request(f.server).post('/internal/consumers/formdesk/customer-reviews').send(f.body).expect(401)
  f.source.registeredBinding.legacyGroupId = 'different-group'
  await f.post().send(f.body).expect(409)
  expect(f.repository.listSourceMappings()[0].recordId).toBe(f.group.id)
})

it('checks the company version again after remote readback', async () => {
  const f = await fixture()
  f.fetcher.mockImplementation(async () => {
    f.repository.updateRecord({ kind: 'entities', id: f.entity.id, expectedVersion: f.entity.version, fields: { ...f.entity.fields, 简称: '已变化' }, actorAuthUserId: 'other' })
    return Response.json(f.source)
  })
  await f.post().send(f.body).expect(409)
  expect(f.repository.listSourceMappings()[0].recordId).toBe(f.group.id)
})

it('does not turn an interrupted identity review into a false projection conflict', async () => {
  const f = await fixture()
  const result = await f.service.run()
  expect(result.errors).toBe(1)
  expect(f.service.status().conflicts).toEqual([])
  await f.post().send(f.body).expect(200)
  f.source.registeredBinding.status = 'active'
  expect((await f.service.run()).status).toBe('succeeded')
})

it('rejects a second customer claiming an already reviewed company', async () => {
  const f = await fixture()
  await f.post().send(f.body).expect(200)
  f.repository.registerSourceMapping({ kind: 'groups', recordId: f.group.id, sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'customer-2', externalId: null })
  f.source.sourceId = 'customer-2'
  await f.post().send({ ...f.body, sourceRecordId: 'customer-2' }).expect(409)
  expect(f.repository.listSourceMappings().find(row => row.sourceRecordId === 'customer-2')?.recordId).toBe(f.group.id)
})

it('archives superseded group-name conflicts with the review instead of trapping a pending customer', async () => {
  const f = await fixture()
  f.source.registeredBinding.status = 'active'
  expect((await f.service.run()).conflicts).toBeGreaterThan(0)
  const conflicts = f.db.prepare('select * from folio_projection_conflicts').all()
  f.source.registeredBinding.status = 'pending'
  await f.post().send(f.body).expect(200)
  const audit = f.db.prepare('select previous_conflicts_json from folio_customer_identity_reviews').get()
  expect(JSON.parse(String(audit?.previous_conflicts_json))).toEqual(conflicts)
  expect(f.service.status().conflicts).toEqual([])
  f.source.registeredBinding.status = 'active'
  expect((await f.service.run()).status).toBe('succeeded')
})

it('preserves the review audit and baseline when projection storage initializes again', async () => {
  const f = await fixture()
  await f.post().send(f.body).expect(200)
  const before = f.service.getBaseline('formdesk', 'customers', 'customer-1')
  const audit = f.db.prepare('select * from folio_customer_identity_reviews').all()
  const reopened = prepareProjectionService(f.path, f.repository, f.config, f.fetcher)
  try {
    expect(reopened.getBaseline('formdesk', 'customers', 'customer-1')).toEqual(before)
    expect(f.db.prepare('select * from folio_customer_identity_reviews').all()).toEqual(audit)
  } finally { reopened.close() }
})
