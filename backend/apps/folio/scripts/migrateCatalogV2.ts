import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { ACTIVE_RECORD_KINDS, getCatalog, normalizeFields, type CatalogFields, type RecordKind } from '../server/catalog.js'

type Row = Record<string, unknown>
type PlannedRecord = {
  id: string; kind: RecordKind; version: number; fieldsHash: string
  baselineVersion: number | null; baselineHash: string | null
  fields: CatalogFields; baselineFields: CatalogFields | null; reviewed: boolean
}
type PlannedProjection = {
  sourceSystem: string; sourceTable: string; sourceRecordId: string
  version: number; fieldsHash: string; bindingsHash: string
  fields: Record<string, string | null>
  bindings: Record<string, { recordId: string; fieldName: string }>
  reviewed: boolean
}
type PlannedNewGroup = { id: string; externalId: string | null; fields: CatalogFields; reviewed: boolean }
export type CatalogV2Plan = { catalogVersion: 2; records: PlannedRecord[]; historicalMemberships: Array<{ id: string; version: number; fieldsHash: string }>; projectionBaselines: PlannedProjection[]; newGroups: PlannedNewGroup[] }

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const json = (value: unknown) => JSON.stringify(value)
const parsed = (value: unknown) => JSON.parse(String(value)) as Record<string, unknown>
const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Row[]
const same = (a: unknown, b: unknown) => json(a) === json(b)

function shanghaiDate() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${value('year')}-${value('month')}-${value('day')}`
}

function oldMembershipGroups(db: DatabaseSync) {
  const groups = new Map<string, Set<string>>()
  const today = shanghaiDate()
  for (const row of rows(db, "select id, fields_json from folio_records where kind='memberships'")) {
    const fields = parsed(row.fields_json)
    // The historical record is evidence, not a current ownership assertion.
    // Only an explicitly current customer-assignment relationship suggests a
    // default; a reviewer may still clear or replace that suggestion.
    if (fields['关系类型'] !== '客户归属' || fields['资料状态'] === '停用' || typeof fields['有效起日'] === 'string' && fields['有效起日'] > today || typeof fields['有效止日'] === 'string' && fields['有效止日'] < today) continue
    const entityIds = fields['主体']; const groupIds = fields['客户集团']
    if (!Array.isArray(entityIds) || entityIds.length !== 1 || !Array.isArray(groupIds) || groupIds.length !== 1 || typeof entityIds[0] !== 'string' || typeof groupIds[0] !== 'string') continue
    if (!db.prepare("select 1 from folio_records where id=? and kind='entities'").get(entityIds[0]) || !db.prepare("select 1 from folio_records where id=? and kind='groups'").get(groupIds[0])) continue
    const existing = groups.get(entityIds[0]) ?? new Set<string>(); existing.add(groupIds[0]); groups.set(entityIds[0], existing)
  }
  return groups
}

function convert(kind: RecordKind, old: Record<string, unknown>, membershipGroups: Map<string, Set<string>>, id: string): CatalogFields {
  let candidate: Record<string, unknown>
  if (kind === 'groups') candidate = { ...old, '往来角色': [] }
  else if (kind === 'entities') { const candidates = [...membershipGroups.get(id) ?? []]; candidate = { ...old, '所属集团': candidates.length === 1 ? candidates : [] } }
  else if (kind === 'locations') candidate = {
    '仓库名称': old['地点名称'], '所属集团': [], '所在地区': old['所在地区'],
    '详细地址': old['详细地址'], '联系人': null, '联系电话': null, '资料状态': old['资料状态'],
  }
  else candidate = old
  // A schema change is not permission to silently coerce an unknown SKU unit.
  return normalizeFields(kind, candidate)
}

function ensureV1(db: DatabaseSync) {
  const version = Number((db.prepare('pragma user_version').get() as Row).user_version)
  if (version !== 0) throw new Error(`仅接受旧版资料库（user_version=0），当前为 ${version}`)
  if (!db.prepare("select 1 from sqlite_master where type='table' and name='folio_records'").get()) throw new Error('缺少 Folio 资料表')
}

export function buildCatalogV2Plan(db: DatabaseSync): CatalogV2Plan {
  ensureV1(db)
  const membershipGroups = oldMembershipGroups(db)
  const records = rows(db, "select * from folio_records where kind != 'memberships' order by kind,id").map((row): PlannedRecord => {
    const kind = String(row.kind) as RecordKind
    if (!(ACTIVE_RECORD_KINDS as readonly string[]).includes(kind)) throw new Error(`未知资料类别 ${kind}`)
    const baseline = db.prepare('select * from folio_sync_baselines where record_id=?').get(String(row.id)) as Row | undefined
    return {
      id: String(row.id), kind, version: Number(row.version), fieldsHash: digest(String(row.fields_json)),
      baselineVersion: baseline ? Number(baseline.version) : null, baselineHash: baseline ? digest(String(baseline.fields_json)) : null,
      fields: convert(kind, parsed(row.fields_json), membershipGroups, String(row.id)),
      baselineFields: baseline ? convert(kind, parsed(baseline.fields_json), membershipGroups, String(row.id)) : null,
      reviewed: false,
    }
  })
  const historicalMemberships = rows(db, "select id,version,fields_json from folio_records where kind='memberships' order by id").map((row) => ({ id: String(row.id), version: Number(row.version), fieldsHash: digest(String(row.fields_json)) }))
  const projectionBaselines = db.prepare("select 1 from sqlite_master where type='table' and name='folio_projection_baselines'").get() ? rows(db, 'select * from folio_projection_baselines order by source_system,source_table,source_record_id').map((row): PlannedProjection => {
    const bindings = parsed(row.bindings_json) as PlannedProjection['bindings']
    for (const binding of Object.values(bindings)) if (binding.fieldName === '地点名称') binding.fieldName = '仓库名称'
    return { sourceSystem: String(row.source_system), sourceTable: String(row.source_table), sourceRecordId: String(row.source_record_id), version: Number(row.version), fieldsHash: digest(String(row.fields_json)), bindingsHash: digest(String(row.bindings_json)), fields: parsed(row.fields_json) as PlannedProjection['fields'], bindings, reviewed: false }
  }) : []
  return { catalogVersion: 2, records, historicalMemberships, projectionBaselines, newGroups: [] }
}

function assertPlan(db: DatabaseSync, plan: CatalogV2Plan) {
  if (plan.catalogVersion !== 2 || !Array.isArray(plan.records) || !Array.isArray(plan.historicalMemberships) || !Array.isArray(plan.projectionBaselines) || !Array.isArray(plan.newGroups)) throw new Error('迁移计划格式无效')
  const current = buildCatalogV2Plan(db)
  const expectedRecords = new Map(current.records.map((item) => [item.id, item]))
  const expectedHistorical = new Map(current.historicalMemberships.map((item) => [item.id, item]))
  const expectedProjections = new Map(current.projectionBaselines.map((item) => [`${item.sourceSystem}\u0000${item.sourceTable}\u0000${item.sourceRecordId}`, item]))
  if (expectedRecords.size !== plan.records.length || expectedHistorical.size !== plan.historicalMemberships.length || expectedProjections.size !== plan.projectionBaselines.length) throw new Error('计划与当前资料数量不符，请重新生成并核对')
  for (const item of plan.historicalMemberships) { const prior = expectedHistorical.get(item.id); if (!prior || !same(prior, item)) throw new Error(`历史关系 ${item.id} 已变化`) }
  const groupIds = new Set([...current.records.filter((row) => row.kind === 'groups').map((row) => row.id), ...plan.newGroups.map((row) => row.id)])
  if (groupIds.size !== current.records.filter((row) => row.kind === 'groups').length + plan.newGroups.length) throw new Error('新集团 ID 重复')
  for (const group of plan.newGroups) {
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(group.id) || !group.reviewed || group.externalId !== null && (typeof group.externalId !== 'string' || !group.externalId)) throw new Error(`新集团 ${group.id} 未核定`)
    const normalized = normalizeFields('groups', group.fields)
    if (!same(normalized, group.fields) || !Array.isArray(group.fields['往来角色']) || (group.fields['往来角色'] as string[]).length === 0) throw new Error(`新集团 ${group.id} 字段或往来角色未核定`)
  }
  for (const item of plan.records) {
    const prior = expectedRecords.get(item.id)
    if (!prior || prior.kind !== item.kind || prior.version !== item.version || prior.fieldsHash !== item.fieldsHash || prior.baselineVersion !== item.baselineVersion || prior.baselineHash !== item.baselineHash) throw new Error(`资料 ${item.id} 的版本或内容已变化`)
    if (!item.reviewed || !same(normalizeFields(item.kind, item.fields), item.fields) || item.baselineFields !== null && !same(normalizeFields(item.kind, item.baselineFields), item.baselineFields)) throw new Error(`资料 ${item.id} 尚未逐条核定`)
    if ((item.baselineFields === null) !== (item.baselineVersion === null)) throw new Error(`资料 ${item.id} 的同步基线不一致`)
    const editableNewFields = item.kind === 'groups' ? ['往来角色'] : item.kind === 'entities' ? ['所属集团'] : item.kind === 'locations' ? ['所属集团', '联系人', '联系电话'] : []
    for (const field of getCatalog(item.kind).fields) if (!editableNewFields.includes(field.name)) {
      if (!same(item.fields[field.name], prior.fields[field.name]) || item.baselineFields && !same(item.baselineFields[field.name], prior.baselineFields?.[field.name])) throw new Error(`资料 ${item.id} 改动了迁移范围外的业务字段`)
    }
    for (const name of editableNewFields) if (item.baselineFields && !same(item.fields[name], item.baselineFields[name])) throw new Error(`资料 ${item.id} 新字段与飞书基线不一致`)
    for (const target of getCatalog(item.kind).fields.filter((field) => field.type === 'link')) {
      const values = item.fields[target.name] as string[]
      if (values.some((id) => target.target === 'groups' && !groupIds.has(id))) throw new Error(`资料 ${item.id} 关联了未知集团`)
    }
  }
  for (const item of plan.projectionBaselines) {
    const key = `${item.sourceSystem}\u0000${item.sourceTable}\u0000${item.sourceRecordId}`
    const prior = expectedProjections.get(key)
    if (!prior || prior.version !== item.version || prior.fieldsHash !== item.fieldsHash || prior.bindingsHash !== item.bindingsHash || !item.reviewed) throw new Error(`来源基线 ${key} 已变化或尚未核定`)
    for (const [sourceField, value] of Object.entries(prior.fields)) if (!Object.hasOwn(item.fields, sourceField) || !same(item.fields[sourceField], value)) throw new Error(`来源基线 ${key} 改动了既有来源事实`)
    for (const [sourceField, binding] of Object.entries(prior.bindings)) if (!same(item.bindings[sourceField], binding)) throw new Error(`来源基线 ${key} 改动了既有字段绑定`)
    for (const sourceField of Object.keys(item.fields)) if (!Object.hasOwn(prior.fields, sourceField) && !Object.hasOwn(item.bindings, sourceField)) throw new Error(`来源基线 ${key} 新增了未绑定的来源字段`)
    for (const sourceField of Object.keys(item.bindings)) if (!Object.hasOwn(item.fields, sourceField)) throw new Error(`来源基线 ${key} 的绑定缺少来源字段`)
    for (const binding of Object.values(item.bindings)) {
      const record = plan.records.find((row) => row.id === binding.recordId)
      if (!record || !getCatalog(record.kind).fields.some((field) => field.name === binding.fieldName)) throw new Error(`来源基线 ${key} 指向无效资料字段`)
      if (!db.prepare('select 1 from folio_source_mappings where source_system=? and source_table=? and source_record_id=? and record_id=?').get(item.sourceSystem, item.sourceTable, item.sourceRecordId, binding.recordId)) throw new Error(`来源基线 ${key} 缺少对应来源映射`)
    }
    for (const [sourceField, binding] of Object.entries(item.bindings)) {
      if (Object.hasOwn(prior.bindings, sourceField)) continue
      if (item.sourceSystem !== 'formdesk' || item.sourceTable !== 'warehouses' || sourceField !== 'receiverName' && sourceField !== 'receiverPhone' || binding.fieldName !== (sourceField === 'receiverName' ? '联系人' : '联系电话')) throw new Error(`来源基线 ${key} 新增了未经授权的字段绑定`)
      const record = plan.records.find((row) => row.id === binding.recordId)!
      const value = record.fields[binding.fieldName]
      const baselineValue = item.fields[sourceField]
      if (typeof value !== 'string' && value !== null || baselineValue !== value && !(value === null && baselineValue === '')) throw new Error(`来源基线 ${key} 新增字段与 Folio 值不同，会造成首次投影写入`)
    }
  }
  const active = rows(db, "select id from folio_sync_runs where status in ('queued','running') limit 1")
  if (active.length) throw new Error('同步正在运行，不可迁移')
  const unresolved = rows(db, "select id,sync_status from folio_records where sync_status != 'synced' or sync_error is not null limit 1")
  if (unresolved.length) throw new Error(`资料 ${unresolved[0].id} 处于 ${unresolved[0].sync_status} 或保留同步错误，须先核对同步结果；迁移不能清除原状态`)
  if (rows(db, "select id from folio_sync_conflicts where status='open' limit 1").length) throw new Error('存在未处理飞书冲突，不可迁移')
  if (db.prepare("select 1 from sqlite_master where type='table' and name='folio_projection_conflicts'").get() && rows(db, 'select 1 from folio_projection_conflicts limit 1').length) throw new Error('存在未处理来源投影冲突，不可迁移')
}

export function applyCatalogV2Plan(db: DatabaseSync, plan: CatalogV2Plan): { records: number; historicalMemberships: number; projectionBaselines: number; newGroups: number; alreadyApplied: boolean } {
  const fingerprint = digest(json(plan))
  const version = Number((db.prepare('pragma user_version').get() as Row).user_version)
  if (version === 2) {
    const marker = db.prepare("select 1 from sqlite_master where type='table' and name='folio_catalog_migrations'").get() ? db.prepare("select plan_hash from folio_catalog_migrations where version=2").get() as Row | undefined : undefined
    if (marker?.plan_hash === fingerprint) return { records: plan.records.length, historicalMemberships: plan.historicalMemberships.length, projectionBaselines: plan.projectionBaselines.length, newGroups: plan.newGroups.length, alreadyApplied: true }
    throw new Error('资料库已是另一版迁移结果')
  }
  db.exec('begin immediate')
  try {
    assertPlan(db, plan)
    const timestamp = new Date().toISOString()
    db.exec('create table if not exists folio_catalog_legacy_snapshots (object_type text not null, object_key text not null, data_json text not null, data_sha256 text not null, created_at text not null, primary key(object_type,object_key)); create table if not exists folio_catalog_migrations (version integer primary key, plan_hash text not null, applied_at text not null)')
    const archive = db.prepare('insert into folio_catalog_legacy_snapshots(object_type,object_key,data_json,data_sha256,created_at) values(?,?,?,?,?)')
    for (const item of plan.records) {
      const old = db.prepare('select * from folio_records where id=?').get(item.id) as Row
      const baseline = db.prepare('select * from folio_sync_baselines where record_id=?').get(item.id) as Row | undefined
      const snapshot = json({ fields: parsed(old.fields_json), baselineFields: baseline ? parsed(baseline.fields_json) : null, baselineVersion: baseline?.version ?? null })
      archive.run('record', item.id, snapshot, digest(snapshot), timestamp)
      const nextVersion = item.version + 1
      const changed = db.prepare('update folio_records set fields_json=?,version=?,sync_status=?,sync_error=null,updated_at=? where id=? and version=?').run(json(item.fields), nextVersion, 'pending', timestamp, item.id, item.version)
      if (changed.changes !== 1) throw new Error(`资料 ${item.id} CAS 失败`)
      db.prepare('insert into folio_record_revisions(record_id,version,fields_json,external_id,source,actor_auth_user_id,created_at) values(?,?,?,?,?,?,?)').run(item.id, nextVersion, json(item.fields), old.external_id === null ? null : String(old.external_id), 'catalog-v2-migration', 'system:catalog-v2', timestamp)
      if (baseline && item.baselineFields) {
        const updated = db.prepare('update folio_sync_baselines set fields_json=?,version=version+1,updated_at=? where record_id=? and version=?').run(json(item.baselineFields), timestamp, item.id, item.baselineVersion)
        if (updated.changes !== 1) throw new Error(`资料 ${item.id} 同步基线 CAS 失败`)
      }
    }
    for (const item of plan.newGroups) {
      db.prepare('insert into folio_records(id,kind,code,external_id,fields_json,version,sync_status,created_at,updated_at) values(?,\'groups\',null,?,?,1,?,?,?)').run(item.id, item.externalId, json(item.fields), 'pending', timestamp, timestamp)
      db.prepare('insert into folio_record_revisions(record_id,version,fields_json,external_id,source,actor_auth_user_id,created_at) values(?,1,?,?,?,?,?)').run(item.id, json(item.fields), item.externalId, 'catalog-v2-migration', 'system:catalog-v2', timestamp)
      if (item.externalId) db.prepare('insert into folio_sync_baselines(record_id,external_id,fields_json,version,updated_at) values(?,?,?,1,?)').run(item.id, item.externalId, json(item.fields), timestamp)
    }
    for (const item of plan.projectionBaselines) {
      const key = `${item.sourceSystem}\u0000${item.sourceTable}\u0000${item.sourceRecordId}`
      const old = db.prepare('select fields_json,bindings_json from folio_projection_baselines where source_system=? and source_table=? and source_record_id=?').get(item.sourceSystem, item.sourceTable, item.sourceRecordId) as Row
      const snapshot = json({ fields: parsed(old.fields_json), bindings: parsed(old.bindings_json) })
      archive.run('projection', key, snapshot, digest(snapshot), timestamp)
      const result = db.prepare('update folio_projection_baselines set fields_json=?,bindings_json=?,version=version+1,updated_at=? where source_system=? and source_table=? and source_record_id=? and version=?').run(json(item.fields), json(item.bindings), timestamp, item.sourceSystem, item.sourceTable, item.sourceRecordId, item.version)
      if (result.changes !== 1) throw new Error(`来源基线 ${key} CAS 失败`)
    }
    db.prepare('insert into folio_audit_log(id,actor_auth_user_id,action,record_id,metadata_json,created_at) values(?,?,?,?,?,?)').run(randomUUID(), 'system:catalog-v2', 'migrate_catalog_v2', null, json({ planHash: fingerprint, records: plan.records.length, historicalMemberships: plan.historicalMemberships.length, projectionBaselines: plan.projectionBaselines.length, newGroups: plan.newGroups.length }), timestamp)
    db.prepare('insert into folio_catalog_migrations(version,plan_hash,applied_at) values(2,?,?)').run(fingerprint, timestamp)
    db.exec('pragma user_version = 2')
    db.exec('commit')
    return { records: plan.records.length, historicalMemberships: plan.historicalMemberships.length, projectionBaselines: plan.projectionBaselines.length, newGroups: plan.newGroups.length, alreadyApplied: false }
  } catch (error) { db.exec('rollback'); throw error }
}

if (process.argv[1]?.endsWith('migrateCatalogV2.ts') || process.argv[1]?.endsWith('migrateCatalogV2.js')) {
  const args = process.argv.slice(2)
  const value = (flag: string) => { const index = args.indexOf(flag); return index < 0 ? null : args[index + 1] ?? null }
  const dbPath = value('--db'); const planPath = value('--plan'); const writePlanPath = value('--write-plan')
  if (!dbPath || !isAbsolute(dbPath) || !existsSync(dbPath) || Boolean(planPath) === Boolean(writePlanPath) || args.some((arg) => !['--db','--plan','--write-plan','--apply',dbPath,planPath,writePlanPath].includes(arg))) throw new Error('用法：--db /absolute/folio.sqlite (--write-plan /absolute/plan.json | --plan /absolute/plan.json [--apply])')
  const db = new DatabaseSync(dbPath)
  try {
    if (writePlanPath) {
      if (!isAbsolute(writePlanPath) || existsSync(writePlanPath)) throw new Error('计划文件必须是尚不存在的绝对路径')
      const plan = buildCatalogV2Plan(db)
      writeFileSync(writePlanPath, `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      console.log(json({ planPath: writePlanPath, records: plan.records.length, historicalMemberships: plan.historicalMemberships.length, projectionBaselines: plan.projectionBaselines.length }))
    } else {
      if (!planPath || !isAbsolute(planPath)) throw new Error('计划文件必须是绝对路径')
      const plan = JSON.parse(readFileSync(planPath, 'utf8')) as CatalogV2Plan
      if (args.includes('--apply')) console.log(json(applyCatalogV2Plan(db, plan)))
      else { assertPlan(db, plan); console.log(json({ ready: true, records: plan.records.length, historicalMemberships: plan.historicalMemberships.length, projectionBaselines: plan.projectionBaselines.length, newGroups: plan.newGroups.length })) }
    }
  } finally { db.close() }
}
