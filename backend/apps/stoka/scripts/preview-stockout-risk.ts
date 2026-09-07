// Disposable local acceptance fixture for the stockout-risk corrections.
// It only creates an in-memory pg-mem database and never opens a configured database.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import type { QueryResult, QueryResultRow } from 'pg'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { runCalculation } from '../server/modules/calculation/calculationService.js'
import { getFullMatrix } from '../server/modules/inspection/inspectionService.js'
import { addDays, endOfIsoWeek, getIsoWeek, startOfIsoWeek, today } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('断货风险演示只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('断货风险演示只使用临时内存数据库；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const args = new Set(process.argv.slice(2))
const apiPort = Number(process.env.STOKA_STOCKOUT_RISK_DEMO_API_PORT ?? 3232)
const webPort = Number(process.env.STOKA_STOCKOUT_RISK_DEMO_WEB_PORT ?? 5232)
if (![apiPort, webPort].every((port) => Number.isInteger(port) && port > 1023 && port <= 65535)) {
  throw new Error('STOKA_STOCKOUT_RISK_DEMO ports must be integers between 1024 and 65535')
}

type DisposablePool = Queryable & TransactionCapable & { end: () => Promise<void> }

function emptyResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}

// pg-mem does not implement rollback. Snapshot restoration makes this fixture
// transactional without persisting facts outside this process.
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
        try { if (rollback) snapshot?.restore() } finally { snapshot = undefined; unlock?.(); unlock = undefined }
      }
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const sql = text.trim().toLowerCase()
          if (/^begin\b/.test(sql)) {
            if (snapshot) throw new Error('STOCKOUT-RISK-DEMO transaction already active')
            unlock = await acquire()
            try { snapshot = db.backup() } catch (error) { finish(false); throw error }
            return emptyResult<T>()
          }
          if (sql === 'commit' || sql === 'rollback') { finish(sql === 'rollback'); return emptyResult<T>() }
          return snapshot ? adapterPool.query(text, values) : pool.query<T>(text, values)
        },
        release: () => { finish(true) },
      }
    },
    end: async () => { await queue; await adapterPool.end() },
  }
  return { pool }
}

const observationDate = today()
const weekStart = startOfIsoWeek(observationDate)
const weekEnd = endOfIsoWeek(observationDate)
const priorWeekEnd = addDays(weekStart, -1)
const priorBalanceDate = addDays(weekStart, -8)
const midWeek = addDays(weekStart, 1)
const { isoYear, isoWeek } = getIsoWeek(weekEnd)

async function seed(pool: DisposablePool) {
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('RISK-DEMO-ADMIN', 'RISK-DEMO-AUTH-ADMIN', 'risk-demo-admin', '断货风险示例管理员', 'admin', $1),
    ('RISK-DEMO-READER', 'RISK-DEMO-AUTH-READER', 'risk-demo-reader', '断货风险示例只读用户', 'dashboard_viewer', $2)`,
  [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')])
  await pool.query(`insert into customers (id, customer_code, customer_name) values
    ('RISK-DEMO-CUSTOMER', 'RISK-DEMO-C', 'RISK-DEMO 订单客户'),
    ('RISK-DEMO-PLAN-CUSTOMER', 'RISK-DEMO-P', 'RISK-DEMO 计划客户')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('RISK-DEMO-SH', 'RISK-DEMO-SH', 'RISK-DEMO 上海仓', '上海', '华东', '港口大仓', 'active')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
    ('RISK-DEMO-TU', 'RISK-DEMO-TU', 'RISK-DEMO 土维艺', 'RISK-DEMO 油脂', '1kg/箱', '箱', 1, 'kg', 1, 1000, 'active'),
    ('RISK-DEMO-ZI', 'RISK-DEMO-ZI', 'RISK-DEMO 紫维艺', 'RISK-DEMO 油脂', '1kg/箱', '箱', 1, 'kg', 1, 1000, 'active'),
    ('RISK-DEMO-PRIMARY', 'RISK-DEMO-PRIMARY', 'RISK-DEMO 主 SKU', 'RISK-DEMO 油脂', '1kg/箱', '箱', 1, 'kg', 1, 1000, 'active'),
    ('RISK-DEMO-MID', 'RISK-DEMO-MID', 'RISK-DEMO 周中断货 SKU', 'RISK-DEMO 另一系列', '1kg/箱', '箱', 1, 'kg', 1, 1000, 'active')`)
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
    ('RISK-DEMO-BIND-TU', 'RISK-DEMO-TU', 'RISK-DEMO-CUSTOMER'),
    ('RISK-DEMO-BIND-ZI', 'RISK-DEMO-ZI', 'RISK-DEMO-CUSTOMER'),
    ('RISK-DEMO-BIND-PRIMARY', 'RISK-DEMO-PRIMARY', 'RISK-DEMO-CUSTOMER'),
    ('RISK-DEMO-BIND-MID', 'RISK-DEMO-MID', 'RISK-DEMO-CUSTOMER'),
    ('RISK-DEMO-BIND-TU-PLAN', 'RISK-DEMO-TU', 'RISK-DEMO-PLAN-CUSTOMER')`)
  // This relation is intentionally present as reference data only. The current
  // calculation must not allocate the purple SKU to the primary brown SKU.
  await pool.query(`insert into product_customer_substitutions
    (id, customer_id, product_id, substitute_product_id, substitution_priority)
    values ('RISK-DEMO-SUBSTITUTION', 'RISK-DEMO-CUSTOMER', 'RISK-DEMO-TU', 'RISK-DEMO-ZI', 1),
           ('RISK-DEMO-PRIMARY-SUBSTITUTION', 'RISK-DEMO-CUSTOMER', 'RISK-DEMO-PRIMARY', 'RISK-DEMO-ZI', 1)`)
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status) values
    ('RISK-DEMO-INV-TU', 'RISK-DEMO-SH', 'RISK-DEMO-TU', 1855, 1855, 0, 0, 0, $1, 'RISK-DEMO 充足库存基线', 'normal'),
    ('RISK-DEMO-INV-ZI', 'RISK-DEMO-SH', 'RISK-DEMO-ZI', 500, 500, 0, 0, 0, $2, 'RISK-DEMO 备选 SKU 库存', 'normal'),
    ('RISK-DEMO-INV-PRIMARY', 'RISK-DEMO-SH', 'RISK-DEMO-PRIMARY', 50, 50, 0, 0, 0, $2, 'RISK-DEMO 主 SKU 库存', 'normal'),
    ('RISK-DEMO-INV-MID', 'RISK-DEMO-SH', 'RISK-DEMO-MID', 20, 20, 0, 0, 0, $2, 'RISK-DEMO 周中断货库存', 'normal')`, [priorBalanceDate, weekStart])
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id, remark) values
    ('RISK-DEMO-TU-HISTORY', 'RISK-DEMO-CUSTOMER', 'RISK-DEMO-SH', 'RISK-DEMO-TU', $1, 150, 150000, 'posted', 'feishu_bitable', 'RISK-DEMO-HISTORY', '查询期初前已发生 150 吨'),
    ('RISK-DEMO-TU-ORDER', 'RISK-DEMO-CUSTOMER', 'RISK-DEMO-SH', 'RISK-DEMO-TU', $2, 210, 210000, 'posted', 'feishu_bitable', 'RISK-DEMO-ORDER', '本周订单 210 吨'),
    ('RISK-DEMO-ZI-ORDER', 'RISK-DEMO-CUSTOMER', 'RISK-DEMO-SH', 'RISK-DEMO-ZI', $2, 100, 100000, 'posted', 'feishu_bitable', 'RISK-DEMO-ZI-ORDER', '紫维艺自身需求 100 吨'),
    ('RISK-DEMO-PRIMARY-ORDER', 'RISK-DEMO-CUSTOMER', 'RISK-DEMO-SH', 'RISK-DEMO-PRIMARY', $2, 100, 100000, 'posted', 'feishu_bitable', 'RISK-DEMO-PRIMARY-ORDER', '主 SKU 需求 100 吨'),
    ('RISK-DEMO-MID-ORDER', 'RISK-DEMO-CUSTOMER', 'RISK-DEMO-SH', 'RISK-DEMO-MID', $2, 30, 30000, 'posted', 'feishu_bitable', 'RISK-DEMO-MID-ORDER', '周中出库早于周日到货')`, [priorWeekEnd, midWeek])
  await pool.query(`insert into customer_plans
    (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status)
    values ('RISK-DEMO-TU-PLAN', 'RISK-DEMO-PLAN-CUSTOMER', 'RISK-DEMO-TU', $1, $2, 52.960, 52960, 100, 100, 52.960, 0, 'manual', 'active')`, [weekStart, weekEnd])
  await pool.query(`insert into customer_plan_splits
    (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty, buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
    values ('RISK-DEMO-TU-SPLIT', 'RISK-DEMO-TU-PLAN', 'RISK-DEMO-PLAN-CUSTOMER', 'RISK-DEMO-SH', 'RISK-DEMO-TU', 52.960, 52960, 52.960, 52960, 0)`)
  await pool.query(`insert into inventory_import_templates
    (id, name, is_default, total_row_policy, sheet_product_mappings, warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings)
    values ('RISK-DEMO-TEMPLATE', 'RISK-DEMO 临时模板', true, 'ignore', '{}'::jsonb, 'B', 'C', 3, 'ton', '{}'::jsonb)`)
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
    values ('RISK-DEMO-TRANSIT', $1, $2, 'RISK-DEMO-TEMPLATE', 'RISK-DEMO 在途快照', '{}'::jsonb, 'risk-demo-ephemeral', true, 'RISK-DEMO-ADMIN')`, [weekStart, isoYear])
  await pool.query(`insert into shipment_schedule_lines
    (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, sheet_name, row_number, column_name)
    values ('RISK-DEMO-MID-INBOUND', 'RISK-DEMO-TRANSIT', 'RISK-DEMO-MID', 'RISK-DEMO-SH', 30, $1, $2, $3, 'RISK-DEMO', 3, 'D')`, [isoYear, isoWeek, weekEnd])
}

function rowFor(matrix: Awaited<ReturnType<typeof getFullMatrix>>, productId: string) {
  const row = matrix.rows.find((candidate) => candidate.productId === productId && candidate.warehouseId === 'RISK-DEMO-SH')
  assert.ok(row, `matrix row missing for ${productId}`)
  return row
}

async function verifyFixture(server: express.Express, pool: DisposablePool, adminCookie: string, readonlyCookie: string) {
  const calculated = await runCalculation(pool, { actorId: 'RISK-DEMO-ADMIN', trigger: 'manual', today: observationDate })
  assert.ok(calculated.calculationRunId)
  const overstock = await pool.query<{ alert_type: string; affected_date: string | null; risk_level: string }>(
    `select alert_type, affected_date, risk_level from alerts
     where product_id = 'RISK-DEMO-TU' and plan_model = 'iso_week_linear' and alert_type = 'overstock'`,
  )
  assert.deepEqual(overstock.rows, [{ alert_type: 'overstock', affected_date: null, risk_level: 'P2' }])

  const query = { from: weekStart, to: weekEnd, grain: 'week' as const, today: observationDate, planModel: 'iso_week_linear' as const }
  const matrix = await getFullMatrix(pool, query)
  const shifted = await getFullMatrix(pool, { ...query, from: midWeek })
  const brown = rowFor(matrix, 'RISK-DEMO-TU')
  const brownCell = brown.cells[weekStart]
  assert.equal(brownCell.openingBalanceQtyTon, '1705.000')
  assert.equal(brownCell.customerOrderQtyTon, '210.000')
  assert.equal(brownCell.bufferedPlannedQtyTon, '52.960')
  assert.equal(brownCell.projectedBalanceQtyTon, '1442.040')
  assert.equal(brown.hasRisk, false)
  assert.equal(brownCell.status, 'covered')
  assert.equal(matrix.summary.riskComboCount, 2)
  assert.equal((await getFullMatrix(pool, { ...query, riskOnly: true })).rows.some((row) => row.productId === 'RISK-DEMO-TU'), false)
  assert.equal(rowFor(shifted, 'RISK-DEMO-TU').cells[weekStart].status, brownCell.status)

  const purple = rowFor(matrix, 'RISK-DEMO-ZI')
  const primaryShortage = await pool.query<{ shortage_qty_ton: string }>(
    `select shortage_qty_ton from shortages where product_id = 'RISK-DEMO-TU' and plan_model = 'iso_week_linear'`,
  )
  assert.equal(primaryShortage.rows.length, 0, '充足的土维艺不应产生缺口')
  assert.equal(purple.cells[weekStart].projectedBalanceQtyTon, '400.000')
  // A distinct primary SKU with only 50 tons must retain a 50-ton shortage
  // despite the 500-ton substitute SKU and its configured reference relation.
  const independentShortage = await pool.query<{ affected_qty_ton: number }>(
    `select affected_qty_ton from alerts
     where product_id = 'RISK-DEMO-PRIMARY' and plan_model = 'iso_week_linear' and alert_type = 'order_coverage_shortage'`,
  )
  assert.deepEqual(independentShortage.rows, [{ affected_qty_ton: 50 }])
  const independent = matrix
  assert.equal(rowFor(independent, 'RISK-DEMO-ZI').cells[weekStart].projectedBalanceQtyTon, '400.000')

  const mid = rowFor(independent, 'RISK-DEMO-MID').cells[weekStart]
  assert.equal(mid.projectedBalanceQtyTon, '20.000')
  assert.equal(mid.intraPeriodStockoutDate, midWeek)
  assert.equal(mid.status, 'missing')
  assert.equal(independent.summary.earliestStockoutDate, midWeek)
  const health = await request(server).get('/api/health')
  assert.equal(health.status, 200)
  const reader = await request(server).get(`/api/inspection/full-matrix?from=${weekStart}&to=${weekEnd}&grain=week&planModel=iso_week_linear`).set('Cookie', readonlyCookie)
  assert.equal(reader.status, 200)
  assert.equal(reader.body.summary.earliestStockoutDate, midWeek)
  const denied = await request(server).post('/api/calculation/run').set('Cookie', readonlyCookie)
  assert.equal(denied.status, 403)
  const admin = await request(server).get(`/api/inspection/full-matrix?from=${weekStart}&to=${weekEnd}&grain=week&planModel=iso_week_linear`).set('Cookie', adminCookie)
  assert.equal(admin.status, 200)
  console.log(`STOCKOUT-RISK-DEMO verified: ${weekStart}~${weekEnd}. 充足 SKU 的未日期压仓 P2 不影响矩阵颜色或风险筛选；备选 SKU 500 吨不覆盖主 SKU 50 吨缺口；${midWeek} 周中断货即使 ${weekEnd} 到货后期末为正仍显示断货。只读账号可查看矩阵、不能重算。未启动监听。`)
}

const { pool } = createDisposablePool()
await seed(pool)
const adminToken = randomBytes(32).toString('hex')
const readonlyToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_stockout_risk_demo'
const sessions = new Map([
  [adminToken, { accountId: 'RISK-DEMO-AUTH-ADMIN', username: 'risk-demo-admin', isPlatformAdmin: true }],
  [readonlyToken, { accountId: 'RISK-DEMO-AUTH-READER', username: 'risk-demo-reader', isPlatformAdmin: false }],
])
function tokenFrom(request: express.Request) {
  return String(request.headers.cookie ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? ''
}
const inspection = encodeURIComponent(JSON.stringify({ from: weekStart, to: weekEnd, grain: 'week', productIds: ['RISK-DEMO-TU', 'RISK-DEMO-ZI', 'RISK-DEMO-MID'], warehouseIds: ['RISK-DEMO-SH'] }))
const server = express()
function loginRedirect(response: express.Response, token: string) {
  response.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect(`/?view=full_matrix&subview=matrix&sdtInspection=${inspection}`)
}
server.get('/api/stockout-risk-demo/login', (_request, response) => { loginRedirect(response, adminToken) })
server.get('/api/stockout-risk-demo/readonly', (_request, response) => { loginRedirect(response, readonlyToken) })
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const access = sessions.get(tokenFrom(request))
  if (!access) { response.status(401).json({ message: '请从 STOCKOUT-RISK-DEMO 本地登录入口进入' }); return }
  response.json({ account: { id: access.accountId, username: access.username } })
})
server.post(['/api/auth/logout', '/trada/passauth/api/auth/logout'], (_request, response) => {
  response.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.json({ ok: true })
})
server.use(createApp({
  pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required', platformSessionCookieName: cookieName,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    const access = sessions.get(sessionToken)
    if (!access) throw new HttpError(401, '请从 STOCKOUT-RISK-DEMO 本地登录入口进入')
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
  console.log(`STOCKOUT-RISK-DEMO API: http://127.0.0.1:${apiPort}/api/health`)
  console.log(`启动前端：STOKA_DEV_SERVER_URL=http://127.0.0.1:${apiPort} PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:${apiPort} npm --workspace ./frontend/apps/stoka run dev -- --port ${webPort} --strictPort`)
  console.log(`管理员入口：http://127.0.0.1:${webPort}/api/stockout-risk-demo/login`)
  console.log(`只读入口：http://127.0.0.1:${webPort}/api/stockout-risk-demo/readonly`)
  console.log(`数据：${weekStart}~${weekEnd}；上海仓土维艺 1855→查询期初1705→订单210 + 计划52.96→期末1442.04；紫维艺 500 吨仅满足自身需求；周中 SKU ${midWeek} 先缺货、${weekEnd} 到货恢复。重启或停止脚本即清空。`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
