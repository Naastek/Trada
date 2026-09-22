// Local-only Feishu Sheets inventory acceptance fixture. It never calls Feishu or a business database.
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import bcrypt from 'bcrypt'
import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { addDays, getIsoWeek, today } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import {
  createMockFeishuBitableClient,
  MOCK_BITABLE_APP_TOKEN,
  MOCK_ORDER_TABLE_ID,
  MOCK_PLAN_TABLE_ID,
} from '../server/modules/feishuBitable/feishuBitableMockFixture.js'
import {
  DEFAULT_ORDER_FIELD_MAPPING,
  DEFAULT_PLAN_FIELD_MAPPING,
  type BitableFieldMapping,
} from '../server/modules/feishuBitable/feishuBitableContract.js'
import type { FeishuSheetsWorkbook } from '../server/modules/feishuSheets/feishuSheetsClient.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('飞书电子表格库存演示只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('飞书电子表格库存演示只使用临时 pg-mem；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const apiPort = Number(process.env.STOKA_FEISHU_SOURCE_DEMO_API_PORT ?? 3168)
const webPort = Number(process.env.STOKA_FEISHU_SOURCE_DEMO_WEB_PORT ?? 3169)
const cookieName = 'stoka_feishu_inventory_sheets_demo'
const demoPassword = 'FeishuInventoryDemoOnly-3168'
const fixtureAppId = 'cli_feishu_inventory_demo'
const fixtureAppSecret = 'local-fixture-secret-not-production'
const bitableCustomerId = 'FI-DEMO-CUST-BITABLE'
const bitableProductId = 'FI-DEMO-SKU-BITABLE'
const bitableWarehouseId = 'FI-DEMO-WH-BITABLE'
const verifyBitable = process.argv.includes('--verify-bitable') || process.argv.includes('--verify-source-retirement')
if (![apiPort, webPort].every((port) => Number.isInteger(port) && port > 1024 && port < 65536)) throw new Error('本地示例端口必须是1025–65535整数')

type DisposablePool = Queryable & TransactionCapable & { end: () => Promise<void> }

async function assertPortAvailable(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer()
    probe.once('error', (error: NodeJS.ErrnoException) => {
      reject(new Error(error.code === 'EADDRINUSE'
        ? `端口 ${port} 已被占用；本演示不会接管现有服务`
        : `无法检查演示端口 ${port}: ${error.message}`))
    })
    probe.listen(port, '127.0.0.1', () => probe.close((error) => error ? reject(error) : resolve()))
  })
}

function createDisposablePool(): DisposablePool {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
    implementation: (date: Date) => date.toISOString().slice(0, 10),
  })
  db.public.none(schemaSql)
  // pg-mem misplans partial IS NOT NULL indexes combined with source filters.
  // Only this disposable adapter omits these non-unique lookup indexes.
  db.public.none('drop index if exists idx_customer_plans_feishu_record_id')
  db.public.none('drop index if exists idx_actual_pickups_feishu_record_id')
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()
  return {
    query: (text, values) => adapterPool.query(text, values),
    connect: async () => adapterPool.connect() as Promise<TransactionClient>,
    end: () => adapterPool.end(),
  }
}

function fixtureWorkbook(): FeishuSheetsWorkbook {
  const inventoryDateYellow = addDays(today(), -2)
  const transitDateYellow = addDays(today(), -1)
  const inventoryDatePurple = addDays(today(), -1)
  const transitDatePurple = today()
  const currentWeek = getIsoWeek(transitDateYellow).isoWeek
  const nextWeek = getIsoWeek(addDays(transitDateYellow, 7)).isoWeek
  const compositeWarehouse = 'SHEKOU\nHUANGPU'
  return {
    spreadsheetToken: 'shtLocalInventoryFixture',
    title: '本地飞书电子表格库存演示',
    sourceUrl: 'https://local-demo.feishu.cn/sheets/shtLocalInventoryFixture',
    revision: 1,
    sheets: [
      {
        sheetId: 'sheet-yellow', title: '黄色油库存', index: 0, hidden: false, rowCount: 6, columnCount: 5,
        values: [
          ['黄色油（本地示例）', '港口仓库', '库存（吨）', '在途', `W${nextWeek}`],
          [null, null, null, currentWeek, nextWeek],
          [null, compositeWarehouse, 100, 0, 24],
          [null, null, null, 24],
          ['库存日期', inventoryDateYellow],
          ['船期更新日期', transitDateYellow],
        ],
      },
      {
        sheetId: 'sheet-purple', title: '紫色油库存', index: 1, hidden: false, rowCount: 6, columnCount: 5,
        values: [
          ['紫色油（本地示例）', '港口仓库', '库存（吨）', '在途', `W${nextWeek}`],
          [null, null, null, currentWeek, nextWeek],
          [null, compositeWarehouse, 0, 8, 16],
          [null, null, null, 24],
          ['库存日期', inventoryDatePurple],
          ['船期更新日期', transitDatePurple],
        ],
      },
    ],
  }
}

function fixtureBitableMapping(): BitableFieldMapping {
  const sharedValueMappings = {
    customerMapping: { '塔斯汀': bitableCustomerId },
    productMapping: { '土维艺起酥油': bitableProductId },
    warehouseMapping: { '上海仓': bitableWarehouseId },
  }
  return {
    plans: { ...DEFAULT_PLAN_FIELD_MAPPING, ...sharedValueMappings },
    orders: { ...DEFAULT_ORDER_FIELD_MAPPING, ...sharedValueMappings },
  }
}

async function seed(pool: DisposablePool, workbook: FeishuSheetsWorkbook): Promise<void> {
  const passwordHash = await bcrypt.hash(demoPassword, 10)
  const yellowOldDate = addDays(today(), -6)
  const purpleOldDate = addDays(today(), -5)
  await pool.query(`insert into parameters (key, value_json, label, category) values
    ('demand_consumption_lookback_days', '30'::jsonb, '消耗速率回看天数', 'inventory')`)
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('FI-DEMO-ADMIN', 'FI-DEMO-AUTH-ADMIN', 'feishu-inventory-demo', '飞书电子表格本地示例管理员', 'admin', $1),
    ('FI-DEMO-INVENTORY', 'FI-DEMO-AUTH-INVENTORY', 'feishu-inventory-only', '飞书电子表格本地示例库存更新员', 'upstream_china', $1)`, [passwordHash])
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
    ('FI-DEMO-SKU-YELLOW', 'FI-YELLOW', '黄色油（本地示例）', '飞书电子表格示例', '20kg/桶', '桶', 1, 'kg', 20, 50, 'active'),
    ('FI-DEMO-SKU-PURPLE', 'FI-PURPLE', '紫色油（本地示例）', '飞书电子表格示例', '20kg/桶', '桶', 1, 'kg', 20, 50, 'active'),
    ($1, 'FI-BITABLE', '土维艺起酥油（多维表格本地示例）', '飞书多维表格示例', '16kg/箱', '箱', 16, 'kg', 16, 62.5, 'active')`, [bitableProductId])
  await pool.query(`insert into customers (id, customer_code, customer_name) values
    ($1, 'FI-BITABLE-CUSTOMER', '飞书多维表格本地示例客户')`, [bitableCustomerId])
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('FI-DEMO-WH-HPSK', 'FI-HPSK', '黄埔蛇口组合示例仓', '华南港', '华南', '港口大仓', 'active'),
    ($1, 'FI-BITABLE-SH', '多维表格上海仓（本地示例）', '上海港', '华东', '港口大仓', 'active')`, [bitableWarehouseId])
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
    ('FI-DEMO-BIND-BITABLE', $1, $2)`, [bitableProductId, bitableCustomerId])
  await pool.query(`insert into customer_plan_split_templates
    (id, customer_id, template_name, season_label, created_by) values
    ('FI-DEMO-SPLIT-BITABLE', $1, '多维表格本地示例 100% 上海仓', '本地验收', 'FI-DEMO-ADMIN')`, [bitableCustomerId])
  await pool.query(`insert into customer_plan_split_template_lines
    (id, template_id, customer_id, warehouse_id, split_ratio_pct) values
    ('FI-DEMO-SPLIT-LINE-BITABLE', 'FI-DEMO-SPLIT-BITABLE', $1, $2, 100)`, [bitableCustomerId, bitableWarehouseId])
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, status) values
    ('FI-DEMO-INV-YELLOW', 'FI-DEMO-WH-HPSK', 'FI-DEMO-SKU-YELLOW', 80, $1, '本地示例旧库存', 'normal'),
    ('FI-DEMO-INV-PURPLE', 'FI-DEMO-WH-HPSK', 'FI-DEMO-SKU-PURPLE', 20, $2, '本地示例旧库存', 'normal')`, [yellowOldDate, purpleOldDate])
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
    values ('FI-DEMO-WH-OLD', 'FI-OLD', '辽宁大连仓（退役验收）', '大连', '测试', '港口大仓', 'active')`)
  await pool.query(`insert into inventories (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source)
    values ('FI-DEMO-LEGACY-DALIAN', 'FI-DEMO-WH-OLD', 'FI-DEMO-SKU-YELLOW', 320, $1, 'demo_10ton_30delivery')`, [yellowOldDate])
  // The same Stoka app credentials are synthetic fixture values. They exist only
  // in pg-mem so the connector's normal development configuration guard runs.
  await pool.query(`insert into feishu_bitable_settings
    (id, app_id, app_secret, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
    values ('default', $1, $2, $3, $4, $5, $6::jsonb)`, [
    fixtureAppId,
    fixtureAppSecret,
    MOCK_BITABLE_APP_TOKEN,
    MOCK_PLAN_TABLE_ID,
    MOCK_ORDER_TABLE_ID,
    JSON.stringify(fixtureBitableMapping()),
  ])
  await pool.query(`insert into feishu_inventory_settings
    (id, source_url, source_rules, revision, document_title, last_read_status, updated_by)
    values ('default', $1, $2::jsonb, '1', $3, 'never', 'FI-DEMO-ADMIN')`, [
    workbook.sourceUrl,
    JSON.stringify({
      totalRowPolicy: 'ignore',
      sheetProductMappings: { '黄色油库存': 'FI-DEMO-SKU-YELLOW', '紫色油库存': 'FI-DEMO-SKU-PURPLE' },
      ignoredSheetNames: [],
      warehouseMappings: { 'HUANGPU\nSHEKOU': 'FI-DEMO-WH-HPSK' },
    }),
    workbook.title,
  ])
}

if (!verifyBitable) await assertPortAvailable(apiPort)
const pool = createDisposablePool()
const workbook = fixtureWorkbook()
await seed(pool, workbook)

type DemoSession = {
  accountId: string
  username: string
  isPlatformAdmin: boolean
}

const sessions = new Map<string, DemoSession>([
  ['feishu-inventory-demo-local-admin-session', {
    accountId: 'FI-DEMO-AUTH-ADMIN',
    username: 'feishu-inventory-demo',
    isPlatformAdmin: true,
  }],
  ['feishu-inventory-demo-local-inventory-session', {
    accountId: 'FI-DEMO-AUTH-INVENTORY',
    username: 'feishu-inventory-only',
    isPlatformAdmin: false,
  }],
])

function sessionFromCookie(cookieHeader: string | undefined): DemoSession | undefined {
  const token = cookieHeader
    ?.split(';')
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1)
  return token ? sessions.get(token) : undefined
}

const server = express()
server.get('/api/feishu-inventory-demo/login', (request, response) => {
  const role = String(request.query.role ?? 'admin')
  const token = role === 'admin'
    ? 'feishu-inventory-demo-local-admin-session'
    : role === 'inventory-only'
      ? 'feishu-inventory-demo-local-inventory-session'
      : undefined
  if (!token) {
    response.status(400).json({ message: 'role 仅支持 admin 或 inventory-only' })
    return
  }
  response.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=inventory')
})
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const session = sessionFromCookie(request.headers.cookie)
  if (!session) {
    response.status(401).json({ message: '请从飞书电子表格本地演示入口进入' })
    return
  }
  response.json({ account: { id: session.accountId, username: session.username } })
})
server.post(['/api/auth/logout', '/trada/passauth/api/auth/logout'], (_request, response) => {
  response.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.json({ ok: true })
})
server.get('/trada/login', (_request, response) => {
  response
    .set('Cache-Control', 'no-store')
    .set('X-Content-Type-Options', 'nosniff')
    .type('html')
    .send(`<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>飞书电子表格本地演示已退出</title>
  </head>
  <body>
    <main>
      <h1>已退出本地演示</h1>
      <p>此页不会自动登录、跳转或写入 Cookie。请选择一个本地示例身份重新进入。</p>
      <p><a href="http://127.0.0.1:${webPort}/api/feishu-inventory-demo/login">以管理员身份进入</a></p>
      <p><a href="http://127.0.0.1:${webPort}/api/feishu-inventory-demo/login?role=inventory-only">以库存更新员身份进入</a></p>
    </main>
  </body>
</html>`)
})
server.use(createApp({
  pool,
  useMemorySession: true,
  runtimeEnvironment: 'development',
  platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  feishuInventoryRuntime: {
    readWorkbook: async () => structuredClone(workbook),
  },
  feishuBitableRuntime: {
    mode: 'mock',
    appId: fixtureAppId,
    appSecret: fixtureAppSecret,
    openApiBaseUrl: 'http://127.0.0.1',
    client: createMockFeishuBitableClient(),
  },
  verifyPlatformAccess: async ({ sessionToken }) => {
    const session = sessions.get(sessionToken)
    if (!session) throw new HttpError(401, '请从飞书电子表格本地演示入口进入')
    return { ...session, moduleKey: 'stoka' }
  },
}))

if (verifyBitable) {
  const agent = request.agent(server)
  await agent.get('/api/feishu-inventory-demo/login').expect(302)
  const sheetsSettingsBefore = await agent.get('/api/feishu-inventory/settings').expect(200)
  assert.equal(sheetsSettingsBefore.body.configured, true)
  assert.equal(sheetsSettingsBefore.body.sourceUrl, workbook.sourceUrl)
  const sheetsPreview = await agent.post('/api/feishu-inventory/preview').send({}).expect(200)
  assert.equal(sheetsPreview.body.sourceTitle, workbook.title)
  assert.equal(sheetsPreview.body.summary.errorCount, 0)
  assert.equal(sheetsPreview.body.summary.inventoryRows, 2)

  const before = await pool.query<{ plans: string; orders: string }>(`
    select
      (select count(*) from customer_plans where source = 'feishu_bitable')::text as plans,
      (select count(*) from actual_pickups where source = 'feishu_bitable')::text as orders
  `)
  assert.equal(Number(String(before.rows[0]?.plans).replaceAll(/[()]/g, '')), 0)
  assert.equal(Number(String(before.rows[0]?.orders).replaceAll(/[()]/g, '')), 0)

  const sync = await agent.post('/api/feishu-bitable/sync').send({}).expect(200)
  assert.deepEqual(sync.body.summary, {
    plansRead: 1,
    plansUpserted: 1,
    plansRemoved: 0,
    ordersRead: 1,
    ordersUpserted: 1,
    ordersRemoved: 0,
    mappingIssues: [],
  })
  const status = await agent.get('/api/feishu-bitable/status').expect(200)
  assert.equal(status.body.lastSyncStatus, 'success')
  assert.deepEqual(status.body.lastSyncSummary, sync.body.summary)
  const sheetsSettingsAfter = await agent.get('/api/feishu-inventory/settings').expect(200)
  assert.equal(sheetsSettingsAfter.body.sourceUrl, workbook.sourceUrl)
  assert.equal(sheetsSettingsAfter.body.lastReadStatus, 'success')

  const imported = await pool.query<{
    plan_record_id: string
    plan_box_qty: number
    split_box_qty: number
    order_record_id: string
    order_box_qty: number
  }>(`
    select p.feishu_record_id as plan_record_id, p.total_box_qty as plan_box_qty,
           s.split_box_qty, o.feishu_record_id as order_record_id, o.box_qty as order_box_qty
    from customer_plans p
    join customer_plan_splits s on s.plan_id = p.id
    join actual_pickups o on o.customer_id = p.customer_id and o.product_id = p.product_id
    where p.customer_id = $1 and p.product_id = $2
      and s.warehouse_id = $3 and o.warehouse_id = $3
  `, [bitableCustomerId, bitableProductId, bitableWarehouseId])
  assert.deepEqual(imported.rows, [{
    plan_record_id: 'rec-stoka-plan-tastien-001',
    plan_box_qty: 1000,
    split_box_qty: 1000,
    order_record_id: 'rec-stoka-order-tastien-001',
    order_box_qty: 100,
  }])
  const sourcePreview = await agent.post('/api/feishu-inventory/preview').send({}).expect(200)
  assert(sourcePreview.body.removedInventoryRows.some((row: { id: string }) => row.id === 'FI-DEMO-LEGACY-DALIAN'))
  const confirmation = await agent.post('/api/feishu-inventory/confirm').set('X-Import-Preview-Token', sourcePreview.body.confirmationToken).send({}).expect(200)
  assert(confirmation.body.snapshotId)
  const stockRows = await agent.get('/api/inventories').expect(200)
  assert.equal(stockRows.body.rows.length, 2)
  for (const row of stockRows.body.rows) {
    for (const key of ['available_qty_ton', 'allocated_qty_ton', 'frozen_qty_ton', 'safety_stock_qty_ton', 'expiry_date']) {
      assert(!Object.hasOwn(row, key), `retired field leaked into inventory API: ${key}`)
    }
    assert(row.balance_date, 'source inventory date must remain available')
  }
  assert(!stockRows.body.rows.some((row: { warehouse_id: string }) => row.warehouse_id === 'FI-DEMO-WH-OLD'))
  const matrix = await agent.get(`/api/inspection/full-matrix?from=${today()}&to=${addDays(today(), 6)}&productIds=FI-DEMO-SKU-YELLOW&warehouseIds=FI-DEMO-WH-OLD`).expect(200)
  assert.equal(matrix.body.rows[0].currentInventoryQtyTon, '0.000')
  assert.equal(matrix.body.rows[0].projectionAvailable, true)
  const rowIdsBefore = (await pool.query("select id from inventories where status = 'normal' order by id")).rows
  const repeatPreview = await agent.post('/api/feishu-inventory/preview').send({}).expect(200)
  await agent.post('/api/feishu-inventory/confirm').set('X-Import-Preview-Token', repeatPreview.body.confirmationToken).send({}).expect(200)
  assert.deepEqual((await pool.query("select id from inventories where status = 'normal' order by id")).rows, rowIdsBefore)
  await agent.post('/api/inventories').send({ warehouseId: 'FI-DEMO-WH-OLD', productId: 'FI-DEMO-SKU-YELLOW', onHandQtyTon: 888 }).expect(410)
  await agent.post('/api/inventory-transit/import/confirm').send({}).expect(410)
  await agent.patch('/api/customer-plans/legacy').send({ totalBoxQty: 888 }).expect(410)
  await agent.patch('/api/customer-orders/legacy').send({ qtyTon: 888 }).expect(410)
  console.log('Source retirement verified: full Sheets replacement removes legacy Dalian 320t, matrix uses a dated zero, repeated sync preserves balance IDs, legacy writers return 410.')
  await pool.end()
  console.log('Two-source routes verified: Sheets preview read 2 inventory rows without errors; real /feishu-bitable/sync imported 1 plan (1000 boxes, one 100% split) and 1 order (100 boxes), and /status reports success. No listener started.')
  process.exit(0)
}

const listener = server.listen(apiPort, '127.0.0.1', () => {
  const yellowOld = addDays(today(), -6)
  const purpleOld = addDays(today(), -5)
  console.log(`飞书电子表格本地 API: http://127.0.0.1:${apiPort}/api/health`)
  console.log(`前端由主任务代理后启动：STOKA_DEV_SERVER_URL=http://127.0.0.1:${apiPort} PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:${apiPort} VITE_PASSAUTH_WEB_ORIGIN=http://127.0.0.1:${apiPort} VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port ${webPort} --strictPort`)
  console.log(`管理员入口：http://127.0.0.1:${webPort}/api/feishu-inventory-demo/login（账号 feishu-inventory-demo；本地示例密码 ${demoPassword}）`)
  console.log(`库存更新员入口：http://127.0.0.1:${webPort}/api/feishu-inventory-demo/login?role=inventory-only（账号 feishu-inventory-only；可查看设置状态；可一键同步两类来源；原配置/预览/确认接口仍保留权限限制）`)
  console.log(`数据：黄色油旧库存 80 吨（${yellowOld}）将更新为 100 吨，紫色油旧库存 20 吨（${purpleOld}）将更新为 0 吨；两个工作表都将 SHEKOU + HUANGPU 组合值映射到同一个本地港口仓，并包含后续自然周到港。`)
  console.log('多维表格：任一已登录示例用户点击右上角“同步飞书”，真实本地路由将导入 1 条 1000 箱计划（100% 上海仓）和 1 条 100 箱订单；同步状态会显示成功。')
  console.log('无真实飞书、真实凭据、文件或数据库。按 Ctrl+C 停止即销毁 pg-mem；重启会从固定两源示例重新开始。')
})
listener.once('error', (error) => {
  void pool.end().finally(() => { throw error })
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
