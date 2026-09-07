// Isolated, disposable local acceptance server. No external database is opened.
import { randomBytes } from 'node:crypto'
import express from 'express'
import type { Request } from 'express'
import type { QueryResult, QueryResultRow } from 'pg'
import assert from 'node:assert/strict'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { createCustomerOrder } from '../server/modules/actualPickup/actualPickupService.js'
import { createCustomerPlan } from '../server/modules/customerPlan/customerPlanService.js'
import { applyPlanAmplifications } from '../server/modules/customerPlan/planAmplificationService.js'
import { withAutomaticCalculation } from '../server/modules/calculation/autoCalculation.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { addDays, today } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import { createMockFeishuBitableClient } from '../server/modules/feishuBitable/feishuBitableMockFixture.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('计划试算演示只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) throw new Error('演示使用内存数据库，请移除 DATABASE_URL，禁止连接现有业务数据库')

const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
db.public.registerFunction({ name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
  implementation: (date: Date) => date.toISOString().slice(0, 10) })
db.public.none(schemaSql)
const { Pool } = db.adapters.createPg()
const adapterPool = new Pool()
// pg-mem's Pool also exposes release(), so it must not be passed as a real pool.
// Its SQL BEGIN/ROLLBACK do not undo writes. Serialize transactions and use a
// database snapshot so a failed local save cannot leave partial demo state.
let queue: Promise<void> = Promise.resolve()
async function acquire() {
  const previous = queue
  let unlock!: () => void
  queue = new Promise<void>((resolve) => { unlock = resolve })
  await previous
  return unlock
}
function emptyResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}
const pool: Queryable & TransactionCapable & { end: () => Promise<void> } = {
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
          if (snapshot) throw new Error('Demo transaction already active')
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
const currentDate = today()
const start = `${currentDate.slice(0, 7)}-01`
const nextMonth = new Date(`${start}T00:00:00Z`)
nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
const nextStart = nextMonth.toISOString().slice(0, 10)
const end = addDays(nextStart, -1)
nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
const nextEnd = addDays(nextMonth.toISOString().slice(0, 10), -1)
await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash)
  values ('SCENARIO-USER', 'SCENARIO-AUTH', 'scenario-demo', '共享计划示例管理员', 'admin', $1)`, [randomBytes(32).toString('hex')])
await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash)
  values ('SCENARIO-READER', 'SCENARIO-READER-AUTH', 'scenario-reader', '计划示例只读账号', 'dashboard_viewer', $1)`, [randomBytes(32).toString('hex')])
await pool.query(`insert into customers (id, customer_code, customer_name) values
  ('SCENARIO-A', 'SCENARIO-A', '试算示例客户甲'), ('SCENARIO-B', 'SCENARIO-B', '试算示例客户乙'),
  ('SCENARIO-C', 'SCENARIO-C', '试算示例客户丙')`)
await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status)
  values ('SCENARIO-SKU', 'SCENARIO-SKU', '示例起酥油', '示例系列', '16 kg/箱', 16, 62.5, 'active'),
  ('SCENARIO-SKU-B', 'SCENARIO-SKU-B', '示例产品乙（独立SKU）', '示例系列乙', '16 kg/箱', 16, 62.5, 'active'),
  ('SCENARIO-SKU-C', 'SCENARIO-SKU-C', '示例产品丙（独立SKU）', '示例系列丙', '20 kg/箱', 20, 50, 'active')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
  values ('SCENARIO-WH', 'SCENARIO-WH', '试算示例仓', '示例港', '示例区域', '港口大仓', 'active'),
  ('SCENARIO-WH-B', 'SCENARIO-WH-B', '试算示例仓乙', '示例港乙', '示例区域', '港口大仓', 'active'),
  ('SCENARIO-WH-C', 'SCENARIO-WH-C', '试算示例仓丙', '示例港丙', '示例区域', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
  ('SCENARIO-BA', 'SCENARIO-SKU', 'SCENARIO-A'), ('SCENARIO-BB', 'SCENARIO-SKU', 'SCENARIO-B'),
  ('SCENARIO-BC', 'SCENARIO-SKU-B', 'SCENARIO-B'), ('SCENARIO-CA', 'SCENARIO-SKU-C', 'SCENARIO-C')`)
await pool.query(`insert into inventories (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, status)
  values ('SCENARIO-INV', 'SCENARIO-WH', 'SCENARIO-SKU', 70, 70, 0, 0, 0, 'normal'),
  ('SCENARIO-INV-B', 'SCENARIO-WH-B', 'SCENARIO-SKU', 20, 20, 0, 0, 0, 'normal'),
  ('SCENARIO-INV-C', 'SCENARIO-WH-C', 'SCENARIO-SKU-C', 18, 18, 0, 0, 0, 'normal')`)
for (const [customerId, totalBoxQty] of [['SCENARIO-A', 2500], ['SCENARIO-B', 1250]] as const) {
  const plan = await createCustomerPlan(pool, 'SCENARIO-USER', {
    customerId, productId: 'SCENARIO-SKU', planStartDate: start, planEndDate: end,
    totalBoxQty, source: 'manual',
    splits: customerId === 'SCENARIO-A'
      ? [{ warehouseId: 'SCENARIO-WH', splitBoxQty: 1875 }, { warehouseId: 'SCENARIO-WH-B', splitBoxQty: 625 }]
      : [{ warehouseId: 'SCENARIO-WH', splitBoxQty: totalBoxQty }],
  })
  // Historical compatibility fixture only: old 120% metadata must not affect current calculation.
  await pool.query(`update customer_plans set planning_buffer_pct = 120,
    total_buffered_qty_ton = total_qty_ton * 1.2, total_buffer_extra_qty_ton = total_qty_ton * 0.2 where id = $1`, [plan.id])
  await pool.query(`update customer_plan_splits set buffered_qty_ton = split_qty_ton * 1.2,
    buffer_extra_qty_ton = split_qty_ton * 0.2 where plan_id = $1`, [plan.id])
}
await createCustomerPlan(pool, 'SCENARIO-USER', {
  customerId: 'SCENARIO-A', productId: 'SCENARIO-SKU', planStartDate: nextStart, planEndDate: nextEnd,
  totalBoxQty: 500, source: 'manual', splits: [{ warehouseId: 'SCENARIO-WH', splitBoxQty: 500 }],
})
await createCustomerPlan(pool, 'SCENARIO-USER', {
  customerId: 'SCENARIO-C', productId: 'SCENARIO-SKU-C', planStartDate: start, planEndDate: end,
  totalBoxQty: 900, source: 'manual',
  splits: [{ warehouseId: 'SCENARIO-WH-B', splitBoxQty: 360 }, { warehouseId: 'SCENARIO-WH-C', splitBoxQty: 540 }],
})
// Disposable local Feishu-source examples. Their record IDs are deliberately
// obvious so the order list can be inspected without any external connection.
await createCustomerOrder(pool, 'SCENARIO-USER', {
  customerId: 'SCENARIO-A', warehouseId: 'SCENARIO-WH', productId: 'SCENARIO-SKU',
  outboundDate: addDays(currentDate, 3), boxQty: 250,
  source: 'feishu_bitable', feishuRecordId: 'SCENARIO-FEISHU-ORDER-A',
  remark: 'SCENARIO Mock 飞书订单：客户甲 250 箱（4 吨）',
})
await createCustomerOrder(pool, 'SCENARIO-USER', {
  customerId: 'SCENARIO-B', warehouseId: 'SCENARIO-WH', productId: 'SCENARIO-SKU',
  outboundDate: addDays(currentDate, 7), boxQty: 125,
  source: 'feishu_bitable', feishuRecordId: 'SCENARIO-FEISHU-ORDER-B',
  remark: 'SCENARIO Mock 飞书订单：客户乙 125 箱（2 吨）',
})
await createCustomerOrder(pool, 'SCENARIO-USER', {
  customerId: 'SCENARIO-C', warehouseId: 'SCENARIO-WH-C', productId: 'SCENARIO-SKU-C',
  outboundDate: addDays(currentDate, 12), boxQty: 180,
  source: 'feishu_bitable', feishuRecordId: 'SCENARIO-FEISHU-ORDER-C',
  remark: 'SCENARIO Mock 飞书订单：客户丙 180 箱（3.6 吨）',
})
// A deliberately old read-model batch exercises the explicit, permission-checked recalculation notice.
await pool.query("insert into calculation_runs (id) values ('SCENARIO-OLD-CALCULATION')")

// Non-listening acceptance check for the exact disposable transaction adapter.
if (process.argv.includes('--verify-transactions')) {
  const fixtureCounts = (await pool.query<{ customers: string; products: string; warehouses: string; plans: string; customerATabs: string; splits: string; orders: string; orderDates: string }>(`
    select
      (select count(*) from customers)::text as customers,
      (select count(*) from products)::text as products,
      (select count(*) from warehouses)::text as warehouses,
      (select count(*) from customer_plans where status = 'active')::text as plans,
      (select count(*) from customer_plans where customer_id = 'SCENARIO-A' and status = 'active')::text as "customerATabs",
      (select count(*) from customer_plan_splits)::text as splits,
      (select count(*) from actual_pickups)::text as orders,
      (select count(distinct outbound_date) from actual_pickups)::text as "orderDates"
  `)).rows[0]
  // pg-mem formats scalar subqueries as `(3)` while Postgres returns `3`.
  // Normalize only the assertion representation; it does not alter fixture data.
  assert.deepEqual(Object.fromEntries(Object.entries(fixtureCounts).map(([key, value]) => [key, value.replaceAll(/[()]/g, '')])), {
    customers: '3', products: '3', warehouses: '3', plans: '4', customerATabs: '2', splits: '6', orders: '3', orderDates: '3',
  })
  const plan = (await pool.query<{ id: string }>("select id from customer_plans where customer_id='SCENARIO-A' order by plan_start_date limit 1")).rows[0]
  const request = { pool, currentUser: { id: 'SCENARIO-USER', username: 'scenario-demo', displayName: 'Demo', role: 'admin' } } as Request
  const saved = await withAutomaticCalculation(request, (client) => applyPlanAmplifications(client, request.currentUser, [
    { planId: plan.id, amplificationPct: '150.00', expectedRevision: 0 },
  ]))
  assert.equal(saved.updatedCount, 1)
  const state = async () => ({
    plan: (await pool.query('select amplification_pct, amplification_revision from customer_plans where id=$1', [plan.id])).rows[0],
    logs: (await pool.query('select count(*) as count from operation_logs')).rows[0].count,
    runs: (await pool.query('select count(*) as count from calculation_runs')).rows[0].count,
  })
  const before = await state()
  await assert.rejects(withAutomaticCalculation(request,
    (client) => applyPlanAmplifications(client, request.currentUser, [{ planId: plan.id, amplificationPct: '170.00', expectedRevision: 1 }]),
    async () => { throw new Error('Demo rollback verification') },
  ), /Demo rollback verification/)
  assert.deepEqual(await state(), before)
  assert.equal(Number(before.plan.amplification_pct), 150)
  assert.equal(before.plan.amplification_revision, 1)
  assert.equal(Number(before.runs), 2)
  await pool.end()
  console.log('Demo fixture verified: 3 customers, 3 products, 3 warehouses, 4 plans (customer A has 2 monthly plans), 6 splits and 3 dated orders. Shared save + automatic calculation commit; failed save fully rolls back. No listener started.')
  process.exit(0)
}

// Optional table-acceptance data; isolated from the original scenario fixture
// and from every production seed/migration. A new process always starts fresh.
const tableAcceptance = process.argv.includes('--plan-order-tables')
if (tableAcceptance) {
  const previousEnd = addDays(start, -1)
  const previousStart = `${previousEnd.slice(0, 7)}-01`
  await createCustomerPlan(pool, 'SCENARIO-USER', {
    customerId: 'SCENARIO-A', productId: 'SCENARIO-SKU', planStartDate: previousStart, planEndDate: previousEnd,
    totalBoxQty: 9375, source: 'manual',
    splits: [{ warehouseId: 'SCENARIO-WH', splitBoxQty: 6250 }, { warehouseId: 'SCENARIO-WH-B', splitBoxQty: 3125 }],
  })
  for (const [record, warehouseId, boxes] of [
    ['TABLES-HISTORY-A1', 'SCENARIO-WH', 2875],
    ['TABLES-HISTORY-A2', 'SCENARIO-WH', 2875],
    ['TABLES-HISTORY-B', 'SCENARIO-WH-B', 3750],
  ] as const) {
    await createCustomerOrder(pool, 'SCENARIO-USER', {
      customerId: 'SCENARIO-A', warehouseId, productId: 'SCENARIO-SKU',
      outboundDate: previousEnd, boxQty: boxes, source: 'feishu_bitable', feishuRecordId: record,
      remark: `${record}：计划达成率验收；A1/A2 为两条独立的同日同仓订单。`,
    })
  }
  await createCustomerPlan(pool, 'SCENARIO-USER', {
    customerId: 'SCENARIO-B', productId: 'SCENARIO-SKU-B', planStartDate: previousStart, planEndDate: previousEnd,
    totalBoxQty: 0, source: 'feishu_bitable', feishuRecordId: 'TABLES-ZERO-PLAN',
    splits: [{ warehouseId: 'SCENARIO-WH', splitBoxQty: 0 }],
  })
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash)
    values ('SCENARIO-PLAN-READER', 'SCENARIO-PLAN-READER-AUTH', 'scenario-plans', '仅计划查看验收账号', 'dashboard_viewer', $1)`, [randomBytes(32).toString('hex')])
  await pool.query(`insert into user_permission_overrides (id, user_id, permission_key, effect) values
    ('TABLES-READER-PLANS', 'SCENARIO-READER', 'entry.demands.read', 'allow'),
    ('TABLES-READER-ORDERS', 'SCENARIO-READER', 'entry.outbound_registration.read', 'allow'),
    ('TABLES-PLANS-ONLY', 'SCENARIO-PLAN-READER', 'entry.demands.read', 'allow')`)
  console.log(`Table acceptance: previous month ${previousStart} ~ ${previousEnd}; customer A warehouse ratios 92% (92/100t) and 120% (60/50t), combined 101.3% (152/150t). Customer B also has a zero plan. Readers: ?role=reader (plans/orders, no write), ?role=plans (plans only).`)
}

const token = randomBytes(32).toString('hex')
const readerToken = randomBytes(32).toString('hex')
const planReaderToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_plan_scenario_demo'
const server = express()
server.get('/api/auth/me', (request, response) => {
  const cookies = (request.headers.cookie ?? '').split(';').map((part) => part.trim())
  const reader = cookies.includes(`${cookieName}=${readerToken}`)
  const planReader = tableAcceptance && cookies.includes(`${cookieName}=${planReaderToken}`)
  if (!reader && !planReader && !cookies.includes(`${cookieName}=${token}`)) {
    response.status(401).json({ message: '请从演示入口进入' })
    return
  }
  response.json({ account: {
    id: planReader ? 'SCENARIO-PLAN-READER-AUTH' : reader ? 'SCENARIO-READER-AUTH' : 'SCENARIO-AUTH',
    username: planReader ? 'scenario-plans' : reader ? 'scenario-reader' : 'scenario-demo',
  } })
})
server.post(['/trada/passauth/api/auth/logout', '/api/auth/logout'], (_request, response) => {
  response.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.json({ ok: true })
})
server.get('/api/scenario-demo/login', (request, response) => {
  response.cookie(cookieName, tableAcceptance && request.query.role === 'plans' ? planReaderToken : request.query.role === 'reader' ? readerToken : token, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect(tableAcceptance ? '/?view=demands&customerId=__all_customers__' : '/?view=full_matrix&subview=matrix')
})
server.use(createApp({
  pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  // No cron, external credentials or real PassAuth session in this disposable demo.
  backupScheduler: { schedule: () => ({ stop() {} }) },
  feishuBitableRuntime: {
    mode: 'mock', appId: '', appSecret: '', openApiBaseUrl: 'http://127.0.0.1',
    client: createMockFeishuBitableClient(),
  },
  verifyPlatformAccess: async ({ sessionToken }) => {
    if (tableAcceptance && sessionToken === planReaderToken) return { accountId: 'SCENARIO-PLAN-READER-AUTH', moduleKey: 'stoka', username: 'scenario-plans', isPlatformAdmin: false }
    if (sessionToken === readerToken) return { accountId: 'SCENARIO-READER-AUTH', moduleKey: 'stoka', username: 'scenario-reader', isPlatformAdmin: false }
    if (sessionToken !== token) throw new HttpError(401, '请从演示入口进入')
    return { accountId: 'SCENARIO-AUTH', moduleKey: 'stoka', username: 'scenario-demo', isPlatformAdmin: true }
  },
}))
const listener = server.listen(3186, '127.0.0.1', () => {
  console.log(`Stoka scenario API: http://127.0.0.1:3186/api/health\nDemo dates: current month ${start} ~ ${end}; next month ${nextStart} ~ ${nextEnd}.\nFixture: 3 customers × 3 products × 3 warehouses; customer A has two monthly plans, customers A/C have multi-warehouse splits, and three Mock Feishu orders use different dates. Historical 120% metadata is ignored.\nOpen via Vite: http://127.0.0.1:5186/api/scenario-demo/login (?role=reader for read-only). The reader can inspect the workbench but cannot edit plans.\nFeishu is local Mock only, no external calls. Stop this process to clear all demo data; restart to reset.`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
