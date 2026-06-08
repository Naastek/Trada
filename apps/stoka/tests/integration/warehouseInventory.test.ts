// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('warehouse inventory overview', () => {
  it('shows warehouse SKU stock and substitutable customer shortage risk', async () => {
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
       set product_family = '起酥油', is_substitutable = true
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
        ('PCB-WH-TASTIEN-TWY', 'SKU-001', 'CUST-001'),
        ('PCB-WH-TASTIEN-ZWY', 'SKU-002', 'CUST-001'),
        ('PCB-WH-A-TWY', 'SKU-001', 'CUST-A'),
        ('PCB-WH-B-ZWY', 'SKU-002', 'CUST-002')`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-WH-TWY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-WH-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 80 })
      .expect(201)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-WH-TASTIEN',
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
        id: 'PLAN-WH-A',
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
        id: 'PLAN-WH-B',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 50,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 50 }],
      })
      .expect(201)

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=60').expect(200)
    const soilRow = overview.body.rows.find((row: { warehouseId: string; productId: string }) =>
      row.warehouseId === 'WH-001' && row.productId === 'SKU-001',
    )
    const purpleRow = overview.body.rows.find((row: { warehouseId: string; productId: string }) =>
      row.warehouseId === 'WH-001' && row.productId === 'SKU-002',
    )

    expect(soilRow).toMatchObject({
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      productFamily: '起酥油',
      currentAvailableQtyTon: '100.000',
      futureShortageQtyTon: '60.000',
      nearestShortageDate: '2026-06-20',
      nearestShortageCustomerId: 'CUST-001',
      riskLevel: 'warning',
    })
    expect(soilRow.acceptedCustomers.map((customer: { customerId: string }) => customer.customerId).sort()).toEqual([
      'CUST-001',
      'CUST-A',
    ])
    expect(soilRow.demandCustomers.find((customer: { customerId: string }) => customer.customerId === 'CUST-A'))
      .toMatchObject({ requiredQtyTon: '70.000', shortageQtyTon: '0.000' })
    expect(soilRow.demandCustomers.find((customer: { customerId: string }) => customer.customerId === 'CUST-001'))
      .toMatchObject({ requiredQtyTon: '120.000', allocatedQtyTon: '60.000', shortageQtyTon: '60.000' })
    expect(soilRow.suggestedAction).toContain('2026-06-20')

    expect(purpleRow).toMatchObject({
      warehouseId: 'WH-001',
      productId: 'SKU-002',
      currentAvailableQtyTon: '80.000',
      futureShortageQtyTon: '0.000',
      riskLevel: 'ok',
    })
    expect(purpleRow.acceptedCustomers.map((customer: { customerId: string }) => customer.customerId).sort()).toEqual([
      'CUST-001',
      'CUST-002',
    ])
  })
})
