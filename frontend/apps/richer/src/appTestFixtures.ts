import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect, vi } from 'vitest'

export async function confirmGuidedDelete(label: string) {
  const resolution = await screen.findByRole('dialog', { name: '删除前处理' })
  const remove = within(resolution).getByRole('button', { name: `删除当前${label}` })
  await waitFor(() => expect(remove).toBeEnabled())
  fireEvent.click(remove)
  const confirmation = await screen.findByRole('dialog', { name: `确认删除${label}` })
  expect(within(confirmation).getByText(/删除后不可恢复/)).toBeInTheDocument()
  const confirmButton = within(confirmation).getByRole('button', { name: '确认永久删除' })
  fireEvent.pointerDown(confirmButton, { button: 0, pointerId: 1 })
  await new Promise((resolve) => setTimeout(resolve, 950))
}

export const API = '/trada/richer/api'

export function json(body: unknown, status = 200) { return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) }

export function selectContractBusiness() {
  const selector = screen.queryByRole('combobox', { name: '选择所属业务项目' })
  if (!selector) return
  fireEvent.click(selector)
  fireEvent.click(screen.getByRole('option', { name: /广州往来集团/ }))
}
export function navButton(name: '合同录入' | '合同录入与草稿' | '资金与利润' | '经营透视' | '应收应付' | '收付款提醒' | '业务项目' | '合同归组' | '客户业务' | '业务总览' | '合同管理' | '合同台账' | '履约核算' | '基础档案' | '业务地图' | '全局台账') {
  const mapped = name === '合同录入与草稿' ? '合同录入'
    : name === '资金与利润' ? '经营透视'
      : name === '收付款提醒' ? '应收应付'
        : (name === '业务项目' || name === '业务地图' || name === '业务总览' || name === '合同归组' || name === '客户业务') ? '客户业务'
          : (name === '全局台账' || name === '合同台账') ? '合同管理'
            : name
  return within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: mapped })
}
export function openBusinessLedger() {
  fireEvent.click(navButton('业务项目'))
}
export function openContractEntry() {
  fireEvent.click(navButton('业务项目'))
  const addBtn = screen.queryByRole('button', { name: '+合同' })
  if (addBtn) {
    fireEvent.click(addBtn)
    return
  }
  const projectBtn = screen.queryByRole('button', { name: /华南现货|TD-001/ })
  if (projectBtn) fireEvent.click(projectBtn)
  const contractsTab = screen.queryByRole('tab', { name: /采销合同/ })
  if (contractsTab && contractsTab.getAttribute('aria-selected') !== 'true') fireEvent.click(contractsTab)
  fireEvent.click(screen.getByRole('button', { name: /新增合同|登记采购合同/ }))
}
export function openBusinessContractActions(contractNumber = 'PO-001') {
  fireEvent.click(screen.getByRole('button', { name: `打开合同 ${contractNumber} 操作` }))
  return screen.getByRole('menu', { name: `合同 ${contractNumber} 操作` })
}
export function openOrderEntry() {
  fireEvent.click(navButton('业务项目'))
  const projectBtn = screen.queryByRole('button', { name: /华南现货|TD-001/ })
  if (projectBtn) fireEvent.click(projectBtn)
  fireEvent.click(screen.getByRole('tab', { name: /费用与附件/ }))
}
export function openGlobalLedger(tab: '合同' | '订单' | '对账' = '合同') {
  if (tab === '订单') {
    fireEvent.click(navButton('履约核算'))
    return
  }
  fireEvent.click(navButton('合同管理'))
}
export function getBusinessAnalysisRow(code = 'TD-001') {
  const table = screen.getByRole('table', { name: '合同归组列表' })
  return within(table).getByRole('row', { name: new RegExp(code) })
}
export function openContractActions(contractNumber = 'PO-001') {
  const table = screen.queryByRole('table', { name: '合同管理' }) ?? screen.getByRole('table', { name: '当前项目合同' })
  fireEvent.click(within(table).getByRole('row', { name: `打开合同 ${contractNumber} 操作` }))
  return screen.getByRole('menu', { name: `合同 ${contractNumber} 操作` })
}
export function uploadContractForRecognition(fileName = 'recognition-source.pdf') {
  const source = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], fileName, { type: 'application/pdf' })
  fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [source] } })
}
export function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  window.dispatchEvent(new Event('resize'))
}

export function createRicherFixtures() {
const actor = { authUserId: 'u-1', username: 'lin', displayName: '林可', role: 'admin' as const, isPlatformAdmin: false }
const deal = { id: 'd-1', code: 'TD-001', tradeType: '内贸', customerGroupId: 'cg-1', customerGroupName: '广州往来集团', customerPartyId: null, customerName: null, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货', productId: 'prod-1', productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', committedQuantity: '100.000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', currency: 'CNY' as const, status: 'active' as const, currentTermsVersion: 1, terms: [{ version: 1, taxBasis: 'tax_inclusive' as const, purchasePartyId: 'p-s', salePartyId: 'p-c', purchaseUnitPrice: '100', saleUnitPrice: '130', purchaseTaxRate: '9', saleTaxRate: '13', purchasePriceBasis: 'delivered' as const, salePriceBasis: 'delivered' as const, purchasePaymentDays: 0, salePaymentDays: 0, directCosts: [], createdAt: '2026-08-01T00:00:00Z' }], createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-01T00:00:00Z' }
const execution = { id: 'e-1', dealId: 'd-1', termsVersion: null, purchaseContractId: 'lc-1', saleContractId: 'lc-sale', purchaseContractRevisionId: 'lcr-1', saleContractRevisionId: 'lcr-sale', executionDate: '2026-08-02', quantity: '10.000', reference: 'EX-001', status: 'posted' as const, createdByAuthUserId: 'u-1', createdAt: '2026-08-02T00:00:00Z', profitSnapshot: { id: 'ps-1', executionId: 'e-1', dealId: 'd-1', termsVersion: null, revision: 1, policyVersion: 'richer-contribution-v1', taxBasis: 'tax_inclusive' as const, quantity: '10.000', revenueAmount: '1300.00', purchaseCostAmount: '1000.00', freightCostAmount: '0.00', allocatedDirectCostAmount: '0.00', contributionMarginAmount: '300.00', contributionMarginRate: '23.08', inputHash: 'hash', createdAt: '2026-08-02T00:00:00Z' } }
const contractCommercial = { ownEntityId: 'oe-1', partyId: 'p-s', customerTitleId: null, currency: 'CNY' as const, quantity: '100.000', quantityUnit: '吨', pricingMode: 'unit_price' as const, unitPrice: '100.000000', totalAmount: null, taxBasis: 'tax_inclusive' as const, taxRate: '9.00', priceBasis: 'delivered' as const, paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', directCosts: [] }
const legalContract = { id: 'lc-1', dealId: 'd-1', productIds: ['prod-1'], direction: 'purchase' as const, contractStructure: 'complete' as const, ...contractCommercial, contractNumber: 'PO-001', signedDate: '2026-08-01', effectiveDate: '2026-08-02', expiryDate: '2027-08-01', status: 'draft' as const, entryStatus: 'draft' as const, dateStatus: 'active' as const, executionStatus: 'no_basis' as const, scheduledLegalEvent: null, legalEvents: [], executionBases: [], amountItems: [], currentRevision: 1, revisions: [{ id: 'lcr-1', contractId: 'lc-1', productIds: ['prod-1'], revisionNumber: 1, amendmentType: 'initial' as const, changeReason: '初始版本', contractNumber: 'PO-001', ...contractCommercial, signedDate: '2026-08-01', effectiveDate: '2026-08-02', expiryDate: '2027-08-01', status: 'draft' as const, createdByAuthUserId: 'u-1', createdAt: '2026-08-01T00:00:00Z' }], createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-01T00:00:00Z' }
const saleContract = { ...legalContract, id: 'lc-sale', direction: 'sale' as const, partyId: 'p-c', customerTitleId: null, contractNumber: 'SO-001', revisions: [{ ...legalContract.revisions[0], id: 'lcr-sale', contractId: 'lc-sale', partyId: 'p-c', customerTitleId: null, contractNumber: 'SO-001' }] }
const purchaseBasis = { id: 'basis-purchase', contractId: legalContract.id, basisNumber: 'PO-Q-001', sourceType: 'quotation' as const, sourceDocumentId: 'doc-purchase-quote', contractRevisionId: 'lcr-1', purpose: 'independent' as const, targetBasisId: null, entryStatus: 'completed' as const, quantity: '100.000', quantityUnit: '吨', validFrom: '2026-08-01', validTo: '2026-08-31', consumedQuantity: '10.000', remainingQuantity: '90.000', priceIntervals: [{ id: 'price-purchase', basisId: 'basis-purchase', originDraftBasisId: null, contractRevisionId: 'lcr-1', sourceDocumentId: 'doc-purchase-quote', startDate: '2026-08-01', endDate: '2026-08-31', currency: 'CNY' as const, pricingMode: 'unit_price' as const, unitPrice: '100.000000', totalAmount: null, taxBasis: 'tax_inclusive' as const, taxRate: '9.00', priceBasis: 'delivered' as const, paymentDays: 30, directCosts: [], entryStatus: 'completed' as const, changeReason: '初始报价', createdByAuthUserId: actor.authUserId, createdAt: '2026-08-01T00:00:00Z' }], createdByAuthUserId: actor.authUserId, createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-01T00:00:00Z' }
const saleBasis = { ...purchaseBasis, id: 'basis-sale', contractId: saleContract.id, basisNumber: 'SO-Q-001', sourceDocumentId: 'doc-sale-quote', contractRevisionId: 'lcr-sale', priceIntervals: [{ ...purchaseBasis.priceIntervals[0], id: 'price-sale', basisId: 'basis-sale', contractRevisionId: 'lcr-sale', sourceDocumentId: 'doc-sale-quote', unitPrice: '130.000000' }] }
const effectivePurchaseContract = { ...legalContract, status: 'effective' as const, entryStatus: 'completed' as const, executionStatus: 'executable' as const, executionBases: [purchaseBasis] }
const effectiveSaleContract = { ...saleContract, status: 'effective' as const, entryStatus: 'completed' as const, executionStatus: 'executable' as const, executionBases: [saleBasis] }
const executableClosureStatus = {
  directions: {
    purchase: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
    sale: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
  },
  relationship: 'linked_currently_executable' as const,
  confirmedLinkCount: 1,
  executableLinkCount: 1,
  reasonCodes: [],
}
const reportingSummary = {
  scope: 'global' as const,
  currency: 'CNY' as const,
  estimatedRevenueAmount: '1300.00',
  estimatedPurchaseCostAmount: '1000.00',
  estimatedFreightCostAmount: '0.00',
  estimatedDirectCostAmount: '0.00',
  estimatedContributionMarginAmount: '300.00',
  estimatedContributionMarginRate: '23.08',
  estimatedNetReceivablePosition: '1300.00',
  contractAmountSummary: { count: 0, currency: 'CNY' as const, receivableAdjustmentAmount: '0.00', payableAdjustmentAmount: '0.00', contributionMarginImpactAmount: '0.00', items: [] },
  executionCount: 1,
  generatedAt: '2026-08-02T00:00:00Z',
  portfolio: [{ dealId: 'd-1', code: 'TD-001', customerGroupId: 'cg-1', customerGroupName: '广州往来集团', customerPartyId: null, customerName: null, productId: 'prod-1', productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', currency: 'CNY' as const, quantityUnit: '吨', quantity: '10.000', revenueAmount: '1300.00', purchaseCostAmount: '1000.00', freightCostAmount: '0.00', directCostAmount: '0.00', contributionMarginAmount: '300.00', marginRate: '23.08', unitMargin: '30.00', health: 'healthy' as const, cashOccupation: { currency: 'CNY' as const, peakAmount: '1000.00', peakDate: '2026-08-02', coverage: 'partial' as const, warnings: ['当前阶段尚无结构化特殊单现金事件'] } }],
  fullCyclePortfolio: [{ dealId: 'd-1', code: 'TD-001', customerGroupId: 'cg-1', customerGroupName: '广州往来集团', productId: 'prod-1', productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', currency: 'CNY' as const, quantityUnit: '吨', purchaseQuantity: '100.000', saleQuantity: '100.000', revenueAmount: '13000.00', purchaseCostAmount: '10000.00', directCostAmount: '200.00', contributionMarginAmount: '2800.00', marginRate: '21.54', health: 'healthy' as const, coverage: 'partial' as const, notes: ['均为到货价，不产生运费'], warnings: ['缺少预计执行日期或分批计划，暂无法测算全周期最大资金占用'], cashOccupation: { currency: 'CNY' as const, peakAmount: null, peakDate: null, coverage: 'execution_plan_required' as const, warnings: ['缺少预计执行日期或分批计划，暂无法测算全周期最大资金占用'] } }],
  contractAnalysis: {
    availableMonths: ['2026-08'],
    availableTradeTypes: ['内贸'],
    totalContractCount: 2,
    effectiveContractCount: 2,
    draftContractCount: 0,
    frameworkContractCount: 0,
    gapContractCount: 0,
    byCurrency: [{
      currency: 'CNY' as const,
      contractCount: 2,
      purchaseContractCount: 1,
      saleContractCount: 1,
      effectiveContractCount: 2,
      draftContractCount: 0,
      frameworkContractCount: 0,
      gapContractCount: 0,
      estimatedRevenueAmount: '13000.00',
      estimatedPurchaseCostAmount: '10000.00',
      estimatedDirectCostAmount: '200.00',
      estimatedContributionMarginAmount: '2800.00',
      estimatedContributionMarginRate: '21.54',
      cash: {
        currency: 'CNY' as const,
        peakCashOccupationAmount: '10000.00',
        peakDate: '2026-08-01',
        totalPurchaseOutflowAmount: '10000.00',
        totalSaleInflowAmount: '13000.00',
        netCashFlowAmount: '3000.00',
        observationStartDate: '2026-08-01',
        observationEndDate: '2026-08-31',
        timeline: [{ date: '2026-08-01', netFlowAmount: '-10000.00', cumulativePosition: '-10000.00' }, { date: '2026-08-31', netFlowAmount: '13000.00', cumulativePosition: '3000.00' }],
        events: [
          { contractId: 'lc-1', contractNumber: 'PO-001', dealId: 'd-1', dealCode: 'TD-001', customerGroupId: 'cg-1', customerGroupName: '广州往来集团', direction: 'outflow' as const, date: '2026-08-01', amount: '10000.00', currency: 'CNY' as const, status: 'effective' as const },
          { contractId: 'lc-2', contractNumber: 'SO-001', dealId: 'd-1', dealCode: 'TD-001', customerGroupId: 'cg-1', customerGroupName: '广州往来集团', direction: 'inflow' as const, date: '2026-08-31', amount: '13000.00', currency: 'CNY' as const, status: 'effective' as const },
        ],
        includedContractCount: 2,
        excludedContractCount: 0,
        coverage: 'complete' as const,
        warnings: [],
      },
      warnings: [],
    }],
    byDeal: [{
      dealId: 'd-1', code: 'TD-001', tradeType: '内贸', category: '铜精矿', productId: 'prod-1', productName: '标准铜精矿',
      customerGroupId: 'cg-1', customerGroupName: '广州往来集团', ownerAuthUserId: 'u-1', currency: 'CNY' as const,
      quantityUnit: '吨', purchaseContractCount: 1, saleContractCount: 1, purchaseQuantity: '100.000', saleQuantity: '100.000',
      revenueAmount: '13000.00', purchaseCostAmount: '10000.00', directCostAmount: '200.00', otherCostAmount: '0.00', contributionMarginAmount: '2800.00',
      marginRate: '21.54', health: 'healthy' as const, peakCashOccupationAmount: '10000.00', peakDate: '2026-08-01',
      cashCoverage: 'complete' as const, coverage: 'complete' as const, notes: ['均为到货价，不产生运费'], warnings: [],
    }],
    byTradeType: [{
      tradeType: '内贸', currency: 'CNY' as const, dealCount: 1, contractCount: 2,
      purchaseContractCount: 1, saleContractCount: 1, frameworkContractCount: 0, gapContractCount: 0,
      estimatedRevenueAmount: '13000.00', estimatedPurchaseCostAmount: '10000.00', estimatedDirectCostAmount: '200.00',
      estimatedOtherCostAmount: '0.00', estimatedContributionMarginAmount: '2800.00', estimatedContributionMarginRate: '21.54',
      health: 'healthy' as const, totalPurchaseOutflowAmount: '10000.00', totalSaleInflowAmount: '13000.00',
      peakCashOccupationAmount: '10000.00', peakDate: '2026-08-01', cashCoverage: 'complete' as const, warnings: [],
    }],
    byCustomer: [{
      customerGroupId: 'cg-1', customerGroupName: '广州往来集团', currency: 'CNY' as const, dealCount: 1, contractCount: 2,
      purchaseContractCount: 1, saleContractCount: 1, frameworkContractCount: 0, gapContractCount: 0,
      estimatedRevenueAmount: '13000.00', estimatedPurchaseCostAmount: '10000.00', estimatedDirectCostAmount: '200.00',
      estimatedContributionMarginAmount: '2800.00', estimatedContributionMarginRate: '21.54', health: 'healthy' as const,
      totalPurchaseOutflowAmount: '10000.00', totalSaleInflowAmount: '13000.00', peakCashOccupationAmount: '10000.00', peakDate: '2026-08-01',
      cashCoverage: 'complete' as const, warnings: [],
    }],
    byMonth: [{
      month: '2026-08', currency: 'CNY' as const, contractCount: 2, purchaseOutflowAmount: '10000.00', saleInflowAmount: '13000.00',
      netCashFlowAmount: '3000.00', monthPeakCashOccupationAmount: '10000.00', monthPeakDate: '2026-08-01',
      estimatedRevenueAmount: '13000.00', estimatedPurchaseCostAmount: '10000.00', estimatedDirectCostAmount: '200.00',
      estimatedContributionMarginAmount: '2800.00', warnings: [],
    }],
    contracts: [
      {
        contractId: 'lc-1', dealId: 'd-1', dealCode: 'TD-001', contractNumber: 'PO-001', direction: 'purchase' as const, contractStructure: 'complete' as const,
        status: 'effective' as const, entryStatus: 'completed' as const, customerGroupId: 'cg-1', customerGroupName: '广州往来集团', partyId: 'p-s',
        productIds: ['prod-1'], productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', currency: 'CNY' as const,
        quantity: '100.000', quantityUnit: '吨', pricingMode: 'unit_price' as const, unitPrice: '100.00', totalAmount: null,
        taxBasis: 'tax_inclusive' as const, taxRate: '13.00', priceBasis: 'delivered' as const, paymentDays: 0,
        executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', effectiveDate: '2026-08-01', expiryDate: '2026-08-31', signedDate: '2026-07-25',
        contractAmount: '10000.00', cashAmount: '10000.00', taxExclusiveAmount: '8849.56', cashBaseDate: '2026-08-01', cashBaseDateSource: 'execution_start' as const,
        expectedCashDate: '2026-08-01', cashTimingReady: true, gaps: [],
      },
      {
        contractId: 'lc-2', dealId: 'd-1', dealCode: 'TD-001', contractNumber: 'SO-001', direction: 'sale' as const, contractStructure: 'complete' as const,
        status: 'effective' as const, entryStatus: 'completed' as const, customerGroupId: 'cg-1', customerGroupName: '广州往来集团', partyId: 'p-c',
        productIds: ['prod-1'], productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', currency: 'CNY' as const,
        quantity: '100.000', quantityUnit: '吨', pricingMode: 'unit_price' as const, unitPrice: '130.00', totalAmount: null,
        taxBasis: 'tax_inclusive' as const, taxRate: '13.00', priceBasis: 'delivered' as const, paymentDays: 30,
        executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', effectiveDate: '2026-08-01', expiryDate: '2026-08-31', signedDate: '2026-07-25',
        contractAmount: '13000.00', cashAmount: '13000.00', taxExclusiveAmount: '11504.42', cashBaseDate: '2026-08-01', cashBaseDateSource: 'execution_start' as const,
        expectedCashDate: '2026-08-31', cashTimingReady: true, gaps: [],
      },
    ],
    unscheduledContracts: [],
  },
  marginTrend: [{ date: '2026-08-01', currency: 'CNY' as const, quantityUnit: '吨', quantity: '5.000', contributionMarginAmount: '160.00', unitMargin: '32.00' }, { date: '2026-08-02', currency: 'CNY' as const, quantityUnit: '吨', quantity: '5.000', contributionMarginAmount: '140.00', unitMargin: '28.00' }],
  estimatedPeakCashOccupation: { currency: 'CNY' as const, timezone: 'Asia/Shanghai' as const, dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting' as const, coverage: 'partial' as const, observationStartDate: '2026-08-02', observationEndDate: '2026-09-01', peakAmount: '1000.00', peakDate: '2026-08-02', timeline: [{ date: '2026-08-02', netFlowAmount: '-1000.00', cumulativePosition: '-1000.00' }, { date: '2026-09-01', netFlowAmount: '1300.00', cumulativePosition: '300.00' }], peakComponents: [{ executionId: 'e-1', dealId: 'd-1', component: 'purchase_cost' as const, date: '2026-08-02', amount: '1000.00', direction: 'outflow' as const, status: 'estimated' as const }], includedComponents: ['purchase_cost' as const, 'sales_receipt' as const], excludedComponents: [{ component: 'freight' as const, amount: '0.00', reason: '运费未记录预计支付日期' }], warnings: ['运费未记录预计支付日期，未进入现金峰值计算。'] },
}
const qwenModelOptions = [
  { id: 'qwen3.8-max', label: 'Qwen 3.8 Max（旗舰，推荐）', family: 'Qwen 3.8' },
  { id: 'qwen3.7-flash', label: 'Qwen 3.7 Flash（低成本）', family: 'Qwen 3.7' },
  { id: 'qwen3-vl-flash', label: 'Qwen3-VL Flash', family: 'Qwen3-VL' },
  { id: 'qwen2.5-vl-32b-instruct', label: 'Qwen2.5-VL 32B Instruct', family: 'Qwen2.5-VL' },
]
const apiSettingsResponse = { apiSettings: { provider: 'qwen', configured: false, enabled: false, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-max', timeoutMs: 45000, source: 'none', updatedAt: null, models: qwenModelOptions } }
const responses: Record<string, unknown> = {
  [`${API}/folio-intake`]: { records: [] },
  [`${API}/bootstrap`]: { actor, capabilities: { manageMasterData: true, createCustomers: true, createParties: true, createProducts: true, createDeals: true, createBusinessPortfolios: true, manageBusinessPortfolios: true, assignDealOwners: true, recordExecutions: true, recordFreight: true, manageContracts: true, manageApiSettings: true, contractVisionInput: true, recognizeContracts: true, recognizeContractFiles: true, uploadDocuments: true, settle: true, rebuildReporting: true, viewAudit: true, globalReporting: true }, businessPortfoliosSupported: true, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }], contractRecognition: { provider: 'qwen', model: 'qwen3.8-max' }, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true },
  [`${API}/profiles`]: { profiles: [{ authUserId: 'u-sales', displayName: '销售甲', role: 'sales' }] },
  [`${API}/customer-groups`]: { customerGroups: [{ id: 'cg-1', name: '广州往来集团', status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/parties`]: { parties: [{ id: 'p-s', name: '上海供应商', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['supplier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }, { id: 'p-c', name: '广州客户华南分公司', taxId: '91440100TITLE', customerGroupId: 'cg-1', customerGroupName: '广州往来集团', roles: ['customer'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }, { id: 'p-t', name: '物流商', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['carrier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/categories`]: { categories: [{ id: 'cat-1', name: '铜精矿', status: 'active' }] },
  [`${API}/own-entities`]: { ownEntities: [{ id: 'oe-1', name: '上海自有贸易有限公司', shortName: '上海自营', taxId: '91310000TEST', status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/products`]: { products: [{ id: 'prod-1', code: 'CU-001', name: '标准铜精矿', categoryId: 'cat-1', specification: 'Cu 25%', status: 'active', createdAt: '', updatedAt: '' }, { id: 'prod-2', code: 'CU-002', name: '高品位铜精矿', categoryId: 'cat-1', specification: 'Cu 30%', status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/customer-titles`]: { customerTitles: [] },
  [`${API}/trade-deals`]: { tradeDeals: [deal] }, [`${API}/legal-contracts`]: { legalContracts: [legalContract] }, [`${API}/contract-links`]: { contractLinks: [] }, [`${API}/other-costs`]: { otherCosts: [] }, [`${API}/executions`]: { executions: [execution] }, [`${API}/freight-orders`]: { freightOrders: [] }, [`${API}/settlement-periods`]: { settlementPeriods: [] }, [`${API}/documents`]: { documents: [] },
  [`${API}/reporting/summary`]: { summary: reportingSummary },
  [`${API}/fulfillment/overview`]: {
    overview: {
      summary: {
        totalFeedCount: 0,
        pendingPickupCount: 0,
        syncedCount: 0,
        readyToSyncCount: 0,
        pendingQuoteCount: 0,
        unallocatedVehicleCount: 0,
        unresolvedVarianceCount: 0,
        inTransitCount: 0,
        actualReceivedCount: 0,
      },
      items: [],
      vehicleGroups: [],
      pendingQuoteItems: [],
      varianceCandidates: [],
    },
  },
  [`${API}/audit`]: { auditEvents: [{ id: 'a-1', action: 'execution.posted', actorAuthUserId: 'u-1', targetType: 'execution', targetId: 'e-1', reason: 'Richer business operation', createdAt: '2026-08-02T00:00:00Z' }] },
  [`${API}/ar-ap/overview`]: { asOfDate: '2026-12-04', pendingSubmissionCount: 0, summaryByCurrency: [], reminderItems: [], pendingValuationItems: [] },
  [`${API}/ar-ap/billable-sources`]: { sources: [] },
  [`${API}/ar-ap/statements`]: { statements: [] },
  [`${API}/ar-ap/invoices`]: { invoices: [] },
  [`${API}/ar-ap/payments`]: { payments: [] },
  [`${API}/ar-ap/payments?includeOpening=true`]: { payments: [] },
  [`${API}/ar-ap/invoice-submissions`]: { submissions: [] },
  [`${API}/ar-ap/opening-imports`]: { batches: [] },
}
function mockApi(overrides: Record<string, unknown> = {}, postStatus = 201, logoutStatus = 200) {
  let draftVersion = 1
  let attachmentVersion = 0
  let draft: {
    id: string; formKind: string; dealId: string | null; targetId: string | null; schemaVersion: number; version: number
    baseVersion: string | null; status: string; fields: Record<string, unknown>; attachments: Array<Record<string, unknown>>
    completedResourceType: string | null; completedResourceId: string | null; createdAt: string; updatedAt: string
  } = {
    id: 'draft-1', formKind: 'legal_contract', dealId: null, targetId: null, schemaVersion: 1, version: draftVersion,
    baseVersion: null, status: 'editing', fields: {}, attachments: [] as Array<Record<string, unknown>>,
    completedResourceType: null, completedResourceId: null, createdAt: '2026-08-02T00:00:00Z', updatedAt: '2026-08-02T00:00:00Z',
  }
  const inputDraftResponse = (url: string, init?: RequestInit) => {
    if (!url.startsWith(`${API}/input-drafts`)) return undefined
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
    if (method === 'GET' && (url === `${API}/input-drafts` || url.startsWith(`${API}/input-drafts?`))) return { drafts: [] }
    if (method === 'GET') return { draft }
    if (method === 'POST' && url === `${API}/input-drafts`) {
      draft = { ...draft, formKind: String(body.formKind ?? 'legal_contract'), dealId: body.dealId as string | null ?? null, targetId: body.targetId as string | null ?? null, baseVersion: body.baseVersion as string | null ?? null, fields: body.fields as Record<string, unknown> ?? {} }
      return { draft, replayed: false }
    }
    if (method === 'PATCH') {
      draftVersion += 1
      draft = { ...draft, version: draftVersion, dealId: body.dealId as string | null ?? null, targetId: body.targetId as string | null ?? null, baseVersion: body.baseVersion as string | null ?? null, fields: body.fields as Record<string, unknown> ?? {} }
      return { draft, replayed: false }
    }
    if (method === 'POST' && /\/attachments$/.test(url)) {
      attachmentVersion += 1; draftVersion += 1
      const attachment = { id: `attachment-${attachmentVersion}`, rootAttachmentId: `attachment-${attachmentVersion}`, generation: 1, role: body.role ?? 'main_contract', fileName: body.fileName ?? 'upload.pdf', mimeType: body.mimeType ?? 'application/pdf', byteSize: 4, isCurrent: true, createdAt: '2026-08-02T00:00:00Z' }
      draft = { ...draft, version: draftVersion, attachments: [...draft.attachments, attachment] }
      return { draft, attachment, replayed: false }
    }
    if (method === 'POST' && /\/submit$/.test(url)) {
      draftVersion += 1; draft = { ...draft, version: draftVersion, status: 'completed', completedResourceType: 'legal_contract', completedResourceId: 'lc-created' }
      return { draft, replayed: false, result: { resourceType: 'legal_contract', resourceId: 'lc-created' } }
    }
    if (method === 'POST' && /\/archive$/.test(url)) { draft = { ...draft, status: 'archived' }; return { draft, replayed: false } }
    if (method === 'DELETE') { draftVersion += 1; draft = { ...draft, version: draftVersion, attachments: draft.attachments.filter((attachment) => attachment.id !== url.split('/').at(-1)) }; return { draft, replayed: false } }
    return { draft, replayed: false }
  }
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const baseUrl = url.split('?')[0] ?? url; const method = init?.method ?? 'GET'; const methodConfigured = overrides[`${method} ${url}`] ?? overrides[`${method} ${baseUrl}`]
    const recognitionConfigured = url.includes('/contract-recognitions') ? Object.entries(overrides).find(([key]) => key.includes('/contract-recognitions'))?.[1] : undefined
    const mergedOverrides = { ...responses, ...overrides }
    const configured = methodConfigured ?? recognitionConfigured ?? mergedOverrides[url] ?? mergedOverrides[baseUrl]
    if (method === 'GET' && url.includes('/legal-contracts/by-sha256/')) return json(configured ?? { duplicate: { legalContract: null, folioContractId: null, folioCode: null, title: null } })
    if (method === 'GET' && url.includes('/folio-contracts')) return json(configured ?? { contracts: [] })
    if (method === 'GET' && url.includes('/customer-business/')) {
      const merged = { ...responses, ...overrides }
      const dealsList = ((merged[`${API}/trade-deals`] as { tradeDeals?: Array<typeof deal> } | undefined)?.tradeDeals ?? [deal])
      const contractsList = ((merged[`${API}/legal-contracts`] as { legalContracts?: Array<Omit<typeof legalContract, 'direction'> & { direction: string }> } | undefined)?.legalContracts ?? [legalContract])
      if (url.includes('/customer-business/customers')) {
        return json(configured ?? {
          customers: [
            {
              key: 'group:cg-1',
              kind: 'group',
              recordId: 'cg-1',
              code: 'FG-000001',
              name: '广州往来集团',
              dealCount: dealsList.length,
              saleContractCount: contractsList.filter((c) => c.direction === 'sale').length,
              purchaseContractCount: contractsList.filter((c) => c.direction === 'purchase').length,
              saleTotalTon: 100,
              saleMissingTonCount: 0,
              saleAmountsByCurrency: [{ currency: 'CNY', amount: '13000.00' }],
              saleAmountMissingCount: 0,
            },
          ],
          specialBuckets: {
            stockpilePurchase: { key: '__stockpile_purchase__', label: '备货与公共采购', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 },
            pendingAttribution: { key: '__pending_attribution__', label: '待确认归属', dealCount: 0, contractCount: 0, saleContractCount: 0, purchaseContractCount: 0 },
          },
          allSummary: {
            totalCustomerCount: 1,
            totalDealCount: dealsList.length,
            totalContractCount: contractsList.length,
            saleContractCount: contractsList.filter((c) => c.direction === 'sale').length,
            purchaseContractCount: contractsList.filter((c) => c.direction === 'purchase').length,
          },
          hostCapabilities: { canAccessPacta: true },
        })
      }
      if (url.includes('/customer-business/workspace')) {
        const subBusinesses = dealsList.map((d, idx) => ({
          id: d.id,
          code: d.code,
          name: (d as { name?: string }).name || d.businessPortfolioName || d.code,
          tradeType: d.tradeType ?? '内贸',
          customerGroupId: d.customerGroupId ?? 'cg-1',
          customerGroupName: d.customerGroupName ?? '广州往来集团',
          ownerAuthUserId: d.ownerAuthUserId,
          ownerDisplayName: '林可',
          status: d.status,
          isVirtual: false,
          isWritableTarget: d.status === 'active',
          isSlicedAcrossCustomers: false,
          saleContractCount: contractsList.filter((c) => c.dealId === d.id && c.direction === 'sale').length,
          purchaseContractCount: contractsList.filter((c) => c.dealId === d.id && c.direction === 'purchase').length,
          orderCount: idx === 0 ? 1 : 0,
          costCount: 0,
          dealOnlyCostCount: 0,
          saleTon: idx === 0 ? 100 : 0,
          saleTonCoveredCount: idx === 0 ? 1 : 0,
          saleTonMissingCount: 0,
          saleTonSharePercent: idx === 0 ? 100 : 0,
          saleAmountsByCurrency: idx === 0 ? [{ currency: 'CNY', amount: '13000.00', sharePercent: 100 }] : [],
          saleAmountMissingCount: 0,
          canDelete: false,
        }))
        const toRow = (c: Omit<typeof legalContract, 'direction'> & { direction: string }) => ({
          folioContractId: (c as { folioContractId?: string | null }).folioContractId ?? c.id,
          legalContractId: c.id,
          code: (c as { folioCode?: string | null }).folioCode ?? c.contractNumber,
          title: (c as { title?: string | null }).title ?? c.contractNumber,
          contractNumber: c.contractNumber,
          contractKind: c.direction,
          documentNature: 'formal',
          addendumMode: null,
          parentContractId: null,
          status: 'active',
          customerKey: 'group:cg-1',
          customerGroupId: 'cg-1',
          customerGroupName: '广州往来集团',
          dealId: c.dealId,
          dealCode: dealsList.find((d) => d.id === c.dealId)?.code ?? null,
          dealName: dealsList.find((d) => d.id === c.dealId) ? ((dealsList.find((d) => d.id === c.dealId) as { name?: string }).name || dealsList.find((d) => d.id === c.dealId)!.businessPortfolioName) : null,
          subBusinessId: c.dealId ?? '__ungrouped__',
          ownEntityIds: c.ownEntityId ? [c.ownEntityId] : [],
          ownEntityNames: ['上海自营'],
          counterpartyEntityIds: c.partyId ? [c.partyId] : [],
          counterpartyEntityNames: [c.direction === 'sale' ? '广州客户华南分公司' : '上海供应商'],
          productIds: ['prod-1'],
          productNames: ['标准铜精矿'],
          currency: c.currency,
          totalTaxInclusiveAmount: '13000.00',
          amountMissingReason: null,
          agreedQuantity: 100,
          agreedUnit: '吨',
          agreedTon: 100,
          tonMissingReason: null,
          isFrameworkUnlimited: false,
          isExcludedFromDenominator: c.direction !== 'sale',
          denominatorExclusionReason: null,
          pendingPickupBoxQty: 0,
          inTransitBoxQty: 0,
          receivedBoxQty: 0,
          pendingPickupTon: 0,
          inTransitTon: 0,
          receivedTon: 10,
          orderCount: 1,
          costCount: 0,
          financeStatus: null,
          linkedSaleContracts: [],
          isSharedAcrossCustomers: false,
          signedDate: c.signedDate,
          effectiveDate: c.effectiveDate,
          expiryDate: c.expiryDate,
          createdAt: c.createdAt,
          version: 1,
        })
        return json(configured ?? {
          customer: { key: 'group:cg-1', kind: 'group', recordId: 'cg-1', code: 'FG-000001', name: '广州往来集团', entityNames: ['广州客户华南分公司'] },
          statusFilter: 'active',
          subBusinesses,
          shareSummary: {
            tonnage: {
              totalTon: 100,
              coveredCount: 1,
              missingCount: 0,
              segments: subBusinesses.length ? [{ subBusinessId: subBusinesses[0]!.id, name: subBusinesses[0]!.name, valueTon: 100, sharePercent: 100, isVirtual: false }] : [],
            },
            currencies: [{
              currency: 'CNY',
              totalAmount: '13000.00',
              coveredCount: 1,
              segments: subBusinesses.length ? [{ subBusinessId: subBusinesses[0]!.id, name: subBusinesses[0]!.name, amount: '13000.00', sharePercent: 100, isVirtual: false }] : [],
            }],
            amountMissingCount: 0,
          },
          salesContracts: contractsList.filter((c) => c.direction === 'sale').map(toRow),
          purchaseContracts: contractsList.filter((c) => c.direction === 'purchase').map(toRow),
          productOptions: [{ id: 'prod-1', name: '标准铜精矿' }],
        })
      }
      if (url.includes('/customer-business/orders')) {
        return json(configured ?? {
          scopeKind: 'deal',
          scopeId: deal.id,
          scopeLabel: '华南现货',
          customerName: '广州往来集团',
          parentDeal: null,
          orders: [],
          summary: { totalOrderCount: 0, totalOrderedTon: null, totalReceivedTon: null, contractAmountsByCurrency: [], missingAmountCount: 0 },
        })
      }
      if (url.includes('/customer-business/lineage-options')) {
        return json(configured ?? {
          customers: [
            {
              key: 'group:cg-1',
              kind: 'group',
              code: 'FG-GZ',
              name: '广州往来集团',
              dealCount: 1,
              saleContractCount: 1,
              purchaseContractCount: 1,
            },
          ],
          deals: [
            {
              id: deal.id,
              code: deal.code,
              name: '华南现货',
              customerKey: 'group:cg-1',
              customerName: '广州往来集团',
              saleContractCount: 1,
              purchaseContractCount: 1,
              orderCount: 1,
            },
          ],
          contracts: [],
          batches: [],
          defaultAnchor: {
            anchorKind: 'deal',
            anchorId: deal.id,
            label: '华南现货',
            customerKey: 'group:cg-1',
          },
        })
      }
      if (url.includes('/customer-business/lineage')) {
        return json(configured ?? {
          anchor: {
            anchorKind: 'deal',
            anchorId: deal.id,
            folioContractId: null,
            contractKind: null,
            dealId: deal.id,
            code: deal.code,
            title: '华南现货',
            customerKey: 'group:cg-1',
            customerName: '广州往来集团',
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
            nodeId: 'customer:group:cg-1',
            customerKey: 'group:cg-1',
            kind: 'group',
            code: 'FG-GZ',
            name: '广州往来集团',
            entityNames: ['广州客户'],
            shareSummary: {
              tonnage: { totalTon: 10, coveredCount: 1, missingCount: 0, segments: [] },
              currencies: [{ currency: 'CNY', totalAmount: '13000.00', coveredCount: 1, segments: [] }],
              amountMissingCount: 0,
            },
            subBusinesses: [],
          },
          edges: [],
        })
      }
      if (url.includes('/customer-business/costs')) {
        return json(configured ?? {
          scopeKind: 'deal',
          scopeId: deal.id,
          scopeLabel: '华南现货',
          customerName: '广州往来集团',
          parentDeal: null,
          dealBundleCostCount: 0,
          costs: [],
          summaryByBorneAndCurrency: [],
        })
      }
    }
    if (method === 'GET' && /\/input-drafts\/[^/]+\/attachments\/[^/]+\/(preview|download)$/.test(url)) return Promise.resolve(new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { headers: { 'content-type': 'application/pdf' } }))
    const inputDraft = inputDraftResponse(url, init)
    if (inputDraft !== undefined) {
      if (methodConfigured !== undefined) {
        const override = typeof methodConfigured === 'function' ? methodConfigured(url, init) : methodConfigured
        if (override && typeof (override as Promise<unknown>).then === 'function') return override
        if (override instanceof Response || (override && typeof (override as Response).clone === 'function')) return Promise.resolve((override as Response).clone())
        return json(override, method === 'POST' && url === `${API}/input-drafts` ? 201 : 200)
      }
      return json(inputDraft, method === 'POST' && url === `${API}/input-drafts` ? 201 : 200)
    }
    if (configured instanceof Response || (configured && typeof (configured as Response).clone === 'function')) return Promise.resolve((configured as Response).clone())
    if (typeof configured === 'function') return configured(url, init)
    const body = configured
    if (init?.method === 'POST') {
      if (url.endsWith('/auth/logout')) return json(logoutStatus === 200 ? { ok: true } : { message: '退出失败，请重试' }, logoutStatus)
      if (methodConfigured !== undefined) return json(methodConfigured, postStatus)
      return json({ message: '往来主体名称或税号已存在' }, postStatus)
    }
    return json(body ?? { message: 'not found' }, body ? 200 : 404)
  })
  vi.stubGlobal('fetch', fetch); return fetch
}
function minimalRecognition(contractNumber: string) {
  const recognized = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
  return { dealId: deal.id, direction: 'purchase' as const, fields: { contractTitle: recognized(null), contractNumber: recognized(contractNumber), orderReference: recognized(null), ownEntityName: recognized(null), ownEntityTaxId: recognized(null), counterpartyName: recognized(null), counterpartyTaxId: recognized(null), signedDate: recognized(null), effectiveDate: recognized(null), expiryDate: recognized(null), currency: recognized(null), quantity: recognized(null), quantityUnit: recognized(null), unitPrice: recognized(null), totalAmount: recognized(null), taxBasis: recognized(null), taxRate: recognized(null), priceBasis: recognized(null), paymentDays: recognized(null), executionStartDate: recognized(null), executionEndDate: recognized(null) }, directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus', matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const } }
}
  return { actor, deal, execution, contractCommercial, legalContract, saleContract, purchaseBasis, saleBasis, effectivePurchaseContract, effectiveSaleContract, executableClosureStatus, reportingSummary, qwenModelOptions, apiSettingsResponse, responses, mockApi, minimalRecognition }
}
