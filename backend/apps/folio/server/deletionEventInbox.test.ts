import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { createRepository } from './repository.js'
import { createDeletionEventInbox } from './deletionEventInbox.js'
import type { FeishuClient, FeishuConfig } from './feishuClient.js'
import type { VerifiedFeishuDeletion } from './feishuDeletionEvents.js'

const deletion: VerifiedFeishuDeletion = { eventId: 'event-123', actionIndex: 0, appToken: 'synthetic-base', kind: 'products', tableId: 'tbl-synthetic', recordId: 'rec-synthetic', operator: { openId: 'ou-synthetic' }, updateTime: 1_789_365_600, beforeValue: [] }
const config = { appId: 'cli-synthetic', appSecret: 'synthetic', appToken: 'synthetic-base', tables: {} } as FeishuConfig

describe('durable deletion evidence inbox', () => {
  it('survives restart, deduplicates events and preserves source identity without archiving on delivery', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-event-inbox-'))
    const path = join(directory, 'folio.sqlite')
    const repository = createRepository(path)
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: deletion.recordId, fields: { 产品名称: 'QA 删除证据产品', 品牌: null, 资料状态: '使用中' }, actorAuthUserId: 'qa' })
    const resolveUserName = vi.fn(async () => ({ openId: 'ou-synthetic', name: '合成删除人' }))
    const client = { resolveUserName } as unknown as FeishuClient
    let inbox = createDeletionEventInbox(path, repository, client, config)
    try {
      inbox.enqueue(deletion); inbox.enqueue(deletion)
      await inbox.close()
      inbox = createDeletionEventInbox(path, repository, client, config)
      await inbox.process(); await inbox.process()
      expect(resolveUserName).toHaveBeenCalledTimes(1)
      expect(repository.getRecord('products', product.id).availability).toBe('available')
      const db = new DatabaseSync(path, { readOnly: true })
      try {
        const rows = db.prepare('select payload_json,processed_at from folio_feishu_deletion_inbox').all()
        expect(rows).toHaveLength(1)
        expect(JSON.parse(String(rows[0].payload_json)).operator.openId).toBe('ou-synthetic')
        expect(rows[0].processed_at).toBeTruthy()
        expect(db.prepare('select actor_name,actor_open_id,event_id,action_index,occurred_at from folio_deletion_events').get()).toMatchObject({ actor_name: '合成删除人', actor_open_id: 'ou-synthetic', event_id: deletion.eventId, action_index: deletion.actionIndex, occurred_at: new Date(deletion.updateTime! * 1000).toISOString() })
      } finally { db.close() }
    } finally { await inbox.close(); repository.close(); rmSync(directory, { recursive: true }) }
  })
  it('keeps verified operator identity when optional name lookup fails', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-event-inbox-'))
    const path = join(directory, 'folio.sqlite')
    const repository = createRepository(path)
    const client = { resolveUserName: vi.fn(async () => { throw new Error('directory unavailable') }) } as unknown as FeishuClient
    const inbox = createDeletionEventInbox(path, repository, client, config)
    try {
      const product = repository.upsertSyncRecord({ kind: 'products', externalId: deletion.recordId, fields: { 产品名称: 'QA 身份保留产品', 品牌: null, 资料状态: '使用中' }, actorAuthUserId: 'qa' })
      inbox.enqueue(deletion); await inbox.process()
      const db = new DatabaseSync(path, { readOnly: true })
      try { expect(db.prepare('select actor_name,actor_open_id,event_id,action_index from folio_deletion_events').get()).toMatchObject({ actor_name: null, actor_open_id: 'ou-synthetic', event_id: deletion.eventId, action_index: deletion.actionIndex }) } finally { db.close() }
      expect(repository.getRecord('products', product.id).availability).toBe('available')
    } finally { await inbox.close(); repository.close(); rmSync(directory, { recursive: true }) }
  })
  it('does not attach an unknown external deletion to an unrelated record', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-event-inbox-'))
    const path = join(directory, 'folio.sqlite')
    const repository = createRepository(path)
    const resolveUserName = vi.fn()
    const inbox = createDeletionEventInbox(path, repository, { resolveUserName } as unknown as FeishuClient, config)
    try {
      repository.createRecord({ kind: 'products', fields: { 产品名称: 'QA 同名资料', 品牌: null, 资料状态: '使用中' }, actorAuthUserId: 'qa' })
      inbox.enqueue(deletion); await inbox.process()
      expect(resolveUserName).not.toHaveBeenCalled()
      expect(repository.listDeletionNotices('qa', 'folio')).toEqual([])
    } finally { await inbox.close(); repository.close(); rmSync(directory, { recursive: true }) }
  })
})
