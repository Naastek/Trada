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
  it('calculates shortage for 华南 DC 土维艺起酥油 demand with current and future supply', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/demands')
      .send({
        id: 'DEM-HN-001',
        customerId: 'CUST-001',
        dcId: 'TST-DC-002',
        productId: 'SKU-001',
        demandType: 'precise',
        demandDate: '2026-06-20',
        quantityTon: 500,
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
        customsDays: 7,
        inspectionDelayDays: 0,
        portToWarehouseDays: 3,
      })
      .expect(201)

    await agent.post('/api/calculation/run').send({}).expect(200)
    const result = await agent.get('/api/calculation/result').expect(200)

    expect(result.body.rows).toHaveLength(1)
    expect(result.body.rows[0].customerName).toBe('塔斯汀')
    expect(result.body.rows[0].dcName).toContain('华南 DC')
    expect(result.body.rows[0].productName).toBe('土维艺起酥油')
    expect(result.body.rows[0].requiredQtyTon).toBe('500.000')
    expect(result.body.rows[0].allocatedQtyTon).toBe('400.000')
    expect(result.body.rows[0].shortageQtyTon).toBe('100.000')

    const filtered = await agent.get('/api/calculation/result?customerId=CUST-002').expect(200)
    expect(filtered.body.rows).toHaveLength(0)
  })

  it('skips demands when customer supply relationship is no longer current before calculation', async () => {
	    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/demands')
      .send({
        id: 'DEM-DISABLED-BINDING',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandType: 'precise',
        demandDate: '2026-06-20',
        quantityTon: 50,
      })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-DISABLED-BINDING', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 50 })
      .expect(201)
	    await agent.delete('/api/product-customer-bindings/PCB-SKU-001-CUST-001').expect(200)

    await agent.post('/api/calculation/run').send({}).expect(200)
    const allocations = await agent.get('/api/allocations').expect(200)
    const alerts = await agent.get('/api/alerts').expect(200)

    expect(allocations.body.rows).toHaveLength(0)
    expect(alerts.body.rows.some((row: { alert_type: string; reason: string }) =>
      row.alert_type === 'master_data_invalid' && row.reason === '该客户未供应该产品',
    )).toBe(true)
  })

  it('uses customer DC safety ratio and backup routes in formal calculation', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query("update customer_dcs set safety_stock_ratio = 10 where id = 'TST-DC-001'")
    await pool.query(
      `insert into customer_dc_warehouse_routes
        (id, customer_id, dc_id, warehouse_id, route_role, priority, transport_days, status)
       values ('ROUTE-TST-DC-001-WH-002-BACKUP', 'CUST-001', 'TST-DC-001', 'WH-002', 'backup', 2, 2, 'active')
       on conflict do nothing`,
    )
    await agent
      .post('/api/demands')
      .send({
        id: 'DEM-SAFETY-001',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandType: 'precise',
        demandDate: '2026-06-20',
        quantityTon: 100,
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

    await agent.post('/api/calculation/run').send({}).expect(200)
    const result = await agent.get('/api/calculation/result').expect(200)
    const allocations = await agent.get('/api/allocations').expect(200)

    expect(result.body.rows).toHaveLength(0)
    expect(
      allocations.body.rows.map((row: { source_warehouse_id: string; allocated_qty_ton: string }) => ({
        warehouseId: row.source_warehouse_id,
        quantityTon: Number(row.allocated_qty_ton),
      })),
    ).toEqual([
      { warehouseId: 'WH-001', quantityTon: 105 },
      { warehouseId: 'WH-002', quantityTon: 5 },
    ])
  })

  it('blocks permanent deletion of master data that business records still reference', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/demands')
      .send({
        id: 'DEM-DELETED-MASTER',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandType: 'precise',
        demandDate: '2026-06-20',
        quantityTon: 50,
      })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-DELETED-WH', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 50 })
      .expect(201)

    const productDelete = await agent.delete('/api/products/SKU-001').expect(400)
    expect(productDelete.body.message).toContain('产品已有业务记录')

    const customerDelete = await agent.delete('/api/customers/CUST-001').expect(400)
    expect(customerDelete.body.message).toContain('客户已有业务记录')

    const warehouseDelete = await agent.delete('/api/warehouses/WH-001').expect(400)
    expect(warehouseDelete.body.message).toContain('仓库已有业务记录')

    await expect(pool.query("select 1 from products where id = 'SKU-001'")).resolves.toMatchObject({ rowCount: 1 })
    await expect(pool.query("select 1 from customers where id = 'CUST-001'")).resolves.toMatchObject({ rowCount: 1 })
    await expect(pool.query("select 1 from warehouses where id = 'WH-001'")).resolves.toMatchObject({ rowCount: 1 })
  })
})
