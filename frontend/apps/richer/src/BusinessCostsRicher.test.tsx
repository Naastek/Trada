import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, json, setViewport } from './appTestFixtures'
import type { Bootstrap, ContractLink, LegalContract } from './api'
import { ContractPairProfit } from './ContractPairProfitPanel'
import { FinanceRemindersView } from './views/FinanceRemindersView'

describe('Richer unified business cost views', () => {
  beforeEach(() => {
    window.localStorage?.clear?.()
  })

  afterEach(() => {
    cleanup()
    window.localStorage?.clear?.()
    setViewport(1024)
    window.history.replaceState({}, '', '/trada/richer/')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('deduplicates migrated freightOrders, ignores supplier/customer costs, and surfaces missing date & payee gaps in FinanceRemindersView', () => {
    const boot = {
      actor: { authUserId: 'u-1', username: 'fin', displayName: '财务', role: 'finance', isPlatformAdmin: false },
      capabilities: { settle: false },
      currencies: ['CNY', 'USD'],
      parties: [
        { id: 'p-sf', name: '顺丰冷运有限公司', roles: ['carrier'] },
      ],
      deals: [
        { id: 'd-1', code: 'DL-1', name: '正新薯条归组', customerGroupId: 'cg-1', status: 'active' },
      ],
      legalContracts: [],
      contractLinks: [],
      executions: [],
      settlementPeriods: [],
      reminderSettlements: [],
      otherCosts: [
        {
          id: 'oc-migrated',
          code: 'BC-000001',
          costType: 'freight',
          label: '已迁移冷链干线运费',
          currency: 'CNY',
          borneBy: 'company',
          payeePartyId: 'p-sf',
          expectedPaymentDate: '2026-12-20',
          effectiveAmount: '3200.00',
          legacyFreightOrderId: 'fo-migrated',
          dealId: 'd-1',
        },
        {
          id: 'oc-supplier',
          code: 'BC-000002',
          costType: 'warehousing',
          label: '供应商自担仓储费',
          currency: 'CNY',
          borneBy: 'supplier',
          payeePartyId: null,
          expectedPaymentDate: '2026-12-18',
          effectiveAmount: '888.00',
          dealId: 'd-1',
        },
        {
          id: 'oc-missing',
          code: 'BC-000003',
          costType: 'customs',
          label: '报关代理费缺日期与服务商',
          currency: 'CNY',
          borneBy: 'company',
          payeePartyId: null,
          expectedPaymentDate: null,
          effectiveAmount: '600.00',
          dealId: 'd-1',
        },
      ],
      freightOrders: [
        {
          id: 'fo-migrated',
          carrierPartyId: 'p-sf',
          reference: 'PV-MIGRATED-SHOULD-SKIP',
          amount: '3200.00',
          currency: 'CNY',
          expectedPaymentDate: '2026-12-20',
          borneBy: 'company',
          executionIds: [],
        },
        {
          id: 'fo-unmigrated',
          carrierPartyId: 'p-sf',
          reference: 'PV-LEGACY-ONLY',
          amount: '1500.00',
          currency: 'CNY',
          expectedPaymentDate: '2026-12-22',
          borneBy: 'company',
          executionIds: [],
        },
      ],
      documents: [],
      audit: [],
      reporting: { portfolio: [], fullCyclePortfolio: [] },
    } as unknown as Bootstrap

    render(
      <FinanceRemindersView
        boot={boot}
        onNavigateToBusinessDeal={vi.fn()}
        onOpen={vi.fn()}
      />,
    )

    // Payable schedule shows 已迁移冷链干线运费 and unmigrated PV-LEGACY-ONLY, but never duplicates fo-migrated or supplier-borne oc-supplier
    expect(screen.getByText(/已迁移冷链干线运费/)).toBeInTheDocument()
    expect(screen.getByText(/PV-LEGACY-ONLY/)).toBeInTheDocument()
    expect(screen.queryByText(/PV-MIGRATED-SHOULD-SKIP/)).not.toBeInTheDocument()
    expect(screen.queryByText(/供应商自担仓储费/)).not.toBeInTheDocument()

    // Switch to 待补账期/日期 tab -> shows missing date + missing payee gaps explicitly
    fireEvent.click(screen.getByRole('tab', { name: /待补账期\/日期/ }))
    expect(screen.getByText(/BC-000003 · 报关代理费缺日期与服务商/)).toBeInTheDocument()
    expect(screen.getByText(/缺少预计付款日期/)).toBeInTheDocument()
    expect(screen.getByText(/缺少收款服务商/)).toBeInTheDocument()
  })

  it('displays foreign-currency business costs side-by-side inside ContractPairProfit without converting currencies', () => {
    const link = { id: 'l1', dealId: 'd1', purchaseContractId: 'p1', saleContractId: 's1' } as ContractLink
    const boot = {
      legalContracts: [
        { id: 'p1', direction: 'purchase', dealId: 'd1', currency: 'CNY', revisions: [{ id: 'p1-v1', currency: 'CNY' }], executionBases: [], amountItems: [] } as unknown as LegalContract,
        { id: 's1', direction: 'sale', dealId: 'd1', currency: 'CNY', revisions: [{ id: 's1-v1', currency: 'CNY' }], executionBases: [], amountItems: [] } as unknown as LegalContract,
      ],
      contractLinks: [link],
      executions: [
        {
          id: 'e1',
          dealId: 'd1',
          purchaseContractId: 'p1',
          saleContractId: 's1',
          purchaseContractRevisionId: 'p1-v1',
          saleContractRevisionId: 's1-v1',
          executionDate: '2026-09-06',
          profitSnapshot: {
            revenueAmount: '1000.00',
            purchaseCostAmount: '700.00',
            freightCostAmount: '50.00',
            allocatedDirectCostAmount: '0.00',
            contributionMarginAmount: '250.00',
            taxBasis: 'tax_inclusive',
          },
        },
      ],
      otherCosts: [
        {
          id: 'oc-usd',
          contractLinkId: 'l1',
          dealId: 'd1',
          purchaseContractId: 'p1',
          saleContractId: 's1',
          allocationScope: 'contract_only',
          borneBy: 'company',
          currency: 'USD',
          effectiveAmount: '30.00',
        },
      ],
      reporting: { portfolio: [], fullCyclePortfolio: [] },
    } as unknown as Bootstrap

    render(<ContractPairProfit boot={boot} link={link} />)
    expect(screen.getByText(/预估经营毛利 250\.00 CNY/)).toBeInTheDocument()
    expect(screen.getByText(/另含异币种费用/)).toBeInTheDocument()
    expect(screen.getByText(/30\.00 USD/)).toBeInTheDocument()
  })

  it('supports other_cost_item sources, pending_party Pacta links, and 费用收票 submission preselection in ArApWorkspaceView', async () => {
    const { mockApi } = createRicherFixtures()
    window.history.replaceState({}, '', '/trada/richer/?view=finance&subview=overview')
    mockApi({
      [`${API}/other-costs`]: {
        otherCosts: [
          {
            id: 'oc-exp-1',
            code: 'BC-000011',
            costType: 'freight',
            label: '华东干线运费',
            currency: 'CNY',
            borneBy: 'company',
            expectedPaymentDate: '2026-12-25',
            effectiveAmount: '2400.00',
            dealId: 'd-1',
          },
        ],
      },
      [`${API}/ar-ap/overview`]: {
        asOfDate: '2026-12-04',
        pendingSubmissionCount: 1,
        summaryByCurrency: [
          {
            currency: 'CNY',
            overdueReceivable: '0.00',
            dueSoon7dReceivable: '0.00',
            totalUncollectedReceivable: '0.00',
            overduePayable: '0.00',
            dueSoon7dPayable: '2400.00',
            totalUnpaidPayable: '2400.00',
            receivableAdvancePool: '0.00',
            payableAdvancePool: '0.00',
          },
        ],
        reminderItems: [],
        pendingValuationItems: [
          {
            valuation: {
              sourceType: 'other_cost_item',
              sourceId: 'oc-pending-1',
              direction: 'payable',
              ownEntityId: 'oe-1',
              partyId: 'p-s',
              customerTitleId: null,
              currency: 'CNY',
              legalContractId: 'lc-buy',
              folioContractId: 'fc-buy-1',
              dealId: 'd-1',
              ownerAuthUserId: 'u-1',
              sourceDate: '2026-12-03',
              dueDate: null,
              dueDateBasis: null,
              reference: 'BC-000012 · 缺服务商装卸费',
              productName: '装卸费',
              billableAmount: null,
              taxExclusiveAmount: null,
              taxAmount: null,
              taxBasis: null,
              taxRate: null,
              settledQuantity: null,
              quantityUnit: null,
              unitPrice: null,
              valuationStatus: 'pending_party',
              valuationNote: 'Pacta 实际账单尚未补齐收款服务商或付款主体',
              pactaFulfillmentLineId: null,
              pactaVehicleGroupId: null,
              pactaDispatchBatchId: null,
              legacyFreightOrderId: null,
              legacySettlementConflict: false,
              legacySettlementPeriodId: null,
            },
            statementId: null,
            statementCode: null,
            statementStatus: null,
            statementLineId: null,
            confirmedLineAmount: null,
            reconciliationStatus: 'unreconciled',
            effectiveBillableAmount: '0.00',
            invoicedAmount: '0.00',
            redCreditedAmount: '0.00',
            netInvoicedAmount: '0.00',
            unbilledAmount: '0.00',
            directSettledAmount: '0.00',
            invoiceSettledAmount: '0.00',
            refundedFromSourceAmount: '0.00',
            settledOnSourceAmount: '0.00',
            remainingClaimAmount: '0.00',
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
              sourceType: 'other_cost_item',
              sourceId: 'oc-exp-1',
              direction: 'payable',
              ownEntityId: 'oe-1',
              partyId: 'p-s',
              customerTitleId: null,
              currency: 'CNY',
              legalContractId: null,
              folioContractId: null,
              dealId: 'd-1',
              ownerAuthUserId: 'u-1',
              sourceDate: '2026-12-04',
              dueDate: '2026-12-25',
              dueDateBasis: 'expected_payment_date',
              reference: 'BC-000011 · 华东干线运费',
              productName: '运费',
              billableAmount: '2400.00',
              taxExclusiveAmount: null,
              taxAmount: null,
              taxBasis: 'tax_inclusive',
              taxRate: '9.00',
              settledQuantity: null,
              quantityUnit: null,
              unitPrice: null,
              valuationStatus: 'ready',
              valuationNote: null,
              pactaFulfillmentLineId: null,
              pactaVehicleGroupId: null,
              pactaDispatchBatchId: null,
              legacyFreightOrderId: null,
              legacySettlementConflict: false,
              legacySettlementPeriodId: null,
            },
            statementId: null,
            statementCode: null,
            statementStatus: null,
            statementLineId: null,
            confirmedLineAmount: null,
            reconciliationStatus: 'unreconciled',
            effectiveBillableAmount: '2400.00',
            invoicedAmount: '0.00',
            redCreditedAmount: '0.00',
            netInvoicedAmount: '0.00',
            unbilledAmount: '2400.00',
            directSettledAmount: '0.00',
            invoiceSettledAmount: '0.00',
            refundedFromSourceAmount: '0.00',
            settledOnSourceAmount: '0.00',
            remainingClaimAmount: '2400.00',
            invoiceStatus: 'uninvoiced',
            settlementStatus: 'unsettled',
            isLocked: false,
          },
        ],
      },
      [`${API}/ar-ap/invoice-submissions`]: {
        submissions: [
          {
            id: 'sub-exp-1',
            code: 'PI-202612-0099',
            submissionKind: 'freight_invoice',
            folioFileId: 'file-exp-1',
            fileName: 'expense-invoice.pdf',
            mimeType: 'application/pdf',
            byteSize: 1024,
            fileSha256: 'sha-exp-1',
            customerGroupId: 'cg-1',
            counterpartyEntityId: 'p-s',
            status: 'pending_verification',
            submitterNote: 'BC-000011 费用发票',
            returnReasonCode: null,
            previewRecognition: {
              invoiceNumber: { value: 'INV-EXP-001', sourceText: null, confidence: 'high' },
            },
            submittedByAuthUserId: 'u-sales',
            submittedByDisplayName: '业务甲',
            reviewedByAuthUserId: null,
            reviewedAt: null,
            createdAt: '2026-12-04T02:00:00Z',
            links: [{ linkKind: 'other_cost_item', targetId: 'oc-exp-1' }],
          },
        ],
      },
      [`${API}/ar-ap/invoice-submissions/sub-exp-1/file`]: () =>
        Promise.resolve(new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200, headers: { 'content-type': 'application/pdf' } })),
    })

    render(<App />)

    // Switch to 待补口径缺口 tab -> shows pending_party Pacta gap linking to other costs URL
    fireEvent.click(await screen.findByRole('tab', { name: /待补口径缺口 \(1\)/ }))
    const pendingGap = await screen.findByText('BC-000012 · 缺服务商装卸费')
    expect(pendingGap).toBeInTheDocument()
    const pactaLink = screen.getByRole('link', { name: /去 Pacta 补全/ })
    expect(pactaLink).toHaveAttribute('href', expect.stringContaining('view=other-costs'))

    // Jump to 待核验队列 -> shows 费用收票 + 费用 BC-000011 and preselects oc-exp-1 inside drawer
    fireEvent.click(screen.getByRole('button', { name: /待核验业务员发票/ }))
    fireEvent.click(await screen.findByRole('tab', { name: /待核验队列 \(1\)/ }))

    const queueTable = await screen.findByRole('table', { name: 'Pacta 业务员待核验发票队列' })
    expect(within(queueTable).getByText('费用收票')).toBeInTheDocument()
    expect(within(queueTable).getByText(/费用 BC-000011/)).toBeInTheDocument()

    fireEvent.click(within(queueTable).getByRole('button', { name: '核验入账' }))
    const drawer = await screen.findByRole('dialog', { name: /核验业务员投递发票 · PI-202612-0099/ })
    const preselectedCheckbox = await within(drawer).findByRole('checkbox', { name: /BC-000011 · 华东干线运费/ })
    expect(preselectedCheckbox).toBeChecked()
    void json
  })
})
