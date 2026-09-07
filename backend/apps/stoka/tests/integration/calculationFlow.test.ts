// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { PLAN_CALCULATION_SEMANTICS } from '../../server/modules/calculation/calculationFreshness'
import { insertCurrentWeeklyShipmentFixture } from '../fixtures/weeklyShipments'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createCustomerOrder } from '../../server/modules/actualPickup/actualPickupService'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { createSeededTestApp } from '../fixtures/testApp'
import { setHistoricalPlanReserveFixture } from '../fixtures/historicalPlanReserve'
import { today } from '../../server/shared/dates'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

// Supply calculations in these scenarios assume a confirmed schedule with no arrivals.
// Missing-schedule behavior is covered separately by calculationServiceBaseline.test.ts.
async function confirmEmptyTransitSchedule(pool: Queryable) {
  if ((await pool.query('select id from shipment_schedule_snapshots where is_current = true')).rows.length) return
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
    values ('CALC-EMPTY-SCHEDULE', '2026-04-30', 2026, 'INV-IMPORT-TPL-AASTAR',
      'Calculation empty schedule', '{}'::jsonb, 'fixture-calc-empty', true, 'USER-ADMIN')`)
}

describe('calculation flow', () => {
  it('does not count marker-only inventory-entered shipments as pending calculation supply', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventory_snapshots')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')

    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton,
          allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, status)
       values ('INV-CALC-MARKER', 'WH-001', 'SKU-001', 16, 16, 0, 0, 0, '2026-05-31', 'normal')`,
    )
    await pool.query(
      `insert into inventory_snapshots
         (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
          safety_stock_qty_ton, balance_date, snapshot_at, source)
       values ('SNAP-CALC-MARKER', 'WH-001', 'SKU-001', 16, 0, 0, 0,
        '2026-05-31', '2026-06-01T08:00:00Z', 'shipment:SHIP-CALC-MARKER')`,
    )
    await pool.query(
      `insert into shipments
         (id, shipment_code, product_id, quantity_ton, destination_port, target_warehouse_id,
          expected_warehouse_date, expected_available_date, status, inventory_entry_snapshot_id)
       values ('SHIP-CALC-MARKER', 'SHIP-CALC-MARKER', 'SKU-001', 16, '上海', 'WH-001',
        '2026-06-01', '2026-06-01', 'planned', 'SNAP-CALC-MARKER')`,
    )
    await pool.query(
      `insert into actual_pickups
         (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status)
       values ('ORDER-CALC-MARKER', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-02', 24, 1500, 'posted')`,
    )

    await confirmEmptyTransitSchedule(pool)
    const calculation = await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const shortage = await pool.query<{ affected_qty_ton: unknown }>(
      `select affected_qty_ton
       from alerts
       where calculation_run_id = $1
         and alert_type = 'order_coverage_shortage'
         and customer_id = 'CUST-001'
         and product_id = 'SKU-001'
         and plan_model = 'iso_week_linear'`,
      [calculation.body.calculationRunId],
    )

    expect(shortage.rows.map((row) => Number(row.affected_qty_ton))).toEqual([8])
  })

  it('rejects invalid calculation dates', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/calculation/run')
      .send({ today: '2026-02-31' })
      .expect(400, { message: '计算日期必须是有效的 YYYY-MM-DD 日期' })
  })

  it('audits manual and automatic runs by run id', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const manual = await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const manualRunId = String(manual.body.calculationRunId)
    const manualLog = await pool.query(
      `select user_id, action_type, object_type, object_id, new_value
       from operation_logs
       where object_type = 'calculation_run' and object_id = $1`,
      [manualRunId],
    )
    expect(manualLog.rows[0]).toMatchObject({
      user_id: expect.any(String),
      action_type: 'run',
      object_type: 'calculation_run',
      object_id: manualRunId,
      new_value: { trigger: 'manual' },
    })
    expect((await pool.query(
      'select summary_json from calculation_runs where id = $1',
      [manualRunId],
    )).rows[0].summary_json).toMatchObject({
      planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
      runDate: '2026-06-01',
    })

    const automatic = await agent
      .post('/api/inventories')
      .send({ id: 'INV-AUTOMATIC-AUDIT', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 1 })
      .expect(201)
    const automaticRunId = String(automatic.body.calculation.calculationRunId)
    const automaticLog = await pool.query(
      `select user_id, action_type, object_type, object_id, new_value
       from operation_logs
       where object_type = 'calculation_run' and object_id = $1`,
      [automaticRunId],
    )
    expect(automaticLog.rows[0]).toMatchObject({
      user_id: expect.any(String),
      action_type: 'run',
      object_type: 'calculation_run',
      object_id: automaticRunId,
      new_value: { trigger: 'automatic' },
    })
    expect((await pool.query(
      'select summary_json from calculation_runs where id = $1',
      [automaticRunId],
    )).rows[0].summary_json).toMatchObject({
      planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
      runDate: today(),
    })
  })

  it('requires weekly cumulative supply to cover the monthly customer plan', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-MONTHLY-FIRST-DAY',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        totalQtyTon: 300,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 300 }],
      })
      .expect(201)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-MONTHLY-FIRST-DAY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 200, balanceDate: '2026-05-31' })
      .expect(201)

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const shortages = await agent.get('/api/shortages').expect(200)

    // 月计划按周线性拆分（日速率 10 吨）：库存 200 吨覆盖到第三周中途，
    // 缺口落在 6/15、6/22、6/29 三个周需求点上，总缺口仍为 100 吨。
    const rows = [...shortages.body.rows].sort(
      (left: { demand_date: unknown }, right: { demand_date: unknown }) =>
        String(left.demand_date).localeCompare(String(right.demand_date)),
    )
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row.demand_id).toContain('PLAN-SPLIT-')
    }
    expect(rows.map((row: { demand_date: unknown }) => String(row.demand_date).slice(0, 10))).toEqual([
      '2026-06-15',
      '2026-06-22',
      '2026-06-29',
    ])
    expect(rows.map((row: { shortage_qty_ton: unknown }) => Number(row.shortage_qty_ton))).toEqual([10, 70, 20])
  })

  it('persists and filters shortages for all customer plan models', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-TWO-MODELS',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        totalQtyTon: 300,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 300 }],
      })
      .expect(201)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-TWO-MODELS', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 200, balanceDate: '2026-05-31' })
      .expect(201)

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)

    const modelCounts = await pool.query<{ plan_model: string; count: string }>(
      `select plan_model, count(*)::text as count
       from shortages
       group by plan_model
       order by plan_model`,
    )
    expect(modelCounts.rows).toEqual([
      { plan_model: 'daily_linear', count: '10' },
      { plan_model: 'iso_week_linear', count: '3' },
    ])

    const legacy = await agent.get('/api/shortages?planModel=month_start_full').expect(200)
    const weekly = await agent.get('/api/shortages?planModel=iso_week_linear').expect(200)
    expect(legacy.body).toEqual(weekly.body)
    expect(legacy.body.planModel).toBe('iso_week_linear')

    const daily = await agent.get('/api/shortages?planModel=daily_linear').expect(200)
    expect(daily.body.rows).toHaveLength(10)
    expect(daily.body.rows[0]).toMatchObject({ plan_model: 'daily_linear' })
    expect(String(daily.body.rows[0].demand_date).slice(0, 10)).toBe('2026-06-21')
  })

  it('reads raw calculation result routes from the latest run and applies customer scope', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query('delete from allocations')
    await pool.query('delete from shortages')
    await pool.query('delete from alerts')
    await pool.query('delete from warehouse_replenishment_requirements')
    await pool.query('delete from coverage_period_cells')
    await pool.query('delete from calculation_runs')
    await pool.query(
      `insert into user_customer_scopes (id, user_id, customer_id)
       values ('UCS-CALC-JESSIE', 'USER-JESSIE', 'CUST-001')
       on conflict (user_id, customer_id) do nothing`,
    )
    await pool.query(
      `insert into calculation_runs (id, created_at)
       values
        ('RUN-RAW-OLD', '2026-06-01T00:00:00Z'),
        ('RUN-RAW-NEW', '2026-06-02T00:00:00Z')`,
    )
    await pool.query("update calculation_runs set summary_json = $1 where id = 'RUN-RAW-NEW'", [
      JSON.stringify({ planCalculationSemantics: PLAN_CALCULATION_SEMANTICS }),
    ])
    await pool.query(
      `insert into allocations
        (id, calculation_run_id, plan_model, demand_id, customer_id, product_id, source_type, source_id,
         source_warehouse_id, required_date, available_date, allocated_qty_ton)
       values
        ('ALLOC-OLD-IN', 'RUN-RAW-OLD', 'iso_week_linear', 'DEMAND-OLD-IN', 'CUST-001', 'SKU-001', 'inventory', 'INV-OLD-IN', 'WH-001', '2026-06-01', '2026-06-01', 1),
        ('ALLOC-NEW-IN', 'RUN-RAW-NEW', 'iso_week_linear', 'DEMAND-NEW-IN', 'CUST-001', 'SKU-001', 'inventory', 'INV-NEW-IN', 'WH-001', '2026-06-02', '2026-06-02', 2),
        ('ALLOC-NEW-OUT', 'RUN-RAW-NEW', 'iso_week_linear', 'DEMAND-NEW-OUT', 'CUST-002', 'SKU-002', 'inventory', 'INV-NEW-OUT', 'WH-001', '2026-06-02', '2026-06-02', 3)`,
    )
    await pool.query(
      `insert into shortages
        (id, calculation_run_id, plan_model, demand_id, customer_id, warehouse_id, product_id, demand_date,
         required_qty_ton, allocated_qty_ton, shortage_qty_ton, reason, risk_level, suggested_action)
       values
        ('SHORT-OLD-IN', 'RUN-RAW-OLD', 'iso_week_linear', 'DEMAND-OLD-IN', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-01', 1, 0, 1, '旧批次', 'P1', '旧批次'),
        ('SHORT-NEW-IN', 'RUN-RAW-NEW', 'iso_week_linear', 'DEMAND-NEW-IN', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-02', 2, 0, 2, '新批次', 'P1', '新批次'),
        ('SHORT-NEW-OUT', 'RUN-RAW-NEW', 'iso_week_linear', 'DEMAND-NEW-OUT', 'CUST-002', 'WH-001', 'SKU-002', '2026-06-02', 3, 0, 3, '越权客户', 'P1', '越权客户')`,
    )
    await pool.query(
      `insert into alerts
        (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id,
         affected_qty_ton, affected_date, reason, suggested_action)
       values
        ('ALERT-OLD-IN', 'RUN-RAW-OLD', 'iso_week_linear', 'plan_supply_shortage', 'P1', 'CUST-001', 'WH-001', 'SKU-001', 1, '2026-06-01', '旧批次', '旧批次'),
        ('ALERT-NEW-IN', 'RUN-RAW-NEW', 'iso_week_linear', 'plan_supply_shortage', 'P1', 'CUST-001', 'WH-001', 'SKU-001', 2, '2026-06-02', '新批次', '新批次'),
        ('ALERT-NEW-OUT', 'RUN-RAW-NEW', 'iso_week_linear', 'plan_supply_shortage', 'P1', 'CUST-002', 'WH-001', 'SKU-002', 3, '2026-06-02', '越权客户', '越权客户')`,
    )

    expect((await admin.get('/api/allocations').expect(200)).body.rows.map((row: { id: string }) => row.id).sort())
      .toEqual(['ALLOC-NEW-IN', 'ALLOC-NEW-OUT'])
    expect((await jessie.get('/api/allocations').expect(200)).body.rows.map((row: { id: string }) => row.id))
      .toEqual(['ALLOC-NEW-IN'])
    expect((await jessie.get('/api/shortages').expect(200)).body.rows.map((row: { id: string }) => row.id))
      .toEqual(['SHORT-NEW-IN'])
    expect((await jessie.get('/api/alerts').expect(200)).body.rows.map((row: { id: string }) => row.id))
      .toEqual(['ALERT-NEW-IN'])
  })

  it('takes a calculation advisory lock before refreshing result tables', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const queries: string[] = []
    const connectable = pool as Queryable & TransactionCapable
    const originalConnect = connectable.connect.bind(connectable)
    connectable.connect = async (): Promise<TransactionClient> => {
      const client = await originalConnect()
      const originalQuery = client.query.bind(client)
      client.query = (async (text: string, values?: unknown[]) => {
        queries.push(text.replace(/\s+/g, ' ').trim())
        return originalQuery(text, values)
      }) as TransactionClient['query']
      return client
    }

    try {
      await confirmEmptyTransitSchedule(pool)
      await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    } finally {
      connectable.connect = originalConnect
    }

    const lockIndex = queries.findIndex((query) => query.startsWith('select pg_advisory_xact_lock'))
    const deleteIndex = queries.findIndex((query) => query.startsWith('delete from allocations'))
    expect(lockIndex).toBeGreaterThan(-1)
    expect(deleteIndex).toBeGreaterThan(lockIndex)
  })

  it('preserves manual or locked replenishment rows and prunes only stale auto rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from warehouse_replenishment_requirements')
    await pool.query(
      `insert into calculation_runs (id, created_at)
       values ('RUN-STALE-WRR', '2026-05-01T00:00:00Z')
       on conflict (id) do nothing`,
    )
    await pool.query(
      `insert into warehouse_replenishment_requirements
        (id, calculation_run_id, plan_model, customer_id, warehouse_id, product_id,
         period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status)
       values
        ('WRR-MANUAL-KEEP', 'RUN-STALE-WRR', 'iso_week_linear', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-01', '2026-06-07', 10, 0, 10, 'manual', 'open'),
        ('WRR-LOCKED-KEEP', 'RUN-STALE-WRR', 'iso_week_linear', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-08', '2026-06-14', 20, 0, 20, 'auto', 'locked'),
        ('WRR-AUTO-STALE', 'RUN-STALE-WRR', 'iso_week_linear', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-15', '2026-06-21', 30, 0, 30, 'auto', 'open')`,
    )

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)

    const rows = await pool.query<{ id: string; source: string; status: string }>(
      `select id, source, status
       from warehouse_replenishment_requirements
       where id in ('WRR-MANUAL-KEEP', 'WRR-LOCKED-KEEP', 'WRR-AUTO-STALE')
       order by id`,
    )
    expect(rows.rows).toEqual([
      { id: 'WRR-LOCKED-KEEP', source: 'auto', status: 'locked' },
      { id: 'WRR-MANUAL-KEEP', source: 'manual', status: 'open' },
    ])
  })

  it('calculates shortage from customer plan demand with current and ship schedule', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-HN-001',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 500,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-003', splitQtyTon: 500 }],
      })
      .expect(201)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-HN-001', warehouseId: 'WH-003', productId: 'SKU-001', onHandQtyTon: 300, balanceDate: '2026-06-01' })
      .expect(201)
    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SCHEDULE-HN-001',
      lineId: 'SCHEDULE-LINE-HN-001',
      productId: 'SKU-001',
      warehouseId: 'WH-003',
      quantityTon: 100,
      scheduleYear: 2026,
      scheduleWeek: 24,
      availableDate: '2026-06-14',
      snapshotDate: '2026-06-01',
    })

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const result = await agent.get('/api/shortage-worklist?customerId=CUST-001&productId=SKU-001').expect(200)

    expect(result.body.rows).toHaveLength(1)
    expect(result.body.rows[0].customerName).toBe('塔斯汀')
    expect(result.body.rows[0].warehouseName).toBe('广州黄埔/深圳蛇口仓')
    expect(result.body.rows[0].productName).toBe('土维艺起酥油')
    expect(result.body.rows[0].requiredQtyTon).toBe('500.000')
    expect(result.body.rows[0].allocatedQtyTon).toBe('400.000')
    expect(result.body.rows[0].shortageQtyTon).toBe('100.000')
  })

  it('calculates customer plan shortage using explicitly assigned backup products across customers', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values ('CUST-A', 'CUST-A', '客户A')
       on conflict (id) do nothing`,
    )
    await pool.query(
      `update products
       set product_family = '起酥油'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
        ('PCB-SUB-TASTIEN-TWY', 'SKU-001', 'CUST-001'),
        ('PCB-SUB-A-TWY', 'SKU-001', 'CUST-A'),
        ('PCB-SUB-B-ZWY', 'SKU-002', 'CUST-002')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values
        ('PCS-SUB-TASTIEN-ZWY', 'CUST-001', 'SKU-001', 'SKU-002', 1)`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-TWY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 80, balanceDate: '2026-06-08' })
      .expect(201)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SUB-TASTIEN',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 120,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 120 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SUB-A',
        customerId: 'CUST-A',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 70,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 70 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SUB-B',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 50,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 50 }],
      })
      .expect(201)

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-09' }).expect(200)

    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(1)
    expect(shortages.body.rows[0]).toMatchObject({
      customer_id: 'CUST-001',
      product_id: 'SKU-001',
    })
    expect(Number(shortages.body.rows[0].shortage_qty_ton)).toBe(60)

    const allocations = await agent.get('/api/allocations').expect(200)
    const tastienAllocations = allocations.body.rows
      .filter((row: { customer_id: string }) => row.customer_id === 'CUST-001')
      .map((row: { product_id: string; allocated_qty_ton: string }) => ({
        productId: row.product_id,
        qtyTon: Number(row.allocated_qty_ton),
      }))
      .sort((left: { productId: string }, right: { productId: string }) => left.productId.localeCompare(right.productId))
    expect(tastienAllocations).toEqual([
      { productId: 'SKU-001', qtyTon: 30 },
      { productId: 'SKU-002', qtyTon: 30 },
    ])
  })

  it('does not substitute without an explicitly assigned backup product', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `update products
       set product_family = '起酥油'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
        ('PCB-NON-SUB-TWY', 'SKU-001', 'CUST-001'),
        ('PCB-NON-SUB-ZWY', 'SKU-002', 'CUST-001')`,
    )

    await agent.post('/api/inventories')
      .send({ id: 'INV-NON-SUB-BASE', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 0, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-NON-SUB-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 100, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-NON-SUB',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 80,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 80 }],
      })
      .expect(201)

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-09' }).expect(200)

    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(1)
    expect(shortages.body.rows[0]).toMatchObject({
      customer_id: 'CUST-001',
      product_id: 'SKU-001',
    })
    expect(Number(shortages.body.rows[0].shortage_qty_ton)).toBe(80)

    const allocations = await agent.get('/api/allocations').expect(200)
    expect(allocations.body.rows.filter((row: { customer_id: string }) => row.customer_id === 'CUST-001')).toHaveLength(0)
  })

  it('uses customer-scoped same-family substitution settings and priority', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `update products
       set product_family = '客户替代系列'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values
        ('SKU-SUB-PRIORITY', 'SKU-SUB-PRIORITY', '优先替代 SKU', '客户替代系列', '16kg/箱', 16, 62.5),
        ('SKU-SUB-OTHER-FAMILY', 'SKU-SUB-OTHER-FAMILY', '不同系列 SKU', '不同系列', '16kg/箱', 16, 62.5)`,
    )
    await pool.query(
      `insert into product_customer_bindings
        (id, product_id, customer_id)
       values
        ('PCB-SUB-SCOPE-REQ', 'SKU-001', 'CUST-001')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values
        ('PCS-SUB-SCOPE-HIGH', 'CUST-001', 'SKU-001', 'SKU-SUB-PRIORITY', 1),
        ('PCS-SUB-SCOPE-LOW', 'CUST-001', 'SKU-001', 'SKU-002', 2),
        ('PCS-SUB-SCOPE-OTHER-FAMILY', 'CUST-001', 'SKU-001', 'SKU-SUB-OTHER-FAMILY', 0)`,
    )

    await agent.post('/api/inventories')
      .send({ id: 'INV-SUB-SCOPE-BASE', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 0, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-SCOPE-HIGH', warehouseId: 'WH-001', productId: 'SKU-SUB-PRIORITY', onHandQtyTon: 60, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-SCOPE-LOW', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 60, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-SCOPE-OTHER-FAMILY', warehouseId: 'WH-001', productId: 'SKU-SUB-OTHER-FAMILY', onHandQtyTon: 100, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SUB-SCOPE',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 100,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 100 }],
      })
      .expect(201)

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-09' }).expect(200)

    const allocations = await agent.get('/api/allocations').expect(200)
    expect(allocations.body.rows
      .filter((row: { customer_id: string }) => row.customer_id === 'CUST-001')
      .map((row: { product_id: string; allocated_qty_ton: string }) => ({
        productId: row.product_id,
        qtyTon: Number(row.allocated_qty_ton),
      }))).toEqual([
      { productId: 'SKU-SUB-PRIORITY', qtyTon: 60 },
      { productId: 'SKU-002', qtyTon: 40 },
    ])

    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(0)
  })

  it('only uses explicitly assigned same-family backup products without requiring customer supply bindings', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_substitutions')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `update products
       set product_family = '指定替代系列'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values
        ('SKU-DIRECT-CALC', 'SKU-DIRECT-CALC', '显式指定替代 SKU', '指定替代系列', '16kg/箱', 16, 62.5)`,
    )
    await pool.query(
      `insert into product_customer_bindings
        (id, product_id, customer_id)
       values
        ('PCB-DIRECT-CALC-REQ', 'SKU-001', 'CUST-001')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values
        ('PCS-DIRECT-CALC-ASSIGNED', 'CUST-001', 'SKU-001', 'SKU-DIRECT-CALC', 1)`,
    )

    await agent.post('/api/inventories')
      .send({ id: 'INV-DIRECT-CALC-BASE', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 0, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-DIRECT-CALC-UNASSIGNED', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 100, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-DIRECT-CALC-ASSIGNED', warehouseId: 'WH-001', productId: 'SKU-DIRECT-CALC', onHandQtyTon: 40, balanceDate: '2026-06-08' })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-DIRECT-CALC',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 60,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 60 }],
      })
      .expect(201)

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-09' }).expect(200)

    const allocations = await agent.get('/api/allocations').expect(200)
    expect(allocations.body.rows
      .filter((row: { customer_id: string }) => row.customer_id === 'CUST-001')
      .map((row: { product_id: string; allocated_qty_ton: string }) => ({
        productId: row.product_id,
        qtyTon: Number(row.allocated_qty_ton),
      }))).toEqual([
      { productId: 'SKU-DIRECT-CALC', qtyTon: 40 },
    ])

    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(1)
    expect(shortages.body.rows[0]).toMatchObject({
      customer_id: 'CUST-001',
      product_id: 'SKU-001',
    })
    expect(Number(shortages.body.rows[0].shortage_qty_ton)).toBe(20)
  })

  it('alerts when an active customer plan becomes invalid before calculation', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-DISABLED-BINDING',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 16,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })
      .expect(201)
    await agent.delete('/api/product-customer-bindings/PCB-SKU-001-CUST-001').expect(200)

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const allocations = await agent.get('/api/allocations').expect(200)
    const alerts = await agent.get('/api/alerts').expect(200)

    expect(allocations.body.rows).toHaveLength(0)
    expect(alerts.body.rows.some((row: { alert_type: string; reason: string }) =>
      row.alert_type === 'master_data_invalid' && row.reason === '该客户未供应该产品',
    )).toBe(true)
  })

  it('uses the original plan without legacy reserve and does not borrow inventory from another warehouse', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SAFETY-001',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 100,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 100 }],
      })
      .expect(201)
    await setHistoricalPlanReserveFixture(pool, 'PLAN-SAFETY-001', 110)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SAFETY-DEFAULT', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 95, balanceDate: '2026-05-31' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SAFETY-BACKUP', warehouseId: 'WH-002', productId: 'SKU-001', onHandQtyTon: 1000, balanceDate: '2026-05-31' })
      .expect(201)

    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const result = await agent.get('/api/shortage-worklist?customerId=CUST-001&productId=SKU-001').expect(200)
    const allocations = await agent.get('/api/allocations').expect(200)

    expect(result.body.rows).toHaveLength(1)
    expect(result.body.rows[0].requiredQtyTon).toBe('100.000')
    expect(result.body.rows[0].allocatedQtyTon).toBe('95.000')
    expect(result.body.rows[0].shortageQtyTon).toBe('5.000')
    expect(
      allocations.body.rows.map((row: { source_warehouse_id: string; allocated_qty_ton: string }) => ({
        warehouseId: row.source_warehouse_id,
        quantityTon: Number(row.allocated_qty_ton),
      })),
    ).toEqual([{ warehouseId: 'WH-001', quantityTon: 95 }])
  })

  it('creates runway, overstock and replenishment requirements', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.patch('/api/parameters/alert_runway_warning_days').send({ value: 14 }).expect(200)
    await agent.patch('/api/parameters/alert_runway_critical_days').send({ value: 7 }).expect(200)
    await agent.patch('/api/parameters/overstock_dos_threshold_days').send({ value: 50 }).expect(200)
    await agent.patch('/api/parameters/demand_consumption_lookback_days').send({ value: 30 }).expect(200)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-RUNWAY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100, balanceDate: '2026-04-30' })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-OVERSTOCK', warehouseId: 'WH-003', productId: 'SKU-001', onHandQtyTon: 600, balanceDate: '2026-04-30' })
      .expect(201)
    await createCustomerOrder(pool, 'USER-ADMIN', {
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      outboundDate: '2026-04-30',
      qtyTon: 480,
    })
    await createCustomerOrder(pool, 'USER-ADMIN', {
      customerId: 'CUST-001',
      warehouseId: 'WH-003',
      productId: 'SKU-001',
      outboundDate: '2026-04-30',
      qtyTon: 8,
    })
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-FUTURE-QUOTA',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 64,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 64 }],
      })
      .expect(201)
    await confirmEmptyTransitSchedule(pool)
    await agent.post('/api/calculation/run').send({ today: '2026-05-01' }).expect(200)

    const alerts = await agent.get('/api/alerts').expect(200)
    expect(alerts.body.rows.some((row: { alert_type: string; risk_level: string }) =>
      row.alert_type === 'inventory_runway' && row.risk_level === 'P0',
    )).toBe(true)
    expect(alerts.body.rows.some((row: { alert_type: string }) => row.alert_type === 'overstock')).toBe(true)
    const requirements = await pool.query<{ demand_id: string; source: string }>(
      'select demand_id, source from warehouse_replenishment_requirements',
    )
    expect(requirements.rows.some((row) => row.demand_id === 'PLAN-SPLIT' || row.source === 'auto')).toBe(true)
  })
})
