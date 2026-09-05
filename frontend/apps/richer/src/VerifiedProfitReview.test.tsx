import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Bootstrap, TradeDeal } from './api'
import { VerifiedProfitReview } from './VerifiedProfitReview'

const deal = { id: 'deal-1', code: 'TD-001', currency: 'CNY', status: 'active' } as TradeDeal
const boot = { actor: { role: 'finance' }, capabilities: { settle: true }, currencies: ['CNY'], documents: [], executions: [], legalContracts: [], settlementPeriods: [] } as unknown as Bootstrap
const review = { dealId: 'deal-1', month: '2026-09', currency: 'CNY', baseRevision: 0, canSubmit: true, blockers: [], settlement: { revenueAmount: '1000.00', purchaseAmount: '700.00', receivableLineIds: [], payableLineIds: [] }, components: { freight: { candidates: [{ source: 'freight_orders', sourceIds: ['freight-1'], evidenceDocumentIds: ['doc-1'], amount: '10.00' }, { source: 'other_costs', sourceIds: ['cost-1'], evidenceDocumentIds: ['doc-2'], amount: '20.00' }] }, directCost: { candidates: [] }, otherCost: { candidates: [] }, adjustments: { sourceIds: [], items: [] }, specialLoss: { allowedStates: ['verified_zero', 'not_applicable'] } }, currentDeclaration: null }

describe('verified profit review', () => {
  it('requires an explicit conclusion and swaps a component to exactly one selected source without guessing a profit result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ review }), { status: 200 })))
    render(<VerifiedProfitReview boot={boot} deal={deal} onSaved={vi.fn()} />)
    await screen.findByText('服务端应收 1,000.00 CNY')
    expect(screen.queryByText(/核实结果预览/)).not.toBeInTheDocument()
    const conclusions = screen.getAllByRole('combobox', { name: '选择核实结论' })
    fireEvent.click(conclusions[0]); fireEvent.click(screen.getByRole('option', { name: '核实为零' }))
    expect(screen.queryByRole('combobox', { name: '选择核实来源' })).not.toBeInTheDocument()
    fireEvent.click(conclusions[0]); fireEvent.click(screen.getByRole('option', { name: '已核实' }))
    fireEvent.click(await screen.findByRole('combobox', { name: '选择核实来源' })); fireEvent.click(screen.getByRole('option', { name: /其他费用/ }))
    await waitFor(() => expect(screen.getByRole('region', { name: '运费' })).toHaveTextContent('其他费用'))
  })

  it('retries a failed compact verified-result request for the unchanged scope', async () => {
    let contributionCalls = 0
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes('/reporting/contributions')) {
        contributionCalls += 1
        return Promise.resolve(contributionCalls === 1
          ? new Response(JSON.stringify({ message: '临时不可用' }), { status: 500 })
          : new Response(JSON.stringify({ report: { mode: 'verified', dimension: 'trade_deal', month: '2026-09', scope: 'global', generatedAt: '2026-09-05T00:00:00.000Z', buckets: [] } }), { status: 200 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ review }), { status: 200 }))
    }))
    render(<VerifiedProfitReview compact boot={boot} deal={deal} onSaved={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '重试' }))
    await waitFor(() => expect(contributionCalls).toBe(2))
  })

  it('locks every remaining adjustment control and the compact modal while a declaration is submitting', async () => {
    let resolveCreate: ((response: Response) => void) | undefined
    const component = (state: 'verified_zero' | 'not_applicable' = 'verified_zero') => ({ state, source: 'none', sourceIds: [], verificationBasis: '已逐项核对', evidenceDocumentIds: [] })
    const savedReview = {
      ...review,
      components: {
        ...review.components,
        adjustments: {
          sourceIds: ['adjustment-1'],
          items: [{ id: 'adjustment-1', amount: '5.00', financialEffect: 'income', status: 'pending', evidenceDocumentId: null, allowedTreatments: ['profit_increase'] }],
        },
      },
      currentDeclaration: {
        id: 'declaration-1', dealId: 'deal-1', month: '2026-09', currency: 'CNY', revision: 1, reason: '当月核实完成', evidenceDocumentIds: [],
        components: { freight: component(), directCost: component(), otherCost: component(), adjustments: { ...component(), decisions: [{ itemId: 'adjustment-1', treatment: 'profit_increase' }] }, specialLoss: component('not_applicable') },
      },
    } as unknown as typeof review
    const contribution = { mode: 'verified', dimension: 'trade_deal', month: '2026-09', scope: 'global', generatedAt: '2026-09-05T00:00:00.000Z', buckets: [] }
    let contributionCalls = 0
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') return new Promise<Response>(resolve => { resolveCreate = resolve })
      if (url.includes('/reporting/contributions')) {
        contributionCalls += 1
        const report = contributionCalls === 1 ? contribution : { ...contribution, buckets: [{ currency: 'CNY', rows: [{ dealId: 'deal-1', includedDealCount: 1, salesAmount: '1000.00', profitAmount: '275.00', profitRate: '27.50', includedExecutionCount: 1, selectedExecutionCount: 1 }] }] }
        return Promise.resolve(new Response(JSON.stringify({ report }), { status: 200 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ review: savedReview }), { status: 200 }))
    }))
    render(<VerifiedProfitReview compact boot={boot} deal={deal} onSaved={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '核实利润' }))
    await screen.findByRole('button', { name: '保存核实利润' })
    fireEvent.click(screen.getByRole('button', { name: '保存核实利润' }))
    await screen.findByRole('button', { name: '正在保存核实结果…' })
    expect(screen.getByRole('combobox', { name: '选择处理方式' })).toBeDisabled()
    expect(screen.getByLabelText('本次核实说明')).toBeDisabled()
    expect(screen.queryByRole('button', { name: '关闭弹窗' })).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('dialog', { name: '业务利润核实' }), { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: '业务利润核实' })).toBeInTheDocument()
    resolveCreate?.(new Response(JSON.stringify({ declaration: savedReview.currentDeclaration }), { status: 200 }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '业务利润核实' })).not.toBeInTheDocument())
    expect(await screen.findByText('实际业务利润 275.00 CNY')).toBeInTheDocument()
    expect(contributionCalls).toBe(2)
  })
})
