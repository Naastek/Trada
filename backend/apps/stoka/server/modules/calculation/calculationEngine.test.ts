// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { calculateAllocationPlan, calculateCurrentAvailableInventory } from './calculationEngine'

describe('calculation engine', () => {
  it('calculates current available inventory', () => {
    expect(
      calculateCurrentAvailableInventory({
        onHandQtyTon: 500,
        allocatedQtyTon: 100,
        safetyStockQtyTon: 25,
      }),
    ).toBe(375)
  })

  it('does not substitute SKU-001 demand with SKU-002 inventory', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          demandDate: '2026-06-10',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-002', availableQtyTon: 100 }],
      shipments: [],
    })
    expect(result.allocations).toHaveLength(0)
    expect(result.shortages[0].shortageQtyTon).toBe(100)
  })

  it('uses customer accepted substitute products without double-counting inventory', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-09',
      demands: [
        {
          id: 'DEMAND-TASTIEN',
          customerId: 'CUST-TASTIEN',
          warehouseId: 'WH-001',
          productId: 'SKU-TWY',
          productFamily: '起酥油',
          acceptedProductIds: ['SKU-TWY', 'SKU-ZWY'],
          demandDate: '2026-06-20',
          quantityTon: 120,
          safetyStockRatio: 0,
        },
        {
          id: 'DEMAND-A',
          customerId: 'CUST-A',
          warehouseId: 'WH-001',
          productId: 'SKU-TWY',
          productFamily: '起酥油',
          acceptedProductIds: ['SKU-TWY'],
          demandDate: '2026-06-20',
          quantityTon: 70,
          safetyStockRatio: 0,
        },
        {
          id: 'DEMAND-B',
          customerId: 'CUST-B',
          warehouseId: 'WH-001',
          productId: 'SKU-ZWY',
          productFamily: '起酥油',
          acceptedProductIds: ['SKU-ZWY'],
          demandDate: '2026-06-20',
          quantityTon: 50,
          safetyStockRatio: 0,
        },
      ],
      inventories: [
        { id: 'INV-TWY', warehouseId: 'WH-001', productId: 'SKU-TWY', productFamily: '起酥油', availableQtyTon: 100 },
        { id: 'INV-ZWY', warehouseId: 'WH-001', productId: 'SKU-ZWY', productFamily: '起酥油', availableQtyTon: 80 },
      ],
      shipments: [],
    })

    expect(result.shortages).toEqual([
      expect.objectContaining({
        demandId: 'DEMAND-TASTIEN',
        productId: 'SKU-TWY',
        allocatedQtyTon: 60,
        shortageQtyTon: 60,
      }),
    ])
    expect(result.allocations.filter((row) => row.demandId === 'DEMAND-TASTIEN')).toEqual([
      expect.objectContaining({ productId: 'SKU-TWY', allocatedQtyTon: 30 }),
      expect.objectContaining({ productId: 'SKU-ZWY', allocatedQtyTon: 30 }),
    ])
  })

  it('does not use another warehouse when the service warehouse is insufficient', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          warehouseId: 'WH-003',
          productId: 'SKU-001',
          demandDate: '2026-06-20',
          quantityTon: 500,
          safetyStockRatio: 0,
        },
      ],
      inventories: [
        { id: 'INV-DEFAULT', warehouseId: 'WH-003', productId: 'SKU-001', availableQtyTon: 300 },
        { id: 'INV-BACKUP', warehouseId: 'WH-002', productId: 'SKU-001', availableQtyTon: 100 },
      ],
      shipments: [],
    })
    expect(result.allocations.map((row) => row.sourceWarehouseId)).toEqual(['WH-003'])
    expect(result.shortages[0].shortageQtyTon).toBe(200)
  })

  it('uses ship schedule only when it can reach demand date', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          warehouseId: 'WH-003',
          productId: 'SKU-001',
          demandDate: '2026-06-20',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [],
      shipments: [{ id: 'SHIP-001', warehouseId: 'WH-003', productId: 'SKU-001', quantityTon: 100, expectedAvailableDate: '2026-06-18' }],
    })
    expect(result.allocations[0].sourceType).toBe('shipment')
    expect(result.shortages).toHaveLength(0)
  })

  it('uses current warehouse inventory by demand date without route transit delay', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          warehouseId: 'WH-003',
          productId: 'SKU-001',
          demandDate: '2026-06-03',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-003', productId: 'SKU-001', availableQtyTon: 100 }],
      shipments: [],
    })

    expect(result.allocations).toHaveLength(1)
    expect(result.allocations[0].allocatedQtyTon).toBe(100)
    expect(result.shortages).toHaveLength(0)
  })

  it('creates a shortage directly against the selected warehouse', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          demandDate: '2026-06-20',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [],
      shipments: [],
    })

    expect(result.alerts).toHaveLength(1)
    expect(result.alerts[0].alertType).toBe('plan_supply_shortage')
    expect(result.shortages[0].reason).toBe('当前库存不足')
  })

  it('lets customer orders consume the shared balance before later plan demand', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      customerOrders: [
        {
          id: 'ORDER-001',
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          outboundDate: '2026-06-10',
          quantityTon: 40,
        },
      ],
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          demandDate: '2026-06-20',
          quantityTon: 80,
          safetyStockRatio: 0,
        },
      ],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-001', availableQtyTon: 100 }],
      shipments: [],
    })

    expect(result.allocations[0].allocatedQtyTon).toBe(60)
    expect(result.shortages).toEqual([
      expect.objectContaining({ demandId: 'DEM-001', allocatedQtyTon: 60, shortageQtyTon: 20 }),
    ])
    expect(result.alerts.filter((alert) => alert.alertType === 'order_coverage_shortage')).toHaveLength(0)
  })

  it('reports the plan shortage against inventory already consumed by an earlier order', () => {
    const result = calculateAllocationPlan({
      today: '2026-09-02',
      customerOrders: [{
        id: 'ORDER-001', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
        outboundDate: '2026-09-02', quantityTon: 80,
      }],
      demands: [{
        id: 'DEM-001', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
        demandDate: '2026-09-03', quantityTon: 50, safetyStockRatio: 0,
      }],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-001', availableQtyTon: 100 }],
      shipments: [],
    })

    expect(result.allocations).toEqual([expect.objectContaining({ allocatedQtyTon: 20 })])
    expect(result.shortages).toEqual([expect.objectContaining({ shortageQtyTon: 30 })])
  })

  it('carries an order shortage into a later arrival before allocating plan demand', () => {
    const result = calculateAllocationPlan({
      today: '2026-09-02',
      customerOrders: [{
        id: 'ORDER-001', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
        outboundDate: '2026-09-02', quantityTon: 20,
      }],
      demands: [{
        id: 'DEM-001', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
        demandDate: '2026-09-03', quantityTon: 20, safetyStockRatio: 0,
      }],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-001', availableQtyTon: 10 }],
      shipments: [{
        id: 'SHIP-001', warehouseId: 'WH-001', productId: 'SKU-001',
        expectedAvailableDate: '2026-09-03', quantityTon: 30,
      }],
    })

    expect(result.allocations).toEqual([expect.objectContaining({ sourceId: 'SHIP-001', allocatedQtyTon: 20 })])
    expect(result.shortages).toHaveLength(0)
    expect(result.alerts).toContainEqual(expect.objectContaining({
      alertType: 'order_coverage_shortage', affectedQtyTon: 10,
    }))
  })

  it('accumulates order coverage globally by outbound date across customers in the same bucket', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      customerOrders: [
        {
          id: 'ORDER-LATE',
          customerId: 'CUST-A',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          outboundDate: '2026-06-09',
          quantityTon: 60,
        },
        {
          id: 'ORDER-EARLY',
          customerId: 'CUST-Z',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          outboundDate: '2026-06-05',
          quantityTon: 60,
        },
      ],
      demands: [],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-001', availableQtyTon: 60 }],
      shipments: [],
    })

    const orderAlerts = result.alerts.filter((alert) => alert.alertType === 'order_coverage_shortage')
    expect(orderAlerts).toEqual([
      expect.objectContaining({ customerId: 'CUST-A', affectedDate: '2026-06-09', affectedQtyTon: 60 }),
    ])
  })

  it('raises a near-term order coverage alert without creating a plan shortage', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      customerOrders: [
        {
          id: 'ORDER-001',
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          outboundDate: '2026-06-08',
          quantityTon: 50,
        },
      ],
      demands: [],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-001', availableQtyTon: 20 }],
      shipments: [],
    })

    expect(result.shortages).toHaveLength(0)
    expect(result.alerts).toContainEqual(expect.objectContaining({
      alertType: 'order_coverage_shortage',
      affectedQtyTon: 30,
      affectedDate: '2026-06-08',
    }))
  })
})
