// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { PLAN_CALCULATION_SEMANTICS } from '../../server/modules/calculation/calculationFreshness'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { today } from '../../server/shared/dates'
import { coveragePeriods } from '../../server/modules/coverage/coverageService'
import { deleteCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

describe('coverage redesigned read model', () => {
  it('automatically refreshes coverage read model after customer plan data changes', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const runDate = today()

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-AUTO-CALC',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: runDate,
        planEndDate: runDate,
        totalQtyTon: 24,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
      })
      .expect(201)

    const runs = await pool.query<{ count: string }>('select count(*)::text as count from calculation_runs')
    expect(Number(runs.rows[0]?.count ?? 0)).toBe(1)

    const overview = await agent.get('/api/coverage/overview?lens=customer_product').expect(200)
    expect(overview.body.calculationRunId).toEqual(expect.stringMatching(/^RUN-/))
    const customerSku = overview.body.rows.find((row: { rowKey: string }) => row.rowKey === 'CUST-001::SKU-001')
    expect(customerSku).toMatchObject({
      customerId: 'CUST-001',
      productId: 'SKU-001',
      cells: {
        this_week: expect.objectContaining({ requiredQtyTon: '24.000', shortageQtyTon: '24.000' }),
      },
    })

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-AUTO-CALC',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 30,
        balanceDate: runDate,
      })
      .expect(201)

    const recalculatedRuns = await pool.query<{ count: string }>('select count(*)::text as count from calculation_runs')
    expect(Number(recalculatedRuns.rows[0]?.count ?? 0)).toBe(2)

    const refreshedOverview = await agent.get('/api/coverage/overview?lens=customer_product').expect(200)
    const refreshedCustomerSku = refreshedOverview.body.rows.find((row: { rowKey: string }) => row.rowKey === 'CUST-001::SKU-001')
    expect(refreshedCustomerSku).toMatchObject({
      cells: {
        this_week: expect.objectContaining({ allocatedQtyTon: '24.000', shortageQtyTon: '0.000' }),
      },
    })
  })

  it('clears warehouse SKU coverage when the last customer plan demand is deleted', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const runDate = today()

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-CLEAR-WAREHOUSE-SKU',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: runDate,
        planEndDate: runDate,
        totalQtyTon: 24,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
      })
      .expect(201)

    const initialOverview = await agent.get('/api/coverage/overview?lens=warehouse_product').expect(200)
    const initialWarehouseSku = initialOverview.body.rows.find((row: { rowKey: string }) => row.rowKey === 'WH-001::SKU-001')
    expect(initialWarehouseSku?.cells?.this_week).toMatchObject({
      requiredQtyTon: '24.000',
      allocatedQtyTon: '0.000',
      shortageQtyTon: '24.000',
    })

    await agent.delete('/api/customer-plans/PLAN-CLEAR-WAREHOUSE-SKU').expect(410)
    // Source synchronization owns deletion; keep coverage cleanup tested through that internal service.
    await deleteCustomerPlan(pool, 'USER-ADMIN', 'PLAN-CLEAR-WAREHOUSE-SKU')
    await agent.post('/api/calculation/run').send({}).expect(200)

    const activePlans = await pool.query<{ count: string }>(
      "select count(*)::text as count from customer_plans where status = 'active'",
    )
    const requirements = await pool.query<{ count: string }>(
      'select count(*)::text as count from warehouse_replenishment_requirements',
    )
    const refreshedOverview = await agent.get('/api/coverage/overview?lens=warehouse_product').expect(200)

    expect(Number(activePlans.rows[0]?.count ?? 0)).toBe(0)
    expect(Number(requirements.rows[0]?.count ?? 0)).toBe(0)
    expect(refreshedOverview.body.rows).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rowKey: 'WH-001::SKU-001' }),
      ]),
    )
  })

  it('ignores stale warehouse SKU snapshots when current demand sources are empty', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query(
      `insert into calculation_runs (id, created_at)
       values
         ('RUN-STALE-WAREHOUSE-SKU', '2026-06-01T00:00:00.000Z'),
         ('RUN-LATEST-EMPTY-DEMAND', '2026-06-05T00:00:00.000Z')`,
    )
    await pool.query("update calculation_runs set summary_json = $1 where id = 'RUN-LATEST-EMPTY-DEMAND'", [
      JSON.stringify({ planCalculationSemantics: PLAN_CALCULATION_SEMANTICS }),
    ])
    await pool.query(
      `insert into warehouse_replenishment_requirements
        (id, calculation_run_id, customer_id, warehouse_id, product_id,
         period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status)
       values
        ('WRR-STALE-WAREHOUSE-SKU', 'RUN-STALE-WAREHOUSE-SKU', 'CUST-001', 'WH-001', 'SKU-001',
         '2026-06-01', '2026-06-07', 127, 0, 127, 'auto', 'open')`,
    )
    await pool.query(
      `insert into coverage_period_cells
        (id, calculation_run_id, period_key, period_label, period_start, period_end, lens, row_key,
         row_label_primary, row_label_secondary, warehouse_id, product_id,
         required_qty_ton, allocated_qty_ton, shortage_qty_ton, coverage_percent,
         open_alert_count, total_alert_count, status)
       values
        ('COV-STALE-WAREHOUSE-SKU', 'RUN-LATEST-EMPTY-DEMAND',
         'this_week', '本周 (W23)', '2026-06-01', '2026-06-07', 'warehouse_product', 'WH-001::SKU-001',
         '上海仓', '土维艺起酥油', 'WH-001', 'SKU-001',
         127, 0, 127, 0, 0, 0, 'missing')`,
    )

    const activePlans = await pool.query<{ count: string }>(
      "select count(*)::text as count from customer_plans where status = 'active'",
    )
    const futureOrders = await pool.query<{ count: string }>(
      "select count(*)::text as count from actual_pickups where status = 'posted' and outbound_date >= '2026-06-05'",
    )
    const overview = await agent.get('/api/coverage/overview?lens=warehouse_product').expect(200)

    expect(Number(activePlans.rows[0]?.count ?? 0)).toBe(0)
    expect(Number(futureOrders.rows[0]?.count ?? 0)).toBe(0)
    expect(overview.body.rows).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rowKey: 'WH-001::SKU-001' }),
      ]),
    )
  })

  it('persists four-period customer SKU coverage cells and exposes overview, drill, and shortage worklist APIs', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-COVERAGE-THIS-WEEK',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-05-08',
        planEndDate: '2026-05-08',
        totalQtyTon: 24,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-COVERAGE-NEXT-WEEK',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-05-12',
        planEndDate: '2026-05-12',
        totalQtyTon: 32,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 32 }],
      })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-05-07' }).expect(200)

    const cells = await pool.query<{ period_key: string; lens: string; row_key: string }>(
      `select period_key, lens, row_key
       from coverage_period_cells
       where lens = 'customer_product'
       order by period_key`,
    )
    expect(cells.rows.map((row) => row.period_key)).toEqual(
      expect.arrayContaining(['this_week', 'next_week', 'this_month', 'next_month']),
    )

    const overview = await agent.get('/api/coverage/overview?lens=customer_product&asOf=2026-05-07').expect(200)
    expect(overview.body.periods.map((period: { key: string }) => period.key)).toEqual([
      'this_week',
      'next_week',
      'this_month',
      'next_month',
    ])
    const customerSku = overview.body.rows.find((row: { rowKey: string }) => row.rowKey === 'CUST-001::SKU-001')
    expect(customerSku).toMatchObject({
      customerId: 'CUST-001',
      productId: 'SKU-001',
      cells: {
        this_week: expect.objectContaining({ shortageQtyTon: expect.any(String), status: expect.any(String) }),
        next_week: expect.objectContaining({ shortageQtyTon: expect.any(String), status: expect.any(String) }),
        next_month: expect.objectContaining({ shortageQtyTon: '0.000', status: 'none' }),
      },
    })

    await pool.query(
      `insert into alerts
        (id, calculation_run_id, alert_type, risk_level, customer_id, warehouse_id, product_id,
         affected_qty_ton, affected_date, reason, suggested_action)
       values ('ALERT-OUTSIDE-PERIOD', $1, 'plan_supply_shortage', 'P1', 'CUST-001', 'WH-001', 'SKU-001',
         10, '2026-06-10', '其它周期预警', '稍后处理')`,
      [overview.body.calculationRunId],
    )

    const drillParams = new URLSearchParams({
      lens: 'customer_product',
      periodKey: 'this_week',
      rowKey: 'CUST-001::SKU-001',
      asOf: '2026-05-07',
    })
    const drill = await agent
      .get(`/api/coverage/drill?${drillParams}`)
      .expect(200)
    expect(drill.body.context).toMatchObject({ customerId: 'CUST-001', productId: 'SKU-001' })
    expect(drill.body.demands.length).toBeGreaterThan(0)
    expect(drill.body.replenishmentRequirements).toBeInstanceOf(Array)
    expect(drill.body.period).toMatchObject({ start: '2026-05-04', end: '2026-05-10' })
    expect(drill.body.alerts).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'ALERT-OUTSIDE-PERIOD' })]),
    )

    const warehouseOverview = await agent.get('/api/coverage/overview?lens=warehouse_product&asOf=2026-05-07').expect(200)
    const warehouseSku = warehouseOverview.body.rows.find((row: { productId: string }) => row.productId === 'SKU-001')
    expect(warehouseSku).toBeTruthy()
    await pool.query(
      `insert into alerts
        (id, calculation_run_id, alert_type, risk_level, customer_id, warehouse_id, product_id,
         affected_qty_ton, affected_date, reason, suggested_action)
       values ('ALERT-WAREHOUSE-LENS-PRODUCT-ONLY', $1, 'plan_supply_shortage', 'P1', 'CUST-001', 'WH-001', 'SKU-001',
         10, '2026-05-08', '客户维度预警', '按客户缺口处理')`,
      [overview.body.calculationRunId],
    )
    const warehouseDrillParams = new URLSearchParams({
      lens: 'warehouse_product',
      periodKey: 'this_week',
      rowKey: warehouseSku.rowKey,
      asOf: '2026-05-07',
    })
    const warehouseDrill = await agent.get(`/api/coverage/drill?${warehouseDrillParams}`).expect(200)
    expect(warehouseDrill.body.alerts).toEqual([])

    const worklist = await agent.get('/api/shortage-worklist?customerId=CUST-001&productId=SKU-001').expect(200)
    expect(worklist.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          customerId: 'CUST-001',
          productId: 'SKU-001',
          suggestedAction: expect.any(String),
        }),
      ]),
    )

    const periodDetail = await agent
      .get('/api/coverage/period-detail?lens=customer_product&periodKey=this_week&from=2026-05-04&to=2026-05-10&asOf=2026-05-07')
      .expect(200)
    expect(periodDetail.body.period).toMatchObject({ key: 'this_week', start: '2026-05-04', end: '2026-05-10' })
    expect(periodDetail.body.demands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          customer_name: '塔斯汀',
          product_name: '土维艺起酥油',
          warehouse_name: expect.any(String),
          demand_date: '2026-05-08',
        }),
      ]),
    )
    expect(periodDetail.body.shortages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          customer_name: '塔斯汀',
          product_name: '土维艺起酥油',
          warehouse_name: expect.any(String),
          demand_date: '2026-05-08',
        }),
      ]),
    )
    expect(periodDetail.body.alerts).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'ALERT-OUTSIDE-PERIOD' })]),
    )
  })

  it('retires old coverage, snapshot, result, and quota APIs', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.get('/api/coverage/board?period=this_week').expect(404, { message: '接口不存在' })
    await agent.get('/api/coverage/matrix?lens=customer_product&from=2026-05-07&weeks=4').expect(404, { message: '接口不存在' })
    await agent.get('/api/coverage/cell?lens=customer_product&rowKey=CUST-001::SKU-001').expect(404, { message: '接口不存在' })
    await agent.get('/api/snapshots').expect(404, { message: '接口不存在' })
    await agent.get('/api/snapshots/diff').expect(404, { message: '接口不存在' })
    await agent.get('/api/calculation/result').expect(404, { message: '接口不存在' })
    await agent.get('/api/quotas').expect(404, { message: '接口不存在' })
    await agent.get('/api/quotas/export.csv').expect(404, { message: '接口不存在' })
  })

  it('uses current overview periods and keeps old coverage cells for calculation history diff', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-HISTORY-APRIL',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-04-01',
        planEndDate: '2026-04-01',
        totalQtyTon: 18,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 18 }],
      })
      .expect(201)

    const firstRun = await agent.post('/api/calculation/run').send({ today: '2026-04-01' }).expect(200)
    const firstRunId = firstRun.body.calculationRunId
    const aprilOverview = await agent.get('/api/coverage/overview?lens=customer_product').expect(200)
    expect(aprilOverview.body.periods[0]).toMatchObject(coveragePeriods(today())[0])

    const secondRun = await agent.post('/api/calculation/run').send({ today: '2026-05-07' }).expect(200)
    const secondRunId = secondRun.body.calculationRunId
    const oldCells = await pool.query<{ count: string }>(
      'select count(*)::text as count from coverage_period_cells where calculation_run_id = $1',
      [firstRunId],
    )
    expect(Number(oldCells.rows[0]?.count ?? 0)).toBeGreaterThan(0)

    const diff = await agent
      .get(`/api/calculation-history/diff?baselineId=${firstRunId}&targetId=${secondRunId}`)
      .expect(200)
    expect(diff.body).toMatchObject({ baseline: firstRunId, target: secondRunId })
    expect(diff.body.rows.length).toBeGreaterThan(0)
  })
})
