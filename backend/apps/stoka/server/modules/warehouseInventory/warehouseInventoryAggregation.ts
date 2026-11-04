import { toFixedTon, toNumber } from '../../shared/numbers.js'

export type DemandCustomerMetric = {
  customerId: string
  requiredQtyTon: number
  allocatedQtyTon: number
  shortageQtyTon: number
  nearestShortageDate: string | null
  acceptedProductIds: Set<string>
}

export type WarehouseInventorySkuRow = {
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  productId: string
  productCode: string
  productName: string
  productFamily: string
  /** Confirmed Feishu inventory fact. Null means this SKU has no current fact. */
  currentInventoryQtyTon: string | null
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

export function productFamilyKey(warehouseId: string, productFamily: string) {
  return `${warehouseId}::${productFamily}`
}

export function riskSortValue(riskLevel: 'critical' | 'warning' | 'unknown' | 'ok') {
  return { critical: 0, warning: 1, unknown: 2, ok: 3 }[riskLevel]
}

export function mergeCustomerList(rows: WarehouseInventorySkuRow[], field: 'acceptedCustomers') {
  const customers = new Map<string, string>()
  for (const row of rows) {
    for (const customer of row[field]) customers.set(customer.customerId, customer.customerName)
  }
  return [...customers.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([customerId, customerName]) => ({ customerId, customerName }))
}

export function mergeDemandCustomers(rows: WarehouseInventorySkuRow[]) {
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

export function earliestDate(values: Array<string | null>) {
  return values.filter((value): value is string => Boolean(value)).sort()[0] ?? null
}

export function buildPoolRows(rows: WarehouseInventorySkuRow[], hasCurrentShipmentSnapshot: boolean) {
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
    const currentInventoryQtyTon = sortedSkuRows.every((row) => row.currentInventoryQtyTon !== null)
      ? toFixedTon(sortedSkuRows.reduce((sum, row) => sum + toNumber(row.currentInventoryQtyTon), 0))
      : null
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
      currentInventoryQtyTon,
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
        ? `${nearestShortageDate}前为${affectedNames || '受影响客户'}安排对应 SKU 的船期或人工调整，预计缺口${toFixedTon(shortageQtyTon)}吨；涉及 SKU：${acceptedCoverageProductLabels.join('、') || '无'}。`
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

export function buildSummary(pools: ReturnType<typeof buildPoolRows>) {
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
