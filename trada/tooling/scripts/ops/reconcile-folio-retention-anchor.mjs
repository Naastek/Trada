#!/usr/bin/env node
// On-demand ops reconciliation tool: aligns an active Folio cutover journal
// anchor to the committed `current` release and optionally closes confirmed
// historical `recovery-required` bindings in `previousBindings` so daily
// retention (`folio-release-retention.mjs` / `trada-release-references.py`)
// can verify the live anchor and retire unreferenced releases.
//
// Retirement condition: delete this script and its test once historical anchor
// drift and legacy `recovery-required` closures are finished and no longer needed.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertStart, canonicalPath, readJournal, releaseIdentity } from './folio-read-model-cutover.mjs'
import { planReleaseRetention } from './folio-release-retention.mjs'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const present = (file) => {
  try {
    fs.lstatSync(file)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
const check = (ok, message) => {
  if (!ok) throw new Error(`Folio retention anchor reconcile: ${message}`)
}
const syncFd = (target) => {
  const fd = fs.openSync(target, 'r')
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function writeTempFile(file, content, mode = 0o644) {
  const temporary = `${file}.${randomUUID()}.tmp`
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600)
  try {
    fs.writeFileSync(fd, content)
    fs.fchmodSync(fd, mode)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  return temporary
}

function atomicWrite(file, content, mode = 0o644) {
  const temporary = writeTempFile(file, content, mode)
  try {
    fs.renameSync(temporary, file)
    syncFd(path.dirname(file))
  } catch (error) {
    try { fs.unlinkSync(temporary) } catch { /* ignore */ }
    throw error
  }
}

function readRegularJson(file, label) {
  const stat = fs.lstatSync(file)
  check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && fs.realpathSync(file) === file, `unsafe ${label}`)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function expectedBackupManifestPath(deployRoot, releaseRoot, scopedBackup) {
  return path.join(deployRoot, 'backups', path.basename(releaseRoot) + (scopedBackup ? '' : '-quiesced'), 'backup-manifest.json')
}

function resolveBackupBinding(deployRoot, current, backupManifest) {
  const quiesced = expectedBackupManifestPath(deployRoot, current, false)
  const scoped = expectedBackupManifestPath(deployRoot, current, true)
  if (backupManifest) {
    const manifest = canonicalPath(backupManifest)
    check(manifest === quiesced || manifest === scoped, 'backup manifest must match current release backup path')
    const stat = fs.lstatSync(manifest)
    check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'backup manifest must be a regular file')
    return { backupDigest: hash(fs.readFileSync(manifest)), scopedBackup: manifest === scoped, backupManifest: manifest }
  }
  for (const [candidate, isScoped] of [[quiesced, false], [scoped, true]]) {
    if (!present(candidate)) continue
    const stat = fs.lstatSync(candidate)
    check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'backup manifest must be a regular file')
    return { backupDigest: hash(fs.readFileSync(candidate)), scopedBackup: isScoped, backupManifest: candidate }
  }
  throw new Error('Folio retention anchor reconcile: matching backup manifest for current release not found')
}

function verifyDownstreamBackupBinding(deployRoot, releaseRoot, journal) {
  const manifest = expectedBackupManifestPath(deployRoot, releaseRoot, Boolean(journal.scopedBackup))
  check(present(manifest), 'expected backup manifest missing for journal binding')
  const stat = fs.lstatSync(manifest)
  check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && fs.realpathSync(manifest) === manifest, 'unsafe backup manifest')
  check(hash(fs.readFileSync(manifest)) === journal.backupDigest, 'backup manifest digest mismatch')
}

function assertNoScopedFolioOverlay(deployRoot, current, currentCommit) {
  const overlayFile = path.join(deployRoot, 'frontend-source.json')
  if (present(overlayFile)) {
    const overlay = readRegularJson(overlayFile, 'frontend-source.json')
    const scopedFolio = overlay.backends?.folio
    if (scopedFolio && typeof scopedFolio.root === 'string' && scopedFolio.root !== current) {
      throw new Error(`Folio retention anchor reconcile: active scoped Folio overlay in frontend-source.json binds ${scopedFolio.root}; refusing to overwrite with full current`)
    }
    if (overlay.runtimeRelease && overlay.runtimeRelease !== path.basename(current)) {
      throw new Error('Folio retention anchor reconcile: frontend-source.json runtimeRelease differs from current')
    }
    if (overlay.runtimeCommit && overlay.runtimeCommit !== currentCommit) {
      throw new Error('Folio retention anchor reconcile: frontend-source.json runtimeCommit differs from current')
    }
  }
  const baselineFile = path.join(current, '.trada-backends.json')
  if (present(baselineFile)) {
    const baseline = readRegularJson(baselineFile, 'backend baseline')
    const folioEntry = baseline.backends?.folio
    if (folioEntry && typeof folioEntry.root === 'string' && folioEntry.root !== current) {
      throw new Error(`Folio retention anchor reconcile: current backend baseline binds folio to ${folioEntry.root} rather than current`)
    }
  }
}

function evaluateAndOptionallyApply({
  deployRoot,
  journalFile,
  guardFile,
  backupManifest,
  closeHistoricalFailures,
  apply,
  now,
}) {
  const releasesDir = path.join(deployRoot, 'releases')
  check(fs.lstatSync(releasesDir).isDirectory() && fs.realpathSync(releasesDir) === releasesDir, 'unsafe releases directory')
  for (const name of ['app-pending', 'frontend-pending', 'stoka-retirement-pending.json', 'folio-v2-pending.json']) {
    check(!present(path.join(deployRoot, name)), `pending recovery marker present: ${name}`)
  }
  const current = fs.realpathSync(path.join(deployRoot, 'current'))
  check(path.dirname(current) === releasesDir && fs.lstatSync(current).isDirectory(), 'current is outside releases')
  const { commit: currentCommit } = releaseIdentity(current)

  assertNoScopedFolioOverlay(deployRoot, current, currentCommit)

  const journal = readJournal(journalFile)
  check(journal.phase === 'active', `journal phase must be active (got ${journal.phase})`)

  const next = structuredClone(journal)
  const timestamp = now()
  let anchorChanged = false
  const closedHistoricalFailures = []

  if (next.releasePath !== current || next.commit !== currentCommit) {
    const { backupDigest, scopedBackup } = resolveBackupBinding(deployRoot, current, backupManifest)
    const archived = {
      commit: next.commit,
      releasePath: next.releasePath,
      sourceIdentity: next.sourceIdentity,
      sqlitePath: next.sqlitePath,
      backupDigest: next.backupDigest,
    }
    next.previousBindings = [...(next.previousBindings ?? []), archived]
    if (next.releasePath !== current && present(next.releasePath) && fs.lstatSync(next.releasePath).isDirectory()) {
      next.previousRelease = next.releasePath
    } else if (!next.previousRelease || !present(next.previousRelease) || !fs.lstatSync(next.previousRelease).isDirectory()) {
      const fallbackPrevious = fs.readdirSync(releasesDir)
        .map((entry) => path.join(releasesDir, entry))
        .filter((candidate) => candidate !== current && present(candidate) && fs.lstatSync(candidate).isDirectory())
        .sort((a, b) => fs.lstatSync(b).mtimeMs - fs.lstatSync(a).mtimeMs)[0]
      if (fallbackPrevious) next.previousRelease = fallbackPrevious
    }
    next.releasePath = current
    next.commit = currentCommit
    next.backupDigest = backupDigest
    if (scopedBackup) next.scopedBackup = true
    else delete next.scopedBackup
    next.reconciledAt = timestamp
    anchorChanged = true
  } else {
    verifyDownstreamBackupBinding(deployRoot, current, next)
  }

  if (closeHistoricalFailures && Array.isArray(next.previousBindings)) {
    next.previousBindings = next.previousBindings.map((binding) => {
      if (binding?.phase !== 'recovery-required') return binding
      const closed = { ...binding, closedAt: timestamp }
      delete closed.phase
      closedHistoricalFailures.push({ commit: binding.commit, releasePath: binding.releasePath })
      return closed
    })
  }

  let guardSyncNeeded = false
  let candidateGuardPath = null
  if (guardFile) {
    check(path.isAbsolute(guardFile) && fs.realpathSync(path.dirname(guardFile)) === path.dirname(guardFile), 'unsafe guardFile')
    candidateGuardPath = path.join(current, 'trada/tooling/scripts/ops/folio-read-model-cutover.mjs')
    check(present(candidateGuardPath) && fs.lstatSync(candidateGuardPath).isFile(), 'candidate cutover guard missing in current release')
    if (!present(guardFile)) {
      guardSyncNeeded = true
    } else {
      const guardStat = fs.lstatSync(guardFile)
      check(guardStat.isFile() && !guardStat.isSymbolicLink() && guardStat.nlink === 1, 'unsafe existing guardFile')
      guardSyncNeeded = hash(fs.readFileSync(guardFile)) !== hash(fs.readFileSync(candidateGuardPath))
    }
  }

  const changed = anchorChanged || closedHistoricalFailures.length > 0
  let retentionPlan = null
  if (apply) {
    // Stage and validate the exact candidate journal before replacing live files,
    // so any retention/backup/start verification failure leaves disk untouched.
    const stagedJournal = writeTempFile(journalFile, `${JSON.stringify(next, null, 2)}\n`, 0o644)
    try {
      const verified = readJournal(stagedJournal)
      verifyDownstreamBackupBinding(deployRoot, current, verified)
      assertStart(stagedJournal, {
        mode: verified.runtimeMode ?? 'read-model',
        releasePath: current,
        commit: currentCommit,
        sqlitePath: verified.sqlitePath,
        sourceIdentity: verified.sourceIdentity,
      })
      retentionPlan = planReleaseRetention(deployRoot, stagedJournal, currentCommit)
      if (changed) {
        fs.renameSync(stagedJournal, journalFile)
        syncFd(path.dirname(journalFile))
      } else {
        fs.unlinkSync(stagedJournal)
      }
      if (guardSyncNeeded && guardFile && candidateGuardPath) {
        atomicWrite(guardFile, fs.readFileSync(candidateGuardPath), 0o644)
      }
    } catch (error) {
      try {
        if (present(stagedJournal)) fs.unlinkSync(stagedJournal)
      } catch { /* ignore */ }
      throw error
    }
  }

  return {
    mode: apply ? 'apply' : 'dry-run',
    deployRoot,
    journalFile,
    current,
    commit: currentCommit,
    anchorChanged,
    previousAnchor: { commit: journal.commit, releasePath: journal.releasePath },
    closedHistoricalFailures,
    guardSyncNeeded,
    retentionPlan,
  }
}

export function reconcileFolioRetentionAnchor({
  deployRoot,
  journalFile,
  guardFile = null,
  backupManifest = null,
  closeHistoricalFailures = false,
  apply = false,
  now = () => new Date().toISOString(),
}) {
  check(typeof deployRoot === 'string' && path.isAbsolute(deployRoot), 'absolute deployRoot required')
  check(typeof journalFile === 'string' && path.isAbsolute(journalFile), 'absolute journalFile required')
  const canonicalDeployRoot = canonicalPath(deployRoot)
  check(canonicalDeployRoot === deployRoot && fs.lstatSync(deployRoot).isDirectory(), 'unsafe deployRoot')
  const journalParent = path.dirname(journalFile)
  check(fs.realpathSync(journalParent) === journalParent, 'journal must use real absolute parent')

  if (!apply) {
    return evaluateAndOptionallyApply({
      deployRoot,
      journalFile,
      guardFile,
      backupManifest,
      closeHistoricalFailures,
      apply: false,
      now,
    })
  }

  // Acquire the cutover journal lock BEFORE reading/validating/writing to prevent
  // TOCTOU races with concurrent deployments or recovery transitions.
  const lock = `${journalFile}.lock`
  fs.mkdirSync(lock, { mode: 0o700 })
  try {
    return evaluateAndOptionallyApply({
      deployRoot,
      journalFile,
      guardFile,
      backupManifest,
      closeHistoricalFailures,
      apply: true,
      now,
    })
  } finally {
    fs.rmdirSync(lock)
  }
}

function parseArgs(argv) {
  const options = {
    deployRoot: '/opt/trada/.trada-deploy',
    journalFile: '/var/lib/trada-folio-cutover/pending.json',
    guardFile: null,
    backupManifest: null,
    closeHistoricalFailures: false,
    apply: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--apply') options.apply = true
    else if (arg === '--dry-run') options.apply = false
    else if (arg === '--close-historical-failures') options.closeHistoricalFailures = true
    else if (arg === '--deploy-root' && argv[i + 1]) options.deployRoot = argv[++i]
    else if (arg === '--journal' && argv[i + 1]) options.journalFile = argv[++i]
    else if (arg === '--guard' && argv[i + 1]) options.guardFile = argv[++i]
    else if (arg === '--backup-manifest' && argv[i + 1]) options.backupManifest = argv[++i]
    else throw new Error(`Unknown or incomplete argument: ${arg}`)
  }
  return options
}

function runUnderDeployLockIfAvailable(options, rawArgv) {
  if (!options.apply || process.env.TRADA_RECONCILE_DEPLOY_LOCK_HELD === '1') return null
  const deployLock = path.join(options.deployRoot, 'deploy.lock')
  if (!present(options.deployRoot) || !fs.lstatSync(options.deployRoot).isDirectory()) return null
  const probe = spawnSync('flock', ['-n', deployLock, process.execPath, fileURLToPath(import.meta.url), ...rawArgv], {
    env: { ...process.env, TRADA_RECONCILE_DEPLOY_LOCK_HELD: '1' },
    encoding: 'utf8',
  })
  if (probe.error && probe.error.code === 'ENOENT') return null
  if (probe.stdout) process.stdout.write(probe.stdout)
  if (probe.stderr) process.stderr.write(probe.stderr)
  process.exitCode = probe.status ?? 1
  return true
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const rawArgv = process.argv.slice(2)
    const options = parseArgs(rawArgv)
    if (!runUnderDeployLockIfAvailable(options, rawArgv)) {
      const result = reconcileFolioRetentionAnchor(options)
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}
