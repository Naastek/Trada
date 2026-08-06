import type {
  AccountWithGrants,
  BusinessPermissions,
  CurrentAccount,
  LoginRecord,
  ModuleAccessStatusResponse,
  ModuleConnectionDiagnostic,
  PublicAccount,
  StokaRolePermissionSet,
} from './api'
import { getTradaApp } from '@trada/shared/appManifest'
import { MODULE_KEYS, type ModuleKey } from '@trada/shared/moduleAccess'
import { TRADA_API_BASE_PATHS, TRADA_DEPLOY_BASE_PATHS } from '@trada/shared/runtimeTopology'

type DesignModeEnv = {
  DEV?: boolean
  VITE_DESIGN_MODE?: string
}

const now = '2026-06-18T09:00:00.000+08:00'
const moduleKeys = MODULE_KEYS

function moduleRoleLabel(moduleKey: ModuleKey) {
  if (moduleKey === 'formdesk') return '制单管理员'
  if (moduleKey === 'stoka') return '库存调度管理员'
  if (moduleKey === 'seal') return 'Seal 用印管理员'
  return `${getTradaApp(moduleKey).label} 用户`
}

function moduleDisplayLabel(moduleKey: ModuleKey) {
  return getTradaApp(moduleKey).label
}

const adminAccount: CurrentAccount = {
  id: 'DESIGN-PASSAUTH-ADMIN',
  username: 'design.passauth',
  displayName: '运营设计账号',
  platformRoleLabel: '平台管理员',
  status: 'active',
  isPlatformAdmin: true,
  mustChangePassword: false,
  createdAt: now,
  updatedAt: now,
  grants: moduleKeys.map((moduleKey) => ({
    accountId: 'DESIGN-PASSAUTH-ADMIN',
    moduleKey,
    enabled: true,
    roleLabel: moduleRoleLabel(moduleKey),
  })),
}

const plannerAccount: AccountWithGrants = {
  id: 'DESIGN-PASSAUTH-PLANNER',
  username: 'design.planner',
  displayName: '设计模式计划员',
  platformRoleLabel: '业务计划员',
  status: 'active',
  isPlatformAdmin: false,
  mustChangePassword: false,
  createdAt: now,
  updatedAt: now,
  grants: moduleKeys.map((moduleKey) => {
    const roleLabel = moduleKey === 'formdesk'
      ? '客户制单'
      : moduleKey === 'stoka'
        ? '计划员'
        : undefined
    return {
      accountId: 'DESIGN-PASSAUTH-PLANNER',
      moduleKey,
      enabled: roleLabel !== undefined,
      ...(roleLabel ? { roleLabel } : {}),
    }
  }),
}

const accounts: AccountWithGrants[] = [adminAccount, plannerAccount]

const stokaRolePermissions: StokaRolePermissionSet[] = [
  {
    role: 'admin',
    label: '管理员',
    permissions: [
      { label: '供货总览', access: '查看全部供货风险' },
      { label: '船期安排', access: '维护入仓 ETA' },
      { label: '操作日志', access: '查看审计记录' },
    ],
  },
  {
    role: 'planner',
    label: '计划员',
    permissions: [
      { label: '客户计划', access: '维护计划与拆仓' },
      { label: '出库登记', access: '登记客户提货' },
    ],
  },
]

const businessPermissions: BusinessPermissions = {
  formdesk: {
    ok: true,
    data: {
      profile: {
        authUserId: adminAccount.id,
        id: 'DESIGN-FORMDESK-PROFILE',
        username: adminAccount.username,
        displayName: adminAccount.displayName,
        customerIds: ['DESIGN-FORMDESK-CUSTOMER'],
        updatedAt: now,
      },
      customers: [
        {
          id: 'DESIGN-FORMDESK-CUSTOMER',
          name: '设计模式客户有限公司',
          shortName: '设计客户',
          status: 'active',
        },
      ],
    },
  },
  stoka: {
    ok: true,
    data: {
      profile: {
        authUserId: adminAccount.id,
        id: 'DESIGN-STOKA-PROFILE',
        username: adminAccount.username,
        displayName: adminAccount.displayName,
        role: 'admin',
        status: 'active',
        defaultManagedCustomerIds: ['DESIGN-STOKA-CUSTOMER'],
        modulePermissions: {
          mode: 'role-only',
          role: 'admin',
          permissions: stokaRolePermissions[0].permissions,
        },
        updatedAt: now,
      },
      rolePermissions: stokaRolePermissions,
      customers: [
        {
          id: 'DESIGN-STOKA-CUSTOMER',
          name: '黄油鸡排客户',
          status: 'active',
        },
      ],
    },
  },
  seal: {
    ok: true,
    data: {
      profile: {
        authUserId: adminAccount.id,
        username: adminAccount.username,
        displayName: adminAccount.displayName,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
      note: 'Seal 的印章、签名、用印记录和归档权限仍由 Seal 应用维护。',
    },
  },
  richer: {
    ok: true,
    data: {
      profile: {
        authUserId: adminAccount.id,
        id: 'DESIGN-RICHER-PROFILE',
        displayName: adminAccount.displayName,
        role: 'admin',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
      effectiveRole: 'admin',
    },
  },
}

function moduleAccessStatusForAccount(account: AccountWithGrants): ModuleAccessStatusResponse {
  return Object.fromEntries(
    moduleKeys.map((moduleKey) => {
      const grantEnabled = account.grants.some((grant) => grant.moduleKey === moduleKey && grant.enabled)
      return [
        moduleKey,
        {
          moduleKey,
          grantEnabled,
          profileLinked: true,
          localStatus: 'active',
          canOpen: account.status === 'active' && grantEnabled,
          blockingReason: account.status !== 'active'
            ? '共享账号已停用'
            : grantEnabled
              ? null
              : `${moduleDisplayLabel(moduleKey)} 共享访问开关未打开`,
        },
      ]
    }),
  ) as ModuleAccessStatusResponse
}

const connections: ModuleConnectionDiagnostic[] = [
  {
    moduleKey: 'formdesk',
    label: 'FormDesk',
    configured: true,
    baseUrl: { origin: 'http://127.0.0.1:5174', path: '/formdesk/api' },
    status: 'ok',
    errorCategory: null,
    message: 'Design Mode fixture',
    checkedAt: now,
  },
  {
    moduleKey: 'stoka',
    label: 'Stoka',
    configured: true,
    baseUrl: { origin: 'http://127.0.0.1:5175', path: '/stoka/api' },
    status: 'ok',
    errorCategory: null,
    message: 'Design Mode fixture',
    checkedAt: now,
  },
  {
    moduleKey: 'seal',
    label: 'Seal',
    configured: true,
    baseUrl: { origin: 'http://127.0.0.1:5177', path: '/seal/api' },
    status: 'ok',
    errorCategory: null,
    message: 'Design Mode fixture',
    checkedAt: now,
  },
  {
    moduleKey: 'richer',
    label: 'Richer',
    configured: true,
    baseUrl: { origin: 'http://127.0.0.1:8795', path: '/internal/platform' },
    status: 'ok',
    errorCategory: null,
    message: 'Design Mode fixture',
    checkedAt: now,
  },
]

const loginRecords: LoginRecord[] = [
  {
    id: 'DESIGN-LOGIN-1',
    accountId: adminAccount.id,
    username: adminAccount.username,
    displayName: adminAccount.displayName,
    loggedInAt: now,
    userAgent: 'Claude Design Mode',
  },
]

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function requestPath(input: RequestInfo | URL) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const url = new URL(raw, 'http://127.0.0.1')
  const pathname = normalizeApiPathname(url.pathname)

  return `${pathname}${url.search}`
}

function normalizeApiPathname(pathname: string) {
  return [TRADA_API_BASE_PATHS.passauth, '/passauth/api'].reduce((currentPathname, prefix) => {
    if (currentPathname === prefix) {
      return '/api'
    }

    return currentPathname.startsWith(`${prefix}/`) ? `/api${currentPathname.slice(prefix.length)}` : currentPathname
  }, pathname)
}

function accountById(accountId: string | undefined): AccountWithGrants {
  return accounts.find((account) => account.id === accountId) ?? adminAccount
}

function grantFromPath(pathname: string, account: PublicAccount, body: unknown) {
  const moduleKey = moduleKeys.find((key) => pathname.endsWith(`/module-grants/${key}`))
  if (!moduleKey) {
    throw new Error(`Unknown design-mode module grant path: ${pathname}`)
  }
  const payload = typeof body === 'object' && body !== null ? body as { enabled?: unknown; roleLabel?: unknown } : {}

  return {
    accountId: account.id,
    moduleKey,
    enabled: typeof payload.enabled === 'boolean' ? payload.enabled : true,
    roleLabel: typeof payload.roleLabel === 'string' ? payload.roleLabel : moduleRoleLabel(moduleKey),
  }
}

export function isPlatformDesignModeEnabled(env: DesignModeEnv) {
  return env.DEV === true && env.VITE_DESIGN_MODE === 'true'
}

export function createPlatformDesignModeFetch(): typeof fetch {
  let createdAccountSequence = 0

  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const path = requestPath(input)
    const { pathname } = new URL(path, 'http://127.0.0.1')
    const accountId = pathname.match(/^\/api\/passauth\/accounts\/([^/]+)/)?.[1]
    const account = accountById(accountId)

    if (pathname === '/api/auth/me') {
      return jsonResponse({ account: adminAccount })
    }

    if (pathname === '/api/auth/login') {
      return jsonResponse({ account: adminAccount })
    }

    if (pathname === '/api/auth/logout' || pathname === '/api/auth/password') {
      return jsonResponse({ ok: true })
    }

    if (pathname === '/api/passauth/accounts' && method === 'GET') {
      return jsonResponse({ accounts })
    }

    if (pathname === '/api/passauth/accounts' && method === 'POST') {
      const body = typeof init?.body === 'string'
        ? JSON.parse(init.body) as { username?: unknown; displayName?: unknown; accountType?: unknown }
        : {}
      const username = typeof body.username === 'string' ? body.username : 'design.created'
      createdAccountSequence += 1
      const createdAccountId = `auth-user-design-created-${createdAccountSequence}`
      const createdAccount = {
        ...plannerAccount,
        id: createdAccountId,
        username,
        displayName: typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName : username,
        isPlatformAdmin: body.accountType === 'platform_admin',
        mustChangePassword: true,
        grants: plannerAccount.grants.map((grant) => ({
          ...grant,
          accountId: createdAccountId,
          enabled: false,
        })),
      }

      return jsonResponse({
        account: createdAccount,
        credential: {
          username,
          password: 'design-mode-created-password',
        },
      }, 201)
    }

    if (pathname === '/api/passauth/login-records') {
      return jsonResponse({ records: loginRecords })
    }

    if (pathname === '/api/passauth/system/connections') {
      return jsonResponse({ connections })
    }

    if (pathname.endsWith('/business-permissions')) {
      return jsonResponse(businessPermissions)
    }

    if (pathname.endsWith('/module-access-status')) {
      return jsonResponse(moduleAccessStatusForAccount(account))
    }

    if (pathname.includes('/business-permissions/formdesk/customer-permissions')) {
      return jsonResponse({ profile: businessPermissions.formdesk.ok ? businessPermissions.formdesk.data.profile : null })
    }

    if (pathname.includes('/business-permissions/stoka/role')) {
      return jsonResponse({
        profile: businessPermissions.stoka.ok ? businessPermissions.stoka.data.profile : null,
        rolePermissions: stokaRolePermissions,
      })
    }

    if (pathname.includes('/business-permissions/stoka/default-managed-customers')) {
      return jsonResponse({ profile: businessPermissions.stoka.ok ? businessPermissions.stoka.data.profile : null })
    }

    if (pathname.includes('/business-permissions/richer/role')) {
      return jsonResponse({
        profile: businessPermissions.richer.ok ? businessPermissions.richer.data.profile : null,
        effectiveRole: businessPermissions.richer.ok ? businessPermissions.richer.data.effectiveRole : undefined,
      })
    }

    if (pathname.includes('/module-grants/')) {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined
      return jsonResponse({ grant: grantFromPath(pathname, account, body) })
    }

    if (pathname.endsWith('/profile') || pathname.endsWith('/status') || pathname.endsWith('/platform-role-label')) {
      return jsonResponse({ account })
    }

    if (pathname.endsWith('/password-reset')) {
      return jsonResponse({ ok: true })
    }

    if (pathname.endsWith('/temporary-password')) {
      return jsonResponse({
        account,
        credential: { username: account.username, password: 'design-mode-temporary-password' },
      })
    }

    if (pathname.includes('/permission-debug/')) {
      return jsonResponse({
        debug: {
          actorAccountId: adminAccount.id,
          targetAccountId: account.id,
          moduleKey: 'formdesk',
          launchUrl: `${TRADA_DEPLOY_BASE_PATHS.formdesk}?debug=design`,
          expiresAt: now,
        },
      })
    }

    return jsonResponse({ message: `Design Mode fixture missing: ${pathname}` }, 404)
  }
}

export function setupPlatformDesignMode(env: DesignModeEnv = import.meta.env) {
  if (!isPlatformDesignModeEnabled(env) || typeof window === 'undefined') {
    return
  }

  globalThis.fetch = createPlatformDesignModeFetch()
}
