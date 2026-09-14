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
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { '所属产品': [product.id], '每包装净含量': null, '计量单位': null, '包装单位': null, '每包装净重': null, '净重单位': null, '资料状态': null } })
    repository.registerSourceMapping({ kind: 'products', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'synthetic-product', recordId: product.id, externalId: null })
    repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'synthetic-product', recordId: sku.id, externalId: null })
    expect(repository.findRecordBySource('stoka', 'products', 'synthetic-product')).toMatchObject({ id: product.id })
    expect(repository.findRecordBySource('stoka', 'products', 'synthetic-product', 'skus')).toMatchObject({ id: sku.id })
  })
  it('archives a confirmed Feishu deletion without dropping its stable ID, mappings, or references', () => {
    const productFields = { 产品名称: '已删除产品', 品牌: null, 资料状态: '使用中' }
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-product', fields: productFields, baseline: productFields, actorAuthUserId: 'system:feishu' })
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: '使用中' } })
    repository.registerSourceMapping({ kind: 'products', sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'product-source-1', recordId: product.id, externalId: 'product-source-1' })
    const missing = repository.markSyncStatus(product.id, { status: 'missing', error: '飞书来源已缺失，等待确认移出可用资料', expectedVersion: product.version })
    const archived = repository.archiveMissingRecord({ id: missing.id, expectedVersion: missing.version, actorAuthUserId: 'admin' })
    expect(archived).toMatchObject({ id: product.id, availability: 'archived', syncStatus: 'missing' })
    expect(repository.getSyncRecord('products', product.id).externalId).toBe('rec-product')
    expect(repository.getRecord('skus', sku.id).fields.所属产品).toEqual([product.id])
    expect(repository.listSourceMappings()).toEqual(expect.arrayContaining([expect.objectContaining({ recordId: product.id })]))
    expect(repository.listRecordRevisions('products', product.id)[0]).toMatchObject({ source: 'feishu-missing-archive' })
  })
  it('enriches deletion evidence, confirms it once, and keeps each user read state shared across affected apps', () => {
    const fields = { 产品名称: '待恢复产品', 品牌: null, 资料状态: '使用中' }
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-deleted', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
    repository.registerSourceMapping({ kind: 'products', sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'fd-product', recordId: product.id, externalId: 'rec-deleted' })
    repository.registerSourceMapping({ kind: 'products', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'stoka-product', recordId: product.id, externalId: 'rec-deleted' })
    const initial = repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-deleted' })
    expect(repository.getRecord('products', product.id).availability).toBe('available')
    expect(repository.listDeletionNotices('reader', 'folio')).toEqual([])
    const enriched = repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-deleted', actorName: '飞书操作者', occurredAt: '2026-09-14T12:00:00.000Z', beforeFields: { 备注: '保留原值' } })
    expect(enriched).toMatchObject({ id: initial.id, actorName: '飞书操作者', occurredAt: '2026-09-14T12:00:00.000Z' })
    const confirmed = repository.confirmExternalDeletionEvidence(initial.id)
    expect(repository.confirmExternalDeletionEvidence(initial.id)).toMatchObject({ id: initial.id })
    expect(repository.getRecord('products', product.id)).toMatchObject({ availability: 'archived', syncStatus: 'missing' })
    expect(repository.listDeletionNotices('reader', 'formdesk')).toEqual([expect.objectContaining({ id: initial.id, status: 'deleted', actorName: '飞书操作者' })])
    repository.ackDeletionNotice(initial.id, 'reader', 'formdesk')
    expect(repository.listDeletionNotices('reader', 'stoka')[0]).toMatchObject({ id: initial.id, readAt: expect.any(String) })
    expect(() => repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: '使用中' } })).toThrow('关联目标已不可用')
    expect(confirmed.affectedApps).toEqual(expect.arrayContaining(['folio', 'formdesk', 'stoka']))
  })
  it('turns an interrupted restoring event into a retryable failure after restart', () => {
    const fields = { 产品名称: '重启恢复产品', 品牌: null, 资料状态: '使用中' }
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-restart', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
    const event = repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-restart' })
    const deleted = repository.confirmExternalDeletionEvidence(event.id)
    repository.beginDeletionRestore(event.id, deleted.version, { authUserId: 'admin', displayName: '管理员' })
    repository.markRestoreCreateStarted(event.id)
    repository.close(); repository = createRepository(database)
    const restarted = repository.listDeletionNotices('reader', 'folio').find((notice) => notice.id === event.id)!
    expect(restarted).toMatchObject({ status: 'restore_failed', error: '恢复进程已重启，可安全继续恢复', needsRestoreBinding: true })
    expect(() => repository.beginDeletionRestore(event.id, restarted.version, { authUserId: 'admin', displayName: '管理员' })).toThrow('待核对')
  })
  it('locks Stoka-used SKU packaging facts for local and synchronization writes', () => {
    const product = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { '产品名称': 'Stoka 产品', '品牌': null, '资料状态': null } })
    const skuFields = { '所属产品': [product.id], '每包装净含量': 500, '计量单位': 'g', '包装单位': '箱', '每包装净重': 500, '净重单位': 'g', '资料状态': null }
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: skuFields })
    repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'stoka-sku', recordId: sku.id, externalId: null })
    expect(repository.getRecord('skus', sku.id).readonlyFields).toEqual(['包装单位', '每包装净含量', '计量单位', '每包装净重', '净重单位', '所属产品'])
    expect(() => repository.updateRecord({ kind: 'skus', id: sku.id, expectedVersion: sku.version, actorAuthUserId: 'admin', fields: { ...skuFields, '每包装净含量': 600, '每包装净重': 600 } })).toThrow('该规格已用于 Stoka，调整包装请新增规格')
    expect(() => repository.upsertSyncRecord({ kind: 'skus', id: sku.id, expectedVersion: sku.version, actorAuthUserId: 'system:feishu', fields: { ...skuFields, '每包装净重': 0.5, '净重单位': 'kg' } })).toThrow('该规格已用于 Stoka，调整包装请新增规格')
  })
  it.each(['stoka', 'richer', 'formdesk'])('preserves the parent product of a SKU already used by %s', (sourceSystem) => {
    const product = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { 产品名称: '原产品' } })
    const other = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { 产品名称: '另一产品' } })
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg' } })
    repository.registerSourceMapping({ kind: 'skus', sourceSystem, sourceTable: 'products', sourceRecordId: 'bound-product', recordId: sku.id, externalId: null })
    const changed = { ...sku.fields, 所属产品: [other.id] }
    expect(repository.getRecord('skus', sku.id).readonlyFields).toContain('所属产品')
    expect(() => repository.updateRecord({ kind: 'skus', id: sku.id, expectedVersion: sku.version, actorAuthUserId: 'admin', fields: changed })).toThrow('调整所属产品请新增规格')
    expect(() => repository.upsertSyncRecord({ kind: 'skus', id: sku.id, expectedVersion: sku.version, actorAuthUserId: 'system:feishu', fields: changed })).toThrow('调整所属产品请新增规格')
    expect(repository.getRecord('skus', sku.id).fields['所属产品']).toEqual([product.id])
    expect(repository.listRecordRevisions('skus', sku.id)).toHaveLength(1)
  })
  it('rejects a capacity value presented as a mass unit without creating a SKU', () => {
    const product = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { '产品名称': '容量产品', '品牌': null, '资料状态': null } })
    expect(() => repository.createRecord({
      kind: 'skus', actorAuthUserId: 'admin',
      fields: { '所属产品': [product.id], '每包装净含量': 500, '计量单位': 'mL', '包装单位': '瓶', '每包装净重': 500, '净重单位': 'mL', '资料状态': null },
    })).toThrow('净重单位选项无效')
    expect(repository.listRecords().filter((record) => record.kind === 'skus')).toEqual([])
  })
  it('resolves all related SKU packaging conflicts together before normalizing the external facts', () => {
    const product = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { 产品名称: '冲突产品', 品牌: null, 资料状态: null } })
    const initial = repository.createRecord({
      kind: 'skus', actorAuthUserId: 'admin',
      fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: null },
    })
    repository.putSyncBaseline({ recordId: initial.id, externalId: null, fields: initial.fields })
    const local = repository.updateRecord({ kind: 'skus', id: initial.id, expectedVersion: initial.version, actorAuthUserId: 'admin', fields: { ...initial.fields, 每包装净含量: 2, 每包装净重: 2 } })
    const localFields = repository.getSyncRecord('skus', local.id).fields
    const external = { ...localFields, 每包装净含量: 3, 每包装净重: 3 }
    const conflicts = ['每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位'].map((fieldName) => {
      const current = repository.getSyncRecord('skus', local.id)
      return repository.createSyncConflict({
        recordId: local.id, fieldName, localValue: current.fields[fieldName], externalValue: external[fieldName], baselineValue: initial.fields[fieldName], expectedRecordVersion: current.version,
      })
    })

    const resolved = repository.resolveSyncConflict(conflicts[0]!.id, { expectedVersion: conflicts[0]!.version, choice: 'external', actorAuthUserId: 'admin' })
    expect(resolved).toMatchObject({ status: 'resolved', resolution: 'external' })
    expect(repository.getSyncRecord('skus', local.id)).toMatchObject({
      syncStatus: 'pending', fields: { 每包装净含量: 3, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 3, 净重单位: 'kg', 规格名称: '3 kg/箱' },
    })
    expect(repository.getSyncBaseline(local.id)?.fields).toMatchObject({ 每包装净含量: 3, 每包装净重: 3 })
    expect(conflicts.map((conflict) => repository.getSyncConflict(conflict.id))).toEqual(expect.arrayContaining(conflicts.map((conflict) => expect.objectContaining({ id: conflict.id, status: 'resolved', resolution: 'external' }))))
    expect(repository.listSyncConflicts()).toEqual([])
  })
  it('does not resolve a grouped external SKU packaging conflict when Stoka has locked the SKU', () => {
    const product = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { 产品名称: '锁定冲突产品', 品牌: null, 资料状态: null } })
    const initial = repository.createRecord({
      kind: 'skus', actorAuthUserId: 'admin',
      fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: null },
    })
    repository.putSyncBaseline({ recordId: initial.id, externalId: null, fields: initial.fields })
    const local = repository.updateRecord({ kind: 'skus', id: initial.id, expectedVersion: initial.version, actorAuthUserId: 'admin', fields: { ...initial.fields, 每包装净含量: 2, 每包装净重: 2 } })
    repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'locked-sku', recordId: local.id, externalId: null })
    const localFields = repository.getSyncRecord('skus', local.id).fields
    const external = { ...localFields, 每包装净含量: 3, 每包装净重: 3 }
    const conflicts = ['每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位'].map((fieldName) => {
      const current = repository.getSyncRecord('skus', local.id)
      return repository.createSyncConflict({
        recordId: local.id, fieldName, localValue: current.fields[fieldName], externalValue: external[fieldName], baselineValue: initial.fields[fieldName], expectedRecordVersion: current.version,
      })
    })

    expect(() => repository.resolveSyncConflict(conflicts[0]!.id, { expectedVersion: conflicts[0]!.version, choice: 'external', actorAuthUserId: 'admin' })).toThrow('该规格已用于 Stoka，调整包装请新增规格')
    expect(repository.getSyncRecord('skus', local.id).fields).toMatchObject({ 每包装净含量: 2, 每包装净重: 2 })
    expect(conflicts.map((conflict) => repository.getSyncConflict(conflict.id))).toEqual(expect.arrayContaining(conflicts.map((conflict) => expect.objectContaining({ id: conflict.id, status: 'open' }))))
    expect(repository.getSyncBaseline(local.id)?.fields).toMatchObject({ 每包装净含量: 1, 每包装净重: 1 })
  })
})
