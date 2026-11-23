import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'

describe('Folio HTTP 边界', () => {
  let directory = ''; let repository: Repository; let server: Server; let auxiliaryServers: Server[] = []
  const closeServer = (value: Server) => new Promise<void>((resolve, reject) => value.close((error) => error ? reject(error) : resolve()))
  async function startServer(app: ReturnType<typeof createApp>) { const value = app.listen(0, '127.0.0.1'); await once(value, 'listening'); auxiliaryServers.push(value); return value }
  beforeEach(async () => { auxiliaryServers = []; directory = await mkdtemp(join(tmpdir(), 'folio-api-')); repository = createRepository(join(directory, 'folio.sqlite')); server = createApp(repository, { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true } }).listen(0, '127.0.0.1'); await once(server, 'listening') })
  afterEach(async () => { for (const value of auxiliaryServers) await closeServer(value); await closeServer(server); repository.close(); await rm(directory, { recursive: true, force: true }) })

  it('stores grouping for each catalog in its workspace and lets other viewers read it', async () => {
    const viewer = await startServer(createApp(repository, { authOverride: {
      authUserId: 'viewer', username: 'viewer', displayName: '查看者', isPlatformAdmin: false, canEdit: false,
    } }))
    const anonymous = await startServer(createApp(repository))
    const sameDb = createRepository(join(directory, 'folio.sqlite'))
    const otherDb = createRepository(join(directory, 'other.sqlite'))
    try {
      const catalogPath = (kind: string) => `/api/catalog-grouping/${kind}`
      const expected = { groups: '往来角色', entities: '主体用途', products: '品牌', locations: '所在地区' }
      for (const [kind, field] of Object.entries(expected)) {
        await request(viewer).get(catalogPath(kind)).expect(200, { field: '' })
        await request(server).put(catalogPath(kind)).send({ field }).expect(200, { field })
      }
      for (const [kind, field] of Object.entries(expected)) {
        await request(viewer).get(catalogPath(kind)).expect(200, { field })
        expect(sameDb.getCatalogGrouping(kind)).toBe(field)
        expect(otherDb.getCatalogGrouping(kind)).toBe('')
      }
      await request(anonymous).get(catalogPath('groups')).expect(401)
      await request(viewer).put(catalogPath('groups')).send({ field: '' }).expect(403)
      await request(server).put(catalogPath('groups')).send({ field: '品牌' }).expect(400)
      await request(server).put(catalogPath('skus')).send({ field: '' }).expect(404)
      await request(server).put(catalogPath('groups')).send({ field: '' }).expect(200, { field: '' })
      await request(viewer).get(catalogPath('groups')).expect(200, { field: '' })
      await request(viewer).get(catalogPath('products')).expect(200, { field: '品牌' })
    } finally {
      sameDb.close()
      otherDb.close()
    }
  })

  it('restricts change-event recovery to platform administrators and validates the event action', async () => {
    const retry = vi.fn(() => ({ retried: true }))
    const changeInbox = { failures: () => [{ eventId: 'event-1', actionIndex: 0, attempts: 8 }], retry }
    const admin = await startServer(createApp(repository, { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true }, changeInbox }))
    const editor = await startServer(createApp(repository, { authOverride: { authUserId: 'editor', username: 'editor', displayName: '编辑', isPlatformAdmin: false, canEdit: true }, changeInbox }))
    await request(editor).get('/api/sync/change-events').expect(403)
    await request(editor).post('/api/sync/change-events/event-1/retry').send({ actionIndex: 0 }).expect(403)
    await request(admin).get('/api/sync/change-events').expect(200)
    await request(admin).post('/api/sync/change-events/event-1/retry').send({ actionIndex: -1 }).expect(400)
    await request(admin).post('/api/sync/change-events/event-1/retry').send({ actionIndex: 0 }).expect(200, { retried: true })
    expect(retry).toHaveBeenCalledExactlyOnceWith('event-1', 0, 'admin')
  })
  it('keeps health public while bootstrap requires PassAuth', async () => {
    const publicServer = await startServer(createApp(repository))
    await request(publicServer).get('/api/health').expect(200, { status: 'ok', app: 'folio', runtimeEnabled: true })
    await request(publicServer).get('/api/bootstrap').expect(401)
  })
  it('creates and updates full fields with a version CAS', async () => {
    const created = await request(server).post('/api/records/groups').send({ fields: { '集团名称': '合成集团', '资料状态': null } }).expect(201)
    expect(created.body.record.fields['资料状态']).toBe('正常')
    await request(server).put(`/api/records/groups/${created.body.record.id}`).send({ version: created.body.record.version, fields: { '集团名称': '合成集团二号', '集团类型': null, '简称': null, '资料状态': '正常' } }).expect(200)
    await request(server).put(`/api/records/groups/${created.body.record.id}`).send({ version: created.body.record.version, fields: { '集团名称': '过期写入', '集团类型': null, '简称': null, '资料状态': '正常' } }).expect(409)
  })
  it('preserves an existing archive when an older editor submits an empty status', async () => {
    const created = await request(server).post('/api/records/groups')
      .send({ fields: { 集团名称: '旧停用集团', 资料状态: '停用' } }).expect(201)
    const { id, version } = created.body.record
    const edited = await request(server).put(`/api/records/groups/${id}`)
      .send({ version, fields: { 集团名称: '旧停用集团改名', 资料状态: null } }).expect(200)
    expect(edited.body.record).toMatchObject({ id, availability: 'archived', fields: { 资料状态: '归档' } })
  })
  it('keeps contacts versioned and gives Label only active entity and contact fields with a separate token', async () => {
    const entity = repository.createRecord({ kind: 'entities', fields: { 全名: '样品主体甲', 简称: null, 主体用途: ['我方主体'], 所属集团: [], 税号: 'private-tax', 登记地址: 'private-address', 营业执照: [], 其他资质: [], 资料状态: '正常' }, actorAuthUserId: 'admin' })
    const labelServer = await startServer(createApp(repository, { labelToken: 'local-label-service-token' }))
    await request(labelServer).get('/internal/label/catalog').expect(401)
    await request(labelServer).get('/internal/label/catalog').set('x-folio-service-token', 'wrong').expect(401)
    const created = await request(server).post('/api/contacts').send({ entityId: entity.id, name: '联系人甲', phone: '13800000000' }).expect(201)
    const contact = created.body.contact
    await request(server).put(`/api/contacts/${contact.id}`).send({ ...contact, name: '联系人乙', version: 0 }).expect(400)
    const updated = await request(server).put(`/api/contacts/${contact.id}`).send({ ...contact, name: '联系人乙', version: contact.version }).expect(200)
    await request(server).put(`/api/contacts/${contact.id}`).send({ ...contact, name: '过期编辑', version: contact.version }).expect(409)
    const revisions = await request(server).get(`/api/contacts/${contact.id}/revisions`).expect(200)
    expect(revisions.body.revisions.map((item: { contact: { version: number } }) => item.contact.version)).toEqual([2, 1])
    const impact = await request(server).get(`/api/records/entities/${entity.id}/impact`).expect(200)
    expect(impact.body.references).toEqual([{ id: contact.id, kind: 'contacts', code: null, label: '联系人乙' }])
    await request(server).put(`/api/records/entities/${entity.id}`).send({ fields: { ...entity.fields, 资料状态: '归档' }, version: entity.version }).expect(409)
    const catalog = await request(labelServer).get('/internal/label/catalog').set('x-folio-service-token', 'local-label-service-token').expect(200)
    expect(catalog.body).toEqual({ entities: [{ id: entity.id, version: entity.version, code: entity.code, name: '样品主体甲', usage: ['我方主体'] }], contacts: [{ id: contact.id, version: updated.body.contact.version, name: '联系人乙', phone: '13800000000', entityId: entity.id, entityVersion: entity.version }] })
    expect(JSON.stringify(catalog.body)).not.toContain('private-tax')
    await request(server).put(`/api/contacts/${contact.id}`).send({ ...updated.body.contact, status: '归档', version: updated.body.contact.version }).expect(409)
    await request(server).put(`/api/contacts/${contact.id}`).send({ ...updated.body.contact, status: '归档', version: updated.body.contact.version, confirmDeactivate: true }).expect(200)
    const afterStop = await request(labelServer).get('/internal/label/catalog').set('x-folio-service-token', 'local-label-service-token').expect(200)
    expect(afterStop.body.contacts).toEqual([])
  })
  it('keeps role sources distinct and stable when a contact changes telephone numbers', async () => {
    const entity = repository.createRecord({ kind: 'entities', fields: { 全名: '样品主体', 所属集团: [], 主体用途: ['我方主体'], 资料状态: '正常' }, actorAuthUserId: 'admin' })
    const labelServer = await startServer(createApp(repository, { labelToken: 'local-label-service-token' }))
    const readCatalog = () => request(labelServer).get('/internal/label/catalog').set('x-folio-service-token', 'local-label-service-token')
    const rolePhones = [{ role: '销售', phone: '00000001' }, { role: '质量', phone: '00000002' }]
    const input = { entityId: entity.id, name: '多角色联系人', rolePhones, status: '正常' }
    await request(server).post('/api/contacts').send({ ...input, rolePhones: [...rolePhones, { role: ' 销售 ', phone: '00000003' }] }).expect(400)
    await request(server).post('/api/contacts').send({ ...input, rolePhones: [{ role: '销售', phone: 'invalid' }] }).expect(400)
    const { body: { contact } } = await request(server).post('/api/contacts').send(input).expect(201)
    await request(server).post('/api/contacts').send({ ...input, name: '另一位联系人' }).expect(201)
    expect((await request(server).get('/api/contacts').query({ entityId: entity.id }).expect(200)).body.contacts).toHaveLength(2)
    expect((await request(server).get('/api/contacts').query({ entityId: 'other' }).expect(200)).body.contacts).toEqual([])
    const before = (await readCatalog().expect(200)).body.contacts.filter((row: { name: string }) => row.name === input.name)
    expect(before).toMatchObject(rolePhones)
    expect(new Set(before.map((row: { id: string }) => row.id)).size).toBe(2)
    await request(server).put(`/api/contacts/${contact.id}`).send({ ...input, version: 1, rolePhones: [rolePhones[1], { ...rolePhones[0], phone: '00000003' }] }).expect(200)
    const after = (await readCatalog().expect(200)).body.contacts.filter((row: { name: string }) => row.name === input.name)
    expect(after).toMatchObject([{ ...before[1], version: 2 }, { ...before[0], version: 2, phone: '00000003' }])
  })
  it('allows a granted Folio user to maintain records while keeping projection administration restricted', async () => {
    const granted = await startServer(createApp(repository, {
      platformAuthMode: 'required',
      verifyPlatformAccess: async () => ({ accountId: 'editor', username: 'editor', displayName: '资料维护人', moduleKey: 'folio', isPlatformAdmin: false }),
      projection: { status: () => ({ configured: true, running: false, lastRun: null, conflicts: [] }), getManagedFields: () => [], resolveConflict: async () => ({ recordId: 'unused', recordVersion: 1, choice: 'folio' as const, actor: 'unused' }) },
    }))
    await request(granted).post('/api/records/groups').set('cookie', 'passauth_session=synthetic').send({ fields: { 集团名称: '授权维护资料' } }).expect(201)
    await request(granted).get('/api/projection').set('cookie', 'passauth_session=synthetic').expect(403)
  })
  it('exposes global history and validates task assignees before persisting a transfer', async () => {
    const record = repository.createRecord({ kind: 'groups', fields: { 集团名称: '全局事项资料', 集团类型: null, 简称: null, 资料状态: '正常' }, actorAuthUserId: 'admin', actorDisplayName: '管理员' })
    const conflict = repository.createSyncConflict({ recordId: record.id, fieldName: '集团名称', localValue: '全局事项资料', externalValue: '飞书资料', baselineValue: '旧资料', expectedRecordVersion: record.version })
    const app = await startServer(createApp(repository, { authOverride: { authUserId: 'editor', username: 'editor', displayName: '编辑者', isPlatformAdmin: false, canEdit: true }, taskAssignees: async () => [{ id: 'editor', displayName: '编辑者' }, { id: 'other', displayName: '另一编辑者' }] }))
    const history = await request(app).get('/api/history').query({ q: '全局事项', actor: '管理' }).expect(200)
    expect(history.body.changes).toHaveLength(1)
    const listed = await request(app).get('/api/tasks').expect(200)
    const task = listed.body.tasks.find((item: { underlying: { conflictId: string } }) => item.underlying.conflictId === conflict.id)
    await request(app).get(`/api/tasks/${task.id}/assignees`).expect(200, { assignees: [{ id: 'editor', displayName: '编辑者' }, { id: 'other', displayName: '另一编辑者' }] })
    await request(app).post(`/api/tasks/${task.id}/read`).send({ expectedVersion: task.version }).expect(204)
    await request(app).post(`/api/tasks/${task.id}/assign`).send({ expectedVersion: task.version, assigneeAuthUserId: 'missing' }).expect(400)
    const assigned = await request(app).post(`/api/tasks/${task.id}/assign`).send({ expectedVersion: task.version, assigneeAuthUserId: 'other', note: '请处理' }).expect(200)
    await request(app).post(`/api/tasks/${task.id}/read`).send({ expectedVersion: task.version }).expect(409)
    expect(assigned.body.task.events).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'assigned', note: '请处理' })]))
  })
  it('resolves an old Folio actor ID through the authorized account directory without claiming it was the recorded historical name', async () => {
    const record = repository.createRecord({ kind: 'groups', fields: { 集团名称: '待解析操作者', 集团类型: null, 简称: null, 资料状态: '正常' }, actorAuthUserId: 'former-editor' })
    const directory = vi.fn(async () => [{ id: 'former-editor', displayName: '原维护人' }])
    const app = await startServer(createApp(repository, { authOverride: { authUserId: 'reader', username: 'reader', displayName: '阅读者', isPlatformAdmin: false, canEdit: false }, actorDirectory: directory }))
    const response = await request(app).get(`/api/records/groups/${record.id}/history`).expect(200)
    const global = await request(app).get('/api/history').query({ actor: '原维护人' }).expect(200)
    const resolvedActor = expect.objectContaining({ actor: { authUserId: 'former-editor', displayName: '原维护人', displayNameSource: 'directory' } })
    expect(response.body.changes).toEqual(expect.arrayContaining([resolvedActor]))
    expect(global.body.changes).toEqual(expect.arrayContaining([resolvedActor]))
    expect(directory).toHaveBeenCalledTimes(2)
  })
  it('keeps history readable when the account directory is unavailable', async () => {
    const record = repository.createRecord({ kind: 'groups', fields: { 集团名称: '目录不可用资料', 集团类型: null, 简称: null, 资料状态: '正常' }, actorAuthUserId: 'former-editor' })
    const app = await startServer(createApp(repository, { authOverride: { authUserId: 'reader', username: 'reader', displayName: '阅读者', isPlatformAdmin: false, canEdit: false }, actorDirectory: async () => { throw new Error('directory unavailable') } }))
    const response = await request(app).get(`/api/records/groups/${record.id}/history`).expect(200)
    expect(response.body.changes).toEqual(expect.arrayContaining([expect.objectContaining({ actor: { authUserId: 'former-editor', displayName: null } })]))
  })
  it('returns only task counts to read-only users and scopes projection exceptions to administrators', async () => {
    const projection = {
      status: () => ({ configured: true, running: false, lastRun: null, conflicts: [{ sourceSystem: 'richer' as const, sourceTable: 'products', sourceRecordId: 'P-1', fieldName: 'name', expected: '旧名称', current: '来源名称', desired: 'Folio名称', reason: '来源资料已变化', version: 1, baselineVersion: 1, recordId: 'folio-product-1', recordKind: 'products' as const, recordVersion: 1, createdAt: '2026-09-20T00:00:00.000Z' }] }),
      getManagedFields: () => [], resolveConflict: async () => ({ recordId: 'folio-product-1', recordVersion: 1, choice: 'folio' as const }),
    }
    const status = { ...projection.status(), conflicts: [], counts: {}, projection: projection.status() }
    const sync = { getStatus: () => status, run: async () => status }
    const admin = await startServer(createApp(repository, { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: false }, projection, sync }))
    const editor = await startServer(createApp(repository, { authOverride: { authUserId: 'editor', username: 'editor', displayName: '只读用户', isPlatformAdmin: false, canEdit: false }, projection, sync }))
    for (const path of ['/api/bootstrap', '/api/sync']) {
      const adminStatus = (await request(admin).get(path).expect(200)).body
      const ordinaryStatus = (await request(editor).get(path).expect(200)).body
      expect((adminStatus.sync ?? adminStatus).projection.conflicts[0]).toMatchObject({ expected: '旧名称', current: '来源名称', desired: 'Folio名称' })
      expect((ordinaryStatus.sync ?? ordinaryStatus).projection).toMatchObject({ conflicts: [], conflictCount: 1 })
      expect(JSON.stringify(ordinaryStatus)).not.toMatch(/旧名称|来源名称|Folio名称|P-1/)
    }
    const adminCounts = await request(admin).get('/api/tasks/counts').expect(200)
    expect(adminCounts.body).toEqual({ counts: { pending: 1, unread: 1 } })
    expect(adminCounts.body).not.toHaveProperty('tasks')
    await request(editor).get('/api/tasks/counts').expect(200, { counts: { pending: 0, unread: 0 } })
    const projectionTask = (await request(admin).get('/api/tasks').expect(200)).body.tasks[0]
    await request(editor).get(`/api/tasks/${projectionTask.id}/assignees`).expect(403)
    await request(editor).post(`/api/tasks/${projectionTask.id}/assign`).send({ expectedVersion: projectionTask.version, assigneeAuthUserId: 'admin' }).expect(403)
    await request(editor).post(`/api/tasks/${projectionTask.id}/transfer`).send({ expectedVersion: projectionTask.version, assigneeAuthUserId: 'admin' }).expect(403)
  })
  it('lets viewers assign and transfer a visible conflict without granting resolution or record-edit permission', async () => {
    const record = repository.createRecord({ kind: 'groups', fields: { 集团名称: '分派资料', 资料状态: '正常' }, actorAuthUserId: 'admin' })
    repository.createSyncConflict({ recordId: record.id, fieldName: '集团名称', localValue: '分派资料', externalValue: '飞书资料', baselineValue: '旧资料', expectedRecordVersion: record.version })
    const viewer = await startServer(createApp(repository, { authOverride: { authUserId: 'viewer', username: 'viewer', displayName: '查看者', isPlatformAdmin: false, canEdit: false }, taskAssignees: async () => [{ id: 'editor-a', displayName: '维护甲' }, { id: 'editor-b', displayName: '维护乙' }] }))
    const task = (await request(viewer).get('/api/tasks').expect(200)).body.tasks[0]
    await request(viewer).get(`/api/tasks/${task.id}/assignees`).expect(200)
    await request(viewer).post(`/api/tasks/${task.id}/assign`).send({ expectedVersion: task.version, assigneeAuthUserId: 'viewer' }).expect(400)
    const assigned = (await request(viewer).post(`/api/tasks/${task.id}/assign`).send({ expectedVersion: task.version, assigneeAuthUserId: 'editor-a' }).expect(200)).body.task
    const transferred = (await request(viewer).post(`/api/tasks/${task.id}/transfer`).send({ expectedVersion: assigned.version, assigneeAuthUserId: 'editor-b' }).expect(200)).body.task
    expect(transferred.assignee.id).toBe('editor-b')
    expect(transferred.events.filter((event: { action: string }) => ['assigned', 'transferred'].includes(event.action))).toEqual(expect.arrayContaining([expect.objectContaining({ actor: expect.objectContaining({ authUserId: 'viewer' }) })]))
    await request(viewer).post(`/api/tasks/${task.id}/resolve`).send({ expectedVersion: transferred.version, choice: 'external' }).expect(403)
    await request(viewer).put(`/api/records/groups/${record.id}`).send({ version: record.version, fields: { ...record.fields, 集团名称: '越权修改' } }).expect(403)
    expect(repository.getRecord('groups', record.id).fields['集团名称']).toBe('分派资料')
  })
  it('propagates local deactivation and missing archival without requiring Feishu', async () => {
    const run = vi.fn(async () => ({ status: 'unconfigured', errors: 0, conflicts: 0 }))
    const projectionServer = await startServer(createApp(repository, { authOverride: { authUserId: 'editor', username: 'editor', displayName: '维护人', isPlatformAdmin: false, canEdit: true }, projection: { run, status: () => ({ configured: true, running: false, lastRun: null, conflicts: [] }), getManagedFields: () => [], resolveConflict: async () => ({ recordId: '', recordVersion: 1, choice: 'folio' }) } }))
    const record = repository.createRecord({ kind: 'products', fields: { 产品名称: '同步验收产品', 品牌: null, 资料状态: '正常' }, actorAuthUserId: 'editor' })
    const updated = await request(projectionServer).put(`/api/records/products/${record.id}`).send({ version: record.version, fields: { ...record.fields, 资料状态: '归档' } }).expect(200)
    expect(updated.body.projection).toMatchObject({ status: 'unconfigured', errors: 0 })
    expect(run).toHaveBeenCalledTimes(1)
    run.mockRejectedValueOnce(new Error('synthetic projection failure'))
    const missing = repository.markSyncStatus(record.id, { status: 'missing' })
    const archived = await request(projectionServer).post(`/api/sync/missing/${record.id}/archive`).send({ version: missing.version }).expect(200)
    expect(archived.body.record.availability).toBe('archived')
    expect(archived.body.projection.errors).toBe(1)
    expect(run).toHaveBeenCalledTimes(2)
  })
  it('rejects hidden evidence fields, retired relationship writes and unknown source identifiers', async () => {
    await request(server).post('/api/records/groups').send({ fields: { '集团名称': '合成集团', '说明': '不得出现' } }).expect(400)
    await request(server).get('/api/source').query({ app: 'stoka', table: 'customers', id: 'synthetic' }).expect(404)
    await request(server).post('/api/records/memberships').send({ fields: { '客户集团': [], '主体': [], '关系类型': '客户归属' } }).expect(404)
  })
  it('exposes source projection conflicts and resolves them only for platform administrators', async () => {
    const resolveConflict = vi.fn(async (input: { actorAuthUserId: string }) => ({ recordId: 'folio-group-1', recordVersion: 4, choice: 'source' as const, actor: input.actorAuthUserId }))
    const projection = {
      status: () => ({ configured: true, running: false, lastRun: null, conflicts: [{ sourceSystem: 'formdesk' as const, sourceTable: 'customers', sourceRecordId: 'C-1', fieldName: 'name', expected: '旧名', current: '来源新名', desired: 'Folio新名', reason: '来源资料已变化', version: 3, baselineVersion: 2, recordId: 'folio-group-1', recordKind: 'groups' as const, recordVersion: 3, createdAt: '2026-09-13T00:00:00.000Z' }] }),
      getManagedFields: () => ['name'],
      resolveConflict,
    }
    const admin = await startServer(createApp(repository, { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true }, projection }))
    const mapped = repository.createRecord({ kind: 'groups', fields: { '集团名称': '投影资料', '集团类型': null, '简称': null, '资料状态': '正常' }, actorAuthUserId: 'admin' })
    repository.registerSourceMapping({ kind: 'groups', sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'C-1', recordId: mapped.id, externalId: 'source-C-1' })
    const mappedSource = await request(admin).get('/api/source').query({ app: 'formdesk', table: 'customers', id: 'C-1' }).expect(200)
    expect(mappedSource.body.managedFields).toEqual(['name'])
    await request(admin).get('/api/projection/conflicts').expect(200, { conflicts: projection.status().conflicts })
    await request(admin).post('/api/projection/conflicts/resolve').send({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'C-1', fieldName: 'name', version: 3, baselineVersion: 2, recordVersion: 3, choice: 'source' }).expect(200, { result: { recordId: 'folio-group-1', recordVersion: 4, choice: 'source', actor: 'admin' } })
    expect(resolveConflict).toHaveBeenCalledWith(expect.objectContaining({ actorAuthUserId: 'admin', choice: 'source' }))
    const editor = await startServer(createApp(repository, { authOverride: { authUserId: 'editor', username: 'editor', displayName: '编辑者', isPlatformAdmin: false, canEdit: true }, projection }))
    await request(editor).get('/api/projection/conflicts').expect(403)
  })
})
