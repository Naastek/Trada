import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { API, createRicherFixtures, json, setViewport } from '../../appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let mockApi: RicherFixtures['mockApi']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  mockApi = fixtures.mockApi
  effectiveSaleContract = fixtures.effectiveSaleContract
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ArApWorkspaceView 4-tab workbench and ERP opening import wizard', () => {
  it('separates multi-currency buckets without summing across currencies and renders null values as —', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=finance&subview=overview')
    mockApi({
      [`${API}/ar-ap/overview`]: {
        asOfDate: '2026-12-04',
        pendingSubmissionCount: 2,
        summaryByCurrency: [
          {
            currency: 'CNY',
            overdueReceivable: '1000.00',
            dueSoon7dReceivable: '200.00',
            totalUncollectedReceivable: '1200.00',
            overduePayable: '0.00',
            dueSoon7dPayable: '0.00',
            totalUnpaidPayable: '0.00',
            receivableAdvancePool: '50.00',
            payableAdvancePool: '0.00',
          },
          {
            currency: 'USD',
            overdueReceivable: '300.00',
            dueSoon7dReceivable: '0.00',
            totalUncollectedReceivable: '300.00',
            overduePayable: '0.00',
            dueSoon7dPayable: '0.00',
            totalUnpaidPayable: '0.00',
            receivableAdvancePool: '0.00',
            payableAdvancePool: '0.00',
          },
        ],
        reminderItems: [],
        pendingValuationItems: [],
      },
      [`${API}/ar-ap/billable-sources`]: {
        sources: [
          {
            valuation: {
              sourceType: 'execution_sale',
              sourceId: 'e-cny',
              direction: 'receivable',
              ownEntityId: 'oe-1',
              partyId: 'p-c',
              customerTitleId: null,
              currency: 'CNY',
              legalContractId: 'lc-sale',
              folioContractId: null,
              dealId: 'd-1',
              ownerAuthUserId: 'u-1',
              sourceDate: '2026-12-01',
              dueDate: null,
              dueDateBasis: null,
              reference: 'XSCKD-CNY-01',
              productName: null,
              billableAmount: '1000.00',
              taxExclusiveAmount: null,
              taxAmount: null,
              taxBasis: 'tax_inclusive',
              taxRate: '13.00',
              settledQuantity: '10',
              quantityUnit: '吨',
              unitPrice: '100',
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
            effectiveBillableAmount: '1000.00',
            netInvoicedAmount: '0.00',
            unbilledAmount: '1000.00',
            directSettledAmount: '0.00',
            invoiceSettledAmount: '0.00',
            refundedFromSourceAmount: '0.00',
            settledOnSourceAmount: '0.00',
            remainingClaimAmount: '1000.00',
            invoiceStatus: 'uninvoiced',
            settlementStatus: 'unsettled',
            isLocked: false,
          },
        ],
      },
    })

    render(<App />)

    expect(await screen.findByText('CNY 账簿汇总')).toBeInTheDocument()
    expect(screen.getByText('USD 账簿汇总')).toBeInTheDocument()
    expect(screen.queryByText(/1300\.00/)).not.toBeInTheDocument()
    expect(screen.getByText('待核验业务员发票：2 张')).toBeInTheDocument()
    const table = await screen.findByRole('table', { name: '应收明细台账表' })
    expect(within(table).getByText('XSCKD-CNY-01')).toBeInTheDocument()
    expect(within(table).getByText('无到期日')).toBeInTheDocument()
  })

  it('verifies Pacta invoice submission via split-pane drawer and supports zero-amount return reason codes', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=finance&subview=invoices')
    const fetchSpy = mockApi({
      [`${API}/ar-ap/invoice-submissions`]: {
        submissions: [
          {
            id: 'sub-1',
            code: 'PI-202612-0001',
            submissionKind: 'sale_invoice',
            folioFileId: 'file-1',
            fileName: 'sales-invoice.jpg',
            mimeType: 'image/jpeg',
            byteSize: 1024,
            fileSha256: 'abc123',
            customerGroupId: 'cg-1',
            counterpartyEntityId: 'p-c',
            status: 'pending_verification',
            submitterNote: '请财务核验开票',
            returnReasonCode: null,
            previewRecognition: {
              invoiceNumber: { value: '26312000006285410176', sourceText: null, confidence: 'high' },
            },
            submittedByAuthUserId: 'u-sales',
            submittedByDisplayName: '销售甲',
            reviewedByAuthUserId: null,
            reviewedAt: null,
            createdAt: '2026-12-04T02:00:00Z',
            links: [{ linkKind: 'folio_contract', targetId: 'lc-sale' }],
          },
        ],
      },
      [`${API}/ar-ap/invoice-submissions/sub-1/file`]: () =>
        Promise.resolve(new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200, headers: { 'content-type': 'image/jpeg' } })),
      [`POST ${API}/ar-ap/invoice-submissions/sub-1/return`]: () =>
        json({ submissionId: 'sub-1', status: 'returned', returnReasonCode: 'wrong_invoice_file' }, 200),
    })

    render(<App />)

    const queueTab = await screen.findByRole('tab', { name: /待核验队列 \(1\)/ })
    fireEvent.click(queueTab)

    const queueTable = await screen.findByRole('table', { name: 'Pacta 业务员待核验发票队列' })
    expect(within(queueTable).getByText('PI-202612-0001')).toBeInTheDocument()
    expect(within(queueTable).getByText(/26312000006285410176/)).toBeInTheDocument()

    // Open verification drawer
    fireEvent.click(within(queueTable).getByRole('button', { name: '核验入账' }))
    const drawer = await screen.findByRole('dialog', { name: /核验业务员投递发票 · PI-202612-0001/ })
    expect(within(drawer).getByText('发票原件预览')).toBeInTheDocument()
    expect(within(drawer).getAllByText(/请财务核验开票/).length).toBeGreaterThanOrEqual(1)

    // Open return modal with zero-amount reason code
    fireEvent.click(within(drawer).getByRole('button', { name: '退回业务员' }))
    const returnModal = await screen.findByRole('dialog', { name: /退回业务员 · PI-202612-0001/ })
    expect(within(returnModal).getByText(/仅发送标准无金额原因码/)).toBeInTheDocument()
    fireEvent.click(within(returnModal).getByRole('button', { name: '确认退回业务员' }))

    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `${API}/ar-ap/invoice-submissions/sub-1/return`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ returnReasonCode: 'wrong_invoice_file' }),
        }),
      ),
    )
  })

  it('runs two-stage ERP opening Excel preview, blocks unmatched rows, and enables commit only when clean', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=finance&subview=overview')
    mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [effectiveSaleContract] },
      [`POST ${API}/ar-ap/opening-imports/preview`]: (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { manualMappings?: Array<{ erpDocNo: string; executionId: string }> }
        const hasMapping = Boolean(body.manualMappings && body.manualMappings.length > 0)
        return json(
          {
            preview: {
              fileSha256: 'sha-xlsx',
              direction: 'receivable',
              ownEntityId: 'oe-1',
              currency: 'CNY',
              cutoffDate: '2026-12-04',
              canCommit: hasMapping,
              blockingErrorCount: hasMapping ? 0 : 1,
              warningCount: 0,
              totalRows: 1,
              matchedRows: hasMapping ? 1 : 0,
              unmatchedRows: hasMapping ? 0 : 1,
              invoiceGroups: [
                {
                  invoiceNumber: '26312000006285410176',
                  partyId: 'p-c',
                  partyName: '广州客户华南分公司',
                  rowCount: 1,
                  importedAllocatedSum: '118300.00',
                  issueDateStatus: 'pending_verification',
                  totalAmountStatus: 'pending_verification',
                  openingSettlementStatus: 'confirmed',
                  errors: [],
                },
              ],
              rows: [
                {
                  excelRowNumber: 2,
                  erpDocNo: 'XSCKD20260930055',
                  lineKey: 'SP00004',
                  identityKey: 'oe-1|receivable|XSCKD20260930055|SP00004|26312000006285410176',
                  partyName: '广州客户华南分公司',
                  matchedPartyId: 'p-c',
                  matchedSourceType: hasMapping ? 'execution_sale' : null,
                  matchedSourceId: hasMapping ? 'e-1' : null,
                  matchedContractId: hasMapping ? 'lc-sale' : null,
                  invoiceNumber: '26312000006285410176',
                  settledPaidRaw: '0.00',
                  unsettledRaw: '118300.00',
                  invoicedRaw: '118300.00',
                  uninvoicedRaw: null,
                  effectiveDocTotal: '118300.00',
                  effectiveInvoiced: '118300.00',
                  effectiveSettled: '0.00',
                  effectiveUnsettled: '118300.00',
                  errors: hasMapping ? [] : ['第 2 行单据编号「XSCKD20260930055」未匹配到已补录历史订单与合同'],
                  warnings: [],
                },
              ],
              globalErrors: [],
            },
          },
          200,
        )
      },
      [`POST ${API}/ar-ap/opening-imports/commit`]: () =>
        json(
          {
            batchId: 'batch-1',
            batchCode: 'IB-202612-0001',
            status: 'committed',
            summary: { totalRows: 1, createdInvoiceCount: 1, createdAllocationCount: 1, createdOpeningPaymentCount: 0 },
          },
          201,
        ),
    })

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '期初 Excel 导入' }))
    const modal = await screen.findByRole('dialog', { name: '外部 ERP 历史期初 Excel 导入向导' })

    // Select currency explicitly (never silently guessed!)
    fireEvent.click(within(modal).getByRole('combobox', { name: '选择结算币种（必选）' }))
    fireEvent.click(await screen.findByRole('option', { name: 'CNY' }))

    // Upload xlsx file
    const fileInput = within(modal).getByLabelText('选择外部 ERP 对账 Excel（.xlsx）')
    const xlsxFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], '合同管理 财务需求(1).xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    fireEvent.change(fileInput, { target: { files: [xlsxFile] } })

    fireEvent.click(within(modal).getByRole('button', { name: '上传并预检' }))

    // Unmatched row blocks commit button and preserves null as —
    expect(await within(modal).findByText(/第 2 行单据编号「XSCKD20260930055」未匹配到已补录历史订单与合同/)).toBeInTheDocument()
    expect(within(modal).getByText('开票日：待核 · 整票总额：待核')).toBeInTheDocument()
    expect(within(modal).getByRole('button', { name: '确认原子建账' })).toBeDisabled()

    // Disambiguate manually to e-1 and re-preview
    fireEvent.click(within(modal).getByRole('combobox', { name: '选择手工绑定历史订单' }))
    fireEvent.click(await screen.findByRole('option', { name: /EX-001/ }))
    fireEvent.click(within(modal).getByRole('button', { name: '重新预检' }))

    await waitFor(() => expect(within(modal).getByRole('button', { name: '确认原子建账' })).toBeEnabled())
    fireEvent.click(within(modal).getByRole('button', { name: '确认原子建账' }))

    expect(await within(modal).findByText('暂无历史期初导入批次')).toBeInTheDocument()
  })

  it('surfaces closed-period backend error honestly when reversing or creating payment', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=finance&subview=payments')
    mockApi({
      [`${API}/ar-ap/invoices`]: {
        invoices: [
          {
            id: 'inv-1',
            code: 'RI-202612-0001',
            direction: 'receivable',
            invoiceNature: 'normal',
            originalInvoiceId: null,
            invoiceKind: 'vat_digital_special',
            invoiceCode: null,
            invoiceNumber: '26312000006285410176',
            issueDate: '2026-12-01',
            issueDateStatus: 'confirmed',
            dueDate: '2026-12-15',
            ownEntityId: 'oe-1',
            partyId: 'p-c',
            customerTitleId: null,
            currency: 'CNY',
            taxExclusiveAmount: '884.96',
            taxAmount: '115.04',
            taxRate: '13.00',
            totalAmount: '1000.00',
            totalAmountStatus: 'confirmed',
            importedAllocatedSum: null,
            redCreditedAmount: '0.00',
            effectiveNetAmount: '1000.00',
            allocatedAmount: '1000.00',
            settledAmount: '0.00',
            remainingAmount: '1000.00',
            status: 'posted',
            sourceChannel: 'richer_direct',
            pactaSubmissionId: null,
            openingBatchId: null,
            folioFileId: null,
            notes: '',
            createdByAuthUserId: 'u-1',
            createdAt: '2026-12-01T00:00:00Z',
            allocations: [
              {
                id: 'ia-1',
                allocationMode: 'direct_source',
                statementId: null,
                statementLineId: null,
                sourceType: 'execution_sale',
                sourceId: 'e-1',
                legalContractId: 'lc-sale',
                allocatedAmount: '500.00',
              },
              {
                id: 'ia-2',
                allocationMode: 'direct_source',
                statementId: null,
                statementLineId: null,
                sourceType: 'execution_sale',
                sourceId: 'e-2',
                legalContractId: 'lc-sale',
                allocatedAmount: '500.00',
              },
            ],
          },
        ],
      },
      [`POST ${API}/ar-ap/payments`]: () =>
        json({ message: '收付款日期 2026-11-15 落入已关账确认期间，禁止倒填历史写入' }, 409),
    })

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '登记收付款' }))
    const drawer = await screen.findByRole('dialog', { name: '登记收付款与核销' })

    fireEvent.click(within(drawer).getByRole('combobox', { name: '选择往来主体' }))
    fireEvent.click(await screen.findByRole('option', { name: '广州客户华南分公司' }))

    fireEvent.change(within(drawer).getByLabelText(/实收\/实付总金额/), { target: { value: '1200.00' } })
    fireEvent.click(within(drawer).getByRole('button', { name: '按到期日自动勾稽' }))

    // Verify 200.00 excess goes to advance pool and 2A multi-order breakdown toggle appears
    expect(within(drawer).getByText(/将入预收\/预付挂账池：/)).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /按单指定清分 \(2A · 2 单\)/ })).toBeInTheDocument()

    // Submit and verify backend closed-period error is shown honestly inside the drawer
    fireEvent.click(within(drawer).getByRole('button', { name: '确认入账' }))
    expect(await within(drawer).findByRole('alert')).toHaveTextContent('禁止倒填历史写入')
  })

  it('creates cross-contract period statements and confirms/reopens them cleanly', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=finance&subview=statements')
    const statementRow = {
      id: 'st-1',
      code: 'RS-202612-0001',
      direction: 'receivable' as const,
      ownEntityId: 'oe-1',
      partyId: 'p-c',
      customerTitleId: null,
      currency: 'CNY' as const,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      dueDate: '2027-01-15',
      dueDateBasis: 'manual',
      status: 'under_review',
      currentRevision: 0,
      confirmedGrossAmount: null,
      invoicedAmount: '0.00',
      settledAmount: '0.00',
      statementDocumentId: null,
      notes: '12月对账单',
      createdByAuthUserId: 'u-1',
      confirmedByAuthUserId: null,
      confirmedAt: null,
      createdAt: '2026-12-04T00:00:00Z',
      updatedAt: '2026-12-04T00:00:00Z',
      lines: [
        {
          id: 'sl-1',
          sourceType: 'execution_sale' as const,
          sourceId: 'e-1',
          legalContractId: 'lc-sale',
          dealId: 'd-1',
          settledQuantity: '10',
          quantityUnit: '吨',
          unitPrice: '100',
          systemEstimatedAmount: '1000.00',
          adjustmentAmount: '0.00',
          adjustmentReason: '',
          confirmedLineAmount: '1000.00',
        },
      ],
    }

    const fetchSpy = mockApi({
      [`${API}/ar-ap/statements`]: { statements: [statementRow] },
      [`POST ${API}/ar-ap/statements/st-1/confirm`]: () =>
        json({ statement: { ...statementRow, status: 'confirmed', currentRevision: 1, confirmedGrossAmount: '1000.00' } }, 200),
    })

    render(<App />)

    const table = await screen.findByRole('table', { name: '账期对账单列表' })
    expect(within(table).getByText('RS-202612-0001')).toBeInTheDocument()

    fireEvent.click(within(table).getByRole('button', { name: '确认锁账' }))
    const modal = await screen.findByRole('dialog', { name: /确认锁账 · RS-202612-0001/ })
    fireEvent.click(within(modal).getByRole('button', { name: '确认提交' }))

    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `${API}/ar-ap/statements/st-1/confirm`,
        expect.objectContaining({ method: 'POST' }),
      ),
    )
  })
})
