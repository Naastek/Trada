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
  it('requires weekly cumulative supply to cover the monthly customer plan', async () => {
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

    // 月计划按周线性拆分（日速率 10 吨）：库存 200 吨覆盖到第三周中途，
    // 缺口落在 6/15、6/22、6/29 三个周需求点上，总缺口仍为 100 吨。
    const rows = [...shortages.body.rows].sort(
      (left: { demand_date: unknown }, right: { demand_date: unknown }) =>
        String(left.demand_date).localeCompare(String(right.demand_date)),
    )
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row.demand_id).toContain('PLAN-SPLIT-')
    }
    expect(rows.map((row: { demand_date: unknown }) => String(row.demand_date).slice(0, 10))).toEqual([
      '2026-06-15',
      '2026-06-22',
      '2026-06-29',
    ])
    expect(rows.map((row: { shortage_qty_ton: unknown }) => Number(row.shortage_qty_ton))).toEqual([10, 70, 20])
  })

  it('persists and filters shortages for all customer plan models', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-THREE-MODELS',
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
      .send({ id: 'INV-THREE-MODELS', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 200 })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)

    const modelCounts = await pool.query<{ plan_model: string; count: string }>(
      `select plan_model, count(*)::text as count
       from shortages
       group by plan_model
       order by plan_model`,
    )
    expect(modelCounts.rows).toEqual([
      { plan_model: 'daily_linear', count: '10' },
      { plan_model: 'iso_week_linear', count: '3' },
      { plan_model: 'month_start_full', count: '1' },
    ])

    const monthStart = await agent.get('/api/shortages?planModel=month_start_full').expect(200)
    expect(monthStart.body.rows.map((row: { demand_date: unknown; shortage_qty_ton: unknown }) => [
      String(row.demand_date).slice(0, 10),
      Number(row.shortage_qty_ton),
    ])).toEqual([['2026-06-01', 100]])

    const daily = await agent.get('/api/shortages?planModel=daily_linear').expect(200)
    expect(daily.body.rows).toHaveLength(10)
    expect(daily.body.rows[0]).toMatchObject({ plan_model: 'daily_linear' })
    expect(String(daily.body.rows[0].demand_date).slice(0, 10)).toBe('2026-06-21')
  })

  it('calculates shortage from customer plan demand with current and ship schedule', async () => {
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

  it('calculates customer plan shortage using explicitly assigned backup products across customers', async () => {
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
       set product_family = '起酥油'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
        ('PCB-SUB-TASTIEN-TWY', 'SKU-001', 'CUST-001'),
        ('PCB-SUB-A-TWY', 'SKU-001', 'CUST-A'),
        ('PCB-SUB-B-ZWY', 'SKU-002', 'CUST-002')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values
        ('PCS-SUB-TASTIEN-ZWY', 'CUST-001', 'SKU-001', 'SKU-002', 1)`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-TWY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 80 })
      .expect(201)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SUB-TASTIEN',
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
        id: 'PLAN-SUB-A',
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
        id: 'PLAN-SUB-B',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 50,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 50 }],
      })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-09' }).expect(200)

    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(1)
    expect(shortages.body.rows[0]).toMatchObject({
      customer_id: 'CUST-001',
      product_id: 'SKU-001',
    })
    expect(Number(shortages.body.rows[0].shortage_qty_ton)).toBe(60)

    const allocations = await agent.get('/api/allocations').expect(200)
    const tastienAllocations = allocations.body.rows
      .filter((row: { customer_id: string }) => row.customer_id === 'CUST-001')
      .map((row: { product_id: string; allocated_qty_ton: string }) => ({
        productId: row.product_id,
        qtyTon: Number(row.allocated_qty_ton),
      }))
      .sort((left: { productId: string }, right: { productId: string }) => left.productId.localeCompare(right.productId))
    expect(tastienAllocations).toEqual([
      { productId: 'SKU-001', qtyTon: 30 },
      { productId: 'SKU-002', qtyTon: 30 },
    ])
  })

  it('does not substitute without an explicitly assigned backup product', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `update products
       set product_family = '起酥油'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
        ('PCB-NON-SUB-TWY', 'SKU-001', 'CUST-001'),
        ('PCB-NON-SUB-ZWY', 'SKU-002', 'CUST-001')`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-NON-SUB-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-NON-SUB',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 80,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 80 }],
      })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-09' }).expect(200)

    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(1)
    expect(shortages.body.rows[0]).toMatchObject({
      customer_id: 'CUST-001',
      product_id: 'SKU-001',
    })
    expect(Number(shortages.body.rows[0].shortage_qty_ton)).toBe(80)

    const allocations = await agent.get('/api/allocations').expect(200)
    expect(allocations.body.rows.filter((row: { customer_id: string }) => row.customer_id === 'CUST-001')).toHaveLength(0)
  })

  it('uses customer-scoped same-family substitution settings and priority', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `update products
       set product_family = '客户替代系列'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values
        ('SKU-SUB-PRIORITY', 'SKU-SUB-PRIORITY', '优先替代 SKU', '客户替代系列', '16kg/箱', 16, 62.5),
        ('SKU-SUB-OTHER-FAMILY', 'SKU-SUB-OTHER-FAMILY', '不同系列 SKU', '不同系列', '16kg/箱', 16, 62.5)`,
    )
    await pool.query(
      `insert into product_customer_bindings
        (id, product_id, customer_id)
       values
        ('PCB-SUB-SCOPE-REQ', 'SKU-001', 'CUST-001')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values
        ('PCS-SUB-SCOPE-HIGH', 'CUST-001', 'SKU-001', 'SKU-SUB-PRIORITY', 1),
        ('PCS-SUB-SCOPE-LOW', 'CUST-001', 'SKU-001', 'SKU-002', 2),
        ('PCS-SUB-SCOPE-OTHER-FAMILY', 'CUST-001', 'SKU-001', 'SKU-SUB-OTHER-FAMILY', 0)`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-SCOPE-HIGH', warehouseId: 'WH-001', productId: 'SKU-SUB-PRIORITY', onHandQtyTon: 60 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-SCOPE-LOW', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 60 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-SUB-SCOPE-OTHER-FAMILY', warehouseId: 'WH-001', productId: 'SKU-SUB-OTHER-FAMILY', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SUB-SCOPE',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 100,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 100 }],
      })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-09' }).expect(200)

    const allocations = await agent.get('/api/allocations').expect(200)
    expect(allocations.body.rows
      .filter((row: { customer_id: string }) => row.customer_id === 'CUST-001')
      .map((row: { product_id: string; allocated_qty_ton: string }) => ({
        productId: row.product_id,
        qtyTon: Number(row.allocated_qty_ton),
      }))).toEqual([
      { productId: 'SKU-SUB-PRIORITY', qtyTon: 60 },
      { productId: 'SKU-002', qtyTon: 40 },
    ])

    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(0)
  })

  it('only uses explicitly assigned same-family backup products without requiring customer supply bindings', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_substitutions')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `update products
       set product_family = '指定替代系列'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values
        ('SKU-DIRECT-CALC', 'SKU-DIRECT-CALC', '显式指定替代 SKU', '指定替代系列', '16kg/箱', 16, 62.5)`,
    )
    await pool.query(
      `insert into product_customer_bindings
        (id, product_id, customer_id)
       values
        ('PCB-DIRECT-CALC-REQ', 'SKU-001', 'CUST-001')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values
        ('PCS-DIRECT-CALC-ASSIGNED', 'CUST-001', 'SKU-001', 'SKU-DIRECT-CALC', 1)`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-DIRECT-CALC-UNASSIGNED', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-DIRECT-CALC-ASSIGNED', warehouseId: 'WH-001', productId: 'SKU-DIRECT-CALC', onHandQtyTon: 40 })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-DIRECT-CALC',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 60,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 60 }],
      })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-06-09' }).expect(200)

    const allocations = await agent.get('/api/allocations').expect(200)
    expect(allocations.body.rows
      .filter((row: { customer_id: string }) => row.customer_id === 'CUST-001')
      .map((row: { product_id: string; allocated_qty_ton: string }) => ({
        productId: row.product_id,
        qtyTon: Number(row.allocated_qty_ton),
      }))).toEqual([
      { productId: 'SKU-DIRECT-CALC', qtyTon: 40 },
    ])

    const shortages = await agent.get('/api/shortages').expect(200)
    expect(shortages.body.rows).toHaveLength(1)
    expect(shortages.body.rows[0]).toMatchObject({
      customer_id: 'CUST-001',
      product_id: 'SKU-001',
    })
    expect(Number(shortages.body.rows[0].shortage_qty_ton)).toBe(20)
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
