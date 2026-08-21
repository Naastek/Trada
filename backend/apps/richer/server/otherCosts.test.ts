import { describe, expect, it } from 'vitest'

import type { OtherCostEntry } from './domain.js'
import { otherCostAmounts } from './otherCosts.js'

const entry = (entryType: OtherCostEntry['entryType'], amount: string): OtherCostEntry => ({
  id: `${entryType}-${amount}`,
  costItemId: 'cost-1',
  entryType,
  amount,
  occurredOn: '2026-08-21',
  evidenceDocumentId: null,
  notes: '',
  createdByAuthUserId: 'user-1',
  createdAt: '2026-08-21T00:00:00.000Z',
})

describe('otherCostAmounts', () => {
  it('keeps an estimate effective until it is reconciled', () => {
    expect(otherCostAmounts([entry('estimate', '28000.00')])).toMatchObject({
      estimatedAmount: '28000.00',
      actualAmount: '0.00',
      offsetAmount: '0.00',
      effectiveAmount: '28000.00',
      varianceAmount: null,
      status: 'estimated',
    })
  })

  it('replaces the estimate with actual evidence without losing either fact', () => {
    expect(otherCostAmounts([entry('estimate', '28000.00'), entry('actual', '26480.00'), entry('offset', '28000.00')])).toMatchObject({
      estimatedAmount: '28000.00',
      actualAmount: '26480.00',
      offsetAmount: '28000.00',
      effectiveAmount: '26480.00',
      varianceAmount: '1520.00',
      status: 'reconciled',
    })
  })

  it('treats a zero-value actual statement as reconciled evidence', () => {
    expect(otherCostAmounts([entry('estimate', '100.00'), entry('actual', '0.00'), entry('offset', '100.00')])).toMatchObject({
      actualAmount: '0.00',
      effectiveAmount: '0.00',
      varianceAmount: '100.00',
      status: 'reconciled',
    })
  })
})
