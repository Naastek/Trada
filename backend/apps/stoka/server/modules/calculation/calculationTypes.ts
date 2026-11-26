export type DemandInput = {
  id: string
  customerId: string
  warehouseId: string
  productId: string
  productFamily?: string
  acceptedProductIds?: string[]
  demandDate: string
  quantityTon: number
}

/** Confirmed Feishu Sheets closing balance, the only inventory fact. */
export type InventoryInput = {
  id: string
  warehouseId: string
  productId: string
  productFamily?: string
  onHandQtyTon: number
}

/** Request-local balance after replaying events from a dated inventory fact. */
export type ProjectedInventoryInput = InventoryInput & {
  projectedQtyTon: number
}

export type ShipmentInput = {
  id: string
  warehouseId: string
  productId: string
  productFamily?: string
  quantityTon: number
  expectedAvailableDate: string
  eta?: string | null
}

export type CustomerOrderInput = {
  id: string
  customerId: string
  warehouseId: string
  productId: string
  productFamily?: string
  acceptedProductIds?: string[]
  arrivalDate: string
  /** Physical port-warehouse departure date: coalesce(pickup_date, shipping_date, arrival_date). */
  warehouseDeductionDate?: string
  /** pending_pickup orders have not yet left the warehouse and always deduct after balanceDate D. */
  pickupStatus?: 'pending_pickup' | 'picked_up'
  quantityTon: number
}

export type AllocationOutput = {
  demandId: string
  customerId: string
  productId: string
  sourceType: 'current_inventory' | 'shipment'
  sourceId: string
  sourceWarehouseId: string
  requiredDate: string
  availableDate: string
  allocatedQtyTon: number
}

export type ShortageOutput = {
  demandId: string
  customerId: string
  warehouseId: string
  productId: string
  demandDate: string
  requiredQtyTon: number
  allocatedQtyTon: number
  shortageQtyTon: number
  affectedWarehouseId: string | null
  reason: string
  riskLevel: 'P0' | 'P1' | 'P2' | 'P3'
  suggestedAction: string
}

export type AlertOutput = {
  alertType: string
  riskLevel: 'P0' | 'P1' | 'P2' | 'P3'
  customerId: string | null
  warehouseId: string | null
  productId: string | null
  affectedQtyTon: number | null
  affectedDate: string | null
  reason: string
  suggestedAction: string
}

export type AlertParams = {
  p0LeadDays: number
  p1LeadDays: number
  p2LeadDays: number
  runwayWarningDays: number
  runwayCriticalDays: number
  overstockDosThresholdDays: number
}

export type ReplenishmentRequirementOutput = {
  demandId: string | null
  customerId: string
  warehouseId: string
  productId: string
  periodStart: string
  periodEnd: string
  requiredQtyTon: number
  reservedQtyTon: number
  shortageQtyTon: number
}

export type CalculationInput = {
  today: string
  params?: AlertParams
  demands: DemandInput[]
  customerOrders?: CustomerOrderInput[]
  inventories: Array<InventoryInput | ProjectedInventoryInput>
  shipments: ShipmentInput[]
  consumptionRates?: Map<string, number>
}

export type CalculationResult = {
  allocations: AllocationOutput[]
  shortages: ShortageOutput[]
  alerts: AlertOutput[]
  replenishmentRequirements: ReplenishmentRequirementOutput[]
}
