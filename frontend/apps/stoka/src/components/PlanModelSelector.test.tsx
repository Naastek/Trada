import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PLAN_MODEL_DESCRIPTIONS } from '../planModel'
import { PlanModelSelector } from './PlanModelSelector'

describe('PlanModelSelector', () => {
  it('opens plan model choices from a floating pill selector', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()

    render(<PlanModelSelector saving={false} value="iso_week_linear" onChange={onChange} />)

    const selector = screen.getByRole('complementary', { name: '计划口径' })
    const trigger = within(selector).getByRole('button', { name: /计划口径 周线性/ })

    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(within(selector).getAllByText('周线性')).toHaveLength(1)
    expect(screen.queryByRole('group', { name: '计划口径选项' })).not.toBeInTheDocument()
    expect(within(selector).queryByText('保存中')).not.toBeInTheDocument()
    expect(selector.querySelector('.plan-model-floating__saving')).not.toBeInTheDocument()

    await user.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const group = screen.getByRole('group', { name: '计划口径选项' })
    expect(group.parentElement).toBe(document.body)
    expect(within(group).queryByText('计划口径')).not.toBeInTheDocument()
    expect(within(group).queryByText('计划口径 · 备齐时点')).not.toBeInTheDocument()
    expect(within(group).getByRole('button', { name: /周线性 默认/ })).toHaveAttribute('aria-pressed', 'true')
    expect(within(group).queryByText(PLAN_MODEL_DESCRIPTIONS.daily_linear)).not.toBeInTheDocument()

    await user.hover(within(group).getByRole('button', { name: /日线性/ }))
    expect(within(group).getByRole('tooltip')).toHaveTextContent('每天开始前备齐当天应供应份额')

    await user.click(within(group).getByRole('button', { name: /日线性/ }))

    expect(onChange).toHaveBeenCalledWith('daily_linear')
    expect(screen.queryByRole('group', { name: '计划口径选项' })).not.toBeInTheDocument()
  })

  it('does not render save feedback inside the compact floating selector', async () => {
    const user = userEvent.setup()
    render(<PlanModelSelector saving value="month_start_full" onChange={vi.fn()} />)

    const selector = screen.getByRole('complementary', { name: '计划口径' })

    expect(within(selector).queryByText('保存中')).not.toBeInTheDocument()
    expect(selector.querySelector('.plan-model-floating__saving')).not.toBeInTheDocument()
    expect(within(selector).getAllByText('月初备齐')).toHaveLength(1)

    await user.click(within(selector).getByRole('button', { name: /计划口径 月初备齐/ }))

    const group = screen.getByRole('group', { name: '计划口径选项' })
    expect(within(group).getByRole('button', { name: /月初备齐/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('dismisses the popover on outside click and Escape', async () => {
    const user = userEvent.setup()

    render(
      <>
        <button type="button">矩阵单元格</button>
        <PlanModelSelector saving={false} value="iso_week_linear" onChange={vi.fn()} />
      </>,
    )

    const selector = screen.getByRole('complementary', { name: '计划口径' })
    const trigger = within(selector).getByRole('button', { name: /计划口径 周线性/ })

    await user.click(trigger)
    expect(screen.getByRole('group', { name: '计划口径选项' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '矩阵单元格' }))
    expect(screen.queryByRole('group', { name: '计划口径选项' })).not.toBeInTheDocument()

    await user.click(trigger)
    expect(screen.getByRole('group', { name: '计划口径选项' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: '计划口径选项' })).not.toBeInTheDocument()
  })
})
