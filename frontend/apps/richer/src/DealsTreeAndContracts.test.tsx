import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, openBusinessLedger, openGlobalLedger, setViewport } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let mockApi: RicherFixtures['mockApi']
let deal: RicherFixtures['deal']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  mockApi = fixtures.mockApi
  deal = fixtures.deal
  effectivePurchaseContract = fixtures.effectivePurchaseContract
  effectiveSaleContract = fixtures.effectiveSaleContract
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer read-only contract management and contract group drill-down', () => {
  it('renders deduplicated contract titles, handles incomplete synced Folio contracts, and locates the group in read-only tree view', async () => {
    const groupedContract = {
      ...effectiveSaleContract,
      id: 'lc-folio-4',
      dealId: deal.id,
      title: '正新合作协议2026',
      contractNumber: 'FC-000004',
      folioContractId: 'folio-c-4',
      folioCode: 'FC-000004',
    }
    const incompleteSyncedContract = {
      ...effectivePurchaseContract,
      id: 'lc-folio-12',
      dealId: null,
      title: '采购合同 2026101203 (2026101203)',
      contractNumber: '2026101203',
      folioContractId: 'folio-c-12',
      folioCode: 'FC-000012',
      ownEntityId: null,
      partyId: null,
      status: 'draft' as const,
    }

    mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [groupedContract, incompleteSyncedContract] },
    })
    render(<App />)

    await screen.findByText('经营透视摘要')
    openGlobalLedger('合同')

    const table = await screen.findByRole('table', { name: '合同管理' })
    expect(within(table).getByText('正新合作协议2026')).toBeInTheDocument()
    expect(within(table).getByText('采购合同 2026101203 (2026101203)')).toBeInTheDocument()
    expect(within(table).getAllByText('FC-000004')).toHaveLength(1)
    expect(within(table).getAllByText('未填写').length).toBeGreaterThanOrEqual(2)

    fireEvent.click(within(table).getByRole('button', { name: '华南现货' }))
    expect(await screen.findByRole('region', { name: '合同归组树状拖拽视图' })).toBeInTheDocument()
    expect(screen.getByText('来自「合同管理」')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建合同归组' })).not.toBeInTheDocument()
  })

  it('enables readable column widths, frozen leading columns, mobile sheet modals, and Pacta deep links without write buttons', async () => {
    mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [effectiveSaleContract, effectivePurchaseContract] },
    })
    render(<App />)

    await screen.findByText('经营透视摘要')
    openGlobalLedger('合同')

    const contractTable = await screen.findByRole('table', { name: '合同管理' })
    expect(contractTable).toHaveClass('trada-data-table')
    expect(contractTable.querySelectorAll('colgroup col').length).toBeGreaterThan(0)
    expect(contractTable.style.minWidth).not.toBe('')
    expect(contractTable.querySelector('thead th[data-frozen="true"]')).not.toBeNull()
    expect(contractTable.querySelector('thead th[data-frozen-edge="true"]')).not.toBeNull()

    fireEvent.click(within(contractTable).getByRole('button', { name: effectiveSaleContract.contractNumber }))
    const dialog = await screen.findByRole('dialog', { name: new RegExp(effectiveSaleContract.contractNumber) })
    expect(dialog).toHaveAttribute('data-mobile-presentation', 'sheet')
    expect(within(dialog).queryByRole('button', { name: /修订合同/ })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭弹窗' }))

    openBusinessLedger()
    const dealTable = await screen.findByRole('table', { name: '合同归组列表' })
    expect(dealTable).toHaveClass('trada-data-table')
    expect(dealTable.querySelector('thead th[data-frozen="true"]')).not.toBeNull()
    expect(within(dealTable).getByRole('link', { name: /去 Pacta 维护/ })).toHaveAttribute('href', `/trada/pacta/?view=groups&dealId=${deal.id}`)

    fireEvent.click(await screen.findByRole('button', { name: '树状视图' }))
    const treeRegion = await screen.findByRole('region', { name: '合同归组树状拖拽视图' })
    expect(treeRegion).toHaveAttribute('data-mobile-pane', 'tree')
  })
})
