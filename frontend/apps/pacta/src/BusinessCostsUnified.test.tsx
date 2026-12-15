import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { CostsVariancesPage } from './components/CostsVariancesPage'
import { InvoiceSubmissionComposer } from './components/InvoiceSubmissionComposer'
import { OrdersPage } from './components/OrdersPage'
import { clearAllPactaCaches } from './dataCache'
import type {
  PactaActor,
  PactaBusinessExpenseView,
  PactaCatalog,
  PactaContractSummary,
  PactaDispatchBatch,
} from './types'
import { computeBusinessCostPreview, type BusinessCostOrderCandidate } from './utils/businessExpense'

const fullActor: PactaActor = {
  authUserId: 'user-1',
  username: 'dispatcher-1',
  displayName: '调度员',
  isPlatformAdmin: false,
  role: 'dispatcher',
  customerGroupIds: ['grp-zx'],
  phone: '13800000000',
  permissionKeys: [
    'pacta.contracts.read',
    'pacta.contracts.write',
    'pacta.fulfillment.read',
    'pacta.fulfillment.write',
    'pacta.invoices.submit',
  ],
}

const ownEntityItem = {
  id: 'own-hw',
  code: 'FE-000001',
  name: '恒伟实创（上海）有限公司',
  shortName: '恒伟实创',
  usage: ['我方主体'],
  roles: [],
  groupIds: [],
}
const custEntityItem = {
  id: 'cust-1',
  code: 'FE-000002',
  name: '上海正新食品有限公司',
  shortName: '上海正新',
  usage: ['往来主体'],
  roles: ['客户'],
  groupIds: ['grp-zx'],
}
const supEntityItem = {
  id: 'sup-1',
  code: 'FE-000003',
  name: '南侨食品集团',
  shortName: '南侨食品',
  usage: ['往来主体'],
  roles: ['供应商'],
  groupIds: ['grp-zx'],
}
const carrierEntityItem = {
  id: 'carrier-1',
  code: 'FE-000004',
  name: '顺丰冷运有限公司',
  shortName: '顺丰冷运',
  usage: ['往来主体'],
  roles: ['服务商'],
  groupIds: [],
}

const sampleCatalog: PactaCatalog = {
  groups: [{ id: 'grp-zx', code: 'FG-000001', name: '正新集团' }],
  entities: [ownEntityItem, custEntityItem, supEntityItem, carrierEntityItem],
  serviceCompanies: [ownEntityItem],
  customers: [custEntityItem],
  upstreamCompanies: [supEntityItem],
  products: [],
  locations: [],
  shipFromWarehouses: [],
  receivingWarehouses: [],
}

const sampleContracts: PactaContractSummary[] = [
  {
    contractId: 'c-1',
    code: 'FC-000001',
    title: '正新销售合同 XS-01',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'grp-zx',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-06-01',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-hw'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['cust-1'],
    counterpartyEntityNames: ['上海正新'],
    dealId: 'deal-1',
    dealCode: 'DL-2026-001',
    dealName: '正新薯条归组',
    productProgress: [],
    orders: [],
    summary: { totalOrderLines: 1, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 1 },
  },
]

const sampleBatches: PactaDispatchBatch[] = [
  {
    id: 'b-1',
    code: 'PD-000001',
    sourceKind: 'pacta_native',
    sourceExportKey: null,
    exportRevision: 1,
    businessType: 'normal_trade',
    attributionStatus: 'matched',
    attributionReason: null,
    fulfillmentStatus: 'received',
    revisionAlert: null,
    customerGroupId: 'grp-zx',
    customerGroupName: '正新集团',
    customerEntityId: 'cust-1',
    customerEntityName: '上海正新',
    receivingCompanyName: '上海正新仓',
    upstreamEntityId: 'sup-1',
    upstreamEntityName: '南侨食品',
    pickupServiceEntityId: null,
    deliveryServiceEntityId: null,
    shipFromWarehouseId: null,
    shipFromWarehouseName: null,
    shipFromWarehouseKind: 'xsy_port_warehouse',
    shipFromWarehouseRaw: null,
    shipToLocationId: null,
    shipToLocationName: null,
    shipToWarehouseRaw: null,
    destinationCity: '上海',
    receiverName: null,
    receiverPhone: null,
    receiverAddress: null,
    customerReceivingTime: null,
    orderDate: '2026-06-10',
    fillDate: null,
    pickupDate: '2026-06-10',
    shippingDate: '2026-06-10',
    arrivalDate: '2026-06-11',
    actualReceivedDate: '2026-06-11',
    rawUpstreamContractNumber: null,
    rawDownstreamContractNumber: null,
    notes: null,
    createdAt: '2026-06-10T00:00:00Z',
    updatedAt: '2026-06-11T00:00:00Z',
    vehicles: [],
    lines: [
      {
        id: 'line-1',
        lineNo: 1,
        vehicleGroupId: 'vg-1',
        vehicleCode: 'PV-000001',
        vehicleNumber: '沪A12345',
        productId: 'prod-1',
        productCode: 'FP-000001',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        orderedBoxQty: 500,
        orderedQtyTon: 8,
        pickupBoxQty: 500,
        pickupQtyTon: 8,
        pickupStatus: 'picked_up',
        receivedBoxQty: 500,
        receivedQtyTon: 8,
        varianceBoxQty: 0,
        varianceReason: null,
        receiptStatus: 'received',
        batchText: null,
        pickupNotes: null,
        deliveryNotes: null,
        allocations: [
          {
            allocationId: 'alloc-1',
            contractDirection: 'sale',
            folioContractId: 'c-1',
            contractCode: 'FC-000001',
            contractTitle: '正新销售合同 XS-01',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            allocatedOrderedBoxQty: 500,
            allocatedOrderedQtyTon: 8,
            allocatedPickupBoxQty: 500,
            allocatedPickupQtyTon: 8,
            allocatedReceivedBoxQty: 500,
            allocatedReceivedQtyTon: 8,
            varianceDisposition: 'keep_open',
          },
        ],
      },
    ],
    documents: [],
  },
]

const baseExpense = (overrides: Partial<PactaBusinessExpenseView> = {}): PactaBusinessExpenseView => ({
  id: 'exp-1',
  code: 'BC-000001',
  referenceNo: 'SF-8801',
  costType: 'freight',
  label: '华东干线冷链运费',
  allocationScope: 'order_allocated',
  allocationBasis: 'auto_tonnage',
  borneBy: 'company',
  currency: 'CNY',
  dealId: 'deal-1',
  dealName: '正新薯条归组',
  ownEntityId: null,
  ownEntityName: null,
  payeePartyId: null,
  payeePartyName: null,
  periodStart: null,
  periodEnd: null,
  expectedPaymentDate: null,
  externalTonnageNote: null,
  notes: '',
  status: 'estimated',
  grossAmount: '2400.00',
  externalSharedTonnage: null,
  externalSharedAmount: null,
  estimatedAmount: '2400.00',
  actualAmount: '0.00',
  offsetAmount: '0.00',
  effectiveAmount: '2400.00',
  scopedAllocatedTotal: '2400.00',
  orderAllocations: [
    {
      id: 'oa-1',
      dispatchBatchId: 'b-1',
      batchCode: 'PD-000001',
      fulfillmentLineId: 'line-1',
      productName: '紫维艺起酥油',
      customerGroupId: 'grp-zx',
      weightTon: '8.0000',
      weightSource: 'received',
      allocatedAmount: '2400.00',
      isManualOverride: false,
    },
  ],
  contracts: [
    {
      legalContractId: null,
      folioContractId: 'c-1',
      contractNumber: 'FC-000001',
      title: '正新销售合同 XS-01',
      customerGroupId: 'grp-zx',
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
  createdAt: '2026-06-11T00:00:00Z',
  updatedAt: '2026-06-11T00:00:00Z',
  ...overrides,
})

describe('computeBusinessCostPreview precision & conservation', () => {
  const candidates: BusinessCostOrderCandidate[] = [
    {
      fulfillmentLineId: 'line-a',
      dispatchBatchId: 'b-a',
      batchCode: 'PD-A',
      vehicleGroupId: 'vg-1',
      vehicleCode: 'PV-1',
      vehicleNumber: null,
      productName: 'A',
      packageUnit: '箱',
      orderedBoxQty: 100,
      pickupBoxQty: 100,
      receivedBoxQty: 100,
      orderedQtyTon: 6,
      pickupQtyTon: 6,
      receivedQtyTon: 6,
      receiptStatus: 'received',
      orderDate: '2026-06-01',
      customerName: '客户A',
      contracts: [],
    },
    {
      fulfillmentLineId: 'line-b',
      dispatchBatchId: 'b-b',
      batchCode: 'PD-B',
      vehicleGroupId: 'vg-1',
      vehicleCode: 'PV-1',
      vehicleNumber: null,
      productName: 'B',
      packageUnit: '箱',
      orderedBoxQty: 100,
      pickupBoxQty: 100,
      receivedBoxQty: 100,
      orderedQtyTon: 4,
      pickupQtyTon: 4,
      receivedQtyTon: 4,
      receiptStatus: 'received',
      orderDate: '2026-06-01',
      customerName: '客户B',
      contracts: [],
    },
  ]

  it('splits by tonnage including external shared tonnage and conserves fen exact totals', () => {
    const res = computeBusinessCostPreview({
      grossAmount: '1500.00',
      allocationBasis: 'auto_tonnage',
      rows: candidates,
      manualAmounts: {},
      includeExternal: true,
      externalSharedTonnage: '5',
    })
    expect(res).not.toBeNull()
    expect(res!.error).toBeNull()
    expect(res!.externalSharedAmount).toBe('500.00')
    expect(res!.effectiveBusinessAmount).toBe('1000.00')
    expect(res!.allocations.get('line-a')?.allocatedAmount).toBe('600.00')
    expect(res!.allocations.get('line-b')?.allocatedAmount).toBe('400.00')
  })

  it('rejects manual override sums that do not equal gross amount when no external tonnage exists', () => {
    const res = computeBusinessCostPreview({
      grossAmount: '1000.00',
      allocationBasis: 'manual_override',
      rows: candidates,
      manualAmounts: { 'line-a': '400.00', 'line-b': '500.00' },
      includeExternal: false,
      externalSharedTonnage: '',
    })
    expect(res).not.toBeNull()
    expect(res!.error).toContain('相差')
  })
})

describe('CostsVariancesPage & InvoiceSubmissionComposer unified expenses', () => {
  beforeEach(() => {
    window.localStorage?.clear?.()
    clearAllPactaCaches()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
    window.localStorage?.clear?.()
    clearAllPactaCaches()
    vi.restoreAllMocks()
  })

  it('renders unified table with discrete MicroStatus badges, blocks reconcile without payee/ownEntity, and submits reconcile + invoice link', async () => {
    const user = userEvent.setup()
    const expenses: PactaBusinessExpenseView[] = [
      baseExpense(),
      baseExpense({
        id: 'exp-2',
        code: 'BC-000002',
        costType: 'customs',
        label: '报关查验费',
        referenceNo: 'BG-09',
        allocationScope: 'contract_only',
        allocationBasis: null,
        status: 'reconciled',
        payeePartyId: 'carrier-1',
        payeePartyName: '顺丰冷运',
        ownEntityId: 'own-hw',
        ownEntityName: '恒伟实创',
        effectiveAmount: null,
        scopedAllocatedTotal: '880.00',
        isScopeTruncated: true,
        canEdit: false,
        editBlockedReason: '跨客户集团拼单仅可查看',
        orderAllocations: [],
        financeStatus: {
          reconciliationStatus: 'reconciled',
          invoiceStatus: 'invoiced',
          settlementStatus: 'settled',
          isLocked: true,
        },
      }),
    ]

    vi.spyOn(api, 'listBusinessExpenses').mockResolvedValue({ items: expenses })
    vi.spyOn(api, 'listVariances').mockResolvedValue({ candidates: [], amountItems: [], contracts: [] })
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: sampleContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: sampleBatches })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    vi.spyOn(api, 'listVehicleFreight').mockResolvedValue({ vehicleGroups: [], carriers: [{ id: 'carrier-1', name: '顺丰冷运有限公司' }] })

    const reconcileSpy = vi.spyOn(api, 'reconcileBusinessExpense').mockResolvedValue({
      item: baseExpense({
        status: 'reconciled',
        actualAmount: '2500.00',
        effectiveAmount: '2500.00',
        payeePartyId: 'carrier-1',
        payeePartyName: '顺丰冷运有限公司',
        ownEntityId: 'own-hw',
        ownEntityName: '恒伟实创（上海）有限公司',
      }),
    })

    const onDataChanged = vi.fn()
    render(
      <CostsVariancesPage
        actor={fullActor}
        catalog={sampleCatalog}
        activeTab="expenses"
        onTabChange={vi.fn()}
        onDataChanged={onDataChanged}
      />,
    )

    // Unified rows visible in a single table
    expect(await screen.findByText('华东干线冷链运费')).toBeInTheDocument()
    expect(screen.getByText('报关查验费')).toBeInTheDocument()
    expect(screen.getByText('跨集团拼单（仅显示授权内明细）')).toBeInTheDocument()
    expect(screen.getByText('880.00 CNY（授权内）')).toBeInTheDocument()
    expect(screen.getByText('待补收款服务商')).toBeInTheDocument()
    expect(screen.getByText('已开票')).toBeInTheDocument()
    expect(screen.getByText('已结清')).toBeInTheDocument()
    expect(screen.getByText('已对账 · 已锁账')).toBeInTheDocument()

    // Click 核平实际 on exp-1 -> requires payeePartyId & ownEntityId
    const row1 = screen.getByText('华东干线冷链运费').closest('tr') as HTMLElement
    await user.click(within(row1).getByRole('button', { name: '核平实际' }))

    const reconcileDialog = await screen.findByRole('dialog', { name: /核平实际账单 · BC-000001/ })
    const actualAmountInput = within(reconcileDialog).getByLabelText(/实际账单金额/)
    await user.clear(actualAmountInput)
    await user.type(actualAmountInput, '2500')
    await user.click(within(reconcileDialog).getByRole('button', { name: '确认核平并冲抵预估' }))
    expect(await within(reconcileDialog).findByText('转实际账单前必须补齐收款服务商')).toBeInTheDocument()
    expect(reconcileSpy).not.toHaveBeenCalled()

    await user.click(within(reconcileDialog).getByRole('combobox', { name: /收款服务商/ }))
    await user.click(await screen.findByRole('option', { name: /顺丰冷运/ }))
    await user.click(within(reconcileDialog).getByRole('combobox', { name: /我方付款主体/ }))
    await user.click(await screen.findByRole('option', { name: /恒伟实创/ }))
    await user.click(within(reconcileDialog).getByRole('button', { name: '确认核平并冲抵预估' }))

    await waitFor(() => {
      expect(reconcileSpy).toHaveBeenCalledWith(
        'exp-1',
        expect.objectContaining({
          actualAmount: '2500',
          payeePartyId: 'carrier-1',
          ownEntityId: 'own-hw',
        }),
      )
    })

    // Click 费用收票 -> opens InvoiceSubmissionModal pre-linked to other_cost_item without financial amounts
    await user.click(within(row1).getByRole('button', { name: '费用收票' }))
    const invoiceDialog = await screen.findByRole('dialog', { name: '提交费用发票 · BC-000001' })
    expect(within(invoiceDialog).getByText(/BC-000001 · 华东干线冷链运费/)).toBeInTheDocument()
    expect(within(invoiceDialog).queryByText(/2,400\.00/)).not.toBeInTheDocument()
  })

  it('supports 费用收票 (freight_invoice) linking to other_cost_item inside InvoiceSubmissionComposer with zero amounts', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'previewRecognizeInvoice').mockResolvedValue({
      preview: {
        invoiceKind: { value: 'vat_normal', sourceText: null, confidence: 'high' },
        invoiceNumber: { value: 'INV-9988', sourceText: null, confidence: 'high' },
        invoiceCode: { value: null, sourceText: null, confidence: 'low' },
        issueDate: { value: '2026-06-15', sourceText: null, confidence: 'high' },
        sellerName: { value: '顺丰冷运有限公司', sourceText: null, confidence: 'high' },
        sellerTaxId: { value: null, sourceText: null, confidence: 'low' },
        buyerName: { value: '恒伟实创（上海）有限公司', sourceText: null, confidence: 'high' },
        buyerTaxId: { value: null, sourceText: null, confidence: 'low' },
        warnings: [],
        provider: 'qwen',
        model: 'qwen-vl',
      },
      fileSha256: 'sha-exp',
      duplicateWarning: null,
      fallbackToManual: false,
      warning: null,
    })
    const createSpy = vi.spyOn(api, 'createInvoiceSubmission').mockResolvedValue({
      submission: {
        id: 'sub-1',
        code: 'PI-000101',
        submissionKind: 'freight_invoice',
        fileName: 'freight.pdf',
        mimeType: 'application/pdf',
        byteSize: 2048,
        fileSha256: 'sha-exp',
        customerGroupId: 'grp-zx',
        counterpartyEntityId: 'carrier-1',
        status: 'pending_verification',
        submitterNote: '',
        returnReasonCode: null,
        returnReasonLabel: null,
        previewRecognition: null,
        submittedByAuthUserId: 'user-1',
        submittedByDisplayName: '调度员',
        reviewedAt: null,
        createdAt: '2026-06-15T00:00:00Z',
        updatedAt: '2026-06-15T00:00:00Z',
        links: [{ linkKind: 'other_cost_item', targetId: 'exp-1' }],
      },
    })

    const { container } = render(
      <InvoiceSubmissionComposer
        actor={fullActor}
        batches={sampleBatches}
        contracts={sampleContracts}
        expenses={[baseExpense()]}
        initialKind="freight_invoice"
        onSubmitted={vi.fn()}
      />,
    )

    const uploadInput = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'freight.pdf', { type: 'application/pdf' })
    await user.upload(uploadInput, file)

    // Focus associative business expense search directly (no segmented tabs) and verify option text never shows money
    const expenseSearch = screen.getByRole('searchbox', { name: '搜索业务费用单' })
    await user.click(expenseSearch)
    const expenseCheckbox = await screen.findByRole('checkbox', { name: /关联 BC-000001 华东干线冷链运费/ })
    expect(document.body.textContent).not.toMatch(/2,?400\.00/)

    await user.click(expenseCheckbox)
    await user.click(screen.getByRole('button', { name: '提交财务核验' }))

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1)
    })
    expect(createSpy.mock.calls[0]![0]).toMatchObject({
      submissionKind: 'freight_invoice',
      links: [{ linkKind: 'other_cost_item', targetId: 'exp-1' }],
    })
  })

  it('supports multi-select cross-contract orders in OrdersPage to open BusinessExpenseModal and allocate tonnage', async () => {
    const user = userEvent.setup()
    const twoContracts: PactaContractSummary[] = [
      {
        ...sampleContracts[0]!,
        contractId: 'c-1',
        code: 'FC-000001',
        title: '正新销售合同 XS-01',
        orders: [
          {
            allocationId: 'a-1',
            fulfillmentLineId: 'line-1',
            dispatchBatchId: 'b-1',
            batchCode: 'PD-000001',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'received',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-1',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '正新',
            shipFromWarehouseName: '上海港仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新仓',
            destinationCity: '上海',
            vehicleGroupCode: 'PV-000001',
            vehicleNumber: '沪A12345',
            orderDate: '2026-06-10',
            pickupDate: '2026-06-10',
            shippingDate: '2026-06-10',
            arrivalDate: '2026-06-11',
            actualReceivedDate: '2026-06-11',
            allocatedOrderedBoxQty: 500,
            allocatedOrderedQtyTon: 8,
            allocatedPickupBoxQty: 500,
            allocatedPickupQtyTon: 8,
            allocatedReceivedBoxQty: 500,
            allocatedReceivedQtyTon: 8,
            lineOrderedBoxQty: 500,
            linePickupBoxQty: 500,
            lineReceivedBoxQty: 500,
            varianceBoxQty: 0,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 0,
            notes: null,
          },
        ],
      },
      {
        ...sampleContracts[0]!,
        contractId: 'c-2',
        code: 'FC-000002',
        title: '正新销售合同 XS-02',
        orders: [
          {
            allocationId: 'a-2',
            fulfillmentLineId: 'line-2',
            dispatchBatchId: 'b-2',
            batchCode: 'PD-000002',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'received',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-1',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '正新苏州',
            receivingCompanyName: '正新苏州',
            shipFromWarehouseName: '上海港仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '苏州仓',
            destinationCity: '苏州',
            vehicleGroupCode: 'PV-000001',
            vehicleNumber: '沪A12345',
            orderDate: '2026-06-10',
            pickupDate: '2026-06-10',
            shippingDate: '2026-06-10',
            arrivalDate: '2026-06-11',
            actualReceivedDate: '2026-06-11',
            allocatedOrderedBoxQty: 250,
            allocatedOrderedQtyTon: 4,
            allocatedPickupBoxQty: 250,
            allocatedPickupQtyTon: 4,
            allocatedReceivedBoxQty: 250,
            allocatedReceivedQtyTon: 4,
            lineOrderedBoxQty: 250,
            linePickupBoxQty: 250,
            lineReceivedBoxQty: 250,
            varianceBoxQty: 0,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 0,
            notes: null,
          },
        ],
      },
    ]
    const twoBatches: PactaDispatchBatch[] = [
      sampleBatches[0]!,
      {
        ...sampleBatches[0]!,
        id: 'b-2',
        code: 'PD-000002',
        lines: [
          {
            ...sampleBatches[0]!.lines[0]!,
            id: 'line-2',
            orderedBoxQty: 250,
            orderedQtyTon: 4,
            pickupBoxQty: 250,
            pickupQtyTon: 4,
            receivedBoxQty: 250,
            receivedQtyTon: 4,
            allocations: [
              {
                ...sampleBatches[0]!.lines[0]!.allocations[0]!,
                allocationId: 'a-2',
                folioContractId: 'c-2',
                contractCode: 'FC-000002',
                contractTitle: '正新销售合同 XS-02',
                allocatedOrderedBoxQty: 250,
                allocatedOrderedQtyTon: 4,
                allocatedPickupBoxQty: 250,
                allocatedPickupQtyTon: 4,
                allocatedReceivedBoxQty: 250,
                allocatedReceivedQtyTon: 4,
              },
            ],
          },
        ],
      },
    ]

    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: twoContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: twoBatches })
    vi.spyOn(api, 'listPendingAttributions').mockResolvedValue({ items: [] })
    vi.spyOn(api, 'listVehicleFreight').mockResolvedValue({
      vehicleGroups: [],
      carriers: [{ id: 'carrier-1', name: '顺丰冷运有限公司' }],
    })
    const createExpenseSpy = vi.spyOn(api, 'createBusinessExpense').mockResolvedValue({
      item: baseExpense({ id: 'exp-multi', code: 'BC-000099' }),
    })

    render(
      <OrdersPage
        actor={fullActor}
        catalog={sampleCatalog}
        onLaunchOrderEntry={vi.fn()}
        onOpenDispatchBatch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const cb1 = await screen.findByRole('checkbox', { name: '选择订单 PD-000001' })
    const cb2 = await screen.findByRole('checkbox', { name: '选择订单 PD-000002' })
    await user.click(cb1)
    await user.click(cb2)

    await user.click(screen.getByRole('button', { name: '登记关联费用 (2)' }))
    const dialog = await screen.findByRole('dialog', { name: '登记业务费用' })
    expect(within(dialog).getByText(/FC-000001、FC-000002/)).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText(/费用说明/), '跨合同拼车运费')
    await user.type(within(dialog).getByLabelText(/费用金额/), '1200')
    expect(within(dialog).getByText(/1,200\.00/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '保存并按单分摊' }))

    await waitFor(() => {
      expect(createExpenseSpy).toHaveBeenCalledTimes(1)
    })
    expect(createExpenseSpy.mock.calls[0]![0]).toMatchObject({
      label: '跨合同拼车运费',
      allocationScope: 'order_allocated',
      dealId: 'deal-1',
      grossAmount: '1200',
      contractIds: ['c-1', 'c-2'],
      orderAllocations: [
        { dispatchBatchId: 'b-1', fulfillmentLineId: 'line-1' },
        { dispatchBatchId: 'b-2', fulfillmentLineId: 'line-2' },
      ],
    })
  })

  it('[TRADA-40] removes manual deal dropdown, supports associative contract/order tree linking, derives single/multi deals, preserves legacy deal-only read-only badge, and displays aggregated deals in table', async () => {
    const user = userEvent.setup()
    const multiDealContracts: PactaContractSummary[] = [
      {
        ...sampleContracts[0]!,
        contractId: 'c-1',
        code: 'FC-000001',
        title: '正新销售合同 XS-01',
        dealId: 'deal-1',
        dealCode: 'DL-2026-001',
        dealName: '正新薯条归组',
      },
      {
        ...sampleContracts[0]!,
        contractId: 'c-2',
        code: 'FC-000002',
        title: '华东散单合同 XS-02',
        dealId: 'deal-2',
        dealCode: 'DL-2026-002',
        dealName: '华东联运归组',
      },
      {
        ...sampleContracts[0]!,
        contractId: 'c-3',
        code: 'FC-000003',
        title: '未归组补充合同',
        dealId: null,
        dealCode: null,
        dealName: null,
      },
    ]
    const multiDealBatches: PactaDispatchBatch[] = [
      sampleBatches[0]!,
      {
        ...sampleBatches[0]!,
        id: 'b-2',
        code: 'PD-000002',
        lines: [
          {
            ...sampleBatches[0]!.lines[0]!,
            id: 'line-2',
            productName: '淡奶油',
            orderedQtyTon: 4,
            pickupQtyTon: 4,
            receivedQtyTon: 4,
            allocations: [
              {
                ...sampleBatches[0]!.lines[0]!.allocations[0]!,
                allocationId: 'alloc-2',
                folioContractId: 'c-2',
                contractCode: 'FC-000002',
                contractTitle: '华东散单合同 XS-02',
              },
            ],
          },
        ],
      },
    ]

    const pooledExpense = baseExpense({
      id: 'exp-pooled',
      code: 'BC-000088',
      label: '跨归组联运运费',
      dealId: null,
      dealName: null,
      deals: [
        { dealId: 'deal-1', dealCode: 'DL-2026-001', dealName: '正新薯条归组', customerGroupId: 'grp-zx' },
        { dealId: 'deal-2', dealCode: 'DL-2026-002', dealName: '华东联运归组', customerGroupId: 'grp-zx' },
      ],
      contracts: [
        {
          legalContractId: 'lc-1',
          folioContractId: 'c-1',
          contractNumber: 'FC-000001',
          title: '正新销售合同 XS-01',
          customerGroupId: 'grp-zx',
          dealId: 'deal-1',
          dealName: '正新薯条归组',
        },
        {
          legalContractId: 'lc-2',
          folioContractId: 'c-2',
          contractNumber: 'FC-000002',
          title: '华东散单合同 XS-02',
          customerGroupId: 'grp-zx',
          dealId: 'deal-2',
          dealName: '华东联运归组',
        },
      ],
    })
    const legacyDealOnlyExpense = baseExpense({
      id: 'exp-legacy-deal',
      code: 'BC-000077',
      label: '历史仅挂归组老费用',
      allocationScope: 'contract_only',
      allocationBasis: null,
      dealId: 'deal-1',
      dealName: '正新薯条归组',
      deals: [{ dealId: 'deal-1', dealCode: 'DL-2026-001', dealName: '正新薯条归组', customerGroupId: 'grp-zx' }],
      orderAllocations: [],
      contracts: [],
    })

    vi.spyOn(api, 'listBusinessExpenses').mockResolvedValue({
      items: [pooledExpense, legacyDealOnlyExpense],
    })
    vi.spyOn(api, 'listVariances').mockResolvedValue({ candidates: [], amountItems: [], contracts: [] })
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: multiDealContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: multiDealBatches })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    vi.spyOn(api, 'listVehicleFreight').mockResolvedValue({ vehicleGroups: [], carriers: [] })

    const createSpy = vi.spyOn(api, 'createBusinessExpense').mockResolvedValue({ item: pooledExpense })
    const updateSpy = vi.spyOn(api, 'updateBusinessExpense').mockResolvedValue({ item: legacyDealOnlyExpense })

    render(
      <CostsVariancesPage
        actor={fullActor}
        catalog={sampleCatalog}
        activeTab="expenses"
        onTabChange={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    // 1. Table displays aggregated deal names for multi-deal pooled expense + legacy deal-only badge
    const pooledRow = (await screen.findByText('跨归组联运运费')).closest('tr') as HTMLElement
    expect(within(pooledRow).getByText('归组：正新薯条归组、华东联运归组')).toBeInTheDocument()
    const legacyRow = screen.getByText('历史仅挂归组老费用').closest('tr') as HTMLElement
    expect(within(legacyRow).getByText('仅挂归组：正新薯条归组')).toBeInTheDocument()

    // 2. Edit legacy deal-only expense -> read-only legacy deal tag shown, no manual deal dropdown, saving preserves dealId
    await user.click(within(legacyRow).getByRole('button', { name: '编辑' }))
    const editDialog = await screen.findByRole('dialog', { name: /编辑业务费用/ })
    expect(within(editDialog).queryByRole('combobox', { name: /关联合同归组/ })).not.toBeInTheDocument()
    expect(within(editDialog).getByText(/历史仅挂归组（只读兼容）：正新薯条归组/)).toBeInTheDocument()
    await user.click(within(editDialog).getByRole('button', { name: '保存修改' }))
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1))
    expect(updateSpy.mock.calls[0]![1]).toMatchObject({ dealId: 'deal-1', contractIds: [] })

    // 3. Create new expense: select contract first -> expand order inline -> auto-switches to order-allocated with unique dealId
    await user.click(screen.getAllByRole('button', { name: '登记费用' })[0]!)
    const createDialog = await screen.findByRole('dialog', { name: '登记业务费用' })
    expect(within(createDialog).queryByRole('combobox', { name: /关联合同归组/ })).not.toBeInTheDocument()

    const searchInput = within(createDialog).getByRole('searchbox', { name: '搜索关联合同或订单' })
    await user.click(searchInput)
    await user.click(await within(createDialog).findByRole('checkbox', { name: /选择合同 FC-000001/ }))

    // Expand orders inside selected contract tree and pick PD-000001
    const selectedTree = within(createDialog).getByLabelText('已选费用归属对象')
    await user.click(within(selectedTree).getByRole('button', { name: /展开订单 \(1\)/ }))
    await user.click(await within(selectedTree).findByRole('checkbox', { name: /勾选合同内订单 PD-000001/ }))

    // Real-time derivation summary shows contract & deal, plus order allocation preview appears
    const derivedBox = within(createDialog).getByLabelText('自动归属推导')
    expect(within(derivedBox).getByText('FC-000001')).toBeInTheDocument()
    expect(within(derivedBox).getByText('正新薯条归组')).toBeInTheDocument()
    expect(within(createDialog).getByRole('region', { name: '按吨分摊明细' })).toBeInTheDocument()

    // Also pick order PD-000002 (belongs to deal-2) and ungrouped contract FC-000003 -> multi-deal + ungrouped -> submit dealId: null
    await user.click(searchInput)
    await user.click(await within(createDialog).findByRole('checkbox', { name: /选择订单 PD-000002/ }))
    await user.click(await within(createDialog).findByRole('checkbox', { name: /选择合同 FC-000003/ }))

    expect(within(derivedBox).getByText('正新薯条归组')).toBeInTheDocument()
    expect(within(derivedBox).getByText('华东联运归组')).toBeInTheDocument()
    expect(within(derivedBox).getByText('未归组')).toBeInTheDocument()
    expect(within(derivedBox).getByText(/跨 2 个归组拼单/)).toBeInTheDocument()

    await user.type(within(createDialog).getByLabelText(/费用说明/), '多归组联合运费')
    await user.type(within(createDialog).getByLabelText(/费用金额/), '1200')
    await user.click(within(createDialog).getByRole('button', { name: '保存并按单分摊' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0]![0]).toMatchObject({
      label: '多归组联合运费',
      allocationScope: 'order_allocated',
      dealId: null,
      contractIds: ['c-1', 'c-2', 'c-3'],
    })
  })

  it('[TRADA-41] renders 3-column widescreen BusinessExpenseModal with inline scroll attribution picker, fixed footer, contract-level hint, and read-only lock view', async () => {
    const user = userEvent.setup()
    const lockedExpense = baseExpense({
      id: 'exp-locked',
      code: 'BC-000055',
      label: '已锁账只读冷链费',
      canEdit: false,
      editBlockedReason: '已对账核销锁账，仅支持只读查看',
      financeStatus: {
        reconciliationStatus: 'reconciled',
        invoiceStatus: 'invoiced',
        settlementStatus: 'settled',
        isLocked: true,
      },
    })

    vi.spyOn(api, 'listBusinessExpenses').mockResolvedValue({ items: [lockedExpense] })
    vi.spyOn(api, 'listVariances').mockResolvedValue({ candidates: [], amountItems: [], contracts: [] })
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: sampleContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: sampleBatches })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    vi.spyOn(api, 'listVehicleFreight').mockResolvedValue({
      vehicleGroups: [],
      carriers: [{ id: 'carrier-1', name: '顺丰冷运有限公司' }],
    })

    render(
      <CostsVariancesPage
        actor={fullActor}
        catalog={sampleCatalog}
        activeTab="expenses"
        onTabChange={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    await screen.findByText('已锁账只读冷链费')

    // 1. Open create modal -> verify 3 columns, fixed footer, inline visible candidates, and contract-level hint
    await user.click(screen.getAllByRole('button', { name: '登记费用' })[0]!)
    const createDialog = await screen.findByRole('dialog', { name: '登记业务费用' })
    expect(createDialog).toHaveClass('pacta-business-expense-modal')

    const basicsCol = within(createDialog).getByRole('region', { name: '基础与结算方' })
    const attributionCol = within(createDialog).getByRole('region', { name: '费用归属' })
    const amountCol = within(createDialog).getByRole('region', { name: '金额、日期与分摊' })

    expect(within(basicsCol).getByLabelText(/费用类型/)).toBeInTheDocument()
    expect(within(basicsCol).getByLabelText(/费用说明/)).toBeInTheDocument()
    expect(within(basicsCol).getByLabelText(/外部单号/)).toBeInTheDocument()
    expect(within(basicsCol).getByLabelText(/承担方/)).toBeInTheDocument()
    expect(within(basicsCol).getByLabelText(/收款服务商/)).toBeInTheDocument()
    expect(within(basicsCol).getByLabelText(/我方付款主体/)).toBeInTheDocument()
    expect(within(basicsCol).getByLabelText(/备注/)).toBeInTheDocument()

    // Inline candidates are visible immediately without clicking search input first (no popup collapse button)
    const inlineCandidates = within(attributionCol).getByRole('region', { name: '合同与订单联想候选' })
    expect(within(inlineCandidates).queryByRole('button', { name: '收起' })).not.toBeInTheDocument()
    expect(within(inlineCandidates).getByRole('checkbox', { name: /选择合同 FC-000001/ })).toBeInTheDocument()
    expect(within(inlineCandidates).getByRole('checkbox', { name: /选择订单 PD-000001/ })).toBeInTheDocument()

    // Right column shows amount/date fields and gentle contract-level hint before picking orders
    expect(within(amountCol).getByLabelText(/入账口径/)).toBeInTheDocument()
    expect(within(amountCol).getByLabelText(/费用金额/)).toBeInTheDocument()
    expect(within(amountCol).getByLabelText(/币种/)).toBeInTheDocument()
    expect(within(amountCol).getByLabelText(/发生日期/)).toBeInTheDocument()
    expect(within(amountCol).getByLabelText(/预计付款日/)).toBeInTheDocument()
    expect(within(amountCol).getByLabelText(/费用周期开始/)).toBeInTheDocument()
    expect(within(amountCol).getByLabelText(/费用周期结束/)).toBeInTheDocument()
    expect(within(amountCol).getByText(/当前按合同级费用登记；在中栏勾选具体订单后将自动按吨分摊/)).toBeInTheDocument()

    // Footer actions sit in fixed .modal-footer outside scroll viewport
    const modalFooter = createDialog.querySelector('.modal-footer') as HTMLElement
    expect(modalFooter).not.toBeNull()
    expect(within(modalFooter).getByRole('button', { name: '取消' })).toBeInTheDocument()
    expect(within(modalFooter).getByRole('button', { name: '保存业务费用' })).toBeInTheDocument()

    // Selecting an order inline immediately switches right column to live tonnage allocation, and unchecking restores contract hint
    const orderCheckbox = within(inlineCandidates).getByRole('checkbox', { name: /选择订单 PD-000001/ })
    await user.click(orderCheckbox)
    expect(within(amountCol).getByRole('region', { name: '按吨分摊明细' })).toBeInTheDocument()
    expect(within(amountCol).queryByText(/当前按合同级费用登记/)).not.toBeInTheDocument()
    expect(within(modalFooter).getByRole('button', { name: '保存并按单分摊' })).toBeInTheDocument()

    // Verify actual entry validation still enforces payee & ownEntity
    await user.click(within(amountCol).getByRole('combobox', { name: /入账口径/ }))
    await user.click(await screen.findByRole('option', { name: '实际账单金额' }))
    await user.type(within(basicsCol).getByLabelText(/费用说明/), '实际检验运费')
    await user.type(within(amountCol).getByLabelText(/费用金额/), '1000')
    await user.click(within(modalFooter).getByRole('button', { name: '保存并按单分摊' }))
    expect(await within(createDialog).findByText('我方承担的实际费用必须填写收款服务商')).toBeInTheDocument()

    // Unchecking the order restores contract-level hint
    await user.click(orderCheckbox)
    expect(within(amountCol).getByText(/当前按合同级费用登记；在中栏勾选具体订单后将自动按吨分摊/)).toBeInTheDocument()

    // Pinyin initial search filters inline candidates and clear button restores
    const searchInput = within(attributionCol).getByRole('searchbox', { name: '搜索关联合同或订单' })
    await user.type(searchInput, 'nomatchxyz')
    expect(within(inlineCandidates).getByText('没有匹配的活跃合同或订单明细')).toBeInTheDocument()
    await user.click(within(attributionCol).getByRole('button', { name: '清除搜索关联合同或订单' }))
    expect(within(inlineCandidates).getByRole('checkbox', { name: /选择合同 FC-000001/ })).toBeInTheDocument()

    await user.click(within(modalFooter).getByRole('button', { name: '取消' }))

    // 2. Open read-only locked expense -> verify top banner, no inline picker, and single Close button in footer
    const lockedRow = screen.getByText('已锁账只读冷链费').closest('tr') as HTMLElement
    await user.click(within(lockedRow).getByRole('button', { name: '查看' }))
    const viewDialog = await screen.findByRole('dialog', { name: /查看业务费用 · BC-000055/ })
    expect(within(viewDialog).getByText('已对账核销锁账，仅支持只读查看')).toBeInTheDocument()
    expect(within(viewDialog).queryByRole('region', { name: '合同与订单联想候选' })).not.toBeInTheDocument()
    const viewFooter = viewDialog.querySelector('.modal-footer') as HTMLElement
    expect(within(viewFooter).getByRole('button', { name: '关闭' })).toBeInTheDocument()
    expect(within(viewFooter).queryByRole('button', { name: /保存/ })).not.toBeInTheDocument()
  })

  it('keeps CostsVariancesPage top action bar clean without embedded sandbox entry buttons', async () => {
    vi.spyOn(api, 'listBusinessExpenses').mockResolvedValue({ items: [] })
    vi.spyOn(api, 'listVariances').mockResolvedValue({ candidates: [], amountItems: [], contracts: [] })
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: sampleContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: sampleBatches })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    vi.spyOn(api, 'listVehicleFreight').mockResolvedValue({
      vehicleGroups: [],
      carriers: [{ id: 'carrier-1', name: '顺丰冷运有限公司' }],
    })

    render(
      <CostsVariancesPage
        actor={fullActor}
        catalog={sampleCatalog}
        activeTab="expenses"
        onTabChange={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    await screen.findByRole('button', { name: '刷新' })
    expect(screen.queryByRole('button', { name: /沙盘|工作流/ })).not.toBeInTheDocument()
  })

  it('supports Channel A freight damage claim deduction and Channel B standalone carrier claim with PG-aligned enums', async () => {
    const user = userEvent.setup()
    const freightExpense: PactaBusinessExpenseView = {
      id: 'exp-freight-1',
      code: 'BC-202608-001',
      referenceNo: 'SF-8899',
      costType: 'freight',
      label: '上海至昆山冷链运费',
      allocationScope: 'order_allocated',
      allocationBasis: 'auto_tonnage',
      borneBy: 'company',
      currency: 'CNY',
      dealId: 'deal-1',
      dealName: '正新主线业务',
      deals: [{ dealId: 'deal-1', dealCode: 'D-001', dealName: '正新主线业务', customerGroupId: 'grp-zx' }],
      ownEntityId: 'own-hw',
      ownEntityName: '恒伟实创（上海）',
      payeePartyId: 'carrier-1',
      payeePartyName: '顺丰冷运有限公司',
      periodStart: null,
      periodEnd: null,
      expectedPaymentDate: '2026-08-30',
      externalTonnageNote: null,
      notes: '',
      status: 'actual',
      grossAmount: '3000.00',
      externalSharedTonnage: null,
      externalSharedAmount: null,
      estimatedAmount: '0.00',
      actualAmount: '3000.00',
      offsetAmount: '0.00',
      claimDeductionAmount: '0.00',
      effectiveAmount: '3000.00',
      scopedAllocatedTotal: '3000.00',
      orderAllocations: [
        {
          id: 'alloc-1',
          dispatchBatchId: 'batch-1',
          batchCode: 'PD-000501',
          fulfillmentLineId: 'line-1',
          productName: '紫维艺起酥油',
          customerGroupId: 'grp-zx',
          weightTon: '1.600',
          weightSource: 'received_tonnage',
          allocatedAmount: '3000.00',
          isManualOverride: false,
        },
      ],
      contracts: [],
      financeStatus: {
        reconciliationStatus: 'unreconciled',
        invoiceStatus: 'uninvoiced',
        settlementStatus: 'unsettled',
        isLocked: false,
      },
      isScopeTruncated: false,
      canEdit: true,
      editBlockedReason: null,
      createdAt: '2026-08-10T02:00:00.000Z',
      updatedAt: '2026-08-10T02:00:00.000Z',
    }

    vi.spyOn(api, 'listBusinessExpenses').mockResolvedValue({ items: [freightExpense] })
    vi.spyOn(api, 'listVariances').mockResolvedValue({
      candidates: [
        {
          fulfillmentLineId: 'line-1',
          executionId: 'exec-1',
          dispatchBatchId: 'batch-1',
          batchCode: 'PD-000501',
          vehicleGroupCode: 'PV-000501',
          productName: '紫维艺起酥油',
          packageUnit: '箱',
          pickupBoxQty: 100,
          receivedBoxQty: 80,
          varianceBoxQty: 20,
          varianceReason: '途中短少',
          receiptStatus: 'partial_receipt',
          returnDisposition: 'damaged_loss',
          actualReceivedDate: '2026-08-12',
          purchaseContractId: 'lc-p1',
          purchaseContractNumber: 'P-2026-01',
          saleContractId: 'lc-s1',
          saleContractNumber: 'S-2026-01',
          dealId: 'deal-1',
          ownEntityId: 'own-hw',
          suggestedCarrierPartyId: 'carrier-1',
          suggestedCarrierName: '顺丰冷运有限公司',
          linkedFreightExpenses: [
            {
              costItemId: 'exp-freight-1',
              code: 'BC-202608-001',
              label: '上海至昆山冷链运费',
              payeePartyId: 'carrier-1',
              payeePartyName: '顺丰冷运有限公司',
              ownEntityId: 'own-hw',
              currency: 'CNY',
              effectiveAmount: '3000.00',
              canEdit: true,
            },
          ],
          resolvedAmountItemId: null,
        },
      ],
      amountItems: [],
      contracts: [
        { id: 'lc-p1', contractNumber: 'P-2026-01', title: '采购合同', direction: 'purchase' },
      ],
      carriers: [{ id: 'carrier-1', name: '顺丰冷运有限公司' }],
      ownEntities: [{ id: 'own-hw', name: '恒伟实创（上海）' }],
    })
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: sampleContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: sampleBatches })
    vi.spyOn(api, 'listDeals').mockResolvedValue({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] })
    vi.spyOn(api, 'listVehicleFreight').mockResolvedValue({
      vehicleGroups: [],
      carriers: [{ id: 'carrier-1', name: '顺丰冷运有限公司' }],
    })
    const deductSpy = vi.spyOn(api, 'applyBusinessExpenseClaimDeduction').mockResolvedValue({
      item: { ...freightExpense, effectiveAmount: '1800.00', claimDeductionAmount: '1200.00' },
    })
    const createVarianceSpy = vi.spyOn(api, 'createVariance').mockResolvedValue({
      item: {
        id: 'cai-1',
        claimTargetKind: 'carrier',
        contractId: null,
        contractNumber: null,
        partyId: 'carrier-1',
        partyName: '顺丰冷运有限公司',
        ownEntityId: 'own-hw',
        ownEntityName: '恒伟实创（上海）',
        dealId: 'deal-1',
        dealName: '正新主线业务',
        executionId: 'exec-1',
        fulfillmentLineId: 'line-1',
        amountType: 'penalty',
        financialEffect: 'increase_receivable',
        amount: '800.00',
        currency: 'CNY',
        occurredOn: '2026-08-12',
        expectedPaymentDate: null,
        status: 'expected',
        reason: '运费抵扣后向顺丰冷运追偿',
        notes: '',
        createdAt: '2026-08-12T00:00:00.000Z',
      },
    })

    const { rerender } = render(
      <CostsVariancesPage
        actor={fullActor}
        catalog={sampleCatalog}
        activeTab="claims"
        onTabChange={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    // Channel A: Click 运费扣减 from待定损货损索赔待办
    const deductBtn = await screen.findByRole('button', { name: '运费扣减' })
    await user.click(deductBtn)
    const deductDialog = await screen.findByRole('dialog', { name: /物流费用货损索赔扣减/ })
    await user.type(within(deductDialog).getByLabelText(/货损扣减金额/), '1200')
    await user.click(within(deductDialog).getByRole('button', { name: '确认扣减物流费' }))
    await waitFor(() => {
      expect(deductSpy).toHaveBeenCalledWith(
        'exp-freight-1',
        expect.objectContaining({
          deductionAmount: '1200',
          fulfillmentLineId: 'line-1',
        }),
      )
    })

    // Channel B: Click 登记赔付 / 扣款 -> defaults to 向物流承运商索赔 with PG-aligned enum options
    rerender(
      <CostsVariancesPage
        actor={fullActor}
        catalog={sampleCatalog}
        activeTab="claims"
        onTabChange={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )
    await user.click(await screen.findByRole('button', { name: '登记赔付 / 扣款' }))
    const claimDialog = await screen.findByRole('dialog', { name: '登记货损 / 差额与赔付' })
    expect(within(claimDialog).getByRole('combobox', { name: '选择物流承运商 / 索赔对象' })).toHaveAttribute('data-choice-value', 'carrier-1')
    expect(within(claimDialog).getByRole('combobox', { name: '选择我方收款主体' })).toHaveAttribute('data-choice-value', 'own-hw')
    await user.click(within(claimDialog).getByRole('combobox', { name: '选择差额类型' }))
    await user.click(await screen.findByRole('option', { name: /违约金 \/ 扣款/ }))
    await user.type(within(claimDialog).getByLabelText('金额'), '800')
    await user.click(within(claimDialog).getByRole('button', { name: '保存应收物流赔款' }))

    await waitFor(() => {
      expect(createVarianceSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          claimTargetKind: 'carrier',
          contractId: null,
          partyId: 'carrier-1',
          ownEntityId: 'own-hw',
          fulfillmentLineId: 'line-1',
          amountType: 'penalty',
          financialEffect: 'increase_receivable',
          amount: '800',
        }),
      )
    })
  })
})
