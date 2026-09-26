import { addDays, daysBetween } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'

export type PlanPackageSchedule = {
  planStartDate: string
  planEndDate: string
  splitBoxQty: number
  packageWeightKg: number
  amplificationPct?: number
}

export type RemainingPlanPackageSchedule = PlanPackageSchedule & {
  /** Fixed business-day anchor. Inventory and display windows must not change it. */
  scheduleStartDate: string
  /** Posted orders in this customer's SKU, warehouse and exact plan cycle. */
  orderedBoxQty: number
}

export function amplifiedPlanBoxes(splitBoxQty: number, amplificationPct = 100): number {
  if (!Number.isSafeInteger(splitBoxQty) || splitBoxQty < 0) badRequest('计划包装数量缺失或无效，无法按整包装分配')
  const basisPoints = Math.round(amplificationPct * 100)
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 10000 || basisPoints > 999999) badRequest('计划放大比例无效')
  const result = (BigInt(splitBoxQty) * BigInt(basisPoints) + 9999n) / 10000n
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) badRequest('放大后计划包装数量超出安全范围')
  return Number(result)
}

/** Remaining demand is based on the complete amplified plan, then posted orders.
 * Shares are balanced across every remaining day in whole packages. The last
 * day closes the exact total. `from`/`to` only clip an immutable schedule.
 */
export function remainingPlanPackageShareInRange(plan: RemainingPlanPackageSchedule, from: string, to: string) {
  const empty = { splitBoxQty: 0, bufferedBoxQty: 0, splitQtyTon: 0, bufferedQtyTon: 0 }
  const start = plan.scheduleStartDate > plan.planStartDate ? plan.scheduleStartDate : plan.planStartDate
  const days = daysBetween(start, plan.planEndDate) + 1
  if (days <= 0) return empty
  if (!Number.isSafeInteger(plan.orderedBoxQty) || plan.orderedBoxQty < 0) badRequest('订单包装数量缺失或无效')
  const grams = Math.round(plan.packageWeightKg * 1000)
  if (!Number.isSafeInteger(grams) || grams <= 0) badRequest('计划产品每包装重量缺失或无效')
  const amplifiedBoxes = amplifiedPlanBoxes(plan.splitBoxQty, plan.amplificationPct)
  const originalRemaining = BigInt(Math.max(plan.splitBoxQty - plan.orderedBoxQty, 0))
  const bufferedRemaining = BigInt(Math.max(amplifiedBoxes - plan.orderedBoxQty, 0))
  const clipStart = from > start ? from : start
  const clipEnd = to < plan.planEndDate ? to : plan.planEndDate
  if (clipStart > clipEnd) return empty
  const prefix = (boxes: bigint, date: string) => boxes * BigInt(daysBetween(start, date)) / BigInt(days)
  const first = clipStart
  const afterLast = addDays(clipEnd, 1)
  const original = prefix(originalRemaining, afterLast) - prefix(originalRemaining, first)
  const buffered = prefix(bufferedRemaining, afterLast) - prefix(bufferedRemaining, first)
  return {
    splitBoxQty: Number(original),
    bufferedBoxQty: Number(buffered),
    splitQtyTon: Number(original * BigInt(grams)) / 1_000_000,
    bufferedQtyTon: Number(buffered * BigInt(grams)) / 1_000_000,
  }
}

/** Stable original calendar shares for plan analysis and historical comparisons.
 * This function does not determine the current supply remainder.
 * Ordinary dates use a whole-package rate; the final two dates close the total.
 */
export function planPackageShareInRange(plan: PlanPackageSchedule, from: string, to: string) {
  const empty = { splitBoxQty: 0, bufferedBoxQty: 0, splitQtyTon: 0, bufferedQtyTon: 0 }
  const days = daysBetween(plan.planStartDate, plan.planEndDate) + 1
  if (days <= 0) return empty
  if (!Number.isSafeInteger(plan.splitBoxQty) || plan.splitBoxQty < 0) {
    badRequest('计划包装数量缺失或无效，无法按整包装分配')
  }
  if (plan.splitBoxQty === 0) return empty
  const grams = Math.round(plan.packageWeightKg * 1000)
  if (!Number.isSafeInteger(grams) || grams <= 0) badRequest('计划产品每包装重量缺失或无效')
  const ratio = plan.amplificationPct ?? 100
  const basisPoints = Math.round(ratio * 100)
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 10000 || basisPoints > 999999) {
    badRequest('计划放大比例无效')
  }
  const start = plan.planStartDate > from ? plan.planStartDate : from
  const end = to < plan.planEndDate ? to : plan.planEndDate
  if (start > end) return empty
  const total = BigInt(plan.splitBoxQty)
  const duration = BigInt(days)
  const closingDays = duration < 2n ? duration : 2n
  const ordinaryDays = duration - closingDays
  const ordinary = total / duration
  const remainder = total - ordinary * ordinaryDays
  const prefix = (elapsed: bigint, ordinaryCount: bigint, regular: bigint, closingCount: bigint, closingTotal: bigint) => {
    const regularCount = elapsed < ordinaryCount ? elapsed : ordinaryCount
    const closeCount = elapsed > ordinaryCount ? elapsed - ordinaryCount : 0n
    return regularCount * regular + closeCount * closingTotal / closingCount
  }
  const originalPrefix = (date: string) => prefix(
    BigInt(daysBetween(plan.planStartDate, date)), ordinaryDays, ordinary, closingDays, remainder,
  )
  const original = originalPrefix(addDays(end, 1)) - originalPrefix(start)

  // Preserve the original full-cycle calendar for plan analysis and progress.
  // Current supply uses remainingPlanPackageShareInRange after quantity deduction.
  const factor = BigInt(basisPoints)
  const amplifiedTotal = (total * factor + 9999n) / 10000n
  const amplifiedOrdinary = total * factor / (duration * 10000n)
  const amplifiedRemainder = amplifiedTotal - amplifiedOrdinary * ordinaryDays
  const amplifiedPrefix = (date: string) => prefix(
    BigInt(daysBetween(plan.planStartDate, date)), ordinaryDays, amplifiedOrdinary, closingDays, amplifiedRemainder,
  )
  const amplified = amplifiedPrefix(addDays(end, 1)) - amplifiedPrefix(start)
  return {
    splitBoxQty: Number(original),
    bufferedBoxQty: Number(amplified),
    splitQtyTon: Number(original * BigInt(grams)) / 1_000_000,
    bufferedQtyTon: Number(amplified * BigInt(grams)) / 1_000_000,
  }
}
