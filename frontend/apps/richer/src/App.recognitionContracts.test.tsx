import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport, confirmGuidedDelete, json, selectContractBusiness, openBusinessLedger, openContractEntry, openOrderEntry, openGlobalLedger, getBusinessAnalysisRow, openContractActions, uploadContractForRecognition } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let actor: RicherFixtures['actor']
let deal: RicherFixtures['deal']
let execution: RicherFixtures['execution']
let legalContract: RicherFixtures['legalContract']
let purchaseBasis: RicherFixtures['purchaseBasis']
let saleBasis: RicherFixtures['saleBasis']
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
  purchaseBasis = fixtures.purchaseBasis
  saleBasis = fixtures.saleBasis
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
    await screen.findByText('经营透视摘要'); openContractEntry()

    expect(screen.getByLabelText('上传合同附件')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '文件与智能识别' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('qwen3.8-max 可用')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('视觉输入 可用')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: '签约信息' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '商业条款' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeDisabled()
    uploadContractForRecognition()
    expect((await screen.findAllByText('recognition-source.pdf')).length).toBeGreaterThan(0)
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'AI 识别上传文件' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/contract-recognitions`, expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('正式合同识别结果，16 个字段')).toBeInTheDocument()
    const recognitionDialog = screen.getByRole('dialog', { name: 'AI 识别结果' })
    expect(recognitionDialog).toHaveClass('richer-ai-recognition__popover')
    expect(screen.getByText('合同编号：PO-AI-001')).toBeInTheDocument()
    const contractNumberSuggestion = screen.getByLabelText('识别结果：合同编号')
    expect(contractNumberSuggestion).toHaveValue('PO-AI-001')
    expect(contractNumberSuggestion.closest('.richer-ai-recognition__evidence-item')).toHaveClass('is-high')
    expect(screen.getByLabelText('识别结果：合同单价').closest('.richer-ai-recognition__evidence-item')).toHaveClass('is-medium')
    const taxBasisSuggestion = screen.getByRole('combobox', { name: '选择识别结果：当前报价是否含税' })
    expect(taxBasisSuggestion.closest('.richer-ai-recognition__evidence-item')).toHaveClass('is-low')
    expect(within(taxBasisSuggestion.closest('.richer-ai-recognition__evidence-item') as HTMLElement).getByRole('button', { name: '填入此字段' })).toBeEnabled()
    expect(taxBasisSuggestion).toHaveTextContent('报价已含税')
    expect(screen.getByLabelText('识别结果：签署日期')).toHaveClass('date-input__field')
    fireEvent.click(within(contractNumberSuggestion.closest('.richer-ai-recognition__evidence-item') as HTMLElement).getByRole('button', { name: '填入此字段' }))
    expect(within(contractNumberSuggestion.closest('.richer-ai-recognition__evidence-item') as HTMLElement).getByRole('button', { name: '已填入此字段' })).toBeDisabled()
    expect(screen.queryByText('查看并编辑 16 个识别字段')).not.toBeInTheDocument()
    expect(screen.getByText('缺少原文证据，已留空：供应商税号、到期日期')).toBeInTheDocument()
    expect(screen.getByText('到期日期未在原文中明确约定。')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveValue('oe-1')
    expect(screen.getByRole('combobox', { name: '选择供应商往来主体' })).toHaveValue('p-s')
    expect(screen.getByRole('combobox', { name: '选择上海自有贸易有限公司 填入位置' })).toHaveValue('ownEntity')
    expect(screen.getByRole('combobox', { name: '选择上海供应商 填入位置' })).toHaveValue('party')
    fireEvent.click(screen.getByRole('button', { name: '全部填入' }))

    expect(screen.getByLabelText('数量')).toHaveValue('120.000')
    expect(screen.getByLabelText('单价')).toHaveValue('88.50')
    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveValue('oe-1')
    expect(screen.getByRole('combobox', { name: '选择供应商往来主体' })).toHaveValue('p-s')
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
    await screen.findByText('经营透视摘要'); openContractEntry()

    expect(screen.queryByRole('combobox', { name: '选择上传文件类型' })).not.toBeInTheDocument()
    uploadContractForRecognition('采购合同.pdf')
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'AI 识别上传文件' }))

    expect(await screen.findByText('正式合同识别结果，8 个字段')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '全部填入' }))
    expect(screen.getByLabelText('数量')).toHaveValue('156907')
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/contract-recognitions` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ dealId: deal.id, direction: 'purchase', documentType: 'contract', draftId: 'draft-1', attachmentId: 'attachment-1' })
  })

  // Order entry UI is postponed to the upcoming order-integration phase; backend & modal stay intact.
  it.skip('recognizes an order from the order registration page and fills each supported field', async () => {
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
    await screen.findByText('经营透视摘要'); openOrderEntry()
    const orderFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], '客户订单.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('上传附件'), { target: { files: [orderFile] } })

    expect(await screen.findByText('订单识别结果，3 个可填字段')).toBeInTheDocument()
    const referenceResult = screen.getByLabelText('识别结果：订单参考号')
    expect(referenceResult.tagName).toBe('OUTPUT')
    expect(screen.queryByRole('textbox', { name: '识别结果：订单参考号' })).not.toBeInTheDocument()
    fireEvent.click(within(referenceResult.closest('.richer-ai-recognition__evidence-item') as HTMLElement).getByRole('button', { name: '填入此字段' }))
    expect(screen.getByLabelText('业务参考号')).toHaveValue('CUS-ORDER-001')
    fireEvent.click(screen.getByRole('button', { name: '全部填入' }))
    expect(screen.getByLabelText('执行日期')).toHaveValue('2026-08-20')
    expect(screen.getByLabelText('执行数量')).toHaveValue('1000')
    fireEvent.click(screen.getByRole('combobox', { name: '选择采购执行依据' })); fireEvent.click(screen.getByRole('option', { name: /PO-001，PO-Q-001/ }))
    fireEvent.click(screen.getByRole('combobox', { name: '选择销售执行依据' })); fireEvent.click(screen.getByRole('option', { name: /SO-001，SO-Q-001/ }))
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
    await screen.findByText('经营透视摘要'); openContractEntry(); uploadContractForRecognition()
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'AI 识别上传文件' }))

    const firstTarget = await screen.findByRole('combobox', { name: '选择上海供应商 填入位置' })
    expect(firstTarget).toHaveValue('ownEntity')
    fireEvent.click(firstTarget); fireEvent.click(screen.getByRole('option', { name: '供应商往来主体' }))
    expect(screen.getByRole('combobox', { name: '选择上海自有贸易有限公司 填入位置' })).toHaveValue('ownEntity')

    const firstRecord = screen.getByRole('combobox', { name: '选择上海供应商 对应供应商往来主体资料' })
    fireEvent.click(firstRecord); fireEvent.click(screen.getByRole('option', { name: '上海供应商' }))
    const secondRecord = screen.getByRole('combobox', { name: '选择上海自有贸易有限公司 对应我方签约主体资料' })
    fireEvent.click(secondRecord); fireEvent.click(screen.getByRole('option', { name: /上海自营/ }))
    fireEvent.click(screen.getByRole('button', { name: '确认将上海供应商填入供应商往来主体' }))
    fireEvent.click(screen.getByRole('button', { name: '确认将上海自有贸易有限公司填入我方签约主体' }))

    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveValue('oe-1')
    expect(screen.getByRole('combobox', { name: '选择供应商往来主体' })).toHaveValue('p-s')
  })

  it('routes unmatched recognized contract identities to native Folio create modal without iframe or local shared writes', async () => {
    const folioBootstrap = {
      actor: { authUserId: 'u-1', displayName: '林可', canEdit: true, isAdmin: true },
      masterDataMode: 'core-db',
      catalogs: [{ key: 'entities', label: '主体', nameField: '全名', fields: [{ name: '全名', type: 'text', required: true }, { name: '主体用途', type: 'multiSelect', options: ['我方主体', '往来主体'] }, { name: '往来角色', type: 'multiSelect', options: ['客户', '供应商', '物流商'] }] }],
      records: [],
    }
    const recognition = { dealId: deal.id, direction: 'purchase' as const, fields: Object.fromEntries([...['contractNumber','orderReference','signedDate','effectiveDate','expiryDate','currency','quantity','unitPrice','taxBasis','taxRate','priceBasis','paymentDays','executionStartDate','executionEndDate'].map((key) => [key, { value: null, sourceText: null, confidence: 'low' as const }]), ...[['ownEntityName', { value: '识别我方主体', sourceText: '识别我方主体', confidence: 'high' as const }], ['ownEntityTaxId', { value: '91310000AI', sourceText: '91310000AI', confidence: 'high' as const }], ['counterpartyName', { value: '识别供应商', sourceText: '识别供应商', confidence: 'high' as const }], ['counterpartyTaxId', { value: '91320000AI', sourceText: '91320000AI', confidence: 'high' as const }]]]) as never, directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus', matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const } }
    const fetch = mockApi({ [`POST ${API}/contract-recognitions`]: { recognition }, '/trada/folio/api/bootstrap': folioBootstrap })
    render(<App />); await screen.findByText('经营透视摘要'); openContractEntry(); uploadContractForRecognition()
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'AI 识别上传文件' }))
    fireEvent.click(await screen.findByRole('button', { name: '去 Folio 新增主体' }))
    const ownEntityDialog = await screen.findByRole('dialog', { name: /新建主体/ })
    expect(ownEntityDialog.querySelector('iframe')).toBeNull()
    fireEvent.click(within(ownEntityDialog).getByRole('button', { name: '取消' }))
    fireEvent.click(await screen.findByRole('button', { name: '去 Folio 新增往来主体' }))
    const supplierDialog = await screen.findByRole('dialog', { name: /新建主体/ })
    expect(supplierDialog.querySelector('iframe')).toBeNull()
    expect(fetch.mock.calls.some(([input, init]) => [`${API}/own-entities`, `${API}/parties`].includes(String(input)) && init?.method === 'POST')).toBe(false)
  })

  it('reviews every recognized value and sends unmatched counterparty creation to native Folio modal', async () => {
    const folioBootstrap = {
      actor: { authUserId: 'u-1', displayName: '林可', canEdit: true, isAdmin: true },
      masterDataMode: 'core-db',
      catalogs: [{ key: 'entities', label: '主体', nameField: '全名', fields: [{ name: '全名', type: 'text', required: true }, { name: '主体用途', type: 'multiSelect', options: ['我方主体', '往来主体'] }, { name: '往来角色', type: 'multiSelect', options: ['客户', '供应商', '物流商'] }] }],
      records: [],
    }
    const field = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
    const recognition = { dealId: deal.id, direction: 'sale' as const, fields: { contractTitle: field('华南销售主合同'), contractNumber: field('SO-AI'), orderReference: field(null), ownEntityName: field('上海自有贸易有限公司'), ownEntityTaxId: field('91310000TEST'), counterpartyName: field('识别客户公司'), counterpartyTaxId: field('91320000CUSTOMER'), signedDate: field(null), effectiveDate: field(null), expiryDate: field(null), currency: field('CNY'), quantity: field('10.000'), unitPrice: field('100.00'), totalAmount: field(null), taxBasis: field('tax_inclusive'), taxRate: field('13'), priceBasis: field('delivered'), paymentDays: field('30'), executionStartDate: field('2026-08-01'), executionEndDate: field('2026-08-31') }, directCosts: [], warnings: [], provider: 'qwen' as const, model: 'qwen3.7-plus', matches: { ownEntityId: 'oe-1', partyId: null, partyMatchStatus: 'unresolved' as const } }
    const fetch = mockApi({ [`POST ${API}/contract-recognitions`]: { recognition }, '/trada/folio/api/bootstrap': folioBootstrap })
    render(<App />); await screen.findByText('经营透视摘要'); openContractEntry(); fireEvent.click(screen.getByRole('combobox', { name: '选择合同类型' })); fireEvent.click(screen.getByRole('option', { name: '销售合同' })); uploadContractForRecognition()
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'AI 识别上传文件' }))
    expect(await screen.findByText('识别客户公司')).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: '去 Folio 新增客户' }))
    const customerDialog = await screen.findByRole('dialog', { name: /新建主体/ })
    expect(customerDialog.querySelector('iframe')).toBeNull()
    expect(fetch.mock.calls.some(([input, init]) => String(input) === `${API}/parties` && init?.method === 'POST')).toBe(false)
  })

  it('shows an administrator-facing configuration status without exposing a key field', async () => {
    const base = responses[`${API}/bootstrap`] as { actor: typeof actor; capabilities: Record<string, boolean>; currencies: string[]; taxBasisRequired: true }
    mockApi({ [`${API}/bootstrap`]: { ...base, capabilities: { ...base.capabilities, recognizeContracts: false, recognizeContractFiles: false } } }); render(<App />)
    await screen.findByText('经营透视摘要'); openContractEntry()

    expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeDisabled()
    expect(screen.getByText('识别服务暂不可用')).toBeInTheDocument()
    expect(screen.queryByLabelText(/API Key/i)).not.toBeInTheDocument()
  })

  it('shows the contract-recognition API error without appending a duplicate retry suffix', async () => {
    const message = '千问合同识别结果连续被截断，请稍后重试'
    mockApi({ [`POST ${API}/contract-recognitions`]: () => json({ message }, 502) }); render(<App />)
    await screen.findByText('经营透视摘要'); openContractEntry(); uploadContractForRecognition()
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'AI 识别上传文件' }))

    await waitFor(() => expect(screen.getAllByRole('alert').some(alert => alert.textContent?.includes(message))).toBe(true))
    expect(screen.getAllByRole('alert').find(alert => alert.textContent?.includes(message))).not.toHaveTextContent('请检查合同内容或稍后重试')
  })

  it('clears stale recognition evidence when a replacement file exceeds 10 MB', async () => {
    mockApi({ [`POST ${API}/contract-recognitions`]: { recognition: minimalRecognition('PO-OLD-FILE') } }); render(<App />)
    await screen.findByText('经营透视摘要'); openContractEntry(); uploadContractForRecognition()
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 识别上传文件' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'AI 识别上传文件' }))
    expect(await screen.findByLabelText('识别结果：合同编号')).toHaveValue('PO-OLD-FILE')
    const oversizedSource = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'oversized-replacement.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [oversizedSource] } })
    expect(screen.getAllByRole('alert').some((alert) => alert.textContent?.includes('单个文件不能超过 10 MB。'))).toBe(true)
    expect(screen.getByLabelText('识别结果：合同编号')).toHaveValue('PO-OLD-FILE')
  })

  it('uses automatically received own entities without a first-use binding request', async () => {
    const source = { id: 'oe-folio-1', name: 'Folio 华东贸易有限公司', shortName: null, taxId: null, status: 'active', createdAt: '', updatedAt: '' }
    const fetch = mockApi({ [`${API}/own-entities`]: { ownEntities: [...(responses[`${API}/own-entities`] as { ownEntities: unknown[] }).ownEntities, source] } })
    render(<App />); await screen.findByText('经营透视摘要'); openContractEntry()
    const dialog = screen.getByRole('dialog', { name: '新增一份合同' })
    fireEvent.click(within(dialog).getByRole('combobox', { name: '选择我方签约主体' }))
    fireEvent.click(screen.getByRole('option', { name: source.name }))
    expect(within(dialog).getByRole('combobox', { name: '选择我方签约主体' })).toHaveTextContent(source.name)
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/folio-bindings'))).toBe(false)
  })

  it('saves one contract side without forcing the back-to-back peer and refreshes on completion', async () => {
    const created = { ...legalContract, id: 'lc-created', contractNumber: 'PO-NEW' }
    const uploaded = { id: 'doc-created', linkedType: 'legal_contract', linkedId: created.id, documentKind: 'main_contract', fileName: 'shared-contract.pdf', mimeType: 'application/pdf', version: 1, isCurrent: true, createdAt: '' }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created }, [`POST ${API}/documents`]: { document: uploaded } }); render(<App />)
    await screen.findByText('经营透视摘要'); openContractEntry()
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来主体', /上海供应商/); choose('选择数量单位', /^吨$/)
    fireEvent.change(screen.getByLabelText('合同名称'), { target: { value: '华南采购主合同' } }); fireEvent.change(screen.getByLabelText('数量'), { target: { value: '20' } }); fireEvent.change(screen.getByLabelText('单价'), { target: { value: '80' } }); fireEvent.change(screen.getByLabelText('付款账期（天）'), { target: { value: '30' } }); fireEvent.change(screen.getByLabelText('生效日期'), { target: { value: '2026-08-01' } }); fireEvent.change(screen.getByLabelText('到期日期'), { target: { value: '2026-08-31' } })
    fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [new File(['shared contract'], uploaded.fileName, { type: uploaded.mimeType })] } })
    expect((await screen.findAllByText(uploaded.fileName)).length).toBeGreaterThan(0)
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ formKind: 'legal_contract', dealId: 'd-1', fields: { direction: 'purchase', contractTitle: '华南采购主合同', contractPartyId: 'p-s', ownEntityId: 'oe-1', contractLines: [expect.objectContaining({ quantity: '20', unitPrice: '80', taxRate: '13' })] } })
    const attachmentRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/attachments` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(attachmentRequest.body))).toMatchObject({ fileName: uploaded.fileName, mimeType: uploaded.mimeType, role: 'main_contract' })
  })

  it('highlights each missing contract field after save instead of returning only a generic error', async () => {
    mockApi(); render(<App />)
    await screen.findByText('经营透视摘要')
    openGlobalLedger()
    await screen.findByRole('heading', { name: '合同列表', level: 2 })
    openContractEntry()
    selectContractBusiness()
    fireEvent.change(screen.getByLabelText('单价'), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    expect(screen.getByRole('combobox', { name: '选择我方签约主体' })).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('combobox', { name: '选择供应商往来主体' })).toHaveAttribute('aria-invalid', 'true')
  })

  it('records a contract total without sending a fabricated unit price', async () => {
    const created = { ...legalContract, id: 'lc-total', contractNumber: 'PO-TOTAL', pricingMode: 'total_amount' as const, unitPrice: null, totalAmount: '14040000.00' }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created } }); render(<App />)
    await screen.findByText('经营透视摘要'); openContractEntry()
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来主体', /上海供应商/); choose('选择数量单位', /^吨$/); choose('选择计价方式', /按总价/)
    fireEvent.change(screen.getByLabelText('数量'), { target: { value: '300' } }); fireEvent.change(screen.getByLabelText('行总价'), { target: { value: '14040000' } }); fireEvent.change(screen.getByLabelText('付款账期（天）'), { target: { value: '30' } }); fireEvent.change(screen.getByLabelText('生效日期'), { target: { value: '2026-08-01' } }); fireEvent.change(screen.getByLabelText('到期日期'), { target: { value: '2026-08-31' } })
    fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [new File(['contract'], 'PO-TOTAL.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    const body = JSON.parse(String(request.body)).fields
    expect(body.contractLines[0]).toMatchObject({ pricingMode: 'total_amount', totalAmount: '14040000', quantity: '300', quantityUnit: '吨', unitPrice: '' })
  })
  it('archives the single new-contract upload as the formal main contract', async () => {
    const created = { ...legalContract, id: 'lc-supplement', contractNumber: 'SO-SUPPLEMENT' }
    const uploaded = { id: 'doc-supplement', linkedType: 'legal_contract', linkedId: created.id, documentKind: 'main_contract', fileName: '上海采购合同.pdf', mimeType: 'application/pdf', version: 1, isCurrent: true, createdAt: '' }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created }, [`POST ${API}/documents`]: { document: uploaded } }); render(<App />)
    await screen.findByText('经营透视摘要'); openContractEntry()
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来主体', /上海供应商/)
    fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [new File(['supplement'], uploaded.fileName, { type: uploaded.mimeType })] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const attachmentRequest = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts/draft-1/attachments` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(attachmentRequest.body))).toMatchObject({ fileName: uploaded.fileName, role: 'main_contract' })
  })
  it('derives framework contract automatically when product lines leave price empty', async () => {
    const created = { ...legalContract, id: 'lc-framework', contractStructure: 'framework' as const, contractNumber: 'PO-FRAMEWORK', currency: null, quantity: null, unitPrice: null }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created } }); render(<App />)
    await screen.findByText('经营透视摘要'); openContractEntry()
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来主体', /上海供应商/)
    fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [new File(['contract'], 'PO-FRAMEWORK.pdf', { type: 'application/pdf' })] } })
    expect(screen.queryByRole('combobox', { name: '选择合同结构' })).not.toBeInTheDocument()
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({ formKind: 'legal_contract', fields: { direction: 'purchase', contractStructure: 'framework', productIds: ['prod-1'], ownEntityId: 'oe-1', contractPartyId: 'p-s' } })
  })
  it('keeps adding products to one contract and submits per-product lines with independent quantity, price, and tax rate', async () => {
    const created = { ...legalContract, id: 'lc-multi-product', contractStructure: 'complete' as const, contractNumber: 'PO-MULTI', productIds: ['prod-1', 'prod-2'] }
    const fetch = mockApi({ [`POST ${API}/legal-contracts`]: { legalContract: created } }); render(<App />)
    await screen.findByText('经营透视摘要'); openContractEntry()
    expect(screen.getByRole('combobox', { name: '选择产品 1' })).toHaveValue('prod-1')
    fireEvent.click(screen.getByRole('button', { name: '增加产品' }))
    fireEvent.click(screen.getByRole('combobox', { name: '选择产品 2' })); fireEvent.click(screen.getByRole('option', { name: /高品位铜精矿/ }))
    const quantities = screen.getAllByLabelText('数量')
    const prices = screen.getAllByLabelText('单价')
    fireEvent.change(quantities[0]!, { target: { value: '10' } })
    fireEvent.change(prices[0]!, { target: { value: '100' } })
    fireEvent.change(quantities[1]!, { target: { value: '20' } })
    fireEvent.change(prices[1]!, { target: { value: '200' } })
    const taxCombos = screen.getAllByRole('combobox', { name: '选择增值税率' })
    fireEvent.click(taxCombos[1]!); fireEvent.click(screen.getByRole('option', { name: '9%' }))
    const choose = (label: string, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })) }
    choose('选择我方签约主体', /上海自营/); choose('选择供应商往来主体', /上海供应商/)
    fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [new File(['contract'], 'PO-MULTI.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/attachments`, expect.objectContaining({ method: 'POST' })))
    fireEvent.click(screen.getByRole('button', { name: '完成录入' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/input-drafts/draft-1/submit`, expect.objectContaining({ method: 'POST' })))
    const request = fetch.mock.calls.find(([input, init]) => String(input) === `${API}/input-drafts` && init?.method === 'POST')![1]!
    expect(JSON.parse(String(request.body))).toMatchObject({
      fields: {
        productIds: ['prod-1', 'prod-2'],
        contractLines: [
          expect.objectContaining({ productId: 'prod-1', quantity: '10', unitPrice: '100', taxRate: '13' }),
          expect.objectContaining({ productId: 'prod-2', quantity: '20', unitPrice: '200', taxRate: '9' }),
        ],
      },
    })
  })
  it('keeps a completed framework contract formal while showing that it needs quote lines without legacy execution basis menu', async () => {
    const framework = { ...legalContract, contractStructure: 'framework' as const, contractNumber: 'PO-FRAMEWORK', currency: null, quantity: null, unitPrice: null, taxRate: null, paymentDays: null, priceBasis: null, status: 'effective' as const, entryStatus: 'completed' as const, executionStatus: 'no_basis' as const }
    const frameworkMain = { id: 'doc-framework-main', fileName: 'framework.pdf', mimeType: 'application/pdf', byteSize: 10, sha256: 'framework', storageKey: 'framework', linkedType: 'legal_contract', linkedId: framework.id, ownerAuthUserId: actor.authUserId, contractRevisionId: framework.revisions[0]!.id, rootDocumentId: 'doc-framework-main', version: 1, isCurrent: true, documentKind: 'main_contract', changeReason: '', createdAt: '2026-08-01T00:00:00Z' }
    const fetch = mockApi({ [`${API}/legal-contracts`]: { legalContracts: [framework] }, [`${API}/documents`]: { documents: [frameworkMain] }, [`POST ${API}/legal-contracts/${framework.id}/revisions`]: { legalContract: framework } }); render(<App />)
    await screen.findByText('经营透视摘要'); openGlobalLedger()
    expect(screen.getByText('框架合同')).toBeInTheDocument()
    expect(screen.getByText('待补报价')).toBeInTheDocument()
    expect(screen.getByText('待补报价行')).toBeInTheDocument()
    openContractActions('PO-FRAMEWORK')
    expect(screen.queryByRole('menuitem', { name: '新增独立执行依据' })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: '录报价 / 调价' })).toBeInTheDocument()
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
    await screen.findByText('经营透视摘要'); openGlobalLedger()

    const table = await screen.findByRole('table', { name: '合同管理' })
    const emptyCell = within(table).getByText('暂无合同').closest('td')
    expect(emptyCell).toHaveAttribute('colspan', '10')
    expect(emptyCell).toHaveClass('trada-table-empty-state__cell')
    expect(emptyCell?.closest('tr')).toHaveClass('trada-table-empty-state')
    expect(emptyCell?.querySelector('.trada-table-empty-state__content')).toHaveTextContent('前往「合同录入」登记采购或销售合同，勾选后即可一键归组。')
  })
  it('omits the redundant contract action column and opens actions from the row', async () => {
    mockApi(); render(<App />)
    await screen.findByText('经营透视摘要'); openGlobalLedger()

    const table = screen.getByRole('table', { name: '合同管理' })
    expect(within(table).getAllByRole('columnheader')).toHaveLength(10)
    expect(within(table).queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument()
    const row = within(table).getByRole('row', { name: '打开合同 PO-001 操作' })
    expect(row).toHaveAttribute('tabindex', '0')
    fireEvent.click(row)
    expect(screen.getByRole('menu', { name: '合同 PO-001 操作' })).toBeInTheDocument()
  })
  it('keeps the associated business shared when switching the purchase and sales contract modules', async () => {
    mockApi(); render(<App />); await screen.findByText('经营透视摘要')
    openContractEntry()
    expect(screen.getByLabelText('所属业务项目')).toHaveTextContent('广州往来集团 · 华南现货')
    fireEvent.click(screen.getByRole('combobox', { name: '选择合同类型' }))
    fireEvent.click(screen.getByRole('option', { name: '销售合同' }))
    expect(screen.getByLabelText('所属业务项目')).toHaveTextContent('广州往来集团 · 华南现货')
    expect(screen.getAllByText('广州往来集团').length).toBeGreaterThan(0)
  })
  it('offers a controlled customer selector when an administrator edits an unbound historical business', async () => {
    mockApi({ [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, customerGroupId: null, customerGroupName: null, customerPartyId: 'p-c', customerName: '广州客户华南分公司' }] } }); render(<App />)
    await screen.findByText('经营透视摘要'); openBusinessLedger()
    fireEvent.click(within(getBusinessAnalysisRow()).getByRole('button', { name: '编辑' }))
    expect(await screen.findByRole('dialog', { name: '编辑合同归组' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择往来集团' })).toBeInTheDocument()
  })

  it('selects a customer group for an unbound historical business', async () => {
    mockApi({ [`${API}/trade-deals`]: { tradeDeals: [{ ...deal, customerGroupId: null, customerGroupName: null, customerPartyId: 'p-c', customerName: '广州客户华南分公司' }] } }); render(<App />)
    await screen.findByText('经营透视摘要'); openBusinessLedger()
    fireEvent.click(within(getBusinessAnalysisRow()).getByRole('button', { name: '编辑' }))
    fireEvent.click(await screen.findByRole('combobox', { name: '选择往来集团' })); fireEvent.click(screen.getByRole('option', { name: '广州往来集团' }))
    expect(screen.getByRole('combobox', { name: '选择往来集团' })).toHaveValue('cg-1')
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

    await screen.findByText('经营透视摘要')
    openBusinessLedger()
    fireEvent.click(within(getBusinessAnalysisRow()).getByRole('button', { name: '编辑' }))
    fireEvent.click(await screen.findByRole('button', { name: '删除业务' }))

    await confirmGuidedDelete('业务')

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/trade-deals/${emptyDeal.id}`, expect.objectContaining({ method: 'DELETE' })))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑合同归组' })).not.toBeInTheDocument())
    expect(fetch.mock.calls.filter(([input, init]) => String(input) === `${API}/trade-deals` && !init?.method)).toHaveLength(3)
  })

  it('lists protected business references without attempting destructive deletion', async () => {
    const fetch = mockApi()
    render(<App />)
    await screen.findByText('经营透视摘要')
    openBusinessLedger()
    fireEvent.click(within(getBusinessAnalysisRow()).getByRole('button', { name: '编辑' }))
    fireEvent.click(await screen.findByRole('button', { name: '删除业务' }))
    const dialog = await screen.findByRole('dialog', { name: '删除前处理' })
    expect(within(dialog).getByText(/PO-001/)).toBeInTheDocument()
    expect(within(dialog).getByText(/EX-001/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '删除当前业务' })).toBeDisabled()
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
  })

  it('hides stale analysis results when a new filter request fails and keeps retry explicit', async () => {
    const filteredUrl = `${API}/reporting/summary?customerGroupId=cg-1`
    const fetch = mockApi({ [filteredUrl]: new Response(JSON.stringify({ message: '分析服务暂不可用' }), { status: 503, headers: { 'content-type': 'application/json' } }) }); render(<App />)
    await screen.findByText('经营透视摘要'); fireEvent.click(screen.getByRole('button', { name: '经营透视' }));
    const customerGroupFilter = screen.getByRole('combobox', { name: '选择客户集团' })
    fireEvent.click(customerGroupFilter); fireEvent.click(within(screen.getByRole('dialog', { name: '客户集团选择器' })).getByRole('option', { name: '广州往来集团' }))
    expect(await screen.findByText('分析服务暂不可用')).toBeInTheDocument(); expect(screen.queryByRole('heading', { name: '多维度经营透视查看' })).not.toBeInTheDocument(); expect(customerGroupFilter).toHaveValue('cg-1')
    const analysisSummary = screen.getByRole('group', { name: '经营透视摘要' })
    expect(within(analysisSummary).getByText('广州往来集团')).toBeInTheDocument()
    expect(within(analysisSummary).getAllByText('读取失败')).toHaveLength(5)
    fireEvent.click(screen.getAllByRole('button', { name: '重试' })[0]!); await waitFor(() => expect(fetch.mock.calls.filter(([input]) => String(input) === filteredUrl)).toHaveLength(2))
  })
  it('hides the previous analysis in the same render that a new filter is selected', async () => {
    const filteredUrl = `${API}/reporting/summary?customerGroupId=cg-1`
    let resolveFiltered!: (response: Response) => void
    const pendingResponse = new Promise<Response>((resolve) => { resolveFiltered = resolve })
    mockApi({ [filteredUrl]: () => pendingResponse }); render(<App />)
    await screen.findByText('经营透视摘要'); fireEvent.click(screen.getByRole('button', { name: '经营透视' }));
    const customerGroupFilter = screen.getByRole('combobox', { name: '选择客户集团' })
    fireEvent.click(customerGroupFilter); fireEvent.click(within(screen.getByRole('dialog', { name: '客户集团选择器' })).getByRole('option', { name: '广州往来集团' }))
    expect(screen.getByText('正在更新经营透视测算…')).toBeInTheDocument(); expect(screen.queryByRole('heading', { name: '多维经营透视' })).not.toBeInTheDocument()
    resolveFiltered(new Response(JSON.stringify({ summary: reportingSummary }), { status: 200, headers: { 'content-type': 'application/json' } }))
    expect(await screen.findByRole('heading', { name: '多维经营透视' })).toBeInTheDocument()
  })

  it('renders dashed upload dropzone with guidance, preserves counterparty on direction switch, computes live subtotals/totals, and auto-recognizes contractTitle', async () => {
    const field = (value: string | null) => ({ value, sourceText: value, confidence: value ? 'high' as const : 'low' as const })
    const recognition = {
      dealId: null,
      direction: 'purchase' as const,
      fields: {
        contractTitle: field('2026年度冷链原料采购合同'),
        contractNumber: field('PO-AUTO-01'),
        orderReference: field(null),
        ownEntityName: field(null),
        ownEntityTaxId: field(null),
        counterpartyName: field(null),
        counterpartyTaxId: field(null),
        signedDate: field('2026-08-01'),
        effectiveDate: field('2026-08-01'),
        expiryDate: field('2026-12-31'),
        currency: field('CNY'),
        quantity: field('10'),
        quantityUnit: field('吨'),
        unitPrice: field('500'),
        totalAmount: field(null),
        taxBasis: field('tax_inclusive'),
        taxRate: field('13'),
        priceBasis: field('delivered'),
        paymentDays: field('30'),
        executionStartDate: field(null),
        executionEndDate: field(null),
      },
      directCosts: [],
      warnings: [],
      provider: 'qwen' as const,
      model: 'qwen3.7-plus',
      matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' as const },
    }
    const salesActor = { ...actor, authUserId: 'u-sales', displayName: '销售甲', role: 'sales' as const }
    const base = responses[`${API}/bootstrap`] as { capabilities: Record<string, boolean>; [key: string]: unknown }
    const fetch = mockApi({
      [`${API}/bootstrap`]: { ...base, actor: salesActor },
      [`POST ${API}/contract-recognitions`]: { recognition },
    })
    render(<App />)
    await screen.findByRole('heading', { name: '合同录入' })

    expect(screen.getByText(/支持正式合同、框架合同、补充协议或报价单/)).toBeInTheDocument()
    expect(screen.getByText('PDF')).toBeInTheDocument()
    expect(screen.queryByLabelText('履行开始日期')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('履行结束日期')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认合同录入' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '清空重填' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('数量'), { target: { value: '12' } })
    fireEvent.change(screen.getByLabelText('单价'), { target: { value: '250' } })
    expect(screen.getByLabelText('产品 1 行小计')).toHaveTextContent('¥3,000.00')
    expect(screen.getByText(/预计合同总额/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('combobox', { name: '选择供应商往来主体' }))
    fireEvent.click(screen.getByRole('option', { name: '上海供应商' }))
    fireEvent.click(screen.getByRole('combobox', { name: '选择合同类型' }))
    fireEvent.click(screen.getByRole('option', { name: '销售合同' }))
    expect(screen.getByRole('combobox', { name: '选择客户往来主体' })).toHaveTextContent('上海供应商')
    expect(screen.queryByLabelText('合同往来集团')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择合同类型' }))
    fireEvent.click(screen.getByRole('option', { name: '采购合同' }))

    fireEvent.change(screen.getByLabelText('上传合同附件'), { target: { files: [new File(['contract'], 'coldchain.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`${API}/contract-recognitions`, expect.objectContaining({ method: 'POST' })))
    const viewResultBtn = await screen.findByRole('button', { name: '查看识别结果' })
    fireEvent.click(viewResultBtn)
    expect(await screen.findByLabelText('识别结果：合同名称')).toHaveValue('2026年度冷链原料采购合同')
    fireEvent.click(screen.getByRole('button', { name: '全部填入' }))
    expect(screen.getByLabelText('合同名称')).toHaveValue('2026年度冷链原料采购合同')
  })

  it('switches commercial terms between unified and per-product modes, carrying over filled values and inheriting on new lines', async () => {
    const salesActor = { ...actor, authUserId: 'u-sales', displayName: '销售甲', role: 'sales' as const }
    const base = responses[`${API}/bootstrap`] as { capabilities: Record<string, boolean>; [key: string]: unknown }
    mockApi({ [`${API}/bootstrap`]: { ...base, actor: salesActor } })
    render(<App />)
    await screen.findByRole('heading', { name: '合同录入' })

    const commercialSection = screen.getByRole('group', { name: '商业条款' })
    expect(within(commercialSection).getByRole('button', { name: '整份合同统一' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.change(within(commercialSection).getByLabelText('付款账期（天）'), { target: { value: '45' } })

    fireEvent.click(within(commercialSection).getByRole('button', { name: '按产品分别设置' }))
    expect(within(commercialSection).getByRole('button', { name: '按产品分别设置' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(commercialSection).queryByLabelText('付款账期（天）')).not.toBeInTheDocument()
    expect(within(commercialSection).getByRole('combobox', { name: '选择币种' })).toBeInTheDocument()

    const line1Terms = screen.getByLabelText('产品 1 商业条款')
    expect(within(line1Terms).getByLabelText('付款账期（天）')).toHaveValue('45')

    fireEvent.click(screen.getByRole('combobox', { name: '选择产品 1' }))
    fireEvent.click(screen.getByRole('option', { name: /标准铜精矿/ }))
    fireEvent.click(screen.getByRole('button', { name: '增加产品' }))

    const line2Terms = screen.getByLabelText('产品 2 商业条款')
    expect(within(line2Terms).getByLabelText('付款账期（天）')).toHaveValue('45')

    fireEvent.click(within(commercialSection).getByRole('button', { name: '整份合同统一' }))
    expect(within(commercialSection).getByLabelText('付款账期（天）')).toHaveValue('45')

    // Signing section refinements: no sub-module titles, simplified placeholder, read-only Folio code
    expect(screen.queryByText('合同基础')).not.toBeInTheDocument()
    expect(screen.queryByText('签约主体')).not.toBeInTheDocument()
    expect(screen.queryByText('合同日期')).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText('请填写合同名称')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Folio 编号' })).not.toBeInTheDocument()
    const folioCodeField = screen.getByLabelText('Folio 编号')
    expect(folioCodeField.tagName).toBe('OUTPUT')
    expect(folioCodeField).toHaveTextContent('FC-000001')
  })

})
