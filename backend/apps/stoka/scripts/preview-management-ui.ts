// Isolated local acceptance: in-memory PostgreSQL substitute and synthetic management records only.
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { HttpError } from '../server/shared/errors.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '') || process.env.DATABASE_URL) {
  throw new Error('仅允许 development/test 且不设置 DATABASE_URL；只使用临时内存数据库')
}

const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
db.public.registerFunction({
  name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
  implementation: (date: Date) => date.toISOString().slice(0, 10),
})
db.public.registerFunction({
  name: 'btrim', args: ['text'] as never, returns: 'text' as never,
  implementation: (value: string) => value.trim(),
})
db.public.registerFunction({
  name: 'nullif', args: ['text', 'text'] as never, returns: 'text' as never,
  implementation: (value: string, compare: string) => value === compare ? null : value,
})
db.public.none(schemaSql)
const { Pool } = db.adapters.createPg()
const adapterPool = new Pool()
const pool: Queryable & TransactionCapable & { end: () => Promise<void> } = {
  query: (text, values) => adapterPool.query(text, values),
  connect: async () => adapterPool.connect() as Promise<TransactionClient>,
  end: () => adapterPool.end(),
}

const passwordHash = randomBytes(32).toString('hex')
await pool.query(`insert into parameters (key, value_json, label, category) values
  ('demand_consumption_lookback_days', '30'::jsonb, '消耗速率回看天数', 'inventory'),
  ('safety_stock_ratio', '10'::jsonb, '默认安全库存比例', 'inventory')`)
await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
  ('MGMT-ADMIN', 'MGMT-AUTH-ADMIN', 'management-demo', '管理演示管理员', 'admin', $1),
  ('MGMT-PLANNER', 'MGMT-AUTH-PLANNER', 'management-planner', '计划演示用户', 'planner', $1),
  ('MGMT-READER', 'MGMT-AUTH-READER', 'management-reader', '只读验收用户', 'planner', $1),
  ('MGMT-OPERATOR', 'MGMT-AUTH-OPERATOR', 'management-operator', '库存录入专员', 'sales_assistant', $1)`, [passwordHash])
await pool.query(`insert into user_permission_overrides (id, user_id, permission_key, effect) values
  ('MGMT-READONLY-CUSTOMER', 'MGMT-READER', 'config.customer_workbench.write', 'deny'),
  ('MGMT-READONLY-PRODUCT', 'MGMT-READER', 'config.master_data.write', 'deny')`)

await pool.query(`insert into customers (id, customer_code, customer_name) values
  ('MGMT-CUST-NORTH', 'DEMO-NORTH', '北区示范客户'),
  ('MGMT-CUST-SOUTH', 'DEMO-SOUTH', '南区示范客户')`)
await pool.query(`insert into user_customer_scopes (id, user_id, customer_id) values
  ('MGMT-SCOPE-PLANNER-NORTH', 'MGMT-PLANNER', 'MGMT-CUST-NORTH')`)
await pool.query(`insert into products
  (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
  ('MGMT-SKU-CLASSIC', 'DEMO-CLASSIC', '经典系列 16kg', '经典系列', '16kg/箱', '箱', 16, 'kg', 16, 62.5, 'active'),
  ('MGMT-SKU-LIGHT', 'DEMO-LIGHT', '经典系列 12kg', '经典系列', '12kg/箱', '箱', 12, 'kg', 12, 83.333, 'active'),
  ('MGMT-SKU-INACTIVE', 'DEMO-INACTIVE', '旧版系列 10kg', '旧版系列', '10kg/箱', '箱', 10, 'kg', 10, 100, 'inactive')`)
await pool.query(`insert into pending_product_specifications
  (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, lifecycle) values
  ('MGMT-SKU-PENDING', 'DEMO-PENDING', '待确认新品 18L', '新品系列', '18L/桶', '桶', 18, 'L', 'pending')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
  ('MGMT-WH-SH', 'DEMO-SH', '上海港示范大仓', '上海港', '华东', '港口大仓', 'active'),
  ('MGMT-WH-SZ', 'DEMO-SZ', '深圳港示范大仓', '深圳港', '华南', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
  ('MGMT-BIND-NORTH-CLASSIC', 'MGMT-SKU-CLASSIC', 'MGMT-CUST-NORTH'),
  ('MGMT-BIND-NORTH-LIGHT', 'MGMT-SKU-LIGHT', 'MGMT-CUST-NORTH'),
  ('MGMT-BIND-SOUTH-CLASSIC', 'MGMT-SKU-CLASSIC', 'MGMT-CUST-SOUTH')`)
await pool.query(`insert into product_customer_substitutions
  (id, customer_id, product_id, substitute_product_id, substitution_priority) values
  ('MGMT-SUB-NORTH', 'MGMT-CUST-NORTH', 'MGMT-SKU-CLASSIC', 'MGMT-SKU-LIGHT', 1)`)
await pool.query(`insert into customer_plan_split_templates (id, customer_id, template_name, season_label, created_by) values
  ('MGMT-SPLIT-NORTH', 'MGMT-CUST-NORTH', '北区常规拆分', '常规', 'MGMT-PLANNER')`)
await pool.query(`insert into customer_plan_split_template_lines
  (id, template_id, customer_id, warehouse_id, split_ratio_pct) values
  ('MGMT-SPLIT-NORTH-SH', 'MGMT-SPLIT-NORTH', 'MGMT-CUST-NORTH', 'MGMT-WH-SH', 60),
  ('MGMT-SPLIT-NORTH-SZ', 'MGMT-SPLIT-NORTH', 'MGMT-CUST-NORTH', 'MGMT-WH-SZ', 40)`)
await pool.query(`insert into inventories
  (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source) values
  ('MGMT-INV-SH-CLASSIC', 'MGMT-WH-SH', 'MGMT-SKU-CLASSIC', 100, '2026-09-04', 'management-demo'),
  ('MGMT-INV-SZ-LIGHT', 'MGMT-WH-SZ', 'MGMT-SKU-LIGHT', 50, '2026-09-04', 'management-demo')`)
const demoAsOfDate = new Date().toISOString().slice(0, 10)
const earlierPickupDate = new Date(`${demoAsOfDate}T00:00:00Z`)
earlierPickupDate.setUTCDate(earlierPickupDate.getUTCDate() - 7)
await pool.query(`insert into actual_pickups
  (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source) values
  ('MGMT-PICKUP-TODAY', 'MGMT-CUST-NORTH', 'MGMT-WH-SH', 'MGMT-SKU-CLASSIC', $1, 1.6, 100, 'posted', 'management-demo'),
  ('MGMT-PICKUP-EARLIER', 'MGMT-CUST-NORTH', 'MGMT-WH-SH', 'MGMT-SKU-CLASSIC', $2, 1.6, 100, 'posted', 'management-demo')`,
  [demoAsOfDate, earlierPickupDate.toISOString().slice(0, 10)])
await pool.query(`insert into operation_logs
  (id, user_id, action_type, object_type, object_id, old_value, new_value, reason, created_at) values
  ('MGMT-LOG-CUSTOMER', 'MGMT-PLANNER', 'update', 'customer', 'MGMT-CUST-NORTH',
   $1::jsonb, $2::jsonb, '更新客户名称', '2026-09-04T09:10:00Z'),
  ('MGMT-LOG-PRODUCT', 'MGMT-ADMIN', 'update', 'product', 'MGMT-SKU-INACTIVE',
   $3::jsonb, $4::jsonb, '旧规格停售', '2026-09-04T10:20:00Z'),
  ('MGMT-LOG-INVENTORY', 'MGMT-OPERATOR', 'update', 'inventory', 'MGMT-INV-SH-CLASSIC',
   $5::jsonb, $6::jsonb, '飞书库存同步更新库存数量', '2026-09-04T11:30:00Z'),
  ('MGMT-LOG-BINDING', 'MGMT-PLANNER', 'update', 'product_customer_binding', 'MGMT-BIND-NORTH-CLASSIC',
   $7::jsonb, $8::jsonb, '为北区客户设置同系列备选产品', '2026-09-04T14:00:00Z')`, [
  JSON.stringify({ customer_name: '北区客户' }),
  JSON.stringify({ customerName: '北区示范客户' }),
  JSON.stringify({ status: 'active' }), JSON.stringify({ status: 'inactive' }),
  JSON.stringify({ onHandQtyTon: 95 }),
  JSON.stringify({ onHandQtyTon: 100 }),
  JSON.stringify({ substituteProductIds: [] }), JSON.stringify({ substituteProductIds: ['MGMT-SKU-LIGHT'] }),
])

// Optional audit acceptance dataset; recreated in memory and never persisted.
if (process.argv.includes('--operation-logs')) {
  for (let index = 0; index < 351; index += 1) {
    const sync = index % 50 === 0
    await pool.query(`insert into operation_logs
      (id, user_id, action_type, object_type, object_id, old_value, new_value, created_at)
      values ($1, 'MGMT-ADMIN', $2, $3, $4, $5::jsonb, $6::jsonb, '2026-09-22T15:07:03Z')`, [
      `MGMT-AUDIT-${String(index).padStart(4, '0')}`,
      sync ? 'feishu_bitable_sync' : 'update', sync ? 'feishu_bitable' : 'customer_order',
      sync ? `MGMT-SYNC-${index}` : 'MGMT-PICKUP-TODAY',
      sync ? null : JSON.stringify({ qtyTon: 1.6, boxQty: 100, outboundDate: '2026-09-21', source: 'feishu_bitable:demo' }),
      JSON.stringify(sync ? { trigger: 'manual', status: index === 350 ? 'partial' : 'success', plansRead: 10, plansUpserted: 10, ordersRead: 20, ordersUpserted: 19, issueCount: index === 350 ? 1 : 0 }
        : { qtyTon: 3.2, boxQty: 200, outboundDate: '2026-09-22', source: 'feishu_bitable:demo', customerName: '北区示范客户', productName: '经典系列 16kg', warehouseName: '上海港示范大仓' }),
    ])
  }
}

const adminToken = randomBytes(32).toString('hex')
const plannerToken = randomBytes(32).toString('hex')
const readerToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_management_demo'
const sessions = new Map([
  [adminToken, { accountId: 'MGMT-AUTH-ADMIN', username: 'management-demo', isPlatformAdmin: true }],
  [plannerToken, { accountId: 'MGMT-AUTH-PLANNER', username: 'management-planner', isPlatformAdmin: false }],
  [readerToken, { accountId: 'MGMT-AUTH-READER', username: 'management-reader', isPlatformAdmin: false }],
])
const server = express()
function issueLogin(token: string, target: string) {
  return (_request: express.Request, response: express.Response) => {
    response.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/' })
    response.redirect(target)
  }
}
server.get('/api/management-demo/login', issueLogin(adminToken, '/?view=customer_workbench&customerId=MGMT-CUST-NORTH&customerSection=supply-products'))
server.get('/api/management-demo/login/planner', issueLogin(plannerToken, '/?view=customer_workbench&customerId=MGMT-CUST-NORTH&customerSection=supply-products'))
server.get('/api/management-demo/login/readonly', issueLogin(readerToken, '/?view=customer_workbench&customerId=MGMT-CUST-NORTH&customerSection=supply-products'))
server.use(createApp({
  pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    const access = sessions.get(sessionToken)
    if (!access) throw new HttpError(401, '请从管理界面验收登录入口进入')
    return { ...access, moduleKey: 'stoka' }
  },
}))
const listener = server.listen(3197, '127.0.0.1', () => {
  console.log('Stoka 管理界面 Mock API: http://127.0.0.1:3197/api/health')
  console.log('本脚本只启动 API。另在仓库根目录启动前端：')
  console.log('STOKA_DEV_SERVER_URL=http://127.0.0.1:3197 npm --workspace ./frontend/apps/stoka run dev -- --port 5197 --strictPort')
  console.log('前端启动后打开：http://127.0.0.1:5197/api/management-demo/login')
  console.log('演示数据仅在内存中：两名客户、三种正式产品和一条待确认产品、两个大仓、库存和四条带字段变化的操作日志。Ctrl+C 即清理。')
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
