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
  ('SCENARIO-A', 'SCENARIO-A', '试算示例客户甲'), ('SCENARIO-B', 'SCENARIO-B', '试算示例客户乙')`)
await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status)
  values ('SCENARIO-SKU', 'SCENARIO-SKU', '示例起酥油', '示例系列', '16 kg/箱', 16, 62.5, 'active'),
  ('SCENARIO-SKU-B', 'SCENARIO-SKU-B', '示例产品乙（独立SKU）', '示例系列乙', '16 kg/箱', 16, 62.5, 'active')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
  values ('SCENARIO-WH', 'SCENARIO-WH', '试算示例仓', '示例港', '示例区域', '港口大仓', 'active'),
  ('SCENARIO-WH-B', 'SCENARIO-WH-B', '示例港口大仓乙', '示例港乙', '示例区域', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
  ('SCENARIO-BA', 'SCENARIO-SKU', 'SCENARIO-A'), ('SCENARIO-BB', 'SCENARIO-SKU', 'SCENARIO-B'),
  ('SCENARIO-BC', 'SCENARIO-SKU-B', 'SCENARIO-B')`)
await pool.query(`insert into inventories (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, status)
  values ('SCENARIO-INV', 'SCENARIO-WH', 'SCENARIO-SKU', 70, 70, 0, 0, 0, 'normal'),
  ('SCENARIO-INV-B', 'SCENARIO-WH-B', 'SCENARIO-SKU', 20, 20, 0, 0, 0, 'normal')`)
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
// A deliberately old read-model batch exercises the explicit, permission-checked recalculation notice.
await pool.query("insert into calculation_runs (id) values ('SCENARIO-OLD-CALCULATION')")

// Non-listening acceptance check for the exact disposable transaction adapter.
if (process.argv.includes('--verify-transactions')) {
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
  console.log('Demo transactions verified: shared save + automatic calculation commit; failed save fully rolls back. No listener started.')
  process.exit(0)
}

const token = randomBytes(32).toString('hex')
const readerToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_plan_scenario_demo'
const server = express()
server.get('/api/auth/me', (request, response) => {
  const cookies = (request.headers.cookie ?? '').split(';').map((part) => part.trim())
  const reader = cookies.includes(`${cookieName}=${readerToken}`)
  if (!reader && !cookies.includes(`${cookieName}=${token}`)) {
    response.status(401).json({ message: '请从演示入口进入' })
    return
  }
  response.json({ account: { id: reader ? 'SCENARIO-READER-AUTH' : 'SCENARIO-AUTH', username: reader ? 'scenario-reader' : 'scenario-demo' } })
})
server.post(['/trada/passauth/api/auth/logout', '/api/auth/logout'], (_request, response) => {
  response.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.json({ ok: true })
})
server.get('/api/scenario-demo/login', (request, response) => {
  response.cookie(cookieName, request.query.role === 'reader' ? readerToken : token, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=full_matrix&subview=matrix')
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
    if (sessionToken === readerToken) return { accountId: 'SCENARIO-READER-AUTH', moduleKey: 'stoka', username: 'scenario-reader', isPlatformAdmin: false }
    if (sessionToken !== token) throw new HttpError(401, '请从演示入口进入')
    return { accountId: 'SCENARIO-AUTH', moduleKey: 'stoka', username: 'scenario-demo', isPlatformAdmin: true }
  },
}))
const listener = server.listen(3186, '127.0.0.1', () => {
  console.log(`Stoka scenario API: http://127.0.0.1:3186/api/health\nDemo dates: ${start} ~ ${end}\nWH A: 70t, plans A30t+B20t; WH B: 20t, plan A10t. Historical120% metadata ignored.\nOrders: 2 local Mock Feishu-source records (SCENARIO-FEISHU-ORDER-A/B).\nOpen via Vite: http://127.0.0.1:5186/api/scenario-demo/login (?role=reader for read-only)\nFeishu is local Mock only, no external calls. Stop this process to clear all demo data; restart to reset.`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
