// Disposable local acceptance fixture for the shared order / plan / inventory views.
// It creates only an in-memory pg-mem database and never opens a configured database.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import type { QueryResult, QueryResultRow } from 'pg'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { createCustomerOrder, listOrderCoverageOrders } from '../server/modules/actualPickup/actualPickupService.js'
import { createCustomerPlan, expandPlanSupplyDemands, listPlanSupplyInputs } from '../server/modules/customerPlan/customerPlanService.js'
import { getDynamicInventory } from '../server/modules/inspection/dynamicInventoryService.js'
import { getFullMatrix, getFullMatrixDetail, getSkuTrend } from '../server/modules/inspection/inspectionService.js'
import { addDays, today } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('订单/计划/库存演示只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('订单/计划/库存演示只使用临时内存数据库；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const args = new Set(process.argv.slice(2))
const apiPort = Number(process.env.STOKA_ORDER_PLAN_DEMO_API_PORT ?? 3231)
const webPort = Number(process.env.STOKA_ORDER_PLAN_DEMO_WEB_PORT ?? 5231)
if (![apiPort, webPort].every((port) => Number.isInteger(port) && port > 1023 && port <= 65535)) {
  throw new Error('ORDER-PLAN-DEMO ports must be integers between 1024 and 65535')
}

type DisposablePool = Queryable & TransactionCapable & { end: () => Promise<void> }

function emptyResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}

/** pg-mem does not implement transactional rollback.  The adapter serializes
 * access and restores a snapshot, keeping this fixture's transaction contract
 * close to the application pool without ever persisting data. */
function createDisposablePool() {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
    implementation: (value: Date) => value.toISOString().slice(0, 10),
  })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()
  let queue: Promise<void> = Promise.resolve()
  async function acquire() {
    const previous = queue
    let unlock!: () => void
    queue = new Promise<void>((resolve) => { unlock = resolve })
    await previous
    return unlock
  }
  const pool: DisposablePool = {
    query: async (text, values) => {
      const unlock = await acquire()
      try { return await adapterPool.query(text, values) } finally { unlock() }
    },
    connect: async (): Promise<TransactionClient> => {
      let snapshot: ReturnType<typeof db.backup> | undefined
      let unlock: (() => void) | undefined
      const finish = (rollback: boolean) => {
        try { if (rollback) snapshot?.restore() } finally {
          snapshot = undefined
          unlock?.()
          unlock = undefined
        }
      }
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const sql = text.trim().toLowerCase()
          if (/^begin\b/.test(sql)) {
            if (snapshot) throw new Error('ORDER-PLAN-DEMO transaction already active')
            unlock = await acquire()
            try { snapshot = db.backup() } catch (error) { finish(false); throw error }
            return emptyResult<T>()
          }
          if (sql === 'commit' || sql === 'rollback') {
            finish(sql === 'rollback')
            return emptyResult<T>()
          }
          return snapshot ? adapterPool.query(text, values) : pool.query<T>(text, values)
        },
        release: () => { finish(true) },
      }
    },
    end: async () => { await queue; await adapterPool.end() },
  }
  return { pool }
}

function monthEnd(monthStart: string) {
  const next = new Date(`${monthStart}T00:00:00.000Z`)
  next.setUTCMonth(next.getUTCMonth() + 1)
  return addDays(next.toISOString().slice(0, 10), -1)
}

function rounded(value: number) {
  return Number(value.toFixed(3))
}

const observationDate = today()
const monthStart = `${observationDate.slice(0, 7)}-01`
const monthLastDay = monthEnd(monthStart)
const balanceDate = addDays(monthStart, 5)
const orderADate = addDays(monthStart, 6)
const orderBDate = addDays(monthStart, 9)

async function seed(pool: DisposablePool) {
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('ORDER-PLAN-DEMO-ADMIN', 'ORDER-PLAN-DEMO-AUTH-ADMIN', 'order-plan-demo', '订单计划库存示例管理员', 'admin', $1),
    ('ORDER-PLAN-DEMO-READER', 'ORDER-PLAN-DEMO-AUTH-READER', 'order-plan-reader', '订单计划库存示例只读用户', 'dashboard_viewer', $2)`,
  [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')])

  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
    ('ORDER-PLAN-DEMO-10KG', 'ORDER-PLAN-DEMO-10KG', 'ORDER-PLAN-DEMO 10kg/箱 SKU', 'ORDER-PLAN-DEMO 系列', '10kg/箱', '箱', 10, 'kg', 10, 100, 'active'),
    ('ORDER-PLAN-DEMO-20KG-BUCKET', 'ORDER-PLAN-DEMO-20KG-BUCKET', 'ORDER-PLAN-DEMO 20kg/桶 SKU', 'ORDER-PLAN-DEMO 桶装系列', '20kg/桶', '桶', 20, 'kg', 20, 50, 'active')`)
  await pool.query(`insert into customers (id, customer_code, customer_name) values
    ('ORDER-PLAN-DEMO-CUSTOMER-A', 'ORDER-PLAN-DEMO-A', 'ORDER-PLAN-DEMO 客户甲'),
    ('ORDER-PLAN-DEMO-CUSTOMER-B', 'ORDER-PLAN-DEMO-B', 'ORDER-PLAN-DEMO 客户乙'),
    ('ORDER-PLAN-DEMO-CUSTOMER-C', 'ORDER-PLAN-DEMO-C', 'ORDER-PLAN-DEMO 桶装客户')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('ORDER-PLAN-DEMO-WH', 'ORDER-PLAN-DEMO-WH', 'ORDER-PLAN-DEMO 共用港口仓', 'ORDER-PLAN-DEMO 港', '测试区域', '港口大仓', 'active'),
    ('ORDER-PLAN-DEMO-BUCKET-WH', 'ORDER-PLAN-DEMO-BUCKET-WH', 'ORDER-PLAN-DEMO 桶装仓', 'ORDER-PLAN-DEMO 港', '测试区域', '港口大仓', 'active')`)
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
    ('ORDER-PLAN-DEMO-BIND-A', 'ORDER-PLAN-DEMO-10KG', 'ORDER-PLAN-DEMO-CUSTOMER-A'),
    ('ORDER-PLAN-DEMO-BIND-B', 'ORDER-PLAN-DEMO-10KG', 'ORDER-PLAN-DEMO-CUSTOMER-B'),
    ('ORDER-PLAN-DEMO-BIND-C', 'ORDER-PLAN-DEMO-20KG-BUCKET', 'ORDER-PLAN-DEMO-CUSTOMER-C')`)
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status) values
    ('ORDER-PLAN-DEMO-INV-10KG', 'ORDER-PLAN-DEMO-WH', 'ORDER-PLAN-DEMO-10KG', 5, 5, 0, 0, 0, $1, 'ORDER-PLAN-DEMO 月内盘点基线', 'normal'),
    ('ORDER-PLAN-DEMO-INV-20KG', 'ORDER-PLAN-DEMO-BUCKET-WH', 'ORDER-PLAN-DEMO-20KG-BUCKET', 2, 2, 0, 0, 0, $1, 'ORDER-PLAN-DEMO 月内盘点基线', 'normal')`, [balanceDate])
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by) values
    ('ORDER-PLAN-DEMO-SNAPSHOT', $1, $2, 'ORDER-PLAN-DEMO-TEMPLATE', 'ORDER-PLAN-DEMO 空在途快照', '{}'::jsonb, 'ORDER-PLAN-DEMO', true, 'ORDER-PLAN-DEMO-ADMIN')`,
  [balanceDate, Number(monthStart.slice(0, 4))])

  for (const customerId of ['ORDER-PLAN-DEMO-CUSTOMER-A', 'ORDER-PLAN-DEMO-CUSTOMER-B']) {
    await createCustomerPlan(pool, 'ORDER-PLAN-DEMO-ADMIN', {
      customerId, productId: 'ORDER-PLAN-DEMO-10KG', planStartDate: monthStart, planEndDate: monthLastDay,
      totalBoxQty: 100, source: 'manual',
      splits: [{ warehouseId: 'ORDER-PLAN-DEMO-WH', splitBoxQty: 100 }],
    })
  }
  await createCustomerPlan(pool, 'ORDER-PLAN-DEMO-ADMIN', {
    customerId: 'ORDER-PLAN-DEMO-CUSTOMER-C', productId: 'ORDER-PLAN-DEMO-20KG-BUCKET',
    planStartDate: monthStart, planEndDate: monthLastDay, totalBoxQty: 50, source: 'manual',
    expectedPackageUnit: '桶', expectedPackageWeightKg: 20,
    splits: [{ warehouseId: 'ORDER-PLAN-DEMO-BUCKET-WH', splitBoxQty: 50 }],
  })
  await createCustomerOrder(pool, 'ORDER-PLAN-DEMO-ADMIN', {
    id: 'ORDER-PLAN-DEMO-ORDER-A', customerId: 'ORDER-PLAN-DEMO-CUSTOMER-A', warehouseId: 'ORDER-PLAN-DEMO-WH',
    productId: 'ORDER-PLAN-DEMO-10KG', outboundDate: orderADate, boxQty: 20,
    source: 'feishu_bitable', feishuRecordId: 'ORDER-PLAN-DEMO-FEISHU-A', remark: '订单/计划/库存演示：客户甲 20 箱。',
  })
  await createCustomerOrder(pool, 'ORDER-PLAN-DEMO-ADMIN', {
    id: 'ORDER-PLAN-DEMO-ORDER-B', customerId: 'ORDER-PLAN-DEMO-CUSTOMER-B', warehouseId: 'ORDER-PLAN-DEMO-WH',
    productId: 'ORDER-PLAN-DEMO-10KG', outboundDate: orderBDate, boxQty: 30,
    source: 'feishu_bitable', feishuRecordId: 'ORDER-PLAN-DEMO-FEISHU-B', remark: '订单/计划/库存演示：客户乙 30 箱。',
  })
}

async function verifyFixture(server: express.Express, pool: DisposablePool, adminCookie: string, readonlyCookie: string) {
  const health = await request(server).get('/api/health')
  assert.equal(health.status, 200)
  const adminDynamic = await request(server)
    .get('/api/inspection/dynamic-inventory?productId=ORDER-PLAN-DEMO-10KG&days=30&planModel=daily_linear')
    .set('Cookie', adminCookie)
  assert.equal(adminDynamic.status, 200)
  const readerMatrix = await request(server)
    .get(`/api/inspection/full-matrix?from=${monthStart}&to=${monthLastDay}&grain=day&productIds=ORDER-PLAN-DEMO-10KG&warehouseIds=ORDER-PLAN-DEMO-WH`)
    .set('Cookie', readonlyCookie)
  assert.equal(readerMatrix.status, 200)
  const readerDynamic = await request(server)
    .get('/api/inspection/dynamic-inventory?productId=ORDER-PLAN-DEMO-10KG&days=30')
    .set('Cookie', readonlyCookie)
  assert.equal(readerDynamic.status, 403)

  const planRows = await listPlanSupplyInputs(pool, {
    today: observationDate, to: monthLastDay, productId: 'ORDER-PLAN-DEMO-10KG', warehouseId: 'ORDER-PLAN-DEMO-WH', validOnly: true,
  })
  const planPoints = expandPlanSupplyDemands(planRows, 'daily_linear').filter((point) => (
    point.demandDate >= addDays(balanceDate, 1) && point.demandDate <= monthLastDay
  ))
  const orders = await listOrderCoverageOrders(pool, {
    today: addDays(balanceDate, 1), to: monthLastDay, productIds: ['ORDER-PLAN-DEMO-10KG'], warehouseIds: ['ORDER-PLAN-DEMO-WH'],
  })
  assert.deepEqual(orders.map((order) => order.id), ['ORDER-PLAN-DEMO-ORDER-A', 'ORDER-PLAN-DEMO-ORDER-B'])
  assert.equal(planRows.length, 2)
  const expectedPlanTon = planPoints.reduce((sum, point) => sum + point.bufferedQtyTon, 0)
  const expectedOrderTon = orders.reduce((sum, order) => sum + order.quantityTon, 0)
  const expectedEndingBalance = rounded(5 - expectedOrderTon - expectedPlanTon)

  const dynamic = await getDynamicInventory(pool, {
    productId: 'ORDER-PLAN-DEMO-10KG', days: 30, planModel: 'daily_linear', today: observationDate,
  })
  const dynamicWarehouse = dynamic.warehouses.find((warehouse) => warehouse.warehouseId === 'ORDER-PLAN-DEMO-WH')
  assert.ok(dynamicWarehouse)
  assert.equal(dynamicWarehouse.inventoryDate, balanceDate)
  assert.equal(dynamicWarehouse.points.at(-1)?.balanceQtyTon, expectedEndingBalance)
  assert.equal(rounded(dynamicWarehouse.points.reduce((sum, point) => sum + point.orderQtyTon, 0)), rounded(expectedOrderTon))
  assert.equal(rounded(dynamicWarehouse.points.reduce((sum, point) => sum + point.planQtyTon, 0)), rounded(expectedPlanTon))

  const trend = await getSkuTrend(pool, {
    productId: 'ORDER-PLAN-DEMO-10KG', warehouseId: 'ORDER-PLAN-DEMO-WH', from: monthStart, to: monthLastDay,
    today: observationDate, planModel: 'daily_linear',
  })
  assert.equal(Number(trend.points.at(-1)?.inventoryBalanceQtyTon), expectedEndingBalance)

  const matrix = await getFullMatrix(pool, {
    from: monthStart, to: monthLastDay, grain: 'day', today: observationDate, planModel: 'daily_linear',
    productIds: 'ORDER-PLAN-DEMO-10KG', warehouseIds: 'ORDER-PLAN-DEMO-WH',
  })
  const matrixRow = matrix.rows.find((row) => row.rowKey === 'ORDER-PLAN-DEMO-10KG::ORDER-PLAN-DEMO-WH')
  assert.ok(matrixRow)
  assert.equal(Number(matrixRow.cells[monthLastDay]?.projectedBalanceQtyTon), expectedEndingBalance)

  const detail = await getFullMatrixDetail(pool, {
    productId: 'ORDER-PLAN-DEMO-10KG', warehouseId: 'ORDER-PLAN-DEMO-WH', from: monthStart, to: monthLastDay,
    today: observationDate, planModel: 'daily_linear',
  })
  assert.deepEqual(detail.orders.map((order) => order.id), ['ORDER-PLAN-DEMO-ORDER-A', 'ORDER-PLAN-DEMO-ORDER-B'])
  assert.equal(detail.plans.length, planPoints.length)
  assert.equal(rounded(detail.plans.reduce((sum, plan) => sum + Number(plan.periodBufferedQtyTon), 0)), rounded(expectedPlanTon))

  const bucketPlans = await listPlanSupplyInputs(pool, {
    today: observationDate, productId: 'ORDER-PLAN-DEMO-20KG-BUCKET', warehouseId: 'ORDER-PLAN-DEMO-BUCKET-WH', validOnly: true,
  })
  assert.equal(bucketPlans[0]?.splitBoxQty, 50)
  assert.equal(bucketPlans[0]?.packageWeightKg, 20)
  console.log(`ORDER-PLAN-DEMO fixture verified: ${monthStart}~${monthLastDay}; same warehouse/SKU has two 100-box plans, independent ${orderADate}/${orderBDate} Feishu-originated orders, and a separate 20kg/桶 50-bucket plan. Dynamic inventory, SKU trend, matrix parent/detail agree with shared plan/order readers. Read-only can view matrix but cannot access inventory timeline. No listener started.`)
}

const { pool } = createDisposablePool()
await seed(pool)
const adminToken = randomBytes(32).toString('hex')
const readonlyToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_order_plan_demo'
const sessions = new Map([
  [adminToken, { accountId: 'ORDER-PLAN-DEMO-AUTH-ADMIN', username: 'order-plan-demo', isPlatformAdmin: true }],
  [readonlyToken, { accountId: 'ORDER-PLAN-DEMO-AUTH-READER', username: 'order-plan-reader', isPlatformAdmin: false }],
])
function tokenFrom(request: express.Request) {
  return String(request.headers.cookie ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? ''
}
const server = express()
server.get('/api/order-plan-demo/login', (_request, response) => {
  response.cookie(cookieName, adminToken, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=full_matrix&subview=matrix')
})
server.get('/api/order-plan-demo/readonly', (_request, response) => {
  response.cookie(cookieName, readonlyToken, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=full_matrix&subview=matrix')
})
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const access = sessions.get(tokenFrom(request))
  if (!access) { response.status(401).json({ message: '请从 ORDER-PLAN-DEMO 本地登录入口进入' }); return }
  response.json({ account: { id: access.accountId, username: access.username } })
})
server.post(['/api/auth/logout', '/trada/passauth/api/auth/logout'], (_request, response) => {
  response.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.json({ ok: true })
})
server.use(createApp({
  pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    const access = sessions.get(sessionToken)
    if (!access) throw new HttpError(401, '请从 ORDER-PLAN-DEMO 本地登录入口进入')
    return { ...access, moduleKey: 'stoka' }
  },
}))

const adminCookie = `${cookieName}=${adminToken}`
const readonlyCookie = `${cookieName}=${readonlyToken}`
if (args.has('--verify')) {
  try { await verifyFixture(server, pool, adminCookie, readonlyCookie) } finally { await pool.end() }
  process.exit(0)
}

const listener = server.listen(apiPort, '127.0.0.1', () => {
  console.log(`ORDER-PLAN-DEMO API: http://127.0.0.1:${apiPort}/api/health`)
  console.log(`启动前端：STOKA_DEV_SERVER_URL=http://127.0.0.1:${apiPort} PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:${apiPort} VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port ${webPort} --strictPort`)
  console.log(`管理员入口：http://127.0.0.1:${webPort}/api/order-plan-demo/login`)
  console.log(`只读入口：http://127.0.0.1:${webPort}/api/order-plan-demo/readonly`)
  console.log(`数据：${monthStart}~${monthLastDay}；同一仓/SKU 两位客户各有 100 箱（10kg/箱）月计划，订单日期 ${orderADate}（20 箱）和 ${orderBDate}（30 箱）；另有独立 20kg/桶 SKU 的 50 桶计划。库存余额截至 ${balanceDate}。停止进程或重启即清空并重建。`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
