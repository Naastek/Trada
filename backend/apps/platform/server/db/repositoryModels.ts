import type { DatabaseSync } from 'node:sqlite'
import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'
import type { ReadOnlyPreviewStore } from './readOnlyPreview.js'
import type { PlatformAdminOperationLock, PlatformAdminOperationLockOptions } from './adminOperationLock.js'
import type { ThemePreference, ThemePreferenceSnapshot } from './themePreference.js'
import type {
  DeleteTableViewPreferenceResult,
  SetTableViewPreferenceResult,
  TableViewPreferenceSnapshot,
  TableViewPreferenceSummary,
} from './tableViewPreference.js'

export interface TrustedDevice {
  id: string
  name: string
  lastActivityAt: string
  expiresAt: string
  current: boolean
}

export interface RecentOfflinePresenceAccount {
  id: string
  name: string
  lastOnlineAt: string
}

export type PlatformAccountStatus = 'active' | 'disabled'
export interface PlatformAccount {
  id: string
  username: string
  displayName: string
  platformRoleLabel: string
  passwordHash: string
  status: PlatformAccountStatus
  isPlatformAdmin: boolean
  mustChangePassword: boolean
  managerAccountId: string | null
  roleTemplateId: string | null
  inOrgTree: boolean
  lastLoginAt: string | null
  lastActiveAt: string | null
  lastLoginDevice: string | null
  createdAt: string
  updatedAt: string
}

export type RoleTemplateModuleRoleMap = {
  formdesk?: 'admin' | 'user'
  stoka?: 'admin' | 'planner' | 'sales_assistant' | 'key_account' | 'upstream_china' | 'upstream_singapore' | 'dashboard_viewer'
  seal?: 'admin' | 'operator'
  richer?: 'admin' | 'finance' | 'sales'
  pacta?: 'admin' | 'dispatcher'
}

export type RoleTemplateModulePermissionsMap = Partial<Record<ModuleKey, string[]>>

export interface PlatformRoleTemplate {
  id: string
  name: string
  description: string
  moduleKeys: ModuleKey[]
  moduleRoles: RoleTemplateModuleRoleMap
  modulePermissions: RoleTemplateModulePermissionsMap
  createdAt: string
  updatedAt: string
}

export interface SaveRoleTemplateInput {
  name: string
  description?: string
  moduleKeys: ModuleKey[]
  moduleRoles: RoleTemplateModuleRoleMap
  modulePermissions?: RoleTemplateModulePermissionsMap
}

export interface ProfileSyncSnapshot {
  displayName: string
  isPlatformAdmin: boolean
  status: PlatformAccountStatus
  enabledGrants: Array<{
    moduleKey: ModuleKey
    roleLabel: string
  }>
}

export interface ProfileSyncTarget {
  account: PlatformAccount
  snapshot: ProfileSyncSnapshot
}

export interface ModuleGrantSyncExpectation {
  profile: ProfileSyncSnapshot
  previousGrant: ModuleGrant
}

export interface PlatformAuditLog {
  id: string
  actorAccountId: string
  targetAccountId: string | null
  action: string
  moduleKey: ModuleKey | null
  detail: Record<string, unknown>
  createdAt: string
}

export interface PlatformLoginRecord {
  id: string
  accountId: string
  username: string
  displayName: string
  loggedInAt: string
  userAgent: string
  action?: string
  deviceName?: string
  clientIp?: string
}

export interface ListLoginRecordsOptions {
  accountId?: string
  actions?: readonly string[]
  query?: string
  limit?: number
  offset?: number
}

export interface PermissionDebugSession {
  id: string
  actorAccountId: string
  targetAccountId: string
  moduleKey: ModuleKey
  createdAt: string
  expiresAt: string
  revokedAt: string | null
}

export interface PublicPlatformAccount {
  id: string
  username: string
  displayName: string
  platformRoleLabel?: string
  status: PlatformAccountStatus
  isPlatformAdmin: boolean
  mustChangePassword: boolean
  managerAccountId: string | null
  roleTemplateId: string | null
  inOrgTree: boolean
  lastLoginAt: string | null
  lastActiveAt: string | null
  lastLoginDevice: string | null
  createdAt: string
  updatedAt: string
}

export interface CreateAccountInput {
  username: string
  displayName?: string
  passwordHash: string
  status?: PlatformAccountStatus
  isPlatformAdmin?: boolean
  mustChangePassword?: boolean
}

export interface AuditLogInput {
  actorAccountId: string
  targetAccountId?: string | null
  action: string
  moduleKey?: ModuleKey | null
  detail?: Record<string, unknown>
  createdAt?: string
}

export interface TouchAccountLastOnlineOptions {
  sessionTokenHash?: string
  deviceName?: string | null
  userAgent?: string
  clientIp?: string
}

export type InitialAdminBootstrapOutcome = 'created' | 'already_completed' | 'skipped_nonempty'

export interface InitialAdminBootstrapResult {
  outcome: InitialAdminBootstrapOutcome
  account: PlatformAccount | null
}

export interface PlatformRepository {
  getThemePreference(accountId: string): ThemePreferenceSnapshot
  setThemePreference(accountId: string, theme: ThemePreference, expectedRevision: number): ThemePreferenceSnapshot | null
  listTableViewPreferences(accountId: string): TableViewPreferenceSummary[]
  getTableViewPreference(accountId: string, tableId: string): TableViewPreferenceSnapshot
  setTableViewPreference(
    accountId: string,
    tableId: string,
    schemaVersion: number,
    stateJson: string,
    expectedRevision: number,
  ): SetTableViewPreferenceResult
  deleteTableViewPreference(
    accountId: string,
    tableId: string,
    expectedRevision: number,
  ): DeleteTableViewPreferenceResult
  readonlyPreview(): ReadOnlyPreviewStore
  bootstrapInitialAdmin(input: { username: string; passwordHash: string }): InitialAdminBootstrapResult
  close(): void
  runPlatformAdminOperation<T>(operation: () => Promise<T>): Promise<T>
  countActivePlatformAdmins(): number
  createAccount(input: CreateAccountInput): PlatformAccount
  createAccountWithAudit(input: CreateAccountInput, audit: Omit<AuditLogInput, 'targetAccountId'>): PlatformAccount
  createPermissionDebugSession(input: {
    actorAccountId: string
    targetAccountId: string
    moduleKey: ModuleKey
    expiresAt: string
  }): { session: PermissionDebugSession; token: string }
  createPermissionDebugSessionWithAudit(input: {
    actorAccountId: string
    targetAccountId: string
    moduleKey: ModuleKey
    expiresAt: string
  }, audit: AuditLogInput): { session: PermissionDebugSession; token: string }
  authenticateAccount(username: string, password: string): Promise<PlatformAccount | null>
  createSession(accountId: string, options?: { loginDevice?: string; trustedDeviceName?: string }): string
  createSessionWithAudit(
    accountId: string,
    expected: { passwordHash: string; status: PlatformAccountStatus },
    audit: AuditLogInput,
    options?: { trustedDeviceName?: string; previousToken?: string; loginDevice?: string },
  ): string
  getSession(token: string): { account: PlatformAccount; trusted: boolean } | null
  listTrustedDevices(accountId: string, currentToken: string): TrustedDevice[]
  revokeTrustedDevice(accountId: string, deviceId: string, currentToken: string): { current: boolean; tokenHash: string } | null
  getAccountBySessionToken(token: string): PlatformAccount | null
  refreshSessionToken(token: string, trusted?: boolean): boolean
  getAccountById(accountId: string): PlatformAccount | null
  getProfileSyncTarget(accountId: string): ProfileSyncTarget | null
  getPermissionDebugSessionByToken(token: string, moduleKey: ModuleKey): PermissionDebugSession | null
  getAccountByUsername(username: string): PlatformAccount | null
  getModuleGrant(accountId: string, moduleKey: ModuleKey): ModuleGrant
  listAccounts(): PlatformAccount[]
  listAuditLogs(): PlatformAuditLog[]
  listLoginRecords(options?: ListLoginRecordsOptions): PlatformLoginRecord[]
  countLoginRecords(options?: Omit<ListLoginRecordsOptions, 'limit' | 'offset'>): number
  listModuleGrants(accountId: string): ModuleGrant[]
  listModuleGrantsByAccountIds(accountIds: readonly string[]): Map<string, ModuleGrant[]>
  recordAuditLog(input: AuditLogInput): PlatformAuditLog
  revokeSessionsForAccount(accountId: string): void
  revokeSessionToken(token: string): void
  checkLoginThrottle(scope: string, key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number }
  recordLoginThrottleFailure(scope: string, key: string): void
  resetLoginThrottle(scope: string, key: string): void
  setAccountProfile(accountId: string, input: { displayName: string; isPlatformAdmin: boolean }): PlatformAccount
  setAccountProfileWithAudit(
    accountId: string,
    input: { displayName: string; isPlatformAdmin: boolean },
    expected: ProfileSyncSnapshot,
    audit: AuditLogInput,
  ): PlatformAccount
  setAccountPassword(accountId: string, password: string, options?: { mustChangePassword?: boolean }): Promise<PlatformAccount>
  setAccountPasswordWithAudit(
    accountId: string,
    password: string,
    options: {
      mustChangePassword?: boolean
      expectedPasswordHash: string
      expectedStatus: PlatformAccountStatus
    },
    audit: AuditLogInput,
  ): Promise<PlatformAccount>
  changeOwnPasswordAndRotateSession(
    accountId: string,
    password: string,
    options: {
      expectedPasswordHash: string
      expectedStatus: PlatformAccountStatus
      loginDevice?: string
      trustedDeviceName?: string
    },
    audit: AuditLogInput,
  ): Promise<{ account: PlatformAccount; sessionToken: string }>
  setAccountStatus(accountId: string, status: PlatformAccountStatus): PlatformAccount
  setAccountStatusWithAudit(accountId: string, status: PlatformAccountStatus, audit: AuditLogInput): PlatformAccount
  setPlatformRoleLabel(accountId: string, roleLabel: string): PlatformAccount
  setPlatformRoleLabelWithAudit(accountId: string, roleLabel: string, audit: AuditLogInput): PlatformAccount
  setModuleGrant(accountId: string, moduleKey: ModuleKey, enabled: boolean, roleLabel?: string): ModuleGrant
  setModuleGrantWithAudit(
    accountId: string,
    moduleKey: ModuleKey,
    enabled: boolean,
    roleLabel: string | undefined,
    expected: ModuleGrantSyncExpectation,
    audit: AuditLogInput,
  ): ModuleGrant
  listRoleTemplates(): PlatformRoleTemplate[]
  getRoleTemplateById(id: string): PlatformRoleTemplate | null
  createRoleTemplateWithAudit(input: SaveRoleTemplateInput, audit: Omit<AuditLogInput, 'targetAccountId'>): PlatformRoleTemplate
  updateRoleTemplateWithAudit(id: string, input: SaveRoleTemplateInput, audit: Omit<AuditLogInput, 'targetAccountId'>): PlatformRoleTemplate
  deleteRoleTemplateWithAudit(id: string, audit: Omit<AuditLogInput, 'targetAccountId'>): void
  setAccountManagerWithAudit(
    accountId: string,
    managerAccountId: string | null,
    audit: AuditLogInput,
    options?: { inOrgTree?: boolean },
  ): PlatformAccount
  setAccountRoleTemplateWithAudit(accountId: string, roleTemplateId: string | null, audit: AuditLogInput): PlatformAccount
  listSubordinateAccountIds(managerAccountId: string): string[]
  touchAccountLastOnlineAt(accountId: string, lastOnlineAt: string, options?: TouchAccountLastOnlineOptions): void
  recordTrustedSessionResumeIfNeeded(input: {
    accountId: string
    sessionTokenHash: string
    occurredAtIso: string
    deviceName?: string | null
    userAgent?: string
    clientIp?: string
  }): boolean
  listRecentlyOnlineAccounts(sinceIso: string, nowIso?: string): Array<{ id: string; sessionTokenHash: string; lastOnlineAt: string }>
  listRecentOfflineUsers(excludeAccountIds: readonly string[], limit?: number): RecentOfflinePresenceAccount[]
}

export interface CreateRepositoryOptions {
  sqlitePath: string
  closeDatabase?: (database: DatabaseSync) => void
  adminOperationLock?: PlatformAdminOperationLock
  adminOperationLockOptions?: Omit<PlatformAdminOperationLockOptions, 'sqlitePath'>
}
