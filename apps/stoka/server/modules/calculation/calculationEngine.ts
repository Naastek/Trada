import { addDays, daysBetween } from '../../shared/dates'
import type {
  AllocationOutput,
  AlertOutput,
  CalculationInput,
  CalculationResult,
  DemandInput,
  InventoryInput,
  RouteInput,
  ShipmentInput,
  ShortageOutput,
} from './calculationTypes'

const demandPriority: Record<string, number> = {
  precise: 1,
  manual_adjustment: 2,
  historical_forecast: 3,
  estimated: 4,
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
    return (demandPriority[a.demandType] ?? 99) - (demandPriority[b.demandType] ?? 99)
  })
}

function riskLevel(today: string, date: string): 'P0' | 'P1' | 'P2' | 'P3' {
  const days = daysBetween(today, date)
  if (days <= 7) return 'P0'
  if (days <= 14) return 'P1'
  if (days <= 30) return 'P2'
  return 'P3'
}

function key(productId: string, warehouseId: string): string {
  return `${productId}::${warehouseId}`
}

function routesForDemand(routes: RouteInput[], demand: DemandInput): RouteInput[] {
  return routes
    .filter((route) => route.customerId === demand.customerId && route.dcId === demand.dcId && route.routeRole === 'default')
    .sort((a, b) => {
      if (a.routeRole !== b.routeRole) return a.routeRole === 'default' ? -1 : 1
      return a.priority - b.priority
    })
}

export function calculateAllocationPlan(input: CalculationInput): CalculationResult {
  const allocations: AllocationOutput[] = []
  const shortages: ShortageOutput[] = []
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
        riskLevel: riskLevel(input.today, demand.demandDate),
        suggestedAction: '先维护仓库映射，再重新计算',
      })
      continue
    }

    const requiredQtyTon = demand.quantityTon * (1 + demand.safetyStockRatio / 100)
    let remaining = requiredQtyTon
    let allocated = 0
    let lastWarehouseId: string | null = demandRoutes[0]?.warehouseId ?? null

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
        riskLevel: riskLevel(input.today, demand.demandDate),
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

  return { allocations, shortages, alerts }
}
