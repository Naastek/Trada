// @vitest-environment node
import express from 'express'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import { HttpError } from '../../shared/errors.js'
import type { CurrentUser } from '../../shared/types.js'
import { createFeishuInventoryRoutes } from './feishuInventoryRoutes.js'
import type { FeishuInventoryRuntime } from './feishuInventorySettings.js'

const sourceUrl = 'https://ytbkvvs8wb.feishu.cn/wiki/RqPlwz2BQiqmSakAbo8cnZuNnwg?sheet=1kOJyy'
const sourceRules = {
  totalRowPolicy: 'include',
  sheetProductMappings: { 土维艺: 'SKU-001' },
  ignoredSheetNames: [],
  warehouseMappings: { SHANGHAI: 'WH-001' },
}

const users: Record<string, CurrentUser> = {
  admin: { id: 'USER-ADMIN', username: 'admin', displayName: '管理员', role: 'admin' },
  sales: { id: 'USER-JESSIE', username: 'jessie', displayName: '金洁华', role: 'sales_assistant' },
  inventory: { id: 'USER-AASTAR', username: 'AAstar', displayName: 'AAstar', role: 'upstream_china' },
  shipments: { id: 'USER-KPNSG', username: 'KPNSG', displayName: 'KPNSG', role: 'upstream_singapore' },
}

function runtime(nodeEnv = 'test'): FeishuInventoryRuntime {
  return {
    nodeEnv,
    credentialsRuntime: {
      mode: 'live',
      appId: 'cli_test_inventory',
      appSecret: 'test-secret-inventory',
      openApiBaseUrl: 'https://open.feishu.cn',
    },
    readWorkbook: vi.fn(async () => ({
      spreadsheetToken: 'sheet-token',
      title: '库存与在途',
      sourceUrl,
      revision: 7,
      sheets: [{
        sheetId: 'sheet-yellow',
        title: '土维艺',
        index: 0,
        hidden: false,
        rowCount: 5,
        columnCount: 4,
        values: [
          ['', '仓库', '库存', '在途'],
          ['', '', '', '2026W36'],
          ['', 'SHANGHAI', 12, 3],
          ['库存日期', '2026/9/1'],
          ['船期更新日期', '2026/9/1'],
        ],
      }],
    })),
  }
}

async function testServer(user: CurrentUser | null, connectorRuntime = runtime()) {
  const pool = await createTestPool(true)
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.pool = pool
    if (user) request.currentUser = user
    next()
  })
  app.use('/api', createFeishuInventoryRoutes(connectorRuntime))
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    if (error instanceof HttpError) {
      response.status(error.status).json({ message: error.message, ...(error.details ?? {}) })
      return
    }
    response.status(500).json({ message: error instanceof Error ? error.message : '服务器错误' })
  })
  return { pool, server: await createListeningTestServer(app) }
}

describe('Feishu inventory routes', () => {
  it('keeps per-warehouse mapping reads and writes behind the existing source-management permissions', async () => {
    const anonymous = await testServer(null)
    const sales = await testServer(users.sales)
    for (const source of ['inventory', 'plans', 'orders']) {
      const path = `/api/warehouses/WH-001/feishu-mappings/${source}`
      await request(anonymous.server).get(path).expect(401)
      await request(anonymous.server).put(path).send({}).expect(401)
      await request(sales.server).get(path).expect(403)
      await request(sales.server).put(path).send({}).expect(403)
    }
  })

  it('lets settings readers view status while keeping preview and confirm behind both write permissions', async () => {
    const anonymous = await testServer(null)
    await request(anonymous.server).get('/api/feishu-inventory/settings').expect(401)

    const inventoryOnly = await testServer(users.inventory)
    await request(inventoryOnly.server).get('/api/feishu-inventory/settings').expect(200)
    await request(inventoryOnly.server).post('/api/feishu-inventory/preview').send({}).expect(403)
    await request(inventoryOnly.server).post('/api/feishu-inventory/confirm').send({}).expect(403)
    await request(inventoryOnly.server).post('/api/feishu-inventory/inspect').send({ sourceUrl }).expect(403)
    await request(inventoryOnly.server).put('/api/feishu-inventory/connection').send({ sourceUrl, expectedRevision: null }).expect(403)
    await request(inventoryOnly.server).put('/api/feishu-inventory/settings').send({}).expect(403)

    const shipmentOnly = await testServer(users.shipments)
    await request(shipmentOnly.server).get('/api/feishu-inventory/settings').expect(200)

    const jointWriter = await testServer(users.sales)
    await jointWriter.pool.query(
      `insert into user_permission_overrides (id, user_id, permission_key, effect)
       values ('OVERRIDE-FEISHU-SETTINGS-READ', 'USER-JESSIE', 'system.settings.read', 'deny')`,
    )
    const settings = await request(jointWriter.server).get('/api/feishu-inventory/settings').expect(200)
    expect(settings.body).toMatchObject({ configured: false, credentialsConfigured: true })
  })

  it('requires system parameter management in addition to both write permissions for inspect and settings changes', async () => {
    const jointWriter = await testServer(users.sales)
    await request(jointWriter.server)
      .post('/api/feishu-inventory/inspect')
      .send({ sourceUrl })
      .expect(403)
    await request(jointWriter.server)
      .put('/api/feishu-inventory/connection')
      .send({ sourceUrl, expectedRevision: null })
      .expect(403)
    await request(jointWriter.server)
      .put('/api/feishu-inventory/settings')
      .send({ sourceUrl, rules: sourceRules, expectedRevision: null })
      .expect(403)

    const administrator = await testServer(users.admin)
    const inspection = await request(administrator.server)
      .post('/api/feishu-inventory/inspect')
      .send({ sourceUrl, totalRowPolicy: 'include' })
      .expect(200)
    expect(inspection.body).toMatchObject({
      sourceUrl,
      documentTitle: '库存与在途',
      revision: 7,
      sheets: [expect.objectContaining({ sheetId: 'sheet-yellow', sheetName: '土维艺' })],
    })

    const saved = await request(administrator.server)
      .put('/api/feishu-inventory/settings')
      .send({ sourceUrl, rules: sourceRules, expectedRevision: null })
      .expect(200)
    expect(saved.body).toMatchObject({ configured: true, sourceUrl, rules: sourceRules })
    expect(saved.body).not.toHaveProperty('templateId')
    expect(saved.body).not.toHaveProperty('template')
    expect(saved.text).not.toContain('test-secret-inventory')
    expect(saved.text).not.toContain('cli_test_inventory')

    await request(administrator.server)
      .put('/api/feishu-inventory/settings')
      .send({ sourceUrl, rules: sourceRules, expectedRevision: null })
      .expect(409)

    const invalidPolicy = await request(administrator.server)
      .post('/api/feishu-inventory/inspect')
      .send({ sourceUrl, totalRowPolicy: 'sometimes' })
      .expect(400)
    expect(invalidPolicy.body.message).toContain('ignore 或 include')
  })

  it('persists a reusable source link before mappings and rejects stale connection updates', async () => {
    const administrator = await testServer(users.admin)

    const saved = await request(administrator.server)
      .put('/api/feishu-inventory/connection')
      .send({ sourceUrl: `${sourceUrl}&ignored=yes#ignored`, expectedRevision: null })
      .expect(200)
    expect(saved.body).toMatchObject({
      configured: false,
      sourceUrl,
      rules: null,
      revision: expect.any(String),
    })

    await request(administrator.server)
      .put('/api/feishu-inventory/connection')
      .send({ sourceUrl, expectedRevision: null })
      .expect(409)

    const reloaded = await request(administrator.server)
      .get('/api/feishu-inventory/settings')
      .expect(200)
    expect(reloaded.body).toMatchObject({ sourceUrl, revision: saved.body.revision, configured: false })
  })

  it('rejects injected workbook readers outside test and development', async () => {
    const administrator = await testServer(users.admin, runtime('staging'))
    const response = await request(administrator.server)
      .post('/api/feishu-inventory/inspect')
      .send({ sourceUrl })
      .expect(500)
    expect(response.body.message).toContain('禁止使用模拟')
  })
})
