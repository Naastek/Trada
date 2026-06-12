import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PLAN_MODEL_DESCRIPTIONS } from '../planModel'
import { PlanModelSelector } from './PlanModelSelector'

describe('PlanModelSelector', () => {
  it('renders a compact vertical selector without duplicating the current model label', async () => {
    const onChange = vi.fn()

    render(<PlanModelSelector saving={false} value="iso_week_linear" onChange={onChange} />)

    const selector = screen.getByRole('complementary', { name: '计划口径' })
    const group = within(selector).getByRole('group', { name: '计划口径' })

    expect(group).toHaveAttribute('aria-orientation', 'vertical')
    expect(within(selector).getAllByText('周线性')).toHaveLength(1)
    expect(within(selector).queryByText('保存中')).not.toBeInTheDocument()
    expect(selector.querySelector('.plan-model-floating__saving')).toBeInTheDocument()

    const dailyButton = within(selector).getByRole('button', { name: '日线性' })
    expect(dailyButton).not.toHaveAttribute('title')
    expect(dailyButton).toHaveAttribute('aria-describedby')
    expect(within(selector).getByRole('tooltip', { name: PLAN_MODEL_DESCRIPTIONS.daily_linear })).toBeInTheDocument()

    await userEvent.click(dailyButton)

    expect(onChange).toHaveBeenCalledWith('daily_linear')
  })

  it('keeps save feedback without showing the selected label as a separate status', () => {
    render(<PlanModelSelector saving value="month_start_full" onChange={vi.fn()} />)

    const selector = screen.getByRole('complementary', { name: '计划口径' })

    expect(within(selector).getByText('保存中')).toBeInTheDocument()
    expect(within(selector).getAllByText('月初备齐')).toHaveLength(1)
  })
})
