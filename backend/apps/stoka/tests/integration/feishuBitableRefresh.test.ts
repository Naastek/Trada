// @vitest-environment node
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../../server/createApp'
import { createMockFeishuBitableClient, MOCK_BITABLE_APP_TOKEN, MOCK_FIELD_MAPPING, MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID } from '../../server/modules/feishuBitable/feishuBitableMockFixture'
import type { FeishuBitableClient } from '../../server/modules/feishuBitable/feishuBitableClient'
import { createTestPool } from '../fixtures/testDb'
import { createListeningTestServer } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createGuidedCustomer, createProduct } from '../../server/modules/masterData/masterDataService'

async function setup(client: FeishuBitableClient) {
  const pool = await createTestPool(true)
  const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, feishuBitableRuntime: { mode: 'mock', client } }))
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  await agent.put('/api/feishu-bitable/settings').send({ bitableAppToken: MOCK_BITABLE_APP_TOKEN, planTableId: MOCK_PLAN_TABLE_ID, orderTableId: MOCK_ORDER_TABLE_ID, mapping: MOCK_FIELD_MAPPING }).expect(200)
  return { pool, agent, app }
}

describe('sync refresh and new customer onboarding', () => {
  it('discovers appended values past 100 records and preserves mappings for unobserved text values', async () => {
    const base = createMockFeishuBitableClient()
    let added = false
    const listFields = vi.fn(base.listFields)
    const listRecords = vi.fn(async (token: string, tableId: string) => {
      if (!added || tableId !== MOCK_PLAN_TABLE_ID) return base.listRecords(token, tableId)
      return [...Array.from({ length: 101 }, (_, i) => ({ recordId: `blank-${i}`, fields: {} })), {
        recordId: 'new-record', fields: { 客户: '新客户', 产品: '新产品', [MOCK_FIELD_MAPPING.plans.warehouse]: '新仓库' },
      }]
    })
    const { agent } = await setup({ ...base, listFields, listRecords })
    await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    added = true
    listFields.mockClear()
    listRecords.mockClear()
    const result = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    const table = result.body.status.discoveredTables.find((t: { tableId: string }) => t.tableId === MOCK_PLAN_TABLE_ID)
    expect(table.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldName: '客户', options: expect.arrayContaining(['新客户']) }),
      expect.objectContaining({ fieldName: '产品', options: expect.arrayContaining(['新产品']) }),
      expect.objectContaining({ fieldName: MOCK_FIELD_MAPPING.plans.warehouse, options: expect.arrayContaining(['新仓库']) }),
    ]))
    // 产品单选仍保留旧选项。文本字段的观测值不限制未来可录入的值。
    expect(result.body.status.mapping.plans.productMapping).toEqual(MOCK_FIELD_MAPPING.plans.productMapping)
    expect(result.body.status.mapping.plans.customerMapping).toEqual(MOCK_FIELD_MAPPING.plans.customerMapping)
    expect(result.body.status.mapping.plans.warehouseMapping).toEqual(MOCK_FIELD_MAPPING.plans.warehouseMapping)
    expect(result.body.summary.mappingIssues).toEqual(expect.arrayContaining([expect.objectContaining({ recordId: 'new-record' })]))
    expect(listFields).toHaveBeenCalledExactlyOnceWith(MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID)
    expect(listRecords).toHaveBeenCalledExactlyOnceWith(MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID)
  })

  it('accepts newly created customer and SKU after explicit mappings and supply binding, without duplicating records', async () => {
    const base = createMockFeishuBitableClient()
    const { agent, pool } = await setup({ ...base, async listRecords(token, tableId) {
      return (await base.listRecords(token, tableId)).map(record => ({ ...record, fields: { ...record.fields, 客户: '新增客户', 产品: '新增产品' } }))
    } })
    const product = { id: 'SKU-NEW', productCode: 'SKU-NEW', productName: '新增产品', packageQuantity: 16, measureUnit: 'kg', packageUnit: '箱' }
    const customer = { id: 'CUST-NEW', customerCode: 'CUST-NEW', customerName: '新增客户', acceptedProducts: [{ productId: 'SKU-NEW' }] }
    await agent.post('/api/products').send(product).expect(409)
    await agent.post('/api/customers/guided').send(customer).expect(409)
    await createProduct(pool, 'USER-ADMIN', product)
    await createGuidedCustomer(pool, 'USER-ADMIN', customer)
    const before = await agent.post('/api/feishu-bitable/sync').expect(200)
    expect(before.body.summary).toMatchObject({ plansUpserted: 0, ordersUpserted: 0 })
    const mapping = {
      plans: { ...MOCK_FIELD_MAPPING.plans, customerMapping: { 新增客户: 'CUST-NEW' }, productMapping: { 新增产品: 'SKU-NEW' } },
      orders: { ...MOCK_FIELD_MAPPING.orders, customerMapping: { 新增客户: 'CUST-NEW' }, productMapping: { 新增产品: 'SKU-NEW' } },
    }
    await agent.put('/api/feishu-bitable/settings').send({ mapping }).expect(200)
    for (let i = 0; i < 2; i++) {
      const result = await agent.post('/api/feishu-bitable/sync').expect(200)
      expect(result.body.summary).toMatchObject({ plansUpserted: 1, ordersUpserted: 1, mappingIssues: [] })
    }
    expect((await pool.query("select id from customer_plans where customer_id = 'CUST-NEW' and product_id = 'SKU-NEW' and status <> 'deleted'")).rows).toHaveLength(1)
    expect((await pool.query("select id from actual_pickups where customer_id = 'CUST-NEW' and product_id = 'SKU-NEW' and status = 'posted'")).rows).toHaveLength(1)
  })

  it('refreshes deleted columns and blocks affected table writes and removals', async () => {
    const base = createMockFeishuBitableClient()
    let deleted = false
    const { agent, pool } = await setup({ ...base, async listFields(token, tableId) {
      const fields = await base.listFields(token, tableId)
      return deleted ? fields.filter(field => field.fieldName !== '客户') : fields
    }, async listRecords(token, tableId) { return deleted ? [] : base.listRecords(token, tableId) } })
    await agent.post('/api/feishu-bitable/sync').expect(200)
    deleted = true
    const result = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(result.body.summary).toMatchObject({ plansUpserted: 0, plansRemoved: 0, ordersRemoved: 0 })
    expect(result.body.summary.mappingIssues[0].message).toContain('重新选择：客户')
    expect(result.body.status.tables.plans.fieldMappingComplete).toBe(false)
    expect(result.body.status.discoveredTables.find((t: { tableId: string }) => t.tableId === MOCK_ORDER_TABLE_ID).fieldNames).toContain('客户')
    expect((await pool.query("select id from customer_plans where status <> 'deleted'")).rows).toHaveLength(1)
  })

  it.each(['plans', 'orders'] as const)('keeps other customers missing-source %s when a scoped operator syncs', async table => {
    const base = createMockFeishuBitableClient()
    let empty = false
    const { agent, app, pool } = await setup({ ...base, async listRecords(token, tableId) { return empty ? [] : base.listRecords(token, tableId) } })
    await agent.post('/api/feishu-bitable/sync').expect(200)
    await pool.query("update users set role = $1 where id = 'USER-JESSIE'", [table === 'plans' ? 'planner' : 'sales_assistant'])
    await pool.query("insert into user_customer_scopes (id, user_id, customer_id) values ('SCOPE', 'USER-JESSIE', 'CUST-002')")
    const operator = request.agent(app)
    await operator.post('/api/auth/login').send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    empty = true
    const result = await operator.post('/api/feishu-bitable/sync').send({ table }).expect(200)
    expect(result.body.summary).toMatchObject({ plansRemoved: 0, ordersRemoved: 0 })
    expect(result.body.status.discoveredTables.every((item: Record<string, unknown>) => !('fields' in item))).toBe(true)
    expect((await pool.query("select id from customer_plans where status <> 'deleted'")).rows).toHaveLength(1)
    expect((await pool.query("select id from actual_pickups where status = 'posted'")).rows).toHaveLength(1)
    // The authorized admin can still propagate source removal.
    const adminResult = await agent.post('/api/feishu-bitable/sync').send({ table }).expect(200)
    expect(adminResult.body.summary[table === 'plans' ? 'plansRemoved' : 'ordersRemoved']).toBe(1)
  })

  it('does not persist record remarks as mapping options or expose source options to ordinary readers', async () => {
    const base = createMockFeishuBitableClient()
    const privateText = '仅订单详情可见的备注'.repeat(12)
    const { agent, app, pool } = await setup({ ...base, async listRecords(token, tableId) {
      return (await base.listRecords(token, tableId)).map(record => ({ ...record, fields: { ...record.fields, 备注: privateText } }))
    } })
    const synced = await agent.post('/api/feishu-bitable/sync').expect(200)
    expect(JSON.stringify(synced.body.status.discoveredTables)).not.toContain(privateText)
    expect(JSON.stringify((await pool.query('select last_probe_tables_json from feishu_bitable_settings')).rows)).not.toContain(privateText)
    const operator = request.agent(app)
    await operator.post('/api/auth/login').send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    const status = await operator.get('/api/feishu-bitable/status').expect(200)
    expect(status.body.discoveredTables.every((item: Record<string, unknown>) => !('fields' in item))).toBe(true)
  })

  it('does not write business data when fresh field discovery fails', async () => {
    const base = createMockFeishuBitableClient()
    const listRecords = vi.fn(base.listRecords)
    const { agent, pool } = await setup({ ...base, listRecords, async listFields() { throw new Error('refresh unavailable') } })
    await agent.post('/api/feishu-bitable/sync').expect(500)
    expect(listRecords).not.toHaveBeenCalled()
    expect((await pool.query('select id from customer_plans')).rows).toHaveLength(0)
    expect((await pool.query('select id from actual_pickups')).rows).toHaveLength(0)
    expect((await pool.query<{ user_id: string; new_value: unknown; reason: string | null }>(
      `select user_id, new_value, reason from operation_logs
       where action_type = 'feishu_bitable_sync' and object_type = 'feishu_bitable'`,
    )).rows).toEqual([
      { user_id: 'USER-ADMIN', new_value: { status: 'failed', trigger: 'manual' }, reason: null },
    ])
    expect((await pool.query<{ last_sync_status: string; last_sync_error: string | null }>(
      'select last_sync_status, last_sync_error from feishu_bitable_settings',
    )).rows[0]).toEqual({
      last_sync_status: 'failed',
      last_sync_error: '本次手动同步未完成，请核对飞书连接、映射和本地资料后重试',
    })
  })
})
