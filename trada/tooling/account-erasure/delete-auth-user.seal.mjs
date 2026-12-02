import { sqliteRowsForFingerprint, tuplePredicate, likePattern, openSqlite, SEAL_ERASURE_SCHEMA, runTransaction, readTargetBackup, targetSnapshotFingerprint, updateIdentityJsonRows } from './delete-auth-user-core.mjs'
import { normalizeAuthUserId, pseudonymizedAuthUserId } from './delete-auth-user.stoka-sql.mjs'

function sealTargetSnapshot(db, normalized) {
  const profiles = sqliteRowsForFingerprint(
    db,
    'select * from seal_profiles where auth_user_id = ? order by auth_user_id',
    [normalized],
  )
  const cases = sqliteRowsForFingerprint(
    db,
    'select * from seal_cases where operator_auth_user_id = ? order by id',
    [normalized],
  )
  const caseIds = cases.map((row) => row.id)
  const identityLinks = sqliteRowsForFingerprint(
    db,
    'select * from seal_feishu_identity_links where auth_user_id = ? order by id',
    [normalized],
  )
  const feishuIdentity = tuplePredicate(
    ['connection_id', 'applicant_feishu_user_id'],
    identityLinks.map((row) => [row.connection_id, row.feishu_user_id]),
  )
  const approvalBatches = sqliteRowsForFingerprint(
    db,
    `select * from seal_feishu_approval_batches
     where operator_auth_user_id = ? or (${feishuIdentity.sql}) order by id`,
    [normalized, ...feishuIdentity.params],
  )
  const eventIdentityTuples = [
    ...identityLinks.map((row) => [row.connection_id, row.feishu_user_id]),
    ...approvalBatches.map((row) => [row.connection_id, row.applicant_feishu_user_id]),
  ]
  const eventBatchTuples = approvalBatches.map((row) => [row.connection_id, row.instance_code])
  const eventIdentity = tuplePredicate(
    ['connection_id', 'applicant_feishu_user_id'],
    eventIdentityTuples,
  )
  const eventBatch = tuplePredicate(['connection_id', 'instance_code'], eventBatchTuples)
  return {
    profiles,
    permissionOverrides: sqliteRowsForFingerprint(
      db,
      'select * from seal_permission_overrides where auth_user_id = ? order by permission_key',
      [normalized],
    ),
    cases,
    caseFtsRows: caseIds.length
      ? sqliteRowsForFingerprint(
        db,
        `select rowid, * from seal_cases_fts
         where case_id in (${caseIds.map(() => '?').join(', ')}) order by rowid`,
        caseIds,
      )
      : [],
    caseGrants: sqliteRowsForFingerprint(
      db,
      'select * from seal_case_grants where grantee_auth_user_id = ? order by id',
      [normalized],
    ),
    assetVersions: sqliteRowsForFingerprint(
      db,
      'select * from seal_asset_versions where owner_auth_user_id = ? order by id',
      [normalized],
    ),
    auditLogs: sqliteRowsForFingerprint(
      db,
      `select * from seal_audit_logs
       where actor_auth_user_id = ? or detail_json like ? order by id`,
      [normalized, likePattern(normalized)],
    ),
    feishuIdentityLinks: identityLinks,
    feishuConnectionDrafts: sqliteRowsForFingerprint(
      db,
      'select * from seal_feishu_connection_drafts where auth_user_id = ? order by auth_user_id',
      [normalized],
    ),
    feishuConnectionsUpdatedBy: sqliteRowsForFingerprint(
      db,
      'select * from seal_feishu_connections where updated_by_auth_user_id = ? order by id',
      [normalized],
    ),
    feishuMappingsUpdatedBy: sqliteRowsForFingerprint(
      db,
      'select * from seal_feishu_connection_mappings where updated_by_auth_user_id = ? order by connection_id',
      [normalized],
    ),
    feishuApprovalBatches: approvalBatches,
    feishuEvents: sqliteRowsForFingerprint(
      db,
      `select * from seal_feishu_events
       where (${eventIdentity.sql}) or (${eventBatch.sql}) order by id`,
      [...eventIdentity.params, ...eventBatch.params],
    ),
  }
}

function sealSummaryFromSnapshot(snapshot) {
  return {
    profiles: snapshot.profiles.length,
    permissionOverrides: snapshot.permissionOverrides.length,
    cases: snapshot.cases.length,
    caseFtsRows: snapshot.caseFtsRows.length,
    caseGrants: snapshot.caseGrants.length,
    assetVersions: snapshot.assetVersions.length,
    auditLogs: snapshot.auditLogs.length,
    feishuIdentityLinks: snapshot.feishuIdentityLinks.length,
    feishuConnectionDrafts: snapshot.feishuConnectionDrafts.length,
    feishuConnectionsUpdatedBy: snapshot.feishuConnectionsUpdatedBy.length,
    feishuMappingsUpdatedBy: snapshot.feishuMappingsUpdatedBy.length,
    feishuApprovalBatches: snapshot.feishuApprovalBatches.length,
    feishuEvents: snapshot.feishuEvents.length,
  }
}

function sealTargetIsErased(db, normalized) {
  return Object.values(sealTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

export function purgeSealSqlite({
  sqlitePath,
  authUserId,
  apply = false,
  metadataBackupPath = null,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'Seal',
    readOnly: !apply,
    schema: SEAL_ERASURE_SCHEMA,
  })

  try {
    let targetSnapshot = sealTargetSnapshot(db, normalized)
    let summary = sealSummaryFromSnapshot(targetSnapshot)
    if (!apply) return summary

    runTransaction(db, () => {
      const backupSnapshot = readTargetBackup({
        backupPath: metadataBackupPath,
        databaseIdentity: 'Seal',
        schema: SEAL_ERASURE_SCHEMA,
        snapshot: (backup) => sealTargetSnapshot(backup, normalized),
      })
      targetSnapshot = sealTargetSnapshot(db, normalized)
      summary = sealSummaryFromSnapshot(backupSnapshot)
      if (
        targetSnapshotFingerprint('seal-target-v1', targetSnapshot) !==
        targetSnapshotFingerprint('seal-target-v1', backupSnapshot)
      ) {
        if (sealTargetIsErased(db, normalized)) return
        throw new Error('Seal target changed after the initial backup set; refusing account deletion')
      }

      const profiles = targetSnapshot.profiles
      updateIdentityJsonRows(db, {
        authUserId: normalized,
        displayNames: profiles.map((row) => row.display_name),
        jsonColumn: 'detail_json',
        localUserIds: [],
        pseudonym,
        rows: targetSnapshot.auditLogs,
        tableName: 'seal_audit_logs',
        usernames: profiles.map((row) => row.username),
      })
      db.prepare(
        `update seal_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             actor_username = case when actor_auth_user_id = ? then '' else actor_username end,
             actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end
         where actor_auth_user_id = ? or detail_json like ?`,
      ).run(normalized, pseudonym, normalized, normalized, normalized, likePattern(normalized))
      db.prepare(
        `update seal_cases
         set operator_auth_user_id = ?, operator_username = '', operator_display_name = '已删除账号',
             updated_at = datetime('now')
         where operator_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      const replaceFts = db.prepare(
        `insert into seal_cases_fts(
          case_id, title, seal_reason, operator, source_file_name, asset_names, content
        ) values(?, ?, ?, '已删除账号', ?, ?, ?)`,
      )
      for (const row of targetSnapshot.caseFtsRows) {
        db.prepare('delete from seal_cases_fts where rowid = ?').run(row.rowid)
        replaceFts.run(
          row.case_id,
          row.title,
          row.seal_reason,
          row.source_file_name,
          row.asset_names,
          row.content,
        )
      }
      db.prepare('delete from seal_case_grants where grantee_auth_user_id = ?').run(normalized)
      db.prepare(
        'update seal_asset_versions set owner_auth_user_id = ? where owner_auth_user_id = ?',
      ).run(pseudonym, normalized)
      db.prepare(
        'update seal_feishu_connections set updated_by_auth_user_id = ? where updated_by_auth_user_id = ?',
      ).run(pseudonym, normalized)
      db.prepare(
        `update seal_feishu_connection_mappings
         set updated_by_auth_user_id = ? where updated_by_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      for (const row of targetSnapshot.feishuEvents) {
        db.prepare('delete from seal_feishu_events where id = ?').run(row.id)
      }
      for (const row of targetSnapshot.feishuApprovalBatches) {
        db.prepare('delete from seal_feishu_approval_batches where id = ?').run(row.id)
      }
      db.prepare('delete from seal_feishu_identity_links where auth_user_id = ?').run(normalized)
      db.prepare('delete from seal_feishu_connection_drafts where auth_user_id = ?').run(normalized)
      db.prepare('delete from seal_permission_overrides where auth_user_id = ?').run(normalized)
      db.prepare('delete from seal_profiles where auth_user_id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}


export { sealTargetSnapshot, sealSummaryFromSnapshot }
