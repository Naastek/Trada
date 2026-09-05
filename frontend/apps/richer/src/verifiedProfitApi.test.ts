import { describe, expect, it, vi } from 'vitest'
import { verifiedProfitApi, type CreateVerifiedProfitDeclarationInput } from './verifiedProfitApi'

const component = { state: 'verified_zero' as const, source: 'none' as const, sourceIds: [], verificationBasis: '已核对本月无该项', evidenceDocumentIds: [] }

describe('verified profit API', () => {
  it('loads the exact review scope and saves a revision with idempotency and component evidence', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ review: { dealId: 'deal-1', month: '2026-09', currency: 'CNY' } }), { status: 200 })).mockResolvedValueOnce(new Response(JSON.stringify({ declaration: { id: 'declaration-1', revision: 1 } }), { status: 201 }))
    vi.stubGlobal('fetch', fetch)
    await verifiedProfitApi.review('deal-1', '2026-09', 'CNY')
    const input: CreateVerifiedProfitDeclarationInput = { month: '2026-09', currency: 'CNY', baseRevision: 0, reason: '已逐项核对', evidenceDocumentIds: ['doc-1'], idempotencyKey: 'request-1', components: { freight: { ...component, source: 'freight_orders', sourceIds: ['freight-1'], evidenceDocumentIds: ['doc-1'] }, directCost: { ...component, source: 'profit_snapshots' }, otherCost: { ...component, source: 'other_costs' }, adjustments: { ...component, source: 'contract_amount_items', decisions: [] }, specialLoss: component } }
    await verifiedProfitApi.create('deal-1', input)
    expect(String(fetch.mock.calls[0][0])).toContain('/trade-deals/deal-1/verified-profit-review?month=2026-09&currency=CNY')
    expect(new Headers(fetch.mock.calls[1][1].headers).get('Idempotency-Key')).toBe('request-1')
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ baseRevision: 0, evidenceDocumentIds: ['doc-1'], components: { freight: { verificationBasis: '已核对本月无该项', evidenceDocumentIds: ['doc-1'] } } })
  })
})
