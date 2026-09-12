import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { HttpError } from './httpError.js'
import { createRepository, type Repository } from './repository.js'

describe('Folio SQLite repository', () => {
  let directory = ''; let database = ''; let repository: Repository
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'folio-repository-')); database = join(directory, 'folio.sqlite'); repository = createRepository(database) })
  afterEach(async () => { repository.close(); await rm(directory, { recursive: true, force: true }) })
  const group = (name = '合成集团') => ({ '集团名称': name, '集团类型': null, '简称': null, '资料状态': null })

  it('persists independently after reopening the SQLite file', () => {
    const created = repository.createRecord({ kind: 'groups', fields: group(), actorAuthUserId: 'admin' }); repository.close(); repository = createRepository(database)
    expect(repository.getRecord('groups', created.id)).toMatchObject({ id: created.id, fields: group(), syncStatus: 'pending' })
  })
  it('rejects concurrent optimistic writes and source remapping', () => {
    const created = repository.createRecord({ kind: 'groups', fields: group(), actorAuthUserId: 'admin' })
    repository.updateRecord({ kind: 'groups', id: created.id, fields: group('改后'), expectedVersion: 1, actorAuthUserId: 'admin' })
    expect(() => repository.updateRecord({ kind: 'groups', id: created.id, fields: group('过期'), expectedVersion: 1, actorAuthUserId: 'admin' })).toThrow(HttpError)
    repository.registerSourceMapping({ kind: 'groups', sourceSystem: 'stoka', sourceTable: 'customers', sourceRecordId: 'synthetic-1', recordId: created.id, externalId: null })
    const other = repository.createRecord({ kind: 'groups', fields: group('另一集团'), actorAuthUserId: 'admin' })
    expect(() => repository.registerSourceMapping({ kind: 'groups', sourceSystem: 'stoka', sourceTable: 'customers', sourceRecordId: 'synthetic-1', recordId: other.id, externalId: null })).toThrow(HttpError)
    expect(repository.listRecordRevisions('groups', created.id).map((revision) => revision.version)).toEqual([2, 1])
  })
  it('rolls back a relation failure without creating an incomplete record', () => {
    expect(() => repository.createRecord({ kind: 'memberships', actorAuthUserId: 'admin', fields: { '客户集团': ['missing'], '主体': ['missing'], '关系类型': '客户归属', '有效起日': null, '有效止日': null, '依据附件': [], '资料状态': null } })).toThrow(HttpError)
    expect(repository.listRecords()).toHaveLength(0)
  })
  it('keeps separate product and SKU mappings for one external source identity', () => {
    const product = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { '产品名称': '合成产品', '品牌': null, '资料状态': null } })
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { '所属产品': [product.id], '规格名称': '合成规格', '计量单位': null, '包装单位': null, '包装内数量': null, '每包装净重（kg）': null, '资料状态': null } })
    repository.registerSourceMapping({ kind: 'products', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'synthetic-product', recordId: product.id, externalId: null })
    repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'synthetic-product', recordId: sku.id, externalId: null })
    expect(repository.findRecordBySource('stoka', 'products', 'synthetic-product')).toMatchObject({ id: product.id })
    expect(repository.findRecordBySource('stoka', 'products', 'synthetic-product', 'skus')).toMatchObject({ id: sku.id })
  })
  it('locks Stoka-used SKU packaging facts for local and synchronization writes', () => {
    const product = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { '产品名称': 'Stoka 产品', '品牌': null, '资料状态': null } })
    const skuFields = { '所属产品': [product.id], '规格名称': 'Stoka 规格', '计量单位': '箱', '包装单位': '箱', '包装内数量': 12, '每包装净重（kg）': 8.5, '资料状态': null }
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: skuFields })
    repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'stoka-sku', recordId: sku.id, externalId: null })
    expect(repository.getRecord('skus', sku.id).readonlyFields).toEqual(['包装单位', '包装内数量', '计量单位', '每包装净重（kg）'])
    expect(() => repository.updateRecord({ kind: 'skus', id: sku.id, expectedVersion: sku.version, actorAuthUserId: 'admin', fields: { ...skuFields, '包装内数量': 24 } })).toThrow('该规格已用于 Stoka，调整包装请新增规格')
    expect(() => repository.upsertSyncRecord({ kind: 'skus', id: sku.id, expectedVersion: sku.version, actorAuthUserId: 'system:feishu', fields: { ...skuFields, '每包装净重（kg）': 9 } })).toThrow('该规格已用于 Stoka，调整包装请新增规格')
  })
})
