import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createReadModelFixture, type ReadModelFixture } from '../scripts/fixtures/readModel.js'
import { decodeExternalFields } from './feishuCodec.js'
import { collectReadSnapshot } from './feishuSnapshot.js'
import { FOLIO_KINDS } from './feishuClient.js'
import { createReadModelService } from './readModelService.js'

const fixtures: ReadModelFixture[] = []
afterEach(() => { for (const fixture of fixtures.splice(0)) fixture.close() })
function fixture(seed = true) {
  const f = createReadModelFixture(); fixtures.push(f)
  for (const kind of FOLIO_KINDS) f.source[kind][0].fields['资料状态'] = null
  if (seed) for (const kind of ['groups', 'entities', 'products', 'skus', 'locations'] as const) {
    const external = f.source[kind][0]
    f.repository.upsertSyncRecord({ kind, externalId: external.record_id, code: String(external.fields['编号']),
      fields: decodeExternalFields(kind, external, f.repository), actorAuthUserId: 'legacy:import' })
  }
  return { ...f, service: createReadModelService(f.repository, f.client, { mode: 'isolated' }) }
}
function record(f: ReadModelFixture, kind: typeof FOLIO_KINDS[number]) {
  return f.repository.findRecordByExternalId(kind, f.source[kind][0].record_id)!
}
function editFixtureDb(f: ReadModelFixture, sql: string, ...args: string[]) {
  const db = new DatabaseSync(f.path)
  try { db.prepare(sql).run(...args) } finally { db.close() }
}
async function reproduceOldPublication(f: ReadModelFixture) {
  const store = f.repository.readModel!
  const snapshot = await collectReadSnapshot(f.client)
  const batch = store.stage(snapshot, f.client.sourceIdentity)
  store.setSnapshot(batch.id, snapshot)
  store.publish(batch.id, context => {
    for (const row of f.repository.listRecords()) context.setState(row.id, {
      status: 'disabled', reason: row.kind === 'skus' ? '必需的上级资料已不可用' : '来源已停用或状态尚未确认',
    })
  })
}

describe('historical empty-status compatibility', () => {
  it('restores all five legacy kinds without changing source fields, identities or replay versions', async () => {
    const f = fixture(); const originals = f.repository.listRecords()
    await reproduceOldPublication(f)
    expect(f.repository.listRecords().every(row => row.availability === 'archived')).toBe(true)
    await f.service.run()
    for (const before of originals) expect(f.repository.getRecord(before.kind, before.id)).toMatchObject({
      id: before.id, fields: before.fields, availability: 'available', readModelState: { status: 'available' },
    })
    const versions = f.repository.listRecords().map(row => [row.id, row.version])
    await createReadModelService(f.repository, f.client, { mode: 'isolated' }).run()
    await f.service.run()
    expect(f.repository.listRecords().map(row => [row.id, row.version])).toEqual(versions)
    expect(FOLIO_KINDS.every(kind => f.source[kind][0].fields['资料状态'] === null)).toBe(true)
    expect(f.requests.filter(request => request.method !== 'GET').every(request => request.path.endsWith('/tenant_access_token/internal'))).toBe(true)
  })

  it('requires pre-cutover exact-identity use evidence when old revisions lack availability metadata', async () => {
    const f = fixture(); const sku = record(f, 'skus')
    f.repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'qa-legacy-sku', recordId: sku.id, externalId: sku.externalId })
    editFixtureDb(f, 'update folio_source_mappings set created_at=? where record_id=?', '2020-01-01T00:00:00.000Z', sku.id)
    editFixtureDb(f, 'update folio_record_revisions set availability=null where record_id=?', sku.id)
    await reproduceOldPublication(f); await f.service.run()
    expect(record(f, 'skus').availability).toBe('available')
  })

  it('keeps restored legacy records available when source fields change in the same publication', async () => {
    const f = fixture(); await reproduceOldPublication(f)
    f.source.products[0].fields['产品名称'] = 'QA 更新后的产品'
    await f.service.run()
    expect(record(f, 'products')).toMatchObject({ availability: 'available', fields: { 产品名称: 'QA 更新后的产品' } })
    const version = record(f, 'products').version
    await f.service.run(); await f.service.run()
    expect(record(f, 'products')).toMatchObject({ availability: 'available', version })
    expect(record(f, 'skus').availability).toBe('available')
  })

  it('recovers a corrected validation rejection without treating its overlay as a real archive', async () => {
    const f = fixture(); await reproduceOldPublication(f)
    f.source.locations[0].fields['仓库名称'] = ''
    await expect(f.service.run()).rejects.toThrow('校验失败')
    expect(record(f, 'locations').readModelState?.status).toBe('rejected')
    f.source.locations[0].fields['仓库名称'] = 'QA 修正后的仓库'
    await f.service.run(); const version = record(f, 'locations').version
    await f.service.run()
    expect(record(f, 'locations')).toMatchObject({ availability: 'available', version, fields: { 仓库名称: 'QA 修正后的仓库' } })
  })

  it('keeps changed children disabled with their parent and restores them after parent reactivation', async () => {
    const f = fixture(); await reproduceOldPublication(f); await f.service.run()
    f.source.products[0].fields['资料状态'] = '停用'; await f.service.run()
    f.source.skus[0].fields['编号'] = 'QA-CHANGED-SKU'
    await f.service.run()
    expect(record(f, 'skus')).toMatchObject({ availability: 'archived', code: 'QA-CHANGED-SKU', readModelState: { status: 'disabled' } })
    const disabledVersion = record(f, 'skus').version
    await f.service.run(); expect(record(f, 'skus').version).toBe(disabledVersion)
    f.source.products[0].fields['资料状态'] = '使用中'; await f.service.run()
    expect(record(f, 'skus').availability).toBe('available')
    const restoredVersion = record(f, 'skus').version
    await f.service.run(); expect(record(f, 'skus')).toMatchObject({ availability: 'available', version: restoredVersion })
  })

  it.each(['missing', 'late', 'different-external-id'])('does not use %s mapping as historical proof', async mode => {
    const f = fixture(); const sku = record(f, 'skus')
    editFixtureDb(f, 'update folio_record_revisions set availability=null where record_id=?', sku.id)
    if (mode !== 'missing') {
      f.repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'qa-unproven', recordId: sku.id, externalId: sku.externalId })
      editFixtureDb(f, 'update folio_source_mappings set created_at=?,external_id=? where record_id=?',
        mode === 'late' ? '2099-01-01T00:00:00.000Z' : '2020-01-01T00:00:00.000Z', mode === 'different-external-id' ? 'rec_unrelated' : sku.externalId!, sku.id)
    }
    await reproduceOldPublication(f); await f.service.run()
    expect(record(f, 'skus').readModelState?.status).toBe('disabled')
  })

  it('does not promote new empty records before or after the initial baseline, even with matching labels', async () => {
    const fresh = fixture(false); await fresh.service.run()
    expect(fresh.repository.listRecords().every(row => row.availability === 'archived')).toBe(true)
    const f = fixture(); await reproduceOldPublication(f); await f.service.run()
    f.source.products.push({ record_id: 'rec_new_unknown', fields: { ...f.source.products[0].fields, 编号: 'QA-NEW' } })
    await f.service.run()
    expect(f.repository.findRecordByExternalId('products', 'rec_new_unknown')?.readModelState?.status).toBe('disabled')
  })

  it.each(['停用', '使用中'])('does not revive cleared status after an explicit %s decision', async status => {
    const f = fixture(); await reproduceOldPublication(f); await f.service.run()
    f.source.products[0].fields['资料状态'] = status; await f.service.run()
    f.source.products[0].fields['资料状态'] = null; await f.service.run()
    expect(record(f, 'products').readModelState?.status).toBe('disabled')
    expect(record(f, 'skus').readModelState?.status).toBe('disabled')
  })

  it('retains a stop observed in a rejected batch even though committed fields stayed empty', async () => {
    const f = fixture(); await reproduceOldPublication(f)
    f.source.products[0].fields['资料状态'] = '停用'; f.source.locations[0].fields['仓库名称'] = ''
    await expect(f.service.run()).rejects.toThrow('校验失败')
    expect(record(f, 'products').fields['资料状态']).toBeNull()
    f.source.products[0].fields['资料状态'] = null; f.source.locations[0].fields['仓库名称'] = 'QA 仓库'
    await f.service.run()
    expect(record(f, 'products').readModelState?.status).toBe('disabled')
    expect(record(f, 'skus').readModelState?.status).toBe('disabled')
  })

  it('rejects pre-cutover stop history and restored external identities as empty-status proof', async () => {
    const f = fixture(); const p = record(f, 'products')
    f.repository.upsertSyncRecord({ kind: 'products', id: p.id, externalId: p.externalId, expectedVersion: p.version, fields: { ...p.fields, 资料状态: '停用' }, actorAuthUserId: 'legacy:stop' })
    const stopped = record(f, 'products')
    f.repository.upsertSyncRecord({ kind: 'products', id: p.id, externalId: p.externalId, expectedVersion: stopped.version, fields: p.fields, actorAuthUserId: 'legacy:clear' })
    await reproduceOldPublication(f); await f.service.run()
    expect(record(f, 'products').readModelState?.status).toBe('disabled')
    const other = fixture(); const sku = record(other, 'skus')
    editFixtureDb(other, 'update folio_record_revisions set external_id=? where record_id=?', 'rec_old_identity', sku.id)
    await reproduceOldPublication(other); await other.service.run()
    expect(record(other, 'skus').readModelState?.status).toBe('disabled')
  })

  it('keeps explicit archive and confirmed deletion tombstones while preserving required-parent propagation', async () => {
    const f = fixture(); const archived = record(f, 'locations')
    editFixtureDb(f, "update folio_records set availability='archived' where id=?", archived.id)
    await reproduceOldPublication(f); await f.service.run()
    expect(record(f, 'locations').readModelState?.status).toBe('deleted')
    const oldProduct = { ...f.source.products[0], fields: { ...f.source.products[0].fields } }
    f.source.products = []; await f.service.run()
    expect(f.repository.getRecord('skus', record(f, 'skus').id).availability).toBe('archived')
    f.source.products.push(oldProduct); await f.service.run()
    expect(record(f, 'products').readModelState?.status).toBe('deleted')
    expect(record(f, 'skus').availability).toBe('archived')
  })

  it('does not accept unknown values or a missing status column as legacy emptiness', async () => {
    const f = fixture(); await reproduceOldPublication(f)
    f.source.products[0].fields['资料状态'] = '未知'
    await expect(f.service.run()).rejects.toThrow('校验失败')
    f.source.products[0].fields['资料状态'] = null
    await f.service.run(); expect(record(f, 'products').availability).toBe('archived')
    const other = fixture(); await reproduceOldPublication(other)
    other.fields.products = other.fields.products.filter(field => field.field_name !== '资料状态')
    await expect(other.service.run()).rejects.toThrow()
    expect(record(other, 'products').availability).toBe('archived')
  })
})
