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

test('Expenses dry-run refuses a missing database without creating an empty SQLite file', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-missing-db-'))
  const sqlitePath = path.join(tmpdir, 'missing.sqlite')

  try {
    assert.throws(
      () => purgeExpensesSqlite({ sqlitePath, authUserId: targetAuthUserId }),
      /Expenses database.*exist|missing.*Expenses database|ENOENT/i,
    )
    await assert.rejects(stat(sqlitePath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('treats fully removed Fapiao data as retired and rejects partial remnants', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-retired-fapiao-'))
  const sqlitePath = path.join(tmpdir, 'fapiaorule.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const options = { fapiaoruleSqlite: sqlitePath, fapiaoruleStorageDir: storageDir }

  try {
    assert.deepEqual(inspectFapiaoRetirementState(options), { retired: true, skipped: true })

    const db = new DatabaseSync(sqlitePath)
    db.close()
    assert.throws(() => inspectFapiaoRetirementState(options), /Retired Fapiao artifacts remain/)

    await rm(sqlitePath)
    await mkdir(storageDir)
    assert.throws(() => inspectFapiaoRetirementState(options), /Retired Fapiao artifacts remain/i)

    await rm(storageDir, { recursive: true })
    for (const suffix of ['-wal', '-shm', '-journal']) {
      await writeFile(`${sqlitePath}${suffix}`, 'retired invoice residue')
      assert.throws(() => inspectFapiaoRetirementState(options), /Retired Fapiao artifacts remain/i)
      await rm(`${sqlitePath}${suffix}`)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('account deletion checks canonical retired Fapiao paths independently of explicit local paths', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-retired-canonical-auth-'))
  const residue = path.join(tmpdir, 'retired-residue')
  try {
    await writeFile(residue, 'retired evidence retained')
    for (const canonicalPath of [
      '/var/lib/fapiaorule/fapiaorule.sqlite', '/var/lib/fapiaorule/fapiaorule.sqlite-wal',
      '/var/lib/fapiaorule/fapiaorule.sqlite-shm', '/var/lib/fapiaorule/fapiaorule.sqlite-journal',
      '/var/lib/fapiaorule/uploads',
    ]) {
      // Isolate the builtin shim in a child; no host /var path is created or changed.
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict'
        import fs from 'node:fs'
        import { syncBuiltinESMExports } from 'node:module'
        const lstat = fs.lstatSync
        fs.lstatSync = (filename, ...args) => lstat(
          filename === ${JSON.stringify(canonicalPath)} ? ${JSON.stringify(residue)} : filename, ...args,
        )
        syncBuiltinESMExports()
        const { inspectFapiaoRetirementState } = await import(${JSON.stringify(new URL('./delete-auth-user.mjs', import.meta.url).href)})
        assert.throws(() => inspectFapiaoRetirementState({
          fapiaoruleSqlite: ${JSON.stringify(path.join(tmpdir, 'missing-local.sqlite'))},
          fapiaoruleStorageDir: ${JSON.stringify(path.join(tmpdir, 'missing-local-uploads'))},
        }), /Retired Fapiao artifacts remain/)
      `], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(await readFile(residue, 'utf8'), 'retired evidence retained')
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('account deletion dry-run and apply remain available after Fapiao data is permanently retired', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-retired-fapiao-cli-'))
  const paths = Object.fromEntries(['platform', 'formdesk', 'seal', 'expenses'].map((key) => [
    key,
    path.join(tmpdir, `${key}.sqlite`),
  ]))
  const expensesStorageDir = path.join(tmpdir, 'expenses-uploads')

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
      platform.prepare(`insert into shared_accounts (
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'retired-fapiao-target', 'Retired Fapiao Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      expenses.close()
    }
    await mkdir(expensesStorageDir)

    const result = runCli({
      mode: 'dry-run',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: path.join(tmpdir, 'missing-fapiaorule.sqlite'),
      fapiaoruleStorageDir: path.join(tmpdir, 'missing-fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir,
      backupDir: path.join(tmpdir, 'backups'),
      stokaMode: 'none',
    })

    assert.deepEqual(result.fapiaorule, { retired: true, skipped: true })
    assert.equal(result.expenses.batches, 0)

    const applied = runCli({
      mode: 'apply',
      authUserId: targetAuthUserId,
      confirmation: '完全删除',
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: path.join(tmpdir, 'missing-fapiaorule.sqlite'),
      fapiaoruleStorageDir: path.join(tmpdir, 'missing-fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir,
      backupDir: path.join(tmpdir, 'backups'),
      stokaMode: 'none',
    })
    assert.deepEqual(applied.fapiaorule, { retired: true, skipped: true })
    assert.equal(applied.backups.artifacts.fapiaorule, undefined)
    assert.equal(applied.backups.artifacts.fapiaoruleFiles, null)
    assert.doesNotMatch(await readFile(applied.backups.manifestPath, 'utf8'), /fapiaorule/)
    assert.equal(applied.expenses.batches, 0)
    const checkpoint = JSON.parse(await readFile(
      path.join(tmpdir, 'backups', 'delete-auth-user-checkpoint.json'),
      'utf8',
    ))
    assert.equal(checkpoint.targetFingerprints.fapiaorule, null)
    assert.equal(checkpoint.phases.fapiaorule, true)
    assert.deepEqual(checkpoint.results.fapiaorule, { retired: true, skipped: true })
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses dry-run and apply refuse a SQLite database symbolic link', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-symlink-db-'))
  const realPath = path.join(tmpdir, 'expenses.sqlite')
  const linkedPath = path.join(tmpdir, 'expenses-linked.sqlite')
  const db = new DatabaseSync(realPath)

  try {
    createExpensesCoreSchema(db)
    db.close()
    await symlink(realPath, linkedPath)

    for (const apply of [false, true]) {
      assert.throws(
        () => purgeExpensesSqlite({
          sqlitePath: linkedPath,
          authUserId: targetAuthUserId,
          apply,
        }),
        /Expenses database.*symbolic link|existing regular file/i,
      )
    }
  } finally {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses erasure schema gate executes against the production repository and Feishu schema', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-real-schema-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const metadataBackupPath = path.join(tmpdir, 'expenses-backup.sqlite')

  try {
    initializeExpensesSchemaFromRuntime(sqlitePath)
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(`insert into expenses_feishu_identity_links (
        connection_id, auth_user_id, feishu_user_id, feishu_user_name, updated_at
      ) values ('primary', ?, 'feishu-real-schema-target', 'Target', '2026-07-21T00:00:00.000Z')`).run(targetAuthUserId)
      db.prepare(`insert into expenses_feishu_receipt_accounts (
        auth_user_id, encrypted_value, updated_at
      ) values (?, 'receipt-cipher-real-schema', '2026-07-21T00:00:00.000Z')`).run(targetAuthUserId)
    } finally {
      db.close()
    }

    const dryRun = purgeExpensesSqlite({ sqlitePath, authUserId: targetAuthUserId })
    assert.equal(dryRun.feishuIdentityLinks, 1)
    assert.equal(dryRun.feishuReceiptAccounts, 1)

    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const applied = purgeExpensesSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })
    assert.equal(applied.feishuIdentityLinks, 1)
    assert.equal(applied.feishuReceiptAccounts, 1)

    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(
        scalar(verified, 'select count(*) as value from expenses_feishu_identity_links where auth_user_id = ?', [targetAuthUserId]),
        0,
      )
      assert.equal(
        scalar(verified, 'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?', [targetAuthUserId]),
        0,
      )
    } finally {
      verified.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses retry refuses an orphaned owned upload when metadata is already empty', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-orphaned-upload-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const metadataBackupPath = path.join(tmpdir, 'expenses-backup.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'owned.pdf')
  const db = new DatabaseSync(sqlitePath)

  try {
    await mkdir(storageDir)
    await writeFile(storedPath, 'owned upload remains')
    createExpensesCoreSchema(db)
    db.prepare(
      `insert into expenses_batches(id, owner_auth_user_id, title)
       values ('batch-target', ?, 'Target batch')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into expenses_batch_items(id, batch_id, stored_path)
       values ('item-target', 'batch-target', ?)`,
    ).run(storedPath)
    db.close()

    backupSqliteDatabase(sqlitePath, metadataBackupPath)

    const live = new DatabaseSync(sqlitePath)
    try {
      live.exec(`
        delete from expenses_batch_items where batch_id = 'batch-target';
        delete from expenses_batches where id = 'batch-target';
      `)
    } finally {
      live.close()
    }

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
      }),
      /owned upload.*still exists|orphaned owned upload/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'owned upload remains')
  } finally {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('non-Expenses dry-runs open SQLite read-only and never create a missing database', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-readonly-missing-'))
  const adapters = [
    ['PassAuth', (sqlitePath) => purgePlatformSqlite({ sqlitePath, authUserId: targetAuthUserId })],
    ['FormDesk', (sqlitePath) => purgeFormdeskSqlite({ sqlitePath, authUserId: targetAuthUserId })],
    ['Seal', (sqlitePath) => purgeSealSqlite({ sqlitePath, authUserId: targetAuthUserId })],
  ]

  try {
    for (const [name, inspect] of adapters) {
      const sqlitePath = path.join(tmpdir, `${name.toLowerCase()}.sqlite`)
      assert.throws(() => inspect(sqlitePath), /database does not exist|existing regular file/i)
      await assert.rejects(stat(sqlitePath), /ENOENT/)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses dry-run fails closed when the current native-account erasure schema is incomplete', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    db.exec('create table expenses_audit_logs (id text primary key)')
  }, async (sqlitePath) => {
    assert.throws(
      () => purgeExpensesSqlite({ sqlitePath, authUserId: targetAuthUserId }),
      /Expenses schema.*expenses_(batches|batch_items|feishu_identity_links|feishu_events)/i,
    )
  })
})

test('Expenses erasure deletes native and receipt account material plus bound Feishu events', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare(`insert into expenses_feishu_identity_links (
      connection_id, auth_user_id, feishu_user_id, feishu_user_name,
      encrypted_native_account_value, native_account_source_instance_code
    ) values ('primary', ?, 'feishu-target', 'Target', 'cipher-native', 'instance-native-source')`).run(targetAuthUserId)
    db.prepare(`insert into expenses_feishu_receipt_accounts (
      auth_user_id, encrypted_value
    ) values (?, 'receipt-cipher-target')`).run(targetAuthUserId)
    db.prepare(`insert into expenses_feishu_events (
      id, instance_code, applicant_feishu_user_id
    ) values ('event-target', 'instance-feishu-target', 'feishu-target')`).run()
    db.prepare(`insert into expenses_feishu_events (
      id, instance_code, applicant_feishu_user_id
    ) values ('event-native-source', 'instance-native-source', 'feishu-unmapped')`).run()
    db.prepare(`insert into expenses_feishu_events (
      id, instance_code, applicant_feishu_user_id
    ) values ('event-keep', 'instance-keep', 'feishu-keep')`).run()
  }, async (sqlitePath) => {
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-backup.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)

    const summary = purgeExpensesSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })

    assert.equal(summary.feishuIdentityLinks, 1)
    assert.equal(summary.feishuReceiptAccounts, 1)
    assert.equal(summary.feishuEvents, 2)
    const live = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_identity_links'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_receipt_accounts'), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-target'"), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-native-source'"), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-keep'"), 1)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where applicant_feishu_user_id = 'feishu-target'"), 0)
    } finally {
      live.close()
    }
  })
})

test('Expenses apply aborts when attachment, identity, connection preference, draft, submission, or event rows drift from the verified metadata backup', async () => {
  const mutations = [
    [
      'identity',
      "update expenses_feishu_identity_links set encrypted_native_account_value = 'changed-native' where auth_user_id = ?",
    ],
    [
      'draft',
      "update expenses_feishu_connection_drafts set encrypted_app_secret = 'changed-secret' where auth_user_id = ?",
    ],
    [
      'attachment',
      "update expenses_batch_attachments set original_filename = 'changed.pdf' where id = 'attachment-target'",
    ],
    [
      'draft-v2',
      "update expenses_feishu_connection_drafts_v2 set encrypted_app_secret = 'changed-secret-v2' where auth_user_id = ?",
    ],
    [
      'user-default',
      "update expenses_feishu_user_defaults set connection_id = 'other' where auth_user_id = ?",
    ],
    [
      'receipt-account',
      "update expenses_feishu_receipt_accounts set encrypted_value = 'changed-receipt' where auth_user_id = ?",
    ],
    [
      'submission',
      "update expenses_feishu_submissions set status = 'submitted' where owner_auth_user_id = ?",
    ],
    [
      'event',
      "update expenses_feishu_events set event_status = 'APPROVED' where applicant_feishu_user_id = 'feishu-target'",
    ],
    [
      'event-v2',
      "update expenses_feishu_events_v2 set event_status = 'APPROVED' where connection_id = 'primary' and applicant_feishu_user_id = 'feishu-target'",
    ],
  ]

  for (const [label, mutationSql] of mutations) {
    await withTempSqlite(`expenses-${label}.sqlite`, (db) => {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      db.prepare(`insert into expenses_batch_attachments (
        id, batch_id, kind, original_filename, stored_path, stored_size_bytes, media_type, content_sha256, status
      ) values ('attachment-target', 'batch-target', 'taxi-itinerary', 'itinerary.pdf', '/tmp/itinerary.pdf', 1, 'application/pdf', 'hash', 'active')`).run()
      db.prepare(`insert into expenses_feishu_identity_links (
        connection_id, auth_user_id, feishu_user_id, encrypted_native_account_value,
        native_account_source_instance_code
      ) values ('primary', ?, 'feishu-target', 'cipher-native', 'instance-target')`).run(targetAuthUserId)
      db.prepare("insert into expenses_feishu_connection_drafts (auth_user_id, encrypted_app_secret) values (?, 'cipher-secret')").run(targetAuthUserId)
      db.prepare("insert into expenses_feishu_connection_drafts_v2 (connection_id, auth_user_id, encrypted_app_secret) values ('primary', ?, 'cipher-secret-v2')").run(targetAuthUserId)
      db.prepare("insert into expenses_feishu_user_defaults (auth_user_id, connection_id) values (?, 'primary')").run(targetAuthUserId)
      db.prepare("insert into expenses_feishu_receipt_accounts (auth_user_id, encrypted_value) values (?, 'receipt-cipher')").run(targetAuthUserId)
      db.prepare(`insert into expenses_feishu_submissions (
        id, batch_id, owner_auth_user_id, uuid, connection_id, instance_code
      ) values ('submission-target', 'batch-target', ?, 'uuid-target', 'primary', 'instance-target')`).run(targetAuthUserId)
      db.prepare(`insert into expenses_feishu_events (
        id, instance_code, applicant_feishu_user_id
      ) values ('event-target', 'instance-target', 'feishu-target')`).run()
      db.prepare(`insert into expenses_feishu_events_v2 (
        id, connection_id, instance_code, applicant_feishu_user_id
      ) values ('event-v2-target', 'primary', 'instance-target', 'feishu-target')`).run()
    }, async (sqlitePath) => {
      const metadataBackupPath = path.join(path.dirname(sqlitePath), `${label}-backup.sqlite`)
      backupSqliteDatabase(sqlitePath, metadataBackupPath)
      const live = new DatabaseSync(sqlitePath)
      try {
        if (mutationSql.includes('?')) live.prepare(mutationSql).run(targetAuthUserId)
        else live.exec(mutationSql)
      } finally {
        live.close()
      }

      assert.throws(
        () => purgeExpensesSqlite({
          sqlitePath,
          authUserId: targetAuthUserId,
          apply: true,
          metadataBackupPath,
        }),
        new RegExp(`Expenses.*backup.*drift|Expenses.*drift.*backup`, 'i'),
        `${label} drift must abort deletion`,
      )

      const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
      try {
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_attachments'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_identity_links'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_connection_drafts'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_connection_drafts_v2'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_user_defaults'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_receipt_accounts'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_submissions'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_events'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_events_v2'), 1)
      } finally {
        unchanged.close()
      }
    })
  }
})

test('Expenses file backup refuses missing upload content instead of allowing metadata deletion', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
    db.prepare("insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)")
      .run('placeholder-before-test-path-is-known')
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const missingPath = path.join(storageDir, 'batch-target', 'missing.pdf')
    const live = new DatabaseSync(sqlitePath)
    try {
      live.prepare("update expenses_batch_items set stored_path = ? where id = 'item-target'").run(missingPath)
    } finally {
      live.close()
    }

    const backupPath = path.join(path.dirname(sqlitePath), 'missing-files-backup.sqlite')
    assert.throws(
      () => backupExpensesBatchFiles({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        backupPath,
      }),
      /Expenses.*missing|missing.*Expenses/i,
    )
    await assert.rejects(stat(backupPath), /ENOENT/)
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'missing-metadata-backup.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
      }),
      /Expenses.*missing|missing.*Expenses/i,
    )
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses quarantine restores every file and keeps metadata retryable when the second atomic move fails', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    await mkdir(batchDir, { recursive: true })
    await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `expenses file ${index + 1}`)))

    const source = new DatabaseSync(sqlitePath)
    try {
      const insertItem = source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insertItem.run('item-first', storedPaths[0])
      insertItem.run('item-second', storedPaths[1])
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let moveCount = 0
    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase, sourcePath }) => {
          if (phase !== 'before-unlink' || !sourcePath) return
          moveCount += 1
          if (moveCount === 2) {
            throw Object.assign(new Error('simulated Expenses quarantine move failure'), { code: 'EIO' })
          }
        },
      }),
      /simulated Expenses quarantine move failure/,
    )

    assert.deepEqual(
      await Promise.all(storedPaths.map((storedPath) => readFile(storedPath, 'utf8'))),
      ['expenses file 1', 'expenses file 2'],
    )
    const afterFailure = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(afterFailure, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(afterFailure, 'select count(*) as value from expenses_batch_items'), 2)
    } finally {
      afterFailure.close()
    }

    const retry = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.equal(retry.batches, 1)
    assert.equal(retry.batchItems, 2)
    assert.deepEqual(retry.warnings, [])
    await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))

    const afterRetry = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(afterRetry, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(scalar(afterRetry, 'select count(*) as value from expenses_batch_items'), 0)
    } finally {
      afterRetry.close()
    }
  })
})

test('Expenses preserves quarantine when SQLite commit fails and lets the next invocation recover', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.exec(`
      create table expenses_commit_guard (
        batch_id text not null references expenses_batches(id) deferrable initially deferred
      );
    `)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
    db.prepare("insert into expenses_commit_guard (batch_id) values ('batch-target')").run()
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expenses commit recovery')
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-commit-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-commit-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /commit outcome is unknown; recovery required/i,
    )
    await assert.rejects(stat(storedPath), /ENOENT/)
    const afterFailure = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(afterFailure, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(afterFailure, 'select count(*) as value from expenses_batch_items'), 1)
      afterFailure.prepare("delete from expenses_commit_guard where batch_id = 'batch-target'").run()
    } finally {
      afterFailure.close()
    }

    const retry = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(retry.warnings, [])
    await assert.rejects(stat(storedPath), /ENOENT/)
  })
})

test('Expenses defers compensation for commit-succeeded errors and rollback failures', async () => {
  const scenarios = [
    {
      label: 'commit-succeeded-but-threw',
      expectedRowsAfterFailure: 0,
      injection: {
        commitTransaction: (database) => {
          database.exec('commit')
          throw Object.assign(new Error('simulated post-commit transport failure'), { code: 'EIO' })
        },
      },
      pattern: /commit outcome is unknown; recovery required/i,
    },
    {
      label: 'rollback-failed',
      expectedRowsAfterFailure: 1,
      injection: {
        onQuarantinePhase: ({ phase }) => {
          if (phase === 'files-quarantined') throw new Error('simulated transactional work failure')
        },
        rollbackTransaction: () => {
          throw Object.assign(new Error('simulated rollback failure'), { code: 'EIO' })
        },
      },
      pattern: /rollback outcome is unknown; recovery required/i,
    },
  ]

  for (const scenario of scenarios) {
    await withTempSqlite(`expenses-${scenario.label}.sqlite`, (db) => {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
        .run(targetAuthUserId)
    }, async (sqlitePath) => {
      const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
      const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
      await mkdir(path.dirname(storedPath), { recursive: true })
      await writeFile(storedPath, `transaction outcome ${scenario.label}`)
      const source = new DatabaseSync(sqlitePath)
      try {
        source.prepare(
          "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
        ).run(storedPath)
      } finally {
        source.close()
      }
      const metadataBackupPath = path.join(path.dirname(sqlitePath), `${scenario.label}-metadata.sqlite`)
      const fileBackupPath = path.join(path.dirname(sqlitePath), `${scenario.label}-files.sqlite`)
      backupSqliteDatabase(sqlitePath, metadataBackupPath)
      backupExpensesBatchFiles({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        backupPath: fileBackupPath,
      })

      assert.throws(
        () => purgeExpensesSqlite({
          sqlitePath,
          storageDir,
          authUserId: targetAuthUserId,
          apply: true,
          metadataBackupPath,
          fileBackupPath,
          ...scenario.injection,
        }),
        scenario.pattern,
      )
      await assert.rejects(stat(storedPath), /ENOENT/)
      const afterFailure = new DatabaseSync(sqlitePath, { readOnly: true })
      try {
        assert.equal(
          scalar(afterFailure, 'select count(*) as value from expenses_batches where owner_auth_user_id = ?', [targetAuthUserId]),
          scenario.expectedRowsAfterFailure,
        )
      } finally {
        afterFailure.close()
      }
      const pendingFiles = await regularFilesBelow(
        path.join(storageDir, '.trada-account-erasure-quarantine'),
      )
      const journalPath = pendingFiles.find(
        (filePath) => path.basename(filePath) === 'quarantine-journal.json',
      )
      assert.ok(journalPath)
      assert.equal(readExpensesQuarantineJournal(journalPath).phase, 'recovery-required')

      const recovered = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      })
      assert.equal(recovered.batches, 1)
      assert.deepEqual(recovered.warnings, [])
      await assert.rejects(stat(storedPath), /ENOENT/)
      assert.deepEqual(
        await regularFilesBelow(path.join(storageDir, '.trada-account-erasure-quarantine')),
        [],
      )
    })
  }
})

test('Expenses accounts for duplicate path references and distinct managed hard-link paths', async () => {
  const scenarios = [
    { label: 'duplicate-reference', distinctPaths: false, expectedBatchFiles: 1 },
    { label: 'managed-hard-links', distinctPaths: true, expectedBatchFiles: 2 },
  ]

  for (const scenario of scenarios) {
    await withTempSqlite(`expenses-${scenario.label}.sqlite`, (db) => {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
        .run(targetAuthUserId)
    }, async (sqlitePath) => {
      const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
      const firstPath = path.join(storageDir, 'batch-target', 'first.pdf')
      const secondPath = scenario.distinctPaths
        ? path.join(storageDir, 'batch-target', 'second.pdf')
        : firstPath
      await mkdir(path.dirname(firstPath), { recursive: true })
      await writeFile(firstPath, `managed inode ${scenario.label}`)
      if (scenario.distinctPaths) await link(firstPath, secondPath)

      const source = new DatabaseSync(sqlitePath)
      try {
        const insert = source.prepare(
          "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
        )
        insert.run('item-first', firstPath)
        insert.run('item-second', secondPath)
      } finally {
        source.close()
      }

      const metadataBackupPath = path.join(path.dirname(sqlitePath), `${scenario.label}-metadata.sqlite`)
      const fileBackupPath = path.join(path.dirname(sqlitePath), `${scenario.label}-files.sqlite`)
      backupSqliteDatabase(sqlitePath, metadataBackupPath)
      backupExpensesBatchFiles({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        backupPath: fileBackupPath,
      })

      const result = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      })
      assert.equal(result.batchItems, 2)
      assert.equal(result.batchFiles, scenario.expectedBatchFiles)
      assert.deepEqual(result.warnings, [])
      await Promise.all([...new Set([firstPath, secondPath])].map(
        (storedPath) => assert.rejects(stat(storedPath), /ENOENT/),
      ))
    })
  }
})

test('Expenses rejects an upload inode with a hard link outside the managed deletion set', async () => {
  await withTempSqlite('expenses-external-hard-link.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const externalLinkPath = path.join(storageDir, 'unmanaged', 'invoice-alias.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await mkdir(path.dirname(externalLinkPath), { recursive: true })
    await writeFile(storedPath, 'externally linked managed content')
    await link(storedPath, externalLinkPath)
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'external-hard-link-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'external-hard-link-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /unexplained hard links outside the deletion set/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'externally linked managed content')
    assert.equal(await readFile(externalLinkPath, 'utf8'), 'externally linked managed content')
    assert.equal((await stat(storedPath)).nlink, 2)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
    await assert.rejects(
      stat(path.join(storageDir, '.trada-account-erasure-quarantine')),
      /ENOENT/,
    )
  })
})

