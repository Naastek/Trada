import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import {
  assertAccountErasureIdentityCoverage,
  assertStokaErasureSummary,
  assertStokaUserReferenceContract,
  backupExpensesBatchFiles,
  backupBeforeApply,
  backupSqliteDatabase,
  buildStokaApplySql,
  buildStokaOperationLogScrubSql,
  buildStokaRetiredModelAuditScrubSql,
  buildStokaSummarySql,
  buildStokaTargetSnapshotSql,
  expensesTargetFingerprint,
  freezePlatformAccountForDeletion,
  inspectFapiaoRetirementState,
  parseArgs,
  pseudonymizedAuthUserId,
  purgeFormdeskSqlite,
  purgeExpensesSqlite as purgeExpensesSqliteWithDirfd,
  purgePlatformSqlite,
  purgeCalculatorSqlite,
  purgeLabelSqlite,
  purgeSealSqlite,
  readExpensesQuarantineJournal,
  runCli,
  runStokaPsql,
  stokaUserReferenceContract,
  writeAccountErasureCheckpoint,
} from './delete-auth-user.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'


import {
  targetAuthUserId,
  realGit,
  productionDeployArgs,
  purgeExpensesSqlite,
  withTempSqlite,
  scalar,
  stableMutationPath,
  regularFilesBelow,
  rewriteExpensesJournalPayload,
  runExpensesPurgeCrashChild,
  runAccountErasureCheckpointCrashChild,
  releaseCrashedFixtureLifecycleLock,
  initializeExpensesSchemaFromRuntime,
  currentStokaUserReferenceContractFromSchema,
  createExpensesCoreSchema,
  createPlatformErasureSchema,
  createFormdeskErasureSchema,
  createSealErasureSchema,
  createMinimalAccountErasureFixture,
  shellSingleQuote,
  deployTestEnv,
  writeCommittedDeployGitFixture,
  readDeleteAuthUserSources
} from './delete-auth-user.test-helpers.mjs'

test('delete-auth backup workflow rejects a symlink backup directory before writing artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-symlink-backup-dir-'))
  const actualDir = path.join(tmpdir, 'actual')
  const backupDir = path.join(tmpdir, 'backups')

  try {
    await mkdir(actualDir, { mode: 0o700 })
    await symlink(actualDir, backupDir)
    assert.throws(
      () => backupBeforeApply({
        backupDir,
        platformSqlite: path.join(tmpdir, 'platform.sqlite'),
        formdeskSqlite: path.join(tmpdir, 'formdesk.sqlite'),
        sealSqlite: path.join(tmpdir, 'seal.sqlite'),
        fapiaoruleSqlite: path.join(tmpdir, 'fapiaorule.sqlite'),
        expensesSqlite: path.join(tmpdir, 'expenses.sqlite'),
        stokaMode: 'none',
      }),
      /backup directory.*symbolic link|symbolic link.*backup directory/i,
    )
    assert.deepEqual(await readdir(actualDir), [])
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('account deletion orchestrator includes Expenses inspection and a verified backup before removing owned files', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-adapter-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    label: path.join(tmpdir, 'label.sqlite'),
    expensesStorage: path.join(tmpdir, 'expenses-uploads'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  const storedPath = path.join(paths.expensesStorage, 'batch-target', 'invoice.pdf')
  const itineraryPath = path.join(paths.expensesStorage, 'batch-target', 'itinerary.pdf')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expenses invoice')
    await writeFile(itineraryPath, 'taxi itinerary')
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const expenses = new DatabaseSync(paths.expenses)
    const label = new DatabaseSync(paths.label)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      label.exec('create table label_user_templates (owner_auth_user_id text primary key, template_json text not null, version integer not null, updated_at text not null)')
      label.prepare('insert into label_user_templates values (?, ?, 1, ?)').run(targetAuthUserId, '{"target":true}', 'now')
      label.prepare('insert into label_user_templates values (?, ?, 1, ?)').run('auth-user-keep', '{"keep":true}', 'now')

      platform.prepare(`insert into shared_accounts (
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
      createExpensesCoreSchema(expenses)
      expenses.prepare(`insert into expenses_audit_logs (
        id, actor_auth_user_id, actor_display_name, category_name, summary
      ) values ('audit-target', ?, 'Target', ?, ?)`).run(targetAuthUserId, targetAuthUserId, `映射 ${targetAuthUserId}`)
      expenses.prepare(`insert into expenses_rule_backups (
        id, actor_auth_user_id, actor_display_name
      ) values ('rule-target', ?, 'Target')`).run(targetAuthUserId)
      expenses.prepare("insert into expenses_settings (key, updated_by_auth_user_id) values ('pdf-settings', ?)").run(targetAuthUserId)
      expenses.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      expenses.prepare("insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)").run(storedPath)
      expenses.prepare(`insert into expenses_batch_attachments (
        id, batch_id, kind, original_filename, stored_path, stored_size_bytes, media_type, content_sha256, status
      ) values ('attachment-target', 'batch-target', 'taxi-itinerary', 'itinerary.pdf', ?, 14, 'application/pdf', 'hash-itinerary', 'active')`).run(itineraryPath)
      expenses.prepare("insert into expenses_exceptions (id, batch_id, resolved_by) values ('exception-target', 'batch-target', ?)").run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_identity_links (
        connection_id, auth_user_id, feishu_user_id, encrypted_native_account_value,
        native_account_source_instance_code
      ) values ('primary', ?, 'feishu-target', 'cipher-native', 'instance-target')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_connection_drafts (
        auth_user_id, encrypted_app_secret
      ) values (?, 'ciphertext')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_connection_drafts_v2 (
        connection_id, auth_user_id, encrypted_app_secret
      ) values ('primary', ?, 'ciphertext-v2')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_user_defaults (
        auth_user_id, connection_id
      ) values (?, 'primary')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_receipt_accounts (
        auth_user_id, encrypted_value
      ) values (?, 'receipt-ciphertext')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_submissions (
        id, batch_id, owner_auth_user_id, uuid, connection_id, instance_code
      ) values ('submission-target', 'batch-target', ?, 'uuid-target', 'primary', 'instance-target')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_events (
        id, instance_code, applicant_feishu_user_id
      ) values ('event-target', 'instance-target', 'feishu-target')`).run()
      expenses.prepare(`insert into expenses_feishu_events (
        id, instance_code, applicant_feishu_user_id
      ) values ('event-keep', 'instance-keep', 'feishu-keep')`).run()
      expenses.prepare(`insert into expenses_feishu_events_v2 (
        id, connection_id, instance_code, applicant_feishu_user_id
      ) values ('event-v2-target', 'primary', 'instance-target', 'feishu-target')`).run()
      expenses.prepare(`insert into expenses_feishu_events_v2 (
        id, connection_id, instance_code, applicant_feishu_user_id
      ) values ('event-v2-keep-other-connection', 'other', 'instance-target', 'feishu-target')`).run()
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      expenses.close()
      label.close()
    }

    const options = {
      mode: 'dry-run', authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform, formdeskSqlite: paths.formdesk, sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule, fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses, expensesStorageDir: paths.expensesStorage,
      labelSqlite: paths.label, labelRequired: true,
      backupDir: paths.backupDir, stokaMode: 'none',
    }
    assert.throws(
      () => runCli({ ...options, mode: 'apply', labelSqlite: path.join(tmpdir, 'missing-label.sqlite') }),
      /label capability database is missing/,
    )
    const platformBefore = new DatabaseSync(paths.platform, { readOnly: true })
    try {
      assert.equal(platformBefore.prepare('select status from shared_accounts where id = ?').get(targetAuthUserId).status, 'active')
    } finally {
      platformBefore.close()
    }
    const dryRun = runCli(options)
    assert.deepEqual(dryRun.label, { skipped: false, templates: 1 })
    assert.deepEqual(dryRun.expenses, {
      auditLogs: 1, ruleBackups: 1, settings: 1, batches: 1, batchItems: 1, batchAttachments: 1,
      batchFiles: 2, removableBatchFiles: 2, skippedBatchFiles: 0, unsafeBatchFiles: 0,
      exceptions: 1, feishuIdentityLinks: 1, feishuConnectionDrafts: 1, feishuSubmissions: 1,
      feishuConnectionDraftsV2: 1, feishuUserDefaults: 1,
      feishuReceiptAccounts: 1, feishuEvents: 1, feishuEventsV2: 1, pendingQuarantines: 0,
    })
    assert.equal(await readFile(storedPath, 'utf8'), 'expenses invoice')
    assert.equal(await readFile(itineraryPath, 'utf8'), 'taxi itinerary')

    const interruptedMetadataBackup = path.join(tmpdir, 'interrupted-expenses.sqlite')
    const interruptedFileBackup = path.join(tmpdir, 'interrupted-expenses-files.sqlite')
    backupSqliteDatabase(paths.expenses, interruptedMetadataBackup)
    backupExpensesBatchFiles({
      sqlitePath: paths.expenses,
      storageDir: paths.expensesStorage,
      authUserId: targetAuthUserId,
      backupPath: interruptedFileBackup,
    })
    const interrupted = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'files-quarantined',
      fileBackupPath: interruptedFileBackup,
      metadataBackupPath: interruptedMetadataBackup,
      sqlitePath: paths.expenses,
      storageDir: paths.expensesStorage,
    })
    assert.equal(interrupted.signal, 'SIGKILL')
    await assert.rejects(stat(storedPath), /ENOENT/)

    assert.throws(() => runCli({
      ...options,
      mode: 'apply',
      afterAccountErasurePhase: ({ phase }) => {
        if (phase === 'label') throw new Error('synthetic Label checkpoint interruption')
      },
    }), /synthetic Label checkpoint interruption/)
    assert.throws(() => runCli({
      ...options,
      mode: 'apply',
      beforeAccountErasurePhase: ({ phase }) => {
        if (phase === 'fapiaorule') throw new Error('synthetic post-Label checkpoint interruption')
      },
    }), /synthetic post-Label checkpoint interruption/)
    const labelDrift = new DatabaseSync(paths.label)
    labelDrift.prepare('insert into label_user_templates values (?, ?, 1, ?)')
      .run(targetAuthUserId, '{"new":true}', 'later')
    labelDrift.close()
    assert.throws(() => runCli({ ...options, mode: 'apply' }), /residual target templates/)
    const frozenPlatform = new DatabaseSync(paths.platform, { readOnly: true })
    try {
      assert.ok(frozenPlatform.prepare('select id from shared_accounts where id = ?').get(targetAuthUserId))
    } finally {
      frozenPlatform.close()
    }
    const labelRepair = new DatabaseSync(paths.label)
    labelRepair.prepare('delete from label_user_templates where owner_auth_user_id = ?').run(targetAuthUserId)
    labelRepair.close()
    const applied = runCli({ ...options, mode: 'apply' })
    assert.equal(applied.expenses.batches, 1)
    assert.deepEqual(applied.expenses.warnings, [])
    assert.equal(applied.backups.artifacts.expenses.databaseIdentity, 'expenses')
    assert.equal(applied.backups.artifacts.expenses.schemaIdentity, 'expenses_audit_logs')
    assert.equal(applied.backups.artifacts.label.schemaIdentity, 'label_user_templates')
    assert.deepEqual(applied.label, { skipped: false, templates: 1 })
    assert.equal(applied.backups.artifacts.expensesFiles.databaseIdentity, 'expenses-files')
    assert.equal(applied.backups.artifacts.expensesFiles.schemaIdentity, 'expenses_deleted_batch_files')
    assert.equal(await readFile(applied.backups.manifestPath, 'utf8').then((manifest) => manifest.includes('expenses-files')), true)
    await assert.rejects(readFile(storedPath), /ENOENT/)
    await assert.rejects(readFile(itineraryPath), /ENOENT/)
    const labelAfter = new DatabaseSync(paths.label, { readOnly: true })
    try {
      assert.deepEqual(labelAfter.prepare('select owner_auth_user_id from label_user_templates').all().map((row) => row.owner_auth_user_id), ['auth-user-keep'])
    } finally {
      labelAfter.close()
    }

    const live = new DatabaseSync(paths.expenses, { readOnly: true })
    try {
      const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)
      assert.equal(scalar(live, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_batch_items'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_batch_attachments'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_exceptions'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_identity_links'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_connection_drafts'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_connection_drafts_v2'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_user_defaults'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_receipt_accounts'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_submissions'), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-target'"), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-keep'"), 1)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events_v2 where id = 'event-v2-target'"), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events_v2 where id = 'event-v2-keep-other-connection'"), 1)
      assert.equal(scalar(live, 'select count(*) as value from expenses_audit_logs where actor_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(live, 'select count(*) as value from expenses_audit_logs where summary like ?', [`%${targetAuthUserId}%`]), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_rule_backups where actor_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(live, 'select count(*) as value from expenses_settings where updated_by_auth_user_id = ?', [pseudonym]), 1)
    } finally {
      live.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('handles Seal local references by backing up, deleting profile access, and pseudonymizing retained records', async () => {
  await withTempSqlite('seal.sqlite', (db) => {
    createSealErasureSchema(db)
    db.prepare(
      `insert into seal_profiles(auth_user_id, username, display_name, status, created_at, updated_at)
       values (?, 'target', 'Target', 'active', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_profiles(auth_user_id, username, display_name, status, created_at, updated_at)
       values ('auth-user-keep', 'keep', 'Keep', 'active', 'now', 'now')`,
    ).run()
    db.prepare(
      `insert into seal_permission_overrides(auth_user_id, permission_key)
       values (?, 'case.delete')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_cases(
        id, title, seal_reason, status, operator_auth_user_id, operator_username,
        operator_display_name, created_at, updated_at
      ) values ('case-target', '合同', '审批', 'archived', ?, 'target', 'Target', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_cases_fts(
        case_id, title, seal_reason, operator, source_file_name, asset_names, content
      ) values ('case-target', '合同', '审批', 'target Target', '', '', '')`,
    ).run()
    db.prepare(
      `insert into seal_case_grants(id, case_id, grantee_auth_user_id, created_at)
       values ('grant-target', 'case-target', ?, 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_asset_versions(
        id, asset_id, kind, name, owner_auth_user_id, image_path, image_hash,
        width_px, height_px, created_at
      ) values ('asset-target-v1', 'asset-target', 'signature', 'Target Sign', ?, 'assets/sign.png', 'hash', 20, 20, 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_audit_logs(
        id, case_id, actor_auth_user_id, actor_username, actor_display_name,
        action, detail_json, created_at
      ) values ('audit-target', 'case-target', ?, 'target', 'Target', 'case_created', ?, 'now')`,
    ).run(targetAuthUserId, JSON.stringify({ authUserId: targetAuthUserId }))
    db.prepare(
      `insert into seal_feishu_connections(
        id, app_secret_ciphertext, verification_token_ciphertext, updated_by_auth_user_id
      ) values ('connection-target', 'shared-secret-cipher', 'shared-token-cipher', ?)`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_feishu_connection_mappings(connection_id, updated_by_auth_user_id)
       values ('connection-target', ?)`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_feishu_connection_drafts(
        auth_user_id, app_secret_ciphertext, verification_token_ciphertext
      ) values (?, 'draft-secret-cipher', 'draft-token-cipher')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_feishu_identity_links(
        id, connection_id, feishu_user_id, feishu_user_name, auth_user_id
      ) values ('identity-target', 'connection-target', 'feishu-target', 'Target Feishu', ?)`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_feishu_approval_batches(
        id, connection_id, instance_code, applicant_feishu_user_id, operator_auth_user_id
      ) values (
        'approval-target', 'connection-target', 'instance-target', 'feishu-target', 'auth-user-keep'
      )`,
    ).run()
    db.prepare(
      `insert into seal_feishu_events(
        id, connection_id, instance_code, applicant_feishu_user_id
      ) values
        ('event-target', 'connection-target', 'instance-target', 'feishu-target'),
        ('event-keep', 'connection-target', 'instance-keep', 'feishu-keep')`,
    ).run()
  }, async (sqlitePath) => {
    const dryRun = purgeSealSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: false })

    assert.equal(dryRun.profiles, 1)
    assert.equal(dryRun.cases, 1)
    assert.equal(dryRun.caseGrants, 1)
    assert.equal(dryRun.assetVersions, 1)
    assert.equal(dryRun.auditLogs, 1)
    assert.equal(dryRun.permissionOverrides, 1)
    assert.equal(dryRun.caseFtsRows, 1)
    assert.equal(dryRun.feishuIdentityLinks, 1)
    assert.equal(dryRun.feishuConnectionDrafts, 1)
    assert.equal(dryRun.feishuConnectionsUpdatedBy, 1)
    assert.equal(dryRun.feishuMappingsUpdatedBy, 1)
    assert.equal(dryRun.feishuApprovalBatches, 1)
    assert.equal(dryRun.feishuEvents, 1)

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'seal-initial.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const summary = purgeSealSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.deepEqual(summary, dryRun)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_profiles where auth_user_id = ?', ['auth-user-keep']), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_cases where operator_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_asset_versions where owner_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_case_grants where grantee_auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where actor_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where detail_json like ?', [`%${pseudonym}%`]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where detail_json like ?', [`%${targetAuthUserId}%`]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_permission_overrides where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_feishu_identity_links where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_feishu_connection_drafts where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, "select count(*) as value from seal_feishu_approval_batches where id = 'approval-target'"), 0)
      assert.equal(scalar(db, "select count(*) as value from seal_feishu_events where id = 'event-target'"), 0)
      assert.equal(scalar(db, "select count(*) as value from seal_feishu_events where id = 'event-keep'"), 1)
      assert.deepEqual(
        { ...db.prepare(
          `select app_secret_ciphertext, verification_token_ciphertext, updated_by_auth_user_id
           from seal_feishu_connections where id = 'connection-target'`,
        ).get() },
        {
          app_secret_ciphertext: 'shared-secret-cipher',
          verification_token_ciphertext: 'shared-token-cipher',
          updated_by_auth_user_id: pseudonym,
        },
      )
      assert.equal(
        db.prepare(
          `select updated_by_auth_user_id from seal_feishu_connection_mappings
           where connection_id = 'connection-target'`,
        ).get().updated_by_auth_user_id,
        pseudonym,
      )
      assert.equal(
        db.prepare("select operator from seal_cases_fts where case_id = 'case-target'").get().operator,
        '已删除账号',
      )
      assert.deepEqual(
        { ...db.prepare(
          `select actor_username, actor_display_name from seal_audit_logs
           where id = 'audit-target'`,
        ).get() },
        { actor_username: '', actor_display_name: '已删除账号' },
      )
    } finally {
      db.close()
    }
  })
})

test('every non-Expenses SQLite adapter refuses target rows added after the initial metadata backup', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-backup-drift-'))
  const paths = Object.fromEntries(['platform', 'formdesk', 'seal'].map((key) => [
    key,
    path.join(tmpdir, `${key}.sqlite`),
  ]))

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)

    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)

      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status
      ) values (?, 'target', 'Target', 'hash', 'active')`).run(targetAuthUserId)
      formdesk.prepare(`insert into users(
        id, username, name, auth_user_id, password_hash
      ) values ('form-target', 'target', 'Target', ?, 'hash')`).run(targetAuthUserId)
      seal.prepare(
        `insert into seal_profiles(auth_user_id, username, display_name)
         values (?, 'target', 'Target')`,
      ).run(targetAuthUserId)

    } finally {
      platform.close()
      formdesk.close()
      seal.close()

    }

    const backups = Object.fromEntries(Object.entries(paths).map(([key, sqlitePath]) => {
      const backupPath = path.join(tmpdir, `${key}-initial.sqlite`)
      backupSqliteDatabase(sqlitePath, backupPath)
      return [key, backupPath]
    }))

    const platformLive = new DatabaseSync(paths.platform)
    const formdeskLive = new DatabaseSync(paths.formdesk)
    const sealLive = new DatabaseSync(paths.seal)

    try {
      platformLive.prepare(`insert into shared_sessions(
        id, account_id, token_hash
      ) values ('late-session', ?, 'late-token')`).run(targetAuthUserId)
      formdeskLive.prepare(
        `insert into user_permission_overrides(user_id, permission_key)
         values ('form-target', 'late.permission')`,
      ).run()
      sealLive.prepare(
        `insert into seal_permission_overrides(auth_user_id, permission_key)
         values (?, 'late.permission')`,
      ).run(targetAuthUserId)

    } finally {
      platformLive.close()
      formdeskLive.close()
      sealLive.close()

    }

    const attempts = [
      () => purgePlatformSqlite({
        sqlitePath: paths.platform, authUserId: targetAuthUserId, apply: true,
        metadataBackupPath: backups.platform,
      }),
      () => purgeFormdeskSqlite({
        sqlitePath: paths.formdesk, authUserId: targetAuthUserId, apply: true,
        metadataBackupPath: backups.formdesk,
      }),
      () => purgeSealSqlite({
        sqlitePath: paths.seal, authUserId: targetAuthUserId, apply: true,
        metadataBackupPath: backups.seal,
      }),

    ]
    for (const attempt of attempts) {
      assert.throws(attempt, /target changed after the initial backup set/i)
    }

    const platformAfter = new DatabaseSync(paths.platform, { readOnly: true })
    const formdeskAfter = new DatabaseSync(paths.formdesk, { readOnly: true })
    const sealAfter = new DatabaseSync(paths.seal, { readOnly: true })

    try {
      assert.equal(scalar(platformAfter, 'select count(*) as value from shared_accounts where id = ?', [targetAuthUserId]), 1)
      assert.equal(scalar(formdeskAfter, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 1)
      assert.equal(scalar(sealAfter, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 1)

    } finally {
      platformAfter.close()
      formdeskAfter.close()
      sealAfter.close()

    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cross-App erasure resumes from one durable backup set and never deletes post-backup target drift', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-resume-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    backupDir: path.join(tmpdir, 'backups'),
  }

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createExpensesCoreSchema(expenses)
      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
      formdesk.prepare(`insert into users(
        id, username, name, auth_user_id, password_hash
      ) values ('form-target', 'target', 'Target', ?, 'hash')`).run(targetAuthUserId)
      seal.prepare(
        `insert into seal_profiles(auth_user_id, username, display_name)
         values (?, 'target', 'Target')`,
      ).run(targetAuthUserId)
      seal.prepare(
        `insert into seal_permission_overrides(auth_user_id, permission_key)
         values (?, 'case.delete')`,
      ).run(targetAuthUserId)

    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      expenses.close()
    }

    const options = {
      mode: 'apply',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
      backupDir: paths.backupDir,
      stokaMode: 'none',
    }
    assert.throws(
      () => runCli({
        ...options,
        afterAccountErasurePhase: ({ phase }) => {
          if (phase === 'seal') throw new Error('simulated crash after Seal commit')
        },
      }),
      /simulated crash after Seal commit/,
    )

    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const manifestPath = path.join(paths.backupDir, 'backup-manifest.json')
    const manifestBefore = await readFile(manifestPath)
    const manifest = JSON.parse(manifestBefore.toString('utf8'))
    const artifactNames = Object.values(manifest.artifacts).map((entry) => entry.filename).sort()
    let checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.deepEqual(
      { expenses: checkpoint.phases.expenses, fapiaorule: checkpoint.phases.fapiaorule, seal: checkpoint.phases.seal },
      { expenses: true, fapiaorule: true, seal: false },
    )

    const formdeskDrift = new DatabaseSync(paths.formdesk)
    try {
      formdeskDrift.prepare(
        `insert into user_permission_overrides(user_id, permission_key)
         values ('form-target', 'late.permission')`,
      ).run()
    } finally {
      formdeskDrift.close()
    }
    assert.throws(
      () => runCli(options),
      /FormDesk target changed after the initial backup set/,
    )
    checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(checkpoint.phases.seal, true)
    assert.equal(checkpoint.phases.formdesk, false)
    const formdeskAfterRefusal = new DatabaseSync(paths.formdesk, { readOnly: true })
    try {
      assert.equal(
        scalar(formdeskAfterRefusal, "select count(*) as value from user_permission_overrides where permission_key = 'late.permission'"),
        1,
      )
      assert.equal(scalar(formdeskAfterRefusal, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 1)
    } finally {
      formdeskAfterRefusal.close()
    }

    const removeOnlyTestDrift = new DatabaseSync(paths.formdesk)
    try {
      removeOnlyTestDrift.prepare(
        "delete from user_permission_overrides where user_id = 'form-target' and permission_key = 'late.permission'",
      ).run()
    } finally {
      removeOnlyTestDrift.close()
    }
    const completed = runCli(options)
    assert.equal(completed.platform.sharedAccounts, 1)
    assert.equal(completed.formdesk.users, 1)
    assert.equal(completed.seal.profiles, 1)
    assert.deepEqual(completed.fapiaorule, { retired: true, skipped: true })
    assert.equal(completed.stoka, null)
    assert.deepEqual(await readFile(manifestPath), manifestBefore)
    const finalEntries = (await readdir(paths.backupDir)).sort()
    assert.deepEqual(
      finalEntries,
      [
        ...artifactNames,
        '.trada-account-erasure-terminal',
        'backup-manifest.json',
        'delete-auth-user-checkpoint.json',
      ].sort(),
    )
    for (const terminalName of await readdir(path.join(
      paths.backupDir,
      '.trada-account-erasure-terminal',
    ))) {
      assert.equal(
        await readFile(path.join(
          paths.backupDir,
          '.trada-account-erasure-terminal',
          terminalName,
        ), 'utf8'),
        'TRADA_ERASED_ENTRY_V1\n',
      )
    }
    checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(Object.values(checkpoint.phases).every(Boolean), true)

    const platformAfter = new DatabaseSync(paths.platform, { readOnly: true })
    const formdeskAfter = new DatabaseSync(paths.formdesk, { readOnly: true })
    const sealAfter = new DatabaseSync(paths.seal, { readOnly: true })

    const expensesAfter = new DatabaseSync(paths.expenses, { readOnly: true })
    try {
      assert.equal(scalar(platformAfter, 'select count(*) as value from shared_accounts where id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(platformAfter, 'select count(*) as value from shared_sessions where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(platformAfter, 'select count(*) as value from module_grants where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(formdeskAfter, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(formdeskAfter, 'select count(*) as value from user_permission_overrides where user_id = ?', ['form-target']), 0)
      assert.equal(scalar(sealAfter, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(sealAfter, 'select count(*) as value from seal_permission_overrides where auth_user_id = ?', [targetAuthUserId]), 0)

      assert.equal(scalar(expensesAfter, 'select count(*) as value from expenses_batches where owner_auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(expensesAfter, 'select count(*) as value from expenses_feishu_identity_links where auth_user_id = ?', [targetAuthUserId]), 0)
    } finally {
      platformAfter.close()
      formdeskAfter.close()
      sealAfter.close()

      expensesAfter.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

