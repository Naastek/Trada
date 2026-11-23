import { completeCustomerIdentityReview, ensureCustomerIdentityReviews, type CustomerIdentityReview } from './customerIdentityReview.js'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'

import { catalogFor, normalizeFields, type RecordKind } from './catalog.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

type App = 'formdesk' | 'stoka' | 'richer'
type JsonFields = Record<string, string | null>
type Binding = { recordId: string; fieldName: string; publishAfterVersion?: number }
export interface BaselineInput {
  sourceSystem: App
  sourceTable: string
  sourceRecordId: string
  fields: JsonFields
  fieldBindings: Record<string, Binding>
}
export interface ProjectionConfig { formdesk?: { baseUrl: string; token: string }; stoka?: { baseUrl: string; token: string }; richer?: { baseUrl: string; token: string } }
export interface ProjectionConflict { sourceSystem: App; sourceTable: string; sourceRecordId: string; fieldName: string; expected: string | null; current: string | null; desired: string | null; reason: string; version: number; baselineVersion: number; recordId: string; recordKind: RecordKind; recordVersion: number; createdAt: string }
export type ProjectionFailure = { app: App; recordId?: string; error: string }
export interface ProjectionSummary { status: 'succeeded' | 'failed' | 'unconfigured'; checked: number; updated: number; conflicts: number; errors: number; failures?: ProjectionFailure[] }
export interface ProjectionStatus { configured: boolean; running: boolean; lastRun: { id: string; status: string; error: string | null; createdAt: string; finishedAt: string | null } | null; conflicts: ProjectionConflict[] }
export interface ResolveProjectionConflictInput { sourceSystem: App; sourceTable: string; sourceRecordId: string; fieldName: string; version: number; baselineVersion: number; recordVersion: number; choice: 'folio' | 'source'; actorAuthUserId: string; actorDisplayName?: string | null }
export interface ResolveProjectionConflictResult { recordId: string; recordVersion: number; choice: 'folio' | 'source' }

const allowed: Record<App, Record<string, readonly string[]>> = {
  formdesk: { customers: ['name', 'shortName'], service_companies: ['name', 'shortName'], upstream_companies: ['name', 'shortName'], products: ['officialName', 'specification'], warehouses: ['warehouseName', 'receiverAddress', 'receiverName', 'receiverPhone'] },
  stoka: { customers: ['customerName'], products: ['productName'], warehouses: ['warehouseName', 'region'] },
  richer: { customer_groups: ['name'], own_entities: ['name', 'shortName', 'taxId'], parties: ['name', 'taxId'], products: ['name', 'specification'] },
}
export const projectionFields = allowed
const formdeskEmptyTextFields: Record<string, readonly string[]> = {
  customers: ['shortName'],
  service_companies: ['shortName'],
  upstream_companies: ['shortName'],
  products: ['specification'],
  warehouses: ['receiverAddress', 'receiverName', 'receiverPhone'],
}
function projectionTargetValue(source: Pick<BaselineInput, 'sourceSystem' | 'sourceTable'>, fieldName: string, value: string | null): string | null {
  if (value === null && source.sourceSystem === 'stoka' && source.sourceTable === 'warehouses' && fieldName === 'region') return ''
  return value === null && source.sourceSystem === 'formdesk' && formdeskEmptyTextFields[source.sourceTable]?.includes(fieldName) ? '' : value
}
const now = () => new Date().toISOString()
const json = (value: unknown) => JSON.stringify(value)
const same = (left: unknown, right: unknown) => isDeepStrictEqual(left, right)
const object = (value: unknown): Record<string, unknown> => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('投影回执格式无效'); return value as Record<string, unknown> }
const textValue = (value: unknown): value is string | null => value === null || typeof value === 'string'
type Row = Record<string, unknown>

export function loadProjectionConfig(env: NodeJS.ProcessEnv): ProjectionConfig | null {
  const path = env.FOLIO_PROJECTION_CONFIG_PATH?.trim()
  if (!path) return null
  if (env.NODE_ENV === 'production' && !isAbsolute(path)) throw new Error('生产 Folio 投影配置路径必须为绝对路径')
  const raw = object(JSON.parse(readFileSync(path, 'utf8')))
  if (Object.keys(raw).some((key) => !Object.hasOwn(allowed, key))) throw new Error('Folio 投影配置包含未知应用')
  const result: ProjectionConfig = {}
  for (const app of Object.keys(raw) as App[]) {
    const item = object(raw[app]); const baseUrl = String(item.baseUrl ?? '').trim(); const token = String(item.token ?? '').trim()
    const url = new URL(baseUrl)
    const weakToken = token.length < 24 || /(?:placeholder|example|change[-_]?me|synthetic|test)/i.test(token)
    if (!token || env.NODE_ENV === 'production' && weakToken || url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(url.hostname)))) throw new Error('Folio 投影配置无效')
    result[app] = { baseUrl: url.toString().replace(/\/$/, ''), token }
  }
  return result
}

export function prepareProjectionService(sqlitePath: string, repository: Repository, config: ProjectionConfig | null, fetcher: typeof fetch = fetch) {
  const db = new DatabaseSync(sqlitePath)
  ensureCustomerIdentityReviews(db)
  db.exec(`
    pragma journal_mode=WAL;
    create table if not exists folio_projection_availability (
      source_system text not null, source_table text not null, source_record_id text not null,
      availability text not null, updated_at text not null,
      primary key(source_system,source_table,source_record_id)
    );
    create table if not exists folio_projection_baselines (
      source_system text not null, source_table text not null, source_record_id text not null,
      fields_json text not null, bindings_json text not null, version integer not null default 1,
      created_at text not null, updated_at text not null,
      primary key(source_system,source_table,source_record_id)
    );
    create table if not exists folio_projection_jobs (
      id text primary key, status text not null, checked integer not null default 0,
      updated integer not null default 0, conflicts integer not null default 0, errors integer not null default 0,
      error text, created_at text not null, finished_at text
    );
    create unique index if not exists idx_folio_projection_job_running on folio_projection_jobs(status) where status='running';
    create table if not exists folio_projection_conflicts (
      source_system text not null, source_table text not null, source_record_id text not null, field_name text not null,
      expected_json text not null, current_json text not null, desired_json text not null, reason text not null,
      version integer not null default 1, created_at text not null, primary key(source_system,source_table,source_record_id,field_name)
    );
    create table if not exists folio_projection_conflict_audit (
      id text primary key, source_system text not null, source_table text not null, source_record_id text not null, field_name text not null,
      actor_auth_user_id text not null, actor_display_name text, choice text not null check(choice in ('folio','source')), conflict_version integer not null, baseline_version integer not null, record_version integer not null, created_at text not null
    );
  `)
  const conflictColumns = db.prepare('pragma table_info(folio_projection_conflicts)').all() as Row[]
  if (!conflictColumns.some((column) => String(column.name) === 'version')) db.exec('alter table folio_projection_conflicts add column version integer not null default 1')
  const conflictAuditColumns = db.prepare('pragma table_info(folio_projection_conflict_audit)').all() as Row[]
  if (!conflictAuditColumns.some((column) => String(column.name) === 'actor_display_name')) db.exec('alter table folio_projection_conflict_audit add column actor_display_name text')
  db.prepare("update folio_projection_jobs set status='failed',error='投影进程已重启',finished_at=? where status='running'").run(now())
  let inFlight: Promise<ProjectionSummary> | null = null
  let resolutionInFlight: Promise<ResolveProjectionConflictResult> | null = null

  function validateBaseline(input: BaselineInput) {
    if (!Object.hasOwn(allowed, input.sourceSystem) || !Object.hasOwn(allowed[input.sourceSystem], input.sourceTable) || !input.sourceRecordId.trim()) throw new HttpError(400, '投影来源无效')
    const names = Object.keys(input.fieldBindings)
    if (!names.length || names.some((name) => !allowed[input.sourceSystem][input.sourceTable]!.includes(name) || !Object.hasOwn(input.fields, name) || !textValue(input.fields[name]))) throw new HttpError(400, '投影字段未被允许或基线不完整')
    const mappings = repository.listSourceMappings().filter((mapping) => mapping.sourceSystem === input.sourceSystem && mapping.sourceTable === input.sourceTable && mapping.sourceRecordId === input.sourceRecordId)
    for (const name of names) {
      const binding = input.fieldBindings[name]!
      const mapping = mappings.find((item) => item.recordId === binding.recordId)
      if (!mapping) throw new HttpError(409, '投影字段缺少已确认的来源身份映射')
      const field = catalogFor(mapping.kind, repository.unifiedProducts).fields.find((item) => item.name === binding.fieldName)
      if (binding.publishAfterVersion !== undefined && (!field?.derived || !Number.isSafeInteger(binding.publishAfterVersion) || binding.publishAfterVersion < 1)) throw new HttpError(400, '规格投影迁移版本无效')
      if (!field || field.type !== 'text') throw new HttpError(400, '投影仅支持已绑定的共同文本字段')
    }
    if (Object.entries(input.fields).some(([name, value]) => !allowed[input.sourceSystem][input.sourceTable]!.includes(name) || !textValue(value))) throw new HttpError(400, '投影基线包含未知字段')
  }
  function registerBaseline(input: BaselineInput) {
    validateBaseline(input)
    const timestamp = now()
    db.prepare('insert or ignore into folio_projection_baselines(source_system,source_table,source_record_id,fields_json,bindings_json,version,created_at,updated_at) values(?,?,?,?,?,1,?,?)').run(input.sourceSystem, input.sourceTable, input.sourceRecordId, json(input.fields), json(input.fieldBindings), timestamp, timestamp)
    return { created: Number(db.prepare('select changes() as n').get()?.n ?? 0) === 1 }
  }
  function baseline(sourceSystem: App, sourceTable: string, sourceRecordId: string) {
    const row = db.prepare('select * from folio_projection_baselines where source_system=? and source_table=? and source_record_id=?').get(sourceSystem, sourceTable, sourceRecordId) as Row | undefined
    if (!row) throw new HttpError(404, '投影基线不存在')
    return { sourceSystem, sourceTable, sourceRecordId, fields: JSON.parse(String(row.fields_json)) as JsonFields, fieldBindings: JSON.parse(String(row.bindings_json)) as Record<string, Binding>, version: Number(row.version) }
  }
  function conflict(row: Row): ProjectionConflict {
    const sourceSystem = String(row.source_system) as App; const sourceTable = String(row.source_table); const sourceRecordId = String(row.source_record_id); const fieldName = String(row.field_name); const source = baseline(sourceSystem, sourceTable, sourceRecordId); const binding = source.fieldBindings[fieldName]
    if (!binding) throw new Error('投影冲突缺少字段绑定')
    const mapping = repository.listSourceMappings().find((item) => item.sourceSystem === sourceSystem && item.sourceTable === sourceTable && item.sourceRecordId === sourceRecordId && item.recordId === binding.recordId)
    if (!mapping) throw new Error('投影冲突的来源映射已消失')
    const record = repository.getSyncRecord(mapping.kind, binding.recordId)
    return { sourceSystem, sourceTable, sourceRecordId, fieldName, expected: JSON.parse(String(row.expected_json)), current: JSON.parse(String(row.current_json)), desired: JSON.parse(String(row.desired_json)), reason: String(row.reason), version: Number(row.version), baselineVersion: source.version, recordId: record.id, recordKind: record.kind, recordVersion: record.version, createdAt: String(row.created_at) }
  }
  function conflicts(): ProjectionConflict[] {
    return (db.prepare('select * from folio_projection_conflicts order by created_at desc').all() as Row[]).map(conflict)
  }
  function status(): ProjectionStatus {
    const row = db.prepare('select * from folio_projection_jobs order by created_at desc,id desc limit 1').get() as Row | undefined
    return { configured: Boolean(config), running: Boolean(inFlight || resolutionInFlight), lastRun: row ? { id: String(row.id), status: String(row.status), error: row.error === null ? null : String(row.error), createdAt: String(row.created_at), finishedAt: row.finished_at === null ? null : String(row.finished_at) } : null, conflicts: conflicts() }
  }
  function getManagedFields(sourceSystem: string, sourceTable: string, sourceRecordId: string): string[] {
    if (!Object.hasOwn(allowed, sourceSystem)) return []
    const row = db.prepare('select bindings_json from folio_projection_baselines where source_system=? and source_table=? and source_record_id=?').get(sourceSystem, sourceTable, sourceRecordId) as Row | undefined
    if (!row) return []
    return Object.keys(JSON.parse(String(row.bindings_json)) as Record<string, Binding>).sort()
  }
  function setConflict(source: BaselineInput, name: string, expected: string | null, current: string | null, desired: string | null, reason: string) {
    db.prepare("insert into folio_projection_conflicts(source_system,source_table,source_record_id,field_name,expected_json,current_json,desired_json,reason,version,created_at) values(?,?,?,?,?,?,?,?,1,?) on conflict(source_system,source_table,source_record_id,field_name) do update set current_json=excluded.current_json,desired_json=excluded.desired_json,reason=excluded.reason,version=case when folio_projection_conflicts.current_json<>excluded.current_json or folio_projection_conflicts.desired_json<>excluded.desired_json or folio_projection_conflicts.reason<>excluded.reason then folio_projection_conflicts.version+1 else folio_projection_conflicts.version end").run(source.sourceSystem, source.sourceTable, source.sourceRecordId, name, json(expected), json(current), json(desired), reason, now())
  }
  function clearConflict(source: BaselineInput, name: string) { db.prepare('delete from folio_projection_conflicts where source_system=? and source_table=? and source_record_id=? and field_name=?').run(source.sourceSystem, source.sourceTable, source.sourceRecordId, name) }
  function conflictBy(input: Pick<ResolveProjectionConflictInput, 'sourceSystem' | 'sourceTable' | 'sourceRecordId' | 'fieldName'>) {
    const row = db.prepare('select * from folio_projection_conflicts where source_system=? and source_table=? and source_record_id=? and field_name=?').get(input.sourceSystem, input.sourceTable, input.sourceRecordId, input.fieldName) as Row | undefined
    if (!row) throw new HttpError(404, '投影冲突不存在')
    return conflict(row)
  }
  function commitResolution(input: ResolveProjectionConflictInput, nextValue: string | null) {
    db.exec('begin immediate')
    try {
      const currentBaseline = baseline(input.sourceSystem, input.sourceTable, input.sourceRecordId)
      if (currentBaseline.version !== input.baselineVersion) throw new HttpError(409, '投影基线已变化，请刷新后重试')
      const fields = { ...currentBaseline.fields, [input.fieldName]: nextValue }
      const updated = db.prepare('update folio_projection_baselines set fields_json=?,version=version+1,updated_at=? where source_system=? and source_table=? and source_record_id=? and version=?').run(json(fields), now(), input.sourceSystem, input.sourceTable, input.sourceRecordId, input.baselineVersion)
      if (updated.changes !== 1) throw new HttpError(409, '投影基线已变化，请刷新后重试')
      const removed = db.prepare('delete from folio_projection_conflicts where source_system=? and source_table=? and source_record_id=? and field_name=? and version=?').run(input.sourceSystem, input.sourceTable, input.sourceRecordId, input.fieldName, input.version)
      if (removed.changes !== 1) throw new HttpError(409, '投影冲突已变化，请刷新后重试')
      db.prepare('insert into folio_projection_conflict_audit(id,source_system,source_table,source_record_id,field_name,actor_auth_user_id,actor_display_name,choice,conflict_version,baseline_version,record_version,created_at) values(?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), input.sourceSystem, input.sourceTable, input.sourceRecordId, input.fieldName, input.actorAuthUserId, input.actorDisplayName ?? null, input.choice, input.version, input.baselineVersion, input.recordVersion, now())
      db.exec('commit')
    } catch (error) { try { db.exec('rollback') } catch { /* Original resolution failure remains authoritative. */ } throw error }
  }
  function advance(source: BaselineInput, changes: JsonFields) {
    db.exec('begin immediate')
    try {
      const row = db.prepare('select fields_json from folio_projection_baselines where source_system=? and source_table=? and source_record_id=?').get(source.sourceSystem, source.sourceTable, source.sourceRecordId) as Row | undefined
      if (!row) throw new Error('投影基线已消失')
      const fields = { ...(JSON.parse(String(row.fields_json)) as JsonFields), ...changes }
      db.prepare('update folio_projection_baselines set fields_json=?,version=version+1,updated_at=? where source_system=? and source_table=? and source_record_id=?').run(json(fields), now(), source.sourceSystem, source.sourceTable, source.sourceRecordId)
      for (const name of Object.keys(changes)) clearConflict(source, name)
      db.exec('commit')
    } catch (error) { db.exec('rollback'); throw error }
  }
  async function request(app: App, source: BaselineInput, method: 'GET' | 'PUT', body?: unknown) {
    const target = config?.[app]
    if (!target) throw new Error(`${app} 投影连接未配置`)
    const url = `${target.baseUrl}/internal/folio/projections/${encodeURIComponent(source.sourceTable)}/${encodeURIComponent(source.sourceRecordId)}`
    let response: Response
    try { response = await fetcher(url, { method, headers: { 'x-folio-service-token': target.token, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: json(body) } : {}), signal: AbortSignal.timeout(15_000), redirect: 'error' }) }
    catch { throw new Error(`${app} 投影连接失败`) }
    if (!response.ok) throw new HttpError(response.status, response.status === 409 ? '来源资料已变化，请核对' : '应用资料同步失败，请重试')
    return object(await response.json().catch(() => null))
  }
  async function read(source: BaselineInput): Promise<JsonFields> {
    const response = await request(source.sourceSystem, source, 'GET')
    if (response.app !== source.sourceSystem || response.collection !== source.sourceTable || response.sourceId !== source.sourceRecordId) throw new Error('投影读取身份不匹配')
    const registration = response.registeredBinding as { status?: string; legacyGroupId?: string; automatic?: boolean } | undefined
    if (source.sourceSystem === 'formdesk' && registration?.automatic === true) repository.recordAutomaticConsumerSource(source.sourceSystem, source.sourceTable, source.sourceRecordId)
    if (source.sourceSystem === 'formdesk' && source.sourceTable === 'customers' && registration?.legacyGroupId && registration.status === 'pending') throw new HttpError(409, '客户主体核对尚未完成，请先重试核对')
    const fields = object(response.fields)
    for (const name of Object.keys(source.fieldBindings)) if (!Object.hasOwn(fields, name) || !textValue(fields[name])) throw new Error('投影读取字段不完整')
    return fields as JsonFields
  }
  function desired(source: BaselineInput): { values: JsonFields; versions: Record<string, number> } {
    const values: JsonFields = {}; const versions: Record<string, number> = {}
    const mappings = repository.listSourceMappings().filter((item) => item.sourceSystem === source.sourceSystem && item.sourceTable === source.sourceTable && item.sourceRecordId === source.sourceRecordId)
    for (const [name, binding] of Object.entries(source.fieldBindings)) {
      const mapping = mappings.find((item) => item.recordId === binding.recordId)
      if (!mapping) throw new Error('已绑定的来源映射已消失')
      const record = repository.getSyncRecord(mapping.kind as RecordKind, binding.recordId)
      if (!['pending', 'synced'].includes(record.syncStatus)) throw new Error('Folio 资料仍待核对，暂不投影')
      const value = record.fields[binding.fieldName]
      if (!textValue(value)) throw new Error('Folio 投影字段类型已变化')
      let migratedPackagingUnchanged = false
      if (binding.publishAfterVersion !== undefined) {
        const migrated = repository.listRecordRevisions(mapping.kind as RecordKind, record.id).find((revision) => revision.version === binding.publishAfterVersion)
        if (!migrated) throw new Error('规格迁移版本缺失，暂不投影')
        migratedPackagingUnchanged = ['每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位'].every((field) => same(migrated.fields[field], record.fields[field]))
      }
      values[name] = migratedPackagingUnchanged ? source.fields[name] : value; versions[binding.recordId] = record.version
    }
    return { values, versions }
  }
  function versionsUnchanged(source: BaselineInput, versions: Record<string, number>) {
    const mappings = repository.listSourceMappings()
    return Object.values(source.fieldBindings).every((binding) => { const mapping = mappings.find((item) => item.sourceSystem === source.sourceSystem && item.sourceTable === source.sourceTable && item.sourceRecordId === source.sourceRecordId && item.recordId === binding.recordId); return Boolean(mapping && repository.getSyncRecord(mapping.kind as RecordKind, binding.recordId).version === versions[binding.recordId]) })
  }
  async function project(row: Row): Promise<{ updated: number; conflicts: number; errors: number }> {
    const source: BaselineInput = { sourceSystem: String(row.source_system) as App, sourceTable: String(row.source_table), sourceRecordId: String(row.source_record_id), fields: JSON.parse(String(row.fields_json)) as JsonFields, fieldBindings: JSON.parse(String(row.bindings_json)) as Record<string, Binding> }
    const snapshot = desired(source)
    // Read every bound source on every cycle. A source-side edit is a conflict even when Folio has no delta.
    const current = await read(source)
    const delta = Object.fromEntries(Object.entries(snapshot.values).filter(([name, value]) => !same(projectionTargetValue(source, name, value), source.fields[name]))) as JsonFields
    const safe: Record<string, JsonFields> = {}; let conflictCount = 0
    for (const [name, folioValue] of Object.entries(snapshot.values)) {
      const value = projectionTargetValue(source, name, folioValue)
      const sourceChanged = !same(current[name], source.fields[name])
      const folioChanged = Object.hasOwn(delta, name)
      if (!folioChanged && sourceChanged) { setConflict(source, name, source.fields[name] ?? null, current[name] ?? null, folioValue, '来源资料已变化'); conflictCount++; continue }
      if (!folioChanged) continue
      if (value === null && source.sourceSystem !== 'richer') { setConflict(source, name, source.fields[name] ?? null, current[name] ?? null, folioValue, '目标应用不支持空值'); conflictCount++; continue }
      if (same(current[name], value)) { advance(source, { [name]: value }); continue }
      if (sourceChanged) { setConflict(source, name, source.fields[name] ?? null, current[name] ?? null, folioValue, '来源资料已变化'); conflictCount++; continue }
      const recordId = source.fieldBindings[name]!.recordId
      ;(safe[recordId] ??= {})[name] = value
    }
    let updated = 0; let errors = 0
    for (const [recordId, fields] of Object.entries(safe)) {
      if (!versionsUnchanged(source, snapshot.versions)) { errors++; continue }
      const expected = Object.fromEntries(Object.keys(fields).map((name) => [name, current[name]]))
      try {
        const fieldRecords = Object.fromEntries(Object.keys(fields).map((name) => [name, source.fieldBindings[name]!.recordId]))
        await request(source.sourceSystem, source, 'PUT', { app: source.sourceSystem, folioRecordId: recordId, fieldRecords, expected, fields })
      } catch (error) {
        // A lost response may follow a committed update. A fresh read below resolves it.
        const fresh = await read(source).catch(error => { if (error instanceof HttpError && error.message === '客户主体核对尚未完成，请先重试核对') throw error; return null })
        if (!fresh || Object.entries(fields).some(([name, value]) => !same(fresh[name], value))) {
          for (const name of Object.keys(fields)) setConflict(source, name, source.fields[name] ?? null, fresh?.[name] ?? null, snapshot.values[name] ?? null, error instanceof HttpError && error.status === 409 ? '来源资料已变化' : '投影结果待核对')
          conflictCount += Object.keys(fields).length; continue
        }
      }
      const readback = await read(source).catch(error => { if (error instanceof HttpError && error.message === '客户主体核对尚未完成，请先重试核对') throw error; return null })
      if (!readback || Object.entries(fields).some(([name, value]) => !same(readback[name], value))) {
        for (const name of Object.keys(fields)) setConflict(source, name, source.fields[name] ?? null, readback?.[name] ?? null, snapshot.values[name] ?? null, '投影读回不一致')
        conflictCount += Object.keys(fields).length; continue
      }
      advance(source, fields); updated += Object.keys(fields).length
    }
    return { updated, conflicts: conflictCount, errors }
  }
  async function execute(): Promise<ProjectionSummary> {
    if (!config) return { status: 'unconfigured', checked: 0, updated: 0, conflicts: conflicts().length, errors: 0 }
    const id = randomUUID(); const started = now()
    db.prepare('insert into folio_projection_jobs(id,status,created_at) values(?,?,?)').run(id, 'running', started)
    const summary: ProjectionSummary = { status: 'succeeded', checked: 0, updated: 0, conflicts: 0, errors: 0 }
    const failures: string[] = []
    const recordFailures: ProjectionFailure[] = []
    const sourceMappings = repository.listSourceMappings()
    for (const row of db.prepare('select * from folio_projection_baselines order by source_system,source_table,source_record_id').all() as Row[]) {
      summary.checked++
      const app = String(row.source_system) as App
      const mappings = sourceMappings.filter(mapping => mapping.sourceSystem === app && mapping.sourceTable === row.source_table && mapping.sourceRecordId === row.source_record_id)
      const addFailure = (error: string) => {
        for (const { recordId } of mappings) recordFailures.push({ app, recordId, error })
      }
      try {
        const source = baseline(app, String(row.source_table), String(row.source_record_id))
        const bound = mappings.map(mapping => repository.listRecords().find(record => record.id === mapping.recordId))
        if (bound.some(record => !record)) throw new HttpError(409, '共同资料映射不完整')
        const availability = bound.some(record => record?.availability === 'archived' || record?.fields['资料状态'] === '归档') ? 'archived' : 'available'
        const previous = db.prepare('select availability from folio_projection_availability where source_system=? and source_table=? and source_record_id=?').get(source.sourceSystem, source.sourceTable, source.sourceRecordId) as Row | undefined
        if (availability === 'archived' || previous) {
          const target = config[source.sourceSystem]
          if (!target) throw new HttpError(503, '应用资料连接尚未配置')
          const fieldRecords = Object.fromEntries(Object.entries(source.fieldBindings).map(([name, binding]) => [name, binding.recordId]))
          const response = await fetcher(`${target.baseUrl}/internal/folio/projections/${encodeURIComponent(source.sourceTable)}/${encodeURIComponent(source.sourceRecordId)}/availability`, { method: 'PUT', headers: { 'x-folio-service-token': target.token, 'content-type': 'application/json' }, body: json({ app: source.sourceSystem, availability, fieldRecords }), signal: AbortSignal.timeout(15000), redirect: 'error' })
          if (!response.ok) throw new HttpError(503, '应用归档状态同步失败，请重试')
          const receipt = object(await response.json())
          if (receipt.app !== source.sourceSystem || receipt.collection !== source.sourceTable || receipt.sourceId !== source.sourceRecordId || receipt.availability !== availability) throw new HttpError(409, '应用归档状态回执不一致')
          if (bound.some(record => repository.getRecord(record!.kind, record!.id).version !== record!.version)) throw new HttpError(409, '共同资料已变化，请重试')
          db.prepare('insert into folio_projection_availability values(?,?,?,?,?) on conflict(source_system,source_table,source_record_id) do update set availability=excluded.availability,updated_at=excluded.updated_at').run(source.sourceSystem, source.sourceTable, source.sourceRecordId, availability, now())
        }
        if (availability === 'available') {
          const result = await project(row)
          summary.updated += result.updated
          summary.conflicts += result.conflicts
          summary.errors += result.errors
          if (result.errors) addFailure('应用资料已变化，请重试')
        }
      } catch (error) {
        summary.errors++
        const message = error instanceof HttpError && error.status === 409 ? error.message : '应用资料同步失败，请重试'
        failures.push(message)
        addFailure(message)
      }
    }
    const openConflicts = conflicts()
    for (const conflict of openConflicts) recordFailures.push({
      app: conflict.sourceSystem, recordId: conflict.recordId, error: '应用资料有同步冲突，请核对',
    })
    summary.conflicts = openConflicts.length
    if (recordFailures.length) summary.failures = recordFailures
    if (summary.errors || summary.conflicts) summary.status = 'failed'
    db.prepare('update folio_projection_jobs set status=?,checked=?,updated=?,conflicts=?,errors=?,error=?,finished_at=? where id=?').run(summary.status, summary.checked, summary.updated, summary.conflicts, summary.errors, failures.slice(0, 3).join('；') || null, now(), id)
    return summary
  }
  async function performResolution(input: ResolveProjectionConflictInput): Promise<ResolveProjectionConflictResult> {
    if (input.choice !== 'folio' && input.choice !== 'source' || !input.actorAuthUserId.trim()) throw new HttpError(400, '投影冲突解决请求无效')
    const currentConflict = conflictBy(input)
    if (currentConflict.version !== input.version || currentConflict.baselineVersion !== input.baselineVersion || currentConflict.recordVersion !== input.recordVersion) throw new HttpError(409, '投影冲突或资料已变化，请刷新后重试')
    const storedBaseline = baseline(input.sourceSystem, input.sourceTable, input.sourceRecordId)
    const source: BaselineInput = { sourceSystem: input.sourceSystem, sourceTable: input.sourceTable, sourceRecordId: input.sourceRecordId, fields: storedBaseline.fields, fieldBindings: storedBaseline.fieldBindings }
    const binding = source.fieldBindings[input.fieldName]
    if (!binding) throw new HttpError(409, '投影字段绑定已变化')
    const mapping = repository.listSourceMappings().find((item) => item.sourceSystem === input.sourceSystem && item.sourceTable === input.sourceTable && item.sourceRecordId === input.sourceRecordId && item.recordId === binding.recordId)
    if (!mapping) throw new HttpError(409, '投影来源映射已变化')
    const record = repository.getSyncRecord(mapping.kind, binding.recordId)
    if (record.version !== input.recordVersion) throw new HttpError(409, 'Folio 资料已变化，请刷新后重试')
    const fresh = await read(source)
    if (!same(fresh[input.fieldName], currentConflict.current)) throw new HttpError(409, '来源资料已变化，请刷新后重试')
    if (input.choice === 'folio') {
      const desiredValue = record.fields[binding.fieldName]
      if (!textValue(desiredValue)) throw new HttpError(409, '当前 Folio 值不能写入该来源')
      const targetValue = projectionTargetValue(source, input.fieldName, desiredValue)
      if (targetValue === null && input.sourceSystem !== 'richer') throw new HttpError(409, '当前 Folio 值不能写入该来源')
      if (repository.getSyncRecord(mapping.kind, binding.recordId).version !== input.recordVersion) throw new HttpError(409, 'Folio 资料已变化，请刷新后重试')
      if (!same(fresh[input.fieldName], targetValue)) {
        await request(input.sourceSystem, source, 'PUT', { app: input.sourceSystem, folioRecordId: record.id, fieldRecords: { [input.fieldName]: record.id }, expected: { [input.fieldName]: fresh[input.fieldName] }, fields: { [input.fieldName]: targetValue } })
        const readback = await read(source)
        if (!same(readback[input.fieldName], targetValue)) throw new HttpError(409, '来源写入结果待核对，请刷新后重试')
      }
      if (repository.getSyncRecord(mapping.kind, binding.recordId).version !== input.recordVersion) throw new HttpError(409, 'Folio 资料已变化，请刷新后重试')
      commitResolution(input, targetValue)
      repository.recordApplicationConflictResolution({ recordId: record.id, fieldName: binding.fieldName, before: fresh[input.fieldName], after: desiredValue, app: input.sourceSystem, choice: input.choice, actorAuthUserId: input.actorAuthUserId, actorDisplayName: input.actorDisplayName })
      return { recordId: record.id, recordVersion: record.version, choice: input.choice }
    }
    if (catalogFor(mapping.kind, repository.unifiedProducts).fields.find((field) => field.name === binding.fieldName)?.derived) throw new HttpError(409, '规格名称由净含量和包装生成，请在 Folio 核对结构化字段')
    const nextFields = normalizeFields(mapping.kind, { ...record.fields, [binding.fieldName]: fresh[input.fieldName] }, repository.unifiedProducts)
    const updated = repository.updateRecord({ kind: mapping.kind, id: record.id, fields: nextFields, expectedVersion: input.recordVersion, actorAuthUserId: input.actorAuthUserId, actorDisplayName: input.actorDisplayName, history: { action: 'conflict_resolved', origin: 'application', app: input.sourceSystem, evidence: 'resolution', note: '应用同步冲突裁决：采用应用来源' } })
    commitResolution(input, fresh[input.fieldName])
    return { recordId: updated.id, recordVersion: updated.version, choice: input.choice }
  }
  function resolveConflict(input: ResolveProjectionConflictInput) {
    if (inFlight || resolutionInFlight) throw new HttpError(409, '投影正在执行，请稍后刷新后重试')
    const operation = performResolution(input)
    resolutionInFlight = operation
    return operation.finally(() => { if (resolutionInFlight === operation) resolutionInFlight = null })
  }
  function run(): Promise<ProjectionSummary> {
    if (inFlight) return inFlight
    if (resolutionInFlight) return resolutionInFlight.then(() => run(), () => run())
    inFlight = execute().finally(() => { inFlight = null })
    return inFlight
  }
  async function runAfterChanges() { if (inFlight) await inFlight; return run() }
  function reviewCustomer(input: CustomerIdentityReview) {
    if (inFlight || resolutionInFlight || db.prepare("select 1 from folio_projection_jobs where status='running'").get()) throw new HttpError(409, '应用同步正在执行，请稍后重试核对')
    completeCustomerIdentityReview(db, repository, input, field => clearConflict({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: input.sourceRecordId, fields: input.fields, fieldBindings: {} }, field))
  }
  return { reviewCustomer, runAfterChanges, registerBaseline, getBaseline: baseline, status, getManagedFields, resolveConflict, run, close() { db.close() } }
}
