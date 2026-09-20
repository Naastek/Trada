import { DatabaseSync } from 'node:sqlite'

import { getCatalog, type CatalogFields } from './catalog.js'
import type { FeishuClient, FeishuConfig } from './feishuClient.js'
import type { VerifiedFeishuRecordChange } from './feishuDeletionEvents.js'
import type { Repository } from './repository.js'

type InboxRow = { event_id: string; action_index: number; payload_json: string; received_at: string }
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
export function createFeishuChangeInbox(sqlitePath: string, repository: Repository, client: FeishuClient, config: FeishuConfig) {
  const db = new DatabaseSync(sqlitePath)
  db.exec(`pragma busy_timeout=5000;
    create table if not exists folio_feishu_change_inbox (
      event_id text not null, action_index integer not null, payload_json text not null,
      received_at text not null, processed_at text, attempts integer not null default 0, error text,
      primary key(event_id, action_index)
    );`)
  let running: Promise<void> | null = null
  function enqueue(change: VerifiedFeishuRecordChange) {
    db.prepare('insert into folio_feishu_change_inbox(event_id,action_index,payload_json,received_at) values(?,?,?,?) on conflict(event_id,action_index) do nothing')
      .run(change.eventId, change.actionIndex, JSON.stringify(change), new Date().toISOString())
  }
  async function processRows() {
    const rows = db.prepare('select event_id,action_index,payload_json,received_at from folio_feishu_change_inbox where processed_at is null order by received_at,event_id,action_index limit 100').all() as InboxRow[]
    for (const row of rows) {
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
        db.prepare('update folio_feishu_change_inbox set processed_at=?,attempts=attempts+1,error=null where event_id=? and action_index=?').run(new Date().toISOString(), row.event_id, row.action_index)
      } catch {
        db.prepare('update folio_feishu_change_inbox set attempts=attempts+1,error=? where event_id=? and action_index=?').run('资料变更事件处理未完成，将自动重试', row.event_id, row.action_index)
      }
    }
  }
  return {
    enqueue,
    process() { if (!running) running = processRows().finally(() => { running = null }); return running },
    async close() { if (running) await running; db.close() },
  }
}
