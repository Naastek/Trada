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
    onHandQtyTon: 100,
    ...overrides,
  }
}

function order(overrides: Partial<CustomerOrderInput> = {}): CustomerOrderInput {
  return {
    id: 'ORDER-A',
    customerId: 'CUST-A',
    warehouseId: 'WH-A',
    productId: 'SKU-A',
    arrivalDate: '2026-09-02',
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
      order({ id: 'ORDER-SAME', arrivalDate: '2026-09-07' }),
      order({ id: 'ORDER-NEXT', arrivalDate: '2026-09-08' }),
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
        order({ id: 'ORDER-OLD', arrivalDate: '2026-09-01', quantityTon: 777 }),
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

    expect(result.inventories[0]).toMatchObject({ projectedQtyTon: 80, onHandQtyTon: 100 })
    expect(result.shipments).toEqual([expect.objectContaining({ id: 'SHIP-TODAY', quantityTon: 5 })])
  })

  it('keeps historical replay on the requested SKU even when a substitute is configured', () => {
    const result = replayEffectiveInventoryBaseline({
      runDate: '2026-09-04',
      inventories: [
        inventory({ id: 'INV-A', onHandQtyTon: 10 }),
        inventory({ id: 'INV-B', productId: 'SKU-B', onHandQtyTon: 20 }),
        inventory({ id: 'INV-OTHER-WH', warehouseId: 'WH-B', onHandQtyTon: 50 }),
      ],
      historicalOrders: [],
      historicalPlanDemands: [demand({
        quantityTon: 25,
        acceptedProductIds: ['SKU-A', 'SKU-B'],
      })],
      shipments: [],
    })

    expect(result.inventories.map((row) => [row.id, row.projectedQtyTon])).toEqual([
      ['INV-A', -15],
      ['INV-B', 20],
      ['INV-OTHER-WH', 50],
    ])
  })

  it('carries a historical shortage forward so a later arrival offsets it exactly once', () => {
    const source = {
      runDate: '2026-09-04',
      inventories: [inventory({ onHandQtyTon: 10 })],
      historicalOrders: [order({ quantityTon: 20 })],
      historicalPlanDemands: [],
      shipments: [shipment({ expectedAvailableDate: '2026-09-03', quantityTon: 30 })],
    }
    const before = structuredClone(source)
    const first = replayEffectiveInventoryBaseline(source)
    const second = replayEffectiveInventoryBaseline(source)

    expect(first.inventories[0].projectedQtyTon).toBe(20)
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
      order({ arrivalDate: '2026-09-08' }),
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

  it('keeps past uncommitted plan out of replay and uses only exact-SKU future demand', () => {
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
      orderedBoxQty: 0,
      scheduleStartDate: '2026-09-10',
      lifecycleStatus: 'in_progress',
      remainingStartDate: '2026-09-10',
      remainingEndDate: '2026-09-11',
    }))
    const inventories = [
      inventory({ id: 'INV-A', balanceDate: '2026-09-07', onHandQtyTon: 10 }),
      inventory({ id: 'INV-B', productId: 'SKU-B', balanceDate: '2026-09-07', onHandQtyTon: 0 }),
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
    expect(isoTimeline.every((demand) => demand.demandDate >= '2026-09-10')).toBe(true)
    expect(dailyTimeline.every((demand) => demand.demandDate >= '2026-09-10')).toBe(true)
    expect(isoBaseline.inventories.map((row) => [row.productId, row.projectedQtyTon])).toEqual([
      ['SKU-A', 10], ['SKU-B', 20],
    ])
    expect(dailyBaseline.inventories).toEqual(isoBaseline.inventories)

    const isoFuture = calculateAllocationPlan({
      today: '2026-09-10', inventories: isoBaseline.inventories, shipments: isoBaseline.shipments,
      demands: isoTimeline.filter((demand) => demand.demandDate >= '2026-09-10'),
    })
    const dailyFuture = calculateAllocationPlan({
      today: '2026-09-10', inventories: dailyBaseline.inventories, shipments: dailyBaseline.shipments,
      demands: dailyTimeline.filter((demand) => demand.demandDate >= '2026-09-10'),
    })
    expect(isoFuture.shortages.length).toBeGreaterThan(0)
    expect(dailyFuture.shortages.length).toBeGreaterThan(0)
    expect(isoFuture.allocations.every((row) => row.productId === 'SKU-A')).toBe(true)
    expect(dailyFuture.allocations.every((row) => row.productId === 'SKU-A')).toBe(true)
  })

  it('clips each bucket to D+1 before creating an ISO-week replay point', () => {
    const rows: PlanSupplyInputRow[] = [{
      splitId: 'SPLIT-B', planId: 'PLAN-B', customerId: 'CUST-B', warehouseId: 'WH-B', productId: 'SKU-B',
      planStartDate: '2026-09-07', planEndDate: '2026-09-13', splitQtyTon: 70, bufferedQtyTon: 70,
      splitBoxQty: 7000, packageWeightKg: 10,
      amplificationPct: 100, lifecycleStatus: 'in_progress',
      orderedBoxQty: 0, scheduleStartDate: '2026-09-07',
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

  it('uses physical warehouseDepartureDate on D boundary and keeps pending_pickup orders after D', () => {
    const inv = inventory({ balanceDate: '2026-09-07', onHandQtyTon: 100 })
    const filtered = filterOrdersAfterInventoryBalance([
      // Already physically departed on D=09-07 even though arrivalDate=09-09 > D -> MUST NOT double-deduct!
      order({
        id: 'DEPARTED-ON-D',
        arrivalDate: '2026-09-09',
        warehouseDeductionDate: '2026-09-07',
        pickupStatus: 'picked_up',
        quantityTon: 16,
      }),
      // Physically departed on D+1=09-08 -> deducts once
      order({
        id: 'DEPARTED-AFTER-D',
        arrivalDate: '2026-09-10',
        warehouseDeductionDate: '2026-09-08',
        pickupStatus: 'picked_up',
        quantityTon: 12,
      }),
      // Not yet picked up (pending_pickup) even with orderDate <= D -> still sitting in warehouse on D, must deduct at D+1!
      order({
        id: 'PENDING-PICKUP',
        arrivalDate: '2026-09-07',
        warehouseDeductionDate: '2026-09-07',
        pickupStatus: 'pending_pickup',
        quantityTon: 8,
      }),
    ], [inv], '2026-09-10')

    expect(filtered.map((o) => ({ id: o.id, date: o.warehouseDeductionDate }))).toEqual([
      { id: 'DEPARTED-AFTER-D', date: '2026-09-08' },
      { id: 'PENDING-PICKUP', date: '2026-09-08' },
    ])
  })
})
