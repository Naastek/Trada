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

test('Expenses never follows a replaced upload ancestor during a destructive move', async () => {
  await withTempSqlite('expenses-replaced-ancestor.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const displacedBatchDir = path.join(storageDir, 'batch-target-displaced')
    const storedPath = path.join(batchDir, 'invoice.pdf')
    const displacedStoredPath = path.join(displacedBatchDir, 'invoice.pdf')
    await mkdir(batchDir, { recursive: true })
    await writeFile(storedPath, 'captured managed content')
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'replaced-ancestor-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'replaced-ancestor-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let replaced = false
    let result = null
    let failure = null
    try {
      result = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase }) => {
          if (phase !== 'before-link' || replaced) return
          replaced = true
          renameSync(batchDir, displacedBatchDir)
          mkdirSync(batchDir, { mode: 0o700 })
          writeFileSync(storedPath, 'replacement namespace content')
        },
      })
    } catch (error) {
      failure = error
    }

    assert.equal(replaced, true)
    assert.equal(await readFile(storedPath, 'utf8'), 'replacement namespace content')
    const live = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      if (failure) {
        assert.match(
          failure.message,
          /ancestor was replaced|captured directory inode|restoration failed|inode identity no longer matches/i,
        )
        let retainedOriginal = null
        try {
          retainedOriginal = await readFile(displacedStoredPath, 'utf8')
        } catch (error) {
          if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error
          const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
          for (const filePath of await regularFilesBelow(quarantineRoot)) {
            const text = await readFile(filePath, 'utf8')
            if (text === 'captured managed content') {
              retainedOriginal = text
              break
            }
          }
        }
        assert.equal(retainedOriginal, 'captured managed content')
        assert.equal(scalar(live, 'select count(*) as value from expenses_batches'), 1)
        assert.equal(scalar(live, 'select count(*) as value from expenses_batch_items'), 1)
      } else {
        assert.equal(result?.batches, 1)
        await assert.rejects(stat(displacedStoredPath), /ENOENT/)
        assert.equal(scalar(live, 'select count(*) as value from expenses_batches'), 0)
        assert.equal(scalar(live, 'select count(*) as value from expenses_batch_items'), 0)
      }
    } finally {
      live.close()
    }
  })
})

test('Expenses never publishes a journal through a replaced operation-directory ancestor', async () => {
  await withTempSqlite('expenses-replaced-journal-ancestor.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'journal ancestor managed content')
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'journal-ancestor-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'journal-ancestor-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let replacementDirectory = ''
    const sentinelName = 'replacement-sentinel.txt'
    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ directory, phase }) => {
          if (phase !== 'before-journal-publish' || replacementDirectory) return
          replacementDirectory = directory
          renameSync(directory, `${directory}-displaced`)
          mkdirSync(directory, { mode: 0o700 })
          writeFileSync(path.join(directory, sentinelName), 'replacement operation directory')
        },
      }),
      /ancestor was replaced|captured directory inode|no longer matches/i,
    )

    assert.ok(replacementDirectory)
    assert.equal(
      await readFile(path.join(replacementDirectory, sentinelName), 'utf8'),
      'replacement operation directory',
    )
    assert.equal(
      (await readdir(replacementDirectory)).includes('quarantine-journal.json'),
      false,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'journal ancestor managed content')
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses apply refuses a non-traversable production directory-fd namespace', {
  skip: process.platform !== 'darwin',
}, async () => {
  await withTempSqlite('expenses-dirfd-namespace.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'production dirfd requirement')
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'dirfd-namespace-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'dirfd-namespace-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    assert.throws(
      () => purgeExpensesSqliteWithDirfd({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /requires traversable \/proc\/self\/fd or \/dev\/fd directory handles/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'production dirfd requirement')
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses quarantine refuses a symlink root before moving files or deleting metadata', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const outsideDir = path.join(path.dirname(sqlitePath), 'outside-quarantine')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await mkdir(outsideDir, { mode: 0o700 })
    await writeFile(storedPath, 'expenses no symlink')
    await symlink(outsideDir, path.join(storageDir, '.trada-account-erasure-quarantine'))
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-symlink-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-symlink-files.sqlite')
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
      /quarantine root.*symbolic link|symbolic link.*quarantine root/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'expenses no symlink')
    assert.deepEqual(await readdir(outsideDir), [])
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses reports and retains recoverable quarantine content when the second post-commit unlink fails', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    await mkdir(batchDir, { recursive: true })
    await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `expenses cleanup ${index + 1}`)))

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

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-cleanup-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-cleanup-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let cleanupCount = 0
    const result = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ filePath, phase, sourcePath }) => {
        if (phase !== 'before-unlink' || sourcePath || !filePath) return
        cleanupCount += 1
        if (cleanupCount === 2) {
          throw Object.assign(new Error('simulated Expenses quarantine cleanup failure'), { code: 'EIO' })
        }
      },
    })

    assert.equal(result.warnings.length, 1)
    assert.match(result.warnings[0], /committed.*retained recoverable quarantine file/i)
    await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))
    const committed = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(committed, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(scalar(committed, 'select count(*) as value from expenses_batch_items'), 0)
    } finally {
      committed.close()
    }

    const quarantineFiles = await regularFilesBelow(
      path.join(storageDir, '.trada-account-erasure-quarantine'),
    )
    const retainedUploads = quarantineFiles.filter((filePath) => (
      path.basename(filePath) !== 'quarantine-journal.json' &&
      !path.basename(filePath).startsWith('.trada-erased-entry-')
    ))
    assert.equal(retainedUploads.length, 1)
    assert.match(await readFile(retainedUploads[0], 'utf8'), /^expenses cleanup [12]$/)
    assert.equal((await stat(fileBackupPath)).size > 0, true)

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
    assert.deepEqual(
      await regularFilesBelow(path.join(storageDir, '.trada-account-erasure-quarantine')),
      [],
    )
  })
})

test('Expenses persistent quarantine journal recovers after forced exits at every destructive phase', async () => {
  const crashPhases = [
    'before-journal-publish',
    'journal-prepared',
    'file-linked',
    'files-quarantined',
    'db-committed',
    'quarantine-file-cleaned',
    'after-journal-slot-write',
    'after-terminal-capture',
    'after-control-capture',
    'before-terminal-operation-capture',
    'after-terminal-operation-capture',
  ]
  const selectedCrashPhase = process.env.TRADA_EXPENSES_CRASH_PHASE
  if (selectedCrashPhase && !crashPhases.includes(selectedCrashPhase)) {
    throw new Error(`Unknown TRADA_EXPENSES_CRASH_PHASE: ${selectedCrashPhase}`)
  }

  for (const crashPhase of selectedCrashPhase ? [selectedCrashPhase] : crashPhases) {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), `trada-expenses-crash-${crashPhase}-`))
    const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
    const storageDir = path.join(tmpdir, 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
    const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

    try {
      await mkdir(batchDir, { recursive: true })
      await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `crash file ${index + 1}`)))
      const db = new DatabaseSync(sqlitePath)
      try {
        createExpensesCoreSchema(db)
        db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
        db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-keep', 'auth-user-keep')").run()
        const insertItem = db.prepare(
          "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
        )
        insertItem.run('item-first', storedPaths[0])
        insertItem.run('item-second', storedPaths[1])
        db.prepare(
          "insert into expenses_exceptions (id, batch_id, resolved_by) values ('exception-target', 'batch-target', ?)",
        ).run(targetAuthUserId)
        db.prepare(
          "insert into expenses_exceptions (id, batch_id, resolved_by) values ('exception-keep', 'batch-keep', ?)",
        ).run(targetAuthUserId)
      } finally {
        db.close()
      }
      backupSqliteDatabase(sqlitePath, metadataBackupPath)
      backupExpensesBatchFiles({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        backupPath: fileBackupPath,
      })

      const crashed = runExpensesPurgeCrashChild({
        authUserId: targetAuthUserId,
        crashPhase,
        fileBackupPath,
        metadataBackupPath,
        sqlitePath,
        storageDir,
      })
      assert.equal(crashed.error, undefined, `${crashPhase} child must reach the requested crash hook`)
      assert.equal(crashed.signal, 'SIGKILL', `${crashPhase} must terminate the child at the requested phase`)

      const recovered = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      })
      assert.deepEqual(recovered.warnings, [], `${crashPhase} recovery must complete without data-loss warnings`)
      await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))
      const live = new DatabaseSync(sqlitePath, { readOnly: true })
      try {
        assert.equal(scalar(live, 'select count(*) as value from expenses_batches where owner_auth_user_id = ?', [targetAuthUserId]), 0)
        assert.equal(scalar(live, "select count(*) as value from expenses_batch_items where batch_id = 'batch-target'"), 0)
        assert.equal(scalar(live, "select count(*) as value from expenses_exceptions where id = 'exception-target'"), 0)
        assert.equal(
          scalar(live, "select count(*) as value from expenses_exceptions where id = 'exception-keep' and resolved_by = ?", [pseudonymizedAuthUserId(targetAuthUserId)]),
          1,
        )
      } finally {
        live.close()
      }
      assert.deepEqual(
        await regularFilesBelow(path.join(storageDir, '.trada-account-erasure-quarantine')),
        [],
      )
    } finally {
      await rm(tmpdir, { recursive: true, force: true })
    }
  }
})

test('Expenses recovers a committed legacy v3 journal and erases a later receipt account', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-legacy-v3-recovery-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'legacy v3 recovery file')
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare(
        "insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)",
      ).run(targetAuthUserId)
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
      db.prepare(
        "insert into expenses_feishu_receipt_accounts (auth_user_id, encrypted_value) values (?, 'legacy-receipt-cipher')",
      ).run(targetAuthUserId)
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'db-committed',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')

    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const journalPath = (await regularFilesBelow(quarantineRoot)).find(
      (filePath) => path.basename(filePath) === 'quarantine-journal.json',
    )
    assert.ok(journalPath)
    await rewriteExpensesJournalPayload(journalPath, (journal) => {
      journal.schemaVersion = 3
      delete journal.rowRefs.receiptAccount
      delete journal.summary.feishuReceiptAccounts
      return journal
    })

    const migrated = new DatabaseSync(sqlitePath)
    try {
      migrated.prepare(
        "insert into expenses_feishu_receipt_accounts (auth_user_id, encrypted_value) values (?, 'post-v3-receipt-cipher')",
      ).run(targetAuthUserId)
    } finally {
      migrated.close()
    }

    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.equal(recovered.feishuReceiptAccounts, 1)
    assert.deepEqual(recovered.warnings, [])
    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(
        scalar(
          verified,
          'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?',
          [targetAuthUserId],
        ),
        0,
      )
    } finally {
      verified.close()
    }
    await assert.rejects(stat(storedPath), /ENOENT/)
    assert.deepEqual(await regularFilesBelow(quarantineRoot), [])
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses restores a pending legacy v3 journal with its original fingerprint before deletion', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-legacy-v3-restore-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'legacy v3 restore file')
    const db = new DatabaseSync(sqlitePath)
    let legacyFingerprint
    try {
      createExpensesCoreSchema(db)
      db.prepare(
        "insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)",
      ).run(targetAuthUserId)
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
      db.prepare(
        "insert into expenses_feishu_receipt_accounts (auth_user_id, encrypted_value) values (?, 'legacy-receipt-cipher')",
      ).run(targetAuthUserId)
      legacyFingerprint = expensesTargetFingerprint(db, targetAuthUserId, {
        includeReceiptAccounts: false,
        includeMultiConnection: false,
      })
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'files-quarantined',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')

    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const journalPath = (await regularFilesBelow(quarantineRoot)).find(
      (filePath) => path.basename(filePath) === 'quarantine-journal.json',
    )
    assert.ok(journalPath)
    await rewriteExpensesJournalPayload(journalPath, (journal) => {
      journal.schemaVersion = 3
      journal.targetFingerprint = legacyFingerprint
      delete journal.rowRefs.receiptAccount
      delete journal.summary.feishuReceiptAccounts
      return journal
    })

    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.equal(recovered.feishuReceiptAccounts, 1)
    assert.deepEqual(recovered.warnings, [])
    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(
        scalar(
          verified,
          'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?',
          [targetAuthUserId],
        ),
        0,
      )
      assert.equal(
        scalar(
          verified,
          'select count(*) as value from expenses_batches where owner_auth_user_id = ?',
          [targetAuthUserId],
        ),
        0,
      )
    } finally {
      verified.close()
    }
    await assert.rejects(stat(storedPath), /ENOENT/)
    assert.deepEqual(await regularFilesBelow(quarantineRoot), [])
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses preserves an unauthenticated journal temp and requires offline recovery', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-pending-dry-run-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'pending dry-run content')
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'journal-prepared',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')
    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const journalPath = (await regularFilesBelow(quarantineRoot)).find(
      (filePath) => path.basename(filePath) === 'quarantine-journal.json',
    )
    assert.ok(journalPath)
    const interruptedPublishTemp = path.join(
      path.dirname(journalPath),
      '.quarantine-journal.json.simulated.tmp',
    )
    const journal = readExpensesQuarantineJournal(journalPath)
    await link(journalPath, interruptedPublishTemp)
    const journalBefore = await readFile(journalPath, 'utf8')
    assert.equal((await stat(journalPath)).mode & 0o777, 0o600)
    assert.equal(journal.phase, 'prepared')
    assert.equal(path.isAbsolute(journal.entries[0].originalRelativePath), false)
    assert.equal(path.isAbsolute(journal.entries[0].quarantineRelativePath), false)
    assert.match(journal.entries[0].sha256, /^[a-f0-9]{64}$/)
    assert.deepEqual(journal.entries[0].rowIds, ['item-target'])
    assert.deepEqual(journal.rowRefs.batches, ['batch-target'])
    assert.deepEqual(journal.rowRefs.batchItems, ['item-target'])

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: false,
      }),
      /unauthenticated control temporary file.*recovery required/i,
    )
    assert.equal(await readFile(journalPath, 'utf8'), journalBefore)
    assert.equal((await stat(journalPath)).nlink, 2)
    assert.equal((await stat(interruptedPublishTemp)).nlink, 2)
    assert.equal(await readFile(storedPath, 'utf8'), 'pending dry-run content')

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /unauthenticated control temporary file.*recovery required/i,
    )
    assert.equal(await readFile(interruptedPublishTemp, 'utf8'), journalBefore.toString('utf8'))
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
    } finally {
      unchanged.close()
    }

    unlinkSync(interruptedPublishTemp)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    await assert.rejects(stat(storedPath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses preserves an orphan FOREIGN journal temp byte-for-byte', async () => {
  await withTempSqlite('expenses-orphan-control.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches(id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const operationDir = path.join(
      storageDir,
      '.trada-account-erasure-quarantine',
      'orphan-operation',
    )
    const foreignTempPath = path.join(
      operationDir,
      '.quarantine-journal.json.attacker.tmp',
    )
    const foreignContents = 'FOREIGN orphan control bytes must survive\n'
    await mkdir(operationDir, { recursive: true, mode: 0o700 })
    await chmod(path.join(storageDir, '.trada-account-erasure-quarantine'), 0o700)
    await chmod(operationDir, 0o700)
    await writeFile(foreignTempPath, foreignContents, { mode: 0o600 })

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
      }),
      /unauthenticated control temporary file.*recovery required/i,
    )
    assert.equal(await readFile(foreignTempPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses rejects an undeclared terminal hard link without truncating the managed upload', async () => {
  await withTempSqlite('expenses-foreign-terminal-hardlink.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches(id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const contents = 'managed upload must never be adopted as terminal data'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, contents)
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items(id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })
    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'journal-prepared',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')
    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const journalPath = (await regularFilesBelow(quarantineRoot)).find(
      (filePath) => path.basename(filePath) === 'quarantine-journal.json',
    )
    const injectedTerminalPath = path.join(
      path.dirname(journalPath),
      '.trada-erased-entry-attacker',
    )
    await link(storedPath, injectedTerminalPath)

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /unauthenticated terminal entry.*recovery required/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), contents)
    assert.equal(await readFile(injectedTerminalPath, 'utf8'), contents)
    assert.equal((await stat(storedPath)).nlink, 2)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
    } finally {
      unchanged.close()
    }
  })
})

