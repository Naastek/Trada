import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'

describe('Calculator', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => ({
    ok: true,
    status: 200,
    json: async () => String(url).endsWith('/calculate') ? { result: { purchaseAmount: '0', revenueAmount: '0', purchasePrepaymentFinancingCost: '0', saleFinancingCost: '0', additionalCostAmount: '0', totalCostAmount: '0', profitPerUnit: '0', contractProfit: '0', marginRate: '0', costBreakdown: [] } } : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [] },
  }))) })
  it('shows the profit calculator and default cost rows', async () => {
    render(<App />)
    expect(await screen.findByText('测试用户')).toBeInTheDocument()
    expect(screen.getByText('买入条件')).toBeInTheDocument()
    expect(screen.getByDisplayValue('运费')).toBeInTheDocument()
    expect(screen.getByDisplayValue('仓储费')).toBeInTheDocument()
    expect(await screen.findByText('总合同盈利')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '收入' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '商品成本' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '资金成本' })).toBeInTheDocument()
    expect(screen.queryByLabelText('预付款资金年利率（%）')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('回款资金年利率（%）')).not.toBeInTheDocument()
  })
  it('adds another cost row from the explicit action', async () => {
    render(<App />); await screen.findByText('测试用户')
    await userEvent.click(screen.getByRole('button', { name: '增加成本项目' }))
    await waitFor(() => expect(screen.getAllByDisplayValue('其他成本')).toHaveLength(1))
  })
  it('shows financing-rate inputs only when money is occupied', async () => {
    render(<App />); await screen.findByText('测试用户')
    fireEvent.click(screen.getByRole('combobox', { name: '选择采购付款时间' }))
    fireEvent.click(screen.getByRole('option', { name: '提前 30 天付款' }))
    expect(screen.getByLabelText('预付款资金年利率（%）')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择销售回款时间' }))
    fireEvent.click(screen.getByRole('option', { name: '账期 60 天' }))
    expect(screen.getByLabelText('回款资金年利率（%）')).toBeInTheDocument()
  })
})
