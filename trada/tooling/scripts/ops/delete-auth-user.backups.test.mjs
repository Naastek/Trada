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

test('backs up SQLite databases without requiring the sqlite3 CLI', async () => {
  await withTempSqlite('source.sqlite', (db) => {
    db.exec('create table records (id text primary key, name text not null)')
    db.prepare("insert into records (id, name) values ('record-1', 'Target')").run()
  }, async (sqlitePath) => {
    const backupPath = path.join(path.dirname(sqlitePath), 'backup.sqlite')

    const verification = backupSqliteDatabase(sqlitePath, backupPath)

    assert.equal(verification.path, backupPath)
    assert.ok(verification.sizeBytes > 0)
    assert.match(verification.sha256, /^[a-f0-9]{64}$/)
    assert.equal(verification.quickCheck, 'ok')
    assert.equal((await stat(backupPath)).mode & 0o777, 0o600)

    const backup = new DatabaseSync(backupPath)
    try {
      assert.equal(scalar(backup, 'select count(*) as value from records'), 1)
    } finally {
      backup.close()
    }
  })
})

test('account-erasure checkpoint exchange preserves a concurrent FOREIGN replacement', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-race-'))
  const checkpointPath = path.join(tmpdir, 'delete-auth-user-checkpoint.json')
  const displacedExpectedPath = path.join(tmpdir, 'expected-checkpoint.json')
  const preservedForeignPath = path.join(tmpdir, 'preserved-foreign-checkpoint.json')
  const foreignContents = 'FOREIGN checkpoint bytes\n'

  try {
    writeAccountErasureCheckpoint(tmpdir, { revision: 1 })
    const originalContents = await readFile(checkpointPath)
    assert.throws(
      () => writeAccountErasureCheckpoint(tmpdir, { revision: 2 }, {
        beforeStorageMutation: ({ phase }) => {
          if (phase !== 'before-checkpoint-exchange') return
          renameSync(checkpointPath, displacedExpectedPath)
          writeFileSync(checkpointPath, foreignContents, { flag: 'wx', mode: 0o600 })
        },
      }),
      /replacement destination changed|pinned identity/,
    )
    assert.equal(await readFile(checkpointPath, 'utf8'), foreignContents)
    assert.deepEqual(await readFile(displacedExpectedPath), originalContents)

    await rename(checkpointPath, preservedForeignPath)
    await rename(displacedExpectedPath, checkpointPath)
    writeAccountErasureCheckpoint(tmpdir, { revision: 2 })
    const published = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(published.revision, 2)
    assert.match(
      published.displacedGeneration.temporaryName,
      /^\.delete-auth-user-checkpoint\.json\.[0-9a-f-]+\.tmp$/,
    )
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)

    const terminalRoot = path.join(tmpdir, '.trada-account-erasure-terminal')
    const terminalNames = await readdir(terminalRoot)
    assert.equal(terminalNames.length, 2)
    for (const terminalName of terminalNames) {
      assert.equal(
        await readFile(path.join(terminalRoot, terminalName), 'utf8'),
        'TRADA_ERASED_ENTRY_V1\n',
      )
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('account-erasure checkpoint recovery rejects a FOREIGN strict-UUID plaintext generation', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-foreign-temp-'))
  const foreignName = '.delete-auth-user-checkpoint.json.11111111-1111-4111-8111-111111111111.tmp'
  const foreignPath = path.join(tmpdir, foreignName)
  const foreignContents = 'FOREIGN strict UUID checkpoint bytes\n'
  try {
    await writeFile(foreignPath, foreignContents, { mode: 0o600 })
    assert.throws(
      () => writeAccountErasureCheckpoint(tmpdir, { revision: 1 }),
      /not an authenticated terminal marker|offline recovery required/i,
    )
    assert.equal(await readFile(foreignPath, 'utf8'), foreignContents)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('terminal marker bridge loops short writes and verifies the held descriptor bytes', async () => {
  const source = await readDeleteAuthUserSources()
  assert.match(source, /def write_all\(descriptor, contents, writer=os\.write\):/)
  assert.match(source, /written = writer\(descriptor, contents\[offset:\]\)/)
  assert.match(source, /lambda descriptor, chunk: os\.write\(descriptor, chunk\[:1\]\)/)
  assert.match(source, /final_value\.st_size != len\(TERMINAL_MARKER\)/)
  assert.match(source, /descriptor_sha256\(descriptor\) != hashlib\.sha256\(TERMINAL_MARKER\)\.hexdigest\(\)/)
  assert.doesNotMatch(source, /os\.write\(descriptor, marker\)/)
})

test('delete-auth backups use a private directory and private artifact modes', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-private-backups-'))
  const backupDir = path.join(tmpdir, 'backups')
  const sourcePaths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
  }

  try {
    for (const [kind, sqlitePath] of Object.entries(sourcePaths).filter(([kind]) => kind !== 'fapiaorule')) {
      const db = new DatabaseSync(sqlitePath)
      try {
        if (kind === 'expenses') {
          createExpensesCoreSchema(db)
        } else {
          const requiredTable = kind === 'platform'
            ? 'shared_accounts'
            : kind === 'formdesk'
              ? 'users'
              : 'seal_profiles'
          db.exec(`create table ${requiredTable} (id text primary key)`)
        }
      } finally {
        db.close()
      }
    }
    await mkdir(backupDir, { mode: 0o777 })
    await chmod(backupDir, 0o777)

    const result = backupBeforeApply({
      backupDir,
      formdeskSqlite: sourcePaths.formdesk,
      platformSqlite: sourcePaths.platform,
      sealSqlite: sourcePaths.seal,
      fapiaoruleSqlite: sourcePaths.fapiaorule,
      expensesSqlite: sourcePaths.expenses,
      stokaMode: 'none',
    })

    assert.equal((await stat(backupDir)).mode & 0o777, 0o700)
    for (const artifact of Object.values(result.artifacts).filter(Boolean)) {
      assert.equal((await stat(artifact.path)).mode & 0o777, 0o600)
    }
    assert.equal((await stat(result.manifestPath)).mode & 0o777, 0o600)
    assert.equal(result.artifacts.fapiaorule, null)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('SQLite backup identity validation rejects a swapped database schema', async () => {
  await withTempSqlite('swapped.sqlite', (db) => {
    db.exec('create table users (id text primary key)')
  }, async (sqlitePath) => {
    const backupPath = path.join(path.dirname(sqlitePath), 'passauth-backup.sqlite')
    assert.throws(
      () => backupSqliteDatabase(sqlitePath, backupPath, {
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      /passauth.*shared_accounts|schema identity/i,
    )
  })
})

test('shared Stoka backup writer rejects a SET-only pg_dump stub before writing an artifact', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-stoka-stub-'))
  const backupPath = path.join(tmpdir, 'stoka.sql')

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.writeVerifiedStokaPostgresBackup, 'function')
    assert.throws(
      () => integrity.writeVerifiedStokaPostgresBackup('SET statement_timeout = 0;\n', backupPath),
      /PostgreSQL dump header|database version|critical Stoka|COPY/i,
    )
    await assert.rejects(readFile(backupPath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer refuses a dangling target entry without replacing it', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-dangling-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')

  try {
    await symlink('missing-manifest.json', targetPath)
    const integrity = await import('./backup-integrity.mjs')

    assert.throws(
      () => integrity.writePrivateFileAtomic(targetPath, 'replacement\n'),
      /overwrite|exist|symbolic link/i,
    )
    assert.equal((await lstat(targetPath)).isSymbolicLink(), true)
    assert.deepEqual(
      (await readdir(tmpdir)).filter((entry) => entry.endsWith('.tmp')),
      [],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer publishes exactly one winner under concurrent no-overwrite calls', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-concurrent-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')
  const startPath = path.join(tmpdir, 'start')
  const workerCount = 8
  const workerSource = `
    import { existsSync, writeFileSync } from 'node:fs'
    import { writePrivateFileAtomic } from './trada/tooling/scripts/ops/backup-integrity.mjs'
    const [targetPath, startPath, readyPath, marker] = process.argv.slice(1)
    writeFileSync(readyPath, '')
    const waitArray = new Int32Array(new SharedArrayBuffer(4))
    while (!existsSync(startPath)) Atomics.wait(waitArray, 0, 0, 5)
    try {
      writePrivateFileAtomic(targetPath, Buffer.alloc(8 * 1024 * 1024, Number(marker)))
      process.exit(0)
    } catch {
      process.exit(3)
    }
  `

  try {
    const workers = Array.from({ length: workerCount }, (_, index) => {
      const readyPath = path.join(tmpdir, `ready-${index}`)
      const child = spawn(process.execPath, [
        '--input-type=module',
        '-e',
        workerSource,
        targetPath,
        startPath,
        readyPath,
        String(index + 1),
      ], { cwd: process.cwd(), stdio: 'ignore' })
      return {
        child,
        readyPath,
        completion: new Promise((resolve, reject) => {
          child.once('error', reject)
          child.once('exit', (code, signal) => resolve({ code, signal }))
        }),
      }
    })

    const readyDeadline = Date.now() + 5_000
    while (Date.now() < readyDeadline) {
      const ready = await Promise.all(workers.map(async ({ readyPath }) => {
        try {
          return (await stat(readyPath)).isFile()
        } catch {
          return false
        }
      }))
      if (ready.every(Boolean)) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(
      (await Promise.all(workers.map(async ({ readyPath }) => {
        try {
          return (await stat(readyPath)).isFile()
        } catch {
          return false
        }
      }))).every(Boolean),
      true,
      'all atomic writer workers must reach the start barrier',
    )

    await writeFile(startPath, 'go\n')
    const results = await Promise.all(workers.map(({ completion }) => completion))
    assert.equal(results.filter(({ code }) => code === 0).length, 1)
    assert.equal(results.filter(({ code }) => code === 3).length, workerCount - 1)
    assert.equal((await readFile(targetPath)).length, 8 * 1024 * 1024)
    assert.equal((await stat(targetPath)).nlink, 1)
    assert.deepEqual(
      (await readdir(tmpdir)).filter((entry) => entry.endsWith('.tmp')),
      [],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer rejects a published artifact with an unexpected extra hard link', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-hardlink-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')
  const extraPath = path.join(tmpdir, 'unexpected-hardlink.json')

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.throws(
      () => integrity.writePrivateFileAtomic(targetPath, 'verified\n', {
        linkSyncFn: (temporaryPath, destinationPath) => {
          execFileSync('ln', [temporaryPath, destinationPath])
          execFileSync('ln', [temporaryPath, extraPath])
        },
      }),
      /hard link|link count|nlink|private file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('stable private file validation rejects an inode replacement during inspection', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-stable-private-file-'))
  const filePath = path.join(tmpdir, 'artifact.sqlite')
  const replacementPath = path.join(tmpdir, 'replacement.sqlite')
  const displacedPath = path.join(tmpdir, 'displaced.sqlite')

  try {
    await writeFile(filePath, 'original')
    await writeFile(replacementPath, 'replacement')
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.withStablePrivateRegularFile, 'function')

    assert.throws(
      () => integrity.withStablePrivateRegularFile(filePath, () => {
        renameSync(filePath, displacedPath)
        renameSync(replacementPath, filePath)
      }),
      /changed|identity|stable|replaced/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('delete-auth backup workflow writes a versioned identity and hash manifest through the shared gate', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-manifest-'))

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.writeBackupIntegrityManifest, 'function')
    const artifactPath = path.join(tmpdir, 'passauth.sqlite')
    await writeFile(artifactPath, 'verified-fixture')
    const result = integrity.writeBackupIntegrityManifest({
      artifacts: {
        passauth: {
          databaseIdentity: 'passauth',
          format: 'sqlite3',
          path: artifactPath,
          schemaIdentity: 'shared_accounts',
          sha256: integrity.sha256Buffer(Buffer.from('verified-fixture')),
          sizeBytes: 16,
          source: 'passauth-sqlite',
        },
      },
      directory: tmpdir,
      operation: 'delete-auth-user',
    })
    assert.equal(result.manifest.schemaVersion, 2)
    assert.equal(result.manifest.artifacts.passauth.filename, 'passauth.sqlite')
    assert.equal(result.manifest.artifacts.passauth.schemaIdentity, 'shared_accounts')
    const deleteScript = await readDeleteAuthUserSources()
    assert.match(deleteScript, /writeDeleteAuthBackupIntegrityManifest/)
    assert.doesNotMatch(deleteScript, /\bwriteBackupIntegrityManifest\(/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('delete-auth manifest publication preserves a FOREIGN temporary basename without deleting data', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-manifest-temp-race-'))
  const backupDir = path.join(tmpdir, 'backups')
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
  }
  const foreignContents = 'FOREIGN manifest temp bytes\n'
  let foreignTempPath
  let displacedExpectedPath

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      platform.exec('create table shared_accounts (id text primary key)')
      platform.prepare("insert into shared_accounts(id) values ('keep-account')").run()
      formdesk.exec('create table users (id text primary key)')
      seal.exec('create table seal_profiles (auth_user_id text primary key)')

      createExpensesCoreSchema(expenses)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      expenses.close()
    }

    assert.throws(
      () => backupBeforeApply({
        backupDir,
        platformSqlite: paths.platform,
        formdeskSqlite: paths.formdesk,
        sealSqlite: paths.seal,
        fapiaoruleSqlite: paths.fapiaorule,
        expensesSqlite: paths.expenses,
        stokaMode: 'none',
      }, {
        beforeBackupControlMutation: ({ phase, temporaryPath }) => {
          if (phase !== 'before-manifest-publish') return
          foreignTempPath = temporaryPath
          displacedExpectedPath = `${temporaryPath}.expected-displaced`
          renameSync(temporaryPath, displacedExpectedPath)
          writeFileSync(temporaryPath, foreignContents, { flag: 'wx', mode: 0o600 })
        },
      }),
      /FOREIGN entry restored|did not match the expected identity/,
    )
    assert.equal(await readFile(foreignTempPath, 'utf8'), foreignContents)
    assert.equal(JSON.parse(await readFile(displacedExpectedPath, 'utf8')).operation, 'delete-auth-user')
    await assert.rejects(stat(path.join(backupDir, 'backup-manifest.json')), /ENOENT/)
    const platformAfter = new DatabaseSync(paths.platform, { readOnly: true })
    try {
      assert.equal(scalar(platformAfter, 'select count(*) as value from shared_accounts'), 1)
    } finally {
      platformAfter.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

