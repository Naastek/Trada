import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockFeishuBitableClient, MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID, MOCK_PLAN_TABLE_ID } from './feishuBitableMockFixture.js'

afterEach(() => vi.unstubAllEnvs())

describe('local packaging acceptance fixture', () => {
  it('adds an explicitly marked barrel example to both tables only when opted in locally', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('STOKA_FEISHU_BITABLE_MOCK_SCENARIO', 'packaging')
    const client = createMockFeishuBitableClient()
    for (const table of [MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID]) {
      const records = await client.listRecords(MOCK_BITABLE_APP_TOKEN, table)
      expect(records).toHaveLength(2)
      expect(records[1]).toMatchObject({ fields: { 产品: '包装验收示例油（桶装）', 数量: 50, 单位: '桶' } })
      expect(records[1].recordId).toMatch(/^rec-stoka-packaging-/)
    }
  })

  it('leaves the default fixture stable and ignores the opt-in outside development/test', async () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('STOKA_FEISHU_BITABLE_MOCK_SCENARIO', '')
    expect(await createMockFeishuBitableClient().listRecords(MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID)).toHaveLength(1)
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('STOKA_FEISHU_BITABLE_MOCK_SCENARIO', 'packaging')
    expect(await createMockFeishuBitableClient().listRecords(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID)).toHaveLength(1)
  })
})
