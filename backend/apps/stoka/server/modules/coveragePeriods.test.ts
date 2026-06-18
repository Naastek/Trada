// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { coveragePeriods } from './coverage/coverageService'

describe('coveragePeriods', () => {
  it('uses the remaining days of the current month for the fixed this-month period', () => {
    const periods = coveragePeriods('2026-06-12')

    expect(periods.find((period) => period.key === 'this_month')).toMatchObject({
      key: 'this_month',
      label: '2026-06',
      start: '2026-06-12',
      end: '2026-06-30',
    })
  })
})
