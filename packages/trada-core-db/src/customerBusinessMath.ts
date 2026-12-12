import { formatFenToMoney, parseMoneyToFen } from './businessCosts.js'
import { isTonUnit } from './contracts.js'
import type {
  CurrencyShareBar,
  CustomerShareSummary,
  PanoramaCostRow,
  PanoramaCostSummaryItem,
  TonnageShareSegment,
} from './customerBusinessTypes.js'

const SCALE_4 = 10_000n

/**
 * Parses a decimal string/number into BigInt scaled by 10^scale using exact string arithmetic.
 * Never routes through IEEE-754 floats for monetary strings.
 */
export function parseDecimalToScaledBigInt(value: string | number | null | undefined, scale: number): bigint | null {
  if (value === null || value === undefined) return null
  const raw = typeof value === 'number' ? (Number.isFinite(value) ? value.toString() : '') : String(value).trim()
  if (!raw) return null
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(raw)
  if (!match) return null
  const sign = match[1] === '-' ? -1n : 1n
  const intPart = match[2]!
  const fracRaw = match[3] ?? ''
  const factor = 10n ** BigInt(scale)
  if (fracRaw.length <= scale) {
    const padded = fracRaw.padEnd(scale, '0')
    return sign * (BigInt(intPart) * factor + BigInt(padded || '0'))
  }
  const keep = fracRaw.slice(0, scale)
  const nextDigit = Number(fracRaw[scale] ?? '0')
  let units = BigInt(intPart) * factor + BigInt(keep || '0')
  if (nextDigit >= 5) units += 1n
  return sign * units
}

/**
 * Rounded half-up division for signed BigInt.
 */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new Error('Division by zero')
  const neg = (numerator < 0n) !== (denominator < 0n)
  const a = numerator < 0n ? -numerator : numerator
  const b = denominator < 0n ? -denominator : denominator
  const q = a / b
  const r = a % b
  const rounded = r * 2n >= b ? q + 1n : q
  return neg ? -rounded : rounded
}

export function round3(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export interface ContractLinePricingInput {
  contractProductId?: string | null
  contractLineId?: string | null
  productId: string
  agreedQuantity: number | string | null
  agreedUnit: string | null
  unitWeightKg: number | string | null
  agreedQtyTon: number | string | null
  pricingMode: 'unit_price' | 'total_amount' | string | null
  unitPrice: number | string | null
  lineTotalAmount: number | string | null
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | string | null
  taxRate: number | string | null
  productMasterUnitWeightKg?: number | null
}

export interface ContractValuationInput {
  folioContractId: string
  contractKind: string
  documentNature: string
  addendumMode: 'incremental' | 'override' | null
  parentContractId: string | null
  currency: string | null
  totalAmount: number | string | null
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | string | null
  taxRate: number | string | null
  headerQuantity?: number | string | null
  headerQuantityUnit?: string | null
  headerPricingMode?: 'unit_price' | 'total_amount' | string | null
  headerUnitPrice?: number | string | null
  lines: ReadonlyArray<ContractLinePricingInput>
}

export interface ComputedContractTonnage {
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedTon: number | null
  isFrameworkUnlimited: boolean
  tonMissingReason: string | null
}

/**
 * Computes standardized physical tonnage for a contract.
 * - Line-level vs header-level are mutually exclusive to prevent double counting.
 * - Never back-calculates tonnage from prices, and never coerces null to 0.
 */
export function computeContractAgreedTon(input: ContractValuationInput): ComputedContractTonnage {
  const isFramework = input.documentNature === 'framework'
  if (input.lines.length > 0) {
    let totalTon = 0
    let coveredLineCount = 0
    let missingWeightLineCount = 0
    let unlimitedLineCount = 0
    let totalQty = 0
    const units = new Set<string>()

    for (const line of input.lines) {
      const qtyNum = line.agreedQuantity != null && line.agreedQuantity !== '' ? Number(line.agreedQuantity) : null
      const tonNum = line.agreedQtyTon != null && line.agreedQtyTon !== '' ? Number(line.agreedQtyTon) : null
      const unit = line.agreedUnit?.trim() || null
      if (unit) units.add(unit)

      if (qtyNum != null && Number.isFinite(qtyNum) && qtyNum > 0) {
        totalQty += qtyNum
      }

      if (tonNum != null && Number.isFinite(tonNum) && tonNum > 0) {
        totalTon += tonNum
        coveredLineCount += 1
        continue
      }

      if (qtyNum != null && Number.isFinite(qtyNum) && qtyNum > 0) {
        if (isTonUnit(unit)) {
          totalTon += qtyNum
          coveredLineCount += 1
          continue
        }
        const weightKg =
          line.unitWeightKg != null && Number(line.unitWeightKg) > 0
            ? Number(line.unitWeightKg)
            : line.productMasterUnitWeightKg != null && line.productMasterUnitWeightKg > 0
              ? line.productMasterUnitWeightKg
              : null
        if (weightKg != null && Number.isFinite(weightKg) && weightKg > 0) {
          totalTon += (qtyNum * weightKg) / 1000
          coveredLineCount += 1
          continue
        }
        missingWeightLineCount += 1
      } else {
        unlimitedLineCount += 1
      }
    }

    const allUnlimited = isFramework && coveredLineCount === 0 && missingWeightLineCount === 0 && unlimitedLineCount === input.lines.length
    if (allUnlimited) {
      return {
        agreedQuantity: null,
        agreedUnit: units.size === 1 ? [...units][0]! : null,
        agreedTon: null,
        isFrameworkUnlimited: true,
        tonMissingReason: '框架协议未约定总量',
      }
    }

    if (missingWeightLineCount > 0) {
      return {
        agreedQuantity: null,
        agreedUnit: units.size === 1 ? [...units][0]! : null,
        agreedTon: null,
        isFrameworkUnlimited: false,
        tonMissingReason: '缺净重无法折吨',
      }
    }

    if (coveredLineCount === 0) {
      return {
        agreedQuantity: null,
        agreedUnit: units.size === 1 ? [...units][0]! : null,
        agreedTon: null,
        isFrameworkUnlimited: isFramework,
        tonMissingReason: isFramework ? '框架协议未约定总量' : '未填写约定数量',
      }
    }

    // Zero silent-zero guard: when known-tonnage lines mix with unknown/blank-quantity lines,
    // never silently treat unknown lines as 0 or report the contract as fully covered.
    if (unlimitedLineCount > 0) {
      return {
        agreedQuantity: null,
        agreedUnit: units.size === 1 ? [...units][0]! : null,
        agreedTon: null,
        isFrameworkUnlimited: false,
        tonMissingReason: '部分产品行缺少约定数量',
      }
    }

    return {
      agreedQuantity: totalQty > 0 && units.size <= 1 ? round3(totalQty) : null,
      agreedUnit: units.size === 1 ? [...units][0]! : null,
      agreedTon: round3(totalTon),
      isFrameworkUnlimited: false,
      tonMissingReason: null,
    }
  }

  // Fallback to contract header quantity only when no product lines exist
  const headerQty = input.headerQuantity != null && input.headerQuantity !== '' ? Number(input.headerQuantity) : null
  const headerUnit = input.headerQuantityUnit?.trim() || null
  if (headerQty != null && Number.isFinite(headerQty) && headerQty > 0) {
    if (isTonUnit(headerUnit)) {
      return {
        agreedQuantity: round3(headerQty),
        agreedUnit: headerUnit,
        agreedTon: round3(headerQty),
        isFrameworkUnlimited: false,
        tonMissingReason: null,
      }
    }
    return {
      agreedQuantity: round3(headerQty),
      agreedUnit: headerUnit,
      agreedTon: null,
      isFrameworkUnlimited: false,
      tonMissingReason: '缺净重无法折吨',
    }
  }

  return {
    agreedQuantity: null,
    agreedUnit: headerUnit,
    agreedTon: null,
    isFrameworkUnlimited: isFramework,
    tonMissingReason: isFramework ? '框架协议未约定总量' : '未填写约定数量',
  }
}

function applyTaxInclusiveFen(
  rawFen: bigint,
  taxBasis: string | null | undefined,
  taxRate: string | number | null | undefined,
): { fen: bigint | null; missingReason: string | null } {
  if (taxBasis === 'tax_inclusive') {
    return { fen: rawFen, missingReason: null }
  }
  if (taxBasis === 'tax_exclusive') {
    const rateUnits = parseDecimalToScaledBigInt(taxRate, 4) // rate% * 10000
    if (rateUnits === null || rateUnits < 0n) {
      return { fen: null, missingReason: '不含税合同缺少税率' }
    }
    // rawFen * (100 + rate) / 100 = rawFen * (100 * 10000 + rateUnits) / (100 * 10000)
    const denom = 100n * SCALE_4
    const taxInclFen = divRoundHalfUp(rawFen * (denom + rateUnits), denom)
    return { fen: taxInclFen, missingReason: null }
  }
  return { fen: null, missingReason: '缺少含税/不含税口径' }
}

/**
 * Computes tax-inclusive contract total in minor units (fen, BigInt).
 * - Line-level vs header-level are mutually exclusive to prevent double counting.
 * - Requires explicit ISO currency; never defaults to CNY.
 */
export function computeContractTaxInclusiveAmountFen(input: ContractValuationInput): {
  currency: string | null
  amountFen: bigint | null
  amountText: string | null
  missingReason: string | null
} {
  const currency = input.currency?.trim() || null
  if (!currency) {
    return { currency: null, amountFen: null, amountText: null, missingReason: '缺少币种' }
  }

  // Prefer product lines when at least one line carries pricing terms
  const pricedLines = input.lines.filter(
    (l) =>
      (l.pricingMode === 'total_amount' && l.lineTotalAmount != null && l.lineTotalAmount !== '') ||
      (l.unitPrice != null && l.unitPrice !== '' && l.agreedQuantity != null && l.agreedQuantity !== ''),
  )

  if (pricedLines.length > 0) {
    // If there are unpriced lines mixed with priced lines, refuse partial silent summation
    if (pricedLines.length < input.lines.length) {
      return { currency, amountFen: null, amountText: null, missingReason: '部分产品行缺少单价或数量' }
    }

    let totalFen = 0n
    for (const line of pricedLines) {
      let lineRawFen: bigint | null = null
      if (line.pricingMode === 'total_amount' && line.lineTotalAmount != null && line.lineTotalAmount !== '') {
        try {
          lineRawFen = parseMoneyToFen(line.lineTotalAmount)
        } catch {
          lineRawFen = null
        }
      } else {
        const qtyUnits = parseDecimalToScaledBigInt(line.agreedQuantity, 3)
        const priceMicro = parseDecimalToScaledBigInt(line.unitPrice, 6)
        if (qtyUnits !== null && priceMicro !== null && qtyUnits > 0n && priceMicro >= 0n) {
          // qty (1e-3) * price (1e-6) = 1e-9; to fen (1e-2) divide by 1e7
          lineRawFen = divRoundHalfUp(qtyUnits * priceMicro, 10_000_000n)
        }
      }
      if (lineRawFen === null) {
        return { currency, amountFen: null, amountText: null, missingReason: '缺少有效单价或总价' }
      }
      const effTaxBasis = line.taxBasis ?? input.taxBasis
      const effTaxRate = line.taxRate ?? input.taxRate
      const taxRes = applyTaxInclusiveFen(lineRawFen, effTaxBasis, effTaxRate)
      if (taxRes.fen === null) {
        return { currency, amountFen: null, amountText: null, missingReason: taxRes.missingReason }
      }
      totalFen += taxRes.fen
    }
    return {
      currency,
      amountFen: totalFen,
      amountText: formatFenToMoney(totalFen),
      missingReason: null,
    }
  }

  // Header-level fallback
  let headerRawFen: bigint | null = null
  if (input.totalAmount != null && input.totalAmount !== '') {
    try {
      headerRawFen = parseMoneyToFen(input.totalAmount)
    } catch {
      headerRawFen = null
    }
  } else if (
    input.headerPricingMode !== 'total_amount' &&
    input.headerQuantity != null &&
    input.headerQuantity !== '' &&
    input.headerUnitPrice != null &&
    input.headerUnitPrice !== ''
  ) {
    const qtyUnits = parseDecimalToScaledBigInt(input.headerQuantity, 3)
    const priceMicro = parseDecimalToScaledBigInt(input.headerUnitPrice, 6)
    if (qtyUnits !== null && priceMicro !== null && qtyUnits > 0n && priceMicro >= 0n) {
      headerRawFen = divRoundHalfUp(qtyUnits * priceMicro, 10_000_000n)
    }
  }

  if (headerRawFen === null) {
    return { currency, amountFen: null, amountText: null, missingReason: '缺少合同金额或单价' }
  }

  // When header total_amount is directly recorded without explicit tax_basis, require tax_basis
  // so tax-exclusive amounts are never silently treated as tax-inclusive.
  const taxRes = applyTaxInclusiveFen(headerRawFen, input.taxBasis, input.taxRate)
  if (taxRes.fen === null) {
    return { currency, amountFen: null, amountText: null, missingReason: taxRes.missingReason }
  }

  return {
    currency,
    amountFen: taxRes.fen,
    amountText: formatFenToMoney(taxRes.fen),
    missingReason: null,
  }
}

/**
 * Computes order contract amount strictly from settled contract unit price (BigInt exact math).
 * Returns null when pricing terms are missing (never fakes 0 or revenue).
 */
export function computeOrderContractAmountFen(input: {
  quantity: number | string | null
  quantityUnit: string | null
  qtyTon: number | string | null
  contractUnitPrice: number | string | null
  contractAgreedUnit: string | null
  currency: string | null
}): { currency: string | null; amountFen: bigint | null; amountText: string | null; missingReason: string | null } {
  const currency = input.currency?.trim() || null
  if (!currency) {
    return { currency: null, amountFen: null, amountText: null, missingReason: '合同缺少币种' }
  }
  const priceMicro = parseDecimalToScaledBigInt(input.contractUnitPrice, 6)
  if (priceMicro === null || priceMicro < 0n) {
    return { currency, amountFen: null, amountText: null, missingReason: '合同未约定落定单价' }
  }
  const priceByTon = isTonUnit(input.contractAgreedUnit)
  const effectiveQty = priceByTon
    ? parseDecimalToScaledBigInt(input.qtyTon, 3)
    : parseDecimalToScaledBigInt(input.quantity, 3)

  if (effectiveQty === null || effectiveQty <= 0n) {
    return {
      currency,
      amountFen: null,
      amountText: null,
      missingReason: priceByTon ? '缺折合吨数无法按吨计价' : '缺少有效数量',
    }
  }
  // qty (1e-3) * price (1e-6) = 1e-9 -> fen (1e-2) divide by 1e7
  const fen = divRoundHalfUp(effectiveQty * priceMicro, 10_000_000n)
  return {
    currency,
    amountFen: fen,
    amountText: formatFenToMoney(fen),
    missingReason: null,
  }
}

export interface DenominatorContractCandidate {
  folioContractId: string
  subBusinessId: string
  subBusinessName: string
  isVirtualSubBusiness: boolean
  contractKind: string
  documentNature: string
  addendumMode: 'incremental' | 'override' | null
  parentContractId: string | null
  agreedTon: number | null
  isFrameworkUnlimited: boolean
  currency: string | null
  taxInclusiveAmountFen: bigint | null
}

/**
 * Classifies which sales contracts belong to the 100% customer denominator (Redline #1):
 * - Strictly ONLY executable sales contracts (purchase/transport/other/costs never enter).
 * - Aligns strictly with `pacta.ts` `assertExecutableContractNature`:
 *   - `documentNature === 'framework'` is NEVER executable on its own (always excluded from denominator,
 *     fulfilled via child executable contracts).
 *   - `documentNature === 'addendum' && addendumMode === 'override'` merges into parent and is NEVER
 *     counted additively (even if parent is outside the current slice).
 *   - `documentNature === 'addendum' && addendumMode === 'incremental'` is included ONLY when its parent
 *     contract (if referenced) belongs to the same customer slice.
 */
export function evaluateDenominatorEligibility(
  contracts: ReadonlyArray<DenominatorContractCandidate>,
): Map<string, { included: boolean; reason: string | null }> {
  const result = new Map<string, { included: boolean; reason: string | null }>()
  const saleContracts = contracts.filter((c) => c.contractKind === 'sale')
  const saleIdSet = new Set(saleContracts.map((c) => c.folioContractId))

  for (const c of contracts) {
    if (c.contractKind !== 'sale') {
      result.set(c.folioContractId, { included: false, reason: '非销售合同不计入销售分母' })
      continue
    }
    if (c.documentNature === 'framework') {
      result.set(c.folioContractId, {
        included: false,
        reason: c.isFrameworkUnlimited
          ? '框架协议未约定总量，不计入可执行销售分母'
          : '框架协议须由名下执行子合同履约，不独立计入销售分母',
      })
      continue
    }
    if (c.documentNature === 'addendum' && c.addendumMode === 'override') {
      result.set(c.folioContractId, {
        included: false,
        reason:
          c.parentContractId && saleIdSet.has(c.parentContractId)
            ? '覆盖型补充协议不与原合同重复累加'
            : '覆盖型补充协议父合同不在当前客户范围内，不可孤立计入分母',
      })
      continue
    }
    if (c.documentNature === 'addendum' && c.parentContractId && !saleIdSet.has(c.parentContractId)) {
      result.set(c.folioContractId, {
        included: false,
        reason: '补充协议父合同不在当前客户范围内，不可孤立计入分母',
      })
      continue
    }
    result.set(c.folioContractId, { included: true, reason: null })
  }

  return result
}

export interface SubBusinessShareBucket {
  subBusinessId: string
  name: string
  isVirtual: boolean
  saleTon: number | null
  saleTonCoveredCount: number
  saleTonMissingCount: number
  saleTonSharePercent: number | null
  saleAmountsByCurrency: Map<string, { fen: bigint; sharePercent: number | null }>
  saleAmountMissingCount: number
}

/**
 * Computes customer-level 100% share summary across sub-businesses (including virtual `__ungrouped__`).
 * - Selecting a sub-business filter in the UI must NEVER mutate this denominator.
 * - Multi-currency amounts produce separate independent 100% bars per ISO currency (never cross-currency summed).
 */
export function computeCustomerShareSummary(
  contracts: ReadonlyArray<DenominatorContractCandidate>,
  subBusinessMeta: ReadonlyArray<{ id: string; name: string; isVirtual: boolean }>,
): {
  eligibility: Map<string, { included: boolean; reason: string | null }>
  bySubBusiness: Map<string, SubBusinessShareBucket>
  shareSummary: CustomerShareSummary
} {
  const eligibility = evaluateDenominatorEligibility(contracts)
  const bySubBusiness = new Map<string, SubBusinessShareBucket>()

  for (const sb of subBusinessMeta) {
    bySubBusiness.set(sb.id, {
      subBusinessId: sb.id,
      name: sb.name,
      isVirtual: sb.isVirtual,
      saleTon: null,
      saleTonCoveredCount: 0,
      saleTonMissingCount: 0,
      saleTonSharePercent: null,
      saleAmountsByCurrency: new Map(),
      saleAmountMissingCount: 0,
    })
  }

  let totalTon = 0
  let totalTonCoveredCount = 0
  let totalTonMissingCount = 0
  let totalAmountMissingCount = 0

  const currencyTotals = new Map<string, { totalFen: bigint; coveredCount: number }>()

  for (const c of contracts) {
    const elig = eligibility.get(c.folioContractId)
    if (!elig?.included) continue

    let bucket = bySubBusiness.get(c.subBusinessId)
    if (!bucket) {
      bucket = {
        subBusinessId: c.subBusinessId,
        name: c.subBusinessName,
        isVirtual: c.isVirtualSubBusiness,
        saleTon: null,
        saleTonCoveredCount: 0,
        saleTonMissingCount: 0,
        saleTonSharePercent: null,
        saleAmountsByCurrency: new Map(),
        saleAmountMissingCount: 0,
      }
      bySubBusiness.set(c.subBusinessId, bucket)
    }

    if (c.agreedTon !== null && Number.isFinite(c.agreedTon) && c.agreedTon > 0) {
      bucket.saleTon = round3((bucket.saleTon ?? 0) + c.agreedTon)
      bucket.saleTonCoveredCount += 1
      totalTon += c.agreedTon
      totalTonCoveredCount += 1
    } else {
      bucket.saleTonMissingCount += 1
      totalTonMissingCount += 1
    }

    if (c.currency && c.taxInclusiveAmountFen !== null && c.taxInclusiveAmountFen > 0n) {
      const existingCurr = bucket.saleAmountsByCurrency.get(c.currency)
      bucket.saleAmountsByCurrency.set(c.currency, {
        fen: (existingCurr?.fen ?? 0n) + c.taxInclusiveAmountFen,
        sharePercent: null,
      })
      const totCurr = currencyTotals.get(c.currency)
      currencyTotals.set(c.currency, {
        totalFen: (totCurr?.totalFen ?? 0n) + c.taxInclusiveAmountFen,
        coveredCount: (totCurr?.coveredCount ?? 0) + 1,
      })
    } else {
      bucket.saleAmountMissingCount += 1
      totalAmountMissingCount += 1
    }
  }

  const roundedTotalTon = totalTonCoveredCount > 0 ? round3(totalTon) : null
  const tonnageSegments: TonnageShareSegment[] = []

  if (roundedTotalTon !== null && roundedTotalTon > 0) {
    for (const bucket of bySubBusiness.values()) {
      if (bucket.saleTon !== null && bucket.saleTon > 0) {
        const pct = round2((bucket.saleTon / roundedTotalTon) * 100)
        bucket.saleTonSharePercent = pct
        tonnageSegments.push({
          subBusinessId: bucket.subBusinessId,
          name: bucket.name,
          valueTon: bucket.saleTon,
          sharePercent: pct,
          isVirtual: bucket.isVirtual,
        })
      }
    }
    tonnageSegments.sort((a, b) => {
      if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1
      return b.valueTon - a.valueTon
    })
  }

  const currencyBars: CurrencyShareBar[] = []
  const sortedCurrencies = [...currencyTotals.entries()].sort(([a], [b]) => a.localeCompare(b))

  for (const [currency, { totalFen, coveredCount }] of sortedCurrencies) {
    const segments: CurrencyShareBar['segments'] = []
    if (totalFen > 0n) {
      for (const bucket of bySubBusiness.values()) {
        const item = bucket.saleAmountsByCurrency.get(currency)
        if (!item || item.fen <= 0n) continue
        // Exact percentage to 2 decimals using BigInt: roundHalfUp(fen * 10000 / totalFen) / 100
        const pctBp = divRoundHalfUp(item.fen * 10_000n, totalFen)
        const pct = Number(pctBp) / 100
        item.sharePercent = pct
        segments.push({
          subBusinessId: bucket.subBusinessId,
          name: bucket.name,
          amount: formatFenToMoney(item.fen),
          sharePercent: pct,
          isVirtual: bucket.isVirtual,
        })
      }
      segments.sort((a, b) => {
        if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1
        const aFen = bySubBusiness.get(a.subBusinessId)?.saleAmountsByCurrency.get(currency)?.fen ?? 0n
        const bFen = bySubBusiness.get(b.subBusinessId)?.saleAmountsByCurrency.get(currency)?.fen ?? 0n
        return bFen > aFen ? 1 : bFen < aFen ? -1 : 0
      })
    }
    currencyBars.push({
      currency,
      totalAmount: formatFenToMoney(totalFen),
      coveredCount,
      segments,
    })
  }

  return {
    eligibility,
    bySubBusiness,
    shareSummary: {
      tonnage: {
        totalTon: roundedTotalTon,
        coveredCount: totalTonCoveredCount,
        missingCount: totalTonMissingCount,
        segments: tonnageSegments,
      },
      currencies: currencyBars,
      amountMissingCount: totalAmountMissingCount,
    },
  }
}

/**
 * Summarizes deduplicated business costs by `(borneBy, currency)` strictly using `scopedAmount`.
 * - For `order_allocated` items, `scopedAmount` already reflects ONLY visible/in-scope allocations,
 *   never double-counting the whole-bill `effectiveAmount`.
 * - Never sums across different ISO currencies.
 */
export function summarizePanoramaCosts(
  costs: ReadonlyArray<Pick<PanoramaCostRow, 'borneBy' | 'currency' | 'scopedAmount'>>,
): PanoramaCostSummaryItem[] {
  const buckets = new Map<string, { borneBy: 'company' | 'supplier' | 'customer'; currency: string; fen: bigint; count: number }>()
  for (const row of costs) {
    if (row.scopedAmount === null || row.scopedAmount === '') continue
    let fen: bigint
    try {
      fen = parseMoneyToFen(row.scopedAmount)
    } catch {
      continue
    }
    const key = `${row.borneBy}:${row.currency}`
    const existing = buckets.get(key)
    if (existing) {
      existing.fen += fen
      existing.count += 1
    } else {
      buckets.set(key, { borneBy: row.borneBy, currency: row.currency, fen, count: 1 })
    }
  }
  const borneOrder: Record<string, number> = { company: 0, customer: 1, supplier: 2 }
  return [...buckets.values()]
    .sort((a, b) => (borneOrder[a.borneBy] ?? 9) - (borneOrder[b.borneBy] ?? 9) || a.currency.localeCompare(b.currency))
    .map((b) => ({
      borneBy: b.borneBy,
      currency: b.currency,
      totalScopedAmount: formatFenToMoney(b.fen),
      itemCount: b.count,
    }))
}
