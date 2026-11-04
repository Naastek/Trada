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

test('account erasure fails before any mutation when independent identity coverage is absent', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-erasure-identity-fence-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const platformSqlite = path.join(root, 'passauth.sqlite')
  const options = { mode: 'apply', platformSqlite }
  assert.doesNotThrow(() => assertAccountErasureIdentityCoverage(options))
  const sidecar = path.join(root, 'feishu-identity.sqlite')
  await writeFile(sidecar, 'synthetic existing store')
  assert.throws(() => runCli(options), /independent Feishu identity store/i)
  assert.equal(await readFile(sidecar, 'utf8'), 'synthetic existing store')
  await rm(sidecar)
  await symlink(path.join(root, 'missing.sqlite'), sidecar)
  assert.throws(() => assertAccountErasureIdentityCoverage(options), /erasure is blocked/i)
  await rm(sidecar)
  await writeFile(path.join(root, '.feishu-identity-initialized.json'), '{}')
  assert.throws(() => runCli({ ...options, mode: 'dry-run' }), /erasure is blocked/i)
  await assert.rejects(stat(path.join(root, 'backups')), /ENOENT/)
  await assert.rejects(stat(platformSqlite), /ENOENT/)
})

test('account erasure cannot freeze or erase an account while bootstrap owns the lifecycle lock', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-erasure-lifecycle-fence-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const platformSqlite = path.join(root, 'passauth.sqlite')
  const db = new DatabaseSync(platformSqlite)
  try {
    db.exec(`
      create table shared_accounts (id text primary key, status text not null, updated_at text not null);
      create table shared_sessions (id text primary key, account_id text not null, revoked_at text);
    `)
    db.prepare("insert into shared_accounts values (?, 'active', 'before')").run(targetAuthUserId)
    db.prepare("insert into shared_sessions values ('session-target', ?, null)").run(targetAuthUserId)
  } finally { db.close() }

  const bootstrapLock = acquireFeishuIdentityLifecycleLock(platformSqlite)
  try {
    assert.throws(() => runCli({
      mode: 'apply', platformSqlite, authUserId: targetAuthUserId,
      backupDir: path.join(root, 'backups'),
    }), /lifecycle lock already exists/i)
    const after = new DatabaseSync(platformSqlite, { readOnly: true })
    try {
      assert.equal(after.prepare('select status from shared_accounts where id = ?').get(targetAuthUserId).status, 'active')
      assert.equal(after.prepare('select revoked_at from shared_sessions where account_id = ?').get(targetAuthUserId).revoked_at, null)
    } finally { after.close() }
    await assert.rejects(stat(path.join(root, 'backups')), /ENOENT/)
  } finally { bootstrapLock.release() }
})

test('purges PassAuth account records while retaining pseudonymized audit rows', async () => {
  await withTempSqlite('platform.sqlite', (db) => {
    createPlatformErasureSchema(db)
    db.prepare(
      `insert into shared_accounts (
        id, username, display_name, password_hash, status, is_platform_admin,
        must_change_password, created_at, updated_at
      ) values (?, ?, ?, ?, 'active', 0, 0, '2026-06-11T00:00:00.000Z', '2026-06-11T00:00:00.000Z')`,
    ).run(targetAuthUserId, 'target', 'Target', 'hash')
    db.prepare(
      `insert into shared_accounts (
        id, username, display_name, password_hash, status, is_platform_admin,
        must_change_password, created_at, updated_at
      ) values (?, ?, ?, ?, 'active', 0, 0, '2026-06-11T00:00:00.000Z', '2026-06-11T00:00:00.000Z')`,
    ).run('auth-user-keep', 'keep', 'Keep', 'hash')
    db.prepare(
      `insert into shared_sessions (
        id, account_id, token_hash, created_at, last_activity_at, expires_at
      ) values ('session-target', ?, 'token-target', 'now', 'now', 'later')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into module_grants (account_id, module_key, enabled, created_at, updated_at)
       values (?, 'formdesk', 1, 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into permission_debug_sessions (
        id, actor_account_id, target_account_id, module_key, token_hash, created_at, expires_at
      ) values ('debug-target', 'auth-user-keep', ?, 'formdesk', 'debug-token', 'now', 'later')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-target', 'auth-user-keep', ?, 'status_update', '{}', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-detail', 'auth-user-keep', null, 'login_success', ?, 'now')`,
    ).run(JSON.stringify({ authUserId: targetAuthUserId }))
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-keep', 'auth-user-keep', null, 'login_success', '{}', 'now')`,
    ).run()
  }, async (sqlitePath) => {
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'platform-initial.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const summary = purgePlatformSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.equal(summary.sharedAccounts, 1)
    assert.equal(summary.platformAuditLogs, 2)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts where id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from shared_sessions where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from module_grants where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from permission_debug_sessions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from platform_audit_logs'), 3)
      assert.equal(scalar(db, 'select count(*) as value from platform_audit_logs where target_account_id = ?', [pseudonym]), 1)
      assert.equal(
        scalar(db, 'select count(*) as value from platform_audit_logs where detail_json like ?', [`%${pseudonym}%`]),
        1,
      )
      assert.equal(
        scalar(db, 'select count(*) as value from platform_audit_logs where detail_json like ?', [`%${targetAuthUserId}%`]),
        0,
      )
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts where id = ?', ['auth-user-keep']), 1)
    } finally {
      db.close()
    }
  })
})

test('freezes the PassAuth account and revokes sessions before deletion backups', async () => {
  await withTempSqlite('platform.sqlite', (db) => {
    db.exec(`
      create table shared_accounts (
        id text primary key,
        status text not null,
        updated_at text not null
      );
      create table shared_sessions (
        id text primary key,
        account_id text not null,
        revoked_at text
      );
    `)
    db.prepare(
      "insert into shared_accounts values (?, 'active', '2026-07-14T00:00:00.000Z')",
    ).run(targetAuthUserId)
    db.prepare("insert into shared_sessions values ('session-target', ?, null)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    assert.deepEqual(
      freezePlatformAccountForDeletion({ sqlitePath, authUserId: targetAuthUserId }),
      { sharedAccounts: 1, previousStatus: 'active', revokedSessions: 1 },
    )

    const backupPath = path.join(path.dirname(sqlitePath), 'platform-backup.sqlite')
    backupSqliteDatabase(sqlitePath, backupPath)
    const backup = new DatabaseSync(backupPath, { readOnly: true })
    try {
      assert.equal(
        backup.prepare('select status from shared_accounts where id = ?').get(targetAuthUserId).status,
        'disabled',
      )
      assert.notEqual(
        backup.prepare('select revoked_at from shared_sessions where account_id = ?').get(targetAuthUserId).revoked_at,
        null,
      )
    } finally {
      backup.close()
    }
  })
})

test('purges FormDesk local profile records while preserving business customers and audit trail', async () => {
  await withTempSqlite('formdesk.sqlite', (db) => {
    createFormdeskErasureSchema(db)
    db.prepare(
      `insert into users (
        id, username, role, name, auth_user_id, password_hash, created_at, updated_at
      ) values ('form-user-target', 'target', 'user', 'Target', ?, 'hash', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into users (
        id, username, role, name, auth_user_id, password_hash, created_at, updated_at
      ) values ('form-user-keep', 'keep', 'user', 'Keep', 'auth-user-keep', 'hash', 'now', 'now')`,
    ).run()
    db.prepare("insert into customers (id, name, created_by_user_id) values ('customer-1', 'Customer', 'form-user-target')").run()
    db.prepare("insert into user_customer_permissions (user_id, customer_id) values ('form-user-target', 'customer-1')").run()
    db.prepare(
      "insert into user_permission_overrides (user_id, permission_key) values ('form-user-target', 'document.write')",
    ).run()
    db.prepare(
      `insert into master_data_visibility_configurations(resource_type, record_id, user_ids)
       values ('products', 'product-mixed', ?), ('products', 'product-target-only', ?)`,
    ).run(
      JSON.stringify(['form-user-target', 'form-user-keep']),
      JSON.stringify(['form-user-target']),
    )
    db.prepare(
      `insert into master_data_visibility_audit_logs(
        id, actor_auth_user_id, actor_username, actor_display_name,
        resource_type, record_id, old_user_ids, new_user_ids
      ) values ('visibility-audit', ?, 'target', 'Target', 'products', 'product-mixed', ?, ?)`,
    ).run(
      targetAuthUserId,
      JSON.stringify(['form-user-target']),
      JSON.stringify(['form-user-target', 'form-user-keep']),
    )
    db.prepare(
      `insert into user_sessions (id, user_id, session_token_hash, created_at, expires_at)
       values ('session-1', 'form-user-target', 'token', 'now', 'later')`,
    ).run()
    db.prepare(
      `insert into customer_permission_audit_logs (
        id, actor_auth_user_id, actor_username, actor_display_name,
        target_auth_user_id, target_user_id,
        old_customer_ids, new_customer_ids, created_at
      ) values ('audit-1', ?, 'target', 'Target', ?, 'form-user-target', '[]', '["customer-1"]', 'now')`,
    ).run(targetAuthUserId, targetAuthUserId)
    db.prepare(
      `insert into formdesk_permission_audit_logs (
        id, actor_auth_user_id, actor_username, actor_display_name,
        target_auth_user_id, target_user_id
      ) values ('permission-audit-1', ?, 'target', 'Target', ?, 'form-user-target')`,
    ).run(targetAuthUserId, targetAuthUserId)
    db.prepare(
      `insert into signing_presets (id, kind, name, image_data, user_id, created_at, updated_at)
       values ('signature-1', 'signature', 'Target Sign', 'data', 'form-user-target', 'now', 'now')`,
    ).run()
  }, async (sqlitePath) => {
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'formdesk-initial.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const summary = purgeFormdeskSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.equal(summary.users, 1)
    assert.equal(summary.customerPermissionAuditLogs, 1)
    assert.equal(summary.formdeskPermissionAuditLogs, 1)
    assert.equal(summary.userPermissionOverrides, 1)
    assert.equal(summary.masterDataVisibilityConfigurations, 2)
    assert.equal(summary.masterDataVisibilityAuditLogs, 1)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_sessions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_customer_permissions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_permission_overrides'), 0)
      assert.equal(scalar(db, 'select count(*) as value from customer_permission_audit_logs'), 1)
      assert.equal(
        scalar(db, 'select count(*) as value from customer_permission_audit_logs where actor_auth_user_id = ?', [pseudonym]),
        1,
      )
      assert.equal(
        scalar(db, 'select count(*) as value from customer_permission_audit_logs where target_auth_user_id = ?', [pseudonym]),
        1,
      )
      assert.equal(scalar(db, 'select count(*) as value from signing_presets'), 0)
      assert.equal(scalar(db, "select count(*) as value from customers where id = 'customer-1' and created_by_user_id = ''"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id = 'form-user-keep'"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id like 'deleted-user-%'"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id like 'deleted-user-%' and role = 'deleted'"), 1)
      const deletedUserId = db.prepare("select id from users where id like 'deleted-user-%'").get().id
      assert.equal(
        db.prepare(
          `select user_ids from master_data_visibility_configurations
           where resource_type = 'products' and record_id = 'product-mixed'`,
        ).get().user_ids,
        JSON.stringify(['form-user-keep']),
      )
      assert.equal(
        db.prepare(
          `select user_ids from master_data_visibility_configurations
           where resource_type = 'products' and record_id = 'product-target-only'`,
        ).get().user_ids,
        '[]',
      )
      assert.deepEqual(
        { ...db.prepare(
          `select actor_auth_user_id, actor_username, actor_display_name,
                  old_user_ids, new_user_ids
           from master_data_visibility_audit_logs where id = 'visibility-audit'`,
        ).get() },
        {
          actor_auth_user_id: pseudonym,
          actor_username: '',
          actor_display_name: '已删除账号',
          old_user_ids: JSON.stringify([deletedUserId]),
          new_user_ids: JSON.stringify([deletedUserId, 'form-user-keep']),
        },
      )
      for (const table of ['customer_permission_audit_logs', 'formdesk_permission_audit_logs']) {
        const audit = db.prepare(
          `select actor_auth_user_id, actor_username, actor_display_name,
                  target_auth_user_id, target_user_id from ${table}`,
        ).get()
        assert.deepEqual({ ...audit }, {
          actor_auth_user_id: pseudonym,
          actor_username: '',
          actor_display_name: '已删除账号',
          target_auth_user_id: pseudonym,
          target_user_id: deletedUserId,
        })
      }
    } finally {
      db.close()
    }
  })
})

test('accepts a dedicated Fapiao SQLite path for account-deletion dry runs', () => {
  const options = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--label-sqlite', '/private/label.sqlite',
    '--folio-sqlite', '/private/folio.sqlite',
    '--buttercheck-sqlite', '/private/buttercheck.sqlite',
    '--fapiaorule-sqlite', '/private/fapiaorule.sqlite',
    '--skip-stoka',
  ])
  assert.equal(options.folioSqlite, '/private/folio.sqlite')
  assert.equal(options.buttercheckSqlite, '/private/buttercheck.sqlite')
  assert.throws(() => parseArgs(['dry-run', '--auth-user-id', targetAuthUserId, '--label-sqlite', '/private/label.sqlite', '--skip-stoka']), /folio requires an explicit absolute/)
  assert.throws(() => parseArgs(['dry-run', '--auth-user-id', targetAuthUserId, '--label-sqlite', '/private/label.sqlite', '--folio-sqlite', '/private/folio.sqlite', '--skip-stoka']), /buttercheck requires an explicit absolute/)
  assert.equal(options.fapiaoruleSqlite, '/private/fapiaorule.sqlite')
  assert.equal(options.fapiaoruleStorageDir, '/private/uploads')
  assert.equal(options.stokaMode, 'none')

  const customStorage = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--label-sqlite', '/private/label.sqlite',
    '--folio-sqlite', '/private/folio.sqlite',
    '--buttercheck-sqlite', '/private/buttercheck.sqlite',
    '--fapiaorule-sqlite', '/private/fapiaorule.sqlite',
    '--fapiaorule-storage-dir', '/mnt/fapiaorule-files',
    '--skip-stoka',
  ])
  assert.equal(customStorage.fapiaoruleStorageDir, '/mnt/fapiaorule-files')

  const expenses = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--label-sqlite', '/private/label.sqlite',
    '--folio-sqlite', '/private/folio.sqlite',
    '--buttercheck-sqlite', '/private/buttercheck.sqlite',
    '--expenses-sqlite', '/private/expenses.sqlite',
    '--skip-stoka',
  ])
  assert.equal(expenses.expensesSqlite, '/private/expenses.sqlite')
  assert.equal(expenses.expensesStorageDir, '/private/uploads')

  const calculator = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--label-sqlite', '/private/label.sqlite',
    '--folio-sqlite', '/private/folio.sqlite',
    '--buttercheck-sqlite', '/private/buttercheck.sqlite',
    '--calculator-sqlite', '/private/calculator.sqlite',
    '--skip-stoka',
  ])
  assert.equal(calculator.calculatorSqlite, '/private/calculator.sqlite')
  assert.throws(() => parseArgs([
    'apply', '--auth-user-id', targetAuthUserId, '--confirmation', '完全删除', '--folio-sqlite', '/private/folio.sqlite', '--buttercheck-sqlite', '/private/buttercheck.sqlite', '--skip-stoka',
  ]), /Label account erasure requires an absolute/)
})

test('Calculator account erasure deletes only the target owner after a verified backup', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-calculator-'))
  const sqlitePath = path.join(tmpdir, 'calculator.sqlite')
  const backupPath = path.join(tmpdir, 'calculator-backup.sqlite')
  const db = new DatabaseSync(sqlitePath)
  try {
    db.exec(`create table calculator_saved_calculations (
      id text primary key, owner_auth_user_id text not null, name text not null,
      input_json text not null, result_json text not null, created_at text not null, updated_at text not null
    )`)
    const insert = db.prepare('insert into calculator_saved_calculations values (?, ?, ?, ?, ?, ?, ?)')
    insert.run('target', targetAuthUserId, 'Target', '{}', '{}', 'now', 'now')
    insert.run('keep', 'auth-user-keep', 'Keep', '{}', '{}', 'now', 'now')
    db.close()

    backupSqliteDatabase(sqlitePath, backupPath, {
      databaseIdentity: 'calculator', requiredTable: 'calculator_saved_calculations',
    })
    assert.deepEqual(
      purgeCalculatorSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true, metadataBackupPath: backupPath }),
      { skipped: false, savedCalculations: 1 },
    )
    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.deepEqual(
        verified.prepare('select id, owner_auth_user_id from calculator_saved_calculations order by id').all().map((row) => ({ ...row })),
        [{ id: 'keep', owner_auth_user_id: 'auth-user-keep' }],
      )
    } finally {
      verified.close()
    }
    assert.deepEqual(
      purgeCalculatorSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true, metadataBackupPath: backupPath }),
      { skipped: false, savedCalculations: 0 },
    )
  } finally {
    try { db.close() } catch { /* already closed */ }
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Label account erasure removes only the target template and resumes from the original backup', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-label-'))
  const sqlitePath = path.join(tmpdir, 'label.sqlite')
  const backupPath = path.join(tmpdir, 'label-backup.sqlite')
  const db = new DatabaseSync(sqlitePath)
  try {
    db.exec('create table label_user_templates (owner_auth_user_id text primary key, template_json text not null, version integer not null, updated_at text not null)')
    const insert = db.prepare('insert into label_user_templates values (?, ?, 1, ?)')
    insert.run(targetAuthUserId, '{"target":true}', 'now')
    insert.run('auth-user-keep', '{"keep":true}', 'now')
    db.close()
    backupSqliteDatabase(sqlitePath, backupPath, {
      databaseIdentity: 'label', requiredTable: 'label_user_templates',
    })
    assert.deepEqual(
      purgeLabelSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true, metadataBackupPath: backupPath }),
      { skipped: false, templates: 1 },
    )
    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.deepEqual(verified.prepare('select owner_auth_user_id, template_json from label_user_templates').all().map((row) => ({ ...row })), [
        { owner_auth_user_id: 'auth-user-keep', template_json: '{"keep":true}' },
      ])
    } finally {
      verified.close()
    }
    assert.deepEqual(
      purgeLabelSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true, metadataBackupPath: backupPath }),
      { skipped: false, templates: 0 },
    )
  } finally {
    try { db.close() } catch { /* already closed */ }
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Label deletion rejects missing, changed, and unknown-layout databases before writing', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-label-guard-'))
  const sqlitePath = path.join(tmpdir, 'label.sqlite')
  const backupPath = path.join(tmpdir, 'label-backup.sqlite')
  try {
    assert.throws(() => purgeLabelSqlite({ sqlitePath, authUserId: targetAuthUserId }), /Label database does not exist/)
    const db = new DatabaseSync(sqlitePath)
    db.exec('create table label_user_templates (owner_auth_user_id text primary key, template_json text not null, version integer not null, updated_at text not null)')
    db.prepare('insert into label_user_templates values (?, ?, 1, ?)').run(targetAuthUserId, '{}', 'now')
    db.close()
    backupSqliteDatabase(sqlitePath, backupPath, {
      databaseIdentity: 'label', requiredTable: 'label_user_templates',
    })
    const changed = new DatabaseSync(sqlitePath)
    changed.prepare('update label_user_templates set version = 2 where owner_auth_user_id = ?').run(targetAuthUserId)
    changed.close()
    assert.throws(() => purgeLabelSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true, metadataBackupPath: backupPath }), /Label target changed/)
    const hardlinkPath = path.join(tmpdir, 'label-hardlink.sqlite')
    linkSync(sqlitePath, hardlinkPath)
    assert.throws(() => purgeLabelSqlite({ sqlitePath, authUserId: targetAuthUserId }), /single-link regular file/)
    unlinkSync(hardlinkPath)
    const unknown = new DatabaseSync(sqlitePath)
    unknown.exec('create table unexpected_owner_data (owner_auth_user_id text)')
    unknown.close()
    assert.throws(() => purgeLabelSqlite({ sqlitePath, authUserId: targetAuthUserId }), /unknown table layout/)
    const cleanup = new DatabaseSync(sqlitePath)
    cleanup.exec('drop table unexpected_owner_data')
    cleanup.close()
    const originalSource = await stat(sqlitePath)
    await rename(sqlitePath, path.join(tmpdir, 'held-label.sqlite'))
    const replacement = new DatabaseSync(sqlitePath)
    replacement.exec('create table label_user_templates (owner_auth_user_id text primary key, template_json text not null, version integer not null, updated_at text not null)')
    replacement.close()
    assert.throws(() => purgeLabelSqlite({
      sqlitePath, authUserId: targetAuthUserId, apply: true, metadataBackupPath: backupPath,
      sourceIdentity: {
        sourcePath: path.resolve(sqlitePath),
        sourceDevice: String(originalSource.dev),
        sourceInode: String(originalSource.ino),
      },
    }), /source identity changed/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

