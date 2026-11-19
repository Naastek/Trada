import { HttpError } from '../../shared/errors.js'
import { normalizeProductMeasureUnit, normalizeProductPackageUnit, productWeightFromMeasure } from '../shared/productPackaging.js'

export function folioProductPackaging(fields: Record<string, unknown>) {
  const weight = fields['每包装净重']
  const unit = fields['净重单位']
  const packageUnit = fields['包装单位']
  const missingFields: string[] = []
  let kilograms: string | null = null
  let measureUnit: string | undefined
  let normalizedPackageUnit: string | undefined
  try {
    if (typeof weight === 'number' && Number.isFinite(weight) && weight > 0 && typeof unit === 'string') {
      measureUnit = normalizeProductMeasureUnit(unit)
      kilograms = productWeightFromMeasure(String(weight), measureUnit)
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
    configuration: { packageQuantity: String(weight ?? ''), measureUnit, packageUnit: normalizedPackageUnit },
  }
}
