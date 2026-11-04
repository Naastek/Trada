import { sqliteRowsForFingerprint, tombstoneUserId, openSqlite, FORMDESK_ERASURE_SCHEMA, runTransaction, readTargetBackup, targetSnapshotFingerprint } from './delete-auth-user-core.mjs'
import { normalizeAuthUserId, pseudonymizedAuthUserId } from './delete-auth-user.stoka-sql.mjs'

function parseStringArray(value) {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : []
  } catch {
    return []
  }
}

function formdeskTargetSnapshot(db, normalized) {
  const users = sqliteRowsForFingerprint(
    db,
    'select * from users where auth_user_id = ? order by id',
    [normalized],
  )
  const userIds = users.map((row) => row.id)
  const userIdSet = new Set(userIds)
  const byUserIds = (tableName, orderBy = 'rowid') => userIds.length
    ? sqliteRowsForFingerprint(
      db,
      `select * from ${tableName} where user_id in (${userIds.map(() => '?').join(', ')}) order by ${orderBy}`,
      userIds,
    )
    : []
  const auditByTarget = (tableName) => sqliteRowsForFingerprint(
    db,
    `select * from ${tableName}
     where actor_auth_user_id = ? or target_auth_user_id = ?${
       userIds.length ? ` or target_user_id in (${userIds.map(() => '?').join(', ')})` : ''
     } order by id`,
    [normalized, normalized, ...userIds],
  )
  const visibilityConfigurations = sqliteRowsForFingerprint(
    db,
    'select * from master_data_visibility_configurations order by resource_type, record_id',
  ).filter((row) => parseStringArray(row.user_ids).some((userId) => userIdSet.has(userId)))
  const visibilityAuditLogs = sqliteRowsForFingerprint(
    db,
    'select * from master_data_visibility_audit_logs order by id',
  ).filter((row) => (
    row.actor_auth_user_id === normalized ||
    parseStringArray(row.old_user_ids).some((userId) => userIdSet.has(userId)) ||
    parseStringArray(row.new_user_ids).some((userId) => userIdSet.has(userId))
  ))
  return {
    users,
    userSessions: byUserIds('user_sessions', 'id'),
    userCustomerPermissions: byUserIds('user_customer_permissions', 'customer_id'),
    userPermissionOverrides: byUserIds('user_permission_overrides', 'permission_key'),
    visibilityConfigurations,
    visibilityAuditLogs,
    customerPermissionAuditLogs: auditByTarget('customer_permission_audit_logs'),
    permissionAuditLogs: auditByTarget('formdesk_permission_audit_logs'),
    signingPresets: byUserIds('signing_presets', 'id'),
    customersWithCreator: userIds.length
      ? sqliteRowsForFingerprint(
        db,
        `select * from customers where created_by_user_id in (${userIds.map(() => '?').join(', ')}) order by id`,
        userIds,
      )
      : [],
  }
}

function formdeskSummaryFromSnapshot(snapshot) {
  return {
    users: snapshot.users.length,
    userSessions: snapshot.userSessions.length,
    userCustomerPermissions: snapshot.userCustomerPermissions.length,
    userPermissionOverrides: snapshot.userPermissionOverrides.length,
    masterDataVisibilityConfigurations: snapshot.visibilityConfigurations.length,
    masterDataVisibilityAuditLogs: snapshot.visibilityAuditLogs.length,
    signingPresets: snapshot.signingPresets.length,
    customersWithCreator: snapshot.customersWithCreator.length,
    customerPermissionAuditLogs: snapshot.customerPermissionAuditLogs.length,
    formdeskPermissionAuditLogs: snapshot.permissionAuditLogs.length,
  }
}

function formdeskTargetIsErased(db, normalized) {
  return Object.values(formdeskTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

function replaceFormdeskAuditUserIds(value, targetUserIds, replacement) {
  return JSON.stringify(parseStringArray(value).map((userId) => (
    targetUserIds.has(userId) ? replacement : userId
  )))
}

export function purgeFormdeskSqlite({
  sqlitePath,
  authUserId,
  apply = false,
  metadataBackupPath = null,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const deletedUserId = tombstoneUserId(normalized)
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'FormDesk',
    readOnly: !apply,
    schema: FORMDESK_ERASURE_SCHEMA,
  })

  try {
    let targetSnapshot = formdeskTargetSnapshot(db, normalized)
    let summary = formdeskSummaryFromSnapshot(targetSnapshot)

    if (!apply) return summary

    runTransaction(db, () => {
      const backupSnapshot = readTargetBackup({
        backupPath: metadataBackupPath,
        databaseIdentity: 'FormDesk',
        schema: FORMDESK_ERASURE_SCHEMA,
        snapshot: (backup) => formdeskTargetSnapshot(backup, normalized),
      })
      targetSnapshot = formdeskTargetSnapshot(db, normalized)
      summary = formdeskSummaryFromSnapshot(backupSnapshot)
      if (
        targetSnapshotFingerprint('formdesk-target-v1', targetSnapshot) !==
        targetSnapshotFingerprint('formdesk-target-v1', backupSnapshot)
      ) {
        if (formdeskTargetIsErased(db, normalized)) return
        throw new Error('FormDesk target changed after the initial backup set; refusing account deletion')
      }
      const targetUserIds = new Set(targetSnapshot.users.map((row) => row.id))
      if (summary.customerPermissionAuditLogs > 0 || summary.formdeskPermissionAuditLogs > 0) {
        db.prepare(
          `insert into users (
            id, username, role, name, auth_user_id, password_hash, created_at, updated_at
          ) values (?, ?, 'deleted', '已删除账号', null, '', datetime('now'), datetime('now'))
          on conflict(id) do nothing`,
        ).run(deletedUserId, deletedUserId)
      }
      const updateVisibilityConfiguration = db.prepare(
        `update master_data_visibility_configurations
         set user_ids = ? where resource_type = ? and record_id = ?`,
      )
      for (const row of targetSnapshot.visibilityConfigurations) {
        updateVisibilityConfiguration.run(
          JSON.stringify(parseStringArray(row.user_ids).filter((userId) => !targetUserIds.has(userId))),
          row.resource_type,
          row.record_id,
        )
      }
      const updateVisibilityAudit = db.prepare(
        `update master_data_visibility_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             actor_username = case when actor_auth_user_id = ? then '' else actor_username end,
             actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end,
             old_user_ids = ?, new_user_ids = ?
         where id = ?`,
      )
      for (const row of targetSnapshot.visibilityAuditLogs) {
        updateVisibilityAudit.run(
          normalized,
          pseudonym,
          normalized,
          normalized,
          replaceFormdeskAuditUserIds(row.old_user_ids, targetUserIds, deletedUserId),
          replaceFormdeskAuditUserIds(row.new_user_ids, targetUserIds, deletedUserId),
          row.id,
        )
      }
      db.prepare(
        `update customer_permission_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             actor_username = case when actor_auth_user_id = ? then '' else actor_username end,
             actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end,
             target_auth_user_id = case when target_auth_user_id = ? then ? else target_auth_user_id end,
             target_user_id = case
               when target_user_id in (select id from users where auth_user_id = ?) then ?
               else target_user_id
             end
         where actor_auth_user_id = ?
            or target_auth_user_id = ?
            or target_user_id in (select id from users where auth_user_id = ?)`,
      ).run(
        normalized,
        pseudonym,
        normalized,
        normalized,
        normalized,
        pseudonym,
        normalized,
        deletedUserId,
        normalized,
        normalized,
        normalized,
      )
      db.prepare(
        `update formdesk_permission_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             actor_username = case when actor_auth_user_id = ? then '' else actor_username end,
             actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end,
             target_auth_user_id = case when target_auth_user_id = ? then ? else target_auth_user_id end,
             target_user_id = case
               when target_user_id in (select id from users where auth_user_id = ?) then ?
               else target_user_id
             end
         where actor_auth_user_id = ?
            or target_auth_user_id = ?
            or target_user_id in (select id from users where auth_user_id = ?)`,
      ).run(
        normalized,
        pseudonym,
        normalized,
        normalized,
        normalized,
        pseudonym,
        normalized,
        deletedUserId,
        normalized,
        normalized,
        normalized,
      )
      db.prepare(
        `delete from signing_presets
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `update customers
         set created_by_user_id = ''
         where created_by_user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from user_sessions
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from user_customer_permissions
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from user_permission_overrides
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare('delete from users where auth_user_id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}


export { formdeskTargetSnapshot, formdeskSummaryFromSnapshot }
