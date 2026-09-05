// Isolated local preview for customer-workspace preferences. It never opens a
// real database or PassAuth connection.
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import express from 'express'
import type { QueryResult, QueryResultRow } from 'pg'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { addDays, today } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('客户工作区偏好演示只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('演示使用内存数据库，请移除 DATABASE_URL，禁止连接现有业务数据库')
}

const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
db.public.registerFunction({
  name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
  implementation: (date: Date) => date.toISOString().slice(0, 10),
})
db.public.none(schemaSql)
const { Pool } = db.adapters.createPg()
const adapterPool = new Pool()

// pg-mem does not roll back SQL BEGIN/ROLLBACK writes. Keep transactions
// serialized and restore a database snapshot so this disposable fixture has
// the same all-or-nothing behavior as the production transaction boundary.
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

const passwordHash = randomBytes(32).toString('hex')
const todayDate = today()
const monthStart = `${todayDate.slice(0, 7)}-01`
const monthEnd = addDays(new Date(`${monthStart}T00:00:00Z`).toISOString().slice(0, 10), 30)

await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
  ('CUSTOMER-PREF-DEMO-USER-ALICE', 'CUSTOMER-PREF-DEMO-AUTH-ALICE', 'alice', '客户偏好演示计划员甲', 'planner', $1),
  ('CUSTOMER-PREF-DEMO-USER-BOB', 'CUSTOMER-PREF-DEMO-AUTH-BOB', 'bob', '客户偏好演示计划员乙', 'planner', $1),
  ('CUSTOMER-PREF-DEMO-USER-VIEWER', 'CUSTOMER-PREF-DEMO-AUTH-VIEWER', 'viewer', '客户偏好演示只读用户', 'dashboard_viewer', $1)`, [passwordHash])
await pool.query(`insert into customers (id, customer_code, customer_name) values
  ('CUSTOMER-PREF-DEMO-CUSTOMER-A', 'CUSTOMER-PREF-DEMO-A', '客户甲（偏好演示）'),
  ('CUSTOMER-PREF-DEMO-CUSTOMER-B', 'CUSTOMER-PREF-DEMO-B', '客户乙（偏好演示）'),
  ('CUSTOMER-PREF-DEMO-CUSTOMER-C', 'CUSTOMER-PREF-DEMO-C', '客户丙（偏好演示）')`)
await pool.query(`insert into user_customer_scopes (id, user_id, customer_id) values
  ('CUSTOMER-PREF-DEMO-SCOPE-BOB-A', 'CUSTOMER-PREF-DEMO-USER-BOB', 'CUSTOMER-PREF-DEMO-CUSTOMER-A')`)
await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status) values
  ('CUSTOMER-PREF-DEMO-PRODUCT', 'CUSTOMER-PREF-DEMO-SKU', '客户偏好演示产品', '客户偏好演示系列', '10 kg/箱', 10, 100, 'active')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
  ('CUSTOMER-PREF-DEMO-WAREHOUSE', 'CUSTOMER-PREF-DEMO-WH', '客户偏好演示港口大仓', '演示港', '演示区域', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
  ('CUSTOMER-PREF-DEMO-BINDING-A', 'CUSTOMER-PREF-DEMO-PRODUCT', 'CUSTOMER-PREF-DEMO-CUSTOMER-A'),
  ('CUSTOMER-PREF-DEMO-BINDING-B', 'CUSTOMER-PREF-DEMO-PRODUCT', 'CUSTOMER-PREF-DEMO-CUSTOMER-B'),
  ('CUSTOMER-PREF-DEMO-BINDING-C', 'CUSTOMER-PREF-DEMO-PRODUCT', 'CUSTOMER-PREF-DEMO-CUSTOMER-C')`)

for (const [letter, boxes] of [['A', 100], ['B', 200], ['C', 300]] as const) {
  const customerId = `CUSTOMER-PREF-DEMO-CUSTOMER-${letter}`
  await pool.query(`insert into customer_plans
    (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
     planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, created_by)
    values ($1, $2, 'CUSTOMER-PREF-DEMO-PRODUCT', $3, $4, $5, $6, 100, $5, 0, 'manual', 'CUSTOMER-PREF-DEMO-USER-ALICE')`, [
    `CUSTOMER-PREF-DEMO-PLAN-${letter}`, customerId, monthStart, monthEnd, boxes / 100, boxes,
  ])
  await pool.query(`insert into customer_plan_splits
    (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
     buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
    values ($1, $2, $3, 'CUSTOMER-PREF-DEMO-WAREHOUSE', 'CUSTOMER-PREF-DEMO-PRODUCT', $4, $5, $4, $5, 0)`, [
    `CUSTOMER-PREF-DEMO-SPLIT-${letter}`, `CUSTOMER-PREF-DEMO-PLAN-${letter}`, customerId, boxes / 100, boxes,
  ])
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, source, feishu_record_id, created_by, remark)
    values ($1, $2, 'CUSTOMER-PREF-DEMO-WAREHOUSE', 'CUSTOMER-PREF-DEMO-PRODUCT', $3, $4, $5,
      'feishu_bitable', $6, 'CUSTOMER-PREF-DEMO-USER-ALICE', $7)`, [
    `CUSTOMER-PREF-DEMO-ORDER-${letter}`, customerId, addDays(todayDate, letter.charCodeAt(0) - 62), boxes / 100,
    boxes, `CUSTOMER-PREF-DEMO-FEISHU-ORDER-${letter}`, `Mock 飞书订单：客户${({ A: '甲', B: '乙', C: '丙' } as Record<string, string>)[letter]} ${boxes} 箱`,
  ])
}

// Verify the snapshot adapter without binding a port. This also leaves no
// preference data behind, so the browser starts with the feature's baseline.
if (process.argv.includes('--verify-transactions')) {
  const fixture = (await pool.query<{ customers: string; plans: string; orders: string; scopes: string }>(`
    select
      (select count(*) from customers)::text as customers,
      (select count(*) from customer_plans)::text as plans,
      (select count(*) from actual_pickups)::text as orders,
      (select count(*) from user_customer_scopes)::text as scopes
  `)).rows[0]
  assert.deepEqual(Object.fromEntries(Object.entries(fixture).map(([key, value]) => [key, value.replaceAll(/[()]/g, '')])), {
    customers: '3', plans: '3', orders: '3', scopes: '1',
  })
  const before = await pool.query('select count(*)::text as count from user_preferences')
  const client = await pool.connect()
  await client.query('begin')
  await client.query(`insert into user_preferences (user_id, default_all_customers)
    values ('CUSTOMER-PREF-DEMO-USER-ALICE', true)`)
  await client.query('rollback')
  client.release()
  const after = await pool.query('select count(*)::text as count from user_preferences')
  assert.deepEqual(after.rows, before.rows)
  await pool.end()
  console.log('Customer preference demo fixture verified: 3 customers, 3 plans, 3 distinct Mock Feishu orders, and Bob scoped only to customer A. Transaction rollback restores the empty preference baseline. No listener started.')
  process.exit(0)
}

const cookieName = 'stoka_customer_preferences_demo'
const sessions = new Map([
  [randomBytes(32).toString('hex'), { accountId: 'CUSTOMER-PREF-DEMO-AUTH-ALICE', username: 'alice', isPlatformAdmin: false }],
  [randomBytes(32).toString('hex'), { accountId: 'CUSTOMER-PREF-DEMO-AUTH-BOB', username: 'bob', isPlatformAdmin: false }],
  [randomBytes(32).toString('hex'), { accountId: 'CUSTOMER-PREF-DEMO-AUTH-VIEWER', username: 'viewer', isPlatformAdmin: false }],
])
const sessionFor = (username: string) => [...sessions.entries()].find(([, session]) => session.username === username)
const server = express()
function sessionFromCookieHeader(cookieHeader: string | undefined) {
  const token = (cookieHeader ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1)
  return token ? sessions.get(token) : undefined
}
server.get('/api/customer-preferences-demo/login', (request, response) => {
  const requestedUser = String(request.query.user ?? 'alice')
  const session = sessionFor(['alice', 'bob', 'viewer'].includes(requestedUser) ? requestedUser : 'alice')
  if (!session) throw new Error('Demo session fixture is missing')
  response.cookie(cookieName, session[0], { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=settings&section=preferences')
})
// The frontend can use the same disposable backend for its PassAuth session
// check and logout bridge; no real PassAuth process or credential is involved.
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const session = sessionFromCookieHeader(request.get('cookie'))
  if (!session) {
    response.status(401).json({ message: '请从客户偏好演示入口进入' })
    return
  }
  response.json({ account: { id: session.accountId, username: session.username } })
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
    if (!access) throw new HttpError(401, '请从客户偏好演示入口进入')
    return { ...access, moduleKey: 'stoka' }
  },
}))

const listener = server.listen(3217, '127.0.0.1', () => {
  console.log('Stoka 客户工作区偏好 Mock API: http://127.0.0.1:3217/api/health')
  console.log('本脚本只启动 API。另在仓库根目录启动前端：')
  console.log('STOKA_DEV_SERVER_URL=http://127.0.0.1:3217 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3217 npm --workspace ./frontend/apps/stoka run dev -- --port 5217 --strictPort')
  console.log('前端启动后打开：http://127.0.0.1:5217/api/customer-preferences-demo/login?user=alice')
  console.log('可改为 user=bob（仅可访问客户甲）或 user=viewer（业务只读，可维护个人偏好）。数据仅在内存中；Ctrl+C 清理，重启恢复相同基线。')
})
listener.on('error', (error) => {
  console.error('客户偏好演示 API 启动失败：', error.message)
  void pool.end().finally(() => process.exit(1))
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
