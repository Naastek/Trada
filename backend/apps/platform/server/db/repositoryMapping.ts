import { createHash, randomUUID } from 'node:crypto'
import { verifyPassword } from '../auth/password.js'
import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'
import type { PlatformAccountStatus, PlatformAccount, ProfileSyncSnapshot, PlatformAuditLog, PlatformLoginRecord, PermissionDebugSession } from './repositoryModels.js'
import { PLATFORM_SESSION_IDLE_TIMEOUT_MS, PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS } from './repositorySessionConstants.js'

export interface AccountRow {
  id: string
  username: string
  display_name: string
  platform_display_label: string | null
  password_hash: string
  status: PlatformAccountStatus
  is_platform_admin: 0 | 1
  must_change_password: 0 | 1
  manager_account_id: string | null
  role_template_id: string | null
  in_org_tree?: 0 | 1
  last_online_at?: string | null
  last_login_at?: string | null
  last_active_at?: string | null
  last_login_device?: string | null
  created_at: string
  updated_at: string
}

export interface ProfileSyncTargetRow extends AccountRow {
  enabled_module_key: ModuleKey | null
  enabled_display_label: string | null
}

export interface ModuleGrantRow {
  account_id: string
  module_key: ModuleKey
  enabled: 0 | 1
  display_label: string | null
}

export interface AuditLogRow {
  id: string
  actor_account_id: string
  target_account_id: string | null
  action: string
  module_key: ModuleKey | null
  detail_json: string
  created_at: string
}

export interface PermissionDebugSessionRow {
  id: string
  actor_account_id: string
  target_account_id: string
  module_key: ModuleKey
  created_at: string
  expires_at: string
  revoked_at: string | null
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function sessionExpiresAt(timeoutMs = PLATFORM_SESSION_IDLE_TIMEOUT_MS, now = Date.now()): string {
  return new Date(now + timeoutMs).toISOString()
}

export function idleCutoffIso(now = Date.now()): string {
  return new Date(now - PLATFORM_SESSION_IDLE_TIMEOUT_MS).toISOString()
}

export function absoluteCutoffIso(now = Date.now()): string {
  return new Date(now - PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS).toISOString()
}

export function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

export function hashThrottleKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

export function normalizeDisplayName(value: string | undefined, fallback = ''): string {
  return value?.trim() || fallback.trim()
}

export function normalizeRoleLabel(value: string | undefined): string {
  return value?.trim() ?? ''
}

export function toAccount(row: AccountRow): PlatformAccount {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name ?? '',
    platformRoleLabel: normalizeRoleLabel(row.platform_display_label ?? ''),
    passwordHash: row.password_hash,
    status: row.status,
    isPlatformAdmin: row.is_platform_admin === 1,
    mustChangePassword: row.must_change_password === 1,
    managerAccountId: row.manager_account_id ?? null,
    roleTemplateId: row.role_template_id ?? null,
    inOrgTree: row.in_org_tree === 1,
    lastLoginAt: row.last_login_at ?? null,
    lastActiveAt: row.last_active_at ?? row.last_online_at ?? row.last_login_at ?? null,
    lastLoginDevice: row.last_login_device ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toModuleGrant(accountId: string, moduleKey: ModuleKey, enabled: boolean, roleLabel = ''): ModuleGrant {
  const normalizedRoleLabel = normalizeRoleLabel(roleLabel)

  return {
    accountId,
    moduleKey,
    enabled,
    ...(normalizedRoleLabel ? { roleLabel: normalizedRoleLabel } : {}),
  }
}

export function profileSyncSnapshot(
  account: PlatformAccount,
  enabledGrants: ReadonlyArray<{ moduleKey: ModuleKey; roleLabel: string }>,
): ProfileSyncSnapshot {
  return {
    displayName: account.displayName,
    isPlatformAdmin: account.isPlatformAdmin,
    status: account.status,
    enabledGrants: enabledGrants
      .map((grant) => ({ moduleKey: grant.moduleKey, roleLabel: normalizeRoleLabel(grant.roleLabel) }))
      .sort((left, right) => left.moduleKey.localeCompare(right.moduleKey)),
  }
}

export function profileSyncSnapshotsEqual(left: ProfileSyncSnapshot, right: ProfileSyncSnapshot): boolean {
  return left.displayName === right.displayName &&
    left.isPlatformAdmin === right.isPlatformAdmin &&
    left.status === right.status &&
    left.enabledGrants.length === right.enabledGrants.length &&
    left.enabledGrants.every((grant, index) => {
      const expectedGrant = right.enabledGrants[index]
      return grant.moduleKey === expectedGrant?.moduleKey && grant.roleLabel === expectedGrant.roleLabel
    })
}

export function moduleGrantsEqual(left: ModuleGrant, right: ModuleGrant): boolean {
  return left.accountId === right.accountId &&
    left.moduleKey === right.moduleKey &&
    left.enabled === right.enabled &&
    normalizeRoleLabel(left.roleLabel) === normalizeRoleLabel(right.roleLabel)
}

export function toAuditLog(row: AuditLogRow): PlatformAuditLog {
  let detail: Record<string, unknown> = {}

  try {
    const parsed = JSON.parse(row.detail_json) as unknown
    detail = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    detail = {}
  }

  return {
    id: row.id,
    actorAccountId: row.actor_account_id,
    targetAccountId: row.target_account_id,
    action: row.action,
    moduleKey: row.module_key,
    detail,
    createdAt: row.created_at,
  }
}

export function toLoginRecord(row: AuditLogRow): PlatformLoginRecord {
  const auditLog = toAuditLog(row)
  const username = typeof auditLog.detail.username === 'string' ? auditLog.detail.username : ''
  const displayName = typeof auditLog.detail.displayName === 'string' ? auditLog.detail.displayName : username
  const userAgent = typeof auditLog.detail.userAgent === 'string' ? auditLog.detail.userAgent : ''
  const deviceName = typeof auditLog.detail.deviceName === 'string' && auditLog.detail.deviceName.trim()
    ? auditLog.detail.deviceName.trim()
    : undefined
  const clientIp = typeof auditLog.detail.clientIp === 'string' && auditLog.detail.clientIp.trim()
    ? auditLog.detail.clientIp.trim()
    : undefined

  return {
    id: auditLog.id,
    accountId: auditLog.targetAccountId ?? auditLog.actorAccountId,
    username,
    displayName: displayName.trim() || username,
    loggedInAt: auditLog.createdAt,
    userAgent,
    action: auditLog.action,
    ...(deviceName ? { deviceName } : {}),
    ...(clientIp ? { clientIp } : {}),
  }
}

export function toPermissionDebugSession(row: PermissionDebugSessionRow): PermissionDebugSession {
  return {
    id: row.id,
    actorAccountId: row.actor_account_id,
    targetAccountId: row.target_account_id,
    moduleKey: row.module_key,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  }
}

export async function passwordMatchesAccount(account: PlatformAccount, password: string): Promise<boolean> {
  return verifyPassword(password, account.passwordHash)
}

