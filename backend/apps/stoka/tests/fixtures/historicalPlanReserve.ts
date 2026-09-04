import type { Queryable } from '../../server/shared/types'

/** Model pre-retirement storage in isolated test databases, never via the current write API. */
export async function setHistoricalPlanReserveFixture(pool: Queryable, planId: string, percent: number) {
  if (process.env.NODE_ENV !== 'test') throw new Error('Historical plan fixtures are test-only')
  const factor = percent / 100
  const result = await pool.query<{ id: string; split_qty_ton: string; split_box_qty: number }>(
    'select id, split_qty_ton, split_box_qty from customer_plan_splits where plan_id = $1', [planId],
  )
  let originalTotal = 0
  let bufferedTotal = 0
  for (const split of result.rows) {
    const original = Number(split.split_qty_ton)
    const buffered = original * factor
    originalTotal += original
    bufferedTotal += buffered
    await pool.query(
      'update customer_plan_splits set buffered_qty_ton = $2, buffered_box_qty = $3, buffer_extra_qty_ton = $4 where id = $1',
      [split.id, buffered.toFixed(3), Math.ceil(Number(split.split_box_qty) * factor), (buffered - original).toFixed(3)],
    )
  }
  await pool.query(
    'update customer_plans set planning_buffer_pct = $2, total_buffered_qty_ton = $3, total_buffer_extra_qty_ton = $4 where id = $1',
    [planId, String(percent), bufferedTotal.toFixed(3), (bufferedTotal - originalTotal).toFixed(3)],
  )
}
