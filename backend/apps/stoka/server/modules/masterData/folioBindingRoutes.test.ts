import express from 'express'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'

import { createFolioBindingRoutes } from './folioBindingRoutes.js'
import { createTestPool } from '../../../tests/fixtures/testDb.js'

afterEach(() => vi.unstubAllGlobals())

it('creates one stable pending customer identity, activates it only on an exact Folio receipt, and replays it', async () => {
  const pool = await createTestPool(true)
  try {
    const user = (await pool.query<{ id: string; username: string; display_name: string; role: 'admin' }>("select id,username,display_name,role from users where username='admin'")).rows[0]!
    const catalog = { records: [{ id: 'group-qa', kind: 'groups', availability: 'available', version: 2, fields: { 集团名称: '合成客户集团', 往来角色: ['客户'] } }], mappings: [] }
    let sourceId = ''
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/catalog')) return new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } })
      sourceId = String((JSON.parse(String(init?.body)) as { sourceRecordId: string }).sourceRecordId)
      return new Response(JSON.stringify({ registered: true, sourceSystem: 'stoka', sourceTable: 'customers', sourceRecordId: sourceId }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const app = express(); app.use(express.json())
    app.use((req, _res, next) => { req.pool = pool; req.currentUser = { id: user.id, username: user.username, displayName: user.display_name, role: user.role }; req.platformAuth = { accountId: 'qa-account', sessionFingerprint: 'qa-session' }; next() })
    app.use('/api', createFolioBindingRoutes({ token: 'folio-token', baseUrl: 'http://host.docker.internal/trada/folio', platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: 'qa-account', username: 'qa', moduleKey: 'folio', isPlatformAdmin: false }) }))
    app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
    const body = { sourceTable: 'customers', folioRecordId: 'group-qa' }

    const first = await request(app).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body)
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    sourceId = first.body.sourceId
    expect(first.body).toMatchObject({ sourceTable: 'customers', sourceId, status: 'active', registration: { registered: true } })
    await request(app).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body).expect(200)
    expect((await pool.query('select * from folio_source_bindings where source_table=$1 and source_id=$2', ['customers', sourceId])).rows).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://host.docker.internal/trada/folio/internal/consumers/stoka/catalog')
  } finally { await pool.end() }
})

it('selects a Folio SKU without local configuration, preserves blank local classification, and replays the same identity', async () => {
  const pool = await createTestPool(true)
  try {
    const user = (await pool.query<{ id: string; username: string; display_name: string; role: 'admin' }>("select id,username,display_name,role from users where username='admin'")).rows[0]!
    const catalog = {
      records: [
        { id: 'product-qa', kind: 'products', availability: 'available', version: 2, fields: { 产品名称: '合成起酥油' } },
        { id: 'sku-qa', kind: 'skus', availability: 'available', version: 3, fields: { 所属产品: ['product-qa'], 规格名称: '2 kg/箱', 每包装净重: 2, 净重单位: 'kg', 包装单位: '箱' } },
      ],
      mappings: [],
    }
    let sourceId = ''
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/catalog')) return new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } })
      sourceId = String((JSON.parse(String(init?.body)) as { sourceRecordId: string }).sourceRecordId)
      return new Response(JSON.stringify({ registered: true, sourceSystem: 'stoka', sourceTable: 'products', sourceRecordId: sourceId }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const app = express(); app.use(express.json())
    app.use((req, _res, next) => { req.pool = pool; req.currentUser = { id: user.id, username: user.username, displayName: user.display_name, role: user.role }; req.platformAuth = { accountId: 'qa-account', sessionFingerprint: 'qa-session' }; next() })
    app.use('/api', createFolioBindingRoutes({ token: 'folio-token', baseUrl: 'http://host.docker.internal/trada/folio', platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: 'qa-account', username: 'qa', moduleKey: 'folio', isPlatformAdmin: false }) }))
    app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
    const body = { sourceTable: 'products', folioRecordId: 'product-qa', folioSkuRecordId: 'sku-qa' }

    const first = await request(app).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body).expect(201)
    const second = await request(app).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body)
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    expect(second.body.sourceId).toBe(first.body.sourceId)
    expect((await pool.query('select product_name,product_family,box_weight_kg from products where id=$1', [first.body.sourceId])).rows[0]).toMatchObject({ product_name: '合成起酥油', product_family: '', box_weight_kg: 2 })
    expect((await pool.query('select * from folio_source_bindings where source_table=$1 and source_id=$2', ['products', first.body.sourceId])).rows).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  } finally { await pool.end() }
})


it.each(['http://example.invalid', 'http://host.docker.internal.example.invalid', 'http://user:pass@host.docker.internal'])('rejects untrusted cleartext Folio address %s', (baseUrl) => {
  expect(() => createFolioBindingRoutes({ baseUrl } as Parameters<typeof createFolioBindingRoutes>[0])).toThrow('FOLIO_API_BASE_URL')
})
