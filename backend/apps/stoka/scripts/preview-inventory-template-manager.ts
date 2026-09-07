// Isolated local acceptance fixture for the inventory import-template manager.
// It creates synthetic records in pg-mem only and never opens a business database.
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

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('库存导入模板验收 fixture 只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('库存导入模板验收 fixture 只使用临时内存数据库；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const apiPort = 3238
const webPort = 5238
const args = new Set(process.argv.slice(2))
const cookieName = 'stoka_inventory_template_demo'

type DisposablePool = Queryable & TransactionCapable & { end: () => Promise<void> }

function emptyResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}

function createDisposablePool(): DisposablePool {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
    implementation: (value: Date) => value.toISOString().slice(0, 10),
  })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()
  // pg-mem does not roll back BEGIN/ROLLBACK by itself. Serialize access and
  // restore a database snapshot so fixture writes follow Stoka's transaction contract.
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
            if (snapshot) throw new Error('TPL-DEMO transaction already active')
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
  return pool
}

async function seed(pool: DisposablePool) {
  const passwordHash = randomBytes(32).toString('hex')
  await pool.query(`insert into parameters (key, value_json, label, category) values
    ('demand_consumption_lookback_days', '30'::jsonb, '消耗速率回看天数', 'inventory')`)
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('TPL-DEMO-ADMIN', 'TPL-DEMO-AUTH-ADMIN', 'template-demo-admin', '模板管理示例管理员', 'admin', $1),
    ('TPL-DEMO-READONLY', 'TPL-DEMO-AUTH-READONLY', 'template-demo-readonly', '库存只读示例用户', 'dashboard_viewer', $1)`, [passwordHash])
  // dashboard_viewer has no inventory access by default. This account can read inventory,
  // but deliberately cannot manage template rules or start an import.
  await pool.query(`insert into user_permission_overrides (id, user_id, permission_key, effect) values
    ('TPL-DEMO-READ-INVENTORY', 'TPL-DEMO-READONLY', 'entry.inventory.read', 'allow')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
    ('TPL-DEMO-SKU-OLIVE', 'TPL-OLIVE', '示例橄榄油', '示例食用油', '5L×4', '箱', 4, 'L', 20, 50, 'active'),
    ('TPL-DEMO-SKU-SESAME', 'TPL-SESAME', '示例芝麻油', '示例食用油', '5L×4', '箱', 4, 'L', 20, 50, 'active')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('TPL-DEMO-WH-SH', 'TPL-SH', '示例上海仓', '上海港', '华东', '港口大仓', 'active'),
    ('TPL-DEMO-WH-SZ', 'TPL-SZ', '示例深圳仓', '深圳港', '华南', '港口大仓', 'active')`)
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status) values
    ('TPL-DEMO-INV-SH', 'TPL-DEMO-WH-SH', 'TPL-DEMO-SKU-OLIVE', 120, 120, 0, 0, 0, '2026-09-07', 'TPL-DEMO fixture', 'normal'),
    ('TPL-DEMO-INV-SZ', 'TPL-DEMO-WH-SZ', 'TPL-DEMO-SKU-SESAME', 80, 80, 0, 0, 0, '2026-09-07', 'TPL-DEMO fixture', 'normal')`)
  await pool.query(`insert into inventory_import_templates
    (id, name, is_default, total_row_policy, sheet_product_mappings, ignored_sheet_names, warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings, created_by) values
    ('TPL-DEMO-STANDARD', 'TPL-DEMO 标准库存与在途模板', true, 'ignore', $1::jsonb, $2::jsonb, 'B', 'C', 3, 'ton', $3::jsonb, 'TPL-DEMO-ADMIN'),
    ('TPL-DEMO-HISTORICAL', 'TPL-DEMO 历史自定义列模板（兼容性展示）', false, 'include', $4::jsonb, '[]'::jsonb, 'D', 'F', 5, 'kilogram', $5::jsonb, 'TPL-DEMO-ADMIN')`, [
    JSON.stringify({ '橄榄油库存': 'TPL-DEMO-SKU-OLIVE', '芝麻油库存': 'TPL-DEMO-SKU-SESAME' }),
    JSON.stringify(['说明页']),
    JSON.stringify({ 'SHANGHAI': 'TPL-DEMO-WH-SH', 'SHENZHEN': 'TPL-DEMO-WH-SZ', 'NINGBO（待映射）': null }),
    JSON.stringify({ '历史库存': 'TPL-DEMO-SKU-OLIVE' }),
    JSON.stringify({ '上海旧仓': 'TPL-DEMO-WH-SH', '深圳旧仓': 'TPL-DEMO-WH-SZ' }),
  ])
}

async function writeWorkbook() {
  const directory = await mkdtemp(join(tmpdir(), 'stoka-inventory-template-manager-'))
  const path = join(directory, 'TPL-DEMO-库存与在途-待映射宁波仓.xlsx')
  const workbook = new ExcelJS.Workbook()
  const olive = workbook.addWorksheet('橄榄油库存')
  olive.getRow(2).values = ['', '仓库', '库存（吨）']
  olive.getRow(3).values = ['', 'SHANGHAI', 120]
  olive.getRow(4).values = ['', 'NINGBO（待映射）', 18]
  olive.getRow(5).values = ['', '合计', 138]
  const sesame = workbook.addWorksheet('芝麻油库存')
  sesame.getRow(2).values = ['', '仓库', '库存（吨）']
  sesame.getRow(3).values = ['', 'SHENZHEN', 80]
  const notes = workbook.addWorksheet('说明页')
  notes.getCell('A1').value = '此工作表应在模板中选择“忽略”。'
  await workbook.xlsx.writeFile(path)
  return { directory, path }
}

function cookieToken(request: express.Request) {
  const item = String(request.headers.cookie ?? '').split(';').map((value) => value.trim())
    .find((value) => value.startsWith(`${cookieName}=`))
  return item?.slice(cookieName.length + 1) ?? ''
}

const pool = createDisposablePool()
await seed(pool)
const workbook = await writeWorkbook()
const adminToken = randomBytes(32).toString('hex')
const readonlyToken = randomBytes(32).toString('hex')
const sessions = new Map([
  [adminToken, { accountId: 'TPL-DEMO-AUTH-ADMIN', username: 'template-demo-admin', isPlatformAdmin: true }],
  [readonlyToken, { accountId: 'TPL-DEMO-AUTH-READONLY', username: 'template-demo-readonly', isPlatformAdmin: false }],
])
const server = express()
function issueLogin(token: string) {
  return (_request: express.Request, response: express.Response) => {
    response.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/' })
    response.redirect('/?view=inventory')
  }
}
server.get('/api/inventory-template-demo/login', issueLogin(adminToken))
server.get('/api/inventory-template-demo/login/readonly', issueLogin(readonlyToken))
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const access = sessions.get(cookieToken(request))
  if (!access) { response.status(401).json({ message: '请从库存模板本地登录入口进入' }); return }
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
  verifyPlatformAccess: async ({ sessionToken }) => {
    const access = sessions.get(sessionToken)
    if (!access) throw new HttpError(401, '请从库存模板本地登录入口进入')
    return { ...access, moduleKey: 'stoka' }
  },
}))

async function verifyFixture() {
  const adminCookie = `${cookieName}=${adminToken}`
  const readonlyCookie = `${cookieName}=${readonlyToken}`
  const templates = await request(server).get('/api/inventory-import-templates').set('Cookie', adminCookie)
  assert.equal(templates.status, 200)
  assert.equal(templates.body.rows.length, 2)
  assert.deepEqual(templates.body.rows.map((row: { id: string }) => row.id), ['TPL-DEMO-STANDARD', 'TPL-DEMO-HISTORICAL'])
  assert.deepEqual(templates.body.rows[0].ignoredSheetNames, ['说明页'])
  assert.equal(templates.body.rows[0].warehouseMappings['NINGBO（待映射）'], null)
  const readonlyInventory = await request(server).get('/api/inventories').set('Cookie', readonlyCookie)
  assert.equal(readonlyInventory.status, 200)
  const readonlyTemplates = await request(server).get('/api/inventory-import-templates').set('Cookie', readonlyCookie)
  assert.equal(readonlyTemplates.status, 403)
  const readonlyCreate = await request(server).post('/api/inventory-import-templates').set('Cookie', readonlyCookie).send({
    name: 'TPL-DEMO 只读用户不得创建', isDefault: false, totalRowPolicy: 'ignore',
    sheetProductMappings: { 橄榄油库存: 'TPL-DEMO-SKU-OLIVE' }, ignoredSheetNames: [],
    warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton',
    warehouseMappings: { SHANGHAI: 'TPL-DEMO-WH-SH' },
  })
  assert.equal(readonlyCreate.status, 403)
  const copied = await request(server).post('/api/inventory-import-templates').set('Cookie', adminCookie).send({
    name: 'TPL-DEMO 标准模板副本（验收）', isDefault: false, totalRowPolicy: 'ignore',
    sheetProductMappings: { 橄榄油库存: 'TPL-DEMO-SKU-OLIVE', 芝麻油库存: 'TPL-DEMO-SKU-SESAME' },
    ignoredSheetNames: ['说明页'], warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3,
    quantityUnit: 'ton', warehouseMappings: { SHANGHAI: 'TPL-DEMO-WH-SH', SHENZHEN: 'TPL-DEMO-WH-SZ', 'NINGBO（待映射）': null },
  })
  assert.equal(copied.status, 201)
  const afterCopy = await request(server).get('/api/inventory-import-templates').set('Cookie', adminCookie)
  assert.equal(afterCopy.body.rows.length, 3)
  const original = afterCopy.body.rows.find((row: { id: string }) => row.id === 'TPL-DEMO-STANDARD')
  assert.deepEqual(original?.warehouseMappings, { SHANGHAI: 'TPL-DEMO-WH-SH', SHENZHEN: 'TPL-DEMO-WH-SZ', 'NINGBO（待映射）': null })
  assert.equal(original?.isDefault, true)
  const transitTemplates = await request(server).get('/api/inventory-transit/import/templates').set('Cookie', adminCookie)
  assert.equal(transitTemplates.status, 200)
  const workbookFile = await new ExcelJS.Workbook().xlsx.readFile(workbook.path)
  assert.deepEqual(workbookFile.worksheets.map((sheet) => sheet.name), ['橄榄油库存', '芝麻油库存', '说明页'])
  assert.equal(workbookFile.getWorksheet('橄榄油库存')?.getCell('B4').text, 'NINGBO（待映射）')
  console.log('TPL-DEMO fixture verified: admin can read two immutable templates and save a separate copy without changing the original; inventory-readonly can read inventory but receives 403 for template management. Supertest may create temporary listeners; no business database was used.')
}

async function cleanup() {
  await pool.end()
  await rm(workbook.directory, { recursive: true, force: true })
}

if (args.has('--verify-fixture')) {
  try { await verifyFixture() } finally { await cleanup() }
  process.exit(0)
}

const listener = server.listen(apiPort, '127.0.0.1')
listener.once('listening', () => {
  const address = listener.address()
  if (!address || typeof address === 'string') {
    void cleanup().finally(() => process.exit(1))
    return
  }
  const apiAddress = `http://${address.address}:${address.port}`
  console.log(`TPL-DEMO 库存模板管理 API: ${apiAddress}/api/health`)
  console.log(`启动前端：STOKA_DEV_SERVER_URL=${apiAddress} PASSAUTH_DEV_SERVER_URL=${apiAddress} npm --workspace ./frontend/apps/stoka run dev -- --port ${webPort} --strictPort`)
  console.log(`管理员入口：http://127.0.0.1:${webPort}/api/inventory-template-demo/login`)
  console.log(`库存只读入口：http://127.0.0.1:${webPort}/api/inventory-template-demo/login/readonly`)
  console.log(`样例 XLSX：${workbook.path}（标准 B/C、第 3 行、吨、忽略合计行；含待映射源仓库 NINGBO（待映射）与已忽略的说明页）。Ctrl+C 会清理临时文件与内存数据。`)
})
listener.once('error', (error) => {
  console.error(`TPL-DEMO API 启动失败：${error.message}`)
  void cleanup().finally(() => process.exit(1))
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void cleanup().finally(() => process.exit(0)) })
})
