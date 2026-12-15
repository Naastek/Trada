import { isGlobalReader } from './domain.js'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  computeSameCurrencyOrderCostsForExecution,
  isExecutionMonthLocked,
  listActiveOverrideRetroactiveGrants,
  listRicherFulfillmentFeed,
  markOverrideRetroactiveGrantsConsumed,
  type RicherFulfillmentFeedItem,
} from '@trada/core-db/richer-finance'
import {
  formatFenToMoney,
  listContractFulfillmentSummaries,
  resolveFulfillmentLinePairing,
  type PactaContractFulfillmentProgress,
} from '@trada/core-db/pacta-fulfillment'
import { acquireFulfillmentFinanceLocks } from '@trada/core-db/folio-master'
import { isTonUnit, resolveLocalSourceId, safeCoreTableColumns, safeCoreTableExists } from '@trada/core-db/folio-read'
import type {
  ContractEvidenceDocumentInput,
  ResolveVarianceSpecialLossInput,
  SyncPactaFulfillmentsInput,
} from './businessRepositoryTypes.js'
import { DecimalValue } from './decimal.js'
import {
  QUOTA_DEDUCTION_BASES,
  isOwnerVisibleToActor,
  type ContractAmountItem,
  type ContractFulfillmentProgressSummary,
  type ContractLine,
  type Currency,
  type Execution,
  type FreightOrder,
  type LegalContract,
  type QuotaDeductionBasis,
  type RicherActor,
  type RicherFulfillmentOverview,
  type RicherFulfillmentSyncItem,
  type RicherVarianceSpecialLossCandidate,
  type RicherVehicleGroupFreightCandidate,
  type SettlementQtyStatus,
  type SyncPactaFulfillmentsResult,
} from './domain.js'
import { HttpError } from './httpError.js'
import {
  audit,
  businessProfitSnapshot,
  dec,
  effectiveContractUnitPrice,
  insertSnapshot,
  loadContracts,
  loadExecutions,
  required,
  validDate,
  visibleOwnerAuthUserIds,
  withTransaction,
  type Queryable,
} from './postgresRepositoryHelpers.js'
import {
  previewWarehousePoolOutboundCost,
  recordWarehousePoolInbound,
  recordWarehousePoolOutbound,
  updateWarehousePoolInboundQuantity,
  updateWarehousePoolOutboundConsumption,
} from './warehousePoolCostLedger.js'

const ZERO = DecimalValue.fromUnits(0n)

function todayShanghaiDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function toDec(value: number | string | null | undefined, scale = 3): string | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return null
  return DecimalValue.parse(num.toFixed(scale)).toString(scale)
}

function boxesToTonDec(boxes: number | null, unitWeightKg: number | null): string | null {
  if (boxes === null || unitWeightKg === null || unitWeightKg <= 0) return null
  return DecimalValue.parse(boxes.toFixed(3))
    .multiply(DecimalValue.parse(unitWeightKg.toFixed(4)))
    .divide(DecimalValue.parse('1000'))
    .toString(4)
}

/**
 * Probes whether the `pacta.fulfillment_lines` table exists.
 * IMPORTANT: Call this on a top-level Pool (outside an open transaction) so a missing schema
 * never aborts an active PostgreSQL transaction; works identically on real PostgreSQL and pg-mem.
 */
export async function hasPactaTables(queryable: Queryable): Promise<boolean> {
  return safeCoreTableExists(queryable, 'pacta', 'fulfillment_lines')
}

function summarizeContractProgress(
  raw: PactaContractFulfillmentProgress,
  contractBasis: QuotaDeductionBasis,
): ContractFulfillmentProgressSummary {
  const products = raw.productProgress
  const isFrameworkUnlimited =
    products.length > 0
      ? products.every((p) => p.isFrameworkUnlimited)
      : raw.documentNature === 'framework'
  const agreedUnits = new Set(products.map((p) => p.agreedUnit).filter((u): u is string => Boolean(u)))
  const agreedUnit = agreedUnits.size === 1 ? [...agreedUnits][0]! : null
  const useTonTotals = agreedUnit ? isTonUnit(agreedUnit) : false

  let agreedTotal: number | null = null
  let remainingTotal: number | null = null
  let isOverDispatched = false

  if (!isFrameworkUnlimited && products.some((p) => p.agreedQuantity != null)) {
    agreedTotal = Number(
      products.reduce((acc, p) => acc + (p.agreedQuantity ?? 0), 0).toFixed(3),
    )
    const remParts = products.filter((p) => p.remainingAvailableQty != null)
    if (remParts.length > 0) {
      remainingTotal = Number(
        remParts.reduce((acc, p) => acc + (p.remainingAvailableQty ?? 0), 0).toFixed(3),
      )
      isOverDispatched = remParts.some((p) => (p.remainingAvailableQty ?? 0) < -1e-6)
    }
  }

  const orderedPendingPickupTotal = Number(
    products
      .reduce((acc, p) => acc + (useTonTotals ? p.orderedPendingPickupTon : p.orderedPendingPickupBoxQty), 0)
      .toFixed(useTonTotals ? 4 : 3),
  )
  const inTransitTotal = Number(
    products
      .reduce((acc, p) => acc + (useTonTotals ? p.pickedUpInTransitTon : p.pickedUpInTransitBoxQty), 0)
      .toFixed(useTonTotals ? 4 : 3),
  )
  const pickedUpTotal = Number(
    products
      .reduce((acc, p) => acc + (useTonTotals ? p.actualPickedUpTon : p.actualPickedUpBoxQty), 0)
      .toFixed(useTonTotals ? 4 : 3),
  )
  const receivedTotal = Number(
    products
      .reduce((acc, p) => acc + (useTonTotals ? p.receivedTon : p.receivedBoxQty), 0)
      .toFixed(useTonTotals ? 4 : 3),
  )

  const settledDenominator = agreedTotal && agreedTotal > 0 ? agreedTotal : null
  const effectiveDeducted =
    contractBasis === 'outbound' || (contractBasis === 'auto_direction' && raw.contractKind === 'purchase')
      ? pickedUpTotal
      : receivedTotal
  const completionRate =
    settledDenominator !== null
      ? Number(Math.min(999, (effectiveDeducted / settledDenominator) * 100).toFixed(1))
      : null

  return {
    folioContractId: raw.contractId,
    quotaDeductionBasis: contractBasis,
    isFrameworkUnlimited,
    agreedTotal,
    agreedUnit,
    orderedPendingPickupTotal,
    inTransitTotal,
    pickedUpTotal,
    receivedTotal,
    remainingTotal,
    completionRate,
    isOverDispatched,
    summary: raw.summary,
    productProgress: products.map((p) => ({
      ...p,
      quotaDeductionBasis: p.quotaDeductionBasis ?? contractBasis,
    })),
    orders: raw.orders.map((o) => ({
      allocationId: o.allocationId,
      fulfillmentLineId: o.fulfillmentLineId,
      dispatchBatchId: o.dispatchBatchId,
      batchCode: o.batchCode,
      fulfillmentStatus: o.fulfillmentStatus,
      pickupStatus: o.pickupStatus,
      receiptStatus: o.receiptStatus,
      contractDirection: o.contractDirection,
      productId: o.productId,
      productName: o.productName,
      packageUnit: o.packageUnit,
      vehicleGroupCode: o.vehicleGroupCode,
      vehicleNumber: o.vehicleNumber,
      orderDate: o.orderDate,
      pickupDate: o.pickupDate,
      shippingDate: o.shippingDate,
      arrivalDate: o.arrivalDate,
      actualReceivedDate: o.actualReceivedDate,
      allocatedOrderedBoxQty: o.allocatedOrderedBoxQty,
      allocatedPickupBoxQty: o.allocatedPickupBoxQty,
      allocatedReceivedBoxQty: o.allocatedReceivedBoxQty,
      varianceBoxQty: o.varianceBoxQty,
      varianceReason: o.varianceReason,
    })),
  }
}

export async function attachContractFulfillmentProgress(
  queryable: Queryable,
  contracts: LegalContract[],
): Promise<LegalContract[]> {
  if (!contracts.length) return contracts
  const linkedFolioIds = new Set(
    contracts.map((c) => c.folioContractId).filter((id): id is string => Boolean(id)),
  )
  if (!linkedFolioIds.size) return contracts
  if (!(await hasPactaTables(queryable))) return contracts

  const summaries = await listContractFulfillmentSummaries(queryable)
  const byFolioId = new Map<string, PactaContractFulfillmentProgress>()
  for (const s of summaries) {
    if (linkedFolioIds.has(s.contractId)) {
      byFolioId.set(s.contractId, s)
    }
  }

  return contracts.map((contract) => {
    if (!contract.folioContractId) return contract
    const raw = byFolioId.get(contract.folioContractId)
    if (!raw) return contract
    return {
      ...contract,
      fulfillmentProgress: summarizeContractProgress(raw, contract.quotaDeductionBasis ?? 'auto_direction'),
    }
  })
}

type MatchedQuoteResult =
  | {
      matched: true
      lineId: string | null
      revisionId: string | null
      unitPrice: string
      pricingUnit: string
      pricingQty: DecimalValue
      amount: string
      currency: Currency
      taxBasis: 'tax_inclusive' | 'tax_exclusive'
      priceBasis: 'delivered' | 'ex_works'
      paymentDays: number | null
    }
  | {
      matched: false
      missingReason: string
    }

function lineEffectiveUnitPrice(line: ContractLine): string | null {
  if (line.pricingMode === 'unit_price') return line.unitPrice
  if (line.totalAmount && line.quantity) {
    return DecimalValue.parse(line.totalAmount).divide(DecimalValue.parse(line.quantity)).toString(6)
  }
  return null
}

export function matchContractQuoteForFulfillment(
  contract: LegalContract,
  localProductId: string | null,
  anchorDate: string,
  boxQuantity: DecimalValue,
  fallbackUnitWeightKg: number | null,
  fallbackPackageUnit: string,
  preferredFolioContractProductId?: string | null,
): MatchedQuoteResult {
  if (contract.status === 'archived') {
    return { matched: false, missingReason: `合同 ${contract.contractNumber} 已归档` }
  }
  const currency = contract.currency ?? 'CNY'
  const revisionId =
    contract.revisions.find((r) => r.revisionNumber === contract.currentRevision)?.id
    ?? contract.revisions.at(-1)?.id
    ?? null

  const lines = contract.lines ?? []
  const exactTierLine = preferredFolioContractProductId
    ? lines.find((line) => line.folioContractProductId === preferredFolioContractProductId && Boolean(lineEffectiveUnitPrice(line))) ?? null
    : null
  const productLines = localProductId
    ? lines.filter((line) => line.productId === localProductId && Boolean(lineEffectiveUnitPrice(line)))
    : []

  let chosenLine: ContractLine | null = exactTierLine
  if (!chosenLine && productLines.length > 0) {
    const activeOnDate = productLines.filter(
      (line) => (!line.validFrom || line.validFrom <= anchorDate) && (!line.validTo || line.validTo >= anchorDate),
    )
    const openEnded = productLines.filter((line) => !line.validTo)
    const pool = activeOnDate.length > 0 ? activeOnDate : openEnded.length > 0 ? openEnded : productLines
    chosenLine = [...pool].sort((left, right) => {
      const fromCmp = (right.validFrom ?? '').localeCompare(left.validFrom ?? '')
      if (fromCmp !== 0) return fromCmp
      const toCmp = (right.validTo ?? '9999-99-99').localeCompare(left.validTo ?? '9999-99-99')
      if (toCmp !== 0) return toCmp
      return (right.sortOrder - left.sortOrder) || right.createdAt.localeCompare(left.createdAt)
    })[0]!
  }

  let unitPrice: string | null = null
  let pricingUnit = fallbackPackageUnit || '箱'
  let unitWeightKg: number | null = fallbackUnitWeightKg
  let taxBasis = contract.taxBasis ?? 'tax_inclusive'
  let priceBasis = contract.priceBasis ?? 'delivered'
  let paymentDays = contract.paymentDays

  if (chosenLine) {
    unitPrice = lineEffectiveUnitPrice(chosenLine)
    pricingUnit = chosenLine.quantityUnit?.trim() || contract.quantityUnit?.trim() || pricingUnit
    if (chosenLine.unitWeightKg) {
      const w = Number(chosenLine.unitWeightKg)
      if (Number.isFinite(w) && w > 0) unitWeightKg = w
    }
    taxBasis = chosenLine.taxBasis ?? taxBasis
    priceBasis = chosenLine.priceBasis ?? priceBasis
    paymentDays = chosenLine.paymentDays ?? paymentDays
  } else {
    const headerUnitPrice = effectiveContractUnitPrice(contract)
    const productEligible =
      !localProductId
      || contract.productIds.length === 0
      || contract.productIds.includes(localProductId)
    if (headerUnitPrice && productEligible) {
      unitPrice = headerUnitPrice
      pricingUnit = contract.quantityUnit?.trim() || pricingUnit
    }
  }

  if (!unitPrice) {
    return {
      matched: false,
      missingReason: `合同 ${contract.contractNumber} 缺少该产品有效报价`,
    }
  }

  let pricingQty = boxQuantity
  if (isTonUnit(pricingUnit)) {
    if (!unitWeightKg || unitWeightKg <= 0) {
      return {
        matched: false,
        missingReason: `合同 ${contract.contractNumber} 按吨计价，但缺少单件净重`,
      }
    }
    pricingQty = boxQuantity
      .multiply(DecimalValue.parse(unitWeightKg.toFixed(4)))
      .divide(DecimalValue.parse('1000'))
  }

  const amount = pricingQty.multiply(DecimalValue.parse(unitPrice)).toString(2)
  return {
    matched: true,
    lineId: chosenLine?.id ?? null,
    revisionId,
    unitPrice,
    pricingUnit,
    pricingQty,
    amount,
    currency,
    taxBasis,
    priceBasis,
    paymentDays,
  }
}

export type PairedFulfillmentUnit = {
  syncKey: string
  item: RicherFulfillmentFeedItem
  purchaseAllocationId: string | null
  purchaseFolioContractId: string | null
  saleAllocationId: string | null
  saleFolioContractId: string | null
  orderedQty: number
  pickupQty: number | null
  receivedQty: number | null
  varianceQty: number | null
  /** True when the unit came from an ambiguous M>=2 x N>=2 line without explicit paired_allocation_id. */
  isAmbiguousMxnUnpaired?: boolean
}

export function pairFeedItemAllocations(item: RicherFulfillmentFeedItem): PairedFulfillmentUnit[] {
  const purchases = item.purchaseAllocations
  const sales = item.saleAllocations
  const units: PairedFulfillmentUnit[] = []

  const totalLineOrdered = Math.max(1, item.orderedBoxQty)
  const linePickup = item.pickupBoxQty ?? item.orderedBoxQty
  const isReceived = item.receiptStatus !== 'pending_receipt' && item.receivedBoxQty !== null

  const fallbackPickupForAlloc = (allocOrdered: number, allocPickup: number | null) => {
    if (allocPickup != null) return allocPickup
    if (item.pickupStatus !== 'picked_up') return null
    return Number(((allocOrdered / totalLineOrdered) * linePickup).toFixed(3))
  }
  const fallbackReceivedForAlloc = (allocOrdered: number, allocReceived: number | null) => {
    if (!isReceived) return null
    if (allocReceived != null) return allocReceived
    return Number(((allocOrdered / totalLineOrdered) * (item.receivedBoxQty ?? 0)).toFixed(3))
  }

  const pushSinglePurchase = (
    p: RicherFulfillmentFeedItem['purchaseAllocations'][number],
    orderedQty: number,
    pickupQty: number | null,
    receivedQty: number | null,
    isAmbiguousMxnUnpaired = false,
  ) => {
    const varianceQty =
      isReceived && receivedQty !== null
        ? Math.max(0, Number(((pickupQty ?? orderedQty) - receivedQty).toFixed(3)))
        : null
    units.push({
      syncKey: `${item.fulfillmentLineId}:${p.allocationId}:none`,
      item,
      purchaseAllocationId: p.allocationId,
      purchaseFolioContractId: p.folioContractId,
      saleAllocationId: null,
      saleFolioContractId: null,
      orderedQty: Number(orderedQty.toFixed(3)),
      pickupQty,
      receivedQty,
      varianceQty,
      ...(isAmbiguousMxnUnpaired ? { isAmbiguousMxnUnpaired: true } : {}),
    })
  }

  const pushSingleSale = (
    s: RicherFulfillmentFeedItem['saleAllocations'][number],
    orderedQty: number,
    pickupQty: number | null,
    receivedQty: number | null,
    isAmbiguousMxnUnpaired = false,
  ) => {
    const varianceQty =
      isReceived && receivedQty !== null
        ? Math.max(0, Number(((pickupQty ?? orderedQty) - receivedQty).toFixed(3)))
        : null
    units.push({
      syncKey: `${item.fulfillmentLineId}:none:${s.allocationId}`,
      item,
      purchaseAllocationId: null,
      purchaseFolioContractId: null,
      saleAllocationId: s.allocationId,
      saleFolioContractId: s.folioContractId,
      orderedQty: Number(orderedQty.toFixed(3)),
      pickupQty,
      receivedQty,
      varianceQty,
      ...(isAmbiguousMxnUnpaired ? { isAmbiguousMxnUnpaired: true } : {}),
    })
  }

  const pairing = resolveFulfillmentLinePairing({
    purchases: purchases.map((p) => ({
      allocationId: p.allocationId,
      pairedAllocationId: p.pairedAllocationId ?? null,
      qty: p.allocatedOrderedBoxQty,
      alloc: p,
    })),
    sales: sales.map((s) => ({
      allocationId: s.allocationId,
      pairedAllocationId: s.pairedAllocationId ?? null,
      qty: s.allocatedOrderedBoxQty,
      alloc: s,
    })),
  })

  // Track consumed quantities on each side so any unmatched tail on a deterministic 1x1/1xN/Nx1 line is preserved.
  const pRem = new Map(
    purchases.map((p) => [
      p.allocationId,
      {
        alloc: p,
        ordered: p.allocatedOrderedBoxQty,
        pickup: fallbackPickupForAlloc(p.allocatedOrderedBoxQty, p.allocatedPickupBoxQty),
        received: fallbackReceivedForAlloc(p.allocatedOrderedBoxQty, p.allocatedReceivedBoxQty),
      },
    ]),
  )
  const sRem = new Map(
    sales.map((s) => [
      s.allocationId,
      {
        alloc: s,
        ordered: s.allocatedOrderedBoxQty,
        pickup: fallbackPickupForAlloc(s.allocatedOrderedBoxQty, s.allocatedPickupBoxQty),
        received: fallbackReceivedForAlloc(s.allocatedOrderedBoxQty, s.allocatedReceivedBoxQty),
      },
    ]),
  )

  for (const pair of pairing.deterministicPairs) {
    const p = pair.purchase.alloc
    const s = pair.sale.alloc
    const orderedQty = Number(
      (pair.qty ?? Math.min(p.allocatedOrderedBoxQty, s.allocatedOrderedBoxQty)).toFixed(3),
    )
    const pickupQty =
      pair.mode === 'unique_Nx1'
        ? fallbackPickupForAlloc(orderedQty, p.allocatedPickupBoxQty)
        : pair.mode === 'unique_1xN'
          ? fallbackPickupForAlloc(orderedQty, s.allocatedPickupBoxQty)
          : fallbackPickupForAlloc(orderedQty, s.allocatedPickupBoxQty ?? p.allocatedPickupBoxQty)
    const receivedQty =
      pair.mode === 'unique_Nx1'
        ? fallbackReceivedForAlloc(orderedQty, p.allocatedReceivedBoxQty)
        : pair.mode === 'unique_1xN'
          ? fallbackReceivedForAlloc(orderedQty, s.allocatedReceivedBoxQty)
          : fallbackReceivedForAlloc(orderedQty, s.allocatedReceivedBoxQty ?? p.allocatedReceivedBoxQty)
    const varianceQty =
      isReceived && receivedQty !== null
        ? Math.max(0, Number(((pickupQty ?? orderedQty) - receivedQty).toFixed(3)))
        : null

    units.push({
      syncKey: `${item.fulfillmentLineId}:${p.allocationId}:${s.allocationId}`,
      item,
      purchaseAllocationId: p.allocationId,
      purchaseFolioContractId: p.folioContractId,
      saleAllocationId: s.allocationId,
      saleFolioContractId: s.folioContractId,
      orderedQty,
      pickupQty,
      receivedQty,
      varianceQty,
    })

    const pr = pRem.get(p.allocationId)
    if (pr) {
      pr.ordered = Number(Math.max(0, pr.ordered - orderedQty).toFixed(3))
      if (pr.pickup !== null && pickupQty !== null) pr.pickup = Number(Math.max(0, pr.pickup - pickupQty).toFixed(3))
      if (pr.received !== null && receivedQty !== null) pr.received = Number(Math.max(0, pr.received - receivedQty).toFixed(3))
    }
    const sr = sRem.get(s.allocationId)
    if (sr) {
      sr.ordered = Number(Math.max(0, sr.ordered - orderedQty).toFixed(3))
      if (sr.pickup !== null && pickupQty !== null) sr.pickup = Number(Math.max(0, sr.pickup - pickupQty).toFixed(3))
      if (sr.received !== null && receivedQty !== null) sr.received = Number(Math.max(0, sr.received - receivedQty).toFixed(3))
    }
  }

  // Emit remaining unpaired allocations (including ambiguous M>=2 x N>=2 lines without explicit paired_allocation_id,
  // single-sided purchase/sale lines, or any unallocated tail) as honest single-sided units — NEVER fabricate 1:1 FIFO pairs!
  const unpairedPurchaseIds = new Set(pairing.unpairedPurchases.map((p) => p.allocationId))
  const unpairedSaleIds = new Set(pairing.unpairedSales.map((s) => s.allocationId))
  for (const pr of pRem.values()) {
    if (pr.ordered <= 1e-6) continue
    const isAmbiguous = pairing.hasAmbiguousMxn && unpairedPurchaseIds.has(pr.alloc.allocationId)
    pushSinglePurchase(pr.alloc, pr.ordered, pr.pickup, pr.received, isAmbiguous)
  }
  for (const sr of sRem.values()) {
    if (sr.ordered <= 1e-6) continue
    const isAmbiguous = pairing.hasAmbiguousMxn && unpairedSaleIds.has(sr.alloc.allocationId)
    pushSingleSale(sr.alloc, sr.ordered, sr.pickup, sr.received, isAmbiguous)
  }

  return units
}

function resolveExecutionDealId(
  purchaseContract: LegalContract | null,
  saleContract: LegalContract | null,
): string | null {
  // M2M decoupling (TRADA-15 Rule 7.2): when purchase and sale belong to different deals
  // (e.g. shared bulk purchase contract serving multiple customer deals), prefer saleContract.dealId
  // so cross-deal executions are never silently dropped from reports.
  if (purchaseContract && saleContract) {
    if (purchaseContract.dealId && purchaseContract.dealId === saleContract.dealId) {
      return purchaseContract.dealId
    }
    return saleContract.dealId ?? purchaseContract.dealId ?? null
  }
  return saleContract?.dealId ?? purchaseContract?.dealId ?? null
}

function buildFrozenSettlementSnapshot(
  contract: LegalContract | null,
  effectivePaymentDays: number | null,
): Record<string, unknown> | null {
  if (!contract) return null
  return {
    contractId: contract.id,
    contractNumber: contract.contractNumber,
    settlementCycle: contract.settlementCycle ?? null,
    reconciliationDay: contract.reconciliationDay ?? null,
    reconciliationDaySecondary: contract.reconciliationDaySecondary ?? null,
    paymentAnchor: contract.paymentAnchor ?? null,
    paymentDays: effectivePaymentDays ?? contract.paymentDays ?? null,
  }
}

function inPlaceholders(count: number, startIndex = 1): string {
  return Array.from({ length: count }, (_, idx) => `$${startIndex + idx}`).join(', ')
}

function toDateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) {
    const year = value.getFullYear()
    const month = String(value.getMonth() + 1).padStart(2, '0')
    const day = String(value.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  const str = String(value).trim()
  return str.length >= 10 ? str.slice(0, 10) : str || null
}

type BatchSettlementLockIndex = {
  lockedExecutionIds: Set<string>
  lockedPeriodsByContractId: Map<string, Array<{ periodStart: string; periodEnd: string }>>
}

async function loadBatchSettlementLocks(
  queryable: Queryable,
  executionIds: readonly string[],
  contractIds: readonly string[],
): Promise<BatchSettlementLockIndex> {
  const uniqueExecIds = [...new Set(executionIds.filter(Boolean))]
  const uniqueContractIds = [...new Set(contractIds.filter(Boolean))]
  const lockedExecutionIds = new Set<string>()
  const lockedPeriodsByContractId = new Map<string, Array<{ periodStart: string; periodEnd: string }>>()

  const [lineRes, periodRes] = await Promise.all([
    uniqueExecIds.length > 0
      ? queryable.query<QueryResultRow & { execution_id: string }>(
          `select distinct sl.execution_id
           from settlement_lines sl
           join settlement_revisions sr on sr.id = sl.revision_id
           join settlement_periods sp on sp.id = sr.period_id
           where sl.execution_id in (${inPlaceholders(uniqueExecIds.length)}) and sp.status = 'confirmed'`,
          uniqueExecIds,
        )
      : Promise.resolve({ rows: [] as Array<QueryResultRow & { execution_id: string }> }),
    uniqueContractIds.length > 0
      ? queryable.query<
          QueryResultRow & {
            legal_contract_id: string
            period_start: Date | string
            period_end: Date | string
          }
        >(
          `select legal_contract_id, period_start, period_end
           from settlement_periods
           where legal_contract_id in (${inPlaceholders(uniqueContractIds.length)})
             and status = 'confirmed'`,
          uniqueContractIds,
        )
      : Promise.resolve({
          rows: [] as Array<
            QueryResultRow & {
              legal_contract_id: string
              period_start: Date | string
              period_end: Date | string
            }
          >,
        }),
  ])

  for (const row of lineRes.rows) {
    if (row.execution_id) lockedExecutionIds.add(String(row.execution_id))
  }
  for (const row of periodRes.rows) {
    const cid = String(row.legal_contract_id)
    const start = toDateOnly(row.period_start)
    const end = toDateOnly(row.period_end)
    if (!start || !end) continue
    const list = lockedPeriodsByContractId.get(cid) ?? []
    list.push({ periodStart: start, periodEnd: end })
    lockedPeriodsByContractId.set(cid, list)
  }

  return { lockedExecutionIds, lockedPeriodsByContractId }
}

function isLockedInBatchSettlementIndex(
  index: BatchSettlementLockIndex,
  executionId: string | null,
  contractIds: readonly string[],
  executionDate: string,
): boolean {
  if (executionId && index.lockedExecutionIds.has(executionId)) return true
  const dateOnly = toDateOnly(executionDate) ?? executionDate
  for (const cid of contractIds) {
    const periods = index.lockedPeriodsByContractId.get(cid)
    if (!periods) continue
    for (const p of periods) {
      if (dateOnly >= p.periodStart && dateOnly <= p.periodEnd) return true
    }
  }
  return false
}

type ExecutionExtraFinanceLockIndex = {
  lockedExecutionIds: Set<string>
  lockedFulfillmentLineIds: Set<string>
}

async function loadExecutionExtraFinanceLocks(
  client: Queryable,
  executionIds: readonly string[],
  fulfillmentLineIds: readonly string[],
): Promise<ExecutionExtraFinanceLockIndex> {
  const uniqueExecIds = [...new Set(executionIds.filter(Boolean))]
  const uniqueLineIds = [...new Set(fulfillmentLineIds.filter(Boolean))]
  const lockedExecutionIds = new Set<string>()
  const lockedFulfillmentLineIds = new Set<string>()
  if (!uniqueExecIds.length && !uniqueLineIds.length) {
    return { lockedExecutionIds, lockedFulfillmentLineIds }
  }

  const [hasStmtLines, hasInvAllocs, hasPayAllocs, hasProjections, hasReminders] = await Promise.all([
    uniqueExecIds.length > 0 ? safeCoreTableExists(client, 'public', 'ar_ap_statement_lines') : Promise.resolve(false),
    uniqueExecIds.length > 0 ? safeCoreTableExists(client, 'public', 'ar_ap_invoice_allocations') : Promise.resolve(false),
    uniqueExecIds.length > 0 ? safeCoreTableExists(client, 'public', 'ar_ap_payment_allocations') : Promise.resolve(false),
    uniqueLineIds.length > 0 ? safeCoreTableExists(client, 'pacta', 'order_finance_status_projections') : Promise.resolve(false),
    uniqueExecIds.length > 0 ? safeCoreTableExists(client, 'public', 'payment_reminder_settlements') : Promise.resolve(false),
  ])

  const reminderKeys = hasReminders
    ? uniqueExecIds.flatMap((id) => [`exec-pay:${id}`, `exec-rec:${id}`])
    : []

  const [stmtRes, invRes, payRes, projRes, remRes] = await Promise.all([
    hasStmtLines
      ? client
          .query<QueryResultRow & { source_id: string }>(
            `select distinct sl.source_id
             from ar_ap_statement_lines sl
             join ar_ap_statements s on s.id = sl.statement_id
             where sl.is_active_head = true
               and s.status = 'confirmed'
               and sl.source_type in ('execution_sale', 'execution_purchase')
               and sl.source_id in (${inPlaceholders(uniqueExecIds.length)})`,
            uniqueExecIds,
          )
          .catch(() => ({ rows: [] as Array<QueryResultRow & { source_id: string }> }))
      : Promise.resolve({ rows: [] as Array<QueryResultRow & { source_id: string }> }),
    hasInvAllocs
      ? client
          .query<QueryResultRow & { source_id: string }>(
            `select distinct ia.source_id
             from ar_ap_invoice_allocations ia
             join ar_ap_invoices i on i.id = ia.invoice_id
             where ia.is_active = true
               and i.status <> 'voided'
               and ia.source_type in ('execution_sale', 'execution_purchase')
               and ia.source_id in (${inPlaceholders(uniqueExecIds.length)})`,
            uniqueExecIds,
          )
          .catch(() => ({ rows: [] as Array<QueryResultRow & { source_id: string }> }))
      : Promise.resolve({ rows: [] as Array<QueryResultRow & { source_id: string }> }),
    hasPayAllocs
      ? client
          .query<QueryResultRow & { source_id: string }>(
            `select distinct pa.source_id
             from ar_ap_payment_allocations pa
             join ar_ap_payments p on p.id = pa.payment_id
             where pa.is_active = true
               and p.status <> 'voided'
               and pa.source_type in ('execution_sale', 'execution_purchase')
               and pa.source_id in (${inPlaceholders(uniqueExecIds.length)})`,
            uniqueExecIds,
          )
          .catch(() => ({ rows: [] as Array<QueryResultRow & { source_id: string }> }))
      : Promise.resolve({ rows: [] as Array<QueryResultRow & { source_id: string }> }),
    hasProjections
      ? client
          .query<QueryResultRow & { target_id: string }>(
            `select distinct target_id
             from pacta.order_finance_status_projections
             where target_kind = 'fulfillment_line'
               and target_id in (${inPlaceholders(uniqueLineIds.length)})
               and is_locked = true`,
            uniqueLineIds,
          )
          .catch(() => ({ rows: [] as Array<QueryResultRow & { target_id: string }> }))
      : Promise.resolve({ rows: [] as Array<QueryResultRow & { target_id: string }> }),
    hasReminders && reminderKeys.length > 0
      ? client
          .query<QueryResultRow & { reminder_key: string }>(
            `select reminder_key
             from payment_reminder_settlements
             where reminder_key in (${inPlaceholders(reminderKeys.length)})`,
            reminderKeys,
          )
          .catch(() => ({ rows: [] as Array<QueryResultRow & { reminder_key: string }> }))
      : Promise.resolve({ rows: [] as Array<QueryResultRow & { reminder_key: string }> }),
  ])

  for (const r of stmtRes.rows) if (r.source_id) lockedExecutionIds.add(String(r.source_id))
  for (const r of invRes.rows) if (r.source_id) lockedExecutionIds.add(String(r.source_id))
  for (const r of payRes.rows) if (r.source_id) lockedExecutionIds.add(String(r.source_id))
  for (const r of projRes.rows) if (r.target_id) lockedFulfillmentLineIds.add(String(r.target_id))
  for (const r of remRes.rows) {
    const key = String(r.reminder_key ?? '')
    if (key.startsWith('exec-pay:')) lockedExecutionIds.add(key.slice('exec-pay:'.length))
    else if (key.startsWith('exec-rec:')) lockedExecutionIds.add(key.slice('exec-rec:'.length))
  }

  return { lockedExecutionIds, lockedFulfillmentLineIds }
}

type AllocationMetadataRow = {
  fulfillmentRole: string | null
  costSourceMode: string | null
  explicitFxRate: string | null
  targetWarehouseFolioId: string | null
}

async function loadBatchAllocationMetadata(
  client: Queryable,
  allocationIds: readonly string[],
): Promise<Map<string, AllocationMetadataRow>> {
  const uniqueIds = [...new Set(allocationIds.filter(Boolean))]
  const result = new Map<string, AllocationMetadataRow>()
  if (!uniqueIds.length) return result

  const cols = await safeCoreTableColumns(client, 'pacta', 'contract_allocations')
  const selectParts = ['id']
  const hasRole = cols.has('fulfillment_role')
  const hasCostMode = cols.has('cost_source_mode')
  const hasFx = cols.has('explicit_fx_rate')
  const hasWh = cols.has('target_warehouse_folio_id')
  if (!hasRole && !hasCostMode && !hasFx && !hasWh) return result

  if (hasRole) selectParts.push('fulfillment_role')
  if (hasCostMode) selectParts.push('cost_source_mode')
  if (hasFx) selectParts.push('explicit_fx_rate')
  if (hasWh) selectParts.push('target_warehouse_folio_id')

  const res = await client.query<
    QueryResultRow & {
      id: string
      fulfillment_role?: string | null
      cost_source_mode?: string | null
      explicit_fx_rate?: string | number | null
      target_warehouse_folio_id?: string | null
    }
  >(
    `select ${selectParts.join(', ')}
     from pacta.contract_allocations
     where id in (${inPlaceholders(uniqueIds.length)})`,
    uniqueIds,
  )
  for (const row of res.rows) {
    result.set(String(row.id), {
      fulfillmentRole: row.fulfillment_role ?? null,
      costSourceMode: row.cost_source_mode ?? null,
      explicitFxRate: row.explicit_fx_rate != null ? String(row.explicit_fx_rate) : null,
      targetWarehouseFolioId: row.target_warehouse_folio_id ?? null,
    })
  }
  return result
}

async function isExecutionSettlementLocked(
  client: Queryable,
  executionId: string | null,
  contractIds: string[],
  executionDate: string,
): Promise<boolean> {
  if (executionId) {
    const lineLock = await client.query(
      `select 1 from settlement_lines sl
       join settlement_revisions sr on sr.id = sl.revision_id
       join settlement_periods sp on sp.id = sr.period_id
       where sl.execution_id = $1 and sp.status = 'confirmed' limit 1`,
      [executionId],
    )
    if (lineLock.rowCount) return true
  }
  if (contractIds.length > 0) {
    const periodLock = await client.query(
      `select 1 from settlement_periods
       where legal_contract_id = any($1::text[])
         and status = 'confirmed'
         and $2 between period_start and period_end
       limit 1`,
      [contractIds, executionDate],
    )
    if (periodLock.rowCount) return true
  }
  return false
}

function evaluateUnitPricing(
  unit: PairedFulfillmentUnit,
  purchaseContract: LegalContract | null,
  saleContract: LegalContract | null,
  localProductId: string | null,
) {
  const { item } = unit
  const isReceived = item.receiptStatus !== 'pending_receipt' && unit.receivedQty !== null
  const settlementQtyStatus: SettlementQtyStatus = isReceived ? 'actual_received' : 'estimated_in_transit'
  const executionDate =
    item.pickupDate ?? item.shippingDate ?? item.actualReceivedDate ?? item.arrivalDate ?? item.orderDate ?? todayShanghaiDate()

  const orderedDec = DecimalValue.parse(Math.max(0, unit.orderedQty).toFixed(3))
  const pickupNum = unit.pickupQty ?? unit.orderedQty
  const pickupDec = DecimalValue.parse(Math.max(0, pickupNum).toFixed(3))
  const receivedDec =
    isReceived && unit.receivedQty !== null
      ? DecimalValue.parse(Math.max(0, unit.receivedQty).toFixed(3))
      : null

  const purchaseBasis: QuotaDeductionBasis = purchaseContract?.quotaDeductionBasis ?? 'auto_direction'
  const saleBasis: QuotaDeductionBasis = saleContract?.quotaDeductionBasis ?? 'auto_direction'

  // Purchase costing precedence:
  // 1. Explicit `partial_receipt` or `damaged_loss` ALWAYS retains full pickup qty/cost (even when contract purchaseBasis is `received` or whole-order rejected).
  // 2. Explicit `reusable` ALWAYS follows received qty so re-dispatch never double-counts purchase cost.
  // 3. `null` (full receipt or legacy `received_with_variance` rows) preserves original purchaseBasis behavior.
  const isDamagedLoss =
    item.receiptStatus === 'partial_receipt' || item.returnDisposition === 'damaged_loss'
  const isExplicitPartialOrReject =
    item.receiptStatus === 'partial_receipt' ||
    item.receiptStatus === 'partial_return' ||
    item.receiptStatus === 'rejected'
  const purchasePricingBoxQty =
    isReceived && isDamagedLoss
      ? pickupDec
      : isReceived && item.returnDisposition === 'reusable' && receivedDec !== null
        ? receivedDec
        : purchaseBasis === 'received' && receivedDec !== null
          ? receivedDec
          : pickupDec
  // Sale revenue MUST stay 100% consistent with customer AR valuation (`arApSourceValuation.ts`):
  // whenever partial_receipt / partial_return / rejected is confirmed, customer revenue uses received qty;
  // otherwise defaults to ordered qty while in transit, received qty once received, or pickup qty if `outbound`.
  const salePricingBoxQty =
    isReceived && isExplicitPartialOrReject && receivedDec !== null
      ? receivedDec
      : saleBasis === 'outbound'
        ? pickupDec
        : receivedDec !== null
          ? receivedDec
          : orderedDec

  const purchaseQuote = purchaseContract
    ? matchContractQuoteForFulfillment(
        purchaseContract,
        localProductId,
        executionDate,
        purchasePricingBoxQty,
        item.unitWeightKg,
        item.packageUnit,
      )
    : null
  const saleQuote = saleContract
    ? matchContractQuoteForFulfillment(
        saleContract,
        localProductId,
        executionDate,
        salePricingBoxQty,
        item.unitWeightKg,
        item.packageUnit,
      )
    : null

  let missingQuoteDirection: 'purchase' | 'sale' | 'both' | null = null
  const missingReasons: string[] = []
  if (purchaseQuote && !purchaseQuote.matched) {
    missingQuoteDirection = 'purchase'
    missingReasons.push(purchaseQuote.missingReason)
  }
  if (saleQuote && !saleQuote.matched) {
    missingQuoteDirection = missingQuoteDirection ? 'both' : 'sale'
    missingReasons.push(saleQuote.missingReason)
  }

  let currencyConflictReason: string | null = null
  if (purchaseQuote?.matched && saleQuote?.matched && purchaseQuote.currency !== saleQuote.currency) {
    currencyConflictReason = `采购合同币种（${purchaseQuote.currency}）与销售合同币种（${saleQuote.currency}）不一致`
  }

  const currency: Currency | null =
    (saleQuote?.matched ? saleQuote.currency : null)
    ?? (purchaseQuote?.matched ? purchaseQuote.currency : null)
    ?? saleContract?.currency
    ?? purchaseContract?.currency
    ?? null

  // True physical warehouse stock quantities (strictly decoupled from execution display quantity):
  // - Stockpile inbound: once receipt is confirmed, ONLY actual received good boxes enter warehouse inventory
  //   (e.g. pickup 100 -> received 80 => qtyIn = 80; the 20 damaged boxes are transit loss, NEVER inflated into stock).
  const warehouseInboundQtyDec =
    isReceived && receivedDec !== null
      ? receivedDec
      : pickupDec.isGreaterThan(ZERO)
        ? pickupDec
        : orderedDec
  // - MWAC outbound consumption: under partial_receipt / damaged_loss, full dispatched pickup qty physically left
  //   the warehouse and was NOT returned reusable (e.g. pickup 100 -> received 80 => qtyOut = 100, NOT 80);
  //   under reusable partial_return / rejected, good boxes returned to warehouse so net qtyOut = receivedDec.
  const warehouseOutboundQtyDec =
    isReceived && isDamagedLoss
      ? (pickupDec.isGreaterThan(ZERO) ? pickupDec : orderedDec)
      : isReceived && receivedDec !== null
        ? receivedDec
        : pickupDec.isGreaterThan(ZERO)
          ? pickupDec
          : orderedDec

  // Execution display quantity must remain positive (DB check constraint quantity > 0).
  const preferredDisplayQty =
    saleContract && isReceived && receivedDec && receivedDec.isGreaterThan(ZERO) && (isExplicitPartialOrReject || saleBasis !== 'outbound')
      ? receivedDec
      : pickupDec.isGreaterThan(ZERO)
        ? pickupDec
        : orderedDec.isGreaterThan(ZERO)
          ? orderedDec
          : DecimalValue.parse('1.000')

  return {
    isReceived,
    settlementQtyStatus,
    executionDate,
    orderedDec,
    pickupDec,
    receivedDec,
    warehouseInboundQtyDec,
    warehouseOutboundQtyDec,
    preferredDisplayQty,
    purchaseQuote,
    saleQuote,
    missingQuoteDirection,
    missingQuoteReason: currencyConflictReason ?? (missingReasons.length ? missingReasons.join('；') : null),
    hasCurrencyConflict: Boolean(currencyConflictReason),
    currency,
  }
}

export async function syncPactaFulfillmentsWithClient(
  client: PoolClient,
  actor: RicherActor,
  input: SyncPactaFulfillmentsInput = {},
  options: { assumePactaExists?: boolean } = {},
): Promise<SyncPactaFulfillmentsResult> {
  if (!options.assumePactaExists && !(await hasPactaTables(client))) {
    return {
      createdCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      pendingQuoteCount: 0,
      skippedLockedCount: 0,
      executionIds: [],
    }
  }

  const rawFeed = await listRicherFulfillmentFeed(client, {
    folioContractId: input.folioContractId,
    vehicleGroupId: input.vehicleGroupId,
    includeUnpickedOrders: false,
  })
  const feed = input.folioContractId
    ? rawFeed.filter(
        (item) =>
          item.purchaseAllocations.some((a) => a.folioContractId === input.folioContractId)
          || item.saleAllocations.some((a) => a.folioContractId === input.folioContractId),
      )
    : rawFeed
  if (!feed.length) {
    return {
      createdCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      pendingQuoteCount: 0,
      skippedLockedCount: 0,
      executionIds: [],
    }
  }

  // Acquire deterministic fulfillment finance locks BEFORE reading mutable financial state or writing executions
  const batchIds = [...new Set(feed.map((item) => item.dispatchBatchId).filter(Boolean))]
  await acquireFulfillmentFinanceLocks(client, batchIds)

  // Re-verify batch & fulfillment-line liveness after acquiring locks so concurrently soft-deleted rows are skipped
  const [batchCols, lineCols, execCols] = await Promise.all([
    safeCoreTableColumns(client, 'pacta', 'dispatch_batches'),
    safeCoreTableColumns(client, 'pacta', 'fulfillment_lines'),
    safeCoreTableColumns(client, 'public', 'executions'),
  ])
  const feedLineIds = [...new Set(feed.map((item) => item.fulfillmentLineId).filter(Boolean))]
  const [aliveBatchRes, aliveLineRes] = await Promise.all([
    batchIds.length > 0
      ? client.query<QueryResultRow & { id: string }>(
          batchCols.has('deleted_at')
            ? `select id from pacta.dispatch_batches where id in (${inPlaceholders(batchIds.length)}) and deleted_at is null`
            : `select id from pacta.dispatch_batches where id in (${inPlaceholders(batchIds.length)})`,
          batchIds,
        )
      : Promise.resolve({ rows: [] as Array<QueryResultRow & { id: string }> }),
    feedLineIds.length > 0
      ? client.query<QueryResultRow & { id: string }>(
          lineCols.has('deleted_at')
            ? `select id from pacta.fulfillment_lines where id in (${inPlaceholders(feedLineIds.length)}) and deleted_at is null`
            : `select id from pacta.fulfillment_lines where id in (${inPlaceholders(feedLineIds.length)})`,
          feedLineIds,
        )
      : Promise.resolve({ rows: [] as Array<QueryResultRow & { id: string }> }),
  ])
  const aliveBatchIds = new Set(aliveBatchRes.rows.map((r) => String(r.id)))
  const aliveLineIds = new Set(aliveLineRes.rows.map((r) => String(r.id)))
  const liveFeed = feed.filter(
    (item) => aliveBatchIds.has(item.dispatchBatchId) && aliveLineIds.has(item.fulfillmentLineId),
  )
  if (!liveFeed.length) {
    return {
      createdCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      pendingQuoteCount: 0,
      skippedLockedCount: 0,
      executionIds: [],
    }
  }

  const adminActor: RicherActor = { ...actor, role: 'admin' }
  const allContracts = await loadContracts(client, adminActor)
  const contractByFolioId = new Map<string, LegalContract>()
  const contractById = new Map<string, LegalContract>()
  for (const contract of allContracts) {
    contractById.set(contract.id, contract)
    if (contract.folioContractId) {
      contractByFolioId.set(contract.folioContractId, contract)
    }
  }

  const existingExecutions = await loadExecutions(client, adminActor)
  const existingBySyncKey = new Map<string, Execution>()
  const existingById = new Map<string, Execution>()
  const legacyPairedLineIds = new Set<string>()
  for (const exec of existingExecutions) {
    existingById.set(exec.id, exec)
    if (exec.pactaSyncKey) existingBySyncKey.set(exec.pactaSyncKey, exec)
    if (exec.pactaFulfillmentLineId && exec.pactaPurchaseAllocationId && exec.pactaSaleAllocationId) {
      legacyPairedLineIds.add(exec.pactaFulfillmentLineId)
    }
  }

  // Batch-load allocation metadata & 5-level financial locks once before iterating feed items
  const allFeedAllocationIds = liveFeed.flatMap((item) => [
    ...item.purchaseAllocations.map((a) => a.allocationId),
    ...item.saleAllocations.map((a) => a.allocationId),
  ])
  const allRelevantContractIds = [
    ...new Set(
      [
        ...liveFeed.flatMap((item) => [
          ...item.purchaseAllocations.map((a) => contractByFolioId.get(a.folioContractId)?.id ?? null),
          ...item.saleAllocations.map((a) => contractByFolioId.get(a.folioContractId)?.id ?? null),
        ]),
        ...existingExecutions.flatMap((e) => [e.purchaseContractId, e.saleContractId]),
      ].filter((id): id is string => Boolean(id)),
    ),
  ]
  const syncedExecutionIds = existingExecutions
    .filter((e) => Boolean(e.pactaSyncKey))
    .map((e) => e.id)
  const allRelevantFulfillmentLineIds = [
    ...new Set([
      ...feedLineIds,
      ...existingExecutions.map((e) => e.pactaFulfillmentLineId).filter((id): id is string => Boolean(id)),
    ]),
  ]
  const [allocMetaById, batchSettlementLocks, extraFinanceLocks] = await Promise.all([
    loadBatchAllocationMetadata(client, allFeedAllocationIds),
    loadBatchSettlementLocks(client, syncedExecutionIds, allRelevantContractIds),
    loadExecutionExtraFinanceLocks(client, syncedExecutionIds, allRelevantFulfillmentLineIds),
  ])

  const productCache = new Map<string, string | null>()
  const resolveProduct = async (folioProductId: string) => {
    if (productCache.has(folioProductId)) return productCache.get(folioProductId)!
    const localId = await resolveLocalSourceId(client, 'products', folioProductId)
    productCache.set(folioProductId, localId)
    return localId
  }

  let createdCount = 0
  let updatedCount = 0
  let unchangedCount = 0
  let pendingQuoteCount = 0
  let skippedLockedCount = 0
  const executionIds: string[] = []

  for (const item of liveFeed) {
    const units = pairFeedItemAllocations(item)
    const localProductId = await resolveProduct(item.productId)

    for (const unit of units) {
      // Preserve historical locked/already-synced legacy paired MxN executions with ZERO tampering or double-counting!
      if (unit.isAmbiguousMxnUnpaired && legacyPairedLineIds.has(item.fulfillmentLineId)) {
        skippedLockedCount++
        continue
      }
      const purchaseContract = unit.purchaseFolioContractId
        ? contractByFolioId.get(unit.purchaseFolioContractId) ?? null
        : null
      const saleContract = unit.saleFolioContractId
        ? contractByFolioId.get(unit.saleFolioContractId) ?? null
        : null

      // Skip items whose contracts have not been synced into Richer at all.
      if (!purchaseContract && !saleContract) continue

      // Hard guard (TRADA-15 Rule 2): reject syncing new executions directly onto pure framework contracts
      // (preserve legacy already-synced rows read-only if they existed pre-migration).
      const existing = existingBySyncKey.get(unit.syncKey) ?? null
      if (
        !existing &&
        (purchaseContract?.documentNature === 'framework' || saleContract?.documentNature === 'framework')
      ) {
        continue
      }

      // RBAC guard for sales actors: only sync units touching at least one contract visible to actor.
      if (!isGlobalReader(actor)) {
        const visibleToSales =
          (purchaseContract?.ownerAuthUserId && isOwnerVisibleToActor(purchaseContract.ownerAuthUserId, actor))
          || (saleContract?.ownerAuthUserId && isOwnerVisibleToActor(saleContract.ownerAuthUserId, actor))
        if (!visibleToSales) continue
      }

      const evaluated = evaluateUnitPricing(unit, purchaseContract, saleContract, localProductId)

      // Pull allocation-level role/cost metadata from batch-loaded pacta.contract_allocations map
      let purchaseRole = 'direct_fulfillment'
      let costSourceMode = 'contract_tier'
      let explicitFxRate: string | null = null
      let targetWhId: string | null = null
      const metaAllocId = unit.purchaseAllocationId ?? unit.saleAllocationId
      if (metaAllocId) {
        const allocMeta = allocMetaById.get(metaAllocId)
        if (allocMeta?.fulfillmentRole) purchaseRole = allocMeta.fulfillmentRole
        if (allocMeta?.costSourceMode) costSourceMode = allocMeta.costSourceMode
        if (allocMeta?.explicitFxRate != null) explicitFxRate = allocMeta.explicitFxRate
        if (allocMeta?.targetWarehouseFolioId) targetWhId = allocMeta.targetWarehouseFolioId
      }

      if (evaluated.missingQuoteDirection || evaluated.hasCurrencyConflict) {
        pendingQuoteCount++
        continue
      }

      const contractIds = [purchaseContract?.id, saleContract?.id].filter((id): id is string => Boolean(id))
      const existingContractIds = existing
        ? [existing.purchaseContractId, existing.saleContractId].filter((id): id is string => Boolean(id))
        : []
      const lockedBySettlementOrFinance =
        isLockedInBatchSettlementIndex(batchSettlementLocks, existing?.id ?? null, contractIds, evaluated.executionDate)
        || (existing !== null && isLockedInBatchSettlementIndex(batchSettlementLocks, existing.id, existingContractIds.length ? existingContractIds : contractIds, existing.executionDate))
        || (existing !== null && extraFinanceLocks.lockedExecutionIds.has(existing.id))
        || extraFinanceLocks.lockedFulfillmentLineIds.has(item.fulfillmentLineId)
      if (lockedBySettlementOrFinance) {
        skippedLockedCount++
        if (existing) executionIds.push(existing.id)
        continue
      }

      let purchaseCostAmount = evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.amount : '0.00'
      const revenueAmount = evaluated.saleQuote?.matched ? evaluated.saleQuote.amount : '0.00'
      const taxBasis =
        (evaluated.saleQuote?.matched ? evaluated.saleQuote.taxBasis : null)
        ?? (evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.taxBasis : null)
        ?? 'tax_inclusive'
      const purchasePriceBasis = evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.priceBasis : 'delivered'
      const salePriceBasis = evaluated.saleQuote?.matched ? evaluated.saleQuote.priceBasis : 'delivered'
      const dealId = resolveExecutionDealId(purchaseContract, saleContract)
      const quantityStr = evaluated.preferredDisplayQty.toString(3)
      const warehouseInboundQtyStr = evaluated.warehouseInboundQtyDec.toString(3)
      const warehouseOutboundQtyStr = evaluated.warehouseOutboundQtyDec.toString(3)
      const orderedStr = evaluated.orderedDec.toString(3)
      const pickupStr = evaluated.pickupDec.toString(3)
      const receivedStr = evaluated.receivedDec ? evaluated.receivedDec.toString(3) : null
      const varianceStr = unit.varianceQty !== null ? toDec(unit.varianceQty, 3) : null
      const unitWeightStr = item.unitWeightKg !== null ? toDec(item.unitWeightKg, 4) : null
      const reference = item.vehicleGroup?.code
        ? `${item.batchCode} / ${item.vehicleGroup.code}`
        : item.batchCode

      if (!existing) {
        const executionId = randomUUID()
        const isMwacSaleOutbound =
          costSourceMode === 'warehouse_pool_mwac' && Boolean(saleContract) && !purchaseContract && Boolean(targetWhId) && Boolean(localProductId)
        const outboundQtyNum = Number(warehouseOutboundQtyStr)
        // Preview MWAC outbound cost BEFORE inserting executions; only write FK-linked ledger row AFTER executions exists!
        if (isMwacSaleOutbound) {
          if (outboundQtyNum <= 0) {
            purchaseCostAmount = '0.00'
          } else {
            const mwacPreview = await previewWarehousePoolOutboundCost(client, {
              warehouseFolioId: targetWhId!,
              productId: localProductId!,
              currency: (saleContract!.currency ?? 'CNY') as Currency,
              taxBasis,
              qtyOut: outboundQtyNum,
            })
            if (mwacPreview.totalCost === null) {
              pendingQuoteCount++
              continue
            }
            purchaseCostAmount = mwacPreview.totalCost.toFixed(2)
          }
        }

        await client.query(
          `insert into executions(
            id, deal_id, purchase_contract_id, sale_contract_id,
            purchase_contract_revision_id, sale_contract_revision_id,
            pacta_sync_key, pacta_fulfillment_line_id, pacta_purchase_allocation_id, pacta_sale_allocation_id,
            pacta_vehicle_group_id, pacta_batch_code, pacta_vehicle_group_code, product_id,
            purchase_contract_line_id, sale_contract_line_id,
            ordered_quantity, pickup_quantity, received_quantity, quantity_unit, unit_weight_kg,
            settlement_qty_status, pickup_date, arrival_date, actual_received_date,
            variance_quantity, variance_reason,
            execution_date, quantity, reference, created_by_auth_user_id, idempotency_key
          ) values(
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32
          )`,
          [
            executionId,
            dealId,
            purchaseContract?.id ?? null,
            saleContract?.id ?? null,
            evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.revisionId : null,
            evaluated.saleQuote?.matched ? evaluated.saleQuote.revisionId : null,
            unit.syncKey,
            item.fulfillmentLineId,
            unit.purchaseAllocationId,
            unit.saleAllocationId,
            item.vehicleGroup?.id ?? null,
            item.batchCode,
            item.vehicleGroup?.code ?? null,
            localProductId,
            evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.lineId : null,
            evaluated.saleQuote?.matched ? evaluated.saleQuote.lineId : null,
            orderedStr,
            pickupStr,
            receivedStr,
            item.packageUnit || '箱',
            unitWeightStr,
            evaluated.settlementQtyStatus,
            item.pickupDate,
            item.arrivalDate,
            item.actualReceivedDate,
            varianceStr,
            item.varianceReason,
            evaluated.executionDate,
            quantityStr,
            reference,
            actor.authUserId,
            `pacta:${unit.syncKey}`,
          ],
        )
        const snapshot = businessProfitSnapshot({
          executionId,
          dealId,
          termsVersion: null,
          taxBasis,
          quantity: quantityStr,
          committedQuantity: quantityStr,
          purchaseCostAmount,
          revenueAmount,
          purchasePriceBasis,
          salePriceBasis,
          allocatedDirectCostAmount: '0.00',
          companyFreightAmounts: [],
          revision: 1,
        })
        await insertSnapshot(client, snapshot)
        // Freeze settlement terms, unit prices & M2M role metadata on execution row (Copy-on-Confirm / Execution Freeze)
        const frozenPurchasePaymentDays =
          evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.paymentDays : (purchaseContract?.paymentDays ?? null)
        const frozenSalePaymentDays =
          evaluated.saleQuote?.matched ? evaluated.saleQuote.paymentDays : (saleContract?.paymentDays ?? null)
        const frozenPurchaseJson = buildFrozenSettlementSnapshot(purchaseContract, frozenPurchasePaymentDays)
        const frozenSaleJson = buildFrozenSettlementSnapshot(saleContract, frozenSalePaymentDays)
        const frozenPurchaseUnitPrice = evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.unitPrice : null
        const frozenSaleUnitPrice = evaluated.saleQuote?.matched ? evaluated.saleQuote.unitPrice : null
        await client
          .query(
            `update executions
             set purchase_fulfillment_role = $2,
                 cost_source_mode = $3,
                 explicit_fx_rate = $4,
                 target_warehouse_folio_id = $5,
                 frozen_purchase_payment_days = $6,
                 frozen_sale_payment_days = $7,
                 frozen_purchase_settlement_json = $8::jsonb,
                 frozen_sale_settlement_json = $9::jsonb,
                 frozen_purchase_unit_price = $10,
                 frozen_sale_unit_price = $11
             where id = $1`,
            [
              executionId,
              purchaseRole,
              costSourceMode,
              explicitFxRate,
              targetWhId,
              frozenPurchasePaymentDays,
              frozenSalePaymentDays,
              frozenPurchaseJson ? JSON.stringify(frozenPurchaseJson) : null,
              frozenSaleJson ? JSON.stringify(frozenSaleJson) : null,
              frozenPurchaseUnitPrice,
              frozenSaleUnitPrice,
            ],
          )
          .catch(() => {})

        // Write MWAC outbound consumption ledger AFTER parent execution exists so FK source_execution_id succeeds
        if (isMwacSaleOutbound && outboundQtyNum > 0) {
          await recordWarehousePoolOutbound(client, {
            warehouseFolioId: targetWhId!,
            productId: localProductId!,
            executionId,
            sourceContractId: saleContract!.id,
            eventDate: evaluated.executionDate,
            currency: (saleContract!.currency ?? 'CNY') as Currency,
            taxBasis,
            qtyOut: outboundQtyNum,
          })
        }

        // Stockpile purchase inbound automatically feeds Richer's own warehouse_pool_cost_ledgers (zero invasion to Stoka)
        // Strictly uses true physical received inbound quantity (warehouseInboundQtyStr), NEVER inflating transit loss into stock.
        if (
          item.businessType === 'stockpile' &&
          purchaseContract &&
          purchaseRole === 'direct_fulfillment' &&
          targetWhId &&
          localProductId &&
          Number(warehouseInboundQtyStr) > 0
        ) {
          const unitCostNum = evaluated.purchaseQuote?.matched ? Number(evaluated.purchaseQuote.unitPrice) : null
          await recordWarehousePoolInbound(client, {
            warehouseFolioId: targetWhId,
            productId: localProductId,
            executionId,
            sourceContractId: purchaseContract.id,
            eventDate: evaluated.executionDate,
            currency: (purchaseContract.currency ?? 'CNY') as Currency,
            taxBasis,
            qtyIn: Number(warehouseInboundQtyStr),
            unitCost: unitCostNum !== null && Number.isFinite(unitCostNum) ? unitCostNum : null,
          })
        }

        await audit(client, actor, 'execution.pacta_synced', 'execution', executionId)
        createdCount++
        executionIds.push(executionId)
        continue
      }

      // Existing synced execution: enforce Execution Freeze on unit prices!
      // Unchecked in-transit batches MUST preserve their frozen unit price when a parent contract is revised by an override addendum.
      // Only executions with an explicit persisted grant in `folio.override_retroactive_grants` may recalculate at the new contract price.
      const activeGrants = await listActiveOverrideRetroactiveGrants(client, [existing.id])
      const purchaseGrant = purchaseContract?.folioContractId
        ? activeGrants.find((g) => g.parentContractId === purchaseContract.folioContractId) ?? null
        : null
      const saleGrant = saleContract?.folioContractId
        ? activeGrants.find((g) => g.parentContractId === saleContract.folioContractId) ?? null
        : null

      const existingQtyDec = DecimalValue.parse(existing.quantity)
      const fallbackFrozenPurchaseUnit =
        existing.purchaseContractId && existingQtyDec.isGreaterThan(ZERO) && Number(existing.profitSnapshot.purchaseCostAmount) > 0
          ? DecimalValue.parse(existing.profitSnapshot.purchaseCostAmount).divide(existingQtyDec).toString(6)
          : null
      const fallbackFrozenSaleUnit =
        existing.saleContractId && existingQtyDec.isGreaterThan(ZERO) && Number(existing.profitSnapshot.revenueAmount) > 0
          ? DecimalValue.parse(existing.profitSnapshot.revenueAmount).divide(existingQtyDec).toString(6)
          : null

      const frozenPurchaseUnit = existing.frozenPurchaseUnitPrice ?? fallbackFrozenPurchaseUnit
      const frozenSaleUnit = existing.frozenSaleUnitPrice ?? fallbackFrozenSaleUnit

      let effectivePurchaseCostAmount = purchaseCostAmount
      let effectivePurchaseRevisionId = evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.revisionId : null
      let effectivePurchaseLineId = evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.lineId : null
      let nextFrozenPurchaseUnit = frozenPurchaseUnit

      let effectiveRevenueAmount = revenueAmount
      let effectiveSaleRevisionId = evaluated.saleQuote?.matched ? evaluated.saleQuote.revisionId : null
      let effectiveSaleLineId = evaluated.saleQuote?.matched ? evaluated.saleQuote.lineId : null
      let nextFrozenSaleUnit = frozenSaleUnit

      const consumedGrantIds: string[] = []
      let appliedRetroAddendumId: string | null = existing.overrideRetroactiveAddendumId ?? null
      let appliedRetroAuthorizedAt: string | null = existing.overrideRetroactiveAuthorizedAt ?? null

      // Preserve pure-sale warehouse_pool_mwac weighted cost on unlocked resyncs (NEVER overwrite with fake '0.00')
      type MwacExistingAction =
        | { kind: 'update_ledger'; ledgerId: string; newQtyOut: number; newTotalCost: string }
        | { kind: 'update_inbound'; ledgerId: string; newQtyIn: number; unitCost: number | null }
        | {
            kind: 'record_outbound'
            warehouseFolioId: string
            productId: string
            currency: Currency
            taxBasis: 'tax_inclusive' | 'tax_exclusive'
            qtyOut: number
          }
        | null
      let mwacExistingAction: MwacExistingAction = null
      const isExistingMwacSaleOutbound =
        (costSourceMode === 'warehouse_pool_mwac' || existing.costSourceMode === 'warehouse_pool_mwac') &&
        Boolean(saleContract) &&
        !purchaseContract
      if (isExistingMwacSaleOutbound) {
        const hasLedgerTable = await safeCoreTableExists(client, 'public', 'warehouse_pool_cost_ledgers')
        const ledgerRow = hasLedgerTable
          ? (
              await client.query<{ id: string; quantity: string | number; unit_cost: string | number | null }>(
                `select id, quantity, unit_cost
                 from public.warehouse_pool_cost_ledgers
                 where source_execution_id = $1 and event_type = 'outbound_consumption'
                 limit 1`,
                [existing.id],
              )
            ).rows[0]
          : undefined
        const targetOutboundQtyNum = Number(warehouseOutboundQtyStr)
        if (ledgerRow && ledgerRow.unit_cost !== null && ledgerRow.unit_cost !== undefined && Number.isFinite(Number(ledgerRow.unit_cost))) {
          const frozenLedgerUnit = DecimalValue.parse(Number(ledgerRow.unit_cost).toFixed(6))
          effectivePurchaseCostAmount = frozenLedgerUnit.multiply(evaluated.warehouseOutboundQtyDec).toString(2)
          const existingLedgerQtyOut = Math.abs(Number(ledgerRow.quantity)).toFixed(3)
          if (existingLedgerQtyOut !== warehouseOutboundQtyStr) {
            mwacExistingAction = {
              kind: 'update_ledger',
              ledgerId: ledgerRow.id,
              newQtyOut: targetOutboundQtyNum,
              newTotalCost: effectivePurchaseCostAmount,
            }
          }
        } else if (existingQtyDec.isGreaterThan(ZERO) && Number(existing.profitSnapshot.purchaseCostAmount) > 0) {
          const derivedUnit = DecimalValue.parse(existing.profitSnapshot.purchaseCostAmount).divide(existingQtyDec)
          effectivePurchaseCostAmount = derivedUnit.multiply(evaluated.warehouseOutboundQtyDec).toString(2)
        } else if (targetOutboundQtyNum <= 0) {
          effectivePurchaseCostAmount = '0.00'
        } else {
          const resolvedWhId = targetWhId ?? existing.targetWarehouseFolioId ?? null
          if (resolvedWhId && localProductId) {
            const mwacPreview = await previewWarehousePoolOutboundCost(client, {
              warehouseFolioId: resolvedWhId,
              productId: localProductId,
              currency: (saleContract!.currency ?? 'CNY') as Currency,
              taxBasis,
              qtyOut: targetOutboundQtyNum,
            })
            if (mwacPreview.totalCost === null) {
              pendingQuoteCount++
              executionIds.push(existing.id)
              continue
            }
            effectivePurchaseCostAmount = mwacPreview.totalCost.toFixed(2)
            mwacExistingAction = {
              kind: 'record_outbound',
              warehouseFolioId: resolvedWhId,
              productId: localProductId,
              currency: (saleContract!.currency ?? 'CNY') as Currency,
              taxBasis,
              qtyOut: targetOutboundQtyNum,
            }
          }
        }
      } else if (
        item.businessType === 'stockpile' &&
        purchaseContract &&
        purchaseRole === 'direct_fulfillment' &&
        targetWhId &&
        localProductId
      ) {
        // P0 #5: If an unlocked stockpile inbound execution confirms partial_receipt (e.g. 100 -> 80),
        // adjust the inbound_stockpile warehouse pool ledger row to actual received quantity (80) and replay.
        const hasLedgerTable = await safeCoreTableExists(client, 'public', 'warehouse_pool_cost_ledgers')
        if (hasLedgerTable) {
          const inLedgerRow = (
            await client.query<{ id: string; quantity: string | number; unit_cost: string | number | null }>(
              `select id, quantity, unit_cost
               from public.warehouse_pool_cost_ledgers
               where source_execution_id = $1 and event_type = 'inbound_stockpile'
               limit 1`,
              [existing.id],
            )
          ).rows[0]
          if (inLedgerRow && Number(inLedgerRow.quantity).toFixed(3) !== warehouseInboundQtyStr) {
            const unitCostNum = evaluated.purchaseQuote?.matched
              ? Number(evaluated.purchaseQuote.unitPrice)
              : inLedgerRow.unit_cost !== null && inLedgerRow.unit_cost !== undefined
                ? Number(inLedgerRow.unit_cost)
                : null
            mwacExistingAction = {
              kind: 'update_inbound',
              ledgerId: inLedgerRow.id,
              newQtyIn: Number(warehouseInboundQtyStr),
              unitCost: unitCostNum !== null && Number.isFinite(unitCostNum) ? unitCostNum : null,
            }
          }
        }
      }

      if (evaluated.purchaseQuote?.matched) {
        const currentPurchaseUnitNorm = DecimalValue.parse(evaluated.purchaseQuote.unitPrice).toString(6)
        const frozenPurchaseUnitNorm = frozenPurchaseUnit ? DecimalValue.parse(frozenPurchaseUnit).toString(6) : null
        if (frozenPurchaseUnitNorm && frozenPurchaseUnitNorm !== currentPurchaseUnitNorm) {
          if (purchaseGrant) {
            // Explicitly authorized for retroactive recalculation
            effectivePurchaseCostAmount = evaluated.purchaseQuote.amount
            nextFrozenPurchaseUnit = currentPurchaseUnitNorm
            consumedGrantIds.push(purchaseGrant.id)
            appliedRetroAddendumId = purchaseGrant.addendumContractId
            appliedRetroAuthorizedAt = purchaseGrant.authorizedAt
          } else {
            // NOT checked for retroactive recalculation -> preserve frozen unit price!
            effectivePurchaseCostAmount = DecimalValue.parse(frozenPurchaseUnitNorm)
              .multiply(evaluated.purchaseQuote.pricingQty)
              .toString(2)
            effectivePurchaseRevisionId = existing.purchaseContractRevisionId
            effectivePurchaseLineId = existing.purchaseContractLineId ?? effectivePurchaseLineId
          }
        } else if (!nextFrozenPurchaseUnit) {
          nextFrozenPurchaseUnit = currentPurchaseUnitNorm
        }
      }

      if (evaluated.saleQuote?.matched) {
        const currentSaleUnitNorm = DecimalValue.parse(evaluated.saleQuote.unitPrice).toString(6)
        const frozenSaleUnitNorm = frozenSaleUnit ? DecimalValue.parse(frozenSaleUnit).toString(6) : null
        if (frozenSaleUnitNorm && frozenSaleUnitNorm !== currentSaleUnitNorm) {
          if (saleGrant) {
            // Explicitly authorized for retroactive recalculation
            effectiveRevenueAmount = evaluated.saleQuote.amount
            nextFrozenSaleUnit = currentSaleUnitNorm
            consumedGrantIds.push(saleGrant.id)
            appliedRetroAddendumId = saleGrant.addendumContractId
            appliedRetroAuthorizedAt = saleGrant.authorizedAt
          } else {
            // NOT checked for retroactive recalculation -> preserve frozen unit price!
            effectiveRevenueAmount = DecimalValue.parse(frozenSaleUnitNorm)
              .multiply(evaluated.saleQuote.pricingQty)
              .toString(2)
            effectiveSaleRevisionId = existing.saleContractRevisionId
            effectiveSaleLineId = existing.saleContractLineId ?? effectiveSaleLineId
          }
        } else if (!nextFrozenSaleUnit) {
          nextFrozenSaleUnit = currentSaleUnitNorm
        }
      }

      const execCurrency = saleContract?.currency ?? purchaseContract?.currency ?? 'CNY'
      const orderCosts = await computeSameCurrencyOrderCostsForExecution(client, {
        id: existing.id,
        pactaFulfillmentLineId: item.fulfillmentLineId,
        quantity: quantityStr,
        currency: execCurrency,
      })
      const freightAmounts =
        orderCosts.sameCurrencyFreightFen > 0n ? [formatFenToMoney(orderCosts.sameCurrencyFreightFen)] : []
      const allocatedDirectCostAmount =
        orderCosts.sameCurrencyOtherDirectFen > 0n
          ? formatFenToMoney(orderCosts.sameCurrencyOtherDirectFen)
          : existing.profitSnapshot.allocatedDirectCostAmount

      const nextSnapshot = businessProfitSnapshot({
        executionId: existing.id,
        dealId,
        termsVersion: null,
        taxBasis,
        quantity: quantityStr,
        committedQuantity: quantityStr,
        purchaseCostAmount: effectivePurchaseCostAmount,
        revenueAmount: effectiveRevenueAmount,
        purchasePriceBasis,
        salePriceBasis,
        allocatedDirectCostAmount,
        companyFreightAmounts: freightAmounts,
        revision: existing.profitSnapshot.revision + 1,
      })

      const financialUnchanged =
        existing.profitSnapshot.revenueAmount === nextSnapshot.revenueAmount
        && existing.profitSnapshot.purchaseCostAmount === nextSnapshot.purchaseCostAmount
        && existing.profitSnapshot.freightCostAmount === nextSnapshot.freightCostAmount
        && existing.profitSnapshot.allocatedDirectCostAmount === nextSnapshot.allocatedDirectCostAmount
        && existing.quantity === quantityStr
      const metadataUnchanged =
        (existing.settlementQtyStatus ?? null) === evaluated.settlementQtyStatus
        && (existing.receivedQuantity ?? null) === receivedStr
        && (existing.pickupQuantity ?? null) === pickupStr
        && (existing.varianceQuantity ?? null) === varianceStr
        && (existing.pactaVehicleGroupId ?? null) === (item.vehicleGroup?.id ?? null)
        && (existing.actualReceivedDate ?? null) === (item.actualReceivedDate ?? null)
        && (existing.dealId ?? null) === dealId

      if (financialUnchanged && metadataUnchanged && consumedGrantIds.length === 0 && !mwacExistingAction) {
        unchangedCount++
        executionIds.push(existing.id)
        continue
      }

      // Pre-write lock & liveness guard: validate BOTH original affiliation/month AND target affiliation/month BEFORE mutating executions
      const existingSaleContract = existing.saleContractId ? contractById.get(existing.saleContractId) ?? null : null
      const existingPurchaseContract = existing.purchaseContractId ? contractById.get(existing.purchaseContractId) ?? null : null
      const existingCurrency = existingSaleContract?.currency ?? existingPurchaseContract?.currency ?? execCurrency

      const lockedExistingMonth = await isExecutionMonthLocked(client, {
        executionId: existing.id,
        dealId: existing.dealId,
        purchaseContractId: existing.purchaseContractId,
        saleContractId: existing.saleContractId,
        executionDate: existing.executionDate,
        currency: existingCurrency,
      })
      const targetScopeChanged =
        dealId !== existing.dealId
        || (purchaseContract?.id ?? null) !== existing.purchaseContractId
        || (saleContract?.id ?? null) !== existing.saleContractId
        || evaluated.executionDate.slice(0, 7) !== existing.executionDate.slice(0, 7)
        || execCurrency !== existingCurrency
      const lockedTargetMonth =
        !lockedExistingMonth && targetScopeChanged
          ? await isExecutionMonthLocked(client, {
              executionId: existing.id,
              dealId,
              purchaseContractId: purchaseContract?.id ?? null,
              saleContractId: saleContract?.id ?? null,
              executionDate: evaluated.executionDate,
              currency: execCurrency,
            })
          : false
      if (lockedExistingMonth || lockedTargetMonth) {
        skippedLockedCount++
        executionIds.push(existing.id)
        continue
      }

      const liveExecRes = await client.query(
        execCols.has('deleted_at')
          ? 'select id from executions where id = $1 and deleted_at is null for update'
          : 'select id from executions where id = $1 for update',
        [existing.id],
      )
      if (!liveExecRes.rowCount) {
        skippedLockedCount++
        continue
      }

      await client.query(
        `update executions set
          deal_id = $2,
          purchase_contract_id = $3,
          sale_contract_id = $4,
          purchase_contract_revision_id = $5,
          sale_contract_revision_id = $6,
          pacta_vehicle_group_id = $7,
          pacta_batch_code = $8,
          pacta_vehicle_group_code = $9,
          product_id = $10,
          purchase_contract_line_id = $11,
          sale_contract_line_id = $12,
          ordered_quantity = $13,
          pickup_quantity = $14,
          received_quantity = $15,
          quantity_unit = $16,
          unit_weight_kg = $17,
          settlement_qty_status = $18,
          pickup_date = $19,
          arrival_date = $20,
          actual_received_date = $21,
          variance_quantity = $22,
          variance_reason = $23,
          execution_date = $24,
          quantity = $25,
          reference = $26
        where id = $1`,
        [
          existing.id,
          dealId,
          purchaseContract?.id ?? null,
          saleContract?.id ?? null,
          effectivePurchaseRevisionId,
          effectiveSaleRevisionId,
          item.vehicleGroup?.id ?? null,
          item.batchCode,
          item.vehicleGroup?.code ?? null,
          localProductId,
          effectivePurchaseLineId,
          effectiveSaleLineId,
          orderedStr,
          pickupStr,
          receivedStr,
          item.packageUnit || '箱',
          unitWeightStr,
          evaluated.settlementQtyStatus,
          item.pickupDate,
          item.arrivalDate,
          item.actualReceivedDate,
          varianceStr,
          item.varianceReason,
          evaluated.executionDate,
          quantityStr,
          reference,
        ],
      )

      // Persist updated frozen unit prices & retroactive authorization audit columns when present
      if (consumedGrantIds.length > 0 || nextFrozenPurchaseUnit !== existing.frozenPurchaseUnitPrice || nextFrozenSaleUnit !== existing.frozenSaleUnitPrice) {
        await client
          .query(
            `update executions
             set frozen_purchase_unit_price = $2,
                 frozen_sale_unit_price = $3,
                 override_retroactive_addendum_id = $4,
                 override_retroactive_authorized_at = $5
             where id = $1`,
            [
              existing.id,
              nextFrozenPurchaseUnit,
              nextFrozenSaleUnit,
              appliedRetroAddendumId,
              appliedRetroAuthorizedAt,
            ],
          )
          .catch(() => {})
      }

      if (consumedGrantIds.length > 0) {
        await markOverrideRetroactiveGrantsConsumed(client, consumedGrantIds)
      }

      let effectiveNextSnapshot = nextSnapshot
      let targetReplayCostChanged = false

      if (mwacExistingAction?.kind === 'update_ledger' || mwacExistingAction?.kind === 'update_inbound') {
        const isDownstreamLocked = async (downstreamExecId: string) => {
          const dExec = existingById.get(downstreamExecId)
          if (!dExec) return true
          const dContractIds = [dExec.purchaseContractId, dExec.saleContractId].filter((id): id is string => Boolean(id))
          if (isLockedInBatchSettlementIndex(batchSettlementLocks, dExec.id, dContractIds, dExec.executionDate)) {
            return true
          }
          if (extraFinanceLocks.lockedExecutionIds.has(dExec.id)) return true
          if (dExec.pactaFulfillmentLineId && extraFinanceLocks.lockedFulfillmentLineIds.has(dExec.pactaFulfillmentLineId)) {
            return true
          }
          const dSale = dExec.saleContractId ? contractById.get(dExec.saleContractId) ?? null : null
          const dPurchase = dExec.purchaseContractId ? contractById.get(dExec.purchaseContractId) ?? null : null
          const dCurrency = dSale?.currency ?? dPurchase?.currency ?? execCurrency
          return isExecutionMonthLocked(client, {
            executionId: dExec.id,
            dealId: dExec.dealId,
            purchaseContractId: dExec.purchaseContractId,
            saleContractId: dExec.saleContractId,
            executionDate: dExec.executionDate,
            currency: dCurrency,
          })
        }
        const replayUpdates =
          mwacExistingAction.kind === 'update_ledger'
            ? await updateWarehousePoolOutboundConsumption(client, {
                ledgerId: mwacExistingAction.ledgerId,
                newQtyOut: mwacExistingAction.newQtyOut,
                newTotalCost: mwacExistingAction.newTotalCost,
                isExecutionLocked: isDownstreamLocked,
              })
            : await updateWarehousePoolInboundQuantity(client, {
                ledgerId: mwacExistingAction.ledgerId,
                newQtyIn: mwacExistingAction.newQtyIn,
                unitCost: mwacExistingAction.unitCost,
                isExecutionLocked: isDownstreamLocked,
              })
        const targetUpdate = replayUpdates.find((u) => u.isTarget)
        if (targetUpdate) {
          const reconciledUnitStr = targetUpdate.unitCost.toFixed(6)
          if (reconciledUnitStr !== existing.frozenPurchaseUnitPrice) {
            await client
              .query(`update executions set frozen_purchase_unit_price = $2 where id = $1`, [existing.id, reconciledUnitStr])
              .catch(() => {})
          }
          if (targetUpdate.totalCost !== effectiveNextSnapshot.purchaseCostAmount) {
            targetReplayCostChanged = true
            effectiveNextSnapshot = businessProfitSnapshot({
              executionId: existing.id,
              dealId,
              termsVersion: null,
              taxBasis,
              quantity: quantityStr,
              committedQuantity: quantityStr,
              purchaseCostAmount: targetUpdate.totalCost,
              revenueAmount: effectiveRevenueAmount,
              purchasePriceBasis,
              salePriceBasis,
              allocatedDirectCostAmount,
              companyFreightAmounts: freightAmounts,
              revision: existing.profitSnapshot.revision + 1,
            })
          }
        }
        for (const ds of replayUpdates) {
          if (ds.isTarget) continue
          const dExec = existingById.get(ds.executionId)
          if (!dExec) continue
          await client
            .query(
              `update executions set frozen_purchase_unit_price = $2 where id = $1`,
              [ds.executionId, ds.unitCost.toFixed(6)],
            )
            .catch(() => {})
          const dSale = dExec.saleContractId ? contractById.get(dExec.saleContractId) ?? null : null
          const dPurchase = dExec.purchaseContractId ? contractById.get(dExec.purchaseContractId) ?? null : null
          const dCurrency = dSale?.currency ?? dPurchase?.currency ?? execCurrency
          const dOrderCosts = await computeSameCurrencyOrderCostsForExecution(client, {
            id: dExec.id,
            pactaFulfillmentLineId: dExec.pactaFulfillmentLineId ?? null,
            quantity: dExec.quantity,
            currency: dCurrency,
          })
          const dFreightAmounts =
            dOrderCosts.sameCurrencyFreightFen > 0n ? [formatFenToMoney(dOrderCosts.sameCurrencyFreightFen)] : []
          const dDirectCost =
            dOrderCosts.sameCurrencyOtherDirectFen > 0n
              ? formatFenToMoney(dOrderCosts.sameCurrencyOtherDirectFen)
              : dExec.profitSnapshot.allocatedDirectCostAmount
          const dNextSnapshot = businessProfitSnapshot({
            executionId: dExec.id,
            dealId: dExec.dealId,
            termsVersion: dExec.termsVersion,
            taxBasis: dExec.profitSnapshot.taxBasis,
            quantity: dExec.quantity,
            committedQuantity: dExec.quantity,
            purchaseCostAmount: ds.totalCost,
            revenueAmount: dExec.profitSnapshot.revenueAmount,
            purchasePriceBasis: dPurchase?.priceBasis ?? 'delivered',
            salePriceBasis: dSale?.priceBasis ?? 'delivered',
            allocatedDirectCostAmount: dDirectCost,
            companyFreightAmounts: dFreightAmounts,
            revision: dExec.profitSnapshot.revision + 1,
          })
          await insertSnapshot(client, dNextSnapshot)
          dExec.profitSnapshot = dNextSnapshot
          dExec.frozenPurchaseUnitPrice = ds.unitCost.toFixed(6)
        }
      } else if (mwacExistingAction?.kind === 'record_outbound') {
        await recordWarehousePoolOutbound(client, {
          warehouseFolioId: mwacExistingAction.warehouseFolioId,
          productId: mwacExistingAction.productId,
          executionId: existing.id,
          sourceContractId: saleContract?.id ?? null,
          eventDate: evaluated.executionDate,
          currency: mwacExistingAction.currency,
          taxBasis: mwacExistingAction.taxBasis,
          qtyOut: mwacExistingAction.qtyOut,
        })
      }

      if (!financialUnchanged || targetReplayCostChanged || existing.settlementQtyStatus !== evaluated.settlementQtyStatus) {
        await insertSnapshot(client, effectiveNextSnapshot)
      }
      await audit(client, actor, 'execution.pacta_resynced', 'execution', existing.id)
      updatedCount++
      executionIds.push(existing.id)
    }
  }

  return {
    createdCount,
    updatedCount,
    unchangedCount,
    pendingQuoteCount,
    skippedLockedCount,
    executionIds,
  }
}

export async function updateContractQuotaDeductionBasis(
  pool: Pool | PoolClient,
  contractId: string,
  basis: QuotaDeductionBasis,
  actor: RicherActor,
): Promise<LegalContract> {
  if (!(QUOTA_DEDUCTION_BASES as readonly string[]).includes(basis)) {
    throw new HttpError(400, '合同扣量口径无效')
  }
  const hasFolioContractProducts = await safeCoreTableExists(pool, 'folio', 'contract_products')
  const hasPacta = await hasPactaTables(pool)
  return withTransaction(pool, async (client) => {
    const ownerWhere =
      !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
    const params = !isGlobalReader(actor) ? [contractId, visibleOwnerAuthUserIds(actor)] : [contractId]
    const row = (
      await client.query<QueryResultRow & { id: string; folio_contract_id: string | null; status: LegalContract['status'] }>(
        `select lc.id, lc.folio_contract_id, lc.status
         from legal_contracts lc
         left join trade_deals td on td.id = lc.deal_id
         where lc.id = $1${ownerWhere}
         for update of lc`,
        params,
      )
    ).rows[0]
    if (!row) throw new HttpError(404, '法律合同不存在或无权访问')
    if (row.status === 'archived') throw new HttpError(409, '已归档合同不能修改扣量口径')

    await client.query(
      'update legal_contracts set quota_deduction_basis = $2, updated_at = now() where id = $1',
      [contractId, basis],
    )

    if (row.folio_contract_id) {
      if (hasFolioContractProducts) {
        await client.query(
          'update folio.contract_products set quota_deduction_basis = $2 where contract_id = $1',
          [row.folio_contract_id, basis],
        )
      }
      if (hasPacta) {
        await syncPactaFulfillmentsWithClient(client, actor, { folioContractId: row.folio_contract_id }, { assumePactaExists: true })
      }
    }

    await audit(client, actor, 'legal_contract.quota_deduction_basis_updated', 'legal_contract', contractId)
    const contracts = await loadContracts(client, actor, contractId)
    const enriched = hasPacta ? await attachContractFulfillmentProgress(client, contracts) : contracts
    return enriched[0]!
  })
}

export async function buildFulfillmentOverview(
  pool: Pool | PoolClient,
  actor: RicherActor,
  loadFreightOrders: (queryable: Queryable, actor: RicherActor) => Promise<FreightOrder[]>,
): Promise<RicherFulfillmentOverview> {
  if (!(await hasPactaTables(pool))) {
    return {
      items: [],
      vehicleGroups: [],
      pendingQuoteItems: [],
      varianceCandidates: [],
      summary: {
        totalFeedCount: 0,
        pendingPickupCount: 0,
        syncedCount: 0,
        readyToSyncCount: 0,
        pendingQuoteCount: 0,
        unallocatedVehicleCount: 0,
        unresolvedVarianceCount: 0,
        inTransitCount: 0,
        actualReceivedCount: 0,
      },
      generatedAt: new Date().toISOString(),
    }
  }

  const adminActor: RicherActor = { ...actor, role: 'admin' }
  const [feed, allContracts, visibleExecutions, freightOrders, productRows] = await Promise.all([
    listRicherFulfillmentFeed(pool, { includeUnpickedOrders: true }),
    loadContracts(pool, adminActor),
    loadExecutions(pool, actor),
    loadFreightOrders(pool, actor),
    pool.query<{ id: string; name: string }>('select id, name from products'),
  ])

  const contractByFolioId = new Map<string, LegalContract>()
  const contractById = new Map<string, LegalContract>()
  for (const c of allContracts) {
    contractById.set(c.id, c)
    if (c.folioContractId) contractByFolioId.set(c.folioContractId, c)
  }

  const productNameById = new Map(productRows.rows.map((r) => [r.id, r.name]))
  const executionBySyncKey = new Map<string, Execution>()
  for (const exec of visibleExecutions) {
    if (exec.pactaSyncKey) executionBySyncKey.set(exec.pactaSyncKey, exec)
  }
  const freightByVehicleGroupId = new Map<string, FreightOrder>()
  for (const fo of freightOrders) {
    if (fo.pactaVehicleGroupId) freightByVehicleGroupId.set(fo.pactaVehicleGroupId, fo)
  }

  // Resolve Folio product names cleanly even if local product row isn't mapped yet.
  const folioProductIds = [...new Set(feed.map((f) => f.productId))]
  const localProductByFolioId = new Map<string, string | null>()
  for (const fpId of folioProductIds) {
    localProductByFolioId.set(fpId, await resolveLocalSourceId(pool, 'products', fpId))
  }
  const folioProductNames = new Map<string, string>()
  if (folioProductIds.length > 0) {
    const folioRecs = await pool
      .query<{ id: string; fields: Record<string, unknown> }>(
        'select id, fields from folio.records where id = any($1::text[])',
        [folioProductIds],
      )
      .then((res) => res.rows)
      .catch(() => [])
    for (const rec of folioRecs) {
      const f = rec.fields ?? {}
      const name = String(f.name ?? f.productName ?? f.product_name ?? '').trim()
      if (name) folioProductNames.set(rec.id, name)
    }
  }

  const overviewExecutionIds = visibleExecutions
    .filter((exec) => Boolean(exec.pactaSyncKey))
    .map((exec) => exec.id)
  const overviewContractIds = allContracts.map((c) => c.id)
  const overviewSettlementLocks = await loadBatchSettlementLocks(pool, overviewExecutionIds, overviewContractIds)

  const items: RicherFulfillmentSyncItem[] = []
  const vehicleAccumulator = new Map<
    string,
    {
      vehicleGroupId: string
      vehicleGroupCode: string
      vehicleNumber: string | null
      vehicleType: string | null
      driverName: string | null
      batchCodes: Set<string>
      lineCount: number
      executionIds: Set<string>
      readyLineCount: number
      pendingQuoteCount: number
      ownerAuthUserIds: Set<string>
      currencies: Set<Currency>
      dispatchedTonnage: DecimalValue
      receivedTonnage: DecimalValue
      hasAllReceivedTonnage: boolean
      externalSharedTonnage: DecimalValue
      externalTonnageNote: string | null
    }
  >()

  for (const feedItem of feed) {
    const units = pairFeedItemAllocations(feedItem)
    const localProductId = localProductByFolioId.get(feedItem.productId) ?? null
    const productName =
      (localProductId ? productNameById.get(localProductId) : null)
      ?? folioProductNames.get(feedItem.productId)
      ?? '未命名产品'

    for (const unit of units) {
      const purchaseContract = unit.purchaseFolioContractId
        ? contractByFolioId.get(unit.purchaseFolioContractId) ?? null
        : null
      const saleContract = unit.saleFolioContractId
        ? contractByFolioId.get(unit.saleFolioContractId) ?? null
        : null
      if (!purchaseContract && !saleContract) continue

      const purchaseOwner = purchaseContract?.ownerAuthUserId ?? null
      const saleOwner = saleContract?.ownerAuthUserId ?? null
      if (!isGlobalReader(actor)) {
        const canSee =
          (purchaseOwner && isOwnerVisibleToActor(purchaseOwner, actor))
          || (saleOwner && isOwnerVisibleToActor(saleOwner, actor))
        if (!canSee) continue
      }

      const evaluated = evaluateUnitPricing(unit, purchaseContract, saleContract, localProductId)
      const existing = executionBySyncKey.get(unit.syncKey) ?? null
      const isPendingPickup = feedItem.pickupStatus !== 'picked_up'
      const stage: RicherFulfillmentSyncItem['stage'] = isPendingPickup
        ? 'pending_pickup'
        : evaluated.isReceived
          ? 'actual_received'
          : 'estimated_in_transit'

      const expectedPurchaseCost = evaluated.purchaseQuote?.matched ? evaluated.purchaseQuote.amount : '0.00'
      const expectedRevenue = evaluated.saleQuote?.matched ? evaluated.saleQuote.amount : '0.00'

      let syncStatus: RicherFulfillmentSyncItem['syncStatus']
      if (isPendingPickup) {
        syncStatus = 'pending_pickup'
      } else if (evaluated.missingQuoteDirection || evaluated.hasCurrencyConflict) {
        syncStatus = 'pending_quote'
      } else if (!existing) {
        syncStatus = 'ready_to_sync'
      } else {
        const contractIds = [purchaseContract?.id, saleContract?.id].filter((id): id is string => Boolean(id))
        const locked = isLockedInBatchSettlementIndex(
          overviewSettlementLocks,
          existing.id,
          contractIds,
          evaluated.executionDate,
        )
        const changed =
          existing.profitSnapshot.revenueAmount !== expectedRevenue
          || existing.profitSnapshot.purchaseCostAmount !== expectedPurchaseCost
          || (existing.settlementQtyStatus ?? null) !== evaluated.settlementQtyStatus
          || (existing.receivedQuantity ?? null) !== (evaluated.receivedDec ? evaluated.receivedDec.toString(3) : null)
        syncStatus = locked ? 'locked' : changed ? 'needs_resync' : 'synced'
      }

      const dispatchedTonnage = boxesToTonDec(unit.pickupQty ?? unit.orderedQty, feedItem.unitWeightKg)
      const receivedTonnage =
        unit.receivedQty !== null ? boxesToTonDec(unit.receivedQty, feedItem.unitWeightKg) : null

      items.push({
        syncKey: unit.syncKey,
        fulfillmentLineId: feedItem.fulfillmentLineId,
        dispatchBatchId: feedItem.dispatchBatchId,
        batchCode: feedItem.batchCode,
        businessType: feedItem.businessType,
        pickupStatus: feedItem.pickupStatus,
        receiptStatus: feedItem.receiptStatus,
        productId: localProductId,
        folioProductId: feedItem.productId,
        productName,
        packageUnit: feedItem.packageUnit,
        unitWeightKg: feedItem.unitWeightKg,
        orderedQty: toDec(unit.orderedQty, 3)!,
        pickupQty: toDec(unit.pickupQty, 3),
        receivedQty: toDec(unit.receivedQty, 3),
        dispatchedTonnage,
        receivedTonnage,
        varianceQty: toDec(unit.varianceQty, 3),
        varianceReason: feedItem.varianceReason,
        orderDate: feedItem.orderDate,
        pickupDate: feedItem.pickupDate,
        shippingDate: feedItem.shippingDate,
        arrivalDate: feedItem.arrivalDate,
        actualReceivedDate: feedItem.actualReceivedDate,
        vehicleGroupId: feedItem.vehicleGroup?.id ?? null,
        vehicleGroupCode: feedItem.vehicleGroup?.code ?? null,
        vehicleNumber: feedItem.vehicleGroup?.vehicleNumber ?? null,
        driverName: feedItem.vehicleGroup?.driverName ?? null,
        purchaseContractId: purchaseContract?.id ?? null,
        purchaseContractNumber: purchaseContract?.contractNumber ?? null,
        purchaseOwnerAuthUserId: purchaseOwner,
        saleContractId: saleContract?.id ?? null,
        saleContractNumber: saleContract?.contractNumber ?? null,
        saleOwnerAuthUserId: saleOwner,
        currency: evaluated.currency,
        stage,
        syncStatus,
        missingQuoteDirection: evaluated.missingQuoteDirection,
        missingQuoteReason: evaluated.missingQuoteReason,
        executionId: existing?.id ?? null,
        snapshotRevision: existing?.profitSnapshot.revision ?? null,
        revenueAmount: existing?.profitSnapshot.revenueAmount ?? (evaluated.saleQuote?.matched ? expectedRevenue : null),
        purchaseCostAmount:
          existing?.profitSnapshot.purchaseCostAmount ?? (evaluated.purchaseQuote?.matched ? expectedPurchaseCost : null),
        freightCostAmount: existing?.profitSnapshot.freightCostAmount ?? null,
        contributionMarginAmount: existing?.profitSnapshot.contributionMarginAmount ?? null,
        varianceResolvedAmountItemId: existing?.varianceResolvedAmountItemId ?? null,
      })

      if (feedItem.vehicleGroup && !isPendingPickup) {
        const vg = feedItem.vehicleGroup
        let bucket = vehicleAccumulator.get(vg.id)
        if (!bucket) {
          bucket = {
            vehicleGroupId: vg.id,
            vehicleGroupCode: vg.code,
            vehicleNumber: vg.vehicleNumber,
            vehicleType: vg.vehicleType,
            driverName: vg.driverName,
            batchCodes: new Set(),
            lineCount: 0,
            executionIds: new Set(),
            readyLineCount: 0,
            pendingQuoteCount: 0,
            ownerAuthUserIds: new Set(),
            currencies: new Set(),
            dispatchedTonnage: ZERO,
            receivedTonnage: ZERO,
            hasAllReceivedTonnage: true,
            externalSharedTonnage: vg.externalSharedTonnage ? DecimalValue.parse(vg.externalSharedTonnage.toFixed(4)) : ZERO,
            externalTonnageNote: vg.externalTonnageNote,
          }
          vehicleAccumulator.set(vg.id, bucket)
        }
        bucket.batchCodes.add(feedItem.batchCode)
        bucket.lineCount += 1
        if (existing) bucket.executionIds.add(existing.id)
        if (syncStatus === 'ready_to_sync' || syncStatus === 'needs_resync') bucket.readyLineCount += 1
        if (syncStatus === 'pending_quote') bucket.pendingQuoteCount += 1
        if (purchaseOwner) bucket.ownerAuthUserIds.add(purchaseOwner)
        if (saleOwner) bucket.ownerAuthUserIds.add(saleOwner)
        if (evaluated.currency) bucket.currencies.add(evaluated.currency)
        if (dispatchedTonnage) bucket.dispatchedTonnage = bucket.dispatchedTonnage.add(DecimalValue.parse(dispatchedTonnage))
        if (receivedTonnage) {
          bucket.receivedTonnage = bucket.receivedTonnage.add(DecimalValue.parse(receivedTonnage))
        } else {
          bucket.hasAllReceivedTonnage = false
        }
      }
    }
  }

  const vehicleGroups: RicherVehicleGroupFreightCandidate[] = [...vehicleAccumulator.values()]
    .map((bucket) => {
      const existingFreightOrder = freightByVehicleGroupId.get(bucket.vehicleGroupId) ?? null
      const effectiveBusinessTonnage =
        bucket.hasAllReceivedTonnage && bucket.receivedTonnage.isGreaterThan(ZERO)
          ? bucket.receivedTonnage
          : bucket.dispatchedTonnage
      const totalWeightWithExternal = effectiveBusinessTonnage.add(bucket.externalSharedTonnage)
      const needsFreightRecalculation = Boolean(
        existingFreightOrder
          && (existingFreightOrder.allocations.length !== bucket.executionIds.size
            || (bucket.hasAllReceivedTonnage
              && existingFreightOrder.allocationBasis === 'dispatched_tonnage')),
      )
      return {
        vehicleGroupId: bucket.vehicleGroupId,
        vehicleGroupCode: bucket.vehicleGroupCode,
        vehicleNumber: bucket.vehicleNumber,
        vehicleType: bucket.vehicleType,
        driverName: bucket.driverName,
        batchCodes: [...bucket.batchCodes],
        lineCount: bucket.lineCount,
        executionIds: [...bucket.executionIds],
        readyLineCount: bucket.readyLineCount,
        syncedExecutionCount: bucket.executionIds.size,
        pendingQuoteCount: bucket.pendingQuoteCount,
        ownerAuthUserIds: [...bucket.ownerAuthUserIds],
        isCrossOwner: bucket.ownerAuthUserIds.size > 1,
        currency: bucket.currencies.size === 1 ? [...bucket.currencies][0]! : null,
        hasCurrencyConflict: bucket.currencies.size > 1,
        businessDispatchedTonnage: bucket.dispatchedTonnage.toString(4),
        businessReceivedTonnage: bucket.receivedTonnage.toString(4),
        hasAllReceivedTonnage: bucket.hasAllReceivedTonnage,
        externalSharedTonnage: bucket.externalSharedTonnage.toString(4),
        externalTonnageNote: bucket.externalTonnageNote,
        totalWeightWithExternal: totalWeightWithExternal.toString(4),
        existingFreightOrder,
        needsFreightRecalculation,
      }
    })
    .sort((a, b) => b.vehicleGroupCode.localeCompare(a.vehicleGroupCode))

  const pendingQuoteItems = items.filter((i) => i.syncStatus === 'pending_quote')

  const feedByLineId = new Map(feed.map((f) => [f.fulfillmentLineId, f]))
  const varianceCandidates: RicherVarianceSpecialLossCandidate[] = visibleExecutions
    .filter((exec) => {
      if (!exec.pactaSyncKey || !exec.varianceQuantity || !DecimalValue.parse(exec.varianceQuantity).isGreaterThan(ZERO)) {
        return false
      }
      const feedLine = exec.pactaFulfillmentLineId ? feedByLineId.get(exec.pactaFulfillmentLineId) : undefined
      if (feedLine && feedLine.returnDisposition === 'reusable' && !exec.varianceResolvedAmountItemId) {
        return false
      }
      return true
    })
    .map((exec) => {
      const purchase = exec.purchaseContractId ? contractById.get(exec.purchaseContractId) : undefined
      const sale = exec.saleContractId ? contractById.get(exec.saleContractId) : undefined
      const currency = sale?.currency ?? purchase?.currency ?? 'CNY'
      const pickupQty = DecimalValue.parse(exec.pickupQuantity ?? exec.quantity)
      const purchaseCost = DecimalValue.parse(exec.profitSnapshot.purchaseCostAmount)
      const varianceQty = DecimalValue.parse(exec.varianceQuantity!)
      const estimatedUnitLossAmount =
        pickupQty.isGreaterThan(ZERO) && purchaseCost.isGreaterThan(ZERO)
          ? purchaseCost.multiply(varianceQty).divide(pickupQty).toString(2)
          : null
      return {
        executionId: exec.id,
        syncKey: exec.pactaSyncKey!,
        batchCode: exec.pactaBatchCode ?? exec.reference,
        vehicleGroupCode: exec.pactaVehicleGroupCode ?? null,
        productId: exec.productId ?? null,
        productName: (exec.productId ? productNameById.get(exec.productId) : null) ?? '未知产品',
        purchaseContractId: purchase?.id ?? null,
        purchaseContractNumber: purchase?.contractNumber ?? null,
        saleContractId: sale?.id ?? null,
        saleContractNumber: sale?.contractNumber ?? null,
        orderedQty: exec.orderedQuantity ?? exec.quantity,
        pickupQty: exec.pickupQuantity ?? exec.quantity,
        receivedQty: exec.receivedQuantity ?? '0.000',
        varianceQty: exec.varianceQuantity!,
        quantityUnit: exec.quantityUnit ?? '箱',
        varianceReason: exec.varianceReason ?? null,
        actualReceivedDate: exec.actualReceivedDate ?? exec.executionDate,
        currency,
        estimatedUnitLossAmount,
        resolvedAmountItemId: exec.varianceResolvedAmountItemId ?? null,
      }
    })

  return {
    items,
    vehicleGroups,
    pendingQuoteItems,
    varianceCandidates,
    summary: {
      totalFeedCount: items.length,
      pendingPickupCount: items.filter((i) => i.syncStatus === 'pending_pickup').length,
      syncedCount: items.filter((i) => i.syncStatus === 'synced' || i.syncStatus === 'locked').length,
      readyToSyncCount: items.filter((i) => i.syncStatus === 'ready_to_sync' || i.syncStatus === 'needs_resync').length,
      pendingQuoteCount: pendingQuoteItems.length,
      unallocatedVehicleCount: vehicleGroups.filter((v) => !v.existingFreightOrder).length,
      unresolvedVarianceCount: varianceCandidates.filter((v) => !v.resolvedAmountItemId).length,
      inTransitCount: items.filter((i) => i.stage === 'estimated_in_transit').length,
      actualReceivedCount: items.filter((i) => i.stage === 'actual_received').length,
    },
    generatedAt: new Date().toISOString(),
  }
}

export async function resolveExecutionVarianceSpecialLoss(
  pool: Pool | PoolClient,
  executionId: string,
  input: ResolveVarianceSpecialLossInput,
  actor: RicherActor,
  insertEvidence: (
    client: PoolClient,
    contractId: string,
    revisionId: string,
    document: ContractEvidenceDocumentInput,
    actor: RicherActor,
  ) => Promise<string>,
  document?: ContractEvidenceDocumentInput,
): Promise<{ amountItem: ContractAmountItem; execution: Execution }> {
  return withTransaction(pool, async (client) => {
    const executions = await loadExecutions(client, actor)
    const execution = executions.find((e) => e.id === executionId)
    if (!execution) throw new HttpError(404, '执行记录不存在或无权访问')
    if (!execution.varianceQuantity || !DecimalValue.parse(execution.varianceQuantity).isGreaterThan(ZERO)) {
      throw new HttpError(409, '该执行记录没有待处理的途损/实收差异')
    }
    if (execution.varianceResolvedAmountItemId) {
      throw new HttpError(409, '该执行记录的途损差异已登记过特殊单处理，请勿重复登记')
    }
    const targetContractId = required(input.contractId, '关联合同', 120)
    if (targetContractId !== execution.purchaseContractId && targetContractId !== execution.saleContractId) {
      throw new HttpError(400, '途损特殊单必须关联该执行记录对应的采购或销售合同')
    }
    if (
      await isExecutionSettlementLocked(
        client,
        execution.id,
        [targetContractId],
        execution.actualReceivedDate ?? execution.executionDate,
      )
    ) {
      throw new HttpError(409, '该执行记录所属结算期间已确认，请先重开期间后再登记途损处理')
    }

    const contract = (await loadContracts(client, actor, targetContractId))[0]
    if (!contract) throw new HttpError(404, '法律合同不存在或无权访问')
    if (contract.status === 'draft') throw new HttpError(409, '合同生效后才能登记途损赔付或特殊单')

    const receivable =
      input.financialEffect === 'increase_receivable' || input.financialEffect === 'decrease_receivable'
    if (contract.direction === 'sale' ? !receivable : receivable) {
      throw new HttpError(400, `${contract.direction === 'sale' ? '销售' : '采购'}合同的财务影响方向不正确`)
    }
    const amountType = input.amountType ?? 'compensation'
    if (
      ![
        'compensation',
        'penalty',
        'price_difference',
        'discount_refund',
        'termination_compensation',
        'rescission_compensation',
        'other',
      ].includes(amountType)
    ) {
      throw new HttpError(400, '附加金额类型无效')
    }
    if (!['expected', 'confirmed', 'received', 'paid'].includes(input.status)) {
      throw new HttpError(400, '附加金额状态无效')
    }
    if ((input.status === 'received' && contract.direction !== 'sale') || (input.status === 'paid' && contract.direction !== 'purchase')) {
      throw new HttpError(400, '收款/付款状态与合同方向不一致')
    }

    const amount = dec(input.amount, '途损赔付/特殊单金额', true, 2).toString(2)
    const occurredOn = validDate(input.occurredOn, '发生日期')
    const expectedPaymentDate = input.expectedPaymentDate ? validDate(input.expectedPaymentDate, '预计收付日期') : null
    const reason = required(input.reason, '途损处理原因', 500)
    const notes = input.notes?.trim().slice(0, 2000) ?? ''

    const revision = contract.revisions.find((r) => r.revisionNumber === contract.currentRevision) ?? contract.revisions.at(-1)!
    const evidenceDocumentId = document ? await insertEvidence(client, contract.id, revision.id, document, actor) : null
    const amountItemId = randomUUID()
    await client.query(
      `insert into contract_amount_items(
        id, contract_id, legal_event_id, execution_id, settlement_period_id,
        amount_type, financial_effect, amount, currency, occurred_on,
        expected_payment_date, status, reason, notes, evidence_document_id, created_by_auth_user_id
      ) values($1,$2,null,$3,null,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        amountItemId,
        contract.id,
        execution.id,
        amountType,
        input.financialEffect,
        amount,
        input.currency,
        occurredOn,
        expectedPaymentDate,
        input.status,
        reason,
        notes,
        evidenceDocumentId,
        actor.authUserId,
      ],
    )
    await client.query(
      'update executions set variance_resolved_amount_item_id = $2 where id = $1',
      [execution.id, amountItemId],
    )
    await audit(client, actor, 'execution.variance_resolved', 'execution', execution.id)

    const updatedExecution = (await loadExecutions(client, actor)).find((e) => e.id === execution.id)!
    const amountItem: ContractAmountItem = {
      id: amountItemId,
      contractId: contract.id,
      legalEventId: null,
      executionId: execution.id,
      settlementPeriodId: null,
      amountType,
      financialEffect: input.financialEffect,
      amount,
      currency: input.currency,
      occurredOn,
      expectedPaymentDate,
      status: input.status,
      reason,
      notes,
      evidenceDocumentId,
      createdByAuthUserId: actor.authUserId,
      createdAt: new Date().toISOString(),
    }
    return { amountItem, execution: updatedExecution }
  })
}
