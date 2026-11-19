import { expect, it } from 'vitest'
import { normalizeFields } from './catalog.js'
import { createRepository } from './repository.js'
import { createPrimaryService } from './primaryService.js'
import { createFeishuClient } from './feishuClient.js'
import { primaryBackupFixture } from './tests/fixtures/primary.js'

it('writes only Folio values, repairs changed/deleted copies, and never imports remote-only rows', async () => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  const service = createPrimaryService(repository, createFeishuClient(fixture.config, fixture.fetcher))
  try {
    const record = repository.createRecord({ kind: 'groups', fields: normalizeFields('groups', { 集团名称: '正式客户', 往来角色: ['客户'], 资料状态: '正常' }), actorAuthUserId: 'admin' })
    await service.run()
    const remote = fixture.records.get('groups')!
    expect(remote).toHaveLength(1)
    expect(remote[0].fields).toMatchObject({ 'Folio ID': record.id, Folio编号: record.code, Folio版本: 1, 集团名称: '正式客户' })
    fixture.omitListings(true)
    remote[0].fields['集团名称'] = '飞书误改'
    await service.run()
    expect(remote[0].fields['集团名称']).toBe('正式客户')
    expect(remote).toHaveLength(1)
    fixture.omitListings(false)
    expect(repository.getRecord('groups', record.id).version).toBe(1)
    remote.splice(0)
    fixture.records.get('products')!.push({ record_id: 'rec_remote_only', fields: { 产品名称: '飞书独有资料' } })
    await service.run()
    expect(remote).toHaveLength(1)
    expect(repository.listRecords()).toHaveLength(1)
    repository.updateRecord({ kind: 'groups', id: record.id, expectedVersion: record.version, fields: { ...record.fields, 资料状态: '归档' }, actorAuthUserId: 'admin', confirmDeactivate: true })
    await service.run()
    expect(remote[0].fields).toMatchObject({ 资料状态: '归档', Folio状态: 'archived' })
    expect(service.status().primary.deliveries.find(job => job.recordId === record.id && job.target === 'backup')?.state).toBe('succeeded')
  } finally { await service.stop(); repository.close() }
})

it('recovers an uncertain create by stable ID and leaves a newer edit pending until its own backup', async () => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  const service = createPrimaryService(repository, createFeishuClient(fixture.config, fixture.fetcher))
  try {
    const record = repository.createRecord({ kind: 'products', fields: normalizeFields('products', { 产品名称: '版本一', 资料状态: '正常' }), actorAuthUserId: 'admin' })
    fixture.loseNextCreate()
    await service.run()
    expect(fixture.records.get('products')).toHaveLength(1)
    expect(service.status().primary.deliveries.find(job => job.target === 'backup')?.state).toBe('failed')
    fixture.omitListings(true)
    await service.run()
    expect(fixture.records.get('products')).toHaveLength(1)
    expect(service.status().primary.deliveries.find(job => job.target === 'backup')?.error).toContain('暂停重复创建')
    fixture.omitListings(false)
    fixture.duringNextWrite(() => repository.updateRecord({ kind: 'products', id: record.id, expectedVersion: 1, fields: normalizeFields('products', { 产品名称: '版本二', 资料状态: '正常' }), actorAuthUserId: 'admin' }))
    await service.run()
    expect(service.status().primary.deliveries.find(job => job.target === 'backup')).toMatchObject({ version: 2, state: 'pending' })
    await service.run()
    expect(fixture.records.get('products')).toHaveLength(1)
    expect(fixture.records.get('products')![0].fields).toMatchObject({ 产品名称: '版本二', Folio版本: 2 })
    expect(repository.getRecord('products', record.id)).toMatchObject({ version: 2, syncStatus: 'pending' })
  } finally { await service.stop(); repository.close() }
})

it('backs up parent links and attachments while keeping contacts in Folio', async () => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  const service = createPrimaryService(repository, createFeishuClient(fixture.config, fixture.fetcher))
  try {
    const file = repository.primary!.upload({ data: Buffer.from('%PDF-1.7\nfixture'), name: '资质.pdf', type: 'application/pdf', actorAuthUserId: 'admin' })
    const group = repository.createRecord({ kind: 'groups', fields: normalizeFields('groups', { 集团名称: '集团', 资料状态: '正常' }), actorAuthUserId: 'admin' })
    const entity = repository.createRecord({ kind: 'entities', fields: normalizeFields('entities', { 全名: '主体', 所属集团: [group.id], 主体用途: ['我方主体'], 营业执照: [file], 资料状态: '正常' }), actorAuthUserId: 'admin' })
    const contact = repository.createContact({ entityId: entity.id, name: '联系人', phone: '00000000', status: '正常', actorAuthUserId: 'admin', actorDisplayName: '管理员' })
    fixture.offline(true)
    await service.run()
    expect(repository.getRecord('entities', entity.id).availability).toBe('available')
    expect(repository.primary!.download(file.fileToken).data.toString()).toContain('%PDF-')
    fixture.offline(false)
    await service.run()
    expect(fixture.records.get('entities')![0].fields['营业执照']).toEqual([expect.objectContaining({ file_token: expect.stringMatching(/^remote_/) })])
    expect(fixture.records.get('entities')![0].fields['所属集团']).toEqual([fixture.records.get('groups')![0].record_id])
    expect(repository.getContact(contact.id)).toEqual(contact)
    expect(service.status().primary.deliveries.some(job => job.recordId === contact.id)).toBe(false)
    expect(fixture.operations.some(operation => /tbl_(contacts|memberships)/.test(operation))).toBe(false)
  } finally { await service.stop(); repository.close() }
})
