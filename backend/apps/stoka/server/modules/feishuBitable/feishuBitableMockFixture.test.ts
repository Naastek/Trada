import { describe, expect, it } from 'vitest'
import { createMockFeishuBitableClient, MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID, MOCK_PLAN_TABLE_ID } from './feishuBitableMockFixture.js'

describe('local box-count acceptance fixture', () => {
  it('contains one box-count record for each table', async () => {
    const client = createMockFeishuBitableClient()
    for (const table of [MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID]) {
      const records = await client.listRecords(MOCK_BITABLE_APP_TOKEN, table)
      expect(records).toHaveLength(1)
      expect(records[0]?.fields).toMatchObject({ 产品: '土维艺起酥油', '数量（箱）': expect.any(Number) })
    }
  })
})
