// @vitest-environment node
import express from 'express'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import { createInventoryRoutes } from './inventoryRoutes.js'
import { createShipmentRoutes } from '../shipment/shipmentRoutes.js'

describe('Feishu-only stock and transit routes', () => {
  it('rejects every legacy writer/import/template before parsing files or touching the database', async () => {
    const query = vi.fn(async (sql: string) => {
      if (/^select[\s\S]*from user_permission_overrides/i.test(sql.trim())) return { rows: [], rowCount: 0 }
      throw new Error(`retired endpoint touched business database: ${sql}`)
    })
    const app = express()
    app.use(express.json())
    app.use((req, _res, next) => {
      req.pool = { query }
      req.currentUser = { id: 'test-admin', username: 'test-admin', displayName: 'test', role: 'admin' }
      next()
    })
    app.use('/api', createInventoryRoutes(), createShipmentRoutes())
    const server = await createListeningTestServer(app)
    const paths = [
      '/inventories', '/inventories/align', '/inventories/bulk-align', '/inventories/bulk-effective-date', '/inventories/bulk-delete',
      '/inventories/import/inspect', '/inventories/import/preview', '/inventories/import/confirm',
      '/inventory-transit/import/preview', '/inventory-transit/import/confirm',
      '/inventory-import-templates', '/inventory-import-templates/old/default',
      '/shipments', '/shipments/import/preview', '/shipments/import/confirm', '/shipments/old/enter-inventory',
    ]
    for (const path of paths) {
      const response = await request(server).post(`/api${path}`).send({ updateSource: 'feishu_sheets', onHandQtyTon: 999 })
      expect(response.status, path).toBe(410)
      expect(response.body.code, path).toBe('FEISHU_SOURCE_ONLY')
    }
    for (const path of ['/inventories/old', '/shipments/old', '/inventory-import-templates/old']) {
      expect((await request(server).patch(`/api${path}`).send({})).status, path).toBe(410)
      expect((await request(server).delete(`/api${path}`)).status, path).toBe(410)
    }
    for (const path of ['/shipments/legacy', '/shipments/import/templates', '/inventory-transit/import/templates', '/inventory-import-templates']) {
      expect((await request(server).get(`/api${path}`)).status, path).toBe(410)
    }
    expect(query.mock.calls.length).toBeGreaterThan(0)
    expect(query.mock.calls.every(([sql]) => /^select[\s\S]*from user_permission_overrides/i.test(sql.trim()))).toBe(true)
  })
})
