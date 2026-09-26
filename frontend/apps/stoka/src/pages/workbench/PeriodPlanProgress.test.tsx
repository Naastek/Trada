import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { PeriodPlanProgress } from './PeriodPlanProgress'

describe('PeriodPlanProgress', () => {
  it.each([
    [40, 40, '未下单 60 吨 · 60%'],
    [0, 0, '未下单 100 吨 · 100%'],
    [100, 100, '已全部落实'],
    [125, 125, '超出 25 吨 · 25%'],
  ])('shows factual attainment for %s tons without labeling accuracy', (orders, percentage, text) => {
    render(<PeriodPlanProgress label="W39 A仓" progress={{ planQtyTon: 100, orderQtyTon: orders, achievementPct: percentage, status: 'ready' }} />)
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', String(Math.min(100, percentage)))
    expect(screen.queryByText(/计划风险|计划偏高/)).not.toBeInTheDocument()
  })
  it.each(['no_plan', 'zero_plan', 'unavailable'])('does not fabricate a percentage for %s', status => {
    render(<PeriodPlanProgress label="W39 A仓" progress={{ planQtyTon: status === 'unavailable' ? null : 0, orderQtyTon: 20, achievementPct: null, status }} />)
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(screen.getByText('已下单 20 吨')).toBeInTheDocument()
  })
})
