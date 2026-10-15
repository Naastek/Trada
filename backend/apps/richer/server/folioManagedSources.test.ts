import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { afterEach as afterHttpTest } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import request from 'supertest'
import type { PoolClient } from 'pg'
import { it } from 'vitest'

import { MemoryRicherBusinessRepository } from './businessRepository.js'
import type { RicherActor } from './domain.js'
import { createFolioManagedSourceGuard } from './folioManagedSources.js'
import type { RicherAuthenticatedRequest } from './auth.js'

const httpServers = createTestServerRegistry()
afterHttpTest(() => httpServers.closeAll())

const actor: RicherActor = { authUserId: 'fixture-admin', username: 'fixture', displayName: '合成管理员', role: 'admin', isPlatformAdmin: false }

it('guards kebab-case managed routes while preserving local party relationships and unknown records', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'richer-folio-'))
  try {
    const repository = new MemoryRicherBusinessRepository()
    const party = await repository.createParty({ name: '合成供应商', roles: ['supplier'], contactName: '原联系人' }, actor)
    const group = await repository.createCustomerGroup({ name: '合成集团' }, actor)
    const path = join(directory, 'managed.json')
    writeFileSync(path, JSON.stringify({ parties: { [party.id]: { name: 'folio-party-1' } }, customer_groups: { [group.id]: { name: 'folio-group-1' } } }))
    const client = {
      query: async (sql: string) => {
        if (sql.startsWith('select * from parties')) return { rows: [{ id: party.id, name: '合成供应商', tax_id: null }] }
        if (sql.startsWith('select * from customer_groups')) return { rows: [{ id: group.id, name: '合成集团' }] }
        return { rows: [] }
      },
      release: () => undefined,
    } as unknown as PoolClient
    const app = express()
    app.use(express.json())
    app.use((req: RicherAuthenticatedRequest, _res, next) => { req.actor = actor; next() })
    app.use('/api/:collection/:sourceId', createFolioManagedSourceGuard({ path, pool: { connect: async () => client }, repositoryForTransaction: () => repository }))
    app.patch('/api/:collection/:sourceId', (_req, res) => res.json({ passthrough: true }))
    app.patch('/api/:collection/:sourceId/business-settings', (_req, res) => res.json({ businessSettings: true }))
    app.delete('/api/:collection/:sourceId', (_req, res) => res.status(204).end())
    app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
    const partyBody = { name: '合成供应商', taxId: null, roles: ['supplier'], contactName: '新联系人', status: 'active' }
    await request(await httpServers.listen(app)).patch(`/api/parties/${party.id}`).send({ ...partyBody, name: '另一供应商' }).expect(409)
    await request(await httpServers.listen(app)).patch(`/api/customer-groups/${group.id}`).send({ name: '另一集团', status: 'active' }).expect(409)
    await request(await httpServers.listen(app)).delete(`/api/customer-groups/${group.id}`).expect(409)
    await request(await httpServers.listen(app)).patch(`/api/parties/${party.id}`).send(partyBody).expect(409)
    await request(await httpServers.listen(app)).patch(`/api/parties/${party.id}/business-settings`).send({ roles: ['supplier'], contactName: '新联系人', status: 'active' }).expect(200, { businessSettings: true })
    await request(await httpServers.listen(app)).patch('/api/parties/unknown').send({ name: '未知' }).expect(200)
  } finally {
    try { await httpServers.closeAll() } finally { rmSync(directory, { recursive: true, force: true }) }
  }
})

it('retains an omitted bound product specification during a local category edit', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'richer-folio-product-'))
  try {
    const repository = new MemoryRicherBusinessRepository()
    const first = await repository.createCategory('QA原品类', actor)
    const second = await repository.createCategory('QA新品类', actor)
    const product = await repository.createProduct({ name: 'QA产品', categoryId: first.id, specification: '16kg/箱' }, actor)
    const path = join(directory, 'managed.json')
    writeFileSync(path, JSON.stringify({ products: { [product.id]: { name: 'folio-product-1', specification: 'folio-sku-1' } } }))
    const client = {
      query: async (sql: string) => sql.startsWith('select * from products')
        ? { rows: [{ id: product.id, name: 'QA产品', specification: '16kg/箱' }] }
        : { rows: [] },
      release: () => undefined,
    } as unknown as PoolClient
    const app = express()
    app.use(express.json())
    app.use((req: RicherAuthenticatedRequest, _res, next) => { req.actor = actor; next() })
    app.use('/api/:collection/:sourceId', createFolioManagedSourceGuard({ path, pool: { connect: async () => client }, repositoryForTransaction: () => repository }))
    app.patch('/api/:collection/:sourceId', (_req, res) => res.json({ passthrough: true }))
    app.patch('/api/:collection/:sourceId/business-settings', (_req, res) => res.json({ businessSettings: true }))
    app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
    await request(await httpServers.listen(app)).patch(`/api/products/${product.id}`).send({ name: 'QA产品', categoryId: second.id, status: 'active' }).expect(409)
    await request(await httpServers.listen(app)).patch(`/api/products/${product.id}/business-settings`).send({ categoryId: second.id, status: 'active' }).expect(200, { businessSettings: true })
  } finally {
    try { await httpServers.closeAll() } finally { rmSync(directory, { recursive: true, force: true }) }
  }
})

it('protects dynamically bound pending sources before Folio registration completes', async () => {
  const client = {
    query: async (sql: string) => sql.includes('from folio_source_bindings')
      ? { rows: [{ status: 'pending', field_bindings: { fields: { name: { recordId: 'folio-entity-1', fieldName: '全名' } } } }] }
      : { rows: [] },
    release: () => undefined,
  } as unknown as PoolClient
  const app = express()
  app.use(express.json())
  app.use((req: RicherAuthenticatedRequest, _res, next) => { req.actor = actor; next() })
  app.use('/api/:collection/:sourceId', createFolioManagedSourceGuard({ path: undefined, pool: { connect: async () => client }, repositoryForTransaction: () => new MemoryRicherBusinessRepository() }))
  app.patch('/api/:collection/:sourceId', (_req, res) => res.json({ passthrough: true }))
  app.delete('/api/:collection/:sourceId', (_req, res) => res.status(204).end())
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })

  await request(await httpServers.listen(app)).patch('/api/parties/P-pending').send({ name: '不应修改' }).expect(409)
  await request(await httpServers.listen(app)).delete('/api/parties/P-pending').expect(409)
})
