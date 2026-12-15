import {
  extractFolioProductSpecification,
  folioEntityName,
  folioEntityShortName,
  folioLocationName,
  folioProductName,
} from './folioFields.js'
import {
  extractProductPackageUnitFromFields,
  extractProductUnitWeightKgFromFields,
} from './contracts.js'
import type { Queryable } from './sequences.js'
import { listFolioContractSupplyLinks } from './supplyLinks.js'
import { safeCoreTableColumns } from './businessCosts.js'
import { isMissingRelationOrSchemaError, resolveFulfillmentLinePairing } from './allocationPairing.js'

export type AllocationMatrixPerspective = 'purchase' | 'sales'
export type StockMode = 'port_warehouse' | 'direct_ship'
export type StockBaselineStatus = 'ok' | 'missing' | 'stale' | 'direct_ship'

export interface StokaLiveStockFact {
  folioWarehouseId: string
  folioProductId: string
  warehouseName: string | null
  /** Live available quantity in tons after replaying post-balance arrivals and net outbound through asOfDate. */
  onHandQtyTon: number | null
  balanceDate: string | null
  baselineStatus: 'ok' | 'missing' | 'stale'
  missingReason: string | null
  /** Optional replay breakdown for transparency (physical count + arrivals - net outbound). */
  baselineQtyTon?: number | null
  arrivalsAfterBalanceTon?: number | null
  netOutboundAfterBalanceTon?: number | null
  asOfDate?: string | null
}

/**
 * Strictly price-free allocation matrix child row (for both Pacta & Richer).
 * NEVER contains unitPrice / cost / profit / margin / revenue / taxRate.
 */
export interface PriceFreeAllocationChildRow {
  rowKey: string
  rowType: 'contract_link' | 'warehouse_pool' | 'stockpile_exposure' | 'unmatched_gap'
  counterpartContractId: string | null
  counterpartContractCode: string | null
  counterpartContractTitle: string | null
  counterpartPartyName: string | null
  counterpartTierLabel: string | null
  costSourceMode: 'contract_tier' | 'warehouse_pool_mwac' | null
  supplyMode: 'direct_ship' | 'port_warehouse' | null
  warehouseFolioId: string | null
  warehouseName: string | null
  productId: string
  productName: string
  unit: string
  /** Delivered / dispatched quantity (already picked up or received). */
  deliveredQty: number
  /** Reserved pending quantity (after subtracting already delivered under the same link); null when plannedQuantity is unknown. */
  reservedPendingQty: number | null
  /** Combined matched quantity = deliveredQty + reservedPendingQty; null when reservedPendingQty is unknown. */
  matchedTotalQty: number | null
  /** Reference share of parent contract agreed qty (0..100) when parent has agreed qty. */
  sharePercent: number | null
  /** Explicit FX rate hint (rate only, never price/amount) when declared on supply link. */
  explicitFxRate: number | null
  /** Reference IDs for Richer financial enrichment (never exposes financial values here). */
  supplyLinkId: string | null
  purchaseFolioContractId: string | null
  saleFolioContractId: string | null
  purchaseFolioContractProductId: string | null
  saleFolioContractProductId: string | null
}

/**
 * Strictly price-free allocation matrix primary row.
 */
export interface PriceFreeAllocationMatrixRow {
  rowKey: string
  contractId: string
  contractCode: string
  contractTitle: string
  contractKind: 'purchase' | 'sale'
  documentNature: string
  parentContractId: string | null
  counterpartyName: string
  customerGroupId: string | null
  productId: string
  productName: string
  productSpec: string
  unit: string
  unitWeightKg: number | null
  /** Agreed quantity on this contract+product (null = open-ended framework / unlimited). */
  agreedQty: number | null
  /** Metric 1: Purchase used qty (direct_fulfillment only, excludes inventory_cost_trace). */
  purchaseUsedQty: number
  purchasePickedUpQty: number
  purchasePendingPickupQty: number
  /** Metric 2: Sales allocated qty (delivered + net reserved pending); null if any supply link has unknown plannedQuantity. */
  salesAllocatedQty: number | null
  salesDeliveredQty: number
  salesReservedPendingQty: number | null
  /** Metric 3: Unallocated remaining balance (null if open-ended; negative preserved for overflow alert). */
  unallocatedBalanceQty: number | null
  isOverAllocated: boolean
  /** Metric 4: Live available stock from Stoka (strictly null if direct_ship or missing/stale baseline). */
  stockMode: StockMode
  warehouseFolioId: string | null
  warehouseName: string | null
  availableStockQtyTon: number | null
  stockBalanceDate: string | null
  stockBaselineStatus: StockBaselineStatus
  stockBaselineNote: string | null
  /** Ratio of matched qty to agreed qty (0..1), null when agreedQty is null or 0. */
  matchedCoverageRatio: number | null
  children: PriceFreeAllocationChildRow[]
}

export interface PriceFreeAllocationMatrixSummary {
  perspective: AllocationMatrixPerspective
  contractProductRowCount: number
  totalAgreedQty: number | null
  openEndedRowCount: number
  totalPurchaseUsedQty: number
  totalSalesAllocatedQty: number | null
  totalUnallocatedBalanceQty: number | null
  overAllocatedRowCount: number
  /** Strictly deduplicated by (folioWarehouseId, folioProductId) to prevent multi-contract double-counting. */
  deduplicatedAvailableStockTon: number | null
  deduplicatedWarehouseProductPairs: number
  stockMissingBaselinePairs: number
  stockStaleBaselinePairs: number
  asOfDate: string
}

export interface PriceFreeAllocationMatrixResult {
  perspective: AllocationMatrixPerspective
  summary: PriceFreeAllocationMatrixSummary
  rows: PriceFreeAllocationMatrixRow[]
}

export interface StockpileFifoSourceOption {
  contractId: string
  contractCode: string
  contractTitle: string
  counterpartyName: string
  signedDate: string | null
  effectiveDate: string | null
  productId: string
  warehouseFolioId: string | null
  stockpileInboundQty: number
  stockpileTracedOutQty: number
  remainingStockpileQty: number
  unit: string
}

function shanghaiTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function daysBetweenIso(earlier: string, later: string): number {
  const a = Date.parse(`${earlier.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${later.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN
  return Math.round((b - a) / 86_400_000)
}

function round3(value: number): number {
  return Number(value.toFixed(3))
}

function parseNum(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function isoDateOnly(val: unknown): string | null {
  if (!val) return null
  if (val instanceof Date) {
    if (!Number.isFinite(val.getTime())) return null
    const y = val.getFullYear()
    const m = String(val.getMonth() + 1).padStart(2, '0')
    const d = String(val.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const s = String(val).trim()
  return s.length >= 10 ? s.slice(0, 10) : null
}

function resolveTonFromQtyAndWeight(
  qtyTon: string | number | null | undefined,
  boxQty: string | number | null | undefined,
  unitWeightKg: string | number | null | undefined,
): number | null {
  if (qtyTon !== null && qtyTon !== undefined && qtyTon !== '') {
    const t = Number(qtyTon)
    if (Number.isFinite(t)) return t
  }
  if (boxQty !== null && boxQty !== undefined && boxQty !== '') {
    const b = Number(boxQty)
    if (Number.isFinite(b) && b === 0) return 0
    if (Number.isFinite(b) && unitWeightKg !== null && unitWeightKg !== undefined && unitWeightKg !== '') {
      const w = Number(unitWeightKg)
      if (Number.isFinite(w) && w > 0) return (b * w) / 1000
    }
  }
  return null
}

/**
 * Read-only cross-schema query against Stoka's physical inventory baseline (`stoka.inventories`),
 * replaying post-balance-date arrivals (`stoka.shipment_schedule_lines` & actual Pacta stockpile inbound)
 * and post-balance-date net outbound (`pacta.fulfillment_lines` port-warehouse dispatches & legacy `stoka.actual_pickups`)
 * per `(folioWarehouseId, folioProductId)` through `asOfDate` (default Shanghai today).
 * Strictly zero price / financial fields read or written.
 * Never fabricates 0 when baseline is missing, future-dated, older than 366 days, or post-balance movement lacks ton conversion.
 */
export async function loadStokaLiveStockMap(
  client: Queryable,
  asOfDate?: string | null,
): Promise<Map<string, StokaLiveStockFact>> {
  const result = new Map<string, StokaLiveStockFact>()
  const today = (asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : shanghaiTodayIso())

  let rows: Array<{
    folio_warehouse_id: string
    folio_product_id: string
    warehouse_name: string | null
    on_hand_qty_ton: string | number | null
    balance_date: string | Date | null
  }> = []

  try {
    const queryRes = await client.query<{
      folio_warehouse_id: string
      folio_product_id: string
      warehouse_name: string | null
      on_hand_qty_ton: string | number | null
      balance_date: string | Date | null
    }>(
      `SELECT
         wb.folio_record_id AS folio_warehouse_id,
         pb.folio_record_id AS folio_product_id,
         w.warehouse_name AS warehouse_name,
         inv.on_hand_qty_ton AS on_hand_qty_ton,
         inv.balance_date AS balance_date
       FROM stoka.inventories inv
       JOIN stoka.shipment_schedule_snapshots snap
         ON snap.id = inv.source_snapshot_id
        AND snap.is_current = true
        AND snap.source_document->>'kind' IN ('web_matrix', 'feishu_sheets')
       JOIN stoka.folio_source_bindings wb
         ON wb.source_table = 'warehouses'
        AND wb.source_id = inv.warehouse_id
        AND wb.status = 'active'
       JOIN stoka.folio_source_bindings pb
         ON pb.source_table = 'products'
        AND pb.source_id = inv.product_id
        AND pb.status = 'active'
       LEFT JOIN stoka.warehouses w ON w.id = inv.warehouse_id
       WHERE inv.status = 'normal'
         AND inv.update_source IN ('web_matrix', 'feishu_sheets', 'web_matrix_absent', 'feishu_sheets_absent')`,
    )
    rows = queryRes.rows
  } catch (err) {
    if (!isMissingRelationOrSchemaError(err)) throw err
    // Stoka schema absent (e.g. isolated unit test DB) -> return empty map; callers render '库存待确认' (null), never 0.
    return result
  }

  for (const row of rows) {
    const key = `${row.folio_warehouse_id}::${row.folio_product_id}`
    const balDate = isoDateOnly(row.balance_date)
    const rawQty = row.on_hand_qty_ton !== null && row.on_hand_qty_ton !== undefined ? Number(row.on_hand_qty_ton) : null
    if (!balDate || rawQty === null || !Number.isFinite(rawQty)) {
      result.set(key, {
        folioWarehouseId: row.folio_warehouse_id,
        folioProductId: row.folio_product_id,
        warehouseName: row.warehouse_name ?? null,
        onHandQtyTon: null,
        balanceDate: balDate,
        baselineStatus: 'missing',
        missingReason: '缺少有效盘点基线日期或数量',
        baselineQtyTon: null,
        arrivalsAfterBalanceTon: null,
        netOutboundAfterBalanceTon: null,
        asOfDate: today,
      })
      continue
    }
    const ageDays = daysBetweenIso(balDate, today)
    if (!Number.isFinite(ageDays) || ageDays < 0 || ageDays > 366) {
      result.set(key, {
        folioWarehouseId: row.folio_warehouse_id,
        folioProductId: row.folio_product_id,
        warehouseName: row.warehouse_name ?? null,
        onHandQtyTon: null,
        balanceDate: balDate,
        baselineStatus: 'stale',
        missingReason: ageDays < 0 ? `盘点日期晚于统计日（${balDate} > ${today}）` : `盘点基线已超 366 天（${balDate}）`,
        baselineQtyTon: null,
        arrivalsAfterBalanceTon: null,
        netOutboundAfterBalanceTon: null,
        asOfDate: today,
      })
      continue
    }
    const existing = result.get(key)
    const nextQty = existing && existing.onHandQtyTon !== null ? round3(existing.onHandQtyTon + rawQty) : round3(rawQty)
    const effectiveBalDate = existing?.balanceDate && existing.balanceDate > balDate ? existing.balanceDate : balDate
    result.set(key, {
      folioWarehouseId: row.folio_warehouse_id,
      folioProductId: row.folio_product_id,
      warehouseName: row.warehouse_name ?? existing?.warehouseName ?? null,
      onHandQtyTon: nextQty,
      balanceDate: effectiveBalDate,
      baselineStatus: 'ok',
      missingReason: null,
      baselineQtyTon: nextQty,
      arrivalsAfterBalanceTon: 0,
      netOutboundAfterBalanceTon: 0,
      asOfDate: today,
    })
  }

  // Only replay movements when we have valid stock baselines
  const validKeys = new Set<string>()
  for (const [key, fact] of result) {
    if (fact.baselineStatus === 'ok' && fact.balanceDate && fact.onHandQtyTon !== null) {
      validKeys.add(key)
    }
  }
  if (validKeys.size === 0) return result

  // Replay 1: Stoka current weekly shipment schedule arrivals in (balance_date, today]
  try {
    const arrivalRows = (
      await client.query<{
        folio_warehouse_id: string
        folio_product_id: string
        quantity_ton: string | number
        available_date: string | Date | null
        delay_days: number | string | null
      }>(
        `SELECT
           wb.folio_record_id AS folio_warehouse_id,
           pb.folio_record_id AS folio_product_id,
           line.quantity_ton,
           line.available_date,
           COALESCE(line.delay_days, 0) AS delay_days
         FROM stoka.shipment_schedule_lines line
         JOIN stoka.shipment_schedule_snapshots snap
           ON snap.id = line.snapshot_id
          AND snap.is_current = true
         JOIN stoka.folio_source_bindings wb
           ON wb.source_table = 'warehouses'
          AND wb.source_id = line.target_warehouse_id
          AND wb.status = 'active'
         JOIN stoka.folio_source_bindings pb
           ON pb.source_table = 'products'
          AND pb.source_id = line.product_id
          AND pb.status = 'active'`,
      )
    ).rows
    for (const row of arrivalRows) {
      const key = `${row.folio_warehouse_id}::${row.folio_product_id}`
      const fact = result.get(key)
      if (!fact || fact.baselineStatus !== 'ok' || !fact.balanceDate) continue
      const baseAvail = isoDateOnly(row.available_date)
      if (!baseAvail) continue
      const delayDays = Number(row.delay_days ?? 0)
      const availDate =
        Number.isFinite(delayDays) && delayDays !== 0
          ? new Date(Date.parse(`${baseAvail}T00:00:00Z`) + delayDays * 86_400_000).toISOString().slice(0, 10)
          : baseAvail
      if (availDate <= fact.balanceDate || availDate > today) continue
      const qtyTon = Number(row.quantity_ton)
      if (!Number.isFinite(qtyTon)) continue
      fact.arrivalsAfterBalanceTon = round3((fact.arrivalsAfterBalanceTon ?? 0) + qtyTon)
    }
  } catch (err) {
    if (!isMissingRelationOrSchemaError(err)) throw err
    // Table absent in minimal test DB; keep going
  }

  // Replay 2: Pacta actual stockpile inbound (picked_up / received) in (balance_date, today]
  try {
    const stockpileInRows = (
      await client.query<{
        warehouse_folio_id: string
        product_id: string
        pickup_status: string
        receipt_status: string
        allocated_pickup_box_qty: string | number | null
        allocated_pickup_qty_ton: string | number | null
        allocated_received_box_qty: string | number | null
        allocated_received_qty_ton: string | number | null
        unit_weight_kg: string | number | null
        product_fields: Record<string, unknown> | null
        event_date: string | Date | null
      }>(
        `SELECT
           COALESCE(ca.target_warehouse_folio_id, db.ship_from_warehouse_id) AS warehouse_folio_id,
           fl.product_id,
           fl.pickup_status,
           fl.receipt_status,
           ca.allocated_pickup_box_qty,
           ca.allocated_pickup_qty_ton,
           ca.allocated_received_box_qty,
           ca.allocated_received_qty_ton,
           fl.unit_weight_kg,
           pr.fields AS product_fields,
           COALESCE(db.actual_received_date, db.arrival_date, db.pickup_date) AS event_date
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         LEFT JOIN folio.records pr ON pr.id = fl.product_id
         WHERE db.deleted_at IS NULL
           AND db.fulfillment_status <> 'cancelled'
           AND db.business_type = 'stockpile'
           AND ca.contract_direction = 'purchase'
           AND ca.allocation_status <> 'cancelled'
           AND COALESCE(ca.fulfillment_role, 'direct_fulfillment') = 'direct_fulfillment'
           AND (fl.pickup_status = 'picked_up' OR fl.receipt_status <> 'pending_receipt')`,
      )
    ).rows
    for (const row of stockpileInRows) {
      if (!row.warehouse_folio_id) continue
      const key = `${row.warehouse_folio_id}::${row.product_id}`
      const fact = result.get(key)
      if (!fact || fact.baselineStatus !== 'ok' || !fact.balanceDate) continue
      const evDate = isoDateOnly(row.event_date)
      if (!evDate || evDate <= fact.balanceDate || evDate > today) continue
      const weightKg = row.unit_weight_kg ?? extractProductUnitWeightKgFromFields(row.product_fields ?? {})
      const ton =
        row.receipt_status !== 'pending_receipt'
          ? resolveTonFromQtyAndWeight(
              row.allocated_received_qty_ton ?? row.allocated_pickup_qty_ton,
              row.allocated_received_box_qty ?? row.allocated_pickup_box_qty,
              weightKg,
            )
          : resolveTonFromQtyAndWeight(
              row.allocated_pickup_qty_ton,
              row.allocated_pickup_box_qty,
              weightKg,
            )
      if (ton === null) {
        fact.baselineStatus = 'missing'
        fact.onHandQtyTon = null
        fact.missingReason = '盘点日后存在缺少吨数换算依据的备库入库记录'
        continue
      }
      fact.arrivalsAfterBalanceTon = round3((fact.arrivalsAfterBalanceTon ?? 0) + ton)
    }
  } catch (err) {
    if (!isMissingRelationOrSchemaError(err)) throw err
    // Pacta tables absent in isolated test DB
  }

  // Replay 3: Pacta actual port-warehouse net outbound (picked_up / received) in (balance_date, today]
  // Mirrors Stoka's effectiveWarehouseNetOutboundQty: reusable returns net back to warehouse, damaged_loss stays deducted.
  try {
    const outboundRows = (
      await client.query<{
        warehouse_folio_id: string
        product_id: string
        pickup_status: string
        receipt_status: string
        return_disposition: string | null
        pickup_box_qty: string | number | null
        pickup_qty_ton: string | number | null
        received_box_qty: string | number | null
        received_qty_ton: string | number | null
        unit_weight_kg: string | number | null
        product_fields: Record<string, unknown> | null
        deduction_date: string | Date | null
      }>(
        `SELECT
           db.ship_from_warehouse_id AS warehouse_folio_id,
           fl.product_id,
           fl.pickup_status,
           fl.receipt_status,
           fl.return_disposition,
           fl.pickup_box_qty,
           fl.pickup_qty_ton,
           fl.received_box_qty,
           fl.received_qty_ton,
           fl.unit_weight_kg,
           pr.fields AS product_fields,
           COALESCE(db.pickup_date, db.shipping_date, db.arrival_date, db.order_date) AS deduction_date
         FROM pacta.fulfillment_lines fl
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         LEFT JOIN folio.records pr ON pr.id = fl.product_id
         WHERE db.deleted_at IS NULL
           AND db.fulfillment_status <> 'cancelled'
           AND db.business_type <> 'stockpile'
           AND db.ship_from_warehouse_kind = 'xsy_port_warehouse'
           AND db.ship_from_warehouse_id IS NOT NULL
           AND (fl.pickup_status = 'picked_up' OR fl.receipt_status <> 'pending_receipt')`,
      )
    ).rows
    for (const row of outboundRows) {
      const key = `${row.warehouse_folio_id}::${row.product_id}`
      const fact = result.get(key)
      if (!fact || fact.baselineStatus !== 'ok' || !fact.balanceDate) continue
      const dedDate = isoDateOnly(row.deduction_date)
      if (!dedDate || dedDate <= fact.balanceDate || dedDate > today) continue
      const weightKg = row.unit_weight_kg ?? extractProductUnitWeightKgFromFields(row.product_fields ?? {})
      const isReusableReturn =
        row.receipt_status !== 'pending_receipt' &&
        row.return_disposition === 'reusable' &&
        (row.received_qty_ton != null || row.received_box_qty != null)
      const ton = isReusableReturn
        ? resolveTonFromQtyAndWeight(row.received_qty_ton, row.received_box_qty, weightKg)
        : resolveTonFromQtyAndWeight(
            row.pickup_qty_ton ?? row.received_qty_ton,
            row.pickup_box_qty ?? row.received_box_qty,
            weightKg,
          )
      if (ton === null) {
        fact.baselineStatus = 'missing'
        fact.onHandQtyTon = null
        fact.missingReason = '盘点日后存在缺少吨数换算依据的港口仓出库记录'
        continue
      }
      fact.netOutboundAfterBalanceTon = round3((fact.netOutboundAfterBalanceTon ?? 0) + ton)
    }
  } catch (err) {
    if (!isMissingRelationOrSchemaError(err)) throw err
    // Pacta tables absent in isolated test DB
  }

  // Replay 4: Legacy non-Pacta manual Stoka actual pickups in (balance_date, today]
  try {
    const legacyPickupRows = (
      await client.query<{
        folio_warehouse_id: string
        folio_product_id: string
        qty_ton: string | number
        arrival_date: string | Date | null
      }>(
        `SELECT
           wb.folio_record_id AS folio_warehouse_id,
           pb.folio_record_id AS folio_product_id,
           ap.qty_ton,
           ap.arrival_date
         FROM stoka.actual_pickups ap
         JOIN stoka.folio_source_bindings wb
           ON wb.source_table = 'warehouses'
          AND wb.source_id = ap.warehouse_id
          AND wb.status = 'active'
         JOIN stoka.folio_source_bindings pb
           ON pb.source_table = 'products'
          AND pb.source_id = ap.product_id
          AND pb.status = 'active'
         WHERE ap.status = 'posted'
           AND COALESCE(ap.source, 'manual') <> 'pacta'`,
      )
    ).rows
    for (const row of legacyPickupRows) {
      const key = `${row.folio_warehouse_id}::${row.folio_product_id}`
      const fact = result.get(key)
      if (!fact || fact.baselineStatus !== 'ok' || !fact.balanceDate) continue
      const arrDate = isoDateOnly(row.arrival_date)
      if (!arrDate || arrDate <= fact.balanceDate || arrDate > today) continue
      const qtyTon = Number(row.qty_ton)
      if (!Number.isFinite(qtyTon)) continue
      fact.netOutboundAfterBalanceTon = round3((fact.netOutboundAfterBalanceTon ?? 0) + qtyTon)
    }
  } catch (err) {
    if (!isMissingRelationOrSchemaError(err)) throw err
    // Table absent in isolated test DB
  }

  // Finalize replayed available stock per (warehouse, product)
  for (const fact of result.values()) {
    if (fact.baselineStatus === 'ok' && fact.baselineQtyTon != null) {
      fact.onHandQtyTon = round3(
        fact.baselineQtyTon + (fact.arrivalsAfterBalanceTon ?? 0) - (fact.netOutboundAfterBalanceTon ?? 0),
      )
    }
  }

  return result
}

export async function buildPriceFreeAllocationMatrix(
  client: Queryable,
  options: {
    perspective: AllocationMatrixPerspective
    query?: string | null
    productId?: string | null
    warehouseId?: string | null
    allowedContractIds?: Set<string> | null
    includeFrameworks?: boolean
    asOfDate?: string | null
  },
): Promise<PriceFreeAllocationMatrixResult> {
  const perspective = options.perspective
  const primaryKind: 'purchase' | 'sale' = perspective === 'purchase' ? 'purchase' : 'sale'
  const today = options.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(options.asOfDate) ? options.asOfDate : shanghaiTodayIso()

  // 1. Load active contracts (strictly selecting ZERO price/amount columns!)
  const contractsRes = await client.query<{
    id: string
    code: string
    title: string
    contract_kind: string
    document_nature: string
    parent_contract_id: string | null
    addendum_mode: string | null
    customer_group_id: string | null
    status: string
  }>(
    `SELECT id, code, title, contract_kind, document_nature, parent_contract_id,
            addendum_mode, customer_group_id, status
     FROM folio.contracts
     WHERE status = 'active'`,
  )

  const allContractsById = new Map<string, (typeof contractsRes.rows)[number]>()
  for (const c of contractsRes.rows) {
    if (c.contract_kind !== 'purchase' && c.contract_kind !== 'sale') continue
    allContractsById.set(c.id, c)
  }

  // Load counterparty entity IDs from folio.contract_parties
  const cpRows = (
    await client
      .query<{ contract_id: string; entity_id: string }>(
        `SELECT contract_id, entity_id FROM folio.contract_parties
         WHERE party_side = 'counterparty'
         ORDER BY sort_order ASC`,
      )
      .catch((err) => {
        if (isMissingRelationOrSchemaError(err)) return { rows: [] as Array<{ contract_id: string; entity_id: string }> }
        throw err
      })
  ).rows
  const counterpartyIdsByContract = new Map<string, string[]>()
  for (const row of cpRows) {
    const arr = counterpartyIdsByContract.get(row.contract_id) ?? []
    arr.push(row.entity_id)
    counterpartyIdsByContract.set(row.contract_id, arr)
  }

  // Load entity, product, warehouse names from folio.records (plural kind names in Folio Core PG)
  const recordsRes = await client
    .query<{ id: string; kind: string; fields: Record<string, unknown> | null }>(
      `SELECT id, kind, fields FROM folio.records
       WHERE kind IN ('entities', 'products', 'locations')`,
    )
    .catch((err) => {
      if (isMissingRelationOrSchemaError(err)) {
        return { rows: [] as Array<{ id: string; kind: string; fields: Record<string, unknown> | null }> }
      }
      throw err
    })

  const entityNameById = new Map<string, string>()
  const productInfoById = new Map<string, { name: string; spec: string; unit: string; unitWeightKg: number | null }>()
  const warehouseNameById = new Map<string, string>()

  for (const rec of recordsRes.rows) {
    const f = rec.fields ?? {}
    if (rec.kind === 'entities') {
      const name = folioEntityShortName(f) || folioEntityName(f) || rec.id
      entityNameById.set(rec.id, name)
    } else if (rec.kind === 'products') {
      const w = extractProductUnitWeightKgFromFields(f)
      productInfoById.set(rec.id, {
        name: folioProductName(f) || rec.id,
        spec: extractFolioProductSpecification(f) || '',
        unit: extractProductPackageUnitFromFields(f) || '箱',
        unitWeightKg: w !== null && Number.isFinite(w) && w > 0 ? w : null,
      })
    } else if (rec.kind === 'locations') {
      warehouseNameById.set(rec.id, folioLocationName(f) || rec.id)
    }
  }

  const counterpartyLabel = (contractId: string): string => {
    const arr = counterpartyIdsByContract.get(contractId) ?? []
    const names = arr.map((id) => entityNameById.get(id) ?? '').filter(Boolean)
    return names.length > 0 ? names.join(' / ') : '—'
  }

  // 2. Load contract_products (strictly selecting quantity/tier metadata, ZERO price columns!)
  const quotasRes = await client.query<{
    id: string
    contract_id: string
    product_id: string
    tier_index: number | null
    tier_label: string | null
    agreed_quantity: string | number | null
    agreed_unit: string | null
    unit_weight_kg: string | number | null
  }>(
    `SELECT id, contract_id, product_id, tier_index, tier_label,
            agreed_quantity, agreed_unit, unit_weight_kg
     FROM folio.contract_products`,
  )

  const quotaById = new Map<string, (typeof quotasRes.rows)[number]>()
  // Aggregate agreed qty per (contract_id, product_id) across tiers
  const agreedByContractProduct = new Map<
    string,
    {
      contractId: string
      productId: string
      agreedQty: number | null
      hasNullQty: boolean
      unit: string
      unitWeightKg: number | null
    }
  >()
  for (const q of quotasRes.rows) {
    quotaById.set(q.id, q)
    const key = `${q.contract_id}::${q.product_id}`
    const pInfo = productInfoById.get(q.product_id)
    const qVal = q.agreed_quantity !== null && q.agreed_quantity !== undefined ? Number(q.agreed_quantity) : null
    const uWeight = q.unit_weight_kg !== null && q.unit_weight_kg !== undefined ? Number(q.unit_weight_kg) : (pInfo?.unitWeightKg ?? null)
    const cur = agreedByContractProduct.get(key)
    if (!cur) {
      agreedByContractProduct.set(key, {
        contractId: q.contract_id,
        productId: q.product_id,
        agreedQty: qVal !== null && Number.isFinite(qVal) ? round3(qVal) : null,
        hasNullQty: qVal === null,
        unit: q.agreed_unit || pInfo?.unit || '箱',
        unitWeightKg: uWeight !== null && Number.isFinite(uWeight) ? uWeight : null,
      })
    } else {
      if (qVal === null || !Number.isFinite(qVal)) {
        cur.hasNullQty = true
        cur.agreedQty = null
      } else if (!cur.hasNullQty) {
        cur.agreedQty = round3((cur.agreedQty ?? 0) + qVal)
      }
    }
  }

  // 3. Load supply links (pre-allocation plans); only tolerate missing table/schema (42P01/3F000), never swallow real DB errors
  const supplyLinks = await listFolioContractSupplyLinks(client, { status: 'active' }).catch((err) => {
    if (isMissingRelationOrSchemaError(err)) return []
    throw err
  })

  // 4. Load actual Pacta allocations joined with fulfillment_lines & dispatch_batches (ZERO prices!)
  interface AllocQueryRow {
    id: string
    fulfillment_line_id: string
    contract_direction: 'purchase' | 'sale'
    folio_contract_id: string
    folio_contract_product_id: string | null
    paired_allocation_id: string | null
    allocated_ordered_box_qty: string | number | null
    allocated_pickup_box_qty: string | number | null
    allocated_received_box_qty: string | number | null
    fulfillment_role: string | null
    cost_source_mode: string | null
    explicit_fx_rate: string | number | null
    target_warehouse_folio_id: string | null
    product_id: string
    pickup_status: string
    receipt_status: string
    return_disposition: string | null
    business_type: string
    ship_from_warehouse_id: string | null
  }
  const [caCols, flCols] = await Promise.all([
    safeCoreTableColumns(client, 'pacta', 'contract_allocations').catch((err) => {
      if (isMissingRelationOrSchemaError(err)) return new Set<string>()
      throw err
    }),
    safeCoreTableColumns(client, 'pacta', 'fulfillment_lines').catch((err) => {
      if (isMissingRelationOrSchemaError(err)) return new Set<string>()
      throw err
    }),
  ])
  const hasPairedAllocCol = caCols.has('paired_allocation_id')
  const hasReturnDispCol = flCols.has('return_disposition')
  const allocRows: AllocQueryRow[] = (
    await client
      .query<AllocQueryRow>(
        `SELECT
           ca.id,
           ca.fulfillment_line_id,
           ca.contract_direction,
           ca.folio_contract_id,
           ca.folio_contract_product_id,
           ${hasPairedAllocCol ? 'ca.paired_allocation_id' : 'NULL::text AS paired_allocation_id'},
           ca.allocated_ordered_box_qty,
           ca.allocated_pickup_box_qty,
           ca.allocated_received_box_qty,
           ca.fulfillment_role,
           ca.cost_source_mode,
           ca.explicit_fx_rate,
           ca.target_warehouse_folio_id,
           fl.product_id,
           fl.pickup_status,
           fl.receipt_status,
           ${hasReturnDispCol ? 'fl.return_disposition' : 'NULL::text AS return_disposition'},
           db.business_type,
           db.ship_from_warehouse_id
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE db.deleted_at IS NULL
           AND db.fulfillment_status <> 'cancelled'
           AND ca.allocation_status <> 'cancelled'`,
      )
      .catch((err) => {
        if (isMissingRelationOrSchemaError(err)) return { rows: [] as AllocQueryRow[] }
        throw err
      })
  ).rows

  // Group allocations by fulfillment_line_id to derive purchase<->sale delivered pairings
  const allocsByLine = new Map<string, typeof allocRows>()
  for (const row of allocRows) {
    const list = allocsByLine.get(row.fulfillment_line_id) ?? []
    list.push(row)
    allocsByLine.set(row.fulfillment_line_id, list)
  }

  // Metric trackers
  const purchaseDirectStats = new Map<
    string, // `${purchaseContractId}::${productId}`
    { pickedUp: number; pendingPickup: number; stockpileInbound: number; warehouseIds: Set<string> }
  >()
  const saleDeliveredStats = new Map<
    string, // `${saleContractId}::${productId}`
    { delivered: number; pendingOrder: number; warehouseIds: Set<string> }
  >()
  // Pair delivered/pending qty: key `${purchaseContractId || 'MWAC:' + whId}::${saleContractId}::${productId}`
  const pairDeliveredMap = new Map<
    string,
    {
      purchaseContractId: string | null
      saleContractId: string | null
      purchaseQuotaId: string | null
      saleQuotaId: string | null
      productId: string
      costSourceMode: 'contract_tier' | 'warehouse_pool_mwac'
      supplyMode: 'direct_ship' | 'port_warehouse'
      warehouseFolioId: string | null
      explicitFxRate: number | null
      deliveredQty: number
      pendingOrderQty: number
    }
  >()

  const isAllocationDispatched = (row: AllocQueryRow): boolean =>
    row.receipt_status !== 'pending_receipt' || row.pickup_status === 'picked_up'

  const resolveActualDeliveredQty = (row: AllocQueryRow): number => {
    // STRICT: pending_pickup with pending_receipt has NOT shipped and MUST NOT count as delivered!
    if (!isAllocationDispatched(row)) return 0
    if (row.receipt_status !== 'pending_receipt') {
      if (row.allocated_received_box_qty != null) return parseNum(row.allocated_received_box_qty)
      if (row.allocated_pickup_box_qty != null) return parseNum(row.allocated_pickup_box_qty)
      return 0
    }
    return row.allocated_pickup_box_qty != null ? parseNum(row.allocated_pickup_box_qty) : 0
  }

  const resolvePendingOrderQty = (row: AllocQueryRow): number => {
    if (isAllocationDispatched(row)) return 0
    return parseNum(row.allocated_ordered_box_qty)
  }

  for (const [, lineAllocs] of allocsByLine) {
    const purchases = lineAllocs.filter((a) => a.contract_direction === 'purchase')
    const sales = lineAllocs.filter((a) => a.contract_direction === 'sale')

    for (const p of purchases) {
      const role = p.fulfillment_role ?? 'direct_fulfillment'
      if (role === 'inventory_cost_trace') continue // NEVER double-count purchase usage
      const key = `${p.folio_contract_id}::${p.product_id}`
      const st = purchaseDirectStats.get(key) ?? {
        pickedUp: 0,
        pendingPickup: 0,
        stockpileInbound: 0,
        warehouseIds: new Set<string>(),
      }
      const dispatched = isAllocationDispatched(p)
      const actualQty = resolveActualDeliveredQty(p)
      const isPurchaseDamagedLoss =
        p.receipt_status === 'partial_receipt' || p.return_disposition === 'damaged_loss'
      const purchaseFulfilledQty =
        dispatched && isPurchaseDamagedLoss
          ? parseNum(p.allocated_pickup_box_qty ?? p.allocated_ordered_box_qty)
          : actualQty
      const pendingQty = resolvePendingOrderQty(p)
      if (dispatched) {
        // Purchase contract usage retains 100% pickup qty on damaged_loss / partial_receipt,
        // while physical stockpile warehouse inbound MUST strictly use actual received qty (actualQty) so broken goods never inflate usable stock.
        st.pickedUp = round3(st.pickedUp + purchaseFulfilledQty)
        if (p.business_type === 'stockpile' && actualQty > 0) {
          st.stockpileInbound = round3(st.stockpileInbound + actualQty)
        }
      } else {
        st.pendingPickup = round3(st.pendingPickup + pendingQty)
      }
      const whId = p.target_warehouse_folio_id || p.ship_from_warehouse_id || null
      if (whId) st.warehouseIds.add(whId)
      purchaseDirectStats.set(key, st)
    }

    for (const s of sales) {
      const sKey = `${s.folio_contract_id}::${s.product_id}`
      const st = saleDeliveredStats.get(sKey) ?? { delivered: 0, pendingOrder: 0, warehouseIds: new Set<string>() }
      const deliveredQty = resolveActualDeliveredQty(s)
      const pendingQty = resolvePendingOrderQty(s)
      st.delivered = round3(st.delivered + deliveredQty)
      st.pendingOrder = round3(st.pendingOrder + pendingQty)
      const whId = s.target_warehouse_folio_id || s.ship_from_warehouse_id || null
      if (whId) st.warehouseIds.add(whId)
      saleDeliveredStats.set(sKey, st)
    }

    // Record pairings (purchase <-> sale, or MWAC warehouse <-> sale) using unified canonical pairing rules
    // evaluated on the FULL un-pruned fulfillment line BEFORE any caller-level permission filtering.
    // Ambiguous M>=2 x N>=2 lines without explicit paired_allocation_id NEVER fabricate 1:1 pairDelivered edges!
    if (sales.length > 0 && purchases.length > 0) {
      const pairing = resolveFulfillmentLinePairing({
        purchases: purchases.map((p) => {
          const delivered = resolveActualDeliveredQty(p)
          const pending = resolvePendingOrderQty(p)
          return {
            allocationId: p.id,
            pairedAllocationId: p.paired_allocation_id,
            qty: round3(delivered + pending),
            delivered,
            pending,
            row: p,
          }
        }),
        sales: sales.map((s) => {
          const delivered = resolveActualDeliveredQty(s)
          const pending = resolvePendingOrderQty(s)
          return {
            allocationId: s.id,
            pairedAllocationId: s.paired_allocation_id,
            qty: round3(delivered + pending),
            delivered,
            pending,
            row: s,
          }
        }),
      })
      for (const pair of pairing.deterministicPairs) {
        const p = pair.purchase.row
        const s = pair.sale.row
        const pairedDelivered =
          pair.mode === 'unique_1xN'
            ? round3(Math.min(pair.purchase.delivered, pair.sale.delivered))
            : pair.mode === 'unique_Nx1'
              ? round3(Math.min(pair.purchase.delivered, pair.sale.delivered))
              : round3(Math.min(pair.purchase.delivered, pair.sale.delivered))
        const pairedPending = round3(Math.min(pair.purchase.pending, pair.sale.pending))
        if (pairedDelivered <= 0 && pairedPending <= 0) continue
        const whId = p.target_warehouse_folio_id || s.target_warehouse_folio_id || p.ship_from_warehouse_id || null
        const supplyMode: 'direct_ship' | 'port_warehouse' =
          p.fulfillment_role === 'inventory_cost_trace' || whId ? 'port_warehouse' : 'direct_ship'
        const pairKey = `${p.folio_contract_id}::${s.folio_contract_id}::${s.product_id}`
        const cur = pairDeliveredMap.get(pairKey)
        if (cur) {
          cur.deliveredQty = round3(cur.deliveredQty + pairedDelivered)
          cur.pendingOrderQty = round3(cur.pendingOrderQty + pairedPending)
        } else {
          pairDeliveredMap.set(pairKey, {
            purchaseContractId: p.folio_contract_id,
            saleContractId: s.folio_contract_id,
            purchaseQuotaId: p.folio_contract_product_id ?? null,
            saleQuotaId: s.folio_contract_product_id ?? null,
            productId: s.product_id,
            costSourceMode: p.cost_source_mode === 'warehouse_pool_mwac' ? 'warehouse_pool_mwac' : 'contract_tier',
            supplyMode,
            warehouseFolioId: whId,
            explicitFxRate: p.explicit_fx_rate != null ? Number(p.explicit_fx_rate) : null,
            deliveredQty: pairedDelivered,
            pendingOrderQty: pairedPending,
          })
        }
      }
    } else if (sales.length > 0 && purchases.length === 0) {
      for (const s of sales) {
        if (s.cost_source_mode !== 'warehouse_pool_mwac') continue
        const sDelivered = resolveActualDeliveredQty(s)
        const sPending = resolvePendingOrderQty(s)
        if (sDelivered <= 0 && sPending <= 0) continue
        const whId = s.target_warehouse_folio_id || s.ship_from_warehouse_id || null
        const pairKey = `MWAC:${whId ?? 'unknown'}::${s.folio_contract_id}::${s.product_id}`
        const cur = pairDeliveredMap.get(pairKey)
        if (cur) {
          cur.deliveredQty = round3(cur.deliveredQty + sDelivered)
          cur.pendingOrderQty = round3(cur.pendingOrderQty + sPending)
        } else {
          pairDeliveredMap.set(pairKey, {
            purchaseContractId: null,
            saleContractId: s.folio_contract_id,
            purchaseQuotaId: null,
            saleQuotaId: s.folio_contract_product_id ?? null,
            productId: s.product_id,
            costSourceMode: 'warehouse_pool_mwac',
            supplyMode: 'port_warehouse',
            warehouseFolioId: whId,
            explicitFxRate: s.explicit_fx_rate != null ? Number(s.explicit_fx_rate) : null,
            deliveredQty: round3(sDelivered),
            pendingOrderQty: round3(sPending),
          })
        }
      }
    }
  }

  // 5. Load live Stoka inventory (read-only cross-schema, replayed through asOfDate)
  const stokaStockMap = await loadStokaLiveStockMap(client, today)

  // 6. Build rows for requested perspective
  const queryNeedle = options.query?.trim().toLowerCase() ?? ''
  const rows: PriceFreeAllocationMatrixRow[] = []

  // Collect candidate (contractId, productId) keys for primaryKind
  const candidateKeys = new Set<string>()
  for (const [key, item] of agreedByContractProduct) {
    const c = allContractsById.get(item.contractId)
    if (!c || c.contract_kind !== primaryKind) continue
    if (!options.includeFrameworks && (c.document_nature === 'framework' || c.addendum_mode === 'override')) continue
    candidateKeys.add(key)
  }
  // Also include contracts that appear in supplyLinks or allocations even if no quota row exists
  for (const link of supplyLinks) {
    const cId = primaryKind === 'purchase' ? link.purchaseContractId : link.salesContractId
    if (!cId) continue
    const c = allContractsById.get(cId)
    if (!c || c.contract_kind !== primaryKind) continue
    if (!options.includeFrameworks && (c.document_nature === 'framework' || c.addendum_mode === 'override')) continue
    candidateKeys.add(`${cId}::${link.productId}`)
  }

  // Deduplicated warehouse×product tracking for top summary card
  const seenWarehouseProducts = new Map<string, StokaLiveStockFact | null>()

  for (const key of candidateKeys) {
    const [contractId, productId] = key.split('::') as [string, string]
    if (options.allowedContractIds && !options.allowedContractIds.has(contractId)) continue
    if (options.productId && productId !== options.productId) continue

    const contract = allContractsById.get(contractId)
    if (!contract) continue
    const pInfo = productInfoById.get(productId) ?? { name: productId, spec: '', unit: '箱', unitWeightKg: null }
    const quotaInfo = agreedByContractProduct.get(key)
    const agreedQty = quotaInfo ? quotaInfo.agreedQty : null
    const unit = quotaInfo?.unit ?? pInfo.unit
    const unitWeightKg = quotaInfo?.unitWeightKg ?? pInfo.unitWeightKg
    const counterpartyName = counterpartyLabel(contract.id)

    if (queryNeedle) {
      const hay = `${contract.code} ${contract.title} ${counterpartyName} ${pInfo.name} ${pInfo.spec}`.toLowerCase()
      if (!hay.includes(queryNeedle)) continue
    }

    const pStat = purchaseDirectStats.get(key)
    const purchasePickedUpQty = pStat?.pickedUp ?? 0
    const purchasePendingPickupQty = pStat?.pendingPickup ?? 0
    const purchaseUsedQty = round3(purchasePickedUpQty + purchasePendingPickupQty)

    // Gather all related supply links & delivered pairings for this contract+product
    const children: PriceFreeAllocationChildRow[] = []
    const matchedPairKeys = new Set<string>()
    let totalDelivered = 0
    let totalReservedPending = 0
    let hasUnknownReservedPending = false
    let detectedWarehouseId: string | null = null
    let isPortWarehouseMode = false

    // From supply links: strictly conserve deliveredQty & pendingOrderQty per pairKey across sibling links!
    // Every ton of actual delivered/pending quantity is consumed at most once; any excess above finite
    // supply-link quotas flows into a direct delivered edge so total delivered ALWAYS equals actual fulfillment.
    const relevantLinks = supplyLinks.filter((l) =>
      l.productId === productId &&
      (primaryKind === 'purchase' ? l.purchaseContractId === contractId : l.salesContractId === contractId),
    )

    const pairKeyForLink = (link: (typeof relevantLinks)[number]) =>
      link.costSourceMode === 'warehouse_pool_mwac'
        ? `MWAC:${link.targetWarehouseFolioId ?? 'unknown'}::${link.salesContractId}::${link.productId}`
        : `${link.purchaseContractId ?? ''}::${link.salesContractId}::${link.productId}`

    const pairRemaining = new Map<string, { delivered: number; pendingOrder: number }>()
    const getPairRemaining = (pairKey: string) => {
      let rem = pairRemaining.get(pairKey)
      if (!rem) {
        const pairStat = pairDeliveredMap.get(pairKey)
        rem = {
          delivered: pairStat?.deliveredQty ?? 0,
          pendingOrder: pairStat?.pendingOrderQty ?? 0,
        }
        pairRemaining.set(pairKey, rem)
      }
      return rem
    }

    // Consume finite-planned links first, then open-ended (null plannedQuantity) links,
    // while preserving original link order in the rendered child list.
    const linkAllocationById = new Map<
      string,
      { delivered: number; reservedPending: number | null; matchedTotal: number | null }
    >()
    const orderedForConsumption = [
      ...relevantLinks.filter((l) => l.plannedQuantity !== null && Number.isFinite(l.plannedQuantity)),
      ...relevantLinks.filter((l) => l.plannedQuantity === null || !Number.isFinite(l.plannedQuantity)),
    ]
    for (const link of orderedForConsumption) {
      const pairKey = pairKeyForLink(link)
      matchedPairKeys.add(pairKey)
      const rem = getPairRemaining(pairKey)
      if (link.plannedQuantity !== null && Number.isFinite(link.plannedQuantity)) {
        const planned = round3(Math.max(0, link.plannedQuantity))
        const delivered = round3(Math.min(rem.delivered, planned))
        rem.delivered = round3(Math.max(0, rem.delivered - delivered))
        const remQuota = round3(Math.max(0, planned - delivered))
        const consumedPending = round3(Math.min(rem.pendingOrder, remQuota))
        rem.pendingOrder = round3(Math.max(0, rem.pendingOrder - consumedPending))
        const reservedPending = remQuota
        const matchedTotal = round3(delivered + reservedPending)
        linkAllocationById.set(link.id, { delivered, reservedPending, matchedTotal })
      } else {
        // Unknown plannedQuantity (null): NEVER fabricate 0 pending reservation!
        const delivered = round3(rem.delivered)
        rem.delivered = 0
        linkAllocationById.set(link.id, {
          delivered,
          reservedPending: null,
          matchedTotal: null,
        })
      }
    }

    for (const link of relevantLinks) {
      const counterpartId = primaryKind === 'purchase' ? link.salesContractId : link.purchaseContractId
      const counterpart = counterpartId ? allContractsById.get(counterpartId) ?? null : null
      const alloc = linkAllocationById.get(link.id)!
      const { delivered, reservedPending, matchedTotal } = alloc
      totalDelivered = round3(totalDelivered + delivered)
      if (reservedPending === null) {
        hasUnknownReservedPending = true
      } else {
        totalReservedPending = round3(totalReservedPending + reservedPending)
      }

      // Compute full-data conservation totals above first, then prune out-of-scope counterpart details
      // so scoped actors on a shared purchase contract never see other groups' contracts/customers/volumes.
      const counterpartVisible =
        !options.allowedContractIds || !counterpartId || options.allowedContractIds.has(counterpartId)
      if (!counterpartVisible) continue

      if (link.deliveryMode === 'port_warehouse' || link.targetWarehouseFolioId) {
        isPortWarehouseMode = true
        if (link.targetWarehouseFolioId && !detectedWarehouseId) detectedWarehouseId = link.targetWarehouseFolioId
      }

      const tierRow =
        primaryKind === 'purchase'
          ? (link.salesContractProductId ? quotaById.get(link.salesContractProductId) : null)
          : (link.purchaseContractProductId ? quotaById.get(link.purchaseContractProductId) : null)

      children.push({
        rowKey: `link:${link.id}`,
        rowType: link.costSourceMode === 'warehouse_pool_mwac' ? 'warehouse_pool' : 'contract_link',
        counterpartContractId: counterpart?.id ?? null,
        counterpartContractCode: counterpart?.code ?? null,
        counterpartContractTitle:
          link.costSourceMode === 'warehouse_pool_mwac'
            ? `混放备库池（${warehouseNameById.get(link.targetWarehouseFolioId ?? '') ?? '港口仓'}）`
            : (counterpart?.title ?? null),
        counterpartPartyName: counterpart ? counterpartyLabel(counterpart.id) : null,
        counterpartTierLabel: tierRow?.tier_label ?? null,
        costSourceMode: link.costSourceMode,
        supplyMode: link.deliveryMode,
        warehouseFolioId: link.targetWarehouseFolioId,
        warehouseName: link.targetWarehouseFolioId ? (warehouseNameById.get(link.targetWarehouseFolioId) ?? null) : null,
        productId,
        productName: pInfo.name,
        unit,
        deliveredQty: delivered,
        reservedPendingQty: reservedPending,
        matchedTotalQty: matchedTotal,
        sharePercent:
          agreedQty && agreedQty > 0 && matchedTotal !== null
            ? Number(((matchedTotal / agreedQty) * 100).toFixed(1))
            : null,
        explicitFxRate: link.explicitFxRate,
        supplyLinkId: link.id,
        purchaseFolioContractId: link.purchaseContractId,
        saleFolioContractId: link.salesContractId,
        purchaseFolioContractProductId: link.purchaseContractProductId,
        saleFolioContractProductId: link.salesContractProductId,
      })
    }

    // From actual delivered/pending pairings not covered (or exceeding finite quotas) by explicit supply_links
    for (const [pairKey, pair] of pairDeliveredMap) {
      if (pair.productId !== productId) continue
      const belongs =
        primaryKind === 'purchase' ? pair.purchaseContractId === contractId : pair.saleContractId === contractId
      if (!belongs) continue

      const rem = pairRemaining.get(pairKey) ?? {
        delivered: pair.deliveredQty,
        pendingOrder: pair.pendingOrderQty,
      }
      if (rem.delivered <= 1e-6 && rem.pendingOrder <= 1e-6) continue

      const counterpartId = primaryKind === 'purchase' ? pair.saleContractId : pair.purchaseContractId
      const counterpart = counterpartId ? allContractsById.get(counterpartId) ?? null : null
      const pairMatchedTotal = round3(rem.delivered + rem.pendingOrder)
      totalDelivered = round3(totalDelivered + rem.delivered)
      totalReservedPending = round3(totalReservedPending + rem.pendingOrder)

      // Full-data conservation totals are already accounted above; hide out-of-scope counterpart rows.
      const counterpartVisible =
        !options.allowedContractIds || !counterpartId || options.allowedContractIds.has(counterpartId)
      if (!counterpartVisible) continue

      if (pair.supplyMode === 'port_warehouse' || pair.warehouseFolioId) {
        isPortWarehouseMode = true
        if (pair.warehouseFolioId && !detectedWarehouseId) detectedWarehouseId = pair.warehouseFolioId
      }

      children.push({
        rowKey: matchedPairKeys.has(pairKey) ? `delivered-excess:${pairKey}` : `delivered:${pairKey}`,
        rowType: pair.costSourceMode === 'warehouse_pool_mwac' ? 'warehouse_pool' : 'contract_link',
        counterpartContractId: counterpart?.id ?? null,
        counterpartContractCode: counterpart?.code ?? null,
        counterpartContractTitle:
          pair.costSourceMode === 'warehouse_pool_mwac'
            ? `混放备库池（${warehouseNameById.get(pair.warehouseFolioId ?? '') ?? '港口仓'}）`
            : (counterpart?.title ?? null),
        counterpartPartyName: counterpart ? counterpartyLabel(counterpart.id) : null,
        counterpartTierLabel: null,
        costSourceMode: pair.costSourceMode,
        supplyMode: pair.supplyMode,
        warehouseFolioId: pair.warehouseFolioId,
        warehouseName: pair.warehouseFolioId ? (warehouseNameById.get(pair.warehouseFolioId) ?? null) : null,
        productId,
        productName: pInfo.name,
        unit,
        deliveredQty: rem.delivered,
        reservedPendingQty: rem.pendingOrder,
        matchedTotalQty: pairMatchedTotal,
        sharePercent: agreedQty && agreedQty > 0 ? Number(((pairMatchedTotal / agreedQty) * 100).toFixed(1)) : null,
        explicitFxRate: pair.explicitFxRate,
        supplyLinkId: null,
        purchaseFolioContractId: pair.purchaseContractId,
        saleFolioContractId: pair.saleContractId,
        purchaseFolioContractProductId: pair.purchaseQuotaId,
        saleFolioContractProductId: pair.saleQuotaId,
      })
    }

    // Warehouse detection fallback from allocations
    if (!detectedWarehouseId) {
      const whSet = primaryKind === 'purchase' ? pStat?.warehouseIds : saleDeliveredStats.get(key)?.warehouseIds
      if (whSet && whSet.size > 0) {
        detectedWarehouseId = [...whSet][0]!
        isPortWarehouseMode = true
      }
    }

    if (options.warehouseId && detectedWarehouseId !== options.warehouseId) continue

    const saleStat = saleDeliveredStats.get(key)
    const salesDeliveredQty =
      primaryKind === 'sale' ? round3(Math.max(saleStat?.delivered ?? 0, totalDelivered)) : totalDelivered
    const salesReservedPendingQty: number | null = hasUnknownReservedPending
      ? null
      : primaryKind === 'sale'
        ? round3(Math.max(saleStat?.pendingOrder ?? 0, totalReservedPending))
        : totalReservedPending
    const salesAllocatedQty: number | null =
      salesReservedPendingQty === null ? null : round3(salesDeliveredQty + salesReservedPendingQty)

    const committedForBalance: number | null =
      salesAllocatedQty === null
        ? null
        : primaryKind === 'purchase'
          ? Math.max(purchaseUsedQty, salesAllocatedQty)
          : salesAllocatedQty
    const unallocatedBalanceQty =
      agreedQty !== null && committedForBalance !== null ? round3(agreedQty - committedForBalance) : null
    const isOverAllocated =
      unallocatedBalanceQty !== null
        ? unallocatedBalanceQty < -1e-6
        : agreedQty !== null && Math.max(purchaseUsedQty, salesDeliveredQty) - agreedQty > 1e-6

    // Add exposure / gap helper child row when informative
    if (primaryKind === 'purchase' && salesAllocatedQty !== null) {
      const stockpileExposure = round3(Math.max(0, (pStat?.stockpileInbound ?? 0) - salesAllocatedQty))
      if (stockpileExposure > 0) {
        children.push({
          rowKey: `exposure:${key}`,
          rowType: 'stockpile_exposure',
          counterpartContractId: null,
          counterpartContractCode: null,
          counterpartContractTitle: '在港备库待售敞口',
          counterpartPartyName: detectedWarehouseId ? (warehouseNameById.get(detectedWarehouseId) ?? '港口大仓') : '港口大仓',
          counterpartTierLabel: null,
          costSourceMode: null,
          supplyMode: 'port_warehouse',
          warehouseFolioId: detectedWarehouseId,
          warehouseName: detectedWarehouseId ? (warehouseNameById.get(detectedWarehouseId) ?? null) : null,
          productId,
          productName: pInfo.name,
          unit,
          deliveredQty: stockpileExposure,
          reservedPendingQty: 0,
          matchedTotalQty: stockpileExposure,
          sharePercent: agreedQty && agreedQty > 0 ? Number(((stockpileExposure / agreedQty) * 100).toFixed(1)) : null,
          explicitFxRate: null,
          supplyLinkId: null,
          purchaseFolioContractId: contractId,
          saleFolioContractId: null,
          purchaseFolioContractProductId: null,
          saleFolioContractProductId: null,
        })
      }
    } else if (primaryKind === 'sale' && agreedQty !== null && salesAllocatedQty !== null) {
      const unmatchedGap = round3(Math.max(0, agreedQty - salesAllocatedQty))
      if (unmatchedGap > 0) {
        children.push({
          rowKey: `gap:${key}`,
          rowType: 'unmatched_gap',
          counterpartContractId: null,
          counterpartContractCode: null,
          counterpartContractTitle: '未配货缺口（待指定源采购或备库池）',
          counterpartPartyName: null,
          counterpartTierLabel: null,
          costSourceMode: null,
          supplyMode: null,
          warehouseFolioId: null,
          warehouseName: null,
          productId,
          productName: pInfo.name,
          unit,
          deliveredQty: 0,
          reservedPendingQty: unmatchedGap,
          matchedTotalQty: unmatchedGap,
          sharePercent: agreedQty > 0 ? Number(((unmatchedGap / agreedQty) * 100).toFixed(1)) : null,
          explicitFxRate: null,
          supplyLinkId: null,
          purchaseFolioContractId: null,
          saleFolioContractId: contractId,
          purchaseFolioContractProductId: null,
          saleFolioContractProductId: null,
        })
      }
    }

    // Resolve live Stoka stock (strictly null for direct_ship or missing/stale baseline)
    const stockMode: StockMode = isPortWarehouseMode && detectedWarehouseId ? 'port_warehouse' : 'direct_ship'
    let availableStockQtyTon: number | null = null
    let stockBalanceDate: string | null = null
    let stockBaselineStatus: StockBaselineStatus = 'direct_ship'
    let stockBaselineNote: string | null = '直发不经大仓'

    if (stockMode === 'port_warehouse' && detectedWarehouseId) {
      const stockKey = `${detectedWarehouseId}::${productId}`
      const fact = stokaStockMap.get(stockKey) ?? null
      if (!seenWarehouseProducts.has(stockKey)) {
        seenWarehouseProducts.set(stockKey, fact)
      }
      if (!fact) {
        availableStockQtyTon = null
        stockBaselineStatus = 'missing'
        stockBaselineNote = '库存待确认（Stoka 尚无有效盘点基线）'
      } else if (fact.baselineStatus === 'ok') {
        availableStockQtyTon = fact.onHandQtyTon
        stockBalanceDate = fact.balanceDate
        stockBaselineStatus = 'ok'
        const arr = fact.arrivalsAfterBalanceTon ?? 0
        const out = fact.netOutboundAfterBalanceTon ?? 0
        stockBaselineNote = fact.balanceDate
          ? arr !== 0 || out !== 0
            ? `盘点 ${fact.balanceDate}（${fact.baselineQtyTon ?? fact.onHandQtyTon}t）+ 到仓 ${arr}t - 净出库 ${out}t（截至 ${fact.asOfDate ?? today}）`
            : `盘点基线 ${fact.balanceDate}（截至 ${fact.asOfDate ?? today} 无新增到仓/出库）`
          : null
      } else {
        availableStockQtyTon = null
        stockBalanceDate = fact.balanceDate
        stockBaselineStatus = fact.baselineStatus
        stockBaselineNote = fact.missingReason ?? '库存待确认'
      }
    }

    const matchedQtyForCoverage = salesAllocatedQty
    const matchedCoverageRatio =
      agreedQty !== null && agreedQty > 0 && matchedQtyForCoverage !== null
        ? Number(Math.min(9.999, matchedQtyForCoverage / agreedQty).toFixed(4))
        : null

    rows.push({
      rowKey: key,
      contractId,
      contractCode: contract.code,
      contractTitle: contract.title,
      contractKind: primaryKind,
      documentNature: contract.document_nature,
      parentContractId: contract.parent_contract_id,
      counterpartyName,
      customerGroupId: contract.customer_group_id,
      productId,
      productName: pInfo.name,
      productSpec: pInfo.spec,
      unit,
      unitWeightKg,
      agreedQty,
      purchaseUsedQty,
      purchasePickedUpQty,
      purchasePendingPickupQty,
      salesAllocatedQty,
      salesDeliveredQty,
      salesReservedPendingQty,
      unallocatedBalanceQty,
      isOverAllocated,
      stockMode,
      warehouseFolioId: detectedWarehouseId,
      warehouseName: detectedWarehouseId ? (warehouseNameById.get(detectedWarehouseId) ?? null) : null,
      availableStockQtyTon,
      stockBalanceDate,
      stockBaselineStatus,
      stockBaselineNote,
      matchedCoverageRatio,
      children,
    })
  }

  rows.sort((a, b) => a.contractCode.localeCompare(b.contractCode) || a.productName.localeCompare(b.productName))

  // Deduplicated stock sum across unique (warehouseId, productId) pairs
  let dedupStockSum = 0
  let dedupValidPairs = 0
  let stockMissingPairs = 0
  let stockStalePairs = 0
  for (const fact of seenWarehouseProducts.values()) {
    if (!fact || fact.baselineStatus === 'missing') {
      stockMissingPairs += 1
    } else if (fact.baselineStatus === 'stale') {
      stockStalePairs += 1
    } else if (fact.onHandQtyTon !== null) {
      dedupStockSum = round3(dedupStockSum + fact.onHandQtyTon)
      dedupValidPairs += 1
    }
  }

  const sumOrNull = (values: Array<number | null>): number | null => {
    if (values.some((v) => v === null)) return null
    return round3(values.reduce<number>((acc, v) => acc + v!, 0))
  }

  const summary: PriceFreeAllocationMatrixSummary = {
    perspective,
    contractProductRowCount: rows.length,
    totalAgreedQty: sumOrNull(rows.map((r) => r.agreedQty)),
    openEndedRowCount: rows.filter((r) => r.agreedQty === null).length,
    totalPurchaseUsedQty: round3(rows.reduce((acc, r) => acc + r.purchaseUsedQty, 0)),
    totalSalesAllocatedQty: sumOrNull(rows.map((r) => r.salesAllocatedQty)),
    totalUnallocatedBalanceQty: sumOrNull(rows.map((r) => r.unallocatedBalanceQty)),
    overAllocatedRowCount: rows.filter((r) => r.isOverAllocated).length,
    deduplicatedAvailableStockTon: dedupValidPairs > 0 ? dedupStockSum : null,
    deduplicatedWarehouseProductPairs: seenWarehouseProducts.size,
    stockMissingBaselinePairs: stockMissingPairs,
    stockStaleBaselinePairs: stockStalePairs,
    asOfDate: today,
  }

  return { perspective, summary, rows }
}

/**
 * List FIFO-ordered stockpile purchase contracts for a product (and optional warehouse)
 * so Pacta outbound dispatch can pre-fill source purchase contracts in FIFO order (Decision 3A).
 * Strictly price-free.
 */
export async function listStockpileFifoSources(
  client: Queryable,
  params: { productId: string; warehouseFolioId?: string | null },
): Promise<StockpileFifoSourceOption[]> {
  interface StockpileRow {
    contract_id: string
    code: string
    title: string
    signed_date: string | Date | null
    effective_date: string | Date | null
    product_id: string
    warehouse_folio_id: string | null
    fulfillment_role: string | null
    business_type: string
    qty: string | number
    unit: string | null
  }
  const { rows } = await client
    .query<StockpileRow>(
      `SELECT
         c.id AS contract_id,
         c.code,
         c.title,
         c.signed_date,
         c.effective_date,
         fl.product_id,
         COALESCE(ca.target_warehouse_folio_id, db.ship_from_warehouse_id) AS warehouse_folio_id,
         ca.fulfillment_role,
         db.business_type,
         CASE
           WHEN fl.receipt_status <> 'pending_receipt'
             THEN COALESCE(ca.allocated_received_box_qty, ca.allocated_pickup_box_qty, 0)
           WHEN fl.pickup_status = 'picked_up'
             THEN COALESCE(ca.allocated_pickup_box_qty, 0)
           ELSE 0
         END AS qty,
         fl.package_unit AS unit
       FROM pacta.contract_allocations ca
       JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
       JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
       JOIN folio.contracts c ON c.id = ca.folio_contract_id
       WHERE ca.contract_direction = 'purchase'
         AND fl.product_id = $1
         AND db.deleted_at IS NULL
         AND db.fulfillment_status <> 'cancelled'
         AND ca.allocation_status <> 'cancelled'
         AND (fl.pickup_status = 'picked_up' OR fl.receipt_status <> 'pending_receipt')
         AND c.status = 'active'
         AND c.document_nature <> 'framework'
         AND (db.business_type = 'stockpile' OR ca.fulfillment_role = 'inventory_cost_trace')`,
      [params.productId],
    )
    .catch((err) => {
      if (isMissingRelationOrSchemaError(err)) return { rows: [] as StockpileRow[] }
      throw err
    })

  interface EntityNameRow {
    id: string
    fields: Record<string, unknown> | null
  }
  const [entityRows, partyRows] = await Promise.all([
    client
      .query<EntityNameRow>(`SELECT id, fields FROM folio.records WHERE kind = 'entities'`)
      .catch((err) => {
        if (isMissingRelationOrSchemaError(err)) return { rows: [] as EntityNameRow[] }
        throw err
      }),
    client
      .query<{ contract_id: string; entity_id: string }>(
        `SELECT contract_id, entity_id FROM folio.contract_parties WHERE party_side = 'counterparty' ORDER BY sort_order ASC`,
      )
      .catch((err) => {
        if (isMissingRelationOrSchemaError(err)) return { rows: [] as Array<{ contract_id: string; entity_id: string }> }
        throw err
      }),
  ])
  const entityNames = new Map(
    entityRows.rows.map((r: EntityNameRow) => [r.id, folioEntityShortName(r.fields ?? {}) || folioEntityName(r.fields ?? {}) || r.id]),
  )
  const cpMap = new Map<string, string[]>()
  for (const pr of partyRows.rows) {
    const arr = cpMap.get(pr.contract_id) ?? []
    arr.push(pr.entity_id)
    cpMap.set(pr.contract_id, arr)
  }

  const bucket = new Map<string, StockpileFifoSourceOption>()
  for (const r of rows) {
    if (params.warehouseFolioId && r.warehouse_folio_id && r.warehouse_folio_id !== params.warehouseFolioId) continue
    const key = `${r.contract_id}::${r.warehouse_folio_id ?? ''}`
    let item = bucket.get(key)
    if (!item) {
      const ids = cpMap.get(r.contract_id) ?? []
      const cpName = ids.map((id) => entityNames.get(id) ?? '').filter(Boolean).join(' / ') || '—'
      item = {
        contractId: r.contract_id,
        contractCode: r.code,
        contractTitle: r.title,
        counterpartyName: cpName,
        signedDate: isoDateOnly(r.signed_date),
        effectiveDate: isoDateOnly(r.effective_date),
        productId: r.product_id,
        warehouseFolioId: r.warehouse_folio_id,
        stockpileInboundQty: 0,
        stockpileTracedOutQty: 0,
        remainingStockpileQty: 0,
        unit: r.unit || '箱',
      }
      bucket.set(key, item)
    }
    const q = parseNum(r.qty)
    if (r.fulfillment_role === 'inventory_cost_trace') {
      item.stockpileTracedOutQty = round3(item.stockpileTracedOutQty + q)
    } else if (r.business_type === 'stockpile') {
      item.stockpileInboundQty = round3(item.stockpileInboundQty + q)
    }
    item.remainingStockpileQty = round3(Math.max(0, item.stockpileInboundQty - item.stockpileTracedOutQty))
  }

  return [...bucket.values()]
    .filter((i) => i.stockpileInboundQty > 0)
    .sort((a, b) => {
      const da = a.signedDate ?? a.effectiveDate ?? '9999-99-99'
      const db = b.signedDate ?? b.effectiveDate ?? '9999-99-99'
      return da.localeCompare(db) || a.contractCode.localeCompare(b.contractCode)
    })
}
