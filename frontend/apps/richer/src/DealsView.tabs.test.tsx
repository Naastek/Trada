import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, openBusinessLedger, setViewport } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let mockApi: RicherFixtures['mockApi']
let deal: RicherFixtures['deal']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  mockApi = fixtures.mockApi
  deal = fixtures.deal
  effectiveSaleContract = fixtures.effectiveSaleContract
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer DealsView multi-document tabs (read-only)', () => {
  it('opens multiple contract groups simultaneously, keeps independent inner sub-tabs, and exposes no + create button', async () => {
    const secondDeal = {
      ...deal,
      id: 'd-2',
      code: 'DL-2026-002',
      name: '华东专供',
    }
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [deal, secondDeal] },
      [`${API}/legal-contracts`]: { legalContracts: [effectiveSaleContract] },
    })

    const user = userEvent.setup()
    const { container } = render(<App />)

    await screen.findByText('经营透视摘要')
    openBusinessLedger()

    await screen.findByTestId('customer-business-workbench')
    await screen.findByTestId('cbp-sub-row-d-1')
    const tablist = screen.getByRole('tablist', { name: '客户业务标签' })

    // Pinned overview tab is active and NO '+' add-tab button exists in read-only Richer
    expect(within(tablist).getByRole('tab', { name: '客户业务' })).toHaveAttribute('aria-selected', 'true')
    expect(container.querySelector('.trada-workspace-tabs__add')).toBeNull()

    // Open first deal finance tab from sub-business overflow menu and switch its inner sub-tab to 采销合同
    await user.click(screen.getByRole('button', { name: '管理子业务 华南现货' }))
    await user.click(await screen.findByRole('menuitem', { name: '查看归组财务与业财链路' }))
    const tab1 = await within(tablist).findByRole('tab', { name: '华南现货' })
    expect(tab1).toHaveAttribute('aria-selected', 'true')
    const tabBarActions = container.querySelector('.trada-workspace-tabs__actions') as HTMLElement
    expect(tabBarActions).not.toBeNull()
    expect(within(tabBarActions).getByRole('button', { name: '返回客户业务' })).toBeInTheDocument()
    expect(within(tabBarActions).getByRole('link', { name: '去 Pacta 维护归组' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /采销合同/ }))
    expect(screen.getByRole('tab', { name: /采销合同/ })).toHaveAttribute('aria-selected', 'true')

    // Return to overview via 返回客户业务 (keeps tab1 open!) and open second deal tab
    await user.click(within(tabBarActions).getByRole('button', { name: '返回客户业务' }))
    expect(within(tablist).getByRole('tab', { name: '客户业务' })).toHaveAttribute('aria-selected', 'true')
    expect(within(tablist).getByRole('tab', { name: '华南现货' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '管理子业务 华东专供' }))
    await user.click(await screen.findByRole('menuitem', { name: '查看归组财务与业财链路' }))
    const tab2 = await within(tablist).findByRole('tab', { name: '华东专供' })
    expect(tab2).toHaveAttribute('aria-selected', 'true')

    // Switch back to tab1 -> its independent 采销合同 sub-tab state is preserved
    await user.click(tab1)
    expect(tab1).toHaveAttribute('aria-selected', 'true')
    const activeDetailTablist = screen.getAllByRole('tablist', { name: '业务项目详情标签' }).find((el) => !el.closest('[hidden]'))!
    expect(within(activeDetailTablist).getByRole('tab', { name: /采销合同/ })).toHaveAttribute('aria-selected', 'true')

    // Close active tab1 -> activates tab2
    await user.click(within(tablist).getByRole('button', { name: '关闭 华南现货' }))
    expect(within(tablist).queryByRole('tab', { name: '华南现货' })).toBeNull()
    expect(tab2).toHaveAttribute('aria-selected', 'true')

    // Close last tab2 -> returns to pinned 客户业务 tab
    await user.click(within(tablist).getByRole('button', { name: '关闭 华东专供' }))
    expect(within(tablist).getByRole('tab', { name: '客户业务' })).toHaveAttribute('aria-selected', 'true')
  })
})
