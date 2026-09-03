import { describe, expect, it } from 'vitest'
import {
  parseNumeric12Scale3Text,
  parseNumeric6Scale2Text,
  parseOptionalPositiveInt32Text,
  parsePlanningBufferPercentText,
  parsePositiveInt32Text,
  parseSupplyCycleDayText,
} from './businessInputValidation'

describe('business input validation', () => {
  it.each(['0', '365'])('accepts bounded shipment stage day value %s', (value) => {
    expect(parseSupplyCycleDayText(value)).toEqual({ ok: true, value: Number(value) })
  })

  it.each(['-1', '1.5', '366', 'Infinity', '', '01', '+1', '1.0', '1e2', ' 1 '])('rejects shipment stage day value %j', (value) => {
    expect(parseSupplyCycleDayText(value)).toEqual({ ok: false, message: '必须是 0-365 的整数' })
  })

  it('rejects precision and range overflow without rounding numeric(12,3) input', () => {
    expect(parseNumeric12Scale3Text('1.0001', '数量吨', false)).toEqual({ ok: false, message: '数量吨最多支持 3 位小数' })
    expect(parseNumeric12Scale3Text('1000000000', '数量吨', false)).toEqual({ ok: false, message: '数量吨不能超过 999999999.999' })
    expect(parseNumeric12Scale3Text('Infinity', '数量吨', false)).toEqual({ ok: false, message: '数量吨数字格式不正确' })
    expect(parseNumeric12Scale3Text('0', '数量吨', false)).toEqual({ ok: false, message: '数量吨必须大于 0' })
    expect(parseNumeric12Scale3Text('-1', '数量吨', false)).toEqual({ ok: false, message: '数量吨必须大于 0' })
    expect(parseNumeric12Scale3Text('12.3', '数量吨', false)).toEqual({ ok: true, value: '12.300' })
  })

  it('validates planning percentages as exact numeric(6,2) input', () => {
    expect(parseNumeric6Scale2Text('120', '计划放大比例')).toEqual({ ok: true, value: '120.00' })
    expect(parseNumeric6Scale2Text('9999.99', '计划放大比例')).toEqual({ ok: true, value: '9999.99' })
    expect(parseNumeric6Scale2Text('120.001', '计划放大比例')).toEqual({ ok: false, message: '计划放大比例最多支持 2 位小数' })
    expect(parseNumeric6Scale2Text('10000', '计划放大比例')).toEqual({ ok: false, message: '计划放大比例不能超过 9999.99' })
    expect(parseNumeric6Scale2Text('1e2', '计划放大比例')).toEqual({ ok: false, message: '计划放大比例数字格式不正确' })
    expect(parseNumeric6Scale2Text('-1', '计划放大比例')).toEqual({ ok: false, message: '计划放大比例不能小于 0' })
  })

  it('enforces the planning buffer business range', () => {
    expect(parsePlanningBufferPercentText('100')).toEqual({ ok: true, value: '100.00' })
    expect(parsePlanningBufferPercentText('9999.99')).toEqual({ ok: true, value: '9999.99' })
    expect(parsePlanningBufferPercentText('99.99')).toEqual({ ok: false, message: '预留库存百分比不能小于 100.00' })
  })

  it('validates required and optional positive int32 fields', () => {
    expect(parsePositiveInt32Text('1', '箱数')).toEqual({ ok: true, value: 1 })
    expect(parsePositiveInt32Text('2147483647', '箱数')).toEqual({ ok: true, value: 2147483647 })
    expect(parsePositiveInt32Text('1.5', '箱数')).toEqual({ ok: false, message: '箱数必须是 1-2147483647 的整数' })
    expect(parsePositiveInt32Text('2147483648', '箱数')).toEqual({ ok: false, message: '箱数必须是 1-2147483647 的整数' })
    expect(parseOptionalPositiveInt32Text('', '保质期天数')).toEqual({ ok: true, value: null })
    expect(parseOptionalPositiveInt32Text('365', '保质期天数')).toEqual({ ok: true, value: 365 })
  })
})
