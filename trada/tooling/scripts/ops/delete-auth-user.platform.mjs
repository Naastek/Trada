import { sqliteRowsForFingerprint, likePattern, openSqlite, PLATFORM_ERASURE_SCHEMA, runTransaction, readTargetBackup, targetSnapshotFingerprint, updateIdentityJsonRows, sqliteTableExists } from './delete-auth-user-core.mjs'
import { normalizeAuthUserId, pseudonymizedAuthUserId } from './delete-auth-user.stoka-sql.mjs'

function platformTargetSnapshot(db, normalized) {
  return {
    accounts: sqliteRowsForFingerprint(db, 'select * from shared_accounts where id = ? order by id', [normalized]),
    sessions: sqliteRowsForFingerprint(db, 'select * from shared_sessions where account_id = ? order by id', [normalized]),
    grants: sqliteRowsForFingerprint(
      db,
      'select * from module_grants where account_id = ? order by module_key',
      [normalized],
    ),
    debugSessions: sqliteRowsForFingerprint(
      db,
      `select * from permission_debug_sessions
       where actor_account_id = ? or target_account_id = ? order by id`,
      [normalized, normalized],
    ),
    auditLogs: sqliteRowsForFingerprint(
      db,
      `select * from platform_audit_logs
       where actor_account_id = ? or target_account_id = ? or detail_json like ? order by id`,
      [normalized, normalized, likePattern(normalized)],
    ),
  }
}

function platformTargetIsErased(db, normalized) {
  return Object.values(platformTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

function platformSummaryFromSnapshot(snapshot) {
  return {
    sharedAccounts: snapshot.accounts.length,
    sharedSessions: snapshot.sessions.length,
    moduleGrants: snapshot.grants.length,
    permissionDebugSessions: snapshot.debugSessions.length,
    platformAuditLogs: snapshot.auditLogs.length,
  }
}

export function purgePlatformSqlite({
  sqlitePath,
  authUserId,
  apply = false,
  metadataBackupPath = null,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'PassAuth',
    readOnly: !apply,
    schema: PLATFORM_ERASURE_SCHEMA,
  })

  try {
    let targetSnapshot = platformTargetSnapshot(db, normalized)
    let summary = platformSummaryFromSnapshot(targetSnapshot)

    if (!apply) return summary

    runTransaction(db, () => {
      const backupSnapshot = readTargetBackup({
        backupPath: metadataBackupPath,
        databaseIdentity: 'PassAuth',
        schema: PLATFORM_ERASURE_SCHEMA,
        snapshot: (backup) => platformTargetSnapshot(backup, normalized),
      })
      targetSnapshot = platformTargetSnapshot(db, normalized)
      summary = platformSummaryFromSnapshot(backupSnapshot)
      if (
        targetSnapshotFingerprint('passauth-target-v1', targetSnapshot) !==
        targetSnapshotFingerprint('passauth-target-v1', backupSnapshot)
      ) {
        if (platformTargetIsErased(db, normalized)) return
        throw new Error('PassAuth target changed after the initial backup set; refusing account deletion')
      }
      const accounts = targetSnapshot.accounts
      updateIdentityJsonRows(db, {
        authUserId: normalized,
        displayNames: accounts.map((row) => row.display_name),
        jsonColumn: 'detail_json',
        localUserIds: [],
        pseudonym,
        rows: targetSnapshot.auditLogs,
        tableName: 'platform_audit_logs',
        usernames: accounts.map((row) => row.username),
      })
      db.prepare(
        `update platform_audit_logs
         set actor_account_id = case when actor_account_id = ? then ? else actor_account_id end,
             target_account_id = case when target_account_id = ? then ? else target_account_id end
         where actor_account_id = ?
            or target_account_id = ?
            or detail_json like ?`,
      ).run(normalized, pseudonym, normalized, pseudonym, normalized, normalized, likePattern(normalized))
      db.prepare(
        `delete from permission_debug_sessions
         where actor_account_id = ? or target_account_id = ?`,
      ).run(normalized, normalized)
      db.prepare('delete from shared_sessions where account_id = ?').run(normalized)
      db.prepare('delete from module_grants where account_id = ?').run(normalized)
      db.prepare('delete from shared_accounts where id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}

export function freezePlatformAccountForDeletion({ sqlitePath, authUserId }) {
  const normalized = normalizeAuthUserId(authUserId)
  const db = openSqlite(sqlitePath)

  try {
    const account = db.prepare('select status from shared_accounts where id = ?').get(normalized)
    if (!account) return { sharedAccounts: 0, previousStatus: null, revokedSessions: 0 }

    let revokedSessions = 0
    runTransaction(db, () => {
      db.prepare(
        "update shared_accounts set status = 'disabled', updated_at = datetime('now') where id = ?",
      ).run(normalized)
      if (sqliteTableExists(db, 'shared_sessions')) {
        revokedSessions = Number(
          db.prepare(
            "update shared_sessions set revoked_at = datetime('now') where account_id = ? and revoked_at is null",
          ).run(normalized).changes,
        )
      }
    })

    return { sharedAccounts: 1, previousStatus: account.status, revokedSessions }
  } finally {
    db.close()
  }
}


export { platformTargetSnapshot, platformSummaryFromSnapshot }
