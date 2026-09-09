import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql.js'
import {
  refreshFuturePlanAnalysisBaselineCandidates,
  sealEligiblePlanAnalysisBaselines,
  type StoredPlanAnalysisRow,
} from './planAnalysisBaselineService.js'

describe('plan analysis month-start baselines', () => {
  it('seals only a pre-boundary candidate and keeps its cross-month original package allocation immutable', async () => {
    const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'to_char',
    args: ['date', 'text'] as never,
    returns: 'text' as never,
    implementation: (date: Date) => date.toISOString().slice(0, 10),
  })
    db.public.none(schemaSql)
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await pool.query("insert into customers (id, customer_code, customer_name) values ('C1', 'C001', '客户甲')")
    await pool.query(
      `insert into products
         (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status)
       values ('P1', 'P001', '产品甲', '品类', '10kg/箱', 10, 0.01, 'active')`,
    )
    await pool.query(
      `insert into warehouses
         (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
       values ('W1', 'W001', '华东仓', '上海', '华东', '星双耀港口大仓', 'active')`,
    )
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton,
          total_box_qty, source, status, feishu_record_id)
       values ('PLAN', 'C1', 'P1', '2026-09-15', '2026-10-14', 0.3, 30,
               'source-current', 'active', 'REC-PLAN')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('SPLIT', 'PLAN', 'C1', 'W1', 'P1', 0.3, 30)`,
    )
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton,
          total_box_qty, source, status, feishu_record_id)
       values ('ZERO-PLAN', 'C1', 'P1', '2026-11-01', '2026-11-30', 0, 0,
               'source-current', 'active', 'REC-ZERO')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('ZERO-SPLIT', 'ZERO-PLAN', 'C1', 'W1', 'P1', 0, 0)`,
    )

    await refreshFuturePlanAnalysisBaselineCandidates(pool, 'source-current', new Date('2026-09-20T09:00:00Z'))
    const candidate = await pool.query<{ rows_json: StoredPlanAnalysisRow[] }>(
      "select rows_json from plan_analysis_month_baselines where month = '2026-10-01'",
    )
    expect(candidate.rows[0]?.rows_json[0]?.planQtyTon).toBeCloseTo(0.14, 6)
    const zeroCandidate = await pool.query<{ rows_json: StoredPlanAnalysisRow[] }>(
      "select rows_json from plan_analysis_month_baselines where month = '2026-11-01' and source_key = 'source-current'",
    )
    expect(zeroCandidate.rows[0]?.rows_json).toHaveLength(1)
    expect(zeroCandidate.rows[0]?.rows_json[0]).toMatchObject({ planQtyTon: 0 })
    expect(zeroCandidate.rows[0]?.rows_json[0]?.planDetails).toHaveLength(1)

    expect(await sealEligiblePlanAnalysisBaselines(
      pool,
      undefined,
      new Date('2026-09-30T15:59:00Z'),
    )).toEqual([])
    const frozen = await sealEligiblePlanAnalysisBaselines(
      pool,
      undefined,
      new Date('2026-09-30T16:01:00Z'),
    )
    expect(frozen).toContain('2026-10')
    await pool.query("update customer_plan_splits set split_box_qty = 300 where id = 'SPLIT'")
    await refreshFuturePlanAnalysisBaselineCandidates(pool, 'source-current', new Date('2026-10-02T09:00:00Z'))
    const after = await pool.query<{ state: string; rows_json: StoredPlanAnalysisRow[] }>(
      "select state, rows_json from plan_analysis_month_baselines where month = '2026-10-01'",
    )
    expect(after.rows[0]?.state).toBe('frozen')
    expect(after.rows[0]?.rows_json[0]?.planQtyTon).toBeCloseTo(0.14, 6)
    expect((await pool.query(
      "select action_type from operation_logs where action_type = 'plan_analysis_baseline_frozen'",
    )).rows).toHaveLength(1)
  })

  it('never promotes a candidate captured on or after the month boundary', async () => {
    const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'to_char',
    args: ['date', 'text'] as never,
    returns: 'text' as never,
    implementation: (date: Date) => date.toISOString().slice(0, 10),
  })
    db.public.none(schemaSql)
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await pool.query(
      `insert into plan_analysis_month_baselines
         (month, state, source_key, captured_business_date, row_count, rows_json)
       values ('2026-10-01', 'candidate', 'source-current', '2026-10-01', 0, '[]'::jsonb)`,
    )
    expect(await sealEligiblePlanAnalysisBaselines(pool, undefined, new Date('2026-10-02T09:00:00Z'))).toEqual([])
    expect((await pool.query("select state from plan_analysis_month_baselines where month = '2026-10-01'"))
      .rows[0]?.state).toBe('candidate')
  })
})
