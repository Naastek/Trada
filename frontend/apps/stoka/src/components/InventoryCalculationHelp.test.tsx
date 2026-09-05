import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { emptyData } from '../types'
import { InventoryCalculationHelp } from './InventoryCalculationHelp'

describe('InventoryCalculationHelp', () => {
  it('explains the saved lookback window and allows permitted users to open business rules', () => {
    const onOpenRules = vi.fn()
    render(<InventoryCalculationHelp data={{ ...emptyData, parameters: [
      { key: 'demand_consumption_lookback_days', value_json: 14, label: '消耗速率回看天数', category: 'inventory', updated_at: '' },
    ] }} onOpenRules={onOpenRules} />)
    const disclosure = screen.getByText('库存计算口径')
    expect(disclosure.closest('details')).not.toHaveAttribute('open')
    fireEvent.click(disclosure)
    expect(screen.getByText('消耗回看：14 天。')).toBeVisible()
    expect(screen.getByText(/使用基准模型的分配量估算，不代表实际销量/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '调整业务规则' }))
    expect(onOpenRules).toHaveBeenCalledOnce()
  })

  it('uses the backend default and explains where read-only users can request a change', () => {
    render(<InventoryCalculationHelp data={emptyData} />)
    fireEvent.click(screen.getByText('库存计算口径'))
    expect(screen.getByText('消耗回看：30 天。')).toBeVisible()
    expect(screen.queryByRole('button', { name: '调整业务规则' })).not.toBeInTheDocument()
    expect(screen.getByText(/具备业务规则管理权限/)).toBeVisible()
  })
})
