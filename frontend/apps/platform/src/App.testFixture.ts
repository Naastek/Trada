import { vi } from 'vitest'

export function createPassAuthFixture() {
const adminAccount = {
  id: 'auth-user-admin',
  username: 'admin',
  displayName: '管理员',
  status: 'active',
  isPlatformAdmin: true,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-admin', moduleKey: 'formdesk', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'stoka', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'seal', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'expenses', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'richer', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'calculator', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'folio', enabled: false },
  ],
}

const adminListAccount = {
  ...adminAccount,
  grants: [
    { accountId: 'auth-user-admin', moduleKey: 'formdesk', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'stoka', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'seal', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'expenses', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'richer', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'calculator', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'folio', enabled: false },
  ],
}

const operatorAccount = {
  id: 'auth-user-operator',
  username: 'operator',
  displayName: '运营账号',
  status: 'active',
  isPlatformAdmin: false,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-operator', moduleKey: 'formdesk', enabled: true, roleLabel: '制单员' },
    { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: false },
    { accountId: 'auth-user-operator', moduleKey: 'seal', enabled: false },
    { accountId: 'auth-user-operator', moduleKey: 'expenses', enabled: true },
    { accountId: 'auth-user-operator', moduleKey: 'richer', enabled: false },
    { accountId: 'auth-user-operator', moduleKey: 'calculator', enabled: false },
    { accountId: 'auth-user-operator', moduleKey: 'folio', enabled: false },
  ],
}

const disabledAccount = {
  id: 'auth-user-disabled',
  username: 'disabled-user',
  displayName: '停用账号',
  status: 'disabled',
  isPlatformAdmin: false,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-disabled', moduleKey: 'formdesk', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'stoka', enabled: true },
    { accountId: 'auth-user-disabled', moduleKey: 'seal', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'expenses', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'richer', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'calculator', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'folio', enabled: false },
  ],
}

const formDeskPagePermissions = {
  catalog: [
    { key: 'documents.read', label: '查看单据', group: '单据' },
    { key: 'documents.export', label: '导出单据', group: '单据' },
    { key: 'settings.manage', label: '资料设置', group: '设置' },
  ],
  role: 'user',
  roleLabel: '普通用户',
  roleDefaultPermissionKeys: ['documents.read'],
  overrides: { allow: ['documents.export'], deny: ['settings.manage'] },
  effectivePermissionKeys: ['documents.read', 'documents.export'],
  locked: false,
}

const stokaPagePermissions = {
  catalog: [
    { key: 'inventory.view', label: '库存查看', group: '库存' },
    { key: 'inventory.write', label: '库存编辑', group: '库存' },
    { key: 'settings.manage', label: '系统设置', group: '系统' },
    {
      key: 'system.backups.manage',
      label: '备份恢复',
      group: '系统',
      overrideable: false,
      overrideReason: '仅随角色控制',
    },
  ],
  role: 'planner',
  roleLabel: '计划员',
  roleDefaultPermissionKeys: ['inventory.view'],
  overrides: { allow: ['inventory.write'], deny: ['settings.manage'] },
  effectivePermissionKeys: ['inventory.view', 'inventory.write'],
  locked: false,
}

const sealPagePermissions = {
  catalog: [
    { key: 'cases.view', label: '查看用印', group: '用印' },
    { key: 'cases.archive', label: '归档用印', group: '用印' },
    { key: 'assets.manage', label: '印章维护', group: '资产' },
  ],
  role: 'operator',
  roleLabel: '用印员',
  roleDefaultPermissionKeys: ['cases.view'],
  overrides: { allow: ['cases.archive'], deny: ['assets.manage'] },
  effectivePermissionKeys: ['cases.view', 'cases.archive'],
  locked: false,
}

const richerPagePermissions = {
  catalog: [
    { key: 'master_data.parties.create', label: '往来单位：新增单一角色单位', group: '基础资料' },
    { key: 'contracts.manage', label: '合同：新建、修订与执行依据维护', group: '业务与合同' },
    { key: 'settlements.manage', label: '结算：核对、确认、重开与调整', group: '结算与分析' },
  ],
  role: 'sales',
  roleLabel: '业务员',
  roleDefaultPermissionKeys: ['master_data.parties.create', 'contracts.manage'],
  overrides: { allow: [], deny: [] },
  effectivePermissionKeys: ['master_data.parties.create', 'contracts.manage'],
  locked: false,
}

const richerRolePermissionDefaults = [
  { role: 'admin', label: '管理员', defaultPermissionKeys: richerPagePermissions.catalog.map((item) => item.key) },
  { role: 'finance', label: '财务', defaultPermissionKeys: richerPagePermissions.catalog.map((item) => item.key) },
  { role: 'sales', label: '业务员', defaultPermissionKeys: richerPagePermissions.roleDefaultPermissionKeys },
]

const formDeskRolePermissionDefaults = [
  { role: 'admin', label: '管理员', defaultPermissionKeys: formDeskPagePermissions.catalog.map((item) => item.key) },
  { role: 'user', label: '普通用户', defaultPermissionKeys: formDeskPagePermissions.roleDefaultPermissionKeys },
]

const stokaRolePermissionDefaults = [
  { role: 'admin', label: '管理员', defaultPermissionKeys: stokaPagePermissions.catalog.map((item) => item.key) },
  { role: 'planner', label: '计划员', defaultPermissionKeys: stokaPagePermissions.roleDefaultPermissionKeys },
  { role: 'sales_assistant', label: '销售助理', defaultPermissionKeys: ['inventory.view', 'inventory.write'] },
  { role: 'key_account', label: 'KA', defaultPermissionKeys: ['inventory.view'] },
  { role: 'upstream_china', label: '库存更新员', defaultPermissionKeys: ['inventory.view', 'inventory.write'] },
  { role: 'upstream_singapore', label: '船期计划员', defaultPermissionKeys: [] },
  { role: 'dashboard_viewer', label: '总览看板', defaultPermissionKeys: ['inventory.view'] },
]

const sealRolePermissionDefaults = [
  { role: 'admin', label: '管理员', defaultPermissionKeys: sealPagePermissions.catalog.map((item) => item.key) },
  { role: 'operator', label: '用印员', defaultPermissionKeys: sealPagePermissions.roleDefaultPermissionKeys },
]

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json' },
  })
}

function mockedPassAuthApiPath(input: RequestInfo | URL): string {
  const url = (typeof input === 'string' ? input : input.toString()).split('?')[0]

  return url.startsWith('/trada/passauth/api') ? `/api${url.slice('/trada/passauth/api'.length)}` : url
}

function mockFetchForAdmin() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = (typeof input === 'string' ? input : input.toString()).split('?')[0]
    const method = init?.method ?? 'GET'

    const capabilityMatch = /^\/api\/passauth\/accounts\/([^/]+)\/capabilities\/(folio|expenses|calculator|buttercheck|label)$/.exec(url)
    if (capabilityMatch && method === 'GET') {
      const key = capabilityMatch[2]
      const admin = capabilityMatch[1] === 'auth-user-admin'
      const label = key === 'folio' ? 'Folio' : key === 'buttercheck' ? '为了黄油！' : key
      return jsonResponse({ permissions: { catalog: [{ key: 'view', label: '查看资料', group: '功能' }], defaultPermissionKeys: ['view'], effectivePermissionKeys: ['view'], deniedKeys: [], version: 0, locked: admin }, accessStatus: { moduleKey: key, grantEnabled: admin, profileLinked: true, localStatus: 'active', canOpen: admin, blockingReason: admin ? null : `${label} 共享访问开关未打开` } })
    }

    if (url === '/api/auth/me') {
      return jsonResponse({ account: adminAccount })
    }

    if (url === '/trada/passauth/api/auth/session' && method === 'GET') {
      return jsonResponse({ trusted: false })
    }

    if (url === '/api/auth/trusted-devices' && method === 'GET') {
      return jsonResponse({ devices: [] })
    }

    if (url === '/api/auth/preferences/theme' && method === 'GET') {
      return jsonResponse({ theme: 'turquoise', revision: 0 })
    }

    if (url === '/api/passauth/accounts' && method === 'GET') {
      return jsonResponse({ accounts: [operatorAccount, disabledAccount, adminListAccount] })
    }

    if (url === '/api/passauth/permission-catalogs' && method === 'GET') {
      return jsonResponse({
        catalogs: [
          {
            moduleKey: 'formdesk',
            paradigm: 'profile_permissions',
            catalog: formDeskPagePermissions.catalog,
            defaultPermissionKeys: formDeskPagePermissions.roleDefaultPermissionKeys,
            available: true,
          },
          {
            moduleKey: 'stoka',
            paradigm: 'profile_permissions',
            catalog: stokaPagePermissions.catalog,
            defaultPermissionKeys: stokaPagePermissions.roleDefaultPermissionKeys,
            available: true,
          },
          {
            moduleKey: 'pacta',
            paradigm: 'profile_permissions',
            catalog: [
              { key: 'pacta.contracts.read', label: '查看合同', group: '合同管理' },
              { key: 'pacta.contracts.write', label: '编辑合同', group: '合同管理' },
              { key: 'pacta.contracts.assign_owner', label: '指派业务负责人', group: '合同管理' },
              { key: 'pacta.customer_scope.all', label: '查看全部客户集团', group: '数据范围' },
            ],
            defaultPermissionKeys: ['pacta.contracts.read', 'pacta.contracts.write'],
            available: true,
          },
          {
            moduleKey: 'richer',
            paradigm: 'profile_permissions',
            catalog: richerPagePermissions.catalog,
            defaultPermissionKeys: richerPagePermissions.roleDefaultPermissionKeys,
            available: true,
          },
          {
            moduleKey: 'seal',
            paradigm: 'profile_permissions',
            catalog: sealPagePermissions.catalog,
            defaultPermissionKeys: sealPagePermissions.roleDefaultPermissionKeys,
            available: true,
          },
          {
            moduleKey: 'folio',
            paradigm: 'capability',
            catalog: [{ key: 'view', label: '查看资料', group: '功能' }],
            defaultPermissionKeys: ['view'],
            available: true,
          },
        ],
      })
    }

    const unifiedPermMatch = /^\/api\/passauth\/accounts\/([^/]+)\/permissions\/([^/]+)$/.exec(url)
    if (unifiedPermMatch && method === 'PUT') {
      const moduleKey = unifiedPermMatch[2]
      const body = JSON.parse(String(init?.body)) as { permissionKeys: string[] }
      const base =
        moduleKey === 'formdesk'
          ? formDeskPagePermissions
          : moduleKey === 'stoka'
            ? stokaPagePermissions
            : moduleKey === 'seal'
              ? sealPagePermissions
              : richerPagePermissions
      return jsonResponse({
        moduleKey,
        pagePermissions: {
          ...base,
          effectivePermissionKeys: body.permissionKeys,
        },
      })
    }

    if (url === '/api/passauth/system/connections' && method === 'GET') {
      return jsonResponse({
        connections: [
          {
            moduleKey: 'formdesk',
            label: 'FormDesk',
            configured: true,
            baseUrl: {
              origin: 'http://127.0.0.1:8791',
              path: '/internal/platform',
            },
            status: 'ok',
            errorCategory: null,
            message: '连接正常',
            checkedAt: '2026-05-05T00:00:00.000Z',
          },
          {
            moduleKey: 'stoka',
            label: 'Stoka',
            configured: false,
            baseUrl: {
              origin: 'http://127.0.0.1:3000',
              path: '/internal/platform',
            },
            status: 'unconfigured',
            errorCategory: 'unconfigured',
            message: 'TRADA_INTERNAL_TOKEN 未配置',
            checkedAt: '2026-05-05T00:00:00.000Z',
          },
          {
            moduleKey: 'seal',
            label: 'Seal',
            configured: true,
            baseUrl: {
              origin: 'http://127.0.0.1:8792',
              path: '/internal/platform',
            },
            status: 'ok',
            errorCategory: null,
            message: '连接正常',
            checkedAt: '2026-05-05T00:00:00.000Z',
          },
        ],
      })
    }

    if (url === '/api/passauth/login-records' && method === 'GET') {
      return jsonResponse({
        records: [
          {
            id: 'login-operator',
            accountId: 'auth-user-operator',
            username: 'operator',
            displayName: '运营账号',
            loggedInAt: '2026-05-06T08:30:00.000Z',
            userAgent: 'Operator Browser',
          },
          {
            id: 'login-admin',
            accountId: 'auth-user-admin',
            username: 'admin',
            displayName: '管理员',
            loggedInAt: '2026-05-06T08:00:00.000Z',
            userAgent: 'Admin Browser',
          },
        ],
      })
    }

    if (url === '/api/passauth/accounts' && method === 'POST') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse(
        {
          account: {
            id: 'auth-user-created',
            username: body.username,
            displayName: body.displayName || body.username,
            status: 'active',
            isPlatformAdmin: body.accountType === 'platform_admin',
            createdAt: '2026-05-02T00:00:00.000Z',
            updatedAt: '2026-05-02T00:00:00.000Z',
            mustChangePassword: true,
            grants: [
              { accountId: 'auth-user-created', moduleKey: 'formdesk', enabled: false },
              { accountId: 'auth-user-created', moduleKey: 'stoka', enabled: false },
              { accountId: 'auth-user-created', moduleKey: 'seal', enabled: false },
              { accountId: 'auth-user-created', moduleKey: 'expenses', enabled: false },
            ],
          },
          credential: {
            username: body.username,
            password: 'Generated-Password_123456',
          },
        },
        { status: 201 },
      )
    }

    if (url === '/api/passauth/accounts/auth-user-operator/profile' && method === 'PATCH') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        account: {
          ...operatorAccount,
          displayName: body.displayName,
          isPlatformAdmin: body.accountType === 'platform_admin',
        },
      })
    }

    const displayNoteMatch = url.match(/^\/api\/passauth\/accounts\/(auth-user-[^/]+)\/module-grants\/([^/]+)\/role-label$/)
    if (displayNoteMatch && method === 'PUT') {
      const [, accountId, moduleKey] = displayNoteMatch
      const body = JSON.parse(String(init?.body))
      return jsonResponse({ grant: { accountId, moduleKey, enabled: true, roleLabel: body.roleLabel } })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-grants/stoka' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        grant: { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: body.enabled, roleLabel: body.roleLabel },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-grants/formdesk' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        grant: { accountId: 'auth-user-operator', moduleKey: 'formdesk', enabled: body.enabled, roleLabel: body.roleLabel },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-grants/expenses' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        grant: { accountId: 'auth-user-operator', moduleKey: 'expenses', enabled: body.enabled, roleLabel: body.roleLabel },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-disabled/module-grants/stoka' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        grant: { accountId: 'auth-user-disabled', moduleKey: 'stoka', enabled: body.enabled, roleLabel: body.roleLabel },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-admin/platform-role-label' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        account: {
          ...adminListAccount,
          platformRoleLabel: body.roleLabel,
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/password-reset' && method === 'POST') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        account: {
          ...operatorAccount,
          mustChangePassword: body.mustChangePassword ?? true,
          updatedAt: '2026-05-04T00:00:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/temporary-password' && method === 'POST') {
      return jsonResponse({
        account: {
          ...operatorAccount,
          mustChangePassword: true,
          updatedAt: '2026-05-03T00:00:00.000Z',
        },
        credential: {
          username: 'operator',
          password: 'TempPass-123456',
        },
      })
    }

    if (url === '/api/auth/password' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (url === '/api/auth/logout' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/status' && method === 'PATCH') {
      return jsonResponse({
        account: { ...operatorAccount, status: 'disabled' },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-access-status' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          moduleKey: 'formdesk',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        stoka: {
          moduleKey: 'stoka',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: 'Stoka 共享访问开关未打开',
        },
        seal: {
          moduleKey: 'seal',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: 'Seal 共享访问开关未打开',
        },
        expenses: {
          moduleKey: 'expenses',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        richer: {
          moduleKey: 'richer',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: '管理会计共享访问开关未打开',
        },
        folio: {
          moduleKey: 'folio',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: 'Folio 共享访问开关未打开',
        },
        buttercheck: {
          moduleKey: 'buttercheck',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: '为了黄油！ 共享访问开关未打开',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-admin/module-access-status' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          moduleKey: 'formdesk',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        stoka: {
          moduleKey: 'stoka',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        seal: {
          moduleKey: 'seal',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        expenses: {
          moduleKey: 'expenses',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        richer: {
          moduleKey: 'richer',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        folio: {
          moduleKey: 'folio',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        buttercheck: {
          moduleKey: 'buttercheck',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/permission-debug/formdesk' && method === 'POST') {
      return jsonResponse({
        debug: {
          actorAccountId: 'auth-user-admin',
          targetAccountId: 'auth-user-operator',
          moduleKey: 'formdesk',
          launchUrl: '/trada/formdesk/?passauthDebug=operator',
          expiresAt: '2026-05-01T00:30:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-operator',
              id: 'fd-operator',
              username: 'operator',
              displayName: '运营账号',
              role: 'user',
              customerIds: ['customer-a'],
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customers: [
              { id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' },
              { id: 'customer-b', name: 'Customer B', shortName: 'B', status: 'active' },
            ],
            pagePermissions: formDeskPagePermissions,
            rolePermissionDefaults: formDeskRolePermissionDefaults,
          },
        },
        stoka: {
          ok: true,
          data: {
            rolePermissions: [
              {
                role: 'planner',
                label: '计划员',
                permissions: [
                  { label: '需求、分配、缺口处理', access: '读写' },
                  { label: '库存和船期安排', access: '读写' },
                ],
              },
              {
                role: 'dashboard_viewer',
                label: '总览看板',
                permissions: [
                  { label: '总览、缺口、预警', access: '只读' },
                  { label: '业务数据维护', access: '无权限' },
                ],
              },
            ],
            customers: [
              { id: 'CUST-001', name: '塔斯汀', status: 'active' },
              { id: 'CUST-002', name: '正新', status: 'active' },
            ],
            profile: {
              authUserId: 'auth-user-operator',
              id: 'sk-operator',
              username: 'operator',
              displayName: 'Operator',
              role: 'planner',
              status: 'active',
              defaultManagedCustomerIds: ['CUST-001'],
              modulePermissions: {
                mode: 'role-only',
                role: 'planner',
                permissions: [
                  { label: '需求、分配、缺口处理', access: '读写' },
                  { label: '库存和船期安排', access: '读写' },
                ],
                defaultPermissionKeys: ['inventory.view'],
                overrides: { allow: ['inventory.write'], deny: ['settings.manage'] },
                effectivePermissionKeys: ['inventory.view', 'inventory.write'],
              },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customerScope: { customerIds: ['CUST-001'], locked: false },
            pagePermissions: stokaPagePermissions,
            rolePermissionDefaults: stokaRolePermissionDefaults,
          },
        },
        seal: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-operator',
              username: 'operator',
              displayName: '运营账号',
              role: 'operator',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            pagePermissions: sealPagePermissions,
            rolePermissionDefaults: sealRolePermissionDefaults,
            note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
          },
        },
        richer: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-operator',
              id: 'richer-operator',
              displayName: '运营账号',
              role: 'sales',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            effectiveRole: 'sales',
            pagePermissions: richerPagePermissions,
            rolePermissionDefaults: richerRolePermissionDefaults,
            note: '数据范围随角色固定：业务员仅本人业务，财务和管理员为全局范围；审计、权限和 API 密钥只允许管理员。',
          },
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-admin/business-permissions' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-admin',
              id: 'fd-admin',
              username: 'admin',
              displayName: '管理员',
              role: 'admin',
              customerIds: [],
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customers: [],
            pagePermissions: {
              ...formDeskPagePermissions,
              role: 'admin',
              roleLabel: '管理员',
            },
          },
        },
        stoka: {
          ok: true,
          data: {
            rolePermissions: [],
            customers: [],
            profile: {
              authUserId: 'auth-user-admin',
              id: 'sk-admin',
              username: 'admin',
              displayName: '管理员',
              role: 'admin',
              status: 'active',
              defaultManagedCustomerIds: [],
              modulePermissions: {
                mode: 'role-only',
                role: 'admin',
                permissions: [],
              },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customerScope: { customerIds: [], locked: false },
            pagePermissions: {
              ...stokaPagePermissions,
              role: 'admin',
              roleLabel: '管理员',
            },
          },
        },
        seal: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-admin',
              username: 'admin',
              displayName: '管理员',
              role: 'admin',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            pagePermissions: {
              ...sealPagePermissions,
              role: 'admin',
              roleLabel: '管理员',
            },
            note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
          },
        },
        richer: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-admin',
              id: 'richer-admin',
              displayName: '管理员',
              role: 'admin',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            effectiveRole: 'admin',
            pagePermissions: { ...richerPagePermissions, role: 'admin', roleLabel: '管理员', locked: true },
            rolePermissionDefaults: richerRolePermissionDefaults,
            note: '数据范围随角色固定：业务员仅本人业务，财务和管理员为全局范围；审计、权限和 API 密钥只允许管理员。',
          },
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-disabled/business-permissions' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          ok: false,
          error: { status: 404, message: '未初始化', category: 'not_found' },
        },
        stoka: {
          ok: true,
          data: {
            rolePermissions: [],
            customers: [],
            profile: {
              authUserId: 'auth-user-disabled',
              id: 'sk-disabled',
              username: 'disabled-user',
              displayName: '停用账号',
              role: 'upstream_china',
              status: 'active',
              defaultManagedCustomerIds: [],
              modulePermissions: {
                mode: 'role-only',
                role: 'upstream_china',
                permissions: [],
              },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customerScope: { customerIds: [], locked: false },
            pagePermissions: { ...stokaPagePermissions, role: 'upstream_china', roleLabel: '库存更新员' },
          },
        },
        seal: {
          ok: false,
          error: { status: 404, message: '未初始化', category: 'not_found' },
        },
        richer: {
          ok: false,
          error: { status: 404, message: '未初始化', category: 'not_found' },
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/customer-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'fd-operator',
          username: 'operator',
          displayName: '运营账号',
          customerIds: body.customerIds,
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'fd-operator',
          username: 'operator',
          displayName: '运营账号',
          role: body.role,
          customerIds: ['customer-a', 'customer-b'],
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        pagePermissions: {
          ...formDeskPagePermissions,
          role: body.role,
          roleLabel: body.role === 'guest' ? '访客' : body.role === 'admin' ? '管理员' : '制单员',
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/page-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        pagePermissions: {
          ...formDeskPagePermissions,
          overrides: { allow: body.allowKeys, deny: body.denyKeys },
          effectivePermissionKeys: ['documents.read', ...body.allowKeys].filter((key) => !body.denyKeys.includes(key)),
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'sk-operator',
          username: 'operator',
          displayName: 'Operator',
          role: body.role,
          status: body.status ?? 'active',
          defaultManagedCustomerIds: ['CUST-001'],
          modulePermissions: {
            mode: 'role-only',
            role: body.role,
            permissions: [
              { label: body.role === 'dashboard_viewer' ? '总览、缺口、预警' : '需求、分配、缺口处理', access: body.role === 'dashboard_viewer' ? '只读' : '读写' },
            ],
            defaultPermissionKeys: body.role === 'dashboard_viewer' ? ['inventory.view'] : ['inventory.view', 'inventory.write'],
            overrides: { allow: ['inventory.write'], deny: ['settings.manage'] },
            effectivePermissionKeys: body.role === 'dashboard_viewer' ? ['inventory.view'] : ['inventory.view', 'inventory.write'],
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        pagePermissions: {
          ...stokaPagePermissions,
          role: body.role,
          roleLabel: body.role === 'dashboard_viewer' ? '总览看板' : '计划员',
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/customer-scope' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        customerScope: { customerIds: body.customerIds, locked: false },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/page-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        pagePermissions: {
          ...stokaPagePermissions,
          overrides: { allow: body.allowKeys, deny: body.denyKeys },
          effectivePermissionKeys: ['inventory.view', ...body.allowKeys].filter((key) => !body.denyKeys.includes(key)),
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/default-managed-customers' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'sk-operator',
          username: 'operator',
          displayName: 'Operator',
          role: 'dashboard_viewer',
          status: 'active',
          defaultManagedCustomerIds: body.customerIds,
          modulePermissions: {
            mode: 'role-only',
            role: 'dashboard_viewer',
            permissions: [
              { label: '总览、缺口、预警', access: '只读' },
            ],
            defaultPermissionKeys: ['inventory.view'],
            overrides: { allow: ['inventory.write'], deny: ['settings.manage'] },
            effectivePermissionKeys: ['inventory.view', 'inventory.write'],
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/seal/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          username: 'operator',
          displayName: '运营账号',
          role: body.role,
          status: 'active',
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        pagePermissions: {
          ...sealPagePermissions,
          role: body.role,
          roleLabel: body.role === 'admin' ? '管理员' : '用印员',
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/seal/page-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        pagePermissions: {
          ...sealPagePermissions,
          overrides: { allow: body.allowKeys, deny: body.denyKeys },
          effectivePermissionKeys: ['cases.view', ...body.allowKeys].filter((key) => !body.denyKeys.includes(key)),
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/richer/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'richer-operator',
          displayName: '运营账号',
          role: body.role,
          status: body.status,
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        effectiveRole: body.role,
        pagePermissions: { ...richerPagePermissions, role: body.role },
        rolePermissionDefaults: richerRolePermissionDefaults,
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/richer/page-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        pagePermissions: {
          ...richerPagePermissions,
          overrides: { allow: body.allowKeys, deny: body.denyKeys },
          effectivePermissionKeys: richerPagePermissions.roleDefaultPermissionKeys
            .filter((key) => !body.denyKeys.includes(key))
            .concat(body.allowKeys),
        },
      })
    }

    throw new Error(`Unexpected request: ${method} ${url}`)
  })

  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => fetchMock(mockedPassAuthApiPath(input), init))
  return fetchMock
}

  return { adminAccount, adminListAccount, operatorAccount, disabledAccount, formDeskPagePermissions, stokaPagePermissions, sealPagePermissions, richerPagePermissions, richerRolePermissionDefaults, formDeskRolePermissionDefaults, stokaRolePermissionDefaults, sealRolePermissionDefaults, jsonResponse, mockedPassAuthApiPath, mockFetchForAdmin }
}
