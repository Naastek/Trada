import { addDays, daysBetween } from '../../shared/dates'
import type {
  AllocationOutput,
  AlertOutput,
  AlertParams,
  CalculationInput,
  CalculationResult,
  DemandInput,
  InventoryInput,
  QuotaSuggestionOutput,
  RouteInput,
  ShipmentInput,
  ShortageOutput,
} from './calculationTypes'

const defaultAlertParams: AlertParams = {
  p0LeadDays: 7,
  p1LeadDays: 14,
  p2LeadDays: 30,
  runwayWarningDays: 14,
  runwayCriticalDays: 7,
  overstockDosThresholdDays: 60,
  shipmentDelayWarnDays: 5,
  quotaPeriodGranularity: 'week',
}

const demandPriority: Record<string, number> = {
  precise: 1,
  manual_adjustment: 2,
  historical_forecast: 3,
  estimated: 4,
}
const tierPriority: Record<string, number> = {
  actual_pickup: 1,
  detailed_nearterm: 2,
  rough_midterm: 3,
}

export function calculateAvailableDate(input: {
  eta?: string | null
  plannedProductionDate?: string | null
  productionDays: number
  oceanDays: number
  customsDays: number
  inspectionDelayDays: number
  portToWarehouseDays: number
}): string {
  if (input.eta) {
    return addDays(input.eta, input.customsDays + input.inspectionDelayDays + input.portToWarehouseDays)
  }
  if (!input.plannedProductionDate) {
    throw new Error('plannedProductionDate is required when eta is missing')
  }
  return addDays(
    input.plannedProductionDate,
    input.productionDays +
      input.oceanDays +
      input.customsDays +
      input.inspectionDelayDays +
      input.portToWarehouseDays,
  )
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
    const leftPriority = tierPriority[a.sourceTier ?? ''] ?? demandPriority[a.demandType ?? ''] ?? 99
    const rightPriority = tierPriority[b.sourceTier ?? ''] ?? demandPriority[b.demandType ?? ''] ?? 99
    return leftPriority - rightPriority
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

function routesForDemand(routes: RouteInput[], demand: DemandInput): RouteInput[] {
  return routes
    .filter((route) => route.customerId === demand.customerId && route.dcId === demand.dcId)
    .sort((a, b) => {
      if (a.routeRole !== b.routeRole) return a.routeRole === 'default' ? -1 : 1
      return a.priority - b.priority
    })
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

function startOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`
}

function endOfMonth(date: string): string {
  const parsed = new Date(`${startOfMonth(date)}T00:00:00.000Z`)
  parsed.setUTCMonth(parsed.getUTCMonth() + 1)
  parsed.setUTCDate(0)
  return parsed.toISOString().slice(0, 10)
}

function quotaPeriod(date: string, granularity: 'week' | 'month') {
  return granularity === 'month'
    ? { start: startOfMonth(date), end: endOfMonth(date) }
    : { start: startOfWeek(date), end: endOfWeek(date) }
}

function bucketKeyFromParts(warehouseId: string, productId: string) {
  return `${warehouseId}::${productId}`
}

function quotaKey(input: Pick<QuotaSuggestionOutput, 'customerId' | 'dcId' | 'warehouseId' | 'productId' | 'periodStart'>) {
  return `${input.customerId}::${input.dcId}::${input.warehouseId}::${input.productId}::${input.periodStart}`
}

function addQuotaSuggestion(
  buckets: Map<string, QuotaSuggestionOutput>,
  next: QuotaSuggestionOutput,
) {
  const keyValue = quotaKey(next)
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
        dcId: null,
        productId: runway.productId,
        affectedQtyTon: runway.dailyConsumptionTon,
        affectedDate: null,
        reason: `库存可撑 ${runway.runwayDays.toFixed(1)} 天，低于紧急阈值`,
        suggestedAction: '补充未来供应或调整安全库存',
      })
    } else if (runway.runwayDays < params.runwayWarningDays) {
      alerts.push({
        alertType: 'inventory_runway',
        riskLevel: 'P1',
        customerId: null,
        dcId: null,
        productId: runway.productId,
        affectedQtyTon: runway.dailyConsumptionTon,
        affectedDate: null,
        reason: `库存可撑 ${runway.runwayDays.toFixed(1)} 天，低于预警阈值`,
        suggestedAction: '确认未来供应是否覆盖后续提货',
      })
    } else if (runway.runwayDays > params.overstockDosThresholdDays) {
      alerts.push({
        alertType: 'overstock',
        riskLevel: 'P2',
        customerId: null,
        dcId: null,
        productId: runway.productId,
        affectedQtyTon: (runway.runwayDays - params.overstockDosThresholdDays) * runway.dailyConsumptionTon,
        affectedDate: null,
        reason: `库存 DOS ${runway.runwayDays.toFixed(1)} 天，高于压仓阈值`,
        suggestedAction: '减少叫货或调整仓库额度',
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
      dcId: null,
      productId: shipment.productId,
      affectedQtyTon: shipment.quantityTon,
      affectedDate: shipment.expectedAvailableDate,
      reason: '未来供应最快可用日已超过预警阈值',
      suggestedAction: '确认船期 ETA、清关或查验延误',
    }))
}

export function calculateAllocationPlan(input: CalculationInput): CalculationResult {
  const allocations: AllocationOutput[] = []
  const shortages: ShortageOutput[] = []
  const alerts: AlertOutput[] = []
  const quotaSuggestionBuckets = new Map<string, QuotaSuggestionOutput>()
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

  for (const demand of sortDemandsForAllocation(input.demands)) {
    const demandRoutes = routesForDemand(input.routes, demand)
    if (demandRoutes.length === 0) {
      const requiredQtyTon = demand.quantityTon * (1 + demand.safetyStockRatio / 100)
      alerts.push({
        alertType: 'master_data_missing',
        riskLevel: 'P1',
        customerId: demand.customerId,
        dcId: demand.dcId,
        productId: demand.productId,
        affectedQtyTon: requiredQtyTon,
        affectedDate: demand.demandDate,
        reason: '客户 DC 未配置供货仓映射',
        suggestedAction: '维护该客户 DC 的默认供货仓映射',
      })
      shortages.push({
        demandId: demand.id,
        customerId: demand.customerId,
        dcId: demand.dcId,
        productId: demand.productId,
        demandDate: demand.demandDate,
        requiredQtyTon,
        allocatedQtyTon: 0,
        shortageQtyTon: requiredQtyTon,
        affectedWarehouseId: null,
        reason: '客户 DC 未配置供货仓映射',
        riskLevel: riskLevel(input.today, demand.demandDate, params),
        suggestedAction: '先维护仓库映射，再重新计算',
      })
      continue
    }

    const requiredQtyTon = demand.quantityTon * (1 + demand.safetyStockRatio / 100)
    let remaining = requiredQtyTon
    let allocated = 0
    let lastWarehouseId: string | null = demandRoutes[0]?.warehouseId ?? null
    const allocationStartIndex = allocations.length

    for (const route of demandRoutes) {
      lastWarehouseId = route.warehouseId
      const bucketKey = key(demand.productId, route.warehouseId)
      const inventoryBucket = inventoryBuckets.get(bucketKey) ?? []
      const currentInventoryCanArrive = addDays(input.today, route.transportDays) <= demand.demandDate
      if (currentInventoryCanArrive) {
        for (const inventory of inventoryBucket) {
          if (remaining <= 0) break
          const qty = Math.min(remaining, inventory.availableQtyTon)
          if (qty <= 0) continue
          inventory.availableQtyTon -= qty
          remaining -= qty
          allocated += qty
          allocations.push({
            demandId: demand.id,
            customerId: demand.customerId,
            dcId: demand.dcId,
            productId: demand.productId,
            sourceType: 'current_inventory',
            sourceId: inventory.id,
            sourceWarehouseId: route.warehouseId,
            requiredDate: demand.demandDate,
            availableDate: addDays(input.today, route.transportDays),
            allocatedQtyTon: qty,
          })
        }
      }

      const shipmentBucket = shipmentBuckets.get(bucketKey) ?? []
      for (const shipment of shipmentBucket) {
        if (remaining <= 0) break
        const canArrive = addDays(shipment.expectedAvailableDate, route.transportDays) <= demand.demandDate
        if (!canArrive) continue
        const qty = Math.min(remaining, shipment.quantityTon)
        if (qty <= 0) continue
        shipment.quantityTon -= qty
        remaining -= qty
        allocated += qty
        allocations.push({
          demandId: demand.id,
          customerId: demand.customerId,
          dcId: demand.dcId,
          productId: demand.productId,
          sourceType: 'shipment',
          sourceId: shipment.id,
          sourceWarehouseId: route.warehouseId,
          requiredDate: demand.demandDate,
          availableDate: shipment.expectedAvailableDate,
          allocatedQtyTon: qty,
        })
      }
    }

    const period = quotaPeriod(demand.demandDate, params.quotaPeriodGranularity)
    const reservedByWarehouse = new Map<string, number>()
    for (const allocation of allocations.slice(allocationStartIndex)) {
      reservedByWarehouse.set(
        allocation.sourceWarehouseId,
        (reservedByWarehouse.get(allocation.sourceWarehouseId) ?? 0) + allocation.allocatedQtyTon,
      )
    }
    const shortageWarehouseId = lastWarehouseId ?? demandRoutes[0].warehouseId
    if (reservedByWarehouse.size === 0) {
      addQuotaSuggestion(quotaSuggestionBuckets, {
        demandId: demand.id,
        customerId: demand.customerId,
        dcId: demand.dcId,
        productId: demand.productId,
        warehouseId: shortageWarehouseId,
        periodStart: period.start,
        periodEnd: period.end,
        requiredQtyTon,
        reservedQtyTon: 0,
        shortageQtyTon: Math.max(remaining, 0),
      })
    } else {
      for (const [warehouseId, reservedQtyTon] of reservedByWarehouse) {
        const shortageQtyTon = warehouseId === shortageWarehouseId ? Math.max(remaining, 0) : 0
        addQuotaSuggestion(quotaSuggestionBuckets, {
          demandId: demand.id,
          customerId: demand.customerId,
          dcId: demand.dcId,
          productId: demand.productId,
          warehouseId,
          periodStart: period.start,
          periodEnd: period.end,
          requiredQtyTon: reservedQtyTon + shortageQtyTon,
          reservedQtyTon,
          shortageQtyTon,
        })
      }
      if (remaining > 0 && !reservedByWarehouse.has(shortageWarehouseId)) {
        addQuotaSuggestion(quotaSuggestionBuckets, {
          demandId: demand.id,
          customerId: demand.customerId,
          dcId: demand.dcId,
          productId: demand.productId,
          warehouseId: shortageWarehouseId,
          periodStart: period.start,
          periodEnd: period.end,
          requiredQtyTon: remaining,
          reservedQtyTon: 0,
          shortageQtyTon: remaining,
        })
      }
    }

    if (remaining > 0.0001) {
      const shortage: ShortageOutput = {
        demandId: demand.id,
        customerId: demand.customerId,
        dcId: demand.dcId,
        productId: demand.productId,
        demandDate: demand.demandDate,
        requiredQtyTon,
        allocatedQtyTon: allocated,
        shortageQtyTon: remaining,
        affectedWarehouseId: lastWarehouseId,
        reason: allocated > 0 ? '当前库存 + 未来到货不足' : '当前库存不足',
        riskLevel: riskLevel(input.today, demand.demandDate, params),
        suggestedAction: '补充未来供应或人工调整分配',
      }
      shortages.push(shortage)
      alerts.push({
        alertType: daysBetween(input.today, demand.demandDate) <= 0 ? 'current_shortage' : 'future_shortage',
        riskLevel: shortage.riskLevel,
        customerId: demand.customerId,
        dcId: demand.dcId,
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
    quotaSuggestions: [...quotaSuggestionBuckets.values()],
  }
}
