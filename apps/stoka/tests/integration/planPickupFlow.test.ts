// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('customer plan and actual pickup flow', () => {
  it('rejects customer plan splits that do not sum to the total quantity or whole boxes', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-10',
        totalQtyTon: '16.000',
        planningBufferPct: '120',
        splits: [
          { dcId: 'TST-DC-SUZHOU', splitQtyTon: '8.000' },
          { dcId: 'TST-DC-GANZHOU', splitQtyTon: '7.984' },
        ],
      })
      .expect(400)

    await agent
      .post('/api/customer-plans')
      .send({
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-10',
        totalQtyTon: '16.008',
        planningBufferPct: '120',
        splits: [
          { dcId: 'TST-DC-SUZHOU', splitQtyTon: '8.000' },
          { dcId: 'TST-DC-GANZHOU', splitQtyTon: '8.008' },
        ],
      })
      .expect(400)
  })

  it('creates a customer plan with per-DC 120 percent buffered quantities', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-TST-SKU-001-JUNE',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-10',
        totalQtyTon: '16.000',
        planningBufferPct: '120',
        splits: [
          { dcId: 'TST-DC-SUZHOU', splitQtyTon: '8.000' },
          { dcId: 'TST-DC-GANZHOU', splitQtyTon: '8.000' },
        ],
      })
      .expect(201)

    expect(response.body.row.totalBoxQty).toBe(1000)
    expect(response.body.row.totalBufferedQtyTon).toBe('19.200')
    expect(response.body.row.totalBufferExtraQtyTon).toBe('3.200')
    expect(response.body.row.splits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dcId: 'TST-DC-SUZHOU',
          splitBoxQty: 500,
          bufferedQtyTon: '9.600',
          bufferExtraQtyTon: '1.600',
          mappedWarehouseId: 'WH-001',
        }),
      ]),
    )

    const listed = await agent.get('/api/customer-plans?productId=SKU-001').expect(200)
    expect(listed.body.rows.some((row: { id: string }) => row.id === 'PLAN-TST-SKU-001-JUNE')).toBe(true)
  })

  it('rejects backup warehouse routes and keeps one service warehouse per customer DC', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-dc-warehouse-routes')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        warehouseId: 'WH-002',
        routeRole: 'backup',
        transportDays: 2,
      })
      .expect(400)

    await agent
      .post('/api/customer-dc-warehouse-routes')
      .send({
        id: 'ROUTE-TST-DC-SUZHOU-REPLACE',
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        warehouseId: 'WH-002',
        transportDays: 2,
      })
      .expect(201)

    const routes = await agent.get('/api/customer-dc-warehouse-routes').expect(200)
    const activeRoutes = routes.body.rows.filter((row: { customer_id: string; dc_id: string; status: string }) =>
      row.customer_id === 'CUST-001' && row.dc_id === 'TST-DC-SUZHOU' && row.status === 'active',
    )
    expect(activeRoutes).toHaveLength(1)
    expect(activeRoutes[0].warehouse_id).toBe('WH-002')
    expect('route_role' in activeRoutes[0]).toBe(false)
  })

  it('rejects actual pickup when outbound-date stock is insufficient and allows safety stock to be consumed', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-PICKUP-SAFETY',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '8.000',
        availableQtyTon: '8.000',
        safetyStockQtyTon: '4.000',
      })
      .expect(201)

    await agent
      .post('/api/actual-pickups')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        productId: 'SKU-001',
        outboundDate: '2026-06-10',
        qtyTon: '8.000',
      })
      .expect(201)

    const insufficient = await agent
      .post('/api/actual-pickups')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        productId: 'SKU-001',
        outboundDate: '2026-06-10',
        qtyTon: '16.000',
      })
      .expect(400)

    expect(insufficient.body.availableQtyTon).toBe('0.000')
    expect(insufficient.body.shortageQtyTon).toBe('16.000')
  })

  it('uses already-warehoused shipments in actual pickup feasibility', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-PICKUP-FEASIBLE',
        shipmentCode: 'SHIP-PICKUP-FEASIBLE',
        productId: 'SKU-001',
        quantityTon: '16.000',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(201)

    const feasibility = await agent
      .post('/api/actual-pickups/feasibility')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        productId: 'SKU-001',
        outboundDate: '2026-06-10',
        qtyTon: '16.000',
      })
      .expect(200)

    expect(feasibility.body.canSave).toBe(true)
    expect(feasibility.body.availableQtyTon).toBe('16.000')
  })

  it('calculates customs and CIQ dates with holidays and makeup workdays', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/business-calendar').send({ date: '2026-06-02', kind: 'holiday', name: '测试节假日' }).expect(201)
    await agent.post('/api/business-calendar').send({ date: '2026-06-06', kind: 'makeup_workday', name: '测试调休' }).expect(201)

    const response = await agent
      .post('/api/shipments/calculate-dates')
      .send({
        eta: '2026-06-01',
        customsDays: 2,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(200)

    expect(response.body.expectedCustomsCompleteDate).toBe('2026-06-04')
    expect(response.body.expectedCiqCertificationDate).toBe('2026-06-05')
    expect(response.body.expectedWarehouseDate).toBe('2026-06-06')
  })

  it('returns SKU trend points for plan, buffered plan, actual pickup and inventory balance', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-TREND-OPENING', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '16.000' })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-TREND',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-02',
        totalQtyTon: '16.000',
        planningBufferPct: '120',
        splits: [{ dcId: 'TST-DC-SUZHOU', splitQtyTon: '16.000' }],
      })
      .expect(201)
    await agent
      .post('/api/actual-pickups')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        productId: 'SKU-001',
        outboundDate: '2026-06-01',
        qtyTon: '8.000',
      })
      .expect(201)
    await pool.query('delete from inventory_snapshots where product_id = $1', ['SKU-001'])

    const trend = await agent
      .get('/api/inspection/sku-trend?productId=SKU-001&from=2026-06-01&to=2026-06-02')
      .expect(200)

    expect(trend.body.openingInventoryWarning).toContain('期初库存快照')
    expect(trend.body.points).toEqual([
      expect.objectContaining({
        date: '2026-06-01',
        plannedQtyTon: '8.000',
        bufferedPlannedQtyTon: '9.600',
        actualPickupQtyTon: '8.000',
        inventoryBalanceQtyTon: '8.000',
      }),
      expect.objectContaining({
        date: '2026-06-02',
        plannedQtyTon: '8.000',
        bufferedPlannedQtyTon: '9.600',
        actualPickupQtyTon: '0.000',
      }),
    ])
  })
})
