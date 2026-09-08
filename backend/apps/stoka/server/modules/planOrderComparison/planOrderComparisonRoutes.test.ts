import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql.js'
import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import { createPlanOrderComparisonRoutes } from './planOrderComparisonRoutes.js'
import { feishuBitableSourceKey, parseFieldMapping } from '../feishuBitable/feishuBitableContract.js'

async function createTestApp() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.none(schemaSql)
  // pg-mem can incorrectly use these partial query indexes for parameterized
  // `source` predicates and hide matching non-null Feishu rows.
  db.public.none('drop index if exists idx_customer_plans_feishu_record_id')
  db.public.none('drop index if exists idx_actual_pickups_feishu_record_id')
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.pool = pool
    request.currentUser = {
      id: 'USER-PLANNER',
      username: 'planner',
      displayName: '计划员',
      role: 'planner',
    }
    next()
  })
  app.use('/api', createPlanOrderComparisonRoutes())

  await pool.query(
    `insert into users (id, username, display_name, role, password_hash, status)
     values ('USER-PLANNER', 'planner', '计划员', 'planner', 'hash', 'active')`,
  )
  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ('CUST-1', 'C001', '塔斯汀'),
            ('CUST-2', 'C002', '正新鸡排')`,
  )
  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
     values ('PROD-1', 'P001', '起酥油', '油脂', '10kg/箱', 0.01, 'active')`,
  )
  await pool.query(
    `insert into warehouses
       (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ('WH-1', 'WH001', '华南仓', '黄埔', '华南', '星双耀港口大仓', 'active')`,
  )
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     values ('PCB-1', 'PROD-1', 'CUST-1'),
            ('PCB-2', 'PROD-1', 'CUST-2')`,
  )
  await pool.query(
    `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date,
        total_qty_ton, total_box_qty, planning_buffer_pct, total_buffered_qty_ton,
        total_buffer_extra_qty_ton, source, status)
     values ('PLAN-EXPIRED', 'CUST-1', 'PROD-1', '2026-05-01', '2026-05-31',
             310, 31000, 120, 372, 62, 'manual', 'active'),
            ('PLAN-OTHER', 'CUST-2', 'PROD-1', '2026-05-01', '2026-05-31',
             999, 99900, 120, 1198.8, 199.8, 'manual', 'active')`,
  )
  await pool.query(
    `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton,
        split_box_qty, buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
     values ('SPLIT-EXPIRED', 'PLAN-EXPIRED', 'CUST-1', 'WH-1', 'PROD-1',
             310, 31000, 372, 37200, 62),
            ('SPLIT-OTHER', 'PLAN-OTHER', 'CUST-2', 'WH-1', 'PROD-1',
             999, 99900, 1198.8, 119880, 199.8)`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
     values ('ORDER-PAST', 'CUST-1', 'WH-1', 'PROD-1', '2026-05-07', 80, 8000, 'posted', 'manual'),
            ('ORDER-CANCELLED', 'CUST-1', 'WH-1', 'PROD-1', '2026-05-08', 50, 5000, 'cancelled', 'manual'),
            ('ORDER-OTHER', 'CUST-2', 'WH-1', 'PROD-1', '2026-05-07', 999, 99900, 'posted', 'manual')`,
  )
  const appToken = 'bascn-plan-comparison-test'
  const planTableId = 'tbl-plan-comparison-plans'
  const orderTableId = 'tbl-plan-comparison-orders'
  await pool.query(
    `insert into feishu_bitable_settings
       (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
     values ('default', $1, $2, $3, '{}'::jsonb)
     on conflict (id) do update set
       bitable_app_token = excluded.bitable_app_token,
       plan_table_id = excluded.plan_table_id,
       order_table_id = excluded.order_table_id`,
    [appToken, planTableId, orderTableId],
  )
  await pool.query(
    `update customer_plans
     set source = $1, feishu_record_id = id`,
    [feishuBitableSourceKey(appToken, planTableId, parseFieldMapping(null).plans)],
  )
  await pool.query(
    `update actual_pickups
     set source = $1, feishu_record_id = id`,
    [feishuBitableSourceKey(appToken, orderTableId, parseFieldMapping(null).orders)],
  )

  const server = await createListeningTestServer(app)
  return { pool, server }
}

describe('Stoka plan-order comparison routes', () => {
  it('compares expired active plans with historical posted orders by selected plan model', async () => {
    const { server } = await createTestApp()

    const response = await request(server)
      .get('/api/plan-order-comparison')
      .query({
        customerId: 'CUST-1',
        from: '2026-05-01',
        to: '2026-05-31',
        grain: 'week',
        planModel: 'iso_week_linear',
      })
      .expect(200)

    expect(response.body).toMatchObject({
      customerId: 'CUST-1',
      from: '2026-05-01',
      to: '2026-05-31',
      grain: 'week',
      planModel: 'iso_week_linear',
      planModelLabel: '周线性',
      summary: {
        plannedQtyTon: '310.000',
        orderQtyTon: '80.000',
        varianceQtyTon: '-230.000',
        fillRatePct: 25.8,
        rowCount: 1,
      },
    })
    expect(response.body.periods.map((period: { key: string }) => period.key)).toEqual([
      '2026-04-27',
      '2026-05-04',
      '2026-05-11',
      '2026-05-18',
      '2026-05-25',
    ])
    expect(response.body.rows).toHaveLength(1)
    expect(response.body.rows[0]).toMatchObject({
      productId: 'PROD-1',
      productName: '起酥油',
      warehouseId: 'WH-1',
      warehouseName: '华南仓',
    })
    expect(response.body.rows[0].cells['2026-04-27']).toMatchObject({
      plannedQtyTon: '30.000',
      orderQtyTon: '0.000',
      varianceQtyTon: '-30.000',
      fillRatePct: 0,
      uncoveredPlannedQtyTon: '30.000',
      status: 'no_order',
      orderCount: 0,
      planCount: 1,
    })
    expect(response.body.rows[0].cells['2026-05-04']).toMatchObject({
      plannedQtyTon: '70.000',
      orderQtyTon: '80.000',
      varianceQtyTon: '10.000',
      fillRatePct: 114.3,
      uncoveredPlannedQtyTon: '0.000',
      status: 'over_ordered',
      orderCount: 1,
      planCount: 1,
    })
    expect(response.body.rows[0].cells['2026-05-04'].orders).toEqual([
      {
        id: 'ORDER-PAST',
        customerId: 'CUST-1',
        customerName: '塔斯汀',
        outboundDate: '2026-05-07',
        qtyTon: '80.000',
      },
    ])
  })

  it('aggregates all accessible customers when no customer is selected', async () => {
    const { server } = await createTestApp()

    const response = await request(server)
      .get('/api/plan-order-comparison')
      .query({
        from: '2026-05-01',
        to: '2026-05-31',
        grain: 'week',
        planModel: 'iso_week_linear',
      })
      .expect(200)

    expect(response.body).toMatchObject({
      customerId: null,
      summary: {
        plannedQtyTon: '1309.000',
        orderQtyTon: '1079.000',
        varianceQtyTon: '-230.000',
        fillRatePct: 82.4,
        rowCount: 1,
      },
    })
    expect(response.body.rows[0].cells['2026-05-04'].orders).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'ORDER-PAST', customerId: 'CUST-1', customerName: '塔斯汀', qtyTon: '80.000' }),
      expect.objectContaining({ id: 'ORDER-OTHER', customerId: 'CUST-2', customerName: '正新鸡排', qtyTon: '999.000' }),
    ]))
  })

  it('rejects retired month aggregation', async () => {
    const { server } = await createTestApp()
    const response = await request(server).get('/api/plan-order-comparison')
      .query({ customerId: 'CUST-1', from: '2026-05-01', to: '2026-05-31', grain: 'month' })
      .expect(400)
    expect(response.text).toContain('对比汇总方式只能是 week 或 day')
  })

  it('asks to shorten long weekly ranges', async () => {
    const { server } = await createTestApp()

    const response = await request(server)
      .get('/api/plan-order-comparison')
      .query({
        customerId: 'CUST-1',
        from: '2026-06-01',
        to: '2026-08-31',
        grain: 'week',
      })
      .expect(400)

    expect(response.text).toContain('按周最多展示 13 个自然周；当前范围跨 14 周，请缩短日期。')
  })

  it('rejects comparison reads outside the user customer scope', async () => {
    const { pool, server } = await createTestApp()

    await pool.query(
      `insert into user_customer_scopes (id, user_id, customer_id)
       values ('SCOPE-1', 'USER-PLANNER', 'CUST-1')`,
    )

    await request(server)
      .get('/api/plan-order-comparison')
      .query({
        customerId: 'CUST-2',
        from: '2026-05-01',
        to: '2026-05-31',
      })
      .expect(403)
  })

  it('limits all-customer comparison to the user customer scope', async () => {
    const { pool, server } = await createTestApp()

    await pool.query(
      `insert into user_customer_scopes (id, user_id, customer_id)
       values ('SCOPE-1', 'USER-PLANNER', 'CUST-1')`,
    )

    const response = await request(server)
      .get('/api/plan-order-comparison')
      .query({
        from: '2026-05-01',
        to: '2026-05-31',
        grain: 'week',
        planModel: 'iso_week_linear',
      })
      .expect(200)

    expect(response.body.summary).toMatchObject({
      plannedQtyTon: '310.000',
      orderQtyTon: '80.000',
    })
    expect(response.body.rows[0].cells['2026-05-04'].orders).toEqual([
      expect.objectContaining({ customerId: 'CUST-1', customerName: '塔斯汀', qtyTon: '80.000' }),
    ])
  })
})
