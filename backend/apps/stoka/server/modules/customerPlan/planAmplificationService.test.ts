import { describe, expect, it } from 'vitest'
import { parsePlanAmplificationChanges } from './planAmplificationService'
import { assertPlanRevisionCanAdvance } from './customerPlanService'

describe('plan amplification write contract', () => {
  it('rejects exhausted revisions before any increment instead of relying on PostgreSQL overflow', () => {
    expect(() => assertPlanRevisionCanAdvance(2_147_483_646)).not.toThrow()
    for (const revision of [2_147_483_647, 2_147_483_648, -1, NaN, 0.5]) {
      expect(() => assertPlanRevisionCanAdvance(revision)).toThrow('计划版本已达到安全上限')
    }
  })
  it('normalizes exact percentages and locks plan IDs in deterministic order', () => {
    expect(parsePlanAmplificationChanges([
      { planId: 'PLAN-B', amplificationPct: '9999.99', expectedRevision: 1 },
      { planId: 'PLAN-A', amplificationPct: 100, expectedRevision: 0 },
    ])).toEqual([
      { planId: 'PLAN-A', amplificationPct: '100.00', expectedRevision: 0 },
      { planId: 'PLAN-B', amplificationPct: '9999.99', expectedRevision: 1 },
    ])
  })
  it.each([
    undefined, [], {}, new Array(501).fill({}),
    [{ planId: 'PLAN-A', amplificationPct: 150 }],
    [{ planId: ' PLAN-A ', amplificationPct: 150, expectedRevision: 0 }],
    [{ planId: ['PLAN-A'], amplificationPct: 150, expectedRevision: 0 }],
    [{ planId: 'PLAN-A', amplificationPct: 150, expectedRevision: '0' }],
    [{ planId: 'PLAN-A', amplificationPct: 150, expectedRevision: -1 }],
    [{ planId: 'PLAN-A', amplificationPct: 150, expectedRevision: 2_147_483_647 }],
    [{ planId: 'PLAN-A', amplificationPct: 150, expectedRevision: 0, customerId: 'CUST-B' }],
    [{ planId: 'PLAN-A', amplificationPct: 150, expectedRevision: 0 }, { planId: 'PLAN-A', amplificationPct: 160, expectedRevision: 0 }],
  ])('rejects malformed, duplicate or oversized batches %# before writes', (value) => {
    expect(() => parsePlanAmplificationChanges(value)).toThrow()
  })
})
