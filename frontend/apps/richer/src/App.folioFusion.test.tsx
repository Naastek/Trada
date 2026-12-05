import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import App from './App'
import { API, createRicherFixtures, openGlobalLedger, setViewport } from './appTestFixtures'
import { RICHER_TOAST_EVENT } from './toast'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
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
    title: '2026 华南原档合同 PO-001',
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

beforeEach(() => {
  const fixtures = createRicherFixtures()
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

describe('Richer read-only Folio fusion', () => {
  it('opens the shared ContractEditorModal in strict read-only mode from ContractDetails by folioCode', async () => {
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
    expect(within(detailsDialog).getByRole('link', { name: /去 Pacta 查看/ })).toBeInTheDocument()
    fireEvent.click(within(detailsDialog).getByRole('button', { name: '查看 Folio 合同' }))

    const folioDialog = await screen.findByRole('dialog', { name: /查看合同 · FC-000099/ })
    expect(await within(folioDialog).findByDisplayValue('2026 华南原档合同 PO-001')).toBeInTheDocument()
    expect(within(folioDialog).queryByRole('button', { name: /保存/ })).not.toBeInTheDocument()
  })

  it('keeps embedded Folio catalog views strictly read-only in Richer', async () => {
    mockApi({
      '/trada/folio/api/bootstrap': FOLIO_CONTRACTS_BOOTSTRAP,
    })
    render(<ToastProvider eventName={RICHER_TOAST_EVENT}><App /></ToastProvider>)

    await screen.findByText('经营透视摘要')
    fireEvent.click(screen.getAllByRole('button', { name: '往来集团' })[0]!)
    expect(await screen.findByText('当前账号仅可查看 Folio 资料。')).toBeInTheDocument()
    const createButtons = screen.queryAllByRole('button', { name: /新建/ })
      .filter((button) => button.getAttribute('aria-label') !== '新建个人视图')
    expect(createButtons).toHaveLength(0)
  })
})
