import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as browserTransport from '@trada/shared/browserTransport'
import { api } from './api'
import { clearAllPactaCaches } from './dataCache'
import { InvoiceSubmissionsPage } from './components/InvoiceSubmissionsPage'
import type {
  PactaActor,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaInvoiceSubmission,
} from './types'

const salesActor: PactaActor = {
  authUserId: 'sales-a',
  username: 'sales-a',
  displayName: '业务员A',
  isPlatformAdmin: false,
  role: 'dispatcher',
  customerGroupIds: ['grp-a'],
  phone: '13800000001',
  permissionKeys: [
    'pacta.fulfillment.read',
    'pacta.fulfillment.write',
    'pacta.contracts.read',
    'pacta.contracts.write',
    'pacta.invoices.submit',
  ],
}

const sampleContracts: PactaContractSummary[] = [
  {
    contractId: 'fc-1',
    code: 'FC-000001',
    title: '顺新晖销售合同',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'grp-a',
    customerGroupName: '顺新晖集团',
    parentContractId: null,
    effectiveDate: '2026-09-01',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-1'],
    ownEntityNames: ['广荟食品有限公司'],
    counterpartyEntityIds: ['cust-1'],
    counterpartyEntityNames: ['顺新晖（东莞）供应链管理有限公司'],
    dealId: null,
    dealCode: null,
    dealName: null,
    productProgress: [],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
  },
]

const sampleBatches: PactaDispatchBatch[] = [
  {
    id: 'batch-1',
    code: 'PD-000126',
    sourceKind: 'pacta_native',
    sourceExportKey: null,
    exportRevision: 1,
    businessType: 'normal_trade',
    attributionStatus: 'matched',
    attributionReason: null,
    fulfillmentStatus: 'received',
    revisionAlert: null,
    customerGroupId: 'grp-a',
    customerGroupName: '顺新晖集团',
    customerEntityId: 'cust-1',
    customerEntityName: '顺新晖（东莞）供应链管理有限公司',
    receivingCompanyName: '顺新晖东莞仓',
    upstreamEntityId: null,
    upstreamEntityName: null,
    pickupServiceEntityId: null,
    deliveryServiceEntityId: null,
    shipFromWarehouseId: null,
    shipFromWarehouseName: '上海港仓',
    shipFromWarehouseKind: 'xsy_port_warehouse',
    shipFromWarehouseRaw: null,
    shipToLocationId: null,
    shipToLocationName: '东莞仓',
    shipToWarehouseRaw: null,
    destinationCity: '东莞',
    receiverName: null,
    receiverPhone: null,
    receiverAddress: null,
    customerReceivingTime: null,
    orderDate: '2026-10-01',
    fillDate: null,
    pickupDate: '2026-10-01',
    shippingDate: '2026-10-01',
    arrivalDate: '2026-10-02',
    actualReceivedDate: '2026-10-02',
    rawUpstreamContractNumber: null,
    rawDownstreamContractNumber: null,
    notes: null,
    createdAt: '2026-10-01T02:00:00.000Z',
    updatedAt: '2026-10-02T02:00:00.000Z',
    vehicles: [],
    lines: [
      {
        id: 'line-1',
        lineNo: 1,
        vehicleGroupId: null,
        vehicleCode: null,
        vehicleNumber: null,
        productId: 'prod-1',
        productCode: 'SP00004',
        productName: '牛油',
        productSpec: '25kg/箱',
        packageUnit: '箱',
        unitWeightKg: 25,
        orderedBoxQty: 200,
        orderedQtyTon: 5,
        pickupBoxQty: 200,
        pickupQtyTon: 5,
        pickupStatus: 'picked_up',
        receivedBoxQty: 200,
        receivedQtyTon: 5,
        varianceBoxQty: 0,
        varianceReason: null,
        receiptStatus: 'received',
        batchText: null,
        pickupNotes: null,
        deliveryNotes: null,
        allocations: [],
        financeStatus: {
          receivable: {
            reconciliationStatus: 'reconciled',
            invoiceStatus: 'uninvoiced',
            settlementStatus: 'unsettled',
            isLocked: true,
            updatedAt: '2026-10-05T00:00:00.000Z',
          },
          payable: null,
        },
      },
    ],
    documents: [],
  },
]

const sampleSubmissions: PactaInvoiceSubmission[] = [
  {
    id: 'sub-pending',
    code: 'PI-000001',
    submissionKind: 'sale_invoice',
    fileName: '销项全电发票1.pdf',
    mimeType: 'application/pdf',
    byteSize: 4096,
    fileSha256: 'sha-1',
    customerGroupId: 'grp-a',
    counterpartyEntityId: 'cust-1',
    status: 'pending_verification',
    submitterNote: '首批月结发票',
    returnReasonCode: null,
    returnReasonLabel: null,
    previewRecognition: {
      invoiceKind: { value: 'vat_digital_special', sourceText: null, confidence: 'high' },
      invoiceCode: { value: null, sourceText: null, confidence: 'low' },
      invoiceNumber: { value: '26312000006285410176', sourceText: null, confidence: 'high' },
      issueDate: { value: '2026-10-01', sourceText: null, confidence: 'high' },
      sellerName: { value: '广荟食品有限公司', sourceText: null, confidence: 'high' },
      sellerTaxId: { value: '91310000111111111A', sourceText: null, confidence: 'high' },
      buyerName: { value: '顺新晖（东莞）供应链管理有限公司', sourceText: null, confidence: 'high' },
      buyerTaxId: { value: '91441900222222222B', sourceText: null, confidence: 'high' },
      warnings: [],
      provider: 'qwen',
      model: 'qwen3.8-max',
    },
    submittedByAuthUserId: 'sales-a',
    submittedByDisplayName: '业务员A',
    reviewedAt: null,
    createdAt: '2026-10-03T02:00:00.000Z',
    updatedAt: '2026-10-03T02:00:00.000Z',
    links: [{ linkKind: 'fulfillment_line', targetId: 'line-1' }],
  },
  {
    id: 'sub-returned',
    code: 'PI-000002',
    submissionKind: 'purchase_invoice',
    fileName: '采购进项票2.png',
    mimeType: 'image/png',
    byteSize: 2048,
    fileSha256: 'sha-2',
    customerGroupId: 'grp-a',
    counterpartyEntityId: 'cust-1',
    status: 'returned',
    submitterNote: '',
    returnReasonCode: 'wrong_counterparty',
    returnReasonLabel: '票面购销主体与关联业务不符',
    previewRecognition: null,
    submittedByAuthUserId: 'sales-a',
    submittedByDisplayName: '业务员A',
    reviewedAt: '2026-10-04T02:00:00.000Z',
    createdAt: '2026-10-03T04:00:00.000Z',
    updatedAt: '2026-10-04T02:00:00.000Z',
    links: [{ linkKind: 'folio_contract', targetId: 'fc-1' }],
  },
]

describe('InvoiceSubmissionsPage (1B zero-amount AI recognition, P0-1, readonly preview)', () => {
  beforeEach(() => {
    clearAllPactaCaches()
    vi.restoreAllMocks()
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: sampleContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: sampleBatches })
  })

  afterEach(() => {
    cleanup()
    clearAllPactaCaches()
    vi.restoreAllMocks()
  })

  it('1B: uploads invoice, triggers AI recognition preview strictly stripped of amounts, selects order link, and submits', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listInvoiceSubmissions').mockResolvedValue({ submissions: [] })
    const previewSpy = vi.spyOn(api, 'previewRecognizeInvoice').mockResolvedValue({
      preview: {
        invoiceKind: { value: 'vat_digital_special', sourceText: null, confidence: 'high' },
        invoiceCode: { value: null, sourceText: null, confidence: 'low' },
        invoiceNumber: { value: '26312000006285410176', sourceText: null, confidence: 'high' },
        issueDate: { value: '2026-10-01', sourceText: null, confidence: 'high' },
        sellerName: { value: '广荟食品有限公司', sourceText: null, confidence: 'high' },
        sellerTaxId: { value: '91310000111111111A', sourceText: null, confidence: 'high' },
        buyerName: { value: '顺新晖（东莞）供应链管理有限公司', sourceText: null, confidence: 'high' },
        buyerTaxId: { value: '91441900222222222B', sourceText: null, confidence: 'high' },
        // Simulate hostile extra financial keys to prove client allowlist strips them too
        ...({ totalAmount: '829068.40', taxAmount: '95380.17', unitPrice: '192.00' } as Record<string, unknown>),
        warnings: [],
        provider: 'qwen',
        model: 'qwen3.8-max',
      } as never,
      fileSha256: 'abc123',
      duplicateWarning: null,
      fallbackToManual: false,
      warning: null,
    })

    const createdSub: PactaInvoiceSubmission = {
      ...sampleSubmissions[0]!,
      id: 'sub-new',
      code: 'PI-000003',
    }
    const createSpy = vi.spyOn(api, 'createInvoiceSubmission').mockResolvedValue({ submission: createdSub })

    const { container } = render(<InvoiceSubmissionsPage actor={salesActor} />)

    const uploadInput = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(uploadInput).toBeTruthy()
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'invoice.pdf', {
      type: 'application/pdf',
    })
    await user.upload(uploadInput, file)

    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(1)
    })

    const previewCard = await screen.findByLabelText('1B 无金额识票核对结果')
    expect(within(previewCard).getByText('26312000006285410176')).toBeInTheDocument()
    expect(within(previewCard).getByText('2026-10-01')).toBeInTheDocument()
    expect(within(previewCard).getByText('广荟食品有限公司')).toBeInTheDocument()
    expect(within(previewCard).getByText('顺新晖（东莞）供应链管理有限公司')).toBeInTheDocument()

    // Strict zero-amount assertion in DOM
    expect(previewCard.textContent).not.toMatch(/829068|95380|192\.00|totalAmount|taxAmount|单价|税额|价税合计|[¥￥$]/i)

    // Select an order line
    const orderCheckbox = await screen.findByRole('checkbox', { name: /关联 PD-000126 牛油/ })
    await user.click(orderCheckbox)

    const submitBtn = screen.getByRole('button', { name: '提交财务核验' })
    expect(submitBtn).toBeEnabled()
    await user.click(submitBtn)

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1)
    })
    const sentPayload = createSpy.mock.calls[0]![0]!
    expect(sentPayload.submissionKind).toBe('sale_invoice')
    expect(sentPayload.links).toEqual([{ linkKind: 'fulfillment_line', targetId: 'line-1' }])
    const payloadStr = JSON.stringify(sentPayload)
    expect(payloadStr).not.toMatch(/totalAmount|taxAmount|unitPrice|829068|95380|margin|currency/i)
  })

  it('blocks submission when duplicate active SHA-256 warning is returned', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listInvoiceSubmissions').mockResolvedValue({ submissions: [] })
    vi.spyOn(api, 'previewRecognizeInvoice').mockResolvedValue({
      preview: null,
      fileSha256: 'dup-sha',
      duplicateWarning: '该发票文件已存在活跃投递记录（PI-000001），请勿重复提交',
      fallbackToManual: false,
      warning: null,
    })

    const { container } = render(<InvoiceSubmissionsPage actor={salesActor} />)
    const uploadInput = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'dup.png', { type: 'image/png' })
    await user.upload(uploadInput, file)

    expect(await screen.findByText(/PI-000001.*请勿重复提交/)).toBeInTheDocument()
    await user.click(await screen.findByRole('checkbox', { name: /关联 PD-000126 牛油/ }))
    expect(screen.getByRole('button', { name: '提交财务核验' })).toBeDisabled()
  })

  it('shows own submission records with zero-amount return reason, and supports withdraw & resubmit', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listInvoiceSubmissions').mockResolvedValue({ submissions: sampleSubmissions })
    const withdrawSpy = vi.spyOn(api, 'withdrawInvoiceSubmission').mockResolvedValue({
      submission: { ...sampleSubmissions[0]!, status: 'withdrawn' },
    })
    const resubmitSpy = vi.spyOn(api, 'resubmitInvoiceSubmission').mockResolvedValue({
      submission: { ...sampleSubmissions[1]!, status: 'pending_verification', returnReasonCode: null, returnReasonLabel: null },
    })

    render(<InvoiceSubmissionsPage actor={salesActor} />)

    const pendingRow = (await screen.findByText('PI-000001')).closest('tr') as HTMLElement
    const returnedRow = screen.getByText('PI-000002').closest('tr') as HTMLElement
    expect(within(pendingRow).getByText('待财务核验')).toBeInTheDocument()
    expect(within(returnedRow).getByText('已退回')).toBeInTheDocument()
    expect(within(returnedRow).getByText('票面购销主体与关联业务不符')).toBeInTheDocument()

    // Withdraw pending submission
    await user.click(within(pendingRow).getByRole('button', { name: '撤回' }))
    await user.click(await screen.findByRole('button', { name: '确认撤回' }))

    await waitFor(() => {
      expect(withdrawSpy).toHaveBeenCalledWith('sub-pending')
    })

    // Resubmit returned submission
    await user.click(within(returnedRow).getByRole('button', { name: '重新提交' }))

    const dialog = await screen.findByRole('dialog', { name: /重新提交发票 · PI-000002/ })
    expect(within(dialog).getByText(/退回原因：票面购销主体与关联业务不符/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '重新提交核验' }))

    await waitFor(() => {
      expect(resubmitSpy).toHaveBeenCalledWith(
        'sub-returned',
        expect.objectContaining({
          links: [{ linkKind: 'folio_contract', targetId: 'fc-1' }],
        }),
      )
    })
  })

  it('disables upload, submit, withdraw, and resubmit during passauth_readonly_preview or when missing pacta.invoices.submit', async () => {
    vi.spyOn(browserTransport, 'isReadOnlyPreviewActive').mockReturnValue(true)
    vi.spyOn(api, 'listInvoiceSubmissions').mockResolvedValue({ submissions: sampleSubmissions })

    const { container, rerender } = render(<InvoiceSubmissionsPage actor={salesActor} />)

    expect(await screen.findByText(/只读模拟期间仅可查看本人历史投递状态/)).toBeInTheDocument()
    expect(container.querySelector('input[type="file"]')).toBeDisabled()
    expect(screen.getByRole('button', { name: '提交财务核验' })).toBeDisabled()
    const pendingRow = await screen.findByText('PI-000001')
    expect(within(pendingRow.closest('tr') as HTMLElement).getByRole('button', { name: '撤回' })).toBeDisabled()
    const returnedRow = screen.getByText('PI-000002').closest('tr') as HTMLElement
    expect(within(returnedRow).getByRole('button', { name: '重新提交' })).toBeDisabled()

    // Now test missing permission when not in readonly preview
    vi.spyOn(browserTransport, 'isReadOnlyPreviewActive').mockReturnValue(false)
    rerender(
      <InvoiceSubmissionsPage
        actor={{ ...salesActor, permissionKeys: ['pacta.contracts.read', 'pacta.fulfillment.read'] }}
      />,
    )
    expect(await screen.findByText(/未授予「发票单据：上传与提交核验」权限/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提交财务核验' })).toBeDisabled()
  })
})
