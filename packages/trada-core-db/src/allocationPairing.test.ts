import { describe, expect, it } from 'vitest'
import { isMissingRelationOrSchemaError, resolveFulfillmentLinePairing } from './allocationPairing.js'

describe('resolveFulfillmentLinePairing', () => {
  it('resolves explicit paired_allocation_id pairs when quantity-conserved', () => {
    const res = resolveFulfillmentLinePairing({
      purchases: [
        { allocationId: 'p1', pairedAllocationId: 's1', qty: 60 },
        { allocationId: 'p2', pairedAllocationId: 's2', qty: 40 },
      ],
      sales: [
        { allocationId: 's1', pairedAllocationId: 'p1', qty: 60 },
        { allocationId: 's2', pairedAllocationId: 'p2', qty: 40 },
      ],
    })
    expect(res.hasAmbiguousMxn).toBe(false)
    expect(res.deterministicPairs).toHaveLength(2)
    expect(res.deterministicPairs.map((p) => [p.purchase.allocationId, p.sale.allocationId, p.qty, p.mode])).toEqual([
      ['p1', 's1', 60, 'explicit'],
      ['p2', 's2', 40, 'explicit'],
    ])
  })

  it('rejects non-conserved explicit paired_allocation_id and falls back to honest ambiguous 2x2', () => {
    const res = resolveFulfillmentLinePairing({
      purchases: [
        { allocationId: 'p1', pairedAllocationId: 's1', qty: 60 },
        { allocationId: 'p2', pairedAllocationId: 's2', qty: 40 },
      ],
      sales: [
        { allocationId: 's1', pairedAllocationId: 'p1', qty: 50 },
        { allocationId: 's2', pairedAllocationId: 'p2', qty: 50 },
      ],
    })
    expect(res.hasAmbiguousMxn).toBe(true)
    expect(res.deterministicPairs).toHaveLength(0)
    expect(res.ambiguousPairs).toHaveLength(4)
    expect(res.ambiguousPairs.every((p) => p.qty === null && p.deterministic === false)).toBe(true)
  })

  it('handles deterministic 1x1, 1xN, and Nx1 structures with conservation', () => {
    const oneToMany = resolveFulfillmentLinePairing({
      purchases: [{ allocationId: 'p1', qty: 100 }],
      sales: [
        { allocationId: 's1', qty: 40 },
        { allocationId: 's2', qty: 60 },
      ],
    })
    expect(oneToMany.hasAmbiguousMxn).toBe(false)
    expect(oneToMany.deterministicPairs.map((p) => [p.purchase.allocationId, p.sale.allocationId, p.qty, p.mode])).toEqual([
      ['p1', 's1', 40, 'unique_1xN'],
      ['p1', 's2', 60, 'unique_1xN'],
    ])

    const manyToOne = resolveFulfillmentLinePairing({
      purchases: [
        { allocationId: 'p1', qty: 35 },
        { allocationId: 'p2', qty: 65 },
      ],
      sales: [{ allocationId: 's1', qty: 100 }],
    })
    expect(manyToOne.hasAmbiguousMxn).toBe(false)
    expect(manyToOne.deterministicPairs.map((p) => [p.purchase.allocationId, p.sale.allocationId, p.qty, p.mode])).toEqual([
      ['p1', 's1', 35, 'unique_Nx1'],
      ['p2', 's1', 65, 'unique_Nx1'],
    ])
  })

  it('never fabricates 1:1 paired tonnage on ambiguous 2x2 (60/40 x 50/50), even when permission-pruned to 1x1', () => {
    const fullAmbiguous = resolveFulfillmentLinePairing({
      purchases: [
        { allocationId: 'p1', qty: 60 },
        { allocationId: 'p2', qty: 40 },
      ],
      sales: [
        { allocationId: 's1', qty: 50 },
        { allocationId: 's2', qty: 50 },
      ],
    })
    expect(fullAmbiguous.hasAmbiguousMxn).toBe(true)
    expect(fullAmbiguous.deterministicPairs).toHaveLength(0)
    expect(fullAmbiguous.ambiguousPairs).toHaveLength(4)
    expect(fullAmbiguous.ambiguousPairs.every((p) => p.qty === null)).toBe(true)
    expect(fullAmbiguous.unpairedPurchases.map((p) => p.allocationId)).toEqual(['p1', 'p2'])
    expect(fullAmbiguous.unpairedSales.map((s) => s.allocationId)).toEqual(['s1', 's2'])

    // Permission-pruned view sees only p1 and s1, but true DB counts are 2x2 -> MUST stay ambiguous!
    const prunedAmbiguous = resolveFulfillmentLinePairing({
      purchases: [{ allocationId: 'p1', qty: 60 }],
      sales: [{ allocationId: 's1', qty: 50 }],
      truePurchaseCount: 2,
      trueSaleCount: 2,
    })
    expect(prunedAmbiguous.hasAmbiguousMxn).toBe(true)
    expect(prunedAmbiguous.deterministicPairs).toHaveLength(0)
    expect(prunedAmbiguous.ambiguousPairs).toHaveLength(1)
    expect(prunedAmbiguous.ambiguousPairs[0]!.qty).toBeNull()
  })
})

describe('isMissingRelationOrSchemaError', () => {
  it('returns true only for 42P01/3F000 or pg-mem missing relation/schema messages', () => {
    expect(isMissingRelationOrSchemaError({ code: '42P01', message: 'relation does not exist' })).toBe(true)
    expect(isMissingRelationOrSchemaError({ code: '3F000', message: 'schema does not exist' })).toBe(true)
    expect(isMissingRelationOrSchemaError(new Error('relation "pacta.dispatch_batches" does not exist'))).toBe(true)

    expect(isMissingRelationOrSchemaError({ code: '42501', message: 'permission denied' })).toBe(false)
    expect(isMissingRelationOrSchemaError({ code: '57014', message: 'query canceled due to timeout' })).toBe(false)
    expect(isMissingRelationOrSchemaError({ code: '08006', message: 'connection failure' })).toBe(false)
    expect(isMissingRelationOrSchemaError({ code: '42601', message: 'syntax error' })).toBe(false)
    expect(isMissingRelationOrSchemaError(new Error('connection reset by peer'))).toBe(false)
  })
})
