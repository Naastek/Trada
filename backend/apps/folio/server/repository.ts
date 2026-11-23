import { catalogFor, normalizeLifecycleStatus, PRODUCT_PACKAGING_FIELDS } from './catalog.js'
import { createConsumerReadiness } from './consumerReadiness.js'
import { createCapabilityPermissions, type CapabilityPermissions } from './capabilityPermissions.js'
import { assertReadModelPermit, type ReadModelStartupPermit } from './readModelPermit.js'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createPrimaryStore, type PrimaryStore } from './primaryStore.js'
import type { AutoNumberKind } from './feishuClient.js'
import { assertPrimaryPermit } from './readModelPermit.js'

import { getCatalog, normalizeFields, type AttachmentValue, type CatalogFields, type RecordKind } from './catalog.js'
import { HttpError } from './httpError.js'
import { createReadModelStore, type ReadModelStore, type ReadModelState } from './readModelStore.js'

export type SyncStatus = 'pending' | 'synced' | 'conflict' | 'error' | 'missing' | 'uncertain'
export type Availability = 'available' | 'archived'
export type SyncRunStatus = 'queued' | 'running' | 'succeeded' | 'failed'
export interface FolioRecord { id: string; kind: RecordKind; code: string | null; fields: CatalogFields; version: number; createdAt: string; updatedAt: string; syncStatus: SyncStatus; availability: Availability; readonlyFields: string[]; legacySkuRecordIds?: string[]; readModelState?: ReadModelState }
export interface ContactRolePhone { role: string; phone: string }
export interface FolioContact { id: string; entityId: string; name: string; phone: string; rolePhones?: ContactRolePhone[]; status: '正常' | '归档'; version: number; createdAt: string; updatedAt: string }
export interface ContactRevision { contact: FolioContact; actorAuthUserId: string; actorDisplayName: string | null; recordedAt: string }
export interface ContactInput { entityId: string; name: string; phone?: string; rolePhones?: unknown; status: '正常' | '归档'; actorAuthUserId: string; actorDisplayName: string | null; confirmDeactivate?: boolean }
export interface SyncRecord extends FolioRecord { externalId: string | null }
export interface SyncBaseline { recordId: string; externalId: string | null; version: number; fields: CatalogFields; updatedAt: string }
export interface SourceMapping { kind: RecordKind; sourceSystem: string; sourceTable: string; sourceRecordId: string; recordId: string; externalId: string | null; createdAt: string }
export interface SyncConflict { id: string; recordId: string; fieldName: string; localValue: unknown; externalValue: unknown; baselineValue: unknown; version: number; status: 'open' | 'resolved'; createdAt: string; resolvedAt: string | null; resolution: 'local' | 'external' | null }
export interface SyncRun { id: string; status: SyncRunStatus; actorAuthUserId: string; createdAt: string; startedAt: string | null; finishedAt: string | null; error: string | null }
export interface StoredAttachment extends AttachmentValue { ownerAuthUserId: string; createdAt: string }
export interface RegisterSourceMappingInput extends Omit<SourceMapping, 'createdAt'> { actorAuthUserId?: string; sourceTaskId?: string }
export interface RecordRevision { recordId: string; version: number; fields: CatalogFields; externalId: string | null; code?: string | null; availability?: Availability; source: string; actorAuthUserId: string; createdAt: string }
export type RecordChangeAction = 'created' | 'updated' | 'synced_from_feishu' | 'deleted' | 'restored' | 'conflict_resolved'
export type RecordChangeOrigin = 'folio' | 'feishu' | 'application' | 'system'
export type RecordChangeEvidence = 'event' | 'snapshot' | 'resolution' | 'local'
export interface RecordChange {
  id: string; recordId: string; kind: RecordKind; record: { id: string; kind: RecordKind; code: string | null; label: string }; version?: number; action: RecordChangeAction
  origin: { system: RecordChangeOrigin; app?: string }
  actor: { authUserId?: string; externalUserId?: { openId?: string; userId?: string; unionId?: string }; displayName: string | null; displayNameSource?: 'directory' }
  occurredAt: string | null; detectedAt: string
  fieldChanges: Array<{ field: string; label: string; before: unknown; after: unknown; beforeKnown: boolean; afterKnown: boolean }>
  evidence: { kind: RecordChangeEvidence; eventId?: string; actionIndex?: number; exactFieldEvidence: boolean; note?: string }
}
export interface RecordChangePage { changes: RecordChange[]; nextCursor?: string }
export interface RecordChangeQuery { kind?: RecordKind; recordId?: string; actor?: string; actorAuthUserIds?: string[]; source?: RecordChangeOrigin; from?: string; to?: string; q?: string; cursor?: string; limit?: number }
export type FolioTaskType = 'feishu_conflict' | 'projection_exception'
export type FolioTaskStatus = 'unassigned' | 'pending' | 'resolved'
export interface FolioTaskEvent { id: string; action: 'created' | 'assigned' | 'transferred' | 'resolved'; actor: { authUserId: string; displayName: string | null }; note?: string; details?: { fromAssignee?: { id: string; displayName: string | null } | null; toAssignee?: { id: string; displayName: string | null }; choice?: 'local' | 'external' | 'folio' | 'source' }; createdAt: string }
export interface FolioTask { id: string; type: FolioTaskType; status: FolioTaskStatus; kind: string; label: string; recordId: string | null; recordKind: RecordKind | null; assignee: { id: string; displayName: string | null } | null; version: number; createdAt: string; updatedAt: string; resolvedAt: string | null; events: FolioTaskEvent[]; readAt: string | null; underlying: Record<string, unknown> }
export interface FolioTaskPage { tasks: FolioTask[]; counts: { pending: number; unread: number }; nextCursor?: string }
export interface TaskProjectionInput { sourceSystem: string; sourceTable: string; sourceRecordId: string; fieldName: string; version: number; baselineVersion: number; recordId: string; recordKind: RecordKind; recordVersion: number; reason: string; createdAt: string }
export interface CreateRecordInput { kind: RecordKind; fields: CatalogFields; actorAuthUserId: string; actorDisplayName?: string | null; code?: string | null }
export interface UpdateRecordInput { kind: RecordKind; id: string; fields: CatalogFields; expectedVersion: number; actorAuthUserId: string; actorDisplayName?: string | null; confirmDeactivate?: boolean; history?: { action: RecordChangeAction; origin: RecordChangeOrigin; app?: string; evidence: RecordChangeEvidence; note?: string } }
export interface SyncRecordInput { kind: RecordKind; fields: CatalogFields; actorAuthUserId: string; id?: string; externalId?: string | null; code?: string | null; expectedVersion?: number; baseline?: CatalogFields; history?: { occurredAt?: string | null; detectedAt?: string; beforeFields: Partial<CatalogFields>; afterFields: Partial<CatalogFields>; note?: string } }
export interface ExternalChangeEvidence {
  kind: RecordKind; externalId: string; eventId: string; actionIndex: number; action: 'record_added' | 'record_edited'
  operator: { openId?: string; userId?: string; unionId?: string } | null; actorName: string | null
  occurredAt: string | null; detectedAt?: string; beforeFields: Partial<CatalogFields>; afterFields: Partial<CatalogFields>; unknownBefore?: string[]; unknownAfter?: string[]; exactFieldEvidence?: boolean; note?: string | null
}
export type DeletionNoticeAction = 'deleted' | 'restored'
export type DeletionStatus = 'deleted' | 'restoring' | 'restore_failed' | 'restored'
export interface DeletionNotice {
  id: string; recordId: string; kind: RecordKind; code: string | null; label: string; action: DeletionNoticeAction
  actorName: string | null; occurredAt: string | null; detectedAt: string; readAt: string | null
  affectedApps: string[]; impact: string[]; status: DeletionStatus; version: number; error: string | null; needsRestoreBinding: boolean
}
export interface DeletionRestoreClaim { notice: Omit<DeletionNotice, 'readAt'>; record: SyncRecord; dependentRecordIds: string[]; externalFields: Record<string, unknown> | null; restoreBlockReason: string | null; restoredExternalId: string | null; restorationBound: boolean }
export interface ExternalDeletionEvidence {
  recordId: string; externalId: string; actorName?: string | null;
  /** Stable identity from an already verified Feishu callback. Null means absent upstream. */
  operator?: { openId?: string; userId?: string; unionId?: string } | null;
  eventId?: string | null; actionIndex?: number | null;
  occurredAt?: string | null; detectedAt?: string; beforeFields?: Record<string, unknown> | null; restoreBlockReason?: string | null
}
export interface Repository {
  readonly unifiedProducts?: boolean
  isAutomaticConsumerSource(app: string, table: string, id: string): boolean
  recordAutomaticConsumerSource(app: string, table: string, id: string): void
  isConsumerBusinessReady(app: string, table: string, id: string): boolean
  recordConsumerBusinessReady(app: string, table: string, id: string, ready: boolean): void
  permissions: CapabilityPermissions
  readonly readModel?: ReadModelStore
  readonly primary?: PrimaryStore
  close(): void
  listContacts(entityId?: string): FolioContact[]
  listContactReferences(entityId: string): Array<{ id: string; name: string }>
  getContact(id: string): FolioContact
  listContactRevisions(id: string): ContactRevision[]
  createContact(input: ContactInput): FolioContact
  updateContact(id: string, expectedVersion: number, input: ContactInput): FolioContact
  getCatalogGrouping(kind: string): string
  setCatalogGrouping(kind: string, field: string): void
  listRecords(): FolioRecord[]
  getRecord(kind: RecordKind, id: string): FolioRecord
  getSyncRecord(kind: RecordKind, id: string): SyncRecord
  listRecordRevisions(kind: RecordKind, id: string): RecordRevision[]
  listRecordChanges(kind: RecordKind, id: string): RecordChange[]
  listHistory(input: RecordChangeQuery): RecordChangePage
  findRecordByExternalId(kind: RecordKind, externalId: string): SyncRecord | null
  createRecord(input: CreateRecordInput): FolioRecord
  updateRecord(input: UpdateRecordInput): FolioRecord
  assignCode(kind: RecordKind, id: string, expectedVersion: number, actorAuthUserId: string): FolioRecord
  recordExternalChangeEvidence(input: ExternalChangeEvidence): void
  recordFeishuWriteReceipt(input: { kind: RecordKind; externalId: string; fields: Partial<CatalogFields> }): void
  recordApplicationConflictResolution(input: { recordId: string; fieldName: string; before: unknown; after: unknown; app: string; choice: 'folio' | 'source'; actorAuthUserId: string; actorDisplayName?: string | null }): void
  archiveMissingRecord(input: { id: string; expectedVersion: number; actorAuthUserId: string }): FolioRecord
  recordExternalDeletionEvidence(input: ExternalDeletionEvidence): DeletionNotice
  confirmExternalDeletionEvidence(id: string): DeletionNotice
  dismissExternalDeletionEvidence(recordId: string, externalId: string): void
  listDeletionNotices(authUserId: string, app: string): DeletionNotice[]
  ackDeletionNotice(eventId: string, authUserId: string, app: string): DeletionNotice
  beginDeletionRestore(id: string, expectedVersion: number, actor: { authUserId: string; displayName: string }): DeletionRestoreClaim
  beginUncertainDeletionRestore(id: string, expectedVersion: number, externalId: string, actor: { authUserId: string; displayName: string }): DeletionRestoreClaim
  markRestoreCreateStarted(id: string): void
  clearRestoreCreateStarted(id: string): void
  recordRestoreExternalReceipt(id: string, externalId: string): void
  markRestoreCreationUncertain(id: string, expectedVersion: number, error: string): DeletionNotice
  bindRestoredExternal(input: { deletionId: string; recordId: string; expectedRecordVersion: number; externalId: string; code: string | null; fields: CatalogFields; actorAuthUserId: string }): SyncRecord
  restoreDependentRecord(input: { deletionId: string; recordId: string; expectedRecordVersion: number; actorAuthUserId: string; actorDisplayName?: string | null }): SyncRecord
  finishDeletionRestore(id: string, expectedVersion: number, actor: { authUserId: string; displayName: string }, error?: string): DeletionNotice
  isKnownDeletedSkuParent(recordId: string): boolean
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
  resolveSyncConflict(id: string, input: { expectedVersion: number; choice: 'local' | 'external'; actorAuthUserId: string; actorDisplayName?: string | null }): SyncConflict
  reconcileProjectionTasks(conflicts: TaskProjectionInput[]): void
  listTasks(input: { authUserId: string; includeProjection: boolean; status?: FolioTaskStatus; assigneeAuthUserId?: string; cursor?: string; limit?: number }): FolioTaskPage
  getTask(id: string, authUserId: string): FolioTask
  assignTask(input: { id: string; expectedVersion: number; assignee: { id: string; displayName: string | null }; actor: { authUserId: string; displayName: string | null }; note?: string }): FolioTask
  transferTask(input: { id: string; expectedVersion: number; assignee: { id: string; displayName: string | null }; actor: { authUserId: string; displayName: string | null }; note?: string }): FolioTask
  markTaskRead(id: string, authUserId: string, expectedVersion: number): void
  resolveProjectionTask(input: { sourceSystem: string; sourceTable: string; sourceRecordId: string; fieldName: string; choice: 'folio' | 'source'; actor: { authUserId: string; displayName: string | null } }): void
}

type DbRow = Record<string, unknown>
const now = () => new Date().toISOString()
const json = (value: unknown) => JSON.stringify(value)
function parseFields(value: unknown): CatalogFields { return JSON.parse(String(value)) as CatalogFields }
function parseContact(row: DbRow): FolioContact { const rolePhones = JSON.parse(String(row.role_phones_json)) as ContactRolePhone[]; return { id: String(row.id), entityId: String(row.entity_id), name: String(row.name), phone: String(row.phone), ...(rolePhones.length ? { rolePhones } : {}), status: normalizeLifecycleStatus(row.status) as FolioContact['status'], version: Number(row.version), createdAt: String(row.created_at), updatedAt: String(row.updated_at) } }
function validateRolePhones(value: unknown): ContactRolePhone[] {
  if (!Array.isArray(value) || value.length > 10) throw new HttpError(400, '每位联系人最多填写 10 个角色电话')
  const roles = new Set<string>()
  return value.map((item) => {
    const role = typeof item?.role === 'string' ? item.role.trim() : ''
    const phone = typeof item?.phone === 'string' ? item.phone.trim() : ''
    if (!role || role.length > 40) throw new HttpError(400, '角色名称须为 1 至 40 个字符')
    const key = role.normalize('NFKC').toLowerCase()
    if (roles.has(key)) throw new HttpError(400, '同一联系人的角色名称不能重复')
    if (!validContactPhone(phone)) throw new HttpError(400, '角色电话无效')
    roles.add(key)
    return { role, phone }
  })
}

const validContactPhone = (phone: string) => /^\+?[0-9][0-9\s-]{5,29}$/.test(phone)

function validateContact(input: ContactInput, current?: FolioContact) {
  input = { ...input, status: normalizeLifecycleStatus(input.status) as ContactInput['status'] }
  if (typeof input.entityId !== 'string' || !input.entityId.trim()) throw new HttpError(400, '所属主体为必填项')
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 200) throw new HttpError(400, '联系人姓名无效')
  const rolePhones = input.rolePhones === undefined ? current?.rolePhones ?? [] : validateRolePhones(input.rolePhones)
  if (input.phone !== undefined && typeof input.phone !== 'string') throw new HttpError(400, '联系电话无效')
  const phone = input.phone?.trim() ?? current?.phone ?? ''
  if ((phone && !validContactPhone(phone)) || (!phone && !rolePhones.length)) throw new HttpError(400, '请填写有效的联系电话或角色电话')
  if (input.status !== '正常' && input.status !== '归档') throw new HttpError(400, '资料状态无效')
  return { entityId: input.entityId.trim(), name: input.name.trim(), phone, rolePhones, status: input.status }
}
function assertVersion(value: number | undefined) { if (value !== undefined && (!Number.isInteger(value) || value < 1)) throw new HttpError(400, 'version 无效') }
function cleanOptionalCode(value: string | null | undefined) { if (value === undefined || value === null) return null; if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) throw new HttpError(400, '编号无效'); return value.trim() }
function lifecycleFields(fields: CatalogFields, kind: RecordKind): CatalogFields {
  const current: CatalogFields = { ...fields, '资料状态': normalizeLifecycleStatus(fields['资料状态']) as CatalogFields[string] }
  if (kind === 'groups') delete current['集团类型']
  return current
}
function parseRecord(row: DbRow): SyncRecord { return { id: String(row.id), kind: String(row.kind) as RecordKind, code: row.code === null ? null : String(row.code), externalId: row.external_id === null ? null : String(row.external_id), fields: lifecycleFields(parseFields(row.fields_json), String(row.kind) as RecordKind), version: Number(row.version), createdAt: String(row.created_at), updatedAt: String(row.updated_at), syncStatus: String(row.sync_status) as SyncStatus, availability: row.availability === 'archived' ? 'archived' : 'available', readonlyFields: [] } }
function publicRecord(row: DbRow, readonlyFields: string[] = []): FolioRecord { const record = parseRecord(row); return { id: record.id, kind: record.kind, code: record.code, fields: record.fields, version: record.version, createdAt: record.createdAt, updatedAt: record.updatedAt, syncStatus: record.syncStatus, availability: record.fields['资料状态'] === '归档' ? 'archived' : record.availability, readonlyFields } }
function parseConflict(row: DbRow): SyncConflict { return { id: String(row.id), recordId: String(row.record_id), fieldName: String(row.field_name), localValue: JSON.parse(String(row.local_value_json)), externalValue: JSON.parse(String(row.external_value_json)), baselineValue: JSON.parse(String(row.baseline_value_json)), version: Number(row.version), status: String(row.status) as 'open' | 'resolved', createdAt: String(row.created_at), resolvedAt: row.resolved_at === null ? null : String(row.resolved_at), resolution: row.resolution === null ? null : String(row.resolution) as 'local' | 'external' } }
function parseRun(row: DbRow): SyncRun { return { id: String(row.id), status: String(row.status) as SyncRunStatus, actorAuthUserId: String(row.actor_auth_user_id), createdAt: String(row.created_at), startedAt: row.started_at === null ? null : String(row.started_at), finishedAt: row.finished_at === null ? null : String(row.finished_at), error: row.error === null ? null : String(row.error) } }
function parseStringArray(value: unknown): string[] { const parsed = JSON.parse(String(value)); return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : [] }
function validNoticeApp(value: string) { return ['folio', 'formdesk', 'stoka', 'richer'].includes(value) }
function changedFields(before: Partial<CatalogFields>, after: Partial<CatalogFields>) {
  const result: { before: Partial<CatalogFields>; after: Partial<CatalogFields> } = { before: {}, after: {} }
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (json(before[field]) === json(after[field])) continue
    if (Object.hasOwn(before, field)) result.before[field] = before[field]
    if (Object.hasOwn(after, field)) result.after[field] = after[field]
  }
  return result
}

export function createRepository(sqlitePath: string, options: { readModel?: 'isolated'; primary?: boolean; primaryPermit?: ReadModelStartupPermit; autoNumberKinds?: readonly AutoNumberKind[] } | { readModel: 'production'; permit: ReadModelStartupPermit; primary?: never; primaryPermit?: never; autoNumberKinds?: never } = {}): Repository {
  if (options.readModel !== undefined && options.readModel !== 'isolated' && options.readModel !== 'production') throw new Error('Unknown read-model mode')
  if (options.readModel === 'isolated' && ['production', 'staging'].includes(process.env.NODE_ENV ?? '')) throw new Error('隔离读取模型禁止在生产或预发环境启用')
  if (options.readModel === 'production') assertReadModelPermit(options.permit, { sqlitePath }); if (options.primaryPermit) assertPrimaryPermit(options.primaryPermit, { sqlitePath }); else if (options.primary && ['production', 'staging'].includes(process.env.NODE_ENV ?? '')) throw new Error('Primary startup permit required')
  const db = new DatabaseSync(sqlitePath)
  if (!options.readModel && !(options.primary && options.primaryPermit) && db.prepare("select 1 from sqlite_master where type='table' and name='folio_read_model_batches'").get()) {
    db.close()
    throw new Error('此资料库已启用读取模型，必须显式使用有许可的 production 或隔离验收模式打开')
  }
  if (options.primary && options.readModel) { db.close(); throw new Error('正式资料模式不能接入只读采集') }
  if (!options.primary && db.prepare("select 1 from sqlite_master where type='table' and name='folio_primary_settings'").get()) {
    db.close(); throw new Error('此资料库已启用 Folio 正式资料模式，禁止重新接入来源写入器')
  }
  const catalogVersion = Number((db.prepare('pragma user_version').get() as DbRow).user_version)
  const hasRecordsTable = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='folio_records'").get())
  const hasExistingRecords = hasRecordsTable && Boolean(db.prepare('select 1 from folio_records limit 1').get())
  const unifiedProducts = catalogVersion === 4
  if (unifiedProducts && (!options.primary || !db.prepare("select 1 from sqlite_master where type='table' and name='folio_legacy_product_skus'").get())) {
    db.close()
    throw new Error('统一产品资料需要完整的正式资料库及历史规格索引')
  }
  if (catalogVersion > 4 || catalogVersion < 3 && hasExistingRecords) {
    db.close()
    throw new Error('Folio 资料库仍使用旧字段；请先执行经核对的 SKU 包装字段离线迁移至 catalog v3')
  }
  db.exec(`
    pragma journal_mode = WAL; pragma foreign_keys = on;
    create table if not exists folio_records (id text primary key, kind text not null check(kind in ('groups','entities','memberships','products','skus','locations')), code text, external_id text unique, fields_json text not null, version integer not null check(version > 0), sync_status text not null check(sync_status in ('pending','synced','conflict','error','missing','uncertain')), availability text not null default 'available' check(availability in ('available','archived')), sync_error text, created_at text not null, updated_at text not null);
    create table if not exists folio_contacts (id text primary key, entity_id text not null references folio_records(id), name text not null, phone text not null, status text not null check(status in ('使用中','停用')), version integer not null check(version > 0), created_at text not null, updated_at text not null);
    create index if not exists idx_folio_contacts_entity on folio_contacts(entity_id, status);
    create table if not exists folio_contact_revisions (contact_id text not null references folio_contacts(id), version integer not null check(version > 0), snapshot_json text not null, actor_auth_user_id text not null, actor_display_name text, recorded_at text not null, primary key(contact_id,version));
    create unique index if not exists idx_folio_records_kind_code on folio_records(kind, code) where code is not null;
    create index if not exists idx_folio_records_kind_updated on folio_records(kind, updated_at desc, id desc);
    create table if not exists folio_source_mappings (source_system text not null, source_table text not null, source_record_id text not null, record_id text not null references folio_records(id), kind text not null, external_id text, created_at text not null, primary key(source_system, source_table, source_record_id, kind));
    create index if not exists idx_folio_source_mappings_record on folio_source_mappings(record_id);
    create table if not exists folio_sync_baselines (record_id text primary key references folio_records(id), external_id text, fields_json text not null, version integer not null check(version > 0), updated_at text not null);
    create table if not exists folio_sync_runs (id text primary key, status text not null check(status in ('queued','running','succeeded','failed')), actor_auth_user_id text not null, created_at text not null, started_at text, finished_at text, error text);
    create unique index if not exists idx_folio_one_active_sync_run on folio_sync_runs(status) where status in ('queued','running');
    create table if not exists folio_sync_conflicts (id text primary key, record_id text not null references folio_records(id), field_name text not null, local_value_json text not null, external_value_json text not null, baseline_value_json text not null, version integer not null check(version > 0), status text not null check(status in ('open','resolved')), resolution text check(resolution in ('local','external')), created_at text not null, resolved_at text);
    create unique index if not exists idx_folio_open_sync_conflict on folio_sync_conflicts(record_id, field_name) where status = 'open';
    create table if not exists folio_tasks (
      id text primary key, source_key text not null unique, type text not null check(type in ('feishu_conflict','projection_exception')),
      status text not null check(status in ('unassigned','pending','resolved')), kind text not null, label text not null,
      record_id text, record_kind text, underlying_json text not null, assignee_auth_user_id text, assignee_display_name text,
      version integer not null check(version > 0), created_at text not null, updated_at text not null, resolved_at text
    );
    create index if not exists idx_folio_tasks_open on folio_tasks(status,updated_at desc,id desc);
    create table if not exists folio_task_events (id text primary key, task_id text not null references folio_tasks(id), action text not null check(action in ('created','assigned','transferred','resolved')), actor_auth_user_id text not null, actor_display_name text, note text, payload_json text not null default '{}', created_at text not null);
    create index if not exists idx_folio_task_events_task on folio_task_events(task_id,created_at,id);
    create table if not exists folio_task_reads (task_id text not null references folio_tasks(id), auth_user_id text not null, task_version integer not null default 0, read_at text not null, primary key(task_id,auth_user_id));
    create table if not exists folio_catalog_grouping (kind text primary key, field text not null);
    create table if not exists folio_attachments (file_token text primary key, name text not null, size integer, type text, owner_auth_user_id text not null, created_at text not null);
    create table if not exists folio_record_revisions (record_id text not null references folio_records(id), version integer not null check(version > 0), fields_json text not null, external_id text, code text, availability text check(availability in ('available','archived')), source text not null, actor_auth_user_id text not null, created_at text not null, primary key(record_id, version));
    create table if not exists folio_record_changes (
      id text primary key, record_id text references folio_records(id), kind text not null,
      external_id text, version integer, action text not null check(action in ('created','updated','synced_from_feishu','deleted','restored','conflict_resolved')),
      origin_system text not null check(origin_system in ('folio','feishu','application','system')), origin_app text,
      actor_auth_user_id text, actor_open_id text, actor_user_id text, actor_union_id text, actor_display_name text,
      occurred_at text, detected_at text not null, before_fields_json text not null, after_fields_json text not null, unknown_before_json text not null default '[]', unknown_after_json text not null default '[]',
      evidence_kind text not null check(evidence_kind in ('event','snapshot','resolution','local')), event_id text, action_index integer,
      exact_field_evidence integer not null check(exact_field_evidence in (0,1)), note text,
      created_at text not null,
      unique(event_id, action_index)
    );
    create index if not exists idx_folio_record_changes_record on folio_record_changes(record_id, detected_at desc, id desc);
    create index if not exists idx_folio_record_changes_external on folio_record_changes(kind, external_id, detected_at desc, id desc) where record_id is null and external_id is not null;
    create table if not exists folio_feishu_write_receipts (id text primary key, kind text not null, external_id text not null, fields_json text not null, created_at text not null, expires_at text not null);
    create index if not exists idx_folio_feishu_write_receipts_lookup on folio_feishu_write_receipts(kind,external_id,expires_at desc);
    create table if not exists folio_audit_log (id text primary key, actor_auth_user_id text not null, action text not null, record_id text, metadata_json text not null, created_at text not null);
    create table if not exists folio_deletion_events (id text primary key, record_id text not null references folio_records(id), kind text not null, external_id text not null, code text, label text not null, action text not null check(action in ('deleted','restored')), status text not null check(status in ('deleted','restoring','restore_failed','restored')), actor_name text, actor_open_id text, actor_user_id text, actor_union_id text, event_id text, action_index integer, occurred_at text, detected_at text not null, confirmed_at text, before_fields_json text, restore_block_reason text, restore_external_id text, restore_create_uncertain_at text, history_change_id text, affected_apps_json text not null, impact_json text not null, error text, version integer not null check(version > 0), created_at text not null, updated_at text not null);
    create unique index if not exists idx_folio_active_deletion_event on folio_deletion_events(record_id) where action='deleted' and status in ('deleted','restoring','restore_failed');
    create table if not exists folio_deletion_dependencies (deletion_id text not null references folio_deletion_events(id), record_id text not null references folio_records(id), primary key(deletion_id,record_id));
    create table if not exists folio_deletion_notice_reads (event_id text not null references folio_deletion_events(id), auth_user_id text not null, app text not null, read_at text not null, primary key(event_id,auth_user_id));
  `)
  const consumerReadiness = createConsumerReadiness(db)
  const contactColumns = db.prepare('pragma table_info(folio_contacts)').all() as DbRow[]
  if (!contactColumns.some((column) => column.name === 'role_phones_json')) db.exec("alter table folio_contacts add column role_phones_json text not null default '[]'")
  const recordColumns = new Set((db.prepare('pragma table_info(folio_records)').all() as DbRow[]).map((row) => String(row.name)))
  if (!recordColumns.has('availability')) db.exec("alter table folio_records add column availability text not null default 'available' check(availability in ('available','archived'))")
  const changeColumns = new Set((db.prepare('pragma table_info(folio_record_changes)').all() as DbRow[]).map((row) => String(row.name)))
  if (!changeColumns.has('unknown_before_json')) db.exec("alter table folio_record_changes add column unknown_before_json text not null default '[]'")
  if (!changeColumns.has('unknown_after_json')) db.exec("alter table folio_record_changes add column unknown_after_json text not null default '[]'")
  const revisionColumns = new Set((db.prepare('pragma table_info(folio_record_revisions)').all() as DbRow[]).map((row) => String(row.name)))
  if (!revisionColumns.has('code')) db.exec('alter table folio_record_revisions add column code text')
  if (!revisionColumns.has('availability')) db.exec("alter table folio_record_revisions add column availability text check(availability in ('available','archived'))")
  const taskEventColumns = new Set((db.prepare('pragma table_info(folio_task_events)').all() as DbRow[]).map((row) => String(row.name)))
  if (!taskEventColumns.has('note')) db.exec('alter table folio_task_events add column note text')
  if (!taskEventColumns.has('payload_json')) db.exec("alter table folio_task_events add column payload_json text not null default '{}'")
  const taskReadColumns = new Set((db.prepare('pragma table_info(folio_task_reads)').all() as DbRow[]).map((row) => String(row.name)))
  if (!taskReadColumns.has('task_version')) db.exec('alter table folio_task_reads add column task_version integer not null default 0')
  const deletionColumns = new Set((db.prepare("select name from pragma_table_info('folio_deletion_events')").all() as DbRow[]).map((row) => String(row.name)))
  if (!deletionColumns.has('actor_open_id')) db.exec('alter table folio_deletion_events add column actor_open_id text')
  if (!deletionColumns.has('actor_user_id')) db.exec('alter table folio_deletion_events add column actor_user_id text')
  if (!deletionColumns.has('actor_union_id')) db.exec('alter table folio_deletion_events add column actor_union_id text')
  if (!deletionColumns.has('event_id')) db.exec('alter table folio_deletion_events add column event_id text')
  if (!deletionColumns.has('action_index')) db.exec('alter table folio_deletion_events add column action_index integer')
  if (!deletionColumns.has('confirmed_at')) db.exec('alter table folio_deletion_events add column confirmed_at text')
  if (!deletionColumns.has('before_fields_json')) db.exec('alter table folio_deletion_events add column before_fields_json text')
  if (!deletionColumns.has('restore_block_reason')) db.exec('alter table folio_deletion_events add column restore_block_reason text')
  if (!deletionColumns.has('restore_external_id')) db.exec('alter table folio_deletion_events add column restore_external_id text')
  if (!deletionColumns.has('restore_create_uncertain_at')) db.exec('alter table folio_deletion_events add column restore_create_uncertain_at text')
  if (!deletionColumns.has('history_change_id')) db.exec('alter table folio_deletion_events add column history_change_id text')
  const deletionReadPrimaryKey = (db.prepare('pragma table_info(folio_deletion_notice_reads)').all() as DbRow[]).filter((row) => Number(row.pk) > 0).map((row) => String(row.name))
  if (deletionReadPrimaryKey.includes('app')) {
    db.exec(`begin immediate;
      create table folio_deletion_notice_reads_next (event_id text not null references folio_deletion_events(id), auth_user_id text not null, app text not null, read_at text not null, primary key(event_id,auth_user_id));
      insert or ignore into folio_deletion_notice_reads_next(event_id,auth_user_id,app,read_at) select event_id,auth_user_id,app,read_at from folio_deletion_notice_reads order by read_at asc;
      drop table folio_deletion_notice_reads;
      alter table folio_deletion_notice_reads_next rename to folio_deletion_notice_reads;
    commit;`)
  }
  if (!hasExistingRecords && !unifiedProducts) db.exec('pragma user_version = 3')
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
  // Older databases may have a current record version without a matching
  // revision row. Preserve only the current observable state; never invent
  // missing historical versions or backdate an actor.
  db.prepare("insert or ignore into folio_record_revisions(record_id,version,fields_json,external_id,code,availability,source,actor_auth_user_id,created_at) select id,version,fields_json,external_id,code,availability,'legacy-current-snapshot','system:folio',updated_at from folio_records").run()
  db.prepare("update folio_sync_runs set status='failed',finished_at=?,error='同步进程已重启' where status in ('queued','running')").run(now())
  db.prepare("update folio_deletion_events set status='restore_failed',error='恢复进程已重启，可安全继续恢复',version=version+1,updated_at=? where action='deleted' and status='restoring'").run(now())
  const selectRecord = 'select * from folio_records where id = ? and kind = ?'
  let transactionDepth = 0
  const transactional = <T>(callback: () => T): T => {
    if (transactionDepth > 0) return callback()
    const outerTransaction = db.isTransaction
    db.exec(outerTransaction ? 'savepoint repository_write' : 'begin immediate'); transactionDepth += 1
    try { const value = callback(); db.exec(outerTransaction ? 'release repository_write' : 'commit'); return value } catch (error) { try { db.exec(outerTransaction ? 'rollback to repository_write; release repository_write' : 'rollback') } catch { /* Original transaction error remains authoritative. */ } throw error } finally { transactionDepth -= 1 }
  }
  const primary = options.primary ? createPrimaryStore(db, options.autoNumberKinds) : undefined
  const readModel = options.readModel ? createReadModelStore(db, transactional) : undefined
  const withReadModelState = <T extends { id: string; availability: Availability }>(record: T): T => {
    const state = readModel?.getState(record.id)
    return state ? { ...record, availability: state.status === 'available' ? record.availability : 'archived', readModelState: state } : record
  }
  const audit = (actorAuthUserId: string, action: string, recordId: string | null, metadata: Record<string, unknown>) => db.prepare('insert into folio_audit_log(id,actor_auth_user_id,action,record_id,metadata_json,created_at) values(?,?,?,?,?,?)').run(randomUUID(), actorAuthUserId, action, recordId, json(metadata), now())
  const revision = (recordId: string, recordVersion: number, fields: CatalogFields, externalId: string | null, source: string, actorAuthUserId: string) => {
    const row = db.prepare('select code,availability from folio_records where id=?').get(recordId) as DbRow | undefined
    const state = readModel?.getState(recordId)
    const availability = state && state.status !== 'available' ? 'archived' : row?.availability === undefined ? null : row.availability as string
    db.prepare('insert into folio_record_revisions(record_id,version,fields_json,external_id,code,availability,source,actor_auth_user_id,created_at) values(?,?,?,?,?,?,?,?,?)')
      .run(recordId, recordVersion, json(fields), externalId, row?.code === undefined ? null : row.code as string | null, availability, source, actorAuthUserId, now())
  }
  const history = (input: {
    recordId: string | null; kind: RecordKind; externalId?: string | null; version?: number; action: RecordChangeAction; origin: RecordChangeOrigin; app?: string | null
    actorAuthUserId?: string | null; actorDisplayName?: string | null; operator?: { openId?: string; userId?: string; unionId?: string } | null
    occurredAt?: string | null; detectedAt?: string; beforeFields: Partial<CatalogFields>; afterFields: Partial<CatalogFields>; unknownBefore?: string[]; unknownAfter?: string[]
    evidence: RecordChangeEvidence; eventId?: string; actionIndex?: number; exact: boolean; note?: string | null
  }) => {
    const id = randomUUID()
    const result = db.prepare('insert into folio_record_changes(id,record_id,kind,external_id,version,action,origin_system,origin_app,actor_auth_user_id,actor_open_id,actor_user_id,actor_union_id,actor_display_name,occurred_at,detected_at,before_fields_json,after_fields_json,unknown_before_json,unknown_after_json,evidence_kind,event_id,action_index,exact_field_evidence,note,created_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) on conflict(event_id,action_index) do nothing')
      .run(id, input.recordId, input.kind, input.externalId ?? null, input.version ?? null, input.action, input.origin, input.app ?? null, input.actorAuthUserId ?? null, input.operator?.openId ?? null, input.operator?.userId ?? null, input.operator?.unionId ?? null, input.actorDisplayName ?? null, input.occurredAt ?? null, input.detectedAt ?? now(), json(input.beforeFields), json(input.afterFields), json(input.unknownBefore ?? []), json(input.unknownAfter ?? []), input.evidence, input.eventId ?? null, input.actionIndex ?? null, input.exact ? 1 : 0, input.note ?? null, now())
    return result.changes === 1 ? id : null
  }
  const change = (row: DbRow, fallback: SyncRecord): RecordChange => {
    const before = JSON.parse(String(row.before_fields_json)) as Record<string, unknown>
    const after = JSON.parse(String(row.after_fields_json)) as Record<string, unknown>
    const unknownBefore = parseStringArray(row.unknown_before_json ?? '[]')
    const unknownAfter = parseStringArray(row.unknown_after_json ?? '[]')
    const fieldNames = [...new Set([...Object.keys(before), ...Object.keys(after), ...unknownBefore, ...unknownAfter])]
    const catalog = getCatalog(fallback.kind)
    const order = new Map(catalog.fields.map((field, index) => [field.name, index]))
    fieldNames.sort((left, right) => (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER) || left.localeCompare(right, 'zh-CN'))
    return {
      id: String(row.id), recordId: fallback.id, kind: fallback.kind, record: { id: fallback.id, kind: fallback.kind, code: fallback.code, label: typeof fallback.fields[getCatalog(fallback.kind).nameField] === 'string' ? String(fallback.fields[getCatalog(fallback.kind).nameField]) : fallback.code ?? fallback.id }, ...(row.version === null ? {} : { version: Number(row.version) }), action: String(row.action) as RecordChangeAction,
      origin: { system: String(row.origin_system) as RecordChangeOrigin, ...(row.origin_app === null ? {} : { app: String(row.origin_app) }) },
      actor: {
        ...(row.actor_auth_user_id === null ? {} : { authUserId: String(row.actor_auth_user_id) }),
        ...([row.actor_open_id, row.actor_user_id, row.actor_union_id].some((value) => value !== null) ? { externalUserId: { ...(row.actor_open_id === null ? {} : { openId: String(row.actor_open_id) }), ...(row.actor_user_id === null ? {} : { userId: String(row.actor_user_id) }), ...(row.actor_union_id === null ? {} : { unionId: String(row.actor_union_id) }) } } : {}),
        displayName: row.actor_display_name === null ? null : String(row.actor_display_name),
      },
      occurredAt: row.occurred_at === null ? null : String(row.occurred_at), detectedAt: String(row.detected_at),
      fieldChanges: fieldNames.map((field) => ({ field, label: field, before: before[field] ?? null, after: after[field] ?? null, beforeKnown: Object.hasOwn(before, field) && !unknownBefore.includes(field), afterKnown: Object.hasOwn(after, field) && !unknownAfter.includes(field) })),
      evidence: { kind: String(row.evidence_kind) as RecordChangeEvidence, ...(row.event_id === null ? {} : { eventId: String(row.event_id) }), ...(row.action_index === null ? {} : { actionIndex: Number(row.action_index) }), exactFieldEvidence: Number(row.exact_field_evidence) === 1, ...(row.note === null ? {} : { note: String(row.note) }) },
    }
  }
  const possibleWriteEcho = (kind: RecordKind, externalId: string, afterFields: Partial<CatalogFields>) => {
    const names = Object.keys(afterFields)
    if (!names.length) return false
    return (db.prepare('select fields_json from folio_feishu_write_receipts where kind=? and external_id=? and expires_at>=? order by created_at desc limit 20').all(kind, externalId, now()) as DbRow[]).some((row) => {
      const expected = parseFields(row.fields_json)
      return names.every((name) => Object.hasOwn(expected, name) && json(expected[name]) === json(afterFields[name]))
    })
  }
  const revisionFallback = (record: SyncRecord, current: RecordRevision, previous: RecordRevision | undefined): RecordChange => {
    const fields = current.version === 1 ? { before: {}, after: current.fields } : changedFields(previous?.fields ?? {}, current.fields)
    const local = current.source.startsWith('local-') || current.source === 'conflict-resolution'
    const feishu = current.source.startsWith('feishu-')
    const origin: RecordChangeOrigin = local ? 'folio' : feishu ? 'feishu' : 'system'
    const action: RecordChangeAction = current.source === 'conflict-resolution' ? 'conflict_resolved' : current.version === 1 ? 'created' : 'updated'
    const actor = current.actorAuthUserId.startsWith('system:') ? { displayName: null } : { authUserId: current.actorAuthUserId, displayName: null }
    return {
      id: `revision:${record.id}:${current.version}`, recordId: record.id, kind: record.kind, record: { id: record.id, kind: record.kind, code: record.code, label: typeof (record.fields[catalogFor(record.kind, unifiedProducts).nameField] ?? record.fields['产品名称']) === 'string' ? String(record.fields[catalogFor(record.kind, unifiedProducts).nameField] ?? record.fields['产品名称']) : record.code ?? record.id }, version: current.version,
      action, origin: { system: origin }, actor, occurredAt: local ? current.createdAt : null, detectedAt: current.createdAt,
      fieldChanges: [...new Set([...Object.keys(fields.before), ...Object.keys(fields.after)])].map((field) => ({ field, label: field, before: fields.before[field] ?? null, after: fields.after[field] ?? null, beforeKnown: Object.hasOwn(fields.before, field), afterKnown: Object.hasOwn(fields.after, field) })),
      evidence: { kind: 'snapshot', exactFieldEvidence: false, note: '历史修订快照；未保存逐次操作者或发生时间' },
    }
  }
  const task = (row: DbRow, authUserId: string): FolioTask => {
    const events = (db.prepare('select * from folio_task_events where task_id=? order by created_at,rowid').all(String(row.id)) as DbRow[]).map((event) => { const details = JSON.parse(String(event.payload_json ?? '{}')) as Record<string, unknown>; return { id: String(event.id), action: String(event.action) as FolioTaskEvent['action'], actor: { authUserId: String(event.actor_auth_user_id), displayName: event.actor_display_name === null ? null : String(event.actor_display_name) }, ...(event.note === null ? {} : { note: String(event.note) }), ...(Object.keys(details).length ? { details: details as FolioTaskEvent['details'] } : {}), createdAt: String(event.created_at) } })
    const read = db.prepare('select read_at from folio_task_reads where task_id=? and auth_user_id=? and task_version=?').get(String(row.id), authUserId, Number(row.version)) as DbRow | undefined
    const underlying = JSON.parse(String(row.underlying_json)) as Record<string, unknown>
    if (row.type === 'feishu_conflict' && typeof underlying.conflictId === 'string') {
      const conflict = db.prepare('select field_name,local_value_json,external_value_json,baseline_value_json,version from folio_sync_conflicts where id=?').get(underlying.conflictId) as DbRow | undefined
      if (conflict) Object.assign(underlying, { fieldName: String(conflict.field_name), conflictVersion: Number(conflict.version), localValue: JSON.parse(String(conflict.local_value_json)), externalValue: JSON.parse(String(conflict.external_value_json)), baselineValue: JSON.parse(String(conflict.baseline_value_json)) })
    }
    return { id: String(row.id), type: String(row.type) as FolioTaskType, status: String(row.status) as FolioTaskStatus, kind: String(row.kind), label: String(row.label), recordId: row.record_id === null ? null : String(row.record_id), recordKind: row.record_kind === null ? null : String(row.record_kind) as RecordKind, assignee: row.assignee_auth_user_id === null ? null : { id: String(row.assignee_auth_user_id), displayName: row.assignee_display_name === null ? null : String(row.assignee_display_name) }, version: Number(row.version), createdAt: String(row.created_at), updatedAt: String(row.updated_at), resolvedAt: row.resolved_at === null ? null : String(row.resolved_at), events, readAt: read ? String(read.read_at) : null, underlying }
  }
  const taskEvent = (taskId: string, action: FolioTaskEvent['action'], actor: { authUserId: string; displayName: string | null }, note?: string, details?: FolioTaskEvent['details']) => db.prepare('insert into folio_task_events(id,task_id,action,actor_auth_user_id,actor_display_name,note,payload_json,created_at) values(?,?,?,?,?,?,?,?)').run(randomUUID(), taskId, action, actor.authUserId, actor.displayName, note ?? null, json(details ?? {}), now())
  const closeTask = (sourceKey: string, actor: { authUserId: string; displayName: string | null }, details?: FolioTaskEvent['details']) => {
    const row = db.prepare("select * from folio_tasks where source_key=? and status!='resolved'").get(sourceKey) as DbRow | undefined
    if (!row) return
    const timestamp = now(); const result = db.prepare("update folio_tasks set status='resolved',version=version+1,updated_at=?,resolved_at=? where id=? and version=? and status!='resolved'").run(timestamp, timestamp, String(row.id), Number(row.version))
    if (result.changes === 1) taskEvent(String(row.id), 'resolved', actor, undefined, details)
  }
  const upsertTask = (input: { sourceKey: string; type: FolioTaskType; kind: string; label: string; recordId: string | null; recordKind: RecordKind | null; underlying: Record<string, unknown> }) => {
    const current = db.prepare('select * from folio_tasks where source_key=?').get(input.sourceKey) as DbRow | undefined
    if (current && current.status !== 'resolved') return String(current.id)
    if (current) {
      const timestamp = now()
      const result = db.prepare("update folio_tasks set type=?,status='unassigned',kind=?,label=?,record_id=?,record_kind=?,underlying_json=?,assignee_auth_user_id=null,assignee_display_name=null,version=version+1,updated_at=?,resolved_at=null where id=? and version=? and status='resolved'")
        .run(input.type, input.kind, input.label, input.recordId, input.recordKind, json(input.underlying), timestamp, String(current.id), Number(current.version))
      if (result.changes !== 1) throw new HttpError(409, '待处理事项已变化，请刷新后重试')
      taskEvent(String(current.id), 'created', { authUserId: 'system:folio', displayName: null })
      return String(current.id)
    }
    const id = randomUUID(); const timestamp = now()
    db.prepare("insert into folio_tasks(id,source_key,type,status,kind,label,record_id,record_kind,underlying_json,version,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?)").run(id, input.sourceKey, input.type, 'unassigned', input.kind, input.label, input.recordId, input.recordKind, json(input.underlying), 1, timestamp, timestamp)
    taskEvent(id, 'created', { authUserId: 'system:folio', displayName: null }); return id
  }
  const requireRecord = (kind: RecordKind, id: string): DbRow => { const row = db.prepare(selectRecord).get(id, kind) as DbRow | undefined; if (!row) throw new HttpError(404, '资料不存在'); return row }
  const requireContact = (id: string) => { const row = db.prepare('select * from folio_contacts where id=?').get(id) as DbRow | undefined; if (!row) throw new HttpError(404, '联系人不存在'); return row }
  const listContactReferences = (entityId: string) => (db.prepare('select id,name from folio_contacts where entity_id=? order by id').all(entityId) as DbRow[]).map((row) => ({ id: String(row.id), name: String(row.name) }))
  const requireContactEntity = (entityId: string, priorEntityId?: string) => {
    const row = db.prepare("select * from folio_records where id=? and kind='entities'").get(entityId) as DbRow | undefined
    if (!row) throw new HttpError(400, '所属主体不存在')
    const entity = withReadModelState(parseRecord(row))
    if (entity.availability === 'archived' || entity.fields['资料状态'] !== '正常') {
      if (entityId !== priorEntityId) throw new HttpError(409, '所属主体已不可用')
    }
  }
  const skuPackagingFields = PRODUCT_PACKAGING_FIELDS
  const skuPackagingFieldSet = new Set<string>(skuPackagingFields)
  const stokaLockedSkuFields = skuPackagingFields
  const readonlyFieldsFor = (row: DbRow) => {
    if (row.kind !== (unifiedProducts ? 'products' : 'skus')) return []
    const mappings = db.prepare("select source_system,source_table,source_record_id from folio_source_mappings where record_id=? and kind=? and source_table='products'").all(String(row.id), String(row.kind)) as DbRow[]
    return [...(mappings.some((mapping) => String(mapping.source_system) === 'stoka' && consumerReadiness.ready('stoka', String(mapping.source_table), String(mapping.source_record_id))) ? stokaLockedSkuFields : []), ...(!unifiedProducts && mappings.length ? ['所属产品'] : [])]
  }
  const legacySkuRecordIds = (productId: string) => unifiedProducts
    ? (db.prepare('select sku_id from folio_legacy_product_skus where product_id=? order by sku_id').all(productId) as DbRow[]).map(row => String(row.sku_id))
    : []
  const presentRecord = (row: DbRow) => {
    const record = withReadModelState(publicRecord(row, readonlyFieldsFor(row)))
    return unifiedProducts && record.kind === 'products' ? { ...record, legacySkuRecordIds: legacySkuRecordIds(record.id) } : record
  }
  const assertBoundSkuFactsUnchanged = (record: SyncRecord, fields: CatalogFields) => {
    const locked = readonlyFieldsFor({ id: record.id, kind: record.kind })
    if (locked.includes('所属产品') && json(record.fields['所属产品']) !== json(fields['所属产品'])) throw new HttpError(409, '该规格已被应用使用，调整所属产品请新增规格')
    if (locked.some((field) => skuPackagingFieldSet.has(field) && json(record.fields[field]) !== json(fields[field]))) throw new HttpError(409, unifiedProducts ? '该产品已用于 Stoka，调整包装请新增产品' : '该规格已用于 Stoka，调整包装请新增规格')
  }
  const ensureRelations = (kind: RecordKind, fields: CatalogFields, prior?: CatalogFields) => { for (const field of getCatalog(kind).fields.filter((value) => value.type === 'link')) { const target = field.target; if (!target) throw new Error('关联字段缺少目标资料类别'); for (const id of fields[field.name] as string[]) { const exists = db.prepare('select availability from folio_records where id=? and kind=?').get(id, target) as DbRow | undefined; if (!exists) throw new HttpError(400, `${field.name}关联目标不存在`); if (exists.availability === 'archived' && !((prior?.[field.name] as string[] | undefined) ?? []).includes(id)) throw new HttpError(409, `${field.name}关联目标已不可用`) } } }
  const assertAttachments = (actorAuthUserId: string, fields: CatalogFields, existingFields?: CatalogFields) => { for (const catalog of [getCatalog('groups'), getCatalog('entities'), getCatalog('memberships'), getCatalog('products'), getCatalog('skus'), getCatalog('locations')]) for (const field of catalog.fields.filter((value) => value.type === 'attachment')) for (const value of (fields[field.name] ?? []) as AttachmentValue[]) { const prior = ((existingFields?.[field.name] ?? []) as AttachmentValue[]).find((item) => item.fileToken === value.fileToken); if (prior) { if (json(prior) !== json(value) || !db.prepare('select 1 from folio_attachments where file_token=?').get(value.fileToken)) throw new HttpError(400, '已关联附件不可由客户端改写'); continue } const stored = db.prepare('select * from folio_attachments where file_token=? and owner_auth_user_id=?').get(value.fileToken, actorAuthUserId) as DbRow | undefined; if (!stored) throw new HttpError(400, '附件未登记或无权使用') } }
  const deactivationNeedsConfirmation = (oldFields: CatalogFields, newFields: CatalogFields) => oldFields['资料状态'] !== '归档' && newFields['资料状态'] === '归档'
  const listReferences = (id: string) => (db.prepare("select * from folio_records where (?=0 or kind!='skus') order by updated_at desc, id desc").all(Number(unifiedProducts)) as DbRow[]).flatMap((row) => { const record = parseRecord(row); const fields = getCatalog(record.kind).fields.filter((field) => field.type === 'link'); return fields.some((field) => (record.fields[field.name] as string[] | undefined)?.includes(id)) ? [{ id: record.id, kind: record.kind, code: record.code, label: String(record.fields[catalogFor(record.kind, unifiedProducts).nameField] ?? record.fields['产品名称'] ?? record.code ?? record.id) }] : [] })
  const activeDeletion = (recordId: string) => db.prepare("select * from folio_deletion_events where record_id=? and action='deleted' and status in ('deleted','restoring','restore_failed') order by created_at desc limit 1").get(recordId) as DbRow | undefined
  const notice = (row: DbRow, readAt: string | null = null): DeletionNotice => ({ id: String(row.id), recordId: String(row.record_id), kind: String(row.kind) as RecordKind, code: row.code === null ? null : String(row.code), label: String(row.label), action: String(row.action) as DeletionNoticeAction, actorName: row.actor_name === null ? null : String(row.actor_name), occurredAt: row.occurred_at === null ? null : String(row.occurred_at), detectedAt: String(row.detected_at), readAt, affectedApps: parseStringArray(row.affected_apps_json), impact: parseStringArray(row.impact_json), status: String(row.status) as DeletionStatus, version: Number(row.version), error: row.error === null ? null : String(row.error), needsRestoreBinding: row.restore_create_uncertain_at !== null && row.restore_create_uncertain_at !== undefined && row.restore_external_id === null })
  const affectedFor = (recordId: string) => {
    const queue = [recordId]; const seen = new Set<string>(); const labels: string[] = []; const apps = new Set<string>(['folio'])
    while (queue.length) {
      const current = queue.shift()!; if (seen.has(current)) continue; seen.add(current)
      for (const mapping of db.prepare('select source_system from folio_source_mappings where record_id=?').all(current) as DbRow[]) if (validNoticeApp(String(mapping.source_system))) apps.add(String(mapping.source_system))
      for (const reference of listReferences(current)) { labels.push(`${getCatalog(reference.kind).label}：${reference.label}`); queue.push(reference.id) }
    }
    return { apps: [...apps].sort(), impact: [...new Set(labels)].sort() }
  }
  const archiveRecord = (record: SyncRecord, reason: string, actor: string) => {
    if (record.availability === 'archived' && record.syncStatus === 'missing') return record
    const timestamp = now()
    db.prepare("update folio_records set availability='archived',sync_status='missing',sync_error=?,version=version+1,updated_at=? where id=? and version=?").run(reason, timestamp, record.id, record.version)
    const updated = db.prepare('select * from folio_records where id=?').get(record.id) as DbRow
    const next = parseRecord(updated)
    revision(next.id, next.version, next.fields, next.externalId, 'feishu-external-deletion', actor)
    return next
  }
  const claimRestore = (id: string, expectedVersion: number, actor: { authUserId: string; displayName: string }, uncertainExternalId?: string): DeletionRestoreClaim => {
    assertVersion(expectedVersion)
    if (!actor.authUserId.trim() || !actor.displayName.trim()) throw new HttpError(400, '恢复操作者无效')
    return transactional(() => {
      const event = db.prepare("select * from folio_deletion_events where id=? and action='deleted'").get(id) as DbRow | undefined
      if (!event || Number(event.version) !== expectedVersion || !['deleted', 'restore_failed'].includes(String(event.status))) throw new HttpError(409, '删除记录已变化，请刷新后重试')
      if (event.restore_block_reason !== null) throw new HttpError(409, String(event.restore_block_reason))
      if (event.restore_create_uncertain_at !== null && !uncertainExternalId) throw new HttpError(409, '飞书恢复新增结果待核对，请先绑定已确认的飞书记录')
      if (uncertainExternalId && (event.restore_create_uncertain_at === null || event.restore_external_id !== null)) throw new HttpError(409, '恢复新增结果不需要重新绑定')
      const record = parseRecord(db.prepare('select * from folio_records where id=?').get(String(event.record_id)) as DbRow)
      const restorationBound = event.restore_external_id !== null && record.availability === 'available' && record.externalId === String(event.restore_external_id)
      if ((!record.externalId || record.externalId !== String(event.external_id)) && !restorationBound) throw new HttpError(409, '删除资料已变化，不能恢复')
      if (record.availability !== 'archived' && !restorationBound) throw new HttpError(409, '删除资料已变化，不能恢复')
      const result = db.prepare("update folio_deletion_events set status='restoring',error=null,version=version+1,updated_at=? where id=? and version=? and status in ('deleted','restore_failed')")
        .run(now(), id, expectedVersion)
      if (result.changes !== 1) throw new HttpError(409, '删除记录已变化，请刷新后重试')
      const claimed = db.prepare('select * from folio_deletion_events where id=?').get(id) as DbRow
      const dependentRecordIds = (db.prepare('select record_id from folio_deletion_dependencies where deletion_id=? order by record_id').all(id) as DbRow[]).map((item) => String(item.record_id))
      audit(actor.authUserId, uncertainExternalId ? 'bind_uncertain_external_deletion_restore' : 'begin_external_deletion_restore', record.id, { deletionId: id, dependentRecordIds, actorDisplayName: actor.displayName, externalId: uncertainExternalId ?? null })
      return { notice: notice(claimed), record, dependentRecordIds, externalFields: event.before_fields_json === null ? null : JSON.parse(String(event.before_fields_json)) as Record<string, unknown>, restoreBlockReason: event.restore_block_reason === null ? null : String(event.restore_block_reason), restoredExternalId: claimed.restore_external_id === null ? null : String(claimed.restore_external_id), restorationBound }
    })
  }
  return {
    unifiedProducts,
    isAutomaticConsumerSource: consumerReadiness.automatic,
    recordAutomaticConsumerSource: consumerReadiness.recordAutomatic,
    isConsumerBusinessReady: consumerReadiness.ready,
    recordConsumerBusinessReady: consumerReadiness.record,
    permissions: createCapabilityPermissions(db),
    ...(readModel ? { readModel } : {}),
    ...(primary ? { primary } : {}),
    listContacts(entityId) {
      const rows = entityId === undefined
        ? db.prepare('select * from folio_contacts order by updated_at desc,id desc').all()
        : db.prepare('select * from folio_contacts where entity_id=? order by updated_at desc,id desc').all(entityId)
      return (rows as DbRow[]).map(parseContact)
    },
    listContactReferences,
    getContact(id) { return parseContact(requireContact(id)) },
    listContactRevisions(id) { requireContact(id); return (db.prepare('select * from folio_contact_revisions where contact_id=? order by version desc').all(id) as DbRow[]).map((row) => ({ contact: JSON.parse(String(row.snapshot_json)) as FolioContact, actorAuthUserId: String(row.actor_auth_user_id), actorDisplayName: row.actor_display_name === null ? null : String(row.actor_display_name), recordedAt: String(row.recorded_at) })) },
    createContact(input) { const fields = validateContact(input); return transactional(() => { requireContactEntity(fields.entityId); const id = randomUUID(); const timestamp = now(); db.prepare('insert into folio_contacts(id,entity_id,name,phone,role_phones_json,status,version,created_at,updated_at) values(?,?,?,?,?,?,1,?,?)').run(id, fields.entityId, fields.name, fields.phone, json(fields.rolePhones), fields.status === '归档' ? '停用' : '使用中', timestamp, timestamp); const contact = parseContact(requireContact(id)); db.prepare('insert into folio_contact_revisions(contact_id,version,snapshot_json,actor_auth_user_id,actor_display_name,recorded_at) values(?,?,?,?,?,?)').run(id, 1, json(contact), input.actorAuthUserId, input.actorDisplayName, timestamp); audit(input.actorAuthUserId, 'create_contact', id, { entityId: fields.entityId }); return contact }) },
    updateContact(id, expectedVersion, input) { assertVersion(expectedVersion); return transactional(() => { const current = parseContact(requireContact(id)); if (current.version !== expectedVersion) throw new HttpError(409, '联系人已变化，请刷新后重试'); const fields = validateContact(input, current); requireContactEntity(fields.entityId, current.entityId); if (current.status === '正常' && fields.status === '归档' && input.confirmDeactivate !== true) throw new HttpError(409, '归档联系人前必须确认影响'); if (fields.entityId === current.entityId && fields.name === current.name && fields.phone === current.phone && json(fields.rolePhones) === json(current.rolePhones ?? []) && fields.status === current.status) return current; const timestamp = now(); const result = db.prepare('update folio_contacts set entity_id=?,name=?,phone=?,role_phones_json=?,status=?,version=version+1,updated_at=? where id=? and version=?').run(fields.entityId, fields.name, fields.phone, json(fields.rolePhones), fields.status === '归档' ? '停用' : '使用中', timestamp, id, expectedVersion); if (result.changes !== 1) throw new HttpError(409, '联系人已变化，请刷新后重试'); const contact = parseContact(requireContact(id)); db.prepare('insert into folio_contact_revisions(contact_id,version,snapshot_json,actor_auth_user_id,actor_display_name,recorded_at) values(?,?,?,?,?,?)').run(id, contact.version, json(contact), input.actorAuthUserId, input.actorDisplayName, timestamp); audit(input.actorAuthUserId, 'update_contact', id, { entityId: fields.entityId, version: contact.version, deactivated: current.status === '正常' && fields.status === '归档' }); return contact }) },
    close: () => db.close(),
    getCatalogGrouping(kind) {
      const row = db.prepare('select field from folio_catalog_grouping where kind=?').get(kind) as { field: string } | undefined
      return row?.field ?? ''
    },
    setCatalogGrouping(kind, field) {
      db.prepare('insert into folio_catalog_grouping(kind, field) values(?, ?) on conflict(kind) do update set field=excluded.field').run(kind, field)
    },
    listRecords: () => (db.prepare("select * from folio_records where (?=0 or kind!='skus') order by kind, updated_at desc, id desc").all(Number(unifiedProducts)) as DbRow[]).map(presentRecord),
    getRecord: (kind, id) => presentRecord(requireRecord(kind, id)),
    getSyncRecord: (kind, id) => withReadModelState(parseRecord(requireRecord(kind, id))),
    listRecordRevisions: (kind, id) => { requireRecord(kind, id); return (db.prepare('select * from folio_record_revisions where record_id=? order by version desc').all(id) as DbRow[]).map((row) => ({ recordId: String(row.record_id), version: Number(row.version), fields: parseFields(row.fields_json), externalId: row.external_id === null ? null : String(row.external_id), ...(row.code === null ? { code: null } : row.code === undefined ? {} : { code: String(row.code) }), ...(row.availability === null || row.availability === undefined ? {} : { availability: String(row.availability) as Availability }), source: String(row.source), actorAuthUserId: String(row.actor_auth_user_id), createdAt: String(row.created_at) })) },
    listRecordChanges: (kind, id) => {
      const record = parseRecord(requireRecord(kind, id))
      const raw = (db.prepare('select * from folio_record_changes where record_id=? or (record_id is null and kind=? and external_id=?) order by detected_at desc,id desc').all(record.id, record.kind, record.externalId) as DbRow[]).map((row) => change(row, record))
      const changes = [...raw]
      const rawVersions = new Set(raw.flatMap((item) => item.version === undefined ? [] : [item.version]))
      const revisions = (db.prepare('select * from folio_record_revisions where record_id=? order by version asc').all(id) as DbRow[]).map((row) => ({ recordId: String(row.record_id), version: Number(row.version), fields: parseFields(row.fields_json), externalId: row.external_id === null ? null : String(row.external_id), source: String(row.source), actorAuthUserId: String(row.actor_auth_user_id), createdAt: String(row.created_at) }))
      for (const [index, revision] of revisions.entries()) {
        if (rawVersions.has(revision.version) || revision.source === 'system-sync-status') continue
        changes.push(revisionFallback(record, revision, revisions[index - 1]))
      }
      const events = changes.filter((item) => item.evidence.kind === 'event' && item.evidence.exactFieldEvidence).sort((left, right) => left.detectedAt.localeCompare(right.detectedAt) || left.id.localeCompare(right.id))
      const snapshots = changes.filter((item) => item.evidence.kind === 'snapshot' && item.origin.system === 'feishu').sort((left, right) => left.detectedAt.localeCompare(right.detectedAt) || left.id.localeCompare(right.id))
      const sameFieldChange = (left: RecordChange['fieldChanges'][number], right: RecordChange['fieldChanges'][number]) => left.field === right.field && left.beforeKnown === right.beforeKnown && left.afterKnown === right.afterKnown && json(left.before) === json(right.before) && json(left.after) === json(right.after)
      const eventMatchesSnapshot = (event: RecordChange, snapshot: RecordChange) => snapshot.fieldChanges.length > 0 && snapshot.fieldChanges.every((field) => event.fieldChanges.some((candidate) => sameFieldChange(candidate, field)))
      const timestamp = (value: string | null) => { const parsed = value === null ? Number.NaN : Date.parse(value); return Number.isFinite(parsed) ? parsed : null }
      const changedSinceEvent = (event: RecordChange, snapshot: RecordChange) => snapshot.fieldChanges.some((field) => event.fieldChanges.some((candidate) => candidate.field === field.field && !sameFieldChange(candidate, field)))
      const hiddenSnapshots = new Set<string>()
      const occurredCandidates = events.flatMap((event) => {
        const occurred = timestamp(event.occurredAt)
        if (occurred === null) return []
        const snapshot = snapshots.find((candidate) => {
          const observed = timestamp(candidate.detectedAt)
          if (observed === null || observed < occurred || !eventMatchesSnapshot(event, candidate)) return false
          // A different observed change to the same field proves this is a later
          // transition, even if its values happen to repeat the earlier event.
          return !snapshots.some((middle) => {
            const middleAt = timestamp(middle.detectedAt)
            return middle.id !== candidate.id && middleAt !== null && middleAt > occurred && middleAt < observed && changedSinceEvent(event, middle)
          })
        })
        return snapshot ? [{ event, snapshot }] : []
      })
      const occurredCounts = new Map<string, number>()
      for (const candidate of occurredCandidates) occurredCounts.set(candidate.snapshot.id, (occurredCounts.get(candidate.snapshot.id) ?? 0) + 1)
      for (const candidate of occurredCandidates) if (occurredCounts.get(candidate.snapshot.id) === 1) hiddenSnapshots.add(candidate.snapshot.id)

      // Callback receipt time never proves that an event and a poll observed the
      // same edit. When Feishu omits occurredAt, retain both explicit evidence.
      return changes.filter((item) => !hiddenSnapshots.has(item.id)).sort((left, right) => right.detectedAt.localeCompare(left.detectedAt) || right.id.localeCompare(left.id))
    },
    listHistory(input) {
      const limit = input.limit === undefined ? 50 : input.limit
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, 'limit 无效')
      const parseTime = (value: string | undefined, label: string) => { if (value === undefined) return undefined; if (!Number.isFinite(Date.parse(value))) throw new HttpError(400, `${label}无效`); return value }
      const from = parseTime(input.from, 'from'); const to = parseTime(input.to, 'to')
      if (from && to && Date.parse(from) > Date.parse(to)) throw new HttpError(400, '时间范围无效')
      let cursor: { detectedAt: string; id: string } | undefined
      if (input.cursor) { try { const decoded = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) as unknown; if (!decoded || typeof decoded !== 'object' || typeof (decoded as { detectedAt?: unknown }).detectedAt !== 'string' || typeof (decoded as { id?: unknown }).id !== 'string') throw new Error('invalid'); cursor = decoded as { detectedAt: string; id: string } } catch { throw new HttpError(400, 'cursor 无效') } }
      const needle = input.q?.trim().toLocaleLowerCase('zh-CN') ?? ''
      const actor = input.actor?.trim() ?? ''
      const actorAuthUserIds = new Set(input.actorAuthUserIds ?? [])
      const records = (db.prepare('select * from folio_records order by id').all() as DbRow[]).map(parseRecord).filter((record) => (!input.kind || record.kind === input.kind) && (!input.recordId || record.id === input.recordId))
      const all = records.flatMap((record) => this.listRecordChanges(record.kind, record.id)).filter((item) => {
        if (input.source && item.origin.system !== input.source) return false
        const detected = Date.parse(item.detectedAt)
        if (from && detected < Date.parse(from) || to && detected > Date.parse(to)) return false
        const actorMatchesStoredValue = [item.actor.authUserId, item.actor.displayName].some((value) => typeof value === 'string' && value.toLocaleLowerCase('zh-CN').includes(actor.toLocaleLowerCase('zh-CN')))
        const actorMatchesDirectory = item.actor.authUserId !== undefined && actorAuthUserIds.has(item.actor.authUserId)
        if (actor && !actorMatchesStoredValue && !actorMatchesDirectory) return false
        if (!needle) return true
        return [item.record.label, item.record.code, item.actor.displayName, item.actor.authUserId, item.origin.system, item.origin.app, ...item.fieldChanges.flatMap((field) => [field.label, typeof field.before === 'string' ? field.before : '', typeof field.after === 'string' ? field.after : ''])].some((value) => typeof value === 'string' && value.toLocaleLowerCase('zh-CN').includes(needle))
      }).sort((left, right) => right.detectedAt.localeCompare(left.detectedAt) || right.id.localeCompare(left.id)).filter((item) => !cursor || item.detectedAt < cursor.detectedAt || item.detectedAt === cursor.detectedAt && item.id < cursor.id)
      const changes = all.slice(0, limit); const last = changes.at(-1)
      return { changes, ...(all.length > changes.length && last ? { nextCursor: Buffer.from(json({ detectedAt: last.detectedAt, id: last.id })).toString('base64url') } : {}) }
    },
    findRecordByExternalId: (kind, externalId) => { const row = db.prepare('select * from folio_records where kind=? and external_id=?').get(kind, externalId) as DbRow | undefined; return row ? withReadModelState(parseRecord(row)) : null },
    createRecord(input) { input = { ...input, fields: lifecycleFields(input.fields, input.kind) }; if (unifiedProducts && input.kind === 'skus') throw new HttpError(404, '产品规格仅保留历史记录'); if (input.kind === 'skus' || unifiedProducts && input.kind === 'products') input = { ...input, fields: normalizeFields(input.kind, input.fields, unifiedProducts) }; return transactional(() => { const timestamp = now(); const id = randomUUID(); const code = !primary ? cleanOptionalCode(input.code) : primary.usesAutoNumber(input.kind) ? null : primary.nextCode(input.kind); ensureRelations(input.kind, input.fields); assertAttachments(input.actorAuthUserId, input.fields); db.prepare("insert into folio_records(id,kind,code,external_id,fields_json,version,sync_status,availability,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)").run(id, input.kind, code, null, json(input.fields), 1, 'pending', 'available', timestamp, timestamp); revision(id, 1, input.fields, null, 'local-create', input.actorAuthUserId); history({ recordId: id, kind: input.kind, version: 1, action: 'created', origin: 'folio', actorAuthUserId: input.actorAuthUserId, actorDisplayName: input.actorDisplayName ?? null, beforeFields: {}, afterFields: input.fields, evidence: 'local', exact: true, detectedAt: timestamp, occurredAt: timestamp }); audit(input.actorAuthUserId, 'create_record', id, { kind: input.kind }); return presentRecord(requireRecord(input.kind, id)) }) },
    assignCode(kind, id, expectedVersion, actorAuthUserId) {
      if (!primary) throw new HttpError(409, '请在 Folio 正式资料模式中补号')
      assertVersion(expectedVersion)
      return transactional(() => {
        const row = requireRecord(kind, id); const old = parseRecord(row)
        if (old.code?.trim()) return presentRecord(row)
        if (old.version !== expectedVersion) throw new HttpError(409, '资料已变化，请刷新后重新核对')
        if (primary.usesAutoNumber(kind)) throw new HttpError(409, '编号由飞书自动生成，请查看备份状态')
        const code = primary.nextCode(kind)
        const changed = db.prepare("update folio_records set code=?,version=version+1,updated_at=? where id=? and kind=? and version=? and (code is null or trim(code)='')").run(code, now(), id, kind, expectedVersion)
        if (changed.changes !== 1) throw new HttpError(409, '资料已变化，请刷新后重新核对')
        revision(id, old.version + 1, old.fields, old.externalId, 'local-update', actorAuthUserId)
        audit(actorAuthUserId, 'assign_record_code', id, { kind })
        return presentRecord(requireRecord(kind, id))
      })
    },
    updateRecord(input) { input = { ...input, fields: lifecycleFields(input.fields, input.kind) }; if (unifiedProducts && input.kind === 'skus') throw new HttpError(404, '产品规格仅保留历史记录'); if (input.kind === 'skus' || unifiedProducts && input.kind === 'products') input = { ...input, fields: normalizeFields(input.kind, input.fields, unifiedProducts) }; assertVersion(input.expectedVersion); return transactional(() => { const existing = requireRecord(input.kind, input.id); const old = parseRecord(existing); if (old.version !== input.expectedVersion) throw new HttpError(409, '资料已被其他操作更新，请刷新后重试'); if (old.syncStatus === 'uncertain') throw new HttpError(409, '同步结果待核对，暂不能修改资料'); if (activeDeletion(old.id)?.status === 'restoring') throw new HttpError(409, '资料正在恢复，暂不能修改'); assertBoundSkuFactsUnchanged(old, input.fields); ensureRelations(input.kind, input.fields, old.fields); assertAttachments(input.actorAuthUserId, input.fields, old.fields); const references = deactivationNeedsConfirmation(old.fields, input.fields) ? listReferences(input.id) : []; const contactReferences = input.kind === 'entities' && deactivationNeedsConfirmation(old.fields, input.fields) ? listContactReferences(input.id) : []; if ((references.length || contactReferences.length) && !input.confirmDeactivate) throw new HttpError(409, '归档前必须确认引用影响'); if (json(old.fields) === json(input.fields)) return presentRecord(existing); const timestamp = now(); const result = db.prepare('update folio_records set fields_json=?, version=version+1, sync_status=?, sync_error=null, updated_at=? where id=? and kind=? and version=?').run(json(input.fields), 'pending', timestamp, input.id, input.kind, input.expectedVersion); if (result.changes !== 1) throw new HttpError(409, '资料已被其他操作更新，请刷新后重试'); revision(input.id, old.version + 1, input.fields, old.externalId, 'local-update', input.actorAuthUserId); const fields = changedFields(old.fields, input.fields); history({ recordId: old.id, kind: old.kind, externalId: old.externalId, version: old.version + 1, action: input.history?.action ?? 'updated', origin: input.history?.origin ?? 'folio', app: input.history?.app, actorAuthUserId: input.actorAuthUserId, actorDisplayName: input.actorDisplayName ?? null, beforeFields: fields.before, afterFields: fields.after, evidence: input.history?.evidence ?? 'local', exact: true, note: input.history?.note, detectedAt: timestamp, occurredAt: timestamp }); audit(input.actorAuthUserId, 'update_record', input.id, { kind: input.kind, deactivated: deactivationNeedsConfirmation(old.fields, input.fields), referenceCount: references.length + contactReferences.length }); return presentRecord(requireRecord(input.kind, input.id)) }) },
    recordExternalChangeEvidence(input) {
      if (!input.externalId || !input.eventId || !Number.isSafeInteger(input.actionIndex) || input.actionIndex < 0) throw new HttpError(400, '飞书变更证据无效')
      const local = this.findRecordByExternalId(input.kind, input.externalId)
      const fields = input.action === 'record_added' ? { before: input.beforeFields, after: input.afterFields } : changedFields(input.beforeFields, input.afterFields)
      const echo = input.action === 'record_edited' && possibleWriteEcho(input.kind, input.externalId, fields.after)
      const note = [input.note, echo ? '与 Folio 飞书写回回执一致，不能证明为独立人工编辑' : null].filter(Boolean).join('；') || null
      history({ recordId: local?.id ?? null, kind: input.kind, externalId: input.externalId, action: input.action === 'record_added' ? 'created' : 'updated', origin: 'feishu', operator: input.operator, actorDisplayName: input.actorName, occurredAt: input.occurredAt, detectedAt: input.detectedAt, beforeFields: fields.before, afterFields: fields.after, unknownBefore: input.unknownBefore, unknownAfter: input.unknownAfter, evidence: 'event', eventId: input.eventId, actionIndex: input.actionIndex, exact: input.exactFieldEvidence ?? true, note })
    },
    recordFeishuWriteReceipt(input) {
      if (!input.externalId.trim() || !Object.keys(input.fields).length) return
      const timestamp = now(); const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString()
      db.prepare('delete from folio_feishu_write_receipts where expires_at<?').run(timestamp)
      db.prepare('insert into folio_feishu_write_receipts(id,kind,external_id,fields_json,created_at,expires_at) values(?,?,?,?,?,?)').run(randomUUID(), input.kind, input.externalId, json(input.fields), timestamp, expiresAt)
    },
    recordApplicationConflictResolution(input) {
      const row = db.prepare('select * from folio_records where id=?').get(input.recordId) as DbRow | undefined
      if (!row) throw new HttpError(404, '资料不存在')
      const record = parseRecord(row)
      const timestamp = now()
      history({ recordId: record.id, kind: record.kind, externalId: record.externalId, version: record.version, action: 'conflict_resolved', origin: 'application', app: input.app, actorAuthUserId: input.actorAuthUserId, actorDisplayName: input.actorDisplayName ?? null, occurredAt: timestamp, detectedAt: timestamp, beforeFields: { [input.fieldName]: input.before as CatalogFields[string] }, afterFields: { [input.fieldName]: input.after as CatalogFields[string] }, evidence: 'resolution', exact: true, note: input.choice === 'folio' ? '应用同步冲突裁决：采用 Folio' : '应用同步冲突裁决：采用应用来源' })
    },
    archiveMissingRecord(input) { assertVersion(input.expectedVersion); return transactional(() => { const row = db.prepare('select * from folio_records where id=?').get(input.id) as DbRow | undefined; if (!row) throw new HttpError(404, '资料不存在'); const record = parseRecord(row); if (record.version !== input.expectedVersion || record.syncStatus !== 'missing' || record.availability !== 'available') throw new HttpError(409, '飞书缺失资料已变化，请刷新后重试'); const timestamp = now(); const result = db.prepare("update folio_records set availability='archived',version=version+1,updated_at=? where id=? and version=? and sync_status='missing' and availability='available'").run(timestamp, record.id, record.version); if (result.changes !== 1) throw new HttpError(409, '飞书缺失资料已变化，请刷新后重试'); revision(record.id, record.version + 1, record.fields, record.externalId, 'feishu-missing-archive', input.actorAuthUserId); audit(input.actorAuthUserId, 'archive_missing_record', record.id, { kind: record.kind }); return presentRecord(requireRecord(record.kind, record.id)) }) },
    recordExternalDeletionEvidence(input) {
      const hasEventId = input.eventId !== null && input.eventId !== undefined
      const hasActionIndex = input.actionIndex !== null && input.actionIndex !== undefined
      if (hasEventId !== hasActionIndex || (hasEventId && (!input.eventId?.trim() || !Number.isSafeInteger(input.actionIndex) || input.actionIndex! < 0))) throw new HttpError(400, '飞书删除事件身份无效')
      return transactional(() => {
        const row = db.prepare('select * from folio_records where id=?').get(input.recordId) as DbRow | undefined
        if (!row) throw new HttpError(404, '资料不存在')
        const record = parseRecord(row)
        if (!record.externalId || record.externalId !== input.externalId) throw new HttpError(409, '飞书缺失证据已变化，请重新同步')
        const existing = activeDeletion(record.id)
        if (existing) {
          const incomingIdentity = hasEventId && hasActionIndex
          const storedIdentityPart = existing.event_id !== null || existing.action_index !== null
          const sameIdentity = incomingIdentity && storedIdentityPart && String(existing.event_id) === input.eventId && Number(existing.action_index) === input.actionIndex
          // Never compose eventId/operator fields from two callbacks. A later
          // verified event is useful only when this deletion has no source event,
          // or it is the exact same event/action. A partial legacy identity is
          // already ambiguous, so it must not be completed from another event.
          if (incomingIdentity && storedIdentityPart && !sameIdentity) {
            audit('system:feishu', 'ignore_external_deletion_evidence_identity_conflict', record.id, { deletionId: String(existing.id), eventId: input.eventId, actionIndex: input.actionIndex })
            return notice(existing)
          }
          db.prepare('update folio_deletion_events set actor_name=coalesce(actor_name,?),actor_open_id=coalesce(actor_open_id,?),actor_user_id=coalesce(actor_user_id,?),actor_union_id=coalesce(actor_union_id,?),event_id=coalesce(event_id,?),action_index=coalesce(action_index,?),occurred_at=coalesce(occurred_at,?),before_fields_json=coalesce(before_fields_json,?),restore_block_reason=coalesce(restore_block_reason,?),updated_at=? where id=?')
            .run(input.actorName ?? null, input.operator?.openId ?? null, input.operator?.userId ?? null, input.operator?.unionId ?? null, input.eventId ?? null, input.actionIndex ?? null, input.occurredAt ?? null, input.beforeFields ? json(input.beforeFields) : null, input.restoreBlockReason ?? null, now(), String(existing.id))
          // Polling may confirm deletion before its verified callback arrives. Link
          // this exact deletion event to its already-written history and only fill
          // evidence that was previously unknown; never overwrite a prior proof.
          if (existing.confirmed_at !== null && existing.history_change_id !== null && incomingIdentity) {
            db.prepare(`update folio_record_changes set actor_open_id=coalesce(actor_open_id,?),actor_user_id=coalesce(actor_user_id,?),actor_union_id=coalesce(actor_union_id,?),actor_display_name=coalesce(actor_display_name,?),occurred_at=coalesce(occurred_at,?),event_id=coalesce(event_id,?),action_index=coalesce(action_index,?),evidence_kind='event',note='已验证飞书删除事件经逐条复核后归档；字段快照可能不完整' where id=? and action='deleted' and origin_system='feishu'`)
              .run(input.operator?.openId ?? null, input.operator?.userId ?? null, input.operator?.unionId ?? null, input.actorName ?? null, input.occurredAt ?? null, input.eventId ?? null, input.actionIndex ?? null, String(existing.history_change_id))
          }
          return notice(db.prepare('select * from folio_deletion_events where id=?').get(String(existing.id)) as DbRow)
        }
        const id = randomUUID(); const timestamp = input.detectedAt ?? now(); const affected = affectedFor(record.id)
        const label = String(record.fields[catalogFor(record.kind, unifiedProducts).nameField] ?? record.fields['产品名称'] ?? record.code ?? record.id)
        db.prepare('insert into folio_deletion_events(id,record_id,kind,external_id,code,label,action,status,actor_name,actor_open_id,actor_user_id,actor_union_id,event_id,action_index,occurred_at,detected_at,confirmed_at,before_fields_json,restore_block_reason,restore_external_id,history_change_id,affected_apps_json,impact_json,error,version,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(id, record.id, record.kind, record.externalId, record.code, label, 'deleted', 'deleted', input.actorName ?? null, input.operator?.openId ?? null, input.operator?.userId ?? null, input.operator?.unionId ?? null, input.eventId ?? null, input.actionIndex ?? null, input.occurredAt ?? null, timestamp, null, input.beforeFields ? json(input.beforeFields) : null, input.restoreBlockReason ?? null, null, null, json(affected.apps), json(affected.impact), '等待飞书逐条复核删除结果', 1, timestamp, timestamp)
        audit('system:feishu', 'record_external_deletion_evidence', record.id, { kind: record.kind, externalId: record.externalId, eventId: input.eventId ?? null, actionIndex: input.actionIndex ?? null, actorName: input.actorName ?? null, occurredAt: input.occurredAt ?? null, hasBeforeFields: Boolean(input.beforeFields) })
        return notice(db.prepare('select * from folio_deletion_events where id=?').get(id) as DbRow)
      })
    },
    confirmExternalDeletionEvidence(id) {
      return transactional(() => {
        const event = db.prepare("select * from folio_deletion_events where id=? and action='deleted'").get(id) as DbRow | undefined
        if (!event) throw new HttpError(409, '删除证据已变化，请重新同步')
        if (event.confirmed_at !== null) return notice(event)
        const record = parseRecord(db.prepare('select * from folio_records where id=?').get(String(event.record_id)) as DbRow)
        if (!record.externalId || record.externalId !== String(event.external_id)) throw new HttpError(409, '资料来源已变化，不能应用删除')
        const timestamp = now(); const archived = archiveRecord(record, '飞书逐条复核确认来源记录已删除，已退出可用资料', 'system:feishu')
        const eventBefore = event.before_fields_json === null ? {} : JSON.parse(String(event.before_fields_json)) as Partial<CatalogFields>
        const operator = [event.actor_open_id, event.actor_user_id, event.actor_union_id].some((value) => value !== null)
          ? { ...(event.actor_open_id === null ? {} : { openId: String(event.actor_open_id) }), ...(event.actor_user_id === null ? {} : { userId: String(event.actor_user_id) }), ...(event.actor_union_id === null ? {} : { unionId: String(event.actor_union_id) }) }
          : null
        const hasVerifiedEvent = event.event_id !== null && event.action_index !== null
        const historyChangeId = history({ recordId: archived.id, kind: archived.kind, externalId: String(event.external_id), version: archived.version, action: 'deleted', origin: 'feishu', operator, actorDisplayName: event.actor_name === null ? null : String(event.actor_name), occurredAt: event.occurred_at === null ? null : String(event.occurred_at), detectedAt: String(event.detected_at), beforeFields: eventBefore, afterFields: {}, evidence: hasVerifiedEvent ? 'event' : 'snapshot', eventId: hasVerifiedEvent ? String(event.event_id) : undefined, actionIndex: hasVerifiedEvent ? Number(event.action_index) : undefined, exact: false, note: hasVerifiedEvent ? '已验证飞书删除事件经逐条复核后归档；字段快照可能不完整' : '飞书来源删除已逐条复核后归档；未收到已验证删除事件字段证据' })
        if (!historyChangeId) throw new HttpError(409, '删除历史证据已变化，请重新同步')
        db.prepare('update folio_deletion_events set history_change_id=? where id=? and history_change_id is null').run(historyChangeId, id)
        const dependentIds: string[] = []
        if (archived.kind === 'products') {
          for (const reference of listReferences(archived.id).filter((item) => item.kind === 'skus')) {
            const dependent = parseRecord(db.prepare('select * from folio_records where id=?').get(reference.id) as DbRow)
            // A pre-existing archive has an independent lifecycle. Only records
            // made unavailable by this confirmed parent deletion are eligible for
            // the matching automatic restore.
            if (dependent.availability !== 'available') continue
            const archivedDependent = archiveRecord(dependent, '所属产品已在飞书删除，规格保留历史关联并退出可用资料', 'system:feishu')
            history({ recordId: archivedDependent.id, kind: archivedDependent.kind, externalId: archivedDependent.externalId, version: archivedDependent.version, action: 'deleted', origin: 'system', occurredAt: timestamp, detectedAt: timestamp, beforeFields: { 可用状态: '正常' }, afterFields: { 可用状态: '已归档' }, evidence: 'resolution', exact: true, note: '所属产品经飞书删除确认，规格已由系统归档' })
            db.prepare('insert or ignore into folio_deletion_dependencies(deletion_id,record_id) values(?,?)').run(id, dependent.id)
            dependentIds.push(dependent.id)
          }
        }
        db.prepare("update folio_deletion_events set confirmed_at=?,error='飞书逐条复核确认来源记录已删除',updated_at=? where id=? and confirmed_at is null").run(timestamp, timestamp, id)
        audit('system:feishu', 'confirm_external_deletion_evidence', record.id, { deletionId: id, kind: record.kind, externalId: record.externalId, dependentRecordIds: dependentIds })
        return notice(db.prepare('select * from folio_deletion_events where id=?').get(id) as DbRow)
      })
    },
    dismissExternalDeletionEvidence(recordId, externalId) {
      transactional(() => {
        const event = db.prepare("select * from folio_deletion_events where record_id=? and external_id=? and action='deleted' and confirmed_at is null order by created_at desc limit 1").get(recordId, externalId) as DbRow | undefined
        if (!event) return
        db.prepare("update folio_deletion_events set status='restored',error='逐条复核发现飞书记录仍存在，未应用删除',version=version+1,updated_at=? where id=? and version=? and confirmed_at is null").run(now(), String(event.id), Number(event.version))
        audit('system:feishu', 'dismiss_external_deletion_evidence', recordId, { deletionId: event.id, externalId })
      })
    },
    listDeletionNotices(authUserId, app) {
      if (!authUserId.trim() || !validNoticeApp(app)) throw new HttpError(400, '删除通知查询无效')
      return (db.prepare("select e.*,r.read_at from folio_deletion_events e left join folio_deletion_notice_reads r on r.event_id=e.id and r.auth_user_id=? where instr(e.affected_apps_json, ?) > 0 and e.confirmed_at is not null order by e.detected_at desc,e.id desc").all(authUserId, `"${app}"`) as DbRow[]).map((row) => notice(row, row.read_at === null || row.read_at === undefined ? null : String(row.read_at)))
    },
    ackDeletionNotice(eventId, authUserId, app) {
      if (!authUserId.trim() || !validNoticeApp(app)) throw new HttpError(400, '删除通知确认无效')
      return transactional(() => {
        const event = db.prepare('select * from folio_deletion_events where id=?').get(eventId) as DbRow | undefined
        if (!event || !parseStringArray(event.affected_apps_json).includes(app)) throw new HttpError(404, '删除通知不存在')
        db.prepare('insert into folio_deletion_notice_reads(event_id,auth_user_id,app,read_at) values(?,?,?,?) on conflict(event_id,auth_user_id) do nothing').run(eventId, authUserId, app, now())
        const read = db.prepare('select read_at from folio_deletion_notice_reads where event_id=? and auth_user_id=?').get(eventId, authUserId) as DbRow
        return notice(event, String(read.read_at))
      })
    },
    beginDeletionRestore: claimRestore,
    beginUncertainDeletionRestore(id, expectedVersion, externalId, actor) { if (!externalId.trim()) throw new HttpError(400, '飞书记录编号无效'); return claimRestore(id, expectedVersion, actor, externalId) },
    markRestoreCreateStarted(id) { transactional(() => { const result = db.prepare("update folio_deletion_events set restore_create_uncertain_at=coalesce(restore_create_uncertain_at,?),updated_at=? where id=? and action='deleted' and status='restoring' and restore_external_id is null").run(now(), now(), id); if (result.changes !== 1) throw new HttpError(409, '恢复创建状态已变化') }) },
    clearRestoreCreateStarted(id) { transactional(() => { db.prepare("update folio_deletion_events set restore_create_uncertain_at=null,updated_at=? where id=? and action='deleted' and status='restoring' and restore_external_id is null").run(now(), id) }) },
    recordRestoreExternalReceipt(id, externalId) { if (!externalId.trim()) throw new HttpError(400, '飞书恢复回执无效'); transactional(() => { const result = db.prepare("update folio_deletion_events set restore_external_id=?,restore_create_uncertain_at=null,updated_at=? where id=? and action='deleted' and status='restoring' and restore_external_id is null").run(externalId, now(), id); if (result.changes !== 1) { const event = db.prepare('select restore_external_id,status from folio_deletion_events where id=?').get(id) as DbRow | undefined; if (!event || String(event.status) !== 'restoring' || String(event.restore_external_id) !== externalId) throw new HttpError(409, '恢复回执已变化') } }) },
    markRestoreCreationUncertain(id, expectedVersion, error) { assertVersion(expectedVersion); return transactional(() => { const result = db.prepare("update folio_deletion_events set status='restore_failed',error=?,restore_create_uncertain_at=?,version=version+1,updated_at=? where id=? and version=? and status='restoring' and restore_external_id is null").run(error, now(), now(), id, expectedVersion); if (result.changes !== 1) throw new HttpError(409, '恢复任务已变化'); return notice(db.prepare('select * from folio_deletion_events where id=?').get(id) as DbRow) }) },
    bindRestoredExternal(input) {
      return transactional(() => {
        const event = db.prepare("select * from folio_deletion_events where id=? and status='restoring'").get(input.deletionId) as DbRow | undefined
        if (!event || String(event.record_id) !== input.recordId) throw new HttpError(409, '恢复任务已变化')
        const row = db.prepare('select * from folio_records where id=?').get(input.recordId) as DbRow | undefined
        if (!row) throw new HttpError(404, '资料不存在')
        const record = parseRecord(row)
        if (record.version !== input.expectedRecordVersion || record.availability !== 'archived') throw new HttpError(409, '资料已变化，不能写入恢复结果')
        const fields = record.kind === 'skus' ? normalizeFields('skus', input.fields) : input.fields
        if (json(fields) !== json(record.fields)) throw new HttpError(409, '恢复资料内容已变化，请重新开始')
        db.prepare("update folio_records set external_id=?,code=?,sync_status='synced',availability='available',sync_error=null,version=version+1,updated_at=? where id=? and version=?").run(input.externalId, cleanOptionalCode(input.code), now(), record.id, record.version)
        const updated = parseRecord(db.prepare('select * from folio_records where id=?').get(record.id) as DbRow)
        revision(updated.id, updated.version, updated.fields, updated.externalId, 'feishu-restore-create', input.actorAuthUserId)
        this.putSyncBaseline({ recordId: updated.id, externalId: updated.externalId, fields: updated.fields })
        db.prepare('update folio_source_mappings set external_id=? where record_id=?').run(updated.externalId, updated.id)
        db.prepare("update folio_deletion_events set restore_external_id=?,updated_at=? where id=? and status='restoring'").run(updated.externalId, now(), input.deletionId)
        audit(input.actorAuthUserId, 'bind_restored_external_record', updated.id, { deletionId: input.deletionId, previousExternalId: record.externalId, externalId: updated.externalId, sourceMappingsUpdated: true })
        return updated
      })
    },
    restoreDependentRecord(input) {
      return transactional(() => {
        const event = db.prepare("select 1 from folio_deletion_events where id=? and status='restoring'").get(input.deletionId)
        const dependency = db.prepare('select 1 from folio_deletion_dependencies where deletion_id=? and record_id=?').get(input.deletionId, input.recordId)
        if (!event || !dependency) throw new HttpError(409, '恢复关联已变化')
        const row = db.prepare('select * from folio_records where id=?').get(input.recordId) as DbRow | undefined
        if (!row) throw new HttpError(404, '关联资料不存在')
        const record = parseRecord(row)
        if (record.availability === 'available' && record.syncStatus === 'synced') return record
        if (record.version !== input.expectedRecordVersion || record.availability !== 'archived') throw new HttpError(409, '关联资料已变化，不能恢复')
        db.prepare("update folio_records set availability='available',sync_status='synced',sync_error=null,version=version+1,updated_at=? where id=? and version=?").run(now(), record.id, record.version)
        const updated = parseRecord(db.prepare('select * from folio_records where id=?').get(record.id) as DbRow)
        revision(updated.id, updated.version, updated.fields, updated.externalId, 'feishu-restore-dependency', input.actorAuthUserId)
        const timestamp = now()
        history({ recordId: updated.id, kind: updated.kind, externalId: updated.externalId, version: updated.version, action: 'restored', origin: 'system', actorAuthUserId: input.actorAuthUserId, actorDisplayName: input.actorDisplayName ?? null, occurredAt: timestamp, detectedAt: timestamp, beforeFields: { 可用状态: '已归档' }, afterFields: { 可用状态: '正常' }, evidence: 'resolution', exact: true, note: '所属产品恢复后，规格已由系统恢复' })
        audit(input.actorAuthUserId, 'restore_dependent_record', updated.id, { deletionId: input.deletionId })
        return updated
      })
    },
    finishDeletionRestore(id, expectedVersion, actor, error) {
      assertVersion(expectedVersion)
      return transactional(() => {
        const event = db.prepare("select * from folio_deletion_events where id=? and action='deleted'").get(id) as DbRow | undefined
        if (!event || Number(event.version) !== expectedVersion || String(event.status) !== 'restoring') throw new HttpError(409, '恢复任务已变化')
        const timestamp = now()
        if (error) {
          db.prepare("update folio_deletion_events set status='restore_failed',error=?,version=version+1,updated_at=? where id=? and version=? and status='restoring'").run(error, timestamp, id, expectedVersion)
          audit(actor.authUserId, 'fail_external_deletion_restore', String(event.record_id), { deletionId: id, error })
          return notice(db.prepare('select * from folio_deletion_events where id=?').get(id) as DbRow)
        }
        db.prepare("update folio_deletion_events set status='restored',error=null,version=version+1,updated_at=? where id=? and version=? and status='restoring'").run(timestamp, id, expectedVersion)
        const restoredRecord = parseRecord(db.prepare('select * from folio_records where id=?').get(String(event.record_id)) as DbRow)
        history({ recordId: restoredRecord.id, kind: restoredRecord.kind, externalId: restoredRecord.externalId, version: restoredRecord.version, action: 'restored', origin: 'folio', actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName, occurredAt: timestamp, detectedAt: timestamp, beforeFields: {}, afterFields: restoredRecord.fields, evidence: 'resolution', exact: true, note: '已完成飞书删除资料恢复' })
        const restoredId = randomUUID()
        db.prepare("insert into folio_deletion_events(id,record_id,kind,external_id,code,label,action,status,actor_name,occurred_at,detected_at,confirmed_at,before_fields_json,restore_block_reason,restore_external_id,affected_apps_json,impact_json,error,version,created_at,updated_at) values(?,?,?,?,?,?,?,'restored',?,?,?,?,null,null,?,?,?,null,1,?,?)")
          .run(restoredId, String(event.record_id), String(event.kind), String(event.external_id), event.code === null ? null : String(event.code), String(event.label), 'restored', actor.displayName, timestamp, timestamp, timestamp, event.restore_external_id === null ? null : String(event.restore_external_id), String(event.affected_apps_json), String(event.impact_json), timestamp, timestamp)
        audit(actor.authUserId, 'finish_external_deletion_restore', String(event.record_id), { deletionId: id, restoredNoticeId: restoredId, actorDisplayName: actor.displayName })
        return notice(db.prepare('select * from folio_deletion_events where id=?').get(restoredId) as DbRow)
      })
    },
    isKnownDeletedSkuParent(recordId) {
      const row = db.prepare('select * from folio_records where id=? and kind=\'skus\'').get(recordId) as DbRow | undefined
      if (!row) return false
      const sku = parseRecord(row)
      return (sku.fields['所属产品'] as string[]).some((productId) => Boolean(activeDeletion(productId)))
    },
    upsertSyncRecord(input) { input = { ...input, fields: lifecycleFields(input.fields, input.kind) }; if (input.kind === 'skus') input = { ...input, fields: normalizeFields('skus', input.fields), ...(input.baseline ? { baseline: normalizeFields('skus', input.baseline) } : {}) }; assertVersion(input.expectedVersion); return transactional(() => { const timestamp = now(); const externalId = input.externalId ?? null; let existing: DbRow | undefined; if (input.id) existing = requireRecord(input.kind, input.id); else if (externalId) existing = db.prepare('select * from folio_records where kind=? and external_id=?').get(input.kind, externalId) as DbRow | undefined; ensureRelations(input.kind, input.fields, existing ? parseRecord(existing).fields : undefined); if (existing) { const record = parseRecord(existing); if (activeDeletion(record.id)?.status === 'restoring') throw new HttpError(409, '资料正在恢复，暂不能同步写入'); if (input.expectedVersion !== undefined && record.version !== input.expectedVersion) throw new HttpError(409, '同步记录已变化'); assertBoundSkuFactsUnchanged(record, input.fields); const code = cleanOptionalCode(input.code ?? record.code); const nextExternalId = externalId ?? record.externalId; const changed = json(record.fields) !== json(input.fields) || code !== record.code || nextExternalId !== record.externalId || record.syncStatus !== 'synced' || record.availability !== 'available'; if (changed) { db.prepare("update folio_records set code=?, external_id=?, fields_json=?, version=version+1, sync_status=?, availability='available', sync_error=null, updated_at=? where id=?").run(code, nextExternalId, json(input.fields), 'synced', timestamp, record.id); revision(record.id, record.version + 1, input.fields, nextExternalId, 'feishu-sync', input.actorAuthUserId); if (input.history) { const fields = changedFields(input.history.beforeFields, input.history.afterFields); history({ recordId: record.id, kind: record.kind, externalId: nextExternalId, version: record.version + 1, action: 'synced_from_feishu', origin: 'feishu', actorAuthUserId: input.actorAuthUserId, occurredAt: input.history.occurredAt ?? null, detectedAt: input.history.detectedAt ?? timestamp, beforeFields: fields.before, afterFields: fields.after, evidence: 'snapshot', exact: false, note: input.history.note ?? '轮询同步快照；未取得逐次编辑证据' }) } } if (input.baseline) this.putSyncBaseline({ recordId: record.id, externalId: nextExternalId, fields: input.baseline }); audit(input.actorAuthUserId, 'sync_update_record', record.id, { kind: input.kind }); return parseRecord(requireRecord(input.kind, record.id)) }
      const id = randomUUID(); db.prepare("insert into folio_records(id,kind,code,external_id,fields_json,version,sync_status,availability,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)").run(id, input.kind, cleanOptionalCode(input.code), externalId, json(input.fields), 1, 'synced', 'available', timestamp, timestamp); revision(id, 1, input.fields, externalId, 'feishu-import', input.actorAuthUserId); if (input.history) history({ recordId: id, kind: input.kind, externalId, version: 1, action: 'synced_from_feishu', origin: 'feishu', actorAuthUserId: input.actorAuthUserId, occurredAt: input.history.occurredAt ?? null, detectedAt: input.history.detectedAt ?? timestamp, beforeFields: {}, afterFields: input.history.afterFields, evidence: 'snapshot', exact: false, note: input.history.note ?? '轮询同步快照；未取得逐次编辑证据' }); if (input.baseline) this.putSyncBaseline({ recordId: id, externalId, fields: input.baseline }); audit(input.actorAuthUserId, 'sync_create_record', id, { kind: input.kind }); return parseRecord(requireRecord(input.kind, id)) }) },
    listReferences,
    registerAttachment(attachment) { if (!attachment.fileToken || !attachment.name || !attachment.ownerAuthUserId) throw new HttpError(400, '附件登记信息无效'); const existing = db.prepare('select * from folio_attachments where file_token=?').get(attachment.fileToken) as DbRow | undefined; if (existing && String(existing.owner_auth_user_id) !== attachment.ownerAuthUserId) throw new HttpError(409, '附件令牌已归属其他账号'); db.prepare('insert into folio_attachments(file_token,name,size,type,owner_auth_user_id,created_at) values(?,?,?,?,?,?) on conflict(file_token) do update set name=excluded.name,size=excluded.size,type=excluded.type').run(attachment.fileToken, attachment.name, attachment.size ?? null, attachment.type ?? null, attachment.ownerAuthUserId, attachment.createdAt) },
    assertAttachmentsOwned: assertAttachments,
    getAttachment(fileToken) { const row = db.prepare('select * from folio_attachments where file_token=?').get(fileToken) as DbRow | undefined; return row ? { fileToken: String(row.file_token), name: String(row.name), ...(row.size === null ? {} : { size: Number(row.size) }), ...(row.type === null ? {} : { type: String(row.type) }), ownerAuthUserId: String(row.owner_auth_user_id), createdAt: String(row.created_at) } : null },
    canReadAttachment(actorAuthUserId, fileToken) { const attachment = db.prepare('select owner_auth_user_id from folio_attachments where file_token=?').get(fileToken) as DbRow | undefined; if (!attachment) return false; if (String(attachment.owner_auth_user_id) === actorAuthUserId) return true; return (db.prepare('select fields_json from folio_records').all() as DbRow[]).some((row) => Object.values(parseFields(row.fields_json)).some((value) => Array.isArray(value) && value.some((item) => typeof item === 'object' && item !== null && (item as AttachmentValue).fileToken === fileToken))) },
    registerSourceMapping(input) { return transactional(() => { requireRecord(input.kind, input.recordId); const current = db.prepare('select * from folio_source_mappings where source_system=? and source_table=? and source_record_id=? and kind=?').get(input.sourceSystem, input.sourceTable, input.sourceRecordId, input.kind) as DbRow | undefined; if (current && String(current.record_id) !== input.recordId) throw new HttpError(409, '来源已映射到其他资料'); const timestamp = now(); db.prepare('insert into folio_source_mappings(source_system,source_table,source_record_id,record_id,kind,external_id,created_at) values(?,?,?,?,?,?,?) on conflict(source_system,source_table,source_record_id,kind) do update set external_id=excluded.external_id').run(input.sourceSystem, input.sourceTable, input.sourceRecordId, input.recordId, input.kind, input.externalId, timestamp); audit(input.actorAuthUserId ?? 'system:source-mapping', 'register_source_mapping', input.recordId, { kind: input.kind, sourceSystem: input.sourceSystem, sourceTable: input.sourceTable, sourceRecordId: input.sourceRecordId, previousRecordId: current ? String(current.record_id) : null, previousExternalId: current?.external_id === null || current === undefined ? null : String(current.external_id), externalId: input.externalId, sourceTaskId: input.sourceTaskId ?? null }); return { kind: input.kind, sourceSystem: input.sourceSystem, sourceTable: input.sourceTable, sourceRecordId: input.sourceRecordId, recordId: input.recordId, externalId: input.externalId, createdAt: current ? String(current.created_at) : timestamp } }) },
    listSourceMappings: () => (db.prepare('select * from folio_source_mappings order by source_system,source_table,source_record_id,kind').all() as DbRow[]).map((row) => ({ kind: String(row.kind) as RecordKind, sourceSystem: String(row.source_system), sourceTable: String(row.source_table), sourceRecordId: String(row.source_record_id), recordId: String(row.record_id), externalId: row.external_id === null ? null : String(row.external_id), createdAt: String(row.created_at) })),
    findRecordBySource(sourceSystem, sourceTable, sourceRecordId, sourceKind) { const inferredKind = sourceKind ?? (sourceTable === 'products' ? 'products' : undefined); const row = inferredKind ? db.prepare('select r.* from folio_source_mappings m join folio_records r on r.id=m.record_id where m.source_system=? and m.source_table=? and m.source_record_id=? and m.kind=?').get(sourceSystem, sourceTable, sourceRecordId, inferredKind) as DbRow | undefined : db.prepare('select r.* from folio_source_mappings m join folio_records r on r.id=m.record_id where m.source_system=? and m.source_table=? and m.source_record_id=?').get(sourceSystem, sourceTable, sourceRecordId) as DbRow | undefined; return row ? presentRecord(row) : null },
    getSyncBaseline(recordId) { const row = db.prepare('select b.*, r.kind from folio_sync_baselines b join folio_records r on r.id=b.record_id where b.record_id=?').get(recordId) as DbRow | undefined; return row ? { recordId: String(row.record_id), externalId: row.external_id === null ? null : String(row.external_id), fields: lifecycleFields(parseFields(row.fields_json), String(row.kind) as RecordKind), version: Number(row.version), updatedAt: String(row.updated_at) } : null },
    putSyncBaseline(input) { assertVersion(input.expectedVersion); return transactional(() => { const existing = this.getSyncBaseline(input.recordId); if (existing) { if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) throw new HttpError(409, '同步基线已变化'); if (existing.externalId === input.externalId && json(existing.fields) === json(input.fields)) return existing; const timestamp = now(); db.prepare('update folio_sync_baselines set external_id=?,fields_json=?,version=version+1,updated_at=? where record_id=?').run(input.externalId, json(input.fields), timestamp, input.recordId); return this.getSyncBaseline(input.recordId)! } db.prepare('insert into folio_sync_baselines(record_id,external_id,fields_json,version,updated_at) values(?,?,?,?,?)').run(input.recordId, input.externalId, json(input.fields), 1, now()); return this.getSyncBaseline(input.recordId)! }) },
    markSyncStatus(recordId, input) { assertVersion(input.expectedVersion); return transactional(() => { const record = db.prepare('select * from folio_records where id=?').get(recordId) as DbRow | undefined; if (!record) throw new HttpError(404, '资料不存在'); if (input.expectedVersion !== undefined && Number(record.version) !== input.expectedVersion) throw new HttpError(409, '同步状态已变化'); if (String(record.sync_status) === input.status && (record.sync_error === null ? null : String(record.sync_error)) === (input.error ?? null)) return parseRecord(record); const result = db.prepare('update folio_records set sync_status=?,sync_error=?,version=version+1,updated_at=? where id=? and version=?').run(input.status, input.error ?? null, now(), recordId, input.expectedVersion ?? Number(record.version)); if (result.changes !== 1) throw new HttpError(409, '同步状态已变化'); const updated = parseRecord(db.prepare('select * from folio_records where id=?').get(recordId) as DbRow); revision(updated.id, updated.version, updated.fields, updated.externalId, 'system-sync-status', 'system:folio'); return updated }) },
    beginSyncRun(actorAuthUserId) { return transactional(() => { const id = randomUUID(); const timestamp = now(); try { db.prepare('insert into folio_sync_runs(id,status,actor_auth_user_id,created_at,started_at) values(?,?,?,?,?)').run(id, 'running', actorAuthUserId, timestamp, timestamp) } catch { throw new HttpError(409, '已有同步任务在运行') } return parseRun(db.prepare('select * from folio_sync_runs where id=?').get(id) as DbRow) }) },
    finishSyncRun(id, input) { const result = db.prepare('update folio_sync_runs set status=?,finished_at=?,error=? where id=? and status in (\'queued\',\'running\')').run(input.status, now(), input.error ?? null, id); if (result.changes !== 1) throw new HttpError(409, '同步任务状态已变化'); return parseRun(db.prepare('select * from folio_sync_runs where id=?').get(id) as DbRow) },
    listSyncRuns: () => (db.prepare('select * from folio_sync_runs order by created_at desc,id desc').all() as DbRow[]).map(parseRun),
    createSyncConflict(input) { return transactional(() => { const record = db.prepare('select * from folio_records where id=?').get(input.recordId) as DbRow | undefined; if (!record) throw new HttpError(404, '资料不存在'); if (Number(record.version) !== input.expectedRecordVersion) throw new HttpError(409, '资料已变化，不能写入冲突'); const id = randomUUID(); const timestamp = now(); try { db.prepare('insert into folio_sync_conflicts(id,record_id,field_name,local_value_json,external_value_json,baseline_value_json,version,status,created_at) values(?,?,?,?,?,?,?,?,?)').run(id, input.recordId, input.fieldName, json(input.localValue), json(input.externalValue), json(input.baselineValue), 1, 'open', timestamp) } catch { throw new HttpError(409, '该字段已有待处理冲突') } const current = this.markSyncStatus(input.recordId, { status: 'conflict', expectedVersion: input.expectedRecordVersion }); const parsed = this.getSyncConflict(id); upsertTask({ sourceKey: `feishu:${id}`, type: 'feishu_conflict', kind: '飞书同步冲突', label: `${getCatalog(current.kind).label}：${String(current.fields[getCatalog(current.kind).nameField] ?? current.code ?? current.id)}`, recordId: current.id, recordKind: current.kind, underlying: { conflictId: id, conflictVersion: parsed.version, fieldName: parsed.fieldName, recordVersion: current.version, localValue: parsed.localValue, externalValue: parsed.externalValue, baselineValue: parsed.baselineValue } }); return parsed }) },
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
        if (current.kind === 'skus' || unifiedProducts && current.kind === 'products') fields = normalizeFields(current.kind, fields, unifiedProducts)
        assertBoundSkuFactsUnchanged(current, fields)

        const timestamp = now()
        for (const item of conflicts) {
          const result = db.prepare("update folio_sync_conflicts set status='resolved',resolution=?,version=version+1,resolved_at=? where id=? and version=? and status='open'")
            .run(input.choice, timestamp, item.id, item.version)
          if (result.changes !== 1) throw new HttpError(409, '同步冲突已变化')
          closeTask(`feishu:${item.id}`, { authUserId: input.actorAuthUserId, displayName: input.actorDisplayName ?? null }, { choice: input.choice })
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
        const historyFields = changedFields(current.fields, fields)
        history({ recordId: current.id, kind: current.kind, externalId: current.externalId, version: current.version + 1, action: 'conflict_resolved', origin: 'folio', actorAuthUserId: input.actorAuthUserId, actorDisplayName: input.actorDisplayName ?? null, occurredAt: timestamp, detectedAt: timestamp, beforeFields: historyFields.before, afterFields: historyFields.after, evidence: 'resolution', exact: true, note: input.choice === 'local' ? '飞书冲突裁决：保留 Folio' : '飞书冲突裁决：采用飞书' })
        audit(input.actorAuthUserId, 'resolve_sync_conflict', conflict.recordId, { fieldName: conflict.fieldName, fieldNames: conflicts.map((item) => item.fieldName), choice: input.choice })
        return this.getSyncConflict(id)
      })
    },
    reconcileProjectionTasks(conflicts) { transactional(() => { const active = new Set(conflicts.map((conflict) => `projection:${conflict.sourceSystem}:${conflict.sourceTable}:${conflict.sourceRecordId}:${conflict.fieldName}`)); for (const row of db.prepare("select source_key from folio_tasks where type='projection_exception' and status!='resolved'").all() as DbRow[]) if (!active.has(String(row.source_key))) closeTask(String(row.source_key), { authUserId: 'system:folio', displayName: null }); for (const conflict of conflicts) { const sourceKey = `projection:${conflict.sourceSystem}:${conflict.sourceTable}:${conflict.sourceRecordId}:${conflict.fieldName}`; const label = `${conflict.sourceSystem}：${conflict.reason}`; const existing = db.prepare("select * from folio_tasks where source_key=? and status!='resolved'").get(sourceKey) as DbRow | undefined; if (existing) { if (String(existing.underlying_json) !== json(conflict) || String(existing.label) !== label) db.prepare('update folio_tasks set label=?,record_id=?,record_kind=?,underlying_json=?,version=version+1,updated_at=? where id=? and version=?').run(label, conflict.recordId, conflict.recordKind, json(conflict), now(), String(existing.id), Number(existing.version)) } else upsertTask({ sourceKey, type: 'projection_exception', kind: '应用同步异常', label, recordId: conflict.recordId, recordKind: conflict.recordKind, underlying: { ...conflict } }) } }) },
    listTasks(input) {
      const limit = input.limit === undefined ? 50 : input.limit
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, 'limit 无效')
      let cursor: { updatedAt: string; id: string } | undefined
      if (input.cursor) { try { const parsed = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) as Record<string, unknown>; if (typeof parsed.updatedAt !== 'string' || typeof parsed.id !== 'string') throw new Error('invalid'); cursor = { updatedAt: parsed.updatedAt, id: parsed.id } } catch { throw new HttpError(400, 'cursor 无效') } }
      const rows = (db.prepare("select * from folio_tasks where (? is null or status=?) and (? is null or assignee_auth_user_id=?) and (?=1 or type!='projection_exception') order by updated_at desc,id desc").all(input.status ?? null, input.status ?? null, input.assigneeAuthUserId ?? null, input.assigneeAuthUserId ?? null, input.includeProjection ? 1 : 0) as DbRow[]).filter((row) => !cursor || String(row.updated_at) < cursor.updatedAt || String(row.updated_at) === cursor.updatedAt && String(row.id) < cursor.id)
      const pendingRows = db.prepare("select count(*) as count from folio_tasks where status!='resolved' and (?=1 or type!='projection_exception')").get(input.includeProjection ? 1 : 0) as DbRow
      const unreadRows = db.prepare("select count(*) as count from folio_tasks t left join folio_task_reads r on r.task_id=t.id and r.auth_user_id=? and r.task_version=t.version where t.status!='resolved' and r.read_at is null and (?=1 or t.type!='projection_exception')").get(input.authUserId, input.includeProjection ? 1 : 0) as DbRow
      const page = rows.slice(0, limit).map((row) => task(row, input.authUserId)); const last = page.at(-1)
      return { tasks: page, counts: { pending: Number(pendingRows.count), unread: Number(unreadRows.count) }, ...(rows.length > page.length && last ? { nextCursor: Buffer.from(json({ updatedAt: last.updatedAt, id: last.id })).toString('base64url') } : {}) }
    },
    getTask(id, authUserId) { const row = db.prepare('select * from folio_tasks where id=?').get(id) as DbRow | undefined; if (!row) throw new HttpError(404, '待处理事项不存在'); return task(row, authUserId) },
    assignTask(input) { return transactional(() => { const row = db.prepare('select * from folio_tasks where id=?').get(input.id) as DbRow | undefined; if (!row || row.status === 'resolved' || Number(row.version) !== input.expectedVersion || row.assignee_auth_user_id !== null) throw new HttpError(409, '待处理事项已变化，请刷新后重试'); const timestamp = now(); const result = db.prepare("update folio_tasks set status='pending',assignee_auth_user_id=?,assignee_display_name=?,version=version+1,updated_at=? where id=? and version=? and status='unassigned'").run(input.assignee.id, input.assignee.displayName, timestamp, input.id, input.expectedVersion); if (result.changes !== 1) throw new HttpError(409, '待处理事项已变化，请刷新后重试'); taskEvent(input.id, 'assigned', input.actor, input.note, { fromAssignee: null, toAssignee: input.assignee }); return task(db.prepare('select * from folio_tasks where id=?').get(input.id) as DbRow, input.actor.authUserId) }) },
    transferTask(input) { return transactional(() => { const row = db.prepare('select * from folio_tasks where id=?').get(input.id) as DbRow | undefined; if (!row || row.status !== 'pending' || Number(row.version) !== input.expectedVersion) throw new HttpError(409, '待处理事项已变化，请刷新后重试'); const fromAssignee = { id: String(row.assignee_auth_user_id), displayName: row.assignee_display_name === null ? null : String(row.assignee_display_name) }; const result = db.prepare("update folio_tasks set assignee_auth_user_id=?,assignee_display_name=?,version=version+1,updated_at=? where id=? and version=? and status='pending'").run(input.assignee.id, input.assignee.displayName, now(), input.id, input.expectedVersion); if (result.changes !== 1) throw new HttpError(409, '待处理事项已变化，请刷新后重试'); taskEvent(input.id, 'transferred', input.actor, input.note, { fromAssignee, toAssignee: input.assignee }); return task(db.prepare('select * from folio_tasks where id=?').get(input.id) as DbRow, input.actor.authUserId) }) },
    markTaskRead(id, authUserId, expectedVersion) { assertVersion(expectedVersion); transactional(() => { const row = db.prepare('select version from folio_tasks where id=?').get(id) as DbRow | undefined; if (!row) throw new HttpError(404, '待处理事项不存在'); if (Number(row.version) !== expectedVersion) throw new HttpError(409, '待处理事项已变化，请刷新后重试'); db.prepare('insert into folio_task_reads(task_id,auth_user_id,task_version,read_at) values(?,?,?,?) on conflict(task_id,auth_user_id) do update set task_version=excluded.task_version,read_at=excluded.read_at where folio_task_reads.task_version<>excluded.task_version').run(id, authUserId, expectedVersion, now()) }) },
    resolveProjectionTask(input) { transactional(() => { closeTask(`projection:${input.sourceSystem}:${input.sourceTable}:${input.sourceRecordId}:${input.fieldName}`, input.actor, { choice: input.choice }) }) },
  }
}
