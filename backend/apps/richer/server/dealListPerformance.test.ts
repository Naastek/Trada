import { describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import type { RicherActor } from './domain.js'

const actor: RicherActor = { authUserId: 'owner', username: 'owner', displayName: 'Owner', role: 'admin', isPlatformAdmin: true }

describe('historical deal list assembly', () => {
  it('keeps historical order and costs with work proportional to the returned rows', async () => {
    let relationshipReads = 0
    const now = new Date('2026-01-01T00:00:00Z')
    const deals = Array.from({ length: 120 }, (_, i) => ({ id: `d${i}`, product_id: `p${i}`, product_name: 'Current', created_at: now, updated_at: now }))
    const terms = deals.flatMap(deal => [1, 2, 3].map(version => ({ id: `${deal.id}-${version}`, get deal_id() { relationshipReads++; return deal.id }, version, created_at: now })))
    const legs = terms.flatMap(term => ['purchase', 'sale'].map(direction => ({ get terms_version_id() { relationshipReads++; return term.id }, direction, party_id: direction })))
    const costs = terms.flatMap(term => [1, 2].map(i => ({ id: `${term.id}-c${i}`, get terms_version_id() { relationshipReads++; return term.id }, label: `Cost ${i}`, amount: `${i}.00` })))
    const queries: string[] = []
    const pool = { async query(sql: string) {
      queries.push(sql)
      if (sql.includes('from trade_deals')) return { rows: deals }
      if (sql.includes('from folio_reference_snapshots')) return { rows: [{ owner_id: 'd0', snapshot: { sourceTable: 'products', sourceRecordId: 'p0', fields: { name: 'Frozen' } } }] }
      if (sql.includes('from deal_terms_versions')) return { rows: terms }
      if (sql.includes('from deal_leg_terms')) return { rows: legs }
      if (sql.includes('from direct_costs')) return { rows: costs }
      throw new Error('Unexpected query')
    } } as unknown as Pool
    const result = await new PostgresRicherBusinessRepository(pool).listDeals(actor)
    expect(result.map(row => row.id)).toEqual(deals.map(row => row.id))
    expect(result[0].productName).toBe('Frozen')
    expect(result[1].productName).toBe('Current')
    expect(result[0].terms.map(term => term.version)).toEqual([1, 2, 3])
    expect(result[0].terms[1].directCosts).toEqual([
      { id: 'd0-2-c1', label: 'Cost 1', amount: '1.00', allocationPolicy: 'quantity' },
      { id: 'd0-2-c2', label: 'Cost 2', amount: '2.00', allocationPolicy: 'quantity' },
    ])
    expect(queries).toHaveLength(5)
    // A deterministic row-work budget avoids machine-dependent timing assertions.
    expect(relationshipReads).toBeLessThan(10 * (terms.length + legs.length + costs.length))
  })
})
