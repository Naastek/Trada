import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { expect, it } from 'vitest'
import { createRepository } from './repository.js'
import { createApp } from './createApp.js'

it('assigns a missing code on the original record once, versions and queues it, and rejects unauthorized or legacy writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'folio-numbering-'))
  const path = join(dir, 'test.sqlite')
  const legacy = createRepository(path)
  const record = legacy.createRecord({ kind: 'groups', fields: { 集团名称: '待补号集团', 往来角色: ['客户'], 资料状态: '使用中' }, actorAuthUserId: 'admin' })
  const legacyApp = createApp(legacy, { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true } }).listen(0, '127.0.0.1')
  await once(legacyApp, 'listening')
  await request(legacyApp).post(`/api/records/groups/${record.id}/assign-code`).send({ version: 1 }).expect(409)
  await new Promise<void>(resolve => legacyApp.close(() => resolve())); legacy.close()
  const repository = createRepository(path, { primary: true })
  const admin = { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true }
  const server = createApp(repository, { authOverride: admin }).listen(0, '127.0.0.1')
  const user = createApp(repository, { authOverride: { ...admin, authUserId: 'user', isPlatformAdmin: false } }).listen(0, '127.0.0.1')
  await Promise.all([once(server, 'listening'), once(user, 'listening')])
  try {
    await request(user).post(`/api/records/groups/${record.id}/assign-code`).send({ version: 1 }).expect(403)
    await request(server).post(`/api/records/groups/${record.id}/assign-code`).send({ version: 8 }).expect(409)
    const responses = await Promise.all([1, 2].map(() => request(server).post(`/api/records/groups/${record.id}/assign-code`).send({ version: 1 }).expect(200)))
    expect(responses[0].body.record).toMatchObject({ id: record.id, code: 'FOL-G-000001', version: 2, fields: record.fields })
    expect(responses[1].body.record).toEqual(responses[0].body.record)
    expect(repository.listRecords()).toHaveLength(1)
    expect(repository.listRecordRevisions('groups', record.id).some(row => row.version === 2 && row.code === 'FOL-G-000001')).toBe(true)
    expect(repository.primary!.jobs().filter(job => job.recordId === record.id)).toEqual(expect.arrayContaining([expect.objectContaining({ target: 'backup', version: 2, state: 'pending' }), expect.objectContaining({ target: 'projection', version: 2, state: 'pending' })]))
    const next = repository.createRecord({ kind: 'groups', fields: { 集团名称: '下一集团', 资料状态: '使用中' }, actorAuthUserId: 'admin' })
    expect(next.code).toBe('FOL-G-000002')
  } finally {
    await Promise.all([server, user].map(value => new Promise<void>(resolve => value.close(() => resolve()))))
    repository.close(); rmSync(dir, { recursive: true, force: true })
  }
})
