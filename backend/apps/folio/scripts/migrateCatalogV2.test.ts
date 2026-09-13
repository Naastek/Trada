import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { buildCatalogV2Plan, applyCatalogV2Plan } from './migrateCatalogV2.js'
import { createRepository } from '../server/repository.js'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'folio-v2-migration-')); directories.push(directory)
  const path = join(directory, 'folio.sqlite')
  const repository = createRepository(path)
  const groupFields = { '集团名称': '测试客户集团', '集团类型': '集团', '简称': null, '往来角色': ['客户'], '资料状态': '使用中' }
  const group = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec-group', actorAuthUserId: 'test', fields: groupFields, baseline: groupFields })
  const entityFields = { '全名': '测试主体', '简称': null, '主体用途': ['往来主体'], '所属集团': [group.id], '税号': null, '登记地址': null, '营业执照': [], '其他资质': [], '资料状态': '使用中' }
  const entity = repository.upsertSyncRecord({ kind: 'entities', externalId: 'rec-entity', actorAuthUserId: 'test', fields: entityFields, baseline: entityFields })
  const membership = repository.upsertSyncRecord({ kind: 'memberships', externalId: 'rec-membership', actorAuthUserId: 'test', fields: { '客户集团': [group.id], '主体': [entity.id], '关系类型': '客户归属', '有效起日': null, '有效止日': null, '依据附件': [], '资料状态': '使用中' } })
  const locationFields = { '地点名称': '测试仓库', '地点类型': '收货地点', '所在地区': '华东', '详细地址': '合成地址', '客户集团': [group.id], '收货主体': [entity.id], '资料状态': '使用中' }
  const v2LocationFields = { '仓库名称': '测试仓库', '所属集团': [group.id], '所在地区': '华东', '详细地址': '合成地址', '联系人': '合成联系人', '联系电话': '000-0000', '资料状态': '使用中' }
  const location = repository.upsertSyncRecord({ kind: 'locations', externalId: 'rec-location', actorAuthUserId: 'test', fields: v2LocationFields, baseline: v2LocationFields })
  repository.registerSourceMapping({ kind: 'locations', sourceSystem: 'formdesk', sourceTable: 'warehouses', sourceRecordId: 'warehouse-1', recordId: location.id, externalId: location.externalId })
  repository.close()
  const db = new DatabaseSync(path)
  db.exec('pragma user_version = 0')
  for (const [id, fields] of [[group.id, { ...groupFields, '往来角色': undefined }], [entity.id, { ...entityFields, '所属集团': undefined }], [location.id, locationFields]] as const) {
    db.prepare('update folio_records set fields_json=? where id=?').run(JSON.stringify(fields), id)
    db.prepare('update folio_sync_baselines set fields_json=? where record_id=?').run(JSON.stringify(fields), id)
  }
  const timestamp = new Date().toISOString()
  db.exec('create table folio_projection_baselines (source_system text not null, source_table text not null, source_record_id text not null, fields_json text not null, bindings_json text not null, version integer not null, created_at text not null, updated_at text not null, primary key(source_system,source_table,source_record_id))')
  db.prepare('insert into folio_projection_baselines values(?,?,?,?,?,1,?,?)').run('formdesk', 'warehouses', 'warehouse-1', JSON.stringify({ warehouseName: '测试仓库', unboundSourceFact: '保留原值' }), JSON.stringify({ warehouseName: { recordId: location.id, fieldName: '地点名称' } }), timestamp, timestamp)
  return { db, path, group, entity, membership, location }
}

describe('catalog v2 explicit migration', () => {
  it('preserves relationship evidence, identities and source mappings, and reruns idempotently', () => {
    const { db, path, group, entity, membership, location } = fixture()
    expect(() => createRepository(path)).toThrow('请先执行经核对')
    const plan = buildCatalogV2Plan(db)
    expect(plan.catalogVersion).toBe(2)
    expect(plan.records.find((row) => row.id === entity.id)).toMatchObject({ kind: 'entities', fields: { 所属集团: [group.id] }, reviewed: false })
    expect(plan.historicalMemberships).toEqual([{ id: membership.id, version: membership.version, fieldsHash: expect.any(String) }])
    for (const row of plan.records) {
      row.reviewed = true
      if (row.kind === 'groups') { row.fields['往来角色'] = ['客户']; row.baselineFields!['往来角色'] = ['客户'] }
      if (row.kind === 'locations') { row.fields['联系人'] = '合成联系人'; row.fields['联系电话'] = '000-0000'; row.fields['所属集团'] = [group.id]; row.baselineFields!['联系人'] = '合成联系人'; row.baselineFields!['联系电话'] = '000-0000'; row.baselineFields!['所属集团'] = [group.id] }
    }
    for (const row of plan.projectionBaselines) {
      row.reviewed = true
      row.fields.receiverName = '合成联系人'; row.fields.receiverPhone = '000-0000'
      row.bindings.receiverName = { recordId: location.id, fieldName: '联系人' }
      row.bindings.receiverPhone = { recordId: location.id, fieldName: '联系电话' }
    }
    const newGroupId = randomUUID()
    plan.newGroups.push({ id: newGroupId, externalId: null, fields: { '集团名称': '测试供应商', '集团类型': '集团', '简称': null, '往来角色': ['供应商'], '资料状态': '使用中' }, reviewed: true })
    expect(applyCatalogV2Plan(db, plan)).toMatchObject({ records: 3, historicalMemberships: 1, projectionBaselines: 1, newGroups: 1, alreadyApplied: false })
    expect(applyCatalogV2Plan(db, plan)).toMatchObject({ alreadyApplied: true })
    expect((db.prepare('select fields_json from folio_records where id=?').get(entity.id) as { fields_json: string }).fields_json).toContain('所属集团')
    expect((db.prepare('select fields_json from folio_records where id=?').get(membership.id) as { fields_json: string }).fields_json).toContain('客户集团')
    expect(db.prepare('select 1 from folio_source_mappings where record_id=?').get(location.id)).toBeTruthy()
    expect(db.prepare('select 1 from folio_catalog_legacy_snapshots where object_type=? and object_key=?').get('record', location.id)).toBeTruthy()
    expect(JSON.parse((db.prepare('select bindings_json from folio_projection_baselines').get() as { bindings_json: string }).bindings_json).warehouseName.fieldName).toBe('仓库名称')
    expect(JSON.parse((db.prepare('select fields_json from folio_projection_baselines').get() as { fields_json: string }).fields_json).unboundSourceFact).toBe('保留原值')
    expect((db.prepare('select count(*) as count from folio_record_revisions where record_id=?').get(location.id) as { count: number }).count).toBe(2)
    expect(JSON.parse((db.prepare('select fields_json from folio_records where id=?').get(location.id) as { fields_json: string }).fields_json)['联系人']).toBe('合成联系人')
    db.close()
    // v2 is a historical intermediate step, not the current runtime schema.
    expect(() => createRepository(path)).toThrow('catalog v3')
  })

  it('rejects changed records and rolls back every write', () => {
    const { db, location } = fixture()
    const plan = buildCatalogV2Plan(db)
    plan.records.forEach((row) => { row.reviewed = true })
    plan.projectionBaselines.forEach((row) => { row.reviewed = true })
    db.prepare('update folio_records set version=version+1 where id=?').run(location.id)
    expect(() => applyCatalogV2Plan(db, plan)).toThrow('版本或内容已变化')
    expect((db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(0)
    expect(db.prepare("select 1 from sqlite_master where name='folio_catalog_legacy_snapshots'").get()).toBeUndefined()
    db.close()
  })

  it('rejects new projection bindings that would overwrite source contact facts', () => {
    const { db, location } = fixture()
    const plan = buildCatalogV2Plan(db)
    plan.records.forEach((row) => { row.reviewed = true })
    plan.projectionBaselines.forEach((row) => { row.reviewed = true; row.fields.receiverName = '来源联系人'; row.bindings.receiverName = { recordId: location.id, fieldName: '联系人' } })
    expect(() => applyCatalogV2Plan(db, plan)).toThrow('会造成首次投影写入')
    db.close()
  })

  it('does not let an approved plan rewrite an existing business name', () => {
    const { db, group } = fixture()
    const plan = buildCatalogV2Plan(db)
    plan.records.forEach((row) => { row.reviewed = true })
    plan.projectionBaselines.forEach((row) => { row.reviewed = true })
    plan.records.find((row) => row.id === group.id)!.fields['集团名称'] = '擅自改名'
    expect(() => applyCatalogV2Plan(db, plan)).toThrow('迁移范围外的业务字段')
    db.close()
  })

  it.each([
    ['停用关系', { 资料状态: '停用' }],
    ['过期关系', { 有效止日: '2020-01-01' }],
    ['非归属关系', { 关系类型: '签约公司' }],
  ] as const)('%s only remains as history and is not suggested as current ownership', (_label, changed) => {
    const { db, group, entity, membership } = fixture()
    const old = JSON.parse((db.prepare('select fields_json from folio_records where id=?').get(membership.id) as { fields_json: string }).fields_json) as Record<string, unknown>
    db.prepare('update folio_records set fields_json=? where id=?').run(JSON.stringify({ ...old, ...changed }), membership.id)
    const plan = buildCatalogV2Plan(db)
    const entityPlan = plan.records.find((row) => row.id === entity.id)!
    expect(entityPlan.fields['所属集团']).toEqual([])
    expect(entityPlan.baselineFields!['所属集团']).toEqual([])
    for (const row of plan.records) row.reviewed = true
    for (const row of plan.projectionBaselines) row.reviewed = true
    // A reviewer can still select this group using separate verified evidence.
    entityPlan.fields['所属集团'] = [group.id]
    entityPlan.baselineFields!['所属集团'] = [group.id]
    expect(applyCatalogV2Plan(db, plan)).toMatchObject({ historicalMemberships: 1 })
    expect((db.prepare('select fields_json from folio_records where id=?').get(membership.id) as { fields_json: string }).fields_json).toBe(JSON.stringify({ ...old, ...changed }))
    db.close()
  })

  it('allows a reviewed plan to clear a current relationship suggestion', () => {
    const { db, entity } = fixture()
    const plan = buildCatalogV2Plan(db)
    const entityPlan = plan.records.find((row) => row.id === entity.id)!
    expect(entityPlan.fields['所属集团']).toHaveLength(1)
    entityPlan.fields['所属集团'] = []
    entityPlan.baselineFields!['所属集团'] = []
    for (const row of plan.records) row.reviewed = true
    for (const row of plan.projectionBaselines) row.reviewed = true
    expect(applyCatalogV2Plan(db, plan).alreadyApplied).toBe(false)
    expect(JSON.parse((db.prepare('select fields_json from folio_records where id=?').get(entity.id) as { fields_json: string }).fields_json)['所属集团']).toEqual([])
    db.close()
  })

  it.each(['uncertain', 'error', 'missing', 'pending', 'conflict', 'synced'] as const)('does not erase unresolved %s sync state or error', (status) => {
    const { db, location } = fixture()
    const plan = buildCatalogV2Plan(db)
    for (const row of plan.records) row.reviewed = true
    for (const row of plan.projectionBaselines) row.reviewed = true
    db.prepare('update folio_records set sync_status=?,sync_error=? where id=?').run(status, '待核对来源证据', location.id)
    expect(() => applyCatalogV2Plan(db, plan)).toThrow('须先核对同步结果')
    const row = db.prepare('select version,sync_status,sync_error from folio_records where id=?').get(location.id) as { version: number; sync_status: string; sync_error: string }
    expect(row).toMatchObject({ version: location.version, sync_status: status, sync_error: '待核对来源证据' })
    expect((db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(0)
    expect(db.prepare("select 1 from sqlite_master where name='folio_catalog_legacy_snapshots'").get()).toBeUndefined()
    db.close()
  })
})
