import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { backup, DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { HttpError } from './httpError.js'
import { createRepository, type Repository } from './repository.js'

describe('Folio SQLite repository', () => {
  let directory = ''; let database = ''; let repository: Repository
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'folio-repository-')); database = join(directory, 'folio.sqlite'); repository = createRepository(database) })
  afterEach(async () => { repository.close(); await rm(directory, { recursive: true, force: true }) })
  const group = (name = '合成集团') => ({ '集团名称': name, '集团类型': null, '简称': null, '资料状态': null })

  it('兼容旧状态且归档恢复不改变身份和历史引用', () => {
    const record = repository.createRecord({ kind: 'groups', fields: { 集团名称: '兼容资料', 资料状态: '使用中' }, actorAuthUserId: 'admin' })
    expect(record.fields['资料状态']).toBe('正常')
    const archived = repository.updateRecord({ kind: 'groups', id: record.id, expectedVersion: record.version, fields: { ...record.fields, 资料状态: '停用' }, actorAuthUserId: 'admin', confirmDeactivate: true })
    expect(archived).toMatchObject({ id: record.id, availability: 'archived', fields: { 资料状态: '归档' } })
    const restored = repository.updateRecord({ kind: 'groups', id: record.id, expectedVersion: archived.version, fields: { ...archived.fields, 资料状态: '正常' }, actorAuthUserId: 'admin' })
    expect(restored).toMatchObject({ id: record.id, availability: 'available' })
    expect(repository.listRecordRevisions('groups', record.id)).toHaveLength(3)
    const legacy = new DatabaseSync(database)
    legacy.prepare('update folio_records set fields_json=? where id=?').run(JSON.stringify({ 集团名称: '旧停用资料', 资料状态: '停用' }), record.id)
    legacy.close()
    expect(repository.getRecord('groups', record.id)).toMatchObject({ availability: 'archived', fields: { 资料状态: '归档' } })
  })
  it('persists independently after reopening the SQLite file', () => {
    const created = repository.createRecord({ kind: 'groups', fields: group(), actorAuthUserId: 'admin' }); repository.close(); repository = createRepository(database)
    expect(repository.getRecord('groups', created.id)).toMatchObject({ id: created.id, fields: group(), syncStatus: 'pending' })
  })
  it('adds contact tables to an existing v3 database without rewriting records or contact revisions on restart', () => {
    const fields = { 全名: '既有主体', 简称: null, 主体用途: ['我方主体'], 所属集团: [], 税号: null, 登记地址: null, 营业执照: [], 其他资质: [], 资料状态: '正常' }
    const entity = repository.createRecord({ kind: 'entities', fields, actorAuthUserId: 'admin' })
    repository.close()
    const beforeContactMigration = new DatabaseSync(database)
    beforeContactMigration.exec('drop table folio_contact_revisions; drop table folio_contacts;')
    beforeContactMigration.close()

    repository = createRepository(database)
    expect(repository.getRecord('entities', entity.id)).toEqual(entity)
    const contact = repository.createContact({ entityId: entity.id, name: '既有联系人', phone: '13800000000', status: '正常', actorAuthUserId: 'editor', actorDisplayName: '编辑者' })
    repository.close()

    repository = createRepository(database)
    expect(repository.getRecord('entities', entity.id)).toEqual(entity)
    expect(repository.getContact(contact.id)).toEqual(contact)
    expect(repository.listContactRevisions(contact.id)).toEqual([expect.objectContaining({ contact, actorAuthUserId: 'editor', actorDisplayName: '编辑者' })])
  })
  it('restores old and new contact backups without rewriting earlier revisions', async () => {
    const entity = repository.createRecord({ kind: 'entities', fields: { 全名: '备份验收主体', 所属集团: [], 主体用途: ['我方主体'], 资料状态: '正常' }, actorAuthUserId: 'admin' })
    const input = { entityId: entity.id, name: '旧联系人', phone: '00000000', status: '正常' as const, actorAuthUserId: 'editor', actorDisplayName: null }
    const legacy = repository.createContact(input)
    const db = new DatabaseSync(database)
    const oldBackup = join(directory, 'old.sqlite')
    try {
      db.exec('alter table folio_contacts drop column role_phones_json')
      await backup(db, oldBackup)
    } finally { db.close() }
    const restored = createRepository(oldBackup)
    try {
      expect(restored.getContact(legacy.id)).toEqual(legacy)
      const rolePhones = [{ role: '销售', phone: '00000001' }, { role: '质量', phone: '00000002' }]
      const updated = restored.updateContact(legacy.id, legacy.version, { ...input, rolePhones })
      const newBackup = join(directory, 'new.sqlite')
      const restoredDb = new DatabaseSync(oldBackup)
      try { await backup(restoredDb, newBackup) } finally { restoredDb.close() }
      const reopened = createRepository(newBackup)
      try {
        expect(reopened.getContact(legacy.id)).toEqual({ ...updated, rolePhones })
        expect(reopened.listContactRevisions(legacy.id).map(row => row.contact)).toEqual([updated, legacy])
      } finally { reopened.close() }
    } finally { restored.close() }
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
  it('keeps field-level local and verified Feishu history without guessing identities', () => {
    const created = repository.createRecord({ kind: 'groups', fields: group(), actorAuthUserId: 'folio-editor', actorDisplayName: 'Folio 编辑者' })
    const updated = repository.updateRecord({ kind: 'groups', id: created.id, fields: group('本地改名'), expectedVersion: created.version, actorAuthUserId: 'folio-editor', actorDisplayName: 'Folio 编辑者' })
    repository.recordExternalChangeEvidence({ kind: 'groups', externalId: 'rec-event-later-bound', eventId: 'evt-edit-1', actionIndex: 0, action: 'record_edited', operator: { openId: 'ou-feishu-editor' }, actorName: null, occurredAt: '2026-09-20T01:00:00.000Z', beforeFields: { 集团名称: '飞书旧名' }, afterFields: { 集团名称: '飞书新名' } })
    repository.upsertSyncRecord({ kind: 'groups', id: updated.id, externalId: 'rec-event-later-bound', fields: updated.fields, baseline: updated.fields, expectedVersion: updated.version, actorAuthUserId: 'system:feishu' })
    repository.recordExternalChangeEvidence({ kind: 'groups', externalId: 'rec-event-later-bound', eventId: 'evt-edit-1', actionIndex: 0, action: 'record_edited', operator: { openId: 'ou-feishu-editor' }, actorName: null, occurredAt: '2026-09-20T01:00:00.000Z', beforeFields: { 集团名称: '飞书旧名' }, afterFields: { 集团名称: '飞书新名' } })
    const changes = repository.listRecordChanges('groups', created.id)
    expect(changes.find((change) => change.evidence.kind === 'local' && change.action === 'updated')).toMatchObject({ actor: { authUserId: 'folio-editor', displayName: 'Folio 编辑者' }, fieldChanges: [{ field: '集团名称', before: '合成集团', after: '本地改名', beforeKnown: true, afterKnown: true }] })
    expect(changes.filter((change) => change.evidence.eventId === 'evt-edit-1')).toHaveLength(1)
    const event = changes.find((change) => change.evidence.eventId === 'evt-edit-1')!
    expect(event.version).toBeUndefined()
    expect(event).toMatchObject({ origin: { system: 'feishu' }, actor: { externalUserId: { openId: 'ou-feishu-editor' }, displayName: null }, occurredAt: '2026-09-20T01:00:00.000Z', fieldChanges: [{ field: '集团名称', before: '飞书旧名', after: '飞书新名', beforeKnown: true, afterKnown: true }], evidence: { kind: 'event', exactFieldEvidence: true } })
    expect(changes.some((change) => change.evidence.kind === 'snapshot' && change.actor.authUserId === undefined && change.actor.displayName === null)).toBe(true)
  })
  it('keeps a signed event as evidence when it may be a Folio write-back echo', () => {
    const fields = { 集团名称: '写回前', 集团类型: null, 简称: null, 资料状态: '正常' }
    const record = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-write-echo', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
    repository.recordFeishuWriteReceipt({ kind: 'groups', externalId: 'rec-write-echo', fields: { 集团名称: '写回后' } })
    repository.recordExternalChangeEvidence({ kind: 'groups', externalId: 'rec-write-echo', eventId: 'evt-possible-echo', actionIndex: 0, action: 'record_edited', operator: { openId: 'ou-operator' }, actorName: '飞书用户', occurredAt: null, beforeFields: { 集团名称: '写回前' }, afterFields: { 集团名称: '写回后' } })
    const event = repository.listRecordChanges('groups', record.id).find((change) => change.evidence.eventId === 'evt-possible-echo')!
    expect(event.version).toBeUndefined()
    expect(event.actor).toMatchObject({ externalUserId: { openId: 'ou-operator' }, displayName: '飞书用户' })
    expect(event.evidence.note).toContain('不能证明为独立人工编辑')
  })
  it.each(['event-first', 'poll-first'] as const)('shows one transition when exact Feishu evidence and a polling snapshot arrive %s', (order) => {
    const oldFields = { 集团名称: '同步前', 集团类型: null, 简称: null, 资料状态: '正常' }
    const newFields = { ...oldFields, 集团名称: '同步后' }
    const record = repository.upsertSyncRecord({ kind: 'groups', externalId: `rec-${order}`, fields: oldFields, baseline: oldFields, actorAuthUserId: 'system:feishu' })
    const event = () => repository.recordExternalChangeEvidence({ kind: 'groups', externalId: `rec-${order}`, eventId: `evt-${order}`, actionIndex: 0, action: 'record_edited', operator: { openId: 'ou-editor' }, actorName: '飞书编辑者', occurredAt: '2026-09-20T01:00:00.000Z', detectedAt: '2026-09-20T02:00:00.000Z', beforeFields: { 集团名称: '同步前' }, afterFields: { 集团名称: '同步后' } })
    const poll = () => repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: `rec-${order}`, fields: newFields, baseline: newFields, expectedVersion: repository.getSyncRecord('groups', record.id).version, actorAuthUserId: 'system:feishu', history: { detectedAt: '2026-09-20T01:01:00.000Z', beforeFields: oldFields, afterFields: newFields } })
    if (order === 'event-first') { event(); poll() } else { poll(); event() }
    const visible = repository.listRecordChanges('groups', record.id).filter((change) => change.fieldChanges.some((field) => field.field === '集团名称' && field.before === '同步前' && field.after === '同步后'))
    expect(visible).toHaveLength(1)
    expect(visible[0]!.version).toBeUndefined()
    expect(visible[0]).toMatchObject({ evidence: { kind: 'event', exactFieldEvidence: true } })
  })
  it('pairs only the first observed A→B transition to its occurred event', () => {
    const a = { 集团名称: 'A', 集团类型: null, 简称: null, 资料状态: '正常' }
    const b = { ...a, 集团名称: 'B' }
    const record = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-repeated-a-b', fields: a, baseline: a, actorAuthUserId: 'system:feishu' })
    repository.recordExternalChangeEvidence({ kind: 'groups', externalId: 'rec-repeated-a-b', eventId: 'evt-first-a-b', actionIndex: 0, action: 'record_edited', operator: null, actorName: null, occurredAt: '2026-09-20T01:00:00.000Z', detectedAt: '2026-09-20T03:00:00.000Z', beforeFields: { 集团名称: 'A' }, afterFields: { 集团名称: 'B' } })
    const poll = (fields: typeof a, beforeFields: typeof a, detectedAt: string) => repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: 'rec-repeated-a-b', fields, baseline: fields, expectedVersion: repository.getSyncRecord('groups', record.id).version, actorAuthUserId: 'system:feishu', history: { detectedAt, beforeFields, afterFields: fields } })
    poll(b, a, '2026-09-20T01:01:00.000Z')
    poll(a, b, '2026-09-20T01:02:00.000Z')
    poll(b, a, '2026-09-20T01:03:00.000Z')
    const visible = repository.listRecordChanges('groups', record.id)
    const transitions = visible.flatMap((change) => change.fieldChanges.filter((field) => field.field === '集团名称').map((field) => `${field.before}->${field.after}`))
    expect(transitions.filter((transition) => transition === 'A->B')).toHaveLength(2)
    expect(transitions.filter((transition) => transition === 'B->A')).toHaveLength(1)
    expect(visible.filter((change) => change.evidence.kind === 'snapshot' && change.fieldChanges.some((field) => field.before === 'A' && field.after === 'B'))).toHaveLength(1)
  })
  it('keeps both polling snapshots when an event has no occurrence time and the exact transition is ambiguous', () => {
    const a = { 集团名称: 'A', 集团类型: null, 简称: null, 资料状态: '正常' }
    const b = { ...a, 集团名称: 'B' }
    const record = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-ambiguous-a-b', fields: a, baseline: a, actorAuthUserId: 'system:feishu' })
    repository.recordExternalChangeEvidence({ kind: 'groups', externalId: 'rec-ambiguous-a-b', eventId: 'evt-unknown-time', actionIndex: 0, action: 'record_edited', operator: null, actorName: null, occurredAt: null, detectedAt: '2026-09-20T01:02:00.000Z', beforeFields: { 集团名称: 'A' }, afterFields: { 集团名称: 'B' } })
    const poll = (fields: typeof a, beforeFields: typeof a, detectedAt: string) => repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: 'rec-ambiguous-a-b', fields, baseline: fields, expectedVersion: repository.getSyncRecord('groups', record.id).version, actorAuthUserId: 'system:feishu', history: { detectedAt, beforeFields, afterFields: fields } })
    poll(b, a, '2026-09-20T01:01:00.000Z')
    poll(a, b, '2026-09-20T01:03:00.000Z')
    poll(b, a, '2026-09-20T01:04:00.000Z')
    const visible = repository.listRecordChanges('groups', record.id)
    expect(visible.filter((change) => change.evidence.kind === 'snapshot' && change.fieldChanges.some((field) => field.before === 'A' && field.after === 'B'))).toHaveLength(2)
  })
  it('does not infer a shared edit from a single nearby snapshot when the event has no occurrence time', () => {
    const before = { 集团名称: '同步前', 集团类型: null, 简称: null, 资料状态: '正常' }
    const after = { ...before, 集团名称: '同步后' }
    const record = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-no-event-time', fields: before, baseline: before, actorAuthUserId: 'system:feishu' })
    repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: 'rec-no-event-time', fields: after, baseline: after, expectedVersion: record.version, actorAuthUserId: 'system:feishu', history: { detectedAt: '2026-09-20T01:01:00.000Z', beforeFields: before, afterFields: after } })
    repository.recordExternalChangeEvidence({ kind: 'groups', externalId: 'rec-no-event-time', eventId: 'evt-no-event-time', actionIndex: 0, action: 'record_edited', operator: null, actorName: null, occurredAt: null, detectedAt: '2026-09-20T01:01:30.000Z', beforeFields: { 集团名称: '同步前' }, afterFields: { 集团名称: '同步后' } })
    const visible = repository.listRecordChanges('groups', record.id).filter((change) => change.fieldChanges.some((field) => field.before === '同步前' && field.after === '同步后'))
    expect(visible).toHaveLength(2)
    expect(visible.map((change) => change.evidence.kind).sort()).toEqual(['event', 'snapshot'])
  })
  it('keeps two different signed transitions on the same field', () => {
    const first = { 集团名称: 'A', 集团类型: null, 简称: null, 资料状态: '正常' }
    const second = { ...first, 集团名称: 'B' }; const third = { ...first, 集团名称: 'C' }
    const record = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-two-events', fields: first, baseline: first, actorAuthUserId: 'system:feishu' })
    repository.recordExternalChangeEvidence({ kind: 'groups', externalId: 'rec-two-events', eventId: 'evt-a-b', actionIndex: 0, action: 'record_edited', operator: null, actorName: null, occurredAt: '2026-09-20T01:00:00.000Z', detectedAt: '2026-09-20T01:02:00.000Z', beforeFields: { 集团名称: 'A' }, afterFields: { 集团名称: 'B' } })
    repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: 'rec-two-events', fields: second, baseline: second, expectedVersion: record.version, actorAuthUserId: 'system:feishu', history: { detectedAt: '2026-09-20T01:01:00.000Z', beforeFields: first, afterFields: second } })
    repository.recordExternalChangeEvidence({ kind: 'groups', externalId: 'rec-two-events', eventId: 'evt-b-c', actionIndex: 0, action: 'record_edited', operator: null, actorName: null, occurredAt: '2026-09-20T02:00:00.000Z', detectedAt: '2026-09-20T02:02:00.000Z', beforeFields: { 集团名称: 'B' }, afterFields: { 集团名称: 'C' } })
    repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: 'rec-two-events', fields: third, baseline: third, expectedVersion: repository.getSyncRecord('groups', record.id).version, actorAuthUserId: 'system:feishu', history: { detectedAt: '2026-09-20T02:01:00.000Z', beforeFields: second, afterFields: third } })
    const transitions = repository.listRecordChanges('groups', record.id).flatMap((change) => change.fieldChanges.filter((field) => field.field === '集团名称').map((field) => `${field.before}->${field.after}`))
    expect(transitions).toEqual(expect.arrayContaining(['A->B', 'B->C']))
    expect(transitions.filter((transition) => transition === 'A->B' || transition === 'B->C')).toHaveLength(2)
  })
  it('filters global history with a stable cursor without changing single-record evidence', () => {
    const first = repository.createRecord({ kind: 'groups', fields: group('全局历史甲'), actorAuthUserId: 'editor-a', actorDisplayName: '甲' })
    repository.updateRecord({ kind: 'groups', id: first.id, fields: group('全局历史甲更新'), expectedVersion: first.version, actorAuthUserId: 'editor-a', actorDisplayName: '甲' })
    repository.createRecord({ kind: 'groups', fields: group('全局历史乙'), actorAuthUserId: 'editor-b', actorDisplayName: '乙' })
    const page = repository.listHistory({ q: '全局历史', actor: '甲', source: 'folio', limit: 1 })
    expect(page.changes).toHaveLength(1)
    expect(page.changes[0]!.actor.displayName).toBe('甲')
    expect(page.nextCursor).toEqual(expect.any(String))
    const next = repository.listHistory({ q: '全局历史', actor: '甲', source: 'folio', limit: 1, cursor: page.nextCursor })
    expect(next.changes).toHaveLength(1)
    expect(next.changes[0]!.id).not.toBe(page.changes[0]!.id)
  })
  it('persists Feishu conflict task ownership, per-user reads, and closes only after conflict resolution', () => {
    const record = repository.createRecord({ kind: 'groups', fields: group('待处理集团'), actorAuthUserId: 'creator' })
    const conflict = repository.createSyncConflict({ recordId: record.id, fieldName: '集团名称', localValue: '待处理集团', externalValue: '飞书集团', baselineValue: '原集团', expectedRecordVersion: record.version })
    const initial = repository.listTasks({ authUserId: 'reader-a', includeProjection: false })
    expect(initial.counts).toEqual({ pending: 1, unread: 1 })
    const task = initial.tasks[0]!
    expect(task).toMatchObject({ type: 'feishu_conflict', status: 'unassigned', underlying: { conflictId: conflict.id, conflictVersion: conflict.version, fieldName: '集团名称', localValue: '待处理集团', externalValue: '飞书集团', baselineValue: '原集团' } })
    repository.markTaskRead(task.id, 'reader-a', task.version)
    expect(repository.listTasks({ authUserId: 'reader-a', includeProjection: false }).counts).toEqual({ pending: 1, unread: 0 })
    const assigned = repository.assignTask({ id: task.id, expectedVersion: task.version, assignee: { id: 'editor-b', displayName: '乙' }, actor: { authUserId: 'editor-a', displayName: '甲' }, note: '请核对飞书值' })
    expect(() => repository.markTaskRead(task.id, 'reader-a', task.version)).toThrow('待处理事项已变化')
    expect(repository.listTasks({ authUserId: 'reader-a', includeProjection: false }).counts).toEqual({ pending: 1, unread: 1 })
    const transferred = repository.transferTask({ id: task.id, expectedVersion: assigned.version, assignee: { id: 'editor-c', displayName: '丙' }, actor: { authUserId: 'editor-b', displayName: '乙' }, note: '转交处理' })
    expect(transferred.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'assigned', note: '请核对飞书值', details: { fromAssignee: null, toAssignee: { id: 'editor-b', displayName: '乙' } } }),
      expect.objectContaining({ action: 'transferred', note: '转交处理', details: { fromAssignee: { id: 'editor-b', displayName: '乙' }, toAssignee: { id: 'editor-c', displayName: '丙' } } }),
    ]))
    expect(repository.listTasks({ authUserId: 'reader-a', includeProjection: false }).counts).toEqual({ pending: 1, unread: 1 })
    repository.resolveSyncConflict(conflict.id, { expectedVersion: conflict.version, choice: 'external', actorAuthUserId: 'editor-c', actorDisplayName: '丙' })
    const resolved = repository.getTask(task.id, 'reader-a')
    expect(resolved.status).toBe('resolved')
    expect(resolved.underlying).toMatchObject({ localValue: '待处理集团', externalValue: '飞书集团', baselineValue: '原集团' })
    expect(resolved.events.at(-1)).toMatchObject({ action: 'resolved', actor: { authUserId: 'editor-c' }, details: { choice: 'external' } })
  })
  it('reopens a resolved projection task when the same source conflict recurs', () => {
    const record = repository.createRecord({ kind: 'groups', fields: group('重复投影事项'), actorAuthUserId: 'admin' })
    const conflict = { sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'customer-1', fieldName: 'name', version: 1, baselineVersion: 1, recordId: record.id, recordKind: 'groups' as const, recordVersion: record.version, reason: '来源资料已变化', createdAt: '2026-09-20T01:00:00.000Z' }
    repository.reconcileProjectionTasks([conflict])
    const first = repository.listTasks({ authUserId: 'admin', includeProjection: true }).tasks[0]!
    const assigned = repository.assignTask({ id: first.id, expectedVersion: first.version, assignee: { id: 'editor-b', displayName: '乙' }, actor: { authUserId: 'editor-a', displayName: '甲' }, note: '请核对来源' })
    const transferred = repository.transferTask({ id: first.id, expectedVersion: assigned.version, assignee: { id: 'editor-c', displayName: '丙' }, actor: { authUserId: 'editor-b', displayName: '乙' }, note: '请丙处理' })
    repository.markTaskRead(first.id, 'admin', transferred.version)
    repository.reconcileProjectionTasks([])
    const closed = repository.getTask(first.id, 'admin')
    expect(closed.status).toBe('resolved')
    expect(closed.events.at(-1)).toMatchObject({ action: 'resolved', actor: { authUserId: 'system:folio' } })
    repository.reconcileProjectionTasks([{ ...conflict, version: 2, baselineVersion: 2 }])
    const reopened = repository.getTask(first.id, 'admin')
    expect(reopened).toMatchObject({ id: first.id, status: 'unassigned', assignee: null, resolvedAt: null, readAt: null })
    expect(reopened.events.filter((event) => event.action === 'created')).toHaveLength(2)
    expect(reopened.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'assigned', details: { fromAssignee: null, toAssignee: { id: 'editor-b', displayName: '乙' } } }),
      expect.objectContaining({ action: 'transferred', details: { fromAssignee: { id: 'editor-b', displayName: '乙' }, toAssignee: { id: 'editor-c', displayName: '丙' } } }),
    ]))
    void transferred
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
    const productFields = { 产品名称: '已删除产品', 品牌: null, 资料状态: '正常' }
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-product', fields: productFields, baseline: productFields, actorAuthUserId: 'system:feishu' })
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: '正常' } })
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
    const fields = { 产品名称: '待恢复产品', 品牌: null, 资料状态: '正常' }
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-deleted', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
    repository.registerSourceMapping({ kind: 'products', sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'fd-product', recordId: product.id, externalId: 'rec-deleted' })
    repository.registerSourceMapping({ kind: 'products', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'stoka-product', recordId: product.id, externalId: 'rec-deleted' })
    const initial = repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-deleted' })
    expect(repository.getRecord('products', product.id).availability).toBe('available')
    expect(repository.listDeletionNotices('reader', 'folio')).toEqual([])
    const enriched = repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-deleted', eventId: 'evt-delete-evidence', actionIndex: 2, operator: { openId: 'ou-deleter', userId: 'user-deleter' }, actorName: '飞书操作者', occurredAt: '2026-09-14T12:00:00.000Z', beforeFields: { 备注: '保留原值' } })
    expect(enriched).toMatchObject({ id: initial.id, actorName: '飞书操作者', occurredAt: '2026-09-14T12:00:00.000Z' })
    const confirmed = repository.confirmExternalDeletionEvidence(initial.id)
    expect(repository.confirmExternalDeletionEvidence(initial.id)).toMatchObject({ id: initial.id })
    expect(repository.getRecord('products', product.id)).toMatchObject({ availability: 'archived', syncStatus: 'missing' })
    expect(repository.listRecordChanges('products', product.id).find((change) => change.action === 'deleted')).toMatchObject({ origin: { system: 'feishu' }, actor: { displayName: '飞书操作者', externalUserId: { openId: 'ou-deleter', userId: 'user-deleter' } }, occurredAt: '2026-09-14T12:00:00.000Z', evidence: { kind: 'event', eventId: 'evt-delete-evidence', actionIndex: 2, exactFieldEvidence: false } })
    expect(repository.listDeletionNotices('reader', 'formdesk')).toEqual([expect.objectContaining({ id: initial.id, status: 'deleted', actorName: '飞书操作者' })])
    repository.ackDeletionNotice(initial.id, 'reader', 'formdesk')
    expect(repository.listDeletionNotices('reader', 'stoka')[0]).toMatchObject({ id: initial.id, readAt: expect.any(String) })
    expect(() => repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: '正常' } })).toThrow('关联目标已不可用')
    expect(confirmed.affectedApps).toEqual(expect.arrayContaining(['folio', 'formdesk', 'stoka']))
  })
  it('enriches an already confirmed polling deletion with one verified event without inventing a second deletion', () => {
    const fields = { 产品名称: '迟到删除证据产品', 品牌: null, 资料状态: '正常' }
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-late-delete', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
    const polling = repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-late-delete', detectedAt: '2026-09-20T01:00:00.000Z' })
    repository.confirmExternalDeletionEvidence(polling.id)
    repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-late-delete', eventId: 'evt-late-delete', actionIndex: 3, operator: { openId: 'ou-late', unionId: 'on-late' }, actorName: '迟到操作者', occurredAt: '2026-09-20T00:58:00.000Z' })
    const deleted = repository.listRecordChanges('products', product.id).filter((change) => change.action === 'deleted')
    expect(deleted).toHaveLength(1)
    expect(deleted[0]).toMatchObject({ actor: { displayName: '迟到操作者', externalUserId: { openId: 'ou-late', unionId: 'on-late' } }, occurredAt: '2026-09-20T00:58:00.000Z', evidence: { kind: 'event', eventId: 'evt-late-delete', actionIndex: 3 } })
    repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-late-delete', eventId: 'evt-other-delete', actionIndex: 1, operator: { openId: 'ou-other' }, actorName: '不应混入', occurredAt: '2026-09-20T00:57:00.000Z' })
    const afterConflictingCallback = repository.listRecordChanges('products', product.id).filter((change) => change.action === 'deleted')
    expect(afterConflictingCallback).toHaveLength(1)
    expect(afterConflictingCallback[0]).toMatchObject({ actor: { displayName: '迟到操作者', externalUserId: { openId: 'ou-late', unionId: 'on-late' } }, evidence: { eventId: 'evt-late-delete', actionIndex: 3 } })
  })
  it('records dependent SKU archival and recovery as explicit system history', () => {
    const productFields = { 产品名称: '关联规格删除产品', 品牌: null, 资料状态: '正常' }
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-parent-delete', fields: productFields, baseline: productFields, actorAuthUserId: 'system:feishu' })
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: '正常' } })
    const event = repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-parent-delete' })
    const deleted = repository.confirmExternalDeletionEvidence(event.id)
    const archivedSku = repository.getSyncRecord('skus', sku.id)
    expect(repository.listRecordChanges('skus', sku.id).find((change) => change.action === 'deleted')).toMatchObject({ origin: { system: 'system' }, fieldChanges: [expect.objectContaining({ field: '可用状态', before: '正常', after: '已归档', beforeKnown: true, afterKnown: true })], evidence: { kind: 'resolution', exactFieldEvidence: true } })
    repository.beginDeletionRestore(event.id, deleted.version, { authUserId: 'admin', displayName: '管理员' })
    repository.restoreDependentRecord({ deletionId: event.id, recordId: sku.id, expectedRecordVersion: archivedSku.version, actorAuthUserId: 'admin', actorDisplayName: '管理员' })
    expect(repository.listRecordChanges('skus', sku.id).find((change) => change.action === 'restored')).toMatchObject({ origin: { system: 'system' }, actor: { authUserId: 'admin', displayName: '管理员' }, fieldChanges: [expect.objectContaining({ field: '可用状态', before: '已归档', after: '正常', beforeKnown: true, afterKnown: true })], evidence: { kind: 'resolution', exactFieldEvidence: true } })
  })
  it('does not register or revive a SKU that was archived before its parent deletion', () => {
    const productFields = { 产品名称: '已有归档规格产品', 品牌: null, 资料状态: '正常' }
    const product = repository.upsertSyncRecord({ kind: 'products', externalId: 'rec-prearchived-parent', fields: productFields, baseline: productFields, actorAuthUserId: 'system:feishu' })
    const sku = repository.createRecord({ kind: 'skus', actorAuthUserId: 'admin', fields: { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱', 每包装净重: 1, 净重单位: 'kg', 资料状态: '正常' } })
    const missingSku = repository.markSyncStatus(sku.id, { status: 'missing', expectedVersion: sku.version })
    const preArchivedSku = repository.archiveMissingRecord({ id: sku.id, expectedVersion: missingSku.version, actorAuthUserId: 'admin' })
    const event = repository.recordExternalDeletionEvidence({ recordId: product.id, externalId: 'rec-prearchived-parent' })
    const deleted = repository.confirmExternalDeletionEvidence(event.id)
    expect(repository.getSyncRecord('skus', sku.id)).toMatchObject({ availability: 'archived', version: preArchivedSku.version })
    expect(repository.listRecordChanges('skus', sku.id).filter((change) => change.action === 'deleted')).toEqual([])
    repository.beginDeletionRestore(event.id, deleted.version, { authUserId: 'admin', displayName: '管理员' })
    expect(() => repository.restoreDependentRecord({ deletionId: event.id, recordId: sku.id, expectedRecordVersion: preArchivedSku.version, actorAuthUserId: 'admin', actorDisplayName: '管理员' })).toThrow('恢复关联已变化')
    expect(repository.getSyncRecord('skus', sku.id).availability).toBe('archived')
  })
  it('turns an interrupted restoring event into a retryable failure after restart', () => {
    const fields = { 产品名称: '重启恢复产品', 品牌: null, 资料状态: '正常' }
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
  it('filters audit dates by instant across the Beijing midnight boundary', () => {
    const created = repository.upsertSyncRecord({kind:'groups',externalId:'qa-time-group',fields:group(),actorAuthUserId:'system:feishu'})
    repository.recordExternalChangeEvidence({kind:'groups',externalId:'qa-time-group',eventId:'qa-time-event',actionIndex:0,action:'record_edited',operator:null,occurredAt:'2026-09-19T20:00:00.000Z',detectedAt:'2026-09-19T20:00:00.000Z',beforeFields:{集团名称:'旧'},afterFields:{集团名称:'新'}})
    expect(repository.listHistory({recordId:created.id,from:'2026-09-20T00:00:00+08:00',to:'2026-09-20T23:59:59+08:00'}).changes.some(item=>item.evidence.eventId==='qa-time-event')).toBe(true)
    expect(repository.listHistory({recordId:created.id,from:'2026-09-20T00:00:00+08:00',to:'2026-09-19T21:00:00Z'}).changes.some(item=>item.evidence.eventId==='qa-time-event')).toBe(true)
  })
  it('keeps synchronization versions available without reporting a fabricated field edit', () => {
    const created = repository.createRecord({kind:'groups',fields:group(),actorAuthUserId:'qa'})
    const changed = repository.markSyncStatus(created.id,{status:'error',expectedVersion:created.version})
    expect(repository.listRecordRevisions('groups',created.id).map(item=>item.version)).toContain(changed.version)
    expect(repository.listRecordChanges('groups',created.id).map(item=>item.version)).not.toContain(changed.version)
    expect(repository.listRecordChanges('groups',created.id)).toHaveLength(1)
  })

})
