import { once } from 'node:events'
import express from 'express'
import request from 'supertest'
import { newDb } from 'pg-mem'
import { afterEach, expect, it, vi } from 'vitest'
import { createFolioBindingRoutes } from './folioBindingRoutes.js'
import { createFolioProjectionRoutes } from './folioProjectionRoutes.js'
import type { RicherActor } from './domain.js'
import type { RicherAuthenticatedRequest } from './auth.js'

afterEach(() => vi.unstubAllGlobals())

it('associates the original group after readback, survives a lost receipt, preserves business code, and denies create-only users', async () => {
  const db = newDb()
  db.public.none(`create table customer_groups(id text primary key,name text not null,code text not null,status text not null);
    insert into customer_groups values('old-group','旧集团称呼','BUS-G-007','active');
    create table folio_source_bindings(id text primary key,source_table text,source_id text,folio_record_id text,field_bindings jsonb,record_versions jsonb,created_by_auth_user_id text,binding_fingerprint text,status text,updated_at timestamptz default now(),unique(source_table,source_id),unique(source_table,folio_record_id));`)
  const pool = new (db.adapters.createPg().Pool)()
  const actor: RicherActor = { authUserId: 'admin', username: 'admin', displayName: '管理员', role: 'admin', isPlatformAdmin: true }
  const app = express(); app.use(express.json())
  app.use((req: RicherAuthenticatedRequest, _res, next) => { req.actor = req.headers['x-test-role'] === 'sales' ? { ...actor, isPlatformAdmin: false, role: 'sales' } : actor; next() })
  const repositoryForTransaction = () => { throw new Error('Old associations must not create or replace business identities') }
  app.use('/api', createFolioBindingRoutes({ token: 'fixture-token', baseUrl: 'http://host.docker.internal/trada/folio', pool, repositoryForTransaction, auth: { platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: 'admin', username: 'admin', moduleKey: 'folio', isPlatformAdmin: true }) } }))
  app.use('/internal/folio', createFolioProjectionRoutes({ token: 'fixture-token', managedSourcesPath: undefined, pool, repositoryForTransaction }))
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening')
  let loseReceipt = true
  const catalog = { records: [{ id: 'folio-group', kind: 'groups', availability: 'available', version: 2, fields: { 集团名称: 'Folio核对后集团', 往来角色: ['客户'] } }], mappings: [] }
  const remote = vi.fn(async (url: string) => {
    if (url.endsWith('/catalog')) return Response.json(catalog)
    const readback = await request(server).get('/internal/folio/projections/customer_groups/old-group').set('x-folio-service-token', 'fixture-token').expect(200)
    expect(readback.body.fields).toEqual({ name: 'Folio核对后集团' })
    expect(readback.body.registeredBinding.status).toBe('pending')
    return loseReceipt ? Response.json({ message: '模拟回执丢失' }, { status: 503 }) : Response.json({ registered: true, sourceSystem: 'richer', sourceTable: 'customer_groups', sourceRecordId: 'old-group' })
  })
  vi.stubGlobal('fetch', remote)
  const body = { sourceTable: 'customer_groups', sourceRecordId: 'old-group', folioRecordId: 'folio-group', recordVersions: { 'folio-group': 2 }, expectedSource: { name: '旧集团称呼' } }
  try {
    await request(server).post('/api/folio-existing-bindings').set('Cookie', 'passauth_session=fixture-admin').set('x-test-role', 'sales').send(body).expect(403)
    expect(remote).not.toHaveBeenCalled()
    await request(server).post('/api/folio-existing-bindings').set('Cookie', 'passauth_session=fixture-admin').send(body).expect(503)
    expect((await pool.query('select * from customer_groups')).rows).toEqual([{ id: 'old-group', name: '旧集团称呼', code: 'BUS-G-007', status: 'active' }])
    loseReceipt = false
    await request(server).post('/api/folio-existing-bindings').set('Cookie', 'passauth_session=fixture-admin').send(body).expect(200)
    await request(server).post('/api/folio-existing-bindings').set('Cookie', 'passauth_session=fixture-admin').send(body).expect(200)
    expect((await pool.query('select * from customer_groups')).rows).toEqual([{ id: 'old-group', name: 'Folio核对后集团', code: 'BUS-G-007', status: 'active' }])
    expect((await pool.query('select status from folio_source_bindings')).rows).toEqual([{ status: 'active' }])
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve())); await pool.end()
  }
})
