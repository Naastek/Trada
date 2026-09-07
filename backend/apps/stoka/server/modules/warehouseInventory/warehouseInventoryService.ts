import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { addDays, dateOnly, daysBetween, isDateOnly, startOfIsoWeek, today as currentDate } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { expandPlanSupplyDemands, listPlanSupplyInputs, parsePlanModel, planModelLabel } from '../customerPlan/customerPlanService.js'
import { listOrderCoverageOrders } from '../actualPickup/actualPickupService.js'
import {
  clipPlanSupplyInputsAfterInventoryBalance,
  filterOrdersAfterInventoryBalance,
  inventoryBalanceDateByBucket,
  replayEffectiveInventoryBaseline,
  type DatedInventoryInput,
} from '../calculation/effectiveInventoryBaseline.js'
import type { CustomerOrderInput, DemandInput, ShipmentInput } from '../calculation/calculationTypes.js'
import { simulateSharedSupplyTimeline } from '../calculation/calculationEngine.js'

type ProductRow = {
  id: string
  product_code: string
  product_name: string
  product_family: string
}

type WarehouseRow = {
  id: string
  warehouse_code: string
  warehouse_name: string
}

type CustomerRow = {
  id: string
  customer_name: string
}

type BindingRow = {
  customer_id: string
  product_id: string
}

type InventoryRow = {
  id: string
  warehouse_id: string
  product_id: string
  on_hand_qty_ton: string
  available_qty_ton: string
  allocated_qty_ton: string
  frozen_qty_ton: string
  safety_stock_qty_ton: string
  balance_date: unknown
}

type ShipmentRow = {
  id: string
  warehouse_id: string
  product_id: string
  quantity_ton: string
  available_date: unknown
}

type ProductMetric = {
  currentOnHandQtyTon: number
  currentAvailableQtyTon: number
  currentAllocatedQtyTon: number
  frozenQtyTon: number
  safetyStockQtyTon: number
  futureInboundQtyTon: number
}

type DemandCustomerMetric = {
  customerId: string
  requiredQtyTon: number
  allocatedQtyTon: number
  shortageQtyTon: number
  nearestShortageDate: string | null
  acceptedProductIds: Set<string>
}

type WarehouseInventorySkuRow = {
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  productId: string
  productCode: string
  productName: string
  productFamily: string
  currentOnHandQtyTon: string
  currentAvailableQtyTon: string
  currentAllocatedQtyTon: string
  frozenQtyTon: string
  safetyStockQtyTon: string
  futureInboundQtyTon: string
  currentShortageQtyTon: string
  futureShortageQtyTon: string
  nearestShortageDate: string | null
  nearestShortageCustomerId: string | null
  nearestShortageCustomerName: string | null
  riskLevel: 'critical' | 'warning' | 'unknown' | 'ok'
  forecastKnown: boolean
  acceptedCustomers: Array<{ customerId: string; customerName: string }>
  demandCustomers: Array<{
    customerId: string
    customerName: string
    requiredQtyTon: string
    allocatedQtyTon: string
    shortageQtyTon: string
    nearestShortageDate: string | null
    acceptedProductIds: string[]
  }>
  suggestedAction: string
}

function optionDate(value: unknown): string {
  return isDateOnly(value) ? value : currentDate()
}

function optionHorizonDays(value: unknown): number {
  const parsed = Number(value ?? 90)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
    badRequest('horizonDays 必须是 1 到 365 之间的整数')
  }
  return parsed
}

function productKey(warehouseId: string, productId: string) {
  return `${warehouseId}::${productId}`
}

function productFamilyKey(warehouseId: string, productFamily: string) {
  return `${warehouseId}::${productFamily}`
}

function blankMetrics(): ProductMetric {
  return {
    currentOnHandQtyTon: 0,
    currentAvailableQtyTon: 0,
    currentAllocatedQtyTon: 0,
    frozenQtyTon: 0,
    safetyStockQtyTon: 0,
    futureInboundQtyTon: 0,
  }
}

function addMetric(metrics: Map<string, ProductMetric>, key: string, updater: (metric: ProductMetric) => void) {
  const metric = metrics.get(key) ?? blankMetrics()
  updater(metric)
  metrics.set(key, metric)
}

function acceptedProductIdsFor(input: {
  customerId: string
  productId: string
  explicitByCustomerProduct: Map<string, string[]>
}) {
  const explicit = input.explicitByCustomerProduct.get(`${input.customerId}::${input.productId}`)
  if (explicit) {
    return [input.productId, ...explicit]
  }
  return [input.productId]
}

function addDemandCustomer(
  demandCustomers: Map<string, DemandCustomerMetric>,
  customerId: string,
  acceptedProductIds: string[],
  requiredQtyTon: number,
  allocatedQtyTon: number,
  shortageQtyTon: number,
  demandDate: string,
) {
  const current = demandCustomers.get(customerId) ?? {
    customerId,
    requiredQtyTon: 0,
    allocatedQtyTon: 0,
    shortageQtyTon: 0,
    nearestShortageDate: null,
    acceptedProductIds: new Set<string>(),
  }
  current.requiredQtyTon += requiredQtyTon
  current.allocatedQtyTon += allocatedQtyTon
  current.shortageQtyTon += shortageQtyTon
  if (shortageQtyTon > 0 && (!current.nearestShortageDate || demandDate < current.nearestShortageDate)) {
    current.nearestShortageDate = demandDate
  }
  acceptedProductIds.forEach((productId) => current.acceptedProductIds.add(productId))
  demandCustomers.set(customerId, current)
}

function riskSortValue(riskLevel: 'critical' | 'warning' | 'unknown' | 'ok') {
  return { critical: 0, warning: 1, unknown: 2, ok: 3 }[riskLevel]
}

function mergeCustomerList(rows: WarehouseInventorySkuRow[], field: 'acceptedCustomers') {
  const customers = new Map<string, string>()
  for (const row of rows) {
    for (const customer of row[field]) customers.set(customer.customerId, customer.customerName)
  }
  return [...customers.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([customerId, customerName]) => ({ customerId, customerName }))
}

function mergeDemandCustomers(rows: WarehouseInventorySkuRow[]) {
  const demandCustomers = new Map<string, DemandCustomerMetric & { customerName: string }>()
  for (const row of rows) {
    for (const customer of row.demandCustomers) {
      const current = demandCustomers.get(customer.customerId) ?? {
        customerId: customer.customerId,
        customerName: customer.customerName,
        requiredQtyTon: 0,
        allocatedQtyTon: 0,
        shortageQtyTon: 0,
        nearestShortageDate: null,
        acceptedProductIds: new Set<string>(),
      }
      current.requiredQtyTon += toNumber(customer.requiredQtyTon)
      current.allocatedQtyTon += toNumber(customer.allocatedQtyTon)
      current.shortageQtyTon += toNumber(customer.shortageQtyTon)
      if (
        customer.nearestShortageDate &&
        (!current.nearestShortageDate || customer.nearestShortageDate < current.nearestShortageDate)
      ) {
        current.nearestShortageDate = customer.nearestShortageDate
      }
      customer.acceptedProductIds.forEach((productId) => current.acceptedProductIds.add(productId))
      demandCustomers.set(customer.customerId, current)
    }
  }
  return [...demandCustomers.values()]
    .sort((left, right) => left.customerId.localeCompare(right.customerId))
    .map((customer) => ({
      customerId: customer.customerId,
      customerName: customer.customerName,
      requiredQtyTon: toFixedTon(customer.requiredQtyTon),
      allocatedQtyTon: toFixedTon(customer.allocatedQtyTon),
      shortageQtyTon: toFixedTon(customer.shortageQtyTon),
      nearestShortageDate: customer.nearestShortageDate,
      acceptedProductIds: [...customer.acceptedProductIds].sort(),
    }))
}

function earliestDate(values: Array<string | null>) {
  return values.filter((value): value is string => Boolean(value)).sort()[0] ?? null
}

function buildPoolRows(rows: WarehouseInventorySkuRow[], hasCurrentShipmentSnapshot: boolean) {
  const groups = new Map<string, WarehouseInventorySkuRow[]>()
  for (const row of rows) {
    const key = productFamilyKey(row.warehouseId, row.productFamily)
    groups.set(key, [...(groups.get(key) ?? []), row])
  }

  const pools = [...groups.values()].map((skuRows) => {
    const sortedSkuRows = [...skuRows].sort((left, right) => left.productCode.localeCompare(right.productCode))
    const first = sortedSkuRows[0]
    const currentShortageQtyTon = sortedSkuRows.reduce((sum, row) => sum + toNumber(row.currentShortageQtyTon), 0)
    const futureShortageQtyTon = sortedSkuRows.reduce((sum, row) => sum + toNumber(row.futureShortageQtyTon), 0)
    const forecastKnown = sortedSkuRows.every((row) => row.forecastKnown)
    const riskLevel: WarehouseInventorySkuRow['riskLevel'] = currentShortageQtyTon > 0
      ? 'critical'
      : futureShortageQtyTon > 0
        ? 'warning'
        : !forecastKnown
          ? 'unknown'
        : 'ok'
    const nearestShortageDate = earliestDate(sortedSkuRows.map((row) => row.nearestShortageDate))
    const demandCustomers = mergeDemandCustomers(sortedSkuRows)
    const affectedCustomers = demandCustomers.filter((customer) => toNumber(customer.shortageQtyTon) > 0)
    const productLabels = sortedSkuRows.map((row) => `${row.productName} / ${row.productCode}`)
    const acceptedCoverageProductIds = [...new Set(affectedCustomers.flatMap((customer) => customer.acceptedProductIds))]
      .filter((productId) => sortedSkuRows.some((row) => row.productId === productId))
      .sort((left, right) => {
        const leftProduct = sortedSkuRows.find((row) => row.productId === left)
        const rightProduct = sortedSkuRows.find((row) => row.productId === right)
        return String(leftProduct?.productCode ?? left).localeCompare(String(rightProduct?.productCode ?? right))
      })
    const acceptedCoverageProductLabels = acceptedCoverageProductIds.map((productId) => {
      const product = sortedSkuRows.find((row) => row.productId === productId)
      return product ? `${product.productName} / ${product.productCode}` : productId
    })
    const shortageQtyTon = currentShortageQtyTon + futureShortageQtyTon
    const affectedNames = affectedCustomers.map((customer) => customer.customerName).join('、')

    return {
      id: productFamilyKey(first.warehouseId, first.productFamily),
      warehouseId: first.warehouseId,
      warehouseCode: first.warehouseCode,
      warehouseName: first.warehouseName,
      productFamily: first.productFamily,
      productIds: sortedSkuRows.map((row) => row.productId),
      productLabels,
      acceptedCoverageProductIds,
      acceptedCoverageProductLabels,
      currentAvailableQtyTon: toFixedTon(sortedSkuRows.reduce((sum, row) => sum + toNumber(row.currentAvailableQtyTon), 0)),
      futureInboundQtyTon: toFixedTon(sortedSkuRows.reduce((sum, row) => sum + toNumber(row.futureInboundQtyTon), 0)),
      currentShortageQtyTon: toFixedTon(currentShortageQtyTon),
      futureShortageQtyTon: toFixedTon(futureShortageQtyTon),
      nearestShortageDate,
      riskLevel,
      acceptedCustomers: mergeCustomerList(sortedSkuRows, 'acceptedCustomers'),
      demandCustomers,
      demandCustomerCount: demandCustomers.length,
      affectedCustomerCount: affectedCustomers.length,
      skuRows: sortedSkuRows,
      forecastKnown,
      suggestedAction: !forecastKnown
        ? hasCurrentShipmentSnapshot
          ? '部分 SKU 的库存有效日期待确认，无法判断该产品系列的预测余额。'
          : '缺少当前在途快照，无法判断该产品系列的预测余额。'
        : nearestShortageDate
        ? `${nearestShortageDate}前为${affectedNames || '受影响客户'}安排${first.productFamily}备选覆盖 SKU 入仓，预计缺口${toFixedTon(shortageQtyTon)}吨；备选覆盖：${acceptedCoverageProductLabels.join('、') || '无'}。`
        : '当前至预测窗口内该产品系列库存满足已录入客户计划。',
    }
  })

  pools.sort((left, right) => {
    const riskDiff = riskSortValue(left.riskLevel) - riskSortValue(right.riskLevel)
    if (riskDiff !== 0) return riskDiff
    const leftDate = left.nearestShortageDate ?? '9999-12-31'
    const rightDate = right.nearestShortageDate ?? '9999-12-31'
    if (leftDate !== rightDate) return leftDate.localeCompare(rightDate)
    const shortageDiff = (
      toNumber(right.currentShortageQtyTon) + toNumber(right.futureShortageQtyTon)
    ) - (
      toNumber(left.currentShortageQtyTon) + toNumber(left.futureShortageQtyTon)
    )
    if (Math.abs(shortageDiff) > 0.000001) return shortageDiff
    if (left.warehouseCode !== right.warehouseCode) return left.warehouseCode.localeCompare(right.warehouseCode)
    return left.productFamily.localeCompare(right.productFamily)
  })

  return pools
}

function buildSummary(pools: ReturnType<typeof buildPoolRows>) {
  const affectedCustomerIds = new Set<string>()
  for (const pool of pools) {
    for (const customer of pool.demandCustomers) {
      if (toNumber(customer.shortageQtyTon) > 0) affectedCustomerIds.add(customer.customerId)
    }
  }
  return {
    currentShortageCount: pools.filter((row) => row.riskLevel === 'critical').length,
    futureShortageCount: pools.filter((row) => row.riskLevel === 'warning').length,
    unknownCount: pools.filter((row) => row.riskLevel === 'unknown').length,
    okCount: pools.filter((row) => row.riskLevel === 'ok').length,
    currentShortageQtyTon: toFixedTon(pools.reduce((sum, row) => sum + toNumber(row.currentShortageQtyTon), 0)),
    futureShortageQtyTon: toFixedTon(pools.reduce((sum, row) => sum + toNumber(row.futureShortageQtyTon), 0)),
    earliestShortageDate: earliestDate(pools.map((row) => row.nearestShortageDate)),
    affectedCustomerCount: affectedCustomerIds.size,
  }
}

export async function getWarehouseInventoryOverview(
  pool: Queryable,
  options: { today?: unknown; horizonDays?: unknown; customerIds?: unknown; planModel?: unknown } = {},
) {
  const today = optionDate(options.today)
  const planModel = parsePlanModel(options.planModel)
  const horizonEnd = addDays(today, optionHorizonDays(options.horizonDays) - 1)
  const scopedCustomerIds = Array.isArray(options.customerIds)
    ? options.customerIds.map((value) => String(value)).filter(Boolean)
    : null
  const scopedCustomerSet = scopedCustomerIds ? new Set(scopedCustomerIds) : null
  const [products, warehouses, customers, bindings, substitutions, inventories, shipments, planSupply, shipmentSnapshot] = await Promise.all([
    pool.query<ProductRow>(
      `select id, product_code, product_name, product_family
       from products
       where status = 'active'
       order by product_code`,
    ),
    pool.query<WarehouseRow>(
      `select id, warehouse_code, warehouse_name
       from warehouses
       where status = 'active'
       order by warehouse_code`,
    ),
    pool.query<CustomerRow>(
      `select id, customer_name
       from customers
       order by customer_code`,
    ),
    pool.query<BindingRow>(
      `select pcb.customer_id,
              pcb.product_id
       from product_customer_bindings pcb
       join products p on p.id = pcb.product_id and p.status = 'active'
       join customers c on c.id = pcb.customer_id
       order by pcb.customer_id, pcb.product_id`,
    ),
    pool.query<{
      customer_id: string
      product_id: string
      substitute_product_id: string
    }>(
      `select pcs.customer_id,
              pcs.product_id,
              pcs.substitute_product_id
       from product_customer_substitutions pcs
       join product_customer_bindings requested
         on requested.customer_id = pcs.customer_id
        and requested.product_id = pcs.product_id
       join products requested_product
         on requested_product.id = pcs.product_id
        and requested_product.status = 'active'
       join products substitute_product
         on substitute_product.id = pcs.substitute_product_id
        and substitute_product.status = 'active'
        and substitute_product.product_family = requested_product.product_family
       order by pcs.customer_id, pcs.product_id, pcs.substitution_priority, pcs.substitute_product_id`,
    ),
    pool.query<InventoryRow>(
      `select i.id, i.warehouse_id, i.product_id, i.on_hand_qty_ton, i.available_qty_ton,
              i.allocated_qty_ton, i.frozen_qty_ton, i.safety_stock_qty_ton,
              to_char(i.balance_date, 'YYYY-MM-DD') as balance_date
       from inventories i
       join products p on p.id = i.product_id and p.status = 'active'
       join warehouses w on w.id = i.warehouse_id and w.status = 'active'
       where i.status = 'normal'
       order by i.warehouse_id, i.product_id, i.id`,
    ),
    pool.query<ShipmentRow>(
      `select s.id,
              s.target_warehouse_id as warehouse_id,
              s.product_id,
              s.quantity_ton,
              to_char(coalesce(s.expected_warehouse_date, s.expected_available_date), 'YYYY-MM-DD') as available_date
       from ${weeklyShipmentSupplySql()} s
       join products p on p.id = s.product_id and p.status = 'active'
       join warehouses w on w.id = s.target_warehouse_id and w.status = 'active'
       where s.status not in ('cancelled', 'deleted')
         and coalesce(s.expected_warehouse_date, s.expected_available_date) <= $1
       order by available_date, s.product_id, s.id`,
      [horizonEnd],
    ),
    listPlanSupplyInputs(pool, { today, validOnly: true }),
    pool.query<{ id: string }>(
      `select id
       from shipment_schedule_snapshots
       where is_current = true
       limit 1`,
    ),
  ])
  const hasCurrentShipmentSnapshot = Boolean(shipmentSnapshot.rows[0])

  const productById = new Map(products.rows.map((product) => [product.id, product]))
  const warehouseById = new Map(warehouses.rows.map((warehouse) => [warehouse.id, warehouse]))
  const customerById = new Map(customers.rows.map((customer) => [customer.id, customer]))
  const explicitByCustomerProduct = new Map<string, string[]>()
  const acceptedCustomersByProduct = new Map<string, Set<string>>()
  for (const substitution of substitutions.rows.filter((row) => !scopedCustomerSet || scopedCustomerSet.has(row.customer_id))) {
    const key = `${substitution.customer_id}::${substitution.product_id}`
    explicitByCustomerProduct.set(key, [
      ...(explicitByCustomerProduct.get(key) ?? []),
      substitution.substitute_product_id,
    ])
  }
  for (const binding of bindings.rows.filter((row) => !scopedCustomerSet || scopedCustomerSet.has(row.customer_id))) {
    const customerIds = acceptedCustomersByProduct.get(binding.product_id) ?? new Set<string>()
    customerIds.add(binding.customer_id)
    acceptedCustomersByProduct.set(binding.product_id, customerIds)
  }
  const scopedAllowedProductIds = scopedCustomerSet
    ? new Set([
        ...bindings.rows
          .filter((row) => scopedCustomerSet.has(row.customer_id))
          .map((row) => row.product_id),
        ...substitutions.rows
          .filter((row) => scopedCustomerSet.has(row.customer_id))
          .map((row) => row.substitute_product_id),
      ])
    : null

  // `balance_date` is an end-of-day physical count. Keep the displayed current
  // quantities below as the recorded count, but build a separate, in-memory
  // planning baseline. A missing, malformed, or future date is deliberately
  // not allowed to become forecast supply.
  const datedInventories: DatedInventoryInput[] = inventories.rows.map((inventory) => {
    const product = productById.get(inventory.product_id)
    const onHandQtyTon = toNumber(inventory.on_hand_qty_ton)
    const allocatedQtyTon = toNumber(inventory.allocated_qty_ton)
    const frozenQtyTon = toNumber(inventory.frozen_qty_ton)
    return {
      id: inventory.id,
      warehouseId: inventory.warehouse_id,
      productId: inventory.product_id,
      productFamily: product?.product_family ?? inventory.product_id,
      balanceDate: inventory.balance_date == null ? null : dateOnly(inventory.balance_date),
      // A recorded over-allocation is a real planning debt. Preserve it so
      // later arrivals repay the debt before they can cover new demand.
      availableQtyTon: onHandQtyTon - allocatedQtyTon - frozenQtyTon,
      onHandQtyTon,
      allocatedQtyTon,
      frozenQtyTon,
      safetyStockQtyTon: toNumber(inventory.safety_stock_qty_ton),
    }
  })
  const rawShipmentInputs: ShipmentInput[] = shipments.rows.map((shipment) => {
    const product = productById.get(shipment.product_id)
    return {
      id: shipment.id,
      warehouseId: shipment.warehouse_id,
      productId: shipment.product_id,
      productFamily: product?.product_family ?? shipment.product_id,
      expectedAvailableDate: dateOnly(shipment.available_date),
      quantityTon: toNumber(shipment.quantity_ton),
    }
  })
  const balanceDates = inventoryBalanceDateByBucket(datedInventories, today)
  const validBucketKeys = new Set(balanceDates.keys())
  const replayStart = datedInventories
    .map((inventory) => inventory.balanceDate)
    .filter((value): value is string => Boolean(
      value && isDateOnly(value) && value < today && daysBetween(value, today) <= 366,
    ))
    .map((value) => addDays(value, 1))
    .sort()[0]
  const replayEnd = addDays(today, -1)
  const historicalOrders = replayStart
    ? await listOrderCoverageOrders(pool, { today: replayStart, to: replayEnd })
    : []
  const historicalPlanRows = replayStart
    ? await listPlanSupplyInputs(pool, { today: replayStart, to: replayEnd, validOnly: true })
    : []
  const historicalPlanDemands = expandPlanSupplyDemands(
    clipPlanSupplyInputsAfterInventoryBalance(historicalPlanRows, datedInventories, today),
    planModel,
    { outputFrom: replayStart, outputTo: replayEnd },
  ).filter((point) => validBucketKeys.has(productKey(point.warehouseId, point.productId))).map((point): DemandInput => ({
    id: point.demandId,
    customerId: point.customerId,
    warehouseId: point.warehouseId,
    productId: point.productId,
    productFamily: productById.get(point.productId)?.product_family ?? point.productId,
    acceptedProductIds: acceptedProductIdsFor({
      customerId: point.customerId,
      productId: point.productId,
      explicitByCustomerProduct,
    }),
    demandDate: point.demandDate,
    quantityTon: point.bufferedQtyTon,
    safetyStockRatio: 0,
  }))
  const effectiveBaseline = replayEffectiveInventoryBaseline({
    runDate: today,
    inventories: datedInventories,
    shipments: rawShipmentInputs.filter((shipment) => validBucketKeys.has(productKey(shipment.warehouseId, shipment.productId))),
    historicalOrders: historicalOrders
      .filter((order) => validBucketKeys.has(productKey(order.warehouseId, order.productId)))
      .map((order): CustomerOrderInput => ({ ...order })),
    historicalPlanDemands,
  })
  const tomorrow = addDays(today, 1)
  const forecastStartFor = (warehouseId: string, productId: string) => {
    const balanceDate = balanceDates.get(productKey(warehouseId, productId))
    if (!balanceDate) return tomorrow
    return balanceDate < today ? today : tomorrow
  }
  const futureOrders = filterOrdersAfterInventoryBalance(
    await listOrderCoverageOrders(pool, { today, to: horizonEnd }),
    datedInventories,
    today,
  )
    .filter((order) => validBucketKeys.has(productKey(order.warehouseId, order.productId)))
    .filter((order) => !scopedCustomerSet || scopedCustomerSet.has(order.customerId))

  const metrics = new Map<string, ProductMetric>()
  const rowKeys = new Set<string>()
  for (const inventory of inventories.rows) {
    if (scopedAllowedProductIds && !scopedAllowedProductIds.has(inventory.product_id)) continue
    const product = productById.get(inventory.product_id)
    if (!product) continue
    const key = productKey(inventory.warehouse_id, inventory.product_id)
    rowKeys.add(key)
    addMetric(metrics, key, (metric) => {
      metric.currentOnHandQtyTon += toNumber(inventory.on_hand_qty_ton)
      metric.currentAvailableQtyTon += toNumber(inventory.available_qty_ton)
      metric.currentAllocatedQtyTon += toNumber(inventory.allocated_qty_ton)
      metric.frozenQtyTon += toNumber(inventory.frozen_qty_ton)
      metric.safetyStockQtyTon += toNumber(inventory.safety_stock_qty_ton)
    })
  }

  for (const shipment of shipments.rows) {
    if (scopedAllowedProductIds && !scopedAllowedProductIds.has(shipment.product_id)) continue
    const product = productById.get(shipment.product_id)
    if (!product) continue
    const availableDate = dateOnly(shipment.available_date)
    const key = productKey(shipment.warehouse_id, shipment.product_id)
    rowKeys.add(key)
    if (
      validBucketKeys.has(key) &&
      availableDate >= forecastStartFor(shipment.warehouse_id, shipment.product_id)
    ) {
      addMetric(metrics, key, (metric) => {
        metric.futureInboundQtyTon += toNumber(shipment.quantity_ton)
      })
    }
  }

  // The replay ends at yesterday. An older D baseline can therefore join
  // today's timeline; only a D=today physical count waits until tomorrow.
  // Represent positive balances as dated arrivals so the shared simulation
  // can honor that boundary independently for every warehouse/SKU.
  const baselineSupplies: ShipmentInput[] = effectiveBaseline.inventories
    .filter((inventory) => inventory.availableQtyTon > 0)
    .map((inventory) => ({
      id: `effective-balance:${inventory.id}`,
      warehouseId: inventory.warehouseId,
      productId: inventory.productId,
      productFamily: inventory.productFamily ?? inventory.productId,
      expectedAvailableDate: forecastStartFor(inventory.warehouseId, inventory.productId),
      quantityTon: inventory.availableQtyTon,
    }))
  const negativeBaselines = effectiveBaseline.inventories
    .filter((inventory) => inventory.availableQtyTon < 0)
    .map((inventory) => ({
      ...inventory,
      availableQtyTon: inventory.availableQtyTon,
    }))
  const shipmentsForTimeline: ShipmentInput[] = [
    ...baselineSupplies,
    ...effectiveBaseline.shipments
      .filter((shipment) => (
        validBucketKeys.has(productKey(shipment.warehouseId, shipment.productId)) &&
        shipment.expectedAvailableDate >= forecastStartFor(shipment.warehouseId, shipment.productId)
        && shipment.expectedAvailableDate <= horizonEnd
      )),
  ]

  const plannerDemands: DemandInput[] = []
  const scopedPlanSupply = planSupply.filter((row) => !scopedCustomerSet || scopedCustomerSet.has(row.customerId))
  const futurePlanSupply = clipPlanSupplyInputsAfterInventoryBalance(
    scopedPlanSupply,
    datedInventories,
    today,
  )
  for (const point of expandPlanSupplyDemands(futurePlanSupply, planModel)) {
    if (point.demandDate > horizonEnd) continue
    if (!validBucketKeys.has(productKey(point.warehouseId, point.productId))) continue
    const product = productById.get(point.productId)
    if (!product) continue
    rowKeys.add(productKey(point.warehouseId, point.productId))
    plannerDemands.push({
      id: point.demandId,
      customerId: point.customerId,
      warehouseId: point.warehouseId,
      productId: point.productId,
      productFamily: product.product_family,
      demandDate: point.demandDate,
      quantityTon: point.bufferedQtyTon,
      acceptedProductIds: acceptedProductIdsFor({
        customerId: point.customerId,
        productId: point.productId,
        explicitByCustomerProduct,
      }),
      safetyStockRatio: 0,
    })
  }

  // With no current transit snapshot the inbound side is unknown. Preserve
  // physical inventory facts, but do not manufacture shortages from an
  // assumed zero-inbound timeline. A current snapshot with zero lines remains
  // an explicit, valid zero-inbound forecast.
  const planned = simulateSharedSupplyTimeline(hasCurrentShipmentSnapshot ? {
    today,
    inventories: negativeBaselines,
    shipments: shipmentsForTimeline,
    demands: plannerDemands,
    customerOrders: futureOrders.map((order): CustomerOrderInput => ({ ...order })),
  } : {
    today,
    inventories: [],
    shipments: [],
    demands: [],
    customerOrders: [],
  })
  const forecastResults = [...planned.orderResults, ...planned.demandResults]
  const demandCustomersByKey = new Map<string, Map<string, DemandCustomerMetric>>()
  for (const result of forecastResults) {
    const key = productKey(result.warehouseId, result.requestedProductId)
    const customersForRow = demandCustomersByKey.get(key) ?? new Map<string, DemandCustomerMetric>()
    addDemandCustomer(
      customersForRow,
      result.customerId,
      result.acceptedProductIds,
      result.requiredQtyTon,
      result.allocatedQtyTon,
      result.shortageQtyTon,
      result.demandDate,
    )
    demandCustomersByKey.set(key, customersForRow)
  }

  const rows: WarehouseInventorySkuRow[] = [...rowKeys].map((key) => {
    const [warehouseId, productId] = key.split('::')
    const product = productById.get(productId)
    const warehouse = warehouseById.get(warehouseId)
    const metric = metrics.get(key) ?? blankMetrics()
    const forecastKnown = hasCurrentShipmentSnapshot && validBucketKeys.has(key)
    const shortages = forecastResults.filter((shortage) => (
      shortage.shortageQtyTon > 0 &&
      shortage.warehouseId === warehouseId && shortage.requestedProductId === productId
    ))
    const currentShortageQtyTon = shortages
      .filter((shortage) => shortage.demandDate <= today)
      .reduce((sum, shortage) => sum + shortage.shortageQtyTon, 0)
    const futureShortageQtyTon = shortages
      .filter((shortage) => shortage.demandDate > today)
      .reduce((sum, shortage) => sum + shortage.shortageQtyTon, 0)
    const nearestShortage = shortages
      .sort((left, right) => {
        if (left.demandDate !== right.demandDate) return left.demandDate.localeCompare(right.demandDate)
        return left.customerId.localeCompare(right.customerId)
      })[0]
    const nearestCustomer = nearestShortage ? customerById.get(nearestShortage.customerId) : undefined
    const riskLevel: WarehouseInventorySkuRow['riskLevel'] = !forecastKnown
      ? 'unknown'
      : currentShortageQtyTon > 0
        ? 'critical'
        : futureShortageQtyTon > 0 ? 'warning' : 'ok'
    return {
      warehouseId,
      warehouseCode: warehouse?.warehouse_code ?? warehouseId,
      warehouseName: warehouse?.warehouse_name ?? warehouseId,
      productId,
      productCode: product?.product_code ?? productId,
      productName: product?.product_name ?? productId,
      productFamily: product?.product_family ?? productId,
      currentOnHandQtyTon: toFixedTon(metric.currentOnHandQtyTon),
      currentAvailableQtyTon: toFixedTon(metric.currentAvailableQtyTon),
      currentAllocatedQtyTon: toFixedTon(metric.currentAllocatedQtyTon),
      frozenQtyTon: toFixedTon(metric.frozenQtyTon),
      safetyStockQtyTon: toFixedTon(metric.safetyStockQtyTon),
      futureInboundQtyTon: toFixedTon(metric.futureInboundQtyTon),
      currentShortageQtyTon: toFixedTon(currentShortageQtyTon),
      futureShortageQtyTon: toFixedTon(futureShortageQtyTon),
      nearestShortageDate: nearestShortage?.demandDate ?? null,
      nearestShortageCustomerId: nearestShortage?.customerId ?? null,
      nearestShortageCustomerName: nearestCustomer?.customer_name ?? null,
      riskLevel,
      forecastKnown,
      acceptedCustomers: [...(acceptedCustomersByProduct.get(productId) ?? new Set<string>())]
        .sort()
        .map((customerId) => ({
          customerId,
          customerName: customerById.get(customerId)?.customer_name ?? customerId,
        })),
      demandCustomers: [...(demandCustomersByKey.get(key)?.values() ?? [])]
        .sort((left, right) => left.customerId.localeCompare(right.customerId))
        .map((customer) => ({
          customerId: customer.customerId,
          customerName: customerById.get(customer.customerId)?.customer_name ?? customer.customerId,
          requiredQtyTon: toFixedTon(customer.requiredQtyTon),
          allocatedQtyTon: toFixedTon(customer.allocatedQtyTon),
          shortageQtyTon: toFixedTon(customer.shortageQtyTon),
          nearestShortageDate: customer.nearestShortageDate,
          acceptedProductIds: [...customer.acceptedProductIds].sort(),
        })),
      suggestedAction: !forecastKnown
        ? hasCurrentShipmentSnapshot
          ? '库存有效日期待确认，无法判断该 SKU 的预测余额。'
          : '缺少当前在途快照，无法判断该 SKU 的预测余额。'
        : nearestShortage
        ? `${nearestShortage.demandDate}前为${nearestCustomer?.customer_name ?? nearestShortage.customerId}补足${toFixedTon(nearestShortage.shortageQtyTon)}吨，优先安排同类备选产品入仓。`
        : '当前至预测窗口内库存满足已录入客户计划。',
    }
  })

  rows.sort((left, right) => {
    if (left.warehouseCode !== right.warehouseCode) return left.warehouseCode.localeCompare(right.warehouseCode)
    if (left.riskLevel !== right.riskLevel) {
      return riskSortValue(left.riskLevel) - riskSortValue(right.riskLevel)
    }
    return left.productCode.localeCompare(right.productCode)
  })
  const pools = buildPoolRows(rows, hasCurrentShipmentSnapshot)
  return {
    today,
    horizonEnd,
    planModel,
    planModelLabel: planModelLabel(planModel),
    transitSnapshotAvailable: hasCurrentShipmentSnapshot,
    summary: buildSummary(pools),
    pools,
    rows,
  }
}

type SavedCustomerPlan = {
  id: string
  customerId: string
  productId: string
  splits?: Array<{
    warehouseId?: string
    mappedWarehouseId?: string
    productId?: string
  }>
}

type WarehouseInventoryOverviewResult = Awaited<ReturnType<typeof getWarehouseInventoryOverview>>
type WarehouseInventoryOverviewRow = WarehouseInventoryOverviewResult['rows'][number]
type WarehouseInventoryDemandCustomer = WarehouseInventoryOverviewRow['demandCustomers'][number]

function buildForecastWarningsForCustomerPlans(
  plans: SavedCustomerPlan[],
  overview: WarehouseInventoryOverviewResult,
) {
  const matches = new Map<string, {
    affectedPlanIds: string[]
    plan: SavedCustomerPlan
    row: WarehouseInventoryOverviewRow
    demandCustomer: WarehouseInventoryDemandCustomer
  }>()

  for (const plan of [...plans].sort((left, right) => left.id.localeCompare(right.id))) {
    const splitKeys = new Set(
      (plan.splits ?? []).map((split) => productKey(
        String(split.warehouseId ?? split.mappedWarehouseId ?? ''),
        String(split.productId ?? plan.productId),
      )),
    )
    for (const row of overview.rows) {
      if (!splitKeys.has(productKey(row.warehouseId, row.productId))) continue
      const demandCustomer = row.demandCustomers.find((customer) => customer.customerId === plan.customerId)
      if (!demandCustomer || Number(demandCustomer.shortageQtyTon) <= 0) continue
      const warningKey = `${plan.customerId}\u0000${row.warehouseId}\u0000${row.productId}`
      const existing = matches.get(warningKey)
      if (existing) {
        existing.affectedPlanIds.push(plan.id)
      } else {
        matches.set(warningKey, { affectedPlanIds: [plan.id], plan, row, demandCustomer })
      }
    }
  }

  const warnings = [...matches.values()].map(({ affectedPlanIds, plan, row, demandCustomer }) => ({
    planId: plan.id,
    affectedPlanIds,
    customerId: plan.customerId,
    customerName: demandCustomer.customerName,
    warehouseId: row.warehouseId,
    warehouseName: row.warehouseName,
    productId: row.productId,
    productName: row.productName,
    productFamily: row.productFamily,
    riskLevel: demandCustomer.nearestShortageDate && demandCustomer.nearestShortageDate <= overview.today ? 'critical' : 'warning',
    shortageDate: demandCustomer.nearestShortageDate ?? row.nearestShortageDate,
    latestWarehouseDate: demandCustomer.nearestShortageDate
      ? startOfIsoWeek(demandCustomer.nearestShortageDate)
      : row.nearestShortageDate
        ? startOfIsoWeek(row.nearestShortageDate)
        : null,
    requiredQtyTon: demandCustomer.requiredQtyTon,
    allocatedQtyTon: demandCustomer.allocatedQtyTon,
    shortageQtyTon: demandCustomer.shortageQtyTon,
    suggestedProductIds: demandCustomer.acceptedProductIds,
    suggestedAction: `${demandCustomer.nearestShortageDate ?? row.nearestShortageDate ?? '预测窗口内'}前安排${row.productFamily}备选 SKU 入仓，预计缺口${demandCustomer.shortageQtyTon}吨。`,
  }))
  warnings.sort((left, right) => {
    const leftDate = left.shortageDate ?? '9999-12-31'
    const rightDate = right.shortageDate ?? '9999-12-31'
    if (leftDate !== rightDate) return leftDate.localeCompare(rightDate)
    return left.warehouseId.localeCompare(right.warehouseId)
      || left.productId.localeCompare(right.productId)
      || left.customerId.localeCompare(right.customerId)
  })
  return warnings
}

export async function getForecastWarningsForCustomerPlans(
  pool: Queryable,
  plans: SavedCustomerPlan[],
  options: { today?: unknown; horizonDays?: unknown } = {},
) {
  if (!plans.length) return []
  const overview = await getWarehouseInventoryOverview(pool, {
    today: options.today,
    horizonDays: options.horizonDays ?? 180,
  })
  return buildForecastWarningsForCustomerPlans(plans, overview)
}

export async function getForecastWarningsForCustomerPlan(
  pool: Queryable,
  plan: SavedCustomerPlan,
  options: { today?: unknown; horizonDays?: unknown } = {},
) {
  return getForecastWarningsForCustomerPlans(pool, [plan], options)
}

function dateTimeIso(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(String(value))
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function sourceLabel(source: string) {
  if (/^shipment:.+:undo$/.test(source)) return '船期撤销库存录入'
  if (source.startsWith('shipment:')) return '船期录入库存'
  if (source === 'manual_date_correction') return '库存有效日期更正'
  if (source === 'manual_alignment') return '手动对齐'
  if (source === 'alignment') return '表格对齐'
  if (source === 'manual') return '库存录入'
  return source
}

function inFilter(column: string, params: unknown[], values: string[] | null) {
  if (values === null) return ''
  if (values.length === 0) return ' and false'
  const placeholders = values.map((_, index) => `$${params.length + index + 1}`).join(', ')
  params.push(...values)
  return ` and ${column} in (${placeholders})`
}

async function scopedProductIds(pool: Queryable, customerIds: string[] | null): Promise<Set<string> | null> {
  if (customerIds === null) return null
  if (customerIds.length === 0) return new Set()
  const placeholders = customerIds.map((_, index) => `$${index + 1}`).join(', ')
  const result = await pool.query<{ product_id: string }>(
    `select product_id
     from product_customer_bindings
     where customer_id in (${placeholders})
     union
     select substitute_product_id as product_id
     from product_customer_substitutions
     where customer_id in (${placeholders})`,
    customerIds,
  )
  return new Set(result.rows.map((row) => row.product_id))
}

function snapshotIdFromOperationValue(value: unknown): string | null {
  const parsed = typeof value === 'string'
    ? (() => {
      try {
        return JSON.parse(value) as unknown
      } catch {
        return null
      }
    })()
    : value
  if (!parsed || typeof parsed !== 'object' || !('inventorySnapshotId' in parsed)) return null
  const snapshotId = (parsed as { inventorySnapshotId?: unknown }).inventorySnapshotId
  return snapshotId === undefined || snapshotId === null ? null : String(snapshotId)
}

export async function getWarehouseInventoryHistory(
  pool: Queryable,
  warehouseId: string,
  options: { productId?: unknown; customerIds?: unknown } = {},
) {
  const productId = options.productId ? String(options.productId) : null
  const scopedCustomerIds = Array.isArray(options.customerIds)
    ? options.customerIds.map((value) => String(value)).filter(Boolean)
    : null
  const allowedProductIds = await scopedProductIds(pool, scopedCustomerIds)
  const scopedProducts = allowedProductIds ? [...allowedProductIds] : null
  const productParams: unknown[] = productId ? [productId] : []
  const productScopeFilter = productId ? inFilter('p.id', productParams, scopedProducts) : ''
  const confirmedParams: unknown[] = [warehouseId, productId]
  const confirmedScopeFilter = inFilter('snap.product_id', confirmedParams, scopedProducts)
  const expectedParams: unknown[] = [warehouseId, productId]
  const expectedScopeFilter = inFilter('s.product_id', expectedParams, scopedProducts)
  const warehouse = await pool.query<{ warehouse_name: string }>(
    `select warehouse_name from warehouses where id = $1`,
    [warehouseId],
  )
  const product = productId
    ? await pool.query<{ product_name: string }>(
      `select p.product_name
       from products p
       where p.id = $1
       ${productScopeFilter}`,
      productParams,
    )
    : { rows: [] as Array<{ product_name: string }> }
  const confirmed = await pool.query<{
    id: string
    product_id: string
    product_name: string
    on_hand_qty_ton: string
    allocated_qty_ton: string
    frozen_qty_ton: string
    balance_date: unknown
    snapshot_at: unknown
    source: string
    operator_id: string | null
    operator_name: string | null
    reason: string | null
    shipment_id: string | null
    shipment_code: string | null
    shipment_quantity_ton: string | null
  }>(
    `select snap.id,
            snap.product_id,
            p.product_name,
            snap.on_hand_qty_ton,
            snap.allocated_qty_ton,
            snap.frozen_qty_ton,
            snap.balance_date,
            snap.snapshot_at,
            snap.source,
            snap.operator_id,
            operator_user.display_name as operator_name,
            snap.reason,
            ship.id as shipment_id,
            ship.shipment_code,
            ship.quantity_ton as shipment_quantity_ton
     from inventory_snapshots snap
     join products p on p.id = snap.product_id
     left join users operator_user on operator_user.id = snap.operator_id
     left join shipments ship on snap.source in ('shipment:' || ship.id, 'shipment:' || ship.id || ':undo')
     where snap.warehouse_id = $1
       and ($2::text is null or snap.product_id = $2)
       and snap.superseded_at is null
       ${confirmedScopeFilter}
     order by coalesce(snap.balance_date, snap.snapshot_at::date), snap.snapshot_at, snap.id`,
    confirmedParams,
  )
  const expected = await pool.query<{
    id: string
    shipment_code: string
    product_id: string
    product_name: string
    quantity_ton: string
    expected_warehouse_date: unknown
    expected_available_date: unknown
    updated_at: unknown
  }>(
    `select s.id,
            s.shipment_code,
            s.product_id,
            p.product_name,
            s.quantity_ton,
            to_char(s.expected_warehouse_date, 'YYYY-MM-DD') as expected_warehouse_date,
            to_char(s.expected_available_date, 'YYYY-MM-DD') as expected_available_date,
            s.updated_at
     from ${weeklyShipmentSupplySql()} s
     join products p on p.id = s.product_id
     where s.target_warehouse_id = $1
       and ($2::text is null or s.product_id = $2)
       and s.status not in ('cancelled', 'deleted')
       and coalesce(s.expected_warehouse_date, s.expected_available_date) is not null
       ${expectedScopeFilter}
     order by coalesce(s.expected_warehouse_date, s.expected_available_date), s.shipment_code, s.id`,
    expectedParams,
  )
  const snapshotIds = new Set(confirmed.rows.map((row) => row.id))
  const operationReasonBySnapshotId = new Map<string, string>()
  if (snapshotIds.size > 0) {
    const reasonLogs = await pool.query<{ new_value: unknown; reason: string }>(
      `select new_value, reason
       from operation_logs
       where object_type = 'inventory'
         and reason is not null
       order by created_at desc, id desc`,
    )
    for (const log of reasonLogs.rows) {
      const snapshotId = snapshotIdFromOperationValue(log.new_value)
      if (snapshotId && snapshotIds.has(snapshotId) && !operationReasonBySnapshotId.has(snapshotId)) {
        operationReasonBySnapshotId.set(snapshotId, log.reason)
      }
    }
  }

  const points = [
    ...confirmed.rows.map((row) => {
      const onHand = toNumber(row.on_hand_qty_ton)
      const allocated = toNumber(row.allocated_qty_ton)
      const frozen = toNumber(row.frozen_qty_ton)
      return {
        id: row.id,
        kind: 'confirmed' as const,
        productId: row.product_id,
        productName: row.product_name,
        source: row.source,
        sourceLabel: sourceLabel(row.source),
        happenedAt: dateTimeIso(row.snapshot_at),
        effectiveDate: dateOnly(row.balance_date ?? row.snapshot_at),
        qtyTon: toFixedTon(row.shipment_quantity_ton ? toNumber(row.shipment_quantity_ton) : onHand),
        balanceQtyTon: toFixedTon(onHand),
        availableQtyTon: toFixedTon(Math.max(0, onHand - allocated - frozen)),
        operatorId: row.operator_id,
        operatorName: row.operator_name,
        reason: row.reason ?? operationReasonBySnapshotId.get(row.id) ?? null,
        shipmentId: row.shipment_id,
        shipmentCode: row.shipment_code,
      }
    }),
    ...expected.rows.map((row) => ({
      id: row.id,
      kind: 'expected' as const,
      productId: row.product_id,
      productName: row.product_name,
      source: `shipment:${row.id}`,
      sourceLabel: '预计船期入仓',
      happenedAt: dateTimeIso(row.updated_at),
      effectiveDate: dateOnly(row.expected_warehouse_date ?? row.expected_available_date),
      qtyTon: toFixedTon(toNumber(row.quantity_ton)),
      balanceQtyTon: null,
      availableQtyTon: null,
      operatorId: null,
      operatorName: null,
      reason: null,
      shipmentId: row.id,
      shipmentCode: row.shipment_code,
    })),
  ].sort((left, right) => {
    if (left.effectiveDate !== right.effectiveDate) return left.effectiveDate.localeCompare(right.effectiveDate)
    if (left.kind !== right.kind) return left.kind === 'confirmed' ? -1 : 1
    return left.id.localeCompare(right.id)
  })

  return {
    warehouseId,
    warehouseName: warehouse.rows[0]?.warehouse_name ?? warehouseId,
    productId,
    productName: product.rows[0]?.product_name ?? null,
    points,
  }
}
