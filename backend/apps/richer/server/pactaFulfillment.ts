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
  type PactaContractFulfillmentProgress,
} from '@trada/core-db/pacta-fulfillment'
import { isTonUnit, resolveLocalSourceId } from '@trada/core-db/folio-read'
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
  return queryable
    .query('select 1 from pacta.fulfillment_lines limit 0')
    .then(() => true)
    .catch(() => false)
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

type PairedFulfillmentUnit = {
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
}

function pairFeedItemAllocations(item: RicherFulfillmentFeedItem): PairedFulfillmentUnit[] {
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

  if (purchases.length > 0 && sales.length > 0) {
    if (purchases.length === 1 && sales.length === 1) {
      const p = purchases[0]!
      const s = sales[0]!
      const orderedQty = s.allocatedOrderedBoxQty
      const pickupQty = fallbackPickupForAlloc(orderedQty, s.allocatedPickupBoxQty ?? p.allocatedPickupBoxQty)
      const receivedQty = fallbackReceivedForAlloc(orderedQty, s.allocatedReceivedBoxQty ?? p.allocatedReceivedBoxQty)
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
      return units
    }

    // Greedy FIFO pairing so cross-contract splits on either side conserve total quantity exactly.
    const pQueue = purchases.map((p) => ({
      alloc: p,
      remOrdered: p.allocatedOrderedBoxQty,
      remPickup: fallbackPickupForAlloc(p.allocatedOrderedBoxQty, p.allocatedPickupBoxQty) ?? 0,
      remReceived: fallbackReceivedForAlloc(p.allocatedOrderedBoxQty, p.allocatedReceivedBoxQty) ?? 0,
    }))
    const sQueue = sales.map((s) => ({
      alloc: s,
      remOrdered: s.allocatedOrderedBoxQty,
      remPickup: fallbackPickupForAlloc(s.allocatedOrderedBoxQty, s.allocatedPickupBoxQty) ?? 0,
      remReceived: fallbackReceivedForAlloc(s.allocatedOrderedBoxQty, s.allocatedReceivedBoxQty) ?? 0,
    }))

    let pi = 0
    let si = 0
    while (pi < pQueue.length && si < sQueue.length) {
      const p = pQueue[pi]!
      const s = sQueue[si]!
      const takeOrdered = Math.min(p.remOrdered, s.remOrdered)
      if (takeOrdered <= 0) {
        if (p.remOrdered <= 0) pi++
        if (s.remOrdered <= 0) si++
        continue
      }
      const ratioP = p.remOrdered > 0 ? takeOrdered / p.remOrdered : 1
      const ratioS = s.remOrdered > 0 ? takeOrdered / s.remOrdered : 1
      const takePickup =
        item.pickupStatus === 'picked_up'
          ? Number((Math.min(p.remPickup * ratioP, s.remPickup * ratioS) || takeOrdered).toFixed(3))
          : null
      const takeReceived = isReceived
        ? Number((s.remReceived * ratioS).toFixed(3))
        : null
      const varianceQty =
        isReceived && takeReceived !== null
          ? Math.max(0, Number(((takePickup ?? takeOrdered) - takeReceived).toFixed(3)))
          : null

      units.push({
        syncKey: `${item.fulfillmentLineId}:${p.alloc.allocationId}:${s.alloc.allocationId}`,
        item,
        purchaseAllocationId: p.alloc.allocationId,
        purchaseFolioContractId: p.alloc.folioContractId,
        saleAllocationId: s.alloc.allocationId,
        saleFolioContractId: s.alloc.folioContractId,
        orderedQty: Number(takeOrdered.toFixed(3)),
        pickupQty: takePickup,
        receivedQty: takeReceived,
        varianceQty,
      })

      p.remOrdered = Number((p.remOrdered - takeOrdered).toFixed(3))
      s.remOrdered = Number((s.remOrdered - takeOrdered).toFixed(3))
      if (takePickup !== null) {
        p.remPickup = Math.max(0, Number((p.remPickup - takePickup).toFixed(3)))
        s.remPickup = Math.max(0, Number((s.remPickup - takePickup).toFixed(3)))
      }
      if (takeReceived !== null) {
        p.remReceived = Math.max(0, Number((p.remReceived - takeReceived).toFixed(3)))
        s.remReceived = Math.max(0, Number((s.remReceived - takeReceived).toFixed(3)))
      }
      if (p.remOrdered <= 1e-6) pi++
      if (s.remOrdered <= 1e-6) si++
    }

    // Any unmatched tail on purchase or sale side stays single-sided so nothing is lost.
    while (pi < pQueue.length) {
      const p = pQueue[pi++]!
      if (p.remOrdered <= 1e-6) continue
      const pickupQty = item.pickupStatus === 'picked_up' ? Number(p.remPickup.toFixed(3)) : null
      const receivedQty = isReceived ? Number(p.remReceived.toFixed(3)) : null
      units.push({
        syncKey: `${item.fulfillmentLineId}:${p.alloc.allocationId}:none`,
        item,
        purchaseAllocationId: p.alloc.allocationId,
        purchaseFolioContractId: p.alloc.folioContractId,
        saleAllocationId: null,
        saleFolioContractId: null,
        orderedQty: Number(p.remOrdered.toFixed(3)),
        pickupQty,
        receivedQty,
        varianceQty:
          isReceived && receivedQty !== null
            ? Math.max(0, Number(((pickupQty ?? p.remOrdered) - receivedQty).toFixed(3)))
            : null,
      })
    }
    while (si < sQueue.length) {
      const s = sQueue[si++]!
      if (s.remOrdered <= 1e-6) continue
      const pickupQty = item.pickupStatus === 'picked_up' ? Number(s.remPickup.toFixed(3)) : null
      const receivedQty = isReceived ? Number(s.remReceived.toFixed(3)) : null
      units.push({
        syncKey: `${item.fulfillmentLineId}:none:${s.alloc.allocationId}`,
        item,
        purchaseAllocationId: null,
        purchaseFolioContractId: null,
        saleAllocationId: s.alloc.allocationId,
        saleFolioContractId: s.alloc.folioContractId,
        orderedQty: Number(s.remOrdered.toFixed(3)),
        pickupQty,
        receivedQty,
        varianceQty:
          isReceived && receivedQty !== null
            ? Math.max(0, Number(((pickupQty ?? s.remOrdered) - receivedQty).toFixed(3)))
            : null,
      })
    }
    return units
  }

  for (const p of purchases) {
    const orderedQty = p.allocatedOrderedBoxQty
    const pickupQty = fallbackPickupForAlloc(orderedQty, p.allocatedPickupBoxQty)
    const receivedQty = fallbackReceivedForAlloc(orderedQty, p.allocatedReceivedBoxQty)
    units.push({
      syncKey: `${item.fulfillmentLineId}:${p.allocationId}:none`,
      item,
      purchaseAllocationId: p.allocationId,
      purchaseFolioContractId: p.folioContractId,
      saleAllocationId: null,
      saleFolioContractId: null,
      orderedQty,
      pickupQty,
      receivedQty,
      varianceQty:
        isReceived && receivedQty !== null
          ? Math.max(0, Number(((pickupQty ?? orderedQty) - receivedQty).toFixed(3)))
          : null,
    })
  }
  for (const s of sales) {
    const orderedQty = s.allocatedOrderedBoxQty
    const pickupQty = fallbackPickupForAlloc(orderedQty, s.allocatedPickupBoxQty)
    const receivedQty = fallbackReceivedForAlloc(orderedQty, s.allocatedReceivedBoxQty)
    units.push({
      syncKey: `${item.fulfillmentLineId}:none:${s.allocationId}`,
      item,
      purchaseAllocationId: null,
      purchaseFolioContractId: null,
      saleAllocationId: s.allocationId,
      saleFolioContractId: s.folioContractId,
      orderedQty,
      pickupQty,
      receivedQty,
      varianceQty:
        isReceived && receivedQty !== null
          ? Math.max(0, Number(((pickupQty ?? orderedQty) - receivedQty).toFixed(3)))
          : null,
    })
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
  // 1. Explicit `damaged_loss` ALWAYS retains full pickup qty/cost (even when contract purchaseBasis is `received` or whole-order rejected).
  // 2. Explicit `reusable` ALWAYS follows received qty so re-dispatch never double-counts purchase cost.
  // 3. `null` (full receipt or legacy `received_with_variance` rows) preserves original purchaseBasis behavior.
  const purchasePricingBoxQty =
    isReceived && item.returnDisposition === 'damaged_loss'
      ? pickupDec
      : isReceived && item.returnDisposition === 'reusable' && receivedDec !== null
        ? receivedDec
        : purchaseBasis === 'received' && receivedDec !== null
          ? receivedDec
          : pickupDec
  // Sale defaults to ordered qty while in transit, and customer received qty once received; switches to pickup qty if `outbound`.
  const salePricingBoxQty =
    saleBasis === 'outbound'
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

  // Execution display quantity must remain positive (DB check constraint quantity > 0).
  const preferredDisplayQty =
    saleContract && isReceived && receivedDec && receivedDec.isGreaterThan(ZERO) && saleBasis !== 'outbound'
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

  const adminActor: RicherActor = { ...actor, role: 'admin' }
  const allContracts = await loadContracts(client, adminActor)
  const contractByFolioId = new Map<string, LegalContract>()
  for (const contract of allContracts) {
    if (contract.folioContractId) {
      contractByFolioId.set(contract.folioContractId, contract)
    }
  }

  const existingExecutions = await loadExecutions(client, adminActor)
  const existingBySyncKey = new Map<string, Execution>()
  for (const exec of existingExecutions) {
    if (exec.pactaSyncKey) existingBySyncKey.set(exec.pactaSyncKey, exec)
  }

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

  for (const item of feed) {
    const units = pairFeedItemAllocations(item)
    const localProductId = await resolveProduct(item.productId)

    for (const unit of units) {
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

      // Pull allocation-level role/cost metadata from pacta.contract_allocations up front so MWAC mode can resolve cost
      let purchaseRole = 'direct_fulfillment'
      let costSourceMode = 'contract_tier'
      let explicitFxRate: string | null = null
      let targetWhId: string | null = null
      const metaAllocId = unit.purchaseAllocationId ?? unit.saleAllocationId
      if (metaAllocId) {
        const allocMeta = (
          await client
            .query<{
              fulfillment_role?: string | null
              cost_source_mode?: string | null
              explicit_fx_rate?: string | null
              target_warehouse_folio_id?: string | null
            }>(
              `select fulfillment_role, cost_source_mode, explicit_fx_rate, target_warehouse_folio_id
               from pacta.contract_allocations where id = $1 limit 1`,
              [metaAllocId],
            )
            .catch(() => ({ rows: [] }))
        ).rows[0]
        if (allocMeta?.fulfillment_role) purchaseRole = allocMeta.fulfillment_role
        if (allocMeta?.cost_source_mode) costSourceMode = allocMeta.cost_source_mode
        if (allocMeta?.explicit_fx_rate != null) explicitFxRate = String(allocMeta.explicit_fx_rate)
        if (allocMeta?.target_warehouse_folio_id) targetWhId = allocMeta.target_warehouse_folio_id
      }

      if (evaluated.missingQuoteDirection || evaluated.hasCurrencyConflict) {
        pendingQuoteCount++
        continue
      }

      const contractIds = [purchaseContract?.id, saleContract?.id].filter((id): id is string => Boolean(id))
      if (await isExecutionSettlementLocked(client, existing?.id ?? null, contractIds, evaluated.executionDate)) {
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
        // Preview MWAC outbound cost BEFORE inserting executions; only write FK-linked ledger row AFTER executions exists!
        if (isMwacSaleOutbound) {
          const mwacPreview = await previewWarehousePoolOutboundCost(client, {
            warehouseFolioId: targetWhId!,
            productId: localProductId!,
            currency: (saleContract!.currency ?? 'CNY') as Currency,
            taxBasis,
            qtyOut: Number(quantityStr),
          })
          if (mwacPreview.totalCost === null) {
            pendingQuoteCount++
            continue
          }
          purchaseCostAmount = mwacPreview.totalCost.toFixed(2)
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
        if (isMwacSaleOutbound) {
          await recordWarehousePoolOutbound(client, {
            warehouseFolioId: targetWhId!,
            productId: localProductId!,
            executionId,
            sourceContractId: saleContract!.id,
            eventDate: evaluated.executionDate,
            currency: (saleContract!.currency ?? 'CNY') as Currency,
            taxBasis,
            qtyOut: Number(quantityStr),
          })
        }

        // Stockpile purchase inbound automatically feeds Richer's own warehouse_pool_cost_ledgers (zero invasion to Stoka)
        if (
          item.businessType === 'stockpile' &&
          purchaseContract &&
          purchaseRole === 'direct_fulfillment' &&
          targetWhId &&
          localProductId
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
            qtyIn: Number(quantityStr),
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

      if (financialUnchanged && metadataUnchanged && consumedGrantIds.length === 0) {
        unchangedCount++
        executionIds.push(existing.id)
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

      if (!financialUnchanged || existing.settlementQtyStatus !== evaluated.settlementQtyStatus) {
        const lockedMonth = await isExecutionMonthLocked(client, {
          executionId: existing.id,
          dealId,
          purchaseContractId: purchaseContract?.id ?? null,
          saleContractId: saleContract?.id ?? null,
          executionDate: existing.executionDate,
          currency: execCurrency,
        })
        if (!lockedMonth) {
          await insertSnapshot(client, nextSnapshot)
        }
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
  const hasFolioContractProducts = await pool
    .query('select 1 from folio.contract_products limit 0')
    .then(() => true)
    .catch(() => false)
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
        const locked = await isExecutionSettlementLocked(pool, existing.id, contractIds, evaluated.executionDate)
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
