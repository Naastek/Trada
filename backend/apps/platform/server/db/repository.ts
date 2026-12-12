import { createRepositoryPermissionDebug } from './repositoryPermissionDebug.js'
import { createRepositoryOrgRoles } from './repositoryOrgRoles.js'
import { TRUSTED_DEVICE_IDLE_TIMEOUT_MS } from './repositorySessionConstants.js'
import { createRepositoryLoginThrottle } from './repositoryLoginThrottle.js'
import { nowIso, sessionExpiresAt, idleCutoffIso, absoluteCutoffIso, createId, normalizeDisplayName, normalizeRoleLabel, toAccount, toModuleGrant, profileSyncSnapshot, profileSyncSnapshotsEqual, moduleGrantsEqual, toAuditLog, toLoginRecord, passwordMatchesAccount, type AccountRow, type ProfileSyncTargetRow, type ModuleGrantRow, type AuditLogRow } from './repositoryMapping.js'
import { shanghaiDateKey, shanghaiDayUtcBounds } from '../deviceInfo.js'
import { openTradaSqlite } from '@trada/backend-kit/sqlite'
import { DatabaseSync } from 'node:sqlite'
import { hashPasswordAsync } from '../auth/password.js'
import { createSessionToken, hashSessionToken } from '../auth/session.js'
import { migratePlatformDatabase } from './migrate.js'
import { createReadOnlyPreviewStore } from './readOnlyPreview.js'
import { createThemePreferenceStore } from './themePreference.js'
import { createTableViewPreferenceStore } from './tableViewPreference.js'
import { MODULE_KEYS, type ModuleGrant } from '@trada/shared/moduleAccess'
import {
  PlatformCommitOutcomeUnknownError,
  runPlatformTransactionProtocol,
} from './transactionProtocol.js'
import {
  createPlatformAdminOperationLock,
  type PlatformAdminOperationLock,
} from './adminOperationLock.js'
import type {
  PlatformAccountStatus,
  PlatformAccount,
  ProfileSyncTarget,
  PlatformAuditLog,
  CreateAccountInput,
  AuditLogInput,
  PlatformRepository,
  CreateRepositoryOptions,
} from './repositoryModels.js'

export type {
  PlatformAccountStatus,
  PlatformAccount,
  ProfileSyncSnapshot,
  ProfileSyncTarget,
  ModuleGrantSyncExpectation,
  PlatformAuditLog,
  PlatformLoginRecord,
  PermissionDebugSession,
  PublicPlatformAccount,
  CreateAccountInput,
  AuditLogInput,
  InitialAdminBootstrapOutcome,
  InitialAdminBootstrapResult,
  PlatformRepository,
  CreateRepositoryOptions,
  PlatformRoleTemplate,
  RoleTemplateModulePermissionsMap,
  RoleTemplateModuleRoleMap,
  SaveRoleTemplateInput,
} from './repositoryModels.js'

export {
  DuplicateRoleTemplateNameError,
  RoleTemplateNotFoundError,
  InvalidReportingHierarchyError,
} from './repositoryOrgRoles.js'

export { PLATFORM_SESSION_IDLE_TIMEOUT_MS, PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS } from './repositorySessionConstants.js'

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
export { toPublicAccount } from './publicAccount.js'
export function createRepository(options: CreateRepositoryOptions): PlatformRepository {
  const { sqlitePath } = options
  const db = openTradaSqlite(sqlitePath)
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

  function buildModuleGrantsForAccount(accountId: string, rows: ReadonlyArray<ModuleGrantRow>): ModuleGrant[] {
    const rowByModuleKey = new Map<string, ModuleGrantRow>()
    for (const row of rows) {
      rowByModuleKey.set(row.module_key, row)
    }
    return MODULE_KEYS.map((moduleKey) => {
      const row = rowByModuleKey.get(moduleKey)
      return toModuleGrant(accountId, moduleKey, row?.enabled === 1, row?.display_label ?? '')
    })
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
      managerAccountId: null,
      roleTemplateId: null,
      inOrgTree: false,
      lastLoginAt: null,
      lastActiveAt: null,
      lastLoginDevice: null,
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
    const createdAt = input.createdAt?.trim() || nowIso()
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
  function insertSession(accountId: string, trustedDeviceName?: string, loginDevice?: string): string {
    const account = getAccountById(accountId)

    if (!account || account.status !== 'active') {
      throw new Error('Cannot create a session for an inactive platform account')
    }

    const token = createSessionToken()
    const createdAt = nowIso()
    const expiresAt = sessionExpiresAt(trustedDeviceName ? TRUSTED_DEVICE_IDLE_TIMEOUT_MS : undefined, Date.parse(createdAt))

    db.prepare(
      `insert into shared_sessions (
        id,
        account_id,
        token_hash,
        created_at,
        last_activity_at,
        expires_at,
        trusted_device_name
      ) values (?, ?, ?, ?, ?, ?, ?)`,
    ).run(createId('session'), accountId, hashSessionToken(token), createdAt, createdAt, expiresAt, trustedDeviceName ?? null)

    const normalizedDevice = loginDevice?.trim() || trustedDeviceName?.trim() || null
    db.prepare(
      `update shared_accounts
       set last_login_at = case
             when last_login_at is null or last_login_at < ? then ?
             else last_login_at
           end,
           last_active_at = case
             when last_active_at is null or last_active_at < ? then ?
             else last_active_at
           end,
           last_login_device = coalesce(?, last_login_device)
       where id = ?`,
    ).run(createdAt, createdAt, createdAt, createdAt, normalizedDevice, accountId)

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

  const previewStore = createReadOnlyPreviewStore({
    db, transaction: runImmediateTransaction, authenticatedAccount: (token) => repository.getAccountBySessionToken(token),
    accountById: getAccountById, audit: insertAuditLog, assertAvailable: assertRepositoryAvailable,
  })

  const debug = createRepositoryPermissionDebug(db, getAccountById, runImmediateTransaction, insertAuditLog)
  const repository: PlatformRepository = {
    ...createThemePreferenceStore(db),
    ...createTableViewPreferenceStore(db),
    readonlyPreview: () => previewStore,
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

    createPermissionDebugSession: debug.createPermissionDebugSession,
    createPermissionDebugSessionWithAudit: debug.createPermissionDebugSessionWithAudit,
    async authenticateAccount(username, password) {
      const account = this.getAccountByUsername(username)

      if (!account || account.status !== 'active' || !(await passwordMatchesAccount(account, password))) {
        assertRepositoryAvailable()
        return null
      }

      assertRepositoryAvailable()
      return account
    },

    createSession(accountId, options) {
      return insertSession(accountId, options?.trustedDeviceName, options?.loginDevice)
    },

    createSessionWithAudit(accountId, expected, audit, options) {
      return runImmediateTransaction(() => {
        const currentAccount = getAccountById(accountId)
        if (
          !currentAccount ||
          currentAccount.passwordHash !== expected.passwordHash ||
          currentAccount.status !== expected.status
        ) {
          throw new AccountMutationConflictError()
        }
        const token = insertSession(
          accountId,
          currentAccount.mustChangePassword ? undefined : options?.trustedDeviceName,
          options?.loginDevice,
        )
        if (options?.previousToken) repository.revokeSessionToken(options.previousToken)
        insertAuditLog(audit)
        return token
      })
    },

    getAccountBySessionToken(token) {
      return repository.getSession(token)?.account ?? null
    },

    getSession(token) {
      if (!token) {
        return null
      }

      const row = db
        .prepare(
          `select shared_accounts.*, shared_sessions.trusted_device_name
           from shared_sessions
           join shared_accounts on shared_accounts.id = shared_sessions.account_id
           where shared_sessions.token_hash = ?
             and shared_sessions.revoked_at is null
             and shared_sessions.expires_at > ?
             and (
               shared_sessions.trusted_device_name is not null or (
                 coalesce(shared_sessions.last_activity_at, shared_sessions.created_at) > ?
                 and shared_sessions.created_at > ?
               )
             )
             and shared_accounts.status = 'active'`,
        )
        .get(hashSessionToken(token), nowIso(), idleCutoffIso(), absoluteCutoffIso()) as (AccountRow & { trusted_device_name: string | null }) | undefined

      return row ? { account: toAccount(row), trusted: row.trusted_device_name !== null } : null
    },

    refreshSessionToken(token, trusted = false) {
      if (!token) return false

      const touchedAt = nowIso()
      const tokenHash = hashSessionToken(token)
      const updated = trusted
        ? db.prepare(
            `update shared_sessions
             set last_activity_at = ?, expires_at = ?
             where token_hash = ? and trusted_device_name is not null
               and revoked_at is null and expires_at > ?
               and exists (select 1 from shared_accounts where id = account_id and status = 'active')
             returning account_id`,
          ).get(touchedAt, sessionExpiresAt(TRUSTED_DEVICE_IDLE_TIMEOUT_MS, Date.parse(touchedAt)), tokenHash, touchedAt) as { account_id?: string } | undefined
        : db.prepare(
            `update shared_sessions
             set last_activity_at = ?, expires_at = ?
             where token_hash = ? and trusted_device_name is null
               and revoked_at is null
               and expires_at > ?
               and coalesce(last_activity_at, created_at) > ?
               and created_at > ?
             returning account_id`,
          ).get(touchedAt, sessionExpiresAt(), tokenHash, touchedAt, idleCutoffIso(), absoluteCutoffIso()) as { account_id?: string } | undefined

      if (!updated?.account_id) return false

      db.prepare(
        `update shared_accounts
         set last_active_at = case
           when last_active_at is null or last_active_at < ? then ?
           else last_active_at
         end
         where id = ?`,
      ).run(touchedAt, touchedAt, updated.account_id)

      return true
    },

    listTrustedDevices(accountId, currentToken) {
      return db.prepare(
        `select id, trusted_device_name as name, last_activity_at as lastActivityAt,
                expires_at as expiresAt, token_hash = ? as current
         from shared_sessions
         where account_id = ? and trusted_device_name is not null and revoked_at is null and expires_at > ?
         order by last_activity_at desc, id`,
      ).all(hashSessionToken(currentToken), accountId, nowIso()).map((row) => ({
        id: String(row.id),
        name: String(row.name),
        lastActivityAt: String(row.lastActivityAt),
        expiresAt: String(row.expiresAt),
        current: Boolean(row.current),
      }))
    },

    revokeTrustedDevice(accountId, deviceId, currentToken) {
      const now = nowIso()
      const row = db.prepare(
        `update shared_sessions set revoked_at = ?
         where account_id = ? and id = ? and trusted_device_name is not null and revoked_at is null and expires_at > ?
         returning token_hash as tokenHash, token_hash = ? as current`,
      ).get(now, accountId, deviceId, now, hashSessionToken(currentToken)) as { tokenHash: string; current: number } | undefined
      return row ? { current: Boolean(row.current), tokenHash: String(row.tokenHash) } : null
    },

    getAccountById,

    getProfileSyncTarget,

    getPermissionDebugSessionByToken: debug.getPermissionDebugSessionByToken,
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

    recordTrustedSessionResumeIfNeeded(input) {
      const { accountId, sessionTokenHash, occurredAtIso, deviceName, userAgent, clientIp } = input
      if (!accountId || !sessionTokenHash || !occurredAtIso) return false
      const occurredDay = shanghaiDateKey(occurredAtIso)
      if (!occurredDay) return false

      return runImmediateTransaction(() => {
        const sessionRow = db
          .prepare(
            `select created_at, trusted_device_name
             from shared_sessions
             where token_hash = ? and account_id = ? and revoked_at is null`,
          )
          .get(sessionTokenHash, accountId) as { created_at: string; trusted_device_name: string | null } | undefined

        if (!sessionRow?.trusted_device_name) return false
        const createdDay = shanghaiDateKey(sessionRow.created_at)
        if (!createdDay || occurredDay <= createdDay) return false

        const { startIso, endExclusiveIso } = shanghaiDayUtcBounds(occurredDay)
        const existing = db
          .prepare(
            `select 1
             from platform_audit_logs
             where actor_account_id = ?
               and action in ('login_success', 'trusted_session_resume')
               and created_at >= ?
               and created_at < ?
             limit 1`,
          )
          .get(accountId, startIso, endExclusiveIso)

        if (existing) return false

        const account = getAccountById(accountId)
        if (!account || account.status !== 'active') return false

        const resolvedDevice = deviceName?.trim() || sessionRow.trusted_device_name.trim()
        insertAuditLog({
          actorAccountId: account.id,
          targetAccountId: account.id,
          action: 'trusted_session_resume',
          detail: {
            username: account.username,
            displayName: account.displayName.trim() || account.username,
            deviceName: resolvedDevice,
            userAgent: userAgent?.trim() ?? '',
            ...(clientIp?.trim() ? { clientIp: clientIp.trim() } : {}),
            shanghaiDate: occurredDay,
          },
          createdAt: occurredAtIso,
        })
        return true
      })
    },

    touchAccountLastOnlineAt(accountId, lastOnlineAt, options) {
      if (!accountId || !lastOnlineAt) return
      const sessionTokenHash = options?.sessionTokenHash?.trim() || ''
      const parsedBrowserDevice = options?.deviceName?.trim() || null

      let resolvedDevice = parsedBrowserDevice
      let trustedSessionFound = false

      if (sessionTokenHash) {
        const sessionRow = db
          .prepare(
            `select trusted_device_name
             from shared_sessions
             where token_hash = ? and account_id = ? and revoked_at is null`,
          )
          .get(sessionTokenHash, accountId) as { trusted_device_name: string | null } | undefined

        if (sessionRow) {
          db.prepare(
            `update shared_sessions
             set last_activity_at = case
                   when last_activity_at is null or last_activity_at < ? then ?
                   else last_activity_at
                 end
             where token_hash = ? and account_id = ? and revoked_at is null`,
          ).run(lastOnlineAt, lastOnlineAt, sessionTokenHash, accountId)

          if (sessionRow.trusted_device_name?.trim()) {
            trustedSessionFound = true
            resolvedDevice = resolvedDevice ?? sessionRow.trusted_device_name.trim()
          }
        }
      }

      db.prepare(
        `update shared_accounts
         set last_online_at = case
               when last_online_at is null or last_online_at < ? then ?
               else last_online_at
             end,
             last_active_at = case
               when last_active_at is null or last_active_at < ? then ?
               else last_active_at
             end,
             last_login_device = coalesce(?, last_login_device)
         where id = ?`,
      ).run(lastOnlineAt, lastOnlineAt, lastOnlineAt, lastOnlineAt, resolvedDevice, accountId)

      if (trustedSessionFound && sessionTokenHash) {
        this.recordTrustedSessionResumeIfNeeded({
          accountId,
          sessionTokenHash,
          occurredAtIso: lastOnlineAt,
          deviceName: resolvedDevice,
          userAgent: options?.userAgent,
          clientIp: options?.clientIp,
        })
      }
    },

    listRecentlyOnlineAccounts(sinceIso, currentNowIso = nowIso()) {
      if (!sinceIso) return []
      const parsedNowMs = Date.parse(currentNowIso)
      const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : Date.now()
      const effectiveNowIso = new Date(nowMs).toISOString()
      const rows = db
        .prepare(
          `select
             a.id,
             s.token_hash,
             coalesce(s.last_activity_at, s.created_at) as last_online_at
           from shared_sessions s
           join shared_accounts a on a.id = s.account_id
           where a.status = 'active'
             and s.revoked_at is null
             and s.expires_at > ?
             and (
               s.trusted_device_name is not null or (
                 coalesce(s.last_activity_at, s.created_at) > ?
                 and s.created_at > ?
               )
             )
             and coalesce(s.last_activity_at, s.created_at) >= ?
             and coalesce(a.last_online_at, a.last_active_at) >= ?`,
        )
        .all(
          effectiveNowIso,
          idleCutoffIso(nowMs),
          absoluteCutoffIso(nowMs),
          sinceIso,
          sinceIso,
        ) as unknown as Array<{ id: string; token_hash: string; last_online_at: string }>

      return rows.map((row) => ({
        id: row.id,
        sessionTokenHash: row.token_hash,
        lastOnlineAt: row.last_online_at,
      }))
    },

    listRecentOfflineUsers(excludeAccountIds, limit = 3) {
      const safeLimit = Math.max(0, Math.min(20, Math.floor(limit)))
      if (safeLimit === 0) return []
      const excluded = Array.from(new Set(excludeAccountIds.filter(Boolean)))
      const excludeClause = excluded.length > 0
        ? `and a.id not in (${excluded.map(() => '?').join(', ')})`
        : ''
      const rows = db
        .prepare(
          `select
             a.id,
             a.username,
             a.display_name,
             coalesce(a.last_online_at, a.last_active_at, s.max_activity_at) as last_online_at
           from shared_accounts a
           left join (
             select account_id, max(coalesce(last_activity_at, created_at)) as max_activity_at
             from shared_sessions
             group by account_id
           ) s on s.account_id = a.id
           where a.status = 'active'
             and coalesce(a.last_online_at, a.last_active_at, s.max_activity_at) is not null
             ${excludeClause}
           order by last_online_at desc, a.id asc
           limit ?`,
        )
        .all(...excluded, safeLimit) as unknown as Array<{
          id: string
          username: string
          display_name: string
          last_online_at: string
        }>

      return rows.map((row) => ({
        id: row.id,
        name: row.display_name.trim() || row.username,
        lastOnlineAt: row.last_online_at,
      }))
    },

    listLoginRecords(options) {
      const actions = options?.actions && options.actions.length > 0
        ? [...options.actions]
        : ['login_success', 'trusted_session_resume']
      const conditions: string[] = [`action in (${actions.map(() => '?').join(', ')})`]
      const params: Array<string | number> = [...actions]

      if (options?.accountId?.trim()) {
        const accountId = options.accountId.trim()
        conditions.push('(actor_account_id = ? or target_account_id = ?)')
        params.push(accountId, accountId)
      }
      if (options?.query?.trim()) {
        const pattern = `%${options.query.trim().toLowerCase()}%`
        conditions.push('lower(detail_json) like ?')
        params.push(pattern)
      }

      const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 200)))
      const offset = Math.max(0, Math.floor(options?.offset ?? 0))

      const rows = db
        .prepare(
          `select * from platform_audit_logs
           where ${conditions.join(' and ')}
           order by created_at desc, id desc
           limit ? offset ?`,
        )
        .all(...params, limit, offset) as unknown as AuditLogRow[]

      return rows.map(toLoginRecord)
    },

    countLoginRecords(options) {
      const actions = options?.actions && options.actions.length > 0
        ? [...options.actions]
        : ['login_success', 'trusted_session_resume']
      const conditions: string[] = [`action in (${actions.map(() => '?').join(', ')})`]
      const params: Array<string | number> = [...actions]

      if (options?.accountId?.trim()) {
        const accountId = options.accountId.trim()
        conditions.push('(actor_account_id = ? or target_account_id = ?)')
        params.push(accountId, accountId)
      }
      if (options?.query?.trim()) {
        const pattern = `%${options.query.trim().toLowerCase()}%`
        conditions.push('lower(detail_json) like ?')
        params.push(pattern)
      }

      const row = db
        .prepare(
          `select count(*) as count from platform_audit_logs
           where ${conditions.join(' and ')}`,
        )
        .get(...params) as { count: number }

      return row.count
    },

    listModuleGrants(accountId) {
      const rows = db
        .prepare('select account_id, module_key, enabled, display_label from module_grants where account_id = ?')
        .all(accountId) as unknown as ModuleGrantRow[]

      return buildModuleGrantsForAccount(accountId, rows)
    },

    listModuleGrantsByAccountIds(accountIds) {
      const uniqueIds = [...new Set(accountIds)]
      const result = new Map<string, ModuleGrant[]>()
      if (uniqueIds.length === 0) return result

      const rowsByAccountId = new Map<string, ModuleGrantRow[]>()
      const CHUNK_SIZE = 500
      for (let offset = 0; offset < uniqueIds.length; offset += CHUNK_SIZE) {
        const chunk = uniqueIds.slice(offset, offset + CHUNK_SIZE)
        const placeholders = chunk.map(() => '?').join(', ')
        const rows = db
          .prepare(
            `select account_id, module_key, enabled, display_label
             from module_grants
             where account_id in (${placeholders})`,
          )
          .all(...chunk) as unknown as ModuleGrantRow[]
        for (const row of rows) {
          const list = rowsByAccountId.get(row.account_id)
          if (list) {
            list.push(row)
          } else {
            rowsByAccountId.set(row.account_id, [row])
          }
        }
      }

      for (const accountId of uniqueIds) {
        result.set(accountId, buildModuleGrantsForAccount(accountId, rowsByAccountId.get(accountId) ?? []))
      }
      return result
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

    ...createRepositoryLoginThrottle(db, runImmediateTransaction),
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
      return runImmediateTransaction(() => {
        const account = updateAccountPasswordHash(accountId, passwordHash, mustChangePassword)
        db.prepare(
          `update shared_sessions set revoked_at = ?
           where account_id = ? and trusted_device_name is not null and revoked_at is null`,
        ).run(nowIso(), accountId)
        return account
      })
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

    async changeOwnPasswordAndRotateSession(accountId, password, options, audit) {
      const passwordHash = await hashPasswordAsync(password)

      return runImmediateTransaction(() => {
        const updatedAccount = compareAndSetAccountPasswordHash(
          accountId,
          passwordHash,
          false,
          options.expectedPasswordHash,
          options.expectedStatus,
        )
        revokeAccountSessions(accountId)
        insertAuditLog(audit)
        const sessionToken = insertSession(accountId, options.trustedDeviceName, options.loginDevice)
        return {
          account: getAccountById(accountId) ?? updatedAccount,
          sessionToken,
        }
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
    ...createRepositoryOrgRoles({
      db,
      runImmediateTransaction,
      getAccountById,
      insertAuditLog,
    }),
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
