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
  it('creates product, customer, current supply relation and warehouse with logs', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-003', productCode: 'SKU-003', productName: '起酥油3', boxWeightKg: 12 })
      .expect(201)
    await agent
      .post('/api/customers')
      .send({ id: 'CUST-003', customerCode: 'CUST-003', customerName: '新客户' })
      .expect(201)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-003', customerId: 'CUST-003' })
      .expect(201)
    const warehouse = await agent
      .post('/api/warehouses')
      .send({
        id: 'WH-PORT-RULE',
        warehouseCode: '99-PORT-RULE',
        warehouseName: '不应使用的仓库名',
        portName: '福建厦门港口',
        warehouseType: '不应使用的类型',
      })
      .expect(201)

    expect(warehouse.body.row.warehouseName).toBe('福建厦门仓')
    expect(warehouse.body.row.warehouseType).toBe('星双耀港口大仓')
    const logs = await pool.query('select count(*)::int as count from operation_logs')
    expect(logs.rows[0].count).toBeGreaterThanOrEqual(4)
  })

  it('creates and updates products with substitutable flag', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const created = await agent
      .post('/api/products')
      .send({
        id: 'SKU-SUB-API',
        productCode: 'SKU-SUB-API',
        productName: '可替代测试 SKU',
        productFamily: '替代测试系列',
        boxWeightKg: 16,
        isSubstitutable: true,
      })
      .expect(201)

    expect(created.body.row).toMatchObject({
      id: 'SKU-SUB-API',
      isSubstitutable: true,
    })

    const listed = await agent.get('/api/products').expect(200)
    expect(listed.body.rows.find((row: { id: string }) => row.id === 'SKU-SUB-API')).toMatchObject({
      is_substitutable: true,
    })

    const updated = await agent
      .patch('/api/products/SKU-SUB-API')
      .send({ isSubstitutable: false })
      .expect(200)
    expect(updated.body.row).toMatchObject({
      id: 'SKU-SUB-API',
      isSubstitutable: false,
    })
  })

  it('creates guided customers and replaces accepted product pool atomically', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-GUIDE-A', productCode: 'SKU-GUIDE-A', productName: '引导产品 A', boxWeightKg: 16, isSubstitutable: true })
      .expect(201)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-GUIDE-B', productCode: 'SKU-GUIDE-B', productName: '引导产品 B', boxWeightKg: 16, isSubstitutable: true })
      .expect(201)

    const created = await agent
      .post('/api/customers/guided')
      .send({
        id: 'CUST-GUIDED',
        customerCode: 'CUST-GUIDED',
        customerName: '引导客户',
        acceptedProductIds: ['SKU-GUIDE-A', 'SKU-GUIDE-B'],
      })
      .expect(201)

    expect(created.body.row).toMatchObject({
      id: 'CUST-GUIDED',
      customerCode: 'CUST-GUIDED',
      customerName: '引导客户',
      acceptedProductIds: ['SKU-GUIDE-A', 'SKU-GUIDE-B'],
    })

    const replaced = await agent
      .put('/api/customers/CUST-GUIDED/accepted-products')
      .send({ productIds: ['SKU-GUIDE-B'] })
      .expect(200)
    expect(replaced.body.row).toMatchObject({
      customerId: 'CUST-GUIDED',
      acceptedProductIds: ['SKU-GUIDE-B'],
    })

    const bindings = await agent.get('/api/product-customer-bindings').expect(200)
    expect(bindings.body.rows
      .filter((row: { customer_id: string }) => row.customer_id === 'CUST-GUIDED')
      .map((row: { product_id: string }) => row.product_id)
      .sort()).toEqual(['SKU-GUIDE-B'])

    const logs = await pool.query(
      `select action_type, object_type
       from operation_logs
       where object_id like '%CUST-GUIDED%' or object_id like '%SKU-GUIDE%'
       order by created_at`,
    )
    expect(logs.rows.some((row) => row.object_type === 'product_customer_binding')).toBe(true)
  })

  it('stores customer-scoped substitution flags and priority on accepted products', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-CUST-SUB-A', productCode: 'SKU-CUST-SUB-A', productName: '客户替代 A', productFamily: '客户替代系列', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-CUST-SUB-B', productCode: 'SKU-CUST-SUB-B', productName: '客户替代 B', productFamily: '客户替代系列', boxWeightKg: 16 })
      .expect(201)

    await agent
      .post('/api/customers/guided')
      .send({
        id: 'CUST-SUB-CONFIG',
        customerCode: 'CUST-SUB-CONFIG',
        customerName: '客户替代配置',
        acceptedProducts: [
          { productId: 'SKU-CUST-SUB-A', isSubstitutable: true, substitutionPriority: 2 },
          { productId: 'SKU-CUST-SUB-B', isSubstitutable: true, substitutionPriority: 1 },
        ],
      })
      .expect(201)

    const listed = await agent.get('/api/product-customer-bindings').expect(200)
    expect(listed.body.rows
      .filter((row: { customer_id: string }) => row.customer_id === 'CUST-SUB-CONFIG')
      .map((row: { product_id: string; is_substitutable: boolean; substitution_priority: number }) => ({
        productId: row.product_id,
        isSubstitutable: row.is_substitutable,
        substitutionPriority: row.substitution_priority,
      }))
      .sort((left: { productId: string }, right: { productId: string }) => left.productId.localeCompare(right.productId))).toEqual([
        { productId: 'SKU-CUST-SUB-A', isSubstitutable: true, substitutionPriority: 2 },
        { productId: 'SKU-CUST-SUB-B', isSubstitutable: true, substitutionPriority: 1 },
      ])

    const updated = await agent
      .patch('/api/product-customer-bindings/PCB-SKU-CUST-SUB-A-CUST-SUB-CONFIG')
      .send({ isSubstitutable: false, substitutionPriority: 5 })
      .expect(200)

    expect(updated.body.row).toMatchObject({
      id: 'PCB-SKU-CUST-SUB-A-CUST-SUB-CONFIG',
      productId: 'SKU-CUST-SUB-A',
      customerId: 'CUST-SUB-CONFIG',
      isSubstitutable: false,
      substitutionPriority: 5,
    })

    const persisted = await pool.query(
      `select is_substitutable, substitution_priority
       from product_customer_bindings
       where id = 'PCB-SKU-CUST-SUB-A-CUST-SUB-CONFIG'`,
    )
    expect(persisted.rows[0]).toMatchObject({
      is_substitutable: false,
      substitution_priority: 5,
    })
  })

  it('stores directed customer substitute suppliers and rejects cross-family links', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-DIRECT-A', productCode: 'SKU-DIRECT-A', productName: '指定替代 A', productFamily: '指定替代系列', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-DIRECT-B', productCode: 'SKU-DIRECT-B', productName: '指定替代 B', productFamily: '指定替代系列', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-DIRECT-C', productCode: 'SKU-DIRECT-C', productName: '指定替代 C', productFamily: '指定替代系列', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-DIRECT-OTHER', productCode: 'SKU-DIRECT-OTHER', productName: '不同系列替代', productFamily: '另一个系列', boxWeightKg: 16 })
      .expect(201)

    await agent
      .post('/api/customers/guided')
      .send({
        id: 'CUST-DIRECT-SUB',
        customerCode: 'CUST-DIRECT-SUB',
        customerName: '指定替代客户',
        acceptedProducts: [
          { productId: 'SKU-DIRECT-A', substituteProductIds: ['SKU-DIRECT-B', 'SKU-DIRECT-C'] },
          { productId: 'SKU-DIRECT-B', substituteProductIds: [] },
          { productId: 'SKU-DIRECT-C', substituteProductIds: [] },
          { productId: 'SKU-DIRECT-OTHER', substituteProductIds: [] },
        ],
      })
      .expect(201)

    const stored = await pool.query(
      `select product_id, substitute_product_id, substitution_priority
       from product_customer_substitutions
       where customer_id = 'CUST-DIRECT-SUB'
       order by product_id, substitution_priority`,
    )
    expect(stored.rows).toEqual([
      { product_id: 'SKU-DIRECT-A', substitute_product_id: 'SKU-DIRECT-B', substitution_priority: 1 },
      { product_id: 'SKU-DIRECT-A', substitute_product_id: 'SKU-DIRECT-C', substitution_priority: 2 },
    ])

    const listed = await agent.get('/api/product-customer-bindings').expect(200)
    expect(listed.body.rows.find((row: { product_id: string }) => row.product_id === 'SKU-DIRECT-A')).toMatchObject({
      customer_id: 'CUST-DIRECT-SUB',
      substitute_product_ids: ['SKU-DIRECT-B', 'SKU-DIRECT-C'],
    })

    await agent
      .put('/api/customers/CUST-DIRECT-SUB/accepted-products')
      .send({
        acceptedProducts: [
          { productId: 'SKU-DIRECT-A', substituteProductIds: ['SKU-DIRECT-C'] },
          { productId: 'SKU-DIRECT-B', substituteProductIds: [] },
          { productId: 'SKU-DIRECT-C', substituteProductIds: [] },
          { productId: 'SKU-DIRECT-OTHER', substituteProductIds: [] },
        ],
      })
      .expect(200)

    const replaced = await pool.query(
      `select product_id, substitute_product_id, substitution_priority
       from product_customer_substitutions
       where customer_id = 'CUST-DIRECT-SUB'
       order by product_id, substitution_priority`,
    )
    expect(replaced.rows).toEqual([
      { product_id: 'SKU-DIRECT-A', substitute_product_id: 'SKU-DIRECT-C', substitution_priority: 1 },
    ])

    await agent
      .put('/api/customers/CUST-DIRECT-SUB/accepted-products')
      .send({
        acceptedProducts: [
          { productId: 'SKU-DIRECT-A', substituteProductIds: ['SKU-DIRECT-OTHER'] },
          { productId: 'SKU-DIRECT-B', substituteProductIds: [] },
          { productId: 'SKU-DIRECT-C', substituteProductIds: [] },
          { productId: 'SKU-DIRECT-OTHER', substituteProductIds: [] },
        ],
      })
      .expect(400)
  })

  it('auto-generates customer codes for guided customers when omitted', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-AUTO-CODE', productCode: 'SKU-AUTO-CODE', productName: '自动编码产品', boxWeightKg: 16 })
      .expect(201)

    const created = await agent
      .post('/api/customers/guided')
      .send({
        customerName: '自动编码客户',
        acceptedProductIds: ['SKU-AUTO-CODE'],
      })
      .expect(201)

    expect(created.body.row.id).toMatch(/^CUST-/)
    expect(created.body.row).toMatchObject({
      customerCode: created.body.row.id,
      customerName: '自动编码客户',
      acceptedProductIds: ['SKU-AUTO-CODE'],
    })

    const listed = await agent.get('/api/customers').expect(200)
    expect(listed.body.rows.find((row: { id: string }) => row.id === created.body.row.id)).toMatchObject({
      customer_code: created.body.row.id,
      customer_name: '自动编码客户',
    })
  })

  it('does not expose the removed customer DC and route APIs', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.get('/api/customer-dcs').expect(404, { message: '接口不存在' })
    await agent.post('/api/customer-dcs').send({}).expect(404, { message: '接口不存在' })
    await agent.get('/api/customer-dc-warehouse-routes').expect(404, { message: '接口不存在' })
    await agent.post('/api/customer-dc-warehouse-routes').send({}).expect(404, { message: '接口不存在' })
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

  it('validates current supply relations and hides bindings for stopped SKUs', async () => {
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
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-001', customerId: 'CUST-001' })
      .expect(400)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-INACTIVE-BIND', customerId: 'CUST-001' })
      .expect(201)
    await agent.patch('/api/products/SKU-INACTIVE-BIND').send({ status: 'inactive' }).expect(200)

    const visibleBindings = await agent.get('/api/product-customer-bindings').expect(200)
    expect(visibleBindings.body.rows.map((row: { id: string }) => row.id)).toEqual([
      'PCB-SKU-001-CUST-001',
      'PCB-SKU-002-CUST-002',
    ])
    const inactiveBinding = await pool.query(
      "select 1 from product_customer_bindings where id = 'PCB-SKU-INACTIVE-BIND-CUST-001'",
    )
    expect(inactiveBinding.rowCount).toBe(1)
  })

  it('updates product specs, customer details and warehouse port-derived fields', async () => {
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

    const customer = await agent.patch('/api/customers/CUST-001').send({ customerName: '塔斯汀供应链' }).expect(200)
    expect(customer.body.row.customerName).toBe('塔斯汀供应链')

    const warehouse = await agent
      .patch('/api/warehouses/WH-001')
      .send({ warehouseName: '不应使用', portName: '浙江宁波' })
      .expect(200)
    expect(warehouse.body.row.warehouseName).toBe('浙江宁波仓')
    expect(warehouse.body.row.warehouseType).toBe('星双耀港口大仓')

    const logs = await pool.query(
      `select action_type, object_type
       from operation_logs
       where action_type = 'update'
       order by created_at desc`,
    )
    expect(logs.rows.length).toBeGreaterThanOrEqual(3)
  })

  it('does not allow changing current supply relation identity or status', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .patch('/api/product-customer-bindings/PCB-SKU-001-CUST-001')
      .send({ productId: 'SKU-002', customerId: 'CUST-001', status: 'inactive' })
      .expect(400)
  })

  it('deletes a current supply relation while preserving existing warehouse-split customer plans for audit', async () => {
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
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })
      .expect(201)

    await agent.delete('/api/product-customer-bindings/PCB-SKU-001-CUST-001').expect(200)

    const binding = await pool.query("select 1 from product_customer_bindings where id = 'PCB-SKU-001-CUST-001'")
    const plan = await pool.query("select 1 from customer_plans where id = 'PLAN-SUPPLY-DELETE'")
    expect(binding.rowCount).toBe(0)
    expect(plan.rowCount).toBe(1)
  })

  it('permanently deletes unused master data records', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query(
      `insert into calculation_runs (id, created_at)
       values ('RUN-MASTER-HISTORY', '2026-06-01T00:00:00.000Z')`,
    )
    await pool.query(
      `insert into coverage_period_cells
        (id, calculation_run_id, period_key, period_label, period_start, period_end, lens, row_key,
         row_label_primary, row_label_secondary, customer_id, warehouse_id, product_id,
         required_qty_ton, allocated_qty_ton, shortage_qty_ton, coverage_percent,
         open_alert_count, total_alert_count, status)
       values
        ('COV-HIST-PRODUCT', 'RUN-MASTER-HISTORY', 'this_week', '本周', '2026-06-01', '2026-06-07',
         'customer_product', 'CUST-001::SKU-001', '塔斯汀', '土维艺起酥油',
         'CUST-001', 'WH-001', 'SKU-001', 12, 0, 12, 0, 0, 0, 'missing'),
        ('COV-HIST-CUSTOMER', 'RUN-MASTER-HISTORY', 'this_week', '本周', '2026-06-01', '2026-06-07',
         'customer_product', 'CUST-002::SKU-002', '正新鸡排', '紫维艺起酥油',
         'CUST-002', 'WH-006', 'SKU-002', 10, 0, 10, 0, 0, 0, 'missing'),
        ('COV-HIST-WAREHOUSE', 'RUN-MASTER-HISTORY', 'this_week', '本周', '2026-06-01', '2026-06-07',
         'warehouse_product', 'WH-010::SKU-002', '江苏南京仓', '紫维艺起酥油',
         null, 'WH-010', 'SKU-002', 8, 0, 8, 0, 0, 0, 'missing')`,
    )
    await pool.query(
      `insert into warehouse_replenishment_requirements
        (id, calculation_run_id, customer_id, warehouse_id, product_id,
         period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status)
       values
        ('WRR-HIST-PRODUCT', 'RUN-MASTER-HISTORY', 'CUST-001', 'WH-001', 'SKU-001',
         '2026-06-01', '2026-06-07', 12, 0, 12, 'auto', 'open'),
        ('WRR-HIST-CUSTOMER', 'RUN-MASTER-HISTORY', 'CUST-002', 'WH-006', 'SKU-002',
         '2026-06-01', '2026-06-07', 10, 0, 10, 'auto', 'open'),
        ('WRR-HIST-WAREHOUSE', 'RUN-MASTER-HISTORY', 'CUST-001', 'WH-010', 'SKU-002',
         '2026-06-01', '2026-06-07', 8, 0, 8, 'auto', 'open')`,
    )
    await pool.query(
      `insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
         safety_stock_qty_ton, balance_date, source)
       values
        ('IS-HIST-PRODUCT', 'WH-001', 'SKU-001', 1, 0, 0, 0, '2026-06-01', 'manual'),
        ('IS-HIST-WAREHOUSE', 'WH-010', 'SKU-002', 1, 0, 0, 0, '2026-06-01', 'manual')`,
    )

    await agent.delete('/api/products/SKU-001').expect(200)
    await agent.delete('/api/customers/CUST-002').expect(200)
    await agent.delete('/api/warehouses/WH-010').expect(200)

    const [products, customers, warehouses] = await Promise.all([
      agent.get('/api/products').expect(200),
      agent.get('/api/customers').expect(200),
      agent.get('/api/warehouses').expect(200),
    ])

    expect(products.body.rows.some((row: { id: string }) => row.id === 'SKU-001')).toBe(false)
    expect(customers.body.rows.some((row: { id: string }) => row.id === 'CUST-002')).toBe(false)
    expect(warehouses.body.rows.some((row: { id: string }) => row.id === 'WH-010')).toBe(false)

    await expect(pool.query("select 1 from products where id = 'SKU-001'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query("select 1 from customers where id = 'CUST-002'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query("select 1 from warehouses where id = 'WH-010'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(
      pool.query(
        `select 1
         from coverage_period_cells
         where product_id = 'SKU-001' or customer_id = 'CUST-002' or warehouse_id = 'WH-010'`,
      ),
    ).resolves.toMatchObject({ rowCount: 0 })
    await expect(
      pool.query(
        `select 1
         from warehouse_replenishment_requirements
         where product_id = 'SKU-001' or customer_id = 'CUST-002' or warehouse_id = 'WH-010'`,
      ),
    ).resolves.toMatchObject({ rowCount: 0 })
    await expect(
      pool.query(
        `select 1
         from inventory_snapshots
         where product_id = 'SKU-001' or warehouse_id = 'WH-010'`,
      ),
    ).resolves.toMatchObject({ rowCount: 0 })
  })

  it('blocks product and warehouse deletion when business records still reference them', async () => {
    const { app } = await createSeededTestApp()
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
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })
      .expect(201)

    const productResponse = await agent.delete('/api/products/SKU-HARD-BLOCK/hard').expect(400)
    expect(productResponse.body.message).toContain('产品已有业务记录')
    const warehouseResponse = await agent.delete('/api/warehouses/WH-001').expect(400)
    expect(warehouseResponse.body.message).toContain('仓库已有业务记录')
  })
})
