import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { clearAllPactaCaches } from './dataCache'
import type { PactaBootstrapResponse, PactaContractSummary, PactaDispatchBatch } from './types'

const mockBootstrap: PactaBootstrapResponse = {
  actor: {
    authUserId: 'admin-1',
    username: 'admin',
    displayName: '系统管理员',
    isPlatformAdmin: true,
    role: 'admin',
    customerGroupIds: [],
    phone: '13800001111',
  },
  catalog: {
    groups: [{ id: 'grp-zx', code: 'FG-000001', name: '正新集团' }],
    entities: [
      { id: 'own-hw', code: 'FE-000001', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', usage: ['我方主体'], roles: [], groupIds: [] },
      { id: 'cust-1', code: 'FE-000003', name: '上海正新食品有限公司', shortName: '上海正新', usage: ['往来主体'], roles: ['客户'], groupIds: ['grp-zx'] },
    ],
    serviceCompanies: [
      { id: 'own-hw', code: 'FE-000001', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', usage: ['我方主体'], roles: [], groupIds: [] },
    ],
    customers: [
      { id: 'cust-1', code: 'FE-000003', name: '上海正新食品有限公司', shortName: '上海正新', usage: ['往来主体'], roles: ['客户'], groupIds: ['grp-zx'] },
    ],
    upstreamCompanies: [],
    products: [
      { id: 'prod-16', code: 'FP-000001', officialName: '紫维艺起酥油', aliasName: '紫维艺', specification: '16 kg/箱', packageUnit: '箱', unitWeightKg: 16, requiresContract: false },
    ],
    locations: [
      { id: 'wh-sh', code: 'FL-000001', name: '星双耀上海大仓', region: '上海', address: '上海港', locationKind: 'xsy_port_warehouse', entityIds: [], groupIds: [], receiverName: '', receiverPhone: '', receiverAddress: '' },
      { id: 'wh-dc', code: 'FL-000002', name: '正新昆山DC仓', region: '江苏昆山', address: '昆山100号', locationKind: 'external_other', entityIds: ['cust-1'], groupIds: ['grp-zx'], receiverName: '张收货', receiverPhone: '13800138000', receiverAddress: '昆山100号' },
    ],
    shipFromWarehouses: [
      { id: 'wh-sh', code: 'FL-000001', name: '星双耀上海大仓', region: '上海', address: '上海港', locationKind: 'xsy_port_warehouse', entityIds: [], groupIds: [], receiverName: '', receiverPhone: '', receiverAddress: '' },
    ],
    receivingWarehouses: [
      { id: 'wh-dc', code: 'FL-000002', name: '正新昆山DC仓', region: '江苏昆山', address: '昆山100号', locationKind: 'external_other', entityIds: ['cust-1'], groupIds: ['grp-zx'], receiverName: '张收货', receiverPhone: '13800138000', receiverAddress: '昆山100号' },
    ],
  },
  preferences: {
    authUserId: 'admin-1',
    username: 'admin',
    displayName: '系统管理员',
    role: 'admin',
    phone: '13800001111',
    customerGroupIds: [],
    defaultCustomerGroupId: 'grp-zx',
    customerHeaderDefaults: {},
    favoriteWarehouseIds: ['wh-sh'],
    updatedAt: '2026-06-01T00:00:00Z',
  },
  personalSignatures: [],
  signingPresets: [],
  pendingAttributionCount: 1,
}

const mockContracts: PactaContractSummary[] = [
  {
    contractId: 'c-old',
    code: 'FC-000001',
    title: '正新销售合同 XS-2026-01',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'grp-zx',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-05-01',
    expiryDate: '2026-08-31',
    createdAt: '2026-05-02T00:00:00Z',
    ownEntityIds: ['own-hw'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['cust-1'],
    counterpartyEntityNames: ['上海正新'],
    dealId: 'deal-1',
    dealCode: '20260601-ZXJT-001',
    dealName: '正新薯条业务',
    productProgress: [
      {
        quotaId: 'q-1',
        productId: 'prod-16',
        productCode: 'FP-000001',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 500,
        agreedUnit: '箱',
        agreedQtyTon: 8,
        isFrameworkUnlimited: false,
        quotaDeductionBasis: 'auto_direction',
        orderedPendingPickupBoxQty: 0,
        orderedPendingPickupTon: 0,
        pickedUpInTransitBoxQty: 0,
        pickedUpInTransitTon: 0,
        inTransitPendingBoxQty: 0,
        inTransitPendingTon: 0,
        actualPickedUpBoxQty: 0,
        actualPickedUpTon: 0,
        receivedBoxQty: 0,
        receivedTon: 0,
        closedVarianceBoxQty: 0,
        closedVarianceTon: 0,
        remainingAvailableQty: 500,
        remainingAvailableTon: 8,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
  },
  {
    contractId: 'c-buy-1',
    code: 'FC-000003',
    title: '南侨上游采购合同 CG-2026-01',
    contractKind: 'purchase',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'grp-zx',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-05-01',
    expiryDate: '2026-09-30',
    createdAt: '2026-05-01T00:00:00Z',
    ownEntityIds: ['own-hw'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['sup-1'],
    counterpartyEntityNames: ['南侨食品'],
    dealId: 'deal-1',
    dealCode: '20260601-ZXJT-001',
    dealName: '正新薯条业务',
    productProgress: [
      {
        quotaId: 'q-buy-1',
        productId: 'prod-16',
        productCode: 'FP-000001',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 2000,
        agreedUnit: '箱',
        agreedQtyTon: 32,
        isFrameworkUnlimited: false,
        quotaDeductionBasis: 'auto_direction',
        orderedPendingPickupBoxQty: 0,
        orderedPendingPickupTon: 0,
        pickedUpInTransitBoxQty: 0,
        pickedUpInTransitTon: 0,
        inTransitPendingBoxQty: 0,
        inTransitPendingTon: 0,
        actualPickedUpBoxQty: 0,
        actualPickedUpTon: 0,
        receivedBoxQty: 0,
        receivedTon: 0,
        closedVarianceBoxQty: 0,
        closedVarianceTon: 0,
        remainingAvailableQty: 2000,
        remainingAvailableTon: 32,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
  },
]

const mockBatches: PactaDispatchBatch[] = [
  {
    id: 'b-1',
    code: 'PD-000001',
    sourceKind: 'pacta_native',
    sourceExportKey: null,
    exportRevision: 1,
    businessType: 'normal_trade',
    attributionStatus: 'matched',
    attributionReason: null,
    fulfillmentStatus: 'ordered',
    revisionAlert: null,
    customerGroupId: 'grp-zx',
    customerGroupName: '正新集团',
    customerEntityId: 'cust-1',
    customerEntityName: '上海正新',
    receivingCompanyName: '上海正新食品有限公司',
    upstreamEntityId: null,
    upstreamEntityName: null,
    pickupServiceEntityId: 'own-hw',
    deliveryServiceEntityId: 'own-hw',
    shipFromWarehouseId: 'wh-sh',
    shipFromWarehouseName: '星双耀上海大仓',
    shipFromWarehouseKind: 'xsy_port_warehouse',
    shipFromWarehouseRaw: null,
    shipToLocationId: 'wh-dc',
    shipToLocationName: '正新昆山DC仓',
    shipToWarehouseRaw: null,
    destinationCity: '江苏昆山',
    receiverName: '张收货',
    receiverPhone: '13800138000',
    receiverAddress: '昆山100号',
    customerReceivingTime: null,
    orderDate: '2026-06-10',
    fillDate: null,
    pickupDate: null,
    shippingDate: null,
    arrivalDate: '2026-06-12',
    actualReceivedDate: null,
    rawUpstreamContractNumber: null,
    rawDownstreamContractNumber: 'XS-2026-01',
    notes: null,
    createdAt: '2026-06-10T00:00:00Z',
    updatedAt: '2026-06-10T00:00:00Z',
    vehicles: [],
    lines: [
      {
        id: 'l-1',
        lineNo: 1,
        vehicleGroupId: 'vg-1',
        vehicleCode: 'PV-000001',
        vehicleNumber: '沪A12345',
        productId: 'prod-16',
        productCode: 'FP-000001',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        orderedBoxQty: 300,
        orderedQtyTon: 4.8,
        pickupBoxQty: null,
        pickupQtyTon: null,
        pickupStatus: 'pending_pickup',
        receivedBoxQty: null,
        receivedQtyTon: null,
        varianceBoxQty: null,
        varianceReason: null,
        receiptStatus: 'pending_receipt',
        batchText: null,
        pickupNotes: null,
        deliveryNotes: null,
        allocations: [
          {
            allocationId: 'a-1',
            contractDirection: 'sale',
            folioContractId: 'c-old',
            contractCode: 'FC-000001',
            contractTitle: '正新销售合同 XS-2026-01',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            allocatedOrderedBoxQty: 300,
            allocatedOrderedQtyTon: 4.8,
            allocatedPickupBoxQty: null,
            allocatedPickupQtyTon: null,
            allocatedReceivedBoxQty: null,
            allocatedReceivedQtyTon: null,
            varianceDisposition: 'keep_open',
          },
        ],
      },
    ],
    documents: [],
  },
]

interface FetchMockOptions {
  varianceCandidates?: Array<Record<string, unknown>>
  savedFreightPayloads?: Array<Record<string, unknown>>
  createdOtherCostPayloads?: Array<Record<string, unknown>>
  createdVariancePayloads?: Array<Record<string, unknown>>
}

function installFetchMock(
  createdOrderPayloads: Array<Record<string, unknown>> = [],
  options: FetchMockOptions = {},
) {
  const dynamicContracts: PactaContractSummary[] = [...mockContracts]
  const dynamicDetails = new Map<string, Record<string, unknown>>()
  const varianceCandidates = options.varianceCandidates ?? [
    {
      fulfillmentLineId: 'line-claim-1',
      executionId: 'exec-claim-1',
      dispatchBatchId: 'batch-claim-1',
      batchCode: 'PD-000099',
      vehicleGroupCode: 'PV-000099',
      productName: '紫维艺起酥油',
      packageUnit: '箱',
      pickupBoxQty: 100,
      receivedBoxQty: 92,
      varianceBoxQty: 8,
      varianceReason: '外箱破损折损',
      actualReceivedDate: '2026-06-15',
      purchaseContractId: 'c-buy-1',
      purchaseContractNumber: 'FC-000003',
      saleContractId: 'c-old',
      saleContractNumber: 'FC-000001',
      resolvedAmountItemId: null,
    },
  ]
  const vehicleGroups = [
    {
      vehicleGroupId: 'vg-1',
      vehicleGroupCode: 'PV-000001',
      vehicleNumber: '沪A12345',
      vehicleType: '9.6米冷藏车',
      driverName: '李师傅',
      batchIds: ['b-1'],
      batchCodes: ['PD-000001'],
      lineCount: 1,
      businessDispatchedTonnage: '10.000',
      businessReceivedTonnage: '10.000',
      hasAllReceivedTonnage: true,
      externalSharedTonnage: '0',
      externalTonnageNote: null,
      existingFreightOrder: null,
    },
  ]
  const otherCosts = [
    {
      id: 'oc-1',
      dealId: 'deal-1',
      dealName: '正新薯条业务',
      contractId: 'c-old',
      contractNumber: 'FC-000001',
      costType: 'warehousing',
      label: '6月上海仓冷藏费',
      currency: 'CNY',
      periodStart: '2026-06-01',
      periodEnd: '2026-06-30',
      expectedPaymentDate: '2026-07-05',
      notes: '',
      estimatedAmount: '1200.00',
      actualAmount: '0.00',
      offsetAmount: '0.00',
      effectiveAmount: '1200.00',
      status: 'estimated',
      createdAt: '2026-06-01T00:00:00Z',
      updatedAt: '2026-06-01T00:00:00Z',
    },
  ]
  const amountItems = [
    {
      id: 'amt-1',
      contractId: 'c-old',
      contractNumber: 'FC-000001',
      dealId: 'deal-1',
      dealName: '正新薯条业务',
      executionId: null,
      amountType: 'compensation',
      financialEffect: 'decrease_receivable',
      amount: '500.00',
      currency: 'CNY',
      occurredOn: '2026-06-12',
      expectedPaymentDate: '2026-06-20',
      status: 'expected',
      reason: '外箱挤压折让',
      notes: '',
      createdAt: '2026-06-12T00:00:00Z',
    },
  ]

  const businessExpenses: Array<Record<string, unknown>> = [
    {
      id: 'exp-1',
      code: 'BC-000001',
      referenceNo: 'PV-000001',
      costType: 'freight',
      label: '上海冷链干线运费',
      allocationScope: 'order_allocated',
      allocationBasis: 'auto_tonnage',
      borneBy: 'company',
      currency: 'CNY',
      dealId: 'deal-1',
      dealName: '正新薯条业务',
      ownEntityId: 'own-hw',
      ownEntityName: '恒伟实创（上海）有限公司',
      payeePartyId: 'carrier-1',
      payeePartyName: '顺丰冷运',
      periodStart: null,
      periodEnd: null,
      expectedPaymentDate: '2026-07-10',
      externalTonnageNote: null,
      notes: '',
      status: 'estimated',
      grossAmount: '3200.00',
      externalSharedTonnage: null,
      externalSharedAmount: null,
      estimatedAmount: '3200.00',
      actualAmount: '0.00',
      offsetAmount: '0.00',
      effectiveAmount: '3200.00',
      scopedAllocatedTotal: '3200.00',
      orderAllocations: [
        {
          id: 'oa-1',
          dispatchBatchId: 'b-1',
          batchCode: 'PD-000001',
          fulfillmentLineId: 'l-other-batch',
          productName: '紫维艺起酥油',
          customerGroupId: 'grp-zx',
          weightTon: '4.8000',
          weightSource: 'ordered',
          allocatedAmount: '3200.00',
          isManualOverride: false,
        },
      ],
      contracts: [
        {
          legalContractId: null,
          folioContractId: 'c-old',
          contractNumber: 'FC-000001',
          title: '正新销售合同 XS-2026-01',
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
      createdAt: '2026-06-10T00:00:00Z',
      updatedAt: '2026-06-10T00:00:00Z',
    },
    {
      id: 'exp-2',
      code: 'BC-000002',
      referenceNo: 'WH-202606',
      costType: 'warehousing',
      label: '6月上海仓冷藏费',
      allocationScope: 'contract_only',
      allocationBasis: null,
      borneBy: 'company',
      currency: 'CNY',
      dealId: 'deal-1',
      dealName: '正新薯条业务',
      ownEntityId: 'own-hw',
      ownEntityName: '恒伟实创（上海）有限公司',
      payeePartyId: null,
      payeePartyName: null,
      periodStart: '2026-06-01',
      periodEnd: '2026-06-30',
      expectedPaymentDate: '2026-07-05',
      externalTonnageNote: null,
      notes: '',
      status: 'estimated',
      grossAmount: '1200.00',
      externalSharedTonnage: null,
      externalSharedAmount: null,
      estimatedAmount: '1200.00',
      actualAmount: '0.00',
      offsetAmount: '0.00',
      effectiveAmount: '1200.00',
      scopedAllocatedTotal: null,
      orderAllocations: [],
      contracts: [
        {
          legalContractId: null,
          folioContractId: 'c-old',
          contractNumber: 'FC-000001',
          title: '正新销售合同 XS-2026-01',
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
      createdAt: '2026-06-01T00:00:00Z',
      updatedAt: '2026-06-01T00:00:00Z',
    },
  ]

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes('/orders') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
      createdOrderPayloads.push(payload)
      return new Response(
        JSON.stringify({
          dispatchBatchId: 'b-1',
          batchCode: 'PD-000001',
          lineIds: ['l-1'],
          allocationIds: ['a-1'],
          batch: mockBatches[0],
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/dispatches/b-1')) {
      return new Response(JSON.stringify({ batch: mockBatches[0] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/documents/export/')) {
      return new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="test.pdf"',
        },
      })
    }
    if (url.includes('/dispatches/document/resolve')) {
      return new Response(JSON.stringify({ pickupDocument: { signatureLayers: { pickup: [], delivery: [] } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/contract-editor/bootstrap')) {
      return new Response(
        JSON.stringify({
          nextCode: 'FC-000008',
          nextSequence: 8,
          currencies: ['CNY', 'USD', 'HKD', 'EUR'],
          recognition: { available: false, visionReady: false, provider: 'qwen', model: null },
          permissions: { canCreate: true, canEdit: true, canUpload: true },
          groups: [{ id: 'grp-zx', code: 'FG-000001', name: '正新集团' }],
          entities: [
            { id: 'own-hw', code: 'FE-000001', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', taxId: null, usage: ['我方主体'], roles: [], groupIds: [] },
            { id: 'cust-1', code: 'FE-000003', name: '上海正新食品有限公司', shortName: '上海正新', taxId: null, usage: ['往来主体'], roles: ['客户'], groupIds: ['grp-zx'] },
          ],
          products: [
            { id: 'prod-16', code: 'FP-000001', name: '紫维艺起酥油', specification: '16 kg/箱', packageUnit: '箱', unitWeightKg: 16 },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/contract-editor/drafts')) {
      return new Response(JSON.stringify({ drafts: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.endsWith('/contract-editor/contracts') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
      const id = 'c-new-1'
      const code = 'FC-000008'
      const title = String(payload.title ?? '新建测试合同')
      const contractKind = (payload.contractKind === 'sale' ? 'sale' : 'purchase') as 'sale' | 'purchase'
      const savedContract = {
        id,
        code,
        title,
        contractKind,
        documentNature: 'formal',
        status: 'active',
        signedDate: null,
        effectiveDate: null,
        expiryDate: null,
        currency: 'CNY',
        totalAmount: null,
        commercialTermsScope: 'unified',
        taxBasis: 'tax_inclusive',
        tradeTerm: null,
        priceBasis: 'delivered',
        paymentDays: null,
        customerGroupId: 'grp-zx',
        parentContractId: null,
        notes: '',
        version: 1,
        ownEntityIds: Array.isArray(payload.ownEntityIds) ? payload.ownEntityIds : ['own-hw'],
        counterpartyEntityIds: Array.isArray(payload.counterpartyEntityIds) ? payload.counterpartyEntityIds : ['cust-1'],
        productIds: [],
        productQuotas: [],
        partyRolesSummary: null,
        files: [],
        createdAt: '2026-06-20T00:00:00Z',
        updatedAt: '2026-06-20T00:00:00Z',
      }
      dynamicDetails.set(id, savedContract)
      dynamicContracts.unshift({
        contractId: id,
        code,
        title,
        contractKind,
        documentNature: 'formal',
        status: 'active',
        customerGroupId: 'grp-zx',
        customerGroupName: '正新集团',
        parentContractId: null,
        effectiveDate: null,
        expiryDate: null,
        ownEntityIds: ['own-hw'],
        ownEntityNames: ['恒伟实创'],
        counterpartyEntityIds: ['cust-1'],
        counterpartyEntityNames: ['上海正新'],
        dealId: null,
        dealCode: null,
        dealName: null,
        productProgress: [],
        orders: [],
        summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
      })
      return new Response(JSON.stringify({ contract: savedContract }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/contract-editor/contracts/c-new-1')) {
      return new Response(JSON.stringify({ contract: dynamicDetails.get('c-new-1') }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/contract-editor/contracts/c-old')) {
      return new Response(
        JSON.stringify({
          contract: {
            id: 'c-old',
            code: 'FC-000001',
            title: '正新销售合同 XS-2026-01',
            contractKind: 'sale',
            documentNature: 'formal',
            status: 'active',
            signedDate: '2026-05-01',
            effectiveDate: '2026-05-01',
            expiryDate: '2026-08-31',
            currency: 'CNY',
            totalAmount: 96000,
            commercialTermsScope: 'unified',
            taxBasis: 'tax_inclusive',
            tradeTerm: 'delivered',
            priceBasis: 'delivered',
            paymentDays: 30,
            customerGroupId: 'grp-zx',
            predecessorContractId: null,
            notes: '',
            version: 1,
            ownEntityIds: ['own-hw'],
            counterpartyEntityIds: ['cust-1'],
            productQuotas: [
              {
                id: 'q-1',
                productId: 'prod-16',
                agreedQuantity: 500,
                agreedUnit: '箱',
                unitWeightKg: 16,
                agreedQtyTon: 8,
                quotaDeductionBasis: 'auto_direction',
                pricingMode: 'unit_price',
                unitPrice: 192,
                lineTotalAmount: 96000,
                taxRate: 13,
                taxBasis: 'tax_inclusive',
                tradeTerm: 'delivered',
                priceBasis: 'delivered',
                paymentDays: 30,
                sortOrder: 0,
              },
            ],
            files: [],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/contract-editor/contracts/c-buy-1')) {
      return new Response(
        JSON.stringify({
          contract: {
            id: 'c-buy-1',
            code: 'FC-000003',
            title: '南侨上游采购合同 CG-2026-01',
            contractKind: 'purchase',
            documentNature: 'formal',
            status: 'active',
            signedDate: '2026-05-01',
            effectiveDate: '2026-05-01',
            expiryDate: '2026-09-30',
            currency: 'CNY',
            totalAmount: 360000,
            commercialTermsScope: 'unified',
            taxBasis: 'tax_inclusive',
            tradeTerm: 'delivered',
            priceBasis: 'delivered',
            paymentDays: 30,
            customerGroupId: 'grp-zx',
            parentContractId: null,
            notes: '',
            version: 1,
            ownEntityIds: ['own-hw'],
            counterpartyEntityIds: ['sup-1'],
            productIds: ['prod-16'],
            productQuotas: [
              {
                id: 'q-buy-1',
                productId: 'prod-16',
                agreedQuantity: 2000,
                agreedUnit: '箱',
                unitWeightKg: 16,
                agreedQtyTon: 32,
                quotaDeductionBasis: 'auto_direction',
                pricingMode: 'unit_price',
                unitPrice: 180,
                lineTotalAmount: 360000,
                taxRate: 13,
                taxBasis: 'tax_inclusive',
                tradeTerm: 'delivered',
                priceBasis: 'delivered',
                paymentDays: 30,
                sortOrder: 0,
              },
            ],
            partyRolesSummary: null,
            files: [],
            createdAt: '2026-05-01T00:00:00Z',
            updatedAt: '2026-05-01T00:00:00Z',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/customer-business/customers')) {
      return new Response(
        JSON.stringify({
          customers: [
            {
              key: 'group:grp-zx',
              kind: 'group',
              recordId: 'grp-zx',
              code: 'FG-000001',
              name: '正新集团',
              dealCount: 1,
              saleContractCount: dynamicContracts.filter((c) => c.contractKind === 'sale').length,
              purchaseContractCount: dynamicContracts.filter((c) => c.contractKind === 'purchase').length,
              saleTotalTon: 8,
              saleMissingTonCount: 0,
              saleAmountsByCurrency: [{ currency: 'CNY', amount: '96000.00' }],
              saleAmountMissingCount: 0,
            },
          ],
          specialBuckets: {
            stockpilePurchase: { key: '__stockpile_purchase__', label: '备货与公共采购', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 },
            pendingAttribution: { key: '__pending_attribution__', label: '待确认归属', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 },
          },
          allSummary: {
            totalCustomerCount: 1,
            totalDealCount: 1,
            totalContractCount: dynamicContracts.length,
            saleContractCount: dynamicContracts.filter((c) => c.contractKind === 'sale').length,
            purchaseContractCount: dynamicContracts.filter((c) => c.contractKind === 'purchase').length,
          },
          hostCapabilities: { canAccessPacta: true, canWriteContracts: true, canAssignOwner: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/customer-business/workspace')) {
      const toRow = (c: PactaContractSummary) => ({
        folioContractId: c.contractId,
        legalContractId: c.contractId,
        code: c.code,
        title: c.title,
        contractNumber: c.title || c.code,
        contractKind: c.contractKind,
        documentNature: c.documentNature,
        addendumMode: null,
        parentContractId: c.parentContractId,
        status: 'active',
        customerKey: 'group:grp-zx',
        customerGroupId: c.customerGroupId,
        customerGroupName: c.customerGroupName,
        dealId: c.dealId,
        dealCode: c.dealCode,
        dealName: c.dealName,
        subBusinessId: c.dealId ?? '__ungrouped__',
        ownEntityIds: c.ownEntityIds,
        ownEntityNames: c.ownEntityNames,
        counterpartyEntityIds: c.counterpartyEntityIds,
        counterpartyEntityNames: c.counterpartyEntityNames,
        productIds: c.productProgress.map((p) => p.productId),
        productNames: c.productProgress.map((p) => p.productName),
        currency: 'CNY',
        totalTaxInclusiveAmount: c.contractKind === 'sale' ? '96000.00' : '360000.00',
        amountMissingReason: null,
        agreedQuantity: c.productProgress[0]?.agreedQuantity ?? null,
        agreedUnit: c.productProgress[0]?.agreedUnit ?? null,
        agreedTon: c.productProgress[0]?.agreedQtyTon ?? null,
        tonMissingReason: null,
        isFrameworkUnlimited: false,
        isExcludedFromDenominator: c.contractKind !== 'sale',
        denominatorExclusionReason: null,
        pendingPickupBoxQty: 0,
        inTransitBoxQty: 0,
        receivedBoxQty: 0,
        pendingPickupTon: 0,
        inTransitTon: 0,
        receivedTon: 0,
        orderCount: c.orders.length,
        costCount: 0,
        financeStatus: null,
        linkedSaleContracts: [],
        isSharedAcrossCustomers: false,
        signedDate: c.effectiveDate,
        effectiveDate: c.effectiveDate,
        expiryDate: c.expiryDate,
        createdAt: c.createdAt ?? '2026-05-02T00:00:00Z',
        version: 1,
      })
      return new Response(
        JSON.stringify({
          customer: { key: 'group:grp-zx', kind: 'group', recordId: 'grp-zx', code: 'FG-000001', name: '正新集团', entityNames: ['上海正新'] },
          statusFilter: 'active',
          subBusinesses: [
            {
              id: 'deal-1',
              code: '20260601-ZXJT-001',
              name: '正新薯条业务',
              tradeType: '内贸',
              customerGroupId: 'grp-zx',
              customerGroupName: '正新集团',
              ownerAuthUserId: 'admin-1',
              ownerDisplayName: '系统管理员',
              status: 'active',
              isVirtual: false,
              isWritableTarget: true,
              isSlicedAcrossCustomers: false,
              saleContractCount: 1,
              purchaseContractCount: 1,
              orderCount: 1,
              costCount: 2,
              dealOnlyCostCount: 1,
              saleTon: 8,
              saleTonCoveredCount: 1,
              saleTonMissingCount: 0,
              saleTonSharePercent: 100,
              saleAmountsByCurrency: [{ currency: 'CNY', amount: '96000.00', sharePercent: 100 }],
              saleAmountMissingCount: 0,
              canDelete: false,
            },
          ],
          shareSummary: {
            tonnage: {
              totalTon: 8,
              coveredCount: 1,
              missingCount: 0,
              segments: [{ subBusinessId: 'deal-1', name: '正新薯条业务', valueTon: 8, sharePercent: 100, isVirtual: false }],
            },
            currencies: [{
              currency: 'CNY',
              totalAmount: '96000.00',
              coveredCount: 1,
              segments: [{ subBusinessId: 'deal-1', name: '正新薯条业务', amount: '96000.00', sharePercent: 100, isVirtual: false }],
            }],
            amountMissingCount: 0,
          },
          salesContracts: dynamicContracts.filter((c) => c.contractKind === 'sale').map(toRow),
          purchaseContracts: dynamicContracts.filter((c) => c.contractKind === 'purchase').map(toRow),
          productOptions: [{ id: 'prod-16', name: '紫维艺起酥油' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/customer-business/orders')) {
      return new Response(
        JSON.stringify({
          scopeKind: 'contract',
          scopeId: 'c-old',
          scopeLabel: '正新销售合同 XS-2026-01',
          customerName: '正新集团',
          parentDeal: { id: 'deal-1', code: '20260601-ZXJT-001', name: '正新薯条业务' },
          orders: [],
          summary: { totalOrderCount: 0, totalOrderedTon: null, totalReceivedTon: null, contractAmountsByCurrency: [], missingAmountCount: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/customer-business/lineage-options')) {
      return new Response(
        JSON.stringify({
          customers: [
            {
              key: 'group:grp-zx',
              kind: 'group',
              code: 'FG-ZX',
              name: '正新集团',
              dealCount: 1,
              saleContractCount: 1,
              purchaseContractCount: 1,
            },
          ],
          deals: [
            {
              id: 'deal-1',
              code: '20260601-ZXJT-001',
              name: '正新薯条业务',
              customerKey: 'group:grp-zx',
              customerName: '正新集团',
              saleContractCount: 1,
              purchaseContractCount: 1,
              orderCount: 1,
            },
          ],
          contracts: [
            {
              folioContractId: 'c-old',
              code: 'XS-2026-01',
              contractNumber: 'XS-2026-01',
              title: '正新销售合同 XS-2026-01',
              kind: 'sale',
              counterpartyName: '正新食品',
              dealId: 'deal-1',
              dealName: '正新薯条业务',
              customerKey: 'group:grp-zx',
              quantityTon: 10,
            },
          ],
          batches: [],
          defaultAnchor: {
            anchorKind: 'deal',
            anchorId: 'deal-1',
            label: '正新薯条业务',
            customerKey: 'group:grp-zx',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/customer-business/lineage')) {
      return new Response(
        JSON.stringify({
          anchor: {
            anchorKind: 'deal',
            anchorId: 'deal-1',
            folioContractId: null,
            contractKind: null,
            dealId: 'deal-1',
            code: '20260601-ZXJT-001',
            title: '正新薯条业务',
            customerKey: 'group:grp-zx',
            customerName: '正新集团',
          },
          upstreamPurchases: [],
          fulfillmentHub: {
            batches: [],
            totalBatchCount: 0,
            hasMoreBatches: false,
            batchLimit: 5,
            supplyPlans: [],
            contractLinkBridges: [],
            costSummaryByBorneAndCurrency: [],
            costs: [],
            dealBundleCostCount: 0,
          },
          downstreamSales: [],
          attribution: {
            nodeId: 'customer:group:grp-zx',
            customerKey: 'group:grp-zx',
            kind: 'group',
            code: 'FG-ZX',
            name: '正新集团',
            entityNames: ['正新食品'],
            shareSummary: {
              tonnage: { totalTon: 10, coveredCount: 1, missingCount: 0, segments: [] },
              currencies: [],
              amountMissingCount: 0,
            },
            subBusinesses: [],
          },
          edges: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/customer-business/costs')) {
      return new Response(
        JSON.stringify({
          scopeKind: 'contract',
          scopeId: 'c-old',
          scopeLabel: '正新销售合同 XS-2026-01',
          customerName: '正新集团',
          parentDeal: { id: 'deal-1', code: '20260601-ZXJT-001', name: '正新薯条业务' },
          dealBundleCostCount: 0,
          costs: [],
          summaryByBorneAndCurrency: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/deals')) {
      return new Response(
        JSON.stringify({ deals: [], ungroupedContracts: [], owners: [], tradeTypes: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/bootstrap')) {
      return new Response(JSON.stringify(mockBootstrap), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('/contracts/split-preview')) {
      return new Response(
        JSON.stringify({
          preview: {
            primaryContractId: 'c-old',
            requestedBoxQty: 700,
            primaryAvailableBoxQty: 500,
            needsSplit: true,
            allocations: [
              { folioContractId: 'c-old', contractCode: 'FC-000001', contractTitle: '正新销售合同 XS-2026-01', allocatedBoxQty: 500, allocatedTon: 8, allocationMode: 'cross_contract_split', splitSequence: 0, allocationStatus: 'confirmed' },
              { folioContractId: 'c-new', contractCode: 'FC-000002', contractTitle: '正新续签销售合同 XS-2026-02', allocatedBoxQty: 200, allocatedTon: 3.2, allocationMode: 'cross_contract_split', splitSequence: 1, allocationStatus: 'confirmed' },
            ],
            overflowPendingBoxQty: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/contracts')) {
      return new Response(JSON.stringify({ contracts: dynamicContracts }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('/dispatches')) {
      return new Response(JSON.stringify({ batches: mockBatches }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('/pending-attributions')) {
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('/admin/users')) {
      return new Response(JSON.stringify({ users: [mockBootstrap.preferences] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('/invoice-submissions')) {
      return new Response(
        JSON.stringify({
          submissions: [
            {
              id: 'sub-ret-1',
              code: 'PI-000009',
              submissionKind: 'sale_invoice',
              fileName: 'returned.pdf',
              mimeType: 'application/pdf',
              byteSize: 1024,
              fileSha256: 'sha-ret',
              customerGroupId: 'grp-zx',
              counterpartyEntityId: 'cust-1',
              status: 'returned',
              submitterNote: '',
              returnReasonCode: 'unclear_scan',
              returnReasonLabel: '发票扫描件/图片不清晰，无法辨认',
              previewRecognition: null,
              submittedByAuthUserId: 'admin-1',
              submittedByDisplayName: '系统管理员',
              reviewedAt: '2026-06-11T00:00:00Z',
              createdAt: '2026-06-10T00:00:00Z',
              updatedAt: '2026-06-11T00:00:00Z',
              links: [{ linkKind: 'folio_contract', targetId: 'c-old' }],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/costs/expenses') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
      options.createdOtherCostPayloads?.push(payload)
      const created = {
        ...businessExpenses[1],
        id: `exp-new-${businessExpenses.length + 1}`,
        code: `BC-00000${businessExpenses.length + 1}`,
        costType: String(payload.costType ?? 'warehousing'),
        label: String(payload.label ?? '新增业务费用'),
        referenceNo: payload.referenceNo ? String(payload.referenceNo) : null,
        allocationScope: String(payload.allocationScope ?? 'contract_only'),
        allocationBasis: payload.allocationBasis ? String(payload.allocationBasis) : null,
        grossAmount: String(payload.grossAmount ?? '0.00'),
        effectiveAmount: String(payload.grossAmount ?? '0.00'),
        estimatedAmount: String(payload.grossAmount ?? '0.00'),
      }
      businessExpenses.unshift(created)
      return new Response(JSON.stringify({ item: created }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/costs/expenses')) {
      return new Response(JSON.stringify({ items: businessExpenses }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/costs/freight/vehicle-groups/') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
      options.savedFreightPayloads?.push(payload)
      return new Response(JSON.stringify({ vehicleGroup: vehicleGroups[0] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/costs/freight')) {
      return new Response(
        JSON.stringify({
          vehicleGroups,
          carriers: [{ id: 'carrier-1', name: '顺丰冷运' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/costs/other') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
      options.createdOtherCostPayloads?.push(payload)
      return new Response(JSON.stringify({ item: otherCosts[0] }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/costs/other')) {
      return new Response(
        JSON.stringify({
          items: otherCosts,
          deals: [{ id: 'deal-1', code: '20260601-ZXJT-001', name: '正新薯条业务' }],
          contracts: [
            { id: 'c-old', contractNumber: 'FC-000001', title: '正新销售合同 XS-2026-01', dealId: 'deal-1' },
            { id: 'c-buy-1', contractNumber: 'FC-000003', title: '南侨上游采购合同 CG-2026-01', dealId: 'deal-1' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/costs/variances') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
      options.createdVariancePayloads?.push(payload)
      return new Response(JSON.stringify({ item: amountItems[0] }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.includes('/costs/variances')) {
      return new Response(
        JSON.stringify({
          candidates: varianceCandidates,
          amountItems,
          contracts: [
            { id: 'c-old', contractNumber: 'FC-000001', title: '正新销售合同 XS-2026-01', direction: 'sale' },
            { id: 'c-buy-1', contractNumber: 'FC-000003', title: '南侨上游采购合同 CG-2026-01', direction: 'purchase' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/trada/passauth/api/')) {
      return new Response(JSON.stringify({ theme: 'turquoise' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
}

describe('Pacta App workspace', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    window.localStorage?.clear?.()
    clearAllPactaCaches()
    window.history.replaceState(null, '', '/trada/pacta/')
    installFetchMock()
  })

  afterEach(() => {
    window.localStorage?.clear?.()
    clearAllPactaCaches()
    vi.restoreAllMocks()
  })

  it('supports all 3 unified dual-contract entry points: from sale contract, from purchase contract with same-deal recommendation, and direct 开始制单', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    vi.restoreAllMocks()
    installFetchMock(createdPayloads)

    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('正新销售合同 XS-2026-01')).toBeInTheDocument()
    expect(screen.getByText('南侨上游采购合同 CG-2026-01')).toBeInTheDocument()
    expect(screen.getByText(/500 箱/)).toBeInTheDocument()

    // Sidebar tray groups
    expect(screen.getAllByText('合同与业务').length).toBeGreaterThan(0)
    expect(screen.getAllByText('订单与运输').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '合同录入' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '合同管理' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '业务链路看板' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '制单台' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '订单管理' }).length).toBeGreaterThan(0)

    // Entry 1: From downstream sale contract via row context menu -> jumps to left-sidebar 制单台 page (no modal)
    // Because deal-1 has exactly 1 active purchase contract (CG-2026-01), both sides auto-fill!
    const saleRow = screen.getByText('正新销售合同 XS-2026-01').closest('tr') as HTMLElement
    fireEvent.contextMenu(saleRow, { clientX: 200, clientY: 160 })
    const rowMenu = await screen.findByRole('menu')
    await user.click(within(rowMenu).getByRole('menuitem', { name: '发起排车制单' }))
    expect(await screen.findByRole('heading', { level: 1, name: '制单台' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: '自动识别' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: '提货单信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: '送货单信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: '产品和运输信息' })).toBeInTheDocument()

    // Enter quantity, dates & vehicle info and click「制单并导出」-> deducts both contracts immediately
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:mock') })
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    }
    const pickupQtyInput = await screen.findByLabelText('发运箱数')
    await user.type(pickupQtyInput, '120')
    fireEvent.change(screen.getByLabelText('提货日期'), { target: { value: '2026-12-15' } })
    await user.type(screen.getByLabelText('车牌号'), '豫J27921')
    await user.type(screen.getByLabelText('司机姓名'), '赵德柱')
    await user.type(screen.getByLabelText('司机电话'), '13603937715')
    await user.type(screen.getByLabelText('司机身份证'), '41092819880512341X')
    const exportBtn = await screen.findByRole('button', { name: '制单并导出' })
    await waitFor(() => expect(exportBtn).not.toBeDisabled())
    await user.click(exportBtn)

    await waitFor(() => {
      expect(createdPayloads).toHaveLength(1)
    })
    const firstLine = (createdPayloads[0]!.lines as Array<{ allocations: Array<{ contractDirection: string; folioContractId: string; allocatedOrderedBoxQty: number }> }>)[0]!
    expect(firstLine.allocations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ contractDirection: 'purchase', folioContractId: 'c-buy-1', allocatedOrderedBoxQty: 120 }),
        expect.objectContaining({ contractDirection: 'sale', folioContractId: 'c-old', allocatedOrderedBoxQty: 120 }),
      ]),
    )

    // Entry 2: Navigate to 订单管理 and click「去制单台」-> jumps to blank 制单台
    await user.click(screen.getAllByRole('button', { name: /订单管理/ })[0]!)
    const startBtn = await screen.findByRole('button', { name: '去制单台' })
    await user.click(startBtn)
    expect(await screen.findByRole('heading', { level: 1, name: '制单台' })).toBeInTheDocument()
  })

  it('keeps the current page selected when the app reloads via URL query and silently redirects legacy dispatch/pending views', async () => {
    window.history.replaceState(null, '', '/trada/pacta/?view=dispatch')
    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '订单管理' })).toBeInTheDocument()
    const ordersNav = screen.getAllByRole('button', { name: /订单管理/ })[0]
    expect(ordersNav).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('button', { name: /提货与运输/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /待归属单据/ })).not.toBeInTheDocument()
  })

  it('mounts 业务链路看板 under 合同与业务 via ?view=business-lineage and cleans up dedicated params on leave', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByText('正新销售合同 XS-2026-01')
    await user.click(screen.getAllByRole('button', { name: '业务链路看板' })[0]!)

    expect(await screen.findByTestId('customer-business-lineage-board')).toBeInTheDocument()
    expect(await screen.findByTestId('cbp-ln-customer-ledger')).toHaveTextContent('正新集团')
    await waitFor(() => {
      expect(window.location.search).toContain('view=business-lineage')
      expect(window.location.search).toContain('lineageAnchorKind=deal')
    })

    // Leaving business-lineage cleans up lineage-dedicated URL params
    await user.click(screen.getAllByRole('button', { name: '合同管理' })[0]!)
    await waitFor(() => {
      expect(window.location.search).toContain('view=contracts')
      expect(window.location.search).not.toContain('lineageAnchorKind=')
      expect(window.location.search).not.toContain('lineageAnchorId=')
    })
  })

  it('switches to Preferences and admin Pacta Settings from the bottom sidebar tray', async () => {
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('正新销售合同 XS-2026-01')).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: '偏好设置' })[0]!)
    expect(await screen.findByRole('tab', { name: '个人签名' })).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: 'Pacta 设置' })[0]!)
    expect(await screen.findByRole('tab', { name: '账号与权限' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '大仓与规则' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '同步与审计' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '发运章管理' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '合同归组' })).not.toBeInTheDocument()
    expect(screen.getAllByText('费用与票据').length).toBeGreaterThan(0)
    expect(screen.queryByText('费用与差额')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '费用管理' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: /发票提交/ }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '整车运费' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '业务杂费' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '货损与差额' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '印章与签名' })).not.toBeInTheDocument()
  })

  it('mounts the shared 合同录入 page with keep-alive and supports inline contract editing inside detail tab', async () => {
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('正新销售合同 XS-2026-01')).toBeInTheDocument()

    // Open inline edit inside contract detail tab via row context menu (no modal)
    const saleRow = screen.getByText('正新销售合同 XS-2026-01').closest('tr') as HTMLElement
    fireEvent.contextMenu(saleRow, { clientX: 200, clientY: 160 })
    const rowMenu = await screen.findByRole('menu')
    await user.click(within(rowMenu).getByRole('menuitem', { name: '编辑合同' }))
    expect(await screen.findByRole('tab', { name: '销 · 正新销售合同 XS-2026-01' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByDisplayValue('正新销售合同 XS-2026-01')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消编辑' }))
    expect(await screen.findByText('约定产品与余量进度')).toBeInTheDocument()

    // Navigate to shared 合同录入 page via left nav
    await user.click(screen.getAllByRole('button', { name: '合同录入' })[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: '合同录入' })).toBeInTheDocument()
    expect(await screen.findByRole('tab', { name: 'FC-000008' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByText('FC-000008').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByRole('button', { name: /^草稿/ })).toBeInTheDocument()
    expect(screen.getByText('整份合同统一')).toBeInTheDocument()
    expect(screen.getByText('按产品分别设置')).toBeInTheDocument()

    // Live subtotal calculation in product details (shown in both row subtotal and contract total)
    const qtyInput = screen.getByLabelText('数量')
    const priceInput = screen.getByLabelText('单价')
    await user.type(qtyInput, '100')
    await user.type(priceInput, '250')
    expect((await screen.findAllByText(/25,000\.00/)).length).toBeGreaterThanOrEqual(2)

    // Switching commercial terms between unified and per-product carries over paymentDays
    const paymentInput = screen.getByLabelText(/账期（天）/)
    await user.type(paymentInput, '45')
    await user.click(screen.getByRole('button', { name: '按产品分别设置' }))
    expect(screen.getByLabelText(/账期（天）/)).toHaveValue('45')

    // Switch 合同录入 -> 偏好设置 -> 合同录入: keeps 合同录入 mounted without losing input or rendering top DocumentTabsBar
    await user.click(screen.getAllByRole('button', { name: '偏好设置' })[0]!)
    expect(await screen.findByRole('tab', { name: '个人签名' })).toBeInTheDocument()
    expect(screen.queryByRole('tablist', { name: '合同管理标签' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tablist', { name: '制单草稿' })).not.toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: '合同录入' })[0]!)
    expect(screen.getByLabelText(/账期（天）/)).toHaveValue('45')
  })

  it('decouples 合同管理 multi-contract detail tabs from 制单台 multi-draft tabs without cross-menu jumps', async () => {
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('正新销售合同 XS-2026-01')).toBeInTheDocument()
    // 合同管理 has its own tab bar with '+' 新录入合同 button (distinct from 制单台's 新建制单草稿)
    expect(screen.getByRole('tablist', { name: '合同管理标签' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新录入合同' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建制单草稿' })).not.toBeInTheDocument()

    // Open two contract detail tabs via row menu and switch between them without leaving 合同管理
    fireEvent.contextMenu(screen.getByText('正新销售合同 XS-2026-01').closest('tr') as HTMLElement, { clientX: 200, clientY: 160 })
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '打开合同详情页签' }))
    expect(await screen.findByRole('tab', { name: '销 · 正新销售合同 XS-2026-01' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('view=contracts')
    expect(window.location.search).toContain('contractId=c-old')

    await user.click(screen.getByRole('tab', { name: '合同管理' }))
    fireEvent.contextMenu(screen.getByText('南侨上游采购合同 CG-2026-01').closest('tr') as HTMLElement, { clientX: 200, clientY: 160 })
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '打开合同详情页签' }))
    expect(await screen.findByRole('tab', { name: '采 · 南侨上游采购合同 CG-2026-01' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('contractId=c-buy-1')

    // Close second contract tab -> focuses first contract tab, stays in 合同管理
    await user.click(screen.getByRole('button', { name: '关闭 采 · 南侨上游采购合同 CG-2026-01' }))
    expect(screen.getByRole('tab', { name: '销 · 正新销售合同 XS-2026-01' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByRole('button', { name: '合同管理' })[0]).toHaveAttribute('aria-current', 'page')

    // Navigate to 制单台 -> owns independent multi-draft tab bar without fake ledger tab
    await user.click(screen.getAllByRole('button', { name: '制单台' })[0]!)
    expect(await screen.findByRole('tablist', { name: '制单草稿' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '合同履约台账' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '制单草稿 #1' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('button', { name: '关闭 制单草稿 #1' })).not.toBeInTheDocument()

    // Add a second draft tab and close it -> stays in 制单台
    await user.click(screen.getByRole('button', { name: '新建制单草稿' }))
    expect(await screen.findByRole('tab', { name: '制单草稿 #2' })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('button', { name: '关闭 制单草稿 #2' }))
    expect(screen.queryByRole('tab', { name: '制单草稿 #2' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '制单草稿 #1' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByRole('button', { name: '合同管理' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '制单台' })[0]).toHaveAttribute('aria-current', 'page')
  })

  it('opens a blank 新录入合同 tab from + or 录入合同, tracks dirty/close confirmation, and converts to detail tab on save', async () => {
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('正新销售合同 XS-2026-01')).toBeInTheDocument()

    // Click '+' on 合同管理 DocumentTabsBar -> opens a blank new contract tab showing Folio code once bootstrap loads
    await user.click(screen.getByRole('button', { name: '新录入合同' }))
    const newTab = await screen.findByRole('tab', { name: 'FC-000008' })
    expect(newTab).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('view=contracts')
    expect(window.location.search).not.toContain('contractId=')

    const titleInput = await screen.findByPlaceholderText('请填写合同名称或对方合同号')
    expect(titleInput).toHaveValue('')
    expect(screen.queryByPlaceholderText('纸质或对方编号，留空沿用 Folio 编号')).toBeNull()
    expect(newTab.querySelector('[aria-label="未保存草稿"]')).toBeNull()

    // Typing updates the tab label live, marks dirty, and clearing falls back to Folio code
    await user.type(titleInput, '临时草稿合同')
    const renamedTab = await screen.findByRole('tab', { name: /^临时草稿合同/ })
    expect(renamedTab.querySelector('[aria-label="未保存草稿"]')).not.toBeNull()

    await user.click(screen.getByRole('button', { name: '关闭 临时草稿合同' }))
    expect(await screen.findByText('关闭未保存的新录入合同？')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByRole('tab', { name: /^临时草稿合同/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭 临时草稿合同' }))
    await user.click(await screen.findByRole('button', { name: '放弃内容并关闭' }))
    expect(screen.queryByRole('tab', { name: /^临时草稿合同/ })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '合同管理' })).toHaveAttribute('aria-selected', 'true')

    // In-page [新建 ▾] -> 新建采购合同 stays inside 合同管理 and opens a blank tab (no cross-menu jump)
    await user.click(screen.getByRole('button', { name: '新建' }))
    await user.click(await screen.findByRole('menuitem', { name: '新建采购合同' }))
    expect(screen.getAllByRole('button', { name: '合同管理' })[0]).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByRole('tab', { name: 'FC-000008' })).toHaveAttribute('aria-selected', 'true')

    const freshTitleInput = await screen.findByPlaceholderText('请填写合同名称或对方合同号')
    expect(freshTitleInput).toHaveValue('')
    await user.type(freshTitleInput, '新建采购框架合同 CG-2026-NEW')
    expect(await screen.findByRole('tab', { name: /^新建采购框架合同 CG-2026-NEW/ })).toHaveAttribute('aria-selected', 'true')

    // Select required own entity & counterparty
    await user.click(screen.getByRole('combobox', { name: /我方主体/ }))
    await user.click(await screen.findByRole('option', { name: /恒伟实创/ }))
    await user.click(screen.getByRole('combobox', { name: /供应商|往来主体/ }))
    await user.click(await screen.findByRole('option', { name: /上海正新/ }))

    // Save -> smoothly converts the new tab into the saved contract detail tab and updates ledger
    await user.click(screen.getByRole('button', { name: '保存合同' }))
    expect(await screen.findByRole('tab', { name: '采 · 新建采购框架合同 CG-2026-NEW' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: /^新建采购框架合同 CG-2026-NEW/ })).not.toBeInTheDocument()
    expect(window.location.search).toContain('contractId=c-new-1')

    await user.click(screen.getByRole('tab', { name: '合同管理' }))
    await waitFor(() => {
      expect(screen.getAllByText('新建采购框架合同 CG-2026-NEW').some((el) => Boolean(el.closest('td')))).toBe(true)
    })
  })

  it('navigates to 发票提交 from 费用与票据 sidebar group and shows returned badge count', async () => {
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('正新销售合同 XS-2026-01')).toBeInTheDocument()
    const navButtons = screen.getAllByRole('button', { name: /发票提交/ })
    expect(navButtons.length).toBeGreaterThan(0)
    await waitFor(() => {
      expect(screen.getByText('已退回发票，1 条待处理')).toBeInTheDocument()
    })

    await user.click(navButtons[0]!)
    expect(await screen.findByRole('heading', { name: '上传并提交发票' })).toBeInTheDocument()
    expect(await screen.findByText('PI-000009')).toBeInTheDocument()
    expect(window.location.search).toContain('view=invoices')
  })

  it('switches 费用管理 tabs with URL persistence, shows pending claim badge, and supports unified expense entry', async () => {
    const createdExpensePayloads: Array<Record<string, unknown>> = []
    vi.restoreAllMocks()
    installFetchMock([], { createdOtherCostPayloads: createdExpensePayloads })

    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('正新销售合同 XS-2026-01')).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: '费用管理' })[0]!)

    // Default tab is 业务费用, URL includes view=costs&tab=expenses
    expect(await screen.findByRole('tab', { name: '业务费用' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('view=costs')
    expect(window.location.search).toContain('tab=expenses')

    // Pending badge on 货损与扣款 tab
    const claimsTab = await screen.findByRole('tab', { name: /货损与扣款/ })
    expect(within(claimsTab).getByText('待定损货损，1 条待处理')).toBeInTheDocument()

    // Single unified table shows both order-allocated freight and contract-only warehousing rows
    expect(await screen.findByText(/PV-000001/)).toBeInTheDocument()
    expect(screen.getByText('6月上海仓冷藏费')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /整车运费/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /业务杂费/ })).not.toBeInTheDocument()

    // Open single unified expense entry modal and create a contract-level warehousing expense
    await user.click(screen.getAllByRole('button', { name: '登记费用' })[0]!)
    const expenseDialog = await screen.findByRole('dialog', { name: '登记业务费用' })
    await user.click(within(expenseDialog).getByRole('combobox', { name: /费用类型/ }))
    await user.click(await screen.findByRole('option', { name: '装卸费' }))
    await user.type(within(expenseDialog).getByLabelText(/费用说明/), '7月装卸人工费')
    await user.click(within(expenseDialog).getByRole('searchbox', { name: '搜索关联合同或订单' }))
    await user.click(within(expenseDialog).getByRole('checkbox', { name: /选择合同 FC-000001/ }))
    await user.type(within(expenseDialog).getByLabelText(/费用金额/), '650')
    await user.click(within(expenseDialog).getByRole('button', { name: '保存业务费用' }))

    await waitFor(() => {
      expect(createdExpensePayloads).toHaveLength(1)
    })
    expect(createdExpensePayloads[0]).toMatchObject({
      costType: 'handling',
      label: '7月装卸人工费',
      allocationScope: 'contract_only',
      contractIds: ['c-old'],
      grossAmount: '650',
    })

    // Open modal again, select an order line -> switches automatically to order-allocated mode with preview & save
    await user.click(screen.getAllByRole('button', { name: '登记费用' })[0]!)
    const modal2 = await screen.findByRole('dialog', { name: '登记业务费用' })
    await user.type(within(modal2).getByLabelText(/费用说明/), '新增冷链整车运费')
    await user.click(within(modal2).getByRole('searchbox', { name: '搜索关联合同或订单' }))
    await user.click(within(modal2).getByRole('checkbox', { name: /选择订单 PD-000001/ }))
    await user.type(within(modal2).getByLabelText(/费用金额/), '3500')
    expect(within(modal2).getByText(/3,500\.00/)).toBeInTheDocument()
    await user.click(within(modal2).getByRole('button', { name: '保存并按单分摊' }))

    await waitFor(() => {
      expect(createdExpensePayloads).toHaveLength(2)
    })
    expect(createdExpensePayloads[1]).toMatchObject({
      costType: 'freight',
      label: '新增冷链整车运费',
      allocationScope: 'order_allocated',
      grossAmount: '3500',
    })

    // Switch to 货损与扣款 tab -> updates URL tab=claims
    await user.click(screen.getByRole('tab', { name: /货损与扣款/ }))
    expect(window.location.search).toContain('tab=claims')
    expect(await screen.findByText('PD-000099')).toBeInTheDocument()
    expect(screen.getByText('外箱挤压折让')).toBeInTheDocument()
  })

  it('hides claim pending badge when zero pending items and supports legacy URL redirects including folio-signing-assets fallback', async () => {
    vi.restoreAllMocks()
    installFetchMock([], { varianceCandidates: [] })

    // 1. Legacy ?view=folio-signing-assets falls back smoothly to 合同管理
    window.history.replaceState(null, '', '/trada/pacta/?view=folio-signing-assets')
    const { unmount } = render(<App />)
    expect(await screen.findByText('正新销售合同 XS-2026-01')).toBeInTheDocument()
    expect(window.location.search).toContain('view=contracts')
    unmount()

    // 2. Legacy ?view=variances&contractId=c-old lands on 费用管理 -> 货损与扣款 with modal prefilled and 0 badge suppressed
    clearAllPactaCaches()
    window.history.replaceState(null, '', '/trada/pacta/?view=variances&contractId=c-old')
    render(<App />)
    const claimsTab = await screen.findByRole('tab', { name: /货损与扣款/ })
    expect(claimsTab).toHaveAttribute('aria-selected', 'true')
    expect(within(claimsTab).queryByText(/待处理/)).not.toBeInTheDocument()
    const claimDialog = await screen.findByRole('dialog', { name: '登记货损 / 差额与赔付' })
    expect(within(claimDialog).getByLabelText(/关联合同/)).toHaveValue('c-old')
  })

  it('redirects legacy ?view=freight&vehicleGroupId=vg-1 into 费用管理 业务费用 with unified expense modal prefilled', async () => {
    window.history.replaceState(null, '', '/trada/pacta/?view=freight&vehicleGroupId=vg-1')
    render(<App />)

    expect(await screen.findByRole('tab', { name: '业务费用' })).toHaveAttribute('aria-selected', 'true')
    const dialog = await screen.findByRole('dialog', { name: '登记业务费用' })
    expect(within(dialog).getByLabelText('已选费用归属对象')).toHaveTextContent('PD-000001')
    await userEvent.setup().click(within(dialog).getByRole('searchbox', { name: '搜索关联合同或订单' }))
    expect(within(dialog).getByRole('checkbox', { name: /选择订单 PD-000001/ })).toBeChecked()
    expect(window.location.search).toContain('view=costs')
    expect(window.location.search).toContain('tab=expenses')
  })
})
