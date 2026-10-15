import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import request from 'supertest'
import { cleanupTestServers, createListeningTestServer } from '../../../tests/fixtures/testHttp.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { updateCustomer, updateProduct } = vi.hoisted(() => ({
  updateCustomer: vi.fn(async (_client: unknown, _actor: unknown, sourceId: string, fields: unknown) => ({ id: sourceId, ...fields as object })),
  updateProduct: vi.fn(async () => ({ specification: '10 kg/箱', packageQuantity: '10.000', measureUnit: 'kg', packageUnit: '箱', boxWeightKg: '10.000' })),
}))
vi.mock('./masterDataService.js', () => ({ updateCustomer, updateProduct, updateWarehouse: vi.fn() }))
vi.mock('../calculation/autoCalculation.js', () => ({
  withTransaction: async (pool: unknown, work: (client: unknown) => Promise<unknown>) => work(pool),
}))

import { createFolioProjectionRoutes } from './folioProjectionRoutes.js'

beforeEach(() => updateCustomer.mockClear())
afterEach(cleanupTestServers)

it('rejects other credentials, unknown fields and stale source values before any write', async () => {
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.pool = { query: async (sql: string) => ({ rows: sql.includes('from folio_source_bindings') ? [] : [{ id: 'C-1', customer_name: '合成客户', customer_code: 'C-1' }] }) } as never
    next()
  })
  const directory = mkdtempSync(join(tmpdir(), 'stoka-folio-projection-'))
  try {
    const path = join(directory, 'managed.json')
    writeFileSync(path, JSON.stringify({ customers: { 'C-1': { customerName: 'folio-G-1' } } }))
    app.use('/internal/folio', createFolioProjectionRoutes('folio-test-token', path))
    app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })
    const server = await createListeningTestServer(app)
    const url = '/internal/folio/projections/customers/C-1'
    const payload = { app: 'stoka', folioRecordId: 'folio-G-1', expected: { customerName: '合成客户' }, fields: { customerName: '合成客户新名' }, fieldRecords: { customerName: 'folio-G-1' } }

    await request(server).get(url).expect(401)
    const snapshot = await request(server).get(url).set('x-folio-service-token', 'folio-test-token').expect(200)
    expect(snapshot.body).toEqual({ app: 'stoka', collection: 'customers', sourceId: 'C-1', fields: { customerName: '合成客户' }, recordLinks: [] })
    await request(server).put(url).send(payload).expect(401)
    await request(server).put(url).set('x-trada-internal-token', 'folio-test-token').send(payload).expect(401)
    await request(server).put(url).set('x-folio-service-token', 'folio-test-token').send({ ...payload, fields: { customerCode: 'other' }, expected: { customerCode: 'C-1' } }).expect(400)
    await request(server).put(url).set('x-folio-service-token', 'folio-test-token').send({ ...payload, fieldRecords: { customerName: 'wrong' } }).expect(409)
    await request(server).put(url).set('x-folio-service-token', 'folio-test-token').send({ ...payload, expected: { customerName: '过时名称' } }).expect(409)
    expect(updateCustomer).not.toHaveBeenCalled()
    await request(server).put(url).set('x-folio-service-token', 'folio-test-token').send(payload).expect(200)
    expect(updateCustomer).toHaveBeenCalledWith(expect.anything(), undefined, 'C-1', { customerName: '合成客户新名' }, { service: 'folio', sourceId: 'C-1', fieldRecords: { customerName: 'folio-G-1' } })
  } finally {
    try { await cleanupTestServers() } finally { rmSync(directory, { recursive: true, force: true }) }
  }
})

it('returns registered binding metadata for a pending source only to the Folio service', async () => {
  const app = express()
  app.use((req, _res, next) => {
    req.pool = { query: async (sql: string) => ({ rows: sql.includes('from folio_source_bindings')
      ? [{ status: 'pending', folio_record_id: 'folio-customer', field_bindings: { fields: { customerName: { recordId: 'folio-customer', fieldName: '主体名称' } }, recordLinks: [] } }]
      : [{ id: 'C-1', customer_name: '合成客户' }] }) } as never
    next()
  })
  app.use('/internal/folio', createFolioProjectionRoutes('folio-test-token', undefined))
  const server = await createListeningTestServer(app)
  const url = '/internal/folio/projections/customers/C-1'
  await request(server).get(url).expect(401)
  const snapshot = await request(server).get(url).set('x-folio-service-token', 'folio-test-token').expect(200)
  expect(snapshot.body.registeredBinding).toEqual({ status: 'pending', folioRecordId: 'folio-customer', fieldRecords: { customerName: 'folio-customer' }, fieldNames: { customerName: '主体名称' }, recordLinks: [] })
})
