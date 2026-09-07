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
  const suppliesByBucket = new Map<string, MutableSupply[]>()
  for (const supply of input.supplies) {
    const key = bucketKey(supply.warehouseId, supply.productId)
    suppliesByBucket.set(key, [
      ...(suppliesByBucket.get(key) ?? []),
      { ...supply, remainingQtyTon: roundQty(supply.qtyTon) },
    ])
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
    const supplies = [...(suppliesByBucket.get(bucketKey(demand.warehouseId, demand.productId)) ?? [])]
      .filter((supply) => supply.availableDate <= demand.demandDate && supply.remainingQtyTon > 0.000001)
      .sort((left, right) => {
        if (left.availableDate !== right.availableDate) return left.availableDate.localeCompare(right.availableDate)
        return left.sourceId.localeCompare(right.sourceId)
      })

    for (const supply of supplies) {
      if (remainingQtyTon <= 0.000001) break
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
