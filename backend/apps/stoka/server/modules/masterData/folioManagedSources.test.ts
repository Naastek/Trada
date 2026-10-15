import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import request from 'supertest'
import { cleanupTestServers, createListeningTestServer } from '../../../tests/fixtures/testHttp.js'
import { afterEach, expect, it } from 'vitest'

import { createFolioManagedSourceGuard } from './folioManagedSources.js'

afterEach(cleanupTestServers)

it('blocks managed shared changes and deletion but passes local edits and unknown IDs', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'stoka-folio-'))
  try {
    const path = join(directory, 'managed.json')
    writeFileSync(path, JSON.stringify({ products: { 'P-1': { productName: 'folio-product-1' } }, warehouses: { 'W-1': { warehouseName: 'folio-warehouse-1' } } }))
    const app = express()
    app.use(express.json())
    app.use((req, _res, next) => {
      req.currentUser = req.get('x-test-actor') === 'none' ? undefined : { id: 'fixture', username: 'fixture', displayName: '合成用户', role: req.get('x-test-actor') === 'viewer' ? 'dashboard_viewer' : 'admin' }
      req.pool = { query: async (sql: string) => ({ rows: sql.includes('user_permission_overrides') ? [] : [{ product_name: '合成产品', product_family: '系列', specification: '10 kg/箱', package_unit: '箱', package_quantity: '10.000', measure_unit: 'kg', box_weight_kg: '10.000', warehouse_name: '仓库', region: '华东' }] }) } as never
      next()
    })
    app.use('/api/:collection/:sourceId', createFolioManagedSourceGuard(path))
    app.patch('/api/:collection/:sourceId', (req, res) => res.json(req.body))
    app.delete('/api/:collection/:sourceId', (_req, res) => res.status(204).end())
    app.use((error: { status?: number }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).end() })
    const server = await createListeningTestServer(app)
    await request(server).patch('/api/products/P-1').set('x-test-actor', 'none').send({ productName: '修改名称' }).expect(401)
    await request(server).patch('/api/products/P-1').set('x-test-actor', 'viewer').send({ productName: '修改名称' }).expect(403)
    await request(server).patch('/api/products/P-1').send({ productName: '修改名称' }).expect(409)
    await request(server).patch('/api/products/P-1').send({ packageQuantity: 12, productFamily: '本地系列' }).expect(200)
    await request(server).patch('/api/warehouses/W-1').send({ region: '华南' }).expect(200)
    await request(server).patch('/api/warehouses/W-1').send({ warehouseName: '新仓库' }).expect(409)
    await request(server).delete('/api/products/P-1').expect(409)
    const local = await request(server).patch('/api/products/P-1').send({ productName: '合成产品', shelfLifeDays: 30 }).expect(200)
    expect(local.body).toEqual({ shelfLifeDays: 30 })
    await request(server).patch('/api/products/P-2').send({ productName: '修改名称' }).expect(200)
  } finally {
    try { await cleanupTestServers() } finally { rmSync(directory, { recursive: true, force: true }) }
  }
})

it('protects a dynamically bound pending source before Folio registration completes', async () => {
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.currentUser = { id: 'fixture', username: 'fixture', displayName: '合成用户', role: 'admin' }
    req.pool = {
      query: async (sql: string) => {
        if (sql.includes('from folio_source_bindings')) return { rows: [{ status: 'pending', field_bindings: { fields: { productName: { recordId: 'folio-product-1', fieldName: '产品名称' } } } }] }
        if (sql.includes('user_permission_overrides')) return { rows: [] }
        return { rows: [] }
      },
    } as never
    next()
  })
  app.use('/api/:collection/:sourceId', createFolioManagedSourceGuard(undefined))
  app.patch('/api/:collection/:sourceId', (_req, res) => res.json({ passthrough: true }))
  app.delete('/api/:collection/:sourceId', (_req, res) => res.status(204).end())
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => { void next; res.status(error.status ?? 500).json({ message: error.message }) })

  const server = await createListeningTestServer(app)
  await request(server).patch('/api/products/P-pending').send({ productName: '不应修改' }).expect(409)
  await request(server).delete('/api/products/P-pending').expect(409)
})
