import type {
  PactaInvoiceMicroStatus,
  PactaReconciliationStatus,
  PactaSettlementMicroStatus,
} from '@trada/core-db/pacta-fulfillment'
import { DecimalValue } from './decimal.js'
import { HttpError } from './httpError.js'

export type ArApDirection = 'receivable' | 'payable'
export type ArApCurrency = 'CNY' | 'USD' | 'HKD' | 'EUR'
export type ArApSourceType =
  | 'execution_sale'
  | 'execution_purchase'
  | 'freight_order'
  | 'other_cost_item'
  | 'other_cost_entry'
  | 'contract_amount_item'

export const ZERO_DEC = DecimalValue.fromUnits(0n)
const HUNDRED_DEC = DecimalValue.parse('100')
const ONE_DEC = DecimalValue.parse('1')

export function parseMoney(value: string | number | null | undefined, field = '金额'): DecimalValue {
  if (value === null || value === undefined || value === '') {
    throw new HttpError(400, `${field} 不能为空`)
  }
  const str = typeof value === 'number' ? value.toFixed(6) : String(value).trim()
  try {
    return DecimalValue.parse(str, { field })
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : `${field} 格式无效`)
  }
}

export function moneyToFen(value: DecimalValue): bigint {
  const s = value.toString(2)
  const negative = s.startsWith('-')
  const clean = s.replace(/^-/, '').replace('.', '')
  const fen = BigInt(clean)
  return negative ? -fen : fen
}

export function fenToMoney(fen: bigint): DecimalValue {
  return DecimalValue.fromUnits(fen * 10_000n)
}

export function roundToMoney(value: DecimalValue): DecimalValue {
  return fenToMoney(moneyToFen(value))
}

/**
 * Pure BigInt conversion from 6-decimal micro-units (`DecimalValue.units`) to
 * exact 2-decimal money `DecimalValue` without ever passing through JS float `Number`.
 */
export function roundMicroUnitsToMoney(units: bigint): DecimalValue {
  return roundToMoney(DecimalValue.fromUnits(units))
}

/**
 * Pure BigInt formatting of 6-decimal micro-units (`DecimalValue.units`) to
 * exact 2-decimal money string (e.g. `1234560000n` -> `'1234.56'`), safe above `Number.MAX_SAFE_INTEGER`.
 */
export function formatMicroUnitsToMoney(units: bigint): string {
  return roundMicroUnitsToMoney(units).toString(2)
}

export function absDecimal(value: DecimalValue): DecimalValue {
  return value.units < 0n ? DecimalValue.fromUnits(-value.units) : value
}

export function minDecimal(a: DecimalValue, b: DecimalValue): DecimalValue {
  return a.units <= b.units ? a : b
}

export function maxDecimal(a: DecimalValue, b: DecimalValue): DecimalValue {
  return a.units >= b.units ? a : b
}

/**
 * Deterministic weight-based allocation supporting both positive (normal invoice / payment)
 * and negative (red credit invoice) totals to exact 0.01 fen using largest remainder method.
 * Unlike legacy `allocateMoneyByWeights`, handles negative totals cleanly without throwing.
 */
export function allocateSignedMoneyByWeights(
  total: DecimalValue,
  rows: ReadonlyArray<{ key: string; weight: DecimalValue }>,
): Map<string, string> {
  if (rows.length === 0) throw new HttpError(400, '分摊对象不能为空')
  if (new Set(rows.map((r) => r.key)).size !== rows.length) {
    throw new HttpError(400, '分摊目标不能重复')
  }
  const positiveWeights = rows.map((r) => ({ key: r.key, weight: absDecimal(r.weight) }))
  if (positiveWeights.some((r) => r.weight.units <= 0n)) {
    throw new HttpError(400, '分摊权重必须大于 0')
  }

  const totalFen = moneyToFen(total)
  if (totalFen === 0n) {
    return new Map(rows.map((r) => [r.key, '0.00']))
  }

  const sign = totalFen < 0n ? -1n : 1n
  const absTotalFen = totalFen < 0n ? -totalFen : totalFen
  const totalWeight = positiveWeights.reduce((sum, r) => sum + r.weight.units, 0n)

  const shares = positiveWeights.map((row) => {
    const numerator = absTotalFen * row.weight.units
    return {
      key: row.key,
      fen: numerator / totalWeight,
      remainder: numerator % totalWeight,
    }
  })

  let remaining = absTotalFen - shares.reduce((sum, r) => sum + r.fen, 0n)
  const priority = [...shares].sort((left, right) => {
    if (left.remainder === right.remainder) return left.key.localeCompare(right.key)
    return left.remainder > right.remainder ? -1 : 1
  })
  for (let i = 0; remaining > 0n; i += 1, remaining -= 1n) {
    priority[i % priority.length]!.fen += 1n
  }

  return new Map(shares.map((r) => [r.key, fenToMoney(r.fen * sign).toString(2)]))
}

export type TaxInclusiveResult =
  | { ok: true; taxInclusiveAmount: string; taxExclusiveAmount: string | null; taxAmount: string | null }
  | { ok: false; reason: 'pending_tax_rate' | 'pending_amount' }

/**
 * P0-2: Converts raw contract quote amount into tax-inclusive billable amount strictly
 * by `taxBasis` and `taxRate`. Never treats tax-exclusive quotes with missing tax rate as 0%.
 */
export function computeTaxInclusiveBillableAmount(input: {
  rawAmount: DecimalValue | null
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | null
  taxRatePercent: string | number | null
}): TaxInclusiveResult {
  if (!input.rawAmount) {
    return { ok: false, reason: 'pending_amount' }
  }
  const roundedRaw = roundToMoney(input.rawAmount)
  const taxRateStr =
    input.taxRatePercent === null || input.taxRatePercent === undefined
      ? null
      : String(input.taxRatePercent).trim() || null

  if (input.taxBasis === 'tax_exclusive') {
    if (taxRateStr === null) {
      return { ok: false, reason: 'pending_tax_rate' }
    }
    const rate = DecimalValue.parse(taxRateStr, { field: '税率', nonNegative: true })
    const factor = ONE_DEC.add(rate.divide(HUNDRED_DEC))
    const gross = roundToMoney(roundedRaw.multiply(factor))
    const tax = gross.subtract(roundedRaw)
    return {
      ok: true,
      taxInclusiveAmount: gross.toString(2),
      taxExclusiveAmount: roundedRaw.toString(2),
      taxAmount: tax.toString(2),
    }
  }

  // tax_inclusive (or explicitly tax-inclusive default only when taxBasis is confirmed 'tax_inclusive')
  if (input.taxBasis !== 'tax_inclusive') {
    return { ok: false, reason: 'pending_tax_rate' }
  }

  if (taxRateStr !== null) {
    const rate = DecimalValue.parse(taxRateStr, { field: '税率', nonNegative: true })
    const factor = ONE_DEC.add(rate.divide(HUNDRED_DEC))
    const net = roundToMoney(roundedRaw.divide(factor))
    const tax = roundedRaw.subtract(net)
    return {
      ok: true,
      taxInclusiveAmount: roundedRaw.toString(2),
      taxExclusiveAmount: net.toString(2),
      taxAmount: tax.toString(2),
    }
  }

  return {
    ok: true,
    taxInclusiveAmount: roundedRaw.toString(2),
    taxExclusiveAmount: null,
    taxAmount: null,
  }
}

export interface SourceLedgerInput {
  effectiveBillableAmount: string | null
  /** Sum of active invoice allocations for this source (normal positive + red_credit negative) */
  netInvoicedAmount: string
  /** Sum of active direct payment allocations (not yet transferred to an invoice) */
  directSettledAmount: string
  /** Sum of active invoice-based payment allocations attributed to this source */
  invoiceSettledAmount: string
  /** Sum of active refunds reducing settled amount on this source */
  refundedFromSourceAmount: string
  /** True if an invoice linked to this source has partial payment without explicit source breakdown (2A) */
  hasLinkedInvoicePartialSettlement: boolean
  /** Current reconciliation state of this source */
  reconciliationStatus: PactaReconciliationStatus
}

export interface SourceLedgerComputation {
  effectiveBillableAmount: string | null
  netInvoicedAmount: string
  unbilledAmount: string | null
  settledOnSourceAmount: string
  remainingClaimAmount: string | null
  invoiceStatus: PactaInvoiceMicroStatus
  settlementStatus: PactaSettlementMicroStatus
  isLocked: boolean
}

/**
 * P0-3 & 2A: Single authoritative formula for source claim balance, invoicing progress,
 * and settlement progress driving Richer reports, API responses, and Pacta micro-status projections.
 *
 * Key invariants:
 * - `settledOnSource = directSettled (untransferred) + invoiceSettled - refunded`
 * - `remainingClaim = effectiveBillable - settledOnSource`
 * - `settlementStatus = 'settled'` ONLY when `effectiveBillable !== null` AND `remainingClaim === 0`
 *   (e.g., 100 CNY order with 60 CNY invoiced & 60 CNY paid has remainingClaim = 40 CNY -> 'partially_settled', NEVER 'settled').
 */
export function computeSourceLedgerState(input: SourceLedgerInput): SourceLedgerComputation {
  const billable = input.effectiveBillableAmount !== null ? parseMoney(input.effectiveBillableAmount) : null
  const netInvoiced = roundToMoney(parseMoney(input.netInvoicedAmount))
  const directSettled = roundToMoney(parseMoney(input.directSettledAmount))
  const invoiceSettled = roundToMoney(parseMoney(input.invoiceSettledAmount))
  const refunded = roundToMoney(parseMoney(input.refundedFromSourceAmount))

  const settled = maxDecimal(ZERO_DEC, directSettled.add(invoiceSettled).subtract(refunded))
  const unbilled = billable !== null ? billable.subtract(netInvoiced) : null
  const remainingClaim = billable !== null ? billable.subtract(settled) : null

  let invoiceStatus: PactaInvoiceMicroStatus = 'uninvoiced'
  if (billable !== null) {
    const absBillable = absDecimal(billable)
    const absInvoiced = absDecimal(netInvoiced)
    if (absInvoiced.units === 0n) {
      invoiceStatus = 'uninvoiced'
    } else if (absBillable.units > 0n && absInvoiced.units >= absBillable.units) {
      invoiceStatus = 'invoiced'
    } else {
      invoiceStatus = 'partially_invoiced'
    }
  } else if (netInvoiced.units !== 0n) {
    invoiceStatus = 'partially_invoiced'
  }

  let settlementStatus: PactaSettlementMicroStatus = 'unsettled'
  if (billable !== null && remainingClaim !== null) {
    const absBillable = absDecimal(billable)
    if (absBillable.units > 0n && remainingClaim.units === 0n) {
      // Strictly requires full effective receivable/payable claim balance to be zero (2A).
      settlementStatus = 'settled'
    } else if (settled.units > 0n || input.hasLinkedInvoicePartialSettlement) {
      settlementStatus = 'partially_settled'
    } else {
      settlementStatus = 'unsettled'
    }
  } else if (settled.units > 0n || input.hasLinkedInvoicePartialSettlement) {
    settlementStatus = 'partially_settled'
  }

  const isLocked =
    input.reconciliationStatus !== 'unreconciled' ||
    invoiceStatus !== 'uninvoiced' ||
    settlementStatus !== 'unsettled'

  return {
    effectiveBillableAmount: billable !== null ? billable.toString(2) : null,
    netInvoicedAmount: netInvoiced.toString(2),
    unbilledAmount: unbilled !== null ? unbilled.toString(2) : null,
    settledOnSourceAmount: settled.toString(2),
    remainingClaimAmount: remainingClaim !== null ? remainingClaim.toString(2) : null,
    invoiceStatus,
    settlementStatus,
    isLocked,
  }
}

/**
 * P0-3: Computes the maximum additional settlement amount allowed on an invoice,
 * enforcing BOTH the invoice's own net uncollected balance AND the sum of remaining
 * claim balances across its linked sources (prevents double-path over-settlement when
 * a source was already partially settled directly before the invoice was issued).
 */
export function computeMaxAdditionalInvoiceSettlement(input: {
  /** Invoice's effective net amount (normal total_amount - active red credits), or imported allocated sum if total_amount is pending_verification */
  invoiceEffectiveNetAmount: string
  /** Amount already settled directly against this invoice */
  invoiceSettledAmount: string
  /** Linked source allocations on this invoice with each source's current remaining claim (or null for pure contract_advance) */
  linkedSources: ReadonlyArray<{
    sourceKey: string
    invoiceAllocatedAmount: string
    sourceRemainingClaim: string | null
  }>
}): {
  invoiceRemaining: string
  sourcesRemainingCap: string | null
  maxCollectible: string
} {
  const invNet = roundToMoney(parseMoney(input.invoiceEffectiveNetAmount))
  const invSettled = roundToMoney(parseMoney(input.invoiceSettledAmount))
  const invoiceRemaining = maxDecimal(ZERO_DEC, invNet.subtract(invSettled))

  if (input.linkedSources.length === 0) {
    return {
      invoiceRemaining: invoiceRemaining.toString(2),
      sourcesRemainingCap: null,
      maxCollectible: invoiceRemaining.toString(2),
    }
  }

  // Only cap against sources that have a concrete remainingClaimAmount; contract_advance links have no source yet.
  let hasAnySourceCap = false
  let sourcesCap = ZERO_DEC
  for (const s of input.linkedSources) {
    const alloc = maxDecimal(ZERO_DEC, roundToMoney(parseMoney(s.invoiceAllocatedAmount)))
    if (s.sourceRemainingClaim !== null) {
      hasAnySourceCap = true
      const rem = maxDecimal(ZERO_DEC, roundToMoney(parseMoney(s.sourceRemainingClaim)))
      // A source can contribute at most min(its allocation on this invoice, its remaining claim across ALL paths)
      sourcesCap = sourcesCap.add(minDecimal(alloc, rem))
    } else {
      sourcesCap = sourcesCap.add(alloc)
    }
  }

  const effectiveCap = hasAnySourceCap ? minDecimal(invoiceRemaining, sourcesCap) : invoiceRemaining
  return {
    invoiceRemaining: invoiceRemaining.toString(2),
    sourcesRemainingCap: hasAnySourceCap ? sourcesCap.toString(2) : null,
    maxCollectible: effectiveCap.toString(2),
  }
}
