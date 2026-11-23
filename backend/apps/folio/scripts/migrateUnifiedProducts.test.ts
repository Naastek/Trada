import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, expect, it } from 'vitest'
import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'

import { createConsumerRoutes } from '../server/consumerRoutes.js'
import { createApp } from '../server/createApp.js'
import { prepareProjectionService } from '../server/projectionService.js'
import { loadFeishuConfig } from '../server/feishuClient.js'
import { feishuSourceIdentity } from '../server/feishuReadClient.js'
import { createPrimaryRuntime } from '../server/primaryRuntime.js'
import { primaryBackupFixture } from '../server/tests/fixtures/primary.js'
import { createRepository } from '../server/repository.js'
import { createSourceSnapshotRoutes } from '../server/sourceSnapshotRoutes.js'
import { createVersionRoutes } from '../server/versionRoutes.js'
import { applyUnifiedProducts, planUnifiedProducts, prepareUnifiedProductManagedSources } from './migrateUnifiedProducts.js'

const httpServers = createTestServerRegistry()
afterEach(() => httpServers.closeAll())

const config = { formdesk: { baseUrl: 'http://127.0.0.1:8791', token: 'isolated-formdesk-token' } }

async function withCatalog(run: (path: string) => Promise<void>) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'folio-unified-product-')))
  try {
    await run(join(directory, 'folio.sqlite'))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

it('consolidates ownership while preserving application values and exact historical evidence', () => withCatalog(async path => {
  const original = createRepository(path, { primary: true })
  const projection = prepareProjectionService(path, original, config)
  const create = (kind: 'products' | 'skus', fields: Record<string, string | number | string[] | null>) => original.createRecord({ kind, fields, actorAuthUserId: 'test' })
  const product = create('products', { 产品名称: '黄维艺', 品牌: '测试品牌', 资料状态: '正常' })
  const sku = create('skus', { 所属产品: [product.id], 每包装净含量: 16, 计量单位: 'kg', 包装单位: '箱', 资料状态: '正常' })
  const archivedProduct = create('products', { 产品名称: '旧产品', 资料状态: '正常' })
  const archivedSku = create('skus', { 所属产品: [archivedProduct.id], 每包装净含量: 12, 计量单位: 'kg', 资料状态: '归档' })
  const source = { sourceSystem: 'formdesk' as const, sourceTable: 'products', sourceRecordId: 'existing-app-product' }
  for (const record of [product, sku]) original.registerSourceMapping({ ...source, kind: record.kind, recordId: record.id, externalId: null })
  original.registerSourceMapping({ ...source, sourceSystem: 'stoka', kind: 'products', recordId: product.id, externalId: null })
  projection.registerBaseline({
    ...source,
    fields: { officialName: '黄维艺', specification: '旧版 16kg/箱' },
    fieldBindings: {
      officialName: { recordId: product.id, fieldName: '产品名称' },
      specification: { recordId: sku.id, fieldName: '规格名称', publishAfterVersion: 1 },
    },
  })
  const priorEvidence = original.listRecordRevisions('skus', sku.id)
  projection.close()
  original.close()

  const db = new DatabaseSync(path)
  try {
    const plan = planUnifiedProducts(db)
    const managed = {
      products: { [source.sourceRecordId]: { officialName: product.id, specification: sku.id } },
      warehouses: { example: { warehouseName: 'related-record' } },
    }
    expect(prepareUnifiedProductManagedSources(db, 'formdesk', managed)).toEqual({
      ...managed,
      products: { [source.sourceRecordId]: { officialName: product.id, specification: product.id } },
    })
    expect(managed.products[source.sourceRecordId]?.specification).toBe(sku.id)
    expect(() => prepareUnifiedProductManagedSources(db, 'formdesk', {
      products: { [source.sourceRecordId]: { officialName: product.id, specification: archivedSku.id } },
    })).toThrow('与现有投影身份不符')
    expect(() => applyUnifiedProducts(db, 'stale')).toThrow('核对后已变化')
    expect(db.prepare('pragma user_version').get()?.user_version).toBe(3)
    applyUnifiedProducts(db, plan.hash)
    expect(db.prepare('pragma user_version').get()?.user_version).toBe(4)
  } finally {
    db.close()
  }

  const repository = createRepository(path, { primary: true })
  const migrated = prepareProjectionService(path, repository, config)
  try {
    expect(repository.listRecords()).toHaveLength(2)
    expect(repository.listRecordRevisions('skus', sku.id)).toEqual(priorEvidence)
    expect(repository.getRecord('products', archivedProduct.id)).toMatchObject({
      availability: 'archived', fields: { 包装单位: null, 每包装净重: 12, 产品全名: '旧产品 12KG' },
    })
    expect(repository.getRecord('products', archivedProduct.id).legacySkuRecordIds).toEqual([archivedSku.id])
    expect(migrated.getBaseline('formdesk', 'products', source.sourceRecordId)).toMatchObject({
      fields: { officialName: '黄维艺', specification: '旧版 16kg/箱' },
      fieldBindings: { specification: { recordId: product.id, fieldName: '规格名称', publishAfterVersion: 2 } },
    })
    expect(repository.getRecord('products', product.id).readonlyFields).toContain('包装单位')
    const consumerRouter = createConsumerRoutes(repository, migrated, config)
    consumerRouter.use(createSourceSnapshotRoutes(repository, migrated, config))
    const app = await httpServers.listen(createApp(repository, { consumerRouter, versionRouter: createVersionRoutes(repository, config) }))
    const auth = { 'x-folio-service-token': config.formdesk.token }
    const catalog = await request(app).get('/internal/consumers/formdesk/catalog').set(auth).expect(200)
    expect(catalog.body.records).toContainEqual(expect.objectContaining({
      kind: 'products', id: product.id, code: product.code, version: 2, legacySkuRecordIds: [sku.id],
      fields: expect.objectContaining({ 产品名称: '黄维艺', 品牌: '测试品牌', 产品全名: '黄维艺 16KG/箱', 规格名称: '16 kg/箱' }),
    }))
    const snapshots = await request(app).post('/internal/consumers/formdesk/source-snapshots').set(auth)
      .send({ sources: [{ sourceTable: source.sourceTable, sourceRecordId: source.sourceRecordId }] }).expect(200)
    const [snapshot] = snapshots.body.snapshots
    expect(snapshot.revisions).toHaveLength(1)
    expect(snapshot.revisions[0]).toMatchObject({ recordId: product.id, fields: { 产品全名: '黄维艺 16KG/箱' } })
    const exact = await request(app).get(`/internal/consumers/formdesk/records/skus/${sku.id}/revisions/1`).set(auth).expect(200)
    expect(exact.body.fields).toMatchObject({ 所属产品: [product.id], 规格名称: '16 kg/箱' })

    expect(() => repository.updateRecord({
      kind: 'products', id: product.id, expectedVersion: 2, actorAuthUserId: 'test',
      fields: { ...repository.getRecord('products', product.id).fields, 包装单位: '袋' },
    })).toThrow('调整包装请新增产品')
    const renamed = repository.updateRecord({
      kind: 'products', id: product.id, expectedVersion: 2, actorAuthUserId: 'test',
      fields: { ...repository.getRecord('products', product.id).fields, 产品名称: '黄维艺起酥油', 产品全名: '覆盖尝试' },
    })
    expect(renamed.fields['产品全名']).toBe('黄维艺起酥油 16KG/箱')
    expect(() => repository.createRecord({ kind: 'skus', fields: { 所属产品: [product.id] }, actorAuthUserId: 'test' })).toThrow('仅保留历史')
  } finally {
    await httpServers.closeAll()
    migrated.close()
    repository.close()
  }
}))

it('rejects a second legacy specification for the same product before changing the database', () => withCatalog(async path => {
  const repository = createRepository(path, { primary: true })
  const projection = prepareProjectionService(path, repository, config)
  const product = repository.createRecord({ kind: 'products', fields: { 产品名称: '产品' }, actorAuthUserId: 'test' })
  for (const amount of [12, 16]) {
    repository.createRecord({ kind: 'skus', fields: { 所属产品: [product.id], 每包装净含量: amount, 计量单位: 'kg' }, actorAuthUserId: 'test' })
  }
  projection.close()
  repository.close()
  const db = new DatabaseSync(path)
  try {
    expect(() => planUnifiedProducts(db)).toThrow('没有唯一对应产品')
    expect(db.prepare('pragma user_version').get()?.user_version).toBe(3)
  } finally {
    db.close()
  }
}))


it.each([null, '关联名称', '产品全名'])('backs up a recovered unified catalog without the retired Feishu table (name formula: %s)', fullNameColumn => withCatalog(async path => {
  const initial = createRepository(path, { primary: true })
  const product = initial.createRecord({ kind: 'products', fields: { 产品名称: '测试产品', 资料状态: '正常' }, actorAuthUserId: 'test' })
  const sku = initial.createRecord({ kind: 'skus', fields: { 所属产品: [product.id], 每包装净含量: 16, 计量单位: 'kg', 包装单位: '箱', 资料状态: '正常' }, actorAuthUserId: 'test' })
  prepareProjectionService(path, initial, null).close()
  const history = initial.listRecordRevisions('skus', sku.id)
  initial.close()

  const root = dirname(path)
  const sqlitePath = join(root, 'recovered.sqlite')
  const db = new DatabaseSync(path)
  try {
    applyUnifiedProducts(db, planUnifiedProducts(db).hash)
    await backup(db, sqlitePath)
  } finally { db.close() }

  const fixture = primaryBackupFixture(true, Boolean(fullNameColumn))
  if (fullNameColumn) fixture.setProductFullNameColumn(fullNameColumn)
  const { skus, ...tables } = fixture.config.tables
  const configPath = join(root, 'feishu.json')
  const { appId, appSecret, appToken } = fixture.config
  writeFileSync(configPath, JSON.stringify({ appToken, tables, retiredSkuTableId: skus.tableId }))
  const env = { FOLIO_FEISHU_CONFIG_PATH: configPath, FOLIO_FEISHU_APP_ID: appId, FOLIO_FEISHU_APP_SECRET: appSecret }
  expect(() => loadFeishuConfig(env)).toThrow('飞书返回的数据格式不正确')
  const backupConfig = loadFeishuConfig(env, 'primary')!
  expect(backupConfig.tables).not.toHaveProperty('skus')
  const sourceIdentity = feishuSourceIdentity(fixture.config)
  expect(feishuSourceIdentity(backupConfig)).toBe(sourceIdentity)
  expect(feishuSourceIdentity({ ...backupConfig, retiredSkuTableId: 'tbl_other' })).not.toBe(sourceIdentity)

  const commit = 'a'.repeat(40)
  const journalPath = join(root, 'journal.json')
  const startup = { commit, releasePath: root, journalPath, sqlitePath, sourceIdentity, probeToken: 'synthetic-test-probe-token-'.repeat(2) }
  writeFileSync(join(root, '.trada-release.json'), JSON.stringify({ source: { commit, dirty: false } }))
  writeFileSync(journalPath, JSON.stringify({
    ...startup, schemaVersion: 1, runtimeMode: 'primary', phase: 'active', backupDigest: 'b'.repeat(64),
    history: [{ phase: 'prepared' }, { phase: 'initializing' }, { phase: 'validating' }, { phase: 'active' }],
  }), { mode: 0o600 })

  const runtime = createPrimaryRuntime({ sqlitePath, startup, config: backupConfig, projectionConfig: null,
    paused: true, intervalMs: 60_000, auth: {}, fetcher: fixture.fetcher })
  try {
    await runtime.service.run()
    expect(fixture.operations.some(operation => operation.includes('/tables/tbl_skus/'))).toBe(false)
    expect(fixture.records.get('products')).toEqual([expect.objectContaining({ fields: expect.objectContaining({
      'Folio ID': product.id, Folio编号: product.code,
      ...(fullNameColumn ? { 净含量单位: 'kg', 原规格描述: { type: 1, value: [{ text: '16 kg/箱' }] }, [fullNameColumn]: { type: 1, value: [{ text: '测试产品 16KG/箱' }] } } : { 每包装净重: 16, 净重单位: 'kg', 规格名称: '16 kg/箱', 产品全名: '测试产品 16KG/箱' }),
    }) })])
    expect(runtime.service.status().primary.deliveries.find(job => job.recordId === product.id && job.target === 'backup')?.state).toBe('succeeded')
    expect(runtime.repository.getRecord('products', product.id).legacySkuRecordIds).toEqual([sku.id])
    expect(runtime.repository.listRecordRevisions('skus', sku.id)).toEqual(history)
  } finally { await runtime.stop() }
}))
