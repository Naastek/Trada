import { normalizeFormDeskPermissions, normalizeStokaPermissions, normalizeSealPermissions, normalizeRicherPermissions, normalizePactaPermissions, permissionOverridePayload, sealPermissionOverridePayload } from './moduleAdminPermissions.js'
import { DEFAULT_MODULE_HTTP_TIMEOUT_MS, type ModuleKey } from '@trada/shared/moduleAccess'
import { getTradaApp } from '@trada/shared/appManifest'
import { INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import type {
  FormDeskCustomerPermissionOption,
  FormDeskPermissionProfile, FormDeskRole, StokaRole, RicherRole, PactaRole,
  PactaCustomerGroupOption, PactaPermissionProfile, StokaRolePermissionSet,
  StokaPermissionProfile, SealPermissionProfile, RicherPermissionProfile, ModulePagePermissionState,
  StokaCustomerPermissionOption,
  RicherRolePermissionDefault,
  ModulePermissionContext,
  ModuleBusinessPermissions,
  ModuleConnectionStatus,
  SanitizedModuleBaseUrl,
  ModuleConnectionDiagnostic,
  ModulePermissionCatalogResponse,
  ProfilePermissionModuleKey,
  ModuleAdminClient,
} from './moduleAdminTypes.js'

export type {
  FormDeskCustomerPermissionOption,
  FormDeskPermissionProfile,
  FormDeskRole,
  StokaRole,
  StokaLocalStatus,
  RicherRole,
  RicherLocalStatus,
  PactaRole,
  PactaCustomerGroupOption,
  PactaPermissionProfile,
  PactaProfileProvisionInput,
  StokaCustomerPermissionOption,
  StokaRolePermissionItem,
  StokaRolePermissionSet,
  StokaPermissionProfile,
  SealPermissionProfile,
  SealLocalStatus,
  RicherPermissionProfile,
  RicherRolePermissionDefault,
  ModuleRolePermissionDefault,
  ModulePermissionContext,
  ModulePagePermissionItem,
  ModulePagePermissionState,
  ModuleCustomerScopeState,
  ModuleBusinessPermissions,
  ModuleConnectionStatus,
  SanitizedModuleBaseUrl,
  ModuleConnectionDiagnostic,
  FormDeskCustomerPermissionUpdateInput,
  FormDeskPhoneUpdateInput,
  FormDeskRoleUpdateInput,
  PagePermissionOverrideUpdateInput,
  EffectivePermissionsUpdateInput,
  ProfilePermissionModuleKey,
  ModulePermissionCatalogResponse,
  StokaCustomerScopeUpdateInput,
  StokaDefaultManagedCustomersUpdateInput,
  ModuleProfileProvisionInput,
  StokaProfileProvisionInput,
  RicherProfileProvisionInput,
  ModuleAdminClient,
} from './moduleAdminTypes.js'


interface CreateHttpModuleAdminClientOptions {
  formdeskBaseUrl?: string
  stokaBaseUrl?: string
  sealBaseUrl?: string
  richerBaseUrl?: string
  pactaBaseUrl?: string
  internalToken?: string
  requestTimeoutMs?: number
}

export type ModuleConnectionDiagnosticsProvider = () => Promise<ModuleConnectionDiagnostic[]>

export class ModuleAdminHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, options)
    this.name = 'ModuleAdminHttpError'
  }
}

function requestTimeout(value: number | undefined): number {
  const timeoutMs = value ?? DEFAULT_MODULE_HTTP_TIMEOUT_MS

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('Module HTTP request timeout must be a positive finite number')
  }

  return Math.ceil(timeoutMs)
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function moduleRequestError(error: unknown): ModuleAdminHttpError {
  if (error instanceof ModuleAdminHttpError) {
    return error
  }

  if (isTimeoutError(error)) {
    return new ModuleAdminHttpError(504, '模块权限接口请求超时', { cause: error })
  }

  return new ModuleAdminHttpError(502, '模块权限接口连接失败', { cause: error })
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/$/, '')
}

function normalizeBaseUrl(value: string | undefined): string | null {
  const normalized = value?.trim()
  return normalized ? trimTrailingSlash(normalized) : null
}

function moduleLabel(moduleKey: ModuleKey) {
  return getTradaApp(moduleKey).label
}

function sanitizedBaseUrl(value: string | null): SanitizedModuleBaseUrl | null {
  if (!value) {
    return null
  }

  try {
    const url = new URL(value)
    return {
      origin: url.origin,
      path: url.pathname.replace(/\/$/, '') || '/',
    }
  } catch {
    return null
  }
}

function connectionStatusFromHttpStatus(status: number): Exclude<ModuleConnectionStatus, 'ok'> {
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 503) return 'unconfigured'
  return 'module_error'
}

function healthCheckMessage(status: Exclude<ModuleConnectionStatus, 'ok'>): string {
  if (status === 'unauthorized') return '内部健康检查认证失败'
  if (status === 'forbidden') return '内部健康检查权限拒绝'
  if (status === 'not_found') return '内部健康检查接口不存在'
  if (status === 'unconfigured') return '模块内部管理未配置'
  if (status === 'connection') return '模块内部健康检查连接失败'
  return '模块内部健康检查返回错误'
}

export async function requestJsonWithTimeout<T>(
  baseUrl: string,
  internalToken: string,
  path: string,
  timeoutMs: number,
  options: RequestInit = {},
): Promise<T> {
  let response: Response

  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        [INTERNAL_PLATFORM_TOKEN_HEADER]: internalToken,
        ...options.headers,
      },
      signal: options.signal ?? AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw moduleRequestError(error)
  }

  if (!response.ok) {
    throw new ModuleAdminHttpError(response.status, '模块权限接口请求失败')
  }

  try {
    return (await response.json()) as T
  } catch (error) {
    throw moduleRequestError(error)
  }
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

async function optionalEndpointRequest<T>(request: () => Promise<T>): Promise<T | null> {
  try {
    return await request()
  } catch (error) {
    if (error instanceof ModuleAdminHttpError && error.status === 404) {
      return null
    }

    throw error
  }
}

function targetPlatformAdminQuery(context?: ModulePermissionContext): string {
  return `?targetIsPlatformAdmin=${context?.targetIsPlatformAdmin === true ? 'true' : 'false'}`
}

export function createModuleConnectionDiagnostics({
  formdeskBaseUrl,
  stokaBaseUrl,
  sealBaseUrl,
  richerBaseUrl,
  pactaBaseUrl,
  internalToken,
  requestTimeoutMs,
}: CreateHttpModuleAdminClientOptions): ModuleConnectionDiagnosticsProvider {
  const normalizedFormDeskBaseUrl = normalizeBaseUrl(formdeskBaseUrl)
  const normalizedStokaBaseUrl = normalizeBaseUrl(stokaBaseUrl)
  const normalizedSealBaseUrl = normalizeBaseUrl(sealBaseUrl)
  const normalizedRicherBaseUrl = normalizeBaseUrl(richerBaseUrl)
  const normalizedPactaBaseUrl = normalizeBaseUrl(pactaBaseUrl)
  const normalizedInternalToken = internalToken?.trim()
  const timeoutMs = requestTimeout(requestTimeoutMs)

  async function checkModule(moduleKey: ModuleKey, baseUrl: string | null): Promise<ModuleConnectionDiagnostic> {
    const label = moduleLabel(moduleKey)
    const checkedAt = new Date().toISOString()
    const base = sanitizedBaseUrl(baseUrl)

    if (!baseUrl) {
      return {
        moduleKey,
        label,
        configured: false,
        baseUrl: base,
        status: 'unconfigured',
        errorCategory: 'unconfigured',
        message: `${label} 内部管理 URL 未配置`,
        checkedAt,
      }
    }

    if (!normalizedInternalToken) {
      return {
        moduleKey,
        label,
        configured: false,
        baseUrl: base,
        status: 'unconfigured',
        errorCategory: 'unconfigured',
        message: 'TRADA_INTERNAL_TOKEN 未配置',
        checkedAt,
      }
    }

    try {
      const response = await fetch(`${baseUrl}/health`, {
        headers: { [INTERNAL_PLATFORM_TOKEN_HEADER]: normalizedInternalToken },
        signal: AbortSignal.timeout(timeoutMs),
      })

      if (response.ok) {
        return {
          moduleKey,
          label,
          configured: true,
          baseUrl: base,
          status: 'ok',
          errorCategory: null,
          message: '连接正常',
          checkedAt,
        }
      }

      const status = connectionStatusFromHttpStatus(response.status)
      return {
        moduleKey,
        label,
        configured: true,
        baseUrl: base,
        status,
        errorCategory: status,
        message: healthCheckMessage(status),
        checkedAt,
      }
    } catch {
      return {
        moduleKey,
        label,
        configured: true,
        baseUrl: base,
        status: 'connection',
        errorCategory: 'connection',
        message: healthCheckMessage('connection'),
        checkedAt,
      }
    }
  }

  return async () => Promise.all([
    checkModule('formdesk', normalizedFormDeskBaseUrl),
    checkModule('stoka', normalizedStokaBaseUrl),
    checkModule('seal', normalizedSealBaseUrl),
    checkModule('richer', normalizedRicherBaseUrl),
    checkModule('pacta', normalizedPactaBaseUrl),
  ])
}

export function createHttpModuleAdminClient({
  formdeskBaseUrl,
  stokaBaseUrl,
  sealBaseUrl,
  richerBaseUrl,
  pactaBaseUrl,
  internalToken,
  requestTimeoutMs,
}: CreateHttpModuleAdminClientOptions): ModuleAdminClient | null {
  const normalizedFormDeskBaseUrl = normalizeBaseUrl(formdeskBaseUrl)
  const normalizedStokaBaseUrl = normalizeBaseUrl(stokaBaseUrl)
  const normalizedSealBaseUrl = normalizeBaseUrl(sealBaseUrl)
  const normalizedRicherBaseUrl = normalizeBaseUrl(richerBaseUrl)
  const normalizedPactaBaseUrl = normalizeBaseUrl(pactaBaseUrl)
  const normalizedInternalToken = internalToken?.trim()
  const timeoutMs = requestTimeout(requestTimeoutMs)

  if (!normalizedInternalToken) {
    return null
  }

  if (!normalizedFormDeskBaseUrl && !normalizedStokaBaseUrl && !normalizedSealBaseUrl && !normalizedRicherBaseUrl && !normalizedPactaBaseUrl) {
    return null
  }

  const requestJson = <T>(
    baseUrl: string,
    token: string,
    path: string,
    options: RequestInit = {},
  ) => requestJsonWithTimeout<T>(baseUrl, token, path, timeoutMs, options)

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

  function requireSealBaseUrl() {
    if (!normalizedSealBaseUrl) {
      throw new ModuleAdminHttpError(503, 'Seal 模块权限管理未配置')
    }

    return normalizedSealBaseUrl
  }

  function requireRicherBaseUrl() {
    if (!normalizedRicherBaseUrl) {
      throw new ModuleAdminHttpError(503, '管理会计模块权限管理未配置')
    }

    return normalizedRicherBaseUrl
  }

  function requirePactaBaseUrl() {
    if (!normalizedPactaBaseUrl) {
      throw new ModuleAdminHttpError(503, 'Pacta 模块权限管理未配置')
    }

    return normalizedPactaBaseUrl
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

  const getSealProfileResponse = (authUserId: string) =>
    nullableRequest(() =>
      requestJson<{ profile: SealPermissionProfile }>(
        requireSealBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile`,
      ),
    )

  const getRicherProfileResponse = (authUserId: string, context?: ModulePermissionContext) =>
    nullableRequest(() =>
      requestJson<{ profile: RicherPermissionProfile; effectiveRole?: RicherRole }>(
        requireRicherBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile${targetPlatformAdminQuery(context)}`,
      ),
    )

  const getRicherBusinessPermissionsResponse = (authUserId: string, context?: ModulePermissionContext) =>
    nullableRequest(() =>
      requestJson<unknown>(
        requireRicherBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/business-permissions${targetPlatformAdminQuery(context)}`,
      ),
    )

  const getPactaProfileResponse = (authUserId: string, context?: ModulePermissionContext) =>
    nullableRequest(() =>
      requestJson<{ profile: PactaPermissionProfile; effectiveRole?: PactaRole }>(
        requirePactaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile${targetPlatformAdminQuery(context)}`,
      ),
    )

  const getPactaBusinessPermissionsResponse = (authUserId: string, context?: ModulePermissionContext) =>
    nullableRequest(() =>
      requestJson<unknown>(
        requirePactaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/business-permissions${targetPlatformAdminQuery(context)}`,
      ),
    )

  return {
    async getAccountDisplayName(authUserId) {
      const [formDeskResult, stokaResult, sealResult, richerResult] = await Promise.allSettled([
        getFormDeskProfileResponse(authUserId),
        getStokaProfileResponse(authUserId),
        getSealProfileResponse(authUserId),
        getRicherProfileResponse(authUserId),
      ])
      const formDeskDisplayName =
        formDeskResult.status === 'fulfilled' ? formDeskResult.value?.profile.displayName.trim() : ''
      const stokaDisplayName = stokaResult.status === 'fulfilled' ? stokaResult.value?.profile.displayName.trim() : ''
      const sealDisplayName = sealResult.status === 'fulfilled' ? sealResult.value?.profile.displayName.trim() : ''
      const richerDisplayName = richerResult.status === 'fulfilled' ? richerResult.value?.profile.displayName.trim() : ''

      return formDeskDisplayName || stokaDisplayName || sealDisplayName || richerDisplayName || null
    },

    async getFormDeskProfile(authUserId) {
      return (await getFormDeskProfileResponse(authUserId))?.profile ?? null
    },

    async provisionFormDeskProfile(authUserId, input) {
      const response = await requestJson<{ profile: FormDeskPermissionProfile }>(
        requireFormDeskBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )

      return response.profile
    },

    async getFormDeskPermissions(authUserId, context) {
      const businessPermissions = await optionalEndpointRequest(() =>
        requestJson<ModuleBusinessPermissions['formdesk']>(
          requireFormDeskBaseUrl(),
          normalizedInternalToken,
          `/users/${encodeURIComponent(authUserId)}/business-permissions${targetPlatformAdminQuery(context)}`,
        ),
      )

      if (businessPermissions) {
        return normalizeFormDeskPermissions(businessPermissions)
      }

      const permissions = await optionalEndpointRequest(() =>
        requestJson<unknown>(
          requireFormDeskBaseUrl(),
          normalizedInternalToken,
          `/users/${encodeURIComponent(authUserId)}/permissions${targetPlatformAdminQuery(context)}`,
        ),
      )

      if (permissions) {
        const customerResponse = await requestJson<{ customers: FormDeskCustomerPermissionOption[] }>(
          requireFormDeskBaseUrl(),
          normalizedInternalToken,
          '/customers',
        )
        return normalizeFormDeskPermissions(permissions, customerResponse.customers)
      }

      const [profileResponse, customerResponse] = await Promise.all([
        getFormDeskProfileResponse(authUserId),
        requestJson<{ customers: FormDeskCustomerPermissionOption[] }>(
          requireFormDeskBaseUrl(),
          normalizedInternalToken,
          '/customers',
        ),
      ])

      return {
        ...normalizeFormDeskPermissions(profileResponse ?? {}, customerResponse.customers),
      }
    },

    async setFormDeskCustomerPermissions(authUserId, input) {
      const response = await requestJson<{ profile: FormDeskPermissionProfile }>(
        requireFormDeskBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/customer-permissions`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )

      return response.profile
    },

    async setFormDeskPhone(authUserId, input) {
      const response = await requestJson<{ profile: FormDeskPermissionProfile }>(
        requireFormDeskBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/phone`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )

      return response.profile
    },

    async setFormDeskRole(authUserId, input) {
      return normalizeFormDeskPermissions(await requestJson<unknown>(
        requireFormDeskBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/role`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )) as { profile: FormDeskPermissionProfile; pagePermissions?: ModulePagePermissionState<FormDeskRole> }
    },

    async setFormDeskPagePermissions(authUserId, input) {
      const response = await requestJson<unknown>(
        requireFormDeskBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/permission-overrides`,
        {
          method: 'PUT',
          body: JSON.stringify(permissionOverridePayload(input)),
        },
      )

      return {
        pagePermissions: normalizeFormDeskPermissions(response).pagePermissions as ModulePagePermissionState<FormDeskRole>,
      }
    },

    async getStokaProfile(authUserId) {
      return (await getStokaProfileResponse(authUserId))?.profile ?? null
    },

    async provisionStokaProfile(authUserId, input) {
      const response = await requestJson<{ profile: StokaPermissionProfile; rolePermissions?: StokaRolePermissionSet[] }>(
        requireStokaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )

      return { profile: response.profile, rolePermissions: response.rolePermissions ?? [] }
    },

    async getStokaPermissions(authUserId, context) {
      const businessPermissions = await optionalEndpointRequest(() =>
        requestJson<ModuleBusinessPermissions['stoka']>(
          requireStokaBaseUrl(),
          normalizedInternalToken,
          `/users/${encodeURIComponent(authUserId)}/business-permissions${targetPlatformAdminQuery(context)}`,
        ),
      )

      if (businessPermissions) {
        return normalizeStokaPermissions(businessPermissions)
      }

      const [response, customerResponse] = await Promise.all([
        getStokaProfileResponse(authUserId),
        requestJson<{ customers: StokaCustomerPermissionOption[] }>(
          requireStokaBaseUrl(),
          normalizedInternalToken,
          '/customers',
        ),
      ])

      return normalizeStokaPermissions(response ?? {}, customerResponse.customers)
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

      return {
        profile: response.profile,
        rolePermissions: response.rolePermissions ?? [],
        ...(normalizeStokaPermissions(response).pagePermissions ? { pagePermissions: normalizeStokaPermissions(response).pagePermissions } : {}),
        ...(normalizeStokaPermissions(response).customerScope ? { customerScope: normalizeStokaPermissions(response).customerScope } : {}),
      }
    },

    async setStokaCustomerScope(authUserId, input) {
      const response = await requestJson<unknown>(
        requireStokaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/customer-scope`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )
      return { customerScope: normalizeStokaPermissions(response).customerScope ?? { customerIds: [], locked: input.targetIsPlatformAdmin } }
    },

    async setStokaPagePermissions(authUserId, input) {
      const response = await requestJson<unknown>(
        requireStokaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/permission-overrides`,
        {
          method: 'PUT',
          body: JSON.stringify(permissionOverridePayload(input)),
        },
      )

      return {
        pagePermissions: normalizeStokaPermissions(response).pagePermissions as ModulePagePermissionState<StokaRole>,
      }
    },

    async setStokaDefaultManagedCustomers(authUserId, input) {
      const response = await requestJson<{ profile: StokaPermissionProfile }>(
        requireStokaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/default-managed-customers`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )

      return response.profile
    },

    async getSealProfile(authUserId) {
      return (await getSealProfileResponse(authUserId))?.profile ?? null
    },

    async provisionSealProfile(authUserId, input) {
      const response = await requestJson<{ profile: SealPermissionProfile }>(
        requireSealBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )

      return response.profile
    },

    async getSealPermissions(authUserId, context) {
      const businessPermissions = await optionalEndpointRequest(() =>
        requestJson<ModuleBusinessPermissions['seal']>(
          requireSealBaseUrl(),
          normalizedInternalToken,
          `/users/${encodeURIComponent(authUserId)}/business-permissions${targetPlatformAdminQuery(context)}`,
        ),
      )

      if (businessPermissions) {
        return normalizeSealPermissions(businessPermissions)
      }

      const permissions = await optionalEndpointRequest(() =>
        requestJson<unknown>(
          requireSealBaseUrl(),
          normalizedInternalToken,
          `/users/${encodeURIComponent(authUserId)}/permissions${targetPlatformAdminQuery(context)}`,
        ),
      )

      if (permissions) {
        return normalizeSealPermissions(permissions)
      }

      return {
        profile: (await getSealProfileResponse(authUserId))?.profile ?? null,
        note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
      }
    },

    async setSealRole(authUserId, input) {
      const response = await requestJson<unknown>(
        requireSealBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/role`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )
      const permissions = normalizeSealPermissions(response)
      return {
        profile: permissions.profile as SealPermissionProfile,
        pagePermissions: permissions.pagePermissions,
      }
    },

    async setSealStatus(authUserId, input) {
      const response = await requestJson<unknown>(
        requireSealBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/status`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )
      const permissions = normalizeSealPermissions(response)
      return {
        profile: permissions.profile as SealPermissionProfile,
        pagePermissions: permissions.pagePermissions,
      }
    },

    async setSealPagePermissions(authUserId, input) {
      const response = await requestJson<unknown>(
        requireSealBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/permission-overrides`,
        {
          method: 'PUT',
          body: JSON.stringify(sealPermissionOverridePayload(input)),
        },
      )
      return {
        pagePermissions: normalizeSealPermissions(response).pagePermissions as ModulePagePermissionState,
      }
    },

    async getRicherProfile(authUserId, context) {
      return (await getRicherProfileResponse(authUserId, context))?.profile ?? null
    },

    async provisionRicherProfile(authUserId, input) {
      const response = await requestJson<{ profile: RicherPermissionProfile }>(
        requireRicherBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )
      return response.profile
    },

    async getRicherPermissions(authUserId, context) {
      return normalizeRicherPermissions(await getRicherBusinessPermissionsResponse(authUserId, context))
    },

    async setRicherRole(authUserId, input) {
      return normalizeRicherPermissions(await requestJson<unknown>(
        requireRicherBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/role`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )) as { profile: RicherPermissionProfile; effectiveRole: RicherRole; pagePermissions?: ModulePagePermissionState<RicherRole>; rolePermissionDefaults?: RicherRolePermissionDefault[]; note?: string }
    },

    async setRicherPagePermissions(authUserId, input) {
      const response = await requestJson<unknown>(
        requireRicherBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/permission-overrides`,
        {
          method: 'PUT',
          body: JSON.stringify(permissionOverridePayload(input)),
        },
      )
      return {
        pagePermissions: normalizeRicherPermissions(response).pagePermissions as ModulePagePermissionState<RicherRole>,
      }
    },

    async getPactaProfile(authUserId, context) {
      return (await getPactaProfileResponse(authUserId, context))?.profile ?? null
    },

    async provisionPactaProfile(authUserId, input) {
      const response = await requestJson<{ profile: PactaPermissionProfile }>(
        requirePactaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/profile`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )
      return response.profile
    },

    async getPactaPermissions(authUserId, context) {
      return normalizePactaPermissions(await getPactaBusinessPermissionsResponse(authUserId, context))
    },

    async setPactaRole(authUserId, input) {
      return normalizePactaPermissions(await requestJson<unknown>(
        requirePactaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/role`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      ))
    },

    async setPactaCustomerGroups(authUserId, input) {
      return normalizePactaPermissions(await requestJson<unknown>(
        requirePactaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/customer-groups`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      ))
    },

    async setPactaPagePermissions(authUserId, input) {
      const response = await requestJson<unknown>(
        requirePactaBaseUrl(),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/permission-overrides`,
        {
          method: 'PUT',
          body: JSON.stringify(permissionOverridePayload(input)),
        },
      )
      return {
        pagePermissions: normalizePactaPermissions(response).pagePermissions as ModulePagePermissionState<PactaRole>,
      }
    },

    async setModuleEffectivePermissions(moduleKey, authUserId, input) {
      const baseUrlForModule = (key: ProfilePermissionModuleKey) => {
        if (key === 'formdesk') return requireFormDeskBaseUrl()
        if (key === 'stoka') return requireStokaBaseUrl()
        if (key === 'seal') return requireSealBaseUrl()
        if (key === 'richer') return requireRicherBaseUrl()
        return requirePactaBaseUrl()
      }
      const response = await requestJson<unknown>(
        baseUrlForModule(moduleKey),
        normalizedInternalToken,
        `/users/${encodeURIComponent(authUserId)}/permissions`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      )
      if (moduleKey === 'formdesk') return { pagePermissions: normalizeFormDeskPermissions(response).pagePermissions }
      if (moduleKey === 'stoka') return { pagePermissions: normalizeStokaPermissions(response).pagePermissions }
      if (moduleKey === 'seal') return { pagePermissions: normalizeSealPermissions(response).pagePermissions }
      if (moduleKey === 'richer') return { pagePermissions: normalizeRicherPermissions(response).pagePermissions }
      return { pagePermissions: normalizePactaPermissions(response).pagePermissions }
    },

    async getModulePermissionCatalog(moduleKey) {
      const baseUrlForModule = (key: ProfilePermissionModuleKey) => {
        if (key === 'formdesk') return requireFormDeskBaseUrl()
        if (key === 'stoka') return requireStokaBaseUrl()
        if (key === 'seal') return requireSealBaseUrl()
        if (key === 'richer') return requireRicherBaseUrl()
        return requirePactaBaseUrl()
      }
      return requestJson<ModulePermissionCatalogResponse>(
        baseUrlForModule(moduleKey),
        normalizedInternalToken,
        '/permission-catalog',
      )
    },

    async listPactaUsers() {
      return requestJson<{ users: PactaPermissionProfile[]; customerGroups: PactaCustomerGroupOption[] }>(
        requirePactaBaseUrl(),
        normalizedInternalToken,
        '/users',
      )
    },
  }
}
