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
  values ('IDENTITY-USER', 'IDENTITY-AUTH', 'identity-demo', '订单 ID 验收 Mock 管理员', 'admin', $1)`, [randomBytes(32).toString('hex')])
await pool.query(`insert into customers (id, customer_code, customer_name)
  values ('CUST-001', 'IDENTITY-C', '订单 ID 验收 Mock 客户')`)
await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, package_quantity, measure_unit, package_unit, status)
  values ('SKU-001', 'IDENTITY-P', '订单 ID 验收 Mock 产品', 'Mock', '16kg/箱', 16, 62.5, 16, 'kg', '箱', 'active')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
  values ('WH-001', 'IDENTITY-W', '订单 ID 验收 Mock 仓', 'Mock 港', 'Mock 区', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id)
  values ('IDENTITY-BIND', 'SKU-001', 'CUST-001')`)
const mapping: BitableFieldMapping = structuredClone(MOCK_FIELD_MAPPING)
for (const table of ['plans', 'orders'] as const) {
  mapping[table].customerMapping = { 'Mock 客户': 'CUST-001' }
  mapping[table].productMapping = { 'Mock 产品': 'SKU-001' }
  mapping[table].warehouseMapping = { 'Mock 仓': 'WH-001' }
}
let phase: 'baseline' | 'updated' | 'deleted' = 'baseline'
const runtime = { mode: 'mock' as const, client: {
  ...createMockFeishuBitableClient(),
  async listRecords(_token: string, tableId: string) {
    const kind = tableId === MOCK_PLAN_TABLE_ID ? 'plans' : tableId === MOCK_ORDER_TABLE_ID ? 'orders' : null
    if (!kind) throw new Error('Unknown Mock table')
    const m = mapping[kind]
    const fields = { [m.customer]: 'Mock 客户', [m.product]: 'Mock 产品', [m.warehouse]: 'Mock 仓' }
    if (kind === 'plans') return [{ recordId: 'identity-plan-zero', fields: {
      ...fields, [mapping.plans.planDate]: `${today().slice(0, 7)}-01`, [m.quantity]: 0,
    } }]
    const first = { recordId: 'identity-order-A', fields: { ...fields,
      [mapping.orders.outboundDate]: today(), [m.quantity]: 100, [mapping.orders.remark]: 'Mock 订单 A',
    } }
    const second = { recordId: 'identity-order-B', fields: { ...fields,
      [mapping.orders.outboundDate]: today(), [m.quantity]: phase === 'baseline' ? 100 : 200, [mapping.orders.remark]: 'Mock 订单 B',
    } }
    return phase === 'deleted' ? [second] : [first, second]
  },
} }
await saveBitableSettings(pool, undefined, { bitableAppToken: MOCK_BITABLE_APP_TOKEN,
  planTableId: MOCK_PLAN_TABLE_ID, orderTableId: MOCK_ORDER_TABLE_ID, mapping })
const token = randomBytes(32).toString('hex')
const cookieName = 'stoka_order_identity_demo'
const server = express()
server.get('/api/order-identity-demo/login', (_request, response) => {
  response.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=settings&section=feishu')
})
server.post('/api/order-identity-demo/phase/:phase', (request, response) => {
  const supplied = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))
  if (supplied !== `${cookieName}=${token}`) { response.sendStatus(401); return }
  const next = request.params.phase
  if (!['baseline', 'updated', 'deleted'].includes(next)) { response.sendStatus(400); return }
  phase = next as typeof phase
  response.json({ mode: 'mock', phase, note: '仅改变 Mock 源记录；请点击同步查看结果' })
})
server.use(createApp({ pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required',
  platformSessionCookieName: cookieName, feishuBitableRuntime: runtime,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    if (sessionToken !== token) throw new HttpError(401, '请从订单 ID 验收 Mock 登录入口进入')
    return { accountId: 'IDENTITY-AUTH', moduleKey: 'stoka', username: 'identity-demo', isPlatformAdmin: true }
  },
}))
const listener = server.listen(3198, '127.0.0.1', () => {
  console.log('Stoka Mock API: http://127.0.0.1:3198/api/health')
  console.log('本脚本只启动 API。另在仓库根目录启动前端：')
  console.log('STOKA_DEV_SERVER_URL=http://127.0.0.1:3198 npm --workspace ./frontend/apps/stoka run dev -- --port 5198 --strictPort')
  console.log('前端启动后打开：http://127.0.0.1:5198/api/order-identity-demo/login')
  console.log('点击同步：0 箱计划 + 同日同仓订单 A/B。停止进程即清空内存，重启恢复初始源记录。')
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
