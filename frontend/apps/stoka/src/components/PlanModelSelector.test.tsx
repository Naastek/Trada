import { readFileSync } from 'node:fs'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PLAN_MODEL_DESCRIPTIONS } from '../planModel'
import { PlanModelSelector } from './PlanModelSelector'

describe('PlanModelSelector', () => {
  it('opens plan model choices from a floating pill selector', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()

    render(<PlanModelSelector value="iso_week_linear" onChange={onChange} />)

    const trigger = screen.getByRole('button', { name: '计划口径：周线性' })

    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu', { name: '计划口径选项' })).not.toBeInTheDocument()

    await user.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const group = screen.getByRole('menu', { name: '计划口径选项' })
    expect(group.parentElement).toHaveClass('trada-floating-layer')
    expect(within(group).getAllByRole('menuitemradio')).toHaveLength(2)
    expect(within(group).queryByRole('menuitemradio', { name: /月线性/ })).not.toBeInTheDocument()
    expect(within(group).queryByText('计划口径')).not.toBeInTheDocument()
    expect(within(group).queryByText('计划口径 · 备齐时点')).not.toBeInTheDocument()
    expect(within(group).getByRole('menuitemradio', { name: '周线性' })).toHaveAttribute('aria-checked', 'true')
    expect(within(group).queryByText('默认')).not.toBeInTheDocument()
    expect(within(group).queryByText(PLAN_MODEL_DESCRIPTIONS.daily_linear)).not.toBeInTheDocument()

    await user.hover(within(group).getByRole('menuitemradio', { name: /日线性/ }))
    expect(within(group).getByRole('tooltip')).toHaveTextContent('按完整计划天数分配整包装，最后两天补足余量，按日检查备货。')

    await user.click(within(group).getByRole('menuitemradio', { name: /日线性/ }))

    expect(onChange).toHaveBeenCalledWith('daily_linear')
    expect(screen.queryByRole('menu', { name: '计划口径选项' })).not.toBeInTheDocument()
  })

  it('only exposes the current-session choice inside the compact floating selector', async () => {
    const user = userEvent.setup()
    render(<PlanModelSelector value="daily_linear" onChange={vi.fn()} />)


    await user.click(screen.getByRole('button', { name: '计划口径：日线性' }))

    const group = screen.getByRole('menu', { name: '计划口径选项' })
    expect(within(group).getByRole('menuitemradio', { name: /日线性/ })).toHaveAttribute('aria-checked', 'true')
    expect(within(group).queryByText('月初备齐')).not.toBeInTheDocument()
  })

  it('uses one compact floating style without hidden-label gaps or mobile stretching', () => {
    const selector = readFileSync(`${process.cwd()}/src/components/PlanModelSelector.tsx`, 'utf8')
    const shell = readFileSync(`${process.cwd()}/src/styles/shell.css`, 'utf8')
    expect(selector).toContain("from '@trada/ui/floating'")
    expect(selector).toContain('<FloatingAction')
    expect(selector).toContain('<FloatingPopover')
    expect(selector).toContain('width={192}')
    expect(selector).not.toContain('默认')
    expect(shell).not.toContain('.plan-model-floating')
  })

  it('dismisses the popover on outside click and Escape', async () => {
    const user = userEvent.setup()

    render(
      <>
        <button type="button">矩阵单元格</button>
        <PlanModelSelector value="iso_week_linear" onChange={vi.fn()} />
      </>,
    )

    const trigger = screen.getByRole('button', { name: '计划口径：周线性' })

    await user.click(trigger)
    expect(screen.getByRole('menu', { name: '计划口径选项' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '矩阵单元格' }))
    expect(screen.queryByRole('menu', { name: '计划口径选项' })).not.toBeInTheDocument()

    await user.click(trigger)
    expect(screen.getByRole('menu', { name: '计划口径选项' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu', { name: '计划口径选项' })).not.toBeInTheDocument()
  })

  it('opens from keyboard with the first menu option focused', async () => {
    const user = userEvent.setup()
    render(<PlanModelSelector value="iso_week_linear" onChange={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: '计划口径：周线性' })
    trigger.focus()
    await user.keyboard('{ArrowDown}')

    const menu = screen.getByRole('menu', { name: '计划口径选项' })
    expect(within(menu).getByRole('menuitemradio', { name: '周线性' })).toHaveFocus()
  })

  it('does not retain keyboard focus behavior when reopened with a pointer', async () => {
    const user = userEvent.setup()
    render(<PlanModelSelector value="iso_week_linear" onChange={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: '计划口径：周线性' })
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    await user.click(screen.getByRole('menuitemradio', { name: /日线性/ }))
    await user.click(trigger)

    const menu = screen.getByRole('menu', { name: '计划口径选项' })
    expect(trigger).toHaveFocus()
    expect(within(menu).getByRole('menuitemradio', { name: '周线性' })).not.toHaveFocus()
  })
})
