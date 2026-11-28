import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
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

describe('ContractsOrdersPage DataTable migration', () => {
  it('renders unified DataTable with isolated numeric cell containers and Drawer order details', async () => {
    const spy = vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [sampleContract] })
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

    const table = container.querySelector('table.trada-data-table')
    expect(table).not.toBeNull()

    const inTransitText = screen.getByText('716,050 箱 / 11,456.8 吨')
    const receivedText = screen.getByText('0 箱 / 0 吨')
    expect(inTransitText.closest('td.trada-data-table__cell--numeric')).not.toBeNull()
    expect(receivedText.closest('td.trada-data-table__cell--numeric')).not.toBeNull()
    expect(inTransitText.closest('td')).not.toBe(receivedText.closest('td'))
    const cols = container.querySelectorAll('colgroup > col')
    expect(cols[6]?.getAttribute('style')).toContain('184px')

    await user.click(screen.getByRole('button', { name: '查看履约明细' }))
    await waitFor(() => {
      expect(screen.getByText('DB-000011')).toBeTruthy()
    })

    spy.mockRestore()
  })
})
