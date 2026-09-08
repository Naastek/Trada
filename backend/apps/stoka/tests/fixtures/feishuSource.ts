import type { Queryable } from '../../server/shared/types'
import { createCustomerOrder } from '../../server/modules/actualPickup/actualPickupService'
import { createCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'
import {
  FEISHU_BITABLE_SETTING_ID,
  feishuBitableSourceKey,
  parseFieldMapping,
  type BitableFieldMapping,
} from '../../server/modules/feishuBitable/feishuBitableContract'

export const TEST_BITABLE_APP_TOKEN = 'bascn-test-authoritative-source'
export const TEST_PLAN_TABLE_ID = 'tbl-test-authoritative-plans'
export const TEST_ORDER_TABLE_ID = 'tbl-test-authoritative-orders'

export type CurrentFeishuTestSource = {
  appToken: string
  planTableId: string
  orderTableId: string
  mapping: BitableFieldMapping
  planSource: string
  orderSource: string
}

export async function installCurrentFeishuTestSource(
  pool: Queryable,
  overrides: Partial<Pick<CurrentFeishuTestSource, 'appToken' | 'planTableId' | 'orderTableId' | 'mapping'>> = {},
): Promise<CurrentFeishuTestSource> {
  const appToken = overrides.appToken ?? TEST_BITABLE_APP_TOKEN
  const planTableId = overrides.planTableId ?? TEST_PLAN_TABLE_ID
  const orderTableId = overrides.orderTableId ?? TEST_ORDER_TABLE_ID
  const mapping = parseFieldMapping(overrides.mapping)
  const planSource = feishuBitableSourceKey(appToken, planTableId, mapping.plans)!
  const orderSource = feishuBitableSourceKey(appToken, orderTableId, mapping.orders)!
  await pool.query(
    `insert into feishu_bitable_settings
       (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
     values ($1, $2, $3, $4, $5::jsonb)
     on conflict (id) do update set
       bitable_app_token = excluded.bitable_app_token,
       plan_table_id = excluded.plan_table_id,
       order_table_id = excluded.order_table_id,
       field_mapping_json = excluded.field_mapping_json`,
    [FEISHU_BITABLE_SETTING_ID, appToken, planTableId, orderTableId, JSON.stringify(mapping)],
  )
  return { appToken, planTableId, orderTableId, mapping, planSource, orderSource }
}

export async function createCurrentFeishuPlanFixture(
  pool: Queryable,
  userId: string | undefined,
  source: CurrentFeishuTestSource,
  payload: Parameters<typeof createCustomerPlan>[2],
  recordId = String(payload.id ?? `rec-${crypto.randomUUID()}`),
) {
  return createCustomerPlan(pool, userId, {
    ...payload,
    source: source.planSource,
    feishuRecordId: recordId,
  })
}

export async function createCurrentFeishuOrderFixture(
  pool: Queryable,
  userId: string | undefined,
  source: CurrentFeishuTestSource,
  payload: Parameters<typeof createCustomerOrder>[2],
  recordId = String(payload.id ?? `rec-${crypto.randomUUID()}`),
) {
  return createCustomerOrder(pool, userId, {
    ...payload,
    source: source.orderSource,
    feishuRecordId: recordId,
  })
}

export async function markPlanOrderFixturesAsCurrentFeishu(
  pool: Queryable,
  source: CurrentFeishuTestSource,
  input: { planIds?: string[]; orderIds?: string[] } = {},
) {
  for (const planId of input.planIds ?? []) {
    await pool.query(
      `update customer_plans
       set source = $1, feishu_record_id = coalesce(feishu_record_id, id)
       where id = $2`,
      [source.planSource, planId],
    )
  }
  for (const orderId of input.orderIds ?? []) {
    await pool.query(
      `update actual_pickups
       set source = $1, feishu_record_id = coalesce(feishu_record_id, id)
       where id = $2`,
      [source.orderSource, orderId],
    )
  }
}
