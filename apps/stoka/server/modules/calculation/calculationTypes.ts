export type DemandInput = {
  id: string
  customerId: string
  dcId: string
  productId: string
  demandType?: string
  sourceTier?: string
  demandDate: string
  quantityTon: number
  safetyStockRatio: number
}

export type InventoryInput = {
  id: string
  warehouseId: string
  productId: string
  availableQtyTon: number
  onHandQtyTon?: number
  safetyStockQtyTon?: number
  frozenQtyTon?: number
}

export type ShipmentInput = {
  id: string
  warehouseId: string
  productId: string
  quantityTon: number
  expectedAvailableDate: string
  eta?: string | null
}

export type RouteInput = {
  customerId: string
  dcId: string
  warehouseId: string
  routeRole: 'default' | 'backup'
  priority: number
  transportDays: number
}

export type AllocationOutput = {
  demandId: string
  customerId: string
  dcId: string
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
  dcId: string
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
  dcId: string | null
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
  shipmentDelayWarnDays: number
  quotaPeriodGranularity: 'week' | 'month'
}

export type QuotaSuggestionOutput = {
  demandId: string | null
  customerId: string
  dcId: string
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
  inventories: InventoryInput[]
  shipments: ShipmentInput[]
  routes: RouteInput[]
  consumptionRates?: Map<string, number>
}

export type CalculationResult = {
  allocations: AllocationOutput[]
  shortages: ShortageOutput[]
  alerts: AlertOutput[]
  quotaSuggestions: QuotaSuggestionOutput[]
}
