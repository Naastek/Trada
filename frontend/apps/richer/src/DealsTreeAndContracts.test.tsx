import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

describe('Richer contract management readability and contract group tree drag-and-drop view', () => {
  it('renders deduplicated contract titles, handles incomplete synced Folio contracts, and locates the group in tree view when clicked', async () => {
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
    // FC-000004 appears once as code (not duplicated 3 times in one cell)
    expect(within(table).getAllByText('FC-000004')).toHaveLength(1)
    // Incomplete synced contract shows 未填写 instead of crashing or showing 历史合同未记录抬头
    expect(within(table).getAllByText('未填写').length).toBeGreaterThanOrEqual(2)

    // Clicking the contract's group locates it in 合同归组 tree view with clear provenance
    fireEvent.click(within(table).getByRole('button', { name: '华南现货' }))
    expect(await screen.findByRole('region', { name: '合同归组树状拖拽视图' })).toBeInTheDocument()
    expect(screen.getByText('来自「合同管理」')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回合同管理' })).toBeInTheDocument()
  })

  it('supports switching to tree view, dragging an ungrouped contract onto a group, and uses unified 合同录入 wording in detail view', async () => {
    const ungrouped = {
      ...effectivePurchaseContract,
      id: 'lc-ungrouped-drag',
      dealId: null,
      title: '采购合同 2026110502',
      contractNumber: '2026110502',
      folioContractId: 'folio-c-5',
      folioCode: 'FC-000005',
      ownEntityId: null,
      partyId: null,
      status: 'draft' as const,
    }
    const fetchSpy = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [effectiveSaleContract, ungrouped] },
      [`${API}/legal-contracts/${ungrouped.id}/deal`]: { legalContract: { ...ungrouped, dealId: deal.id } },
    })
    render(<App />)

    await screen.findByText('经营透视摘要')
    openBusinessLedger()

    // Switch from list view to tree view
    fireEvent.click(await screen.findByRole('button', { name: '树状视图' }))
    const treeRegion = await screen.findByRole('region', { name: '合同归组树状拖拽视图' })
    const pool = within(treeRegion).getByRole('region', { name: '待归组合同池' })
    expect(within(pool).getByText('采购合同 2026110502')).toBeInTheDocument()

    const draggableCard = within(pool).getByText('采购合同 2026110502').closest('li')!
    const targetBranch = within(treeRegion).getByRole('treeitem')
    const dataTransfer = {
      effectAllowed: 'move',
      dropEffect: 'move',
      setData: vi.fn(),
      getData: () => ungrouped.id,
    }
    fireEvent.dragStart(draggableCard, { dataTransfer })
    fireEvent.dragOver(targetBranch, { dataTransfer })
    fireEvent.drop(targetBranch, { dataTransfer })

    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `${API}/legal-contracts/${ungrouped.id}/deal`,
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ dealId: deal.id }) }),
      ),
    )

    // Entering deal detail shows unified 录入采购合同 / 录入销售合同 wording
    fireEvent.click(within(targetBranch).getByRole('button', { name: '详情' }))
    expect(await screen.findByRole('button', { name: '录入采购合同' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '录入销售合同' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登记采购合同' })).not.toBeInTheDocument()
  })

  it('enables readable column widths, frozen leading columns, mobile sheet modals, and tree mobile pane switching', async () => {
    mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [effectiveSaleContract, effectivePurchaseContract] },
    })
    render(<App />)

    await screen.findByText('经营透视摘要')
    openGlobalLedger('合同')

    const contractTable = await screen.findByRole('table', { name: '合同管理' })
    expect(contractTable).toHaveClass('trada-data-table')
    expect(contractTable.style.getPropertyValue('--trada-data-table-auto-min-width')).not.toBe('')
    expect(contractTable.querySelector('thead th[data-frozen="true"]')).not.toBeNull()
    expect(contractTable.querySelector('thead th[data-frozen-edge="true"]')).not.toBeNull()

    // Opening contract details uses mobile sheet presentation
    fireEvent.click(within(contractTable).getByRole('button', { name: effectiveSaleContract.contractNumber }))
    const dialog = await screen.findByRole('dialog', { name: new RegExp(effectiveSaleContract.contractNumber) })
    expect(dialog).toHaveAttribute('data-mobile-presentation', 'sheet')
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭弹窗' }))

    // Deal list table uses DataTableColumnGroup + sticky first column
    openBusinessLedger()
    const dealTable = await screen.findByRole('table', { name: '合同归组列表' })
    expect(dealTable).toHaveClass('trada-data-table')
    expect(dealTable).toHaveAttribute('data-sticky-first-col', 'true')
    expect(dealTable.style.getPropertyValue('--trada-data-table-auto-min-width')).not.toBe('')

    // Tree view exposes mobile pane switcher between 合同归组 and 待归组合同
    fireEvent.click(await screen.findByRole('button', { name: '树状视图' }))
    const treeRegion = await screen.findByRole('region', { name: '合同归组树状拖拽视图' })
    expect(treeRegion).toHaveAttribute('data-mobile-pane', 'tree')
    fireEvent.click(screen.getByRole('tab', { name: /待归组合同/ }))
    expect(treeRegion).toHaveAttribute('data-mobile-pane', 'pool')
    fireEvent.click(screen.getByRole('tab', { name: /合同归组/ }))
    expect(treeRegion).toHaveAttribute('data-mobile-pane', 'tree')
  })
})
