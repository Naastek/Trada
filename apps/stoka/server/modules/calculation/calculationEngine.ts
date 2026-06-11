import { addDays, daysBetween } from '../../shared/dates.js'
import type {
  AllocationOutput,
  AlertOutput,
  AlertParams,
  CalculationInput,
  CalculationResult,
  CustomerOrderInput,
  DemandInput,
  InventoryInput,
  ReplenishmentRequirementOutput,
  ShipmentInput,
  ShortageOutput,
} from './calculationTypes.js'
import { planSubstitutableAllocation, type SubstitutionAllocationLine } from '../substitution/substitutionPlanner.js'

const defaultAlertParams: AlertParams = {
  p0LeadDays: 7,
  p1LeadDays: 14,
  p2LeadDays: 30,
  runwayWarningDays: 14,
  runwayCriticalDays: 7,
  overstockDosThresholdDays: 60,
  shipmentDelayWarnDays: 5,
}

export function calculateCurrentAvailableInventory(input: {
  onHandQtyTon: number
  allocatedQtyTon: number
  safetyStockQtyTon: number
}): number {
  return input.onHandQtyTon - input.allocatedQtyTon - input.safetyStockQtyTon
}

export function sortDemandsForAllocation(demands: DemandInput[]): DemandInput[] {
  return [...demands].sort((a, b) => {
    if (a.demandDate !== b.demandDate) return a.demandDate.localeCompare(b.demandDate)
    return a.id.localeCompare(b.id)
  })
}

function riskLevel(today: string, date: string, params: AlertParams): 'P0' | 'P1' | 'P2' | 'P3' {
  const days = daysBetween(today, date)
  if (days <= params.p0LeadDays) return 'P0'
  if (days <= params.p1LeadDays) return 'P1'
  if (days <= params.p2LeadDays) return 'P2'
  return 'P3'
}

function key(productId: string, warehouseId: string): string {
  return `${productId}::${warehouseId}`
}

function startOfWeek(date: string): string {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  const day = parsed.getUTCDay() || 7
  parsed.setUTCDate(parsed.getUTCDate() - day + 1)
  return parsed.toISOString().slice(0, 10)
}

function endOfWeek(date: string): string {
  return addDays(startOfWeek(date), 6)
}

function replenishmentPeriod(date: string) {
  return { start: startOfWeek(date), end: endOfWeek(date) }
}

function bucketKeyFromParts(warehouseId: string, productId: string) {
  return `${warehouseId}::${productId}`
}

function replenishmentRequirementKey(
  input: Pick<ReplenishmentRequirementOutput, 'customerId' | 'warehouseId' | 'productId' | 'periodStart'>,
) {
  return `${input.customerId}::${input.warehouseId}::${input.productId}::${input.periodStart}`
}

function productFamilyFor(row: { productId: string; productFamily?: string }) {
  return row.productFamily || row.productId
}

function acceptedProductsFor(demand: DemandInput) {
  const values = [demand.productId, ...(demand.acceptedProductIds ?? [])]
  const seen = new Set<string>()
  return values.filter((productId) => {
    const value = String(productId ?? '').trim()
    if (!value || seen.has(value)) return false
    seen.add(value)
    return true
  })
}

function addReplenishmentRequirement(
  buckets: Map<string, ReplenishmentRequirementOutput>,
  next: ReplenishmentRequirementOutput,
) {
  const keyValue = replenishmentRequirementKey(next)
  const current = buckets.get(keyValue)
  if (!current) {
    buckets.set(keyValue, next)
    return
  }
  buckets.set(keyValue, {
    ...current,
    demandId: current.demandId === next.demandId ? current.demandId : null,
    requiredQtyTon: current.requiredQtyTon + next.requiredQtyTon,
    reservedQtyTon: current.reservedQtyTon + next.reservedQtyTon,
    shortageQtyTon: current.shortageQtyTon + next.shortageQtyTon,
  })
}

export function simulateOrderCoverage(input: {
  orders: CustomerOrderInput[]
  inventories: InventoryInput[]
  shipments: ShipmentInput[]
  today: string
  params: AlertParams
}): AlertOutput[] {
  const alerts: AlertOutput[] = []
  const inventoryBuckets = new Map<string, InventoryInput[]>()
  const shipmentBuckets = new Map<string, ShipmentInput[]>()
  for (const inventory of input.inventories) {
    const bucketKey = key(inventory.productId, inventory.warehouseId)
    inventoryBuckets.set(bucketKey, [...(inventoryBuckets.get(bucketKey) ?? []), { ...inventory }])
  }
  for (const shipment of input.shipments) {
    const bucketKey = key(shipment.productId, shipment.warehouseId)
    const bucket = [...(shipmentBuckets.get(bucketKey) ?? []), { ...shipment }]
    bucket.sort((a, b) => a.expectedAvailableDate.localeCompare(b.expectedAvailableDate))
    shipmentBuckets.set(bucketKey, bucket)
  }

  const sortedOrders = [...input.orders].sort((a, b) => {
    if (a.outboundDate !== b.outboundDate) return a.outboundDate.localeCompare(b.outboundDate)
    return a.id.localeCompare(b.id)
  })

  for (const order of sortedOrders) {
    if (order.outboundDate < input.today) continue
    let remaining = order.quantityTon
    const bucketKey = key(order.productId, order.warehouseId)
    const inventoryBucket = inventoryBuckets.get(bucketKey) ?? []

    for (const inventory of inventoryBucket) {
      if (remaining <= 0) break
      const qty = Math.min(remaining, inventory.availableQtyTon)
      if (qty <= 0) continue
      inventory.availableQtyTon -= qty
      remaining -= qty
    }

    const shipmentBucket = shipmentBuckets.get(bucketKey) ?? []
    for (const shipment of shipmentBucket) {
      if (remaining <= 0) break
      if (shipment.expectedAvailableDate > order.outboundDate) continue
      const qty = Math.min(remaining, shipment.quantityTon)
      if (qty <= 0) continue
      shipment.quantityTon -= qty
      remaining -= qty
    }

    if (remaining > 0.0001 && daysBetween(input.today, order.outboundDate) <= input.params.p1LeadDays) {
      alerts.push({
        alertType: 'order_coverage_shortage',
        riskLevel: riskLevel(input.today, order.outboundDate, input.params),
        customerId: order.customerId,
        warehouseId: order.warehouseId,
        productId: order.productId,
        affectedQtyTon: remaining,
        affectedDate: order.outboundDate,
        reason: '近两周客户订单预测库存不足',
        suggestedAction: '确认调货或补充船期安排',
      })
    }
  }

  return alerts
}

export function calculateInventoryRunway(input: {
  inventories: InventoryInput[]
  consumptionRates: Map<string, number>
}): Array<{
  warehouseId: string
  productId: string
  runwayDays: number
  dailyConsumptionTon: number
}> {
  return input.inventories.map((inventory) => {
    const dailyConsumptionTon = input.consumptionRates.get(bucketKeyFromParts(inventory.warehouseId, inventory.productId)) ?? 0
    const onHand = inventory.onHandQtyTon ?? inventory.availableQtyTon
    const safety = inventory.safetyStockQtyTon ?? 0
    const frozen = inventory.frozenQtyTon ?? 0
    return {
      warehouseId: inventory.warehouseId,
      productId: inventory.productId,
      runwayDays: dailyConsumptionTon > 0 ? (onHand - safety - frozen) / dailyConsumptionTon : Infinity,
      dailyConsumptionTon,
    }
  })
}

export function detectInventoryAlerts(
  runways: Array<{ warehouseId: string; productId: string; runwayDays: number; dailyConsumptionTon: number }>,
  params: AlertParams,
): AlertOutput[] {
  const alerts: AlertOutput[] = []
  for (const runway of runways) {
    if (!Number.isFinite(runway.runwayDays) || runway.dailyConsumptionTon <= 0) continue
    if (runway.runwayDays < params.runwayCriticalDays) {
      alerts.push({
        alertType: 'inventory_runway',
        riskLevel: 'P0',
        customerId: null,
        warehouseId: runway.warehouseId,
        productId: runway.productId,
        affectedQtyTon: runway.dailyConsumptionTon,
        affectedDate: null,
        reason: `库存可撑 ${runway.runwayDays.toFixed(1)} 天，低于紧急阈值`,
        suggestedAction: '补充船期安排或调整安全库存',
      })
    } else if (runway.runwayDays < params.runwayWarningDays) {
      alerts.push({
        alertType: 'inventory_runway',
        riskLevel: 'P1',
        customerId: null,
        warehouseId: runway.warehouseId,
        productId: runway.productId,
        affectedQtyTon: runway.dailyConsumptionTon,
        affectedDate: null,
        reason: `库存可撑 ${runway.runwayDays.toFixed(1)} 天，低于预警阈值`,
        suggestedAction: '确认船期安排是否覆盖后续提货',
      })
    } else if (runway.runwayDays > params.overstockDosThresholdDays) {
      alerts.push({
        alertType: 'overstock',
        riskLevel: 'P2',
        customerId: null,
        warehouseId: runway.warehouseId,
        productId: runway.productId,
        affectedQtyTon: (runway.runwayDays - params.overstockDosThresholdDays) * runway.dailyConsumptionTon,
        affectedDate: null,
        reason: `库存 DOS ${runway.runwayDays.toFixed(1)} 天，高于压仓阈值`,
        suggestedAction: '减少叫货或调整补货需求',
      })
    }
  }
  return alerts
}

export function detectShipmentDelayAlerts(
  shipments: ShipmentInput[],
  today: string,
  params: AlertParams,
): AlertOutput[] {
  return shipments
    .filter((shipment) => daysBetween(shipment.expectedAvailableDate, today) >= params.shipmentDelayWarnDays)
    .map((shipment) => ({
      alertType: 'shipment_delay',
      riskLevel: 'P1' as const,
      customerId: null,
      warehouseId: shipment.warehouseId,
      productId: shipment.productId,
      affectedQtyTon: shipment.quantityTon,
      affectedDate: shipment.expectedAvailableDate,
      reason: '船期安排最快可用日已超过预警阈值',
      suggestedAction: '确认船期安排到港、清关或 CIQ 发证延误',
    }))
}

export function calculateAllocationPlan(input: CalculationInput): CalculationResult {
  const allocations: AllocationOutput[] = []
  const shortages: ShortageOutput[] = []
  const alerts: AlertOutput[] = []
  const replenishmentRequirementBuckets = new Map<string, ReplenishmentRequirementOutput>()
  const params = input.params ?? defaultAlertParams
  const inventoryBuckets = new Map<string, InventoryInput[]>()
  const shipmentBuckets = new Map<string, ShipmentInput[]>()

  for (const inventory of input.inventories) {
    const bucketKey = key(inventory.productId, inventory.warehouseId)
    inventoryBuckets.set(bucketKey, [...(inventoryBuckets.get(bucketKey) ?? []), { ...inventory }])
  }
  for (const shipment of input.shipments) {
    const bucketKey = key(shipment.productId, shipment.warehouseId)
    const bucket = [...(shipmentBuckets.get(bucketKey) ?? []), { ...shipment }]
    bucket.sort((a, b) => a.expectedAvailableDate.localeCompare(b.expectedAvailableDate))
    shipmentBuckets.set(bucketKey, bucket)
  }

  alerts.push(...simulateOrderCoverage({
    orders: input.customerOrders ?? [],
    inventories: input.inventories,
    shipments: input.shipments,
    today: input.today,
    params,
  }))

  const planner = planSubstitutableAllocation({
    today: input.today,
    supplies: [
      ...[...inventoryBuckets.values()].flatMap((bucket) => bucket.map((inventory) => ({
        sourceId: inventory.id,
        sourceType: 'current_inventory' as const,
        warehouseId: inventory.warehouseId,
        productId: inventory.productId,
        productFamily: productFamilyFor(inventory),
        availableDate: input.today,
        qtyTon: Math.max(inventory.availableQtyTon, 0),
      }))),
      ...[...shipmentBuckets.values()].flatMap((bucket) => bucket.map((shipment) => ({
        sourceId: shipment.id,
        sourceType: 'shipment' as const,
        warehouseId: shipment.warehouseId,
        productId: shipment.productId,
        productFamily: productFamilyFor(shipment),
        availableDate: shipment.expectedAvailableDate,
        qtyTon: Math.max(shipment.quantityTon, 0),
      }))),
    ],
    demands: sortDemandsForAllocation(input.demands).map((demand) => ({
      id: demand.id,
      customerId: demand.customerId,
      warehouseId: demand.warehouseId,
      requestedProductId: demand.productId,
      productFamily: productFamilyFor(demand),
      demandDate: demand.demandDate,
      qtyTon: demand.quantityTon * (1 + demand.safetyStockRatio / 100),
      acceptedProductIds: acceptedProductsFor(demand),
    })),
  })
  const plannerAllocationsByDemand = new Map<string, SubstitutionAllocationLine[]>()
  for (const allocation of planner.allocations) {
    const list = plannerAllocationsByDemand.get(allocation.demandId) ?? []
    list.push(allocation)
    plannerAllocationsByDemand.set(allocation.demandId, list)
    allocations.push({
      demandId: allocation.demandId,
      customerId: allocation.customerId,
      productId: allocation.productId,
      sourceType: allocation.sourceType,
      sourceId: allocation.sourceId,
      sourceWarehouseId: allocation.warehouseId,
      requiredDate: input.demands.find((demand) => demand.id === allocation.demandId)?.demandDate ?? allocation.availableDate,
      availableDate: allocation.availableDate,
      allocatedQtyTon: allocation.allocatedQtyTon,
    })
  }

  for (const demand of sortDemandsForAllocation(input.demands)) {
    const requiredQtyTon = demand.quantityTon * (1 + demand.safetyStockRatio / 100)
    const demandResult = planner.demandResults.find((row) => row.demandId === demand.id)
    const allocated = demandResult?.allocatedQtyTon ?? 0
    const remaining = demandResult?.shortageQtyTon ?? requiredQtyTon
    const period = replenishmentPeriod(demand.demandDate)
    const reservedByWarehouse = new Map<string, number>()
    for (const allocation of plannerAllocationsByDemand.get(demand.id) ?? []) {
      reservedByWarehouse.set(
        allocation.warehouseId,
        (reservedByWarehouse.get(allocation.warehouseId) ?? 0) + allocation.allocatedQtyTon,
      )
    }
    if (reservedByWarehouse.size === 0) {
      addReplenishmentRequirement(replenishmentRequirementBuckets, {
        demandId: demand.id,
        customerId: demand.customerId,
        productId: demand.productId,
        warehouseId: demand.warehouseId,
        periodStart: period.start,
        periodEnd: period.end,
        requiredQtyTon,
        reservedQtyTon: 0,
        shortageQtyTon: Math.max(remaining, 0),
      })
    } else {
      for (const [warehouseId, reservedQtyTon] of reservedByWarehouse) {
        const shortageQtyTon = warehouseId === demand.warehouseId ? Math.max(remaining, 0) : 0
        addReplenishmentRequirement(replenishmentRequirementBuckets, {
          demandId: demand.id,
          customerId: demand.customerId,
          productId: demand.productId,
          warehouseId,
          periodStart: period.start,
          periodEnd: period.end,
          requiredQtyTon: reservedQtyTon + shortageQtyTon,
          reservedQtyTon,
          shortageQtyTon,
        })
      }
      if (remaining > 0 && !reservedByWarehouse.has(demand.warehouseId)) {
        addReplenishmentRequirement(replenishmentRequirementBuckets, {
          demandId: demand.id,
          customerId: demand.customerId,
          productId: demand.productId,
          warehouseId: demand.warehouseId,
          periodStart: period.start,
          periodEnd: period.end,
          requiredQtyTon: remaining,
          reservedQtyTon: 0,
          shortageQtyTon: remaining,
        })
      }
    }

    if (remaining > 0.0001) {
      const substituteText = acceptedProductsFor(demand).filter((productId) => productId !== demand.productId)
      const shortage: ShortageOutput = {
        demandId: demand.id,
        customerId: demand.customerId,
        warehouseId: demand.warehouseId,
        productId: demand.productId,
        demandDate: demand.demandDate,
        requiredQtyTon,
        allocatedQtyTon: allocated,
        shortageQtyTon: remaining,
        affectedWarehouseId: demand.warehouseId,
        reason: allocated > 0 ? '当前库存 + 船期安排不足' : '当前库存不足',
        riskLevel: riskLevel(input.today, demand.demandDate, params),
        suggestedAction: substituteText.length
          ? `补充船期安排或启用备选 SKU：${substituteText.join('、')}`
          : '补充船期安排或人工调整分配',
      }
      shortages.push(shortage)
      alerts.push({
        alertType: 'plan_supply_shortage',
        riskLevel: shortage.riskLevel,
        customerId: demand.customerId,
        warehouseId: demand.warehouseId,
        productId: demand.productId,
        affectedQtyTon: remaining,
        affectedDate: demand.demandDate,
        reason: shortage.reason,
        suggestedAction: shortage.suggestedAction,
      })
    }
  }

  const runways = calculateInventoryRunway({
    inventories: input.inventories,
    consumptionRates: input.consumptionRates ?? new Map(),
  })

  return {
    allocations,
    shortages,
    alerts: [
      ...alerts,
      ...detectInventoryAlerts(runways, params),
      ...detectShipmentDelayAlerts(input.shipments, input.today, params),
    ],
    replenishmentRequirements: [...replenishmentRequirementBuckets.values()],
  }
}
