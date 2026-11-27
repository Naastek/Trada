import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import App from './App'
import { API, createRicherFixtures, json, openGlobalLedger, setViewport } from './appTestFixtures'
import { RICHER_TOAST_EVENT } from './toast'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let responses: RicherFixtures['responses']
let mockApi: RicherFixtures['mockApi']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']

const FOLIO_CONTRACTS_BOOTSTRAP = {
  actor: { authUserId: 'u-1', displayName: '林可', canEdit: true, isAdmin: true },
  masterDataMode: 'core-db',
  catalogs: [
    {
      key: 'contracts',
      label: '合同',
      nameField: '合同名称',
      fields: [
        { name: '合同名称', type: 'text', required: true },
        { name: '资料状态', type: 'select', options: ['正常', '归档'] },
      ],
    },
    {
      key: 'groups',
      label: '集团',
      nameField: '集团名称',
      fields: [
        { name: '集团名称', type: 'text', required: true },
        { name: '资料状态', type: 'select', options: ['正常', '归档'] },
      ],
    },
  ],
  records: [
    {
      id: 'folio-contract-99',
      kind: 'contracts',
      code: 'FC-000099',
      version: 1,
      availability: 'available',
      readonlyFields: [],
      fields: { 合同名称: '2026 华南原档合同', 资料状态: '正常' },
    },
  ],
}

beforeEach(() => {
  const fixtures = createRicherFixtures()
  responses = fixtures.responses
  mockApi = fixtures.mockApi
  effectivePurchaseContract = fixtures.effectivePurchaseContract
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const CONTRACT_EDITOR_BOOTSTRAP = {
  nextCode: 'FC-000100',
  nextSequence: 100,
  currencies: ['CNY', 'USD', 'HKD', 'EUR'],
  groups: [],
  entities: [
    { id: 'own-1', code: 'FE-001', name: '恒伟实创', shortName: '恒伟实创', taxId: null, usage: ['我方主体'], roles: [], groupIds: [] },
    { id: 'party-1', code: 'FE-002', name: '华南供应商', shortName: '华南供应商', taxId: null, usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
  ],
  products: [{ id: 'prod-1', code: 'FP-001', name: '标准铜精矿', specification: '吨', packageUnit: '吨', unitWeightKg: 1000 }],
  recognition: { available: false, visionReady: false, provider: 'qwen', model: null },
  permissions: { canCreate: true, canEdit: true, canUpload: true },
}

const CONTRACT_EDITOR_RECORD_99 = {
  contract: {
    id: 'folio-contract-99',
    code: 'FC-000099',
    title: '2026 华南原档合同',
    originalContractNumber: 'PO-001',
    contractKind: 'purchase',
    documentNature: 'formal',
    ownEntityIds: ['own-1'],
    counterpartyEntityIds: ['party-1'],
    customerGroupId: null,
    productIds: ['prod-1'],
    productQuotas: [],
    parentContractId: null,
    signedDate: '2026-08-01',
    effectiveDate: '2026-08-01',
    expiryDate: '2026-12-31',
    currency: 'CNY',
    totalAmount: 100000,
    commercialTermsScope: 'unified',
    taxBasis: 'tax_inclusive',
    tradeTerm: null,
    priceBasis: 'delivered',
    paymentDays: 30,
    status: 'active',
    partyRolesSummary: null,
    notes: null,
    files: [],
    version: 1,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
  },
}

describe('Richer Folio fusion review regressions', () => {
  it('opens the shared ContractEditorModal from ContractDetails by folioCode', async () => {
    const contractWithFolio = { ...effectivePurchaseContract, folioCode: 'FC-000099', folioContractId: null }
    mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [contractWithFolio] },
      '/trada/folio/api/bootstrap': FOLIO_CONTRACTS_BOOTSTRAP,
      [`${API}/contract-editor/bootstrap`]: CONTRACT_EDITOR_BOOTSTRAP,
      [`${API}/contract-editor/contracts/folio-contract-99`]: CONTRACT_EDITOR_RECORD_99,
    })
    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)

    await screen.findByText('经营透视摘要')
    openGlobalLedger()
    const table = await screen.findByRole('table', { name: '合同管理' })
    fireEvent.click(within(table).getByRole('button', { name: 'PO-001' }))
    const detailsDialog = await screen.findByRole('dialog', { name: /采购合同 PO-001/ })
    fireEvent.click(within(detailsDialog).getByRole('button', { name: '查看 Folio 合同' }))

    const folioDialog = await screen.findByRole('dialog', { name: /编辑合同 · FC-000099/ })
    expect(await within(folioDialog).findByDisplayValue('2026 华南原档合同')).toBeInTheDocument()
  })

  it('opens the shared ContractEditorModal from duplicate contract banner when only a Folio record exists', async () => {
    const attachmentWithSha = {
      id: 'attachment-dup-1',
      rootAttachmentId: 'attachment-dup-1',
      generation: 1,
      role: 'main_contract',
      fileName: 'duplicate.pdf',
      mimeType: 'application/pdf',
      byteSize: 4,
      sha256: 'dup-sha-99',
      isCurrent: true,
      createdAt: '2026-08-02T00:00:00Z',
    }
    window.history.replaceState({}, '', '/trada/richer/?inputDraftId=draft-dup')
    mockApi({
      [`GET ${API}/input-drafts/draft-dup`]: {
        draft: {
          id: 'draft-dup',
          formKind: 'legal_contract',
          dealId: 'd-1',
          targetId: null,
          schemaVersion: 1,
          version: 2,
          baseVersion: null,
          status: 'editing',
          fields: { workflowKind: 'legalContract', contractDirection: 'purchase' },
          attachments: [attachmentWithSha],
          createdAt: '2026-08-02T00:00:00Z',
          updatedAt: '2026-08-02T00:00:00Z',
        },
      },
      [`${API}/legal-contracts/by-sha256/dup-sha-99`]: {
        duplicate: {
          legalContract: null,
          folioContractId: 'folio-contract-99',
          folioCode: 'FC-000099',
          title: '2026 华南原档合同',
        },
      },
      '/trada/folio/api/bootstrap': FOLIO_CONTRACTS_BOOTSTRAP,
      [`${API}/contract-editor/bootstrap`]: CONTRACT_EDITOR_BOOTSTRAP,
      [`${API}/contract-editor/contracts/folio-contract-99`]: CONTRACT_EDITOR_RECORD_99,
    })
    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)

    const openOriginalButton = await screen.findByRole('button', { name: '查看 Folio 合同' })
    fireEvent.click(openOriginalButton)

    const folioDialog = await screen.findByRole('dialog', { name: /编辑合同 · FC-000099/ })
    expect(await within(folioDialog).findByDisplayValue('2026 华南原档合同')).toBeInTheDocument()
  })

  it('opens the shared ContractEditorModal from Richer embedded Folio -> 合同 list', async () => {
    mockApi({
      '/trada/folio/api/bootstrap': FOLIO_CONTRACTS_BOOTSTRAP,
      '/trada/folio/api/contract-editor/bootstrap': CONTRACT_EDITOR_BOOTSTRAP,
      '/trada/folio/api/contract-editor/contracts/folio-contract-99': CONTRACT_EDITOR_RECORD_99,
    })
    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)

    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '合同' }))
    expect(await screen.findByText('2026 华南原档合同')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /FC-000099/ }))
    const editDialog = await screen.findByRole('dialog', { name: /编辑合同 · FC-000099/ })
    expect(await within(editDialog).findByDisplayValue('2026 华南原档合同')).toBeInTheDocument()
    expect(within(editDialog).getByRole('tab', { name: '履约进度' })).toBeInTheDocument()
  })

  it('shows Richer session expired dialog immediately when a Folio API request returns 401', async () => {
    mockApi({
      '/trada/folio/api/bootstrap': () => json({ message: '未登录' }, 401),
    })
    render(<App />)

    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '往来集团' }))

    const expiredDialog = await screen.findByRole('dialog', { name: '登录已过期' })
    expect(expiredDialog).toBeInTheDocument()
  })

  it('surfaces business directory refresh failure after a Folio catalog save and retries only the refresh', async () => {
    let bootstrapCalls = 0
    let folioCreateCalls = 0
    const fetch = mockApi({
      [`${API}/bootstrap`]: () => {
        bootstrapCalls += 1
        if (bootstrapCalls === 2) return json({ message: '业务目录暂不可用' }, 503)
        return json(responses[`${API}/bootstrap`])
      },
      '/trada/folio/api/bootstrap': FOLIO_CONTRACTS_BOOTSTRAP,
      'POST /trada/folio/api/records/groups': () => {
        folioCreateCalls += 1
        return json({
          record: {
            id: 'grp-new-1',
            kind: 'groups',
            code: 'GRP-001',
            version: 1,
            availability: 'available',
            readonlyFields: [],
            fields: { 集团名称: '新建华东集团', 资料状态: '正常' },
          },
        })
      },
    })
    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)

    await screen.findByText('经营透视摘要')
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Richer 主导航' })).getByRole('button', { name: '往来集团' }))
    fireEvent.click(await screen.findByRole('button', { name: /新建集团|新增集团|新建资料/ }))
    const createDialog = await screen.findByRole('dialog')
    fireEvent.change(within(createDialog).getByLabelText(/集团名称/), { target: { value: '新建华东集团' } })
    fireEvent.click(within(createDialog).getByRole('button', { name: '保存资料' }))

    expect(await screen.findByText('资料已保存，业务目录刷新失败')).toBeInTheDocument()
    expect(screen.getByText('业务目录暂不可用')).toBeInTheDocument()
    expect(folioCreateCalls).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: '重试刷新' }))
    await waitFor(() => expect(screen.queryByText('资料已保存，业务目录刷新失败')).not.toBeInTheDocument())
    expect(folioCreateCalls).toBe(1)
    expect(fetch.mock.calls.filter(([input]) => String(input) === `${API}/bootstrap`)).toHaveLength(3)
  })

  it('uses business-facing toast text instead of server-evidence terminology when saving a category', async () => {
    mockApi({
      [`PATCH ${API}/categories/cat-1`]: { category: { id: 'cat-1', name: '铜精矿', status: 'active' } },
    })
    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)

    await screen.findByText('经营透视摘要')
    fireEvent.click(screen.getByRole('button', { name: 'Richer 设置' }))
    fireEvent.click(within(await screen.findByRole('row', { name: /铜精矿/ })).getByRole('button', { name: '编辑' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑品类' })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))

    expect(await screen.findByText('品类已保存。')).toBeInTheDocument()
    expect(screen.queryByText(/服务端证据/)).not.toBeInTheDocument()
  })
})
