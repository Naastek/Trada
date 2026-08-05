import { describe, expect, it } from 'vitest'

import { dateString, decimalString, objectValue, stringArray } from './validation.js'

describe('Richer request validation', () => {
  it('rejects calendar overflow rather than normalizing it', () => {
    expect(() => dateString('2026-02-31', '日期')).toThrow('有效日期')
    expect(dateString('2028-02-29', '日期')).toBe('2028-02-29')
  })

  it('enforces database scale and precision before SQL', () => {
    expect(() => decimalString('1.001', '金额', 2, { nonNegative: true })).toThrow('2 位小数')
    expect(() => decimalString('12345678901234567.00', '金额', 2, { nonNegative: true })).toThrow('16 位整数')
    expect(decimalString('123.45', '金额', 2, { nonNegative: true })).toBe('123.45')
  })

  it('rejects missing objects and arrays as 400-class validation errors', () => {
    expect(() => objectValue(undefined)).toThrow('必须是对象')
    expect(() => stringArray(undefined, 'executionIds')).toThrow('必须是字符串数组')
  })
})
