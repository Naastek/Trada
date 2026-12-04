import {
  buildPriceFreeAllocationMatrix,
  type AllocationMatrixPerspective,
  type PriceFreeAllocationChildRow,
  type PriceFreeAllocationMatrixRow,
  type PriceFreeAllocationMatrixSummary,
  type Queryable,
} from '@trada/core-db'
import type { RicherBusinessRepository } from './businessRepository.js'
import { isGlobalReader, type ContractLine, type Currency, type LegalContract, type RicherActor } from './domain.js'
import { effectiveContractUnitPrice } from './postgresRepositoryHelpers.js'
import { getWarehousePoolMwacMap, type WarehousePoolMwacSnapshot } from './warehousePoolCostLedger.js'

export type MarginCalculationStatus =
  | 'ok'
  | 'pending_price_or_tax'
  | 'missing_mwac_evidence'
  | 'fx_rate_required'
  | 'no_matched_qty'

export interface RicherAllocationMatrixChildRow extends PriceFreeAllocationChildRow {
  saleCurrency: Currency | null
  purchaseCurrency: Currency | null
  currency: Currency | null
  estimatedRevenueAmount: number | null
  estimatedPurchaseCostAmount: number | null
  estimatedOtherCostAmount: number
  estimatedMarginAmount: number | null
  estimatedMarginRate: number | null
  marginStatus: MarginCalculationStatus
  marginStatusNote: string | null
  costSourceLabel: string
}

export interface RicherAllocationMatrixRow extends Omit<PriceFreeAllocationMatrixRow, 'children'> {
  currency: Currency | null
  estimatedRevenueAmount: number | null
  estimatedPurchaseCostAmount: number | null
  estimatedOtherCostAmount: number
  estimatedMarginAmount: number | null
  estimatedMarginRate: number | null
  marginStatus: MarginCalculationStatus
  marginStatusNote: string | null
  hasUnallocatedAmountItems: boolean
  children: RicherAllocationMatrixChildRow[]
}

export interface RicherAllocationCurrencySummary {
  currency: Currency
  estimatedRevenueAmount: number
  estimatedPurchaseCostAmount: number
  estimatedOtherCostAmount: number
  estimatedMarginAmount: number
  estimatedMarginRate: number | null
  pricedRowCount: number
  pendingRowCount: number
}

export interface RicherAllocationMatrixResult {
  perspective: AllocationMatrixPerspective
  summary: PriceFreeAllocationMatrixSummary & {
    byCurrency: RicherAllocationCurrencySummary[]
    pendingMarginRowCount: number
    fxBlockedRowCount: number
  }
  rows: RicherAllocationMatrixRow[]
}

function round2(n: number): number {
  return Number(n.toFixed(2))
}

function lineUnitPriceNumber(line: ContractLine): number | null {
  if (line.pricingMode === 'unit_price' && line.unitPrice != null) {
    const v = Number(line.unitPrice)
    return Number.isFinite(v) ? v : null
  }
  if (line.totalAmount != null && line.quantity != null) {
    const t = Number(line.totalAmount)
    const q = Number(line.quantity)
    if (Number.isFinite(t) && Number.isFinite(q) && q > 0) return t / q
  }
  return null
}

function resolveContractUnitPricing(
  contract: LegalContract | null,
  preferredFolioContractProductId: string | null,
  localProductId: string | null,
): {
  unitPrice: number | null
  currency: Currency | null
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | null
  taxRate: number | null
} {
  if (!contract) {
    return { unitPrice: null, currency: null, taxBasis: null, taxRate: null }
  }
  const lines = contract.lines ?? []
  const matchedLine =
    (preferredFolioContractProductId
      ? lines.find((l) => l.folioContractProductId === preferredFolioContractProductId)
      : null) ??
    (localProductId ? lines.find((l) => l.productId === localProductId) : null) ??
    (lines.length === 1 ? lines[0] : null)

  if (matchedLine) {
    const up = lineUnitPriceNumber(matchedLine)
    const tr = matchedLine.taxRate != null ? Number(matchedLine.taxRate) : contract.taxRate != null ? Number(contract.taxRate) : null
    return {
      unitPrice: up,
      currency: contract.currency ?? null,
      taxBasis: matchedLine.taxBasis ?? contract.taxBasis ?? null,
      taxRate: tr !== null && Number.isFinite(tr) ? tr : null,
    }
  }
  const headerStr = effectiveContractUnitPrice(contract)
  const up = headerStr != null ? Number(headerStr) : null
  const tr = contract.taxRate != null ? Number(contract.taxRate) : null
  return {
    unitPrice: up !== null && Number.isFinite(up) ? up : null,
    currency: contract.currency ?? null,
    taxBasis: contract.taxBasis ?? null,
    taxRate: tr !== null && Number.isFinite(tr) ? tr : null,
  }
}

/** Normalize an amount to tax-exclusive basis if taxBasis differs between sale and purchase. */
function toTaxExclusiveUnitPrice(
  unitPrice: number,
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | null,
  taxRate: number | null,
): number | null {
  if (taxBasis === 'tax_exclusive') return unitPrice
  if (taxBasis === 'tax_inclusive') {
    if (taxRate === null || !Number.isFinite(taxRate) || taxRate < 0) return null
    return unitPrice / (1 + taxRate / 100)
  }
  return null
}

function resolveMwacCost(
  mwacMap: Map<string, WarehousePoolMwacSnapshot>,
  warehouseFolioId: string | null,
  localProductId: string | null,
  preferredCurrency: Currency | null,
  preferredTaxBasis: 'tax_inclusive' | 'tax_exclusive' | null,
): { unitCost: number | null; currency: Currency | null; taxBasis: 'tax_inclusive' | 'tax_exclusive' | null; reason: string | null } {
  if (!warehouseFolioId || !localProductId) {
    return { unitCost: null, currency: null, taxBasis: null, reason: '缺少港口仓或产品映射' }
  }
  const exactKey =
    preferredCurrency && preferredTaxBasis
      ? `${warehouseFolioId}::${localProductId}::${preferredCurrency}::${preferredTaxBasis}`
      : null
  const snap =
    (exactKey ? mwacMap.get(exactKey) : undefined) ??
    mwacMap.get(`${warehouseFolioId}::${localProductId}`) ??
    null
  if (!snap) {
    return { unitCost: null, currency: null, taxBasis: null, reason: '缺入库单价证据' }
  }
  if (snap.runningMwacUnitCost === null) {
    return {
      unitCost: null,
      currency: snap.currency,
      taxBasis: snap.taxBasis,
      reason: snap.missingReason ?? '缺入库单价证据',
    }
  }
  return {
    unitCost: snap.runningMwacUnitCost,
    currency: snap.currency,
    taxBasis: snap.taxBasis,
    reason: null,
  }
}

export async function buildRicherAllocationMatrix(
  pool: Queryable,
  repository: RicherBusinessRepository,
  actor: RicherActor,
  params: {
    perspective: AllocationMatrixPerspective
    query?: string | null
    productId?: string | null
    warehouseId?: string | null
  },
): Promise<RicherAllocationMatrixResult> {
  const [contracts, executions, otherCosts, mwacMap] = await Promise.all([
    repository.listLegalContracts(actor),
    repository.listExecutions(actor),
    repository.listOtherCosts(actor),
    getWarehousePoolMwacMap(pool),
  ])

  const contractByFolioId = new Map<string, LegalContract>()
  const contractById = new Map<string, LegalContract>()
  const allowedFolioIds = new Set<string>()
  for (const c of contracts) {
    contractById.set(c.id, c)
    if (c.folioContractId) {
      contractByFolioId.set(c.folioContractId, c)
      allowedFolioIds.add(c.folioContractId)
    }
  }

  // Resolve folioProductId -> localProductId via folio_source_bindings if present
  const localProductByFolioId = new Map<string, string>()
  try {
    const bindings = await pool.query<{ source_id: string; folio_record_id: string }>(
      `select source_id, folio_record_id from folio_source_bindings where source_table = 'products' and status = 'active'`,
    )
    for (const b of bindings.rows) {
      localProductByFolioId.set(b.folio_record_id, b.source_id)
    }
  } catch {
    // Fallback when running in memory/isolated test
  }

  // 1. Build shared price-free quantity skeleton from @trada/core-db
  const baseMatrix = await buildPriceFreeAllocationMatrix(pool, {
    perspective: params.perspective,
    query: params.query,
    productId: params.productId,
    warehouseId: params.warehouseId,
    allowedContractIds: isGlobalReader(actor) ? null : allowedFolioIds,
  })

  // 2. Index L2 delivered executions by (purchaseFolioId, saleFolioId, productId)
  const execBucket = new Map<string, { revenue: number; purchaseCost: number; freightAndDirect: number; count: number }>()
  for (const exec of executions) {
    const pContract = exec.purchaseContractId ? contractById.get(exec.purchaseContractId) ?? null : null
    const sContract = exec.saleContractId ? contractById.get(exec.saleContractId) ?? null : null
    const pFolio = pContract?.folioContractId ?? (exec.costSourceMode === 'warehouse_pool_mwac' ? `MWAC:${exec.targetWarehouseFolioId ?? ''}` : '')
    const sFolio = sContract?.folioContractId ?? ''
    if (!sFolio && !pFolio) continue
    const key = `${pFolio}::${sFolio}`
    const cur = execBucket.get(key) ?? { revenue: 0, purchaseCost: 0, freightAndDirect: 0, count: 0 }
    cur.revenue += Number(exec.profitSnapshot.revenueAmount) || 0
    cur.purchaseCost += Number(exec.profitSnapshot.purchaseCostAmount) || 0
    cur.freightAndDirect +=
      (Number(exec.profitSnapshot.freightCostAmount) || 0) +
      (Number(exec.profitSnapshot.allocatedDirectCostAmount) || 0)
    cur.count += 1
    execBucket.set(key, cur)
  }

  // 3. Index L3 other costs by (purchaseContractId, saleContractId) & currency
  const otherCostByPair = new Map<string, Map<Currency, number>>()
  for (const oc of otherCosts) {
    const eff = Number(oc.effectiveAmount)
    if (!Number.isFinite(eff) || eff === 0) continue
    const pFolio = oc.purchaseContractId ? (contractById.get(oc.purchaseContractId)?.folioContractId ?? '') : ''
    const sFolio = oc.saleContractId ? (contractById.get(oc.saleContractId)?.folioContractId ?? '') : ''
    if (!pFolio && !sFolio) continue
    const key = `${pFolio}::${sFolio}`
    const cMap = otherCostByPair.get(key) ?? new Map<Currency, number>()
    cMap.set(oc.currency, round2((cMap.get(oc.currency) ?? 0) + eff))
    otherCostByPair.set(key, cMap)
  }

  // 4. Enrich each row & child with L1/L2/L3 estimated margin while strictly enforcing the 3 financial redlines
  const currencyRollup = new Map<Currency, RicherAllocationCurrencySummary>()
  let pendingMarginRowCount = 0
  let fxBlockedRowCount = 0

  const enrichChild = (child: PriceFreeAllocationChildRow): RicherAllocationMatrixChildRow => {
    const costSourceLabel =
      child.rowType === 'stockpile_exposure'
        ? '在港备库敞口'
        : child.rowType === 'unmatched_gap'
          ? '未配货缺口'
          : child.costSourceMode === 'warehouse_pool_mwac'
            ? '混放备库池移动加权'
            : child.supplyMode === 'port_warehouse'
              ? '指定备库源合同'
              : '直发源采购合同'

    if (child.rowType === 'stockpile_exposure' || child.rowType === 'unmatched_gap' || child.matchedTotalQty <= 0) {
      return {
        ...child,
        saleCurrency: null,
        purchaseCurrency: null,
        currency: null,
        estimatedRevenueAmount: null,
        estimatedPurchaseCostAmount: null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'no_matched_qty',
        marginStatusNote: child.rowType === 'unmatched_gap' ? '未配货缺口不计入毛利' : '待售敞口不计入毛利',
        costSourceLabel,
      }
    }

    const pContract = child.purchaseFolioContractId ? contractByFolioId.get(child.purchaseFolioContractId) ?? null : null
    const sContract = child.saleFolioContractId ? contractByFolioId.get(child.saleFolioContractId) ?? null : null
    const localProdId = localProductByFolioId.get(child.productId) ?? null

    const salePricing = resolveContractUnitPricing(sContract, child.saleFolioContractProductId, localProdId)
    const purchasePricing =
      child.costSourceMode === 'warehouse_pool_mwac'
        ? (() => {
            const mwac = resolveMwacCost(
              mwacMap,
              child.warehouseFolioId,
              localProdId,
              salePricing.currency,
              salePricing.taxBasis,
            )
            return {
              unitPrice: mwac.unitCost,
              currency: mwac.currency,
              taxBasis: mwac.taxBasis,
              taxRate: null as number | null,
              mwacReason: mwac.reason,
            }
          })()
        : {
            ...resolveContractUnitPricing(pContract, child.purchaseFolioContractProductId, localProdId),
            mwacReason: null as string | null,
          }

    // L2 actual delivered snapshot
    const pairExecKey =
      child.costSourceMode === 'warehouse_pool_mwac'
        ? `MWAC:${child.warehouseFolioId ?? ''}::${child.saleFolioContractId ?? ''}`
        : `${child.purchaseFolioContractId ?? ''}::${child.saleFolioContractId ?? ''}`
    const deliveredExec = execBucket.get(pairExecKey) ?? null

    // Redline 1: MWAC missing evidence -> strictly null, NEVER silent 0
    if (child.costSourceMode === 'warehouse_pool_mwac' && purchasePricing.unitPrice === null && !deliveredExec) {
      return {
        ...child,
        saleCurrency: salePricing.currency,
        purchaseCurrency: purchasePricing.currency,
        currency: salePricing.currency,
        estimatedRevenueAmount:
          salePricing.unitPrice !== null ? round2(child.matchedTotalQty * salePricing.unitPrice) : null,
        estimatedPurchaseCostAmount: null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'missing_mwac_evidence',
        marginStatusNote: purchasePricing.mwacReason ?? '缺入库单价证据',
        costSourceLabel,
      }
    }

    // Redline 2: Missing unit price or currency on either side -> strictly null
    if (
      (salePricing.unitPrice === null || !salePricing.currency) &&
      !deliveredExec
    ) {
      return {
        ...child,
        saleCurrency: salePricing.currency,
        purchaseCurrency: purchasePricing.currency,
        currency: salePricing.currency ?? purchasePricing.currency,
        estimatedRevenueAmount: null,
        estimatedPurchaseCostAmount:
          purchasePricing.unitPrice !== null ? round2(child.matchedTotalQty * purchasePricing.unitPrice) : null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'pending_price_or_tax',
        marginStatusNote: '待补齐销售单价或币种',
        costSourceLabel,
      }
    }
    if (
      (purchasePricing.unitPrice === null || !purchasePricing.currency) &&
      !deliveredExec
    ) {
      return {
        ...child,
        saleCurrency: salePricing.currency,
        purchaseCurrency: purchasePricing.currency,
        currency: salePricing.currency ?? purchasePricing.currency,
        estimatedRevenueAmount:
          salePricing.unitPrice !== null ? round2(child.matchedTotalQty * salePricing.unitPrice) : null,
        estimatedPurchaseCostAmount: null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'pending_price_or_tax',
        marginStatusNote: '待补齐采购单价或币种',
        costSourceLabel,
      }
    }

    // Redline 3: Cross-currency without explicitFxRate -> strictly null, show dual original currencies
    const sCur = salePricing.currency ?? purchasePricing.currency
    const pCur = purchasePricing.currency ?? salePricing.currency
    if (sCur && pCur && sCur !== pCur && !child.explicitFxRate) {
      return {
        ...child,
        saleCurrency: sCur,
        purchaseCurrency: pCur,
        currency: null,
        estimatedRevenueAmount:
          salePricing.unitPrice !== null ? round2(child.matchedTotalQty * salePricing.unitPrice) : null,
        estimatedPurchaseCostAmount:
          purchasePricing.unitPrice !== null ? round2(child.matchedTotalQty * purchasePricing.unitPrice) : null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'fx_rate_required',
        marginStatusNote: `跨币种待锁汇（${sCur} / ${pCur}）`,
        costSourceLabel,
      }
    }

    // Align tax basis when sale & purchase differ
    let alignedSaleUnit = salePricing.unitPrice
    let alignedPurchaseUnit = purchasePricing.unitPrice
    if (
      alignedSaleUnit !== null &&
      alignedPurchaseUnit !== null &&
      salePricing.taxBasis &&
      purchasePricing.taxBasis &&
      salePricing.taxBasis !== purchasePricing.taxBasis
    ) {
      const sExcl = toTaxExclusiveUnitPrice(alignedSaleUnit, salePricing.taxBasis, salePricing.taxRate)
      const pExcl = toTaxExclusiveUnitPrice(alignedPurchaseUnit, purchasePricing.taxBasis, purchasePricing.taxRate)
      if (sExcl === null || pExcl === null) {
        return {
          ...child,
          saleCurrency: sCur,
          purchaseCurrency: pCur,
          currency: sCur,
          estimatedRevenueAmount: null,
          estimatedPurchaseCostAmount: null,
          estimatedOtherCostAmount: 0,
          estimatedMarginAmount: null,
          estimatedMarginRate: null,
          marginStatus: 'pending_price_or_tax',
          marginStatusNote: '采销含税口径不一致，待补齐税率后自动对齐',
          costSourceLabel,
        }
      }
      alignedSaleUnit = sExcl
      alignedPurchaseUnit = pExcl
    }

    const fxFactor = sCur && pCur && sCur !== pCur && child.explicitFxRate ? child.explicitFxRate : 1
    const pendingRev = alignedSaleUnit !== null ? child.reservedPendingQty * alignedSaleUnit : 0
    const pendingCost = alignedPurchaseUnit !== null ? child.reservedPendingQty * alignedPurchaseUnit * fxFactor : 0

    const deliveredRev = deliveredExec
      ? deliveredExec.revenue
      : alignedSaleUnit !== null
        ? child.deliveredQty * alignedSaleUnit
        : 0
    const deliveredCost = deliveredExec
      ? deliveredExec.purchaseCost
      : alignedPurchaseUnit !== null
        ? child.deliveredQty * alignedPurchaseUnit * fxFactor
        : 0
    const deliveredFreightDirect = deliveredExec ? deliveredExec.freightAndDirect : 0

    const pairOtherCost = sCur ? (otherCostByPair.get(pairExecKey)?.get(sCur) ?? 0) : 0
    const totalOtherCost = round2(deliveredFreightDirect + pairOtherCost)
    const totalRev = round2(deliveredRev + pendingRev)
    const totalCost = round2(deliveredCost + pendingCost)
    const margin = round2(totalRev - totalCost - totalOtherCost)
    const marginRate = totalRev > 0 ? Number(((margin / totalRev) * 100).toFixed(2)) : null

    return {
      ...child,
      saleCurrency: sCur,
      purchaseCurrency: pCur,
      currency: sCur,
      estimatedRevenueAmount: totalRev,
      estimatedPurchaseCostAmount: totalCost,
      estimatedOtherCostAmount: totalOtherCost,
      estimatedMarginAmount: margin,
      estimatedMarginRate: marginRate,
      marginStatus: 'ok',
      marginStatusNote:
        sCur && pCur && sCur !== pCur && child.explicitFxRate
          ? `按锁定汇率 ${child.explicitFxRate} 折算 ${sCur}`
          : null,
      costSourceLabel,
    }
  }

  const enrichedRows: RicherAllocationMatrixRow[] = baseMatrix.rows.map((row) => {
    const primaryContract = contractByFolioId.get(row.contractId) ?? null
    const hasUnallocatedAmountItems = Boolean(
      primaryContract?.amountItems?.some((ai) => ai.status !== 'paid' && ai.status !== 'received'),
    )
    const enrichedChildren = row.children.map(enrichChild)
    const linkChildren = enrichedChildren.filter(
      (c) => c.rowType === 'contract_link' || c.rowType === 'warehouse_pool',
    )

    if (linkChildren.length === 0) {
      return {
        ...row,
        currency: primaryContract?.currency ?? null,
        estimatedRevenueAmount: null,
        estimatedPurchaseCostAmount: null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'no_matched_qty',
        marginStatusNote: '尚未建立配货或履约匹配',
        hasUnallocatedAmountItems,
        children: enrichedChildren,
      }
    }

    const fxBlocked = linkChildren.find((c) => c.marginStatus === 'fx_rate_required')
    if (fxBlocked) {
      fxBlockedRowCount += 1
      return {
        ...row,
        currency: null,
        estimatedRevenueAmount: null,
        estimatedPurchaseCostAmount: null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'fx_rate_required',
        marginStatusNote: fxBlocked.marginStatusNote ?? '跨币种待锁汇',
        hasUnallocatedAmountItems,
        children: enrichedChildren,
      }
    }

    const mwacMissing = linkChildren.find((c) => c.marginStatus === 'missing_mwac_evidence')
    if (mwacMissing) {
      pendingMarginRowCount += 1
      return {
        ...row,
        currency: primaryContract?.currency ?? null,
        estimatedRevenueAmount: null,
        estimatedPurchaseCostAmount: null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'missing_mwac_evidence',
        marginStatusNote: mwacMissing.marginStatusNote ?? '缺入库单价证据',
        hasUnallocatedAmountItems,
        children: enrichedChildren,
      }
    }

    const pendingChild = linkChildren.find((c) => c.marginStatus === 'pending_price_or_tax')
    if (pendingChild) {
      pendingMarginRowCount += 1
      return {
        ...row,
        currency: primaryContract?.currency ?? null,
        estimatedRevenueAmount: null,
        estimatedPurchaseCostAmount: null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'pending_price_or_tax',
        marginStatusNote: pendingChild.marginStatusNote ?? '待补齐单价/税率',
        hasUnallocatedAmountItems,
        children: enrichedChildren,
      }
    }

    const childCurrencies = new Set(linkChildren.map((c) => c.currency).filter((c): c is Currency => Boolean(c)))
    if (childCurrencies.size > 1) {
      fxBlockedRowCount += 1
      return {
        ...row,
        currency: null,
        estimatedRevenueAmount: null,
        estimatedPurchaseCostAmount: null,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: null,
        estimatedMarginRate: null,
        marginStatus: 'fx_rate_required',
        marginStatusNote: `子配货跨多币种（${[...childCurrencies].join(' / ')}），请展开逐行查看`,
        hasUnallocatedAmountItems,
        children: enrichedChildren,
      }
    }

    const cur = [...childCurrencies][0] ?? primaryContract?.currency ?? null
    const rev = round2(linkChildren.reduce((acc, c) => acc + (c.estimatedRevenueAmount ?? 0), 0))
    const cost = round2(linkChildren.reduce((acc, c) => acc + (c.estimatedPurchaseCostAmount ?? 0), 0))
    const other = round2(linkChildren.reduce((acc, c) => acc + c.estimatedOtherCostAmount, 0))
    const margin = round2(rev - cost - other)
    const marginRate = rev > 0 ? Number(((margin / rev) * 100).toFixed(2)) : null

    if (cur) {
      const bucket = currencyRollup.get(cur) ?? {
        currency: cur,
        estimatedRevenueAmount: 0,
        estimatedPurchaseCostAmount: 0,
        estimatedOtherCostAmount: 0,
        estimatedMarginAmount: 0,
        estimatedMarginRate: null,
        pricedRowCount: 0,
        pendingRowCount: 0,
      }
      bucket.estimatedRevenueAmount = round2(bucket.estimatedRevenueAmount + rev)
      bucket.estimatedPurchaseCostAmount = round2(bucket.estimatedPurchaseCostAmount + cost)
      bucket.estimatedOtherCostAmount = round2(bucket.estimatedOtherCostAmount + other)
      bucket.estimatedMarginAmount = round2(bucket.estimatedMarginAmount + margin)
      bucket.estimatedMarginRate =
        bucket.estimatedRevenueAmount > 0
          ? Number(((bucket.estimatedMarginAmount / bucket.estimatedRevenueAmount) * 100).toFixed(2))
          : null
      bucket.pricedRowCount += 1
      currencyRollup.set(cur, bucket)
    }

    return {
      ...row,
      currency: cur,
      estimatedRevenueAmount: rev,
      estimatedPurchaseCostAmount: cost,
      estimatedOtherCostAmount: other,
      estimatedMarginAmount: margin,
      estimatedMarginRate: marginRate,
      marginStatus: 'ok',
      marginStatusNote: null,
      hasUnallocatedAmountItems,
      children: enrichedChildren,
    }
  })

  return {
    perspective: baseMatrix.perspective,
    summary: {
      ...baseMatrix.summary,
      byCurrency: [...currencyRollup.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
      pendingMarginRowCount,
      fxBlockedRowCount,
    },
    rows: enrichedRows,
  }
}
