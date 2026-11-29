/**
 * 前端金额预览的精确十进制运算：全部用 bigint，不经过 JS 浮点。
 * 结果统一为「分」（bigint），交给 formatAmount 展示；权威金额仍以服务端为准。
 */

/** 中间累加精度：含税/未税换算会产生无限小数，先保留 10 位，合计后再四舍五入到分。 */
const WORKING_SCALE = 10

type Scaled = { units: bigint; scale: number }

function pow10(exponent: number) {
  return 10n ** BigInt(exponent)
}

/** 四舍五入（远离零）的整数除法。 */
export function divideRounded(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator
  const remainder = numerator % denominator
  const absRemainder = remainder < 0n ? -remainder : remainder
  const absDenominator = denominator < 0n ? -denominator : denominator
  if (absRemainder * 2n < absDenominator) return quotient
  return (numerator < 0n) !== (denominator < 0n) ? quotient - 1n : quotient + 1n
}

function parseScaled(value: string | null | undefined): Scaled | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value?.trim() ?? '')
  if (!match) return null
  const fraction = match[3] ?? ''
  const units = BigInt(match[2] + fraction)
  return { units: match[1] ? -units : units, scale: fraction.length }
}

function rescale(value: Scaled, scale: number): bigint {
  return value.scale <= scale ? value.units * pow10(scale - value.scale) : divideRounded(value.units, pow10(value.scale - scale))
}

/** 工作精度（10 位小数）下的数值；用于累加后再 `workingToCents`。 */
export type WorkingAmount = bigint

export function decimalToWorking(value: string | null | undefined): WorkingAmount | null {
  const parsed = parseScaled(value)
  return parsed ? rescale(parsed, WORKING_SCALE) : null
}

/** 将十进制字符串缩放并四舍五入到指定 scale 的整数单位（如 scale=3 对应千分之一吨）。 */
export function decimalToScale(value: string | null | undefined, scale: number): bigint | null {
  const parsed = parseScaled(value)
  return parsed ? rescale(parsed, scale) : null
}

/** 将指定 scale 的整数单位格式化为无千分位定点十进制字符串（如 12345n, scale=2 -> "123.45"）。 */
export function scaleToDecimal(units: bigint, scale: number): string {
  const negative = units < 0n && units !== 0n
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0')
  const whole = digits.slice(0, digits.length - scale) || '0'
  const fraction = scale > 0 ? digits.slice(-scale) : ''
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

export function centsToDecimal(cents: bigint): string {
  return scaleToDecimal(cents, 2)
}

/** 数量 × 单价，保留工作精度。 */
export function multiplyToWorking(left: string | null | undefined, right: string | null | undefined): WorkingAmount | null {
  const a = parseScaled(left)
  const b = parseScaled(right)
  if (!a || !b) return null
  return rescale({ units: a.units * b.units, scale: a.scale + b.scale }, WORKING_SCALE)
}

/** 未税 → 含税：amount × (1 + rate / 100)。 */
export function addTax(amount: WorkingAmount, rate: string): WorkingAmount | null {
  const parsed = parseScaled(rate)
  if (!parsed) return null
  const base = 100n * pow10(parsed.scale)
  return divideRounded(amount * (base + parsed.units), base)
}

/** 含税 → 未税：amount ÷ (1 + rate / 100)。 */
export function removeTax(amount: WorkingAmount, rate: string): WorkingAmount | null {
  const parsed = parseScaled(rate)
  if (!parsed) return null
  const base = 100n * pow10(parsed.scale)
  return divideRounded(amount * base, base + parsed.units)
}

export function workingToCents(amount: WorkingAmount): bigint {
  return divideRounded(amount, pow10(WORKING_SCALE - 2))
}

export function centsToWorking(cents: bigint): WorkingAmount {
  return cents * pow10(WORKING_SCALE - 2)
}
