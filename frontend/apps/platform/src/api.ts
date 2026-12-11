import type {
  AppCustomerScopeStateDto,
  AppPagePermissionStateDto,
  AppPermissionCatalogEntryDto,
  AppRolePermissionDefaultDto,
  BusinessPermissionCatalogItemDto,
  BusinessPermissionOverrideDto,
  CapabilityAppDto,
  CapabilityStateDto,
  FormDeskRoleDto,
  PactaBusinessPermissionsDto,
  PactaCustomerGroupOptionDto,
  PactaPermissionProfileDto,
  PactaRoleDto,
  PlatformModulePermissionResultDto,
  RicherLocalStatusDto,
  RicherRoleDto,
  SealLocalStatusDto,
  StokaLocalStatusDto,
  StokaRoleDto,
} from '@trada/contracts/platform'
import { createBrowserTransport, sanitizeErrorMessage } from '@trada/shared/browserTransport'
import { MODULE_KEYS, type ModuleGrant, type ModuleKey, type ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

export type AccountStatus = 'active' | 'disabled'
export type AccountType = 'standard' | 'platform_admin'

export interface PublicAccount {
  id: string
  username: string
  displayName: string
  platformRoleLabel?: string
  status: AccountStatus
  isPlatformAdmin: boolean
  mustChangePassword: boolean
  managerAccountId?: string | null
  roleTemplateId?: string | null
  inOrgTree?: boolean
  lastLoginAt?: string | null
  lastActiveAt?: string | null
  lastLoginDevice?: string | null
  createdAt: string
  updatedAt: string
}

export interface TemplateGrantOverrides {
  extraModules: ModuleKey[]
  missingModules: ModuleKey[]
}

export interface RoleTemplateModuleRoles {
  formdesk?: FormDeskRole
  stoka?: StokaRole
  seal?: 'admin' | 'operator'
  richer?: RicherRole
  pacta?: PactaRole
}

export type RoleTemplateModulePermissions = Partial<Record<ModuleKey, string[]>>

export interface RoleTemplate {
  id: string
  name: string
  description: string
  moduleKeys: ModuleKey[]
  moduleRoles: RoleTemplateModuleRoles
  modulePermissions?: RoleTemplateModulePermissions
  assignedAccountCount: number
  createdAt: string
  updatedAt: string
}

export interface OrgTreeAccount extends AccountWithGrants {
  managerAccountId: string | null
  roleTemplateId: string | null
  inOrgTree?: boolean
  directSubordinateCount: number
  totalSubordinateCount: number
}

export interface RoleTemplateSyncResult {
  applied: boolean
  skippedForPlatformAdmin: boolean
  enabledModules: ModuleKey[]
  revokedModules?: ModuleKey[]
  syncedRoles: Array<{ moduleKey: ModuleKey; role: string }>
  syncedPermissions?: Array<{ moduleKey: ModuleKey; permissionKeys: string[] }>
  warnings: Array<{ moduleKey: ModuleKey; message: string }>
}

export interface SaveRoleTemplatePayload {
  name: string
  description?: string
  moduleKeys: ModuleKey[]
  moduleRoles?: RoleTemplateModuleRoles
  modulePermissions?: RoleTemplateModulePermissions
}

export type AppPermissionCatalogEntry = Omit<AppPermissionCatalogEntryDto, 'moduleKey' | 'catalog'> & {
  moduleKey: ModuleKey
  catalog: Array<BusinessPermissionCatalogItemDto & { adminOnly?: boolean; requires?: string[] }>
}

export interface CurrentAccount extends PublicAccount {
  grants: ModuleGrant[]
  isOnline?: boolean
  feishuBound?: boolean
  roleTemplateName?: string | null
  templateGrantOverrides?: TemplateGrantOverrides
  readonlyPreview?: ReadOnlyPreviewContext
}

export type AccountWithGrants = CurrentAccount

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
  phone?: string
  role?: FormDeskRole
  customerIds: string[]
  updatedAt: string
}

export type FormDeskRole = FormDeskRoleDto
export type StokaRole = StokaRoleDto
export type StokaLocalStatus = StokaLocalStatusDto
export type RicherRole = RicherRoleDto
export type RicherLocalStatus = RicherLocalStatusDto
export type SealLocalStatus = SealLocalStatusDto
export type PactaRole = PactaRoleDto
export type PactaCustomerGroupOption = PactaCustomerGroupOptionDto
export type PactaPermissionProfile = PactaPermissionProfileDto
export type PactaBusinessPermissions = PactaBusinessPermissionsDto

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
  status: StokaLocalStatus
  defaultManagedCustomerIds: string[]
  customerScope?: AppCustomerScopeState
  modulePermissions: {
    mode: 'role-only' | 'role-overrides'
    role: StokaRole
    locked?: boolean
    permissions: StokaRolePermissionItem[]
    defaultPermissionKeys?: string[]
    overrides?: BusinessPermissionOverride
    effectivePermissionKeys?: string[]
  }
  updatedAt: string
}

export type BusinessPermissionOverride = BusinessPermissionOverrideDto
export type BusinessPermissionCatalogItem = BusinessPermissionCatalogItemDto
export type AppPagePermissionState<Role extends string = string> = AppPagePermissionStateDto<Role>
export type AppRolePermissionDefault<Role extends string = string> = AppRolePermissionDefaultDto<Role>
export type AppCustomerScopeState = AppCustomerScopeStateDto
export type ModulePermissionResult<T> = PlatformModulePermissionResultDto<T>

export interface FormDeskBusinessPermissions {
  profile: FormDeskPermissionProfile | null
  customers: FormDeskCustomerPermissionOption[]
  pagePermissions?: AppPagePermissionState<FormDeskRole>
  rolePermissionDefaults?: AppRolePermissionDefault<FormDeskRole>[]
}

export interface StokaBusinessPermissions {
  profile: StokaPermissionProfile | null
  rolePermissions: StokaRolePermissionSet[]
  customers: StokaCustomerPermissionOption[]
  customerScope?: AppCustomerScopeState
  pagePermissions?: AppPagePermissionState<StokaRole>
  rolePermissionDefaults?: AppRolePermissionDefault<StokaRole>[]
}

export interface SealPermissionProfile {
  authUserId: string
  username: string
  displayName: string
  role?: string
  status: SealLocalStatus
  createdAt: string
  updatedAt: string
}

export interface SealBusinessPermissions {
  profile: SealPermissionProfile | null
  pagePermissions?: AppPagePermissionState
  rolePermissionDefaults?: AppRolePermissionDefault[]
  note: string
}

export interface RicherPermissionProfile {
  authUserId: string
  id: string
  displayName: string
  role: RicherRole
  status: RicherLocalStatus
  createdAt: string
  updatedAt: string
}

export interface RicherBusinessPermissions {
  profile: RicherPermissionProfile | null
  effectiveRole?: RicherRole
  pagePermissions?: AppPagePermissionState<RicherRole>
  rolePermissionDefaults?: Array<{
    role: RicherRole
    label: string
    defaultPermissionKeys: string[]
  }>
  note?: string
}

export interface ModuleAccessStatus {
  readError?: boolean
  moduleKey: ModuleKey
  grantEnabled: boolean
  profileLinked: boolean
  localStatus: 'active' | 'inactive' | null
  canOpen: boolean
  blockingReason: string | null
}

export type ModuleAccessStatusResponse = Record<ModuleKey, ModuleAccessStatus>

export interface PermissionDebugLaunch {
  actorAccountId: string
  targetAccountId: string
  moduleKey: ModuleKey
  launchUrl: string
  expiresAt: string
}

export interface TemporaryPasswordCredential {
  username: string
  password: string
}

export interface LoginRecord {
  id: string
  accountId: string
  username: string
  displayName: string
  action?: string
  loggedInAt: string
  userAgent: string
  deviceName?: string
  clientIp?: string
}

export interface LoginRecordsQuery {
  accountId?: string
  actions?: string[]
  q?: string
  limit?: number
  offset?: number
}

export interface SoftwareMemberAccountSummary extends PublicAccount {
  isOnline: boolean
  feishuBound: boolean
  roleTemplateName: string | null
}

export interface SoftwareAccessMember {
  account: SoftwareMemberAccountSummary
  grant: ModuleGrant
  capabilities?: ModulePermissionResult<CapabilityState>
  businessPermission?: ModulePermissionResult<
    | FormDeskBusinessPermissions
    | StokaBusinessPermissions
    | SealBusinessPermissions
    | RicherBusinessPermissions
    | PactaBusinessPermissions
  >
  subordinateAccountIds?: string[]
}

export interface SoftwareMembersResponse {
  moduleKey: ModuleKey
  paradigm: 'role_scope' | 'capability'
  members: SoftwareAccessMember[]
  customerGroups?: PactaCustomerGroupOption[]
}

export interface BatchGrantSoftwareResult {
  moduleKey: ModuleKey
  grantedAccountIds: string[]
  skippedAccountIds: string[]
  warnings: Array<{ accountId: string; message: string }>
}

export type ModuleConnectionStatus =
  | 'ok'
  | 'unconfigured'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'module_error'
  | 'connection'

export interface ModuleConnectionDiagnostic {
  moduleKey: ModuleKey
  label: string
  configured: boolean
  baseUrl: {
    origin: string
    path: string
  } | null
  status: ModuleConnectionStatus
  errorCategory: Exclude<ModuleConnectionStatus, 'ok'> | null
  message: string
  checkedAt: string
}

export interface BusinessPermissions {
  formdesk: ModulePermissionResult<FormDeskBusinessPermissions>
  stoka: ModulePermissionResult<StokaBusinessPermissions>
  seal: ModulePermissionResult<SealBusinessPermissions>
  richer: ModulePermissionResult<RicherBusinessPermissions>
  pacta?: ModulePermissionResult<PactaBusinessPermissions>
}

interface ApiErrorBody {
  message?: string
  code?: string
  committed?: boolean
  retryable?: boolean
}

export class PassAuthApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly committed?: boolean
  readonly retryable?: boolean

  constructor(status: number, body: ApiErrorBody, mutation: boolean) {
    super(mutation && body.committed === true
      ? '账号操作已提交，但同步或收尾未完成。请勿重复保存，请刷新页面核对；仍有差异时联系管理员。'
      : body.message || 'PassAuth 请求失败')
    this.name = 'PassAuthApiError'
    this.status = status
    this.code = body.code
    this.committed = body.committed
    this.retryable = body.retryable
  }
}

export function requestErrorMessage(error: unknown, fallback: string): string {
  return error instanceof PassAuthApiError ? sanitizeErrorMessage(error.message, fallback) : fallback
}

export const SESSION_EXPIRED_EVENT = 'passauth:session-expired'

function notifySessionExpired(path: string) {
  if (path.includes('/auth/logout')) {
    return
  }

  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
}

function defaultApiBasePath(): string {
  return TRADA_API_BASE_PATHS.passauth
}

function apiBasePath(): string {
  return import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || defaultApiBasePath()
}

function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const transport = createBrowserTransport({
    apiBasePath: apiBasePath(),
    credentials: 'same-origin',
    onSessionExpired: notifySessionExpired,
    onErrorResponse: ({ init, response, body }) => {
      let parsed: ApiErrorBody = {}
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        const fields = body as Record<string, unknown>
        parsed = {
          ...(typeof fields.message === 'string' ? { message: fields.message } : {}),
          ...(typeof fields.code === 'string' ? { code: fields.code } : {}),
          ...(typeof fields.committed === 'boolean' ? { committed: fields.committed } : {}),
          ...(typeof fields.retryable === 'boolean' ? { retryable: fields.retryable } : {}),
        }
      }
      const mutation = !['GET', 'HEAD', 'OPTIONS'].includes((init?.method ?? 'GET').toUpperCase())
      return new PassAuthApiError(response.status, parsed, mutation)
    },
  })
  return transport.requestJson<T>(path, options)
}

export async function getCurrentAccount() {
  return requestJson<{ account: CurrentAccount | null }>('/api/auth/me')
}

export async function login(username: string, password: string, trustDevice = false) {
  return requestJson<{ account: CurrentAccount }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password, ...(trustDevice ? { trustDevice } : {}) }),
  })
}

export async function logout() {
  return requestJson<{ ok: true }>('/api/auth/logout', { method: 'POST' })
}

export interface TrustedDevice {
  id: string
  name: string
  lastActivityAt: string
  expiresAt: string
  current: boolean
}

export function listTrustedDevices(signal: AbortSignal) {
  return requestJson<{ devices: TrustedDevice[] }>('/api/auth/trusted-devices', { signal })
}

export function removeTrustedDevice(id: string) {
  return requestJson<{ current: boolean }>(`/api/auth/trusted-devices/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export interface ChangeOwnPasswordResponse {
  ok: true
  account?: CurrentAccount
  trusted?: boolean
}

export async function changeOwnPassword(currentPassword: string, newPassword: string, trustDevice?: boolean) {
  return requestJson<ChangeOwnPasswordResponse>('/api/auth/password', {
    method: 'POST',
    body: JSON.stringify({
      currentPassword,
      newPassword,
      ...(trustDevice ? { trustDevice: true } : {}),
    }),
  })
}

export async function listAccounts() {
  return requestJson<{ accounts: AccountWithGrants[] }>('/api/passauth/accounts')
}

export async function listLoginRecords(query?: LoginRecordsQuery) {
  const params = new URLSearchParams()
  if (query?.accountId) params.set('accountId', query.accountId)
  if (query?.actions && query.actions.length > 0) params.set('actions', query.actions.join(','))
  if (query?.q?.trim()) params.set('q', query.q.trim())
  if (typeof query?.limit === 'number') params.set('limit', String(query.limit))
  if (typeof query?.offset === 'number') params.set('offset', String(query.offset))
  const suffix = params.toString() ? `?${params.toString()}` : ''
  return requestJson<{ records: LoginRecord[]; total?: number }>(`/api/passauth/login-records${suffix}`)
}

export async function listAccountTrustedDevices(accountId: string) {
  return requestJson<{ devices: TrustedDevice[] }>(`/api/passauth/accounts/${encodeURIComponent(accountId)}/trusted-devices`)
}

export async function getSoftwareMembers(moduleKey: ModuleKey, includeDisabled = false) {
  const suffix = includeDisabled ? '?includeDisabled=true' : ''
  return requestJson<SoftwareMembersResponse>(`/api/passauth/apps/${encodeURIComponent(moduleKey)}/members${suffix}`)
}

export async function batchGrantSoftwareAccess(moduleKey: ModuleKey, accountIds: string[], role?: string) {
  return requestJson<BatchGrantSoftwareResult>(`/api/passauth/apps/${encodeURIComponent(moduleKey)}/grants`, {
    method: 'POST',
    body: JSON.stringify({ accountIds, ...(role ? { role } : {}) }),
  })
}

export async function getSystemConnections() {
  return requestJson<{ connections: ModuleConnectionDiagnostic[] }>('/api/passauth/system/connections')
}

export async function createAccount(username: string, displayName: string, accountType: AccountType) {
  return requestJson<{ account: AccountWithGrants; credential: TemporaryPasswordCredential }>('/api/passauth/accounts', {
    method: 'POST',
    body: JSON.stringify({ username, displayName, accountType }),
  })
}

export async function setAccountProfile(
  accountId: string,
  displayName: string,
  accountType: AccountType,
  confirmation?: string,
) {
  return requestJson<{ account: AccountWithGrants }>(`/api/passauth/accounts/${accountId}/profile`, {
    method: 'PATCH',
    body: JSON.stringify(confirmation ? { displayName, accountType, confirmation } : { displayName, accountType }),
  })
}

export async function setPlatformRoleLabel(accountId: string, roleLabel: string) {
  return requestJson<{ account: AccountWithGrants }>(`/api/passauth/accounts/${accountId}/platform-role-label`, {
    method: 'PUT',
    body: JSON.stringify({ roleLabel }),
  })
}

export async function setAccountStatus(accountId: string, status: AccountStatus, confirmation: string) {
  return requestJson<{ account: PublicAccount }>(`/api/passauth/accounts/${accountId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, confirmation }),
  })
}

export async function resetAccountPassword(
  accountId: string,
  newPassword: string,
  confirmation: string,
  mustChangePassword: boolean,
) {
  return requestJson<{ ok: true; account: AccountWithGrants }>(`/api/passauth/accounts/${accountId}/password-reset`, {
    method: 'POST',
    body: JSON.stringify({ newPassword, confirmation, mustChangePassword }),
  })
}

export async function generateAccountTemporaryPassword(accountId: string) {
  return requestJson<{ account: AccountWithGrants; credential: TemporaryPasswordCredential }>(
    `/api/passauth/accounts/${accountId}/temporary-password`,
    { method: 'POST' },
  )
}

export interface ModuleGrantPermissionSyncResult {
  source: 'role_template_permissions' | 'role_template_role' | 'minimal_default' | 'skipped'
  roleTemplateName?: string | null
  role?: string
  permissionKeys?: string[]
  warning?: string
}

export async function setModuleGrant(
  accountId: string,
  moduleKey: ModuleKey,
  enabled: boolean,
  confirmation?: string,
  roleLabel?: string,
) {
  const payload = {
    enabled,
    ...(confirmation ? { confirmation } : {}),
    ...(roleLabel !== undefined ? { roleLabel } : {}),
  }

  return requestJson<{ grant: ModuleGrant; permissionSync?: ModuleGrantPermissionSyncResult }>(
    `/api/passauth/accounts/${accountId}/module-grants/${moduleKey}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  )
}

export async function setModuleRoleLabel(accountId: string, moduleKey: ModuleKey, roleLabel: string) {
  return requestJson<{ grant: ModuleGrant }>(
    `/api/passauth/accounts/${accountId}/module-grants/${moduleKey}/role-label`,
    {
      method: 'PUT',
      body: JSON.stringify({ roleLabel }),
    },
  )
}

export async function getBusinessPermissions(accountId: string, moduleKey?: keyof BusinessPermissions): Promise<BusinessPermissions> {
  if (moduleKey) {
    const response = await requestJson<BusinessPermissions>(`/api/passauth/accounts/${accountId}/business-permissions?moduleKey=${moduleKey}`)
    if (!response?.[moduleKey] || typeof response[moduleKey]?.ok !== 'boolean') throw new Error('该 App 权限响应无效')
    return response
  }
  const keys = ['formdesk', 'stoka', 'seal', 'richer', 'pacta'] as const
  const entries = await Promise.all(keys.map(async key => {
    try { return [key, (await getBusinessPermissions(accountId, key))[key]] as const }
    catch (error) {
      if (error instanceof PassAuthApiError && error.status === 401) throw error
      return [key, { ok: false, error: { status: 503, category: 'unavailable', message: requestErrorMessage(error, '该 App 权限暂不可用') } }] as const
    }
  }))
  return Object.fromEntries(entries) as unknown as BusinessPermissions
}

export type CapabilityApp = CapabilityAppDto
export type CapabilityState = CapabilityStateDto
export interface CapabilityResponse { permissions: CapabilityState; accessStatus: ModuleAccessStatus }
export function getCapabilities(accountId: string, app: CapabilityApp) {
  return requestJson<CapabilityResponse>(`/api/passauth/accounts/${accountId}/capabilities/${app}`)
}
export function setCapabilities(accountId: string, app: CapabilityApp, deniedKeys: string[], version: number) {
  return requestJson<CapabilityResponse>(`/api/passauth/accounts/${accountId}/capabilities/${app}`, { method: 'PUT', body: JSON.stringify({ deniedKeys, version }) })
}

export async function getModuleAccessStatus(accountId: string, moduleKey?: ModuleKey): Promise<ModuleAccessStatusResponse> {
  if (moduleKey) return requestJson<ModuleAccessStatusResponse>(`/api/passauth/accounts/${accountId}/module-access-status?moduleKey=${moduleKey}`)
  const entries = await Promise.all(MODULE_KEYS.map(async key => {
    try { return [key, (await getModuleAccessStatus(accountId, key))[key]] as const }
    catch (error) {
      if (error instanceof PassAuthApiError && error.status === 401) throw error
      return [key, { moduleKey: key, readError: true, grantEnabled: false, profileLinked: false, localStatus: null, canOpen: false, blockingReason: requestErrorMessage(error, '状态读取失败') }] as const
    }
  }))
  return Object.fromEntries(entries) as ModuleAccessStatusResponse
}

export async function createPermissionDebugLaunch(accountId: string, moduleKey: ModuleKey) {
  return requestJson<{ debug: PermissionDebugLaunch }>(
    `/api/passauth/accounts/${accountId}/permission-debug/${moduleKey}`,
    { method: 'POST' },
  )
}

export async function setFormDeskPhone(accountId: string, phone: string) {
  return requestJson<{ profile: FormDeskPermissionProfile }>(
    `/api/passauth/accounts/${accountId}/business-permissions/formdesk/phone`,
    {
      method: 'PUT',
      body: JSON.stringify({ phone }),
    },
  )
}

export async function setFormDeskCustomerPermissions(accountId: string, customerIds: string[], confirmation?: string) {
  return requestJson<{ profile: FormDeskPermissionProfile }>(
    `/api/passauth/accounts/${accountId}/business-permissions/formdesk/customer-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { customerIds, confirmation } : { customerIds }),
    },
  )
}

export async function setFormDeskRole(accountId: string, role: FormDeskRole, confirmation?: string) {
  return requestJson<{ profile: FormDeskPermissionProfile; pagePermissions?: AppPagePermissionState<FormDeskRole> }>(
    `/api/passauth/accounts/${accountId}/business-permissions/formdesk/role`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { role, confirmation } : { role }),
    },
  )
}

export async function setFormDeskPagePermissions(
  accountId: string,
  allowKeys: string[],
  denyKeys: string[],
  confirmation?: string,
) {
  return requestJson<{ pagePermissions: AppPagePermissionState<FormDeskRole> }>(
    `/api/passauth/accounts/${accountId}/business-permissions/formdesk/page-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { allowKeys, denyKeys, confirmation } : { allowKeys, denyKeys }),
    },
  )
}

export async function setStokaBusinessRole(
  accountId: string,
  role: StokaRole,
  status: StokaLocalStatus,
  confirmation?: string,
) {
  return requestJson<{ profile: StokaPermissionProfile; rolePermissions?: StokaRolePermissionSet[] }>(
    `/api/passauth/accounts/${accountId}/business-permissions/stoka/role`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { role, status, confirmation } : { role, status }),
    },
  )
}

export async function setStokaCustomerScope(accountId: string, customerIds: string[], confirmation?: string) {
  return requestJson<{ customerScope: AppCustomerScopeState }>(
    `/api/passauth/accounts/${accountId}/business-permissions/stoka/customer-scope`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { customerIds, confirmation } : { customerIds }),
    },
  )
}

export async function setStokaPagePermissions(
  accountId: string,
  allowKeys: string[],
  denyKeys: string[],
  confirmation?: string,
) {
  return requestJson<{ pagePermissions: AppPagePermissionState<StokaRole> }>(
    `/api/passauth/accounts/${accountId}/business-permissions/stoka/page-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { allowKeys, denyKeys, confirmation } : { allowKeys, denyKeys }),
    },
  )
}

export async function setStokaDefaultManagedCustomers(accountId: string, customerIds: string[], confirmation?: string) {
  return requestJson<{ profile: StokaPermissionProfile }>(
    `/api/passauth/accounts/${accountId}/business-permissions/stoka/default-managed-customers`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { customerIds, confirmation } : { customerIds }),
    },
  )
}

export async function setSealRole(accountId: string, role: string, confirmation?: string) {
  return requestJson<{ profile: SealPermissionProfile; pagePermissions?: AppPagePermissionState }>(
    `/api/passauth/accounts/${accountId}/business-permissions/seal/role`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { role, confirmation } : { role }),
    },
  )
}

export async function setSealStatus(accountId: string, status: SealLocalStatus, confirmation?: string) {
  return requestJson<{ profile: SealPermissionProfile; pagePermissions?: AppPagePermissionState }>(
    `/api/passauth/accounts/${accountId}/business-permissions/seal/status`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { status, confirmation } : { status }),
    },
  )
}

export async function setSealPagePermissions(
  accountId: string,
  allowKeys: string[],
  denyKeys: string[],
  confirmation?: string,
) {
  return requestJson<{ pagePermissions: AppPagePermissionState }>(
    `/api/passauth/accounts/${accountId}/business-permissions/seal/page-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { allowKeys, denyKeys, confirmation } : { allowKeys, denyKeys }),
    },
  )
}

export async function setRicherRole(
  accountId: string,
  role: RicherRole,
  status: RicherLocalStatus,
  confirmation?: string,
) {
  return requestJson<RicherBusinessPermissions>(
    `/api/passauth/accounts/${accountId}/business-permissions/richer/role`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { role, status, confirmation } : { role, status }),
    },
  )
}

export async function setRicherPagePermissions(
  accountId: string,
  allowKeys: string[],
  denyKeys: string[],
  confirmation?: string,
) {
  return requestJson<{ pagePermissions: AppPagePermissionState<RicherRole> }>(
    `/api/passauth/accounts/${accountId}/business-permissions/richer/page-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { allowKeys, denyKeys, confirmation } : { allowKeys, denyKeys }),
    },
  )
}

export async function setPactaRole(accountId: string, role: PactaRole, confirmation?: string) {
  return requestJson<{ profile: PactaPermissionProfile }>(
    `/api/passauth/accounts/${accountId}/business-permissions/pacta/role`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { role, confirmation } : { role }),
    },
  )
}

export async function setPactaCustomerGroups(accountId: string, customerGroupIds: string[], confirmation?: string) {
  return requestJson<{ profile: PactaPermissionProfile }>(
    `/api/passauth/accounts/${accountId}/business-permissions/pacta/customer-groups`,
    {
      method: 'PUT',
      body: JSON.stringify(confirmation ? { customerGroupIds, confirmation } : { customerGroupIds }),
    },
  )
}

export async function getOrgTree() {
  return requestJson<{ accounts: OrgTreeAccount[]; templates: RoleTemplate[] }>('/api/passauth/org-tree')
}

export async function listRoleTemplates() {
  return requestJson<{ templates: RoleTemplate[] }>('/api/passauth/role-templates')
}

export async function createRoleTemplate(payload: SaveRoleTemplatePayload) {
  return requestJson<{ template: RoleTemplate }>('/api/passauth/role-templates', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function updateRoleTemplate(templateId: string, payload: SaveRoleTemplatePayload) {
  return requestJson<{ template: RoleTemplate }>(`/api/passauth/role-templates/${encodeURIComponent(templateId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export async function deleteRoleTemplate(templateId: string) {
  return requestJson<{ ok: true }>(`/api/passauth/role-templates/${encodeURIComponent(templateId)}`, {
    method: 'DELETE',
  })
}

export async function setAccountManager(
  accountId: string,
  managerAccountId: string | null,
  options?: { inOrgTree?: boolean },
) {
  return requestJson<{ account: AccountWithGrants }>(`/api/passauth/accounts/${encodeURIComponent(accountId)}/manager`, {
    method: 'PUT',
    body: JSON.stringify({
      managerAccountId,
      ...(options?.inOrgTree !== undefined ? { inOrgTree: options.inOrgTree } : {}),
    }),
  })
}

export async function getPermissionCatalogs() {
  return requestJson<{ catalogs: AppPermissionCatalogEntry[] }>('/api/passauth/permission-catalogs')
}

export async function setAccountModulePermissions(
  accountId: string,
  moduleKey: ModuleKey,
  permissionKeys: string[],
  confirmation?: string,
) {
  return requestJson<{
    moduleKey: ModuleKey
    permissions?: CapabilityState
    pagePermissions?: AppPagePermissionState
  }>(`/api/passauth/accounts/${encodeURIComponent(accountId)}/permissions/${encodeURIComponent(moduleKey)}`, {
    method: 'PUT',
    body: JSON.stringify(confirmation ? { permissionKeys, confirmation } : { permissionKeys }),
  })
}

export async function assignAccountRoleTemplate(
  accountId: string,
  roleTemplateId: string | null,
  applyPermissions = true,
  revokeUnlistedModules = false,
) {
  return requestJson<{ account: AccountWithGrants; syncResult: RoleTemplateSyncResult }>(
    `/api/passauth/accounts/${encodeURIComponent(accountId)}/role-template`,
    {
      method: 'PUT',
      body: JSON.stringify({
        roleTemplateId,
        applyPermissions,
        ...(revokeUnlistedModules ? { revokeUnlistedModules: true } : {}),
      }),
    },
  )
}
