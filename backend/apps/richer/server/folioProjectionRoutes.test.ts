import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { afterEach as afterHttpTest } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import request from 'supertest'
import type { PoolClient } from 'pg'
import { expect, it } from 'vitest'

import { MemoryRicherBusinessRepository } from './businessRepository.js'
import type { RicherActor } from './domain.js'
import { createFolioProjectionRoutes } from './folioProjectionRoutes.js'

const httpServers = createTestServerRegistry()
afterHttpTest(() => httpServers.closeAll())

const actor: RicherActor = { authUserId: 'fixture-admin', username: 'fixture', displayName: '合成管理员', role: 'admin', isPlatformAdmin: false }

it('projects only shared party fields and preserves Richer roles and contacts', async () => {
  const repository = new MemoryRicherBusinessRepository()
  const party = await repository.createParty({ name: '合成供应商', roles: ['supplier'], contactName: '合成联系人', contactPhone: '000' }, actor)
  const commands: string[] = []
  const client = {
    query: async (sql: string) => {
      commands.push(sql)
      if (sql.startsWith('select * from parties')) {
        const current = (await repository.listParties(actor)).find((item) => item.id === party.id)
        return { rows: current ? [{ id: current.id, name: current.name, tax_id: current.taxId }] : [] }
      }
      return { rows: [] }
    },
    release: () => undefined,
  } as unknown as PoolClient
  const directory = mkdtempSync(join(tmpdir(), 'richer-folio-projection-'))
  const path = join(directory, 'managed.json')
  writeFileSync(path, JSON.stringify({ parties: { [party.id]: { name: 'folio-entity-1' } } }))
  const app = express()
  app.use(express.json())
  app.use('/internal/folio', createFolioProjectionRoutes({ token: 'folio-test-token', managedSourcesPath: path, pool: { connect: async () => client } as never, repositoryForTransaction: () => repository }))
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
  const url = `/internal/folio/projections/parties/${party.id}`
  const payload = { app: 'richer', folioRecordId: 'folio-entity-1', expected: { name: '合成供应商' }, fields: { name: '合成供应商新名' }, fieldRecords: { name: 'folio-entity-1' } }

  await request(await httpServers.listen(app)).get(url).expect(401)
  const snapshot = await request(await httpServers.listen(app)).get(url).set('x-folio-service-token', 'folio-test-token').expect(200)
  expect(snapshot.body).toEqual({ app: 'richer', collection: 'parties', sourceId: party.id, fields: { name: '合成供应商', taxId: null }, recordLinks: [] })
  await request(await httpServers.listen(app)).put(url).send(payload).expect(401)
  await request(await httpServers.listen(app)).put(url).set('x-trada-internal-token', 'folio-test-token').send(payload).expect(401)
  await request(await httpServers.listen(app)).put(url).set('x-folio-service-token', 'folio-test-token').send({ ...payload, fields: { roles: [] }, expected: { roles: [] } }).expect(400)
  await request(await httpServers.listen(app)).put(url).set('x-folio-service-token', 'folio-test-token').send({ ...payload, fieldRecords: { name: 'wrong' } }).expect(409)
  await request(await httpServers.listen(app)).put(url).set('x-folio-service-token', 'folio-test-token').send({ ...payload, expected: { name: '过时名称' } }).expect(409)
  await request(await httpServers.listen(app)).put(url).set('x-folio-service-token', 'folio-test-token').send(payload).expect(200)
  expect((await repository.listParties(actor)).find((item) => item.id === party.id)).toMatchObject({
    name: '合成供应商新名', roles: ['supplier'], contactName: '合成联系人', contactPhone: '000',
  })
  expect(commands).toContain('commit')
  expect(commands.some((command) => command.includes('insert into audit_events'))).toBe(true)
  await request(await httpServers.listen(app)).put(url).set('x-folio-service-token', 'folio-test-token').send(payload).expect(409)
  expect(commands).toContain('rollback')
  rmSync(directory, { recursive: true, force: true })
})

it('returns registered binding metadata for a pending source only to the Folio service', async () => {
  const client = { query: async (sql: string) => ({ rows: sql.includes('from folio_source_bindings')
    ? [{ status: 'pending', folio_record_id: 'folio-party', field_bindings: { fields: { name: { recordId: 'folio-party', fieldName: '主体名称' } }, recordLinks: [] } }]
    : [{ id: 'P-1', name: '合成主体', tax_id: null }] }), release: () => undefined } as unknown as PoolClient
  const app = express()
  app.use('/internal/folio', createFolioProjectionRoutes({ token: 'folio-test-token', managedSourcesPath: undefined, pool: { connect: async () => client } as never, repositoryForTransaction: () => new MemoryRicherBusinessRepository() }))
  const url = '/internal/folio/projections/parties/P-1'
  await request(await httpServers.listen(app)).get(url).expect(401)
  const snapshot = await request(await httpServers.listen(app)).get(url).set('x-folio-service-token', 'folio-test-token').expect(200)
  expect(snapshot.body.registeredBinding).toEqual({ status: 'pending', folioRecordId: 'folio-party', fieldRecords: { name: 'folio-party' }, fieldNames: { name: '主体名称' }, recordLinks: [] })
})
