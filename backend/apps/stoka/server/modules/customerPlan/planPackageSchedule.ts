import { addDays, daysBetween } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'

export type PlanPackageSchedule = {
  planStartDate: string
  planEndDate: string
  splitBoxQty: number
  packageWeightKg: number
  amplificationPct?: number
  horizon?: string | null
}

/** Stable calendar shares in whole packages (box_qty also represents barrels).
 * Order takeover removes dates; display/balance windows never redistribute them.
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
  const start = [plan.planStartDate, from, plan.horizon ? addDays(plan.horizon, 1) : plan.planStartDate].sort().at(-1)!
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

  // Round the ordinary daily rate down in whole packages, then split the
  // remaining packages between the final two plan dates (one date for a one-day
  // tail). Orders remove original dates; a query/balance window only clips them.
  const takeoverStart = plan.horizon && plan.horizon >= plan.planStartDate
    ? addDays(plan.horizon, 1) : plan.planStartDate
  const tailDays = BigInt(daysBetween(takeoverStart, plan.planEndDate) + 1)
  const tailClosingDays = tailDays < 2n ? tailDays : 2n
  const tailOrdinaryDays = tailDays - tailClosingDays
  const tail = total - originalPrefix(takeoverStart)
  const factor = BigInt(basisPoints)
  const amplifiedTail = (tail * factor + 9999n) / 10000n
  const amplifiedOrdinary = total * factor / (duration * 10000n)
  const amplifiedRemainder = amplifiedTail - amplifiedOrdinary * tailOrdinaryDays
  const amplifiedPrefix = (date: string) => prefix(
    BigInt(daysBetween(takeoverStart, date)), tailOrdinaryDays, amplifiedOrdinary, tailClosingDays, amplifiedRemainder,
  )
  const amplified = amplifiedPrefix(addDays(end, 1)) - amplifiedPrefix(start)
  return {
    splitBoxQty: Number(original),
    bufferedBoxQty: Number(amplified),
    splitQtyTon: Number(original * BigInt(grams)) / 1_000_000,
    bufferedQtyTon: Number(amplified * BigInt(grams)) / 1_000_000,
  }
}
