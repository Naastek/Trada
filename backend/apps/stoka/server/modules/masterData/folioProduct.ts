import { extractFolioProductSpecification } from '@trada/core-db/folio-read'
import { HttpError } from '../../shared/errors.js'
import { positiveNumeric12Scale3 } from '../shared/inputValidation.js'
import { normalizeProductMeasureUnit, normalizeProductPackageUnit, productWeightFromMeasure } from '../shared/productPackaging.js'

export interface FolioProductSpecOverlay {
  specification?: string
  package_unit?: string
  package_quantity?: string
  measure_unit?: string
  box_weight_kg?: string
  box_conversion_rate?: string
}

function parsePositiveWeightInput(weight: unknown): string | null {
  if (typeof weight === 'number') {
    if (!Number.isFinite(weight) || weight <= 0) return null
    return String(weight)
  }
  if (typeof weight === 'string') {
    const trimmed = weight.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed <= 0) return null
    return trimmed
  }
  return null
}

function formatSpecificationFromParts(quantity: string, measureUnit: string, packageUnit: string): string {
  const trimmedQty = quantity.includes('.') ? quantity.replace(/\.?0+$/, '') : quantity
  return `${trimmedQty} ${measureUnit}/${packageUnit}`
}

export function resolveFolioProductSpecOverlay(fields: Record<string, unknown>): FolioProductSpecOverlay {
  const overlay: FolioProductSpecOverlay = {}
  const weightInput = parsePositiveWeightInput(fields['每包装净重'])
  const rawUnit = fields['净重单位']
  const rawPackageUnit = fields['包装单位']

  let measureUnit: string | undefined
  let packageQuantity: string | undefined
  let boxWeightKg: string | undefined
  let boxConversionRate: string | undefined
  let normalizedPackageUnit: string | undefined

  if (weightInput !== null && typeof rawUnit === 'string' && rawUnit.trim()) {
    try {
      measureUnit = normalizeProductMeasureUnit(rawUnit)
      packageQuantity = positiveNumeric12Scale3(weightInput, '每包装数值')
      const kilograms = productWeightFromMeasure(packageQuantity, measureUnit)
      if (kilograms !== null) {
        const rate = Number((1000 / Number(kilograms)).toFixed(3))
        if (Number.isFinite(rate) && rate > 0) {
          boxWeightKg = kilograms
          boxConversionRate = positiveNumeric12Scale3(rate.toFixed(3), '箱规换算率')
        }
      }
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 400) throw error
    }
  }

  if (typeof rawPackageUnit === 'string' && rawPackageUnit.trim()) {
    try {
      normalizedPackageUnit = normalizeProductPackageUnit(rawPackageUnit, '')
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 400) throw error
    }
  }

  if (measureUnit) overlay.measure_unit = measureUnit
  if (packageQuantity) overlay.package_quantity = packageQuantity
  if (normalizedPackageUnit) overlay.package_unit = normalizedPackageUnit
  if (boxWeightKg && boxConversionRate) {
    overlay.box_weight_kg = boxWeightKg
    overlay.box_conversion_rate = boxConversionRate
  }

  if (packageQuantity && measureUnit && normalizedPackageUnit) {
    overlay.specification = formatSpecificationFromParts(packageQuantity, measureUnit, normalizedPackageUnit)
  } else {
    const fallbackSpec = extractFolioProductSpecification(fields)
    if (fallbackSpec) {
      overlay.specification = fallbackSpec
    }
  }

  return overlay
}

export function folioProductPackaging(fields: Record<string, unknown>) {
  const weightInput = parsePositiveWeightInput(fields['每包装净重'])
  const unit = fields['净重单位']
  const packageUnit = fields['包装单位']
  const missingFields: string[] = []
  let kilograms: string | null = null
  let measureUnit: string | undefined
  let normalizedPackageUnit: string | undefined
  try {
    if (weightInput !== null && typeof unit === 'string') {
      measureUnit = normalizeProductMeasureUnit(unit)
      kilograms = productWeightFromMeasure(weightInput, measureUnit)
    }
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 400) throw error
  }
  if (kilograms === null || Number((1000 / Number(kilograms)).toFixed(3)) <= 0) {
    missingFields.push('可精确表示吨制及换算率的每包装净重/净重单位（在 Folio 维护）')
  }
  try {
    normalizedPackageUnit = normalizeProductPackageUnit(packageUnit, '')
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 400) throw error
    missingFields.push('有效的包装单位（在 Folio 维护）')
  }
  return {
    missingFields,
    configuration: { packageQuantity: weightInput ?? '', measureUnit, packageUnit: normalizedPackageUnit },
  }
}
