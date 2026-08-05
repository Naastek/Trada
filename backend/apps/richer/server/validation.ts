import { HttpError } from './httpError.js'

export function objectValue(value: unknown, field = '请求体'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `${field} 必须是对象`)
  return value as Record<string, unknown>
}

export function stringValue(value: unknown, field: string, options: { required?: boolean; max?: number } = {}) {
  if (value === undefined || value === null || value === '') {
    if (options.required !== false) throw new HttpError(400, `${field} 不能为空`)
    return undefined
  }
  if (typeof value !== 'string') throw new HttpError(400, `${field} 必须是字符串`)
  const result = value.trim()
  if (!result && options.required !== false) throw new HttpError(400, `${field} 不能为空`)
  if (result.length > (options.max ?? 200)) throw new HttpError(400, `${field} 过长`)
  return result || undefined
}

export function enumValue<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new HttpError(400, `${field} 无效`)
  return value as T
}

export function stringArray(value: unknown, field: string) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry.trim())) throw new HttpError(400, `${field} 必须是字符串数组`)
  return value.map((entry) => entry.trim())
}

export function decimalString(value: unknown, field: string, scale: number, options: { positive?: boolean; nonNegative?: boolean; precision?: number } = {}) {
  if (typeof value !== 'string') throw new HttpError(400, `${field} 必须是十进制字符串`)
  const precision = options.precision ?? 18
  const integerDigits = precision - scale
  const pattern = new RegExp(`^-?\\d{1,${integerDigits}}(?:\\.\\d{1,${scale}})?$`)
  const normalized = value.trim()
  if (!pattern.test(normalized)) throw new HttpError(400, `${field} 最多 ${integerDigits} 位整数和 ${scale} 位小数`)
  if (options.positive && /^-?0(?:\.0+)?$/.test(normalized)) throw new HttpError(400, `${field} 必须大于 0`)
  if ((options.positive || options.nonNegative) && normalized.startsWith('-')) throw new HttpError(400, `${field} 不能为负数`)
  return normalized
}

export function dateString(value: unknown, field: string) {
  const date = stringValue(value, field, { max: 10 })!
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) throw new HttpError(400, `${field} 必须是有效日期`)
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3])
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) throw new HttpError(400, `${field} 必须是有效日期`)
  return date
}

export function integerValue(value: unknown, field: string, min: number, max: number) {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new HttpError(400, `${field} 无效`)
  return value as number
}
