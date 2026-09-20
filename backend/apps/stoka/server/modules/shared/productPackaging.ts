import { badRequest } from '../../shared/errors.js'
import { positiveNumeric12Scale3 } from './inputValidation.js'

const forbiddenMassUnits = new Set(['kg', '公斤', '千克', 'g', '克', 't', 'ton', '吨'])

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f
  })
}

/**
 * The package label is SKU master data (箱、桶等), not a mass unit.  Keeping it
 * separate from box_weight_kg lets existing quantity storage remain compatible.
 */
export function normalizeProductPackageUnit(value: unknown, fallback = '箱'): string {
  if (value !== undefined && value !== null && typeof value !== 'string') badRequest('产品包装单位必须是文本')
  const raw = value === undefined || value === null || String(value).trim() === '' ? fallback : value
  const unit = String(raw).normalize('NFKC').trim()
  if (!unit) badRequest('产品包装单位不能为空')
  if (hasControlCharacter(unit)) badRequest('产品包装单位不能包含控制字符')
  if (Array.from(unit).length > 12) badRequest('产品包装单位不能超过 12 个字符')
  if (forbiddenMassUnits.has(unit.toLowerCase())) {
    badRequest('产品包装单位不能使用 kg、公斤、千克或吨')
  }
  return unit
}

export function normalizeProductMeasureUnit(value: unknown): string {
  if (typeof value !== 'string') badRequest('计量单位必须是文本')
  const unit = value.normalize('NFKC').trim()
  if (!unit || hasControlCharacter(unit) || Array.from(unit).length > 12) badRequest('计量单位须为 1–12 个字符且不能包含控制字符')
  const aliases: Record<string, string> = { kg: 'kg', '公斤': 'kg', '千克': 'kg', g: 'g', '克': 'g', mt: '吨', t: '吨', ton: '吨', '吨': '吨' }
  return aliases[unit.toLowerCase()] ?? unit
}

/** The persisted kg value has gram precision; never round a new specification. */
export function productWeightFromMeasure(quantity: unknown, measureUnit: string): string | null {
  const normalized = positiveNumeric12Scale3(quantity, '每包装数值')
  const [integer, fraction] = normalized.split('.')
  const units = BigInt(integer) * 1000n + BigInt(fraction)
  const unit = normalizeProductMeasureUnit(measureUnit)
  let grams: bigint
  if (unit === 'kg') grams = units
  else if (unit === '吨') grams = units * 1000n
  else if (unit === 'g') {
    if (units % 1000n !== 0n) badRequest('每包装重量必须精确到整克，不能舍入换算')
    grams = units / 1000n
  } else return null
  return positiveNumeric12Scale3(`${grams / 1000n}.${String(grams % 1000n).padStart(3, '0')}`, '每包装重量（kg）')
}

export function assertProductWeightConfigured(product: { box_weight_kg: unknown }): void {
  if (product.box_weight_kg === null || product.box_weight_kg === undefined || product.box_weight_kg === '') {
    badRequest('产品重量换算待配置，当前计量单位不能参与库存、计划或订单计算')
  }
  positiveNumeric12Scale3(product.box_weight_kg, '产品每包装重量')
}

export function productPackageUnit(product: { package_unit?: unknown }): string {
  return normalizeProductPackageUnit(product.package_unit, '箱')
}

export function packageQuantityLabel(prefix: string, product: { package_unit?: unknown }): string {
  return `${prefix}包装数量（${productPackageUnit(product)}）`
}

/** Reject a Feishu conversion that was calculated against an older SKU package spec. */
export function assertExpectedProductPackaging(
  input: { expectedPackageUnit?: unknown; expectedPackageWeightKg?: unknown },
  product: { package_unit?: unknown; box_weight_kg: unknown },
): void {
  if (input.expectedPackageUnit !== undefined) {
    const expectedUnit = normalizeProductPackageUnit(input.expectedPackageUnit)
    if (expectedUnit !== productPackageUnit(product)) {
      badRequest('产品包装规格已变更，请重新从飞书预览并同步')
    }
  }
  if (input.expectedPackageWeightKg !== undefined) {
    const expectedWeight = positiveNumeric12Scale3(input.expectedPackageWeightKg, '飞书读取的每包装重量')
    const currentWeight = positiveNumeric12Scale3(product.box_weight_kg, '产品每包装重量')
    if (expectedWeight !== currentWeight) {
      badRequest('产品包装规格已变更，请重新从飞书预览并同步')
    }
  }
}
