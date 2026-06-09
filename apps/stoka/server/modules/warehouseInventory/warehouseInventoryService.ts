import { addDays, dateOnly, isDateOnly, today as currentDate } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { planSubstitutableAllocation, type SubstitutionDemandInput, type SubstitutionSupplyInput } from '../substitution/substitutionPlanner.js'

type ProductRow = {
  id: string
  product_code: string
  product_name: string
  product_family: string
  is_substitutable: boolean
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
  product_family: string
  is_substitutable: boolean
  substitution_priority: number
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
}

type ShipmentRow = {
  id: string
  warehouse_id: string
  product_id: string
  quantity_ton: string
  available_date: unknown
}

type DemandRow = {
  id: string
  customer_id: string
  warehouse_id: string
  product_id: string
  demand_date: unknown
  buffered_qty_ton: string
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
  isSubstitutable: boolean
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
  riskLevel: 'critical' | 'warning' | 'ok'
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

function customerFamilyKey(customerId: string, productFamily: string) {
  return `${customerId}::${productFamily}`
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
  productById: Map<string, ProductRow>
  acceptedByCustomerFamily: Map<string, string[]>
  explicitByCustomerProduct: Map<string, string[]>
}) {
  const explicit = input.explicitByCustomerProduct.get(`${input.customerId}::${input.productId}`)
  if (explicit) {
    return [input.productId, ...explicit]
  }
  const product = input.productById.get(input.productId)
  if (!product) return [input.productId]
  const accepted = input.acceptedByCustomerFamily.get(customerFamilyKey(input.customerId, product.product_family)) ?? []
  return accepted.includes(input.productId) ? accepted : [input.productId]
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

function riskSortValue(riskLevel: 'critical' | 'warning' | 'ok') {
  return { critical: 0, warning: 1, ok: 2 }[riskLevel]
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

function buildPoolRows(rows: WarehouseInventorySkuRow[]) {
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
    const riskLevel: WarehouseInventorySkuRow['riskLevel'] = currentShortageQtyTon > 0
      ? 'critical'
      : futureShortageQtyTon > 0
        ? 'warning'
        : 'ok'
    const nearestShortageDate = earliestDate(sortedSkuRows.map((row) => row.nearestShortageDate))
    const demandCustomers = mergeDemandCustomers(sortedSkuRows)
    const affectedCustomers = demandCustomers.filter((customer) => toNumber(customer.shortageQtyTon) > 0)
    const productLabels = sortedSkuRows.map((row) => `${row.productName} / ${row.productCode}`)
    const acceptedCoverageProductIds = [...new Set(affectedCustomers.flatMap((customer) => customer.acceptedProductIds))]
      .filter((productId) => sortedSkuRows.some((row) => row.productId === productId && row.isSubstitutable))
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
      suggestedAction: nearestShortageDate
        ? `${nearestShortageDate}前为${affectedNames || '受影响客户'}安排${first.productFamily}认可覆盖 SKU 入仓，预计缺口${toFixedTon(shortageQtyTon)}吨；认可覆盖：${acceptedCoverageProductLabels.join('、') || '无'}。`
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
    okCount: pools.filter((row) => row.riskLevel === 'ok').length,
    currentShortageQtyTon: toFixedTon(pools.reduce((sum, row) => sum + toNumber(row.currentShortageQtyTon), 0)),
    futureShortageQtyTon: toFixedTon(pools.reduce((sum, row) => sum + toNumber(row.futureShortageQtyTon), 0)),
    earliestShortageDate: earliestDate(pools.map((row) => row.nearestShortageDate)),
    affectedCustomerCount: affectedCustomerIds.size,
  }
}

export async function getWarehouseInventoryOverview(
  pool: Queryable,
  options: { today?: unknown; horizonDays?: unknown; customerIds?: unknown } = {},
) {
  const today = optionDate(options.today)
  const horizonEnd = addDays(today, optionHorizonDays(options.horizonDays) - 1)
  const scopedCustomerIds = Array.isArray(options.customerIds)
    ? options.customerIds.map((value) => String(value)).filter(Boolean)
    : null
  const scopedCustomerSet = scopedCustomerIds ? new Set(scopedCustomerIds) : null
  const [products, warehouses, customers, bindings, substitutions, inventories, shipments, demands] = await Promise.all([
    pool.query<ProductRow>(
      `select id, product_code, product_name, product_family, is_substitutable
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
              pcb.product_id,
              p.product_family,
              pcb.is_substitutable,
              pcb.substitution_priority
       from product_customer_bindings pcb
       join products p on p.id = pcb.product_id and p.status = 'active'
       join customers c on c.id = pcb.customer_id
       order by pcb.customer_id, p.product_family, pcb.substitution_priority, pcb.product_id`,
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
       join product_customer_bindings substitute_binding
         on substitute_binding.customer_id = pcs.customer_id
        and substitute_binding.product_id = pcs.substitute_product_id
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
              i.allocated_qty_ton, i.frozen_qty_ton, i.safety_stock_qty_ton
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
              coalesce(s.expected_warehouse_date, s.expected_available_date) as available_date
       from shipments s
       join products p on p.id = s.product_id and p.status = 'active'
       join warehouses w on w.id = s.target_warehouse_id and w.status = 'active'
       where s.status not in ('cancelled', 'deleted')
         and coalesce(s.expected_warehouse_date, s.expected_available_date) <= $1
       order by available_date, s.product_id, s.id`,
      [horizonEnd],
    ),
    pool.query<DemandRow>(
      `select s.id,
              s.customer_id,
              s.warehouse_id,
              s.product_id,
              p.plan_start_date as demand_date,
              s.buffered_qty_ton
       from customer_plan_splits s
       join customer_plans p on p.id = s.plan_id and p.status = 'active'
       join products product on product.id = s.product_id and product.status = 'active'
       join warehouses w on w.id = s.warehouse_id and w.status = 'active'
       join customers c on c.id = s.customer_id
       join product_customer_bindings pcb on pcb.customer_id = s.customer_id and pcb.product_id = s.product_id
       where p.plan_start_date >= $1
         and p.plan_start_date <= $2
       order by p.plan_start_date, s.customer_id, s.warehouse_id, s.product_id, s.id`,
      [today, horizonEnd],
    ),
  ])

  const productById = new Map(products.rows.map((product) => [product.id, product]))
  const warehouseById = new Map(warehouses.rows.map((warehouse) => [warehouse.id, warehouse]))
  const customerById = new Map(customers.rows.map((customer) => [customer.id, customer]))
  const acceptedByCustomerFamily = new Map<string, string[]>()
  const explicitByCustomerProduct = new Map<string, string[]>()
  const acceptedCustomersByProduct = new Map<string, Set<string>>()
  const substitutableProductIds = new Set<string>()
  for (const substitution of substitutions.rows.filter((row) => !scopedCustomerSet || scopedCustomerSet.has(row.customer_id))) {
    const key = `${substitution.customer_id}::${substitution.product_id}`
    explicitByCustomerProduct.set(key, [
      ...(explicitByCustomerProduct.get(key) ?? []),
      substitution.substitute_product_id,
    ])
    substitutableProductIds.add(substitution.substitute_product_id)
  }
  for (const binding of bindings.rows.filter((row) => !scopedCustomerSet || scopedCustomerSet.has(row.customer_id))) {
    const customerIds = acceptedCustomersByProduct.get(binding.product_id) ?? new Set<string>()
    customerIds.add(binding.customer_id)
    acceptedCustomersByProduct.set(binding.product_id, customerIds)
    if (!binding.is_substitutable) continue
    substitutableProductIds.add(binding.product_id)
    const key = customerFamilyKey(binding.customer_id, binding.product_family)
    acceptedByCustomerFamily.set(key, [...(acceptedByCustomerFamily.get(key) ?? []), binding.product_id])
  }

  const metrics = new Map<string, ProductMetric>()
  const rowKeys = new Set<string>()
  const supplies: SubstitutionSupplyInput[] = []
  for (const inventory of inventories.rows) {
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
    supplies.push({
      sourceId: inventory.id,
      sourceType: 'current_inventory',
      warehouseId: inventory.warehouse_id,
      productId: inventory.product_id,
      productFamily: product.product_family,
      availableDate: today,
      qtyTon: toNumber(inventory.available_qty_ton),
    })
  }

  for (const shipment of shipments.rows) {
    const product = productById.get(shipment.product_id)
    if (!product) continue
    const availableDate = dateOnly(shipment.available_date)
    const key = productKey(shipment.warehouse_id, shipment.product_id)
    rowKeys.add(key)
    addMetric(metrics, key, (metric) => {
      metric.futureInboundQtyTon += toNumber(shipment.quantity_ton)
    })
    supplies.push({
      sourceId: shipment.id,
      sourceType: 'shipment',
      warehouseId: shipment.warehouse_id,
      productId: shipment.product_id,
      productFamily: product.product_family,
      availableDate,
      qtyTon: toNumber(shipment.quantity_ton),
    })
  }

  const plannerDemands: SubstitutionDemandInput[] = []
  for (const demand of demands.rows.filter((row) => !scopedCustomerSet || scopedCustomerSet.has(row.customer_id))) {
    const product = productById.get(demand.product_id)
    if (!product) continue
    rowKeys.add(productKey(demand.warehouse_id, demand.product_id))
    plannerDemands.push({
      id: demand.id,
      customerId: demand.customer_id,
      warehouseId: demand.warehouse_id,
      requestedProductId: demand.product_id,
      productFamily: product.product_family,
      demandDate: dateOnly(demand.demand_date),
      qtyTon: toNumber(demand.buffered_qty_ton),
      acceptedProductIds: acceptedProductIdsFor({
        customerId: demand.customer_id,
        productId: demand.product_id,
        productById,
        acceptedByCustomerFamily,
        explicitByCustomerProduct,
      }),
    })
  }

  const planned = planSubstitutableAllocation({ today, supplies, demands: plannerDemands })
  const demandCustomersByKey = new Map<string, Map<string, DemandCustomerMetric>>()
  for (const result of planned.demandResults) {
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
    const shortages = planned.shortages.filter((shortage) =>
      shortage.warehouseId === warehouseId && shortage.requestedProductId === productId,
    )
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
    const riskLevel = currentShortageQtyTon > 0 ? 'critical' : futureShortageQtyTon > 0 ? 'warning' : 'ok'
    return {
      warehouseId,
      warehouseCode: warehouse?.warehouse_code ?? warehouseId,
      warehouseName: warehouse?.warehouse_name ?? warehouseId,
      productId,
      productCode: product?.product_code ?? productId,
      productName: product?.product_name ?? productId,
      productFamily: product?.product_family ?? productId,
      isSubstitutable: substitutableProductIds.has(productId),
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
      suggestedAction: nearestShortage
        ? `${nearestShortage.demandDate}前为${nearestCustomer?.customer_name ?? nearestShortage.customerId}补足${toFixedTon(nearestShortage.shortageQtyTon)}吨，优先安排同类认可产品入仓。`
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
  const pools = buildPoolRows(rows)
  return { today, horizonEnd, summary: buildSummary(pools), pools, rows }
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

export async function getForecastWarningsForCustomerPlan(
  pool: Queryable,
  plan: SavedCustomerPlan,
  options: { today?: unknown; horizonDays?: unknown } = {},
) {
  const overview = await getWarehouseInventoryOverview(pool, {
    today: options.today,
    horizonDays: options.horizonDays ?? 180,
  })
  const warnings = []
  const splitKeys = new Set(
    (plan.splits ?? []).map((split) => productKey(String(split.warehouseId ?? split.mappedWarehouseId ?? ''), String(split.productId ?? plan.productId))),
  )
  for (const row of overview.rows) {
    if (!splitKeys.has(productKey(row.warehouseId, row.productId))) continue
    const demandCustomer = row.demandCustomers.find((customer) => customer.customerId === plan.customerId)
    if (!demandCustomer || Number(demandCustomer.shortageQtyTon) <= 0) continue
    warnings.push({
      planId: plan.id,
      customerId: plan.customerId,
      customerName: demandCustomer.customerName,
      warehouseId: row.warehouseId,
      warehouseName: row.warehouseName,
      productId: row.productId,
      productName: row.productName,
      productFamily: row.productFamily,
      riskLevel: demandCustomer.nearestShortageDate && demandCustomer.nearestShortageDate <= overview.today ? 'critical' : 'warning',
      shortageDate: demandCustomer.nearestShortageDate ?? row.nearestShortageDate,
      latestWarehouseDate: demandCustomer.nearestShortageDate ?? row.nearestShortageDate,
      requiredQtyTon: demandCustomer.requiredQtyTon,
      allocatedQtyTon: demandCustomer.allocatedQtyTon,
      shortageQtyTon: demandCustomer.shortageQtyTon,
      suggestedProductIds: demandCustomer.acceptedProductIds,
      suggestedAction: `${demandCustomer.nearestShortageDate ?? row.nearestShortageDate ?? '预测窗口内'}前安排${row.productFamily}认可 SKU 入仓，预计缺口${demandCustomer.shortageQtyTon}吨。`,
    })
  }
  warnings.sort((left, right) => {
    const leftDate = left.shortageDate ?? '9999-12-31'
    const rightDate = right.shortageDate ?? '9999-12-31'
    if (leftDate !== rightDate) return leftDate.localeCompare(rightDate)
    return left.productId.localeCompare(right.productId)
  })
  return warnings
}
