import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import App from './App'
import { analysisResultsAreCurrent } from './analysisState'
import { RICHER_TOAST_EVENT } from './toast'

async function confirmGuidedDelete(label: string) {
  const resolution = await screen.findByRole('dialog', { name: '删除前处理' })
  const remove = within(resolution).getByRole('button', { name: `删除当前${label}` })
  await waitFor(() => expect(remove).toBeEnabled())
  fireEvent.click(remove)
  const confirmation = await screen.findByRole('dialog', { name: `确认删除${label}` })
  expect(within(confirmation).getByText(/删除后不可恢复/)).toBeInTheDocument()
  fireEvent.click(within(confirmation).getByRole('button', { name: '确认永久删除' }))
}

const actor = { authUserId: 'u-1', username: 'lin', displayName: '林可', role: 'admin' as const, isPlatformAdmin: false }
const API = '/trada/richer/api'
const deal = { id: 'd-1', code: 'TD-001', customerGroupId: 'cg-1', customerGroupName: '广州客户集团', customerPartyId: null, customerName: null, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货', productId: 'prod-1', productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', committedQuantity: '100.000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', currency: 'CNY' as const, status: 'active' as const, currentTermsVersion: 1, terms: [{ version: 1, taxBasis: 'tax_inclusive' as const, purchasePartyId: 'p-s', salePartyId: 'p-c', purchaseUnitPrice: '100', saleUnitPrice: '130', purchaseTaxRate: '9', saleTaxRate: '13', purchasePriceBasis: 'delivered' as const, salePriceBasis: 'delivered' as const, purchasePaymentDays: 0, salePaymentDays: 0, directCosts: [], createdAt: '2026-08-01T00:00:00Z' }], createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-01T00:00:00Z' }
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
  portfolio: [{ dealId: 'd-1', code: 'TD-001', customerGroupId: 'cg-1', customerGroupName: '广州客户集团', customerPartyId: null, customerName: null, productId: 'prod-1', productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', currency: 'CNY' as const, quantityUnit: '吨', quantity: '10.000', revenueAmount: '1300.00', purchaseCostAmount: '1000.00', freightCostAmount: '0.00', directCostAmount: '0.00', contributionMarginAmount: '300.00', marginRate: '23.08', unitMargin: '30.00', health: 'healthy' as const, cashOccupation: { currency: 'CNY' as const, peakAmount: '1000.00', peakDate: '2026-08-02', coverage: 'partial' as const, warnings: ['当前阶段尚无结构化特殊单现金事件'] } }],
  fullCyclePortfolio: [{ dealId: 'd-1', code: 'TD-001', customerGroupId: 'cg-1', customerGroupName: '广州客户集团', productId: 'prod-1', productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', currency: 'CNY' as const, quantityUnit: '吨', purchaseQuantity: '100.000', saleQuantity: '100.000', revenueAmount: '13000.00', purchaseCostAmount: '10000.00', directCostAmount: '200.00', contributionMarginAmount: '2800.00', marginRate: '21.54', health: 'healthy' as const, coverage: 'partial' as const, notes: ['均为到货价，不产生运费'], warnings: ['缺少预计执行日期或分批计划，暂无法测算全周期最大资金占用'], cashOccupation: { currency: 'CNY' as const, peakAmount: null, peakDate: null, coverage: 'execution_plan_required' as const, warnings: ['缺少预计执行日期或分批计划，暂无法测算全周期最大资金占用'] } }],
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
  [`${API}/bootstrap`]: { actor, capabilities: { manageMasterData: true, createCustomers: true, createParties: true, createProducts: true, createDeals: true, createBusinessPortfolios: true, manageBusinessPortfolios: true, assignDealOwners: true, recordExecutions: true, recordFreight: true, manageContracts: true, manageApiSettings: true, contractVisionInput: true, recognizeContracts: true, recognizeContractFiles: true, uploadDocuments: true, settle: true, rebuildReporting: true, viewAudit: true, globalReporting: true }, businessPortfoliosSupported: true, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }], contractRecognition: { provider: 'qwen', model: 'qwen3.8-max' }, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true },
  [`${API}/profiles`]: { profiles: [{ authUserId: 'u-sales', displayName: '销售甲', role: 'sales' }] },
  [`${API}/customer-groups`]: { customerGroups: [{ id: 'cg-1', name: '广州客户集团', status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/parties`]: { parties: [{ id: 'p-s', name: '上海供应商', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['supplier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }, { id: 'p-c', name: '广州客户华南分公司', taxId: '91440100TITLE', customerGroupId: 'cg-1', customerGroupName: '广州客户集团', roles: ['customer'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }, { id: 'p-t', name: '物流商', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['carrier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/categories`]: { categories: [{ id: 'cat-1', name: '铜精矿', status: 'active' }] },
  [`${API}/own-entities`]: { ownEntities: [{ id: 'oe-1', name: '上海自有贸易有限公司', shortName: '上海自营', taxId: '91310000TEST', status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/products`]: { products: [{ id: 'prod-1', code: 'CU-001', name: '标准铜精矿', categoryId: 'cat-1', specification: 'Cu 25%', status: 'active', createdAt: '', updatedAt: '' }, { id: 'prod-2', code: 'CU-002', name: '高品位铜精矿', categoryId: 'cat-1', specification: 'Cu 30%', status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/customer-titles`]: { customerTitles: [] },
  [`${API}/trade-deals`]: { tradeDeals: [deal] }, [`${API}/legal-contracts`]: { legalContracts: [legalContract] }, [`${API}/contract-links`]: { contractLinks: [] }, [`${API}/other-costs`]: { otherCosts: [] }, [`${API}/executions`]: { executions: [execution] }, [`${API}/freight-orders`]: { freightOrders: [] }, [`${API}/settlement-periods`]: { settlementPeriods: [] }, [`${API}/documents`]: { documents: [] },
  [`${API}/reporting/summary`]: { summary: reportingSummary },
  [`${API}/audit`]: { auditEvents: [{ id: 'a-1', action: 'execution.posted', actorAuthUserId: 'u-1', targetType: 'execution', targetId: 'e-1', reason: 'Richer business operation', createdAt: '2026-08-02T00:00:00Z' }] },
}
function json(body: unknown, status = 200) { return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) }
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
    const url = String(input); const method = init?.method ?? 'GET'; const methodConfigured = overrides[`${method} ${url}`]
    const recognitionConfigured = url.includes('/contract-recognitions') ? Object.entries(overrides).find(([key]) => key.includes('/contract-recognitions'))?.[1] : undefined
    const configured = methodConfigured ?? recognitionConfigured ?? { ...responses, ...overrides }[url]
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
      return json({ message: '往来单位名称或税号已存在' }, postStatus)
    }
    return json(body ?? { message: 'not found' }, body ? 200 : 404)
  })
  vi.stubGlobal('fetch', fetch); return fetch
}
function selectContractBusiness() {
  const selector = screen.queryByRole('combobox', { name: '选择关联业务' })
  if (!selector) return
  fireEvent.click(selector)
  fireEvent.click(screen.getByRole('option', { name: /广州客户集团 · 铜精矿 · 标准铜精矿/ }))
}
function navButton(name: '业务地图' | '全局台账') {
  return within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name })
}
function openBusinessLedger() {
  fireEvent.click(navButton('业务地图'))
  fireEvent.click(screen.getByRole('button', { name: '经营汇总' }))
}
function openContractEntry() {
  fireEvent.click(navButton('业务地图'))
  const fullMap = screen.queryByRole('button', { name: '查看完整地图' })
  if (fullMap) fireEvent.click(fullMap)
  const group = screen.getByRole('button', { name: /广州客户集团 (展开|收起)/ })
  if (group.getAttribute('aria-expanded') !== 'true') fireEvent.click(group)
  const portfolio = screen.getByRole('button', { name: /华南现货 (展开|收起)/ })
  if (portfolio.getAttribute('aria-expanded') !== 'true') fireEvent.click(portfolio)
  fireEvent.click(screen.getByRole('button', { name: /TD-001 · 标准铜精矿/ }))
  const contractsTab = screen.queryByRole('tab', { name: '合同与价格' })
  if (contractsTab && contractsTab.getAttribute('aria-selected') !== 'true') fireEvent.click(contractsTab)
  fireEvent.click(screen.getByRole('button', { name: '新增合同' }))
}
function openBusinessContractActions(contractNumber = 'PO-001') {
  fireEvent.click(screen.getByRole('button', { name: `打开合同 ${contractNumber} 操作` }))
  return screen.getByRole('menu', { name: `合同 ${contractNumber} 操作` })
}
function openOrderEntry() {
  fireEvent.click(navButton('业务地图'))
  const group = screen.getByRole('button', { name: /广州客户集团 (展开|收起)/ })
  if (group.getAttribute('aria-expanded') !== 'true') fireEvent.click(group)
  const portfolio = screen.getByRole('button', { name: /华南现货 (展开|收起)/ })
  if (portfolio.getAttribute('aria-expanded') !== 'true') fireEvent.click(portfolio)
  fireEvent.click(screen.getByRole('button', { name: /TD-001 · 标准铜精矿/ }))
  fireEvent.click(screen.getByRole('tab', { name: '订单与费用' }))
  fireEvent.click(screen.getByRole('button', { name: '登记订单' }))
}
function openGlobalLedger(tab: '合同' | '订单' | '对账' = '合同') {
  fireEvent.click(navButton('全局台账'))
  fireEvent.click(screen.getByRole('tab', { name: tab }))
}
function getBusinessAnalysisRow(code = 'TD-001') {
  return within(screen.getByRole('table', { name: '业务当前进度' })).getByRole('row', { name: `业务 ${code} 操作` })
}
function openContractActions(contractNumber = 'PO-001') {
  if (!screen.queryByRole('table', { name: '合同台账' })) fireEvent.click(screen.getByRole('button', { name: '明细台账' }))
  fireEvent.click(within(screen.getByRole('table', { name: '合同台账' })).getByRole('row', { name: `打开合同 ${contractNumber} 操作` }))
  return screen.getByRole('menu', { name: `合同 ${contractNumber} 操作` })
}
function uploadContractForRecognition(fileName = 'recognition-source.pdf') {
  const source = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], fileName, { type: 'application/pdf' })
  fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [source] } })
}
function minimalRecognition(contractNumber: string) {
  const recognized = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
  return { dealId: deal.id, direction: 'purchase' as const, fields: { contractNumber: recognized(contractNumber), orderReference: recognized(null), ownEntityName: recognized(null), ownEntityTaxId: recognized(null), counterpartyName: recognized(null), counterpartyTaxId: recognized(null), signedDate: recognized(null), effectiveDate: recognized(null), expiryDate: recognized(null), currency: recognized(null), quantity: recognized(null), quantityUnit: recognized(null), unitPrice: recognized(null), totalAmount: recognized(null), taxBasis: recognized(null), taxRate: recognized(null), priceBasis: recognized(null), paymentDays: recognized(null), executionStartDate: recognized(null), executionEndDate: recognized(null) }, directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus', matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const } }
}
function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  window.dispatchEvent(new Event('resize'))
}
afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer management accounting workspace', () => {
  it('recovers a committed draft result after a reload without submitting a second business record', async () => {
    const completedDeal = { ...deal, id: 'd-completed', code: 'TD-RECOVERED' }
    const completedDraft = {
      id: 'draft-completed', formKind: 'trade_deal', dealId: null, targetId: null, schemaVersion: 1, version: 2, baseVersion: null,
      status: 'completed', fields: { workflowKind: 'deal' }, attachments: [], completedResourceType: 'trade_deal', completedResourceId: completedDeal.id,
      createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:01:00.000Z',
    }
    window.history.replaceState({}, '', '/trada/richer/?inputDraftId=draft-completed')
    const fetch = mockApi({
      [`GET ${API}/input-drafts/draft-completed`]: { draft: completedDraft },
      [`${API}/trade-deals`]: { tradeDeals: [deal, completedDeal] },
    })
    render(<App />)

    expect(await screen.findByText('已确认提交成功，现已打开业务记录。')).toBeInTheDocument()
    expect(window.location.search).toContain(`deal=${completedDeal.id}`)
    expect(window.location.search).toContain('tab=overview')
    expect(window.location.search).not.toContain('inputDraftId')
    expect(fetch.mock.calls.some(([url, init]) => String(url).endsWith('/submit') && init?.method === 'POST')).toBe(false)
  })

  it('opens both map panes immediately and keeps the same navigation node through group, portfolio and deal selection', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&source=acceptance#scope')
    mockApi(); render(<App />)
    const tree = await screen.findByRole('complementary', { name: '业务地图树导航' })
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('全部业务概览')
    fireEvent.click(within(tree).getByRole('button', { name: '广州客户集团' }))
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('广州客户集团')
    fireEvent.click(within(tree).getByRole('button', { name: '华南现货' }))
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('预计利润 ¥300.00')
    expect(screen.getByRole('table', { name: '范围内具体业务' })).toHaveTextContent('林可')
    fireEvent.click(within(tree).getByRole('button', { name: /TD-001 ·/ }))
    expect(screen.getByRole('heading', { name: 'TD-001', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '业务地图树导航' })).toBe(tree)
    fireEvent.click(within(tree).getByRole('button', { name: '华南现货 收起' }))
    expect(within(tree).queryByRole('button', { name: /TD-001 ·/ })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'TD-001', level: 2 })).toBeInTheDocument()
    expect(window.location.search).toContain('source=acceptance')
    expect(window.location.hash).toBe('#scope')
  })

  it('keeps scope evidence separated by currency and leaves incomplete profit unknown', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&businessPortfolio=bp-1&customerGroup=cg-1')
    const usd = { ...reportingSummary.portfolio[0]!, currency: 'USD', quantityUnit: '箱', contributionMarginAmount: '25.00' }
    const incomplete = { dealId: deal.id, code: deal.code, category: deal.category, productId: deal.productId, productName: deal.productName, customerGroupId: 'cg-1', customerGroupName: '广州客户集团', ownerAuthUserId: actor.authUserId, currency: 'EUR', quantityUnit: '袋', purchaseQuantity: '1', saleQuantity: '1', revenueAmount: null, purchaseCostAmount: null, directCostAmount: '0.00', contributionMarginAmount: null, marginRate: null, health: null, coverage: 'partial', notes: [], warnings: ['缺少销售价格证据'], cashOccupation: reportingSummary.portfolio[0]!.cashOccupation }
    mockApi({ [`${API}/reporting/summary`]: { summary: { ...reportingSummary, portfolio: [...reportingSummary.portfolio, usd], fullCyclePortfolio: [incomplete] } } })
    render(<App />)
    const scope = await screen.findByRole('region', { name: '集团与业务组详情' })
    expect(scope).toHaveTextContent('CNY · 吨')
    expect(scope).toHaveTextContent('USD · 箱')
    expect(scope).toHaveTextContent('预计利润 ¥300.00')
    expect(scope).toHaveTextContent('预计利润 $25.00')
    expect(scope).toHaveTextContent('EUR · 袋 · 覆盖不完整')
    expect(scope).toHaveTextContent('利润待补齐证据')
    expect(scope).toHaveTextContent('缺少销售价格证据')
    expect(scope).not.toHaveTextContent('325.00')
    expect(scope).not.toHaveTextContent('€0.00')
  })

  it('restores a portfolio detail with evidence after reload and keeps empty customer groups selectable', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&businessPortfolio=bp-1&customerGroup=cg-1')
    mockApi({ [`${API}/customer-groups`]: { customerGroups: [{ id: 'cg-1', name: '广州客户集团', status: 'active', createdAt: '', updatedAt: '' }, { id: 'cg-empty', name: '暂无业务集团', status: 'active', createdAt: '', updatedAt: '' }] } })
    const first = render(<App />)
    expect(await screen.findByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('华南现货')
    first.unmount(); render(<App />)
    expect(await screen.findByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('预计利润 ¥300.00')
    fireEvent.click(screen.getByRole('button', { name: '暂无业务集团' }))
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('当前范围暂无具体业务')
    expect(window.location.search).toContain('customerGroup=cg-empty')
    expect(window.location.search).not.toContain('businessPortfolio=bp-1')
  })

  it('opens a specific business from the operating summary without opening its action menu', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利'); openBusinessLedger()
    const row = getBusinessAnalysisRow()
    fireEvent.click(within(row).getByRole('button', { name: /广州客户集团/ }))
    expect(await screen.findByRole('heading', { name: 'TD-001', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '业务地图树导航' })).toBeInTheDocument()
    expect(screen.queryByRole('menu', { name: '业务 TD-001 操作' })).not.toBeInTheDocument()
    expect(window.location.search).toContain('deal=d-1')
  })

  it('shows group and portfolio analysis on narrow screens without rendering the desktop tree', async () => {
    setViewport(640)
    window.history.replaceState({}, '', '/trada/richer/?view=business')
    mockApi(); render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '广州客户集团' }))
    expect(within(screen.getByRole('region', { name: '集团与业务组详情' })).getByRole('group', { name: '业务范围摘要' })).toHaveTextContent('经营结果待核对')
    fireEvent.click(screen.getByRole('button', { name: '华南现货' }))
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('预计利润 ¥300.00')
    expect(screen.queryByRole('complementary', { name: '业务地图树导航' })).not.toBeInTheDocument()
  })

  it('consolidates the side navigation into business map and global ledgers', async () => {
    mockApi()
    render(<App />)
    await screen.findByText('预估经营毛利')
    expect(screen.getByRole('button', { name: '业务地图' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '全局台账' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '待办' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '合同台账' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '对账单' })).not.toBeInTheDocument()
  })

  it('routes the historical tasks bookmark to the business map closure-gap state', async () => {
    const closureDeal = {
      ...deal,
      businessPortfolioId: 'bp-1',
      businessPortfolioName: '华南现货',
      contractClosureStatus: {
        directions: {
          purchase: { status: 'missing' as const, contractCount: 0, currentlyUsableCount: 0 },
          sale: { status: 'recorded_not_currently_usable' as const, contractCount: 1, currentlyUsableCount: 0 },
        },
        relationship: 'missing_direction' as const,
        confirmedLinkCount: 0,
        executableLinkCount: 0,
        reasonCodes: ['purchase_contract_missing' as const, 'sale_contract_not_currently_usable' as const],
      },
    }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=tasks&source=legacy')
    mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }] },
      [`${API}/trade-deals`]: { tradeDeals: [closureDeal] },
    })
    render(<App />)
    expect(await screen.findByRole('heading', { name: '业务地图', level: 2 })).toBeInTheDocument()
    expect(window.location.search).toContain('view=business')
    expect(window.location.search).toContain('filter=closure-gaps')
    expect(screen.getByRole('checkbox', { name: '只看合同未就绪' })).toBeChecked()
    expect(screen.getByRole('button', { name: '全部业务概览' })).toBeInTheDocument()
    expect(screen.queryByText('闭环缺口')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /广州客户集团 展开/ }))
    fireEvent.click(screen.getByRole('button', { name: /华南现货 展开/ }))
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('合同待就绪1 笔')
  })

  it('renders server-derived closure details, next actions, and the no-full-coverage warning in a business overview', async () => {
    const closureDeal = {
      ...deal,
      businessPortfolioId: 'bp-1',
      businessPortfolioName: '华南现货',
      contractClosureStatus: {
        directions: {
          purchase: { status: 'currently_usable' as const, contractCount: 2, currentlyUsableCount: 1 },
          sale: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
        },
        relationship: 'unlinked' as const,
        confirmedLinkCount: 0,
        executableLinkCount: 0,
        reasonCodes: ['contract_relationship_missing' as const],
      },
    }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1')
    mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }] },
      [`${API}/trade-deals`]: { tradeDeals: [closureDeal] },
    })
    render(<App />)
    await screen.findByRole('heading', { name: 'TD-001', level: 2 })
    expect(screen.getByRole('button', { name: '建立背靠背关系' })).toBeInTheDocument()
  })

  it('keeps explicit settlement gaps inside the selected business instead of dropping the old task guidance', async () => {
    const mapDeal = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货', contractClosureStatus: executableClosureStatus }
    const documents = [effectivePurchaseContract, effectiveSaleContract].map((contract, index) => ({ id: `settlement-doc-${index}`, fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 4, sha256: `settlement-sha-${index}`, storageKey: `settlement-local-${index}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: actor.authUserId, contractRevisionId: contract.revisions[0].id, rootDocumentId: `settlement-doc-${index}`, version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '初始版本', createdAt: '' }))
    const payablePeriod = { id: 'payable-covered', dealId: deal.id, contractId: effectivePurchaseContract.id, partyId: effectivePurchaseContract.partyId, direction: 'payable' as const, periodStart: '2026-08-01', periodEnd: '2026-08-31', status: 'confirmed' as const, currentRevision: 1, revisions: [], adjustments: [], createdAt: '', updatedAt: '' }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=overview')
    mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }] },
      [`${API}/trade-deals`]: { tradeDeals: [mapDeal] },
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, effectiveSaleContract] },
      [`${API}/documents`]: { documents },
      [`${API}/settlement-periods`]: { settlementPeriods: [payablePeriod] },
    })
    render(<App />)
    await screen.findByRole('heading', { name: 'TD-001', level: 2 })
    expect(screen.getByText('当前业务需处理')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '建立应付对账' })).not.toBeInTheDocument()
    fireEvent.click(within(document.querySelector<HTMLElement>('.richer-business-next')!).getByRole('button', { name: '建立应收对账' }))
    const dialog = screen.getByRole('dialog', { name: '创建结算周期' })
    expect(within(dialog).getByRole('combobox', { name: '选择关联合同' })).toHaveValue(effectiveSaleContract.id)
    expect(within(dialog).getByText('应收')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('期间开始')).toHaveValue('2026-08-02')
    expect(within(dialog).getByLabelText('期间结束')).toHaveValue('2026-08-02')
  })

  it('keeps parallel-contract document and review actions inside an executable selected business', async () => {
    const mapDeal = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货', contractClosureStatus: executableClosureStatus }
    const missingMainContract = { ...legalContract, id: 'lc-parallel-missing', contractNumber: 'PO-PARALLEL-MISSING', revisions: legalContract.revisions.map((revision) => ({ ...revision, id: 'lcr-parallel-missing', contractId: 'lc-parallel-missing', contractNumber: 'PO-PARALLEL-MISSING' })) }
    const pendingReviewContract = { ...saleContract, id: 'lc-parallel-pending', contractNumber: 'SO-PARALLEL-PENDING', revisions: saleContract.revisions.map((revision) => ({ ...revision, id: 'lcr-parallel-pending', contractId: 'lc-parallel-pending', contractNumber: 'SO-PARALLEL-PENDING' })) }
    const contracts = [effectivePurchaseContract, effectiveSaleContract, missingMainContract, pendingReviewContract]
    const documents = [effectivePurchaseContract, effectiveSaleContract, pendingReviewContract].map((contract, index) => ({ id: `parallel-doc-${index}`, fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 4, sha256: `parallel-sha-${index}`, storageKey: `parallel-local-${index}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: actor.authUserId, contractRevisionId: contract.revisions[0].id, rootDocumentId: `parallel-doc-${index}`, version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '初始版本', createdAt: '' }))
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=overview')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [mapDeal] },
      [`${API}/legal-contracts`]: { legalContracts: contracts },
      [`${API}/documents`]: { documents },
      [`${API}/executions`]: { executions: [] },
    })
    render(<App />)
    await screen.findByRole('heading', { name: 'TD-001', level: 2 })
    const priority = document.querySelector<HTMLElement>('.richer-business-next')!
    expect(within(priority).getByRole('heading', { name: '补正式主件 · PO-PARALLEL-MISSING', level: 3 })).toBeInTheDocument()
    expect(within(priority).getByRole('button', { name: '上传主件' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成录入' })).toBeInTheDocument()
    expect(screen.getByText('完成合同录入 · SO-PARALLEL-PENDING')).toBeInTheDocument()
    fireEvent.click(within(priority).getByRole('button', { name: '上传主件' }))
    expect(await screen.findByRole('dialog', { name: '上传正式合同文件' })).toBeInTheDocument()
  })

  it('keeps an open settlement priority in the selected deal and opens its settlement tab', async () => {
    const mapDeal = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货', contractClosureStatus: executableClosureStatus }
    const documents = [effectivePurchaseContract, effectiveSaleContract].map((contract, index) => ({ id: `open-settlement-doc-${index}`, fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 4, sha256: `open-settlement-sha-${index}`, storageKey: `open-settlement-${index}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: actor.authUserId, contractRevisionId: contract.revisions[0].id, rootDocumentId: `open-settlement-doc-${index}`, version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '初始版本', createdAt: '' }))
    const payableOpen = { id: 'period-payable-open', dealId: deal.id, contractId: effectivePurchaseContract.id, partyId: effectivePurchaseContract.partyId, direction: 'payable' as const, periodStart: '2026-08-01', periodEnd: '2026-08-31', status: 'under_review' as const, currentRevision: 0, revisions: [], adjustments: [], createdAt: '', updatedAt: '2026-08-03T00:00:00Z' }
    const receivableConfirmed = { id: 'period-receivable-confirmed', dealId: deal.id, contractId: effectiveSaleContract.id, partyId: effectiveSaleContract.partyId, direction: 'receivable' as const, periodStart: '2026-08-01', periodEnd: '2026-08-31', status: 'confirmed' as const, currentRevision: 1, revisions: [], adjustments: [], createdAt: '', updatedAt: '2026-08-03T00:00:00Z' }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=outcome')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [mapDeal] },
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, effectiveSaleContract] },
      [`${API}/documents`]: { documents },
      [`${API}/settlement-periods`]: { settlementPeriods: [payableOpen, receivableConfirmed] },
    })
    render(<App />)

    await screen.findByRole('heading', { name: 'TD-001', level: 2 })
    const priority = document.querySelector<HTMLElement>('.richer-business-next')!
    expect(within(priority).getByRole('heading', { name: '处理应付对账', level: 3 })).toBeInTheDocument()
    fireEvent.click(within(priority).getByRole('button', { name: '打开对账台账' }))
    expect(screen.getByRole('tab', { name: '对账' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('table', { name: '当前业务对账期' })).toHaveTextContent('核对中')
    expect(screen.queryByRole('heading', { name: '全局台账', level: 2 })).not.toBeInTheDocument()
    expect(window.location.search).toContain('view=business')
    expect(window.location.search).toContain('deal=d-1')
    expect(window.location.search).toContain('tab=settlements')
  })

  it('stages a formal contract attachment and submits its saved draft protocol', async () => {
    const missingMain = { ...legalContract, contractClosureStatus: executableClosureStatus }
    const fetch = mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, contractClosureStatus: executableClosureStatus }] },
      [`${API}/legal-contracts`]: { legalContracts: [missingMain] },
      [`${API}/documents`]: { documents: [] },
    })
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1')
    render(<App />)

    const priority = await waitFor(() => {
      const section = document.querySelector<HTMLElement>('.richer-business-next')
      expect(section).toBeTruthy()
      return section!
    })
    fireEvent.click(within(priority).getByRole('button', { name: '上传主件' }))
    expect(await screen.findByRole('dialog', { name: '上传正式合同文件' })).toBeInTheDocument()
    const source = new File(['formal contract'], 'formal-contract.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [source] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts`, expect.objectContaining({ method: 'POST' })))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))

    const createRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(createRequest.body))).toMatchObject({ formKind: 'attachment_note', dealId: deal.id, fields: { workflowKind: 'contractFile', linkedType: 'legal_contract', linkedId: legalContract.id, documentKind: 'main_contract' } })
    const attachmentRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/attachments` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(attachmentRequest.body))).toMatchObject({ fileName: source.name, mimeType: source.type, role: 'main_contract', expectedVersion: 1 })
    const submitRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/submit` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(submitRequest.body))).toMatchObject({ action: 'attach_documents', expectedVersion: 2, attachmentBindings: [{ attachmentId: 'attachment-1', usage: 'formal_document' }] })
  })

  it('creates and edits contracts inside the selected business map without detouring through the global ledger', async () => {
    const otherDeal = { ...deal, id: 'd-2', code: 'TD-002', businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货' }
    const otherContract = {
      ...saleContract,
      id: 'lc-outside',
      dealId: otherDeal.id,
      contractNumber: 'SO-OUTSIDE',
      revisions: saleContract.revisions.map((revision) => ({ ...revision, id: 'lcr-outside', contractId: 'lc-outside', contractNumber: 'SO-OUTSIDE' })),
    }
    const updatedDraft = { ...legalContract, contractNumber: 'PO-001-MAP' }
    const fetch = mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [deal, otherDeal] },
      [`${API}/legal-contracts`]: { legalContracts: [legalContract, otherContract] },
      [`PATCH ${API}/legal-contracts/${legalContract.id}`]: { legalContract: updatedDraft },
    })
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts&source=map#contract-workspace')
    render(<App />)

    expect(await screen.findByRole('heading', { name: '当前业务合同', level: 2 })).toBeInTheDocument()
    const workspace = screen.getByRole('region', { name: '当前业务合同' })
    expect(workspace).toHaveTextContent('PO-001')
    expect(workspace).not.toHaveTextContent('SO-OUTSIDE')
    expect(screen.getByRole('button', { name: '新增合同' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增采购合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增销售合同' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新增合同' }))
    const createDialog = await screen.findByRole('dialog', { name: '新增一份合同' })
    expect(within(createDialog).getByLabelText('关联业务')).toHaveTextContent('广州客户集团 · 铜精矿 · 标准铜精矿')
    expect(within(createDialog).getByRole('tab', { name: /新增采购合同/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(within(createDialog).getByRole('tab', { name: /新增销售合同/ }))
    await waitFor(() => expect(within(screen.getByRole('dialog', { name: '新增一份合同' })).getByRole('tab', { name: /新增销售合同/ })).toHaveAttribute('aria-selected', 'true'))
    fireEvent.click(within(screen.getByRole('dialog', { name: '新增一份合同' })).getByRole('button', { name: '关闭弹窗' }))

    const contractCard = screen.getByRole('button', { name: '打开合同 PO-001 操作' })
    fireEvent.keyDown(contractCard, { key: 'Enter' })
    fireEvent.click(within(screen.getByRole('menu', { name: '合同 PO-001 操作' })).getByRole('menuitem', { name: '编辑合同草稿' }))
    expect(await screen.findByRole('heading', { name: '编辑合同草稿' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('合同编号'), { target: { value: 'PO-001-MAP' } })
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))

    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url) === `${API}/input-drafts/draft-1/submit`)).toBe(true))
    const submitRequest = fetch.mock.calls.find(([url]) => String(url) === `${API}/input-drafts/draft-1/submit`)![1]!
    expect(JSON.parse(String(submitRequest.body))).toMatchObject({ action: 'update_legal_contract', attachmentBindings: [] })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑合同草稿' })).not.toBeInTheDocument())
    expect(window.location.search).toContain('view=business')
    expect(window.location.search).toContain('deal=d-1')
    expect(window.location.search).toContain('tab=contracts')
    expect(window.location.search).toContain('source=map')
    expect(window.location.hash).toBe('#contract-workspace')
    expect(screen.queryByRole('heading', { name: '全局台账', level: 2 })).not.toBeInTheDocument()
  })

  it('turns a draft contract closure gap into one explicit contract next step', async () => {
    const recordedClosure = {
      directions: {
        purchase: { status: 'recorded_not_currently_usable' as const, contractCount: 1, currentlyUsableCount: 0 },
        sale: { status: 'recorded_not_currently_usable' as const, contractCount: 1, currentlyUsableCount: 0 },
      },
      relationship: 'unlinked' as const,
      confirmedLinkCount: 0,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_not_currently_usable' as const, 'sale_contract_not_currently_usable' as const, 'contract_relationship_missing' as const],
    }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts')
    mockApi({ [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, contractClosureStatus: recordedClosure }] }, [`${API}/legal-contracts`]: { legalContracts: [legalContract, saleContract] } })
    render(<App />)

    const nextStep = await screen.findByRole('button', { name: '完善采购合同' })
    expect(screen.queryByRole('button', { name: '新增合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '完善销售合同' })).not.toBeInTheDocument()
    fireEvent.click(nextStep)
    expect(await screen.findByRole('heading', { name: '编辑合同草稿' })).toBeInTheDocument()
  })

  it('routes a completed contract without execution basis to execution setup', async () => {
    const noBasisContract = { ...effectivePurchaseContract, executionStatus: 'no_basis' as const, executionBases: [] }
    const currentMain = { id: 'doc-no-basis-main', fileName: 'purchase.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'no-basis-main', storageKey: 'no-basis-main', linkedType: 'legal_contract', linkedId: noBasisContract.id, ownerAuthUserId: actor.authUserId, contractRevisionId: noBasisContract.revisions[0]!.id, rootDocumentId: 'doc-no-basis-main', version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '', createdAt: '2026-08-01T00:00:00Z' }
    const recordedClosure = {
      directions: {
        purchase: { status: 'recorded_not_currently_usable' as const, contractCount: 1, currentlyUsableCount: 0 },
        sale: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'linked_not_ready' as const,
      confirmedLinkCount: 1,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_not_currently_usable' as const, 'linked_contracts_not_currently_executable' as const],
    }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, contractClosureStatus: recordedClosure }] },
      [`${API}/legal-contracts`]: { legalContracts: [noBasisContract, effectiveSaleContract] },
      [`${API}/documents`]: { documents: [currentMain] },
    })
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '新增采购执行依据' }))
    const dialog = await screen.findByRole('dialog', { name: '新增执行依据' })
    expect(within(dialog).getByText('采购 · PO-001')).toBeInTheDocument()
    expect(within(dialog).queryByRole('heading', { name: '编辑正式合同' })).not.toBeInTheDocument()
  })

  it('routes a completed contract without its current main document to file upload', async () => {
    const noMainDocumentContract = { ...effectivePurchaseContract, executionStatus: 'no_basis' as const, executionBases: [] }
    const recordedClosure = {
      directions: {
        purchase: { status: 'recorded_not_currently_usable' as const, contractCount: 1, currentlyUsableCount: 0 },
        sale: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'linked_not_ready' as const,
      confirmedLinkCount: 1,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_not_currently_usable' as const, 'linked_contracts_not_currently_executable' as const],
    }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, contractClosureStatus: recordedClosure }] },
      [`${API}/legal-contracts`]: { legalContracts: [noMainDocumentContract, effectiveSaleContract] },
      [`${API}/documents`]: { documents: [] },
    })
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '上传采购正式合同' }))
    expect(await screen.findByRole('dialog', { name: '上传正式合同文件' })).toBeInTheDocument()
  })

  it('routes a current execution basis without price to the price workflow', async () => {
    const currentBasisWithoutPrice = { ...purchaseBasis, validFrom: '2026-01-01', validTo: '2027-12-31', priceIntervals: [] }
    const noPriceContract = { ...effectivePurchaseContract, executionStatus: 'no_current_price' as const, executionBases: [currentBasisWithoutPrice] }
    const currentMain = { id: 'doc-no-price-main', fileName: 'purchase.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'no-price-main', storageKey: 'no-price-main', linkedType: 'legal_contract', linkedId: noPriceContract.id, ownerAuthUserId: actor.authUserId, contractRevisionId: noPriceContract.revisions[0]!.id, rootDocumentId: 'doc-no-price-main', version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '', createdAt: '2026-08-01T00:00:00Z' }
    const recordedClosure = {
      directions: {
        purchase: { status: 'recorded_not_currently_usable' as const, contractCount: 1, currentlyUsableCount: 0 },
        sale: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'linked_not_ready' as const,
      confirmedLinkCount: 1,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_not_currently_usable' as const, 'linked_contracts_not_currently_executable' as const],
    }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, contractClosureStatus: recordedClosure }] },
      [`${API}/legal-contracts`]: { legalContracts: [noPriceContract, effectiveSaleContract] },
      [`${API}/documents`]: { documents: [currentMain] },
    })
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '补充采购当前价格' }))
    const dialog = await screen.findByRole('dialog', { name: '调整执行价格' })
    expect(within(dialog).getByRole('combobox', { name: '选择作用方式' })).toHaveTextContent('从指定日期调整现有价格')
    expect(within(dialog).getByRole('combobox', { name: '选择目标执行依据' })).toHaveTextContent('PO-Q-001')
  })

  it('routes an exhausted execution basis to a new parallel basis', async () => {
    const exhaustedBasis = { ...purchaseBasis, remainingQuantity: '0.000' }
    const exhaustedContract = { ...effectivePurchaseContract, executionStatus: 'quantity_exhausted' as const, executionBases: [exhaustedBasis] }
    const currentMain = { id: 'doc-exhausted-main', fileName: 'purchase.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'exhausted-main', storageKey: 'exhausted-main', linkedType: 'legal_contract', linkedId: exhaustedContract.id, ownerAuthUserId: actor.authUserId, contractRevisionId: exhaustedContract.revisions[0]!.id, rootDocumentId: 'doc-exhausted-main', version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '', createdAt: '2026-08-01T00:00:00Z' }
    const recordedClosure = {
      directions: {
        purchase: { status: 'recorded_not_currently_usable' as const, contractCount: 1, currentlyUsableCount: 0 },
        sale: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'linked_not_ready' as const,
      confirmedLinkCount: 1,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_not_currently_usable' as const, 'linked_contracts_not_currently_executable' as const],
    }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, contractClosureStatus: recordedClosure }] },
      [`${API}/legal-contracts`]: { legalContracts: [exhaustedContract, effectiveSaleContract] },
      [`${API}/documents`]: { documents: [currentMain] },
    })
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '补充采购执行依据' }))
    const dialog = await screen.findByRole('dialog', { name: '新增执行依据' })
    expect(within(dialog).getByRole('combobox', { name: '选择作用方式' })).toHaveTextContent('新建并行执行依据')
  })

  it('keeps archived business contracts visible but removes every contract write action', async () => {
    const archivedDeal = { ...deal, status: 'closed' as const }
    const link = { id: 'cl-archived', dealId: deal.id, purchaseContractId: effectivePurchaseContract.id, saleContractId: effectiveSaleContract.id, createdByAuthUserId: actor.authUserId, createdAt: '2026-08-01T00:00:00Z' }
    const otherCost = { id: 'cost-archived', contractLinkId: link.id, dealId: deal.id, purchaseContractId: effectivePurchaseContract.id, saleContractId: effectiveSaleContract.id, costType: 'freight' as const, label: '归档业务运费', currency: 'CNY' as const, periodStart: '2026-08-01', periodEnd: '2026-08-31', expectedPaymentDate: '2026-09-10', notes: '', estimatedAmount: '28000.00', actualAmount: '0.00', offsetAmount: '0.00', effectiveAmount: '28000.00', varianceAmount: null, status: 'estimated' as const, entries: [], createdByAuthUserId: actor.authUserId, createdAt: '2026-08-05T00:00:00Z', updatedAt: '2026-08-05T00:00:00Z' }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts&ledgerView=calendar&source=map#contract-workspace')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [archivedDeal] },
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, effectiveSaleContract] },
      [`${API}/contract-links`]: { contractLinks: [link] },
      [`${API}/other-costs`]: { otherCosts: [otherCost] },
    })
    render(<App />)

    expect(await screen.findByRole('region', { name: '合同执行价格时间轴' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '背靠背关系其他成本' })).toHaveTextContent('归档业务运费')
    expect(screen.queryByRole('button', { name: '追加其他成本' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登记实际并冲抵' })).not.toBeInTheDocument()
    expect(window.location.search).toContain('ledgerView=calendar')
    expect(window.location.search).toContain('source=map')
    expect(window.location.hash).toBe('#contract-workspace')

    fireEvent.click(screen.getByRole('button', { name: '合同清单' }))
    expect(window.location.search).toContain('ledgerView=ledger')
    expect(await screen.findByRole('region', { name: '当前业务合同' })).toHaveTextContent('PO-001')
    expect(screen.queryByRole('table', { name: '当前业务合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增采购合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增销售合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增合同' })).not.toBeInTheDocument()
    const menu = openBusinessContractActions()
    expect(within(menu).getByText('所属业务已归档，合同只读。')).toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: '编辑合同草稿' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: '上传正式合同文件' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: '删除合同' })).not.toBeInTheDocument()
  })

  it('shows the selected business contracts read-only when all contract capabilities are disabled', async () => {
    const base = responses[`${API}/bootstrap`] as { capabilities: Record<string, boolean>; [key: string]: unknown }
    const capabilities = { ...base.capabilities, manageContracts: false, uploadDocuments: false, settle: false }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts')
    mockApi({ [`${API}/bootstrap`]: { ...base, capabilities } })
    render(<App />)

    const workspace = await screen.findByRole('region', { name: '当前业务合同' })
    expect(within(workspace).getByText('PO-001')).toBeInTheDocument()
    expect(within(workspace).queryByRole('button', { name: '打开合同 PO-001 操作' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增采购合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增销售合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增合同' })).not.toBeInTheDocument()
  })

  it('keeps the initial main-file upload available to document-only users but hides the contract-revision replacement action', async () => {
    const base = responses[`${API}/bootstrap`] as { capabilities: Record<string, boolean>; [key: string]: unknown }
    const documentOnlyCapabilities = { ...base.capabilities, manageContracts: false, uploadDocuments: true, settle: false }
    const currentMain = { id: 'document-current-main', fileName: 'PO-001.pdf', mimeType: 'application/pdf', byteSize: 4, sha256: 'main', storageKey: 'main', linkedType: 'legal_contract', linkedId: legalContract.id, ownerAuthUserId: actor.authUserId, contractRevisionId: legalContract.revisions[0]!.id, rootDocumentId: 'document-current-main', version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '', createdAt: '' }
    const initialFileContract = { ...saleContract, id: 'lc-initial-file', contractNumber: 'SO-INITIAL-FILE' }
    mockApi({
      [`${API}/bootstrap`]: { ...base, capabilities: documentOnlyCapabilities },
      [`${API}/legal-contracts`]: { legalContracts: [legalContract, initialFileContract] },
      [`${API}/documents`]: { documents: [currentMain] },
    })
    render(<App />)

    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    openContractActions(legalContract.contractNumber)
    expect(screen.queryByRole('menuitem', { name: '更新正式合同文件' })).not.toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    openContractActions(initialFileContract.contractNumber)
    expect(screen.getByRole('menuitem', { name: '上传正式合同文件' })).toBeInTheDocument()
  })

  it('limits the contract-attention filter to active deals with server reason codes', async () => {
    const contractGap = {
      directions: {
        purchase: { status: 'missing' as const, contractCount: 0, currentlyUsableCount: 0 },
        sale: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'missing_direction' as const,
      confirmedLinkCount: 0,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_missing' as const],
    }
    const activeGapDeal = { ...deal, id: 'd-active-gap', code: 'TD-ACTIVE-GAP', contractClosureStatus: contractGap }
    const actionOnlyDeal = { ...deal, id: 'd-action-only', code: 'TD-ACTION-ONLY', contractClosureStatus: executableClosureStatus }
    const closedGapDeal = { ...deal, id: 'd-closed-gap', code: 'TD-CLOSED-GAP', status: 'closed' as const, contractClosureStatus: contractGap }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&filter=closure-gaps')
    mockApi({ [`${API}/trade-deals`]: { tradeDeals: [activeGapDeal, actionOnlyDeal, closedGapDeal] } })
    render(<App />)
    await screen.findByRole('heading', { name: '业务地图', level: 2 })
    fireEvent.click(screen.getByRole('button', { name: /广州客户集团 展开/ }))
    fireEvent.click(screen.getByRole('button', { name: /华南现货 展开/ }))
    expect(within(screen.getByRole('complementary', { name: '业务地图树导航' })).getByRole('button', { name: /TD-ACTIVE-GAP/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /TD-ACTION-ONLY/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /TD-CLOSED-GAP/ })).not.toBeInTheDocument()
  })

  it('clears a closed selected deal from the URL when the contract-attention filter is restored', async () => {
    const contractGap = {
      directions: {
        purchase: { status: 'missing' as const, contractCount: 0, currentlyUsableCount: 0 },
        sale: { status: 'currently_usable' as const, contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'missing_direction' as const,
      confirmedLinkCount: 0,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_missing' as const],
    }
    const closedGapDeal = { ...deal, id: 'd-closed-gap', code: 'TD-CLOSED-GAP', status: 'closed' as const, contractClosureStatus: contractGap }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&filter=closure-gaps&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-closed-gap&tab=overview')
    mockApi({ [`${API}/trade-deals`]: { tradeDeals: [closedGapDeal] } })
    render(<App />)
    await screen.findByRole('heading', { name: '业务地图', level: 2 })
    await waitFor(() => expect(window.location.search).not.toContain('deal=d-closed-gap'))
    expect(window.location.search).toContain('businessPortfolio=bp-1')
    expect(screen.queryByRole('heading', { name: 'TD-CLOSED-GAP', level: 2 })).not.toBeInTheDocument()
  })

  it('clears an action-only selected deal when the contract-attention filter is enabled', async () => {
    const actionOnlyDeal = { ...deal, id: 'd-action-only', code: 'TD-ACTION-ONLY', contractClosureStatus: executableClosureStatus }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-action-only&tab=overview')
    mockApi({ [`${API}/trade-deals`]: { tradeDeals: [actionOnlyDeal] } })
    render(<App />)
    await screen.findByRole('heading', { name: 'TD-ACTION-ONLY', level: 2 })
    fireEvent.click(screen.getByRole('checkbox', { name: '只看合同未就绪' }))
    await waitFor(() => expect(window.location.search).not.toContain('deal=d-action-only'))
    expect(window.location.search).toContain('filter=closure-gaps')
    expect(screen.queryByRole('heading', { name: 'TD-ACTION-ONLY', level: 2 })).not.toBeInTheDocument()
  })

  it('starts relationship creation from executable contracts when the closure action promises a ready pair', async () => {
    const closureDeal = {
      ...deal,
      contractClosureStatus: {
        directions: {
          purchase: { status: 'currently_usable' as const, contractCount: 2, currentlyUsableCount: 1 },
          sale: { status: 'currently_usable' as const, contractCount: 2, currentlyUsableCount: 1 },
        },
        relationship: 'unlinked' as const,
        confirmedLinkCount: 0,
        executableLinkCount: 0,
        reasonCodes: ['contract_relationship_missing' as const],
      },
    }
    const draftPurchase = { ...legalContract, id: 'lc-draft-purchase', contractNumber: 'PO-DRAFT', revisions: legalContract.revisions.map((revision) => ({ ...revision, id: 'lcr-draft-purchase', contractId: 'lc-draft-purchase', contractNumber: 'PO-DRAFT' })) }
    const draftSale = { ...saleContract, id: 'lc-draft-sale', contractNumber: 'SO-DRAFT', revisions: saleContract.revisions.map((revision) => ({ ...revision, id: 'lcr-draft-sale', contractId: 'lc-draft-sale', contractNumber: 'SO-DRAFT' })) }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=overview')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [closureDeal] },
      [`${API}/legal-contracts`]: { legalContracts: [draftPurchase, effectivePurchaseContract, draftSale, effectiveSaleContract] },
    })
    render(<App />)
    await screen.findByRole('heading', { name: 'TD-001', level: 2 })
    fireEvent.click(screen.getByRole('button', { name: '建立背靠背关系' }))
    const dialog = screen.getByRole('dialog', { name: '建立背靠背关系' })
    expect(within(dialog).getByLabelText('当前合同')).toHaveTextContent('PO-001')
    const selector = within(dialog).getByRole('combobox', { name: '选择关联销售合同' })
    fireEvent.click(selector)
    expect(screen.getByRole('option', { name: /SO-001/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /SO-DRAFT/ })).not.toBeInTheDocument()
  })

  it('opens freight entry from a business and limits selectable orders to that business', async () => {
    const mapDeal = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货' }
    const otherDeal = { ...deal, id: 'd-2', code: 'TD-002', businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货' }
    const otherExecution = { ...execution, id: 'e-2', dealId: 'd-2', reference: 'EX-OUTSIDE', profitSnapshot: { ...execution.profitSnapshot, id: 'ps-2', executionId: 'e-2', dealId: 'd-2' } }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=orders')
    mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }] },
      [`${API}/trade-deals`]: { tradeDeals: [mapDeal, otherDeal] },
      [`${API}/executions`]: { executions: [execution, otherExecution] },
    })
    render(<App />)
    await screen.findByRole('heading', { name: 'TD-001', level: 2 })
    fireEvent.click(screen.getByRole('button', { name: '录入运费' }))
    const dialog = screen.getByRole('dialog', { name: '录入运费单' })
    expect(within(dialog).getByLabelText('关联业务')).toHaveTextContent('广州客户集团 / 华南现货 / TD-001')
    expect(within(dialog).getByRole('checkbox', { name: /EX-001/ })).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox', { name: /EX-OUTSIDE/ })).not.toBeInTheDocument()
  })

  it('keeps old ledger URLs working through internal global-ledger tabs', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=settlements&source=old-ledger#reconciliation')
    mockApi()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '全局台账', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '对账' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('view=globalLedger')
    expect(window.location.search).toContain('subview=reconciliation')
    expect(window.location.hash).toBe('#reconciliation')
  })

  it('switches the business map into a narrow-screen drilldown and keeps the selected deal ahead of the tree', async () => {
    const mapDeal = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货' }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree')
    mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }] },
      [`${API}/trade-deals`]: { tradeDeals: [mapDeal] },
    })
    render(<App />)
    await screen.findByRole('button', { name: /广州客户集团 展开/ })
    act(() => setViewport(640))
    expect(await screen.findByLabelText('客户集团列表')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /广州客户集团 展开/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '广州客户集团' }))
    expect(screen.getByLabelText('业务组列表')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('TD-001')
    fireEvent.click(screen.getByRole('button', { name: '华南现货' }))
    expect(screen.getByRole('table', { name: '范围内具体业务' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'TD-001' }))
    expect(await screen.findByRole('heading', { name: 'TD-001', level: 2 })).toBeInTheDocument()
    expect(screen.queryByLabelText('业务列表')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '返回业务组' })).toHaveLength(1)
    await waitFor(() => expect(screen.queryByRole('button', { name: '刷新' })).not.toBeInTheDocument())
  })
  it('uses responsive contract cards and a single primary action in a narrow selected business', async () => {
    setViewport(390)
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts')
    mockApi()
    render(<App />)

    expect(await screen.findByRole('heading', { name: '当前业务合同', level: 2 })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '返回业务组' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: '新增合同' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开合同 PO-001 操作' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '当前业务合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建业务组' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建具体业务' })).not.toBeInTheDocument()
  })
  it('restores an unclassified legacy deal directly into its narrow-screen detail and canonical parent', async () => {
    const legacy = { ...deal, id: 'd-legacy', code: 'TD-LEGACY', customerGroupId: null, customerGroupName: null, businessPortfolioId: null, businessPortfolioName: null }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    setViewport(640)
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&deal=d-legacy&tab=overview')
    mockApi({ [`${API}/bootstrap`]: { ...base, businessPortfolios: [] }, [`${API}/trade-deals`]: { tradeDeals: [legacy] } })
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'TD-LEGACY', level: 2 })).toBeInTheDocument()
    expect(screen.queryByLabelText('客户集团列表')).not.toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toContain('customerGroup=__unclassified__'))
  })
  it('shows a customer-group path for duplicate business-portfolio names in all global ledgers', async () => {
    const secondGroup = { id: 'cg-2', name: '上海客户集团', status: 'active' as const, createdAt: '', updatedAt: '' }
    const portfolios = [
      { id: 'bp-1', customerGroupId: 'cg-1', name: '现货业务', status: 'active' as const, createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' },
      { id: 'bp-2', customerGroupId: 'cg-2', name: '现货业务', status: 'active' as const, createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' },
    ]
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    mockApi({ [`${API}/bootstrap`]: { ...base, businessPortfolios: portfolios }, [`${API}/customer-groups`]: { customerGroups: [{ id: 'cg-1', name: '广州客户集团', status: 'active', createdAt: '', updatedAt: '' }, secondGroup] } })
    render(<App />)
    await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '全局台账' }))
    for (const view of ['合同', '订单', '对账']) {
      fireEvent.click(screen.getByRole('tab', { name: view }))
      const selector = screen.getByRole('combobox', { name: '选择业务组' })
      fireEvent.click(selector)
      expect(screen.getByRole('option', { name: '广州客户集团 / 现货业务' })).toBeInTheDocument()
      expect(screen.getByRole('option', { name: '上海客户集团 / 现货业务' })).toBeInTheDocument()
      fireEvent.keyDown(selector, { key: 'Escape' })
    }
  })
  it('keeps the full business tree beside a restored deal and preserves the compact detail workflow', async () => {
    const mapDeal = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货' }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean>; contractRecognition: unknown; currencies: string[]; taxBasisRequired: true }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts#map')
    mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }], capabilities: { ...base.capabilities, createBusinessPortfolios: true, manageBusinessPortfolios: true } },
      [`${API}/trade-deals`]: { tradeDeals: [mapDeal] },
    })
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'TD-001', level: 2 })).toBeInTheDocument()
    const tree = screen.getByRole('complementary', { name: '业务地图树导航' })
    expect(tree).toHaveTextContent('广州客户集团')
    expect(tree).toHaveTextContent('华南现货')
    expect(tree).toHaveTextContent('TD-001')
    expect(screen.getByRole('button', { name: /TD-001/ })).toHaveAttribute('aria-current', 'page')
    expect(within(tree).getByRole('button', { name: /广州客户集团 收起/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '合同与价格' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(screen.getByRole('tab', { name: '合同与价格' }), { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: '订单与费用' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('businessPortfolio=bp-1')
    expect(window.location.hash).toBe('#map')
    expect(screen.getByRole('table', { name: '当前业务订单' })).toHaveTextContent('EX-001')
    expect(screen.getByRole('button', { name: '登记订单' })).toBeEnabled()
    expect(screen.queryByRole('heading', { name: '全局台账', level: 2 })).not.toBeInTheDocument()
    expect(window.location.search).toContain('tab=orders')
  })
  it('keeps visible legacy deals in an unassigned branch and gates business-portfolio editing', async () => {
    const assigned = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货' }
    const legacy = { ...deal, id: 'd-legacy', code: 'TD-LEGACY', businessPortfolioId: null, businessPortfolioName: null }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree')
    mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }], capabilities: { ...base.capabilities, createBusinessPortfolios: true, manageBusinessPortfolios: true } },
      [`${API}/trade-deals`]: { tradeDeals: [assigned, legacy] },
    })
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /广州客户集团 展开/ }))
    expect(screen.getByText('未归业务组')).toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: '业务地图树导航' })).getByText(/TD-LEGACY/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '华南现货' }))
    fireEvent.click(screen.getByRole('button', { name: '编辑业务组' }))
    expect(screen.getByRole('dialog', { name: '编辑业务组' })).toBeInTheDocument()
  })
  it('locks a group-started business-portfolio workflow to the parent without copying its name', async () => {
    const mapDeal = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货' }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree')
    mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }], capabilities: { ...base.capabilities, createBusinessPortfolios: true } },
      [`${API}/trade-deals`]: { tradeDeals: [mapDeal] },
    })
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /广州客户集团 展开/ }))
    fireEvent.click(screen.getByRole('button', { name: '在“广州客户集团”下新建业务组' }))
    const dialog = screen.getByRole('dialog', { name: '新建业务组' })
    expect(within(dialog).getByLabelText('客户集团')).toHaveTextContent('广州客户集团')
    expect(within(dialog).getByLabelText('业务组名称')).toHaveValue('')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('button', { name: '在“华南现货”下新建具体业务' }))
    const dealDialog = screen.getByRole('dialog', { name: '新建具体业务' })
    expect(within(dealDialog).getByLabelText('客户集团')).toHaveTextContent('广州客户集团')
    expect(within(dealDialog).getByLabelText('业务组')).toHaveTextContent('华南现货')
  })
  it('restores the URL-selected page and embedded view after a browser refresh', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=contracts&subview=calendar&source=bookmark#prices')
    mockApi()
    render(<App />)

    expect(await screen.findByRole('table', { name: '合同台账' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '价格时间轴' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '合同台账', level: 2 })).toBeInTheDocument()
    expect(window.location.search).toContain('source=bookmark')
    expect(window.location.hash).toBe('#prices')
  })

  it('falls back from a URL-selected page the actor cannot access and normalizes the URL', async () => {
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=settings&subview=calendar&source=bookmark#guard')
    mockApi({
      [`${API}/bootstrap`]: {
        ...base,
        actor: { ...actor, role: 'sales' as const },
        capabilities: { ...base.capabilities, manageApiSettings: false, rebuildReporting: false },
      },
    })
    render(<App />)

    expect(await screen.findByRole('heading', { name: '业务地图', level: 2 })).toBeInTheDocument()
    expect(navButton('业务地图')).toHaveAttribute('aria-current', 'page')
    const params = new URLSearchParams(window.location.search)
    expect(params.get('view')).toBe('business')
    expect(params.get('subview')).toBe('current')
    expect(params.get('source')).toBe('bookmark')
    expect(window.location.hash).toBe('#guard')
  })

  it('keeps reporting maintenance available without exposing admin API settings', async () => {
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=settings')
    const fetch = mockApi({
      [`${API}/bootstrap`]: {
        ...base,
        actor: { ...actor, role: 'finance' as const },
        capabilities: { ...base.capabilities, manageApiSettings: false, rebuildReporting: true },
      },
      [`POST ${API}/reporting/rebuild`]: { summary: reportingSummary },
    })

    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)

    expect(await screen.findByRole('heading', { name: '经营分析数据维护' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '系统设置' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByText('Qwen（千问）合同识别')).not.toBeInTheDocument()
    expect(fetch.mock.calls.some(([input]) => String(input) === `${API}/settings/api`)).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '重新生成经营分析数据' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/reporting/rebuild`, expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('经营分析数据已重新生成')).toBeInTheDocument()
  })

  it('keeps the selected master-data section after saving and reloading its data', async () => {
    const supplier = { id: 'p-s', name: '上海供应商', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['supplier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }
    let bootstrapCalls = 0
    let releaseReload!: () => void
    const reloadGate = new Promise<void>((resolve) => { releaseReload = resolve })
    const fetch = mockApi({
      [`${API}/bootstrap`]: () => {
        bootstrapCalls += 1
        return bootstrapCalls === 1
          ? json(responses[`${API}/bootstrap`])
          : reloadGate.then(() => json(responses[`${API}/bootstrap`]))
      },
      [`PATCH ${API}/parties/p-s`]: { party: supplier },
    })
    render(<App />)
    await screen.findByText('预估经营毛利')

    fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
    fireEvent.click(screen.getByRole('tab', { name: /往来单位/ }))
    expect(window.location.search).toContain('view=masterData')
    expect(window.location.search).toContain('subview=parties')
    const partyTable = screen.getByRole('table', { name: '往来单位' })
    fireEvent.click(within(within(partyTable).getByRole('row', { name: /上海供应商/ })).getByRole('button', { name: '编辑' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑往来单位' })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties/p-s`, expect.objectContaining({ method: 'PATCH' })))
    expect(await screen.findByText('正在加载 Richer…')).toBeInTheDocument()
    releaseReload()
    await waitFor(() => expect(screen.getByRole('tab', { name: /往来单位/ })).toHaveAttribute('aria-selected', 'true'))
    expect(screen.getByRole('table', { name: '往来单位' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '业务清单' })).not.toBeInTheDocument()
  })

  it('never treats a result from an older analysis filter as current', () => {
    expect(analysisResultsAreCurrent({ loading: false, loadError: '', appliedFilterKey: 'customer-a||', filterKey: 'customer-b||' })).toBe(false)
    expect(analysisResultsAreCurrent({ loading: false, loadError: '', appliedFilterKey: 'customer-b||', filterKey: 'customer-b||' })).toBe(true)
  })
  it('loads every real Richer read envelope and shows global scope', async () => {
    const fetch = mockApi({ [`${API}/legal-contracts`]: { legalContracts: [legalContract, saleContract] } }); render(<App />)
    expect(await screen.findByText('预估经营毛利')).toBeInTheDocument()
    openGlobalLedger('订单')
    const ledgerSummary = screen.getByRole('group', { name: '全局台账摘要' })
    expect(ledgerSummary).toHaveTextContent('合同待补依据')
    expect(ledgerSummary).toHaveTextContent('已登记订单1 笔')
    expect(screen.getByText('采购合同 v1 / 销售合同 v1')).toBeInTheDocument()
    expect(screen.queryByText('vnull')).not.toBeInTheDocument()
    const brand = screen.getAllByText('Richer', { selector: 'strong' })[0].parentElement
    expect(brand).toHaveTextContent('Richer')
    expect(brand).toHaveTextContent('管理会计')
    for (const path of Object.keys(responses).filter((path) => path !== `${API}/settings/api` && path !== `${API}/customer-titles`)) expect(fetch).toHaveBeenCalledWith(path, expect.any(Object))
    expect(screen.getAllByText(/全局范围/).length).toBeGreaterThan(0)
  })
  it('uses a business-facing label for an audited execution without a reference', async () => {
    const anonymousExecutionId = '12345678-1234-4234-8234-123456789abc'
    mockApi({
      [`${API}/executions`]: { executions: [{ ...execution, id: anonymousExecutionId, reference: '' }] },
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, saleContract] },
      [`${API}/audit`]: { auditEvents: [
        { id: 'audit-anonymous-execution', action: 'execution.posted', actorAuthUserId: 'u-1', targetType: 'execution', targetId: anonymousExecutionId, reason: 'Richer business operation', createdAt: '2026-09-06T00:00:00Z' },
        { id: 'audit-execution-basis', action: 'execution_basis.completed', actorAuthUserId: 'u-1', targetType: 'execution_basis', targetId: purchaseBasis.id, reason: 'Richer business operation', createdAt: '2026-09-06T00:01:00Z' },
      ] },
    })
    render(<App />)

    await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '权限与审计' }))

    expect(await screen.findByText('未填写订单参考号 · 2026-08-02 · 10.000 · 业务 TD-001')).toBeInTheDocument()
    expect(screen.getAllByText('记录标识')).toHaveLength(2)
    expect(screen.getByText(anonymousExecutionId)).toBeInTheDocument()
    expect(screen.getByText('完成执行依据')).toBeInTheDocument()
    expect(screen.getByText('PO-Q-001')).toBeInTheDocument()
  })
  it('gives colliding blank-reference freight choices distinct controlled record numbers', async () => {
    const firstId = '12345678-1234-4234-8234-123456789aca'
    const secondId = '12345678-1234-4234-8234-123456789acb'
    mockApi({ [`${API}/executions`]: { executions: [firstId, secondId].map((id) => ({ ...execution, id, reference: '' })) } })
    render(<App />)

    await screen.findByText('预估经营毛利')
    fireEvent.click(navButton('业务地图'))
    fireEvent.click(screen.getByRole('button', { name: '广州客户集团 展开' }))
    fireEvent.click(screen.getByRole('button', { name: '华南现货 展开' }))
    fireEvent.click(screen.getByRole('button', { name: /TD-001 · 标准铜精矿/ }))
    fireEvent.click(screen.getByRole('tab', { name: '订单与费用' }))
    fireEvent.click(screen.getByRole('button', { name: '录入运费' }))

    expect(await screen.findByText('未填写订单参考号 · 2026-08-02 · 10.000 · 业务 TD-001 · 记录号 1234-CA')).toBeInTheDocument()
    expect(screen.getByText('未填写订单参考号 · 2026-08-02 · 10.000 · 业务 TD-001 · 记录号 1234-CB')).toBeInTheDocument()
  })
  it('uses the shared desktop sidebar layout and footer chrome', async () => {
    mockApi(); const { container } = render(<App />)
    await screen.findByText('预估经营毛利')

    const navigation = screen.getByRole('navigation', { name: 'Richer 主导航' })
    expect(navigation).toHaveClass('nav-list')
    expect(navigation).toHaveClass('richer-nav')
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent)).toEqual(['经营看板', '业务地图', '全局台账', '资料中心', '权限与审计', '系统设置', '我的草稿'])
    expect(within(within(navigation).getByRole('region', { name: '经营分析' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['经营看板'])
    const businessCenter = within(navigation).getByRole('region', { name: '业务中心' })
    expect(businessCenter).toHaveClass('richer-nav-group')
    expect(businessCenter).not.toHaveClass('richer-nav-group--business-center')
    expect(within(businessCenter).getAllByRole('button').map((button) => button.textContent)).toEqual(['业务地图', '全局台账'])
    expect(within(within(navigation).getByRole('region', { name: '资料与治理' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['资料中心', '权限与审计', '系统设置'])
    const footer = container.querySelector('.sidebar-footer')
    expect(footer?.children).toHaveLength(2)
    expect(footer?.querySelector('strong')).toHaveTextContent('林可')
    expect(footer?.querySelector('span')).toHaveTextContent('管理员 · 全局范围')
    expect(screen.getByRole('button', { name: '退出' })).toHaveClass('icon-button')

    fireEvent.click(screen.getByRole('button', { name: '收起导航' }))
    expect(container.querySelector('.app-shell')).toHaveClass('app-shell--sidebar-collapsed')
    expect(screen.getByRole('button', { name: '展开导航' })).toHaveClass('sidebar-collapse-button')
    expect(footer?.querySelector('strong')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '退出' })).toBeInTheDocument()
  })
  it('uses Richer business roles in the footer and gives platform administrators precedence', async () => {
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    mockApi({ [`${API}/bootstrap`]: { ...base, actor: { ...actor, role: 'sales' as const } } })
    const { container, unmount } = render(<App />)
    expect(await screen.findByText('业务员 · 本人业务范围')).toBeInTheDocument()
    expect(container.querySelector('.sidebar-footer span')).toHaveTextContent('业务员 · 本人业务范围')

    unmount()
    mockApi({ [`${API}/bootstrap`]: { ...base, actor: { ...actor, role: 'sales' as const, isPlatformAdmin: true } } })
    const platformRender = render(<App />)
    expect(await screen.findByText('管理员 · 全局范围')).toBeInTheDocument()
    expect(platformRender.container.querySelector('.sidebar-footer span')).toHaveTextContent('管理员 · 全局范围')
  })
  it('shows one shared logout error with a retry action on mobile', async () => {
    const fetch = mockApi({}, 201, 503); render(<App />)
    await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))

    const logoutError = await waitFor(() => {
      const candidate = document.querySelector<HTMLElement>('.logout-error-banner[role="alert"]')
      expect(candidate).toBeTruthy()
      return candidate!
    })
    expect(logoutError).toHaveTextContent('退出失败，请重试')
    expect(document.querySelectorAll('.logout-error-banner[role="alert"]')).toHaveLength(1)
    fireEvent.click(within(logoutError).getByRole('button', { name: '重试退出' }))
    await waitFor(() => expect(fetch.mock.calls.filter(([input]) => String(input).endsWith('/auth/logout'))).toHaveLength(2))
    expect(document.querySelectorAll('.logout-error-banner[role="alert"]')).toHaveLength(1)
  })
  it('hard-locks the existing workspace when the session expires after bootstrap', async () => {
    const addEventListener = vi.spyOn(window, 'addEventListener')
    mockApi(); render(<App />)
    const currentView = await screen.findByRole('button', { name: '经营看板' })
    expect(currentView).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(addEventListener).toHaveBeenCalledWith('richer:session-expired', expect.any(Function)))

    await act(async () => {
      window.dispatchEvent(new Event('richer:session-expired'))
    })

    expect(await screen.findByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()
    fireEvent.click(navButton('业务地图'))
    expect(currentView).toHaveAttribute('aria-current', 'page')
  })
  it('keeps Qwen settings admin-only and preserves the secret after connection testing and save', async () => {
    const fetch = mockApi({
      [`${API}/settings/api`]: apiSettingsResponse,
      [`POST ${API}/settings/api/qwen/test`]: { connection: { ok: true, provider: 'qwen', model: 'qwen3-vl-flash', checkedAt: '2026-08-12T00:00:00.000Z' } },
      [`PATCH ${API}/settings/api/qwen`]: { apiSettings: { provider: 'qwen', configured: true, enabled: true, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-vl-flash', timeoutMs: 45000, source: 'system_settings', updatedAt: '2026-08-12T00:00:00.000Z', models: qwenModelOptions } },
      [`POST ${API}/reporting/rebuild`]: { summary: reportingSummary },
    })
    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)
    await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '系统设置' }))
    expect(await screen.findByText('Qwen（千问）合同识别')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'AI 与文档' })).toHaveAttribute('aria-selected', 'true')
    const settingsSummary = screen.getByRole('group', { name: '系统状态摘要' })
    expect(settingsSummary).toHaveTextContent('合同识别不可用')
    expect(settingsSummary).toHaveTextContent('视觉输入可用')
    fireEvent.click(screen.getByRole('button', { name: '重新生成经营分析数据' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/reporting/rebuild`, expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('经营分析数据已重新生成')).toBeInTheDocument()
    const apiKey = screen.getByLabelText('API Key')
    expect(apiKey).toHaveAttribute('type', 'password')
    expect(apiKey).toHaveAttribute('autocomplete', 'new-password')
    fireEvent.change(apiKey, { target: { value: 'qwen-secret-key-123456' } })
    const modelSelect = screen.getByLabelText('Qwen 模型')
    expect(modelSelect).toHaveTextContent('Qwen 3.8 Max')
    fireEvent.click(modelSelect)
    expect(screen.getAllByRole('option')).toHaveLength(qwenModelOptions.length)
    fireEvent.click(screen.getByRole('option', { name: /Qwen3-VL Flash$/ }))
    expect(modelSelect).toHaveTextContent('Qwen3-VL Flash')
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/settings/api/qwen/test`, expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('qwen3-vl-flash 连接测试通过')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/settings/api/qwen`, expect.objectContaining({ method: 'PATCH', body: expect.stringContaining('qwen-secret-key-123456') })))
    expect(await screen.findByText('千问 API 配置已保存并启用')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('qwen-secret-key-123456')).not.toBeInTheDocument()
  })
  it('contains oversized decimal metrics and renders PostgreSQL execution timestamps as business dates', async () => {
    const huge = '11999999999980014.48'
    mockApi({ [`${API}/executions`]: { executions: [{ ...execution, executionDate: '2026-08-02T16:00:00.000Z' }] }, [`${API}/reporting/summary`]: { summary: { ...reportingSummary, estimatedRevenueAmount: huge, estimatedPurchaseCostAmount: '0.00', estimatedContributionMarginAmount: huge, estimatedContributionMarginRate: '100.00', estimatedNetReceivablePosition: huge, portfolio: [{ ...reportingSummary.portfolio[0], revenueAmount: huge, purchaseCostAmount: '0.00', contributionMarginAmount: huge, marginRate: '100.00', unitMargin: huge }] } } })
    render(<App />); expect(await screen.findByRole('group', { name: '经营摘要' })).toHaveTextContent('11,999,999,999,980,014.48 CNY')
    expect(screen.getAllByText('2026-08-02').length).toBeGreaterThan(0); expect(screen.queryByText('2026-08-02T16:00:00.000Z')).not.toBeInTheDocument()
  })
  it('opens a single-column, accessible mobile drawer with compact account actions', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利'); fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const drawer = screen.getByRole('navigation', { name: '手机导航' }); expect(drawer).toHaveClass('mobile-menu')
    const content = drawer.querySelector('.richer-mobile-menu-content'); expect(content).not.toBeNull(); expect(content?.querySelector('nav')).toBeNull()
    expect(content?.querySelector('.richer-mobile-menu__nav')).not.toBeNull(); expect(content?.textContent).toContain('经营分析'); expect(content?.textContent).toContain('经营看板'); expect(content?.textContent).toContain('业务中心'); expect(content?.textContent).toContain('业务地图'); expect(content?.textContent).toContain('全局台账'); expect(content?.textContent).toContain('资料与治理'); expect(content?.textContent).toContain('林可'); expect(screen.getByRole('button', { name: '退出登录' })).toBeInTheDocument()
  })
  it('keeps backend write failures visible instead of reporting success', async () => {
    const fetch = mockApi({}, 409); render(<App />)
    await screen.findByText('预估经营毛利'); fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); fireEvent.click(screen.getByRole('button', { name: '新增往来单位' })); fireEvent.change(screen.getByLabelText('单位名称'), { target: { value: '重复单位' } }); fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties`, expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('往来单位名称或税号已存在')).toBeInTheDocument()
  })
  it('consolidates business identity, status, health, owner, search, and actions into the analysis table', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利'); openBusinessLedger()
    const summary = screen.getByRole('group', { name: '业务情况摘要' })
    expect(summary).toHaveTextContent('经营健康1 笔')
    expect(summary).toHaveTextContent('待分析0 笔')
    const analysis = screen.getByRole('table', { name: '业务当前进度' })
    expect(within(analysis).getByRole('columnheader', { name: '已执行预估收入' })).toBeInTheDocument()
    expect(within(analysis).getByRole('columnheader', { name: '当前预计最大资金占用' })).toBeInTheDocument()
    expect(within(analysis).getByText('¥1,000.00')).toBeInTheDocument()
    expect(within(analysis).getByText(/已覆盖事件峰值/)).toHaveTextContent('缺失 1 项')
    expect(within(analysis).getByText('¥300.00')).toBeInTheDocument()
    expect(within(analysis).getByText('¥30.00 / 吨')).toBeInTheDocument()
    expect(within(analysis).getByText('进行中')).toBeInTheDocument()
    expect(within(analysis).getByText('健康')).toBeInTheDocument()
    expect(within(analysis).getByText('负责人：林可')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择合同情况' })).not.toBeInTheDocument()
    const businessRow = getBusinessAnalysisRow()
    expect(businessRow).toHaveAttribute('aria-haspopup', 'menu')
    expect(businessRow).toHaveAttribute('tabindex', '0')
    expect(within(analysis).queryByRole('button', { name: '业务操作' })).not.toBeInTheDocument()
    expect(within(analysis).queryByRole('columnheader', { name: '经营判断' })).not.toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '业务列表' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '采购与销售合同' })).not.toBeInTheDocument()
    expect(screen.queryByText('按具体业务汇总已登记订单形成的经营结果；合同、订单和对账明细请到全局台账查询。')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '经营汇总说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('按具体业务汇总已登记订单形成的经营结果；合同、订单和对账明细请到全局台账查询。')
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索经营汇总' }), { target: { value: '不存在的业务' } })
    expect(await within(analysis).findByText('没有匹配的业务')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索经营汇总' }), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '全周期预计' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('按具体业务汇总生效采销合同形成的全周期预计；合同、订单和对账明细请到全局台账查询。')
    const fullCycle = screen.getByRole('table', { name: '业务全周期预计' })
    expect(within(fullCycle).getByText('¥13,000.00')).toBeInTheDocument()
    expect(within(fullCycle).getByText('¥2,800.00')).toBeInTheDocument()
    expect(within(fullCycle).getByText('暂无法测算')).toBeInTheDocument()
    expect(within(fullCycle).getByText('缺少预计执行日期或分批计划')).toBeInTheDocument()
    expect(within(fullCycle).getByText('均为到货价，不产生运费')).toBeInTheDocument()
    expect(within(fullCycle).getByText(/其他费用/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '当前进度' }))
    expect(screen.getByRole('group', { name: '业务情况摘要' })).toHaveTextContent('1 笔业务 · 已登记订单预计')
    fireEvent.click(getBusinessAnalysisRow()); const actionMenu = await screen.findByRole('menu', { name: '业务 TD-001 操作' }); expect(within(actionMenu).getByRole('menuitem', { name: '新建合同' })).toBeInTheDocument(); expect(within(actionMenu).getByRole('menuitem', { name: '编辑业务' })).toBeInTheDocument(); expect(within(actionMenu).getByText('合同列表 · 1 份')).toBeInTheDocument(); expect(within(actionMenu).getByRole('menuitem', { name: '查看采购合同 PO-001' })).toHaveTextContent('上海供应商'); expect(within(actionMenu).getByRole('menuitem', { name: '查看采购合同 PO-001' })).toHaveTextContent('草稿'); expect(within(actionMenu).queryByText(/TD-001|广州客户集团/)).not.toBeInTheDocument()
    fireEvent.click(within(actionMenu).getByRole('menuitem', { name: '新建合同' })); expect(await screen.findByRole('heading', { name: '新增一份合同' })).toBeInTheDocument(); expect(screen.getByRole('group', { name: '业务归属' })).toBeInTheDocument(); expect(screen.getByLabelText('关联业务')).toHaveTextContent('广州客户集团 · 铜精矿 · 标准铜精矿'); expect(screen.queryByRole('combobox', { name: '选择关联业务' })).not.toBeInTheDocument(); expect(screen.getByRole('tab', { name: '新增采购合同' })).toBeInTheDocument(); expect(screen.getByRole('tab', { name: '新增销售合同' })).toBeInTheDocument(); expect(screen.getByLabelText('合同编号')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toBeInTheDocument()
    expect(screen.getByLabelText('合同数量')).toBeInTheDocument(); expect(screen.getByLabelText('合同单价')).toBeInTheDocument(); expect(screen.queryByRole('table', { name: '合同其他费用' })).not.toBeInTheDocument(); expect(screen.getByText(/运输、仓储等其他成本请在合同建立背靠背关系后单独追加/)).toBeInTheDocument()
    const purchaseTab = screen.getByRole('tab', { name: /采购合同/ }); const saleTab = screen.getByRole('tab', { name: /销售合同/ })
    expect(purchaseTab).toHaveAttribute('tabindex', '0'); expect(saleTab).toHaveAttribute('tabindex', '-1')
    fireEvent.keyDown(purchaseTab, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByRole('tab', { name: /销售合同/ })).toHaveAttribute('aria-selected', 'true')); expect(screen.getByRole('tab', { name: /销售合同/ })).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('combobox', { name: '选择客户往来单位' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成录入' })).toBeEnabled()
  })

  it('explains where executed quantity comes from and exposes order recognition at entry', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利')
    openGlobalLedger('订单')
    expect(screen.queryByText(/已执行数量来自订单/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '订单记录说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('已执行数量来自订单；支持手填或 AI 识别，暂不支持 Excel 导入。')
    openOrderEntry()
    expect(await screen.findByRole('heading', { name: '登记订单' })).toBeInTheDocument()
    expect(screen.getByText('订单识别回填')).toBeInTheDocument()
    expect(screen.getByText(/可填入参考号、日期和数量/)).toBeInTheDocument()
  })

  it('switches the business ledger between current progress and full-cycle projection', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利')
    openBusinessLedger()
    const current = screen.getByRole('table', { name: '业务当前进度' })
    expect(within(current).getByRole('columnheader', { name: '已执行预估收入' })).toBeInTheDocument()
    expect(within(current).getByText('¥1,000.00')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '全周期预计' }))
    const fullCycle = screen.getByRole('table', { name: '业务全周期预计' })
    expect(within(fullCycle).getByText('¥13,000.00')).toBeInTheDocument()
    expect(within(fullCycle).getByText('¥2,800.00')).toBeInTheDocument()
    expect(within(fullCycle).getByText('暂无法测算')).toBeInTheDocument()
  })

  it('opens the business menu from its accessible row and edits the selected business', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利'); openBusinessLedger()
    const row = getBusinessAnalysisRow()
    expect(row).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(row, { key: 'Enter' })
    const actionMenu = await screen.findByRole('menu', { name: '业务 TD-001 操作' })
    expect(within(actionMenu).getByRole('menuitem', { name: '新建合同' })).toHaveFocus()
    fireEvent.keyDown(actionMenu, { key: 'ArrowDown' })
    expect(within(actionMenu).getByRole('menuitem', { name: '编辑业务' })).toHaveFocus()
    fireEvent.click(within(actionMenu).getByRole('menuitem', { name: '编辑业务' }))
    expect(await screen.findByRole('dialog', { name: '编辑业务' })).toBeInTheDocument()
  })

  it('archives a business directly from its row menu after explaining the effect', async () => {
    const fetch = mockApi({
      [`POST ${API}/trade-deals/${deal.id}/archive`]: { tradeDeal: { ...deal, status: 'closed' } },
    })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openBusinessLedger()
    fireEvent.click(getBusinessAnalysisRow())
    const menu = await screen.findByRole('menu', { name: '业务 TD-001 操作' })
    expect(within(menu).getByText('归档保留全部历史；删除仅适用于误建的空业务。')).toBeInTheDocument()
    fireEvent.click(within(menu).getByRole('menuitem', { name: '归档业务' }))
    const dialog = await screen.findByRole('dialog', { name: '确认归档业务' })
    expect(within(dialog).getByText('合同、订单、对账和文件会完整保留。')).toBeInTheDocument()
    expect(within(dialog).getByText('归档后业务只读，不能再新增合同、订单或修改业务资料。')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '确认归档' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/trade-deals/${deal.id}/archive`, expect.objectContaining({ method: 'POST' })))
  })

  it('deletes an empty business directly from its row menu', async () => {
    const emptyDeal = { ...deal, currentTermsVersion: 0, terms: [] }
    const fetch = mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [emptyDeal] },
      [`${API}/legal-contracts`]: { legalContracts: [] },
      [`${API}/executions`]: { executions: [] },
      [`${API}/settlement-periods`]: { settlementPeriods: [] },
      [`${API}/documents`]: { documents: [] },
      [`DELETE ${API}/trade-deals/${emptyDeal.id}`]: { ok: true },
    })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openBusinessLedger()
    fireEvent.click(getBusinessAnalysisRow())
    fireEvent.click(within(await screen.findByRole('menu', { name: '业务 TD-001 操作' })).getByRole('menuitem', { name: '删除业务' }))
    await confirmGuidedDelete('业务')
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/trade-deals/${emptyDeal.id}`, expect.objectContaining({ method: 'DELETE' })))
  })

  it('restores focus to the business row after closing its menu', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利'); openBusinessLedger()
    const businessRow = getBusinessAnalysisRow()
    fireEvent.click(businessRow)
    expect(await screen.findByRole('menu', { name: '业务 TD-001 操作' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(businessRow).toHaveFocus())
  })

  it('counts each multi-currency business once using its worst operating health', async () => {
    const healthy = reportingSummary.portfolio[0]
    const loss = {
      ...healthy,
      currency: 'USD' as const,
      contributionMarginAmount: '-10.00',
      marginRate: '-1.00',
      unitMargin: '-1.00',
      health: 'loss' as const,
    }
    mockApi({
      [`${API}/reporting/summary`]: {
        summary: { ...reportingSummary, portfolio: [healthy, loss] },
      },
    })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openBusinessLedger()

    const summary = screen.getByRole('group', { name: '业务情况摘要' })
    expect(summary).toHaveTextContent('经营健康0 笔')
    expect(summary).toHaveTextContent('亏损业务1 笔')
    expect(summary).toHaveTextContent('待分析0 笔')
    expect(within(screen.getByRole('table', { name: '业务当前进度' })).getByText('亏损')).toBeInTheDocument()
  })

  it('recognizes contract text, shows source evidence, and applies the reviewed fields to the active contract side', async () => {
    const recognized = (value: string | null, sourceText: string | null = value, confidence: 'high' | 'medium' | 'low' = value ? 'high' : 'low') => ({ value, sourceText, confidence })
    const recognition = {
      dealId: deal.id,
      direction: 'purchase' as const,
      fields: {
        contractNumber: recognized('PO-AI-001', '合同编号：PO-AI-001'), orderReference: recognized(null),
        ownEntityName: recognized('上海自有贸易有限公司', '买方：上海自有贸易有限公司'),
        ownEntityTaxId: recognized('91310000TEST', '买方税号：91310000TEST'),
        counterpartyName: recognized('上海供应商', '卖方：上海供应商'),
        counterpartyTaxId: recognized(null, null),
        signedDate: recognized('2026-08-12', '签署日期：2026年8月12日'),
        effectiveDate: recognized('2026-08-13', '生效日期：2026年8月13日'),
        expiryDate: recognized(null, null),
        currency: recognized('CNY', '人民币'),
        quantity: recognized('120.000', '数量：120.000吨'),
        quantityUnit: recognized('吨', '数量：120.000吨'),
        unitPrice: recognized('88.50', '单价：88.50元/吨', 'medium'),
        taxBasis: recognized('tax_inclusive', '含税价', 'low'),
        taxRate: recognized('13', '税率13%'),
        priceBasis: recognized('delivered', '到货价'),
        paymentDays: recognized('30', '收到发票后30日内付款'),
        executionStartDate: recognized('2026-08-15', '履行期自2026年8月15日'),
        executionEndDate: recognized('2026-09-15', '至2026年9月15日'),
      },
      directCosts: [{ label: recognized('仓储费', '仓储费'), amount: recognized('600.00', '仓储费600.00元') }],
      warnings: ['counterpartyTaxId 缺少可核对的原文证据，已留空', 'expiryDate 缺少可核对的原文证据，已留空', '到期日期未在原文中明确约定。'],
      provider: 'qwen' as const,
      model: 'qwen3.7-plus',
      matches: { ownEntityId: 'oe-1', partyId: 'p-s', partyMatchStatus: 'matched' as const },
    }
    const fetch = mockApi({ [`POST ${API}/contract-recognitions`]: { recognition } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()

    const documentGroup = screen.getByRole('group', { name: '文件与智能识别' })
    const recognitionSection = within(documentGroup).getByRole('heading', { name: 'AI 识别' }).closest('.richer-contract-subsection')
    expect(documentGroup).toHaveClass('richer-form-section', 'richer-contract-document-section')
    expect(screen.getByText(/附件资料 · 支持拖拽、粘贴和多选/)).toBeInTheDocument()
    expect(recognitionSection).toHaveClass('richer-ai-recognition')
    expect(screen.getByLabelText('qwen3.8-max 可用')).toHaveTextContent('qwen3.8-max')
    expect(screen.getByLabelText('视觉输入 可用')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '签约信息' }).parentElement).toHaveClass('richer-contract-sections')
    for (const section of ['商业条款', '履行与账期']) expect(screen.getByRole('group', { name: section })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeDisabled()
    uploadContractForRecognition()
    expect((await screen.findAllByText('recognition-source.pdf')).length).toBeGreaterThan(0)

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/contract-recognitions`, expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('正式合同识别结果 · 16 个字段')).toBeInTheDocument()
    const recognitionResult = screen.getByLabelText('AI 识别结果')
    expect(recognitionResult.parentElement).toHaveClass('richer-contract-intake')
    expect(recognitionResult.previousElementSibling).toBe(recognitionSection)
    expect(screen.getByText('合同编号：PO-AI-001')).toBeInTheDocument()
    const contractNumberSuggestion = screen.getByLabelText('识别结果：合同编号')
    expect(contractNumberSuggestion).toHaveValue('PO-AI-001')
    expect(contractNumberSuggestion.closest('.richer-ai-recognition__evidence-item')).toHaveClass('is-high')
    expect(screen.getByLabelText('识别结果：合同单价').closest('.richer-ai-recognition__evidence-item')).toHaveClass('is-medium')
    const taxBasisSuggestion = screen.getByRole('combobox', { name: '选择识别结果：当前报价是否含税' })
    expect(taxBasisSuggestion.closest('.richer-ai-recognition__evidence-item')).toHaveClass('is-low')
    expect(within(taxBasisSuggestion.closest('.richer-ai-recognition__evidence-item') as HTMLElement).getByRole('button', { name: '填入此字段' })).toBeEnabled()
    expect(taxBasisSuggestion).toHaveTextContent('报价已含税')
    expect(screen.getByText(/选择这份报价中的单价是否已经包含增值税/)).toBeInTheDocument()
    expect(screen.getByLabelText('识别结果：签署日期')).toHaveClass('date-input__field')
    fireEvent.click(within(contractNumberSuggestion.closest('.richer-ai-recognition__evidence-item') as HTMLElement).getByRole('button', { name: '填入此字段' }))
    expect(screen.getByLabelText('合同编号')).toHaveValue('PO-AI-001')
    expect(within(contractNumberSuggestion.closest('.richer-ai-recognition__evidence-item') as HTMLElement).getByRole('button', { name: '已填入此字段' })).toBeDisabled()
    expect(screen.queryByText('查看并编辑 16 个识别字段')).not.toBeInTheDocument()
    expect(screen.getByText('缺少原文证据，已留空：供应商税号、到期日期')).toBeInTheDocument()
    expect(screen.getByText('到期日期未在原文中明确约定。')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveValue('oe-1')
    expect(screen.getByRole('combobox', { name: '选择供应商往来单位' })).toHaveValue('p-s')
    expect(screen.getByRole('combobox', { name: '选择上海自有贸易有限公司 填入位置' })).toHaveValue('ownEntity')
    expect(screen.getByRole('combobox', { name: '选择上海供应商 填入位置' })).toHaveValue('party')
    fireEvent.click(screen.getByRole('button', { name: '全部填入' }))

    expect(screen.getByLabelText('合同编号')).toHaveValue('PO-AI-001')
    expect(screen.getByLabelText('合同数量')).toHaveValue('120.000')
    expect(screen.getByLabelText('合同单价')).toHaveValue('88.50')
    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveValue('oe-1')
    expect(screen.getByRole('combobox', { name: '选择供应商往来单位' })).toHaveValue('p-s')
    expect(screen.getByText('识别到 1 项其他成本')).toBeInTheDocument()
    expect(screen.getByText(/其他成本不会写入合同/)).toBeInTheDocument()
  })

  it('treats the single new-contract upload as the formal contract document', async () => {
    const recognized = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
    const recognition = {
      dealId: deal.id, direction: 'purchase' as const, documentType: 'contract' as const,
      fields: { contractNumber: recognized('PO-001'), orderReference: recognized(null), ownEntityName: recognized(null), ownEntityTaxId: recognized(null), counterpartyName: recognized(null), counterpartyTaxId: recognized(null), signedDate: recognized(null), effectiveDate: recognized(null), expiryDate: recognized(null), currency: recognized('CNY'), quantity: recognized('156907'), unitPrice: recognized('148.45'), taxBasis: recognized('tax_inclusive'), taxRate: recognized('13'), priceBasis: recognized(null), paymentDays: recognized(null), executionStartDate: recognized('2026-01-01'), executionEndDate: recognized('2026-06-30') },
      directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus', matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const },
    }
    const fetch = mockApi({ [`POST ${API}/contract-recognitions`]: { recognition } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()

    expect(screen.queryByRole('combobox', { name: '选择上传文件类型' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('qwen3.8-max 可用')).toHaveTextContent('qwen3.8-max')
    uploadContractForRecognition('采购合同.pdf')

    expect(await screen.findByText('正式合同识别结果 · 8 个字段')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '全部填入' }))
    expect(screen.getByLabelText('合同编号')).toHaveValue('PO-001')
    expect(screen.getByLabelText('合同数量')).toHaveValue('156907')
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/contract-recognitions` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ dealId: deal.id, direction: 'purchase', documentType: 'contract', draftId: 'draft-1', attachmentId: 'attachment-1' })
  })

  it('recognizes an order from the order registration page and fills each supported field', async () => {
    const recognized = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
    const recognition = {
      dealId: deal.id, direction: 'sale' as const, documentType: 'order' as const,
      fields: { contractNumber: recognized(null), orderReference: recognized('CUS-ORDER-001'), ownEntityName: recognized(null), ownEntityTaxId: recognized(null), counterpartyName: recognized(null), counterpartyTaxId: recognized(null), signedDate: recognized(null), effectiveDate: recognized(null), expiryDate: recognized(null), currency: recognized(null), quantity: recognized('1000'), unitPrice: recognized(null), taxBasis: recognized(null), taxRate: recognized(null), priceBasis: recognized(null), paymentDays: recognized(null), executionStartDate: recognized('2026-08-20'), executionEndDate: recognized(null) },
      directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus', matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const },
    }
    const purchaseEffective = effectivePurchaseContract
    const saleEffective = effectiveSaleContract
    const documents = [purchaseEffective, saleEffective].map((contract, index) => ({ id: `doc-${index}`, fileName: `${contract.contractNumber}.pdf`, mimeType: 'application/pdf', byteSize: 4, sha256: `sha-${index}`, storageKey: `local-${index}`, linkedType: 'legal_contract', linkedId: contract.id, ownerAuthUserId: 'u-1', contractRevisionId: contract.revisions[0].id, rootDocumentId: `doc-${index}`, version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '初始版本', createdAt: '' }))
    const fetch = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [purchaseEffective, saleEffective] },
      [`${API}/contract-links`]: { contractLinks: [{ id: 'link-1', dealId: deal.id, purchaseContractId: purchaseEffective.id, saleContractId: saleEffective.id, createdByAuthUserId: actor.authUserId, createdAt: '' }] },
      [`${API}/documents`]: { documents },
      [`POST ${API}/contract-recognitions`]: { recognition },
      [`POST ${API}/executions`]: { execution },
      [`POST ${API}/documents`]: { document: { ...documents[0], id: 'doc-order', linkedType: 'execution', linkedId: execution.id, documentKind: 'supporting' } },
    }); render(<App />)
    await screen.findByText('预估经营毛利'); openOrderEntry()
    const orderFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], '客户订单.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [orderFile] } })

    expect(await screen.findByText('订单识别结果 · 3 个可填字段')).toBeInTheDocument()
    const referenceResult = screen.getByLabelText('识别结果：订单参考号')
    fireEvent.click(within(referenceResult.closest('.richer-ai-recognition__evidence-item') as HTMLElement).getByRole('button', { name: '填入此字段' }))
    expect(screen.getByLabelText('业务参考号')).toHaveValue('CUS-ORDER-001')
    fireEvent.click(screen.getByRole('button', { name: '全部填入' }))
    expect(screen.getByLabelText('执行日期')).toHaveValue('2026-08-20')
    expect(screen.getByLabelText('执行数量')).toHaveValue('1000')
    fireEvent.click(screen.getByRole('combobox', { name: '选择采购执行依据' })); fireEvent.click(screen.getByRole('option', { name: /PO-001 · PO-Q-001/ }))
    fireEvent.click(screen.getByRole('combobox', { name: '选择销售执行依据' })); fireEvent.click(screen.getByRole('option', { name: /SO-001 · SO-Q-001/ }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const draftRequest = fetch.mock.calls.filter(([input, init]) => String(input) === `${API}/input-drafts/draft-1` && init?.method === 'PATCH').at(-1)![1]!
    expect(JSON.parse(String(draftRequest.body))).toMatchObject({ dealId: deal.id, fields: { purchaseExecutionBasisId: purchaseBasis.id, saleExecutionBasisId: saleBasis.id } })
    const attachmentRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/attachments` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(attachmentRequest.body))).toMatchObject({ fileName: '客户订单.pdf', role: 'order' })
    const submitRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/submit` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(submitRequest.body))).toMatchObject({ action: 'create_execution', attachmentBindings: [{ attachmentId: 'attachment-1', usage: 'formal_document' }] })
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/contract-recognitions` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ dealId: deal.id, direction: 'sale', documentType: 'order', draftId: 'draft-1', attachmentId: 'attachment-1' })
  })

  it('lets the reviewer remap reversed recognized companies before choosing matching master data', async () => {
    const field = (value: string | null, sourceText: string | null = value) => ({ value, sourceText, confidence: value ? 'high' as const : 'low' as const })
    const recognition = {
      dealId: deal.id,
      direction: 'purchase' as const,
      fields: {
        contractNumber: field(null), orderReference: field(null),
        ownEntityName: field('上海供应商', '甲方：上海供应商'), ownEntityTaxId: field(null),
        counterpartyName: field('上海自有贸易有限公司', '乙方：上海自有贸易有限公司'), counterpartyTaxId: field('91310000TEST'),
        signedDate: field(null), effectiveDate: field(null), expiryDate: field(null), currency: field(null), quantity: field(null), unitPrice: field(null), taxBasis: field(null), taxRate: field(null), priceBasis: field(null), paymentDays: field(null), executionStartDate: field(null), executionEndDate: field(null),
      },
      directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus',
      matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const },
    }
    mockApi({ [`POST ${API}/contract-recognitions`]: { recognition } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry(); uploadContractForRecognition()

    const firstTarget = await screen.findByRole('combobox', { name: '选择上海供应商 填入位置' })
    expect(firstTarget).toHaveValue('ownEntity')
    fireEvent.click(firstTarget); fireEvent.click(screen.getByRole('option', { name: '供应商往来单位' }))
    expect(screen.getByRole('combobox', { name: '选择上海自有贸易有限公司 填入位置' })).toHaveValue('ownEntity')

    const firstRecord = screen.getByRole('combobox', { name: '选择上海供应商 对应供应商往来单位资料' })
    fireEvent.click(firstRecord); fireEvent.click(screen.getByRole('option', { name: '上海供应商' }))
    const secondRecord = screen.getByRole('combobox', { name: '选择上海自有贸易有限公司 对应我方签约主体资料' })
    fireEvent.click(secondRecord); fireEvent.click(screen.getByRole('option', { name: /上海自营/ }))
    fireEvent.click(screen.getByRole('button', { name: '确认将上海供应商填入供应商往来单位' }))
    fireEvent.click(screen.getByRole('button', { name: '确认将上海自有贸易有限公司填入我方签约主体' }))

    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveValue('oe-1')
    expect(screen.getByRole('combobox', { name: '选择供应商往来单位' })).toHaveValue('p-s')
  })

  it('prefills editable master-data forms for unmatched recognized contract parties and selects saved records', async () => {
    const field = (value: string | null, sourceText: string | null = value) => ({ value, sourceText, confidence: value ? 'high' as const : 'low' as const })
    const recognition = {
      dealId: deal.id,
      direction: 'purchase' as const,
      fields: {
        contractNumber: field(null), orderReference: field(null), ownEntityName: field('识别我方主体'), ownEntityTaxId: field('91310000AI'),
        counterpartyName: field('识别供应商'), counterpartyTaxId: field('91320000AI'), signedDate: field(null), effectiveDate: field(null), expiryDate: field(null),
        currency: field(null), quantity: field(null), unitPrice: field(null), taxBasis: field(null), taxRate: field(null), priceBasis: field(null), paymentDays: field(null), executionStartDate: field(null), executionEndDate: field(null),
      },
      directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus',
      matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const },
    }
    const createdOwnEntity = { id: 'oe-ai', name: '人工核对后的我方主体', shortName: 'AI 主体', taxId: '91310000EDIT', status: 'active', createdAt: '', updatedAt: '' }
    const createdParty = { id: 'p-ai', name: '人工核对后的供应商', taxId: '91320000EDIT', customerGroupId: null, customerGroupName: null, roles: ['supplier'], contactName: '王经理', contactPhone: '13800000000', status: 'active', createdAt: '', updatedAt: '' }
    const fetch = mockApi({
      [`POST ${API}/contract-recognitions`]: { recognition },
      [`POST ${API}/own-entities`]: { ownEntity: createdOwnEntity },
      [`POST ${API}/parties`]: { party: createdParty },
    })
    render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry(); uploadContractForRecognition()

    expect(await screen.findByRole('button', { name: '新建我方签约主体' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新建我方签约主体' }))
    const ownEditor = screen.getByRole('dialog', { name: '新建我方签约主体' })
    expect(within(ownEditor).getByLabelText('主体名称')).toHaveValue('识别我方主体')
    expect(within(ownEditor).getByLabelText('统一社会信用代码')).toHaveValue('91310000AI')
    fireEvent.change(within(ownEditor).getByLabelText('主体名称'), { target: { value: createdOwnEntity.name } })
    fireEvent.change(within(ownEditor).getByLabelText('主体简称'), { target: { value: createdOwnEntity.shortName } })
    fireEvent.change(within(ownEditor).getByLabelText('统一社会信用代码'), { target: { value: createdOwnEntity.taxId } })
    fireEvent.click(within(ownEditor).getByRole('button', { name: '保存并选中' }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveValue(createdOwnEntity.id))
    expect(screen.getByRole('combobox', { name: '选择识别我方主体 对应我方签约主体资料' })).toHaveValue(createdOwnEntity.id)
    expect(screen.getByRole('button', { name: '确认将识别我方主体填入我方签约主体' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '新建往来单位' }))
    const partyEditor = screen.getByRole('dialog', { name: '新建供应商' })
    expect(within(partyEditor).getByLabelText('单位名称')).toHaveValue('识别供应商')
    expect(within(partyEditor).getByText('供应商')).toBeInTheDocument()
    fireEvent.change(within(partyEditor).getByLabelText('单位名称'), { target: { value: createdParty.name } })
    fireEvent.change(within(partyEditor).getByLabelText('统一社会信用代码'), { target: { value: createdParty.taxId } })
    fireEvent.change(within(partyEditor).getByLabelText('联系人'), { target: { value: createdParty.contactName } })
    fireEvent.change(within(partyEditor).getByLabelText('联系电话'), { target: { value: createdParty.contactPhone } })
    fireEvent.click(within(partyEditor).getByRole('button', { name: '保存往来单位' }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择供应商往来单位' })).toHaveValue(createdParty.id))
    expect(screen.getByRole('combobox', { name: '选择识别供应商 对应供应商往来单位资料' })).toHaveValue(createdParty.id)
    expect(screen.getByRole('button', { name: '确认将识别供应商填入供应商往来单位' })).toBeDisabled()

    const ownRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/own-entities` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(ownRequest.body))).toEqual({ name: createdOwnEntity.name, shortName: createdOwnEntity.shortName, taxId: createdOwnEntity.taxId })
    const partyRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/parties` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(partyRequest.body))).toEqual({ name: createdParty.name, taxId: createdParty.taxId, contactName: createdParty.contactName, contactPhone: createdParty.contactPhone, roles: ['supplier'] })
  })

  it('reviews every recognized value and creates a counterparty under an explicitly selected customer group', async () => {
    const field = (value: string | null, sourceText: string | null = value) => ({ value, sourceText, confidence: value ? 'high' as const : 'low' as const })
    const currentGroup = { id: 'cg-1', name: '广州客户集团', status: 'active' as const, createdAt: '', updatedAt: '' }
    const otherGroup = { id: 'cg-2', name: '华东客户集团', status: 'active' as const, createdAt: '', updatedAt: '' }
    const createdGroup = { id: 'cg-contract-new', name: '合同内新建客户集团', status: 'active' as const, createdAt: '', updatedAt: '' }
    const recognition = {
      dealId: deal.id,
      direction: 'sale' as const,
      fields: {
        contractNumber: field('SO-AI-WRONG', '合同编号：SO-AI-WRONG'), orderReference: field(null), ownEntityName: field('上海自有贸易有限公司'), ownEntityTaxId: field('91310000TEST'),
        counterpartyName: field('识别客户公司'), counterpartyTaxId: field('91320000CUSTOMER'), signedDate: field(null), effectiveDate: field(null), expiryDate: field(null),
        currency: field('CNY'), quantity: field('10.000'), unitPrice: field('100.00'), taxBasis: field('tax_inclusive'), taxRate: field('13'), priceBasis: field('delivered'), paymentDays: field('30'), executionStartDate: field('2026-08-01'), executionEndDate: field('2026-08-31'),
      },
      directCosts: [{ label: field('识别费用'), amount: field('10.00') }], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus',
      matches: { ownEntityId: 'oe-1', partyId: null, partyMatchStatus: 'unresolved' as const },
    }
    const createdParty = { id: 'p-ai-customer', name: '人工修正客户公司', taxId: '91320000EDIT', customerGroupId: createdGroup.id, customerGroupName: createdGroup.name, roles: ['customer'], contactName: null, contactPhone: null, status: 'active' as const, createdAt: '', updatedAt: '' }
    const fetch = mockApi({
      [`${API}/customer-groups`]: { customerGroups: [currentGroup, otherGroup] },
      [`POST ${API}/contract-recognitions`]: { recognition },
      [`POST ${API}/customer-groups`]: { customerGroup: createdGroup },
      [`POST ${API}/parties`]: { party: createdParty },
    })
    render(<App />); await screen.findByText('预估经营毛利'); openContractEntry(); fireEvent.click(screen.getByRole('tab', { name: /销售合同/ })); uploadContractForRecognition()

    expect(await screen.findByLabelText('识别结果：合同编号')).toHaveValue('SO-AI-WRONG')
    fireEvent.change(screen.getByLabelText('识别结果：合同编号'), { target: { value: 'SO-AI-EDITED' } })
    fireEvent.change(screen.getByLabelText('识别结果：合同数量'), { target: { value: '12.500' } })
    expect(screen.getByText('识别到 1 项其他成本')).toBeInTheDocument()
    expect(screen.getByText(/其他成本不会写入合同/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '全部填入' }))
    expect(screen.getByLabelText('合同编号')).toHaveValue('SO-AI-EDITED')
    expect(screen.getByLabelText('合同数量')).toHaveValue('12.500')
    expect(screen.queryByLabelText('费用项目 1')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('成本金额 1')).not.toBeInTheDocument()

    const counterpartyTarget = screen.getByRole('combobox', { name: '选择识别客户公司 填入位置' })
    fireEvent.click(counterpartyTarget)
    expect(screen.getByRole('option', { name: '客户往来单位' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: '客户往来单位' }))
    fireEvent.click(screen.getByRole('button', { name: '新建客户' }))
    const partyEditor = screen.getByRole('dialog', { name: '新建客户' })
    fireEvent.change(within(partyEditor).getByLabelText('单位名称'), { target: { value: createdParty.name } })
    fireEvent.change(within(partyEditor).getByLabelText('统一社会信用代码'), { target: { value: createdParty.taxId } })
    fireEvent.click(within(partyEditor).getByRole('combobox', { name: '选择所属客户集团' })); fireEvent.click(screen.getByRole('button', { name: '新增客户集团' }))
    fireEvent.change(within(partyEditor).getByLabelText('新客户集团名称'), { target: { value: createdGroup.name } })
    fireEvent.click(within(partyEditor).getByRole('button', { name: '保存客户集团' }))
    await waitFor(() => expect(within(partyEditor).getByRole('combobox', { name: '选择所属客户集团' })).toHaveValue(createdGroup.id))
    fireEvent.click(within(partyEditor).getByRole('button', { name: '保存往来单位' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties`, expect.objectContaining({ method: 'POST' })))
    const partyRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/parties` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(partyRequest.body))).toMatchObject({ name: createdParty.name, roles: ['customer'], customerGroupId: createdGroup.id })
    expect(screen.getByRole('combobox', { name: '选择客户往来单位' })).not.toHaveValue(createdParty.id)
  })

  it('shows an administrator-facing configuration status without exposing a key field', async () => {
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean>; currencies: string[]; taxBasisRequired: true }
    mockApi({ [`${API}/bootstrap`]: { ...base, capabilities: { ...base.capabilities, recognizeContracts: false, recognizeContractFiles: false } } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()

    expect(screen.getByLabelText('qwen3.8-max 不可用')).toBeInTheDocument()
    expect(screen.getByLabelText('视觉输入 不可用')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeDisabled()
    expect(screen.getByText('识别服务暂不可用')).toBeInTheDocument()
    expect(screen.queryByLabelText(/API Key/i)).not.toBeInTheDocument()
  })

  it('shows the contract-recognition API error without appending a duplicate retry suffix', async () => {
    const message = '千问合同识别结果连续被截断，请稍后重试'
    mockApi({ [`POST ${API}/contract-recognitions`]: () => json({ message }, 502) }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry(); uploadContractForRecognition()

    await waitFor(() => expect(screen.getAllByRole('alert').some(alert => alert.textContent?.includes(message))).toBe(true))
    expect(screen.getAllByRole('alert').find(alert => alert.textContent?.includes(message))).not.toHaveTextContent('请检查合同内容或稍后重试')
  })

  it('clears stale recognition evidence when a replacement file exceeds 10 MB', async () => {
    mockApi({ [`POST ${API}/contract-recognitions`]: { recognition: minimalRecognition('PO-OLD-FILE') } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry(); uploadContractForRecognition()
    await screen.findByText(/附件资料 · 1 份已保存/)
    expect(await screen.findByLabelText('识别结果：合同编号')).toHaveValue('PO-OLD-FILE')
    const oversizedSource = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'oversized-replacement.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [oversizedSource] } })
    expect(screen.getAllByRole('alert').some((alert) => alert.textContent?.includes('单个文件不能超过 10 MB。'))).toBe(true)
    expect(screen.getByLabelText('识别结果：合同编号')).toHaveValue('PO-OLD-FILE')
  })

  it('creates and selects a name-only own entity from the contract heading selector', async () => {
    const createdOwnEntity = { id: 'oe-new', name: '杭州贸易主体有限公司', shortName: null, taxId: null, status: 'active', createdAt: '', updatedAt: '' }
    const fetch = mockApi({ [`POST ${API}/own-entities`]: { ownEntity: createdOwnEntity } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()
    fireEvent.click(screen.getByRole('combobox', { name: '选择我方签约主体' })); fireEvent.click(screen.getByRole('button', { name: '新增我方签约主体' }))

    const inlineEditor = screen.getByRole('dialog', { name: '新建我方签约主体' })
    expect(screen.getByRole('button', { name: '完成录入' })).toBeDisabled()
    expect(within(inlineEditor).getByLabelText('主体名称')).toBeRequired()
    expect(within(inlineEditor).getByText('简称和税号可在资料中心补充。')).toBeInTheDocument()
    fireEvent.change(within(inlineEditor).getByLabelText('主体名称'), { target: { value: createdOwnEntity.name } })
    fireEvent.click(within(inlineEditor).getByRole('button', { name: '保存主体' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/own-entities`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/own-entities` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toEqual({ name: createdOwnEntity.name })
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveValue(createdOwnEntity.id))
    fireEvent.click(screen.getByRole('button', { name: '保存并离开' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新增一份合同' })).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /自有主体/ }))
    expect(screen.getAllByText(createdOwnEntity.name).length).toBeGreaterThan(0)
  })

  it('saves one contract side without forcing the back-to-back peer and refreshes on completion', async () => {
    const created = { ...legalContract, id: 'lc-created', contractNumber: 'PO-NEW' }
    const uploaded = { id: 'doc-created', linkedType: 'legal_contract', linkedId: created.id, documentKind: 'main_contract', fileName: 'shared-contract.pdf', mimeType: 'application/pdf', version: 1, isCurrent: true, createdAt: '' }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created }, [`POST ${API}/documents`]: { document: uploaded } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来单位', /上海供应商/); choose('选择数量单位', /^吨$/)
    fireEvent.change(screen.getByLabelText('合同编号'), { target: { value: 'PO-NEW' } }); fireEvent.change(screen.getByLabelText('合同数量'), { target: { value: '20' } }); fireEvent.change(screen.getByLabelText('合同单价'), { target: { value: '80' } }); fireEvent.change(screen.getByLabelText('付款账期（天）'), { target: { value: '30' } }); fireEvent.change(screen.getByLabelText('履行开始日期'), { target: { value: '2026-08-01' } }); fireEvent.change(screen.getByLabelText('履行结束日期'), { target: { value: '2026-08-31' } })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [new File(['shared contract'], uploaded.fileName, { type: uploaded.mimeType })] } })
    expect((await screen.findAllByText(uploaded.fileName)).length).toBeGreaterThan(0)
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ formKind: 'legal_contract', dealId: 'd-1', fields: { direction: 'purchase', contractNumber: 'PO-NEW', contractPartyId: 'p-s', ownEntityId: 'oe-1' } })
    const attachmentRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/attachments` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(attachmentRequest.body))).toMatchObject({ fileName: uploaded.fileName, mimeType: uploaded.mimeType, role: 'main_contract' })
  })

  it('highlights each missing contract field after save instead of returning only a generic error', async () => {
    mockApi(); render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    await screen.findByRole('heading', { name: '合同台账', level: 2 })
    openContractEntry()
    selectContractBusiness()
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    expect(screen.getByLabelText('合同编号')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('combobox', { name: '选择供应商往来单位' })).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('合同数量')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('合同单价')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('履行开始日期')).toHaveAttribute('aria-invalid', 'true')
  })

  it('records a contract total without sending a fabricated unit price', async () => {
    const created = { ...legalContract, id: 'lc-total', contractNumber: 'PO-TOTAL', pricingMode: 'total_amount' as const, unitPrice: null, totalAmount: '14040000.00' }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来单位', /上海供应商/); choose('选择数量单位', /^吨$/); choose('选择计价方式', /仅约定合同总价/)
    fireEvent.change(screen.getByLabelText('合同编号'), { target: { value: 'PO-TOTAL' } }); fireEvent.change(screen.getByLabelText('合同数量'), { target: { value: '300' } }); fireEvent.change(screen.getByLabelText('合同总价'), { target: { value: '14040000' } }); fireEvent.change(screen.getByLabelText('付款账期（天）'), { target: { value: '30' } }); fireEvent.change(screen.getByLabelText('履行开始日期'), { target: { value: '2026-08-01' } }); fireEvent.change(screen.getByLabelText('履行结束日期'), { target: { value: '2026-08-31' } })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [new File(['contract'], 'PO-TOTAL.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    const body = JSON.parse(String(request.body)).fields
    expect(body).toMatchObject({ pricingMode: 'total_amount', totalAmount: '14040000', quantity: '300', quantityUnit: '吨' })
    expect(body.unitPrice).toBe('')
  })
  it('archives the single new-contract upload as the formal main contract', async () => {
    const created = { ...legalContract, id: 'lc-supplement', contractNumber: 'SO-SUPPLEMENT' }
    const uploaded = { id: 'doc-supplement', linkedType: 'legal_contract', linkedId: created.id, documentKind: 'main_contract', fileName: '上海采购合同.pdf', mimeType: 'application/pdf', version: 1, isCurrent: true, createdAt: '' }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created }, [`POST ${API}/documents`]: { document: uploaded } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来单位', /上海供应商/); choose('选择合同结构', /框架合同/)
    fireEvent.change(screen.getByLabelText('合同编号'), { target: { value: created.contractNumber } })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [new File(['supplement'], uploaded.fileName, { type: uploaded.mimeType })] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const attachmentRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/attachments` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(attachmentRequest.body))).toMatchObject({ fileName: uploaded.fileName, role: 'main_contract' })
  })
  it('keeps framework contracts compact and omits incomplete commercial terms', async () => {
    const created = { ...legalContract, id: 'lc-framework', contractStructure: 'framework' as const, contractNumber: 'PO-FRAMEWORK', currency: null, quantity: null, unitPrice: null }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来单位', /上海供应商/); choose('选择合同结构', /框架合同/)
    fireEvent.change(screen.getByLabelText('合同编号'), { target: { value: 'PO-FRAMEWORK' } })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [new File(['contract'], 'PO-FRAMEWORK.pdf', { type: 'application/pdf' })] } })
    expect(screen.queryByLabelText('合同数量')).not.toBeInTheDocument(); expect(screen.queryByLabelText('账期（天）')).not.toBeInTheDocument(); expect(screen.queryByRole('table', { name: '合同其他费用' })).not.toBeInTheDocument()
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ formKind: 'legal_contract', fields: { direction: 'purchase', contractStructure: 'framework', contractNumber: 'PO-FRAMEWORK', productIds: ['prod-1'], ownEntityId: 'oe-1', contractPartyId: 'p-s' } })
  })
  it('keeps adding products to one contract and submits the ordered association', async () => {
    const created = { ...legalContract, id: 'lc-multi-product', contractStructure: 'framework' as const, contractNumber: 'PO-MULTI', productIds: ['prod-1', 'prod-2'] }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created } }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry()
    expect(screen.getByRole('combobox', { name: '选择供应产品 1' })).toHaveValue('prod-1')
    fireEvent.click(screen.getByRole('button', { name: '增加产品' }))
    fireEvent.click(screen.getByRole('combobox', { name: '选择供应产品 2' })); fireEvent.click(screen.getByRole('option', { name: /高品位铜精矿/ }))
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来单位', /上海供应商/); choose('选择合同结构', /框架合同/)
    fireEvent.change(screen.getByLabelText('合同编号'), { target: { value: created.contractNumber } })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [new File(['contract'], 'PO-MULTI.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ fields: { productIds: ['prod-1', 'prod-2'] } })
  })
  it('keeps a completed framework contract formal while showing that it has no execution basis', async () => {
    const framework = { ...legalContract, contractStructure: 'framework' as const, contractNumber: 'PO-FRAMEWORK', currency: null, quantity: null, unitPrice: null, taxRate: null, paymentDays: null, priceBasis: null, status: 'effective' as const, entryStatus: 'completed' as const, executionStatus: 'no_basis' as const }
    const frameworkMain = { id: 'doc-framework-main', fileName: 'framework.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'framework', storageKey: 'framework', linkedType: 'legal_contract', linkedId: framework.id, ownerAuthUserId: actor.authUserId, contractRevisionId: framework.revisions[0]!.id, rootDocumentId: 'doc-framework-main', version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '', createdAt: '2026-08-01T00:00:00Z' }
    const fetch = mockApi({ [`${API}/legal-contracts`]: { legalContracts: [framework] }, [`${API}/documents`]: { documents: [frameworkMain] }, [`POST ${API}/legal-contracts/${framework.id}/revisions`]: { legalContract: framework } }); render(<App />)
    await screen.findByText('预估经营毛利'); openGlobalLedger()
    expect(screen.getByText('框架合同')).toBeInTheDocument()
    expect(screen.getByText('合同正文未约定价格')).toBeInTheDocument()
    expect(screen.getByText('无执行依据')).toBeInTheDocument()
    openContractActions('PO-FRAMEWORK')
    expect(screen.getByRole('menuitem', { name: '新增独立执行依据' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '停用合同' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: '更新正式合同文件' }))
    expect(screen.getByRole('dialog', { name: '更新正式合同文件' })).toBeInTheDocument()
    expect(screen.queryByLabelText('合同数量')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('变更原因'), { target: { value: '替换盖章扫描件' } })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [new File(['framework-v2'], 'framework-v2.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ formKind: 'legal_contract', targetId: framework.id, fields: { amendmentType: 'administrative', changeReason: '替换盖章扫描件', replacesDocumentId: frameworkMain.id } })
    const submitRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/submit` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(submitRequest.body))).toMatchObject({ action: 'revise_legal_contract', attachmentBindings: [{ attachmentId: 'attachment-1', usage: 'primary_evidence' }] })
  })
  it('keeps an empty contract dataset centered inside the shared table body', async () => {
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [] } }); render(<App />)
    await screen.findByText('预估经营毛利'); openGlobalLedger()

    const table = await screen.findByRole('table', { name: '合同台账' })
    const emptyCell = within(table).getByText('暂无合同').closest('td')
    expect(emptyCell).toHaveAttribute('colspan', '9')
    expect(emptyCell).toHaveClass('trada-table-empty-state__cell')
    expect(emptyCell?.closest('tr')).toHaveClass('trada-table-empty-state')
    expect(emptyCell?.querySelector('.trada-table-empty-state__content')).toHaveTextContent('新增采购或销售合同后，可建立背靠背关系。')
  })
  it('omits the redundant contract action column and opens actions from the row', async () => {
    mockApi(); render(<App />)
    await screen.findByText('预估经营毛利'); openGlobalLedger()

    const table = screen.getByRole('table', { name: '合同台账' })
    expect(within(table).getAllByRole('columnheader')).toHaveLength(9)
    expect(within(table).queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument()
    const row = within(table).getByRole('row', { name: '打开合同 PO-001 操作' })
    expect(row).toHaveAttribute('tabindex', '0')
    fireEvent.click(row)
    expect(screen.getByRole('menu', { name: '合同 PO-001 操作' })).toBeInTheDocument()
  })
  it('keeps the associated business shared when switching the purchase and sales contract modules', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利')
    openContractEntry()
    expect(screen.getByLabelText('关联业务')).toHaveTextContent('广州客户集团 · 铜精矿 · 标准铜精矿')
    fireEvent.click(screen.getByRole('tab', { name: /销售合同/ }))
    expect(screen.getByLabelText('关联业务')).toHaveTextContent('广州客户集团 · 铜精矿 · 标准铜精矿')
    expect(screen.getAllByText('广州客户集团').length).toBeGreaterThan(0)
  })
  it('offers a controlled customer selector when an administrator edits an unbound historical business', async () => {
    mockApi({ [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, customerGroupId: null, customerGroupName: null, customerPartyId: 'p-c', customerName: '广州客户华南分公司' }] } }); render(<App />)
    await screen.findByText('预估经营毛利'); openBusinessLedger()
    fireEvent.click(getBusinessAnalysisRow())
    fireEvent.click(within(await screen.findByRole('menu', { name: '业务 TD-001 操作' })).getByRole('menuitem', { name: '编辑业务' }))
    expect(screen.getByText('历史业务未绑定集团；管理员或财务可补绑，编码不变。')).toBeInTheDocument(); expect(screen.getByRole('combobox', { name: '选择客户集团' })).toBeInTheDocument()
  })

  it('selects a customer group for an unbound historical business', async () => {
    mockApi({ [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, customerGroupId: null, customerGroupName: null, customerPartyId: 'p-c', customerName: '广州客户华南分公司' }] } }); render(<App />)
    await screen.findByText('预估经营毛利'); openBusinessLedger()
    fireEvent.click(getBusinessAnalysisRow())
    fireEvent.click(within(await screen.findByRole('menu', { name: '业务 TD-001 操作' })).getByRole('menuitem', { name: '编辑业务' }))
    fireEvent.click(screen.getByRole('combobox', { name: '选择客户集团' })); fireEvent.click(screen.getByRole('option', { name: '广州客户集团' }))
    expect(screen.getByRole('combobox', { name: '选择客户集团' })).toHaveValue('cg-1')
  })

  it('deletes an empty business from the edit modal after an explicit confirmation', async () => {
    const emptyDeal = { ...deal, currentTermsVersion: 0, terms: [] }
    const fetch = mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [emptyDeal] },
      [`DELETE ${API}/trade-deals/${emptyDeal.id}`]: { ok: true },
      [`${API}/legal-contracts`]: { legalContracts: [] },
      [`${API}/executions`]: { executions: [] },
      [`${API}/settlement-periods`]: { settlementPeriods: [] },
      [`${API}/documents`]: { documents: [] },
    })
    render(<App />)

    await screen.findByText('预估经营毛利')
    openBusinessLedger()
    fireEvent.click(getBusinessAnalysisRow())
    fireEvent.click(within(await screen.findByRole('menu', { name: '业务 TD-001 操作' })).getByRole('menuitem', { name: '编辑业务' }))
    fireEvent.click(screen.getByRole('button', { name: '删除业务' }))

    await confirmGuidedDelete('业务')

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/trade-deals/${emptyDeal.id}`, expect.objectContaining({ method: 'DELETE' })))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑业务' })).not.toBeInTheDocument())
    expect(fetch.mock.calls.filter(([input, init]) => String(input) === `${API}/trade-deals` && !init?.method)).toHaveLength(3)
  })

  it('lists protected business references without attempting destructive deletion', async () => {
    const fetch = mockApi()
    render(<App />)
    await screen.findByText('预估经营毛利')
    openBusinessLedger()
    fireEvent.click(getBusinessAnalysisRow())
    fireEvent.click(within(await screen.findByRole('menu', { name: '业务 TD-001 操作' })).getByRole('menuitem', { name: '编辑业务' }))
    fireEvent.click(screen.getByRole('button', { name: '删除业务' }))
    const dialog = await screen.findByRole('dialog', { name: '删除前处理' })
    expect(within(dialog).getByText(/PO-001/)).toBeInTheDocument()
    expect(within(dialog).getByText(/EX-001/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '删除当前业务' })).toBeDisabled()
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
  })

  it('hides stale analysis results when a new filter request fails and keeps retry explicit', async () => {
    const filteredUrl = `${API}/reporting/summary?customerGroupId=cg-1`
    const fetch = mockApi({ [filteredUrl]: new Response(JSON.stringify({ message: '分析服务暂不可用' }), { status: 503, headers: { 'content-type': 'application/json' } }) }); render(<App />)
    await screen.findByText('预估经营毛利'); fireEvent.click(screen.getByRole('button', { name: '经营看板' }));
    const analysisDetails = screen.getByText('现金占用与经营明细').closest('details')!
    fireEvent.click(within(analysisDetails).getByText('现金占用与经营明细'))
    const customerGroupFilter = within(analysisDetails).getByRole('combobox', { name: '选择客户集团' })
    fireEvent.click(customerGroupFilter); fireEvent.click(within(screen.getByRole('dialog', { name: '客户集团选择器' })).getByRole('option', { name: '广州客户集团' }))
    expect(await screen.findByText('分析服务暂不可用')).toBeInTheDocument(); expect(screen.queryByRole('heading', { name: '业务经营明细' })).not.toBeInTheDocument(); expect(customerGroupFilter).toHaveValue('cg-1')
    const analysisSummary = screen.getByRole('group', { name: '经营摘要' })
    expect(within(analysisSummary).getByText('广州客户集团')).toBeInTheDocument()
    expect(within(analysisSummary).getAllByText('读取失败')).toHaveLength(5)
    expect(within(analysisSummary).queryByText(/2026-08-02|预计峰值|已登记订单预计|服务端经营结果生成时间/)).not.toBeInTheDocument()
    fireEvent.click(within(analysisDetails).getByRole('button', { name: '重试' })); await waitFor(() => expect(fetch.mock.calls.filter(([input]) => String(input) === filteredUrl)).toHaveLength(2))
  })
  it('hides the previous analysis in the same render that a new filter is selected', async () => {
    const filteredUrl = `${API}/reporting/summary?customerGroupId=cg-1`
    let resolveFiltered!: (response: Response) => void
    const pendingResponse = new Promise<Response>((resolve) => { resolveFiltered = resolve })
    mockApi({ [filteredUrl]: () => pendingResponse }); render(<App />)
    await screen.findByText('预估经营毛利'); fireEvent.click(screen.getByRole('button', { name: '经营看板' }));
    const analysisDetails = screen.getByText('现金占用与经营明细').closest('details')!
    fireEvent.click(within(analysisDetails).getByText('现金占用与经营明细'))
    const customerGroupFilter = within(analysisDetails).getByRole('combobox', { name: '选择客户集团' })
    fireEvent.click(customerGroupFilter); fireEvent.click(within(screen.getByRole('dialog', { name: '客户集团选择器' })).getByRole('option', { name: '广州客户集团' }))
    expect(screen.getByText('正在更新经营分析…')).toBeInTheDocument(); expect(screen.queryByRole('heading', { name: '业务经营明细' })).not.toBeInTheDocument()
    resolveFiltered(new Response(JSON.stringify({ summary: reportingSummary }), { status: 200, headers: { 'content-type': 'application/json' } }))
    expect(await screen.findByRole('heading', { name: '业务经营明细' })).toBeInTheDocument()
  })
  it('provides a contract-center loop and multi-role Party editing', async () => {
    const contractWithoutDirectCosts = { ...effectivePurchaseContract, directCosts: [], revisions: effectivePurchaseContract.revisions.map((revision) => ({ ...revision, directCosts: [] })) }
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [contractWithoutDirectCosts] } }); render(<App />); await screen.findByText('预估经营毛利')
    openGlobalLedger()
    expect(await screen.findByRole('heading', { name: '合同台账', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '合同台账' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '合同台账' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '明细台账' })).not.toBeInTheDocument()
    expect(screen.getByText('完整合同')).toBeInTheDocument()
    expect(screen.getByText('可执行')).toBeInTheDocument()
    expect(screen.getByText('资料链 · 合同 v1 · 0 份资料')).toBeInTheDocument()
    openContractActions()
    fireEvent.click(screen.getByRole('menuitem', { name: '编辑正式合同' }))
    expect(await screen.findByRole('heading', { name: '编辑正式合同' })).toBeInTheDocument()
    expect(screen.getByLabelText('合同编号')).toHaveValue('PO-001')
    expect(screen.queryByLabelText('合同单价')).not.toBeInTheDocument()
    expect(screen.getByText(/价格、数量、税率、账期或交付方式请通过执行依据维护/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
    fireEvent.click(screen.getByRole('tab', { name: /往来单位/ }))
    const supplierRow = screen.getByRole('row', { name: /上海供应商/ })
    expect(within(supplierRow).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['上海供应商未填写税号', '供应商', '—', '—', '启用', '编辑删除'])
    fireEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]!)
    expect(await screen.findByRole('heading', { name: '编辑往来单位' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '供应商' })).toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: '客户' }))
    expect(screen.getByRole('checkbox', { name: '客户' })).toBeChecked()
  })
  it('deletes draft and formal contracts only after explicit confirmation while retaining archive', async () => {
    const fetch = mockApi({ [`${API}/executions`]: { executions: [] }, [`DELETE ${API}/legal-contracts/${legalContract.id}`]: { ok: true } })
    const firstRender = render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    openContractActions()
    expect(screen.getByRole('menuitem', { name: '编辑合同草稿' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: '删除合同' }))
    await confirmGuidedDelete('合同')
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/legal-contracts/${legalContract.id}`, expect.objectContaining({ method: 'DELETE' })))
    await waitFor(() => expect(fetch.mock.calls.filter(([input, init]) => String(input) === `${API}/legal-contracts` && !init?.method)).toHaveLength(3))
    firstRender.unmount()
    cleanup()

    const effective = effectivePurchaseContract
    const effectiveFetch = mockApi({ [`${API}/executions`]: { executions: [] }, [`${API}/legal-contracts`]: { legalContracts: [effective] }, [`DELETE ${API}/legal-contracts/${effective.id}`]: { ok: true } })
    render(<App />)
    await screen.findByRole('table', { name: '合同台账' })
    const effectiveMenu = openContractActions()
    expect(within(effectiveMenu).getByRole('menuitem', { name: '归档合同' })).toBeInTheDocument()
    fireEvent.click(within(effectiveMenu).getByRole('menuitem', { name: '删除合同' }))
    await confirmGuidedDelete('合同')
    await waitFor(() => expect(effectiveFetch).toHaveBeenCalledWith(`${API}/legal-contracts/${effective.id}`, expect.objectContaining({ method: 'DELETE' })))
  })
  it('edits draft contracts and archives effective contracts without deleting history', async () => {
    const updatedDraft = { ...legalContract, contractNumber: 'PO-001-EDITED' }
    const draftFetch = mockApi({
      [`PATCH ${API}/legal-contracts/${legalContract.id}`]: { legalContract: updatedDraft },
    })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    const contractTable = screen.getByRole('table', { name: '合同台账' })
    expect(within(contractTable).queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument()
    const contractRow = within(contractTable).getByRole('row', { name: '打开合同 PO-001 操作' })
    expect(contractRow).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(contractRow, { key: 'Enter' })
    fireEvent.click(within(screen.getByRole('menu', { name: '合同 PO-001 操作' })).getByRole('menuitem', { name: '编辑合同草稿' }))
    expect(await screen.findByRole('heading', { name: '编辑合同草稿' })).toBeInTheDocument()
    expect(screen.getByLabelText('合同编号')).toHaveValue('PO-001')
    expect(screen.getByLabelText('合同数量')).toHaveValue('100.000')
    fireEvent.change(screen.getByLabelText('合同编号'), { target: { value: 'PO-001-EDITED' } })
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(draftFetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const draftRequest = draftFetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(draftRequest.body))).toMatchObject({ formKind: 'legal_contract', targetId: legalContract.id, fields: { contractNumber: 'PO-001-EDITED', quantity: '100.000', quantityUnit: '吨' } })
    const submitRequest = draftFetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/submit` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(submitRequest.body))).toMatchObject({ action: 'update_legal_contract' })

    cleanup()
    const effective = effectivePurchaseContract
    const archiveFetch = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [effective] },
      [`POST ${API}/legal-contracts/${effective.id}/deactivate`]: { legalContract: { ...effective, status: 'archived' } },
    })
    render(<App />)
    await screen.findByRole('table', { name: '合同台账' })
    const menu = openContractActions()
    expect(within(menu).getByRole('menuitem', { name: '编辑正式合同' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '新增独立执行依据' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '从指定日期调整价格' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '登记终止 / 解约' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '登记合同额外金额' })).toBeInTheDocument()
    fireEvent.click(within(menu).getByRole('menuitem', { name: '归档合同' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认归档合同' })
    expect(within(confirmDialog).getByText(/合同、修订、订单和对账历史会完整保留/)).toBeInTheDocument()
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '确认归档' }))
    await waitFor(() => expect(archiveFetch).toHaveBeenCalledWith(`${API}/legal-contracts/${effective.id}/deactivate`, expect.objectContaining({ method: 'POST' })))
    await waitFor(() => expect(archiveFetch.mock.calls.filter(([input, init]) => String(input) === `${API}/legal-contracts` && !init?.method)).toHaveLength(2))

    cleanup()
    const archived = { ...effective, status: 'archived' as const }
    const restoreFetch = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [archived] },
      [`POST ${API}/legal-contracts/${effective.id}/activate`]: { legalContract: effective },
    })
    render(<App />)
    await screen.findByRole('table', { name: '合同台账' })
    const archivedMenu = openContractActions()
    expect(within(archivedMenu).getByText(/已归档/)).toBeInTheDocument()
    expect(within(archivedMenu).queryByRole('menuitem', { name: '新增独立执行依据' })).not.toBeInTheDocument()
    expect(within(archivedMenu).queryByRole('menuitem', { name: '从指定日期调整价格' })).not.toBeInTheDocument()
    fireEvent.click(within(archivedMenu).getByRole('menuitem', { name: '恢复归档合同' }))
    const restoreDialog = await screen.findByRole('dialog', { name: '确认恢复归档合同' })
    fireEvent.click(within(restoreDialog).getByRole('button', { name: '确认恢复' }))
    await waitFor(() => expect(restoreFetch).toHaveBeenCalledWith(`${API}/legal-contracts/${effective.id}/activate`, expect.objectContaining({ method: 'POST' })))
  })
  it('creates an explicit back-to-back relationship from the contract ledger', async () => {
    const fetch = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [legalContract, saleContract] },
      [`POST ${API}/contract-links`]: { contractLink: { id: 'cl-1', dealId: deal.id, purchaseContractId: legalContract.id, saleContractId: saleContract.id, createdByAuthUserId: actor.authUserId, createdAt: '2026-08-20T00:00:00Z' } },
    })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    const menu = openContractActions()
    fireEvent.click(within(menu).getByRole('menuitem', { name: '建立背靠背关系' }))
    expect(await screen.findByRole('heading', { name: '建立背靠背关系' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择关联销售合同' }))
    fireEvent.click(screen.getByRole('option', { name: /SO-001/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/contract-links`, expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ purchaseContractId: legalContract.id, saleContractId: saleContract.id }),
    })))
  })
  it('groups the contract ledger by customer, product, own entity, or many-to-many back-to-back relationships', async () => {
    const purchaseTwo = { ...legalContract, id: 'lc-purchase-2', contractNumber: 'PO-002', revisions: [{ ...legalContract.revisions[0], id: 'lcr-purchase-2', contractId: 'lc-purchase-2', contractNumber: 'PO-002' }] }
    const saleTwo = { ...saleContract, id: 'lc-sale-2', contractNumber: 'SO-002', revisions: [{ ...saleContract.revisions[0], id: 'lcr-sale-2', contractId: 'lc-sale-2', contractNumber: 'SO-002' }] }
    const links = [
      { id: 'cl-1', dealId: deal.id, purchaseContractId: legalContract.id, saleContractId: saleContract.id, createdByAuthUserId: actor.authUserId, createdAt: '' },
      { id: 'cl-2', dealId: deal.id, purchaseContractId: purchaseTwo.id, saleContractId: saleContract.id, createdByAuthUserId: actor.authUserId, createdAt: '' },
      { id: 'cl-3', dealId: deal.id, purchaseContractId: legalContract.id, saleContractId: saleTwo.id, createdByAuthUserId: actor.authUserId, createdAt: '' },
    ]
    mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [legalContract, purchaseTwo, saleContract, saleTwo] },
      [`${API}/contract-links`]: { contractLinks: links },
    })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    await screen.findByRole('heading', { name: '合同台账', level: 2 })
    expect(screen.getByRole('table', { name: '合同台账' })).toBeInTheDocument()

    const groupSelect = screen.getByRole('combobox', { name: '选择分组方式' })
    fireEvent.click(groupSelect); fireEvent.click(screen.getByRole('option', { name: '按客户分组' }))
    expect(screen.getByRole('button', { name: '收起广州客户集团分组' })).toHaveTextContent('4 份合同')
    fireEvent.click(groupSelect); fireEvent.click(screen.getByRole('option', { name: '按产品分组' }))
    expect(screen.getByRole('button', { name: '收起标准铜精矿分组' })).toHaveTextContent('4 份合同')
    fireEvent.click(groupSelect); fireEvent.click(screen.getByRole('option', { name: '按我方主体分组' }))
    expect(screen.getByRole('button', { name: '收起上海自营分组' })).toHaveTextContent('4 份合同')
    fireEvent.click(groupSelect); fireEvent.click(screen.getByRole('option', { name: '按背靠背关系分组' }))

    const table = screen.getByRole('table', { name: '合同台账' })
    expect(screen.getByRole('button', { name: '收起PO-001 ↔ SO-001分组' })).toHaveTextContent('2 份合同')
    expect(screen.getByRole('button', { name: '收起PO-002 ↔ SO-001分组' })).toHaveTextContent('2 份合同')
    expect(screen.getByRole('button', { name: '收起PO-001 ↔ SO-002分组' })).toHaveTextContent('2 份合同')
    expect(within(table).getAllByRole('row', { name: '打开合同 PO-001 操作' })).toHaveLength(2)
    expect(within(table).getAllByRole('row', { name: '打开合同 SO-001 操作' })).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: '收起PO-001 ↔ SO-001分组' }))
    expect(screen.getByRole('button', { name: '展开PO-001 ↔ SO-001分组' })).toHaveAttribute('aria-expanded', 'false')
    expect(within(table).getAllByRole('row', { name: '打开合同 PO-001 操作' })).toHaveLength(1)
    expect(within(table).getAllByRole('row', { name: '打开合同 SO-001 操作' })).toHaveLength(1)
  })
  it('visualizes execution prices and keeps estimated other costs on the relationship ledger', async () => {
    const link = { id: 'cl-calendar', dealId: deal.id, purchaseContractId: effectivePurchaseContract.id, saleContractId: effectiveSaleContract.id, createdByAuthUserId: actor.authUserId, createdAt: '2026-08-01T00:00:00Z' }
    const calendarPurchaseContract = { ...effectivePurchaseContract, executionBases: [{ ...purchaseBasis, priceIntervals: [...purchaseBasis.priceIntervals, { ...purchaseBasis.priceIntervals[0], id: 'price-purchase-draft', unitPrice: '999.000000', entryStatus: 'draft' as const, changeReason: '待确认草稿价' }] }] }
    const otherCost = { id: 'cost-1', contractLinkId: link.id, dealId: deal.id, purchaseContractId: effectivePurchaseContract.id, saleContractId: effectiveSaleContract.id, costType: 'freight' as const, label: '8 月干线运费', currency: 'CNY' as const, periodStart: '2026-08-01', periodEnd: '2026-08-31', expectedPaymentDate: '2026-09-10', notes: '', estimatedAmount: '28000.00', actualAmount: '0.00', offsetAmount: '0.00', effectiveAmount: '28000.00', varianceAmount: null, status: 'estimated' as const, entries: [{ id: 'entry-1', costItemId: 'cost-1', entryType: 'estimate' as const, amount: '28000.00', occurredOn: '2026-08-05', evidenceDocumentId: null, notes: '', createdByAuthUserId: actor.authUserId, createdAt: '2026-08-05T00:00:00Z' }], createdByAuthUserId: actor.authUserId, createdAt: '2026-08-05T00:00:00Z', updatedAt: '2026-08-05T00:00:00Z' }
    const reconciledZeroCost = { ...otherCost, id: 'cost-zero', label: '免收短驳费', estimatedAmount: '500.00', actualAmount: '0.00', offsetAmount: '500.00', effectiveAmount: '0.00', varianceAmount: '-500.00', status: 'reconciled' as const, entries: [{ ...otherCost.entries[0], id: 'entry-zero-estimate', costItemId: 'cost-zero', amount: '500.00' }, { ...otherCost.entries[0], id: 'entry-zero-actual', costItemId: 'cost-zero', entryType: 'actual' as const, amount: '0.00', evidenceDocumentId: 'doc-zero' }, { ...otherCost.entries[0], id: 'entry-zero-offset', costItemId: 'cost-zero', entryType: 'offset' as const, amount: '500.00', evidenceDocumentId: 'doc-zero' }] }
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [calendarPurchaseContract, effectiveSaleContract] }, [`${API}/contract-links`]: { contractLinks: [link] }, [`${API}/other-costs`]: { otherCosts: [otherCost, reconciledZeroCost] } })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    await screen.findByRole('heading', { name: '合同台账', level: 2 })
    fireEvent.click(within(screen.getByRole('table', { name: '合同台账' })).getAllByRole('button', { name: '进入业务' })[0]!)
    fireEvent.click(screen.getByRole('button', { name: '价格时间轴' }))
    expect(screen.getByRole('heading', { name: '标准铜精矿 · PO-001 ↔ SO-001' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '合同执行价格时间轴' })).toBeInTheDocument()
    expect(screen.getByText('横轴为日期，色块表示价格生效区间；这不是订单进度或排期。')).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '所选价格区间详情' })).toHaveTextContent('PO-Q-001')
    expect(screen.queryByText(/999\.00/)).not.toBeInTheDocument()
    const costLedger = screen.getByRole('table', { name: '背靠背关系其他成本' })
    expect(within(costLedger).getByText('8 月干线运费')).toBeInTheDocument()
    expect(within(costLedger).getAllByText('¥28,000.00')).toHaveLength(2)
    expect(within(costLedger).getByText('预估待对账')).toBeInTheDocument()
    expect(within(within(costLedger).getByRole('row', { name: /免收短驳费/ })).getAllByText('¥0.00')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '追加其他成本' }))
    expect(screen.getByRole('dialog', { name: '追加其他成本' })).toHaveTextContent('费用归属当前背靠背关系，不写入采购或销售合同条款')
    fireEvent.click(screen.getByRole('button', { name: '保存并离开' }))
    fireEvent.click(screen.getByRole('button', { name: '登记实际并冲抵' }))
    expect(screen.getByRole('dialog', { name: '登记实际成本并冲抵预估' })).toHaveTextContent('历史流水不会被覆盖')
  })
  it('lists orders that prevent removing a back-to-back relationship', async () => {
    const link = { id: 'cl-used', dealId: deal.id, purchaseContractId: legalContract.id, saleContractId: saleContract.id, createdByAuthUserId: actor.authUserId, createdAt: '2026-08-20T00:00:00Z' }
    const fetch = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [legalContract, saleContract] },
      [`${API}/contract-links`]: { contractLinks: [link] },
      [`DELETE ${API}/contract-links/${link.id}`]: new Response(JSON.stringify({ message: '该背靠背关系已有订单执行记录，不能解除' }), { status: 409, headers: { 'content-type': 'application/json' } }),
    })
    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    const menu = openContractActions()
    fireEvent.click(within(menu).getByRole('menuitem', { name: '解除关系' }))
    const resolution = await screen.findByRole('dialog', { name: '删除前处理' })
    expect(within(resolution).getByText(/EX-001/)).toBeInTheDocument()
    expect(within(resolution).getByRole('button', { name: '解除当前背靠背关系' })).toBeDisabled()
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
    fireEvent.click(within(resolution).getByRole('button', { name: '查看 / 编辑当前记录' }))
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('contracts')
  })
  it('re-uploads and re-recognizes an existing contract before saving a new revision', async () => {
    const recognition = minimalRecognition('PO-001-RECOGNIZED')
    const revised = { ...effectivePurchaseContract, contractNumber: 'PO-001-RECOGNIZED', currentRevision: 2 }
    const fetch = mockApi({ [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract] }, [`POST ${API}/contract-recognitions`]: { recognition }, [`POST ${API}/legal-contracts/${legalContract.id}/revisions`]: { legalContract: revised } })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    openContractActions()
    fireEvent.click(screen.getByRole('menuitem', { name: '编辑正式合同' }))

    const source = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'replacement.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [source] } })
    expect(await screen.findByText('重新识别完成 · 1 个字段')).toBeInTheDocument()
    const recognizedContractNumber = screen.getByLabelText('识别结果：合同编号')
    fireEvent.change(recognizedContractNumber, { target: { value: 'PO-001-MANUALLY-CORRECTED' } })
    fireEvent.click(screen.getByRole('button', { name: '填入识别结果' }))
    expect(screen.getByLabelText('合同编号')).toHaveValue('PO-001-MANUALLY-CORRECTED')
    expect(screen.getByRole('combobox', { name: '选择修订类型' })).toHaveValue('content_update')
    fireEvent.change(screen.getByLabelText('修订原因'), { target: { value: '重新上传并核对识别内容' } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.filter(([input, init]) => String(input) === `${API}/input-drafts/draft-1` && init?.method === 'PATCH').at(-1)![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ fields: { amendmentType: 'content_update', contractNumber: 'PO-001-MANUALLY-CORRECTED', changeReason: '重新上传并核对识别内容' } })
    const submitRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/submit` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(submitRequest.body))).toMatchObject({ action: 'revise_legal_contract' })
  })
  it('deletes a draft contract only after the permanent-delete confirmation', async () => {
    const fetch = mockApi({ [`${API}/executions`]: { executions: [] }, [`DELETE ${API}/legal-contracts/${legalContract.id}`]: {} })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger()
    openContractActions()
    fireEvent.click(screen.getByRole('menuitem', { name: '删除合同' }))
    await confirmGuidedDelete('合同')
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/legal-contracts/${legalContract.id}`, expect.objectContaining({ method: 'DELETE' })))
    await waitFor(() => expect(fetch.mock.calls.filter(([input, init]) => String(input) === `${API}/legal-contracts` && !init?.method)).toHaveLength(3))
  })
  it('shows which contract revision each quotation supports', async () => {
    const quotation = { id: 'doc-quote', fileName: 'quotation-v2.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'quote', storageKey: 'quote', linkedType: 'legal_contract', linkedId: legalContract.id, ownerAuthUserId: actor.authUserId, contractRevisionId: legalContract.revisions[0]!.id, rootDocumentId: 'doc-quote', version: 1, isCurrent: true, documentKind: 'quotation', changeReason: '报价调整', createdAt: '2026-08-01T00:00:00Z' }
    mockApi({ [`${API}/documents`]: { documents: [quotation] } }); render(<App />); await screen.findByText('预估经营毛利'); openGlobalLedger()
    fireEvent.click(screen.getByText('资料链 · 合同 v1 · 1 份资料'))
    expect(screen.getByText(/v1 · 初始/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '报价单 · 关联合同 v1 · quotation-v2.pdf（当前）' })).toBeInTheDocument()
  })
  it('keeps sale contract legal revisions separate from customer and pricing changes', async () => {
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [effectiveSaleContract] } }); render(<App />); await screen.findByText('预估经营毛利')
    openGlobalLedger(); openContractActions('SO-001'); fireEvent.click(screen.getByRole('menuitem', { name: '编辑正式合同' }))
    expect(await screen.findByText(/终止或解约请登记法律事件/)).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择客户往来单位' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('合同单价')).not.toBeInTheDocument()
  })
  it('shows customer groups as rollups and customer legal entities as parties', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利'); fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
    expect(screen.getByRole('heading', { name: '资料中心', level: 2 })).toBeInTheDocument()
    expect(screen.getAllByRole('tab')).toHaveLength(5)
    expect(screen.getByRole('tab', { name: /客户集团/ })).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('客户集团1')
    fireEvent.keyDown(screen.getByRole('tab', { name: /客户集团/ }), { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: /往来单位/ })).toHaveAttribute('tabindex', '0')
    fireEvent.click(screen.getByRole('tab', { name: /自有主体/ })); expect(screen.getByText('上海自有贸易有限公司')).toBeInTheDocument(); expect(screen.getByRole('button', { name: '新增主体' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /客户集团/ })); const groupTable = screen.getByRole('table', { name: '客户集团' }); const groupRow = within(groupTable).getByRole('row', { name: /广州客户集团/ }); expect(groupRow).toHaveTextContent('1 个'); expect(groupRow).toHaveTextContent('1 笔'); expect(screen.getByRole('button', { name: '新增客户集团' })).toBeInTheDocument()
    fireEvent.click(within(groupRow).getByRole('button', { name: '编辑' })); const editDialog = await screen.findByRole('dialog', { name: '编辑客户集团' }); expect(within(editDialog).getByText('客户集团仅用于归总')).toBeInTheDocument(); fireEvent.click(within(editDialog).getByRole('button', { name: '关闭弹窗' }))
    fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); const partyRow = screen.getByRole('row', { name: /广州客户华南分公司/ }); expect(partyRow).toHaveTextContent('91440100TITLE'); expect(partyRow).toHaveTextContent('广州客户集团')
    fireEvent.click(screen.getByRole('tab', { name: /品类/ })); expect(screen.getByText('铜精矿')).toBeInTheDocument(); expect(screen.getAllByText('1', { selector: 'td' }).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: /产品信息/ })); expect(screen.getByText('CU-001')).toBeInTheDocument(); expect(screen.getByText('Cu 25%')).toBeInTheDocument()
  })
  it('opens group cleanup from the business map and includes historical title references', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&customerGroup=cg-1&layout=tree')
    mockApi({ [`${API}/customer-titles`]: { customerTitles: [{ id: 'title-old', customerPartyId: 'p-c', name: '历史客户抬头一', status: 'active' }] } })
    render(<App />)
    const remove = await screen.findByRole('button', { name: '删除客户集团' })
    expect(remove).toHaveClass('danger-button')
    expect(remove.closest('footer')).toHaveAttribute('aria-label', '范围管理操作')
    expect(remove.closest('header')).toBeNull()
    const create = screen.getByRole('button', { name: '新建业务组' })
    expect(create).toHaveClass('secondary-button')
    expect(create.closest('.page-actions')).not.toBeNull()
    fireEvent.click(remove)
    const dialog = await screen.findByRole('dialog', { name: '删除前处理' })
    await waitFor(() => expect(within(dialog).queryByText('正在核对关联记录')).not.toBeInTheDocument())
    const party = within(dialog).getByText(/往来单位：/).closest('li')!
    fireEvent.click(within(party).getByRole('button', { name: '处理关联' }))
    expect(within(dialog).getByText('历史客户抬头：历史客户抬头一')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '删除当前往来单位' })).toBeDisabled()
  })
  it('deletes an unused master-data record after confirmation', async () => {
    const unusedProduct = { id: 'prod-unused', code: 'PRD-000099', name: '未使用产品', categoryId: 'cat-1', specification: null, status: 'active' as const, createdAt: '', updatedAt: '' }
    const fetch = mockApi({
      [`${API}/products`]: { products: [{ id: 'prod-1', code: 'CU-001', name: '标准铜精矿', categoryId: 'cat-1', specification: 'Cu 25%', status: 'active', createdAt: '', updatedAt: '' }, unusedProduct] },
      [`DELETE ${API}/products/${unusedProduct.id}`]: { ok: true },
    })
    render(<App />)

    await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
    fireEvent.click(screen.getByRole('tab', { name: /产品信息/ }))
    const row = screen.getByRole('row', { name: /未使用产品/ })
    fireEvent.click(within(row).getByRole('button', { name: '删除' }))
    await confirmGuidedDelete('产品')

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/products/${unusedProduct.id}`, expect.objectContaining({ method: 'DELETE' })))
  })
  it('creates a customer party under the locked deal group and selects it', async () => {
    const createdParty = { id: 'p-new', name: '广州客户电商事业部', taxId: null, customerGroupId: 'cg-1', customerGroupName: '广州客户集团', roles: ['customer'], contactName: null, contactPhone: null, status: 'active' as const, createdAt: '', updatedAt: '' }
    const fetch = mockApi({ [`POST ${API}/parties`]: { party: createdParty } }); render(<App />); await screen.findByText('预估经营毛利'); openContractEntry(); fireEvent.click(screen.getByRole('tab', { name: /销售合同/ }))
    expect(screen.getByLabelText('客户集团')).toHaveTextContent('广州客户集团')
    fireEvent.click(screen.getByRole('combobox', { name: '选择客户往来单位' })); fireEvent.click(screen.getByRole('button', { name: '为当前集团新增客户往来单位' }))
    const inlineEditor = screen.getByRole('dialog', { name: '新建客户' })
    fireEvent.change(within(inlineEditor).getByLabelText('单位名称'), { target: { value: createdParty.name } }); fireEvent.click(within(inlineEditor).getByRole('button', { name: '保存往来单位' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties`, expect.objectContaining({ method: 'POST' }))); const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/parties` && init?.method === 'POST')![1]!; expect(JSON.parse(String(request.body))).toEqual({ name: createdParty.name, roles: ['customer'], customerGroupId: 'cg-1' }); await waitFor(() => expect(screen.getByRole('combobox', { name: '选择客户往来单位' })).toHaveValue(createdParty.id))
  })
  it('lets a sales user add a supplier from the purchase contract party dropdown', async () => {
    const salesActor = { ...actor, authUserId: 'u-sales', displayName: '李子钊', role: 'sales' as const }
    const defaultBootstrap = responses[`${API}/bootstrap`] as { capabilities: Record<string, boolean>; [key: string]: unknown }
    const salesCapabilities = { ...defaultBootstrap.capabilities, manageMasterData: false, assignDealOwners: false, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: false }
    const createdParty = { id: 'p-new-supplier', name: '新供应商', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['supplier'], contactName: null, contactPhone: null, status: 'active' as const, createdAt: '', updatedAt: '' }
    mockApi({ [`${API}/bootstrap`]: { ...defaultBootstrap, actor: salesActor, capabilities: salesCapabilities }, [`POST ${API}/parties`]: { party: createdParty } })
    render(<App />)
    expect((await screen.findAllByRole('heading', { name: '业务地图' })).length).toBeGreaterThan(0)
    openGlobalLedger()
    openContractEntry()
    selectContractBusiness()
    fireEvent.click(screen.getByRole('combobox', { name: '选择供应商往来单位' }))
    fireEvent.click(screen.getByRole('button', { name: '新增供应商往来单位' }))
    const editor = screen.getByRole('dialog', { name: '新建供应商' })
    fireEvent.change(within(editor).getByLabelText('单位名称'), { target: { value: createdParty.name } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存往来单位' }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择供应商往来单位' })).toHaveValue(createdParty.id))
  })
  it('hides every party-create entry when the user override denies that capability', async () => {
    const salesActor = { ...actor, authUserId: 'u-sales', displayName: '李子钊', role: 'sales' as const }
    const defaultBootstrap = responses[`${API}/bootstrap`] as { capabilities: Record<string, boolean>; [key: string]: unknown }
    const salesCapabilities = {
      ...defaultBootstrap.capabilities,
      manageMasterData: false,
      createParties: false,
      assignDealOwners: false,
      settle: false,
      rebuildReporting: false,
      viewAudit: false,
      globalReporting: false,
    }
    mockApi({ [`${API}/bootstrap`]: { ...defaultBootstrap, actor: salesActor, capabilities: salesCapabilities } })
    render(<App />)
    expect((await screen.findAllByRole('heading', { name: '业务地图' })).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
    fireEvent.click(screen.getByRole('tab', { name: /往来单位/ }))
    expect(screen.queryByRole('button', { name: '新增往来单位' })).not.toBeInTheDocument()

    openGlobalLedger()
    openContractEntry()
    selectContractBusiness()
    fireEvent.click(screen.getByRole('combobox', { name: '选择供应商往来单位' }))
    expect(screen.queryByRole('button', { name: '新增供应商往来单位' })).not.toBeInTheDocument()
  })
  it('ignores an in-flight recognition result after switching contract direction', async () => {
    const recognized = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
    const recognition = { dealId: deal.id, direction: 'purchase' as const, fields: { contractNumber: recognized('PO-LATE'), orderReference: recognized(null), ownEntityName: recognized(null), ownEntityTaxId: recognized(null), counterpartyName: recognized(null), counterpartyTaxId: recognized(null), signedDate: recognized(null), effectiveDate: recognized(null), expiryDate: recognized(null), currency: recognized(null), quantity: recognized(null), unitPrice: recognized(null), taxBasis: recognized(null), taxRate: recognized(null), priceBasis: recognized(null), paymentDays: recognized(null), executionStartDate: recognized(null), executionEndDate: recognized(null) }, directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus', matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const } }
    let resolveRecognition!: (response: Response) => void
    const pendingRecognition = new Promise<Response>((resolve) => { resolveRecognition = resolve })
    mockApi({ [`POST ${API}/contract-recognitions`]: () => pendingRecognition }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry(); uploadContractForRecognition()
    await screen.findByText(/附件资料 · 1 份已保存/)
    fireEvent.click(screen.getByRole('tab', { name: /销售合同/ }))
    resolveRecognition(new Response(JSON.stringify({ recognition }), { status: 200, headers: { 'content-type': 'application/json' } }))
    await waitFor(() => expect(screen.getByRole('tab', { name: /销售合同/ })).toHaveAttribute('aria-selected', 'true'))
    fireEvent.click(screen.getByRole('tab', { name: /采购合同/ }))
    expect(screen.queryByText(/识别结果 ·/)).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '全部填入' })).not.toBeInTheDocument()
  })
  it('ignores an in-flight recognition result after closing and reopening the contract workflow', async () => {
    const recognized = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
    const recognition = { dealId: deal.id, direction: 'purchase' as const, fields: { contractNumber: recognized('PO-CLOSED'), orderReference: recognized(null), ownEntityName: recognized(null), ownEntityTaxId: recognized(null), counterpartyName: recognized(null), counterpartyTaxId: recognized(null), signedDate: recognized(null), effectiveDate: recognized(null), expiryDate: recognized(null), currency: recognized(null), quantity: recognized(null), unitPrice: recognized(null), taxBasis: recognized(null), taxRate: recognized(null), priceBasis: recognized(null), paymentDays: recognized(null), executionStartDate: recognized(null), executionEndDate: recognized(null) }, directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus', matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const } }
    let resolveRecognition!: (response: Response) => void
    const pendingRecognition = new Promise<Response>((resolve) => { resolveRecognition = resolve })
    mockApi({ [`POST ${API}/contract-recognitions`]: () => pendingRecognition }); render(<App />)
    await screen.findByText('预估经营毛利'); openContractEntry(); uploadContractForRecognition(); fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    const leaveConfirmation = await screen.findByRole('dialog', { name: '保存字段并离开？' })
    fireEvent.click(within(leaveConfirmation).getByRole('button', { name: '保存字段并离开' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新增一份合同' })).not.toBeInTheDocument())
    openContractEntry()
    await screen.findByRole('heading', { name: '新增一份合同' })
    await act(async () => {
      resolveRecognition(new Response(JSON.stringify({ recognition }), { status: 200, headers: { 'content-type': 'application/json' } }))
      await pendingRecognition
    })
    expect(screen.queryByText(/识别结果 ·/)).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '全部填入' })).not.toBeInTheDocument()
  })
  it('renders a 401 as a PassAuth redirect and 403 as a durable access denial', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ message: '请先登录 PassAuth' }, 401))); const first = render(<App />); expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument(); first.unmount()
    vi.stubGlobal('fetch', vi.fn(() => json({ message: 'Richer 本地账号不存在或已停用' }, 403))); render(<App />); expect(await screen.findByText('暂无 Richer 访问权限')).toBeInTheDocument()
  })
  it('organizes Richer around the PRD business loop instead of separate object pages', async () => {
    mockApi(); render(<App />); await screen.findByRole('heading', { name: '经营结果' })
    expect(screen.getByRole('button', { name: '经营看板' })).toBeInTheDocument()
    expect(navButton('业务地图')).toBeInTheDocument()
    expect(navButton('全局台账')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '执行单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '运费分析' })).not.toBeInTheDocument()
    openGlobalLedger('订单')
    expect(screen.getByRole('tab', { name: '订单' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: '运费与成本分摊' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '快照预估毛利' })).toBeInTheDocument()
    openOrderEntry(); expect(await screen.findByRole('heading', { name: '登记订单' })).toBeInTheDocument(); expect(screen.getByText('采购执行依据')).toBeInTheDocument(); expect(screen.getByText('销售执行依据')).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: '保存并离开' }))
    fireEvent.click(screen.getByRole('button', { name: '经营看板' }))
    expect((await screen.findAllByText('预估收入')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('预估采购成本').length).toBeGreaterThan(0)
    openGlobalLedger('对账')
    expect(await screen.findByRole('heading', { name: '上下游对账规则' })).toBeInTheDocument()
    expect(screen.getByText('逐行确认后锁定期间；更正需先重开。').closest('.state-block')).toBeNull()
  })
  it('gives the boss a decision cockpit with business health and explicit cash coverage', async () => {
    mockApi(); render(<App />)
    expect(await screen.findByRole('heading', { name: '经营看板' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /操盘负责人/ })).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '经营结果' })).toBeInTheDocument()
    const attention = screen.getByRole('table', { name: '需关注业务' })
    expect(within(attention).getByRole('columnheader', { name: '需要处理' })).toBeInTheDocument()
    expect(within(attention).getByRole('columnheader', { name: '预计毛利' })).toBeInTheDocument()
    expect(within(attention).getByRole('columnheader', { name: '最大现金占用' })).toBeInTheDocument()
    expect(within(attention).getByRole('button', { name: '进入业务' })).toBeInTheDocument()
    expect(screen.getByText('预估经营毛利')).toBeInTheDocument()
    expect(screen.getByText('预计最大现金占用')).toBeInTheDocument()
    expect(screen.getByText('现金数据不完整')).toBeInTheDocument()
    expect(screen.getByText('部分付款或回款日期尚未补齐，现金占用仅供参考。')).toBeInTheDocument()
    expect(screen.queryByText('待配置')).not.toBeInTheDocument()
    expect(screen.queryByText('资金成本')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重建快照' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Asia\/Shanghai|非银行余额|预估快照/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('查看分析明细'))
    expect(screen.getByRole('figure', { name: '客户经营毛利对比' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /CNY \/ 吨 单位经营毛利/ })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /CNY 预计现金占用/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '订单毛利趋势' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '单位经营毛利趋势明细' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '现金占用时间线明细' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '最大现金占用构成' })).toHaveTextContent('采购付款')
    expect(screen.getByText('运费未记录预计支付日期，未进入现金峰值计算。')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '现金占用排除项目' })).toHaveTextContent('运费未记录预计支付日期')
  })
  it('keeps mixed-currency or incomplete profit unknown in the visible summary', async () => {
    mockApi({
      [`${API}/reporting/summary`]: {
        summary: { ...reportingSummary, currency: 'MIXED', estimatedContributionMarginAmount: null, estimatedContributionMarginRate: null },
      },
    })
    render(<App />)
    const summary = await screen.findByRole('group', { name: '经营摘要' })
    expect(summary).toHaveTextContent('预估经营毛利待核对')
    expect(summary).toHaveTextContent('多币种不可汇总')
    expect(within(summary).queryByText(/0\.00.*MIXED/)).not.toBeInTheDocument()
  })
  it('shows contract extra amounts separately in profit, reconciliation, and cash evidence', async () => {
    const amountItem = { id: 'amount-ui', contractId: effectivePurchaseContract.id, legalEventId: null, executionId: null, settlementPeriodId: null, amountType: 'penalty' as const, financialEffect: 'increase_payable' as const, amount: '200.00', currency: 'CNY' as const, occurredOn: '2026-08-01', expectedPaymentDate: '2026-08-01', status: 'confirmed' as const, reason: '逾期违约金', notes: '', evidenceDocumentId: null, createdByAuthUserId: actor.authUserId, createdAt: '2026-08-01T00:00:00Z' }
    const summary = { ...reportingSummary, estimatedContributionMarginAmount: '100.00', estimatedNetReceivablePosition: '1100.00', contractAmountSummary: { count: 1, currency: 'CNY' as const, receivableAdjustmentAmount: '0.00', payableAdjustmentAmount: '200.00', contributionMarginImpactAmount: '-200.00', items: [amountItem] }, estimatedPeakCashOccupation: { ...reportingSummary.estimatedPeakCashOccupation, peakAmount: '1200.00', timeline: [{ date: '2026-08-01', netFlowAmount: '-200.00', cumulativePosition: '-200.00' }, { date: '2026-08-02', netFlowAmount: '-1000.00', cumulativePosition: '-1200.00' }, { date: '2026-09-01', netFlowAmount: '1300.00', cumulativePosition: '100.00' }], peakComponents: [...reportingSummary.estimatedPeakCashOccupation.peakComponents, { executionId: null, contractAmountItemId: amountItem.id, dealId: deal.id, component: 'contract_amount' as const, date: '2026-08-01', amount: '200.00', direction: 'outflow' as const, status: 'confirmed' as const }], includedComponents: ['purchase_cost' as const, 'sales_receipt' as const, 'contract_amount' as const] } }
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [{ ...effectivePurchaseContract, amountItems: [amountItem] }] }, [`${API}/reporting/summary`]: { summary } }); render(<App />)
    await screen.findByRole('heading', { name: '经营结果' })
    expect(screen.getByText('合同额外金额影响')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '合同额外金额经营影响明细' })).toHaveTextContent('逾期违约金')
    fireEvent.click(screen.getByText('查看分析明细'))
    expect(screen.getByRole('table', { name: '最大现金占用构成' })).toHaveTextContent('合同额外金额')
    openGlobalLedger('对账')
    expect(screen.getByRole('table', { name: '合同额外金额对账明细' })).toHaveTextContent('增加应付')
  })
  it('gives sales an owner-scoped journey without settlement writes', async () => {
    const salesActor = { ...actor, authUserId: 'u-sales', displayName: '销售甲', role: 'sales' as const }
    const salesCapabilities = { manageMasterData: false, createCustomers: true, createParties: true, createProducts: true, createDeals: true, createBusinessPortfolios: false, manageBusinessPortfolios: false, assignDealOwners: false, recordExecutions: true, recordFreight: true, manageContracts: true, uploadDocuments: true, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: false }
    const fetch = mockApi({
      [`${API}/bootstrap`]: { ...(responses[`${API}/bootstrap`] as object), actor: salesActor, capabilities: salesCapabilities, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true },
      [`${API}/reporting/summary`]: { summary: { ...reportingSummary, scope: 'owner' as const, portfolio: reportingSummary.portfolio.map((row) => ({ ...row, ownerAuthUserId: 'u-sales' })) } },
      [`${API}/settlement-periods`]: { settlementPeriods: [{ id: 's-sales', dealId: 'd-1', partyId: 'p-c', direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-31', status: 'open', currentRevision: 0, revisions: [], adjustments: [], createdAt: '', updatedAt: '' }] },
    })
    render(<App />); expect((await screen.findAllByRole('heading', { name: '业务地图' })).length).toBeGreaterThan(0)
    expect(fetch.mock.calls.map(([input]) => String(input))).not.toContain(`${API}/audit`)
    expect(screen.queryByRole('heading', { name: /销售助理/ })).not.toBeInTheDocument()
    expect(navButton('业务地图')).toHaveAttribute('aria-current', 'page'); expect(screen.getByRole('button', { name: '经营看板' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '权限与审计' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '系统设置' })).not.toBeInTheDocument()
    openGlobalLedger('订单'); expect(screen.getByRole('heading', { name: '运费与成本分摊' })).toBeInTheDocument()
    openGlobalLedger('对账'); expect(screen.getByText(/仅查看本人业务/)).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '提交核对' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '经营看板' })); expect(screen.getByRole('heading', { name: '我的经营结果' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '重建快照' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); expect(screen.getByRole('button', { name: '新增往来单位' })).toBeInTheDocument(); expect(screen.getAllByText('只读').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: /产品信息/ })); expect(screen.getByRole('button', { name: '新增产品' })).toBeInTheDocument(); expect(screen.getAllByText('只读').length).toBeGreaterThan(0)
  })
  it('hides every write entry point when its capability is disabled', async () => {
    const noWrites = { manageMasterData: false, createCustomers: true, createParties: true, createProducts: true, createDeals: false, assignDealOwners: false, recordExecutions: false, recordFreight: false, manageContracts: false, uploadDocuments: false, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: true }
    mockApi({ [`${API}/bootstrap`]: { ...(responses[`${API}/bootstrap`] as object), actor, capabilities: noWrites, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true } }); render(<App />)
    await screen.findByText('预估经营毛利'); fireEvent.click(navButton('业务地图')); expect(screen.queryByRole('button', { name: '新建具体业务' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增采购合同' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增销售合同' })).not.toBeInTheDocument(); openBusinessLedger(); expect(screen.queryByRole('button', { name: '新建业务' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增条款版本' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新建合同' })).not.toBeInTheDocument()
    openGlobalLedger('订单'); expect(screen.queryByRole('button', { name: '登记订单' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '录入运费' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); expect(screen.getByRole('button', { name: '新增往来单位' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '上传资料' })).not.toBeInTheDocument()
  })
  it('keeps a newly created category selected and available while creating a product', async () => {
    const newCategory = { id: 'cat-new', name: '精炼铜', status: 'active' as const }
    mockApi({ [`POST ${API}/categories`]: { category: newCategory } })
    render(<App />)
    await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
    fireEvent.click(screen.getByRole('tab', { name: /产品信息/ }))
    fireEvent.click(screen.getByRole('button', { name: '新增产品' }))
    const dialog = await screen.findByRole('dialog', { name: '新增产品' })
    const categorySelect = within(dialog).getByRole('combobox', { name: '选择所属品类' })
    fireEvent.click(categorySelect)
    fireEvent.click(screen.getByRole('button', { name: '新增品类' }))
    fireEvent.change(within(dialog).getByLabelText('新品类名称'), { target: { value: newCategory.name } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存品类' }))
    await waitFor(() => expect(categorySelect).toHaveTextContent(newCategory.name))
    fireEvent.click(categorySelect)
    expect(screen.getByRole('option', { name: newCategory.name })).toBeInTheDocument()
  })
  it('confirms only the selected contract executions and excludes legacy executions without a terms version', async () => {
    const matchingExecution = { ...execution, id: 'e-match', reference: 'EX-MATCH', saleContractId: saleContract.id, profitSnapshot: { ...execution.profitSnapshot, id: 'ps-match', executionId: 'e-match' } }
    const otherContractExecution = { ...matchingExecution, id: 'e-other-contract', reference: 'EX-OTHER-CONTRACT', saleContractId: 'lc-sale-other', profitSnapshot: { ...matchingExecution.profitSnapshot, id: 'ps-other-contract', executionId: 'e-other-contract' } }
    const legacyExecution = { ...matchingExecution, id: 'e-legacy-no-terms', reference: 'EX-LEGACY-NO-TERMS', purchaseContractId: null, saleContractId: null, purchaseContractRevisionId: null, saleContractRevisionId: null, profitSnapshot: { ...matchingExecution.profitSnapshot, id: 'ps-legacy-no-terms', executionId: 'e-legacy-no-terms' } }
    const period = { id: 's-contract-scope', dealId: deal.id, contractId: saleContract.id, partyId: saleContract.partyId, direction: 'receivable' as const, periodStart: '2026-08-01', periodEnd: '2026-08-31', status: 'under_review' as const, currentRevision: 0, revisions: [], adjustments: [], createdAt: '', updatedAt: '' }
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, currentTermsVersion: 0, terms: [] }] },
      [`${API}/executions`]: { executions: [matchingExecution, otherContractExecution, legacyExecution] },
      [`${API}/settlement-periods`]: { settlementPeriods: [period] },
    })
    render(<App />)
    await screen.findByText('预估经营毛利')
    openGlobalLedger('对账')
    fireEvent.click(screen.getByRole('button', { name: '确认' }))
    expect(await screen.findByText('EX-MATCH')).toBeInTheDocument()
    expect(screen.queryByText('EX-OTHER-CONTRACT')).not.toBeInTheDocument()
    expect(screen.queryByText('EX-LEGACY-NO-TERMS')).not.toBeInTheDocument()
  })
  it('confirms every execution inside a period and never includes an out-of-period execution', async () => {
    const legacyExecution = { ...execution, purchaseContractId: null, saleContractId: null, purchaseContractRevisionId: null, saleContractRevisionId: null }
    const insideExecution = { ...legacyExecution, id: 'e-2', executionDate: '2026-08-03', reference: 'EX-002', profitSnapshot: { ...execution.profitSnapshot, id: 'ps-2', executionId: 'e-2' } }
    const outsideExecution = { ...legacyExecution, id: 'e-out', executionDate: '2026-09-01', reference: 'EX-OUT', profitSnapshot: { ...execution.profitSnapshot, id: 'ps-out', executionId: 'e-out' } }
    const period = { id: 's-1', dealId: 'd-1', contractId: 'lc-1', partyId: 'p-c', direction: 'receivable' as const, periodStart: '2026-08-01', periodEnd: '2026-08-31', status: 'under_review' as const, currentRevision: 0, revisions: [], adjustments: [], createdAt: '', updatedAt: '' }
    let confirmAttempts = 0
    const fetch = mockApi({
      [`${API}/executions`]: { executions: [legacyExecution, insideExecution, outsideExecution] },
      [`${API}/settlement-periods`]: { settlementPeriods: [period] },
      [`POST ${API}/input-drafts/draft-1/submit`]: () => {
        confirmAttempts += 1
        if (confirmAttempts === 1) return json({ message: '请逐行填写本期间全部执行记录的确认金额。' }, 400)
        return json({
          draft: { id: 'draft-1', formKind: 'settlement', dealId: 'd-1', targetId: 's-1', schemaVersion: 1, version: 2, baseVersion: period.updatedAt, status: 'completed', fields: {}, attachments: [], completedResourceType: 'settlement_period', completedResourceId: 's-1', createdAt: '', updatedAt: '' },
          replayed: false,
          result: { resourceType: 'settlement_period', resourceId: 's-1' },
        })
      },
    })
    render(<App />)
    await screen.findByText('预估经营毛利'); openGlobalLedger('对账'); fireEvent.click(screen.getByRole('button', { name: '确认' }))
    expect(await screen.findByText('确认后锁定整个期间；请逐行核对。')).toBeInTheDocument()
    expect(screen.getByText('EX-001')).toBeInTheDocument(); expect(screen.getByText('EX-002')).toBeInTheDocument(); expect(screen.queryByText('EX-OUT')).not.toBeInTheDocument()
    const firstAmount = screen.getByLabelText('执行记录 EX-001 确认金额'); const secondAmount = screen.getByLabelText('执行记录 EX-002 确认金额'); expect(firstAmount).toHaveAttribute('required'); expect(secondAmount).toHaveAttribute('required'); fireEvent.change(firstAmount, { target: { value: '1300.00' } }); fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    expect((await screen.findAllByRole('alert')).some(alert => alert.textContent?.includes('请逐行填写本期间全部执行记录的确认金额。'))).toBe(true); expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/confirm'))).toBe(false)
    fireEvent.change(secondAmount, { target: { value: '650.00' } }); await waitFor(() => expect(secondAmount).toHaveValue('650.00')); fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url) === `${API}/input-drafts/draft-1/submit`)).toBe(true))
    const save = fetch.mock.calls.filter(([url]) => String(url) === `${API}/input-drafts` || String(url) === `${API}/input-drafts/draft-1`).at(-1) as unknown as [RequestInfo | URL, RequestInit]
    expect(JSON.parse(save[1].body as string).fields).toMatchObject({ workflowKind: 'confirm', confirmedAmounts: { 'e-1': '1300.00', 'e-2': '650.00' } })
    const submit = fetch.mock.calls.find(([url]) => String(url) === `${API}/input-drafts/draft-1/submit`) as unknown as [RequestInfo | URL, RequestInit]
    expect(JSON.parse(submit[1].body as string)).toMatchObject({ action: 'confirm_settlement', expectedVersion: expect.any(Number), attachmentBindings: [] })
  })
})
