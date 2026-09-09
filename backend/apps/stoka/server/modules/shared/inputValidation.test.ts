import { describe, expect, it } from 'vitest'
import {
  nonNegativeNumeric6Scale2,
  nonNegativeNumeric12Scale3,
  optionalCalendarDate,
  planAmplificationPercent,
  positiveNumeric12Scale3,
  requiredCalendarDate,
  supplyCycleDay,
} from './inputValidation.js'

describe('numeric(12,3) input validation', () => {
  it('normalizes valid positive and non-negative decimal inputs without rounding', () => {
    expect(positiveNumeric12Scale3('00012.3', '数量')).toBe('12.300')
    expect(nonNegativeNumeric12Scale3('0', '库存')).toBe('0.000')
    expect(nonNegativeNumeric12Scale3('999999999.999', '库存')).toBe('999999999.999')
  })

  it.each([
    ['1.0001', /最多支持 3 位小数/],
    ['1000000000', /不能超过/],
    ['Infinity', /数字格式不正确/],
    ['NaN', /数字格式不正确/],
    [Number.POSITIVE_INFINITY, /数字格式不正确/],
  ])('rejects invalid numeric(12,3) input %j', (value, message) => {
    expect(() => nonNegativeNumeric12Scale3(value, '库存')).toThrow(message)
  })

  it('applies field-specific sign constraints', () => {
    expect(() => nonNegativeNumeric12Scale3('-0.001', '库存')).toThrow(/不能小于 0/)
    expect(() => positiveNumeric12Scale3('0', '数量')).toThrow(/必须大于 0/)
  })

  it('rejects non-scalar numeric(12,3) inputs instead of coercing singleton arrays', () => {
    for (const value of [true, false, null, [], [1], ['0.017'], {}]) {
      expect(() => positiveNumeric12Scale3(value, '数量')).toThrow()
    }
  })

  it('accepts only string or internal Date calendar values and rejects JSON non-scalars', () => {
    expect(requiredCalendarDate('2026-07-11', '日期')).toBe('2026-07-11')
    expect(requiredCalendarDate(new Date('2026-07-11T00:00:00.000Z'), '日期')).toBe('2026-07-11')
    expect(optionalCalendarDate(undefined, '日期')).toBeNull()
    expect(optionalCalendarDate('', '日期')).toBeNull()
    for (const value of [null, true, false, 20260711, [], ['2026-07-11'], {}]) {
      expect(() => requiredCalendarDate(value, '日期')).toThrow('日期必须是有效的 YYYY-MM-DD 日期')
      expect(() => optionalCalendarDate(value, '日期')).toThrow('日期必须是有效的 YYYY-MM-DD 日期')
    }
  })

  it('accepts only finite numbers or canonical decimal integer strings for supply-cycle days', () => {
    expect(supplyCycleDay(0, '周期')).toBe(0)
    expect(supplyCycleDay(365, '周期')).toBe(365)
    expect(supplyCycleDay('0', '周期')).toBe(0)
    expect(supplyCycleDay('365', '周期')).toBe(365)
    for (const value of [true, false, null, [], {}, '01', '+1', '1.0', '1e2', ' 1 ', Number.NaN]) {
      expect(() => supplyCycleDay(value, '周期')).toThrow('周期必须是 0-365 的整数')
    }
  })

  it('validates non-negative numeric(6,2) values exactly without scientific notation or rounding', () => {
    expect(nonNegativeNumeric6Scale2('0', '计划放大比例')).toBe('0.00')
    expect(nonNegativeNumeric6Scale2('120', '计划放大比例')).toBe('120.00')
    expect(nonNegativeNumeric6Scale2('9999.99', '计划放大比例')).toBe('9999.99')
    for (const value of ['120.001', '10000', '1e2', 'Infinity', Number.POSITIVE_INFINITY, true, null]) {
      expect(() => nonNegativeNumeric6Scale2(value, '计划放大比例')).toThrow()
    }
  })

  it('enforces the planning-buffer business range from 100.00 through 9999.99', () => {
    expect(planAmplificationPercent('100', '计划放大比例')).toBe('100.00')
    expect(planAmplificationPercent('9999.99', '计划放大比例')).toBe('9999.99')
    for (const value of ['99.99', '0', 99.999, '10000']) {
      expect(() => planAmplificationPercent(value, '计划放大比例')).toThrow()
    }
  })
})
