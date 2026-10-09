import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRepository, type Repository } from './repository.js'
import { FOLIO_KINDS } from './feishuClient.js'
import type { FeishuReadSnapshot } from './feishuSnapshot.js'
import type { ReadModelPublishContext, ReadModelStore } from './readModelStore.js'

const snapshot = (): FeishuReadSnapshot => ({ status: 'unpublished', tables: Object.fromEntries(FOLIO_KINDS.map((kind) => [kind, { fields: [], records: [] }])) as unknown as FeishuReadSnapshot['tables'] })
const fields = (name = '合成集团') => ({ 集团名称: name, 集团类型: null, 简称: null, 资料状态: null })

describe('isolated Folio read-model publication storage', () => {
  let directory: string; let path: string; let repository: Repository; let store: ReadModelStore
  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'folio-read-model-')); path = join(directory, 'test.sqlite'); repository = createRepository(path, { readModel: 'isolated' }); store = repository.readModel! })
  afterEach(() => { repository.close(); vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }) })
  const create = () => repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec_synthetic', fields: fields(), baseline: fields(), actorAuthUserId: 'test' })
  const ready = () => { const raw = snapshot(); const batch = store.stage(raw); return store.setSnapshot(batch.id, raw) }

  it('does not initialize tables or expose capabilities without explicit opt-in', () => {
    const ordinaryPath = join(directory, 'ordinary.sqlite'); const ordinary = createRepository(ordinaryPath)
    try {
      expect(ordinary.readModel).toBeUndefined()
      const db = new DatabaseSync(ordinaryPath)
      try { expect(db.prepare("select name from sqlite_master where name like 'folio_read_model_%'").all()).toEqual([]) } finally { db.close() }
    } finally { ordinary.close() }
  })

  it.each(['production', 'staging'])('rejects isolated mode before opening a DB under %s', (mode) => {
    vi.stubEnv('NODE_ENV', mode)
    expect(() => createRepository(join(directory, 'nonexistent', 'unsafe.sqlite'), { readModel: 'isolated' })).toThrow('禁止')
    const ordinary = createRepository(join(directory, 'default.sqlite')); ordinary.close()
  })

  it('persists raw data and CAS baselines independently of caller mutation and restart', () => {
    const record = create(); const raw = snapshot(); const batch = store.stage(raw)
    expect(batch.snapshotReady).toBe(false)
    expect(batch.baseline).toEqual([{ id: record.id, kind: 'groups', version: record.version, externalId: 'rec_synthetic', stateVersion: 0 }])
    batch.baseline.length = 0
    repository.close(); repository = createRepository(path, { readModel: 'isolated' }); store = repository.readModel!
    expect(store.get(batch.id).baseline).toHaveLength(1)
    expect(store.get(batch.id).snapshot).toEqual(raw)
  })

  it('requires a completed snapshot and rejects late results from an older collection', () => {
    const first = store.stage(snapshot()); const latest = store.stage(snapshot())
    expect(() => store.setSnapshot(first.id, snapshot())).toThrow('过期')
    expect(() => store.publish(latest.id, () => undefined)).toThrow('尚未完成')
    expect(store.get(latest.id).status).toBe('failed')
  })

  it('publishes fields, revisions and baselines together, with idempotent repeat publication', () => {
    const record = create(); const batch = ready(); const callback = vi.fn(() => {
      repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: record.externalId, fields: fields('新名称'), baseline: fields('新名称'), expectedVersion: record.version, actorAuthUserId: 'test' })
    })
    expect(store.publish(batch.id, callback).status).toBe('published')
    expect(repository.getRecord('groups', record.id).fields).toEqual(fields('新名称'))
    expect(repository.getSyncBaseline(record.id)?.fields).toEqual(fields('新名称'))
    expect(repository.listRecordRevisions('groups', record.id)).toHaveLength(2)
    ready()
    expect(store.publish(batch.id, callback).status).toBe('published')
    expect(callback).toHaveBeenCalledTimes(1)
    expect(() => store.reject(batch.id, 'no', [])).toThrow('已发布')
  })

  it('rolls back fields/revisions/baselines/overlays before marking failure, then allows a protective rejection', () => {
    const record = create(); const beforeRevisions = repository.listRecordRevisions('groups', record.id); const beforeBaseline = repository.getSyncBaseline(record.id); const batch = ready()
    expect(() => store.publish(batch.id, ({ setState }) => {
      repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: record.externalId, fields: fields('回滚'), baseline: fields('回滚'), expectedVersion: record.version, actorAuthUserId: 'test' })
      setState(record.id, { status: 'missing' }); throw new Error('synthetic failure')
    })).toThrow('synthetic failure')
    expect(store.get(batch.id)).toMatchObject({ status: 'failed', error: 'synthetic failure' })
    expect(repository.getSyncRecord('groups', record.id)).toEqual(record)
    expect(repository.getSyncBaseline(record.id)).toEqual(beforeBaseline)
    expect(repository.listRecordRevisions('groups', record.id)).toEqual(beforeRevisions)
    expect(store.getState(record.id)).toBeNull()
    store.reject(batch.id, 'record rejected', [{ recordId: record.id, status: 'rejected' }])
    expect(repository.getRecord('groups', record.id)).toMatchObject({ fields: record.fields, version: record.version + 1, availability: 'archived', readModelState: { status: 'rejected', version: 1 } })
  })

  it.each(['update', 'insert', 'external-id', 'overlay'])('rejects publication when %s changes the staged baseline', (change) => {
    const record = create(); const batch = ready()
    if (change === 'update') repository.updateRecord({ kind: 'groups', id: record.id, expectedVersion: record.version, fields: fields('更新'), actorAuthUserId: 'test' })
    if (change === 'insert') repository.createRecord({ kind: 'groups', fields: fields('新增'), actorAuthUserId: 'test' })
    if (change === 'external-id' || change === 'overlay') {
      const db = new DatabaseSync(path)
      try {
        if (change === 'external-id') db.prepare('update folio_records set external_id=? where id=?').run('rec_other', record.id)
        else db.prepare("insert into folio_read_model_states values(?,'missing',null,?,1,?)").run(record.id, batch.id, new Date().toISOString())
      } finally { db.close() }
    }
    const callback = vi.fn()
    expect(() => store.publish(batch.id, callback)).toThrow('已变化')
    expect(callback).not.toHaveBeenCalled()
    const before = repository.getSyncRecord('groups', record.id); const stateBefore = store.getState(record.id)
    expect(store.reject(batch.id, 'old failure', [{ recordId: record.id, status: 'missing' }]).status).toBe('failed')
    expect(repository.getSyncRecord('groups', record.id)).toEqual(before)
    expect(store.getState(record.id)).toEqual(stateBefore)
  })

  it('does not let an old failure reject after a newer successful batch', () => {
    const record = create(); const old = ready(); const current = ready()
    store.publish(current.id, ({ setState }) => setState(record.id, { status: 'available' }))
    const before = repository.getSyncRecord('groups', record.id)
    expect(store.reject(old.id, 'old failed', [{ recordId: record.id, status: 'missing' }])).toMatchObject({ status: 'failed', error: 'old failed' })
    expect(repository.getSyncRecord('groups', record.id)).toEqual(before)
    expect(store.get(current.id).status).toBe('published')
    expect(repository.getRecord('groups', record.id).availability).toBe('available')
  })

  it('rejects async callbacks before invocation and rolls back synchronous thenable returns', () => {
    const first = ready(); const callback = vi.fn()
    expect(() => store.publish(first.id, async () => { callback() })).toThrow('同步')
    expect(callback).not.toHaveBeenCalled()
    const record = create(); const second = ready()
    expect(() => store.publish(second.id, () => {
      repository.updateRecord({ kind: 'groups', id: record.id, expectedVersion: record.version, fields: fields('回滚'), actorAuthUserId: 'test' })
      return Promise.resolve()
    })).toThrow('同步')
    expect(repository.getRecord('groups', record.id).fields).toEqual(record.fields)
  })

  it.each(['missing', 'rejected', 'disabled', 'deleted'] as const)('exposes %s with new consumer-visible versions without rewriting valid fields or old revisions', (status) => {
    const record = create(); const revisions = repository.listRecordRevisions('groups', record.id); const baseline = repository.getSyncBaseline(record.id); const batch = ready()
    store.reject(batch.id, 'synthetic record rejection', [{ recordId: record.id, status, reason: 'synthetic' }])
    for (const observed of [repository.listRecords()[0], repository.getRecord('groups', record.id), repository.getSyncRecord('groups', record.id), repository.findRecordByExternalId('groups', record.externalId!)]) {
      expect(observed).toMatchObject({ id: record.id, fields: record.fields, availability: 'archived', version: record.version + 1, readModelState: { status } })
    }
    expect(repository.getSyncBaseline(record.id)).toEqual(baseline)
    const after = repository.listRecordRevisions('groups', record.id)
    expect(after.slice(1)).toEqual(revisions)
    expect(after[0]).toMatchObject({ fields: record.fields, availability: 'archived', source: `read-model:${status}`, actorAuthUserId: 'system:feishu-read' })
    const recovery = ready(); store.publish(recovery.id, ({ setState }) => setState(record.id, { status: 'available' }))
    expect(repository.getRecord('groups', record.id)).toMatchObject({ availability: 'available', version: record.version + 2 })
  })

  it('keeps exact revisions archived when disabled records change fields, until explicit recovery', () => {
    const record = create(); const disabledBatch = ready()
    store.reject(disabledBatch.id, 'synthetic disabled', [{ recordId: record.id, status: 'disabled' }])
    const disabled = repository.getSyncRecord('groups', record.id)
    const previousRevisions = repository.listRecordRevisions('groups', record.id)
    const updateBatch = ready()
    store.publish(updateBatch.id, ({ setState }) => {
      repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: record.externalId, fields: fields('停用后改名'), baseline: fields('停用后改名'), expectedVersion: disabled.version, actorAuthUserId: 'test' })
      setState(record.id, { status: 'disabled' })
    })
    const current = repository.getSyncRecord('groups', record.id)
    const updatedRevisions = repository.listRecordRevisions('groups', record.id)
    expect(current).toMatchObject({ availability: 'archived', version: disabled.version + 1, fields: fields('停用后改名') })
    expect(updatedRevisions[0]).toMatchObject({ version: current.version, availability: current.availability, fields: current.fields, externalId: current.externalId })
    expect(updatedRevisions.slice(1)).toEqual(previousRevisions)
    expect(store.getState(record.id)?.baseAvailability).toBe('available')

    const recovery = ready()
    store.publish(recovery.id, ({ setState }) => {
      repository.upsertSyncRecord({ kind: 'groups', id: record.id, externalId: record.externalId, fields: fields('明确恢复'), baseline: fields('明确恢复'), expectedVersion: current.version, actorAuthUserId: 'test' })
      setState(record.id, { status: 'available' })
    })
    const restored = repository.getSyncRecord('groups', record.id)
    const recoveredRevisions = repository.listRecordRevisions('groups', record.id)
    expect(restored).toMatchObject({ version: current.version + 2, availability: 'available' })
    expect(recoveredRevisions[0]).toMatchObject({ version: restored.version, availability: 'available', source: 'read-model:available' })
    expect(recoveredRevisions[1]).toMatchObject({ version: current.version + 1, availability: 'archived', fields: fields('明确恢复') })
    expect(recoveredRevisions.slice(2)).toEqual(updatedRevisions)
  })

  it('does not revive a record whose underlying availability was already archived', () => {
    const record = create(); repository.markSyncStatus(record.id, { status: 'missing' }); const current = repository.getSyncRecord('groups', record.id)
    repository.archiveMissingRecord({ id: record.id, expectedVersion: current.version, actorAuthUserId: 'test' })
    const batch = ready(); store.publish(batch.id, ({ setState }) => setState(record.id, { status: 'available' }))
    expect(repository.getRecord('groups', record.id).availability).toBe('archived')
    expect(store.getState(record.id)?.baseAvailability).toBe('archived')
  })

  it('rejects atomically and leaves valid fields available on global collection failure', () => {
    const record = create(); const batch = ready()
    expect(() => store.reject(batch.id, 'bad state target', [{ recordId: record.id, status: 'missing' }, { recordId: 'not-found', status: 'missing' }])).toThrow('不存在')
    expect(store.getState(record.id)).toBeNull(); expect(store.get(batch.id).status).toBe('staged')
    store.reject(batch.id, 'schema/network failure', [])
    expect(repository.getSyncRecord('groups', record.id)).toEqual(record)
  })

  it('binds a source identity durably and rejects changed or omitted identity before staging', () => {
    const batch = store.stage(snapshot(), 'source-one')
    store.reject(batch.id, 'collection failed', [])
    expect(() => store.stage(snapshot(), 'source-two')).toThrow('绑定')
    expect(() => store.stage(snapshot())).toThrow('绑定')
    const next = store.stage(snapshot(), 'source-one')
    expect(next.sequence).toBe(batch.sequence + 1)
    repository.close(); repository = createRepository(path, { readModel: 'isolated' }); store = repository.readModel!
    expect(() => store.stage(snapshot(), 'source-two')).toThrow('绑定')
    expect(() => store.stage(snapshot())).toThrow('绑定')
    expect(store.stage(snapshot(), 'source-one').sequence).toBe(next.sequence + 1)
  })

  it('supports legacy unbound staging until the first explicit source binding', () => {
    const unbound = store.stage(snapshot())
    const bound = store.stage(snapshot(), 'source-one')
    expect(bound.sequence).toBe(unbound.sequence + 1)
    expect(() => store.stage(snapshot(), '')).toThrow('无效')
    expect(() => store.stage(snapshot())).toThrow('绑定')
  })

  it('requires explicit isolated mode when reopening a database with protected states', () => {
    const record = create(); const batch = ready()
    store.reject(batch.id, 'confirmed synthetic deletion', [{ recordId: record.id, status: 'deleted' }])
    const before = repository.getSyncRecord('groups', record.id)
    const revisions = repository.listRecordRevisions('groups', record.id)
    expect(before.readModelState?.baseAvailability).toBe('available')
    expect(() => createRepository(path)).toThrow('必须显式')
    expect(repository.getSyncRecord('groups', record.id)).toEqual(before)
    expect(repository.listRecordRevisions('groups', record.id)).toEqual(revisions)
    repository.close(); repository = createRepository(path, { readModel: 'isolated' }); store = repository.readModel!
    expect(repository.getSyncRecord('groups', record.id)).toEqual(before)
  })

  it('closes state mutation capabilities after publication and rejects nested staging', () => {
    const record = create(); const batch = ready(); let context: ReadModelPublishContext | undefined
    store.publish(batch.id, (input) => { context = input })
    expect(() => context!.setState(record.id, { status: 'missing' })).toThrow('已关闭')
    const next = ready()
    expect(() => store.publish(next.id, () => { store.stage(snapshot()) })).toThrow('嵌套')
  })
})
