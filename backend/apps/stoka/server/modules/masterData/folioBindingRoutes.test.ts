import express from 'express'
import request from 'supertest'
import { cleanupTestServers, createListeningTestServer } from '../../../tests/fixtures/testHttp.js'
import { afterEach, expect, it, vi } from 'vitest'

import { createFolioBindingRoutes } from './folioBindingRoutes.js'
import { createTestPool } from '../../../tests/fixtures/testDb.js'

afterEach(cleanupTestServers)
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
    const server = await createListeningTestServer(app)
    const body = { sourceTable: 'customers', folioRecordId: 'group-qa' }

    const first = await request(server).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body)
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    sourceId = first.body.sourceId
    expect(first.body).toMatchObject({ sourceTable: 'customers', sourceId, status: 'active', registration: { registered: true } })
    await request(server).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body).expect(200)
    expect((await pool.query('select * from folio_source_bindings where source_table=$1 and source_id=$2', ['customers', sourceId])).rows).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://host.docker.internal/trada/folio/internal/consumers/stoka/catalog')
  } finally {
    try { await cleanupTestServers() } finally { await pool.end() }
  }
})

it('reuses a legacy Stoka product when its Folio SKU is merged, and binds an independent size directly', async () => {
  const pool = await createTestPool(true)
  try {
    const user = (await pool.query<{ id: string; username: string; display_name: string; role: 'admin' }>("select id,username,display_name,role from users where username='admin'")).rows[0]!
    const catalog: { records: Array<{ id: string; kind: string; availability: string; version: number; fields: Record<string, unknown>; legacySkuRecordIds?: string[] }>; mappings: Array<{ sourceTable: string; sourceRecordId: string; recordId: string }> } = {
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
    const server = await createListeningTestServer(app)
    const body = { sourceTable: 'products', folioRecordId: 'product-qa', folioSkuRecordId: 'sku-qa' }

    const first = await request(server).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body).expect(201)
    const second = await request(server).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body)
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    expect(second.body.sourceId).toBe(first.body.sourceId)
    expect((await pool.query('select product_name,product_family,box_weight_kg from products where id=$1', [first.body.sourceId])).rows[0]).toMatchObject({ product_name: '合成起酥油', product_family: '', box_weight_kg: 2 })
    expect((await pool.query('select * from folio_source_bindings where source_table=$1 and source_id=$2', ['products', first.body.sourceId])).rows).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    catalog.records = [
      { id: 'product-qa', kind: 'products', availability: 'available', version: 4, legacySkuRecordIds: ['sku-qa'], fields: { 产品名称: '合成起酥油', 产品全名: '合成起酥油 2KG/箱', 每包装净重: 2, 净重单位: 'kg', 包装单位: '箱' } },
      { id: 'product-qa-other', kind: 'products', availability: 'available', version: 1, legacySkuRecordIds: [], fields: { 产品名称: '合成起酥油', 产品全名: '合成起酥油 16KG/箱', 每包装净重: 16, 净重单位: 'kg', 包装单位: '箱' } },
    ]
    catalog.mappings = [{ sourceTable: 'products', sourceRecordId: first.body.sourceId, recordId: 'product-qa' }]
    const select = (chosen: object) => request(server).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(chosen)
    await select({ ...body, folioSkuRecordId: 'wrong-sku' }).expect(409)
    const migrated = await select(body).expect(200)
    expect(migrated.body.sourceId).toBe(first.body.sourceId)
    expect((await pool.query('select folio_record_id,field_bindings,record_versions from folio_source_bindings where source_id=$1', [first.body.sourceId])).rows[0]).toEqual({
      folio_record_id: 'product-qa',
      field_bindings: { fields: { productName: { recordId: 'product-qa', fieldName: '产品名称' } }, recordLinks: [] },
      record_versions: { 'product-qa': 4 },
    })
    const independent = await select({ sourceTable: 'products', folioRecordId: 'product-qa-other' }).expect(201)
    expect(independent.body.sourceId).not.toBe(first.body.sourceId)
    expect((await pool.query('select id, box_weight_kg from products where id in ($1,$2)', [first.body.sourceId, independent.body.sourceId])).rows).toEqual(expect.arrayContaining([
      { id: first.body.sourceId, box_weight_kg: 2 },
      { id: independent.body.sourceId, box_weight_kg: 16 },
    ]))
    const registered = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))
    expect(registered).toMatchObject({ fieldBindings: { productName: { recordId: 'product-qa-other', fieldName: '产品名称' } }, recordLinks: [], recordVersions: { 'product-qa-other': 1 } })
  } finally {
    try { await cleanupTestServers() } finally { await pool.end() }
  }
})


it.each(['http://example.invalid', 'http://host.docker.internal.example.invalid', 'http://user:pass@host.docker.internal'])('rejects untrusted cleartext Folio address %s', (baseUrl) => {
  expect(() => createFolioBindingRoutes({ baseUrl } as Parameters<typeof createFolioBindingRoutes>[0])).toThrow('FOLIO_API_BASE_URL')
})

it.each([
  ['version only', 201],
  ['lost receipt', 201],
  ['changed field', 409],
  ['changed configuration', 409],
  ['another user', 403],
  ['older version', 409],
  ['missing fingerprint', 409],
  ['invalid fingerprint', 409],
  ['version changed during registration', 409],
  ['concurrent activation', 409],
] as const)('recovers pending registration safely: %s', async (scenario, expectedStatus) => {
  const pool = await createTestPool(true)
  try {
    const user = (await pool.query<{ id: string; username: string; display_name: string; role: 'admin' }>("select id,username,display_name,role from users where username='admin'")).rows[0]!
    const group = { id: 'retry-group', kind: 'groups', availability: 'available', version: 3, fields: { 集团名称: '隔离重试客户', 往来角色: ['客户'] } }
    const mappings: Array<{ recordId: string; sourceTable: string; sourceRecordId: string }> = []
    const registrationBodies: Array<{ sourceRecordId: string; recordVersions: Record<string, number> }> = []
    let firstRegistration = true
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/catalog')) return new Response(JSON.stringify({ records: [group], mappings }))
      const body = JSON.parse(String(init?.body)); registrationBodies.push(body)
      if (firstRegistration) {
        firstRegistration = false
        if (scenario === 'lost receipt') mappings.push({ recordId: group.id, sourceTable: 'customers', sourceRecordId: body.sourceRecordId })
        return new Response(JSON.stringify({ message: 'synthetic unavailable' }), { status: 503 })
      }
      if (scenario === 'version changed during registration') return new Response(JSON.stringify({ message: '共同资料已变化，请刷新后重试' }), { status: 409 })
      if (scenario === 'concurrent activation') {
        const original = (await pool.query<{ binding_fingerprint: string }>('select binding_fingerprint from folio_source_bindings where source_id=$1', [body.sourceRecordId])).rows[0]!
        const fingerprint = JSON.stringify({ ...JSON.parse(original.binding_fingerprint), recordVersions: { [group.id]: 5 } })
        await pool.query("update folio_source_bindings set status='active', record_versions=$1::jsonb, binding_fingerprint=$2 where source_id=$3", [JSON.stringify({ [group.id]: 5 }), fingerprint, body.sourceRecordId])
      }
      return new Response(JSON.stringify({ registered: true, sourceSystem: 'stoka', sourceTable: 'customers', sourceRecordId: body.sourceRecordId }))
    }))
    let authUserId = 'qa-account'
    const app = express(); app.use(express.json())
    app.use((req, _res, next) => { req.pool = pool; req.currentUser = { id: user.id, username: user.username, displayName: user.display_name, role: user.role }; req.platformAuth = { accountId: authUserId, sessionFingerprint: 'qa-session' }; next() })
    app.use('/api', createFolioBindingRoutes({ token: 'synthetic-only', baseUrl: 'http://127.0.0.1:1', platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: authUserId, username: 'qa', moduleKey: 'folio', isPlatformAdmin: false }) }))
    app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
    const server = await createListeningTestServer(app)
    const body = { sourceTable: 'customers', folioRecordId: group.id, configuration: {} as Record<string, unknown> }
    await request(server).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body).expect(503)
    const readBinding = async () => (await pool.query<{ source_id: string; status: string; record_versions: Record<string, number>; binding_fingerprint: string | null }>('select * from folio_source_bindings where folio_record_id=$1', [group.id])).rows[0]!
    const original = await readBinding()
    expect(original.status).toBe('pending')
    group.version = scenario === 'older version' ? 2 : 4
    if (scenario === 'changed field') group.fields.集团名称 = '变更后的共同字段'
    if (scenario === 'changed configuration') body.configuration = { localSetting: 'changed' }
    if (scenario === 'another user') authUserId = 'other-account'
    if (scenario === 'missing fingerprint' || scenario === 'invalid fingerprint') await pool.query('update folio_source_bindings set binding_fingerprint=$1 where source_id=$2', [scenario === 'missing fingerprint' ? null : '{invalid', original.source_id])
    const retry = await request(server).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body)
    expect(retry.status, JSON.stringify(retry.body)).toBe(expectedStatus)
    const binding = await readBinding()
    expect(binding.source_id).toBe(original.source_id)
    expect((await pool.query('select customer_name from customers where id=$1', [original.source_id])).rows).toEqual([{ customer_name: '隔离重试客户' }])
    expect((await pool.query('select source_id from folio_source_bindings where folio_record_id=$1', [group.id])).rows).toHaveLength(1)
    if (expectedStatus === 201) {
      expect(binding.status).toBe('active')
      expect(binding.record_versions).toEqual({ [group.id]: 4 })
      expect(registrationBodies).toHaveLength(2)
      expect(registrationBodies[1]).toMatchObject({ sourceRecordId: original.source_id, recordVersions: { [group.id]: 4 } })
      await request(server).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body).expect(200)
      expect(registrationBodies).toHaveLength(2)
    } else if (scenario === 'concurrent activation') {
      expect(binding.status).toBe('active')
      expect(binding.record_versions).toEqual({ [group.id]: 5 })
    } else {
      expect(binding.status).toBe('pending')
      expect(binding.record_versions).toEqual({ [group.id]: 3 })
      if (!scenario.includes('fingerprint')) expect(binding.binding_fingerprint).toBe(original.binding_fingerprint)
      expect(registrationBodies).toHaveLength(scenario === 'version changed during registration' ? 2 : 1)
    }
  } finally {
    try { await cleanupTestServers() } finally { await pool.end() }
  }
})

it('denies a scoped planner associating another customer before any catalog or mapping write', async () => {
  const pool = await createTestPool(true)
  try {
    const user = (await pool.query<{ id: string; username: string; display_name: string }>("select id,username,display_name from users where role='planner' limit 1")).rows[0]!
    const customers = (await pool.query<{ id: string; customer_name: string }>('select id,customer_name from customers limit 2')).rows
    expect(customers).toHaveLength(2)
    await pool.query('delete from user_customer_scopes where user_id=$1', [user.id])
    await pool.query('insert into user_customer_scopes(id,user_id,customer_id) values($1,$2,$3)', ['numbering-test-scope', user.id, customers[0]!.id])
    const outside = customers[1]!
    const remote = vi.fn(async (url: string) => Response.json(url.endsWith('/catalog') ? { records: [{ id: 'scope-group', kind: 'groups', version: 1, availability: 'available', fields: { 集团名称: '不应覆盖的集团', 往来角色: ['客户'] } }], mappings: [] } : { registered: true, sourceSystem: 'stoka', sourceTable: 'customers', sourceRecordId: outside.id }))
    vi.stubGlobal('fetch', remote)
    const app = express(); app.use(express.json())
    app.use((req, _res, next) => { req.pool = pool; req.currentUser = { id: user.id, username: user.username, displayName: user.display_name, role: 'planner' }; req.platformAuth = { accountId: 'scope-account', sessionFingerprint: 'scope-session' }; next() })
    app.use('/api', createFolioBindingRoutes({ token: 'scope-service', baseUrl: 'http://host.docker.internal/trada/folio', platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: 'scope-account', username: 'planner', moduleKey: 'folio', isPlatformAdmin: false }) }))
    app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
    const server = await createListeningTestServer(app)
    await request(server).post('/api/folio-existing-bindings').set('Cookie', 'passauth_session=scope-session').send({ sourceTable: 'customers', sourceRecordId: outside.id, folioRecordId: 'scope-group', expectedSource: { customerName: outside.customer_name }, recordVersions: { 'scope-group': 1 } }).expect(403)
    expect(remote).not.toHaveBeenCalled()
    expect((await pool.query('select customer_name from customers where id=$1', [outside.id])).rows[0]?.customer_name).toBe(outside.customer_name)
    expect((await pool.query('select * from folio_source_bindings where source_table=$1 and source_id=$2', ['customers', outside.id])).rows).toHaveLength(0)
  } finally { try { await cleanupTestServers() } finally { await pool.end() } }
})
