// @vitest-environment node
import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql.js'
import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import { createDynamicInventoryRoutes } from './dynamicInventoryRoutes.js'

async function createTestApp(role: 'planner' | 'dashboard_viewer' | 'upstream_china' = 'planner') {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  const app = express()
  app.use(express.json())
  app.use((req, _response, next) => {
    req.pool = pool
    req.currentUser = { id: 'USER-1', username: 'test', displayName: '测试', role }
    next()
  })
  app.use('/api', createDynamicInventoryRoutes())
  const server = await createListeningTestServer(app)
  return { server }
}

describe('dynamic inventory routes', () => {
  it('requires both inventory and SKU-timeline read permissions', async () => {
    const dashboard = await createTestApp('dashboard_viewer')
    await request(dashboard.server).get('/api/inspection/dynamic-inventory?productId=PROD-1').expect(403)

    const inventoryOnly = await createTestApp('upstream_china')
    await request(inventoryOnly.server).get('/api/inspection/dynamic-inventory?productId=PROD-1').expect(403)
  })

  it('rejects client-controlled observation dates and unsupported query keys', async () => {
    const { server } = await createTestApp()
    await request(server)
      .get('/api/inspection/dynamic-inventory?productId=PROD-1&today=2026-06-15')
      .expect(400)
    await request(server)
      .get('/api/inspection/dynamic-inventory?productId=PROD-1&days=31')
      .expect(400)
  })

  it('accepts only the documented bounded query contract', async () => {
    const { server } = await createTestApp()
    const response = await request(server)
      .get('/api/inspection/dynamic-inventory')
      .query({ productId: 'PROD-1', days: '30', planModel: 'daily_linear' })
      .expect(400)
    expect(response.text).toContain('产品不存在或已停用')
  })
})
