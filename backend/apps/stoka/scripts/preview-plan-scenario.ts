// Isolated, disposable local acceptance server. No external database is opened.
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { createCustomerPlan } from '../server/modules/customerPlan/customerPlanService.js'
import { addDays, today } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'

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
await pool.query(`insert into customers (id, customer_code, customer_name) values
  ('SCENARIO-A', 'SCENARIO-A', '试算示例客户甲'), ('SCENARIO-B', 'SCENARIO-B', '试算示例客户乙')`)
await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status)
  values ('SCENARIO-SKU', 'SCENARIO-SKU', '试算示例产品', '示例系列', '10kg/箱', 10, 100, 'active')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
  values ('SCENARIO-WH', 'SCENARIO-WH', '试算示例仓', '示例港', '示例区域', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
  ('SCENARIO-BA', 'SCENARIO-SKU', 'SCENARIO-A'), ('SCENARIO-BB', 'SCENARIO-SKU', 'SCENARIO-B')`)
await pool.query(`insert into inventories (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, status)
  values ('SCENARIO-INV', 'SCENARIO-WH', 'SCENARIO-SKU', 70, 70, 0, 0, 0, 'normal')`)
for (const [customerId, totalBoxQty] of [['SCENARIO-A', 4000], ['SCENARIO-B', 2000]] as const) {
  await createCustomerPlan(pool, 'SCENARIO-USER', {
    customerId, productId: 'SCENARIO-SKU', planStartDate: start, planEndDate: end,
    totalBoxQty, planningBufferPct: '120', source: 'manual',
    splits: [{ warehouseId: 'SCENARIO-WH', splitBoxQty: totalBoxQty }],
  })
}

const token = randomBytes(32).toString('hex')
const cookieName = 'stoka_plan_scenario_demo'
const server = express()
server.get('/api/scenario-demo/login', (_request, response) => {
  response.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=full_matrix&subview=matrix')
})
server.use(createApp({
  pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  // No cron, external credentials or real PassAuth session in this disposable demo.
  backupScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    if (sessionToken !== token) throw new HttpError(401, '请从演示入口进入')
    return { accountId: 'SCENARIO-AUTH', moduleKey: 'stoka', username: 'scenario-demo', isPlatformAdmin: true }
  },
}))
const listener = server.listen(3186, '127.0.0.1', () => {
  console.log(`Stoka scenario API: http://127.0.0.1:3186/api/health\nDemo dates: ${start} ~ ${end}\nInventory: 70t; customer A: 40t; customer B: 20t.\nOpen via Vite: http://127.0.0.1:5186/trada/stoka/api/scenario-demo/login\nStop this process to clear all demo data; restart to reset.`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
