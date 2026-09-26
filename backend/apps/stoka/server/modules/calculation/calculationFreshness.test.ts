import { createTestPool } from '../../../tests/fixtures/testDb.js'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PLAN_CALCULATION_SEMANTICS, calculationRunFreshness, currentSourceFingerprint, getCalculationFreshness } from './calculationFreshness'

describe('calculation freshness', () => {
  it('invalidates old computed data when either configured source or its accepted batch changes', async () => {
    const pool = await createTestPool(false)
    await pool.query(`insert into calculation_runs (id, summary_json) values ('CURRENT', $1)`, [JSON.stringify({
      planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, sourceFingerprint: await currentSourceFingerprint(pool), runDate: '2026-09-08',
    })])
    expect((await getCalculationFreshness(pool)).status).toBe('current')
    await pool.query(`insert into feishu_bitable_settings (id, bitable_app_token, plan_table_id, order_table_id)
      values ('default', 'current-app', 'plans', 'orders')`)
    expect((await getCalculationFreshness(pool)).status).toBe('stale')
    await pool.query('update calculation_runs set summary_json = $1', [JSON.stringify({
      planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, sourceFingerprint: await currentSourceFingerprint(pool), runDate: '2026-09-08',
    })])
    expect((await getCalculationFreshness(pool)).status).toBe('current')
    await pool.query("update feishu_bitable_settings set last_sync_at = now()")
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
