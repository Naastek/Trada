/**
 * 共享展示格式化：只按调用方传入的口径（精度、单位、币种、时区）渲染，不推断、不换算、不补零值。
 * 数值按十进制字符串处理，不经过 JS 浮点运算；bigint 视为已按 scale 放大的最小单位。
 */

export const MISSING_VALUE = '—'

/** 可选文本字段统一展示：null / undefined / 空白一律渲染为 `—`，绝不私造「未填写」或静默输出 `0`。 */
export function formatOptionalText(value: string | null | undefined, empty = MISSING_VALUE): string {
  if (value === null || value === undefined) return empty
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : empty
}

/** 字符串按十进制原样处理；bigint 视为已按 scale 放大的最小单位（如分）。 */
export type DecimalInput = string | number | bigint | null | undefined

export interface NumberDisplayOptions {
  /** 小数位，由业务契约决定。 */
  scale: number
  /** 去掉尾随 0（表格同列比较时不要开启）。 */
  trimZeros?: boolean
  /** 去尾 0 时至少保留的小数位，默认 0。 */
  minScale?: number
  /** 千分位，默认开启。 */
  grouping?: boolean
  /** 缺失值文案，默认 `—`。 */
  empty?: string
}

export type DateInput = string | Date | null | undefined

interface ParsedDecimal { negative: boolean; whole: string; fraction: string }

function expandExponent(text: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(text)
  if (!match) return text
  const [, sign, intPart, fracPart = '', exponentText] = match
  const digits = intPart + fracPart
  const point = intPart.length + Number(exponentText)
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`
}

function parseDecimal(value: DecimalInput, scale: number): ParsedDecimal | null {
  if (value === null || value === undefined) return null
  let text: string
  if (typeof value === 'bigint') {
    const negative = value < 0n
    const digits = (negative ? -value : value).toString().padStart(scale + 1, '0')
    return { negative, whole: digits.slice(0, digits.length - scale), fraction: scale ? digits.slice(-scale) : '' }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    text = expandExponent(String(value))
  } else {
    text = value.trim()
  }
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text)
  if (!match || (!match[2] && !match[3])) return null
  return { negative: match[1] === '-', whole: match[2].replace(/^0+(?=\d)/, '') || '0', fraction: match[3] ?? '' }
}

/** 四舍五入（远离零）到 scale 位，纯字符串运算。 */
function roundDecimal(parsed: ParsedDecimal, scale: number): ParsedDecimal {
  const { negative, whole } = parsed
  let fraction = parsed.fraction
  if (fraction.length <= scale) return { negative, whole, fraction: fraction.padEnd(scale, '0') }
  const roundUp = fraction.charCodeAt(scale) >= 53 // '5'
  fraction = fraction.slice(0, scale)
  if (!roundUp) return { negative, whole, fraction }
  const digits = (BigInt(whole + fraction) + 1n).toString().padStart(whole.length + scale, '0')
  return { negative, whole: digits.slice(0, digits.length - scale) || '0', fraction: scale ? digits.slice(-scale) : '' }
}

function isZero(parsed: ParsedDecimal) {
  return /^0*$/.test(parsed.whole) && /^0*$/.test(parsed.fraction)
}

function renderDecimal(parsed: ParsedDecimal, options: NumberDisplayOptions): string {
  const rounded = roundDecimal(parsed, options.scale)
  let fraction = rounded.fraction
  if (options.trimZeros) {
    const minScale = options.minScale ?? 0
    fraction = fraction.replace(/0+$/, '')
    if (fraction.length < minScale) fraction = fraction.padEnd(minScale, '0')
  }
  const whole = options.grouping === false ? rounded.whole : rounded.whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const sign = rounded.negative && !isZero(rounded) ? '-' : ''
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`
}

function assertScale(scale: number) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 20) throw new RangeError(`scale must be an integer between 0 and 20, received ${scale}`)
}

/** 通用十进制数字：`formatDecimal('1234.5', { scale: 2 })` → `1,234.50`。 */
export function formatDecimal(value: DecimalInput, options: NumberDisplayOptions): string {
  assertScale(options.scale)
  const parsed = parseDecimal(value, options.scale)
  return parsed ? renderDecimal(parsed, options) : options.empty ?? MISSING_VALUE
}

export interface MoneyDisplayOptions {
  /** ISO 4217 三字码，必填；缺失或非法时整格显示缺失值，不默认人民币。 */
  currency: string | null | undefined
  /** 小数位，默认 2。 */
  scale?: number
  trimZeros?: boolean
  minScale?: number
  /** `code`（默认）：`1,234.50 USD`；`symbol`：`¥1,234.50`；`none`：币种已写在列头/标签。 */
  currencyDisplay?: 'none' | 'code' | 'symbol'
  empty?: string
}

const symbolCache = new Map<string, string>()
function currencySymbol(currency: string) {
  let symbol = symbolCache.get(currency)
  if (symbol === undefined) {
    symbol = new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).formatToParts(0).find((part) => part.type === 'currency')?.value ?? currency
    symbolCache.set(currency, symbol)
  }
  return symbol
}

/** 金额：负号在币种符号之前（`-¥1,234.50`），币种码后缀（`-1,234.50 USD`）。 */
export function formatMoney(value: DecimalInput, options: MoneyDisplayOptions): string {
  const empty = options.empty ?? MISSING_VALUE
  const currency = options.currency?.trim().toUpperCase() ?? ''
  if (!/^[A-Z]{3}$/.test(currency)) return empty
  const scale = options.scale ?? 2
  assertScale(scale)
  const parsed = parseDecimal(value, scale)
  if (!parsed) return empty
  const text = renderDecimal(parsed, { scale, trimZeros: options.trimZeros, minScale: options.minScale })
  const display = options.currencyDisplay ?? 'code'
  if (display === 'none') return text
  if (display === 'code') return `${text} ${currency}`
  return text.startsWith('-') ? `-${currencySymbol(currency)}${text.slice(1)}` : `${currencySymbol(currency)}${text}`
}

/** 数量：`formatQuantity('12.5', { scale: 3, trimZeros: true, unit: '吨' })` → `12.5 吨`；表格单位写列头时不传 unit。 */
export function formatQuantity(value: DecimalInput, options: NumberDisplayOptions & { unit?: string }): string {
  assertScale(options.scale)
  const parsed = parseDecimal(value, options.scale)
  if (!parsed) return options.empty ?? MISSING_VALUE
  const text = renderDecimal(parsed, options)
  return options.unit ? `${text} ${options.unit}` : text
}

export interface PercentDisplayOptions {
  scale: number
  /** `ratio`：0.125 → 12.5%；`percent`：12.5 → 12.5%。 */
  input: 'ratio' | 'percent'
  trimZeros?: boolean
  empty?: string
}

/** 百分比：数字紧贴 `%`，不分千分位；ratio 输入用十进制移位，不经浮点乘法。 */
export function formatPercent(value: DecimalInput, options: PercentDisplayOptions): string {
  assertScale(options.scale)
  const parsed = parseDecimal(value, options.input === 'ratio' ? options.scale + 2 : options.scale)
  if (!parsed) return options.empty ?? MISSING_VALUE
  const shifted = options.input === 'ratio'
    ? { negative: parsed.negative, whole: (parsed.whole + parsed.fraction.padEnd(2, '0').slice(0, 2)).replace(/^0+(?=\d)/, ''), fraction: parsed.fraction.slice(2) }
    : parsed
  return `${renderDecimal(shifted, { scale: options.scale, trimZeros: options.trimZeros, grouping: false })}%`
}

/** 是否为负值；传 scale 时按展示取整后判断（取整为 0 的不算负）。 */
export function isNegativeDecimal(value: DecimalInput, scale?: number): boolean {
  const parsed = parseDecimal(value, scale ?? 0)
  if (!parsed || !parsed.negative) return false
  return !isZero(scale === undefined ? parsed : roundDecimal(parsed, scale))
}

/**
 * 十进制字符串/数字转为最小单位 bigint（如金额 scale=2 → 分），用于前端对可见行做精确合计：
 * `formatMoney(rows.reduce((sum, row) => sum + (toMinorUnits(row.amount, 2) ?? 0n), 0n), { currency, scale: 2 })`。
 * 缺失、非法或小数位超过 scale（会丢精度）时返回 null，由调用方决定合计显示 `—`。
 */
export function toMinorUnits(value: DecimalInput, scale: number): bigint | null {
  assertScale(scale)
  if (typeof value === 'bigint') return value
  const parsed = parseDecimal(value, scale)
  if (!parsed || /[1-9]/.test(parsed.fraction.slice(scale))) return null
  const minor = BigInt(parsed.whole + parsed.fraction.slice(0, scale).padEnd(scale, '0'))
  return parsed.negative ? -minor : minor
}

export interface CurrencyAmountRow {
  currency: string | null | undefined
  amount: DecimalInput
}

/**
 * 同币种精确求和（返回最小单位 bigint，如 scale=2 → 分）：
 * - 强制要求显式传入 3 字母 ISO 币种，编译期与运行期双重阻止无币种或跨币种直接相加；
 * - 任一行金额缺失或无法按 scale 无损解析时返回 null（绝不静默补 0）。
 */
export function sumSameCurrency<T extends CurrencyAmountRow>(
  rows: readonly T[],
  currency: string,
  scale = 2,
): bigint | null {
  assertScale(scale)
  const expectedCurrency = currency?.trim().toUpperCase() ?? ''
  if (!/^[A-Z]{3}$/.test(expectedCurrency)) {
    throw new RangeError(`sumSameCurrency requires a valid 3-letter ISO currency code, received "${currency}"`)
  }
  let total = 0n
  for (const row of rows) {
    const rowCurrency = row.currency?.trim().toUpperCase() ?? ''
    if (rowCurrency !== expectedCurrency) {
      throw new RangeError(`Cannot sum mixed currencies: expected ${expectedCurrency}, received "${row.currency ?? ''}"`)
    }
    const minor = toMinorUnits(row.amount, scale)
    if (minor === null) return null
    total += minor
  }
  return total
}

const CALENDAR_VALUE = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/
const NAIVE_DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/
const formatterCache = new Map<string, Intl.DateTimeFormat>()

function zonedParts(date: Date, timeZone: string) {
  let formatter = formatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    formatterCache.set(timeZone, formatter)
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]))
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: parts.hour, minute: parts.minute, second: parts.second }
}

/** 带时区偏移的时间点 → 指定时区的各部分；不带偏移的 `YYYY-MM-DD HH:mm[:ss]` 视为服务端给出的墙上时间，原样取用不换算。 */
function dateTimeParts(value: DateInput, timeZone: string) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    const text = value.trim()
    const naive = NAIVE_DATE_TIME.exec(text)
    if (naive) return { date: naive[1], hour: naive[2], minute: naive[3], second: naive[4] ?? '00' }
    if (!text || CALENDAR_VALUE.test(text)) return null
    value = new Date(text)
  }
  return Number.isNaN(value.getTime()) ? null : zonedParts(value, timeZone)
}

export interface DateDisplayOptions {
  /** IANA 时区，必填（如 `Asia/Shanghai`）；只作用于 Date 或带偏移的时间点。 */
  timeZone: string
  /** `day`（默认）：`YYYY-MM-DD`；`month`：`YYYY-MM`。 */
  precision?: 'day' | 'month'
  empty?: string
}

/** 日期 `YYYY-MM-DD` / 月份 `YYYY-MM`。纯日期字符串（`2026-11-29`）按日历值原样显示，不做时区换算。 */
export function formatDate(value: DateInput, options: DateDisplayOptions): string {
  const empty = options.empty ?? MISSING_VALUE
  const month = options.precision === 'month'
  if (typeof value === 'string') {
    const calendar = CALENDAR_VALUE.exec(value.trim())
    if (calendar) return month ? `${calendar[1]}-${calendar[2]}` : calendar[3] ? value.trim() : empty
  }
  const parts = dateTimeParts(value, options.timeZone)
  if (!parts) return empty
  return month ? parts.date.slice(0, 7) : parts.date
}

export interface DateTimeDisplayOptions {
  /** IANA 时区，必填（如 `Asia/Shanghai`）。 */
  timeZone: string
  /** 只用于审计和日志。 */
  seconds?: boolean
  empty?: string
}

/** 日期时间 `YYYY-MM-DD HH:mm`（24 小时制），`seconds` 时追加 `:ss`。 */
export function formatDateTime(value: DateInput, options: DateTimeDisplayOptions): string {
  const parts = dateTimeParts(value, options.timeZone)
  if (!parts) return options.empty ?? MISSING_VALUE
  return `${parts.date} ${parts.hour}:${parts.minute}${options.seconds ? `:${parts.second}` : ''}`
}
