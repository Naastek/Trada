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
  let directory = ''; let repository: Repository; let server: Server
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'folio-api-')); repository = createRepository(join(directory, 'folio.sqlite')); server = createApp(repository, { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true } }).listen(0, '127.0.0.1'); await once(server, 'listening') })
  afterEach(async () => { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); repository.close(); await rm(directory, { recursive: true, force: true }) })

  it('keeps health public while bootstrap requires PassAuth', async () => {
    const publicApp = createApp(repository)
    await request(publicApp).get('/api/health').expect(200, { status: 'ok', app: 'folio', runtimeEnabled: true })
    await request(publicApp).get('/api/bootstrap').expect(401)
  })
  it('creates and updates full fields with a version CAS', async () => {
    const created = await request(server).post('/api/records/groups').send({ fields: { '集团名称': '合成集团' } }).expect(201)
    expect(created.body.record.fields['资料状态']).toBe('使用中')
    await request(server).put(`/api/records/groups/${created.body.record.id}`).send({ version: created.body.record.version, fields: { '集团名称': '合成集团二号', '集团类型': null, '简称': null, '资料状态': '使用中' } }).expect(200)
    await request(server).put(`/api/records/groups/${created.body.record.id}`).send({ version: created.body.record.version, fields: { '集团名称': '过期写入', '集团类型': null, '简称': null, '资料状态': '使用中' } }).expect(409)
  })
  it('rejects hidden evidence fields, invalid dates and unknown source identifiers', async () => {
    await request(server).post('/api/records/groups').send({ fields: { '集团名称': '合成集团', '说明': '不得出现' } }).expect(400)
    await request(server).get('/api/source').query({ app: 'stoka', table: 'customers', id: 'synthetic' }).expect(404)
    await request(server).post('/api/records/memberships').send({ fields: { '客户集团': [], '主体': [], '关系类型': '客户归属', '有效起日': '2026-02-31' } }).expect(400)
  })
  it('exposes source projection conflicts and resolves them only for platform administrators', async () => {
    const resolveConflict = vi.fn(async (input: { actorAuthUserId: string }) => ({ recordId: 'folio-group-1', recordVersion: 4, choice: 'source' as const, actor: input.actorAuthUserId }))
    const projection = {
      status: () => ({ configured: true, running: false, lastRun: null, conflicts: [{ sourceSystem: 'formdesk' as const, sourceTable: 'customers', sourceRecordId: 'C-1', fieldName: 'name', expected: '旧名', current: '来源新名', desired: 'Folio新名', reason: '来源资料已变化', version: 3, baselineVersion: 2, recordId: 'folio-group-1', recordKind: 'groups' as const, recordVersion: 3, createdAt: '2026-09-13T00:00:00.000Z' }] }),
      getManagedFields: () => ['name'],
      resolveConflict,
    }
    const admin = createApp(repository, { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true }, projection })
    const mapped = repository.createRecord({ kind: 'groups', fields: { '集团名称': '投影资料', '集团类型': null, '简称': null, '资料状态': '使用中' }, actorAuthUserId: 'admin' })
    repository.registerSourceMapping({ kind: 'groups', sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'C-1', recordId: mapped.id, externalId: 'source-C-1' })
    const mappedSource = await request(admin).get('/api/source').query({ app: 'formdesk', table: 'customers', id: 'C-1' }).expect(200)
    expect(mappedSource.body.managedFields).toEqual(['name'])
    await request(admin).get('/api/projection/conflicts').expect(200, { conflicts: projection.status().conflicts })
    await request(admin).post('/api/projection/conflicts/resolve').send({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'C-1', fieldName: 'name', version: 3, baselineVersion: 2, recordVersion: 3, choice: 'source' }).expect(200, { result: { recordId: 'folio-group-1', recordVersion: 4, choice: 'source', actor: 'admin' } })
    expect(resolveConflict).toHaveBeenCalledWith(expect.objectContaining({ actorAuthUserId: 'admin', choice: 'source' }))
    const editor = createApp(repository, { authOverride: { authUserId: 'editor', username: 'editor', displayName: '编辑者', isPlatformAdmin: false, canEdit: true }, projection })
    await request(editor).get('/api/projection/conflicts').expect(403)
  })
})
