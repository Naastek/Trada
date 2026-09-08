// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../../server/createApp'
import { createCustomerOrder, deleteCustomerOrder } from '../../server/modules/actualPickup/actualPickupService'
import { createCustomerPlan, deleteCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { createTestPool } from '../fixtures/testDb'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

function poolReturningPgStyleClient(pool: Queryable) {
  const connectable = pool as Queryable & { connect: () => Promise<TransactionClient> }
  const nestedConnect = vi.fn(async () => {
    throw new Error('nested connect attempted')
  })
  const productionLikePool: TransactionCapable = {
    query: connectable.query.bind(connectable),
    connect: async () => {
      const client = await connectable.connect()
      return new Proxy(client, {
        get(target, prop, receiver) {
          if (prop === 'connect') return nestedConnect
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    },
  }
  return { nestedConnect, pool: productionLikePool }
}

describe('master data api', () => {
  it('validates nullable shelf-life days as a positive int32 business value', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    for (const [suffix, value] of [
      ['ZERO', 0], ['FRACTION', 1.5], ['OVERFLOW', 2_147_483_648], ['TEXT', '1e2'],
    ] as const) {
      await agent.post('/api/products').send({
        id: `SKU-SHELF-${suffix}`,
        productCode: `SKU-SHELF-${suffix}`,
        productName: `保质期${suffix}`,
        boxWeightKg: '12.000',
        shelfLifeDays: value,
      }).expect(400, { message: '保质期天数必须是 1-2147483647 的整数' })
    }

    await agent.post('/api/products').send({
      id: 'SKU-SHELF-NULL', productCode: 'SKU-SHELF-NULL', productName: '空保质期',
      boxWeightKg: '12.000', shelfLifeDays: null,
    }).expect(201)
    await agent.patch('/api/products/SKU-SHELF-NULL').send({ shelfLifeDays: 365 }).expect(200)
    await agent.patch('/api/products/SKU-SHELF-NULL').send({ productName: '未改保质期' }).expect(200)
    expect((await pool.query<{ shelf_life_days: number | null }>(
      "select shelf_life_days from products where id = 'SKU-SHELF-NULL'",
    )).rows[0]?.shelf_life_days).toBe(365)
    await agent.patch('/api/products/SKU-SHELF-NULL').send({ shelfLifeDays: '' }).expect(200)
    expect((await pool.query<{ shelf_life_days: number | null }>(
      "select shelf_life_days from products where id = 'SKU-SHELF-NULL'",
    )).rows[0]?.shelf_life_days).toBeNull()
  })

  it('rejects user-entered product numeric(12,3) values instead of rounding or overflowing them', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/products').send({
      id: 'SKU-WEIGHT-PRECISION', productCode: 'SKU-WEIGHT-PRECISION', productName: '精度超限', boxWeightKg: '16.0001',
    }).expect(400)
    await agent.post('/api/products').send({
      id: 'SKU-MIN-OVERFLOW', productCode: 'SKU-MIN-OVERFLOW', productName: '最小生产量超限',
      boxWeightKg: '16.000', minProductionQty: '1000000000',
    }).expect(400)
    await agent.post('/api/products').send({
      id: 'SKU-MIN-NEGATIVE', productCode: 'SKU-MIN-NEGATIVE', productName: '最小生产量负数',
      boxWeightKg: '16.000', minProductionQty: '-0.001',
    }).expect(400)
    await agent.post('/api/products').send({
      id: 'SKU-ZERO-CONVERSION', productCode: 'SKU-ZERO-CONVERSION', productName: '换算率归零',
      boxWeightKg: '3000000.000',
    }).expect(400, { message: '箱规换算率必须大于 0' })
  })

  it('stores an SKU package unit separately from the compatible box quantity columns', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const created = await agent
      .post('/api/products')
      .send({ id: 'SKU-BARREL', productCode: 'SKU-BARREL', productName: '桶装起酥油', boxWeightKg: '20.000', packageUnit: '桶' })
      .expect(201)
    expect(created.body.row).toMatchObject({ packageUnit: '桶', specification: '20kg/桶', boxWeightKg: '20.000' })

    const listed = await agent.get('/api/products').expect(200)
    expect(listed.body.rows.find((row: { id: string }) => row.id === 'SKU-BARREL')).toMatchObject({ package_unit: '桶' })

    for (const packageUnit of ['kg', '公斤', '千克', '吨', '桶\u0001', '包装单位超过十二个字符限制']) {
      await agent
        .post('/api/products')
        .send({ id: `SKU-PACKAGE-${packageUnit.length}`, productCode: `SKU-PACKAGE-${packageUnit.length}`, productName: '无效包装单位', boxWeightKg: 16, packageUnit })
        .expect(400)
    }
  })

  it('does not reinterpret referenced business records when an SKU package unit or weight changes', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-PACKAGE-LOCK', productCode: 'SKU-PACKAGE-LOCK', productName: '包装冻结 SKU', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/product-customer-bindings')
      .send({ productId: 'SKU-PACKAGE-LOCK', customerId: 'CUST-001' })
      .expect(201)
    await createCustomerPlan(pool, 'USER-ADMIN', {
      id: 'PLAN-PACKAGE-LOCK', customerId: 'CUST-001', productId: 'SKU-PACKAGE-LOCK',
      planStartDate: '2026-06-01', planEndDate: '2026-06-01', totalQtyTon: 16,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
    })

    const packageUpdate = await agent.patch('/api/products/SKU-PACKAGE-LOCK').send({ packageUnit: '桶' }).expect(400)
    expect(packageUpdate.body.message).toContain('不能修改包装单位或每包装重量')
    await agent.patch('/api/products/SKU-PACKAGE-LOCK').send({ boxWeightKg: 20 }).expect(400)
    expect((await pool.query<{ package_unit: string; box_weight_kg: string | number }>(
      "select package_unit, box_weight_kg from products where id = 'SKU-PACKAGE-LOCK'",
    )).rows[0]).toMatchObject({ package_unit: '箱', box_weight_kg: 16 })
  })

  it('does not reconnect a real pg-style transaction client across master data and calculation', async () => {
    const underlyingPool = await createTestPool()
    const productionLike = poolReturningPgStyleClient(underlyingPool)
    const app = await createListeningTestServer(createApp({ pool: productionLike.pool, useMemorySession: true }))
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-PG-CLIENT', productCode: 'SKU-PG-CLIENT', productName: '真实客户端测试', boxWeightKg: 16 })
      .expect(201)

    expect(productionLike.nestedConnect).not.toHaveBeenCalled()
  })

  it('saves custom warehouse types and preserves identity and omitted metadata on updates', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await agent.post('/api/warehouses').send({
      warehouseCode: 'TEST-CQ', warehouseName: ' 重庆仓 ', warehouseType: ' 自营仓 ', portName: null,
    }).expect(201)
    const id = created.body.row.id
    expect(created.body.row).toMatchObject({ warehouseCode: 'TEST-CQ', warehouseName: '重庆仓', warehouseType: '自营仓', portName: '' })
    await agent.patch(`/api/warehouses/${id}`).send({ status: 'inactive' }).expect(200)
    expect((await pool.query('select * from warehouses where id = $1', [id])).rows[0]).toMatchObject({
      id, warehouse_code: 'TEST-CQ', warehouse_name: '重庆仓', warehouse_type: '自营仓', status: 'inactive',
    })
    await agent.patch(`/api/warehouses/${id}`).send({ warehouseName: '重庆二仓', warehouseType: '中转仓' }).expect(200)
    const listed = await agent.get('/api/warehouses').expect(200)
    expect(listed.body.rows.find((row: { id: string }) => row.id === id)).toMatchObject({ id, warehouse_name: '重庆二仓', warehouse_type: '中转仓' })
    const logs = await pool.query('select * from operation_logs where object_id = $1', [id])
    expect(logs.rowCount).toBe(3)
  })

  it('rejects invalid warehouse names and types without overwriting a saved warehouse', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const before = (await pool.query('select * from warehouses where id = $1', ['WH-001'])).rows[0]
    for (const field of ['warehouseName', 'warehouseType']) {
      for (const value of ['', '   ', {}, ['仓库'], '仓'.repeat(101)]) {
        await agent.patch('/api/warehouses/WH-001').send({ [field]: value }).expect(400)
        await agent.post('/api/warehouses').send({ warehouseName: '测试仓', warehouseType: '普通仓库', [field]: value }).expect(400)
      }
    }
    expect((await pool.query('select * from warehouses where id = $1', ['WH-001'])).rows[0]).toEqual(before)
  })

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
        warehouseName: '厦门仓',
        portName: '福建厦门港口',
        warehouseType: '第三方仓',
      })
      .expect(201)

    expect(warehouse.body.row.warehouseName).toBe('厦门仓')
    expect(warehouse.body.row.warehouseType).toBe('第三方仓')
    const logs = await pool.query('select count(*)::int as count from operation_logs')
    expect(logs.rows[0].count).toBeGreaterThanOrEqual(4)
  })

  it('creates products without retired substitution flags and rejects old product payload fields', async () => {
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
      })
      .expect(201)

    expect(created.body.row).toMatchObject({
      id: 'SKU-SUB-API',
    })
    expect(created.body.row).not.toHaveProperty('isSubstitutable')

    const listed = await agent.get('/api/products').expect(200)
    expect(listed.body.rows.find((row: { id: string }) => row.id === 'SKU-SUB-API')).not.toHaveProperty('is_substitutable')

    await agent
      .patch('/api/products/SKU-SUB-API')
      .send({ isSubstitutable: false })
      .expect(400)

    await agent
      .post('/api/products')
      .send({
        id: 'SKU-SUB-OLD',
        productCode: 'SKU-SUB-OLD',
        productName: '旧字段 SKU',
        boxWeightKg: 16,
        is_substitutable: true,
      })
      .expect(400)
  })

  it('creates guided customers and replaces accepted product pool atomically', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-GUIDE-A', productCode: 'SKU-GUIDE-A', productName: '引导产品 A', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-GUIDE-B', productCode: 'SKU-GUIDE-B', productName: '引导产品 B', boxWeightKg: 16 })
      .expect(201)

    const created = await agent
      .post('/api/customers/guided')
      .send({
        id: 'CUST-GUIDED',
        customerCode: 'CUST-GUIDED',
        customerName: '引导客户',
        acceptedProducts: [
          { productId: 'SKU-GUIDE-A' },
          { productId: 'SKU-GUIDE-B' },
        ],
      })
      .expect(201)

    expect(created.body.row).toMatchObject({
      id: 'CUST-GUIDED',
      customerCode: 'CUST-GUIDED',
      customerName: '引导客户',
      acceptedProducts: [
        { productId: 'SKU-GUIDE-A', substituteProductIds: [] },
        { productId: 'SKU-GUIDE-B', substituteProductIds: [] },
      ],
    })
    expect(created.body.row).not.toHaveProperty('acceptedProductIds')

    const replaced = await agent
      .put('/api/customers/CUST-GUIDED/accepted-products')
      .send({ acceptedProducts: [{ productId: 'SKU-GUIDE-B' }] })
      .expect(200)
    expect(replaced.body.row).toMatchObject({
      customerId: 'CUST-GUIDED',
      acceptedProducts: [{ productId: 'SKU-GUIDE-B', substituteProductIds: [] }],
    })
    expect(replaced.body.row).not.toHaveProperty('acceptedProductIds')

    await agent
      .put('/api/customers/CUST-GUIDED/accepted-products')
      .send({ productIds: ['SKU-GUIDE-A'] })
      .expect(400)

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

  it('rejects retired customer-scoped substitution flags on accepted products and bindings', async () => {
    const { app } = await createSeededTestApp()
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
          { productId: 'SKU-CUST-SUB-A', isSubstitutable: true },
        ],
      })
      .expect(400)

    await agent
      .post('/api/customers/guided')
      .send({
        id: 'CUST-SUB-CONFIG',
        customerCode: 'CUST-SUB-CONFIG',
        customerName: '客户替代配置',
        acceptedProducts: [
          { productId: 'SKU-CUST-SUB-A', substituteProductIds: ['SKU-CUST-SUB-B'] },
        ],
      })
      .expect(201)

    const listed = await agent.get('/api/product-customer-bindings').expect(200)
    const binding = listed.body.rows.find((row: { customer_id: string }) => row.customer_id === 'CUST-SUB-CONFIG')
    expect(binding).toMatchObject({
      product_id: 'SKU-CUST-SUB-A',
      substitute_product_ids: ['SKU-CUST-SUB-B'],
    })
    expect(binding).not.toHaveProperty('is_substitutable')
    expect(binding).not.toHaveProperty('substitution_priority')

    await agent
      .patch('/api/product-customer-bindings/PCB-SKU-CUST-SUB-A-CUST-SUB-CONFIG')
      .send({ isSubstitutable: false, substitutionPriority: 5 })
      .expect(400)
  })

  it('stores directed same-family backup products without requiring customer supply bindings and rejects cross-family links', async () => {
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
        ],
      })
      .expect(201)

    const initialBindings = await pool.query(
      `select product_id
       from product_customer_bindings
       where customer_id = 'CUST-DIRECT-SUB'
       order by product_id`,
    )
    expect(initialBindings.rows.map((row) => row.product_id)).toEqual(['SKU-DIRECT-A'])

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
        ],
      })
      .expect(400)

    await agent
      .post('/api/product-customer-bindings')
      .send({
        productId: 'SKU-DIRECT-B',
        customerId: 'CUST-DIRECT-SUB',
        substituteProductIds: ['SKU-DIRECT-OTHER'],
      })
      .expect(400)

    const rejectedBinding = await pool.query(
      `select id
       from product_customer_bindings
       where customer_id = 'CUST-DIRECT-SUB'
         and product_id = 'SKU-DIRECT-B'`,
    )
    expect(rejectedBinding.rows).toEqual([])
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
        acceptedProducts: [{ productId: 'SKU-AUTO-CODE' }],
      })
      .expect(201)

    expect(created.body.row.id).toMatch(/^CUST-/)
    expect(created.body.row).toMatchObject({
      customerCode: created.body.row.id,
      customerName: '自动编码客户',
      acceptedProducts: [{ productId: 'SKU-AUTO-CODE', substituteProductIds: [] }],
    })
    expect(created.body.row).not.toHaveProperty('acceptedProductIds')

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

  it('rejects legacy demand mode fields on customer records', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customers')
      .send({
        id: 'CUST-LEGACY-MODE',
        customerCode: 'CUST-LEGACY-MODE',
        customerName: '旧模式测试客户',
        demandMode: 'historical_manual',
        defaultForecastMethod: 'manual_split',
      })
      .expect(400, { message: '客户计划口径已统一由客户计划和分仓模板管理；旧需求模式字段已退役' })

    await agent
      .patch('/api/customers/CUST-001')
      .send({ demandMode: 'historical_manual' })
      .expect(400, { message: '客户计划口径已统一由客户计划和分仓模板管理；旧需求模式字段已退役' })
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

  it('updates product specs, customer details and explicit warehouse names', async () => {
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
      .send({ warehouseName: '宁波仓', portName: '浙江宁波' })
      .expect(200)
    expect(warehouse.body.row.warehouseName).toBe('宁波仓')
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

    await createCustomerPlan(pool, 'USER-ADMIN', {
      id: 'PLAN-SUPPLY-DELETE',
      customerId: 'CUST-001',
      productId: 'SKU-001',
      planStartDate: '2026-06-01',
      planEndDate: '2026-06-01',
      totalQtyTon: 16,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
    })

    await agent.delete('/api/product-customer-bindings/PCB-SKU-001-CUST-001').expect(200)

    const binding = await pool.query("select 1 from product_customer_bindings where id = 'PCB-SKU-001-CUST-001'")
    const plan = await pool.query("select 1 from customer_plans where id = 'PLAN-SUPPLY-DELETE'")
    expect(binding.rowCount).toBe(0)
    expect(plan.rowCount).toBe(1)
  })

  it('clears user preference references when deleting an unused customer', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customers/guided')
      .send({
        id: 'CUST-DELETE-PREF',
        customerCode: 'CUST-DELETE-PREF',
        customerName: '待删除默认客户',
        acceptedProducts: [{ productId: 'SKU-001' }],
      })
      .expect(201)
    await pool.query(
      `insert into user_preferences (user_id, default_customer_id)
       values ('USER-JESSIE', 'CUST-DELETE-PREF')
       on conflict (user_id) do update set default_customer_id = excluded.default_customer_id`,
    )

    await agent.delete('/api/customers/CUST-DELETE-PREF').expect(200)

    const preference = await pool.query<{ default_customer_id: string | null }>(
      "select default_customer_id from user_preferences where user_id = 'USER-JESSIE'",
    )
    expect(preference.rows[0]?.default_customer_id).toBeNull()
  })

  it('permanently deletes unused master data records', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query(
      `insert into warehouses
        (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
       values
        ('WH-DELETE', '99-DELETE', '待删除仓', '待删除港口', '未分区', '星双耀港口大仓', 'active')`,
    )
    await pool.query(
      `insert into calculation_runs (id, created_at)
       values ('RUN-MASTER-HISTORY', '2026-06-01T00:00:00.000Z')`,
    )
    await pool.query(
      `insert into coverage_period_cells
        (id, calculation_run_id, plan_model, period_key, period_label, period_start, period_end, lens, row_key,
         row_label_primary, row_label_secondary, customer_id, warehouse_id, product_id,
         required_qty_ton, allocated_qty_ton, shortage_qty_ton, coverage_percent,
         open_alert_count, total_alert_count, status)
       values
        ('COV-HIST-PRODUCT', 'RUN-MASTER-HISTORY', 'iso_week_linear', 'this_week', '本周', '2026-06-01', '2026-06-07',
         'customer_product', 'CUST-001::SKU-001', '塔斯汀', '土维艺起酥油',
         'CUST-001', 'WH-001', 'SKU-001', 12, 0, 12, 0, 0, 0, 'missing'),
        ('COV-HIST-PRODUCT-DAILY', 'RUN-MASTER-HISTORY', 'daily_linear', 'this_week', '本周', '2026-06-01', '2026-06-07',
         'customer_product', 'CUST-001::SKU-001', '塔斯汀', '土维艺起酥油',
         'CUST-001', 'WH-001', 'SKU-001', 12, 0, 12, 0, 0, 0, 'missing'),
        ('COV-HIST-CUSTOMER', 'RUN-MASTER-HISTORY', 'iso_week_linear', 'this_week', '本周', '2026-06-01', '2026-06-07',
         'customer_product', 'CUST-002::SKU-002', '正新鸡排', '紫维艺起酥油',
         'CUST-002', 'WH-006', 'SKU-002', 10, 0, 10, 0, 0, 0, 'missing'),
        ('COV-HIST-WAREHOUSE', 'RUN-MASTER-HISTORY', 'iso_week_linear', 'this_week', '本周', '2026-06-01', '2026-06-07',
         'warehouse_product', 'WH-DELETE::SKU-002', '待删除仓', '紫维艺起酥油',
         null, 'WH-DELETE', 'SKU-002', 8, 0, 8, 0, 0, 0, 'missing')`,
    )
    await pool.query(
      `insert into warehouse_replenishment_requirements
        (id, calculation_run_id, plan_model, customer_id, warehouse_id, product_id,
         period_start, period_end, required_qty_ton, reserved_qty_ton, shortage_qty_ton, source, status)
       values
        ('WRR-HIST-PRODUCT', 'RUN-MASTER-HISTORY', 'iso_week_linear', 'CUST-001', 'WH-001', 'SKU-001',
         '2026-06-01', '2026-06-07', 12, 0, 12, 'auto', 'open'),
        ('WRR-HIST-PRODUCT-DAILY', 'RUN-MASTER-HISTORY', 'daily_linear', 'CUST-001', 'WH-001', 'SKU-001',
         '2026-06-01', '2026-06-07', 12, 0, 12, 'auto', 'open'),
        ('WRR-HIST-CUSTOMER', 'RUN-MASTER-HISTORY', 'iso_week_linear', 'CUST-002', 'WH-006', 'SKU-002',
         '2026-06-01', '2026-06-07', 10, 0, 10, 'auto', 'open'),
        ('WRR-HIST-WAREHOUSE', 'RUN-MASTER-HISTORY', 'iso_week_linear', 'CUST-001', 'WH-DELETE', 'SKU-002',
         '2026-06-01', '2026-06-07', 8, 0, 8, 'auto', 'open')`,
    )
    await pool.query(
      `insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
         safety_stock_qty_ton, balance_date, source)
       values
        ('IS-HIST-PRODUCT', 'WH-001', 'SKU-001', 1, 0, 0, 0, '2026-06-01', 'manual'),
        ('IS-HIST-WAREHOUSE', 'WH-DELETE', 'SKU-002', 1, 0, 0, 0, '2026-06-01', 'manual')`,
    )

    await agent.delete('/api/products/SKU-001').expect(200)
    await agent.delete('/api/customers/CUST-002').expect(200)
    await agent.delete('/api/warehouses/WH-DELETE').expect(200)

    const [products, customers, warehouses] = await Promise.all([
      agent.get('/api/products').expect(200),
      agent.get('/api/customers').expect(200),
      agent.get('/api/warehouses').expect(200),
    ])

    expect(products.body.rows.some((row: { id: string }) => row.id === 'SKU-001')).toBe(false)
    expect(customers.body.rows.some((row: { id: string }) => row.id === 'CUST-002')).toBe(false)
    expect(warehouses.body.rows.some((row: { id: string }) => row.id === 'WH-DELETE')).toBe(false)

    await expect(pool.query("select 1 from products where id = 'SKU-001'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query("select 1 from customers where id = 'CUST-002'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query("select 1 from warehouses where id = 'WH-DELETE'")).resolves.toMatchObject({ rowCount: 0 })
    await expect(
      pool.query(
        `select 1
         from coverage_period_cells
         where product_id = 'SKU-001' or customer_id = 'CUST-002' or warehouse_id = 'WH-DELETE'`,
      ),
    ).resolves.toMatchObject({ rowCount: 0 })
    await expect(
      pool.query(
        `select 1
         from warehouse_replenishment_requirements
         where product_id = 'SKU-001' or customer_id = 'CUST-002' or warehouse_id = 'WH-DELETE'`,
      ),
    ).resolves.toMatchObject({ rowCount: 0 })
    await expect(
      pool.query(
        `select 1
         from inventory_snapshots
         where product_id = 'SKU-001' or warehouse_id = 'WH-DELETE'`,
      ),
    ).resolves.toMatchObject({ rowCount: 0 })
  })

  it('permanently deletes master data only referenced by deleted customer plans', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    async function createDeletedPlan(scope: string) {
      const productId = `SKU-DELETED-PLAN-${scope}`
      const customerId = `CUST-DELETED-PLAN-${scope}`
      const warehouseId = `WH-DELETED-PLAN-${scope}`
      const planId = `PLAN-DELETED-PLAN-${scope}`

      await agent
        .post('/api/products')
        .send({ id: productId, productCode: productId, productName: `已删计划 SKU ${scope}`, boxWeightKg: 16 })
        .expect(201)
      await agent
        .post('/api/customers/guided')
        .send({
          id: customerId,
          customerCode: customerId,
          customerName: `已删计划客户 ${scope}`,
          acceptedProducts: [{ productId }],
        })
        .expect(201)
      await agent
        .post('/api/warehouses')
        .send({
          id: warehouseId,
          warehouseCode: warehouseId,
          portName: `已删计划港 ${scope}`,
        })
        .expect(201)
      await createCustomerPlan(pool, 'USER-ADMIN', {
        id: planId,
        customerId,
        productId,
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-01',
        totalQtyTon: 16,
        splits: [{ warehouseId, splitQtyTon: 16 }],
      })
      await agent.delete(`/api/customer-plans/${planId}`).expect(410)
      await deleteCustomerPlan(pool, 'USER-ADMIN', planId)

      return { productId, customerId, warehouseId, planId }
    }

    const productCase = await createDeletedPlan('PRODUCT')
    const customerCase = await createDeletedPlan('CUSTOMER')
    const warehouseCase = await createDeletedPlan('WAREHOUSE')

    await agent.delete(`/api/products/${productCase.productId}`).expect(200)
    await agent.delete(`/api/customers/${customerCase.customerId}`).expect(200)
    await agent.delete(`/api/warehouses/${warehouseCase.warehouseId}`).expect(200)

    await expect(pool.query(
      `select 1
       from customer_plans
       where id = any($1::text[])`,
      [[productCase.planId, customerCase.planId, warehouseCase.planId]],
    )).resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query(
      `select 1
       from customer_plan_splits
       where plan_id = any($1::text[])`,
      [[productCase.planId, customerCase.planId, warehouseCase.planId]],
    )).resolves.toMatchObject({ rowCount: 0 })
  })

  it('permanently deletes a warehouse only referenced by deleted customer orders', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const productId = 'SKU-DELETED-ORDER-WAREHOUSE'
    const customerId = 'CUST-DELETED-ORDER-WAREHOUSE'
    const warehouseId = 'WH-DELETED-ORDER-WAREHOUSE'
    const orderId = 'ORDER-DELETED-ORDER-WAREHOUSE'

    await agent
      .post('/api/products')
      .send({ id: productId, productCode: productId, productName: '已删订单 SKU', boxWeightKg: 16 })
      .expect(201)
    await agent
      .post('/api/customers/guided')
      .send({
        id: customerId,
        customerCode: customerId,
        customerName: '已删订单客户',
        acceptedProducts: [{ productId }],
      })
      .expect(201)
    await agent
      .post('/api/warehouses')
      .send({
        id: warehouseId,
        warehouseCode: warehouseId,
        portName: '已删订单港',
      })
      .expect(201)
    await createCustomerOrder(pool, 'USER-ADMIN', {
      id: orderId,
      customerId,
      warehouseId,
      productId,
      outboundDate: '2026-06-20',
      qtyTon: 16,
    })
    await agent.delete(`/api/customer-orders/${orderId}`).expect(410)
    await deleteCustomerOrder(pool, 'USER-ADMIN', orderId)

    const response = await agent.delete(`/api/warehouses/${warehouseId}`)
    expect(response.status).toBe(200)
    expect(response.body.message).not.toBe('服务器错误')

    await expect(pool.query('select 1 from warehouses where id = $1', [warehouseId]))
      .resolves.toMatchObject({ rowCount: 0 })
    await expect(pool.query('select 1 from actual_pickups where id = $1', [orderId]))
      .resolves.toMatchObject({ rowCount: 0 })
  })

  it('blocks product and warehouse deletion when business records still reference them', async () => {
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
    await createCustomerPlan(pool, 'USER-ADMIN', {
      id: 'PLAN-HARD-BLOCK',
      customerId: 'CUST-001',
      productId: 'SKU-HARD-BLOCK',
      planStartDate: '2026-06-01',
      planEndDate: '2026-06-01',
      totalQtyTon: 16,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
    })

    const productResponse = await agent.delete('/api/products/SKU-HARD-BLOCK/hard').expect(400)
    expect(productResponse.body.message).toContain('产品已有业务记录')
    const warehouseResponse = await agent.delete('/api/warehouses/WH-001').expect(400)
    expect(warehouseResponse.body.message).toContain('仓库已有业务记录')
  })

  it('blocks warehouse deletion when posted customer orders still reference it', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/warehouses')
      .send({
        id: 'WH-ORDER-BLOCK',
        warehouseCode: 'WH-ORDER-BLOCK',
        portName: '在用订单港',
      })
      .expect(201)
    await createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-WAREHOUSE-BLOCK',
      customerId: 'CUST-001',
      warehouseId: 'WH-ORDER-BLOCK',
      productId: 'SKU-001',
      outboundDate: '2026-06-20',
      qtyTon: 16,
    })

    const response = await agent.delete('/api/warehouses/WH-ORDER-BLOCK').expect(400)
    expect(response.body.message).toContain('仓库已有业务记录')
    expect(response.body.message).toContain('客户订单')
    expect(response.body.message).not.toBe('服务器错误')
  })
})
