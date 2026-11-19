// @vitest-environment node
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../../server/createApp'
import { createLiveFeishuBitableClient, type FeishuBitableClient } from '../../server/modules/feishuBitable/feishuBitableClient'
import {
  MOCK_BITABLE_APP_TOKEN,
  MOCK_FIELD_MAPPING,
  MOCK_ORDER_TABLE_ID,
  MOCK_PLAN_TABLE_ID,
  createMockFeishuBitableClient,
} from '../../server/modules/feishuBitable/feishuBitableMockFixture'
import { probeFeishuBitable } from '../../server/modules/feishuBitable/feishuBitableSyncService'
import { type SettingsRow, withLockedBitableSettings } from '../../server/modules/feishuBitable/feishuBitableSettings'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { createListeningTestServer } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'

async function setup(
  client: FeishuBitableClient,
  mapping = MOCK_FIELD_MAPPING,
  tableIds = { plans: MOCK_PLAN_TABLE_ID, orders: MOCK_ORDER_TABLE_ID },
) {
  const pool = await createTestPool(true)
  const app = await createListeningTestServer(createApp({
    pool,
    useMemorySession: true,
    feishuBitableRuntime: { mode: 'mock', client },
  }))
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  await agent.put('/api/feishu-bitable/settings').send({
    bitableAppToken: MOCK_BITABLE_APP_TOKEN,
    planTableId: tableIds.plans,
    orderTableId: tableIds.orders,
    mapping,
  }).expect(200)
  return { pool, agent }
}

function planRecord(fields: Record<string, unknown>) {
  return [{
    recordId: 'rec-current-plan',
    fields: { 月份: '2026-10', '数量（箱）': 100, ...fields },
  }]
}

function settingsRow(): SettingsRow {
  return {
    id: 'default',
    app_id: null,
    app_secret: null,
    bitable_app_token: MOCK_BITABLE_APP_TOKEN,
    plan_table_id: MOCK_PLAN_TABLE_ID,
    order_table_id: MOCK_ORDER_TABLE_ID,
    field_mapping_json: MOCK_FIELD_MAPPING,
    last_probe_at: null,
    last_probe_status: null,
    last_probe_error: null,
    last_probe_tables_json: null,
    last_sync_at: null,
    last_sync_status: null,
    last_sync_error: null,
    last_sync_summary_json: null,
  }
}

function commitFailingPool(settings: SettingsRow) {
  const queries: string[] = []
  const release = vi.fn()
  const commitFailure = new Error('commit connection dropped')
  const client: TransactionClient = {
    query: vi.fn(async (sql: string) => {
      queries.push(sql)
      if (sql === 'commit') throw commitFailure
      if (sql.includes('from feishu_bitable_settings')) return { rows: [settings] }
      return { rows: [] }
    }),
    release,
  }
  const pool = {
    query: vi.fn(),
    connect: vi.fn(async () => client),
  } as unknown as Queryable & TransactionCapable
  return { pool, queries, release, commitFailure }
}

describe('Feishu Bitable expired mapping pruning', () => {
  it('fails closed on settings commit uncertainty without rolling back or reusing the client', async () => {
    const { pool, queries, release, commitFailure } = commitFailingPool(settingsRow())
    await expect(withLockedBitableSettings(pool, async () => 'saved')).rejects.toMatchObject({
      status: 500,
      details: { code: 'STOKA_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    })
    expect(queries).not.toContain('rollback')
    expect(release).toHaveBeenCalledExactlyOnceWith(commitFailure)
  })

  it('does not overwrite a possibly committed probe with a misleading failed status', async () => {
    const { pool, queries, release, commitFailure } = commitFailingPool(settingsRow())
    await expect(probeFeishuBitable(pool, {
      mode: 'mock',
      openApiBaseUrl: '',
      client: createMockFeishuBitableClient(),
    })).rejects.toMatchObject({
      status: 500,
      details: { code: 'STOKA_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    })
    expect(queries.filter(sql => sql.includes('update feishu_bitable_settings'))).toHaveLength(1)
    expect(queries).not.toContain('rollback')
    expect(release).toHaveBeenCalledExactlyOnceWith(commitFailure)
  })

  it('prunes only expired mappings for the fully-read synced table and leaves new source values unmapped', async () => {
    const base = createMockFeishuBitableClient()
    const client: FeishuBitableClient = {
      ...base,
      async listFields(token, tableId) {
        const fields = await base.listFields(token, tableId)
        return tableId === MOCK_PLAN_TABLE_ID
          ? fields.map(field => field.fieldName === '产品' ? { ...field, options: [] } : field)
          : fields
      },
      async listRecords(token, tableId) {
        if (tableId !== MOCK_PLAN_TABLE_ID) return base.listRecords(token, tableId)
        return planRecord({ 客户: '当前客户', 产品: '黄维艺起酥油', 仓库: '当前仓' })
      },
    }
    const { pool, agent } = await setup(client)

    const result = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(result.body.status.mapping.plans).toMatchObject({
      productMapping: {},
      customerMapping: MOCK_FIELD_MAPPING.plans.customerMapping,
      warehouseMapping: MOCK_FIELD_MAPPING.plans.warehouseMapping,
    })
    expect(result.body.status.mapping.orders).toMatchObject(MOCK_FIELD_MAPPING.orders)
    expect(result.body.summary.mappingIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: 'plans', message: expect.stringContaining('尚未在设置中手动匹配') }),
    ]))
    const audit = await pool.query<{ action_type: string; new_value: unknown }>(
      "select action_type, new_value from operation_logs where object_type = 'feishu_bitable_mapping'",
    )
    expect(audit.rows).toHaveLength(1)
    expect(audit.rows[0]).toMatchObject({
      action_type: 'prune',
      new_value: { removed: { plans: { productMapping: 1, customerMapping: 0, warehouseMapping: 0 } } },
    })
    expect(JSON.stringify(audit.rows[0].new_value)).not.toContain('土维艺')
    expect(JSON.stringify(audit.rows[0].new_value)).not.toContain('黄维艺')
  })

  it('retains configured options and open-ended mappings when starting with an empty table', async () => {
    const base = createMockFeishuBitableClient()
    const client: FeishuBitableClient = {
      ...base,
      async listRecords(token, tableId) {
        if (tableId !== MOCK_PLAN_TABLE_ID) return base.listRecords(token, tableId)
        return []
      },
    }
    const { agent } = await setup(client)
    const result = await agent.post('/api/feishu-bitable/probe').expect(200)
    expect(result.body.mapping.plans.productMapping).toEqual({ 土维艺起酥油: 'SKU-001' })
    expect(result.body.mapping.plans.customerMapping).toEqual(MOCK_FIELD_MAPPING.plans.customerMapping)
    expect(result.body.mapping.plans.warehouseMapping).toEqual(MOCK_FIELD_MAPPING.plans.warehouseMapping)
  })

  it('does not prune a mapping when its field is missing or the current source read fails', async () => {
    const base = createMockFeishuBitableClient()
    const missingProductField: FeishuBitableClient = {
      ...base,
      async listFields(token, tableId) {
        const fields = await base.listFields(token, tableId)
        return tableId === MOCK_PLAN_TABLE_ID ? fields.filter(field => field.fieldName !== '产品') : fields
      },
      async listRecords(token, tableId) {
        return tableId === MOCK_PLAN_TABLE_ID ? [] : base.listRecords(token, tableId)
      },
    }
    const first = await setup(missingProductField)
    const missingField = await first.agent.post('/api/feishu-bitable/probe').expect(200)
    expect(missingField.body.mapping.plans.productMapping).toEqual({ 土维艺起酥油: 'SKU-001' })

    const failedRead: FeishuBitableClient = {
      ...base,
      async listRecords() { throw new Error('source read unavailable') },
    }
    const second = await setup(failedRead)
    await second.agent.post('/api/feishu-bitable/probe').expect(500)
    const status = await second.agent.get('/api/feishu-bitable/status').expect(200)
    expect(status.body.mapping).toEqual(MOCK_FIELD_MAPPING)
  })

  it('keeps both mappings when plans and orders read different columns from the same physical table', async () => {
    const base = createMockFeishuBitableClient()
    const mapping = {
      plans: {
        customer: '计划客户', product: '计划产品', planDate: '计划月份', warehouse: '计划仓库', quantity: '计划箱数',
        customerMapping: { 计划客户值: 'CUST-001' }, productMapping: { 计划产品值: 'SKU-001' }, warehouseMapping: { 计划仓库值: 'WH-001' },
      },
      orders: {
        customer: '订单客户', product: '订单产品', outboundDate: '订单日期', warehouse: '订单仓库', quantity: '订单箱数', remark: '订单备注',
        customerMapping: { 订单客户值: 'CUST-001' }, productMapping: { 订单产品值: 'SKU-001' }, warehouseMapping: { 订单仓库值: 'WH-001' },
      },
    }
    const sharedFields = [
      '计划客户', '计划产品', '计划月份', '计划仓库', '计划箱数',
      '订单客户', '订单产品', '订单日期', '订单仓库', '订单箱数', '订单备注',
    ].map((fieldName, index) => ({ fieldId: `fld-shared-${index}`, fieldName, type: 'text' }))
    const client: FeishuBitableClient = {
      ...base,
      async listFields(_token, tableId) {
        if (tableId === MOCK_PLAN_TABLE_ID) return sharedFields
        return base.listFields(_token, tableId)
      },
      async listRecords(_token, tableId) {
        if (tableId !== MOCK_PLAN_TABLE_ID) return base.listRecords(_token, tableId)
        return [{
          recordId: 'rec-shared-table',
          fields: {
            计划客户: '计划客户值', 计划产品: '计划产品值', 计划月份: '2026-10', 计划仓库: '计划仓库值', 计划箱数: 100,
            订单客户: '订单客户值', 订单产品: '订单产品值', 订单日期: '2026-10-10', 订单仓库: '订单仓库值', 订单箱数: 100, 订单备注: '',
          },
        }]
      },
    }
    const { agent } = await setup(client, mapping, { plans: MOCK_PLAN_TABLE_ID, orders: MOCK_PLAN_TABLE_ID })
    const result = await agent.post('/api/feishu-bitable/sync').expect(200)
    expect(result.body.status.mapping).toEqual(mapping)
  })

  it.each([
    [{ items: [], has_more: true }, '分页不完整'],
    [{ items: [{ record_id: 'rec-malformed', fields: null }], has_more: false }, '字段格式错误'],
    [{ items: [] }, '分页响应格式错误'],
  ])('fails closed for incomplete or malformed records responses', async (data, message) => {
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/auth/v3/tenant_access_token/internal')) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3_600 }), { status: 200 })
      }
      if (url.includes('/records?')) {
        return new Response(JSON.stringify({ code: 0, data }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 1, msg: url }), { status: 404 })
    }
    const client = createLiveFeishuBitableClient({ appId: 'cli_test', appSecret: 'secret-test', fetchImpl })
    await expect(client.listRecords('bascnApp', 'tblPlans')).rejects.toThrow(message)
  })
})
