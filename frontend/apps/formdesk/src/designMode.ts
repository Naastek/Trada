import type { BootstrapPayload, MasterDataResourceName, SigningPresetRecord, UserRecord } from '../shared/types'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

type DesignModeEnv = {
  DEV?: boolean
  VITE_DESIGN_MODE?: string
}

const now = '2026-06-18T09:00:00.000+08:00'
const transparentSvg = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http://www.w3.org/2000/svg%22%20width%3D%22160%22%20height%3D%2280%22%3E%3C/svg%3E'

const designBootstrap: BootstrapPayload = {
  currentUser: {
    id: 'DESIGN-FORMDESK-USER',
    username: 'design.formdesk',
    role: 'user',
    roleLabel: 'Design Mode',
    name: '设计模式制单员',
    phone: '13800000000',
    customerIds: ['DESIGN-FORMDESK-CUSTOMER'],
    createdAt: now,
    updatedAt: now,
  },
  masterData: {
    customers: [
      {
        id: 'DESIGN-FORMDESK-CUSTOMER',
        name: '设计模式客户有限公司',
        shortName: '设计客户',
        pickupServiceCompanyId: 'DESIGN-FORMDESK-SERVICE',
        deliveryServiceCompanyId: 'DESIGN-FORMDESK-SERVICE',
        folioId: 'DESIGN-FOLIO-PARTY',
        taxId: '91310000DESIGN',
        customerGroupName: '设计集团',
        roles: ['customer'],
        contactName: '设计联系人',
        contactPhone: '13800000003',
        folioStatus: 'active',
      },
    ],
    upstreamCompanies: [
      {
        id: 'DESIGN-FORMDESK-UPSTREAM',
        name: '设计模式上游食品有限公司',
        shortName: '设计上游',
      },
    ],
    serviceCompanies: [
      {
        id: 'DESIGN-FORMDESK-SERVICE',
        name: '设计模式供应链服务有限公司',
        shortName: '设计服务',
      },
    ],
    products: [
      {
        id: 'DESIGN-FORMDESK-PRODUCT',
        officialName: '设计模式冷冻鸡排',
        aliasName: '设计鸡排',
        specification: '10kg/箱',
        unit: '箱',
        requiresContract: true,
      },
    ],
    contracts: [
      {
        id: 'DESIGN-FORMDESK-UP-CONTRACT',
        customerId: 'DESIGN-FORMDESK-CUSTOMER',
        contractNumber: 'DESIGN-UP-2026-001',
        contractType: 'upstream',
        addedDate: '2026-06-01',
        description: '设计模式采购合同',
      },
      {
        id: 'DESIGN-FORMDESK-DOWN-CONTRACT',
        customerId: 'DESIGN-FORMDESK-CUSTOMER',
        contractNumber: 'DESIGN-DOWN-2026-001',
        contractType: 'downstream',
        addedDate: '2026-06-01',
        description: '设计模式销售合同',
      },
    ],
    warehouses: [
      {
        id: 'DESIGN-FORMDESK-WAREHOUSE',
        customerId: 'DESIGN-FORMDESK-CUSTOMER',
        destinationName: '设计港区',
        warehouseName: '设计模式收货仓',
        receiverName: '设计收货员',
        receiverPhone: '13800000001',
        receiverAddress: '设计省设计市设计区样张路 1 号',
      },
    ],
  },
  documentDefaults: {
    operatorName: '设计模式制单员',
    operatorPhone: '13800000000',
  },
  signingPresets: [
    {
      id: 'DESIGN-FORMDESK-STAMP',
      kind: 'stamp',
      name: '设计模式业务章',
      imageData: transparentSvg,
      serviceCompanyId: 'DESIGN-FORMDESK-SERVICE',
      isDefault: true,
      defaultLayers: {
        pickup: { x: 640, y: 850, width: 120, height: 120, rotation: 0 },
        delivery: { x: 640, y: 850, width: 120, height: 120, rotation: 0 },
      },
    },
  ],
}

const designUsers: UserRecord[] = [
  designBootstrap.currentUser,
  {
    id: 'DESIGN-FORMDESK-ADMIN',
    username: 'design.formdesk.admin',
    role: 'admin',
    roleLabel: '制单管理员',
    name: '设计模式管理员',
    phone: '13800000002',
    customerIds: ['DESIGN-FORMDESK-CUSTOMER'],
    createdAt: now,
    updatedAt: now,
  },
]

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ETag: '"design-formdesk-bootstrap"',
    },
  })
}

function blobResponse(body: string, type: string, headers: Record<string, string> = {}) {
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': type, ...headers },
  })
}

function requestPath(input: RequestInfo | URL) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const url = new URL(raw, 'http://127.0.0.1')
  const pathname = [
    [TRADA_API_BASE_PATHS.formdesk, '/api'],
    [TRADA_API_BASE_PATHS.passauth, '/passauth/api'],
    ['/formdesk/api', '/api'],
  ].reduce((currentPathname, [prefix, target]) => replaceApiPrefix(currentPathname, prefix, target), url.pathname)

  return `${pathname}${url.search}`
}

function replaceApiPrefix(pathname: string, prefix: string, target: string) {
  if (pathname === prefix) {
    return target
  }

  return pathname.startsWith(`${prefix}/`) ? `${target}${pathname.slice(prefix.length)}` : pathname
}

function resourceRows(resourceName: string) {
  if (!Object.prototype.hasOwnProperty.call(designBootstrap.masterData, resourceName)) {
    return []
  }

  return designBootstrap.masterData[resourceName as MasterDataResourceName]
}

export function isFormDeskDesignModeEnabled(env: DesignModeEnv) {
  return env.DEV === true && env.VITE_DESIGN_MODE === 'true'
}

export function createFormDeskDesignModeFetch(): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const path = requestPath(input)
    const { pathname } = new URL(path, 'http://127.0.0.1')
    const masterDataMatch = pathname.match(/^\/api\/master-data\/([^/]+)/)

    if (pathname === '/api/bootstrap') {
      return jsonResponse(designBootstrap)
    }

    if (pathname === '/api/folio/sync' && method === 'POST') {
      return jsonResponse({
        ok: true,
        counts: { parties: 1, ownEntities: 1, products: 1 },
      })
    }

    if (pathname === '/api/folio/catalog') {
      return jsonResponse({
        categories: [{ id: 'DESIGN-FOLIO-CATEGORY', name: '设计品类' }],
        customerGroups: [{ id: 'DESIGN-FOLIO-GROUP', name: '设计集团' }],
      })
    }

    if (pathname === '/api/folio/notices' && method === 'GET') {
      return jsonResponse({
        notices: [
          {
            id: 'DESIGN-FOLIO-NOTICE',
            resource: 'products',
            recordId: 'DESIGN-FORMDESK-PRODUCT',
            folioId: 'DESIGN-FOLIO-PRODUCT',
            eventType: 'deleted',
            title: '资料已删除',
            subjectLabel: 'FP-DESIGN · 设计模式冷冻鸡排',
            impactLines: ['品类：设计品类', '删除人待确认 · 时间待确认'],
            restorePayload: { kind: 'product', name: '设计模式冷冻鸡排', categoryId: 'DESIGN-FOLIO-CATEGORY' },
            createdAt: now,
            acknowledged: false,
          },
        ],
      })
    }

    if (pathname === '/api/folio/notices/DESIGN-FOLIO-NOTICE/ack' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (pathname === '/api/folio/notices/DESIGN-FOLIO-NOTICE/restore' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (pathname === '/api/folio/customers' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string }
      return jsonResponse({
        id: 'DESIGN-FORMDESK-CUSTOMER-NEW',
        name: body.name || '设计模式新建客户',
        shortName: '',
        folioId: 'DESIGN-FOLIO-PARTY-NEW',
      }, 201)
    }

    if (pathname === '/api/auth/logout' || pathname === '/passauth/api/auth/logout') {
      return jsonResponse({ ok: true })
    }

    if (pathname === '/api/users') {
      return jsonResponse({ users: designUsers })
    }

    if (pathname === '/api/customer-assignments') {
      return jsonResponse({
        users: designUsers.map((user) => ({ id: user.id, username: user.username, name: user.name })),
        assignments: { 'DESIGN-FORMDESK-CUSTOMER': ['DESIGN-FORMDESK-USER'] },
      })
    }

    if (pathname === '/api/master-data-visibility/serviceCompanies' || pathname === '/api/master-data-visibility/products') {
      const resource = pathname.endsWith('products') ? 'products' : 'serviceCompanies'
      const recordId = resource === 'products' ? 'DESIGN-FORMDESK-PRODUCT' : 'DESIGN-FORMDESK-SERVICE'
      return jsonResponse({
        resource,
        users: designUsers.map((user) => ({ id: user.id, username: user.username, name: user.name })),
        assignments: { [recordId]: ['DESIGN-FORMDESK-USER'] },
      })
    }

    if (pathname === '/api/signing-presets' && method === 'GET') {
      return jsonResponse({ signingPresets: designBootstrap.signingPresets })
    }

    if (pathname === '/api/signing-presets' && method === 'POST') {
      const preset = designBootstrap.signingPresets[0] as SigningPresetRecord

      return jsonResponse({ preset }, 201)
    }

    if (pathname.includes('/signing-presets/')) {
      return jsonResponse({ preset: designBootstrap.signingPresets[0] })
    }

    if (masterDataMatch && method === 'GET') {
      return jsonResponse({ rows: resourceRows(masterDataMatch[1]) })
    }

    if (masterDataMatch && method === 'POST') {
      return jsonResponse({ row: resourceRows(masterDataMatch[1])[0] ?? null }, 201)
    }

    if (masterDataMatch && (method === 'PUT' || method === 'PATCH')) {
      return jsonResponse({ row: resourceRows(masterDataMatch[1])[0] ?? null })
    }

    if (masterDataMatch && method === 'DELETE') {
      return jsonResponse({ ok: true })
    }

    if (pathname.startsWith('/api/document-export/pdf/')) {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { deliveryIndex?: unknown }
      const deliveryIndex = typeof payload.deliveryIndex === 'number' ? payload.deliveryIndex : undefined
      const filename = pathname.endsWith('/delivery')
        ? `design-delivery-${(deliveryIndex ?? 0) + 1}.pdf`
        : 'design-pickup.pdf'
      const headers = {
        'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
        ...(deliveryIndex === undefined ? {} : { 'X-Formdesk-Delivery-Index': String(deliveryIndex) }),
      }
      return blobResponse('%PDF-1.4\n% Design Mode placeholder\n', 'application/pdf', headers)
    }

    return jsonResponse({ message: `Design Mode fixture missing: ${pathname}` }, 404)
  }
}

export function setupFormDeskDesignMode(env: DesignModeEnv = import.meta.env) {
  if (!isFormDeskDesignModeEnabled(env) || typeof window === 'undefined') {
    return
  }

  globalThis.fetch = createFormDeskDesignModeFetch()
}
