import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'

const calculationResult = { purchaseAmount: '1200', revenueAmount: '1560', purchasePrepaymentFinancingCost: '0', saleFinancingCost: '0', additionalCostAmount: '0', totalCostAmount: '1200', profitPerUnit: '30', contractProfit: '360', marginRate: '23.08', costBreakdown: [] }
const savedCalculation = {
  id: 'calc-august',
  name: '八月业务测算',
  input: { currency: 'CNY', unit: 'ton', quantity: '12', purchasePrice: '100', purchaseTerms: { prepaymentDays: 0, annualRate: '6' }, salePrice: '130', saleTerms: { days: 0, annualRate: '6' }, costs: [] },
  result: calculationResult,
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-01T00:00:00.000Z',
  version: 1,
}

describe('Calculator', () => {
  beforeEach(() => { window.history.replaceState(null, '', '/trada/calculator/'); vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => ({
    ok: true,
    status: 200,
    json: async () => String(url).endsWith('/calculate') ? { result: { purchaseAmount: '0', revenueAmount: '0', purchasePrepaymentFinancingCost: '0', saleFinancingCost: '0', additionalCostAmount: '0', totalCostAmount: '0', profitPerUnit: '0', contractProfit: '0', marginRate: '0', costBreakdown: [] } } : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [] },
  }))) })
  it('clears name validation when choosing another record or starting a new calculation', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => ({
      ok: true, status: 200,
      json: async () => String(url).endsWith('/calculate') ? { result: calculationResult }
        : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [savedCalculation] },
    }) as Response)
    render(<App />)
    const name = await screen.findByLabelText('测算名称')
    const save = screen.getByRole('button', { name: '保存记录' })
    await waitFor(() => expect(save).toBeEnabled())
    fireEvent.click(save)
    expect(name).toHaveAttribute('aria-invalid', 'true')
    fireEvent.click(screen.getByRole('button', { name: savedCalculation.name }))
    expect(name).toHaveValue(savedCalculation.name)
    expect(name).not.toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(name, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '更新记录' }))
    expect(name).toHaveAttribute('aria-invalid', 'true')
    fireEvent.click(screen.getByRole('button', { name: '新建测算' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认放弃' }))
    await waitFor(() => expect(name).toHaveValue(''))
    expect(name).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('ignores non-numeric input without rendering NaN and highlights negative profit in danger tone', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => ({
      ok: true, status: 200,
      json: async () => String(url).endsWith('/calculate')
        ? { result: { ...calculationResult, contractProfit: '-500.00', profitPerUnit: '-50.00', marginRate: '-5.00' } }
        : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [] },
    }) as Response)
    render(<App />)
    const qty = await screen.findByLabelText(/合同数量/)
    fireEvent.change(qty, { target: { value: 'abc' } })
    expect(qty).not.toHaveValue('NaN')
    await waitFor(() => {
      const primary = screen.getByText('总合同盈利').closest('.result-primary')
      expect(primary).toHaveClass('result-primary--negative')
    })
  })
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
  it('marks the current App in the mobile switcher without reloading the calculation', async () => {
    render(<App />)
    await screen.findByText('测试用户')
    fireEvent.click(screen.getByRole('button', { name: '打开所有应用' }))
    const current = document.querySelector<HTMLAnchorElement>('.mobile-app-switch-panel a[href="/trada/calculator/"]')!
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(current).toHaveClass('mobile-menu__item--active')
    expect(document.querySelector('.mobile-app-switch-panel a[href="/trada/passauth/"]')).not.toHaveAttribute('aria-current')
    expect(fireEvent.click(current)).toBe(false)
  })
  it('shows only the derived platform-administrator role when PassAuth marks the actor as an administrator', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => ({
      ok: true,
      status: 200,
      json: async () => String(url).endsWith('/calculate')
        ? { result: { purchaseAmount: '0', revenueAmount: '0', purchasePrepaymentFinancingCost: '0', saleFinancingCost: '0', additionalCostAmount: '0', totalCostAmount: '0', profitPerUnit: '0', contractProfit: '0', marginRate: '0', costBreakdown: [] } }
        : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: true }, calculations: [] },
    }) as Response)

    const { container } = render(<App />)
    expect(await screen.findByText('测试用户')).toBeInTheDocument()
    expect(container.querySelector('.sidebar-footer span')).toHaveTextContent('管理员')
  })
  it('keeps calculation background concise until its help is requested', async () => {
    render(<App />)
    await screen.findByText('测试用户')

    expect(screen.queryByText('资金成本 = 占用金额 × 年利率 × 天数 ÷ 365')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '计算设置说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('资金成本 = 占用金额 × 年利率 × 天数 ÷ 365')
  })
  it('restores the selected saved calculation from the URL after a refresh', async () => {
    window.history.replaceState(null, '', '/trada/calculator/?record=calc-august&filter=mine#result')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => ({
      ok: true,
      status: 200,
      json: async () => String(url).endsWith('/calculate')
        ? { result: savedCalculation.result }
        : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [savedCalculation] },
    }) as Response)

    render(<App />)

    expect(await screen.findByRole('button', { name: '八月业务测算' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByLabelText('测算名称')).toHaveValue('八月业务测算')
    expect(window.location.search).toBe('?record=calc-august&filter=mine')
    expect(window.location.hash).toBe('#result')

    fireEvent.click(screen.getByRole('button', { name: '新建测算' }))
    expect(window.location.search).toBe('?filter=mine')
    expect(window.location.hash).toBe('#result')
  })
  it('clears a stale saved-calculation URL without losing unrelated state', async () => {
    window.history.replaceState(null, '', '/trada/calculator/?record=deleted-record&filter=mine#result')

    render(<App />)

    expect(await screen.findByText('测试用户')).toBeInTheDocument()
    expect(window.location.search).toBe('?filter=mine')
    expect(window.location.hash).toBe('#result')
  })
  it('writes a newly saved calculation to the URL', async () => {
    window.history.replaceState(null, '', '/trada/calculator/?filter=mine#result')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => String(url).endsWith('/calculations') && init?.method === 'POST'
        ? { calculation: savedCalculation }
        : String(url).endsWith('/calculate')
          ? { result: calculationResult }
          : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [] },
    }) as Response)
    render(<App />)
    fireEvent.change(await screen.findByLabelText('测算名称'), { target: { value: '八月业务测算' } })
    const saveButton = screen.getByRole('button', { name: '保存记录' })
    await waitFor(() => expect(saveButton).toBeEnabled())

    fireEvent.click(saveButton)

    await waitFor(() => expect(window.location.search).toBe('?filter=mine&record=calc-august'))
    expect(window.location.hash).toBe('#result')
  })
  it('clears the selected calculation from the URL after deleting it', async () => {
    window.history.replaceState(null, '', '/trada/calculator/?record=calc-august&filter=mine#result')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => ({
      ok: true,
      status: init?.method === 'DELETE' ? 204 : 200,
      json: async () => String(url).endsWith('/calculate')
        ? { result: calculationResult }
        : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [savedCalculation] },
    }) as Response)
    render(<App />)
    expect(await screen.findByRole('button', { name: '八月业务测算' })).toHaveAttribute('aria-current', 'page')

    const removeButton = screen.getByRole('button', { name: '删除记录' })
    expect(screen.getByText('记录管理')).toBeInTheDocument()
    expect(removeButton).toHaveClass('danger-subtle-button')
    fireEvent.click(removeButton)
    const confirmation = await screen.findByRole('dialog', { name: '删除盈利测算记录' })
    expect(within(confirmation).getByText('删除后无法恢复该份盈利测算记录。')).toBeInTheDocument()
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith('/trada/calculator/api/calculations/calc-august', expect.objectContaining({ method: 'DELETE' }))
    const holdConfirmButton = within(confirmation).getByRole('button', { name: '删除记录' })
    fireEvent.pointerDown(holdConfirmButton, { button: 0, pointerId: 1, pointerType: 'mouse' })
    fireEvent.pointerUp(holdConfirmButton, { button: 0, pointerId: 1, pointerType: 'mouse' })
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith('/trada/calculator/api/calculations/calc-august', expect.objectContaining({ method: 'DELETE' }))

    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(holdConfirmButton, { button: 0, pointerId: 2, pointerType: 'mouse' })
      await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    } finally {
      vi.useRealTimers()
    }

    await waitFor(() => expect(window.location.search).toBe('?filter=mine'))
    expect(window.location.hash).toBe('#result')
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/calculator/api/calculations/calc-august', expect.objectContaining({ method: 'DELETE' }))
  })
  it('adds another cost row from the explicit action', async () => {
    render(<App />); await screen.findByText('测试用户')
    await userEvent.click(screen.getByRole('button', { name: '添加成本项目' }))
    await waitFor(() => expect(screen.getAllByDisplayValue('其他成本')).toHaveLength(1))
  })
  it('keeps the destructive cost-removal action explicit', async () => {
    render(<App />); await screen.findByText('测试用户')

    const removeButton = screen.getByRole('button', { name: '移除成本项目：运费' })
    expect(removeButton).toHaveClass('danger-subtle-button')
    await userEvent.click(removeButton)

    expect(screen.queryByDisplayValue('运费')).not.toBeInTheDocument()
  })
  it.each([
    ['采购付款时间', '自定义提前天数', '提前付款天数', '提前 15 天付款', 'purchaseTerms', 'prepaymentDays'],
    ['销售回款时间', '自定义账期', '回款账期（天）', '账期 15 天', 'saleTerms', 'days'],
  ])('keeps %s in custom mode for both preset and non-preset values', async (select, custom, field, preset, terms, days) => {
    render(<App />)
    const choice = await screen.findByRole('combobox', { name: `选择${select}` })
    fireEvent.click(choice)
    fireEvent.click(screen.getByRole('option', { name: custom }))
    const input = screen.getByLabelText(field)
    fireEvent.change(input, { target: { value: '15' } })
    expect(input).toHaveValue('15')
    fireEvent.change(input, { target: { value: '21' } })
    await waitFor(() => {
      const calculation = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/calculate')).at(-1)
      expect(JSON.parse(String(calculation?.[1]?.body ?? '{}'))).toMatchObject({ [terms]: { [days]: 21 } })
    })
    fireEvent.click(choice)
    fireEvent.click(screen.getByRole('option', { name: preset }))
    expect(screen.queryByLabelText(field)).not.toBeInTheDocument()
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
  it('revokes the PassAuth session before leaving from the logout action', async () => {
    render(<App />); await screen.findByText('测试用户')

    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    ))
  })
  it('hard-locks the workspace when a later API request returns 401', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => {
      if (String(url).endsWith('/calculate')) {
        return { ok: false, status: 401, json: async () => ({ message: '请先登录 PassAuth' }) } as Response
      }
      return { ok: true, status: 200, json: async () => ({ actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [] }) } as Response
    })

    render(<App />)

    expect(await screen.findByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()
  })
  it('keeps the session gate non-dismissible and blocks workspace actions after a save returns 401', async () => {
    render(<App />)
    const recordName = await screen.findByLabelText('测算名称')
    fireEvent.change(recordName, { target: { value: '过期前的测算草稿' } })
    const saveButton = screen.getByRole('button', { name: '保存记录' })
    await waitFor(() => expect(saveButton).toBeEnabled())
    expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()

    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 }))
    fireEvent.click(saveButton)

    const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
    expect(fetch).toHaveBeenCalledWith('/trada/calculator/api/calculations', expect.objectContaining({ method: 'POST', credentials: 'include' }))
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByRole('link', { name: '重新登录' })).toHaveAttribute('href', '/trada/login?next=/trada/calculator/')
    expect(within(dialog).queryByRole('button', { name: /关闭|取消/ })).not.toBeInTheDocument()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    fireEvent.click(dialog.closest('.session-expired-backdrop')!)
    expect(screen.getByRole('dialog', { name: '登录已过期' })).toBeVisible()

    const requestCount = vi.mocked(fetch).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '新建测算' }))
    fireEvent.click(saveButton)
    expect(fireEvent.keyDown(recordName, { key: 'a' })).toBe(false)
    expect(recordName).toHaveValue('过期前的测算草稿')
    expect(fetch).toHaveBeenCalledTimes(requestCount)
    expect(screen.queryByText('测算记录已保存')).not.toBeInTheDocument()
  })

  function mockCalculation(result: Record<string, unknown>) {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => ({
      ok: true, status: 200,
      json: async () => String(url).endsWith('/calculate') ? { result: { ...calculationResult, ...result } }
        : { actor: { authUserId: 'u1', displayName: '测试用户', username: 'tester', isPlatformAdmin: false }, calculations: [] },
    }) as Response)
  }

  function financingSubtotal() {
    return within(screen.getByText('资金成本小计').closest('.result-line') as HTMLElement).getByRole('strong')
  }

  it('shows the backend financing subtotal instead of adding floats in the browser', async () => {
    mockCalculation({ purchasePrepaymentFinancingCost: '0.1', saleFinancingCost: '0.2', financingCostAmount: '7890.410959' })
    render(<App />)
    await screen.findByText('资金成本小计')
    await waitFor(() => expect(financingSubtotal()).toHaveTextContent('¥7,890.41'))
  })

  it('shows a placeholder when a saved result predates the financing subtotal', async () => {
    mockCalculation({ purchasePrepaymentFinancingCost: '0.1', saleFinancingCost: '0.2' })
    render(<App />)
    await screen.findByText('资金成本小计')
    await waitFor(() => expect(financingSubtotal()).toHaveTextContent('—'))
  })

  it('keeps small unit profit visible and never shows a red -0', async () => {
    mockCalculation({ profitPerUnit: '0.0042' })
    const { unmount } = render(<App />)
    await waitFor(() => expect(screen.getByText('¥0.0042 / 吨')).toBeInTheDocument())
    unmount()
    mockCalculation({ profitPerUnit: '-0.00001', contractProfit: '-0.001', marginRate: '-0.001' })
    render(<App />)
    await waitFor(() => expect(screen.getByText('¥0.00 / 吨')).toBeInTheDocument())
    for (const label of ['总合同盈利', '单位盈利', '销售利润率']) expect(screen.getByText(label).closest('.result-primary')).not.toHaveClass('result-primary--negative')
    expect(screen.queryByText(/-¥0/)).not.toBeInTheDocument()
  })
})
