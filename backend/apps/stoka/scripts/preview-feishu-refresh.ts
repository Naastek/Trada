// Local-only disposable acceptance server; no external database or Feishu access.
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { HttpError } from '../server/shared/errors.js'
import { createMockFeishuBitableClient, MOCK_FIELD_MAPPING, MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID, MOCK_BITABLE_APP_TOKEN } from '../server/modules/feishuBitable/feishuBitableMockFixture.js'
import { saveBitableSettings } from '../server/modules/feishuBitable/feishuBitableSettings.js'
import { probeFeishuBitable } from '../server/modules/feishuBitable/feishuBitableSyncService.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '') || process.env.DATABASE_URL) {
  throw new Error('仅允许 development/test 且不设置 DATABASE_URL；演示仅使用临时内存数据库')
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
  values ('REFRESH-USER', 'REFRESH-AUTH', 'refresh-demo', '飞书新增接入 Mock 管理员', 'admin', $1)`, [randomBytes(32).toString('hex')])
await pool.query(`insert into customers (id, customer_code, customer_name) values
  ('CUST-001', 'MOCK-OLD', '已有接入示例客户'), ('REFRESH-CUST', 'MOCK-NEW', '新增接入示例客户')`)
await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, package_quantity, measure_unit, package_unit, status)
  values ('SKU-001', 'MOCK-OLD', '已有接入示例产品', '示例系列', '16kg/箱', 16, 62.5, 16, 'kg', '箱', 'active'),
  ('REFRESH-SKU', 'MOCK-NEW', '新增接入示例产品', '示例系列', '10kg/箱', 10, 100, 10, 'kg', '箱', 'active')`)
await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
  values ('WH-001', 'MOCK-WH', '接入示例仓', '示例港', '示例区域', '港口大仓', 'active')`)
await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
  ('REFRESH-BIND-OLD', 'SKU-001', 'CUST-001'), ('REFRESH-BIND-NEW', 'REFRESH-SKU', 'REFRESH-CUST')`)
const base = createMockFeishuBitableClient()
const runtime = { mode: 'mock' as const, client: {
  ...base,
  async listRecords(token: string, tableId: string) {
    const original = await base.listRecords(token, tableId)
    return [...original, ...original.map(record => ({ ...record, recordId: `${record.recordId}-new`, fields: {
      ...record.fields, 客户: '飞书新增客户 Mock', 产品: '飞书新增产品 Mock',
    } }))]
  },
} }
await saveBitableSettings(pool, undefined, { bitableAppToken: MOCK_BITABLE_APP_TOKEN, planTableId: MOCK_PLAN_TABLE_ID, orderTableId: MOCK_ORDER_TABLE_ID, mapping: MOCK_FIELD_MAPPING })
await probeFeishuBitable(pool, { mode: 'mock', client: base })
const token = randomBytes(32).toString('hex')
const cookieName = 'stoka_feishu_refresh_demo'
const server = express()
server.get('/api/refresh-demo/login', (_request, response) => {
  response.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=settings&section=feishu')
})
server.use(createApp({ pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required',
  platformSessionCookieName: cookieName, feishuBitableRuntime: runtime,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    if (sessionToken !== token) throw new HttpError(401, '请从 Mock 演示入口进入')
    return { accountId: 'REFRESH-AUTH', moduleKey: 'stoka', username: 'refresh-demo', isPlatformAdmin: true }
  },
}))
const listener = server.listen(3197, '127.0.0.1', () => {
  console.log('Stoka Mock: http://127.0.0.1:5197/api/refresh-demo/login\nClick sync, then map 飞书新增客户 Mock / 飞书新增产品 Mock in each table.\nStop to clear all demo data; restart to reset.')
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
