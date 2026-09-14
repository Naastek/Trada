import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'
import { HttpError } from './httpError.js'

const cleanup: Array<() => void> = []
afterEach(() => cleanup.splice(0).reverse().forEach(fn => fn()))
function fixture(granted = true) {
  const directory = mkdtempSync(join(tmpdir(), 'formdesk-consumer-'))
  const repository = createRepository({ sqlitePath: join(directory, 'formdesk.sqlite') })
  repository.provisionPlatformUserProfile('auth-test', { username: 'consumer-test', name: '合成操作人' })
  const product = { id: 'folio-product-test', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '合成中心产品', 资料状态: '使用中' } }
  let registrationFailed = false
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/catalog')) return new Response(JSON.stringify({ records: [product], mappings: [] }))
    if (registrationFailed) return new Response('{}', { status: 503 })
    const body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ registered: true, sourceSystem: 'formdesk', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId }))
  })
  const app = createApp(repository, { platformAuthMode: 'required', folioServiceToken: 'test-only-service', folioApiBaseUrl: 'http://127.0.0.1:8797', folioFetch: fetcher,
    verifyPlatformAccess: async ({ moduleKey }) => {
      if (moduleKey === 'folio' && !granted) throw new HttpError(403, 'no grant')
      return { moduleKey, accountId: 'auth-test', username: 'consumer-test', isPlatformAdmin: true }
    },
  })
  cleanup.push(() => { repository.close(); rmSync(directory, { recursive: true, force: true }) })
  const post = () => request(app).post('/api/folio-bindings/products').set('Cookie', 'passauth_session=test-only')
  const body = { folioRecordId: product.id, recordVersion: 1, settings: { unit: '桶', requiresContract: false } }
  return { app, repository, fetcher, post, body, setFailure(value: boolean) { registrationFailed = value } }
}

it('requires a Folio grant even when the caller has FormDesk write permission', async () => {
  const f = fixture(false)
  await request(f.app).get('/api/folio-catalog?resource=products').set('Cookie', 'passauth_session=test-only').expect(403)
  await f.post().send(f.body).expect(403)
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('creates an exact Folio identity, keeps local settings, and retries without duplicate records', async () => {
  const f = fixture()
  const first = await f.post().send(f.body).expect(201)
  const retry = await f.post().send(f.body).expect(200)
  expect(retry.body.record.id).toBe(first.body.record.id)
  expect(first.body.record).toMatchObject({ officialName: '合成中心产品', unit: '桶', requiresContract: false })
  expect(f.repository.listRecords('products').filter(record => record.officialName === '合成中心产品')).toHaveLength(1)
  expect(f.repository.getFolioBindings('products', first.body.record.id)).toEqual({ officialName: 'folio-product-test' })
  const registration = JSON.parse(String(f.fetcher.mock.calls.find(([url]) => String(url).endsWith('/bindings'))![1]?.body))
  expect(registration.fieldBindings).toEqual({ officialName: { recordId: 'folio-product-test', fieldName: '产品名称' } })
  const readback = await request(f.app).get(`/internal/folio/projections/products/${first.body.record.id}`).set('x-folio-service-token', 'test-only-service').expect(200)
  expect(readback.body.registeredBinding.fieldNames).toEqual({ officialName: '产品名称' })
})

it('keeps a failed registration unavailable and resumes using the same source identity', async () => {
  const f = fixture(); f.setFailure(true)
  await f.post().send(f.body).expect(503)
  expect(f.repository.listRecords('products').some(record => record.officialName === '合成中心产品')).toBe(false)
  const registration = JSON.parse(String(f.fetcher.mock.calls.find(([url]) => String(url).endsWith('/bindings'))![1]?.body))
  expect(f.repository.getFolioSourceRecord('products', registration.sourceRecordId)).toMatchObject({ officialName: '合成中心产品' })
  f.setFailure(false)
  const result = await f.post().send(f.body).expect(200)
  expect(result.body.record.id).toBe(registration.sourceRecordId)
})

it('rejects shared-field injection and stale Folio selections before creating a source row', async () => {
  const f = fixture()
  await f.post().send({ ...f.body, settings: { officialName: '覆盖共同名称' } }).expect(400)
  await f.post().send({ ...f.body, recordVersion: 2 }).expect(409)
  expect(f.repository.listRecords('products').some(record => record.officialName === '合成中心产品')).toBe(false)
})

it('does not create a duplicate consumer for a Folio identity already mapped by an earlier migration', async () => {
  const f = fixture()
  f.fetcher.mockResolvedValue(new Response(JSON.stringify({ records: [{ id: 'folio-product-test', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '合成中心产品' } }], mappings: [{ sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'legacy-product-id', recordId: 'folio-product-test' }] })))
  await f.post().send(f.body).expect(409)
  expect(f.repository.findFolioBindingSource('products', 'folio-product-test')).toBeUndefined()
})

it('enforces entity purpose at the API boundary, including direct forged selection', async () => {
  const f = fixture()
  f.fetcher.mockImplementation(async () => new Response(JSON.stringify({ records: [{ id: 'folio-entity-test', kind: 'entities', version: 1, availability: 'available', fields: { 全名: '合成往来公司', 主体用途: ['往来主体'] } }], mappings: [] })))
  await request(f.app).post('/api/folio-bindings/serviceCompanies').set('Cookie', 'passauth_session=test-only').send({ folioRecordId: 'folio-entity-test', recordVersion: 1 }).expect(409)
  expect(f.repository.findFolioBindingSource('serviceCompanies', 'folio-entity-test')).toBeUndefined()
})

it('projects archival only for exact bound fields and retains the source for historical reads', async () => {
  const f = fixture()
  const created = await f.post().send(f.body).expect(201)
  const path = `/internal/folio/projections/products/${created.body.record.id}/availability`
  const payload = { app: 'formdesk', availability: 'archived', fieldRecords: { officialName: 'folio-product-test' } }
  await request(f.app).put(path).send(payload).expect(401)
  await request(f.app).put(path).set('x-folio-service-token', 'test-only-service').send({ ...payload, fieldRecords: { officialName: 'wrong' } }).expect(409)
  await request(f.app).put(path).set('x-folio-service-token', 'test-only-service').send(payload).expect(200)
  expect(f.repository.listRecords('products').some(record => record.id === created.body.record.id)).toBe(false)
  expect(f.repository.getFolioSourceRecord('products', created.body.record.id)).toMatchObject({ officialName: '合成中心产品' })
})
