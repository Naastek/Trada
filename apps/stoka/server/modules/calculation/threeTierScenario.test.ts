// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { calculateAllocationPlan, calculateInventoryRunway, detectInventoryAlerts } from './calculationEngine'

const params = {
  p0LeadDays: 7,
  p1LeadDays: 14,
  p2LeadDays: 30,
  runwayWarningDays: 14,
  runwayCriticalDays: 7,
  overstockDosThresholdDays: 50,
  shipmentDelayWarnDays: 5,
  quotaPeriodGranularity: 'week' as const,
}

describe('three tier demand calculation helpers', () => {
  it('uses configurable risk thresholds for shortages', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      params: { ...params, p0LeadDays: 2, p1LeadDays: 5, p2LeadDays: 10 },
      demands: [{
        id: 'DEM-RISK',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        sourceTier: 'actual_pickup',
        demandDate: '2026-06-08',
        quantityTon: 100,
        safetyStockRatio: 0,
      }],
      inventories: [],
      shipments: [],
      routes: [{
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        warehouseId: 'WH-001',
        routeRole: 'default',
        priority: 1,
        transportDays: 1,
      }],
      consumptionRates: new Map(),
    })

    expect(result.shortages[0].riskLevel).toBe('P2')
  })

  it('calculates runway from inventory minus safety and frozen stock', () => {
    const runways = calculateInventoryRunway({
      inventories: [{
        id: 'INV-RUNWAY',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        availableQtyTon: 80,
        onHandQtyTon: 100,
        safetyStockQtyTon: 20,
        frozenQtyTon: 0,
      }],
      consumptionRates: new Map([['WH-001::SKU-001', 10]]),
    })

    expect(runways[0].runwayDays).toBe(8)
    expect(runways[0].dailyConsumptionTon).toBe(10)
  })

  it('aggregates quota suggestions by period and actual warehouse allocation', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      params,
      demands: [
        {
          id: 'DEM-Q1',
          customerId: 'CUST-001',
          dcId: 'TST-DC-001',
          productId: 'SKU-001',
          sourceTier: 'detailed_nearterm',
          demandDate: '2026-06-08',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
        {
          id: 'DEM-Q2',
          customerId: 'CUST-001',
          dcId: 'TST-DC-001',
          productId: 'SKU-001',
          sourceTier: 'detailed_nearterm',
          demandDate: '2026-06-09',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [
        { id: 'INV-DEFAULT', warehouseId: 'WH-001', productId: 'SKU-001', availableQtyTon: 100 },
        { id: 'INV-BACKUP', warehouseId: 'WH-002', productId: 'SKU-001', availableQtyTon: 100 },
      ],
      shipments: [],
      routes: [
        { customerId: 'CUST-001', dcId: 'TST-DC-001', warehouseId: 'WH-001', routeRole: 'default', priority: 1, transportDays: 1 },
        { customerId: 'CUST-001', dcId: 'TST-DC-001', warehouseId: 'WH-002', routeRole: 'backup', priority: 2, transportDays: 1 },
      ],
      consumptionRates: new Map(),
    })

    expect(result.quotaSuggestions).toEqual([
      expect.objectContaining({ warehouseId: 'WH-001', requiredQtyTon: 100, reservedQtyTon: 100, shortageQtyTon: 0 }),
      expect.objectContaining({ warehouseId: 'WH-002', requiredQtyTon: 100, reservedQtyTon: 100, shortageQtyTon: 0 }),
    ])
  })

  it('does not alert when consumption is zero and alerts overstock when DOS is above threshold', () => {
    const noConsumption = calculateInventoryRunway({
      inventories: [{
        id: 'INV-ZERO',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        availableQtyTon: 100,
        onHandQtyTon: 100,
        safetyStockQtyTon: 0,
        frozenQtyTon: 0,
      }],
      consumptionRates: new Map([['WH-001::SKU-001', 0]]),
    })
    expect(detectInventoryAlerts(noConsumption, params)).toEqual([])

    const overstock = calculateInventoryRunway({
      inventories: [{
        id: 'INV-OVERSTOCK',
        warehouseId: 'WH-002',
        productId: 'SKU-001',
        availableQtyTon: 600,
        onHandQtyTon: 600,
        safetyStockQtyTon: 0,
        frozenQtyTon: 0,
      }],
      consumptionRates: new Map([['WH-002::SKU-001', 10]]),
    })
    expect(detectInventoryAlerts(overstock, params)[0]).toMatchObject({
      alertType: 'overstock',
      riskLevel: 'P2',
      productId: 'SKU-001',
    })
  })
})
