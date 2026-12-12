import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_CUSTOMERS_KEY,
  createCustomerBusinessApi,
  CustomerBusinessLineageBoard,
  CustomerBusinessWorkbench,
  PENDING_ATTRIBUTION_BUCKET_KEY,
  STOCKPILE_PURCHASE_BUCKET_KEY,
  UNGROUPED_SUB_BUSINESS_ID,
  type CustomerBusinessApiClient,
  type CustomerBusinessCostsPayload,
  type CustomerBusinessLineageOptionsPayload,
  type CustomerBusinessLineagePayload,
  type CustomerBusinessOrdersPayload,
  type CustomerBusinessWorkspacePayload,
  type CustomerDirectoryPayload,
} from '../../../integrations/customerBusiness'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

function buildMockApi() {
  const directory: CustomerDirectoryPayload = {
    customers: [
      {
        key: 'group:grp-hd',
        kind: 'group',
        recordId: 'grp-hd',
        code: 'FG-000001',
        name: '华东烘焙集团',
        dealCount: 2,
        saleContractCount: 3,
        purchaseContractCount: 1,
        saleTotalTon: 120,
        saleMissingTonCount: 1,
        saleAmountsByCurrency: [
          { currency: 'CNY', amount: '600000.00' },
          { currency: 'USD', amount: '40000.00' },
        ],
        saleAmountMissingCount: 0,
      },
    ],
    specialBuckets: {
      stockpilePurchase: {
        key: STOCKPILE_PURCHASE_BUCKET_KEY,
        label: '备货与公共采购',
        dealCount: 0,
        contractCount: 2,
        saleContractCount: 0,
        purchaseContractCount: 2,
      },
      pendingAttribution: {
        key: PENDING_ATTRIBUTION_BUCKET_KEY,
        label: '待确认归属',
        dealCount: 0,
        contractCount: 1,
        saleContractCount: 1,
        purchaseContractCount: 0,
      },
    },
    allSummary: {
      totalCustomerCount: 1,
      totalDealCount: 2,
      totalContractCount: 6,
      saleContractCount: 4,
      purchaseContractCount: 2,
    },
    hostCapabilities: { canAccessPacta: true, canWriteContracts: true },
  }

  const workspace: CustomerBusinessWorkspacePayload = {
    customer: {
      key: 'group:grp-hd',
      kind: 'group',
      recordId: 'grp-hd',
      code: 'FG-000001',
      name: '华东烘焙集团',
      entityNames: ['华东烘焙中心有限公司'],
    },
    statusFilter: 'active',
    subBusinesses: [
      {
        id: 'deal-1',
        code: '20260401-HDHB-001',
        name: '华东冷链主业务',
        tradeType: '内贸',
        customerGroupId: 'grp-hd',
        customerGroupName: '华东烘焙集团',
        ownerAuthUserId: 'u-1',
        ownerDisplayName: '张业务',
        status: 'active',
        isVirtual: false,
        isWritableTarget: true,
        isSlicedAcrossCustomers: false,
        saleContractCount: 2,
        purchaseContractCount: 1,
        orderCount: 2,
        costCount: 2,
        dealOnlyCostCount: 1,
        saleTon: 90,
        saleTonCoveredCount: 1,
        saleTonMissingCount: 1,
        saleTonSharePercent: 75,
        saleAmountsByCurrency: [
          { currency: 'CNY', amount: '600000.00', sharePercent: 100 },
          { currency: 'USD', amount: '24000.00', sharePercent: 60 },
        ],
        saleAmountMissingCount: 0,
        canDelete: false,
      },
      {
        id: UNGROUPED_SUB_BUSINESS_ID,
        code: null,
        name: '未归组合同',
        tradeType: null,
        customerGroupId: 'grp-hd',
        customerGroupName: '华东烘焙集团',
        ownerAuthUserId: null,
        ownerDisplayName: null,
        status: 'active',
        isVirtual: true,
        isWritableTarget: false,
        isSlicedAcrossCustomers: false,
        saleContractCount: 1,
        purchaseContractCount: 0,
        orderCount: 0,
        costCount: 0,
        dealOnlyCostCount: 0,
        saleTon: 30,
        saleTonCoveredCount: 1,
        saleTonMissingCount: 0,
        saleTonSharePercent: 25,
        saleAmountsByCurrency: [
          { currency: 'USD', amount: '16000.00', sharePercent: 40 },
        ],
        saleAmountMissingCount: 0,
        canDelete: false,
      },
    ],
    shareSummary: {
      tonnage: {
        totalTon: 120,
        coveredCount: 2,
        missingCount: 1,
        segments: [
          { subBusinessId: 'deal-1', name: '华东冷链主业务', valueTon: 90, sharePercent: 75, isVirtual: false },
          { subBusinessId: UNGROUPED_SUB_BUSINESS_ID, name: '未归组合同', valueTon: 30, sharePercent: 25, isVirtual: true },
        ],
      },
      currencies: [
        {
          currency: 'CNY',
          totalAmount: '600000.00',
          coveredCount: 1,
          segments: [
            { subBusinessId: 'deal-1', name: '华东冷链主业务', amount: '600000.00', sharePercent: 100, isVirtual: false },
          ],
        },
        {
          currency: 'USD',
          totalAmount: '40000.00',
          coveredCount: 2,
          segments: [
            { subBusinessId: 'deal-1', name: '华东冷链主业务', amount: '24000.00', sharePercent: 60, isVirtual: false },
            { subBusinessId: UNGROUPED_SUB_BUSINESS_ID, name: '未归组合同', amount: '16000.00', sharePercent: 40, isVirtual: true },
          ],
        },
      ],
      amountMissingCount: 0,
    },
    salesContracts: [
      {
        folioContractId: 'fc-s1',
        legalContractId: 'lc-s1',
        code: 'FC-000101',
        title: '华东黄油销售合同',
        contractNumber: 'SA-2026-01',
        contractKind: 'sale',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        status: 'active',
        customerKey: 'group:grp-hd',
        customerGroupId: 'grp-hd',
        customerGroupName: '华东烘焙集团',
        dealId: 'deal-1',
        dealCode: '20260401-HDHB-001',
        dealName: '华东冷链主业务',
        subBusinessId: 'deal-1',
        ownEntityIds: ['own-1'],
        ownEntityNames: ['广荟食品'],
        counterpartyEntityIds: ['cust-1'],
        counterpartyEntityNames: ['华东烘焙中心'],
        productIds: ['prod-1'],
        productNames: ['安佳黄油'],
        currency: 'CNY',
        totalTaxInclusiveAmount: '600000.00',
        amountMissingReason: null,
        agreedQuantity: 3600,
        agreedUnit: '箱',
        agreedTon: 90,
        tonMissingReason: null,
        isFrameworkUnlimited: false,
        isExcludedFromDenominator: false,
        denominatorExclusionReason: null,
        pendingPickupBoxQty: 0,
        inTransitBoxQty: 400,
        receivedBoxQty: 800,
        pendingPickupTon: 0,
        inTransitTon: 10,
        receivedTon: 20,
        orderCount: 2,
        costCount: 1,
        financeStatus: {
          reconciliationStatus: 'reconciled',
          invoiceStatus: 'partially_invoiced',
          settlementStatus: 'unsettled',
          isLocked: false,
        },
        linkedSaleContracts: [],
        isSharedAcrossCustomers: false,
        signedDate: '2026-04-01',
        effectiveDate: '2026-04-01',
        expiryDate: '2026-12-31',
        createdAt: '2026-04-01T00:00:00Z',
        version: 1,
      },
      {
        folioContractId: 'fc-s2',
        legalContractId: 'lc-s2',
        code: 'FC-000102',
        title: '华东未归组美元销售',
        contractNumber: 'SA-2026-02',
        contractKind: 'sale',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        status: 'active',
        customerKey: 'group:grp-hd',
        customerGroupId: 'grp-hd',
        customerGroupName: '华东烘焙集团',
        dealId: null,
        dealCode: null,
        dealName: null,
        subBusinessId: UNGROUPED_SUB_BUSINESS_ID,
        ownEntityIds: ['own-1'],
        ownEntityNames: ['广荟食品'],
        counterpartyEntityIds: ['cust-1'],
        counterpartyEntityNames: ['华东烘焙中心'],
        productIds: ['prod-1'],
        productNames: ['安佳黄油'],
        currency: 'USD',
        totalTaxInclusiveAmount: '16000.00',
        amountMissingReason: null,
        agreedQuantity: 1200,
        agreedUnit: '箱',
        agreedTon: 30,
        tonMissingReason: null,
        isFrameworkUnlimited: false,
        isExcludedFromDenominator: false,
        denominatorExclusionReason: null,
        pendingPickupBoxQty: 0,
        inTransitBoxQty: 0,
        receivedBoxQty: 0,
        pendingPickupTon: 0,
        inTransitTon: 0,
        receivedTon: 0,
        orderCount: 0,
        costCount: 0,
        financeStatus: null,
        linkedSaleContracts: [],
        isSharedAcrossCustomers: false,
        signedDate: '2026-04-05',
        effectiveDate: '2026-04-05',
        expiryDate: '2026-12-31',
        createdAt: '2026-04-05T00:00:00Z',
        version: 1,
      },
    ],
    purchaseContracts: [
      {
        folioContractId: 'fc-p1',
        legalContractId: 'lc-p1',
        code: 'FC-000201',
        title: '恒天然配套采购合同',
        contractNumber: 'PO-2026-01',
        contractKind: 'purchase',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        status: 'active',
        customerKey: STOCKPILE_PURCHASE_BUCKET_KEY,
        customerGroupId: null,
        customerGroupName: null,
        dealId: null,
        dealCode: null,
        dealName: null,
        subBusinessId: UNGROUPED_SUB_BUSINESS_ID,
        ownEntityIds: ['own-1'],
        ownEntityNames: ['广荟食品'],
        counterpartyEntityIds: ['sup-1'],
        counterpartyEntityNames: ['恒天然贸易'],
        productIds: ['prod-1'],
        productNames: ['安佳黄油'],
        currency: 'CNY',
        totalTaxInclusiveAmount: '500000.00',
        amountMissingReason: null,
        agreedQuantity: 4000,
        agreedUnit: '箱',
        agreedTon: 100,
        tonMissingReason: null,
        isFrameworkUnlimited: false,
        isExcludedFromDenominator: true,
        denominatorExclusionReason: '采购合同不计入客户销售分母',
        pendingPickupBoxQty: 0,
        inTransitBoxQty: 0,
        receivedBoxQty: 1200,
        pendingPickupTon: 0,
        inTransitTon: 0,
        receivedTon: 30,
        orderCount: 2,
        costCount: 0,
        financeStatus: null,
        linkedSaleContracts: [
          {
            folioContractId: 'fc-s1',
            legalContractId: 'lc-s1',
            code: 'SA-2026-01',
            title: '华东黄油销售合同',
            evidenceKind: 'fulfilled',
            evidenceKinds: ['fulfilled', 'supply_link'],
            fulfilledTon: 20,
            plannedQuantity: 60,
            plannedUnit: '吨',
            tierLabel: '标准档',
          },
        ],
        isSharedAcrossCustomers: true,
        signedDate: '2026-03-20',
        effectiveDate: '2026-03-20',
        expiryDate: '2026-12-31',
        createdAt: '2026-03-20T00:00:00Z',
        version: 1,
      },
    ],
    productOptions: [{ id: 'prod-1', name: '安佳黄油' }],
  }

  const dealOrders: CustomerBusinessOrdersPayload = {
    scopeKind: 'deal',
    scopeId: 'deal-1',
    scopeLabel: '华东冷链主业务',
    customerName: '华东烘焙集团',
    parentDeal: null,
    orders: [
      {
        id: 'line-1',
        sourceKind: 'pacta_line',
        dispatchBatchId: 'batch-1',
        batchCode: 'PD-000101',
        vehicleGroupId: 'vg-1',
        vehicleGroupCode: 'PV-000011',
        vehicleNumber: '沪A·88990',
        fulfillmentLineId: 'line-1',
        executionId: null,
        dispatchDate: '2026-04-10',
        actualReceivedDate: '2026-04-11',
        productId: 'prod-1',
        productName: '安佳黄油',
        packageUnit: '箱',
        orderedBoxQty: 800,
        pickupBoxQty: 800,
        receivedBoxQty: 800,
        orderedQtyTon: 20,
        pickupQtyTon: 20,
        receivedQtyTon: 20,
        contractDirection: 'sale',
        saleContractId: 'fc-s1',
        saleContractCode: 'SA-2026-01',
        purchaseContractId: 'fc-p1',
        purchaseContractCode: 'PO-2026-01',
        purchaseAllocations: [
          {
            allocationId: 'alloc-p1',
            direction: 'purchase',
            isMaskedOutOfScope: false,
            folioContractId: 'fc-p1',
            legalContractId: 'lc-p1',
            contractCode: 'PO-2026-01',
            contractTitle: '华东黄油采购主合同',
            counterpartyName: '恒天然供应商',
            tierLabel: '标准档',
            orderedBoxQty: 500,
            pickupBoxQty: 500,
            receivedBoxQty: 500,
            orderedQtyTon: 12.5,
            pickupQtyTon: 12.5,
            receivedQtyTon: 12.5,
            currency: 'CNY',
            unitPrice: '10000',
            amount: '125000.00',
            amountMissingReason: null,
            costSourceMode: 'contract_tier',
            targetWarehouseName: null,
          },
          {
            allocationId: 'alloc-p2',
            direction: 'purchase',
            isMaskedOutOfScope: false,
            folioContractId: 'fc-p2',
            legalContractId: 'lc-p2',
            contractCode: 'PO-2026-02',
            contractTitle: '备货采购合同二',
            counterpartyName: '新莱特供应商',
            tierLabel: null,
            orderedBoxQty: 300,
            pickupBoxQty: 300,
            receivedBoxQty: 300,
            orderedQtyTon: 7.5,
            pickupQtyTon: 7.5,
            receivedQtyTon: 7.5,
            currency: 'CNY',
            unitPrice: '9800',
            amount: '73500.00',
            amountMissingReason: null,
            costSourceMode: 'contract_tier',
            targetWarehouseName: null,
          },
        ],
        saleAllocations: [
          {
            allocationId: 'alloc-s1',
            direction: 'sale',
            isMaskedOutOfScope: false,
            folioContractId: 'fc-s1',
            legalContractId: 'lc-s1',
            contractCode: 'SA-2026-01',
            contractTitle: '华东黄油销售合同',
            counterpartyName: '华东烘焙中心有限公司',
            tierLabel: null,
            orderedBoxQty: 800,
            pickupBoxQty: 800,
            receivedBoxQty: 800,
            orderedQtyTon: 20,
            pickupQtyTon: 20,
            receivedQtyTon: 20,
            currency: 'CNY',
            unitPrice: '13333.33',
            amount: '133333.33',
            amountMissingReason: null,
            costSourceMode: null,
            targetWarehouseName: null,
          },
        ],
        maskedPurchaseAllocationCount: 0,
        maskedSaleAllocationCount: 1,
        dealId: 'deal-1',
        dealName: '华东冷链主业务',
        currency: 'CNY',
        orderContractAmount: '133333.33',
        orderAmountMissingReason: null,
        costCount: 1,
        fulfillmentStatus: 'received',
        receiptStatus: 'received',
        financeStatus: null,
      },
    ],
    summary: {
      totalOrderCount: 1,
      totalOrderedTon: 20,
      totalReceivedTon: 20,
      contractAmountsByCurrency: [{ currency: 'CNY', amount: '133333.33' }],
      missingAmountCount: 0,
    },
  }

  const dealCosts: CustomerBusinessCostsPayload = {
    scopeKind: 'deal',
    scopeId: 'deal-1',
    scopeLabel: '华东冷链主业务',
    customerName: '华东烘焙集团',
    parentDeal: null,
    dealBundleCostCount: 0,
    costs: [
      {
        id: 'cost-bundle',
        code: 'BC-000101',
        costType: 'warehousing',
        label: '华东冷库统包月租',
        sourceScope: 'deal_bundle',
        allocationScope: 'contract_only',
        borneBy: 'company',
        currency: 'CNY',
        effectiveAmount: '12000.00',
        estimatedAmount: null,
        actualAmount: '12000.00',
        offsetAmount: null,
        scopedAmount: '12000.00',
        isScopeTruncated: false,
        status: 'actual',
        isLocked: false,
        reconciliationStatus: 'unreconciled',
        invoiceStatus: 'uninvoiced',
        settlementStatus: 'unsettled',
        payeePartyName: '洋山冷链',
        ownEntityName: '广荟食品',
        dealId: 'deal-1',
        dealName: '华东冷链主业务',
        contractRefs: [],
        matchedAllocationCount: 0,
        periodStart: null,
        periodEnd: null,
        expectedPaymentDate: '2026-04-20',
        notes: '',
        createdAt: '2026-04-12T00:00:00Z',
      },
      {
        id: 'cost-pooled',
        code: 'BC-000102',
        costType: 'freight',
        label: '跨集团拼车干线运费',
        sourceScope: 'order_allocated',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        currency: 'CNY',
        effectiveAmount: null,
        estimatedAmount: null,
        actualAmount: null,
        offsetAmount: null,
        scopedAmount: '4500.00',
        isScopeTruncated: true,
        status: 'actual',
        isLocked: false,
        reconciliationStatus: 'unreconciled',
        invoiceStatus: 'uninvoiced',
        settlementStatus: 'unsettled',
        payeePartyName: '申城物流',
        ownEntityName: '广荟食品',
        dealId: null,
        dealName: null,
        contractRefs: [],
        allocationLines: [
          {
            id: 'oca-1',
            targetKind: 'fulfillment_line',
            dispatchBatchId: 'batch-1',
            batchCode: 'PD-000101',
            fulfillmentLineId: 'line-1',
            executionId: null,
            contractCodes: ['SA-2026-01'],
            productName: '安佳黄油',
            allocatedAmount: '4500.00',
            inCurrentScope: true,
          },
        ],
        maskedAllocationCount: 1,
        matchedAllocationCount: 1,
        periodStart: null,
        periodEnd: null,
        expectedPaymentDate: '2026-04-18',
        notes: '',
        createdAt: '2026-04-11T00:00:00Z',
      },
    ],
    summaryByBorneAndCurrency: [
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '16500.00', itemCount: 2 },
    ],
  }

  const contractCosts: CustomerBusinessCostsPayload = {
    scopeKind: 'contract',
    scopeId: 'fc-s1',
    scopeLabel: 'SA-2026-01',
    customerName: '华东烘焙集团',
    parentDeal: { id: 'deal-1', code: '20260401-HDHB-001', name: '华东冷链主业务' },
    dealBundleCostCount: 1,
    costs: [dealCosts.costs[1]!],
    summaryByBorneAndCurrency: [
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '4500.00', itemCount: 1 },
    ],
  }

  const buildLineagePayload = (anchorKind: 'deal' | 'contract', anchorId: string): CustomerBusinessLineagePayload => ({
    anchor: {
      anchorKind,
      anchorId,
      folioContractId: anchorKind === 'contract' ? anchorId : null,
      contractKind: anchorKind === 'contract' ? (anchorId === 'fc-p1' ? 'purchase' : 'sale') : null,
      dealId: 'deal-1',
      code: anchorId === 'fc-p1' ? 'PO-2026-01' : anchorId === 'deal-1' ? '20260401-HDHB-001' : 'SA-2026-01',
      title: anchorId === 'fc-p1' ? 'PO-2026-01 · 华东黄油采购主合同' : 'SA-2026-01 · 华东黄油销售合同',
      customerKey: 'group:grp-hd',
      customerName: '华东烘焙集团',
    },
    upstreamPurchases: [
      {
        nodeId: 'purchase:fc-p1',
        kind: 'purchase_contract',
        isAnchor: anchorKind === 'contract' && anchorId === 'fc-p1',
        folioContractId: 'fc-p1',
        legalContractId: 'lc-p1',
        code: 'PO-2026-01',
        title: '华东黄油采购主合同',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        parentContractCode: null,
        supplierNames: ['恒天然供应商'],
        ownEntityNames: ['广荟食品'],
        productNames: ['安佳黄油'],
        agreedTon: 100,
        agreedQuantity: 4000,
        agreedUnit: '箱',
        currency: 'CNY',
        totalTaxInclusiveAmount: '500000.00',
        amountMissingReason: null,
        evidenceKind: 'fulfilled',
        linkedFulfilledTon: 20,
        linkedPlannedQty: 60,
        linkedPlannedUnit: '吨',
        relatedAddendums: [],
        otherDestinations: [
          {
            folioContractId: 'fc-s1',
            code: 'SA-2026-01',
            title: '华东黄油销售合同',
            customerName: '华东烘焙集团',
            evidenceKind: 'fulfilled',
            fulfilledTon: 20,
            plannedQuantity: 60,
            plannedUnit: '吨',
            inCurrentCustomer: true,
          },
        ],
        outOfScopeDestinationCount: 1,
      },
    ],
    fulfillmentHub: {
      batches: [
        {
          nodeId: 'batch:line-1',
          sourceKind: 'pacta_line',
          dispatchBatchId: 'batch-1',
          fulfillmentLineId: 'line-1',
          executionId: null,
          batchCode: 'PD-000101',
          vehicleGroupCode: 'PV-000011',
          vehicleNumber: '沪A·88990',
          dispatchDate: '2026-04-10',
          actualReceivedDate: '2026-04-11',
          productName: '安佳黄油',
          packageUnit: '箱',
          orderedBoxQty: 800,
          orderedQtyTon: 20,
          pickupQtyTon: 20,
          receivedQtyTon: 20,
          fulfillmentStatus: 'received',
          shipFromWarehouseName: null,
          purchaseAllocations: dealOrders.orders[0]!.purchaseAllocations!,
          maskedPurchaseAllocationCount: 0,
          saleAllocations: dealOrders.orders[0]!.saleAllocations!,
          maskedSaleAllocationCount: 1,
          costCount: 1,
          costsByCurrency: [{ currency: 'CNY', amount: '4500.00' }],
          costItems: [],
        },
      ],
      totalBatchCount: 1,
      hasMoreBatches: false,
      batchLimit: 5,
      supplyPlans: [
        {
          nodeId: 'plan:sl-1',
          supplyLinkId: 'sl-1',
          purchaseNodeId: 'purchase:fc-p1',
          purchaseContractId: 'fc-p1',
          purchaseContractCode: 'PO-2026-01',
          salesContractId: 'fc-s1',
          salesContractCode: 'SA-2026-01',
          productName: '安佳黄油',
          tierLabel: '标准档',
          deliveryMode: 'port_warehouse',
          costSourceMode: 'contract_tier',
          targetWarehouseName: '洋山港口冷库',
          plannedQuantity: 60,
          plannedUnit: '吨',
          note: null,
        },
      ],
      contractLinkBridges: [],
      costSummaryByBorneAndCurrency: [{ borneBy: 'company', currency: 'CNY', totalScopedAmount: '4500.00', itemCount: 1 }],
      costs: [],
      dealBundleCostCount: 1,
    },
    downstreamSales: [
      {
        nodeId: 'sale:fc-s1',
        isAnchor: anchorKind === 'contract' && anchorId === 'fc-s1',
        folioContractId: 'fc-s1',
        legalContractId: 'lc-s1',
        code: 'SA-2026-01',
        title: '华东黄油销售合同',
        documentNature: 'formal',
        addendumMode: null,
        parentContractId: null,
        parentContractCode: null,
        customerEntityNames: ['华东烘焙中心有限公司'],
        ownEntityNames: ['广荟食品'],
        productNames: ['安佳黄油'],
        dealId: 'deal-1',
        dealName: '华东冷链主业务',
        subBusinessId: 'deal-1',
        agreedTon: 90,
        agreedQuantity: 3600,
        agreedUnit: '箱',
        isFrameworkUnlimited: false,
        currency: 'CNY',
        totalTaxInclusiveAmount: '600000.00',
        amountMissingReason: null,
        isExcludedFromDenominator: false,
        denominatorExclusionReason: null,
        pendingPickupTon: 10,
        inTransitTon: 10,
        receivedTon: 30,
        orderCount: 1,
        relatedAddendums: [
          {
            folioContractId: 'fc-s1-ov',
            code: 'SA-2026-01-OV',
            title: '调价覆盖协议',
            documentNature: 'addendum',
            addendumMode: 'override',
            agreedTon: 90,
            currency: 'CNY',
            totalTaxInclusiveAmount: '620000.00',
            isIncludedInDenominator: false,
            exclusionReason: '覆盖型补充协议不与原合同重复累加',
          },
        ],
        evidenceKind: 'fulfilled',
      },
    ],
    attribution: {
      nodeId: 'customer:group:grp-hd',
      customerKey: 'group:grp-hd',
      kind: 'group',
      code: 'FG-000001',
      name: '华东烘焙集团',
      entityNames: ['华东烘焙中心有限公司'],
      shareSummary: workspace.shareSummary,
      subBusinesses: [
        {
          nodeId: 'sub:deal-1',
          subBusinessId: 'deal-1',
          isVirtual: false,
          isAnchor: anchorKind === 'deal' && anchorId === 'deal-1',
          code: '20260401-HDHB-001',
          name: '华东冷链主业务',
          tradeType: '内贸',
          status: 'active',
          ownerDisplayName: '张业务',
          saleContractCount: 2,
          purchaseContractCount: 1,
          saleTon: 90,
          saleTonSharePercent: 75,
          saleAmountsByCurrency: [{ currency: 'CNY', amount: '600000.00', sharePercent: 100 }],
          costSummaryByBorneAndCurrency: [{ borneBy: 'company', currency: 'CNY', totalScopedAmount: '16500.00', itemCount: 2 }],
          saleNodeIds: ['sale:fc-s1'],
        },
      ],
    },
    edges: [
      { id: 'e:p1->b1', fromNodeId: 'purchase:fc-p1', toNodeId: 'batch:line-1', kind: 'fulfilled', label: '12.5吨' },
      { id: 'e:b1->s1', fromNodeId: 'batch:line-1', toNodeId: 'sale:fc-s1', kind: 'fulfilled', label: '20吨' },
      { id: 'e:s1->sub1', fromNodeId: 'sale:fc-s1', toNodeId: 'sub:deal-1', kind: 'attribution', label: '90吨' },
    ],
  })

  const api: CustomerBusinessApiClient = {
    fetchCustomers: vi.fn(async () => directory),
    fetchWorkspace: vi.fn(async (params) => {
      if (params.customerKey === ALL_CUSTOMERS_KEY) {
        return { ...workspace, customer: { ...workspace.customer, key: ALL_CUSTOMERS_KEY, kind: 'all' as const, name: '全部合同' } }
      }
      return workspace
    }),
    fetchOrders: vi.fn(async () => dealOrders),
    fetchCosts: vi.fn(async (params) => (params.scopeKind === 'contract' ? contractCosts : dealCosts)),
    fetchLineage: vi.fn(async (params) => buildLineagePayload(params.anchorKind, params.anchorId)),
  }

  return api
}

describe('CustomerBusinessWorkbench shared panorama component', () => {
  it('renders tonnage & multi-currency share bars without altering 100% denominator on filter, and supports 960px bundle drawer + breadcrumb drill-up', async () => {
    const user = userEvent.setup()
    const api = buildMockApi()

    render(<CustomerBusinessWorkbench host="pacta" api={api} />)

    // Customer loaded with tonnage share bar and missing weight disclosure
    await waitFor(() => {
      expect(screen.getByTestId('cbp-workspace-title')).toHaveTextContent('华东烘焙集团')
    })
    const tonBar = screen.getByTestId('cbp-share-bar-tonnage')
    expect(tonBar).toHaveTextContent('120 吨')
    expect(tonBar).toHaveTextContent('未覆盖 1 份（缺净重')

    // Selecting sub-business filters sales table WITHOUT changing top 100% denominator
    const salesTable = screen.getByRole('table', { name: '销售合同列表' })
    expect(within(salesTable).getByText('SA-2026-01')).toBeInTheDocument()
    expect(within(salesTable).getByText('SA-2026-02')).toBeInTheDocument()

    await user.click(within(screen.getByTestId('cbp-sub-row-deal-1')).getByRole('button', { pressed: false }))
    expect(within(salesTable).getByText('SA-2026-01')).toBeInTheDocument()
    expect(within(salesTable).queryByText('SA-2026-02')).toBeNull()
    expect(screen.getByTestId('cbp-share-bar-tonnage')).toHaveTextContent('120 吨')

    // Switch metric dropdown to 销售合同额（含税） -> renders 2 separate 100% currency bars (CNY & USD)
    await user.click(screen.getByRole('combobox', { name: '占比口径' }))
    await user.click(await screen.findByRole('option', { name: '销售合同额（含税）' }))
    expect(await screen.findByTestId('cbp-share-bar-currency-CNY')).toHaveTextContent('600,000.00 CNY')
    expect(screen.getByTestId('cbp-share-bar-currency-USD')).toHaveTextContent('40,000.00 USD')

    // Open contract costs drawer -> shows bundle hint, then click breadcrumb parent deal to view full deal costs
    await user.click(within(salesTable).getByRole('button', { name: '费 1' }))
    const drawer = await screen.findByTestId('cbp-orders-costs-drawer')
    expect(await within(drawer).findByTestId('cbp-deal-bundle-hint')).toHaveTextContent('另有 1 笔归组统包费用')

    await user.click(within(drawer).getByTestId('cbp-breadcrumb-parent-deal'))
    expect(await within(drawer).findByText('子业务统包')).toBeInTheDocument()
    expect(within(drawer).getByText(/华东冷库统包月租/)).toBeInTheDocument()
    expect(within(drawer).getByTestId('cbp-cost-summary')).toHaveTextContent('16,500.00 CNY')
  })

  it('resolves customer-business requests under the configured app apiBasePath', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ customers: [], specialBuckets: { stockpilePurchase: { key: STOCKPILE_PURCHASE_BUCKET_KEY, label: '备货与公共采购', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 }, pendingAttribution: { key: PENDING_ATTRIBUTION_BUCKET_KEY, label: '待确认归属', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 } }, allSummary: { totalCustomerCount: 0, totalDealCount: 0, totalContractCount: 0, saleContractCount: 0, purchaseContractCount: 0 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    try {
      const pactaApi = createCustomerBusinessApi({ apiBasePath: '/trada/pacta/api' })
      await pactaApi.fetchCustomers({ status: 'active' })
      expect(fetchSpy).toHaveBeenCalledWith(
        '/trada/pacta/api/customer-business/customers?status=active',
        expect.objectContaining({ credentials: 'include' }),
      )

      const richerApi = createCustomerBusinessApi({ apiBasePath: '/trada/richer/api' })
      await richerApi.fetchWorkspace({ customerKey: 'group:grp-hd', status: 'active' })
      expect(fetchSpy).toHaveBeenLastCalledWith(
        '/trada/richer/api/customer-business/workspace?customerKey=group%3Agrp-hd&status=active',
        expect.objectContaining({ credentials: 'include' }),
      )

      await richerApi.fetchLineage?.({
        anchorKind: 'batch',
        anchorId: 'batch-1',
        customerKey: 'group:grp-hd',
        batchLimit: 5,
      })
      expect(fetchSpy).toHaveBeenLastCalledWith(
        '/trada/richer/api/customer-business/lineage?anchorKind=batch&anchorId=batch-1&customerKey=group%3Agrp-hd&batchLimit=5',
        expect.objectContaining({ credentials: 'include' }),
      )

      await pactaApi.fetchLineageOptions?.({
        customerKey: 'group:grp-hd',
        dealId: 'deal-1',
        status: 'active',
      })
      expect(fetchSpy).toHaveBeenLastCalledWith(
        '/trada/pacta/api/customer-business/lineage-options?customerKey=group%3Agrp-hd&dealId=deal-1&status=active',
        expect.objectContaining({ credentials: 'include' }),
      )
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('[Item #15] renders verified evidence tags without fake supply labels, expands multi-contract order & cost splits in drawer, and supports 4-ring lineage step-by-step expansion & re-anchoring', async () => {
    const user = userEvent.setup()
    const api = buildMockApi()

    render(<CustomerBusinessWorkbench host="pacta" api={api} />)

    await waitFor(() => {
      expect(screen.getByTestId('cbp-workspace-title')).toHaveTextContent('华东烘焙集团')
    })

    // 1. Purchase table displays verified evidence tag ("已履约 SA-2026-01") instead of misleading "供："
    const purchaseTable = screen.getByRole('table', { name: '配套采购合同列表' })
    expect(within(purchaseTable).getByText(/已履约 SA-2026-01/)).toBeInTheDocument()
    expect(within(purchaseTable).queryByText(/^供：/)).toBeNull()

    // 2. Orders & Costs Drawer expands full multi-contract splits (2 purchases + 1 sale + 1 masked) and cost allocation lines
    await user.click(screen.getByTestId('cbp-sub-orders-deal-1'))
    const drawer = await screen.findByTestId('cbp-orders-costs-drawer')
    const splitToggle = await within(drawer).findByTestId('cbp-order-split-toggle-line-1')
    await user.click(splitToggle)
    const splitDetail = await within(drawer).findByTestId('cbp-order-split-detail-line-1')
    expect(splitDetail).toHaveTextContent('PO-2026-01')
    expect(splitDetail).toHaveTextContent('PO-2026-02')
    expect(splitDetail).toHaveTextContent('SA-2026-01')
    expect(splitDetail).toHaveTextContent('另含 1 份范围外销售分配（已脱敏）')

    // Switch drawer to costs tab and expand allocation breakdown lines
    await user.click(within(drawer).getByRole('tab', { name: /关联费用/ }))
    const costToggle = await within(drawer).findByTestId('cbp-cost-alloc-toggle-cost-pooled')
    await user.click(costToggle)
    const costDetail = await within(drawer).findByTestId('cbp-cost-alloc-detail-cost-pooled')
    expect(costDetail).toHaveTextContent('PD-000101')
    expect(costDetail).toHaveTextContent('4,500.00 CNY')
    expect(costDetail).toHaveTextContent('范围外拼车分摊（已脱敏')

    // 3. Open 4-column Finder Lineage Modal -> shows all 4 columns immediately with plain business labels & zero SVG web
    await user.click(screen.getByTestId('cbp-contract-lineage-fc-s1'))
    const modalBody = await screen.findByTestId('cbp-lineage-modal-body')
    expect(within(modalBody).queryByTestId('cbp-lineage-svg')).toBeNull()
    expect(within(modalBody).getByTestId('cbp-lineage-node-purchase:fc-p1')).toBeInTheDocument()
    expect(within(modalBody).getByTestId('cbp-lineage-node-batch:line-1')).toBeInTheDocument()
    expect(within(modalBody).getByTestId('cbp-lineage-node-sale:fc-s1')).toBeInTheDocument()
    expect(within(modalBody).getByTestId('cbp-ln-customer-ledger')).toHaveTextContent('120 吨')
    expect(within(modalBody).getByTestId('cbp-lineage-node-sub:deal-1')).toHaveTextContent('占该客户 75.0%')

    // Plain language check: zero technical jargon leaks
    expect(modalBody.textContent).not.toMatch(/锚点|四环|分母|脱敏|覆盖不累加|重查|显式合同配对/)

    // Expand purchase destinations ("看供给了谁") and verify plain-language out-of-scope note
    await user.click(within(modalBody).getByTestId('cbp-ln-dest-toggle-purchase:fc-p1'))
    expect(within(modalBody).getByTestId('cbp-ln-dest-masked-purchase:fc-p1')).toHaveTextContent(
      '另有 1 笔其他客户订单（不在当前查看范围）',
    )

    // Switch top view to upstream purchase contract PO-2026-01 via subtle secondary link
    await user.click(within(modalBody).getByTestId('cbp-ln-reanchor-purchase:fc-p1'))
    await waitFor(() => {
      expect(api.fetchLineage).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'contract', anchorId: 'fc-p1' }),
      )
    })
  })

  it('[Item #17/#18] CustomerBusinessLineageBoard renders 4-column Finder view (zero SVG web), cascades filters, and cross-filters other 3 columns with plain-language quantity badges on card click', async () => {
    const user = userEvent.setup()
    const baseApi = buildMockApi()
    const multiBranchPayload = async (params: {
      anchorKind: 'deal' | 'contract' | 'batch'
      anchorId: string
      customerKey?: string
      batchLimit?: number
    }): Promise<CustomerBusinessLineagePayload> => {
      const base = await baseApi.fetchLineage!(params)
      return {
        ...base,
        upstreamPurchases: [
          ...base.upstreamPurchases,
          {
            ...base.upstreamPurchases[0]!,
            nodeId: 'purchase:fc-p2',
            isAnchor: false,
            folioContractId: 'fc-p2',
            code: 'PO-2026-02',
            title: '奶酪备货采购合同',
            supplierNames: ['澳洲乳业'],
            agreedTon: 50,
            evidenceKind: 'fulfilled',
            linkedFulfilledTon: 15,
            linkedPlannedQty: null,
            otherDestinations: [],
            outOfScopeDestinationCount: 0,
          },
          {
            ...base.upstreamPurchases[0]!,
            nodeId: 'purchase:fc-p3',
            isAnchor: false,
            folioContractId: 'fc-p3',
            code: 'PO-2026-03',
            title: '同业务待排车采购合同',
            supplierNames: ['本地冷链商'],
            agreedTon: 30,
            evidenceKind: 'same_deal',
            linkedFulfilledTon: null,
            linkedPlannedQty: null,
            otherDestinations: [],
            outOfScopeDestinationCount: 0,
          },
        ],
        fulfillmentHub: {
          ...base.fulfillmentHub,
          batches: [
            ...base.fulfillmentHub.batches,
            {
              ...base.fulfillmentHub.batches[0]!,
              nodeId: 'batch:line-2',
              dispatchBatchId: 'batch-2',
              fulfillmentLineId: 'line-2',
              batchCode: 'PD-000102',
              productName: '马苏里拉奶酪',
              orderedQtyTon: 15,
              receivedQtyTon: 15,
            },
          ],
          totalBatchCount: 2,
          supplyPlans: [],
        },
        downstreamSales: [
          ...base.downstreamSales,
          {
            ...base.downstreamSales[0]!,
            nodeId: 'sale:fc-s2',
            isAnchor: false,
            folioContractId: 'fc-s2',
            code: 'SA-2026-02',
            title: '华东奶酪销售合同',
            dealId: 'deal-2',
            dealName: '华东奶酪专线',
            subBusinessId: 'deal-2',
            agreedTon: 30,
            relatedAddendums: [],
          },
        ],
        attribution: {
          ...base.attribution,
          subBusinesses: [
            ...base.attribution.subBusinesses,
            {
              ...base.attribution.subBusinesses[0]!,
              nodeId: 'sub:deal-2',
              subBusinessId: 'deal-2',
              isAnchor: false,
              code: '20260402-HDHB-002',
              name: '华东奶酪专线',
              saleTon: 30,
              saleTonSharePercent: 25,
              saleNodeIds: ['sale:fc-s2'],
            },
          ],
        },
        edges: [
          ...base.edges,
          { id: 'e:p2->b2', fromNodeId: 'purchase:fc-p2', toNodeId: 'batch:line-2', kind: 'fulfilled', label: '15吨' },
          { id: 'e:b2->s2', fromNodeId: 'batch:line-2', toNodeId: 'sale:fc-s2', kind: 'fulfilled', label: '15吨' },
          { id: 'e:s2->sub2', fromNodeId: 'sale:fc-s2', toNodeId: 'sub:deal-2', kind: 'attribution', label: '30吨' },
        ],
      }
    }
    const fetchLineageMock = vi.fn(multiBranchPayload)
    const optionsPayload: CustomerBusinessLineageOptionsPayload = {
      customers: [
        {
          key: 'group:grp-hd',
          kind: 'group',
          code: 'FG-HD',
          name: '华东烘焙集团',
          dealCount: 2,
          saleContractCount: 2,
          purchaseContractCount: 2,
        },
      ],
      deals: [
        {
          id: 'deal-1',
          code: 'D-001',
          name: '黄油直供业务',
          customerKey: 'group:grp-hd',
          customerName: '华东烘焙集团',
          saleContractCount: 1,
          purchaseContractCount: 1,
          orderCount: 1,
        },
      ],
      contracts: [
        {
          folioContractId: 'fc-s1',
          code: 'SA-2026-01',
          contractNumber: 'SA-2026-01',
          title: '华东黄油年度销售协议',
          kind: 'sale',
          counterpartyName: '华东食品厂',
          dealId: 'deal-1',
          dealName: '黄油直供业务',
          customerKey: 'group:grp-hd',
          quantityTon: 90,
        },
        {
          folioContractId: 'fc-p1',
          code: 'PO-2026-01',
          contractNumber: 'PO-2026-01',
          title: '新西兰黄油采购协议',
          kind: 'purchase',
          counterpartyName: '恒天然',
          dealId: 'deal-1',
          dealName: '黄油直供业务',
          customerKey: 'group:grp-hd',
          quantityTon: 100,
        },
      ],
      batches: [
        {
          batchId: 'batch-1',
          batchCode: 'PD-000101',
          dispatchDate: '2026-04-12',
          status: 'received',
          summaryLabel: '无盐黄油 · 沪A88888',
          saleContractNumbers: ['SA-2026-01'],
          purchaseContractNumbers: ['PO-2026-01'],
          quantityTon: 20,
        },
      ],
      defaultAnchor: {
        anchorKind: 'deal',
        anchorId: 'deal-1',
        label: '黄油直供业务',
        customerKey: 'group:grp-hd',
      },
    }
    const api: CustomerBusinessApiClient = {
      ...baseApi,
      fetchLineage: fetchLineageMock,
      fetchLineageOptions: vi.fn().mockResolvedValue(optionsPayload),
    }

    render(<CustomerBusinessLineageBoard host="pacta" api={api} active />)

    // 1. Auto-picks defaultAnchor and renders all 4 plain-language Finder columns without SVG connectors
    const board = await screen.findByTestId('customer-business-lineage-board')
    expect(await within(board).findByTestId('cbp-lineage-node-purchase:fc-p1')).toBeInTheDocument()
    expect(within(board).getByTestId('cbp-lineage-node-purchase:fc-p2')).toBeInTheDocument()
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-1')).toBeInTheDocument()
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-2')).toBeInTheDocument()
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s1')).toBeInTheDocument()
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s2')).toBeInTheDocument()
    expect(within(board).getByTestId('cbp-ln-customer-ledger')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-lineage-svg')).toBeNull()
    expect(within(board).getByText('从哪买进（采购）')).toBeInTheDocument()
    expect(within(board).getByText('发货订单与费用')).toBeInTheDocument()
    expect(within(board).getByText('卖给哪家（销售）')).toBeInTheDocument()
    expect(within(board).getByText('归属哪块业务与客户')).toBeInTheDocument()
    expect(within(board).queryByText('全景四环展开')).toBeNull()
    expect(within(board).getByTestId('cbp-ln-guide')).toHaveTextContent('点击下方任意采购单、发货订单或销售合同')
    expect(board.textContent).not.toMatch(/锚点|四环|分母|脱敏|覆盖不累加|聚焦主干/)

    // 2. Click left-column purchase PO-2026-01 -> keeps sibling purchases visible, filters other 3 columns & shows quantity badge
    await user.click(within(board).getByTestId('cbp-lineage-node-purchase:fc-p1'))
    expect(within(board).getByTestId('cbp-lineage-node-purchase:fc-p1')).toHaveAttribute('aria-pressed', 'true')
    expect(within(board).getByTestId('cbp-lineage-node-purchase:fc-p2')).toBeInTheDocument()
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-1')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-lineage-node-batch:line-2')).toBeNull()
    expect(within(board).getByTestId('cbp-ln-rel-badge-batch:line-1')).toHaveTextContent('从该采购单提货 12.5吨')
    expect(within(board).getByTestId('cbp-ln-col-count-2')).toHaveTextContent('关联 1 项（共 2 项）')
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s1')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-lineage-node-sale:fc-s2')).toBeNull()
    expect(within(board).getByTestId('cbp-lineage-node-sub:deal-1')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-lineage-node-sub:deal-2')).toBeNull()

    // 3. Click same_deal purchase PO-2026-03 -> keeps same-deal sale & displays "同业务未指定车次"
    await user.click(within(board).getByTestId('cbp-lineage-node-purchase:fc-p3'))
    expect(within(board).queryByTestId('cbp-lineage-node-batch:line-1')).toBeNull()
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s1')).toBeInTheDocument()
    expect(within(board).getByTestId('cbp-ln-rel-badge-sale:fc-s1')).toHaveTextContent('同业务未指定车次')

    // 4. Reset selection via "显示全部单据", then click middle-column batch PD-000101 -> filters left & right with badges
    await user.click(within(board).getByTestId('cbp-ln-clear-selection'))
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-2')).toBeInTheDocument()

    await user.click(within(board).getByTestId('cbp-lineage-node-batch:line-1'))
    expect(within(board).getByTestId('cbp-lineage-node-purchase:fc-p1')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-lineage-node-purchase:fc-p2')).toBeNull()
    expect(within(board).getByTestId('cbp-ln-rel-badge-purchase:fc-p1')).toHaveTextContent('供本车 12.5吨')
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s1')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-lineage-node-sale:fc-s2')).toBeNull()
    expect(within(board).getByTestId('cbp-ln-rel-badge-sale:fc-s1')).toHaveTextContent('本车送达 20吨')

    // 5. Select contract from filter dropdown -> queries contract anchor
    await user.click(screen.getByRole('combobox', { name: '按合同筛选' }))
    await user.click(await screen.findByRole('option', { name: /SA-2026-01/ }))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'contract', anchorId: 'fc-s1' }),
      )
    })

    // 6. Select dispatch order from filter dropdown -> queries batch anchor
    await user.click(screen.getByRole('combobox', { name: '按发货订单筛选' }))
    await user.click(await screen.findByRole('option', { name: /PD-000101/ }))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'batch', anchorId: 'batch-1' }),
      )
    })

    // 7. Click 清除筛选 -> restores default deal anchor
    await user.click(screen.getByTestId('lineage-filter-reset'))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'deal', anchorId: 'deal-1' }),
      )
    })
  })
})
