import { HttpError } from '../httpError.js'

/** Canonical units used by the Folio SKU contract. `MT` means metric tonne. */
export const CONTENT_UNITS = ['kg', 'g', 'MT', 'mL', 'L'] as const
export const NET_WEIGHT_UNITS = ['g', 'kg', 'MT'] as const

export type ContentUnit = (typeof CONTENT_UNITS)[number]
export type NetWeightUnit = (typeof NET_WEIGHT_UNITS)[number]

export interface SkuPackagingInput {
  contentAmount: unknown
  contentUnit: unknown
  packageUnit: unknown
  netWeightAmount: unknown
  netWeightUnit: unknown
}

export interface NormalizedSkuPackaging {
  contentAmount: number | null
  contentUnit: ContentUnit | null
  packageUnit: string | null
  netWeightAmount: number | null
  netWeightUnit: NetWeightUnit | null
  /** Comparable mass only. Capacity never implies a mass without evidence. */
  netWeightKg: number | null
  specification: string
}

const SCALE = 1_000n
const MAX_SCALE3 = 999_999_999_999n
const MAX_NORMALIZED_KG_GRAMS = 999_999_999_999n

type PositiveScale3 = { scaled: bigint; value: number }

function invalid(message: string): never {
  throw new HttpError(400, message)
}

function optional(value: unknown): value is null | undefined {
  return value === null || value === undefined
}

function canonicalUnit(value: unknown, label: string, allowed: readonly string[]): string {
  if (typeof value !== 'string') invalid(`${label}选项无效`)
  const text = value.normalize('NFKC').trim()
  const aliases: Record<string, string> = {
    kg: 'kg', '公斤': 'kg', '千克': 'kg',
    g: 'g', '克': 'g',
    mt: 'MT', t: 'MT', ton: 'MT', tonne: 'MT', '吨': 'MT',
    ml: 'mL', l: 'L',
  }
  const normalized = aliases[text.toLowerCase()] ?? text
  if (!allowed.includes(normalized)) invalid(`${label}选项无效`)
  return normalized
}

export function normalizeContentUnit(value: unknown): ContentUnit {
  return canonicalUnit(value, '计量单位', CONTENT_UNITS) as ContentUnit
}

export function normalizeNetWeightUnit(value: unknown): NetWeightUnit {
  return canonicalUnit(value, '净重单位', NET_WEIGHT_UNITS) as NetWeightUnit
}

/**
 * Keep the same positive numeric(12,3) boundary used by Stoka's packaging
 * data. Reading the decimal text before doing arithmetic avoids binary
 * rounding turning a verified gram value into a different value.
 */
export function parsePositiveScale3(value: unknown, label: string): PositiveScale3 {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(`${label}必须是大于 0 的数字`)
  const text = String(value)
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) invalid(`${label}最多支持 3 位小数`)
  const fraction = match[2] ?? ''
  if (fraction.length > 3) invalid(`${label}最多支持 3 位小数`)
  const integer = match[1].replace(/^0+(?=\d)/, '')
  const scaled = BigInt(integer) * SCALE + BigInt(fraction.padEnd(3, '0'))
  if (scaled <= 0n) invalid(`${label}必须大于 0`)
  if (scaled > MAX_SCALE3) invalid(`${label}不能超过 999999999.999`)
  return { scaled, value: Number(scaled) / Number(SCALE) }
}

function formatScale3(scaled: bigint): string {
  const integer = scaled / SCALE
  const fraction = String(scaled % SCALE).padStart(3, '0').replace(/0+$/, '')
  return fraction ? `${integer}.${fraction}` : String(integer)
}

function gramsFor(amount: PositiveScale3, unit: NetWeightUnit): bigint {
  if (unit === 'kg') return amount.scaled
  if (unit === 'MT') return amount.scaled * SCALE
  if (amount.scaled % SCALE !== 0n) {
    invalid('重量必须精确到整克，不能舍入换算')
  }
  return amount.scaled / SCALE
}

function normalizedKg(grams: bigint): number {
  if (grams > MAX_NORMALIZED_KG_GRAMS) invalid('换算后每包装净重不能超过 999999999.999 kg')
  return Number(grams) / Number(SCALE)
}

function assertPaired(amount: unknown, unit: unknown, amountLabel: string, unitLabel: string): void {
  if (optional(amount) !== optional(unit)) {
    invalid(optional(amount) ? `${amountLabel}为空时${unitLabel}也必须为空` : `${amountLabel}必须选择${unitLabel}`)
  }
}

function massUnit(unit: ContentUnit): unit is NetWeightUnit {
  return unit === 'g' || unit === 'kg' || unit === 'MT'
}

/**
 * Normalizes the user-maintained packaging facts. The generated specification
 * is metadata, never an independently editable source of packaging facts.
 */
export function normalizeSkuPackaging(input: SkuPackagingInput): NormalizedSkuPackaging {
  assertPaired(input.contentAmount, input.contentUnit, '每包装净含量', '计量单位')
  assertPaired(input.netWeightAmount, input.netWeightUnit, '每包装净重', '净重单位')

  const contentAmount = optional(input.contentAmount) ? null : parsePositiveScale3(input.contentAmount, '每包装净含量')
  const contentUnit = optional(input.contentUnit) ? null : normalizeContentUnit(input.contentUnit)
  const netWeightAmount = optional(input.netWeightAmount) ? null : parsePositiveScale3(input.netWeightAmount, '每包装净重')
  const netWeightUnit = optional(input.netWeightUnit) ? null : normalizeNetWeightUnit(input.netWeightUnit)
  const packageUnit = optional(input.packageUnit) ? null : String(input.packageUnit)

  let equivalentNetWeightGrams: bigint | null = null
  if (contentAmount && contentUnit && massUnit(contentUnit)) {
    equivalentNetWeightGrams = gramsFor(contentAmount, contentUnit)
    normalizedKg(equivalentNetWeightGrams)
  }

  let suppliedNetWeightGrams: bigint | null = null
  if (netWeightAmount && netWeightUnit) {
    suppliedNetWeightGrams = gramsFor(netWeightAmount, netWeightUnit)
    normalizedKg(suppliedNetWeightGrams)
  }
  if (equivalentNetWeightGrams !== null && suppliedNetWeightGrams !== null && equivalentNetWeightGrams !== suppliedNetWeightGrams) {
    invalid('每包装净重与每包装净含量换算结果不一致')
  }

  // A mass content is itself reliable net-weight evidence. Preserve the chosen
  // unit instead of inventing a display conversion; capacity needs explicit
  // independently supplied weight because density is not a default fact.
  const derivedNetWeight = netWeightAmount === null && contentAmount && contentUnit && massUnit(contentUnit)
    ? { amount: contentAmount, unit: contentUnit }
    : null
  const finalNetWeightAmount = netWeightAmount ?? derivedNetWeight?.amount ?? null
  const finalNetWeightUnit = netWeightUnit ?? derivedNetWeight?.unit ?? null
  const grams = suppliedNetWeightGrams ?? equivalentNetWeightGrams
  const specification = contentAmount && contentUnit
    ? `${formatScale3(contentAmount.scaled)} ${contentUnit}${packageUnit ? `/${packageUnit}` : ''}`
    : '待完善规格'

  return {
    contentAmount: contentAmount?.value ?? null,
    contentUnit,
    packageUnit,
    netWeightAmount: finalNetWeightAmount?.value ?? null,
    netWeightUnit: finalNetWeightUnit,
    netWeightKg: grams === null ? null : normalizedKg(grams),
    specification,
  }
}
