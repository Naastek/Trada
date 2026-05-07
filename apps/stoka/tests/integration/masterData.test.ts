// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('master data api', () => {
  it('creates product, customer, current supply relation, owned DC and route with logs', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-003', productCode: 'SKU-003', productName: '起酥油3', boxConversionRate: 80 })
      .expect(201)
    await agent
      .post('/api/customers')
      .send({ id: 'CUST-003', customerCode: 'CUST-003', customerName: '新客户' })
      .expect(201)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-003', customerId: 'CUST-003' })
      .expect(201)
    await agent
      .post('/api/customer-dcs')
      .send({
        id: 'NEW-DC-001',
        customerId: 'CUST-003',
        dcCode: 'NEW-DC-001',
        dcName: '新客户华东 DC',
        safetyStockRatio: 12,
      })
      .expect(201)
    await agent
      .post('/api/customer-dc-warehouse-routes')
      .send({
        customerId: 'CUST-003',
        dcId: 'NEW-DC-001',
        warehouseId: 'WH-001',
        routeRole: 'default',
        priority: 1,
        transportDays: 2,
      })
      .expect(201)

    const logs = await pool.query('select count(*)::int as count from operation_logs')
    expect(logs.rows[0].count).toBeGreaterThanOrEqual(5)
  })

  it('does not keep legacy demand mode fields on customer records', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const created = await agent
      .post('/api/customers')
      .send({
        id: 'CUST-LEGACY-MODE',
        customerCode: 'CUST-LEGACY-MODE',
        customerName: '旧模式测试客户',
        demandMode: 'historical_manual',
        defaultForecastMethod: 'manual_split',
      })
      .expect(201)

    expect(created.body.row).toMatchObject({
      id: 'CUST-LEGACY-MODE',
      customerCode: 'CUST-LEGACY-MODE',
      customerName: '旧模式测试客户',
    })
    expect(created.body.row).not.toHaveProperty('demandMode')
    expect(created.body.row).not.toHaveProperty('defaultForecastMethod')

    const listed = await agent.get('/api/customers').expect(200)
    const row = listed.body.rows.find((customer: { id: string }) => customer.id === 'CUST-LEGACY-MODE')
    expect(row).not.toHaveProperty('demand_mode')
    expect(row).not.toHaveProperty('default_forecast_method')
  })

  it('rejects inactive status when creating a customer supplied product', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-INACTIVE-BIND', productCode: 'SKU-INACTIVE-BIND', productName: '待供应产品', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-INACTIVE-BIND', customerId: 'CUST-001', status: 'inactive' })
      .expect(400)

    const binding = await pool.query(
      "select 1 from product_customer_bindings where id = 'PCB-SKU-INACTIVE-BIND-CUST-001'",
    )
    expect(binding.rowCount).toBe(0)
  })

  it('rejects customer supply for a stopped product', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({
        id: 'SKU-STOPPED-SUPPLY',
        productCode: 'SKU-STOPPED-SUPPLY',
        productName: '停止供应产品',
        boxWeightKg: 16,
        status: 'inactive',
      })
      .expect(201)
    const response = await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-STOPPED-SUPPLY', customerId: 'CUST-001' })
      .expect(400)

    expect(response.body.message).toBe('产品已停用')
  })

  it('does not create duplicate customer supplied products', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-001', customerId: 'CUST-001' })
      .expect(400)

    const binding = await pool.query(
      "select count(*)::int as count from product_customer_bindings where product_id = 'SKU-001' and customer_id = 'CUST-001'",
    )
    expect(binding.rows[0].count).toBe(1)
  })

  it('rejects route when DC belongs to another customer', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-dc-warehouse-routes')
      .send({
        customerId: 'CUST-001',
        dcId: 'ZX-DC-JINJIANG',
        warehouseId: 'WH-001',
        routeRole: 'default',
      })
      .expect(400)
  })

  it('keeps only one active default route for each customer DC', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-dc-warehouse-routes')
      .send({
        id: 'ROUTE-TST-DC-SUZHOU-WH-002',
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        warehouseId: 'WH-002',
        routeRole: 'default',
        priority: 1,
        transportDays: 2,
      })
      .expect(201)

    const routes = await pool.query(
      `select id, warehouse_id, status
       from customer_dc_warehouse_routes
       where customer_id = 'CUST-001'
         and dc_id = 'TST-DC-SUZHOU'
         and route_role = 'default'
       order by id`,
    )

    expect(routes.rows).toEqual([
      { id: 'ROUTE-TST-DC-SUZHOU-WH-001', warehouse_id: 'WH-001', status: 'inactive' },
      { id: 'ROUTE-TST-DC-SUZHOU-WH-002', warehouse_id: 'WH-002', status: 'active' },
    ])

    const visibleRoutes = await agent.get('/api/customer-dc-warehouse-routes').expect(200)
    expect(visibleRoutes.body.rows.some((row: { id: string; status: string }) =>
      row.id === 'ROUTE-TST-DC-SUZHOU-WH-001' && row.status === 'inactive',
    )).toBe(true)
  })

  it('lists only customer supplied products whose SKU is still supplied', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({
        id: 'SKU-STOPPED-LIST',
        productCode: 'SKU-STOPPED-LIST',
        productName: '列表过滤停供产品',
        boxWeightKg: 16,
      })
      .expect(201)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-STOPPED-LIST', customerId: 'CUST-001' })
      .expect(201)
    await agent.patch('/api/products/SKU-STOPPED-LIST').send({ status: 'inactive' }).expect(200)

    const visibleBindings = await agent.get('/api/product-customer-bindings').expect(200)

    expect(visibleBindings.body.rows.map((row: { id: string }) => row.id)).toEqual([
      'PCB-SKU-001-CUST-001',
      'PCB-SKU-002-CUST-002',
    ])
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
        priority: 2,
      })
      .expect(400)

    const route = await agent
      .post('/api/customer-dc-warehouse-routes')
      .send({
        id: 'ROUTE-TST-DC-SUZHOU-WH-002-ONLY',
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        warehouseId: 'WH-002',
        transportDays: 2,
      })
      .expect(201)

    expect(route.body.row).toMatchObject({
      customerId: 'CUST-001',
      dcId: 'TST-DC-SUZHOU',
      warehouseId: 'WH-002',
      transportDays: 2,
    })

    await agent
      .patch(`/api/customer-dc-warehouse-routes/${route.body.row.id}`)
      .send({ transportDays: -1 })
      .expect(400)
  })

  it('updates product specs, customer details and route mappings', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const product = await agent
      .patch('/api/products/SKU-001')
      .send({
        productName: '土维艺起酥油-16KG',
        productFamily: '起酥油系列',
        specification: '16kg/箱',
        boxWeightKg: 16,
        minProductionQty: 12,
        shelfLifeDays: 365,
        status: 'active',
      })
      .expect(200)
    expect(product.body.row.productName).toBe('土维艺起酥油-16KG')
    expect(product.body.row.boxConversionRate).toBe('62.500')

    const customer = await agent
      .patch('/api/customers/CUST-001')
      .send({
        customerName: '塔斯汀供应链',
        status: 'active',
      })
      .expect(200)
    expect(customer.body.row.customerName).toBe('塔斯汀供应链')

    const route = await agent
      .patch('/api/customer-dc-warehouse-routes/ROUTE-TST-DC-SUZHOU-WH-001')
      .send({ warehouseId: 'WH-003', routeRole: 'default', priority: 3, transportDays: 5, status: 'active' })
      .expect(200)
    expect(route.body.row.warehouseId).toBe('WH-003')
    expect(route.body.row.transportDays).toBe(5)

    const dc = await agent
      .patch('/api/customer-dcs/TST-DC-SUZHOU')
      .send({ safetyStockRatio: 15, demandSplitRatio: 45 })
      .expect(200)
    expect(dc.body.row.safetyStockRatio).toBe('15.00')
    expect(dc.body.row.demandSplitRatio).toBe('45.00')

    const visibleDcs = await agent.get('/api/customer-dcs').expect(200)
    expect(
      Number(visibleDcs.body.rows.find((row: { id: string }) => row.id === 'TST-DC-SUZHOU')?.demand_split_ratio),
    ).toBe(45)

    const logs = await pool.query(
      `select action_type, object_type
       from operation_logs
       where action_type = 'update'
       order by created_at desc`,
    )
    expect(logs.rows.length).toBeGreaterThanOrEqual(4)
  })

  it('derives warehouse name and type from the configured port', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const created = await agent
      .post('/api/warehouses')
      .send({
        id: 'WH-PORT-RULE',
        warehouseCode: '99-PORT-RULE',
        warehouseName: '不应使用的仓库名',
        portName: '福建厦门港口',
        warehouseType: '不应使用的类型',
      })
      .expect(201)

    expect(created.body.row.warehouseName).toBe('福建厦门仓')
    expect(created.body.row.warehouseType).toBe('星双耀港口大仓')

    const updated = await agent
      .patch('/api/warehouses/WH-PORT-RULE')
      .send({ warehouseName: '仍然不应使用', portName: '浙江宁波' })
      .expect(200)

    expect(updated.body.row.warehouseName).toBe('浙江宁波仓')
    expect(updated.body.row.warehouseType).toBe('星双耀港口大仓')
  })

  it('uses the default safety stock ratio when creating a customer DC without an override', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.patch('/api/parameters/safety_stock_ratio').send({ value: 12 }).expect(200)

    const created = await agent
      .post('/api/customer-dcs')
      .send({
        id: 'DC-SAFETY-DEFAULT',
        customerId: 'CUST-001',
        dcCode: 'DC-SAFETY-DEFAULT',
        dcName: '默认安全库存 DC',
      })
      .expect(201)

    expect(created.body.row.safetyStockRatio).toBe('12.00')
  })

  it('does not allow changing current supply relation identity or status', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .patch('/api/product-customer-bindings/PCB-SKU-001-CUST-001')
      .send({ productId: 'SKU-002', customerId: 'CUST-001', status: 'inactive' })
      .expect(400)
  })

  it('deletes a current supply relation while preserving existing customer plans for audit', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SUPPLY-DELETE',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-01',
        totalQtyTon: 16,
        splits: [{ dcId: 'TST-DC-SUZHOU', splitQtyTon: 16 }],
      })
      .expect(201)

    await agent.delete('/api/product-customer-bindings/PCB-SKU-001-CUST-001').expect(200)

    const binding = await pool.query("select 1 from product_customer_bindings where id = 'PCB-SKU-001-CUST-001'")
    expect(binding.rowCount).toBe(0)
    const plan = await pool.query("select 1 from customer_plans where id = 'PLAN-SUPPLY-DELETE'")
    expect(plan.rowCount).toBe(1)
  })

  it('permanently deletes supply and route records that are no longer needed', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-DEL', productCode: 'SKU-DEL', productName: '待删除产品', boxWeightKg: 10 })
      .expect(201)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-DEL', customerId: 'CUST-001' })
      .expect(201)
    await agent
      .post('/api/customer-dcs')
      .send({
        id: 'DEL-DC-001',
        customerId: 'CUST-001',
        dcCode: 'DEL-DC-001',
        dcName: '待删除映射 DC',
      })
      .expect(201)
    await agent
      .post('/api/customer-dc-warehouse-routes')
      .send({
        id: 'ROUTE-DELETE-001',
        customerId: 'CUST-001',
        dcId: 'DEL-DC-001',
        warehouseId: 'WH-001',
        routeRole: 'default',
      })
      .expect(201)

    await agent.delete('/api/product-customer-bindings/PCB-SKU-DEL-CUST-001').expect(200)
    await agent.delete('/api/customer-dc-warehouse-routes/ROUTE-DELETE-001').expect(200)

    const binding = await pool.query("select 1 from product_customer_bindings where id = 'PCB-SKU-DEL-CUST-001'")
    expect(binding.rowCount).toBe(0)
    const route = await pool.query("select 1 from customer_dc_warehouse_routes where id = 'ROUTE-DELETE-001'")
    expect(route.rowCount).toBe(0)

    const visibleBindings = await agent.get('/api/product-customer-bindings').expect(200)
    expect(visibleBindings.body.rows.some((row: { id: string }) => row.id === 'PCB-SKU-DEL-CUST-001')).toBe(false)
    const visibleRoutes = await agent.get('/api/customer-dc-warehouse-routes').expect(200)
    expect(visibleRoutes.body.rows.some((row: { id: string }) => row.id === 'ROUTE-DELETE-001')).toBe(false)
  })

  it('permanently deletes unused master data records', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.delete('/api/products/SKU-001').expect(200)
    await agent.delete('/api/customers/CUST-002').expect(200)
    await agent.delete('/api/customer-dcs/TST-DC-GANZHOU').expect(200)
    await agent.delete('/api/warehouses/WH-010').expect(200)

    const [products, customers, dcs, warehouses] = await Promise.all([
      agent.get('/api/products').expect(200),
      agent.get('/api/customers').expect(200),
      agent.get('/api/customer-dcs').expect(200),
      agent.get('/api/warehouses').expect(200),
    ])

    expect(products.body.rows.some((row: { id: string }) => row.id === 'SKU-001')).toBe(false)
    expect(customers.body.rows.some((row: { id: string }) => row.id === 'CUST-002')).toBe(false)
    expect(dcs.body.rows.some((row: { id: string }) => row.id === 'TST-DC-GANZHOU')).toBe(false)
    expect(warehouses.body.rows.some((row: { id: string }) => row.id === 'WH-010')).toBe(false)

    await expect(pool.query("select 1 from products where id = 'SKU-001'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query("select 1 from customers where id = 'CUST-002'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query("select 1 from customer_dcs where id = 'TST-DC-GANZHOU'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query("select 1 from warehouses where id = 'WH-010'")).resolves.toMatchObject({ rowCount: 0 })
  })

  it('purges legacy soft-deleted operational rows before hard-deleting master data', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query(`
      insert into demand_plans (
        id,
        customer_id,
        dc_id,
        product_id,
        demand_type,
        demand_date,
        demand_start_date,
        demand_end_date,
        quantity_ton,
        source,
        status
      )
      values (
        'DEM-LEGACY-CANCELLED',
        'CUST-001',
        'TST-DC-SUZHOU',
        'SKU-001',
        'precise',
        '2026-06-10',
        '2026-06-10',
        '2026-06-10',
        10,
        'manual',
        'cancelled'
      )
    `)
    await pool.query(`
      insert into shipments (
        id,
        shipment_code,
        product_id,
        quantity_ton,
        destination_port,
        target_warehouse_id,
        expected_available_date,
        status
      )
      values (
        'SHIP-LEGACY-DELETED',
        'SHIP-LEGACY-DELETED',
        'SKU-001',
        10,
        '上海',
        'WH-001',
        '2026-06-10',
        'deleted'
      )
    `)

    await agent.get('/api/demands').expect(404, { message: '接口不存在' })
    const shipments = await agent.get('/api/shipments').expect(200)
    expect(shipments.body.rows.some((row: { id: string }) => row.id === 'SHIP-LEGACY-DELETED')).toBe(false)

    await agent.delete('/api/products/SKU-001').expect(200)

    await expect(pool.query("select 1 from demand_plans where id = 'DEM-LEGACY-CANCELLED'")).resolves.toMatchObject({
      rowCount: 0,
    })
    await expect(pool.query("select 1 from shipments where id = 'SHIP-LEGACY-DELETED'")).resolves.toMatchObject({
      rowCount: 0,
    })
    await expect(pool.query("select 1 from products where id = 'SKU-001'")).resolves.toMatchObject({ rowCount: 0 })
  })

  it('permanently deletes an unused product SKU and its customer bindings', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-HARD-DEL', productCode: 'SKU-HARD-DEL', productName: '彻底删除测试产品', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-HARD-DEL', customerId: 'CUST-001' })
      .expect(201)

    await agent.delete('/api/products/SKU-HARD-DEL/hard').expect(200)

    const product = await pool.query("select 1 from products where id = 'SKU-HARD-DEL'")
    expect(product.rowCount).toBe(0)
    const bindings = await pool.query("select 1 from product_customer_bindings where product_id = 'SKU-HARD-DEL'")
    expect(bindings.rowCount).toBe(0)
  })

  it('blocks permanent product deletion when business records still reference the SKU', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-HARD-BLOCK', productCode: 'SKU-HARD-BLOCK', productName: '引用中产品', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-HARD-BLOCK', customerId: 'CUST-001' })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-HARD-BLOCK',
        customerId: 'CUST-001',
        productId: 'SKU-HARD-BLOCK',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-01',
        totalQtyTon: 16,
        splits: [{ dcId: 'TST-DC-SUZHOU', splitQtyTon: 16 }],
      })
      .expect(201)

    const response = await agent.delete('/api/products/SKU-HARD-BLOCK/hard').expect(400)
    expect(response.body.message).toContain('产品已有业务记录')

    const product = await pool.query("select status from products where id = 'SKU-HARD-BLOCK'")
    expect(product.rows[0].status).toBe('active')
  })
})
