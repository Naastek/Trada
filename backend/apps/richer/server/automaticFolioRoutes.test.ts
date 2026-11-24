import { once } from 'node:events'
import express from 'express'
import request from 'supertest'
import { expect, it, vi } from 'vitest'
import { createAutomaticFolioTestPool } from '../tests/fixtures/automaticFolioDb.js'
import { createAutomaticFolioRoutes } from './automaticFolioRoutes.js'
import { assertPendingSourceSnapshot, materializeSource, type SourcePlan } from './automaticFolioDomain.js'

let mockActor: { authUserId: string; username: string; displayName: string; role: 'admin' | 'sales' | 'finance'; isPlatformAdmin: boolean } | null = null
vi.mock('./auth.js', () => ({
  requireRicherActor: () => {
    if (!mockActor) throw new Error('not used')
    return mockActor
  },
}))

it('starts at PRD-000001 and continues to check legacy pending product codes', async () => {
  const pool = createAutomaticFolioTestPool()
  const client = await pool.connect()
  const plan: SourcePlan = { fields: { name: 'Product', specification: 'Spec' }, configuration: { categoryId: 'cat' }, fieldBindings: {}, recordLinks: [], recordVersions: {}, missingFields: [] }
  try {
    await client.query("insert into categories(id,name) values('cat','Category')")
    await client.query('begin')
    expect(await materializeSource(client, 'products', 'FOLIO-new', plan)).toBe('PRD-000001')
    await client.query('commit')
    await client.query("insert into products(id,code,name,category_id,specification,unit) values('FOLIO-legacy','FOLIO-legacy','Product','cat','Spec','')")
    await expect(assertPendingSourceSnapshot(client, 'products', 'FOLIO-legacy', { fields: plan.fields, configuration: plan.configuration })).resolves.toEqual([])
    await client.query("update products set code='changed' where id='FOLIO-legacy'")
    await expect(assertPendingSourceSnapshot(client, 'products', 'FOLIO-legacy', { fields: plan.fields, configuration: plan.configuration })).rejects.toThrow('本地变化')
  } finally { client.release(); await pool.end() }
})

it('still checks pending customer group changes', async () => {
  const pool = createAutomaticFolioTestPool()
  const client = await pool.connect()
  const plan: SourcePlan = { fields: { name: 'Group' }, configuration: {}, fieldBindings: {}, recordLinks: [], recordVersions: {}, missingFields: [] }
  try {
    await materializeSource(client, 'customer_groups', 'FOLIO-group', plan)
    await expect(assertPendingSourceSnapshot(client, 'customer_groups', 'FOLIO-group', plan)).resolves.toEqual([])
    await client.query("update customer_groups set name='changed' where id='FOLIO-group'")
    await expect(assertPendingSourceSnapshot(client, 'customer_groups', 'FOLIO-group', plan)).rejects.toThrow('本地变化')
  } finally { client.release(); await pool.end() }
})

it.each(['legacy', 'unified'])('preserves one sequential product code across lost receipts and retries (%s)', async mode => {
  const pool = createAutomaticFolioTestPool()
  await pool.query("insert into categories(id,name) values('cat','Category')")
  await pool.query("insert into products(id,code,name,category_id,unit) values('old','PRD-000041','Old','cat',''),('legacy','LEGACY','Legacy','cat','')")
  const app = express(); app.use(express.json())
  const routes = createAutomaticFolioRoutes({ token: 'test-token', baseUrl: 'http://127.0.0.1:1', pool })
  app.use('/internal/folio', routes.internal)
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening')
  let failReceipt = false
  const records = [
    { id: 'parent', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: 'Product' } },
    { id: 'sku', kind: 'skus', version: 1, availability: 'available', fields: { 所属产品: ['parent'], 规格名称: 'Spec' } },
  ]
  const folioRecordId = mode === 'legacy' ? 'sku' : 'parent'
  const catalog = mode === 'legacy' ? records : [{ ...records[0], fields: { 产品名称: 'Product', 产品全名: 'Product Spec', 规格名称: 'Spec' } }]
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/catalog')) return Response.json({ records: catalog, mappings: [] })
    if (failReceipt) return Response.json({}, { status: 503 })
    const body = JSON.parse(String(init?.body))
    expect(body.fieldBindings).toEqual({ name: { recordId: 'parent', fieldName: '产品名称' }, specification: { recordId: folioRecordId, fieldName: '规格名称' } })
    expect(Object.keys(body.recordVersions)).toHaveLength(mode === 'legacy' ? 2 : 1)
    return Response.json({ registered: true, sourceSystem: 'richer', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId })
  }))
  const ensure = () => request(server).post('/internal/folio/ensure/products').set('x-folio-service-token', 'test-token').send({ folioRecordId, recordVersion: 1 })
  try {
    failReceipt = true
    const failed = await ensure()
    expect(failed.status, JSON.stringify(failed.body)).toBe(503)
    const id = (await pool.query<{ id: string }>("select id from products where code='PRD-000042'")).rows[0]?.id as string
    expect(id).toMatch(/^FOLIO-/)
    expect((await pool.query('select id,code,category_id from products where id=$1', [id])).rows).toEqual([{ id, code: 'PRD-000042', category_id: 'cat-default' }])
    await pool.query("insert into products(id,code,name,category_id,unit) values('later','PRD-000043','Later','cat','')")
    await pool.query("update products set code='tampered' where id=$1", [id])
    failReceipt = false
    await ensure().expect(409)
    await pool.query("update products set code='PRD-000042' where id=$1", [id])
    const activated = await ensure().expect(200)
    expect(activated.body).toMatchObject({ sourceRecordId: id, businessReady: true, missingFields: [] })
    await ensure().expect(200)
    expect((await pool.query('select id,code from products order by id')).rows).toEqual([
      { id, code: 'PRD-000042' }, { id: 'later', code: 'PRD-000043' }, { id: 'legacy', code: 'LEGACY' }, { id: 'old', code: 'PRD-000041' },
    ])
  } finally {
    vi.unstubAllGlobals()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await pool.end()
  }
})

it('ensures newly created Folio product and customer party immediately via /api/folio-intake/ensure with default category and prerequisite group', async () => {
  const pool = createAutomaticFolioTestPool()
  const app = express(); app.use(express.json())
  const routes = createAutomaticFolioRoutes({ token: 'test-token', baseUrl: 'http://127.0.0.1:1', pool })
  app.use('/api', routes.api)
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening')
  const catalog = [
    { id: 'grp-1', kind: 'groups', version: 1, availability: 'available', fields: { 集团名称: '华东集团', 往来角色: ['客户'], 资料状态: '正常' } },
    { id: 'ent-1', kind: 'entities', version: 1, availability: 'available', fields: { 全名: '华东客户有限公司', 税号: '913100001234567890', 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: ['grp-1'], 资料状态: '正常' } },
    { id: 'prd-1', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '精炼铜', 规格名称: '25kg/袋', 产品全名: '精炼铜 25kg/袋', 资料状态: '正常' } },
  ]
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/catalog')) return Response.json({ records: catalog, mappings: [] })
    const body = JSON.parse(String(init?.body))
    return Response.json({ registered: true, sourceSystem: 'richer', sourceTable: body.sourceTable, sourceRecordId: body.sourceRecordId })
  }))
  try {
    mockActor = { authUserId: 'sales-1', username: 'sales', displayName: '业务员', role: 'sales', isPlatformAdmin: false }
    // Sales cannot create own_entities
    await request(server).post('/api/folio-intake/ensure').send({ resource: 'own_entities', folioRecordId: 'ent-1', recordVersion: 1 }).expect(403)
    // Sales can immediately ensure a newly created product (auto-assigned default category)
    const productRes = await request(server).post('/api/folio-intake/ensure').send({ resource: 'products', folioRecordId: 'prd-1', recordVersion: 1 }).expect(200)
    expect(productRes.body).toMatchObject({ resource: 'products', folioRecordId: 'prd-1', state: 'active', businessReady: true, missingFields: [] })
    const productRows = (await pool.query('select id,name,specification,category_id from products where id=$1', [productRes.body.sourceRecordId])).rows
    expect(productRows).toEqual([{ id: productRes.body.sourceRecordId, name: '精炼铜', specification: '25kg/袋', category_id: 'cat-default' }])
    // Sales can immediately ensure a customer party even if its group was not synced yet
    const partyRes = await request(server).post('/api/folio-intake/ensure').send({ resource: 'parties', folioRecordId: 'ent-1', recordVersion: 1 }).expect(200)
    expect(partyRes.body).toMatchObject({ resource: 'parties', folioRecordId: 'ent-1', state: 'active', businessReady: true, missingFields: [] })
    const partyRow = (await pool.query('select id,name,customer_group_id from parties where id=$1', [partyRes.body.sourceRecordId])).rows[0]
    expect(partyRow.name).toBe('华东客户有限公司')
    expect(partyRow.customer_group_id).toMatch(/^FOLIO-/)
  } finally {
    mockActor = null
    vi.unstubAllGlobals()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await pool.end()
  }
})
