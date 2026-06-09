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
      `insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, is_substitutable)
       values ('SKU-003', 'SKU-003', '同系列不可替代起酥油', '起酥油', '16kg/箱', 16, 62.5, false)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id, is_substitutable, substitution_priority)
       values
        ('PCB-WH-TASTIEN-TWY', 'SKU-001', 'CUST-001', true, 1),
        ('PCB-WH-A-TWY', 'SKU-001', 'CUST-A', true, 1),
        ('PCB-WH-B-ZWY', 'SKU-002', 'CUST-002', true, 1)`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values
        ('PCS-WH-TASTIEN-ZWY', 'CUST-001', 'SKU-001', 'SKU-002', 1)`,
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
      .post('/api/inventories')
      .send({ id: 'INV-WH-NON-SUB', warehouseId: 'WH-001', productId: 'SKU-003', onHandQtyTon: 30 })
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
    expect(overview.body.summary).toMatchObject({
      currentShortageCount: 0,
      futureShortageCount: 1,
      okCount: 0,
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '60.000',
      earliestShortageDate: '2026-06-20',
      affectedCustomerCount: 1,
    })
    const poolRow = overview.body.pools.find((row: { warehouseId: string; productFamily: string }) =>
      row.warehouseId === 'WH-001' && row.productFamily === '起酥油',
    )
    expect(poolRow).toMatchObject({
      warehouseId: 'WH-001',
      productFamily: '起酥油',
      productIds: ['SKU-001', 'SKU-002', 'SKU-003'],
      acceptedCoverageProductIds: ['SKU-001', 'SKU-002'],
      currentAvailableQtyTon: '210.000',
      futureShortageQtyTon: '60.000',
      nearestShortageDate: '2026-06-20',
      riskLevel: 'warning',
      demandCustomerCount: 3,
      affectedCustomerCount: 1,
    })
    expect(poolRow.productLabels).toEqual([
      expect.stringContaining('土维艺'),
      expect.stringContaining('紫维艺'),
      expect.stringContaining('同系列不可替代'),
    ])
    expect(poolRow.acceptedCoverageProductLabels).toEqual([
      expect.stringContaining('土维艺'),
      expect.stringContaining('紫维艺'),
    ])
    expect(poolRow.acceptedCoverageProductLabels.join('、')).not.toContain('同系列不可替代')
    expect(poolRow.suggestedAction).not.toContain('同系列不可替代')
    expect(poolRow.skuRows.map((row: { productId: string }) => row.productId).sort()).toEqual(['SKU-001', 'SKU-002', 'SKU-003'])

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
    expect(purpleRow.acceptedCustomers.map((customer: { customerId: string }) => customer.customerId).sort()).toEqual(['CUST-002'])
  })

  it('does not overstate accepted coverage SKUs from unaffected or non-substitutable pool rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values
        ('CUST-LIMIT', 'CUST-LIMIT', '只认土维艺客户'),
        ('CUST-FLEX', 'CUST-FLEX', '已覆盖灵活客户'),
        ('CUST-NON-SUB', 'CUST-NON-SUB', '不可替代客户')
       on conflict (id) do nothing`,
    )
    await pool.query(
      `update products
       set product_family = '起酥油', is_substitutable = true
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, is_substitutable)
       values ('SKU-003', 'SKU-003', '同系列不可替代起酥油', '起酥油', '16kg/箱', 16, 62.5, false)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id, is_substitutable, substitution_priority)
       values
        ('PCB-LIMIT-TWY', 'SKU-001', 'CUST-LIMIT', true, 1),
        ('PCB-FLEX-TWY', 'SKU-001', 'CUST-FLEX', true, 1),
        ('PCB-FLEX-ZWY', 'SKU-002', 'CUST-FLEX', true, 2),
        ('PCB-NON-SUB', 'SKU-003', 'CUST-NON-SUB', false, 1)`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-LIMIT-TWY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-FLEX-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-NON-SUB', warehouseId: 'WH-001', productId: 'SKU-003', onHandQtyTon: 10 })
      .expect(201)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-LIMIT',
        customerId: 'CUST-LIMIT',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 30,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 30 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-FLEX',
        customerId: 'CUST-FLEX',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 10,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 10 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-NON-SUB',
        customerId: 'CUST-NON-SUB',
        productId: 'SKU-003',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 30,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 30 }],
      })
      .expect(201)

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=60').expect(200)
    const poolRow = overview.body.pools.find((row: { warehouseId: string; productFamily: string }) =>
      row.warehouseId === 'WH-001' && row.productFamily === '起酥油',
    )

    expect(poolRow.productIds).toEqual(['SKU-001', 'SKU-002', 'SKU-003'])
    expect(poolRow.productLabels.join('、')).toContain('紫维艺')
    expect(poolRow.productLabels.join('、')).toContain('同系列不可替代')
    expect(poolRow.acceptedCoverageProductIds).toEqual(['SKU-001'])
    expect(poolRow.acceptedCoverageProductLabels.join('、')).toContain('土维艺')
    expect(poolRow.acceptedCoverageProductLabels.join('、')).not.toContain('紫维艺')
    expect(poolRow.acceptedCoverageProductLabels.join('、')).not.toContain('同系列不可替代')
    expect(poolRow.suggestedAction).not.toContain('紫维艺')
    expect(poolRow.suggestedAction).not.toContain('同系列不可替代')
  })
})
