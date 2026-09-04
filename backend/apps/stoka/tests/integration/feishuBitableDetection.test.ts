// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp'
import { MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID } from '../../server/modules/feishuBitable/feishuBitableMockFixture'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createListeningTestServer } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'

describe('Feishu product detection route', () => {
  it('is administrator-only and detects pending products without changing stored settings or business records', async () => {
    const pool = await createTestPool(true)
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, feishuBitableRuntime: { mode: 'mock' } }))
    await request(app).post('/api/feishu-bitable/detect-mappings').expect(401)
    const ordinary = request.agent(app)
    await ordinary.post('/api/auth/login').send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    await ordinary.post('/api/feishu-bitable/detect-mappings').expect(403)
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await admin.put('/api/feishu-bitable/settings').send({
      bitableAppToken: MOCK_BITABLE_APP_TOKEN, planTableId: MOCK_PLAN_TABLE_ID,
      mapping: { plans: { product: '产品' }, orders: {} },
    }).expect(200)
    const before = await pool.query('select * from feishu_bitable_settings')
    const result = await admin.post('/api/feishu-bitable/detect-mappings').expect(200)
    expect(result.body.tables.plans.pendingProducts).toEqual([{ sourceValue: '土维艺起酥油', reason: 'unmapped' }])
    expect(result.body.tables.orders.error).toBeTruthy()
    expect((await pool.query('select * from feishu_bitable_settings')).rows).toEqual(before.rows)
    expect((await pool.query('select * from customer_plans')).rows).toHaveLength(0)
    expect((await pool.query('select * from actual_pickups')).rows).toHaveLength(0)
    expect((await pool.query('select * from feishu_bitable_sync_runs')).rows).toHaveLength(0)
  })
})
