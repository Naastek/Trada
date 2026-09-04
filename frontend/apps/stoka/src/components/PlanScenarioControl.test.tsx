import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PlanScenarioControl, type PlanScenario } from './PlanScenarioControl'

const customers = [
  { id: 'C1', customer_code: 'C1', customer_name: '示例甲' },
  { id: 'C2', customer_code: 'C2', customer_name: '示例乙' },
]

describe('customer plan scenario control', () => {
  it('keeps independent customer percentages and resets without writing plans', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    function Harness() {
      const [value, setValue] = useState<PlanScenario>({ C2: '150.00' })
      return <PlanScenarioControl customers={customers} value={value} onChange={(next) => { changed(next); setValue(next) }} />
    }
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: /计划试算/ }))
    await user.click(screen.getByRole('combobox', { name: '选择计划放大比例' }))
    await user.click(screen.getByRole('option', { name: '130%' }))
    expect(screen.getByRole('group', { name: '按客户放大计划' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
    expect(changed).toHaveBeenLastCalledWith({ C1: '130.00', C2: '150.00' })
    expect(screen.getByRole('button', { name: /计划试算/ })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: /计划试算/ }))
    await user.click(screen.getByRole('button', { name: '恢复原始计划' }))
    expect(changed).toHaveBeenLastCalledWith({})
  })

  it('rejects invalid custom percentages and allows decimal values', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    render(<PlanScenarioControl customers={customers} value={{}} onChange={changed} />)
    await user.click(screen.getByRole('button', { name: /计划试算/ }))
    await user.click(screen.getByRole('combobox', { name: '选择计划放大比例' }))
    await user.click(screen.getByRole('option', { name: '自定义比例' }))
    const input = screen.getByLabelText('自定义百分比（%）')
    for (const invalid of ['99', '120.001', '1e3', '10000']) {
      await user.clear(input)
      await user.type(input, invalid)
      await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
      expect(changed).not.toHaveBeenCalled()
    }
    await user.clear(input)
    await user.type(input, '125.50')
    await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
    expect(changed).toHaveBeenCalledWith({ C1: '125.50' })
  })

  it('dismisses with Escape and outside click and cannot apply an absent customer', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    render(<><button>外部</button><PlanScenarioControl customers={[]} value={{}} onChange={changed} /></>)
    const trigger = screen.getByRole('button', { name: /计划试算/ })
    await user.click(trigger)
    expect(screen.getByText('当前没有可试算的客户')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '应用到库存试算' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.click(trigger)
    await user.click(screen.getByRole('button', { name: '外部' }))
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(changed).not.toHaveBeenCalled()
  })
})
