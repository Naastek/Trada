import { once } from 'node:events'
import type { Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { createApp as stokaApp } from '../../createApp.js'
import { createPrimaryRuntime } from '../../../../folio/server/primaryRuntime.js'
import { createApp as richerApp } from '../../../../richer/server/createApp.js'
import { PostgresRicherBusinessRepository } from '../../../../richer/server/postgresBusinessRepository.js'
import { createAutomaticFolioTestPool } from '../../../../richer/tests/fixtures/automaticFolioDb.js'
import { TEST_ONLY_ADMIN_PASSWORD } from '../../../tests/fixtures/testCredentials.js'
import { assertProductActive } from './masterDataShared.js'
import { MemoryProfileRepository } from '../../../../richer/server/profileRepository.js'
import { MemoryDocumentStorage } from '../../../../richer/server/documentStorage.js'

const token = 'synthetic-automatic-consumer-token'
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const close = (server: Server) => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
const url = (server: Server) => `http://127.0.0.1:${(server.address() as { port: number }).port}`
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'folio-other-http-'))
  const stoka = await createTestPool(true), richer = createAutomaticFolioTestPool()
  const config = { stoka: { baseUrl: 'http://127.0.0.1:1', token }, richer: { baseUrl: 'http://127.0.0.1:1', token } }
  const folio = createPrimaryRuntime({ sqlitePath: join(directory, 'folio.sqlite'), config: null, projectionConfig: config, paused: false, intervalMs: 60000,
    auth: { authOverride: { authUserId: 'editor', username: 'editor', displayName: 'QA 维护人', isPlatformAdmin: false, canEdit: true } } })
  const folioServer = folio.app.listen(0, '127.0.0.1'); await once(folioServer, 'listening')
  const stokaServer = stokaApp({ pool: stoka, useMemorySession: true, platformAuthMode: 'off', folioServiceToken: token, folioApiBaseUrl: url(folioServer) }).listen(0, '127.0.0.1'); await once(stokaServer, 'listening')
  const richerRepository = new PostgresRicherBusinessRepository(richer)
  const richerServer = richerApp({ folioServiceToken: token, folioApiBaseUrl: url(folioServer), folioProjectionPool: richer,
    profileRepository: new MemoryProfileRepository(), documentStorage: new MemoryDocumentStorage(),
    createBusinessRepositoryForTransaction: client => new PostgresRicherBusinessRepository(client), businessRepository: richerRepository,
    auth: { authOverride: { authUserId: 'reader', username: 'reader', displayName: 'QA 读取人', role: 'sales', isPlatformAdmin: false } },
  }).listen(0, '127.0.0.1'); await once(richerServer, 'listening')
  config.stoka.baseUrl = url(stokaServer); config.richer.baseUrl = url(richerServer)
  cleanups.push(async () => { folio.pause(); await folio.service.stop(); await Promise.all([folioServer, stokaServer, richerServer].map(close)); await folio.stop(); await stoka.end(); await richer.end(); rmSync(directory, { recursive: true, force: true }) })
  const create = async (kind: string, fields: Record<string, unknown>) => (await request(folioServer).post(`/api/records/${kind}`).set('x-folio-request-id', randomUUID()).send({ fields }).expect(201)).body.record
  const sync = () => request(folioServer).post('/api/sync/run').expect(200)
  const source = async (app: 'stoka' | 'richer', table: string, id: string) => (await (app === 'stoka' ? stoka : richer).query('select source_id,status from folio_source_bindings where source_table=$1 and folio_record_id=$2', [table, id])).rows[0] as { source_id: string; status: string } | undefined
  return { folio, folioServer, stokaServer, richerServer, stoka, richer, richerRepository, create, sync, source }
}

it('automatically receives all supported Stoka/Richer types, keeps incomplete facts visible and protects business writes and permissions', async () => {
  const f = await fixture()
  const group = await f.create('groups', { 集团名称: 'QA 自动集团', 往来角色: ['客户'] })
  const entity = await f.create('entities', { 全名: 'QA 自动主体', 主体用途: ['我方主体', '往来主体'], 往来角色: ['客户', '供应商'], 所属集团: [group.id] })
  const product = await f.create('products', { 产品名称: 'QA 自动产品' })
  const sku = await f.create('skus', { 所属产品: [product.id], 每包装净含量: 5, 计量单位: 'kg', 包装单位: '箱' })
  expect(sku.fields).toMatchObject({ 每包装净重: 5, 净重单位: 'kg' })
  const capacity = await f.create('skus', { 所属产品: [product.id], 每包装净含量: 5, 计量单位: 'L', 包装单位: '桶' })
  const warehouse = await f.create('locations', { 仓库名称: 'QA 自动仓库', 所在地区: '华东' })
  expect(warehouse.id).toBeTruthy()
  const scopeBefore = (await f.stoka.query('select * from user_customer_scopes')).rows
  const sent = await f.sync()
  for (const [app, table, identity] of [['stoka', 'customers', group.id], ['stoka', 'products', sku.id], ['stoka', 'products', capacity.id], ['richer', 'customer_groups', group.id], ['richer', 'own_entities', entity.id], ['richer', 'parties', entity.id], ['richer', 'products', sku.id]] as const) {
    expect(await f.source(app, table, identity), `${app}/${table}`).toMatchObject({ status: 'active' })
  }
  const ready = (await f.source('stoka', 'products', sku.id))!.source_id
  expect((await f.stoka.query('select box_weight_kg,product_family from products where id=$1', [ready])).rows[0]).toMatchObject({ box_weight_kg: 5, product_family: '' })
  const pending = (await f.source('stoka', 'products', capacity.id))!.source_id
  await expect(assertProductActive(f.stoka, pending)).rejects.toThrow(/配置/)
  const listed = await request(f.richerServer).get('/api/folio-intake').expect(200)
  expect(listed.body.records).toContainEqual(expect.objectContaining({ folioRecordId: sku.id, missingFields: expect.arrayContaining(['品类']) }))
  const richerSku = (await f.source('richer', 'products', sku.id))!.source_id
  await expect(f.richerRepository.assertFolioSourceAvailable(f.richer, 'products', richerSku)).rejects.toThrow(/配置/)
  expect((await f.stoka.query('select * from user_customer_scopes')).rows).toEqual(scopeBefore)
  expect((await f.stoka.query('select * from product_customer_bindings where product_id=$1', [ready])).rows).toEqual([])
  expect(sent.body.primary.deliveries.filter((job: { target: string }) => job.target === 'projection').length).toBeGreaterThan(0)
  expect(sent.body.primary.deliveries.filter((job: { target: string }) => job.target === 'projection').every((job: { state: string }) => job.state === 'succeeded')).toBe(true)
  await f.sync()
  expect((await f.source('stoka', 'products', sku.id))!.source_id).toBe(ready)
  expect((await f.source('richer', 'products', sku.id))!.source_id).toBe(richerSku)
  // A technical projection must not lock the missing mass facts away from Folio maintenance.
  await request(f.folioServer).put(`/api/records/skus/${capacity.id}`).send({ version: capacity.version, fields: { ...capacity.fields, 每包装净重: 4, 净重单位: 'kg' } }).expect(200)
  await f.sync()
  expect((await f.source('stoka', 'products', capacity.id))!.source_id).toBe(pending)
  await expect(assertProductActive(f.stoka, pending)).resolves.toBeUndefined()
})

it('receives a single Folio product and keeps its identity while an absent package unit is completed', async () => {
  const f = await fixture()
  const id = 'canonical-20kg'
  const product = { id, kind: 'products', availability: 'available', version: 4, legacySkuRecordIds: [],
    fields: { 产品名称: '黄维艺', 产品全名: '黄维艺 20KG', 每包装净重: 20, 净重单位: 'kg', 包装单位: null as string | null } }
  const registration: Array<{ sourceRecordId: string; recordLinks: unknown; recordVersions: unknown }> = []
  const originalFetch = globalThis.fetch
  const folio = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = String(input)
    if (path.endsWith('/internal/consumers/stoka/catalog')) return Response.json({ records: [product], mappings: [] })
    if (path.endsWith('/internal/consumers/stoka/bindings')) {
      const body = JSON.parse(String(init?.body))
      registration.push(body)
      return Response.json({ registered: true, sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: body.sourceRecordId })
    }
    return originalFetch(input, init)
  })
  try {
    const ensure = () => request(f.stokaServer).post('/internal/folio/ensure/products')
      .set('x-folio-service-token', token).send({ folioRecordId: id, recordVersion: product.version }).expect(200)
    const pending = (await ensure()).body.sourceRecordId
    await expect(assertProductActive(f.stoka, pending)).rejects.toThrow(/配置/)
    expect((await f.stoka.query('select * from products where id=$1', [pending])).rows).toEqual([])

    product.fields.包装单位 = '箱'
    product.fields.产品全名 = '黄维艺 20KG/箱'
    product.version = 5
    expect((await ensure()).body.sourceRecordId).toBe(pending)
    expect((await ensure()).body.sourceRecordId).toBe(pending)
    await expect(assertProductActive(f.stoka, pending)).resolves.toBeUndefined()
    expect((await f.stoka.query('select box_weight_kg,package_unit from products where id=$1', [pending])).rows).toEqual([{ box_weight_kg: 20, package_unit: '箱' }])
    expect(registration).toMatchObject([4, 5].map(version => ({ sourceRecordId: pending, recordLinks: [], recordVersions: { [id]: version } })))
  } finally { folio.mockRestore() }
})

it('recovers registration failure and lost acknowledgement with one identity; concurrent deliveries never take over human pending work', async () => {
  const f = await fixture()
  const group = await f.create('groups', { 集团名称: 'QA 恢复集团', 往来角色: ['客户'] })
  const originalFetch = globalThis.fetch
  let mode: 'fail' | 'lose' | 'ok' = 'fail'
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input).endsWith('/internal/consumers/stoka/bindings')) {
      if (mode === 'fail') return new Response('{}', { status: 503 })
      const result = await originalFetch(input, init)
      if (mode === 'lose') { mode = 'ok'; throw new Error('synthetic lost registration acknowledgement') }
      return result
    }
    return originalFetch(input, init)
  })
  try {
    const failed = await f.sync()
    expect(failed.body.primary.deliveries.some((job: { target: string; state: string }) => job.target === 'projection' && job.state === 'failed')).toBe(true)
    const pending = (await f.source('stoka', 'customers', group.id))!
    expect(pending.status).toBe('pending')
    expect((await f.stoka.query('select id from customers where id=$1', [pending.source_id])).rows).toHaveLength(1)
    mode = 'lose'; await f.sync()
    expect((await f.source('stoka', 'customers', group.id))!.status).toBe('pending')
    const responses = await Promise.all(Array.from({ length: 3 }, () => request(f.stokaServer).post('/internal/folio/ensure/customers').set('x-folio-service-token', token).send({ folioRecordId: group.id, recordVersion: group.version })))
    expect(responses.map(row => row.status)).toEqual([200, 200, 200])
    expect((await f.source('stoka', 'customers', group.id))!).toEqual({ source_id: pending.source_id, status: 'active' })
    expect((await f.stoka.query('select id from customers where id=$1', [pending.source_id])).rows).toHaveLength(1)
    const human = await f.create('groups', { 集团名称: 'QA 人工未完成', 往来角色: ['客户'] })
    await f.stoka.query("insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,created_by_auth_user_id,status) values('qa-human','customers','qa-human-source',$1,$2::jsonb,$3::jsonb,'qa-real-owner','pending')", [human.id, JSON.stringify({ fields: { customerName: { recordId: human.id, fieldName: '集团名称' } } }), '{}'])
    await request(f.stokaServer).post('/internal/folio/ensure/customers').set('x-folio-service-token', token).send({ folioRecordId: human.id, recordVersion: human.version }).expect(409)
    expect((await f.source('stoka', 'customers', human.id))!).toEqual({ source_id: 'qa-human-source', status: 'pending' })
  } finally { fetchSpy.mockRestore() }
})

it('shows pending business configuration to existing readers and promotes the same IDs without rewriting local configuration', async () => {
  const f = await fixture()
  const product = await f.create('products', { 产品名称: 'QA 品类配置产品' })
  const sku = await f.create('skus', { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱' })
  await f.sync()
  const sourceId = (await f.source('richer', 'products', sku.id))!.source_id
  await f.richer.query("insert into categories(id,name) values('qa-category','QA 真实品类')")
  await request(f.richerServer).post(`/api/folio-intake/products/${sourceId}/configuration`).send({ categoryId: 'missing' }).expect(400)
  await request(f.richerServer).post(`/api/folio-intake/products/${sourceId}/configuration`).send({ categoryId: 'qa-category' }).expect(200)
  await f.sync()
  expect((await f.richer.query('select id,category_id from products where id=$1', [sourceId])).rows).toEqual([{ id: sourceId, category_id: 'qa-category' }])
  await f.richer.query("update products set unit='吨',status='inactive' where id=$1", [sourceId])
  await f.sync()
  expect((await f.richer.query('select category_id,unit,status from products where id=$1', [sourceId])).rows).toEqual([{ category_id: 'qa-category', unit: '吨', status: 'inactive' }])
  expect((await request(f.richerServer).get('/api/folio-intake').expect(200)).body.records).toEqual([])
  expect((await f.richer.query("select distinct actor_auth_user_id from audit_events where action='folio_automatic_intake.created'")).rows).toEqual([{ actor_auth_user_id: 'folio:service' }])
  await request(f.stokaServer).get('/api/folio-intake').expect(401)
})

it('rejects forged service requests, wrong roles, unavailable records and stale versions at the actual HTTP boundary', async () => {
  const f = await fixture()
  const wrong = await f.create('groups', { 集团名称: 'QA 非客户', 往来角色: ['供应商'] })
  const inactive = await f.create('groups', { 集团名称: 'QA 停用客户', 往来角色: ['客户'], 资料状态: '停用' })
  for (const [server, resource] of [[f.stokaServer, 'customers'], [f.richerServer, 'customer_groups']] as const) {
    const endpoint = `/internal/folio/ensure/${resource}`
    await request(server).post(endpoint).send({ folioRecordId: wrong.id, recordVersion: wrong.version }).expect(401)
    await request(server).post(endpoint).set('x-folio-service-token', token).send({ folioRecordId: wrong.id, recordVersion: wrong.version }).expect(409)
    await request(server).post(endpoint).set('x-folio-service-token', token).send({ folioRecordId: inactive.id, recordVersion: inactive.version }).expect(409)
    await request(server).post(endpoint).set('x-folio-service-token', token).send({ folioRecordId: wrong.id, recordVersion: wrong.version + 1 }).expect(409)
  }
  await f.sync()
  expect(await f.source('stoka', 'customers', wrong.id)).toBeUndefined()
  expect(await f.source('richer', 'customer_groups', inactive.id)).toBeUndefined()
})

it('keeps explicitly registered inventory warehouse identities and configuration across retries', async () => {
  const f = await fixture()
  const before = (await f.stoka.query("select * from warehouses where warehouse_type='星双耀港口大仓' order by id")).rows
  expect(before).toHaveLength(8)
  for (const warehouse of before) {
    const location = await f.create('locations', { 仓库名称: warehouse.warehouse_name, 所在地区: warehouse.region })
    f.folio.repository.registerSourceMapping({ kind: 'locations', sourceSystem: 'stoka', sourceTable: 'warehouses', sourceRecordId: warehouse.id, recordId: location.id, externalId: null })
    for (let retry = 0; retry < 2; retry++) {
      const scope = await request(f.stokaServer).get('/internal/folio/inventory-locations').set('x-folio-service-token', token).expect(200)
      expect(scope.body.recordIds).toContain(location.id)
      const receipt = await request(f.stokaServer).post('/internal/folio/ensure/warehouses').set('x-folio-service-token', token).send({ folioRecordId: location.id, recordVersion: location.version }).expect(200)
      expect(receipt.body.sourceRecordId).toBe(warehouse.id)
    }
  }
  expect((await f.stoka.query("select * from warehouses where warehouse_type='星双耀港口大仓' order by id")).rows).toEqual(before)
})

it('rejects customer locations on repeated sync and direct ensure without changing existing warehouses', async () => {
  const f = await fixture()
  const before = (await f.stoka.query('select * from warehouses order by id')).rows
  const location = await f.create('locations', { 仓库名称: '上海', 所在地区: '华东' })
  await f.sync()
  await f.sync()
  expect(await f.source('stoka', 'warehouses', location.id)).toBeUndefined()
  await request(f.stokaServer).post('/internal/folio/ensure/warehouses').set('x-folio-service-token', token).send({ folioRecordId: location.id, recordVersion: location.version }).expect(409)
  const admin = request.agent(f.stokaServer)
  await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_ADMIN_PASSWORD }).expect(200)
  expect((await admin.get('/api/folio-intake').expect(200)).body.records.filter((row: { resource: string }) => row.resource === 'warehouses')).toEqual([])
  await admin.post('/api/folio-intake/warehouses/not-enrolled/configuration').send({ portName: '上海', warehouseType: '星双耀港口大仓' }).expect(409)
  expect((await f.stoka.query('select * from warehouses order by id')).rows).toEqual(before)
})

it('recovers an automatic pending source after Folio facts changed during a registration outage without changing its ID', async () => {
  const f = await fixture()
  const product = await f.create('products', { 产品名称: 'QA 故障期间旧名称' })
  const sku = await f.create('skus', { 所属产品: [product.id], 每包装净含量: 5, 计量单位: 'kg', 包装单位: '箱' })
  const original = globalThis.fetch
  const fail = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => String(input).endsWith('/internal/consumers/stoka/bindings') ? Promise.resolve(new Response('{}', { status: 503 })) : original(input, init))
  try {
  await f.sync()
  const before = (await f.source('stoka', 'products', sku.id))!
  expect(before.status).toBe('pending')
  await request(f.folioServer).put(`/api/records/products/${product.id}`).send({ version: product.version, fields: { ...product.fields, 产品名称: 'QA 故障期间新名称' } }).expect(200)
  const changed = await request(f.folioServer).put(`/api/records/skus/${sku.id}`).send({ version: sku.version, fields: { ...sku.fields, 每包装净含量: 8, 每包装净重: 8 } })
  expect(changed.status, JSON.stringify(changed.body)).toBe(200)
  fail.mockRestore()
  await f.sync()
  expect(await f.source('stoka', 'products', sku.id)).toEqual({ source_id: before.source_id, status: 'active' })
  expect((await f.stoka.query('select product_name,box_weight_kg from products where id=$1', [before.source_id])).rows).toEqual([{ product_name: 'QA 故障期间新名称', box_weight_kg: 8 }])
  } finally { fail.mockRestore() }
})

it('keeps a valid Folio mass specification visible when Stoka cannot represent its reciprocal conversion rate', async () => {
  const f = await fixture()
  const product = await f.create('products', { 产品名称: 'QA 大重量产品' })
  const sku = await f.create('skus', { 所属产品: [product.id], 每包装净含量: 3000000, 计量单位: 'kg', 包装单位: '车' })
  await f.sync()
  expect(await f.source('stoka', 'products', sku.id)).toMatchObject({ status: 'active' })
  const admin = request.agent(f.stokaServer)
  await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_ADMIN_PASSWORD }).expect(200)
  const list = await admin.get('/api/folio-intake').expect(200)
  expect(list.body.records).toContainEqual(expect.objectContaining({ folioRecordId: sku.id, missingFields: expect.arrayContaining([expect.stringMatching(/吨制|精度/)]) }))
})

it('reuses a historical group mapping without a dynamic binding when an automatic Richer customer party arrives', async () => {
  const f = await fixture()
  const group = await f.create('groups', { 集团名称: 'QA 历史集团映射', 往来角色: ['客户'] })
  await f.sync()
  const groupId = (await f.source('richer', 'customer_groups', group.id))!.source_id
  // Isolated legacy fixture: canonical identity and Folio baseline exist, dynamic bindings were not used.
  await f.richer.query("delete from folio_source_bindings where source_table='customer_groups' and source_id=$1", [groupId])
  const party = await f.create('entities', { 全名: 'QA 历史集团新主体', 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: [group.id] })
  await f.sync()
  const sourceId = (await f.source('richer', 'parties', party.id))!.source_id
  expect((await f.richer.query('select customer_group_id from parties where id=$1', [sourceId])).rows).toEqual([{ customer_group_id: groupId }])
  expect((await f.richer.query('select id from customer_groups where id=$1', [groupId])).rows).toEqual([{ id: groupId }])
})

it('excludes an already received Richer party from new business after Folio removes its explicit roles', async () => {
  const f = await fixture()
  const party = await f.create('entities', { 全名: 'QA 角色停用主体', 主体用途: ['往来主体'], 往来角色: ['供应商'] })
  await f.sync()
  const id = (await f.source('richer', 'parties', party.id))!.source_id
  await request(f.folioServer).put(`/api/records/entities/${party.id}`).send({ version: party.version, fields: { ...party.fields, 往来角色: [] } }).expect(200)
  const snapshot = await request(f.folioServer).post('/internal/consumers/richer/source-snapshots').set('x-folio-service-token', token).send({ sources: [{ sourceTable: 'parties', sourceRecordId: id }] }).expect(200)
  expect(snapshot.body.snapshots[0]).toMatchObject({ selectable: false, selectionIssues: expect.arrayContaining([expect.objectContaining({ reason: 'ineligible-purpose' })]) })
  // Existing local business roles and historical references are retained; eligibility is a separate boundary.
  expect((await f.richer.query('select role from party_roles where party_id=$1', [id])).rows).toEqual([{ role: 'supplier' }])
})

it('recovers a never-activated Richer supplier into the current Folio customer role and group on the same identity', async () => {
  const f = await fixture()
  const group = await f.create('groups', { 集团名称: 'QA 恢复角色集团', 往来角色: ['客户'] })
  await f.sync()
  const groupId = (await f.source('richer', 'customer_groups', group.id))!.source_id
  const original = globalThis.fetch
  const fail = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => String(input).endsWith('/internal/consumers/richer/bindings') && JSON.parse(String(init?.body)).sourceTable === 'parties' ? Promise.resolve(new Response('{}', { status: 503 })) : original(input, init))
  let party: { id: string; version: number; fields: Record<string, unknown> }
  let id: string
  try {
    party = await f.create('entities', { 全名: 'QA 待登记角色变更', 主体用途: ['往来主体'], 往来角色: ['供应商'] })
    await f.sync()
    id = (await f.source('richer', 'parties', party.id))!.source_id
    expect((await f.source('richer', 'parties', party.id))!.status).toBe('pending')
    await request(f.folioServer).put(`/api/records/entities/${party.id}`).send({ version: party.version, fields: { ...party.fields, 往来角色: ['客户'], 所属集团: [group.id] } }).expect(200)
  } finally { fail.mockRestore() }
  await request(f.richerServer).post('/internal/folio/ensure/parties').set('x-folio-service-token', token).send({ folioRecordId: party!.id, recordVersion: 2 }).expect(200)
  expect(await f.source('richer', 'parties', party!.id)).toEqual({ source_id: id!, status: 'active' })
  expect((await f.richer.query('select role from party_roles where party_id=$1', [id!])).rows).toEqual([{ role: 'customer' }])
  expect((await f.richer.query('select customer_group_id from parties where id=$1', [id!])).rows).toEqual([{ customer_group_id: groupId }])
  await f.sync(); await f.sync()
  expect((await f.richer.query('select role from party_roles where party_id=$1', [id!])).rows).toEqual([{ role: 'customer' }])
  expect((await f.richer.query('select id from parties where id=$1', [id!])).rows).toEqual([{ id: id! }])
})

it.each(['roles', 'group', 'category'] as const)('blocks automatic pending recovery after a local %s change without replacing its original snapshot', async changed => {
  const f = await fixture()
  await f.richer.query("insert into customer_groups(id,name) values('qa-local-group','QA 本地选择集团')")
  await f.richer.query("insert into categories(id,name) values('qa-original-category','QA 原品类'),('qa-local-category','QA 本地品类')")
  const original = globalThis.fetch
  const fail = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => String(input).endsWith('/internal/consumers/richer/bindings') && ['parties','products'].includes(JSON.parse(String(init?.body)).sourceTable) ? Promise.resolve(new Response('{}', { status: 503 })) : original(input, init))
  let sourceId: string, folioId: string, version: number
  const resource = changed === 'category' ? 'products' : 'parties'
  try {
    if (changed === 'category') {
      const product = await f.create('products', { 产品名称: 'QA 待登记品类产品' })
      const sku = await f.create('skus', { 所属产品: [product.id], 每包装净含量: 1, 计量单位: 'kg', 包装单位: '箱' })
      folioId = sku.id; version = sku.version
      await f.sync()
      sourceId = (await f.source('richer', resource, folioId))!.source_id
      await request(f.richerServer).post(`/api/folio-intake/products/${sourceId}/configuration`).send({ categoryId: 'qa-original-category' }).expect(200)
      await f.sync()
    } else {
      const party = await f.create('entities', { 全名: 'QA 本地待登记变更', 主体用途: ['往来主体'], 往来角色: ['供应商'] })
      folioId = party.id; version = party.version
      await f.sync()
      sourceId = (await f.source('richer', resource, folioId))!.source_id
    }
  } finally { fail.mockRestore() }
  const before = (await f.richer.query('select field_bindings,binding_fingerprint from folio_source_bindings where source_id=$1', [sourceId!])).rows[0]
  if (changed === 'roles') await f.richer.query("insert into party_roles(id,party_id,role) values('qa-local-role',$1,'carrier')", [sourceId!])
  else if (changed === 'group') await f.richer.query("update parties set customer_group_id='qa-local-group' where id=$1", [sourceId!])
  else await f.richer.query("update products set category_id='qa-local-category' where id=$1", [sourceId!])
  const local = (await f.richer.query(`select * from ${resource} where id=$1`, [sourceId!])).rows[0]
  const attempt = () => request(f.richerServer).post(`/internal/folio/ensure/${resource}`).set('x-folio-service-token', token).send({ folioRecordId: folioId!, recordVersion: version! })
  await attempt().expect(409); await attempt().expect(409)
  expect((await f.source('richer', resource, folioId!))!.status).toBe('pending')
  expect((await f.richer.query(`select * from ${resource} where id=$1`, [sourceId!])).rows[0]).toEqual(local)
  expect((await f.richer.query('select field_bindings,binding_fingerprint from folio_source_bindings where source_id=$1', [sourceId!])).rows[0]).toEqual(before)
  if (changed === 'roles') expect((await f.richer.query('select role from party_roles where party_id=$1 order by role', [sourceId!])).rows).toEqual([{ role: 'carrier' }, { role: 'supplier' }])
})

it('keeps a new Richer source pending when local roles change while its Folio acknowledgement is in flight', async () => {
  const f = await fixture()
  const party = await f.create('entities', { 全名: 'QA 回执期间本地角色', 主体用途: ['往来主体'], 往来角色: ['供应商'] })
  const original = globalThis.fetch
  let changed = false
  const mutate = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const response = await original(input, init)
    if (!changed && String(input).endsWith('/internal/consumers/richer/bindings') && JSON.parse(String(init?.body)).sourceTable === 'parties') {
      changed = true
      const id = (await f.source('richer', 'parties', party.id))!.source_id
      await f.richer.query("insert into party_roles(id,party_id,role) values('qa-in-flight-role',$1,'carrier')", [id])
    }
    return response
  })
  try {
    await request(f.richerServer).post('/internal/folio/ensure/parties').set('x-folio-service-token', token).send({ folioRecordId: party.id, recordVersion: party.version }).expect(409)
  } finally { mutate.mockRestore() }
  const source = (await f.source('richer', 'parties', party.id))!
  expect(source.status).toBe('pending')
  expect((await f.richer.query('select role from party_roles where party_id=$1 order by role', [source.source_id])).rows).toEqual([{ role: 'carrier' }, { role: 'supplier' }])
})
