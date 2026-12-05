import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContractsOrdersPage } from './components/ContractsOrdersPage'
import { PactaTableViewSyncProvider } from './lib/tableViewSync'
import { api } from './api'
import { clearAllPactaCaches } from './dataCache'
import type { PactaActor, PactaCatalog, PactaContractSummary, PactaDealSummary, PactaDealsPayload } from './types'

const sampleContract: PactaContractSummary = {
  contractId: 'fc-11',
  code: 'FC-000011',
  title: '采购合同2026041004',
  contractKind: 'purchase',
  documentNature: 'framework',
  customerGroupId: null,
  customerGroupName: '塔斯汀',
  parentContractId: null,
  ownEntityIds: ['own-1'],
  ownEntityNames: ['上海广荟'],
  counterpartyEntityIds: [],
  counterpartyEntityNames: [],
  effectiveDate: null,
  expiryDate: null,
  createdAt: '2026-04-10T02:00:00Z',
  status: 'active',
  summary: {
    totalOrderLines: 1,
    pendingPickupLines: 0,
    pickedUpInTransitLines: 1,
    receivedLines: 0,
  },
  productProgress: [
    {
      quotaId: 'q-1',
      productId: 'prod-1',
      productCode: 'FP-000002',
      productName: '黄维艺起酥油 16KG/箱',
      productSpec: '16 kg/箱',
      packageUnit: '箱',
      unitWeightKg: 16,
      agreedQuantity: null,
      agreedUnit: '箱',
      agreedQtyTon: null,
      isFrameworkUnlimited: true,
      quotaDeductionBasis: 'auto_direction',
      orderedPendingPickupBoxQty: 0,
      orderedPendingPickupTon: 0,
      pickedUpInTransitBoxQty: 716050,
      pickedUpInTransitTon: 11456.8,
      inTransitPendingBoxQty: 716050,
      inTransitPendingTon: 11456.8,
      actualPickedUpBoxQty: 716050,
      actualPickedUpTon: 11456.8,
      receivedBoxQty: 0,
      receivedTon: 0,
      closedVarianceBoxQty: 0,
      closedVarianceTon: 0,
      remainingAvailableQty: null,
      remainingAvailableTon: null,
    },
  ],
  orders: [
    {
      allocationId: 'alloc-1',
      fulfillmentLineId: 'fl-1',
      dispatchBatchId: 'batch-1',
      batchCode: 'DB-000011',
      sourceKind: 'pacta_native',
      businessType: 'normal_trade',
      fulfillmentStatus: 'dispatched',
      attributionStatus: 'matched',
      pickupStatus: 'picked_up',
      receiptStatus: 'pending_receipt',
      contractDirection: 'purchase',
      allocationMode: 'single',
      splitSequence: 1,
      allocationStatus: 'confirmed',
      productId: 'prod-1',
      productCode: 'FP-000002',
      productName: '黄维艺起酥油 16KG/箱',
      productSpec: '16 kg/箱',
      packageUnit: '箱',
      unitWeightKg: 16,
      customerGroupName: '塔斯汀',
      counterpartyName: null,
      receivingCompanyName: '塔斯汀总仓',
      shipFromWarehouseName: '星双耀上海大仓',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationName: '塔斯汀总仓',
      destinationCity: '上海',
      vehicleGroupCode: null,
      vehicleNumber: '沪A12345',
      orderDate: '2026-04-10',
      pickupDate: '2026-04-11',
      shippingDate: '2026-04-11',
      arrivalDate: null,
      actualReceivedDate: null,
      allocatedOrderedBoxQty: 716050,
      allocatedOrderedQtyTon: 11456.8,
      allocatedPickupBoxQty: 716050,
      allocatedPickupQtyTon: 11456.8,
      allocatedReceivedBoxQty: null,
      allocatedReceivedQtyTon: null,
      varianceBoxQty: null,
      varianceReason: null,
      varianceDisposition: 'keep_open',
      documentCount: 1,
      notes: null,
    },
  ],
}

describe('ContractsOrdersPage DataTable & contract detail tabs', () => {
  afterEach(() => {
    cleanup()
    clearAllPactaCaches()
    window.localStorage?.clear?.()
    vi.restoreAllMocks()
  })

  it('renders unified DataTable, pinned ledger tab with + 新录入合同 button, and opens contract detail tab instead of Drawer', async () => {
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [sampleContract] })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/contract-editor/bootstrap')) {
        return new Response(
          JSON.stringify({
            nextCode: 'FC-000012',
            nextSequence: 12,
            currencies: ['CNY'],
            recognition: { available: false, visionReady: false, provider: 'qwen', model: null },
            permissions: { canCreate: true, canEdit: true, canUpload: true },
            groups: [],
            entities: [],
            products: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/contract-editor/contracts/fc-11')) {
        return new Response(
          JSON.stringify({
            contract: {
              id: 'fc-11',
              code: 'FC-000011',
              title: '采购合同2026041004',
              contractKind: 'purchase',
              documentNature: 'framework',
              status: 'active',
              signedDate: '2026-04-10',
              effectiveDate: null,
              expiryDate: null,
              currency: 'CNY',
              totalAmount: null,
              commercialTermsScope: 'unified',
              taxBasis: null,
              tradeTerm: null,
              priceBasis: null,
              paymentDays: null,
              customerGroupId: null,
              parentContractId: null,
              notes: null,
              version: 1,
              ownEntityIds: [],
              counterpartyEntityIds: [],
              productIds: ['prod-1'],
              productQuotas: [],
              partyRolesSummary: null,
              files: [],
              createdAt: '2026-04-10T00:00:00Z',
              updatedAt: '2026-04-10T00:00:00Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

    const user = userEvent.setup()

    const { container } = render(
      <ContractsOrdersPage
        kindFilter="all"
        onKindFilterChange={() => {}}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onDataChanged={() => {}}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('采购合同2026041004')).toBeTruthy()
    })

    // Pinned main ledger tab exists along with the '+' add-tab button for blank 新录入合同
    expect(screen.getByRole('tab', { name: '合同管理' })).toHaveAttribute('aria-selected', 'true')
    const addTabBtn = container.querySelector('.trada-workspace-tabs__add')
    expect(addTabBtn).not.toBeNull()
    expect(addTabBtn?.getAttribute('aria-label')).toBe('新录入合同')

    const table = container.querySelector('table.trada-data-table')
    expect(table).not.toBeNull()
    expect(table?.classList.contains('pacta-centered-header-table')).toBe(true)

    // System code, contract title, own entity, remaining/total, and standalone in-transit columns exist; no trailing 操作 column or redundant '>' button
    expect(screen.getByRole('columnheader', { name: /系统编号/ })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /合同名称/ })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /我方主体/ })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /添加日期/ })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /剩余量 \/ 总量/ })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /在途/ })).toBeTruthy()
    expect(screen.queryByRole('columnheader', { name: /操作/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '查看合同详情' })).toBeNull()
    expect(screen.getByText('上海广荟')).toBeTruthy()
    expect(screen.getByText('2026-04-10')).toBeTruthy()

    // Contract title renders purely on one line with a copy button
    expect(screen.queryByText('2026041004')).toBeNull()
    expect(screen.getByRole('button', { name: '复制合同名称 采购合同2026041004' })).toBeTruthy()

    // Duplicate spec suffix is stripped from the product name line while spec remains on secondary line
    expect(screen.getByText('黄维艺起酥油')).toBeTruthy()
    expect(screen.queryByText('黄维艺起酥油 16KG/箱')).toBeNull()
    expect(screen.getByText('16 kg/箱')).toBeTruthy()

    // Company and group filter triggers use distinct icons
    const companyFilterBtn = screen.getByRole('button', { name: '按往来主体（公司）筛选' })
    const groupFilterBtn = screen.getByRole('button', { name: '按往来集团筛选' })
    expect(companyFilterBtn.querySelector('svg')?.getAttribute('class')).toContain('building-2')
    expect(groupFilterBtn.querySelector('svg')?.getAttribute('class')).toContain('users')

    // Framework contract shows 框架不限量 + 已签收 in 剩余量 / 总量, and picked-up in-transit only in 在途 (no redundant 待排/在途 subline)
    expect(screen.getByText('框架不限量')).toBeTruthy()
    expect(screen.getByText('已签收 0 箱 / 0 吨')).toBeTruthy()
    const inTransitText = screen.getByText('716,050 箱 / 11,456.8 吨')
    expect(inTransitText.closest('td.trada-data-table__cell--numeric')).not.toBeNull()
    expect(screen.queryByText(/待排/)).toBeNull()

    // Right-click row opens context menu with row actions
    const firstBodyRow = container.querySelector('tbody > tr') as HTMLElement
    fireEvent.contextMenu(firstBodyRow, { clientX: 240, clientY: 180 })
    const menu = await screen.findByRole('menu', { name: '合同 FC-000011 操作' })
    expect(within(menu).getByRole('menuitem', { name: '提货、送货、制单' })).toBeTruthy()
    expect(within(menu).queryByRole('menuitem', { name: '排车制单' })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: '录入订单' })).toBeNull()
    expect(within(menu).getByRole('menuitem', { name: '编辑合同' })).toBeTruthy()

    // Clicking 查看合同详情 opens contract detail tab
    await user.click(within(menu).getByRole('menuitem', { name: '查看合同详情' }))
    const detailTab = await screen.findByRole('tab', { name: '采 · 采购合同2026041004' })
    expect(detailTab).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('DB-000011')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()

    // Close detail tab -> returns to pinned 合同管理 tab
    await user.click(screen.getByRole('button', { name: '关闭 采 · 采购合同2026041004' }))
    expect(screen.queryByRole('tab', { name: '采 · 采购合同2026041004' })).toBeNull()
    expect(screen.getByRole('tab', { name: '合同管理' })).toHaveAttribute('aria-selected', 'true')
  })

  it('computes 剩余量 / 总量 as (total - received) / total and uses packageUnit for ton-agreed in-transit box counts', async () => {
    const tonContract: PactaContractSummary = {
      ...sampleContract,
      contractId: 'fc-ton',
      code: 'FC-000015',
      title: '采购合同2026112003',
      documentNature: 'formal',
      ownEntityIds: ['own-2'],
      ownEntityNames: ['上海星双耀'],
      productProgress: [
        {
          ...sampleContract.productProgress[0]!,
          agreedQuantity: 5000,
          agreedUnit: '吨',
          agreedQtyTon: 5000,
          isFrameworkUnlimited: false,
          packageUnit: '箱',
          pickedUpInTransitBoxQty: 2800,
          pickedUpInTransitTon: 44.8,
          inTransitPendingBoxQty: 2800,
          inTransitPendingTon: 44.8,
          receivedBoxQty: 1000,
          receivedTon: 16,
          remainingAvailableQty: 4939.2,
          remainingAvailableTon: 4939.2,
        },
      ],
    }
    const onLaunchOrderEntry = vi.fn()
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [tonContract] })
    const user = userEvent.setup()

    const { container } = render(
      <ContractsOrdersPage
        kindFilter="all"
        onKindFilterChange={() => {}}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={onLaunchOrderEntry}
        onDataChanged={() => {}}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('采购合同2026112003')).toBeTruthy()
    })

    // Remaining by received: 5000 - 16 = 4,984 吨 / 5,000 吨
    expect(screen.getByText('4,984 吨 / 5,000 吨')).toBeTruthy()
    // In-transit uses packageUnit (箱), NOT agreedUnit (吨)
    expect(screen.getByText('2,800 箱 / 44.8 吨')).toBeTruthy()
    expect(screen.queryByText('2,800 吨 / 44.8 吨')).toBeNull()

    // Context menu action launches order entry
    const row = container.querySelector('tbody > tr') as HTMLElement
    fireEvent.contextMenu(row, { clientX: 200, clientY: 160 })
    const menu = await screen.findByRole('menu', { name: '合同 FC-000015 操作' })
    await user.click(within(menu).getByRole('menuitem', { name: '提货、送货、制单' }))
    expect(onLaunchOrderEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'from_purchase',
        purchaseContractId: 'fc-ton',
        primaryAction: 'dispatch',
      }),
    )
  })

  it('sorts contracts by createdAt desc by default, toggles sort, and supports grouping by customer group', async () => {
    const olderContract: PactaContractSummary = {
      ...sampleContract,
      contractId: 'fc-old',
      code: 'FC-000001',
      title: '较早采购合同 OLD-001',
      customerGroupId: 'grp-1',
      customerGroupName: '正新集团',
      createdAt: '2026-04-01T01:00:00Z',
    }
    const newerContract: PactaContractSummary = {
      ...sampleContract,
      contractId: 'fc-new',
      code: 'FC-000099',
      title: '最新采购合同 NEW-099',
      customerGroupId: 'grp-2',
      customerGroupName: '塔斯汀集团',
      createdAt: '2026-04-20T01:00:00Z',
    }
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [olderContract, newerContract] })
    const user = userEvent.setup()

    const { container } = render(
      <ContractsOrdersPage
        kindFilter="all"
        onKindFilterChange={() => {}}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onDataChanged={() => {}}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('最新采购合同 NEW-099')).toBeTruthy()
    })

    // Default sort: createdAt desc -> newer contract appears first
    const getBodyRowTexts = () =>
      Array.from(container.querySelectorAll('tbody > tr')).map((tr) => tr.textContent ?? '')
    expect(getBodyRowTexts()[0]).toContain('FC-000099')
    expect(getBodyRowTexts()[1]).toContain('FC-000001')

    // Single-line pure contract title includes merged contract number
    expect(screen.getByText('最新采购合同 NEW-099')).toBeTruthy()
    expect(screen.getByText('较早采购合同 OLD-001')).toBeTruthy()

    // Click 添加日期 sort header -> toggles to asc -> older contract appears first
    await user.click(screen.getByRole('button', { name: '添加日期，当前降序' }))
    expect(getBodyRowTexts()[0]).toContain('FC-000001')
    expect(getBodyRowTexts()[1]).toContain('FC-000099')

    // Group by counterparty via Scheme 03 preset view tab
    await user.click(screen.getByRole('tab', { name: '按往来主体' }))
    expect(container.querySelectorAll('tr.trada-data-table__group-row').length).toBe(2)
  })

  it('supports Scheme 01 left deal tree filtering and opens standalone 归组设置 top tabs alongside contract tabs', async () => {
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
      saleCount: 0,
      otherCount: 0,
      otherCostCount: 2,
      canDelete: false,
      contracts: [
        {
          legalContractId: 'lc-1',
          folioContractId: 'fc-grouped',
          folioCode: 'FC-000021',
          contractNumber: 'CG-2026-21',
          title: '正新采购合同',
          direction: 'purchase',
          folioContractKind: 'purchase',
          documentNature: 'formal',
          status: 'effective',
          partyName: '星双耀供应商',
          ownEntityName: '上海广荟',
          dealId: 'deal-alpha',
          fulfillment: null,
        },
      ],
    }
    const dealArchived: PactaDealSummary = {
      ...dealAlpha,
      id: 'deal-closed',
      code: 'DL-2026-009',
      name: '历史已归档归组',
      status: 'closed',
      canDelete: false,
      contracts: [],
    }
    const dealsPayload: PactaDealsPayload = {
      deals: [dealAlpha, dealArchived],
      ungroupedContracts: [
        {
          legalContractId: 'lc-2',
          folioContractId: 'fc-11',
          folioCode: 'FC-000011',
          contractNumber: '2026041004',
          title: '采购合同2026041004',
          direction: 'purchase',
          folioContractKind: 'purchase',
          documentNature: 'framework',
          status: 'effective',
          partyName: '塔斯汀',
          ownEntityName: '上海广荟',
          dealId: null,
          fulfillment: null,
        },
      ],
      owners: [{ authUserId: 'u-1', displayName: 'Alice' }],
      tradeTypes: ['内贸', '进口'],
    }
    const groupedContract: PactaContractSummary = {
      ...sampleContract,
      contractId: 'fc-grouped',
      code: 'FC-000021',
      title: '正新采购合同 CG-2026-21',
      dealId: 'deal-alpha',
      dealCode: 'DL-2026-001',
      dealName: '正新薯条年度归组',
    }

    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [groupedContract, sampleContract] })
    vi.spyOn(api, 'listDeals').mockResolvedValue(dealsPayload)
    const onOpenOtherCostsForContract = vi.fn()
    const user = userEvent.setup()

    const { container } = render(
      <ContractsOrdersPage
        actor={actor}
        catalog={catalog}
        kindFilter="all"
        onKindFilterChange={() => {}}
        onOpenOtherCostsForContract={onOpenOtherCostsForContract}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onDataChanged={() => {}}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('正新采购合同 CG-2026-21')).toBeTruthy()
      expect(screen.getByText('采购合同2026041004')).toBeTruthy()
    })

    // Left tree renders all, ungrouped, active deal, and closed deal
    const tree = screen.getByRole('tree', { name: '合同归组筛选树' })
    expect(within(tree).getByText('全部合同')).toBeTruthy()
    expect(within(tree).getByText('待归组合同')).toBeTruthy()
    expect(within(tree).getByText('正新薯条年度归组')).toBeTruthy()
    expect(within(tree).getByText('历史已归档归组')).toBeTruthy()

    // Click 待归组合同 filters right ledger to only ungrouped contract
    await user.click(within(tree).getByRole('treeitem', { name: /待归组合同/ }))
    expect(screen.queryByText('正新采购合同 CG-2026-21')).toBeNull()
    expect(screen.getByText('采购合同2026041004')).toBeTruthy()

    // Click active deal node filters right ledger AND reveals top-bar 归组设置 button
    await user.click(within(tree).getByRole('treeitem', { name: /正新薯条年度归组/ }))
    expect(screen.getByText('正新采购合同 CG-2026-21')).toBeTruthy()
    expect(screen.queryByText('采购合同2026041004')).toBeNull()
    const topSettingsBtn = screen.getByRole('button', { name: '归组设置' })
    expect(topSettingsBtn).toBeTruthy()

    // Right-click active deal node shows only deal management actions (no 排车制单 or 业务杂费)
    const dealTreeItem = within(tree).getByRole('treeitem', { name: /正新薯条年度归组/ })
    fireEvent.contextMenu(dealTreeItem, { clientX: 120, clientY: 160 })
    const dealMenu = await screen.findByRole('menu', { name: '合同归组 正新薯条年度归组 操作' })
    expect(within(dealMenu).getByRole('menuitem', { name: '打开归组设置' })).toBeTruthy()
    expect(within(dealMenu).getByRole('menuitem', { name: '编辑归组信息' })).toBeTruthy()
    expect(within(dealMenu).getByRole('menuitem', { name: '归档关闭' })).toBeTruthy()
    expect(within(dealMenu).queryByRole('menuitem', { name: '排车制单' })).toBeNull()
    expect(within(dealMenu).queryByRole('menuitem', { name: /业务杂费/ })).toBeNull()
    await user.keyboard('{Escape}')

    // Click top-bar 归组设置 button -> opens standalone 归组设置 top tab without 排车制单 or 杂费
    await user.click(topSettingsBtn)
    const dealTab = await screen.findByRole('tab', { name: '归组 · 正新薯条年度归组' })
    expect(dealTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('DL-2026-001')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '排车制单' })).toBeNull()
    expect(screen.queryByRole('button', { name: /杂费/ })).toBeNull()

    // Return to 合同管理 tab: contract row context menu and contract detail tab expose 登记业务费用
    await user.click(screen.getByRole('tab', { name: '合同管理' }))
    const groupedRow = container.querySelector('tbody > tr') as HTMLElement
    fireEvent.contextMenu(groupedRow, { clientX: 240, clientY: 180 })
    const contractMenu = await screen.findByRole('menu', { name: '合同 FC-000021 操作' })
    await user.click(within(contractMenu).getByRole('menuitem', { name: '登记业务费用' }))
    expect(onOpenOtherCostsForContract).toHaveBeenCalledWith('lc-1', 'deal-alpha')

    // Open contract detail tab and click 登记业务费用 button
    await user.click(groupedRow)
    const detailTab = await screen.findByRole('tab', { name: /正新采购合同/ })
    expect(detailTab).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('button', { name: '登记业务费用' }))
    expect(onOpenOtherCostsForContract).toHaveBeenCalledTimes(2)
    expect(onOpenOtherCostsForContract).toHaveBeenLastCalledWith('lc-1', 'deal-alpha')

    // Return to 合同管理 tab and open archived deal settings via node settings icon -> read-only locked
    await user.click(screen.getByRole('tab', { name: '合同管理' }))
    await user.click(screen.getByRole('button', { name: '归组设置：历史已归档归组' }))
    const archivedTab = await screen.findByRole('tab', { name: '归组 · 历史已归档归组' })
    expect(archivedTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('已归档只读')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull()
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull()
  })

  it('opens standalone 归组设置 tab automatically when initialDealId deep link is provided', async () => {
    const dealBeta: PactaDealSummary = {
      id: 'deal-beta',
      code: 'DL-2026-002',
      name: '塔斯汀起酥油归组',
      tradeType: '进口',
      customerGroupId: null,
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
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [sampleContract] })
    vi.spyOn(api, 'listDeals').mockResolvedValue({
      deals: [dealBeta],
      ungroupedContracts: [],
      owners: [{ authUserId: 'u-1', displayName: 'Alice' }],
      tradeTypes: ['内贸', '进口'],
    })
    const onClearInitialDealId = vi.fn()

    render(
      <ContractsOrdersPage
        kindFilter="all"
        initialDealId="deal-beta"
        onClearInitialDealId={onClearInitialDealId}
        onKindFilterChange={() => {}}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onDataChanged={() => {}}
      />,
    )

    const dealTab = await screen.findByRole('tab', { name: '归组 · 塔斯汀起酥油归组' })
    expect(dealTab).toHaveAttribute('aria-selected', 'true')
    expect(onClearInitialDealId).toHaveBeenCalledTimes(1)
  })

  it('hydrates and saves personal cloud table views via PactaTableViewSyncProvider', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [sampleContract] })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/auth/preferences/table-views/pacta.contracts_orders')) {
        if (init?.method === 'PUT') {
          return new Response(
            JSON.stringify({
              tableId: 'pacta.contracts_orders',
              schemaVersion: 1,
              state: JSON.parse(String(init.body)).state,
              revision: 2,
              updatedAt: '2026-12-01T10:05:00.000Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({
            tableId: 'pacta.contracts_orders',
            schemaVersion: 1,
            state: {
              schemaVersion: 1,
              activeViewId: 'cloud-custom',
              views: [
                {
                  id: 'cloud-custom',
                  name: '我的云端合同视图',
                  config: {
                    groupBy: ['kind'],
                  },
                },
              ],
            },
            revision: 1,
            updatedAt: '2026-12-01T10:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

    render(
      <PactaTableViewSyncProvider authUserId="actor-cloud-1" userLabel="张三">
        <ContractsOrdersPage
          kindFilter="all"
          onKindFilterChange={() => {}}
          onOpenDispatchBatch={() => {}}
          onLaunchOrderEntry={() => {}}
          onDataChanged={() => {}}
        />
      </PactaTableViewSyncProvider>,
    )

    expect(await screen.findByRole('tab', { name: '我的云端合同视图' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: '按采销归组' }))

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).includes('/auth/preferences/table-views/pacta.contracts_orders') &&
          init?.method === 'PUT',
      )
      expect(putCall).toBeTruthy()
    })
  })

  it('shows zero-amount 开票状态/收付状态 MicroStatus in ContractDetailTabPanel and supports 提交关联发票 shortcut', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [sampleContract] })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({
      batches: [
        {
          id: 'batch-1',
          code: 'DB-000011',
          sourceKind: 'pacta_native',
          sourceExportKey: null,
          exportRevision: 1,
          businessType: 'normal_trade',
          attributionStatus: 'matched',
          attributionReason: null,
          fulfillmentStatus: 'dispatched',
          revisionAlert: null,
          customerGroupId: null,
          customerGroupName: '塔斯汀',
          customerEntityId: null,
          customerEntityName: null,
          receivingCompanyName: '塔斯汀总仓',
          upstreamEntityId: null,
          upstreamEntityName: null,
          pickupServiceEntityId: null,
          deliveryServiceEntityId: null,
          shipFromWarehouseId: null,
          shipFromWarehouseName: '星双耀上海大仓',
          shipFromWarehouseKind: 'xsy_port_warehouse',
          shipFromWarehouseRaw: null,
          shipToLocationId: null,
          shipToLocationName: '塔斯汀总仓',
          shipToWarehouseRaw: null,
          destinationCity: '上海',
          receiverName: null,
          receiverPhone: null,
          receiverAddress: null,
          customerReceivingTime: null,
          orderDate: '2026-04-10',
          fillDate: null,
          pickupDate: '2026-04-11',
          shippingDate: '2026-04-11',
          arrivalDate: null,
          actualReceivedDate: null,
          rawUpstreamContractNumber: null,
          rawDownstreamContractNumber: null,
          notes: null,
          createdAt: '2026-04-10T02:00:00Z',
          updatedAt: '2026-04-10T02:00:00Z',
          vehicles: [],
          documents: [],
          lines: [
            {
              id: 'fl-1',
              lineNo: 1,
              vehicleGroupId: null,
              vehicleCode: null,
              vehicleNumber: '沪A12345',
              productId: 'prod-1',
              productCode: 'FP-000002',
              productName: '黄维艺起酥油 16KG/箱',
              productSpec: '16 kg/箱',
              packageUnit: '箱',
              unitWeightKg: 16,
              orderedBoxQty: 716050,
              orderedQtyTon: 11456.8,
              pickupBoxQty: 716050,
              pickupQtyTon: 11456.8,
              pickupStatus: 'picked_up',
              receivedBoxQty: null,
              receivedQtyTon: null,
              varianceBoxQty: null,
              varianceReason: null,
              receiptStatus: 'pending_receipt',
              batchText: null,
              pickupNotes: null,
              deliveryNotes: null,
              allocations: [],
              financeStatus: {
                receivable: null,
                payable: {
                  reconciliationStatus: 'reconciled',
                  invoiceStatus: 'partially_invoiced',
                  settlementStatus: 'unsettled',
                  isLocked: true,
                  updatedAt: '2026-04-12T00:00:00Z',
                },
              },
            },
          ],
        },
      ],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/contract-editor/bootstrap')) {
        return new Response(
          JSON.stringify({
            nextCode: 'FC-000012',
            nextSequence: 12,
            currencies: ['CNY'],
            recognition: { available: false, visionReady: false, provider: 'qwen', model: null },
            permissions: { canCreate: true, canEdit: true, canUpload: true },
            groups: [],
            entities: [],
            products: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/contract-editor/contracts/fc-11')) {
        return new Response(
          JSON.stringify({
            contract: {
              id: 'fc-11',
              code: 'FC-000011',
              title: '采购合同2026041004',
              contractKind: 'purchase',
              documentNature: 'framework',
              status: 'active',
              signedDate: '2026-04-10',
              effectiveDate: null,
              expiryDate: null,
              currency: 'CNY',
              totalAmount: null,
              commercialTermsScope: 'unified',
              taxBasis: 'tax_inclusive',
              tradeTerm: null,
              priceBasis: 'delivered',
              paymentDays: null,
              customerGroupId: null,
              parentContractId: null,
              notes: '',
              version: 1,
              ownEntityIds: ['own-1'],
              counterpartyEntityIds: [],
              productIds: ['prod-1'],
              productQuotas: [],
              files: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

    render(
      <ContractsOrdersPage
        kindFilter="all"
        onKindFilterChange={() => {}}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onDataChanged={() => {}}
      />,
    )

    const cell = await screen.findByText('采购合同2026041004')
    await user.click(cell)

    expect(await screen.findByText('部分开票')).toBeInTheDocument()
    expect(screen.getByText('未收付')).toBeInTheDocument()

    const submitBtn = await screen.findByRole('button', { name: '提交关联发票' })
    await user.click(submitBtn)

    const modal = await screen.findByRole('dialog', { name: /提交关联发票 · FC-000011/ })
    expect(within(modal).getByText(/FC-000011 · 采购合同2026041004/)).toBeInTheDocument()
  })
})
