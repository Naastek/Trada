// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestJson } from '../api/client'
import { PlanOrderComparisonPanel } from './PlanOrderComparisonPanel'

vi.mock('../api/client', () => ({
  requestJson: vi.fn(async (url: string) => {
    const params = new URLSearchParams(url.split('?')[1] ?? '')
    const grain = params.get('grain') ?? 'week'
    const from = params.get('from') ?? '2026-06-01'
    const to = params.get('to') ?? '2026-06-30'
    const planModel = params.get('planModel') ?? 'iso_week_linear'

    return {
      customerId: params.get('customerId') ?? 'CUST-1',
      from,
      to,
      grain,
      planModel,
      planModelLabel: planModel === 'month_start_full' ? '月初备齐' : planModel === 'daily_linear' ? '日线性' : '周线性',
      summary: {
        plannedQtyTon: '0.000',
        orderQtyTon: '0.000',
        varianceQtyTon: '0.000',
        fillRatePct: null,
        rowCount: 0,
      },
      periods: grain === 'month'
        ? [{ key: '2026-06', label: '2026/06', start: '2026-06-01', end: '2026-06-30' }]
        : [{ key: '2026-06-01', label: 'W23 06-01~06-07', start: '2026-06-01', end: '2026-06-07' }],
      rows: [],
    }
  }),
}))

describe('PlanOrderComparisonPanel', () => {
  afterEach(() => {
    vi.mocked(requestJson).mockClear()
  })

  it('defaults the aggregation mode to month for the month-start plan model', async () => {
    render(<PlanOrderComparisonPanel customerId="CUST-1" planModel="month_start_full" />)

    const group = screen.getByRole('group', { name: '汇总方式' })
    expect(within(group).getByRole('button', { name: '月' })).toHaveAttribute('aria-pressed', 'true')

    await waitFor(() => {
      expect(vi.mocked(requestJson)).toHaveBeenCalledWith(expect.stringContaining('grain=month'))
    })
  })

  it('uses month aggregation when a weekly comparison range would exceed thirteen ISO weeks', async () => {
    render(<PlanOrderComparisonPanel customerId="CUST-1" planModel="iso_week_linear" />)

    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-06-01' } })
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-08-31' } })

    await waitFor(() => {
      expect(within(screen.getByRole('group', { name: '汇总方式' })).getByRole('button', { name: '月' })).toHaveAttribute('aria-pressed', 'true')
      expect(vi.mocked(requestJson)).toHaveBeenLastCalledWith(expect.stringContaining('grain=month'))
    })
  })
})
