import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let responses: RicherFixtures['responses']
let mockApi: RicherFixtures['mockApi']
let reportingSummary: RicherFixtures['reportingSummary']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  responses = fixtures.responses
  mockApi = fixtures.mockApi
  reportingSummary = fixtures.reportingSummary
  effectivePurchaseContract = fixtures.effectivePurchaseContract
  effectiveSaleContract = fixtures.effectiveSaleContract
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer 4-menu restructure, single-layer 业务项目, and attachment-embedded AI recognition', () => {
  it('organizes the 4 core menus under 核心业务 and keeps 系统管理 separated', async () => {
    mockApi({
      [`${API}/executions`]: { executions: [] },
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, effectiveSaleContract] },
      [`${API}/reporting/summary`]: {
        summary: {
          ...reportingSummary,
          executionCount: 0,
          portfolio: [],
          estimatedRevenueAmount: '0.00',
          estimatedPurchaseCostAmount: '0.00',
          estimatedContributionMarginAmount: '0.00',
        },
      },
    })
    render(<App />)

    await screen.findByText('经营透视摘要')
    const nav = screen.getByRole('navigation', { name: 'Richer 主导航' })
    expect(within(nav).getByText('经营与财务')).toBeInTheDocument()
    expect(within(nav).getByText('合同与业务')).toBeInTheDocument()
    expect(within(nav).getByText('系统管理')).toBeInTheDocument()
    expect(within(within(nav).getByRole('region', { name: '经营与财务' })).getAllByRole('button').map((btn) => btn.textContent)).toEqual([
      '经营透视',
      '收付款提醒',
    ])
    expect(within(within(nav).getByRole('region', { name: '合同与业务' })).getAllByRole('button').map((btn) => btn.textContent)).toEqual([
      '合同录入',
      '合同归组',
      '合同管理',
    ])
    expect(within(nav).queryByText('老板视角')).not.toBeInTheDocument()
    expect(within(nav).queryByRole('button', { name: '基础档案' })).not.toBeInTheDocument()
    expect(screen.queryByText('日常办理')).not.toBeInTheDocument()
  })

  it('shows contract-based funding need and opens actionable ContractDetails with edit/quote/Folio entries', async () => {
    const frameworkGapRow = {
      contractId: 'lc-fw',
      dealId: 'd-1',
      dealCode: 'TD-001',
      contractNumber: 'FW-2026-01',
      direction: 'purchase' as const,
      contractStructure: 'framework' as const,
      status: 'draft' as const,
      entryStatus: 'draft' as const,
      customerGroupId: 'cg-1',
      customerGroupName: '广州往来集团',
      partyId: 'p-s',
      productIds: ['prod-1'],
      productName: '标准铜精矿',
      category: '铜精矿',
      ownerAuthUserId: 'u-1',
      currency: 'CNY' as const,
      quantity: null,
      quantityUnit: '吨',
      pricingMode: 'unit_price' as const,
      unitPrice: null,
      totalAmount: null,
      taxBasis: 'tax_inclusive' as const,
      taxRate: '13.00',
      priceBasis: 'delivered' as const,
      paymentDays: null,
      executionStartDate: null,
      executionEndDate: null,
      effectiveDate: null,
      expiryDate: null,
      signedDate: '2026-08-01',
      contractAmount: null,
      cashAmount: null,
      taxExclusiveAmount: null,
      cashBaseDate: null,
      cashBaseDateSource: 'none' as const,
      expectedCashDate: null,
      cashTimingReady: false,
      gaps: ['合同待核对生效', '框架合同缺少数量'],
    }
    const summaryWithGap = {
      ...reportingSummary,
      executionCount: 0,
      portfolio: [],
      contractAnalysis: {
        ...reportingSummary.contractAnalysis,
        totalContractCount: 3,
        frameworkContractCount: 1,
        gapContractCount: 1,
        contracts: [...reportingSummary.contractAnalysis.contracts, frameworkGapRow],
        unscheduledContracts: [frameworkGapRow],
      },
    }
    mockApi({
      [`${API}/executions`]: { executions: [] },
      [`${API}/legal-contracts`]: {
        legalContracts: [
          { ...effectivePurchaseContract, folioCode: 'FC-000003' },
          effectiveSaleContract,
        ],
      },
      [`${API}/reporting/summary`]: { summary: summaryWithGap },
    })
    render(<App />)

    await screen.findByText('经营透视摘要')
    fireEvent.click(screen.getByRole('button', { name: 'PO-001' }))
    const dialog = await screen.findByRole('dialog', { name: '采购合同 PO-001' })
    expect(within(dialog).getByRole('button', { name: '录报价 / 调价' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '查看 Folio 合同' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '进入所属归组' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))

    fireEvent.click(screen.getByRole('tab', { name: /按客户/ }))
    expect(screen.getByRole('table', { name: '按客户资金需求与利润对比表' })).toHaveTextContent('广州往来集团')
    fireEvent.click(screen.getByRole('tab', { name: /按时间/ }))
    expect(screen.getByRole('table', { name: '未排期合同缺口清单' })).toHaveTextContent('FW-2026-01')
  })

  it('displays ungrouped contracts (dealId === null) in 经营透视 and opens contract details directly', async () => {
    const ungroupedContract = {
      ...effectiveSaleContract,
      id: 'c-ungrouped-1',
      dealId: null,
      contractNumber: 'SO-UNGROUPED-01',
    }
    const ungroupedRow = {
      ...reportingSummary.contractAnalysis.contracts[1],
      contractId: ungroupedContract.id,
      dealId: null,
      dealCode: '未归组合同',
      dealName: null,
      tradeType: null,
      contractNumber: ungroupedContract.contractNumber,
      otherCostAmount: '300.00',
    }
    mockApi({
      [`${API}/executions`]: { executions: [] },
      [`${API}/legal-contracts`]: { legalContracts: [ungroupedContract] },
      [`${API}/reporting/summary`]: {
        summary: {
          ...reportingSummary,
          executionCount: 0,
          portfolio: [],
          contractAnalysis: {
            ...reportingSummary.contractAnalysis,
            totalContractCount: 1,
            byDeal: [],
            contracts: [ungroupedRow],
            unscheduledContracts: [],
          },
        },
      },
    })
    render(<App />)

    await screen.findByText('经营透视摘要')
    expect(screen.getByRole('table', { name: '逐份合同资金与条款明细表' })).toHaveTextContent('未归组合同')
    fireEvent.click(screen.getByRole('button', { name: 'SO-UNGROUPED-01' }))
    const dialog = await screen.findByRole('dialog', { name: '销售合同 SO-UNGROUPED-01' })
    expect(dialog).toBeInTheDocument()
  })

  it('lands sales on 合同录入 without duplicate 已录入合同 tab, allows single-layer 业务项目 creation, and triggers embedded AI recognition without selecting a project first', async () => {
    const baseBootstrap = responses[`${API}/bootstrap`] as Record<string, unknown>
    const createdDeal = {
      id: 'd-new',
      code: 'TD-002',
      name: '薯条',
      customerGroupId: 'cg-1',
      customerGroupName: '广州往来集团',
      businessPortfolioId: null,
      businessPortfolioName: null,
      customerPartyId: null,
      customerName: null,
      productId: null,
      productName: null,
      category: '未分类',
      ownerAuthUserId: 'u-sales',
      committedQuantity: null,
      executionStartDate: null,
      executionEndDate: null,
      currency: null,
      status: 'active' as const,
      currentTermsVersion: 0,
      terms: [],
      createdAt: '2026-08-03T00:00:00Z',
      updatedAt: '2026-08-03T00:00:00Z',
    }
    const recognized = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
    const recognition = {
      dealId: null,
      direction: 'purchase' as const,
      documentType: 'contract' as const,
      fields: {
        contractNumber: recognized('PO-NO-DEAL'),
        orderReference: recognized(null),
        ownEntityName: recognized(null),
        ownEntityTaxId: recognized(null),
        counterpartyName: recognized(null),
        counterpartyTaxId: recognized(null),
        signedDate: recognized(null),
        effectiveDate: recognized(null),
        expiryDate: recognized(null),
        currency: recognized('CNY'),
        quantity: recognized(null),
        quantityUnit: recognized(null),
        unitPrice: recognized(null),
        totalAmount: recognized(null),
        taxBasis: recognized(null),
        taxRate: recognized(null),
        priceBasis: recognized(null),
        paymentDays: recognized(null),
        executionStartDate: recognized(null),
        executionEndDate: recognized(null),
      },
      directCosts: [],
      warnings: [],
      provider: 'qwen' as const,
      model: 'qwen3.8-max',
      matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const, suggestedDealIds: ['d-1'] },
    }
    const fetch = mockApi({
      [`${API}/bootstrap`]: {
        ...baseBootstrap,
        actor: { authUserId: 'u-sales', username: 'sales', displayName: '销售甲', role: 'sales', isPlatformAdmin: false },
      },
      [`${API}/executions`]: { executions: [] },
      [`POST ${API}/trade-deals`]: { tradeDeal: createdDeal },
      [`POST ${API}/contract-recognitions`]: { recognition },
    })
    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '合同录入' })).toBeInTheDocument()
    // Duplicate 已录入合同 tab and redundant 前往合同管理 button are removed
    expect(screen.queryByRole('tab', { name: /已录入合同/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /前往合同管理/ })).not.toBeInTheDocument()
    // Single-layer project selector (no separate 业务组 dropdown)
    expect(screen.queryByRole('combobox', { name: '选择业务组' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择所属业务项目' })).toBeInTheDocument()

    // Upload PDF BEFORE selecting any business project -> on-demand AI recognition opens in popover
    const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'no-deal-first.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [pdf] } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'AI 识别上传文件' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/contract-recognitions`, expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText(/正式合同识别结果/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /选用：广州往来集团/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '关闭识别结果' }))

    // Inline create single-layer 业务项目 (往来集团 + 业务项目名称)
    fireEvent.click(screen.getByRole('combobox', { name: '选择所属业务项目' }))
    fireEvent.click(screen.getByRole('button', { name: '新建业务项目' }))
    const dealDialog = await screen.findByRole('dialog', { name: '新建业务项目' })
    fireEvent.click(within(dealDialog).getByRole('combobox', { name: '选择往来集团' }))
    fireEvent.click(screen.getByRole('option', { name: '广州往来集团' }))
    fireEvent.change(within(dealDialog).getByLabelText('业务项目名称'), { target: { value: '薯条' } })
    fireEvent.click(within(dealDialog).getByRole('button', { name: '创建并选中' }))
    expect(await screen.findByRole('combobox', { name: '选择所属业务项目' })).toHaveTextContent('广州往来集团 / 薯条（TD-002）')
  })

  it('provides dedicated 业务项目 window with project-direct other-cost entry and 合同管理 quick filter pills', async () => {
    mockApi({ [`${API}/executions`]: { executions: [] } })
    render(<App />)

    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '合同管理' }))
    expect(screen.getByRole('heading', { level: 1, name: '合同管理' })).toBeInTheDocument()
    expect(screen.getByRole('tablist', { name: '合同快捷筛选' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /框架待补报价/ })).toBeInTheDocument()

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '合同归组' }))
    expect(screen.getByRole('heading', { level: 1, name: '合同归组' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新建合同归组' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '进入' }))
    expect(screen.getByRole('tab', { name: '概览与测算' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /采销合同/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /费用与附件/ })).toBeInTheDocument()
    // Project-direct cost button works without requiring contract_links
    fireEvent.click(screen.getByRole('button', { name: '记一笔归组费用' }))
    expect(await screen.findByRole('dialog', { name: '记一笔归组费用' })).toBeInTheDocument()
  })

  it('omits existing Folio contract picker and contract structure toggle on new contract registration, with single-column top upload and per-product line fields', async () => {
    mockApi({ [`${API}/executions`]: { executions: [] } })
    render(<App />)
    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '合同录入' }))
    await screen.findByRole('heading', { level: 1, name: '合同录入' })
    expect(screen.queryByRole('combobox', { name: /选用 Folio 已有合同/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择合同结构' })).not.toBeInTheDocument()
    expect(screen.queryByText(/可以先上传合同附件触发 AI 识别/)).not.toBeInTheDocument()
    expect(screen.queryByText(/尚未添加附件/)).not.toBeInTheDocument()
    expect(screen.queryByText(/视觉输入/)).not.toBeInTheDocument()
    expect(screen.queryByText(/对照原件填写/)).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '合同录入' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '录入合同电子档' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^草稿/ })).toBeInTheDocument()
    expect(screen.queryByLabelText('合同编号')).not.toBeInTheDocument()
    expect(screen.getByLabelText('合同名称')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择合同类型' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择贸易术语' })).toBeInTheDocument()
    // Per-product line fields are rendered directly
    expect(screen.getByLabelText('数量')).toBeInTheDocument()
    expect(screen.getByLabelText('单价')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择增值税率' })).toBeInTheDocument()
    // Contract nature moved into form fields aligned with Folio
    fireEvent.click(screen.getByRole('combobox', { name: '选择合同种类' }))
    expect(screen.getByRole('option', { name: '正式合同' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '框架合同' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '补充协议' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '报价单' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '其他' })).toBeInTheDocument()
  })

  it('renders 收付款提醒 with payable contracts + other costs, receivable contracts, and missing-terms reminders', async () => {
    const sampleCost = {
      id: 'oc-sample-1',
      dealId: 'd-1',
      contractId: effectivePurchaseContract.id,
      contractLinkId: null,
      costType: 'sample' as const,
      label: '首批样品检测费',
      currency: 'CNY' as const,
      periodStart: null,
      periodEnd: null,
      expectedPaymentDate: '2026-08-15',
      notes: '',
      createdByAuthUserId: 'u-1',
      createdAt: '2026-08-01T00:00:00Z',
      updatedAt: '2026-08-01T00:00:00Z',
      plannedAmount: '500.00',
      actualAmount: '0.00',
      reconciledAmount: '0.00',
      effectiveAmount: '500.00',
      outstandingAmount: '500.00',
      status: 'estimated' as const,
      entries: [],
    }
    const missingDateContract = {
      ...effectivePurchaseContract,
      id: 'lc-missing',
      contractNumber: 'PO-MISSING',
      paymentDays: null,
      executionStartDate: null,
      effectiveDate: null,
      signedDate: null,
    }
    mockApi({
      [`${API}/executions`]: { executions: [] },
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, effectiveSaleContract, missingDateContract] },
      [`${API}/other-costs`]: { otherCosts: [sampleCost] },
    })
    render(<App />)
    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '收付款提醒' }))
    expect(await screen.findByRole('heading', { level: 1, name: '收付款提醒' })).toBeInTheDocument()
    // Default tab: 应付打款提醒 includes both purchase contract PO-001 and sample cost
    expect(screen.getByText('PO-001')).toBeInTheDocument()
    expect(screen.getByText('首批样品检测费')).toBeInTheDocument()
    // Switch to 应收回款提醒
    fireEvent.click(screen.getByRole('tab', { name: /应收回款提醒/ }))
    expect(screen.getByText('SO-001')).toBeInTheDocument()
    // Switch to 待补账期/日期
    fireEvent.click(screen.getByRole('tab', { name: /待补账期\/日期/ }))
    expect(screen.getByText('PO-MISSING')).toBeInTheDocument()
  })

  it('requires at least one contract when creating a new 合同归组', async () => {
    const fetch = mockApi({ [`${API}/executions`]: { executions: [] } })
    render(<App />)
    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '合同归组' }))
    fireEvent.click(screen.getByRole('button', { name: '新建合同归组' }))
    const dialog = await screen.findByRole('dialog', { name: '新建合同归组' })
    fireEvent.click(within(dialog).getByRole('combobox', { name: '选择往来集团' }))
    fireEvent.click(screen.getByRole('option', { name: '广州往来集团' }))
    fireEvent.change(within(dialog).getByLabelText('合同归组名称'), { target: { value: '进口铜精矿组' } })
    // Try submitting with 0 contracts selected -> blocked with validation error
    fireEvent.click(within(dialog).getByRole('button', { name: '完成录入' }))
    expect(await within(dialog).findByText(/合同归组必须包含至少一份合同/)).toBeInTheDocument()
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/submit'))).toBe(false)
    // Check PO-001 -> submits cleanly
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /PO-001/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
  })

  it('lands finance users directly on 收付款提醒 by default and omits legacy order/contribution panels in 经营透视', async () => {
    const baseBootstrap = responses[`${API}/bootstrap`] as Record<string, unknown>
    mockApi({
      [`${API}/bootstrap`]: {
        ...baseBootstrap,
        actor: { authUserId: 'u-fin', username: 'finance', displayName: '财务甲', role: 'finance', isPlatformAdmin: false },
      },
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, effectiveSaleContract] },
    })
    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '收付款提醒' })).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '收付款提醒' })).toHaveAttribute('aria-current', 'page')

    // Switch to 经营透视 -> legacy order/contribution panels must not be rendered
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '经营透视' }))
    await screen.findByText('经营透视摘要')
    expect(screen.queryByText(/历史订单与核实利润口径/)).not.toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '历史订单经营明细表' })).not.toBeInTheDocument()
  })

  it('supports multi-select batch grouping in 合同管理 for creating a new group and moving into an existing group', async () => {
    const ungroupedPurchase = { ...effectivePurchaseContract, id: 'lc-ug-p', dealId: null, contractNumber: 'PO-UG-01' }
    const ungroupedSale = { ...effectiveSaleContract, id: 'lc-ug-s', dealId: null, contractNumber: 'SO-UG-01' }
    const fetch = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [ungroupedPurchase, ungroupedSale] },
      [`PATCH ${API}/legal-contracts/lc-ug-p/deal`]: { legalContract: { ...ungroupedPurchase, dealId: 'd-1' } },
      [`PATCH ${API}/legal-contracts/lc-ug-s/deal`]: { legalContract: { ...ungroupedSale, dealId: 'd-1' } },
    })
    render(<App />)
    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '合同管理' }))

    const table = await screen.findByRole('table', { name: '合同管理' })
    fireEvent.click(within(table).getByRole('checkbox', { name: '勾选合同 PO-UG-01' }))
    fireEvent.click(within(table).getByRole('checkbox', { name: '勾选合同 SO-UG-01' }))

    const batchBar = await screen.findByRole('region', { name: '批量合同归组操作' })
    expect(batchBar).toHaveTextContent('已选 2 份合同')
    expect(batchBar).toHaveTextContent('采购 1 份 · 销售 1 份')

    // Action 1: Create new contract group with pre-checked contracts and auto-inferred customer group
    fireEvent.click(within(batchBar).getByRole('button', { name: '新建合同归组' }))
    const dialog = await screen.findByRole('dialog', { name: '新建合同归组' })
    expect(within(dialog).getByRole('combobox', { name: '选择往来集团' })).toHaveTextContent('广州往来集团')
    expect(within(dialog).getByRole('checkbox', { name: /PO-UG-01/ })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: /SO-UG-01/ })).toBeChecked()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭弹窗' }))

    // Action 2: Batch move into existing contract group
    fireEvent.click(within(table).getByRole('checkbox', { name: '勾选合同 PO-UG-01' }))
    fireEvent.click(within(table).getByRole('checkbox', { name: '勾选合同 SO-UG-01' }))
    const moveBar = await screen.findByRole('region', { name: '批量合同归组操作' })
    fireEvent.click(within(moveBar).getByRole('combobox', { name: '选择移入已有归组' }))
    fireEvent.click(screen.getByRole('option', { name: /华南现货/ }))
    fireEvent.click(within(moveBar).getByRole('button', { name: '确认移入' }))

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(`${API}/legal-contracts/lc-ug-p/deal`, expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ dealId: 'd-1' }) }))
      expect(fetch).toHaveBeenCalledWith(`${API}/legal-contracts/lc-ug-s/deal`, expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ dealId: 'd-1' }) }))
    })
  })

  it('splits per-product payment-term reminders by distinct due dates in 收付款提醒', async () => {
    const splitContract = {
      ...effectivePurchaseContract,
      id: 'lc-split-terms',
      contractNumber: 'PO-SPLIT-01',
      paymentDays: null,
      executionStartDate: '2026-08-01',
      lines: [
        {
          id: 'line-1',
          contractId: 'lc-split-terms',
          productId: 'prod-1',
          quantity: '10',
          quantityUnit: '吨',
          unitWeightKg: null,
          pricingMode: 'unit_price' as const,
          unitPrice: '100',
          totalAmount: null,
          taxRate: '13',
          taxBasis: 'tax_inclusive' as const,
          tradeTerm: null,
          priceBasis: 'delivered' as const,
          paymentDays: 30,
          validFrom: null,
          validTo: null,
          sourceFileId: null,
          changeReason: '',
          sortOrder: 0,
          createdAt: '',
          updatedAt: '',
        },
        {
          id: 'line-2',
          contractId: 'lc-split-terms',
          productId: 'prod-2',
          quantity: '20',
          quantityUnit: '吨',
          unitWeightKg: null,
          pricingMode: 'unit_price' as const,
          unitPrice: '200',
          totalAmount: null,
          taxRate: '13',
          taxBasis: 'tax_inclusive' as const,
          tradeTerm: null,
          priceBasis: 'delivered' as const,
          paymentDays: 60,
          validFrom: null,
          validTo: null,
          sourceFileId: null,
          changeReason: '',
          sortOrder: 1,
          createdAt: '',
          updatedAt: '',
        },
      ],
    }
    mockApi({
      [`${API}/executions`]: { executions: [] },
      [`${API}/legal-contracts`]: { legalContracts: [splitContract] },
    })
    render(<App />)
    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '收付款提醒' }))

    const payableTable = await screen.findByRole('table', { name: '应付打款提醒表' })
    expect(within(payableTable).getAllByText('PO-SPLIT-01')).toHaveLength(2)
    expect(within(payableTable).getByText('2026-08-31')).toBeInTheDocument()
    expect(within(payableTable).getByText('¥1,000.00')).toBeInTheDocument()
    expect(within(payableTable).getByText('2026-09-30')).toBeInTheDocument()
    expect(within(payableTable).getByText('¥4,000.00')).toBeInTheDocument()
  })

  it('keeps ContractDetails top actions focused without legacy 登记额外金额 button', async () => {
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract] } })
    render(<App />)
    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '合同管理' }))
    fireEvent.click(within(await screen.findByRole('table', { name: '合同管理' })).getByRole('button', { name: 'PO-001' }))
    const dialog = await screen.findByRole('dialog', { name: '采购合同 PO-001' })
    expect(within(dialog).queryByRole('button', { name: '登记额外金额' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '修订合同' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '录报价 / 调价' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '记合同费用' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '调整归组' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '上传合同原件' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '归档' })).toBeInTheDocument()
  })
})
