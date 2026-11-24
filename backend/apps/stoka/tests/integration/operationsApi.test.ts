// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createOperationLogRoutes } from '../../server/modules/operationLog/operationLogRoutes'
import type { Queryable } from '../../server/shared/types'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'
import { createCurrentFeishuInventoryFixture } from '../fixtures/feishuInventorySource'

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
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty)
     values
      ('PLAN-LOG-IN', 'CUST-001', 'SKU-001', '2026-06-01', '2026-06-30', 16, 1000),
      ('PLAN-LOG-OUT', 'CUST-002', 'SKU-002', '2026-06-01', '2026-06-30', 16, 1000)`,
  )
  await pool.query(
    `insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, arrival_date, qty_ton, box_qty)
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
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty)
       values
        ('PLAN-FILTER-1', 'CUST-001', 'SKU-001', '2026-06-01', '2026-06-30', 16, 1000),
        ('PLAN-FILTER-2', 'CUST-001', 'SKU-001', '2026-07-01', '2026-07-31', 16, 1000)`,
    )
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, arrival_date, qty_ton, box_qty)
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

  it('filters logs by stable local, PassAuth and system actor keys and returns disambiguated actor options', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    await pool.query(
      `insert into operation_logs (id, user_id, action_type, object_type, object_id, new_value)
       values
         ('LOG-ACTOR-LOCAL', 'USER-LIANGPAN', 'update', 'user_preference', 'USER-LIANGPAN', null),
         ('LOG-ACTOR-PLATFORM', null, 'platform_role_update', 'user', 'USER-UNMAPPED',
          '{"platformActor":{"source":"passauth","actorAuthUserId":"AUTH-UNMAPPED","actorUsername":"platform-admin","actorDisplayName":"PassAuth 管理员","stokaUserId":null}}'),
         ('LOG-ACTOR-SYSTEM', null, 'automatic_calculation', 'calculation_run', 'RUN-SYSTEM', null)`,
    )

    const actors = await admin.get('/api/operation-logs/actors').expect(200)
    expect(actors.body.rows).toEqual(expect.arrayContaining([
      { key: 'user:USER-LIANGPAN', kind: 'user', label: '梁潘 (@liangpan)' },
      { key: 'platform:AUTH-UNMAPPED', kind: 'platform', label: 'PassAuth 管理员 (@platform-admin)' },
      { key: 'system', kind: 'system', label: '系统' },
    ]))

    const local = await admin.get('/api/operation-logs').query({ actor: 'user:USER-LIANGPAN' }).expect(200)
    expect(local.body.rows.map((row: { id: string }) => row.id)).toContain('LOG-ACTOR-LOCAL')
    expect(local.body.rows.map((row: { id: string }) => row.id)).not.toContain('LOG-ACTOR-PLATFORM')

    const platform = await admin.get('/api/operation-logs').query({ actor: 'platform:AUTH-UNMAPPED' }).expect(200)
    expect(platform.body.rows.map((row: { id: string }) => row.id)).toEqual(['LOG-ACTOR-PLATFORM'])

    const system = await admin.get('/api/operation-logs').query({ actor: 'system' }).expect(200)
    expect(system.body.rows.map((row: { id: string }) => row.id)).toContain('LOG-ACTOR-SYSTEM')
    expect(system.body.rows.map((row: { id: string }) => row.id)).not.toContain('LOG-ACTOR-PLATFORM')

    await admin.get('/api/operation-logs').query({ actor: 'user:' }).expect(400, { message: '操作人筛选格式不正确' })
    await admin.get('/api/operation-logs').query({ actor: 'untrusted:USER-ADMIN' }).expect(400, { message: '操作人筛选格式不正确' })
  })

  it('applies actor filtering before the 300-row feed limit and keeps historical actor options', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    await pool.query(
      `insert into operation_logs (id, user_id, action_type, object_type, object_id, created_at)
       values ('LOG-ACTOR-OLDER', 'USER-LIANGPAN', 'update', 'user_preference', 'USER-LIANGPAN', '2026-01-01T00:00:00.000Z')`,
    )
    const values: string[] = []
    const params: string[] = []
    for (let index = 0; index < 301; index += 1) {
      const offset = params.length
      values.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6})`)
      params.push(`LOG-ACTOR-NEWER-${index}`, 'USER-ADMIN', 'update', 'user_preference', 'USER-ADMIN', '2026-07-01T00:00:00.000Z')
    }
    await pool.query(
      `insert into operation_logs (id, user_id, action_type, object_type, object_id, created_at)
       values ${values.join(', ')}`,
      params,
    )

    const filtered = await admin.get('/api/operation-logs').query({ actor: 'user:USER-LIANGPAN' }).expect(200)
    expect(filtered.body.rows.map((row: { id: string }) => row.id)).toContain('LOG-ACTOR-OLDER')

    const actors = await admin.get('/api/operation-logs/actors').expect(200)
    expect(actors.body.rows).toEqual(expect.arrayContaining([
      { key: 'user:USER-LIANGPAN', kind: 'user', label: '梁潘 (@liangpan)' },
    ]))
  })

  it('keeps the legacy 300-row feed while allowing paged access beyond 300 rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    const values: string[] = []
    const params: string[] = []
    for (let index = 1; index <= 305; index += 1) {
      const offset = params.length
      values.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6})`)
      params.push(
        `LOG-PAGE-${String(index).padStart(3, '0')}`,
        'USER-ADMIN',
        'update',
        'user_preference',
        'USER-ADMIN',
        '2099-01-01T00:00:00.000Z',
      )
    }
    await pool.query(
      `insert into operation_logs (id, user_id, action_type, object_type, object_id, created_at)
       values ${values.join(', ')}`,
      params,
    )

    const legacy = await admin.get('/api/operation-logs').query({ actor: 'user:USER-ADMIN' }).expect(200)
    expect(legacy.body.rows).toHaveLength(300)
    expect(legacy.body.rows.map((row: { id: string }) => row.id)).not.toContain('LOG-PAGE-005')
    expect(legacy.body.pagination).toMatchObject({ page: 1, pageSize: 300, totalPages: expect.any(Number) })

    const paged = await admin
      .get('/api/operation-logs')
      .query({ actor: 'user:USER-ADMIN', page: 7, pageSize: 50 })
      .expect(200)

    expect(paged.body.rows.map((row: { id: string }) => row.id)).toEqual(expect.arrayContaining([
      'LOG-PAGE-005',
      'LOG-PAGE-004',
      'LOG-PAGE-003',
      'LOG-PAGE-002',
      'LOG-PAGE-001',
    ]))
    expect(paged.body.pagination).toMatchObject({
      page: 7,
      pageSize: 50,
      total: expect.any(Number),
      totalPages: expect.any(Number),
    })
    expect(paged.body.pagination.total).toBeGreaterThanOrEqual(305)
  })

  it('orders equal-timestamp operation logs by descending id and defaults paged requests to 50 rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    await pool.query(
      `insert into operation_logs (id, user_id, action_type, object_type, object_id, created_at)
       values
        ('LOG-TIE-A', 'USER-ADMIN', 'update', 'user_preference', 'USER-ADMIN', '2099-02-01T00:00:00.000Z'),
        ('LOG-TIE-C', 'USER-ADMIN', 'update', 'user_preference', 'USER-ADMIN', '2099-02-01T00:00:00.000Z'),
        ('LOG-TIE-B', 'USER-ADMIN', 'update', 'user_preference', 'USER-ADMIN', '2099-02-01T00:00:00.000Z')`,
    )

    const paged = await admin
      .get('/api/operation-logs')
      .query({ actor: 'user:USER-ADMIN', page: 1 })
      .expect(200)

    expect(paged.body.rows.slice(0, 3).map((row: { id: string }) => row.id)).toEqual([
      'LOG-TIE-C',
      'LOG-TIE-B',
      'LOG-TIE-A',
    ])
    expect(paged.body.pagination).toMatchObject({ page: 1, pageSize: 50 })
  })

  it('rejects invalid operation-log page parameters', async () => {
    const { app } = await createSeededTestApp()
    const admin = await loginAdmin(app)

    await admin.get('/api/operation-logs').query({ page: 0 }).expect(400, { message: 'page 必须是正整数' })
    await admin.get('/api/operation-logs').query({ page: '1.5' }).expect(400, { message: 'page 必须是正整数' })
    await admin.get('/api/operation-logs').query({ page: ['1', '2'] }).expect(400, { message: 'page 必须是正整数' })
    await admin.get('/api/operation-logs').query({ pageSize: 0 }).expect(400, { message: 'pageSize 必须是正整数' })
    await admin.get('/api/operation-logs').query({ pageSize: 101 }).expect(400, { message: 'pageSize 最大为 100' })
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

    const feed = await planner.get('/api/operation-logs').query({ page: 1, pageSize: 1 }).expect(200)

    expect(feed.body.rows.map((row: { id: string }) => row.id)).toEqual(['LOG-PLAN-IN'])
    expect(feed.body.pagination).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 })
  })

  it('adds only a restricted user’s own safe manual-sync summaries to their customer-scoped feed', async () => {
    const { app, pool } = await createSeededTestApp()
    await seedScopedOperationLogObjects(pool)
    await pool.query(
      `insert into operation_logs (id, user_id, action_type, object_type, object_id, new_value)
       values
        ('LOG-MANUAL-SELF', 'USER-LIANGPAN', 'feishu_manual_sync', 'feishu_inventory', 'MANUAL-SELF', '{"trigger":"manual","result":"success"}'),
        ('LOG-MANUAL-OTHER', 'USER-ADMIN', 'feishu_manual_sync', 'feishu_inventory', 'MANUAL-OTHER', '{"trigger":"manual","result":"success"}'),
        ('LOG-MANUAL-LEGACY', 'USER-LIANGPAN', 'update', 'feishu_inventory', 'LEGACY-SELF', '{}')`,
    )
    const planner = await login(app, 'liangpan', TEST_ONLY_PASSWORDS.compatibleUser)

    const feed = await planner.get('/api/operation-logs').query({ page: 1, pageSize: 10 }).expect(200)

    expect(feed.body.rows.map((row: { id: string }) => row.id).sort()).toEqual([
      'LOG-MANUAL-SELF',
      'LOG-ORDER-IN',
      'LOG-PLAN-IN',
    ])
    expect(feed.body.pagination).toEqual({ page: 1, pageSize: 10, total: 3, totalPages: 1 })

    const ownActor = await planner
      .get('/api/operation-logs')
      .query({ actor: 'user:USER-LIANGPAN', page: 1, pageSize: 10 })
      .expect(200)
    expect(ownActor.body.rows.map((row: { id: string }) => row.id)).toEqual(['LOG-MANUAL-SELF'])

    const otherActor = await planner
      .get('/api/operation-logs')
      .query({ actor: 'user:USER-ADMIN', page: 1, pageSize: 10 })
      .expect(200)
    expect(otherActor.body.rows).toEqual([])
    expect(otherActor.body.pagination).toEqual({ page: 1, pageSize: 10, total: 0, totalPages: 0 })
  })

  it('does not expose out-of-scope actors or their logs to a scoped planner', async () => {
    const { app, pool } = await createSeededTestApp()
    await seedScopedOperationLogObjects(pool)
    await pool.query(
      `insert into operation_logs (id, user_id, action_type, object_type, object_id)
       values
         ('LOG-ACTOR-SCOPE-IN', 'USER-LIANGPAN', 'update', 'customer_plan', 'PLAN-LOG-IN'),
         ('LOG-ACTOR-SCOPE-OUT', 'USER-ADMIN', 'update', 'customer_plan', 'PLAN-LOG-OUT')`,
    )
    const planner = await login(app, 'liangpan', TEST_ONLY_PASSWORDS.compatibleUser)

    const actors = await planner.get('/api/operation-logs/actors').expect(200)
    expect(actors.body.rows).toEqual(expect.arrayContaining([
      { key: 'user:USER-LIANGPAN', kind: 'user', label: '梁潘 (@liangpan)' },
    ]))
    expect(actors.body.rows.map((row: { key: string }) => row.key)).not.toContain('user:USER-ADMIN')

    const outOfScopeActor = await planner.get('/api/operation-logs').query({ actor: 'user:USER-ADMIN' }).expect(200)
    expect(outOfScopeActor.body.rows).toEqual([])
  })

  it('fails closed when a restricted operation-log feed resolves no customer ids', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into operation_logs (id, user_id, action_type, object_type, object_id)
       values
        ('LOG-EMPTY-SCOPE', null, 'update', 'customer_plan', 'PLAN-EMPTY-SCOPE'),
        ('LOG-EMPTY-SCOPE-SELF', 'USER-LIANGPAN', 'feishu_manual_sync', 'feishu_inventory', 'MANUAL-EMPTY-SCOPE'),
        ('LOG-EMPTY-SCOPE-OTHER', 'USER-ADMIN', 'feishu_manual_sync', 'feishu_inventory', 'MANUAL-OTHER-EMPTY-SCOPE')`,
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

    expect(feed.body.rows.map((row: { id: string }) => row.id)).toEqual(['LOG-EMPTY-SCOPE-SELF'])
    expect(feed.body.pagination).toEqual({ page: 1, pageSize: 300, total: 1, totalPages: 1 })
    const otherActor = await request(server)
      .get('/api/operation-logs')
      .query({ actor: 'user:USER-ADMIN', page: 1, pageSize: 10 })
      .expect(200)
    expect(otherActor.body.rows).toEqual([])
    expect(otherActor.body.pagination).toEqual({ page: 1, pageSize: 10, total: 0, totalPages: 0 })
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

  it('retires every local inventory and shipment write without mutating retained history', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into shipments
        (id, shipment_code, product_id, quantity_ton, destination_port, target_warehouse_id, eta, expected_available_date)
       values ('SHIP-LEGACY-HISTORY', 'SHIP-LEGACY-HISTORY', 'SKU-001', 16, '上海', 'WH-001', '2026-06-01', '2026-06-01')`,
    )
    const before = await pool.query('select count(*)::int as count from shipments')

    await agent.post('/api/shipments').send({ productId: 'SKU-001', quantityTon: 16 }).expect(410)
    await agent.patch('/api/shipments/SHIP-LEGACY-HISTORY').send({ eta: '2026-06-02' }).expect(410)
    await agent.delete('/api/shipments/SHIP-LEGACY-HISTORY').expect(410)
    await agent.post('/api/shipments/SHIP-LEGACY-HISTORY/enter-inventory').send({}).expect(410)
    await agent.post('/api/shipments/calculate-dates').send({}).expect(410)

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
      id: 'INV-LEGACY-HISTORY',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      onHandQtyTon: 100,
      balanceDate: '2026-06-01',
    })
    await agent.post('/api/inventories').send({ warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 16 }).expect(410)
    await agent.patch('/api/inventories/INV-LEGACY-HISTORY').send({ onHandQtyTon: 120 }).expect(410)
    await agent.delete('/api/inventories/INV-LEGACY-HISTORY').expect(410)

    const after = await pool.query('select count(*)::int as count from shipments')
    expect(after.rows[0].count).toBe(before.rows[0].count)
    expect((await pool.query("select eta from shipments where id = 'SHIP-LEGACY-HISTORY' ")).rows[0].eta).toEqual(expect.anything())
    expect((await pool.query("select on_hand_qty_ton from inventories where id = 'INV-LEGACY-HISTORY'")).rows[0])
      .toEqual({ on_hand_qty_ton: 100 })
  })
})
