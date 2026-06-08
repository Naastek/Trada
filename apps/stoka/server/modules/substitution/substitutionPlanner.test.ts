import { describe, expect, it } from 'vitest'
import { planSubstitutableAllocation } from './substitutionPlanner'

describe('substitution planner', () => {
  it('allocates constrained customers before flexible customers without double-counting shared stock', () => {
    const result = planSubstitutableAllocation({
      today: '2026-06-09',
      supplies: [
        {
          sourceId: 'INV-TWY',
          sourceType: 'current_inventory',
          warehouseId: 'WH-001',
          productId: 'SKU-TWY',
          productFamily: '起酥油',
          availableDate: '2026-06-09',
          qtyTon: 100,
        },
        {
          sourceId: 'INV-ZWY',
          sourceType: 'current_inventory',
          warehouseId: 'WH-001',
          productId: 'SKU-ZWY',
          productFamily: '起酥油',
          availableDate: '2026-06-09',
          qtyTon: 80,
        },
      ],
      demands: [
        {
          id: 'DEMAND-TASTIEN',
          customerId: 'CUST-TASTIEN',
          warehouseId: 'WH-001',
          requestedProductId: 'SKU-TWY',
          productFamily: '起酥油',
          demandDate: '2026-06-20',
          qtyTon: 120,
          acceptedProductIds: ['SKU-TWY', 'SKU-ZWY'],
        },
        {
          id: 'DEMAND-A',
          customerId: 'CUST-A',
          warehouseId: 'WH-001',
          requestedProductId: 'SKU-TWY',
          productFamily: '起酥油',
          demandDate: '2026-06-20',
          qtyTon: 70,
          acceptedProductIds: ['SKU-TWY'],
        },
        {
          id: 'DEMAND-B',
          customerId: 'CUST-B',
          warehouseId: 'WH-001',
          requestedProductId: 'SKU-ZWY',
          productFamily: '起酥油',
          demandDate: '2026-06-20',
          qtyTon: 50,
          acceptedProductIds: ['SKU-ZWY'],
        },
      ],
    })

    expect(result.demandResults).toEqual([
      expect.objectContaining({ demandId: 'DEMAND-A', allocatedQtyTon: 70, shortageQtyTon: 0 }),
      expect.objectContaining({ demandId: 'DEMAND-B', allocatedQtyTon: 50, shortageQtyTon: 0 }),
      expect.objectContaining({ demandId: 'DEMAND-TASTIEN', allocatedQtyTon: 60, shortageQtyTon: 60 }),
    ])
    expect(result.allocations.filter((row) => row.demandId === 'DEMAND-TASTIEN')).toEqual([
      expect.objectContaining({ productId: 'SKU-TWY', allocatedQtyTon: 30 }),
      expect.objectContaining({ productId: 'SKU-ZWY', allocatedQtyTon: 30 }),
    ])
    expect(result.shortages).toEqual([
      expect.objectContaining({
        demandId: 'DEMAND-TASTIEN',
        customerId: 'CUST-TASTIEN',
        requestedProductId: 'SKU-TWY',
        shortageQtyTon: 60,
      }),
    ])
  })

  it('rolls supply forward by date and consumes earlier allocations before later demands', () => {
    const result = planSubstitutableAllocation({
      today: '2026-06-09',
      supplies: [
        {
          sourceId: 'INV-TWY',
          sourceType: 'current_inventory',
          warehouseId: 'WH-001',
          productId: 'SKU-TWY',
          productFamily: '起酥油',
          availableDate: '2026-06-09',
          qtyTon: 50,
        },
        {
          sourceId: 'SHIP-ZWY',
          sourceType: 'shipment',
          warehouseId: 'WH-001',
          productId: 'SKU-ZWY',
          productFamily: '起酥油',
          availableDate: '2026-06-25',
          qtyTon: 70,
        },
      ],
      demands: [
        {
          id: 'DEMAND-EARLY',
          customerId: 'CUST-EARLY',
          warehouseId: 'WH-001',
          requestedProductId: 'SKU-TWY',
          productFamily: '起酥油',
          demandDate: '2026-06-20',
          qtyTon: 60,
          acceptedProductIds: ['SKU-TWY', 'SKU-ZWY'],
        },
        {
          id: 'DEMAND-LATE',
          customerId: 'CUST-LATE',
          warehouseId: 'WH-001',
          requestedProductId: 'SKU-ZWY',
          productFamily: '起酥油',
          demandDate: '2026-06-30',
          qtyTon: 80,
          acceptedProductIds: ['SKU-TWY', 'SKU-ZWY'],
        },
      ],
    })

    expect(result.demandResults).toEqual([
      expect.objectContaining({ demandId: 'DEMAND-EARLY', allocatedQtyTon: 50, shortageQtyTon: 10 }),
      expect.objectContaining({ demandId: 'DEMAND-LATE', allocatedQtyTon: 70, shortageQtyTon: 10 }),
    ])
    expect(result.shortages.map((row) => [row.demandId, row.shortageQtyTon])).toEqual([
      ['DEMAND-EARLY', 10],
      ['DEMAND-LATE', 10],
    ])
  })
})
