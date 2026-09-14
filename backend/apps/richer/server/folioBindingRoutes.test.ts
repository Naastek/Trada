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


it.each(['http://example.invalid', 'http://host.docker.internal.example.invalid', 'http://user:pass@host.docker.internal'])('rejects untrusted cleartext Folio address %s', (baseUrl) => {
  expect(() => createFolioBindingRoutes({ baseUrl } as Parameters<typeof createFolioBindingRoutes>[0])).toThrow('FOLIO_API_BASE_URL')
})
