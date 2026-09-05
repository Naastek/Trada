import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ContributionComparison } from './ContributionComparison'

describe('sales and business profit comparison', () => {
  it('compares different sales/profit contributions without changing customer order', () => {
    const onSelect = vi.fn()
    render(<ContributionComparison currency="CNY" onSelect={onSelect} items={[
      { id: 'a', label: '客户甲', salesAmount: '500.00', profitAmount: '30.00' },
      { id: 'b', label: '客户乙', salesAmount: '500.00', profitAmount: '90.00' },
    ]} />)
    const sales = within(screen.getByRole('group', { name: '销售额贡献占比图' })).getAllByRole('button')
    const profit = within(screen.getByRole('group', { name: '业务利润贡献占比图' })).getAllByRole('button')
    expect(sales[0]).toHaveAccessibleName('客户甲，500.00 CNY，50.00%')
    expect(profit[0]).toHaveAccessibleName('客户甲，30.00 CNY，25.00%')
    expect(sales[0].style.background).toBe(profit[0].style.background)
    fireEvent.click(profit[0])
    expect(onSelect).toHaveBeenCalledWith('a')
  })

  it('keeps losses visible in a signed amount view and never assigns a negative percentage width', () => {
    render(<ContributionComparison currency="CNY" onSelect={vi.fn()} items={[
      { id: 'a', label: '盈利客户', salesAmount: '100.00', profitAmount: '10.00' },
      { id: 'b', label: '亏损客户', salesAmount: '50.00', profitAmount: '-10.00' },
    ]} />)
    expect(screen.queryByRole('group', { name: '业务利润贡献占比图' })).not.toBeInTheDocument()
    const profit = screen.getByRole('group', { name: '业务利润贡献正负金额图' })
    expect(within(profit).getByRole('button', { name: /亏损客户.*-10.00 CNY/ })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '销售额贡献占比图' })).toBeInTheDocument()
  })
})
