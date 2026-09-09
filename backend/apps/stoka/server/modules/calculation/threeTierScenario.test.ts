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
}

describe('customer plan calculation helpers', () => {
  it('uses configurable risk thresholds for shortages', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      params: { ...params, p0LeadDays: 2, p1LeadDays: 5, p2LeadDays: 10 },
      demands: [{
        id: 'DEM-RISK',
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        demandDate: '2026-06-08',
        quantityTon: 100,
      }],
      inventories: [],
      shipments: [],
      consumptionRates: new Map(),
    })

    expect(result.shortages[0].riskLevel).toBe('P2')
  })

  it('calculates runway from the confirmed on-hand balance', () => {
    const runways = calculateInventoryRunway({
      inventories: [{
        id: 'INV-RUNWAY',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 80,
      }],
      consumptionRates: new Map([['WH-001::SKU-001', 10]]),
    })

    expect(runways[0].runwayDays).toBe(8)
    expect(runways[0].dailyConsumptionTon).toBe(10)
  })

  it('aggregates replenishment requirements by period and actual warehouse allocation', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      params,
      demands: [
        {
          id: 'DEM-Q1',
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          demandDate: '2026-06-08',
          quantityTon: 100,
        },
        {
          id: 'DEM-Q2',
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          demandDate: '2026-06-09',
          quantityTon: 100,
        },
      ],
      inventories: [
        { id: 'INV-DEFAULT', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 },
        { id: 'INV-BACKUP', warehouseId: 'WH-002', productId: 'SKU-001', onHandQtyTon: 100 },
      ],
      shipments: [],
      consumptionRates: new Map(),
    })

    expect(result.replenishmentRequirements).toEqual([
      expect.objectContaining({ warehouseId: 'WH-001', requiredQtyTon: 200, reservedQtyTon: 100, shortageQtyTon: 100 }),
    ])
  })

  it('does not alert when consumption is zero and alerts overstock when DOS is above threshold', () => {
    const noConsumption = calculateInventoryRunway({
      inventories: [{
        id: 'INV-ZERO',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 100,
      }],
      consumptionRates: new Map([['WH-001::SKU-001', 0]]),
    })
    expect(detectInventoryAlerts(noConsumption, params)).toEqual([])

    const overstock = calculateInventoryRunway({
      inventories: [{
        id: 'INV-OVERSTOCK',
        warehouseId: 'WH-002',
        productId: 'SKU-001',
        onHandQtyTon: 600,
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
