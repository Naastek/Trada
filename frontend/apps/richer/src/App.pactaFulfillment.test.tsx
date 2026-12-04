import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let mockApi: RicherFixtures['mockApi']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  mockApi = fixtures.mockApi
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer AR/AP workbench navigation and Pacta gap deep links', () => {
  it('hides 合同录入, renders multi-currency AR/AP overview, and provides 去 Pacta 补全 links for valuation gaps', async () => {
    mockApi({
      [`${API}/ar-ap/overview`]: {
        asOfDate: '2026-12-04',
        pendingSubmissionCount: 1,
        summaryByCurrency: [
          {
            currency: 'CNY',
            overdueReceivable: '1200.00',
            dueSoon7dReceivable: '500.00',
            totalUncollectedReceivable: '1700.00',
            overduePayable: '300.00',
            dueSoon7dPayable: '0.00',
            totalUnpaidPayable: '800.00',
            receivableAdvancePool: '100.00',
            payableAdvancePool: '0.00',
          },
        ],
        reminderItems: [],
        pendingValuationItems: [
          {
            valuation: {
              sourceType: 'execution_purchase',
              sourceId: 'e-gap-1',
              direction: 'payable',
              ownEntityId: 'oe-1',
              partyId: 'p-s',
              customerTitleId: null,
              currency: 'CNY',
              legalContractId: 'lc-1',
              folioContractId: 'fc-missing-01',
              dealId: 'd-1',
              ownerAuthUserId: 'u-1',
              sourceDate: '2026-12-01',
              dueDate: null,
              dueDateBasis: null,
              reference: 'PO-MISSING-01',
              productName: '标准铜精矿',
              billableAmount: null,
              taxExclusiveAmount: null,
              taxAmount: null,
              taxBasis: null,
              taxRate: null,
              settledQuantity: null,
              quantityUnit: null,
              unitPrice: null,
              valuationStatus: 'pending_contract_basis',
              valuationNote: '缺少有效合同单价',
              pactaFulfillmentLineId: null,
              pactaVehicleGroupId: null,
              pactaDispatchBatchId: null,
              legacySettlementConflict: false,
              legacySettlementPeriodId: null,
            },
            statementId: null,
            statementCode: null,
            statementStatus: null,
            statementLineId: null,
            confirmedLineAmount: null,
            reconciliationStatus: 'unreconciled',
            effectiveBillableAmount: null,
            netInvoicedAmount: '0.00',
            unbilledAmount: null,
            directSettledAmount: '0.00',
            invoiceSettledAmount: '0.00',
            refundedFromSourceAmount: '0.00',
            settledOnSourceAmount: '0.00',
            remainingClaimAmount: null,
            invoiceStatus: 'uninvoiced',
            settlementStatus: 'unsettled',
            isLocked: false,
          },
        ],
      },
      [`${API}/ar-ap/billable-sources`]: {
        sources: [
          {
            valuation: {
              sourceType: 'execution_sale',
              sourceId: 'e-1',
              direction: 'receivable',
              ownEntityId: 'oe-1',
              partyId: 'p-c',
              customerTitleId: null,
              currency: 'CNY',
              legalContractId: 'lc-sale',
              folioContractId: 'fc-sale-01',
              dealId: 'd-1',
              ownerAuthUserId: 'u-1',
              sourceDate: '2026-12-01',
              dueDate: '2026-12-02',
              dueDateBasis: 'received_date+30',
              reference: 'XSCKD-001',
              productName: '标准铜精矿',
              billableAmount: '1200.00',
              taxExclusiveAmount: '1061.95',
              taxAmount: '138.05',
              taxBasis: 'tax_inclusive',
              taxRate: '13.00',
              settledQuantity: '10.000',
              quantityUnit: '吨',
              unitPrice: '120.00',
              valuationStatus: 'ready',
              valuationNote: null,
              pactaFulfillmentLineId: null,
              pactaVehicleGroupId: null,
              pactaDispatchBatchId: null,
              legacySettlementConflict: false,
              legacySettlementPeriodId: null,
            },
            statementId: null,
            statementCode: null,
            statementStatus: null,
            statementLineId: null,
            confirmedLineAmount: null,
            reconciliationStatus: 'unreconciled',
            effectiveBillableAmount: '1200.00',
            netInvoicedAmount: '0.00',
            unbilledAmount: '1200.00',
            directSettledAmount: '0.00',
            invoiceSettledAmount: '0.00',
            refundedFromSourceAmount: '0.00',
            settledOnSourceAmount: '0.00',
            remainingClaimAmount: '1200.00',
            invoiceStatus: 'uninvoiced',
            settlementStatus: 'unsettled',
            isLocked: false,
          },
        ],
      },
    })

    render(<App />)

    await screen.findByText('经营透视摘要')
    expect(screen.queryByRole('button', { name: '合同录入' })).not.toBeInTheDocument()

    // Navigate to 应收应付
    fireEvent.click(screen.getAllByRole('button', { name: '应收应付' })[0]!)
    const receivableTable = await screen.findByRole('table', { name: '应收明细台账表' })
    expect(within(receivableTable).getByText('XSCKD-001')).toBeInTheDocument()
    expect(screen.getByText('CNY 账簿汇总')).toBeInTheDocument()

    // Switch to 待补口径缺口 and verify 去 Pacta 补全 deep link
    fireEvent.click(screen.getByRole('tab', { name: /待补口径缺口/ }))
    const missingTable = await screen.findByRole('table', { name: '待补口径缺口清单' })
    expect(within(missingTable).getByText('PO-MISSING-01')).toBeInTheDocument()
    const pactaLink = within(missingTable).getByRole('link', { name: /去 Pacta 补全/ })
    await waitFor(() =>
      expect(pactaLink).toHaveAttribute('href', '/trada/pacta/?view=contracts&editContractId=fc-missing-01'),
    )
  })
})
