import { createTestPool } from '../../../tests/fixtures/testDb.js'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PLAN_CALCULATION_SEMANTICS, calculationRunFreshness, currentSourceFingerprint, getCalculationFreshness } from './calculationFreshness'

describe('calculation freshness', () => {
  it('invalidates old computed data when the current inventory/transit snapshot changes', async () => {
    const pool = await createTestPool(false)
    await pool.query(`insert into calculation_runs (id, summary_json) values ('CURRENT', $1)`, [JSON.stringify({
      planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, sourceFingerprint: await currentSourceFingerprint(pool), runDate: '2026-09-08',
    })])
    expect((await getCalculationFreshness(pool)).status).toBe('current')
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, source_document)
      values ('SNAP-1', '2026-09-08', 2026, 'web_matrix', '网页矩阵录入', '{}'::jsonb, 'sha-1', true, '{"kind":"web_matrix"}'::jsonb)`)
    expect((await getCalculationFreshness(pool)).status).toBe('stale')
    await pool.query('update calculation_runs set summary_json = $1', [JSON.stringify({
      planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, sourceFingerprint: await currentSourceFingerprint(pool), runDate: '2026-09-08',
    })])
    expect((await getCalculationFreshness(pool)).status).toBe('current')
    await pool.query("update shipment_schedule_snapshots set file_sha256 = 'sha-2' where id = 'SNAP-1'")
    expect((await getCalculationFreshness(pool)).status).toBe('stale')
  })

  it('marks a batch calculated under automatic SKU substitution semantics as stale', () => {
    expect(calculationRunFreshness({
      id: 'RUN-SUBSTITUTION-V4',
      created_at: '2026-09-07T00:00:00.000Z',
      summary_json: { planCalculationSemantics: 'whole-package-plan-final-two-days-v4' },
    })).toMatchObject({
      status: 'stale',
      calculationRunId: 'RUN-SUBSTITUTION-V4',
    })
  })

  it('invalidates the old order-horizon result and accepts the current quantity-deduction semantics', () => {
    expect(calculationRunFreshness({
      id: 'RUN-HORIZON-V7',
      created_at: '2026-09-07T00:00:00.000Z',
      summary_json: { planCalculationSemantics: 'published-plan-view-v7' },
    }).status).toBe('stale')
    expect(calculationRunFreshness({
      id: 'RUN-QUANTITY-V8',
      created_at: '2026-09-07T00:00:00.000Z',
      summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS },
    }).status).toBe('current')
  })
})
