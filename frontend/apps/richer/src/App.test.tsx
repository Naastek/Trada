import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { createRicherFixtures, setViewport } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let mockApi: RicherFixtures['mockApi']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  mockApi = fixtures.mockApi
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer pure read-only navigation shell', () => {
  it('renders 经营透视, 应收应付, read-only 客户业务/合同管理/履约核算 and read-only Folio without 合同录入', async () => {
    mockApi()
    render(<App />)

    await screen.findByText('经营透视摘要')
    expect(screen.getAllByRole('button', { name: '经营透视' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '应收应付' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '客户业务' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '业务链路看板' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '合同管理' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '履约核算' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '合同录入' })).not.toBeInTheDocument()

    // Clicking 客户业务 mounts the shared read-only CustomerBusinessWorkbench
    fireEvent.click(screen.getAllByRole('button', { name: '客户业务' })[0]!)
    expect(await screen.findByTestId('customer-business-workbench')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建' })).not.toBeInTheDocument()

    // Clicking 业务链路看板 mounts the shared CustomerBusinessLineageBoard and syncs ?view=businessLineage
    fireEvent.click(screen.getAllByRole('button', { name: '业务链路看板' })[0]!)
    expect(await screen.findByTestId('customer-business-lineage-board')).toBeInTheDocument()
    expect(await screen.findByTestId('cbp-ln-customer-ledger')).toHaveTextContent('广州往来集团')
    expect(window.location.search).toContain('view=businessLineage')
    expect(screen.getAllByRole('button', { name: '业务链路看板' })[0]).toHaveAttribute('aria-current', 'page')

    // Navigating away cleans up lineage-dedicated URL query params
    fireEvent.click(screen.getAllByRole('button', { name: '客户业务' })[0]!)
    expect(window.location.search).toContain('view=business')
    expect(window.location.search).not.toContain('lineageAnchorKind=')
  })

  it('keeps the current page selected when the app reloads', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business')
    mockApi()
    render(<App />)

    expect(await screen.findByTestId('customer-business-workbench')).toBeInTheDocument()
    expect(window.location.search).toContain('view=business')
    expect(screen.getAllByRole('button', { name: '客户业务' })[0]).toHaveAttribute('aria-current', 'page')
  })

  it('redirects legacy operations and globalLedger orders bookmarks to 履约核算 with standard WorkspaceTabsPage', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=globalLedger&subview=orders')
    mockApi()
    render(<App />)

    expect(await screen.findByRole('tablist', { name: '履约核算视角' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '履约核算' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=fulfillmentCosting')
    expect(screen.getAllByRole('button', { name: '履约核算' })[0]).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('tab', { name: /履约核算台账/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: /同车运费分摊/ })).toBeInTheDocument()

    cleanup()
    window.history.replaceState({}, '', '/trada/richer/?view=operations')
    mockApi()
    render(<App />)

    expect(await screen.findByRole('tablist', { name: '履约核算视角' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '履约核算' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=fulfillmentCosting')
  })

  it('uses standard WorkspaceTabsPage for deal detail tabs inside 合同归组', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&deal=d-1')
    mockApi()
    render(<App />)

    expect(await screen.findByRole('tablist', { name: '业务项目详情标签' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '概览与测算' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: /采销合同/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /费用与附件/ })).toBeInTheDocument()
  })

  it('redirects legacy ?view=settlements to ?view=finance&subview=statements and preserves AR/AP subview across reload', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=settlements')
    mockApi()
    render(<App />)

    expect(await screen.findByRole('tablist', { name: '应收应付工作台' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=finance')
    expect(window.location.search).toContain('subview=statements')
    expect(screen.getByRole('tab', { name: /账期对账单/ })).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByRole('tab', { name: /发票管理/ }))
    expect(window.location.search).toContain('subview=invoices')
  })
})
