import { describe, expect, it } from 'vitest'
import { mapDealRows, nowIso, type CostRow, type DealRow, type LegRow, type TermsRow } from './postgresDealRows.js'
import type { FolioReferenceSnapshot } from './domain.js'

const createdAt = new Date('2026-06-01T00:00:00.000Z')
function deal(overrides: Partial<DealRow> = {}): DealRow {
  return {
    id: 'D-1', code: 'D-1', product_id: null, product_name: null, category: '食品',
    customer_group_id: null, customer_group_name: null, business_portfolio_id: null, business_portfolio_name: null,
    customer_party_id: null, customer_name: null, owner_auth_user_id: 'USER-1',
    committed_quantity: null, execution_start_date: null, execution_end_date: null, currency: null,
    status: 'active', current_terms_version: 0, created_at: createdAt, updated_at: createdAt,
    ...overrides,
  }
}
function term(id: string, version: number): TermsRow {
  return { id, deal_id: 'D-1', version, tax_basis: 'tax_inclusive', created_at: createdAt }
}
function leg(termsVersionId: string, direction: LegRow['direction'], price: string): LegRow {
  return { terms_version_id: termsVersionId, direction, party_id: direction, unit_price: price, tax_rate: null,
    price_basis: 'delivered', payment_days: 30 }
}
function cost(id: string): CostRow {
  return { id, terms_version_id: 'T-2', label: id, amount: '1.00' }
}

describe('Postgres deal row mapping', () => {
  it('preserves nullable fields and the supplied deal order', () => {
    const result = mapDealRows([deal({ id: 'D-2' }), deal()], [], [], [], new Map())
    expect(result.map((row) => row.id)).toEqual(['D-2', 'D-1'])
    expect(result[0]).toMatchObject({ productId: null, productName: null, customerGroupName: null,
      customerName: null, committedQuantity: null, terms: [], createdAt: '2026-06-01T00:00:00.000Z' })
  })

  it('keeps database term and direct-cost order, and the first duplicate direction row', () => {
    const result = mapDealRows([deal()], [term('T-2', 2), term('T-1', 1)], [
      leg('T-2', 'purchase', '8.00'), leg('T-2', 'purchase', '99.00'), leg('T-2', 'sale', '10.00'),
      leg('T-1', 'purchase', '5.00'), leg('T-1', 'sale', '6.00'),
    ], [cost('C-2'), cost('C-1')], new Map())
    expect(result[0]?.terms.map((row) => row.version)).toEqual([2, 1])
    expect(result[0]?.terms[0]).toMatchObject({ purchaseUnitPrice: '8.00', saleUnitPrice: '10.00' })
    expect(result[0]?.terms[0]?.directCosts.map((row) => row.id)).toEqual(['C-2', 'C-1'])
  })

  it('prefers the frozen Folio name and falls back for an absent reference', () => {
    const result = mapDealRows([deal({ product_id: 'P-1', product_name: '现名', customer_party_id: 'C-1', customer_name: '客户现名' })],
      [], [], [], new Map<string, FolioReferenceSnapshot[]>([['D-1', [{ sourceTable: 'products', sourceRecordId: 'P-1',
        selectedAt: '2026-06-01T00:00:00.000Z', selectionMode: 'initial', fields: { name: '当时名称' }, revisions: [] }]]]))
    expect(result[0]).toMatchObject({ productName: '当时名称', customerName: '客户现名' })
  })

  it('handles empty rows and preserves timestamp conversion and invalid-date failure', () => {
    expect(mapDealRows([], [], [], [], new Map())).toEqual([])
    expect(nowIso('2026-06-01T08:00:00+08:00')).toBe('2026-06-01T00:00:00.000Z')
    expect(() => nowIso('invalid')).toThrow(RangeError)
    const timestamp = createdAt.getTime()
    expect(nowIso(createdAt)).toBe('2026-06-01T00:00:00.000Z')
    expect(createdAt.getTime()).toBe(timestamp)
  })

  it('preserves blank and missing frozen names and does not change inputs', () => {
    const deals = [deal({ product_id: 'P-1', product_name: '现名' })]
    const references = new Map<string, FolioReferenceSnapshot[]>([['D-1', [
      { sourceTable: 'products', sourceRecordId: 'P-1', selectedAt: '2026-06-01',
        selectionMode: 'initial', fields: { name: '当时\r\n名称' }, revisions: [] },
      { sourceTable: 'products', sourceRecordId: 'P-1', selectedAt: '2026-06-02',
        selectionMode: 'initial', fields: { name: '后续重复' }, revisions: [] },
    ]]])
    const before = structuredClone({ deals, references })
    expect(mapDealRows(deals, [], [], [], references)[0]?.productName).toBe('当时\r\n名称')
    expect({ deals, references }).toEqual(before)
    references.get('D-1')![0]!.fields = { name: '' }
    expect(mapDealRows(deals, [], [], [], references)[0]?.productName).toBe('')
    references.get('D-1')![0]!.fields = {}
    expect(mapDealRows(deals, [], [], [], references)[0]?.productName).toBe('当时名称未记录')
  })
})
