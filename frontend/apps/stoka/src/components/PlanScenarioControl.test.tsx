import type { ComponentProps } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PlanScenarioControl } from './PlanScenarioControl'
import type { CustomerPlanRow } from '../types'

const customers = [{ id: 'C1', customer_code: 'C1', customer_name: '示例甲' }, { id: 'C2', customer_code: 'C2', customer_name: '示例乙' }]
const products = [
  { id: 'P1', product_code: 'P1', product_name: '冻鸡翅中', product_family: '鸡翅', specification: '10kg', package_unit: '箱', package_quantity: '16', measure_unit: 'kg', box_weight_kg: '16', box_conversion_rate: null, shelf_life_days: null, min_production_qty: null, status: 'active' },
  { id: 'P2', product_code: 'P2', product_name: '冻鸡腿', product_family: '鸡腿', specification: '10kg', package_unit: '箱', package_quantity: '12', measure_unit: 'kg', box_weight_kg: '12', box_conversion_rate: null, shelf_life_days: null, min_production_qty: null, status: 'active' },
]
const warehouses = [{ id: 'W1', warehouse_code: 'W1', warehouse_name: '上海港仓', port_name: '上海', region: '华东', warehouse_type: '星双耀港口大仓', status: 'active' }]
const plans: CustomerPlanRow[] = [
  { id: 'PLAN-1', customerId: 'C1', productId: 'P1', planStartDate: '2026-09-01', planEndDate: '2026-09-30', totalQtyTon: '30.000', totalBoxQty: 1875, planningBufferPct: '100.00', amplificationPct: '100.00', amplificationRevision: 3, totalBufferedQtyTon: '30.000', totalBufferExtraQtyTon: '0.000', source: 'feishu_bitable', status: 'active', createdBy: null, createdAt: '', updatedAt: '', splits: [{ id: 'S1', planId: 'PLAN-1', customerId: 'C1', productId: 'P1', mappedWarehouseId: 'W1', warehouseId: 'W1', splitQtyTon: '30.000', splitBoxQty: 1875, remainingQtyTon: '20.000', bufferedQtyTon: '20.000', bufferedBoxQty: 1250, bufferExtraQtyTon: '0.000' }] },
  { id: 'PLAN-2', customerId: 'C2', productId: 'P2', planStartDate: '2026-10-01', planEndDate: '2026-10-31', totalQtyTon: '12.000', totalBoxQty: 1000, planningBufferPct: '100.00', amplificationPct: '150.00', amplificationRevision: 8, totalBufferedQtyTon: '18.000', totalBufferExtraQtyTon: '6.000', source: 'feishu_bitable', status: 'active', createdBy: null, createdAt: '', updatedAt: '', splits: [{ id: 'S2', planId: 'PLAN-2', customerId: 'C2', productId: 'P2', mappedWarehouseId: 'W1', warehouseId: 'W1', splitQtyTon: '12.000', splitBoxQty: 1000, remainingQtyTon: '12.000', bufferedQtyTon: '18.000', bufferedBoxQty: 1500, bufferExtraQtyTon: '6.000' }] },
]
const trigger = () => screen.getByRole('button', { name: '计划放大' })
const inputFor = (month: string) => screen.getByRole('textbox', { name: new RegExp(`${month}计划放大比例`) })
const renderControl = (props: Partial<ComponentProps<typeof PlanScenarioControl>> = {}) => render(<PlanScenarioControl canEdit customers={customers} onApply={vi.fn().mockResolvedValue(undefined)} plans={plans} products={products} warehouses={warehouses} {...props} />)

describe('PlanScenarioControl', () => {
  it('shows a shared plan summary with actual customer, month, product and specification', async () => {
    const user = userEvent.setup()
    renderControl()
    await user.hover(trigger())
    const tooltip = screen.getByRole('dialog', { name: '计划放大概览' })
    expect(tooltip).toHaveTextContent('示例甲')
    expect(tooltip).toHaveTextContent('9月份 · 冻鸡翅中 · 16 kg/箱')
    expect(tooltip).toHaveTextContent('仓库：上海港仓')
    expect(tooltip).toHaveTextContent('100%')
    expect(tooltip).toHaveTextContent('保存后所有有权限的同事可见')
    expect(screen.getByRole('button', { name: '打开计划放大设置' })).toBeInTheDocument()
  })

  it('uses per-plan steppers and sends only changed rows with opening revisions', async () => {
    const user = userEvent.setup()
    const onApply = vi.fn().mockResolvedValue(undefined)
    renderControl({ onApply })
    await user.click(trigger())
    expect(screen.getByRole('dialog').parentElement?.parentElement).toBe(document.body)
    expect(screen.getByRole('dialog', { name: '计划放大设置' })).toHaveTextContent('原始计划')
    expect(screen.getByRole('dialog', { name: '计划放大设置' })).toHaveTextContent('剩余计划')
    expect(screen.getByRole('dialog', { name: '计划放大设置' })).toHaveTextContent('放大新增')
    expect(screen.getByRole('dialog', { name: '计划放大设置' })).toHaveTextContent('仓库：上海港仓')
    await user.click(screen.getAllByRole('button', { name: '计划放大增加 10%' })[0])
    expect(inputFor('9月份')).toHaveValue('110.00')
    const firstPlan = inputFor('9月份').closest('section')
    expect(firstPlan).not.toBeNull()
    expect(within(firstPlan!).getByText('22 吨')).toBeInTheDocument()
    expect(within(firstPlan!).getByText('2 吨')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /示例乙/ }))
    await user.clear(inputFor('10月份')); await user.type(inputFor('10月份'), '175.5')
    await user.click(screen.getByRole('button', { name: '保存计划放大' }))
    await waitFor(() => expect(onApply).toHaveBeenCalledWith([
      { planId: 'PLAN-1', amplificationPct: '110.00', expectedRevision: 3 },
      { planId: 'PLAN-2', amplificationPct: '175.50', expectedRevision: 8 },
    ]))
  })

  it('keeps exact manual decimals and rejects the whole batch when any plan is invalid', async () => {
    const user = userEvent.setup()
    const onApply = vi.fn().mockResolvedValue(undefined)
    renderControl({ onApply })
    await user.click(trigger())
    await user.clear(inputFor('9月份')); await user.type(inputFor('9月份'), '120.25')
    await user.click(screen.getByRole('tab', { name: /示例乙/ }))
    await user.clear(inputFor('10月份')); await user.type(inputFor('10月份'), '99')
    await user.click(screen.getByRole('button', { name: '保存计划放大' }))
    expect(onApply).not.toHaveBeenCalled()
    expect(inputFor('10月份')).toHaveAttribute('aria-invalid', 'true')
    expect(inputFor('10月份')).toHaveFocus()
    await user.click(screen.getByRole('tab', { name: /示例甲/ }))
    expect(inputFor('9月份')).toHaveValue('120.25')
  })

  it('formats cross-year and non-month plan periods without hiding dates', async () => {
    const user = userEvent.setup()
    renderControl({ plans: plans.map((plan, index) => index === 0
      ? { ...plan, planStartDate: '2025-09-01', planEndDate: '2025-09-30' }
      : { ...plan, planStartDate: '2026-09-02', planEndDate: '2026-09-30' }) })
    await user.hover(trigger())
    expect(screen.getByRole('dialog', { name: '计划放大概览' })).toHaveTextContent('2025年9月份')
    expect(screen.getByRole('dialog', { name: '计划放大概览' })).toHaveTextContent('2026/09/02 至 2026/09/30')
  })

  it('does not submit a background-refreshed row that was unchanged at modal open', async () => {
    const user = userEvent.setup()
    const onApply = vi.fn().mockResolvedValue(undefined)
    const { rerender } = renderControl({ onApply })
    await user.click(trigger())
    await user.clear(inputFor('9月份')); await user.type(inputFor('9月份'), '130')
    rerender(<PlanScenarioControl canEdit customers={customers} onApply={onApply} plans={plans.map((plan) => plan.id === 'PLAN-2' ? { ...plan, amplificationPct: '180.00', amplificationRevision: 9 } : plan)} products={products} warehouses={warehouses} />)
    expect(inputFor('9月份')).toHaveValue('130')
    await user.click(screen.getByRole('button', { name: '保存计划放大' }))
    await waitFor(() => expect(onApply).toHaveBeenCalledWith([{ planId: 'PLAN-1', amplificationPct: '130.00', expectedRevision: 3 }]))
  })

  it('keeps a failed save open with its draft', async () => {
    const user = userEvent.setup()
    const onApply = vi.fn().mockRejectedValue(new Error('conflict'))
    renderControl({ onApply })
    await user.click(trigger())
    await user.clear(inputFor('9月份')); await user.type(inputFor('9月份'), '130')
    await user.click(screen.getByRole('button', { name: '保存计划放大' }))
    expect(screen.getByRole('dialog', { name: '计划放大设置' })).toBeInTheDocument()
    expect(inputFor('9月份')).toHaveValue('130')
    expect(screen.getByText('未能确认保存结果。请关闭弹窗并重新读取，核对最新计划后再调整。')).toBeInTheDocument()
  })

  it('keeps viewers read-only', async () => {
    const user = userEvent.setup()
    renderControl({ canEdit: false })
    await user.click(trigger())
    expect(screen.queryByRole('button', { name: '保存计划放大' })).not.toBeInTheDocument()
    expect(inputFor('9月份')).toBeDisabled()
  })

  it('excludes cancelled plans from settings without losing historical plans at its caller', async () => {
    const user = userEvent.setup()
    renderControl({ plans: plans.map((plan, index) => index === 1 ? { ...plan, status: 'cancelled' } : plan) })
    await user.click(trigger())
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(screen.queryByText(/10月份/)).not.toBeInTheDocument()
  })

  it('submits the entire opening edit batch even if a changed plan disappears on background refresh', async () => {
    const user = userEvent.setup()
    const onApply = vi.fn().mockRejectedValue(new Error('plan removed'))
    const { rerender } = renderControl({ onApply })
    await user.click(trigger())
    await user.clear(inputFor('9月份')); await user.type(inputFor('9月份'), '130')
    rerender(<PlanScenarioControl canEdit customers={customers} onApply={onApply} plans={[]} products={products} warehouses={warehouses} />)
    await user.click(screen.getByRole('button', { name: '保存计划放大' }))
    expect(onApply).toHaveBeenCalledWith([{ planId: 'PLAN-1', amplificationPct: '130.00', expectedRevision: 3 }])
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('uses shared Escape lifecycle and restores trigger focus', async () => {
    const user = userEvent.setup()
    renderControl()
    await user.click(trigger()); await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger()).toHaveFocus())
  })

  it('waits for loading to finish before taking the editing snapshot', async () => {
    const user = userEvent.setup()
    const onApply = vi.fn()
    const { rerender } = renderControl({ loading: true, plans: [], onApply })
    expect(trigger()).toBeDisabled()
    await user.click(trigger())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    rerender(<PlanScenarioControl canEdit customers={customers} onApply={onApply} plans={plans} products={products} warehouses={warehouses} />)
    await user.click(trigger())
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })

  it('keeps per-customer drafts while tabs switch', async () => {
    const user = userEvent.setup()
    renderControl()
    await user.click(trigger())
    await user.clear(inputFor('9月份')); await user.type(inputFor('9月份'), '125')
    await user.click(screen.getByRole('tab', { name: /示例乙/ }))
    await user.clear(inputFor('10月份')); await user.type(inputFor('10月份'), '175')
    await user.click(screen.getByRole('tab', { name: /示例甲/ }))
    expect(inputFor('9月份')).toHaveValue('125')
    await user.click(screen.getByRole('tab', { name: /示例乙/ }))
    expect(inputFor('10月份')).toHaveValue('175')
  })

  it('switches to a hidden customer tab and focuses its invalid plan before saving', async () => {
    const user = userEvent.setup()
    renderControl()
    await user.click(trigger())
    await user.clear(inputFor('9月份')); await user.type(inputFor('9月份'), '120')
    await user.click(screen.getByRole('tab', { name: /示例乙/ }))
    await user.clear(inputFor('10月份')); await user.type(inputFor('10月份'), '99')
    await user.click(screen.getByRole('tab', { name: /示例甲/ }))
    await user.click(screen.getByRole('button', { name: '保存计划放大' }))
    const invalidInput = inputFor('10月份')
    expect(screen.getByRole('tab', { name: /示例乙/ })).toHaveAttribute('aria-selected', 'true')
    expect(invalidInput).toHaveFocus()
  })

  it('opens the requested customer plan from another workspace and focuses it', async () => {
    renderControl({ editorRequest: { planId: 'PLAN-2', requestId: 1 } })
    const requestedInput = await screen.findByRole('textbox', { name: /10月份计划放大比例/ })
    expect(screen.getByRole('tab', { name: /示例乙/ })).toHaveAttribute('aria-selected', 'true')
    expect(requestedInput).toHaveFocus()
  })
})
