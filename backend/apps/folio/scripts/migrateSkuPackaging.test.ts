import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { applySkuPackagingPlan, buildSkuPackagingPlan, skuPackagingPlanHash, type FeishuSkuReceipt, type SkuPackagingPlan } from './migrateSkuPackaging.js'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })
const at = '2026-09-13T00:00:00.000Z'
const oldSku = (overrides: Record<string, unknown> = {}) => ({
  '所属产品': ['product-1'], '规格名称': '原来源规格文字', '计量单位': 'kg', '包装单位': '箱',
  '包装内数量': 12, '每包装净重（kg）': 12, '资料状态': '使用中', ...overrides,
})

function fixture(overrides: Record<string, unknown> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'folio-sku-v3-')); directories.push(directory)
  const path = join(directory, 'folio.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    pragma foreign_keys=on;
    pragma user_version=2;
    create table folio_records (id text primary key, kind text not null, code text, external_id text unique, fields_json text not null, version integer not null, sync_status text not null, sync_error text, created_at text not null, updated_at text not null);
    create table folio_sync_baselines (record_id text primary key references folio_records(id), external_id text, fields_json text not null, version integer not null, updated_at text not null);
    create table folio_source_mappings (source_system text not null, source_table text not null, source_record_id text not null, record_id text not null references folio_records(id), kind text not null, external_id text, created_at text not null, primary key(source_system,source_table,source_record_id,kind));
    create table folio_projection_baselines (source_system text not null, source_table text not null, source_record_id text not null, fields_json text not null, bindings_json text not null, version integer not null, created_at text not null, updated_at text not null, primary key(source_system,source_table,source_record_id));
    create table folio_sync_runs (id text primary key, status text not null);
    create table folio_sync_conflicts (id text primary key, status text not null);
    create table folio_record_revisions (record_id text not null references folio_records(id), version integer not null, fields_json text not null, external_id text, source text not null, actor_auth_user_id text not null, created_at text not null, primary key(record_id,version));
    create table folio_audit_log (id text primary key, actor_auth_user_id text not null, action text not null, record_id text, metadata_json text not null, created_at text not null);
  `)
  const insert = db.prepare('insert into folio_records values(?,?,?,?,?,?,?,?,?,?)')
  const baseline = db.prepare('insert into folio_sync_baselines values(?,?,?,?,?)')
  const product = { '产品名称': '合成产品', '品牌': null, '资料状态': '使用中' }
  const sku = oldSku(overrides)
  insert.run('product-1', 'products', null, 'rec-product', JSON.stringify(product), 1, 'synced', null, at, at)
  insert.run('sku-1', 'skus', null, 'rec-sku', JSON.stringify(sku), 2, 'synced', null, at, at)
  baseline.run('product-1', 'rec-product', JSON.stringify(product), 1, at)
  baseline.run('sku-1', 'rec-sku', JSON.stringify(sku), 2, at)
  db.prepare('insert into folio_record_revisions values(?,?,?,?,?,?,?)').run('sku-1', 2, JSON.stringify(sku), 'rec-sku', 'fixture', 'test', at)
  db.prepare('insert into folio_source_mappings values(?,?,?,?,?,?,?)').run('formdesk', 'product_skus', 'source-sku-1', 'sku-1', 'skus', 'rec-sku', at)
  db.prepare('insert into folio_projection_baselines values(?,?,?,?,?,?,?,?)').run('formdesk', 'product_skus', 'source-sku-1', JSON.stringify({ specification: '原来源规格文字', sourceOnly: '原值' }), JSON.stringify({ specification: { recordId: 'sku-1', fieldName: '规格名称' } }), 4, at, at)
  return db
}

function reviewed(db: DatabaseSync) {
  const plan = buildSkuPackagingPlan(db)
  plan.records.forEach((row) => { row.reviewed = true })
  plan.projectionBaselines.forEach((row) => { row.reviewed = true })
  return plan
}

function receipt(plan: SkuPackagingPlan): FeishuSkuReceipt {
  return { planHash: skuPackagingPlanHash(plan), verified: true, records: plan.records.map((row) => ({ recordId: row.id, externalId: row.externalId!, fields: row.baselineFields! })) }
}

describe('catalog v3 SKU packaging migration', () => {
  it('converts known facts, archives old text, preserves source fact and blocks first projection publication', () => {
    const db = fixture()
    const plan = reviewed(db)
    expect(plan.records[0].fields).toMatchObject({ '规格名称': '12 kg/箱', '每包装净含量': 12, '计量单位': 'kg', '包装单位': '箱', '每包装净重': 12, '净重单位': 'kg' })
    expect(plan.projectionBaselines[0].fields).toEqual({ specification: '原来源规格文字', sourceOnly: '原值' })
    expect(plan.projectionBaselines[0].bindings.specification.publishAfterVersion).toBe(3)
    expect(applySkuPackagingPlan(db, plan, receipt(plan))).toMatchObject({ records: 1, alreadyApplied: false })
    expect(applySkuPackagingPlan(db, plan, receipt(plan))).toMatchObject({ alreadyApplied: true })
    expect((db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(3)
    const record = db.prepare("select fields_json,version,sync_status from folio_records where id='sku-1'").get() as { fields_json: string; version: number; sync_status: string }
    expect(JSON.parse(record.fields_json)).not.toHaveProperty('包装内数量')
    expect(record).toMatchObject({ version: 3, sync_status: 'synced' })
    const legacy = db.prepare("select data_json,data_sha256 from folio_catalog_legacy_snapshots where object_type='sku-packaging-v3-record' and object_key='sku-1'").get() as { data_json: string; data_sha256: string }
    expect(legacy.data_json).toContain('原来源规格文字')
    expect(legacy.data_sha256).toHaveLength(64)
    const projection = db.prepare('select fields_json,bindings_json,version from folio_projection_baselines').get() as { fields_json: string; bindings_json: string; version: number }
    expect(JSON.parse(projection.fields_json).specification).toBe('原来源规格文字')
    expect(JSON.parse(projection.bindings_json).specification.publishAfterVersion).toBe(3)
    expect(projection.version).toBe(5)
    expect((db.prepare("select count(*) as n from folio_record_revisions where record_id='sku-1'").get() as { n: number }).n).toBe(2)
    db.close()
  })

  it('does not infer mass from capacity', () => {
    const db = fixture({ '计量单位': 'mL', '包装单位': '瓶', '包装内数量': 500, '每包装净重（kg）': null })
    const plan = reviewed(db)
    expect(plan.records[0].fields).toMatchObject({ '规格名称': '500 mL/瓶', '每包装净重': null, '净重单位': null })
    expect(applySkuPackagingPlan(db, plan, receipt(plan)).alreadyApplied).toBe(false)
    db.close()
  })

  it('derives missing content only from a known 16 kg net weight', () => {
    const db = fixture({ '包装内数量': null, '计量单位': 'kg', '包装单位': null, '每包装净重（kg）': 16 })
    const plan = reviewed(db)
    expect(plan.records[0].issues).toEqual([])
    expect(plan.records[0].fields).toMatchObject({ '每包装净含量': 16, '计量单位': 'kg', '规格名称': '16 kg', '每包装净重': 16, '净重单位': 'kg' })
    expect(applySkuPackagingPlan(db, plan, receipt(plan)).alreadyApplied).toBe(false)
    db.close()
  })

  it('uses kg when only the known net weight has a mass unit', () => {
    const db = fixture({ '包装内数量': null, '计量单位': null, '包装单位': null, '每包装净重（kg）': 16 })
    const plan = reviewed(db)
    expect(plan.records[0].issues).toEqual([])
    expect(plan.records[0].fields).toMatchObject({ '每包装净含量': 16, '计量单位': 'kg', '规格名称': '16 kg' })
    db.close()
  })

  it('accepts a reviewed fill for wholly missing structure and regenerates the name', () => {
    const db = fixture({ '包装内数量': null, '计量单位': null, '包装单位': null, '每包装净重（kg）': null })
    const plan = reviewed(db)
    const fields = plan.records[0].fields
    fields['每包装净含量'] = 12
    fields['计量单位'] = 'kg'
    fields['包装单位'] = '箱'
    fields['每包装净重'] = 12
    fields['净重单位'] = 'kg'
    fields['规格名称'] = '12 kg/箱'
    plan.records[0].baselineFields = { ...fields }
    expect(applySkuPackagingPlan(db, plan, receipt(plan)).alreadyApplied).toBe(false)
    db.close()
  })

  it('exposes unsupported old values for review without guessing a replacement', () => {
    const db = fixture({ '计量单位': '自定义桶量', '包装内数量': 12, '每包装净重（kg）': null })
    const plan = reviewed(db)
    expect(plan.records[0].issues).toContain('原计量单位需人工核对')
    expect(plan.records[0].fields).toMatchObject({ '每包装净含量': null, '计量单位': null, '规格名称': '待完善规格' })
    expect(() => applySkuPackagingPlan(db, plan, receipt(plan))).toThrow('待核对问题')
    expect((db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(2)
    db.close()
  })

  it('rejects missing external receipt and leaves the database untouched', () => {
    const db = fixture()
    const plan = reviewed(db)
    expect(() => applySkuPackagingPlan(db, plan, { ...receipt(plan), planHash: 'wrong' })).toThrow('飞书核验回执')
    expect((db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(2)
    expect(db.prepare("select 1 from sqlite_master where name='folio_catalog_legacy_snapshots'").get()).toBeUndefined()
    db.close()
  })

  it('rejects a changed mapping or projection fact without partial writes', () => {
    const db = fixture()
    const plan = reviewed(db)
    db.prepare("update folio_projection_baselines set fields_json=?").run(JSON.stringify({ specification: '来源已改' }))
    expect(() => applySkuPackagingPlan(db, plan, receipt(plan))).toThrow('来源投影')
    expect((db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(2)
    db.close()
  })

  it('rolls back record and snapshot writes when revision insertion fails', () => {
    const db = fixture()
    const plan = reviewed(db)
    db.prepare('insert into folio_record_revisions values(?,?,?,?,?,?,?)').run('sku-1', 3, JSON.stringify(oldSku()), 'rec-sku', 'other', 'test', at)
    expect(() => applySkuPackagingPlan(db, plan, receipt(plan))).toThrow()
    const row = db.prepare("select version,fields_json from folio_records where id='sku-1'").get() as { version: number; fields_json: string }
    expect(row.version).toBe(2)
    expect(JSON.parse(row.fields_json)).toHaveProperty('包装内数量', 12)
    expect((db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(2)
    expect(db.prepare("select 1 from sqlite_master where name='folio_catalog_legacy_snapshots'").get()).toBeUndefined()
    db.close()
  })

  it.each(['records', 'otherRecords', 'sourceMappings', 'projectionBaselines'] as const)('rejects a duplicate %s entry that omits another row', (target) => {
    const db = fixture()
    const skuFields = (db.prepare("select fields_json from folio_records where id='sku-1'").get() as { fields_json: string }).fields_json
    const productFields = (db.prepare("select fields_json from folio_records where id='product-1'").get() as { fields_json: string }).fields_json
    if (target === 'records') {
      db.prepare('insert into folio_records values(?,?,?,?,?,?,?,?,?,?)').run('sku-2', 'skus', null, 'rec-sku-2', skuFields, 1, 'synced', null, at, at)
      db.prepare('insert into folio_sync_baselines values(?,?,?,?,?)').run('sku-2', 'rec-sku-2', skuFields, 1, at)
    } else if (target === 'otherRecords') {
      db.prepare('insert into folio_records values(?,?,?,?,?,?,?,?,?,?)').run('product-2', 'products', null, 'rec-product-2', productFields, 1, 'synced', null, at, at)
      db.prepare('insert into folio_sync_baselines values(?,?,?,?,?)').run('product-2', 'rec-product-2', productFields, 1, at)
    } else if (target === 'sourceMappings') {
      db.prepare('insert into folio_source_mappings values(?,?,?,?,?,?,?)').run('richer', 'product_skus', 'source-sku-2', 'sku-1', 'skus', 'rec-sku', at)
    } else {
      db.prepare('insert into folio_projection_baselines values(?,?,?,?,?,?,?,?)').run('richer', 'product_skus', 'source-sku-2', JSON.stringify({ specification: '另一来源规格' }), JSON.stringify({ specification: { recordId: 'sku-1', fieldName: '规格名称' } }), 1, at, at)
    }
    const plan = reviewed(db)
    if (target === 'records') plan.records[1] = structuredClone(plan.records[0])
    else if (target === 'otherRecords') plan.otherRecords[1] = structuredClone(plan.otherRecords[0])
    else if (target === 'sourceMappings') plan.sourceMappings[1] = structuredClone(plan.sourceMappings[0])
    else plan.projectionBaselines[1] = structuredClone(plan.projectionBaselines[0])
    expect(() => applySkuPackagingPlan(db, plan, receipt(plan))).toThrow('重复资料或来源键')
    expect((db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(2)
    db.close()
  })

  it('rejects rewriting known numeric packaging facts even in a reviewed plan', () => {
    const db = fixture()
    const plan = reviewed(db)
    plan.records[0].fields['每包装净含量'] = 13
    plan.records[0].baselineFields!['每包装净含量'] = 13
    expect(() => applySkuPackagingPlan(db, plan, receipt(plan))).toThrow()
    db.close()
  })

  it.each(['pending', 'uncertain', 'error', 'missing', 'conflict'] as const)('rejects %s sync status', (status) => {
    const db = fixture()
    const plan = reviewed(db)
    db.prepare("update folio_records set sync_status=? where id='sku-1'").run(status)
    expect(() => applySkuPackagingPlan(db, plan, receipt(plan))).toThrow('仍处于')
    db.close()
  })
})
