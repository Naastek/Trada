export type ParsedBusinessInput<T> =
  | { ok: true; value: T }
  | { ok: false; message: string }

export function parseSupplyCycleDayText(rawValue: string): ParsedBusinessInput<number> {
  const parsed = /^(0|[1-9]\d*)$/.test(rawValue) ? Number(rawValue) : Number.NaN
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 365) {
    return { ok: false, message: '必须是 0-365 的整数' }
  }
  return { ok: true, value: parsed }
}

export function parseNumeric12Scale3Text(
  rawValue: string,
  label: string,
  allowZero: boolean,
): ParsedBusinessInput<string> {
  const text = rawValue.trim()
  if (!text) {
    return { ok: false, message: allowZero ? `${label}数字格式不正确` : `${label}必须大于 0` }
  }
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) return { ok: false, message: `${label}数字格式不正确` }
  const fraction = match[3] ?? ''
  if (fraction.length > 3) return { ok: false, message: `${label}最多支持 3 位小数` }
  const integer = match[2].replace(/^0+(?=\d)/, '')
  if (integer.length > 9) return { ok: false, message: `${label}不能超过 999999999.999` }
  const absolute = `${integer}.${fraction.padEnd(3, '0')}`
  const parsed = Number(`${match[1] === '-' ? '-' : ''}${absolute}`)
  if ((!allowZero && parsed <= 0) || (allowZero && parsed < 0)) {
    return { ok: false, message: allowZero ? `${label}不能小于 0` : `${label}必须大于 0` }
  }
  return { ok: true, value: parsed === 0 ? '0.000' : `${parsed < 0 ? '-' : ''}${absolute}` }
}

export function parseNumeric6Scale2Text(
  rawValue: string,
  label: string,
): ParsedBusinessInput<string> {
  const text = rawValue.trim()
  if (text.startsWith('-')) return { ok: false, message: `${label}不能小于 0` }
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) return { ok: false, message: `${label}数字格式不正确` }
  const fraction = match[2] ?? ''
  if (fraction.length > 2) return { ok: false, message: `${label}最多支持 2 位小数` }
  const integer = match[1].replace(/^0+(?=\d)/, '')
  if (integer.length > 4) return { ok: false, message: `${label}不能超过 9999.99` }
  const normalized = `${integer}.${fraction.padEnd(2, '0')}`
  if (Number(normalized) > 9999.99) return { ok: false, message: `${label}不能超过 9999.99` }
  return { ok: true, value: normalized }
}

export function parsePlanningBufferPercentText(rawValue: string): ParsedBusinessInput<string> {
  const parsed = parseNumeric6Scale2Text(rawValue, '预留库存百分比')
  if (!parsed.ok) return parsed
  if (Number(parsed.value) < 100) {
    return { ok: false, message: '预留库存百分比不能小于 100.00' }
  }
  return parsed
}

export function parsePositiveInt32Text(rawValue: string, label: string): ParsedBusinessInput<number> {
  const parsed = /^[1-9]\d*$/.test(rawValue) ? Number(rawValue) : Number.NaN
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 2_147_483_647) {
    return { ok: false, message: `${label}必须是 1-2147483647 的整数` }
  }
  return { ok: true, value: parsed }
}

export function parseOptionalPositiveInt32Text(rawValue: string, label: string): ParsedBusinessInput<number | null> {
  if (rawValue === '') return { ok: true, value: null }
  return parsePositiveInt32Text(rawValue, label)
}
