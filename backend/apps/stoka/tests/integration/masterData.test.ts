// @vitest-environment node
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createApp } from '../../server/createApp'
import {
  createCustomer,
  createGuidedCustomer,
  createProduct,
  createWarehouse,
  updateProduct,
} from '../../server/modules/masterData/masterDataService'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { createTestPool } from '../fixtures/testDb'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'

const internalActor = 'USER-ADMIN'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function fixtureProduct(pool: Queryable, id: string, input: Record<string, unknown> = {}) {
  return createProduct(pool, internalActor, {
    id,
    productCode: id,
    productName: `测试产品 ${id}`,
    boxWeightKg: 16,
    ...input,
  })
}

async function fixtureCustomer(pool: Queryable, id: string, input: Record<string, unknown> = {}) {
  return createCustomer(pool, internalActor, {
    id,
    customerCode: id,
    customerName: `测试客户 ${id}`,
    ...input,
  })
}

async function fixtureWarehouse(pool: Queryable, id: string, input: Record<string, unknown> = {}) {
  return createWarehouse(pool, internalActor, {
    id,
    warehouseCode: id,
    warehouseName: `测试仓库 ${id}`,
    portName: '测试港口',
    warehouseType: '第三方仓',
    ...input,
  })
}

function poolReturningPgStyleClient(pool: Queryable) {
  const connectable = pool as Queryable & { connect: () => Promise<TransactionClient> }
  const nestedConnect = vi.fn(async () => { throw new Error('nested connect attempted') })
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
  it('retires every common-master-data write route while preserving readable existing records', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const product = { id: 'SKU-RETIRED', productCode: 'SKU-RETIRED', productName: '旧入口产品', boxWeightKg: 16 }
    const customer = { id: 'CUST-RETIRED', customerCode: 'CUST-RETIRED', customerName: '旧入口客户' }
    const warehouse = { id: 'WH-RETIRED', warehouseCode: 'WH-RETIRED', warehouseName: '旧入口仓库', portName: '旧港口' }
    await Promise.all([
      agent.post('/api/products').send(product).expect(409),
      agent.patch('/api/products/SKU-001').send({ productName: '不能改' }).expect(409),
      agent.delete('/api/products/SKU-001').expect(409),
      agent.delete('/api/products/SKU-001/hard').expect(409),
      agent.post('/api/customers').send(customer).expect(409),
      agent.post('/api/customers/guided').send({ ...customer, acceptedProducts: [{ productId: 'SKU-001' }] }).expect(409),
      agent.patch('/api/customers/CUST-001').send({ customerName: '不能改' }).expect(409),
      agent.delete('/api/customers/CUST-001').expect(409),
      agent.post('/api/warehouses').send(warehouse).expect(409),
      agent.patch('/api/warehouses/WH-001').send({ warehouseName: '不能改' }).expect(409),
      agent.delete('/api/warehouses/WH-001').expect(409),
    ])
    const [products, customers, warehouses] = await Promise.all([
      agent.get('/api/products').expect(200),
      agent.get('/api/customers').expect(200),
      agent.get('/api/warehouses').expect(200),
    ])
    expect(products.body.rows.some((row: { id: string }) => row.id === 'SKU-001')).toBe(true)
    expect(customers.body.rows.some((row: { id: string }) => row.id === 'CUST-001')).toBe(true)
    expect(warehouses.body.rows.some((row: { id: string }) => row.id === 'WH-001')).toBe(true)
  })

  it('uses explicit internal fixtures for local supply configuration after common records are registered', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await agent.post('/api/products').send({ id: 'SKU-FIXTURE', productName: '不能从旧入口建档' }).expect(409)
    await fixtureProduct(pool, 'SKU-FIXTURE')
    await fixtureCustomer(pool, 'CUST-FIXTURE')
    await fixtureWarehouse(pool, 'WH-FIXTURE')

    const binding = await agent.post('/api/product-customer-bindings')
      .send({ productId: 'SKU-FIXTURE', customerId: 'CUST-FIXTURE' }).expect(201)
    expect(binding.body.row).toMatchObject({ productId: 'SKU-FIXTURE', customerId: 'CUST-FIXTURE' })
    const rows = await agent.get('/api/product-customer-bindings').expect(200)
    expect(rows.body.rows).toContainEqual(expect.objectContaining({ product_id: 'SKU-FIXTURE', customer_id: 'CUST-FIXTURE' }))
    const logs = await pool.query("select action_type from operation_logs where object_id = 'SKU-FIXTURE'")
    expect(logs.rows.some((row) => row.action_type === 'create')).toBe(true)
  })

  it('keeps Stoka-only product and warehouse settings writable through the dedicated whitelist', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await fixtureProduct(pool, 'SKU-SETTINGS', { productName: 'Folio 名称', productFamily: '原系列' })
    await fixtureWarehouse(pool, 'WH-SETTINGS', { warehouseName: 'Folio 仓库', portName: '原港口', warehouseType: '原类型' })

    const product = await agent.patch('/api/products/SKU-SETTINGS/business-settings').send({
      productFamily: '业务系列', specificationNotes: '本地备注', shelfLifeDays: 365, minProductionQty: 12,
    }).expect(200)
    expect(product.body.row).toMatchObject({ id: 'SKU-SETTINGS', productFamily: '业务系列', specificationNotes: '本地备注', shelfLifeDays: 365, minProductionQty: '12.000' })
    const warehouse = await agent.patch('/api/warehouses/WH-SETTINGS/business-settings')
      .send({ portName: '业务港口', warehouseType: '中转仓' }).expect(200)
    expect(warehouse.body.row).toMatchObject({ id: 'WH-SETTINGS', portName: '业务港口', warehouseType: '中转仓' })

    await agent.patch('/api/products/SKU-SETTINGS/business-settings').send({ productName: '越权共同字段' }).expect(400)
    await agent.patch('/api/products/SKU-SETTINGS/business-settings').send({ productFamily: null }).expect(400)
    await agent.patch('/api/products/SKU-SETTINGS/business-settings').send({ specificationNotes: {} }).expect(400)
    await agent.patch('/api/warehouses/WH-SETTINGS/business-settings').send({ portName: '' }).expect(400)
    await agent.patch('/api/warehouses/WH-SETTINGS/business-settings').send({ warehouseType: {} }).expect(400)
    await agent.patch('/api/products/SKU-SETTINGS').send({ productFamily: '不能走旧入口' }).expect(409)
    await agent.patch('/api/warehouses/WH-SETTINGS').send({ portName: '不能走旧入口' }).expect(409)

    const stored = await pool.query("select product_name, product_family, specification_notes, warehouse_name, port_name, warehouse_type from products join warehouses on warehouses.id = 'WH-SETTINGS' where products.id = 'SKU-SETTINGS'")
    expect(stored.rows[0]).toMatchObject({ product_name: 'Folio 名称', product_family: '业务系列', specification_notes: '本地备注', warehouse_name: 'Folio 仓库', port_name: '业务港口', warehouse_type: '中转仓' })
  })

  it('validates product measurements in the internal registration fixture without rounding user values', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    for (const input of [
      { id: 'SKU-WEIGHT-PRECISION', boxWeightKg: '16.0001' },
      { id: 'SKU-MIN-OVERFLOW', minProductionQty: '1000000000' },
      { id: 'SKU-MIN-NEGATIVE', minProductionQty: '-0.001' },
      { id: 'SKU-ZERO-CONVERSION', boxWeightKg: '3000000.000' },
      { id: 'SKU-SHELF-ZERO', shelfLifeDays: 0 },
      { id: 'SKU-SHELF-TEXT', shelfLifeDays: '1e2' },
    ]) {
      await expect(fixtureProduct(pool, input.id, input)).rejects.toThrow()
      await agent.post('/api/products').send({ ...input, productName: '旧入口同样退役' }).expect(409)
    }
    const created = await fixtureProduct(pool, 'SKU-BARREL', { packageUnit: '桶', boxWeightKg: '20.000', productName: '桶装起酥油' })
    expect(created).toMatchObject({ packageUnit: '桶', specification: '20kg/桶', boxWeightKg: '20.000' })
  })

  it('does not reconnect a real pg-style transaction client across master data and calculation', async () => {
    const underlyingPool = await createTestPool()
    const productionLike = poolReturningPgStyleClient(underlyingPool)
    const app = await createListeningTestServer(createApp({ pool: productionLike.pool, useMemorySession: true }))
    await fixtureProduct(productionLike.pool, 'SKU-PG-CLIENT', { productName: '真实客户端测试' })
    expect(productionLike.nestedConnect).not.toHaveBeenCalled()
    await app.close()
  })

  it('retains local accepted-product configuration and same-family backup ordering', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await fixtureProduct(pool, 'SKU-DIRECT-A', { productFamily: '指定替代系列' })
    await fixtureProduct(pool, 'SKU-DIRECT-B', { productFamily: '指定替代系列' })
    await fixtureProduct(pool, 'SKU-DIRECT-C', { productFamily: '指定替代系列' })
    await fixtureProduct(pool, 'SKU-DIRECT-OTHER', { productFamily: '另一系列' })
    const customer = await createGuidedCustomer(pool, internalActor, {
      id: 'CUST-DIRECT', customerCode: 'CUST-DIRECT', customerName: '配置客户',
      acceptedProducts: [{ productId: 'SKU-DIRECT-A', substituteProductIds: ['SKU-DIRECT-B', 'SKU-DIRECT-C'] }],
    })
    expect(customer).toMatchObject({ id: 'CUST-DIRECT' })
    const stored = await pool.query("select substitute_product_id, substitution_priority from product_customer_substitutions where customer_id = 'CUST-DIRECT' order by substitution_priority")
    expect(stored.rows).toEqual([{ substitute_product_id: 'SKU-DIRECT-B', substitution_priority: 1 }, { substitute_product_id: 'SKU-DIRECT-C', substitution_priority: 2 }])
    await agent.put('/api/customers/CUST-DIRECT/accepted-products').send({ acceptedProducts: [{ productId: 'SKU-DIRECT-A', substituteProductIds: ['SKU-DIRECT-C'] }] }).expect(200)
    await agent.put('/api/customers/CUST-DIRECT/accepted-products').send({ acceptedProducts: [{ productId: 'SKU-DIRECT-A', substituteProductIds: ['SKU-DIRECT-OTHER'] }] }).expect(400)
  })

  it('keeps old customer planning and product substitution payloads rejected in internal registration', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await expect(fixtureProduct(pool, 'SKU-RETIRED-FIELD', { isSubstitutable: true })).rejects.toThrow()
    await expect(fixtureCustomer(pool, 'CUST-LEGACY', { demandMode: 'historical_manual' })).rejects.toThrow('旧需求模式字段已退役')
    await agent.post('/api/customers').send({ id: 'CUST-LEGACY', customerName: '旧字段', demandMode: 'historical_manual' }).expect(409)
    await agent.patch('/api/customers/CUST-001').send({ demandMode: 'historical_manual' }).expect(409)
  })

  it('keeps inactive products out of new local supply selections', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await fixtureProduct(pool, 'SKU-INACTIVE-BIND')
    await agent.post('/api/product-customer-bindings').send({ productId: 'SKU-INACTIVE-BIND', customerId: 'CUST-001' }).expect(201)
    await updateProduct(pool, internalActor, 'SKU-INACTIVE-BIND', { status: 'inactive' })
    const rows = await agent.get('/api/product-customer-bindings').expect(200)
    expect(rows.body.rows.some((row: { product_id: string }) => row.product_id === 'SKU-INACTIVE-BIND')).toBe(false)
    expect((await pool.query("select 1 from product_customer_bindings where id = 'PCB-SKU-INACTIVE-BIND-CUST-001'")).rowCount).toBe(1)
  })

  it('does not expose the removed customer DC and route APIs', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await agent.get('/api/customer-dcs').expect(404, { message: '接口不存在' })
    await agent.post('/api/customer-dcs').send({}).expect(404, { message: '接口不存在' })
    await agent.get('/api/customer-dc-warehouse-routes').expect(404, { message: '接口不存在' })
    await agent.post('/api/customer-dc-warehouse-routes').send({}).expect(404, { message: '接口不存在' })
  })
})
