type SupplySourceType = 'current_inventory' | 'shipment'

export type SubstitutionSupplyInput = {
  sourceId: string
  sourceType: SupplySourceType
  warehouseId: string
  productId: string
  productFamily: string
  availableDate: string
  qtyTon: number
}

export type SubstitutionDemandInput = {
  id: string
  customerId: string
  warehouseId: string
  requestedProductId: string
  productFamily: string
  demandDate: string
  qtyTon: number
  acceptedProductIds: string[]
}

export type SubstitutionAllocationLine = {
  demandId: string
  customerId: string
  warehouseId: string
  requestedProductId: string
  productId: string
  sourceType: SupplySourceType
  sourceId: string
  availableDate: string
  allocatedQtyTon: number
}

export type SubstitutionShortageLine = {
  demandId: string
  customerId: string
  warehouseId: string
  requestedProductId: string
  productFamily: string
  demandDate: string
  requiredQtyTon: number
  allocatedQtyTon: number
  shortageQtyTon: number
  acceptedProductIds: string[]
}

export type SubstitutionDemandResult = {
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

type MutableSupply = SubstitutionSupplyInput & {
  remainingQtyTon: number
}

export type SubstitutionPlannerInput = {
  today: string
  supplies: SubstitutionSupplyInput[]
  demands: SubstitutionDemandInput[]
}

function groupKey(warehouseId: string, productFamily: string) {
  return `${warehouseId}::${productFamily}`
}

function cleanAcceptedProducts(demand: SubstitutionDemandInput): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const productId of [demand.requestedProductId, ...demand.acceptedProductIds]) {
    const value = String(productId ?? '').trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result.length ? result : [demand.requestedProductId]
}

function acceptedPoolSize(demand: SubstitutionDemandInput) {
  return cleanAcceptedProducts(demand).length
}

function roundQty(value: number) {
  return Number(value.toFixed(6))
}

function allocateFromSupplies(input: {
  supplies: MutableSupply[]
  demand: SubstitutionDemandInput
  acceptedProductIds: string[]
  productIds: string[]
  remainingQtyTon: number
}): { remainingQtyTon: number; allocatedQtyTon: number; allocations: SubstitutionAllocationLine[] } {
  let remainingQtyTon = input.remainingQtyTon
  let allocatedQtyTon = 0
  const allocations: SubstitutionAllocationLine[] = []
  const allowed = new Set(input.productIds)
  const productOrder = new Map(input.acceptedProductIds.map((productId, index) => [productId, index]))
  const candidates = input.supplies
    .filter((supply) => (
      allowed.has(supply.productId) &&
      supply.availableDate <= input.demand.demandDate &&
      supply.remainingQtyTon > 0
    ))
    .sort((left, right) => {
      if (left.productId !== right.productId) {
        const leftExact = left.productId === input.demand.requestedProductId
        const rightExact = right.productId === input.demand.requestedProductId
        if (leftExact !== rightExact) return leftExact ? -1 : 1
        const orderDiff = (productOrder.get(left.productId) ?? Number.MAX_SAFE_INTEGER) -
          (productOrder.get(right.productId) ?? Number.MAX_SAFE_INTEGER)
        if (orderDiff !== 0) return orderDiff
        const qtyDiff = right.remainingQtyTon - left.remainingQtyTon
        if (Math.abs(qtyDiff) > 0.000001) return qtyDiff
        return left.productId.localeCompare(right.productId)
      }
      if (left.availableDate !== right.availableDate) return left.availableDate.localeCompare(right.availableDate)
      return left.sourceId.localeCompare(right.sourceId)
    })

  for (const supply of candidates) {
    if (remainingQtyTon <= 0.000001) break
    const qty = Math.min(remainingQtyTon, supply.remainingQtyTon)
    if (qty <= 0) continue
    supply.remainingQtyTon = roundQty(supply.remainingQtyTon - qty)
    remainingQtyTon = roundQty(remainingQtyTon - qty)
    allocatedQtyTon = roundQty(allocatedQtyTon + qty)
    allocations.push({
      demandId: input.demand.id,
      customerId: input.demand.customerId,
      warehouseId: input.demand.warehouseId,
      requestedProductId: input.demand.requestedProductId,
      productId: supply.productId,
      sourceType: supply.sourceType,
      sourceId: supply.sourceId,
      availableDate: supply.availableDate,
      allocatedQtyTon: roundQty(qty),
    })
  }

  return { remainingQtyTon, allocatedQtyTon, allocations }
}

export function planSubstitutableAllocation(input: SubstitutionPlannerInput) {
  void input.today
  const suppliesByGroup = new Map<string, MutableSupply[]>()
  for (const supply of input.supplies) {
    const key = groupKey(supply.warehouseId, supply.productFamily)
    suppliesByGroup.set(key, [
      ...(suppliesByGroup.get(key) ?? []),
      { ...supply, remainingQtyTon: roundQty(supply.qtyTon) },
    ])
  }

  const sortedDemands = [...input.demands].sort((left, right) => {
    if (left.demandDate !== right.demandDate) return left.demandDate.localeCompare(right.demandDate)
    const poolDiff = acceptedPoolSize(left) - acceptedPoolSize(right)
    if (poolDiff !== 0) return poolDiff
    if (left.requestedProductId !== right.requestedProductId) {
      return left.requestedProductId.localeCompare(right.requestedProductId)
    }
    if (left.customerId !== right.customerId) return left.customerId.localeCompare(right.customerId)
    return left.id.localeCompare(right.id)
  })

  const allocations: SubstitutionAllocationLine[] = []
  const shortages: SubstitutionShortageLine[] = []
  const demandResults: SubstitutionDemandResult[] = []

  for (const demand of sortedDemands) {
    const acceptedProductIds = cleanAcceptedProducts(demand)
    const supplies = suppliesByGroup.get(groupKey(demand.warehouseId, demand.productFamily)) ?? []
    const exact = allocateFromSupplies({
      supplies,
      demand,
      acceptedProductIds,
      productIds: [demand.requestedProductId],
      remainingQtyTon: roundQty(demand.qtyTon),
    })
    const substituteProductIds = acceptedProductIds.filter((productId) => productId !== demand.requestedProductId)
    const substitute = exact.remainingQtyTon > 0.000001 && substituteProductIds.length
      ? allocateFromSupplies({
          supplies,
          demand,
          acceptedProductIds,
          productIds: substituteProductIds,
          remainingQtyTon: exact.remainingQtyTon,
        })
      : { remainingQtyTon: exact.remainingQtyTon, allocatedQtyTon: 0, allocations: [] }

    const allocatedQtyTon = roundQty(exact.allocatedQtyTon + substitute.allocatedQtyTon)
    const shortageQtyTon = roundQty(Math.max(demand.qtyTon - allocatedQtyTon, 0))
    allocations.push(...exact.allocations, ...substitute.allocations)
    demandResults.push({
      demandId: demand.id,
      customerId: demand.customerId,
      warehouseId: demand.warehouseId,
      requestedProductId: demand.requestedProductId,
      demandDate: demand.demandDate,
      requiredQtyTon: roundQty(demand.qtyTon),
      allocatedQtyTon,
      shortageQtyTon,
      acceptedProductIds,
    })
    if (shortageQtyTon > 0.000001) {
      shortages.push({
        demandId: demand.id,
        customerId: demand.customerId,
        warehouseId: demand.warehouseId,
        requestedProductId: demand.requestedProductId,
        productFamily: demand.productFamily,
        demandDate: demand.demandDate,
        requiredQtyTon: roundQty(demand.qtyTon),
        allocatedQtyTon,
        shortageQtyTon,
        acceptedProductIds,
      })
    }
  }

  return { allocations, shortages, demandResults }
}
