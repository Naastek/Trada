import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PlanScenarioControl, type PlanScenario } from './PlanScenarioControl'

const customers = [
  { id: 'C1', customer_code: 'C1', customer_name: '示例甲' },
  { id: 'C2', customer_code: 'C2', customer_name: '示例乙' },
]
const products = [
  { id: 'P1', product_code: 'P1', product_name: '冻鸡翅中', product_family: '鸡翅', specification: '10kg', box_weight_kg: '10', box_conversion_rate: null, shelf_life_days: null, min_production_qty: null, status: 'active' },
  { id: 'P2', product_code: 'P2', product_name: '冻鸡腿', product_family: '鸡腿', specification: '10kg', box_weight_kg: '10', box_conversion_rate: null, shelf_life_days: null, min_production_qty: null, status: 'active' },
]
const inputFor = (name: string) => screen.getByRole('textbox', { name: `${name}计划放大比例（%）` })
const trigger = () => screen.getByRole('button', { name: /计划放大/ })

describe('PlanScenarioControl', () => {
  it('shows actual customer products and current ratios in a read-only hover summary', async () => {
    const user = userEvent.setup()
    render(<PlanScenarioControl customers={customers} products={products} bindings={[{ id: 'b1', customer_id: 'C1', product_id: 'P1' }]} plans={[{ customerId: 'C2', productId: 'P2' } as never]} value={{ C2: '150.00' }} onChange={vi.fn()} />)
    await user.hover(trigger())
    expect(screen.getByRole('tooltip')).toHaveTextContent('示例甲')
    expect(screen.getByRole('tooltip')).toHaveTextContent('冻鸡翅中')
    expect(screen.getByRole('tooltip')).toHaveTextContent('示例乙')
    expect(screen.getByRole('tooltip')).toHaveTextContent('冻鸡腿')
    expect(screen.getByRole('tooltip')).toHaveTextContent('150%')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('applies several valid customer changes atomically and restores trigger focus', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    function Harness() {
      const [value, setValue] = useState<PlanScenario>({ C2: '150.00' })
      return <PlanScenarioControl customers={customers} value={value} onChange={(next) => { changed(next); setValue(next) }} />
    }
    render(<Harness />)
    await user.click(trigger())
    expect(screen.getByRole('dialog', { name: '计划放大' })).toBeInTheDocument()
    await user.clear(inputFor('示例甲')); await user.type(inputFor('示例甲'), '130')
    await user.clear(inputFor('示例乙')); await user.type(inputFor('示例乙'), '175.5')
    expect(changed).not.toHaveBeenCalled()
    expect(screen.getByText('已修改 2 个客户；支持 100%–9999.99%，最多两位小数。')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '应用计划放大' }))
    expect(changed).toHaveBeenCalledExactlyOnceWith({ C1: '130.00', C2: '175.50' })
    await waitFor(() => expect(trigger()).toHaveFocus())
  })

  it('rejects the complete batch when one percentage is invalid', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    render(<PlanScenarioControl customers={customers} value={{}} onChange={changed} />)
    await user.click(trigger())
    await user.clear(inputFor('示例甲')); await user.type(inputFor('示例甲'), '125.50')
    await user.clear(inputFor('示例乙')); await user.type(inputFor('示例乙'), '99')
    await user.click(screen.getByRole('button', { name: '应用计划放大' }))
    expect(changed).not.toHaveBeenCalled()
    expect(inputFor('示例乙')).toHaveAttribute('aria-invalid', 'true')
    expect(inputFor('示例乙')).toHaveFocus()
  })

  it('resets every displayed customer to original plan without changing undisplayed values', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    render(<PlanScenarioControl customers={customers} value={{ C1: '120.00', hidden: '160.00' }} onChange={changed} />)
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: '全部恢复 100%' }))
    await user.click(screen.getByRole('button', { name: '应用计划放大' }))
    expect(changed).toHaveBeenCalledExactlyOnceWith({ hidden: '160.00' })
  })

  it('uses the shared modal Escape lifecycle and returns focus to the trigger', async () => {
    const user = userEvent.setup()
    render(<PlanScenarioControl customers={customers} value={{}} onChange={vi.fn()} />)
    await user.click(trigger())
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger()).toHaveFocus())
  })
})
