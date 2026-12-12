import type { DatabaseSync } from 'node:sqlite'
import { hashSessionToken } from '../auth/session.js'
import type { PlatformRepository } from './repositoryModels.js'
import { nowIso, toPermissionDebugSession, type PermissionDebugSessionRow } from './repositoryMapping.js'

export function createRepositoryPermissionDebug(
  db: DatabaseSync,
): Pick<PlatformRepository, 'getPermissionDebugSessionByToken'> {
  return {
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
