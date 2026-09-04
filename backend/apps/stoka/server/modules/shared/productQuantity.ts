import { badRequest } from '../../shared/errors.js'
import { nonNegativeNumeric12Scale3, positiveNumeric12Scale3 } from './inputValidation.js'
import { assertProductWeightConfigured } from './productPackaging.js'

const gramsPerMilliton = 1_000n
const postgresInt32Maximum = 2_147_483_647n
const numeric12Scale3MaximumUnits = 999_999_999_999n

export type ProductBoxWeight = {
  id: string
  box_weight_kg: string | number | null
}

export type ResolvedProductQuantity = {
  qtyTon: string
  boxQty: number
  roundedFromBoxQty: boolean
}

function scale3Units(normalized: string): bigint {
  const [integer, fraction = ''] = normalized.split('.')
  return BigInt(integer) * 1_000n + BigInt(fraction.padEnd(3, '0'))
}

function formatScale3Units(units: bigint): string {
  const integer = units / 1_000n
  const fraction = String(units % 1_000n).padStart(3, '0')
  return `${integer}.${fraction}`
}

function roundGramsToScale3Units(grams: bigint): bigint {
  return (grams + gramsPerMilliton / 2n) / gramsPerMilliton
}

function assertScale3QuantityBounds(units: bigint, quantityLabel: string) {
  if (units <= 0n) badRequest(`${quantityLabel}必须大于 0`)
  if (units > numeric12Scale3MaximumUnits) {
    badRequest(`${quantityLabel}不能超过 999999999.999`)
  }
}

function positiveBoxQty(value: unknown, boxLabel: string, allowZero = false): number | null {
  if (allowZero && (value === 0 || value === '0')) return 0
  if (value === undefined || value === null || value === '') return null
  let boxes: bigint
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) badRequest(`${boxLabel}必须是正整数`)
    boxes = BigInt(value)
  } else if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
    boxes = BigInt(value)
  } else {
    badRequest(`${boxLabel}必须是正整数`)
  }
  if (boxes > postgresInt32Maximum) badRequest(`${boxLabel}不能超过 2147483647`)
  return Number(boxes)
}

function productBoxWeightGrams(product: ProductBoxWeight): bigint {
  assertProductWeightConfigured(product)
  return scale3Units(positiveNumeric12Scale3(product.box_weight_kg, '产品单箱重量'))
}

export function resolveProductQuantity(
  input: { qtyTon?: unknown; quantityTon?: unknown; boxQty?: unknown },
  product: ProductBoxWeight,
  quantityLabel: string,
  boxLabel: string,
  options: { allowZero?: boolean } = {},
): ResolvedProductQuantity {
  const rawQtyTon = input.qtyTon ?? input.quantityTon
  const hasQtyTon = rawQtyTon !== undefined && rawQtyTon !== null && rawQtyTon !== ''
  const boxQty = positiveBoxQty(input.boxQty, boxLabel, options.allowZero)
  const normalizeQtyTon = options.allowZero ? nonNegativeNumeric12Scale3 : positiveNumeric12Scale3
  const normalizedQtyTon = hasQtyTon ? normalizeQtyTon(rawQtyTon, quantityLabel) : null
  const qtyUnits = normalizedQtyTon === null ? null : scale3Units(normalizedQtyTon)
  const weightGrams = productBoxWeightGrams(product)

  if (options.allowZero && (boxQty === 0 || (boxQty === null && qtyUnits === 0n))) {
    if (qtyUnits !== null && qtyUnits !== 0n) badRequest(`${quantityLabel}与箱数不一致`)
    return { qtyTon: '0.000', boxQty: 0, roundedFromBoxQty: false }
  }

  if (boxQty !== null) {
    const exactTotalGrams = BigInt(boxQty) * weightGrams
    const roundedQtyUnits = roundGramsToScale3Units(exactTotalGrams)
    assertScale3QuantityBounds(roundedQtyUnits, quantityLabel)
    if (qtyUnits !== null && qtyUnits !== roundedQtyUnits) {
      badRequest(`${quantityLabel}与箱数不一致`)
    }
    return {
      qtyTon: formatScale3Units(roundedQtyUnits),
      boxQty,
      roundedFromBoxQty: exactTotalGrams % gramsPerMilliton !== 0n,
    }
  }

  if (qtyUnits === null) positiveNumeric12Scale3(rawQtyTon, quantityLabel)
  const roundedRangeStart = qtyUnits! * gramsPerMilliton - gramsPerMilliton / 2n
  const roundedRangeEnd = qtyUnits! * gramsPerMilliton + gramsPerMilliton / 2n - 1n
  const positiveRangeStart = roundedRangeStart > 1n ? roundedRangeStart : 1n
  const candidateStart = (positiveRangeStart + weightGrams - 1n) / weightGrams
  const candidateEnd = roundedRangeEnd / weightGrams
  if (candidateStart > postgresInt32Maximum && candidateStart <= candidateEnd) {
    badRequest(`${boxLabel}不能超过 2147483647`)
  }
  const boundedCandidateEnd = candidateEnd < postgresInt32Maximum ? candidateEnd : postgresInt32Maximum
  if (candidateStart <= 0n || candidateStart > boundedCandidateEnd) {
    badRequest(`${quantityLabel}必须符合整箱，不能出现小数箱`)
  }
  if (candidateStart !== boundedCandidateEnd) {
    badRequest(`${quantityLabel}对应多个可能箱数，请明确填写${boxLabel}`)
  }
  const exactTotalGrams = candidateStart * weightGrams
  return {
    qtyTon: normalizedQtyTon!,
    boxQty: Number(candidateStart),
    roundedFromBoxQty: exactTotalGrams % gramsPerMilliton !== 0n,
  }
}

export function allocateRoundedProductQuantities(
  boxQuantities: unknown[],
  product: ProductBoxWeight,
  quantityLabel: string,
  boxLabel: string,
  options: { allowZero?: boolean } = {},
): ResolvedProductQuantity[] {
  if (boxQuantities.length === 0) return []
  const weightGrams = productBoxWeightGrams(product)
  const rows = boxQuantities.map((value, index) => {
    const boxQty = positiveBoxQty(value, boxLabel, options.allowZero)
    if (boxQty === null) badRequest(`${boxLabel}必须是正整数`)
    const exactGrams = BigInt(boxQty) * weightGrams
    return {
      index,
      boxQty,
      exactGrams,
      baseUnits: exactGrams / gramsPerMilliton,
      remainderGrams: exactGrams % gramsPerMilliton,
    }
  })
  const exactTotalGrams = rows.reduce((sum, row) => sum + row.exactGrams, 0n)
  const roundedTotalUnits = roundGramsToScale3Units(exactTotalGrams)
  if (exactTotalGrams !== 0n || !options.allowZero) assertScale3QuantityBounds(roundedTotalUnits, quantityLabel)
  const baseTotalUnits = rows.reduce((sum, row) => sum + row.baseUnits, 0n)
  const unitsToAllocate = Number(roundedTotalUnits - baseTotalUnits)
  const allocationOrder = [...rows].sort((left, right) => {
    if (left.remainderGrams === right.remainderGrams) return left.index - right.index
    return left.remainderGrams > right.remainderGrams ? -1 : 1
  })
  const incremented = new Set(allocationOrder.slice(0, unitsToAllocate).map((row) => row.index))
  return rows.map((row) => {
    const qtyUnits = row.baseUnits + (incremented.has(row.index) ? 1n : 0n)
    if (row.boxQty !== 0 || !options.allowZero) assertScale3QuantityBounds(qtyUnits, quantityLabel)
    return {
      qtyTon: formatScale3Units(qtyUnits),
      boxQty: row.boxQty,
      roundedFromBoxQty: row.remainderGrams !== 0n,
    }
  })
}

function scale2PercentUnits(value: string | number, label = '分摊比例'): bigint {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim())
  if (!match) badRequest(`${label}格式不正确`)
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'))
}

export function distributeBoxesByRatio<T extends { key: string; ratioPct: string | number }>(
  totalBoxes: number,
  ratios: T[],
): Array<{ key: string; boxes: number }> {
  const ratioBasisPoints = ratios.map((ratio) => scale2PercentUnits(ratio.ratioPct))
  if (ratioBasisPoints.reduce((sum, value) => sum + value, 0n) !== 10_000n) {
    badRequest('分摊模板比例合计必须等于 100%')
  }
  if (!Number.isSafeInteger(totalBoxes) || totalBoxes <= 0) {
    return ratios.map((ratio) => ({ key: ratio.key, boxes: 0 }))
  }
  const denominator = 10_000n
  const rows = ratios.map((ratio, index) => {
    const numerator = BigInt(totalBoxes) * ratioBasisPoints[index]
    return {
      index,
      key: ratio.key,
      boxes: numerator / denominator,
      remainder: numerator % denominator,
    }
  })
  const assigned = rows.reduce((sum, row) => sum + row.boxes, 0n)
  const remaining = Number(BigInt(totalBoxes) - assigned)
  const order = [...rows].sort((left, right) => {
    if (left.remainder === right.remainder) return left.index - right.index
    return left.remainder > right.remainder ? -1 : 1
  })
  const incremented = new Set(order.slice(0, remaining).map((row) => row.index))
  const result = rows.map((row) => ({ key: row.key, boxes: Number(row.boxes + (incremented.has(row.index) ? 1n : 0n)) }))
  if (result.reduce((sum, row) => sum + row.boxes, 0) !== totalBoxes) {
    badRequest('分摊模板箱数分配失败')
  }
  return result
}
