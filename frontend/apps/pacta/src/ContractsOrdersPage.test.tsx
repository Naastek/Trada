import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContractsOrdersPage } from './components/ContractsOrdersPage'
import { api } from './api'
import { clearAllPactaCaches } from './dataCache'
import type { PactaContractSummary, PactaDealsPayload } from './types'

const sampleContract: PactaContractSummary = {
  contractId: 'fc-11',
  code: 'FC-000011',
  title: '采购合同2026041004',
  contractKind: 'purchase',
  documentNature: 'framework',
  customerGroupId: 'grp-tst',
  customerGroupName: '塔斯汀',
  parentContractId: null,
  ownEntityIds: ['own-1'],
  ownEntityNames: ['上海广荟'],
  counterpartyEntityIds: [],
  counterpartyEntityNames: ['上游供应商'],
  effectiveDate: null,
  expiryDate: null,
  createdAt: '2026-04-10T02:00:00Z',
  status: 'active',
  dealId: 'deal-1',
  dealCode: '20260410-TST-001',
  dealName: '塔斯汀主业务',
  summary: {
    totalOrderLines: 1,
    pendingPickupLines: 0,
    pickedUpInTransitLines: 1,
    receivedLines: 0,
  },
  productProgress: [],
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

function installPanoramaFetchMock(extra?: { contractDetail?: Record<string, unknown> }) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes('/customer-business/customers')) {
      return new Response(
        JSON.stringify({
          customers: [
            {
              key: 'group:grp-tst',
              kind: 'group',
              recordId: 'grp-tst',
              code: 'FG-000001',
              name: '塔斯汀',
              dealCount: 1,
              saleContractCount: 0,
              purchaseContractCount: 1,
              saleTotalTon: null,
              saleMissingTonCount: 0,
              saleAmountsByCurrency: [],
              saleAmountMissingCount: 0,
            },
          ],
          specialBuckets: {
            stockpilePurchase: { key: '__stockpile_purchase__', label: '备货与公共采购', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 },
            pendingAttribution: { key: '__pending_attribution__', label: '待确认归属', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 },
          },
          allSummary: { totalCustomerCount: 1, totalDealCount: 1, totalContractCount: 1, saleContractCount: 0, purchaseContractCount: 1 },
          hostCapabilities: { canAccessPacta: true, canWriteContracts: true, canAssignOwner: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/customer-business/workspace')) {
      return new Response(
        JSON.stringify({
          customer: { key: 'group:grp-tst', kind: 'group', recordId: 'grp-tst', code: 'FG-000001', name: '塔斯汀', entityNames: [] },
          statusFilter: 'active',
          subBusinesses: [
            {
              id: 'deal-1',
              code: '20260410-TST-001',
              name: '塔斯汀主业务',
              tradeType: '内贸',
              customerGroupId: 'grp-tst',
              customerGroupName: '塔斯汀',
              ownerAuthUserId: 'u-1',
              ownerDisplayName: '业务员',
              status: 'active',
              isVirtual: false,
              isWritableTarget: true,
              isSlicedAcrossCustomers: false,
              saleContractCount: 0,
              purchaseContractCount: 1,
              orderCount: 1,
              costCount: 0,
              dealOnlyCostCount: 0,
              saleTon: null,
              saleTonCoveredCount: 0,
              saleTonMissingCount: 0,
              saleTonSharePercent: null,
              saleAmountsByCurrency: [],
              saleAmountMissingCount: 0,
              canDelete: false,
            },
          ],
          shareSummary: { tonnage: { totalTon: null, coveredCount: 0, missingCount: 0, segments: [] }, currencies: [], amountMissingCount: 0 },
          salesContracts: [],
          purchaseContracts: [
            {
              folioContractId: 'fc-11',
              legalContractId: 'lc-11',
              code: 'FC-000011',
              title: '采购合同2026041004',
              contractNumber: '采购合同2026041004',
              contractKind: 'purchase',
              documentNature: 'framework',
              addendumMode: null,
              parentContractId: null,
              status: 'active',
              customerKey: 'group:grp-tst',
              customerGroupId: 'grp-tst',
              customerGroupName: '塔斯汀',
              dealId: 'deal-1',
              dealCode: '20260410-TST-001',
              dealName: '塔斯汀主业务',
              subBusinessId: 'deal-1',
              ownEntityIds: ['own-1'],
              ownEntityNames: ['上海广荟'],
              counterpartyEntityIds: [],
              counterpartyEntityNames: ['上游供应商'],
              productIds: ['prod-1'],
              productNames: ['黄维艺起酥油'],
              currency: 'CNY',
              totalTaxInclusiveAmount: null,
              amountMissingReason: null,
              agreedQuantity: null,
              agreedUnit: '箱',
              agreedTon: null,
              tonMissingReason: null,
              isFrameworkUnlimited: true,
              isExcludedFromDenominator: true,
              denominatorExclusionReason: '采购合同不计入客户销售分母',
              pendingPickupBoxQty: 0,
              inTransitBoxQty: 100,
              receivedBoxQty: 0,
              pendingPickupTon: 0,
              inTransitTon: 1.6,
              receivedTon: 0,
              orderCount: 1,
              costCount: 0,
              financeStatus: null,
              linkedSaleContracts: [],
              isSharedAcrossCustomers: false,
              signedDate: '2026-04-10',
              effectiveDate: null,
              expiryDate: null,
              createdAt: '2026-04-10T02:00:00Z',
              version: 1,
            },
          ],
          productOptions: [{ id: 'prod-1', name: '黄维艺起酥油' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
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
          contract: extra?.contractDetail ?? {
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
            customerGroupId: 'grp-tst',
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
}

describe('ContractsOrdersPage CustomerBusinessWorkbench & keep-alive tabs', () => {
  afterEach(() => {
    cleanup()
    clearAllPactaCaches()
    window.localStorage?.clear?.()
    vi.restoreAllMocks()
  })

  it('mounts CustomerBusinessWorkbench with pinned tab, + 新录入合同, and opens contract detail tab via row menu', async () => {
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [sampleContract] })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    installPanoramaFetchMock()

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

    const purchaseTable = await waitFor(() => {
      const table = screen.getByRole('table', { name: '配套采购合同列表' })
      expect(within(table).getByText('采购合同2026041004')).toBeTruthy()
      return table
    })

    expect(screen.getByRole('tab', { name: '合同管理' })).toHaveAttribute('aria-selected', 'true')
    expect(container.querySelector('.trada-workspace-tabs__add')?.getAttribute('aria-label')).toBe('新录入合同')

    // Context menu opens keep-alive contract detail tab
    fireEvent.contextMenu(within(purchaseTable).getByText('采购合同2026041004').closest('tr') as HTMLElement, { clientX: 160, clientY: 160 })
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '打开合同详情页签' }))
    expect(await screen.findByRole('tab', { name: '采 · 采购合同2026041004' })).toHaveAttribute('aria-selected', 'true')
  })

  it('opens standalone 子业务设置 tab automatically when initialDealId deep link is provided', async () => {
    const dealsData: PactaDealsPayload = {
      deals: [
        {
          id: 'deal-1',
          code: '20260410-TST-001',
          name: '塔斯汀主业务',
          tradeType: '内贸',
          customerGroupId: 'grp-tst',
          customerGroupName: '塔斯汀',
          ownerAuthUserId: 'u-1',
          ownerDisplayName: '业务员',
          status: 'active',
          createdAt: '2026-04-10T00:00:00Z',
          updatedAt: '2026-04-10T00:00:00Z',
          purchaseCount: 1,
          saleCount: 0,
          otherCount: 0,
          otherCostCount: 0,
          canDelete: false,
          contracts: [],
        },
      ],
      ungroupedContracts: [],
      owners: [{ authUserId: 'u-1', displayName: '业务员' }],
      tradeTypes: ['内贸'],
    }
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [sampleContract] })
    vi.spyOn(api, 'listDeals').mockResolvedValue(dealsData)
    installPanoramaFetchMock()

    render(
      <ContractsOrdersPage
        kindFilter="all"
        initialDealId="deal-1"
        onKindFilterChange={() => {}}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onDataChanged={() => {}}
      />,
    )

    expect(await screen.findByRole('tab', { name: '子业务 · 塔斯汀主业务' })).toHaveAttribute('aria-selected', 'true')
  })

  it('shows zero-amount 开票状态/收付状态 MicroStatus in ContractDetailTabPanel and supports 提交关联发票 shortcut', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [sampleContract] })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    vi.spyOn(api, 'listInvoiceSubmissions').mockResolvedValue({ submissions: [] })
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
          customerGroupId: 'grp-tst',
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
    installPanoramaFetchMock()

    render(
      <ContractsOrdersPage
        kindFilter="all"
        initialActiveContractId="fc-11"
        onKindFilterChange={() => {}}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onDataChanged={() => {}}
      />,
    )

    expect(await screen.findByText('部分开票')).toBeInTheDocument()
    expect(screen.getByText('未收付')).toBeInTheDocument()

    const submitBtn = await screen.findByRole('button', { name: '提交关联发票' })
    await user.click(submitBtn)

    const modal = await screen.findByRole('dialog', { name: /提交关联发票 · FC-000011/ })
    expect(within(modal).getByText(/FC-000011 · 采购合同2026041004/)).toBeInTheDocument()
  })

  it('switches into 30-day contract recycle bin and navigates back cleanly', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listContracts').mockImplementation(async (params) => {
      if (params?.status === 'deleted') {
        return { contracts: [{ ...sampleContract, status: 'deleted', deletedAt: '2026-04-12T08:00:00Z', deletedByDisplayName: '管理员' }] }
      }
      return { contracts: [sampleContract] }
    })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    installPanoramaFetchMock()

    render(
      <ContractsOrdersPage
        kindFilter="all"
        onKindFilterChange={() => {}}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onDataChanged={() => {}}
      />,
    )

    await screen.findByTestId('customer-business-workbench')
    await user.click(screen.getByRole('button', { name: /回收站/ }))
    expect(await screen.findByRole('table', { name: '合同回收站' })).toBeInTheDocument()
    expect(screen.getByText('恢复')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '返回客户业务' }))
    expect(await screen.findByTestId('customer-business-workbench')).toBeInTheDocument()
  })
})
