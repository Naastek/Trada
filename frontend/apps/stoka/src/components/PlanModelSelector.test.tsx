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
    expect(within(selector).getAllByText('月线性')).toHaveLength(1)

    await user.click(within(selector).getByRole('button', { name: /计划口径 月线性/ }))

    const group = screen.getByRole('group', { name: '计划口径选项' })
    expect(within(group).getByRole('button', { name: /月线性/ })).toHaveAttribute('aria-pressed', 'true')
    expect(within(group).queryByText('月初备齐')).not.toBeInTheDocument()
  })

  it('keeps the floating plan selector compact, shifted right, and centered', () => {
    const css = readFileSync(`${process.cwd()}/src/styles/trada-redesign.css`, 'utf8')

    expect(css).toContain('right: 12px;')
    expect(css).toContain('width: min(148px, calc(100vw - 24px));')
    expect(css).toContain('padding: 6px;')
    expect(css).toContain('text-align: center;')
    expect(css).toMatch(/\.plan-model-floating__trigger\s*\{[^}]*width:\s*34px;[^}]*height:\s*34px;[^}]*overflow:\s*hidden;/s)
    expect(css).toMatch(/\.plan-model-floating__trigger:hover,\s*\.plan-model-floating__trigger:focus-visible,\s*\.plan-model-floating__trigger\[aria-expanded='true'\]\s*\{[^}]*width:\s*auto;/s)
    expect(css).toMatch(/\.plan-model-floating__trigger\[aria-expanded='true'\] strong\s*\{[^}]*max-width:\s*84px;[^}]*opacity:\s*1;/s)
    expect(css).toMatch(/\.plan-model-floating__trigger strong\s*\{[^}]*white-space:\s*nowrap;/s)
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
