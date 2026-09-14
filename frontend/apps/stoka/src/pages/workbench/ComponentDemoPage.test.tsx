import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { ComponentDemoPage } from './ComponentDemoPage'

describe('ComponentDemoPage', () => {
  it('uses the shared danger action for destructive row operations', () => {
    render(<ComponentDemoPage />)

    expect(screen.getByRole('button', { name: '删除行' })).toHaveClass('text-action--danger')
    expect(screen.getByRole('button', { name: '删除' }).closest('.table-actions')).not.toBeNull()
  })

  it('demonstrates the shared toolbar with a summary, keyboard menu, and tooltip', async () => {
    const user = userEvent.setup()
    render(<ComponentDemoPage />)

    await user.click(screen.getByRole('button', { name: '查看摘要' }))
    const summary = screen.getByRole('dialog', { name: '本周计划摘要' })
    expect(summary.parentElement).toHaveClass('trada-floating-layer')
    expect(within(summary).getByText('计划供应 12.000 吨，当前覆盖可支持本周排程。')).toBeInTheDocument()
    expect(within(summary).getByRole('combobox', { name: '选择摘要周期' })).toBeInTheDocument()

    const menuTrigger = screen.getByRole('button', { name: '选择视图' })
    menuTrigger.focus()
    await user.keyboard('{ArrowDown}')
    const menu = screen.getByRole('menu', { name: '选择摘要视图' })
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2)
    expect(within(menu).getByRole('menuitemradio', { name: '概览' })).toHaveFocus()

    await user.click(within(menu).getByRole('menuitemradio', { name: '按仓查看' }))
    await user.click(menuTrigger)
    expect(menuTrigger).toHaveFocus()
    expect(within(screen.getByRole('menu', { name: '选择摘要视图' })).getByRole('menuitemradio', { name: '概览' })).not.toHaveFocus()

    await user.hover(screen.getByRole('button', { name: '查看提示' }))
    expect(screen.getByRole('tooltip', { name: '快捷工具提示' })).toHaveTextContent('可用 Tab 聚焦动作')
  })

  it('demonstrates compact shared sync status without inventing a success time for a failure', async () => {
    const user = userEvent.setup()
    render(<ComponentDemoPage />)

    expect(screen.getByRole('button', { name: '后端数据最近成功 15:42' })).toHaveTextContent('15:42')
    const failed = screen.getByRole('button', { name: '飞书资料同步失败' })
    expect(failed).toHaveTextContent('失败')
    expect(failed).not.toHaveTextContent('15:42')
    await user.click(failed)
    expect(screen.getByRole('tooltip', { name: '飞书资料同步失败' })).toHaveTextContent('最近一次失败')
  })
})
