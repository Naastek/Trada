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
  createdAt: string
  updatedAt: string
}

export interface RoleTemplateModuleRoles {
  formdesk?: FormDeskRole
  stoka?: StokaRole
  seal?: 'admin' | 'operator'
  richer?: RicherRole
}

export interface RoleTemplate {
  id: string
  name: string
  description: string
  moduleKeys: ModuleKey[]
  moduleRoles: RoleTemplateModuleRoles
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
  syncedRoles: Array<{ moduleKey: ModuleKey; role: string }>
  warnings: Array<{ moduleKey: ModuleKey; message: string }>
}

export interface SaveRoleTemplatePayload {
  name: string
  description?: string
  moduleKeys: ModuleKey[]
  moduleRoles: RoleTemplateModuleRoles
}

export interface CurrentAccount extends PublicAccount {
  grants: ModuleGrant[]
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
  role?: FormDeskRole
  customerIds: string[]
  updatedAt: string
}

export type FormDeskRole = 'admin' | 'user'
export type StokaRole = 'admin' | 'planner' | 'sales_assistant' | 'key_account' | 'upstream_china' | 'upstream_singapore' | 'dashboard_viewer'
export type StokaLocalStatus = 'active' | 'inactive'
export type RicherRole = 'admin' | 'finance' | 'sales'
export type RicherLocalStatus = 'active' | 'inactive'
export type SealLocalStatus = 'active' | 'inactive'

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

export interface BusinessPermissionOverride {
  allow: string[]
  deny: string[]
}

export interface BusinessPermissionCatalogItem {
  key: string
  label: string
  group: string
  overrideable?: boolean
  overrideReason?: string
}

export interface AppPagePermissionState<Role extends string = string> {
  catalog: BusinessPermissionCatalogItem[]
  role: Role
  roleLabel: string
  roleDefaultPermissionKeys: string[]
  overrides: BusinessPermissionOverride
  effectivePermissionKeys: string[]
  locked: boolean
}

export interface AppRolePermissionDefault<Role extends string = string> {
  role: Role
  label: string
  defaultPermissionKeys: string[]
}

export interface AppCustomerScopeState {
  customerIds: string[]
  locked: boolean
}

export type ModulePermissionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { status: number; message: string; category: string } }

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
  loggedInAt: string
  userAgent: string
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

const technicalErrorDetail = /(?:[<>]|error|exception|stack|sqlite|sqlstate|sql|node|errno|econn|enotfound|typeerror|referenceerror|http|undefined|null)/i

// A slash inside a business value (for example PNG/JPEG) is not a filesystem path.
const absolutePathDetail = /(?:^|[\s：:（(])(?:\/(?:[^/\s]+\/)*[^/\s]+|[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]+)/

export function requestErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof PassAuthApiError ? error.message.trim() : ''
  if (
    !message ||
    message.length > 160 ||
    technicalErrorDetail.test(message) ||
    absolutePathDetail.test(message)
  ) {
    return fallback
  }

  return /[\u3400-\u9fff]/.test(message) ? message : fallback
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

function apiUrl(path: string): string {
  return path.startsWith('/api') ? `${apiBasePath()}${path.slice('/api'.length)}` : path
}

async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(apiUrl(path), {
    credentials: 'same-origin',
    ...options,
    headers: {
      accept: 'application/json',
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  })

  if (!response.ok) {
    if (response.status === 401) {
      notifySessionExpired(path)
    }

    let body: ApiErrorBody = {}

    try {
      const value: unknown = await response.json()
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const fields = value as Record<string, unknown>
        body = {
          ...(typeof fields.message === 'string' ? { message: fields.message } : {}),
          ...(typeof fields.code === 'string' ? { code: fields.code } : {}),
          ...(typeof fields.committed === 'boolean' ? { committed: fields.committed } : {}),
          ...(typeof fields.retryable === 'boolean' ? { retryable: fields.retryable } : {}),
        }
      }
    } catch {
      body = {}
    }

    const mutation = !['GET', 'HEAD', 'OPTIONS'].includes((options.method ?? 'GET').toUpperCase())
    throw new PassAuthApiError(response.status, body, mutation)
  }

  return (await response.json()) as T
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

export async function changeOwnPassword(currentPassword: string, newPassword: string) {
  return requestJson<{ ok: true }>('/api/auth/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  })
}

export async function listAccounts() {
  return requestJson<{ accounts: AccountWithGrants[] }>('/api/passauth/accounts')
}

export async function listLoginRecords() {
  return requestJson<{ records: LoginRecord[] }>('/api/passauth/login-records')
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

  return requestJson<{ grant: ModuleGrant }>(`/api/passauth/accounts/${accountId}/module-grants/${moduleKey}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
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
    if (!response?.[moduleKey] || typeof response[moduleKey].ok !== 'boolean') throw new Error('该 App 权限响应无效')
    return response
  }
  const keys = ['formdesk', 'stoka', 'seal', 'richer'] as const
  const entries = await Promise.all(keys.map(async key => {
    try { return [key, (await getBusinessPermissions(accountId, key))[key]] as const }
    catch (error) {
      if (error instanceof PassAuthApiError && error.status === 401) throw error
      return [key, { ok: false, error: { status: 503, category: 'unavailable', message: requestErrorMessage(error, '该 App 权限暂不可用') } }] as const
    }
  }))
  return Object.fromEntries(entries) as unknown as BusinessPermissions
}

export type CapabilityApp = 'folio' | 'expenses' | 'calculator' | 'buttercheck' | 'label'
export interface CapabilityState {
  catalog: Array<{ key: string; label: string; group: string; requires?: string[]; adminOnly?: boolean }>
  defaultPermissionKeys: string[]
  effectivePermissionKeys: string[]
  deniedKeys: string[]
  version: number
  locked: boolean
}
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

export async function setFormDeskCustomerPermissions(accountId: string, customerIds: string[], confirmation: string) {
  return requestJson<{ profile: FormDeskPermissionProfile }>(
    `/api/passauth/accounts/${accountId}/business-permissions/formdesk/customer-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify({ customerIds, confirmation }),
    },
  )
}

export async function setFormDeskRole(accountId: string, role: FormDeskRole, confirmation: string) {
  return requestJson<{ profile: FormDeskPermissionProfile; pagePermissions?: AppPagePermissionState<FormDeskRole> }>(
    `/api/passauth/accounts/${accountId}/business-permissions/formdesk/role`,
    {
      method: 'PUT',
      body: JSON.stringify({ role, confirmation }),
    },
  )
}

export async function setFormDeskPagePermissions(
  accountId: string,
  allowKeys: string[],
  denyKeys: string[],
  confirmation: string,
) {
  return requestJson<{ pagePermissions: AppPagePermissionState<FormDeskRole> }>(
    `/api/passauth/accounts/${accountId}/business-permissions/formdesk/page-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify({ allowKeys, denyKeys, confirmation }),
    },
  )
}

export async function setStokaBusinessRole(
  accountId: string,
  role: StokaRole,
  status: StokaLocalStatus,
  confirmation: string,
) {
  return requestJson<{ profile: StokaPermissionProfile; rolePermissions?: StokaRolePermissionSet[] }>(
    `/api/passauth/accounts/${accountId}/business-permissions/stoka/role`,
    {
      method: 'PUT',
      body: JSON.stringify({ role, status, confirmation }),
    },
  )
}

export async function setStokaCustomerScope(accountId: string, customerIds: string[], confirmation: string) {
  return requestJson<{ customerScope: AppCustomerScopeState }>(
    `/api/passauth/accounts/${accountId}/business-permissions/stoka/customer-scope`,
    {
      method: 'PUT',
      body: JSON.stringify({ customerIds, confirmation }),
    },
  )
}

export async function setStokaPagePermissions(
  accountId: string,
  allowKeys: string[],
  denyKeys: string[],
  confirmation: string,
) {
  return requestJson<{ pagePermissions: AppPagePermissionState<StokaRole> }>(
    `/api/passauth/accounts/${accountId}/business-permissions/stoka/page-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify({ allowKeys, denyKeys, confirmation }),
    },
  )
}

export async function setStokaDefaultManagedCustomers(accountId: string, customerIds: string[], confirmation: string) {
  return requestJson<{ profile: StokaPermissionProfile }>(
    `/api/passauth/accounts/${accountId}/business-permissions/stoka/default-managed-customers`,
    {
      method: 'PUT',
      body: JSON.stringify({ customerIds, confirmation }),
    },
  )
}

export async function setSealRole(accountId: string, role: string, confirmation: string) {
  return requestJson<{ profile: SealPermissionProfile; pagePermissions?: AppPagePermissionState }>(
    `/api/passauth/accounts/${accountId}/business-permissions/seal/role`,
    {
      method: 'PUT',
      body: JSON.stringify({ role, confirmation }),
    },
  )
}

export async function setSealStatus(accountId: string, status: SealLocalStatus, confirmation: string) {
  return requestJson<{ profile: SealPermissionProfile; pagePermissions?: AppPagePermissionState }>(
    `/api/passauth/accounts/${accountId}/business-permissions/seal/status`,
    {
      method: 'PUT',
      body: JSON.stringify({ status, confirmation }),
    },
  )
}

export async function setSealPagePermissions(
  accountId: string,
  allowKeys: string[],
  denyKeys: string[],
  confirmation: string,
) {
  return requestJson<{ pagePermissions: AppPagePermissionState }>(
    `/api/passauth/accounts/${accountId}/business-permissions/seal/page-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify({ allowKeys, denyKeys, confirmation }),
    },
  )
}

export async function setRicherRole(
  accountId: string,
  role: RicherRole,
  status: RicherLocalStatus,
  confirmation: string,
) {
  return requestJson<RicherBusinessPermissions>(
    `/api/passauth/accounts/${accountId}/business-permissions/richer/role`,
    {
      method: 'PUT',
      body: JSON.stringify({ role, status, confirmation }),
    },
  )
}

export async function setRicherPagePermissions(
  accountId: string,
  allowKeys: string[],
  denyKeys: string[],
  confirmation: string,
) {
  return requestJson<{ pagePermissions: AppPagePermissionState<RicherRole> }>(
    `/api/passauth/accounts/${accountId}/business-permissions/richer/page-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify({ allowKeys, denyKeys, confirmation }),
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

export async function assignAccountRoleTemplate(
  accountId: string,
  roleTemplateId: string | null,
  applyPermissions = true,
) {
  return requestJson<{ account: AccountWithGrants; syncResult: RoleTemplateSyncResult }>(
    `/api/passauth/accounts/${encodeURIComponent(accountId)}/role-template`,
    {
      method: 'PUT',
      body: JSON.stringify({ roleTemplateId, applyPermissions }),
    },
  )
}
