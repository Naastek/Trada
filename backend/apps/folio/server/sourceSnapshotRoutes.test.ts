import type { Server } from 'node:http'
import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import express from 'express'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import request from 'supertest'
import { afterEach, expect, it } from 'vitest'

import { normalizeFields } from './catalog.js'
import { HttpError } from './httpError.js'
import { prepareProjectionService } from './projectionService.js'
import { createRepository } from './repository.js'
import { createSourceSnapshotRoutes } from './sourceSnapshotRoutes.js'
import { createVersionRoutes } from './versionRoutes.js'

const httpServers = createTestServerRegistry()

const cleanups: Array<() => void> = []
afterEach(async () => {
  try { await httpServers.closeAll() } finally { cleanups.splice(0).reverse().forEach(cleanup => cleanup()) }
})
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'folio-source-snapshots-'))
  const database = join(directory, 'folio.sqlite')
  const repository = createRepository(database)
  const config = { formdesk: { baseUrl: 'http://127.0.0.1:9999', token: 'formdesk-test' }, stoka: { baseUrl: 'http://127.0.0.1:9998', token: 'stoka-test' }, richer: { baseUrl: 'http://127.0.0.1:9997', token: 'richer-test' } }
  const projection = prepareProjectionService(database, repository, config)
  const record = repository.createRecord({ kind: 'locations', fields: normalizeFields('locations', { 仓库名称: 'QA 仓库', 详细地址: '旧地址', 资料状态: '使用中' }), actorAuthUserId: 'qa' })
  repository.registerSourceMapping({ kind: 'locations', sourceSystem: 'formdesk', sourceTable: 'warehouses', sourceRecordId: 'warehouse-1', recordId: record.id, externalId: null })
  projection.registerBaseline({ sourceSystem: 'formdesk', sourceTable: 'warehouses', sourceRecordId: 'warehouse-1', fields: { warehouseName: 'QA 仓库', receiverAddress: '旧地址', receiverPhone: '' }, fieldBindings: { warehouseName: { recordId: record.id, fieldName: '仓库名称' }, receiverAddress: { recordId: record.id, fieldName: '详细地址' }, receiverPhone: { recordId: record.id, fieldName: '联系电话' } } })
  function app(repo = repository, service = projection) {
    const app = express()
    app.use('/internal/consumers', createSourceSnapshotRoutes(repo, service, config))
    app.use('/internal/consumers', createVersionRoutes(repo, config))
    app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error instanceof HttpError ? error.status : 500).json({ message: error instanceof Error ? error.message : 'error' }) })
    return httpServers.listen(app)
  }
  const sources = [{ sourceTable: 'warehouses', sourceRecordId: 'warehouse-1' }]
  cleanups.push(() => { projection.close(); repository.close(); rmSync(directory, { recursive: true, force: true }) })
  return { repository, projection, record, app, sources }
}
const read = (app: Server, sources: unknown[], consumer = 'formdesk', token = 'formdesk-test') => request(app).post(`/internal/consumers/${consumer}/source-snapshots`).set('x-folio-service-token', token).send({ sources })

it('resolves latest by stable source identity while exact old evidence remains unchanged', async () => {
  const f = fixture()
  const first = (await read(await f.app(), f.sources).expect(200)).body.snapshots[0]
  expect(first).toMatchObject({ managed: true, selectable: true, fields: { receiverAddress: '旧地址', receiverPhone: '' }, fieldRefs: { receiverAddress: { recordId: f.record.id, version: 1, kind: 'locations', fieldName: '详细地址' } } })
  const changed = f.repository.updateRecord({ kind: 'locations', id: f.record.id, expectedVersion: 1, fields: normalizeFields('locations', { ...f.record.fields, 详细地址: '新地址' }), actorAuthUserId: 'qa-2' })
  const latest = (await read(await f.app(), f.sources).expect(200)).body.snapshots[0]
  expect(latest.fields.receiverAddress).toBe('新地址')
  expect(latest.revisions[0].version).toBe(changed.version)
  expect(first.fields.receiverAddress).toBe('旧地址')
  const exact = await request(await f.app()).get(`/internal/consumers/formdesk/records/locations/${f.record.id}/revisions/1`).set('x-folio-service-token', 'formdesk-test').expect(200)
  expect(exact.body.fields['详细地址']).toBe('旧地址')
  expect(latest.revisions[0]).not.toHaveProperty('actorAuthUserId')
})

it('includes SKU record links even when only parent product name is projected', async () => {
  const f = fixture()
  const product = f.repository.createRecord({ kind: 'products', fields: normalizeFields('products', { 产品名称: 'QA 产品', 资料状态: '使用中' }), actorAuthUserId: 'qa' })
  const sku = f.repository.createRecord({ kind: 'skus', fields: normalizeFields('skus', { 所属产品: [product.id], 每包装净含量: 10, 计量单位: 'kg', 包装单位: '箱', 资料状态: '使用中' }), actorAuthUserId: 'qa' })
  for (const item of [product, sku]) f.repository.registerSourceMapping({ kind: item.kind, recordId: item.id, sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'sku-local', externalId: null })
  f.projection.registerBaseline({ sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'sku-local', fields: { productName: 'QA 产品' }, fieldBindings: { productName: { recordId: product.id, fieldName: '产品名称' } } })
  const result = await read(await f.app(), [{ sourceTable: 'products', sourceRecordId: 'sku-local' }], 'stoka', 'stoka-test').expect(200)
  expect(result.body.snapshots[0].revisions).toHaveLength(2)
  expect(result.body.snapshots[0].revisions).toEqual(expect.arrayContaining([expect.objectContaining({ recordId: sku.id, kind: 'skus', fields: expect.objectContaining({ 每包装净含量: 10 }) })]))
})

it.each(['conflict', 'error', 'missing', 'uncertain'] as const)('returns evidence but prohibits new selection for %s', async status => {
  const f = fixture()
  f.repository.markSyncStatus(f.record.id, { status, expectedVersion: f.record.version })
  const result = await read(await f.app(), f.sources).expect(200)
  expect(result.body.snapshots[0]).toMatchObject({ managed: true, selectable: false, selectionIssues: [{ recordId: f.record.id, reason: 'needs-review' }] })
})

it('does not match names or expose another consumer mapping', async () => {
  const f = fixture()
  const result = await read(await f.app(), f.sources, 'stoka', 'stoka-test').expect(200)
  expect(result.body.snapshots[0]).toMatchObject({ managed: false, selectable: false, fields: {}, revisions: [] })
  await read(await f.app(), f.sources, 'stoka').expect(401)
})

it('rejects a product source missing its SKU and unrelated extra kinds', async () => {
  const f = fixture()
  const product = f.repository.createRecord({ kind: 'products', fields: normalizeFields('products', { 产品名称: 'QA 产品' }), actorAuthUserId: 'qa' })
  f.repository.registerSourceMapping({ kind: 'products', recordId: product.id, sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'incomplete-product', externalId: null })
  f.projection.registerBaseline({ sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: 'incomplete-product', fields: { productName: 'QA 产品' }, fieldBindings: { productName: { recordId: product.id, fieldName: '产品名称' } } })
  await read(await f.app(), [{ sourceTable: 'products', sourceRecordId: 'incomplete-product' }], 'stoka', 'stoka-test').expect(409)
  f.repository.registerSourceMapping({ kind: 'products', recordId: product.id, sourceSystem: 'formdesk', sourceTable: 'warehouses', sourceRecordId: 'warehouse-1', externalId: null })
  await read(await f.app(), f.sources).expect(409)
})

it('stops new selection when a mapped group loses its required customer purpose', async () => {
  const f = fixture()
  const group = f.repository.createRecord({ kind: 'groups', fields: normalizeFields('groups', { 集团名称: 'QA 客户', 往来角色: ['客户'], 资料状态: '使用中' }), actorAuthUserId: 'qa' })
  f.repository.registerSourceMapping({ kind: 'groups', recordId: group.id, sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'customer-1', externalId: null })
  f.projection.registerBaseline({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'customer-1', fields: { name: 'QA 客户' }, fieldBindings: { name: { recordId: group.id, fieldName: '集团名称' } } })
  const sources = [{ sourceTable: 'customers', sourceRecordId: 'customer-1' }]
  expect((await read(await f.app(), sources).expect(200)).body.snapshots[0].selectable).toBe(true)
  f.repository.updateRecord({ kind: 'groups', id: group.id, expectedVersion: group.version, fields: normalizeFields('groups', { ...group.fields, 往来角色: ['供应商'] }), actorAuthUserId: 'qa' })
  expect((await read(await f.app(), sources).expect(200)).body.snapshots[0]).toMatchObject({ managed: true, selectable: false, selectionIssues: [{ recordId: group.id, reason: 'ineligible-purpose' }] })
})

it('rejects absent baselines, orphan baselines, and incomplete evidence atomically', async () => {
  const f = fixture()
  const noBaseline = { ...f.projection, getBaseline: () => { throw new HttpError(404, 'missing') } }
  await read(await f.app(f.repository, noBaseline), f.sources).expect(409)
  await read(await f.app({ ...f.repository, listSourceMappings: () => [] }), f.sources).expect(409)
  await read(await f.app({ ...f.repository, listRecordRevisions: () => [] }), [...f.sources, { sourceTable: 'warehouses', sourceRecordId: 'unknown' }]).expect(409)
  const badBaseline = { ...f.projection, getBaseline: (...args: Parameters<typeof f.projection.getBaseline>) => ({ ...f.projection.getBaseline(...args), fieldBindings: { receiverAddress: { recordId: 'missing', fieldName: '详细地址' } } }) }
  await read(await f.app(f.repository, badBaseline), f.sources).expect(409)
})

it('validates limits, duplicate identities, unexpected keys and app-owned source tables', async () => {
  const f = fixture()
  await read(await f.app(), []).expect(400)
  await read(await f.app(), Array.from({ length: 101 }, (_, i) => ({ sourceTable: 'warehouses', sourceRecordId: String(i) }))).expect(400)
  await read(await f.app(), [...f.sources, ...f.sources]).expect(400)
  await read(await f.app(), [{ ...f.sources[0], fields: { receiverAddress: 'forged' } }]).expect(400)
  await read(await f.app(), [{ sourceTable: 'users', sourceRecordId: 'user' }]).expect(400)
  await read(await f.app(), f.sources, 'unknown').expect(401)
})


it.each([
  { consumer: 'formdesk' as const, table: 'customers', kind: 'entities' as const, field: '全名', fields: { 全名: 'QA 既有客户主体', 主体用途: ['往来主体'], 资料状态: '使用中' }, invalid: { 主体用途: ['我方主体'] } },
  { consumer: 'richer' as const, table: 'parties', kind: 'groups' as const, field: '集团名称', fields: { 集团名称: 'QA 既有集团往来方', 往来角色: ['供应商'], 资料状态: '使用中' }, invalid: { 往来角色: [] } },
])('preserves verified legacy $consumer/$table identity while enforcing purpose', async ({ consumer, table, kind, field, fields, invalid }) => {
  const f = fixture()
  const record = f.repository.createRecord({ kind, fields: normalizeFields(kind, fields), actorAuthUserId: 'qa' })
  f.repository.registerSourceMapping({ kind, recordId: record.id, sourceSystem: consumer, sourceTable: table, sourceRecordId: 'verified-legacy', externalId: null })
  f.projection.registerBaseline({ sourceSystem: consumer, sourceTable: table, sourceRecordId: 'verified-legacy', fields: { name: String(record.fields[field]) }, fieldBindings: { name: { recordId: record.id, fieldName: field } } })
  const sources = [{ sourceTable: table, sourceRecordId: 'verified-legacy' }]
  const mappings = f.repository.listSourceMappings()
  const result = await read(await f.app(), sources, consumer, `${consumer}-test`).expect(200)
  expect(result.body.snapshots[0]).toMatchObject({ managed: true, selectable: true, fields: { name: record.fields[field] }, revisions: [{ recordId: record.id, kind, version: 1 }] })
  expect(f.repository.listSourceMappings()).toEqual(mappings)
  f.repository.updateRecord({ kind, id: record.id, expectedVersion: record.version, fields: normalizeFields(kind, { ...record.fields, ...invalid }), actorAuthUserId: 'qa' })
  expect((await read(await f.app(), sources, consumer, `${consumer}-test`).expect(200)).body.snapshots[0]).toMatchObject({ selectable: false, selectionIssues: [{ recordId: record.id, reason: 'ineligible-purpose' }] })
  const extra = f.repository.createRecord({ kind: 'products', fields: normalizeFields('products', { 产品名称: 'QA 错误额外类别' }), actorAuthUserId: 'qa' })
  f.repository.registerSourceMapping({ kind: 'products', recordId: extra.id, sourceSystem: consumer, sourceTable: table, sourceRecordId: 'verified-legacy', externalId: null })
  await read(await f.app(), sources, consumer, `${consumer}-test`).expect(409)
})
