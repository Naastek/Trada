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

test('Expenses pending recovery fails closed when SQLite target rows are mixed', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-mixed-recovery-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPaths = [
    path.join(storageDir, 'batch-target', 'first.pdf'),
    path.join(storageDir, 'batch-target', 'second.pdf'),
  ]
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

  try {
    await mkdir(path.dirname(storedPaths[0]), { recursive: true })
    await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `mixed ${index + 1}`)))
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      const insertItem = db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insertItem.run('item-first', storedPaths[0])
      insertItem.run('item-second', storedPaths[1])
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
    const changed = new DatabaseSync(sqlitePath)
    try {
      changed.prepare("delete from expenses_batch_items where id = 'item-second'").run()
    } finally {
      changed.close()
    }

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /mixed or identity-mismatched SQLite target row state/i,
    )
    await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))
    const quarantineFiles = await regularFilesBelow(
      path.join(storageDir, '.trada-account-erasure-quarantine'),
    )
    assert.equal(
      quarantineFiles.filter((filePath) => /^\d{4}-/.test(path.basename(filePath))).length,
      2,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses recovery restores files after an atomic source-move failure and keeps metadata retryable', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'unlink failure content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-unlink-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-unlink-files.sqlite')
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
        beforeStorageMutation: ({ phase, sourcePath }) => {
          if (phase !== 'before-unlink' || sourcePath !== storedPath) return
          throw Object.assign(new Error('simulated source unlink failure'), { code: 'EIO' })
        },
      }),
      /simulated source unlink failure/,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'unlink failure content')
    assert.deepEqual(
      await regularFilesBelow(path.join(storageDir, '.trada-account-erasure-quarantine')),
      [],
    )
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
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

test('Expenses no-replace quarantine move never overwrites a concurrent destination entry', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'original expenses content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let concurrentPath = ''
    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ destinationPath, phase, sourcePath }) => {
          if (phase !== 'before-unlink' || sourcePath !== storedPath || concurrentPath) return
          concurrentPath = destinationPath
          writeFileSync(destinationPath, 'concurrent replacement')
        },
      }),
      /EEXIST|already exists|no-replace/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'original expenses content')
    assert.equal(await readFile(concurrentPath, 'utf8'), 'concurrent replacement')
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses source capture never deletes a concurrent FOREIGN basename replacement', async () => {
  await withTempSqlite('expenses-source-final-entry-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const preservedForeignPath = path.join(storageDir, 'foreign-preserved.txt')
    const displacedExpectedPath = path.join(storageDir, 'expected-source-displaced.pdf')
    const foreignContents = 'FOREIGN source replacement must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected managed source')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'source-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'source-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let raced = false
    let failure = null
    try {
      purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase, sourcePath }) => {
          if (phase !== 'before-unlink' || sourcePath !== storedPath || raced) return
          raced = true
          renameSync(sourcePath, displacedExpectedPath)
          writeFileSync(sourcePath, foreignContents)
        },
      })
    } catch (error) {
      failure = error
    }

    assert.equal(raced, true)
    assert.ok(failure, 'a captured FOREIGN replacement must fail closed before metadata commit')
    assert.equal(await readFile(storedPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }

    await rename(storedPath, preservedForeignPath)
    await rename(displacedExpectedPath, storedPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses committed cleanup never deletes a concurrent FOREIGN basename replacement', async () => {
  await withTempSqlite('expenses-cleanup-final-entry-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const preservedForeignPath = path.join(storageDir, 'cleanup-foreign-preserved.txt')
    const foreignContents = 'FOREIGN cleanup replacement must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected committed cleanup content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'cleanup-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'cleanup-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let cleanupPath = ''
    let displacedExpectedPath = ''
    const result = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ filePath, phase, sourcePath }) => {
        if (phase !== 'before-unlink' || sourcePath || !filePath || cleanupPath) return
        cleanupPath = filePath
        displacedExpectedPath = `${filePath}.expected-displaced`
        renameSync(filePath, displacedExpectedPath)
        writeFileSync(filePath, foreignContents)
      },
    })

    assert.ok(cleanupPath)
    assert.equal(result.warnings.length, 1)
    assert.equal(await readFile(cleanupPath, 'utf8'), foreignContents)
    const committed = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(committed, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(scalar(committed, 'select count(*) as value from expenses_batch_items'), 0)
    } finally {
      committed.close()
    }

    await rename(cleanupPath, preservedForeignPath)
    await rename(displacedExpectedPath, cleanupPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses restore duplicate capture preserves FOREIGN and remains journal-recoverable', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-restore-duplicate-race-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')
  const preservedForeignPath = path.join(storageDir, 'restore-foreign-preserved.txt')
  const foreignContents = 'FOREIGN restore duplicate must survive byte-for-byte'

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected restore duplicate content')
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
        .run(targetAuthUserId)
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
      crashPhase: 'files-quarantined',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')
    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const quarantinePath = (await regularFilesBelow(quarantineRoot)).find((filePath) => (
      path.basename(filePath) !== 'quarantine-journal.json' &&
      !path.basename(filePath).startsWith('.quarantine-journal.json.') &&
      !path.basename(filePath).startsWith('.trada-erased-entry-')
    ))
    assert.ok(quarantinePath)
    await link(quarantinePath, storedPath)

    let displacedExpectedPath = ''
    let failure = null
    try {
      purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ filePath, phase }) => {
          if (phase !== 'before-unlink' || filePath !== quarantinePath || displacedExpectedPath) return
          displacedExpectedPath = `${filePath}.expected-displaced`
          renameSync(filePath, displacedExpectedPath)
          writeFileSync(filePath, foreignContents)
        },
      })
    } catch (error) {
      failure = error
    }
    assert.ok(failure)
    assert.equal(await readFile(quarantinePath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }

    await rename(quarantinePath, preservedForeignPath)
    await rename(displacedExpectedPath, quarantinePath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
    const terminalFiles = await regularFilesBelow(
      path.join(storageDir, '.trada-account-erasure-terminal'),
    )
    for (const terminalFile of terminalFiles) {
      assert.notEqual(await readFile(terminalFile, 'utf8'), 'expected restore duplicate content')
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses restores a partial legacy multi-path hard-link group before sanitizing its old inode', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-legacy-hardlink-group-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPaths = [
    path.join(storageDir, 'batch-target', 'first.pdf'),
    path.join(storageDir, 'batch-target', 'second.pdf'),
  ]
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')
  const originalContents = 'legacy managed hard-link contents'

  try {
    await mkdir(path.dirname(storedPaths[0]), { recursive: true })
    await writeFile(storedPaths[0], originalContents)
    await link(storedPaths[0], storedPaths[1])
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches(id, owner_auth_user_id) values ('batch-target', ?)")
        .run(targetAuthUserId)
      const insert = db.prepare(
        "insert into expenses_batch_items(id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insert.run('item-first', storedPaths[0])
      insert.run('item-second', storedPaths[1])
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
    const quarantined = (await regularFilesBelow(quarantineRoot)).filter((filePath) => (
      /^\d{4}-/.test(path.basename(filePath))
    )).sort()
    assert.equal(quarantined.length, 2)
    await link(quarantined[0], storedPaths[0])
    await rename(quarantined[1], storedPaths[1])

    const interruptedDetach = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'after-terminal-capture',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(interruptedDetach.signal, 'SIGKILL')

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase }) => {
          if (phase === 'before-link') throw new Error('stop after legacy group restore')
        },
      }),
      /stop after legacy group restore/,
    )
    assert.deepEqual(
      await Promise.all(storedPaths.map((filePath) => readFile(filePath, 'utf8'))),
      [originalContents, originalContents],
    )
    const restoredStats = await Promise.all(storedPaths.map((filePath) => stat(filePath)))
    assert.notEqual(restoredStats[0].ino, restoredStats[1].ino)
    assert.equal(restoredStats[0].nlink, 1)
    assert.equal(restoredStats[1].nlink, 1)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 2)
    } finally {
      unchanged.close()
    }

    const completed = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(completed.warnings, [])
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses control capture preserves FOREIGN journal bytes and can resume', async () => {
  await withTempSqlite('expenses-control-final-entry-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const preservedForeignPath = path.join(storageDir, 'control-foreign-preserved.txt')
    const foreignContents = 'FOREIGN control journal must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected control cleanup content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'control-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'control-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath: fileBackupPath })

    let controlPath = ''
    let displacedExpectedPath = ''
    const result = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ filePath, phase }) => {
        if (phase !== 'before-control-unlink' || path.basename(filePath ?? '') !== 'quarantine-journal.json' || controlPath) return
        controlPath = filePath
        displacedExpectedPath = `${filePath}.expected-displaced`
        renameSync(filePath, displacedExpectedPath)
        writeFileSync(filePath, foreignContents)
      },
    })
    assert.equal(result.warnings.length, 1)
    assert.equal(await readFile(controlPath, 'utf8'), foreignContents)

    await rename(controlPath, preservedForeignPath)
    await rename(displacedExpectedPath, controlPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses journal exchange never overwrites a concurrent FOREIGN replacement', async () => {
  await withTempSqlite('expenses-journal-exchange-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const preservedForeignPath = path.join(storageDir, 'journal-foreign-preserved.txt')
    const foreignContents = 'FOREIGN journal replacement must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected journal exchange content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'journal-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'journal-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath: fileBackupPath })

    let journalPath = ''
    let displacedExpectedPath = ''
    let failure = null
    try {
      purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ filePath, phase }) => {
          if (phase !== 'before-journal-replace' || journalPath) return
          journalPath = filePath
          displacedExpectedPath = `${filePath}.expected-displaced`
          renameSync(filePath, displacedExpectedPath)
          writeFileSync(filePath, foreignContents)
        },
      })
    } catch (error) {
      failure = error
    }
    assert.ok(failure)
    assert.equal(await readFile(journalPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }

    await rename(journalPath, preservedForeignPath)
    await rename(displacedExpectedPath, journalPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses operation-directory capture preserves a concurrent FOREIGN directory and journal', async () => {
  await withTempSqlite('expenses-operation-directory-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const foreignContents = 'FOREIGN operation directory must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected operation directory content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'operation-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'operation-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath: fileBackupPath })

    let operationDirectory = ''
    let displacedExpectedDirectory = ''
    let foreignSentinelPath = ''
    const result = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ directory, phase }) => {
        if (phase !== 'before-operation-rmdir' || operationDirectory) return
        operationDirectory = directory
        displacedExpectedDirectory = `${directory}.expected-displaced`
        renameSync(directory, displacedExpectedDirectory)
        mkdirSync(directory, { mode: 0o700 })
        foreignSentinelPath = path.join(directory, 'FOREIGN.txt')
        writeFileSync(foreignSentinelPath, foreignContents)
      },
    })
    assert.equal(result.warnings.length, 1)
    assert.equal(await readFile(foreignSentinelPath, 'utf8'), foreignContents)
    assert.equal(
      (await readdir(displacedExpectedDirectory)).includes('quarantine-journal.json'),
      true,
    )

    const preservedForeignDirectory = path.join(storageDir, 'operation-foreign-preserved')
    await rename(operationDirectory, preservedForeignDirectory)
    await rename(displacedExpectedDirectory, operationDirectory)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(
      await readFile(path.join(preservedForeignDirectory, 'FOREIGN.txt'), 'utf8'),
      foreignContents,
    )
  })
})

test('Expenses never deletes FOREIGN installed after a terminal tombstone capture', async () => {
  await withTempSqlite('expenses-terminal-after-capture-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const foreignContents = 'FOREIGN after terminal capture must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected after-capture content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'terminal-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'terminal-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath: fileBackupPath })

    let terminalPath = ''
    let displacedTerminalPath = ''
    let failure = null
    let interruptedResult = null
    try {
      interruptedResult = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ filePath, phase }) => {
          if (phase !== 'after-terminal-capture' || terminalPath) return
          terminalPath = stableMutationPath(filePath)
          displacedTerminalPath = `${terminalPath}.expected-displaced`
          renameSync(terminalPath, displacedTerminalPath)
          writeFileSync(terminalPath, foreignContents)
        },
      })
    } catch (error) {
      failure = error
    }
    assert.ok(failure || interruptedResult?.warnings?.length)
    assert.equal(await readFile(terminalPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 0)
    } finally {
      unchanged.close()
    }

    const preservedForeignPath = path.join(storageDir, 'terminal-foreign-preserved.txt')
    await rename(terminalPath, preservedForeignPath)
    await rename(displacedTerminalPath, terminalPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses rejects a declared terminal basename replaced by a managed-upload hard link', async () => {
  await withTempSqlite('expenses-terminal-managed-hardlink-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    const secondContents = 'second managed upload must not be adopted as a terminal marker'
    await mkdir(batchDir, { recursive: true })
    await writeFile(storedPaths[0], 'first managed upload')
    await writeFile(storedPaths[1], secondContents)
    const db = new DatabaseSync(sqlitePath)
    try {
      const insert = db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insert.run('item-first', storedPaths[0])
      insert.run('item-second', storedPaths[1])
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'terminal-link-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'terminal-link-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let terminalPath = ''
    let displacedTerminalPath = ''
    let managedAliasPath = ''
    const interrupted = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ filePath, phase }) => {
        if (phase !== 'after-terminal-capture' || terminalPath) return
        terminalPath = stableMutationPath(filePath)
        displacedTerminalPath = `${terminalPath}.expected-displaced`
        managedAliasPath = readdirSync(path.dirname(terminalPath))
          .map((name) => path.join(path.dirname(terminalPath), name))
          .find((candidate) => /^\d{4}-/.test(path.basename(candidate)))
        assert.ok(managedAliasPath)
        renameSync(terminalPath, displacedTerminalPath)
        linkSync(managedAliasPath, terminalPath)
      },
    })
    assert.equal(interrupted.recoveryRequired, true)
    assert.equal(await readFile(managedAliasPath, 'utf8'), secondContents)
    assert.equal(await readFile(terminalPath, 'utf8'), secondContents)
    assert.equal((await stat(managedAliasPath)).ino, (await stat(terminalPath)).ino)
    assert.equal(
      (await readdir(path.join(storageDir, '.trada-account-erasure-quarantine'))).length,
      1,
    )

    unlinkSync(terminalPath)
    renameSync(displacedTerminalPath, terminalPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
  })
})

