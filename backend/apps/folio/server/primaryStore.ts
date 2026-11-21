import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { RecordKind } from './catalog.js'
import { HttpError } from './httpError.js'
import { LEGACY_AUTO_NUMBER_PREFIXES, type AutoNumberKind } from './feishuClient.js'

export const locationCode = (code: string) => code.replace(/^FOL-L-(\d{6,})$/, 'FL-$1')

export type DeliveryTarget = 'backup' | 'projection'
export type DeliveryJob = { recordId: string; kind: string; version: number; target: DeliveryTarget; state: 'pending' | 'succeeded' | 'failed'; error: string | null; finishedAt: string | null }
type Row = Record<string, unknown>

/** The queue is updated by the same SQLite transaction as the record/revision.
 * Backup receipts never change business versions, availability or sync_status. */
export function createPrimaryStore(db: DatabaseSync, autoNumberKinds: readonly AutoNumberKind[] = []) {
  const usesAutoNumber = (kind: RecordKind) => autoNumberKinds.some(item => item === kind)
  function requestResult(json: unknown): unknown {
    const result = JSON.parse(String(json))
    if (usesAutoNumber(result?.kind) && typeof result.id === 'string') {
      const current = db.prepare('select code from folio_records where id=? and kind=?').get(result.id, result.kind)
      if (current) result.code = current.code
    } else if (result?.kind === 'locations' && typeof result.code === 'string') result.code = locationCode(result.code)
    return result
  }
  db.exec(`
    create table if not exists folio_primary_settings (id integer primary key check(id=1));
    insert or ignore into folio_primary_settings values(1);
    create table if not exists folio_primary_sequences (kind text primary key, value integer not null);
    create table if not exists folio_primary_deliveries (
      record_id text not null, kind text not null, version integer not null, target text not null,
      state text not null default 'pending', error text, finished_at text, primary key(record_id,target));
    create table if not exists folio_primary_receipts (
      record_id text primary key, external_id text, operation_id text not null, version integer not null default 0, create_attempted integer not null default 0);
    create table if not exists folio_primary_files (file_token text primary key, bytes blob not null, name text not null, type text not null, remote_token text);
    create table if not exists folio_primary_requests (actor text not null, request_key text not null, hash text not null, result_json text not null, primary key(actor,request_key));
  `)
  if (!(db.prepare('pragma table_info(folio_primary_receipts)').all() as Row[]).some(row => row.name === 'create_attempted')) db.exec('alter table folio_primary_receipts add column create_attempted integer not null default 0')
  db.exec(`drop trigger if exists folio_contacts_primary_insert;
    drop trigger if exists folio_contacts_primary_update;`)
  for (const event of ['insert', 'update'] as const) {
    db.exec(`create trigger if not exists folio_records_primary_${event} after ${event} on folio_records
      ${event === 'update' ? 'when new.version != old.version' : ''}
      begin
        insert into folio_primary_deliveries(record_id,kind,version,target) values(new.id,new.kind,new.version,'backup')
        on conflict(record_id,target) do update set version=excluded.version,state='pending',error=null,finished_at=null;
        insert into folio_primary_deliveries(record_id,kind,version,target) values(new.id,new.kind,new.version,'projection')
        on conflict(record_id,target) do update set version=excluded.version,state='pending',error=null,finished_at=null;
      end;`)
  }
  // Reopen is non-destructive: existing completion/error evidence is retained.
  db.exec(`insert or ignore into folio_primary_deliveries(record_id,kind,version,target) select id,kind,version,'backup' from folio_records where kind!='memberships';
    insert or ignore into folio_primary_deliveries(record_id,kind,version,target) select id,kind,version,'projection' from folio_records where kind!='memberships';`)
  const jobs = (): DeliveryJob[] => (db.prepare('select * from folio_primary_deliveries where kind not in (\'contacts\', \'memberships\') order by rowid').all() as Row[]).map(row => ({ recordId: String(row.record_id), kind: String(row.kind), version: Number(row.version), target: row.target as DeliveryTarget, state: row.state as DeliveryJob['state'], error: row.error === null ? null : String(row.error), finishedAt: row.finished_at === null ? null : String(row.finished_at) }))
  return {
    jobs,
    autoNumberKinds,
    usesAutoNumber,
    previousAutoNumberCode(id: string, kind: 'groups' | 'products') {
      const row = db.prepare('select code from folio_record_revisions where record_id=? and code glob ? order by version desc limit 1')
        .get(id, `${LEGACY_AUTO_NUMBER_PREFIXES[kind]}-*`)
      return typeof row?.code === 'string' ? row.code : null
    },
    adoptAutoNumber(kind: AutoNumberKind, id: string, externalId: string, expected: string | null, number: string) {
      const receipt = db.prepare('select external_id from folio_primary_receipts where record_id=?').get(id)
      if (!usesAutoNumber(kind) || receipt?.external_id !== externalId) throw new Error('飞书编号缺少原行回执')
      const changed = db.prepare('update folio_records set code=? where id=? and kind=? and code is ?').run(number, id, kind, expected)
      if (changed.changes !== 1) throw new Error('资料编号已变化')
    },
    migrateLocationCodes() {
      // Preserve revisions and business versions. Only the current code and its backup delivery change.
      db.exec('begin immediate')
      try {
        const rows = db.prepare("select id,code from folio_records where kind='locations' and code glob 'FOL-L-*'").all() as Array<{ id: string; code: string }>
        const update = db.prepare('update folio_records set code=? where id=?')
        const requeue = db.prepare("update folio_primary_deliveries set state='pending',error=null,finished_at=null where record_id=? and target='backup'")
        for (const row of rows) {
          const code = locationCode(row.code)
          if (code === row.code) continue
          update.run(code, row.id)
          requeue.run(row.id)
        }
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    nextCode(kind: RecordKind) {
      const prefix: Record<RecordKind, string> = { groups: 'FOL-G', entities: 'FOL-E', products: 'FOL-P', skus: 'FOL-S', locations: 'FL', memberships: 'FOL-M' }
      let code: string
      do {
        const row = db.prepare('insert into folio_primary_sequences values(?,1) on conflict(kind) do update set value=value+1 returning value').get(kind) as Row
        code = `${prefix[kind]}-${String(row.value).padStart(6, '0')}`
      } while (db.prepare('select 1 from folio_records where code=?').get(code))
      return code
    },
    finish(id: string, target: DeliveryTarget, version: number, state: DeliveryJob['state'], error: string | null = null) {
      db.prepare('update folio_primary_deliveries set state=?,error=?,finished_at=? where record_id=? and target=? and version=?').run(state, error, new Date().toISOString(), id, target, version)
    },
    receipt(id: string, fallback: string | null = null) {
      db.prepare('insert or ignore into folio_primary_receipts(record_id,external_id,operation_id) values(?,?,?)').run(id, fallback, randomUUID())
      const row = db.prepare('select * from folio_primary_receipts where record_id=?').get(id) as Row
      return { externalId: row.external_id === null ? null : String(row.external_id), operationId: String(row.operation_id), version: Number(row.version), createAttempted: Boolean(row.create_attempted) }
    },
    backupOwner(externalId: string): string | undefined {
      const row = db.prepare('select record_id from folio_primary_receipts where external_id=? limit 1').get(externalId) as Row | undefined
      return row ? String(row.record_id) : undefined
    },
    markCreate(id: string, attempted: boolean) { db.prepare('update folio_primary_receipts set create_attempted=? where record_id=?').run(attempted ? 1 : 0, id) },
    bind(id: string, externalId: string, version: number) {
      db.prepare('update folio_primary_receipts set external_id=?,version=?,create_attempted=0 where record_id=?').run(externalId, version, id)
    },
    remoteDeleted(id: string) {
      db.prepare('update folio_primary_receipts set external_id=null,operation_id=?,version=0,create_attempted=0 where record_id=?').run(randomUUID(), id)
    },
    readRequest(actor: string, key: string) {
      if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) throw new HttpError(400, '保存标识无效')
      const row = db.prepare('select result_json from folio_primary_requests where actor=? and request_key=?').get(actor, key) as Row | undefined
      if (!row) throw new HttpError(404, '尚未找到这次保存结果')
      return requestResult(row.result_json)
    },
    execute<T>(actor: string, key: string | undefined, payload: unknown, action: () => T): T {
      if (!key || !/^[A-Za-z0-9_-]{16,100}$/.test(key)) throw new HttpError(400, '请刷新页面后重新保存')
      const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
      db.exec('savepoint primary_request')
      try {
        const prior = db.prepare('select * from folio_primary_requests where actor=? and request_key=?').get(actor, key) as Row | undefined
        if (prior) {
          if (prior.hash !== hash) throw new HttpError(409, '本次保存内容已改变，请重新发起保存')
          db.exec('release primary_request')
          return requestResult(prior.result_json) as T
        }
        const result = action()
        db.prepare('insert into folio_primary_requests values(?,?,?,?)').run(actor, key, hash, JSON.stringify(result))
        db.exec('release primary_request')
        return result
      } catch (error) { db.exec('rollback to primary_request; release primary_request'); throw error }
    },
    upload(input: { data: Buffer; name: string; type: string; actorAuthUserId: string }) {
      const bytes = input.data
      const type = bytes.subarray(0, 5).toString() === '%PDF-' ? 'application/pdf' : bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png' : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg' : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null
      if (!type || type !== input.type || !bytes.length || bytes.length > 10 * 1024 * 1024) throw new HttpError(400, '附件须为不超过 10 MB 的 PDF、PNG、JPG 或 WebP 文件')
      if (!input.name.trim() || input.name.length > 255 || [...input.name].some(char => char.charCodeAt(0) < 32 || char === '/' || char === '\\')) throw new HttpError(400, '附件名称无效')
      const fileToken = `local_${randomUUID()}`
      db.exec('savepoint primary_file')
      try {
        db.prepare('insert into folio_primary_files(file_token,bytes,name,type) values(?,?,?,?)').run(fileToken, bytes, input.name, type)
        db.prepare('insert into folio_attachments(file_token,name,size,type,owner_auth_user_id,created_at) values(?,?,?,?,?,?)').run(fileToken, input.name, bytes.length, type, input.actorAuthUserId, new Date().toISOString())
        db.exec('release primary_file')
      } catch (error) { db.exec('rollback to primary_file; release primary_file'); throw error }
      return { fileToken, name: input.name, size: bytes.length, type }
    },
    download(token: string) {
      const row = db.prepare('select * from folio_primary_files where file_token=?').get(token) as Row | undefined
      if (!row) throw new HttpError(409, '附件尚未纳入 Folio 本地存储，请先完成切换核对')
      return { data: Buffer.from(row.bytes as Uint8Array), name: String(row.name), type: String(row.type), remoteToken: row.remote_token === null ? null : String(row.remote_token) }
    },
    bindFile(token: string, remote: string) { db.prepare('update folio_primary_files set remote_token=? where file_token=?').run(remote, token) },
  }
}
export type PrimaryStore = ReturnType<typeof createPrimaryStore>
