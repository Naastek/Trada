import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { expect, it } from 'vitest'
import { createPrimaryRuntime } from './primaryRuntime.js'
import { createApp } from './createApp.js'

it('saves offline once across response loss, rejects stale edits and reverse writes, and enforces editor permission', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'folio-primary-http-'))
  const runtime = createPrimaryRuntime({ sqlitePath: join(dir, 'test.sqlite'), config: null, projectionConfig: null, paused: false, intervalMs: 60_000, auth: { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true } } })
  const server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening')
  const user = createApp(runtime.repository, { authOverride: { authUserId: 'user', username: 'user', displayName: '普通用户', isPlatformAdmin: false, canEdit: true } }).listen(0, '127.0.0.1'); await once(user, 'listening')
  try {
    const payload = { fields: { 集团名称: '离线客户', 往来角色: ['客户'] } }
    const key = randomUUID()
    const create = () => request(server).post('/api/records/groups').set('x-folio-request-id', key).send(payload)
    const first = await create().expect(201)
    const repeated = await create().expect(201)
    expect(repeated.body.record.id).toBe(first.body.record.id)
    expect(runtime.repository.listRecords()).toHaveLength(1)
    const boot = await request(server).get('/api/bootstrap').expect(200)
    expect(boot.body.masterDataMode).toBe('primary')
    const notices = await request(server).get('/api/deletion-notices?app=folio').expect(200)
    expect(notices.body.canRestore).toBe(false)
    await request(server).post('/api/records/groups').set('x-folio-request-id', key).send({ fields: { 集团名称: '另一份内容' } }).expect(409)
    const record = first.body.record
    await request(server).put(`/api/records/groups/${record.id}`).send({ version: 1, fields: { ...record.fields, 集团名称: '新名称' } }).expect(200)
    await request(server).put(`/api/records/groups/${record.id}`).send({ version: 1, fields: { ...record.fields, 集团名称: '过期名称' } }).expect(409)
    await request(server).post('/api/sync/conflicts/legacy/resolve').send({ choice: 'external', version: 1 }).expect(409)
    const sent = await request(server).post('/api/sync/run').expect(200)
    expect(sent.body.primary.deliveries.some((job: { target: string; state: string }) => job.target === 'backup' && job.state === 'failed')).toBe(true)
    expect(runtime.repository.getRecord('groups', record.id)).toMatchObject({ fields: { 集团名称: '新名称' }, availability: 'available', syncStatus: 'pending' })
    const userBoot = await request(user).get('/api/bootstrap').expect(200)
    expect(userBoot.body.actor).toMatchObject({ isPlatformAdmin: false, canEdit: true })
    const userCreated = await request(user).post('/api/records/groups').set('x-folio-request-id', randomUUID()).send({ fields: { 集团名称: '普通用户新增', 往来角色: ['客户'] } }).expect(201)
    await request(user).put(`/api/records/groups/${userCreated.body.record.id}`).send({ version: 1, fields: { ...userCreated.body.record.fields, 集团名称: '普通用户编辑' } }).expect(200)
    await request(user).put(`/api/records/groups/${userCreated.body.record.id}`).send({ version: 1, fields: userCreated.body.record.fields }).expect(409)
    await request(user).post('/api/projection/conflicts/resolve').send({ choice: 'folio' }).expect(403)
    await request(user).get('/api/sync/change-events').expect(403)
    const pdf = Buffer.from('%PDF-1.7\nlocal attachment acceptance')
    const uploaded = await request(server).post('/api/attachments').set('content-type', 'application/pdf').set('x-file-name', encodeURIComponent('营业执照.pdf')).send(pdf).expect(201)
    const downloaded = await request(server).get(`/api/attachments/${uploaded.body.attachment.fileToken}`).expect(200)
    expect(downloaded.body).toEqual(pdf)
    await request(server).post('/api/records/entities').set('x-folio-request-id', randomUUID()).send({ fields: { 全名: '本地主体', 主体用途: ['往来主体'], 营业执照: [uploaded.body.attachment] } }).expect(201)
    await request(server).get(`/api/requests/${key}`).expect(200)
    await request(user).get(`/api/requests/${key}`).expect(404)
  } finally {
    await Promise.all([server, user].map(value => new Promise<void>((resolve, reject) => value.close(error => error ? reject(error) : resolve()))))
    await runtime.stop(); rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps primary writes behind the Folio grant and rejects readonly preview writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'folio-primary-access-'))
  const runtime = createPrimaryRuntime({ sqlitePath: join(dir, 'test.sqlite'), config: null, projectionConfig: null, paused: false, intervalMs: 60_000,
    auth: { platformAuthMode: 'required', verifyPlatformAccess: async ({ sessionToken, moduleKey }) => {
      if (sessionToken === 'no-grant') throw Object.assign(new Error('模块访问未启用'), { status: 403 })
      return { accountId: 'editor', username: 'editor', moduleKey, isPlatformAdmin: false,
        ...(sessionToken === 'preview' ? { readonlyPreview: { id: 'preview-id', readOnly: true as const, expiresAt: new Date(Date.now() + 900000).toISOString(),
          actor: { accountId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true as const },
          target: { accountId: 'editor', username: 'editor', displayName: '维护人' } } } : {}),
      }
    } } })
  const server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening')
  const create = () => request(server).post('/api/records/groups').set('x-folio-request-id', randomUUID()).send({ fields: { 集团名称: '授权维护', 往来角色: ['客户'] } })
  try {
    await create().expect(401)
    await create().set('cookie', 'passauth_session=no-grant').expect(403)
    await create().set('cookie', 'passauth_session=preview').set('x-trada-preview-id', 'preview-id').expect(403)
    expect(runtime.repository.listRecords()).toHaveLength(0)
    await create().set('cookie', 'passauth_session=granted').expect(201)
    expect(runtime.repository.listRecords()).toHaveLength(1)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await runtime.stop(); rmSync(dir, { recursive: true, force: true })
  }
})
