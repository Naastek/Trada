import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { FOLIO_KINDS } from './feishuClient.js'
import type { FeishuReadSnapshot } from './feishuSnapshot.js'
import { createReadModelPayloadStorage, type ReadModelStorageStatus } from './readModelPayloadStorage.js'
import { HttpError } from './httpError.js'

export type ReadModelStatus = 'available' | 'missing' | 'rejected' | 'disabled' | 'deleted'
export interface ReadModelState { baseAvailability: 'available' | 'archived'; recordId: string; status: ReadModelStatus; reason: string | null; batchId: string; version: number; updatedAt: string }
export interface ReadModelBaseline { id: string; kind: string; version: number; externalId: string | null; stateVersion: number }
export interface ReadModelBatch {
  id: string; sequence: number; status: 'staged' | 'published' | 'failed'; snapshot: FeishuReadSnapshot
  baseline: ReadModelBaseline[]; snapshotReady: boolean; error: string | null; createdAt: string; publishedAt: string | null
}
export interface ReadModelPublishContext { setState(recordId: string, input: { status: ReadModelStatus; reason?: string }): void }
export interface ReadModelStore {
  legacyStatusEvidence(): { baseline: ReadModelBaseline[]; createdAt: string; explicitStatusKeys: Set<string> } | null
  storageStatus(): ReadModelStorageStatus
  stage(snapshot: FeishuReadSnapshot, sourceKey?: string): ReadModelBatch
  setSnapshot(id: string, snapshot: FeishuReadSnapshot): ReadModelBatch
  latest(): ReadModelBatch | null
  get(id: string): ReadModelBatch
  getState(recordId: string): ReadModelState | null
  /** Trusted internal synchronous code only; no async work, timers or deferred writes. */
  publish(id: string, callback: (context: ReadModelPublishContext) => void): ReadModelBatch
  reject(id: string, reason: string, states: Array<{ recordId: string; status: Exclude<ReadModelStatus, 'available'>; reason?: string }>): ReadModelBatch
}
type Row = Record<string, unknown>
type Transactional = <T>(callback: () => T) => T
const statuses = new Set<ReadModelStatus>(['available', 'missing', 'rejected', 'disabled', 'deleted'])
const message = (error: unknown) => error instanceof Error ? error.message.slice(0, 500) : '只读模型发布失败'

/** Initialized only in explicit isolated mode or with a verified production permit. */
export function createReadModelStore(db: DatabaseSync, transactional: Transactional): ReadModelStore {
  db.exec(`
    create table if not exists folio_read_model_source (singleton integer primary key check(singleton=1), source_key text not null);
    create table if not exists folio_read_model_batches (
      sequence integer primary key autoincrement, id text not null unique,
      status text not null check(status in ('staged','published','failed')),
      snapshot_json text not null, baseline_json text not null, snapshot_ready integer not null default 0, error text,
      created_at text not null, published_at text
    );
    create table if not exists folio_read_model_states (
      record_id text primary key references folio_records(id),
      status text not null check(status in ('available','missing','rejected','disabled','deleted')),
      reason text, batch_id text not null references folio_read_model_batches(id),
      version integer not null check(version>0), updated_at text not null
    );
  `)
  const payloads = createReadModelPayloadStorage(db, transactional)
  let publishing = false
  const idle = () => { if (publishing) throw new HttpError(409, '只读模型正在发布，禁止嵌套操作') }
  const get = (id: string): ReadModelBatch => {
    const row = db.prepare('select * from folio_read_model_batches where id=?').get(id) as Row | undefined
    if (!row) throw new HttpError(404, '只读模型批次不存在')
    return { id: String(row.id), sequence: Number(row.sequence), status: row.status as ReadModelBatch['status'], snapshot: payloads.decode(String(row.snapshot_json)) as FeishuReadSnapshot, baseline: payloads.decode(String(row.baseline_json)) as ReadModelBaseline[], snapshotReady: row.snapshot_ready === 1, error: row.error === null ? null : String(row.error), createdAt: String(row.created_at), publishedAt: row.published_at === null ? null : String(row.published_at) }
  }
  const baseline = (): ReadModelBaseline[] => (db.prepare(`select r.id,r.kind,r.version,r.external_id,coalesce(s.version,0) as state_version
    from folio_records r left join folio_read_model_states s on s.record_id=r.id
    where r.kind in ('groups','entities','products','skus','locations') order by r.id`).all() as Row[])
    .map((row) => ({ id: String(row.id), kind: String(row.kind), version: Number(row.version), externalId: row.external_id === null ? null : String(row.external_id), stateVersion: Number(row.state_version) }))
  const assertCurrent = (batch: ReadModelBatch) => {
    const latest = db.prepare('select max(sequence) as latest from folio_read_model_batches').get() as Row
    if (Number(latest.latest) !== batch.sequence) throw new HttpError(409, '只读模型批次已过期，请重新采集')
    if (!isDeepStrictEqual(baseline(), batch.baseline)) throw new HttpError(409, '资料或读取状态已变化，请重新采集')
  }
  const getState = (recordId: string): ReadModelState | null => {
    const row = db.prepare('select s.*,r.availability as base_availability from folio_read_model_states s join folio_records r on r.id=s.record_id where s.record_id=?').get(recordId) as Row | undefined
    return row ? { baseAvailability: row.base_availability === 'archived' ? 'archived' : 'available', recordId: String(row.record_id), status: row.status as ReadModelStatus, reason: row.reason === null ? null : String(row.reason), batchId: String(row.batch_id), version: Number(row.version), updatedAt: String(row.updated_at) } : null
  }
  const setState = (batchId: string, recordId: string, input: { status: ReadModelStatus; reason?: string }) => {
    if (!statuses.has(input.status)) throw new HttpError(400, '读取状态无效')
    const row = db.prepare('select kind from folio_records where id=?').get(recordId) as Row | undefined
    if (!row || !FOLIO_KINDS.includes(row.kind as typeof FOLIO_KINDS[number])) throw new HttpError(404, '读取状态资料不存在')
    const previous = getState(recordId)
    const reason = input.reason?.slice(0, 500) ?? null
    if (previous?.status === input.status && previous.reason === reason) return
    const timestamp = new Date().toISOString()
    db.prepare(`insert into folio_read_model_states(record_id,status,reason,batch_id,version,updated_at) values(?,?,?,?,1,?)
      on conflict(record_id) do update set status=excluded.status,reason=excluded.reason,batch_id=excluded.batch_id,version=folio_read_model_states.version+1,updated_at=excluded.updated_at`)
      .run(recordId, input.status, input.reason?.slice(0, 500) ?? null, batchId, timestamp)
    if ((previous?.status ?? 'available') !== input.status) {
      db.prepare('update folio_records set version=version+1,updated_at=? where id=?').run(timestamp, recordId)
      db.prepare(`insert into folio_record_revisions(record_id,version,fields_json,external_id,code,availability,source,actor_auth_user_id,created_at)
        select id,version,fields_json,external_id,code,case when ?='available' then availability else 'archived' end,?,'system:feishu-read',? from folio_records where id=?`)
        .run(input.status, `read-model:${input.status}`, timestamp, recordId)
    }
  }
  const validateSnapshot = (snapshot: FeishuReadSnapshot) => {
    if (snapshot.status !== 'unpublished' || FOLIO_KINDS.some((kind) => !Array.isArray(snapshot.tables?.[kind]?.fields) || !Array.isArray(snapshot.tables?.[kind]?.records))) throw new HttpError(400, '读取快照不完整')
  }
  return {
    get, getState, storageStatus: payloads.status,
    legacyStatusEvidence() {
      const first = db.prepare('select baseline_json,created_at from folio_read_model_batches order by sequence limit 1').get() as Row | undefined
      if (!first) return null
      const explicitStatusKeys = new Set<string>()
      // Failed publications can still contain a confirmed stop. Consult durable
      // observations, not only committed revisions, and decode shared payloads once.
      const snapshots = db.prepare('select distinct snapshot_json from folio_read_model_batches where snapshot_ready=1').all() as Row[]
      for (const row of snapshots) {
        const snapshot = payloads.decode(String(row.snapshot_json)) as FeishuReadSnapshot
        for (const kind of FOLIO_KINDS) for (const record of snapshot.tables[kind].records) {
          if (record.fields['资料状态'] != null) explicitStatusKeys.add(JSON.stringify([kind, record.record_id]))
        }
      }
      return { baseline: payloads.decode(String(first.baseline_json)) as ReadModelBaseline[], createdAt: String(first.created_at), explicitStatusKeys }
    },
    latest() { const row = db.prepare('select id from folio_read_model_batches order by sequence desc limit 1').get() as Row | undefined; return row ? get(String(row.id)) : null },
    setSnapshot(id, snapshot) {
      idle(); validateSnapshot(snapshot)
      return payloads.write(() => transactional(() => {
        payloads.assertWritable()
        const batch = get(id)
        if (batch.status !== 'staged') throw new HttpError(409, '只有暂存批次可以接收采集快照')
        assertCurrent(batch)
        db.prepare('update folio_read_model_batches set snapshot_json=?,snapshot_ready=1 where id=?').run(payloads.encode(snapshot), id)
        return get(id)
      }))
    },
    stage(snapshot, sourceKey) {
      idle()
      validateSnapshot(snapshot)
      if (sourceKey !== undefined && (typeof sourceKey !== 'string' || !sourceKey.trim() || sourceKey.length > 512)) throw new HttpError(400, '读取来源标识无效')
      return payloads.write(() => transactional(() => {
        payloads.assertWritable()
        const source = db.prepare('select source_key from folio_read_model_source where singleton=1').get() as Row | undefined
        if (source && source.source_key !== sourceKey) throw new HttpError(409, '隔离读取库已绑定其他来源；须显式重建隔离库')
        if (!source && sourceKey !== undefined) db.prepare('insert into folio_read_model_source(singleton,source_key) values(1,?)').run(sourceKey)
        payloads.reserveBatch()
        const id = randomUUID()
        db.prepare("insert into folio_read_model_batches(id,status,snapshot_json,baseline_json,created_at) values(?,'staged',?,?,?)")
          .run(id, payloads.encode(snapshot), payloads.encode(baseline()), new Date().toISOString())
        return get(id)
      }))
    },
    publish(id, callback) {
      idle()
      try {
        return transactional(() => {
          const batch = get(id)
          if (batch.status === 'published') return batch
          payloads.assertWritable()
          if (batch.status !== 'staged') throw new HttpError(409, '失败批次必须重新采集')
          assertCurrent(batch)
          if (!batch.snapshotReady) throw new HttpError(409, '采集快照尚未完成')
          if (Object.prototype.toString.call(callback) === '[object AsyncFunction]') throw new HttpError(400, '发布回调必须同步执行')
          publishing = true
          let active = true
          try {
            const value: unknown = callback({ setState(recordId, input) { if (!active) throw new HttpError(409, '发布上下文已关闭'); setState(id, recordId, input) } })
            if (value && (typeof value === 'object' || typeof value === 'function') && 'then' in value && typeof value.then === 'function') {
              // Consume rejection; a returned thenable is never allowed to commit.
              void Promise.resolve(value).catch(() => undefined)
              throw new HttpError(400, '发布回调必须同步执行')
            }
          } finally { active = false; publishing = false }
          // A callback must not stage a newer snapshot through another handle.
          const latest = db.prepare('select max(sequence) as latest from folio_read_model_batches').get() as Row
          if (Number(latest.latest) !== batch.sequence) throw new HttpError(409, '只读模型批次已过期')
          db.prepare("update folio_read_model_batches set status='published',error=null,published_at=? where id=?").run(new Date().toISOString(), id)
          return get(id)
        })
      } catch (error) {
        // The publication transaction has rolled back, including repository
        // fields, revisions, sync baselines and availability overlays.
        transactional(() => { db.prepare("update folio_read_model_batches set status='failed',error=? where id=? and status!='published'").run(message(error), id) })
        throw error
      }
    },
    reject(id, reason, states) {
      idle()
      return transactional(() => {
        const batch = get(id)
        if (batch.status === 'published') throw new HttpError(409, '已发布批次不能拒收')
        try { assertCurrent(batch) } catch (error) {
          if (!(error instanceof HttpError) || error.status !== 409) throw error
          // An obsolete failure may terminate its own batch, never mutate the
          // currently effective directory or states from a newer publication.
          db.prepare("update folio_read_model_batches set status='failed',error=? where id=?").run(reason.slice(0, 500) || message(error), id)
          return get(id)
        }
        for (const state of states) {
          if (state.status === ('available' as ReadModelStatus)) throw new HttpError(400, '拒收不能恢复资料')
          setState(id, state.recordId, state)
        }
        db.prepare("update folio_read_model_batches set status='failed',error=? where id=?").run(reason.slice(0, 500), id)
        return get(id)
      })
    },
  }
}
