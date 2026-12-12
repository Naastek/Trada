import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_CUSTOMERS_KEY,
  createCustomerBusinessApi,
  CustomerBusinessWorkbench,
  PENDING_ATTRIBUTION_BUCKET_KEY,
  STOCKPILE_PURCHASE_BUCKET_KEY,
  UNGROUPED_SUB_BUSINESS_ID,
  type CustomerBusinessApiClient,
  type CustomerBusinessCostsPayload,
  type CustomerBusinessOrdersPayload,
  type CustomerBusinessWorkspacePayload,
  type CustomerDirectoryPayload,
} from '../../../integrations/customerBusiness'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

function buildMockApi() {
  const directory: CustomerDirectoryPayload = {
    customers: [
      {
        key: 'group:grp-hd',
        kind: 'group',
        recordId: 'grp-hd',
        code: 'FG-000001',
        name: '华东烘焙集团',
        dealCount: 2,
        saleContractCount: 3,
        purchaseContractCount: 1,
        saleTotalTon: 120,
        saleMissingTonCount: 1,
        saleAmountsByCurrency: [
          { currency: 'CNY', amount: '600000.00' },
          { currency: 'USD', amount: '40000.00' },
        ],
        saleAmountMissingCount: 0,
      },
    ],
    specialBuckets: {
      stockpilePurchase: {
        key: STOCKPILE_PURCHASE_BUCKET_KEY,
        label: '备货与公共采购',
        dealCount: 0,
        contractCount: 2,
        saleContractCount: 0,
        purchaseContractCount: 2,
      },
      pendingAttribution: {
        key: PENDING_ATTRIBUTION_BUCKET_KEY,
        label: '待确认归属',
        dealCount: 0,
        contractCount: 1,
        saleContractCount: 1,
        purchaseContractCount: 0,
      },
    },
    allSummary: {
      totalCustomerCount: 1,
      totalDealCount: 2,
      totalContractCount: 6,
      saleContractCount: 4,
      purchaseContractCount: 2,
    },
    hostCapabilities: { canAccessPacta: true, canWriteContracts: true },
  }

  const workspace: CustomerBusinessWorkspacePayload = {
    customer: {
      key: 'group:grp-hd',
      kind: 'group',
      recordId: 'grp-hd',
      code: 'FG-000001',
      name: '华东烘焙集团',
      entityNames: ['华东烘焙中心有限公司'],
    },
    statusFilter: 'active',
    subBusinesses: [
      {
        id: 'deal-1',
        code: '20260401-HDHB-001',
        name: '华东冷链主业务',
        tradeType: '内贸',
        customerGroupId: 'grp-hd',
        customerGroupName: '华东烘焙集团',
        ownerAuthUserId: 'u-1',
        ownerDisplayName: '张业务',
        status: 'active',
        isVirtual: false,
        isWritableTarget: true,
        isSlicedAcrossCustomers: false,
        saleContractCount: 2,
        purchaseContractCount: 1,
        orderCount: 2,
        costCount: 2,
        dealOnlyCostCount: 1,
        saleTon: 90,
        saleTonCoveredCount: 1,
        saleTonMissingCount: 1,
        saleTonSharePercent: 75,
        saleAmountsByCurrency: [
          { currency: 'CNY', amount: '600000.00', sharePercent: 100 },
          { currency: 'USD', amount: '24000.00', sharePercent: 60 },
        ],
        saleAmountMissingCount: 0,
        canDelete: false,
      },
      {
        id: UNGROUPED_SUB_BUSINESS_ID,
        code: null,
        name: '未归组合同',
        tradeType: null,
        customerGroupId: 'grp-hd',
        customerGroupName: '华东烘焙集团',
        ownerAuthUserId: null,
        ownerDisplayName: null,
        status: 'active',
        isVirtual: true,
        isWritableTarget: false,
        isSlicedAcrossCustomers: false,
        saleContractCount: 1,
        purchaseContractCount: 0,
        orderCount: 0,
        costCount: 0,
        dealOnlyCostCount: 0,
        saleTon: 30,
        saleTonCoveredCount: 1,
        saleTonMissingCount: 0,
        saleTonSharePercent: 25,
        saleAmountsByCurrency: [
          { currency: 'USD', amount: '16000.00', sharePercent: 40 },
        ],
        saleAmountMissingCount: 0,
        canDelete: false,
      },
    ],
    shareSummary: {
      tonnage: {
        totalTon: 120,
        coveredCount: 2,
        missingCount: 1,
        segments: [
          { subBusinessId: 'deal-1', name: '华东冷链主业务', valueTon: 90, sharePercent: 75, isVirtual: false },
          { subBusinessId: UNGROUPED_SUB_BUSINESS_ID, name: '未归组合同', valueTon: 30, sharePercent: 25, isVirtual: true },
        ],
      },
      currencies: [
        {
          currency: 'CNY',
          totalAmount: '600000.00',
          coveredCount: 1,
          segments: [
            { subBusinessId: 'deal-1', name: '华东冷链主业务', amount: '600000.00', sharePercent: 100, isVirtual: false },
          ],
        },
        {
          currency: 'USD',
          totalAmount: '40000.00',
          coveredCount: 2,
          segments: [
            { subBusinessId: 'deal-1', name: '华东冷链主业务', amount: '24000.00', sharePercent: 60, isVirtual: false },
            { subBusinessId: UNGROUPED_SUB_BUSINESS_ID, name: '未归组合同', amount: '16000.00', sharePercent: 40, isVirtual: true },
          ],
        },
      ],
      amountMissingCount: 0,
    },
    salesContracts: [
      {
        folioContractId: 'fc-s1',
        legalContractId: 'lc-s1',
        code: 'FC-000101',
        title: '华东黄油销售合同',
        contractNumber: 'SA-2026-01',
        contractKind: 'sale',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        status: 'active',
        customerKey: 'group:grp-hd',
        customerGroupId: 'grp-hd',
        customerGroupName: '华东烘焙集团',
        dealId: 'deal-1',
        dealCode: '20260401-HDHB-001',
        dealName: '华东冷链主业务',
        subBusinessId: 'deal-1',
        ownEntityIds: ['own-1'],
        ownEntityNames: ['广荟食品'],
        counterpartyEntityIds: ['cust-1'],
        counterpartyEntityNames: ['华东烘焙中心'],
        productIds: ['prod-1'],
        productNames: ['安佳黄油'],
        currency: 'CNY',
        totalTaxInclusiveAmount: '600000.00',
        amountMissingReason: null,
        agreedQuantity: 3600,
        agreedUnit: '箱',
        agreedTon: 90,
        tonMissingReason: null,
        isFrameworkUnlimited: false,
        isExcludedFromDenominator: false,
        denominatorExclusionReason: null,
        pendingPickupBoxQty: 0,
        inTransitBoxQty: 400,
        receivedBoxQty: 800,
        pendingPickupTon: 0,
        inTransitTon: 10,
        receivedTon: 20,
        orderCount: 2,
        costCount: 1,
        financeStatus: {
          reconciliationStatus: 'reconciled',
          invoiceStatus: 'partially_invoiced',
          settlementStatus: 'unsettled',
          isLocked: false,
        },
        linkedSaleContracts: [],
        isSharedAcrossCustomers: false,
        signedDate: '2026-04-01',
        effectiveDate: '2026-04-01',
        expiryDate: '2026-12-31',
        createdAt: '2026-04-01T00:00:00Z',
        version: 1,
      },
      {
        folioContractId: 'fc-s2',
        legalContractId: 'lc-s2',
        code: 'FC-000102',
        title: '华东未归组美元销售',
        contractNumber: 'SA-2026-02',
        contractKind: 'sale',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        status: 'active',
        customerKey: 'group:grp-hd',
        customerGroupId: 'grp-hd',
        customerGroupName: '华东烘焙集团',
        dealId: null,
        dealCode: null,
        dealName: null,
        subBusinessId: UNGROUPED_SUB_BUSINESS_ID,
        ownEntityIds: ['own-1'],
        ownEntityNames: ['广荟食品'],
        counterpartyEntityIds: ['cust-1'],
        counterpartyEntityNames: ['华东烘焙中心'],
        productIds: ['prod-1'],
        productNames: ['安佳黄油'],
        currency: 'USD',
        totalTaxInclusiveAmount: '16000.00',
        amountMissingReason: null,
        agreedQuantity: 1200,
        agreedUnit: '箱',
        agreedTon: 30,
        tonMissingReason: null,
        isFrameworkUnlimited: false,
        isExcludedFromDenominator: false,
        denominatorExclusionReason: null,
        pendingPickupBoxQty: 0,
        inTransitBoxQty: 0,
        receivedBoxQty: 0,
        pendingPickupTon: 0,
        inTransitTon: 0,
        receivedTon: 0,
        orderCount: 0,
        costCount: 0,
        financeStatus: null,
        linkedSaleContracts: [],
        isSharedAcrossCustomers: false,
        signedDate: '2026-04-05',
        effectiveDate: '2026-04-05',
        expiryDate: '2026-12-31',
        createdAt: '2026-04-05T00:00:00Z',
        version: 1,
      },
    ],
    purchaseContracts: [
      {
        folioContractId: 'fc-p1',
        legalContractId: 'lc-p1',
        code: 'FC-000201',
        title: '恒天然配套采购合同',
        contractNumber: 'PO-2026-01',
        contractKind: 'purchase',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        status: 'active',
        customerKey: STOCKPILE_PURCHASE_BUCKET_KEY,
        customerGroupId: null,
        customerGroupName: null,
        dealId: null,
        dealCode: null,
        dealName: null,
        subBusinessId: UNGROUPED_SUB_BUSINESS_ID,
        ownEntityIds: ['own-1'],
        ownEntityNames: ['广荟食品'],
        counterpartyEntityIds: ['sup-1'],
        counterpartyEntityNames: ['恒天然贸易'],
        productIds: ['prod-1'],
        productNames: ['安佳黄油'],
        currency: 'CNY',
        totalTaxInclusiveAmount: '500000.00',
        amountMissingReason: null,
        agreedQuantity: 4000,
        agreedUnit: '箱',
        agreedTon: 100,
        tonMissingReason: null,
        isFrameworkUnlimited: false,
        isExcludedFromDenominator: true,
        denominatorExclusionReason: '采购合同不计入客户销售分母',
        pendingPickupBoxQty: 0,
        inTransitBoxQty: 0,
        receivedBoxQty: 1200,
        pendingPickupTon: 0,
        inTransitTon: 0,
        receivedTon: 30,
        orderCount: 2,
        costCount: 0,
        financeStatus: null,
        linkedSaleContracts: [{ folioContractId: 'fc-s1', legalContractId: 'lc-s1', code: 'SA-2026-01', title: '华东黄油销售合同' }],
        isSharedAcrossCustomers: true,
        signedDate: '2026-03-20',
        effectiveDate: '2026-03-20',
        expiryDate: '2026-12-31',
        createdAt: '2026-03-20T00:00:00Z',
        version: 1,
      },
    ],
    productOptions: [{ id: 'prod-1', name: '安佳黄油' }],
  }

  const dealOrders: CustomerBusinessOrdersPayload = {
    scopeKind: 'deal',
    scopeId: 'deal-1',
    scopeLabel: '华东冷链主业务',
    customerName: '华东烘焙集团',
    parentDeal: null,
    orders: [
      {
        id: 'line-1',
        sourceKind: 'pacta_line',
        dispatchBatchId: 'batch-1',
        batchCode: 'PD-000101',
        vehicleGroupId: 'vg-1',
        vehicleGroupCode: 'PV-000011',
        vehicleNumber: '沪A·88990',
        fulfillmentLineId: 'line-1',
        executionId: null,
        dispatchDate: '2026-04-10',
        actualReceivedDate: '2026-04-11',
        productId: 'prod-1',
        productName: '安佳黄油',
        packageUnit: '箱',
        orderedBoxQty: 800,
        pickupBoxQty: 800,
        receivedBoxQty: 800,
        orderedQtyTon: 20,
        pickupQtyTon: 20,
        receivedQtyTon: 20,
        contractDirection: 'sale',
        saleContractId: 'fc-s1',
        saleContractCode: 'SA-2026-01',
        purchaseContractId: 'fc-p1',
        purchaseContractCode: 'PO-2026-01',
        dealId: 'deal-1',
        dealName: '华东冷链主业务',
        currency: 'CNY',
        orderContractAmount: '133333.33',
        orderAmountMissingReason: null,
        costCount: 1,
        fulfillmentStatus: 'received',
        receiptStatus: 'received',
        financeStatus: null,
      },
    ],
    summary: {
      totalOrderCount: 1,
      totalOrderedTon: 20,
      totalReceivedTon: 20,
      contractAmountsByCurrency: [{ currency: 'CNY', amount: '133333.33' }],
      missingAmountCount: 0,
    },
  }

  const dealCosts: CustomerBusinessCostsPayload = {
    scopeKind: 'deal',
    scopeId: 'deal-1',
    scopeLabel: '华东冷链主业务',
    customerName: '华东烘焙集团',
    parentDeal: null,
    dealBundleCostCount: 0,
    costs: [
      {
        id: 'cost-bundle',
        code: 'BC-000101',
        costType: 'warehousing',
        label: '华东冷库统包月租',
        sourceScope: 'deal_bundle',
        allocationScope: 'contract_only',
        borneBy: 'company',
        currency: 'CNY',
        effectiveAmount: '12000.00',
        estimatedAmount: null,
        actualAmount: '12000.00',
        offsetAmount: null,
        scopedAmount: '12000.00',
        isScopeTruncated: false,
        status: 'actual',
        isLocked: false,
        reconciliationStatus: 'unreconciled',
        invoiceStatus: 'uninvoiced',
        settlementStatus: 'unsettled',
        payeePartyName: '洋山冷链',
        ownEntityName: '广荟食品',
        dealId: 'deal-1',
        dealName: '华东冷链主业务',
        contractRefs: [],
        matchedAllocationCount: 0,
        periodStart: null,
        periodEnd: null,
        expectedPaymentDate: '2026-04-20',
        notes: '',
        createdAt: '2026-04-12T00:00:00Z',
      },
      {
        id: 'cost-pooled',
        code: 'BC-000102',
        costType: 'freight',
        label: '跨集团拼车干线运费',
        sourceScope: 'order_allocated',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        currency: 'CNY',
        effectiveAmount: null,
        estimatedAmount: null,
        actualAmount: null,
        offsetAmount: null,
        scopedAmount: '4500.00',
        isScopeTruncated: true,
        status: 'actual',
        isLocked: false,
        reconciliationStatus: 'unreconciled',
        invoiceStatus: 'uninvoiced',
        settlementStatus: 'unsettled',
        payeePartyName: '申城物流',
        ownEntityName: '广荟食品',
        dealId: null,
        dealName: null,
        contractRefs: [],
        matchedAllocationCount: 1,
        periodStart: null,
        periodEnd: null,
        expectedPaymentDate: '2026-04-18',
        notes: '',
        createdAt: '2026-04-11T00:00:00Z',
      },
    ],
    summaryByBorneAndCurrency: [
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '16500.00', itemCount: 2 },
    ],
  }

  const contractCosts: CustomerBusinessCostsPayload = {
    scopeKind: 'contract',
    scopeId: 'fc-s1',
    scopeLabel: 'SA-2026-01',
    customerName: '华东烘焙集团',
    parentDeal: { id: 'deal-1', code: '20260401-HDHB-001', name: '华东冷链主业务' },
    dealBundleCostCount: 1,
    costs: [dealCosts.costs[1]!],
    summaryByBorneAndCurrency: [
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '4500.00', itemCount: 1 },
    ],
  }

  const api: CustomerBusinessApiClient = {
    fetchCustomers: vi.fn(async () => directory),
    fetchWorkspace: vi.fn(async (params) => {
      if (params.customerKey === ALL_CUSTOMERS_KEY) {
        return { ...workspace, customer: { ...workspace.customer, key: ALL_CUSTOMERS_KEY, kind: 'all' as const, name: '全部合同' } }
      }
      return workspace
    }),
    fetchOrders: vi.fn(async () => dealOrders),
    fetchCosts: vi.fn(async (params) => (params.scopeKind === 'contract' ? contractCosts : dealCosts)),
  }

  return api
}

describe('CustomerBusinessWorkbench shared panorama component', () => {
  it('renders tonnage & multi-currency share bars without altering 100% denominator on filter, and supports 960px bundle drawer + breadcrumb drill-up', async () => {
    const user = userEvent.setup()
    const api = buildMockApi()

    render(<CustomerBusinessWorkbench host="pacta" api={api} />)

    // Customer loaded with tonnage share bar and missing weight disclosure
    await waitFor(() => {
      expect(screen.getByTestId('cbp-workspace-title')).toHaveTextContent('华东烘焙集团')
    })
    const tonBar = screen.getByTestId('cbp-share-bar-tonnage')
    expect(tonBar).toHaveTextContent('120 吨')
    expect(tonBar).toHaveTextContent('未覆盖 1 份（缺净重')

    // Selecting sub-business filters sales table WITHOUT changing top 100% denominator
    const salesTable = screen.getByRole('table', { name: '销售合同列表' })
    expect(within(salesTable).getByText('SA-2026-01')).toBeInTheDocument()
    expect(within(salesTable).getByText('SA-2026-02')).toBeInTheDocument()

    await user.click(within(screen.getByTestId('cbp-sub-row-deal-1')).getByRole('button', { pressed: false }))
    expect(within(salesTable).getByText('SA-2026-01')).toBeInTheDocument()
    expect(within(salesTable).queryByText('SA-2026-02')).toBeNull()
    expect(screen.getByTestId('cbp-share-bar-tonnage')).toHaveTextContent('120 吨')

    // Switch metric dropdown to 销售合同额（含税） -> renders 2 separate 100% currency bars (CNY & USD)
    await user.click(screen.getByRole('combobox', { name: '占比口径' }))
    await user.click(await screen.findByRole('option', { name: '销售合同额（含税）' }))
    expect(await screen.findByTestId('cbp-share-bar-currency-CNY')).toHaveTextContent('600,000.00 CNY')
    expect(screen.getByTestId('cbp-share-bar-currency-USD')).toHaveTextContent('40,000.00 USD')

    // Open contract costs drawer -> shows bundle hint, then click breadcrumb parent deal to view full deal costs
    await user.click(within(salesTable).getByRole('button', { name: '费 1' }))
    const drawer = await screen.findByTestId('cbp-orders-costs-drawer')
    expect(await within(drawer).findByTestId('cbp-deal-bundle-hint')).toHaveTextContent('另有 1 笔归组统包费用')

    await user.click(within(drawer).getByTestId('cbp-breadcrumb-parent-deal'))
    expect(await within(drawer).findByText('子业务统包')).toBeInTheDocument()
    expect(within(drawer).getByText(/华东冷库统包月租/)).toBeInTheDocument()
    expect(within(drawer).getByTestId('cbp-cost-summary')).toHaveTextContent('16,500.00 CNY')
  })

  it('resolves customer-business requests under the configured app apiBasePath', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ customers: [], specialBuckets: { stockpilePurchase: { key: STOCKPILE_PURCHASE_BUCKET_KEY, label: '备货与公共采购', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 }, pendingAttribution: { key: PENDING_ATTRIBUTION_BUCKET_KEY, label: '待确认归属', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 } }, allSummary: { totalCustomerCount: 0, totalDealCount: 0, totalContractCount: 0, saleContractCount: 0, purchaseContractCount: 0 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    try {
      const pactaApi = createCustomerBusinessApi({ apiBasePath: '/trada/pacta/api' })
      await pactaApi.fetchCustomers({ status: 'active' })
      expect(fetchSpy).toHaveBeenCalledWith(
        '/trada/pacta/api/customer-business/customers?status=active',
        expect.objectContaining({ credentials: 'include' }),
      )

      const richerApi = createCustomerBusinessApi({ apiBasePath: '/trada/richer/api' })
      await richerApi.fetchWorkspace({ customerKey: 'group:grp-hd', status: 'active' })
      expect(fetchSpy).toHaveBeenLastCalledWith(
        '/trada/richer/api/customer-business/workspace?customerKey=group%3Agrp-hd&status=active',
        expect.objectContaining({ credentials: 'include' }),
      )
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
