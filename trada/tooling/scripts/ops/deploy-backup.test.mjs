import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

import { createDeployBackup } from './deploy-backup.mjs'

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

test('deploy-backup creates verified v3 single-app SQLite backup compatible with verify-backup-manifest.mjs', async () => {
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
    assert.equal(res.manifest.schemaVersion, 3)
    assert.equal(res.manifest.artifacts.expenses.quickCheck, 'ok')
    assert.equal(statSync(path.join(res.backupDir, 'expenses.sqlite')).mode & 0o777, 0o600)

    const verify = spawnSync('node', [HOST_VERIFIER, 'trada', res.backupDir], { encoding: 'utf8' })
    assert.equal(verify.status, 0, verify.stderr)
    assert.match(verify.stdout, /verified\|trada\|.*\|app\|expenses\|clean\|app-scoped/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('deploy-backup creates verified v3 full unified backup accepted as unified-complete and rejects missing FormDesk as incomplete', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-backup-full-'))
  try {
    const requiredSqliteKeys = ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'buttercheck', 'label']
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
