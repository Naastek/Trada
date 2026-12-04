import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

import { createDeployBackup, verifyPgDumpArchive } from './deploy-backup.mjs'

const HOST_VERIFIER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../host-maintenance/verify-backup-manifest.mjs',
)

function createTempSqlite(filePath) {
  const db = new DatabaseSync(filePath)
  db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items (name) VALUES (\'ok\');')
  db.close()
}

function fakePgBackup(targetPath) {
  const data = Buffer.from('PGDMP-fake-custom-format-archive-0123456789abcdef')
  writeFileSync(targetPath, data, { mode: 0o600 })
  chmodSync(targetPath, 0o600)
  return {
    sha256: createHash('sha256').update(data).digest('hex'),
    sizeBytes: data.length,
  }
}

test('deploy-backup skips backup in frontend mode', async () => {
  const result = await createDeployBackup({
    mode: 'frontend',
    releaseId: '1234567890ab-20261202T010000Z-100',
    backupRoot: '/tmp/unused',
  })
  assert.equal(result.skipped, true)
})

test('deploy-backup creates verified v4 single-app SQLite backup compatible with verify-backup-manifest.mjs', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-backup-app-'))
  try {
    const srcDb = path.join(tmp, 'expenses.sqlite')
    createTempSqlite(srcDb)
    const backupRoot = path.join(tmp, 'backups')
    const releaseId = '1234567890ab-20261202T010000Z-101'

    const res = await createDeployBackup({
      mode: 'app',
      releaseId,
      apps: ['expenses'],
      backupRoot,
      sqlitePaths: { expenses: srcDb },
    })

    assert.equal(res.skipped, false)
    assert.equal(res.manifest.schemaVersion, 4)
    assert.equal(res.manifest.artifacts.expenses.quickCheck, 'ok')
    assert.equal(statSync(path.join(res.backupDir, 'expenses.sqlite')).mode & 0o777, 0o600)

    const verify = spawnSync('node', [HOST_VERIFIER, 'trada', res.backupDir], { encoding: 'utf8' })
    assert.equal(verify.status, 0, verify.stderr)
    assert.match(verify.stdout, /verified\|trada\|.*\|app\|expenses\|clean\|app-scoped/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('deploy-backup creates verified v4 full unified backup accepted as unified-complete and rejects missing FormDesk as incomplete', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-backup-full-'))
  try {
    const requiredSqliteKeys = ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'label']
    const sqlitePaths = {}
    for (const key of requiredSqliteKeys) {
      sqlitePaths[key] = path.join(tmp, `${key}.sqlite`)
      createTempSqlite(sqlitePaths[key])
    }
    const backupRoot = path.join(tmp, 'backups')
    const releaseId = 'abcdef123456-20261202T010000Z-102'

    let pgCalls = 0
    const res = await createDeployBackup({
      mode: 'full',
      releaseId,
      backupRoot,
      sqlitePaths,
      pgBackupRunner: (targetPath) => {
        pgCalls += 1
        return fakePgBackup(targetPath)
      },
    })

    assert.equal(pgCalls, 1)
    for (const key of [...requiredSqliteKeys, 'core-pg']) {
      assert.ok(res.manifest.artifacts[key], `expected artifact ${key}`)
    }

    const verify = spawnSync('node', [HOST_VERIFIER, 'trada', res.backupDir], { encoding: 'utf8' })
    assert.equal(verify.status, 0, verify.stderr)
    assert.match(verify.stdout, /verified\|trada\|.*\|full\|.*\|clean\|unified-complete/)

    // Now create a full backup missing formdesk -> must be classified as identity-incomplete, NOT unified-complete!
    const incompletePaths = { ...sqlitePaths }
    delete incompletePaths.formdesk
    const incompleteRes = await createDeployBackup({
      mode: 'full',
      releaseId: 'abcdef123456-20261202T010001Z-103',
      backupRoot,
      sqlitePaths: incompletePaths,
      pgBackupRunner: (targetPath) => fakePgBackup(targetPath),
    })
    const verifyIncomplete = spawnSync('node', [HOST_VERIFIER, 'trada', incompleteRes.backupDir], { encoding: 'utf8' })
    assert.equal(verifyIncomplete.status, 0, verifyIncomplete.stderr)
    assert.match(verifyIncomplete.stdout, /verified\|trada\|.*\|full\|.*\|clean\|identity-incomplete/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('verifyPgDumpArchive passes file descriptor so early-exit pg_restore --list does not trigger EPIPE', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-pg-verify-'))
  try {
    const dumpPath = path.join(tmp, 'core-pg.dump')
    const bigArchive = Buffer.alloc(4 * 1024 * 1024, 0x41)
    bigArchive.write('PGDMP-TOC-HEADER', 0, 'utf8')
    writeFileSync(dumpPath, bigArchive, { mode: 0o600 })

    // Simulate `pg_restore --list`: read only the leading header bytes and exit 0 without draining stdin.
    const tocOutput = verifyPgDumpArchive(dumpPath, {
      runner: (fd) => spawnSync(
        process.execPath,
        ['-e', 'const fs=require("fs");const b=Buffer.alloc(16);fs.readSync(0,b,0,16,null);process.stdout.write(b.toString("utf8"));process.exit(0)'],
        { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8' },
      ),
    })
    assert.equal(tocOutput, 'PGDMP-TOC-HEADER')

    assert.throws(
      () => verifyPgDumpArchive(dumpPath, {
        runner: (fd) => spawnSync(
          process.execPath,
          ['-e', 'process.stderr.write("pg_restore: error: input file does not appear to be a valid archive\\n");process.exit(1)'],
          { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8' },
        ),
      }),
      /Core PG pg_restore --list verification failed:.*valid archive/,
    )
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

function buildDailyV6Fixture(rootDir, { date = '20261204', includeButtercheck = false } = {}) {
  const backupDir = path.join(rootDir, `daily-${date}-v6`)
  const richerName = `trada-richer-daily-${date}`
  const richerDir = path.join(backupDir, richerName)
  mkdirSync(richerDir, { recursive: true, mode: 0o700 })
  const writePrivate = (rel, content) => {
    const target = path.join(backupDir, rel)
    writeFileSync(target, content, { mode: 0o600 })
    chmodSync(target, 0o600)
    return `${createHash('sha256').update(Buffer.from(content)).digest('hex')}  ${rel}`
  }
  const components = includeButtercheck
    ? 'passauth,formdesk,seal,expenses,calculator,label,buttercheck,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments'
    : 'passauth,formdesk,seal,expenses,calculator,label,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments'
  const metadata = [
    'policy_version=6',
    'project=trada',
    'kind=daily',
    `retention_key=trada:daily:${date}`,
    'created_at=2026-12-04T03:30:00+08:00',
    'source_release=abcdef123456-20261204T010000Z-101',
    `components=${components}`,
    'feishu_identity_state=disabled-uninitialized',
    'expenses_attachments=excluded',
  ].join('\n') + '\n'
  const files = [
    ['passauth.sqlite', 'sqlite-passauth'],
    ['formdesk.sqlite', 'sqlite-formdesk'],
    ['seal.sqlite', 'sqlite-seal'],
    ['expenses.sqlite', 'sqlite-expenses'],
    ['calculator.sqlite', 'sqlite-calculator'],
    ['label.sqlite', 'sqlite-label'],
    ...(includeButtercheck ? [['buttercheck.sqlite', 'sqlite-buttercheck']] : []),
    ['folio-attachments.tar.gz', 'folio-tar-gz'],
    ['seal-files.tar', 'seal-tar'],
    ['metadata.env', metadata],
    [`${richerName}/database.dump`, 'pg-dump'],
    [`${richerName}/attachments.tar`, 'richer-tar'],
    [`${richerName}/attachments-manifest.json`, '{}'],
    [`${richerName}/backup-manifest.json`, '{}'],
  ]
  const sums = files.map(([rel, body]) => writePrivate(rel, body)).join('\n') + '\n'
  writePrivate('SHA256SUMS', sums)
  return backupDir
}

function buildV3FullCheckpoint(backupRoot, releaseId, sqliteKeys) {
  const backupDir = path.join(backupRoot, releaseId)
  mkdirSync(backupDir, { recursive: true, mode: 0o700 })
  const artifacts = {}
  for (const key of sqliteKeys) {
    const filename = `${key}.sqlite`
    const filePath = path.join(backupDir, filename)
    createTempSqlite(filePath)
    chmodSync(filePath, 0o600)
    const data = readFileSync(filePath)
    artifacts[key] = {
      databaseIdentity: key,
      filename,
      format: 'sqlite3',
      quickCheck: 'ok',
      sizeBytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
    }
  }
  const pgMeta = fakePgBackup(path.join(backupDir, 'core-pg.dump'))
  artifacts['core-pg'] = {
    databaseIdentity: 'core-pg',
    filename: 'core-pg.dump',
    format: 'postgresql-custom',
    sizeBytes: pgMeta.sizeBytes,
    sha256: pgMeta.sha256,
  }
  const manifest = {
    schemaVersion: 3,
    operation: `production-deploy:${releaseId}`,
    createdAt: '2026-12-03T01:00:00.000Z',
    artifacts,
  }
  const manifestPath = path.join(backupDir, 'backup-manifest.json')
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  chmodSync(manifestPath, 0o600)
  return backupDir
}

test('verify-backup-manifest enforces versioned completeness for historical v3 vs post-retirement v4 checkpoints and v6 daily backups', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-backup-dual-state-'))
  try {
    const v3Root = path.join(tmp, 'v3-backups')

    // 1. Historical pre-retirement v3 checkpoint WITH buttercheck.sqlite verifies as unified-complete
    const v3CompleteDir = buildV3FullCheckpoint(
      v3Root,
      'abcdef123456-20261203T010000Z-104',
      ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'buttercheck', 'label'],
    )
    const verifyHistoricalV3 = spawnSync('node', [HOST_VERIFIER, 'trada', v3CompleteDir], { encoding: 'utf8' })
    assert.equal(verifyHistoricalV3.status, 0, verifyHistoricalV3.stderr)
    assert.match(verifyHistoricalV3.stdout, /verified\|trada\|.*\|full\|.*buttercheck.*\|clean\|unified-complete/)

    // 2. Historical pre-retirement v3 checkpoint MISSING buttercheck.sqlite MUST fail completeness (identity-incomplete, NEVER unified-complete)
    const v3MissingButtercheckDir = buildV3FullCheckpoint(
      v3Root,
      'abcdef123456-20261203T010100Z-105',
      ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'label'],
    )
    const verifyMissingButtercheckV3 = spawnSync('node', [HOST_VERIFIER, 'trada', v3MissingButtercheckDir], { encoding: 'utf8' })
    assert.equal(verifyMissingButtercheckV3.status, 0, verifyMissingButtercheckV3.stderr)
    assert.match(verifyMissingButtercheckV3.stdout, /verified\|trada\|.*\|full\|.*\|clean\|identity-incomplete/)
    assert.doesNotMatch(verifyMissingButtercheckV3.stdout, /unified-complete/)

    // 3. Post-retirement v4 checkpoint rejects stray retired buttercheck artifact
    const v4WithStrayButtercheck = await createDeployBackup({
      mode: 'full',
      releaseId: 'abcdef123456-20261204T010200Z-106',
      backupRoot: path.join(tmp, 'v4-stray'),
      sqlitePaths: Object.fromEntries(
        ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'label', 'buttercheck'].map((k) => {
          const p = path.join(tmp, `v4-${k}.sqlite`)
          createTempSqlite(p)
          return [k, p]
        }),
      ),
      pgBackupRunner: (targetPath) => fakePgBackup(targetPath),
    })
    const verifyStrayV4 = spawnSync('node', [HOST_VERIFIER, 'trada', v4WithStrayButtercheck.backupDir], { encoding: 'utf8' })
    assert.notEqual(verifyStrayV4.status, 0)
    assert.match(verifyStrayV4.stderr, /unsupported artifacts: buttercheck/)

    // 4. Historical v6 daily backup WITH buttercheck.sqlite passes
    const legacyDaily = buildDailyV6Fixture(path.join(tmp, 'legacy'), { date: '20261203', includeButtercheck: true })
    const verifyLegacyV6 = spawnSync('node', [HOST_VERIFIER, 'daily-trada', legacyDaily], { encoding: 'utf8' })
    assert.equal(verifyLegacyV6.status, 0, verifyLegacyV6.stderr)
    assert.match(verifyLegacyV6.stdout, /^verified\|trada-daily\|20261203\|v6\|disabled-uninitialized\n$/)

    // 5. Post-retirement v6 daily backup WITHOUT buttercheck.sqlite passes
    const currentDaily = buildDailyV6Fixture(path.join(tmp, 'current'), { date: '20261204', includeButtercheck: false })
    const verifyCurrentV6 = spawnSync('node', [HOST_VERIFIER, 'daily-trada', currentDaily], { encoding: 'utf8' })
    assert.equal(verifyCurrentV6.status, 0, verifyCurrentV6.stderr)
    assert.match(verifyCurrentV6.stdout, /^verified\|trada-daily\|20261204\|v6\|disabled-uninitialized\n$/)

    // 6. Negative: legacy v6 metadata missing buttercheck.sqlite fails
    rmSync(path.join(legacyDaily, 'buttercheck.sqlite'))
    const verifyMissingLegacy = spawnSync('node', [HOST_VERIFIER, 'daily-trada', legacyDaily], { encoding: 'utf8' })
    assert.notEqual(verifyMissingLegacy.status, 0)

    // 7. Negative: post-retirement v6 daily with stray buttercheck.sqlite or tampered file fails
    writeFileSync(path.join(currentDaily, 'buttercheck.sqlite'), 'stray', { mode: 0o600 })
    const verifyStrayCurrent = spawnSync('node', [HOST_VERIFIER, 'daily-trada', currentDaily], { encoding: 'utf8' })
    assert.notEqual(verifyStrayCurrent.status, 0)
    rmSync(path.join(currentDaily, 'buttercheck.sqlite'))
    writeFileSync(path.join(currentDaily, 'label.sqlite'), 'tampered-label-data', { mode: 0o600 })
    const verifyTampered = spawnSync('node', [HOST_VERIFIER, 'daily-trada', currentDaily], { encoding: 'utf8' })
    assert.notEqual(verifyTampered.status, 0)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
