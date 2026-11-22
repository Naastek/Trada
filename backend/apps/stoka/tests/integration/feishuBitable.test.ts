// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp'
import { createCustomerOrder, listActualPickups, listOrderCoverageOrders } from '../../server/modules/actualPickup/actualPickupService'
import { listCustomerPlans, listPlanSupplyInputs } from '../../server/modules/customerPlan/customerPlanService'
import type { FeishuBitableClient } from '../../server/modules/feishuBitable/feishuBitableClient'
import {
  MOCK_BITABLE_APP_TOKEN,
  MOCK_FIELD_MAPPING,
  MOCK_ORDER_RECORD_ID,
  MOCK_ORDER_TABLE_ID,
  MOCK_PLAN_RECORD_ID,
  MOCK_PLAN_TABLE_ID,
  createMockFeishuBitableClient,
} from '../../server/modules/feishuBitable/feishuBitableMockFixture'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createListeningTestServer } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'
import { assertProductionCredentials } from '../../server/modules/feishuBitable/feishuBitableSettings'
import { feishuBitableSourceKey } from '../../server/modules/feishuBitable/feishuBitableContract'

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

async function createFeishuApp(client: FeishuBitableClient = createMockFeishuBitableClient()) {
  const pool = await createTestPool(true)
  const app = await createListeningTestServer(createApp({
    pool,
    useMemorySession: true,
    feishuBitableRuntime: { mode: 'mock', client },
  }))
  return { app, pool }
}

async function saveMockSettings(agent: ReturnType<typeof request.agent>) {
  return agent.put('/api/feishu-bitable/settings').send({
    bitableAppToken: MOCK_BITABLE_APP_TOKEN,
    planTableId: MOCK_PLAN_TABLE_ID,
    orderTableId: MOCK_ORDER_TABLE_ID,
    mapping: MOCK_FIELD_MAPPING,
  }).expect(200)
}

describe('Stoka Feishu Bitable connector', () => {
  it('refreshes all months from Folio, preserves archived rows and retries partially written plans', async () => {
    const mock = createMockFeishuBitableClient()
    const productTable = 'tblFolioProducts'
    const replacementTable = 'tblReplacementPlans'
    const productRecord = 'recFolioProduct'
    const fieldNames = { netWeight: '每箱净重（kg）', productLink: 'Folio 产品',
      folioCode: 'Folio编号', folioStatus: '资料状态', folioPackage: '包装单位',
      folioWeightUnit: '净含量单位', folioWeight: '每包装净含量' }
    const productFields = [
      { fieldId: 'folioCode', fieldName: fieldNames.folioCode, type: '1' },
      { fieldId: 'folioStatus', fieldName: fieldNames.folioStatus, type: '3' },
      { fieldId: 'folioPackage', fieldName: fieldNames.folioPackage, type: '3' },
      { fieldId: 'contentUnit', fieldName: fieldNames.folioWeightUnit, type: '3' },
      { fieldId: 'contentAmount', fieldName: fieldNames.folioWeight, type: '2' },
    ]
    const [original] = await mock.listRecords(MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID)
    const records = ['2025-01', '2026-11', '2029-01'].map((month, index) => ({
      recordId: index ? `rec-plan-${index}` : original.recordId,
      fields: { ...original.fields, 所属月份: month, [MOCK_FIELD_MAPPING.plans.planDate]: month,
        [fieldNames.productLink]: [{ record_ids: [productRecord] }], [fieldNames.netWeight]: 16 },
    }))
    let weight = '18.125'
    let lifecycle = '使用中'
    let failRecord: string | undefined
    const writes: string[] = []
    const client: FeishuBitableClient = {
      ...mock,
      async listFields(app, table) {
        if (table === productTable) return productFields
        const fields = await mock.listFields(app, table === replacementTable ? MOCK_PLAN_TABLE_ID : table)
        return table === MOCK_PLAN_TABLE_ID || table === replacementTable ? [...fields.map(field => field.fieldName === MOCK_FIELD_MAPPING.plans.product ? { ...field, type: '20' } : field),
          { fieldId: 'month', fieldName: '所属月份', type: '1' },
          { fieldId: 'netWeight', fieldName: fieldNames.netWeight, type: '2' },
          { fieldId: 'productLink', fieldName: fieldNames.productLink, type: '18', table_id: productTable },
        ] : fields
      },
      async listRecords(app, table) {
        return table === MOCK_PLAN_TABLE_ID || table === replacementTable ? structuredClone(records) : mock.listRecords(app, table)
      },
      async getRecord(_app, table, id) {
        if (table === productTable && id === productRecord) return { recordId: id, fields: {
          [fieldNames.folioCode]: 'FOLIO-CODE-1', [fieldNames.folioStatus]: lifecycle,
          [fieldNames.folioPackage]: '箱', [fieldNames.folioWeightUnit]: 'kg', [fieldNames.folioWeight]: weight,
        } }
        return structuredClone(records.find(record => record.recordId === id)!)
      },
      async updateRecordWeight(_app, _table, id, field, value) {
        if (id === failRecord) throw new Error('飞书拒绝写入测试记录')
        writes.push(id)
        records.find(record => record.recordId === id)!.fields[field] = value
      },
    }
    const { app, pool } = await createFeishuApp(client)
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    const mapping = {
      ...MOCK_FIELD_MAPPING,
      plans: { ...MOCK_FIELD_MAPPING.plans, productMapping: { ...MOCK_FIELD_MAPPING.plans.productMapping, 'FOLIO-CODE-1': 'SKU-001' },
        ...Object.fromEntries(Object.keys(fieldNames).map(key => [key, key])) },
    }
    await saveMockSettings(agent)
    await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    const readLocal = () => pool.query(`select p.id, p.source, p.feishu_record_id, p.total_qty_ton, p.package_weight_kg,
        s.id as split_id, s.split_qty_ton from customer_plans p join customer_plan_splits s on s.plan_id = p.id
      where p.status <> 'deleted' order by p.feishu_record_id`).then(result => result.rows)
    const before = await readLocal()
    expect(before).toHaveLength(3)
    await agent.put('/api/feishu-bitable/settings').send({
      mapping: { ...mapping, plans: { ...mapping.plans, planDate: '所属月份' } },
    }).expect(200)
    lifecycle = '归档'
    const preview = await agent.post('/api/feishu-bitable/preview').send({ table: 'plans' }).expect(200)
    expect(preview.body.issues).toEqual([])
    expect(preview.body.rows).toHaveLength(3)
    expect(preview.body.rows[0]).toMatchObject({ previousPackageWeightKg: 16, packageWeightKg: '18.125', qtyTon: '18.125' })
    expect(writes).toEqual([])

    failRecord = records[1].recordId
    const partial = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(partial.body.summary.writebackFailure).toEqual({
      stage: 'write', message: '飞书拒绝写入测试记录', recordId: failRecord, confirmedRecordIds: [original.recordId],
    })
    expect(partial.body.status.lastSyncSummary.writebackFailure).toEqual(partial.body.summary.writebackFailure)
    expect(partial.body.status.lastSyncStatus).toBe('failed')
    expect(partial.body.calculation).toBeUndefined()
    expect(await readLocal()).toEqual(before)

    failRecord = undefined
    const retry = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(retry.body.summary).toMatchObject({ plansUpserted: 3, plansRemoved: 0, mappingIssues: [] })
    expect(writes).toEqual(records.map(record => record.recordId))
    expect(await readLocal()).toEqual(before.map(row => ({
      ...row, package_weight_kg: 18.125, total_qty_ton: 18.125, split_qty_ton: 18.125,
    })))
    expect(records.map(record => record.fields[fieldNames.netWeight])).toEqual([18.125, 18.125, 18.125])

    lifecycle = '正常'
    await pool.query("update products set status = 'inactive' where id = 'SKU-001'")
    weight = '19'
    await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(writes).toHaveLength(6)
    await pool.query("update products set status = 'active' where id = 'SKU-001'")
    await pool.query("insert into folio_source_availability (source_table, source_id, availability) values ('products', 'SKU-001', 'archived')")
    records[0].fields[MOCK_FIELD_MAPPING.plans.quantity] = 900
    weight = '20'
    const rejected = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(rejected.body.summary.mappingIssues[0]).toMatchObject({ recordId: original.recordId })
    expect(writes).toHaveLength(6)

    await pool.query("update folio_source_availability set availability = 'available' where source_table = 'products' and source_id = 'SKU-001'")
    records[0].fields[MOCK_FIELD_MAPPING.plans.quantity] = 1000
    await agent.put('/api/feishu-bitable/settings').send({ planTableId: replacementTable, mapping }).expect(200)
    expect((await listCustomerPlans(pool, {})).map(plan => plan.id).sort()).toEqual(before.map(row => row.id).sort())
    const switched = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(switched.body.summary).toMatchObject({ plansUpserted: 3, plansRemoved: 0, mappingIssues: [] })
    expect((await readLocal())).toHaveLength(6)
    const newPlans = await listCustomerPlans(pool, {})
    expect(newPlans).toHaveLength(3)
    expect(newPlans.every(plan => !before.some(row => row.id === plan.id))).toBe(true)

    const removed = records.pop()!
    const removedResult = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(removedResult.body.summary).toMatchObject({ plansUpserted: 2, plansRemoved: 1 })
    expect((await readLocal()).filter(row => row.feishu_record_id === removed.recordId)).toHaveLength(1)
  })

  it('keeps the retired login-sync endpoint behind authentication', async () => {
    const { app } = await createFeishuApp()
    await request(app).post('/api/feishu-bitable/login-sync').expect(401)
  })

  it('previews and repeatedly syncs zero plans, clearing previous demand and reserve quantities', async () => {
    let boxes = 0
    const mock = createMockFeishuBitableClient()
    const client: FeishuBitableClient = {
      ...mock,
      async listRecords(appToken, tableId) {
        const records = await mock.listRecords(appToken, tableId)
        return tableId === MOCK_PLAN_TABLE_ID
          ? records.map(record => ({ ...record, fields: { ...record.fields, '数量（箱）': boxes } }))
          : records
      },
    }
    const { app, pool } = await createFeishuApp(client)
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await saveMockSettings(agent)
    let planId: string | undefined
    for (const quantity of [0, 100, 0, 0, 100]) {
      boxes = quantity
      const before = await pool.query('select * from customer_plans')
      const preview = await agent.post('/api/feishu-bitable/preview').send({ table: 'plans' }).expect(200)
      expect(preview.body.issues).toEqual([])
      expect(preview.body.rows[0]).toMatchObject({ boxQty: quantity, qtyTon: (quantity * 0.016).toFixed(3) })
      expect((await pool.query('select * from customer_plans')).rows).toEqual(before.rows)
      const synced = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
      expect(synced.body.summary).toMatchObject({ plansUpserted: 1, plansRemoved: 0, ordersUpserted: 0, mappingIssues: [] })
      expect(synced.body.status.lastSyncStatus).toBe('success')
      const plans = await pool.query('select * from customer_plans where feishu_record_id = $1', [MOCK_PLAN_RECORD_ID])
      expect(plans.rows).toHaveLength(1)
      const plan = plans.rows[0]
      planId ??= plan.id as string
      expect(plan.id).toBe(planId)
      expect(Number(plan.total_box_qty)).toBe(quantity)
      expect(Number(plan.total_qty_ton)).toBe(quantity * 0.016)
      const splits = await pool.query('select * from customer_plan_splits where plan_id = $1', [planId])
      expect(splits.rows).toHaveLength(1)
      expect(Number(splits.rows[0].split_box_qty)).toBe(quantity)
      const supply = await listPlanSupplyInputs(pool, { today: '2026-09-04' })
      expect(supply).toHaveLength(quantity === 0 ? 0 : 1)
      if (quantity === 0) {
        const requirements = await pool.query(
          'select id from warehouse_replenishment_requirements where calculation_run_id = $1',
          [synced.body.calculation.calculationRunId],
        )
        expect(requirements.rows).toEqual([])
        expect(Number(splits.rows[0].split_qty_ton)).toBe(0)
      }
    }
    await agent.patch(`/api/customer-plans/${planId}`).send({
      splits: [{ warehouseId: 'WH-001', splitBoxQty: 100 }, { warehouseId: 'WH-003', splitBoxQty: 0 }],
    }).expect(410)
  })

  it('reports unconfigured status without pretending the connector is live', async () => {
    const { app } = await createFeishuApp()
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)

    const status = await agent.get('/api/feishu-bitable/status').expect(200)
    expect(status.body.capabilityStatus).toBe('unconfigured')
    expect(status.body.mode).toBe('mock')
    expect(status.body.notes.join('\n')).toMatch(/不是真实飞书接入/)
    expect(status.body.appIdMasked).toBeNull()
    expect(status.body.appSecretConfigured).toBe(false)
    expect(status.body).not.toHaveProperty('appSecret')
    expect(JSON.stringify(status.body)).not.toMatch(/cli_[a-z0-9]/i)
  })

  it('keeps mock probe and sync in pending_verification even after a successful read', async () => {
    const { app, pool } = await createFeishuApp()
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await saveMockSettings(agent)

    const probed = await agent.post('/api/feishu-bitable/probe').expect(200)
    expect(probed.body.capabilityStatus).toBe('pending_verification')
    expect(probed.body.tables.plans.fieldMappingComplete).toBe(true)
    expect(probed.body.discoveredTables).toEqual(expect.arrayContaining([
      expect.objectContaining({ tableId: MOCK_PLAN_TABLE_ID, tableName: '客户计划' }),
    ]))

    const synced = await agent.post('/api/feishu-bitable/sync').expect(200)
    expect(synced.body.status.capabilityStatus).toBe('pending_verification')
    expect(synced.body.status.mode).toBe('mock')
    expect(synced.body.summary).toMatchObject({
      plansRead: 1,
      plansUpserted: 1,
      ordersRead: 1,
      ordersUpserted: 1,
      mappingIssues: [],
    })

    const plans = await pool.query<{ feishu_record_id: string; total_qty_ton: string }>(
      `select feishu_record_id, total_qty_ton
       from customer_plans
       where status <> 'deleted'`,
    )
    expect(plans.rows).toEqual([expect.objectContaining({
      feishu_record_id: MOCK_PLAN_RECORD_ID,
    })])
    expect(Number(plans.rows[0].total_qty_ton)).toBe(16)

    const orders = await pool.query<{ feishu_record_id: string; remark: string | null }>(
      `select feishu_record_id, remark from actual_pickups where status = 'posted'`,
    )
    expect(orders.rows).toEqual([expect.objectContaining({
      feishu_record_id: MOCK_ORDER_RECORD_ID,
      remark: '本地 Mock 订单，不是真实飞书数据',
    })])
  })

  it('fails closed immediately after a table switch and retires the previous source on sync', async () => {
    const base = createMockFeishuBitableClient()
    const replacementTableId = 'tblStokaPlansReplacement'
    const replacementRecordId = 'rec-stoka-plan-replacement-001'
    const client: FeishuBitableClient = {
      ...base,
      async listFields(appToken, tableId) {
        return base.listFields(appToken, tableId === replacementTableId ? MOCK_PLAN_TABLE_ID : tableId)
      },
      async listRecords(appToken, tableId) {
        const records = await base.listRecords(appToken, tableId === replacementTableId ? MOCK_PLAN_TABLE_ID : tableId)
        return tableId === replacementTableId
          ? records.map(record => ({ ...record, recordId: replacementRecordId }))
          : records
      },
    }
    const { app, pool } = await createFeishuApp(client)
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await saveMockSettings(agent)
    await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    const original = (await pool.query<{ id: string; source: string }>(
      'select id, source from customer_plans where feishu_record_id = $1', [MOCK_PLAN_RECORD_ID],
    )).rows[0]
    expect(original.source).toBe(feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, MOCK_FIELD_MAPPING.plans))

    await agent.put('/api/feishu-bitable/settings').send({
      planTableId: replacementTableId,
      mapping: { plans: MOCK_FIELD_MAPPING.plans },
    }).expect(200)
    expect(await listCustomerPlans(pool, {})).toEqual([])
    expect(await listPlanSupplyInputs(pool, { today: '2026-09-04' })).toEqual([])
    await agent.get(`/api/plan-amplifications/${original.id}/preview`)
      .query({ amplificationPct: '120.00', expectedRevision: 0 })
      .expect(404)

    const synced = await agent.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(synced.body.summary).toMatchObject({ plansUpserted: 1, plansRemoved: 1, mappingIssues: [] })
    expect((await pool.query<{ status: string }>(
      'select status from customer_plans where feishu_record_id = $1', [MOCK_PLAN_RECORD_ID],
    )).rows[0]?.status).toBe('deleted')
    const current = await listCustomerPlans(pool, {})
    expect(current).toHaveLength(1)
    expect(current[0]).toMatchObject({
      feishuRecordId: replacementRecordId,
      source: feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, replacementTableId, MOCK_FIELD_MAPPING.plans),
    })
  })

  it('fails closed after a mapping change and reuses Feishu record identities on the next successful sync', async () => {
    const base = createMockFeishuBitableClient()
    const alternateQuantityField = '计划数量（箱）'
    const client: FeishuBitableClient = {
      ...base,
      async listFields(appToken, tableId) {
        const fields = await base.listFields(appToken, tableId)
        return tableId === MOCK_PLAN_TABLE_ID
          ? [...fields, { fieldId: 'fld-plan-alternate-quantity', fieldName: alternateQuantityField, type: 'number' }]
          : fields
      },
      async listRecords(appToken, tableId) {
        const records = await base.listRecords(appToken, tableId)
        return tableId === MOCK_PLAN_TABLE_ID
          ? records.map(record => ({
              ...record,
              fields: { ...record.fields, [alternateQuantityField]: record.fields['数量（箱）'] },
            }))
          : records
      },
    }
    const { app, pool } = await createFeishuApp(client)
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await saveMockSettings(agent)
    await agent.post('/api/feishu-bitable/sync').expect(200)

    const originalPlan = (await pool.query<{ id: string }>(
      'select id from customer_plans where feishu_record_id = $1 and status <> \'deleted\'', [MOCK_PLAN_RECORD_ID],
    )).rows[0]
    const originalOrder = (await pool.query<{ id: string }>(
      'select id from actual_pickups where feishu_record_id = $1 and status = \'posted\'', [MOCK_ORDER_RECORD_ID],
    )).rows[0]
    await agent.post('/api/plan-amplifications/publish').send({ expectedVersion: 0, items: [{
      planId: originalPlan.id, amplificationPct: '160.00', expectedRevision: 0,
    }] }).expect(200)

    const changedMapping = {
      plans: { ...MOCK_FIELD_MAPPING.plans, quantity: alternateQuantityField },
      orders: { ...MOCK_FIELD_MAPPING.orders, remark: '' },
    }
    const saved = await agent.put('/api/feishu-bitable/settings').send({ mapping: changedMapping }).expect(200)
    expect(saved.body).toMatchObject({ lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, lastSyncSummary: null })
    expect(await listCustomerPlans(pool, {})).toEqual([])
    expect(await listActualPickups(pool, {})).toEqual([])

    const synced = await agent.post('/api/feishu-bitable/sync').expect(200)
    expect(synced.body.status.lastSyncStatus).toBe('success')
    expect(synced.body.summary).toMatchObject({ plansUpserted: 1, plansRemoved: 0, ordersUpserted: 1, ordersRemoved: 0 })
    const currentPlan = (await pool.query<{ id: string; source: string; amplification_pct: string }>(
      'select id, source, amplification_pct from customer_plans where feishu_record_id = $1 and status <> \'deleted\'', [MOCK_PLAN_RECORD_ID],
    )).rows[0]
    const currentOrder = (await pool.query<{ id: string; source: string }>(
      'select id, source from actual_pickups where feishu_record_id = $1 and status = \'posted\'', [MOCK_ORDER_RECORD_ID],
    )).rows[0]
    expect(currentPlan).toMatchObject({
      id: originalPlan.id,
      source: feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, changedMapping.plans),
    })
    expect(Number(currentPlan.amplification_pct)).toBe(160)
    expect(currentOrder).toMatchObject({
      id: originalOrder.id,
      source: feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID, changedMapping.orders),
    })
  })

  it('upserts by feishu record id using the original baseline instead of a historical reserve percent', async () => {
    const { app, pool } = await createFeishuApp()
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await saveMockSettings(agent)
    await agent.post('/api/feishu-bitable/sync').expect(200)

    const created = await pool.query<{ id: string; total_qty_ton: string }>(
      `select id, total_qty_ton from customer_plans where feishu_record_id = $1`,
      [MOCK_PLAN_RECORD_ID],
    )
    const sourceQtyTon = Number(created.rows[0].total_qty_ton)
    await agent.post('/api/plan-amplifications/publish').send({ expectedVersion: 0, items: [{
      planId: created.rows[0].id, amplificationPct: '160.00', expectedRevision: 0,
    }] }).expect(200)

    await agent.post('/api/feishu-bitable/sync').expect(200)
    await agent.post('/api/feishu-bitable/sync').expect(200)

    const plans = await pool.query<{ id: string; total_qty_ton: string }>(
      `select id, total_qty_ton
       from customer_plans
       where status <> 'deleted'`,
    )
    expect(plans.rows).toHaveLength(1)
    expect(plans.rows[0].id).toBe(created.rows[0].id)
    expect(Number(plans.rows[0].total_qty_ton)).toBe(sourceQtyTon)
    const amplification = (await pool.query('select amplification_pct, amplification_revision from customer_plans where id=$1', [created.rows[0].id])).rows[0]
    expect(Number(amplification.amplification_pct)).toBe(160)
    expect(amplification.amplification_revision).toBe(3)

    const orders = await pool.query<{ count: number }>(
      `select count(*)::int as count from actual_pickups where status = 'posted'`,
    )
    expect(orders.rows[0].count).toBe(1)

    const logs = await pool.query<{ action_type: string }>(
      `select action_type from operation_logs where action_type in ('feishu_bitable_sync', 'update') and object_type in ('feishu_bitable', 'feishu_bitable_settings', 'customer_plan')`,
    )
    expect(logs.rows.some((row) => row.action_type === 'feishu_bitable_sync')).toBe(true)
  })

  it('defers orders without a quantity and preserves previously synced fulfillment on retries', async () => {
    const mock = createMockFeishuBitableClient()
    const [original] = await mock.listRecords(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID)
    const { quantity, arrivalDate, remark } = MOCK_FIELD_MAPPING.orders
    const pendingFields = { 备注: '待补箱数', [quantity]: null }
    const pending = { recordId: 'rec-pending', fields: pendingFields }
    const undated = { recordId: 'rec-undated', fields: { ...original.fields, [arrivalDate]: null } }
    const records = [original, pending, undated, { recordId: 'rec-empty', fields: {} }]
    const { app, pool } = await createFeishuApp({
      ...mock,
      async listRecords(token, table) {
        return table === MOCK_ORDER_TABLE_ID ? records : mock.listRecords(token, table)
      },
    })
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await saveMockSettings(agent)
    const sync = async () => (await agent.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200)).body
    const readOrders = async () => (await pool.query(
      `select id, feishu_record_id, arrival_date, box_qty, qty_ton, remark
       from actual_pickups where status = 'posted' order by feishu_record_id`,
    )).rows

    expect((await sync()).summary).toMatchObject({ ordersRead: 4, ordersUpserted: 2, ordersRemoved: 0, mappingIssues: [] })
    const before = await readOrders()
    expect(before).toHaveLength(2)
    expect(before.find(row => row.feishu_record_id === 'rec-undated')).toMatchObject({ arrival_date: null, box_qty: Number(original.fields[quantity]) })

    records[0] = { ...original, fields: { ...original.fields, [remark]: '暂存修改', [quantity]: null } }
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await sync()).summary).toMatchObject({ ordersUpserted: 1, ordersRemoved: 0, mappingIssues: [] })
      expect(await readOrders()).toEqual(before)
    }

    records[0].fields[quantity] = 0
    expect((await sync()).summary).toMatchObject({ ordersUpserted: 0, ordersRemoved: 0,
      mappingIssues: [expect.objectContaining({ recordId: original.recordId })] })
    expect(await readOrders()).toEqual(before)

    records[0].fields[quantity] = 2
    expect((await sync()).summary).toMatchObject({ ordersUpserted: 2, ordersRemoved: 0, mappingIssues: [] })
    const after = await readOrders()
    const previous = before.find(row => row.feishu_record_id === original.recordId)!
    expect(after).toHaveLength(2)
    expect(after.find(row => row.id === previous.id)).toMatchObject({ box_qty: 2, remark: '暂存修改' })
  })

  it('records mapping failures instead of writing unknown master data', async () => {
    const client: FeishuBitableClient = {
      ...createMockFeishuBitableClient(),
      async listRecords(_appToken, tableId) {
        if (tableId !== MOCK_PLAN_TABLE_ID) return createMockFeishuBitableClient().listRecords(_appToken, tableId)
        return [{
          recordId: 'rec-unknown-customer',
          fields: {
            客户: '不存在的客户',
            产品: '土维艺起酥油',
            月份: '2026-10',
            港口大仓: '上海仓',
            '数量（箱）': 1000,
          },
        }]
      },
    }
    const { app, pool } = await createFeishuApp(client)
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await agent.put('/api/feishu-bitable/settings').send({
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      planTableId: MOCK_PLAN_TABLE_ID,
      mapping: { plans: MOCK_FIELD_MAPPING.plans },
    }).expect(200)

    const synced = await agent.post('/api/feishu-bitable/sync').expect(200)
    expect(synced.body.summary.plansUpserted).toBe(0)
    expect(synced.body.summary.ordersUpserted).toBe(0)
    expect(synced.body.summary.mappingIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        table: 'plans',
        recordId: 'rec-unknown-customer',
        message: expect.stringContaining('尚未在设置中手动匹配'),
      }),
    ]))
    expect(synced.body.status.lastSyncStatus).toBe('failed')

    const plans = await pool.query('select id from customer_plans where status <> \'deleted\'')
    expect(plans.rowCount).toBe(0)
  })

  it('keeps legacy manual rows out of authoritative lists and calculations', async () => {
    const { app, pool } = await createFeishuApp()
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await createCustomerOrder(pool, 'USER-ADMIN', {
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      arrivalDate: '2026-09-10',
      qtyTon: 1.6,
      remark: '手工订单',
    })
    await saveMockSettings(agent)

    const synced = await agent.post('/api/feishu-bitable/sync').expect(200)
    expect(synced.body.summary.ordersUpserted).toBe(1)
    expect(synced.body.summary.mappingIssues).toEqual([])

    const orders = await pool.query<{ source: string; remark: string | null }>(
      `select source, remark from actual_pickups where status = 'posted'`,
    )
    expect(orders.rows).toHaveLength(2)
    expect(orders.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'manual', remark: '手工订单' }),
      expect.objectContaining({
        source: feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID, MOCK_FIELD_MAPPING.orders),
        remark: '本地 Mock 订单，不是真实飞书数据',
      }),
    ]))
    expect((await listActualPickups(pool, {})).map(row => row.remark)).toEqual(['本地 Mock 订单，不是真实飞书数据'])
    expect((await listOrderCoverageOrders(pool, { today: '2026-09-01' })).map(row => row.id)).toHaveLength(1)
  })

  it('rejects settings and sync without the matching permissions', async () => {
    const { app, pool } = await createFeishuApp()
    const viewer = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    await pool.query("update users set role = 'dashboard_viewer' where username = 'jessie'")

    await viewer.get('/api/feishu-bitable/status').expect(403)
    await viewer.put('/api/feishu-bitable/settings').send({
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
    }).expect(403)
    await viewer.post('/api/feishu-bitable/sync').expect(403)

    await pool.query("update users set role = 'planner' where username = 'jessie'")
    await viewer.get('/api/feishu-bitable/status').expect(200)
    await viewer.put('/api/feishu-bitable/settings').send({
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
    }).expect(403)
  })

  it('retires login-driven synchronization without reading or changing a configured source', async () => {
    const calls = { records: 0 }
    const mock = createMockFeishuBitableClient()
    const { app, pool } = await createFeishuApp({
      ...mock,
      async listRecords(appToken, tableId) {
        calls.records += 1
        return mock.listRecords(appToken, tableId)
      },
    })
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await saveMockSettings(admin)
    const response = await admin.post('/api/feishu-bitable/login-sync').expect(410)
    expect(response.body.message).toContain('登录自动同步已停用')
    expect(calls.records).toBe(0)
    expect((await pool.query("select id from operation_logs where action_type = 'feishu_bitable_sync'")).rows).toEqual([])
  })

  it('stores app credentials from settings and never echoes the secret', async () => {
    const { app, pool } = await createFeishuApp()
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    const secret = 'stoka-feishu-app-secret-for-local-tests-only-32b'

    const saved = await agent.put('/api/feishu-bitable/settings').send({
      appId: 'cli_stoka_local_test_app',
      appSecret: secret,
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      planTableId: MOCK_PLAN_TABLE_ID,
      orderTableId: MOCK_ORDER_TABLE_ID,
    }).expect(200)

    expect(saved.body.appId).toBe('cli_stoka_local_test_app')
    expect(saved.body.appSecretConfigured).toBe(true)
    expect(saved.body.appIdMasked).toBe('cl****pp')
    expect(saved.body).not.toHaveProperty('appSecret')
    expect(JSON.stringify(saved.body)).not.toContain(secret)

    const stored = await pool.query<{ app_id: string | null; app_secret: string | null }>(
      'select app_id, app_secret from feishu_bitable_settings where id = $1',
      ['default'],
    )
    expect(stored.rows[0]).toEqual({
      app_id: 'cli_stoka_local_test_app',
      app_secret: secret,
    })

    const logs = await pool.query<{ new_value: unknown }>(
      `select new_value from operation_logs where object_type = 'feishu_bitable_settings'`,
    )
    expect(JSON.stringify(logs.rows)).not.toContain(secret)
    expect(JSON.stringify(logs.rows)).toMatch(/appSecretConfigured/)
  })

  it('validates production credentials against format and strength requirements', () => {
    expect(() => assertProductionCredentials('cli_a1b2c3d4e5f67890', 'a'.repeat(32), 'production')).not.toThrow()
    expect(() => assertProductionCredentials('not_cli', 'a'.repeat(32), 'production')).toThrow(/STOKA_FEISHU_APP_ID/)
    expect(() => assertProductionCredentials('replace-me', 'a'.repeat(32), 'production')).toThrow(/STOKA_FEISHU_APP_ID/)
    expect(() => assertProductionCredentials('cli_a1b2c3d4e5f67890', 'short-secret', 'production')).toThrow(/STOKA_FEISHU_APP_SECRET/)
    expect(() => assertProductionCredentials('any', 'any', 'development')).not.toThrow()
  })

  it('accepts a knowledge-base wiki URL and extracts the table id', async () => {
    const { app, pool } = await createFeishuApp()
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)

    const saved = await agent.put('/api/feishu-bitable/settings').send({
      bitableAppToken: 'https://ytbkvvs8wb.feishu.cn/wiki/NsbRwiSVRiMzAtkaJ89cO6USnCd?table=tbl8NOB3B3GXfIZP&view=vew2hxfvGF',
    }).expect(200)

    expect(saved.body.tables.plans.tableId).toBe('tbl8NOB3B3GXfIZP')
    expect(saved.body.bitableAppTokenMasked).toBe('Ns****Cd')

    const stored = await pool.query<{ bitable_app_token: string | null; plan_table_id: string | null }>(
      'select bitable_app_token, plan_table_id from feishu_bitable_settings where id = $1',
      ['default'],
    )
    expect(stored.rows[0]).toEqual({
      bitable_app_token: 'NsbRwiSVRiMzAtkaJ89cO6USnCd',
      plan_table_id: 'tbl8NOB3B3GXfIZP',
    })

    const probed = await agent.post('/api/feishu-bitable/probe').expect(200)
    expect(probed.body.discoveredTables).toEqual(expect.arrayContaining([
      expect.objectContaining({ tableId: MOCK_PLAN_TABLE_ID, fieldNames: expect.arrayContaining(['客户', '产品']) }),
    ]))
    expect(probed.body.mapping.plans.customer).toBe('')
  })

  it('syncs plans using single month date column, direct warehouse allocation and productMapping', async () => {
    const customRecordId = 'rec-plan-direct-warehouse-001'
    const client: FeishuBitableClient = {
      ...createMockFeishuBitableClient(),
      async listFields(_appToken, tableId) {
        if (tableId !== MOCK_PLAN_TABLE_ID) return createMockFeishuBitableClient().listFields(_appToken, tableId)
        return ['客户列', '月份列', '产品选项', '大仓列', '箱数列'].map((fieldName, i) => ({ fieldId: `custom-${i}`, fieldName, type: 'text' }))
      },
      async listRecords(_appToken, tableId) {
        if (tableId !== MOCK_PLAN_TABLE_ID) return createMockFeishuBitableClient().listRecords(_appToken, tableId)
        return [{
          recordId: customRecordId,
          fields: {
            客户列: '塔斯汀',
            月份列: '2026-11-01',
            产品选项: '飞书酥油别名',
            大仓列: '上海仓',
            箱数列: 2000,
          },
        }]
      },
    }
    const { app, pool } = await createFeishuApp(client)
    const agent = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)

    await agent.put('/api/feishu-bitable/settings').send({
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      planTableId: MOCK_PLAN_TABLE_ID,
      mapping: {
        plans: {
          customer: '客户列',
          planDate: '月份列',
          product: '产品选项',
          warehouse: '大仓列',
          quantity: '箱数列',
          customerMapping: { 塔斯汀: 'CUST-001' },
          productMapping: {
            飞书酥油别名: 'SKU-001',
          },
          warehouseMapping: { 上海仓: 'WH-001' },
        },
        orders: {},
      },
    }).expect(200)

    const synced = await agent.post('/api/feishu-bitable/sync').expect(200)
    expect(synced.body.summary).toMatchObject({
      plansRead: 1,
      plansUpserted: 1,
      mappingIssues: [],
    })

    const planRows = await pool.query<{
      feishu_record_id: string
      plan_start_date: string | Date
      plan_end_date: string | Date
      total_qty_ton: string
      total_box_qty: number
    }>(
      `select feishu_record_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty
       from customer_plans
       where feishu_record_id = $1`,
      [customRecordId],
    )
    expect(planRows.rows).toHaveLength(1)
    const plan = planRows.rows[0]
    const startDateStr = typeof plan.plan_start_date === 'string'
      ? plan.plan_start_date.slice(0, 10)
      : plan.plan_start_date.toISOString().slice(0, 10)
    const endDateStr = typeof plan.plan_end_date === 'string'
      ? plan.plan_end_date.slice(0, 10)
      : plan.plan_end_date.toISOString().slice(0, 10)
    expect(startDateStr).toBe('2026-11-01')
    expect(endDateStr).toBe('2026-11-30')
    expect(Number(plan.total_qty_ton)).toBe(32)
    // 32 ton * 1000 kg/ton / 16 kg/box = 2000 boxes
    expect(plan.total_box_qty).toBe(2000)

    const splitRows = await pool.query<{
      warehouse_id: string
      split_box_qty: number
    }>(
      `select s.warehouse_id, s.split_box_qty
       from customer_plan_splits s
       join customer_plans p on p.id = s.plan_id
       where p.feishu_record_id = $1`,
      [customRecordId],
    )
    expect(splitRows.rows).toHaveLength(1)
    expect(splitRows.rows[0].split_box_qty).toBe(2000)
  })
})

describe('Feishu preview and selected table sync authorization', () => {
  it('protects preview behind administrator permissions and validates explicit table selection', async () => {
    const { app } = await createFeishuApp()
    await request(app).post('/api/feishu-bitable/preview').send({ table: 'plans' }).expect(401)
    const ordinary = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    await ordinary.post('/api/feishu-bitable/preview').send({ table: 'plans' }).expect(403)
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await admin.post('/api/feishu-bitable/preview').send({ table: 'both' }).expect(400)
    await admin.post('/api/feishu-bitable/sync').send({ table: ['plans'] }).expect(400)
    await admin.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(400)
  })

  it('syncs only the selected plan table and leaves order records untouched', async () => {
    const client = createMockFeishuBitableClient()
    const readTables: string[] = []
    const wrapped = { ...client, async listRecords(token: string, table: string) {
      readTables.push(table)
      return client.listRecords(token, table)
    } }
    const { app, pool } = await createFeishuApp(wrapped)
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await saveMockSettings(admin)
    const result = await admin.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200)
    expect(readTables).toEqual([MOCK_PLAN_TABLE_ID])
    expect(result.body.summary).toMatchObject({ plansUpserted: 1, ordersRead: 0, ordersUpserted: 0, ordersRemoved: 0 })
    expect((await pool.query('select * from actual_pickups')).rows).toHaveLength(0)
  })
})
