import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { hashPasswordAsync, verifyPassword } from '../auth/password.js'
import { createSessionToken, hashSessionToken } from '../auth/session.js'
import { migratePlatformDatabase } from './migrate.js'
import {
  LOGIN_ATTEMPT_WINDOW_MS,
  LOGIN_LOCK_MS,
  LOGIN_MAX_ATTEMPTS,
} from '../auth/loginRateLimiter.js'
import { MODULE_KEYS, type ModuleGrant, type ModuleKey } from '@trada/shared/moduleAccess'
import {
  PlatformCommitOutcomeUnknownError,
  runPlatformTransactionProtocol,
} from './transactionProtocol.js'
import {
  createPlatformAdminOperationLock,
  type PlatformAdminOperationLock,
  type PlatformAdminOperationLockOptions,
} from './adminOperationLock.js'

export type PlatformAccountStatus = 'active' | 'disabled'
export const PLATFORM_SESSION_IDLE_TIMEOUT_MS = 1000 * 60 * 60
export const PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS = 1000 * 60 * 60 * 8
export const PLATFORM_MFA_CHALLENGE_TIMEOUT_MS = 1000 * 60 * 5
const PLATFORM_MFA_CHALLENGE_MAX_FAILURES = 5

export interface PlatformAccount {
  id: string
  username: string
  displayName: string
  platformRoleLabel: string
  passwordHash: string
  status: PlatformAccountStatus
  isPlatformAdmin: boolean
  mustChangePassword: boolean
  mfaSecretCiphertext: string | null
  mfaEnabledAt: string | null
  mfaLastTotpCounter: number | null
  mfaRecoveryCodeHashes: string[]
  createdAt: string
  updatedAt: string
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
  mfaEnabled: boolean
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
}

export class LastActivePlatformAdminError extends Error {
  constructor(readonly operation: 'profile' | 'status') {
    super(operation === 'profile'
      ? '不能取消最后一个启用的 PassAuth 管理员'
      : '不能禁用最后一个启用的 PassAuth 管理员')
    this.name = 'LastActivePlatformAdminError'
  }
}

export class AccountMutationConflictError extends Error {
  constructor() {
    super('Platform account credentials or status changed concurrently')
    this.name = 'AccountMutationConflictError'
  }
}

export class DuplicatePlatformUsernameError extends Error {
  constructor() {
    super('Platform username already exists')
    this.name = 'DuplicatePlatformUsernameError'
  }
}

export class PlatformRepositoryUnavailableError extends Error {
  readonly code = 'PASSAUTH_REPOSITORY_POISONED'
  readonly retryable = false

  constructor(cause?: unknown) {
    super('PassAuth repository is unavailable after a transaction failure', { cause })
    this.name = 'PlatformRepositoryUnavailableError'
  }
}

export { PlatformCommitOutcomeUnknownError }

export type InitialAdminBootstrapOutcome = 'created' | 'already_completed' | 'skipped_nonempty'

export interface InitialAdminBootstrapResult {
  outcome: InitialAdminBootstrapOutcome
  account: PlatformAccount | null
}

export interface PlatformRepository {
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
  createSession(accountId: string): string
  createSessionWithAudit(
    accountId: string,
    expected: { passwordHash: string; status: PlatformAccountStatus },
    audit: AuditLogInput,
  ): string
  getAccountBySessionToken(token: string): PlatformAccount | null
  refreshSessionToken(token: string): void
  getAccountById(accountId: string): PlatformAccount | null
  getProfileSyncTarget(accountId: string): ProfileSyncTarget | null
  getPermissionDebugSessionByToken(token: string, moduleKey: ModuleKey): PermissionDebugSession | null
  getAccountByUsername(username: string): PlatformAccount | null
  getModuleGrant(accountId: string, moduleKey: ModuleKey): ModuleGrant
  listAccounts(): PlatformAccount[]
  listAuditLogs(): PlatformAuditLog[]
  listLoginRecords(): PlatformLoginRecord[]
  listModuleGrants(accountId: string): ModuleGrant[]
  recordAuditLog(input: AuditLogInput): PlatformAuditLog
  revokeSessionsForAccount(accountId: string): void
  revokeSessionToken(token: string): void
  beginMfaEnrollment(accountId: string, secretCiphertext: string): PlatformAccount
  completeMfaEnrollmentWithAudit(
    accountId: string,
    input: { expectedSecretCiphertext: string; totpCounter: number; recoveryCodeHashes: string[] },
    audit: AuditLogInput,
  ): PlatformAccount
  createMfaLoginChallenge(accountId: string): { challengeToken: string; expiresAt: string }
  getMfaLoginChallenge(challengeToken: string): { id: string; accountId: string } | null
  recordMfaLoginChallengeFailure(challengeToken: string): void
  completeMfaLoginChallengeWithAudit(
    challengeToken: string,
    input: { accountId: string; totpCounter?: number; recoveryCodeHash?: string },
    audit: AuditLogInput,
  ): string | null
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
}

export interface CreateRepositoryOptions {
  sqlitePath: string
  closeDatabase?: (database: DatabaseSync) => void
  adminOperationLock?: PlatformAdminOperationLock
  adminOperationLockOptions?: Omit<PlatformAdminOperationLockOptions, 'sqlitePath'>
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
  mfa_secret_ciphertext: string | null
  mfa_enabled_at: string | null
  mfa_last_totp_counter: number | null
  mfa_recovery_code_hashes_json: string | null
  created_at: string
  updated_at: string
}

interface ProfileSyncTargetRow extends AccountRow {
  enabled_module_key: ModuleKey | null
  enabled_display_label: string | null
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

interface MfaLoginChallengeRow {
  id: string
  account_id: string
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

function absoluteCutoffIso(): string {
  return new Date(Date.now() - PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS).toISOString()
}

function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

function hashThrottleKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

function normalizeDisplayName(value: string | undefined, fallback = ''): string {
  return value?.trim() || fallback.trim()
}

function normalizeRoleLabel(value: string | undefined): string {
  return value?.trim() ?? ''
}

function parseStringArray(value: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(value || '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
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
    mfaSecretCiphertext: row.mfa_secret_ciphertext ?? null,
    mfaEnabledAt: row.mfa_enabled_at ?? null,
    mfaLastTotpCounter: row.mfa_last_totp_counter ?? null,
    mfaRecoveryCodeHashes: parseStringArray(row.mfa_recovery_code_hashes_json),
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

function profileSyncSnapshot(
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

function profileSyncSnapshotsEqual(left: ProfileSyncSnapshot, right: ProfileSyncSnapshot): boolean {
  return left.displayName === right.displayName &&
    left.isPlatformAdmin === right.isPlatformAdmin &&
    left.status === right.status &&
    left.enabledGrants.length === right.enabledGrants.length &&
    left.enabledGrants.every((grant, index) => {
      const expectedGrant = right.enabledGrants[index]
      return grant.moduleKey === expectedGrant?.moduleKey && grant.roleLabel === expectedGrant.roleLabel
    })
}

function moduleGrantsEqual(left: ModuleGrant, right: ModuleGrant): boolean {
  return left.accountId === right.accountId &&
    left.moduleKey === right.moduleKey &&
    left.enabled === right.enabled &&
    normalizeRoleLabel(left.roleLabel) === normalizeRoleLabel(right.roleLabel)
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
    mfaEnabled: account.mfaEnabledAt !== null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  }
}

export function createRepository(options: CreateRepositoryOptions): PlatformRepository {
  const { sqlitePath } = options
  const db = new DatabaseSync(sqlitePath)
  const closeConnection = options.closeDatabase ?? ((database: DatabaseSync) => database.close())
  let physicallyClosed = false
  let tombstone: PlatformRepositoryUnavailableError | null = null

  function bestEffortCloseAfterInitializationFailure(): void {
    if (physicallyClosed) return
    try {
      closeConnection(db)
      physicallyClosed = true
    } catch {
      // Preserve the original initialization failure.
    }
  }

  try {
    db.exec('pragma busy_timeout = 5000')
    migratePlatformDatabase(db)
  } catch (initializationFailure) {
    bestEffortCloseAfterInitializationFailure()
    throw initializationFailure
  }
  let adminOperationLock: PlatformAdminOperationLock
  try {
    adminOperationLock = options.adminOperationLock ?? createPlatformAdminOperationLock({
      sqlitePath,
      ...options.adminOperationLockOptions,
    })
  } catch (initializationFailure) {
    bestEffortCloseAfterInitializationFailure()
    throw initializationFailure
  }

  function getAccountById(accountId: string): PlatformAccount | null {
    const row = db.prepare('select * from shared_accounts where id = ?').get(accountId) as AccountRow | undefined

    return row ? toAccount(row) : null
  }

  function getProfileSyncTarget(accountId: string): ProfileSyncTarget | null {
    const rows = db.prepare(
      `select shared_accounts.*,
              module_grants.module_key as enabled_module_key,
              module_grants.display_label as enabled_display_label
       from shared_accounts
       left join module_grants
         on module_grants.account_id = shared_accounts.id
        and module_grants.enabled = 1
       where id = ?`,
    ).all(accountId) as unknown as ProfileSyncTargetRow[]

    const firstRow = rows[0]
    if (!firstRow) return null

    const account = toAccount(firstRow)
    const enabledGrants = rows.flatMap((row) =>
      row.enabled_module_key && MODULE_KEYS.includes(row.enabled_module_key)
        ? [{
            moduleKey: row.enabled_module_key,
            roleLabel: normalizeRoleLabel(row.enabled_display_label ?? ''),
          }]
        : [],
    )
    return { account, snapshot: profileSyncSnapshot(account, enabledGrants) }
  }

  function assertRepositoryAvailable() {
    if (tombstone) throw tombstone
  }

  function runImmediateTransaction<T>(work: () => T): T {
    assertRepositoryAvailable()
    return runPlatformTransactionProtocol({
      begin: () => db.exec('begin immediate'),
      work,
      commit: () => db.exec('commit'),
      rollback: () => db.exec('rollback'),
      poison: (transactionError) => {
        tombstone ??= new PlatformRepositoryUnavailableError(transactionError)
        if (!physicallyClosed) {
          try {
            closeConnection(db)
            physicallyClosed = true
          } catch (closeError) {
            if (transactionError instanceof PlatformCommitOutcomeUnknownError) {
              transactionError.attachPoisonCloseError(closeError)
            }
            throw closeError
          }
        }
      },
    })
  }

  function closeDatabase() {
    tombstone ??= new PlatformRepositoryUnavailableError()
    let closeFailure: unknown
    try {
      adminOperationLock.close()
    } catch (error) {
      closeFailure = error
    }
    if (!physicallyClosed) {
      try {
        closeConnection(db)
        physicallyClosed = true
      } catch (error) {
        closeFailure ??= error
      }
    }
    if (closeFailure !== undefined) throw closeFailure
  }

  function insertAccount(input: CreateAccountInput): PlatformAccount {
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
      mfaSecretCiphertext: null,
      mfaEnabledAt: null,
      mfaLastTotpCounter: null,
      mfaRecoveryCodeHashes: [],
      createdAt,
      updatedAt: createdAt,
    }

    try {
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
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed: shared_accounts.username')) {
        throw new DuplicatePlatformUsernameError()
      }
      throw error
    }

    return account
  }

  function insertAuditLog(input: AuditLogInput): PlatformAuditLog {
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
  }

  function insertSession(accountId: string): string {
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
  }

  function updateAccountPasswordHash(
    accountId: string,
    passwordHash: string,
    mustChangePassword: boolean,
  ): PlatformAccount {
    const updatedAt = nowIso()
    const result = db.prepare(
      `update shared_accounts
       set password_hash = ?, must_change_password = ?, updated_at = ?
       where id = ?`,
    ).run(passwordHash, mustChangePassword ? 1 : 0, updatedAt, accountId)

    if (result.changes !== 1) {
      throw new Error('Platform account not found')
    }

    const account = getAccountById(accountId)
    if (!account) throw new Error('Platform account not found')
    return account
  }

  function compareAndSetAccountPasswordHash(
    accountId: string,
    passwordHash: string,
    mustChangePassword: boolean,
    expectedPasswordHash: string,
    expectedStatus: PlatformAccountStatus,
  ): PlatformAccount {
    const updatedAt = nowIso()
    const result = db.prepare(
      `update shared_accounts
       set password_hash = ?, must_change_password = ?, updated_at = ?
       where id = ? and password_hash = ? and status = ?`,
    ).run(
      passwordHash,
      mustChangePassword ? 1 : 0,
      updatedAt,
      accountId,
      expectedPasswordHash,
      expectedStatus,
    )

    if (result.changes !== 1) {
      if (!getAccountById(accountId)) throw new Error('Platform account not found')
      throw new AccountMutationConflictError()
    }

    const account = getAccountById(accountId)
    if (!account) throw new Error('Platform account not found')
    return account
  }

  function revokeAccountSessions(accountId: string) {
    db.prepare(
      `update shared_sessions
       set revoked_at = ?
       where account_id = ? and revoked_at is null`,
    ).run(nowIso(), accountId)
  }

  const repository: PlatformRepository = {
    bootstrapInitialAdmin(input) {
      return runImmediateTransaction(() => {
        const marker = db
          .prepare("select marker_key from platform_bootstrap_markers where marker_key = 'initial_admin'")
          .get()

        if (marker) {
          return { outcome: 'already_completed', account: null }
        }

        const accountCount = db.prepare('select count(*) as count from shared_accounts').get() as { count: number }
        if (accountCount.count > 0) {
          db.prepare(
            `insert into platform_bootstrap_markers(marker_key, outcome, completed_at)
             values('initial_admin', 'skipped_nonempty', ?)`,
          ).run(nowIso())
          return { outcome: 'skipped_nonempty', account: null }
        }

        const account = this.createAccount({
          username: input.username,
          passwordHash: input.passwordHash,
          status: 'active',
          isPlatformAdmin: true,
        })
        db.prepare(
          `insert into platform_bootstrap_markers(marker_key, outcome, completed_at)
           values('initial_admin', 'created', ?)`,
        ).run(nowIso())
        insertAuditLog({
          actorAccountId: account.id,
          targetAccountId: account.id,
          action: 'bootstrap_initial_platform_admin',
          detail: {
            username: account.username,
            isPlatformAdmin: true,
          },
        })
        return { outcome: 'created', account }
      })
    },

    close() {
      closeDatabase()
    },

    runPlatformAdminOperation(operation) {
      return adminOperationLock.runExclusive(operation)
    },

    countActivePlatformAdmins() {
      const row = db
        .prepare("select count(*) as count from shared_accounts where status = 'active' and is_platform_admin = 1")
        .get() as { count: number }

      return row.count
    },

    createAccount(input) {
      return insertAccount(input)
    },

    createAccountWithAudit(input, audit) {
      return runImmediateTransaction(() => {
        const account = insertAccount(input)
        insertAuditLog({ ...audit, targetAccountId: account.id })
        return account
      })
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

      return runImmediateTransaction(() => {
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
        return { session, token }
      })
    },

    createPermissionDebugSessionWithAudit(input, audit) {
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

      return runImmediateTransaction(() => {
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
        insertAuditLog(audit)
        return { session, token }
      })
    },

    async authenticateAccount(username, password) {
      const account = this.getAccountByUsername(username)

      if (!account || account.status !== 'active' || !(await passwordMatchesAccount(account, password))) {
        assertRepositoryAvailable()
        return null
      }

      assertRepositoryAvailable()
      return account
    },

    createSession(accountId) {
      return insertSession(accountId)
    },

    createSessionWithAudit(accountId, expected, audit) {
      return runImmediateTransaction(() => {
        const currentAccount = getAccountById(accountId)
        if (
          !currentAccount ||
          currentAccount.passwordHash !== expected.passwordHash ||
          currentAccount.status !== expected.status
        ) {
          throw new AccountMutationConflictError()
        }
        const token = insertSession(accountId)
        insertAuditLog(audit)
        return token
      })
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
             and shared_sessions.created_at > ?
             and shared_accounts.status = 'active'`,
        )
        .get(hashSessionToken(token), nowIso(), idleCutoffIso(), absoluteCutoffIso()) as AccountRow | undefined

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
           and coalesce(last_activity_at, created_at) > ?
           and created_at > ?`,
      ).run(touchedAt, sessionExpiresAt(), hashSessionToken(token), touchedAt, idleCutoffIso(), absoluteCutoffIso())
    },

    getAccountById,

    getProfileSyncTarget,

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

    beginMfaEnrollment(accountId, secretCiphertext) {
      const updatedAt = nowIso()
      const result = db.prepare(
        `update shared_accounts
         set mfa_secret_ciphertext = ?,
             mfa_enabled_at = null,
             mfa_last_totp_counter = null,
             mfa_recovery_code_hashes_json = '[]',
             updated_at = ?
         where id = ? and mfa_enabled_at is null`,
      ).run(secretCiphertext, updatedAt, accountId)
      if (result.changes !== 1) throw new Error('MFA enrollment cannot be started')
      const account = getAccountById(accountId)
      if (!account) throw new Error('Platform account not found')
      return account
    },

    completeMfaEnrollmentWithAudit(accountId, input, audit) {
      return runImmediateTransaction(() => {
        const enabledAt = nowIso()
        const result = db.prepare(
          `update shared_accounts
           set mfa_enabled_at = ?,
               mfa_last_totp_counter = ?,
               mfa_recovery_code_hashes_json = ?,
               updated_at = ?
           where id = ?
             and mfa_enabled_at is null
             and mfa_secret_ciphertext = ?`,
        ).run(
          enabledAt,
          input.totpCounter,
          JSON.stringify(input.recoveryCodeHashes),
          enabledAt,
          accountId,
          input.expectedSecretCiphertext,
        )
        if (result.changes !== 1) throw new AccountMutationConflictError()
        revokeAccountSessions(accountId)
        insertAuditLog(audit)
        const account = getAccountById(accountId)
        if (!account) throw new Error('Platform account not found')
        return account
      })
    },

    createMfaLoginChallenge(accountId) {
      const challengeToken = createSessionToken()
      const createdAt = nowIso()
      const expiresAt = new Date(Date.now() + PLATFORM_MFA_CHALLENGE_TIMEOUT_MS).toISOString()
      runImmediateTransaction(() => {
        db.prepare(
          'delete from platform_mfa_login_challenges where account_id = ?',
        ).run(accountId)
        db.prepare(
          `insert into platform_mfa_login_challenges (
             id, account_id, token_hash, created_at, expires_at, failed_attempts, consumed_at
           ) values (?, ?, ?, ?, ?, 0, null)`,
        ).run(createId('mfa-challenge'), accountId, hashSessionToken(challengeToken), createdAt, expiresAt)
      })
      return { challengeToken, expiresAt }
    },

    getMfaLoginChallenge(challengeToken) {
      if (!challengeToken) return null
      const row = db.prepare(
        `select id, account_id
         from platform_mfa_login_challenges
         where token_hash = ?
           and consumed_at is null
           and expires_at > ?
           and failed_attempts < ?`,
      ).get(
        hashSessionToken(challengeToken),
        nowIso(),
        PLATFORM_MFA_CHALLENGE_MAX_FAILURES,
      ) as MfaLoginChallengeRow | undefined
      return row ? { id: row.id, accountId: row.account_id } : null
    },

    recordMfaLoginChallengeFailure(challengeToken) {
      if (!challengeToken) return
      const failedAt = nowIso()
      db.prepare(
        `update platform_mfa_login_challenges
         set failed_attempts = failed_attempts + 1,
             consumed_at = case
               when failed_attempts + 1 >= ? then ?
               else consumed_at
             end
         where token_hash = ? and consumed_at is null`,
      ).run(PLATFORM_MFA_CHALLENGE_MAX_FAILURES, failedAt, hashSessionToken(challengeToken))
    },

    completeMfaLoginChallengeWithAudit(challengeToken, input, audit) {
      return runImmediateTransaction(() => {
        const challenge = this.getMfaLoginChallenge(challengeToken)
        if (!challenge || challenge.accountId !== input.accountId) return null
        const account = getAccountById(input.accountId)
        if (!account || account.status !== 'active' || !account.mfaEnabledAt) return null

        if (input.totpCounter !== undefined) {
          const update = db.prepare(
            `update shared_accounts
             set mfa_last_totp_counter = ?, updated_at = ?
             where id = ?
               and mfa_enabled_at is not null
               and (mfa_last_totp_counter is null or mfa_last_totp_counter < ?)`,
          ).run(input.totpCounter, nowIso(), account.id, input.totpCounter)
          if (update.changes !== 1) return null
        } else if (input.recoveryCodeHash) {
          const recoveryIndex = account.mfaRecoveryCodeHashes.findIndex((hash) => {
            const expected = Buffer.from(hash, 'hex')
            const submitted = Buffer.from(input.recoveryCodeHash as string, 'hex')
            return expected.length === submitted.length && timingSafeEqual(expected, submitted)
          })
          if (recoveryIndex < 0) return null
          const remainingHashes = account.mfaRecoveryCodeHashes.filter((_, index) => index !== recoveryIndex)
          db.prepare(
            `update shared_accounts
             set mfa_recovery_code_hashes_json = ?, updated_at = ?
             where id = ?`,
          ).run(JSON.stringify(remainingHashes), nowIso(), account.id)
        } else {
          return null
        }

        const consumed = db.prepare(
          `update platform_mfa_login_challenges
           set consumed_at = ?
           where id = ? and consumed_at is null`,
        ).run(nowIso(), challenge.id)
        if (consumed.changes !== 1) return null
        const token = insertSession(account.id)
        insertAuditLog(audit)
        return token
      })
    },

    checkLoginThrottle(scope, key) {
      const currentTime = Date.now()
      const row = db.prepare(
        `select locked_until
         from login_throttle_buckets
         where scope = ? and key_hash = ?`,
      ).get(scope, hashThrottleKey(key)) as { locked_until: string | null } | undefined

      const lockedUntil = row?.locked_until ? Date.parse(row.locked_until) : 0
      if (Number.isFinite(lockedUntil) && lockedUntil > currentTime) {
        return { allowed: false, retryAfterSeconds: Math.ceil((lockedUntil - currentTime) / 1000) }
      }
      return { allowed: true }
    },

    recordLoginThrottleFailure(scope, key) {
      runImmediateTransaction(() => {
        const currentTime = Date.now()
        const currentIso = new Date(currentTime).toISOString()
        const expiredBefore = new Date(currentTime - LOGIN_LOCK_MS).toISOString()
        db.prepare('delete from login_throttle_buckets where updated_at <= ?').run(expiredBefore)
        const keyHash = hashThrottleKey(key)
        const row = db.prepare(
          `select failure_count, window_started_at, locked_until
           from login_throttle_buckets
           where scope = ? and key_hash = ?`,
        ).get(scope, keyHash) as {
          failure_count: number
          window_started_at: string
          locked_until: string | null
        } | undefined
        const windowStartedAt = row ? Date.parse(row.window_started_at) : Number.NaN
        const lockedUntil = row?.locked_until ? Date.parse(row.locked_until) : 0

        if (
          !row ||
          !Number.isFinite(windowStartedAt) ||
          currentTime - windowStartedAt >= LOGIN_ATTEMPT_WINDOW_MS ||
          (Number.isFinite(lockedUntil) && lockedUntil > 0 && lockedUntil <= currentTime)
        ) {
          db.prepare(
            `insert into login_throttle_buckets (
               scope, key_hash, failure_count, window_started_at, locked_until, updated_at
             ) values (?, ?, 1, ?, null, ?)
             on conflict(scope, key_hash) do update set
               failure_count = 1,
               window_started_at = excluded.window_started_at,
               locked_until = null,
               updated_at = excluded.updated_at`,
          ).run(scope, keyHash, currentIso, currentIso)
          return
        }

        const failureCount = row.failure_count + 1
        const nextLockedUntil = failureCount >= LOGIN_MAX_ATTEMPTS
          ? new Date(currentTime + LOGIN_LOCK_MS).toISOString()
          : row.locked_until
        db.prepare(
          `update login_throttle_buckets
           set failure_count = ?, locked_until = ?, updated_at = ?
           where scope = ? and key_hash = ?`,
        ).run(failureCount, nextLockedUntil, currentIso, scope, keyHash)
      })
    },

    resetLoginThrottle(scope, key) {
      db.prepare('delete from login_throttle_buckets where scope = ? and key_hash = ?')
        .run(scope, hashThrottleKey(key))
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

    setAccountProfileWithAudit(accountId, input, expected, audit) {
      return runImmediateTransaction(() => {
        const current = getProfileSyncTarget(accountId)
        if (!current) throw new Error('Platform account not found')
        if (!profileSyncSnapshotsEqual(current.snapshot, expected)) {
          throw new AccountMutationConflictError()
        }

        const currentAccount = current.account

        if (
          currentAccount.status === 'active' &&
          currentAccount.isPlatformAdmin &&
          !input.isPlatformAdmin &&
          this.countActivePlatformAdmins() <= 1
        ) {
          throw new LastActivePlatformAdminError('profile')
        }

        const account = this.setAccountProfile(accountId, input)
        insertAuditLog(audit)
        return account
      })
    },

    recordAuditLog(input) {
      return insertAuditLog(input)
    },

    async setAccountPassword(accountId, password, options = {}) {
      const mustChangePassword = options.mustChangePassword ?? false
      const passwordHash = await hashPasswordAsync(password)
      assertRepositoryAvailable()
      return updateAccountPasswordHash(accountId, passwordHash, mustChangePassword)
    },

    async setAccountPasswordWithAudit(accountId, password, options, audit) {
      const mustChangePassword = options.mustChangePassword ?? false
      const passwordHash = await hashPasswordAsync(password)

      return runImmediateTransaction(() => {
        const account = compareAndSetAccountPasswordHash(
          accountId,
          passwordHash,
          mustChangePassword,
          options.expectedPasswordHash,
          options.expectedStatus,
        )
        revokeAccountSessions(accountId)
        insertAuditLog(audit)
        return account
      })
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

    setAccountStatusWithAudit(accountId, status, audit) {
      return runImmediateTransaction(() => {
        const currentAccount = getAccountById(accountId)
        if (!currentAccount) throw new Error('Platform account not found')

        if (
          status === 'disabled' &&
          currentAccount.status === 'active' &&
          currentAccount.isPlatformAdmin &&
          this.countActivePlatformAdmins() <= 1
        ) {
          throw new LastActivePlatformAdminError('status')
        }

        const account = this.setAccountStatus(accountId, status)
        insertAuditLog(audit)
        return account
      })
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

    setPlatformRoleLabelWithAudit(accountId, roleLabel, audit) {
      return runImmediateTransaction(() => {
        const account = this.setPlatformRoleLabel(accountId, roleLabel)
        insertAuditLog(audit)
        return account
      })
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

    setModuleGrantWithAudit(accountId, moduleKey, enabled, roleLabel, expected, audit) {
      return runImmediateTransaction(() => {
        const current = getProfileSyncTarget(accountId)
        if (!current) throw new Error('Platform account not found')
        if (
          current.snapshot.displayName !== expected.profile.displayName ||
          current.snapshot.isPlatformAdmin !== expected.profile.isPlatformAdmin ||
          current.snapshot.status !== expected.profile.status ||
          !moduleGrantsEqual(this.getModuleGrant(accountId, moduleKey), expected.previousGrant)
        ) {
          throw new AccountMutationConflictError()
        }
        const grant = this.setModuleGrant(accountId, moduleKey, enabled, roleLabel)
        insertAuditLog(audit)
        return grant
      })
    },
  }

  const guardedMethods = new Map<PropertyKey, (...args: unknown[]) => unknown>()
  const guardedRepository = new Proxy(repository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') return value

      const cached = guardedMethods.get(property)
      if (cached) return cached

      const guarded = (...args: unknown[]) => {
        if (property !== 'close' && tombstone) {
          throw tombstone
        }
        return Reflect.apply(value, guardedRepository, args)
      }
      guardedMethods.set(property, guarded)
      return guarded
    },
  })

  return guardedRepository
}
