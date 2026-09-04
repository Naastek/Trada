// Isolated, disposable local acceptance server. No external database is opened.
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { createCustomerPlan } from '../server/modules/customerPlan/customerPlanService.js'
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
const pool = new Pool()
const start = today()
const end = addDays(start, 27)
await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash)
  values ('SCENARIO-USER', 'SCENARIO-AUTH', 'scenario-demo', '计划试算示例管理员', 'admin', $1)`, [randomBytes(32).toString('hex')])
await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash)
  values ('SCENARIO-READER', 'SCENARIO-READER-AUTH', 'scenario-reader', '计划示例只读账号', 'dashboard_viewer', $1)`, [randomBytes(32).toString('hex')])
await pool.query(`insert into customers (id, customer_code, customer_name) values
  ('SCENARIO-A', 'SCENARIO-A', '试算示例客户甲'), ('SCENARIO-B', 'SCENARIO-B', '试算示例客户乙')`)
await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status)
  values ('SCENARIO-SKU', 'SCENARIO-SKU', '试算示例产品', '示例系列', '10kg/箱', 10, 100, 'active'),
  ('SCENARIO-SKU-B', 'SCENARIO-SKU-B', '示例产品乙（独立SKU）', '示例系列乙', '10kg/箱', 10, 100, 'active')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
  values ('SCENARIO-WH', 'SCENARIO-WH', '试算示例仓', '示例港', '示例区域', '港口大仓', 'active'),
  ('SCENARIO-WH-B', 'SCENARIO-WH-B', '示例港口大仓乙', '示例港乙', '示例区域', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
  ('SCENARIO-BA', 'SCENARIO-SKU', 'SCENARIO-A'), ('SCENARIO-BB', 'SCENARIO-SKU', 'SCENARIO-B'),
  ('SCENARIO-BC', 'SCENARIO-SKU-B', 'SCENARIO-B')`)
await pool.query(`insert into inventories (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, status)
  values ('SCENARIO-INV', 'SCENARIO-WH', 'SCENARIO-SKU', 70, 70, 0, 0, 0, 'normal'),
  ('SCENARIO-INV-B', 'SCENARIO-WH-B', 'SCENARIO-SKU', 20, 20, 0, 0, 0, 'normal')`)
for (const [customerId, totalBoxQty] of [['SCENARIO-A', 4000], ['SCENARIO-B', 2000]] as const) {
  const plan = await createCustomerPlan(pool, 'SCENARIO-USER', {
    customerId, productId: 'SCENARIO-SKU', planStartDate: start, planEndDate: end,
    totalBoxQty, source: 'manual',
    splits: customerId === 'SCENARIO-A'
      ? [{ warehouseId: 'SCENARIO-WH', splitBoxQty: 3000 }, { warehouseId: 'SCENARIO-WH-B', splitBoxQty: 1000 }]
      : [{ warehouseId: 'SCENARIO-WH', splitBoxQty: totalBoxQty }],
  })
  // Historical compatibility fixture only: old 120% metadata must not affect current calculation.
  await pool.query(`update customer_plans set planning_buffer_pct = 120,
    total_buffered_qty_ton = total_qty_ton * 1.2, total_buffer_extra_qty_ton = total_qty_ton * 0.2 where id = $1`, [plan.id])
  await pool.query(`update customer_plan_splits set buffered_qty_ton = split_qty_ton * 1.2,
    buffer_extra_qty_ton = split_qty_ton * 0.2 where plan_id = $1`, [plan.id])
}
// A deliberately old read-model batch exercises the explicit, permission-checked recalculation notice.
await pool.query("insert into calculation_runs (id) values ('SCENARIO-OLD-CALCULATION')")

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
  console.log(`Stoka scenario API: http://127.0.0.1:3186/api/health\nDemo dates: ${start} ~ ${end}\nWH A: 70t, plans A30t+B20t; WH B: 20t, plan A10t. Historical120% metadata ignored.\nOpen via Vite: http://127.0.0.1:5186/api/scenario-demo/login (?role=reader for read-only)\nFeishu is local Mock only, no external calls. Stop this process to clear all demo data; restart to reset.`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
