import type { Queryable } from '../../server/shared/types'
import { createCustomerOrder } from '../../server/modules/actualPickup/actualPickupService'
import { createCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'

export const TEST_PLAN_SOURCE = 'manual'
export const TEST_ORDER_SOURCE = 'manual'

export type CurrentFeishuTestSource = {
  planSource: string
  orderSource: string
}

export async function installCurrentFeishuTestSource(
  _pool: Queryable,
  overrides: Partial<CurrentFeishuTestSource> = {},
): Promise<CurrentFeishuTestSource> {
  return {
    planSource: overrides.planSource ?? TEST_PLAN_SOURCE,
    orderSource: overrides.orderSource ?? TEST_ORDER_SOURCE,
  }
}

export async function createCurrentFeishuPlanFixture(
  pool: Queryable,
  userId: string | undefined,
  source: CurrentFeishuTestSource,
  payload: Parameters<typeof createCustomerPlan>[2],
) {
  return createCustomerPlan(pool, userId, {
    ...payload,
    source: source.planSource,
  })
}

export async function createCurrentFeishuOrderFixture(
  pool: Queryable,
  userId: string | undefined,
  source: CurrentFeishuTestSource,
  payload: Parameters<typeof createCustomerOrder>[2],
) {
  return createCustomerOrder(pool, userId, {
    ...payload,
    source: source.orderSource,
  })
}

export async function markPlanOrderFixturesAsCurrentFeishu(
  pool: Queryable,
  source: CurrentFeishuTestSource,
  input: { planIds?: string[]; orderIds?: string[] } = {},
) {
  for (const planId of input.planIds ?? []) {
    await pool.query(
      `update customer_plans set source = $1 where id = $2`,
      [source.planSource, planId],
    )
  }
  for (const orderId of input.orderIds ?? []) {
    await pool.query(
      `update actual_pickups set source = $1 where id = $2`,
      [source.orderSource, orderId],
    )
  }
}
