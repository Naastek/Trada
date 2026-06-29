import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { hashPasswordAsync, verifyPassword } from '../auth/password.js'
import { createSessionToken, hashSessionToken } from '../auth/session.js'
import { migratePlatformDatabase } from './migrate.js'
import { MODULE_KEYS, type ModuleGrant, type ModuleKey } from '@trada/shared/moduleAccess'

export type PlatformAccountStatus = 'active' | 'disabled'
export const PLATFORM_SESSION_IDLE_TIMEOUT_MS = 1000 * 60 * 60

export interface PlatformAccount {
  id: string
  username: string
  displayName: string
  platformRoleLabel: string
  passwordHash: string
  status: PlatformAccountStatus
  isPlatformAdmin: boolean
  mustChangePassword: boolean
  createdAt: string
  updatedAt: string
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

export interface PlatformRepository {
  close(): void
  countActivePlatformAdmins(): number
  createAccount(input: CreateAccountInput): PlatformAccount
  createPermissionDebugSession(input: {
    actorAccountId: string
    targetAccountId: string
    moduleKey: ModuleKey
    expiresAt: string
  }): { session: PermissionDebugSession; token: string }
  authenticateAccount(username: string, password: string): Promise<PlatformAccount | null>
  createSession(accountId: string): string
  getAccountBySessionToken(token: string): PlatformAccount | null
  refreshSessionToken(token: string): void
  getAccountById(accountId: string): PlatformAccount | null
  getPermissionDebugSessionByToken(token: string, moduleKey: ModuleKey): PermissionDebugSession | null
  getAccountByUsername(username: string): PlatformAccount | null
  getModuleGrant(accountId: string, moduleKey: ModuleKey): ModuleGrant
  listAccounts(): PlatformAccount[]
  listAuditLogs(): PlatformAuditLog[]
  listLoginRecords(): PlatformLoginRecord[]
  listModuleGrants(accountId: string): ModuleGrant[]
  recordAuditLog(input: {
    actorAccountId: string
    targetAccountId?: string | null
    action: string
    moduleKey?: ModuleKey | null
    detail?: Record<string, unknown>
  }): PlatformAuditLog
  revokeSessionsForAccount(accountId: string): void
  revokeSessionToken(token: string): void
  setAccountProfile(accountId: string, input: { displayName: string; isPlatformAdmin: boolean }): PlatformAccount
  setAccountPassword(accountId: string, password: string, options?: { mustChangePassword?: boolean }): Promise<PlatformAccount>
  setAccountStatus(accountId: string, status: PlatformAccountStatus): PlatformAccount
  setPlatformRoleLabel(accountId: string, roleLabel: string): PlatformAccount
  setModuleGrant(accountId: string, moduleKey: ModuleKey, enabled: boolean, roleLabel?: string): ModuleGrant
}

interface CreateRepositoryOptions {
  sqlitePath: string
}

interface AccountRow {
  id: string
  username: string
  display_name: string
  platform_display_label: string | null
  password_hash: string
  status: PlatformAccountStatus
  is_platform_admin: 0 | 1
  must_change_password: 0 | 1
  created_at: string
  updated_at: string
}

interface ModuleGrantRow {
  account_id: string
  module_key: ModuleKey
  enabled: 0 | 1
  display_label: string | null
}

interface AuditLogRow {
  id: string
  actor_account_id: string
  target_account_id: string | null
  action: string
  module_key: ModuleKey | null
  detail_json: string
  created_at: string
}

interface PermissionDebugSessionRow {
  id: string
  actor_account_id: string
  target_account_id: string
  module_key: ModuleKey
  created_at: string
  expires_at: string
  revoked_at: string | null
}

function nowIso(): string {
  return new Date().toISOString()
}

function sessionExpiresAt(): string {
  return new Date(Date.now() + PLATFORM_SESSION_IDLE_TIMEOUT_MS).toISOString()
}

function idleCutoffIso(): string {
  return new Date(Date.now() - PLATFORM_SESSION_IDLE_TIMEOUT_MS).toISOString()
}

function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

function normalizeDisplayName(value: string | undefined, fallback = ''): string {
  return value?.trim() || fallback.trim()
}

function normalizeRoleLabel(value: string | undefined): string {
  return value?.trim() ?? ''
}

function toAccount(row: AccountRow): PlatformAccount {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name ?? '',
    platformRoleLabel: normalizeRoleLabel(row.platform_display_label ?? ''),
    passwordHash: row.password_hash,
    status: row.status,
    isPlatformAdmin: row.is_platform_admin === 1,
    mustChangePassword: row.must_change_password === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toModuleGrant(accountId: string, moduleKey: ModuleKey, enabled: boolean, roleLabel = ''): ModuleGrant {
  const normalizedRoleLabel = normalizeRoleLabel(roleLabel)

  return {
    accountId,
    moduleKey,
    enabled,
    ...(normalizedRoleLabel ? { roleLabel: normalizedRoleLabel } : {}),
  }
}

function toAuditLog(row: AuditLogRow): PlatformAuditLog {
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

function toLoginRecord(row: AuditLogRow): PlatformLoginRecord {
  const auditLog = toAuditLog(row)
  const username = typeof auditLog.detail.username === 'string' ? auditLog.detail.username : ''
  const displayName = typeof auditLog.detail.displayName === 'string' ? auditLog.detail.displayName : username
  const userAgent = typeof auditLog.detail.userAgent === 'string' ? auditLog.detail.userAgent : ''

  return {
    id: auditLog.id,
    accountId: auditLog.actorAccountId,
    username,
    displayName: displayName.trim() || username,
    loggedInAt: auditLog.createdAt,
    userAgent,
  }
}

function toPermissionDebugSession(row: PermissionDebugSessionRow): PermissionDebugSession {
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

async function passwordMatchesAccount(account: PlatformAccount, password: string): Promise<boolean> {
  return verifyPassword(password, account.passwordHash)
}

export function toPublicAccount(account: PlatformAccount): PublicPlatformAccount {
  return {
    id: account.id,
    username: account.username,
    displayName: account.displayName.trim() || account.username,
    ...(account.platformRoleLabel ? { platformRoleLabel: account.platformRoleLabel } : {}),
    status: account.status,
    isPlatformAdmin: account.isPlatformAdmin,
    mustChangePassword: account.mustChangePassword,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  }
}

export function createRepository({ sqlitePath }: CreateRepositoryOptions): PlatformRepository {
  const db = new DatabaseSync(sqlitePath)
  migratePlatformDatabase(db)

  function getAccountById(accountId: string): PlatformAccount | null {
    const row = db.prepare('select * from shared_accounts where id = ?').get(accountId) as AccountRow | undefined

    return row ? toAccount(row) : null
  }

  return {
    close() {
      db.close()
    },

    countActivePlatformAdmins() {
      const row = db
        .prepare("select count(*) as count from shared_accounts where status = 'active' and is_platform_admin = 1")
        .get() as { count: number }

      return row.count
    },

    createAccount(input) {
      const createdAt = nowIso()
      const account: PlatformAccount = {
        id: createId('auth-user'),
        username: input.username.trim(),
        displayName: normalizeDisplayName(input.displayName, input.username),
        platformRoleLabel: '',
        passwordHash: input.passwordHash,
        status: input.status ?? 'active',
        isPlatformAdmin: input.isPlatformAdmin ?? false,
        mustChangePassword: input.mustChangePassword ?? false,
        createdAt,
        updatedAt: createdAt,
      }

      db.prepare(
        `insert into shared_accounts (
          id,
          username,
          display_name,
          password_hash,
          status,
          is_platform_admin,
          must_change_password,
          created_at,
          updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        account.id,
        account.username,
        account.displayName,
        account.passwordHash,
        account.status,
        account.isPlatformAdmin ? 1 : 0,
        account.mustChangePassword ? 1 : 0,
        account.createdAt,
        account.updatedAt,
      )

      return account
    },

    createPermissionDebugSession(input) {
      if (!getAccountById(input.actorAccountId) || !getAccountById(input.targetAccountId)) {
        throw new Error('Platform account not found')
      }

      const token = createSessionToken()
      const createdAt = nowIso()
      const session: PermissionDebugSession = {
        id: createId('permission-debug'),
        actorAccountId: input.actorAccountId,
        targetAccountId: input.targetAccountId,
        moduleKey: input.moduleKey,
        createdAt,
        expiresAt: input.expiresAt,
        revokedAt: null,
      }

      db.exec('begin immediate')
      try {
        db.prepare(
          `update permission_debug_sessions
           set revoked_at = ?
           where actor_account_id = ?
             and module_key = ?
             and revoked_at is null`,
        ).run(createdAt, input.actorAccountId, input.moduleKey)

        db.prepare(
          `insert into permission_debug_sessions (
            id,
            actor_account_id,
            target_account_id,
            module_key,
            token_hash,
            created_at,
            expires_at,
            revoked_at
          ) values (?, ?, ?, ?, ?, ?, ?, null)`,
        ).run(
          session.id,
          session.actorAccountId,
          session.targetAccountId,
          session.moduleKey,
          hashSessionToken(token),
          session.createdAt,
          session.expiresAt,
        )
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }

      return { session, token }
    },

    async authenticateAccount(username, password) {
      const account = this.getAccountByUsername(username)

      if (!account || account.status !== 'active' || !(await passwordMatchesAccount(account, password))) {
        return null
      }

      return account
    },

    createSession(accountId) {
      const account = getAccountById(accountId)

      if (!account || account.status !== 'active') {
        throw new Error('Cannot create a session for an inactive platform account')
      }

      const token = createSessionToken()
      const createdAt = nowIso()
      const expiresAt = sessionExpiresAt()

      db.prepare(
        `insert into shared_sessions (
          id,
          account_id,
          token_hash,
          created_at,
          last_activity_at,
          expires_at,
          revoked_at
        ) values (?, ?, ?, ?, ?, ?, null)`,
      ).run(createId('session'), accountId, hashSessionToken(token), createdAt, createdAt, expiresAt)

      return token
    },

    getAccountBySessionToken(token) {
      if (!token) {
        return null
      }

      const row = db
        .prepare(
          `select shared_accounts.*
           from shared_sessions
           join shared_accounts on shared_accounts.id = shared_sessions.account_id
           where shared_sessions.token_hash = ?
             and shared_sessions.revoked_at is null
             and shared_sessions.expires_at > ?
             and coalesce(shared_sessions.last_activity_at, shared_sessions.created_at) > ?
             and shared_accounts.status = 'active'`,
        )
        .get(hashSessionToken(token), nowIso(), idleCutoffIso()) as AccountRow | undefined

      return row ? toAccount(row) : null
    },

    refreshSessionToken(token) {
      if (!token) {
        return
      }

      const touchedAt = nowIso()
      db.prepare(
        `update shared_sessions
         set last_activity_at = ?, expires_at = ?
         where token_hash = ?
           and revoked_at is null
           and expires_at > ?
           and coalesce(last_activity_at, created_at) > ?`,
      ).run(touchedAt, sessionExpiresAt(), hashSessionToken(token), touchedAt, idleCutoffIso())
    },

    getAccountById,

    getPermissionDebugSessionByToken(token, moduleKey) {
      if (!token) {
        return null
      }

      const row = db
        .prepare(
          `select id, actor_account_id, target_account_id, module_key, created_at, expires_at, revoked_at
           from permission_debug_sessions
           where token_hash = ?
             and module_key = ?
             and revoked_at is null
             and expires_at > ?`,
        )
        .get(hashSessionToken(token), moduleKey, nowIso()) as PermissionDebugSessionRow | undefined

      return row ? toPermissionDebugSession(row) : null
    },

    getAccountByUsername(username) {
      const normalized = username.trim()
      const row = db.prepare('select * from shared_accounts where username = ?').get(normalized) as
        | AccountRow
        | undefined

      return row ? toAccount(row) : null
    },

    getModuleGrant(accountId, moduleKey) {
      const row = db
        .prepare('select account_id, module_key, enabled, display_label from module_grants where account_id = ? and module_key = ?')
        .get(accountId, moduleKey) as ModuleGrantRow | undefined

      return toModuleGrant(accountId, moduleKey, row?.enabled === 1, row?.display_label ?? '')
    },

    listAccounts() {
      const rows = db
        .prepare('select * from shared_accounts order by is_platform_admin asc, username asc')
        .all() as unknown as AccountRow[]

      return rows.map(toAccount)
    },

    listAuditLogs() {
      const rows = db
        .prepare('select * from platform_audit_logs order by created_at asc, id asc')
        .all() as unknown as AuditLogRow[]

      return rows.map(toAuditLog)
    },

    listLoginRecords() {
      const rows = db
        .prepare(
          `select * from platform_audit_logs
           where action = 'login_success'
           order by created_at desc, id desc
           limit 200`,
        )
        .all() as unknown as AuditLogRow[]

      return rows.map(toLoginRecord)
    },

    listModuleGrants(accountId) {
      return MODULE_KEYS.map((moduleKey) => this.getModuleGrant(accountId, moduleKey))
    },

    revokeSessionsForAccount(accountId) {
      db.prepare(
        `update shared_sessions
         set revoked_at = ?
         where account_id = ? and revoked_at is null`,
      ).run(nowIso(), accountId)
    },

    revokeSessionToken(token) {
      if (!token) {
        return
      }

      db.prepare(
        `update shared_sessions
         set revoked_at = ?
         where token_hash = ? and revoked_at is null`,
      ).run(nowIso(), hashSessionToken(token))
    },

    setAccountProfile(accountId, input) {
      const updatedAt = nowIso()
      const displayName = normalizeDisplayName(input.displayName)

      db.prepare(
        `update shared_accounts
         set display_name = ?, is_platform_admin = ?, updated_at = ?
         where id = ?`,
      ).run(displayName, input.isPlatformAdmin ? 1 : 0, updatedAt, accountId)

      const account = getAccountById(accountId)

      if (!account) {
        throw new Error('Platform account not found')
      }

      return account
    },

    recordAuditLog(input) {
      const createdAt = nowIso()
      const log: PlatformAuditLog = {
        id: createId('audit'),
        actorAccountId: input.actorAccountId,
        targetAccountId: input.targetAccountId ?? null,
        action: input.action,
        moduleKey: input.moduleKey ?? null,
        detail: input.detail ?? {},
        createdAt,
      }

      db.prepare(
        `insert into platform_audit_logs (
          id,
          actor_account_id,
          target_account_id,
          action,
          module_key,
          detail_json,
          created_at
        ) values (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        log.id,
        log.actorAccountId,
        log.targetAccountId,
        log.action,
        log.moduleKey,
        JSON.stringify(log.detail),
        log.createdAt,
      )

      return log
    },

    async setAccountPassword(accountId, password, options = {}) {
      const updatedAt = nowIso()
      const mustChangePassword = options.mustChangePassword ?? false

      db.prepare(
        `update shared_accounts
         set password_hash = ?, must_change_password = ?, updated_at = ?
         where id = ?`,
      ).run(await hashPasswordAsync(password), mustChangePassword ? 1 : 0, updatedAt, accountId)

      const account = getAccountById(accountId)

      if (!account) {
        throw new Error('Platform account not found')
      }

      return account
    },

    setAccountStatus(accountId, status) {
      const updatedAt = nowIso()

      db.prepare('update shared_accounts set status = ?, updated_at = ? where id = ?').run(status, updatedAt, accountId)

      if (status === 'disabled') {
        this.revokeSessionsForAccount(accountId)
      }

      const account = getAccountById(accountId)

      if (!account) {
        throw new Error('Platform account not found')
      }

      return account
    },

    setPlatformRoleLabel(accountId, roleLabel) {
      const updatedAt = nowIso()
      const normalizedRoleLabel = normalizeRoleLabel(roleLabel)

      db.prepare('update shared_accounts set platform_display_label = ?, updated_at = ? where id = ?')
        .run(normalizedRoleLabel, updatedAt, accountId)

      const account = getAccountById(accountId)

      if (!account) {
        throw new Error('Platform account not found')
      }

      return account
    },

    setModuleGrant(accountId, moduleKey, enabled, roleLabel) {
      if (!getAccountById(accountId)) {
        throw new Error('Platform account not found')
      }

      const existing = db
        .prepare('select display_label from module_grants where account_id = ? and module_key = ?')
        .get(accountId, moduleKey) as { display_label: string | null } | undefined
      const normalizedRoleLabel = roleLabel === undefined
        ? normalizeRoleLabel(existing?.display_label ?? '')
        : normalizeRoleLabel(roleLabel)
      const timestamp = nowIso()
      db.prepare(
        `insert into module_grants (
          account_id,
          module_key,
          enabled,
          display_label,
          created_at,
          updated_at
        ) values (?, ?, ?, ?, ?, ?)
        on conflict(account_id, module_key) do update set
          enabled = excluded.enabled,
          display_label = excluded.display_label,
          updated_at = excluded.updated_at`,
      ).run(accountId, moduleKey, enabled ? 1 : 0, normalizedRoleLabel, timestamp, timestamp)

      return toModuleGrant(accountId, moduleKey, enabled, normalizedRoleLabel)
    },
  }
}
