// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import {
  createCurrentFeishuOrderFixture,
  createCurrentFeishuPlanFixture,
  installCurrentFeishuTestSource,
  type CurrentFeishuTestSource,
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

async function resetBusinessData(pool: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) {
  await pool.query('delete from actual_pickups')
  await pool.query('delete from shipments')
  await pool.query('delete from inventories')
  await pool.query('delete from customer_plans')
  await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('KNOWN-EMPTY-SCHEDULE', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Known empty transit fixture', '{}'::jsonb, 'fixture-known-empty', true, 'USER-ADMIN')`)
}

async function prepareCurrentSources(pool: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) {
  const source = await installCurrentFeishuTestSource(pool)
  await installCurrentFeishuInventorySource(pool, { snapshotId: 'KNOWN-EMPTY-SCHEDULE', snapshotDate: '2026-05-31' })
  return source
}

async function createJunePlan(pool: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, source: CurrentFeishuTestSource, id: string) {
  await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
    id,
    customerId: 'CUST-001',
    productId: 'SKU-001',
    planStartDate: '2026-06-01',
    planEndDate: '2026-06-30',
    totalQtyTon: 300,
    splits: [{ warehouseId: 'WH-001', splitQtyTon: 300 }],
  })
}

describe('order line and plan line split', () => {
  it('shares inventory between orders and the remaining plan without changing the physical balance', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await resetBusinessData(pool)
    const source = await prepareCurrentSources(pool)

    await createJunePlan(pool, source, 'PLAN-SPLIT-NO-DEPLETION')
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-SPLIT-NO-DEPLETION', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100, balanceDate: '2026-05-31' })
    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001', outboundDate: '2026-06-01', qtyTon: 50,
    })
    expect((await pool.query('select source, feishu_record_id from actual_pickups')).rows).toEqual([
      { source: source.orderSource, feishu_record_id: expect.any(String) },
    ])

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)

    // 整月计划 300 吨扣除同周期订单 50 吨后，剩余计划 250 吨。
    // 订单先使用库存 50 吨，计划只能分配同一库存池余下 50 吨。
    const allocations = await agent.get('/api/allocations').expect(200)
    const allocatedTotal = allocations.body.rows.reduce(
      (sum: number, row: { allocated_qty_ton: unknown }) => sum + Number(row.allocated_qty_ton),
      0,
    )
    expect(allocatedTotal).toBe(50)
    expect(Number((await pool.query("select on_hand_qty_ton from inventories where id = 'INV-SPLIT-NO-DEPLETION'")).rows[0].on_hand_qty_ton)).toBe(100)

    const shortages = await agent.get('/api/shortages').expect(200)
    const shortageTotal = shortages.body.rows.reduce(
      (sum: number, row: { shortage_qty_ton: unknown }) => sum + Number(row.shortage_qty_ton),
      0,
    )
    expect(shortageTotal).toBe(200)

    // 库存可覆盖订单，订单线不产生覆盖预警
    const alerts = await agent.get('/api/alerts').expect(200)
    const orderAlerts = alerts.body.rows.filter(
      (row: { alert_type: string }) => row.alert_type === 'order_coverage_shortage',
    )
    expect(orderAlerts).toHaveLength(0)
  })

  it('raises an order coverage alert without creating plan shortages or replenishment', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await resetBusinessData(pool)
    const source = await prepareCurrentSources(pool)

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-SPLIT-RUSH', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 20, balanceDate: '2026-05-31' })
    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001', outboundDate: '2026-06-08', qtyTon: 50,
    })

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)

    const alerts = await agent.get('/api/alerts').expect(200)
    expect(alerts.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          alert_type: 'order_coverage_shortage',
          customer_id: 'CUST-001',
          warehouse_id: 'WH-001',
          product_id: 'SKU-001',
        }),
      ]),
    )
    const orderAlert = alerts.body.rows.find(
      (row: { alert_type: string }) => row.alert_type === 'order_coverage_shortage',
    )
    expect(Number(orderAlert.affected_qty_ton)).toBe(30)

    // 订单缺口不进入计划缺口和补货需求
    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(0)
    const requirements = await pool.query<{ count: string }>(
      'select count(*)::text as count from warehouse_replenishment_requirements',
    )
    expect(Number(requirements.rows[0]?.count ?? 0)).toBe(0)

    const weeklyWorklist = await agent
      .get('/api/shortage-worklist?planModel=iso_week_linear&customerId=CUST-001&productId=SKU-001')
      .expect(200)
    expect(weeklyWorklist.body.rows).toEqual([
      expect.objectContaining({
        planModel: 'iso_week_linear',
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        demandDate: '2026-06-08',
        shortageQtyTon: '30.000',
        reason: '近两周客户订单预测库存不足',
        suggestedAction: '确认调货或补充船期安排',
      }),
    ])
    const weeklyWorklistRow = weeklyWorklist.body.rows[0]

    const dailyWorklist = await agent
      .get('/api/shortage-worklist?planModel=daily_linear&customerId=CUST-001&productId=SKU-001')
      .expect(200)
    expect(dailyWorklist.body.rows).toHaveLength(1)
    expect(dailyWorklist.body.rows[0]).toMatchObject({
      planModel: 'daily_linear',
      shortageQtyTon: '30.000',
    })

    const updatedAlert = await agent
      .patch(`/api/shortage-worklist/${weeklyWorklistRow.id}`)
      .send({ status: 'in_progress' })
      .expect(200)
    expect(updatedAlert.body.row).toMatchObject({
      id: weeklyWorklistRow.id,
      status: 'in_progress',
      reason: '近两周客户订单预测库存不足',
    })
    const alertStatus = await pool.query<{ status: string }>('select status from alerts where id = $1', [weeklyWorklistRow.id])
    expect(alertStatus.rows[0]?.status).toBe('in_progress')
  })

  it('flags customer orders as invalid when their customer SKU supply relation is removed', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await resetBusinessData(pool)
    const source = await prepareCurrentSources(pool)

    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      outboundDate: '2026-06-08',
      qtyTon: 50,
    })

    await agent.delete('/api/product-customer-bindings/PCB-SKU-001-CUST-001').expect(200)
    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)

    const alerts = await agent.get('/api/alerts').expect(200)
    expect(alerts.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          alert_type: 'master_data_invalid',
          customer_id: 'CUST-001',
          warehouse_id: 'WH-001',
          product_id: 'SKU-001',
          reason: '该客户未供应该产品',
        }),
      ]),
    )
  })

  it('keeps the unfulfilled plan when an order falls on the plan end date', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await resetBusinessData(pool)
    const source = await prepareCurrentSources(pool)

    await createJunePlan(pool, source, 'PLAN-SPLIT-SUPERSEDED')
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-SPLIT-END-DATE', warehouseId: 'WH-001',
      productId: 'SKU-001', onHandQtyTon: 0, balanceDate: '2026-05-31' })
    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001', outboundDate: '2026-06-30', qtyTon: 200,
    })

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)

    // 月末订单只抵扣 200 吨；未落实的 100 吨仍在计划期内形成缺口。
    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows.reduce(
      (sum: number, row: { shortage_qty_ton: unknown }) => sum + Number(row.shortage_qty_ton),
      0,
    )).toBe(100)

    // 订单在近两周窗口之外，也不生成订单覆盖预警
    const alerts = await agent.get('/api/alerts').expect(200)
    const orderAlerts = alerts.body.rows.filter(
      (row: { alert_type: string }) => row.alert_type === 'order_coverage_shortage',
    )
    expect(orderAlerts).toHaveLength(0)

    const matrix = await agent
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-30&grain=week&today=2026-06-01')
      .expect(200)
    const row = matrix.body.rows.find((item: { rowKey: string }) => item.rowKey === 'SKU-001::WH-001')
    expect(row).toBeTruthy()
    const plannedTotal = Object.values(row.cells as Record<string, { plannedQtyTon: string }>)
      .reduce((sum, cell) => sum + Number(cell.plannedQtyTon), 0)
    expect(plannedTotal).toBe(100)
    expect(row.cells['2026-06-29'].customerOrderQtyTon).toBe('200.000')
  })

  it('keeps the plan tail consistent across calculation, warehouse inventory, and full matrix', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await resetBusinessData(pool)
    const source = await prepareCurrentSources(pool)

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-SPLIT-ZERO', warehouseId: 'WH-001',
      productId: 'SKU-001', onHandQtyTon: 0, balanceDate: '2026-05-31' })
    await createJunePlan(pool, source, 'PLAN-SPLIT-CONSISTENT')
    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001', outboundDate: '2026-06-10', qtyTon: 80,
    })

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)

    // 整月计划 300 吨扣除同周期订单 80 吨，余量为 220 吨；
    // 仓库供需汇总再加上订单 80 吨，共享库存池总需求为 300 吨。
    const shortages = await agent.get('/api/shortages').expect(200)
    const shortageTotal = shortages.body.rows.reduce(
      (sum: number, row: { shortage_qty_ton: unknown }) => sum + Number(row.shortage_qty_ton),
      0,
    )
    expect(shortageTotal).toBe(220)

    const overview = await agent
      .get('/api/warehouse-inventory/overview?today=2026-06-01')
      .expect(200)
    const skuRow = overview.body.rows.find(
      (row: { warehouseId: string; productId: string }) => row.warehouseId === 'WH-001' && row.productId === 'SKU-001',
    )
    expect(skuRow).toBeTruthy()
    const demandCustomer = skuRow.demandCustomers.find(
      (customer: { customerId: string }) => customer.customerId === 'CUST-001',
    )
    expect(Number(demandCustomer.requiredQtyTon)).toBe(300)

    const matrix = await agent
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-30&grain=week&today=2026-06-01')
      .expect(200)
    const matrixRow = matrix.body.rows.find((item: { rowKey: string }) => item.rowKey === 'SKU-001::WH-001')
    const plannedTotal = Object.values(matrixRow.cells as Record<string, { plannedQtyTon: string }>)
      .reduce((sum, cell) => sum + Number(cell.plannedQtyTon), 0)
    expect(plannedTotal).toBe(220)
  })
})
