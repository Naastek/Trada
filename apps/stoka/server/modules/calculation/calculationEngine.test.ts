// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { calculateAllocationPlan, calculateAvailableDate, calculateCurrentAvailableInventory } from './calculationEngine'

describe('calculation engine', () => {
  it('calculates expected available date from ETA', () => {
    expect(
      calculateAvailableDate({
        eta: '2026-06-01',
        productionDays: 15,
        oceanDays: 30,
        customsDays: 7,
        inspectionDelayDays: 5,
        portToWarehouseDays: 3,
      }),
    ).toBe('2026-06-16')
  })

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
          dcId: 'TST-DC-001',
          productId: 'SKU-001',
          demandType: 'precise',
          demandDate: '2026-06-10',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-002', availableQtyTon: 100 }],
      shipments: [],
      routes: [
        {
          customerId: 'CUST-001',
          dcId: 'TST-DC-001',
          warehouseId: 'WH-001',
          routeRole: 'default',
          priority: 1,
          transportDays: 1,
        },
      ],
    })
    expect(result.allocations).toHaveLength(0)
    expect(result.shortages[0].shortageQtyTon).toBe(100)
  })

  it('uses default warehouse and ignores backup warehouse for formal allocation', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          dcId: 'TST-DC-002',
          productId: 'SKU-001',
          demandType: 'precise',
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
      routes: [
        {
          customerId: 'CUST-001',
          dcId: 'TST-DC-002',
          warehouseId: 'WH-003',
          routeRole: 'default',
          priority: 1,
          transportDays: 2,
        },
        {
          customerId: 'CUST-001',
          dcId: 'TST-DC-002',
          warehouseId: 'WH-002',
          routeRole: 'backup',
          priority: 2,
          transportDays: 4,
        },
      ],
    })
    expect(result.allocations.map((row) => row.sourceWarehouseId)).toEqual(['WH-003'])
    expect(result.shortages[0].shortageQtyTon).toBe(200)
  })

  it('uses future shipment only when it can reach demand date', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          dcId: 'TST-DC-002',
          productId: 'SKU-001',
          demandType: 'precise',
          demandDate: '2026-06-20',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [],
      shipments: [{ id: 'SHIP-001', warehouseId: 'WH-003', productId: 'SKU-001', quantityTon: 100, expectedAvailableDate: '2026-06-18' }],
      routes: [
        {
          customerId: 'CUST-001',
          dcId: 'TST-DC-002',
          warehouseId: 'WH-003',
          routeRole: 'default',
          priority: 1,
          transportDays: 2,
        },
      ],
    })
    expect(result.allocations[0].sourceType).toBe('shipment')
    expect(result.shortages).toHaveLength(0)
  })

  it('does not use current inventory when route transit cannot meet demand date', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          dcId: 'TST-DC-002',
          productId: 'SKU-001',
          demandType: 'precise',
          demandDate: '2026-06-03',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [{ id: 'INV-001', warehouseId: 'WH-003', productId: 'SKU-001', availableQtyTon: 100 }],
      shipments: [],
      routes: [
        {
          customerId: 'CUST-001',
          dcId: 'TST-DC-002',
          warehouseId: 'WH-003',
          routeRole: 'default',
          priority: 1,
          transportDays: 5,
        },
      ],
    })

    expect(result.allocations).toHaveLength(0)
    expect(result.shortages[0].shortageQtyTon).toBe(100)
  })

  it('creates a master data alert when route mapping is missing', () => {
    const result = calculateAllocationPlan({
      today: '2026-06-01',
      demands: [
        {
          id: 'DEM-001',
          customerId: 'CUST-001',
          dcId: 'TST-DC-999',
          productId: 'SKU-001',
          demandType: 'precise',
          demandDate: '2026-06-20',
          quantityTon: 100,
          safetyStockRatio: 0,
        },
      ],
      inventories: [],
      shipments: [],
      routes: [],
    })

    expect(result.alerts[0].alertType).toBe('master_data_missing')
    expect(result.shortages[0].reason).toBe('客户 DC 未配置供货仓映射')
  })
})
