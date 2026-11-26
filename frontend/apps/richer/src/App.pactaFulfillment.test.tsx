import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let mockApi: RicherFixtures['mockApi']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  mockApi = fixtures.mockApi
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

describe('Richer Pacta fulfillment progress, vehicle freight allocation, variance special loss, and reminders', () => {
  it('renders live fulfillment progress on contracts, switches quota basis, syncs Pacta feed, allocates vehicle freight with external tonnage, and shows execution & freight reminders', async () => {
    const purchaseWithProgress = {
      ...effectivePurchaseContract,
      quotaDeductionBasis: 'auto_direction' as const,
      fulfillmentProgress: {
        folioContractId: 'fc-p1',
        quotaDeductionBasis: 'auto_direction' as const,
        isFrameworkUnlimited: false,
        agreedTotal: 2000,
        agreedUnit: '箱',
        orderedPendingPickupTotal: 0,
        inTransitTotal: 200,
        pickedUpTotal: 1000,
        receivedTotal: 999,
        remainingTotal: 1000,
        completionRate: 50,
        isOverDispatched: false,
        summary: { totalOrderLines: 1, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 1 },
        productProgress: [
          {
            quotaId: 'q-1',
            productId: 'f-prod-1',
            productCode: 'FP-000001',
            productName: '1/4细薯',
            productSpec: '10kg/箱',
            packageUnit: '箱',
            unitWeightKg: 10,
            agreedQuantity: 2000,
            agreedUnit: '箱',
            agreedQtyTon: 20,
            isFrameworkUnlimited: false,
            quotaDeductionBasis: 'auto_direction' as const,
            orderedPendingPickupBoxQty: 0,
            orderedPendingPickupTon: 0,
            pickedUpInTransitBoxQty: 200,
            pickedUpInTransitTon: 2,
            inTransitPendingBoxQty: 200,
            inTransitPendingTon: 2,
            actualPickedUpBoxQty: 1000,
            actualPickedUpTon: 10,
            receivedBoxQty: 999,
            receivedTon: 9.99,
            closedVarianceBoxQty: 1,
            closedVarianceTon: 0.01,
            remainingAvailableQty: 1000,
            remainingAvailableTon: 10,
          },
        ],
        orders: [],
      },
    }

    const pactaExecution = {
      id: 'exec-pacta-1',
      dealId: 'd-1',
      termsVersion: null,
      purchaseContractId: effectivePurchaseContract.id,
      saleContractId: effectiveSaleContract.id,
      purchaseContractRevisionId: 'rev-p1',
      saleContractRevisionId: 'rev-s1',
      purchaseExecutionBasisId: null,
      saleExecutionBasisId: null,
      purchasePriceIntervalId: null,
      salePriceIntervalId: null,
      pactaSyncKey: 'line-1:pa-1:sa-1',
      pactaFulfillmentLineId: 'line-1',
      pactaVehicleGroupId: 'vg-1',
      pactaBatchCode: 'PD-2026-0001',
      pactaVehicleGroupCode: 'PV-2026-0001',
      productId: 'prod-1',
      orderedQuantity: '1000.000',
      pickupQuantity: '1000.000',
      receivedQuantity: '999.000',
      quantityUnit: '箱',
      unitWeightKg: '10.0000',
      settlementQtyStatus: 'actual_received' as const,
      pickupDate: '2026-06-11',
      arrivalDate: '2026-06-13',
      actualReceivedDate: '2026-06-14',
      varianceQuantity: '1.000',
      varianceReason: '破损 1 箱',
      varianceResolvedAmountItemId: null,
      executionDate: '2026-06-11',
      quantity: '999.000',
      reference: 'PD-2026-0001 / PV-2026-0001',
      status: 'posted' as const,
      createdByAuthUserId: 'u-1',
      createdAt: '2026-06-14T00:00:00Z',
      profitSnapshot: {
        id: 'ps-1',
        executionId: 'exec-pacta-1',
        dealId: 'd-1',
        termsVersion: null,
        revision: 2,
        policyVersion: 'richer-contribution-v1',
        taxBasis: 'tax_inclusive' as const,
        quantity: '999.000',
        revenueAmount: '119880.00',
        purchaseCostAmount: '80000.00',
        freightCostAmount: '1000.00',
        allocatedDirectCostAmount: '0.00',
        contributionMarginAmount: '38880.00',
        contributionMarginRate: '32.43',
        inputHash: 'hash-1',
        createdAt: '2026-06-14T00:00:00Z',
      },
    }

    const vehicleFreightOrder = {
      id: 'fo-1',
      carrierPartyId: 'p-car',
      reference: 'FRT-PV-2026-0001',
      amount: '1600.00',
      currency: 'CNY' as const,
      expectedPaymentDate: '2026-06-25',
      allocationBasis: 'dispatched_tonnage' as const,
      pactaVehicleGroupId: 'vg-1',
      pactaVehicleGroupCode: 'PV-2026-0001',
      grossVehicleAmount: '2400.00',
      externalSharedTonnage: '8.0000',
      externalSharedAmount: '800.00',
      externalTonnageNote: '外部拼车 8 吨',
      borneBy: 'company' as const,
      allocations: [{ id: 'fa-1', executionId: 'exec-pacta-1', amount: '1000.00', basis: 'dispatched_tonnage' as const, weightValue: '10.0000' }],
      status: 'allocated' as const,
      createdAt: '2026-06-14T00:00:00Z',
    }

    const overviewPayload = {
      items: [
        {
          syncKey: 'line-1:pa-1:sa-1',
          fulfillmentLineId: 'line-1',
          dispatchBatchId: 'db-1',
          batchCode: 'PD-2026-0001',
          businessType: 'normal_trade',
          pickupStatus: 'picked_up',
          receiptStatus: 'received_with_variance',
          productId: 'prod-1',
          folioProductId: 'f-prod-1',
          productName: '1/4细薯',
          packageUnit: '箱',
          unitWeightKg: 10,
          orderedQty: '1000.000',
          pickupQty: '1000.000',
          receivedQty: '999.000',
          dispatchedTonnage: '10.0000',
          receivedTonnage: '9.9900',
          varianceQty: '1.000',
          varianceReason: '破损 1 箱',
          orderDate: '2026-06-10',
          pickupDate: '2026-06-11',
          shippingDate: '2026-06-11',
          arrivalDate: '2026-06-13',
          actualReceivedDate: '2026-06-14',
          vehicleGroupId: 'vg-1',
          vehicleGroupCode: 'PV-2026-0001',
          vehicleNumber: '沪A88888',
          driverName: '张师傅',
          purchaseContractId: effectivePurchaseContract.id,
          purchaseContractNumber: effectivePurchaseContract.contractNumber,
          purchaseOwnerAuthUserId: 'u-1',
          saleContractId: effectiveSaleContract.id,
          saleContractNumber: effectiveSaleContract.contractNumber,
          saleOwnerAuthUserId: 'u-1',
          currency: 'CNY' as const,
          stage: 'actual_received' as const,
          syncStatus: 'synced' as const,
          missingQuoteDirection: null,
          missingQuoteReason: null,
          executionId: 'exec-pacta-1',
          snapshotRevision: 2,
          revenueAmount: '119880.00',
          purchaseCostAmount: '80000.00',
          freightCostAmount: '1000.00',
          contributionMarginAmount: '38880.00',
          varianceResolvedAmountItemId: null,
        },
      ],
      vehicleGroups: [
        {
          vehicleGroupId: 'vg-1',
          vehicleGroupCode: 'PV-2026-0001',
          vehicleNumber: '沪A88888',
          vehicleType: '9.6米冷藏车',
          driverName: '张师傅',
          batchCodes: ['PD-2026-0001'],
          lineCount: 2,
          executionIds: ['exec-pacta-1'],
          readyLineCount: 0,
          syncedExecutionCount: 1,
          pendingQuoteCount: 0,
          ownerAuthUserIds: ['u-1', 'u-2'],
          isCrossOwner: true,
          currency: 'CNY' as const,
          hasCurrencyConflict: false,
          businessDispatchedTonnage: '16.0000',
          businessReceivedTonnage: '15.9900',
          hasAllReceivedTonnage: true,
          externalSharedTonnage: '8.0000',
          externalTonnageNote: '外部拼车 8 吨',
          totalWeightWithExternal: '23.9900',
          existingFreightOrder: null,
          needsFreightRecalculation: false,
        },
      ],
      pendingQuoteItems: [],
      varianceCandidates: [
        {
          executionId: 'exec-pacta-1',
          syncKey: 'line-1:pa-1:sa-1',
          batchCode: 'PD-2026-0001',
          vehicleGroupCode: 'PV-2026-0001',
          productId: 'prod-1',
          productName: '1/4细薯',
          purchaseContractId: effectivePurchaseContract.id,
          purchaseContractNumber: effectivePurchaseContract.contractNumber,
          saleContractId: effectiveSaleContract.id,
          saleContractNumber: effectiveSaleContract.contractNumber,
          orderedQty: '1000.000',
          pickupQty: '1000.000',
          receivedQty: '999.000',
          varianceQty: '1.000',
          quantityUnit: '箱',
          varianceReason: '破损 1 箱',
          actualReceivedDate: '2026-06-14',
          currency: 'CNY' as const,
          estimatedUnitLossAmount: '80.00',
          resolvedAmountItemId: null,
        },
      ],
      summary: {
        totalFeedCount: 1,
        pendingPickupCount: 0,
        syncedCount: 1,
        readyToSyncCount: 0,
        pendingQuoteCount: 0,
        unallocatedVehicleCount: 1,
        unresolvedVarianceCount: 1,
        inTransitCount: 0,
        actualReceivedCount: 1,
      },
      generatedAt: '2026-06-14T00:00:00Z',
    }

    const fetchMock = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [purchaseWithProgress, effectiveSaleContract] },
      [`${API}/executions`]: { executions: [pactaExecution] },
      [`${API}/freight-orders`]: { freightOrders: [vehicleFreightOrder] },
      [`${API}/fulfillment/overview`]: { overview: overviewPayload },
      [`${API}/fulfillment/sync`]: { result: { createdCount: 0, updatedCount: 1, unchangedCount: 0, pendingQuoteCount: 0, skippedLockedCount: 0, executionIds: ['exec-pacta-1'] } },
      [`${API}/fulfillment/vehicle-groups/vg-1/freight`]: { freightOrder: vehicleFreightOrder },
      [`${API}/fulfillment/executions/exec-pacta-1/resolve-variance`]: {
        amountItem: { id: 'amt-1' },
        execution: { ...pactaExecution, varianceResolvedAmountItemId: 'amt-1' },
      },
      [`${API}/legal-contracts/${effectivePurchaseContract.id}/quota-deduction-basis`]: {
        legalContract: { ...purchaseWithProgress, quotaDeductionBasis: 'received' },
      },
    })

    render(<App />)
    await screen.findByText('经营透视摘要')

    // 1. Open 合同管理 -> verify live 履约进度 column renders in ContractsView
    fireEvent.click(screen.getByRole('button', { name: '合同管理' }))
    await screen.findByText(/实收 999\.000 \/ 约定 2,000\.000 箱/)

    // 2. Switch to 履约与运费核算 tab
    fireEvent.click(screen.getByRole('tab', { name: '履约与运费核算' }))
    await screen.findByText('PD-2026-0001')

    // Trigger zero-re-entry sync
    fireEvent.click(screen.getByRole('button', { name: '同步履约并计价' }))
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith('/fulfillment/sync') && init?.method === 'POST')).toBe(true)
    })

    // 3. Switch to 同车运费分摊 -> verify cross-owner badge + external tonnage + open allocation modal with live preview
    fireEvent.click(screen.getByRole('tab', { name: /同车运费分摊/ }))
    await screen.findByText('跨负责人拼车')
    fireEvent.click(screen.getByRole('button', { name: '分摊整车运费' }))
    const modal = await screen.findByRole('dialog')
    fireEvent.change(within(modal).getByLabelText('整车运费总额'), { target: { value: '2400' } })
    await within(modal).findByText(/分摊试算/)
    fireEvent.click(within(modal).getByRole('button', { name: '确认分摊并入账' }))
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url, init]) => String(url).includes('/fulfillment/vehicle-groups/vg-1/freight') && init?.method === 'POST')).toBe(true)
    })

    // 4. Switch to 途损特殊单候选 -> open resolution modal
    fireEvent.click(screen.getByRole('tab', { name: /途损特殊单候选/ }))
    await screen.findByText('1/4细薯')
    fireEvent.click(screen.getByRole('button', { name: '登记赔付 / 特殊单' }))
    const varModal = await screen.findByRole('dialog', { name: /登记途损赔付/ })
    expect(within(varModal).getByText(/防重复扣减提示/)).toBeInTheDocument()
    fireEvent.click(within(varModal).getByRole('button', { name: '确认登记特殊单' }))
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url, init]) => String(url).includes('/fulfillment/executions/exec-pacta-1/resolve-variance') && init?.method === 'POST')).toBe(true)
    })

    // 5. Open 收付款提醒 -> verify synced execution payable & vehicle freight payable appear!
    fireEvent.click(screen.getByRole('button', { name: '收付款提醒' }))
    await screen.findByText('整车运费')
    expect(screen.getByText(/FRT-PV-2026-0001/)).toBeInTheDocument()
    expect(screen.getByText('履约应付')).toBeInTheDocument()
  })
})
