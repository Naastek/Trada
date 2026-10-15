import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { existsSync } from 'node:fs'
import express from 'express'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createReadModelFixture, createSyntheticProjectionConsumer } from '../scripts/fixtures/readModel.js'
import { createConsumerRoutes } from './consumerRoutes.js'
import { HttpError } from './httpError.js'
import { prepareProjectionService } from './projectionService.js'
import { createReadModelService } from './readModelService.js'

const httpServers = createTestServerRegistry()

const cleanups: Array<() => void> = []
afterEach(async () => {
  try { await httpServers.closeAll() } finally {
    cleanups.splice(0).reverse().forEach(close => close())
    vi.unstubAllGlobals()
  }
})
async function setup() {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Real network forbidden in read-model system tests') }))
  const f = createReadModelFixture()
  const consumer = createSyntheticProjectionConsumer()
  const projection = prepareProjectionService(f.path, f.repository, consumer.config, consumer.fetcher)
  cleanups.push(() => { projection.close(); f.close(); expect(existsSync(f.directory)).toBe(false) })
  const model = createReadModelService(f.repository, f.client, { mode: 'isolated', projection })
  const app = express()
  app.use('/internal/consumers', createConsumerRoutes(f.repository, projection, consumer.config, consumer.fetcher))
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    void next
    res.status(error instanceof HttpError ? error.status : 500).json({ message: error instanceof Error ? error.message : 'error' })
  })
  await model.run()
  const group = f.repository.findRecordByExternalId('groups', 'rec_group')!
  const body = { sourceTable: 'customers', sourceRecordId: 'qa-customer', fields: { name: 'QA 集团' }, fieldBindings: { name: { recordId: group.id, fieldName: '集团名称' } }, recordVersions: { [group.id]: group.version } }
  const server = await httpServers.listen(app)
  const post = () => request(server).post('/internal/consumers/formdesk/bindings').set('x-folio-service-token', consumer.config.formdesk.token)
  const catalog = () => request(server).get('/internal/consumers/formdesk/catalog').set('x-folio-service-token', consumer.config.formdesk.token)
  return { ...f, consumer, projection, model, app, group, body, post, catalog }
}

it('serves five decoded records through the real consumer route and projects only bound fields', async () => {
  const f = await setup()
  await request(await httpServers.listen(f.app)).get('/internal/consumers/formdesk/catalog').expect(401)
  const before = await f.catalog().expect(200)
  expect(before.body.records).toHaveLength(5)
  const sku = f.repository.findRecordByExternalId('skus', 'rec_sku')!
  const product = f.repository.findRecordByExternalId('products', 'rec_product')!
  expect(sku.fields).toMatchObject({ 所属产品: [product.id], 每包装净含量: 500, 计量单位: 'g', 包装单位: '袋', 每包装净重: 500, 净重单位: 'g' })
  expect(JSON.stringify(before.body)).not.toMatch(/营业执照|fileToken|synthetic_read_model_consumer/)
  await f.post().send(f.body).expect(201)
  await f.post().send(f.body).expect(200)
  f.source.groups[0]!.fields['集团名称'] = 'QA 集团更新'
  const result = await f.model.run()
  expect(result.batch.status).toBe('published')
  expect(result.projection.status).toBe('succeeded')
  expect(f.consumer.state.fields).toEqual({ name: 'QA 集团更新', shortName: '业务简称不受管' })
  const write = f.consumer.requests.find(entry => entry.method === 'PUT')!
  expect(write.body).toMatchObject({ expected: { name: 'QA 集团' }, fields: { name: 'QA 集团更新' } })
  expect(f.repository.listSourceMappings()).toHaveLength(1)
  expect(f.repository.findRecordByExternalId('groups', 'rec_group')!.id).toBe(f.group.id)
  expect(f.requests.filter(entry => entry.method !== 'GET').map(entry => entry.path)).toEqual(['/open-apis/auth/v3/tenant_access_token/internal'])
})

it('rejects stale binding versions and preserves a concurrent consumer edit instead of overwriting it', async () => {
  const f = await setup()
  f.source.groups[0]!.fields['集团名称'] = 'QA 新版本'
  await f.model.run()
  await f.post().send(f.body).expect(409)
  expect(f.repository.listSourceMappings()).toHaveLength(0)
  const current = f.repository.findRecordByExternalId('groups', 'rec_group')!
  f.consumer.state.fields.name = 'QA 新版本'
  await f.post().send({ ...f.body, fields: { ...f.body.fields, name: 'QA 新版本' }, recordVersions: { [current.id]: current.version } }).expect(201)
  f.consumer.state.fields.name = '应用并发修改'
  f.source.groups[0]!.fields['集团名称'] = 'QA 飞书更新'
  const result = await f.model.run()
  expect(result.batch.status).toBe('published')
  expect(result.projection.status).toBe('failed')
  expect(f.consumer.state.fields.name).toBe('应用并发修改')
  expect(f.consumer.requests.filter(entry => entry.method === 'PUT')).toHaveLength(0)
  expect(f.projection.status().conflicts).toHaveLength(1)
})

it('propagates confirmed deletion as archival without deleting identity or rewriting business fields', async () => {
  const f = await setup()
  await f.post().send(f.body).expect(201)
  f.source.groups = []
  f.source.entities[0]!.fields['所属集团'] = []
  f.source.locations[0]!.fields['所属集团'] = []
  const result = await f.model.run()
  expect(result.projection.status).toBe('succeeded')
  expect(f.requests.some(entry => entry.path.endsWith('/records/rec_group'))).toBe(true)
  const catalog = await f.catalog().expect(200)
  expect(catalog.body.records.find((record: { id: string }) => record.id === f.group.id)).toMatchObject({ availability: 'archived', fields: { 集团名称: 'QA 集团' } })
  expect(f.consumer.state.availability).toBe('archived')
  expect(f.consumer.state.fields.name).toBe('QA 集团')
  expect(f.repository.listSourceMappings()[0]!.recordId).toBe(f.group.id)
})

it('keeps a published revision on projection failure and retries without recollection or duplicate writes', async () => {
  const f = await setup()
  await f.post().send(f.body).expect(201)
  f.consumer.state.failRead = true
  f.source.groups[0]!.fields['集团名称'] = 'QA 待投影'
  const result = await f.model.run()
  expect(result.batch.status).toBe('published')
  expect(result.projection.status).toBe('failed')
  const version = f.repository.getRecord('groups', f.group.id).version
  const reads = f.requests.length
  f.consumer.state.failRead = false
  f.consumer.state.loseNextReceipt = true
  expect((await f.model.retryProjection()).status).toBe('succeeded')
  expect(f.consumer.state.fields.name).toBe('QA 待投影')
  expect(f.requests).toHaveLength(reads)
  expect(f.repository.getRecord('groups', f.group.id).version).toBe(version)
  const writes = f.consumer.requests.filter(entry => entry.method === 'PUT').length
  await f.model.retryProjection()
  expect(f.consumer.requests.filter(entry => entry.method === 'PUT')).toHaveLength(writes)
})

it('retains the last effective catalog when collection fails and can publish after recovery', async () => {
  const f = await setup()
  const before = f.repository.listRecords()
  f.source.groups[0]!.fields['集团名称'] = 'QA 尚未发布'
  f.faults.kind = 'products'
  await expect(f.model.run()).rejects.toThrow()
  expect(f.repository.listRecords()).toEqual(before)
  delete f.faults.kind
  expect((await f.model.run()).batch.status).toBe('published')
  expect(f.repository.findRecordByExternalId('groups', 'rec_group')!.fields['集团名称']).toBe('QA 尚未发布')
})


it('honors consumer CAS when the target changes between read and write', async () => {
  const f = await setup()
  await f.post().send(f.body).expect(201)
  f.source.groups[0]!.fields['集团名称'] = 'QA 新来源名称'
  f.consumer.state.raceNextWrite = '应用在写入前并发更新'
  expect((await f.model.run()).projection.status).toBe('failed')
  expect(f.consumer.state.fields.name).toBe('应用在写入前并发更新')
  expect(f.consumer.requests.filter(entry => entry.method === 'PUT')).toHaveLength(1)
  expect(f.projection.status().conflicts).toHaveLength(1)
  expect(f.projection.getBaseline('formdesk', 'customers', 'qa-customer').fields.name).toBe('QA 集团')
})


it('projects protective archival after rejecting invalid data while keeping the batch failed', async () => {
  const f = await setup()
  await f.post().send(f.body).expect(201)
  f.source.groups[0]!.fields['集团名称'] = ''
  await expect(f.model.run()).rejects.toThrow('校验失败')
  expect(f.model.status()?.status).toBe('failed')
  expect(f.model.projectionStatus()?.status).toBe('succeeded')
  expect(f.consumer.state.availability).toBe('archived')
  expect(f.consumer.state.fields.name).toBe('QA 集团')
  expect(f.repository.getRecord('groups', f.group.id).fields['集团名称']).toBe('QA 集团')
  await f.post().send(f.body).expect(409)
})
