const gramsPerScale3TonUnit = 1_000n
const maxInt32 = 2_147_483_647n

function positiveScale3Units(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(value)
  if (!match) return null
  const units = BigInt(match[1]) * 1_000n + BigInt((match[2] ?? '').padEnd(3, '0'))
  return units > 0n ? units : null
}

function formatScale3Units(units: bigint): string {
  return `${units / 1_000n}.${String(units % 1_000n).padStart(3, '0')}`
}

function roundGramsToScale3Units(grams: bigint): bigint {
  return (grams + 500n) / gramsPerScale3TonUnit
}

export type UniqueBoxResolution =
  | { ok: true; boxQty: number }
  | { ok: false; reason: 'invalid' | 'none' | 'ambiguous' | 'overflow' }

export function resolveUniqueBoxQtyFromTon(qtyTon: string, boxWeightKg: string): UniqueBoxResolution {
  const qtyUnits = positiveScale3Units(qtyTon)
  const weightGrams = positiveScale3Units(boxWeightKg)
  if (qtyUnits === null || weightGrams === null) return { ok: false, reason: 'invalid' }
  const rangeStart = qtyUnits * gramsPerScale3TonUnit - 500n
  const rangeEnd = qtyUnits * gramsPerScale3TonUnit + 499n
  const positiveStart = rangeStart > 1n ? rangeStart : 1n
  const candidateStart = (positiveStart + weightGrams - 1n) / weightGrams
  const candidateEnd = rangeEnd / weightGrams
  if (candidateStart > maxInt32 && candidateStart <= candidateEnd) return { ok: false, reason: 'overflow' }
  const boundedEnd = candidateEnd < maxInt32 ? candidateEnd : maxInt32
  if (candidateStart <= 0n || candidateStart > boundedEnd) return { ok: false, reason: 'none' }
  if (candidateStart !== boundedEnd) return { ok: false, reason: 'ambiguous' }
  return { ok: true, boxQty: Number(candidateStart) }
}

export function nearestBoxQtyForTon(qtyTon: string, boxWeightKg: string): number | null {
  const qtyUnits = positiveScale3Units(qtyTon)
  const weightGrams = positiveScale3Units(boxWeightKg)
  if (qtyUnits === null || weightGrams === null) return null
  const targetGrams = qtyUnits * gramsPerScale3TonUnit
  const boxes = (targetGrams * 2n + weightGrams) / (weightGrams * 2n)
  if (boxes <= 0n || boxes > maxInt32) return null
  return Number(boxes)
}

export function allocateRoundedQuantitiesForBoxes(boxQuantities: number[], boxWeightKg: string): string[] {
  const weightGrams = positiveScale3Units(boxWeightKg)
  if (weightGrams === null) throw new Error('产品单箱重量格式不正确')
  const rows = boxQuantities.map((boxQty, index) => {
    if (!Number.isSafeInteger(boxQty) || boxQty <= 0 || boxQty > Number(maxInt32)) {
      throw new Error('箱数必须是 1-2147483647 的整数')
    }
    const exactGrams = BigInt(boxQty) * weightGrams
    return {
      index,
      exactGrams,
      baseUnits: exactGrams / gramsPerScale3TonUnit,
      remainder: exactGrams % gramsPerScale3TonUnit,
    }
  })
  const roundedTotal = roundGramsToScale3Units(rows.reduce((sum, row) => sum + row.exactGrams, 0n))
  const baseTotal = rows.reduce((sum, row) => sum + row.baseUnits, 0n)
  const allocationOrder = [...rows].sort((left, right) => {
    if (left.remainder === right.remainder) return left.index - right.index
    return left.remainder > right.remainder ? -1 : 1
  })
  const incremented = new Set(allocationOrder.slice(0, Number(roundedTotal - baseTotal)).map((row) => row.index))
  return rows.map((row) => formatScale3Units(row.baseUnits + (incremented.has(row.index) ? 1n : 0n)))
}

function scale2PercentUnits(value: string | number): bigint {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value))
  if (!match) throw new Error('分摊比例格式不正确')
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'))
}

export function distributeBoxesByRatio<T extends { key: string; ratioPct: string | number }>(
  totalBoxes: number,
  ratios: T[],
): Array<{ key: string; boxes: number }> {
  const ratioBasisPoints = ratios.map((ratio) => scale2PercentUnits(ratio.ratioPct))
  if (ratioBasisPoints.reduce((sum, value) => sum + value, 0n) !== 10_000n) {
    throw new Error('分摊模板比例合计必须等于 100%')
  }
  if (!Number.isSafeInteger(totalBoxes) || totalBoxes <= 0) return ratios.map((ratio) => ({ key: ratio.key, boxes: 0 }))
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
    throw new Error('分摊模板箱数分配失败')
  }
  return result
}
