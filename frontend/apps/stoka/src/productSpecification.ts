import type { Product } from './types'
import { parseNumeric12Scale3Text } from './businessInputValidation'

export type ProductUnit = { kind: 'measure' | 'package'; name: string }

export const DEFAULT_PRODUCT_UNITS: ProductUnit[] = [
  ...['kg', 'g', '吨'].map((name) => ({ kind: 'measure' as const, name })),
  ...['箱', '桶', '瓶', '袋', '罐', '托盘', '车'].map((name) => ({ kind: 'package' as const, name })),
]

export function normalizeMeasureUnit(unit: string): string {
  const text = unit.normalize('NFKC').trim()
  const aliases: Record<string, string> = { kg: 'kg', 公斤: 'kg', 千克: 'kg', g: 'g', 克: 'g', t: '吨', ton: '吨', 吨: '吨' }
  return aliases[text.toLowerCase()] ?? text
}

export function specificationText(quantity: string, measureUnit: string, packageUnit: string): string {
  if (!quantity || !measureUnit || !packageUnit) return ''
  const text = quantity.includes('.') ? quantity.replace(/0+$/, '').replace(/\.$/, '') : quantity
  return `${text} ${measureUnit}/${packageUnit}`
}

export function productQuantityText(product: Product): string {
  return String(product.package_quantity ?? product.box_weight_kg ?? '')
}

export function productSpecification(product: Product): string {
  return specificationText(productQuantityText(product), product.measure_unit || 'kg', product.package_unit || '箱') || product.specification
}

/** Display-only conversion, matching server precision without silently rounding. */
export function packageWeightPreview(quantity: string, unit: string): { weightKg: number | null; error: string | null } {
  if (!quantity) return { weightKg: null, error: null }
  const parsed = parseNumeric12Scale3Text(quantity, '每包装数值', false)
  if (!parsed.ok) return { weightKg: null, error: parsed.message }
  const normalizedUnit = normalizeMeasureUnit(unit)
  if (!['kg', 'g', '吨'].includes(normalizedUnit)) return { weightKg: null, error: null }
  const [integer, fraction] = parsed.value.split('.')
  const scaled = BigInt(integer) * 1000n + BigInt(fraction)
  if (normalizedUnit === 'g' && scaled % 1000n !== 0n) {
    return { weightKg: null, error: '每包装重量需精确到整克，不能自动舍入' }
  }
  const grams = normalizedUnit === 'g' ? scaled / 1000n : normalizedUnit === '吨' ? scaled * 1000n : scaled
  if (grams > 999999999999n) return { weightKg: null, error: '换算后每包装净重不能超过 999999999.999 kg' }
  if (grams > 2000000000n) return { weightKg: null, error: '每包装净重过大，换算率低于可保存精度' }
  return { weightKg: Number(grams) / 1000, error: null }
}
