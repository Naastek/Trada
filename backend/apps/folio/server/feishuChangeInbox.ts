import { DatabaseSync } from 'node:sqlite'
import { HttpError } from './httpError.js'

import { getCatalog, type CatalogFields } from './catalog.js'
import type { FeishuClient, FeishuConfig } from './feishuClient.js'
import type { VerifiedFeishuRecordChange } from './feishuDeletionEvents.js'
import type { Repository } from './repository.js'

type InboxRow = { event_id: string; action_index: number; payload_json: string; received_at: string; attempts: number }
type SnapshotField = { fieldId: string; fieldValue: string }

function asObject(value: unknown): Record<string, unknown> | null { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null }
function decodeText(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return null
  if (value.every((item) => typeof item === 'string')) return value.join('')
  const parts = value.map(asObject)
  return parts.every(Boolean) && parts.every((item) => item!.type === 'text' && typeof item!.text === 'string') ? parts.map((item) => String(item!.text)).join('') : null
}
function decodeValue(type: string, raw: string, target: string | undefined, repository: Repository): unknown | undefined {
  let value: unknown
  try { value = JSON.parse(raw) } catch { return undefined }
  if (value === null) return null
  if (type === 'text') return decodeText(value) ?? undefined
  if (type === 'number') { const numeric = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : Number.NaN; return Number.isFinite(numeric) ? numeric : undefined }
  if (type === 'select') return typeof value === 'string' ? value : undefined
  if (type === 'multiSelect') return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined
  if (type === 'date') { const milliseconds = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(?:\.0+)?$/.test(value) ? Number(value) : Number.NaN; const date = new Date(milliseconds + 8 * 3600_000); return Number.isSafeInteger(milliseconds) && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : undefined }
  if (type === 'link') {
    if (!target || !Array.isArray(value)) return undefined
    const ids: string[] = []
    for (const item of value) { const id = typeof item === 'string' ? item : asObject(item)?.record_id; if (typeof id !== 'string') return undefined; ids.push(id) }
    const mapped = ids.map((id) => repository.findRecordByExternalId(target as Parameters<Repository['findRecordByExternalId']>[0], id))
    return mapped.every(Boolean) ? mapped.map((record) => record!.id) : undefined
  }
  if (type === 'attachment') {
    if (!Array.isArray(value)) return undefined
    const names = value.map((item) => asObject(item)?.name)
    return names.length === value.length && names.every((name) => typeof name === 'string' && name.trim()) ? names.map((name) => `附件：${name}`).join('；') : undefined
  }
  return undefined
}
function managedFields(config: FeishuConfig, change: VerifiedFeishuRecordChange, snapshot: SnapshotField[], repository: Repository) {
  const catalog = getCatalog(change.kind)
  const byId = new Map(Object.entries(config.tables[change.kind].fields).map(([name, fieldId]) => [fieldId, name]))
  const fields: Partial<CatalogFields> = {}; const unknown: string[] = []; let attachmentSummary = false
  for (const item of snapshot) {
    const name = byId.get(item.fieldId)
    const field = name ? catalog.fields.find((candidate) => candidate.name === name) : null
    if (!field) continue
    const decoded = decodeValue(field.type, item.fieldValue, field.target, repository)
    if (decoded !== undefined) { fields[field.name] = decoded as CatalogFields[string]; attachmentSummary ||= field.type === 'attachment' }
    else unknown.push(field.name)
  }
  return { fields, unknown, attachmentSummary }
}

/** Stores only verified callbacks, then resolves names and managed values asynchronously. */
export function createFeishuChangeInbox(sqlitePath: string, repository: Repository, client: FeishuClient, config: FeishuConfig, options: { now?: () => Date } = {}) {
  const now = options.now ?? (() => new Date())
  const db = new DatabaseSync(sqlitePath)
  db.exec(`pragma busy_timeout=5000;
    create table if not exists folio_feishu_change_inbox (
      event_id text not null, action_index integer not null, payload_json text not null,
      received_at text not null, processed_at text, attempts integer not null default 0, error text,
      primary key(event_id, action_index)
    );`)
  // Additive operational metadata only; event payloads and evidence are retained.
  const columns = new Set((db.prepare('pragma table_info(folio_feishu_change_inbox)').all() as Array<{ name: string }>).map(column => column.name))
  for (const [name, definition] of [['next_attempt_at', "text not null default ''"], ['quarantined_at', 'text']] as const) {
    if (!columns.has(name)) db.exec(`alter table folio_feishu_change_inbox add column ${name} ${definition}`)
  }
  db.exec(`create index if not exists folio_change_due on folio_feishu_change_inbox(processed_at,quarantined_at,next_attempt_at,received_at);
    create index if not exists folio_change_record_order on folio_feishu_change_inbox(
      json_extract(payload_json,'$.appToken'),json_extract(payload_json,'$.tableId'),json_extract(payload_json,'$.recordId'),processed_at,received_at,event_id,action_index);
    create table if not exists folio_feishu_change_retries (
      id integer primary key, event_id text not null, action_index integer not null,
      actor_auth_user_id text not null, retried_at text not null
    );`)
  const nextRow = db.prepare(`select q.event_id,q.action_index,q.payload_json,q.received_at,q.attempts
    from folio_feishu_change_inbox q
    where q.processed_at is null and q.quarantined_at is null and q.next_attempt_at<=?
      and not exists (select 1 from folio_feishu_change_inbox previous
        where previous.processed_at is null
          and json_extract(previous.payload_json,'$.appToken')=json_extract(q.payload_json,'$.appToken')
          and json_extract(previous.payload_json,'$.tableId')=json_extract(q.payload_json,'$.tableId')
          and json_extract(previous.payload_json,'$.recordId')=json_extract(q.payload_json,'$.recordId')
          and (previous.received_at,previous.event_id,previous.action_index)<(q.received_at,q.event_id,q.action_index))
    order by q.received_at,q.event_id,q.action_index limit 1`)
  let running: Promise<void> | null = null
  function enqueue(change: VerifiedFeishuRecordChange) {
    db.prepare('insert into folio_feishu_change_inbox(event_id,action_index,payload_json,received_at) values(?,?,?,?) on conflict(event_id,action_index) do nothing')
      .run(change.eventId, change.actionIndex, JSON.stringify(change), now().toISOString())
  }
  async function processRows() {
    for (let processed = 0; processed < 100; processed++) {
      const row = nextRow.get(now().toISOString()) as InboxRow | undefined
      if (!row) break
      try {
        const change = JSON.parse(row.payload_json) as VerifiedFeishuRecordChange
        let resolved: { name: string | null } | null = null
        try { resolved = change.operator ? await client.resolveUserName(change.operator) : null } catch { /* The signed stable ID remains usable without a display name. */ }
        const before = managedFields(config, change, change.beforeValue, repository)
        const after = managedFields(config, change, change.afterValue, repository)
        const hasSnapshot = Object.keys(before.fields).length > 0 || Object.keys(after.fields).length > 0 || before.unknown.length > 0 || after.unknown.length > 0
        repository.recordExternalChangeEvidence({
          kind: change.kind, externalId: change.recordId, eventId: change.eventId, actionIndex: change.actionIndex, action: change.action,
          operator: change.operator, actorName: resolved?.name ?? null,
          occurredAt: change.updateTime ? new Date(change.updateTime * 1000).toISOString() : null,
          detectedAt: row.received_at, beforeFields: before.fields, afterFields: after.fields, unknownBefore: before.unknown, unknownAfter: after.unknown,
          exactFieldEvidence: hasSnapshot && before.unknown.length === 0 && after.unknown.length === 0 && !before.attachmentSummary && !after.attachmentSummary,
          note: !hasSnapshot ? '已验证飞书事件未提供可映射的受管字段快照' : before.unknown.length || after.unknown.length ? '部分飞书字段快照无法安全转换为 Folio 稳定身份或附件摘要' : before.attachmentSummary || after.attachmentSummary ? '附件仅保留名称摘要，不能作为精确字段证据' : null,
        })
        db.prepare('update folio_feishu_change_inbox set processed_at=?,attempts=attempts+1,error=null where event_id=? and action_index=?').run(now().toISOString(), row.event_id, row.action_index)
      } catch {
        const failedAt = now()
        const quarantinedAt = row.attempts + 1 >= 8 ? failedAt.toISOString() : null
        const retryAt = new Date(failedAt.getTime() + Math.min(3_600_000, 30_000 * 2 ** Math.min(row.attempts, 7))).toISOString()
        db.prepare('update folio_feishu_change_inbox set attempts=attempts+1,error=?,next_attempt_at=?,quarantined_at=? where event_id=? and action_index=?')
          .run(quarantinedAt ? '资料变更事件处理失败，已暂停自动重试' : '资料变更事件处理未完成，将自动重试', retryAt, quarantinedAt, row.event_id, row.action_index)
      }
    }
  }
  return {
    enqueue,
    failures() {
      return db.prepare(`select event_id eventId,action_index actionIndex,attempts,next_attempt_at nextAttemptAt,
        quarantined_at quarantinedAt,error from folio_feishu_change_inbox
        where processed_at is null and attempts>0 order by received_at,event_id,action_index limit 100`).all() as Array<{
          eventId: string; actionIndex: number; attempts: number; nextAttemptAt: string; quarantinedAt: string | null; error: string
        }>
    },
    retry(eventId: string, actionIndex: number, actorAuthUserId: string) {
      if (!eventId.trim() || eventId.length > 500 || !Number.isSafeInteger(actionIndex) || actionIndex < 0 || !actorAuthUserId.trim()) throw new HttpError(400, '重试事件参数无效')
      if (running) throw new HttpError(409, '事件正在处理，请稍后重试')
      db.exec('begin immediate')
      try {
        const row = db.prepare('select attempts,processed_at from folio_feishu_change_inbox where event_id=? and action_index=?').get(eventId, actionIndex) as { attempts: number; processed_at: string | null } | undefined
        if (!row || row.processed_at) throw new HttpError(404, '待重试事件不存在')
        if (!row.attempts) { db.exec('commit'); return { retried: false } }
        db.prepare("update folio_feishu_change_inbox set attempts=0,next_attempt_at='',quarantined_at=null,error=null where event_id=? and action_index=?").run(eventId, actionIndex)
        db.prepare('insert into folio_feishu_change_retries(event_id,action_index,actor_auth_user_id,retried_at) values(?,?,?,?)').run(eventId, actionIndex, actorAuthUserId, now().toISOString())
        db.exec('commit')
        return { retried: true }
      } catch (error) { db.exec('rollback'); throw error }
    },
    process() { if (!running) running = processRows().finally(() => { running = null }); return running },
    async close() { if (running) await running; db.close() },
  }
}
