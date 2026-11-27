import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { clearCachedBootstrap } from './api/client'
import { clearFolioCatalogWorkspaceCache } from '../../../integrations/folioCatalog'
import type { BootstrapPayload } from '../shared/types'

const MOCK_FORMDESK_BOOTSTRAP: BootstrapPayload = {
  currentUser: {
    id: 'user-admin',
    username: 'junyu',
    name: '管理员',
    phone: '13800000000',
    role: 'admin',
    customerIds: [],
    favoriteProductIds: [],
    createdAt: '',
    updatedAt: '',
  },
  documentDefaults: {
    operatorName: '管理员',
    operatorPhone: '13800000000',
  },
  masterData: {
    customers: [{ id: 'fe-cust-1', name: '上海客户有限公司', shortName: '上海客户' }],
    serviceCompanies: [{ id: 'fe-own-1', name: '恒伟实创供应链', shortName: '恒伟实创' }],
    upstreamCompanies: [{ id: 'fe-sup-1', name: '上游供应商', shortName: '上游' }],
    products: [{ id: 'fp-1', officialName: '黄油 25kg', aliasName: '', specification: '25kg/箱', unit: '箱', requiresContract: false }],
    contracts: [{ id: 'fc-1', customerId: 'fe-cust-1', contractNumber: 'HT-001', contractType: 'upstream', addedDate: '2026-01-01', description: '年度合同' }],
    warehouses: [{ id: 'fl-1', customerId: 'fe-cust-1', destinationName: '上海', warehouseName: '浦东收货仓', receiverName: '张三', receiverPhone: '13900000001', receiverAddress: '浦东大道1号' }],
  },
  signingPresets: [],
  customerHeaderDefaults: {},
}

function createFolioBootstrap(canEdit = true) {
  return {
    masterDataMode: 'core-pg',
    actor: {
      authUserId: 'auth-admin',
      displayName: '管理员',
      isPlatformAdmin: canEdit,
      canEdit,
      permissionKeys: canEdit
        ? ['records.view', 'records.create', 'records.edit', 'contacts.view', 'history.view']
        : ['records.view'],
    },
    catalogs: [
      {
        key: 'entities',
        label: '主体',
        nameField: '全名',
        fields: [
          { name: '全名', type: 'text', required: true },
          { name: '简称', type: 'text' },
          { name: '主体用途', type: 'multiSelect', options: ['往来主体', '我方主体'] },
          { name: '往来角色', type: 'multiSelect', options: ['客户', '供应商'] },
          { name: '资料状态', type: 'select', options: ['正常', '归档'] },
        ],
      },
      {
        key: 'products',
        label: '产品',
        nameField: '产品全名',
        fields: [
          { name: '产品全名', type: 'text', required: true },
          { name: '资料状态', type: 'select', options: ['正常', '归档'] },
        ],
      },
      {
        key: 'locations',
        label: '地点',
        nameField: '仓库名称',
        fields: [
          { name: '仓库名称', type: 'text', required: true },
          { name: '资料状态', type: 'select', options: ['正常', '归档'] },
        ],
      },
      {
        key: 'contracts',
        label: '合同',
        nameField: '合同名称',
        fields: [
          { name: '合同名称', type: 'text', required: true },
          { name: '资料状态', type: 'select', options: ['正常', '归档'] },
        ],
      },
    ],
    records: [
      {
        id: 'fe-cust-1',
        kind: 'entities',
        code: 'FOL-E-001',
        version: 1,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        syncStatus: 'synced',
        availability: 'available',
        readonlyFields: [],
        fields: { 全名: '上海客户有限公司', 简称: '上海客户', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' },
      },
      {
        id: 'fe-own-1',
        kind: 'entities',
        code: 'FOL-E-002',
        version: 1,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        syncStatus: 'synced',
        availability: 'available',
        readonlyFields: [],
        fields: { 全名: '恒伟实创供应链', 简称: '恒伟实创', 主体用途: ['我方主体'], 往来角色: [], 资料状态: '正常' },
      },
      {
        id: 'fp-1',
        kind: 'products',
        code: 'FOL-P-001',
        version: 1,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        syncStatus: 'synced',
        availability: 'available',
        readonlyFields: [],
        fields: { 产品全名: '黄油 25kg', 资料状态: '正常' },
      },
      {
        id: 'fc-1',
        kind: 'contracts',
        code: 'FC-000001',
        version: 1,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        syncStatus: 'synced',
        availability: 'available',
        readonlyFields: [],
        fields: { 合同名称: '上海客户年度销售合同', 合同类型: '销售合同', 资料状态: '正常' },
      },
    ],
    sync: { configured: false, running: false, lastRun: null, counts: {}, conflicts: [] },
  }
}

describe('FormDesk single-sidebar Folio fusion', () => {
  beforeEach(() => {
    clearCachedBootstrap()
    clearFolioCatalogWorkspaceCache()
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearCachedBootstrap()
    clearFolioCatalogWorkspaceCache()
  })

  function installFetchMock(folioCanEdit = true) {
    const folioBootstrap = createFolioBootstrap(folioCanEdit)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/bootstrap') && !url.includes('/folio/')) {
        return new Response(JSON.stringify(MOCK_FORMDESK_BOOTSTRAP), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/api/master-data-preferences')) {
        return new Response(JSON.stringify({ hiddenKeys: { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] }, options: undefined }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/folio/api/contract-editor/bootstrap')) {
        return new Response(
          JSON.stringify({
            nextCode: 'FC-000002',
            nextSequence: 2,
            currencies: ['CNY', 'USD', 'HKD', 'EUR'],
            groups: [],
            entities: [
              { id: 'fe-own-1', code: 'FOL-E-002', name: '恒伟实创供应链', shortName: '恒伟实创', taxId: null, usage: ['我方主体'], roles: [], groupIds: [] },
              { id: 'fe-cust-1', code: 'FOL-E-001', name: '上海客户有限公司', shortName: '上海客户', taxId: null, usage: ['往来主体'], roles: ['客户'], groupIds: [] },
            ],
            products: [{ id: 'fp-1', code: 'FOL-P-001', name: '黄油 25kg', specification: '25kg/箱', packageUnit: '箱', unitWeightKg: 25 }],
            recognition: { available: false, visionReady: false, provider: 'qwen', model: null },
            permissions: { canCreate: folioCanEdit, canEdit: folioCanEdit, canUpload: folioCanEdit },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.includes('/folio/api/contract-editor/contracts/fc-1')) {
        return new Response(
          JSON.stringify({
            contract: {
              id: 'fc-1',
              code: 'FC-000001',
              title: '上海客户年度销售合同',
              originalContractNumber: 'SH-2026-01',
              contractKind: 'sale',
              documentNature: 'formal',
              ownEntityIds: ['fe-own-1'],
              counterpartyEntityIds: ['fe-cust-1'],
              customerGroupId: null,
              productIds: ['fp-1'],
              productQuotas: [],
              parentContractId: null,
              signedDate: '2026-01-10',
              effectiveDate: '2026-01-10',
              expiryDate: '2026-12-31',
              currency: 'CNY',
              totalAmount: 50000,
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
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.includes('/folio/api/bootstrap')) {
        return new Response(JSON.stringify(folioBootstrap), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/folio/api/catalog-grouping/')) {
        return new Response(JSON.stringify({ field: '' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
    })
  }

  it('renders a single sidebar with 3 groups and mounts FolioCatalogWorkspace natively without iframes', async () => {
    installFetchMock(true)
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    // Single sidebar with 3 groups
    expect(container.querySelectorAll('aside.sidebar')).toHaveLength(1)
    expect(screen.getByRole('group', { name: 'Folio' })).toBeInTheDocument()
    expect(screen.getByText('Folio')).toBeInTheDocument()
    expect(screen.getByText('设置与管理')).toBeInTheDocument()

    // Navigate to 往来主体 -> mounts FolioCatalogWorkspace filtered to counterparty entities
    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))
    expect(await screen.findByRole('heading', { name: '往来主体' })).toBeInTheDocument()
    expect(await screen.findByText('上海客户有限公司')).toBeInTheDocument()
    expect(screen.queryByText('恒伟实创供应链')).not.toBeInTheDocument()
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelectorAll('aside.sidebar')).toHaveLength(1)

    // Navigate to 我方主体 -> mounts FolioCatalogWorkspace filtered to own entities
    await userEvent.click(screen.getByRole('button', { name: '我方主体' }))
    expect(await screen.findByRole('heading', { name: '我方主体' })).toBeInTheDocument()
    expect(await screen.findByText('恒伟实创供应链')).toBeInTheDocument()
    expect(screen.queryByText('上海客户有限公司')).not.toBeInTheDocument()
  })

  it('gracefully degrades FolioCatalogWorkspace to read-only when user lacks Folio edit permission', async () => {
    installFetchMock(false)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    expect(await screen.findByRole('heading', { name: '产品' })).toBeInTheDocument()
    expect(await screen.findByText('当前账号仅可查看 Folio 资料。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增产品' })).not.toBeInTheDocument()
  })

  it('redirects legacy #upstreamCompanies and #accounts hashes cleanly', async () => {
    installFetchMock(true)
    window.history.replaceState(null, '', '/#upstreamCompanies')
    render(<App />)
    expect(await screen.findByRole('heading', { name: '往来主体' })).toBeInTheDocument()
    await waitFor(() => expect(window.location.hash).toBe('#customers'))
  })

  it('protects unsaved edits inside FolioCatalogWorkspace against beforeunload and sidebar tab switches', async () => {
    installFetchMock(true)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))
    expect(await screen.findByText('上海客户有限公司')).toBeInTheDocument()

    // Open inline row editor via double-click and type into a field to make the Folio workspace dirty
    await userEvent.dblClick(screen.getByText('上海客户有限公司'))
    const fullNameInput = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('.folio-cell-editor input')
      expect(input).toBeTruthy()
      return input!
    })
    await userEvent.type(fullNameInput, '（改）')

    // beforeunload must be prevented while Folio edits are unsaved
    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnloadEvent)
    expect(beforeUnloadEvent.defaultPrevented).toBe(true)

    // Clicking another sidebar tab must prompt to discard unsaved Folio changes
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存修改' })
    expect(dialog).toBeInTheDocument()

    // Canceling keeps the user on 往来主体 with their unsaved input intact
    const cancelBtn = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).find((btn) => btn.textContent?.includes('取消'))!
    await userEvent.click(cancelBtn)
    expect(fullNameInput.value).toContain('（改）')

    // Confirming switches to 产品
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    const dialog2 = await screen.findByRole('dialog', { name: '放弃未保存修改' })
    const confirmButtons = Array.from(dialog2.querySelectorAll<HTMLButtonElement>('button'))
    await userEvent.click(confirmButtons.find((btn) => btn.textContent?.includes('放弃修改'))!)
    expect(await screen.findByRole('heading', { name: '产品' })).toBeInTheDocument()
  })

  it('opens the shared full ContractEditorModal for embedded Folio contracts', async () => {
    installFetchMock(true)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '合同' }))
    expect(await screen.findByText('上海客户年度销售合同')).toBeInTheDocument()

    // Clicking an existing contract opens the shared ContractEditorModal with extra tabs
    await userEvent.click(screen.getByRole('button', { name: /FC-000001/ }))
    const editDialog = await screen.findByRole('dialog', { name: '编辑合同 · FC-000001' })
    expect(editDialog).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '合同详情' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '履约进度' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '变更记录' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存合同修改' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    // Clicking the contract name or row-end 编辑 button also opens the shared ContractEditorModal
    await userEvent.click(screen.getByRole('button', { name: '上海客户年度销售合同' }))
    expect(await screen.findByRole('dialog', { name: '编辑合同 · FC-000001' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    await userEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect(await screen.findByRole('dialog', { name: '编辑合同 · FC-000001' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    // Clicking 新建合同 opens the shared ContractEditorModal in create mode
    await userEvent.click(screen.getByRole('button', { name: '新建合同' }))
    expect(await screen.findByRole('dialog', { name: '录入新合同' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存合同' })).toBeInTheDocument()
  })

  it('opens the shared ContractEditorModal in read-only mode when user lacks Folio edit permission', async () => {
    installFetchMock(false)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '合同' }))
    expect(await screen.findByText('上海客户年度销售合同')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建合同' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '查看' }))
    expect(await screen.findByRole('dialog', { name: '查看合同 · FC-000001' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存合同修改' })).not.toBeInTheDocument()
  })
})
