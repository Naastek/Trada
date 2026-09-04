import { fileURLToPath } from 'node:url'

// Dedicated disposable development database. Refuse even another local database.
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
const { DEFAULT_ORDER_FIELD_MAPPING, DEFAULT_PLAN_FIELD_MAPPING, FEISHU_BITABLE_SETTING_ID } = await import('../server/modules/feishuBitable/feishuBitableContract.js')
const { MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID, MOCK_PLAN_TABLE_ID } = await import('../server/modules/feishuBitable/feishuBitableMockFixture.js')

async function main() {
  const pool = createPool()
  // Local mock tables use these Chinese headers; this mapping is the equivalent of
  // the user picking those columns from the post-probe dropdowns.
  const mapping = {
    plans: {
      ...DEFAULT_PLAN_FIELD_MAPPING,
      customerMapping: { 塔斯汀: 'CUST-001' },
      productMapping: { 土维艺起酥油: 'SKU-001' },
      warehouseMapping: { 上海仓: 'WH-001' },
    },
    orders: {
      ...DEFAULT_ORDER_FIELD_MAPPING,
      customerMapping: { 塔斯汀: 'CUST-001' },
      productMapping: { 土维艺起酥油: 'SKU-001' },
      warehouseMapping: { 上海仓: 'WH-001' },
    },
  }
  await pool.query(
    `insert into feishu_bitable_settings (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
     values ($1, $2, $3, $4, $5::jsonb)
     on conflict (id) do nothing`,
    [
      FEISHU_BITABLE_SETTING_ID,
      MOCK_BITABLE_APP_TOKEN,
      MOCK_PLAN_TABLE_ID,
      MOCK_ORDER_TABLE_ID,
      JSON.stringify(mapping),
    ],
  )
  await (pool as { end?: () => Promise<void> }).end?.()
  console.log(JSON.stringify({
    ok: true,
    modeHint: 'Set STOKA_FEISHU_BITABLE_MODE=mock in backend/apps/stoka/.env for local Mock.',
    bitableAppToken: MOCK_BITABLE_APP_TOKEN,
    planTableId: MOCK_PLAN_TABLE_ID,
    orderTableId: MOCK_ORDER_TABLE_ID,
    fixture: {
      customer: '塔斯汀',
      product: '土维艺起酥油',
      plan: '2026-10 / 上海仓 / 1000 箱（按产品资料换算 16 吨）',
      order: '2026-09-10 上海仓 / 100 箱（按产品资料换算 1.6 吨）',
    },
  }, null, 2))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
