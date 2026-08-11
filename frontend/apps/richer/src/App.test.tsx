import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App'

const actor = { authUserId: 'u-1', username: 'lin', displayName: '林可', role: 'admin' as const, isPlatformAdmin: false }
const API = '/trada/richer/api'
const deal = { id: 'd-1', code: 'TD-001', productId: 'prod-1', productName: '标准铜精矿', category: '铜精矿', ownerAuthUserId: 'u-1', committedQuantity: '100.000', executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', currency: 'CNY' as const, status: 'active' as const, currentTermsVersion: 1, terms: [{ version: 1, taxBasis: 'tax_inclusive' as const, purchasePartyId: 'p-s', salePartyId: 'p-c', purchaseUnitPrice: '100', saleUnitPrice: '130', purchaseTaxRate: '9', saleTaxRate: '13', purchasePriceBasis: 'delivered' as const, salePriceBasis: 'delivered' as const, purchasePaymentDays: 0, salePaymentDays: 0, directCosts: [], createdAt: '2026-08-01T00:00:00Z' }], createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-01T00:00:00Z' }
const execution = { id: 'e-1', dealId: 'd-1', termsVersion: 1, executionDate: '2026-08-02', quantity: '10.000', reference: 'EX-001', status: 'posted' as const, createdByAuthUserId: 'u-1', createdAt: '2026-08-02T00:00:00Z', profitSnapshot: { id: 'ps-1', executionId: 'e-1', dealId: 'd-1', termsVersion: 1, revision: 1, policyVersion: 'richer-contribution-v1', taxBasis: 'tax_inclusive' as const, quantity: '10.000', revenueAmount: '1300.00', purchaseCostAmount: '1000.00', freightCostAmount: '0.00', allocatedDirectCostAmount: '0.00', contributionMarginAmount: '300.00', contributionMarginRate: '23.08', inputHash: 'hash', createdAt: '2026-08-02T00:00:00Z' } }
const legalContract = { id: 'lc-1', dealId: 'd-1', direction: 'purchase' as const, partyId: 'p-s', contractNumber: 'PO-001', signedDate: '2026-08-01', effectiveDate: '2026-08-02', expiryDate: '2027-08-01', status: 'draft' as const, currentRevision: 1, revisions: [{ id: 'lcr-1', contractId: 'lc-1', revisionNumber: 1, amendmentType: 'initial' as const, changeReason: '初始版本', contractNumber: 'PO-001', signedDate: '2026-08-01', effectiveDate: '2026-08-02', expiryDate: '2027-08-01', status: 'draft' as const, createdByAuthUserId: 'u-1', createdAt: '2026-08-01T00:00:00Z' }], createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-01T00:00:00Z' }
const responses: Record<string, unknown> = {
  [`${API}/bootstrap`]: { actor, capabilities: { manageMasterData: true, createDeals: true, assignDealOwners: true, recordExecutions: true, recordFreight: true, manageContracts: true, uploadDocuments: true, settle: true, rebuildReporting: true, viewAudit: true, globalReporting: true }, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true },
  [`${API}/profiles`]: { profiles: [{ authUserId: 'u-sales', displayName: '销售甲', role: 'sales' }] },
  [`${API}/parties`]: { parties: [{ id: 'p-s', name: '上海供应商', taxId: null, roles: ['supplier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }, { id: 'p-c', name: '广州客户', taxId: null, roles: ['customer'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }, { id: 'p-t', name: '物流商', taxId: null, roles: ['carrier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/categories`]: { categories: [{ id: 'cat-1', name: '铜精矿', status: 'active' }] },
  [`${API}/own-entities`]: { ownEntities: [{ id: 'oe-1', name: '上海自有贸易有限公司', shortName: '上海自营', taxId: '91310000TEST', status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/products`]: { products: [{ id: 'prod-1', code: 'CU-001', name: '标准铜精矿', categoryId: 'cat-1', specification: 'Cu 25%', unit: '吨', status: 'active', createdAt: '', updatedAt: '' }] },
  [`${API}/trade-deals`]: { tradeDeals: [deal] }, [`${API}/legal-contracts`]: { legalContracts: [legalContract] }, [`${API}/executions`]: { executions: [execution] }, [`${API}/freight-orders`]: { freightOrders: [] }, [`${API}/settlement-periods`]: { settlementPeriods: [] }, [`${API}/documents`]: { documents: [] },
  [`${API}/reporting/summary`]: { summary: { scope: 'global', currency: 'CNY', estimatedRevenueAmount: '1300.00', estimatedPurchaseCostAmount: '1000.00', estimatedFreightCostAmount: '0.00', estimatedDirectCostAmount: '0.00', estimatedContributionMarginAmount: '300.00', estimatedNetReceivablePosition: '1300.00', executionCount: 1, generatedAt: '2026-08-02T00:00:00Z' } },
  [`${API}/audit`]: { auditEvents: [{ id: 'a-1', action: 'execution.posted', actorAuthUserId: 'u-1', targetType: 'execution', targetId: 'e-1', reason: 'Richer business operation', createdAt: '2026-08-02T00:00:00Z' }] },
}
function json(body: unknown, status = 200) { return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) }
function mockApi(overrides: Record<string, unknown> = {}, postStatus = 201, logoutStatus = 200) {
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const body = { ...responses, ...overrides }[url]
    if (init?.method === 'POST') {
      if (url.endsWith('/auth/logout')) return json(logoutStatus === 200 ? { ok: true } : { message: '退出失败，请重试' }, logoutStatus)
      return json({ message: '往来单位名称或税号已存在' }, postStatus)
    }
    return json(body ?? { message: 'not found' }, body ? 200 : 404)
  })
  vi.stubGlobal('fetch', fetch); return fetch
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('Richer management accounting workspace', () => {
  it('loads every real Richer read envelope and shows global scope', async () => {
    const fetch = mockApi(); render(<App />)
    expect(await screen.findByText('预估贡献毛利')).toBeInTheDocument()
    const brand = screen.getAllByText('Richer', { selector: 'strong' })[0].parentElement
    expect(brand).toHaveTextContent('Richer')
    expect(brand).toHaveTextContent('管理会计')
    for (const path of Object.keys(responses)) expect(fetch).toHaveBeenCalledWith(path, expect.any(Object))
    expect(screen.getAllByText(/全局范围/).length).toBeGreaterThan(0)
  })
  it('uses the shared desktop sidebar layout and footer chrome', async () => {
    mockApi(); const { container } = render(<App />)
    await screen.findByText('预估贡献毛利')

    const navigation = screen.getByRole('navigation', { name: 'Richer 主导航' })
    expect(navigation).toHaveClass('nav-list')
    expect(navigation).toHaveClass('richer-nav')
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent)).toEqual(['工作台', '业务中心', '合同台账', '执行与成本', '对账单', '经营分析', '资料中心', '权限与审计'])
    expect(within(navigation).getByRole('region', { name: '业务闭环' })).toBeInTheDocument()
    expect(within(navigation).getByRole('region', { name: '资料与治理' })).toBeInTheDocument()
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
  it('shows one shared logout error with a retry action on mobile', async () => {
    const fetch = mockApi({}, 201, 503); render(<App />)
    await screen.findByText('预估贡献毛利')
    fireEvent.click(screen.getByRole('button', { name: '打开手机菜单' }))
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('退出失败，请重试')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '重试退出' }))
    await waitFor(() => expect(fetch.mock.calls.filter(([input]) => String(input).endsWith('/auth/logout'))).toHaveLength(2))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })
  it('contains oversized decimal metrics and renders PostgreSQL execution timestamps as business dates', async () => {
    const huge = '11999999999980014.48'
    mockApi({ [`${API}/executions`]: { executions: [{ ...execution, executionDate: '2026-08-02T16:00:00.000Z' }] }, [`${API}/reporting/summary`]: { summary: { scope: 'global', currency: 'CNY', estimatedRevenueAmount: huge, estimatedPurchaseCostAmount: '0.00', estimatedFreightCostAmount: '0.00', estimatedDirectCostAmount: '0.00', estimatedContributionMarginAmount: huge, estimatedNetReceivablePosition: huge, executionCount: 1, generatedAt: '2026-08-02T00:00:00Z' } } })
    render(<App />); expect((await screen.findAllByTitle(huge))[0].closest('.richer-metric')).toHaveClass('richer-metric--positive')
    expect(screen.getByText('2026-08-02')).toBeInTheDocument(); expect(screen.queryByText('2026-08-02T16:00:00.000Z')).not.toBeInTheDocument()
  })
  it('opens a single-column, accessible mobile drawer with compact account actions', async () => {
    mockApi(); render(<App />); await screen.findByText('预估贡献毛利'); fireEvent.click(screen.getByRole('button', { name: '打开手机菜单' }))
    const drawer = screen.getByRole('navigation', { name: '手机导航' }); expect(drawer).toHaveClass('mobile-menu')
    const content = drawer.querySelector('.richer-mobile-menu-content'); expect(content).not.toBeNull(); expect(content?.querySelector('nav')).toBeNull()
    expect(content?.querySelector('.richer-mobile-menu__nav')).not.toBeNull(); expect(content?.textContent).toContain('工作台'); expect(content?.textContent).toContain('林可'); expect(screen.getByRole('button', { name: '退出登录' })).toBeInTheDocument()
  })
  it('keeps backend write failures visible instead of reporting success', async () => {
    const fetch = mockApi({}, 409); render(<App />)
    await screen.findByText('预估贡献毛利'); fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); fireEvent.click(screen.getByRole('button', { name: '新增往来单位' })); fireEvent.change(screen.getByLabelText('单位名称'), { target: { value: '重复单位' } }); fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties`, expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('往来单位名称或税号已存在')).toBeInTheDocument()
  })
  it('lists legal contracts and opens a procurement or sales contract form from its deal', async () => {
    mockApi(); render(<App />); await screen.findByText('预估贡献毛利'); fireEvent.click(screen.getByRole('button', { name: '业务中心' }))
    expect(await screen.findByText('PO-001')).toBeInTheDocument(); expect(screen.getByText('上游合同')).toBeInTheDocument(); expect(screen.getByText('上海供应商')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新增合同' })); expect(await screen.findByRole('heading', { name: '新增采购或销售合同' })).toBeInTheDocument(); expect(screen.getByText('合同方向')).toBeInTheDocument(); expect(screen.getByLabelText('合同编号')).toBeInTheDocument()
  })
  it('derives the category from the selected product and keeps create actions inside dropdowns', async () => {
    mockApi(); render(<App />); await screen.findByText('预估贡献毛利'); fireEvent.click(screen.getByRole('button', { name: '业务中心' })); fireEvent.click(screen.getByRole('button', { name: '新增业务' }))
    expect(screen.getByRole('group', { name: '基础信息' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '采购信息' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '销售信息' })).toBeInTheDocument()
    expect(screen.getByLabelText('业务编号')).toHaveValue('保存后按日期和下游客户首字母自动生成')
    expect(screen.getByLabelText('业务编号')).toBeDisabled()
    expect(screen.getByText('币种')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择采购税点' })).toHaveTextContent('13%')
    expect(screen.getByRole('combobox', { name: '选择销售税点' })).toHaveTextContent('13%')
    expect(screen.queryByRole('button', { name: '新建品类' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择品名' }))
    fireEvent.click(screen.getByRole('option', { name: '标准铜精矿' }))
    expect(screen.getByLabelText('品类')).toHaveValue('铜精矿')
    expect(screen.getByLabelText('品类')).toBeDisabled()
    fireEvent.click(screen.getByRole('combobox', { name: '选择品名' }))
    fireEvent.click(screen.getByRole('button', { name: '新增产品' }))
    expect(screen.getByText('新增产品', { selector: 'strong' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择所属品类' }))
    fireEvent.click(screen.getByRole('button', { name: '新增品类' }))
    expect(screen.getByLabelText('新品类名称')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择采购税点' }))
    fireEvent.click(screen.getByRole('button', { name: '新增采购税点' }))
    fireEvent.change(screen.getByLabelText('新增采购税点（%）'), { target: { value: '5.5' } })
    fireEvent.click(screen.getByRole('button', { name: '添加税点' }))
    expect(screen.getByRole('combobox', { name: '选择采购税点' })).toHaveTextContent('5.5%')
  })
  it('provides a contract-center loop and multi-role Party editing', async () => {
    mockApi(); render(<App />); await screen.findByText('预估贡献毛利')
    fireEvent.click(screen.getByRole('button', { name: '合同台账' }))
    expect(await screen.findByRole('heading', { name: '背靠背合同台账' })).toBeInTheDocument()
    expect(screen.getByText('合同 v1 · 文件 0 版')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新增修订' }))
    expect(await screen.findByRole('heading', { name: '新增合同修订' })).toBeInTheDocument()
    expect(screen.getByLabelText('合同编号')).toHaveValue('PO-001')
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
    fireEvent.click(screen.getByRole('tab', { name: /往来单位/ }))
    const supplierRow = screen.getByRole('row', { name: /上海供应商/ })
    expect(within(supplierRow).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['上海供应商', '供应商', '—', '启用', '编辑'])
    fireEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]!)
    expect(await screen.findByRole('heading', { name: '编辑往来单位' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '供应商' })).toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: '客户' }))
    expect(screen.getByRole('checkbox', { name: '客户' })).toBeChecked()
  })
  it('groups the business, own-entity, category, and product catalogs in one master-data panel', async () => {
    mockApi(); render(<App />); await screen.findByText('预估贡献毛利'); fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
    expect(screen.getByRole('heading', { name: '资料中心', level: 2 })).toBeInTheDocument()
    expect(screen.getAllByRole('tab')).toHaveLength(5)
    expect(screen.getByRole('tab', { name: /业务清单/ })).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('业务清单1')
    expect(screen.getByText('TD-001')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('tab', { name: /业务清单/ }), { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: /自有主体/ })).toHaveAttribute('tabindex', '0')
    fireEvent.click(screen.getByRole('tab', { name: /自有主体/ })); expect(screen.getByText('上海自有贸易有限公司')).toBeInTheDocument(); expect(screen.getByRole('button', { name: '新增自有主体' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /品类/ })); expect(screen.getByText('铜精矿')).toBeInTheDocument(); expect(screen.getAllByText('1', { selector: 'td' }).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: /产品信息/ })); expect(screen.getByText('CU-001')).toBeInTheDocument(); expect(screen.getByText('Cu 25%')).toBeInTheDocument()
  })
  it('renders a 401 as a PassAuth redirect and 403 as a durable access denial', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ message: '请先登录 PassAuth' }, 401))); const first = render(<App />); expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument(); first.unmount()
    vi.stubGlobal('fetch', vi.fn(() => json({ message: 'Richer 本地账号不存在或已停用' }, 403))); render(<App />); expect(await screen.findByText('暂无 Richer 访问权限')).toBeInTheDocument()
  })
  it('organizes Richer around the PRD business loop instead of separate object pages', async () => {
    mockApi(); render(<App />); await screen.findByRole('heading', { name: '业务闭环' })
    expect(screen.getByRole('button', { name: '工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '业务中心' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '合同台账' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '对账单' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '执行与成本' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '经营分析' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '执行单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '运费分析' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '执行与成本' }))
    expect(screen.getByRole('button', { name: '登记执行' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '录入运费' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '运费与成本分摊' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '快照预估毛利' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '经营分析' }))
    expect(screen.getByText('预估收入')).toBeInTheDocument()
    expect(screen.getByText('预估采购成本')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '对账单' }))
    expect(screen.getByRole('heading', { name: '上下游对账规则' })).toBeInTheDocument()
    expect(screen.getByText('待核对先提交核对，再逐行确认；确认会锁定整个期间并生成不可覆盖的修订，纠错必须重开。').closest('.state-block')).toBeNull()
  })
  it('gives sales an owner-scoped journey without settlement writes', async () => {
    const salesActor = { ...actor, authUserId: 'u-sales', displayName: '销售甲', role: 'sales' as const }
    const salesCapabilities = { manageMasterData: false, createDeals: true, assignDealOwners: false, recordExecutions: true, recordFreight: true, manageContracts: true, uploadDocuments: true, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: false }
    mockApi({
      [`${API}/bootstrap`]: { actor: salesActor, capabilities: salesCapabilities, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true },
      [`${API}/reporting/summary`]: { summary: { scope: 'owner', currency: 'CNY', estimatedRevenueAmount: '1300.00', estimatedPurchaseCostAmount: '1000.00', estimatedFreightCostAmount: '0.00', estimatedDirectCostAmount: '0.00', estimatedContributionMarginAmount: '300.00', estimatedNetReceivablePosition: '1300.00', executionCount: 1, generatedAt: '2026-08-02T00:00:00Z' } },
      [`${API}/settlement-periods`]: { settlementPeriods: [{ id: 's-sales', dealId: 'd-1', partyId: 'p-c', direction: 'receivable', periodStart: '2026-08-01', periodEnd: '2026-08-31', status: 'open', currentRevision: 0, revisions: [], adjustments: [], createdAt: '', updatedAt: '' }] },
    })
    render(<App />); expect(await screen.findByRole('heading', { name: '我的业务工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '经营分析' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '权限与审计' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '执行与成本' })); expect(screen.getByRole('button', { name: '录入运费' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '对账单' })); expect(screen.getByText(/销售只能查看本人业务/)).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '提交核对' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '经营分析' })); expect(screen.getByRole('heading', { name: '我的利润与资金头寸' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '重建快照' })).not.toBeInTheDocument()
  })
  it('hides every write entry point when its capability is disabled', async () => {
    const noWrites = { manageMasterData: false, createDeals: false, assignDealOwners: false, recordExecutions: false, recordFreight: false, manageContracts: false, uploadDocuments: false, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: true }
    mockApi({ [`${API}/bootstrap`]: { actor, capabilities: noWrites, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true } }); render(<App />)
    await screen.findByText('预估贡献毛利'); fireEvent.click(screen.getByRole('button', { name: '业务中心' })); expect(screen.queryByRole('button', { name: '新增业务' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增条款版本' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增合同' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '执行与成本' })); expect(screen.queryByRole('button', { name: '登记执行' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '录入运费' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); expect(screen.queryByRole('button', { name: '新增往来单位' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '上传资料' })).not.toBeInTheDocument()
  })
  it('confirms every execution inside a period and never includes an out-of-period execution', async () => {
    const insideExecution = { ...execution, id: 'e-2', executionDate: '2026-08-03', reference: 'EX-002', profitSnapshot: { ...execution.profitSnapshot, id: 'ps-2', executionId: 'e-2' } }
    const outsideExecution = { ...execution, id: 'e-out', executionDate: '2026-09-01', reference: 'EX-OUT', profitSnapshot: { ...execution.profitSnapshot, id: 'ps-out', executionId: 'e-out' } }
    const period = { id: 's-1', dealId: 'd-1', partyId: 'p-c', direction: 'receivable' as const, periodStart: '2026-08-01', periodEnd: '2026-08-31', status: 'under_review' as const, currentRevision: 0, revisions: [], adjustments: [], createdAt: '', updatedAt: '' }
    const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST' && url.endsWith('/confirm')) return json({ settlementPeriod: period })
      const body = { ...responses, [`${API}/executions`]: { executions: [execution, insideExecution, outsideExecution] }, [`${API}/settlement-periods`]: { settlementPeriods: [period] } }[url]
      return json(body ?? { message: 'not found' }, body ? 200 : 404)
    })
    vi.stubGlobal('fetch', fetch); render(<App />)
    await screen.findByText('预估贡献毛利'); fireEvent.click(screen.getByRole('button', { name: '对账单' })); fireEvent.click(screen.getByRole('button', { name: '确认' }))
    expect(await screen.findByText('确认会锁定整个结算期间并生成新的不可覆盖修订版本；请逐行核对本期间所有执行记录。')).toBeInTheDocument()
    expect(screen.getByText('EX-001')).toBeInTheDocument(); expect(screen.getByText('EX-002')).toBeInTheDocument(); expect(screen.queryByText('EX-OUT')).not.toBeInTheDocument()
    const firstAmount = screen.getByLabelText('执行记录 EX-001 确认金额'); const secondAmount = screen.getByLabelText('执行记录 EX-002 确认金额'); expect(firstAmount).toHaveAttribute('required'); expect(secondAmount).toHaveAttribute('required'); fireEvent.change(firstAmount, { target: { value: '1300.00' } }); fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('请逐行填写本期间全部执行记录的确认金额。')).toBeInTheDocument(); expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/confirm'))).toBe(false)
    fireEvent.change(secondAmount, { target: { value: '650.00' } }); fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/settlement-periods/s-1/confirm`, expect.any(Object)))
    const request = fetch.mock.calls.find(([url]) => String(url).endsWith('/confirm')) as unknown as [RequestInfo | URL, RequestInit]
    expect(JSON.parse(request[1].body as string).lines).toEqual([{ executionId: 'e-1', confirmedAmount: '1300.00' }, { executionId: 'e-2', confirmedAmount: '650.00' }])
  })
})
