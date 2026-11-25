import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { advance, prepare, prepareNext, readJournal, rebindScopedRelease, recovery } from './folio-read-model-cutover.mjs'
import { planReleaseRetention, recordCommittedRelease } from './folio-release-retention.mjs'
import { reconcileFolioRetentionAnchor } from './reconcile-folio-retention-anchor.mjs'

const scriptPath = fileURLToPath(new URL('./reconcile-folio-retention-anchor.mjs', import.meta.url))
const cutoverSource = fs.readFileSync(new URL('./folio-read-model-cutover.mjs', import.meta.url))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

function setupFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trada-reconcile-anchor-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const deployRoot = path.join(root, 'deploy')
  const releases = path.join(deployRoot, 'releases')
  const backups = path.join(deployRoot, 'backups')
  const stateDir = path.join(root, 'state')
  const journalFile = path.join(stateDir, 'pending.json')
  const guardFile = path.join(stateDir, 'guard.mjs')
  const sqlitePath = path.join(root, 'folio.sqlite')
  for (const dir of [releases, backups, stateDir]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(sqlitePath, 'synthetic-sqlite')
  fs.writeFileSync(guardFile, '// stale guard\n')

  let seq = 0
  const createRelease = (previousRoot, { scopedBackup = false } = {}) => {
    seq += 1
    const commit = seq.toString(16).padStart(40, '0')
    const id = `${commit.slice(0, 12)}-20261125T10000${seq}Z-100${seq}`
    const releasePath = path.join(releases, id)
    fs.mkdirSync(path.join(releasePath, 'trada/tooling/scripts/ops'), { recursive: true })
    fs.writeFileSync(path.join(releasePath, '.trada-release.json'), JSON.stringify({ source: { commit, dirty: false } }))
    fs.writeFileSync(path.join(releasePath, '.trada-retained-backend-roots'), previousRoot ? `${previousRoot}\n` : '')
    fs.writeFileSync(path.join(releasePath, '.trada-backends.json'), JSON.stringify({ schemaVersion: 1, backends: { folio: { root: releasePath } } }))
    fs.writeFileSync(path.join(releasePath, 'trada/tooling/scripts/ops/folio-read-model-cutover.mjs'), cutoverSource)
    const backupDir = path.join(backups, scopedBackup ? id : `${id}-quiesced`)
    fs.mkdirSync(backupDir, { recursive: true })
    const manifestPath = path.join(backupDir, 'backup-manifest.json')
    fs.writeFileSync(manifestPath, JSON.stringify({ operation: `${scopedBackup ? 'app-deploy' : 'full-deploy'}:${id}` }))
    return { id, commit, releasePath, manifestPath, backupDigest: hash(fs.readFileSync(manifestPath)) }
  }

  const setCurrent = (releasePath) => {
    const link = path.join(deployRoot, 'current')
    if (fs.existsSync(link)) fs.unlinkSync(link)
    fs.symlinkSync(releasePath, link)
  }

  const r1 = createRelease(null)
  const r2 = createRelease(r1.releasePath)
  const r3 = createRelease(r2.releasePath)
  const r4 = createRelease(r3.releasePath)

  const sourceIdentity = 'a'.repeat(64)
  prepare(journalFile, {
    releasePath: r1.releasePath,
    previousRelease: r1.releasePath,
    sqlitePath,
    commit: r1.commit,
    sourceIdentity,
    backupDigest: r1.backupDigest,
  })
  advance(journalFile, 'prepared', 'initializing')
  advance(journalFile, 'initializing', 'validating')
  advance(journalFile, 'validating', 'active')
  setCurrent(r1.releasePath)
  recordCommittedRelease(deployRoot, journalFile, r1.commit)

  prepareNext(journalFile, {
    releasePath: r2.releasePath,
    previousRelease: r1.releasePath,
    sqlitePath,
    commit: r2.commit,
    sourceIdentity,
    backupDigest: r2.backupDigest,
  }, r1.commit)
  advance(journalFile, 'prepared', 'initializing')
  advance(journalFile, 'initializing', 'validating')
  advance(journalFile, 'validating', 'active')
  setCurrent(r2.releasePath)
  recordCommittedRelease(deployRoot, journalFile, r2.commit)

  prepareNext(journalFile, {
    releasePath: r3.releasePath,
    previousRelease: r2.releasePath,
    sqlitePath,
    commit: r3.commit,
    sourceIdentity,
    backupDigest: r3.backupDigest,
  }, r2.commit)
  advance(journalFile, 'prepared', 'initializing')
  advance(journalFile, 'initializing', 'validating')
  advance(journalFile, 'validating', 'active')
  setCurrent(r3.releasePath)
  recordCommittedRelease(deployRoot, journalFile, r3.commit)

  // Mark r2 in previousBindings as an old historical recovery-required entry
  // and move current to r4 without updating pending.json (simulating anchor drift).
  const drifted = readJournal(journalFile)
  drifted.previousBindings.find((b) => b.releasePath === r2.releasePath).phase = 'recovery-required'
  fs.writeFileSync(journalFile, `${JSON.stringify(drifted, null, 2)}\n`)
  setCurrent(r4.releasePath)

  return { root, deployRoot, releases, backups, journalFile, guardFile, r1, r2, r3, r4, createRelease, setCurrent }
}

test('dry-run reports anchor drift and historical failures without mutating files', (t) => {
  const f = setupFixture(t)
  const beforeJournal = fs.readFileSync(f.journalFile, 'utf8')
  const beforeGuard = fs.readFileSync(f.guardFile, 'utf8')
  assert.throws(() => planReleaseRetention(f.deployRoot, f.journalFile, f.r4.commit), /committed current/)

  const plan = reconcileFolioRetentionAnchor({
    deployRoot: f.deployRoot,
    journalFile: f.journalFile,
    guardFile: f.guardFile,
    closeHistoricalFailures: true,
    apply: false,
  })
  assert.equal(plan.mode, 'dry-run')
  assert.equal(plan.anchorChanged, true)
  assert.equal(plan.commit, f.r4.commit)
  assert.equal(plan.closedHistoricalFailures.length, 1)
  assert.equal(plan.closedHistoricalFailures[0].releasePath, f.r2.releasePath)
  assert.equal(plan.guardSyncNeeded, true)
  assert.equal(fs.readFileSync(f.journalFile, 'utf8'), beforeJournal)
  assert.equal(fs.readFileSync(f.guardFile, 'utf8'), beforeGuard)
})

test('apply reconciles anchor, closes historical failures, syncs guard, and unblocks retention planning', (t) => {
  const f = setupFixture(t)
  const result = reconcileFolioRetentionAnchor({
    deployRoot: f.deployRoot,
    journalFile: f.journalFile,
    guardFile: f.guardFile,
    closeHistoricalFailures: true,
    apply: true,
  })
  assert.equal(result.mode, 'apply')
  assert.equal(result.anchorChanged, true)
  assert.equal(result.closedHistoricalFailures.length, 1)
  assert.deepEqual(result.retentionPlan.roots, [f.r1.releasePath, f.r2.releasePath])

  const updated = readJournal(f.journalFile)
  assert.equal(updated.commit, f.r4.commit)
  assert.equal(updated.releasePath, f.r4.releasePath)
  assert.equal(updated.previousRelease, f.r3.releasePath)
  assert.equal(updated.backupDigest, f.r4.backupDigest)
  assert.equal(updated.previousBindings.some((b) => b.phase === 'recovery-required'), false)
  assert.equal(fs.readFileSync(f.guardFile).equals(cutoverSource), true)

  // Re-running is idempotent and keeps retention planning clean.
  const second = spawnSync(process.execPath, [
    scriptPath,
    '--deploy-root', f.deployRoot,
    '--journal', f.journalFile,
    '--guard', f.guardFile,
    '--close-historical-failures',
    '--apply',
  ], { encoding: 'utf8' })
  assert.equal(second.status, 0, second.stderr)
  const secondResult = JSON.parse(second.stdout)
  assert.equal(secondResult.anchorChanged, false)
  assert.equal(secondResult.closedHistoricalFailures.length, 0)
  assert.equal(secondResult.guardSyncNeeded, false)
})

test('refuses to overwrite a valid scoped Folio release overlay in frontend-source.json', (t) => {
  const f = setupFixture(t)
  // Restore current to r3 and perform a valid scoped Folio release to r5
  f.setCurrent(f.r3.releasePath)
  const r5 = f.createRelease(f.r3.releasePath, { scopedBackup: true })
  const prev = readJournal(f.journalFile)
  rebindScopedRelease(f.journalFile, prev, r5.releasePath, r5.backupDigest)
  fs.writeFileSync(path.join(f.deployRoot, 'frontend-source.json'), JSON.stringify({
    schemaVersion: 2,
    runtimeCommit: f.r3.commit,
    runtimeRelease: f.r3.id,
    frontends: {},
    backends: { folio: { root: r5.releasePath, commit: r5.commit } },
    backendRollbacks: { folio: { root: f.r3.releasePath } },
  }))
  const before = fs.readFileSync(f.journalFile, 'utf8')
  assert.throws(() => reconcileFolioRetentionAnchor({
    deployRoot: f.deployRoot,
    journalFile: f.journalFile,
    guardFile: f.guardFile,
    closeHistoricalFailures: true,
    apply: true,
  }), /active scoped Folio overlay/)
  assert.equal(fs.readFileSync(f.journalFile, 'utf8'), before)
})

test('leaves journal and guard untouched when retention planning fails during apply', (t) => {
  const f = setupFixture(t)
  fs.unlinkSync(path.join(f.r4.releasePath, '.trada-retained-backend-roots'))
  const beforeJournal = fs.readFileSync(f.journalFile, 'utf8')
  const beforeGuard = fs.readFileSync(f.guardFile, 'utf8')
  assert.throws(() => reconcileFolioRetentionAnchor({
    deployRoot: f.deployRoot,
    journalFile: f.journalFile,
    guardFile: f.guardFile,
    closeHistoricalFailures: true,
    apply: true,
  }), /dependency inventory missing/)
  assert.equal(fs.readFileSync(f.journalFile, 'utf8'), beforeJournal)
  assert.equal(fs.readFileSync(f.guardFile, 'utf8'), beforeGuard)
})

test('rejects missing backup manifest or manifest from another release before mutating', (t) => {
  const f = setupFixture(t)
  const beforeJournal = fs.readFileSync(f.journalFile, 'utf8')
  // Passing a manifest from another release (r3) must be rejected
  assert.throws(() => reconcileFolioRetentionAnchor({
    deployRoot: f.deployRoot,
    journalFile: f.journalFile,
    backupManifest: f.r3.manifestPath,
    apply: true,
  }), /backup manifest must match current release backup path/)
  // Missing backup manifest for current release (r4) must be rejected
  fs.unlinkSync(f.r4.manifestPath)
  assert.throws(() => reconcileFolioRetentionAnchor({
    deployRoot: f.deployRoot,
    journalFile: f.journalFile,
    apply: true,
  }), /matching backup manifest for current release not found/)
  assert.equal(fs.readFileSync(f.journalFile, 'utf8'), beforeJournal)
})

test('refuses to reconcile when journal is not active, lock is held, or pending recovery markers exist', (t) => {
  const f = setupFixture(t)
  fs.writeFileSync(path.join(f.deployRoot, 'app-pending'), '{}')
  assert.throws(() => reconcileFolioRetentionAnchor({
    deployRoot: f.deployRoot,
    journalFile: f.journalFile,
    apply: true,
  }), /pending recovery marker/)
  fs.unlinkSync(path.join(f.deployRoot, 'app-pending'))

  const lock = `${f.journalFile}.lock`
  fs.mkdirSync(lock)
  try {
    assert.throws(() => reconcileFolioRetentionAnchor({
      deployRoot: f.deployRoot,
      journalFile: f.journalFile,
      apply: true,
    }), /EEXIST/)
  } finally {
    fs.rmdirSync(lock)
  }

  recovery(f.journalFile)
  assert.throws(() => reconcileFolioRetentionAnchor({
    deployRoot: f.deployRoot,
    journalFile: f.journalFile,
    apply: true,
  }), /journal phase must be active/)
})
