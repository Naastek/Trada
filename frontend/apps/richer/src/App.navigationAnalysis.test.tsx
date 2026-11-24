import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import App from './App'
import { analysisResultsAreCurrent } from './analysisState'
import { RICHER_TOAST_EVENT } from './toast'
import { API, createRicherFixtures, setViewport, confirmGuidedDelete, navButton, openBusinessLedger, openOrderEntry, openGlobalLedger, getBusinessAnalysisRow } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let actor: RicherFixtures['actor']
let deal: RicherFixtures['deal']
let execution: RicherFixtures['execution']
let legalContract: RicherFixtures['legalContract']
let saleContract: RicherFixtures['saleContract']
let purchaseBasis: RicherFixtures['purchaseBasis']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']
let reportingSummary: RicherFixtures['reportingSummary']
let qwenModelOptions: RicherFixtures['qwenModelOptions']
let apiSettingsResponse: RicherFixtures['apiSettingsResponse']
let responses: RicherFixtures['responses']
let mockApi: RicherFixtures['mockApi']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  actor = fixtures.actor
  deal = fixtures.deal
  execution = fixtures.execution
  legalContract = fixtures.legalContract
  saleContract = fixtures.saleContract
  purchaseBasis = fixtures.purchaseBasis
  effectivePurchaseContract = fixtures.effectivePurchaseContract
  reportingSummary = fixtures.reportingSummary
  qwenModelOptions = fixtures.qwenModelOptions
  apiSettingsResponse = fixtures.apiSettingsResponse
  responses = fixtures.responses
  mockApi = fixtures.mockApi
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer management accounting workspace', () => {
  it('keeps old ledger URLs working through internal global-ledger tabs', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=settlements&source=old-ledger#reconciliation')
    mockApi()
    render(<App />)
    expect(await screen.findByRole('toolbar', { name: '全局台账分类切换' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '全局台账', level: 2 })).not.toBeInTheDocument()
    expect(screen.getByText('实际收付款以凭证为准。')).toBeInTheDocument()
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
    await screen.findByRole('button', { name: /广州往来集团 展开/ })
    act(() => setViewport(640))
    expect(await screen.findByLabelText('往来集团列表')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /广州往来集团 展开/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '广州往来集团' }))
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
    expect(screen.queryByLabelText('往来集团列表')).not.toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toContain('customerGroup=__unclassified__'))
  })
  it('shows a customer-group path for duplicate business-portfolio names in all global ledgers', async () => {
    const secondGroup = { id: 'cg-2', name: '上海往来集团', status: 'active' as const, createdAt: '', updatedAt: '' }
    const portfolios = [
      { id: 'bp-1', customerGroupId: 'cg-1', name: '现货业务', status: 'active' as const, createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' },
      { id: 'bp-2', customerGroupId: 'cg-2', name: '现货业务', status: 'active' as const, createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' },
    ]
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    mockApi({ [`${API}/bootstrap`]: { ...base, businessPortfolios: portfolios }, [`${API}/customer-groups`]: { customerGroups: [{ id: 'cg-1', name: '广州往来集团', status: 'active', createdAt: '', updatedAt: '' }, secondGroup] } })
    render(<App />)
    await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '全局台账' }))
    for (const view of ['合同', '订单', '对账']) {
      fireEvent.click(screen.getByRole('tab', { name: view }))
      const selector = screen.getByRole('combobox', { name: '选择业务组' })
      fireEvent.click(selector)
      expect(screen.getByRole('option', { name: '广州往来集团 / 现货业务' })).toBeInTheDocument()
      expect(screen.getByRole('option', { name: '上海往来集团 / 现货业务' })).toBeInTheDocument()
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
    expect(tree).toHaveTextContent('广州往来集团')
    expect(tree).toHaveTextContent('华南现货')
    expect(tree).toHaveTextContent('TD-001')
    expect(screen.getByRole('button', { name: /TD-001/ })).toHaveAttribute('aria-current', 'page')
    expect(within(tree).getByRole('button', { name: /广州往来集团 收起/ })).toBeInTheDocument()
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
    fireEvent.click(await screen.findByRole('button', { name: /广州往来集团 展开/ }))
    expect(screen.getByText('未归业务组')).toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: '业务地图树导航' })).getByText(/TD-LEGACY/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '华南现货' }))
    fireEvent.click(screen.getByRole('button', { name: '编辑业务组' }))
    expect(screen.getByRole('dialog', { name: '编辑业务组' })).toBeInTheDocument()
  })
  it('prefills and submits the parent ownership in business map workflows', async () => {
    const mapDeal = { ...deal, businessPortfolioId: 'bp-1', businessPortfolioName: '华南现货' }
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree')
    const fetch = mockApi({
      [`${API}/bootstrap`]: { ...base, businessPortfolios: [{ id: 'bp-1', customerGroupId: 'cg-1', name: '华南现货', status: 'active', createdByAuthUserId: 'u-1', createdAt: '', updatedAt: '' }], capabilities: { ...base.capabilities, createBusinessPortfolios: true } },
      [`${API}/trade-deals`]: { tradeDeals: [mapDeal] },
    })
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /广州往来集团 展开/ }))
    fireEvent.click(screen.getByRole('button', { name: '在“广州往来集团”下新建业务组' }))
    const dialog = screen.getByRole('dialog', { name: '新建业务组' })
    expect(within(dialog).getByLabelText('往来集团')).toHaveTextContent('广州往来集团')
    expect(within(dialog).getByLabelText('业务组名称')).toHaveValue('')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('button', { name: '在“华南现货”下新建具体业务' }))
    const dealDialog = screen.getByRole('dialog', { name: '新建具体业务' })
    expect(within(dealDialog).getByLabelText('往来集团')).toHaveTextContent('广州往来集团')
    expect(within(dealDialog).getByLabelText('业务组')).toHaveTextContent('华南现货')
    fireEvent.click(within(dealDialog).getByRole('combobox', { name: '选择品名' }))
    fireEvent.click(screen.getByRole('option', { name: /标准铜精矿/ }))
    fireEvent.click(within(dealDialog).getByRole('combobox', { name: '选择业务负责人' }))
    fireEvent.click(screen.getByRole('option', { name: '销售甲' }))
    fireEvent.click(within(dealDialog).getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const createRequest = fetch.mock.calls.find(([url, init]) => String(url) === `${API}/input-drafts` && init?.method === 'POST')
    expect(JSON.parse(String(createRequest?.[1]?.body))).toMatchObject({
      formKind: 'trade_deal',
      fields: { customerGroupId: 'cg-1', businessPortfolioId: 'bp-1', productId: 'prod-1', ownerAuthUserId: 'u-sales' },
    })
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
    const fetch = mockApi({
      [`PATCH ${API}/parties/p-s/business-settings`]: { party: supplier },
    })
    render(<App />); await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来主体/ }))
    expect(screen.getByRole('toolbar', { name: '基础资料分类切换' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=masterData'); expect(window.location.search).toContain('subview=parties')
    fireEvent.click(within(screen.getByRole('row', { name: /上海供应商/ })).getByRole('button', { name: '编辑业务资料' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑 Richer 往来主体业务资料' }); fireEvent.click(within(dialog).getByRole('button', { name: '保存业务资料' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties/p-s/business-settings`, expect.objectContaining({ method: 'PATCH' })))
    await waitFor(() => expect(screen.getByRole('tab', { name: /往来主体/ })).toHaveAttribute('aria-selected', 'true'))
    expect(screen.getByRole('table', { name: '往来主体' })).toBeInTheDocument(); expect(screen.queryByRole('table', { name: '业务清单' })).not.toBeInTheDocument()
  })

  it('never treats a result from an older analysis filter as current', () => {
    expect(analysisResultsAreCurrent({ loading: false, loadError: '', appliedFilterKey: 'customer-a||', filterKey: 'customer-b||' })).toBe(false)
    expect(analysisResultsAreCurrent({ loading: false, loadError: '', appliedFilterKey: 'customer-b||', filterKey: 'customer-b||' })).toBe(true)
  })
  it('loads every real Richer read envelope and exposes the global ledger', async () => {
    const fetch = mockApi({ [`${API}/legal-contracts`]: { legalContracts: [legalContract, saleContract] } }); render(<App />)
    expect(await screen.findByText('预估经营毛利')).toBeInTheDocument()
    openGlobalLedger('订单')
    const ledgerSummary = screen.getByRole('group', { name: '全局台账摘要' })
    expect(ledgerSummary).toHaveTextContent('合同待补依据')
    expect(ledgerSummary).toHaveTextContent('已登记订单1 笔')
    expect(screen.getByRole('button', { name: '销售 SO-001 v1' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '采购 PO-001 v1' }))
    const contract = screen.getByRole('dialog', { name: '采购合同 PO-001' })
    expect(within(contract).getByText('订单冻结版本 v1')).toBeInTheDocument()
    fireEvent.click(within(contract).getByRole('button', { name: '关闭' }))
    expect(screen.queryByText('vnull')).not.toBeInTheDocument()
    const brand = screen.getAllByText('Richer', { selector: 'strong' })
      .find(element => element.closest('.sidebar'))?.parentElement
    expect(brand).toHaveTextContent('Richer')
    expect(brand).toHaveTextContent('管理会计')
    for (const path of Object.keys(responses).filter((path) => path !== `${API}/settings/api` && path !== `${API}/customer-titles` && path !== `${API}/folio-intake`)) expect(fetch).toHaveBeenCalledWith(path, expect.any(Object))
    expect(screen.getByRole('toolbar', { name: '全局台账分类切换' })).toBeInTheDocument()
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

    expect(await screen.findByText('未填写订单参考号，2026-08-02，10.000，业务 TD-001')).toBeInTheDocument()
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
    fireEvent.click(screen.getByRole('button', { name: '广州往来集团 展开' }))
    fireEvent.click(screen.getByRole('button', { name: '华南现货 展开' }))
    fireEvent.click(screen.getByRole('button', { name: /TD-001，标准铜精矿/ }))
    fireEvent.click(screen.getByRole('tab', { name: '订单与费用' }))
    fireEvent.click(screen.getByRole('button', { name: '录入运费' }))

    expect(await screen.findByText('未填写订单参考号，2026-08-02，10.000，业务 TD-001，记录号 1234-CA')).toBeInTheDocument()
    expect(screen.getByText('未填写订单参考号，2026-08-02，10.000，业务 TD-001，记录号 1234-CB')).toBeInTheDocument()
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
    expect(footer?.querySelectorAll('.sidebar-user-menu__trigger')).toHaveLength(1)
    expect(footer?.querySelector('strong')).toHaveTextContent('林可')
    expect(footer?.querySelector('.sidebar-user-menu__role')).toHaveTextContent(/^管理员$/)
    expect(footer?.querySelector('.sidebar-user-menu__identity')).not.toHaveTextContent(/范围/)
    expect(screen.getByRole('button', { name: '用户菜单' })).toHaveAttribute('aria-haspopup', 'menu')

    fireEvent.click(screen.getByRole('button', { name: '收起导航' }))
    expect(container.querySelector('.app-shell')).toHaveClass('app-shell--sidebar-collapsed')
    expect(screen.getByRole('button', { name: '展开导航' })).toHaveClass('sidebar-collapse-button')
    expect(footer?.querySelector('strong')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '用户菜单' })).toBeInTheDocument()
  })
  it.each([
    { role: 'sales' as const, isPlatformAdmin: false, label: '业务员' },
    { role: 'finance' as const, isPlatformAdmin: false, label: '财务' },
    { role: 'admin' as const, isPlatformAdmin: false, label: '管理员' },
    { role: 'sales' as const, isPlatformAdmin: true, label: '管理员' },
  ])('shows only the effective role for $role with platform admin=$isPlatformAdmin', async ({ role, isPlatformAdmin, label }) => {
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    mockApi({ [`${API}/bootstrap`]: { ...base, actor: { ...actor, role, isPlatformAdmin } } })
    const { container } = render(<App />)
    await waitFor(() => expect(container.querySelector('.sidebar-user-menu__role')).toHaveTextContent(new RegExp(`^${label}$`)))
    expect(container.querySelector('.sidebar-user-menu__identity')).not.toHaveTextContent(/范围|权限 key|角色键/)
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    expect(container.querySelector('.mobile-header__brand')).toHaveTextContent(`（${label}）`)
    expect(within(screen.getByRole('navigation', { name: '手机导航' })).queryByText(label)).not.toBeInTheDocument()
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
  it('uses shared mobile navigation items without repeating account identity', async () => {
    mockApi(); render(<App />); await screen.findByText('预估经营毛利'); fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const drawer = screen.getByRole('navigation', { name: '手机导航' }); expect(drawer).toHaveClass('mobile-menu')
    for (const label of ['经营看板', '业务地图', '全局台账', '退出登录']) {
      expect(within(drawer).getByRole('button', { name: label })).toHaveClass('mobile-menu__item')
    }
    expect(within(drawer).queryByText('林可')).not.toBeInTheDocument()
    const appSwitchLinks = within(drawer).getAllByRole('link')
    expect(appSwitchLinks.map((link) => link.getAttribute('href'))).toEqual(appSwitchOptionsFor('richer').map((option) => option.href))
    for (const option of appSwitchOptionsFor('richer')) expect(within(drawer).getByRole('link', { name: `${option.label} ${option.description}` })).toBeInTheDocument()
  })
  it('keeps backend write failures visible instead of reporting success', async () => {
    const fetch = mockApi({ [`PATCH ${API}/parties/p-s/business-settings`]: new Response(JSON.stringify({ message: '业务资料版本已更新，请刷新后重试' }), { status: 409, headers: { 'content-type': 'application/json' } }) })
    render(<App />); await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来主体/ }))
    fireEvent.click(within(screen.getByRole('row', { name: /上海供应商/ })).getByRole('button', { name: '编辑业务资料' }))
    fireEvent.click((await screen.findByRole('dialog', { name: '编辑 Richer 往来主体业务资料' })).querySelector('button.primary-button')!)
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties/p-s/business-settings`, expect.objectContaining({ method: 'PATCH' })))
    expect(await screen.findByText('业务资料版本已更新，请刷新后重试')).toBeInTheDocument()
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
    expect(screen.getByRole('group', { name: '业务情况摘要' })).toHaveTextContent('1 笔业务，已登记订单预计')
    fireEvent.click(getBusinessAnalysisRow()); const actionMenu = await screen.findByRole('menu', { name: '业务 TD-001 操作' }); expect(within(actionMenu).getByRole('menuitem', { name: '新建合同' })).toBeInTheDocument(); expect(within(actionMenu).getByRole('menuitem', { name: '编辑业务' })).toBeInTheDocument(); expect(within(actionMenu).getByText('合同列表，1 份')).toBeInTheDocument(); expect(within(actionMenu).getByRole('menuitem', { name: '查看采购合同 PO-001' })).toHaveTextContent('上海供应商'); expect(within(actionMenu).getByRole('menuitem', { name: '查看采购合同 PO-001' })).toHaveTextContent('草稿'); expect(within(actionMenu).queryByText(/TD-001|广州往来集团/)).not.toBeInTheDocument()
    fireEvent.click(within(actionMenu).getByRole('menuitem', { name: '新建合同' })); expect(await screen.findByRole('heading', { name: '新增一份合同' })).toBeInTheDocument(); expect(screen.getByRole('group', { name: '业务归属' })).toBeInTheDocument(); expect(screen.getByLabelText('关联业务')).toHaveTextContent('广州往来集团，铜精矿，标准铜精矿'); expect(screen.queryByRole('combobox', { name: '选择关联业务' })).not.toBeInTheDocument(); expect(screen.getByRole('tab', { name: '新增采购合同' })).toBeInTheDocument(); expect(screen.getByRole('tab', { name: '新增销售合同' })).toBeInTheDocument(); expect(screen.getByLabelText('合同编号')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toBeInTheDocument()
    expect(screen.getByLabelText('合同数量')).toBeInTheDocument(); expect(screen.getByLabelText('合同单价')).toBeInTheDocument(); expect(screen.queryByRole('table', { name: '合同其他费用' })).not.toBeInTheDocument(); expect(screen.getByText(/运输、仓储等其他成本请在合同建立背靠背关系后单独追加/)).toBeInTheDocument()
    const purchaseTab = screen.getByRole('tab', { name: /采购合同/ }); const saleTab = screen.getByRole('tab', { name: /销售合同/ })
    expect(purchaseTab).toHaveAttribute('tabindex', '0'); expect(saleTab).toHaveAttribute('tabindex', '-1')
    fireEvent.keyDown(purchaseTab, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByRole('tab', { name: /销售合同/ })).toHaveAttribute('aria-selected', 'true')); expect(screen.getByRole('tab', { name: /销售合同/ })).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('combobox', { name: '选择客户往来主体' })).toBeInTheDocument()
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


})
