import { addDays, daysBetween, isDateOnly } from '../../shared/dates.js'
import { planSubstitutableAllocation } from '../substitution/substitutionPlanner.js'
import type { CustomerOrderInput, DemandInput, InventoryInput, ShipmentInput } from './calculationTypes.js'

export type DatedInventoryInput = InventoryInput & {
  balanceDate: string | null
  allocatedQtyTon: number
  frozenQtyTon: number
}

export const MAX_INVENTORY_BASELINE_AGE_DAYS = 366
export type InventoryBaselineStatus = 'valid' | 'missing_date' | 'future_date' | 'stale_date'

export function inventoryBaselineStatus(inventory: DatedInventoryInput, runDate: string): InventoryBaselineStatus {
  if (!inventory.balanceDate || !isDateOnly(inventory.balanceDate)) return 'missing_date'
  if (inventory.balanceDate > runDate) return 'future_date'
  if (daysBetween(inventory.balanceDate, runDate) > MAX_INVENTORY_BASELINE_AGE_DAYS) return 'stale_date'
  return 'valid'
}

type EffectiveInventoryBaselineInput = {
  runDate: string
  inventories: DatedInventoryInput[]
  shipments: ShipmentInput[]
  historicalOrders: CustomerOrderInput[]
  historicalPlanDemands: DemandInput[]
}

function bucketKey(warehouseId: string, productId: string) {
  return `${warehouseId}::${productId}`
}

function productFamilyFor(row: { productId: string; productFamily?: string }) {
  return row.productFamily || row.productId
}

export function inventoryBalanceDateByBucket(inventories: DatedInventoryInput[], runDate: string) {
  return new Map(inventories.flatMap((inventory) => (
    inventoryBaselineStatus(inventory, runDate) === 'valid'
      ? [[bucketKey(inventory.warehouseId, inventory.productId), inventory.balanceDate!] as const]
      : []
  )))
}

export function filterOrdersAfterInventoryBalance(
  orders: CustomerOrderInput[],
  inventories: DatedInventoryInput[],
  runDate: string,
) {
  const dates = inventoryBalanceDateByBucket(inventories, runDate)
  return orders.filter((order) => {
    const balanceDate = dates.get(bucketKey(order.warehouseId, order.productId))
    return balanceDate !== undefined && order.outboundDate > balanceDate
  })
}

export function clipPlanSupplyInputsAfterInventoryBalance<Row extends {
  warehouseId: string
  productId: string
  remainingStartDate: string | null
  remainingEndDate: string | null
}>(rows: Row[], inventories: DatedInventoryInput[], runDate: string): Row[] {
  const dates = inventoryBalanceDateByBucket(inventories, runDate)
  return rows.map((row) => {
    const balanceDate = dates.get(bucketKey(row.warehouseId, row.productId))
    if (!balanceDate) return { ...row, remainingStartDate: null }
    if (!row.remainingStartDate || !row.remainingEndDate) return row
    const startAfterBalance = addDays(balanceDate, 1)
    const remainingStartDate = row.remainingStartDate >= startAfterBalance
      ? row.remainingStartDate
      : startAfterBalance
    return {
      ...row,
      remainingStartDate: remainingStartDate <= row.remainingEndDate ? remainingStartDate : null,
    }
  })
}

/**
 * Replays the shared history between each physical stock balance and runDate.
 * The returned stock is an in-memory calculation input; this function never
 * writes inventories or snapshots.
 */
export function replayEffectiveInventoryBaseline(input: EffectiveInventoryBaselineInput): {
  inventories: InventoryInput[]
  shipments: ShipmentInput[]
} {
  const validInventories = input.inventories.filter((inventory) => (
    inventoryBaselineStatus(inventory, input.runDate) === 'valid'
  ))
  const validByBucket = new Map<string, DatedInventoryInput>()
  validInventories.forEach((inventory) => {
    const key = bucketKey(inventory.warehouseId, inventory.productId)
    if (!validByBucket.has(key)) validByBucket.set(key, inventory)
  })

  const historicalShipments = input.shipments.filter((shipment) => {
    const inventory = validByBucket.get(bucketKey(shipment.warehouseId, shipment.productId))
    return Boolean(
      inventory &&
      shipment.expectedAvailableDate > inventory.balanceDate! &&
      shipment.expectedAvailableDate < input.runDate,
    )
  })
  const futureShipments = input.shipments
    .filter((shipment) => {
      if (shipment.expectedAvailableDate < input.runDate) return false
      const inventory = validByBucket.get(bucketKey(shipment.warehouseId, shipment.productId))
      return Boolean(inventory && shipment.expectedAvailableDate > inventory.balanceDate!)
    })
    .map((shipment) => ({ ...shipment }))
  const historicalOrders = input.historicalOrders.filter((order) => {
    const inventory = validByBucket.get(bucketKey(order.warehouseId, order.productId))
    return Boolean(inventory && order.outboundDate > inventory.balanceDate! && order.outboundDate < input.runDate)
  })
  const historicalPlanDemands = input.historicalPlanDemands.filter((demand) => {
    const inventory = validByBucket.get(bucketKey(demand.warehouseId, demand.productId))
    return Boolean(inventory && demand.demandDate > inventory.balanceDate! && demand.demandDate < input.runDate)
  })
  const eventDates = [...new Set([
    ...historicalShipments.map((shipment) => shipment.expectedAvailableDate),
    ...historicalOrders.map((order) => order.outboundDate),
    ...historicalPlanDemands.map((demand) => demand.demandDate),
  ])].sort()
  const balanceByBucket = new Map(validInventories.map((inventory) => [
    bucketKey(inventory.warehouseId, inventory.productId),
    inventory.availableQtyTon,
  ]))

  for (const eventDate of eventDates) {
    for (const shipment of historicalShipments.filter((row) => row.expectedAvailableDate === eventDate)) {
      const key = bucketKey(shipment.warehouseId, shipment.productId)
      balanceByBucket.set(key, (balanceByBucket.get(key) ?? 0) + shipment.quantityTon)
    }
    for (const order of historicalOrders.filter((row) => row.outboundDate === eventDate)) {
      const key = bucketKey(order.warehouseId, order.productId)
      balanceByBucket.set(key, (balanceByBucket.get(key) ?? 0) - order.quantityTon)
    }

    const planDemandsForDate = historicalPlanDemands.filter((row) => row.demandDate === eventDate)
    if (planDemandsForDate.length === 0) continue
    const planReplay = planSubstitutableAllocation({
      today: eventDate,
      supplies: validInventories.flatMap((inventory) => {
        const key = bucketKey(inventory.warehouseId, inventory.productId)
        const balance = balanceByBucket.get(key) ?? 0
        if (addDays(inventory.balanceDate!, 1) > eventDate || balance <= 0) return []
        return [{
          sourceId: key,
          sourceType: 'current_inventory' as const,
          warehouseId: inventory.warehouseId,
          productId: inventory.productId,
          productFamily: productFamilyFor(inventory),
          availableDate: eventDate,
          qtyTon: balance,
        }]
      }),
      demands: planDemandsForDate.map((demand) => ({
        id: demand.id,
        customerId: demand.customerId,
        warehouseId: demand.warehouseId,
        requestedProductId: demand.productId,
        productFamily: productFamilyFor(demand),
        demandDate: demand.demandDate,
        qtyTon: Math.max(demand.quantityTon * (1 + demand.safetyStockRatio / 100), 0),
        acceptedProductIds: demand.acceptedProductIds ?? [demand.productId],
      })),
    })
    for (const allocation of planReplay.allocations) {
      const key = bucketKey(allocation.warehouseId, allocation.productId)
      balanceByBucket.set(key, (balanceByBucket.get(key) ?? 0) - allocation.allocatedQtyTon)
    }
    for (const shortage of planReplay.shortages) {
      const key = bucketKey(shortage.warehouseId, shortage.requestedProductId)
      balanceByBucket.set(key, (balanceByBucket.get(key) ?? 0) - shortage.shortageQtyTon)
    }
  }

  const projectedInventories = validInventories.map((inventory) => {
    const availableQtyTon = Number((balanceByBucket.get(bucketKey(inventory.warehouseId, inventory.productId)) ?? 0).toFixed(6))
    return {
      ...inventory,
      availableQtyTon,
      onHandQtyTon: availableQtyTon + inventory.allocatedQtyTon + inventory.frozenQtyTon,
    }
  })
  return {
    inventories: projectedInventories,
    shipments: futureShipments,
  }
}
