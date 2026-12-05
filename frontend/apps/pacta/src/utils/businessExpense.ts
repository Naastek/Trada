import { formatDecimal, MISSING_VALUE, toMinorUnits, type DecimalInput } from '@trada/ui/format'
import type {
  PactaBusinessCostAllocationBasis,
  PactaBusinessCostBorneBy,
  PactaBusinessCostType,
  PactaReconciliationStatus,
} from '../types'

export const BUSINESS_COST_TYPE_OPTIONS: Array<{ value: PactaBusinessCostType; label: string }> = [
  { value: 'freight', label: '运费' },
  { value: 'warehousing', label: '仓储费' },
  { value: 'handling', label: '装卸费' },
  { value: 'customs', label: '报关清关费' },
  { value: 'inspection', label: '检验检疫费' },
  { value: 'insurance', label: '保险费' },
  { value: 'commission', label: '佣金' },
  { value: 'sample', label: '样品费' },
  { value: 'other', label: '其他杂费' },
]

export const BUSINESS_COST_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  BUSINESS_COST_TYPE_OPTIONS.map((item) => [item.value, item.label]),
)

export const BORNE_BY_OPTIONS: Array<{ value: PactaBusinessCostBorneBy; label: string }> = [
  { value: 'company', label: '我方承担（计入毛利与应付）' },
  { value: 'supplier', label: '供应商承担' },
  { value: 'customer', label: '客户承担' },
]

export const BORNE_BY_SHORT_LABELS: Record<PactaBusinessCostBorneBy, string> = {
  company: '我方承担',
  supplier: '供应商承担',
  customer: '客户承担',
}

export const EXPENSE_STATUS_META: Record<
  'estimated' | 'actual' | 'reconciled',
  { label: string; tone: 'warning' | 'info' | 'ok' }
> = {
  estimated: { label: '预估待核平', tone: 'warning' },
  actual: { label: '已登记实际', tone: 'info' },
  reconciled: { label: '已核平冲抵', tone: 'ok' },
}

export const RECONCILIATION_MICRO_STATUS_LABELS: Record<PactaReconciliationStatus, string> = {
  unreconciled: '未对账',
  reconciling: '对账中',
  reconciled: '已对账',
}

export const CURRENCY_OPTIONS = [
  { value: 'CNY', label: 'CNY' },
  { value: 'USD', label: 'USD' },
  { value: 'HKD', label: 'HKD' },
  { value: 'EUR', label: 'EUR' },
]

export interface BusinessCostOrderCandidate {
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  vehicleGroupId: string | null
  vehicleCode: string | null
  vehicleNumber: string | null
  productName: string
  packageUnit: string
  orderedBoxQty: number
  pickupBoxQty: number | null
  receivedBoxQty: number | null
  orderedQtyTon: number | null
  pickupQtyTon: number | null
  receivedQtyTon: number | null
  receiptStatus: string
  orderDate: string | null
  customerName: string | null
  contracts: Array<{
    folioContractId: string
    contractCode: string
    contractTitle: string | null
    direction: 'purchase' | 'sale'
    ownEntityId?: string | null
  }>
}

export interface ComputedAllocationPreviewRow {
  fulfillmentLineId: string
  weightTonText: string | null
  weightSourceLabel: string
  allocatedAmount: string
  allocatedFen: bigint
  missingWeight: boolean
}

export interface BusinessCostPreviewResult {
  grossFen: bigint
  externalSharedFen: bigint
  effectiveBusinessFen: bigint
  grossAmount: string
  externalSharedAmount: string | null
  effectiveBusinessAmount: string
  totalBusinessTonText: string | null
  allocations: Map<string, ComputedAllocationPreviewRow>
  manualSumFen: bigint | null
  manualDiffFen: bigint | null
  error: string | null
}

function parseFen(value: DecimalInput): bigint | null {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const normalized = formatDecimal(value, { scale: 2, grouping: false })
  if (normalized === MISSING_VALUE) return null
  return toMinorUnits(normalized, 2)
}

function formatFen(fen: bigint): string {
  const negative = fen < 0n
  const abs = negative ? -fen : fen
  const whole = abs / 100n
  const cents = (abs % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}${whole}.${cents}`
}

function parseWeightScaled4(value: number | string | null | undefined): bigint | null {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const normalized = formatDecimal(value, { scale: 4, grouping: false })
  if (normalized === MISSING_VALUE) return null
  const scaled = toMinorUnits(normalized, 4)
  return scaled !== null && scaled >= 0n ? scaled : null
}

function allocateFenByWeights(
  totalFen: bigint,
  items: ReadonlyArray<{ key: string; weight: bigint }>,
): Map<string, bigint> {
  if (totalFen === 0n) {
    return new Map(items.map((i) => [i.key, 0n]))
  }
  const totalWeight = items.reduce((sum, i) => sum + (i.weight > 0n ? i.weight : 0n), 0n)
  if (totalWeight <= 0n) {
    return new Map(items.map((i) => [i.key, 0n]))
  }
  const sign = totalFen < 0n ? -1n : 1n
  const absTotal = totalFen < 0n ? -totalFen : totalFen
  const shares = items.map((item) => {
    const w = item.weight > 0n ? item.weight : 0n
    const numerator = absTotal * w
    return {
      key: item.key,
      fen: numerator / totalWeight,
      remainder: numerator % totalWeight,
      positive: w > 0n,
    }
  })
  let remaining = absTotal - shares.reduce((sum, s) => sum + s.fen, 0n)
  const priority = shares
    .filter((s) => s.positive)
    .sort((a, b) => {
      if (a.remainder === b.remainder) return a.key.localeCompare(b.key)
      return a.remainder > b.remainder ? -1 : 1
    })
  for (let i = 0; remaining > 0n && priority.length > 0; i += 1, remaining -= 1n) {
    priority[i % priority.length]!.fen += 1n
  }
  return new Map(shares.map((s) => [s.key, s.fen * sign]))
}

/**
 * Computes frontend preview matching backend `computeBusinessCostOrderAllocations`
 * so auto-tonnage, external shared tonnage, and manual-override totals match to the cent.
 */
export function computeBusinessCostPreview(input: {
  grossAmount: string
  allocationBasis: PactaBusinessCostAllocationBasis
  rows: ReadonlyArray<BusinessCostOrderCandidate>
  manualAmounts: Record<string, string>
  includeExternal: boolean
  externalSharedTonnage: string
}): BusinessCostPreviewResult | null {
  const grossFen = parseFen(input.grossAmount)
  if (grossFen === null || grossFen <= 0n || input.rows.length === 0) return null

  const extScaled = input.includeExternal ? parseWeightScaled4(input.externalSharedTonnage) : null
  const hasExt = extScaled !== null && extScaled > 0n

  if (input.allocationBasis === 'manual_override') {
    const allocations = new Map<string, ComputedAllocationPreviewRow>()
    let manualSumFen = 0n
    let hasInvalid = false
    for (const row of input.rows) {
      const raw = input.manualAmounts[row.fulfillmentLineId] ?? ''
      const fen = parseFen(raw)
      if (fen === null || fen < 0n) {
        hasInvalid = true
        allocations.set(row.fulfillmentLineId, {
          fulfillmentLineId: row.fulfillmentLineId,
          weightTonText: null,
          weightSourceLabel: '手动指定',
          allocatedAmount: raw,
          allocatedFen: 0n,
          missingWeight: false,
        })
      } else {
        manualSumFen += fen
        allocations.set(row.fulfillmentLineId, {
          fulfillmentLineId: row.fulfillmentLineId,
          weightTonText: null,
          weightSourceLabel: '手动指定',
          allocatedAmount: formatFen(fen),
          allocatedFen: fen,
          missingWeight: false,
        })
      }
    }

    if (hasInvalid) {
      return {
        grossFen,
        externalSharedFen: 0n,
        effectiveBusinessFen: grossFen,
        grossAmount: formatFen(grossFen),
        externalSharedAmount: null,
        effectiveBusinessAmount: formatFen(grossFen),
        totalBusinessTonText: null,
        allocations,
        manualSumFen: null,
        manualDiffFen: null,
        error: '请为每条订单填写有效的非负分摊金额',
      }
    }

    if (hasExt) {
      if (manualSumFen > grossFen) {
        return {
          grossFen,
          externalSharedFen: 0n,
          effectiveBusinessFen: manualSumFen,
          grossAmount: formatFen(grossFen),
          externalSharedAmount: null,
          effectiveBusinessAmount: formatFen(manualSumFen),
          totalBusinessTonText: null,
          allocations,
          manualSumFen,
          manualDiffFen: manualSumFen - grossFen,
          error: `手动分摊合计 ${formatFen(manualSumFen)} 超过账单总额 ${formatFen(grossFen)}`,
        }
      }
      const extFen = grossFen - manualSumFen
      return {
        grossFen,
        externalSharedFen: extFen,
        effectiveBusinessFen: manualSumFen,
        grossAmount: formatFen(grossFen),
        externalSharedAmount: formatFen(extFen),
        effectiveBusinessAmount: formatFen(manualSumFen),
        totalBusinessTonText: null,
        allocations,
        manualSumFen,
        manualDiffFen: 0n,
        error: null,
      }
    }

    const diff = grossFen - manualSumFen
    return {
      grossFen,
      externalSharedFen: 0n,
      effectiveBusinessFen: grossFen,
      grossAmount: formatFen(grossFen),
      externalSharedAmount: null,
      effectiveBusinessAmount: formatFen(grossFen),
      totalBusinessTonText: null,
      allocations,
      manualSumFen,
      manualDiffFen: diff,
      error: diff !== 0n ? `分摊合计 ${formatFen(manualSumFen)} 与有效总额 ${formatFen(grossFen)} 相差 ${formatFen(diff)}` : null,
    }
  }

  const evaluated = input.rows.map((row) => {
    const rec = parseWeightScaled4(row.receivedQtyTon)
    const pick = parseWeightScaled4(row.pickupQtyTon)
    const ord = parseWeightScaled4(row.orderedQtyTon)
    const isReceived = Boolean(row.receiptStatus && row.receiptStatus !== 'pending_receipt')
    const dispatchedFallback = pick !== null && pick > 0n ? pick : ord
    const dispatchedLabel = pick !== null && pick > 0n ? '未收货·按实发吨位' : '按预计下单吨位'

    if (input.allocationBasis === 'dispatched_tonnage') {
      return {
        row,
        weight: dispatchedFallback,
        label: pick !== null && pick > 0n ? '实发吨位' : '下单吨位',
        fallbackWeight: dispatchedFallback,
        fallbackLabel: dispatchedLabel,
      }
    }
    if (input.allocationBasis === 'received_tonnage') {
      if ((isReceived && rec !== null) || (rec !== null && rec > 0n)) {
        return {
          row,
          weight: rec,
          label: '实收吨位',
          fallbackWeight: dispatchedFallback,
          fallbackLabel: dispatchedLabel,
        }
      }
      return {
        row,
        weight: dispatchedFallback,
        label: dispatchedLabel,
        fallbackWeight: dispatchedFallback,
        fallbackLabel: dispatchedLabel,
      }
    }

    // auto_tonnage
    if (isReceived && rec !== null) {
      return {
        row,
        weight: rec,
        label: '实收吨位',
        fallbackWeight: dispatchedFallback,
        fallbackLabel: dispatchedLabel,
      }
    }
    return {
      row,
      weight: dispatchedFallback,
      label: dispatchedLabel,
      fallbackWeight: dispatchedFallback,
      fallbackLabel: dispatchedLabel,
    }
  })

  const primaryTotal = evaluated.reduce((sum, e) => sum + (e.weight ?? 0n), 0n)
  const useFallback = primaryTotal <= 0n
  const resolved = evaluated.map((e) => ({
    row: e.row,
    weight: useFallback ? e.fallbackWeight : e.weight,
    label: useFallback ? e.fallbackLabel : e.label,
  }))

  const missingRows = resolved.filter((r) => r.weight === null || r.weight <= 0n)
  if (missingRows.length > 0) {
    const allocations = new Map<string, ComputedAllocationPreviewRow>()
    for (const r of resolved) {
      allocations.set(r.row.fulfillmentLineId, {
        fulfillmentLineId: r.row.fulfillmentLineId,
        weightTonText: r.weight !== null ? (Number(r.weight) / 10_000).toFixed(3) : null,
        weightSourceLabel: r.weight === null || r.weight <= 0n ? '缺少折算吨位' : r.label,
        allocatedAmount: '',
        allocatedFen: 0n,
        missingWeight: r.weight === null || r.weight <= 0n,
      })
    }
    return {
      grossFen,
      externalSharedFen: 0n,
      effectiveBusinessFen: grossFen,
      grossAmount: formatFen(grossFen),
      externalSharedAmount: null,
      effectiveBusinessAmount: formatFen(grossFen),
      totalBusinessTonText: null,
      allocations,
      manualSumFen: null,
      manualDiffFen: null,
      error: `订单 ${missingRows.map((m) => m.row.batchCode).join('、')} 缺少可折算吨位，请补齐产品净重或切换为手动指定金额`,
    }
  }

  const businessWeightSum = resolved.reduce((sum, r) => sum + (r.weight ?? 0n), 0n)
  let effectiveBusinessFen = grossFen
  let extFen = 0n
  if (hasExt && extScaled! > 0n && businessWeightSum > 0n) {
    const totalWithExt = businessWeightSum + extScaled!
    const rawExt = (grossFen * extScaled! * 2n + totalWithExt) / (totalWithExt * 2n)
    extFen = rawExt >= 0n && rawExt <= grossFen ? rawExt : 0n
    effectiveBusinessFen = grossFen - extFen
  }

  const shares = allocateFenByWeights(
    effectiveBusinessFen,
    resolved.map((r) => ({ key: r.row.fulfillmentLineId, weight: r.weight! })),
  )

  const allocations = new Map<string, ComputedAllocationPreviewRow>()
  for (const r of resolved) {
    const fen = shares.get(r.row.fulfillmentLineId) ?? 0n
    allocations.set(r.row.fulfillmentLineId, {
      fulfillmentLineId: r.row.fulfillmentLineId,
      weightTonText: (Number(r.weight!) / 10_000).toFixed(3),
      weightSourceLabel: r.label,
      allocatedAmount: formatFen(fen),
      allocatedFen: fen,
      missingWeight: false,
    })
  }

  return {
    grossFen,
    externalSharedFen: extFen,
    effectiveBusinessFen,
    grossAmount: formatFen(grossFen),
    externalSharedAmount: hasExt ? formatFen(extFen) : null,
    effectiveBusinessAmount: formatFen(effectiveBusinessFen),
    totalBusinessTonText: (Number(businessWeightSum) / 10_000).toFixed(3),
    allocations,
    manualSumFen: null,
    manualDiffFen: null,
    error: null,
  }
}
