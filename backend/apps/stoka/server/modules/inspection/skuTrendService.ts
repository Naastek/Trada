import { addDays, dateOnly, daysBetween, isDateOnly } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { listOrderCoverageOrders } from '../actualPickup/actualPickupService.js'
import { isPactaOrderSourceActive } from '../actualPickup/pactaOrderReader.js'
import {
  listPlanSupplyInputs,
  parsePlanModel,
  planModelLabel
} from '../customerPlan/customerPlanService.js'
import { activeInventoriesSql } from '../inventory/inventorySourceSql.js'
import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import {
  clipPlanRowsToInventoryBaselines,
  hasUsableInventoryBaselineDate
} from './inspectionMatrixModel.js'
import { acceptedProductIdsForCustomers, accumulatePlanDailyShares, addDailyQty, hasCurrentShipmentScheduleSnapshot, observationDate, parseFilterList, parsePlanScenario, requiredDate, savedPlanShares } from './inspectionShared.js'

type SkuTrendOrderContributorRow = {
  id: string
  customer_id: string
  warehouse_id: string
  product_id: string
  customer_name: string
  date: unknown
  qty_ton: string
  box_qty: number
  status: string
  source: string
  remark: string | null
  created_at: unknown
}

type SkuTrendShipmentContributorRow = {
  id: string
  shipment_code: string
  warehouse_id: string
  product_id: string
  date: unknown
  quantity_ton: string
  eta: unknown
  expected_warehouse_date: unknown
  expected_available_date: unknown
  status: string
  remark: string | null
  updated_at: unknown
}

type SkuTrendInventoryBaselineRow = {
  warehouse_id: string
  product_id: string
  qty: string
  balance_date: string | null
}

function addGroupedItem<T>(bucket: Map<string, T[]>, date: unknown, item: T) {
  const key = dateOnly(date)
  bucket.set(key, [...(bucket.get(key) ?? []), item])
}

function addProductScopeValues(params: unknown[], productIds: string[] | null) {
  if (productIds === null) return null
  if (productIds.length === 0) return []
  const placeholders = productIds.map((_, index) => `$${params.length + index + 1}`)
  params.push(...productIds)
  return placeholders
}

function productScopeCondition(expression: string, placeholders: string[] | null) {
  if (placeholders === null) return null
  if (placeholders.length === 0) return 'false'
  return `${expression} in (${placeholders.join(', ')})`
}

function addProductScopeFilter(params: unknown[], filters: string[], expression: string, productIds: string[] | null) {
  const condition = productScopeCondition(expression, addProductScopeValues(params, productIds))
  if (condition) filters.push(condition)
}

function dateRange(from: string, to: string) {
  const total = daysBetween(from, to)
  if (total < 0) {
    badRequest('结束日期不能早于开始日期')
  }
  if (total > 366) {
    badRequest('检视时间段不能超过 366 天')
  }
  return Array.from({ length: total + 1 }, (_, index) => addDays(from, index))
}

export async function getSkuTrend(pool: Queryable, query: Record<string, unknown>) {
  parsePlanScenario(query.planScenario)
  const productId = query.productId ? String(query.productId) : null
  const from = requiredDate(query.from, '开始日期')
  const to = requiredDate(query.to, '结束日期')
  const planModel = parsePlanModel(query.planModel)
  const customerId = query.customerId ? String(query.customerId) : null
  const customerIds = parseFilterList(query.customerIds)
  const warehouseId = query.warehouseId ? String(query.warehouseId) : null
  const visibilityCustomerIds = customerId ? [customerId] : customerIds
  const scopedProductIds = visibilityCustomerIds.length
    ? await acceptedProductIdsForCustomers(pool, visibilityCustomerIds)
    : null
  if (productId && scopedProductIds !== null && !scopedProductIds.includes(productId)) {
    badRequest('该客户未供应该产品')
  }
  const dates = dateRange(from, to)
  const today = observationDate(query.today)
  const hasCurrentShipmentSnapshot = await hasCurrentShipmentScheduleSnapshot(pool)
  const openingValues: unknown[] = [productId, warehouseId]
  const openingFilters: string[] = []
  addProductScopeFilter(openingValues, openingFilters, 'i.product_id', scopedProductIds)
  const openingScopeClause = openingFilters.length ? `and ${openingFilters.join(' and ')}` : ''

  // `inventories` is the current physical fact.  Its balance date is the end
  // of that business day, so it deliberately wins over a later-imported or
  // corrected historical snapshot when forecasting forward.
  const currentInventoryDateResult = await pool.query<SkuTrendInventoryBaselineRow>(
    `select i.warehouse_id, i.product_id,
            i.on_hand_qty_ton as qty,
            to_char(i.balance_date, 'YYYY-MM-DD') as balance_date
     from ${activeInventoriesSql()} i
     where ($1::text is null or i.product_id = $1)
       ${openingScopeClause}
       and i.status = 'normal'
       and ($2::text is null or i.warehouse_id = $2)
     order by i.warehouse_id, i.product_id`,
    openingValues,
  )
  const inventoryBaselines = currentInventoryDateResult.rows
  const currentInventoryDate = inventoryBaselines.length === 1 ? inventoryBaselines[0]?.balance_date ?? null : null
  const validBaselineDates = inventoryBaselines
    .map((row) => row.balance_date)
    .filter((date): date is string => hasUsableInventoryBaselineDate(date, today))
  const forecastStart = validBaselineDates.length ? addDays([...validBaselineDates].sort()[0], 1) : from
  const eventFrom = forecastStart < from ? forecastStart : from
  const planSupply = clipPlanRowsToInventoryBaselines(await listPlanSupplyInputs(pool, {
    // When a physical balance is older than the requested window, replay from
    // the earliest D+1.  Per-bucket clipping below then preserves each
    // warehouse SKU's own remaining plan window.
    today,
    productId: productId ?? undefined,
    warehouseId: warehouseId ?? undefined,
    customerId: customerId ?? undefined,
    validOnly: true,
  }), new Map(inventoryBaselines.map((row) => [`${row.warehouse_id}::${row.product_id}`, row.balance_date])), today).filter((row) =>
    (!customerIds.length || customerIds.includes(row.customerId)) &&
    (scopedProductIds === null || scopedProductIds.includes(row.productId)))
  const plannedByDate = new Map<string, number>()
  const bufferedByDate = new Map<string, number>()
  const plannedByBucketDate = new Map<string, Map<string, number>>()
  const bufferedByBucketDate = new Map<string, Map<string, number>>()
  accumulatePlanDailyShares({
    rows: planSupply,
    planModel,
    from: eventFrom,
    to,
    add: (row, date, _splitShare, bufferedShare) => {
      const shares = savedPlanShares(bufferedShare)
      plannedByDate.set(date, (plannedByDate.get(date) ?? 0) + shares.plannedQty)
      bufferedByDate.set(date, (bufferedByDate.get(date) ?? 0) + shares.bufferedQty)
      const bucketKey = `${row.warehouseId}::${row.productId}`
      const plannedBucket = plannedByBucketDate.get(bucketKey) ?? new Map<string, number>()
      plannedByBucketDate.set(bucketKey, plannedBucket)
      addDailyQty(plannedBucket, date, shares.plannedQty)
      const bufferedBucket = bufferedByBucketDate.get(bucketKey) ?? new Map<string, number>()
      bufferedByBucketDate.set(bucketKey, bufferedBucket)
      addDailyQty(bufferedBucket, date, shares.bufferedQty)
    },
  })

  // Keep the contributor rows on the same active customer/product binding
  // contract as every other forecast reader.  The shared reader first
  // determines eligible order IDs; the follow-up query only enriches those
  // IDs with source-detail fields for the trend response.
  const eligibleOrders = await listOrderCoverageOrders(pool, {
    today: eventFrom,
    to,
    customerIds: customerId ? [customerId] : customerIds.length ? customerIds : undefined,
    warehouseIds: warehouseId ? [warehouseId] : undefined,
    productIds: productId ? [productId] : scopedProductIds ?? undefined,
  })
  const pactaActive = await isPactaOrderSourceActive(pool)
  const orderRows = eligibleOrders.length && !pactaActive
    ? await pool.query<SkuTrendOrderContributorRow>(
        `select ap.id, ap.customer_id, ap.warehouse_id, ap.product_id, c.customer_name,
                to_char(ap.arrival_date, 'YYYY-MM-DD') as date, ap.qty_ton,
                ap.box_qty, ap.status, ap.source, ap.remark, ap.created_at
         from actual_pickups ap
         join customers c on c.id = ap.customer_id
         where ap.id in (${eligibleOrders.map((_, index) => `$${index + 1}`).join(', ')})
         order by ap.arrival_date, c.customer_name, ap.created_at, ap.id`,
        eligibleOrders.map((order) => order.id),
      )
    : {
        rows: pactaActive
          ? eligibleOrders.map((order): SkuTrendOrderContributorRow => ({
              id: order.id,
              customer_id: order.customerId,
              warehouse_id: order.warehouseId,
              product_id: order.productId,
              customer_name: order.customerName ?? order.customerId,
              date: order.warehouseDeductionDate ?? order.arrivalDate,
              qty_ton: toFixedTon(order.quantityTon),
              box_qty: order.boxQty ?? 0,
              status: 'posted',
              source: 'pacta',
              remark: order.remark ?? null,
              created_at: null,
            }))
          : ([] as SkuTrendOrderContributorRow[]),
      }
  const customerOrdersByDate = new Map<string, Array<{
    id: string
    customerId: string
    customerName: string
    qtyTon: string
    boxQty: number
    arrivalDate: string
    status: string
    source: string
    remark: string | null
  }>>()
  const orderByDate = new Map<string, number>()
  const ordersByBucketDate = new Map<string, Map<string, number>>()
  for (const row of orderRows.rows) {
    const date = dateOnly(row.date)
    addDailyQty(orderByDate, date, toNumber(row.qty_ton))
    const bucket = ordersByBucketDate.get(`${row.warehouse_id}::${row.product_id}`) ?? new Map<string, number>()
    ordersByBucketDate.set(`${row.warehouse_id}::${row.product_id}`, bucket)
    addDailyQty(bucket, date, toNumber(row.qty_ton))
    addGroupedItem(customerOrdersByDate, date, {
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      qtyTon: toFixedTon(toNumber(row.qty_ton)),
      boxQty: Number(row.box_qty ?? 0),
      arrivalDate: date,
      status: row.status,
      source: row.source,
      remark: row.remark,
    })
  }

  const inboundValues: unknown[] = [productId, eventFrom, to, warehouseId]
  const inboundFilters: string[] = []
  addProductScopeFilter(inboundValues, inboundFilters, 's.product_id', scopedProductIds)
  const inboundScopeClause = inboundFilters.length ? `and ${inboundFilters.join(' and ')}` : ''
  const inboundRows = await pool.query<SkuTrendShipmentContributorRow>(
    `with scoped_shipments as (
       select s.id, s.shipment_code, s.product_id,
              s.target_warehouse_id as warehouse_id,
              coalesce(s.expected_warehouse_date, s.expected_available_date) as date,
              s.quantity_ton, s.eta, s.expected_warehouse_date, s.expected_available_date,
              s.status, s.remark, s.updated_at
       from ${weeklyShipmentSupplySql()} s
       where ($1::text is null or s.product_id = $1)
         ${inboundScopeClause}
         and s.status not in ('cancelled', 'deleted')
         and ($4::text is null or s.target_warehouse_id = $4)
     )
     select id, shipment_code, product_id, warehouse_id, to_char(date, 'YYYY-MM-DD') as date, quantity_ton, to_char(eta, 'YYYY-MM-DD') as eta,
            to_char(expected_warehouse_date, 'YYYY-MM-DD') as expected_warehouse_date,
            to_char(expected_available_date, 'YYYY-MM-DD') as expected_available_date, status, remark, updated_at
     from scoped_shipments
     where date >= $2
       and date <= $3
     order by date, shipment_code, id`,
    inboundValues,
  )
  const inboundShipmentsByDate = new Map<string, Array<{
    id: string
    shipmentCode: string
    qtyTon: string
    inboundDate: string
    eta: string
    expectedWarehouseDate: string
    expectedAvailableDate: string
    status: string
    remark: string | null
  }>>()
  const inboundByDate = new Map<string, number>()
  const inboundByBucketDate = new Map<string, Map<string, number>>()
  for (const row of inboundRows.rows) {
    const date = dateOnly(row.date)
    addDailyQty(inboundByDate, date, toNumber(row.quantity_ton))
    const bucket = inboundByBucketDate.get(`${row.warehouse_id}::${row.product_id}`) ?? new Map<string, number>()
    inboundByBucketDate.set(`${row.warehouse_id}::${row.product_id}`, bucket)
    addDailyQty(bucket, date, toNumber(row.quantity_ton))
    addGroupedItem(inboundShipmentsByDate, date, {
      id: row.id,
      shipmentCode: row.shipment_code,
      qtyTon: toFixedTon(toNumber(row.quantity_ton)),
      inboundDate: date,
      eta: dateOnly(row.eta),
      expectedWarehouseDate: dateOnly(row.expected_warehouse_date),
      expectedAvailableDate: dateOnly(row.expected_available_date),
      status: row.status,
      remark: row.remark,
    })
  }

  const baselineByBucket = new Map(inventoryBaselines.map((row) => [`${row.warehouse_id}::${row.product_id}`, row]))
  const bucketKeys = new Set([
    ...baselineByBucket.keys(),
    ...plannedByBucketDate.keys(),
    ...ordersByBucketDate.keys(),
    ...inboundByBucketDate.keys(),
  ])
  const invalidBaselineReasons: string[] = []
  const bucketState = new Map<string, { balanceDate: string | null; balance: number | null; valid: boolean }>([...bucketKeys].map((key) => {
    const baseline = baselineByBucket.get(key)
    const balanceDate = baseline?.balance_date ?? null
    const valid = Boolean(baseline && hasUsableInventoryBaselineDate(balanceDate, today))
    if (!valid) {
      invalidBaselineReasons.push(!baseline
        ? '存在无当前库存余额的仓库 SKU，预计库存待确认'
        : !balanceDate || !isDateOnly(balanceDate)
          ? '库存余额日期缺失，预计库存待确认'
          : balanceDate > today
            ? '库存余额日期晚于观察日，预计库存待确认'
            : '库存余额日期早于可回放的 366 天上限，预计库存待确认')
    }
    return [key, { balanceDate, balance: valid ? toNumber(baseline!.qty) : null, valid }]
  }))
  for (const [key, state] of bucketState) {
    if (!state.valid || !state.balanceDate || state.balanceDate >= from) continue
    for (let date = addDays(state.balanceDate, 1); date < from; date = addDays(date, 1)) {
      state.balance! += inboundByBucketDate.get(key)?.get(date) ?? 0
      state.balance! -= (ordersByBucketDate.get(key)?.get(date) ?? 0) + (plannedByBucketDate.get(key)?.get(date) ?? 0)
    }
  }
  const allInventoryBucketsAvailable = bucketState.size > 0 && [...bucketState.values()].every((state) => state.valid)
  const openingInventoryQtyForResponse = hasCurrentShipmentSnapshot
    && allInventoryBucketsAvailable
    && [...bucketState.values()].every((state) => state.balanceDate! < from)
    ? [...bucketState.values()].reduce((sum, state) => sum + (state.balance ?? 0), 0)
    : null
  const points = dates.map((date) => {
    const activeKeys = [...bucketState.entries()]
      .filter(([, state]) => state.valid && state.balanceDate! < date)
      .map(([key]) => key)
    const balanceKeys = [...bucketState.entries()]
      .filter(([, state]) => state.valid && state.balanceDate! <= date)
      .map(([key]) => key)
    // Source rows remain visible even when a physical balance is missing; only
    // their derived inventory balance is unknown.  Known D buckets begin
    // contributing on D+1.
    const sourceKeys = [...bucketState.entries()]
      .filter(([, state]) => !state.valid || state.balanceDate! < date)
      .map(([key]) => key)
    // A date containing every bucket's physical D baseline remains known. Any
    // D+1 roll-forward requires a current transit snapshot, even when that
    // snapshot explicitly contains zero lines.
    const pointAvailable = allInventoryBucketsAvailable
      && balanceKeys.length === bucketState.size
      && (hasCurrentShipmentSnapshot || activeKeys.length === 0)
    const openingBalance = pointAvailable && activeKeys.length === bucketState.size
      ? balanceKeys.reduce((sum, key) => sum + (bucketState.get(key)?.balance ?? 0), 0)
      : null
    const inboundQty = sourceKeys.reduce((sum, key) => sum + (inboundByBucketDate.get(key)?.get(date) ?? 0), 0)
    const plannedQty = sourceKeys.reduce((sum, key) => sum + (plannedByBucketDate.get(key)?.get(date) ?? 0), 0)
    const customerOrderQty = sourceKeys.reduce((sum, key) => sum + (ordersByBucketDate.get(key)?.get(date) ?? 0), 0)
    const uncoveredPlannedQty = plannedQty
    const projectedDemandQty = customerOrderQty + uncoveredPlannedQty
    for (const key of activeKeys) {
      const state = bucketState.get(key)!
      state.balance! += inboundByBucketDate.get(key)?.get(date) ?? 0
      state.balance! -= (ordersByBucketDate.get(key)?.get(date) ?? 0) + (plannedByBucketDate.get(key)?.get(date) ?? 0)
    }
    const inventoryBalance = pointAvailable
      ? balanceKeys.reduce((sum, key) => sum + (bucketState.get(key)?.balance ?? 0), 0)
      : null
    const customerOrderQtyTon = toFixedTon(customerOrderQty)
    return {
      date,
      openingBalanceQtyTon: openingBalance === null ? null : toFixedTon(openingBalance),
      plannedQtyTon: toFixedTon(plannedQty),
      bufferedPlannedQtyTon: toFixedTon(sourceKeys.reduce((sum, key) => sum + (bufferedByBucketDate.get(key)?.get(date) ?? 0), 0)),
      customerOrderQtyTon,
      actualPickupQtyTon: customerOrderQtyTon,
      uncoveredPlannedQtyTon: toFixedTon(uncoveredPlannedQty),
      projectedDemandQtyTon: toFixedTon(projectedDemandQty),
      inboundQtyTon: hasCurrentShipmentSnapshot ? toFixedTon(inboundQty) : null,
      inboundShipments: inboundShipmentsByDate.get(date) ?? [],
      customerOrders: customerOrdersByDate.get(date) ?? [],
      netChangeQtyTon: hasCurrentShipmentSnapshot ? toFixedTon(inboundQty - projectedDemandQty) : null,
      inventoryBalanceQtyTon: inventoryBalance === null ? null : toFixedTon(inventoryBalance),
      isInventoryBaseline: [...bucketState.values()].some((state) => state.valid && state.balanceDate === date),
    }
  })

  return {
    productId,
    customerId,
    warehouseId,
    planModel,
    planModelLabel: planModelLabel(planModel),
    from,
    to,
    openingInventoryQtyTon: openingInventoryQtyForResponse === null ? null : toFixedTon(openingInventoryQtyForResponse),
    planScenario: {},
    inventoryBalanceDate: currentInventoryDate,
    inventoryBalanceDates: inventoryBaselines.map((row) => ({ warehouseId: row.warehouse_id, productId: row.product_id, balanceDate: row.balance_date })),
    projectionStartDate: allInventoryBucketsAvailable && hasCurrentShipmentSnapshot ? forecastStart : null,
    transitSnapshotAvailable: hasCurrentShipmentSnapshot,
    openingInventoryWarning: invalidBaselineReasons[0] ?? (!hasCurrentShipmentSnapshot
      ? '缺少当前在途快照，预计到货及预测库存余额待确认'
      : [...bucketState.values()].some((state) => state.balanceDate! < today)
      ? '库存余额已按当前计划、订单和在途从 D+1 回放至查询起点，中间为估算，不是历史事实'
      : null),
    points,
  }
}
