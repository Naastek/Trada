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
  if (typeof window.localStorage?.clear === 'function') {
    window.localStorage.clear()
  }
  window.history.replaceState({}, '', '/')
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

    // 3. Return from 3-column inline detail to full 2-column table, then open Scheme 01 Lineage Modal -> shows slim single-row attribution banner + 3-column borderless ledger with plain business labels
    await user.click(screen.getByTestId('cbp-rail-back-btn'))
    await user.click(screen.getByTestId('cbp-contract-lineage-fc-s1'))
    const modalBody = await screen.findByTestId('cbp-lineage-modal-body')
    expect(within(modalBody).queryByTestId('cbp-lineage-svg')).toBeNull()
    expect(within(modalBody).getByTestId('cbp-lineage-node-purchase:fc-p1')).toBeInTheDocument()
    expect(within(modalBody).getByTestId('cbp-lineage-node-batch:line-1')).toBeInTheDocument()
    expect(within(modalBody).getByTestId('cbp-lineage-node-sale:fc-s1')).toBeInTheDocument()
    expect(within(modalBody).getByTestId('cbp-ln-customer-ledger')).toHaveTextContent('120 吨')
    // Single sub-business deduplicates row 2 tab bar and shows inline business name
    expect(within(modalBody).queryByRole('tablist', { name: /选择业务归属/ })).toBeNull()
    expect(within(modalBody).getByTestId('cbp-ln-single-sub-deal-1')).toHaveTextContent('华东冷链主业务')

    // Plain language check: zero technical jargon leaks
    expect(modalBody.textContent).not.toMatch(/锚点|四环|分母|脱敏|覆盖不累加|重查|显式合同配对/)

    // Expand Lane 1 (default 0-click state zooms Lane 2) -> deep single-column card directly exposes supply batches & destinations without secondary toggle!
    expect(within(modalBody).getByTestId('cbp-ln-ledger-sheet')).toHaveAttribute('data-zoom', '2')
    await user.click(within(modalBody).getByTestId('cbp-ln-zoom-btn-1'))
    expect(within(modalBody).getByTestId('cbp-lineage-node-purchase:fc-p1')).toHaveAttribute('data-deep', 'true')
    expect(within(modalBody).queryByTestId('cbp-ln-dest-toggle-purchase:fc-p1')).toBeNull()
    expect(within(modalBody).getByTestId('cbp-ln-purchase-deep-supply-purchase:fc-p1')).toHaveTextContent('PD-000101')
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

  it('[Item #17/#18/#22] CustomerBusinessLineageBoard renders Scheme 01 attribution top bar + 3-column zero-layout-shift ledger, supports switching sub-businesses, and accumulates multi-batch tonnage accurately', async () => {
    const user = userEvent.setup()
    const baseApi = buildMockApi()
    const multiBranchPayload = async (params: {
      anchorKind: 'customer' | 'deal' | 'contract' | 'batch'
      anchorId: string
      customerKey?: string
      batchLimit?: number
    }): Promise<CustomerBusinessLineagePayload> => {
      const base = await baseApi.fetchLineage!(params)
      return {
        ...base,
        anchor: {
          ...base.anchor,
          anchorKind: params.anchorKind,
          anchorId: params.anchorId,
        },
        upstreamPurchases: [
          {
            ...base.upstreamPurchases[0]!,
            nodeId: 'purchase:fc-p1',
            folioContractId: 'fc-p1',
            code: 'FC-000014',
            title: '采购合同2026112003',
            supplierNames: ['星双耀食品供应链有限公司'],
            agreedTon: 5000,
            linkedFulfilledTon: 49.6,
            evidenceKind: 'fulfilled',
          },
          {
            ...base.upstreamPurchases[0]!,
            nodeId: 'purchase:fc-p2',
            isAnchor: false,
            folioContractId: 'fc-p2',
            code: 'FC-000019',
            title: '张家港四级棕榈油12月现货采购单',
            supplierNames: ['中粮东海粮油工业'],
            agreedTon: 150,
            evidenceKind: 'fulfilled',
            linkedFulfilledTon: 30,
            linkedPlannedQty: null,
            otherDestinations: [],
            outOfScopeDestinationCount: 0,
          },
        ],
        fulfillmentHub: {
          ...base.fulfillmentHub,
          batches: [
            {
              ...base.fulfillmentHub.batches[0]!,
              nodeId: 'batch:line-1',
              dispatchBatchId: 'batch-1',
              fulfillmentLineId: 'line-1',
              batchCode: 'PD-000460',
              shipToWarehouseName: '正新松江中心仓',
              productName: '紫维艺起酥油',
              vehicleNumber: '皖S66968',
              orderedQtyTon: 17.6,
              pickupQtyTon: 17.6,
              receivedQtyTon: null,
              purchaseAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.purchaseAllocations[0]!,
                  allocationId: 'pa-1',
                  folioContractId: 'fc-p1',
                  contractCode: 'FC-000014',
                  contractTitle: '采购合同2026112003',
                  orderedQtyTon: 17.6,
                  pickupQtyTon: 17.6,
                  receivedQtyTon: null,
                },
              ],
              maskedPurchaseAllocationCount: 0,
              saleAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.saleAllocations[0]!,
                  allocationId: 'sa-1',
                  folioContractId: 'fc-s1',
                  contractCode: 'FC-000018',
                  contractTitle: '正新起酥油报价单148-20261120',
                  orderedQtyTon: 17.6,
                  pickupQtyTon: 17.6,
                  receivedQtyTon: null,
                },
              ],
              maskedSaleAllocationCount: 0,
            },
            {
              ...base.fulfillmentHub.batches[0]!,
              nodeId: 'batch:line-2',
              dispatchBatchId: 'batch-2',
              fulfillmentLineId: 'line-2',
              batchCode: 'PD-000455',
              shipToWarehouseName: '正新嘉兴冷链仓',
              productName: '紫维艺起酥油',
              vehicleNumber: '豫J27921',
              orderedQtyTon: 32,
              pickupQtyTon: 32,
              receivedQtyTon: null,
              purchaseAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.purchaseAllocations[0]!,
                  allocationId: 'pa-2',
                  folioContractId: 'fc-p1',
                  contractCode: 'FC-000014',
                  contractTitle: '采购合同2026112003',
                  orderedQtyTon: 32,
                  pickupQtyTon: 32,
                  receivedQtyTon: null,
                },
              ],
              maskedPurchaseAllocationCount: 0,
              saleAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.saleAllocations[0]!,
                  allocationId: 'sa-2',
                  folioContractId: 'fc-s1',
                  contractCode: 'FC-000018',
                  contractTitle: '正新起酥油报价单148-20261120',
                  orderedQtyTon: 32,
                  pickupQtyTon: 32,
                  receivedQtyTon: null,
                },
              ],
              maskedSaleAllocationCount: 0,
            },
            {
              ...base.fulfillmentHub.batches[0]!,
              nodeId: 'batch:line-3',
              dispatchBatchId: 'batch-3',
              fulfillmentLineId: 'line-3',
              batchCode: 'PD-000488',
              shipToWarehouseName: '正新奉贤中转仓',
              productName: '18度精炼棕榈油',
              vehicleNumber: '沪F91208',
              orderedQtyTon: 30,
              pickupQtyTon: 30,
              receivedQtyTon: 30,
              purchaseAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.purchaseAllocations[0]!,
                  allocationId: 'pa-3',
                  folioContractId: 'fc-p2',
                  contractCode: 'FC-000019',
                  contractTitle: '张家港四级棕榈油12月现货采购单',
                  orderedQtyTon: 30,
                  pickupQtyTon: 30,
                  receivedQtyTon: 30,
                },
              ],
              maskedPurchaseAllocationCount: 0,
              saleAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.saleAllocations[0]!,
                  allocationId: 'sa-3',
                  folioContractId: 'fc-s2',
                  contractCode: 'FC-000022',
                  contractTitle: '正新裹粉棕榈油12月执行单',
                  orderedQtyTon: 30,
                  pickupQtyTon: 30,
                  receivedQtyTon: 30,
                },
              ],
              maskedSaleAllocationCount: 0,
            },
          ],
          totalBatchCount: 3,
          supplyPlans: [],
        },
        downstreamSales: [
          {
            ...base.downstreamSales[0]!,
            nodeId: 'sale:fc-s1',
            folioContractId: 'fc-s1',
            code: 'FC-000018',
            title: '正新起酥油报价单148-20261120',
            dealId: 'deal-1',
            dealName: '正新-起酥油',
            subBusinessId: 'deal-1',
            agreedTon: 4000,
            inTransitTon: 49.6,
            receivedTon: 0,
            orderCount: 2,
            evidenceKind: 'fulfilled',
          },
          {
            ...base.downstreamSales[0]!,
            nodeId: 'sale:fc-s-fw',
            isAnchor: false,
            folioContractId: 'fc-s-fw',
            code: 'FC-000017',
            title: '正新-恒伟实创合作协议2026',
            documentNature: 'framework',
            isFrameworkUnlimited: true,
            dealId: 'deal-1',
            dealName: '正新-起酥油',
            subBusinessId: 'deal-1',
            agreedTon: null,
            totalTaxInclusiveAmount: null,
            inTransitTon: 0,
            receivedTon: 0,
            pendingPickupTon: 0,
            orderCount: 0,
            relatedAddendums: [],
            evidenceKind: 'same_deal',
          },
          {
            ...base.downstreamSales[0]!,
            nodeId: 'sale:fc-s2',
            isAnchor: false,
            folioContractId: 'fc-s2',
            code: 'FC-000022',
            title: '正新裹粉棕榈油12月执行单',
            dealId: 'deal-2',
            dealName: '正新-裹粉专用棕榈油',
            subBusinessId: 'deal-2',
            agreedTon: 120,
            inTransitTon: 0,
            receivedTon: 30,
            orderCount: 1,
            relatedAddendums: [],
            evidenceKind: 'fulfilled',
          },
        ],
        attribution: {
          ...base.attribution,
          subBusinesses: [
            {
              ...base.attribution.subBusinesses[0]!,
              nodeId: 'sub:deal-1',
              subBusinessId: 'deal-1',
              isAnchor: params.anchorKind === 'deal' && params.anchorId === 'deal-1',
              name: '正新-起酥油',
              saleTon: 4000,
              saleTonSharePercent: 97.1,
              saleNodeIds: ['sale:fc-s1', 'sale:fc-s-fw'],
            },
            {
              ...base.attribution.subBusinesses[0]!,
              nodeId: 'sub:deal-2',
              subBusinessId: 'deal-2',
              isAnchor: params.anchorKind === 'deal' && params.anchorId === 'deal-2',
              code: '20261211-ZXJT-002',
              name: '正新-裹粉专用棕榈油',
              saleTon: 120,
              saleTonSharePercent: 2.9,
              saleNodeIds: ['sale:fc-s2'],
            },
          ],
        },
        edges: [
          { id: 'e:p1->b1', fromNodeId: 'purchase:fc-p1', toNodeId: 'batch:line-1', kind: 'fulfilled', label: '17.6吨' },
          { id: 'e:b1->s1', fromNodeId: 'batch:line-1', toNodeId: 'sale:fc-s1', kind: 'fulfilled', label: '17.6吨' },
          { id: 'e:p1->b2', fromNodeId: 'purchase:fc-p1', toNodeId: 'batch:line-2', kind: 'fulfilled', label: '32吨' },
          { id: 'e:b2->s1', fromNodeId: 'batch:line-2', toNodeId: 'sale:fc-s1', kind: 'fulfilled', label: '32吨' },
          { id: 'e:p2->b3', fromNodeId: 'purchase:fc-p2', toNodeId: 'batch:line-3', kind: 'fulfilled', label: '30吨' },
          { id: 'e:b3->s2', fromNodeId: 'batch:line-3', toNodeId: 'sale:fc-s2', kind: 'fulfilled', label: '30吨' },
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
          name: '正新集团',
          dealCount: 2,
          saleContractCount: 3,
          purchaseContractCount: 2,
        },
      ],
      deals: [
        {
          id: 'deal-1',
          code: 'D-001',
          name: '正新-起酥油',
          customerKey: 'group:grp-hd',
          customerName: '正新集团',
          saleContractCount: 2,
          purchaseContractCount: 1,
          orderCount: 2,
        },
      ],
      contracts: [
        {
          folioContractId: 'fc-s1',
          code: 'FC-000018',
          contractNumber: 'FC-000018',
          title: '正新起酥油报价单148-20261120',
          kind: 'sale',
          counterpartyName: '上海正新食品',
          dealId: 'deal-1',
          dealName: '正新-起酥油',
          customerKey: 'group:grp-hd',
          quantityTon: 4000,
        },
      ],
      batches: [
        {
          batchId: 'batch-1',
          batchCode: 'PD-000460',
          dispatchDate: '2026-12-10',
          status: 'dispatched',
          shipToWarehouseName: '正新松江中心仓',
          summaryLabel: '正新松江中心仓 · 紫维艺起酥油 · 皖S66968',
          saleContractNumbers: ['FC-000018'],
          purchaseContractNumbers: ['FC-000014'],
          quantityTon: 17.6,
        },
      ],
      defaultAnchor: {
        anchorKind: 'customer',
        anchorId: 'group:grp-hd',
        label: '正新集团',
        customerKey: 'group:grp-hd',
      },
    }
    const api: CustomerBusinessApiClient = {
      ...baseApi,
      fetchLineage: fetchLineageMock,
      fetchLineageOptions: vi.fn().mockResolvedValue(optionsPayload),
    }

    render(<CustomerBusinessLineageBoard host="pacta" api={api} active />)

    // 1. Renders top attribution switcher + 3-column borderless ledger with contract titles & V3 modular route order cards
    const board = await screen.findByTestId('customer-business-lineage-board')
    expect(await within(board).findByTestId('cbp-lineage-node-purchase:fc-p1')).toHaveTextContent('采购合同2026112003')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-1')).toHaveTextContent('正新松江中心仓')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-1')).toHaveTextContent('17.6 吨')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-2')).toHaveTextContent('正新嘉兴冷链仓')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-2')).toHaveTextContent('32 吨')
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s1')).toHaveTextContent('正新起酥油报价单148-20261120')
    expect(within(board).getByTestId('cbp-ln-customer-ledger')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-lineage-svg')).toBeNull()
    expect(within(board).getByText('买进合同 / 现货备库池')).toBeInTheDocument()
    expect(within(board).getByText('履约订单（分模式 · 数量 · 司机 · 费用）')).toBeInTheDocument()
    expect(within(board).getByText('卖出合同（客户交付）')).toBeInTheDocument()
    // 0-click default opens with Lane 2 zoomed; click 三栏平铺 to inspect full Lane 1 & Lane 3 cards together
    expect(within(board).getByTestId('cbp-ln-ledger-sheet')).toHaveAttribute('data-zoom', '2')
    await user.click(within(board).getByTestId('cbp-ln-zoom-btn-2'))
    expect(within(board).getByTestId('cbp-ln-ledger-sheet')).toHaveAttribute('data-zoom', '0')
    expect(within(board).getByTestId('cbp-ln-reanchor-purchase:fc-p2')).toHaveTextContent('查看此单链路')

    // Unshipped framework sale displays "待排车 · 框架协议" & "尚无排车记录 · 框架不限量" and NEVER fakes "0%" or "同业务采购"
    const fwSaleCard = within(board).getByTestId('cbp-lineage-node-sale:fc-s-fw')
    expect(fwSaleCard).toHaveTextContent('待排车 · 框架协议')
    expect(fwSaleCard).toHaveTextContent('尚无排车记录 · 框架不限量')
    expect(within(fwSaleCard).getByTestId('cbp-ln-wide-progress-sale:fc-s-fw').textContent).not.toContain('0%')
    expect(board.textContent).not.toContain('同业务采购')
    expect(board.textContent).not.toMatch(/锚点|四环|分母|脱敏|覆盖不累加|聚焦主干/)

    // 2. Click sale FC-000018 -> ZERO DOM removal (dimmed in place), multi-batch tonnage accurately sums 17.6 + 32 = 49.6 吨!
    await user.click(within(board).getByTestId('cbp-lineage-node-sale:fc-s1'))
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s1')).toHaveClass('is-selected')
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s1')).toHaveTextContent('当前聚焦 ×')
    // Unrelated items remain in DOM with .is-dimmed (0.0px layout shift!)
    expect(within(board).getByTestId('cbp-lineage-node-purchase:fc-p2')).toHaveClass('is-dimmed')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-3')).toHaveClass('is-dimmed')
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s2')).toHaveClass('is-dimmed')
    // Linked batches & accumulated purchase tonnage badge
    expect(within(board).getByTestId('cbp-ln-rel-badge-batch:line-1')).toHaveTextContent('送达 17.6 吨')
    expect(within(board).getByTestId('cbp-ln-rel-badge-batch:line-2')).toHaveTextContent('送达 32 吨')
    expect(within(board).getByTestId('cbp-ln-rel-badge-purchase:fc-p1')).toHaveTextContent('源头供货 49.6 吨')
    // Top sub-business underline tab reverse-highlights "← 归属"
    expect(within(board).getByTestId('cbp-ln-sub-tab-deal-1')).toHaveClass('is-linked-deal')
    expect(within(board).getByTestId('cbp-ln-sub-tab-deal-1')).toHaveTextContent('← 归属')

    // 3. Reverse direction: click purchase FC-000014 -> sale FC-000018 accumulates 17.6 + 32 = 49.6 吨!
    await user.click(within(board).getByTestId('cbp-lineage-node-purchase:fc-p1'))
    expect(within(board).getByTestId('cbp-ln-rel-badge-batch:line-1')).toHaveTextContent('提货 17.6 吨')
    expect(within(board).getByTestId('cbp-ln-rel-badge-batch:line-2')).toHaveTextContent('提货 32 吨')
    expect(within(board).getByTestId('cbp-ln-rel-badge-sale:fc-s1')).toHaveTextContent('供货 49.6 吨')

    // 4. Clear focus via Escape key (duplicate header clear button is removed) -> restores full brightness
    expect(within(board).queryByTestId('cbp-ln-clear-selection')).toBeNull()
    await user.keyboard('{Escape}')
    expect(within(board).getByTestId('cbp-lineage-node-purchase:fc-p2')).not.toHaveClass('is-dimmed')

    // 5. Switch sub-business via top attribution bar -> queries deal anchor, then click 全部子业务 -> queries customer anchor
    await user.click(within(board).getByTestId('cbp-ln-sub-tab-deal-2'))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'deal', anchorId: 'deal-2' }),
      )
    })
    await user.click(within(board).getByTestId('cbp-ln-sub-tab-all'))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'customer', anchorId: 'group:grp-hd' }),
      )
    })

    // 6. Quick doc jump from single-row toolbar -> queries contract & batch anchors
    await user.click(screen.getByRole('combobox', { name: '按合同或发货订单快速定位' }))
    await user.click(await screen.findByRole('option', { name: /FC-000018/ }))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'contract', anchorId: 'fc-s1' }),
      )
    })

    await user.click(screen.getByRole('combobox', { name: '按合同或发货订单快速定位' }))
    await user.click(await screen.findByRole('option', { name: /正新松江中心仓/ }))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'batch', anchorId: 'batch-1' }),
      )
    })

    // 7. Click 清除筛选 -> restores default customer anchor
    await user.click(screen.getByTestId('lineage-filter-reset'))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'customer', anchorId: 'group:grp-hd' }),
      )
    })
  })

  it('[Item #22] suppresses partial fake sum on relation badges when any connecting batch has unknown (null) tonnage', async () => {
    const user = userEvent.setup()
    const baseApi = buildMockApi()
    const partialNullApi: CustomerBusinessApiClient = {
      ...baseApi,
      fetchLineage: vi.fn(async (params): Promise<CustomerBusinessLineagePayload> => {
        const base = await baseApi.fetchLineage!(params)
        return {
          ...base,
          fulfillmentHub: {
            ...base.fulfillmentHub,
            batches: [
              {
                ...base.fulfillmentHub.batches[0]!,
                nodeId: 'batch:line-1',
                batchCode: 'PD-000501',
                shipToWarehouseName: '松江仓',
                orderedQtyTon: 17.6,
                receivedQtyTon: null,
                purchaseAllocations: [
                  {
                    ...base.fulfillmentHub.batches[0]!.purchaseAllocations[0]!,
                    allocationId: 'pa-1',
                    folioContractId: 'fc-p1',
                    orderedQtyTon: 17.6,
                    pickupQtyTon: null,
                    receivedQtyTon: null,
                  },
                ],
                maskedPurchaseAllocationCount: 0,
                saleAllocations: [
                  {
                    ...base.fulfillmentHub.batches[0]!.saleAllocations[0]!,
                    allocationId: 'sa-1',
                    folioContractId: 'fc-s1',
                    orderedQtyTon: 17.6,
                    pickupQtyTon: null,
                    receivedQtyTon: null,
                  },
                ],
                maskedSaleAllocationCount: 0,
              },
              {
                ...base.fulfillmentHub.batches[0]!,
                nodeId: 'batch:line-2',
                batchCode: 'PD-000502',
                shipToWarehouseName: '嘉兴仓',
                orderedQtyTon: null,
                pickupQtyTon: null,
                receivedQtyTon: null,
                purchaseAllocations: [
                  {
                    ...base.fulfillmentHub.batches[0]!.purchaseAllocations[0]!,
                    allocationId: 'pa-2',
                    folioContractId: 'fc-p1',
                    orderedQtyTon: null,
                    pickupQtyTon: null,
                    receivedQtyTon: null,
                  },
                ],
                maskedPurchaseAllocationCount: 0,
                saleAllocations: [
                  {
                    ...base.fulfillmentHub.batches[0]!.saleAllocations[0]!,
                    allocationId: 'sa-2',
                    folioContractId: 'fc-s1',
                    orderedQtyTon: null,
                    pickupQtyTon: null,
                    receivedQtyTon: null,
                  },
                ],
                maskedSaleAllocationCount: 0,
              },
            ],
            totalBatchCount: 2,
          },
          edges: [
            { id: 'e:p1->b1', fromNodeId: 'purchase:fc-p1', toNodeId: 'batch:line-1', kind: 'fulfilled', label: '17.6吨' },
            { id: 'e:b1->s1', fromNodeId: 'batch:line-1', toNodeId: 'sale:fc-s1', kind: 'fulfilled', label: '17.6吨' },
            { id: 'e:p1->b2', fromNodeId: 'purchase:fc-p1', toNodeId: 'batch:line-2', kind: 'fulfilled', label: null },
            { id: 'e:b2->s1', fromNodeId: 'batch:line-2', toNodeId: 'sale:fc-s1', kind: 'fulfilled', label: null },
          ],
        }
      }),
      fetchLineageOptions: vi.fn().mockResolvedValue({
        customers: [],
        deals: [],
        contracts: [],
        batches: [],
        defaultAnchor: {
          anchorKind: 'deal',
          anchorId: 'deal-1',
          label: '黄油直供业务',
          customerKey: 'group:grp-hd',
        },
      }),
    }

    render(<CustomerBusinessLineageBoard host="pacta" api={partialNullApi} active />)
    const board = await screen.findByTestId('customer-business-lineage-board')
    await user.click(await within(board).findByTestId('cbp-lineage-node-sale:fc-s1'))

    // Must NOT show "源头供货 17.6 吨" (silently dropping the null batch!)
    const purBadge = within(board).getByTestId('cbp-ln-rel-badge-purchase:fc-p1')
    expect(purBadge.textContent?.trim()).toBe('源头供货')
  })

  it('[Plan A] renders zero-header ALL_CUSTOMERS overview, slim single-row single-sub-business banner with 6 collapsed entities, cross-customer doc bar, and statusFilter passthrough', async () => {
    const user = userEvent.setup()
    const baseApi = buildMockApi()

    const fetchLineageMock = vi.fn(
      async (params: {
        anchorKind: 'customer' | 'deal' | 'contract' | 'batch'
        anchorId: string
        customerKey?: string
        batchLimit?: number
        status?: 'active' | 'all' | 'archived'
      }): Promise<CustomerBusinessLineagePayload> => {
        const base = await baseApi.fetchLineage!(params)

        // 1. ALL_CUSTOMERS true overview (zero header)
        if (params.anchorKind === 'customer' && params.anchorId === ALL_CUSTOMERS_KEY) {
          return {
            ...base,
            anchor: {
              ...base.anchor,
              anchorKind: 'customer',
              anchorId: ALL_CUSTOMERS_KEY,
              title: '全部客户',
              customerKey: ALL_CUSTOMERS_KEY,
              customerName: '全部客户',
            },
            downstreamSales: [
              {
                ...base.downstreamSales[0]!,
                nodeId: 'sale:fc-s1',
                folioContractId: 'fc-s1',
                customerKey: 'group:grp-zx',
                customerDisplayName: '正新集团',
              },
            ],
            attribution: {
              ...base.attribution,
              customerKey: ALL_CUSTOMERS_KEY,
              kind: 'all',
              name: '全部客户',
              entityNames: [],
              involvedCustomers: [
                { customerKey: 'group:grp-zx', name: '正新集团', code: 'FG-ZX' },
                { customerKey: 'group:grp-pp', name: '盼盼食品', code: 'FG-PP' },
              ],
            },
          }
        }

        // 2. Single customer with 1 sub-business, 6 signing entities, and zero costs
        if (params.anchorKind === 'customer' && params.anchorId === 'group:grp-zx') {
          return {
            ...base,
            anchor: {
              ...base.anchor,
              anchorKind: 'customer',
              anchorId: 'group:grp-zx',
              title: '正新集团 · 全部子业务',
              customerKey: 'group:grp-zx',
              customerName: '正新集团',
            },
            fulfillmentHub: {
              ...base.fulfillmentHub,
              costSummaryByBorneAndCurrency: [],
              costs: [],
              dealBundleCostCount: 0,
            },
            attribution: {
              ...base.attribution,
              customerKey: 'group:grp-zx',
              kind: 'group',
              code: 'FG-ZX',
              name: '正新集团',
              entityNames: [
                '上海正新食品集团有限公司',
                '浙江正新供应链有限公司',
                '安徽正新食品有限公司',
                '山东正新食品有限公司',
                '河南正新食品有限公司',
                '广东正新食品有限公司',
              ],
              involvedCustomers: [{ customerKey: 'group:grp-zx', name: '正新集团', code: 'FG-ZX' }],
              subBusinesses: [
                {
                  ...base.attribution.subBusinesses[0]!,
                  nodeId: 'sub:deal-zx-1',
                  subBusinessId: 'deal-zx-1',
                  name: '正新-起酥油',
                },
              ],
            },
          }
        }

        // 3. Cross-customer shared purchase contract (2 involved customers)
        if (params.anchorKind === 'contract' && params.anchorId === 'fc-shared-buy') {
          return {
            ...base,
            anchor: {
              ...base.anchor,
              anchorKind: 'contract',
              anchorId: 'fc-shared-buy',
              contractKind: 'purchase',
              title: 'PO-SHARED · 集团统采棕榈油主合同',
              customerKey: ALL_CUSTOMERS_KEY,
              customerName: '全部客户与合同',
            },
            fulfillmentHub: {
              ...base.fulfillmentHub,
              costSummaryByBorneAndCurrency: [],
              costs: [],
              dealBundleCostCount: 0,
            },
            attribution: {
              ...base.attribution,
              customerKey: ALL_CUSTOMERS_KEY,
              kind: 'all',
              name: '全部客户与合同',
              entityNames: [],
              involvedCustomers: [
                { customerKey: 'group:grp-zx', name: '正新集团', code: 'FG-ZX' },
                { customerKey: 'group:grp-pp', name: '盼盼食品', code: 'FG-PP' },
              ],
              subBusinesses: [],
            },
          }
        }

        // 4. Pure stockpile purchase contract (0 involved customers)
        return {
          ...base,
          anchor: {
            ...base.anchor,
            anchorKind: 'contract',
            anchorId: 'fc-stockpile',
            contractKind: 'purchase',
            title: 'PO-STOCK · 港口纯备货采购单',
            customerKey: ALL_CUSTOMERS_KEY,
            customerName: '全部客户与合同',
          },
          fulfillmentHub: {
            ...base.fulfillmentHub,
            costSummaryByBorneAndCurrency: [],
            costs: [],
            dealBundleCostCount: 0,
          },
          attribution: {
            ...base.attribution,
            customerKey: ALL_CUSTOMERS_KEY,
            kind: 'all',
            name: '全部客户与合同',
            entityNames: [],
            involvedCustomers: [],
            subBusinesses: [],
          },
        }
      },
    )

    const optionsPayload: CustomerBusinessLineageOptionsPayload = {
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
        {
          key: 'group:grp-pp',
          kind: 'group',
          code: 'FG-PP',
          name: '盼盼食品',
          dealCount: 1,
          saleContractCount: 1,
          purchaseContractCount: 1,
        },
      ],
      deals: [],
      contracts: [
        {
          folioContractId: 'fc-shared-buy',
          code: 'PO-SHARED',
          contractNumber: 'PO-SHARED',
          title: '集团统采棕榈油主合同',
          kind: 'purchase',
          counterpartyName: '恒天然',
          dealId: null,
          dealName: null,
          customerKey: '__stockpile_purchase__',
          quantityTon: 500,
        },
        {
          folioContractId: 'fc-stockpile',
          code: 'PO-STOCK',
          contractNumber: 'PO-STOCK',
          title: '港口纯备货采购单',
          kind: 'purchase',
          counterpartyName: '中粮',
          dealId: null,
          dealName: null,
          customerKey: '__stockpile_purchase__',
          quantityTon: 100,
        },
      ],
      batches: [],
      defaultAnchor: {
        anchorKind: 'customer',
        anchorId: ALL_CUSTOMERS_KEY,
        label: '全部客户',
        customerKey: ALL_CUSTOMERS_KEY,
      },
    }

    const api: CustomerBusinessApiClient = {
      ...baseApi,
      fetchLineage: fetchLineageMock,
      fetchLineageOptions: vi.fn().mockResolvedValue(optionsPayload),
    }

    render(<CustomerBusinessLineageBoard host="pacta" api={api} active />)
    const board = await screen.findByTestId('customer-business-lineage-board')

    // ① ALL_CUSTOMERS overview: 0 header (.cbp-ln-attr-panel is NOT rendered), statusFilter='active' passed, sale customer shortcut visible
    expect(await within(board).findByTestId('cbp-lineage-node-sale:fc-s1')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-ln-customer-ledger')).toBeNull()
    expect(fetchLineageMock).toHaveBeenCalledWith(
      expect.objectContaining({ anchorKind: 'customer', anchorId: ALL_CUSTOMERS_KEY, status: 'active' }),
    )

    // Top status segmented control passes status='all' to fetchLineage
    await user.click(within(board).getByRole('tab', { name: '全部' }))
    await waitFor(() => {
      expect(fetchLineageMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ anchorKind: 'customer', anchorId: ALL_CUSTOMERS_KEY, status: 'all' }),
      )
    })

    // Expand Lane 3 (default 0-click state zooms Lane 2) then click customer shortcut button on Col 3 sale row -> switches directly to 正新集团 single-customer view!
    await user.click(within(board).getByTestId('cbp-ln-zoom-btn-3'))
    await user.click(within(board).getByTestId('cbp-ln-sale-customer-sale:fc-s1'))

    // ② Single customer with 1 sub-business + 6 signing entities + zero costs:
    const ledger = await within(board).findByTestId('cbp-ln-customer-ledger')
    expect(ledger).toHaveTextContent('正新集团')
    expect(ledger).toHaveTextContent('· 业务：正新-起酥油')
    // No 2nd-row tab bar when <= 1 sub-business
    expect(within(ledger).queryByRole('tablist')).toBeNull()
    // 6 signing entities collapsed into "6 家签约主体" trigger (never sprawling inline!)
    const entitiesToggle = within(ledger).getByTestId('cbp-ln-entities-toggle')
    expect(entitiesToggle).toHaveTextContent('6 家签约主体')
    expect(within(ledger).queryByTestId('cbp-ln-entities-panel')).toBeNull()
    await user.click(entitiesToggle)
    expect(within(ledger).getByTestId('cbp-ln-entities-panel')).toHaveTextContent('上海正新食品集团有限公司')
    await user.click(entitiesToggle)
    expect(within(ledger).queryByTestId('cbp-ln-entities-panel')).toBeNull()
    // No empty "物流杂费：—" and no redundant "取消单据聚焦" button
    expect(ledger.textContent).not.toContain('物流杂费')
    expect(within(ledger).queryByTestId('cbp-ln-clear-selection')).toBeNull()

    // ③ Cross-customer shared purchase contract -> 38px slim bar listing both involved customers
    await user.click(screen.getByTestId('lineage-filter-reset'))
    await waitFor(() => {
      expect(within(board).queryByTestId('cbp-ln-customer-ledger')).toBeNull()
    })
    await user.click(screen.getByRole('combobox', { name: '按合同或发货订单快速定位' }))
    await user.click(await screen.findByRole('option', { name: /PO-SHARED/ }))
    const crossLedger = await within(board).findByTestId('cbp-ln-customer-ledger')
    expect(crossLedger).toHaveTextContent('涉及 2 家客户')
    expect(within(crossLedger).getByTestId('cbp-ln-involved-customer-group:grp-zx')).toHaveTextContent('正新集团')
    expect(within(crossLedger).getByTestId('cbp-ln-involved-customer-group:grp-pp')).toHaveTextContent('盼盼食品')

    // ④ Stockpile purchase contract (0 downstream customers) -> honest stockpile hint
    await user.click(screen.getByRole('combobox', { name: '按合同或发货订单快速定位' }))
    await user.click(await screen.findByRole('option', { name: /PO-STOCK/ }))
    expect(await within(board).findByTestId('cbp-ln-stockpile-hint')).toHaveTextContent('备货采购（暂未关联下游客户）')
  })

  it('[Item #24] fires lineage-options and ALL_CUSTOMERS lineage in parallel on mount and degrades cleanly on empty/404 scope', async () => {
    const baseApi = buildMockApi()
    let resolveOptions!: (payload: CustomerBusinessLineageOptionsPayload) => void
    const optionsPromise = new Promise<CustomerBusinessLineageOptionsPayload>((resolve) => {
      resolveOptions = resolve
    })
    const fetchLineageMock = vi.fn().mockRejectedValue(Object.assign(new Error('上下游链路不存在或无权查看'), { status: 404 }))
    const fetchOptionsMock = vi.fn().mockReturnValue(optionsPromise)

    const api: CustomerBusinessApiClient = {
      ...baseApi,
      fetchLineage: fetchLineageMock,
      fetchLineageOptions: fetchOptionsMock,
    }

    render(<CustomerBusinessLineageBoard host="pacta" api={api} active />)

    // Both endpoints fire immediately in parallel BEFORE lineage-options resolves
    expect(fetchOptionsMock).toHaveBeenCalledTimes(1)
    expect(fetchLineageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        anchorKind: 'customer',
        anchorId: ALL_CUSTOMERS_KEY,
        status: 'active',
      }),
    )

    // Resolve options with empty scope (defaultAnchor: null) -> friendly EmptyState, never a red ErrorState
    resolveOptions({
      customers: [],
      deals: [],
      contracts: [],
      batches: [],
      defaultAnchor: null,
    })

    const board = await screen.findByTestId('customer-business-lineage-board')
    expect(await within(board).findByText('当前筛选下暂无关联单据')).toBeInTheDocument()
    expect(within(board).queryByText('上下游链路不存在或无权查看')).toBeNull()
  })

  it('[Item #25] renders V3 wide inline-text progress bars, 4-mode modular order cards, driver/plate/phone zone, mode filter, and interactive Order Detail Modal with draft workbench handoff', async () => {
    const user = userEvent.setup()
    const baseApi = buildMockApi()
    const onOpenDispatchBatch = vi.fn()

    const fetchLineageMock = vi.fn(async (params): Promise<CustomerBusinessLineagePayload> => {
      const base = await baseApi.fetchLineage!(params)
      return {
        ...base,
        anchor: {
          ...base.anchor,
          anchorKind: 'customer',
          anchorId: ALL_CUSTOMERS_KEY,
          title: '全部客户',
          customerKey: ALL_CUSTOMERS_KEY,
          customerName: '全部客户',
        },
        upstreamPurchases: [
          {
            ...base.upstreamPurchases[0]!,
            nodeId: 'purchase:fc-p1',
            isAnchor: false,
            folioContractId: 'fc-p1',
            code: 'FC-000014',
            title: '采购合同2026112003',
            supplierNames: ['星双耀食品供应链有限公司'],
            productNames: ['紫维艺起酥油 16kg/箱'],
            agreedTon: 5000,
            isFrameworkUnlimited: false,
            pendingPickupTon: 0,
            inTransitTon: 179.2,
            receivedTon: 320,
            linkedFulfilledTon: 499.2,
          },
          {
            ...base.upstreamPurchases[0]!,
            nodeId: 'purchase:fc-p-fw',
            isAnchor: false,
            folioContractId: 'fc-p-fw',
            code: 'FC-000011',
            title: '长期框架采买协议2026',
            documentNature: 'framework',
            supplierNames: ['益海嘉里（太仓）粮油工业有限公司'],
            productNames: ['黄维艺起酥油'],
            agreedTon: null,
            isFrameworkUnlimited: true,
            pendingPickupTon: 0,
            inTransitTon: 0,
            receivedTon: 0,
            linkedFulfilledTon: null,
            totalTaxInclusiveAmount: null,
          },
        ],
        fulfillmentHub: {
          ...base.fulfillmentHub,
          batches: [
            {
              ...base.fulfillmentHub.batches[0]!,
              nodeId: 'batch:line-stk',
              dispatchBatchId: 'batch-stk',
              fulfillmentLineId: 'line-stk',
              batchCode: 'PD-000478',
              fulfillmentMode: 'stockpile_inbound',
              businessType: 'stockpile',
              shipFromWarehouseName: '星双耀太仓厂',
              shipToWarehouseName: '济南备库仓',
              productName: '紫维艺起酥油',
              packageUnit: '箱',
              orderedBoxQty: 2600,
              pickupBoxQty: 2600,
              receivedBoxQty: null,
              orderedQtyTon: 41.6,
              pickupQtyTon: 41.6,
              receivedQtyTon: null,
              pickupStatus: 'picked_up',
              receiptStatus: 'pending_receipt',
              fulfillmentStatus: 'dispatched',
              vehicles: [
                {
                  id: 'vg-1',
                  code: 'PV-000610',
                  vehicleNumber: '鲁AL2516',
                  vehicleType: '17.5米挂车',
                  driverName: '孙海涛',
                  driverPhone: '15064021198',
                  externalSharedTonnage: null,
                  isAssignedToLine: true,
                },
                {
                  id: 'vg-2',
                  code: 'PV-000611',
                  vehicleNumber: '鲁VY7260',
                  vehicleType: '13米高栏',
                  driverName: '刘振华',
                  driverPhone: '18653694402',
                  externalSharedTonnage: null,
                  isAssignedToLine: false,
                },
              ],
              purchaseAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.purchaseAllocations[0]!,
                  allocationId: 'pa-stk',
                  folioContractId: 'fc-p1',
                  contractCode: 'FC-000014',
                  contractTitle: '采购合同2026112003',
                  orderedQtyTon: 41.6,
                  pickupQtyTon: 41.6,
                  receivedQtyTon: null,
                },
              ],
              maskedPurchaseAllocationCount: 0,
              saleAllocations: [],
              maskedSaleAllocationCount: 0,
              costCount: 0,
              costsByCurrency: [],
              costItems: [],
            },
            {
              ...base.fulfillmentHub.batches[0]!,
              nodeId: 'batch:line-out',
              dispatchBatchId: 'batch-out',
              fulfillmentLineId: 'line-out',
              batchCode: 'PD-000460',
              fulfillmentMode: 'warehouse_outbound',
              businessType: 'normal_trade',
              shipFromWarehouseKind: 'xsy_port_warehouse',
              shipFromWarehouseName: '合肥备库仓',
              shipToWarehouseName: '正新温州DC仓',
              receivingCompanyName: '浙江正新供应链',
              receiverName: '林主管',
              receiverPhone: '15857726012',
              receiverAddress: '温州市瓯海经济开发区',
              productName: '紫维艺起酥油',
              packageUnit: '箱',
              orderedBoxQty: 1100,
              pickupBoxQty: 1100,
              receivedBoxQty: 1095,
              orderedQtyTon: 17.6,
              pickupQtyTon: 17.6,
              receivedQtyTon: 17.52,
              varianceBoxQty: -5,
              varianceReason: '外箱破损退回5箱',
              pickupStatus: 'picked_up',
              receiptStatus: 'received_with_variance',
              fulfillmentStatus: 'received',
              vehicles: [
                {
                  id: 'vg-out',
                  code: 'PV-000625',
                  vehicleNumber: '皖S66968',
                  vehicleType: '13米高栏',
                  driverName: '王志强',
                  driverPhone: '13966213409',
                  externalSharedTonnage: null,
                  isAssignedToLine: true,
                },
              ],
              purchaseAllocations: [],
              maskedPurchaseAllocationCount: 0,
              saleAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.saleAllocations[0]!,
                  allocationId: 'sa-out',
                  folioContractId: 'fc-s1',
                  contractCode: 'FC-000018',
                  contractTitle: '正新起酥油报价单148-20261120',
                  orderedQtyTon: 17.6,
                  pickupQtyTon: 17.6,
                  receivedQtyTon: 17.52,
                },
              ],
              maskedSaleAllocationCount: 0,
            },
            {
              ...base.fulfillmentHub.batches[0]!,
              nodeId: 'batch:line-dir',
              dispatchBatchId: 'batch-dir',
              fulfillmentLineId: 'line-dir',
              batchCode: 'PD-000455',
              fulfillmentMode: 'direct_ship',
              businessType: 'normal_trade',
              shipFromWarehouseKind: 'supplier_factory',
              shipFromWarehouseName: '星双耀上海港',
              shipToWarehouseName: '正新郑州DC仓',
              productName: '紫维艺起酥油',
              packageUnit: '箱',
              orderedBoxQty: 2000,
              pickupBoxQty: 2000,
              receivedBoxQty: 2000,
              orderedQtyTon: 32,
              pickupQtyTon: 32,
              receivedQtyTon: 32,
              vehicles: [
                {
                  id: 'vg-dir',
                  code: 'PV-000598',
                  vehicleNumber: '豫J27921',
                  vehicleType: '17.5米平板',
                  driverName: '赵德柱',
                  driverPhone: null,
                  externalSharedTonnage: null,
                  isAssignedToLine: true,
                },
              ],
              purchaseAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.purchaseAllocations[0]!,
                  allocationId: 'pa-dir',
                  folioContractId: 'fc-p1',
                  contractCode: 'FC-000014',
                  contractTitle: '采购合同2026112003',
                  orderedQtyTon: 32,
                  pickupQtyTon: 32,
                  receivedQtyTon: 32,
                },
              ],
              maskedPurchaseAllocationCount: 0,
              saleAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.saleAllocations[0]!,
                  allocationId: 'sa-dir',
                  folioContractId: 'fc-s1',
                  contractCode: 'FC-000018',
                  contractTitle: '正新起酥油报价单148-20261120',
                  orderedQtyTon: 32,
                  pickupQtyTon: 32,
                  receivedQtyTon: 32,
                },
              ],
              maskedSaleAllocationCount: 0,
            },
          ],
          totalBatchCount: 3,
          supplyPlans: [],
        },
        downstreamSales: [
          {
            ...base.downstreamSales[0]!,
            nodeId: 'sale:fc-s1',
            isAnchor: false,
            folioContractId: 'fc-s1',
            code: 'FC-000018',
            title: '正新起酥油报价单148-20261120',
            customerEntityNames: ['上海正新食品集团有限公司'],
            agreedTon: 4000,
            isFrameworkUnlimited: false,
            receivedTon: 320,
            inTransitTon: 49.52,
          },
          {
            ...base.downstreamSales[0]!,
            nodeId: 'sale:fc-s-fw',
            isAnchor: false,
            folioContractId: 'fc-s-fw',
            code: 'FC-000017',
            title: '正新年度框架主协议2026',
            documentNature: 'framework',
            isFrameworkUnlimited: true,
            agreedTon: null,
            receivedTon: 0,
            inTransitTon: 0,
            pendingPickupTon: 0,
            orderCount: 0,
            totalTaxInclusiveAmount: null,
          },
        ],
        attribution: {
          ...base.attribution,
          customerKey: ALL_CUSTOMERS_KEY,
          kind: 'all',
          name: '全部客户',
        },
      }
    })

    const api: CustomerBusinessApiClient = {
      ...baseApi,
      fetchLineage: fetchLineageMock,
      fetchLineageOptions: vi.fn().mockResolvedValue({
        customers: [],
        deals: [],
        contracts: [],
        batches: [],
        defaultAnchor: {
          anchorKind: 'customer',
          anchorId: ALL_CUSTOMERS_KEY,
          label: '全部客户',
          customerKey: ALL_CUSTOMERS_KEY,
        },
      }),
    }

    render(
      <CustomerBusinessLineageBoard
        host="pacta"
        api={api}
        active
        onOpenDispatchBatch={onOpenDispatchBatch}
      />,
    )

    const board = await screen.findByTestId('customer-business-lineage-board')

    // 0. 0-click first load zooms Lane 2 (fulfillment) by default so modular order cards are immediately expanded
    expect(await within(board).findByTestId('cbp-ln-ledger-sheet')).toHaveAttribute('data-zoom', '2')

    // 1. Expand Lane 1 & Lane 3 (via 三栏平铺) to verify wide inline-text progress bars: finite shows exact percentage (499.2/5000 = 10.0%), framework NEVER fakes 0%
    await user.click(within(board).getByTestId('cbp-ln-zoom-btn-2'))
    const buyProg = await within(board).findByTestId('cbp-ln-wide-progress-purchase:fc-p1')
    expect(buyProg).toHaveTextContent('已提 499.2 吨 / 总量 5,000 吨')
    expect(buyProg).toHaveTextContent('10.0%')
    const buyFwProg = within(board).getByTestId('cbp-ln-wide-progress-purchase:fc-p-fw')
    expect(buyFwProg).toHaveTextContent('尚未提货 · 框架不限量')
    expect(buyFwProg.textContent).not.toContain('0%')

    const saleProg = within(board).getByTestId('cbp-ln-wide-progress-sale:fc-s1')
    expect(saleProg).toHaveTextContent('实收 320 · 在途 49.52 / 总量 4,000 吨')
    expect(saleProg).toHaveTextContent('9.2%')
    const saleFwProg = within(board).getByTestId('cbp-ln-wide-progress-sale:fc-s-fw')
    expect(saleFwProg).toHaveTextContent('尚无排车记录 · 框架不限量')
    expect(saleFwProg.textContent).not.toContain('0%')

    // 2. Three distinct modes rendered accurately on middle-column modular order cards
    const stkCard = within(board).getByTestId('cbp-lineage-node-batch:line-stk')
    expect(within(stkCard).getByTestId('cbp-ln-mode-tag-batch:line-stk')).toHaveTextContent('提货入仓')
    expect(stkCard).toHaveTextContent('星双耀太仓厂 → 入济南备库仓')
    expect(stkCard).toHaveTextContent('暂未绑定销售单（备库入仓）')
    expect(stkCard).toHaveTextContent('鲁AL2516')
    expect(stkCard).toHaveTextContent('孙海涛')
    expect(stkCard).toHaveTextContent('+另 1 车')
    expect(within(stkCard).getByTestId('cbp-ln-copy-phone-batch:line-stk')).toBeInTheDocument()

    const outCard = within(board).getByTestId('cbp-lineage-node-batch:line-out')
    expect(within(outCard).getByTestId('cbp-ln-mode-tag-batch:line-out')).toHaveTextContent('备库出仓送货')
    expect(outCard).toHaveTextContent('合肥备库仓 → 送正新温州DC仓')
    expect(outCard).toHaveTextContent('差 -5 箱')
    expect(outCard).toHaveTextContent('皖S66968')
    expect(outCard).toHaveTextContent('王志强')
    expect(outCard).toHaveTextContent('13966213409')

    const dirCard = within(board).getByTestId('cbp-lineage-node-batch:line-dir')
    expect(within(dirCard).getByTestId('cbp-ln-mode-tag-batch:line-dir')).toHaveTextContent('采销同车直发')
    expect(dirCard).toHaveTextContent('星双耀上海港 → 直发正新郑州DC仓')
    // Null/redacted phone displays — and renders NO copy button
    expect(within(dirCard).queryByTestId('cbp-ln-copy-phone-batch:line-dir')).toBeNull()

    // 3. Mode filter dropdown filters middle-column orders cleanly
    await user.click(screen.getByRole('combobox', { name: '按履约模式筛选' }))
    await user.click(await screen.findByRole('option', { name: '提货入仓（备库）' }))
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-stk')).toBeInTheDocument()
    expect(within(board).queryByTestId('cbp-lineage-node-batch:line-out')).toBeNull()
    expect(within(board).queryByTestId('cbp-lineage-node-batch:line-dir')).toBeNull()

    // Reset filter to show all orders again
    await user.click(screen.getByTestId('lineage-filter-reset'))
    expect(await within(board).findByTestId('cbp-lineage-node-batch:line-out')).toBeInTheDocument()

    // 4. Expand inline Order Detail inside multi-vehicle stockpile order card -> shows BOTH vehicles (no modal overlay!)
    await user.click(within(board).getByTestId('cbp-ln-open-order-detail-batch:line-stk'))
    const stkDetail = await within(board).findByTestId('cbp-ln-order-inline-detail-batch:line-stk')
    expect(within(board).getByTestId('cbp-ln-open-order-detail-batch:line-stk')).toHaveTextContent('收起详情')
    expect(within(board).getByTestId('cbp-ln-open-order-detail-batch:line-stk')).toHaveAttribute('aria-expanded', 'true')
    expect(stkDetail).toHaveTextContent('共 2 辆车')
    expect(stkDetail).toHaveTextContent('第 1 车')
    expect(stkDetail).toHaveTextContent('第 2 车')
    expect(stkDetail).toHaveTextContent('鲁AL2516')
    expect(stkDetail).toHaveTextContent('鲁VY7260')
    expect(stkDetail).toHaveTextContent('15064021198')
    expect(stkDetail).toHaveTextContent('18653694402')
    // Collapse inline detail cleanly
    await user.click(within(board).getByTestId('cbp-ln-open-order-detail-batch:line-stk'))
    expect(within(board).queryByTestId('cbp-ln-order-inline-detail-batch:line-stk')).toBeNull()
    expect(within(board).getByTestId('cbp-ln-open-order-detail-batch:line-stk')).toHaveTextContent('打开订单详情')

    // 5. Expand inline Order Detail on outbound order -> shows handover, variance, and triggers onOpenDispatchBatch callback!
    await user.click(within(board).getByTestId('cbp-ln-open-order-detail-batch:line-out'))
    const outDetail = await within(board).findByTestId('cbp-ln-order-inline-detail-batch:line-out')
    expect(outDetail).toHaveTextContent('浙江正新供应链')
    expect(outDetail).toHaveTextContent('林主管')
    expect(outDetail).toHaveTextContent('外箱破损退回5箱')

    await user.click(within(outDetail).getByTestId('cbp-ln-order-edit-draft-batch:line-out'))
    expect(onOpenDispatchBatch).toHaveBeenCalledTimes(1)
    expect(onOpenDispatchBatch).toHaveBeenCalledWith('batch-out')
  })

  it('[Focus #1] CustomerBusinessWorkbench mounts directly in 3-pane horizontal accordion (0 clicks), glides open Pane 01 & Pane 03 on pillar clicks, switches contracts in middle rail, and exits via button or Escape', async () => {
    const user = userEvent.setup()
    const api = buildMockApi()

    render(<CustomerBusinessWorkbench host="pacta" api={api} />)

    const wb = await screen.findByTestId('customer-business-workbench')
    await waitFor(() => {
      expect(screen.getByTestId('cbp-workspace-title')).toHaveTextContent('华东烘焙集团')
    })

    // 0-click first load: permanent 3-pane Dew accordion with Pane 02 (contracts) active + Pane 01 & Pane 03 visible narrow pillars!
    expect(wb).toHaveAttribute('data-active-pane', 'contracts')
    expect(wb).toHaveAttribute('data-focus', 'overview')
    expect(wb.querySelector('[data-accordion-pane="customers"]')).toHaveAttribute('data-active', 'false')
    expect(wb.querySelector('[data-accordion-pane="contracts"]')).toHaveAttribute('data-active', 'true')
    expect(wb.querySelector('[data-accordion-pane="fulfillment"]')).toHaveAttribute('data-active', 'false')
    expect(screen.getByTestId('cbp-dir-rail')).toBeInTheDocument()
    const fulfillmentRail = screen.getByTestId('cbp-fulfillment-rail')
    expect(fulfillmentRail).toBeInTheDocument()
    expect(fulfillmentRail).toHaveTextContent('2 笔')
    expect(screen.queryByTestId('cbp-detail-stage')).toBeNull()

    // Click Pane 01 collapsed pillar -> glides open full customer directory (Pane 01 active, Pane 02 & 03 contracted)
    await user.click(screen.getByTestId('cbp-rail-expand-dir'))
    expect(wb).toHaveAttribute('data-active-pane', 'customers')
    expect(screen.getByTestId('cbp-dir-stage')).toBeInTheDocument()
    expect(screen.getByTestId('cbp-contracts-rail')).toBeInTheDocument()
    expect(screen.getByTestId('cbp-fulfillment-rail')).toBeInTheDocument()

    // Click 查看子业务与合同 on customer card -> glides Pane 02 back open
    await user.click(screen.getByTestId('cbp-dir-enter-group:grp-hd'))
    expect(wb).toHaveAttribute('data-active-pane', 'contracts')

    // Click Pane 03 collapsed pillar directly -> glides Pane 03 open with default sub-business orders/costs!
    await user.click(screen.getByTestId('cbp-fulfillment-rail'))
    expect(wb).toHaveAttribute('data-active-pane', 'fulfillment')
    expect(wb).toHaveAttribute('data-focus', 'detail')
    expect(await screen.findByTestId('cbp-detail-stage')).toBeInTheDocument()

    // Return to Pane 02 via Escape
    await user.keyboard('{Escape}')
    expect(wb).toHaveAttribute('data-active-pane', 'contracts')

    // Click contract cost pill -> enters Pane 03 inline drilldown anchored to that contract
    const salesTable = screen.getByRole('table', { name: '销售合同列表' })
    await user.click(within(salesTable).getByRole('button', { name: '费 1' }))

    expect(wb).toHaveAttribute('data-active-pane', 'fulfillment')
    expect(wb).toHaveAttribute('data-focus', 'detail')
    expect(screen.getByTestId('cbp-dir-rail')).toBeInTheDocument()
    expect(screen.getByTestId('cbp-contracts-rail')).toBeInTheDocument()
    const stage = await screen.findByTestId('cbp-detail-stage')
    expect(within(stage).getByTestId('cbp-orders-costs-drawer')).toBeInTheDocument()
    expect(screen.getByTestId('cbp-anchor-contract-fc-s1')).toHaveAttribute('aria-selected', 'true')

    // Switch to another contract directly in middle anchor rail without collapsing back
    await user.click(screen.getByTestId('cbp-anchor-contract-fc-p1'))
    expect(screen.getByTestId('cbp-anchor-contract-fc-p1')).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => {
      expect(api.fetchCosts).toHaveBeenLastCalledWith(
        expect.objectContaining({ scopeKind: 'contract', scopeId: 'fc-p1' }),
      )
    })

    // Switch to sub-business anchor card in middle rail -> loads full sub-business bundle
    await user.click(screen.getByTestId('cbp-anchor-sub-deal-1'))
    expect(screen.getByTestId('cbp-anchor-sub-deal-1')).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => {
      expect(api.fetchCosts).toHaveBeenLastCalledWith(
        expect.objectContaining({ scopeKind: 'deal', scopeId: 'deal-1' }),
      )
    })

    // Exit Pane 03 via Escape key -> back to Pane 02 active
    await user.keyboard('{Escape}')
    expect(wb).toHaveAttribute('data-active-pane', 'contracts')
    expect(wb).toHaveAttribute('data-focus', 'overview')
    expect(screen.queryByTestId('cbp-detail-stage')).toBeNull()
    expect(screen.getByRole('table', { name: '销售合同列表' })).toBeInTheDocument()

    // Re-enter via sub-business orders pill and exit via stage collapse button
    await user.click(screen.getByTestId('cbp-sub-orders-deal-1'))
    expect(wb).toHaveAttribute('data-active-pane', 'fulfillment')
    await user.click(screen.getByTestId('cbp-stage-collapse'))
    expect(wb).toHaveAttribute('data-active-pane', 'contracts')
  })

  it('[Focus #2] CustomerBusinessLineageBoard defaults to 0-click Lane 2 accordion focus, glides open collapsed pillars on whole-lane click & 1/2/3/Esc, and honors linked-first sorting & redaction', async () => {
    const user = userEvent.setup()
    const baseApi = buildMockApi()

    const fetchLineageMock = vi.fn(async (params): Promise<CustomerBusinessLineagePayload> => {
      const base = await baseApi.fetchLineage!(params)
      return {
        ...base,
        upstreamPurchases: [
          {
            ...base.upstreamPurchases[0]!,
            nodeId: 'purchase:fc-p-unlinked',
            isAnchor: false,
            folioContractId: 'fc-p-unlinked',
            code: 'PO-UNLINKED',
            title: '无关采购合同（测试排在下方）',
          },
          {
            ...base.upstreamPurchases[0]!,
            nodeId: 'purchase:fc-p1',
            isAnchor: false,
            folioContractId: 'fc-p1',
            code: 'PO-2026-01',
            title: '关联采购主合同',
          },
        ],
        fulfillmentHub: {
          ...base.fulfillmentHub,
          batches: [
            {
              ...base.fulfillmentHub.batches[0]!,
              nodeId: 'batch:line-masked',
              batchCode: 'PD-MASKED-01',
              shipFromWarehouseName: '太仓监管仓',
              shipToWarehouseName: null,
              vehicles: [
                {
                  id: 'v-masked',
                  code: 'PV-001',
                  vehicleNumber: '苏E99881',
                  vehicleType: '厢式货车',
                  driverName: '张师傅',
                  driverPhone: null,
                  externalSharedTonnage: null,
                  isAssignedToLine: true,
                },
              ],
              purchaseAllocations: [
                {
                  ...base.fulfillmentHub.batches[0]!.purchaseAllocations[0]!,
                  folioContractId: 'fc-p1',
                  contractCode: 'PO-2026-01',
                },
              ],
              maskedPurchaseAllocationCount: 1,
              saleAllocations: [],
              maskedSaleAllocationCount: 2,
            },
          ],
          totalBatchCount: 1,
          supplyPlans: [],
        },
        edges: [
          { id: 'e:p1->bm', fromNodeId: 'purchase:fc-p1', toNodeId: 'batch:line-masked', kind: 'fulfilled', label: '12.5吨' },
        ],
      }
    })

    const api: CustomerBusinessApiClient = {
      ...baseApi,
      fetchLineage: fetchLineageMock,
      fetchLineageOptions: vi.fn().mockResolvedValue({
        customers: [],
        deals: [],
        contracts: [],
        batches: [],
        defaultAnchor: {
          anchorKind: 'customer',
          anchorId: ALL_CUSTOMERS_KEY,
          label: '全部客户',
          customerKey: ALL_CUSTOMERS_KEY,
        },
      }),
    }

    render(<CustomerBusinessLineageBoard host="pacta" api={api} active />)
    const board = await screen.findByTestId('customer-business-lineage-board')
    const sheet = await within(board).findByTestId('cbp-ln-ledger-sheet')

    // 1. 0-click first load: Lane 2 (履约订单) is already expanded as main stage, Lanes 1 & 3 are compact pillars
    expect(sheet).toHaveAttribute('data-zoom', '2')
    expect(within(board).getByTestId('cbp-ln-zoom-btn-2')).toHaveTextContent('三栏平铺')
    expect(within(board).getByTestId('cbp-ln-zoom-btn-2')).toHaveAttribute('aria-pressed', 'true')
    expect(within(board).getByTestId('cbp-ln-zoom-btn-1')).toHaveTextContent('展开')
    expect(within(board).getByTestId('cbp-ln-zoom-btn-3')).toHaveTextContent('展开')
    expect(within(board).getByTestId('cbp-lineage-node-purchase:fc-p1')).toHaveAttribute('data-compact', 'true')
    expect(within(board).getByTestId('cbp-lineage-node-sale:fc-s1')).toHaveAttribute('data-compact', 'true')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-masked')).not.toHaveAttribute('data-compact')

    // 2. Selecting order card floats linked purchase card (fc-p1) above unlinked card (fc-p-unlinked) in contracted lane 1
    await user.click(within(board).getByTestId('cbp-lineage-node-batch:line-masked'))
    const lane1 = sheet.querySelector('[data-lane="1"]') as HTMLElement
    const lane1Cards = Array.from(lane1.querySelectorAll('[data-card-id]')).map((el) =>
      el.getAttribute('data-card-id'),
    )
    expect(lane1Cards[0]).toBe('purchase:fc-p1')
    expect(lane1Cards[1]).toBe('purchase:fc-p-unlinked')
    expect(within(lane1).getByTestId('cbp-lineage-node-purchase:fc-p-unlinked')).toHaveClass('is-dimmed')

    // 3. In zoomed Lane 2 deep mode, full inline order detail is ALREADY visible on first load (no secondary click needed) and strictly honors masking!
    expect(within(board).queryByTestId('cbp-ln-open-order-detail-batch:line-masked')).toBeNull()
    const detail = within(board).getByTestId('cbp-ln-order-inline-detail-batch:line-masked')
    expect(detail).toHaveTextContent('其他客户收货仓')
    expect(detail).toHaveTextContent('另含 1 笔范围外采购配货（不在当前查看范围）')
    expect(detail).toHaveTextContent('另含 2 笔范围外销售配货（不在当前查看范围）')
    expect(within(detail).queryByRole('button', { name: /复制/ })).toBeNull()
    expect(board.textContent).not.toMatch(/锚点|四环|分母|脱敏|覆盖不累加|聚焦主干/)

    // 4. Clicking collapsed lane 1 whole pillar glides lane 1 open and contracts lane 2
    await user.click(lane1)
    expect(sheet).toHaveAttribute('data-zoom', '1')
    expect(within(board).getByTestId('cbp-lineage-node-purchase:fc-p1')).not.toHaveAttribute('data-compact')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-masked')).toHaveAttribute('data-compact', 'true')

    // 5. Escape switches to 三栏平铺 (data-zoom="0"), then keyboard '3' zooms lane 3 and '3' toggles back
    await user.keyboard('{Escape}')
    expect(sheet).toHaveAttribute('data-zoom', '0')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-masked')).not.toHaveAttribute('data-compact')

    await user.keyboard('3')
    expect(sheet).toHaveAttribute('data-zoom', '3')
    expect(within(board).getByTestId('cbp-lineage-node-batch:line-masked')).toHaveAttribute('data-compact', 'true')
    await user.keyboard('3')
    expect(sheet).toHaveAttribute('data-zoom', '0')
  })

  it('[Item #39] renders single-column full-width deep cards for all 3 lineage lanes (0 secondary clicks) and upgrades Workbench Pane 01 customer panorama table + Pane 03 same-screen orders & costs', async () => {
    const user = userEvent.setup()
    const baseApi = buildMockApi()
    const onOpenDispatchBatch = vi.fn()

    // 1. Test CustomerBusinessWorkbench: Pane 02 9 columns, Pane 01 full-width customer panorama table, Pane 03 same-screen orders + costs
    const { unmount } = render(<CustomerBusinessWorkbench host="pacta" api={baseApi} />)
    const wb = await screen.findByTestId('customer-business-workbench')
    await waitFor(() => {
      expect(screen.getByTestId('cbp-workspace-title')).toHaveTextContent('华东烘焙集团')
    })

    // Pane 02 sales table has all 9 columns
    const salesTable = screen.getByRole('table', { name: '销售合同列表' })
    const salesHeaders = within(salesTable)
      .getAllByRole('columnheader')
      .map((th) => th.textContent?.trim() ?? '')
    expect(salesHeaders).toHaveLength(9)
    expect(salesHeaders).toEqual(
      expect.arrayContaining([
        '销售合同',
        '签约主体',
        '所属子业务',
        '合同总额',
        '约定量',
        '待提 / 在途 / 实收',
        '单/费/链路',
        '协同状态',
      ]),
    )

    // Expand Pane 01 -> full-width 客户全景经营总表 DataTable (NOT shallow card grid!)
    await user.click(screen.getByTestId('cbp-rail-expand-dir'))
    expect(wb).toHaveAttribute('data-active-pane', 'customers')
    const dirTable = screen.getByRole('table', { name: '客户全景经营总表' })
    expect(dirTable).toBeInTheDocument()
    const dirRow = within(dirTable).getByTestId('cbp-customer-item-group:grp-hd')
    expect(dirRow).toHaveTextContent('华东烘焙集团')
    expect(dirRow).toHaveTextContent('集团')
    expect(dirRow).toHaveTextContent('2 个')
    expect(dirRow).toHaveTextContent('3 份')
    expect(dirRow).toHaveTextContent('1 份')
    expect(dirRow).toHaveTextContent('120 吨')
    expect(dirRow).toHaveTextContent('未覆盖 1 份')
    expect(dirRow).toHaveTextContent('600,000.00 CNY')
    expect(dirRow).toHaveTextContent('40,000.00 USD')

    // Click [直看订单与费用] directly from Pane 01 customer panorama table -> glides Pane 03 open in 全部同屏 mode!
    await user.click(within(dirRow).getByTestId('cbp-dir-fulfillment-group:grp-hd'))
    expect(wb).toHaveAttribute('data-active-pane', 'fulfillment')
    const stage = await screen.findByTestId('cbp-detail-stage')
    expect(await within(stage).findByTestId('cbp-orders-section')).toBeInTheDocument()
    expect(within(stage).getByTestId('cbp-costs-section')).toBeInTheDocument()
    expect(within(stage).getByRole('tab', { name: '全部同屏' })).toHaveAttribute('aria-selected', 'true')
    expect(within(stage).getByRole('table', { name: '履约订单明细表' })).toBeInTheDocument()
    expect(within(stage).getByRole('table', { name: '关联费用明细表' })).toBeInTheDocument()

    // Switch to 仅关联费用 and back to 仅履约订单
    await user.click(within(stage).getByRole('tab', { name: /仅关联费用/ }))
    expect(within(stage).queryByTestId('cbp-orders-section')).toBeNull()
    expect(within(stage).getByTestId('cbp-costs-section')).toBeInTheDocument()
    await user.click(within(stage).getByRole('tab', { name: /仅履约订单/ }))
    expect(within(stage).getByTestId('cbp-orders-section')).toBeInTheDocument()
    expect(within(stage).queryByTestId('cbp-costs-section')).toBeNull()

    unmount()

    // 2. Test CustomerBusinessLineageBoard deep single-column cards across Lanes 1, 2, 3
    const deepApi: CustomerBusinessApiClient = {
      ...baseApi,
      fetchLineage: vi.fn(async (params): Promise<CustomerBusinessLineagePayload> => {
        const base = await baseApi.fetchLineage!(params)
        return {
          ...base,
          upstreamPurchases: [
            {
              ...base.upstreamPurchases[0]!,
              pendingPickupTon: 40,
              inTransitTon: 20,
              receivedTon: 40,
              relatedAddendums: [
                {
                  folioContractId: 'fc-p1-add',
                  code: 'PO-2026-01-ADD',
                  title: '增补采购补充协议',
                  documentNature: 'addendum',
                  addendumMode: 'incremental',
                  agreedTon: 20,
                  currency: 'CNY',
                  totalTaxInclusiveAmount: '100000.00',
                  isIncludedInDenominator: true,
                  exclusionReason: null,
                },
              ],
            },
          ],
          fulfillmentHub: {
            ...base.fulfillmentHub,
            batches: [
              {
                ...base.fulfillmentHub.batches[0]!,
                shipFromWarehouseName: '太仓监管仓',
                shipToWarehouseName: '华东烘焙松江仓',
                receivingCompanyName: '华东烘焙中心有限公司',
                receiverName: '陈仓管',
                receiverPhone: '13800138000',
                receiverAddress: '上海市松江区食品工业园88号',
                varianceBoxQty: -3,
                varianceReason: '外箱受潮拒收3箱',
                notes: '冷链车需提前30分钟预约卸货口',
                vehicles: [
                  {
                    id: 'veh-1',
                    code: 'PV-01',
                    vehicleNumber: '沪A·88990',
                    vehicleType: '9.6米冷藏车',
                    driverName: '李师傅',
                    driverPhone: '13911112222',
                    externalSharedTonnage: null,
                    isAssignedToLine: true,
                  },
                  {
                    id: 'veh-2',
                    code: 'PV-02',
                    vehicleNumber: '苏E·66552',
                    vehicleType: '6.8米冷藏车',
                    driverName: '周师傅',
                    driverPhone: '13933334444',
                    externalSharedTonnage: 4.5,
                    isAssignedToLine: false,
                  },
                ],
                costItems: [
                  {
                    id: 'ci-1',
                    code: 'BC-9001',
                    costType: 'freight',
                    label: '上海干线冷链运费',
                    sourceScope: 'order_allocated',
                    borneBy: 'company',
                    currency: 'CNY',
                    effectiveAmount: '4500.00',
                    scopedAmount: '4500.00',
                    isScopeTruncated: false,
                    allocationLines: [],
                    maskedAllocationCount: 0,
                  },
                ],
              },
            ],
          },
        }
      }),
      fetchLineageOptions: vi.fn().mockResolvedValue({
        customers: [],
        deals: [],
        contracts: [],
        batches: [],
        defaultAnchor: {
          anchorKind: 'customer',
          anchorId: 'group:grp-hd',
          label: '华东烘焙集团',
          customerKey: 'group:grp-hd',
        },
      }),
    }

    render(
      <CustomerBusinessLineageBoard
        host="pacta"
        api={deepApi}
        active
        onOpenDispatchBatch={onOpenDispatchBatch}
      />,
    )
    const board = await screen.findByTestId('customer-business-lineage-board')

    // Lane 2 (0-click default): deep card directly exposes ALL 2 vehicles, handover contacts, variance reason & direct costs!
    const batchCard = await within(board).findByTestId('cbp-lineage-node-batch:line-1')
    expect(batchCard).toHaveAttribute('data-deep', 'true')
    expect(batchCard).toHaveTextContent('第 1 车')
    expect(batchCard).toHaveTextContent('第 2 车')
    expect(batchCard).toHaveTextContent('沪A·88990')
    expect(batchCard).toHaveTextContent('苏E·66552')
    expect(batchCard).toHaveTextContent('李师傅')
    expect(batchCard).toHaveTextContent('周师傅')
    expect(batchCard).toHaveTextContent('陈仓管')
    expect(batchCard).toHaveTextContent('外箱受潮拒收3箱')
    expect(batchCard).toHaveTextContent('冷链车需提前30分钟预约卸货口')
    expect(batchCard).toHaveTextContent('4,500.00 CNY')

    // Expand Lane 1 (买进合同): deep card directly exposes 4-state progress, supply batches table & addendums (NO secondary toggle!)
    await user.click(within(board).getByTestId('cbp-ln-zoom-btn-1'))
    const purCard = within(board).getByTestId('cbp-lineage-node-purchase:fc-p1')
    expect(purCard).toHaveAttribute('data-deep', 'true')
    expect(purCard).toHaveTextContent('恒天然供应商')
    expect(purCard).toHaveTextContent('广荟食品')
    expect(purCard).toHaveTextContent('待提余量')
    expect(purCard).toHaveTextContent('增补采购补充协议')
    expect(within(purCard).getByTestId('cbp-ln-purchase-deep-supply-purchase:fc-p1')).toHaveTextContent('PD-000101')
    expect(within(purCard).getByTestId('cbp-ln-purchase-deep-supply-purchase:fc-p1')).toHaveTextContent('沪A·88990')

    // Expand Lane 3 (卖出合同): deep card directly exposes 4-state delivery progress, upstream supply batches & addendums!
    await user.click(within(board).getByTestId('cbp-ln-zoom-btn-3'))
    const saleCard = within(board).getByTestId('cbp-lineage-node-sale:fc-s1')
    expect(saleCard).toHaveAttribute('data-deep', 'true')
    expect(saleCard).toHaveTextContent('华东烘焙中心有限公司')
    expect(saleCard).toHaveTextContent('广荟食品')
    expect(saleCard).toHaveTextContent('待排车余量')
    expect(saleCard).toHaveTextContent('调价覆盖协议')
    expect(within(saleCard).getByTestId('cbp-ln-sale-deep-delivery-sale:fc-s1')).toHaveTextContent('PD-000101')
    expect(within(saleCard).getByTestId('cbp-ln-sale-deep-delivery-sale:fc-s1')).toHaveTextContent('华东黄油采购主合同')

    // Plain language check across all 3 deep states
    expect(board.textContent).not.toMatch(/锚点|四环|分母|脱敏|覆盖不累加|重查|显式合同配对|聚焦主干/)
  })
})
