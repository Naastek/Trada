// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { CustomerOrderInput, DemandInput, ShipmentInput } from './calculationTypes'
import { expandPlanSupplyDemands, type PlanSupplyInputRow } from '../customerPlan/customerPlanService'
import { calculateAllocationPlan } from './calculationEngine'
import {
  clipPlanSupplyInputsAfterInventoryBalance,
  filterOrdersAfterInventoryBalance,
  replayEffectiveInventoryBaseline,
  type DatedInventoryInput,
} from './effectiveInventoryBaseline'

function inventory(overrides: Partial<DatedInventoryInput> = {}): DatedInventoryInput {
  return {
    id: 'INV-A',
    warehouseId: 'WH-A',
    productId: 'SKU-A',
    productFamily: 'FAMILY-A',
    balanceDate: '2026-09-01',
    availableQtyTon: 100,
    onHandQtyTon: 115,
    allocatedQtyTon: 10,
    frozenQtyTon: 5,
    safetyStockQtyTon: 0,
    ...overrides,
  }
}

function order(overrides: Partial<CustomerOrderInput> = {}): CustomerOrderInput {
  return {
    id: 'ORDER-A',
    customerId: 'CUST-A',
    warehouseId: 'WH-A',
    productId: 'SKU-A',
    outboundDate: '2026-09-02',
    quantityTon: 20,
    ...overrides,
  }
}

function demand(overrides: Partial<DemandInput> = {}): DemandInput {
  return {
    id: 'PLAN-A',
    customerId: 'CUST-A',
    warehouseId: 'WH-A',
    productId: 'SKU-A',
    productFamily: 'FAMILY-A',
    acceptedProductIds: ['SKU-A'],
    demandDate: '2026-09-03',
    quantityTon: 10,
    safetyStockRatio: 0,
    ...overrides,
  }
}

function shipment(overrides: Partial<ShipmentInput> = {}): ShipmentInput {
  return {
    id: 'SHIP-A',
    warehouseId: 'WH-A',
    productId: 'SKU-A',
    productFamily: 'FAMILY-A',
    expectedAvailableDate: '2026-09-06',
    quantityTon: 40,
    ...overrides,
  }
}

describe('effective inventory baseline', () => {
  it('excludes events on the stock balance date and clips future plan supply to D+1', () => {
    const sameDayInventory = inventory({ balanceDate: '2026-09-07' })
    expect(filterOrdersAfterInventoryBalance([
      order({ id: 'ORDER-SAME', outboundDate: '2026-09-07' }),
      order({ id: 'ORDER-NEXT', outboundDate: '2026-09-08' }),
    ], [sameDayInventory], '2026-09-07').map((row) => row.id)).toEqual(['ORDER-NEXT'])

    const clipped = clipPlanSupplyInputsAfterInventoryBalance([{
      warehouseId: 'WH-A',
      productId: 'SKU-A',
      remainingStartDate: '2026-09-07',
      remainingEndDate: '2026-09-10',
    }], [sameDayInventory], '2026-09-07')
    expect(clipped[0].remainingStartDate).toBe('2026-09-08')

    const replayed = replayEffectiveInventoryBaseline({
      runDate: '2026-09-07',
      inventories: [sameDayInventory],
      historicalOrders: [],
      historicalPlanDemands: [],
      shipments: [shipment({ expectedAvailableDate: '2026-09-07' })],
    })
    expect(replayed.shipments).toEqual([])
  })

  it('replays D+1 through yesterday with shared order, plan, and arrival consumption', () => {
    const result = replayEffectiveInventoryBaseline({
      runDate: '2026-09-07',
      inventories: [inventory()],
      historicalOrders: [
        order({ id: 'ORDER-OLD', outboundDate: '2026-09-01', quantityTon: 777 }),
        order(),
      ],
      historicalPlanDemands: ['03', '04', '05', '06'].map((day) => demand({
        id: `PLAN-${day}`,
        demandDate: `2026-09-${day}`,
      })),
      shipments: [
        shipment({ id: 'SHIP-OLD', expectedAvailableDate: '2026-08-30', quantityTon: 777 }),
        shipment(),
        shipment({ id: 'SHIP-TODAY', expectedAvailableDate: '2026-09-07', quantityTon: 5 }),
      ],
    })

    expect(result.inventories[0]).toMatchObject({ availableQtyTon: 80, onHandQtyTon: 95 })
    expect(result.shipments).toEqual([expect.objectContaining({ id: 'SHIP-TODAY', quantityTon: 5 })])
  })

  it('keeps historical replay on the requested SKU even when a substitute is configured', () => {
    const result = replayEffectiveInventoryBaseline({
      runDate: '2026-09-04',
      inventories: [
        inventory({ id: 'INV-A', availableQtyTon: 10, onHandQtyTon: 10, allocatedQtyTon: 0, frozenQtyTon: 0 }),
        inventory({ id: 'INV-B', productId: 'SKU-B', availableQtyTon: 20, onHandQtyTon: 20, allocatedQtyTon: 0, frozenQtyTon: 0 }),
        inventory({ id: 'INV-OTHER-WH', warehouseId: 'WH-B', availableQtyTon: 50, onHandQtyTon: 50, allocatedQtyTon: 0, frozenQtyTon: 0 }),
      ],
      historicalOrders: [],
      historicalPlanDemands: [demand({
        quantityTon: 25,
        acceptedProductIds: ['SKU-A', 'SKU-B'],
      })],
      shipments: [],
    })

    expect(result.inventories.map((row) => [row.id, row.availableQtyTon])).toEqual([
      ['INV-A', -15],
      ['INV-B', 20],
      ['INV-OTHER-WH', 50],
    ])
  })

  it('carries a historical shortage forward so a later arrival offsets it exactly once', () => {
    const source = {
      runDate: '2026-09-04',
      inventories: [inventory({ availableQtyTon: 10, onHandQtyTon: 10, allocatedQtyTon: 0, frozenQtyTon: 0 })],
      historicalOrders: [order({ quantityTon: 20 })],
      historicalPlanDemands: [],
      shipments: [shipment({ expectedAvailableDate: '2026-09-03', quantityTon: 30 })],
    }
    const before = structuredClone(source)
    const first = replayEffectiveInventoryBaseline(source)
    const second = replayEffectiveInventoryBaseline(source)

    expect(first.inventories[0].availableQtyTon).toBe(20)
    expect(first.shipments).toEqual([])
    expect(second).toEqual(first)
    expect(source).toEqual(before)
  })

  it('does not treat missing or future balance dates as run-date inventory', () => {
    const result = replayEffectiveInventoryBaseline({
      runDate: '2026-09-07',
      inventories: [
        inventory({ id: 'INV-MISSING', balanceDate: null }),
        inventory({ id: 'INV-FUTURE', balanceDate: '2026-09-08' }),
        inventory({ id: 'INV-STALE', balanceDate: '2025-09-05' }),
      ],
      historicalOrders: [],
      historicalPlanDemands: [],
      shipments: [],
    })
    expect(result.inventories).toEqual([])
  })

  it('removes unknown buckets from every normal downstream calculation input', () => {
    const unknownInventory = inventory({ balanceDate: null })
    const orders = filterOrdersAfterInventoryBalance([
      order({ outboundDate: '2026-09-08' }),
    ], [unknownInventory], '2026-09-07')
    const planRows = clipPlanSupplyInputsAfterInventoryBalance([{
      warehouseId: 'WH-A', productId: 'SKU-A',
      remainingStartDate: '2026-09-08', remainingEndDate: '2026-09-10',
    }], [unknownInventory], '2026-09-07')
    const baseline = replayEffectiveInventoryBaseline({
      runDate: '2026-09-07',
      inventories: [unknownInventory],
      historicalOrders: [],
      historicalPlanDemands: [],
      shipments: [shipment({ expectedAvailableDate: '2026-09-08' })],
    })
    const downstream = calculateAllocationPlan({
      today: '2026-09-07',
      inventories: baseline.inventories,
      shipments: baseline.shipments,
      customerOrders: orders,
      demands: planRows[0].remainingStartDate ? [demand({ demandDate: planRows[0].remainingStartDate })] : [],
    })

    expect({ orders, planRows, baseline }).toMatchObject({
      orders: [],
      planRows: [{ remainingStartDate: null }],
      baseline: { inventories: [], shipments: [] },
    })
    expect(downstream).toMatchObject({ allocations: [], shortages: [], replenishmentRequirements: [] })
  })

  it('preserves a negative net physical balance until later events offset the debt', () => {
    const result = replayEffectiveInventoryBaseline({
      runDate: '2026-09-04',
      inventories: [inventory({
        onHandQtyTon: 5,
        allocatedQtyTon: 8,
        frozenQtyTon: 2,
        availableQtyTon: -5,
      })],
      historicalOrders: [],
      historicalPlanDemands: [],
      shipments: [shipment({ expectedAvailableDate: '2026-09-03', quantityTon: 3 })],
    })
    expect(result.inventories[0]).toMatchObject({ availableQtyTon: -2, onHandQtyTon: 8 })
  })

  it('replays ISO-week and daily plan models independently without consuming a substitute arrival', () => {
    const rows: PlanSupplyInputRow[] = ['fixed', 'flex'].map((customer) => ({
      splitId: `SPLIT-${customer}`,
      planId: `PLAN-${customer}`,
      customerId: customer,
      warehouseId: 'WH-A',
      productId: 'SKU-A',
      planStartDate: '2026-09-08',
      planEndDate: '2026-09-11',
      splitQtyTon: 40,
      splitBoxQty: 4000,
      packageWeightKg: 10,
      bufferedQtyTon: 40,
      amplificationPct: 100,
      horizon: null,
      lifecycleStatus: 'in_progress',
      remainingStartDate: '2026-09-08',
      remainingEndDate: '2026-09-11',
    }))
    const inventories = [
      inventory({ id: 'INV-A', balanceDate: '2026-09-07', availableQtyTon: 10, onHandQtyTon: 10, allocatedQtyTon: 0, frozenQtyTon: 0 }),
      inventory({ id: 'INV-B', productId: 'SKU-B', balanceDate: '2026-09-07', availableQtyTon: 0, onHandQtyTon: 0, allocatedQtyTon: 0, frozenQtyTon: 0 }),
    ]
    const arrival = shipment({ id: 'SHIP-B', productId: 'SKU-B', expectedAvailableDate: '2026-09-09', quantityTon: 20 })
    const clippedRows = clipPlanSupplyInputsAfterInventoryBalance(rows, inventories, '2026-09-10')
    const timelineDemandsFor = (model: 'iso_week_linear' | 'daily_linear') =>
      expandPlanSupplyDemands(clippedRows, model).map((point): DemandInput => ({
        id: point.demandId,
        customerId: point.customerId,
        warehouseId: point.warehouseId,
        productId: point.productId,
        productFamily: 'FAMILY-A',
        acceptedProductIds: point.customerId === 'flex' ? ['SKU-A', 'SKU-B'] : ['SKU-A'],
        demandDate: point.demandDate,
        quantityTon: point.bufferedQtyTon,
        safetyStockRatio: 0,
      }))
    const isoTimeline = timelineDemandsFor('iso_week_linear')
    const dailyTimeline = timelineDemandsFor('daily_linear')

    const isoBaseline = replayEffectiveInventoryBaseline({
      runDate: '2026-09-10', inventories, shipments: [arrival], historicalOrders: [],
      historicalPlanDemands: isoTimeline.filter((demand) => demand.demandDate < '2026-09-10'),
    })
    const dailyBaseline = replayEffectiveInventoryBaseline({
      runDate: '2026-09-10', inventories, shipments: [arrival], historicalOrders: [],
      historicalPlanDemands: dailyTimeline.filter((demand) => demand.demandDate < '2026-09-10'),
    })
    expect(isoBaseline.inventories.map((row) => [row.productId, row.availableQtyTon])).toEqual([
      ['SKU-A', -70], ['SKU-B', 20],
    ])
    expect(dailyBaseline.inventories.map((row) => [row.productId, row.availableQtyTon])).toEqual([
      ['SKU-A', -30], ['SKU-B', 20],
    ])

    const isoFuture = calculateAllocationPlan({
      today: '2026-09-10', inventories: isoBaseline.inventories, shipments: isoBaseline.shipments,
      demands: isoTimeline.filter((demand) => demand.demandDate >= '2026-09-10'),
    })
    const dailyFuture = calculateAllocationPlan({
      today: '2026-09-10', inventories: dailyBaseline.inventories, shipments: dailyBaseline.shipments,
      demands: dailyTimeline.filter((demand) => demand.demandDate >= '2026-09-10'),
    })
    expect(isoFuture.allocations).toEqual([])
    expect(isoFuture.shortages).toEqual([])
    expect(dailyFuture.allocations).toEqual([])
    expect(dailyFuture.shortages).not.toEqual([])
  })

  it('clips each bucket to D+1 before creating an ISO-week replay point', () => {
    const rows: PlanSupplyInputRow[] = [{
      splitId: 'SPLIT-B', planId: 'PLAN-B', customerId: 'CUST-B', warehouseId: 'WH-B', productId: 'SKU-B',
      planStartDate: '2026-09-07', planEndDate: '2026-09-13', splitQtyTon: 70, bufferedQtyTon: 70,
      splitBoxQty: 7000, packageWeightKg: 10,
      amplificationPct: 100, horizon: null, lifecycleStatus: 'in_progress',
      remainingStartDate: '2026-09-07', remainingEndDate: '2026-09-13',
    }]
    const clipped = clipPlanSupplyInputsAfterInventoryBalance(rows, [
      inventory({ id: 'INV-EARLY', warehouseId: 'WH-A', productId: 'SKU-A', balanceDate: '2026-09-01' }),
      inventory({ id: 'INV-LATE', warehouseId: 'WH-B', productId: 'SKU-B', balanceDate: '2026-09-10' }),
    ], '2026-09-14')
    const points = expandPlanSupplyDemands(clipped, 'iso_week_linear', {
      outputFrom: '2026-09-02', outputTo: '2026-09-13',
    })
    expect(points).toEqual([expect.objectContaining({ demandDate: '2026-09-11', bufferedQtyTon: 30 })])
  })
})
