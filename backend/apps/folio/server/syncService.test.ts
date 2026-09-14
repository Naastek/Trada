import { describe, expect, it, vi } from 'vitest'

import { getCatalog, normalizeFields, type RecordKind } from './catalog.js'
import { FeishuError, FOLIO_KINDS, type ExternalRecord, type FeishuClient } from './feishuClient.js'
import { createRepository } from './repository.js'
import { createSyncService } from './syncService.js'

const groupFields = (name: string) => normalizeFields('groups', { 集团名称: name, 资料状态: '使用中' })
const externalGroup = (name: string): ExternalRecord => ({ record_id: 'rec_group_1', fields: { 集团名称: name, 资料状态: '使用中' } })

function fakeClient(records: Partial<Record<RecordKind, ExternalRecord[]>> = {}) {
  const config = { tables: Object.fromEntries(FOLIO_KINDS.map((kind) => [kind, { fields: Object.fromEntries(getCatalog(kind).fields.map((field) => [field.name, `fld_${kind}_${field.name}`])), codeFieldId: `fld_${kind}_code` }])) } as unknown as FeishuClient['config']
  const client = {
    config,
    listFields: vi.fn(async (kind: RecordKind) => [
      ...getCatalog(kind).fields.map((field) => ({ field_id: config.tables[kind].fields[field.name], field_name: field.name, type: ({ text: 1, number: 2, select: 3, multiSelect: 4, date: 5, link: 18, attachment: 17 } as const)[field.type] })),
      { field_id: config.tables[kind].codeFieldId, field_name: '编号', type: 1005 },
    ]),
    listRecords: vi.fn(async (kind: RecordKind) => records[kind] ?? []),
    getRecordIfExists: vi.fn(async () => null),
    getRecord: vi.fn(async () => externalGroup('旧名')),
    createRecord: vi.fn(async () => externalGroup('新建')),
    updateRecord: vi.fn(async () => externalGroup('旧名')),
    uploadAttachment: vi.fn(),
    downloadAttachment: vi.fn(),
  } as unknown as FeishuClient
  return client
}

describe('Folio sync safety', () => {
  it('recovers an entity with the native null empty-link cell without writing to Feishu', async () => {
    const repository = createRepository(':memory:')
    try {
      const fields = normalizeFields('entities', { 全名: '合成独立主体', 所属集团: [], 资料状态: '使用中' })
      const local = repository.upsertSyncRecord({ kind: 'entities', externalId: 'rec_entity_empty', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
      repository.markSyncStatus(local.id, { status: 'error', error: '飞书关联字段缺少记录编号' })
      const client = fakeClient({ entities: [{ record_id: 'rec_entity_empty', fields: { ...fields, 所属集团: [{ record_ids: null, table_id: 'tbl_groups', text: null, text_arr: [], type: 'text' }] } }] })
      const result = await createSyncService(repository, client).run('admin')
      expect(result.lastRun?.status).toBe('succeeded')
      expect(repository.getSyncRecord('entities', local.id)).toMatchObject({ syncStatus: 'synced', fields: { 所属集团: [] } })
      expect(repository.getSyncBaseline(local.id)?.fields).toEqual(fields)
      expect(client.updateRecord).not.toHaveBeenCalled()
      expect(client.createRecord).not.toHaveBeenCalled()
    } finally { repository.close() }
  })

  it.each([
    { record_ids: null, text: '仍有关联文字', text_arr: [], type: 'text', table_id: 'tbl_groups' },
    { record_ids: null, text: null, text_arr: ['仍有关联文字'], type: 'text', table_id: 'tbl_groups' },
    { record_ids: 'rec_group_1', text: null, text_arr: [], type: 'text', table_id: 'tbl_groups' },
    { record_ids: null, text: null, text_arr: [], type: 'unknown', table_id: 'tbl_groups' },
    { record_ids: null, text: null, text_arr: [], type: 'text', table_id: 'tbl_groups', record_id: 'rec_group_1' },
    { record_ids: null, text: null, text_arr: [], type: 'text', table_id: '' },
  ])('retains the existing entity link when a cell lacks trustworthy IDs: %j', async (cell) => {
    const repository = createRepository(':memory:')
    try {
      const group = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec_group_1', fields: groupFields('旧名'), baseline: groupFields('旧名'), actorAuthUserId: 'system:feishu' })
      const fields = normalizeFields('entities', { 全名: '合成关联主体', 所属集团: [group.id], 资料状态: '使用中' })
      const local = repository.upsertSyncRecord({ kind: 'entities', externalId: 'rec_entity_linked', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
      const client = fakeClient({ groups: [externalGroup('旧名')], entities: [{ record_id: 'rec_entity_linked', fields: { ...fields, 所属集团: [cell] } }] })
      const result = await createSyncService(repository, client).run('admin')
      expect(result.lastRun?.status).toBe('failed')
      expect(repository.getSyncRecord('entities', local.id).fields.所属集团).toEqual([group.id])
      expect(repository.getSyncBaseline(local.id)?.fields.所属集团).toEqual([group.id])
      expect(client.updateRecord).not.toHaveBeenCalled()
    } finally { repository.close() }
  })

  it('keeps existing source mappings intact when a later table snapshot fails', async () => {
    const repository = createRepository(':memory:')
    try {
      const local = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec_group_1', fields: groupFields('旧名'), baseline: groupFields('旧名'), actorAuthUserId: 'system:feishu' })
      const client = fakeClient({ groups: [] })
      vi.mocked(client.listRecords).mockImplementation(async (kind) => {
        if (kind === 'entities') throw new FeishuError('分页中断')
        return []
      })
      const result = await createSyncService(repository, client).run('admin')
      expect(result.lastRun?.status).toBe('failed')
      expect(repository.getSyncRecord('groups', local.id).syncStatus).toBe('synced')
      expect(repository.getSyncRecord('groups', local.id).externalId).toBe('rec_group_1')
    } finally { repository.close() }
  })

  it('archives a confirmed deleted product and dependent SKU without treating a cleared parent link as a sync failure', async () => {
    const repository = createRepository(':memory:')
    try {
      const productFields = normalizeFields('products', { 产品名称: '飞书已删除产品', 资料状态: '使用中' })
      const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-product', fields: productFields, baseline: productFields, actorAuthUserId: 'system:feishu' })
      const skuFields = normalizeFields('skus', { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: '使用中' })
      const sku = repository.upsertSyncRecord({ kind: 'skus', externalId: 'rec-sku', fields: skuFields, baseline: skuFields, actorAuthUserId: 'system:feishu' })
      // Existing production data may have been manually archived before this
      // deletion-event workflow is introduced. A later full snapshot must
      // still produce the event and freeze its dependent SKU.
      const missing = repository.markSyncStatus(product.id, { status: 'missing', expectedVersion: product.version })
      repository.archiveMissingRecord({ id: product.id, expectedVersion: missing.version, actorAuthUserId: 'legacy-admin' })
      const client = fakeClient({ skus: [{ record_id: 'rec-sku', fields: { 所属产品: [] } }] })
      const result = await createSyncService(repository, client).run('admin')
      expect(result.lastRun?.status).toBe('succeeded')
      expect(result.missingRecords).toEqual([])
      expect(repository.getSyncRecord('products', product.id)).toMatchObject({ availability: 'archived', syncStatus: 'missing' })
      expect(repository.getSyncRecord('skus', sku.id).fields.所属产品).toEqual([product.id])
      expect(repository.getSyncRecord('skus', sku.id)).toMatchObject({ availability: 'archived', syncStatus: 'missing' })
      expect(repository.listDeletionNotices('reader', 'folio')).toEqual([expect.objectContaining({ recordId: product.id, action: 'deleted', impact: [expect.stringContaining('产品规格')] })])
    } finally { repository.close() }
  })

  it('does not patch a stale local candidate after an editor changes the record during remote verification', async () => {
    const repository = createRepository(':memory:')
    try {
      const local = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec_group_1', fields: groupFields('本地改名'), baseline: groupFields('旧名'), actorAuthUserId: 'system:feishu' })
      const client = fakeClient({ groups: [externalGroup('旧名')] })
      let release!: () => void
      let entered!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const sawRead = new Promise<void>((resolve) => { entered = resolve })
      vi.mocked(client.getRecord).mockImplementation(async () => { entered(); await gate; return externalGroup('旧名') })
      const running = createSyncService(repository, client).run('admin')
      await sawRead
      const current = repository.getSyncRecord('groups', local.id)
      repository.updateRecord({ kind: 'groups', id: local.id, fields: groupFields('编辑期间新名'), expectedVersion: current.version, actorAuthUserId: 'admin' })
      release()
      const result = await running
      expect(result.lastRun?.status).toBe('failed')
      expect(client.updateRecord).not.toHaveBeenCalled()
      expect(repository.getSyncRecord('groups', local.id).fields['集团名称']).toBe('编辑期间新名')
      expect(repository.getSyncRecord('groups', local.id).syncStatus).toBe('pending')
      expect(repository.getSyncBaseline(local.id)?.fields['集团名称']).toBe('旧名')
    } finally { repository.close() }
  })

  it('does not retry an uncertain remote create on the next run', async () => {
    const repository = createRepository(':memory:')
    try {
      const local = repository.createRecord({ kind: 'groups', fields: groupFields('新建'), actorAuthUserId: 'admin' })
      const client = fakeClient()
      vi.mocked(client.createRecord).mockRejectedValue(new FeishuError('新增结果不确定', true))
      const sync = createSyncService(repository, client)
      await sync.run('admin')
      await sync.run('admin')
      expect(client.createRecord).toHaveBeenCalledTimes(1)
      expect(repository.getSyncRecord('groups', local.id).syncStatus).toBe('uncertain')
    } finally { repository.close() }
  })

  it('persists the replacement external ID and never creates a second record when projection recovery is retried', async () => {
    const repository = createRepository(':memory:')
    try {
      const fields = groupFields('恢复产品')
      const local = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-deleted', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
      repository.registerSourceMapping({ kind: 'groups', sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'customer-1', recordId: local.id, externalId: 'rec-deleted' })
      const evidence = repository.recordExternalDeletionEvidence({ recordId: local.id, externalId: 'rec-deleted', beforeFields: { 自定义备注: '保留' } })
      const deleted = repository.confirmExternalDeletionEvidence(evidence.id)
      const client = fakeClient()
      const restoredExternal = { record_id: 'rec-restored', fields: { 集团名称: '恢复产品', 资料状态: '使用中', 自定义备注: '保留' } }
      vi.mocked(client.createRecord).mockResolvedValue(restoredExternal)
      vi.mocked(client.getRecord).mockResolvedValue(restoredExternal)
      const projection = { run: vi.fn().mockResolvedValueOnce({ status: 'failed', checked: 1, updated: 0, conflicts: 0, errors: 1 }).mockResolvedValueOnce({ status: 'succeeded', checked: 1, updated: 1, conflicts: 0, errors: 0 }), status: vi.fn(() => ({ configured: true, running: false, lastRun: null, conflicts: [] })) }
      const sync = createSyncService(repository, client, projection)
      await expect(sync.restoreDeletion(evidence.id, deleted.version, { authUserId: 'platform-admin', displayName: '平台管理员' })).rejects.toThrow('应用资料恢复尚未完成')
      const failed = repository.listDeletionNotices('reader', 'folio')[0]!
      const restored = await sync.restoreDeletion(evidence.id, failed.version, { authUserId: 'platform-admin', displayName: '平台管理员' })
      expect(restored).toMatchObject({ action: 'restored', status: 'restored' })
      expect(client.createRecord).toHaveBeenCalledTimes(1)
      expect(repository.getSyncRecord('groups', local.id)).toMatchObject({ id: local.id, externalId: 'rec-restored', availability: 'available' })
      expect(repository.listSourceMappings()).toEqual([expect.objectContaining({ recordId: local.id, externalId: 'rec-restored' })])
      expect(repository.listRecordRevisions('groups', local.id)).toEqual(expect.arrayContaining([expect.objectContaining({ externalId: 'rec-deleted' }), expect.objectContaining({ externalId: 'rec-restored', source: 'feishu-restore-create' })]))
    } finally { repository.close() }
  })

  it('does not retry a restoration create whose Feishu result has no stable record ID', async () => {
    const repository = createRepository(':memory:')
    try {
      const fields = groupFields('待核对恢复')
      const local = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-deleted', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
      const event = repository.recordExternalDeletionEvidence({ recordId: local.id, externalId: 'rec-deleted' })
      const deleted = repository.confirmExternalDeletionEvidence(event.id)
      const client = fakeClient()
      vi.mocked(client.createRecord).mockRejectedValue(new FeishuError('恢复新增结果尚未确认', true))
      const sync = createSyncService(repository, client)
      await expect(sync.restoreDeletion(event.id, deleted.version, { authUserId: 'platform-admin', displayName: '平台管理员' })).rejects.toThrow('恢复新增结果尚未确认')
      const failed = repository.listDeletionNotices('reader', 'folio').find((notice) => notice.id === event.id)!
      expect(failed).toMatchObject({ status: 'restore_failed', error: expect.stringContaining('待核对') })
      await expect(sync.restoreDeletion(event.id, failed.version, { authUserId: 'platform-admin', displayName: '平台管理员' })).rejects.toThrow('待核对')
      expect(client.createRecord).toHaveBeenCalledTimes(1)
    } finally { repository.close() }
  })

  it('does not report restoration success when a captured non-Folio field is absent from Feishu readback', async () => {
    const repository = createRepository(':memory:')
    try {
      const fields = groupFields('扩展字段恢复')
      const local = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-deleted', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
      const event = repository.recordExternalDeletionEvidence({ recordId: local.id, externalId: 'rec-deleted', beforeFields: { 历史备注: '必须保留' } })
      const deleted = repository.confirmExternalDeletionEvidence(event.id)
      const client = fakeClient()
      vi.mocked(client.createRecord).mockResolvedValue({ record_id: 'rec-restored', fields: { 集团名称: '扩展字段恢复', 资料状态: '使用中', 历史备注: '必须保留' } })
      vi.mocked(client.getRecord).mockResolvedValue({ record_id: 'rec-restored', fields: { 集团名称: '扩展字段恢复', 资料状态: '使用中' } })
      const sync = createSyncService(repository, client)
      await expect(sync.restoreDeletion(event.id, deleted.version, { authUserId: 'platform-admin', displayName: '平台管理员' })).rejects.toThrow('扩展字段“历史备注”未保留')
      const failed = repository.listDeletionNotices('reader', 'folio').find((notice) => notice.id === event.id)!
      expect(failed).toMatchObject({ status: 'restore_failed', error: expect.stringContaining('扩展字段“历史备注”未保留') })
      expect(repository.getSyncRecord('groups', local.id)).toMatchObject({ externalId: 'rec-deleted', availability: 'archived' })
    } finally { repository.close() }
  })

  it('binds a manually confirmed uncertain candidate only after its managed and extra fields match', async () => {
    const repository = createRepository(':memory:')
    try {
      const fields = groupFields('人工核对恢复')
      const local = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-deleted', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
      const event = repository.recordExternalDeletionEvidence({ recordId: local.id, externalId: 'rec-deleted', beforeFields: { 历史备注: '保留' } })
      const deleted = repository.confirmExternalDeletionEvidence(event.id)
      const started = repository.beginDeletionRestore(event.id, deleted.version, { authUserId: 'platform-admin', displayName: '平台管理员' })
      repository.markRestoreCreateStarted(event.id)
      const uncertain = repository.markRestoreCreationUncertain(event.id, started.notice.version, '飞书恢复新增结果待核对')
      const candidate = { record_id: 'rec-candidate', fields: { 集团名称: '人工核对恢复', 资料状态: '使用中', 历史备注: '保留' } }
      const client = fakeClient()
      vi.mocked(client.getRecord).mockResolvedValueOnce({ record_id: 'rec-candidate', fields: { 集团名称: '人工核对恢复', 资料状态: '使用中', 历史备注: '错误值' } }).mockResolvedValue(candidate)
      const projection = { run: vi.fn().mockResolvedValue({ status: 'succeeded', checked: 1, updated: 1, conflicts: 0, errors: 0 }), status: vi.fn(() => ({ configured: true, running: false, lastRun: null, conflicts: [] })) }
      const sync = createSyncService(repository, client, projection)
      await expect(sync.resolveUncertainDeletionRestore(event.id, uncertain.version, 'rec-candidate', { authUserId: 'platform-admin', displayName: '平台管理员' })).rejects.toThrow('扩展字段“历史备注”未保留')
      const retry = repository.listDeletionNotices('reader', 'folio').find((notice) => notice.id === event.id)!
      expect(retry).toMatchObject({ status: 'restore_failed', needsRestoreBinding: true })
      const restored = await sync.resolveUncertainDeletionRestore(event.id, retry.version, 'rec-candidate', { authUserId: 'platform-admin', displayName: '平台管理员' })
      expect(restored).toMatchObject({ action: 'restored', status: 'restored' })
      expect(repository.getSyncRecord('groups', local.id)).toMatchObject({ externalId: 'rec-candidate', availability: 'available' })
    } finally { repository.close() }
  })

  it('rejects an uncertain candidate already mapped to another Folio record without consuming the binding retry', async () => {
    const repository = createRepository(':memory:')
    try {
      const fields = groupFields('不可误绑')
      const local = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-deleted', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
      const other = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-other', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
      const event = repository.recordExternalDeletionEvidence({ recordId: local.id, externalId: 'rec-deleted' })
      const deleted = repository.confirmExternalDeletionEvidence(event.id)
      const started = repository.beginDeletionRestore(event.id, deleted.version, { authUserId: 'platform-admin', displayName: '平台管理员' })
      repository.markRestoreCreateStarted(event.id)
      const uncertain = repository.markRestoreCreationUncertain(event.id, started.notice.version, '飞书恢复新增结果待核对')
      const client = fakeClient()
      vi.mocked(client.getRecord).mockResolvedValue({ record_id: 'rec-other', fields: { 集团名称: '不可误绑', 资料状态: '使用中' } })
      await expect(createSyncService(repository, client).resolveUncertainDeletionRestore(event.id, uncertain.version, other.externalId!, { authUserId: 'platform-admin', displayName: '平台管理员' })).rejects.toThrow('已关联其他 Folio 资料')
      expect(repository.listDeletionNotices('reader', 'folio').find((notice) => notice.id === event.id)).toMatchObject({ status: 'restore_failed', needsRestoreBinding: true })
    } finally { repository.close() }
  })

  it('writes only locally changed business fields to Feishu', async () => {
    const repository = createRepository(':memory:')
    try {
      const local = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec_group_1', fields: groupFields('本地改名'), baseline: groupFields('旧名'), actorAuthUserId: 'system:feishu' })
      const client = fakeClient({ groups: [externalGroup('旧名')] })
      vi.mocked(client.getRecord).mockResolvedValueOnce(externalGroup('旧名')).mockResolvedValueOnce(externalGroup('本地改名'))
      const result = await createSyncService(repository, client).run('admin')
      expect(result.lastRun?.status).toBe('succeeded')
      expect(client.updateRecord).toHaveBeenCalledWith('groups', 'rec_group_1', { 集团名称: '本地改名' })
      expect(repository.getSyncBaseline(local.id)?.fields['集团名称']).toBe('本地改名')
    } finally { repository.close() }
  })
})

describe('structured SKU synchronization', () => {
  function setup() {
    const repository = createRepository(':memory:')
    const productFields = normalizeFields('products', { '产品名称': 'QA 包装' })
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec_product', fields: productFields, baseline: productFields, actorAuthUserId: 'test' })
    const fields = normalizeFields('skus', { '所属产品': [product.id], '每包装净含量': 1, '计量单位': 'kg', '包装单位': '箱' })
    const sku = repository.upsertSyncRecord({ kind: 'skus', externalId: 'rec_sku', fields, baseline: fields, actorAuthUserId: 'test' })
    const remote: ExternalRecord = { record_id: 'rec_sku', fields: { ...fields, '所属产品': ['rec_product'] } }
    const client = fakeClient({ products: [{ record_id: 'rec_product', fields: productFields }], skus: [remote] })
    vi.mocked(client.getRecord).mockImplementation(async () => structuredClone(remote))
    vi.mocked(client.updateRecord).mockImplementation(async (_kind, _id, patch) => { Object.assign(remote.fields, patch); return structuredClone(remote) })
    return { repository, fields, sku, remote, client }
  }
  it('syncs a linked SKU and repairs its actual derived name without false conflicts', async () => {
    const { repository, sku, remote, client } = setup()
    try {
      remote.fields['规格名称'] = '旧自由文本'
      const result = await createSyncService(repository, client).run('admin')
      expect(result.lastRun?.status).toBe('succeeded')
      expect(repository.listSyncConflicts()).toHaveLength(0)
      expect(remote.fields['规格名称']).toBe('1 kg/箱')
      expect(repository.getSyncRecord('skus', sku.id).syncStatus).toBe('synced')
    } finally { repository.close() }
  })
  it('does not report success if actual computed cells remain unchanged after a write', async () => {
    const { repository, sku, remote, client } = setup()
    try {
      remote.fields['规格名称'] = '旧自由文本'
      vi.mocked(client.updateRecord).mockImplementation(async () => structuredClone(remote))
      const result = await createSyncService(repository, client).run('admin')
      expect(result.lastRun?.status).toBe('failed')
      expect(repository.getSyncRecord('skus', sku.id).syncStatus).not.toBe('synced')
    } finally { repository.close() }
  })
  it('resolves simultaneous mass changes as one complete packaging fact', async () => {
    const { repository, fields, sku, remote, client } = setup()
    try {
      repository.updateRecord({ kind: 'skus', id: sku.id, expectedVersion: sku.version, actorAuthUserId: 'admin', fields: { ...fields, '每包装净含量': 2, '每包装净重': 2 } })
      Object.assign(remote.fields, { '每包装净含量': 3, '每包装净重': 3, '规格名称': '3 kg/箱' })
      await createSyncService(repository, client).run('admin')
      const conflicts = repository.listSyncConflicts()
      expect(conflicts).toHaveLength(5)
      expect(client.updateRecord).not.toHaveBeenCalled()
      repository.resolveSyncConflict(conflicts[0].id, { expectedVersion: conflicts[0].version, choice: 'external', actorAuthUserId: 'admin' })
      expect(repository.listSyncConflicts()).toHaveLength(0)
      expect(repository.getSyncRecord('skus', sku.id).fields).toMatchObject({ '每包装净含量': 3, '每包装净重': 3, '规格名称': '3 kg/箱' })
    } finally { repository.close() }
  })
})
