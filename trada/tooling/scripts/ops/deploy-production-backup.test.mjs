import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createTradaMaintenanceNginx } from './create-trada-maintenance-nginx.mjs'
import { deployBackupScript, createSqlite, validStokaPlainDump } from './deploy-production-fixtures.mjs'

test('online SQLite deployment backups preserve WAL data, identity, integrity and mode 0600', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-backup-'))
  const source = path.join(root, 'platform.sqlite')
  const destination = path.join(root, 'backups', 'passauth.sqlite')
  const writer = new DatabaseSync(source)

  try {
    writer.exec('pragma journal_mode = wal')
    writer.exec('create table shared_accounts (id text primary key, value text not null)')
    writer.prepare('insert into shared_accounts (id, value) values (?, ?)').run('account-1', 'from-wal')

    const result = spawnSync(process.execPath, [
      deployBackupScript,
      'sqlite',
      '--source', source,
      '--destination', destination,
      '--database-identity', 'passauth',
      '--required-table', 'shared_accounts',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(result.status, 0, result.stderr)
    const verification = JSON.parse(result.stdout)
    assert.equal(verification.databaseIdentity, 'passauth')
    assert.equal(verification.quickCheck, 'ok')
    assert.ok(verification.sizeBytes > 0)
    assert.match(verification.sha256, /^[a-f0-9]{64}$/)
    assert.equal((await stat(destination)).mode & 0o777, 0o600)
    assert.deepEqual(await readdir(path.dirname(destination)), ['passauth.sqlite'])

    const copy = new DatabaseSync(destination, { readOnly: true })
    try {
      assert.deepEqual(
        { ...copy.prepare('select id, value from shared_accounts').get() },
        { id: 'account-1', value: 'from-wal' },
      )
    } finally {
      copy.close()
    }
  } finally {
    writer.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('SQLite deployment backup CLI runs when invoked through a release symlink', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-symlinked-backup-cli-'))
  const source = path.join(root, 'platform.sqlite')
  const destination = path.join(root, 'backups', 'passauth.sqlite')
  const linkedScript = path.join(root, 'current', 'create-deploy-backups.mjs')

  try {
    createSqlite(source, 'shared_accounts')
    await mkdir(path.dirname(linkedScript), { recursive: true })
    await symlink(path.resolve(deployBackupScript), linkedScript)

    const result = spawnSync(process.execPath, [
      linkedScript,
      'sqlite',
      '--source', source,
      '--destination', destination,
      '--database-identity', 'passauth',
      '--required-table', 'shared_accounts',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).quickCheck, 'ok')
    assert.equal((await stat(destination)).mode & 0o777, 0o600)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('SQLite online backup restores process umask and removes temp artifacts when source open fails', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-failure-'))
  const destination = path.join(root, 'backups', 'passauth.sqlite')
  const originalUmask = process.umask()
  try {
    const { backupSqliteDatabaseOnline } = await import('./create-deploy-backups.mjs')
    await assert.rejects(
      backupSqliteDatabaseOnline({
        source: path.join(root, 'missing.sqlite'),
        destination,
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      /open|unable|missing|sqlite/i,
    )
    assert.equal(process.umask(), originalUmask)
    await assert.rejects(stat(path.dirname(destination)), /ENOENT/)
  } finally {
    process.umask(originalUmask)
    await rm(root, { recursive: true, force: true })
  }
})

test('SQLite deployment backup rejects linked sources before creating or changing anything external', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-source-links-'))
  try {
    for (const kind of ['symlink', 'hardlink']) {
      const caseRoot = path.join(root, kind)
      const realSource = path.join(caseRoot, 'real.sqlite')
      const source = path.join(caseRoot, 'source.sqlite')
      const destinationDirectory = path.join(caseRoot, 'must-not-exist')
      const destination = path.join(destinationDirectory, 'passauth.sqlite')
      await mkdir(caseRoot, { recursive: true })
      createSqlite(realSource, 'shared_accounts')
      if (kind === 'symlink') await symlink(realSource, source)
      else await link(realSource, source)

      const realBefore = await stat(realSource, { bigint: true })
      const sourceBefore = await lstat(source, { bigint: true })
      const result = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', 'passauth',
        '--required-table', 'shared_accounts',
      ], { cwd: process.cwd(), encoding: 'utf8' })

      assert.notEqual(result.status, 0, `${kind}: ${result.stderr}`)
      assert.match(result.stderr, /symbolic|hard link|single link|regular file|nofollow/i, kind)
      await assert.rejects(stat(destinationDirectory), /ENOENT/, kind)
      const realAfter = await stat(realSource, { bigint: true })
      const sourceAfter = await lstat(source, { bigint: true })
      assert.deepEqual(
        { dev: realAfter.dev, ino: realAfter.ino, mode: realAfter.mode, mtimeNs: realAfter.mtimeNs, nlink: realAfter.nlink },
        { dev: realBefore.dev, ino: realBefore.ino, mode: realBefore.mode, mtimeNs: realBefore.mtimeNs, nlink: realBefore.nlink },
        kind,
      )
      assert.deepEqual(
        { dev: sourceAfter.dev, ino: sourceAfter.ino, mode: sourceAfter.mode, mtimeNs: sourceAfter.mtimeNs, nlink: sourceAfter.nlink },
        { dev: sourceBefore.dev, ino: sourceBefore.ino, mode: sourceBefore.mode, mtimeNs: sourceBefore.mtimeNs, nlink: sourceBefore.nlink },
        kind,
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deployment backup directory and fsync modes reject symlinks without chmod or writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-backup-directory-link-'))
  const source = path.join(root, 'source.sqlite')
  const actualDirectory = path.join(root, 'actual-backups')
  const linkedDirectory = path.join(root, 'linked-backups')
  try {
    createSqlite(source, 'shared_accounts')
    await mkdir(actualDirectory, { mode: 0o755 })
    await chmod(actualDirectory, 0o755)
    await symlink(actualDirectory, linkedDirectory)

    const backup = spawnSync(process.execPath, [
      deployBackupScript,
      'sqlite',
      '--source', source,
      '--destination', path.join(linkedDirectory, 'passauth.sqlite'),
      '--database-identity', 'passauth',
      '--required-table', 'shared_accounts',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(backup.status, 0, backup.stderr)
    assert.match(backup.stderr, /directory|symbolic|nofollow|regular/i)
    assert.equal((await stat(actualDirectory)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(actualDirectory), [])

    const fsync = spawnSync(process.execPath, [
      deployBackupScript,
      'fsync-directory',
      '--directory', linkedDirectory,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(fsync.status, 0, fsync.stderr)
    assert.match(fsync.stderr, /directory|symbolic|nofollow/i)
    assert.equal((await stat(actualDirectory)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(actualDirectory), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('repository metadata requires the Node release that provides stable SQLite online backup', async () => {
  const [rootPackage, apiPackage, webPackage, lockfile] = await Promise.all([
    readFile('package.json', 'utf8').then(JSON.parse),
    readFile('backend/apps/platform/package.json', 'utf8').then(JSON.parse),
    readFile('frontend/apps/platform/package.json', 'utf8').then(JSON.parse),
    readFile('package-lock.json', 'utf8').then(JSON.parse),
  ])
  assert.equal(rootPackage.engines.node, '>=22.16.0')
  assert.equal(apiPackage.engines.node, '>=22.16.0')
  assert.equal(webPackage.engines.node, '>=22.16.0')
  assert.equal(lockfile.packages[''].engines.node, '>=22.16.0')
  assert.equal(lockfile.packages['backend/apps/platform'].engines.node, '>=22.16.0')
  assert.equal(lockfile.packages['frontend/apps/platform'].engines.node, '>=22.16.0')
})

test('deployment backup manifest verifies all database identities and keeps every artifact private', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-backup-manifest-'))
  const sourceRoot = path.join(root, 'sources')
  const backupRoot = path.join(root, 'backups')
  await mkdir(sourceRoot, { recursive: true })
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })

  try {
    const specs = [
      ['passauth', 'shared_accounts'],
      ['formdesk', 'users'],
      ['seal', 'seal_cases'],
      ['expenses', 'custom_rule_categories'],
      ['calculator', 'calculator_saved_calculations'],
      ['folio', 'folio_records'],
      ['label', 'label_user_templates'],
      ['buttercheck', 'buttercheck_capability_overrides'],
    ]
    for (const [identity, table] of specs) {
      const source = path.join(sourceRoot, `${identity}.sqlite`)
      const destination = path.join(backupRoot, `${identity}.sqlite`)
      createSqlite(source, table)
      const backup = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', identity,
        '--required-table', table,
      ], { cwd: process.cwd(), encoding: 'utf8' })
      assert.equal(backup.status, 0, backup.stderr)
    }
    const stokaPath = path.join(backupRoot, 'stoka.sql')
    await writeFile(stokaPath, validStokaPlainDump(), { mode: 0o600 })

    const manifestResult = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:test-release',
      '--feishu-identity-state', 'disabled-uninitialized',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(manifestResult.status, 0, manifestResult.stderr)
    const manifestPath = path.join(backupRoot, 'backup-manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.operation, 'production-deploy:test-release')
    assert.equal(manifest.artifacts.passauth.feishuIdentityState, 'disabled-uninitialized')
    assert.deepEqual(Object.keys(manifest.artifacts).sort(), ['buttercheck', 'calculator', 'expenses', 'folio', 'formdesk', 'label', 'passauth', 'seal', 'stoka'])
    assert.equal((await stat(backupRoot)).mode & 0o777, 0o700)
    for (const file of ['passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'expenses.sqlite', 'calculator.sqlite', 'folio.sqlite', 'label.sqlite', 'buttercheck.sqlite', 'stoka.sql', 'backup-manifest.json']) {
      assert.equal((await stat(path.join(backupRoot, file))).mode & 0o777, 0o600, file)
    }
    assert.deepEqual(
      (await readdir(backupRoot)).sort(),
      ['backup-manifest.json', 'buttercheck.sqlite', 'calculator.sqlite', 'expenses.sqlite', 'folio.sqlite', 'formdesk.sqlite', 'label.sqlite', 'passauth.sqlite', 'seal.sqlite', 'stoka.sql'],
    )
    const directorySync = spawnSync(process.execPath, [
      deployBackupScript,
      'fsync-directory',
      '--directory', root,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(directorySync.status, 0, directorySync.stderr)

    const originalManifest = await readFile(manifestPath, 'utf8')
    const overwrite = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:unexpected-overwrite',
      '--feishu-identity-state', 'disabled-uninitialized',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(overwrite.status, 0)
    assert.match(overwrite.stderr, /exist|overwrite|refus/i)
    assert.equal(await readFile(manifestPath, 'utf8'), originalManifest)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deployment backup manifest omits only explicitly optional uninitialized app databases', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-first-app-manifest-'))
  const sourceRoot = path.join(root, 'sources')
  const backupRoot = path.join(root, 'backups')
  await mkdir(sourceRoot, { recursive: true })
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })

  try {
    for (const [identity, table] of [
      ['passauth', 'shared_accounts'],
      ['formdesk', 'users'],
      ['seal', 'seal_cases'],
    ]) {
      const source = path.join(sourceRoot, `${identity}.sqlite`)
      const destination = path.join(backupRoot, `${identity}.sqlite`)
      createSqlite(source, table)
      const backup = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', identity,
        '--required-table', table,
      ], { cwd: process.cwd(), encoding: 'utf8' })
      assert.equal(backup.status, 0, backup.stderr)
    }
    await writeFile(path.join(backupRoot, 'stoka.sql'), validStokaPlainDump(), { mode: 0o600 })

    const manifest = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:first-apps',
      '--optional-database-identities', 'expenses,calculator,folio,label,buttercheck',
      '--feishu-identity-state', 'disabled-uninitialized',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(manifest.status, 0, manifest.stderr)
    assert.deepEqual(
      Object.keys(JSON.parse(await readFile(path.join(backupRoot, 'backup-manifest.json'), 'utf8')).artifacts).sort(),
      ['formdesk', 'passauth', 'seal', 'stoka'],
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
