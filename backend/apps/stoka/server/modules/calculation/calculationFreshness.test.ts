// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PLAN_CALCULATION_SEMANTICS, calculationRunFreshness } from './calculationFreshness'

describe('calculation freshness', () => {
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

  it('accepts only the current exact-SKU calculation semantics', () => {
    expect(calculationRunFreshness({
      id: 'RUN-EXACT-SKU-V5',
      created_at: '2026-09-07T00:00:00.000Z',
      summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS },
    }).status).toBe('current')
  })
})
