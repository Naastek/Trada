import { describe, expect, it } from 'vitest'

import { buildContractAnalysis } from './contractAnalysis.js'
import type { LegalContract, TradeDeal } from './domain.js'

const dealA: TradeDeal = {
  id: 'deal-a',
  code: '20260801-KH-001',
  productId: 'prod-1',
  productName: '薯条',
  category: '冻品',
  customerGroupId: 'group-1',
  customerGroupName: '华东餐饮集团',
  businessPortfolioId: 'port-1',
  businessPortfolioName: '华东冻品',
  customerPartyId: 'cust-1',
  customerName: '华东餐饮有限公司',
  ownerAuthUserId: 'sales-1',
  committedQuantity: null,
  executionStartDate: null,
  executionEndDate: null,
  currency: null,
  status: 'active',
  currentTermsVersion: 0,
  terms: [],
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-01T00:00:00.000Z',
}

const dealB: TradeDeal = {
  ...dealA,
  id: 'deal-b',
  code: '20260801-KH-002',
  productId: 'prod-2',
  productName: '鸡块',
}

const dealUsd: TradeDeal = {
  ...dealA,
  id: 'deal-usd',
  code: '20260801-HW-001',
  customerGroupId: 'group-2',
  customerGroupName: '海外客户集团',
  customerName: 'Overseas Co',
}

function makeContract(overrides: Partial<LegalContract> & Pick<LegalContract, 'id' | 'dealId' | 'direction' | 'contractNumber'>): LegalContract {
  return {
    productIds: ['prod-1'],
    contractStructure: 'complete',
    ownEntityId: 'own-1',
    partyId: `${overrides.direction}-party`,
    customerTitleId: null,
    currency: 'CNY',
    quantity: '100.000',
    quantityUnit: '吨',
    pricingMode: 'unit_price',
    unitPrice: overrides.direction === 'purchase' ? '80.00' : '100.00',
    totalAmount: null,
    taxBasis: 'tax_inclusive',
    taxRate: '13.00',
    priceBasis: 'delivered',
    paymentDays: overrides.direction === 'purchase' ? 0 : 30,
    executionStartDate: '2026-08-01',
    executionEndDate: '2026-08-31',
    directCosts: [],
    signedDate: '2026-07-25',
    effectiveDate: '2026-08-01',
    expiryDate: '2026-08-31',
    status: 'effective',
    entryStatus: 'completed',
    currentRevision: 1,
    revisions: [],
    createdAt: '2026-07-25T00:00:00.000Z',
    updatedAt: '2026-07-25T00:00:00.000Z',
    ...overrides,
  }
}

describe('buildContractAnalysis', () => {
  it('calculates contract-based cash need and profit across contract, customer, and month dimensions without orders', () => {
    const result = buildContractAnalysis([dealA], [
      makeContract({ id: 'p-1', dealId: 'deal-a', direction: 'purchase', contractNumber: 'PO-001', unitPrice: '80.00', paymentDays: 0, executionStartDate: '2026-08-01' }),
      makeContract({ id: 's-1', dealId: 'deal-a', direction: 'sale', contractNumber: 'SO-001', unitPrice: '100.00', paymentDays: 30, executionStartDate: '2026-08-01' }),
    ])

    expect(result.totalContractCount).toBe(2)
    expect(result.gapContractCount).toBe(0)
    expect(result.unscheduledContracts).toEqual([])
    expect(result.byCurrency).toHaveLength(1)
    expect(result.byCurrency[0]).toMatchObject({
      currency: 'CNY',
      estimatedRevenueAmount: '10000.00',
      estimatedPurchaseCostAmount: '8000.00',
      estimatedContributionMarginAmount: '2000.00',
      estimatedContributionMarginRate: '20.00',
      cash: expect.objectContaining({
        peakCashOccupationAmount: '8000.00',
        peakDate: '2026-08-01',
        totalPurchaseOutflowAmount: '8000.00',
        totalSaleInflowAmount: '10000.00',
        netCashFlowAmount: '2000.00',
        coverage: 'complete',
      }),
    })
    expect(result.byCustomer).toEqual([expect.objectContaining({
      customerGroupName: '华东餐饮集团',
      currency: 'CNY',
      estimatedContributionMarginAmount: '2000.00',
      peakCashOccupationAmount: '8000.00',
      peakDate: '2026-08-01',
    })])
    expect(result.byMonth).toEqual([
      expect.objectContaining({
        month: '2026-08',
        currency: 'CNY',
        purchaseOutflowAmount: '8000.00',
        saleInflowAmount: '10000.00',
        monthPeakCashOccupationAmount: '8000.00',
        monthPeakDate: '2026-08-01',
      }),
    ])
  })

  it('applies tax rate to tax-exclusive contracts for cash flow and normalizes mixed tax basis for profit', () => {
    const result = buildContractAnalysis([dealA], [
      makeContract({
        id: 'p-ex', dealId: 'deal-a', direction: 'purchase', contractNumber: 'PO-EX',
        quantity: '10.000', unitPrice: '100.00', taxBasis: 'tax_exclusive', taxRate: '13.00', paymentDays: 0,
      }),
      makeContract({
        id: 's-in', dealId: 'deal-a', direction: 'sale', contractNumber: 'SO-IN',
        quantity: '10.000', unitPrice: '135.60', taxBasis: 'tax_inclusive', taxRate: '13.00', paymentDays: 15,
      }),
    ])

    const purchaseRow = result.contracts.find(row => row.contractId === 'p-ex')!
    expect(purchaseRow.contractAmount).toBe('1000.00')
    expect(purchaseRow.cashAmount).toBe('1130.00')
    expect(purchaseRow.taxExclusiveAmount).toBe('1000.00')

    // Sale 1356.00 tax-inclusive @ 13% = 1200.00 tax-exclusive -> margin = 1200 - 1000 = 200.00
    expect(result.byDeal[0]).toMatchObject({
      revenueAmount: '1200.00',
      purchaseCostAmount: '1000.00',
      contributionMarginAmount: '200.00',
      peakCashOccupationAmount: '1130.00',
      peakDate: '2026-08-01',
    })
    expect(result.byDeal[0]!.notes).toContain('采销含税口径不同，预计毛利按不含税口径折算对比')
  })

  it('recomputes customer peak cash from merged daily events rather than summing deal peaks', () => {
    // Deal A: pay 5000 on Aug 1, collect 6000 on Aug 10 (peak 5000)
    // Deal B: pay 4000 on Aug 15, collect 5000 on Aug 25 (peak 4000)
    // Combined customer cash timeline: Aug 1 (-5000), Aug 10 (+1000), Aug 15 (-3000), Aug 25 (+2000)
    // Merged customer peak is 5000 (NOT 5000 + 4000 = 9000)!
    const result = buildContractAnalysis([dealA, dealB], [
      makeContract({ id: 'pa', dealId: 'deal-a', direction: 'purchase', contractNumber: 'PO-A', quantity: '1.000', unitPrice: '5000.00', executionStartDate: '2026-08-01', paymentDays: 0 }),
      makeContract({ id: 'sa', dealId: 'deal-a', direction: 'sale', contractNumber: 'SO-A', quantity: '1.000', unitPrice: '6000.00', executionStartDate: '2026-08-01', paymentDays: 9 }),
      makeContract({ id: 'pb', dealId: 'deal-b', direction: 'purchase', contractNumber: 'PO-B', quantity: '1.000', unitPrice: '4000.00', executionStartDate: '2026-08-15', paymentDays: 0 }),
      makeContract({ id: 'sb', dealId: 'deal-b', direction: 'sale', contractNumber: 'SO-B', quantity: '1.000', unitPrice: '5000.00', executionStartDate: '2026-08-15', paymentDays: 10 }),
    ])

    expect(result.byCustomer).toHaveLength(1)
    expect(result.byCustomer[0]).toMatchObject({
      customerGroupName: '华东餐饮集团',
      peakCashOccupationAmount: '5000.00',
      peakDate: '2026-08-01',
      estimatedContributionMarginAmount: '2000.00',
    })
  })

  it('explicitly discloses gaps for framework contracts missing quantity, price, or dates and isolates currencies', () => {
    const result = buildContractAnalysis([dealA, dealUsd], [
      makeContract({
        id: 'fw-1', dealId: 'deal-a', direction: 'purchase', contractNumber: 'FW-001',
        contractStructure: 'framework', quantity: null, unitPrice: null, executionStartDate: null, executionEndDate: null, effectiveDate: null, paymentDays: null,
      }),
      makeContract({
        id: 'usd-p', dealId: 'deal-usd', direction: 'purchase', contractNumber: 'PO-USD',
        currency: 'USD', quantity: '10.000', unitPrice: '50.00', executionStartDate: '2026-09-01', paymentDays: 0,
      }),
    ])

    expect(result.frameworkContractCount).toBe(1)
    expect(result.unscheduledContracts).toHaveLength(1)
    expect(result.unscheduledContracts[0]!.contractNumber).toBe('FW-001')
    expect(result.unscheduledContracts[0]!.gaps).toEqual(expect.arrayContaining([
      '框架合同缺少数量',
      '框架合同缺少单价',
      '框架合同缺少履行或生效日期，暂无法排入资金时间线',
      '缺少账期天数，暂无法测算预计收付日期',
    ]))
    expect(result.byCurrency.map(item => item.currency)).toEqual(['CNY', 'USD'])
  })

  it('preserves availableMonths while filtering rows to the requested month', () => {
    const result = buildContractAnalysis([dealA, dealB], [
      makeContract({ id: 'p-aug', dealId: 'deal-a', direction: 'purchase', contractNumber: 'PO-AUG', executionStartDate: '2026-08-05', executionEndDate: '2026-08-20', paymentDays: 0 }),
      makeContract({ id: 'p-sep', dealId: 'deal-b', direction: 'purchase', contractNumber: 'PO-SEP', executionStartDate: '2026-09-05', executionEndDate: '2026-09-20', paymentDays: 0 }),
    ], [], { month: '2026-09' })

    expect(result.availableMonths).toEqual(expect.arrayContaining(['2026-09', '2026-08']))
    expect(result.contracts.map(row => row.contractNumber)).toEqual(['PO-SEP'])
  })

  it('deduplicates multi-period quote_update contract_lines per product and derives framework quantity from active lines', () => {
    const fwPurchase = makeContract({
      id: 'fw-p',
      dealId: 'deal-a',
      direction: 'purchase',
      contractNumber: 'FW-P-001',
      contractStructure: 'framework',
      quantity: null,
      quantityUnit: null,
      unitPrice: null,
      totalAmount: null,
      paymentDays: 0,
      executionStartDate: '2026-10-05',
      executionEndDate: '2026-10-31',
      effectiveDate: '2026-09-01',
      expiryDate: '2026-12-31',
      lines: [
        {
          id: 'line-sep',
          contractId: 'fw-p',
          productId: 'prod-1',
          quantity: '100',
          quantityUnit: '吨',
          unitWeightKg: null,
          pricingMode: 'unit_price',
          unitPrice: '8500',
          totalAmount: null,
          validFrom: '2026-09-01',
          validTo: '2026-09-30',
          sourceFileId: null,
          changeReason: '9月报价',
          sortOrder: 0,
          createdAt: '2026-09-01T00:00:00Z',
          updatedAt: '2026-09-01T00:00:00Z',
        },
        {
          id: 'line-oct',
          contractId: 'fw-p',
          productId: 'prod-1',
          quantity: '120',
          quantityUnit: '吨',
          unitWeightKg: null,
          pricingMode: 'unit_price',
          unitPrice: '8800',
          totalAmount: null,
          taxRate: null,
          validFrom: '2026-10-01',
          validTo: null,
          sourceFileId: null,
          changeReason: '10月调价',
          sortOrder: 1,
          createdAt: '2026-10-01T00:00:00Z',
          updatedAt: '2026-10-01T00:00:00Z',
        },
      ],
    })
    const result = buildContractAnalysis([dealA], [fwPurchase])
    const row = result.contracts[0]!
    expect(row.contractAmount).toBe('1056000.00')
    expect(row.quantity).toBe('120.000')
    expect(row.quantityUnit).toBe('吨')
    expect(result.byDeal[0]?.purchaseQuantity).toBe('120.000')
    expect(result.byDeal[0]?.quantityUnit).toBe('吨')
  })

  it('computes per-line tax-exclusive and cash amounts when products carry different tax rates', () => {
    const multiTaxContract = makeContract({
      id: 'multi-tax',
      dealId: dealA.id,
      direction: 'sale',
      contractNumber: 'SO-MULTI-TAX',
      quantity: null,
      quantityUnit: null,
      unitPrice: null,
      totalAmount: null,
      taxBasis: 'tax_inclusive',
      taxRate: null,
      lines: [
        {
          id: 'l-1',
          contractId: 'multi-tax',
          productId: 'prod-1',
          quantity: '10',
          quantityUnit: '吨',
          unitWeightKg: null,
          pricingMode: 'unit_price',
          unitPrice: '113',
          totalAmount: null,
          taxRate: '13.00',
          validFrom: null,
          validTo: null,
          sourceFileId: null,
          changeReason: '',
          sortOrder: 0,
          createdAt: '2026-08-01T00:00:00Z',
          updatedAt: '2026-08-01T00:00:00Z',
        },
        {
          id: 'l-2',
          contractId: 'multi-tax',
          productId: 'prod-2',
          quantity: '10',
          quantityUnit: '吨',
          unitWeightKg: null,
          pricingMode: 'unit_price',
          unitPrice: '109',
          totalAmount: null,
          taxRate: '9.00',
          validFrom: null,
          validTo: null,
          sourceFileId: null,
          changeReason: '',
          sortOrder: 1,
          createdAt: '2026-08-01T00:00:00Z',
          updatedAt: '2026-08-01T00:00:00Z',
        },
      ],
    })
    const result = buildContractAnalysis([dealA], [multiTaxContract])
    const row = result.contracts[0]!
    expect(row.contractAmount).toBe('2220.00')
    expect(row.cashAmount).toBe('2220.00')
    expect(row.taxExclusiveAmount).toBe('2000.00')
    expect(row.gaps).not.toContain('缺少税率')
  })

  it('calculates per-line mixed taxBasis, tradeTerm/priceBasis, and split paymentDays cashflow events accurately', () => {
    const mixedContract = makeContract({
      id: 'per-product-terms',
      dealId: dealA.id,
      direction: 'sale',
      contractNumber: 'SO-PER-PROD',
      quantity: null,
      quantityUnit: null,
      unitPrice: null,
      totalAmount: null,
      taxBasis: null,
      taxRate: null,
      priceBasis: null,
      paymentDays: null,
      executionStartDate: '2026-08-01',
      lines: [
        {
          id: 'pl-1',
          contractId: 'per-product-terms',
          productId: 'prod-1',
          quantity: '10',
          quantityUnit: '吨',
          unitWeightKg: null,
          pricingMode: 'unit_price',
          unitPrice: '113',
          totalAmount: null,
          taxRate: '13.00',
          taxBasis: 'tax_inclusive',
          tradeTerm: 'DDP',
          priceBasis: 'delivered',
          paymentDays: 10,
          validFrom: null,
          validTo: null,
          sourceFileId: null,
          changeReason: '',
          sortOrder: 0,
          createdAt: '2026-08-01T00:00:00Z',
          updatedAt: '2026-08-01T00:00:00Z',
        },
        {
          id: 'pl-2',
          contractId: 'per-product-terms',
          productId: 'prod-2',
          quantity: '10',
          quantityUnit: '吨',
          unitWeightKg: null,
          pricingMode: 'unit_price',
          unitPrice: '100',
          totalAmount: null,
          taxRate: '9.00',
          taxBasis: 'tax_exclusive',
          tradeTerm: 'EXW',
          priceBasis: 'ex_works',
          paymentDays: 30,
          validFrom: null,
          validTo: null,
          sourceFileId: null,
          changeReason: '',
          sortOrder: 1,
          createdAt: '2026-08-01T00:00:00Z',
          updatedAt: '2026-08-01T00:00:00Z',
        },
      ],
    })
    const result = buildContractAnalysis([dealA], [mixedContract])
    const row = result.contracts[0]!
    // Line 1: 10 * 113 = 1130 (tax_inclusive @ 13%) -> cash 1130.00, taxExcl 1000.00, due 2026-08-11
    // Line 2: 10 * 100 = 1000 (tax_exclusive @ 9%) -> cash 1090.00, taxExcl 1000.00, due 2026-08-31
    expect(row.cashAmount).toBe('2220.00')
    expect(row.taxExclusiveAmount).toBe('2000.00')
    expect(row.taxBasis).toBeNull()
    expect(row.priceBasis).toBe('ex_works')
    expect(row.paymentDays).toBeNull()
    expect(row.expectedCashDate).toBe('2026-08-11')
    expect(row.cashTimingReady).toBe(true)
    expect(row.gaps).toEqual([])
    expect(result.byCurrency[0]?.cash.events).toEqual([
      expect.objectContaining({ date: '2026-08-11', amount: '1130.00', direction: 'inflow' }),
      expect.objectContaining({ date: '2026-08-31', amount: '1090.00', direction: 'inflow' }),
    ])
    expect(result.byCurrency[0]?.cash.totalSaleInflowAmount).toBe('2220.00')
    expect(result.byCurrency[0]?.cash.warnings).toContain('存在出厂价合同，另计运费尚未纳入资金测算')
  })

  it('aggregates byTradeType, filters by tradeType, and deducts contract-attached sample/other costs from profit and cash', () => {
    const dealImport = { ...dealA, id: 'deal-import', code: 'TD-IMP', tradeType: '进口' }
    const dealDomestic = { ...dealB, id: 'deal-dom', code: 'TD-DOM', tradeType: '内贸' }
    const pImport = makeContract({
      id: 'p-imp', dealId: dealImport.id, direction: 'purchase', contractNumber: 'PO-IMP',
      quantity: '10', unitPrice: '100', paymentDays: 0, executionStartDate: '2026-08-01',
    })
    const sImport = makeContract({
      id: 's-imp', dealId: dealImport.id, direction: 'sale', contractNumber: 'SO-IMP',
      quantity: '10', unitPrice: '150', paymentDays: 30, executionStartDate: '2026-08-01',
    })
    const pDom = makeContract({
      id: 'p-dom', dealId: dealDomestic.id, direction: 'purchase', contractNumber: 'PO-DOM',
      quantity: '10', unitPrice: '200', paymentDays: 0, executionStartDate: '2026-08-01',
    })
    const sDom = makeContract({
      id: 's-dom', dealId: dealDomestic.id, direction: 'sale', contractNumber: 'SO-DOM',
      quantity: '10', unitPrice: '260', paymentDays: 10, executionStartDate: '2026-08-01',
    })
    const sampleCost = {
      id: 'oc-sample',
      dealId: dealImport.id,
      contractId: pImport.id,
      contractLinkId: null,
      costType: 'sample' as const,
      label: '首批样品检测费',
      currency: 'CNY' as const,
      periodStart: null,
      periodEnd: null,
      expectedPaymentDate: '2026-08-05',
      notes: '',
      createdByAuthUserId: 'u-1',
      createdAt: '2026-08-01T00:00:00Z',
      updatedAt: '2026-08-01T00:00:00Z',
      plannedAmount: '100.00',
      actualAmount: '0.00',
      reconciledAmount: '0.00',
      effectiveAmount: '100.00',
      outstandingAmount: '100.00',
      status: 'planned' as const,
      entries: [],
    }

    const sampleCostContext = {
      item: sampleCost,
      deal: dealImport,
      currency: 'CNY' as const,
    }

    const full = buildContractAnalysis([dealImport, dealDomestic], [pImport, sImport, pDom, sDom], [sampleCostContext])
    expect(full.availableTradeTypes).toEqual(expect.arrayContaining(['进口', '内贸']))
    const importGroup = full.byTradeType.find(row => row.tradeType === '进口')
    expect(importGroup).toMatchObject({
      tradeType: '进口',
      dealCount: 1,
      contractCount: 2,
      estimatedOtherCostAmount: '100.00',
      // Revenue 1500 - Purchase 1000 - Sample 100 = 400
      estimatedContributionMarginAmount: '400.00',
      // Peak cash: 2026-08-01 (-1000) + 2026-08-05 (-100) = -1100
      peakCashOccupationAmount: '1100.00',
      peakDate: '2026-08-05',
    })
    expect(full.byDeal.find(row => row.dealId === dealImport.id)).toMatchObject({
      tradeType: '进口',
      otherCostAmount: '100.00',
      contributionMarginAmount: '400.00',
      peakCashOccupationAmount: '1100.00',
    })

    const filtered = buildContractAnalysis([dealImport, dealDomestic], [pImport, sImport, pDom, sDom], [sampleCostContext], { tradeType: '进口' })
    expect(filtered.contracts.map(c => c.contractNumber)).toEqual(['PO-IMP', 'SO-IMP'])
    expect(filtered.byTradeType).toHaveLength(1)
    expect(filtered.byTradeType[0]?.tradeType).toBe('进口')
  })

  it('includes ungrouped contracts (dealId === null) and their attached other_cost_items across all contractAnalysis dimensions', () => {
    const ungroupedSale = makeContract({
      id: 's-ungrouped',
      dealId: null,
      direction: 'sale',
      contractNumber: 'SO-UNGROUPED',
      partyId: 'cust-party-1',
      productIds: ['prod-1'],
      quantity: '10.000',
      unitPrice: '200.00',
      paymentDays: 10,
      executionStartDate: '2026-08-01',
    })
    const ungroupedCost = {
      id: 'oc-ungrouped',
      dealId: null,
      contractId: ungroupedSale.id,
      contractLinkId: null,
      purchaseContractId: null,
      saleContractId: null,
      costType: 'warehouse' as const,
      label: '未归组合同仓储费',
      currency: 'CNY' as const,
      periodStart: null,
      periodEnd: null,
      expectedPaymentDate: '2026-08-03',
      notes: '',
      createdByAuthUserId: 'u-1',
      createdAt: '2026-08-01T00:00:00Z',
      updatedAt: '2026-08-01T00:00:00Z',
      estimatedAmount: '300.00',
      actualAmount: '0.00',
      offsetAmount: '0.00',
      effectiveAmount: '300.00',
      varianceAmount: null,
      status: 'estimated' as const,
      entries: [],
    }
    const result = buildContractAnalysis(
      [],
      [ungroupedSale],
      [{ item: ungroupedCost, deal: null, quantityUnit: '吨' }],
      {
        parties: [{
          id: 'cust-party-1',
          name: '独立客户有限公司',
          taxId: null,
          customerGroupId: 'cg-solo',
          customerGroupName: '独立客户集团',
          roles: ['customer'],
          contactName: null,
          contactPhone: null,
          status: 'active',
          createdAt: '2026-08-01T00:00:00Z',
          updatedAt: '2026-08-01T00:00:00Z',
        }],
        products: [{
          id: 'prod-1',
          code: 'P-01',
          name: '薯条',
          categoryId: 'cat-1',
          specification: null,
          status: 'active',
          createdAt: '2026-08-01T00:00:00Z',
          updatedAt: '2026-08-01T00:00:00Z',
        }],
      },
    )

    expect(result.totalContractCount).toBe(1)
    expect(result.byDeal).toEqual([])
    expect(result.contracts[0]).toMatchObject({
      contractId: 's-ungrouped',
      dealId: null,
      dealCode: '未归组合同',
      customerGroupId: 'cg-solo',
      customerGroupName: '独立客户集团',
      productName: '薯条',
      otherCostAmount: '300.00',
      contractAmount: '2000.00',
    })
    expect(result.byCurrency[0]).toMatchObject({
      currency: 'CNY',
      contractCount: 1,
      estimatedRevenueAmount: '2000.00',
      estimatedOtherCostAmount: '300.00',
      estimatedDirectCostAmount: '300.00',
      cash: expect.objectContaining({
        peakCashOccupationAmount: '300.00',
        peakDate: '2026-08-03',
        totalPurchaseOutflowAmount: '300.00',
        totalSaleInflowAmount: '2000.00',
      }),
    })
    expect(result.byCustomer[0]).toMatchObject({
      customerGroupId: 'cg-solo',
      customerGroupName: '独立客户集团',
      dealCount: 0,
      contractCount: 1,
      estimatedOtherCostAmount: '300.00',
      peakCashOccupationAmount: '300.00',
    })
    expect(result.byTradeType[0]).toMatchObject({
      tradeType: '未分类',
      isUnclassified: true,
      dealCount: 0,
      contractCount: 1,
      estimatedOtherCostAmount: '300.00',
    })
    expect(result.byMonth[0]).toMatchObject({
      month: '2026-08',
      contractCount: 1,
      purchaseOutflowAmount: '300.00',
      saleInflowAmount: '2000.00',
    })
  })
})
