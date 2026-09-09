import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql.js'
import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import type { Role } from '../../shared/types.js'
import { feishuBitableSourceKey, parseFieldMapping } from '../feishuBitable/feishuBitableContract.js'
import { createPlanAnalysisRoutes } from './planAnalysisRoutes.js'
import { getPlanAnalysis } from './planAnalysisService.js'

async function createTestApp(role: Role = 'planner', denyOrders = false) {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'to_char',
    args: ['date', 'text'] as never,
    returns: 'text' as never,
    implementation: (date: Date) => date.toISOString().slice(0, 10),
  })
  db.public.none(schemaSql)
  db.public.none('drop index if exists idx_customer_plans_feishu_record_id')
  db.public.none('drop index if exists idx_actual_pickups_feishu_record_id')
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  const app = express()
  app.use((req, _res, next) => {
    req.pool = pool
    req.currentUser = { id: 'USER-1', username: 'planner', displayName: '计划员', role }
    next()
  })
  app.use('/api', createPlanAnalysisRoutes())
  app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    void _next
    res.status(error.status ?? 500).json({ message: error.message })
  })

  await pool.query(
    `insert into users (id, username, display_name, role, password_hash, status)
     values ('USER-1', 'planner', '计划员', $1, 'hash', 'active')`,
    [role],
  )
  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ('C1', 'C001', '客户甲'), ('C2', 'C002', '客户乙')`,
  )
  await pool.query(
    `insert into user_customer_scopes (id, user_id, customer_id)
     values ('SCOPE-1', 'USER-1', 'C1')`,
  )
  if (denyOrders) {
    await pool.query(
      `insert into user_permission_overrides (id, user_id, permission_key, effect)
       values ('DENY-ORDER', 'USER-1', 'entry.outbound_registration.read', 'deny')`,
    )
  }
  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status)
     values ('P1', 'P001', '产品甲', '品类', '10kg/箱', 10, 0.01, 'active'),
            ('P2', 'P002', '产品乙', '品类', '10kg/箱', 10, 0.01, 'active')`,
  )
  await pool.query(
    `insert into warehouses
       (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ('W1', 'W001', '华东仓', '上海', '华东', '星双耀港口大仓', 'active')`,
  )
  const mapping = parseFieldMapping(null)
  const currentPlanSource = feishuBitableSourceKey('app-current', 'table-plan', mapping.plans)
  const currentOrderSource = feishuBitableSourceKey('app-current', 'table-order', mapping.orders)
  await pool.query(
    `insert into feishu_bitable_settings
       (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
     values ('default', 'app-current', 'table-plan', 'table-order', $1::jsonb)`,
    [JSON.stringify(mapping)],
  )
  await pool.query(
    `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton,
        total_box_qty, source, status, feishu_record_id)
     values ('LATEST', 'C1', 'P1', '2026-05-01', '2026-05-31', 200, 20000, $1, 'active', 'LATEST'),
            ('OLD-SOURCE', 'C1', 'P1', '2026-05-01', '2026-05-31', 900, 90000, 'feishu-bitable:old', 'active', 'OLD-SOURCE')`,
    [currentPlanSource],
  )
  await pool.query(
    `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
     values ('LATEST-S', 'LATEST', 'C1', 'W1', 'P1', 200, 20000),
            ('OLD-S', 'OLD-SOURCE', 'C1', 'W1', 'P1', 900, 90000)`,
  )
  const frozenRows = [{
    month: '2026-05', customerId: 'C1', customerCode: 'C001', customerName: '客户甲',
    productId: 'P1', productCode: 'P001', productName: '产品甲',
    warehouseId: 'W1', warehouseCode: 'W001', warehouseName: '华东仓', planQtyTon: 100,
    planDetails: [{
      planId: 'FROZEN-PLAN', splitId: 'FROZEN-SPLIT', sourceKey: currentPlanSource,
      sourceRecordId: 'REC-FROZEN', planStartDate: '2026-05-01', planEndDate: '2026-05-31', qtyTon: 100,
    }],
  }]
  const staleSourceRows = frozenRows.map((row) => ({ ...row, planQtyTon: 777 }))
  await pool.query(
    `insert into plan_analysis_month_baselines
       (month, state, source_key, captured_business_date, captured_at, frozen_at, row_count, rows_json)
     values ('2026-05-01', 'frozen', $1, '2026-04-30',
             '2026-04-30T09:00:00Z', '2026-05-01T09:00:00Z', 1, $2::jsonb),
            ('2026-05-01', 'frozen', 'feishu-bitable:old', '2026-04-30',
             '2026-04-30T08:00:00Z', '2026-05-01T08:00:00Z', 1, $3::jsonb)`,
    [currentPlanSource, JSON.stringify(frozenRows), JSON.stringify(staleSourceRows)],
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
     values ('O1', 'C1', 'W1', 'P1', '2026-05-02', 100, 10000, 'posted', $1, 'REC-O1'),
            ('O2', 'C1', 'W1', 'P1', '2026-05-20', 50, 5000, 'posted', $1, 'REC-O2'),
            ('UNPLANNED', 'C1', 'W1', 'P2', '2026-05-10', 20, 2000, 'posted', $1, 'REC-O3'),
            ('OTHER-CUSTOMER', 'C2', 'W1', 'P1', '2026-05-10', 700, 70000, 'posted', $1, 'REC-O4'),
            ('OLD-ORDER', 'C1', 'W1', 'P1', '2026-05-10', 900, 90000, 'posted', 'feishu-bitable:old', 'REC-OLD')`,
    [currentOrderSource],
  )
  return { pool, currentPlanSource, server: await createListeningTestServer(app) }
}

describe('plan analysis API', () => {
  it('uses frozen original plans, posted outbound-date orders, fixed atomic accuracy and customer/source scope', async () => {
    const { pool, currentPlanSource, server } = await createTestApp()
    const response = await request(server)
      .get('/api/plan-analysis?fromMonth=2026-05&toMonth=2026-05&customerId=C1&customerId=C1&productId=P1&productId=P2&warehouseId=W1&warehouseId=W1')
      .expect(200)

    expect(response.body).toMatchObject({
      planBasis: 'original_100_percent',
      orderDateBasis: 'outbound_date',
      accuracyFormula: 'max(0,1-sum(abs(order-plan))/sum(plan))*100',
    })
    expect(response.body.rows).toHaveLength(2)
    expect(response.body.rows[0]).toMatchObject({
      month: '2026-05', customerId: 'C1', productId: 'P1', warehouseId: 'W1',
      planQtyTon: '100.000', orderQtyTon: '150.000', varianceQtyTon: '50.000',
      absoluteErrorQtyTon: '50.000', attainmentRatePct: 150, accuracyRatePct: 50,
      status: 'over_ordered', baseline: { mode: 'frozen_month_start', sourceKey: currentPlanSource, warning: null },
    })
    expect(response.body.rows[0].orderDetails.map((row: { orderId: string }) => row.orderId)).toEqual(['O1', 'O2'])
    expect(response.body.rows[1]).toMatchObject({
      productId: 'P2', planQtyTon: '0.000', orderQtyTon: '20.000',
      attainmentRatePct: null, accuracyRatePct: null, status: 'unplanned_order',
    })

    await pool.query("update customer_plans set total_qty_ton = 800 where id = 'LATEST'")
    const stable = await request(server)
      .get('/api/plan-analysis?fromMonth=2026-05&toMonth=2026-05')
      .expect(200)
    expect(stable.body.rows[0].planQtyTon).toBe('100.000')
    const inProgress = await getPlanAnalysis(pool, { fromMonth: '2026-05', toMonth: '2026-05' }, {
      id: 'USER-1', username: 'planner', displayName: '计划员', role: 'planner',
    }, '2026-05-15')
    expect(inProgress.rows.find((row) => row.productId === 'P1')?.accuracyRatePct).toBeNull()
  })

  it('requires both plan and order read grants and rejects an out-of-scope customer', async () => {
    const denied = await createTestApp('planner', true)
    await request(denied.server).get('/api/plan-analysis?fromMonth=2026-05&toMonth=2026-05').expect(403)

    const scoped = await createTestApp()
    await request(scoped.server)
      .get('/api/plan-analysis?fromMonth=2026-05&toMonth=2026-05&customerId=C2')
      .expect(403)
  })


  it('caps the combined filtered plan and order source detail volume', async () => {
    const { pool } = await createTestApp()
    await expect(getPlanAnalysis(pool, { fromMonth: '2026-05', toMonth: '2026-05' }, {
      id: 'USER-1', username: 'planner', displayName: '计划员', role: 'planner',
    }, '2026-06-01', 3)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('计划与订单明细过多'),
    })
  })


  it('returns a configuration conflict when either current Feishu source is missing', async () => {
    const { pool, server } = await createTestApp()
    await pool.query("update feishu_bitable_settings set order_table_id = null where id = 'default'")
    const response = await request(server)
      .get('/api/plan-analysis?fromMonth=2026-05&toMonth=2026-05')
      .expect(409)
    expect(response.body.message).toContain('计划与订单飞书来源')
  })

  it('rejects invalid and overlong month ranges instead of truncating results', async () => {
    const { server } = await createTestApp()
    await request(server).get('/api/plan-analysis?fromMonth=2026-13&toMonth=2026-05').expect(400)
    await request(server).get('/api/plan-analysis?fromMonth=2025-01&toMonth=2027-01').expect(400)
  })
})
