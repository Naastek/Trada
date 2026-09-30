import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STOKA_DATA_CHANGED_EVENT } from '../api/client'
import { useRiskBadges } from './useRiskBadges'

const payload = {
  from: '2026-09-26', to: '2026-10-25', grain: 'week', incomplete: false,
  counts: { missing: 1, plan_risk: 2, critical: 3, risk: 4 },
  firstTargets: {
    missing: { rowKey: 'p::w', productId: 'p', warehouseId: 'w', periodKey: '2026-09-26' },
    plan_risk: null, critical: null, risk: null,
  },
}

function Probe({ enabled = true, model = 'daily_linear' }: { enabled?: boolean; model?: 'daily_linear' | 'iso_week_linear' }) {
  const result = useRiskBadges(enabled, model)
  return <output>{result.error ? 'error' : result.loading ? 'loading' : `${result.data.counts.missing}/${result.data.counts.plan_risk}/${result.data.counts.critical}`}</output>
}

describe('useRiskBadges', () => {
  afterEach(() => vi.restoreAllMocks())

  it('loads the fixed risk window with the current plan model and reloads after business data changes', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } }))
    render(<Probe />)
    expect(await screen.findByText('1/2/3')).toBeInTheDocument()
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/inspection/risk-badges?planModel=daily_linear')
    act(() => window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'personal-plan' } })))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('reports incomplete risk responses instead of treating missing plan-risk counts as zero', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      ...payload, counts: { missing: 1, critical: 3, risk: 4 },
    }), { headers: { 'Content-Type': 'application/json' } }))
    render(<Probe />)
    expect(await screen.findByText('error')).toBeInTheDocument()
    expect(screen.queryByText('0/0/0')).not.toBeInTheDocument()
  })

  it('does not request risk counts without matrix permission', () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    render(<Probe enabled={false} />)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText('0/0/0')).toBeInTheDocument()
  })

  it('ignores an older plan-model response when a newer personal plan view has replaced it', async () => {
    let finishOlder!: (value: Response) => void
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).includes('daily_linear')) return new Promise<Response>((resolve) => { finishOlder = resolve })
      return Promise.resolve(new Response(JSON.stringify({ ...payload, counts: { ...payload.counts, missing: 9 } }), { headers: { 'Content-Type': 'application/json' } }))
    })
    const view = render(<Probe />)
    view.rerender(<Probe model="iso_week_linear" />)
    expect(await screen.findByText('9/2/3')).toBeInTheDocument()
    await act(async () => { finishOlder(new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } })) })
    expect(screen.getByText('9/2/3')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
