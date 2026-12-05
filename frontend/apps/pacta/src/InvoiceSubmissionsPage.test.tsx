import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as browserTransport from '@trada/shared/browserTransport'
import { api, ApiError } from './api'
import { clearAllPactaCaches } from './dataCache'
import { InvoiceSubmissionModal } from './components/InvoiceSubmissionModal'
import { InvoiceSubmissionsPage } from './components/InvoiceSubmissionsPage'
import type {
  PactaActor,
  PactaBusinessExpenseView,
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
    dealId: 'deal-1',
    dealCode: 'DL-000001',
    dealName: '顺新晖贸易归组',
    productProgress: [],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
  },
  {
    contractId: 'fc-2',
    code: 'FC-000002',
    title: '恒冷采购合同',
    contractKind: 'purchase',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'grp-b',
    customerGroupName: '恒冷集团',
    parentContractId: null,
    effectiveDate: '2026-09-01',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-1'],
    ownEntityNames: ['广荟食品有限公司'],
    counterpartyEntityIds: ['sup-2'],
    counterpartyEntityNames: ['恒冷供应链科技有限公司'],
    dealId: null,
    dealCode: null,
    dealName: null,
    productProgress: [],
    orders: [
      {
        allocationId: 'alloc-2',
        fulfillmentLineId: 'line-2',
        dispatchBatchId: 'batch-2',
        batchCode: 'PD-000201',
        sourceKind: 'pacta_native',
        businessType: 'normal_trade',
        fulfillmentStatus: 'received',
        attributionStatus: 'matched',
        pickupStatus: 'picked_up',
        receiptStatus: 'received',
        contractDirection: 'purchase',
        allocationMode: 'single',
        splitSequence: 0,
        allocationStatus: 'confirmed',
        productId: 'prod-2',
        productCode: 'SP00008',
        productName: '淡奶油',
        productSpec: '10kg/箱',
        packageUnit: '箱',
        unitWeightKg: 10,
        customerGroupName: '恒冷集团',
        counterpartyName: '恒冷供应链科技有限公司',
        receivingCompanyName: '广荟上海仓',
        shipFromWarehouseName: '天津港仓',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        shipToLocationName: '上海仓',
        destinationCity: '上海',
        vehicleGroupCode: null,
        vehicleNumber: null,
        orderDate: '2026-10-02',
        pickupDate: '2026-10-02',
        shippingDate: '2026-10-02',
        arrivalDate: '2026-10-03',
        actualReceivedDate: '2026-10-03',
        allocatedOrderedBoxQty: 150,
        allocatedOrderedQtyTon: 1.5,
        allocatedPickupBoxQty: 150,
        allocatedPickupQtyTon: 1.5,
        allocatedReceivedBoxQty: 150,
        allocatedReceivedQtyTon: 1.5,
        varianceBoxQty: 0,
        varianceReason: null,
        varianceDisposition: 'keep_open',
        documentCount: 0,
        notes: null,
      },
    ],
    summary: { totalOrderLines: 1, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 1 },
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

const sampleExpenses: PactaBusinessExpenseView[] = [
  {
    id: 'exp-1',
    code: 'BC-000001',
    referenceNo: 'HY-01',
    costType: 'freight',
    label: '华东干线冷链运费',
    allocationScope: 'order_allocated',
    allocationBasis: 'auto_tonnage',
    borneBy: 'company',
    currency: 'CNY',
    dealId: 'deal-1',
    dealName: '顺新晖贸易归组',
    ownEntityId: 'own-1',
    ownEntityName: '广荟食品有限公司',
    payeePartyId: 'carrier-1',
    payeePartyName: '顺丰冷运有限公司',
    periodStart: null,
    periodEnd: null,
    expectedPaymentDate: null,
    externalTonnageNote: null,
    notes: '',
    status: 'actual',
    grossAmount: '3200.00',
    externalSharedTonnage: null,
    externalSharedAmount: null,
    estimatedAmount: '3000.00',
    actualAmount: '3200.00',
    offsetAmount: '0.00',
    effectiveAmount: '3200.00',
    scopedAllocatedTotal: '3200.00',
    orderAllocations: [
      {
        id: 'oa-1',
        dispatchBatchId: 'batch-1',
        batchCode: 'PD-000126',
        fulfillmentLineId: 'line-1',
        productName: '牛油',
        customerGroupId: 'grp-a',
        weightTon: '5.0000',
        weightSource: 'received',
        allocatedAmount: '3200.00',
        isManualOverride: false,
      },
    ],
    contracts: [
      {
        legalContractId: 'lc-1',
        folioContractId: 'fc-1',
        contractNumber: 'FC-000001',
        title: '顺新晖销售合同',
        customerGroupId: 'grp-a',
      },
    ],
    financeStatus: {
      reconciliationStatus: 'unreconciled',
      invoiceStatus: 'uninvoiced',
      settlementStatus: 'unsettled',
      isLocked: false,
    },
    isScopeTruncated: false,
    canEdit: true,
    editBlockedReason: null,
    createdAt: '2026-10-03T00:00:00Z',
    updatedAt: '2026-10-03T00:00:00Z',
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

describe('InvoiceSubmissionsPage (per-invoice cards, batch upload, contract-order auto-linking, zero-amount)', () => {
  beforeEach(() => {
    clearAllPactaCaches()
    vi.restoreAllMocks()
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: sampleContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: sampleBatches })
    vi.spyOn(api, 'listBusinessExpenses').mockResolvedValue({ items: sampleExpenses })
  })

  afterEach(() => {
    cleanup()
    clearAllPactaCaches()
    vi.restoreAllMocks()
  })

  it('1B: uploads invoice into a card, prioritizes AI-matched counterparty, selects order link, and submits without amounts', async () => {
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
    expect(uploadInput.multiple).toBe(true)

    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'invoice.pdf', {
      type: 'application/pdf',
    })
    await user.upload(uploadInput, file)

    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(1)
    })

    const card = await screen.findByRole('article', { name: '发票卡片 invoice.pdf' })
    const previewCard = await within(card).findByLabelText('1B 无金额识票核对结果')
    expect(within(previewCard).getByText('26312000006285410176')).toBeInTheDocument()
    expect(within(previewCard).getByText('2026-10-01')).toBeInTheDocument()
    expect(within(previewCard).getByText('广荟食品有限公司')).toBeInTheDocument()
    expect(within(previewCard).getByText('顺新晖（东莞）供应链管理有限公司')).toBeInTheDocument()

    // Strict zero-amount assertion in DOM
    expect(previewCard.textContent).not.toMatch(/829068|95380|192\.00|totalAmount|taxAmount|单价|税额|价税合计|[¥￥$]/i)

    // AI quick-picks should recommend counterparty-matched FC-000001 and PD-000126
    const aiPicks = within(card).getByLabelText('AI 往来方匹配推荐')
    expect(within(aiPicks).getByText(/\+ 合同 FC-000001/)).toBeInTheDocument()
    expect(within(aiPicks).getByText(/\+ 订单 PD-000126/)).toBeInTheDocument()

    // No segmented category tabs should exist
    expect(within(card).queryByText('订单与批次')).not.toBeInTheDocument()
    expect(within(card).queryByText('运输车次')).not.toBeInTheDocument()

    // Open associative search inside card and select standalone order PD-000126
    const searchInput = within(card).getByRole('searchbox', { name: '搜索关联合同或订单' })
    await user.click(searchInput)
    const orderCheckbox = await within(card).findByRole('checkbox', { name: /关联 PD-000126 牛油/ })
    await user.click(orderCheckbox)

    const submitBtn = within(card).getByRole('button', { name: '提交财务核验' })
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

    expect(await within(card).findByText('已提交 · PI-000003')).toBeInTheDocument()
  })

  it('auto-associates parent contract when selecting an order, and supports expanding orders under a selected contract', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listInvoiceSubmissions').mockResolvedValue({ submissions: [] })
    vi.spyOn(api, 'previewRecognizeInvoice').mockResolvedValue({
      preview: null,
      fileSha256: 'sha-order-contract',
      duplicateWarning: null,
      fallbackToManual: false,
      warning: null,
    })
    const createSpy = vi.spyOn(api, 'createInvoiceSubmission').mockResolvedValue({
      submission: { ...sampleSubmissions[0]!, id: 'sub-linked', code: 'PI-000010' },
    })

    const { container } = render(<InvoiceSubmissionsPage actor={salesActor} />)
    const uploadInput = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'purchase.pdf', { type: 'application/pdf' })
    await user.upload(uploadInput, file)

    const card = await screen.findByRole('article', { name: '发票卡片 purchase.pdf' })
    await user.click(within(card).getByText('采购收票'))

    // Search for order PD-000201 (which belongs to FC-000002)
    const searchInput = within(card).getByRole('searchbox', { name: '搜索关联合同或订单' })
    await user.type(searchInput, 'PD-000201')
    await user.click(await within(card).findByRole('checkbox', { name: /关联 PD-000201 淡奶油/ }))

    // Selected hierarchy automatically renders FC-000002 -> PD-000201
    const selectedTree = within(card).getByLabelText('已选关联对象')
    expect(within(selectedTree).getByText(/FC-000002 · 恒冷采购合同/)).toBeInTheDocument()
    const childGroup = within(selectedTree).getByLabelText('合同 FC-000002 旗下已选订单')
    expect(within(childGroup).getByText(/PD-000201 · 淡奶油/)).toBeInTheDocument()

    // Unchecking PD-000201 also clears the auto-associated FC-000002
    await user.click(within(selectedTree).getByRole('button', { name: '移除关联订单 PD-000201 淡奶油' }))
    expect(within(card).queryByLabelText('已选关联对象')).not.toBeInTheDocument()

    // Now select contract FC-000002 first, expand its orders inline, and submit whole or child order
    await user.clear(searchInput)
    await user.type(searchInput, 'FC-000002')
    await user.click(await within(card).findByRole('checkbox', { name: /关联合同 FC-000002 恒冷采购合同/ }))
    const treeAfterContract = within(card).getByLabelText('已选关联对象')
    expect(within(treeAfterContract).getByText('整份合同')).toBeInTheDocument()

    // Expand orders directly on selected contract FC-000002 and check PD-000201
    await user.click(within(treeAfterContract).getByRole('button', { name: /展开订单 \(1\)/ }))
    await user.click(await within(treeAfterContract).findByRole('checkbox', { name: /勾选合同内订单 PD-000201 淡奶油/ }))

    await user.click(within(card).getByRole('button', { name: '提交财务核验' }))
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1)
    })
    expect(createSpy.mock.calls[0]![0]).toMatchObject({
      submissionKind: 'purchase_invoice',
      links: [
        { linkKind: 'folio_contract', targetId: 'fc-2' },
        { linkKind: 'fulfillment_line', targetId: 'line-2' },
      ],
    })
  })

  it('supports batch multi-file upload, per-card AI recognition, partial failure recovery, and expense linking', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listInvoiceSubmissions').mockResolvedValue({ submissions: [] })
    vi.spyOn(api, 'previewRecognizeInvoice').mockImplementation(async (input) => ({
      preview: {
        invoiceKind: { value: 'vat_digital_special', sourceText: null, confidence: 'high' },
        invoiceCode: { value: null, sourceText: null, confidence: 'low' },
        invoiceNumber: { value: input.fileName === 'inv-a.pdf' ? 'INV-A001' : 'INV-B002', sourceText: null, confidence: 'high' },
        issueDate: { value: '2026-10-05', sourceText: null, confidence: 'high' },
        sellerName: { value: input.fileName === 'inv-b.png' ? '顺丰冷运有限公司' : '广荟食品有限公司', sourceText: null, confidence: 'high' },
        sellerTaxId: { value: null, sourceText: null, confidence: 'low' },
        buyerName: { value: input.fileName === 'inv-a.pdf' ? '顺新晖（东莞）供应链管理有限公司' : '广荟食品有限公司', sourceText: null, confidence: 'high' },
        buyerTaxId: { value: null, sourceText: null, confidence: 'low' },
        warnings: [],
        provider: 'qwen',
        model: 'qwen3.8-max',
      },
      fileSha256: `sha-${input.fileName}`,
      duplicateWarning: null,
      fallbackToManual: false,
      warning: null,
    }))

    let callNum = 0
    const createSpy = vi.spyOn(api, 'createInvoiceSubmission').mockImplementation(async (input) => {
      callNum += 1
      if (input.fileName === 'inv-b.png' && callNum === 2) {
        throw new ApiError('模拟费用发票暂存冲突，请调整后重提', 409)
      }
      return {
        submission: {
          ...sampleSubmissions[0]!,
          id: `sub-batch-${callNum}`,
          code: `PI-00010${callNum}`,
          fileName: input.fileName,
          submissionKind: input.submissionKind,
          links: input.links,
        },
      }
    })

    const { container } = render(<InvoiceSubmissionsPage actor={salesActor} />)
    const uploadInput = container.querySelector('input[type="file"]') as HTMLInputElement

    const fileA = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x31])], 'inv-a.pdf', { type: 'application/pdf' })
    const fileB = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x32])], 'inv-b.png', { type: 'image/png' })
    await user.upload(uploadInput, [fileA, fileB])

    const cardA = await screen.findByRole('article', { name: '发票卡片 inv-a.pdf' })
    const cardB = await screen.findByRole('article', { name: '发票卡片 inv-b.png' })

    // Card A: pick AI-recommended contract FC-000001
    await waitFor(() => {
      expect(within(cardA).getByText('INV-A001')).toBeInTheDocument()
    })
    await user.click(within(cardA).getByRole('button', { name: /\+ 合同 FC-000001/ }))

    // Card B: switch to 费用收票 -> directly associates BC-000001 with contract/order attribution and zero amounts
    await user.click(within(cardB).getByText('费用收票'))
    const expSearch = within(cardB).getByRole('searchbox', { name: '搜索业务费用单' })
    await user.click(expSearch)
    await user.click(await within(cardB).findByRole('checkbox', { name: /关联 BC-000001 华东干线冷链运费/ }))
    expect(cardB.textContent).not.toMatch(/3,?200\.00/)

    // Batch submit all ready cards
    const batchBtn = screen.getByRole('button', { name: '批量提交全部就绪发票 (2)' })
    await user.click(batchBtn)

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(2)
    })

    // Card A succeeded, Card B failed and stays editable in-place
    expect(await within(cardA).findByText('已提交 · PI-000101')).toBeInTheDocument()
    expect(await within(cardB).findByText('模拟费用发票暂存冲突，请调整后重提')).toBeInTheDocument()
    expect(within(cardB).getByText('提交失败')).toBeInTheDocument()

    // Retry Card B in-place
    await user.click(within(cardB).getByRole('button', { name: '提交此张' }))
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(3)
    })
    expect(await within(cardB).findByText('已提交 · PI-000103')).toBeInTheDocument()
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
    const card = await screen.findByRole('article', { name: '发票卡片 dup.png' })
    await user.click(within(card).getByRole('searchbox', { name: '搜索关联合同或订单' }))
    await user.click(await within(card).findByRole('checkbox', { name: /关联 PD-000126 牛油/ }))
    expect(within(card).getByRole('button', { name: '提交财务核验' })).toBeDisabled()
  })

  it('pre-fills both order and its corresponding contract in InvoiceSubmissionModal shortcut', async () => {
    render(
      <InvoiceSubmissionModal
        request={{
          mode: 'create',
          title: '提交关联发票 · PD-000201',
          initialKind: 'purchase_invoice',
          initialLinks: [{ linkKind: 'fulfillment_line', targetId: 'line-2' }],
        }}
        actor={salesActor}
        contracts={sampleContracts}
        batches={sampleBatches}
        expenses={sampleExpenses}
        onClose={vi.fn()}
        onSubmitted={vi.fn()}
      />,
    )

    const modal = await screen.findByRole('dialog', { name: '提交关联发票 · PD-000201' })
    const tree = within(modal).getByLabelText('已选关联对象')
    expect(within(tree).getByText(/FC-000002 · 恒冷采购合同/)).toBeInTheDocument()
    expect(within(tree).getByText(/PD-000201 · 淡奶油/)).toBeInTheDocument()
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
    expect(container.querySelector('input[type="file"]')).toBeDisabled()
  })

  it('[TRADA-40] shows contract deal tag in InvoiceLinkSelector hierarchy & dropdown when grouped, omits placeholder when ungrouped, and maintains zero-amount isolation', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listInvoiceSubmissions').mockResolvedValue({ submissions: [] })
    vi.spyOn(api, 'previewRecognizeInvoice').mockResolvedValue({
      preview: null,
      fileSha256: 'sha-deal-tag',
      duplicateWarning: null,
      fallbackToManual: false,
      warning: null,
    })

    const { container } = render(<InvoiceSubmissionsPage actor={salesActor} />)
    const uploadInput = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'deal-link.pdf', { type: 'application/pdf' })
    await user.upload(uploadInput, file)

    const card = await screen.findByRole('article', { name: '发票卡片 deal-link.pdf' })
    const searchInput = within(card).getByRole('searchbox', { name: '搜索关联合同或订单' })
    await user.click(searchInput)

    // FC-000001 has dealName '顺新晖贸易归组' -> displayed in dropdown; FC-000002 is ungrouped -> no redundant placeholder
    const dropdown = within(card).getByRole('region', { name: '合同与订单联想候选' })
    expect(within(dropdown).getByText('归组 · 顺新晖贸易归组')).toBeInTheDocument()
    expect(within(dropdown).queryByText('未归组')).not.toBeInTheDocument()

    await user.click(within(dropdown).getByRole('checkbox', { name: /关联合同 FC-000001/ }))
    await user.click(within(dropdown).getByRole('checkbox', { name: /关联合同 FC-000002/ }))

    const tree = within(card).getByLabelText('已选关联对象')
    expect(within(tree).getByText('归组 · 顺新晖贸易归组')).toBeInTheDocument()
    expect(within(tree).queryByText('未归组')).not.toBeInTheDocument()
    expect(card.textContent).not.toMatch(/3,?200\.00|[¥￥$]/)
  })
})
