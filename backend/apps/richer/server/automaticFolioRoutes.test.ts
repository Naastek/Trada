import { once } from 'node:events'
import express from 'express'
import request from 'supertest'
import { expect, it, vi } from 'vitest'
import { createAutomaticFolioTestPool } from '../tests/fixtures/automaticFolioDb.js'
import { createAutomaticFolioRoutes } from './automaticFolioRoutes.js'
import { assertPendingSourceSnapshot, materializeSource, type SourcePlan } from './automaticFolioDomain.js'

vi.mock('./auth.js', () => ({ requireRicherActor: () => { throw new Error('not used') } }))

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
    const staged = await ensure().expect(200)
    const id = staged.body.sourceRecordId as string
    expect(id).toMatch(/^FOLIO-/)
    await pool.query("update folio_intake_sources set configuration=$1::jsonb where source_id=$2", [JSON.stringify({ categoryId: 'cat' }), id])
    failReceipt = true
    const failed = await ensure()
    expect(failed.status, JSON.stringify(failed.body)).toBe(503)
    expect((await pool.query('select id,code from products where id=$1', [id])).rows).toEqual([{ id, code: 'PRD-000042' }])
    await pool.query("insert into products(id,code,name,category_id,unit) values('later','PRD-000043','Later','cat','')")
    await pool.query("update products set code='tampered' where id=$1", [id])
    failReceipt = false
    await ensure().expect(409)
    await pool.query("update products set code='PRD-000042' where id=$1", [id])
    await ensure().expect(200)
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
