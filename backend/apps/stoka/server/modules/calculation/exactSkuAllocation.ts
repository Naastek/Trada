export type ExactSkuSupplyInput = {
  sourceId: string
  sourceType: 'current_inventory' | 'shipment'
  warehouseId: string
  productId: string
  availableDate: string
  qtyTon: number
}

export type ExactSkuDemandInput = {
  id: string
  customerId: string
  warehouseId: string
  productId: string
  demandDate: string
  qtyTon: number
}

export type ExactSkuAllocationLine = {
  demandId: string
  customerId: string
  warehouseId: string
  requestedProductId: string
  productId: string
  sourceType: ExactSkuSupplyInput['sourceType']
  sourceId: string
  availableDate: string
  allocatedQtyTon: number
}

export type ExactSkuShortageLine = {
  demandId: string
  customerId: string
  warehouseId: string
  requestedProductId: string
  demandDate: string
  requiredQtyTon: number
  allocatedQtyTon: number
  shortageQtyTon: number
  acceptedProductIds: string[]
}

export type ExactSkuDemandResult = ExactSkuShortageLine

type MutableSupply = ExactSkuSupplyInput & { remainingQtyTon: number }

function bucketKey(warehouseId: string, productId: string) {
  return `${warehouseId}::${productId}`
}

function roundQty(value: number) {
  return Number(value.toFixed(6))
}

/**
 * Allocates only the physical SKU requested by each demand. Customer-level
 * substitute preferences remain configuration data until a separate manual or
 * scenario workflow explicitly consumes them.
 */
export function planExactSkuAllocation(input: {
  supplies: ExactSkuSupplyInput[]
  demands: ExactSkuDemandInput[]
}) {
  const suppliesByBucket = new Map<string, { supplies: MutableSupply[]; cursor: number }>()
  for (const supply of input.supplies) {
    const key = bucketKey(supply.warehouseId, supply.productId)
    let bucket = suppliesByBucket.get(key)
    if (!bucket) {
      bucket = { supplies: [], cursor: 0 }
      suppliesByBucket.set(key, bucket)
    }
    bucket.supplies.push({ ...supply, remainingQtyTon: roundQty(supply.qtyTon) })
  }
  for (const bucket of suppliesByBucket.values()) {
    bucket.supplies.sort((left, right) => {
      if (left.availableDate !== right.availableDate) return left.availableDate.localeCompare(right.availableDate)
      return left.sourceId.localeCompare(right.sourceId)
    })
  }

  const allocations: ExactSkuAllocationLine[] = []
  const shortages: ExactSkuShortageLine[] = []
  const demandResults: ExactSkuDemandResult[] = []
  const demands = [...input.demands].sort((left, right) => {
    if (left.demandDate !== right.demandDate) return left.demandDate.localeCompare(right.demandDate)
    if (left.productId !== right.productId) return left.productId.localeCompare(right.productId)
    if (left.customerId !== right.customerId) return left.customerId.localeCompare(right.customerId)
    return left.id.localeCompare(right.id)
  })

  for (const demand of demands) {
    let remainingQtyTon = roundQty(Math.max(demand.qtyTon, 0))
    let allocatedQtyTon = 0
    const bucket = suppliesByBucket.get(bucketKey(demand.warehouseId, demand.productId))
    if (bucket) {
      const { supplies } = bucket
      while (bucket.cursor < supplies.length && !(supplies[bucket.cursor].remainingQtyTon > 0.000001)) {
        bucket.cursor++
      }
      for (let index = bucket.cursor; index < supplies.length; index++) {
        const supply = supplies[index]
        if (supply.availableDate > demand.demandDate || remainingQtyTon <= 0.000001) break
        if (!(supply.remainingQtyTon > 0.000001)) continue
        const quantity = Math.min(remainingQtyTon, supply.remainingQtyTon)
        if (quantity <= 0) continue
        supply.remainingQtyTon = roundQty(supply.remainingQtyTon - quantity)
        remainingQtyTon = roundQty(remainingQtyTon - quantity)
        allocatedQtyTon = roundQty(allocatedQtyTon + quantity)
        allocations.push({
          demandId: demand.id,
          customerId: demand.customerId,
          warehouseId: demand.warehouseId,
          requestedProductId: demand.productId,
          productId: supply.productId,
          sourceType: supply.sourceType,
          sourceId: supply.sourceId,
          availableDate: supply.availableDate,
          allocatedQtyTon: roundQty(quantity),
        })
      }
      while (bucket.cursor < supplies.length && !(supplies[bucket.cursor].remainingQtyTon > 0.000001)) {
        bucket.cursor++
      }
    }

    const result: ExactSkuDemandResult = {
      demandId: demand.id,
      customerId: demand.customerId,
      warehouseId: demand.warehouseId,
      requestedProductId: demand.productId,
      demandDate: demand.demandDate,
      requiredQtyTon: roundQty(Math.max(demand.qtyTon, 0)),
      allocatedQtyTon,
      shortageQtyTon: remainingQtyTon,
      acceptedProductIds: [demand.productId],
    }
    demandResults.push(result)
    if (result.shortageQtyTon > 0.000001) shortages.push(result)
  }

  return { allocations, shortages, demandResults }
}
