/**
 * Unified, strictly price-free pure helpers for:
 * 1. Detecting PostgreSQL / pg-mem missing-table/schema errors (`42P01` / `3F000`)
 *    without ever swallowing real DB failures (permission denied, lock timeout,
 *    connection drop, syntax error, etc.).
 * 2. Resolving single-line purchase <-> sale contract allocation pairings under one
 *    canonical truth rule shared by AllocationMatrix, CustomerBusiness, and Richer.
 */

export function isMissingRelationOrSchemaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; message?: unknown }
  if (typeof e.code === 'string' && e.code.length > 0) {
    return e.code === '42P01' || e.code === '3F000'
  }
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : ''
  return (
    (msg.includes('relation') && msg.includes('does not exist')) ||
    (msg.includes('schema') && (msg.includes('does not exist') || msg.includes('not found')))
  )
}

export interface LineAllocationSide {
  allocationId: string
  pairedAllocationId?: string | null
  /** Primary quantity for conservation checking (e.g., ordered box qty, delivered qty, or ton). Null when unknown. */
  qty: number | null
}

export type PairingResolutionMode =
  | 'explicit'
  | 'unique_1x1'
  | 'unique_1xN'
  | 'unique_Nx1'
  | 'ambiguous_mxn'

export interface ResolvedAllocationPair<
  P extends LineAllocationSide = LineAllocationSide,
  S extends LineAllocationSide = LineAllocationSide,
> {
  purchase: P
  sale: S
  /** True when the 1:1 pairing is factually established (explicit or uniquely forced 1x1/1xN/Nx1). */
  deterministic: boolean
  mode: PairingResolutionMode
  /** Paired quantity when deterministic; strictly null when ambiguous_mxn (NEVER fabricate 1:1 tonnage). */
  qty: number | null
}

export interface FulfillmentLinePairingResult<
  P extends LineAllocationSide = LineAllocationSide,
  S extends LineAllocationSide = LineAllocationSide,
> {
  /** Factually determined 1:1 pairs (explicit conserved pairs + unique 1x1 / 1xN / Nx1). */
  deterministicPairs: Array<ResolvedAllocationPair<P, S>>
  /** Co-fulfilled ambiguous pairs (true M>=2 x N>=2 without explicit pairing, or non-conserved mismatch); qty is ALWAYS null. */
  ambiguousPairs: Array<ResolvedAllocationPair<P, S>>
  /** Purchases not deterministically paired (e.g., ambiguous MxN or single-sided lines). */
  unpairedPurchases: P[]
  /** Sales not deterministically paired (e.g., ambiguous MxN or single-sided lines). */
  unpairedSales: S[]
  /** True iff this line has an ambiguous M>=2 x N>=2 remainder (or conservation conflict). */
  hasAmbiguousMxn: boolean
}

const EPS = 1e-6

function round3(value: number): number {
  return Number(value.toFixed(3))
}

function isValidFiniteQty(v: number | null | undefined): v is number {
  return v !== null && v !== undefined && Number.isFinite(v)
}

/**
 * Canonical single-line purchase <-> sale pairing resolver.
 *
 * IMPORTANT: Always invoke on the FULL un-pruned allocations of the fulfillment line
 * (or pass truePurchaseCount / trueSaleCount from the un-pruned DB row counts) BEFORE
 * applying any caller-level permission filtering, so hiding another contract never
 * turns an ambiguous 2x2 line into a false deterministic 1x1!
 */
export function resolveFulfillmentLinePairing<
  P extends LineAllocationSide,
  S extends LineAllocationSide,
>(input: {
  purchases: ReadonlyArray<P>
  sales: ReadonlyArray<S>
  /** True un-pruned purchase allocation count on this fulfillment_line in DB (defaults to purchases.length). */
  truePurchaseCount?: number
  /** True un-pruned sale allocation count on this fulfillment_line in DB (defaults to sales.length). */
  trueSaleCount?: number
  /** Tolerance for quantity conservation checks (default 1e-6). */
  epsilon?: number
}): FulfillmentLinePairingResult<P, S> {
  const eps = input.epsilon ?? EPS
  const purchases = [...input.purchases]
  const sales = [...input.sales]

  if (purchases.length === 0 || sales.length === 0) {
    return {
      deterministicPairs: [],
      ambiguousPairs: [],
      unpairedPurchases: purchases,
      unpairedSales: sales,
      hasAmbiguousMxn: false,
    }
  }

  const deterministicPairs: Array<ResolvedAllocationPair<P, S>> = []
  const ambiguousPairs: Array<ResolvedAllocationPair<P, S>> = []
  const pairedPIds = new Set<string>()
  const pairedSIds = new Set<string>()
  const saleById = new Map(sales.map((s) => [s.allocationId, s]))

  // 1) Explicit paired_allocation_id 1:1 matches (must be non-conflicting AND quantity-conserved)
  for (const p of purchases) {
    if (pairedPIds.has(p.allocationId)) continue
    let candidate: S | undefined
    if (p.pairedAllocationId) {
      const target = saleById.get(p.pairedAllocationId)
      if (target && !pairedSIds.has(target.allocationId)) {
        // Reject conflicting back-pointer
        if (!target.pairedAllocationId || target.pairedAllocationId === p.allocationId) {
          candidate = target
        }
      }
    } else {
      const pointingSales = sales.filter(
        (s) => !pairedSIds.has(s.allocationId) && s.pairedAllocationId === p.allocationId,
      )
      // Require unambiguous single sale pointing to this purchase
      if (pointingSales.length === 1) {
        candidate = pointingSales[0]
      }
    }
    if (!candidate) continue

    const pQty = p.qty
    const sQty = candidate.qty
    const pHasQty = isValidFiniteQty(pQty)
    const sHasQty = isValidFiniteQty(sQty)
    // Enforce quantity conservation when both sides carry known quantities
    if (pHasQty && sHasQty && Math.abs(pQty - sQty) > eps) {
      continue
    }

    pairedPIds.add(p.allocationId)
    pairedSIds.add(candidate.allocationId)
    const pairQty =
      pHasQty && sHasQty
        ? round3(Math.min(pQty, sQty))
        : pHasQty
          ? round3(pQty)
          : sHasQty
            ? round3(sQty)
            : null
    deterministicPairs.push({
      purchase: p,
      sale: candidate,
      deterministic: true,
      mode: 'explicit',
      qty: pairQty,
    })
  }

  // 2) Remaining unpaired allocations on this line
  const remPurchases = purchases.filter((p) => !pairedPIds.has(p.allocationId))
  const remSales = sales.filter((s) => !pairedSIds.has(s.allocationId))
  if (remPurchases.length === 0 || remSales.length === 0) {
    return {
      deterministicPairs,
      ambiguousPairs,
      unpairedPurchases: remPurchases,
      unpairedSales: remSales,
      hasAmbiguousMxn: false,
    }
  }

  const truePCount = Math.max(purchases.length, input.truePurchaseCount ?? purchases.length)
  const trueSCount = Math.max(sales.length, input.trueSaleCount ?? sales.length)
  const trueRemP = Math.max(remPurchases.length, truePCount - pairedPIds.size)
  const trueRemS = Math.max(remSales.length, trueSCount - pairedSIds.size)

  if (trueRemP === 1 && trueRemS === 1) {
    const p = remPurchases[0]!
    const s = remSales[0]!
    const pQty = p.qty
    const sQty = s.qty
    const pHasQty = isValidFiniteQty(pQty)
    const sHasQty = isValidFiniteQty(sQty)
    const pairQty =
      pHasQty && sHasQty
        ? round3(Math.min(pQty, sQty))
        : pHasQty
          ? round3(pQty)
          : sHasQty
            ? round3(sQty)
            : null
    deterministicPairs.push({
      purchase: p,
      sale: s,
      deterministic: true,
      mode: 'unique_1x1',
      qty: pairQty,
    })
    return {
      deterministicPairs,
      ambiguousPairs,
      unpairedPurchases: [],
      unpairedSales: [],
      hasAmbiguousMxn: false,
    }
  }

  if (trueRemP === 1 && trueRemS > 1) {
    const p = remPurchases[0]!
    const pQty = p.qty
    const pHasQty = isValidFiniteQty(pQty)
    const knownSaleSum = remSales.reduce((acc, s) => acc + (isValidFiniteQty(s.qty) ? s.qty : 0), 0)
    // Conservation check: total sales cannot exceed the sole purchase qty
    if (!pHasQty || knownSaleSum <= pQty + eps) {
      for (const s of remSales) {
        const sQty = s.qty
        const sHasQty = isValidFiniteQty(sQty)
        const pairQty =
          pHasQty && sHasQty
            ? round3(Math.min(pQty, sQty))
            : sHasQty
              ? round3(sQty)
              : null
        deterministicPairs.push({
          purchase: p,
          sale: s,
          deterministic: true,
          mode: 'unique_1xN',
          qty: pairQty,
        })
      }
      return {
        deterministicPairs,
        ambiguousPairs,
        unpairedPurchases: [],
        unpairedSales: [],
        hasAmbiguousMxn: false,
      }
    }
  }

  if (trueRemP > 1 && trueRemS === 1) {
    const s = remSales[0]!
    const sQty = s.qty
    const sHasQty = isValidFiniteQty(sQty)
    const knownPurchaseSum = remPurchases.reduce((acc, p) => acc + (isValidFiniteQty(p.qty) ? p.qty : 0), 0)
    // Conservation check: total purchases cannot exceed the sole sale qty
    if (!sHasQty || knownPurchaseSum <= sQty + eps) {
      for (const p of remPurchases) {
        const pQty = p.qty
        const pHasQty = isValidFiniteQty(pQty)
        const pairQty =
          pHasQty && sHasQty
            ? round3(Math.min(pQty, sQty))
            : pHasQty
              ? round3(pQty)
              : null
        deterministicPairs.push({
          purchase: p,
          sale: s,
          deterministic: true,
          mode: 'unique_Nx1',
          qty: pairQty,
        })
      }
      return {
        deterministicPairs,
        ambiguousPairs,
        unpairedPurchases: [],
        unpairedSales: [],
        hasAmbiguousMxn: false,
      }
    }
  }

  // True M>=2 x N>=2 ambiguous line (or conservation mismatch): NEVER fabricate 1:1 paired tonnage!
  for (const p of remPurchases) {
    for (const s of remSales) {
      ambiguousPairs.push({
        purchase: p,
        sale: s,
        deterministic: false,
        mode: 'ambiguous_mxn',
        qty: null,
      })
    }
  }
  return {
    deterministicPairs,
    ambiguousPairs,
    unpairedPurchases: remPurchases,
    unpairedSales: remSales,
    hasAmbiguousMxn: true,
  }
}
