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
    getRecord: vi.fn(async () => externalGroup('旧名')),
    createRecord: vi.fn(async () => externalGroup('新建')),
    updateRecord: vi.fn(async () => externalGroup('旧名')),
    uploadAttachment: vi.fn(),
    downloadAttachment: vi.fn(),
  } as unknown as FeishuClient
  return client
}

describe('Folio sync safety', () => {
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
