import { render as renderWithProviders } from '@testing-library/react'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactElement } from 'react'
import { vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { readFormDeskAppStyles, readFormDeskSharedComponentStyles, readFormDeskSharedInputStyles } from './readAppStyles'
import type { BootstrapPayload } from '../../shared/types'
import { FORMDESK_TOAST_EVENT } from '../../src/components/toastEvents'

export const appStyles = readFormDeskAppStyles()
export const appSource = readFileSync(resolve(__dirname, '../../src/App.tsx'), 'utf8')
export const workspaceSources = [
  ['App.tsx', appSource],
  ...readdirSync(resolve(__dirname, '../../src/features'), { recursive: true })
    .filter((file): file is string => typeof file === 'string' && file.endsWith('.tsx') && !file.includes('.test.'))
    .map((file) => [file, readFileSync(resolve(__dirname, '../../src/features', file), 'utf8')]),
] as [string, string][]
export const workspaceSource = workspaceSources.map(([, source]) => source).join('\n')
export const appEntrySource = readFileSync(resolve(__dirname, '../../src/main.tsx'), 'utf8')
export const toastEventsSource = readFileSync(resolve(__dirname, '../../src/components/toastEvents.ts'), 'utf8')
export const documentPreviewSource = readFileSync(resolve(__dirname, '../../../../integrations/logisticsDocumentPreview/DocumentPreview.tsx'), 'utf8')
export const sharedShellStyles = readFileSync(resolve(__dirname, '../../../../../trada/design-system/src/styles/shell.css'), 'utf8')
export const sharedComponentStyles = readFormDeskSharedComponentStyles()
export const sharedInputStyles = readFormDeskSharedInputStyles()
export const sharedFloatingStyles = readFileSync(resolve(__dirname, '../../../../../trada/design-system/src/styles/floating.css'), 'utf8')
export const CARGO_RAW_INPUT_TEMPLATE_FOR_TEST = `产品：
装运数量：
批次：；

本车实装*件，需要换纸箱*个`
export const VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST = `提货日期：
起止地：
车号：
车型：
司机姓名：
电话：
身份证：

备注：随货 COA`

export function render(ui: ReactElement) {
  return renderWithProviders(
    <ToastProvider eventName={FORMDESK_TOAST_EVENT}>
      {ui}
    </ToastProvider>,
  )
}


export function createBootstrap(): BootstrapPayload {
  return {
  currentUser: {
    id: 'user-1',
    username: 'junyu',
    role: 'admin',
    name: '陈经理',
    phone: '13800000000',
    createdAt: '',
    updatedAt: '',
  },
  customerHeaderDefaults: { 'customer-tastient': { pickupServiceCompanyId: 'service-giverny', deliveryServiceCompanyId: 'service-giverny' } },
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
}

function createUsers() {
  return [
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
}

export function installAppTestMocks(bootstrap: BootstrapPayload) {
  const users = createUsers()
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

      if (url.includes('/api/folio-catalog') || url.endsWith('/api/draft-customer-catalog')) {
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
}
