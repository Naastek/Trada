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
  it('keeps old ledger URLs working through the contract management view', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=settlements&source=old-ledger#reconciliation')
    mockApi()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '合同管理', level: 1 })).toBeInTheDocument()
    expect(window.location.search).toContain('view=globalLedger')
    expect(window.location.hash).toBe('#reconciliation')
  })

  it('browses single-layer business projects, enters detail tabs, and returns to the project list', async () => {
    const secondGroup = { id: 'cg-2', name: '上海往来集团', status: 'active' as const, createdAt: '', updatedAt: '' }
    const secondDeal = { ...deal, id: 'd-2', code: 'TD-002', name: '华东起酥油', customerGroupId: 'cg-2', customerGroupName: '上海往来集团', businessPortfolioId: null, businessPortfolioName: null }
    mockApi({
      [`${API}/customer-groups`]: { customerGroups: [{ id: 'cg-1', name: '广州往来集团', status: 'active', createdAt: '', updatedAt: '' }, secondGroup] },
      [`${API}/trade-deals`]: { tradeDeals: [deal, secondDeal] },
    })
    render(<App />)
    await screen.findByText('合同资金与利润摘要')
    openBusinessLedger()

    const table = await screen.findByRole('table', { name: '业务项目列表' })
    expect(within(table).getByText('华南现货')).toBeInTheDocument()
    expect(within(table).getByText('华东起酥油')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('combobox', { name: '选择客户集团' }))
    fireEvent.click(screen.getByRole('option', { name: '上海往来集团' }))
    expect(within(table).getByText('华东起酥油')).toBeInTheDocument()
    expect(within(table).queryByText('华南现货')).not.toBeInTheDocument()

    fireEvent.click(within(table).getByRole('button', { name: '进入' }))
    expect(await screen.findByRole('heading', { name: '上海往来集团 · 华东起酥油', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '概览与测算' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: /采销合同/ }))
    expect(screen.getByRole('tab', { name: /采销合同/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: /费用与附件/ }))
    expect(screen.getByRole('tab', { name: /费用与附件/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('button', { name: '返回项目列表' }))
    expect(await screen.findByRole('table', { name: '业务项目列表' })).toBeInTheDocument()
  })

  it('uses responsive contract cards and a single primary action in a narrow selected business project', async () => {
    setViewport(390)
    window.history.replaceState({}, '', '/trada/richer/?view=business&deal=d-1&tab=contracts')
    mockApi()
    render(<App />)

    expect(await screen.findByRole('heading', { name: '当前业务合同', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回项目列表' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增合同' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开合同 PO-001 操作' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '当前业务合同' })).not.toBeInTheDocument()
  })

  it('restores a selected business project from URL and preserves hash while switching tabs', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&deal=d-1&tab=contracts#map')
    mockApi()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '当前业务合同', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /采销合同/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: /费用与附件/ }))
    expect(screen.getByRole('tab', { name: /费用与附件/ })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('tab=documents')
    expect(window.location.hash).toBe('#map')
  })

  it('creates a single-layer business project without portfolio or product prerequisite', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business')
    const fetch = mockApi()
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '新建业务项目' }))
    const dealDialog = await screen.findByRole('dialog', { name: '新建业务项目' })
    expect(within(dealDialog).queryByRole('combobox', { name: '选择业务组' })).not.toBeInTheDocument()
    expect(within(dealDialog).queryByRole('combobox', { name: '选择品名' })).not.toBeInTheDocument()
    fireEvent.click(within(dealDialog).getByRole('combobox', { name: '选择往来集团' }))
    fireEvent.click(screen.getByRole('option', { name: '广州往来集团' }))
    fireEvent.change(within(dealDialog).getByLabelText('业务项目名称'), { target: { value: '正新薯条' } })
    fireEvent.click(within(dealDialog).getByRole('combobox', { name: '选择项目负责人' }))
    fireEvent.click(screen.getByRole('option', { name: '销售甲' }))
    fireEvent.click(within(dealDialog).getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const createRequest = fetch.mock.calls.find(([url, init]) => String(url) === `${API}/input-drafts` && init?.method === 'POST')
    expect(JSON.parse(String(createRequest?.[1]?.body))).toMatchObject({
      formKind: 'trade_deal',
      fields: { customerGroupId: 'cg-1', name: '正新薯条', ownerAuthUserId: 'u-sales' },
    })
  })

  it('allows recording a project-direct cost without requiring a contract link', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&deal=d-1&tab=documents')
    mockApi({ [`${API}/contract-links`]: { contractLinks: [] } })
    render(<App />)
    expect(await screen.findByText('当前项目暂无费用记录')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: '记一笔项目费用' })[0]!)
    const dialog = await screen.findByRole('dialog', { name: '记一笔项目费用' })
    expect(within(dialog).getByText(/费用直接归属业务项目「华南现货」，无需先建立背靠背关系/)).toBeInTheDocument()
  })
  it('falls back from a URL-selected page the actor cannot access and normalizes the URL', async () => {
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean> }
    window.history.replaceState({}, '', '/trada/richer/?view=settings&subview=calendar&source=bookmark#guard')
    mockApi({
      [`${API}/bootstrap`]: {
        ...base,
        actor: { ...actor, role: 'sales' as const },
        capabilities: { ...base.capabilities, manageApiSettings: false, rebuildReporting: false, manageMasterData: false },
      },
    })
    render(<App />)

    expect(await screen.findByRole('heading', { name: '登记合同', level: 1 })).toBeInTheDocument()
    expect(navButton('登记合同')).toHaveAttribute('aria-current', 'page')
    const params = new URLSearchParams(window.location.search)
    expect(params.get('view')).toBe('entry')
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

  it('keeps legacy party business settings editable inside 系统设置 without a duplicate sidebar page', async () => {
    const supplier = { id: 'p-s', name: '上海供应商', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['supplier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }
    const fetch = mockApi({
      [`PATCH ${API}/parties/p-s/business-settings`]: { party: supplier },
    })
    render(<App />); await screen.findByText('合同资金与利润摘要')
    fireEvent.click(screen.getByRole('button', { name: '系统设置' }))
    expect(await screen.findByText('展开历史旧资料关联与本地业务配置')).toBeInTheDocument()
    fireEvent.click(screen.getByText('展开历史旧资料关联与本地业务配置'))
    fireEvent.click(within(screen.getByRole('row', { name: /上海供应商/ })).getByRole('button', { name: '编辑业务资料' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑 Richer 往来主体业务资料' }); fireEvent.click(within(dialog).getByRole('button', { name: '保存业务资料' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties/p-s/business-settings`, expect.objectContaining({ method: 'PATCH' })))
    expect(screen.getByRole('table', { name: '历史往来主体' })).toBeInTheDocument()
  })

  it('never treats a result from an older analysis filter as current', () => {
    expect(analysisResultsAreCurrent({ loading: false, loadError: '', appliedFilterKey: 'customer-a||', filterKey: 'customer-b||' })).toBe(false)
    expect(analysisResultsAreCurrent({ loading: false, loadError: '', appliedFilterKey: 'customer-b||', filterKey: 'customer-b||' })).toBe(true)
  })
  it('loads every real Richer read envelope and exposes the contract ledger', async () => {
    const fetch = mockApi({ [`${API}/legal-contracts`]: { legalContracts: [legalContract, saleContract] } }); render(<App />)
    expect(await screen.findByText('合同资金与利润摘要')).toBeInTheDocument()
    openGlobalLedger('合同')
    const ledgerSummary = screen.getByRole('group', { name: '合同管理摘要' })
    expect(ledgerSummary).toHaveTextContent('合同待补依据')
    const brand = screen.getAllByText('Richer', { selector: 'strong' })
      .find(element => element.closest('.sidebar'))?.parentElement
    expect(brand).toHaveTextContent('Richer')
    expect(brand).toHaveTextContent('管理会计')
    for (const path of Object.keys(responses).filter((path) => path !== `${API}/settings/api` && path !== `${API}/customer-titles` && path !== `${API}/folio-intake`)) expect(fetch).toHaveBeenCalledWith(path, expect.any(Object))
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

    await screen.findByText('合同资金与利润摘要')
    fireEvent.click(screen.getByRole('button', { name: '权限与审计' }))

    expect(await screen.findByText('未填写订单参考号，2026-08-02，10.000，业务 TD-001')).toBeInTheDocument()
    expect(screen.getAllByText('记录标识')).toHaveLength(2)
    expect(screen.getByText(anonymousExecutionId)).toBeInTheDocument()
    expect(screen.getByText('完成执行依据')).toBeInTheDocument()
    expect(screen.getByText('PO-Q-001')).toBeInTheDocument()
  })
  // Order & freight entry tab UI is postponed to the order-integration phase.
  it.skip('gives colliding blank-reference freight choices distinct controlled record numbers', async () => {
    const firstId = '12345678-1234-4234-8234-123456789aca'
    const secondId = '12345678-1234-4234-8234-123456789acb'
    mockApi({ [`${API}/executions`]: { executions: [firstId, secondId].map((id) => ({ ...execution, id, reference: '' })) } })
    render(<App />)

    await screen.findByText('合同资金与利润摘要')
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
    await screen.findByText('合同资金与利润摘要')

    const navigation = screen.getByRole('navigation', { name: 'Richer 主导航' })
    expect(navigation).toHaveClass('nav-list')
    expect(navigation).toHaveClass('richer-nav')
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent)).toEqual(['登记合同', '资金与利润', '合同管理', '业务项目', '权限与审计', '系统设置'])
    const coreGroup = within(navigation).getByRole('region', { name: '核心业务' })
    expect(coreGroup).toHaveClass('richer-nav-group')
    expect(within(coreGroup).getAllByRole('button').map((button) => button.textContent)).toEqual(['登记合同', '资金与利润', '合同管理', '业务项目'])
    expect(within(within(navigation).getByRole('region', { name: '系统管理' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['权限与审计', '系统设置'])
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
    await screen.findByText('合同资金与利润摘要')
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
    const currentView = await screen.findByRole('button', { name: '资金与利润' })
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
    await screen.findByText('合同资金与利润摘要')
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
  it('contains oversized decimal metrics and renders PostgreSQL timestamps as business dates', async () => {
    const huge = '11999999999980014.48'
    mockApi({
      [`${API}/executions`]: { executions: [{ ...execution, executionDate: '2026-08-02T16:00:00.000Z' }] },
      [`${API}/reporting/summary`]: {
        summary: {
          ...reportingSummary,
          contractAnalysis: {
            ...reportingSummary.contractAnalysis,
            byCurrency: [{
              ...reportingSummary.contractAnalysis.byCurrency[0],
              estimatedContributionMarginAmount: huge,
              cash: { ...reportingSummary.contractAnalysis.byCurrency[0].cash, peakDate: '2026-08-02' },
            }],
          },
        },
      },
    })
    render(<App />); expect(await screen.findByRole('group', { name: '合同资金与利润摘要' })).toHaveTextContent('11,999,999,999,980,014.48 CNY')
    expect(screen.queryByText('2026-08-02T16:00:00.000Z')).not.toBeInTheDocument()
  })
  it('uses shared mobile navigation items without repeating account identity', async () => {
    mockApi(); render(<App />); await screen.findByText('合同资金与利润摘要'); fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const drawer = screen.getByRole('navigation', { name: '手机导航' }); expect(drawer).toHaveClass('mobile-menu')
    for (const label of ['登记合同', '资金与利润', '合同管理', '业务项目', '退出登录']) {
      expect(within(drawer).getByRole('button', { name: label })).toHaveClass('mobile-menu__item')
    }
    expect(within(drawer).queryByText('林可')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '打开软件切换' }))
    const appSwitchNav = await screen.findByRole('navigation', { name: '切换软件' })
    const appSwitchLinks = within(appSwitchNav).getAllByRole('link')
    expect(appSwitchLinks.map((link) => link.getAttribute('href'))).toEqual(appSwitchOptionsFor('richer').map((option) => option.href))
    for (const option of appSwitchOptionsFor('richer')) expect(within(appSwitchNav).getByRole('link', { name: `${option.label} ${option.description}` })).toBeInTheDocument()
  })
  it('keeps backend write failures visible instead of reporting success', async () => {
    const fetch = mockApi({ [`PATCH ${API}/parties/p-s/business-settings`]: new Response(JSON.stringify({ message: '业务资料版本已更新，请刷新后重试' }), { status: 409, headers: { 'content-type': 'application/json' } }) })
    render(<App />); await screen.findByText('合同资金与利润摘要')
    fireEvent.click(screen.getByRole('button', { name: '系统设置' }))
    fireEvent.click(await screen.findByText('展开历史旧资料关联与本地业务配置'))
    fireEvent.click(within(screen.getByRole('row', { name: /上海供应商/ })).getByRole('button', { name: '编辑业务资料' }))
    fireEvent.click((await screen.findByRole('dialog', { name: '编辑 Richer 往来主体业务资料' })).querySelector('button.primary-button')!)
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties/p-s/business-settings`, expect.objectContaining({ method: 'PATCH' })))
    expect(await screen.findByText('业务资料版本已更新，请刷新后重试')).toBeInTheDocument()
  })
  it('consolidates project overview, search, contract creation, and editing in the 业务项目 window', async () => {
    mockApi(); render(<App />); await screen.findByText('合同资金与利润摘要'); openBusinessLedger()
    const table = screen.getByRole('table', { name: '业务项目列表' })
    expect(within(table).getByText('华南现货')).toBeInTheDocument()
    expect(within(table).getByText('广州往来集团')).toBeInTheDocument()
    expect(within(table).getByText('林可')).toBeInTheDocument()
    expect(within(table).getByText('进行中')).toBeInTheDocument()
    expect(within(table).getByText('¥2,800.00')).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索业务项目' }), { target: { value: '不存在的项目' } })
    expect(await within(table).findByText('没有匹配的业务项目')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索业务项目' }), { target: { value: '' } })

    fireEvent.click(within(getBusinessAnalysisRow()).getByRole('button', { name: '+合同' }))
    expect(await screen.findByRole('heading', { name: '新增一份合同' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '业务归属' })).toBeInTheDocument()
    expect(screen.getByLabelText('所属业务项目')).toHaveTextContent('广州往来集团 · 华南现货')
    expect(screen.queryByRole('combobox', { name: '选择所属业务项目' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '新增采购合同' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '新增销售合同' })).toBeInTheDocument()
    const purchaseTab = screen.getByRole('tab', { name: /采购合同/ }); const saleTab = screen.getByRole('tab', { name: /销售合同/ })
    expect(purchaseTab).toHaveAttribute('tabindex', '0'); expect(saleTab).toHaveAttribute('tabindex', '-1')
    fireEvent.keyDown(purchaseTab, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByRole('tab', { name: /销售合同/ })).toHaveAttribute('aria-selected', 'true'))
    expect(screen.getByRole('combobox', { name: '选择客户往来主体' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成录入' })).toBeEnabled()
  })

  // Order entry & recognition UI tab is postponed to the order-integration phase.
  it.skip('explains where executed quantity comes from and exposes order recognition at entry', async () => {
    mockApi(); render(<App />); await screen.findByText('合同资金与利润摘要')
    openGlobalLedger('订单')
    expect(screen.queryByText(/已执行数量来自订单/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '订单记录说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('已执行数量来自订单；支持手填或 AI 识别，暂不支持 Excel 导入。')
    openOrderEntry()
    expect(await screen.findByRole('heading', { name: '登记订单' })).toBeInTheDocument()
    expect(screen.getByText('订单识别回填')).toBeInTheDocument()
    expect(screen.getByText(/可填入参考号、日期和数量/)).toBeInTheDocument()
  })

  it('edits a business project directly from the project list', async () => {
    mockApi(); render(<App />); await screen.findByText('合同资金与利润摘要'); openBusinessLedger()
    fireEvent.click(within(getBusinessAnalysisRow()).getByRole('button', { name: '编辑' }))
    expect(await screen.findByRole('dialog', { name: '编辑业务项目' })).toBeInTheDocument()
  })

  it('archives a business project from the list after explaining the effect', async () => {
    const fetch = mockApi({
      [`POST ${API}/trade-deals/${deal.id}/archive`]: { tradeDeal: { ...deal, status: 'closed' } },
    })
    render(<App />)
    await screen.findByText('合同资金与利润摘要')
    openBusinessLedger()
    fireEvent.click(within(getBusinessAnalysisRow()).getByRole('button', { name: '归档' }))
    const dialog = await screen.findByRole('dialog', { name: '确认归档业务项目' })
    expect(within(dialog).getByText('项目下的合同、费用、对账和文件会完整保留。')).toBeInTheDocument()
    expect(within(dialog).getByText('归档后项目只读，不能再新增合同或费用。')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '确认归档' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/trade-deals/${deal.id}/archive`, expect.objectContaining({ method: 'POST' })))
  })

  it('deletes an empty business project directly from the project list', async () => {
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
    await screen.findByText('合同资金与利润摘要')
    openBusinessLedger()
    fireEvent.click(within(getBusinessAnalysisRow()).getByRole('button', { name: '删除' }))
    await confirmGuidedDelete('业务')
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/trade-deals/${emptyDeal.id}`, expect.objectContaining({ method: 'DELETE' })))
  })

  it('keeps the Folio master-data center link accessible from 业务项目', async () => {
    mockApi(); render(<App />); await screen.findByText('合同资金与利润摘要'); openBusinessLedger()
    const folioLink = screen.getByRole('link', { name: '打开 Folio 资料中心' })
    expect(folioLink.getAttribute('href')).toContain('/trada/folio/')
  })


})
