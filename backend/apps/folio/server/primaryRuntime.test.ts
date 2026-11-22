import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { expect, it } from 'vitest'
import { createPrimaryRuntime } from './primaryRuntime.js'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'
import { normalizeFields } from './catalog.js'
import { primaryBackupFixture } from './tests/fixtures/primary.js'

it('renumbers existing locations in place and continues issuing FL numbers through HTTP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'folio-location-numbering-'))
  const sqlitePath = join(dir, 'test.sqlite')
  const fixture = primaryBackupFixture()
  fixture.setWarehouseCodeColumns(['地点编号'])
  fixture.setWarehouseNameColumn('地点名称')
  const old = createRepository(sqlitePath, { primary: true })
  const fields = normalizeFields('locations', { 仓库名称: '同名仓' })
  const first = old.upsertSyncRecord({ kind: 'locations', fields, code: 'FOL-L-000001', externalId: 'rec_original', actorAuthUserId: 'admin' })
  const second = old.upsertSyncRecord({ kind: 'locations', fields, code: 'FOL-L-000002', actorAuthUserId: 'admin' })
  const revisions = old.listRecordRevisions('locations', first.id)
  old.primary!.receipt(first.id, 'rec_original')
  old.primary!.finish(first.id, 'backup', first.version, 'succeeded')
  old.primary!.finish(first.id, 'projection', first.version, 'succeeded')
  const key = randomUUID()
  old.primary!.execute('admin', key, { old: true }, () => first)
  old.close()
  const db = new DatabaseSync(sqlitePath)
  db.exec("insert into folio_primary_sequences values ('locations', 7)")
  db.close()

  const remote = fixture.records.get('locations')!
  remote.push(
    { record_id: 'rec_original', fields: { 地点编号: first.code } },
    { record_id: 'rec_without_receipt', fields: { 地点编号: second.code } },
  )
  const options = { sqlitePath, config: fixture.config, projectionConfig: null, fetcher: fixture.fetcher, paused: false, intervalMs: 60_000,
    auth: { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true } } }
  let runtime = createPrimaryRuntime(options)
  const server = runtime.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    expect(runtime.repository.getRecord('locations', first.id)).toMatchObject({ code: 'FL-000001', version: first.version, fields })
    expect(runtime.repository.listRecordRevisions('locations', first.id)).toEqual(revisions)
    expect(runtime.repository.primary!.jobs().filter(job => job.recordId === first.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: 'backup', state: 'pending' }),
      expect.objectContaining({ target: 'projection', state: 'succeeded' }),
    ]))
    const previous = await request(server).get(`/api/requests/${key}`).expect(200)
    expect(previous.body.result).toMatchObject({ id: first.id, code: 'FL-000001' })

    remote.push({ record_id: 'rec_conflict', fields: { 地点编号: 'FL-000001' } })
    await runtime.service.run()
    expect(remote[0].fields.地点编号).toBe(first.code)
    expect(runtime.repository.primary!.jobs().find(job => job.target === 'backup')?.state).toBe('failed')
    remote.pop()
    await runtime.service.run()
    expect(remote.map(row => [row.record_id, row.fields.地点编号, row.fields.地点名称])).toEqual([
      ['rec_original', 'FL-000001', '同名仓'],
      ['rec_without_receipt', 'FL-000002', '同名仓'],
    ])
    const added = await request(server).post('/api/records/locations').set('x-folio-request-id', randomUUID())
      .send({ fields: { 仓库名称: '新建地点' } }).expect(201)
    expect(added.body.record.code).toBe('FL-000008')
    await runtime.service.run()
    expect(remote[2].fields.地点编号).toBe('FL-000008')
    await runtime.stop()
    runtime = createPrimaryRuntime(options)
    expect(runtime.repository.primary!.jobs().find(job => job.recordId === first.id && job.target === 'backup')?.state).toBe('succeeded')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await runtime.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})


it('backs up linked records through HTTP with only the Folio number in Feishu', async () => {
  const fixture = primaryBackupFixture()
  for (const kind of ['groups', 'entities', 'products']) {
    fixture.useNumberOnly(kind)
    fixture.useUnifiedStatus(kind)
  }
  const runtime = createPrimaryRuntime({
    sqlitePath: ':memory:', config: fixture.config, projectionConfig: null, fetcher: fixture.fetcher,
    paused: false, intervalMs: 60_000,
    auth: { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true } },
  })
  const server = runtime.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const api = request(server)
    const group = await api.post('/api/records/groups').set('x-folio-request-id', randomUUID())
      .send({ fields: { 集团名称: '验收集团' } }).expect(201)
    await api.post('/api/records/entities').set('x-folio-request-id', randomUUID())
      .send({ fields: { 全名: '验收主体', 所属集团: [group.body.record.id] } }).expect(201)
    const product = await api.post('/api/records/products').set('x-folio-request-id', randomUUID())
      .send({ fields: { 产品名称: '验收产品', 资料状态: '归档' } }).expect(201)
    const result = await api.post('/api/sync/run').expect(200)
    const jobs = result.body.primary.deliveries.filter((job: { target: string }) => job.target === 'backup')
    expect(jobs).toHaveLength(3)
    expect(jobs.map((job: { state: string }) => job.state)).toEqual(['succeeded', 'succeeded', 'succeeded'])
    const remoteGroup = fixture.records.get('groups')![0]
    expect(remoteGroup.fields).toMatchObject({ Folio编号: group.body.record.code, 资料状态: '使用中' })
    expect(fixture.records.get('entities')![0].fields.所属集团).toEqual([remoteGroup.record_id])
    expect(fixture.records.get('products')![0].fields).toMatchObject({ Folio编号: product.body.record.code, 资料状态: '停用' })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await runtime.stop()
  }
})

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

it('adopts native numbers by the original Feishu row and dispatches new records without a local number', async () => {
  const fixture = primaryBackupFixture()
  const changes = { 'FOL-P-000006': 'FP-000008', 'FOL-P-000007': 'FP-000006', 'FOL-P-000008': 'FP-000007' }
  const productColumn = fixture.useAutoNumbers('products', 9, changes)
  const locationColumn = fixture.useAutoNumbers('locations', 69)
  fixture.useNumberOnly('products')
  const productRows = fixture.records.get('products')!
  const locationRows = fixture.records.get('locations')!
  const auth = { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true } }
  const runtime = createPrimaryRuntime({ sqlitePath: ':memory:', config: fixture.config, projectionConfig: null,
    fetcher: fixture.fetcher, paused: false, intervalMs: 60_000, auth })
  const server = runtime.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const existing = Object.entries(changes).map(([old, next], index) => {
      const externalId = `rec_existing${index}`
      productRows.push({ record_id: externalId, fields: { Folio编号: old, [productColumn]: next } })
      const local = runtime.repository.upsertSyncRecord({ kind: 'products', code: old, externalId,
        fields: normalizeFields('products', { 产品名称: `样品${index}` }), actorAuthUserId: 'admin' })
      return { ...local, next }
    })
    const key = randomUUID()
    const api = request(server)
    const create = () => api.post('/api/records/locations').set('x-folio-request-id', key).send({ fields: { 仓库名称: '新建地点' } })
    const location = (await create().expect(201)).body.record
    expect(location.code).toBeNull()
    await api.post(`/api/records/locations/${location.id}/assign-code`).send({ version: 1 }).expect(409)
    const product = (await api.post('/api/records/products').set('x-folio-request-id', randomUUID())
      .send({ fields: { 产品名称: '新建产品' } }).expect(201)).body.record
    expect(product.code).toBeNull()
    await runtime.service.run()
    for (const item of existing) {
      expect(runtime.repository.getRecord('products', item.id)).toMatchObject({ code: item.next, version: item.version })
      expect(runtime.repository.primary!.receipt(item.id).externalId).toBe(item.externalId)
      expect(runtime.repository.primary!.previousAutoNumberCode(item.id, 'products')).toBe(item.code)
    }
    expect(productRows[3].fields[productColumn]).toBe('FP-000009')
    expect(locationRows[0].fields[locationColumn]).toBe('FL-000069')
    expect((await create().expect(201)).body.record).toMatchObject({ id: location.id, code: 'FL-000069', version: 1 })
    expect((await api.get(`/api/requests/${key}`).expect(200)).body.result.code).toBe('FL-000069')

    const originalRow = locationRows[0].record_id
    locationRows[0].fields['地点类型'] = '收货地点'
    locationRows[0].fields['收货主体'] = ['rec_receiver']
    const locationPath = `/api/records/locations/${location.id}`
    const changed = await api.put(locationPath).send({ version: location.version, fields: { ...location.fields, 详细地址: '修订后的地址' } }).expect(200)
    fixture.offline(true)
    await runtime.service.run()
    expect(runtime.service.status().primary.deliveries.find(job => job.recordId === location.id && job.target === 'backup'))
      .toMatchObject({ version: changed.body.record.version, state: 'failed' })
    expect((await api.get(locationPath).expect(200)).body.record).toMatchObject({
      id: location.id, code: 'FL-000069', fields: { 详细地址: '修订后的地址' }, version: changed.body.record.version,
    })
    fixture.offline(false)
    await runtime.service.run()
    expect(locationRows).toEqual([expect.objectContaining({
      record_id: originalRow, fields: expect.objectContaining({ [locationColumn]: 'FL-000069', 详细地址: '修订后的地址', 地点类型: '收货地点', 收货主体: ['rec_receiver'] }),
    })])
    expect(runtime.repository.primary!.receipt(location.id)).toMatchObject({ externalId: originalRow, version: changed.body.record.version })

    productRows.shift()
    await runtime.service.run()
    expect(productRows).toHaveLength(3)
    expect(runtime.repository.primary!.receipt(existing[0].id).externalId).toBe(existing[0].externalId)
    const unknown = runtime.repository.createRecord({ kind: 'locations', fields: normalizeFields('locations', { 仓库名称: '回执超时地点' }), actorAuthUserId: 'admin' })
    fixture.loseNextCreate()
    await runtime.service.run()
    await runtime.service.run()
    expect(locationRows.map(row => row.fields[locationColumn])).toEqual(['FL-000069', 'FL-000070'])
    expect(runtime.repository.getRecord('locations', unknown.id).code).toBeNull()
    expect(runtime.service.status().primary.deliveries.find(job => job.recordId === unknown.id && job.target === 'backup'))
      .toMatchObject({ state: 'failed', error: '飞书新增结果待核对，已暂停重复创建' })
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await runtime.stop()
  }
})

it('adopts group and entity numbers only on verified original rows, then writes with the legacy columns removed', async () => {
  const fixture = primaryBackupFixture()
  const groupColumn = fixture.useAutoNumbers('groups', 6)
  const entityColumn = fixture.useAutoNumbers('entities', 21, { 'FOL-E-000001': 'FE-000016' })
  fixture.useNumberOnly('groups')
  fixture.useNumberOnly('entities')
  fixture.setEntityNameColumn('主体全名')
  const groupRows = fixture.records.get('groups')!
  const entityRows = fixture.records.get('entities')!
  groupRows.push({ record_id: 'rec_group', fields: { Folio编号: 'FOL-G-000001', [groupColumn]: 'FG-000001' } })
  entityRows.push({ record_id: 'rec_entity', fields: { Folio编号: 'FOL-E-000002', [entityColumn]: 'FE-000016' } })
  const auth = { authOverride: { authUserId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true } }
  const runtime = createPrimaryRuntime({ sqlitePath: ':memory:', config: fixture.config, projectionConfig: null,
    fetcher: fixture.fetcher, paused: false, intervalMs: 60_000, auth })
  const server = runtime.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const api = request(server)
    const group = runtime.repository.upsertSyncRecord({ kind: 'groups', code: 'FOL-G-000001', externalId: 'rec_group',
      fields: normalizeFields('groups', { 集团名称: '已有集团' }), actorAuthUserId: 'admin' })
    const entity = runtime.repository.upsertSyncRecord({ kind: 'entities', code: 'FOL-E-000001', externalId: 'rec_entity',
      fields: normalizeFields('entities', { 全名: '已有主体', 所属集团: [group.id] }), actorAuthUserId: 'admin' })
    const created = (await api.post('/api/records/entities').set('x-folio-request-id', randomUUID())
      .send({ fields: { 全名: '新增主体', 所属集团: [group.id] } }).expect(201)).body.record
    expect(created.code).toBeNull()
    await runtime.service.run()
    expect(runtime.repository.getRecord('groups', group.id)).toMatchObject({ code: 'FG-000001', version: group.version })
    expect(runtime.repository.primary!.previousAutoNumberCode(group.id, 'groups')).toBe('FOL-G-000001')
    expect(runtime.repository.getRecord('entities', entity.id).code).toBe('FOL-E-000001')
    expect(runtime.service.status().primary.deliveries.find(job => job.target === 'backup' && job.recordId === entity.id)?.state).toBe('failed')
    expect(fixture.operations).not.toContain('PUT /open-apis/bitable/v1/apps/synthetic_base/tables/tbl_entities/records/rec_entity')
    expect(runtime.repository.getRecord('entities', created.id).code).toBe('FE-000021')

    entityRows[0].fields.Folio编号 = 'FOL-E-000001'
    await runtime.service.run()
    expect(runtime.repository.getRecord('entities', entity.id)).toMatchObject({ code: 'FE-000016', version: entity.version })
    fixture.renameNativeNumber('groups', 'Folio编号')
    fixture.renameNativeNumber('entities', 'Folio编号')
    await runtime.service.run()
    expect(entityRows).toHaveLength(2)
    expect(entityRows[0]).toMatchObject({ record_id: 'rec_entity', fields: { Folio编号: 'FE-000016', 所属集团: ['rec_group'] } })
    expect(runtime.service.status().primary.deliveries.filter(job => job.target === 'backup').every(job => job.state === 'succeeded')).toBe(true)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await runtime.stop()
  }
})
