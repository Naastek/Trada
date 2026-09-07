import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql'
import { createListeningTestServer } from '../../../tests/fixtures/testApp'
import { PLAN_CALCULATION_SEMANTICS } from '../calculation/calculationFreshness'
import { createCoverageRoutes } from './coverageRoutes'

async function createTestApp() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'to_char',
    args: ['date', 'text'] as never,
    returns: 'text' as never,
    implementation: (value: Date, format: string) => {
      if (format !== 'YYYY-MM-DD') throw new Error('Unsupported test date format')
      return value.toISOString().slice(0, 10)
    },
  })
  db.public.none(schemaSql)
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
  app.use('/api', createCoverageRoutes())

  await pool.query(
    `insert into users (id, username, display_name, role, password_hash, status)
     values ('USER-PLANNER', 'planner', '计划员', 'planner', 'hash', 'active')`,
  )
  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ('CUST-1', 'C001', '塔斯汀')`,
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
    `insert into shipment_schedule_snapshots
       (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
        file_sha256, is_current, confirmed_by)
     values ('COVERAGE-ROUTES-EMPTY-SCHEDULE', '2026-05-04', 2026, 'COVERAGE-ROUTES-TEMPLATE',
       'Coverage routes empty schedule', '{}'::jsonb, 'fixture-coverage-routes-empty', true, 'USER-PLANNER')`,
  )
  await pool.query(
    "insert into calculation_runs (id, triggered_by, summary_json) values ('RUN-1', 'USER-PLANNER', $1::jsonb)",
    [JSON.stringify({ planCalculationSemantics: PLAN_CALCULATION_SEMANTICS })],
  )
  await pool.query(
    `insert into shortages
       (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id, demand_date,
        required_qty_ton, allocated_qty_ton, shortage_qty_ton, reason, risk_level, suggested_action)
     values
       ('SHORT-1', 'RUN-1', 'PLAN-1', 'CUST-1', 'WH-1', 'PROD-1', '2026-05-10',
        100, 40, 60, '当前库存不足', 'P1', '补充未来供应')`,
  )

  const server = await createListeningTestServer(app)
  return { pool, server }
}

describe('Stoka coverage routes', () => {
  it('rejects historical calculation reads and edits without changing shortage records', async () => {
    const { pool, server } = await createTestApp()
    await pool.query("update calculation_runs set summary_json = '{}'::jsonb where id = 'RUN-1'")
    const before = await pool.query("select owner, status from shortages where id = 'SHORT-1'")

    await request(server).get('/api/coverage/overview?asOf=2026-05-04').expect(409)
    await request(server).patch('/api/shortage-worklist/SHORT-1')
      .send({ owner: 'Ada', status: 'in_progress' }).expect(409)

    const after = await pool.query("select owner, status from shortages where id = 'SHORT-1'")
    expect(after.rows).toEqual(before.rows)
    const logs = await pool.query("select id from operation_logs where object_id = 'SHORT-1'")
    expect(logs.rows).toHaveLength(0)
  })

  it('defaults the coverage overview to warehouse SKU rows', async () => {
    const { pool, server } = await createTestApp()

    await pool.query(
      `insert into warehouse_replenishment_requirements
         (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id,
          period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton)
       values
         ('REQ-1', 'RUN-1', 'PLAN-1', 'CUST-1', 'WH-1', 'PROD-1',
          '2026-05-04', '2026-05-10', 100, 40, 60)`,
    )

    const response = await request(server)
      .get('/api/coverage/overview?asOf=2026-05-04')
      .expect(200)

    expect(response.body.rows[0]).toMatchObject({
      rowKey: 'WH-1::PROD-1',
      labelPrimary: '华南仓',
      labelSecondary: '起酥油',
      customerId: null,
      warehouseId: 'WH-1',
      productId: 'PROD-1',
    })
    expect(response.body.rows[0].cells.this_week).toMatchObject({
      lens: 'warehouse_product',
      rowKey: 'WH-1::PROD-1',
      requiredQtyTon: '100.000',
      allocatedQtyTon: '40.000',
      shortageQtyTon: '60.000',
    })
  })

  it('updates shortage worklist ownership and status with an operation log', async () => {
    const { pool, server } = await createTestApp()

    const response = await request(server)
      .patch('/api/shortage-worklist/SHORT-1')
      .send({ owner: 'Ada', status: 'in_progress' })
      .expect(200)

    expect(response.body.row).toMatchObject({
      id: 'SHORT-1',
      owner: 'Ada',
      status: 'in_progress',
      suggestedAction: '补充未来供应',
    })

    const shortage = await pool.query('select owner, status from shortages where id = $1', ['SHORT-1'])
    expect(shortage.rows[0]).toEqual({ owner: 'Ada', status: 'in_progress' })

    const logs = await pool.query(
      `select user_id, action_type, object_type, object_id, new_value
     from operation_logs
     where object_id = $1`,
      ['SHORT-1'],
    )
    expect(logs.rows).toHaveLength(1)
    expect(logs.rows[0]).toMatchObject({
      user_id: 'USER-PLANNER',
      action_type: 'shortage_worklist_update',
      object_type: 'shortage',
      object_id: 'SHORT-1',
    })
    expect(logs.rows[0].new_value).toMatchObject({ owner: 'Ada', status: 'in_progress' })
  })
})
