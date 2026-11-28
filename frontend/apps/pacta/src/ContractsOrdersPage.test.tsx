import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContractsOrdersPage } from './components/ContractsOrdersPage'
import { api } from './api'
import type { PactaContractSummary } from './types'

const sampleContract: PactaContractSummary = {
  contractId: 'fc-11',
  code: 'FC-000011',
  title: '2026041004',
  originalContractNumber: '2026041004',
  contractKind: 'purchase',
  documentNature: 'framework',
  customerGroupId: null,
  customerGroupName: '塔斯汀',
  parentContractId: null,
  ownEntityIds: [],
  ownEntityNames: [],
  counterpartyEntityIds: [],
  counterpartyEntityNames: [],
  effectiveDate: null,
  expiryDate: null,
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
              title: '2026041004',
              originalContractNumber: '2026041004',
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
      expect(screen.getByText('2026041004')).toBeTruthy()
    })

    // Pinned main ledger tab exists along with the '+' add-tab button for blank 新录入合同
    expect(screen.getByRole('tab', { name: '合同台账' })).toHaveAttribute('aria-selected', 'true')
    const addTabBtn = container.querySelector('.trada-workspace-tabs__add')
    expect(addTabBtn).not.toBeNull()
    expect(addTabBtn?.getAttribute('aria-label')).toBe('新录入合同')

    const table = container.querySelector('table.trada-data-table')
    expect(table).not.toBeNull()

    const inTransitText = screen.getByText('716,050 箱 / 11,456.8 吨')
    const receivedText = screen.getByText('0 箱 / 0 吨')
    expect(inTransitText.closest('td.trada-data-table__cell--numeric')).not.toBeNull()
    expect(receivedText.closest('td.trada-data-table__cell--numeric')).not.toBeNull()
    expect(inTransitText.closest('td')).not.toBe(receivedText.closest('td'))
    const cols = container.querySelectorAll('colgroup > col')
    expect(cols[6]?.getAttribute('style')).toContain('184px')

    // Click row button to open contract detail tab
    await user.click(screen.getByRole('button', { name: '查看合同详情' }))
    const detailTab = await screen.findByRole('tab', { name: '采 · 2026041004' })
    expect(detailTab).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('DB-000011')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()

    // Close detail tab -> returns to pinned 合同台账 tab
    await user.click(screen.getByRole('button', { name: '关闭 采 · 2026041004' }))
    expect(screen.queryByRole('tab', { name: '采 · 2026041004' })).toBeNull()
    expect(screen.getByRole('tab', { name: '合同台账' })).toHaveAttribute('aria-selected', 'true')
  })
})
