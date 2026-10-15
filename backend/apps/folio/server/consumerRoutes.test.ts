import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import express from 'express'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createRepository } from './repository.js'
import { prepareProjectionService } from './projectionService.js'
import { createConsumerRoutes } from './consumerRoutes.js'
import { HttpError } from './httpError.js'
import { createApp } from './createApp.js'
import { normalizeFields } from './catalog.js'

const httpServers = createTestServerRegistry()

const cleanups: Array<() => void> = []
afterEach(async () => {
  try { await httpServers.closeAll() } finally { cleanups.splice(0).reverse().forEach(cleanup => cleanup()) }
})
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'folio-consumers-'))
  const path = join(directory, 'folio.sqlite')
  const repository = createRepository(path)
  const record = repository.createRecord({ kind: 'products', fields: { 产品名称: '合成产品' }, actorAuthUserId: 'test' })
  const config = { formdesk: { baseUrl: 'http://127.0.0.1:8791', token: 'test-formdesk-only' }, richer: { baseUrl: 'http://127.0.0.1:8795', token: 'test-richer-only' }, stoka: { baseUrl: 'http://127.0.0.1:3000', token: 'test-stoka-only' } }
  const service = prepareProjectionService(path, repository, config)
  const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ app: 'formdesk', collection: 'products', sourceId: 'source-1', fields: { officialName: '合成产品' } })))
  const app = createApp(repository, { consumerRouter: createConsumerRoutes(repository, service, config, fetcher) })
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error instanceof HttpError ? error.status : 500).json({ message: error instanceof Error ? error.message : 'error' }) })
  cleanups.push(() => { service.close(); repository.close(); rmSync(directory, { recursive: true, force: true }) })
  const body = { sourceTable: 'products', sourceRecordId: 'source-1', fields: { officialName: '合成产品' }, fieldBindings: { officialName: { recordId: record.id, fieldName: '产品名称' } }, recordVersions: { [record.id]: record.version } }
  const server = await httpServers.listen(app)
  const post = () => request(server).post('/internal/consumers/formdesk/bindings').set('x-folio-service-token', config.formdesk.token)
  return { app, body, post, repository, service, fetcher, record, config }
}

it('uses independent consumer credentials and never leaks attachment data in catalogs', async () => {
  const f = await fixture()
  f.repository.createRecord({
    kind: 'entities',
    fields: normalizeFields('entities', { 全名: '合成主体', 登记地址: '上海' }),
    actorAuthUserId: 'test',
  })
  await request(await httpServers.listen(f.app)).get('/internal/consumers/formdesk/catalog').expect(401)
  await request(await httpServers.listen(f.app)).get('/internal/consumers/formdesk/catalog').set('x-folio-service-token', f.config.richer.token).expect(401)
  const result = await request(await httpServers.listen(f.app)).get('/internal/consumers/formdesk/catalog').set('x-folio-service-token', f.config.formdesk.token).expect(200)
  expect(result.body.records).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: f.record.id, availability: 'available' }),
  ]))
  expect(result.body.records[0]).toHaveProperty('code')
  expect(result.body.records[0]).not.toHaveProperty('actorAuthUserId')
  const entity = result.body.records.find((record: { kind: string }) => record.kind === 'entities')
  expect(entity.fields).toMatchObject({ 全名: '合成主体', 登记地址: '上海' })
  expect(entity.fields).not.toHaveProperty('营业执照')
  expect(JSON.stringify(result.body)).not.toMatch(/营业执照|fileToken|secret-token/)
})

it('registers stable IDs only after consumer readback and supports retry without duplicate identities', async () => {
  const f = await fixture()
  await f.post().send(f.body).expect(201)
  await f.post().send(f.body).expect(200)
  expect(f.repository.listSourceMappings()).toHaveLength(1)
  expect(f.service.getManagedFields('formdesk', 'products', 'source-1')).toEqual(['officialName'])
  expect(f.fetcher).toHaveBeenCalledTimes(2)
  expect(new Headers(f.fetcher.mock.calls[0][1]?.headers).get('x-folio-service-token')).toBe(f.config.formdesk.token)
})

it('rejects source ID drift and leaves no mappings on a failed readback', async () => {
  const f = await fixture()
  f.fetcher.mockResolvedValue(new Response(JSON.stringify({ app: 'formdesk', collection: 'products', sourceId: 'wrong', fields: f.body.fields })))
  await f.post().send(f.body).expect(409)
  expect(f.repository.listSourceMappings()).toEqual([])
})

it('rechecks Folio versions after the remote request and rejects stale or forged shared values', async () => {
  const f = await fixture()
  await f.post().send({ ...f.body, fields: { officialName: '伪造名称' } }).expect(409)
  expect(f.fetcher).not.toHaveBeenCalled()
  f.fetcher.mockImplementation(async () => {
    f.repository.updateRecord({ kind: 'products', id: f.record.id, expectedVersion: f.record.version, fields: { 产品名称: '并发更新' }, actorAuthUserId: 'other' })
    return new Response(JSON.stringify({ app: 'formdesk', collection: 'products', sourceId: 'source-1', fields: f.body.fields }))
  })
  await f.post().send(f.body).expect(409)
  expect(f.repository.listSourceMappings()).toEqual([])
})

it('never overwrites an existing identity with a same-name product', async () => {
  const f = await fixture()
  await f.post().send(f.body).expect(201)
  const second = f.repository.createRecord({ kind: 'products', fields: { 产品名称: '合成产品' }, actorAuthUserId: 'test' })
  await f.post().send({ ...f.body, fieldBindings: { officialName: { recordId: second.id, fieldName: '产品名称' } }, recordVersions: { [second.id]: second.version } }).expect(409)
  expect(f.repository.listSourceMappings()[0]?.recordId).toBe(f.record.id)
})

it('retains an immutable Stoka SKU identity only after matching source association readback', async () => {
  const f = await fixture()
  const sku = f.repository.createRecord({ kind: 'skus', fields: normalizeFields('skus', { 所属产品: [f.record.id], 每包装净含量: 20, 计量单位: 'L', 包装单位: '桶', 每包装净重: 18, 净重单位: 'kg' }), actorAuthUserId: 'test' })
  const recordLinks = [{ recordId: sku.id, kind: 'skus' }]
  const body = { sourceTable: 'products', sourceRecordId: 'stoka-sku-1', fields: { productName: '合成产品' }, fieldBindings: { productName: { recordId: f.record.id, fieldName: '产品名称' } }, recordVersions: { [sku.id]: sku.version, [f.record.id]: f.record.version }, recordLinks }
  f.fetcher.mockImplementation(async () => new Response(JSON.stringify({ app: 'stoka', collection: 'products', sourceId: 'stoka-sku-1', fields: body.fields })))
  await request(await httpServers.listen(f.app)).post('/internal/consumers/stoka/bindings').set('x-folio-service-token', f.config.stoka.token).send(body).expect(409)
  expect(f.repository.listSourceMappings()).toHaveLength(0)
  f.fetcher.mockImplementation(async () => new Response(JSON.stringify({ app: 'stoka', collection: 'products', sourceId: 'stoka-sku-1', fields: body.fields, recordLinks })))
  await request(await httpServers.listen(f.app)).post('/internal/consumers/stoka/bindings').set('x-folio-service-token', f.config.stoka.token).send(body).expect(201)
  expect(f.repository.listSourceMappings().map(mapping => mapping.kind).sort()).toEqual(['products', 'skus'])
  expect(f.repository.getRecord('skus', sku.id).readonlyFields).toContain('每包装净含量')
})
