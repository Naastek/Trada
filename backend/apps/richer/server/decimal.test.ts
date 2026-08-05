import { describe, expect, it } from 'vitest'

import { DecimalValue } from './decimal.js'

describe('DecimalValue', () => {
  it('keeps financial operations out of JavaScript floating point', () => {
    const quantity = DecimalValue.parse('3.125')
    const price = DecimalValue.parse('10.240000')
    expect(quantity.multiply(price).toString(2)).toBe('32.00')
    expect(DecimalValue.parse('0.1').add(DecimalValue.parse('0.2')).toString(2)).toBe('0.30')
  })

  it('rounds half away from zero and validates decimal strings', () => {
    expect(DecimalValue.parse('1.005').toString(2)).toBe('1.01')
    expect(DecimalValue.parse('-1.005').toString(2)).toBe('-1.01')
    expect(() => DecimalValue.parse('1e3')).toThrow('十进制字符串')
    expect(() => DecimalValue.parse('-1', { nonNegative: true })).toThrow('不能为负数')
  })
})
