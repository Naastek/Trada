import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

describe('Richer workspace restructure (业务录入 / 业务查看 + zero-order contract analysis)', () => {
  it('organizes all modules in the left sidebar and removes top 日常办理 and order-creation entries', async () => {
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

    await screen.findByText('合同资金与利润摘要')
    const nav = screen.getByRole('navigation', { name: 'Richer 主导航' })
    expect(within(nav).getByText('业务录入')).toBeInTheDocument()
    expect(within(nav).getByText('业务查看')).toBeInTheDocument()
    expect(within(nav).getByText('系统管理')).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '合同录入与草稿' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '资金与利润' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '业务总览' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '合同台账' })).toBeInTheDocument()
    expect(within(nav).queryByRole('button', { name: '基础档案' })).not.toBeInTheDocument()

    // Top 日常办理 panel and order-creation buttons are removed
    expect(screen.queryByText('日常办理')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '已有合同再下单' })).not.toBeInTheDocument()
    expect(screen.queryByText(/历史订单与核实利润口径/)).not.toBeInTheDocument()
  })

  it('shows contract-based funding need and profit across contract, customer, and month dimensions with zero orders and discloses framework gaps', async () => {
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
      gaps: ['合同待核对生效', '框架合同缺少数量', '框架合同缺少单价', '框架合同缺少履行或生效日期，暂无法排入资金时间线', '缺少账期天数，暂无法测算预计收付日期'],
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
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, effectiveSaleContract] },
      [`${API}/reporting/summary`]: { summary: summaryWithGap },
    })
    render(<App />)

    await screen.findByText('合同资金与利润摘要')
    // Contract dimension (default)
    expect(screen.getByRole('table', { name: '业务采销合同利润与资金占用表' })).toHaveTextContent('¥10,000.00')
    expect(screen.getByRole('table', { name: '业务采销合同利润与资金占用表' })).toHaveTextContent('¥2,800.00')
    expect(screen.getByRole('table', { name: '逐份合同资金与条款明细表' })).toHaveTextContent('含税 13.00%')
    expect(screen.getByRole('table', { name: '逐份合同资金与条款明细表' })).toHaveTextContent('账期 30 天')

    // Click contract number -> opens ContractDetails without order creation CTA
    fireEvent.click(screen.getByRole('button', { name: 'PO-001' }))
    const dialog = await screen.findByRole('dialog', { name: '采购合同 PO-001' })
    expect(within(dialog).queryByRole('button', { name: '在本合同下登记订单' })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))

    // Switch to customer dimension
    fireEvent.click(screen.getByRole('tab', { name: /按客户查看/ }))
    const customerTable = screen.getByRole('table', { name: '按客户资金需求与利润对比表' })
    expect(customerTable).toHaveTextContent('广州往来集团')
    expect(customerTable).toHaveTextContent('¥10,000.00')
    expect(customerTable).toHaveTextContent('¥2,800.00')

    // Switch to month dimension
    fireEvent.click(screen.getByRole('tab', { name: /按时间查看/ }))
    const monthTable = screen.getByRole('table', { name: '按月份资金需求与利润表' })
    expect(monthTable).toHaveTextContent('2026-08')
    expect(monthTable).toHaveTextContent('¥10,000.00')
    // Framework gap explicitly disclosed in unscheduled table
    const unscheduledTable = screen.getByRole('table', { name: '未排期合同缺口清单' })
    expect(unscheduledTable).toHaveTextContent('FW-2026-01')
    expect(unscheduledTable).toHaveTextContent('框架合同缺少数量')
  })

  it('lands sales users directly on 合同录入与草稿 with Folio links and inline drafts', async () => {
    const baseBootstrap = responses[`${API}/bootstrap`] as Record<string, unknown>
    mockApi({
      [`${API}/bootstrap`]: {
        ...baseBootstrap,
        actor: { authUserId: 'u-sales', username: 'sales', displayName: '销售甲', role: 'sales', isPlatformAdmin: false },
      },
      [`${API}/executions`]: { executions: [] },
      [`GET ${API}/input-drafts?includeCompleted=true`]: {
        drafts: [{
          id: 'draft-sales-1',
          formKind: 'legal_contract',
          dealId: 'd-1',
          targetId: null,
          schemaVersion: 1,
          version: 1,
          baseVersion: null,
          status: 'editing',
          fields: { contractNumber: 'PO-DRAFT-99' },
          attachments: [],
          completedResourceType: null,
          completedResourceId: null,
          createdAt: '2026-08-02T00:00:00Z',
          updatedAt: '2026-08-02T00:00:00Z',
        }],
      },
    })
    render(<App />)

    expect(await screen.findByRole('heading', { name: '合同录入与草稿' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '登记采购合同' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '登记销售合同' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增往来主体' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增产品' })).toBeInTheDocument()
    expect(await screen.findByText(/PO-DRAFT-99/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新增往来主体' }))
    const iframe = await screen.findByTitle('新增往来主体') as HTMLIFrameElement
    expect(iframe.src).toContain('/trada/folio/?embed=1&kind=entities&action=create')
  })

  it('hides order and settlement tabs in 业务总览 and 合同台账', async () => {
    mockApi({ [`${API}/executions`]: { executions: [] } })
    render(<App />)

    await screen.findByText('合同资金与利润摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '合同台账' }))
    expect(screen.getByRole('heading', { level: 1, name: '合同台账' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '对账' })).not.toBeInTheDocument()

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '业务总览' }))
    fireEvent.click(screen.getByRole('button', { name: /广州往来集团 展开/ }))
    fireEvent.click(screen.getByRole('button', { name: /华南现货 展开/ }))
    fireEvent.click(screen.getByRole('button', { name: /TD-001，标准铜精矿/ }))
    expect(screen.getByRole('tab', { name: '经营结果' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '合同与价格' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '附件' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '订单与费用' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '对账' })).not.toBeInTheDocument()
  })
})
