import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import App from './App'
import { RICHER_TOAST_EVENT } from './toast'
import { API, createRicherFixtures, setViewport, confirmGuidedDelete, json, selectContractBusiness, navButton, openBusinessLedger, openContractEntry, openOrderEntry, openGlobalLedger, openContractActions, uploadContractForRecognition } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let actor: RicherFixtures['actor']
let deal: RicherFixtures['deal']
let execution: RicherFixtures['execution']
let legalContract: RicherFixtures['legalContract']
let saleContract: RicherFixtures['saleContract']
let purchaseBasis: RicherFixtures['purchaseBasis']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']
let reportingSummary: RicherFixtures['reportingSummary']
let responses: RicherFixtures['responses']
let mockApi: RicherFixtures['mockApi']
let minimalRecognition: RicherFixtures['minimalRecognition']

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
  reportingSummary = fixtures.reportingSummary
  responses = fixtures.responses
  mockApi = fixtures.mockApi
  minimalRecognition = fixtures.minimalRecognition
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer management accounting workspace', () => {
  it('provides a contract-center loop and multi-role Party business settings editing', async () => {
  const party = { id: 'p-s', name: '上海供应商', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['supplier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }
  const fetch = mockApi({ [`PATCH ${API}/parties/p-s/business-settings`]: { party: { ...party, roles: ['supplier', 'customer'] } } }); render(<App />); await screen.findByText('预估经营毛利'); openGlobalLedger(); expect(await screen.findByRole('heading', { name: '合同台账', level: 2 })).toBeInTheDocument(); expect(screen.getByRole('table', { name: '合同台账' })).toBeInTheDocument(); openContractActions(); fireEvent.click(screen.getByRole('menuitem', { name: '编辑合同草稿' })); expect(await screen.findByRole('heading', { name: '编辑合同草稿' })).toBeInTheDocument(); expect(screen.getByLabelText('合同编号')).toHaveValue('PO-001'); fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
  fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); fireEvent.click(within(screen.getByRole('row', { name: /上海供应商/ })).getByRole('button', { name: '编辑业务资料' })); const dialog = await screen.findByRole('dialog', { name: '编辑 Richer 往来单位业务资料' }); fireEvent.click(within(dialog).getByRole('combobox', { name: '选择往来角色' })); fireEvent.click(screen.getByRole('option', { name: '客户' })); fireEvent.click(within(dialog).getByRole('button', { name: '保存业务资料' })); await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/parties/p-s/business-settings`, expect.objectContaining({ method: 'PATCH' })))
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
    expect(screen.getByRole('heading', { name: '标准铜精矿，PO-001 ↔ SO-001' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '合同执行价格时间轴' })).toBeInTheDocument()
    expect(screen.queryByText('横轴为日期，色块表示价格生效区间，不表示订单进度或排期。')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '价格时间轴说明' }))
    expect(screen.getByRole('tooltip', { name: '价格时间轴说明' })).toHaveTextContent('横轴为日期，色块表示价格生效区间，不表示订单进度或排期。')
    fireEvent.keyDown(document, { key: 'Escape' })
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
    expect(await screen.findByText('重新识别完成，1 个字段')).toBeInTheDocument()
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
    fireEvent.click(screen.getByText('资料链，合同 v1，1 份资料'))
    expect(screen.getByText(/v1，初始/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '报价单，关联合同 v1，quotation-v2.pdf（当前）' })).toBeInTheDocument()
  })
  it('keeps sale contract legal revisions separate from customer and pricing changes', async () => {
    mockApi({ [`${API}/legal-contracts`]: { legalContracts: [effectiveSaleContract] } }); render(<App />); await screen.findByText('预估经营毛利')
    openGlobalLedger(); openContractActions('SO-001'); fireEvent.click(screen.getByRole('menuitem', { name: '编辑正式合同' }))
    expect(await screen.findByText(/终止或解约请登记法律事件/)).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择客户往来单位' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('合同单价')).not.toBeInTheDocument()
  })
  it('shows customer groups as rollups and customer legal entities as parties', async () => {
  mockApi(); render(<App />); await screen.findByText('预估经营毛利'); fireEvent.click(screen.getByRole('button', { name: '资料中心' })); expect(screen.getAllByRole('tab')).toHaveLength(5); expect(screen.getByRole('tabpanel')).toHaveAccessibleName('客户集团1'); fireEvent.keyDown(screen.getByRole('tab', { name: /客户集团/ }), { key: 'ArrowRight' }); expect(screen.getByRole('tab', { name: /往来单位/ })).toHaveAttribute('tabindex', '0')
  fireEvent.click(screen.getByRole('tab', { name: /自有主体/ })); expect(screen.getByText('上海自有贸易有限公司')).toBeInTheDocument(); expect(screen.getByRole('button', { name: '去 Folio 新增' })).toBeInTheDocument(); fireEvent.click(screen.getByRole('tab', { name: /客户集团/ })); const row = within(screen.getByRole('table', { name: '客户集团' })).getByRole('row', { name: /广州客户集团/ }); expect(row).toHaveTextContent('1 个'); expect(row).toHaveTextContent('1 笔'); expect(within(row).getByRole('button', { name: '编辑业务资料' })).toBeInTheDocument(); fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); expect(screen.getByRole('row', { name: /广州客户华南分公司/ })).toHaveTextContent('广州客户集团'); fireEvent.click(screen.getByRole('tab', { name: /品类/ })); expect(screen.getByText('铜精矿')).toBeInTheDocument(); fireEvent.click(screen.getByRole('tab', { name: /产品信息/ })); expect(screen.getByText('CU-001')).toBeInTheDocument()
})
  it('keeps business-group creation while retiring customer-group deletion from Richer', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business&customerGroup=cg-1&layout=tree'); mockApi(); render(<App />)
    expect(await screen.findByRole('button', { name: '新建业务组' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '删除客户集团' })).not.toBeInTheDocument()
  })
  it('keeps unused products viewable but removes local product deletion', async () => {
    const unusedProduct = { id: 'prod-unused', code: 'PRD-000099', name: '未使用产品', categoryId: 'cat-1', specification: null, status: 'active' as const, createdAt: '', updatedAt: '' }
    const fetch = mockApi({ [`${API}/products`]: { products: [...(responses[`${API}/products`] as { products: unknown[] }).products, unusedProduct] } }); render(<App />); await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /产品信息/ })); const row = screen.getByRole('row', { name: /未使用产品/ })
    expect(within(row).getByRole('button', { name: '编辑业务资料' })).toBeInTheDocument(); expect(within(row).queryByRole('button', { name: '删除' })).not.toBeInTheDocument(); expect(fetch.mock.calls.some(([input, init]) => String(input).includes('/products/prod-unused') && init?.method === 'DELETE')).toBe(false)
  })
  it('binds a Folio customer party directly under the current deal group', async () => {
    const folioParty = { id: 'folio-customer-1', kind: 'entities', availability: 'available', fields: { 全名: 'Folio 华南客户公司', 主体用途: ['往来主体'] }, version: 1 }
    const source = { id: 'p-folio-customer-1', name: 'Folio 华南客户公司', taxId: null, customerGroupId: 'cg-1', customerGroupName: '广州客户集团', roles: ['customer'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }
    const fetch = mockApi({
      [`${API}/folio-catalog?sourceTable=parties`]: { records: [folioParty], mappings: [] },
      [`POST ${API}/folio-bindings`]: { sourceTable: 'parties', sourceId: source.id, status: 'active' },
      [`${API}/parties`]: { parties: [...(responses[`${API}/parties`] as { parties: unknown[] }).parties, source] },
    }); render(<App />); await screen.findByText('预估经营毛利'); openContractEntry(); fireEvent.click(screen.getByRole('tab', { name: /销售合同/ }))
    expect(screen.getByLabelText('客户集团')).toHaveTextContent('广州客户集团'); fireEvent.click(screen.getByRole('combobox', { name: '选择客户往来单位' })); fireEvent.click(await screen.findByRole('option', { name: 'Folio 华南客户公司（Folio）' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/folio-bindings`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([url, init]) => String(url) === `${API}/folio-bindings` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toEqual({ sourceTable: 'parties', folioRecordId: folioParty.id, configuration: { roles: ['customer'], customerGroupId: 'cg-1' } })
  })
  it('does not select an active Folio party whose existing Richer role conflicts with this contract', async () => {
    const folioParty = { id: 'folio-customer-conflict', kind: 'entities', availability: 'available', fields: { 全名: 'Folio 角色冲突公司', 主体用途: ['往来主体'] }, version: 1 }
    mockApi({
      [`${API}/folio-catalog?sourceTable=parties`]: { records: [folioParty], mappings: [] },
      [`POST ${API}/folio-bindings`]: { sourceTable: 'parties', sourceId: 'p-s', status: 'active' },
    }); render(<App />); await screen.findByText('预估经营毛利'); openContractEntry(); fireEvent.click(screen.getByRole('tab', { name: /销售合同/ }))
    fireEvent.click(screen.getByRole('combobox', { name: '选择客户往来单位' })); fireEvent.click(await screen.findByRole('option', { name: 'Folio 角色冲突公司（Folio）' }))
    expect(await screen.findByText('该 Folio 资料已接入的往来单位不符合当前业务角色或客户集团，请先核对 Richer 业务资料。')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择客户往来单位' })).not.toHaveTextContent('上海供应商')
  })
  it('shows Folio supplier parties in the sales user’s standard contract selector', async () => {
    const salesActor = { ...actor, authUserId: 'u-sales', displayName: '李子钊', role: 'sales' as const }; const defaultBootstrap = responses[`${API}/bootstrap`] as { capabilities: Record<string, boolean>; [key: string]: unknown }; const salesCapabilities = { ...defaultBootstrap.capabilities, manageMasterData: false, assignDealOwners: false, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: false }
    const folioParty = { id: 'folio-supplier-1', kind: 'entities', availability: 'available', fields: { 全名: 'Folio 华东供应商', 主体用途: ['往来主体'] }, version: 1 }
    mockApi({ [`${API}/bootstrap`]: { ...defaultBootstrap, actor: salesActor, capabilities: salesCapabilities }, [`${API}/folio-catalog?sourceTable=parties`]: { records: [folioParty], mappings: [] } }); render(<App />); expect((await screen.findAllByRole('heading', { name: '业务地图' })).length).toBeGreaterThan(0); openGlobalLedger(); openContractEntry(); selectContractBusiness()
    fireEvent.click(screen.getByRole('combobox', { name: '选择供应商往来单位' })); expect(await screen.findByRole('option', { name: 'Folio 华东供应商（Folio）' })).toBeInTheDocument()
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
    await screen.findByText(/附件资料，1 份已保存/)
    fireEvent.click(screen.getByRole('tab', { name: /销售合同/ }))
    resolveRecognition(new Response(JSON.stringify({ recognition }), { status: 200, headers: { 'content-type': 'application/json' } }))
    await waitFor(() => expect(screen.getByRole('tab', { name: /销售合同/ })).toHaveAttribute('aria-selected', 'true'))
    fireEvent.click(screen.getByRole('tab', { name: /采购合同/ }))
    expect(screen.queryByText(/识别结果，/)).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '全部填入' })).not.toBeInTheDocument()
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
    expect(screen.queryByText(/识别结果，/)).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '全部填入' })).not.toBeInTheDocument()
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
    const salesActor = { ...actor, authUserId: 'u-sales', displayName: '销售甲', role: 'sales' as const }; const salesCapabilities = { manageMasterData: false, createCustomers: true, createParties: true, createProducts: true, createDeals: true, createBusinessPortfolios: false, manageBusinessPortfolios: false, assignDealOwners: false, recordExecutions: true, recordFreight: true, manageContracts: true, uploadDocuments: true, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: false }
    const fetch = mockApi({ [`${API}/bootstrap`]: { ...(responses[`${API}/bootstrap`] as object), actor: salesActor, capabilities: salesCapabilities, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true }, [`${API}/reporting/summary`]: { summary: { ...reportingSummary, scope: 'owner' as const } } }); render(<App />); expect((await screen.findAllByRole('heading', { name: '业务地图' })).length).toBeGreaterThan(0)
    expect(fetch.mock.calls.map(([input]) => String(input))).not.toContain(`${API}/audit`); expect(screen.queryByRole('button', { name: '权限与审计' })).not.toBeInTheDocument(); openGlobalLedger('订单'); expect(screen.getByRole('heading', { name: '运费与成本分摊' })).toBeInTheDocument(); openGlobalLedger('对账'); expect(screen.queryByRole('button', { name: '提交核对' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); expect(screen.getByRole('button', { name: '去 Folio 新增' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增往来单位' })).not.toBeInTheDocument(); fireEvent.click(screen.getByRole('tab', { name: /产品信息/ })); expect(screen.getByRole('button', { name: '去 Folio 新增' })).toBeInTheDocument()
  })
  it('hides every write entry point when its capability is disabled', async () => {
    const noWrites = { manageMasterData: false, createCustomers: true, createParties: true, createProducts: true, createDeals: false, assignDealOwners: false, recordExecutions: false, recordFreight: false, manageContracts: false, uploadDocuments: false, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: true }
    mockApi({ [`${API}/bootstrap`]: { ...(responses[`${API}/bootstrap`] as object), actor, capabilities: noWrites, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true } }); render(<App />)
    await screen.findByText('预估经营毛利'); fireEvent.click(navButton('业务地图')); expect(screen.queryByRole('button', { name: '新建具体业务' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增采购合同' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增销售合同' })).not.toBeInTheDocument(); openBusinessLedger(); expect(screen.queryByRole('button', { name: '新建业务' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增条款版本' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新建合同' })).not.toBeInTheDocument()
    openGlobalLedger('订单'); expect(screen.queryByRole('button', { name: '登记订单' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '录入运费' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /往来单位/ })); expect(screen.getByRole('button', { name: '去 Folio 新增' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增往来单位' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '上传资料' })).not.toBeInTheDocument()
  })
  it('keeps local category creation available while product creation moves to Folio', async () => {
    const newCategory = { id: 'cat-new', name: '精炼铜', status: 'active' as const }; const fetch = mockApi({ [`POST ${API}/categories`]: { category: newCategory } }); render(<App />); await screen.findByText('预估经营毛利')
    fireEvent.click(screen.getByRole('button', { name: '资料中心' })); fireEvent.click(screen.getByRole('tab', { name: /品类/ })); fireEvent.click(screen.getByRole('button', { name: '新增品类' })); const dialog = await screen.findByRole('dialog', { name: '新增品类' }); fireEvent.change(within(dialog).getByLabelText('品类名称'), { target: { value: newCategory.name } }); fireEvent.click(within(dialog).getByRole('button', { name: '保存' })); await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/categories`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('tab', { name: /产品信息/ })); expect(screen.getByRole('button', { name: '去 Folio 新增' })).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '新增产品' })).not.toBeInTheDocument()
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
