// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { currentSourceFingerprint, PLAN_CALCULATION_SEMANTICS } from '../../server/modules/calculation/calculationFreshness'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { addDays, stokaBusinessDate as today } from '../../server/shared/dates'
import { coveragePeriods } from '../../server/modules/coverage/coverageService'
import { deleteCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'
import { createSeededTestApp } from '../fixtures/testApp'
import type { Queryable } from '../../server/shared/types'
import { createCurrentFeishuPlanFixture, installCurrentFeishuTestSource } from '../fixtures/feishuSource'
import { createCurrentFeishuInventoryFixture, installCurrentFeishuInventorySource } from '../fixtures/feishuInventorySource'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

// These coverage scenarios deliberately start with confirmed zero supply.
async function confirmZeroSupply(pool: Queryable, balanceDate: string, id = 'INV-COVERAGE-BASELINE') {
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
    values ('COVERAGE-EMPTY-SCHEDULE', $1, 2026, 'INV-IMPORT-TPL-AASTAR',
      'Coverage empty schedule', '{}'::jsonb, 'fixture-coverage-empty', true, 'USER-ADMIN')`, [balanceDate])
  await installCurrentFeishuInventorySource(pool, { snapshotId: 'COVERAGE-EMPTY-SCHEDULE', snapshotDate: balanceDate })
  await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
    id, warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 0, balanceDate,
  })
}

describe('coverage redesigned read model', () => {
  it('keeps coverage pending without a current transit snapshot and calculates an explicit empty snapshot', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const runDate = today()
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, balance_date)
       values ('INV-COVERAGE-MISSING-TRANSIT', 'WH-001', 'SKU-001', 0, $1)`,
      [addDays(runDate, -1)],
    )

    const source = await installCurrentFeishuTestSource(pool)
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-COVERAGE-MISSING-TRANSIT',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: runDate,
        planEndDate: runDate,
        totalQtyTon: 24,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
    })
    await agent.post('/api/calculation/run').send({ today: runDate }).expect(200)

    const missing = await agent.get('/api/coverage/overview?lens=warehouse_product').expect(200)
    const missingCell = missing.body.rows
      .find((row: { rowKey: string }) => row.rowKey === 'WH-001::SKU-001')?.cells.this_week
    expect(missing.body.transitSnapshotAvailable).toBe(false)
    expect(missingCell).toMatchObject({
      requiredQtyTon: '24.000',
      allocatedQtyTon: null,
      shortageQtyTon: null,
      coveragePercent: null,
      status: 'unknown',
      forecastKnown: false,
    })
    const missingRun = await pool.query<{ id: string; summary_json: Record<string, unknown> }>(
      'select id, summary_json from calculation_runs order by created_at desc, id desc limit 1',
    )
    expect(missingRun.rows[0]?.summary_json).toMatchObject({
      transitSnapshotAvailable: false,
      forecastKnown: false,
      shortageQtyTon: null,
      coveragePercent: null,
    })
    const persistedUnknown = await pool.query<{ status: string; shortage_qty_ton: string }>(
      `select status, shortage_qty_ton
       from coverage_period_cells
       where calculation_run_id = $1
         and plan_model = 'iso_week_linear'
         and lens = 'warehouse_product'
         and row_key = 'WH-001::SKU-001'
         and period_key = 'this_week'`,
      [missingRun.rows[0]?.id],
    )
    expect(persistedUnknown.rows[0]).toMatchObject({ status: 'unknown', shortage_qty_ton: 0 })

    await pool.query(
      `insert into shipment_schedule_snapshots
         (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
          file_sha256, is_current, confirmed_by)
       values ('COVERAGE-EXPLICIT-EMPTY-SCHEDULE', $1, $2, 'INV-IMPORT-TPL-AASTAR',
         'Coverage explicit empty schedule', '{}'::jsonb, 'fixture-coverage-explicit-empty', true, 'USER-ADMIN')`,
      [runDate, Number(runDate.slice(0, 4))],
    )
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'COVERAGE-EXPLICIT-EMPTY-SCHEDULE', snapshotDate: runDate,
      inventoryIds: ['INV-COVERAGE-MISSING-TRANSIT'],
    })
    const knownRun = await agent.post('/api/calculation/run').send({ today: runDate }).expect(200)

    const explicitEmpty = await agent.get('/api/coverage/overview?lens=warehouse_product').expect(200)
    const knownCell = explicitEmpty.body.rows
      .find((row: { rowKey: string }) => row.rowKey === 'WH-001::SKU-001')?.cells.this_week
    expect(explicitEmpty.body.transitSnapshotAvailable).toBe(true)
    expect(knownCell).toMatchObject({
      requiredQtyTon: '24.000',
      allocatedQtyTon: '0.000',
      shortageQtyTon: '24.000',
      coveragePercent: '0.0',
      status: 'missing',
      forecastKnown: true,
    })
    const diff = await agent.get('/api/calculation-history/diff').query({
      baseline: missingRun.rows[0]?.id,
      target: knownRun.body.calculationRunId,
    }).expect(409)
    expect(diff.body).toMatchObject({
      message: '数据来源或计算口径已更新，请更新库存与船期后重新计算。',
      code: 'STOKA_CALCULATION_STALE',
    })

    await pool.query(
      "update shipment_schedule_snapshots set sheet_sources = $1::jsonb where id = 'COVERAGE-EXPLICIT-EMPTY-SCHEDULE'",
      [JSON.stringify([{ sheetName: '其他产品', productId: 'SKU-002', inventoryDate: runDate, transitDate: runDate, scheduleYear: Number(runDate.slice(0, 4)) }])],
    )
    await agent.post('/api/calculation/run').send({ today: runDate }).expect(200)
    const partial = await agent.get('/api/coverage/overview?lens=warehouse_product').expect(200)
    const partialCell = partial.body.rows
      .find((row: { rowKey: string }) => row.rowKey === 'WH-001::SKU-001')?.cells.this_week
    expect(partial.body.transitSnapshotAvailable).toBe(true)
    expect(partialCell).toMatchObject({
      allocatedQtyTon: null,
      shortageQtyTon: null,
      coveragePercent: null,
      status: 'unknown',
      forecastKnown: false,
    })
  })

  it('keeps only the coverage row with a missing inventory baseline pending', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const runDate = today()
    await pool.query(
      `insert into shipment_schedule_snapshots
         (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
          file_sha256, is_current, confirmed_by)
       values ('COVERAGE-BASELINE-EMPTY-SCHEDULE', $1, $2, 'INV-IMPORT-TPL-AASTAR',
         'Coverage baseline empty schedule', '{}'::jsonb, 'fixture-coverage-baseline-empty', true, 'USER-ADMIN')`,
      [runDate, Number(runDate.slice(0, 4))],
    )
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, balance_date)
       values ('INV-COVERAGE-KNOWN-BASELINE', 'WH-001', 'SKU-002', 0, $1)`,
      [addDays(runDate, -1)],
    )
    const source = await installCurrentFeishuTestSource(pool)
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'COVERAGE-BASELINE-EMPTY-SCHEDULE', snapshotDate: runDate,
      inventoryIds: ['INV-COVERAGE-KNOWN-BASELINE'],
    })
    for (const plan of [
      { id: 'PLAN-COVERAGE-MISSING-BASELINE', customerId: 'CUST-001', productId: 'SKU-001' },
      { id: 'PLAN-COVERAGE-KNOWN-BASELINE', customerId: 'CUST-002', productId: 'SKU-002' },
    ]) {
      await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        ...plan,
        planStartDate: runDate,
        planEndDate: runDate,
        totalQtyTon: 24,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
      })
    }
    await agent.post('/api/calculation/run').send({ today: runDate }).expect(200)

    const overview = await agent.get('/api/coverage/overview?lens=warehouse_product').expect(200)
    const missingCell = overview.body.rows
      .find((row: { rowKey: string }) => row.rowKey === 'WH-001::SKU-001')?.cells.this_week
    const knownCell = overview.body.rows
      .find((row: { rowKey: string }) => row.rowKey === 'WH-001::SKU-002')?.cells.this_week
    expect(overview.body.transitSnapshotAvailable).toBe(true)
    expect(missingCell).toMatchObject({
      requiredQtyTon: '24.000',
      allocatedQtyTon: null,
      shortageQtyTon: null,
      coveragePercent: null,
      status: 'unknown',
      forecastKnown: false,
    })
    expect(knownCell).toMatchObject({
      requiredQtyTon: '24.000',
      allocatedQtyTon: '0.000',
      shortageQtyTon: '24.000',
      coveragePercent: '0.0',
      status: 'missing',
      forecastKnown: true,
    })
  })

  it('automatically refreshes coverage read model after customer plan data changes', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const runDate = today()
    await confirmZeroSupply(pool, addDays(runDate, -1), 'INV-AUTO-CALC')
    const source = await installCurrentFeishuTestSource(pool)

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-AUTO-CALC',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: runDate,
        planEndDate: runDate,
        totalQtyTon: 24,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
    })
    await agent.post('/api/calculation/run').send({ today: runDate }).expect(200)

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

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-AUTO-CALC',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 30,
        balanceDate: addDays(runDate, -1),
    })
    await agent.post('/api/calculation/run').send({ today: runDate }).expect(200)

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
    await confirmZeroSupply(pool, addDays(runDate, -1))
    const source = await installCurrentFeishuTestSource(pool)

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-CLEAR-WAREHOUSE-SKU',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: runDate,
        planEndDate: runDate,
        totalQtyTon: 24,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
    })
    await agent.post('/api/calculation/run').send({ today: runDate }).expect(200)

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
      JSON.stringify({
        planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
        sourceFingerprint: await currentSourceFingerprint(pool),
      }),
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
      "select count(*)::text as count from actual_pickups where status = 'posted' and arrival_date >= '2026-06-05'",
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
    await confirmZeroSupply(pool, '2026-05-06')
    const source = await installCurrentFeishuTestSource(pool)

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-COVERAGE-THIS-WEEK',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-05-08',
        planEndDate: '2026-05-08',
        totalQtyTon: 24,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
    })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-COVERAGE-NEXT-WEEK',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-05-12',
        planEndDate: '2026-05-12',
        totalQtyTon: 32,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 32 }],
    })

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
    await confirmZeroSupply(pool, '2026-03-31')
    const source = await installCurrentFeishuTestSource(pool)

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-HISTORY-APRIL',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-04-01',
        planEndDate: '2026-04-01',
        totalQtyTon: 18,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 18 }],
    })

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

  it('keeps default overview on the Shanghai business day while UTC is still the previous week', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-10-25T16:00:00.000Z')
    try {
      const { app, pool } = await createSeededTestApp()
      const agent = await loginAdmin(app)
      const runDate = today()
      await confirmZeroSupply(pool, addDays(runDate, -1), 'INV-BUSINESS-DAY-BASELINE')
      const source = await installCurrentFeishuTestSource(pool)
      await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-BUSINESS-DAY',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: runDate,
        planEndDate: runDate,
        totalQtyTon: 24,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 24 }],
      })
      await agent.post('/api/calculation/run').send({ today: runDate }).expect(200)

      const overview = await agent.get('/api/coverage/overview?lens=warehouse_product').expect(200)
      expect(overview.body.periods[0]).toMatchObject({ key: 'this_week', start: '2026-10-26' })
      const cell = overview.body.rows
        .find((row: { rowKey: string }) => row.rowKey === 'WH-001::SKU-001')?.cells.this_week
      expect(cell).toMatchObject({ requiredQtyTon: '24.000', periodStart: '2026-10-26' })
    } finally {
      vi.useRealTimers()
    }
  })
})
