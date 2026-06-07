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
  it('requires first-day inventory to cover the full monthly customer plan', async () => {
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
      .send({ id: 'INV-MONTHLY-FIRST-DAY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 200 })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const shortages = await agent.get('/api/shortages').expect(200)

    expect(shortages.body.rows).toHaveLength(1)
    expect(shortages.body.rows[0].demand_id).toContain('PLAN-SPLIT-')
    expect(String(shortages.body.rows[0].demand_date).slice(0, 10)).toBe('2026-06-01')
    expect(Number(shortages.body.rows[0].required_qty_ton)).toBe(300)
    expect(Number(shortages.body.rows[0].allocated_qty_ton)).toBe(200)
    expect(Number(shortages.body.rows[0].shortage_qty_ton)).toBe(100)
  })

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
        splits: [{ warehouseId: 'WH-003', splitQtyTon: 500 }],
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
    const result = await agent.get('/api/shortage-worklist?customerId=CUST-001&productId=SKU-001').expect(200)

    expect(result.body.rows).toHaveLength(1)
    expect(result.body.rows[0].customerName).toBe('塔斯汀')
    expect(result.body.rows[0].warehouseName).toBe('广州黄埔仓')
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
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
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

  it('uses customer plan buffer and does not borrow inventory from another warehouse', async () => {
    const { app } = await createSeededTestApp()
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
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 100 }],
      })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SAFETY-DEFAULT', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 105 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SAFETY-BACKUP', warehouseId: 'WH-002', productId: 'SKU-001', onHandQtyTon: 1000 })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    const result = await agent.get('/api/shortage-worklist?customerId=CUST-001&productId=SKU-001').expect(200)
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

  it('creates runway, overstock, shipment delay alerts and replenishment requirements during calculation', async () => {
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
      .post('/api/customer-orders')
      .send({
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: '2026-04-30',
        qtyTon: 480,
      })
      .expect(201)
    await agent
      .post('/api/customer-orders')
      .send({
        customerId: 'CUST-001',
        warehouseId: 'WH-003',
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
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 64 }],
      })
      .expect(201)
    await agent.post('/api/calculation/run').send({ today: '2026-05-01' }).expect(200)

    const alerts = await agent.get('/api/alerts').expect(200)
    expect(alerts.body.rows.some((row: { alert_type: string; risk_level: string }) =>
      row.alert_type === 'inventory_runway' && row.risk_level === 'P0',
    )).toBe(true)
    expect(alerts.body.rows.some((row: { alert_type: string }) => row.alert_type === 'overstock')).toBe(true)
    expect(alerts.body.rows.some((row: { alert_type: string }) => row.alert_type === 'shipment_delay')).toBe(true)

    const requirements = await pool.query<{ demand_id: string; source: string }>(
      'select demand_id, source from warehouse_replenishment_requirements',
    )
    expect(requirements.rows.some((row) => row.demand_id === 'PLAN-SPLIT' || row.source === 'auto')).toBe(true)
  })
})
