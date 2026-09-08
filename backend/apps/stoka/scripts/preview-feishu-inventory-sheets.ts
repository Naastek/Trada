// Local-only Feishu Sheets inventory acceptance fixture. It never calls Feishu or a business database.
import { createServer } from 'node:net'
import bcrypt from 'bcrypt'
import express from 'express'
import { newDb } from 'pg-mem'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { addDays, getIsoWeek, today } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import type { FeishuSheetsWorkbook } from '../server/modules/feishuSheets/feishuSheetsClient.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('飞书电子表格库存演示只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('飞书电子表格库存演示只使用临时 pg-mem；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const apiPort = 3168
const webPort = 3169
const cookieName = 'stoka_feishu_inventory_sheets_demo'
const demoPassword = 'FeishuInventoryDemoOnly-3168'
const fixtureAppId = 'cli_feishu_inventory_demo'
const fixtureAppSecret = 'local-fixture-secret-not-production'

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
          ['黄色油（本地示例）', '港口仓库', '库存（吨）', `W${currentWeek}`, `W${nextWeek}`],
          [null, null, null, currentWeek, nextWeek],
          [null, compositeWarehouse, 100, 0, 24],
          ['总计', null, 100, 0, 24],
          ['库存日期', inventoryDateYellow],
          ['船期更新日期', transitDateYellow],
        ],
      },
      {
        sheetId: 'sheet-purple', title: '紫色油库存', index: 1, hidden: false, rowCount: 6, columnCount: 5,
        values: [
          ['紫色油（本地示例）', '港口仓库', '库存（吨）', `W${currentWeek}`, `W${nextWeek}`],
          [null, null, null, currentWeek, nextWeek],
          [null, compositeWarehouse, 0, 8, 16],
          ['合计', null, 0, 8, 16],
          ['库存日期', inventoryDatePurple],
          ['船期更新日期', transitDatePurple],
        ],
      },
    ],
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
    ('FI-DEMO-SKU-PURPLE', 'FI-PURPLE', '紫色油（本地示例）', '飞书电子表格示例', '20kg/桶', '桶', 1, 'kg', 20, 50, 'active')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('FI-DEMO-WH-HPSK', 'FI-HPSK', '黄埔蛇口组合示例仓', '华南港', '华南', '港口大仓', 'active')`)
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status) values
    ('FI-DEMO-INV-YELLOW', 'FI-DEMO-WH-HPSK', 'FI-DEMO-SKU-YELLOW', 80, 80, 0, 0, 0, $1, '本地示例旧库存', 'normal'),
    ('FI-DEMO-INV-PURPLE', 'FI-DEMO-WH-HPSK', 'FI-DEMO-SKU-PURPLE', 20, 20, 0, 0, 0, $2, '本地示例旧库存', 'normal')`, [yellowOldDate, purpleOldDate])
  await pool.query(`insert into inventory_import_templates
    (id, name, is_default, total_row_policy, sheet_product_mappings, ignored_sheet_names, warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings, created_by) values
    ('FI-DEMO-TEMPLATE', '飞书电子表格库存与在途本地模板', true, 'ignore', $1::jsonb, '[]'::jsonb, 'B', 'C', 3, 'ton', $2::jsonb, 'FI-DEMO-ADMIN')`, [
    JSON.stringify({ '黄色油库存': 'FI-DEMO-SKU-YELLOW', '紫色油库存': 'FI-DEMO-SKU-PURPLE' }),
    JSON.stringify({ 'HUANGPU\nSHEKOU': 'FI-DEMO-WH-HPSK' }),
  ])
  // The same Stoka app credentials are synthetic fixture values. They exist only
  // in pg-mem so the connector's normal development configuration guard runs.
  await pool.query(`insert into feishu_bitable_settings (id, app_id, app_secret, field_mapping_json)
    values ('default', $1, $2, '{}'::jsonb)`, [fixtureAppId, fixtureAppSecret])
  await pool.query(`insert into feishu_inventory_settings
    (id, source_url, template_id, revision, document_title, last_read_status, updated_by)
    values ('default', $1, 'FI-DEMO-TEMPLATE', '1', $2, 'never', 'FI-DEMO-ADMIN')`, [workbook.sourceUrl, workbook.title])
}

await assertPortAvailable(apiPort)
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
  verifyPlatformAccess: async ({ sessionToken }) => {
    const session = sessions.get(sessionToken)
    if (!session) throw new HttpError(401, '请从飞书电子表格本地演示入口进入')
    return { ...session, moduleKey: 'stoka' }
  },
}))

const listener = server.listen(apiPort, '127.0.0.1', () => {
  const yellowOld = addDays(today(), -6)
  const purpleOld = addDays(today(), -5)
  console.log(`飞书电子表格本地 API: http://127.0.0.1:${apiPort}/api/health`)
  console.log(`前端由主任务代理后启动：STOKA_DEV_SERVER_URL=http://127.0.0.1:${apiPort} PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:${apiPort} VITE_PASSAUTH_WEB_ORIGIN=http://127.0.0.1:${apiPort} VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port ${webPort} --strictPort`)
  console.log(`管理员入口：http://127.0.0.1:${webPort}/api/feishu-inventory-demo/login（账号 feishu-inventory-demo；本地示例密码 ${demoPassword}）`)
  console.log(`库存更新员入口：http://127.0.0.1:${webPort}/api/feishu-inventory-demo/login?role=inventory-only（账号 feishu-inventory-only；可查看设置状态；因无船期编辑权限，读取/预览/确认相关 POST 将返回 403）`)
  console.log(`数据：黄色油旧库存 80 吨（${yellowOld}）将更新为 100 吨，紫色油旧库存 20 吨（${purpleOld}）将更新为 0 吨；两个工作表都将 SHEKOU + HUANGPU 组合值映射到同一个本地港口仓，并包含后续自然周到港。`)
  console.log('无真实飞书、真实凭据、文件或数据库。按 Ctrl+C 停止即销毁 pg-mem；重启会从固定示例重新开始。')
})
listener.once('error', (error) => {
  void pool.end().finally(() => { throw error })
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
