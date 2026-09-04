import { describe, expect, it } from 'vitest'
import { normalizePlanModel, isPlanModel, PLAN_MODELS } from './planModel'

describe('retired monthly plan model', () => {
  it('normalizes stale bootstrap preferences to weekly without exposing the retired choice', () => {
    expect(PLAN_MODELS).toEqual(['iso_week_linear', 'daily_linear'])
    expect(isPlanModel('month_start_full')).toBe(false)
    expect(normalizePlanModel('month_start_full')).toBe('iso_week_linear')
    expect(normalizePlanModel('daily_linear')).toBe('daily_linear')
  })
})
