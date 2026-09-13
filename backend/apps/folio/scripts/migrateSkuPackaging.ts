import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { normalizeFields, type CatalogFields } from '../server/catalog.js'
import { normalizeSkuPackaging } from '../server/domain/skuPackaging.js'

type Row = Record<string, unknown>
type Binding = { recordId: string; fieldName: string; publishAfterVersion?: number }
type SourceMapping = { key: string; hash: string }
type GuardedRecord = { id: string; kind: string; version: number; fieldsHash: string; baselineVersion: number | null; baselineHash: string | null }
export type PlannedSku = GuardedRecord & { externalId: string | null; fields: CatalogFields; baselineFields: CatalogFields | null; reviewed: boolean; issues: string[] }
export type PlannedProjection = {
  sourceSystem: string; sourceTable: string; sourceRecordId: string; version: number
  fieldsHash: string; bindingsHash: string; fields: Record<string, unknown>
  bindings: Record<string, Binding>; reviewed: boolean
}
export type SkuPackagingPlan = {
  catalogVersion: 3
  records: PlannedSku[]
  otherRecords: GuardedRecord[]
  sourceMappings: SourceMapping[]
  projectionBaselines: PlannedProjection[]
}
export type FeishuSkuReceipt = {
  planHash: string
  verified: true
  records: Array<{ recordId: string; externalId: string; fields: CatalogFields }>
}

const json = (value: unknown) => JSON.stringify(value)
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const parsed = (value: unknown) => JSON.parse(String(value)) as Record<string, unknown>
const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Row[]
const same = (left: unknown, right: unknown) => json(left) === json(right)
const sameFields = (left: CatalogFields, right: CatalogFields) => {
  const names = Object.keys(left)
  return names.length === Object.keys(right).length && names.every((name) => Object.hasOwn(right, name) && same(left[name], right[name]))
}
const keyOf = (row: { sourceSystem: string; sourceTable: string; sourceRecordId: string }) => `${row.sourceSystem}\u0000${row.sourceTable}\u0000${row.sourceRecordId}`
const hasTable = (db: DatabaseSync, name: string) => Boolean(db.prepare("select 1 from sqlite_master where type='table' and name=?").get(name))
export const skuPackagingPlanHash = (plan: SkuPackagingPlan) => digest(json(plan))

function ensureV2(db: DatabaseSync) {
  const version = Number((db.prepare('pragma user_version').get() as Row).user_version)
  if (version !== 2) throw new Error(`仅接受 Folio catalog v2（user_version=2），当前为 ${version}`)
  for (const table of ['folio_records', 'folio_sync_baselines', 'folio_record_revisions', 'folio_source_mappings', 'folio_projection_baselines', 'folio_sync_runs', 'folio_sync_conflicts']) {
    if (!hasTable(db, table)) throw new Error(`缺少 Folio 表 ${table}`)
  }
}

function guarded(db: DatabaseSync, row: Row): GuardedRecord {
  const baseline = db.prepare('select version,fields_json from folio_sync_baselines where record_id=?').get(String(row.id)) as Row | undefined
  return {
    id: String(row.id), kind: String(row.kind), version: Number(row.version), fieldsHash: digest(String(row.fields_json)),
    baselineVersion: baseline ? Number(baseline.version) : null,
    baselineHash: baseline ? digest(String(baseline.fields_json)) : null,
  }
}

function candidate(old: Record<string, unknown>): { fields: CatalogFields; issues: string[] } {
  const issues: string[] = []
  const contentAmount = old['包装内数量']
  const oldContentUnit = old['计量单位']
  const netWeightAmount = old['每包装净重（kg）']
  const safeNumber = (value: unknown, label: string) => {
    if (value === null || value === undefined) return null
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 999_999_999.999 && /^\d+(?:\.\d{1,3})?$/.test(String(value))) return value
    issues.push(`${label}原值无法安全转换`)
    return null
  }
  let amount = safeNumber(contentAmount, '包装内数量')
  const weight = safeNumber(netWeightAmount, '每包装净重（kg）')
  let unit = oldContentUnit === '吨' ? 'MT' : ['kg', 'g', 'MT', 'mL', 'L'].includes(String(oldContentUnit)) ? oldContentUnit : null
  if (oldContentUnit !== null && oldContentUnit !== undefined && unit === null) issues.push('原计量单位需人工核对')
  // A v2 net weight is an explicit mass fact. It can supply a missing mass
  // content amount when the chosen unit admits an exact scale-3 conversion.
  // It cannot supply a capacity amount or reinterpret a present legacy amount.
  if (amount === null && (contentAmount === null || contentAmount === undefined) && weight !== null && (unit === 'kg' || unit === 'g' || unit === 'MT' || oldContentUnit === null || oldContentUnit === undefined)) {
    const target = unit ?? 'kg'
    const [whole, fraction = ''] = String(weight).split('.')
    const kgMilli = BigInt(whole) * 1_000n + BigInt(fraction.padEnd(3, '0'))
    const converted = target === 'g' ? Number(kgMilli) : target === 'MT' && kgMilli % 1_000n === 0n ? Number(kgMilli) / 1_000_000 : target === 'kg' ? weight : null
    if (converted !== null && converted > 0 && converted <= 999_999_999.999) { amount = converted; unit = target }
    else issues.push('已知净重无法精确转换成原计量单位')
  }
  if ((amount === null) !== (unit === null)) issues.push('净含量数值与单位不成对')
  const packageUnit = typeof old['包装单位'] === 'string' ? old['包装单位'] : null
  if (old['包装单位'] !== null && old['包装单位'] !== undefined && packageUnit === null) issues.push('原包装单位需人工核对')
  const normalized = normalizeSkuPackaging({
    contentAmount: amount === null || unit === null ? null : amount,
    contentUnit: amount === null || unit === null ? null : unit as 'kg' | 'g' | 'MT' | 'mL' | 'L',
    packageUnit,
    netWeightAmount: weight,
    netWeightUnit: weight === null ? null : 'kg',
  })
  return {
    fields: {
      '所属产品': old['所属产品'] as string[], '规格名称': normalized.specification,
      '每包装净含量': normalized.contentAmount,
      '计量单位': normalized.contentUnit,
      '包装单位': normalized.packageUnit,
      '每包装净重': normalized.netWeightAmount, '净重单位': normalized.netWeightUnit,
      '资料状态': old['资料状态'] as string | null,
    }, issues,
  }
}

export function buildSkuPackagingPlan(db: DatabaseSync): SkuPackagingPlan {
  ensureV2(db)
  const records: PlannedSku[] = []
  const otherRecords: GuardedRecord[] = []
  for (const row of rows(db, 'select * from folio_records order by kind,id')) {
    const snapshot = guarded(db, row)
    if (row.kind !== 'skus') { otherRecords.push(snapshot); continue }
    const current = candidate(parsed(row.fields_json))
    const baseline = db.prepare('select fields_json from folio_sync_baselines where record_id=?').get(snapshot.id) as Row | undefined
    const convertedBaseline = baseline ? candidate(parsed(baseline.fields_json)) : null
    records.push({ ...snapshot, externalId: row.external_id === null ? null : String(row.external_id), fields: current.fields,
      baselineFields: convertedBaseline?.fields ?? null, reviewed: false,
      issues: [...current.issues, ...convertedBaseline?.issues.map((issue) => `同步基线：${issue}`) ?? []] })
  }
  const sourceMappings = rows(db, 'select * from folio_source_mappings order by source_system,source_table,source_record_id,kind').map((row) => ({
    key: `${row.source_system}\u0000${row.source_table}\u0000${row.source_record_id}\u0000${row.kind}`,
    hash: digest(json(row)),
  }))
  const skuById = new Map(records.map((item) => [item.id, item]))
  const projectionBaselines = rows(db, 'select * from folio_projection_baselines order by source_system,source_table,source_record_id').map((row): PlannedProjection => {
    const bindings = parsed(row.bindings_json) as Record<string, Binding>
    const fields = parsed(row.fields_json)
    const candidateBindings: Record<string, Binding> = {}
    for (const [name, binding] of Object.entries(bindings)) {
      const sku = skuById.get(binding.recordId)
      candidateBindings[name] = sku && binding.fieldName === '规格名称'
        ? { ...binding, publishAfterVersion: sku.version + 1 }
        : { ...binding }
    }
    return { sourceSystem: String(row.source_system), sourceTable: String(row.source_table), sourceRecordId: String(row.source_record_id),
      version: Number(row.version), fieldsHash: digest(String(row.fields_json)), bindingsHash: digest(String(row.bindings_json)),
      fields, bindings: candidateBindings, reviewed: false }
  })
  return { catalogVersion: 3, records, otherRecords, sourceMappings, projectionBaselines }
}

function assertNoWorkOrConflicts(db: DatabaseSync) {
  if (rows(db, "select id from folio_sync_runs where status in ('queued','running') limit 1").length) throw new Error('同步正在运行，不可迁移')
  const unsynced = rows(db, "select id,sync_status from folio_records where sync_status != 'synced' or sync_error is not null limit 1")[0]
  if (unsynced) throw new Error(`资料 ${unsynced.id} 仍处于 ${unsynced.sync_status} 或存在同步错误`)
  if (rows(db, "select id from folio_sync_conflicts where status='open' limit 1").length) throw new Error('存在未处理飞书冲突')
  if (hasTable(db, 'folio_projection_conflicts') && rows(db, 'select 1 from folio_projection_conflicts limit 1').length) throw new Error('存在未处理来源投影冲突')
}

export function validateSkuPackagingPlan(db: DatabaseSync, plan: SkuPackagingPlan) {
  if (!plan || plan.catalogVersion !== 3 || !Array.isArray(plan.records) || !Array.isArray(plan.otherRecords) || !Array.isArray(plan.sourceMappings) || !Array.isArray(plan.projectionBaselines)) throw new Error('迁移计划格式无效')
  const current = buildSkuPackagingPlan(db)
  const expectedSkus = new Map(current.records.map((row) => [row.id, row]))
  const expectedOther = new Map(current.otherRecords.map((row) => [row.id, row]))
  const expectedMappings = new Map(current.sourceMappings.map((row) => [row.key, row]))
  const expectedProjection = new Map(current.projectionBaselines.map((row) => [keyOf(row), row]))
  if (expectedSkus.size !== plan.records.length || expectedOther.size !== plan.otherRecords.length || expectedMappings.size !== plan.sourceMappings.length || expectedProjection.size !== plan.projectionBaselines.length) throw new Error('计划与当前资料数量不符')
  if (new Set(plan.records.map((row) => row.id)).size !== plan.records.length || new Set(plan.otherRecords.map((row) => row.id)).size !== plan.otherRecords.length || new Set(plan.sourceMappings.map((row) => row.key)).size !== plan.sourceMappings.length || new Set(plan.projectionBaselines.map(keyOf)).size !== plan.projectionBaselines.length) throw new Error('迁移计划含重复资料或来源键')
  for (const row of plan.otherRecords) if (!same(row, expectedOther.get(row.id))) throw new Error(`非 SKU 资料 ${row.id} 已变化`)
  for (const row of plan.sourceMappings) if (!same(row, expectedMappings.get(row.key))) throw new Error(`来源映射 ${row.key} 已变化`)
  for (const item of plan.records) {
    const prior = expectedSkus.get(item.id)
    if (!prior || prior.kind !== 'skus' || item.version !== prior.version || item.fieldsHash !== prior.fieldsHash || item.baselineVersion !== prior.baselineVersion || item.baselineHash !== prior.baselineHash || item.externalId !== prior.externalId) throw new Error(`SKU ${item.id} 版本或内容已变化`)
    if (!item.reviewed || item.issues.length || !same(item.issues, prior.issues)) throw new Error(`SKU ${item.id} 尚未核定或原字段存在待核对问题`)
    if (item.baselineVersion === null || !item.externalId || item.baselineFields === null) throw new Error(`SKU ${item.id} 缺少飞书同步基线或记录 ID`)
    if (!sameFields(item.fields, item.baselineFields)) throw new Error(`SKU ${item.id} 本地值与飞书基线不一致`)
    if (!sameFields(normalizeFields('skus', item.fields), item.fields) || !sameFields(normalizeFields('skus', item.baselineFields), item.baselineFields)) throw new Error(`SKU ${item.id} 字段格式无效`)
    const allowed = ['规格名称', '每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位']
    for (const [name, value] of Object.entries(prior.fields)) if (!allowed.includes(name) && !same(value, item.fields[name])) throw new Error(`SKU ${item.id} 改动了迁移范围外字段 ${name}`)
    const normalized = normalizeSkuPackaging({ contentAmount: item.fields['每包装净含量'] as number | null,
      contentUnit: item.fields['计量单位'] as 'kg' | 'g' | 'MT' | 'mL' | 'L' | null,
      packageUnit: item.fields['包装单位'] as string | null,
      netWeightAmount: item.fields['每包装净重'] as number | null,
      netWeightUnit: item.fields['净重单位'] as 'g' | 'kg' | 'MT' | null })
    if (item.fields['规格名称'] !== normalized.specification) throw new Error(`SKU ${item.id} 规格名称不是当前字段自动生成`)
    // Structured v2 values are evidence: reviewers may fill missing pairs,
    // but cannot reinterpret a known number/unit as a different fact.
    for (const name of allowed.filter((field) => field !== '规格名称')) if (prior.fields[name] !== null && !same(prior.fields[name], item.fields[name])) throw new Error(`SKU ${item.id} 改动了已知包装事实 ${name}`)
  }
  for (const item of plan.projectionBaselines) {
    const prior = expectedProjection.get(keyOf(item))
    if (!prior || item.version !== prior.version || item.fieldsHash !== prior.fieldsHash || item.bindingsHash !== prior.bindingsHash || !item.reviewed) throw new Error(`来源投影 ${keyOf(item)} 已变化或尚未核定`)
    if (!same(item.fields, prior.fields) || !same(item.bindings, prior.bindings)) throw new Error(`来源投影 ${keyOf(item)} 改动了原有来源事实或绑定`)
    for (const [name, binding] of Object.entries(item.bindings)) {
      if (binding.fieldName !== '规格名称' || !expectedSkus.has(binding.recordId)) continue
      const sku = plan.records.find((row) => row.id === binding.recordId)!
      if (binding.publishAfterVersion !== sku.version + 1) throw new Error(`来源投影 ${keyOf(item)} 的规格发布门槛无效`)
      if (sku.fields['规格名称'] === '待完善规格' && item.fields[name] !== null) throw new Error(`SKU ${sku.id} 规格不完整，不能覆盖来源规格`)
    }
  }
  assertNoWorkOrConflicts(db)
}

function assertReceipt(plan: SkuPackagingPlan, receipt: FeishuSkuReceipt) {
  if (!receipt || receipt.verified !== true || receipt.planHash !== skuPackagingPlanHash(plan) || !Array.isArray(receipt.records) || receipt.records.length !== plan.records.length) throw new Error('缺少与本次计划完全匹配的飞书核验回执')
  const byId = new Map(receipt.records.map((row) => [row.recordId, row]))
  if (byId.size !== plan.records.length) throw new Error('飞书核验回执含重复 SKU')
  for (const sku of plan.records) {
    const row = byId.get(sku.id)
    if (!row || row.externalId !== sku.externalId || !sku.baselineFields || !sameFields(row.fields, sku.baselineFields)) throw new Error(`SKU ${sku.id} 飞书核验回执不一致`)
  }
}

export function applySkuPackagingPlan(db: DatabaseSync, plan: SkuPackagingPlan, receipt: FeishuSkuReceipt) {
  const fingerprint = skuPackagingPlanHash(plan)
  const version = Number((db.prepare('pragma user_version').get() as Row).user_version)
  if (version === 3) {
    const marker = hasTable(db, 'folio_catalog_migrations') ? db.prepare('select plan_hash from folio_catalog_migrations where version=3').get() as Row | undefined : undefined
    if (marker?.plan_hash === fingerprint) return { records: plan.records.length, projectionBaselines: plan.projectionBaselines.length, alreadyApplied: true }
    throw new Error('资料库已是另一版迁移结果')
  }
  db.exec('begin immediate')
  try {
    validateSkuPackagingPlan(db, plan)
    assertReceipt(plan, receipt)
    const timestamp = new Date().toISOString()
    db.exec('create table if not exists folio_catalog_legacy_snapshots (object_type text not null, object_key text not null, data_json text not null, data_sha256 text not null, created_at text not null, primary key(object_type,object_key)); create table if not exists folio_catalog_migrations (version integer primary key, plan_hash text not null, applied_at text not null)')
    const archive = db.prepare('insert into folio_catalog_legacy_snapshots(object_type,object_key,data_json,data_sha256,created_at) values(?,?,?,?,?)')
    for (const item of plan.records) {
      const old = db.prepare('select * from folio_records where id=?').get(item.id) as Row
      const baseline = db.prepare('select * from folio_sync_baselines where record_id=?').get(item.id) as Row
      const snapshot = json({ recordFields: parsed(old.fields_json), syncBaselineFields: parsed(baseline.fields_json), syncBaselineVersion: baseline.version })
      archive.run('sku-packaging-v3-record', item.id, snapshot, digest(snapshot), timestamp)
      const nextVersion = item.version + 1
      const changed = db.prepare('update folio_records set fields_json=?,version=?,sync_status=?,updated_at=? where id=? and version=?').run(json(item.fields), nextVersion, 'synced', timestamp, item.id, item.version)
      if (changed.changes !== 1) throw new Error(`SKU ${item.id} 写入版本冲突`)
      db.prepare('insert into folio_record_revisions(record_id,version,fields_json,external_id,source,actor_auth_user_id,created_at) values(?,?,?,?,?,?,?)').run(item.id, nextVersion, json(item.fields), item.externalId, 'sku-packaging-v3-migration', 'system:catalog-v3', timestamp)
      const updated = db.prepare('update folio_sync_baselines set fields_json=?,version=version+1,updated_at=? where record_id=? and version=?').run(json(item.baselineFields), timestamp, item.id, item.baselineVersion)
      if (updated.changes !== 1) throw new Error(`SKU ${item.id} 飞书基线版本冲突`)
    }
    for (const item of plan.projectionBaselines) {
      const key = keyOf(item)
      const previous = db.prepare('select fields_json,bindings_json from folio_projection_baselines where source_system=? and source_table=? and source_record_id=?').get(item.sourceSystem, item.sourceTable, item.sourceRecordId) as Row
      const snapshot = json({ fields: parsed(previous.fields_json), bindings: parsed(previous.bindings_json) })
      archive.run('sku-packaging-v3-projection', key, snapshot, digest(snapshot), timestamp)
      const changed = db.prepare('update folio_projection_baselines set bindings_json=?,version=version+1,updated_at=? where source_system=? and source_table=? and source_record_id=? and version=?').run(json(item.bindings), timestamp, item.sourceSystem, item.sourceTable, item.sourceRecordId, item.version)
      if (changed.changes !== 1) throw new Error(`来源投影 ${key} 写入版本冲突`)
    }
    db.prepare('insert into folio_audit_log(id,actor_auth_user_id,action,record_id,metadata_json,created_at) values(?,?,?,?,?,?)').run(randomUUID(), 'system:catalog-v3', 'migrate_sku_packaging_v3', null, json({ planHash: fingerprint, records: plan.records.length, projectionBaselines: plan.projectionBaselines.length }), timestamp)
    db.prepare('insert into folio_catalog_migrations(version,plan_hash,applied_at) values(3,?,?)').run(fingerprint, timestamp)
    db.exec('pragma user_version = 3')
    db.exec('commit')
    return { records: plan.records.length, projectionBaselines: plan.projectionBaselines.length, alreadyApplied: false }
  } catch (error) { db.exec('rollback'); throw error }
}

if (process.argv[1]?.endsWith('migrateSkuPackaging.ts') || process.argv[1]?.endsWith('migrateSkuPackaging.js')) {
  const args = process.argv.slice(2)
  const value = (flag: string) => { const index = args.indexOf(flag); return index < 0 ? null : args[index + 1] ?? null }
  const dbPath = value('--db'); const planPath = value('--plan'); const writePlanPath = value('--write-plan'); const receiptPath = value('--receipt')
  if (!dbPath || !isAbsolute(dbPath) || !existsSync(dbPath) || Boolean(planPath) === Boolean(writePlanPath) || args.some((arg) => !['--db','--plan','--write-plan','--receipt','--apply',dbPath,planPath,writePlanPath,receiptPath].includes(arg))) throw new Error('用法：--db /absolute/folio.sqlite (--write-plan /absolute/plan.json | --plan /absolute/plan.json [--receipt /absolute/receipt.json --apply])')
  const db = new DatabaseSync(dbPath, { readOnly: !args.includes('--apply') })
  try {
    if (writePlanPath) {
      if (!isAbsolute(writePlanPath) || existsSync(writePlanPath)) throw new Error('计划文件必须是尚不存在的绝对路径')
      const plan = buildSkuPackagingPlan(db)
      writeFileSync(writePlanPath, `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      console.log(json({ planPath: writePlanPath, records: plan.records.length, projectionBaselines: plan.projectionBaselines.length }))
    } else {
      if (!planPath || !isAbsolute(planPath)) throw new Error('计划文件必须是绝对路径')
      const plan = JSON.parse(readFileSync(planPath, 'utf8')) as SkuPackagingPlan
      if (args.includes('--apply')) {
        if (!receiptPath || !isAbsolute(receiptPath)) throw new Error('应用迁移必须提供飞书核验回执绝对路径')
        console.log(json(applySkuPackagingPlan(db, plan, JSON.parse(readFileSync(receiptPath, 'utf8')) as FeishuSkuReceipt)))
      } else { validateSkuPackagingPlan(db, plan); console.log(json({ ready: true, planHash: skuPackagingPlanHash(plan), records: plan.records.length, projectionBaselines: plan.projectionBaselines.length })) }
    }
  } finally { db.close() }
}
