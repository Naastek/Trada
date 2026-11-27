import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport, json, openGlobalLedger, openContractActions } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let actor: RicherFixtures['actor']
let deal: RicherFixtures['deal']
let execution: RicherFixtures['execution']
let legalContract: RicherFixtures['legalContract']
let saleContract: RicherFixtures['saleContract']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']
let responses: RicherFixtures['responses']
let mockApi: RicherFixtures['mockApi']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  actor = fixtures.actor
  deal = fixtures.deal
  execution = fixtures.execution
  legalContract = fixtures.legalContract
  saleContract = fixtures.saleContract
  effectivePurchaseContract = fixtures.effectivePurchaseContract
  effectiveSaleContract = fixtures.effectiveSaleContract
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

    expect(await screen.findByRole('table', { name: '合同管理' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '价格时间轴' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '合同列表', level: 2 })).toBeInTheDocument()
    expect(window.location.search).toContain('source=bookmark')
    expect(window.location.hash).toBe('#prices')
  })

  it('reopens a saved draft with its frozen product label after the current product was renamed', async () => {
    const saved = {
      id: 'draft-frozen', formKind: 'legal_contract', dealId: 'd-1', targetId: null, schemaVersion: 1, version: 1, baseVersion: null, status: 'editing',
      fields: { workflowKind: 'legalContract', contractDirection: 'purchase', dealId: 'd-1', productIds: ['prod-1'], folioReferences: JSON.stringify([{ sourceTable: 'products', sourceRecordId: 'prod-1', fields: { name: '保存时的产品 A' }, revisions: [], selectedAt: '2026-09-01T00:00:00Z', selectionMode: 'initial' }]) },
      attachments: [], createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    }
    window.history.replaceState({}, '', '/trada/richer/?inputDraftId=draft-frozen')
    mockApi({
      [`GET ${API}/input-drafts/draft-frozen`]: { draft: saved },
      [`${API}/products`]: { products: [{ id: 'prod-1', code: 'P-001', name: '现在的产品 B', categoryId: 'cat-1', status: 'active', specification: '', createdAt: '', updatedAt: '' }] },
    })
    render(<App />)
    const selector = await screen.findByRole('combobox', { name: '选择产品 1' })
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

  it('redirects legacy masterData bookmark to fused Folio view and still renders a failed draft-resume notice', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=masterData&subview=customerGroups&inputDraftId=missing-draft')
    mockApi({ [`GET ${API}/input-drafts/missing-draft`]: () => json({ message: '草稿读取失败' }, 500) })
    render(<App />)

    expect(await screen.findByText('草稿读取失败')).toBeInTheDocument()
    expect(window.location.search).toContain('view=folioCounterparties')
  })

  it('opens a project from 合同归组 list and displays its overview metrics and tabs', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&source=acceptance#scope')
    mockApi(); render(<App />)
    const table = await screen.findByRole('table', { name: '合同归组列表' })
    expect(within(table).getByText('华南现货')).toBeInTheDocument()
    fireEvent.click(within(table).getByRole('button', { name: '华南现货' }))
    expect(await screen.findByRole('heading', { name: '广州往来集团 · 华南现货', level: 2 })).toBeInTheDocument()
    expect(screen.getByText('归组经营测算')).toBeInTheDocument()
    expect(screen.getByText('¥2,800.00')).toBeInTheDocument()
    expect(window.location.search).toContain('deal=d-1')
    expect(window.location.hash).toBe('#scope')
  })

  it('supports quick status filter pills and Folio FC code deep-link search in 合同管理', async () => {
    const frameworkContract = {
      ...legalContract,
      id: 'lc-fw',
      contractNumber: 'FW-001',
      folioCode: 'FC-000003',
      contractStructure: 'framework' as const,
      status: 'effective' as const,
      entryStatus: 'completed' as const,
      quantity: null,
      unitPrice: null,
      totalAmount: null,
      lines: [],
    }
    window.history.replaceState({}, '', '/trada/richer/?view=globalLedger&q=FC-000003')
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [legalContract, frameworkContract] } })
    render(<App />)
    const table = await screen.findByRole('table', { name: '合同管理' })
    expect(within(table).getByText('FW-001')).toBeInTheDocument()
    expect(within(table).queryByText('PO-001')).not.toBeInTheDocument()
    const folioButton = within(table).getByRole('button', { name: 'FC-000003' })
    expect(folioButton).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索合同' }), { target: { value: '' } })
    const pills = screen.getByRole('tablist', { name: '合同快捷筛选' })
    fireEvent.click(within(pills).getByRole('tab', { name: /框架待补报价/ }))
    expect(within(table).getByText('FW-001')).toBeInTheDocument()
    expect(within(table).queryByText('PO-001')).not.toBeInTheDocument()
  })

  it('opens actionable ContractDetails modal with quote-line editing, Folio link, and project navigation', async () => {
    const contractWithFolio = { ...effectivePurchaseContract, folioCode: 'FC-000004' }
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [contractWithFolio] } })
    render(<App />)
    await screen.findByText('经营透视摘要')
    openGlobalLedger()
    const table = await screen.findByRole('table', { name: '合同管理' })
    fireEvent.click(within(table).getByRole('button', { name: 'PO-001' }))
    const dialog = await screen.findByRole('dialog', { name: /采购合同 PO-001/ })
    expect(within(dialog).getByRole('button', { name: '查看 Folio 合同' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '录报价 / 调价' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '录报价 / 调价' }))
    expect(await screen.findByRole('dialog', { name: '录报价 / 调价' })).toBeInTheDocument()
  })

  it('consolidates the side navigation into 经营与财务 and 合同与业务 groups', async () => {
    mockApi()
    render(<App />)
    await screen.findByText('经营透视摘要')
    const nav = screen.getByRole('navigation', { name: 'Richer 主导航' })
    expect(within(nav).getByRole('button', { name: '经营透视' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '收付款提醒' })).toBeInTheDocument()
    expect(within(nav).queryByRole('button', { name: '合同录入' })).not.toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '合同归组' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '合同管理' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '待办' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '对账单' })).not.toBeInTheDocument()
  })

  it('stages a formal contract attachment and submits its saved draft protocol from project contracts tab', async () => {
    const missingMain = { ...effectivePurchaseContract, executionStatus: 'no_basis' as const, executionBases: [] }
    const fetch = mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [deal] },
      [`${API}/legal-contracts`]: { legalContracts: [missingMain, effectiveSaleContract] },
      [`${API}/documents`]: { documents: [] },
    })
    window.history.replaceState({}, '', '/trada/richer/?view=business&deal=d-1&tab=contracts')
    render(<App />)

    const table = await screen.findByRole('table', { name: '当前归组合同' })
    fireEvent.click(within(table).getByRole('row', { name: '打开合同 PO-001 操作' }))
    fireEvent.click(within(screen.getByRole('menu', { name: '合同 PO-001 操作' })).getByRole('menuitem', { name: '上传正式合同文件' }))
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

    expect(await screen.findByRole('heading', { name: '当前归组合同', level: 2 })).toBeInTheDocument()
    const table = screen.getByRole('table', { name: '当前归组合同' })
    expect(table).toHaveTextContent('PO-001')
    expect(table).not.toHaveTextContent('SO-OUTSIDE')
    expect(screen.getByRole('button', { name: '新增合同' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新增合同' }))
    const createDialog = await screen.findByRole('dialog', { name: '新增一份合同' })
    expect(within(createDialog).getByLabelText('所属业务项目')).toHaveTextContent('广州往来集团 · 华南现货')
    expect(within(createDialog).getByRole('combobox', { name: '选择合同类型' })).toHaveTextContent('采购合同')
    fireEvent.click(within(createDialog).getByRole('combobox', { name: '选择合同类型' }))
    fireEvent.click(screen.getByRole('option', { name: '销售合同' }))
    await waitFor(() => expect(within(screen.getByRole('dialog', { name: '新增一份合同' })).getByRole('combobox', { name: '选择合同类型' })).toHaveTextContent('销售合同'))
    fireEvent.click(within(screen.getByRole('dialog', { name: '新增一份合同' })).getByRole('button', { name: '关闭弹窗' }))

    const contractRow = within(table).getByRole('row', { name: '打开合同 PO-001 操作' })
    fireEvent.keyDown(contractRow, { key: 'Enter' })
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

  it('keeps archived business contracts visible but removes every contract write action', async () => {
    const archivedDeal = { ...deal, status: 'closed' as const }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts&source=map#contract-workspace')
    mockApi({
      [`${API}/trade-deals`]: { tradeDeals: [archivedDeal] },
      [`${API}/legal-contracts`]: { legalContracts: [effectivePurchaseContract, effectiveSaleContract] },
    })
    render(<App />)

    const table = await screen.findByRole('table', { name: '当前归组合同' })
    expect(table).toHaveTextContent('PO-001')
    expect(screen.queryByRole('button', { name: '价格时间轴' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增合同' })).not.toBeInTheDocument()
    fireEvent.click(within(table).getByRole('row', { name: '打开合同 PO-001 操作' }))
    const menu = screen.getByRole('menu', { name: '合同 PO-001 操作' })
    expect(within(menu).getByText('所属归组已归档，合同只读。')).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: '编辑合同草稿' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: '上传正式合同文件' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: '删除合同' })).not.toBeInTheDocument()
  })

  it('shows the selected business contracts read-only when all contract capabilities are disabled', async () => {
    const base = responses[`${API}/bootstrap`] as { capabilities: Record<string, boolean>; [key: string]: unknown }
    const capabilities = { ...base.capabilities, manageContracts: false, uploadDocuments: false, settle: false }
    window.history.replaceState({}, '', '/trada/richer/?view=business&layout=tree&customerGroup=cg-1&businessPortfolio=bp-1&deal=d-1&tab=contracts')
    mockApi({ [`${API}/bootstrap`]: { ...base, capabilities } })
    render(<App />)

    const table = await screen.findByRole('table', { name: '当前归组合同' })
    expect(within(table).getByText('PO-001')).toBeInTheDocument()
    expect(within(table).queryByRole('row', { name: '打开合同 PO-001 操作' })).not.toBeInTheDocument()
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

    await screen.findByText('经营透视摘要')
    openGlobalLedger()
    openContractActions(legalContract.contractNumber)
    expect(screen.queryByRole('menuitem', { name: '更新正式合同文件' })).not.toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    openContractActions(initialFileContract.contractNumber)
    expect(screen.getByRole('menuitem', { name: '上传正式合同文件' })).toBeInTheDocument()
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
