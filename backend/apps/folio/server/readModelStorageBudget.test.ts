import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReadModelFixture, type ReadModelFixture } from '../scripts/fixtures/readModel.js'
import { createReadModelService } from './readModelService.js'
import { createReadModelHttpService } from './readModelHttp.js'
import { createRepository, type Repository } from './repository.js'
import { readModelStorageLimits } from './readModelPayloadStorage.js'
import { FOLIO_KINDS } from './feishuClient.js'
import type { FeishuReadSnapshot } from './feishuSnapshot.js'

let fixture: ReadModelFixture
const opened: Repository[] = []
beforeEach(() => { fixture = createReadModelFixture() })
afterEach(() => { for (const repo of opened.splice(0)) repo.close(); fixture.close(); vi.unstubAllEnvs() })
function reopen() { const repo = createRepository(fixture.path, { readModel: 'isolated' }); opened.push(repo); return repo }
const empty = (): FeishuReadSnapshot => ({ status: 'unpublished', tables: Object.fromEntries(FOLIO_KINDS.map(kind => [kind, { fields: [], records: [] }])) as unknown as FeishuReadSnapshot['tables'] })
function inspect() {
  const db = new DatabaseSync(fixture.path, { readOnly: true })
  try {
    const payloads = db.prepare('select count(*) as count,sum(length(cast(payload_json as blob))) as bytes from folio_read_model_payloads').get()!
    return { payloads: Number(payloads.count), payloadBytes: Number(payloads.bytes), batches: Number(db.prepare('select count(*) as n from folio_read_model_batches').get()!.n), pages: Number(db.prepare('pragma page_count').get()!.page_count), pageSize: Number(db.prepare('pragma page_size').get()!.page_size) }
  } finally { db.close() }
}
it('100 unchanged complete publications share payloads and retain stable state versions', async () => {
  const model = createReadModelService(fixture.repository, fixture.client, { mode: 'isolated' })
  const first = await model.run(); await model.run()
  const before = inspect(); const record = fixture.repository.listRecords()[0]
  const state = fixture.repository.readModel!.getState(record.id)
  for (let i = 0; i < 100; i++) await model.run()
  const after = inspect()
  expect(after.payloads).toBe(before.payloads); expect(after.payloadBytes).toBe(before.payloadBytes)
  expect(after.batches - before.batches).toBe(100)
  expect(fixture.repository.readModel!.getState(record.id)).toEqual(state)
  expect(fixture.repository.listRecordRevisions(record.kind, record.id)).toHaveLength(1)
  expect(fixture.repository.readModel!.get(first.batch.id).snapshot.tables.groups.records[0].fields['集团名称']).toBe('QA 集团')
  fixture.source.groups[0].fields['集团名称'] = 'QA changed'
  await model.run()
  expect(inspect().payloads).toBeGreaterThan(after.payloads)
  expect(fixture.repository.readModel!.get(first.batch.id).snapshot.tables.groups.records[0].fields['集团名称']).toBe('QA 集团')
  console.log('synthetic-storage-growth', JSON.stringify({ before, after, physicalPageGrowth: (after.pages - before.pages) * after.pageSize, chargedGrowth: 100 * 2048 }))
})
it('deduplicates stable object key order while preserving different payloads', () => {
  const store = fixture.repository.readModel!; const a = empty()
  const first = store.stage(a); store.setSnapshot(first.id, a)
  const count = inspect().payloads
  const reversed = { tables: Object.fromEntries(Object.entries(a.tables).reverse()), status: 'unpublished' } as FeishuReadSnapshot
  const next = store.stage(reversed); store.setSnapshot(next.id, reversed)
  expect(inspect().payloads).toBe(count)
  const changed = empty(); changed.tables.groups.records.push({ record_id: 'synthetic', fields: { name: 'different' } })
  store.setSnapshot(next.id, changed)
  expect(inspect().payloads).toBe(count + 1)
  expect(store.get(first.id).snapshot).toEqual(a)
  changed.tables.groups.records.push({ record_id: 'second', fields: { name: 'second' } })
  store.setSnapshot(next.id, changed); const orderedCount = inspect().payloads
  changed.tables.groups.records.reverse(); store.setSnapshot(next.id, changed)
  expect(inspect().payloads).toBe(orderedCount + 1)
  expect(store.get(next.id).snapshot.tables.groups.records[0].record_id).toBe('second')
})
it('uses one durable batch budget across handles and preserves a published batch while exposing blocked HTTP status', async () => {
  vi.stubEnv('FOLIO_READ_MODEL_MAX_BATCHES', '2')
  const second = reopen()
  const firstAdapter = createReadModelHttpService(fixture.repository, fixture.client)
  await firstAdapter.run(); await firstAdapter.run()
  const last = fixture.repository.readModel!.latest()!
  expect(last.status).toBe('published')
  await expect(firstAdapter.run()).rejects.toMatchObject({ status: 507 })
  const usage = fixture.repository.readModel!.storageStatus()
  expect(usage.batchCount).toBe(2); expect(usage.blocked).toBe(true)
  for (let i = 0; i < 10; i++) expect(() => second.readModel!.stage(empty(), fixture.client.sourceIdentity)).toThrow('预算')
  expect(second.readModel!.storageStatus()).toEqual(usage)
  expect(firstAdapter.getStatus().lastRun).toMatchObject({ status: 'failed', error: expect.stringContaining('预算') })
  expect(firstAdapter.readiness().ready).toBe(false)
  const restarted = reopen(); const adapter = createReadModelHttpService(restarted, fixture.client)
  expect(restarted.readModel!.latest()?.id).toBe(last.id)
  expect(adapter.getStatus().lastRun?.status).toBe('failed'); expect(adapter.readiness().ready).toBe(false)
  expect(inspect().batches).toBe(2)
  vi.stubEnv('FOLIO_READ_MODEL_MAX_BATCHES', undefined)
  expect(reopen().readModel!.storageStatus()).toMatchObject({ blocked: true, batchLimit: 2 })
  vi.stubEnv('FOLIO_READ_MODEL_MAX_BATCHES', '3'); const raised = reopen()
  expect(raised.readModel!.storageStatus().blocked).toBe(false)
  // An already-open handle uses the newly persisted limit, not its old config.
  await firstAdapter.run(); await expect(createReadModelHttpService(raised, fixture.client).run()).rejects.toMatchObject({ status: 507 })
  expect(inspect().batches).toBe(3)
})
it('rolls back oversized payload and ledger reservation, persists one block, and resumes only after explicit budget increase', () => {
  vi.stubEnv('FOLIO_READ_MODEL_MAX_BYTES', '16384'); const repo = reopen(); const store = repo.readModel!
  const staged = store.stage(empty()); const before = store.storageStatus(); const payloadsBefore = inspect().payloads
  const large = empty(); large.tables.groups.records.push({ record_id: 'synthetic', fields: { large: 'x'.repeat(20_000) } })
  expect(() => store.setSnapshot(staged.id, large)).toThrow('预算')
  expect(store.storageStatus()).toMatchObject({ blocked: true, chargedBytes: before.chargedBytes, batchCount: before.batchCount })
  expect(inspect().payloads).toBe(payloadsBefore)
  expect(store.get(staged.id).snapshotReady).toBe(false)
  expect(() => reopen().readModel!.stage(empty())).toThrow('预算')
  expect(inspect().batches).toBe(1)
  vi.stubEnv('FOLIO_READ_MODEL_MAX_BYTES', '65536'); const resumed = reopen().readModel!
  expect(resumed.storageStatus().blocked).toBe(false)
  // The existing stage still obeys its original order/CAS reservation.
  expect(resumed.setSnapshot(staged.id, large).snapshotReady).toBe(true)
  expect(resumed.storageStatus().chargedBytes).toBeGreaterThan(before.chargedBytes)
})
it('retains ordering and interrupted stage semantics with shared payloads and multiple handles', () => {
  const a = fixture.repository.readModel!; const b = reopen().readModel!
  const old = a.stage(empty()); const latest = b.stage(empty())
  expect(() => a.setSnapshot(old.id, empty())).toThrow('过期')
  expect(a.reject(old.id, 'stale', []).status).toBe('failed')
  expect(reopen().readModel!.latest()).toMatchObject({ id: latest.id, status: 'staged', snapshotReady: false })
  b.setSnapshot(latest.id, empty()); expect(b.publish(latest.id, () => {} ).status).toBe('published')
  expect(a.storageStatus().batchCount).toBe(2)
})
it('adopts legacy inline JSON once without rewriting its historical rows', () => {
  // Synthetic old-version shape: remove only new, empty storage tables in this fixture.
  const db = new DatabaseSync(fixture.path)
  const raw = JSON.stringify(empty())
  try {
    db.exec('drop table folio_read_model_storage; drop table folio_read_model_payloads')
    db.prepare("insert into folio_read_model_batches(id,status,snapshot_json,baseline_json,snapshot_ready,created_at,published_at) values('legacy','published',?,'[]',1,'synthetic','synthetic')").run(raw)
  } finally { db.close() }
  const store = reopen().readModel!
  expect(store.get('legacy').snapshot).toEqual(empty())
  const charge = store.storageStatus().chargedBytes
  expect(charge).toBe(Buffer.byteLength(raw) + 2 + 2048)
  expect(reopen().readModel!.storageStatus().chargedBytes).toBe(charge)
  const check = new DatabaseSync(fixture.path, { readOnly: true })
  try { expect(check.prepare("select snapshot_json from folio_read_model_batches where id='legacy'").get()!.snapshot_json).toBe(raw) } finally { check.close() }
})
it('rejects invalid configured limits and enforces finite hard maxima', () => {
  expect(readModelStorageLimits({})).toEqual({ byteLimit: 512 * 1024 * 1024, batchLimit: 1_000_000 })
  expect(() => readModelStorageLimits({ FOLIO_READ_MODEL_MAX_BYTES: '2147483649' })).toThrow('budget')
  expect(() => readModelStorageLimits({ FOLIO_READ_MODEL_MAX_BATCHES: '1000001' })).toThrow('budget')
  expect(() => readModelStorageLimits({ FOLIO_READ_MODEL_MAX_BYTES: 'NaN' })).toThrow('budget')
})
it('rolls back the entire stage allocation when its first payload exceeds the byte budget', () => {
  vi.stubEnv('FOLIO_READ_MODEL_MAX_BYTES', '16384'); const store = reopen().readModel!
  const large = empty(); large.tables.groups.records.push({ record_id: 'synthetic', fields: { large: 'x'.repeat(20_000) } })
  expect(() => store.stage(large)).toThrow('预算')
  expect(store.storageStatus()).toMatchObject({ blocked: true, batchCount: 0, chargedBytes: 0 })
  expect(inspect()).toMatchObject({ batches: 0, payloads: 0 })
  expect(store.latest()).toBeNull()
})
