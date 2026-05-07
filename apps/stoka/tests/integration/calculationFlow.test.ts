// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('calculation flow', () => {
  it('calculates shortage from customer plan demand with current and future supply', async () => {
    const { app } = await createSeededTestApp()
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
        splits: [{ dcId: 'TST-DC-GANZHOU', splitQtyTon: 500 }],
      })
      .expect(201)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-HN-001', warehouseId: 'WH-003', productId: 'SKU-001', onHandQtyTon: 300 })
      .expect(201)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-HN-001',
        shipmentCode: 'SHIP-HN-001',
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '南沙港',
        targetWarehouseId: 'WH-003',
        eta: '2026-06-08',
        customsDays: 1,
        ciqDays: 0,
        portToWarehouseDays: 1,
      })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const result = await agent.get('/api/calculation/result').expect(200)

    expect(result.body.rows).toHaveLength(1)
    expect(result.body.rows[0].customerName).toBe('塔斯汀')
    expect(result.body.rows[0].dcName).toContain('赣州 DC')
    expect(result.body.rows[0].productName).toBe('土维艺起酥油')
    expect(result.body.rows[0].requiredQtyTon).toBe('500.000')
    expect(result.body.rows[0].allocatedQtyTon).toBe('400.000')
    expect(result.body.rows[0].shortageQtyTon).toBe('100.000')
  })

  it('alerts when an active customer plan becomes invalid before calculation', async () => {
    const { app } = await createSeededTestApp()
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
        splits: [{ dcId: 'TST-DC-SUZHOU', splitQtyTon: 16 }],
      })
      .expect(201)
    await agent.delete('/api/product-customer-bindings/PCB-SKU-001-CUST-001').expect(200)

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const allocations = await agent.get('/api/allocations').expect(200)
    const alerts = await agent.get('/api/alerts').expect(200)

    expect(allocations.body.rows).toHaveLength(0)
    expect(alerts.body.rows.some((row: { alert_type: string; reason: string }) =>
      row.alert_type === 'master_data_invalid' && row.reason === '该客户未供应该产品',
    )).toBe(true)
  })

  it('uses customer plan buffer and ignores manually inserted non-default routes in formal calculation', async () => {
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
        planningBufferPct: 110,
        splits: [{ dcId: 'TST-DC-SUZHOU', splitQtyTon: 100 }],
      })
      .expect(201)
    await pool.query(
      `insert into customer_dc_warehouse_routes
        (id, customer_id, dc_id, warehouse_id, route_role, priority, transport_days, status)
       values ('ROUTE-TST-DC-SUZHOU-WH-002-BACKUP', 'CUST-001', 'TST-DC-SUZHOU', 'WH-002', 'backup', 2, 2, 'active')
       on conflict do nothing`,
    )
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SAFETY-DEFAULT', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 105 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SAFETY-BACKUP', warehouseId: 'WH-002', productId: 'SKU-001', onHandQtyTon: 1000 })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const result = await agent.get('/api/calculation/result').expect(200)
    const allocations = await agent.get('/api/allocations').expect(200)

    expect(result.body.rows).toHaveLength(1)
    expect(result.body.rows[0].requiredQtyTon).toBe('110.000')
    expect(result.body.rows[0].allocatedQtyTon).toBe('105.000')
    expect(result.body.rows[0].shortageQtyTon).toBe('5.000')
    expect(
      allocations.body.rows.map((row: { source_warehouse_id: string; allocated_qty_ton: string }) => ({
        warehouseId: row.source_warehouse_id,
        quantityTon: Number(row.allocated_qty_ton),
      })),
    ).toEqual([{ warehouseId: 'WH-001', quantityTon: 105 }])
  })

  it('creates runway, overstock, shipment delay alerts and quota rows during calculation', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.patch('/api/parameters/alert_runway_warning_days').send({ value: 14 }).expect(200)
    await agent.patch('/api/parameters/alert_runway_critical_days').send({ value: 7 }).expect(200)
    await agent.patch('/api/parameters/overstock_dos_threshold_days').send({ value: 50 }).expect(200)
    await agent.patch('/api/parameters/shipment_delay_warn_days').send({ value: 5 }).expect(200)
    await agent.patch('/api/parameters/demand_consumption_lookback_days').send({ value: 30 }).expect(200)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-RUNWAY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-OVERSTOCK', warehouseId: 'WH-003', productId: 'SKU-001', onHandQtyTon: 600 })
      .expect(201)
    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-DELAY-ALERT',
        shipmentCode: 'SHIP-DELAY-ALERT',
        productId: 'SKU-001',
        quantityTon: 400,
        targetWarehouseId: 'WH-001',
        eta: '2026-04-01',
        customsDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(201)
    await agent
      .post('/api/actual-pickups')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        productId: 'SKU-001',
        outboundDate: '2026-04-30',
        qtyTon: 480,
      })
      .expect(201)
    await agent
      .post('/api/actual-pickups')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-GANZHOU',
        productId: 'SKU-001',
        outboundDate: '2026-04-30',
        qtyTon: 8,
      })
      .expect(201)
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
        splits: [{ dcId: 'TST-DC-SUZHOU', splitQtyTon: 64 }],
      })
      .expect(201)
    await agent.post('/api/calculation/run').send({ today: '2026-05-01' }).expect(200)

    const alerts = await agent.get('/api/alerts').expect(200)
    expect(alerts.body.rows.some((row: { alert_type: string; risk_level: string }) =>
      row.alert_type === 'inventory_runway' && row.risk_level === 'P0',
    )).toBe(true)
    expect(alerts.body.rows.some((row: { alert_type: string }) => row.alert_type === 'overstock')).toBe(true)
    expect(alerts.body.rows.some((row: { alert_type: string }) => row.alert_type === 'shipment_delay')).toBe(true)

    const quotas = await agent.get('/api/quotas').expect(200)
    expect(quotas.body.rows.some((row: { demand_id: string; source: string }) =>
      row.demand_id === 'PLAN-SPLIT' || row.source === 'auto',
    )).toBe(true)

    const quotaId = quotas.body.rows.find((row: { id: string }) => row.id)?.id
    expect(quotaId).toBeTruthy()
    await agent.post(`/api/quotas/${quotaId}/lock`).send({}).expect(200)
    await pool.query('update dc_warehouse_quotas set required_qty_ton = 999 where id = $1', [quotaId])
    await agent.post('/api/calculation/run').send({ today: '2026-05-01' }).expect(200)
    const locked = await pool.query(
      'select required_qty_ton, source from dc_warehouse_quotas where id = $1',
      [quotaId],
    )
    expect(Number(locked.rows[0].required_qty_ton)).toBe(999)
    expect(locked.rows[0].source).toBe('manual')
  })
})
