import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PlanScenarioControl, type PlanScenario } from './PlanScenarioControl'

const customers = [
  { id: 'C1', customer_code: 'C1', customer_name: '示例甲' },
  { id: 'C2', customer_code: 'C2', customer_name: '示例乙' },
]
const inputFor = (name: string) => screen.getByRole('textbox', { name: `${name}试算比例（%）` })

describe('customer plan scenario control', () => {
  it('shows all customer ratios and applies several edits together', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    function Harness() {
      const [value, setValue] = useState<PlanScenario>({ C2: '150.00' })
      return <PlanScenarioControl customers={customers} value={value} onChange={(next) => { changed(next); setValue(next) }} />
    }
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: /计划试算/ }))
    const table = screen.getByRole('table', { name: '客户计划试算比例' })
    expect(table).toHaveClass('data-table', 'data-table--semantic')
    expect(table.parentElement).toHaveClass('table-wrap', 'table-viewport')
    expect(screen.getByLabelText('客户试算比例列表').querySelectorAll('.table-viewport')).toHaveLength(1)
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    expect(inputFor('示例甲')).toHaveValue('100')
    expect(inputFor('示例乙')).toHaveValue('150')
    expect(within(table).getByText('100%')).toBeInTheDocument()
    expect(within(table).getByText('150%')).toBeInTheDocument()
    await user.clear(inputFor('示例甲'))
    await user.type(inputFor('示例甲'), '130')
    await user.clear(inputFor('示例乙'))
    await user.type(inputFor('示例乙'), '175.5')
    expect(changed).not.toHaveBeenCalled()
    expect(screen.getByText('已修改 2 个客户，应用后生效')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
    expect(changed).toHaveBeenCalledExactlyOnceWith({ C1: '130.00', C2: '175.50' })
    expect(screen.getByRole('button', { name: /计划试算/ })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: /计划试算/ }))
    expect(inputFor('示例甲')).toHaveValue('130')
    expect(inputFor('示例乙')).toHaveValue('175.5')
    await user.click(screen.getByRole('button', { name: '全部恢复 100%' }))
    expect(changed).toHaveBeenCalledTimes(1)
    expect(inputFor('示例甲')).toHaveValue('100')
    expect(inputFor('示例乙')).toHaveValue('100')
    await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
    expect(changed).toHaveBeenLastCalledWith({})
  })

  it('rejects the whole batch when any ratio is invalid and focuses its input', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    render(<PlanScenarioControl customers={customers} value={{}} onChange={changed} />)
    await user.click(screen.getByRole('button', { name: /计划试算/ }))
    await user.clear(inputFor('示例甲'))
    await user.type(inputFor('示例甲'), '125.50')
    const input = inputFor('示例乙')
    for (const invalid of ['99', '120.001', '1e3', '10000', '']) {
      await user.clear(input)
      if (invalid) await user.type(input, invalid)
      await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
      expect(changed).not.toHaveBeenCalled()
      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(input).toHaveFocus()
    }
    await user.type(input, '200')
    await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
    expect(changed).toHaveBeenCalledExactlyOnceWith({ C1: '125.50', C2: '200.00' })
  })

  it('discards drafts on cancel, Escape and outside click and reopens current values', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    render(<><button>外部</button><PlanScenarioControl customers={customers} value={{ C1: '120.00' }} onChange={changed} /></>)
    const trigger = screen.getByRole('button', { name: /计划试算/ })
    for (const dismiss of [
      () => user.click(screen.getByRole('button', { name: '取消' })),
      () => user.keyboard('{Escape}'),
      () => user.click(screen.getByRole('button', { name: '外部' })),
    ]) {
      await user.click(trigger)
      expect(inputFor('示例甲')).toHaveValue('120')
      await user.clear(inputFor('示例甲'))
      await user.type(inputFor('示例甲'), '999')
      await dismiss()
      expect(trigger).toHaveAttribute('aria-expanded', 'false')
      expect(changed).not.toHaveBeenCalled()
    }
  })

  it('keeps unchanged defaults at 100% and preserves ratios outside the displayed scope', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    render(<PlanScenarioControl customers={customers} value={{ hidden: '160.00' }} onChange={changed} />)
    await user.click(screen.getByRole('button', { name: /计划试算/ }))
    await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
    expect(changed).toHaveBeenCalledExactlyOnceWith({ hidden: '160.00' })
  })

  it('does not reapply drafts for customers removed while editing', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    const { rerender } = render(<PlanScenarioControl customers={customers} value={{}} onChange={changed} />)
    await user.click(screen.getByRole('button', { name: /计划试算/ }))
    await user.clear(inputFor('示例乙'))
    await user.type(inputFor('示例乙'), '150')
    rerender(<PlanScenarioControl customers={[customers[0]]} value={{}} onChange={changed} />)
    await user.click(screen.getByRole('button', { name: '应用到库存试算' }))
    expect(changed).toHaveBeenCalledExactlyOnceWith({})
  })

  it('shows an empty state and cannot apply without customers', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    render(<PlanScenarioControl customers={[]} value={{}} onChange={changed} />)
    const trigger = screen.getByRole('button', { name: /计划试算/ })
    await user.click(trigger)
    expect(screen.getByText('当前没有可试算的客户')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '应用到库存试算' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(changed).not.toHaveBeenCalled()
  })
})
