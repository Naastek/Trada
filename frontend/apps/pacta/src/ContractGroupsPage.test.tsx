import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContractGroupsPage } from './components/ContractGroupsPage'
import { api } from './api'
import { pactaDealsCache } from './dataCache'
import type { PactaActor, PactaCatalog, PactaDealSummary, PactaDealsPayload } from './types'

const actor: PactaActor = {
  authUserId: 'u-1',
  username: 'alice',
  displayName: 'Alice',
  isPlatformAdmin: true,
  role: 'admin',
  customerGroupIds: [],
  phone: '',
}

const catalog: PactaCatalog = {
  groups: [
    { id: 'grp-1', code: 'FG-000001', name: '正新集团' },
    { id: 'grp-2', code: 'FG-000002', name: '塔斯汀集团' },
  ],
  entities: [],
  serviceCompanies: [],
  customers: [],
  upstreamCompanies: [],
  products: [],
  locations: [],
  shipFromWarehouses: [],
  receivingWarehouses: [],
}

const dealAlpha: PactaDealSummary = {
  id: 'deal-alpha',
  code: 'DL-2026-001',
  name: '正新薯条年度归组',
  tradeType: '内贸',
  customerGroupId: 'grp-1',
  customerGroupName: '正新集团',
  ownerAuthUserId: 'u-1',
  ownerDisplayName: 'Alice',
  status: 'active',
  createdAt: '2026-04-01T00:00:00Z',
  updatedAt: '2026-04-01T00:00:00Z',
  purchaseCount: 1,
  saleCount: 1,
  otherCount: 0,
  otherCostCount: 2,
  canDelete: false,
  contracts: [
    {
      legalContractId: 'lc-1',
      folioContractId: 'fc-1',
      folioCode: 'FC-000001',
      contractNumber: 'CG-2026-01',
      title: '正新采购合同',
      direction: 'purchase',
      folioContractKind: 'purchase',
      documentNature: 'formal',
      status: 'effective',
      partyName: '星双耀供应商',
      ownEntityName: '上海广荟',
      dealId: 'deal-alpha',
      fulfillment: {
        agreedQuantity: 500,
        agreedUnit: '箱',
        isFrameworkUnlimited: false,
        orderedPendingPickupBoxQty: 100,
        pickedUpInTransitBoxQty: 50,
        actualPickedUpBoxQty: 50,
        receivedBoxQty: 200,
        remainingAvailableQty: 150,
      },
    },
  ],
}

const dealBeta: PactaDealSummary = {
  id: 'deal-beta',
  code: 'DL-2026-002',
  name: '塔斯汀起酥油归组',
  tradeType: '进口',
  customerGroupId: 'grp-2',
  customerGroupName: '塔斯汀集团',
  ownerAuthUserId: 'u-1',
  ownerDisplayName: 'Alice',
  status: 'active',
  createdAt: '2026-04-02T00:00:00Z',
  updatedAt: '2026-04-02T00:00:00Z',
  purchaseCount: 0,
  saleCount: 1,
  otherCount: 0,
  otherCostCount: 0,
  canDelete: true,
  contracts: [],
}

const basePayload: PactaDealsPayload = {
  deals: [dealAlpha, dealBeta],
  ungroupedContracts: [],
  owners: [{ authUserId: 'u-1', displayName: 'Alice' }],
  tradeTypes: ['内贸', '进口', '出口'],
}

describe('ContractGroupsPage multi-document tabs', () => {
  afterEach(() => {
    cleanup()
    pactaDealsCache.clear()
    vi.restoreAllMocks()
  })

  it('opens multiple contract group tabs, switches between them, and supports closing', async () => {
    vi.spyOn(api, 'listDeals').mockResolvedValue(basePayload)
    const user = userEvent.setup()

    render(
      <ContractGroupsPage
        actor={actor}
        catalog={catalog}
        onOpenContract={() => {}}
        onLaunchOrderEntry={() => {}}
        onOpenOtherCostsForDeal={() => {}}
        onDataChanged={() => {}}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('正新薯条年度归组')).toBeInTheDocument()
    })

    const tablist = screen.getByRole('tablist', { name: '合同归组标签' })
    expect(within(tablist).getByRole('tab', { name: '合同归组' })).toHaveAttribute('aria-selected', 'true')
    expect(within(tablist).getByRole('button', { name: '新建合同归组' })).toBeInTheDocument()

    // Open first deal tab
    await user.click(screen.getByRole('button', { name: '正新薯条年度归组' }))
    const alphaTab = await within(tablist).findByRole('tab', { name: '正新薯条年度归组' })
    expect(alphaTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('table', { name: '正新薯条年度归组 组内合同列表' })).toBeInTheDocument()
    // Zero sensitive financial fields exposed in Pacta
    expect(screen.queryByText(/毛利|单价|销售额/)).toBeNull()

    // Return to pinned overview tab and open second deal tab
    await user.click(within(tablist).getByRole('tab', { name: '合同归组' }))
    await user.click(screen.getByRole('button', { name: '塔斯汀起酥油归组' }))
    const betaTab = await within(tablist).findByRole('tab', { name: '塔斯汀起酥油归组' })
    expect(betaTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('table', { name: '塔斯汀起酥油归组 组内合同列表' })).toBeInTheDocument()

    // Both deal tabs coexist and can switch freely
    await user.click(alphaTab)
    expect(alphaTab).toHaveAttribute('aria-selected', 'true')
    expect(betaTab).toHaveAttribute('aria-selected', 'false')

    // Close active alpha tab -> activates beta tab
    await user.click(within(tablist).getByRole('button', { name: '关闭 正新薯条年度归组' }))
    expect(within(tablist).queryByRole('tab', { name: '正新薯条年度归组' })).toBeNull()
    expect(betaTab).toHaveAttribute('aria-selected', 'true')

    // Close last beta tab -> returns to pinned 合同归组 tab
    await user.click(within(tablist).getByRole('button', { name: '关闭 塔斯汀起酥油归组' }))
    expect(within(tablist).getByRole('tab', { name: '合同归组' })).toHaveAttribute('aria-selected', 'true')
  })

  it('opens initialDealId directly as a detail tab', async () => {
    vi.spyOn(api, 'listDeals').mockResolvedValue(basePayload)
    const onClearInitialDealId = vi.fn()

    render(
      <ContractGroupsPage
        actor={actor}
        catalog={catalog}
        initialDealId="deal-beta"
        onClearInitialDealId={onClearInitialDealId}
        onOpenContract={() => {}}
        onLaunchOrderEntry={() => {}}
        onOpenOtherCostsForDeal={() => {}}
        onDataChanged={() => {}}
      />,
    )

    const tablist = screen.getByRole('tablist', { name: '合同归组标签' })
    const betaTab = await within(tablist).findByRole('tab', { name: '塔斯汀起酥油归组' })
    expect(betaTab).toHaveAttribute('aria-selected', 'true')
    expect(onClearInitialDealId).toHaveBeenCalledTimes(1)
  })

  it('opens a blank new deal tab via +, follows typed name, confirms on dirty close, and converts to detail tab on save', async () => {
    const createdDeal: PactaDealSummary = {
      ...dealBeta,
      id: 'deal-new-1',
      code: 'DL-2026-003',
      name: '华北新品专项组',
    }
    vi.spyOn(api, 'listDeals')
      .mockResolvedValueOnce(basePayload)
      .mockResolvedValueOnce({ ...basePayload, deals: [...basePayload.deals, createdDeal] })
    const createSpy = vi.spyOn(api, 'createDeal').mockResolvedValue({ deal: createdDeal })
    const onDataChanged = vi.fn()
    const user = userEvent.setup()

    const { container } = render(
      <ContractGroupsPage
        actor={actor}
        catalog={catalog}
        onOpenContract={() => {}}
        onLaunchOrderEntry={() => {}}
        onOpenOtherCostsForDeal={() => {}}
        onDataChanged={onDataChanged}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('正新薯条年度归组')).toBeInTheDocument()
    })

    const addBtn = container.querySelector<HTMLButtonElement>('.trada-workspace-tabs__add')
    expect(addBtn).not.toBeNull()
    await user.click(addBtn!)

    const tablist = screen.getByRole('tablist', { name: '合同归组标签' })
    expect(within(tablist).getByRole('tab', { name: '新建合同归组' })).toHaveAttribute('aria-selected', 'true')

    // Typing name updates tab label dynamically and sets dirty indicator
    const nameInput = screen.getByPlaceholderText('如：正新集团 · 薯条业务')
    await user.type(nameInput, '华北新品专项组')

    const dynamicTab = within(tablist).getByRole('tab', { name: /华北新品专项组/ })
    expect(dynamicTab).toHaveAttribute('aria-selected', 'true')
    expect(dynamicTab.querySelector('[aria-label="未保存草稿"]')).not.toBeNull()

    // Attempt to close dirty tab -> asks confirmation
    await user.click(within(tablist).getByRole('button', { name: '关闭 华北新品专项组' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('关闭未保存的新建合同归组？')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '取消' }))

    // Save converts blank tab into detail tab for created deal
    await user.click(screen.getByRole('button', { name: '创建合同归组' }))
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '华北新品专项组',
        }),
      )
    })
    expect(await screen.findByRole('table', { name: '华北新品专项组 组内合同列表' })).toBeInTheDocument()
    expect(onDataChanged).toHaveBeenCalled()
  })

  it('renders centered headers, split code/name, ownEntity column, row context menu without actions column, and supports sorting and grouping', async () => {
    vi.spyOn(api, 'listDeals').mockResolvedValue(basePayload)
    const onOpenOtherCostsForDeal = vi.fn()
    const user = userEvent.setup()

    const { container } = render(
      <ContractGroupsPage
        actor={actor}
        catalog={catalog}
        onOpenContract={() => {}}
        onLaunchOrderEntry={() => {}}
        onOpenOtherCostsForDeal={onOpenOtherCostsForDeal}
        onDataChanged={() => {}}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('正新薯条年度归组')).toBeInTheDocument()
    })

    const table = container.querySelector('table.trada-data-table')
    expect(table?.classList.contains('pacta-centered-header-table')).toBe(true)
    expect(screen.getByRole('columnheader', { name: /系统编号/ })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /归组名称/ })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /我方主体/ })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /添加日期/ })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: /操作/ })).toBeNull()
    expect(screen.getByText('上海广荟')).toBeInTheDocument()

    // Default sort is createdAt desc: dealBeta (2026-04-02) before dealAlpha (2026-04-01)
    const getRowTexts = () =>
      Array.from(container.querySelectorAll('tbody > tr')).map((tr) => tr.textContent ?? '')
    expect(getRowTexts()[0]).toContain('塔斯汀起酥油归组')
    expect(getRowTexts()[1]).toContain('正新薯条年度归组')

    // Right-click dealAlpha row -> opens context menu with row actions
    const bodyRows = Array.from(container.querySelectorAll('tbody > tr')) as HTMLElement[]
    fireEvent.contextMenu(bodyRows[1]!, { clientX: 220, clientY: 180 })
    const menu = await screen.findByRole('menu', { name: '合同归组 DL-2026-001 操作' })
    expect(within(menu).getByRole('menuitem', { name: '查看归组详情' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '排车制单' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '编辑归组' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '归档归组' })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: '删除空归组' })).toBeNull()
    await user.click(within(menu).getByRole('menuitem', { name: '杂费(2)' }))
    expect(onOpenOtherCostsForDeal).toHaveBeenCalledWith('deal-alpha')

    // Click 添加日期 sort button -> toggles to asc
    await user.click(screen.getByRole('button', { name: '添加日期，当前降序' }))
    expect(getRowTexts()[0]).toContain('正新薯条年度归组')
    expect(getRowTexts()[1]).toContain('塔斯汀起酥油归组')

    // Group by own entity
    await user.click(screen.getByRole('combobox', { name: '分组方式' }))
    await user.click(screen.getByRole('option', { name: '按我方主体' }))
    expect(container.querySelectorAll('tr.trada-data-table__group-row').length).toBe(2)
  })
})
