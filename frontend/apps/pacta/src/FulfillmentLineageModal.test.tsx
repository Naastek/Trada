import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { FulfillmentLineageModal } from './components/fulfillmentLineage/FulfillmentLineageModal'
import type { PactaFulfillmentLineage } from './types'

function buildSampleLineage(overrides: Partial<PactaFulfillmentLineage> = {}): PactaFulfillmentLineage {
  return {
    rootKind: 'folio_contract',
    rootId: 'c-sale-1',
    rootLabel: 'FC-000201 · 华东烘焙销售合同',
    hasPrunedBranches: true,
    isTruncatedByNodeCap: false,
    contracts: [
      {
        id: 'c-buy-1',
        code: 'FC-000101',
        title: '恒天然采购合同',
        contractKind: 'purchase',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        status: 'active',
        customerGroupId: null,
        customerGroupName: null,
        ownEntityNames: ['广荟食品'],
        counterpartyEntityNames: ['恒天然'],
        dealId: 'deal-1',
        dealCode: 'DL-001',
        dealName: '黄油一采两销',
        effectiveDate: '2026-05-01',
        expiryDate: '2026-12-31',
        isRoot: false,
        products: [
          {
            productId: 'prod-1',
            productName: '安佳无盐黄油',
            productSpec: '25kg/箱',
            packageUnit: '箱',
            agreedQuantity: 4000,
            agreedUnit: '箱',
            agreedQtyTon: 100,
            isFrameworkUnlimited: false,
            orderedPendingPickupBoxQty: 0,
            pickedUpInTransitBoxQty: 40,
            receivedBoxQty: 960,
            remainingAvailableQty: 3000,
            remainingAvailableTon: 75,
          },
        ],
      },
      {
        id: 'c-sale-1',
        code: 'FC-000201',
        title: '华东烘焙销售合同',
        contractKind: 'sale',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        status: 'active',
        customerGroupId: 'grp-a',
        customerGroupName: '华东烘焙集团',
        ownEntityNames: ['广荟食品'],
        counterpartyEntityNames: ['华东烘焙'],
        dealId: 'deal-1',
        dealCode: 'DL-001',
        dealName: '黄油一采两销',
        effectiveDate: '2026-05-01',
        expiryDate: null,
        isRoot: true,
        products: [
          {
            productId: 'prod-1',
            productName: '安佳无盐黄油',
            productSpec: '25kg/箱',
            packageUnit: '箱',
            agreedQuantity: 900,
            agreedUnit: '箱',
            agreedQtyTon: 22.5,
            isFrameworkUnlimited: false,
            orderedPendingPickupBoxQty: 0,
            pickedUpInTransitBoxQty: 0,
            receivedBoxQty: 960,
            remainingAvailableQty: -60,
            remainingAvailableTon: -1.5,
          },
        ],
      },
    ],
    supplyLinks: [
      {
        id: 'sl-1',
        purchaseContractId: 'c-buy-1',
        salesContractId: 'c-sale-1',
        productId: 'prod-1',
        productName: '安佳无盐黄油',
        deliveryMode: 'direct_ship',
        costSourceMode: 'contract_tier',
        warehouseName: null,
        plannedQuantity: 900,
        plannedUnit: '箱',
        status: 'active',
      },
    ],
    batches: [
      {
        id: 'b-1',
        code: 'PD-000101',
        businessType: 'normal_trade',
        fulfillmentStatus: 'partially_received',
        attributionStatus: 'matched',
        customerGroupId: 'grp-a',
        customerGroupName: '华东烘焙集团',
        counterpartyName: '华东烘焙',
        shipFromWarehouseName: '上海洋山冷库',
        shipToLocationName: '苏州中心仓',
        orderDate: '2026-05-10',
        pickupDate: '2026-05-11',
        actualReceivedDate: '2026-05-13',
        isRoot: false,
        focusLineId: null,
        orderedBoxQty: 1000,
        orderedQtyTon: 25,
        pickupBoxQty: 1000,
        pickupQtyTon: 25,
        receivedBoxQty: 960,
        receivedQtyTon: 24,
        varianceBoxQty: 40,
        vehicleCount: 1,
        vehicles: [{ id: 'vg-1', code: 'PV-000088', vehicleNumber: '沪A88888', externalSharedTonnage: 10 }],
        pickupDocumentCount: 1,
        deliveryDocumentCount: 1,
        receiptFileCount: 2,
        lines: [
          {
            id: 'fl-1',
            lineNo: 1,
            productId: 'prod-1',
            productName: '安佳无盐黄油',
            packageUnit: '箱',
            orderedBoxQty: 1000,
            pickupBoxQty: 1000,
            receivedBoxQty: 960,
            varianceBoxQty: 40,
            pickupStatus: 'picked_up',
            receiptStatus: 'partial_return',
            returnDisposition: 'reusable',
            vehicleGroupId: 'vg-1',
            vehicleCode: 'PV-000088',
            financeStatus: {
              receivable: {
                reconciliationStatus: 'reconciled',
                invoiceStatus: 'partially_invoiced',
                settlementStatus: 'partially_settled',
                isLocked: true,
              },
              payable: null,
            },
            allocations: [
              {
                id: 'ca-1',
                contractDirection: 'sale',
                folioContractId: 'c-sale-1',
                contractCode: 'FC-000201',
                allocationMode: 'single',
                allocatedOrderedBoxQty: 1000,
                allocatedReceivedBoxQty: 960,
                varianceDisposition: 'keep_open',
                fulfillmentRole: 'direct_fulfillment',
                costSourceMode: 'contract_tier',
              },
            ],
          },
        ],
        financeSummary: {
          reconciliationStatus: 'reconciled',
          invoiceStatus: 'partially_invoiced',
          settlementStatus: 'partially_settled',
          isLocked: true,
        },
      },
    ],
    batchCollapsedSummary: {
      id: 'batches-collapsed-summary',
      totalCount: 8,
      visibleCount: 1,
      remainingCount: 7,
      nextOffset: 1,
      totalOrderedBoxQty: 2000,
      totalReceivedBoxQty: 1960,
      stageBreakdown: { pendingPickup: 1, inTransit: 2, received: 5, withVariance: 1 },
      lockedCount: 2,
    },
    expenses: [
      {
        id: 'exp-1',
        code: 'BC-000051',
        costType: 'freight',
        label: '冷链整车运费',
        allocationScope: 'order_allocated',
        allocationBasis: 'auto_tonnage',
        borneBy: 'company',
        status: 'reconciled',
        dealId: null,
        dealName: null,
        isRoot: false,
        isScopeTruncated: true,
        contractIds: ['c-sale-1'],
        allocations: [
          {
            dispatchBatchId: 'b-1',
            batchCode: 'PD-000101',
            fulfillmentLineId: 'fl-1',
            weightTon: '24.000',
            weightSource: 'received',
            sharePercent: null,
            isManualOverride: false,
          },
        ],
        financeStatus: {
          reconciliationStatus: 'reconciled',
          invoiceStatus: 'invoiced',
          settlementStatus: 'settled',
          isLocked: true,
        },
      },
    ],
    invoiceSubmissions: [
      {
        id: 'sub-own-1',
        isOwnSubmission: true,
        isRedacted: false,
        code: 'PI-000019',
        submissionKind: 'sale_invoice',
        status: 'posted',
        returnReasonCode: null,
        returnReasonLabel: null,
        invoiceNumber: 'INV-123456',
        issueDate: '2026-05-20',
        fileName: 'own-invoice.pdf',
        links: [{ linkKind: 'dispatch_batch', targetId: 'b-1' }],
      },
      {
        id: 'redacted-submission-1',
        isOwnSubmission: false,
        isRedacted: true,
        code: null,
        submissionKind: 'purchase_invoice',
        status: 'pending_verification',
        returnReasonCode: null,
        returnReasonLabel: null,
        invoiceNumber: null,
        issueDate: null,
        fileName: null,
        links: [{ linkKind: 'folio_contract', targetId: 'c-buy-1' }],
      },
    ],
    ...overrides,
  }
}

describe('FulfillmentLineageModal', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders zero-amount contracts, collapsed batches, redacted peer invoices, and expands batches on demand', async () => {
    const getLineageSpy = vi
      .spyOn(api, 'getFulfillmentLineage')
      .mockResolvedValueOnce({ lineage: buildSampleLineage() })
      .mockResolvedValueOnce({
        lineage: buildSampleLineage({
          batchCollapsedSummary: null,
        }),
      })

    const onOpenContract = vi.fn()
    const onOpenDispatchBatch = vi.fn()
    const onClose = vi.fn()

    render(
      <FulfillmentLineageModal
        request={{ rootKind: 'folio_contract', rootId: 'c-sale-1', title: 'FC-000201' }}
        onClose={onClose}
        onOpenContract={onOpenContract}
        onOpenDispatchBatch={onOpenDispatchBatch}
      />,
    )

    // Initial load renders contract over-dispatch warning, batch micro-statuses, expense zero-amount card, and redacted submission
    expect((await screen.findAllByText(/超发 60 箱/)).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/已按当前账号客户集团权限自动过滤无关支路/)).toBeTruthy()
    expect(screen.getByText('PD-000101')).toBeTruthy()
    expect(screen.getByText('BC-000051')).toBeTruthy()
    expect(screen.getByText('PI-000019')).toBeTruthy()
    expect(screen.getByText('他人交票（已脱敏）')).toBeTruthy()
    expect(screen.getByText('其余 7 笔同构发运单')).toBeTruthy()

    // Click collapsed card expand button -> requests batchLimit = 8
    fireEvent.click(screen.getByRole('button', { name: /展开全部（\+ 7 笔）/ }))
    await waitFor(() => {
      expect(getLineageSpy).toHaveBeenCalledWith({
        rootKind: 'folio_contract',
        rootId: 'c-sale-1',
        batchLimit: 8,
      })
    })

    // Click batch node card -> inspector shows dispatch details & opens draft workbench callback
    fireEvent.click(screen.getByText('PD-000101').closest('button')!)
    fireEvent.click(await screen.findByRole('button', { name: '打开制单台' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onOpenDispatchBatch).toHaveBeenCalledWith('b-1')

    // Click redacted invoice node -> inspector explains P0-1 isolation without exposing any PI/file details
    fireEvent.click(screen.getByText('他人交票（已脱敏）').closest('button')!)
    expect(await screen.findByText(/按交票本人隔离规范，仅显示协同状态/)).toBeTruthy()
  })
})
