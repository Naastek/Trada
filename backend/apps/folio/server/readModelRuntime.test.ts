import { once } from 'node:events'
import type { Server } from 'node:http'
import { writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReadModelFixture, createSyntheticProjectionConsumer, type ReadModelFixture } from '../scripts/fixtures/readModel.js'
import { createReadModelRuntime, parseRuntimeMode } from './readModelRuntime.js'

let fixture: ReadModelFixture
let runtime: ReturnType<typeof createReadModelRuntime> | undefined
let server: Server | undefined
beforeEach(() => { fixture = createReadModelFixture() })
afterEach(async () => { if (server) { await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve())); server = undefined }; await runtime?.stop(); runtime = undefined; fixture.close(); vi.unstubAllEnvs() })
function setup() {
  const releasePath = realpathSync(fixture.directory)
  const sqlitePath = join(releasePath, 'production-synthetic.sqlite')
  const journalPath = join(releasePath, 'journal.json'); const commit = 'a'.repeat(40)
  writeFileSync(join(releasePath, '.trada-release.json'), JSON.stringify({ source: { commit, dirty: false } }))
  const journal = { schemaVersion: 1, phase: 'initializing', releasePath, commit, sqlitePath, sourceIdentity: fixture.client.sourceIdentity, backupDigest: 'b'.repeat(64), history: [{ phase: 'prepared' }, { phase: 'initializing' }] }
  writeFileSync(journalPath, JSON.stringify(journal))
  const consumer = createSyntheticProjectionConsumer()
  const fetcher: typeof fetch = (input, init) => new URL(String(input)).origin === 'https://open.feishu.cn' ? fixture.fetcher(input, init) : consumer.fetcher(input, init)
  const options = { sqlitePath, journalPath, releasePath, commit, config: fixture.config, projectionConfig: consumer.config, paused: false, intervalMs: 60_000, probeToken: 'synthetic_probe_only', fetcher,
    auth: { authOverride: { authUserId: 'qa-admin', username: 'qa-admin', displayName: 'QA', isPlatformAdmin: true, canEdit: true } } }
  return { options, journal, consumer }
}
async function start(options: Parameters<typeof createReadModelRuntime>[0]) {
  runtime = createReadModelRuntime(options)
  server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening')
  return server
}
async function probe() { return request(server!).get('/internal/read-model/status').set('x-trada-internal-token', 'synthetic_probe_only').expect(200) }
it('defaults to legacy and fails closed on unknown runtime or absent permission/configuration', () => {
  expect(parseRuntimeMode(undefined)).toBe('legacy'); expect(parseRuntimeMode('read-model')).toBe('read-model')
  expect(() => parseRuntimeMode('readonly')).toThrow()
  const { options, journal } = setup()
  expect(() => createReadModelRuntime({ ...options, probeToken: '' })).toThrow('probe token')
  expect(() => createReadModelRuntime({ ...options, projectionConfig: null })).toThrow('consumer projection')
  expect(() => createReadModelRuntime({ ...options, journalPath: join(fixture.directory, 'absent.json') })).toThrow()
  writeFileSync(options.journalPath, JSON.stringify({ ...journal, phase: 'prepared' }))
  expect(() => createReadModelRuntime(options)).toThrow('not permitted')
  expect(fixture.requests).toEqual([])
})
it('assembles authorized production with contacts and consumer registration while rejecting every legacy writer', async () => {
  const { options, consumer } = setup()
  vi.stubEnv('NODE_ENV', 'production')
  const app = await start(options)
  await request(app).get('/internal/read-model/status').expect(401)
  await request(app).get('/internal/read-model/status').set('x-trada-internal-token', 'wrong').expect(401)
  expect((await probe()).body.ready).toBe(false)
  await request(app).post('/api/read-model/run').send({}).expect(200)
  const boot = (await request(app).get('/api/bootstrap').expect(200)).body
  expect(boot.masterDataMode).toBe('read-model'); expect(boot.records).toHaveLength(5)
  expect((await probe()).body).toMatchObject({ ready: true, batchStatus: 'published', projection: { status: 'succeeded' } })
  for (const path of ['/api/sync/run', '/api/records/groups', '/api/attachments', '/api/integrations/feishu/events', '/api/deletions/qa/restore', '/api/projection/conflicts/resolve']) await request(app).post(path).send({}).expect(409)
  const entity = boot.records.find((item: { kind: string }) => item.kind === 'entities')
  await request(app).post('/api/contacts').send({ entityId: entity.id, name: 'Synthetic contact', phone: '13800000000', status: '使用中' }).expect(201)
  const group = boot.records.find((item: { kind: string }) => item.kind === 'groups')
  await request(app).post('/internal/consumers/formdesk/bindings').set('x-folio-service-token', consumer.config.formdesk.token).send({ sourceTable: 'customers', sourceRecordId: 'qa-customer', fields: { name: 'QA 集团' }, fieldBindings: { name: { recordId: group.id, fieldName: '集团名称' } }, recordVersions: { [group.id]: group.version } }).expect(201)
  fixture.source.groups[0].fields['集团名称'] = 'QA renamed'
  await request(app).post('/api/read-model/run').send({}).expect(200)
  expect(consumer.state.fields.name).toBe('QA renamed')
  expect(fixture.requests.filter(item => !item.path.includes('/auth/')).every(item => item.method === 'GET')).toBe(true)
  expect(JSON.stringify((await probe()).body)).not.toMatch(/sourceIdentity|sourceKey|appToken|appSecret|synthetic_probe|snapshot|baseline/)
})
it('fails readiness on rejected collection, failed projection or revoked permission without exposing errors', async () => {
  const { options, journal, consumer } = setup(); const app = await start(options)
  await request(app).post('/api/read-model/run').send({}).expect(200)
  const boot = (await request(app).get('/api/bootstrap')).body
  const group = boot.records.find((item: { kind: string }) => item.kind === 'groups')
  await request(app).post('/internal/consumers/formdesk/bindings').set('x-folio-service-token', consumer.config.formdesk.token).send({ sourceTable: 'customers', sourceRecordId: 'qa-customer', fields: { name: 'QA 集团' }, fieldBindings: { name: { recordId: group.id, fieldName: '集团名称' } }, recordVersions: { [group.id]: group.version } }).expect(201)
  consumer.state.failRead = true
  await request(app).post('/api/read-model/run').send({}).expect(200)
  expect((await probe()).body.ready).toBe(false)
  consumer.state.failRead = false; fixture.faults.kind = 'groups'
  await request(app).post('/api/read-model/run').send({}).expect(500)
  const failed = (await probe()).body
  expect(failed).toMatchObject({ ready: false, batchStatus: 'failed' })
  expect(JSON.stringify(failed)).not.toMatch(/synthetic read failure|collection failure/)
  writeFileSync(options.journalPath, JSON.stringify({ ...journal, phase: 'recovery-required' }))
  expect((await probe()).body.ready).toBe(false)
  const calls = fixture.requests.length
  await request(app).post('/api/read-model/run').send({}).expect(500)
  expect(fixture.requests).toHaveLength(calls)
})
it('keeps explicit maintenance paused without any source calls or shutdown projection', async () => {
  const { options } = setup(); const app = await start({ ...options, paused: true })
  runtime!.startBackground()
  expect((await request(app).get('/api/health')).body.maintenancePaused).toBe(true)
  await request(app).post('/api/read-model/run').send({}).expect(503)
  expect((await probe()).body.ready).toBe(false)
  expect(fixture.requests).toEqual([])
})
it('drains a real in-flight HTTP collection before closing its repository', async () => {
  const { options } = setup()
  let release!: () => void; let reached!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const sourceReached = new Promise<void>(resolve => { reached = resolve })
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/records?page_size=500') && String(input).includes('/tbl_groups/')) { reached(); await waiting }
    return options.fetcher(input, init)
  }
  const app = await start({ ...options, fetcher })
  const response = request(app).post('/api/read-model/run').send({}).expect(200).then(result => result)
  await sourceReached
  expect((await probe()).body).toMatchObject({ ready: false, running: true })
  runtime!.pauseScheduling()
  let closed = false
  const stopping = runtime!.stop().then(() => { closed = true })
  await Promise.resolve(); expect(closed).toBe(false)
  release()
  expect((await response).body.lastRun.status).toBe('succeeded')
  await stopping; expect(closed).toBe(true)
})
it('reports persistent capacity failure through HTTP and readiness even with an older published batch', async () => {
  vi.stubEnv('FOLIO_READ_MODEL_MAX_BATCHES', '1')
  const { options } = setup(); let app = await start(options)
  await request(app).post('/api/read-model/run').send({}).expect(200)
  expect((await probe()).body.ready).toBe(true)
  await request(app).post('/api/read-model/run').send({}).expect(507)
  expect((await request(app).get('/api/sync').expect(200)).body).toMatchObject({ lastRun: { status: 'failed', error: expect.stringContaining('预算') }, readModel: { batchStatus: 'published', storage: { blocked: true, batchCount: 1 } } })
  expect((await probe()).body).toMatchObject({ ready: false, storageBlocked: true })
  await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve())); server = undefined
  await runtime!.stop(); runtime = undefined
  app = await start(options)
  expect((await request(app).get('/api/sync').expect(200)).body.lastRun.status).toBe('failed')
  expect((await probe()).body.ready).toBe(false)
  const calls = fixture.requests.length
  for (let i = 0; i < 3; i++) await request(app).post('/api/read-model/run').send({}).expect(507)
  expect(fixture.requests).toHaveLength(calls)
  expect((await request(app).get('/api/sync')).body.readModel.storage.batchCount).toBe(1)
})
