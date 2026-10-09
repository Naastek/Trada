// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { planExactSkuAllocation, type ExactSkuDemandInput, type ExactSkuSupplyInput } from './exactSkuAllocation'

const supply = (
  sourceId: string, availableDate: string, qtyTon: number,
  productId = 'SKU-A', warehouseId = 'WH-A',
): ExactSkuSupplyInput => ({ sourceId, availableDate, qtyTon, productId, warehouseId, sourceType: 'shipment' })

const demand = (
  id: string, demandDate: string, qtyTon: number,
  productId = 'SKU-A', warehouseId = 'WH-A',
): ExactSkuDemandInput => ({ id, demandDate, qtyTon, productId, warehouseId, customerId: 'CUST-A' })

describe('exact SKU allocation', () => {
  it('uses eligible lots by date and source ID, preserving input order for identical ties', () => {
    const result = planExactSkuAllocation({
      supplies: [
        supply('LATE', '2026-09-03', 10),
        supply('SAME', '2026-09-01', 0.3),
        supply('SAME', '2026-09-01', 0.4),
        supply('EARLY', '2026-09-01', 0.2),
      ],
      demands: [demand('D1', '2026-09-01', 0.6), demand('D2', '2026-09-02', 0.3), demand('D3', '2026-09-03', 1)],
    })
    expect(result.allocations.map(({ demandId, sourceId, allocatedQtyTon }) => [demandId, sourceId, allocatedQtyTon])).toEqual([
      ['D1', 'EARLY', 0.2], ['D1', 'SAME', 0.3], ['D1', 'SAME', 0.1],
      ['D2', 'SAME', 0.3], ['D3', 'LATE', 1],
    ])
    expect(result.shortages).toEqual([])
  })

  it('keeps warehouse and physical SKU separate and reports later supply as unavailable', () => {
    const result = planExactSkuAllocation({
      supplies: [
        supply('OTHER-SKU', '2026-09-01', 10, 'SKU-B'),
        supply('OTHER-WH', '2026-09-01', 10, 'SKU-A', 'WH-B'),
        supply('FUTURE', '2026-09-03', 10),
      ],
      demands: [demand('D1', '2026-09-02', 2), demand('D2', '2026-09-03', 2)],
    })
    expect(result.allocations.map(({ demandId, sourceId, allocatedQtyTon }) => [demandId, sourceId, allocatedQtyTon])).toEqual([
      ['D2', 'FUTURE', 2],
    ])
    expect(result.shortages.map(({ demandId, shortageQtyTon }) => [demandId, shortageQtyTon])).toEqual([['D1', 2]])
  })

  it('excludes nonpositive and subthreshold lots and rounds fractional remainder to six places', () => {
    const result = planExactSkuAllocation({
      supplies: [
        supply('ZERO', '2026-09-01', 0), supply('NEG', '2026-09-01', -2),
        supply('TINY', '2026-09-01', 0.000001), supply('VALID', '2026-09-01', 1.000001),
      ],
      demands: [
        demand('NEG-DEMAND', '2026-09-01', -2), demand('ZERO-DEMAND', '2026-09-01', 0),
        demand('FRACTION', '2026-09-01', 0.3333334), demand('REMAINDER', '2026-09-01', 0.666668),
      ],
    })
    expect(result.allocations.map(({ demandId, sourceId, allocatedQtyTon }) => [demandId, sourceId, allocatedQtyTon])).toEqual([
      ['FRACTION', 'VALID', 0.333333], ['REMAINDER', 'VALID', 0.666668],
    ])
    expect(result.demandResults.map(({ demandId, requiredQtyTon, shortageQtyTon }) => [demandId, requiredQtyTon, shortageQtyTon])).toEqual([
      ['FRACTION', 0.333333, 0], ['NEG-DEMAND', 0, 0], ['REMAINDER', 0.666668, 0], ['ZERO-DEMAND', 0, 0],
    ])
  })
})
