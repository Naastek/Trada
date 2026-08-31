// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createOperationLogRoutes } from '../../server/modules/operationLog/operationLogRoutes'
import type { Queryable } from '../../server/shared/types'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

async function seedScopedOperationLogObjects(pool: Queryable) {
  await pool.query(
    `insert into user_customer_scopes (id, user_id, customer_id)
     values ('UCS-LOG-LIANGPAN', 'USER-LIANGPAN', 'CUST-001')`,
  )
  await pool.query(
    `insert into customer_plans
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
       total_buffered_qty_ton, total_buffer_extra_qty_ton)
     values
      ('PLAN-LOG-IN', 'CUST-001', 'SKU-001', '2026-06-01', '2026-06-30', 16, 1000, 19.2, 3.2),
      ('PLAN-LOG-OUT', 'CUST-002', 'SKU-002', '2026-06-01', '2026-06-30', 16, 1000, 19.2, 3.2)`,
  )
  await pool.query(
    `insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty)
     values
      ('ORDER-LOG-IN', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-10', 1.6, 100),
      ('ORDER-LOG-OUT', 'CUST-002', 'WH-001', 'SKU-002', '2026-06-10', 1.6, 100)`,
  )
  await pool.query(
    `insert into operation_logs (id, action_type, object_type, object_id, new_value)
     values
      ('LOG-PLAN-IN', 'update', 'customer_plan', 'PLAN-LOG-IN', '{"customerId":"CUST-001"}'),
      ('LOG-PLAN-OUT', 'update', 'customer_plan', 'PLAN-LOG-OUT', '{"customerId":"CUST-002"}'),
      ('LOG-ORDER-IN', 'update', 'customer_order', 'ORDER-LOG-IN', '{"customerId":"CUST-001"}'),
      ('LOG-ORDER-OUT', 'update', 'customer_order', 'ORDER-LOG-OUT', '{"customerId":"CUST-002"}')`,
  )
}

function currentLocalDate() {
  const date = new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

describe('operations api', () => {
  it('removes legacy demand and historical forecast endpoints', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/demands').send({}).expect(404, { message: '接口不存在' })
    await agent.patch('/api/demands/DEMAND-OLD').send({ quantityTon: 1 }).expect(404, { message: '接口不存在' })
    await agent.delete('/api/demands/DEMAND-OLD').expect(404, { message: '接口不存在' })
    await agent.post('/api/historical-forecasts').send({}).expect(404, { message: '接口不存在' })

    await agent.get('/api/demands').expect(404, { message: '接口不存在' })
    await agent.get('/api/effective-demands').expect(404, { message: '接口不存在' })
    await agent.get('/api/coverage/board?period=this_week').expect(404, { message: '接口不存在' })
    await agent.get('/api/coverage/matrix?lens=customer_product&from=2026-05-07&weeks=4').expect(404, { message: '接口不存在' })
    await agent.get('/api/snapshots').expect(404, { message: '接口不存在' })
    await agent.get('/api/calculation/result').expect(404, { message: '接口不存在' })
    await agent.get('/api/quotas').expect(404, { message: '接口不存在' })
  })

  it('filters operation logs by one validated object identity using bound parameters', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
         total_buffered_qty_ton, total_buffer_extra_qty_ton)
       values
        ('PLAN-FILTER-1', 'CUST-001', 'SKU-001', '2026-06-01', '2026-06-30', 16, 1000, 19.2, 3.2),
        ('PLAN-FILTER-2', 'CUST-001', 'SKU-001', '2026-07-01', '2026-07-31', 16, 1000, 19.2, 3.2)`,
    )
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty)
       values ('PLAN-FILTER-1', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-10', 1.6, 100)`,
    )
    await pool.query(
      `insert into operation_logs (id, action_type, object_type, object_id)
       values
         ('LOG-FILTER-PLAN', 'update', 'customer_plan', 'PLAN-FILTER-1'),
         ('LOG-FILTER-OTHER', 'update', 'customer_plan', 'PLAN-FILTER-2'),
         ('LOG-FILTER-ORDER', 'update', 'customer_order', 'PLAN-FILTER-1')`,
    )

    const filtered = await agent
      .get('/api/operation-logs')
      .query({ objectType: 'customer_plan', objectId: 'PLAN-FILTER-1' })
      .expect(200)

    expect(filtered.body.rows).toHaveLength(1)
    expect(filtered.body.rows[0]).toMatchObject({
      id: 'LOG-FILTER-PLAN',
      object_type: 'customer_plan',
      object_id: 'PLAN-FILTER-1',
    })

    await agent
      .get('/api/operation-logs')
      .query({ objectType: 'customer_plan' })
      .expect(400, { message: 'objectType 和 objectId 必须同时提供' })

    const injectionAttempt = await agent
      .get('/api/operation-logs')
      .query({ objectType: 'customer_plan', objectId: "PLAN-FILTER-1' or true --" })
      .expect(404)

    expect(injectionAttempt.body).toEqual({ message: '操作日志对象不存在' })
  })

  it('allows a scoped planner to read plan and order logs for an allowed customer', async () => {
    const { app, pool } = await createSeededTestApp()
    await seedScopedOperationLogObjects(pool)
    const planner = await login(app, 'liangpan', TEST_ONLY_PASSWORDS.compatibleUser)

    const plan = await planner
      .get('/api/operation-logs')
      .query({ objectType: 'customer_plan', objectId: 'PLAN-LOG-IN' })
      .expect(200)
    expect(plan.body.rows.map((row: { id: string }) => row.id)).toEqual(['LOG-PLAN-IN'])

    const order = await planner
      .get('/api/operation-logs')
      .query({ objectType: 'customer_order', objectId: 'ORDER-LOG-IN' })
      .expect(200)
    expect(order.body.rows.map((row: { id: string }) => row.id)).toEqual(['LOG-ORDER-IN'])
  })

  it('limits the unfiltered operation-log feed to safely owned objects in the current customer scope', async () => {
    const { app, pool } = await createSeededTestApp()
    await seedScopedOperationLogObjects(pool)
    await pool.query(
      `insert into operation_logs (id, action_type, object_type, object_id, new_value)
       values ('LOG-GLOBAL-SHIPMENT', 'update', 'shipment', 'SHIP-OUTSIDE-SCOPE', '{"quantityTon":"16.000"}')`,
    )
    const planner = await login(app, 'liangpan', TEST_ONLY_PASSWORDS.compatibleUser)

    const feed = await planner.get('/api/operation-logs').expect(200)

    expect(feed.body.rows.map((row: { id: string }) => row.id).sort()).toEqual([
      'LOG-ORDER-IN',
      'LOG-PLAN-IN',
    ])
  })

  it('fails closed when a restricted operation-log feed resolves no customer ids', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into operation_logs (id, action_type, object_type, object_id)
       values ('LOG-EMPTY-SCOPE', 'update', 'customer_plan', 'PLAN-EMPTY-SCOPE')`,
    )
    const app = express()
    app.use((incoming, _response, next) => {
      incoming.pool = pool
      incoming.currentUser = {
        id: 'USER-LIANGPAN',
        username: 'liangpan',
        displayName: '梁潘',
        role: 'planner',
      }
      next()
    })
    app.use('/api', createOperationLogRoutes({
      resolveCustomerScope: async () => ({ restricted: true, customerIds: [] }),
    }))

    const server = await createListeningTestServer(app)
    const feed = await request(server).get('/api/operation-logs').expect(200)

    expect(feed.body.rows).toEqual([])
  })

  it('returns the same 403 for out-of-scope and missing objects to scoped planners', async () => {
    const { app, pool } = await createSeededTestApp()
    await seedScopedOperationLogObjects(pool)
    const planner = await login(app, 'liangpan', TEST_ONLY_PASSWORDS.compatibleUser)

    await planner
      .get('/api/operation-logs')
      .query({ objectType: 'customer_plan', objectId: 'PLAN-LOG-OUT' })
      .expect(403, { message: '无权访问该客户数据' })
    await planner
      .get('/api/operation-logs')
      .query({ objectType: 'customer_plan', objectId: 'PLAN-LOG-MISSING' })
      .expect(403, { message: '无权访问该客户数据' })
  })

  it('rejects unsupported operation-log drilldown object types', async () => {
    const { app } = await createSeededTestApp()
    const admin = await loginAdmin(app)

    await admin
      .get('/api/operation-logs')
      .query({ objectType: 'backup', objectId: 'BACKUP-1' })
      .expect(400, { message: 'objectType 仅支持 customer_plan 或 customer_order' })
  })

  it('returns 404 for a missing supported object to an unrestricted administrator', async () => {
    const { app } = await createSeededTestApp()
    const admin = await loginAdmin(app)

    await admin
      .get('/api/operation-logs')
      .query({ objectType: 'customer_order', objectId: 'ORDER-LOG-MISSING' })
      .expect(404, { message: '操作日志对象不存在' })
  })

  it('uses parameter defaults only for omitted ship schedule lead times', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.patch('/api/parameters/customs_days').send({ value: 8 }).expect(200)
    await agent.patch('/api/parameters/arrival_delay_days').send({ value: 2 }).expect(200)
    await agent.patch('/api/parameters/customs_inspection_days').send({ value: 1 }).expect(200)
    await agent.patch('/api/parameters/ciq_days').send({ value: 2 }).expect(200)
    await agent.patch('/api/parameters/port_to_warehouse_days').send({ value: 4 }).expect(200)

    const shipment = await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-PARAM-DEFAULTS',
        shipmentCode: 'SHIP-PARAM-DEFAULTS',
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '南沙港',
        targetWarehouseId: 'WH-003',
        eta: '2026-06-01',
      })
      .expect(201)

    expect(shipment.body.row.arrivalDelayDays).toBe(2)
    expect(shipment.body.row.customsDays).toBe(8)
    expect(shipment.body.row.customsInspectionDays).toBe(1)
    expect(shipment.body.row.ciqDays).toBe(2)
    expect(shipment.body.row).not.toHaveProperty('inspectionDelayDays')
    expect(shipment.body.row.portToWarehouseDays).toBe(4)
    expect(shipment.body.row).not.toHaveProperty('productionDays')
    expect(shipment.body.row).not.toHaveProperty('oceanDays')
    expect(shipment.body.row.expectedAvailableDate).toBe('2026-06-22')

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-PARAM-BLANKS',
        shipmentCode: 'SHIP-PARAM-BLANKS',
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '南沙港',
        targetWarehouseId: 'WH-003',
        eta: '2026-06-01',
        arrivalDelayDays: '',
        customsDays: '',
        customsInspectionDays: '',
        ciqDays: '',
        portToWarehouseDays: '',
      })
      .expect(400, { message: '供应周期天数必须是 0-365 的整数' })

    await agent
      .post('/api/shipments')
      .send({
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '南沙港',
        targetWarehouseId: 'WH-003',
        eta: '2026-06-01',
        customsDays: '1.5',
      })
      .expect(400)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-MISSING-ETA',
        shipmentCode: 'SHIP-MISSING-ETA',
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '南沙港',
        targetWarehouseId: 'WH-003',
        plannedProductionDate: '2026-05-01',
      })
      .expect(400)
  })

  it('generates date-based ship schedule codes without legacy vessel fields', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const first = await agent
      .post('/api/shipments')
      .send({
        productId: 'SKU-001',
        quantityTon: 100,
        targetWarehouseId: 'WH-003',
        eta: '2026-06-01',
      })
      .expect(201)
    const second = await agent
      .post('/api/shipments')
      .send({
        productId: 'SKU-002',
        quantityTon: 60,
        targetWarehouseId: 'WH-003',
        eta: '2026-06-01',
      })
      .expect(201)

    expect(first.body.row.shipmentCode).toMatch(/^SUP-\d{8}-\d{3}$/)
    expect(second.body.row.shipmentCode).toMatch(/^SUP-\d{8}-\d{3}$/)
    expect(second.body.row.shipmentCode).not.toBe(first.body.row.shipmentCode)
    expect(first.body.row).not.toHaveProperty('vesselCode')
    expect(second.body.row).not.toHaveProperty('vesselCode')
  })

  it('ignores removed ship schedule date and status fields in shipment writes', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const created = await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-REMOVED-FIELDS',
        shipmentCode: 'SHIP-REMOVED-FIELDS',
        productId: 'SKU-001',
        quantityTon: 100,
        origin: '越南',
        destinationPort: '南沙港',
        targetWarehouseId: 'WH-003',
        eta: '2026-06-01',
        arrivalDelayDays: 0,
        customsDays: 0,
        customsInspectionDays: 0,
        ciqDays: 0,
        portToWarehouseDays: 0,
        plannedProductionDate: '2026-05-01',
        etd: '2026-05-10',
        atd: '2026-05-11',
        ata: '2026-06-02',
        status: 'inspection',
      })
      .expect(201)

    expect(created.body.row.origin).toBe('印尼')
    expect(created.body.row).not.toHaveProperty('plannedProductionDate')
    expect(created.body.row).not.toHaveProperty('etd')
    expect(created.body.row).not.toHaveProperty('atd')
    expect(created.body.row).not.toHaveProperty('ata')
    expect(created.body.row).not.toHaveProperty('status')
    expect(created.body.row.expectedAvailableDate).toBe('2026-06-01')

    let stored = await pool.query<{
      planned_production_date: string | Date | null
      etd: string | Date | null
      atd: string | Date | null
      ata: string | Date | null
      origin: string | null
      status: string
    }>(
      `select planned_production_date, etd, atd, ata, origin, status
       from shipments
       where id = 'SHIP-REMOVED-FIELDS'`,
    )
    expect(stored.rows[0]).toMatchObject({
      planned_production_date: null,
      etd: null,
      atd: null,
      ata: null,
      origin: '印尼',
      status: 'planned',
    })

    await pool.query(
      `update shipments
      set planned_production_date = '2026-05-03',
           etd = '2026-05-12',
           atd = '2026-05-13',
           ata = '2026-06-03'
       where id = 'SHIP-REMOVED-FIELDS'`,
    )

    const updated = await agent
      .patch('/api/shipments/SHIP-REMOVED-FIELDS')
      .send({
        eta: '2026-06-02',
        arrivalDelayDays: 0,
        customsDays: 0,
        customsInspectionDays: 0,
        ciqDays: 0,
        portToWarehouseDays: 0,
        plannedProductionDate: '2026-05-04',
        etd: '2026-05-14',
        atd: '2026-05-15',
        ata: '2026-06-04',
        origin: '越南',
        status: 'cancelled',
      })
      .expect(200)

    expect(updated.body.row.origin).toBe('印尼')
    expect(updated.body.row).not.toHaveProperty('plannedProductionDate')
    expect(updated.body.row).not.toHaveProperty('etd')
    expect(updated.body.row).not.toHaveProperty('atd')
    expect(updated.body.row).not.toHaveProperty('ata')
    expect(updated.body.row).not.toHaveProperty('status')
    expect(updated.body.row.expectedAvailableDate).toBe('2026-06-02')

    stored = await pool.query(
      `select planned_production_date, etd, atd, ata, origin, status
       from shipments
       where id = 'SHIP-REMOVED-FIELDS'`,
    )
    expect(stored.rows[0]).toMatchObject({
      planned_production_date: null,
      etd: null,
      atd: null,
      ata: null,
      origin: '印尼',
      status: 'planned',
    })
  })

  it('creates inventory and shipment rows with calculated warehouse dates', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const inventory = await agent
      .post('/api/inventories')
      .send({ id: 'INV-001', warehouseId: 'WH-003', productId: 'SKU-001', batchNo: 'LEGACY-BATCH', onHandQtyTon: 300 })
      .expect(201)
    expect(inventory.body.row.availableQtyTon).toBe('300.000')
    expect(inventory.body.row).not.toHaveProperty('batchNo')

    const shipment = await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-001',
        shipmentCode: 'SHIP-001',
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '南沙港',
        targetWarehouseId: 'WH-003',
        eta: '2026-06-01',
        customsDays: 7,
        ciqDays: 0,
        portToWarehouseDays: 3,
      })
      .expect(201)
    expect(shipment.body.row.expectedAvailableDate).toBe('2026-06-13')
    expect(shipment.body.row.expectedWarehouseDate).toBe('2026-06-13')

    const logs = await pool.query('select count(*)::int as count from operation_logs')
    expect(logs.rows[0].count).toBeGreaterThanOrEqual(2)
  })

  it('updates inventory timestamps and keeps explicit ship schedule codes as the single supply identifier', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-EDIT', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100, balanceDate: '2026-01-01' })
      .expect(201)
    await pool.query(
      `update inventories
       set update_time = '2026-01-01T00:00:00.000Z',
           updated_at = '2026-01-01T00:00:00.000Z'
       where id = 'INV-EDIT'`,
    )
    const inventory = await agent
      .patch('/api/inventories/INV-EDIT')
      .send({ onHandQtyTon: 120, allocatedQtyTon: 20, frozenQtyTon: 5, safetyStockQtyTon: 10, status: 'normal' })
      .expect(200)
    expect(inventory.body.row.availableQtyTon).toBe('95.000')
    expect(inventory.body.row.balanceDate).toBe(currentLocalDate())
    const timestampResult = await pool.query<{ update_time: string; updated_at: string; balance_date: Date | string }>(
      `select update_time, updated_at, balance_date from inventories where id = 'INV-EDIT'`,
    )
    expect(new Date(timestampResult.rows[0].update_time).getTime()).toBeGreaterThan(new Date('2026-01-01T00:00:00.000Z').getTime())
    expect(new Date(timestampResult.rows[0].updated_at).getTime()).toBeGreaterThan(new Date('2026-01-01T00:00:00.000Z').getTime())
    expect(new Date(timestampResult.rows[0].balance_date).toISOString().slice(0, 10)).toBe(currentLocalDate())

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-LINE-001',
        shipmentCode: 'SHIP-LINE-001',
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '上海港',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 7,
        ciqDays: 0,
        portToWarehouseDays: 3,
      })
      .expect(201)

    const secondLine = await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-LINE-002',
        shipmentCode: 'SHIP-LINE-002',
        productId: 'SKU-002',
        quantityTon: 60,
        destinationPort: '上海港',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 7,
        ciqDays: 0,
        portToWarehouseDays: 3,
      })
      .expect(201)
    expect(secondLine.body.row.shipmentCode).toBe('SHIP-LINE-002')
    expect(secondLine.body.row).not.toHaveProperty('vesselCode')

    const updatedShipment = await agent
      .patch('/api/shipments/SHIP-LINE-002')
      .send({ eta: '2026-06-03', ciqDays: 2 })
      .expect(200)
    expect(updatedShipment.body.row.expectedAvailableDate).toBe('2026-06-19')
  })

  it('creates multiple shipment lines in one bulk request', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const result = await agent
      .post('/api/shipments/bulk')
      .send({
        destinationPort: '外部传入港口',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        lines: [
          { productId: 'SKU-001', quantityTon: 100 },
          { productId: 'SKU-002', quantityTon: 60 },
        ],
      })
      .expect(201)

    expect(result.body.rows).toHaveLength(2)
    expect(result.body.rows.every((row: { origin: string; destinationPort: string }) => row.origin === '印尼')).toBe(true)
    expect(result.body.rows.every((row: { destinationPort: string }) => row.destinationPort === '上海')).toBe(true)
    expect(result.body.rows.map((row: { shipmentCode: string }) => row.shipmentCode)).toEqual([
      expect.stringMatching(/^SUP-\d{8}-\d{3}$/),
      expect.stringMatching(/^SUP-\d{8}-\d{3}$/),
    ])
    expect(result.body.rows[0].shipmentCode).not.toBe(result.body.rows[1].shipmentCode)
    expect(result.body.rows.every((row: { vesselCode?: unknown }) => !('vesselCode' in row))).toBe(true)
  })

  it('bulk deletes selected ship schedule records', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    for (const id of ['SHIP-BULK-1', 'SHIP-BULK-2', 'SHIP-BULK-KEEP']) {
      await agent
        .post('/api/shipments')
        .send({
          id,
          shipmentCode: id,
          productId: 'SKU-001',
          quantityTon: 40,
          targetWarehouseId: 'WH-001',
          eta: id === 'SHIP-BULK-1' ? '2026-06-01' : id === 'SHIP-BULK-2' ? '2026-06-02' : '2026-06-03',
        })
        .expect(201)
    }

    await agent.post('/api/shipments/bulk-delete').send({ ids: [] }).expect(400, { message: '请选择要删除的船期安排记录' })

    const deleted = await agent
      .post('/api/shipments/bulk-delete')
      .send({ ids: ['SHIP-BULK-1', 'SHIP-BULK-2'] })
      .expect(200)

    expect(deleted.body).toMatchObject({ deletedCount: 2 })
    const listed = await pool.query<{ id: string }>("select id from shipments where id like 'SHIP-BULK-%' order by id")
    expect(listed.rows.map((row) => row.id)).toEqual(['SHIP-BULK-KEEP'])
  })

  it('rejects invalid quantities instead of relying on database errors', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-NEGATIVE-QTY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: -1 })
      .expect(400)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-BAD-QTY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)
    await agent.patch('/api/inventories/INV-BAD-QTY').send({ onHandQtyTon: 'abc' }).expect(400)
    await agent.patch('/api/inventories/INV-BAD-QTY').send({ allocatedQtyTon: -5 }).expect(400)

    const basePayload = {
      shipmentCode: 'SHIP-BAD-QTY',
      productId: 'SKU-001',
      destinationPort: '上海港',
      targetWarehouseId: 'WH-001',
      eta: '2026-06-01',
    }
    await agent.post('/api/shipments').send({ ...basePayload, id: 'SHIP-NEGATIVE-QTY', quantityTon: -1 }).expect(400)
    await agent.post('/api/shipments').send({ ...basePayload, id: 'SHIP-TEXT-QTY', quantityTon: 'abc' }).expect(400)
    await agent
      .post('/api/shipments')
      .send({ ...basePayload, id: 'SHIP-SCALE-QTY', quantityTon: 0.0004 })
      .expect(400, { message: '船期安排数量最多支持 3 位小数' })
    await agent
      .post('/api/shipments')
      .send({ ...basePayload, id: 'SHIP-OVERFLOW-QTY', quantityTon: 1_000_000_000 })
      .expect(400, { message: '船期安排数量不能超过 999999999.999' })
    await agent.post('/api/shipments/bulk').send({
      ...basePayload,
      lines: [
        { productId: 'SKU-001', quantityTon: 10 },
        { productId: 'SKU-002', quantityTon: -2 },
      ],
    }).expect(400)
  })

  it('deletes inventory and shipment records', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-DELETE', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-DELETE',
        shipmentCode: 'SHIP-DELETE',
        productId: 'SKU-001',
        quantityTon: 40,
        destinationPort: '上海港',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
      })
      .expect(201)

    await agent.delete('/api/inventories/INV-DELETE').expect(200)
    await agent.delete('/api/shipments/SHIP-DELETE').expect(200)

    const inventory = await pool.query("select 1 from inventories where id = 'INV-DELETE'")
    expect(inventory.rowCount).toBe(0)
    const shipment = await pool.query("select 1 from shipments where id = 'SHIP-DELETE'")
    expect(shipment.rowCount).toBe(0)
  })
})
