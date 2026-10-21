import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReadModelFixture, type ReadModelFixture } from '../scripts/fixtures/readModel.js'
import { createReadModelService } from './readModelService.js'
import { normalizeFields } from './catalog.js'

const fixtures: ReadModelFixture[] = []
afterEach(() => { vi.restoreAllMocks(); for (const fixture of fixtures.splice(0)) fixture.close() })
function setup() {
  const fixture = createReadModelFixture(); fixtures.push(fixture)
  return { ...fixture, service: createReadModelService(fixture.repository, fixture.client, { mode: 'isolated' }) }
}
function product(f: ReadModelFixture) { return f.repository.findRecordByExternalId('products', 'rec_product')! }
function group(f: ReadModelFixture) { return f.repository.findRecordByExternalId('groups', 'rec_group')! }

describe('isolated read model publication', () => {
  it('imports the full dependency graph atomically, derives SKU facts locally and replays unchanged values', async () => {
    const f = setup(); const first = await f.service.run()
    expect(first.batch.status).toBe('published'); expect(f.repository.listRecords()).toHaveLength(5)
    const ids = f.repository.listRecords().map(r => [r.id, r.version]).sort()
    const sku = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    expect(sku.fields['所属产品']).toEqual([product(f).id]); expect(sku.fields['规格名称']).toBeTruthy()
    expect(f.source.skus[0].fields['规格名称']).toBeUndefined()
    await f.service.run(); expect(f.repository.listRecords().map(r => [r.id, r.version]).sort()).toEqual(ids)
    expect(f.requests.filter(r => r.method !== 'GET').every(r => r.method === 'POST' && r.path.endsWith('/tenant_access_token/internal'))).toBe(true)
  })
  it('keeps stable IDs, source mappings and immutable historical fields across renames', async () => {
    const f = setup(); await f.service.run(); const before = group(f)
    f.repository.registerSourceMapping({ kind: 'groups', sourceSystem: 'richer', sourceTable: 'customer_groups', sourceRecordId: 'qa-source', recordId: before.id, externalId: 'rec_group' })
    f.source.groups[0].fields['集团名称'] = 'QA新版集团'; await f.service.run()
    expect(group(f)).toMatchObject({ id: before.id, version: before.version + 1, fields: { 集团名称: 'QA新版集团' } })
    expect(f.repository.listSourceMappings()[0].recordId).toBe(before.id)
    expect(f.repository.listRecordRevisions('groups', before.id).find(r => r.version === before.version)!.fields).toEqual(before.fields)
  })
  it('does not publish any first version when one record is invalid', async () => {
    const f = setup(); f.source.skus[0].fields['每包装净含量'] = -1
    await expect(f.service.run()).rejects.toThrow('校验失败')
    expect(f.repository.listRecords()).toEqual([]); expect(f.service.status()).toMatchObject({ status: 'failed', snapshotReady: true })
  })
  it('retains all effective fields on validation failure and recovers rejected records from a later valid snapshot', async () => {
    const f = setup(); await f.service.run(); const before = group(f); const beforeProduct = product(f)
    f.source.groups[0].fields['集团名称'] = ''; f.source.products[0].fields['产品名称'] = 'QA待发布新名'
    await expect(f.service.run()).rejects.toThrow('校验失败')
    expect(group(f)).toMatchObject({ id: before.id, fields: before.fields, availability: 'archived', version: before.version + 1 })
    expect(product(f).fields).toEqual(beforeProduct.fields)
    f.source.groups[0].fields['集团名称'] = 'QA修复后集团'; await f.service.run()
    expect(group(f)).toMatchObject({ id: before.id, availability: 'available', fields: { 集团名称: 'QA修复后集团' } })
    expect(product(f).fields['产品名称']).toBe('QA待发布新名')
  })
  it('rolls back records, revisions and baselines when a late write fails', async () => {
    const f = setup(); await f.service.run(); const before = group(f)
    const revisions = f.repository.listRecordRevisions('groups', before.id); const baseline = f.repository.getSyncBaseline(before.id)
    f.source.groups[0].fields['集团名称'] = 'QA不应部分发布'; f.source.locations[0].fields['仓库名称'] = 'QA触发故障'
    const original = f.repository.upsertSyncRecord.bind(f.repository)
    vi.spyOn(f.repository, 'upsertSyncRecord').mockImplementation(input => { if (input.kind === 'locations') throw new Error('injected late failure'); return original(input) })
    await expect(f.service.run()).rejects.toThrow('injected late failure')
    expect(group(f).fields).toEqual(before.fields); expect(group(f).version).toBe(before.version)
    expect(f.repository.listRecordRevisions('groups', before.id)).toEqual(revisions)
    expect(f.repository.getSyncBaseline(before.id)).toEqual(baseline); expect(f.service.status()?.status).toBe('failed')
  })
  it('does not deactivate last valid data on network or schema failure', async () => {
    const f = setup(); await f.service.run(); const before = group(f)
    f.faults.kind = 'products'; await expect(f.service.run()).rejects.toThrow()
    expect(group(f)).toEqual(before); delete f.faults.kind
    f.fields.products[0].type = 2; await expect(f.service.run()).rejects.toThrow()
    expect(group(f)).toEqual(before)
  })
  it('does not treat list absence as deletion when individual read still succeeds', async () => {
    const f = setup(); await f.service.run(); const before = group(f)
    const list = f.client.listRecords.bind(f.client)
    const client = { ...f.client, listRecords: async (kind: Parameters<typeof list>[0]) => kind === 'groups' ? [] : list(kind) }
    await createReadModelService(f.repository, client, { mode: 'isolated' }).run()
    expect(group(f)).toMatchObject({ id: before.id, version: before.version, availability: 'available' })
  })
  it('preserves deletion tombstones and required dependent fields, without deleting history or mappings', async () => {
    const f = setup(); await f.service.run(); const before = product(f); const sku = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    f.repository.registerSourceMapping({ kind: 'products', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'qa-product', recordId: before.id, externalId: 'rec_product' })
    f.source.products = []; f.source.skus[0].fields['所属产品'] = []
    await f.service.run()
    expect(product(f)).toMatchObject({ id: before.id, fields: before.fields, availability: 'archived', readModelState: { status: 'deleted' } })
    expect(f.repository.getRecord('skus', sku.id)).toMatchObject({ fields: sku.fields, availability: 'archived' })
    expect(f.repository.listSourceMappings()).toHaveLength(1)
    expect(f.repository.listRecordRevisions('products', before.id).find(r => r.version === before.version)!.availability).toBe('available')
  })
  it('uses a new identity for same-name recreation and never auto-restores a deleted external ID', async () => {
    const f = setup(); await f.service.run(); const before = product(f); const raw = structuredClone(f.source.products[0])
    f.source.products = []; f.source.skus[0].fields['所属产品'] = []; await f.service.run()
    f.source.products = [{ ...raw, record_id: 'rec_product_recreated', fields: { ...raw.fields, 编号: 'QA-PRODUCT-RECREATED' } }, raw]; await f.service.run()
    expect(f.repository.findRecordByExternalId('products', 'rec_product_recreated')!.id).not.toBe(before.id)
    expect(product(f).availability).toBe('archived')
  })
  it('blocks required SKU dependents of an inactive product and safely re-enables them', async () => {
    const f = setup(); await f.service.run(); const sku = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    f.source.products[0].fields['资料状态'] = '停用'; await f.service.run()
    expect(product(f).availability).toBe('archived'); expect(f.repository.getRecord('skus', sku.id).availability).toBe('archived')
    f.source.products[0].fields['资料状态'] = '使用中'; await f.service.run()
    expect(product(f).availability).toBe('available'); expect(f.repository.getRecord('skus', sku.id).availability).toBe('available')
  })
  it('does not invent deactivation rules for optional group associations', async () => {
    const f = setup(); await f.service.run(); f.source.groups[0].fields['资料状态'] = '停用'; await f.service.run()
    expect(group(f).availability).toBe('archived')
    expect(f.repository.findRecordByExternalId('entities', 'rec_entity')!.availability).toBe('available')
    expect(f.repository.findRecordByExternalId('locations', 'rec_location')!.availability).toBe('available')
  })
  it('retains confirmed child deletion when its required parent is also deleted', async () => {
    const f = setup(); await f.service.run(); const before = product(f); const sku = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    f.source.products = []; f.source.skus = []
    await f.service.run()
    for (const record of [before, sku]) {
      expect(f.repository.getRecord(record.kind, record.id)).toMatchObject({ fields: record.fields, availability: 'archived', readModelState: { status: 'deleted', reason: '完整采集后逐记录确认不存在' } })
    }
    await f.service.run()
    expect(f.repository.getRecord('skus', sku.id)).toMatchObject({ availability: 'archived', readModelState: { status: 'deleted' } })
  })
  it('preserves existing optional group links after confirmed deletion without deactivating their owners', async () => {
    const f = setup(); await f.service.run(); const before = group(f)
    const entity = f.repository.findRecordByExternalId('entities', 'rec_entity')!; const location = f.repository.findRecordByExternalId('locations', 'rec_location')!
    f.source.groups = []; f.source.entities[0].fields['全名'] = 'QA主体新名'; f.source.locations[0].fields['仓库名称'] = 'QA仓库新名'
    await f.service.run()
    expect(group(f)).toMatchObject({ id: before.id, availability: 'archived', readModelState: { status: 'deleted' } })
    expect(f.repository.getRecord('entities', entity.id)).toMatchObject({ availability: 'available', fields: { 全名: 'QA主体新名', 所属集团: [before.id] } })
    expect(f.repository.getRecord('locations', location.id)).toMatchObject({ availability: 'available', fields: { 仓库名称: 'QA仓库新名', 所属集团: [before.id] } })
    await f.service.run()
    expect(f.repository.getRecord('entities', entity.id).availability).toBe('available')
    expect(f.repository.getRecord('locations', location.id).availability).toBe('available')
  })
  it.each(['unknown', 'wrong-kind'])('rejects %s optional group identities rather than inventing a historical link', async identity => {
    const f = setup(); await f.service.run(); const before = f.repository.findRecordByExternalId('entities', 'rec_entity')!
    f.source.groups = []; f.source.entities[0].fields['所属集团'] = [identity === 'unknown' ? 'rec_other_source_group' : 'rec_product']
    await expect(f.service.run()).rejects.toThrow('校验失败')
    expect(f.repository.getRecord('entities', before.id)).toMatchObject({ fields: before.fields, availability: 'archived', readModelState: { status: 'rejected' } })
  })
  it('refuses a different source before it can reinterpret historical optional group identities', async () => {
    const f = setup(); await f.service.run(); const before = f.repository.listRecords()
    f.source.groups = []
    const otherSource = createReadModelService(f.repository, { ...f.client, sourceIdentity: 'synthetic_other_source' }, { mode: 'isolated' })
    await expect(otherSource.run()).rejects.toThrow('绑定其他来源')
    expect(f.repository.listRecords()).toEqual(before)
  })
  it('rejects new optional links to a known deleted group and new records using that group', async () => {
    const f = setup(); f.source.entities[0].fields['所属集团'] = []; await f.service.run()
    const before = f.repository.findRecordByExternalId('entities', 'rec_entity')!
    f.source.groups = []; f.source.entities[0].fields['所属集团'] = ['rec_group']
    f.source.locations.push({ record_id: 'rec_new_location', fields: { 编号: 'QA-L02', 仓库名称: 'QA新仓库', 所属集团: ['rec_group'], 资料状态: '使用中' } })
    await expect(f.service.run()).rejects.toThrow('校验失败')
    expect(f.repository.getRecord('entities', before.id)).toMatchObject({ fields: before.fields, readModelState: { status: 'rejected' } })
    expect(f.repository.findRecordByExternalId('locations', 'rec_new_location')).toBeNull()
  })
  it('does not resurrect the underlying archived record even with an existing read-state overlay', async () => {
    const f = setup(); await f.service.run(); const before = group(f)
    const missing = f.repository.markSyncStatus(before.id, { status: 'missing', expectedVersion: before.version })
    f.repository.archiveMissingRecord({ id: before.id, expectedVersion: missing.version, actorAuthUserId: 'qa' })
    f.source.groups[0].fields['集团名称'] = 'QA不能自动恢复'; await f.service.run()
    expect(group(f)).toMatchObject({ availability: 'archived', fields: before.fields })
  })
  it('refuses to adopt unreconciled local-only records', async () => {
    const f = setup(); const local = f.repository.createRecord({ kind: 'groups', fields: normalizeFields('groups', { 集团名称: 'QA本地独有' }), actorAuthUserId: 'qa' })
    await expect(f.service.run()).rejects.toThrow('未对账'); expect(f.repository.listRecords()).toHaveLength(1)
    expect(f.repository.getRecord('groups', local.id).fields).toEqual(local.fields)
  })
  it('coalesces one service run and rejects an older collector after a newer reservation publishes', async () => {
    const f = setup(); await f.service.run()
    let release!: () => void; let entered!: () => void
    const ready = new Promise<void>(resolve => { entered = resolve }); const gate = new Promise<void>(resolve => { release = resolve })
    const older = createReadModelService(f.repository, { ...f.client, listFields: async kind => { if (kind === 'groups') { entered(); await gate }; return f.client.listFields(kind) } }, { mode: 'isolated' })
    const waiting = older.run(); const rejected = expect(waiting).rejects.toThrow('过期'); expect(older.run()).toBe(waiting); await ready
    f.source.groups[0].fields['集团名称'] = 'QA新采集获胜'; await f.service.run(); release(); await rejected
    expect(group(f).fields['集团名称']).toBe('QA新采集获胜'); expect(older.status()?.status).toBe('failed')
  })
  it('publishes an unbound source package change to 件 while preserving history and replaying idempotently', async () => {
    const f = setup(); f.source.skus[0].fields['包装单位'] = '箱'; await f.service.run()
    const before = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    f.source.skus[0].fields['包装单位'] = '件'
    expect((await f.service.run()).batch.status).toBe('published')
    const after = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    expect(after).toMatchObject({ id: before.id, externalId: before.externalId, version: before.version + 1, fields: { ...before.fields, 包装单位: '件', 规格名称: '500 g/件' } })
    expect(f.repository.listRecordRevisions('skus', before.id).find(revision => revision.version === before.version)!.fields).toEqual(before.fields)
    const revisions = f.repository.listRecordRevisions('skus', after.id)
    expect((await f.service.run()).batch.status).toBe('published')
    expect(f.repository.findRecordByExternalId('skus', 'rec_sku')).toEqual(after)
    expect(f.repository.listRecordRevisions('skus', after.id)).toEqual(revisions)
    expect(f.source.skus[0].fields['规格名称']).toBeUndefined()
    expect(f.requests.filter(request => request.method !== 'GET').every(request => request.method === 'POST' && request.path.endsWith('/tenant_access_token/internal'))).toBe(true)
  })
  it('accepts an unchanged 件 package for a Stoka-bound SKU', async () => {
    const f = setup(); f.source.skus[0].fields['包装单位'] = '件'; await f.service.run()
    const sku = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    f.repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'qa-bound-piece-sku', recordId: sku.id, externalId: 'rec_sku' })
    expect((await f.service.run()).batch.status).toBe('published')
    expect(f.repository.getRecord('skus', sku.id)).toMatchObject({ fields: sku.fields, version: sku.version, availability: 'available', readModelState: { status: 'available' } })
  })
  it('quarantines a bound package change from 箱 to 件 without rewriting historical facts', async () => {
    const f = setup(); f.source.skus[0].fields['包装单位'] = '箱'; await f.service.run()
    const sku = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    f.repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'qa-bound-box-sku', recordId: sku.id, externalId: 'rec_sku' })
    f.source.skus[0].fields['包装单位'] = '件'
    await expect(f.service.run()).rejects.toThrow('校验失败')
    expect(f.repository.getRecord('skus', sku.id)).toMatchObject({ fields: sku.fields, availability: 'archived', readModelState: { status: 'rejected' } })
    expect(f.repository.listRecordRevisions('skus', sku.id).find(revision => revision.version === sku.version)!.fields).toEqual(sku.fields)
  })
  it('quarantines a changed bound SKU instead of allowing new use of old packaging facts', async () => {
    const f = setup(); await f.service.run(); const sku = f.repository.findRecordByExternalId('skus', 'rec_sku')!
    f.repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'qa-bound-sku', recordId: sku.id, externalId: 'rec_sku' })
    f.source.skus[0].fields['每包装净含量'] = 1000
    await expect(f.service.run()).rejects.toThrow('校验失败')
    expect(f.repository.getRecord('skus', sku.id)).toMatchObject({ fields: sku.fields, availability: 'archived', readModelState: { status: 'rejected' } })
    expect(f.repository.listRecordRevisions('skus', sku.id).find(r => r.version === sku.version)!.fields).toEqual(sku.fields)
  })
  it('does not call a permission failure proof of deletion', async () => {
    const f = setup(); await f.service.run(); const before = group(f)
    const client = { ...f.client, listRecords: async (kind: Parameters<typeof f.client.listRecords>[0]) => kind === 'groups' ? [] : f.client.listRecords(kind), getRecordIfExists: async () => { throw new Error('permission denied') } }
    await expect(createReadModelService(f.repository, client, { mode: 'isolated' }).run()).rejects.toThrow('permission denied')
    expect(group(f)).toEqual(before)
  })

})
