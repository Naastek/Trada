import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport, json, openBusinessLedger, openBusinessContractActions, openGlobalLedger, getBusinessAnalysisRow, openContractActions } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let actor: RicherFixtures['actor']
let deal: RicherFixtures['deal']
let execution: RicherFixtures['execution']
let legalContract: RicherFixtures['legalContract']
let saleContract: RicherFixtures['saleContract']
let purchaseBasis: RicherFixtures['purchaseBasis']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']
let executableClosureStatus: RicherFixtures['executableClosureStatus']
let reportingSummary: RicherFixtures['reportingSummary']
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
  effectiveSaleContract = fixtures.effectiveSaleContract
  executableClosureStatus = fixtures.executableClosureStatus
  reportingSummary = fixtures.reportingSummary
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

  it('reopens a saved draft with its frozen product label after the current product was renamed', async () => {
    const saved = {
      id: 'draft-frozen', formKind: 'trade_deal', dealId: null, targetId: null, schemaVersion: 1, version: 1, baseVersion: null, status: 'editing',
      fields: { workflowKind: 'deal', productId: 'prod-1', businessPortfolioId: 'bp-1', customerGroupId: 'cg-1', ownerAuthUserId: 'u-1', folioReferences: JSON.stringify([{ sourceTable: 'products', sourceRecordId: 'prod-1', fields: { name: '保存时的产品 A' }, revisions: [], selectedAt: '2026-09-01T00:00:00Z', selectionMode: 'initial' }]) },
      attachments: [], createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    }
    window.history.replaceState({}, '', '/trada/richer/?inputDraftId=draft-frozen')
    mockApi({
      [`GET ${API}/input-drafts/draft-frozen`]: { draft: saved },
      [`${API}/products`]: { products: [{ id: 'prod-1', code: 'P-001', name: '现在的产品 B', categoryId: 'cat-1', status: 'active', specification: '', createdAt: '', updatedAt: '' }] },
    })
    render(<App />)
    const selector = await screen.findByRole('combobox', { name: '选择品名' })
    await waitFor(() => expect(selector).toHaveTextContent('保存时的产品 A'))
    expect(selector).not.toHaveTextContent('现在的产品 B')
    fireEvent.click(selector)
    expect(screen.getAllByRole('option', { name: '保存时的产品 A' })).toHaveLength(1)
    expect(screen.queryByRole('option', { name: '现在的产品 B' })).not.toBeInTheDocument()
  })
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

  it('redirects legacy masterData bookmark to settings and still renders a failed draft-resume notice', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=masterData&subview=customerGroups&inputDraftId=missing-draft')
    mockApi({ [`GET ${API}/input-drafts/missing-draft`]: () => json({ message: '草稿读取失败' }, 500) })
    render(<App />)

    expect(await screen.findByText('草稿读取失败')).toBeInTheDocument()
    expect(window.location.search).toContain('view=settings')
  })

  it('opens both map panes immediately and keeps the same navigation node through group, portfolio and deal selection', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&source=acceptance#scope')
    mockApi(); render(<App />)
    const tree = await screen.findByRole('complementary', { name: '业务地图树导航' })
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('全部业务概览')
    fireEvent.click(within(tree).getByRole('button', { name: '广州往来集团' }))
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('广州往来集团')
    fireEvent.click(within(tree).getByRole('button', { name: '华南现货' }))
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('预计利润 ¥300.00')
    expect(screen.getByRole('table', { name: '范围内具体业务' })).toHaveTextContent('林可')
    fireEvent.click(within(tree).getByRole('button', { name: /TD-001，/ }))
    expect(screen.getByRole('heading', { name: 'TD-001', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '业务地图树导航' })).toBe(tree)
    fireEvent.click(within(tree).getByRole('button', { name: '华南现货 收起' }))
    expect(within(tree).queryByRole('button', { name: /TD-001，/ })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'TD-001', level: 2 })).toBeInTheDocument()
    expect(window.location.search).toContain('source=acceptance')
    expect(window.location.hash).toBe('#scope')
  })

  it('keeps scope evidence separated by currency and leaves incomplete profit unknown', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&businessPortfolio=bp-1&customerGroup=cg-1')
    const usd = { ...reportingSummary.portfolio[0]!, currency: 'USD', quantityUnit: '箱', contributionMarginAmount: '25.00' }
    const incomplete = { dealId: deal.id, code: deal.code, category: deal.category, productId: deal.productId, productName: deal.productName, customerGroupId: 'cg-1', customerGroupName: '广州往来集团', ownerAuthUserId: actor.authUserId, currency: 'EUR', quantityUnit: '袋', purchaseQuantity: '1', saleQuantity: '1', revenueAmount: null, purchaseCostAmount: null, directCostAmount: '0.00', contributionMarginAmount: null, marginRate: null, health: null, coverage: 'partial', notes: [], warnings: ['缺少销售价格证据'], cashOccupation: reportingSummary.portfolio[0]!.cashOccupation }
    mockApi({ [`${API}/reporting/summary`]: { summary: { ...reportingSummary, portfolio: [...reportingSummary.portfolio, usd], fullCyclePortfolio: [incomplete] } } })
    render(<App />)
    const scope = await screen.findByRole('region', { name: '集团与业务组详情' })
    expect(scope).toHaveTextContent('CNY，吨')
    expect(scope).toHaveTextContent('USD，箱')
    expect(scope).toHaveTextContent('预计利润 ¥300.00')
    expect(scope).toHaveTextContent('预计利润 $25.00')
    expect(scope).toHaveTextContent('EUR，袋，覆盖不完整')
    expect(scope).toHaveTextContent('利润待补齐证据')
    expect(scope).toHaveTextContent('缺少销售价格证据')
    expect(scope).not.toHaveTextContent('325.00')
    expect(scope).not.toHaveTextContent('€0.00')
  })

  it('restores a portfolio detail with evidence after reload and keeps empty customer groups selectable', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&businessPortfolio=bp-1&customerGroup=cg-1')
    mockApi({ [`${API}/customer-groups`]: { customerGroups: [{ id: 'cg-1', name: '广州往来集团', status: 'active', createdAt: '', updatedAt: '' }, { id: 'cg-empty', name: '暂无业务集团', status: 'active', createdAt: '', updatedAt: '' }] } })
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
    mockApi(); render(<App />); await screen.findByText('合同资金与利润摘要'); openBusinessLedger()
    const row = getBusinessAnalysisRow()
    fireEvent.click(within(row).getByRole('button', { name: /广州往来集团/ }))
    expect(await screen.findByRole('heading', { name: 'TD-001', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '业务地图树导航' })).toBeInTheDocument()
    expect(screen.queryByRole('menu', { name: '业务 TD-001 操作' })).not.toBeInTheDocument()
    expect(window.location.search).toContain('deal=d-1')
  })

  it('shows group and portfolio analysis on narrow screens without rendering the desktop tree', async () => {
    setViewport(640)
    window.history.replaceState({}, '', '/trada/richer/?view=business')
    mockApi(); render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '广州往来集团' }))
    expect(within(screen.getByRole('region', { name: '集团与业务组详情' })).getByRole('group', { name: '业务范围摘要' })).toHaveTextContent('经营结果待核对')
    fireEvent.click(screen.getByRole('button', { name: '华南现货' }))
    expect(screen.getByRole('region', { name: '集团与业务组详情' })).toHaveTextContent('预计利润 ¥300.00')
    expect(screen.queryByRole('complementary', { name: '业务地图树导航' })).not.toBeInTheDocument()
  })

  it('consolidates the side navigation into 业务录入 and 业务查看', async () => {
    mockApi()
    render(<App />)
    await screen.findByText('合同资金与利润摘要')
    expect(screen.getByRole('button', { name: '合同录入与草稿' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '资金与利润' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '业务总览' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '合同台账' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '待办' })).not.toBeInTheDocument()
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
    fireEvent.click(screen.getByRole('button', { name: /广州往来集团 展开/ }))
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
    expect(within(priority).getByRole('heading', { name: '补正式主件，PO-PARALLEL-MISSING', level: 3 })).toBeInTheDocument()
    expect(within(priority).getByRole('button', { name: '上传主件' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成录入' })).toBeInTheDocument()
    expect(screen.getByText('完成合同录入，SO-PARALLEL-PENDING')).toBeInTheDocument()
    fireEvent.click(within(priority).getByRole('button', { name: '上传主件' }))
    expect(await screen.findByRole('dialog', { name: '上传正式合同文件' })).toBeInTheDocument()
  })

  // Settlement tab UI is postponed to the order-integration phase.
  it.skip('keeps an open settlement priority in the selected deal and opens its settlement tab', async () => {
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
    expect(within(createDialog).getByLabelText('关联业务')).toHaveTextContent('广州往来集团，铜精矿，标准铜精矿')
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
    expect(within(dialog).getByText('采购，PO-001')).toBeInTheDocument()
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

    await screen.findByText('合同资金与利润摘要')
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
    fireEvent.click(screen.getByRole('button', { name: /广州往来集团 展开/ }))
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

  // Order & freight entry tab UI is postponed to the order-integration phase.
  it.skip('opens freight entry from a business and limits selectable orders to that business', async () => {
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
    expect(within(dialog).getByLabelText('关联业务')).toHaveTextContent('广州往来集团 / 华南现货 / TD-001')
    expect(within(dialog).getByRole('checkbox', { name: /EX-001/ })).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox', { name: /EX-OUTSIDE/ })).not.toBeInTheDocument()
  })


})
