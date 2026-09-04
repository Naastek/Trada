import { badRequest } from '../../shared/errors.js'
import { positiveNumeric12Scale3 } from './inputValidation.js'

const forbiddenMassUnits = new Set(['kg', '公斤', '千克', '吨'])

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
