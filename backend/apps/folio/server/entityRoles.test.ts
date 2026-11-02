import { afterEach, expect, it } from 'vitest'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'
import { createPrimaryService } from './primaryService.js'
import { createFeishuClient } from './feishuClient.js'
import { decodeExternalFields } from './feishuCodec.js'
import { validateFeishuTableSchema } from './feishuSnapshot.js'
import { latestPayload } from './versionRoutes.js'
import { consumerCatalogFields } from './consumerRoutes.js'
import { primaryBackupFixture } from './tests/fixtures/primary.js'
import { getCatalog, normalizeFields } from './catalog.js'

it('persists customer and supplier entity tags independently from entity usage and retains group compatibility', () => {
  const fields = normalizeFields('entities', { 全名: '双角色往来主体', 主体用途: ['我方主体', '往来主体'], 往来角色: ['供应商', '客户'] })
  expect(fields['往来角色']).toEqual(['客户', '供应商'].sort((a, b) => a.localeCompare(b)))
  expect(fields['主体用途']).toEqual(['我方主体', '往来主体'].sort((a, b) => a.localeCompare(b)))
  expect(getCatalog('entities').fields.find(field => field.name === '往来角色')).toMatchObject({ type: 'multiSelect', options: ['客户', '供应商'] })
  expect(normalizeFields('groups', { 集团名称: '兼容集团', 往来角色: ['客户'] })['往来角色']).toEqual(['客户'])
  expect(() => normalizeFields('entities', { 全名: '非法标签', 往来角色: ['其他'] })).toThrow('往来角色选项无效')
})

const directories: string[] = []
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }) })
function databasePath() { const directory = mkdtempSync(join(tmpdir(), 'folio-entity-tags-')); directories.push(directory); return join(directory, 'folio.sqlite') }

it('stores both entity tags through the primary HTTP editor and keeps them after reopening', async () => {
  const path = databasePath()
  const repository = createRepository(path, { primary: true })
  const server = createApp(repository, { authOverride: { authUserId: 'tag-admin', username: 'tag-admin', displayName: 'Synthetic admin', isPlatformAdmin: true, canEdit: true } }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  let id = ''
  try {
    const created = await request(server).post('/api/records/entities').set('x-folio-request-id', randomUUID()).send({ fields: { 全名: '可兼任的 FE 主体', 主体用途: ['往来主体'], 往来角色: ['客户', '供应商'] } }).expect(201)
    id = created.body.record.id
    expect(created.body.record.fields).toMatchObject({ 主体用途: ['往来主体'], 往来角色: expect.arrayContaining(['客户', '供应商']) })
    await request(server).put(`/api/records/entities/${id}`).send({ version: 1, fields: { ...created.body.record.fields, 主体用途: ['我方主体', '往来主体'] } }).expect(200)
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); repository.close() }
  const reopened = createRepository(path, { primary: true })
  try { expect(reopened.getRecord('entities', id)).toMatchObject({ version: 2, fields: { 往来角色: expect.arrayContaining(['客户', '供应商']), 主体用途: expect.arrayContaining(['我方主体', '往来主体']) } }) }
  finally { reopened.close() }
})

it('reads and backs up an old untagged FE without rewriting its fields, revision or version', async () => {
  const path = databasePath()
  const legacy = createRepository(path)
  const fields = normalizeFields('entities', { 全名: '未推断标签的历史主体', 主体用途: ['往来主体'], 资料状态: '使用中' }); delete fields['往来角色']
  const old = legacy.createRecord({ kind: 'entities', code: 'FE-OLD-0099', fields, actorAuthUserId: 'legacy-admin' })
  const revisions = legacy.listRecordRevisions('entities', old.id)
  const changes = legacy.listRecordChanges('entities', old.id)
  legacy.close()
  const repository = createRepository(path, { primary: true })
  const backup = primaryBackupFixture()
  const service = createPrimaryService(repository, createFeishuClient(backup.config, backup.fetcher))
  try {
    expect(repository.getRecord('entities', old.id)).toMatchObject({ id: old.id, code: 'FE-OLD-0099', version: 1, fields })
    expect(repository.getRecord('entities', old.id).fields).not.toHaveProperty('往来角色')
    expect(latestPayload(repository.getRecord('entities', old.id), revisions[0], consumerCatalogFields).fields).not.toHaveProperty('往来角色')
    await service.run()
    expect(backup.records.get('entities')![0].fields['往来角色']).toEqual([])
    expect(service.status().primary.deliveries.find(job => job.recordId === old.id && job.target === 'backup')?.state).toBe('succeeded')
    expect(repository.getRecord('entities', old.id).fields).toEqual(fields)
    expect(repository.listRecordRevisions('entities', old.id)).toEqual(revisions)
    expect(repository.listRecordChanges('entities', old.id)).toEqual(changes)
  } finally { await service.stop(); repository.close() }
  const db = new DatabaseSync(path, { readOnly: true })
  try { expect(db.prepare('select code,version,fields_json from folio_records where id=?').get(old.id)).toEqual({ code: 'FE-OLD-0099', version: 1, fields_json: JSON.stringify(fields) }) }
  finally { db.close() }
})

it('keeps historical read-model snapshots without entity tag metadata readable while validating any configured tag field', () => {
  const types: Record<string, number> = { text: 1, number: 2, select: 3, multiSelect: 4, link: 18, attachment: 17, date: 5 }
  const definitions = getCatalog('entities').fields.filter(field => field.name !== '往来角色')
  const table = { tableId: 'tbl_entities', codeFieldId: 'fld_code', fields: Object.fromEntries(definitions.map((field, index) => [field.name, `fld_${index}`])) }
  const external = definitions.map((field, index) => ({ field_id: `fld_${index}`, field_name: field.name, type: types[field.type] }))
  external.push({ field_id: 'fld_code', field_name: '编号', type: 1005 })
  expect(() => validateFeishuTableSchema('entities', table, external)).not.toThrow()
  const decoded = decodeExternalFields('entities', { record_id: 'rec_old', fields: { 全名: '历史 FE', 主体用途: ['往来主体'] } }, { findRecordByExternalId: () => null })
  expect(decoded).not.toHaveProperty('往来角色')
  expect(() => validateFeishuTableSchema('entities', { ...table, fields: { ...table.fields, 往来角色: 'fld_missing' } }, external)).toThrow('字段配置已变化')
})

it('does not report a successful primary backup when the entity tag field is missing remotely', async () => {
  const repository = createRepository(':memory:', { primary: true })
  const backup = primaryBackupFixture()
  const fetcher: typeof fetch = async (input, init) => {
    const response = await backup.fetcher(input, init)
    if (String(input).includes('/tbl_entities/fields')) { const body = await response.json(); body.data.items = body.data.items.filter((field: { field_name: string }) => field.field_name !== '往来角色'); return Response.json(body) }
    return response
  }
  const service = createPrimaryService(repository, createFeishuClient(backup.config, fetcher))
  try {
    repository.createRecord({ kind: 'entities', fields: normalizeFields('entities', { 全名: '待备份客户主体', 主体用途: ['往来主体'], 往来角色: ['客户'] }), actorAuthUserId: 'admin' })
    await service.run()
    expect(service.status().primary.deliveries.find(job => job.target === 'backup')?.state).toBe('failed')
    expect(backup.operations.filter(operation => operation.startsWith('POST ') && !operation.includes('/auth/'))).toEqual([])
    expect(backup.records.get('entities')).toEqual([])
  } finally { await service.stop(); repository.close() }
})
