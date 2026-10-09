import { once } from 'node:events'
import type { Server } from 'node:http'
import { join } from 'node:path'
import express from 'express'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReadModelFixture, type ReadModelFixture } from '../scripts/fixtures/readModel.js'
import { createApp, type CreateAppOptions } from './createApp.js'
import { createReadModelHttpService } from './readModelHttp.js'
import { createRepository, type Repository } from './repository.js'
import type { FolioActor } from './auth.js'

const admin: FolioActor = { authUserId: 'qa-admin', username: 'qa-admin', displayName: '合成管理员', isPlatformAdmin: true, canEdit: true }
const reader: FolioActor = { ...admin, authUserId: 'qa-reader', username: 'qa-reader', isPlatformAdmin: false, canEdit: false }
const editor: FolioActor = { ...admin, authUserId: 'qa-editor', username: 'qa-editor', isPlatformAdmin: false }
const contact = (entityId: string) => ({ entityId, name: '合成联系人', phone: '13800000000', status: '使用中' })

describe('isolated Folio read-model HTTP integration', () => {
  let fixture: ReadModelFixture
  let servers: Set<Server>; let otherRepositories: Set<Repository>
  beforeEach(() => { fixture = createReadModelFixture(); servers = new Set(); otherRepositories = new Set() })
  async function stop(server: Server) { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); servers.delete(server) }
  afterEach(async () => { for (const server of servers) await stop(server); for (const repository of otherRepositories) repository.close(); fixture.close() })
  async function start(options: CreateAppOptions = {}, repository = fixture.repository) {
    const service = createReadModelHttpService(repository, fixture.client)
    const server = createApp(repository, { readModel: service, authOverride: admin, ...options }).listen(0, '127.0.0.1')
    await once(server, 'listening'); servers.add(server)
    return server
  }
  function ordinary(name = 'legacy.sqlite') { const repository = createRepository(join(fixture.directory, name)); otherRepositories.add(repository); return repository }
  async function refresh(server: Server) { return request(server).post('/api/read-model/run').send({}).expect(200) }

  it('rejects mode mismatch and legacy sync/event writers before accepting requests', () => {
    const legacy = ordinary(); const adapter = createReadModelHttpService(fixture.repository, fixture.client)
    expect(() => createApp(fixture.repository, { authOverride: admin })).toThrow('模式必须一致')
    expect(() => createApp(legacy, { readModel: adapter, authOverride: admin })).toThrow('模式必须一致')
    const legacyRun = vi.fn(async () => ({}))
    expect(() => createApp(fixture.repository, { readModel: adapter, sync: { getStatus: () => ({}), run: legacyRun } })).toThrow('禁止接入旧同步')
    expect(() => createApp(fixture.repository, { readModel: adapter, feishuEventRouter: express.Router() })).toThrow('禁止接入旧同步')
    expect(() => createApp(fixture.repository, { readModel: adapter, changeInbox: { failures: () => [], retry: () => ({ retried: true }) } })).toThrow('禁止接入旧同步')
    expect(legacyRun).not.toHaveBeenCalled(); expect(fixture.requests).toEqual([])
  })

  it('refreshes the real isolated repository while exposing only safe status', async () => {
    fixture.source.groups[0].fields['unmapped-private-marker'] = 'QA_RAW_SOURCE_ONLY'
    const server = await start()
    const before = await request(server).get('/api/bootstrap').expect(200)
    expect(before.body).toMatchObject({ masterDataMode: 'read-model-preview', records: [] })
    const refreshed = await refresh(server)
    expect(refreshed.body).toMatchObject({ configured: true, running: false, lastRun: { status: 'succeeded' }, readModel: { mode: 'isolated', batchStatus: 'published' } })
    expect(fixture.repository.listRecords()).toHaveLength(5)
    const sync = await request(server).get('/api/sync').expect(200)
    for (const payload of [refreshed.body, sync.body]) {
      const serialized = JSON.stringify(payload)
      for (const forbidden of ['snapshot', 'baseline', 'sourceKey', 'appSecret', 'appToken', 'QA_RAW_SOURCE_ONLY', 'synthetic_not_a_secret', 'rec_group', 'tbl_groups']) expect(serialized).not.toContain(forbidden)
    }
    const boot = await request(server).get('/api/bootstrap').expect(200)
    expect(boot.body.records).toHaveLength(5)
    expect(JSON.stringify(boot.body)).not.toContain('QA_RAW_SOURCE_ONLY')
    fixture.source.groups[0].fields['集团名称'] = '合成远端改名'
    await refresh(server)
    expect(fixture.repository.listRecords().find(row => row.kind === 'groups')?.fields['集团名称']).toBe('合成远端改名')
    expect(fixture.requests.filter(row => !row.path.endsWith('/tenant_access_token/internal')).every(row => row.method === 'GET')).toBe(true)
  })

  it('blocks every legacy master-data write and restore path without changing data or calling the source', async () => {
    const server = await start(); await refresh(server)
    const records = fixture.repository.listRecords(); const group = records.find(row => row.kind === 'groups')!
    const beforeRevisions = fixture.repository.listRecordRevisions('groups', group.id)
    const calls = fixture.requests.length
    const paths: Array<['post' | 'put' | 'delete', string]> = [
      ['post', '/api/records/groups'], ['put', `/api/records/groups/${group.id}`], ['delete', `/api/records/groups/${group.id}`],
      ['post', '/api/sync/run'], ['post', `/api/sync/missing/${group.id}/archive`],
      ['post', '/api/sync/uncertain/qa/resolve'], ['post', '/api/sync/conflicts/qa/resolve'],
      ['post', '/api/deletions/qa/restore'], ['post', '/api/deletions/qa/restore-binding'],
      ['post', '/api/projection/conflicts/resolve'], ['post', '/api/attachments'], ['post', '/api/tasks/qa/resolve'],
    ]
    for (const [method, path] of paths) await request(server)[method](path).send({ version: group.version, fields: { 集团名称: '不应写入' }, externalId: 'recsynthetic', confirmed: true }).expect(409)
    expect(fixture.repository.listRecords()).toEqual(records)
    expect(fixture.repository.listRecordRevisions('groups', group.id)).toEqual(beforeRevisions)
    expect(fixture.requests).toHaveLength(calls)
    const notices = await request(server).get('/api/deletion-notices?app=folio').expect(200)
    expect(notices.body.canRestore).toBe(false)
  })

  it('enforces anonymous, reader, editor and administrator capabilities', async () => {
    const anonymous = await start({ authOverride: undefined })
    await request(anonymous).get('/api/health').expect(200)
    await request(anonymous).get('/api/bootstrap').expect(401)
    await request(anonymous).post('/api/read-model/run').send({}).expect(401)
    await request(anonymous).post('/api/records/groups').send({}).expect(401)
    const readOnly = await start({ authOverride: reader })
    await request(readOnly).get('/api/bootstrap').expect(200)
    await request(readOnly).get('/api/sync').expect(200)
    await request(readOnly).post('/api/read-model/run').send({}).expect(403)
    await request(readOnly).post('/api/read-model/projection/retry').send({}).expect(403)
    await request(readOnly).post('/api/contacts').send(contact('missing')).expect(403)
    expect(fixture.requests).toEqual([])
    const editing = await start({ authOverride: editor }); await refresh(editing)
    await request(editing).post('/api/read-model/projection/retry').send({}).expect(403)
    const privileged = await start()
    const retried = await request(privileged).post('/api/read-model/projection/retry').send({}).expect(200)
    expect(retried.body.status).toBe('not-configured')
  })

  it('preserves editable versioned contacts while main records remain read-only', async () => {
    const server = await start({ authOverride: editor }); await refresh(server)
    const entity = fixture.repository.listRecords().find(row => row.kind === 'entities')!
    const created = await request(server).post('/api/contacts').send(contact(entity.id)).expect(201)
    const updated = await request(server).put(`/api/contacts/${created.body.contact.id}`).send({ ...created.body.contact, name: '合成联系人更新' }).expect(200)
    expect(updated.body.contact.version).toBe(2)
    await request(server).put(`/api/contacts/${created.body.contact.id}`).send({ ...created.body.contact, name: '过期修改' }).expect(409)
    const history = await request(server).get(`/api/contacts/${created.body.contact.id}/revisions`).expect(200)
    expect(history.body.revisions).toHaveLength(2)
    expect(fixture.repository.getRecord('entities', entity.id).fields).toEqual(entity.fields)
  })

  it.each(['rejected', 'archived'] as const)('prevents new or moved contact bindings to %s entities', async (state) => {
    fixture.source.entities.push({ record_id: 'rec_second_entity', fields: { ...fixture.source.entities[0].fields, 编号: 'QA-E02', 全名: '合成第二主体' } })
    const server = await start(); await refresh(server)
    const target = fixture.repository.findRecordByExternalId('entities', 'rec_entity')!
    const safe = fixture.repository.findRecordByExternalId('entities', 'rec_second_entity')!
    const original = await request(server).post('/api/contacts').send(contact(safe.id)).expect(201)
    if (state === 'rejected') {
      fixture.source.entities[0].fields['全名'] = null
      const result = await request(server).post('/api/read-model/run').send({})
      expect(result.status).toBeGreaterThanOrEqual(400)
      expect(fixture.repository.getRecord('entities', target.id).readModelState?.status).toBe('rejected')
    } else {
      fixture.source.entities.splice(0, 1); await refresh(server)
    }
    expect(fixture.repository.getRecord('entities', target.id).availability).toBe('archived')
    await request(server).post('/api/contacts').send(contact(target.id)).expect(409)
    await request(server).put(`/api/contacts/${original.body.contact.id}`).send({ ...original.body.contact, entityId: target.id }).expect(409)
    expect(fixture.repository.listContacts()).toEqual([original.body.contact])
  })

  it('restores published and interrupted statuses from persistent storage after application restart', async () => {
    const path = join(fixture.directory, 'restart.sqlite')
    let repository = createRepository(path, { readModel: 'isolated' }); otherRepositories.add(repository)
    let server = await start({}, repository); const response = await refresh(server)
    const publishedId = response.body.lastRun.id
    await stop(server); repository.close(); otherRepositories.delete(repository)
    repository = createRepository(path, { readModel: 'isolated' }); otherRepositories.add(repository)
    server = await start({}, repository)
    expect((await request(server).get('/api/sync').expect(200)).body.lastRun).toMatchObject({ id: publishedId, status: 'succeeded' })
    const raw = repository.readModel!.get(publishedId).snapshot
    // Use a fresh separate isolated DB so no source binding is bypassed.
    await stop(server); repository.close(); otherRepositories.delete(repository)
    const interruptedPath = join(fixture.directory, 'interrupted.sqlite')
    repository = createRepository(interruptedPath, { readModel: 'isolated' }); otherRepositories.add(repository)
    const staged = repository.readModel!.stage(raw)
    repository.close(); otherRepositories.delete(repository)
    repository = createRepository(interruptedPath, { readModel: 'isolated' }); otherRepositories.add(repository)
    server = await start({}, repository)
    const status = (await request(server).get('/api/sync').expect(200)).body
    expect(status).toMatchObject({ running: false, lastRun: { id: staged.id, status: 'interrupted' }, readModel: { batchStatus: 'staged' } })
    expect(status.lastRun.error).toContain('未完成')
    expect(JSON.stringify(status)).not.toContain('snapshot')
  })

  it('maintenance pause blocks browser, consumer and event mutations before any handler runs', async () => {
    const repository = ordinary(); const run = vi.fn(async () => ({})); const internal = vi.fn()
    const router = express.Router(); router.use((_req, res) => { internal(); res.json({ accepted: true }) })
    const server = createApp(repository, { maintenancePaused: true, authOverride: admin,
      sync: { getStatus: () => ({ configured: true }), run }, consumerRouter: router, feishuEventRouter: router,
    }).listen(0, '127.0.0.1')
    await once(server, 'listening'); servers.add(server)
    expect((await request(server).get('/api/health').expect(200)).body.maintenancePaused).toBe(true)
    await request(server).get('/api/bootstrap').expect(200)
    for (const path of ['/api/sync/run', '/api/records/groups', '/api/contacts', '/internal/consumers/formdesk/bindings', '/api/integrations/feishu/events']) {
      await request(server).post(path).send({}).expect(503)
    }
    await request(server).put('/api/contacts/unknown').send({}).expect(503)
    await request(server).delete('/internal/consumers/formdesk/bindings/unknown').expect(503)
    expect(run).not.toHaveBeenCalled(); expect(internal).not.toHaveBeenCalled()
    expect(repository.listRecords()).toEqual([])
  })

  it('keeps the ordinary legacy application writable with its existing sync handler', async () => {
    const repository = ordinary(); const run = vi.fn(async () => ({ legacy: true }))
    const server = createApp(repository, { authOverride: admin, sync: { getStatus: () => ({ configured: true }), run } }).listen(0, '127.0.0.1')
    await once(server, 'listening'); servers.add(server)
    const created = await request(server).post('/api/records/groups').send({ fields: { 集团名称: '合成旧模式' } }).expect(201)
    expect(repository.getRecord('groups', created.body.record.id).fields['集团名称']).toBe('合成旧模式')
    await request(server).post('/api/sync/run').send({}).expect(200, { legacy: true })
    expect(run).toHaveBeenCalledWith(admin.authUserId)
    const boot = await request(server).get('/api/bootstrap').expect(200)
    expect(boot.body.masterDataMode).toBeUndefined()
    expect(repository.readModel).toBeUndefined()
  })
})
