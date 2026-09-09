import type { Queryable } from '../../server/shared/types'

/** Keep pre-retirement evidence in the audit archive, never in active plan columns. */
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
      `insert into retired_model_audit (retirement_key, source_table, source_record_id, payload)
       values ('test-only-plan-buffer', 'customer_plan_splits', $1, $2::jsonb)
       on conflict (retirement_key, source_table, source_record_id) do nothing`,
      [split.id, JSON.stringify({ buffered_qty_ton: buffered.toFixed(3), buffered_box_qty: Math.ceil(Number(split.split_box_qty) * factor), buffer_extra_qty_ton: (buffered - original).toFixed(3) })],
    )
  }
  await pool.query(
    `insert into retired_model_audit (retirement_key, source_table, source_record_id, payload)
     values ('test-only-plan-buffer', 'customer_plans', $1, $2::jsonb)
     on conflict (retirement_key, source_table, source_record_id) do nothing`,
    [planId, JSON.stringify({ planning_buffer_pct: percent, total_buffered_qty_ton: bufferedTotal.toFixed(3), total_buffer_extra_qty_ton: (bufferedTotal - originalTotal).toFixed(3) })],
  )
}
