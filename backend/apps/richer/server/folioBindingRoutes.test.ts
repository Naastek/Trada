import express from 'express'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import type { PoolClient } from 'pg'

import { MemoryRicherBusinessRepository } from './businessRepository.js'
import { createFolioBindingRoutes } from './folioBindingRoutes.js'
import type { RicherAuthenticatedRequest } from './auth.js'
import type { RicherActor } from './domain.js'

const actor: RicherActor = { authUserId: 'qa-account', username: 'qa', displayName: 'QA', role: 'admin', isPlatformAdmin: false }

afterEach(() => vi.unstubAllGlobals())

it('activates one stable local source only after an exact Folio receipt and replays it without another create', async () => {
  const repository = new MemoryRicherBusinessRepository()
  let sourceId = ''
  let status: 'pending' | 'active' | undefined
  let fingerprint = ''
  const client = {
    query: async (sql: string, args?: unknown[]) => {
      if (sql.startsWith('select source_id')) return { rows: sourceId ? [{ source_id: sourceId, status, created_by_auth_user_id: actor.authUserId, binding_fingerprint: fingerprint }] : [] }
      if (sql.startsWith('insert into folio_source_bindings')) { sourceId = String(args?.[2]); fingerprint = String(args?.[7]); status = 'pending'; return { rows: [] } }
      if (sql.startsWith('update folio_source_bindings')) { status = 'active'; return { rows: [{ source_id: sourceId }] } }
      return { rows: [] }
    }, release: () => undefined,
  } as unknown as PoolClient
  const catalog = { records: [{ id: 'group-1', kind: 'groups', availability: 'available', version: 3, fields: { 集团名称: '合成客户集团', 往来角色: ['客户'] } }], mappings: [] }
  const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/catalog') ? catalog : { registered: true, sourceSystem: 'richer', sourceTable: 'customer_groups', sourceRecordId: sourceId }), { status: 200, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)
  const app = express(); app.use(express.json())
  app.use((req: RicherAuthenticatedRequest, _res, next) => { req.actor = actor; next() })
  app.use('/api', createFolioBindingRoutes({ token: 'folio-token', baseUrl: 'http://host.docker.internal/trada/folio', pool: { connect: async () => client }, repositoryForTransaction: () => repository, auth: { platformAuthMode: 'required', verifyPlatformAccess: async () => ({ accountId: actor.authUserId, username: actor.username, moduleKey: 'folio', isPlatformAdmin: false }) } }))
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
  const body = { sourceTable: 'customer_groups', folioRecordId: 'group-1', configuration: {} }

  const first = await request(app).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body).expect(201)
  expect(first.body).toMatchObject({ sourceTable: 'customer_groups', sourceId, status: 'active', registration: { registered: true } })
  await request(app).post('/api/folio-bindings').set('Cookie', 'passauth_session=qa').send(body).expect(200)
  expect(await repository.listCustomerGroups(actor)).toHaveLength(1)
  expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://host.docker.internal/trada/folio/internal/consumers/richer/catalog')
})

it('replays an active party binding for another authorized user without applying that user’s new business configuration', async () => {
  const firstActor: RicherActor = { ...actor, authUserId: 'operator-a', username: 'operator-a' }
  const secondActor: RicherActor = { ...actor, authUserId: 'operator-b', username: 'operator-b' }
  const existing = {
    source_id: 'party-stable-1',
    status: 'active',
    created_by_auth_user_id: firstActor.authUserId,
    binding_fingerprint: 'original-supplier-configuration',
  }
  const query = vi.fn(async (sql: string) => {
    if (sql.startsWith('select source_id')) return { rows: [existing] }
    if (sql === 'begin' || sql === 'commit' || sql === 'rollback' || sql.startsWith('set local')) return { rows: [] }
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const client = { query, release: () => undefined } as unknown as PoolClient
  const catalog = {
    records: [{ id: 'folio-party-1', kind: 'entities', availability: 'available', version: 3, fields: { 全名: '合成往来单位', 主体用途: ['往来主体'] } }],
    mappings: [],
  }
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } })))
  const app = express(); app.use(express.json())
  app.use((req: RicherAuthenticatedRequest, _res, next) => {
    req.actor = req.headers.cookie?.includes('operator-b') ? secondActor : firstActor
    next()
  })
  app.use('/api', createFolioBindingRoutes({
    token: 'folio-token', baseUrl: 'http://host.docker.internal/trada/folio', pool: { connect: async () => client },
    repositoryForTransaction: () => new MemoryRicherBusinessRepository(),
    auth: {
      platformAuthMode: 'required',
      verifyPlatformAccess: async ({ sessionToken }) => ({ accountId: String(sessionToken), username: String(sessionToken), moduleKey: 'folio', isPlatformAdmin: false }),
    },
  }))
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })

  const first = await request(app).post('/api/folio-bindings').set('Cookie', 'passauth_session=operator-a').send({ sourceTable: 'parties', folioRecordId: 'folio-party-1', configuration: { roles: ['supplier'] } }).expect(200)
  const second = await request(app).post('/api/folio-bindings').set('Cookie', 'passauth_session=operator-b').send({ sourceTable: 'parties', folioRecordId: 'folio-party-1', configuration: { roles: ['carrier'] } }).expect(200)

  expect(first.body).toMatchObject({ sourceId: existing.source_id, status: 'active', registration: { replayed: true } })
  expect(second.body).toMatchObject({ sourceId: existing.source_id, status: 'active', registration: { replayed: true } })
  expect(query.mock.calls.some(([sql]) => String(sql).startsWith('insert into folio_source_bindings'))).toBe(false)
})


it.each(['http://example.invalid', 'http://host.docker.internal.example.invalid', 'http://user:pass@host.docker.internal'])('rejects untrusted cleartext Folio address %s', (baseUrl) => {
  expect(() => createFolioBindingRoutes({ baseUrl } as Parameters<typeof createFolioBindingRoutes>[0])).toThrow('FOLIO_API_BASE_URL')
})
