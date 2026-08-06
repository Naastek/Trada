const INTERNAL_SCALE = 6
const TEN = 10n

function power10(scale: number) {
  return TEN ** BigInt(scale)
}

export class DecimalValue {
  private constructor(readonly units: bigint) {}

  static parse(value: string, options: { field?: string; nonNegative?: boolean; positive?: boolean } = {}) {
    const field = options.field ?? '数值'
    if (typeof value !== 'string' || !/^-?\d+(?:\.\d{1,6})?$/.test(value.trim())) {
      throw new Error(`${field} 必须是最多 6 位小数的十进制字符串`)
    }
    const normalized = value.trim()
    const negative = normalized.startsWith('-')
    const [whole, fraction = ''] = normalized.replace(/^-/, '').split('.')
    const units = BigInt(whole!) * power10(INTERNAL_SCALE) + BigInt(fraction.padEnd(INTERNAL_SCALE, '0'))
    const signed = negative ? -units : units
    if (options.nonNegative && signed < 0n) throw new Error(`${field} 不能为负数`)
    if (options.positive && signed <= 0n) throw new Error(`${field} 必须大于 0`)
    return new DecimalValue(signed)
  }

  static fromUnits(units: bigint) {
    return new DecimalValue(units)
  }

  add(other: DecimalValue) { return new DecimalValue(this.units + other.units) }
  subtract(other: DecimalValue) { return new DecimalValue(this.units - other.units) }

  multiply(other: DecimalValue) {
    const divisor = power10(INTERNAL_SCALE)
    const product = this.units * other.units
    const sign = product < 0n ? -1n : 1n
    const absolute = product < 0n ? -product : product
    return new DecimalValue(sign * ((absolute + divisor / 2n) / divisor))
  }

  divide(other: DecimalValue) {
    if (other.units === 0n) throw new Error('不能除以 0')
    const numerator = this.units * power10(INTERNAL_SCALE)
    const sign = (numerator < 0n) === (other.units < 0n) ? 1n : -1n
    const absoluteNumerator = numerator < 0n ? -numerator : numerator
    const absoluteDenominator = other.units < 0n ? -other.units : other.units
    return new DecimalValue(sign * ((absoluteNumerator + absoluteDenominator / 2n) / absoluteDenominator))
  }

  isGreaterThan(other: DecimalValue) { return this.units > other.units }
  isZero() { return this.units === 0n }

  toString(scale = INTERNAL_SCALE) {
    if (!Number.isInteger(scale) || scale < 0 || scale > INTERNAL_SCALE) throw new Error('无效小数位数')
    const sign = this.units < 0n ? '-' : ''
    let absolute = this.units < 0n ? -this.units : this.units
    if (scale < INTERNAL_SCALE) {
      const divisor = power10(INTERNAL_SCALE - scale)
      absolute = (absolute + divisor / 2n) / divisor
    }
    const base = power10(scale)
    const whole = absolute / base
    if (scale === 0) return `${sign}${whole}`
    const fraction = (absolute % base).toString().padStart(scale, '0')
    return `${sign}${whole}.${fraction}`
  }
}

export function sumDecimals(values: DecimalValue[]) {
  return values.reduce((sum, value) => sum.add(value), DecimalValue.fromUnits(0n))
}

/**
 * Allocates a CNY amount in whole fen. The largest fractional remainders receive
 * the remaining fen; ties are resolved by the caller supplied stable key.
 */
export function allocateMoneyByWeights(
  total: DecimalValue,
  rows: ReadonlyArray<{ key: string; weight: DecimalValue }>,
) {
  if (rows.length === 0) throw new Error('分摊对象不能为空')
  if (total.units < 0n) throw new Error('分摊金额不能为负数')
  if (rows.some((row) => row.weight.units <= 0n)) throw new Error('分摊权重必须大于 0')
  if (new Set(rows.map((row) => row.key)).size !== rows.length) throw new Error('分摊键必须唯一')

  const totalWeight = rows.reduce((sum, row) => sum + row.weight.units, 0n)
  const totalFen = BigInt(total.toString(2).replace('.', ''))
  const shares = rows.map((row) => {
    const numerator = totalFen * row.weight.units
    return { key: row.key, fen: numerator / totalWeight, remainder: numerator % totalWeight }
  })
  let remaining = totalFen - shares.reduce((sum, row) => sum + row.fen, 0n)
  const priority = [...shares].sort((left, right) => {
    if (left.remainder === right.remainder) return left.key.localeCompare(right.key)
    return left.remainder > right.remainder ? -1 : 1
  })
  for (let index = 0; remaining > 0n; index += 1, remaining -= 1n) priority[index % priority.length]!.fen += 1n
  return new Map(shares.map((row) => [row.key, DecimalValue.fromUnits(row.fen * 10_000n).toString(2)]))
}
