import { fileURLToPath } from 'node:url'
// Dedicated local acceptance environment; never point this at an existing business database.
const databaseUrl = new URL(process.env.DATABASE_URL ?? 'postgres://invalid/invalid')
if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')
  || !['127.0.0.1', 'localhost'].includes(databaseUrl.hostname)
  || databaseUrl.port !== '15464'
  || databaseUrl.pathname !== '/stoka_feishu_demo'
  || process.env.STOKA_FEISHU_BITABLE_MODE !== 'mock') {
  throw new Error('仅允许 development/test + mock + 本机 15464/stoka_feishu_demo 隔离数据库')
}
process.chdir(fileURLToPath(new URL('../', import.meta.url)))

const { createPool } = await import('../server/db/client.js')
const { seedDatabase } = await import('../server/db/seed.js')
const { MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID } = await import('../server/modules/feishuBitable/feishuBitableMockFixture.js')
const pool = createPool()
try {
  await seedDatabase(pool)
  await pool.query(
    `insert into feishu_bitable_settings (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
     values ('default', $1, $2, $3, '{"plans":{},"orders":{}}'::jsonb)
     on conflict (id) do nothing`,
    [MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID],
  )
  console.log('本地 Mock 已准备；列映射留空，由下拉手动匹配。重复运行保留已保存设置。')
} finally {
  await (pool as unknown as { end: () => Promise<void> }).end()
}
