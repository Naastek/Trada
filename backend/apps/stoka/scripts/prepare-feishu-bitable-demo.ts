import { env } from '../server/env.js'
import { createPool } from '../server/db/client.js'
import {
  DEFAULT_ORDER_FIELD_MAPPING,
  DEFAULT_PLAN_FIELD_MAPPING,
  FEISHU_BITABLE_SETTING_ID,
} from '../server/modules/feishuBitable/feishuBitableContract.js'
import {
  MOCK_BITABLE_APP_TOKEN,
  MOCK_ORDER_TABLE_ID,
  MOCK_PLAN_TABLE_ID,
} from '../server/modules/feishuBitable/feishuBitableMockFixture.js'

const allowedEnvironments = new Set(['development', 'test'])

async function main() {
  if (!allowedEnvironments.has(env.NODE_ENV)) {
    throw new Error('prepare-feishu-bitable-demo 只能在 development/test 运行，拒绝写入非本地环境')
  }

  const pool = createPool()
  // Local mock tables use these Chinese headers; this mapping is the equivalent of
  // the user picking those columns from the post-probe dropdowns.
  const mapping = {
    plans: { ...DEFAULT_PLAN_FIELD_MAPPING },
    orders: { ...DEFAULT_ORDER_FIELD_MAPPING },
  }
  await pool.query(
    `insert into feishu_bitable_settings (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
     values ($1, $2, $3, $4, $5::jsonb)
     on conflict (id) do update
       set bitable_app_token = excluded.bitable_app_token,
           plan_table_id = excluded.plan_table_id,
           order_table_id = excluded.order_table_id,
           field_mapping_json = excluded.field_mapping_json,
           updated_at = now()`,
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
      plan: '2026-10-01 ~ 2026-10-31 / 16 吨',
      order: '2026-09-10 上海仓 / 1.6 吨',
    },
  }, null, 2))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
