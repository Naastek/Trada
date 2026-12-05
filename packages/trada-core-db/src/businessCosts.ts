import { createHash, randomUUID } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import { acquireAdvisoryXactLock, acquireFulfillmentFinanceLocks, type Queryable } from './sequences.js'

export const BUSINESS_COST_TYPES = [
  'freight',
  'warehousing',
  'handling',
  'customs',
  'inspection',
  'insurance',
  'commission',
  'sample',
  'other',
] as const

export type BusinessCostType = (typeof BUSINESS_COST_TYPES)[number]
export type BusinessCostCurrency = 'CNY' | 'USD' | 'HKD' | 'EUR'
export type BusinessCostBorneBy = 'company' | 'supplier' | 'customer'
export type BusinessCostAllocationScope = 'contract_only' | 'order_allocated'
export type BusinessCostAllocationBasis =
  | 'auto_tonnage'
  | 'received_tonnage'
  | 'dispatched_tonnage'
  | 'manual_override'
  | 'quantity'
export type BusinessCostWeightSource =
  | 'received_tonnage'
  | 'dispatched_tonnage'
  | 'ordered_tonnage'
  | 'manual'
  | 'legacy_quantity'
export type AllocationLedgerEntryKind =
  | 'initial'
  | 'reallocation'
  | 'reconcile_delta'
  | 'reopen_reversal'
  | 'void_reversal'
  | 'migration'

export interface CanonicalBusinessCostSource {
  inputSourceType: string
  inputSourceId: string
  canonicalType: string
  canonicalId: string
  canonicalKey: string
  costItemId: string | null
  legacyFreightOrderId: string | null
  legacyVehicleGroupId: string | null
  aliasKeys: Array<{ sourceType: string; sourceId: string }>
}

export interface BusinessCostFinanceLockResult {
  locked: boolean
  level: 'none' | 'statement' | 'invoice_or_payment' | 'invoice_submission' | 'closed_period'
  reason: string | null
  statementId: string | null
  statementCode: string | null
}

/**
 * Unified classification of net estimate vs net actual vs effective amount across
 * Pacta edit/reconcile and Richer statement confirm/reopen/void cycles.
 *
 * Guarantees the invariant: `netEstimateFen + netActualFen === effectiveFen` (when non-negative).
 * - Explicit actual offsets (`:act_offset`, `:reopen_rev_actual:`, `:void_rev_actual:`, or reversal of actual)
 *   always reduce `runningActual`.
 * - Explicit estimate offsets (`:est_offset`, `:reopen_rev_estimate:`, `:void_rev_estimate:`, or reversal of estimate)
 *   reduce `runningEstimate` first, overflowing into `runningActual` if needed.
 * - Legacy/untagged offsets consume remaining `runningEstimate` first, and any excess reduces `runningActual`
 *   so adjusting an actual-only cost (e.g. actual 100 -> offset 10) ALWAYS reduces `netActualFen` to 90.
 */
export function summarizeBusinessCostEntries(
  entries: ReadonlyArray<{
    id?: string | null
    entry_type: string
    amount: string | number
    idempotency_key?: string | null
    reversal_of_entry_id?: string | null
  }>,
): {
  netEstimateFen: bigint
  netActualFen: bigint
  effectiveFen: bigint
  totalEstimateFen: bigint
  totalActualFen: bigint
  totalOffsetFen: bigint
} {
  const byId = new Map<string, { entry_type: string }>()
  for (const e of entries) {
    if (e.id) byId.set(String(e.id), e)
  }
  let totalEstimateFen = 0n
  let totalActualFen = 0n
  let totalOffsetFen = 0n
  let runningEstimateFen = 0n
  let runningActualFen = 0n

  for (const e of entries) {
    const fen = parseMoneyToFen(e.amount)
    const key = e.idempotency_key ?? ''
    if (e.entry_type === 'estimate') {
      totalEstimateFen += fen
      runningEstimateFen += fen
    } else if (e.entry_type === 'actual') {
      totalActualFen += fen
      runningActualFen += fen
    } else if (e.entry_type === 'offset') {
      totalOffsetFen += fen
      const reversedOriginal = e.reversal_of_entry_id ? byId.get(String(e.reversal_of_entry_id)) : null
      const isExplicitActualOffset =
        key.includes(':act_offset') ||
        key.includes(':reopen_rev_actual:') ||
        key.includes(':void_rev_actual:') ||
        reversedOriginal?.entry_type === 'actual'
      const isExplicitEstimateOffset =
        key.includes(':est_offset') ||
        key.includes(':reopen_rev_estimate:') ||
        key.includes(':void_rev_estimate:') ||
        reversedOriginal?.entry_type === 'estimate'

      if (isExplicitActualOffset && !isExplicitEstimateOffset) {
        runningActualFen -= fen
      } else {
        // Explicit estimate offset or untagged/legacy offset: consume remaining estimate first,
        // then apply any remaining portion against actual so actual adjustments never vanish.
        const fromEstimate = runningEstimateFen > 0n ? (fen <= runningEstimateFen ? fen : runningEstimateFen) : 0n
        runningEstimateFen -= fromEstimate
        const overflow = fen - fromEstimate
        if (overflow > 0n) {
          runningActualFen -= overflow
        }
      }
    }
  }

  const effectiveFen = totalEstimateFen + totalActualFen - totalOffsetFen
  return {
    netEstimateFen: runningEstimateFen > 0n ? runningEstimateFen : 0n,
    netActualFen: runningActualFen,
    effectiveFen,
    totalEstimateFen,
    totalActualFen,
    totalOffsetFen,
  }
}

/**
 * Transaction-safe table existence check compatible with PostgreSQL 16+ and pg-mem.
 * Never swallows real query errors on existing tables.
 */
export async function safeCoreTableExists(
  client: Queryable,
  schema: string,
  tableName: string,
): Promise<boolean> {
  const res = await client.query<QueryResultRow & { cnt: string | number }>(
    `SELECT count(*) AS cnt
     FROM information_schema.tables
     WHERE table_schema = $1 AND table_name = $2`,
    [schema, tableName],
  )
  if (Number(res.rows[0]?.cnt ?? 0) > 0) return true
  if (schema !== 'public') {
    // pg-mem registers non-public tables under public in information_schema.tables
    const fallback = await client.query<QueryResultRow & { cnt: string | number }>(
      `SELECT count(*) AS cnt
       FROM information_schema.tables
       WHERE table_name = $1`,
      [tableName],
    )
    return Number(fallback.rows[0]?.cnt ?? 0) > 0
  }
  return false
}

export async function safeCoreTableColumns(
  client: Queryable,
  schema: string,
  tableName: string,
): Promise<Set<string>> {
  const rows = (
    await client.query<QueryResultRow & { column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = $2`,
      [schema, tableName],
    )
  ).rows
  if (rows.length > 0) return new Set(rows.map((r) => String(r.column_name)))
  if (schema !== 'public') {
    const fallback = (
      await client.query<QueryResultRow & { column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_name = $1`,
        [tableName],
      )
    ).rows
    return new Set(fallback.map((r) => String(r.column_name)))
  }
  return new Set()
}

export function parseMoneyToFen(value: string | number | bigint): bigint {
  if (typeof value === 'bigint') return value
  const raw = typeof value === 'number' ? value.toFixed(6) : String(value).trim()
  if (!raw || !/^-?\d+(?:\.\d+)?$/.test(raw)) {
    throw new Error(`金额格式无效: ${String(value)}`)
  }
  const negative = raw.startsWith('-')
  const clean = negative ? raw.slice(1) : raw
  const [whole, frac = ''] = clean.split('.')
  const padded = (frac + '000').slice(0, 3)
  let fen = BigInt(whole!) * 100n + BigInt(padded.slice(0, 2))
  if (Number(padded[2]) >= 5) fen += 1n
  return negative ? -fen : fen
}

export function formatFenToMoney(fen: bigint): string {
  const negative = fen < 0n
  const abs = negative ? -fen : fen
  const whole = abs / 100n
  const cents = (abs % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}${whole.toString()}.${cents}`
}

/**
 * Canonical anti-double-counting filter for summary/risk aggregations that already
 * include order-level cost snapshots: only company-borne, contract-level costs
 * (`borne_by = 'company'` AND `allocation_scope = 'contract_only'`) may be added.
 */
export const COMPANY_CONTRACT_ONLY_BUSINESS_COST_SQL_FILTER =
  `borne_by = 'company' AND allocation_scope = 'contract_only' AND deleted_at IS NULL`

export interface SummaryBusinessCostRow {
  borneBy: string | null | undefined
  allocationScope: string | null | undefined
  deletedAt?: unknown
  currency: string | null | undefined
  netAmount: string | number | bigint
}

export function isCompanyContractOnlyBusinessCost(
  row: Pick<SummaryBusinessCostRow, 'borneBy' | 'allocationScope' | 'deletedAt'>,
): boolean {
  if (row.deletedAt !== null && row.deletedAt !== undefined) return false
  return row.borneBy === 'company' && row.allocationScope === 'contract_only'
}

/**
 * Aggregates eligible company-borne `contract_only` business costs strictly per ISO currency
 * in exact integer fen. Excludes `order_allocated` (already inside order snapshots) and
 * customer/supplier-borne items, and never sums across currencies or falls back to CNY.
 */
export function sumCompanyContractOnlyBusinessCostFenByCurrency(
  rows: ReadonlyArray<SummaryBusinessCostRow>,
): Map<string, bigint> {
  const totals = new Map<string, bigint>()
  for (const row of rows) {
    if (!isCompanyContractOnlyBusinessCost(row)) continue
    const currency = typeof row.currency === 'string' ? row.currency.trim().toUpperCase() : ''
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new RangeError(`业务费用缺少合法 ISO 币种，禁止静默回退默认币种: ${String(row.currency)}`)
    }
    const fen = parseMoneyToFen(row.netAmount)
    totals.set(currency, (totals.get(currency) ?? 0n) + fen)
  }
  return totals
}

export function parseWeightToTenThousandths(value: string | number): bigint {
  const raw = typeof value === 'number' ? value.toFixed(6) : String(value).trim()
  if (!raw || !/^-?\d+(?:\.\d+)?$/.test(raw)) {
    throw new Error(`权重格式无效: ${String(value)}`)
  }
  const negative = raw.startsWith('-')
  const clean = negative ? raw.slice(1) : raw
  const [whole, frac = ''] = clean.split('.')
  const padded = (frac + '00000').slice(0, 5)
  let scaled = BigInt(whole!) * 10_000n + BigInt(padded.slice(0, 4))
  if (Number(padded[4]) >= 5) scaled += 1n
  return negative ? -scaled : scaled
}

/**
 * Deterministic largest-remainder money allocator in integer fen (supports 0 and negative totals).
 */
export function allocateFenByWeights(
  totalFen: bigint,
  items: ReadonlyArray<{ key: string; weight: bigint }>,
): Map<string, bigint> {
  if (items.length === 0) throw new Error('分摊明细不能为空')
  if (new Set(items.map((i) => i.key)).size !== items.length) {
    throw new Error('分摊目标存在重复项')
  }
  if (totalFen === 0n) {
    return new Map(items.map((i) => [i.key, 0n]))
  }
  const totalWeight = items.reduce((sum, i) => sum + (i.weight > 0n ? i.weight : 0n), 0n)
  if (totalWeight <= 0n) {
    throw new Error('分摊权重合计必须大于 0')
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
  for (let i = 0; remaining > 0n; i += 1, remaining -= 1n) {
    priority[i % priority.length]!.fen += 1n
  }

  return new Map(shares.map((s) => [s.key, s.fen * sign]))
}

export interface OrderAllocationInputRow {
  key: string
  dispatchBatchId: string | null
  fulfillmentLineId: string | null
  legacyExecutionId: string | null
  receiptStatus?: string | null
  orderedQtyTon?: number | string | null
  pickupQtyTon?: number | string | null
  receivedQtyTon?: number | string | null
  manualAllocatedAmount?: number | string | null
}

export interface ComputedOrderAllocationRow {
  key: string
  dispatchBatchId: string | null
  fulfillmentLineId: string | null
  legacyExecutionId: string | null
  weightTon: string | null
  weightSource: BusinessCostWeightSource
  allocatedAmount: string
  allocatedFen: bigint
  isManualOverride: boolean
}

/**
 * Computes deterministic business cost allocations across 1..N fulfillment lines,
 * supporting auto_tonnage / received_tonnage / dispatched_tonnage / manual_override
 * and optional external shared tonnage deduction. Never treats missing tonnage (null) as 0!
 */
export function computeBusinessCostOrderAllocations(input: {
  grossAmount: string | number
  allocationBasis: BusinessCostAllocationBasis
  rows: ReadonlyArray<OrderAllocationInputRow>
  externalSharedTonnage?: string | number | null
}): {
  grossAmount: string
  externalSharedTonnage: string | null
  externalSharedAmount: string | null
  effectiveBusinessAmount: string
  allocations: ComputedOrderAllocationRow[]
} {
  if (input.rows.length === 0) {
    throw new Error('按订单分摊的业务费用至少需要关联 1 个订单')
  }
  const grossFen = parseMoneyToFen(input.grossAmount)
  if (grossFen < 0n) throw new Error('费用金额不能为负数')

  const hasExt =
    input.externalSharedTonnage !== undefined &&
    input.externalSharedTonnage !== null &&
    String(input.externalSharedTonnage).trim() !== '' &&
    Number(input.externalSharedTonnage) > 0
  const extTonScaled = hasExt ? parseWeightToTenThousandths(input.externalSharedTonnage!) : 0n

  if (input.allocationBasis === 'manual_override') {
    let manualSumFen = 0n
    const allocations: ComputedOrderAllocationRow[] = []
    for (const row of input.rows) {
      if (
        row.manualAllocatedAmount === undefined ||
        row.manualAllocatedAmount === null ||
        String(row.manualAllocatedAmount).trim() === ''
      ) {
        throw new Error('手动分摊模式下每条关联订单均须填写明确的分摊金额')
      }
      const fen = parseMoneyToFen(row.manualAllocatedAmount)
      if (fen < 0n) throw new Error('订单分摊金额不能为负数')
      manualSumFen += fen
      allocations.push({
        key: row.key,
        dispatchBatchId: row.dispatchBatchId,
        fulfillmentLineId: row.fulfillmentLineId,
        legacyExecutionId: row.legacyExecutionId,
        weightTon: null,
        weightSource: 'manual',
        allocatedAmount: formatFenToMoney(fen),
        allocatedFen: fen,
        isManualOverride: true,
      })
    }

    const expectedEffectiveFen = hasExt ? manualSumFen : grossFen
    if (!hasExt && manualSumFen !== grossFen) {
      throw new Error(
        `手动分摊明细合计（${formatFenToMoney(manualSumFen)}）必须严格等于费用有效总额（${formatFenToMoney(grossFen)}）`,
      )
    }
    if (hasExt && manualSumFen > grossFen) {
      throw new Error(
        `手动分摊明细合计（${formatFenToMoney(manualSumFen)}）不能超过含表外拼车账单总额（${formatFenToMoney(grossFen)}）`,
      )
    }
    const extFen = hasExt ? grossFen - manualSumFen : 0n
    return {
      grossAmount: formatFenToMoney(grossFen),
      externalSharedTonnage: hasExt ? (Number(extTonScaled) / 10_000).toFixed(3) : null,
      externalSharedAmount: hasExt ? formatFenToMoney(extFen) : null,
      effectiveBusinessAmount: formatFenToMoney(expectedEffectiveFen),
      allocations,
    }
  }

  const parseOptionalTon = (v: number | string | null | undefined): bigint | null => {
    if (v === null || v === undefined || String(v).trim() === '') return null
    const scaled = parseWeightToTenThousandths(v)
    return scaled >= 0n ? scaled : null
  }

  // Evaluate per-row tonnage strictly; never treat missing tonnage as 0
  const evaluated = input.rows.map((row) => {
    const recTon = parseOptionalTon(row.receivedQtyTon)
    const pickTon = parseOptionalTon(row.pickupQtyTon)
    const ordTon = parseOptionalTon(row.orderedQtyTon)
    const isReceived = Boolean(row.receiptStatus && row.receiptStatus !== 'pending_receipt')
    const dispatchedFallback = pickTon !== null && pickTon > 0n ? pickTon : ordTon
    const dispatchedSource: BusinessCostWeightSource =
      pickTon !== null && pickTon > 0n ? 'dispatched_tonnage' : 'ordered_tonnage'

    if (input.allocationBasis === 'dispatched_tonnage') {
      if (dispatchedFallback === null || dispatchedFallback <= 0n) {
        throw new Error(`订单 ${row.key} 缺少实发/下单吨位，请先补齐产品净重或切换为手动填写分摊金额`)
      }
      return { row, weight: dispatchedFallback, weightSource: dispatchedSource, fallbackWeight: dispatchedFallback, fallbackSource: dispatchedSource }
    }

    if (input.allocationBasis === 'received_tonnage') {
      if (isReceived && recTon !== null) {
        return { row, weight: recTon, weightSource: 'received_tonnage' as const, fallbackWeight: dispatchedFallback, fallbackSource: dispatchedSource }
      }
      if (recTon !== null && recTon > 0n) {
        return { row, weight: recTon, weightSource: 'received_tonnage' as const, fallbackWeight: dispatchedFallback, fallbackSource: dispatchedSource }
      }
      if (dispatchedFallback === null || dispatchedFallback <= 0n) {
        throw new Error(`订单 ${row.key} 缺少实收及实发吨位，请先补齐产品净重或切换为手动填写分摊金额`)
      }
      return { row, weight: dispatchedFallback, weightSource: dispatchedSource, fallbackWeight: dispatchedFallback, fallbackSource: dispatchedSource }
    }

    // auto_tonnage (default): received tonnage if received (>0 or explicitly received), else pickup/ordered tonnage
    if (isReceived && recTon !== null) {
      return { row, weight: recTon, weightSource: 'received_tonnage' as const, fallbackWeight: dispatchedFallback, fallbackSource: dispatchedSource }
    }
    if (dispatchedFallback === null || dispatchedFallback <= 0n) {
      throw new Error(`订单 ${row.key} 缺少可用吨位（无法从单件净重折算），请补齐产品净重或切换为手动填写分摊金额`)
    }
    return { row, weight: dispatchedFallback, weightSource: dispatchedSource, fallbackWeight: dispatchedFallback, fallbackSource: dispatchedSource }
  })

  // Extreme fallback: if all selected orders were rejected (received = 0), fall back to dispatched tonnage for empty-run cost
  const primaryTotal = evaluated.reduce((sum, e) => sum + e.weight, 0n)
  const useFallback = primaryTotal <= 0n
  const finalWeights = evaluated.map((e) => {
    if (useFallback) {
      if (e.fallbackWeight === null || e.fallbackWeight <= 0n) {
        throw new Error(`订单 ${e.row.key} 整批拒收兜底分摊时仍缺少实发/下单吨位，请手动填写分摊金额`)
      }
      return { row: e.row, weight: e.fallbackWeight, weightSource: e.fallbackSource }
    }
    return { row: e.row, weight: e.weight, weightSource: e.weightSource }
  })

  const businessWeightSum = finalWeights.reduce((sum, w) => sum + w.weight, 0n)
  if (businessWeightSum <= 0n) {
    throw new Error('所选订单有效分摊总吨位必须大于 0')
  }

  let effectiveBusinessFen = grossFen
  let extFen = 0n
  if (hasExt && extTonScaled > 0n) {
    const totalWeightWithExt = businessWeightSum + extTonScaled
    const extAlloc = allocateFenByWeights(grossFen, [
      { key: '__business__', weight: businessWeightSum },
      { key: '__external__', weight: extTonScaled },
    ])
    // Ensure standard rounding parity: ROUND(gross * ext / (sum + ext))
    const rawExt = (grossFen * extTonScaled * 2n + totalWeightWithExt) / (totalWeightWithExt * 2n)
    extFen = rawExt >= 0n && rawExt <= grossFen ? rawExt : (extAlloc.get('__external__') ?? 0n)
    effectiveBusinessFen = grossFen - extFen
  }

  const shares = allocateFenByWeights(
    effectiveBusinessFen,
    finalWeights.map((w) => ({ key: w.row.key, weight: w.weight })),
  )

  return {
    grossAmount: formatFenToMoney(grossFen),
    externalSharedTonnage: hasExt ? (Number(extTonScaled) / 10_000).toFixed(3) : null,
    externalSharedAmount: hasExt ? formatFenToMoney(extFen) : null,
    effectiveBusinessAmount: formatFenToMoney(effectiveBusinessFen),
    allocations: finalWeights.map((w) => {
      const fen = shares.get(w.row.key) ?? 0n
      return {
        key: w.row.key,
        dispatchBatchId: w.row.dispatchBatchId,
        fulfillmentLineId: w.row.fulfillmentLineId,
        legacyExecutionId: w.row.legacyExecutionId,
        weightTon: (Number(w.weight) / 10_000).toFixed(4),
        weightSource: w.weightSource,
        allocatedAmount: formatFenToMoney(fen),
        allocatedFen: fen,
        isManualOverride: false,
      }
    }),
  }
}

/**
 * Hard Constraint #3: Resolves the unified financial identity between legacy `freight_order`
 * and migrated `other_cost_item` so locks, occupancy checks, statements, invoices, payments,
 * and reversals always converge onto a single canonical identity without mutating legacy rows.
 */
export async function resolveCanonicalBusinessCostSource(
  client: Queryable,
  sourceType: string,
  sourceId: string,
): Promise<CanonicalBusinessCostSource> {
  if (sourceType !== 'freight_order' && sourceType !== 'other_cost_item') {
    return {
      inputSourceType: sourceType,
      inputSourceId: sourceId,
      canonicalType: sourceType,
      canonicalId: sourceId,
      canonicalKey: `${sourceType}:${sourceId}`,
      costItemId: null,
      legacyFreightOrderId: null,
      legacyVehicleGroupId: null,
      aliasKeys: [{ sourceType, sourceId }],
    }
  }

  const cols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  if (!cols.has('legacy_freight_order_id')) {
    return {
      inputSourceType: sourceType,
      inputSourceId: sourceId,
      canonicalType: sourceType,
      canonicalId: sourceId,
      canonicalKey: `${sourceType}:${sourceId}`,
      costItemId: sourceType === 'other_cost_item' ? sourceId : null,
      legacyFreightOrderId: sourceType === 'freight_order' ? sourceId : null,
      legacyVehicleGroupId: null,
      aliasKeys: [{ sourceType, sourceId }],
    }
  }

  if (sourceType === 'freight_order') {
    const row = (
      await client.query<
        QueryResultRow & { id: string; legacy_freight_order_id: string | null; legacy_vehicle_group_id: string | null }
      >(
        `SELECT id, legacy_freight_order_id, legacy_vehicle_group_id
         FROM public.other_cost_items
         WHERE legacy_freight_order_id = $1
         LIMIT 1`,
        [sourceId],
      )
    ).rows[0]
    if (row) {
      return {
        inputSourceType: sourceType,
        inputSourceId: sourceId,
        canonicalType: 'other_cost_item',
        canonicalId: row.id,
        canonicalKey: `other_cost_item:${row.id}`,
        costItemId: row.id,
        legacyFreightOrderId: sourceId,
        legacyVehicleGroupId: row.legacy_vehicle_group_id ?? null,
        aliasKeys: [
          { sourceType: 'other_cost_item', sourceId: row.id },
          { sourceType: 'freight_order', sourceId },
        ],
      }
    }
    return {
      inputSourceType: sourceType,
      inputSourceId: sourceId,
      canonicalType: 'freight_order',
      canonicalId: sourceId,
      canonicalKey: `freight_order:${sourceId}`,
      costItemId: null,
      legacyFreightOrderId: sourceId,
      legacyVehicleGroupId: null,
      aliasKeys: [{ sourceType: 'freight_order', sourceId }],
    }
  }

  // sourceType === 'other_cost_item'
  const row = (
    await client.query<
      QueryResultRow & { id: string; legacy_freight_order_id: string | null; legacy_vehicle_group_id: string | null }
    >(
      `SELECT id, legacy_freight_order_id, legacy_vehicle_group_id
       FROM public.other_cost_items
       WHERE id = $1
       LIMIT 1`,
      [sourceId],
    )
  ).rows[0]

  const legacyId = row?.legacy_freight_order_id ?? null
  const aliases: Array<{ sourceType: string; sourceId: string }> = [{ sourceType: 'other_cost_item', sourceId }]
  if (legacyId) aliases.push({ sourceType: 'freight_order', sourceId: legacyId })
  return {
    inputSourceType: sourceType,
    inputSourceId: sourceId,
    canonicalType: 'other_cost_item',
    canonicalId: sourceId,
    canonicalKey: `other_cost_item:${sourceId}`,
    costItemId: sourceId,
    legacyFreightOrderId: legacyId,
    legacyVehicleGroupId: row?.legacy_vehicle_group_id ?? null,
    aliasKeys: aliases,
  }
}

/**
 * Loads mapping of `legacy_freight_order_id -> other_cost_item.id` (and reverse)
 * for batch ledger aggregation without N+1 queries.
 */
export async function loadLegacyFreightAliasMap(client: Queryable): Promise<{
  freightIdToCostItemId: Map<string, string>
  costItemIdToFreightId: Map<string, string>
}> {
  const freightIdToCostItemId = new Map<string, string>()
  const costItemIdToFreightId = new Map<string, string>()
  const cols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  if (!cols.has('legacy_freight_order_id')) {
    return { freightIdToCostItemId, costItemIdToFreightId }
  }
  const rows = (
    await client.query<QueryResultRow & { id: string; legacy_freight_order_id: string }>(
      `SELECT id, legacy_freight_order_id
       FROM public.other_cost_items
       WHERE legacy_freight_order_id IS NOT NULL`,
    )
  ).rows
  for (const r of rows) {
    freightIdToCostItemId.set(String(r.legacy_freight_order_id), String(r.id))
    costItemIdToFreightId.set(String(r.id), String(r.legacy_freight_order_id))
  }
  return { freightIdToCostItemId, costItemIdToFreightId }
}

/**
 * Acquires deterministic advisory locks across canonical AR/AP source identities and linked Pacta dispatch batches.
 */
export async function acquireCanonicalSourceAndBatchLocks(
  client: Queryable,
  targets: ReadonlyArray<{ sourceType: string; sourceId: string }>,
): Promise<CanonicalBusinessCostSource[]> {
  const resolved: CanonicalBusinessCostSource[] = []
  const canonicalKeys = new Set<string>()
  const costItemIds = new Set<string>()
  const legacyFreightIds = new Set<string>()
  const execIds = new Set<string>()

  for (const t of targets) {
    const canon = await resolveCanonicalBusinessCostSource(client, t.sourceType, t.sourceId)
    resolved.push(canon)
    canonicalKeys.add(canon.canonicalKey)
    if (canon.costItemId) costItemIds.add(canon.costItemId)
    if (canon.legacyFreightOrderId) legacyFreightIds.add(canon.legacyFreightOrderId)
    if (t.sourceType === 'execution_sale' || t.sourceType === 'execution_purchase') {
      execIds.add(t.sourceId)
    }
  }

  for (const key of [...canonicalKeys].sort()) {
    await acquireAdvisoryXactLock(client, `ar_ap:source:${key}`)
  }

  // Collect all Pacta dispatch_batch_ids referenced by these sources
  const batchIds = new Set<string>()
  if (costItemIds.size > 0 && (await safeCoreTableExists(client, 'public', 'other_cost_order_allocations'))) {
    const list = [...costItemIds]
    const ph = list.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<QueryResultRow & { dispatch_batch_id: string | null }>(
        `SELECT DISTINCT dispatch_batch_id
         FROM public.other_cost_order_allocations
         WHERE cost_item_id IN (${ph}) AND dispatch_batch_id IS NOT NULL`,
        list,
      )
    ).rows
    for (const r of rows) if (r.dispatch_batch_id) batchIds.add(String(r.dispatch_batch_id))
  }

  if (legacyFreightIds.size > 0 && (await safeCoreTableExists(client, 'pacta', 'vehicle_groups'))) {
    const foCols = await safeCoreTableColumns(client, 'public', 'freight_orders')
    if (foCols.has('pacta_vehicle_group_id')) {
      const list = [...legacyFreightIds]
      const ph = list.map((_, i) => `$${i + 1}`).join(', ')
      const rows = (
        await client.query<QueryResultRow & { dispatch_batch_id: string | null }>(
          `SELECT DISTINCT vg.dispatch_batch_id
           FROM public.freight_orders fo
           JOIN pacta.vehicle_groups vg ON vg.id = fo.pacta_vehicle_group_id
           WHERE fo.id IN (${ph}) AND vg.dispatch_batch_id IS NOT NULL`,
          list,
        )
      ).rows
      for (const r of rows) if (r.dispatch_batch_id) batchIds.add(String(r.dispatch_batch_id))
    }
  }

  if (execIds.size > 0 && (await safeCoreTableExists(client, 'pacta', 'fulfillment_lines'))) {
    const list = [...execIds]
    const ph = list.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<QueryResultRow & { dispatch_batch_id: string | null }>(
        `SELECT DISTINCT fl.dispatch_batch_id
         FROM public.executions e
         JOIN pacta.fulfillment_lines fl ON fl.id = e.pacta_fulfillment_line_id
         WHERE e.id IN (${ph}) AND fl.dispatch_batch_id IS NOT NULL`,
        list,
      )
    ).rows
    for (const r of rows) if (r.dispatch_batch_id) batchIds.add(String(r.dispatch_batch_id))
  }

  if (batchIds.size > 0) {
    await acquireFulfillmentFinanceLocks(client, [...batchIds])
  }

  return resolved
}

/**
 * Checks whether a specific execution's month is already locked by:
 * 1) confirmed `ar_ap_statements`, 2) confirmed legacy `settlement_periods`, or
 * 3) declared `verified_profit_declarations`.
 * Hard Constraint #2: Locked months' allocations and profit snapshots MUST NEVER be overwritten!
 */
export async function isExecutionMonthLocked(
  client: Queryable,
  input: {
    executionId: string
    dealId: string | null
    purchaseContractId: string | null
    saleContractId: string | null
    executionDate: string
    currency: string
  },
): Promise<boolean> {
  const month = input.executionDate.slice(0, 7)

  const vpdCols = await safeCoreTableColumns(client, 'public', 'verified_profit_declarations')
  if (vpdCols.has('deal_id') && vpdCols.has('month') && vpdCols.has('currency')) {
    if (input.dealId) {
      const vpd = await client.query(
        `SELECT 1 FROM public.verified_profit_declarations
         WHERE deal_id = $1 AND month = $2::date AND currency = $3
         LIMIT 1`,
        [input.dealId, `${month}-01`, input.currency],
      )
      if (vpd.rowCount) return true
    }
  }

  if (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines')) {
    const stmt = await client.query(
      `SELECT 1
       FROM public.ar_ap_statement_lines sl
       JOIN public.ar_ap_statements s ON s.id = sl.statement_id
       WHERE sl.is_active_head = true
         AND s.status = 'confirmed'
         AND sl.source_type IN ('execution_sale', 'execution_purchase')
         AND sl.source_id = $1
       LIMIT 1`,
      [input.executionId],
    )
    if (stmt.rowCount) return true
  }

  if (await safeCoreTableExists(client, 'public', 'settlement_lines')) {
    const legacyLine = await client.query(
      `SELECT 1
       FROM public.settlement_lines sl
       JOIN public.settlement_revisions sr ON sr.id = sl.revision_id
       JOIN public.settlement_periods sp ON sp.id = sr.period_id
       WHERE sl.execution_id = $1 AND sp.status = 'confirmed'
       LIMIT 1`,
      [input.executionId],
    )
    if (legacyLine.rowCount) return true
  }

  const spCols = await safeCoreTableColumns(client, 'public', 'settlement_periods')
  if (spCols.has('legal_contract_id') && spCols.has('period_start') && spCols.has('period_end') && spCols.has('status')) {
    const contractIds = [input.purchaseContractId, input.saleContractId].filter((id): id is string => Boolean(id))
    if (contractIds.length > 0) {
      const ph = contractIds.map((_, i) => `$${i + 2}`).join(', ')
      const legacyPeriod = await client.query(
        `SELECT 1
         FROM public.settlement_periods
         WHERE status = 'confirmed'
           AND $1::date BETWEEN period_start AND period_end
           AND legal_contract_id IN (${ph})
         LIMIT 1`,
        [input.executionDate, ...contractIds],
      )
      if (legacyPeriod.rowCount) return true
    }
  }

  return false
}

/**
 * 4-Level Financial Lock Inspection for Unified Business Costs (Hard Constraints #1, #3).
 *
 * Level 1: Active AR/AP statement line (canonical identity + legacy freight alias).
 *          UNIQUE EXCEPTION: `options.allowInsideStatementConfirmId === activeStatementId`
 *          strictly inside Richer's `confirmStatement` transaction.
 * Level 2: Active AR/AP invoice allocation or direct/indirect payment allocation.
 * Level 3: Active Pacta invoice submission (`other_cost_item` or `legacy_vehicle_group_id`).
 * Level 4: Closed period check on `options.occurredOn` against confirmed statements,
 *          confirmed legacy settlement periods, and verified profit declarations.
 */
export async function inspectBusinessCostFinanceLock(
  client: Queryable,
  costItemId: string,
  options: {
    allowInsideStatementConfirmId?: string | null
    occurredOn?: string | null
    checkInvoiceSubmissionLock?: boolean
  } = {},
): Promise<BusinessCostFinanceLockResult> {
  const canon = await resolveCanonicalBusinessCostSource(client, 'other_cost_item', costItemId)
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  const itemRow = (
    await client.query<
      QueryResultRow & {
        id: string
        deal_id: string | null
        contract_id: string | null
        currency: string
        own_entity_id?: string | null
        payee_party_id?: string | null
        legacy_freight_order_id?: string | null
        legacy_vehicle_group_id?: string | null
      }
    >(
      `SELECT id, deal_id, contract_id, currency
              ${itemCols.has('own_entity_id') ? ', own_entity_id' : ''}
              ${itemCols.has('payee_party_id') ? ', payee_party_id' : ''}
              ${itemCols.has('legacy_freight_order_id') ? ', legacy_freight_order_id' : ''}
              ${itemCols.has('legacy_vehicle_group_id') ? ', legacy_vehicle_group_id' : ''}
       FROM public.other_cost_items
       WHERE id = $1`,
      [costItemId],
    )
  ).rows[0]

  const matchAliases = (tableAlias: string) => {
    const conds: string[] = []
    const params: unknown[] = []
    for (const a of canon.aliasKeys) {
      params.push(a.sourceType, a.sourceId)
      conds.push(`(${tableAlias}.source_type = $${params.length - 1} AND ${tableAlias}.source_id = $${params.length})`)
    }
    return { clause: conds.join(' OR '), params }
  }

  // Level 1: Active AR/AP statement lines (canonical + aliases)
  if (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines')) {
    const slCols = await safeCoreTableColumns(client, 'public', 'ar_ap_statement_lines')
    const { clause, params } = matchAliases('sl')
    let canonicalClause = clause
    if (slCols.has('canonical_source_key')) {
      params.push(canon.canonicalKey)
      canonicalClause = `${clause} OR sl.canonical_source_key = $${params.length}`
    }
    const stmtRow = (
      await client.query<QueryResultRow & { statement_id: string; code: string; status: string }>(
        `SELECT sl.statement_id, s.code, s.status
         FROM public.ar_ap_statement_lines sl
         JOIN public.ar_ap_statements s ON s.id = sl.statement_id
         WHERE sl.is_active_head = true
           AND s.status <> 'voided'
           AND (${canonicalClause})
         LIMIT 1`,
        params,
      )
    ).rows[0]

    if (stmtRow) {
      const isAllowedConfirmException =
        Boolean(options.allowInsideStatementConfirmId) &&
        stmtRow.statement_id === options.allowInsideStatementConfirmId
      if (!isAllowedConfirmException) {
        return {
          locked: true,
          level: 'statement',
          reason: '该费用已进入财务对账流程，如需变更请联系财务先在 Richer 重开或移除对账明细',
          statementId: stmtRow.statement_id,
          statementCode: stmtRow.code,
        }
      }
    }
  }

  // Level 2: Active AR/AP invoice allocations OR payment allocations (direct AND indirect via statement/invoice)
  if (await safeCoreTableExists(client, 'public', 'ar_ap_invoice_allocations')) {
    const { clause, params } = matchAliases('a')
    const invRow = await client.query(
      `SELECT 1
       FROM public.ar_ap_invoice_allocations a
       JOIN public.ar_ap_invoices i ON i.id = a.invoice_id
       WHERE a.is_active = true
         AND i.status <> 'voided'
         AND (${clause})
       LIMIT 1`,
      params,
    )
    if (invRow.rowCount) {
      return {
        locked: true,
        level: 'invoice_or_payment',
        reason: '该费用已关联财务收票或付款核销记录，已锁定不可修改',
        statementId: null,
        statementCode: null,
      }
    }
  }

  if (await safeCoreTableExists(client, 'public', 'ar_ap_payment_allocations')) {
    const { clause, params } = matchAliases('pa')
    const directPay = await client.query(
      `SELECT 1
       FROM public.ar_ap_payment_allocations pa
       JOIN public.ar_ap_payments p ON p.id = pa.payment_id
       WHERE pa.is_active = true
         AND p.status <> 'voided'
         AND (${clause})
       LIMIT 1`,
      params,
    )
    if (directPay.rowCount) {
      return {
        locked: true,
        level: 'invoice_or_payment',
        reason: '该费用已关联财务收票或付款核销记录，已锁定不可修改',
        statementId: null,
        statementCode: null,
      }
    }

    // Indirect payments via active statement_direct on a statement holding this cost item
    if (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines')) {
      const { clause: slClause, params: slParams } = matchAliases('sl')
      const indirectStmtPay = await client.query(
        `SELECT 1
         FROM public.ar_ap_payment_allocations pa
         JOIN public.ar_ap_payments p ON p.id = pa.payment_id
         JOIN public.ar_ap_statement_lines sl ON sl.statement_id = pa.statement_id AND sl.is_active_head = true
         WHERE pa.is_active = true
           AND p.status <> 'voided'
           AND pa.statement_id IS NOT NULL
           AND (${slClause})
         LIMIT 1`,
        slParams,
      )
      if (indirectStmtPay.rowCount) {
        return {
          locked: true,
          level: 'invoice_or_payment',
          reason: '该费用已关联财务收票或付款核销记录，已锁定不可修改',
          statementId: null,
          statementCode: null,
        }
      }
    }
  }

  // Level 3: Active Pacta invoice submission
  if (
    options.checkInvoiceSubmissionLock !== false &&
    (await safeCoreTableExists(client, 'pacta', 'invoice_submission_links'))
  ) {
    const subLinks = await client.query(
      `SELECT 1
       FROM pacta.invoice_submission_links l
       JOIN pacta.invoice_submissions s ON s.id = l.submission_id
       WHERE s.is_active_submission = true
         AND (
           (l.link_kind = 'other_cost_item' AND l.target_id = $1)
           OR ($2::text IS NOT NULL AND l.link_kind = 'vehicle_group' AND l.target_id = $2::text)
         )
       LIMIT 1`,
      [costItemId, itemRow?.legacy_vehicle_group_id ?? null],
    )
    if (subLinks.rowCount) {
      return {
        locked: true,
        level: 'invoice_submission',
        reason: '该费用存在待核验或已入账的发票投递记录，请先撤回待核验投递单后再操作',
        statementId: null,
        statementCode: null,
      }
    }
  }

  // Level 4: Closed period check on occurredOn
  if (options.occurredOn && itemRow) {
    const dealIds = new Set<string>()
    if (itemRow.deal_id) dealIds.add(itemRow.deal_id)
    const contractIds: string[] = []
    if (itemRow.contract_id) contractIds.push(itemRow.contract_id)
    if (await safeCoreTableExists(client, 'public', 'other_cost_contracts')) {
      const occRows = (
        await client.query<QueryResultRow & { legal_contract_id: string; deal_id: string | null }>(
          `SELECT occ.legal_contract_id, lc.deal_id
           FROM public.other_cost_contracts occ
           LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
           WHERE occ.cost_item_id = $1`,
          [costItemId],
        )
      ).rows
      for (const r of occRows) {
        if (r.legal_contract_id) contractIds.push(String(r.legal_contract_id))
        if (r.deal_id) dealIds.add(String(r.deal_id))
      }
    }
    const closed = await inspectBusinessCostClosedPeriod(client, {
      occurredOn: options.occurredOn,
      currency: itemRow.currency,
      ownEntityId: itemRow.own_entity_id ?? null,
      payeePartyId: itemRow.payee_party_id ?? null,
      dealIds: [...dealIds],
      contractIds,
      excludeStatementId: options.allowInsideStatementConfirmId ?? null,
    })
    if (closed.locked) return closed
  }

  return {
    locked: false,
    level: 'none',
    reason: null,
    statementId: null,
    statementCode: null,
  }
}

/**
 * Checks whether a business cost occurrence date falls inside a closed payable statement period
 * or a verified profit declaration month (used both on create and on edit/reconcile/confirm).
 */
export async function inspectBusinessCostClosedPeriod(
  client: Queryable,
  input: {
    occurredOn: string
    currency: string
    ownEntityId?: string | null
    payeePartyId?: string | null
    dealIds?: ReadonlyArray<string>
    contractIds?: ReadonlyArray<string>
    executionIds?: ReadonlyArray<string>
    excludeStatementId?: string | null
  },
): Promise<BusinessCostFinanceLockResult> {
  const occurredDate = input.occurredOn.slice(0, 10)
  const occurredMonth = occurredDate.slice(0, 7)

  // Resolve effective ownEntityId from contract if omitted
  let effectiveOwnEntityId = input.ownEntityId ?? null
  const dealIds = new Set<string>((input.dealIds ?? []).filter(Boolean))
  const uniqueContractIds = [...new Set((input.contractIds ?? []).filter(Boolean))]
  if (uniqueContractIds.length > 0 && (await safeCoreTableExists(client, 'public', 'legal_contracts'))) {
    const ph = uniqueContractIds.map((_, i) => `$${i + 1}`).join(', ')
    const lcRows = (
      await client.query<QueryResultRow & { deal_id: string | null; own_entity_id: string | null }>(
        `SELECT deal_id, own_entity_id FROM public.legal_contracts WHERE id IN (${ph})`,
        uniqueContractIds,
      )
    ).rows
    for (const r of lcRows) {
      if (r.deal_id) dealIds.add(String(r.deal_id))
      if (!effectiveOwnEntityId && r.own_entity_id) effectiveOwnEntityId = String(r.own_entity_id)
    }
  }

  const uniqueExecIds = [...new Set((input.executionIds ?? []).filter(Boolean))]
  if (uniqueExecIds.length > 0 && (await safeCoreTableExists(client, 'public', 'executions'))) {
    const ph = uniqueExecIds.map((_, i) => `$${i + 1}`).join(', ')
    const exRows = (
      await client.query<QueryResultRow & { deal_id: string | null }>(
        `SELECT deal_id FROM public.executions WHERE id IN (${ph}) AND deal_id IS NOT NULL`,
        uniqueExecIds,
      )
    ).rows
    for (const r of exRows) {
      if (r.deal_id) dealIds.add(String(r.deal_id))
    }
  }

  // 1. Confirmed AR/AP payable statement period lock
  if (
    effectiveOwnEntityId &&
    input.payeePartyId &&
    (await safeCoreTableExists(client, 'public', 'ar_ap_statements'))
  ) {
    const params: unknown[] = [effectiveOwnEntityId, input.payeePartyId, input.currency, occurredDate]
    let excludeClause = ''
    if (input.excludeStatementId) {
      params.push(input.excludeStatementId)
      excludeClause = `AND id <> $5`
    }
    const closedStmt = await client.query(
      `SELECT 1 FROM public.ar_ap_statements
       WHERE direction = 'payable'
         AND own_entity_id = $1
         AND party_id = $2
         AND currency = $3
         AND status = 'confirmed'
         AND $4::date BETWEEN period_start AND period_end
         ${excludeClause}
       LIMIT 1`,
      params,
    )
    if (closedStmt.rowCount) {
      return {
        locked: true,
        level: 'closed_period',
        reason: '所选发生日期所属期间已完成财务关账或利润核实锁定，禁止倒填或篡改历史账期',
        statementId: null,
        statementCode: null,
      }
    }
  }

  // 2. Verified profit declarations lock for linked deals on occurredMonth
  const vpdCols = await safeCoreTableColumns(client, 'public', 'verified_profit_declarations')
  if (dealIds.size > 0 && vpdCols.has('deal_id') && vpdCols.has('month') && vpdCols.has('currency')) {
    const list = [...dealIds]
    const ph = list.map((_, i) => `$${i + 3}`).join(', ')
    const vpd = await client.query(
      `SELECT 1 FROM public.verified_profit_declarations
       WHERE month = $1::date AND currency = $2 AND deal_id IN (${ph})
       LIMIT 1`,
      [`${occurredMonth}-01`, input.currency, ...list],
    )
    if (vpd.rowCount) {
      return {
        locked: true,
        level: 'closed_period',
        reason: '所选发生日期所属期间已完成财务关账或利润核实锁定，禁止倒填或篡改历史账期',
        statementId: null,
        statementCode: null,
      }
    }
  }

  return {
    locked: false,
    level: 'none',
    reason: null,
    statementId: null,
    statementCode: null,
  }
}

/**
 * Records delta rows into `public.other_cost_allocation_ledger` comparing current ledger cumulative
 * per target against target allocations.
 * Hard Constraint #2: Never overwrites historical months; appends exact deltas in `effectiveMonth`!
 */
export async function recordBusinessCostAllocationLedgerDiffs(
  client: Queryable,
  input: {
    costItemId: string
    currency: BusinessCostCurrency
    effectiveMonth: string
    entryKind: AllocationLedgerEntryKind
    idempotencyKey: string
    sourceEntryId?: string | null
    sourceStatementId?: string | null
    sourceStatementRevision?: number | null
    nextTargets: ReadonlyArray<{
      targetKey: string
      dispatchBatchId: string | null
      fulfillmentLineId: string | null
      executionId: string | null
      dealId: string | null
      targetFen: bigint
    }>
  },
): Promise<Array<{ targetKey: string; deltaFen: bigint }>> {
  if (!(await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger'))) return []

  // Compute current cumulative allocated fen per targetKey across all historical ledger rows for this cost item
  const existingRows = (
    await client.query<
      QueryResultRow & {
        target_key: string
        dispatch_batch_id: string | null
        fulfillment_line_id: string | null
        execution_id: string | null
        deal_id: string | null
        currency: string
        delta_amount: string
      }
    >(
      `SELECT target_key, dispatch_batch_id, fulfillment_line_id, execution_id, deal_id, currency, delta_amount
       FROM public.other_cost_allocation_ledger
       WHERE cost_item_id = $1`,
      [input.costItemId],
    )
  ).rows

  for (const r of existingRows) {
    if (String(r.currency) !== input.currency) {
      throw new Error(
        `业务费用分摊账本币种不可变：已有账本币种 ${r.currency} 与本次写入币种 ${input.currency} 冲突，请冲销后按新币种重新建单`,
      )
    }
  }

  const currentByKey = new Map<
    string,
    {
      fen: bigint
      dispatchBatchId: string | null
      fulfillmentLineId: string | null
      executionId: string | null
      dealId: string | null
    }
  >()
  for (const r of existingRows) {
    const key = String(r.target_key)
    const cur = currentByKey.get(key)
    const delta = parseMoneyToFen(r.delta_amount)
    if (cur) {
      cur.fen += delta
      if (!cur.executionId && r.execution_id) cur.executionId = r.execution_id
      if (!cur.dealId && r.deal_id) cur.dealId = r.deal_id
    } else {
      currentByKey.set(key, {
        fen: delta,
        dispatchBatchId: r.dispatch_batch_id ?? null,
        fulfillmentLineId: r.fulfillment_line_id ?? null,
        executionId: r.execution_id ?? null,
        dealId: r.deal_id ?? null,
      })
    }
  }

  const nextByKey = new Map(input.nextTargets.map((t) => [t.targetKey, t]))
  const allKeys = [...new Set([...currentByKey.keys(), ...nextByKey.keys()])].sort()
  const recorded: Array<{ targetKey: string; deltaFen: bigint }> = []

  for (const key of allKeys) {
    const prev = currentByKey.get(key)
    const next = nextByKey.get(key)
    const prevFen = prev?.fen ?? 0n
    const nextFen = next?.targetFen ?? 0n
    const deltaFen = nextFen - prevFen
    if (deltaFen === 0n && input.entryKind !== 'initial' && input.entryKind !== 'migration') continue
    if (deltaFen === 0n && prev !== undefined) continue

    await client.query(
      `INSERT INTO public.other_cost_allocation_ledger (
         id, cost_item_id, target_key, dispatch_batch_id, fulfillment_line_id,
         execution_id, deal_id, currency, effective_month, delta_amount,
         entry_kind, source_entry_id, source_statement_id, source_statement_revision, idempotency_key
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (cost_item_id, idempotency_key, target_key, effective_month) DO NOTHING`,
      [
        randomUUID(),
        input.costItemId,
        key,
        next?.dispatchBatchId ?? prev?.dispatchBatchId ?? null,
        next?.fulfillmentLineId ?? prev?.fulfillmentLineId ?? null,
        next?.executionId ?? prev?.executionId ?? null,
        next?.dealId ?? prev?.dealId ?? null,
        input.currency,
        input.effectiveMonth,
        formatFenToMoney(deltaFen),
        input.entryKind,
        input.sourceEntryId ?? null,
        input.sourceStatementId ?? null,
        input.sourceStatementRevision ?? null,
        input.idempotencyKey,
      ],
    )
    recorded.push({ targetKey: key, deltaFen })
  }

  return recorded
}

/**
 * Computes same-currency company-borne order-allocated freight & non-freight direct costs
 * for a single execution from the unified `other_cost_items` + `other_cost_order_allocations`
 * model (plus any unmigrated legacy `freight_orders` for backward compatibility).
 * Strictly enforces currency isolation: foreign-currency costs NEVER enter same-currency snapshot!
 */
export async function computeSameCurrencyOrderCostsForExecution(
  client: Queryable,
  execution: {
    id: string
    pactaFulfillmentLineId: string | null
    quantity: string
    currency: string
    executionMonth?: string | null
  },
): Promise<{
  sameCurrencyFreightFen: bigint
  sameCurrencyOtherDirectFen: bigint
  foreignCurrencyCosts: Array<{ costItemId: string; costType: BusinessCostType; currency: string; amount: string }>
}> {
  let sameCurrencyFreightFen = 0n
  let sameCurrencyOtherDirectFen = 0n
  const foreignCurrencyCosts: Array<{ costItemId: string; costType: BusinessCostType; currency: string; amount: string }> = []

  const hasOrderAllocs = await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')
  const hasAllocLedger = await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger')
  const ociCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  const migratedFreightIds = new Set<string>()
  const ledgerCoveredCostIds = new Set<string>()

  // If a fulfillment_line split into multiple executions, deterministically split the line allocation by execution.quantity
  let siblingExecWeights: Array<{ key: string; weight: bigint }> | null = null
  const loadSiblingWeights = async () => {
    if (siblingExecWeights !== null || !execution.pactaFulfillmentLineId) return siblingExecWeights
    const execCols = await safeCoreTableColumns(client, 'public', 'executions')
    const sibRows = (
      await client.query<QueryResultRow & { id: string; quantity: string }>(
        `SELECT id, quantity
         FROM public.executions
         WHERE pacta_fulfillment_line_id = $1
           ${execCols.has('deleted_at') ? 'AND deleted_at IS NULL' : ''}
         ORDER BY id ASC`,
        [execution.pactaFulfillmentLineId],
      )
    ).rows
    siblingExecWeights =
      sibRows.length > 1
        ? sibRows.map((s) => ({
            key: String(s.id),
            weight: parseWeightToTenThousandths(s.quantity),
          }))
        : []
    return siblingExecWeights
  }

  // Hard Constraint #2: When executionMonth is given and ledger rows exist, sum ONLY ledger deltas
  // with `effective_month <= executionMonth` so later-month adjustments NEVER leak back into an earlier
  // month's profit_snapshot (they are attributed strictly to their own effective_month in reporting!).
  if (execution.executionMonth && hasAllocLedger && ociCols.has('borne_by') && ociCols.has('allocation_scope')) {
    const conds: string[] = ['l.execution_id = $1']
    const params: unknown[] = [execution.id]
    if (execution.pactaFulfillmentLineId) {
      params.push(execution.pactaFulfillmentLineId)
      conds.push(`l.fulfillment_line_id = $${params.length}`)
    }
    const ledgerRows = (
      await client.query<
        QueryResultRow & {
          cost_item_id: string
          fulfillment_line_id: string | null
          execution_id: string | null
          effective_month: string
          delta_amount: string
          cost_type: BusinessCostType
          currency: string
          legacy_freight_order_id: string | null
        }
      >(
        `SELECT l.cost_item_id, l.fulfillment_line_id, l.execution_id, l.effective_month, l.delta_amount,
                oci.cost_type, oci.currency, oci.legacy_freight_order_id
         FROM public.other_cost_allocation_ledger l
         JOIN public.other_cost_items oci ON oci.id = l.cost_item_id
         WHERE oci.borne_by = 'company'
           AND oci.allocation_scope = 'order_allocated'
           AND (${conds.join(' OR ')})`,
        params,
      )
    ).rows

    if (ledgerRows.length > 0) {
      const weights = await loadSiblingWeights()
      const sumByCost = new Map<
        string,
        { fen: bigint; costType: BusinessCostType; currency: string }
      >()
      for (const lr of ledgerRows) {
        ledgerCoveredCostIds.add(String(lr.cost_item_id))
        if (lr.legacy_freight_order_id) migratedFreightIds.add(String(lr.legacy_freight_order_id))
        if (String(lr.effective_month) > execution.executionMonth) continue
        let deltaFen = parseMoneyToFen(lr.delta_amount)
        if (lr.fulfillment_line_id && !lr.execution_id && weights && weights.length > 1) {
          const splitMap = allocateFenByWeights(deltaFen, weights)
          deltaFen = splitMap.get(execution.id) ?? 0n
        }
        const cur = sumByCost.get(String(lr.cost_item_id))
        if (cur) {
          cur.fen += deltaFen
        } else {
          sumByCost.set(String(lr.cost_item_id), {
            fen: deltaFen,
            costType: lr.cost_type,
            currency: String(lr.currency),
          })
        }
      }
      for (const [costItemId, info] of sumByCost.entries()) {
        if (info.fen === 0n) continue
        if (info.currency === execution.currency) {
          if (info.costType === 'freight') sameCurrencyFreightFen += info.fen
          else sameCurrencyOtherDirectFen += info.fen
        } else {
          foreignCurrencyCosts.push({
            costItemId,
            costType: info.costType,
            currency: info.currency,
            amount: formatFenToMoney(info.fen),
          })
        }
      }
    }
  }

  if (hasOrderAllocs && ociCols.has('borne_by') && ociCols.has('allocation_scope')) {
    const conds: string[] = ['a.legacy_execution_id = $1']
    const params: unknown[] = [execution.id]
    if (execution.pactaFulfillmentLineId) {
      params.push(execution.pactaFulfillmentLineId)
      conds.push(`a.fulfillment_line_id = $${params.length}`)
    }
    const allocRows = (
      await client.query<
        QueryResultRow & {
          id: string
          cost_item_id: string
          fulfillment_line_id: string | null
          legacy_execution_id: string | null
          allocated_amount: string
          cost_type: BusinessCostType
          currency: string
          borne_by: string
          legacy_freight_order_id: string | null
        }
      >(
        `SELECT a.id, a.cost_item_id, a.fulfillment_line_id, a.legacy_execution_id, a.allocated_amount,
                oci.cost_type, oci.currency, oci.borne_by, oci.legacy_freight_order_id
         FROM public.other_cost_order_allocations a
         JOIN public.other_cost_items oci ON oci.id = a.cost_item_id
         WHERE oci.deleted_at IS NULL
           AND oci.borne_by = 'company'
           AND oci.allocation_scope = 'order_allocated'
           AND (${conds.join(' OR ')})`,
        params,
      )
    ).rows

    const weights =
      allocRows.some((r) => !ledgerCoveredCostIds.has(String(r.cost_item_id)) && r.fulfillment_line_id === execution.pactaFulfillmentLineId)
        ? await loadSiblingWeights()
        : null

    for (const r of allocRows) {
      if (r.legacy_freight_order_id) migratedFreightIds.add(String(r.legacy_freight_order_id))
      if (ledgerCoveredCostIds.has(String(r.cost_item_id))) continue
      let shareFen = parseMoneyToFen(r.allocated_amount)
      if (r.fulfillment_line_id && weights && weights.length > 1) {
        const splitMap = allocateFenByWeights(shareFen, weights)
        shareFen = splitMap.get(execution.id) ?? 0n
      }
      if (shareFen === 0n) continue

      if (r.currency === execution.currency) {
        if (r.cost_type === 'freight') sameCurrencyFreightFen += shareFen
        else sameCurrencyOtherDirectFen += shareFen
      } else {
        foreignCurrencyCosts.push({
          costItemId: String(r.cost_item_id),
          costType: r.cost_type,
          currency: String(r.currency),
          amount: formatFenToMoney(shareFen),
        })
      }
    }
  }

  // Backward-compatible fallback for unmigrated legacy freight_orders ONLY (strictly excludes already-migrated IDs!)
  if (await safeCoreTableExists(client, 'public', 'freight_allocations')) {
    const foCols = await safeCoreTableColumns(client, 'public', 'freight_orders')
    const legacyRows = (
      await client.query<
        QueryResultRow & {
          freight_order_id: string
          amount: string
          currency: string
        }
      >(
        `SELECT fa.freight_order_id, fa.amount, fo.currency
         FROM public.freight_allocations fa
         JOIN public.freight_orders fo ON fo.id = fa.freight_order_id
         WHERE fa.execution_id = $1
           AND fo.borne_by = 'company'
           ${foCols.has('deleted_at') ? 'AND fo.deleted_at IS NULL' : ''}`,
        [execution.id],
      )
    ).rows

    // Also check if any freight_order was migrated even if it had no order_allocations matched above
    const migratedLookup = new Set<string>(migratedFreightIds)
    if (legacyRows.length > 0 && ociCols.has('legacy_freight_order_id')) {
      const fIds = [...new Set(legacyRows.map((r) => String(r.freight_order_id)))]
      const ph = fIds.map((_, i) => `$${i + 1}`).join(', ')
      const mRows = (
        await client.query<QueryResultRow & { legacy_freight_order_id: string }>(
          `SELECT legacy_freight_order_id FROM public.other_cost_items WHERE legacy_freight_order_id IN (${ph})`,
          fIds,
        )
      ).rows
      for (const m of mRows) migratedLookup.add(String(m.legacy_freight_order_id))
    }

    for (const lr of legacyRows) {
      if (migratedLookup.has(String(lr.freight_order_id))) continue
      const shareFen = parseMoneyToFen(lr.amount)
      if (shareFen === 0n) continue
      if (lr.currency === execution.currency) {
        sameCurrencyFreightFen += shareFen
      } else {
        foreignCurrencyCosts.push({
          costItemId: String(lr.freight_order_id),
          costType: 'freight',
          currency: String(lr.currency),
          amount: formatFenToMoney(shareFen),
        })
      }
    }
  }

  return { sameCurrencyFreightFen, sameCurrencyOtherDirectFen, foreignCurrencyCosts }
}

/**
 * Refreshes `public.profit_snapshots` for all unlocked executions affected by a business cost item.
 * Fixes Production Hazard #2 (Pacta saving freight/cost missing snapshot refresh) AND Hard Constraint #2
 * (NEVER overwrites snapshots for executions whose month is locked by settlement / verified profit!).
 */
export async function refreshUnsealedSnapshotsForExecutions(
  client: Queryable,
  executionIds: ReadonlyArray<string>,
  options: { preserveExistingDirectBase?: boolean } = {},
): Promise<{ refreshedExecutionIds: string[]; skippedLockedExecutionIds: string[] }> {
  const uniqueIds = [...new Set(executionIds.filter(Boolean))]
  if (uniqueIds.length === 0) return { refreshedExecutionIds: [], skippedLockedExecutionIds: [] }
  if (
    !(await safeCoreTableExists(client, 'public', 'executions')) ||
    !(await safeCoreTableExists(client, 'public', 'profit_snapshots'))
  ) {
    return { refreshedExecutionIds: [], skippedLockedExecutionIds: [] }
  }

  const execCols = await safeCoreTableColumns(client, 'public', 'executions')
  const ph = uniqueIds.map((_, i) => `$${i + 1}`).join(', ')
  const execRows = (
    await client.query<
      QueryResultRow & {
        id: string
        deal_id: string | null
        purchase_contract_id: string | null
        sale_contract_id: string | null
        pacta_fulfillment_line_id: string | null
        pacta_sync_key: string | null
        execution_date: Date | string
        quantity: string
        currency: string
      }
    >(
      `SELECT e.id, e.deal_id, e.purchase_contract_id, e.sale_contract_id,
              ${execCols.has('pacta_fulfillment_line_id') ? 'e.pacta_fulfillment_line_id' : 'NULL AS pacta_fulfillment_line_id'},
              ${execCols.has('pacta_sync_key') ? 'e.pacta_sync_key' : 'NULL AS pacta_sync_key'},
              e.execution_date, e.quantity,
              COALESCE(sc.currency, pc.currency, td.currency, 'CNY') AS currency
       FROM public.executions e
       LEFT JOIN public.legal_contracts sc ON sc.id = e.sale_contract_id
       LEFT JOIN public.legal_contracts pc ON pc.id = e.purchase_contract_id
       LEFT JOIN public.trade_deals td ON td.id = e.deal_id
       WHERE e.id IN (${ph})
         ${execCols.has('deleted_at') ? 'AND e.deleted_at IS NULL' : ''}`,
      uniqueIds,
    )
  ).rows

  const refreshedExecutionIds: string[] = []
  const skippedLockedExecutionIds: string[] = []

  for (const e of execRows) {
    const execDateStr =
      e.execution_date instanceof Date ? e.execution_date.toISOString().slice(0, 10) : String(e.execution_date).slice(0, 10)
    const locked = await isExecutionMonthLocked(client, {
      executionId: e.id,
      dealId: e.deal_id ?? null,
      purchaseContractId: e.purchase_contract_id ?? null,
      saleContractId: e.sale_contract_id ?? null,
      executionDate: execDateStr,
      currency: String(e.currency),
    })
    if (locked) {
      skippedLockedExecutionIds.push(e.id)
      continue
    }

    const latestSnap = (
      await client.query<
        QueryResultRow & {
          revision: number
          policy_version: string
          terms_version: number | null
          tax_basis: string
          quantity: string
          revenue_amount: string
          purchase_cost_amount: string
          freight_cost_amount: string
          allocated_direct_cost_amount: string
        }
      >(
        `SELECT revision, policy_version, terms_version, tax_basis, quantity,
                revenue_amount, purchase_cost_amount, freight_cost_amount, allocated_direct_cost_amount
         FROM public.profit_snapshots
         WHERE execution_id = $1
         ORDER BY revision DESC
         LIMIT 1`,
        [e.id],
      )
    ).rows[0]
    if (!latestSnap) continue

    const costs = await computeSameCurrencyOrderCostsForExecution(client, {
      id: e.id,
      pactaFulfillmentLineId: e.pacta_fulfillment_line_id ?? null,
      quantity: String(e.quantity),
      currency: String(e.currency),
      executionMonth: execDateStr.slice(0, 7),
    })

    const revFen = parseMoneyToFen(latestSnap.revenue_amount)
    const purFen = parseMoneyToFen(latestSnap.purchase_cost_amount)
    const nextFreightFen = costs.sameCurrencyFreightFen
    // For Pacta-synced executions (no contract direct_costs), direct cost = same-currency non-freight order costs.
    // For legacy executions with contract direct_costs, preserve base direct cost when requested.
    const nextDirectFen =
      e.pacta_sync_key || !options.preserveExistingDirectBase
        ? costs.sameCurrencyOtherDirectFen
        : parseMoneyToFen(latestSnap.allocated_direct_cost_amount)

    const prevFreightFen = parseMoneyToFen(latestSnap.freight_cost_amount)
    const prevDirectFen = parseMoneyToFen(latestSnap.allocated_direct_cost_amount)
    if (nextFreightFen === prevFreightFen && nextDirectFen === prevDirectFen) {
      continue
    }

    const nextMarginFen = revFen - purFen - nextFreightFen - nextDirectFen
    const marginRateStr =
      revFen === 0n
        ? '0.00'
        : ((Number(nextMarginFen) / Number(revFen)) * 100).toFixed(2)
    const nextRev = Number(latestSnap.revision) + 1
    const inputHash = createHash('sha256')
      .update(
        JSON.stringify({
          executionId: e.id,
          revision: nextRev,
          revenueAmount: formatFenToMoney(revFen),
          purchaseCostAmount: formatFenToMoney(purFen),
          freightCostAmount: formatFenToMoney(nextFreightFen),
          allocatedDirectCostAmount: formatFenToMoney(nextDirectFen),
        }),
      )
      .digest('hex')

    await client.query(
      `INSERT INTO public.profit_snapshots (
         id, execution_id, revision, policy_version, terms_version, tax_basis, quantity,
         revenue_amount, purchase_cost_amount, freight_cost_amount, allocated_direct_cost_amount,
         contribution_margin_amount, contribution_margin_rate, input_hash
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        randomUUID(),
        e.id,
        nextRev,
        latestSnap.policy_version || 'richer-contribution-v1',
        latestSnap.terms_version ?? null,
        latestSnap.tax_basis,
        latestSnap.quantity,
        formatFenToMoney(revFen),
        formatFenToMoney(purFen),
        formatFenToMoney(nextFreightFen),
        formatFenToMoney(nextDirectFen),
        formatFenToMoney(nextMarginFen),
        marginRateStr,
        inputHash,
      ],
    )
    refreshedExecutionIds.push(e.id)
  }

  return { refreshedExecutionIds, skippedLockedExecutionIds }
}

/**
 * Finds all Richer execution IDs linked to a given business cost item (via fulfillment_lines or legacy_execution_id).
 */
export async function findExecutionIdsForBusinessCost(
  client: Queryable,
  costItemId: string,
): Promise<string[]> {
  if (!(await safeCoreTableExists(client, 'public', 'other_cost_order_allocations'))) return []
  const allocs = (
    await client.query<QueryResultRow & { fulfillment_line_id: string | null; legacy_execution_id: string | null }>(
      `SELECT fulfillment_line_id, legacy_execution_id
       FROM public.other_cost_order_allocations
       WHERE cost_item_id = $1`,
      [costItemId],
    )
  ).rows

  const ids = new Set<string>()
  const lineIds: string[] = []
  for (const a of allocs) {
    if (a.legacy_execution_id) ids.add(String(a.legacy_execution_id))
    if (a.fulfillment_line_id) lineIds.push(String(a.fulfillment_line_id))
  }

  if (lineIds.length > 0 && (await safeCoreTableExists(client, 'public', 'executions'))) {
    const execCols = await safeCoreTableColumns(client, 'public', 'executions')
    if (execCols.has('pacta_fulfillment_line_id')) {
      const ph = lineIds.map((_, i) => `$${i + 1}`).join(', ')
      const rows = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.executions
           WHERE pacta_fulfillment_line_id IN (${ph})
             ${execCols.has('deleted_at') ? 'AND deleted_at IS NULL' : ''}`,
          lineIds,
        )
      ).rows
      for (const r of rows) ids.add(String(r.id))
    }
  }
  return [...ids]
}
