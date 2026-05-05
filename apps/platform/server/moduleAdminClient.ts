export interface FormDeskCustomerPermissionOption {
  id: string
  name: string
  shortName: string
  status: string
}

export interface FormDeskPermissionProfile {
  authUserId: string
  id: string
  username: string
  displayName: string
  customerIds: string[]
  updatedAt: unknown
}

export type StokaRole = 'admin' | 'planner' | 'upstream_china' | 'upstream_singapore' | 'dashboard_viewer'
export type StokaLocalStatus = 'active' | 'inactive'

export interface StokaRolePermissionItem {
  label: string
  access: string
}

export interface StokaRolePermissionSet {
  role: StokaRole
  label: string
  permissions: StokaRolePermissionItem[]
}

export interface StokaPermissionProfile {
  authUserId: string
  id: string
  username: string
  displayName: string
  role: StokaRole
  status: string
  modulePermissions: {
    mode: 'role-only'
    role: StokaRole
    permissions: StokaRolePermissionItem[]
  }
  updatedAt: unknown
}

export interface ModuleBusinessPermissions {
  formdesk: {
    profile: FormDeskPermissionProfile | null
    customers: FormDeskCustomerPermissionOption[]
  }
  stoka: {
    profile: StokaPermissionProfile | null
    rolePermissions: StokaRolePermissionSet[]
  }
}

export interface ModuleAdminClient {
  getAccountDisplayName?(authUserId: string): Promise<string | null>
  getFormDeskProfile?(authUserId: string): Promise<FormDeskPermissionProfile | null>
  getFormDeskPermissions(authUserId: string): Promise<ModuleBusinessPermissions['formdesk']>
  setFormDeskCustomerPermissions(authUserId: string, customerIds: string[]): Promise<FormDeskPermissionProfile>
  getStokaProfile?(authUserId: string): Promise<StokaPermissionProfile | null>
  getStokaPermissions(authUserId: string): Promise<ModuleBusinessPermissions['stoka']>
  setStokaRole(
    authUserId: string,
    input: {
      actorAuthUserId: string
      role: StokaRole
      status?: StokaLocalStatus
    },
  ): Promise<{ profile: StokaPermissionProfile; rolePermissions: StokaRolePermissionSet[] }>
}

interface CreateHttpModuleAdminClientOptions {
  formdeskBaseUrl?: string
  stokaBaseUrl?: string
  internalToken?: string
}

interface ApiErrorBody {
  message?: string
}

export class ModuleAdminHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/$/, '')
}

function normalizeBaseUrl(value: string | undefined): string | null {
  const normalized = value?.trim()
  return normalized ? trimTrailingSlash(normalized) : null
}

async function parseResponseMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as ApiErrorBody
    return body.message ?? '模块权限接口请求失败'
  } catch {
    return '模块权限接口请求失败'
  }
}

async function requestJson<T>(
  baseUrl: string,
  internalToken: string,
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      'x-trada-internal-token': internalToken,
      ...options.headers,
    },
  })

  if (!response.ok) {
    throw new ModuleAdminHttpError(response.status, await parseResponseMessage(response))
  }

  return (await response.json()) as T
}

async function nullableRequest<T>(request: () => Promise<T>): Promise<T | null> {
  try {
    return await request()
  } catch (error) {
    if (error instanceof ModuleAdminHttpError && error.status === 404) {
      return null
    }

    throw error
  }
}

export function createHttpModuleAdminClient({
  formdeskBaseUrl,
  stokaBaseUrl,
  internalToken,
}: CreateHttpModuleAdminClientOptions): ModuleAdminClient | null {
  const normalizedFormDeskBaseUrl = normalizeBaseUrl(formdeskBaseUrl)
  const normalizedStokaBaseUrl = normalizeBaseUrl(stokaBaseUrl)
  const normalizedInternalToken = internalToken?.trim()

  if (!normalizedInternalToken) {
    return null
  }

  if (!normalizedFormDeskBaseUrl && !normalizedStokaBaseUrl) {
    return null
  }

  function requireFormDeskBaseUrl() {
    if (!normalizedFormDeskBaseUrl) {
      throw new ModuleAdminHttpError(503, 'FormDesk 模块权限管理未配置')
    }

    return normalizedFormDeskBaseUrl
  }

  function requireStokaBaseUrl() {
    if (!normalizedStokaBaseUrl) {
      throw new ModuleAdminHttpError(503, 'Stoka 模块权限管理未配置')
    }

    return normalizedStokaBaseUrl
  }

  const getFormDeskProfileResponse = (authUserId: string) =>
    nullableRequest(() =>
      requestJson<{ profile: FormDeskPermissionProfile }>(
        requireFormDeskBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile`,
      ),
    )

  const getStokaProfileResponse = (authUserId: string) =>
    nullableRequest(() =>
      requestJson<{ profile: StokaPermissionProfile; rolePermissions?: StokaRolePermissionSet[] }>(
        requireStokaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile`,
      ),
    )

  return {
    async getAccountDisplayName(authUserId) {
      const [formDeskResult, stokaResult] = await Promise.allSettled([
        getFormDeskProfileResponse(authUserId),
        getStokaProfileResponse(authUserId),
      ])
      const formDeskDisplayName =
        formDeskResult.status === 'fulfilled' ? formDeskResult.value?.profile.displayName.trim() : ''
      const stokaDisplayName = stokaResult.status === 'fulfilled' ? stokaResult.value?.profile.displayName.trim() : ''

      return formDeskDisplayName || stokaDisplayName || null
    },

    async getFormDeskProfile(authUserId) {
      return (await getFormDeskProfileResponse(authUserId))?.profile ?? null
    },

    async getFormDeskPermissions(authUserId) {
      const [profileResponse, customerResponse] = await Promise.all([
        getFormDeskProfileResponse(authUserId),
        requestJson<{ customers: FormDeskCustomerPermissionOption[] }>(
          requireFormDeskBaseUrl(),
          normalizedInternalToken,
          '/customers',
        ),
      ])

      return {
        profile: profileResponse?.profile ?? null,
        customers: customerResponse.customers,
      }
    },

    async setFormDeskCustomerPermissions(authUserId, customerIds) {
      const response = await requestJson<{ profile: FormDeskPermissionProfile }>(
        requireFormDeskBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/customer-permissions`,
        {
          method: 'PUT',
          body: JSON.stringify({ customerIds }),
        },
      )

      return response.profile
    },

    async getStokaProfile(authUserId) {
      return (await getStokaProfileResponse(authUserId))?.profile ?? null
    },

    async getStokaPermissions(authUserId) {
      const response = await getStokaProfileResponse(authUserId)

      return { profile: response?.profile ?? null, rolePermissions: response?.rolePermissions ?? [] }
    },

    async setStokaRole(authUserId, input) {
      const response = await requestJson<{ profile: StokaPermissionProfile; rolePermissions?: StokaRolePermissionSet[] }>(
        requireStokaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/role`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )

      return { profile: response.profile, rolePermissions: response.rolePermissions ?? [] }
    },
  }
}
