// Isolated local acceptance: in-memory PostgreSQL substitute and synthetic Feishu records only.
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { HttpError } from '../server/shared/errors.js'
import { createMockFeishuBitableClient, MOCK_FIELD_MAPPING, MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID, MOCK_BITABLE_APP_TOKEN } from '../server/modules/feishuBitable/feishuBitableMockFixture.js'
import { saveBitableSettings } from '../server/modules/feishuBitable/feishuBitableSettings.js'
import type { BitableFieldMapping } from '../server/modules/feishuBitable/feishuBitableContract.js'
import { today } from '../server/shared/dates.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '') || process.env.DATABASE_URL) {
  throw new Error('仅允许 development/test 且不设置 DATABASE_URL；只使用临时内存数据库与 Mock 飞书')
}
const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
db.public.registerFunction({ name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
  implementation: (date: Date) => date.toISOString().slice(0, 10) })
db.public.none(schemaSql)
const { Pool } = db.adapters.createPg()
const adapterPool = new Pool()
const pool: Queryable & TransactionCapable & { end: () => Promise<void> } = {
  query: (text, values) => adapterPool.query(text, values),
  connect: async () => adapterPool.connect() as Promise<TransactionClient>,
  end: () => adapterPool.end(),
}
await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash)
  values ('PRUNE-USER', 'PRUNE-AUTH', 'mapping-prune-demo', '映射清理验收 Mock 管理员', 'admin', $1)`, [randomBytes(32).toString('hex')])
await pool.query(`insert into customers (id, customer_code, customer_name)
  values ('CUST-001', 'PRUNE-C', '映射清理验收 Mock 客户')`)
await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, package_quantity, measure_unit, package_unit, status)
  values ('SKU-001', 'PRUNE-P', '映射清理验收 Mock 产品', 'Mock', '16kg/箱', 16, 62.5, 16, 'kg', '箱', 'active')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
  values ('WH-001', 'PRUNE-W', '映射清理验收 Mock 仓', 'Mock 港', 'Mock 区', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id)
  values ('PRUNE-BIND', 'SKU-001', 'CUST-001')`)
const mapping: BitableFieldMapping = structuredClone(MOCK_FIELD_MAPPING)
for (const table of ['plans', 'orders'] as const) {
  mapping[table].customerMapping = { 'Mock 客户': 'CUST-001', '旧客户': 'CUST-001' }
  mapping[table].productMapping = { 'Mock 产品': 'SKU-001', '旧产品': 'SKU-001' }
  mapping[table].warehouseMapping = { 'Mock 仓': 'WH-001', '旧仓库': 'WH-001' }
}
let phase: 'baseline' | 'removed' | 'failed' = 'baseline'
const mock = createMockFeishuBitableClient()
const runtime = { mode: 'mock' as const, client: {
  ...mock,
  async listFields(token: string, tableId: string) {
    const fields = await mock.listFields(token, tableId)
    const m = tableId === MOCK_PLAN_TABLE_ID ? mapping.plans : mapping.orders
    const values = { [m.product]: ['Mock 产品', '旧产品'], [m.customer]: ['Mock 客户', '旧客户'], [m.warehouse]: ['Mock 仓', '旧仓库'] }
    return fields.map(field => ({ ...field, options: values[field.fieldName]?.slice(0, phase === 'removed' ? 1 : 2) }))
  },
  async listRecords(_token: string, tableId: string) {
    if (phase === 'failed') throw new Error('Mock source read failed')
    const plan = tableId === MOCK_PLAN_TABLE_ID
    const m = plan ? mapping.plans : mapping.orders
    return [{ recordId: plan ? 'prune-plan' : 'prune-order', fields: {
      [m.product]: 'Mock 产品', [m.customer]: 'Mock 客户', [m.warehouse]: 'Mock 仓',
      [plan ? mapping.plans.planDate : mapping.orders.outboundDate]: today(), [m.quantity]: 100,
    } }]
  },
} }
await saveBitableSettings(pool, undefined, { bitableAppToken: MOCK_BITABLE_APP_TOKEN,
  planTableId: MOCK_PLAN_TABLE_ID, orderTableId: MOCK_ORDER_TABLE_ID, mapping })
const token = randomBytes(32).toString('hex')
const cookieName = 'stoka_order_mapping-prune_demo'
const server = express()
server.get('/api/mapping-prune-demo/login', (_request, response) => {
  response.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=settings&section=feishu')
})
server.post('/api/mapping-prune-demo/phase/:phase', async (request, response) => {
  const supplied = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))
  if (supplied !== `${cookieName}=${token}`) { response.sendStatus(401); return }
  const next = request.params.phase
  if (!['baseline', 'removed', 'failed'].includes(next)) { response.sendStatus(400); return }
  phase = next as typeof phase
  if (phase === 'baseline') await saveBitableSettings(pool, undefined, { mapping })
  response.json({ mode: 'mock', phase, note: '仅改变 Mock 源记录；请点击同步查看结果' })
})
server.use(createApp({ pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required',
  platformSessionCookieName: cookieName, feishuBitableRuntime: runtime,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    if (sessionToken !== token) throw new HttpError(401, '请从映射清理验收 Mock 登录入口进入')
    return { accountId: 'PRUNE-AUTH', moduleKey: 'stoka', username: 'mapping-prune-demo', isPlatformAdmin: true }
  },
}))
const listener = server.listen(3243, '127.0.0.1', () => {
  console.log('Stoka Mock API: http://127.0.0.1:3243/api/health')
  console.log('本脚本只启动 API。另在仓库根目录启动前端：')
  console.log('STOKA_DEV_SERVER_URL=http://127.0.0.1:3243 npm --workspace ./frontend/apps/stoka run dev -- --port 5243 --strictPort')
  console.log('前端启动后打开：http://127.0.0.1:5243/api/mapping-prune-demo/login')
  console.log('Mock phase: baseline 保留旧选项；removed 删除旧选项；failed 模拟读取失败。停止进程即清空全部示例。')
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
