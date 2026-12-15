import {
  listContractFulfillmentSummaries,
  listStokaCustomerOrdersProjection,
  type PactaContractFulfillmentProgress,
  type StokaCustomerOrderProjection,
} from '@trada/core-db/stoka-projection'
import {
  isMissingRelationOrSchemaError,
  type Queryable as CoreDbQueryable,
} from '@trada/core-db/folio-read'
import { dateOnly, stokaBusinessDate } from '../../shared/dates.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { effectivePlanAmplification, loadEffectivePlanAmplifications } from '../customerPlan/personalPlanView.js'
import { planPackageShareInRange } from '../customerPlan/planPackageSchedule.js'

export type CanonicalOrderPickupStatus = 'pending_pickup' | 'picked_up'
export type CanonicalOrderReceiptStatus =
  | 'pending_receipt'
  | 'received'
  | 'partial_receipt'
  | 'partial_return'
  | 'rejected'
  | 'received_with_variance'
export type CanonicalOrderReturnDisposition = 'reusable' | 'damaged_loss'

export type CanonicalSaleContractRef = {
  allocationId: string
  folioContractId: string
  contractCode: string
  contractTitle: string | null
  allocatedOrderedBoxQty: number
  allocatedReceivedBoxQty: number | null
  varianceDisposition?: 'keep_open' | 'close_as_fulfilled'
  allocationStatus: string
}

export type CanonicalStokaOrder = {
  id: string
  dispatchBatchId: string | null
  batchCode: string | null
  customerId: string
  customerName: string
  warehouseId: string
  warehouseName: string
  productId: string
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  /** Physical port-warehouse departure date: coalesce(pickup_date, shipping_date, arrival_date, order_date). */
  warehouseDeductionDate: string | null
  /** Date used for plan cycle & monthly fulfillment attribution (arrival_date fallback to warehouseDeductionDate). */
  planAttributionDate: string | null
  pickupStatus: CanonicalOrderPickupStatus
  receiptStatus: CanonicalOrderReceiptStatus
  returnDisposition: CanonicalOrderReturnDisposition | null
  attributionStatus: string
  orderedBoxQty: number
  orderedQtyTon: number
  /** Physical outbound quantity leaving the port warehouse: coalesce(pickup_box_qty, ordered_box_qty). */
  outboundBoxQty: number
  outboundQtyTon: number
  receivedBoxQty: number | null
  receivedQtyTon: number | null
  shipToLocationName: string | null
  destinationCity: string | null
  saleContracts: CanonicalSaleContractRef[]
  source: 'pacta' | 'legacy_actual_pickups'
  remark: string | null
  createdAt: unknown
}

/**
 * Effective quantity counted against customer monthly plan & attainment.
 * Pending/in-transit orders reserve outbound qty; once confirmed, rejected -> 0 and partial_return -> received qty
 * (unless explicitly closed as fulfilled via `close_as_fulfilled`).
 */
export function effectiveCustomerPlanQty(order: CanonicalStokaOrder): { boxQty: number; qtyTon: number } {
  if (order.receiptStatus === 'pending_receipt') {
    return { boxQty: order.outboundBoxQty, qtyTon: order.outboundQtyTon }
  }
  const closedAsFulfilled = order.saleContracts.some(
    (alloc) => alloc.allocationStatus === 'confirmed' && alloc.varianceDisposition === 'close_as_fulfilled',
  )
  if (closedAsFulfilled) {
    return { boxQty: order.outboundBoxQty, qtyTon: order.outboundQtyTon }
  }
  if (order.receivedBoxQty != null) {
    return { boxQty: order.receivedBoxQty, qtyTon: order.receivedQtyTon ?? 0 }
  }
  return { boxQty: order.outboundBoxQty, qtyTon: order.outboundQtyTon }
}

/**
 * Effective net outbound quantity for dynamic post-inventory-date (D) port-warehouse forecasts.
 * Never alters manual inventory snapshots: only adjusts forecast outflow when reusable returns come back to warehouse.
 * Damaged losses stay at full outbound qty so broken goods never inflate usable stock.
 */
export function effectiveWarehouseNetOutboundQty(order: CanonicalStokaOrder): { boxQty: number; qtyTon: number } {
  if (
    order.receiptStatus !== 'pending_receipt'
    && order.receiptStatus !== 'partial_receipt'
    && order.returnDisposition === 'reusable'
    && order.receivedBoxQty != null
  ) {
    return { boxQty: order.receivedBoxQty, qtyTon: order.receivedQtyTon ?? 0 }
  }
  return { boxQty: order.outboundBoxQty, qtyTon: order.outboundQtyTon }
}

export type StokaFolioIdMaps = {
  customerFolioToLocal: Map<string, string>
  productFolioToLocal: Map<string, string>
  warehouseFolioToLocal: Map<string, string>
  customersById: Map<string, { id: string; customerCode: string; customerName: string }>
  productsById: Map<string, {
    id: string
    productCode: string
    productName: string
    specification: string
    packageUnit: string
    boxWeightKg: number | null
    status: string
  }>
  warehousesById: Map<string, { id: string; warehouseCode: string; warehouseName: string; status: string }>
  boundCustomerProductPairs: Set<string>
}

export type ContractProgressDetail = {
  contractId: string
  contractCode: string
  title: string
  documentNature: string
  status: string
  effectiveDate: string | null
  expiryDate: string | null
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedQtyTon: number | null
  isFrameworkUnlimited: boolean
  cumulativeOrderedPendingPickupBoxQty: number
  cumulativeOrderedPendingPickupTon: string
  cumulativePickedUpInTransitBoxQty: number
  cumulativePickedUpInTransitTon: string
  cumulativeActualPickedUpBoxQty: number
  cumulativeActualPickedUpTon: string
  cumulativeReceivedBoxQty: number
  cumulativeReceivedTon: string
  remainingAvailableQty: number | null
  remainingAvailableTon: string | null
  periodOrderedBoxQty: number
  periodOrderedTon: string
  periodPickedUpBoxQty: number
  periodPickedUpTon: string
  periodReceivedBoxQty: number
  periodReceivedTon: string
}

export type CustomerOrderContractSummaryRow = {
  key: string
  customerId: string
  customerName: string
  productId: string
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  agreedQtyTon: string | null
  hasFrameworkContract: boolean
  contractCount: number
  contractRemainingTon: string | null
  periodOrderedBoxQty: number
  periodOrderedTon: string
  periodPendingPickupBoxQty: number
  periodPendingPickupTon: string
  periodPickedUpInTransitBoxQty: number
  periodPickedUpInTransitTon: string
  periodReceivedBoxQty: number
  periodReceivedTon: string
  periodVarianceBoxQty: number
  periodPlanTon: string
  planFulfillmentPct: number | null
  contracts: ContractProgressDetail[]
}

export type CustomerOrderOverviewRow = {
  id: string
  batchCode: string | null
  customerId: string
  customerName: string
  warehouseId: string
  warehouseName: string
  productId: string
  productName: string
  productSpec: string
  packageUnit: string
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  warehouseDeductionDate: string | null
  actualReceivedDate: string | null
  pickupStatus: CanonicalOrderPickupStatus
  receiptStatus: CanonicalOrderReceiptStatus
  attributionStatus: string
  orderedBoxQty: number
  orderedQtyTon: string
  outboundBoxQty: number
  outboundQtyTon: string
  receivedBoxQty: number | null
  receivedQtyTon: string | null
  shipToLocationName: string | null
  destinationCity: string | null
  saleContracts: CanonicalSaleContractRef[]
  coverageKnown: boolean
  coverageShortageQtyTon: string | null
  hasCoverageRisk: boolean
  source: 'pacta' | 'legacy_actual_pickups'
}

export type CustomerOrdersOverviewResponse = {
  period: { startDate: string; endDate: string }
  source: 'pacta' | 'legacy_actual_pickups'
  summary: {
    contractCount: number
    frameworkContractCount: number
    totalContractAgreedTon: string | null
    periodOrderedBoxQty: number
    periodOrderedTon: string
    periodPendingPickupBoxQty: number
    periodPendingPickupTon: string
    periodPickedUpInTransitBoxQty: number
    periodPickedUpInTransitTon: string
    periodReceivedBoxQty: number
    periodReceivedTon: string
    periodPlanTon: string
    orderCount: number
  }
  contractProgressRows: CustomerOrderContractSummaryRow[]
  orders: CustomerOrderOverviewRow[]
}

function round3(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000
}

function boxesToTon(boxes: number | null, weightKg: number | null, explicitTon: number | null): number {
  if (explicitTon != null && Number.isFinite(explicitTon)) return round3(explicitTon)
  if (boxes != null && Number.isFinite(boxes) && weightKg != null && Number.isFinite(weightKg) && weightKg > 0) {
    return round3((boxes * weightKg) / 1000)
  }
  return 0
}

/**
 * Checks whether Pacta fulfillment tables exist and hold at least one dispatch batch.
 * Returns false ONLY when the Pacta schema/table is genuinely absent (42P01 / 3F000 in
 * isolated unit-test fixtures) or when the table exists with 0 batches.
 * Any real DB failure (permission denied, query timeout, connection failure, SQL error)
 * MUST propagate so Stoka NEVER silently falls back to retired legacy `actual_pickups`!
 */
export async function isPactaOrderSourceActive(pool: Queryable): Promise<boolean> {
  try {
    const res = await pool.query<{ exists_flag: number }>(
      `select 1 as exists_flag from pacta.dispatch_batches limit 1`,
    )
    return (res.rows?.length ?? 0) > 0
  } catch (error) {
    if (isMissingRelationOrSchemaError(error)) {
      return false
    }
    throw error
  }
}

export async function loadStokaFolioIdMaps(pool: Queryable): Promise<StokaFolioIdMaps> {
  const [customersRes, productsRes, warehousesRes, bindingsRes, supplyBindingsRes] = await Promise.all([
    pool.query<{ id: string; customer_code: string; customer_name: string }>(
      `select id, customer_code, customer_name from customers`,
    ),
    pool.query<{
      id: string
      product_code: string
      product_name: string
      specification: string | null
      package_unit: string | null
      box_weight_kg: string | null
      status: string
    }>(
      `select id, product_code, product_name, specification, package_unit, box_weight_kg, status from products`,
    ),
    pool.query<{ id: string; warehouse_code: string; warehouse_name: string; status: string }>(
      `select id, warehouse_code, warehouse_name, status from warehouses`,
    ),
    pool
      .query<{ source_table: string; source_id: string; folio_record_id: string }>(
        `select source_table, source_id, folio_record_id
         from folio_source_bindings
         where source_table in ('customers', 'products', 'warehouses')`,
      )
      .catch((error) => {
        if (isMissingRelationOrSchemaError(error)) {
          return { rows: [] as Array<{ source_table: string; source_id: string; folio_record_id: string }> }
        }
        throw error
      }),
    pool
      .query<{ customer_id: string; product_id: string }>(
        `select customer_id, product_id from product_customer_bindings`,
      )
      .catch((error) => {
        if (isMissingRelationOrSchemaError(error)) {
          return { rows: [] as Array<{ customer_id: string; product_id: string }> }
        }
        throw error
      }),
  ])

  const customersById = new Map(
    customersRes.rows.map((r) => [r.id, { id: r.id, customerCode: r.customer_code, customerName: r.customer_name }]),
  )
  const productsById = new Map(
    productsRes.rows.map((r) => [
      r.id,
      {
        id: r.id,
        productCode: r.product_code,
        productName: r.product_name,
        specification: r.specification ?? '',
        packageUnit: r.package_unit ?? '箱',
        boxWeightKg: r.box_weight_kg == null ? null : toNumber(r.box_weight_kg),
        status: r.status,
      },
    ]),
  )
  const warehousesById = new Map(
    warehousesRes.rows.map((r) => [
      r.id,
      { id: r.id, warehouseCode: r.warehouse_code, warehouseName: r.warehouse_name, status: r.status },
    ]),
  )

  const customerFolioToLocal = new Map<string, string>()
  const productFolioToLocal = new Map<string, string>()
  const warehouseFolioToLocal = new Map<string, string>()

  for (const id of customersById.keys()) customerFolioToLocal.set(id, id)
  for (const id of productsById.keys()) productFolioToLocal.set(id, id)
  for (const id of warehousesById.keys()) warehouseFolioToLocal.set(id, id)

  for (const b of bindingsRes.rows) {
    if (b.source_table === 'customers' && customersById.has(b.source_id)) {
      customerFolioToLocal.set(b.folio_record_id, b.source_id)
    } else if (b.source_table === 'products' && productsById.has(b.source_id)) {
      productFolioToLocal.set(b.folio_record_id, b.source_id)
    } else if (b.source_table === 'warehouses' && warehousesById.has(b.source_id)) {
      warehouseFolioToLocal.set(b.folio_record_id, b.source_id)
    }
  }

  const boundCustomerProductPairs = new Set(
    supplyBindingsRes.rows.map((r) => `${r.customer_id}::${r.product_id}`),
  )

  return {
    customerFolioToLocal,
    productFolioToLocal,
    warehouseFolioToLocal,
    customersById,
    productsById,
    warehousesById,
    boundCustomerProductPairs,
  }
}

function mapProjectionToCanonicalOrder(
  item: StokaCustomerOrderProjection,
  maps: StokaFolioIdMaps,
): CanonicalStokaOrder | null {
  const customerId = item.customerGroupId ? maps.customerFolioToLocal.get(item.customerGroupId) ?? null : null
  const productId = maps.productFolioToLocal.get(item.productId) ?? null
  const warehouseId = item.shipFromWarehouseId
    ? maps.warehouseFolioToLocal.get(item.shipFromWarehouseId) ?? null
    : null

  if (!customerId || !productId || !warehouseId) return null

  const customer = maps.customersById.get(customerId)
  const product = maps.productsById.get(productId)
  const warehouse = maps.warehousesById.get(warehouseId)
  if (!customer || !product || !warehouse) return null

  const weightKg = item.unitWeightKg ?? product.boxWeightKg
  const orderedQtyTon = boxesToTon(item.orderedBoxQty, weightKg, item.orderedQtyTon)
  const outboundQtyTon = boxesToTon(item.outboundBoxQty, weightKg, item.outboundQtyTon)
  const receivedQtyTon =
    item.receivedBoxQty == null
      ? null
      : boxesToTon(item.receivedBoxQty, weightKg, item.receivedQtyTon)

  const pickupStatus: CanonicalOrderPickupStatus =
    item.pickupStatus === 'pending_pickup' ? 'pending_pickup' : 'picked_up'

  return {
    id: item.fulfillmentLineId,
    dispatchBatchId: item.dispatchBatchId,
    batchCode: item.batchCode,
    customerId,
    customerName: customer.customerName,
    warehouseId,
    warehouseName: warehouse.warehouseName,
    productId,
    productName: product.productName,
    productSpec: product.specification || (weightKg ? `${weightKg} kg/${item.packageUnit || product.packageUnit}` : ''),
    packageUnit: item.packageUnit || product.packageUnit,
    unitWeightKg: weightKg,
    orderDate: item.orderDate,
    pickupDate: item.pickupDate,
    shippingDate: item.shippingDate,
    arrivalDate: item.arrivalDate,
    actualReceivedDate: item.actualReceivedDate,
    warehouseDeductionDate: item.warehouseDeductionDate,
    planAttributionDate: item.arrivalDate ?? item.warehouseDeductionDate,
    pickupStatus,
    receiptStatus: item.receiptStatus,
    returnDisposition: item.returnDisposition ?? null,
    attributionStatus: item.attributionStatus,
    orderedBoxQty: item.orderedBoxQty,
    orderedQtyTon,
    outboundBoxQty: item.outboundBoxQty,
    outboundQtyTon,
    receivedBoxQty: item.receivedBoxQty,
    receivedQtyTon,
    shipToLocationName: item.shipToLocationName,
    destinationCity: item.destinationCity,
    saleContracts: item.saleContractAllocations.map((a) => ({
      allocationId: a.allocationId,
      folioContractId: a.folioContractId,
      contractCode: a.contractCode,
      contractTitle: a.contractTitle,
      allocatedOrderedBoxQty: a.allocatedOrderedBoxQty,
      allocatedReceivedBoxQty: a.allocatedReceivedBoxQty,
      varianceDisposition: a.varianceDisposition ?? 'keep_open',
      allocationStatus: a.allocationStatus,
    })),
    source: 'pacta',
    remark: null,
    createdAt: null,
  }
}

export async function loadPactaOrdersForStoka(
  pool: Queryable,
  options: {
    customerIds?: readonly string[]
    productIds?: readonly string[]
    warehouseIds?: readonly string[]
    activeMasterDataOnly?: boolean
    requireSupplyBinding?: boolean
  } = {},
): Promise<{ active: boolean; orders: CanonicalStokaOrder[]; maps: StokaFolioIdMaps | null }> {
  const active = await isPactaOrderSourceActive(pool)
  if (!active) return { active: false, orders: [], maps: null }

  const [projections, maps] = await Promise.all([
    listStokaCustomerOrdersProjection(pool as unknown as CoreDbQueryable),
    loadStokaFolioIdMaps(pool),
  ])

  const customerSet = options.customerIds ? new Set(options.customerIds) : null
  const productSet = options.productIds ? new Set(options.productIds) : null
  const warehouseSet = options.warehouseIds ? new Set(options.warehouseIds) : null

  const orders: CanonicalStokaOrder[] = []
  for (const item of projections) {
    const mapped = mapProjectionToCanonicalOrder(item, maps)
    if (!mapped) continue
    if (customerSet && !customerSet.has(mapped.customerId)) continue
    if (productSet && !productSet.has(mapped.productId)) continue
    if (warehouseSet && !warehouseSet.has(mapped.warehouseId)) continue
    if (options.activeMasterDataOnly) {
      const product = maps.productsById.get(mapped.productId)
      const warehouse = maps.warehousesById.get(mapped.warehouseId)
      if (product?.status !== 'active' || warehouse?.status !== 'active') continue
    }
    if (options.requireSupplyBinding) {
      if (!maps.boundCustomerProductPairs.has(`${mapped.customerId}::${mapped.productId}`)) continue
    }
    orders.push(mapped)
  }

  return { active: true, orders, maps }
}

function defaultMonthBounds(today: string): { startDate: string; endDate: string } {
  const month = today.slice(0, 7)
  const start = `${month}-01`
  const d = new Date(`${start}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + 1, 0)
  return { startDate: start, endDate: d.toISOString().slice(0, 10) }
}

function contractOverlapsPeriod(
  contract: PactaContractFulfillmentProgress,
  startDate: string,
  endDate: string,
  referencedContractIds: ReadonlySet<string>,
): boolean {
  if (referencedContractIds.has(contract.contractId)) return true
  if (contract.status !== 'active') return false
  if (contract.effectiveDate && contract.effectiveDate > endDate) return false
  if (contract.expiryDate && contract.expiryDate < startDate) return false
  return true
}

export async function getCustomerOrdersOverview(
  pool: Queryable,
  options: {
    startDate?: string
    endDate?: string
    customerId?: string
    customerIds?: readonly string[]
    productId?: string
    warehouseId?: string
    today?: string
  } = {},
): Promise<CustomerOrdersOverviewResponse> {
  const today = options.today ?? stokaBusinessDate()
  const defaults = defaultMonthBounds(today)
  const startDate = options.startDate && /^\d{4}-\d{2}-\d{2}$/.test(options.startDate)
    ? options.startDate
    : defaults.startDate
  const endDate = options.endDate && /^\d{4}-\d{2}-\d{2}$/.test(options.endDate)
    ? options.endDate
    : defaults.endDate

  const scopedCustomerIds = options.customerId
    ? [options.customerId]
    : options.customerIds && options.customerIds.length > 0
      ? [...options.customerIds]
      : undefined
  const scopedProductIds = options.productId ? [options.productId] : undefined
  const scopedWarehouseIds = options.warehouseId ? [options.warehouseId] : undefined

  const pactaResult = await loadPactaOrdersForStoka(pool, {
    customerIds: scopedCustomerIds,
    productIds: scopedProductIds,
    warehouseIds: scopedWarehouseIds,
  })
  const maps = pactaResult.maps ?? (await loadStokaFolioIdMaps(pool))
  const source: 'pacta' | 'legacy_actual_pickups' = pactaResult.active ? 'pacta' : 'legacy_actual_pickups'

  let allOrders: CanonicalStokaOrder[]
  if (pactaResult.active) {
    allOrders = pactaResult.orders
  } else {
    const clauses = ["ap.status = 'posted'"]
    const params: unknown[] = []
    if (scopedCustomerIds) {
      const ph = scopedCustomerIds.map((id) => {
        params.push(id)
        return `$${params.length}`
      })
      clauses.push(`ap.customer_id in (${ph.join(', ')})`)
    }
    if (scopedProductIds) {
      const ph = scopedProductIds.map((id) => {
        params.push(id)
        return `$${params.length}`
      })
      clauses.push(`ap.product_id in (${ph.join(', ')})`)
    }
    if (scopedWarehouseIds) {
      const ph = scopedWarehouseIds.map((id) => {
        params.push(id)
        return `$${params.length}`
      })
      clauses.push(`ap.warehouse_id in (${ph.join(', ')})`)
    }
    const legacyRows = (
      await pool.query<{
        id: string
        customer_id: string
        warehouse_id: string
        product_id: string
        arrival_date: unknown
        qty_ton: string
        box_qty: number
        remark: string | null
        created_at: unknown
      }>(
        `select ap.id, ap.customer_id, ap.warehouse_id, ap.product_id,
                to_char(ap.arrival_date, 'YYYY-MM-DD') as arrival_date,
                ap.qty_ton, ap.box_qty, ap.remark, ap.created_at
         from actual_pickups ap
         where ${clauses.join(' and ')}
         order by ap.arrival_date desc nulls last, ap.created_at desc`,
        params,
      )
    ).rows

    allOrders = legacyRows.map((row): CanonicalStokaOrder => {
      const customer = maps.customersById.get(row.customer_id)
      const product = maps.productsById.get(row.product_id)
      const warehouse = maps.warehousesById.get(row.warehouse_id)
      const arrivalDate = row.arrival_date == null ? null : dateOnly(row.arrival_date)
      const qtyTon = toNumber(row.qty_ton)
      const boxQty = Number(row.box_qty)
      const isHistorical = arrivalDate !== null && arrivalDate < today
      return {
        id: row.id,
        dispatchBatchId: null,
        batchCode: null,
        customerId: row.customer_id,
        customerName: customer?.customerName ?? row.customer_id,
        warehouseId: row.warehouse_id,
        warehouseName: warehouse?.warehouseName ?? row.warehouse_id,
        productId: row.product_id,
        productName: product?.productName ?? row.product_id,
        productSpec: product?.specification ?? '',
        packageUnit: product?.packageUnit ?? '箱',
        unitWeightKg: product?.boxWeightKg ?? null,
        orderDate: null,
        pickupDate: null,
        shippingDate: null,
        arrivalDate,
        actualReceivedDate: null,
        warehouseDeductionDate: arrivalDate,
        planAttributionDate: arrivalDate,
        pickupStatus: 'picked_up',
        receiptStatus: isHistorical ? 'received' : 'pending_receipt',
        returnDisposition: null,
        attributionStatus: 'uncontracted_confirmed',
        orderedBoxQty: boxQty,
        orderedQtyTon: qtyTon,
        outboundBoxQty: boxQty,
        outboundQtyTon: qtyTon,
        receivedBoxQty: isHistorical ? boxQty : null,
        receivedQtyTon: isHistorical ? qtyTon : null,
        shipToLocationName: null,
        destinationCity: null,
        saleContracts: [],
        source: 'legacy_actual_pickups',
        remark: row.remark,
        createdAt: row.created_at,
      }
    })
  }

  // Filter orders whose attribution date (arrivalDate ?? warehouseDeductionDate) falls within [startDate, endDate]
  const periodOrders = allOrders.filter((order) => {
    const anchor = order.planAttributionDate
    if (!anchor) return false
    return anchor >= startDate && anchor <= endDate
  })

  // Load open order_coverage_shortage alerts for risk badges
  const alertMap = new Map<string, number>()
  try {
    const alertRows = (
      await pool.query<{
        customer_id: string
        warehouse_id: string
        product_id: string
        affected_date: unknown
        shortage_ton: string
      }>(
        `select customer_id, warehouse_id, product_id,
                to_char(affected_date, 'YYYY-MM-DD') as affected_date,
                sum(affected_qty_ton) as shortage_ton
         from alerts
         where alert_type = 'order_coverage_shortage' and status = 'open'
         group by customer_id, warehouse_id, product_id, affected_date`,
      )
    ).rows
    for (const r of alertRows) {
      if (r.affected_date != null) {
        alertMap.set(
          `${r.customer_id}::${r.warehouse_id}::${r.product_id}::${dateOnly(r.affected_date)}`,
          toNumber(r.shortage_ton),
        )
      }
    }
  } catch (error) {
    if (!isMissingRelationOrSchemaError(error)) throw error
    // Minimal fixtures may not have alerts table
  }

  // Load effective customer plan quantities overlapping [startDate, endDate]
  const planTonByCustomerProduct = new Map<string, number>()
  try {
    const amplifications = await loadEffectivePlanAmplifications(pool, 'manual').catch((error) => {
      if (isMissingRelationOrSchemaError(error)) return new Map<string, string>()
      throw error
    })
    const planParams: unknown[] = [startDate, endDate]
    const planClauses = ["p.status = 'active'", 'p.plan_start_date <= $2', 'p.plan_end_date >= $1']
    if (scopedCustomerIds) {
      const ph = scopedCustomerIds.map((id) => {
        planParams.push(id)
        return `$${planParams.length}`
      })
      planClauses.push(`s.customer_id in (${ph.join(', ')})`)
    }
    if (scopedProductIds) {
      const ph = scopedProductIds.map((id) => {
        planParams.push(id)
        return `$${planParams.length}`
      })
      planClauses.push(`s.product_id in (${ph.join(', ')})`)
    }
    if (scopedWarehouseIds) {
      const ph = scopedWarehouseIds.map((id) => {
        planParams.push(id)
        return `$${planParams.length}`
      })
      planClauses.push(`s.warehouse_id in (${ph.join(', ')})`)
    }
    const planRows = (
      await pool.query<{
        plan_id: string
        customer_id: string
        product_id: string
        plan_start_date: unknown
        plan_end_date: unknown
        split_box_qty: number
        box_weight_kg: string
      }>(
        `select p.id as plan_id, s.customer_id, s.product_id,
                to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date,
                to_char(p.plan_end_date, 'YYYY-MM-DD') as plan_end_date,
                s.split_box_qty, coalesce(p.package_weight_kg, prod.box_weight_kg) as box_weight_kg
         from customer_plans p
         join customer_plan_splits s on s.plan_id = p.id
         join products prod on prod.id = s.product_id
         where ${planClauses.join(' and ')}`,
        planParams,
      )
    ).rows
    for (const row of planRows) {
      const share = planPackageShareInRange(
        {
          planStartDate: dateOnly(row.plan_start_date),
          planEndDate: dateOnly(row.plan_end_date),
          splitBoxQty: Number(row.split_box_qty),
          packageWeightKg: toNumber(row.box_weight_kg),
          amplificationPct: toNumber(effectivePlanAmplification(row.plan_id, amplifications)),
        },
        startDate,
        endDate,
      )
      const key = `${row.customer_id}::${row.product_id}`
      planTonByCustomerProduct.set(key, (planTonByCustomerProduct.get(key) ?? 0) + share.bufferedQtyTon)
    }
  } catch (error) {
    if (!isMissingRelationOrSchemaError(error)) throw error
    // Ignore only if minimal fixture lacks plan tables
  }

  // Load price-free sale contract summaries from Folio + Pacta via @trada/core-db
  let saleContracts: PactaContractFulfillmentProgress[] = []
  try {
    saleContracts = await listContractFulfillmentSummaries(pool as unknown as CoreDbQueryable, { contractKinds: ['sale'] })
  } catch (error) {
    if (!isMissingRelationOrSchemaError(error)) throw error
    saleContracts = []
  }

  // Track which contracts were explicitly allocated by period orders
  const referencedContractIds = new Set<string>()
  const periodByContractProduct = new Map<
    string,
    { orderedBox: number; orderedTon: number; pickedUpBox: number; pickedUpTon: number; receivedBox: number; receivedTon: number }
  >()
  for (const order of periodOrders) {
    for (const alloc of order.saleContracts) {
      if (alloc.allocationStatus !== 'confirmed') continue
      referencedContractIds.add(alloc.folioContractId)
      const key = `${alloc.folioContractId}::${order.productId}`
      const cur = periodByContractProduct.get(key) ?? {
        orderedBox: 0,
        orderedTon: 0,
        pickedUpBox: 0,
        pickedUpTon: 0,
        receivedBox: 0,
        receivedTon: 0,
      }
      const weightKg = order.unitWeightKg
      const allocOrderedTon = boxesToTon(alloc.allocatedOrderedBoxQty, weightKg, null)
      cur.orderedBox += alloc.allocatedOrderedBoxQty
      cur.orderedTon = round3(cur.orderedTon + allocOrderedTon)
      if (order.pickupStatus === 'picked_up') {
        cur.pickedUpBox += alloc.allocatedOrderedBoxQty
        cur.pickedUpTon = round3(cur.pickedUpTon + allocOrderedTon)
      }
      if (order.receiptStatus !== 'pending_receipt' && alloc.allocatedReceivedBoxQty != null) {
        cur.receivedBox += alloc.allocatedReceivedBoxQty
        cur.receivedTon = round3(cur.receivedTon + boxesToTon(alloc.allocatedReceivedBoxQty, weightKg, null))
      }
      periodByContractProduct.set(key, cur)
    }
  }

  // Build (customerId, productId) aggregation buckets
  type BucketAcc = {
    customerId: string
    customerName: string
    productId: string
    productName: string
    productSpec: string
    packageUnit: string
    unitWeightKg: number | null
    periodOrderedBoxQty: number
    periodOrderedTon: number
    periodPendingPickupBoxQty: number
    periodPendingPickupTon: number
    periodPickedUpInTransitBoxQty: number
    periodPickedUpInTransitTon: number
    periodReceivedBoxQty: number
    periodReceivedTon: number
    periodVarianceBoxQty: number
    contracts: ContractProgressDetail[]
  }

  const buckets = new Map<string, BucketAcc>()
  const ensureBucket = (customerId: string, productId: string): BucketAcc | null => {
    const key = `${customerId}::${productId}`
    const existing = buckets.get(key)
    if (existing) return existing
    const customer = maps.customersById.get(customerId)
    const product = maps.productsById.get(productId)
    if (!customer || !product) return null
    const created: BucketAcc = {
      customerId,
      customerName: customer.customerName,
      productId,
      productName: product.productName,
      productSpec: product.specification || (product.boxWeightKg ? `${product.boxWeightKg} kg/${product.packageUnit}` : ''),
      packageUnit: product.packageUnit,
      unitWeightKg: product.boxWeightKg,
      periodOrderedBoxQty: 0,
      periodOrderedTon: 0,
      periodPendingPickupBoxQty: 0,
      periodPendingPickupTon: 0,
      periodPickedUpInTransitBoxQty: 0,
      periodPickedUpInTransitTon: 0,
      periodReceivedBoxQty: 0,
      periodReceivedTon: 0,
      periodVarianceBoxQty: 0,
      contracts: [],
    }
    buckets.set(key, created)
    return created
  }

  // Attach overlapping effective sale contracts to their (customerId, productId) bucket
  const scopedCustomerSet = scopedCustomerIds ? new Set(scopedCustomerIds) : null
  const scopedProductSet = scopedProductIds ? new Set(scopedProductIds) : null
  const countedContractIds = new Set<string>()
  const countedFrameworkContractIds = new Set<string>()

  for (const contract of saleContracts) {
    if (!contractOverlapsPeriod(contract, startDate, endDate, referencedContractIds)) continue
    const localCustomerId = contract.customerGroupId
      ? maps.customerFolioToLocal.get(contract.customerGroupId) ?? null
      : null
    if (!localCustomerId) continue
    if (scopedCustomerSet && !scopedCustomerSet.has(localCustomerId)) continue

    for (const prod of contract.productProgress) {
      const localProductId = maps.productFolioToLocal.get(prod.productId) ?? null
      if (!localProductId) continue
      if (scopedProductSet && !scopedProductSet.has(localProductId)) continue

      const bucket = ensureBucket(localCustomerId, localProductId)
      if (!bucket) continue

      countedContractIds.add(contract.contractId)
      if (prod.isFrameworkUnlimited) countedFrameworkContractIds.add(contract.contractId)

      const periodStats = periodByContractProduct.get(`${contract.contractId}::${localProductId}`)
      bucket.contracts.push({
        contractId: contract.contractId,
        contractCode: contract.code,
        title: contract.title,
        documentNature: contract.documentNature,
        status: contract.status,
        effectiveDate: contract.effectiveDate,
        expiryDate: contract.expiryDate,
        agreedQuantity: prod.agreedQuantity,
        agreedUnit: prod.agreedUnit,
        agreedQtyTon: prod.agreedQtyTon,
        isFrameworkUnlimited: prod.isFrameworkUnlimited,
        cumulativeOrderedPendingPickupBoxQty: prod.orderedPendingPickupBoxQty,
        cumulativeOrderedPendingPickupTon: toFixedTon(prod.orderedPendingPickupTon),
        cumulativePickedUpInTransitBoxQty: prod.pickedUpInTransitBoxQty,
        cumulativePickedUpInTransitTon: toFixedTon(prod.pickedUpInTransitTon),
        cumulativeActualPickedUpBoxQty: prod.actualPickedUpBoxQty,
        cumulativeActualPickedUpTon: toFixedTon(prod.actualPickedUpTon),
        cumulativeReceivedBoxQty: prod.receivedBoxQty,
        cumulativeReceivedTon: toFixedTon(prod.receivedTon),
        remainingAvailableQty: prod.remainingAvailableQty,
        remainingAvailableTon: prod.remainingAvailableTon == null ? null : toFixedTon(prod.remainingAvailableTon),
        periodOrderedBoxQty: periodStats?.orderedBox ?? 0,
        periodOrderedTon: toFixedTon(periodStats?.orderedTon ?? 0),
        periodPickedUpBoxQty: periodStats?.pickedUpBox ?? 0,
        periodPickedUpTon: toFixedTon(periodStats?.pickedUpTon ?? 0),
        periodReceivedBoxQty: periodStats?.receivedBox ?? 0,
        periodReceivedTon: toFixedTon(periodStats?.receivedTon ?? 0),
      })
    }
  }

  // Aggregate period orders into buckets
  for (const order of periodOrders) {
    const bucket = ensureBucket(order.customerId, order.productId)
    if (!bucket) continue
    const effective = effectiveCustomerPlanQty(order)
    bucket.periodOrderedBoxQty += effective.boxQty
    bucket.periodOrderedTon = round3(bucket.periodOrderedTon + effective.qtyTon)
    if (order.pickupStatus === 'pending_pickup') {
      bucket.periodPendingPickupBoxQty += order.orderedBoxQty
      bucket.periodPendingPickupTon = round3(bucket.periodPendingPickupTon + order.orderedQtyTon)
    } else if (order.receiptStatus === 'pending_receipt') {
      bucket.periodPickedUpInTransitBoxQty += order.outboundBoxQty
      bucket.periodPickedUpInTransitTon = round3(bucket.periodPickedUpInTransitTon + order.outboundQtyTon)
    } else {
      const recBoxes = order.receivedBoxQty ?? order.outboundBoxQty
      const recTon = order.receivedQtyTon ?? order.outboundQtyTon
      bucket.periodReceivedBoxQty += recBoxes
      bucket.periodReceivedTon = round3(bucket.periodReceivedTon + recTon)
      bucket.periodVarianceBoxQty += Math.max(0, order.outboundBoxQty - recBoxes)
    }
  }

  // Also include buckets that have a plan in [startDate, endDate] even if no orders/contracts yet
  for (const [key, planTon] of planTonByCustomerProduct.entries()) {
    if (planTon <= 0) continue
    const [customerId, productId] = key.split('::')
    if (customerId && productId) ensureBucket(customerId, productId)
  }

  let totalContractAgreedTonAcc = 0
  let hasQuantitativeContract = false
  let totalPeriodOrderedBox = 0
  let totalPeriodOrderedTon = 0
  let totalPendingPickupBox = 0
  let totalPendingPickupTon = 0
  let totalPickedUpInTransitBox = 0
  let totalPickedUpInTransitTon = 0
  let totalReceivedBox = 0
  let totalReceivedTon = 0
  let totalPlanTon = 0

  const contractProgressRows: CustomerOrderContractSummaryRow[] = [...buckets.values()]
    .sort((a, b) => a.customerName.localeCompare(b.customerName, 'zh-Hans-CN') || a.productName.localeCompare(b.productName, 'zh-Hans-CN'))
    .map((bucket) => {
      const key = `${bucket.customerId}::${bucket.productId}`
      const periodPlanTonNum = round3(planTonByCustomerProduct.get(key) ?? 0)
      const hasFrameworkContract = bucket.contracts.some((c) => c.isFrameworkUnlimited)
      const quantContracts = bucket.contracts.filter((c) => !c.isFrameworkUnlimited && c.agreedQtyTon != null)
      const agreedQtyTonNum = quantContracts.length > 0
        ? round3(quantContracts.reduce((sum, c) => sum + (c.agreedQtyTon ?? 0), 0))
        : null
      const remainingContracts = quantContracts.filter((c) => c.remainingAvailableTon != null)
      const contractRemainingTonNum = remainingContracts.length > 0
        ? round3(remainingContracts.reduce((sum, c) => sum + toNumber(c.remainingAvailableTon), 0))
        : null

      if (agreedQtyTonNum != null) {
        hasQuantitativeContract = true
        totalContractAgreedTonAcc = round3(totalContractAgreedTonAcc + agreedQtyTonNum)
      }
      totalPeriodOrderedBox += bucket.periodOrderedBoxQty
      totalPeriodOrderedTon = round3(totalPeriodOrderedTon + bucket.periodOrderedTon)
      totalPendingPickupBox += bucket.periodPendingPickupBoxQty
      totalPendingPickupTon = round3(totalPendingPickupTon + bucket.periodPendingPickupTon)
      totalPickedUpInTransitBox += bucket.periodPickedUpInTransitBoxQty
      totalPickedUpInTransitTon = round3(totalPickedUpInTransitTon + bucket.periodPickedUpInTransitTon)
      totalReceivedBox += bucket.periodReceivedBoxQty
      totalReceivedTon = round3(totalReceivedTon + bucket.periodReceivedTon)
      totalPlanTon = round3(totalPlanTon + periodPlanTonNum)

      const planFulfillmentPct = periodPlanTonNum > 0
        ? Number(((bucket.periodOrderedTon / periodPlanTonNum) * 100).toFixed(1))
        : null

      return {
        key,
        customerId: bucket.customerId,
        customerName: bucket.customerName,
        productId: bucket.productId,
        productName: bucket.productName,
        productSpec: bucket.productSpec,
        packageUnit: bucket.packageUnit,
        unitWeightKg: bucket.unitWeightKg,
        agreedQtyTon: agreedQtyTonNum == null ? null : toFixedTon(agreedQtyTonNum),
        hasFrameworkContract,
        contractCount: bucket.contracts.length,
        contractRemainingTon: contractRemainingTonNum == null ? null : toFixedTon(contractRemainingTonNum),
        periodOrderedBoxQty: bucket.periodOrderedBoxQty,
        periodOrderedTon: toFixedTon(bucket.periodOrderedTon),
        periodPendingPickupBoxQty: bucket.periodPendingPickupBoxQty,
        periodPendingPickupTon: toFixedTon(bucket.periodPendingPickupTon),
        periodPickedUpInTransitBoxQty: bucket.periodPickedUpInTransitBoxQty,
        periodPickedUpInTransitTon: toFixedTon(bucket.periodPickedUpInTransitTon),
        periodReceivedBoxQty: bucket.periodReceivedBoxQty,
        periodReceivedTon: toFixedTon(bucket.periodReceivedTon),
        periodVarianceBoxQty: bucket.periodVarianceBoxQty,
        periodPlanTon: toFixedTon(periodPlanTonNum),
        planFulfillmentPct,
        contracts: bucket.contracts,
      }
    })

  const orders: CustomerOrderOverviewRow[] = periodOrders
    .sort((a, b) => (b.planAttributionDate ?? '').localeCompare(a.planAttributionDate ?? '') || a.id.localeCompare(b.id))
    .map((order) => {
      const alertKey = order.arrivalDate
        ? `${order.customerId}::${order.warehouseId}::${order.productId}::${order.arrivalDate}`
        : null
      const shortage = alertKey && alertMap.has(alertKey) ? alertMap.get(alertKey)! : null
      return {
        id: order.id,
        batchCode: order.batchCode,
        customerId: order.customerId,
        customerName: order.customerName,
        warehouseId: order.warehouseId,
        warehouseName: order.warehouseName,
        productId: order.productId,
        productName: order.productName,
        productSpec: order.productSpec,
        packageUnit: order.packageUnit,
        orderDate: order.orderDate,
        pickupDate: order.pickupDate,
        shippingDate: order.shippingDate,
        arrivalDate: order.arrivalDate,
        warehouseDeductionDate: order.warehouseDeductionDate,
        actualReceivedDate: order.actualReceivedDate,
        pickupStatus: order.pickupStatus,
        receiptStatus: order.receiptStatus,
        attributionStatus: order.attributionStatus,
        orderedBoxQty: order.orderedBoxQty,
        orderedQtyTon: toFixedTon(order.orderedQtyTon),
        outboundBoxQty: order.outboundBoxQty,
        outboundQtyTon: toFixedTon(order.outboundQtyTon),
        receivedBoxQty: order.receivedBoxQty,
        receivedQtyTon: order.receivedQtyTon == null ? null : toFixedTon(order.receivedQtyTon),
        shipToLocationName: order.shipToLocationName,
        destinationCity: order.destinationCity,
        saleContracts: order.saleContracts,
        coverageKnown: shortage !== null,
        coverageShortageQtyTon: shortage !== null ? toFixedTon(shortage) : null,
        hasCoverageRisk: shortage !== null && shortage > 0,
        source: order.source,
      }
    })

  return {
    period: { startDate, endDate },
    source,
    summary: {
      contractCount: countedContractIds.size,
      frameworkContractCount: countedFrameworkContractIds.size,
      totalContractAgreedTon: hasQuantitativeContract ? toFixedTon(totalContractAgreedTonAcc) : null,
      periodOrderedBoxQty: totalPeriodOrderedBox,
      periodOrderedTon: toFixedTon(totalPeriodOrderedTon),
      periodPendingPickupBoxQty: totalPendingPickupBox,
      periodPendingPickupTon: toFixedTon(totalPendingPickupTon),
      periodPickedUpInTransitBoxQty: totalPickedUpInTransitBox,
      periodPickedUpInTransitTon: toFixedTon(totalPickedUpInTransitTon),
      periodReceivedBoxQty: totalReceivedBox,
      periodReceivedTon: toFixedTon(totalReceivedTon),
      periodPlanTon: toFixedTon(totalPlanTon),
      orderCount: orders.length,
    },
    contractProgressRows,
    orders,
  }
}
