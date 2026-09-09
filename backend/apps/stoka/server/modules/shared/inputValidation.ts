import { parseDateOnly } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'

const numeric12Scale3Maximum = '999999999.999'
const numeric6Scale2Maximum = '9999.99'
const postgresInt32Maximum = 2_147_483_647

type Numeric12Scale3Constraint = 'positive' | 'non_negative'

function numeric12Scale3(value: unknown, label: string, constraint: Numeric12Scale3Constraint): string {
  if ((typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'number' && !Number.isFinite(value))) {
    badRequest(`${label}数字格式不正确`)
  }
  if (value === undefined || value === null || String(value).trim() === '') {
    badRequest(constraint === 'positive' ? `${label}必须大于 0` : `${label}数字格式不正确`)
  }

  const text = String(value).trim()
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) {
    badRequest(`${label}数字格式不正确`)
  }

  const fraction = match[3] ?? ''
  if (fraction.length > 3) {
    badRequest(`${label}最多支持 3 位小数`)
  }

  const integer = match[2].replace(/^0+(?=\d)/, '')
  if (integer.length > 9) {
    badRequest(`${label}不能超过 ${numeric12Scale3Maximum}`)
  }

  const absolute = `${integer}.${fraction.padEnd(3, '0')}`
  const parsed = Number(`${match[1] === '-' ? '-' : ''}${absolute}`)
  if (!Number.isFinite(parsed)) {
    badRequest(`${label}数字格式不正确`)
  }
  if (constraint === 'positive' && parsed <= 0) {
    badRequest(`${label}必须大于 0`)
  }
  if (constraint === 'non_negative' && parsed < 0) {
    badRequest(`${label}不能小于 0`)
  }
  return parsed === 0 ? '0.000' : `${parsed < 0 ? '-' : ''}${absolute}`
}

export function requiredCalendarDate(value: unknown, label: string): string {
  if (typeof value !== 'string' && !(value instanceof Date)) {
    badRequest(`${label}必须是有效的 YYYY-MM-DD 日期`)
  }
  const parsed = parseDateOnly(value)
  if (!parsed) {
    badRequest(`${label}必须是有效的 YYYY-MM-DD 日期`)
  }
  return parsed
}

export function optionalCalendarDate(value: unknown, label: string): string | null {
  if (value === undefined || (typeof value === 'string' && value.trim() === '')) return null
  return requiredCalendarDate(value, label)
}

export function positiveNumeric12Scale3(value: unknown, label: string): string {
  return numeric12Scale3(value, label, 'positive')
}

export function positiveNumeric12Scale3Number(value: unknown, label: string): number {
  return Number(positiveNumeric12Scale3(value, label))
}

export function nonNegativeNumeric12Scale3(value: unknown, label: string): string {
  return numeric12Scale3(value, label, 'non_negative')
}

export function nonNegativeNumeric12Scale3Number(value: unknown, label: string): number {
  return Number(nonNegativeNumeric12Scale3(value, label))
}

export function supplyCycleDay(value: unknown, label: string): number {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)
      ? Number(value)
      : Number.NaN
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 365) {
    badRequest(`${label}必须是 0-365 的整数`)
  }
  return parsed
}

export function nonNegativeNumeric6Scale2(value: unknown, label: string): string {
  if (typeof value !== 'string' && typeof value !== 'number') {
    badRequest(`${label}数字格式不正确`)
  }
  const text = String(value)
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) badRequest(`${label}数字格式不正确`)
  const fraction = match[2] ?? ''
  if (fraction.length > 2) badRequest(`${label}最多支持 2 位小数`)
  const integer = match[1].replace(/^0+(?=\d)/, '')
  if (integer.length > 4) badRequest(`${label}不能超过 ${numeric6Scale2Maximum}`)
  const normalized = `${integer}.${fraction.padEnd(2, '0')}`
  if (!Number.isFinite(Number(normalized)) || Number(normalized) > Number(numeric6Scale2Maximum)) {
    badRequest(`${label}不能超过 ${numeric6Scale2Maximum}`)
  }
  return normalized
}

export function planAmplificationPercent(value: unknown, label: string): string {
  const normalized = nonNegativeNumeric6Scale2(value, label)
  if (Number(normalized) < 100) {
    badRequest(`${label}不能小于 100.00`)
  }
  return normalized
}

export function nullablePositiveInt32(value: unknown, label: string): number | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^[1-9]\d*$/.test(value)
      ? Number(value)
      : Number.NaN
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > postgresInt32Maximum) {
    badRequest(`${label}必须是 1-${postgresInt32Maximum} 的整数`)
  }
  return parsed
}
