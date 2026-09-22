// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp.js'
import type { FeishuBitableClient } from '../../server/modules/feishuBitable/feishuBitableClient.js'
import {
  MOCK_BITABLE_APP_TOKEN,
  MOCK_FIELD_MAPPING,
  MOCK_ORDER_TABLE_ID,
  MOCK_PLAN_TABLE_ID,
  createMockFeishuBitableClient,
} from '../../server/modules/feishuBitable/feishuBitableMockFixture.js'
import { createListeningTestServer } from '../fixtures/testApp.js'
import { createTestPool } from '../fixtures/testDb.js'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials.js'

const inventorySourceUrl = 'https://ytbkvvs8wb.feishu.cn/wiki/RqPlwz2BQiqmSakAbo8cnZuNnwg?sheet=1kOJyy'
const inventoryRules = {
  totalRowPolicy: 'include',
  sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
  ignoredSheetNames: [],
  warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
}

function inventoryWorkbook() {
  return {
    spreadsheetToken: 'manual-sync-sheet-token',
    title: '库存与在途',
    sourceUrl: inventorySourceUrl,
    revision: 7,
    sheets: [
      {
        sheetId: 'sheet-yellow',
        title: '土维艺',
        index: 0,
        hidden: false,
        rowCount: 5,
        columnCount: 4,
        values: [
          ['土维艺', '仓库', '库存', '37'],
          [null, null, null, 37],
          [null, 'SHANGHAI', 12, 0],
          ['库存日期', '2026-09-01'],
          ['船期更新日期', '2026-09-02'],
        ],
      },
      {
        sheetId: 'sheet-purple',
        title: '紫维艺',
        index: 1,
        hidden: false,
        rowCount: 5,
        columnCount: 4,
        values: [
          ['紫维艺', '仓库', '库存', '37'],
          [null, null, null, 37],
          [null, 'DALIAN', 9, 4.5],
          ['库存日期', '2026-09-03'],
          ['船期更新日期', '2026-09-04'],
        ],
      },
    ],
  }
}

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

async function setup(client: FeishuBitableClient = createMockFeishuBitableClient(), configured = true) {
  const pool = await createTestPool(true)
  let failCommits = false
  const controlledPool = {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await pool.connect()
      return {
        query: async (sql: string, values?: unknown[]) => {
          if (failCommits && sql === 'commit') throw new Error('commit transport failure')
          return client.query(sql, values)
        },
        release: (error?: Error) => client.release(error),
      }
    },
  }
  const app = await createListeningTestServer(createApp({
    pool: controlledPool,
    useMemorySession: true,
    runtimeEnvironment: 'test',
    feishuBitableRuntime: { mode: 'mock', client },
    feishuInventoryRuntime: { readWorkbook: async () => inventoryWorkbook() },
  }))
  const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
  if (configured) {
    await admin.put('/api/feishu-bitable/settings').send({
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      planTableId: MOCK_PLAN_TABLE_ID,
      orderTableId: MOCK_ORDER_TABLE_ID,
      mapping: MOCK_FIELD_MAPPING,
    }).expect(200)
    await admin.put('/api/feishu-inventory/settings').send({
      sourceUrl: inventorySourceUrl,
      rules: inventoryRules,
      expectedRevision: null,
    }).expect(200)
  }
  return { app, pool, failCommits: () => { failCommits = true } }
}

describe('manual Feishu sync', () => {
  it('allows any authenticated Stoka user to synchronize both configured sources globally', async () => {
    const { app, pool } = await setup()
    await pool.query(
      `insert into user_customer_scopes (id, user_id, customer_id)
       values ('MANUAL-SYNC-SCOPE', 'USER-JESSIE', 'CUST-002')`,
    )
    const user = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    const result = await user.post('/api/feishu-sync/manual').expect(200)

    expect(result.body).toMatchObject({
      sources: {
        plansOrders: { status: 'success', message: '计划与订单飞书数据已同步', calculationRunId: expect.any(String) },
        inventory: { status: 'success', message: '库存与在途飞书数据已同步', calculationRunId: expect.any(String) },
      },
      mode: 'mock',
    })
    expect(JSON.stringify(result.body)).not.toContain(MOCK_BITABLE_APP_TOKEN)
    const audits = await pool.query<{ user_id: string; object_type: string; new_value: { trigger: string; result: string } }>(
      `select user_id, object_type, new_value
       from operation_logs
       where action_type = 'feishu_manual_sync'
       order by object_type`,
    )
    expect(audits.rows).toEqual([
      { user_id: 'USER-JESSIE', object_type: 'feishu_bitable', new_value: expect.objectContaining({ trigger: 'manual', result: 'success' }) },
      { user_id: 'USER-JESSIE', object_type: 'feishu_inventory', new_value: expect.objectContaining({ trigger: 'manual', result: 'success' }) },
    ])
    expect((await pool.query(
      "select user_id from operation_logs where action_type = 'feishu_inventory_replace' order by created_at desc limit 1",
    )).rows[0]).toEqual({ user_id: 'USER-JESSIE' })
  })

  it('reports unconfigured sources as skipped without attempting a connector read', async () => {
    const { app, pool } = await setup(createMockFeishuBitableClient(), false)
    const user = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    const result = await user.post('/api/feishu-sync/manual').expect(200)

    expect(result.body).toMatchObject({
      sources: {
        plansOrders: { status: 'skipped', message: '计划与订单飞书来源尚未配置' },
        inventory: { status: 'skipped', message: '库存与在途飞书来源尚未配置' },
      },
      mode: 'mock',
    })
    expect((await pool.query(
      "select new_value from operation_logs where action_type = 'feishu_manual_sync' order by object_type",
    )).rows).toEqual([
      { new_value: expect.objectContaining({ trigger: 'manual', result: 'skipped', reason: 'not_configured' }) },
      { new_value: expect.objectContaining({ trigger: 'manual', result: 'skipped', reason: 'not_configured' }) },
    ])
  })

  it('keeps inventory synchronization independent when the plan and order source fails', async () => {
    const base = createMockFeishuBitableClient()
    const { app, pool } = await setup({
      ...base,
      async listFields() { throw new Error('upstream secret diagnostic') },
    })
    const user = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    const result = await user.post('/api/feishu-sync/manual').expect(200)

    expect(result.body).toMatchObject({
      sources: {
        plansOrders: { status: 'failed', message: '计划与订单飞书同步未完成，请检查后重试' },
        inventory: { status: 'success', message: '库存与在途飞书数据已同步', calculationRunId: expect.any(String) },
      },
    })
    expect(JSON.stringify(result.body)).not.toContain('upstream secret diagnostic')
    const failedAudit = (await pool.query<{ new_value: unknown; reason: string | null }>(
      `select new_value, reason from operation_logs
       where action_type = 'feishu_manual_sync' and object_type = 'feishu_bitable'`,
    )).rows[0]
    expect(failedAudit).toEqual({ new_value: { trigger: 'manual', result: 'failed' }, reason: null })
    const status = (await pool.query<{ last_sync_status: string; last_sync_error: string | null }>(
      'select last_sync_status, last_sync_error from feishu_bitable_settings',
    )).rows[0]
    expect(status).toEqual({
      last_sync_status: 'failed',
      last_sync_error: '本次手动同步未完成，请核对飞书连接、映射和本地资料后重试',
    })
  })

  it('rejects client-selected sources and filters before any synchronization attempt', async () => {
    const { app, pool } = await setup()
    const user = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await user.post('/api/feishu-sync/manual?source=inventory').send({ source: 'inventory' })
      .expect(400, { message: '手动同步不接受来源或筛选参数' })

    expect((await pool.query("select id from operation_logs where action_type = 'feishu_manual_sync'")).rows).toEqual([])
  })

  it('reports commit uncertainty without relabelling either source as failed', async () => {
    const { app, pool, failCommits } = await setup()
    const user = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    failCommits()

    const result = await user.post('/api/feishu-sync/manual').expect(200)

    expect(result.body).toMatchObject({
      sources: {
        plansOrders: { status: 'unknown', message: '计划与订单同步提交结果不确定，请刷新后核对' },
        inventory: { status: 'unknown', message: '库存与在途同步提交结果不确定，请刷新后核对' },
      },
    })
    const audits = (await pool.query<{ object_type: string; new_value: { result: string } }>(
      `select object_type, new_value from operation_logs
       where action_type = 'feishu_manual_sync'
       order by object_type`,
    )).rows
    expect(audits).toEqual(expect.arrayContaining([
      { object_type: 'feishu_bitable', new_value: { trigger: 'manual', result: 'unknown', commitOutcome: 'unknown' } },
      { object_type: 'feishu_inventory', new_value: { trigger: 'manual', result: 'unknown', commitOutcome: 'unknown' } },
    ]))
    expect(audits.filter((audit) => audit.new_value.result === 'failed')).toEqual([])
    expect((await pool.query('select last_sync_status from feishu_bitable_settings')).rows[0]).not.toEqual({ last_sync_status: 'failed' })
  })
})
