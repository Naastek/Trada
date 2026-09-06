import { DEFAULT_MODULE_HTTP_TIMEOUT_MS, type ModuleKey } from '@trada/shared/moduleAccess'
import { getTradaApp } from '@trada/shared/appManifest'
import { INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'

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
  role?: 'admin' | 'user'
  customerIds: string[]
  updatedAt: unknown
}

export type FormDeskRole = 'admin' | 'user'
export type StokaRole = 'admin' | 'planner' | 'sales_assistant' | 'key_account' | 'upstream_china' | 'upstream_singapore' | 'dashboard_viewer'
export type StokaLocalStatus = 'active' | 'inactive'
export type RicherRole = 'admin' | 'finance' | 'sales'
export type RicherLocalStatus = 'active' | 'inactive'

export interface StokaCustomerPermissionOption {
  id: string
  name: string
  status: string
}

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
  defaultManagedCustomerIds: string[]
  customerScope?: {
    restricted: boolean
    customerIds: string[]
  }
  modulePermissions: {
    mode: 'role-only' | 'role-overrides'
    role: StokaRole
    locked?: boolean
    permissions: StokaRolePermissionItem[]
    defaultPermissionKeys?: string[]
    overrides?: {
      allow: string[]
      deny: string[]
    }
    effectivePermissionKeys?: string[]
  }
  updatedAt: unknown
}

export interface SealPermissionProfile {
  authUserId: string
  username: string
  displayName: string
  role?: string
  status: 'active' | 'inactive'
  createdAt: unknown
  updatedAt: unknown
}

export type SealLocalStatus = 'active' | 'inactive'

export interface RicherPermissionProfile {
  authUserId: string
  id: string
  displayName: string
  role: RicherRole
  status: RicherLocalStatus
  createdAt: unknown
  updatedAt: unknown
}

export interface RicherRolePermissionDefault {
  role: RicherRole
  label: string
  defaultPermissionKeys: string[]
}

export interface ModuleRolePermissionDefault<Role extends string = string> {
  role: Role
  label: string
  defaultPermissionKeys: string[]
}

export interface ModulePermissionContext {
  targetIsPlatformAdmin: boolean
}

export interface ModulePagePermissionItem {
  key: string
  label: string
  group: string
  overrideable?: boolean
  overrideReason?: string
}

export interface ModulePagePermissionState<Role extends string = string> {
  catalog: ModulePagePermissionItem[]
  role: Role
  roleLabel: string
  roleDefaultPermissionKeys: string[]
  overrides: {
    allow: string[]
    deny: string[]
  }
  effectivePermissionKeys: string[]
  locked: boolean
}

export interface ModuleCustomerScopeState {
  customerIds: string[]
  locked: boolean
}

export interface ModuleBusinessPermissions {
  formdesk: {
    profile: FormDeskPermissionProfile | null
    customers: FormDeskCustomerPermissionOption[]
    pagePermissions?: ModulePagePermissionState<FormDeskRole>
    rolePermissionDefaults?: ModuleRolePermissionDefault<FormDeskRole>[]
  }
  stoka: {
    profile: StokaPermissionProfile | null
    rolePermissions: StokaRolePermissionSet[]
    customers: StokaCustomerPermissionOption[]
    customerScope?: ModuleCustomerScopeState
    pagePermissions?: ModulePagePermissionState<StokaRole>
    rolePermissionDefaults?: ModuleRolePermissionDefault<StokaRole>[]
  }
  seal: {
    profile: SealPermissionProfile | null
    pagePermissions?: ModulePagePermissionState
    rolePermissionDefaults?: ModuleRolePermissionDefault[]
    note?: string
  }
  richer: {
    profile: RicherPermissionProfile | null
    effectiveRole?: RicherRole
    pagePermissions?: ModulePagePermissionState<RicherRole>
    rolePermissionDefaults?: RicherRolePermissionDefault[]
    note?: string
  }
}

export type ModuleConnectionStatus =
  | 'ok'
  | 'unconfigured'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'module_error'
  | 'connection'

export interface SanitizedModuleBaseUrl {
  origin: string
  path: string
}

export interface ModuleConnectionDiagnostic {
  moduleKey: ModuleKey
  label: string
  configured: boolean
  baseUrl: SanitizedModuleBaseUrl | null
  status: ModuleConnectionStatus
  errorCategory: Exclude<ModuleConnectionStatus, 'ok'> | null
  message: string
  checkedAt: string
}

export interface FormDeskCustomerPermissionUpdateInput {
  customerIds: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface FormDeskRoleUpdateInput {
  role: FormDeskRole
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface PagePermissionOverrideUpdateInput {
  allowKeys: string[]
  denyKeys: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface StokaCustomerScopeUpdateInput {
  customerIds: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface StokaDefaultManagedCustomersUpdateInput {
  customerIds: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface ModuleProfileProvisionInput {
  username: string
  displayName: string
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
}

export interface StokaProfileProvisionInput extends ModuleProfileProvisionInput {
  defaultRole: StokaRole
}

export interface RicherProfileProvisionInput extends ModuleProfileProvisionInput {
  defaultRole: RicherRole
  targetIsPlatformAdmin: boolean
}

export interface ModuleAdminClient {
  getAccountDisplayName?(authUserId: string): Promise<string | null>
  getFormDeskProfile?(authUserId: string): Promise<FormDeskPermissionProfile | null>
  provisionFormDeskProfile?(
    authUserId: string,
    input: ModuleProfileProvisionInput,
  ): Promise<FormDeskPermissionProfile>
  getFormDeskPermissions(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['formdesk']>
  setFormDeskCustomerPermissions(
    authUserId: string,
    input: FormDeskCustomerPermissionUpdateInput,
  ): Promise<FormDeskPermissionProfile>
  setFormDeskRole?(
    authUserId: string,
    input: FormDeskRoleUpdateInput,
  ): Promise<{ profile: FormDeskPermissionProfile; pagePermissions?: ModulePagePermissionState<FormDeskRole> }>
  setFormDeskPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState<FormDeskRole> }>
  getStokaProfile?(authUserId: string): Promise<StokaPermissionProfile | null>
  provisionStokaProfile?(
    authUserId: string,
    input: StokaProfileProvisionInput,
  ): Promise<{ profile: StokaPermissionProfile; rolePermissions: StokaRolePermissionSet[] }>
  getStokaPermissions(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['stoka']>
  setStokaRole(
    authUserId: string,
    input: {
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      role: StokaRole
      status?: StokaLocalStatus
      targetIsPlatformAdmin?: boolean
    },
  ): Promise<{ profile: StokaPermissionProfile; rolePermissions: StokaRolePermissionSet[] }>
  setStokaCustomerScope?(
    authUserId: string,
    input: StokaCustomerScopeUpdateInput,
  ): Promise<{ customerScope: ModuleCustomerScopeState }>
  setStokaPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState<StokaRole> }>
  setStokaDefaultManagedCustomers?(
    authUserId: string,
    input: StokaDefaultManagedCustomersUpdateInput,
  ): Promise<StokaPermissionProfile>
  getSealProfile?(authUserId: string): Promise<SealPermissionProfile | null>
  provisionSealProfile?(
    authUserId: string,
    input: ModuleProfileProvisionInput,
  ): Promise<SealPermissionProfile>
  getSealPermissions?(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['seal']>
  setSealRole?(
    authUserId: string,
    input: {
      role: string
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      targetIsPlatformAdmin: boolean
    },
  ): Promise<{ profile: SealPermissionProfile; pagePermissions?: ModulePagePermissionState }>
  setSealStatus?(
    authUserId: string,
    input: {
      status: SealLocalStatus
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      targetIsPlatformAdmin: boolean
    },
  ): Promise<{ profile: SealPermissionProfile; pagePermissions?: ModulePagePermissionState }>
  setSealPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState }>
  getRicherProfile?(authUserId: string, context?: ModulePermissionContext): Promise<RicherPermissionProfile | null>
  provisionRicherProfile?(
    authUserId: string,
    input: RicherProfileProvisionInput,
  ): Promise<RicherPermissionProfile>
  getRicherPermissions?(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['richer']>
  setRicherRole?(
    authUserId: string,
    input: {
      role: RicherRole
      status: RicherLocalStatus
      reason: string
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      targetIsPlatformAdmin: boolean
    },
  ): Promise<{ profile: RicherPermissionProfile; effectiveRole: RicherRole; pagePermissions?: ModulePagePermissionState<RicherRole>; rolePermissionDefaults?: RicherRolePermissionDefault[]; note?: string }>
  setRicherPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState<RicherRole> }>
}

interface CreateHttpModuleAdminClientOptions {
  formdeskBaseUrl?: string
  stokaBaseUrl?: string
  sealBaseUrl?: string
  richerBaseUrl?: string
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function stringArrayValue(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function catalogValue(value: unknown): ModulePagePermissionItem[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(isRecord)
    .map((item) => ({
      key: stringValue(item.key),
      label: stringValue(item.label),
      group: stringValue(item.group),
      ...(item.overrideable === false ? { overrideable: false } : {}),
      ...(stringValue(item.overrideReason) ? { overrideReason: stringValue(item.overrideReason) } : {}),
    }))
    .filter((item) => item.key && item.label && item.group)
}

function overrideObjectValue(value: unknown): { allow: string[]; deny: string[] } {
  if (Array.isArray(value)) {
    const overrides = { allow: [] as string[], deny: [] as string[] }
    for (const item of value.filter(isRecord)) {
      const key = stringValue(item.key)
      if (!key) continue
      if (item.effect === 'allow') overrides.allow.push(key)
      if (item.effect === 'deny') overrides.deny.push(key)
    }
    return overrides
  }

  if (!isRecord(value)) {
    return { allow: [], deny: [] }
  }

  return {
    allow: stringArrayValue(value.allow),
    deny: stringArrayValue(value.deny),
  }
}

function roleLabel(moduleKey: ModuleKey, role: string, payload: Record<string, unknown>): string {
  const roles = Array.isArray(payload.roles) ? payload.roles.filter(isRecord) : []
  const roleMatch = roles.find((item) => item.role === role)
  const roleMatchLabel = stringValue(roleMatch?.label)
  if (roleMatchLabel) return roleMatchLabel

  const rolePermissions = Array.isArray(payload.rolePermissions) ? payload.rolePermissions.filter(isRecord) : []
  const permissionMatch = rolePermissions.find((item) => item.role === role)
  const permissionMatchLabel = stringValue(permissionMatch?.label)
  if (permissionMatchLabel) return permissionMatchLabel

  if (moduleKey === 'formdesk') {
    if (role === 'admin') return '管理员'
    if (role === 'user') return '普通用户'
  }

  if (moduleKey === 'stoka') {
    if (role === 'admin') return '管理员'
    if (role === 'planner') return '内部计划员'
    if (role === 'sales_assistant') return '销售助理'
    if (role === 'key_account') return 'KA'
    if (role === 'upstream_china') return '库存更新员'
    if (role === 'upstream_singapore') return '船期计划员'
    if (role === 'dashboard_viewer') return '总览看板账号'
  }

  if (moduleKey === 'seal') {
    if (role === 'admin') return 'Seal 管理员'
    if (role === 'operator') return '用印员'
    if (role === 'viewer') return '查阅员'
  }

  if (moduleKey === 'richer') {
    if (role === 'admin') return '管理员'
    if (role === 'finance') return '财务'
    if (role === 'sales') return '业务员'
  }

  return role
}

function defaultKeysFromRoleCatalog(role: string, payload: Record<string, unknown>): string[] {
  const roles = Array.isArray(payload.roles) ? payload.roles.filter(isRecord) : []
  const roleMatch = roles.find((item) => item.role === role)
  return stringArrayValue(roleMatch?.defaultPermissions)
}

function rolePermissionDefaultsFromPayload<Role extends string = string>(
  payload: Record<string, unknown>,
): ModuleRolePermissionDefault<Role>[] {
  const explicitDefaults = Array.isArray(payload.rolePermissionDefaults)
    ? payload.rolePermissionDefaults.filter(isRecord)
    : []
  const roleCatalog = Array.isArray(payload.roles) ? payload.roles.filter(isRecord) : []
  const source = explicitDefaults.length > 0 ? explicitDefaults : roleCatalog

  return source
    .map((item) => {
      const role = stringValue(item.role)
      const label = stringValue(item.label)
      const defaultPermissionKeys = stringArrayValue(
        item.defaultPermissionKeys ?? item.defaultPermissions,
      )

      return role && label
        ? { role: role as Role, label, defaultPermissionKeys }
        : null
    })
    .filter((item): item is ModuleRolePermissionDefault<Role> => item !== null)
}

function pagePermissionStateFromPayload<Role extends string = string>(
  moduleKey: ModuleKey,
  payload: unknown,
): ModulePagePermissionState<Role> | undefined {
  if (!isRecord(payload)) return undefined
  if (isRecord(payload.pagePermissions)) return payload.pagePermissions as unknown as ModulePagePermissionState<Role>

  const profile = isRecord(payload.profile) ? payload.profile : {}
  const modulePermissions = isRecord(profile.modulePermissions) ? profile.modulePermissions : null

  if (modulePermissions) {
    const role = stringValue(modulePermissions.role) || stringValue(profile.role)
    return {
      catalog: catalogValue(payload.permissionCatalog),
      role: role as Role,
      roleLabel: roleLabel(moduleKey, role, payload),
      roleDefaultPermissionKeys: stringArrayValue(modulePermissions.defaultPermissionKeys),
      overrides: overrideObjectValue(modulePermissions.overrides),
      effectivePermissionKeys: stringArrayValue(modulePermissions.effectivePermissionKeys),
      locked: modulePermissions.locked === true,
    }
  }

  const role = stringValue(payload.role) || stringValue(profile.role)
  const effectivePermissionKeys = stringArrayValue(payload.effectivePermissions)
  const catalog = catalogValue(payload.permissionCatalog)

  if (!role && effectivePermissionKeys.length === 0 && catalog.length === 0) {
    return undefined
  }

  return {
    catalog,
    role: role as Role,
    roleLabel: roleLabel(moduleKey, role, payload),
    roleDefaultPermissionKeys: defaultKeysFromRoleCatalog(role, payload),
    overrides: overrideObjectValue(payload.overrides),
    effectivePermissionKeys,
    locked: payload.locked === true,
  }
}

function formDeskProfileValue(value: unknown): FormDeskPermissionProfile | null {
  if (!isRecord(value)) return null

  const role = stringValue(value.role)

  return {
    authUserId: stringValue(value.authUserId),
    id: stringValue(value.id),
    username: stringValue(value.username),
    displayName: stringValue(value.displayName),
    ...(role ? { role: role as FormDeskRole } : {}),
    customerIds: stringArrayValue(value.customerIds),
    updatedAt: value.updatedAt,
  }
}

function normalizeFormDeskPermissions(
  payload: unknown,
  customers: FormDeskCustomerPermissionOption[] = [],
): ModuleBusinessPermissions['formdesk'] {
  const record = isRecord(payload) ? payload : {}
  const pagePermissions = pagePermissionStateFromPayload<FormDeskRole>('formdesk', record)
  const rolePermissionDefaults = rolePermissionDefaultsFromPayload<FormDeskRole>(record)

  return {
    profile: formDeskProfileValue(record.profile),
    customers: (record.customers as FormDeskCustomerPermissionOption[] | undefined) ?? customers,
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
  }
}

function normalizeStokaCustomerScope(payload: unknown, pagePermissions?: ModulePagePermissionState): ModuleCustomerScopeState | undefined {
  const record = isRecord(payload) ? payload : {}
  if (isRecord(record.customerScope)) {
    return {
      customerIds: stringArrayValue(record.customerScope.customerIds),
      locked: record.customerScope.locked === true,
    }
  }

  const profile = isRecord(record.profile) ? record.profile : {}
  if (!isRecord(profile.customerScope)) {
    return undefined
  }

  return {
    customerIds: stringArrayValue(profile.customerScope.customerIds),
    locked: pagePermissions?.locked === true,
  }
}

function normalizeStokaPermissions(
  payload: unknown,
  customers: StokaCustomerPermissionOption[] = [],
): ModuleBusinessPermissions['stoka'] {
  const record = isRecord(payload) ? payload : {}
  const pagePermissions = pagePermissionStateFromPayload<StokaRole>('stoka', record)
  const customerScope = normalizeStokaCustomerScope(record, pagePermissions)
  const rolePermissionDefaults = rolePermissionDefaultsFromPayload<StokaRole>(record)

  return {
    profile: (record.profile as StokaPermissionProfile | null | undefined) ?? null,
    rolePermissions: (record.rolePermissions as StokaRolePermissionSet[] | undefined) ?? [],
    customers: (record.customers as StokaCustomerPermissionOption[] | undefined) ?? customers,
    ...(customerScope ? { customerScope } : {}),
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
  }
}

function normalizeSealPermissions(payload: unknown): ModuleBusinessPermissions['seal'] {
  const record = isRecord(payload) ? payload : {}
  const pagePermissions = pagePermissionStateFromPayload('seal', record)
  const rolePermissionDefaults = rolePermissionDefaultsFromPayload(record)
  const note = stringValue(record.note)

  return {
    profile: (record.profile as SealPermissionProfile | null | undefined) ?? null,
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
    ...(note ? { note } : {}),
  }
}

function normalizeRicherPermissions(payload: unknown): ModuleBusinessPermissions['richer'] {
  const record = isRecord(payload) ? payload : {}
  const pagePermissions = pagePermissionStateFromPayload<RicherRole>('richer', record)
  const effectiveRole = stringValue(record.effectiveRole) as RicherRole
  const rolePermissionDefaults = Array.isArray(record.rolePermissionDefaults)
    ? record.rolePermissionDefaults.filter(isRecord).map((item) => ({
      role: stringValue(item.role) as RicherRole,
      label: stringValue(item.label),
      defaultPermissionKeys: stringArrayValue(item.defaultPermissionKeys),
    })).filter((item) => item.role === 'admin' || item.role === 'finance' || item.role === 'sales')
    : []
  const note = stringValue(record.note)

  return {
    profile: (record.profile as RicherPermissionProfile | null | undefined) ?? null,
    ...(effectiveRole ? { effectiveRole } : {}),
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
    ...(note ? { note } : {}),
  }
}

function permissionOverridePayload(input: PagePermissionOverrideUpdateInput) {
  return {
    allow: input.allowKeys,
    deny: input.denyKeys,
    actorAuthUserId: input.actorAuthUserId,
    actorUsername: input.actorUsername,
    actorDisplayName: input.actorDisplayName,
    targetIsPlatformAdmin: input.targetIsPlatformAdmin,
  }
}

function sealPermissionOverridePayload(input: PagePermissionOverrideUpdateInput) {
  return {
    overrides: [
      ...input.allowKeys.map((key) => ({ key, effect: 'allow' })),
      ...input.denyKeys.map((key) => ({ key, effect: 'deny' })),
    ],
    actorAuthUserId: input.actorAuthUserId,
    actorUsername: input.actorUsername,
    actorDisplayName: input.actorDisplayName,
    targetIsPlatformAdmin: input.targetIsPlatformAdmin,
  }
}

async function requestJsonWithTimeout<T>(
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
  internalToken,
  requestTimeoutMs,
}: CreateHttpModuleAdminClientOptions): ModuleConnectionDiagnosticsProvider {
  const normalizedFormDeskBaseUrl = normalizeBaseUrl(formdeskBaseUrl)
  const normalizedStokaBaseUrl = normalizeBaseUrl(stokaBaseUrl)
  const normalizedSealBaseUrl = normalizeBaseUrl(sealBaseUrl)
  const normalizedRicherBaseUrl = normalizeBaseUrl(richerBaseUrl)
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
  ])
}

export function createHttpModuleAdminClient({
  formdeskBaseUrl,
  stokaBaseUrl,
  sealBaseUrl,
  richerBaseUrl,
  internalToken,
  requestTimeoutMs,
}: CreateHttpModuleAdminClientOptions): ModuleAdminClient | null {
  const normalizedFormDeskBaseUrl = normalizeBaseUrl(formdeskBaseUrl)
  const normalizedStokaBaseUrl = normalizeBaseUrl(stokaBaseUrl)
  const normalizedSealBaseUrl = normalizeBaseUrl(sealBaseUrl)
  const normalizedRicherBaseUrl = normalizeBaseUrl(richerBaseUrl)
  const normalizedInternalToken = internalToken?.trim()
  const timeoutMs = requestTimeout(requestTimeoutMs)

  if (!normalizedInternalToken) {
    return null
  }

  if (!normalizedFormDeskBaseUrl && !normalizedStokaBaseUrl && !normalizedSealBaseUrl && !normalizedRicherBaseUrl) {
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
  }
}
