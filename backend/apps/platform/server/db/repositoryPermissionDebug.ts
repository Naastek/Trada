import type { DatabaseSync } from 'node:sqlite'
import { createSessionToken, hashSessionToken } from '../auth/session.js'
import type { PlatformAccount, PlatformAuditLog, AuditLogInput, PermissionDebugSession, PlatformRepository } from './repositoryModels.js'
import { createId, nowIso, toPermissionDebugSession, type PermissionDebugSessionRow } from './repositoryMapping.js'

export function createRepositoryPermissionDebug(
  db: DatabaseSync,
  getAccountById: (accountId: string) => PlatformAccount | null,
  runImmediateTransaction: <T>(work: () => T) => T,
  insertAuditLog: (input: AuditLogInput) => PlatformAuditLog,
): Pick<PlatformRepository, 'createPermissionDebugSession' | 'createPermissionDebugSessionWithAudit' | 'getPermissionDebugSessionByToken'> {
  return {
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

  }
}
