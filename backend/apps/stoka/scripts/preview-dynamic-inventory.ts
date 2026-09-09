// Disposable local acceptance fixture for dynamic inventory. It never opens a real database.
import assert from 'node:assert/strict'
import { installCurrentFeishuInventorySource } from '../tests/fixtures/feishuInventorySource.js'
import { installCurrentFeishuTestSource, markPlanOrderFixturesAsCurrentFeishu } from '../tests/fixtures/feishuSource.js'
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { createMockFeishuBitableClient } from '../server/modules/feishuBitable/feishuBitableMockFixture.js'
import { dynamicInventoryBusinessDate, getDynamicInventory } from '../server/modules/inspection/dynamicInventoryService.js'
import { addDays, dateOnly, getIsoWeek } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'

const allowedEnvironments = new Set(['development', 'test'])
if (!allowedEnvironments.has(process.env.NODE_ENV ?? '')) {
  throw new Error('动态库存验收 fixture 只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('动态库存验收 fixture 只使用临时内存数据库；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const apiPort = 3237
const webPort = 5237
const prefix = 'DYNAMIC-'
const verifyOnly = process.argv.includes('--verify-fixture')

type DisposablePool = Queryable & TransactionCapable & { end: () => Promise<void> }

function emptyResult() {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}

function isReadOnlySql(text: string) {
  return /^(?:select|with|show|explain)\b/i.test(text.trim())
}

// pg-mem does not emulate a PostgreSQL snapshot. This keeps the application's
// read-only transaction protocol executable for the local acceptance endpoint.
function createDisposablePool(): DisposablePool {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
    implementation: (value: Date, format: string) => {
      if (format !== 'YYYY-MM-DD') throw new Error(`fixture only supports YYYY-MM-DD, received ${format}`)
      return value.toISOString().slice(0, 10)
    },
  })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()
  return {
    query: (text, values) => adapterPool.query(text, values),
    connect: async (): Promise<TransactionClient> => {
      const client = await adapterPool.connect()
      let readOnly = false
      let finished = false
      return {
        query: async (text, values) => {
          const normalized = text.trim().replace(/\s+/g, ' ').toLowerCase()
          if (normalized === 'begin isolation level repeatable read read only') {
            readOnly = true
            return emptyResult() as never
          }
          if (normalized === 'commit' || normalized === 'rollback') {
            finished = true
            return emptyResult() as never
          }
          if (readOnly && !isReadOnlySql(text)) throw new Error('DYNAMIC fixture read-only snapshot rejected a write')
          return client.query(text, values)
        },
        release: () => {
          if (!finished) finished = true
          client.release()
        },
      }
    },
    end: () => adapterPool.end(),
  }
}

function scalar(value: unknown) {
  return Number(String(value ?? '').replaceAll(/[()]/g, ''))
}

async function insertFixture(pool: DisposablePool) {
  const businessDay = dynamicInventoryBusinessDate()
  const d = (days: number) => addDays(businessDay, days)
  const earliestArrival = d(3)
  const sundayArrival = addDays(earliestArrival, (7 - new Date(`${earliestArrival}T00:00:00Z`).getUTCDay()) % 7)
  const weekly = getIsoWeek(sundayArrival)

  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('DYNAMIC-USER-ADMIN', 'DYNAMIC-AUTH-ADMIN', 'dynamic-admin', 'DYNAMIC 管理员', 'admin', $1),
    ('DYNAMIC-USER-READER', 'DYNAMIC-AUTH-READER', 'dynamic-reader', 'DYNAMIC 受限客户查看者', 'dashboard_viewer', $1),
    ('DYNAMIC-USER-INVENTORY', 'DYNAMIC-AUTH-INVENTORY', 'dynamic-inventory', 'DYNAMIC 库存录入员', 'upstream_china', $1)`,
  [randomBytes(32).toString('hex')])
  // The reader can use the dynamic timeline, but only for the assigned customer.
  await pool.query(`insert into user_permission_overrides (id, user_id, permission_key, effect) values
    ('DYNAMIC-READER-INVENTORY-READ', 'DYNAMIC-USER-READER', 'entry.inventory.read', 'allow')`)
  await pool.query(`insert into customers (id, customer_code, customer_name) values
    ('DYNAMIC-CUSTOMER-A', 'DYNAMIC-A', 'DYNAMIC 客户甲'),
    ('DYNAMIC-CUSTOMER-B', 'DYNAMIC-B', 'DYNAMIC 客户乙')`)
  await pool.query(`insert into user_customer_scopes (id, user_id, customer_id) values
    ('DYNAMIC-READER-SCOPE-A', 'DYNAMIC-USER-READER', 'DYNAMIC-CUSTOMER-A')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
    ('DYNAMIC-SKU-001', 'DYNAMIC-SKU-001', 'DYNAMIC 动态库存示例 SKU', 'DYNAMIC 系列', '16kg/箱', '箱', 16, 'kg', 16, 62.5, 'active')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('DYNAMIC-WH-EAST', 'DYNAMIC-EAST', 'DYNAMIC 华东仓', '上海港', '华东', '港口大仓', 'active'),
    ('DYNAMIC-WH-NORTH', 'DYNAMIC-NORTH', 'DYNAMIC 华北仓', '天津港', '华北', '港口大仓', 'active'),
    ('DYNAMIC-WH-SOUTH', 'DYNAMIC-SOUTH', 'DYNAMIC 华南仓（库存待确认）', '深圳港', '华南', '港口大仓', 'active')`)
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
    ('DYNAMIC-BIND-A', 'DYNAMIC-SKU-001', 'DYNAMIC-CUSTOMER-A'),
    ('DYNAMIC-BIND-B', 'DYNAMIC-SKU-001', 'DYNAMIC-CUSTOMER-B')`)

  // South deliberately has no inventory record: missing is distinct from zero.
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, update_time, status) values
    ('DYNAMIC-INV-EAST', 'DYNAMIC-WH-EAST', 'DYNAMIC-SKU-001', 24, $1, 'DYNAMIC 盘点', $2, 'normal'),
    ('DYNAMIC-INV-NORTH', 'DYNAMIC-WH-NORTH', 'DYNAMIC-SKU-001', 16, $3, 'DYNAMIC 盘点', $4, 'normal')`,
  [businessDay, `${businessDay}T02:00:00Z`, d(-2), `${d(-2)}T02:00:00Z`])

  await pool.query(`insert into inventory_snapshots
    (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, snapshot_at, source, operator_id, reason)
    values ('DYNAMIC-SNAPSHOT-EAST', 'DYNAMIC-WH-EAST', 'DYNAMIC-SKU-001', 24, $1, $2, 'DYNAMIC 盘点', 'DYNAMIC-USER-ADMIN', 'DYNAMIC 可用库存为 24 吨')`,
  [businessDay, `${businessDay}T02:00:00Z`])
  await pool.query(`insert into inventory_snapshots
    (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, snapshot_at, source, operator_id, reason)
    values ('DYNAMIC-SNAPSHOT-NORTH', 'DYNAMIC-WH-NORTH', 'DYNAMIC-SKU-001', 16, $1, $2, 'DYNAMIC 盘点', 'DYNAMIC-USER-ADMIN', 'DYNAMIC 可用库存为 16 吨')`,
  [d(-2), `${d(-2)}T02:00:00Z`])

  // East runs out in the middle of the first week and recovers on the Sunday weekly arrival.
  const plans = [
    ['DYNAMIC-PLAN-EAST', 'DYNAMIC-CUSTOMER-A', 'DYNAMIC-WH-EAST', d(1), d(30), 90, 5625],
    ['DYNAMIC-PLAN-NORTH', 'DYNAMIC-CUSTOMER-A', 'DYNAMIC-WH-NORTH', d(1), d(30), 30, 1875],
    ['DYNAMIC-PLAN-SOUTH', 'DYNAMIC-CUSTOMER-B', 'DYNAMIC-WH-SOUTH', d(1), d(30), 30, 1875],
  ] as const
  for (const [id, customerId, warehouseId, start, end, quantity, boxes] of plans) {
    await pool.query(`insert into customer_plans
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, amplification_pct, source, status, feishu_record_id, created_by)
      values ($1, $2, 'DYNAMIC-SKU-001', $3, $4, $5, $6, 100, 'DYNAMIC fixture', 'active', $7, 'DYNAMIC-USER-ADMIN')`,
    [id, customerId, start, end, quantity, boxes, `${id}-FEISHU-PLAN`])
    await pool.query(`insert into customer_plan_splits
      (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
      values ($1, $2, $3, $4, 'DYNAMIC-SKU-001', $5, $6)`,
    [`${id}-SPLIT`, id, customerId, warehouseId, quantity, boxes])
  }
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id, created_by, remark) values
    ('DYNAMIC-ORDER-EAST-D2', 'DYNAMIC-CUSTOMER-A', 'DYNAMIC-WH-EAST', 'DYNAMIC-SKU-001', $1, 30, 1875, 'posted', 'feishu_bitable', 'DYNAMIC-FEISHU-ORDER-EAST-D2', 'DYNAMIC-USER-ADMIN', 'DYNAMIC 订单：周中断货'),
    ('DYNAMIC-ORDER-EAST-D9', 'DYNAMIC-CUSTOMER-A', 'DYNAMIC-WH-EAST', 'DYNAMIC-SKU-001', $2, 8, 500, 'posted', 'feishu_bitable', 'DYNAMIC-FEISHU-ORDER-EAST-D9', 'DYNAMIC-USER-ADMIN', 'DYNAMIC 订单：到货后需求'),
    ('DYNAMIC-ORDER-NORTH-D4', 'DYNAMIC-CUSTOMER-A', 'DYNAMIC-WH-NORTH', 'DYNAMIC-SKU-001', $3, 4, 250, 'posted', 'feishu_bitable', 'DYNAMIC-FEISHU-ORDER-NORTH-D4', 'DYNAMIC-USER-ADMIN', 'DYNAMIC 订单：北仓'),
    ('DYNAMIC-ORDER-SOUTH-D3', 'DYNAMIC-CUSTOMER-B', 'DYNAMIC-WH-SOUTH', 'DYNAMIC-SKU-001', $4, 4.992, 312, 'posted', 'feishu_bitable', 'DYNAMIC-FEISHU-ORDER-SOUTH-D3', 'DYNAMIC-USER-ADMIN', 'DYNAMIC 订单：库存待确认仓')`,
  [d(2), addDays(sundayArrival, 3), d(4), d(3)])

  // A previous inventory effective date demonstrates the estimated roll-forward to today.
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id, created_by, remark)
    values ('DYNAMIC-ORDER-NORTH-PAST', 'DYNAMIC-CUSTOMER-A', 'DYNAMIC-WH-NORTH', 'DYNAMIC-SKU-001', $1, 1.6, 100, 'posted', 'feishu_bitable', 'DYNAMIC-FEISHU-ORDER-NORTH-PAST', 'DYNAMIC-USER-ADMIN', 'DYNAMIC 已过日期订单，仅供推演估算')`, [d(-1)])

  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by, confirmed_at)
    values ('DYNAMIC-WEEKLY-CURRENT', $1, $2, 'DYNAMIC-TEMPLATE', 'DYNAMIC 周到货当前快照', $3::jsonb, 'dynamic-current-weekly', true, 'DYNAMIC-USER-ADMIN', $4)`,
  [businessDay, weekly.isoYear, JSON.stringify({ fixture: prefix, source: 'weekly-current' }), `${businessDay}T03:00:00Z`])
  await pool.query(`insert into shipment_schedule_lines
    (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, sheet_name, row_number, column_name) values
    ('DYNAMIC-ARRIVAL-EAST-SUNDAY', 'DYNAMIC-WEEKLY-CURRENT', 'DYNAMIC-SKU-001', 'DYNAMIC-WH-EAST', 40, $1, $2, $3, 'DYNAMIC 周到货', 4, 'D'),
    ('DYNAMIC-ARRIVAL-NORTH-SUNDAY', 'DYNAMIC-WEEKLY-CURRENT', 'DYNAMIC-SKU-001', 'DYNAMIC-WH-NORTH', 12, $1, $2, $3, 'DYNAMIC 周到货', 5, 'E')`,
  [weekly.isoYear, weekly.isoWeek, sundayArrival])

  await installCurrentFeishuInventorySource(pool, {
    snapshotId: 'DYNAMIC-WEEKLY-CURRENT', snapshotDate: businessDay,
    inventoryIds: ['DYNAMIC-INV-EAST', 'DYNAMIC-INV-NORTH'],
    historyIds: ['DYNAMIC-SNAPSHOT-EAST', 'DYNAMIC-SNAPSHOT-NORTH'],
  })
  await markPlanOrderFixturesAsCurrentFeishu(pool, await installCurrentFeishuTestSource(pool), {
    planIds: plans.map(([id]) => id),
    orderIds: (await pool.query<{ id: string }>("select id from actual_pickups where id like 'DYNAMIC-%'")).rows.map((row) => row.id),
  })
  return { businessDay, sundayArrival }
}

async function verifyFixture(pool: DisposablePool, fixture: Awaited<ReturnType<typeof insertFixture>>) {
  const counts = (await pool.query(`select
    (select count(*) from warehouses where id like 'DYNAMIC-%')::text as warehouses,
    (select count(*) from inventories where id like 'DYNAMIC-%')::text as inventories,
    (select count(*) from inventories where warehouse_id = 'DYNAMIC-WH-SOUTH')::text as south_inventory,
    (select count(*) from actual_pickups where id like 'DYNAMIC-%' and status = 'posted')::text as posted_orders,
    (select count(*) from customer_plans where id like 'DYNAMIC-%' and status = 'active')::text as plans,
    (select count(*) from shipment_schedule_lines where id like 'DYNAMIC-%')::text as weekly_arrivals,
    (select count(*) from user_permission_overrides where id = 'DYNAMIC-READER-INVENTORY-READ')::text as reader_inventory_permission`)).rows[0] as Record<string, unknown>
  assert.deepEqual(Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, scalar(value)])), {
    warehouses: 3, inventories: 2, south_inventory: 0, posted_orders: 5, plans: 3, weekly_arrivals: 2, reader_inventory_permission: 1,
  })
  const eastInventory = (await pool.query(`select on_hand_qty_ton, balance_date
    from inventories where id = 'DYNAMIC-INV-EAST'`)).rows[0] as Record<string, unknown>
  assert.deepEqual({
    onHand: scalar(eastInventory.on_hand_qty_ton),
    balanceDate: dateOnly(eastInventory.balance_date),
  }, { onHand: 24, balanceDate: fixture.businessDay })
  const sunday = (await pool.query(`select available_date, quantity_ton from shipment_schedule_lines where id = 'DYNAMIC-ARRIVAL-EAST-SUNDAY'`)).rows[0] as Record<string, unknown>
  assert.equal(dateOnly(sunday.available_date), fixture.sundayArrival)
  assert.equal(scalar(sunday.quantity_ton), 40)
  const forecast = await getDynamicInventory(pool, {
    productId: 'DYNAMIC-SKU-001', days: 30, planModel: 'daily_linear', today: fixture.businessDay,
  })
  assert.equal(forecast.warehouses.length, 3)
  const east = forecast.warehouses.find((warehouse) => warehouse.warehouseId === 'DYNAMIC-WH-EAST')!
  const south = forecast.warehouses.find((warehouse) => warehouse.warehouseId === 'DYNAMIC-WH-SOUTH')!
  assert.equal(east.openingQtyTon, null)
  assert.equal(east.projectionStartDate, addDays(fixture.businessDay, 1))
  assert.equal(east.points[0].isInventoryBaseline, true)
  assert.equal(east.points[0].balanceQtyTon, 24)
  assert.equal(east.points[0].orderQtyTon, 0)
  assert.equal(east.points[0].planQtyTon, 0)
  assert.equal(east.points.find((point) => point.date === addDays(fixture.businessDay, 2))?.balanceQtyTon, -6)
  assert.equal(east.points.find((point) => point.date === fixture.sundayArrival)?.inboundQtyTon, 40)
  assert.equal(east.points.find((point) => point.date === fixture.sundayArrival)?.balanceQtyTon, 34)
  const north = forecast.warehouses.find((warehouse) => warehouse.warehouseId === 'DYNAMIC-WH-NORTH')!
  assert.equal(north.carriedInEstimate, true)
  assert.equal(north.rollforwardOpeningQtyTon, 16)
  assert.equal(north.rollforwardOrderQtyTon, 1.6)
  assert.equal(north.openingQtyTon, 14.4)
  assert.equal(south.openingQtyTon, null)
  assert.match(south.warning ?? '', /待确认/)
  console.log(`DYNAMIC fixture verified: 1 SKU, 3 warehouses (one inventory fact intentionally missing), 4 future and 1 past posted orders, 3 plan splits and 2 current-week Sunday arrivals. East can stock out before ${fixture.sundayArrival} and recover on that Sunday. No listener started.`)
}

const pool = createDisposablePool()
// pg-mem misplans these non-unique partial read indexes; use the same
// in-memory workaround as tests/fixtures/testDb without changing predicates.
await pool.query('drop index if exists idx_customer_plans_feishu_record_id')
await pool.query('drop index if exists idx_actual_pickups_feishu_record_id')
const fixture = await insertFixture(pool)
if (verifyOnly) {
  try {
    await verifyFixture(pool, fixture)
  } finally {
    await pool.end()
  }
  process.exit(0)
}

const adminToken = randomBytes(32).toString('hex')
const readerToken = randomBytes(32).toString('hex')
const inventoryOnlyToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_dynamic_inventory_demo'
const sessions = new Map([
  [adminToken, { accountId: 'DYNAMIC-AUTH-ADMIN', username: 'dynamic-admin', isPlatformAdmin: true }],
  [readerToken, { accountId: 'DYNAMIC-AUTH-READER', username: 'dynamic-reader', isPlatformAdmin: false }],
  [inventoryOnlyToken, { accountId: 'DYNAMIC-AUTH-INVENTORY', username: 'dynamic-inventory', isPlatformAdmin: false }],
])
const server = express()
function tokenForRole(value: unknown) {
  if (value === 'reader') return readerToken
  if (value === 'inventory-only') return inventoryOnlyToken
  return adminToken
}
server.get('/api/dynamic-inventory-demo/login', (request, response) => {
  response.cookie(cookieName, tokenForRole(request.query.role), { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=inventory&invView=dynamic&diSku=DYNAMIC-SKU-001')
})
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const token = String(request.headers.cookie ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1)
  const access = token ? sessions.get(token) : undefined
  if (!access) {
    response.status(401).json({ message: '请从 DYNAMIC 本地登录入口进入' })
    return
  }
  response.json({ account: { id: access.accountId, username: access.username } })
})
server.post(['/api/auth/logout', '/trada/passauth/api/auth/logout'], (_request, response) => {
  response.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.json({ ok: true })
})
server.use(createApp({
  pool,
  useMemorySession: true,
  runtimeEnvironment: 'development',
  platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  feishuBitableRuntime: {
    mode: 'mock', appId: '', appSecret: '', openApiBaseUrl: 'http://127.0.0.1', client: createMockFeishuBitableClient(),
  },
  verifyPlatformAccess: async ({ sessionToken }) => {
    const access = sessions.get(sessionToken)
    if (!access) throw new HttpError(401, '请从 DYNAMIC 本地登录入口进入')
    return { ...access, moduleKey: 'stoka' }
  },
}))
const listener = server.listen(apiPort, '127.0.0.1', (error?: Error) => {
  if (error) { console.error(error); void pool.end().finally(() => process.exit(1)); return }
  console.log(`DYNAMIC 动态库存 API: http://127.0.0.1:${apiPort}/api/health`)
  console.log(`启动前端：STOKA_DEV_SERVER_URL=http://127.0.0.1:${apiPort} PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:${apiPort} VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port ${webPort} --strictPort`)
  console.log(`管理员：http://127.0.0.1:${webPort}/api/dynamic-inventory-demo/login`)
  console.log(`受限客户查看者：http://127.0.0.1:${webPort}/api/dynamic-inventory-demo/login?role=reader`)
  console.log(`仅库存权限账号（动态库存应被拒绝）：http://127.0.0.1:${webPort}/api/dynamic-inventory-demo/login?role=inventory-only`)
  console.log(`记录均以 ${prefix} 开头：一个 SKU 三仓，华南库存资料缺失；华东在周中断货，并在当前周快照的周日 ${fixture.sundayArrival} 到货后恢复。Ctrl+C 关闭 API 即精确清理全部内存数据。`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => listener.close(() => { void pool.end().finally(() => process.exit(0)) }))
}
