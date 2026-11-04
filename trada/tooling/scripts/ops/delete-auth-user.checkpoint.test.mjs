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

test('checkpoint SIGKILL after held-inode sanitization resumes with marker-only terminal state', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-sanitize-crash-'))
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
    const workerSource = `
      import { runCli } from ${JSON.stringify(new URL('./delete-auth-user.mjs', import.meta.url).href)}
      const options = JSON.parse(process.argv[1])
      runCli({
        ...options,
        beforeCheckpointStorageMutation: ({ phase }) => {
          if (phase === 'after-source-sanitize-before-capture') process.kill(process.pid, 'SIGKILL')
        },
      })
    `
    const crashed = spawnSync(process.execPath, [
      '--input-type=module',
      '-e',
      workerSource,
      JSON.stringify(options),
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(crashed.signal, 'SIGKILL')
    const interruptedTemps = (await readdir(paths.backupDir))
      .filter((name) => name.startsWith('.delete-auth-user-checkpoint.json.') && name.endsWith('.tmp'))
    assert.equal(interruptedTemps.length, 1)
    assert.equal(
      await readFile(path.join(paths.backupDir, interruptedTemps[0]), 'utf8'),
      'TRADA_ERASED_ENTRY_V1\n',
    )

    assert.throws(() => runCli(options), /lifecycle lock already exists/i)
    await releaseCrashedFixtureLifecycleLock(paths.platform, crashed.pid)
    const completed = runCli(options)
    assert.equal(completed.platform.sharedAccounts, 1)
    const terminalFiles = await regularFilesBelow(
      path.join(paths.backupDir, '.trada-account-erasure-terminal'),
    )
    assert.ok(terminalFiles.length >= 2)
    for (const terminalFile of terminalFiles) {
      const contents = await readFile(terminalFile, 'utf8')
      assert.equal(contents, 'TRADA_ERASED_ENTRY_V1\n')
      assert.doesNotMatch(contents, /auth-user-|Target|preparing|active/)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('checkpoint exchange SIGKILL before old capture resumes from its exact durable generation record', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-exchange-crash-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  try {
    createMinimalAccountErasureFixture(paths)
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
    const crashed = runAccountErasureCheckpointCrashChild(
      options,
      'before-old-checkpoint-capture',
    )
    assert.equal(crashed.signal, 'SIGKILL')

    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const interruptedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(interruptedCheckpoint.schemaVersion, 2)
    assert.ok(interruptedCheckpoint.displacedGeneration)
    const displacedName = interruptedCheckpoint.displacedGeneration.temporaryName
    const displacedPath = path.join(paths.backupDir, displacedName)
    const displacedPlaintext = await readFile(displacedPath, 'utf8')
    assert.match(displacedPlaintext, /"state": "preparing"/)
    assert.match(displacedPlaintext, new RegExp(targetAuthUserId))

    assert.throws(() => runCli(options), /lifecycle lock already exists/i)
    await releaseCrashedFixtureLifecycleLock(paths.platform, crashed.pid)
    const completed = runCli(options)
    assert.equal(completed.platform.sharedAccounts, 1)
    const finalCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(Object.values(finalCheckpoint.phases).every(Boolean), true)
    assert.equal(
      (await readdir(paths.backupDir)).some((name) => (
        name.startsWith('.delete-auth-user-checkpoint.json.') && name.endsWith('.tmp')
      )),
      false,
    )
    for (const terminalFile of await regularFilesBelow(
      path.join(paths.backupDir, '.trada-account-erasure-terminal'),
    )) {
      const contents = await readFile(terminalFile, 'utf8')
      assert.equal(contents, 'TRADA_ERASED_ENTRY_V1\n')
      assert.doesNotMatch(contents, /auth-user-|Target|preparing|active/)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('checkpoint with legacy Fapiao evidence refuses every resumed App phase and preserves backups', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-retired-checkpoint-'))
  const paths = Object.fromEntries(['platform', 'formdesk', 'seal', 'fapiaorule', 'expenses'].map((key) => [
    key, path.join(tmpdir, `${key}.sqlite`),
  ]))
  const options = {
    mode: 'apply', authUserId: targetAuthUserId, allowExpensesTestPathFallback: true,
    platformSqlite: paths.platform, formdeskSqlite: paths.formdesk, sealSqlite: paths.seal,
    fapiaoruleSqlite: paths.fapiaorule, fapiaoruleStorageDir: path.join(tmpdir, 'retired-uploads'),
    expensesSqlite: paths.expenses, expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
    backupDir: path.join(tmpdir, 'backups'), stokaMode: 'none',
  }
  try {
    createMinimalAccountErasureFixture(paths)
    assert.throws(() => runCli({
      ...options,
      beforeAccountErasurePhase: () => { throw new Error('stop before first App phase') },
    }), /stop before first App phase/)
    const checkpointPath = path.join(options.backupDir, 'delete-auth-user-checkpoint.json')
    const original = JSON.parse(await readFile(checkpointPath, 'utf8'))
    const manifestPath = path.join(options.backupDir, 'backup-manifest.json')
    const manifest = await readFile(manifestPath)
    for (const variant of ['artifact', 'fingerprint', 'live-residue']) {
      const checkpoint = structuredClone(original)
      if (variant === 'artifact') checkpoint.artifactKeys.push('fapiaoruleFiles')
      if (variant === 'fingerprint') checkpoint.targetFingerprints.fapiaorule = 'a'.repeat(64)
      if (variant === 'live-residue') await writeFile(paths.fapiaorule, 'retired evidence retained')
      const contents = `${JSON.stringify(checkpoint, null, 2)}\n`
      await writeFile(checkpointPath, contents, { mode: 0o600 })
      let phaseStarted = false
      assert.throws(() => runCli({
        ...options,
        beforeAccountErasurePhase: () => { phaseStarted = true },
      }), /(?:Legacy Fapiao|Retired Fapiao artifacts remain)/)
      assert.equal(phaseStarted, false)
      assert.equal(await readFile(checkpointPath, 'utf8'), contents)
      assert.deepEqual(await readFile(manifestPath), manifest)
    }
    assert.equal(await readFile(paths.fapiaorule, 'utf8'), 'retired evidence retained')
    const formdesk = new DatabaseSync(paths.formdesk, { readOnly: true })
    try {
      assert.equal(scalar(formdesk, 'select count(*) as value from users'), 1)
    } finally { formdesk.close() }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('checkpoint schema v1 remains readable and upgrades on the next durable publication', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-v1-upgrade-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  try {
    createMinimalAccountErasureFixture(paths)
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
          if (phase === 'seal') throw new Error('simulated stop before Seal checkpoint')
        },
      }),
      /simulated stop before Seal checkpoint/,
    )
    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const legacyCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    legacyCheckpoint.schemaVersion = 1
    delete legacyCheckpoint.displacedGeneration
    await writeFile(checkpointPath, `${JSON.stringify(legacyCheckpoint, null, 2)}\n`, { mode: 0o600 })

    const completed = runCli(options)
    assert.equal(completed.platform.sharedAccounts, 1)
    const upgraded = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(upgraded.schemaVersion, 2)
    assert.ok(upgraded.displacedGeneration)
    assert.equal(Object.values(upgraded.phases).every(Boolean), true)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cross-App retry recognizes an Expenses identity-only commit before its phase checkpoint', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-phase-resume-'))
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
      expenses.prepare(`insert into expenses_feishu_identity_links(
        connection_id, auth_user_id, feishu_user_id, feishu_user_name
      ) values ('connection-target', ?, 'feishu-target', 'Target')`).run(targetAuthUserId)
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
          if (phase === 'expenses') throw new Error('simulated crash after Expenses commit')
        },
      }),
      /simulated crash after Expenses commit/,
    )

    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const interruptedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(interruptedCheckpoint.phases.expenses, false)
    const afterCommit = new DatabaseSync(paths.expenses, { readOnly: true })
    try {
      assert.equal(
        scalar(afterCommit, 'select count(*) as value from expenses_feishu_identity_links where auth_user_id = ?', [targetAuthUserId]),
        0,
      )
    } finally {
      afterCommit.close()
    }

    const completed = runCli(options)
    assert.equal(completed.expenses.feishuIdentityLinks, 1)
    const completedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(completedCheckpoint.phases.expenses, true)
    assert.equal(Object.values(completedCheckpoint.phases).every(Boolean), true)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cross-App orchestration stops after committed Expenses cleanup requires recovery', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-cleanup-gate-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    expensesStorage: path.join(tmpdir, 'expenses-uploads'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  const storedPath = path.join(paths.expensesStorage, 'batch-target', 'invoice.pdf')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'sensitive Expenses upload')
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
        "insert into seal_profiles(auth_user_id, username, display_name) values (?, 'target', 'Target')",
      ).run(targetAuthUserId)

      expenses.prepare(
        "insert into expenses_batches(id, owner_auth_user_id) values ('batch-target', ?)",
      ).run(targetAuthUserId)
      expenses.prepare(
        `insert into expenses_batch_items(id, batch_id, stored_path)
         values ('item-target', 'batch-target', ?)`,
      ).run(storedPath)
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
      expensesStorageDir: paths.expensesStorage,
      backupDir: paths.backupDir,
      stokaMode: 'none',
    }
    let cleanupFailed = false
    assert.throws(
      () => runCli({
        ...options,
        beforeExpensesStorageMutation: ({ filePath, phase, sourcePath }) => {
          if (cleanupFailed || phase !== 'before-unlink' || sourcePath || !filePath) return
          cleanupFailed = true
          throw Object.assign(new Error('simulated committed Expenses cleanup failure'), { code: 'EIO' })
        },
      }),
      /Expenses.*recovery|required.*Expenses/i,
    )
    assert.equal(cleanupFailed, true)

    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const interrupted = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(interrupted.phases.expenses, false)
    for (const phase of ['fapiaorule', 'seal', 'formdesk', 'platform']) {
      assert.equal(interrupted.phases[phase], false, `${phase} must not run after Expenses cleanup warning`)
    }
    const expensesAfterCommit = new DatabaseSync(paths.expenses, { readOnly: true })
    const platformFrozen = new DatabaseSync(paths.platform, { readOnly: true })
    const formdeskUntouched = new DatabaseSync(paths.formdesk, { readOnly: true })
    const sealUntouched = new DatabaseSync(paths.seal, { readOnly: true })
    try {
      assert.equal(scalar(expensesAfterCommit, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(platformFrozen.prepare('select status from shared_accounts where id = ?').get(targetAuthUserId).status, 'disabled')
      assert.equal(scalar(formdeskUntouched, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 1)
      assert.equal(scalar(sealUntouched, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 1)
    } finally {
      expensesAfterCommit.close()
      platformFrozen.close()
      formdeskUntouched.close()
      sealUntouched.close()
    }
    const retained = await regularFilesBelow(path.join(
      paths.expensesStorage,
      '.trada-account-erasure-quarantine',
    ))
    assert.equal(retained.some((filePath) => (
      !path.basename(filePath).startsWith('.trada-erased-entry-') &&
      path.basename(filePath) !== 'quarantine-journal.json'
    )), true)

    const completed = runCli(options)
    assert.deepEqual(completed.expenses.warnings, [])
    const finalCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(Object.values(finalCheckpoint.phases).every(Boolean), true)
    assert.deepEqual(
      await regularFilesBelow(path.join(
        paths.expensesStorage,
        '.trada-account-erasure-quarantine',
      )),
      [],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cross-App apply completes every schema preflight before freezing the PassAuth account', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-preflight-first-'))
  const platformPath = path.join(tmpdir, 'platform.sqlite')
  const formdeskPath = path.join(tmpdir, 'formdesk.sqlite')
  const sealPath = path.join(tmpdir, 'seal.sqlite')
  const fapiaoPath = path.join(tmpdir, 'fapiaorule.sqlite')
  const expensesPath = path.join(tmpdir, 'expenses.sqlite')
  try {
    const platform = new DatabaseSync(platformPath)
    const formdesk = new DatabaseSync(formdeskPath)
    const seal = new DatabaseSync(sealPath)

    const expenses = new DatabaseSync(expensesPath)
    try {
      createPlatformErasureSchema(platform)
      formdesk.exec('create table users (id text primary key, auth_user_id text)')
      createSealErasureSchema(seal)
      createExpensesCoreSchema(expenses)
      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before')`).run(targetAuthUserId)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      expenses.close()
    }
    assert.throws(
      () => runCli({
        mode: 'apply',
        authUserId: targetAuthUserId,
        allowExpensesTestPathFallback: true,
        platformSqlite: platformPath,
        formdeskSqlite: formdeskPath,
        sealSqlite: sealPath,
        fapiaoruleSqlite: fapiaoPath,
        fapiaoruleStorageDir: path.join(tmpdir, 'fapiao-uploads'),
        expensesSqlite: expensesPath,
        expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
        backupDir: path.join(tmpdir, 'backups'),
        stokaMode: 'none',
      }),
      /FormDesk schema is incomplete/,
    )
    const unchanged = new DatabaseSync(platformPath, { readOnly: true })
    try {
      assert.deepEqual(
        { ...unchanged.prepare('select status, updated_at from shared_accounts where id = ?').get(targetAuthUserId) },
        { status: 'active', updated_at: 'before' },
      )
    } finally {
      unchanged.close()
    }
    await assert.rejects(stat(path.join(tmpdir, 'backups', 'delete-auth-user-checkpoint.json')), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

