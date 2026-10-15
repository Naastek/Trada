import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { EvidenceStore } from './evidenceStore.js'
import { ExtractionQueue } from './jobQueue.js'
import { createRepository, type Repository, type SessionActor } from './repository.js'
import type { Evidence, Task } from './types.js'

const httpServers = createTestServerRegistry()

const owner: SessionActor = { authUserId: 'owner-1', username: 'owner', displayName: '核对员', isPlatformAdmin: false, sessionId: 'session-owner' }
const sameAccountNewSession: SessionActor = { ...owner, isPlatformAdmin: true, sessionId: 'session-owner-new' }

describe('ButterCheck memory-only API', () => {
  let repository: Repository
  let store: EvidenceStore
  let scheduled = 0

  beforeEach(() => {
    store = new EvidenceStore()
    repository = createRepository({ onRemoveTask: (taskId) => store.deleteTask(taskId) })
    scheduled = 0
  })
  afterEach(async () => {
    try { await httpServers.closeAll() } finally { repository.close(); store.clear() }
  })

  function app(actor = owner) {
    return createApp(repository, { store, authOverride: actor, queue: { schedule: () => { scheduled += 1 } } })
  }
  async function start(actor = owner, expectedGeneration?: number) {
    const expected = expectedGeneration ?? (await request(await httpServers.listen(app(actor))).get('/api/bootstrap').expect(200)).body.sessionGeneration as number
    const response = await request(await httpServers.listen(app(actor))).post('/api/session/start').send({ expectedGeneration: expected }).expect(200)
    return response.body.sessionGeneration as number
  }
  function evidence(taskId: string, fileId: string, id = 'e1'): Evidence {
    return { id, fileId, page: 1, x: 0, y: 0, width: 10, height: 10, pageWidth: 100, pageHeight: 100, imageUrl: `/api/tasks/${taskId}/files/${fileId}/evidence/${id}.png`, pageUrl: `/api/tasks/${taskId}/files/${fileId}/pages/1.png` }
  }

  it('rejects oversized text before accepting or storing attachments', async () => {
    const generation = await start()
    const created = await request(await httpServers.listen(app())).post('/api/tasks').set('X-Buttercheck-Generation', String(generation)).send({ name: 'text limit' }).expect(201)
    await request(await httpServers.listen(app())).post(`/api/tasks/${created.body.task.id}/files`).set('X-Buttercheck-Generation', String(generation)).field('revision', '1').attach('files', Buffer.from('a'.repeat(80001)), { filename: 'paste.txt', contentType: 'text/plain' }).expect(400)
    expect(repository.get(owner, created.body.task.id).materials).toHaveLength(0)
    expect(store.byteLength).toBe(0)
    expect(scheduled).toBe(0)
  })

  it('serves driver observation crops through the same protected evidence route', async () => {
    const created = repository.create(owner, 'driver evidence'); store.activateTask(created.id)
    const generation = repository.currentGeneration(owner)
    const crop = evidence(created.id, 'delivery', 'driver-name')
    repository.mutate(owner, created.id, 1, 'fixture', 'content', (task) => {
      task.materials = [{ id: 'delivery', name: 'source.pdf', digest: 'fixture', mimeType: 'application/pdf', kind: 'delivery', status: 'ready', pages: 1, rows: [], observations: [], driverObservations: [{ field: 'driverName', raw: '测试司机', value: '测试司机', evidence: crop }], originalUrl: '/source' }]
    })
    store.put(created.id, 'delivery', 'evidence-driver-name.png', Buffer.from('original crop'))
    await request(await httpServers.listen(app())).get(`/api/tasks/${created.id}/files/delivery/evidence/driver-name.png`).set('X-Buttercheck-Generation', String(generation)).expect(200)
    await request(await httpServers.listen(app(sameAccountNewSession))).get(`/api/tasks/${created.id}/files/delivery/evidence/driver-name.png`).set('X-Buttercheck-Generation', String(generation)).expect(409)
  })

  it('requires a granted PassAuth session now that the runtime is enabled', async () => {
    const deniedApp = createApp(repository, {
      store,
      queue: { schedule() {} },
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => { throw Object.assign(new Error('not granted'), { status: 403 }) },
    })
    await request(await httpServers.listen(deniedApp)).get('/api/health').expect(200, { status: 'ok', app: 'buttercheck', runtimeEnabled: true })
    await request(await httpServers.listen(deniedApp)).get('/api/bootstrap').expect(401, { message: '请先登录 PassAuth' })
    await request(await httpServers.listen(deniedApp)).get('/api/bootstrap').set('Cookie', 'passauth_test=denied').expect(403, { message: '当前账号无权访问该模块' })

    const grantedApp = createApp(repository, {
      store,
      queue: { schedule() {} },
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async ({ moduleKey }) => ({ accountId: 'granted-user', username: 'granted', displayName: '核对员', moduleKey, isPlatformAdmin: false }),
    })
    await request(await httpServers.listen(grantedApp)).get('/api/bootstrap').set('Cookie', 'passauth_test=allowed').expect(200).expect(({ body }) => {
      expect(body).toMatchObject({ actor: { authUserId: 'granted-user', displayName: '核对员' }, tasks: [], sessionGeneration: 0 })
      expect(body.actor.sessionId).toBeUndefined()
    })
  })

  it('rejects an over-budget multipart request while streaming and releases its reservation', async () => {
    const generation = await start()
    const created = await request(await httpServers.listen(app())).post('/api/tasks').set('X-Buttercheck-Generation', String(generation)).send({ name: 'upload budget' }).expect(201)
    const limited = createApp(repository, { store, authOverride: owner, queue: { schedule() {} }, maxRequestBytes: 10 })
    await request(await httpServers.listen(limited)).post(`/api/tasks/${created.body.task.id}/files`).set('X-Buttercheck-Generation', String(generation)).field('revision', '1')
      .attach('files', Buffer.from('123456'), { filename: 'one.txt', contentType: 'text/plain' })
      .attach('files', Buffer.from('abcdef'), { filename: 'two.txt', contentType: 'text/plain' })
      .expect(413)
    expect(store.reservedUploadByteLength).toBe(0)
    expect(store.byteLength).toBe(0)
    expect(repository.get(owner, created.body.task.id).materials).toEqual([])
  })

  it('keeps bootstrap read-only and does not create or renew a work session', async () => {
    let clock = 1_000
    repository.close(); repository = createRepository({ idleTtlMs: 100, now: () => clock, onRemoveTask: (taskId) => store.deleteTask(taskId) })
    await request(await httpServers.listen(app())).get('/api/bootstrap').expect(200).expect(({ body }) => expect(body).toMatchObject({ tasks: [], sessionGeneration: 0 }))
    await request(await httpServers.listen(app())).get('/api/tasks').set('X-Buttercheck-Generation', '1').expect(409, { message: '当前核对页面已失效，请重新开始' })
    await request(await httpServers.listen(app())).get('/api/bootstrap').expect(200).expect(({ body }) => expect(body.sessionGeneration).toBe(0))

    const generation = await start()
    clock += 90
    await request(await httpServers.listen(app())).get('/api/bootstrap').expect(200).expect(({ body }) => expect(body.sessionGeneration).toBe(generation))
    clock += 11
    await request(await httpServers.listen(app())).get('/api/tasks').set('X-Buttercheck-Generation', String(generation)).expect(409, { message: '当前核对页面已失效，请重新开始' })
  })

  it('requires a current generation and prevents stale create or delete requests from crossing a restart', async () => {
    const firstGeneration = await start()
    await request(await httpServers.listen(app())).post('/api/tasks').send({ name: '缺少请求版本' }).expect(409, { message: '当前核对页面尚未开始，请重新开始' })
    await request(await httpServers.listen(app())).post('/api/tasks').set('X-Buttercheck-Generation', String(firstGeneration)).send({ name: '旧工作区' }).expect(201)

    const restarted = await request(await httpServers.listen(app())).post('/api/session/start').send({ expectedGeneration: firstGeneration }).expect(200)
    const secondGeneration = restarted.body.sessionGeneration as number
    expect(secondGeneration).toBeGreaterThan(firstGeneration)
    expect(restarted.body).toMatchObject({ actor: { authUserId: owner.authUserId }, tasks: [] })

    await request(await httpServers.listen(app())).post('/api/tasks').set('X-Buttercheck-Generation', String(firstGeneration)).send({ name: '迟到的新建请求' }).expect(409, { message: '当前核对页面已失效，请重新开始' })
    const current = await request(await httpServers.listen(app())).post('/api/tasks').set('X-Buttercheck-Generation', String(secondGeneration)).send({ name: '新工作区' }).expect(201)
    await request(await httpServers.listen(app())).post('/api/session/start').send({ expectedGeneration: firstGeneration }).expect(409, { message: '当前核对页面已失效，请重新开始' })
    await request(await httpServers.listen(app())).delete('/api/session').set('X-Buttercheck-Generation', String(firstGeneration)).expect(409, { message: '当前核对页面已失效，请重新开始' })
    await request(await httpServers.listen(app())).get(`/api/tasks/${current.body.task.id}`).set('X-Buttercheck-Generation', String(secondGeneration)).expect(200)
  })

  it('rechecks the generation inside repository commits after authentication has already passed', () => {
    const firstGeneration = repository.startSession(owner, 0)
    const delayedActor: SessionActor = { ...owner, requestGeneration: firstGeneration }
    repository.startSession(owner, firstGeneration)
    expect(() => repository.create(delayedActor, '迟到提交')).toThrow('当前核对页面已失效')
    expect(repository.list(owner)).toEqual([])
  })

  it('isolates temporary tasks by authenticated session even for an administrator', async () => {
    const generation = await start()
    const created = await request(await httpServers.listen(app())).post('/api/tasks').set('X-Buttercheck-Generation', String(generation)).send({ name: '9 月黄油资料' }).expect(201)
    await request(await httpServers.listen(app())).get('/api/bootstrap').expect(200).expect('Cache-Control', 'private, no-store').expect(({ body, headers }) => {
      expect(headers.etag).toBeUndefined()
      expect(body.actor.sessionId).toBeUndefined(); expect(body.tasks).toHaveLength(1); expect(body.sessionGeneration).toBe(generation)
    })
    const otherGeneration = await start(sameAccountNewSession)
    await request(await httpServers.listen(app(sameAccountNewSession))).get(`/api/tasks/${created.body.task.id}`).set('X-Buttercheck-Generation', String(otherGeneration)).expect(404, { message: '核对任务不存在或会话已结束' })
    await request(await httpServers.listen(app())).post(`/api/tasks/${created.body.task.id}/ignore`).set('X-Buttercheck-Generation', String(generation)).send({ revision: 99, fileId: 'missing', reason: '无关' }).expect(409, { message: '任务已被更新，请刷新后重试' })
    expect(owner.requestGeneration).toBeUndefined()
  })

  it('holds uploaded bytes only in memory and clears the whole session on request', async () => {
    const generation = await start()
    const created = await request(await httpServers.listen(app())).post('/api/tasks').set('X-Buttercheck-Generation', String(generation)).send({ name: '上传测试' }).expect(201); const taskId = created.body.task.id as string
    await request(await httpServers.listen(app())).post(`/api/tasks/${taskId}/files`).set('X-Buttercheck-Generation', String(generation)).field('revision', '1').attach('files', Buffer.from('%PDF-not really'), { filename: 'fake.png', contentType: 'image/png' }).expect(400)
    const uploaded = await request(await httpServers.listen(app())).post(`/api/tasks/${taskId}/files`).set('X-Buttercheck-Generation', String(generation)).field('revision', '1').attach('files', Buffer.from('批次资料'), { filename: '资料.txt', contentType: 'text/plain' }).expect(202)
    const file = uploaded.body.task.materials[0]
    expect(scheduled).toBe(1); expect(store.byteLength).toBeGreaterThan(0)
    await request(await httpServers.listen(app())).get(`/api/tasks/${taskId}/files/${file.id}/original`).set('X-Buttercheck-Generation', String(generation)).expect(200).expect(({ text }) => expect(text).toBe('批次资料'))
    await request(await httpServers.listen(app())).delete('/api/session').set('X-Buttercheck-Generation', String(generation)).expect(204)
    expect(store.byteLength).toBe(0)
    await request(await httpServers.listen(app())).get('/api/bootstrap').expect(200).expect(({ body }) => expect(body).toMatchObject({ tasks: [], sessionGeneration: 0 }))
    expect(repository.claimJob()).toBeNull()
  })

  it('expires idle sessions and rejects a late extraction result without resurrection', () => {
    let clock = 1_000
    repository.close(); repository = createRepository({ idleTtlMs: 100, now: () => clock, onRemoveTask: (taskId) => store.deleteTask(taskId) })
    const task = repository.create(owner, '过期测试'); store.activateTask(task.id); store.put(task.id, 'file-1', 'original', Buffer.from('data'))
    repository.addMaterials(owner, task.id, 1, [{ id: 'file-1', jobId: 'job-1', name: '资料.txt', digest: 'd', mimeType: 'text/plain', kind: 'other', status: 'processing', pages: 0, rows: [], observations: [], originalUrl: '/original' }])
    const job = repository.claimJob()!; clock += 101
    repository.list(sameAccountNewSession)
    repository.completeJob(job, { id: 'file-1', name: '资料.txt', digest: 'd', mimeType: 'text/plain', kind: 'other', status: 'ready', pages: 1, rows: [], observations: [], originalUrl: '/original' }, (value) => value)
    expect(repository.list(owner)).toEqual([]); expect(store.byteLength).toBe(0)
  })

  it('preserves ignore state when an in-flight text extraction finishes', async () => {
    const task = repository.create(owner, '忽略测试'); store.activateTask(task.id); store.put(task.id, 'file-1', 'original', Buffer.from('context'))
    const pending = repository.addMaterials(owner, task.id, 1, [{ id: 'file-1', jobId: 'job-1', name: '资料.txt', digest: 'd', mimeType: 'text/plain', kind: 'other', status: 'processing', pages: 0, rows: [], observations: [], originalUrl: '/original' }])
    repository.mutate(owner, task.id, pending.revision, 'material.ignored', 'content', (next) => { next.materials[0].ignoredReason = '与本次无关' })
    await new ExtractionQueue(repository, store).processPending()
    expect(repository.get(owner, task.id).materials[0]).toMatchObject({ status: 'ready', ignoredReason: '与本次无关' })
  })

  it('scopes repeated evidence ids to their source file and requires screenshots at completion', async () => {
    const created = repository.create(owner, '证据测试'); store.activateTask(created.id)
    const generation = repository.currentGeneration(owner)
    const e1 = evidence(created.id, 'file-1'); const e2 = evidence(created.id, 'file-2')
    const ready = repository.mutate(owner, created.id, 1, 'fixture.ready', 'content', (task) => {
      task.materials = [
        { id: 'file-1', name: 'a.png', digest: 'a', mimeType: 'image/png', kind: 'delivery', status: 'ready', pages: 1, rows: [], observations: [{ field: 'batch', raw: '1', value: '1', evidence: e1 }], originalUrl: '/a' },
        { id: 'file-2', name: 'b.png', digest: 'b', mimeType: 'image/png', kind: 'coa', status: 'ready', pages: 1, rows: [], observations: [{ field: 'batch', raw: '1', value: '1', evidence: e2 }], originalUrl: '/b' },
      ]
      task.batches = [{ id: 'b1', number: '1', date: '2026-01-01', rowIds: [], candidates: [] }]
      task.checks = (['bill', 'date', 'batch', 'seals'] as const).map((field) => ({ id: `b1:${field}`, batchId: 'b1', field, label: field, status: 'consistent', message: '一致', sources: [{ label: 'B', fileId: 'file-2', raw: '1', value: '1', evidence: e2 }], confirmed: { actorId: owner.authUserId, actorName: owner.displayName, at: new Date().toISOString(), revision: task.revision } }))
      task.blockers = []
    })
    store.put(created.id, 'file-1', 'evidence-e1.png', Buffer.from('first'))
    store.put(created.id, 'file-2', 'evidence-e1.png', Buffer.from('second'))
    await request(await httpServers.listen(app())).get(`/api/tasks/${created.id}/files/file-2/evidence/e1.png`).set('X-Buttercheck-Generation', String(generation)).expect(200).expect(({ body }) => expect(Buffer.from(body).toString()).toBe('second'))
    store.deleteFile(created.id, 'file-2')
    await request(await httpServers.listen(app())).post(`/api/tasks/${created.id}/complete`).set('X-Buttercheck-Generation', String(generation)).send({ revision: ready.revision }).expect(409, { message: '证据截图缺失，请重试材料识别' })
  })

  it('marking a problem reopens a completed task without changing evidence revision', async () => {
    const created = repository.create(owner, '重开测试'); store.activateTask(created.id)
    const generation = repository.currentGeneration(owner)
    const complete = repository.mutate(owner, created.id, 1, 'fixture.complete', 'content', (task: Task) => {
      task.status = 'complete'; task.completedAt = new Date().toISOString(); task.checks = [{ id: 'b1:batch', batchId: 'b1', field: 'batch', label: '批次', status: 'consistent', message: '一致', sources: [] }]
    })
    const response = await request(await httpServers.listen(app())).post(`/api/tasks/${created.id}/problem`).set('X-Buttercheck-Generation', String(generation)).send({ revision: complete.revision, checkId: 'b1:batch', note: '需复核' }).expect(200)
    expect(response.body.task).toMatchObject({ revision: complete.revision, status: 'review' }); expect(response.body.task.completedAt).toBeUndefined()
  })
})
