import { act, fireEvent, render as renderWithProviders, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { type ReactElement, useMemo, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'

import App from './App'
import { canAccessFormDeskView } from './workspaceModel'
import { DocumentPreview, type PreviewFieldValues } from './components/DocumentPreview'
import { createBlankDraftValues, todayInputValue } from '../shared/draftModel'
import { resolveDocument } from '../shared/documentResolver'
import { applyAutomaticSigningLayers } from '../shared/signingLayers'
import type { BootstrapPayload, DraftFormValues, DraftLineItem, SignatureLayer, SignatureLayerState } from '../shared/types'
import { selectChoice } from './testChoice'
import { FORMDESK_TOAST_EVENT } from './components/toastEvents'

const appStyles = readFileSync(resolve(__dirname, 'App.css'), 'utf8')
const appSource = readFileSync(resolve(__dirname, 'App.tsx'), 'utf8')
const workspaceSources = [
  ['App.tsx', appSource],
  ...readdirSync(resolve(__dirname, 'features'), { recursive: true })
    .filter((file): file is string => typeof file === 'string' && file.endsWith('.tsx') && !file.includes('.test.'))
    .map((file) => [file, readFileSync(resolve(__dirname, 'features', file), 'utf8')]),
] as [string, string][]
const workspaceSource = workspaceSources.map(([, source]) => source).join('\n')
const appEntrySource = readFileSync(resolve(__dirname, 'main.tsx'), 'utf8')
const toastEventsSource = readFileSync(resolve(__dirname, 'components/toastEvents.ts'), 'utf8')
const documentPreviewSource = readFileSync(resolve(__dirname, 'components/DocumentPreview.tsx'), 'utf8')
const sharedShellStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/shell.css'), 'utf8')
const sharedComponentStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/components.css'), 'utf8')
const sharedInputStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/inputs.css'), 'utf8')
const sharedFloatingStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/floating.css'), 'utf8')
const CARGO_RAW_INPUT_TEMPLATE_FOR_TEST = `产品：
装运数量：
批次：；

本车实装*件，需要换纸箱*个`
const VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST = `提货日期：
起止地：
车号：
车型：
司机姓名：
电话：
身份证：

备注：随货 COA`

function render(ui: ReactElement) {
  return renderWithProviders(
    <ToastProvider eventName={FORMDESK_TOAST_EVENT}>
      {ui}
    </ToastProvider>,
  )
}

const bootstrap: BootstrapPayload = {
  currentUser: {
    id: 'user-1',
    username: 'junyu',
    role: 'admin',
    name: '陈经理',
    phone: '13800000000',
    createdAt: '',
    updatedAt: '',
  },
  masterData: {
    customers: [
      { id: 'customer-tastient', name: '塔斯汀餐饮管理有限公司', shortName: '塔斯汀' },
      { id: 'customer-fresh', name: '鲜生活冷链有限公司', shortName: '鲜生活' },
    ],
    upstreamCompanies: [
      { id: 'upstream-xingshuangyao', name: '星双耀食品供应链有限公司', shortName: '星双耀' },
    ],
    serviceCompanies: [{ id: 'service-giverny', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' }],
    products: [
      {
        id: 'product-butter',
        officialName: '维艺起酥油',
        aliasName: '起酥油',
        specification: '16kg/箱',
        unit: '箱',
        requiresContract: true,
      },
    ],
    contracts: [
      {
        id: 'contract-upstream',
        customerId: 'customer-tastient',
        contractNumber: 'UP-2026-001',
        contractType: 'upstream',
        addedDate: '2026-04-28',
        description: '采购合同',
      },
      {
        id: 'contract-downstream',
        customerId: 'customer-tastient',
        contractNumber: 'DOWN-2026-001',
        contractType: 'downstream',
        addedDate: '2026-04-27',
        description: '销售合同',
      },
    ],
    warehouses: [
      {
        id: 'warehouse-xuzhou',
        customerId: 'customer-tastient',
        destinationName: '徐州',
        warehouseName: '徐州',
        receiverName: '塔斯汀单证室',
        receiverPhone: '19306220816',
        receiverAddress: '江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）',
      },
      {
        id: 'warehouse-shanghai',
        customerId: 'customer-fresh',
        destinationName: '上海',
        warehouseName: '上海',
        receiverName: '鲜生活收货组',
        receiverPhone: '13800138000',
        receiverAddress: '上海市浦东新区冷链园',
      },
    ],
  },
  documentDefaults: {
    operatorName: '陈经理',
    operatorPhone: '13800000000',
  },
  signingPresets: [
    {
      id: 'preset-signature',
      kind: 'signature',
      name: '默认签名',
      imageData: 'data:image/svg+xml,%3Csvg%20role%3D%22img%22%3E%3C/svg%3E',
      userId: 'user-1',
      isDefault: true,
    },
    {
      id: 'preset-stamp',
      kind: 'stamp',
      name: '默认图章',
      imageData: 'data:image/svg+xml,%3Csvg%20role%3D%22img%22%3E%3C/svg%3E',
      isDefault: true,
    },
    {
      id: 'preset-giverny-stamp',
      kind: 'stamp',
      name: '吉维尼业务章',
      imageData: 'data:image/png;base64,giverny',
      isDefault: false,
      ...({ serviceCompanyId: 'service-giverny' } as Record<string, string>),
    },
  ],
}

const users = [
  {
    id: 'user-admin',
    username: 'junyu',
    role: 'admin',
    name: '管理员',
    phone: '',
    customerIds: [],
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'user-jessie',
    username: 'jessie',
    role: 'user',
    name: 'Jessie',
    phone: '',
    signatureImage: 'data:image/png;base64,jessie-signature',
    customerIds: ['customer-tastient'],
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'user-lizizhao',
    username: 'lizizhao',
    role: 'user',
    name: '李子钊',
    phone: '',
    signatureImage: 'data:image/png;base64,lizizhao-signature',
    customerIds: ['customer-fresh'],
    createdAt: '',
    updatedAt: '',
  },
]

type PreviewLayerSelection = { side: keyof SignatureLayerState; id: string }

function createPreviewFixture(signatureLayers?: SignatureLayerState) {
  const draftValues = createBlankDraftValues(bootstrap, new Date('2026-04-29T00:00:00+08:00'))
  const resolvedSignatureLayers =
    signatureLayers ?? applyAutomaticSigningLayers(bootstrap, draftValues)

  return {
    draftValues,
    signatureLayers: resolvedSignatureLayers,
    resolved: resolveDocument(bootstrap, draftValues, resolvedSignatureLayers),
  }
}

function SigningPreviewHarness() {
  const { draftValues, signatureLayers: initialSignatureLayers } = useMemo(
    () => createPreviewFixture(),
    [],
  )
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(initialSignatureLayers)
  const [selectedLayer, setSelectedLayer] = useState<PreviewLayerSelection | null>(null)
  const resolved = useMemo(
    () => resolveDocument(bootstrap, draftValues, signatureLayers),
    [draftValues, signatureLayers],
  )

  function updateSignatureLayer(
    side: keyof SignatureLayerState,
    id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) {
    setSignatureLayers((current) => ({
      ...current,
      [side]: current[side].map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
    }))
  }

  return (
    <DocumentPreview
      draft={resolved}
      editableField={null}
      fieldOptions={{}}
      fieldValues={{} as PreviewFieldValues}
      selectedSignatureLayer={selectedLayer}
      zoom="fit"
      onActivateField={() => undefined}
      onChangeField={() => undefined}
      onChangeSignatureLayer={updateSignatureLayer}
      onSelectSignatureLayer={setSelectedLayer}
    />
  )
}

describe('App', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    const localStorageStore = new Map<string, string>()
    const localStorageMock: Storage = {
      get length() {
        return localStorageStore.size
      },
      clear: vi.fn(() => localStorageStore.clear()),
      getItem: vi.fn((key: string) => localStorageStore.get(key) ?? null),
      key: vi.fn((index: number) => Array.from(localStorageStore.keys())[index] ?? null),
      removeItem: vi.fn((key: string) => {
        localStorageStore.delete(key)
      }),
      setItem: vi.fn((key: string, value: string) => {
        localStorageStore.set(key, value)
      }),
    }

    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
    vi.stubGlobal('confirm', vi.fn(() => true))
    vi.stubGlobal('prompt', vi.fn(() => 'new-jessie-password'))
    vi.stubGlobal('showDirectoryPicker', vi.fn(async () => ({
      getFileHandle: vi.fn(async (_filename: string, options?: { create?: boolean }) => {
        if (!options?.create) {
          throw new DOMException('File does not exist', 'NotFoundError')
        }
        return {
          createWritable: vi.fn(async () => ({
            close: vi.fn(async () => undefined),
            write: vi.fn(async () => undefined),
          })),
        }
      }),
    })))
    const anchorClick = vi.fn()
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const element = document.createElementNS('http://www.w3.org/1999/xhtml', tagName) as HTMLElement

      if (tagName.toLowerCase() === 'a') {
        Object.defineProperty(element, 'click', { value: anchorClick })
      }

      return element
    }) as typeof document.createElement)
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => '' })
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })
    }
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:formdesk-export')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: vi.fn(async () => undefined),
      },
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.endsWith('/api/master-data-preferences')) return new Response(JSON.stringify({ hiddenKeys: { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] } }))

      if (url.startsWith('/trada/folio/api/source?')) {
        return new Response(JSON.stringify({ message: '来源映射未建立' }), { status: 404 })
      }

      if (url.includes('/api/folio-catalog')) {
        return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      }

      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(bootstrap), { status: 200 })
      }

      if (url.endsWith('/api/account/signature') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))

        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              ...bootstrap.currentUser,
              signatureImage: body.signatureImage,
            },
            authenticatedUser: {
              ...(bootstrap.authenticatedUser ?? bootstrap.currentUser),
              signatureImage: body.signatureImage,
            },
          }),
          { status: 200 },
        )
      }

      if (url.endsWith('/api/users') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify(users), { status: 200 })
      }

      if (url.endsWith('/api/customer-assignments') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            users: users.filter((user) => user.role === 'user').map(({ id, username, name }) => ({ id, username, name })),
            assignments: {
              'customer-tastient': ['user-jessie'],
              'customer-fresh': ['user-lizizhao'],
            },
          }),
          { status: 200 },
        )
      }

      if (url.includes('/api/customer-assignments/') && init?.method === 'PUT') {
        const customerId = url.split('/').pop()
        const body = JSON.parse(String(init.body))

        return new Response(
          JSON.stringify({
            users: users.filter((user) => user.role === 'user').map(({ id, username, name }) => ({ id, username, name })),
            assignments: {
              'customer-tastient': customerId === 'customer-tastient' ? body.userIds : ['user-jessie'],
              'customer-fresh': customerId === 'customer-fresh' ? body.userIds : ['user-lizizhao'],
            },
          }),
          { status: 200 },
        )
      }

      if (url.includes('/api/master-data-visibility/') && (!init?.method || init.method === 'GET')) {
        const resource = url.split('/').pop()
        const recordIds = resource === 'serviceCompanies'
          ? bootstrap.masterData.serviceCompanies.map((record) => record.id)
          : bootstrap.masterData.products.map((record) => record.id)
        return new Response(JSON.stringify({
          resource,
          users: users.filter((user) => user.role === 'user').map(({ id, username, name }) => ({ id, username, name })),
          assignments: Object.fromEntries(recordIds.map((id) => [id, ['user-jessie']])),
        }), { status: 200 })
      }

      if (url.includes('/api/master-data-visibility/') && init?.method === 'PUT') {
        const parts = url.split('/')
        const recordId = parts.pop()!
        const resource = parts.pop()!
        const body = JSON.parse(String(init.body))
        const recordIds = resource === 'serviceCompanies'
          ? bootstrap.masterData.serviceCompanies.map((record) => record.id)
          : bootstrap.masterData.products.map((record) => record.id)
        return new Response(JSON.stringify({
          resource,
          users: users.filter((user) => user.role === 'user').map(({ id, username, name }) => ({ id, username, name })),
          assignments: Object.fromEntries(recordIds.map((id) => [id, id === recordId ? body.userIds : ['user-jessie']])),
        }), { status: 200 })
      }

      if (url.includes('/api/users/') && init?.method === 'PUT') {
        const id = url.split('/').pop()
        const body = JSON.parse(String(init.body))

        return new Response(JSON.stringify({ id, ...body, createdAt: '', updatedAt: '' }), { status: 200 })
      }

      if (url.includes('/api/users/') && url.endsWith('/password') && init?.method === 'PUT') {
        const id = url.split('/').at(-2)
        const user = users.find((record) => record.id === id)

        return new Response(JSON.stringify(user), { status: 200 })
      }

      if (url.includes('/api/users/') && url.endsWith('/reset-initial-password') && init?.method === 'POST') {
        const id = url.split('/').at(-2)
        const user = users.find((record) => record.id === id)

        return new Response(JSON.stringify(user), { status: 200 })
      }

      if (url.includes('/api/master-data/') && init?.method === 'PUT') {
        const id = url.split('/').pop()
        const body = JSON.parse(String(init.body))

        return new Response(JSON.stringify({ id, ...body }), { status: 200 })
      }

      if (url.includes('/api/master-data/') && init?.method === 'POST') {
        const resource = url.split('/').pop()
        const body = JSON.parse(String(init.body))

        return new Response(JSON.stringify({ id: `${resource}-created`, ...body }), { status: 201 })
      }

      if (url.includes('/api/signing-presets/') && init?.method === 'PUT') {
        const id = url.split('/').pop()
        const body = JSON.parse(String(init.body))

        return new Response(JSON.stringify({ id, ...body }), { status: 200 })
      }

      if (url.includes('/api/document-export/pdf/')) {
        const deliveryIndex = JSON.parse(String(init?.body)).deliveryIndex

        return new Response('{}', {
          status: 200,
          headers: typeof deliveryIndex === 'number' ? { 'X-Formdesk-Delivery-Index': String(deliveryIndex) } : {},
        })
      }

      return new Response('{}', { status: 200 })
    }))
  })

  it.each([
    ['customers', '客户', 'customer-fresh', '鲜生活冷链有限公司'],
    ['serviceCompanies', '主体', 'service-giverny', '吉维尼（上海）实业发展有限公司'],
    ['upstreamCompanies', '上游', 'upstream-xingshuangyao', '星双耀食品供应链有限公司'],
    ['products', '产品', 'product-butter', '维艺起酥油'],
    ['contracts', '合同', 'contract-upstream', 'UP-2026-001'],
    ['warehouses', '仓库', 'warehouse-xuzhou', '徐州'],
  ])('applies %s personal display preferences without deleting records', async (resource, nav, id, label) => {
    const base = vi.mocked(fetch).getMockImplementation()!
    const hiddenKeys = { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [], [resource]: [`local:${id}`] }
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/api/master-data-preferences')
      ? new Response(JSON.stringify({ hiddenKeys })) : base(input, init))
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: nav }))
    await waitFor(() => expect(within(screen.getByRole('table')).queryByText(label, { exact: true })).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('checkbox', { name: '显示全部资料' }))
    expect(within(screen.getByRole('table')).getAllByText(label, { exact: true }).length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: '显示偏好' }))
    expect(within(screen.getByRole('dialog')).getByRole('checkbox', { name: resource === 'products' ? '起酥油（维艺起酥油） · 16kg/箱' : label })).not.toBeChecked()
  })

  it('persists personal visibility and keeps the currently selected customer in draft choices', async () => {
    const base = vi.mocked(fetch).getMockImplementation()!
    const hiddenKeys = { customers: [] as string[], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] }
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/master-data-preferences/customers')) {
        const body = JSON.parse(String(init?.body))
        hiddenKeys.customers = body.visible ? [] : [body.key]
        return new Response(JSON.stringify({ hiddenKeys }))
      }
      if (url.endsWith('/api/master-data-preferences')) return new Response(JSON.stringify({ hiddenKeys }))
      return base(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByRole('combobox', { name: '客户' }), 'customer-tastient')
    await userEvent.click(screen.getByRole('button', { name: '客户' }))
    await userEvent.click(screen.getByRole('button', { name: '放弃并继续' }))
    await userEvent.click(screen.getByRole('button', { name: '显示偏好' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: '塔斯汀餐饮管理有限公司' }))
    await waitFor(() => expect(hiddenKeys.customers).toEqual(['local:customer-tastient']))
    await userEvent.click(screen.getByRole('button', { name: '完成' }))
    await userEvent.click(screen.getByRole('button', { name: '制单台' }))
    await userEvent.click(screen.getByRole('combobox', { name: '客户' }))
    expect(await screen.findByRole('option', { name: '塔斯汀（塔斯汀餐饮管理有限公司）' })).toBeInTheDocument()
  })

  it('keeps draft-only users focused on a single document toolbar without display preference controls', async () => {
    const base = vi.mocked(fetch).getMockImplementation()!
    const limited = { ...bootstrap, currentUser: { ...bootstrap.currentUser, modulePermissions: {
      mode: 'role-defaults-plus-overrides', role: 'user', locked: false, defaultPermissionKeys: [],
      overrides: { allow: [], deny: [] }, effectivePermissionKeys: ['formdesk.page.draft'],
    } } }
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/api/bootstrap')
      ? new Response(JSON.stringify(limited)) : base(input, init))
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    expect(screen.queryByRole('button', { name: '客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '显示偏好' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '显示全部资料' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '资料变更通知' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: '制单工具' })).getByRole('button', { name: '制单检查' })).toBeInTheDocument()
  })

  it('ignores stale bridge bootstrap handoff and refetches bootstrap', async () => {
    window.sessionStorage.setItem('formdesk:bridge-bootstrap', JSON.stringify(bootstrap))

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/bootstrap'), expect.anything())
    expect(window.sessionStorage.getItem('formdesk:bridge-bootstrap')).toBeNull()
  })

  it('reuses cached bootstrap when the server reports it unchanged', async () => {
    window.sessionStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-cached"', currentUserId: bootstrap.currentUser.id, payload: bootstrap }),
    )
    vi.mocked(fetch).mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('If-None-Match')).toBe('"bootstrap-cached"')
      return new Response(null, { status: 304, headers: { ETag: '"bootstrap-cached"' } })
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    const bootstrapCalls = vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/api/bootstrap'))
    expect(bootstrapCalls).toHaveLength(1)
  })

  it('replaces cached bootstrap after the server sends a new payload', async () => {
    const nextBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: { ...bootstrap.currentUser, id: 'user-2', username: 'next-user', name: '新用户' },
      documentDefaults: { operatorName: '新用户', operatorPhone: bootstrap.documentDefaults.operatorPhone },
    }
    window.sessionStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-old"', currentUserId: bootstrap.currentUser.id, payload: bootstrap }),
    )
    vi.mocked(fetch).mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('If-None-Match')).toBe('"bootstrap-old"')
      return new Response(JSON.stringify(nextBootstrap), {
        status: 200,
        headers: { ETag: '"bootstrap-new"' },
      })
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(window.sessionStorage.getItem('formdesk:bootstrap-cache')).toBe(
      JSON.stringify({ etag: '"bootstrap-new"', currentUserId: 'user-2', payload: nextBootstrap }),
    )
  })

  it('labels software switch choices by what each platform does', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const switcher = container.querySelector('.sidebar-app-switch')
    expect(switcher).not.toBeNull()
    const switcherScope = within(switcher as HTMLElement)
    await userEvent.click(switcherScope.getByRole('button', { name: '切换软件' }))
    const menu = screen.getByRole('menu', { name: '切换软件' })
    const menuScope = within(menu)

    expect(menuScope.getByText('FormDesk')).toBeInTheDocument()
    expect(menuScope.getByText('制单')).toBeInTheDocument()
    expect(menuScope.getByText('Stoka')).toBeInTheDocument()
    expect(menuScope.getByText('计划')).toBeInTheDocument()
    expect(menuScope.getByText('PassAuth')).toBeInTheDocument()
    expect(menuScope.getByText('账号')).toBeInTheDocument()
    expect(menuScope.queryByText('当前')).not.toBeInTheDocument()
    expect(menuScope.queryByText('进入')).not.toBeInTheDocument()
    expect(menuScope.queryByText('管理')).not.toBeInTheDocument()
  })

  it('uses theme surface tokens for the desktop software switch menu', async () => {
    expect(sharedShellStyles).toContain('.sidebar-app-switch__menu')
    expect(sharedShellStyles).toContain('background: var(--color-surface);')
    expect(sharedShellStyles).toContain('color: var(--color-text);')
    expect(sharedShellStyles).toContain('border: 1px solid var(--color-border-medium);')
    expect(sharedShellStyles).toContain('background: color-mix(in srgb, var(--color-brand) 12%, var(--color-surface));')
    expect(appStyles).not.toContain('.sidebar-app-switch__menu {')
    expect(appStyles).not.toContain('background: color-mix(in srgb, var(--color-sidebar-bg) 92%, black 8%);')
  })

  it('inherits the shared sidebar active indicator instead of hand-coding one locally', () => {
    expect(sharedShellStyles).toContain('.nav-item--active::before,')
    expect(sharedShellStyles).toContain('background: var(--color-sidebar-active-bar);')
    expect(appStyles).not.toContain('.nav-item--active::before')
  })

  it('uses shared motion for dropdowns and the shared modal shell', () => {
    expect(sharedInputStyles).toContain('.choice-select-popover {')
    expect(sharedFloatingStyles).toContain(".trada-floating-layer[data-state='open'] > .trada-floating-surface")
    expect(sharedFloatingStyles).toContain('animation: trada-floating-enter var(--trada-motion-duration-fast)')
    expect(appStyles).not.toMatch(/\.choice-select-popover\s*\{[^}]*animation:/s)
    expect(appStyles).not.toMatch(/\.choice-select-popover\s*\{[^}]*transform(?:-origin)?:/s)
    expect(sharedComponentStyles).toContain('.modal-backdrop')
    expect(sharedComponentStyles).toContain('.modal-panel')
    expect(sharedComponentStyles).toContain('animation: trada-motion-backdrop-enter var(--trada-motion-duration-panel)')
    expect(sharedComponentStyles).toContain('animation: trada-motion-dialog-enter var(--trada-motion-duration-panel)')
    expect(appStyles).not.toContain('.unrecognized-info-backdrop')
  })

  it('creates Folio master data in FormDesk and keeps the change-notice panel on shared tokens', () => {
    const folioActions = readFileSync(resolve(__dirname, 'components/FolioMasterDataActions.tsx'), 'utf8')
    const folioLink = readFileSync(resolve(__dirname, 'components/FolioSourceLink.tsx'), 'utf8')
    const folioSurface = `${folioActions}\n${folioLink}\n${workspaceSource}`
    expect(folioActions).toContain('createFolioRecord')
    expect(folioActions).toContain('<Modal')
    expect(folioSurface).not.toContain('选用 Folio')
    expect(folioSurface).not.toContain('在 Folio 新建')
    expect(folioSurface).not.toContain('制单设置')
    expect(folioSurface).not.toMatch(/\/trada\/richer/)
    expect(folioActions).not.toContain('/sync/run')
    expect(folioLink).toContain('在 FormDesk 中打开 Folio 资料')
    expect(folioLink).toContain('<FolioMark')
    expect(appStyles).toContain('.trada-deletion-notice {')
    expect(appStyles).toContain('border-radius: var(--radius)')
    expect(appStyles).toContain('padding: var(--panel-gap)')
    expect(appStyles).toContain('.trada-deletion-notice-popover { display: grid; gap: var(--panel-gap); }')
  })

  it('renders generic FormDesk action controls through shared control components', () => {
    expect(appSource).toMatch(/import\s*\{[^}]*\bButton\b[^}]*\}\s*from\s*['"]@trada\/ui\/controls['"]/)
    expect(appSource).toContain('SessionExpiredDialog')
    const dialogSource = readFileSync(resolve(__dirname, 'components/DocumentPreviewDialog.tsx'), 'utf8')
    expect(documentPreviewSource).toContain("import { IconButton } from '@trada/ui/controls'")
    expect(dialogSource).toContain("import { Button } from '@trada/ui/controls'")
    for (const [fileName, source] of [...workspaceSources,
      ['DocumentPreview.tsx', documentPreviewSource], ['DocumentPreviewDialog.tsx', dialogSource],
    ] as const) {
      expect(source.match(/className=["'`](?:primary|secondary|danger|icon)-button/g), fileName).toBeNull()
    }
  })

  it('uses shared state components for compact FormDesk loading and empty displays', () => {
    for (const component of ['EmptyState', 'ErrorState', 'FullscreenState', 'LoadingState']) {
      expect(workspaceSource).toMatch(new RegExp(`import\\s*\\{[^}]*\\b${component}\\b[^}]*\\}\\s*from\\s*['"]@trada/ui/states['"]`))
    }
    expect(appSource).toContain('<LoadingState message="正在准备制单台。" />')
    expect(workspaceSource).toContain('<EmptyState className="muted signing-empty-state" title={null} message="暂无签章图层。" />')
    expect(workspaceSource).toContain('<EmptyState className="muted account-signature-empty" title={null} message="未配置签名图片。" />')
  })

  it('uses FormDesk effective page permissions for navigation visibility', () => {
    const user: BootstrapPayload['currentUser'] = {
      ...bootstrap.currentUser,
      role: 'admin',
      modulePermissions: {
        mode: 'role-defaults-plus-overrides', role: 'admin', locked: false,
        defaultPermissionKeys: [], overrides: { allow: [], deny: [] },
        effectivePermissionKeys: ['formdesk.page.products'],
      },
    }
    expect(canAccessFormDeskView(user, 'products')).toBe(true)
    expect(canAccessFormDeskView(user, 'draft')).toBe(false)
    expect(canAccessFormDeskView(user, 'settings')).toBe(false)
  })

  it('uses effective FormDesk action permissions instead of role-only write gates', async () => {
    const actionLimitedBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        role: 'admin',
        modulePermissions: {
          mode: 'role-defaults-plus-overrides',
          role: 'admin',
          locked: false,
          defaultPermissionKeys: [],
          overrides: { allow: [], deny: [] },
          effectivePermissionKeys: [
            'formdesk.page.draft',
            'formdesk.page.customers',
            'formdesk.page.products',
            'formdesk.page.signingPresets',
            'formdesk.page.settings',
            'formdesk.masterData.customers.read',
            'formdesk.masterData.products.read',
            'formdesk.signingPresets.read',
            'formdesk.settings.view',
          ],
        },
      },
    }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(actionLimitedBootstrap), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 404 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    expect(screen.getByRole('heading', { name: '产品' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存资料' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑产品/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /删除产品/ })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '客户' }))
    expect(screen.queryByRole('checkbox', { name: '李子钊' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '签章' }))
    expect(screen.getByRole('list', { name: '签章素材列表' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑签章素材/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('素材类型')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '设置' }))
    expect(screen.queryByRole('button', { name: '导出基础资料与签章' })).not.toBeInTheDocument()
  })

  it('keeps software switching available inside the mobile menu', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const mobileToggle = screen.getByRole('button', { name: '打开导航菜单' })
    expect(mobileToggle).not.toHaveClass('icon-button--light')
    await userEvent.click(mobileToggle)

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(mobileNavigation).getByRole('link', { name: 'FormDesk 制单' })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(mobileNavigation).getByRole('link', { name: 'Stoka 计划' })).toHaveAttribute('href', '/trada/stoka/')
    expect(within(mobileNavigation).getByRole('link', { name: 'PassAuth 账号' })).toHaveAttribute('href', '/trada/passauth/')
  })

  it('starts the PassAuth-first logout policy from the real mobile menu and disables it while pending', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    const logoutOrder: string[] = []
    let resolvePassAuthLogout!: (response: Response) => void
    const pendingPassAuthLogout = new Promise<Response>((resolve) => {
      resolvePassAuthLogout = resolve
    })

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return pendingPassAuthLogout
      }
      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('formdesk')
        return new Response(null, { status: 204 })
      }
      return baseImplementation(input, init)
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    const mobileLogout = within(mobileNavigation).getByRole('button', { name: '退出登录' })
    expect(mobileLogout).toBeEnabled()

    fireEvent.click(mobileLogout)
    await waitFor(() => expect(logoutOrder).toEqual(['passauth']))
    expect(mobileLogout).toBeDisabled()
    fireEvent.click(mobileLogout)
    expect(logoutOrder).toEqual(['passauth'])

    resolvePassAuthLogout(new Response(JSON.stringify({ message: 'PassAuth 暂时不可用' }), { status: 503 }))
    expect(await screen.findByRole('alert')).toHaveTextContent('FormDesk 工作区仍保留')
    expect(logoutOrder).toEqual(['passauth'])
    expect(mobileLogout).toBeEnabled()
  })

  it('shows the session expired dialog with a relogin link when a request returns 401', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()

    vi.mocked(fetch).mockImplementation(async () => (
      new Response(JSON.stringify({ message: '请先登录' }), { status: 401 })
    ))
    await userEvent.click(screen.getByRole('button', { name: '客户' }))

    const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
    expect(within(dialog).getByText('登录已过期')).toBeInTheDocument()
    const reloginLink = within(dialog).getByRole('link', { name: '重新登录' })
    expect(reloginLink).toHaveAttribute('href', '/trada/login?next=/trada/formdesk/')
    expect(reloginLink).toHaveFocus()

    await userEvent.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
  })

  it('locks cached FormDesk pages after 1 hour idle and blocks page actions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      render(<App />)
      expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
      await act(async () => undefined)

      act(() => {
        vi.advanceTimersByTime(60 * 60 * 1000)
      })

      const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
      expect(dialog).toHaveTextContent('登录已过期，可能因超过 1 小时没有操作或已在其他标签页退出')

      const requestCountBeforeClick = vi.mocked(fetch).mock.calls.length
      fireEvent.click(screen.getByRole('button', { name: '客户' }))

      expect(screen.getByRole('heading', { name: '制单台' })).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: '客户' })).not.toBeInTheDocument()
      expect(vi.mocked(fetch).mock.calls).toHaveLength(requestCountBeforeClick)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the module and PassAuth sessions alive only after user activity', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { unmount } = render(<App />)
      await screen.findByRole('heading', { name: '制单台' })
      await act(async () => undefined)

      const moduleKeepAliveCalls = () =>
        vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/api/me')).length
      const passAuthKeepAliveCalls = () =>
        vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === '/trada/passauth/api/auth/me').length

      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(0)
      expect(passAuthKeepAliveCalls()).toBe(0)

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)
      expect(fetch).toHaveBeenCalledWith(
        '/trada/passauth/api/auth/me',
        expect.objectContaining({ credentials: 'include' }),
      )

      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)

      unmount()
      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops PassAuth keepalive immediately after logout starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)

        if (url.endsWith('/api/bootstrap')) {
          return new Response(JSON.stringify(bootstrap), { status: 200 })
        }

        if (url.endsWith('/api/me')) {
          return new Response(JSON.stringify({ currentUser: bootstrap.currentUser }), { status: 200 })
        }

        if (url === '/trada/passauth/api/auth/me') {
          return new Response(JSON.stringify({ account: { username: bootstrap.currentUser.username } }), { status: 200 })
        }

        if (
          (url.endsWith('/api/auth/logout') || url === '/trada/passauth/api/auth/logout') &&
          init?.method === 'POST'
        ) {
          return new Promise<Response>(() => undefined)
        }

        return new Response('{}', { status: 200 })
      })

      render(<App />)
      expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
      await act(async () => undefined)

      const moduleKeepAliveCalls = () =>
        vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/api/me')).length
      const passAuthKeepAliveCalls = () =>
        vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === '/trada/passauth/api/auth/me').length

      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(0)
      expect(passAuthKeepAliveCalls()).toBe(0)

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)

      fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
      })

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('routes to PassAuth on logout', async () => {
    window.sessionStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-cached"', currentUserId: bootstrap.currentUser.id, payload: bootstrap }),
    )

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/trada/login?next=/trada/formdesk/')
    expect(window.sessionStorage.getItem('formdesk:bootstrap-cache')).toBeNull()
    expect(fetch).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/logout',
      expect.objectContaining({ credentials: 'include', method: 'POST' }),
    )
  })

  it('revokes PassAuth before finishing the FormDesk logout', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    const logoutEvents: string[] = []
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutEvents.push('passauth:start')
        await Promise.resolve()
        logoutEvents.push('passauth:complete')
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        logoutEvents.push('formdesk')
        return new Response(null, { status: 204 })
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(logoutEvents).toEqual(['passauth:start', 'passauth:complete', 'formdesk'])
  })

  it('awaits the shared unsaved-draft confirmation before logout', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    expect(window.confirm).not.toHaveBeenCalled()
    expect(
      vi.mocked(fetch).mock.calls.some(([input, init]) => (
        String(input).endsWith('/api/auth/logout') && init?.method === 'POST'
      )),
    ).toBe(false)

    await userEvent.click(within(dialog).getByRole('button', { name: '放弃并继续' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
  })

  it('keeps FormDesk visible when PassAuth logout fails and retries only unfinished phases', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    const logoutRequestOrder: string[] = []
    let formDeskLogoutAttempts = 0
    let passAuthLogoutAttempts = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        formDeskLogoutAttempts += 1
        logoutRequestOrder.push('formdesk')
        return new Response(null, { status: 204 })
      }

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        logoutRequestOrder.push('passauth')
        if (passAuthLogoutAttempts === 1) {
          return new Response(JSON.stringify({ message: 'PassAuth 退出服务暂不可用' }), { status: 503 })
        }
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 退出失败')
    expect(alert).toHaveTextContent('PassAuth 退出服务暂不可用')
    expect(alert).toHaveTextContent('FormDesk 工作区仍保留')
    expect(screen.getByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(formDeskLogoutAttempts).toBe(0)
    expect(logoutRequestOrder).toEqual(['passauth'])

    await userEvent.click(within(alert).getByRole('button', { name: '重试退出' }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(2)
    expect(formDeskLogoutAttempts).toBe(1)
    expect(logoutRequestOrder).toEqual(['passauth', 'passauth', 'formdesk'])
  })

  it('reconfirms unsaved draft changes made after a failed logout attempt', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let passAuthLogoutAttempts = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        if (passAuthLogoutAttempts === 1) {
          return new Response(JSON.stringify({ message: 'PassAuth 退出服务暂不可用' }), { status: 503 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    const warehouseInput = screen.getByLabelText('提货仓')
    await userEvent.type(warehouseInput, '青岛')
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
    await userEvent.click(within(
      await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' }),
    ).getByRole('button', { name: '放弃并继续' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 退出失败')
    await userEvent.type(warehouseInput, '港')
    await userEvent.click(within(alert).getByRole('button', { name: '重试退出' }))

    const retryDialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    expect(passAuthLogoutAttempts).toBe(1)
    await userEvent.click(within(retryDialog).getByRole('button', { name: '放弃并继续' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(2)
  })

  it('retries only FormDesk logout after PassAuth succeeds and the local phase fails', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    const logoutRequestOrder: string[] = []
    let resolveRetriedFormDeskLogout!: (response: Response) => void
    const pendingRetriedFormDeskLogout = new Promise<Response>((resolve) => {
      resolveRetriedFormDeskLogout = resolve
    })
    let formDeskLogoutAttempts = 0
    let passAuthLogoutAttempts = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        formDeskLogoutAttempts += 1
        logoutRequestOrder.push('formdesk')
        return formDeskLogoutAttempts === 1
          ? new Response(JSON.stringify({ message: 'FormDesk 退出服务暂不可用' }), { status: 503 })
          : pendingRetriedFormDeskLogout
      }

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        logoutRequestOrder.push('passauth')
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 已退出')
    expect(alert).toHaveTextContent('FormDesk 退出失败')
    expect(alert).toHaveTextContent('FormDesk 会话仍可能有效')
    expect(screen.getByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(formDeskLogoutAttempts).toBe(1)
    expect(passAuthLogoutAttempts).toBe(1)
    expect(logoutRequestOrder).toEqual(['passauth', 'formdesk'])

    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const retryLogout = within(alert).getByRole('button', { name: '重试退出' })
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    const desktopLogout = screen.getByRole('menuitem', { name: '退出登录' })
    const mobileLogout = within(screen.getByRole('navigation', { name: '手机导航' })).getByRole('button', { name: '退出登录' })

    fireEvent.click(retryLogout)
    await waitFor(() => expect(formDeskLogoutAttempts).toBe(2))

    expect(retryLogout).toBeDisabled()
    if (screen.getByRole('button', { name: '用户菜单' }).getAttribute('aria-expanded') === 'false') fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.getByRole('menuitem', { name: '退出登录' })).toBeDisabled()
    expect(mobileLogout).toBeDisabled()
    fireEvent.click(retryLogout)
    fireEvent.click(desktopLogout!)
    fireEvent.click(mobileLogout)
    expect(formDeskLogoutAttempts).toBe(2)
    expect(passAuthLogoutAttempts).toBe(1)

    resolveRetriedFormDeskLogout(new Response(null, { status: 204 }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(formDeskLogoutAttempts).toBe(2)
    expect(passAuthLogoutAttempts).toBe(1)
    expect(logoutRequestOrder).toEqual(['passauth', 'formdesk', 'formdesk'])
  })

  it('blocks desktop and mobile logout re-entry while a logout phase is running', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let resolvePassAuthLogout!: (response: Response) => void
    const pendingPassAuthLogout = new Promise<Response>((resolve) => {
      resolvePassAuthLogout = resolve
    })
    let passAuthLogoutAttempts = 0
    let formDeskLogoutAttempts = 0

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        return pendingPassAuthLogout
      }

      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        formDeskLogoutAttempts += 1
        return new Response(null, { status: 204 })
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    const desktopLogout = screen.getByRole('menuitem', { name: '退出登录' })
    const mobileLogout = within(screen.getByRole('navigation', { name: '手机导航' })).getByRole('button', { name: '退出登录' })
    expect(desktopLogout).not.toBeNull()

    fireEvent.click(desktopLogout!)
    await waitFor(() => expect(passAuthLogoutAttempts).toBe(1))

    if (screen.getByRole('button', { name: '用户菜单' }).getAttribute('aria-expanded') === 'false') fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.getByRole('menuitem', { name: '退出登录' })).toBeDisabled()
    expect(mobileLogout).toBeDisabled()
    fireEvent.click(desktopLogout!)
    fireEvent.click(mobileLogout)
    expect(passAuthLogoutAttempts).toBe(1)
    expect(formDeskLogoutAttempts).toBe(0)

    resolvePassAuthLogout(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(1)
    expect(formDeskLogoutAttempts).toBe(1)
  })

  it('shows a floating PassAuth debug notice and exits back to the default account', async () => {
    const permissionDebugBootstrap = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        id: 'user-operator',
        username: 'operator',
        name: '运营账号',
      },
      permissionDebug: {
        actor: {
          accountId: 'auth-user-admin',
          username: 'admin',
          displayName: '管理员',
        },
        target: {
          accountId: 'auth-user-operator',
          username: 'operator',
          displayName: '运营账号',
        },
        moduleKey: 'formdesk' as const,
        expiresAt: '2026-05-22T08:30:00.000Z',
      },
    } as BootstrapPayload
    let bootstrapRequests = 0
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        bootstrapRequests += 1
        return new Response(JSON.stringify(bootstrapRequests === 1 ? permissionDebugBootstrap : bootstrap), {
          status: 200,
        })
      }

      if (url.endsWith('/api/auth/permission-debug') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)

    expect(await screen.findByText(/正在模拟：运营账号/i)).toBeInTheDocument()
    expect(screen.getByText(/默认账号：管理员/i)).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')

    await userEvent.click(screen.getByRole('button', { name: /退出模拟并回到默认账号/i }))

    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    expect(window.confirm).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/permission-debug'),
      expect.objectContaining({ method: 'DELETE' }),
    )

    await userEvent.click(within(dialog).getByRole('button', { name: '放弃并继续' }))

    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/auth/permission-debug'), expect.objectContaining({
      method: 'DELETE',
    }))
    await waitFor(() => expect(screen.queryByText(/正在模拟：运营账号/i)).not.toBeInTheDocument())
    expect((await screen.findAllByText(/陈经理/i)).length).toBeGreaterThan(0)
  })

  it('routes unauthenticated users to PassAuth without local login', async () => {
    const urls: string[] = []
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ message: '请先登录' }), { status: 401 })
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)

    window.sessionStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-cached"', currentUserId: bootstrap.currentUser.id, payload: bootstrap }),
    )

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/trada/login?next=/trada/formdesk/')
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
    expect(urls.some((url) => url.endsWith('/api/auth/login'))).toBe(false)
    expect(urls.some((url) => url.endsWith('/trada/stoka/api/auth/login'))).toBe(false)
  })

  it('shows a safe access-denied message instead of redirecting when PassAuth denies FormDesk access', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(JSON.stringify({ message: 'FormDesk module access denied' }), { status: 403 })
    ))

    render(<App />)

    expect(await screen.findByRole('heading', { name: '暂无 FormDesk 访问权限' })).toBeInTheDocument()
    expect(screen.queryByText('FormDesk module access denied')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '使用 PassAuth 登录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
  })

  it('opens the usable draft workbench after bootstrap', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(screen.getAllByText('制单').length).toBeGreaterThan(0)
    const exportButton = screen.getByRole('button', { name: '制单导出' })
    expect(screen.getByRole('group', { name: '制单工具' })).toContainElement(exportButton)
    expect(container.querySelector('.draft-floating-export')).toBeNull()
    expect(container.querySelector('.workspace-header__actions')).toBeNull()
    expect(screen.getByLabelText('原文识别')).toBeInTheDocument()
    expect(screen.getByText('提货委托书（汽车自提）')).toBeInTheDocument()
    expect(screen.getByText('公司公章及合同章有效，个人客户须签字并按手印。')).toBeInTheDocument()
    expect(screen.queryByText(/血印鉴/)).not.toBeInTheDocument()
  })

  it('keeps the effective FormDesk role primary and renders a PassAuth label as a remark', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(
        JSON.stringify({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            roleLabel: '制单审核',
          },
        }),
        { status: 200 },
      )
    ))

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    expect(within(footer as HTMLElement).getByText('管理员 · 备注：制单审核')).toBeInTheDocument()
  })

  it('gives the FormDesk platform-administrator marker precedence over the local role', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(
        JSON.stringify({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            role: 'user',
            roleLabel: '制单审核',
            modulePermissions: {
              mode: 'role-defaults-plus-overrides',
              role: 'admin',
              locked: true,
              defaultPermissionKeys: [],
              overrides: { allow: [], deny: [] },
              effectivePermissionKeys: [],
            },
          },
        }),
        { status: 200 },
      )
    ))

    const { container } = render(<App />)
    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(within(footer as HTMLElement).getByText('管理员 · 备注：制单审核')).toBeInTheDocument()
  })

  it.each(['admin', ' ADMIN ', '管理员', '平台管理员', '  '])('suppresses redundant sidebar role remark %j', async (remark) => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(
        JSON.stringify({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            role: 'user',
            roleLabel: remark,
            modulePermissions: {
              mode: 'role-defaults-plus-overrides',
              role: 'admin',
              locked: true,
              defaultPermissionKeys: [],
              overrides: { allow: [], deny: [] },
              effectivePermissionKeys: [],
            },
          },
        }),
        { status: 200 },
      )
    ))

    const { container } = render(<App />)
    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toHaveTextContent('备注：')
    expect(within(footer as HTMLElement).getByText('管理员')).toBeInTheDocument()
  })

  it('shows draft completion status and jumps to the first missing field', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '制单检查' }))
    const completion = await screen.findByRole('dialog', { name: '制单完成度' })
    expect(completion).not.toHaveTextContent(/待补全/)
    expect(within(screen.getByRole('group', { name: '制单工具' })).getByRole('status', { name: /缺少 \d+ 项必填信息/ })).toHaveTextContent(/^\d+$/)

    await userEvent.click(screen.getByRole('button', { name: '定位第一个缺失字段' }))

    expect(screen.getByLabelText('合同编号')).toHaveFocus()
  })

  it('highlights and focuses missing receiving contact fields consistently', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    for (const [label, value] of [['提货仓', '验收提货仓'], ['收货仓', '验收收货仓'], ['收货人', '验收收货人']]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
    fireEvent.change(screen.getByPlaceholderText('车号'), { target: { value: '苏A12345' } })
    fireEvent.change(screen.getByPlaceholderText('司机'), { target: { value: '验收司机' } })

    await userEvent.click(screen.getByRole('button', { name: '制单检查' }))
    for (const [label, value] of [['收货电话', '13800000000'], ['收货地址', '验收地址']]) {
      const input = screen.getByLabelText(label)
      expect(input.closest('.field')).toHaveClass('field--optional')
      expect(input.closest('.field')).not.toHaveClass('field--missing')
      expect(screen.getByRole('button', { name: `${label}：/` })).toHaveClass('paper-field-button--optional')
      await userEvent.click(screen.getByRole('button', { name: '定位第一个缺失字段' }))
      expect(input).toHaveFocus()
      fireEvent.change(input, { target: { value } })
      expect(input.closest('.field')).not.toHaveClass('field--optional')
      expect(screen.getByRole('button', { name: `${label}：${value}` })).not.toHaveClass('paper-field-button--optional')
    }
  })

  it('does not expose local credentials when authentication is required', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(JSON.stringify({ message: '请先登录' }), { status: 401 })
    ))

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.queryByLabelText('用户名')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('密码')).not.toBeInTheDocument()
  })

  it('opens the module named by the URL hash after bootstrap', async () => {
    window.history.replaceState(null, '', '/#customers')

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '制单台' })).not.toBeInTheDocument()
  })

  it('stores the current module in the URL hash when navigating', async () => {
    render(<App />)

    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '产品' }))

    expect(screen.getByRole('heading', { name: '产品' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#products')
  })

  it('uses the shared notification provider through a FormDesk-owned event adapter', () => {
    expect(appEntrySource).toContain("import { ToastProvider } from '@trada/ui/toast'")
    expect(appEntrySource).toContain("import '@trada/ui/toast.css'")
    expect(appEntrySource).toContain('<ToastProvider eventName={FORMDESK_TOAST_EVENT}>')
    expect(toastEventsSource).toContain("FORMDESK_TOAST_EVENT = 'formdesk:toast'")
    expect(toastEventsSource).toContain('createToastDispatcher(FORMDESK_TOAST_EVENT)')
    expect(appSource).toContain('dispatchFormDeskToast(text, tone)')
    expect(appSource).not.toContain('setToast(')
    expect(appStyles).not.toContain('.toast {')
  })

  it('uses shared async confirmation for internal navigation and reserves native confirmation for beforeunload', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnloadEvent)
    expect(beforeUnloadEvent.defaultPrevented).toBe(true)
    expect(window.confirm).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: '客户' }))

    const firstDialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    expect(window.confirm).not.toHaveBeenCalled()
    await userEvent.click(within(firstDialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('heading', { name: '制单台' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '客户' }))
    const secondDialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    await userEvent.click(within(secondDialog).getByRole('button', { name: '放弃并继续' }))

    expect(await screen.findByRole('heading', { name: '客户' })).toBeInTheDocument()
    expect(window.confirm).not.toHaveBeenCalled()
  })

  it('uses the compact layout with collapsible sidebar and bottom preview', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(screen.queryByText('新单工具')).not.toBeInTheDocument()
    expect(screen.queryByText('制单工具 1.0')).not.toBeInTheDocument()
    expect(screen.queryByText('固定 4 行')).not.toBeInTheDocument()
    expect(appStyles).toContain('--sidebar-width: 184px;')
    expect(appStyles).toContain('--sidebar-collapsed-width: 72px;')
    expect(sharedShellStyles).toContain('grid-template-columns: var(--sidebar-width) minmax(0, 1fr);')
    expect(container.querySelector('.draft-info-panel .draft-document-grid .form-grid')).toHaveClass('form-grid--compact')
    expect(container.querySelector('.arrival-date-fields .date-input__field')).toHaveAttribute('aria-label', '到货日期')
    expect(container.querySelector('.draft-top')).toContainElement(
      screen.getByRole('heading', { name: '自动识别' }),
    )
    expect(screen.queryByRole('heading', { name: '原文识别' })).not.toBeInTheDocument()
    expect(container.querySelector('.draft-top')).toContainElement(
      screen.getByRole('heading', { name: '提货单信息' }),
    )
    expect(container.querySelector('.draft-top__right')).toContainElement(
      screen.getByRole('heading', { name: '送货单信息' }),
    )
    expect(screen.getByRole('heading', { name: '提货单信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '送货单信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '产品和运输信息' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '基本信息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '收货信息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '运输信息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '其他信息' })).not.toBeInTheDocument()
    expect(appStyles).toContain('.document-info-group + .document-info-group')
    expect(appStyles).toContain('border-top: 1px solid var(--color-divider);')
    expect(appStyles).toContain('.document-info-group h3::before')
    expect(appStyles).not.toContain('.document-info-group h3::after')
    expect(appStyles).not.toContain('background: rgba(238, 246, 251, 0.54);')
    expect(appStyles).not.toContain('data-theme')
    expect(container.querySelector('.draft-preview')).toContainElement(
      container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement,
    )
    expect(screen.queryByRole('button', { name: '新增抬头' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增产品' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('上游公司')).toHaveTextContent('星双耀')
    expect(screen.getByLabelText('合同编号')).toBeInTheDocument()
    expect(screen.getByLabelText('合同编号').closest('.field')).toHaveClass('field--missing')
    expect(screen.queryByLabelText('上游采购合同编号')).not.toBeInTheDocument()
    expect(screen.getByLabelText('下游销售合同编号')).toBeInTheDocument()
    expect(screen.getByLabelText('发货日期')).toBeInTheDocument()
    expect(screen.getByLabelText('提货仓')).toHaveValue('')
    expect(screen.getByLabelText('收货仓')).toHaveValue('')
    expect(screen.getByLabelText('客户收货时间').closest('.field')).toHaveClass('field--optional')
    expect(screen.getByLabelText('客户收货时间').closest('.field')).not.toHaveClass('field--missing')
    expect(screen.getByPlaceholderText('备注')).toHaveValue('')
    expect(screen.getByLabelText('负责人签字')).toHaveValue('陈经理')
    expect(screen.getByLabelText('联系电话')).toHaveValue('13800000000')
    expect(appStyles).toContain('.draft-raw-panel .panel-heading')
    expect(appStyles).toContain('grid-template-columns: minmax(260px, 0.36fr) minmax(500px, 1fr);')
    expect(appStyles).toContain('grid-template-columns: minmax(0, 1fr) auto;')
    expect(appStyles).toContain('justify-self: start;')
    expect(appStyles).toContain('.recognition-action-stack')
    expect(appStyles).toContain('.recognition-action-stack--multiline')
    expect(appStyles).toContain('.recognition-cargo-input__copy')
    expect(appStyles).toContain('grid-template-columns: repeat(2, minmax(118px, 1fr));')
    expect(appStyles).toMatch(/\.recognition-action-stack\s*\{[^}]*grid-template-rows:\s*minmax\(var\(--trada-control-height\), auto\);/)
    expect(appStyles).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(appStyles).not.toContain('grid-template-columns: repeat(2, minmax(76px, 1fr));')
    expect(appStyles).toContain('container: draft-workspace / inline-size;')
    expect(appStyles).toContain('@container draft-workspace (max-width: 780px)')
    expect(appStyles).toContain('@container draft-raw-panel (max-width: 640px)')
    expect(appStyles).not.toContain('@container draft-workspace (max-width: 1320px)')
    expect(appStyles).not.toContain('.draft-floating-export')
    expect(appStyles).not.toContain('.draft-floating-signing-trigger')

    const collapseButton = screen.getByRole('button', { name: '折叠菜单' })
    expect(collapseButton).toHaveClass('sidebar-collapse-button')
    expect(collapseButton.querySelector('svg')).toHaveClass('lucide-chevron-left')
    // FormDesk's shell (incl. the collapse control) comes from the shared @trada/ui AppShell;
    // the runtime assertions above prove the collapse button still renders correctly.
    expect(appSource).toContain('<AppShell')
    expect(appSource).not.toContain('PanelLeftClose')
    expect(appSource).not.toContain('PanelLeftOpen')
    expect(sharedShellStyles).toContain('.sidebar-collapse-button')
    expect(sharedShellStyles).toContain('width: 34px;')
    expect(sharedShellStyles).toContain('height: 34px;')

    await userEvent.click(collapseButton)

    expect(container.querySelector('.app-shell--sidebar-collapsed')).toBeInTheDocument()
    const expandButton = screen.getByRole('button', { name: '展开菜单' })
    expect(expandButton).toHaveClass('sidebar-collapse-button')
    expect(expandButton.querySelector('svg')).toHaveClass('lucide-chevron-right')
    expect(appStyles).toContain('.app-shell--sidebar-collapsed .sidebar-top')
    expect(appStyles).toContain('grid-template-columns: 1fr;')
    expect(appStyles).toContain('justify-items: center;')
  })

  it('pins recognition card content to the start of a stretched draft column', () => {
    expect(appStyles).toContain('.draft-raw-panel {\n  container: draft-raw-panel / inline-size;\n  display: grid;\n  grid-template-rows: auto minmax(0, 1fr);\n  min-height: 0;\n}')
    expect(appStyles).toContain('.multi-recognition-list {\n  min-width: 0;\n  min-height: 0;\n  display: grid;\n  gap: 8px;\n  align-content: start;\n  overflow: auto;\n}')
    expect(appStyles).toContain('.multi-recognition-list:has(> :only-child) {\n  grid-template-rows: minmax(0, 1fr);\n}')
    expect(appStyles).toContain('align-content: start;')
    expect(appStyles).toContain('.multi-recognition-list:has(> :only-child) .multi-recognition-card {\n  min-height: 0;\n  height: 100%;\n  grid-template-rows: auto minmax(0, 1fr);\n  align-content: stretch;\n}')
    expect(appStyles).toContain('.multi-recognition-card__header {\n  min-width: 0;\n  align-self: start;')
    expect(appStyles).toContain('grid-auto-rows: minmax(min-content, 1fr);')
    expect(appStyles).toContain('.multi-recognition-list:has(> :only-child) .recognition-cargo-input {\n  min-height: 0;\n  grid-template-rows: auto minmax(0, 1fr);\n}')
  })

  it('uses compact automatic recognition controls with a visible recognize icon', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByRole('heading', { name: '自动识别' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '复制模板' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '复制当前模板' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '复制模板' }).parentElement).toHaveClass('recognition-action-stack')

    const recognizeButton = screen.getByRole('button', { name: '识别填入' })
    expect(recognizeButton.parentElement).toHaveClass('recognition-action-stack')
    expect(recognizeButton.firstElementChild?.tagName.toLowerCase()).toBe('svg')
  })

  it('keeps the draft workspace split until the narrow content breakpoint', () => {
    expect(appStyles).toContain('grid-template-columns: minmax(260px, 0.36fr) minmax(500px, 1fr);')
    expect(appStyles).toContain('@container draft-workspace (max-width: 780px)')
    expect(appStyles).not.toContain('@container draft-workspace (max-width: 1320px)')
    expect(appStyles).toContain('@container draft-raw-panel (max-width: 640px)')
    expect(appStyles).toContain('container: draft-lines-panel / inline-size;')
    expect(appStyles).toContain('@container draft-lines-panel (max-width: 640px)')
    expect(appStyles).toContain('grid-template-columns: minmax(0, 1fr) auto;')
    expect(appStyles).toContain('justify-self: start;')
    expect(appStyles).toContain('grid-template-columns: repeat(2, minmax(118px, 1fr));')
    expect(appStyles).toMatch(/@container draft-raw-panel \(max-width: 640px\)[\s\S]*?\.recognition-action-stack\s*\{[^}]*grid-template-rows:\s*minmax\(var\(--trada-control-height\), auto\);/)
  })

  it('keeps nested work areas and narrow-screen tables in their original row structure', () => {
    expect(appStyles).not.toContain('signing-preset-card')
    expect(appStyles).toContain('.signing-preset-item')
    expect(appStyles).toContain('border-bottom: 1px solid var(--color-border-subtle);')
    expect(appStyles).not.toMatch(/\.data-table,\s*\.data-table thead,\s*\.data-table tbody,[\s\S]*?display:\s*block/)
    expect(workspaceSource).toContain('className="table-viewport settings-table-viewport"')
    expect(appStyles).toContain('background: transparent;')
  })

  it('offers a mobile menu with every navigation destination', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(mobileNavigation).getByRole('button', { name: '客户' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '签章' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '账号' })).toBeInTheDocument()

    await userEvent.click(within(mobileNavigation).getByRole('button', { name: '客户' }))

    expect(screen.getByRole('heading', { name: '客户' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
  })

  it('defines mobile-safe layout rules for headers, tables and signing settings', () => {
    expect(sharedShellStyles).toContain('grid-auto-rows: max-content;')
    expect(sharedShellStyles).toContain('align-content: start;')
    expect(sharedShellStyles).toContain('max-height: calc(100dvh - 82px);')
    expect(appStyles).not.toMatch(/\.mobile-header\s*\{[^}]*z-index:/s)
    expect(appStyles).not.toMatch(/\.modal-backdrop\s*\{[^}]*z-index:/s)
    expect(appStyles).toContain('.settings-form-panel--signing')
    expect(appStyles).toContain('max-height: none;')
    expect(appStyles).toContain('.data-table__actions .table-action')
    expect(appStyles).toContain('.signing-preset-item__actions .table-action')
    expect(appStyles).toContain('grid-template-columns: repeat(3, minmax(0, 1fr));')
  })

  it('keeps mobile form controls at iOS-safe text size to prevent focus zoom', () => {
    expect(sharedInputStyles).toMatch(/@media \(max-width: 1023px\) \{[\s\S]*\.field input,[\s\S]*\.field textarea,[\s\S]*\.trada-search-field__input,[\s\S]*\.date-input__field\s*\{[\s\S]*font-size: 16px;/)
    expect(appStyles).toMatch(/\.line-item input,[\s\S]*\.line-item textarea,[\s\S]*\.raw-input,[\s\S]*\.paper-field-input,[\s\S]*\.paper-field-select\s*\{[\s\S]*font-size: 16px;/)
    expect(appStyles).not.toMatch(/\.field input,[\s\S]*\.choice-select-trigger\s*\{[\s\S]*font-size: 16px;/)
  })

  it('prefills account-specific service company and customer while allowing manual edits', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              ...bootstrap.currentUser,
              id: 'user-lizizhao',
              username: 'lizizhao',
              role: 'user',
              name: '李子钊',
              customerIds: ['customer-zhengxin', 'customer-tastient'],
            },
            masterData: {
              ...bootstrap.masterData,
              customers: [
                ...bootstrap.masterData.customers,
                {
                  id: 'customer-zhengxin',
                  name: '正新集团',
                  shortName: '正新',
                  pickupServiceCompanyId: 'service-nanjing-hengwei',
                  deliveryServiceCompanyId: 'service-hengwei-shichuang',
                },
              ],
              serviceCompanies: [
                ...bootstrap.masterData.serviceCompanies,
                {
                  id: 'service-nanjing-hengwei',
                  name: '南京恒伟供应链管理有限公司',
                  shortName: '南京恒伟',
                },
                {
                  id: 'service-hengwei-shichuang',
                  name: '恒伟实创（上海）食品科技有限公司',
                  shortName: '恒伟实创',
                },
              ],
            },
            documentDefaults: {
              operatorName: '李子钊',
              operatorPhone: '',
            },
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByRole('combobox', { name: '提货抬头' })).toHaveTextContent('南京恒伟')
    expect(screen.getByRole('combobox', { name: '送货抬头' })).toHaveTextContent('恒伟实创')
    expect(screen.getByRole('combobox', { name: '客户' })).toHaveTextContent('正新（正新集团）')

    selectChoice(screen.getByRole('combobox', { name: '提货抬头' }), 'service-giverny')
    selectChoice(screen.getByRole('combobox', { name: '送货抬头' }), 'service-giverny')
    selectChoice(screen.getByRole('combobox', { name: '客户' }), 'customer-tastient')

    expect(screen.getByRole('combobox', { name: '提货抬头' })).toHaveTextContent('吉维尼')
    expect(screen.getByRole('combobox', { name: '送货抬头' })).toHaveTextContent('吉维尼')
    expect(screen.getByRole('combobox', { name: '客户' })).toHaveTextContent('塔斯汀（塔斯汀餐饮管理有限公司）')
  })

  it('renders the original formal document preview with editable paper hints', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(container.querySelector('.paper-sheet.pickup-sheet')).toBeInTheDocument()
    expect(container.querySelector('.paper-sheet.delivery-sheet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提货单第1行产品：点击选择' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提货单第2行车牌号：点击填写' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提货单第5行车牌号：点击填写' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '送货单第2行备注：点击填写' })).toBeInTheDocument()
    const lineEditor = container.querySelector('.draft-lines-panel') as HTMLElement
    const lineEditorScope = within(lineEditor)
    expect(lineEditorScope.getByRole('heading', { name: '产品和运输信息' })).toBeInTheDocument()
    expect(lineEditorScope.getByLabelText('产品')).toBeInTheDocument()
    const lineItems = lineEditor.querySelectorAll('.line-item')
    expect(lineItems).toHaveLength(1)
    expect(lineItems[0]).toHaveClass('line-item--expanded')
    expect(lineEditorScope.getByRole('button', { name: '收起第1车明细' })).toHaveAttribute('aria-expanded', 'true')
    expect(lineEditorScope.getAllByPlaceholderText('车号')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('司机')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('提货吨数')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('送货吨数')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('提货件数')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('送货件数')).toHaveLength(1)
    expect(within(lineItems[0] as HTMLElement).getByRole('group', { name: '第1车货物' })).toBeInTheDocument()
    expect(within(lineItems[0] as HTMLElement).queryByRole('button', { name: '选择第1车产品' })).not.toBeInTheDocument()
    const deliveryDetailHeader = container.querySelector('.delivery-sheet__detail thead')?.textContent ?? ''
    expect(container.querySelectorAll('.delivery-sheet__detail tbody tr:not(.delivery-sheet__total-row)')).toHaveLength(5)
    expect(deliveryDetailHeader).toContain('送货吨数')
    expect(deliveryDetailHeader).toContain('送货件数')
    expect(deliveryDetailHeader).toContain('批次')
    expect(deliveryDetailHeader).not.toContain('铅封号')
    expect(deliveryDetailHeader).not.toContain('司机')
    expect(deliveryDetailHeader).not.toContain('车型')
    expect(deliveryDetailHeader).not.toContain('车号')
    expect(deliveryDetailHeader).not.toContain('司机电话')
    expect(deliveryDetailHeader).toContain('备注')
    expect(deliveryDetailHeader).not.toContain('身份证')
    const pickupDetailHeader = container.querySelector('.pickup-sheet__table thead')?.textContent ?? ''
    expect(pickupDetailHeader).toContain('批次')
    expect(screen.getByRole('button', { name: '提货单第1行批次：点击填写' })).toBeInTheDocument()
    expect(screen.getByText('发运信息')).toBeInTheDocument()
    expect(container.querySelector('.delivery-sheet__meta--transport')).not.toBeInTheDocument()
    expect(container.querySelector('.delivery-sheet')).not.toHaveTextContent('司机身份证')
  })

  it('edits a recognized delivery quantity directly inside the document preview', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.type(screen.getByLabelText('原文识别'), '装运数量：1875件')
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    const preview = within(screen.getByRole('region', { name: '单据预览' }))
    await userEvent.click(preview.getByRole('button', { name: '送货单第1行送货件数：1875' }))

    const previewQuantity = preview.getByRole('textbox', { name: '快速填写-送货单第1行送货件数' })
    await userEvent.clear(previewQuantity)
    await userEvent.type(previewQuantity, '1666')
    await userEvent.tab()

    expect(within(container.querySelector('.draft-lines-panel') as HTMLElement).getByPlaceholderText('送货件数')).toHaveValue('1666')
    expect(preview.getByRole('button', { name: '送货单第1行送货件数：1666' })).toBeInTheDocument()
  })

  it('edits a delivery remark directly inside the document preview', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const preview = within(screen.getByRole('region', { name: '单据预览' }))
    await userEvent.click(preview.getByRole('button', { name: '送货单第1行备注：点击填写' }))

    const previewRemark = preview.getByRole('textbox', { name: '快速填写-送货单第1行备注' })
    await userEvent.type(previewRemark, '随货 COA 本车实装194件，需要换纸箱2个')
    await userEvent.tab()

    const remarkButton = preview.getByRole('button', { name: '送货单第1行备注：随货 COA 本车实装194件，需要换纸箱2个' })
    expect(remarkButton.closest('td')).toHaveClass('paper-cell--wrap')
    expect(container.querySelector('.pickup-sheet')).not.toHaveTextContent('随货 COA 本车实装194件，需要换纸箱2个')
  })

  it('edits a recognized delivery quantity inside the enlarged document preview', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const lineEditor = within(container.querySelector('.draft-lines-panel') as HTMLElement)
    await userEvent.type(lineEditor.getByPlaceholderText('送货件数'), '1875')
    await userEvent.click(screen.getByRole('button', { name: '放大送货单预览' }))

    const dialog = within(screen.getByRole('dialog', { name: '送货单放大审阅' }))
    await userEvent.click(dialog.getByRole('button', { name: '送货单第1行送货件数：1875' }))
    const previewQuantity = dialog.getByRole('textbox', { name: '快速填写-送货单第1行送货件数' })
    await userEvent.clear(previewQuantity)
    await userEvent.type(previewQuantity, '1666')
    await userEvent.tab()

    expect(lineEditor.getByPlaceholderText('送货件数')).toHaveValue('1666')
    expect(dialog.getByRole('button', { name: '送货单第1行送货件数：1666' })).toBeInTheDocument()
  })

  it('lets manual delivery detail quantities diverge from pickup detail quantities', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const lineEditor = container.querySelector('.draft-lines-panel') as HTMLElement
    const lineEditorScope = within(lineEditor)

    selectChoice(lineEditorScope.getByLabelText('产品'), 'product-butter')
    await userEvent.clear(lineEditorScope.getAllByPlaceholderText('提货件数')[0])
    await userEvent.type(lineEditorScope.getAllByPlaceholderText('提货件数')[0], '1875')
    await userEvent.clear(lineEditorScope.getAllByPlaceholderText('送货件数')[0])
    await userEvent.type(lineEditorScope.getAllByPlaceholderText('送货件数')[0], '1800')
    await userEvent.clear(lineEditorScope.getAllByPlaceholderText('送货吨数')[0])
    await userEvent.type(lineEditorScope.getAllByPlaceholderText('送货吨数')[0], '28.8吨')

    expect(lineEditorScope.getAllByPlaceholderText('提货吨数')[0]).toHaveValue('30吨')
    expect(container.querySelector('.pickup-sheet')).toHaveTextContent('30吨')
    expect(container.querySelector('.pickup-sheet')).toHaveTextContent('1875 箱')
    expect(container.querySelector('.delivery-sheet__detail')).toHaveTextContent('28.8吨')
    expect(container.querySelector('.delivery-sheet__detail')).toHaveTextContent('1800')
    expect(container.querySelector('.delivery-sheet__detail')).not.toHaveTextContent('1875')
  })

  it('opens the original enlarged paper review mode from the preview sheet', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement)

    expect(screen.getByRole('dialog', { name: '提货单放大审阅' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '关闭放大预览' })).toBeInTheDocument()
  })

  it('opens enlarged review from a dedicated keyboard button without making the sheet a composite button', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <DocumentPreview
        draft={createPreviewFixture().resolved}
        editableField={null}
        fieldOptions={{}}
        fieldValues={{} as PreviewFieldValues}
        zoom="fit"
        onActivateField={() => undefined}
        onChangeField={() => undefined}
      />,
    )
    const pickupSheet = container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement

    expect(pickupSheet).not.toHaveAttribute('tabindex')
    expect(pickupSheet).not.toHaveAttribute('role', 'button')
    const pickupOpenButton = screen.getByRole('button', { name: '放大提货单预览' })
    expect(screen.getByRole('button', { name: '放大送货单预览' })).toBeInTheDocument()

    pickupOpenButton.focus()
    await user.keyboard('{Enter}')

    expect(screen.getByRole('dialog', { name: '提货单放大审阅' })).toBeInTheDocument()
  })

  it('keeps enlarged preview focus inside the modal and restores the previous control on Escape', async () => {
    const user = userEvent.setup()
    render(
      <DocumentPreview
        draft={createPreviewFixture().resolved}
        editableField={null}
        fieldOptions={{}}
        fieldValues={{} as PreviewFieldValues}
        zoom="fit"
        onActivateField={() => undefined}
        onChangeField={() => undefined}
      />,
    )
    const opener = screen.getByRole('button', { name: '放大提货单预览' })

    await user.click(opener)

    const dialog = screen.getByRole('dialog', { name: '提货单放大审阅' })
    const closeButton = within(dialog).getByRole('button', { name: '关闭放大预览' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    await waitFor(() => expect(closeButton).toHaveFocus())

    await user.tab({ shift: true })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '提货单放大审阅' })).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })

  it('gives each multi-delivery preview button and dialog a unique destination context', async () => {
    const user = userEvent.setup()
    const resolved = createPreviewFixture().resolved
    const firstDelivery = {
      ...resolved.deliveryDocument,
      destinationName: '徐州',
      receiverWarehouseName: '徐州仓',
    }
    const secondDelivery = {
      ...resolved.deliveryDocument,
      destinationName: '苏州',
      receiverWarehouseName: '苏州仓',
    }

    render(
      <DocumentPreview
        draft={{
          ...resolved,
          deliveryDocument: firstDelivery,
          deliveryDocuments: [firstDelivery, secondDelivery],
        }}
        editableField={null}
        fieldOptions={{}}
        fieldValues={{} as PreviewFieldValues}
        zoom="fit"
        onActivateField={() => undefined}
        onChangeField={() => undefined}
      />,
    )

    const firstOpener = screen.getByRole('button', { name: '放大送货单预览：第1份 · 徐州仓' })
    const secondOpener = screen.getByRole('button', { name: '放大送货单预览：第2份 · 苏州仓' })
    expect(firstOpener).toBeInTheDocument()

    secondOpener.focus()
    await user.keyboard('{Enter}')

    expect(screen.getByRole('dialog', { name: '送货单放大审阅：第2份 · 苏州仓' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(secondOpener).toHaveFocus()
  })

  it('opens shared-field editors on the selected delivery preview from the second through fifth sheet', async () => {
    const user = userEvent.setup()
    const resolved = createPreviewFixture().resolved
    const deliveryDocuments = Array.from({ length: 5 }, (_, index) => ({
      ...resolved.deliveryDocument,
      destinationName: `目的地${index + 1}`,
      receiverWarehouseName: `送达仓${index + 1}`,
      lineItems: resolved.deliveryDocument.lineItems.map((lineItem, lineIndex) => (
        lineIndex === 0 ? { ...lineItem, sourceLineIndex: index } : lineItem
      )),
    }))

    function MultiDeliveryPreviewHarness() {
      const [editableField, setEditableField] = useState<string | null>(null)

      return (
        <DocumentPreview
          draft={{
            ...resolved,
            deliveryDocument: deliveryDocuments[0],
            deliveryDocuments,
          }}
          editableField={editableField}
          fieldOptions={{
            customerId: [{ value: 'customer-tastient', label: '塔斯汀餐饮管理有限公司' }],
          }}
          fieldValues={{
            customerId: 'customer-tastient',
            downstreamContractNumber: '',
            shippingDate: resolved.deliveryDocument.shippingDate,
            arrivalDate: resolved.deliveryDocument.arrivalDate,
            originName: resolved.deliveryDocument.originName,
          } as PreviewFieldValues}
          zoom="fit"
          onActivateField={setEditableField}
          onChangeField={() => undefined}
        />
      )
    }

    const { container } = render(<MultiDeliveryPreviewHarness />)
    const deliverySheets = Array.from(container.querySelectorAll('.paper-sheet.delivery-sheet'))
    const cases = [
      { sheetIndex: 1, button: /客户：/, editor: '快速选择-客户' },
      { sheetIndex: 1, button: /下游销售合同编号：/, editor: '快速填写-下游销售合同编号' },
      { sheetIndex: 1, button: /发货日期：/, editor: '快速填写-发货日期' },
      { sheetIndex: 1, button: /到货日期：/, editor: '快速填写-到货日期' },
      { sheetIndex: 1, button: /发货仓：/, editor: '快速填写-发货仓' },
      { sheetIndex: 2, button: /发货日期：/, editor: '快速填写-发货日期' },
      { sheetIndex: 3, button: /到货日期：/, editor: '快速填写-到货日期' },
      { sheetIndex: 4, button: /发货仓：/, editor: '快速填写-发货仓' },
    ]

    for (const current of cases) {
      await user.click(within(deliverySheets[current.sheetIndex] as HTMLElement).getByRole('button', {
        name: current.button,
      }))

      const selectedEditor = within(deliverySheets[current.sheetIndex] as HTMLElement).getByLabelText(current.editor)
      expect(selectedEditor).toBeInTheDocument()
      for (const [sheetIndex, sheet] of deliverySheets.entries()) {
        if (sheetIndex !== current.sheetIndex) {
          expect(within(sheet as HTMLElement).queryByLabelText(current.editor)).not.toBeInTheDocument()
        }
      }

      if (current.editor === '快速选择-客户') {
        await user.click(selectedEditor)
        await screen.findByRole('option', { name: '塔斯汀餐饮管理有限公司' })
        await user.tab()
        await waitFor(() => {
          expect(within(deliverySheets[current.sheetIndex] as HTMLElement).queryByLabelText(current.editor)).not.toBeInTheDocument()
        })
        continue
      }

      fireEvent.blur(selectedEditor)
      await waitFor(() => {
        expect(within(deliverySheets[current.sheetIndex] as HTMLElement).queryByLabelText(current.editor)).not.toBeInTheDocument()
      })
    }
  })

  it('keeps invalid and partial preview date drafts local without changing linked dates', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const delivery = within(container.querySelector('.paper-sheet.delivery-sheet') as HTMLElement)
    const originalShippingLabel = delivery.getByRole('button', { name: /^发货日期：/ }).getAttribute('aria-label') as string
    const originalArrivalLabel = delivery.getByRole('button', { name: /^到货日期：/ }).getAttribute('aria-label') as string

    for (const invalidDraft of ['2026-02-31', '2026-']) {
      await userEvent.click(delivery.getByRole('button', { name: originalShippingLabel }))
      const editor = delivery.getByLabelText('快速填写-发货日期')
      fireEvent.change(editor, { target: { value: invalidDraft } })
      expect(editor).toHaveValue(invalidDraft)
      fireEvent.blur(editor)

      await waitFor(() => {
        expect(delivery.queryByLabelText('快速填写-发货日期')).not.toBeInTheDocument()
      })
      expect(delivery.getByRole('button', { name: originalShippingLabel })).toBeInTheDocument()
      expect(delivery.getByRole('button', { name: originalArrivalLabel })).toBeInTheDocument()
    }
  })

  it('layers enlarged previews on the shared modal tier above the mobile header', () => {
    expect(appStyles).toMatch(/\.document-preview-modal\s*\{[^}]*z-index:\s*var\(--trada-z-modal\)/s)
    expect(appStyles).not.toMatch(/\.document-preview-modal\s*\{[^}]*z-index:\s*\d+/s)
    expect(sharedShellStyles).toMatch(
      /\.mobile-header\s*\{[^}]*z-index:\s*var\(--trada-z-mobile-header(?:,\s*120)?\)/s,
    )
  })

  it('keeps the enlarged paper and controls inside one centered dialog surface', () => {
    expect(appStyles).toMatch(
      /\.document-preview-modal__dialog\s*\{[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\)[^}]*overflow:\s*hidden[^}]*background:\s*var\(--color-surface-raised\)[^}]*box-shadow:\s*var\(--shadow-floating\)/s,
    )
    expect(appStyles).toMatch(
      /\.document-preview-modal__header\s*\{[^}]*border-bottom:[^}]*background:\s*var\(--color-surface-raised\)[^}]*border-radius:\s*0/s,
    )
    expect(appStyles).toMatch(
      /\.document-preview-modal__body\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*auto/s,
    )
  })

  it('closes the enlarged paper review mode from empty modal space', async () => {
    const { container } = render(<DocumentPreview
      draft={createPreviewFixture().resolved}
      editableField={null}
      fieldOptions={{}}
      fieldValues={{} as PreviewFieldValues}
      zoom="fit"
      onActivateField={() => undefined}
      onChangeField={() => undefined}
    />)

    await userEvent.click(container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement)

    const dialog = screen.getByRole('dialog', { name: '提货单放大审阅' })
    await userEvent.click(dialog.querySelector('.document-preview-modal__body') as HTMLElement)

    expect(screen.queryByRole('dialog', { name: '提货单放大审阅' })).not.toBeInTheDocument()
  })

  it('shows Folio actions for common records and keeps contracts local', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    expect(screen.getByRole('button', { name: '新建产品' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选用 Folio 产品' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '在 Folio 新建产品' })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '产品名称' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '我的常用' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '可见用户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /删除产品/ })).not.toBeInTheDocument()
    expect(container.querySelector('.settings-form-panel')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '新建产品' }))
    expect(await screen.findByRole('dialog', { name: '新建产品' })).toBeInTheDocument()
    expect(screen.getByLabelText('产品名称')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '合同' }))
    expect(screen.getByLabelText('合同编号')).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some((call) => String(call[0]).includes('/trada/richer'))).toBe(false)
  })

  it('defaults product selection to personal favourites and can show all products', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({
          ...bootstrap,
          currentUser: { ...bootstrap.currentUser, favoriteProductIds: ['product-butter'] },
          masterData: {
            ...bootstrap.masterData,
            products: [
              ...bootstrap.masterData.products,
              { id: 'product-oil', officialName: '特级食用油', aliasName: '食用油', specification: '20kg/箱', unit: '箱', requiresContract: false },
            ],
          },
        }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '起酥油（维艺起酥油）' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '食用油（特级食用油）' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(screen.getByRole('button', { name: '显示全部产品' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '显示全部产品' }))
    expect(screen.getByRole('button', { name: '仅看常用产品' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '食用油（特级食用油）' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: '食用油（特级食用油）' }))
    await userEvent.click(screen.getByRole('button', { name: '仅看常用产品' }))
    expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('食用油（特级食用油）')
  })

  it('lets a user select an unbound Folio product from the document flow and binds its stable ID once', async () => {
    const folioProduct = {
      id: 'folio-product-direct',
      kind: 'products',
      version: 7,
      availability: 'available',
      fields: { 产品名称: '共同资料起酥油', 资料状态: '使用中' },
    }
    const boundProduct = {
      id: 'product-folio-direct',
      officialName: '共同资料起酥油',
      aliasName: '',
      specification: '',
      unit: '',
      requiresContract: true,
    }
    const refreshed = {
      ...bootstrap,
      masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, boundProduct] },
    }
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/folio-catalog?resource=products')) {
        return new Response(JSON.stringify({ records: [folioProduct], boundRecordIds: [], bindings: [] }), { status: 200 })
      }
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') {
        return new Response(JSON.stringify({ record: boundProduct }), { status: 201 })
      }
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(refreshed), { status: 200 })
      }
      if (url.includes('/api/folio-catalog')) {
        return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    await userEvent.click(await screen.findByRole('option', { name: '共同资料起酥油（共同资料）' }))

    await waitFor(() => expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('共同资料起酥油'))
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/formdesk/api/folio-bindings/products',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ folioRecordId: folioProduct.id, recordVersion: folioProduct.version }),
      }),
    )
  })

  it('does not load or show unbound Folio products when product write permission is absent', async () => {
    const limitedBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        modulePermissions: {
          mode: 'role-defaults-plus-overrides', role: 'admin', locked: false,
          defaultPermissionKeys: [], overrides: { allow: [], deny: [] },
          effectivePermissionKeys: ['formdesk.page.draft', 'formdesk.masterData.products.read'],
        },
      },
    }
    const folioProduct = { id: 'folio-product-read-only', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '不可接入产品', 资料状态: '使用中' } }
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/bootstrap')) return new Response(JSON.stringify(limitedBootstrap), { status: 200 })
      if (url.includes('/api/folio-catalog?resource=products')) return new Response(JSON.stringify({ records: [folioProduct], boundRecordIds: [], bindings: [] }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))

    expect(screen.queryByRole('option', { name: '不可接入产品（共同资料）' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/api/folio-catalog?resource=products'))).toBe(false)
  })

  it('offers an unbound SKU separately from its already-bound sibling', async () => {
    const product = {
      id: 'folio-product-sku',
      kind: 'products',
      version: 2,
      availability: 'available',
      fields: { 产品名称: '共同资料起酥油', 资料状态: '使用中' },
    }
    const skuA = {
      id: 'folio-sku-a',
      kind: 'skus',
      version: 3,
      availability: 'available',
      fields: { 所属产品: [product.id], 规格名称: '16kg/箱', 资料状态: '使用中' },
    }
    const skuB = {
      id: 'folio-sku-b',
      kind: 'skus',
      version: 4,
      availability: 'available',
      fields: { 所属产品: [product.id], 规格名称: '8kg/箱', 资料状态: '使用中' },
    }
    const boundProduct = { id: 'product-folio-sku-b', officialName: '共同资料起酥油', aliasName: '', specification: '8kg/箱', unit: '', requiresContract: true }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/folio-catalog?resource=products')) {
        return new Response(JSON.stringify({ records: [product, skuA, skuB], boundRecordIds: [skuA.id], bindings: [] }), { status: 200 })
      }
      if (url.includes('/api/folio-catalog?resource=customers')) return new Response('{}', { status: 403 })
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') {
        return new Response(JSON.stringify({ record: boundProduct }), { status: 201 })
      }
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, boundProduct] } }), { status: 200 })
      }
      if (url.includes('/api/folio-catalog')) return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '共同资料起酥油（8kg/箱，共同资料）' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '共同资料起酥油（16kg/箱，共同资料）' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: '共同资料起酥油（8kg/箱，共同资料）' }))

    await waitFor(() => expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('共同资料起酥油'))
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/trada/formdesk/api/folio-bindings/products',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ folioRecordId: skuB.id, recordVersion: skuB.version }) }),
    )
  })

  it('retains a hidden SKU preference when binding creates a local product', async () => {
    const product = {
      id: 'folio-product-sku',
      kind: 'products',
      version: 2,
      availability: 'available',
      fields: { 产品名称: '共同资料起酥油', 资料状态: '使用中' },
    }
    const skuA = {
      id: 'folio-sku-a',
      kind: 'skus',
      version: 3,
      availability: 'available',
      fields: { 所属产品: [product.id], 规格名称: '16kg/箱', 资料状态: '使用中' },
    }
    const skuB = {
      id: 'folio-sku-b',
      kind: 'skus',
      version: 4,
      availability: 'available',
      fields: { 所属产品: [product.id], 规格名称: '8kg/箱', 资料状态: '使用中' },
    }
    const boundProduct = { id: 'product-folio-sku-b', officialName: '共同资料起酥油', aliasName: '', specification: '8kg/箱', unit: '', requiresContract: true }
    let newlyBound = false
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/master-data-preferences')) return new Response(JSON.stringify({ hiddenKeys: { customers: [], serviceCompanies: [], upstreamCompanies: [], products: ['folio:folio-sku-b'], contracts: [], warehouses: [] } }))
      if (url.includes('/api/folio-catalog?resource=products')) {
        return new Response(JSON.stringify({ records: [product, skuA, skuB], boundRecordIds: [skuA.id, ...(newlyBound ? [skuB.id] : [])], bindings: newlyBound ? [{ folioRecordId: skuB.id, sourceRecordId: boundProduct.id }] : [] }), { status: 200 })
      }
      if (url.includes('/api/folio-catalog?resource=customers')) return new Response('{}', { status: 403 })
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') {
        newlyBound = true
        return new Response(JSON.stringify({ record: boundProduct }), { status: 201 })
      }
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, boundProduct] } }), { status: 200 })
      }
      if (url.includes('/api/folio-catalog')) return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '显示全部资料' }))
    await userEvent.click(screen.getByRole('button', { name: '制单台' }))
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '共同资料起酥油（8kg/箱，共同资料）' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '共同资料起酥油（16kg/箱，共同资料）' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: '共同资料起酥油（8kg/箱，共同资料）' }))

    await waitFor(() => expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('共同资料起酥油'))
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/trada/formdesk/api/folio-bindings/products',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ folioRecordId: skuB.id, recordVersion: skuB.version }) }),
    )
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    await userEvent.click(screen.getByRole('button', { name: '放弃并继续' }))
    await userEvent.click(screen.getByRole('button', { name: '显示偏好' }))
    expect(within(screen.getByRole('dialog', { name: '显示偏好' })).getByRole('checkbox', { name: '共同资料起酥油 · 8kg/箱' })).not.toBeChecked()
  })

  it('keeps a later tonnage edit when an in-flight Folio product binding completes', async () => {
    const folioProduct = {
      id: 'folio-product-deferred',
      kind: 'products',
      version: 1,
      availability: 'available',
      fields: { 产品名称: '共同资料延迟产品', 资料状态: '使用中' },
    }
    const boundProduct = { id: 'product-folio-deferred', officialName: '共同资料延迟产品', aliasName: '', specification: '', unit: '', requiresContract: true }
    let resolveBinding: ((response: Response) => void) | undefined
    const binding = new Promise<Response>((resolve) => { resolveBinding = resolve })
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/folio-catalog?resource=products')) return new Response(JSON.stringify({ records: [folioProduct], boundRecordIds: [], bindings: [] }), { status: 200 })
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') return binding
      if (url.endsWith('/api/bootstrap')) return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, boundProduct] } }), { status: 200 })
      if (url.includes('/api/folio-catalog')) return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByLabelText('第1车货物1产品'))
    await userEvent.click(await screen.findByRole('option', { name: '共同资料延迟产品（共同资料）' }))
    await waitFor(() => expect(resolveBinding).toBeTypeOf('function'))
    expect(screen.getByRole('combobox', { name: '客户' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('第1车货物1提货吨数'), { target: { value: '12.5吨' } })
    await waitFor(() => expect(screen.getByLabelText('第1车货物1提货吨数')).toHaveValue('12.5吨'))

    await act(async () => { resolveBinding?.(new Response(JSON.stringify({ record: boundProduct }), { status: 201 })) })

    await waitFor(() => expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('共同资料延迟产品'))
    expect(screen.getByLabelText('第1车货物1提货吨数')).toHaveValue('12.5吨')
  })

  it('keeps the product scope switch available in multi-vehicle mode', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({
          ...bootstrap,
          currentUser: { ...bootstrap.currentUser, favoriteProductIds: ['product-butter'] },
        }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '显示全部产品' }))

    expect(screen.getByRole('button', { name: '仅看常用产品' })).toBeInTheDocument()
  })

  it('lets admins adjust customer assignees directly on the customer page', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '客户' }))

    const tastientRow = (await screen.findByText('塔斯汀餐饮管理有限公司')).closest('tr')
    expect(tastientRow).not.toBeNull()
    expect(within(tastientRow!).getByRole('checkbox', { name: 'Jessie' })).toBeChecked()
    expect(within(tastientRow!).getByRole('checkbox', { name: '李子钊' })).not.toBeChecked()

    await userEvent.click(within(tastientRow!).getByRole('checkbox', { name: '李子钊' }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/formdesk/api/customer-assignments/customer-tastient',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ userIds: ['user-jessie', 'user-lizizhao'] }),
      }),
    )
    expect(await screen.findByText('客户权限已更新。')).toBeInTheDocument()
  })

  it('keeps subject visibility administration and product favourites separate', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '主体' }))
    const subjectRow = (await screen.findByText('吉维尼（上海）实业发展有限公司')).closest('tr')!
    await userEvent.click(within(subjectRow).getByRole('checkbox', { name: '李子钊' }))
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/master-data-visibility/serviceCompanies/'), expect.objectContaining({ method: 'PUT' }))
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    const favorite = screen.getAllByRole('checkbox', { name: '设为常用产品' })[0]!
    await userEvent.click(favorite)
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/product-preferences/'), expect.objectContaining({ method: 'PUT', body: JSON.stringify({ favorite: true }) }))
  })
  it('does not offer local deletion for Folio-managed customer records', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '客户' }))
    expect(screen.queryByRole('button', { name: '删除客户 塔斯汀餐饮管理有限公司' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新建客户' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选用 Folio 客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '在 Folio 新建客户' })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '集团名称' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '在 FormDesk 中打开 Folio 资料' }).length).toBeGreaterThan(0)
  })
  it('uses the shared confirmation Modal and preserves signing assets when deletion fails', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/signing-presets/preset-stamp') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ message: '签章删除失败：素材正在使用' }), { status: 409 })
      }
      return baseImplementation(input, init)
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章' }))
    await userEvent.click(screen.getByRole('button', { name: '删除签章素材 默认图章' }))

    const dialog = await screen.findByRole('dialog', { name: '确认删除签章素材' })
    expect(window.confirm).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: '删除' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('签章删除失败：素材正在使用')
    expect(screen.getByRole('button', { name: '删除签章素材 默认图章' })).toBeInTheDocument()
    expect(screen.queryByText('签章素材已删除。')).not.toBeInTheDocument()
  })

  it('keeps the signing form intact and reports rejected signing saves', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/signing-presets/preset-stamp') && init?.method === 'PUT') {
        return new Response(JSON.stringify({ message: '签章保存失败：后端拒绝' }), { status: 422 })
      }
      return baseImplementation(input, init)
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章' }))
    await userEvent.click(screen.getByRole('button', { name: '编辑签章素材 默认图章' }))
    await userEvent.clear(screen.getByLabelText('素材名称'))
    await userEvent.type(screen.getByLabelText('素材名称'), '未保存的新名称')
    await userEvent.click(screen.getByRole('button', { name: '保存签章' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('签章保存失败：后端拒绝')
    expect(screen.getByLabelText('素材名称')).toHaveValue('未保存的新名称')
    expect(screen.queryByText('签章素材已保存。')).not.toBeInTheDocument()
  })

  it('keeps dense desktop tables from squeezing phone and action columns', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '仓库' }))

    const warehouseTable = container.querySelector('.settings-data-table--warehouses')
    expect(warehouseTable).toBeInTheDocument()
    expect(warehouseTable?.querySelectorAll('col')).toHaveLength(10)
    expect(screen.getByRole('columnheader', { name: '仓库名称' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '服务客户' })).toBeInTheDocument()
    expect(warehouseTable?.querySelector('.settings-data-table__col--phone')).toBeInTheDocument()
    const phoneCell = screen.getByText('19306220816').closest('td')
    expect(phoneCell).toHaveClass('data-table__cell--nowrap')
    expect(phoneCell).toHaveAttribute('data-label', '联系电话')
    expect(warehouseTable?.querySelector('.settings-data-table__col--actions')).toBeInTheDocument()
    expect(container.querySelector('td[data-label="详细地址"]')).not.toHaveClass('data-table__cell--nowrap')

    expect(warehouseTable?.parentElement).toHaveClass('table-viewport', 'settings-table-viewport')
    expect(sharedComponentStyles).toMatch(/\.table-viewport\s*\{[^}]*overflow:\s*auto/s)
    expect(sharedComponentStyles).toMatch(/\.table-viewport\s*>\s*table\s*\{[^}]*width:\s*max-content/s)
    expect(appStyles).toMatch(/\.data-table th,\s*\.data-table td\s*\{[^}]*word-break:\s*normal/s)
    expect(appStyles).not.toMatch(/\.data-table th,\s*\.data-table td\s*\{[^}]*word-break:\s*(?:break-all|break-word)/s)
    expect(appStyles).toContain('.data-table__cell--nowrap')
    expect(appStyles).toContain('word-break: keep-all')
    expect(appStyles).toContain('.settings-data-table--warehouses')
    expect(appStyles).toMatch(/\.settings-data-table--warehouses\s*\{[^}]*min-width:\s*1280px/s)

    await userEvent.click(screen.getByRole('button', { name: '账号' }))

    expect(screen.getByRole('heading', { name: '当前账号' })).toBeInTheDocument()
    expect(container.querySelector('.accounts-table')).not.toBeInTheDocument()
    expect(appStyles).toContain('.account-profile-list')
  })

  it('opens app settings from the sidebar to export visible saved data without theme controls', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '设置' }))

    expect(screen.getByRole('heading', { name: '设置' })).toBeInTheDocument()
    expect(screen.queryByText('应用设置')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '数据导出' })).toBeInTheDocument()
    expect(screen.getByText('客户 2')).toBeInTheDocument()
    expect(screen.getByText('签章 3')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '导出基础资料与签章' }))

    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    await expect((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0].text()).resolves.toContain(
      '"customers"',
    )
    await expect((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0].text()).resolves.toContain(
      '"signingPresets"',
    )
    await expect((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0].text()).resolves.toContain(
      '"signatureImage"',
    )
    expect(screen.getByText('数据已导出。')).toBeInTheDocument()

    expect(screen.queryByRole('group', { name: '主题' })).not.toBeInTheDocument()
    expect(screen.queryByText('主题会按当前账号保存。')).not.toBeInTheDocument()
    expect(appStyles).not.toContain('data-theme')
  })

  it('adds signature and stamp layers from presets to the document preview', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    expect(screen.getByRole('dialog', { name: '签章设置' })).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: '吉维尼业务章' })).toHaveLength(2)

    await userEvent.click(screen.getByRole('button', { name: '加入图章' }))

    expect(screen.getAllByText('吉维尼业务章 · 提货单')).toHaveLength(2)
    expect(screen.getAllByRole('img', { name: '吉维尼业务章' })).toHaveLength(3)

    selectChoice(screen.getByLabelText('目标单据'), 'delivery')
    await userEvent.click(screen.getByRole('button', { name: '加入签名' }))

    expect(screen.getByText('默认签名 · 送货单')).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: '默认签名' }).length).toBeGreaterThan(0)
  })

  it('edits signing preset defaults on a blank shared document preview', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '签章' }))
    await userEvent.click(screen.getByRole('button', { name: '编辑签章素材 默认图章' }))

    expect(screen.getByRole('heading', { name: '签章' })).toBeInTheDocument()
    expect(screen.getByLabelText('素材名称')).toHaveValue('默认图章')
    expect(screen.getByText('提货委托书（汽车自提）')).toBeInTheDocument()
    expect(screen.getByText('送货单')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '调整提货单签章图层 默认图章' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '调整送货单签章图层 默认图章' })).toBeInTheDocument()
    expect(screen.getByLabelText('提货单宽度')).toHaveValue(252)
    expect(screen.getByLabelText('提货单角度')).toHaveValue(-6)

    await userEvent.clear(screen.getByLabelText('素材名称'))
    await userEvent.type(screen.getByLabelText('素材名称'), '默认图章新版')
    await userEvent.clear(screen.getByLabelText('提货单宽度'))
    await userEvent.type(screen.getByLabelText('提货单宽度'), '280')
    await userEvent.click(screen.getByRole('button', { name: '保存签章' }))

    expect(fetch).toHaveBeenCalledWith(
      '/trada/formdesk/api/signing-presets/preset-stamp',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"name":"默认图章新版"'),
      }),
    )
    expect(fetch).toHaveBeenCalledWith(
      '/trada/formdesk/api/signing-presets/preset-stamp',
      expect.objectContaining({
        body: expect.stringContaining('"width":280'),
      }),
    )
  })

  it('uses a vertical signing preset list and keeps preview actions visible', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '签章' }))

    expect(screen.getByRole('list', { name: '签章素材列表' })).toBeInTheDocument()
    expect(container.querySelector('.settings-data-table')).not.toBeInTheDocument()
    expect(await screen.findByText(/归属：陈经理/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '编辑签章素材 默认签名' }))
    expect(screen.getByLabelText('关联用户')).toHaveValue('user-1')
    expect(screen.getByLabelText('关联用户')).toBeDisabled()
    expect(screen.getByRole('button', { name: '保存签章' }).closest('.form-actions')).toHaveClass(
      'form-actions--sticky',
    )
    expect(container.querySelector('.settings-form-panel--signing')).toBeInTheDocument()
  })

  it('hides other users signature presets from non-admin signing settings', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              id: 'user-jessie',
              username: 'jessie',
              role: 'user',
              name: 'Jessie',
              phone: '',
              signatureImage: 'data:image/png;base64,jessie-signature',
              customerIds: ['customer-tastient'],
              createdAt: '',
              updatedAt: '',
            },
            signingPresets: [
              {
                ...bootstrap.signingPresets[0],
                id: 'preset-jessie-signature',
                name: 'Jessie签名',
                userId: 'user-jessie',
              },
              {
                ...bootstrap.signingPresets[0],
                id: 'preset-lizizhao-signature',
                name: '李子钊签名',
                userId: 'user-lizizhao',
              },
              bootstrap.signingPresets[1],
            ],
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: init?.method === 'GET' ? 403 : 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '签章' }))

    expect(screen.getByText('Jessie签名')).toBeInTheDocument()
    expect(screen.queryByText('李子钊签名')).not.toBeInTheDocument()
  })

  it('automatically applies stamp presets linked to the selected service company', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    expect(screen.getByText('吉维尼业务章 · 提货单')).toBeInTheDocument()
    expect(screen.getByText('吉维尼业务章 · 送货单')).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: '吉维尼业务章' })).toHaveLength(2)
    const stampTrigger = screen.getByLabelText('图章素材')
    await waitFor(() => expect(stampTrigger).toHaveTextContent('吉维尼业务章'))
    fireEvent.click(stampTrigger)
    expect(screen.queryByRole('option', { name: '默认图章（默认）' })).not.toBeInTheDocument()
  })

  it('keeps one-time stamp choices in the workbench while subjects open in Folio', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))
    expect(screen.getByRole('checkbox', { name: '提货单使用主体用章' })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: '主体' }))
    expect(screen.getByRole('button', { name: '新建主体' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选用 Folio 主体' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '在 Folio 新建主体' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑主体/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '用章图片上传区' })).not.toBeInTheDocument()
  })
  it('preserves one-time stamp choices when recognizing pasted text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    const pickupStampCheckbox = screen.getByRole('checkbox', { name: '提货单使用主体用章' })
    await userEvent.click(pickupStampCheckbox)
    await userEvent.type(screen.getByLabelText('原文识别'), '日期：7月20日')
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(pickupStampCheckbox).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: '送货单使用主体用章' })).toBeChecked()
  })

  it('adjusts selected signing layers directly from the preview with a rotation handle', async () => {
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('signature-canvas')) return 1080
        if ((this as HTMLElement).classList.contains('signature-layer')) return 252
        return 0
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('signature-canvas')) return 160
        if ((this as HTMLElement).classList.contains('signature-layer')) return 156
        return 0
      },
    })
    HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
      if (this.classList.contains('signature-canvas')) {
        return { x: 0, y: 0, left: 0, top: 0, right: 1080, bottom: 160, width: 1080, height: 160, toJSON: () => ({}) }
      }
      if (this.classList.contains('signature-layer')) {
        return { x: 307, y: -21, left: 307, top: -21, right: 559, bottom: 135, width: 252, height: 156, toJSON: () => ({}) }
      }

      return originalGetBoundingClientRect.call(this)
    }

    try {
      render(<App />)
      await screen.findByRole('heading', { name: '制单台' })
      await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

      await userEvent.click(screen.getByText('吉维尼业务章 · 提货单'))

      expect(screen.getByLabelText('角度')).toHaveValue(-6)
      expect(screen.getByRole('button', { name: '旋转提货单签章图层 吉维尼业务章' })).toBeInTheDocument()
      expect(screen.getByLabelText('纵向位置')).toHaveValue(-21)

      fireEvent.pointerDown(screen.getByRole('button', { name: '调整提货单签章图层 吉维尼业务章' }), {
        clientX: 317,
        clientY: 0,
        pointerId: 1,
      })
      fireEvent.pointerMove(window, { clientX: 317, clientY: 20, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 317, clientY: 20, pointerId: 1 })

      expect(screen.getByLabelText('纵向位置')).toHaveValue(-1)
      expect(screen.getByRole('button', { name: '缩放提货单签章图层 吉维尼业务章 右下角' })).toBeInTheDocument()

      fireEvent.pointerDown(screen.getByRole('button', { name: '缩放提货单签章图层 吉维尼业务章 右下角' }), {
        clientX: 559,
        clientY: 135,
        pointerId: 1,
      })
      fireEvent.pointerMove(window, { clientX: 579, clientY: 145, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 579, clientY: 145, pointerId: 1 })

      expect(screen.getByLabelText('宽度')).toHaveValue(272)
      expect(screen.getByLabelText('高度')).toHaveValue(166)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect
      if (originalOffsetWidth) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
      }
      if (originalOffsetHeight) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
      }
    }
  })

  it('adjusts selected signing layers from the enlarged preview', async () => {
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('signature-canvas')) return 1080
        if ((this as HTMLElement).classList.contains('signature-layer')) return 252
        return 0
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('signature-canvas')) return 160
        if ((this as HTMLElement).classList.contains('signature-layer')) return 156
        return 0
      },
    })
    HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
      if (this.classList.contains('signature-canvas')) {
        return { x: 0, y: 0, left: 0, top: 0, right: 1080, bottom: 160, width: 1080, height: 160, toJSON: () => ({}) }
      }
      if (this.classList.contains('signature-layer')) {
        return { x: 307, y: -21, left: 307, top: -21, right: 559, bottom: 135, width: 252, height: 156, toJSON: () => ({}) }
      }

      return originalGetBoundingClientRect.call(this)
    }

    try {
      const { container } = render(<SigningPreviewHarness />)

      await userEvent.click(container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement)

      const dialog = screen.getByRole('dialog', { name: '提货单放大审阅' })
      const layerSurface = within(dialog).getByRole('button', {
        name: '调整提货单签章图层 吉维尼业务章',
      })

      await userEvent.click(layerSurface)

      expect(
        within(dialog).getByRole('button', { name: '缩放提货单签章图层 吉维尼业务章 右下角' }),
      ).toBeInTheDocument()

      fireEvent.pointerDown(layerSurface, { clientX: 317, clientY: 0, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 337, clientY: 20, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 337, clientY: 20, pointerId: 1 })

      const resizeHandle = within(dialog).getByRole('button', {
        name: '缩放提货单签章图层 吉维尼业务章 右下角',
      })
      fireEvent.pointerDown(resizeHandle, { clientX: 559, clientY: 135, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 579, clientY: 145, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 579, clientY: 145, pointerId: 1 })

      const rotateHandle = within(dialog).getByRole('button', {
        name: '旋转提货单签章图层 吉维尼业务章',
      })
      fireEvent.pointerDown(rotateHandle, { clientX: 463, clientY: 82, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 463, clientY: -18, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 463, clientY: -18, pointerId: 1 })

      const adjustedLayer = within(dialog)
        .getByRole('button', { name: '调整提货单签章图层 吉维尼业务章' })
        .closest('.signature-layer') as HTMLElement

      expect(adjustedLayer.style.left).toBe('327px')
      expect(adjustedLayer.style.top).toBe('-1px')
      expect(adjustedLayer.style.width).toBe('272px')
      expect(adjustedLayer.style.height).toBe('166px')
      expect(adjustedLayer.style.transform).toBe('rotate(0deg)')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect
      if (originalOffsetWidth) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
      }
      if (originalOffsetHeight) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
      }
    }
  })

  it('keeps preview signing layers above the signature grid', () => {
    const signatureLayerRule = appStyles.match(/\.signature-layer\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const signatureCanvasRule = appStyles.match(/\.signature-canvas\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const pickupGridRule = appStyles.match(/\.pickup-sheet__signature-grid\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const deliveryGridRule = appStyles.match(/\.delivery-sheet__signature-grid\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''

    expect(signatureLayerRule).toContain('z-index: 20')
    expect(signatureCanvasRule).toContain('overflow: visible')
    expect(pickupGridRule).toContain('z-index: 1')
    expect(deliveryGridRule).toContain('z-index: 1')
  })

  it('renders stamp layers above signature layers regardless of insertion order', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    await userEvent.click(screen.getByRole('button', { name: '加入图章' }))
    await userEvent.click(screen.getByRole('button', { name: '加入签名' }))

    const manualStampLayer = screen
      .getAllByRole('button', { name: '调整提货单签章图层 吉维尼业务章' })
      .at(-1)!
      .closest('.signature-layer') as HTMLElement
    const manualSignatureLayer = screen
      .getAllByRole('button', { name: '调整提货单签章图层 默认签名' })
      .at(-1)
      ?.closest('.signature-layer') as HTMLElement
    const renderedLayers = Array.from(container.querySelectorAll('.pickup-sheet .signature-layer'))

    expect(manualStampLayer.style.zIndex).toBe('30')
    expect(manualSignatureLayer.style.zIndex).toBe('20')
    expect(container.querySelectorAll('.signature-layer').length).toBeGreaterThanOrEqual(4)
    expect(renderedLayers.at(-1)?.querySelector('img')?.getAttribute('alt')).toBe('吉维尼业务章')
  })

  it('automatically applies the logged-in account signature', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              ...bootstrap.currentUser,
              id: 'user-jessie',
              username: 'jessie',
              role: 'user',
              name: 'Jessie',
              signatureImage: 'data:image/png;base64,jessie-signature',
              customerIds: ['customer-tastient'],
            },
            documentDefaults: {
              ...bootstrap.documentDefaults,
              operatorName: 'Jessie',
              operatorPhone: '',
            },
            signingPresets: [
              {
                ...bootstrap.signingPresets[0],
                id: 'preset-jessie-signature',
                name: 'Jessie签名',
                imageData: 'data:image/png;base64,jessie-signature',
                userId: 'user-jessie',
              },
              bootstrap.signingPresets[1],
              bootstrap.signingPresets[2],
            ],
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    expect(screen.getByText('Jessie签名 · 提货单')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Jessie签名' })).toBeInTheDocument()
  })

  it('keeps master-data headers and renders the shared table empty state for an empty dataset', async () => {
    const emptyMasterDataBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        customers: [],
        upstreamCompanies: [],
        serviceCompanies: [],
        products: [],
        contracts: [],
        warehouses: [],
      },
    }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(emptyMasterDataBootstrap), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    })

    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '客户' }))

    expect(screen.getByRole('columnheader', { name: '集团名称' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '编号' })).toBeInTheDocument()
    const emptyCell = container.querySelector('.trada-table-empty-state__cell')
    expect(emptyCell).toHaveAttribute('colspan', '10')
    expect(emptyCell).toHaveTextContent('暂无客户')
    expect(emptyCell).toHaveTextContent('新增客户后会显示在这里。')
  })

  it('distinguishes empty warehouse filters from an empty warehouse dataset', async () => {
    const warehouseBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        warehouses: [bootstrap.masterData.warehouses[0]],
      },
    }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(warehouseBootstrap), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '仓库' }))
    selectChoice(screen.getByLabelText('筛选客户'), 'customer-fresh')

    expect(screen.getByText('该客户暂无仓库')).toBeInTheDocument()
    expect(screen.getByText('切换其他客户或新增仓库。')).toBeInTheDocument()
  })

  it('filters warehouses and saves only their local service-customer setting', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '仓库' }))
    selectChoice(screen.getByLabelText('筛选客户'), 'customer-tastient')
    expect(screen.getByText('徐州')).toBeInTheDocument()
    expect(screen.queryByText('上海')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '编辑仓库自定义 徐州' }))
    const editor = screen.getByRole('region', { name: '编辑仓库 徐州' })
    selectChoice(within(editor).getByLabelText('服务客户'), 'customer-fresh')
    await userEvent.click(within(editor).getByRole('button', { name: '保存修改' }))
    expect(fetchMock).toHaveBeenCalledWith('/trada/formdesk/api/warehouse-settings/warehouse-xuzhou', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ customerId: 'customer-fresh' }) }))
  })
  it('does not expose Folio-managed warehouse fields for local editing', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '仓库' }))
    await userEvent.click(screen.getByRole('button', { name: '编辑仓库自定义 徐州' }))
    const editor = screen.getByRole('region', { name: '编辑仓库 徐州' })
    expect(within(editor).getByLabelText('服务客户')).toBeInTheDocument()
    expect(within(editor).queryByLabelText('收货电话')).not.toBeInTheDocument()
    expect(within(editor).queryByRole('link', { name: '共同资料' })).not.toBeInTheDocument()
  })

  it('overlays Folio warehouse catalog fields after bind, including 编号 and 所属集团', async () => {
    let failCatalog = false
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(bootstrap), { status: 200 })
      }
      if (url.includes('/api/folio-catalog?resource=warehouses')) {
        if (failCatalog) return new Response(JSON.stringify({ message: 'QA 网络中断，正在重试。' }), { status: 503 })
        return new Response(JSON.stringify({
          records: [
            {
              id: 'folio-loc-xuzhou',
              kind: 'locations',
              version: 1,
              availability: 'available',
              code: 'FL-000061',
              fields: {
                仓库名称: '徐州',
                所属集团: ['folio-group-tastient'],
                所在地区: '江苏徐州',
                详细地址: '江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）',
                联系人: '塔斯汀单证室',
                联系电话: '19306220816',
                资料状态: '使用中',
              },
            },
            {
              id: 'folio-group-tastient',
              kind: 'groups',
              version: 1,
              availability: 'available',
              code: 'G-0001',
              fields: { 集团名称: '塔斯汀集团', 资料状态: '使用中' },
            },
          ],
          boundRecordIds: ['folio-loc-xuzhou'],
          bindings: [{ folioRecordId: 'folio-loc-xuzhou', sourceRecordId: 'warehouse-xuzhou' }],
        }), { status: 200 })
      }
      if (url.startsWith('/trada/folio/api/source?')) {
        return new Response(JSON.stringify({ message: '来源映射未建立' }), { status: 404 })
      }
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '仓库' }))
    expect(await screen.findByText('FL-000061')).toBeInTheDocument()
    expect(screen.getByText('塔斯汀集团')).toBeInTheDocument()
    expect(screen.getByText('江苏徐州')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新建仓库' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选用 Folio 仓库' })).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some((call) => String(call[0]).includes('/trada/richer'))).toBe(false)
    failCatalog = true
    window.dispatchEvent(new Event('focus'))
    expect(await screen.findByText('QA 网络中断，正在重试。')).toBeInTheDocument()
    expect(screen.getByText('FL-000061')).toBeInTheDocument()
    failCatalog = false
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(screen.queryByText('QA 网络中断，正在重试。')).not.toBeInTheDocument())
  })

  it('opens the warehouse page for non-admin users with their responsible customer selected by default', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              id: 'user-jessie',
              username: 'jessie',
              role: 'user',
              name: 'Jessie',
              phone: '',
              customerIds: ['customer-tastient'],
              createdAt: '',
              updatedAt: '',
            },
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '仓库' }))

    expect(screen.getByRole('heading', { name: '仓库' })).toBeInTheDocument()
    expect(screen.getByLabelText('筛选客户')).toHaveValue('customer-tastient')
    expect(screen.getByText('徐州')).toBeInTheDocument()
    expect(screen.queryByText('上海')).not.toBeInTheDocument()
  })

  it('merges identical route fields into one control per value', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByLabelText('提货仓', { selector: 'input' })).toBeInTheDocument()
    expect(screen.getByLabelText('收货仓', { selector: 'input' })).toBeInTheDocument()
    expect(screen.queryByLabelText('发货仓', { selector: 'input', exact: true })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('目的地', { selector: 'input', exact: true })).not.toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')
    await userEvent.type(screen.getByLabelText('收货仓'), '徐州')

    expect(screen.getByLabelText('提货仓')).toHaveValue('青岛')
    expect(screen.getByLabelText('收货仓')).toHaveValue('徐州')
    expect(screen.getByRole('button', { name: '提货单第1行提货仓：青岛' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '发货仓：青岛' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '送达仓：徐州' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '目的地城市：徐州' })).toBeInTheDocument()
  })

  it('fills receiver data when a typed receiving warehouse matches the selected customer', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    await userEvent.type(screen.getByLabelText('收货仓'), '徐州')

    expect(screen.getByLabelText('收货仓')).toHaveValue('徐州')
    expect(screen.getByLabelText('收货人')).toHaveValue('塔斯汀单证室')
    expect(screen.getByLabelText('收货电话')).toHaveValue('19306220816')
    expect(screen.getByLabelText('收货地址')).toHaveValue('江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）')
  })

  it('shows contract added dates in draft options and syncs preview-entered upstream contracts', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    fireEvent.click(screen.getByRole('combobox', { name: '合同编号' }))
    expect(screen.getByRole('option', {
      name: 'UP-2026-001（采购合同） - 2026/04/28',
    })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '合同编号' }))

    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    await userEvent.click(screen.getByRole('button', { name: '上游采购合同编号：/' }))
    const contractInput = screen.getByLabelText('快速填写-上游采购合同编号')
    await userEvent.type(contractInput, 'UP-2026-NEW')

    expect(fetchMock.mock.calls.some((call) => call[0] === '/trada/formdesk/api/master-data/contracts')).toBe(false)

    await userEvent.tab()

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/formdesk/api/master-data/contracts',
        expect.objectContaining({ method: 'POST' }),
      )
    })

    const createContractCall = fetchMock.mock.calls.find((call) => call[0] === '/trada/formdesk/api/master-data/contracts')
    expect(JSON.parse(String(createContractCall?.[1]?.body))).toMatchObject({
      customerId: 'customer-tastient',
      contractNumber: 'UP-2026-NEW',
      contractType: 'upstream',
      addedDate: todayInputValue(),
      description: '',
    })

    await userEvent.click(screen.getByRole('button', { name: '合同' }))
    const leaveDialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    await userEvent.click(within(leaveDialog).getByRole('button', { name: '放弃并继续' }))

    expect(await screen.findByRole('button', { name: '删除合同 UP-2026-NEW' })).toBeInTheDocument()
    expect(screen.getByText(todayInputValue().replaceAll('-', '/'))).toBeInTheDocument()
  })

  it('recognizes labeled driver text and explains extracted fields versus data matches', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `日期：4月2日
起止地：青岛-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
运价：待定
批次：20260101 100 袋；20260102 94 袋
备注：随货 COA`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByText('识别填入 10/10 项，还有 0 项未填入。')).toBeInTheDocument()
    expect(screen.getByLabelText('提货日期')).toHaveValue('2026-04-02')
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-04-03')
    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(1)
    expect(screen.getByLabelText('提货仓')).toHaveValue('青岛')
    expect(screen.queryByLabelText('发货仓', { selector: 'input', exact: true })).not.toBeInTheDocument()
    expect(screen.getByLabelText('收货仓')).toHaveValue('徐州')
    expect(screen.getByLabelText('收货人')).toHaveValue('')
    expect(screen.getByLabelText('收货电话')).toHaveValue('')
    expect(screen.getByLabelText('收货地址')).toHaveValue('')
    expect(screen.getByPlaceholderText('车型')).toHaveValue('12.5米箱车')
    expect(screen.getByPlaceholderText('司机')).toHaveValue('李德彬')
    expect(screen.getByPlaceholderText('电话')).toHaveValue('15376122555')
    expect(screen.getByPlaceholderText('身份证')).toHaveValue('372926198610073915')
    expect(screen.getByPlaceholderText('批次')).toHaveValue('20260101 100 袋\n20260102 94 袋')
    expect(screen.getByPlaceholderText('备注')).toHaveValue('随货 COA')
    const pickupSheet = container.querySelector('.pickup-sheet') as HTMLElement
    expect(within(pickupSheet).getByRole('button', { name: /提货单第1行批次：20260101 100 袋\s+20260102 94 袋/ }).textContent).toBe('20260101 100 袋\n20260102 94 袋')
    expect(pickupSheet.querySelector('.paper-cell--batch')).toBeInTheDocument()
    expect(screen.getAllByPlaceholderText('提货吨数')[0]).toHaveValue('')
    expect(screen.getAllByPlaceholderText('送货吨数')[0]).toHaveValue('')
    expect(screen.getAllByPlaceholderText('提货件数')[0]).toHaveValue('1875')
    expect(screen.getAllByPlaceholderText('送货件数')[0]).toHaveValue('1875')
    expect(screen.getByLabelText('客户').closest('.field')).toHaveClass('field--missing')
    expect(screen.getByLabelText('产品').closest('.field')).toHaveClass('field--missing')
    expect(screen.getByLabelText('合同编号').closest('.field')).toHaveClass('field--missing')
    expect(screen.getByLabelText('收货人').closest('.field')).toHaveClass('field--missing')
    expect(screen.getByLabelText('客户收货时间').closest('.field')).toHaveClass('field--optional')
    expect(screen.getByLabelText('客户收货时间').closest('.field')).not.toHaveClass('field--missing')
    expect(screen.getByLabelText('提货仓').closest('.field')).not.toHaveClass('field--missing')
    expect(screen.getByRole('button', { name: '上游采购合同编号：/' })).toHaveClass(
      'paper-field-button--missing',
    )
    expect(screen.getByRole('button', { name: '提货单第1行产品：点击选择' })).toHaveClass(
      'paper-field-button--missing',
    )
    expect(screen.getByRole('button', { name: '送货单第1行产品：点击选择' })).toHaveClass(
      'paper-field-button--missing',
    )
    expect(screen.getByRole('button', { name: '收货人：/' })).toHaveClass(
      'paper-field-button--missing',
    )
    expect(screen.getByRole('button', { name: '客户收货时间：/' })).toHaveClass(
      'paper-field-button--optional',
    )
    expect(screen.getByRole('button', { name: '客户收货时间：/' })).not.toHaveClass(
      'paper-field-button--missing',
    )
    expect(container.querySelector('.draft-info-panel')).toHaveClass('panel--needs-attention')
    expect(container.querySelector('.draft-lines-panel')).toHaveClass('panel--needs-attention')
    expect(screen.getByLabelText('产品').closest('.field')).toHaveClass('field--missing')
  })

  it('recognizes each paste into a fresh draft instead of keeping values from the previous paste', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    const rawInput = screen.getByLabelText('原文识别')

    await userEvent.type(
      rawInput,
      `日期：4月2日
起止地：青岛-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByPlaceholderText('车号')).toHaveValue('鲁BH3059')
    expect(screen.getByPlaceholderText('司机')).toHaveValue('李德彬')

    await userEvent.clear(rawInput)
    await userEvent.type(
      rawInput,
      `日期：4月3日
起止地：青岛-徐州
装运数量：2000件`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('提货日期')).toHaveValue('2026-04-03')
    expect(screen.getByPlaceholderText('车号')).toHaveValue('')
    expect(screen.getByPlaceholderText('车型')).toHaveValue('')
    expect(screen.getByPlaceholderText('司机')).toHaveValue('')
    expect(screen.getByPlaceholderText('电话')).toHaveValue('')
    expect(screen.getByPlaceholderText('身份证')).toHaveValue('')
  })

  it('shows a dialog for labeled content that cannot be recognized', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `客户：不存在客户
日期：4月2日
起止地：青岛-徐州
装运数量：1875件`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    const dialog = screen.getByRole('dialog', { name: '未识别信息' })
    expect(dialog).toHaveClass('modal-panel')
    expect(dialog.closest('.modal-backdrop')).not.toBeNull()
    expect(within(dialog).getByText('客户：不存在客户')).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: '知道了' }))
    expect(screen.queryByRole('dialog', { name: '未识别信息' })).not.toBeInTheDocument()
  })

  it('allows export without a contract for products configured as no-contract', async () => {
    const noContractBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: bootstrap.masterData.products.map((product) => ({
          ...product,
          requiresContract: false,
        })),
      },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(JSON.stringify(noContractBootstrap), { status: 200 })
    ))

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `客户：塔斯汀
日期：4月2日
起止地：青岛-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('合同编号（选填）')).toHaveValue('')
    expect(screen.getByText('关联上游采购合同编号（选填）：')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled()
  })

  it('previews captured Folio fields and keeps them until the selected identity changes', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let currentName = '版本产品 A'
    const captures: unknown[] = []
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, { ...bootstrap.masterData.products[0], id: 'product-other', officialName: '另一产品', aliasName: '另一产品' }] } }), { status: 200 })
      }
      if (String(input).endsWith('/api/folio-document-snapshots')) {
        const body = JSON.parse(String(init?.body))
        captures.push(body)
        return new Response(JSON.stringify({ snapshots: body.sources.map((source: { sourceTable: string; sourceRecordId: string }) => ({
          ...source,
          fieldRefs: { officialName: { recordId: 'folio-product-1', kind: 'products', version: currentName.endsWith('A') ? 1 : 2, fieldName: '产品名称' } },
          fields: { officialName: source.sourceRecordId === 'product-other' ? '另一产品' : currentName },
        })) }), { status: 200 })
      }
      return baseImplementation(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    await screen.findByRole('button', { name: '提货单第1行产品：版本产品 A' })
    expect(screen.getByRole('button', { name: '送货单第1行产品：版本产品 A' })).toBeInTheDocument()
    expect(screen.getAllByText('16kg/箱').length).toBeGreaterThan(0)

    currentName = '版本产品 B'
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    fireEvent.change(screen.getByPlaceholderText('司机'), { target: { value: '验收司机' } })
    expect(screen.getByRole('button', { name: '提货单第1行产品：版本产品 A' })).toBeInTheDocument()
    expect(captures).toHaveLength(1)

    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-other')
    await screen.findByRole('button', { name: '提货单第1行产品：另一产品' })
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    await screen.findByRole('button', { name: '提货单第1行产品：版本产品 B' })
    expect(screen.getByRole('button', { name: '送货单第1行产品：版本产品 B' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '提货单第1行产品：版本产品 A' })).not.toBeInTheDocument()
  })

  it('ignores a late Folio response after the same product is selected again', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let finishOld: (response: Response) => void = () => { throw new Error('old capture missing') }
    let captures = 0
    const captureResponse = (name: string, version: number) => new Response(JSON.stringify({ snapshots: [{
      sourceTable: 'products', sourceRecordId: 'product-butter', fields: { officialName: name },
      fieldRefs: { officialName: { recordId: 'folio-product-1', kind: 'products', version, fieldName: '产品名称' } },
    }] }), { status: 200 })
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, { ...bootstrap.masterData.products[0], id: 'product-other', officialName: '另一产品', aliasName: '另一产品' }] } }), { status: 200 })
      }
      if (String(input).endsWith('/api/folio-document-snapshots')) {
        if (JSON.parse(String(init?.body)).sources[0].sourceRecordId === 'product-other') return new Response(JSON.stringify({ snapshots: [] }), { status: 200 })
        captures += 1
        if (captures === 1) return new Promise<Response>(resolve => { finishOld = resolve })
        return captureResponse('新选择 B', 2)
      }
      return baseImplementation(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-other')
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    await screen.findByRole('button', { name: '提货单第1行产品：新选择 B' })
    await act(async () => { finishOld(captureResponse('旧请求 A', 1)) })
    expect(screen.getByRole('button', { name: '提货单第1行产品：新选择 B' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '提货单第1行产品：旧请求 A' })).not.toBeInTheDocument()
  })

  it('ignores a failed Folio capture after its product is deselected', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let failOld: (error: Error) => void = () => { throw new Error('old capture missing') }
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, { ...bootstrap.masterData.products[0], id: 'product-other', officialName: '另一产品', aliasName: '另一产品' }] } }), { status: 200 })
      }
      if (String(input).endsWith('/api/folio-document-snapshots')) {
        if (JSON.parse(String(init?.body)).sources[0].sourceRecordId === 'product-other') return new Response(JSON.stringify({ snapshots: [] }), { status: 200 })
        return new Promise<Response>((_resolve, reject) => { failOld = reject })
      }
      return baseImplementation(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-other')
    await screen.findByRole('button', { name: '提货单第1行产品：另一产品' })
    await act(async () => { failOld(new Error('旧请求失败')) })
    expect(screen.queryByText(/旧请求失败|共同资料版本核对失败/)).not.toBeInTheDocument()
  })

  it.each([false, true])('keeps each selected Folio source independent across vehicles (first failure: %s)', async (failFirst) => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let currentName = '固定产品 A'
    let fail = failFirst
    const captures: string[] = []
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, { ...bootstrap.masterData.products[0], id: 'product-other', officialName: '另一产品', aliasName: '另一产品' }] } }), { status: 200 })
      }
      if (String(input).endsWith('/api/folio-document-snapshots')) {
        const source = JSON.parse(String(init?.body)).sources[0]
        if (source.sourceTable !== 'products') return new Response(JSON.stringify({ snapshots: [] }), { status: 200 })
        captures.push(source.sourceRecordId)
        if (fail && source.sourceRecordId === 'product-butter') return new Response(JSON.stringify({ message: '资料 A 暂不可用' }), { status: 503 })
        return new Response(JSON.stringify({ snapshots: [{ ...source, fields: { officialName: source.sourceRecordId === 'product-other' ? '另一产品' : currentName }, fieldRefs: { officialName: { recordId: 'folio-product-1', kind: 'products', version: 1, fieldName: '产品名称' } } }] }), { status: 200 })
      }
      return baseImplementation(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    fireEvent.change(screen.getByLabelText('第1车原文识别'), { target: { value: '提货日期：4月2日\n起止地：天津-徐州\n车号：验A12345\n司机姓名：验收司机\n装运数量：100件' } })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), { target: { value: '提货日期：4月2日\n起止地：天津-苏州\n车号：验A12346\n司机姓名：验收司机乙\n装运数量：100件' } })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    if (failFirst) {
      await screen.findByText('资料 A 暂不可用')
      selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-other')
      await screen.findByRole('button', { name: '提货单第2行产品：另一产品' })
      expect(screen.getByRole('button', { name: '制单导出' })).toBeDisabled()
      fail = false
      selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
      await screen.findByRole('button', { name: '提货单第1行产品：固定产品 A' })
      await waitFor(() => expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled())
    } else {
      await screen.findByRole('button', { name: '提货单第1行产品：固定产品 A' })
      currentName = '当前产品 B'
      selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-butter')
      await screen.findByRole('button', { name: '提货单第2行产品：固定产品 A' })
      expect(captures).toEqual(['product-butter'])
      expect(screen.getByRole('button', { name: '提货单第1行产品：固定产品 A' })).toBeInTheDocument()
    }
  })

  it('clears draft fields and raw input after a successful document export', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `客户：塔斯汀
合同编号：UP-2026-001
日期：4月2日
起止地：青岛-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/trada/formdesk/api/document-export/pdf/delivery',
        expect.objectContaining({ method: 'POST' }),
      )
    })

    const documentExportCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).includes('/api/document-export/pdf/'))
    const deliveryCall = documentExportCalls.find(([url]) => String(url).endsWith('/delivery'))

    expect(documentExportCalls).toHaveLength(2)
    expect(JSON.parse(String(deliveryCall?.[1]?.body))).not.toHaveProperty('deliveryIndex')
    const exportIds = documentExportCalls.map(([, init]) => JSON.parse(String(init?.body)).exportId)
    expect([...new Set(exportIds)]).toHaveLength(1)
    expect(exportIds[0]).toMatch(/^[a-zA-Z0-9_-]{16,120}$/)

    expect(screen.getByLabelText('原文识别')).toHaveValue('')
    expect(screen.getByLabelText('产品')).toHaveValue('')
    expect(screen.getByLabelText('提货仓')).toHaveValue('')
    expect(screen.getByPlaceholderText('车号')).toHaveValue('')
    expect(screen.getByPlaceholderText('司机')).toHaveValue('')
    expect(screen.getByRole('button', { name: '制单导出' })).toBeDisabled()
  })

  it('downloads one pickup PDF and five indexed delivery PDFs for five distinct vehicle inputs', async () => {
    const downloadedFilenames: string[] = []
    const showDirectoryPicker = vi.fn()
    vi.stubGlobal('showDirectoryPicker', showDirectoryPicker)
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const element = document.createElementNS('http://www.w3.org/1999/xhtml', tagName) as HTMLElement

      if (tagName.toLowerCase() === 'a') {
        Object.defineProperty(element, 'click', {
          value: () => downloadedFilenames.push((element as HTMLAnchorElement).download),
        })
      }

      return element
    }) as typeof document.createElement)
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    for (let vehicleIndex = 2; vehicleIndex <= 5; vehicleIndex += 1) {
      await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    }
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    await userEvent.clear(screen.getByLabelText('提货仓'))
    await userEvent.type(screen.getByLabelText('提货仓'), '天津')
    expect(screen.queryByLabelText('产品')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('第1车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1000件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-苏州
接收人：苏州收货人
收货电话：13900000002
收货地址：苏州市冷链园
客户收货时间：下午收货
车号：鲁BH3060
车型：13米箱车
装运数量：875件
司机姓名：王强
电话：18663574696
身份证：371522198510295117
批次：20260103 80 袋；20260104 76 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第3车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-南京
接收人：南京收货人
收货电话：13900000003
收货地址：南京市冷链园3号库
客户收货时间：上午十点
车号：苏C3061
车型：9.6米厢式车
装运数量：760件
司机姓名：张伟
电话：13800000003
身份证：320102199001011233
批次：20260105 72 袋；20260106 68 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第4车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-杭州
接收人：杭州收货人
收货电话：13900000004
收货地址：杭州市冷链园4号库
客户收货时间：下午一点
车号：浙D3062
车型：13米高栏车
装运数量：645件
司机姓名：赵磊
电话：13800000004
身份证：330102199001011234
批次：20260107 64 袋；20260108 60 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第5车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-合肥
接收人：合肥收货人
收货电话：13900000005
收货地址：合肥市冷链园5号库
客户收货时间：下午三点
车号：皖E3063
车型：17.5米平板车
装运数量：530件
司机姓名：陈浩
电话：13800000005
身份证：340102199001011235
批次：20260109 56 袋；20260110 52 袋`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(5)
    })
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    expect(container.querySelector('.paper-sheet.pickup-sheet')).toBeInTheDocument()
    const topRight = container.querySelector('.draft-top__right') as HTMLElement
    const lineEditor = within(topRight).getByRole('region', { name: '产品和运输信息' })
    expect(lineEditor).toHaveTextContent('徐州')
    expect(lineEditor).toHaveTextContent('苏州')
    expect(lineEditor).toHaveTextContent('南京')
    expect(lineEditor).toHaveTextContent('杭州')
    expect(lineEditor).toHaveTextContent('合肥')
    expect(lineEditor).toHaveTextContent('鲁BH3059')
    expect(lineEditor).toHaveTextContent('起酥油（维艺起酥油）')
    expect(lineEditor).toHaveTextContent('苏州')

    const deliveryVehicleNumbers = ['鲁BH3059', '鲁BH3060', '苏C3061', '浙D3062', '皖E3063']
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)

      if (url.includes('/api/document-export/pdf/')) {
        const body = JSON.parse(String(init?.body)) as { deliveryIndex?: number }
        const isPickup = url.endsWith('/pickup')
        const filename = isPickup
          ? '提货单-五车验收.pdf'
          : `送货单-车${Number(body.deliveryIndex) + 1}-${deliveryVehicleNumbers[Number(body.deliveryIndex)]}.pdf`

        return new Response('%PDF-1.4 test', {
          status: 200,
          headers: {
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
            ...(typeof body.deliveryIndex === 'number'
              ? { 'X-Formdesk-Delivery-Index': String(body.deliveryIndex) }
              : {}),
          },
        })
      }

      return new Response('{}', { status: 200 })
    })

    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))

    await waitFor(() => {
      const deliveryCalls = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))
      expect(deliveryCalls).toHaveLength(5)
    })

    const pickupCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith('/api/document-export/pdf/pickup'))
    const deliveryCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))
    const deliveryBodies = deliveryCalls.map(([, init]) => JSON.parse(String(init?.body)))

    expect(pickupCalls).toHaveLength(1)
    expect(deliveryBodies.map((body) => body.deliveryIndex)).toEqual([0, 1, 2, 3, 4])
    expect(showDirectoryPicker).not.toHaveBeenCalled()
    expect(downloadedFilenames).toEqual([
      '提货单-五车验收.pdf',
      '送货单-车1-鲁BH3059.pdf',
      '送货单-车2-鲁BH3060.pdf',
      '送货单-车3-苏C3061.pdf',
      '送货单-车4-浙D3062.pdf',
      '送货单-车5-皖E3063.pdf',
    ])
    expect(
      vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/document-export/pdf-bundle')),
    ).toBe(false)
  })

  it('stops multi-vehicle export and preserves the draft when a delivery response lacks its vehicle index', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    await userEvent.clear(screen.getByLabelText('提货仓'))
    await userEvent.type(screen.getByLabelText('提货仓'), '天津')

    fireEvent.change(screen.getByLabelText('第1车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1000件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-苏州
车号：鲁BH3060
车型：13米箱车
装运数量：875件
司机姓名：王强
电话：18663574696
身份证：371522198510295117
批次：20260103 80 袋；20260104 76 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第3车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-南京
车号：鲁BH3061
车型：9.6米箱车
装运数量：600件
司机姓名：张伟
电话：13800000003
身份证：320102199001011234
批次：20260105 72 袋；20260106 68 袋`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(3)
    })
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')

    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/document-export/pdf/delivery')) {
        const deliveryIndex = JSON.parse(String(init?.body)).deliveryIndex
        return new Response('{}', {
          status: 200,
          headers: deliveryIndex === 1 ? {} : { 'X-Formdesk-Delivery-Index': String(deliveryIndex) },
        })
      }

      return new Response('{}', { status: 200 })
    })

    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))

    await waitFor(() => {
      expect(screen.getByText(/服务端版本过旧或不支持多车送货单导出/)).toBeInTheDocument()
    })

    const deliveryCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))

    expect(deliveryCalls.map(([, init]) => JSON.parse(String(init?.body)).deliveryIndex)).toEqual([0, 1])
    expect(screen.getByLabelText('客户')).toHaveValue('customer-tastient')
    expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
    expect(screen.getByLabelText('提货仓')).toHaveValue('天津')
    expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled()
    expect(screen.queryByText(/份 PDF 已导出/)).not.toBeInTheDocument()
  })

  it('splits shared-delivery multi-vehicle details into separate delivery previews', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    await userEvent.clear(screen.getByLabelText('提货仓'))
    await userEvent.type(screen.getByLabelText('提货仓'), '重庆')
    await userEvent.clear(screen.getByLabelText('收货仓'))
    await userEvent.type(screen.getByLabelText('收货仓'), '西安')
    await userEvent.clear(screen.getByLabelText('收货人'))
    await userEvent.type(screen.getByLabelText('收货人'), '刘亚彬')
    await userEvent.clear(screen.getByLabelText('收货电话'))
    await userEvent.type(screen.getByLabelText('收货电话'), '13592511662')

    fireEvent.change(screen.getByLabelText('第1车原文识别'), {
      target: {
        value: `提货日期：2026/06/13
车号：陕B3217挂
车型：13米高栏
目的地：宝鸡
接收人：第一车原接收人
装运数量：1500件
司机姓名：温永杰
电话：13514729809
批次：20260101 100 袋；20260102 94 袋
备注：随货coa`,
      },
    })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), {
      target: {
        value: `提货日期：2026/06/13
车号：豫K02272
车型：6.8米高栏
目的地：渭南
接收人：第二车原接收人
装运数量：700件
司机姓名：崔斯睿
电话：15503919013
批次：20260103 80 袋；20260104 76 袋
备注：随货coa`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(2)
    })
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')

    const deliverySheets = Array.from(container.querySelectorAll('.paper-sheet.delivery-sheet'))

    expect(deliverySheets[0]).toHaveTextContent('1500')
    expect(deliverySheets[0]).toHaveTextContent('批次')
    expect(deliverySheets[0]).toHaveTextContent('20260101 100 袋 20260102 94 袋')
    expect(deliverySheets[0]).not.toHaveTextContent('20260103 80 袋')
    expect(within(deliverySheets[0] as HTMLElement).getByRole('button', { name: /送货单第1行批次/ }).textContent).toBe(
      '20260101 100 袋\n20260102 94 袋',
    )
    expect(deliverySheets[0]).toHaveTextContent(/陕B3217挂|13米高栏|温永杰|13514729809/)
    expect(deliverySheets[0]).not.toHaveTextContent(/豫K02272|6.8米高栏|崔斯睿|15503919013/)
    expect(deliverySheets[1]).toHaveTextContent('700')
    expect(deliverySheets[1]).toHaveTextContent('批次')
    expect(deliverySheets[1]).toHaveTextContent('20260103 80 袋 20260104 76 袋')
    expect(deliverySheets[1]).not.toHaveTextContent('20260101 100 袋')
    expect(within(deliverySheets[1] as HTMLElement).getByRole('button', { name: /送货单第1行批次/ }).textContent).toBe(
      '20260103 80 袋\n20260104 76 袋',
    )
    expect(deliverySheets[1]).toHaveTextContent(/豫K02272|6.8米高栏|崔斯睿|15503919013/)
    expect(deliverySheets[1]).not.toHaveTextContent(/陕B3217挂|13米高栏|温永杰|13514729809/)

    const secondDelivery = within(deliverySheets[1] as HTMLElement)
    await userEvent.click(secondDelivery.getByRole('button', { name: '收货人：第二车原接收人' }))
    const secondReceiver = secondDelivery.getByRole('textbox', { name: '快速填写-收货人' })
    expect(secondReceiver).toHaveValue('第二车原接收人')
    await userEvent.clear(secondReceiver)
    await userEvent.type(secondReceiver, '第二车收货人')
    await userEvent.tab()

    expect(deliverySheets[0]).toHaveTextContent('第一车原接收人')
    expect(deliverySheets[0]).not.toHaveTextContent('第二车收货人')
    expect(deliverySheets[1]).toHaveTextContent('第二车收货人')

    await userEvent.click(secondDelivery.getByRole('button', { name: '发货日期：2026/06/13' }))
    const secondShippingDate = secondDelivery.getByLabelText('快速填写-发货日期')
    await userEvent.click(secondShippingDate)
    await userEvent.click(screen.getByRole('button', { name: '选择 2026-06-20' }))

    await waitFor(() => {
      expect(within(deliverySheets[0] as HTMLElement).getByRole('button', { name: '发货日期：2026/06/20' })).toBeInTheDocument()
      expect(secondDelivery.getByRole('button', { name: '发货日期：2026/06/20' })).toBeInTheDocument()
    })

    await userEvent.click(screen.getByRole('button', { name: '放大送货单预览：第2份 · 渭南' }))
    const expandedSecondDelivery = within(screen.getByRole('dialog', { name: '送货单放大审阅：第2份 · 渭南' }))
    expect(expandedSecondDelivery.getByRole('button', { name: '发货日期：2026/06/20' })).toBeInTheDocument()
    await userEvent.click(expandedSecondDelivery.getByRole('button', { name: '关闭放大预览' }))

    await userEvent.click(secondDelivery.getByRole('button', { name: '目的地城市：渭南' }))
    const secondDestination = secondDelivery.getByRole('textbox', { name: '快速填写-目的地城市' })
    expect(secondDestination).toHaveValue('渭南')
    await userEvent.clear(secondDestination)
    await userEvent.type(secondDestination, '咸阳')
    await userEvent.tab()

    expect(deliverySheets[0]).toHaveTextContent('目的地城市宝鸡')
    expect(deliverySheets[0]).not.toHaveTextContent('目的地城市咸阳')
    expect(deliverySheets[1]).toHaveTextContent('目的地城市咸阳')
  })

  it('adjusts arrival date from the pickup date offset controls and reverse-syncs manual edits', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.clear(screen.getByLabelText('提货日期'))
    await userEvent.type(screen.getByLabelText('提货日期'), '2026-04-02')

    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-04-03')
    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(1)

    await userEvent.click(screen.getByRole('button', { name: '到货日期减少一天' }))

    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(0)
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-04-02')

    await userEvent.click(screen.getByRole('button', { name: '到货日期增加一天' }))
    await userEvent.click(screen.getByRole('button', { name: '到货日期增加一天' }))

    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(2)
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-04-04')

    await userEvent.clear(screen.getByLabelText('到货日期'))
    await userEvent.type(screen.getByLabelText('到货日期'), '2026-04-05')

    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(3)
  })

  it('copies the single-vehicle raw input template from the recognition panel', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByRole('button', { name: '单车模式' })).toHaveAttribute('aria-pressed', 'true')
    const rawInput = screen.getByLabelText('原文识别')
    expect(rawInput).toHaveValue('')
    expect(rawInput).toHaveAttribute('placeholder', `提货日期：2026/09/01
起止地：青岛-徐州
车号：京A12345
车型：9.6米厢式车
产品：维艺起酥油
装运数量：194件
司机姓名：张三
电话：13900000001
身份证：110101199001010012
批次：20260101 100袋；20260102 94袋

备注：随货 COA
本车实装194件，需要换纸箱2个`)
    await userEvent.click(screen.getByRole('button', { name: '复制模板' }))

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`提货日期：
起止地：
车号：
车型：
产品：
装运数量：
司机姓名：
电话：
身份证：
批次：；

备注：随货 COA
本车实装*件，需要换纸箱*个`)
    expect(rawInput).toHaveValue('')
    expect(screen.getByText('模板已复制。')).toBeInTheDocument()
  })

  it('keeps the raw-input example as placeholder-only guidance', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const rawInput = screen.getByLabelText('原文识别')
    const placeholder = rawInput.getAttribute('placeholder')

    expect(placeholder).toContain('起止地：青岛-徐州')
    expect(placeholder).toContain('批次：20260101 100袋；20260102 94袋')
    expect(placeholder).not.toContain('运价：')
    expect(rawInput).toHaveValue('')

    await userEvent.type(rawInput, '提货日期：2026/09/02')
    expect(rawInput).toHaveValue('提货日期：2026/09/02')

    await userEvent.clear(rawInput)
    expect(rawInput).toHaveValue('')
    expect(rawInput).toHaveAttribute('placeholder', placeholder)
  })

  it('shows all multi-vehicle recognition slots before vehicles are added on the right', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    expect(screen.getByRole('button', { name: '多车模式' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByLabelText('原文识别')).not.toBeInTheDocument()
    expect(screen.getAllByLabelText(/第\d车原文识别/)).toHaveLength(5)
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    expect(screen.getAllByLabelText(/第\d车原文识别/)).toHaveLength(5)
    expect(screen.getByLabelText('第2车车号')).toBeInTheDocument()
    expect(screen.queryByLabelText('第1车识别结果')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选择第1车产品' })).not.toBeInTheDocument()
    expect(container.querySelector('.draft-top__right')).toContainElement(
      screen.getByRole('heading', { name: '产品和运输信息' }),
    )
    for (const textarea of screen.getAllByLabelText(/第\d车原文识别/)) {
      const placeholder = textarea.getAttribute('placeholder') ?? ''
      expect(placeholder).toContain('提货日期：2026/09/01')
      expect(placeholder).toContain('起止地：青岛-徐州')
      expect(placeholder).toContain('批次：20260101 100袋；20260102 94袋')
      expect(placeholder).not.toContain('运价：')
      expect(placeholder).toContain('产品：维艺起酥油')
    }

    await userEvent.click(screen.getByRole('button', { name: '复制模板' }))

    const copiedTemplate = vi.mocked(navigator.clipboard.writeText).mock.calls.at(-1)?.[0] ?? ''
    expect(copiedTemplate).toContain('提货日期：')
    expect(copiedTemplate).toContain('起止地：')
    expect(copiedTemplate).toContain('车号：')
    expect(copiedTemplate).toContain('装运数量：')
    expect(copiedTemplate).toContain('批次：；')
    expect(copiedTemplate).not.toContain('运价：')
    expect(copiedTemplate).toContain('产品：')
    expect(copiedTemplate).not.toContain('客户：')
    expect(copiedTemplate).not.toContain('送达仓：')
    expect(copiedTemplate).not.toContain('接收人：')

    const removeVehicleButtons = screen.getAllByRole('button', { name: '删除车辆' })
    expect(removeVehicleButtons[1]).toHaveClass('danger-button')
    await userEvent.click(removeVehicleButtons[1])
    await userEvent.click(screen.getByRole('button', { name: '单车模式' }))

    expect(screen.getByLabelText('原文识别')).toHaveValue('')
  })

  it('compacts a later multi-vehicle recognition slot into the first parsed vehicle without losing its raw text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    fireEvent.change(screen.getByLabelText('第3车原文识别'), {
      target: { value: '车号：沪A30003\n装运数量：100件' },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A30003')
    expect(screen.getByLabelText('第1车原文识别')).toHaveValue('车号：沪A30003\n装运数量：100件')
  })

  it('recognizes actual loaded packages as pickup values and keeps shipment quantity for delivery', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `提货日期：4月2日
起止地：青岛-徐州
装运数量：1875件
本车实装1800件，需要换纸箱75个`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getAllByPlaceholderText('提货件数')[0]).toHaveValue('1800')
    expect(screen.getAllByPlaceholderText('送货件数')[0]).toHaveValue('1875')
    expect(screen.getAllByPlaceholderText('提货吨数')[0]).toHaveValue('28.8吨')
    expect(screen.getAllByPlaceholderText('送货吨数')[0]).toHaveValue('30吨')
    expect(container.querySelector('.pickup-sheet')).toHaveTextContent('28.8吨')
    expect(container.querySelector('.pickup-sheet')).toHaveTextContent('1800 箱')
    expect(container.querySelector('.delivery-sheet__detail')).toHaveTextContent('30吨')
    expect(container.querySelector('.delivery-sheet__detail')).toHaveTextContent('1875')
  })

  it('falls back to legacy copy when the Clipboard API is unavailable', async () => {
    const execCommand = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand,
    })
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: undefined,
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '复制模板' }))

    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(screen.getByText('模板已复制。')).toBeInTheDocument()
  })

  it('syncs pickup date with delivery shipping date and calculates tonnage by product specification', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    await userEvent.clear(screen.getAllByPlaceholderText('提货件数')[0])
    await userEvent.type(screen.getAllByPlaceholderText('提货件数')[0], '1875')

    expect(screen.getAllByPlaceholderText('提货吨数')[0]).toHaveValue('30吨')

    await userEvent.clear(screen.getByLabelText('提货日期'))
    await userEvent.type(screen.getByLabelText('提货日期'), '2026-04-02')

    expect(screen.getByLabelText('提货日期')).toHaveValue('2026-04-02')
    expect(container.querySelector('.delivery-sheet__meta--dispatch')).toHaveTextContent('2026/04/02')
  })

  it('shows only the current FormDesk profile and lets the account update its own signature', async () => {
    const accountBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        signatureImage: 'data:image/png;base64,junyu-signature',
        customerIds: ['customer-tastient', 'customer-fresh'],
      },
    }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(accountBootstrap), { status: 200 })
      }

      if (url.endsWith('/api/account/signature') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))

        return new Response(
          JSON.stringify({
            ...accountBootstrap,
            currentUser: {
              ...accountBootstrap.currentUser,
              signatureImage: body.signatureImage,
            },
            authenticatedUser: {
              ...accountBootstrap.currentUser,
              signatureImage: body.signatureImage,
            },
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: init?.method === 'GET' ? 404 : 200 })
    })
    const fetchMock = vi.mocked(fetch)
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(container.querySelector('.sidebar-account-nav')).toContainElement(
      screen.getByRole('button', { name: '账号' }),
    )

    await userEvent.click(screen.getByRole('button', { name: '账号' }))

    expect(await screen.findByRole('heading', { name: '账号' })).toHaveClass('sr-only')
    expect(container.querySelector('.workspace-header__description')).not.toBeInTheDocument()
    expect(container.querySelector('.accounts-layout')).toHaveClass('accounts-layout--single')
    expect(screen.getByRole('heading', { name: '当前账号' })).toBeInTheDocument()
    expect(screen.getAllByText(accountBootstrap.currentUser.username).length).toBeGreaterThan(0)
    expect(within(container.querySelector('.accounts-layout') as HTMLElement).getByText('管理员')).toBeInTheDocument()
    expect(screen.getByText(/塔斯汀/)).toBeInTheDocument()
    expect(screen.getByText(/鲜生活/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '当前账号签名' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑账号/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /修改密码/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重置初始密码/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /模拟账号/i })).not.toBeInTheDocument()

    expect(screen.getByRole('button', { name: '移除签名' })).toHaveClass('danger-button')
    await userEvent.click(screen.getByRole('button', { name: '移除签名' }))
    await userEvent.click(screen.getByRole('button', { name: '保存签名' }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/formdesk/api/account/signature',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ signatureImage: '' }),
      }),
    )
    expect(fetchMock).not.toHaveBeenCalledWith('/trada/formdesk/api/users', expect.anything())
  })

  it('lets non-admin users view their own FormDesk profile without account management controls', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              id: 'user-jessie',
              username: 'jessie',
              role: 'user',
              name: 'Jessie',
              phone: '',
              customerIds: ['customer-tastient'],
              createdAt: '',
              updatedAt: '',
            },
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: init?.method === 'GET' ? 403 : 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '账号' }))

    expect(await screen.findByRole('heading', { name: '账号' })).toBeInTheDocument()
    expect(screen.getAllByText('Jessie').length).toBeGreaterThan(0)
    expect(screen.getByText('普通用户', { selector: 'dd' })).toBeInTheDocument()
    expect(screen.getByText(/塔斯汀/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /创建账号/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /修改密码/i })).not.toBeInTheDocument()
  })

  it('exposes manual cargo additions and synchronized multi-line controls in both panels', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    const cargoPanel = screen.getByRole('region', { name: '产品和运输信息' })

    expect(screen.queryByRole('button', { name: '添加车辆' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(recognitionPanel).queryByRole('button', { name: '添加货物填写框' })).not.toBeInTheDocument()
    expect(within(cargoPanel).getByRole('button', { name: '添加货物' })).toBeInTheDocument()

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))

    expect(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' })).toBeInTheDocument()
    expect(within(cargoPanel).getByRole('button', { name: '添加货物' })).toBeInTheDocument()

    await userEvent.click(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' }))
    expect(screen.getAllByLabelText(/第1车货物\d+批次/)).toHaveLength(2)
    expect(screen.getByLabelText('第1车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.queryAllByLabelText(/第1车货物\d+车号/)).toHaveLength(0)

    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    expect(screen.getAllByLabelText(/第1车货物\d+批次/)).toHaveLength(3)
    expect(screen.getByLabelText('第1车货物3原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    expect(screen.getByRole('button', { name: '添加车辆' })).toBeInTheDocument()
    expect(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(recognitionPanel).queryByRole('button', { name: '添加货物填写框' })).not.toBeInTheDocument()

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    const multiVehicleCargoButtons = within(recognitionPanel).getAllByRole('button', { name: '添加货物填写框' })
    expect(multiVehicleCargoButtons.length).toBeGreaterThan(1)
    await userEvent.click(multiVehicleCargoButtons[1])
    expect(screen.getByLabelText('第2车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByLabelText('第2车货物2产品')).toBeInTheDocument()
  })

  it('adds a manual second product after partial recognition without losing the first cargo or vehicle', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    fireEvent.change(screen.getByLabelText('原文识别'), {
      target: { value: '车号：沪A10001\n司机姓名：张三\n产品：起酥油\n装运数量：194件\n批次：FIRST-001' },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
    const firstProduct = (screen.getByLabelText('第1车货物1产品') as HTMLElement).textContent
    fireEvent.change(screen.getByLabelText('第1车货物1提货件数'), { target: { value: '195' } })
    const cargoPanel = screen.getByRole('region', { name: '产品和运输信息' })
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))

    expect(screen.getAllByRole('button', { name: '关闭多行模式' })).toHaveLength(2)
    expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A10001')
    expect(screen.getByLabelText('第1车司机')).toHaveValue('张三')
    expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent(firstProduct || '')
    expect(screen.getByLabelText('第1车货物1提货件数')).toHaveValue('195')
    expect(screen.getByLabelText('第1车货物1批次')).toHaveValue('FIRST-001')
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue('车号：沪A10001\n司机姓名：张三')
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue('产品：起酥油\n装运数量：194件\n批次：FIRST-001')
    expect(screen.getByLabelText('第1车货物2提货件数')).toHaveValue('')
    expect(screen.getByLabelText('第1车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    fireEvent.change(screen.getByLabelText('第1车货物2提货件数'), { target: { value: '20' } })
    expect(screen.getByLabelText('第1车货物2提货件数')).toHaveValue('20')
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '关闭多行模式' }))
    expect(screen.getAllByRole('button', { name: '开启多行模式' })).toHaveLength(2)
    expect(screen.getByLabelText('第1车货物2提货件数')).toHaveValue('20')
    for (let count = 2; count < 5; count += 1) {
      await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    }
    expect(screen.getAllByLabelText(/第1车货物\d+提货件数/)).toHaveLength(5)
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    expect(screen.getByText('最多可维护 5 条货物，请先删除不需要的货物。')).toBeInTheDocument()
    expect(screen.getAllByLabelText(/第1车货物\d+提货件数/)).toHaveLength(5)
    expect(screen.getByLabelText('第1车货物1提货件数')).toHaveValue('195')
    expect(screen.getByLabelText('第1车货物2提货件数')).toHaveValue('20')
  })

  it('puts fill-in templates in multi-line boxes and copies each box separately', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const headerCopyButton = screen.getByRole('button', { name: '复制模板' })
    expect(headerCopyButton.parentElement).toHaveClass('recognition-action-stack')

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))

    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    expect(within(recognitionPanel).queryByRole('button', { name: '复制模板' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue(VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveAttribute(
      'placeholder',
      VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST,
    )
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveAttribute(
      'placeholder',
      CARGO_RAW_INPUT_TEMPLATE_FOR_TEST,
    )

    await userEvent.click(screen.getByRole('button', { name: '复制第1车车辆信息模板' }))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST)

    await userEvent.click(screen.getByRole('button', { name: '复制第1车货物1模板' }))
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls.at(-1)?.[0]).toBe(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)

    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: { value: '车号：沪A10001\n司机姓名：张三' },
    })
    await userEvent.click(screen.getByRole('button', { name: '复制第1车车辆信息模板' }))
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls.at(-1)?.[0]).toBe(
      '车号：沪A10001\n司机姓名：张三',
    )

    await userEvent.click(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' }))
    expect(screen.getByLabelText('第1车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByRole('button', { name: '复制第1车货物2模板' })).toBeInTheDocument()

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' }))
    expect(screen.getByRole('button', { name: '复制模板' }).parentElement).toHaveClass('recognition-action-stack')
    expect(screen.getByLabelText('原文识别')).toHaveValue('车号：沪A10001\n司机姓名：张三')
  })

  it('does not treat unfilled multi-line templates as pasted recognition text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByText('请先粘贴原始信息。')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue(VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' }))
    expect(screen.getByLabelText('原文识别')).toHaveValue('')
    expect(screen.getByRole('button', { name: '复制模板' })).toBeInTheDocument()
  })

  it('writes right-side product selections into the matching raw input without replacing manual text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const firstRawInput = screen.getByLabelText('原文识别')
    fireEvent.change(firstRawInput, {
      target: { value: '提货日期：2026/09/02\n车号：沪A10001\n产品：旧产品\n批次：MANUAL-001' },
    })

    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    expect(firstRawInput).toHaveValue(
      '提货日期：2026/09/02\n车号：沪A10001\n产品：维艺起酥油\n批次：MANUAL-001',
    )

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    await userEvent.click(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' }))
    const secondRawInput = screen.getByLabelText('第1车货物2原文识别')
    fireEvent.change(secondRawInput, { target: { value: '批次：MANUAL-002' } })

    selectChoice(screen.getByLabelText('第1车货物2产品'), 'product-butter')

    expect(secondRawInput).toHaveValue('批次：MANUAL-002\n产品：维艺起酥油')
  })

  it('keeps vehicle information separate from cargo raw inputs in multi-line mode', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const combinedRawInput = screen.getByLabelText('原文识别')
    const vehicleText = '提货日期：2026/09/02\n车号：沪A10001\n车型：9.6米厢式车\n司机姓名：张三\n电话：13800000001'
    const cargoText = '产品：旧产品\n装运数量：100件\n批次：MANUAL-001'
    fireEvent.change(combinedRawInput, {
      target: {
        value: '提货日期：2026/09/02\n车号：沪A10001\n车型：9.6米厢式车\n产品：旧产品\n装运数量：100件\n司机姓名：张三\n电话：13800000001\n批次：MANUAL-001',
      },
    })

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    const vehicleRawInput = screen.getByLabelText('第1车车辆信息原文识别')
    const firstCargoRawInput = screen.getByLabelText('第1车货物1原文识别')

    expect(vehicleRawInput).toHaveValue(vehicleText)
    expect(firstCargoRawInput).toHaveValue(cargoText)

    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    expect(vehicleRawInput).toHaveValue(vehicleText)
    expect(firstCargoRawInput).toHaveValue(
      '产品：维艺起酥油\n装运数量：100件\n批次：MANUAL-001',
    )
    expect((vehicleRawInput as HTMLTextAreaElement).value).not.toContain('产品：')
    expect((firstCargoRawInput as HTMLTextAreaElement).value).not.toContain('车号：')

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' }))
    expect(screen.getByLabelText('原文识别')).toHaveValue(
      `${vehicleText}\n\n产品：维艺起酥油\n装运数量：100件\n批次：MANUAL-001`,
    )
  })

  it('keeps each multi-vehicle raw input attached to its own cargo during recognition', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))

    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: { value: '车号：沪A10001\n司机姓名：张三' },
    })
    fireEvent.change(screen.getByLabelText('第1车货物1原文识别'), {
      target: { value: '产品：起酥油\n装运数量：100件\n批次：A-001' },
    })
    fireEvent.change(screen.getByLabelText('第2车车辆信息原文识别'), {
      target: { value: '车号：苏B20002\n司机姓名：李四' },
    })
    fireEvent.change(screen.getByLabelText('第2车货物1原文识别'), {
      target: { value: '产品：起酥油\n装运数量：80件\n批次：B-001' },
    })

    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A10001')
    expect(screen.getByLabelText('第1车货物1送货件数')).toHaveValue('100')
    await userEvent.click(screen.getByRole('button', { name: '展开第2车明细' }))
    expect(screen.getByLabelText('第2车车号')).toHaveValue('苏B20002')
    expect(screen.getByLabelText('第2车货物1送货件数')).toHaveValue('80')
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue('车号：沪A10001\n司机姓名：张三')
    expect(screen.getByLabelText('第2车车辆信息原文识别')).toHaveValue('车号：苏B20002\n司机姓名：李四')
  })

  it('preserves separate vehicle and cargo raw inputs after closing and reopening multi-line mode', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    await userEvent.click(within(recognitionPanel).getAllByRole('button', { name: '添加货物填写框' })[0])

    const expectedRawInputs = {
      vehicle1: '车号：沪A10001\n司机姓名：张三',
      vehicle1Cargo1: '产品：起酥油\n装运数量：100件\n批次：A-001',
      vehicle1Cargo2: '产品：奶油芝士\n装运数量：50件\n批次：A-002',
      vehicle2: '车号：苏B20002\n司机姓名：李四',
      vehicle2Cargo1: '产品：起酥油\n装运数量：80件\n批次：B-001',
    }
    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: { value: expectedRawInputs.vehicle1 },
    })
    fireEvent.change(screen.getByLabelText('第1车货物1原文识别'), {
      target: { value: expectedRawInputs.vehicle1Cargo1 },
    })
    fireEvent.change(screen.getByLabelText('第1车货物2原文识别'), {
      target: { value: expectedRawInputs.vehicle1Cargo2 },
    })
    fireEvent.change(screen.getByLabelText('第2车车辆信息原文识别'), {
      target: { value: expectedRawInputs.vehicle2 },
    })
    fireEvent.change(screen.getByLabelText('第2车货物1原文识别'), {
      target: { value: expectedRawInputs.vehicle2Cargo1 },
    })

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' }))
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))

    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue(expectedRawInputs.vehicle1)
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue(expectedRawInputs.vehicle1Cargo1)
    expect(screen.getByLabelText('第1车货物2原文识别')).toHaveValue(expectedRawInputs.vehicle1Cargo2)
    expect(screen.getByLabelText('第2车车辆信息原文识别')).toHaveValue(expectedRawInputs.vehicle2)
    expect(screen.getByLabelText('第2车货物1原文识别')).toHaveValue(expectedRawInputs.vehicle2Cargo1)
  })

  it('preserves vehicle raw text when the first cargo is removed', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: { value: '车号：沪A10001\n司机姓名：张三' },
    })
    fireEvent.change(screen.getByLabelText('第1车货物1原文识别'), {
      target: { value: '产品：起酥油\n批次：FIRST-001' },
    })
    const cargoPanel = screen.getByRole('region', { name: '产品和运输信息' })
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    fireEvent.change(screen.getByLabelText('第1车货物2原文识别'), {
      target: { value: '产品：起酥油\n批次：SECOND-002' },
    })

    const removeCargoButtons = within(cargoPanel).getAllByRole('button', { name: '删除货物' })
    expect(removeCargoButtons).toHaveLength(2)
    removeCargoButtons.forEach((button) => expect(button).toHaveClass('danger-button'))
    await userEvent.click(removeCargoButtons[0])

    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue('车号：沪A10001\n司机姓名：张三')
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue('产品：起酥油\n批次：SECOND-002')
    expect(screen.queryByLabelText('第1车货物2原文识别')).not.toBeInTheDocument()
  })

  it('does not hide an unrecognized vehicle raw input when switching back to single mode', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    fireEvent.change(screen.getByLabelText('第2车车辆信息原文识别'), {
      target: { value: '车号：苏B20002\n司机姓名：李四' },
    })

    await userEvent.click(screen.getByRole('button', { name: '单车模式' }))

    expect(screen.getByRole('button', { name: '多车模式' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('第2车车辆信息原文识别')).toHaveValue('车号：苏B20002\n司机姓名：李四')
    expect(screen.getByText('当前已有多辆车，请先删除多余车辆后再切换单车模式。')).toBeInTheDocument()
  })

  it('reuses an earlier freed vehicle slot for later cargo without reordering the remaining vehicles', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    for (let index = 0; index < 4; index += 1) {
      await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    }
    await userEvent.type(screen.getByLabelText('第5车车号'), '沪A50005')
    await userEvent.click(screen.getAllByRole('button', { name: '删除车辆' })[1])
    expect(screen.getByLabelText('第4车车号')).toHaveValue('沪A50005')

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getAllByRole('button', { name: '添加货物' }).at(-1) as HTMLElement)

    expect(screen.getByLabelText('第4车车号')).toHaveValue('沪A50005')
    expect(screen.getByLabelText('第4车货物2产品')).toBeInTheDocument()
    expect(screen.getByLabelText('第4车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
  })

  it('recognizes two cargo inputs into the same vehicle with independent products and quantities', async () => {
    const multiProductBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: [
          ...bootstrap.masterData.products,
          {
            id: 'product-cheese',
            officialName: '安佳奶油芝士',
            aliasName: '奶油芝士',
            specification: '12kg/箱',
            unit: '箱',
            requiresContract: true,
          },
        ],
      },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify(multiProductBootstrap), { status: 200 }))

    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' }))
    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: {
        value: `提货日期：2026/09/02
起止地：青岛-徐州
车号：沪A10001
司机姓名：张三`,
      },
    })
    fireEvent.change(screen.getByLabelText('第1车货物1原文识别'), {
      target: {
        value: `产品：起酥油
装运数量：100件
批次：BUTTER-001`,
      },
    })
    fireEvent.change(screen.getByLabelText('第1车货物2原文识别'), {
      target: {
        value: `产品：奶油芝士
装运数量：50件
批次：CHEESE-002`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
      expect(screen.getByLabelText('第1车货物2产品')).toHaveTextContent('安佳奶油芝士')
    })
    expect(screen.getByLabelText('第1车货物1送货件数')).toHaveValue('100')
    expect(screen.getByLabelText('第1车货物2送货件数')).toHaveValue('50')
    expect(screen.getByLabelText('第1车货物1批次')).toHaveValue('BUTTER-001')
    expect(screen.getByLabelText('第1车货物2批次')).toHaveValue('CHEESE-002')
    expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(1)
  })

  it('keeps an existing first cargo aligned when only the newly added cargo has recognition text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    fireEvent.change(screen.getByLabelText('第1车货物1送货件数'), { target: { value: '77' } })
    const cargoPanel = screen.getByRole('region', { name: '产品和运输信息' })
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    fireEvent.change(screen.getByLabelText('第1车货物2原文识别'), {
      target: { value: '产品：起酥油\n装运数量：50件\n批次：ONLY-SECOND' },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('第1车货物1送货件数')).toHaveValue('77')
    expect(screen.getByLabelText('第1车货物2送货件数')).toHaveValue('50')
    expect(screen.getByLabelText('第1车货物2批次')).toHaveValue('ONLY-SECOND')
  })

  it('keeps batch separators inside the same cargo cell and exposes draft tools through shared surfaces', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const batch = screen.getByLabelText('第1车货物1批次')
    expect(batch).toHaveAttribute('rows', '1')
    fireEvent.change(batch, { target: { value: '20260101 100袋；20260102 94袋;20260103 20袋' } })
    expect(batch).toHaveValue('20260101 100袋\n20260102 94袋\n20260103 20袋')
    expect(screen.getAllByLabelText(/第1车货物\d+批次/)).toHaveLength(1)

    const toolbar = screen.getByRole('group', { name: '制单工具' })
    const checkButton = within(toolbar).getByRole('button', { name: '制单检查' })
    const signingButton = within(toolbar).getByRole('button', { name: '签章设置' })
    expect(container.querySelector('.draft-floating-export')).toBeNull()
    expect(appStyles).not.toContain('draft-signing-panel--floating')
    expect(appStyles).not.toMatch(/\.draft-completion\s*\{[^}]*position:\s*fixed/)
    expect(appStyles).toMatch(/\.draft-completion__missing-badge\s*\{[\s\S]*border-radius:\s*999px[\s\S]*background:\s*var\(--color-danger\)/)
    expect(appStyles).toMatch(/\.cargo-row \.line-item__batch-input\s*\{[\s\S]*height:\s*var\(--control-height\)/)

    checkButton.focus()
    await userEvent.keyboard('{Enter}')
    const completion = screen.getByRole('dialog', { name: '制单完成度' })
    expect(within(toolbar).getByRole('status', { name: /缺少 \d+ 项必填信息/ })).toHaveTextContent(/^\d+$/)
    expect(within(completion).getByRole('button', { name: '定位第一个缺失字段' })).toHaveFocus()

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(checkButton).toHaveFocus())

    await userEvent.click(signingButton)
    expect(screen.getByRole('dialog', { name: '签章设置' })).toHaveTextContent('签章调整只用于当前草稿，并会随本次导出临时生成。')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(signingButton).toHaveFocus())
  })

  it('groups same-key cargo into one delivery preview while keeping different vehicles isolated', () => {
    const values = createBlankDraftValues(bootstrap, new Date('2026-04-29T00:00:00+08:00'))
    const line = values.lineItems[0]
    const resolved = resolveDocument(bootstrap, {
      ...values,
      lineItems: [
        { ...line, vehicleKey: 'vehicle-a', productId: 'product-butter', vehicleNumber: '沪A12345', driverName: '张三', pickupQuantity: '100', deliveryQuantity: '100', batch: '20260101 100袋' },
        { ...line, vehicleKey: 'vehicle-a', productId: 'product-butter', vehicleNumber: '沪A12345', driverName: '张三', pickupQuantity: '94', deliveryQuantity: '94', batch: '20260102 94袋' },
        { ...line, vehicleKey: 'vehicle-b', productId: 'product-butter', vehicleNumber: '苏B56789', driverName: '李四', pickupQuantity: '80', deliveryQuantity: '80', batch: '20260103 80袋' },
      ],
    })

    expect(resolved.deliveryDocuments).toHaveLength(2)
    expect(resolved.deliveryDocuments[0].lineItems.filter((item) => item.productId !== '')).toHaveLength(2)
    expect(resolved.deliveryDocuments[0].totalShipmentQuantity).toBe('194')
    expect(resolved.deliveryDocuments[1].vehicleNumber).toBe('苏B56789')
  })

  it('keeps separate vehicles in multi mode, blocks collapsing them to single mode, and assigns the next unique vehicle key', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    fireEvent.change(screen.getByLabelText('第1车原文识别'), { target: { value: '车号：沪A10001\n装运数量：100件' } })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), { target: { value: '车号：沪A10002\n装运数量：100件' } })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getAllByText(/第[12]车/).length).toBeGreaterThanOrEqual(2)
    await userEvent.click(screen.getByRole('button', { name: '展开第2车明细' }))
    selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-butter')
    expect(screen.getByLabelText('第2车原文识别')).toHaveValue(
      '车号：沪A10002\n装运数量：100件\n产品：维艺起酥油',
    )
    await userEvent.click(screen.getByRole('button', { name: '单车模式' }))
    expect(screen.getByRole('button', { name: '多车模式' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('当前已有多辆车，请先删除多余车辆后再切换单车模式。')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    expect(screen.getByLabelText('第3车车号')).toBeInTheDocument()
  })

  it('keeps vehicle delivery details and repeated-cargo fields separately labelled', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    expect(screen.getByLabelText('第1车身份证')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车提货备注')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车送达仓')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车收货人')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车收货电话')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车客户收货时间')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车收货地址')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车送货备注')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车货物1提货吨数')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车货物1送货吨数')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('第1车送达仓'), { target: { value: '西安二仓' } })
    fireEvent.change(screen.getByLabelText('第1车收货人'), { target: { value: '李收货' } })
    fireEvent.change(screen.getByLabelText('第1车收货电话'), { target: { value: '13800000008' } })
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加货物' }))
    await userEvent.click(screen.getAllByRole('button', { name: '删除货物' })[0])

    const delivery = container.querySelector('.paper-sheet.delivery-sheet') as HTMLElement
    expect(within(delivery).getByRole('button', { name: '送达仓：西安二仓' })).toBeInTheDocument()
    expect(within(delivery).getByRole('button', { name: '收货人：李收货' })).toBeInTheDocument()
    expect(within(delivery).getByRole('button', { name: '收货电话：13800000008' })).toBeInTheDocument()
  })

  it('keeps multi-vehicle products local to each cargo without creating vehicles from empty rows', async () => {
    const multiProductBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: [
          ...bootstrap.masterData.products,
          {
            id: 'product-oil',
            officialName: '特级食用油',
            aliasName: '食用油',
            specification: '20L/桶',
            unit: '桶',
            requiresContract: true,
          },
        ],
      },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify(multiProductBootstrap), { status: 200 }))

    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    expect(screen.queryByLabelText('产品')).not.toBeInTheDocument()
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
    })
    expect(screen.queryByLabelText('第2车车号')).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('第1车车号'), '沪A10001')
    expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A10001')

    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    await userEvent.type(screen.getByLabelText('第2车车号'), '沪A20002')
    expect(screen.getByLabelText('第2车车号')).toHaveValue('沪A20002')
    selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-oil')
    await waitFor(() => {
      expect(screen.getByLabelText('第2车货物1产品')).toHaveTextContent('特级食用油')
      expect(screen.getByLabelText('第2车车号')).toHaveValue('沪A20002')
    })

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(2)
    })
    const deliverySheets = container.querySelectorAll('.paper-sheet.delivery-sheet')
    expect(deliverySheets).toHaveLength(2)
    expect(deliverySheets[0]).toHaveTextContent('维艺起酥油')
    expect(deliverySheets[1]).toHaveTextContent('特级食用油')
  })

  it('synchronizes shared same-vehicle delivery fields edited from the formal preview before export', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    fireEvent.change(screen.getByLabelText('第1车原文识别'), {
      target: {
        value: `客户：塔斯汀
合同编号：UP-2026-001
提货日期：2026/06/13
起止地：天津-苏州
车号：陕B3217挂
车型：13米高栏
装运数量：1500件
司机姓名：温永杰
电话：13514729809`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(1)
    })
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
    })

    const sharedVehicleInputs = [
      ['第1车送达仓', '原送达仓'],
      ['第1车收货人', '原接收人'],
      ['第1车收货电话', '13800000008'],
      ['第1车客户收货时间', '09:00-11:00'],
      ['第1车收货地址', '原收货地址'],
    ] as const
    for (const [label, value] of sharedVehicleInputs) {
      await userEvent.clear(screen.getByLabelText(label))
      await userEvent.type(screen.getByLabelText(label), value)
    }

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加货物' }))
    selectChoice(screen.getByLabelText('第1车货物2产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物2产品')).toHaveTextContent('维艺起酥油')
    })

    const deliveryPreview = within(container.querySelector('.paper-sheet.delivery-sheet') as HTMLElement)
    const previewChanges = [
      ['送达仓：原送达仓', '快速填写-送达仓', '新送达仓', '送达仓：新送达仓'],
      ['目的地城市：新送达仓', '快速填写-目的地城市', '新目的地', '目的地城市：新目的地'],
      ['收货人：原接收人', '快速填写-收货人', '新接收人', '收货人：新接收人'],
      ['收货电话：13800000008', '快速填写-收货电话', '13900000009', '收货电话：13900000009'],
      ['客户收货时间：09:00-11:00', '快速填写-客户收货时间', '14:00-16:00', '客户收货时间：14:00-16:00'],
      ['收货地址：原收货地址', '快速填写-收货地址', '新收货地址', '收货地址：新收货地址'],
    ] as const
    for (const [buttonName, editorLabel, value, updatedButtonName] of previewChanges) {
      await userEvent.click(deliveryPreview.getByRole('button', { name: buttonName }))
      const editor = deliveryPreview.getByLabelText(editorLabel)
      await userEvent.clear(editor)
      await userEvent.type(editor, value)
      await userEvent.tab()
      await waitFor(() => {
        expect(deliveryPreview.getByRole('button', { name: updatedButtonName })).toBeInTheDocument()
      })
    }

    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))).toBe(true)
    })

    const deliveryCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))
    const exportedDraft = JSON.parse(String(deliveryCall?.[1]?.body)).draft as DraftFormValues
    const sameVehicleCargoes = exportedDraft.lineItems.slice(0, 2)

    expect(sameVehicleCargoes).toHaveLength(2)
    expect(new Set(sameVehicleCargoes.map((lineItem) => lineItem.vehicleKey)).size).toBe(1)
    for (const lineItem of sameVehicleCargoes) {
      expect(lineItem).toMatchObject({
        destinationName: '新目的地',
        receiverWarehouseName: '新目的地',
        receiverName: '新接收人',
        receiverPhone: '13900000009',
        receiverAddress: '新收货地址',
        customerReceivingTime: '14:00-16:00',
      })
    }

    const resolvedExport = resolveDocument(bootstrap, exportedDraft)
    expect(resolvedExport.deliveryDocuments).toHaveLength(1)
    expect(resolvedExport.deliveryDocuments[0]).toMatchObject({
      destinationName: '新目的地',
      receiverWarehouseName: '新目的地',
      receiverName: '新接收人',
      receiverPhone: '13900000009',
      receiverAddress: '新收货地址',
      customerReceivingTime: '14:00-16:00',
    })
  })

  it('backfills single-draft delivery details into the first multi-vehicle group without replacing its overrides', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    await userEvent.type(screen.getByLabelText('原文识别'), `客户：塔斯汀
合同编号：UP-2026-001
提货日期：2026/06/13
车号：陕B3217挂
车型：13米高栏
装运数量：1500件
司机姓名：温永杰
电话：13514729809`)
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    const wholeDraftFields = [
      ['提货仓', '天津'],
      ['收货仓', '整单送达仓'],
      ['收货人', '整单接收人'],
      ['收货电话', '13800000008'],
      ['收货地址', '整单收货地址'],
      ['客户收货时间', '09:00-11:00'],
    ] as const
    for (const [label, value] of wholeDraftFields) {
      await userEvent.clear(screen.getByLabelText(label))
      await userEvent.type(screen.getByLabelText(label), value)
    }

    const deliveryPreview = within(container.querySelector('.paper-sheet.delivery-sheet') as HTMLElement)
    await userEvent.click(deliveryPreview.getByRole('button', { name: '收货人：整单接收人' }))
    const receiverEditor = deliveryPreview.getByLabelText('快速填写-收货人')
    await userEvent.clear(receiverEditor)
    await userEvent.type(receiverEditor, '首车接收人')
    await userEvent.tab()
    await waitFor(() => {
      expect(deliveryPreview.getByRole('button', { name: '收货人：首车接收人' })).toBeInTheDocument()
    })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    const firstVehicleVisibleFields = [
      ['第1车送达仓', '整单送达仓'],
      ['第1车收货人', '首车接收人'],
      ['第1车收货电话', '13800000008'],
      ['第1车客户收货时间', '09:00-11:00'],
      ['第1车收货地址', '整单收货地址'],
    ] as const
    for (const [label, value] of firstVehicleVisibleFields) {
      expect(screen.getByLabelText(label)).toHaveValue(value)
    }

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加货物' }))
    selectChoice(screen.getByLabelText('第1车货物2产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物2产品')).toHaveTextContent('维艺起酥油')
    })
    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))).toBe(true)
    })

    const deliveryCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))
    const exportedDraft = JSON.parse(String(deliveryCall?.[1]?.body)).draft as DraftFormValues
    const sameVehicleCargoes = exportedDraft.lineItems.slice(0, 2)
    const expectedSharedFields: Record<string, string> = {
      destinationName: '整单送达仓',
      receiverWarehouseName: '整单送达仓',
      receiverName: '首车接收人',
      receiverPhone: '13800000008',
      receiverAddress: '整单收货地址',
      customerReceivingTime: '09:00-11:00',
    }

    for (const lineItem of sameVehicleCargoes) {
      for (const [field, value] of Object.entries(expectedSharedFields)) {
        expect(lineItem[field as keyof DraftLineItem]).toBe(value)
      }
    }
  })

})
