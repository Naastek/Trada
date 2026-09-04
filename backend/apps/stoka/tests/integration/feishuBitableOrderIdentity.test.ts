// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp'
import { listOrderCoverageOrders } from '../../server/modules/actualPickup/actualPickupService'
import {
  createMockFeishuBitableClient,
  MOCK_BITABLE_APP_TOKEN,
  MOCK_FIELD_MAPPING,
  MOCK_ORDER_RECORD_ID,
  MOCK_ORDER_TABLE_ID,
} from '../../server/modules/feishuBitable/feishuBitableMockFixture'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createListeningTestServer } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'

describe('Feishu order record identity', () => {
  it('keeps identical same-day orders separate, updates by ID and removes only the missing source ID', async () => {
    const base = createMockFeishuBitableClient()
    const original = (await base.listRecords(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID))[0]
    const secondId = `${MOCK_ORDER_RECORD_ID}-second`
    let records = [original, { ...original, recordId: secondId }]
    const pool = await createTestPool(true)
    const app = await createListeningTestServer(createApp({
      pool, useMemorySession: true,
      feishuBitableRuntime: { mode: 'mock', client: {
        ...base,
        async listRecords(_token, tableId) {
          expect(tableId).toBe(MOCK_ORDER_TABLE_ID)
          return records
        },
      } },
    }))
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await agent.put('/api/feishu-bitable/settings').send({
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      orderTableId: MOCK_ORDER_TABLE_ID, mapping: MOCK_FIELD_MAPPING,
    }).expect(200)
    const sync = async (count: number, removed = 0) => {
      const result = await agent.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200)
      expect(result.body.summary).toMatchObject({ ordersRead: count, ordersUpserted: count, ordersRemoved: removed, mappingIssues: [] })
      expect(result.body.status.lastSyncStatus).toBe('success')
      expect(result.body.status.lastSyncError).toBeNull()
    }
    const saved = () => pool.query<{ id: string; feishu_record_id: string; box_qty: number; status: string }>(
      'select id, feishu_record_id, box_qty, status from actual_pickups order by feishu_record_id',
    )
    const assertCoverage = async (count: number, total: number) => {
      const inputs = await listOrderCoverageOrders(pool, { today: '2026-09-01' })
      expect(inputs).toHaveLength(count)
      expect(new Set(inputs.map(row => row.id)).size).toBe(count)
      expect(inputs.reduce((sum, row) => sum + row.quantityTon, 0)).toBeCloseTo(total, 3)
      const listed = await agent.get('/api/customer-orders').expect(200)
      expect(listed.body.rows).toHaveLength(count)
    }

    await sync(2)
    const created = (await saved()).rows
    expect(created).toHaveLength(2)
    expect(new Set(created.map(row => row.id)).size).toBe(2)
    await assertCoverage(2, 3.2)
    await sync(2)
    expect((await saved()).rows).toEqual(created)

    records = [original, { ...original, recordId: secondId, fields: { ...original.fields, [MOCK_FIELD_MAPPING.orders.quantity]: 200 } }]
    await sync(2)
    expect((await saved()).rows).toEqual(created.map(row => ({ ...row, box_qty: row.feishu_record_id === secondId ? 200 : 100 })))
    await assertCoverage(2, 4.8)

    records = [records[1]]
    await sync(1, 1)
    const remaining = (await saved()).rows
    expect(remaining.find(row => row.feishu_record_id === MOCK_ORDER_RECORD_ID)?.status).toBe('deleted')
    expect(remaining.find(row => row.feishu_record_id === secondId)).toMatchObject({ status: 'posted', box_qty: 200 })
    await assertCoverage(1, 3.2)
    await sync(1)
    expect((await saved()).rows).toEqual(remaining)
  })
})
