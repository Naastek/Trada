import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import request from 'supertest'
import { afterEach, expect, it } from 'vitest'
import { createRepository } from './repository.js'
import { createApp } from './createApp.js'
const servers = createTestServerRegistry()
const repositories: ReturnType<typeof createRepository>[] = []
afterEach(async () => { await servers.closeAll(); for (const repository of repositories.splice(0)) repository.close() })
it('enforces individual create/edit/view permissions on direct API calls and HEAD in the same session', async () => {
  const repository = createRepository(':memory:'); repositories.push(repository)
  const actor = { authUserId: 'member', username: 'member', displayName: '本地权限测试', isPlatformAdmin: false, canEdit: true }
  const api = request(await servers.listen(createApp(repository, { authOverride: actor })))
  const record = repository.createRecord({ kind: 'entities', actorAuthUserId: actor.authUserId, fields: { 全名: '本地测试主体', 简称: null, 主体用途: ['我方主体'], 所属集团: [], 税号: '', 登记地址: '', 营业执照: [], 其他资质: [], 资料状态: '正常' } })
  const set = (deniedKeys: string[]) => repository.permissions.set(actor.authUserId, { deniedKeys, version: repository.permissions.get(actor.authUserId).version, targetIsPlatformAdmin: false, actorAuthUserId: 'admin' })
  set(['records.create'])
  await api.post('/api/records/entities').send({}).expect(403)
  await api.get(`/api/records/entities/${record.id}`).expect(200)
  set(['records.edit'])
  await api.put(`/api/records/entities/${record.id}`).send({}).expect(403)
  set(['records.view'])
  await api.get(`/api/records/entities/${record.id}`).expect(403)
  await api.head(`/api/records/entities/${record.id}`).expect(403)
  await api.get('/api/contacts').expect(403)
  const bootstrap = await api.get('/api/bootstrap').expect(200)
  expect(bootstrap.body.records).toEqual([])
  expect(bootstrap.body.actor.permissionKeys).not.toContain('records.create')
})

it('本地 HTTP 验收正常、归档和恢复，保留同一身份', async () => {
  const repository = createRepository(':memory:', { primary: true }); repositories.push(repository)
  const actor = { authUserId: 'local-lifecycle', username: 'local-lifecycle', displayName: '状态验收', isPlatformAdmin: true, canEdit: true }
  const api = request(await servers.listen(createApp(repository, { authOverride: actor })))
  const created = await api.post('/api/records/groups').set('x-folio-request-id', 'lifecycle-acceptance-create').send({ fields: { 集团名称: '状态验收集团', 资料状态: '正常' } }).expect(201)
  const record = created.body.record
  const archived = await api.put(`/api/records/groups/${record.id}`).send({ fields: { ...record.fields, 资料状态: '归档' }, version: record.version, confirmDeactivate: true }).expect(200)
  expect(archived.body.record).toMatchObject({ id: record.id, availability: 'archived', fields: { 资料状态: '归档' } })
  const restored = await api.put(`/api/records/groups/${record.id}`).send({ fields: { ...record.fields, 资料状态: '正常' }, version: archived.body.record.version }).expect(200)
  expect(restored.body.record).toMatchObject({ id: record.id, availability: 'available' })
})
