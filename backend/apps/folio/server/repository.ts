import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { getCatalog, normalizeFields, type AttachmentValue, type CatalogFields, type RecordKind } from './catalog.js'
import { HttpError } from './httpError.js'

export type SyncStatus = 'pending' | 'synced' | 'conflict' | 'error' | 'missing' | 'uncertain'
export type Availability = 'available' | 'archived'
export type SyncRunStatus = 'queued' | 'running' | 'succeeded' | 'failed'
export interface FolioRecord { id: string; kind: RecordKind; code: string | null; fields: CatalogFields; version: number; createdAt: string; updatedAt: string; syncStatus: SyncStatus; availability: Availability; readonlyFields: string[] }
export interface SyncRecord extends FolioRecord { externalId: string | null }
export interface SyncBaseline { recordId: string; externalId: string | null; version: number; fields: CatalogFields; updatedAt: string }
export interface SourceMapping { kind: RecordKind; sourceSystem: string; sourceTable: string; sourceRecordId: string; recordId: string; externalId: string | null; createdAt: string }
export interface SyncConflict { id: string; recordId: string; fieldName: string; localValue: unknown; externalValue: unknown; baselineValue: unknown; version: number; status: 'open' | 'resolved'; createdAt: string; resolvedAt: string | null; resolution: 'local' | 'external' | null }
export interface SyncRun { id: string; status: SyncRunStatus; actorAuthUserId: string; createdAt: string; startedAt: string | null; finishedAt: string | null; error: string | null }
export interface StoredAttachment extends AttachmentValue { ownerAuthUserId: string; createdAt: string }
export interface RegisterSourceMappingInput extends Omit<SourceMapping, 'createdAt'> { actorAuthUserId?: string; sourceTaskId?: string }
export interface RecordRevision { recordId: string; version: number; fields: CatalogFields; externalId: string | null; source: string; actorAuthUserId: string; createdAt: string }
export interface CreateRecordInput { kind: RecordKind; fields: CatalogFields; actorAuthUserId: string; code?: string | null }
export interface UpdateRecordInput { kind: RecordKind; id: string; fields: CatalogFields; expectedVersion: number; actorAuthUserId: string; confirmDeactivate?: boolean }
export interface SyncRecordInput { kind: RecordKind; fields: CatalogFields; actorAuthUserId: string; id?: string; externalId?: string | null; code?: string | null; expectedVersion?: number; baseline?: CatalogFields }
export interface Repository {
  close(): void
  listRecords(): FolioRecord[]
  getRecord(kind: RecordKind, id: string): FolioRecord
  getSyncRecord(kind: RecordKind, id: string): SyncRecord
  listRecordRevisions(kind: RecordKind, id: string): RecordRevision[]
  findRecordByExternalId(kind: RecordKind, externalId: string): SyncRecord | null
  createRecord(input: CreateRecordInput): FolioRecord
  updateRecord(input: UpdateRecordInput): FolioRecord
  archiveMissingRecord(input: { id: string; expectedVersion: number; actorAuthUserId: string }): FolioRecord
  upsertSyncRecord(input: SyncRecordInput): SyncRecord
  listReferences(id: string): Array<{ id: string; kind: RecordKind; code: string | null; label: string }>
  registerAttachment(attachment: StoredAttachment): void
  assertAttachmentsOwned(actorAuthUserId: string, fields: CatalogFields, existingFields?: CatalogFields): void
  getAttachment(fileToken: string): StoredAttachment | null
  canReadAttachment(actorAuthUserId: string, fileToken: string): boolean
  registerSourceMapping(input: RegisterSourceMappingInput): SourceMapping
  listSourceMappings(): SourceMapping[]
  findRecordBySource(sourceSystem: string, sourceTable: string, sourceRecordId: string, kind?: RecordKind): FolioRecord | null
  getSyncBaseline(recordId: string): SyncBaseline | null
  putSyncBaseline(input: { recordId: string; externalId: string | null; fields: CatalogFields; expectedVersion?: number }): SyncBaseline
  markSyncStatus(recordId: string, input: { status: SyncStatus; error?: string | null; expectedVersion?: number }): SyncRecord
  beginSyncRun(actorAuthUserId: string): SyncRun
  finishSyncRun(id: string, input: { status: Exclude<SyncRunStatus, 'queued' | 'running'>; error?: string | null }): SyncRun
  listSyncRuns(): SyncRun[]
  createSyncConflict(input: { recordId: string; fieldName: string; localValue: unknown; externalValue: unknown; baselineValue: unknown; expectedRecordVersion: number }): SyncConflict
  listSyncConflicts(): SyncConflict[]
  getSyncConflict(id: string): SyncConflict
  resolveSyncConflict(id: string, input: { expectedVersion: number; choice: 'local' | 'external'; actorAuthUserId: string }): SyncConflict
}

type DbRow = Record<string, unknown>
const now = () => new Date().toISOString()
const json = (value: unknown) => JSON.stringify(value)
function parseFields(value: unknown): CatalogFields { return JSON.parse(String(value)) as CatalogFields }
function assertVersion(value: number | undefined) { if (value !== undefined && (!Number.isInteger(value) || value < 1)) throw new HttpError(400, 'version 无效') }
function cleanOptionalCode(value: string | null | undefined) { if (value === undefined || value === null) return null; if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) throw new HttpError(400, '编号无效'); return value.trim() }
function parseRecord(row: DbRow): SyncRecord { return { id: String(row.id), kind: String(row.kind) as RecordKind, code: row.code === null ? null : String(row.code), externalId: row.external_id === null ? null : String(row.external_id), fields: parseFields(row.fields_json), version: Number(row.version), createdAt: String(row.created_at), updatedAt: String(row.updated_at), syncStatus: String(row.sync_status) as SyncStatus, availability: row.availability === 'archived' ? 'archived' : 'available', readonlyFields: [] } }
function publicRecord(row: DbRow, readonlyFields: string[] = []): FolioRecord { const record = parseRecord(row); return { id: record.id, kind: record.kind, code: record.code, fields: record.fields, version: record.version, createdAt: record.createdAt, updatedAt: record.updatedAt, syncStatus: record.syncStatus, availability: record.availability, readonlyFields } }
function parseConflict(row: DbRow): SyncConflict { return { id: String(row.id), recordId: String(row.record_id), fieldName: String(row.field_name), localValue: JSON.parse(String(row.local_value_json)), externalValue: JSON.parse(String(row.external_value_json)), baselineValue: JSON.parse(String(row.baseline_value_json)), version: Number(row.version), status: String(row.status) as 'open' | 'resolved', createdAt: String(row.created_at), resolvedAt: row.resolved_at === null ? null : String(row.resolved_at), resolution: row.resolution === null ? null : String(row.resolution) as 'local' | 'external' } }
function parseRun(row: DbRow): SyncRun { return { id: String(row.id), status: String(row.status) as SyncRunStatus, actorAuthUserId: String(row.actor_auth_user_id), createdAt: String(row.created_at), startedAt: row.started_at === null ? null : String(row.started_at), finishedAt: row.finished_at === null ? null : String(row.finished_at), error: row.error === null ? null : String(row.error) } }

export function createRepository(sqlitePath: string): Repository {
  const db = new DatabaseSync(sqlitePath)
  const catalogVersion = Number((db.prepare('pragma user_version').get() as DbRow).user_version)
  const hasRecordsTable = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='folio_records'").get())
  const hasExistingRecords = hasRecordsTable && Boolean(db.prepare('select 1 from folio_records limit 1').get())
  if (catalogVersion > 3 || catalogVersion !== 3 && hasExistingRecords) {
    db.close()
    throw new Error('Folio 资料库仍使用旧字段；请先执行经核对的 SKU 包装字段离线迁移至 catalog v3')
  }
  db.exec(`
    pragma journal_mode = WAL; pragma foreign_keys = on;
    create table if not exists folio_records (id text primary key, kind text not null check(kind in ('groups','entities','memberships','products','skus','locations')), code text, external_id text unique, fields_json text not null, version integer not null check(version > 0), sync_status text not null check(sync_status in ('pending','synced','conflict','error','missing','uncertain')), availability text not null default 'available' check(availability in ('available','archived')), sync_error text, created_at text not null, updated_at text not null);
    create unique index if not exists idx_folio_records_kind_code on folio_records(kind, code) where code is not null;
    create index if not exists idx_folio_records_kind_updated on folio_records(kind, updated_at desc, id desc);
    create table if not exists folio_source_mappings (source_system text not null, source_table text not null, source_record_id text not null, record_id text not null references folio_records(id), kind text not null, external_id text, created_at text not null, primary key(source_system, source_table, source_record_id, kind));
    create index if not exists idx_folio_source_mappings_record on folio_source_mappings(record_id);
    create table if not exists folio_sync_baselines (record_id text primary key references folio_records(id), external_id text, fields_json text not null, version integer not null check(version > 0), updated_at text not null);
    create table if not exists folio_sync_runs (id text primary key, status text not null check(status in ('queued','running','succeeded','failed')), actor_auth_user_id text not null, created_at text not null, started_at text, finished_at text, error text);
    create unique index if not exists idx_folio_one_active_sync_run on folio_sync_runs(status) where status in ('queued','running');
    create table if not exists folio_sync_conflicts (id text primary key, record_id text not null references folio_records(id), field_name text not null, local_value_json text not null, external_value_json text not null, baseline_value_json text not null, version integer not null check(version > 0), status text not null check(status in ('open','resolved')), resolution text check(resolution in ('local','external')), created_at text not null, resolved_at text);
    create unique index if not exists idx_folio_open_sync_conflict on folio_sync_conflicts(record_id, field_name) where status = 'open';
    create table if not exists folio_attachments (file_token text primary key, name text not null, size integer, type text, owner_auth_user_id text not null, created_at text not null);
    create table if not exists folio_record_revisions (record_id text not null references folio_records(id), version integer not null check(version > 0), fields_json text not null, external_id text, source text not null, actor_auth_user_id text not null, created_at text not null, primary key(record_id, version));
    create table if not exists folio_audit_log (id text primary key, actor_auth_user_id text not null, action text not null, record_id text, metadata_json text not null, created_at text not null);
  `)
  const recordColumns = new Set((db.prepare('pragma table_info(folio_records)').all() as DbRow[]).map((row) => String(row.name)))
  if (!recordColumns.has('availability')) db.exec("alter table folio_records add column availability text not null default 'available' check(availability in ('available','archived'))")
  if (!hasExistingRecords) db.exec('pragma user_version = 3')
  const mappingPrimaryKey = (db.prepare('pragma table_info(folio_source_mappings)').all() as DbRow[]).filter((row) => Number(row.pk) > 0).map((row) => String(row.name))
  if (!mappingPrimaryKey.includes('kind')) {
    db.exec(`begin immediate;
      create table folio_source_mappings_next (source_system text not null, source_table text not null, source_record_id text not null, record_id text not null references folio_records(id), kind text not null, external_id text, created_at text not null, primary key(source_system, source_table, source_record_id, kind));
      insert into folio_source_mappings_next(source_system,source_table,source_record_id,record_id,kind,external_id,created_at) select source_system,source_table,source_record_id,record_id,kind,external_id,created_at from folio_source_mappings;
      drop table folio_source_mappings;
      alter table folio_source_mappings_next rename to folio_source_mappings;
      create index idx_folio_source_mappings_record on folio_source_mappings(record_id);
    commit;`)
  }
  db.prepare("update folio_sync_runs set status='failed',finished_at=?,error='同步进程已重启' where status in ('queued','running')").run(now())
  const selectRecord = 'select * from folio_records where id = ? and kind = ?'
  let transactionDepth = 0
  const transactional = <T>(callback: () => T): T => {
    if (transactionDepth > 0) return callback()
    db.exec('begin immediate'); transactionDepth += 1
    try { const value = callback(); db.exec('commit'); return value } catch (error) { try { db.exec('rollback') } catch { /* Original transaction error remains authoritative. */ } throw error } finally { transactionDepth -= 1 }
  }
  const audit = (actorAuthUserId: string, action: string, recordId: string | null, metadata: Record<string, unknown>) => db.prepare('insert into folio_audit_log(id,actor_auth_user_id,action,record_id,metadata_json,created_at) values(?,?,?,?,?,?)').run(randomUUID(), actorAuthUserId, action, recordId, json(metadata), now())
  const revision = (recordId: string, recordVersion: number, fields: CatalogFields, externalId: string | null, source: string, actorAuthUserId: string) => db.prepare('insert into folio_record_revisions(record_id,version,fields_json,external_id,source,actor_auth_user_id,created_at) values(?,?,?,?,?,?,?)').run(recordId, recordVersion, json(fields), externalId, source, actorAuthUserId, now())
  const requireRecord = (kind: RecordKind, id: string): DbRow => { const row = db.prepare(selectRecord).get(id, kind) as DbRow | undefined; if (!row) throw new HttpError(404, '资料不存在'); return row }
  const skuPackagingFields = ['包装单位', '每包装净含量', '计量单位', '每包装净重', '净重单位'] as const
  const skuPackagingFieldSet = new Set<string>(skuPackagingFields)
  const stokaLockedSkuFields = skuPackagingFields
  const readonlyFieldsFor = (row: DbRow) => {
    if (String(row.kind) !== 'skus') return []
    const mappings = db.prepare("select source_system from folio_source_mappings where record_id=? and kind='skus' and source_table='products'").all(String(row.id)) as DbRow[]
    return [...(mappings.some((mapping) => String(mapping.source_system) === 'stoka') ? stokaLockedSkuFields : []), ...(mappings.length ? ['所属产品'] : [])]
  }
  const presentRecord = (row: DbRow) => publicRecord(row, readonlyFieldsFor(row))
  const assertBoundSkuFactsUnchanged = (record: SyncRecord, fields: CatalogFields) => {
    const locked = readonlyFieldsFor({ id: record.id, kind: record.kind })
    if (locked.includes('所属产品') && json(record.fields['所属产品']) !== json(fields['所属产品'])) throw new HttpError(409, '该规格已被应用使用，调整所属产品请新增规格')
    if (locked.some((field) => skuPackagingFieldSet.has(field) && json(record.fields[field]) !== json(fields[field]))) throw new HttpError(409, '该规格已用于 Stoka，调整包装请新增规格')
  }
  const ensureRelations = (kind: RecordKind, fields: CatalogFields) => { for (const field of getCatalog(kind).fields.filter((value) => value.type === 'link')) { const target = field.target; if (!target) throw new Error('关联字段缺少目标资料类别'); for (const id of fields[field.name] as string[]) { const exists = db.prepare('select 1 from folio_records where id=? and kind=?').get(id, target) as DbRow | undefined; if (!exists) throw new HttpError(400, `${field.name}关联目标不存在`) } } }
  const assertAttachments = (actorAuthUserId: string, fields: CatalogFields, existingFields?: CatalogFields) => { for (const catalog of [getCatalog('groups'), getCatalog('entities'), getCatalog('memberships'), getCatalog('products'), getCatalog('skus'), getCatalog('locations')]) for (const field of catalog.fields.filter((value) => value.type === 'attachment')) for (const value of (fields[field.name] ?? []) as AttachmentValue[]) { const prior = ((existingFields?.[field.name] ?? []) as AttachmentValue[]).find((item) => item.fileToken === value.fileToken); if (prior) { if (json(prior) !== json(value) || !db.prepare('select 1 from folio_attachments where file_token=?').get(value.fileToken)) throw new HttpError(400, '已关联附件不可由客户端改写'); continue } const stored = db.prepare('select * from folio_attachments where file_token=? and owner_auth_user_id=?').get(value.fileToken, actorAuthUserId) as DbRow | undefined; if (!stored) throw new HttpError(400, '附件未登记或无权使用') } }
  const deactivationNeedsConfirmation = (oldFields: CatalogFields, newFields: CatalogFields) => oldFields['资料状态'] !== '停用' && newFields['资料状态'] === '停用'
  const listReferences = (id: string) => (db.prepare('select * from folio_records order by updated_at desc, id desc').all() as DbRow[]).flatMap((row) => { const record = parseRecord(row); const fields = getCatalog(record.kind).fields.filter((field) => field.type === 'link'); return fields.some((field) => (record.fields[field.name] as string[]).includes(id)) ? [{ id: record.id, kind: record.kind, code: record.code, label: String(record.fields[getCatalog(record.kind).nameField] ?? record.code ?? record.id) }] : [] })
  return {
    close: () => db.close(),
    listRecords: () => (db.prepare('select * from folio_records order by kind, updated_at desc, id desc').all() as DbRow[]).map(presentRecord),
    getRecord: (kind, id) => presentRecord(requireRecord(kind, id)),
    getSyncRecord: (kind, id) => parseRecord(requireRecord(kind, id)),
    listRecordRevisions: (kind, id) => { requireRecord(kind, id); return (db.prepare('select * from folio_record_revisions where record_id=? order by version desc').all(id) as DbRow[]).map((row) => ({ recordId: String(row.record_id), version: Number(row.version), fields: parseFields(row.fields_json), externalId: row.external_id === null ? null : String(row.external_id), source: String(row.source), actorAuthUserId: String(row.actor_auth_user_id), createdAt: String(row.created_at) })) },
    findRecordByExternalId: (kind, externalId) => { const row = db.prepare('select * from folio_records where kind=? and external_id=?').get(kind, externalId) as DbRow | undefined; return row ? parseRecord(row) : null },
    createRecord(input) { if (input.kind === 'skus') input = { ...input, fields: normalizeFields('skus', input.fields) }; return transactional(() => { const timestamp = now(); const id = randomUUID(); const code = cleanOptionalCode(input.code); ensureRelations(input.kind, input.fields); assertAttachments(input.actorAuthUserId, input.fields); db.prepare("insert into folio_records(id,kind,code,external_id,fields_json,version,sync_status,availability,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)").run(id, input.kind, code, null, json(input.fields), 1, 'pending', 'available', timestamp, timestamp); revision(id, 1, input.fields, null, 'local-create', input.actorAuthUserId); audit(input.actorAuthUserId, 'create_record', id, { kind: input.kind }); return presentRecord(requireRecord(input.kind, id)) }) },
    updateRecord(input) { if (input.kind === 'skus') input = { ...input, fields: normalizeFields('skus', input.fields) }; assertVersion(input.expectedVersion); return transactional(() => { const existing = requireRecord(input.kind, input.id); const old = parseRecord(existing); if (old.version !== input.expectedVersion) throw new HttpError(409, '资料已被其他操作更新，请刷新后重试'); if (old.syncStatus === 'uncertain') throw new HttpError(409, '同步结果待核对，暂不能修改资料'); assertBoundSkuFactsUnchanged(old, input.fields); ensureRelations(input.kind, input.fields); assertAttachments(input.actorAuthUserId, input.fields, old.fields); const references = deactivationNeedsConfirmation(old.fields, input.fields) ? listReferences(input.id) : []; if (references.length && !input.confirmDeactivate) throw new HttpError(409, '停用前必须确认引用影响'); if (json(old.fields) === json(input.fields)) return presentRecord(existing); const timestamp = now(); const result = db.prepare('update folio_records set fields_json=?, version=version+1, sync_status=?, sync_error=null, updated_at=? where id=? and kind=? and version=?').run(json(input.fields), 'pending', timestamp, input.id, input.kind, input.expectedVersion); if (result.changes !== 1) throw new HttpError(409, '资料已被其他操作更新，请刷新后重试'); revision(input.id, old.version + 1, input.fields, old.externalId, 'local-update', input.actorAuthUserId); audit(input.actorAuthUserId, 'update_record', input.id, { kind: input.kind, deactivated: deactivationNeedsConfirmation(old.fields, input.fields), referenceCount: references.length }); return presentRecord(requireRecord(input.kind, input.id)) }) },
    archiveMissingRecord(input) { assertVersion(input.expectedVersion); return transactional(() => { const row = db.prepare('select * from folio_records where id=?').get(input.id) as DbRow | undefined; if (!row) throw new HttpError(404, '资料不存在'); const record = parseRecord(row); if (record.version !== input.expectedVersion || record.syncStatus !== 'missing' || record.availability !== 'available') throw new HttpError(409, '飞书缺失资料已变化，请刷新后重试'); const timestamp = now(); const result = db.prepare("update folio_records set availability='archived',version=version+1,updated_at=? where id=? and version=? and sync_status='missing' and availability='available'").run(timestamp, record.id, record.version); if (result.changes !== 1) throw new HttpError(409, '飞书缺失资料已变化，请刷新后重试'); revision(record.id, record.version + 1, record.fields, record.externalId, 'feishu-missing-archive', input.actorAuthUserId); audit(input.actorAuthUserId, 'archive_missing_record', record.id, { kind: record.kind }); return presentRecord(requireRecord(record.kind, record.id)) }) },
    upsertSyncRecord(input) { if (input.kind === 'skus') input = { ...input, fields: normalizeFields('skus', input.fields), ...(input.baseline ? { baseline: normalizeFields('skus', input.baseline) } : {}) }; assertVersion(input.expectedVersion); return transactional(() => { const timestamp = now(); const externalId = input.externalId ?? null; let existing: DbRow | undefined; if (input.id) existing = requireRecord(input.kind, input.id); else if (externalId) existing = db.prepare('select * from folio_records where kind=? and external_id=?').get(input.kind, externalId) as DbRow | undefined; ensureRelations(input.kind, input.fields); if (existing) { const record = parseRecord(existing); if (input.expectedVersion !== undefined && record.version !== input.expectedVersion) throw new HttpError(409, '同步记录已变化'); assertBoundSkuFactsUnchanged(record, input.fields); const code = cleanOptionalCode(input.code ?? record.code); const nextExternalId = externalId ?? record.externalId; const changed = json(record.fields) !== json(input.fields) || code !== record.code || nextExternalId !== record.externalId || record.syncStatus !== 'synced' || record.availability !== 'available'; if (changed) { db.prepare("update folio_records set code=?, external_id=?, fields_json=?, version=version+1, sync_status=?, availability='available', sync_error=null, updated_at=? where id=?").run(code, nextExternalId, json(input.fields), 'synced', timestamp, record.id); revision(record.id, record.version + 1, input.fields, nextExternalId, 'feishu-sync', input.actorAuthUserId) } if (input.baseline) this.putSyncBaseline({ recordId: record.id, externalId: nextExternalId, fields: input.baseline }); audit(input.actorAuthUserId, 'sync_update_record', record.id, { kind: input.kind }); return parseRecord(requireRecord(input.kind, record.id)) }
      const id = randomUUID(); db.prepare("insert into folio_records(id,kind,code,external_id,fields_json,version,sync_status,availability,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)").run(id, input.kind, cleanOptionalCode(input.code), externalId, json(input.fields), 1, 'synced', 'available', timestamp, timestamp); revision(id, 1, input.fields, externalId, 'feishu-import', input.actorAuthUserId); if (input.baseline) this.putSyncBaseline({ recordId: id, externalId, fields: input.baseline }); audit(input.actorAuthUserId, 'sync_create_record', id, { kind: input.kind }); return parseRecord(requireRecord(input.kind, id)) }) },
    listReferences,
    registerAttachment(attachment) { if (!attachment.fileToken || !attachment.name || !attachment.ownerAuthUserId) throw new HttpError(400, '附件登记信息无效'); const existing = db.prepare('select * from folio_attachments where file_token=?').get(attachment.fileToken) as DbRow | undefined; if (existing && String(existing.owner_auth_user_id) !== attachment.ownerAuthUserId) throw new HttpError(409, '附件令牌已归属其他账号'); db.prepare('insert into folio_attachments(file_token,name,size,type,owner_auth_user_id,created_at) values(?,?,?,?,?,?) on conflict(file_token) do update set name=excluded.name,size=excluded.size,type=excluded.type').run(attachment.fileToken, attachment.name, attachment.size ?? null, attachment.type ?? null, attachment.ownerAuthUserId, attachment.createdAt) },
    assertAttachmentsOwned: assertAttachments,
    getAttachment(fileToken) { const row = db.prepare('select * from folio_attachments where file_token=?').get(fileToken) as DbRow | undefined; return row ? { fileToken: String(row.file_token), name: String(row.name), ...(row.size === null ? {} : { size: Number(row.size) }), ...(row.type === null ? {} : { type: String(row.type) }), ownerAuthUserId: String(row.owner_auth_user_id), createdAt: String(row.created_at) } : null },
    canReadAttachment(actorAuthUserId, fileToken) { const attachment = db.prepare('select owner_auth_user_id from folio_attachments where file_token=?').get(fileToken) as DbRow | undefined; if (!attachment) return false; if (String(attachment.owner_auth_user_id) === actorAuthUserId) return true; return (db.prepare('select fields_json from folio_records').all() as DbRow[]).some((row) => Object.values(parseFields(row.fields_json)).some((value) => Array.isArray(value) && value.some((item) => typeof item === 'object' && item !== null && (item as AttachmentValue).fileToken === fileToken))) },
    registerSourceMapping(input) { return transactional(() => { requireRecord(input.kind, input.recordId); const current = db.prepare('select * from folio_source_mappings where source_system=? and source_table=? and source_record_id=? and kind=?').get(input.sourceSystem, input.sourceTable, input.sourceRecordId, input.kind) as DbRow | undefined; if (current && String(current.record_id) !== input.recordId) throw new HttpError(409, '来源已映射到其他资料'); const timestamp = now(); db.prepare('insert into folio_source_mappings(source_system,source_table,source_record_id,record_id,kind,external_id,created_at) values(?,?,?,?,?,?,?) on conflict(source_system,source_table,source_record_id,kind) do update set external_id=excluded.external_id').run(input.sourceSystem, input.sourceTable, input.sourceRecordId, input.recordId, input.kind, input.externalId, timestamp); audit(input.actorAuthUserId ?? 'system:source-mapping', 'register_source_mapping', input.recordId, { kind: input.kind, sourceSystem: input.sourceSystem, sourceTable: input.sourceTable, sourceRecordId: input.sourceRecordId, previousRecordId: current ? String(current.record_id) : null, previousExternalId: current?.external_id === null || current === undefined ? null : String(current.external_id), externalId: input.externalId, sourceTaskId: input.sourceTaskId ?? null }); return { kind: input.kind, sourceSystem: input.sourceSystem, sourceTable: input.sourceTable, sourceRecordId: input.sourceRecordId, recordId: input.recordId, externalId: input.externalId, createdAt: current ? String(current.created_at) : timestamp } }) },
    listSourceMappings: () => (db.prepare('select * from folio_source_mappings order by source_system,source_table,source_record_id,kind').all() as DbRow[]).map((row) => ({ kind: String(row.kind) as RecordKind, sourceSystem: String(row.source_system), sourceTable: String(row.source_table), sourceRecordId: String(row.source_record_id), recordId: String(row.record_id), externalId: row.external_id === null ? null : String(row.external_id), createdAt: String(row.created_at) })),
    findRecordBySource(sourceSystem, sourceTable, sourceRecordId, sourceKind) { const inferredKind = sourceKind ?? (sourceTable === 'products' ? 'products' : undefined); const row = inferredKind ? db.prepare('select r.* from folio_source_mappings m join folio_records r on r.id=m.record_id where m.source_system=? and m.source_table=? and m.source_record_id=? and m.kind=?').get(sourceSystem, sourceTable, sourceRecordId, inferredKind) as DbRow | undefined : db.prepare('select r.* from folio_source_mappings m join folio_records r on r.id=m.record_id where m.source_system=? and m.source_table=? and m.source_record_id=?').get(sourceSystem, sourceTable, sourceRecordId) as DbRow | undefined; return row ? presentRecord(row) : null },
    getSyncBaseline(recordId) { const row = db.prepare('select * from folio_sync_baselines where record_id=?').get(recordId) as DbRow | undefined; return row ? { recordId: String(row.record_id), externalId: row.external_id === null ? null : String(row.external_id), fields: parseFields(row.fields_json), version: Number(row.version), updatedAt: String(row.updated_at) } : null },
    putSyncBaseline(input) { assertVersion(input.expectedVersion); return transactional(() => { const existing = this.getSyncBaseline(input.recordId); if (existing) { if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) throw new HttpError(409, '同步基线已变化'); if (existing.externalId === input.externalId && json(existing.fields) === json(input.fields)) return existing; const timestamp = now(); db.prepare('update folio_sync_baselines set external_id=?,fields_json=?,version=version+1,updated_at=? where record_id=?').run(input.externalId, json(input.fields), timestamp, input.recordId); return this.getSyncBaseline(input.recordId)! } db.prepare('insert into folio_sync_baselines(record_id,external_id,fields_json,version,updated_at) values(?,?,?,?,?)').run(input.recordId, input.externalId, json(input.fields), 1, now()); return this.getSyncBaseline(input.recordId)! }) },
    markSyncStatus(recordId, input) { assertVersion(input.expectedVersion); return transactional(() => { const record = db.prepare('select * from folio_records where id=?').get(recordId) as DbRow | undefined; if (!record) throw new HttpError(404, '资料不存在'); if (input.expectedVersion !== undefined && Number(record.version) !== input.expectedVersion) throw new HttpError(409, '同步状态已变化'); if (String(record.sync_status) === input.status && (record.sync_error === null ? null : String(record.sync_error)) === (input.error ?? null)) return parseRecord(record); const result = db.prepare('update folio_records set sync_status=?,sync_error=?,version=version+1,updated_at=? where id=? and version=?').run(input.status, input.error ?? null, now(), recordId, input.expectedVersion ?? Number(record.version)); if (result.changes !== 1) throw new HttpError(409, '同步状态已变化'); return parseRecord(db.prepare('select * from folio_records where id=?').get(recordId) as DbRow) }) },
    beginSyncRun(actorAuthUserId) { return transactional(() => { const id = randomUUID(); const timestamp = now(); try { db.prepare('insert into folio_sync_runs(id,status,actor_auth_user_id,created_at,started_at) values(?,?,?,?,?)').run(id, 'running', actorAuthUserId, timestamp, timestamp) } catch { throw new HttpError(409, '已有同步任务在运行') } return parseRun(db.prepare('select * from folio_sync_runs where id=?').get(id) as DbRow) }) },
    finishSyncRun(id, input) { const result = db.prepare('update folio_sync_runs set status=?,finished_at=?,error=? where id=? and status in (\'queued\',\'running\')').run(input.status, now(), input.error ?? null, id); if (result.changes !== 1) throw new HttpError(409, '同步任务状态已变化'); return parseRun(db.prepare('select * from folio_sync_runs where id=?').get(id) as DbRow) },
    listSyncRuns: () => (db.prepare('select * from folio_sync_runs order by created_at desc,id desc').all() as DbRow[]).map(parseRun),
    createSyncConflict(input) { return transactional(() => { const record = db.prepare('select * from folio_records where id=?').get(input.recordId) as DbRow | undefined; if (!record) throw new HttpError(404, '资料不存在'); if (Number(record.version) !== input.expectedRecordVersion) throw new HttpError(409, '资料已变化，不能写入冲突'); const id = randomUUID(); const timestamp = now(); try { db.prepare('insert into folio_sync_conflicts(id,record_id,field_name,local_value_json,external_value_json,baseline_value_json,version,status,created_at) values(?,?,?,?,?,?,?,?,?)').run(id, input.recordId, input.fieldName, json(input.localValue), json(input.externalValue), json(input.baselineValue), 1, 'open', timestamp) } catch { throw new HttpError(409, '该字段已有待处理冲突') } this.markSyncStatus(input.recordId, { status: 'conflict', expectedVersion: input.expectedRecordVersion }); return this.getSyncConflict(id) }) },
    listSyncConflicts: () => (db.prepare("select * from folio_sync_conflicts where status='open' order by created_at desc,id desc").all() as DbRow[]).map(parseConflict),
    getSyncConflict(id) { const row = db.prepare('select * from folio_sync_conflicts where id=?').get(id) as DbRow | undefined; if (!row) throw new HttpError(404, '同步冲突不存在'); return parseConflict(row) },
    resolveSyncConflict(id, input) {
      return transactional(() => {
        const conflict = this.getSyncConflict(id)
        if (conflict.status !== 'open' || conflict.version !== input.expectedVersion) throw new HttpError(409, '同步冲突已变化')
        const record = db.prepare('select * from folio_records where id=?').get(conflict.recordId) as DbRow | undefined
        if (!record) throw new HttpError(404, '资料不存在')
        const current = parseRecord(record)
        const conflicts = current.kind === 'skus' && skuPackagingFieldSet.has(conflict.fieldName)
          ? (db.prepare(`select * from folio_sync_conflicts where record_id=? and status='open' and field_name in (${skuPackagingFields.map(() => '?').join(',')}) order by field_name`).all(current.id, ...skuPackagingFields) as DbRow[]).map(parseConflict)
          : [conflict]

        // A packaging fact cannot be safely resolved one cell at a time: a
        // remote amount and a local unit can form an invalid intermediate SKU.
        // Every open packaging conflict is therefore checked and resolved in
        // this one transaction, while unrelated conflicts remain open.
        if (!conflicts.length || !conflicts.some((item) => item.id === conflict.id)) throw new HttpError(409, '同步冲突已变化')
        for (const item of conflicts) {
          if (item.status !== 'open' || json(current.fields[item.fieldName]) !== json(item.localValue)) {
            throw new HttpError(409, '资料字段已变化，不能用旧冲突覆盖')
          }
        }

        let fields: CatalogFields = { ...current.fields }
        for (const item of conflicts) {
          fields[item.fieldName] = (input.choice === 'external' ? item.externalValue : item.localValue) as CatalogFields[string]
        }
        if (current.kind === 'skus') fields = normalizeFields('skus', fields)
        assertBoundSkuFactsUnchanged(current, fields)

        const timestamp = now()
        for (const item of conflicts) {
          const result = db.prepare("update folio_sync_conflicts set status='resolved',resolution=?,version=version+1,resolved_at=? where id=? and version=? and status='open'")
            .run(input.choice, timestamp, item.id, item.version)
          if (result.changes !== 1) throw new HttpError(409, '同步冲突已变化')
        }
        const baseline = this.getSyncBaseline(conflict.recordId)
        const nextBaseline: CatalogFields = { ...(baseline?.fields ?? current.fields) }
        for (const item of conflicts) nextBaseline[item.fieldName] = item.externalValue as CatalogFields[string]
        this.putSyncBaseline({ recordId: conflict.recordId, externalId: current.externalId, fields: nextBaseline, expectedVersion: baseline?.version })

        const left = db.prepare("select count(*) as count from folio_sync_conflicts where record_id=? and status='open'").get(conflict.recordId) as DbRow
        const nextStatus: SyncStatus = Number(left.count) > 0 ? 'conflict' : 'pending'
        const update = db.prepare('update folio_records set fields_json=?,version=version+1,sync_status=?,sync_error=null,updated_at=? where id=? and version=?')
          .run(json(fields), nextStatus, timestamp, conflict.recordId, current.version)
        if (update.changes !== 1) throw new HttpError(409, '资料已变化，不能解决冲突')
        revision(conflict.recordId, current.version + 1, fields, current.externalId, 'conflict-resolution', input.actorAuthUserId)
        audit(input.actorAuthUserId, 'resolve_sync_conflict', conflict.recordId, { fieldName: conflict.fieldName, fieldNames: conflicts.map((item) => item.fieldName), choice: input.choice })
        return this.getSyncConflict(id)
      })
    },
  }
}
