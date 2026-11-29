import {
  formatDate,
  formatDateTime,
  formatDecimal,
  formatMoney,
  formatQuantity,
  MISSING_VALUE,
  toMinorUnits,
  type DateInput,
  type DecimalInput,
} from '@trada/ui/format'

export const PACTA_TIME_ZONE = 'Asia/Shanghai'

/** 合同与费用金额：显式传入三字 ISO 币种，缺失或非法币种时统一渲染 `—`，禁止默认回退 CNY。 */
export function formatPactaMoney(
  amount: DecimalInput,
  currency: string | null | undefined,
): string {
  return formatMoney(amount, { currency })
}

/** 包装数量（箱/桶/袋/件）：整数千分位展示。 */
export function formatBoxQty(boxes: DecimalInput, unit = '箱'): string {
  return formatQuantity(boxes, { scale: 0, unit })
}

/** 重量吨数：最多 3 位小数、去尾零、带千分位。 */
export function formatTonQty(
  tons: DecimalInput,
  options?: { withUnit?: boolean },
): string {
  const withUnit = options?.withUnit ?? true
  return formatQuantity(tons, {
    scale: 3,
    trimZeros: true,
    unit: withUnit ? '吨' : undefined,
  })
}

/** 包装数量与吨位双单位并列：`1,200 箱 / 19.2 吨`。 */
export function formatQtyPair(
  boxes: DecimalInput,
  tons: DecimalInput,
  unit = '箱',
): string {
  const b = boxes != null ? formatBoxQty(boxes, unit) : MISSING_VALUE
  const t = tons != null ? formatTonQty(tons) : MISSING_VALUE
  if (b !== MISSING_VALUE && t !== MISSING_VALUE) return `${b} / ${t}`
  if (b !== MISSING_VALUE) return b
  if (t !== MISSING_VALUE) return t
  return MISSING_VALUE
}

/** 业务日期（上海时区 `YYYY-MM-DD`）。 */
export function formatPactaDate(value: DateInput): string {
  return formatDate(value, { timeZone: PACTA_TIME_ZONE })
}

/** 业务日期时间（上海时区 `YYYY-MM-DD HH:mm[:ss]`）。 */
export function formatPactaDateTime(
  value: DateInput,
  options?: { seconds?: boolean },
): string {
  return formatDateTime(value, {
    timeZone: PACTA_TIME_ZONE,
    seconds: options?.seconds,
  })
}

function parseRoundedMinorUnits(value: DecimalInput, scale: number): bigint | null {
  if (typeof value === 'bigint') return value
  const normalized = formatDecimal(value, { scale, grouping: false })
  if (normalized === MISSING_VALUE) return null
  return toMinorUnits(normalized, scale)
}

export interface SplitFreightPreview {
  bizMilli: bigint
  extMilli: bigint
  bizMinor: bigint
  extMinor: bigint
}

/**
 * 整车运费拼车分摊预览：在整数分（scale=2）与毫吨（scale=3）上精确运算，
 * 并通过 `grossMinor - extMinor` 严格闭合整车总运费，消除二进制浮点尾差。
 */
export function computeSplitFreightPreview(
  grossAmount: string,
  bizTonnage: DecimalInput,
  extTonnage: DecimalInput,
  includeExternal: boolean,
): SplitFreightPreview | null {
  const grossMinor = parseRoundedMinorUnits(grossAmount, 2)
  if (grossMinor === null || grossMinor <= 0n) return null

  const rawBizMilli = parseRoundedMinorUnits(bizTonnage, 3) ?? 0n
  const bizMilli = rawBizMilli > 0n ? rawBizMilli : 0n

  const rawExtMilli = includeExternal ? (parseRoundedMinorUnits(extTonnage || '0', 3) ?? 0n) : 0n
  const extMilli = rawExtMilli > 0n ? rawExtMilli : 0n

  const totalMilli = bizMilli + extMilli
  if (totalMilli <= 0n) return null

  const extMinor =
    extMilli > 0n ? (grossMinor * extMilli * 2n + totalMilli) / (2n * totalMilli) : 0n
  const bizMinor = grossMinor - extMinor

  return {
    bizMilli,
    extMilli,
    bizMinor,
    extMinor,
  }
}
