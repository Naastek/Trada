import { addDays, daysBetween, isDateOnly } from '../../shared/dates.js'
import type { CustomerOrderInput, DemandInput, InventoryInput, ProjectedInventoryInput, ShipmentInput } from './calculationTypes.js'
import { planExactSkuAllocation } from './exactSkuAllocation.js'

export type DatedInventoryInput = InventoryInput & {
  balanceDate: string | null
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

export function inventoryBalanceDateByBucket(inventories: DatedInventoryInput[], runDate: string) {
  return new Map(inventories.flatMap((inventory) => (
    inventoryBaselineStatus(inventory, runDate) === 'valid'
      ? [[bucketKey(inventory.warehouseId, inventory.productId), inventory.balanceDate!] as const]
      : []
  )))
}

/**
 * Returns the physical warehouse deduction date for an order relative to a stock
 * count balance date D:
 * - `picked_up` (or legacy) orders deduct on `warehouseDeductionDate ?? arrivalDate`
 *   only when that date is strictly after D (goods leaving on or before D are
 *   already reflected in the physical count).
 * - `pending_pickup` orders have NOT left the warehouse yet, so they are always
 *   post-D demand, clamped to at least `D + 1`.
 */
export function effectiveOrderInventoryDeductionDate(
  order: Pick<CustomerOrderInput, 'arrivalDate' | 'warehouseDeductionDate' | 'pickupStatus'>,
  balanceDate: string,
): string | null {
  const baseDate = order.warehouseDeductionDate ?? order.arrivalDate
  if (order.pickupStatus === 'pending_pickup') {
    const earliestPostBalance = addDays(balanceDate, 1)
    return baseDate > balanceDate ? baseDate : earliestPostBalance
  }
  return baseDate > balanceDate ? baseDate : null
}

export function filterOrdersAfterInventoryBalance(
  orders: CustomerOrderInput[],
  inventories: DatedInventoryInput[],
  runDate: string,
) {
  const dates = inventoryBalanceDateByBucket(inventories, runDate)
  const filtered: CustomerOrderInput[] = []
  for (const order of orders) {
    const balanceDate = dates.get(bucketKey(order.warehouseId, order.productId))
    if (balanceDate === undefined) continue
    const deductionDate = effectiveOrderInventoryDeductionDate(order, balanceDate)
    if (!deductionDate) continue
    if (order.warehouseDeductionDate !== undefined || order.pickupStatus === 'pending_pickup') {
      filtered.push({ ...order, warehouseDeductionDate: deductionDate })
    } else {
      filtered.push(order)
    }
  }
  return filtered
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
  inventories: ProjectedInventoryInput[]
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
  const historicalOrders = input.historicalOrders.flatMap((order) => {
    const inventory = validByBucket.get(bucketKey(order.warehouseId, order.productId))
    if (!inventory) return []
    const deductionDate = effectiveOrderInventoryDeductionDate(order, inventory.balanceDate!)
    if (!deductionDate || deductionDate >= input.runDate) return []
    return [{ ...order, effectiveDeductionDate: deductionDate }]
  })
  const historicalPlanDemands = input.historicalPlanDemands.filter((demand) => {
    const inventory = validByBucket.get(bucketKey(demand.warehouseId, demand.productId))
    return Boolean(inventory && demand.demandDate > inventory.balanceDate! && demand.demandDate < input.runDate)
  })
  const eventDates = [...new Set([
    ...historicalShipments.map((shipment) => shipment.expectedAvailableDate),
    ...historicalOrders.map((order) => order.effectiveDeductionDate),
    ...historicalPlanDemands.map((demand) => demand.demandDate),
  ])].sort()
  const balanceByBucket = new Map(validInventories.map((inventory) => [
    bucketKey(inventory.warehouseId, inventory.productId),
    inventory.onHandQtyTon,
  ]))

  for (const eventDate of eventDates) {
    for (const shipment of historicalShipments.filter((row) => row.expectedAvailableDate === eventDate)) {
      const key = bucketKey(shipment.warehouseId, shipment.productId)
      balanceByBucket.set(key, (balanceByBucket.get(key) ?? 0) + shipment.quantityTon)
    }
    for (const order of historicalOrders.filter((row) => row.effectiveDeductionDate === eventDate)) {
      const key = bucketKey(order.warehouseId, order.productId)
      balanceByBucket.set(key, (balanceByBucket.get(key) ?? 0) - order.quantityTon)
    }

    const planDemandsForDate = historicalPlanDemands.filter((row) => row.demandDate === eventDate)
    if (planDemandsForDate.length === 0) continue
    const planReplay = planExactSkuAllocation({
      supplies: validInventories.flatMap((inventory) => {
        const key = bucketKey(inventory.warehouseId, inventory.productId)
        const balance = balanceByBucket.get(key) ?? 0
        if (addDays(inventory.balanceDate!, 1) > eventDate || balance <= 0) return []
        return [{
          sourceId: key,
          sourceType: 'current_inventory' as const,
          warehouseId: inventory.warehouseId,
          productId: inventory.productId,
          availableDate: eventDate,
          qtyTon: balance,
        }]
      }),
      demands: planDemandsForDate.map((demand) => ({
        id: demand.id,
        customerId: demand.customerId,
        warehouseId: demand.warehouseId,
        productId: demand.productId,
        demandDate: demand.demandDate,
        qtyTon: Math.max(demand.quantityTon, 0),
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
    const projectedQtyTon = Number((balanceByBucket.get(bucketKey(inventory.warehouseId, inventory.productId)) ?? 0).toFixed(6))
    return {
      ...inventory,
      projectedQtyTon,
    }
  })
  return {
    inventories: projectedInventories,
    shipments: futureShipments,
  }
}
