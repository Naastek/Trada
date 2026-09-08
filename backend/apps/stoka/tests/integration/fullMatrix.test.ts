// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { insertCurrentWeeklyShipmentFixture } from '../fixtures/weeklyShipments'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { setHistoricalPlanReserveFixture } from '../fixtures/historicalPlanReserve'
import {
  createCurrentFeishuOrderFixture,
  createCurrentFeishuPlanFixture,
  installCurrentFeishuTestSource,
} from '../fixtures/feishuSource'
import {
  createCurrentFeishuInventoryFixture,
  installCurrentFeishuInventorySource,
} from '../fixtures/feishuInventorySource'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

describe('full matrix inspection', () => {
  it('does not double count marker-only inventory-entered shipments in matrix cells or details', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventory_snapshots')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('KNOWN-EMPTY-SCHEDULE', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Known empty transit fixture', '{}'::jsonb, 'fixture-known-empty', true, 'USER-ADMIN')`)

    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton,
          allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, status)
       values ('INV-MATRIX-MARKER', 'WH-001', 'SKU-001', 16, 16, 0, 0, 0, '2026-05-31', 'normal')`,
    )
    await pool.query(
      `insert into inventory_snapshots
         (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
          safety_stock_qty_ton, balance_date, snapshot_at, source)
       values ('SNAP-MATRIX-MARKER', 'WH-001', 'SKU-001', 16, 0, 0, 0,
        '2026-05-31', '2026-06-01T08:00:00Z', 'shipment:SHIP-MATRIX-MARKER')`,
    )
    await pool.query(
      `insert into shipments
         (id, shipment_code, product_id, quantity_ton, destination_port, target_warehouse_id,
          expected_warehouse_date, expected_available_date, status, inventory_entry_snapshot_id)
      values ('SHIP-MATRIX-MARKER', 'SHIP-MATRIX-MARKER', 'SKU-001', 16, '上海', 'WH-001',
        '2026-06-05', '2026-06-05', 'planned', 'SNAP-MATRIX-MARKER')`,
    )
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'KNOWN-EMPTY-SCHEDULE', snapshotDate: '2026-05-31',
      inventoryIds: ['INV-MATRIX-MARKER'], historyIds: ['SNAP-MATRIX-MARKER'],
    })

    const matrix = await agent
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-07&grain=week&today=2026-06-01')
      .expect(200)
    const row = matrix.body.rows.find((item: { rowKey: string }) => item.rowKey === 'SKU-001::WH-001')
    expect(row.cells['2026-06-01']).toMatchObject({
      openingBalanceQtyTon: '16.000',
      inboundQtyTon: '0.000',
      projectedBalanceQtyTon: '16.000',
    })

    const detail = await agent
      .get('/api/inspection/full-matrix-detail?productId=SKU-001&warehouseId=WH-001&from=2026-06-01&to=2026-06-07&today=2026-06-01')
      .expect(200)
    expect(detail.body.shipments).toEqual([])
  })

  it('spreads the customer plan linearly across remaining weeks', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('KNOWN-EMPTY-SCHEDULE', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Known empty transit fixture', '{}'::jsonb, 'fixture-known-empty', true, 'USER-ADMIN')`)
    const source = await installCurrentFeishuTestSource(pool)
    await installCurrentFeishuInventorySource(pool, { snapshotId: 'KNOWN-EMPTY-SCHEDULE', snapshotDate: '2026-05-31' })

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-FULL-MATRIX-MONTH',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        totalQtyTon: 300,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 300 }],
    })

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-FULL-MATRIX',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 200,
        balanceDate: '2026-05-31',
    })

    const response = await agent
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-21&grain=week&today=2026-06-01')
      .expect(200)

    // 月计划 300 吨按整周期日速率 10 吨线性分摊，每周 70 吨
    const row = response.body.rows.find((item: { rowKey: string }) => item.rowKey === 'SKU-001::WH-001')
    expect(row).toBeTruthy()
    expect(response.body.planPostingMode).toBe('linear')
    expect(row.cells['2026-06-01'].plannedQtyTon).toBe('70.000')
    expect(row.cells['2026-06-08'].plannedQtyTon).toBe('70.000')
    expect(row.cells['2026-06-15'].plannedQtyTon).toBe('70.000')
    expect(row.cells['2026-06-01'].projectedBalanceQtyTon).toBe('130.000')
    expect(row.cells['2026-06-15'].projectedBalanceQtyTon).toBe('-10.000')
  })

  it('lets orders take over covered days instead of netting plan quantities', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('KNOWN-EMPTY-SCHEDULE', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Known empty transit fixture', '{}'::jsonb, 'fixture-known-empty', true, 'USER-ADMIN')`)
    const source = await installCurrentFeishuTestSource(pool)
    await installCurrentFeishuInventorySource(pool, { snapshotId: 'KNOWN-EMPTY-SCHEDULE', snapshotDate: '2026-05-31' })

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-FULL-MATRIX-BUFFER',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        totalQtyTon: 300,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 300 }],
    })

    await setHistoricalPlanReserveFixture(pool, 'PLAN-FULL-MATRIX-BUFFER', 200)

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-FULL-MATRIX-BUFFER',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 200,
        balanceDate: '2026-05-31',
    })

    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      id: 'PICK-FULL-MATRIX-BUFFER', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
      outboundDate: '2026-06-01', qtyTon: 50,
    })

    const response = await agent
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-07&grain=week&today=2026-06-01')
      .expect(200)

    // 订单接管 6/1，计划尾段从 6/2 起按原计划日速率 10 吨线性归集，历史预留不生效；
    // 预测出库 = 订单 + 未接管计划尾段，不再做数量抵扣。
    const row = response.body.rows.find((item: { rowKey: string }) => item.rowKey === 'SKU-001::WH-001')
    const cell = row.cells['2026-06-01']
    expect(cell.customerOrderQtyTon).toBe('50.000')
    expect(cell.plannedQtyTon).toBe('60.000')
    expect(cell.bufferedPlannedQtyTon).toBe('60.000')
    expect(cell.uncoveredPlannedQtyTon).toBe('60.000')
    expect(cell.projectedDemandQtyTon).toBe('110.000')
    expect(cell.projectedBalanceQtyTon).toBe('90.000')
  })

  it('returns source details for a full matrix period cell', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    const source = await installCurrentFeishuTestSource(pool)

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-FULL-MATRIX-DETAIL',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        totalQtyTon: 300,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 300 }],
    })

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-FULL-MATRIX-DETAIL',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 200,
        allocatedQtyTon: 10,
        frozenQtyTon: 5,
        balanceDate: '2026-06-01',
    })

    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      id: 'PICK-FULL-MATRIX-DETAIL', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
      outboundDate: '2026-06-02', qtyTon: 50, remark: '门店补货',
    })
    await pool.query('update shipment_schedule_snapshots set is_current = false')
    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SCHEDULE-FULL-MATRIX-DETAIL',
      lineId: 'SCHEDULE-LINE-FULL-MATRIX-DETAIL',
      productId: 'SKU-001',
      warehouseId: 'WH-001',
      quantityTon: 80,
      scheduleYear: 2026,
      scheduleWeek: 23,
      availableDate: '2026-06-07',
      snapshotDate: '2026-06-01',
    })
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'SCHEDULE-FULL-MATRIX-DETAIL', snapshotDate: '2026-06-01', inventoryIds: ['INV-FULL-MATRIX-DETAIL'],
    })
    await pool.query(
      `insert into shipments
       (id, shipment_code, product_id, quantity_ton, destination_port, target_warehouse_id,
        eta, expected_warehouse_date, expected_available_date, status, remark)
       values ('SHIP-FULL-MATRIX-DETAIL', 'SHIP-DETAIL-001', 'SKU-001', '80.000', '南沙',
        'WH-001', '2026-06-03', '2026-06-05', '2026-06-05', 'planned', '已订舱')`,
    )

    const response = await agent
      .get('/api/inspection/full-matrix-detail?productId=SKU-001&warehouseId=WH-001&from=2026-06-01&to=2026-06-07&today=2026-06-01')
      .expect(200)

    expect(response.body.orders).toEqual([
      expect.objectContaining({
        id: 'PICK-FULL-MATRIX-DETAIL',
        customerId: 'CUST-001',
        customerName: '塔斯汀',
        outboundDate: '2026-06-02',
        qtyTon: '50.000',
        remark: '门店补货',
      }),
    ])
    expect(response.body.plans).toEqual([
      expect.objectContaining({
        planId: 'PLAN-FULL-MATRIX-DETAIL',
        splitId: expect.any(String),
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        remainingStartDate: '2026-06-03',
        periodPlannedQtyTon: '50.000',
        periodBufferedQtyTon: '50.000',
      }),
    ])
    expect(response.body.inventories).toEqual([
      expect.objectContaining({
        id: 'INV-FULL-MATRIX-DETAIL',
        onHandQtyTon: '200.000',
        availableQtyTon: '185.000',
        allocatedQtyTon: '10.000',
        frozenQtyTon: '5.000',
      }),
    ])
    expect(response.body.shipments).toEqual([
      expect.objectContaining({
        id: 'SCHEDULE-LINE-FULL-MATRIX-DETAIL',
        shipmentCode: '2026-W23',
        inboundDate: '2026-06-07',
        quantityTon: '80.000',
        remark: null,
      }),
    ])
    expect(response.body.shipments.map((shipment: { id: string }) => shipment.id)).not.toContain('SHIP-FULL-MATRIX-DETAIL')
  })

  it('rejects full matrix details for products the customer does not supply', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .get('/api/inspection/full-matrix-detail?customerId=CUST-001&productId=SKU-002&warehouseId=WH-001&from=2026-06-01&to=2026-06-07')
      .expect(400, { message: '该客户未供应该产品' })
  })

  it('counts customerless alerts once in summary even when they affect multiple customer rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from alerts')
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('ALERT-EMPTY-SCHEDULE', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Known empty transit fixture', '{}'::jsonb, 'fixture-alert-empty', true, 'USER-ADMIN')`)
    await installCurrentFeishuInventorySource(pool, { snapshotId: 'ALERT-EMPTY-SCHEDULE', snapshotDate: '2026-05-31' })
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-FULL-MATRIX-ALERT', 'SKU-001', 'CUST-002')
       on conflict do nothing`,
    )
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-FULL-MATRIX-ALERT',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 200,
    })
    const calculation = await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    await pool.query(
      `insert into alerts
       (id, calculation_run_id, alert_type, risk_level, warehouse_id, product_id, affected_qty_ton, affected_date, reason, suggested_action, status)
       values ('ALERT-FULL-MATRIX-SHARED', $1, 'shipment_delay', 'P2', 'WH-001', 'SKU-001', '20.000', null, '船期安排延误', '确认新到仓日', 'open')`,
      [calculation.body.calculationRunId],
    )

    const response = await agent
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-07&grain=week')
      .expect(200)

    const affectedRows = response.body.rows.filter((item: { productId: string; warehouseId: string }) =>
      item.productId === 'SKU-001' && item.warehouseId === 'WH-001',
    )
    expect(affectedRows).toHaveLength(1)
    expect(affectedRows[0].cells['2026-06-01'].openAlertCount).toBe(1)
    expect(response.body.summary.openAlertCount).toBe(1)
  })

  it('rejects retired personal scenarios without hiding current shared calculation warnings', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from shortages')
    await pool.query('delete from alerts')
    const source = await installCurrentFeishuTestSource(pool)
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-FULL-MATRIX-SCENARIO-RISK',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-07',
        totalQtyTon: 70,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 70 }],
    })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-FULL-MATRIX-SCENARIO-RISK', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 500 })
    const calculation = await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    await pool.query(
      `insert into shortages
        (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id, demand_date,
         required_qty_ton, allocated_qty_ton, shortage_qty_ton, reason, risk_level, suggested_action, status, plan_model)
       values ('SHORTAGE-FULL-MATRIX-BASE', $1, 'DEMAND-FULL-MATRIX-BASE', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-01',
         99, 0, 99, '基准计算缺口', 'P0', '无需用于推演', 'open', 'iso_week_linear')`,
      [calculation.body.calculationRunId],
    )
    await pool.query(
      `insert into alerts
        (id, calculation_run_id, alert_type, risk_level, customer_id, warehouse_id, product_id, affected_qty_ton, affected_date, reason, suggested_action, status, plan_model)
       values ('ALERT-FULL-MATRIX-BASE', $1, 'inventory_runway', 'P0', 'CUST-001', 'WH-001', 'SKU-001', 99, '2026-06-01', '基准计算告警', '无需用于推演', 'open', 'iso_week_linear')`,
      [calculation.body.calculationRunId],
    )

    await agent
      .get('/api/inspection/full-matrix')
      .query({
        from: '2026-06-01',
        to: '2026-06-07',
        grain: 'week',
        today: '2026-06-01',
        planScenario: JSON.stringify({ 'CUST-001': '150' }),
      })
      .expect(400, { message: '旧计划推演参数已停用，请重新打开计划放大设置' })

    const baseQuery = { from: '2026-06-01', to: '2026-06-07', grain: 'week', today: '2026-06-01' }
    const base = await agent.get('/api/inspection/full-matrix').query(baseQuery).expect(200)
    const restored = await agent.get('/api/inspection/full-matrix').query(baseQuery).expect(200)
    expect(base.body.summary.openAlertCount).toBeGreaterThan(0)
    expect(restored.body).toEqual(base.body)
  })

  it('rejects retired plan scenario input before parsing or applying user scope', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    const matrixQuery = { from: '2026-06-01', to: '2026-06-07', grain: 'week', today: '2026-06-01' }

    await admin
      .get('/api/inspection/full-matrix')
      .query({ ...matrixQuery, planScenario: JSON.stringify(['CUST-001']) })
      .expect(400, { message: '旧计划推演参数已停用，请重新打开计划放大设置' })
    await admin
      .get('/api/inspection/full-matrix')
      .query({ ...matrixQuery, planScenario: JSON.stringify({ 'CUST-001': '99.99' }) })
      .expect(400, { message: '旧计划推演参数已停用，请重新打开计划放大设置' })
    await admin
      .get('/api/inspection/full-matrix-detail')
      .query({
        ...matrixQuery,
        productId: 'SKU-001',
        warehouseId: 'WH-001',
        planScenario: JSON.stringify({ 'CUST-MISSING': '150' }),
      })
      .expect(400, { message: '旧计划推演参数已停用，请重新打开计划放大设置' })

    await admin
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-JESSIE', customerIds: ['CUST-001'] })
      .expect(200)
    const planner = request.agent(app)
    await planner.post('/api/auth/login').send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    await planner
      .get('/api/inspection/full-matrix')
      .query({ ...matrixQuery, planScenario: JSON.stringify({ 'CUST-002': '150' }) })
      .expect(400, { message: '旧计划推演参数已停用，请重新打开计划放大设置' })
    await planner.get('/api/inspection/full-matrix')
      .query({ ...matrixQuery, planScenario: JSON.stringify({ 'CUST-002': '100' }) })
      .expect(400, { message: '旧计划推演参数已停用，请重新打开计划放大设置' })


    // GET 推演不触发业务写入，也不会为越权尝试留下计划或订单副作用。
    const counts = await pool.query<{ plans: string; orders: string }>(
      `select (select count(*) from customer_plans)::text as plans,
              (select count(*) from actual_pickups)::text as orders`,
    )
    expect(Number(String(counts.rows[0].plans).replace(/[()]/g, ''))).toBe(0)
    expect(Number(String(counts.rows[0].orders).replace(/[()]/g, ''))).toBe(0)
  })

  it('rejects ranges that are too wide for the selected grain', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .get('/api/inspection/full-matrix?from=2026-01-01&to=2026-05-01&grain=day')
      .expect(400)
  })
})
