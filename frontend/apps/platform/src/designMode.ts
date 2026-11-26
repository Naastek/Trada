import type {
  AccountWithGrants,
  BusinessPermissions,
  CurrentAccount,
  LoginRecord,
  ModuleAccessStatusResponse,
  ModuleConnectionDiagnostic,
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
  if (moduleKey === 'formdesk') return `${getTradaApp('formdesk').chineseName}管理员`
  if (moduleKey === 'stoka') return `${getTradaApp('stoka').chineseName}管理员`
  if (moduleKey === 'seal') return `${getTradaApp('seal').label} ${getTradaApp('seal').chineseName}管理员`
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

function businessPermissionsForAccount(account: AccountWithGrants, sealStatus: 'active' | 'inactive'): BusinessPermissions {
  const formDeskRole = account.isPlatformAdmin ? 'admin' : 'user'
  const stokaRole = account.isPlatformAdmin ? 'admin' : 'planner'
  const stokaRolePermission = stokaRolePermissions.find((item) => item.role === stokaRole) ?? stokaRolePermissions[0]
  const sealRole = account.isPlatformAdmin ? 'admin' : 'operator'
  const richerRole = account.isPlatformAdmin ? 'admin' : 'sales'

  return {
    formdesk: {
      ok: true,
      data: {
        profile: {
          authUserId: account.id,
          id: `DESIGN-FORMDESK-PROFILE-${account.id}`,
          username: account.username,
          displayName: account.displayName,
          role: formDeskRole,
          customerIds: ['DESIGN-FORMDESK-CUSTOMER'],
          updatedAt: now,
        },
        customers: [{ id: 'DESIGN-FORMDESK-CUSTOMER', name: '设计模式客户有限公司', shortName: '设计客户', status: 'active' }],
      },
    },
    stoka: {
      ok: true,
      data: {
        profile: {
          authUserId: account.id,
          id: `DESIGN-STOKA-PROFILE-${account.id}`,
          username: account.username,
          displayName: account.displayName,
          role: stokaRole,
          status: 'active',
          defaultManagedCustomerIds: ['DESIGN-STOKA-CUSTOMER'],
          modulePermissions: { mode: 'role-only', role: stokaRole, permissions: stokaRolePermission.permissions },
          updatedAt: now,
        },
        rolePermissions: stokaRolePermissions,
        customers: [{ id: 'DESIGN-STOKA-CUSTOMER', name: '黄油鸡排客户', status: 'active' }],
      },
    },
    seal: {
      ok: true,
      data: {
        profile: {
          authUserId: account.id,
          username: account.username,
          displayName: account.displayName,
          role: sealRole,
          status: sealStatus,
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
          authUserId: account.id,
          id: `DESIGN-RICHER-PROFILE-${account.id}`,
          displayName: account.displayName,
          role: richerRole,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        },
        effectiveRole: richerRole,
      },
    },
  }
}

function moduleAccessStatusForAccount(account: AccountWithGrants, sealStatus: 'active' | 'inactive'): ModuleAccessStatusResponse {
  return Object.fromEntries(
    moduleKeys.map((moduleKey) => {
      const grantEnabled = account.grants.some((grant) => grant.moduleKey === moduleKey && grant.enabled)
      const localStatus = moduleKey === 'seal' ? sealStatus : 'active'
      return [
        moduleKey,
        {
          moduleKey,
          grantEnabled,
          profileLinked: true,
          localStatus,
          canOpen: account.status === 'active' && grantEnabled && localStatus === 'active',
          blockingReason: account.status !== 'active'
            ? '共享账号已停用'
            : grantEnabled
              ? localStatus === 'active'
                ? null
                : `${moduleDisplayLabel(moduleKey)} 本地账号已停用`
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

function grantFromPath(pathname: string, account: AccountWithGrants, body: unknown) {
  const moduleKey = moduleKeys.find((key) => pathname.endsWith(`/module-grants/${key}`))
  if (!moduleKey) {
    throw new Error(`Unknown design-mode module grant path: ${pathname}`)
  }
  const payload = typeof body === 'object' && body !== null ? body as { enabled?: unknown; roleLabel?: unknown } : {}
  const previousGrant = account.grants.find((grant) => grant.moduleKey === moduleKey)

  return {
    accountId: account.id,
    moduleKey,
    enabled: typeof payload.enabled === 'boolean' ? payload.enabled : previousGrant?.enabled ?? false,
    roleLabel: typeof payload.roleLabel === 'string' ? payload.roleLabel : previousGrant?.roleLabel ?? moduleRoleLabel(moduleKey),
  }
}

function parseRequestBody(body: BodyInit | null | undefined): unknown {
  if (typeof body !== 'string') return undefined
  try {
    return JSON.parse(body) as unknown
  } catch {
    return undefined
  }
}

function roleLabelPayload(body: unknown): { roleLabel: string } | { message: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { message: '模块角色显示备注请求必须是对象' }
  const payload = body as Record<string, unknown>
  if (Object.keys(payload).length !== 1 || !Object.hasOwn(payload, 'roleLabel')) return { message: '模块角色显示备注请求只能包含 roleLabel' }
  if (payload.roleLabel == null) return { roleLabel: '' }
  if (typeof payload.roleLabel !== 'string') return { message: '模块角色显示备注必须是文本' }
  const roleLabel = payload.roleLabel.trim()
  return roleLabel.length <= 40 ? { roleLabel } : { message: '模块角色显示备注最多 40 个字符' }
}

export function isPlatformDesignModeEnabled(env: DesignModeEnv) {
  return env.DEV === true && env.VITE_DESIGN_MODE === 'true'
}

export function createPlatformDesignModeFetch(): typeof fetch {
  let createdAccountSequence = 0
  const liveAccounts = accounts.map((account) => ({ ...account, grants: account.grants.map((grant) => ({ ...grant })) }))
  const sealStatusByAccountId = new Map<string, 'active' | 'inactive'>()
  const accountById = (accountId: string | undefined) => liveAccounts.find((account) => account.id === accountId) ?? liveAccounts[0]
  const sealStatusForAccount = (account: AccountWithGrants) => sealStatusByAccountId.get(account.id) ?? 'active'
  const replaceGrant = (account: AccountWithGrants, nextGrant: { accountId: string; moduleKey: ModuleKey; enabled: boolean; roleLabel: string }) => {
    const index = account.grants.findIndex((grant) => grant.moduleKey === nextGrant.moduleKey)
    if (index === -1) account.grants.push(nextGrant)
    else account.grants[index] = nextGrant
    return nextGrant
  }

  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const path = requestPath(input)
    const { pathname } = new URL(path, 'http://127.0.0.1')
    const accountId = pathname.match(/^\/api\/passauth\/accounts\/([^/]+)/)?.[1]
    const account = accountById(accountId)

    if (pathname === '/api/auth/me') {
      return jsonResponse({ account: accountById(adminAccount.id) })
    }

    if (pathname === '/api/auth/login') {
      return jsonResponse({ account: accountById(adminAccount.id) })
    }

    if (pathname === '/api/auth/logout' || pathname === '/api/auth/password') {
      return jsonResponse({ ok: true })
    }

    if (pathname === '/api/passauth/accounts' && method === 'GET') {
      return jsonResponse({ accounts: liveAccounts })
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
      liveAccounts.push(createdAccount)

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
      return jsonResponse(businessPermissionsForAccount(account, sealStatusForAccount(account)))
    }

    if (pathname.endsWith('/module-access-status')) {
      return jsonResponse(moduleAccessStatusForAccount(account, sealStatusForAccount(account)))
    }

    const businessPermissions = businessPermissionsForAccount(account, sealStatusForAccount(account))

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

    if (pathname.endsWith('/business-permissions/seal/status')) {
      if (method !== 'PUT') return jsonResponse({ profile: businessPermissions.seal.ok ? businessPermissions.seal.data.profile : null })
      const body = parseRequestBody(init?.body)
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return jsonResponse({ message: 'Seal 本地状态请求必须是对象' }, 400)
      const payload = body as Record<string, unknown>
      if ((payload.status !== 'active' && payload.status !== 'inactive')) return jsonResponse({ message: 'Seal 本地状态无效' }, 400)
      if (payload.confirmation !== account.username) return jsonResponse({ message: '请确认目标账号用户名' }, 400)
      sealStatusByAccountId.set(account.id, payload.status)
      const updatedPermissions = businessPermissionsForAccount(account, payload.status)
      return jsonResponse({ profile: updatedPermissions.seal.ok ? updatedPermissions.seal.data.profile : null })
    }

    const roleLabelPath = pathname.match(/^\/api\/passauth\/accounts\/[^/]+\/module-grants\/([^/]+)\/role-label$/)
    if (roleLabelPath) {
      const moduleKey = roleLabelPath[1] as ModuleKey
      if (!moduleKeys.includes(moduleKey)) return jsonResponse({ message: '模块不存在' }, 404)
      const currentGrant = account.grants.find((grant) => grant.moduleKey === moduleKey) ?? {
        accountId: account.id,
        moduleKey,
        enabled: false,
        roleLabel: moduleRoleLabel(moduleKey),
      }
      if (method === 'GET') return jsonResponse({ grant: currentGrant })
      if (method !== 'PUT') return jsonResponse({ message: '请求方法不支持' }, 405)
      const payload = roleLabelPayload(parseRequestBody(init?.body))
      if ('message' in payload) return jsonResponse(payload, 400)
      return jsonResponse({ grant: replaceGrant(account, { ...currentGrant, roleLabel: payload.roleLabel }) })
    }

    if (pathname.includes('/module-grants/')) {
      try {
        return jsonResponse({ grant: replaceGrant(account, grantFromPath(pathname, account, parseRequestBody(init?.body))) })
      } catch {
        return jsonResponse({ message: '模块不存在' }, 404)
      }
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
