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

export class RatioAllocationError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'RatioAllocationError'
    this.code = code
  }
}

/**
 * Splits `totalQty` across `rows` by `ratioPercent` using discrete step units
 * (Hamilton / Largest Remainder Method with mandatory positive floor per positive-ratio row).
 *
 * Financial & operational iron rules:
 * 1. NEVER produces any negative `allocatedQty` (e.g. splitting 2 boxes across 4 × 25% rows is rejected).
 * 2. When `totalQty` is insufficient to grant at least 1 positive step to every positive-ratio row,
 *    explicitly throws `RatioAllocationError` instructing the operator to reduce splits or adjust quantity.
 * 3. Guarantees `sum(allocatedQty) === totalQty` to the exact step precision.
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
  if (!Number.isFinite(step) || step <= 0) {
    throw new RatioAllocationError('INVALID_STEP', '拆分步长必须为大于 0 的数值')
  }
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

  for (const row of rows) {
    if (!Number.isFinite(row.ratioPercent) || row.ratioPercent < 0) {
      throw new RatioAllocationError('NEGATIVE_RATIO', `拆单比例不能为负数（${row.key}）`)
    }
  }

  const sumRatioPercent = roundHalfUp(
    rows.reduce((acc, r) => acc + r.ratioPercent, 0),
    4,
  )
  const ratioBalanced = Math.abs(sumRatioPercent - 100) <= 0.0001
  const tailIdx =
    options.tailReceiverIndex !== undefined &&
    options.tailReceiverIndex >= 0 &&
    options.tailReceiverIndex < rows.length
      ? options.tailReceiverIndex
      : rows.length - 1

  const totalSteps = Math.round(normalizedTotal / step)
  const positiveIndices = rows
    .map((r, idx) => (r.ratioPercent > 0 ? idx : -1))
    .filter((idx) => idx >= 0)

  if (positiveIndices.length > 0 && totalSteps < positiveIndices.length) {
    throw new RatioAllocationError(
      'INSUFFICIENT_QTY_FOR_POSITIVE_SPLITS',
      `总数量（${normalizedTotal}）按步长 ${step} 不足以拆分为 ${positiveIndices.length} 条正数落账行（每条至少需 ${step}），请减少拆分条数或调整总数量`,
    )
  }

  const exactSteps = rows.map((row) =>
    sumRatioPercent > 0 ? (totalSteps * row.ratioPercent) / sumRatioPercent : 0,
  )
  // Guarantee every positive-ratio row starts with at least 1 step, never negative or 0
  const allocatedSteps = rows.map((row, idx) =>
    row.ratioPercent > 0 ? Math.max(1, Math.floor(exactSteps[idx]!)) : 0,
  )

  let stepSum = allocatedSteps.reduce((acc, s) => acc + s, 0)

  // If guaranteeing floor=1 pushed sum above totalSteps (e.g. extreme tiny ratios), trim from rows with >1 step
  while (stepSum > totalSteps) {
    let bestIdx = -1
    let worstExcess = -Infinity
    for (const idx of positiveIndices) {
      if (allocatedSteps[idx]! <= 1) continue
      const excess = allocatedSteps[idx]! - exactSteps[idx]!
      if (excess > worstExcess) {
        worstExcess = excess
        bestIdx = idx
      }
    }
    if (bestIdx < 0) {
      throw new RatioAllocationError(
        'INSUFFICIENT_QTY_FOR_POSITIVE_SPLITS',
        `总数量（${normalizedTotal}）不足以满足所有拆分行的正数步长要求，请调整拆分方案`,
      )
    }
    allocatedSteps[bestIdx]! -= 1
    stepSum -= 1
  }

  // Distribute remaining positive steps by largest remainder (tie-breaking in favor of tailIdx)
  let remainingSteps = totalSteps - stepSum
  if (remainingSteps > 0 && positiveIndices.length > 0) {
    const order = [...positiveIndices].sort((a, b) => {
      const remA = exactSteps[a]! - allocatedSteps[a]!
      const remB = exactSteps[b]! - allocatedSteps[b]!
      if (Math.abs(remB - remA) > 1e-12) return remB - remA
      if (a === tailIdx) return -1
      if (b === tailIdx) return 1
      return a - b
    })
    let cursor = 0
    while (remainingSteps > 0) {
      const idx = order[cursor % order.length]!
      allocatedSteps[idx]! += 1
      remainingSteps -= 1
      cursor += 1
    }
  }

  let hasCapacityOverflow = false
  const resultRows: RatioAllocationResultRow[] = rows.map((row, idx) => {
    const isTailReceiver = idx === tailIdx
    const allocatedQty = roundHalfUp(allocatedSteps[idx]! * step, decimals)
    const exactQty = roundHalfUp((normalizedTotal * row.ratioPercent) / 100, decimals)
    const tailAdjustment = roundHalfUp(allocatedQty - exactQty, decimals)
    const avail = row.availableQty
    const exceedsAvailable = avail !== null && avail !== undefined && allocatedQty > avail + 1e-9
    const overflowQty =
      exceedsAvailable && avail !== null && avail !== undefined
        ? roundHalfUp(allocatedQty - avail, decimals)
        : 0
    if (exceedsAvailable) hasCapacityOverflow = true
    return {
      key: row.key,
      ratioPercent: roundHalfUp(row.ratioPercent, 4),
      allocatedQty,
      tailAdjustment,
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
