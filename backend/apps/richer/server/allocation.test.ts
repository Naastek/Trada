import { describe, expect, it } from 'vitest'

import { allocateMoneyByWeights, DecimalValue } from './decimal.js'

describe('allocateMoneyByWeights', () => {
  it('conserves one fen across three equal rows with deterministic tie breaking', () => {
    const result = allocateMoneyByWeights(DecimalValue.parse('0.01'), [
      { key: 'b', weight: DecimalValue.parse('1') },
      { key: 'a', weight: DecimalValue.parse('1') },
      { key: 'c', weight: DecimalValue.parse('1') },
    ])
    expect(Object.fromEntries(result)).toEqual({ b: '0.00', a: '0.01', c: '0.00' })
  })

  it('uses largest remainders and preserves the full amount', () => {
    const result = allocateMoneyByWeights(DecimalValue.parse('100.00'), [
      { key: 'first', weight: DecimalValue.parse('1') },
      { key: 'second', weight: DecimalValue.parse('2') },
    ])
    expect(Object.fromEntries(result)).toEqual({ first: '33.33', second: '66.67' })
  })
})
