import { describe, expect, it } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import type { CurrentUser } from '../../shared/types.js'
import type { FeishuBitableClient, FeishuFieldInfo, FeishuRecord } from './feishuBitableClient.js'
import {
  DEFAULT_ORDER_FIELD_MAPPING,
  DEFAULT_PLAN_FIELD_MAPPING,
  feishuBitableSourceKey,
} from './feishuBitableContract.js'
import { loadCurrentFeishuSourceKeys, loadSettingsRow, saveBitableSettings } from './feishuBitableSettings.js'
import { syncFeishuBitable } from './feishuBitableSyncService.js'

const ADMIN_USER: CurrentUser = {
  id: 'USER-ADMIN',
  role: 'admin',
  username: 'admin',
  displayName: '迁移测试管理员',
}

const APP_TOKEN = 'mockTradaProductMigrationBase'
const PLAN_TABLE_ID = 'tblMockProductPlans'
const ORDER_TABLE_ID = 'tblMockProductOrders'

function createMutableMockClient(state: {
  planRecords: FeishuRecord[]
  orderRecords: FeishuRecord[]
}): FeishuBitableClient {
  const planFields: FeishuFieldInfo[] = [
    { fieldId: 'fldPlanCust', fieldName: '同步客户', type: '20', options: [] },
    { fieldId: 'fldPlanProd', fieldName: '同步产品', type: '20', options: [] },
    { fieldId: 'fldPlanProdCode', fieldName: '同步产品编号', type: '20', options: [] },
    { fieldId: 'fldPlanDate', fieldName: '日期', type: '5', options: [] },
    { fieldId: 'fldPlanWh', fieldName: '同步仓库', type: '20', options: [] },
    { fieldId: 'fldPlanQty', fieldName: '数量', type: '2', options: [] },
  ]
  const orderFields: FeishuFieldInfo[] = [
    { fieldId: 'fldOrdCust', fieldName: '同步客户', type: '20', options: [] },
    { fieldId: 'fldOrdWh', fieldName: '同步仓库', type: '20', options: [] },
    { fieldId: 'fldOrdProd', fieldName: '同步产品', type: '20', options: [] },
    { fieldId: 'fldOrdProdCode', fieldName: '同步产品编号', type: '20', options: [] },
    { fieldId: 'fldOrdDate', fieldName: '日期', type: '5', options: [] },
    { fieldId: 'fldOrdQty', fieldName: '数量', type: '2', options: [] },
    { fieldId: 'fldOrdRemark', fieldName: '备注', type: '1', options: [] },
  ]

  return {
    async resolveWikiBitableAppToken() {
      return APP_TOKEN
    },
    async listTables() {
      return [
        { tableId: PLAN_TABLE_ID, tableName: 'Stoka｜计划' },
        { tableId: ORDER_TABLE_ID, tableName: 'Stoka｜订单履约明细' },
      ]
    },
    async listFields(_appToken, tableId) {
      if (tableId === PLAN_TABLE_ID) return planFields
      if (tableId === ORDER_TABLE_ID) return orderFields
      throw new Error(`Unexpected table ${tableId}`)
    },
    async listRecords(_appToken, tableId) {
      if (tableId === PLAN_TABLE_ID) return state.planRecords
      if (tableId === ORDER_TABLE_ID) return state.orderRecords
      throw new Error(`Unexpected table ${tableId}`)
    },
  }
}

describe('Feishu Bitable sync across 同步产品 -> 同步产品编号 migration', () => {
  it('retains formula-based product mappings from an empty order table through the first order', async () => {
    const pool = await createTestPool(true)
    const state = { planRecords: [] as FeishuRecord[], orderRecords: [] as FeishuRecord[] }
    const runtime = { mode: 'mock' as const, openApiBaseUrl: 'https://open.feishu.cn', client: createMutableMockClient(state) }
    const productMapping = { 'FOL-P-000001': 'SKU-001', 'FOL-P-000003': 'SKU-002' }
    await saveBitableSettings(pool, ADMIN_USER.id, {
      bitableAppToken: APP_TOKEN,
      orderTableId: ORDER_TABLE_ID,
      mapping: {
        plans: DEFAULT_PLAN_FIELD_MAPPING,
        orders: {
          ...DEFAULT_ORDER_FIELD_MAPPING,
          customer: '同步客户',
          warehouse: '同步仓库',
          product: '同步产品编号',
          outboundDate: '日期',
          quantity: '数量',
          remark: '备注',
          productMapping,
          customerMapping: { 正新: 'CUST-002' },
          warehouseMapping: { 上海仓: 'WH-001' },
        },
      },
    })
    const sync = () => syncFeishuBitable(pool, runtime, ADMIN_USER, { syncPlans: false, syncOrders: true })
    expect(await sync()).toMatchObject({ ordersRead: 0, ordersUpserted: 0, mappingIssues: [] })
    expect((await loadSettingsRow(pool))?.field_mapping_json).toMatchObject({ orders: { productMapping } })

    state.orderRecords.push({
      recordId: 'recMockFirstOrder',
      fields: {
        同步客户: '正新',
        同步仓库: '上海仓',
        同步产品编号: [{ type: 'text', text: 'FOL-P-000003' }],
        日期: '2026-09-10',
        数量: 100,
      },
    })
    expect(await sync()).toMatchObject({ ordersRead: 1, ordersUpserted: 1, ordersRemoved: 0, mappingIssues: [] })
    expect(await sync()).toMatchObject({ ordersRead: 1, ordersUpserted: 1, ordersRemoved: 0, mappingIssues: [] })
    const result = await pool.query("select product_id, box_qty, qty_ton::text from actual_pickups where feishu_record_id='recMockFirstOrder' and status='posted'")
    expect(result.rows.map(row => [row.product_id, row.box_qty, Number(row.qty_ton)])).toEqual([['SKU-002', 100, 1.6]])
  })

  it('preserves local plan/order IDs and historical weights across source fingerprint change and rollback', async () => {
    const pool = await createTestPool(true)
    const state = {
      planRecords: [
        {
          recordId: 'recMockProductPlanOne',
          fields: {
            同步客户: '塔斯汀',
            同步产品: '黄维艺起酥油',
            同步产品编号: [{ type: 'text', text: 'FOL-P-000001' }],
            日期: 1788192000000,
            同步仓库: '重庆仓',
            数量: 5453,
          },
        },
        {
          recordId: 'recMockProductPlanTwo',
          fields: {
            同步客户: '正新',
            同步产品: '紫维艺起酥油',
            同步产品编号: [{ type: 'text', text: 'FOL-P-000003' }],
            日期: '2026-09-01',
            同步仓库: '上海仓',
            数量: 1000,
          },
        },
      ] satisfies FeishuRecord[],
      orderRecords: [
        {
          recordId: 'recOrder001',
          fields: {
            同步客户: '塔斯汀',
            同步仓库: '重庆仓',
            同步产品: '黄维艺起酥油',
            同步产品编号: 'FOL-P-000001',
            日期: '2026-09-10',
            数量: 100,
            备注: '保留测试订单',
          },
        },
      ] satisfies FeishuRecord[],
    }
    const runtime = { mode: 'mock' as const, openApiBaseUrl: 'https://open.feishu.cn', client: createMutableMockClient(state) }

    const legacyMapping = {
      plans: {
        ...DEFAULT_PLAN_FIELD_MAPPING,
        customer: '同步客户',
        product: '同步产品',
        planDate: '日期',
        warehouse: '同步仓库',
        quantity: '数量',
        customerMapping: { 塔斯汀: 'CUST-001', 正新: 'CUST-002' },
        productMapping: { 黄维艺起酥油: 'SKU-001', 紫维艺起酥油: 'SKU-002' },
        warehouseMapping: { 重庆仓: 'WH-007', 上海仓: 'WH-001' },
      },
      orders: {
        ...DEFAULT_ORDER_FIELD_MAPPING,
        customer: '同步客户',
        warehouse: '同步仓库',
        product: '同步产品',
        outboundDate: '日期',
        quantity: '数量',
        remark: '备注',
        customerMapping: { 塔斯汀: 'CUST-001', 正新: 'CUST-002' },
        productMapping: { 黄维艺起酥油: 'SKU-001', 紫维艺起酥油: 'SKU-002' },
        warehouseMapping: { 重庆仓: 'WH-007', 上海仓: 'WH-001' },
      },
    }

    await saveBitableSettings(pool, ADMIN_USER.id, {
      bitableAppToken: APP_TOKEN,
      planTableId: PLAN_TABLE_ID,
      orderTableId: ORDER_TABLE_ID,
      mapping: legacyMapping,
    })
    const initialSync = await syncFeishuBitable(pool, runtime, ADMIN_USER, { syncPlans: true, syncOrders: true })
    expect(initialSync.mappingIssues).toEqual([])
    expect(initialSync.plansUpserted).toBe(2)
    expect(initialSync.ordersUpserted).toBe(1)

    const initialKeys = await loadCurrentFeishuSourceKeys(pool)
    const beforePlans = (await pool.query<{
      id: string
      feishu_record_id: string
      product_id: string
      total_box_qty: number
      total_qty_ton: string
      source: string
      status: string
    }>(
      `select id, feishu_record_id, product_id, total_box_qty, total_qty_ton::text, source, status
       from customer_plans where status = 'active' order by feishu_record_id`,
    )).rows
    const beforeOrders = (await pool.query<{
      id: string
      feishu_record_id: string
      product_id: string
      box_qty: number
      qty_ton: string
      source: string
      status: string
    }>(
      `select id, feishu_record_id, product_id, box_qty, qty_ton::text, source, status
       from actual_pickups where status = 'posted' order by feishu_record_id`,
    )).rows

    expect(beforePlans.map((row) => [row.feishu_record_id, row.product_id, row.total_box_qty, Number(row.total_qty_ton).toFixed(3)])).toEqual([
      ['recMockProductPlanOne', 'SKU-001', 5453, '87.248'],
      ['recMockProductPlanTwo', 'SKU-002', 1000, '16.000'],
    ])

    // Switch plans.product & orders.product to 同步产品编号 and update productMapping to FOL-P-*
    const codeMapping = {
      plans: {
        ...legacyMapping.plans,
        product: '同步产品编号',
        productMapping: { 'FOL-P-000001': 'SKU-001', 'FOL-P-000003': 'SKU-002' },
      },
      orders: {
        ...legacyMapping.orders,
        product: '同步产品编号',
        productMapping: { 'FOL-P-000001': 'SKU-001', 'FOL-P-000003': 'SKU-002' },
      },
    }
    await saveBitableSettings(pool, ADMIN_USER.id, { mapping: codeMapping })
    const migratedKeys = await loadCurrentFeishuSourceKeys(pool)
    expect(migratedKeys.plans).not.toBe(initialKeys.plans)
    expect(migratedKeys.orders).not.toBe(initialKeys.orders)
    expect(feishuBitableSourceKey(APP_TOKEN, PLAN_TABLE_ID, codeMapping.plans)).toBe(migratedKeys.plans)

    const switchedSync = await syncFeishuBitable(pool, runtime, ADMIN_USER, { syncPlans: true, syncOrders: true })
    expect(switchedSync.plansUpserted).toBe(2)
    expect(switchedSync.ordersUpserted).toBe(1)
    expect(switchedSync.plansRemoved).toBe(0)
    expect(switchedSync.ordersRemoved).toBe(0)
    expect(switchedSync.mappingIssues).toEqual([])

    const afterSwitchPlans = (await pool.query<{
      id: string
      feishu_record_id: string
      product_id: string
      total_box_qty: number
      total_qty_ton: string
      source: string
      status: string
    }>(
      `select id, feishu_record_id, product_id, total_box_qty, total_qty_ton::text, source, status
       from customer_plans where status <> 'deleted' order by feishu_record_id`,
    )).rows
    expect(afterSwitchPlans).toEqual(beforePlans.map((row) => ({ ...row, source: migratedKeys.plans! })))

    const afterSwitchOrders = (await pool.query<{
      id: string
      feishu_record_id: string
      product_id: string
      box_qty: number
      qty_ton: string
      source: string
      status: string
    }>(
      `select id, feishu_record_id, product_id, box_qty, qty_ton::text, source, status
       from actual_pickups where status <> 'cancelled' order by feishu_record_id`,
    )).rows
    const switchedKeys = await loadCurrentFeishuSourceKeys(pool)
    expect(afterSwitchOrders).toEqual(beforeOrders.map((row) => ({ ...row, source: switchedKeys.orders! })))

    // Verify rollback back to legacyMapping also keeps the same local IDs and weights
    await saveBitableSettings(pool, ADMIN_USER.id, { mapping: legacyMapping })
    await syncFeishuBitable(pool, runtime, ADMIN_USER, { syncPlans: true, syncOrders: true })
    const afterRollbackPlans = (await pool.query<{
      id: string
      feishu_record_id: string
      product_id: string
      total_box_qty: number
      total_qty_ton: string
      source: string
      status: string
    }>(
      `select id, feishu_record_id, product_id, total_box_qty, total_qty_ton::text, source, status
       from customer_plans where status <> 'deleted' order by feishu_record_id`,
    )).rows
    expect(afterRollbackPlans).toEqual(beforePlans)
  })

  it('fails closed when 同步产品编号 is missing and distinguishes same-name specs via Folio code', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into products (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate)
       values ('SKU-003', 'SKU-003', '黄维艺起酥油', '起酥油系列', '20kg/箱', '箱', 20, 'kg', 20.000, 50.000)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-SKU-003-CUST-001', 'SKU-003', 'CUST-001')`,
    )

    const state = {
      planRecords: [
        {
          recordId: 'recPlan16',
          fields: {
            同步客户: '塔斯汀',
            同步产品: '黄维艺起酥油',
            同步产品编号: 'FOL-P-000001',
            日期: '2026-09-01',
            同步仓库: '重庆仓',
            数量: 100,
          },
        },
        {
          recordId: 'recPlan20',
          fields: {
            同步客户: '塔斯汀',
            同步产品: '黄维艺起酥油',
            同步产品编号: 'FOL-P-000009',
            日期: '2026-09-01',
            同步仓库: '重庆仓',
            数量: 100,
          },
        },
      ] satisfies FeishuRecord[],
      orderRecords: [] as FeishuRecord[],
    }
    const runtime = { mode: 'mock' as const, openApiBaseUrl: 'https://open.feishu.cn', client: createMutableMockClient(state) }

    await saveBitableSettings(pool, ADMIN_USER.id, {
      bitableAppToken: APP_TOKEN,
      planTableId: PLAN_TABLE_ID,
      orderTableId: ORDER_TABLE_ID,
      mapping: {
        plans: {
          ...DEFAULT_PLAN_FIELD_MAPPING,
          customer: '同步客户',
          product: '同步产品编号',
          planDate: '日期',
          warehouse: '同步仓库',
          quantity: '数量',
          customerMapping: { 塔斯汀: 'CUST-001' },
          productMapping: { 'FOL-P-000001': 'SKU-001', 'FOL-P-000009': 'SKU-003' },
          warehouseMapping: { 重庆仓: 'WH-007' },
        },
        orders: {
          ...DEFAULT_ORDER_FIELD_MAPPING,
          customer: '同步客户',
          warehouse: '同步仓库',
          product: '同步产品编号',
          outboundDate: '日期',
          quantity: '数量',
          remark: '备注',
          customerMapping: { 塔斯汀: 'CUST-001' },
          productMapping: { 'FOL-P-000001': 'SKU-001', 'FOL-P-000009': 'SKU-003' },
          warehouseMapping: { 重庆仓: 'WH-007' },
        },
      },
    })

    const synced = await syncFeishuBitable(pool, runtime, ADMIN_USER, { syncPlans: true, syncOrders: false })
    expect(synced.mappingIssues).toEqual([])
    expect(synced.plansUpserted).toBe(2)

    const resolvedPlans = (await pool.query<{
      feishu_record_id: string
      product_id: string
      total_box_qty: number
      total_qty_ton: string
    }>(
      `select feishu_record_id, product_id, total_box_qty, total_qty_ton::text
       from customer_plans where status = 'active' order by feishu_record_id`,
    )).rows
    expect(resolvedPlans.map((row) => [row.feishu_record_id, row.product_id, row.total_box_qty, Number(row.total_qty_ton).toFixed(3)])).toEqual([
      ['recPlan16', 'SKU-001', 100, '1.600'],
      ['recPlan20', 'SKU-003', 100, '2.000'],
    ])

    // Blank/missing 同步产品编号 (e.g., archived or unlinked product) must fail closed and leave existing active plans untouched
    state.planRecords.push({
      recordId: 'recPlanMissingCode',
      fields: {
        同步客户: '塔斯汀',
        同步产品: '',
        同步产品编号: '',
        日期: '2026-09-01',
        同步仓库: '重庆仓',
        数量: 50,
      },
    })

    const failedSync = await syncFeishuBitable(pool, runtime, ADMIN_USER, { syncPlans: true, syncOrders: false })
    expect(failedSync.plansUpserted).toBe(0)
    expect(failedSync.plansRemoved).toBe(0)
    expect(failedSync.mappingIssues).toMatchObject([
      { table: 'plans', recordId: 'recPlanMissingCode' },
    ])
    const plansAfterFailure = (await pool.query<{ feishu_record_id: string; total_qty_ton: string }>(
      `select feishu_record_id, total_qty_ton::text from customer_plans where status = 'active' order by feishu_record_id`,
    )).rows
    expect(plansAfterFailure).toHaveLength(2)
  })
})
