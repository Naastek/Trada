import { expect, it } from 'vitest'
import { normalizeFields } from './catalog.js'
import { createRepository } from './repository.js'
import { createPrimaryService } from './primaryService.js'
import { createFeishuClient } from './feishuClient.js'
import { primaryBackupFixture } from './tests/fixtures/primary.js'

it('leaves a successful delivery intact when another record fails application synchronization', async () => {
  const repository = createRepository(':memory:', { primary: true })
  try {
    const [first, second] = ['成功资料', '失败资料'].map(name => repository.createRecord({
      kind: 'groups', fields: normalizeFields('groups', { 集团名称: name, 资料状态: '正常' }), actorAuthUserId: 'admin',
    }))
    const service = createPrimaryService(repository, null, {
      status: () => ({ configured: true, running: false, lastRun: null, conflicts: [] }),
      run: async () => ({ status: 'failed', checked: 2, updated: 1, conflicts: 0, errors: 1,
        failures: [{ app: 'formdesk', recordId: second.id, error: '第二条同步失败' }],
      }),
    })
    await service.run()
    const projectionJobs = service.status().primary.deliveries.filter(job => job.target === 'projection')
    expect(projectionJobs).toEqual(expect.arrayContaining([
      expect.objectContaining({ recordId: first.id, version: first.version, state: 'succeeded', error: null }),
      expect.objectContaining({ recordId: second.id, version: second.version, state: 'failed', error: '第二条同步失败' }),
    ]))
  } finally {
    repository.close()
  }
})

it('keeps the warehouse backup identity while moving the Folio number to the primary field', async () => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  const service = createPrimaryService(repository, createFeishuClient(fixture.config, fixture.fetcher))
  try {
    const warehouse = repository.createRecord({ kind: 'locations', fields: normalizeFields('locations', { 仓库名称: '样本仓', 资料状态: '正常' }), actorAuthUserId: 'admin' })
    const remote = fixture.records.get('locations')!
    await service.run()
    const originalId = remote[0].record_id
    expect(remote[0].fields.Folio编号).toBe(warehouse.code)
    fixture.setWarehouseCodeColumns(['仓库编号', 'Folio编号'])
    await service.run()
    expect(remote).toEqual([expect.objectContaining({
      record_id: originalId,
      fields: expect.objectContaining({ 仓库编号: warehouse.code, Folio编号: warehouse.code }),
    })])
    fixture.setWarehouseCodeColumns(['仓库编号'])
    delete remote[0].fields.Folio编号
    await service.run()
    expect(remote).toHaveLength(1)
    expect(remote[0].record_id).toBe(originalId)
    expect(remote[0].fields).not.toHaveProperty('Folio编号')
    expect(service.status().primary.deliveries.find(job => job.target === 'backup')?.state).toBe('succeeded')
  } finally { await service.stop(); repository.close() }
})

it('recovers warehouse creation and rejects a conflicting number using only the official code and receipt', async () => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  fixture.setWarehouseCodeColumns(['仓库编号'])
  fixture.setWarehouseNameColumn('地点名称')
  const client = createFeishuClient(fixture.config, fixture.fetcher)
  let service = createPrimaryService(repository, client)
  try {
    const warehouse = repository.createRecord({ kind: 'locations', fields: normalizeFields('locations', { 仓库名称: '样本仓' }), actorAuthUserId: 'admin' })
    const remote = fixture.records.get('locations')!
    fixture.loseNextCreate()
    await service.run()
    const original = remote[0].record_id
    expect(remote[0].fields).toMatchObject({ 仓库编号: warehouse.code, 资料状态: '使用中' })
    expect(remote[0].fields).not.toHaveProperty('Folio状态')
    expect(remote[0].fields).toHaveProperty('地点名称', '样本仓')
    expect(remote[0].fields).not.toHaveProperty('仓库名称')
    expect(remote[0].fields).not.toHaveProperty('Folio ID')
    expect(remote[0].fields).not.toHaveProperty('Folio版本')

    await service.stop()
    service = createPrimaryService(repository, client)
    fixture.omitListings(true)
    await service.run()
    expect(remote).toHaveLength(1)
    expect(repository.primary!.receipt(warehouse.id).externalId).toBeNull()
    fixture.omitListings(false)
    await service.run()
    expect(repository.primary!.receipt(warehouse.id)).toMatchObject({ externalId: original, version: warehouse.version })

    fixture.duringNextWrite(() => repository.updateRecord({
      kind: 'locations', id: warehouse.id, expectedVersion: warehouse.version,
      fields: { ...warehouse.fields, 仓库名称: '新名称' }, actorAuthUserId: 'admin',
    }))
    await service.run()
    expect(service.status().primary.deliveries.find(job => job.target === 'backup')).toMatchObject({ version: 2, state: 'pending' })
    await service.run()
    expect(remote[0].fields['地点名称']).toBe('新名称')
    expect(repository.primary!.receipt(warehouse.id).version).toBe(2)

    remote[0].fields['仓库编号'] = '飞书误改编号'
    await service.run()
    expect(service.status().primary.deliveries.find(job => job.target === 'backup')?.state).toBe('failed')
    expect(remote).toHaveLength(1)
    expect(remote[0].fields['仓库编号']).toBe('飞书误改编号')

    remote.splice(0)
    await service.run()
    expect(remote).toHaveLength(1)
    expect(remote[0].record_id).not.toBe(original)
    expect(remote[0].fields['仓库编号']).toBe(warehouse.code)
    expect(repository.primary!.receipt(warehouse.id)).toMatchObject({ externalId: remote[0].record_id, version: 2 })
    repository.updateRecord({
      kind: 'locations', id: warehouse.id, expectedVersion: 2,
      fields: normalizeFields('locations', { 仓库名称: '新名称', 资料状态: '停用' }),
      actorAuthUserId: 'admin', confirmDeactivate: true,
    })
    await service.run()
    expect(remote[0].fields['资料状态']).toBe('停用')
    expect(repository.getRecord('locations', warehouse.id).availability).toBe('archived')
    expect(repository.primary!.receipt(warehouse.id)).toMatchObject({ externalId: remote[0].record_id, version: 3 })
  } finally { await service.stop(); repository.close() }
})

it.each([
  ['groups', '集团名称'],
  ['entities', '全名'],
  ['products', '产品名称'],
] as const)('keeps %s backup receipts after removing Feishu identity and version columns', async (kind, nameField) => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  const service = createPrimaryService(repository, createFeishuClient(fixture.config, fixture.fetcher))
  try {
    const create = (name: string) => repository.createRecord({
      kind, fields: normalizeFields(kind, { [nameField]: name }), actorAuthUserId: 'admin',
    })
    const record = create('现有资料')
    await service.run()
    const remote = fixture.records.get(kind)!
    const original = remote[0].record_id
    fixture.useNumberOnly(kind)
    delete remote[0].fields['Folio ID']
    delete remote[0].fields.Folio版本
    await service.run()
    expect(remote).toHaveLength(1)
    expect(remote[0]).toMatchObject({ record_id: original, fields: { Folio编号: record.code } })
    expect(repository.primary!.receipt(record.id)).toMatchObject({ externalId: original, version: record.version })

    const next = create('新资料')
    fixture.loseNextCreate()
    await service.run()
    const created = remote[1].record_id
    await service.run()
    expect(remote).toHaveLength(2)
    expect(repository.primary!.receipt(next.id)).toMatchObject({ externalId: created, version: next.version })

    remote[0].fields.Folio编号 = '错误编号'
    await service.run()
    expect(remote[0].fields.Folio编号).toBe('错误编号')
    expect(service.status().primary.deliveries.find(job => job.recordId === record.id && job.target === 'backup')?.state).toBe('failed')

    remote.push({ record_id: 'rec_conflicting', fields: { Folio编号: record.code } })
    await service.run()
    expect(remote[2].fields).toEqual({ Folio编号: record.code })
    expect(repository.primary!.receipt(record.id).externalId).toBe(original)
  } finally { await service.stop(); repository.close() }
})

it.each([false, true])('backs up with or without a legacy group type column (%s)', async (legacyColumn) => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  const fetcher: typeof fetch = async (input, init) => {
    const response = await fixture.fetcher(input, init)
    if (!legacyColumn || !String(input).includes('/tables/tbl_groups/fields')) return response
    const body = await response.json()
    body.data.items.push({ field_id: 'fld_legacy_group_type', field_name: '集团类型', type: 3 })
    return Response.json(body)
  }
  const service = createPrimaryService(repository, createFeishuClient(fixture.config, fetcher))
  try {
    const record = repository.createRecord({ kind: 'groups', fields: normalizeFields('groups', { 集团名称: '正式客户', 往来角色: ['客户'], 资料状态: '正常' }), actorAuthUserId: 'admin' })
    await service.run()
    const remote = fixture.records.get('groups')!
    expect(remote).toHaveLength(1)
    expect(remote[0].fields).toMatchObject({ 'Folio ID': record.id, Folio编号: record.code, Folio版本: 1, 集团名称: '正式客户' })
    expect(remote[0].fields).not.toHaveProperty('集团类型')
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

it('writes products before other backup rows', async () => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  const service = createPrimaryService(repository, createFeishuClient(fixture.config, fixture.fetcher))
  try {
    const group = repository.createRecord({ kind: 'groups', fields: normalizeFields('groups', { 集团名称: '样本集团' }), actorAuthUserId: 'admin' })
    const product = repository.createRecord({ kind: 'products', fields: normalizeFields('products', { 产品名称: '样本产品' }), actorAuthUserId: 'admin' })
    await service.run()
    const writes = fixture.operations.filter(operation => /^POST .*\/tables\/tbl_/.test(operation))
    expect(writes.map(operation => operation.match(/tbl_(\w+)/)?.[1])).toEqual(['products', 'groups'])
    for (const record of [group, product]) {
      expect(repository.primary!.receipt(record.id).version).toBe(record.version)
    }
  } finally { await service.stop(); repository.close() }
})

it.each(['全名', '主体全名'])('backs up a linked entity using the Feishu name field %s', async nameColumn => {
  const repository = createRepository(':memory:', { primary: true })
  const fixture = primaryBackupFixture()
  fixture.setEntityNameColumn(nameColumn)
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
    expect(fixture.records.get('entities')![0]?.fields).toHaveProperty(nameColumn, '主体')
    expect(fixture.records.get('entities')![0].fields['营业执照']).toEqual([expect.objectContaining({ file_token: expect.stringMatching(/^remote_/) })])
    expect(fixture.records.get('entities')![0].fields['所属集团']).toEqual([fixture.records.get('groups')![0].record_id])
    expect(repository.getContact(contact.id)).toEqual(contact)
    expect(service.status().primary.deliveries.some(job => job.recordId === contact.id)).toBe(false)
    expect(fixture.operations.some(operation => /tbl_(contacts|memberships)/.test(operation))).toBe(false)
  } finally { await service.stop(); repository.close() }
})
