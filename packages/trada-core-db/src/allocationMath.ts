/**
 * Deterministic ratio <-> quantity dual-track allocation math with explicit
 * tail-remainder assignment (TRADA-15 Rule 6).
 *
 * Financial iron rule:
 * - Percentages (`ratioPercent`) are strictly an input/audit convenience.
 * - Persisted ledger & accounting facts ALWAYS use the solidified exact quantities
 *   multiplied by exact tier unit prices, rounded half-up to 2 decimal places.
 */

export type AllocationStepUnit = 'box' | 'piece' | 'bag' | 'carton' | 'kg' | 'ton' | string

export interface RatioAllocationInputRow {
  key: string
  ratioPercent: number
  availableQty?: number | null
}

export interface RatioAllocationResultRow {
  key: string
  ratioPercent: number
  allocatedQty: number
  tailAdjustment: number
  isTailReceiver: boolean
  exceedsAvailable: boolean
  overflowQty: number
}

export interface RatioAllocationComputation {
  totalQty: number
  step: number
  rows: RatioAllocationResultRow[]
  sumRatioPercent: number
  ratioBalanced: boolean
  hasCapacityOverflow: boolean
}

export function resolveQuantityStep(unit: AllocationStepUnit | null | undefined): number {
  const normalized = (unit ?? '').trim().toLowerCase()
  if (
    normalized === 'ton' ||
    normalized === 'tons' ||
    normalized === 't' ||
    normalized === '吨' ||
    normalized === 'kg' ||
    normalized === '千克' ||
    normalized === '公斤'
  ) {
    return 0.001
  }
  return 1
}

export function roundHalfUp(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const sign = value < 0 ? -1 : 1
  return (sign * Math.floor(Math.abs(value) * factor + 0.5 + 1e-12)) / factor
}

export function roundToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || step <= 0) return 0
  const decimals = step < 1 ? Math.max(0, Math.round(-Math.log10(step))) : 0
  const units = Math.round(value / step + Number.EPSILON)
  return roundHalfUp(units * step, decimals)
}

/**
 * Splits `totalQty` across `rows` by `ratioPercent` with deterministic tail
 * remainder assigned to `tailReceiverIndex` (defaults to the last row).
 * Guarantees `sum(allocatedQty) === totalQty` to the exact step precision.
 */
export function allocateByRatios(
  totalQty: number,
  rows: RatioAllocationInputRow[],
  options: {
    step?: number
    unit?: AllocationStepUnit | null
    tailReceiverIndex?: number
  } = {},
): RatioAllocationComputation {
  const step = options.step ?? resolveQuantityStep(options.unit)
  const decimals = step < 1 ? Math.max(0, Math.round(-Math.log10(step))) : 0
  const normalizedTotal = roundToStep(Math.max(0, totalQty), step)

  if (rows.length === 0) {
    return {
      totalQty: normalizedTotal,
      step,
      rows: [],
      sumRatioPercent: 0,
      ratioBalanced: false,
      hasCapacityOverflow: false,
    }
  }

  const sumRatioPercent = roundHalfUp(
    rows.reduce((acc, r) => acc + (Number.isFinite(r.ratioPercent) ? r.ratioPercent : 0), 0),
    4,
  )
  const ratioBalanced = Math.abs(sumRatioPercent - 100) <= 0.0001
  const tailIdx =
    options.tailReceiverIndex !== undefined &&
    options.tailReceiverIndex >= 0 &&
    options.tailReceiverIndex < rows.length
      ? options.tailReceiverIndex
      : rows.length - 1

  const rawRounded: number[] = rows.map((row) => {
    const exact = (normalizedTotal * row.ratioPercent) / 100
    return roundToStep(exact, step)
  })

  let sumOthers = 0
  for (let i = 0; i < rows.length; i++) {
    if (i === tailIdx) continue
    sumOthers = roundHalfUp(sumOthers + rawRounded[i]!, decimals)
  }

  const tailQty = roundHalfUp(normalizedTotal - sumOthers, decimals)
  const tailExactRounded = rawRounded[tailIdx]!
  const tailAdjustment = roundHalfUp(tailQty - tailExactRounded, decimals)

  let hasCapacityOverflow = false
  const resultRows: RatioAllocationResultRow[] = rows.map((row, idx) => {
    const isTailReceiver = idx === tailIdx
    const allocatedQty = isTailReceiver ? tailQty : rawRounded[idx]!
    const avail = row.availableQty
    const exceedsAvailable = avail !== null && avail !== undefined && allocatedQty > avail + 1e-9
    const overflowQty = exceedsAvailable && avail !== null && avail !== undefined
      ? roundHalfUp(allocatedQty - avail, decimals)
      : 0
    if (exceedsAvailable) hasCapacityOverflow = true
    return {
      key: row.key,
      ratioPercent: roundHalfUp(row.ratioPercent, 4),
      allocatedQty,
      tailAdjustment: isTailReceiver ? tailAdjustment : 0,
      isTailReceiver,
      exceedsAvailable,
      overflowQty,
    }
  })

  return {
    totalQty: normalizedTotal,
    step,
    rows: resultRows,
    sumRatioPercent,
    ratioBalanced,
    hasCapacityOverflow,
  }
}

/**
 * Rebalances quantities by capping rows that exceed their `availableQty` and
 * cascading the overflow into subsequent rows that still have spare capacity.
 */
export function rebalanceOverflowQuantities(
  rows: Array<{ key: string; allocatedQty: number; availableQty?: number | null }>,
  step = 1,
): { rows: Array<{ key: string; allocatedQty: number }>; unallocatedOverflow: number } {
  const decimals = step < 1 ? Math.max(0, Math.round(-Math.log10(step))) : 0
  const adjusted = rows.map((r) => ({
    key: r.key,
    allocatedQty: roundToStep(Math.max(0, r.allocatedQty), step),
    availableQty: r.availableQty ?? null,
  }))

  let pool = 0
  for (const row of adjusted) {
    if (row.availableQty !== null && row.allocatedQty > row.availableQty) {
      pool = roundHalfUp(pool + (row.allocatedQty - row.availableQty), decimals)
      row.allocatedQty = roundToStep(Math.max(0, row.availableQty), step)
    }
  }

  if (pool > 0) {
    for (const row of adjusted) {
      if (pool <= 0) break
      if (row.availableQty === null) {
        row.allocatedQty = roundHalfUp(row.allocatedQty + pool, decimals)
        pool = 0
      } else {
        const spare = roundHalfUp(Math.max(0, row.availableQty - row.allocatedQty), decimals)
        if (spare > 0) {
          const take = Math.min(pool, spare)
          row.allocatedQty = roundHalfUp(row.allocatedQty + take, decimals)
          pool = roundHalfUp(pool - take, decimals)
        }
      }
    }
  }

  return {
    rows: adjusted.map(({ key, allocatedQty }) => ({ key, allocatedQty })),
    unallocatedOverflow: pool,
  }
}

/**
 * Reverse-computes display reference percentages from manually entered exact quantities.
 */
export function computeReferenceRatiosFromQuantities(quantities: number[]): number[] {
  const total = quantities.reduce((acc, q) => acc + (Number.isFinite(q) && q > 0 ? q : 0), 0)
  if (total <= 0) return quantities.map(() => 0)
  return quantities.map((q) => roundHalfUp(((Number.isFinite(q) && q > 0 ? q : 0) / total) * 100, 4))
}

/**
 * Exact line settlement amount: round_half_up(quantity * unitPrice, 2).
 * Returns `null` if either quantity or unitPrice is missing (never coerces null -> 0).
 */
export function computeSolidifiedLineAmount(
  quantity: number | null | undefined,
  unitPrice: number | null | undefined,
): number | null {
  if (quantity === null || quantity === undefined || unitPrice === null || unitPrice === undefined) {
    return null
  }
  if (!Number.isFinite(quantity) || !Number.isFinite(unitPrice)) return null
  return roundHalfUp(quantity * unitPrice, 2)
}
