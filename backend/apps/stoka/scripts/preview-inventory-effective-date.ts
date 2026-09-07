// Isolated local acceptance fixture for inventory effective dates. It never opens a real database.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import ExcelJS from 'exceljs'
import request from 'supertest'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { HttpError } from '../server/shared/errors.js'
import type { QueryResult, QueryResultRow } from 'pg'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { insertInventoryProjectionFixture } from '../tests/fixtures/inventoryProjection.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('库存有效日期验收 fixture 只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('库存有效日期验收 fixture 只使用临时内存数据库；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const args = new Set(process.argv.slice(2))
const apiPort = Number(process.env.STOKA_DATE_DEMO_API_PORT ?? 3227)
const webPort = Number(process.env.STOKA_DATE_DEMO_WEB_PORT ?? 5227)
if (![apiPort, webPort].every((port) => Number.isInteger(port) && port > 1023 && port <= 65535)) {
  throw new Error('DATE-DEMO ports must be integers between 1024 and 65535')
}
const effectiveDate = args.has('--history-gap') ? '2026-08-06' : '2026-09-07'
const importedDate = '2026-09-02'

type DisposablePool = Queryable & TransactionCapable & { end: () => Promise<void> }

function emptyResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}

/** pg-mem does not roll back SQL BEGIN/ROLLBACK. Serialize access and restore a
 * database backup so the disposable fixture preserves Stoka's transaction contract. */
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
            if (snapshot) throw new Error('DATE-DEMO transaction already active')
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

async function seed(pool: DisposablePool) {
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('DATE-DEMO-USER-ADMIN', 'DATE-DEMO-AUTH-ADMIN', 'inventory-date-demo', '库存有效日期示例管理员', 'admin', $1),
    ('DATE-DEMO-USER-READONLY', 'DATE-DEMO-AUTH-READONLY', 'inventory-date-readonly', '库存有效日期只读用户', 'dashboard_viewer', $2)`,
  [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')])
  // The read-only role receives inventory viewing only; it cannot call any write route.
  await pool.query(`insert into user_permission_overrides (id, user_id, permission_key, effect) values
    ('DATE-DEMO-READ-INVENTORY', 'DATE-DEMO-USER-READONLY', 'entry.inventory.read', 'allow')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
    ('DATE-DEMO-SKU', 'DATE-DEMO-SKU', 'DATE-DEMO 库存有效日期产品', 'DATE-DEMO 系列', '16kg/箱', '箱', 16, 'kg', 16, 62.5, 'active'),
    ('DATE-DEMO-MISSING-SKU', 'DATE-DEMO-MISSING-SKU', 'DATE-DEMO 缺失库存占位产品', 'DATE-DEMO 系列', '16kg/箱', '箱', 16, 'kg', 16, 62.5, 'active')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('DATE-DEMO-WH-EAST', 'DATE-DEMO-EAST', 'DATE-DEMO 华东仓', '上海港', '华东', '港口大仓', 'active'),
    ('DATE-DEMO-WH-SOUTH', 'DATE-DEMO-SOUTH', 'DATE-DEMO 华南仓', '深圳港', '华南', '港口大仓', 'active')`)
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status) values
    ('DATE-DEMO-INV-EAST', 'DATE-DEMO-WH-EAST', 'DATE-DEMO-SKU', 100, 100, 0, 0, 0, $1, 'DATE-DEMO 基线盘点', 'normal'),
    ('DATE-DEMO-INV-SOUTH', 'DATE-DEMO-WH-SOUTH', 'DATE-DEMO-SKU', 50, 50, 0, 0, 0, $1, 'DATE-DEMO 基线盘点', 'normal')`, [effectiveDate])
  await pool.query(`insert into inventory_snapshots
    (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, source, operator_id, reason) values
    ('DATE-DEMO-SNAPSHOT-EAST', 'DATE-DEMO-WH-EAST', 'DATE-DEMO-SKU', 100, 0, 0, 0, $1, 'DATE-DEMO 基线盘点', 'DATE-DEMO-USER-ADMIN', '初始有效日期'),
    ('DATE-DEMO-SNAPSHOT-SOUTH', 'DATE-DEMO-WH-SOUTH', 'DATE-DEMO-SKU', 50, 0, 0, 0, $1, 'DATE-DEMO 基线盘点', 'DATE-DEMO-USER-ADMIN', '初始有效日期')`, [effectiveDate])
  if (args.has('--history-gap')) {
    await pool.query(`update inventories set update_time = '2026-08-06T00:37:04.439674Z'
      where id in ('DATE-DEMO-INV-EAST', 'DATE-DEMO-INV-SOUTH')`)
    await pool.query(`update inventory_snapshots set balance_date = '2026-08-01',
      snapshot_at = '2026-08-01T12:00:00Z', on_hand_qty_ton = 30, safety_stock_qty_ton = 1
      where id in ('DATE-DEMO-SNAPSHOT-EAST', 'DATE-DEMO-SNAPSHOT-SOUTH')`)
  }
  await pool.query(`insert into inventory_import_templates
    (id, name, is_default, total_row_policy, sheet_product_mappings, warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings, ignored_sheet_names, created_by) values
    ('DATE-DEMO-TEMPLATE', 'DATE-DEMO 库存与在途导入模板', true, 'ignore', $1::jsonb, 'B', 'C', 3, 'ton', $2::jsonb, '[]'::jsonb, 'DATE-DEMO-USER-ADMIN')`,
  [JSON.stringify({ '库存与在途示例': 'DATE-DEMO-SKU' }), JSON.stringify({ 'DATE-DEMO 华东仓': 'DATE-DEMO-WH-EAST', 'DATE-DEMO 华南仓': 'DATE-DEMO-WH-SOUTH' })])
}

async function writeWorkbook() {
  const directory = await mkdtemp(join(tmpdir(), 'stoka-inventory-effective-date-'))
  const path = join(directory, 'DATE-DEMO-库存与在途-2026-09-02.xlsx')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('库存与在途示例')
  sheet.getCell('A1').value = 'DATE-DEMO：库存数据截至 2026-09-02；D 列为第 38 周在途吨数'
  // The weekly shipment parser accepts a natural-week number in row 2, not a label.
  sheet.getRow(2).values = ['', '仓库', '库存（吨）', 38]
  sheet.getRow(3).values = ['', 'DATE-DEMO 华东仓', 100, 20]
  sheet.getRow(4).values = ['', 'DATE-DEMO 华南仓', 50, 10]
  await workbook.xlsx.writeFile(path)
  return { directory, path }
}

function scalar(value: unknown) { return String(value ?? '').replaceAll(/[()]/g, '') }

async function verifyFixture(
  server: express.Express,
  pool: DisposablePool,
  adminCookie: string,
  readonlyCookie: string,
  workbookPath: string,
) {
  const templates = await request(server).get('/api/inventory-transit/import/templates').set('Cookie', adminCookie)
  assert.equal(templates.status, 200)
  assert.equal(templates.body.rows[0]?.id, 'DATE-DEMO-TEMPLATE')
  const readonlyList = await request(server).get('/api/inventories').set('Cookie', readonlyCookie)
  assert.equal(readonlyList.status, 200)
  const inventoryList = await request(server).get('/api/inventories').set('Cookie', adminCookie)
  assert.equal(inventoryList.status, 200)
  const expectedRows = inventoryList.body.rows
    .filter((row: { id?: string }) => row.id === 'DATE-DEMO-INV-EAST' || row.id === 'DATE-DEMO-INV-SOUTH')
    .map((row: { id: string; update_time: string; balance_date: string | null }) => ({
      id: row.id,
      updateTime: row.update_time,
      balanceDate: row.balance_date,
    }))
  assert.equal(expectedRows.length, 2)
  const rejected = await request(server).post('/api/inventories/bulk-effective-date').set('Cookie', readonlyCookie)
    .send({ ids: ['DATE-DEMO-INV-EAST'], expectedRows: [expectedRows[0]], balanceDate: importedDate, reason: 'DATE-DEMO 只读拒绝验证' })
  assert.equal(rejected.status, 403)
  const updated = await request(server).post('/api/inventories/bulk-effective-date').set('Cookie', adminCookie)
    .send({ ids: ['DATE-DEMO-INV-EAST', 'DATE-DEMO-INV-SOUTH'], expectedRows, balanceDate: importedDate, reason: 'DATE-DEMO 将历史库存改为报表实际有效日' })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.updatedCount, 2)
  const dates = await pool.query(`select id, to_char(balance_date, 'YYYY-MM-DD') as balance_date from inventories where id like 'DATE-DEMO-INV-%' order by id`)
  assert.deepEqual(dates.rows, [
    { id: 'DATE-DEMO-INV-EAST', balance_date: importedDate },
    { id: 'DATE-DEMO-INV-SOUTH', balance_date: importedDate },
  ])
  const preview = await request(server).post('/api/inventory-transit/import/preview').set('Cookie', adminCookie)
    .field('templateId', 'DATE-DEMO-TEMPLATE').field('snapshotDate', importedDate).field('scheduleYear', '2026')
    .attach('file', workbookPath)
  assert.equal(preview.status, 200)
  assert.equal(preview.body.errors.length, 0)
  assert.equal(preview.body.snapshotDate, importedDate)
  assert.equal(preview.body.summary.totalInventoryTon, '150.000')
  assert.equal(preview.body.summary.totalTransitTon, '30.000')
  assert.equal(typeof preview.body.confirmationToken, 'string')
  const confirmed = await request(server).post('/api/inventory-transit/import/confirm').set('Cookie', adminCookie)
    .set('X-Import-Preview-Token', preview.body.confirmationToken)
    .field('templateId', 'DATE-DEMO-TEMPLATE').field('snapshotDate', importedDate).field('scheduleYear', '2026')
    .attach('file', workbookPath)
  assert.equal(confirmed.status, 200)
  assert.equal(confirmed.body.inventory.rows.length, 2)
  assert.equal(confirmed.body.transit.importedRows, 2)
  const importedInventory = await pool.query(`select id, on_hand_qty_ton, to_char(balance_date, 'YYYY-MM-DD') as balance_date
    from inventories where id like 'DATE-DEMO-INV-%' order by id`)
  assert.deepEqual(importedInventory.rows, [
    { id: 'DATE-DEMO-INV-EAST', on_hand_qty_ton: 100, balance_date: importedDate },
    { id: 'DATE-DEMO-INV-SOUTH', on_hand_qty_ton: 50, balance_date: importedDate },
  ])
  const transit = await pool.query(`select quantity_ton from shipment_schedule_lines order by target_warehouse_id`)
  assert.deepEqual(transit.rows, [{ quantity_ton: 20 }, { quantity_ton: 10 }])
  const before = scalar((await pool.query(`select count(*)::text as count from inventory_snapshots where id like 'DATE-DEMO%'`)).rows[0]?.count)
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query(`insert into inventory_snapshots (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, source, reason)
      values ('DATE-DEMO-ROLLBACK', 'DATE-DEMO-WH-EAST', 'DATE-DEMO-SKU', 1, 0, 0, 0, $1, 'DATE-DEMO', 'rollback verification')`, [effectiveDate])
    await client.query('rollback')
  } finally { client.release() }
  const after = scalar((await pool.query(`select count(*)::text as count from inventory_snapshots where id like 'DATE-DEMO%'`)).rows[0]?.count)
  assert.equal(after, before)
  console.log('DATE-DEMO fixture verified: template is readable; the real createApp bulk-effective-date API and the 2026-09-02 inventory-transit preview/confirm accepted 100/50-ton stock and 20/10-ton week-38 transit; the inventory-only read account was rejected; the pg-mem backup/restore transaction wrapper rolled back a write. Temporary test listeners were closed.')
}

const { pool } = createDisposablePool()
if (args.has('--projection')) {
  await insertInventoryProjectionFixture(pool)
  await pool.query(`update inventory_import_templates set is_default = false where id = 'PROJECTION-TEMPLATE'`)
}
await seed(pool)
if (args.has('--projection')) {
  await pool.query(`insert into user_preferences (user_id, default_plan_model)
    values ('DATE-DEMO-USER-ADMIN', 'daily_linear')`)
}
const { directory, path: workbookPath } = await writeWorkbook()
const adminToken = randomBytes(32).toString('hex')
const readonlyToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_inventory_effective_date_demo'
const sessions = new Map([
  [adminToken, { accountId: 'DATE-DEMO-AUTH-ADMIN', username: 'inventory-date-demo', isPlatformAdmin: true }],
  [readonlyToken, { accountId: 'DATE-DEMO-AUTH-READONLY', username: 'inventory-date-readonly', isPlatformAdmin: false }],
])
function tokenFrom(request: express.Request) {
  const entry = String(request.headers.cookie ?? '').split(';').map((value) => value.trim()).find((value) => value.startsWith(`${cookieName}=`))
  return entry?.slice(cookieName.length + 1) ?? ''
}
const server = express()
server.get('/api/inventory-date-demo/login', (_request, response) => {
  response.cookie(cookieName, adminToken, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=inventory')
})
server.get('/api/inventory-date-demo/readonly', (_request, response) => {
  response.cookie(cookieName, readonlyToken, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=inventory')
})
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const access = sessions.get(tokenFrom(request))
  if (!access) { response.status(401).json({ message: '请从 DATE-DEMO 本地登录入口进入' }); return }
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
    if (!access) throw new HttpError(401, '请从 DATE-DEMO 本地登录入口进入')
    return { ...access, moduleKey: 'stoka' }
  },
}))

const adminCookie = `${cookieName}=${adminToken}`
const readonlyCookie = `${cookieName}=${readonlyToken}`
if (args.has('--verify-fixture')) {
  try { await verifyFixture(server, pool, adminCookie, readonlyCookie, workbookPath) } finally {
    await pool.end()
    await rm(directory, { recursive: true, force: true })
  }
  process.exit(0)
}

const listener = server.listen(apiPort, '127.0.0.1', () => {
  console.log(`DATE-DEMO 库存有效日期 API: http://127.0.0.1:${apiPort}/api/health`)
  console.log(`启动前端：STOKA_DEV_SERVER_URL=http://127.0.0.1:${apiPort} PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:${apiPort} VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port ${webPort} --strictPort`)
  console.log(`管理员入口：http://127.0.0.1:${webPort}/api/inventory-date-demo/login`)
  console.log(`库存只读入口：http://127.0.0.1:${webPort}/api/inventory-date-demo/readonly`)
  console.log(`数据：两条 DATE-DEMO 库存记录（华东 100 吨、华南 50 吨）当前有效日期为 ${effectiveDate}；DATE-DEMO-MISSING-SKU 没有库存事实，用于检查缺失占位。上传示例：${workbookPath}，其 C 列库存、D 列第 38 周在途，上传时设库存有效日期为 ${importedDate}。`)
  if (args.has('--history-gap')) console.log('历史缺口示例：两条当前库存为 8 月 6 日，历史快照停在 8 月 1 日且数量不同。批量改为 9 月 1 日后，应保留 100/50 吨当前数量及原有历史；重启恢复示例。')
  if (args.has('--projection')) console.log('PROJECTION-SKU：日模型下，华东仓 9 月 1 日日终 100 吨，9 月 7 日期初 80 吨、期末 70 吨。先验收预测，再进行上传（上传会替换当前在途快照）；重启恢复全部示例。')
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(async () => { await rm(directory, { recursive: true, force: true }); process.exit(0) }) })
})
