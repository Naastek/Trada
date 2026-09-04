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
  await pool.query(
    `insert into products (id, product_code, product_name, product_family, specification,
      package_unit, box_weight_kg, box_conversion_rate)
     values ('DEMO-PACKAGING-BARREL', 'DEMO-PACKAGING-BARREL', '包装验收示例油（桶装）',
       '包装验收', '20kg/桶', '桶', 20, 50)
     on conflict (id) do nothing`,
  )
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     select 'DEMO-PACKAGING-BARREL-CUSTOMER', 'DEMO-PACKAGING-BARREL', id
     from customers where customer_code = 'CUST-001'
     on conflict do nothing`,
  )
  console.log('包装示例：DEMO-PACKAGING-BARREL，20kg/桶。启动 mock 时设置 STOKA_FEISHU_BITABLE_MOCK_SCENARIO=packaging 可预览 50 桶 = 1 吨。')
  console.log('本地 Mock 已准备；列映射留空，由下拉手动匹配。重复运行保留已保存设置。')
} finally {
  await (pool as unknown as { end: () => Promise<void> }).end()
}
