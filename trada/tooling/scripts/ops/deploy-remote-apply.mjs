#!/usr/bin/env node
/**
 * Remote deployment applicator executed on the production host under flock(deploy.lock).
 * Enforces all 6 safety bottom lines:
 *  1. Optimistic stale-plan verification under deploy.lock before any mutation
 *  2. Stoka PostgreSQL advisory lock (fail-closed) held across backup and restart window
 *  3. 503 maintenance gate ONLY for --full or --confirm-risky-change migrations;
 *     pre-switch backup failure cleanly restores original Nginx config
 *  4. Strict N-1 frontend own-asset carryover (no unbounded multi-version accumulation)
 *  5. Unified systemd WorkingDirectory switch + live PID/cwd identity verification
 *  6. Public verification BEFORE committing current/state.json; auto-rollback on
 *     non-migration failure, re-enable 503 maintenance gate on migration failure
 */
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createDeployBackup } from './deploy-backup.mjs'
import { preparePublicStatic } from './public-static-files.mjs'
import { verifyPreservedNonTradaLocations } from './verify-preserved-nginx-locations.mjs'

export const SYSTEMD_SERVICES = Object.freeze({
  passauth: { unit: 'passauth.service', port: 5176, subdir: '' },
  formdesk: { unit: 'formdesk.service', port: 8791, subdir: '' },
  stoka: { unit: 'trada-stoka.service', port: 3000, subdir: 'backend/apps/stoka' },
  seal: { unit: 'seal.service', port: 8792, subdir: '' },
  expenses: { unit: 'expenses.service', port: 8794, subdir: '' },
  richer: { unit: 'trada-richer.service', port: 8795, subdir: 'backend/apps/richer' },
  calculator: { unit: 'calculator.service', port: 8796, subdir: '' },
  folio: { unit: 'trada-folio.service', port: 8797, subdir: '' },
  label: { unit: 'trada-label.service', port: 8799, subdir: '' },
  pacta: { unit: 'trada-pacta.service', port: 8800, subdir: '' },
})

export const ALL_APP_KEYS = Object.freeze(Object.keys(SYSTEMD_SERVICES))
export const STOKA_AUTOMATIC_BACKUP_LOCK_KEY = 821074001
export const STOKA_RESTORE_MAINTENANCE_LOCK_KEY = 821074002

export function protectedApiPath(appKey) {
  if (appKey === 'stoka') return '/trada/stoka/api/me'
  if (appKey === 'expenses') return '/trada/expenses/api/rules/state'
  if (appKey === 'passauth') return '/trada/passauth/api/passauth/accounts'
  return `/trada/${appKey}/api/bootstrap`
}

export function defaultWebRoots(env = {}) {
  const stokaParent = env.TRADA_STOKA_STATIC_PARENT || '/var/www/stoka-static'
  return {
    passauth: env.TRADA_PASSAUTH_WEB_ROOT || '/var/www/passauth',
    selector: env.TRADA_SELECTOR_WEB_ROOT || '/var/www/trada-selector/current',
    formdesk: env.TRADA_FORMDESK_WEB_ROOT || '/var/www/formdesk',
    stoka: path.join(stokaParent, 'live'),
    seal: env.TRADA_SEAL_WEB_ROOT || '/var/www/seal',
    expenses: env.TRADA_EXPENSES_WEB_ROOT || '/var/www/expenses',
    richer: env.TRADA_RICHER_WEB_ROOT || '/var/www/richer',
    calculator: env.TRADA_CALCULATOR_WEB_ROOT || '/var/www/calculator',
    folio: env.TRADA_FOLIO_WEB_ROOT || '/var/www/folio',
    label: env.TRADA_LABEL_WEB_ROOT || '/var/www/label',
    pacta: env.TRADA_PACTA_WEB_ROOT || '/var/www/pacta',
  }
}

function runCmd(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options })
  if (result.error) throw new Error(`${cmd} failed: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${result.status}): ${String(result.stderr || result.stdout).trim()}`)
  }
  return result
}

function sha256Buffer(buffer) {
  return `sha256:${createHash('sha256').update(buffer).digest('hex')}`
}

function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath))
}

function writeAtomicJson(targetPath, payload, mode = 0o644) {
  const tmpPath = `${targetPath}.tmp-${process.pid}`
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode })
  chmodSync(tmpPath, mode)
  renameSync(tmpPath, targetPath)
}

function readExistingState(deployRoot) {
  const statePath = path.join(deployRoot, 'state.json')
  if (existsSync(statePath)) {
    return JSON.parse(readFileSync(statePath, 'utf8'))
  }
  return {
    schemaVersion: 1,
    updatedAt: null,
    currentRelease: null,
    previousRelease: null,
    fullBaselineCommit: null,
    nginxHash: null,
    apps: {},
  }
}

function readOwnAssetsIndex(deployRoot) {
  const p = path.join(deployRoot, 'frontend-own-assets.json')
  if (!existsSync(p)) return {}
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function listStageOwnAssets(stageDir) {
  const assetsDir = path.join(stageDir, 'assets')
  if (!existsSync(assetsDir) || !lstatSync(assetsDir).isDirectory()) return []
  return readdirSync(assetsDir, { withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => e.name)
    .sort()
}

/**
 * Under deploy.lock, verify that production state & maintenance gate have not drifted
 * since the local plan was computed. Prevents concurrent/stale plans from overwriting newer deploys.
 */
export function assertExpectedProductionState({
  deployRoot,
  expectedState,
  frontendApps = [],
  backendApps = [],
  nginxSitesEnabledDir = '/etc/nginx/sites-enabled',
}) {
  if (!expectedState) return

  if (nginxSitesEnabledDir && existsSync(nginxSitesEnabledDir)) {
    for (const name of readdirSync(nginxSitesEnabledDir)) {
      const full = path.join(nginxSitesEnabledDir, name)
      try {
        if (!statSync(full).isFile()) continue
        const text = readFileSync(full, 'utf8')
        if (text.includes('TRADA_MAINTENANCE_GATE')) {
          throw new Error(`Stale deploy plan: active TRADA_MAINTENANCE_GATE present in ${full}; resolve maintenance state before deploying`)
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Stale deploy plan:')) throw error
      }
    }
  }

  const statePath = path.join(deployRoot, 'state.json')
  const liveSource = existsSync(statePath) ? 'state.json' : 'legacy'
  if (expectedState.stateSource && liveSource !== expectedState.stateSource) {
    throw new Error(`Stale deploy plan: production state source changed (${expectedState.stateSource} -> ${liveSource}); re-run npm run deploy:plan`)
  }

  if (liveSource === 'state.json') {
    const live = JSON.parse(readFileSync(statePath, 'utf8'))
    if (expectedState.currentRelease && live.currentRelease !== expectedState.currentRelease) {
      throw new Error(`Stale deploy plan: currentRelease changed (${expectedState.currentRelease} -> ${live.currentRelease}); re-run npm run deploy:plan`)
    }
    if (expectedState.fullBaselineCommit && live.fullBaselineCommit !== expectedState.fullBaselineCommit) {
      throw new Error(`Stale deploy plan: fullBaselineCommit changed (${expectedState.fullBaselineCommit} -> ${live.fullBaselineCommit}); re-run npm run deploy:plan`)
    }
    for (const appKey of frontendApps) {
      const expectedCommit = expectedState.apps?.[appKey]?.frontendCommit || expectedState.fullBaselineCommit
      const liveCommit = live.apps?.[appKey]?.frontendCommit || live.fullBaselineCommit
      if (expectedCommit && liveCommit !== expectedCommit) {
        throw new Error(`Stale deploy plan: ${appKey} frontendCommit changed (${expectedCommit} -> ${liveCommit}); re-run npm run deploy:plan`)
      }
    }
    for (const appKey of backendApps) {
      const expectedCommit = expectedState.apps?.[appKey]?.backendCommit || expectedState.fullBaselineCommit
      const liveCommit = live.apps?.[appKey]?.backendCommit || live.fullBaselineCommit
      if (expectedCommit && liveCommit !== expectedCommit) {
        throw new Error(`Stale deploy plan: ${appKey} backendCommit changed (${expectedCommit} -> ${liveCommit}); re-run npm run deploy:plan`)
      }
    }
  } else {
    const currentLink = path.join(deployRoot, 'current')
    let liveBaselineCommit = null
    if (existsSync(currentLink)) {
      const realCurrent = realpathSync(currentLink)
      const liveRelease = path.basename(realCurrent)
      if (expectedState.currentRelease && liveRelease !== expectedState.currentRelease) {
        throw new Error(`Stale deploy plan: legacy current release changed (${expectedState.currentRelease} -> ${liveRelease}); re-run npm run deploy:plan`)
      }
      const metaPath = path.join(realCurrent, '.trada-release.json')
      if (existsSync(metaPath)) {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
        liveBaselineCommit = meta?.source?.commit || null
        if (expectedState.fullBaselineCommit && liveBaselineCommit && liveBaselineCommit !== expectedState.fullBaselineCommit) {
          throw new Error(`Stale deploy plan: legacy release commit changed (${expectedState.fullBaselineCommit} -> ${liveBaselineCommit}); re-run npm run deploy:plan`)
        }
      }
    }
    const legacyOverlayPath = path.join(deployRoot, 'frontend-source.json')
    const liveLegacyApps = {}
    if (existsSync(legacyOverlayPath)) {
      const overlay = JSON.parse(readFileSync(legacyOverlayPath, 'utf8'))
      for (const [k, entry] of Object.entries(overlay.frontends || {})) {
        if (entry?.commit) liveLegacyApps[k] = { ...(liveLegacyApps[k] || {}), frontendCommit: entry.commit }
      }
      for (const [k, entry] of Object.entries(overlay.backends || {})) {
        if (entry?.commit) liveLegacyApps[k] = { ...(liveLegacyApps[k] || {}), backendCommit: entry.commit }
      }
    }
    for (const appKey of frontendApps) {
      const expectedCommit = expectedState.apps?.[appKey]?.frontendCommit || expectedState.fullBaselineCommit
      const liveCommit = liveLegacyApps[appKey]?.frontendCommit || liveBaselineCommit
      if (expectedCommit && liveCommit && liveCommit !== expectedCommit) {
        throw new Error(`Stale deploy plan: legacy ${appKey} frontendCommit changed (${expectedCommit} -> ${liveCommit}); re-run npm run deploy:plan`)
      }
    }
    for (const appKey of backendApps) {
      const expectedCommit = expectedState.apps?.[appKey]?.backendCommit || expectedState.fullBaselineCommit
      const liveCommit = liveLegacyApps[appKey]?.backendCommit || liveBaselineCommit
      if (expectedCommit && liveCommit && liveCommit !== expectedCommit) {
        throw new Error(`Stale deploy plan: legacy ${appKey} backendCommit changed (${expectedCommit} -> ${liveCommit}); re-run npm run deploy:plan`)
      }
    }
  }
}

/**
 * Copy ONLY the immediately previous build's own hashed assets (N-1) into stageDir/assets
 * so active tabs never hit 404 while N-2 and older assets are naturally evicted.
 */
export function carryOverPreviousAssets(liveDir, stageDir, previousOwnAssets = null) {
  const prevAssets = path.join(liveDir, 'assets')
  const nextAssets = path.join(stageDir, 'assets')
  if (!existsSync(prevAssets) || !lstatSync(prevAssets).isDirectory()) return 0
  mkdirSync(nextAssets, { recursive: true })
  const candidates = Array.isArray(previousOwnAssets)
    ? previousOwnAssets
    : readdirSync(prevAssets, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name)
  let copied = 0
  for (const name of candidates) {
    if (!name || path.basename(name) !== name) continue
    const src = path.join(prevAssets, name)
    const dest = path.join(nextAssets, name)
    if (!existsSync(src) || existsSync(dest) || !lstatSync(src).isFile()) continue
    cpSync(src, dest)
    copied += 1
  }
  return copied
}

export function swapFrontendDirectory({ liveDir, stageDir, releaseId, label, previousOwnAssets = null }) {
  const parentDir = path.dirname(liveDir)
  const baseName = path.basename(liveDir)
  mkdirSync(parentDir, { recursive: true })
  const backupDir = path.join(parentDir, `.${label || baseName}.frontend-previous-${releaseId}`)
  if (existsSync(backupDir)) rmSync(backupDir, { recursive: true, force: true })

  const realStage = realpathSync(stageDir)
  const ownAssets = listStageOwnAssets(realStage)
  if (existsSync(liveDir)) {
    carryOverPreviousAssets(liveDir, realStage, previousOwnAssets)
  }
  preparePublicStatic(realStage)

  const hadLive = existsSync(liveDir)
  if (hadLive) {
    renameSync(liveDir, backupDir)
  }
  try {
    renameSync(realStage, liveDir)
  } catch (error) {
    if (error?.code === 'EXDEV') {
      const sameFsStage = path.join(parentDir, `.${label || baseName}.frontend-stage-${releaseId}`)
      rmSync(sameFsStage, { recursive: true, force: true })
      cpSync(realStage, sameFsStage, { recursive: true })
      preparePublicStatic(realpathSync(sameFsStage))
      renameSync(sameFsStage, liveDir)
    } else {
      if (hadLive && !existsSync(liveDir) && existsSync(backupDir)) {
        renameSync(backupDir, liveDir)
      }
      throw error
    }
  }

  const prefix = `.${label || baseName}.frontend-previous-`
  for (const name of readdirSync(parentDir)) {
    if (name.startsWith(prefix) && path.join(parentDir, name) !== backupDir) {
      rmSync(path.join(parentDir, name), { recursive: true, force: true })
    }
  }

  return { liveDir, backupDir, hadLive, label: label || baseName, ownAssets }
}

export function rollbackFrontendSwaps(swaps) {
  for (const swap of [...swaps].reverse()) {
    try {
      if (swap.hadLive && existsSync(swap.backupDir)) {
        const failedDir = `${swap.liveDir}.failed-${process.pid}`
        if (existsSync(swap.liveDir)) renameSync(swap.liveDir, failedDir)
        renameSync(swap.backupDir, swap.liveDir)
        rmSync(failedDir, { recursive: true, force: true })
      }
    } catch {
      // Best-effort rollback of remaining swaps
    }
  }
}

export function ensureAndLinkDeps({
  deployRoot,
  releaseDir,
  lockHash,
  workspaceRelPaths = [],
  runNpmCi = null,
}) {
  const depsRoot = path.join(deployRoot, 'deps')
  mkdirSync(depsRoot, { recursive: true })
  const cacheDir = path.join(depsRoot, lockHash)
  const cacheNodeModules = path.join(cacheDir, 'node_modules')
  const cacheHit = existsSync(cacheNodeModules)

  if (!cacheHit) {
    const stageDir = path.join(depsRoot, `.stage-${lockHash}-${process.pid}`)
    rmSync(stageDir, { recursive: true, force: true })
    mkdirSync(stageDir, { recursive: true })
    cpSync(path.join(releaseDir, 'package.json'), path.join(stageDir, 'package.json'))
    cpSync(path.join(releaseDir, 'package-lock.json'), path.join(stageDir, 'package-lock.json'))
    for (const rel of workspaceRelPaths) {
      const srcPkg = path.join(releaseDir, rel, 'package.json')
      if (!existsSync(srcPkg)) continue
      mkdirSync(path.join(stageDir, rel), { recursive: true })
      cpSync(srcPkg, path.join(stageDir, rel, 'package.json'))
    }
    try {
      if (runNpmCi) {
        runNpmCi(stageDir)
      } else if (typeof process.getuid === 'function' && process.getuid() === 0) {
        runCmd('chown', ['-R', 'ubuntu:ubuntu', stageDir])
        runCmd('sudo', ['-u', 'ubuntu', '-H', 'npm', 'ci', '--omit=dev', '--prefer-offline', '--no-audit', '--no-fund'], {
          cwd: stageDir,
          env: { ...process.env, NODE_ENV: 'production' },
        })
      } else {
        runCmd('npm', ['ci', '--omit=dev', '--prefer-offline', '--no-audit', '--no-fund'], {
          cwd: stageDir,
          env: { ...process.env, NODE_ENV: 'production' },
        })
      }
      renameSync(stageDir, cacheDir)
    } catch (error) {
      rmSync(stageDir, { recursive: true, force: true })
      throw error
    }
  }

  const releaseNodeModules = path.join(releaseDir, 'node_modules')
  rmSync(releaseNodeModules, { recursive: true, force: true })
  mkdirSync(releaseNodeModules, { recursive: true })

  for (const entry of readdirSync(cacheNodeModules)) {
    if (entry === '@trada') continue
    symlinkSync(path.join(cacheNodeModules, entry), path.join(releaseNodeModules, entry))
  }

  const cachedTradaScope = path.join(cacheNodeModules, '@trada')
  if (existsSync(cachedTradaScope)) {
    const releaseTradaScope = path.join(releaseNodeModules, '@trada')
    mkdirSync(releaseTradaScope, { recursive: true })
    for (const name of readdirSync(cachedTradaScope)) {
      const cachedEntry = path.join(cachedTradaScope, name)
      const stat = lstatSync(cachedEntry)
      if (stat.isSymbolicLink()) {
        symlinkSync(readlinkSync(cachedEntry), path.join(releaseTradaScope, name))
      } else {
        symlinkSync(cachedEntry, path.join(releaseTradaScope, name))
      }
    }
  }

  for (const rel of workspaceRelPaths) {
    const nestedCache = path.join(cacheDir, rel, 'node_modules')
    if (existsSync(nestedCache)) {
      const nestedDest = path.join(releaseDir, rel, 'node_modules')
      rmSync(nestedDest, { recursive: true, force: true })
      mkdirSync(path.dirname(nestedDest), { recursive: true })
      symlinkSync(nestedCache, nestedDest)
    }
  }

  const cacheEntries = readdirSync(depsRoot, { withFileTypes: true })
    .filter(e => e.isDirectory() && !e.name.startsWith('.') && e.name !== lockHash)
    .map(e => ({ name: e.name, mtime: statSync(path.join(depsRoot, e.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
  for (const stale of cacheEntries.slice(1)) {
    rmSync(path.join(depsRoot, stale.name), { recursive: true, force: true })
  }

  return { cacheHit, cacheDir }
}

export function updateSystemdWorkingDir(unitPath, targetReleaseDir, subdir = '') {
  if (!existsSync(unitPath)) {
    throw new Error(`Systemd unit file not found: ${unitPath}`)
  }
  const content = readFileSync(unitPath, 'utf8')
  const match = /^WorkingDirectory=(.+)$/m.exec(content)
  if (!match) {
    throw new Error(`Systemd unit missing WorkingDirectory: ${unitPath}`)
  }
  const previousDir = match[1].trim()
  const nextDir = subdir ? path.join(targetReleaseDir, subdir) : targetReleaseDir
  if (previousDir !== nextDir) {
    const updated = content.replace(/^WorkingDirectory=.+$/m, `WorkingDirectory=${nextDir}`)
    const tmpPath = `${unitPath}.tmp-${process.pid}`
    writeFileSync(tmpPath, updated, { mode: 0o644 })
    renameSync(tmpPath, unitPath)
  }
  return { unitPath, previousDir, nextDir }
}

export function restoreSystemdWorkingDir({ unitPath, previousDir }) {
  const content = readFileSync(unitPath, 'utf8')
  const updated = content.replace(/^WorkingDirectory=.+$/m, `WorkingDirectory=${previousDir}`)
  const tmpPath = `${unitPath}.tmp-${process.pid}`
  writeFileSync(tmpPath, updated, { mode: 0o644 })
  renameSync(tmpPath, unitPath)
}

/**
 * Acquire Stoka's PostgreSQL advisory locks (legacy restore, active restore maintenance barrier
 * 821074002, and automatic backup 821074001) in a dedicated psql session held across the backup
 * and Stoka restart window. Fails closed if busy, unreachable, or if the lock session drops.
 */
export function acquireStokaAdvisoryLock(pgContainer = 'richer-postgres-1', timeoutMs = 10000, { spawnImpl = spawn } = {}) {
  return new Promise((resolveLock, rejectLock) => {
    const child = spawnImpl(
      'docker',
      [
        'exec', '-i', pgContainer, 'sh', '-c',
        'psql -v ON_ERROR_STOP=1 -tA -U "${POSTGRES_USER:-richer_app}" -d "${POSTGRES_DB:-richer}"',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    )

    let settled = false
    let alive = false
    let releasing = false
    let lostReason = null
    let stdoutBuf = ''
    let stderrBuf = ''

    const failClosed = (message) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      rejectLock(new Error(message))
    }

    const timer = setTimeout(() => {
      failClosed(`Stoka advisory lock acquisition timed out after ${timeoutMs}ms (fail-closed)`)
    }, timeoutMs)

    child.on('error', (err) => {
      if (!settled) failClosed(`Stoka advisory lock process error: ${err.message}`)
      else if (!releasing) { alive = false; lostReason = `process error: ${err.message}` }
    })
    child.stderr.on('data', (chunk) => { stderrBuf += chunk.toString() })
    child.on('close', (code, signal) => {
      if (!settled) {
        failClosed(`Stoka advisory lock psql exited (${code}): ${stderrBuf.trim() || 'indeterminate lock state'}`)
      } else if (!releasing) {
        alive = false
        lostReason = `psql session exited unexpectedly (code=${code}, signal=${signal || 'none'}): ${stderrBuf.trim() || 'connection lost'}`
      }
    })
    child.stdout.on('data', (chunk) => {
      if (settled) return
      stdoutBuf += chunk.toString()
      const line = stdoutBuf.split(/\r?\n/)[0]?.trim()
      if (!line) return
      settled = true
      clearTimeout(timer)
      if (line === 'LOCKED') {
        alive = true
        resolveLock({
          assertHeld: () => {
            if (!alive || child.killed || child.exitCode !== null) {
              throw new Error(`Stoka advisory lock session was lost before cutover: ${lostReason || 'session closed'}`)
            }
          },
          release: () => new Promise((done) => {
            releasing = true
            alive = false
            if (child.killed || child.exitCode !== null) return done()
            const killTimer = setTimeout(() => {
              try { child.kill('SIGKILL') } catch { /* ignore */ }
              done()
            }, 3000)
            child.once('close', () => { clearTimeout(killTimer); done() })
            try { child.stdin.end('\\q\n') } catch { try { child.kill('SIGTERM') } catch { /* ignore */ } }
          }),
        })
      } else {
        try { child.kill('SIGTERM') } catch { /* ignore */ }
        rejectLock(new Error(`Stoka restore/backup advisory lock is busy or indeterminate (got: ${line}); retry after active operation finishes`))
      }
    })

    const sql =
      `SELECT CASE WHEN pg_try_advisory_lock(hashtext('stoka_restore'), hashtext('run')) ` +
      `AND pg_try_advisory_lock(${STOKA_AUTOMATIC_BACKUP_LOCK_KEY}) ` +
      `AND pg_try_advisory_lock(${STOKA_RESTORE_MAINTENANCE_LOCK_KEY}) ` +
      `THEN 'LOCKED' ELSE 'BUSY' END;\n`
    child.stdin.write(sql)
  })
}

export function parseSystemctlShowOutput(stdout) {
  const props = {}
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    props[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  return props
}

export function verifyBackendProcessIdentity(appKey, targetReleaseDir, deps = {}) {
  const svc = SYSTEMD_SERVICES[appKey]
  if (!svc) throw new Error(`Unknown backend app: ${appKey}`)
  const runShow = deps.runSystemctlShow || ((unit) => runCmd('systemctl', ['show', '-p', 'ActiveState,MainPID', unit]).stdout)
  const readCwd = deps.readProcCwd || ((pid) => realpathSync(`/proc/${pid}/cwd`))
  const props = parseSystemctlShowOutput(runShow(svc.unit))
  const activeState = props.ActiveState
  const pid = Number(props.MainPID)
  if (activeState !== 'active' || !Number.isInteger(pid) || pid <= 0) {
    throw new Error(`${appKey} (${svc.unit}) is not active with a valid PID (state=${activeState}, pid=${props.MainPID})`)
  }
  const expectedDir = realpathSync(svc.subdir ? path.join(targetReleaseDir, svc.subdir) : targetReleaseDir)
  const actualCwd = readCwd(pid)
  if (actualCwd !== expectedDir) {
    throw new Error(`${appKey} live PID ${pid} cwd mismatch: running in ${actualCwd}, expected ${expectedDir}`)
  }
  return { appKey, pid, cwd: actualCwd }
}

export async function waitForLocalHealth(appKey, port, { timeoutMs = 25000, intervalMs = 400, fetchImpl = fetch } = {}) {
  const url = `http://127.0.0.1:${port}/api/health`
  const deadline = Date.now() + timeoutMs
  let lastError = 'no response'
  while (Date.now() < deadline) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(3000) })
      if (res.status === 200) return { appKey, ok: true, status: 200 }
      lastError = `HTTP ${res.status}`
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await new Promise(r => setTimeout(r, intervalMs))
  }
  return { appKey, ok: false, error: `${appKey} health probe failed (${url}): ${lastError}` }
}

export async function verifyPublicEndpoints({
  publicOrigin,
  frontendApps = [],
  backendApps = [],
  expectedCommit,
  fetchImpl = fetch,
  retryTimeoutMs = 6000,
  retryIntervalMs = 200,
}) {
  const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  try {
    const checks = []
    const allApps = [...new Set([...frontendApps, ...backendApps])]

    const fetchWithReloadRetry = async (url, validate) => {
      const deadline = Date.now() + retryTimeoutMs
      let lastTransientError = null
      while (true) {
        let res
        try {
          res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) })
        } catch (error) {
          lastTransientError = error instanceof Error ? error.message : String(error)
          if (Date.now() >= deadline) throw new Error(lastTransientError)
          await new Promise(r => setTimeout(r, retryIntervalMs))
          continue
        }
        // Nginx reload is asynchronous: draining workers from the maintenance gate can briefly return 503/502.
        if ((res.status === 503 || res.status === 502) && Date.now() < deadline) {
          lastTransientError = `HTTP ${res.status}`
          await new Promise(r => setTimeout(r, retryIntervalMs))
          continue
        }
        return await validate(res)
      }
    }

    for (const appKey of frontendApps) {
      checks.push(
        fetchWithReloadRetry(`${publicOrigin}/trada/${appKey}/release-metadata.json`, async (res) => {
          if (res.status !== 200) throw new Error(`${appKey} release-metadata.json returned HTTP ${res.status}`)
          const body = await res.json()
          if (body?.source?.commit !== expectedCommit) {
            throw new Error(`${appKey} release-metadata.json commit mismatch: got ${body?.source?.commit}, expected ${expectedCommit}`)
          }
          if (body?.source?.dirty === true) {
            throw new Error(`${appKey} release-metadata.json must not report a dirty working tree in production`)
          }
        }),
      )
    }

    for (const appKey of allApps) {
      checks.push(
        fetchWithReloadRetry(`${publicOrigin}${protectedApiPath(appKey)}`, async (res) => {
          if (res.status !== 401) throw new Error(`${appKey} anonymous ${protectedApiPath(appKey)} returned HTTP ${res.status}, expected 401`)
        }),
      )
    }

    await Promise.all(checks)
    return { verified: true, checkedApps: allApps }
  } finally {
    if (prevTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls
  }
}

export async function applyRemoteDeploy(config, deps = {}) {
  const {
    mode,
    releaseId,
    commit,
    deployRoot = '/opt/trada/.trada-deploy',
    releaseDir,
    frontendStageRoot,
    frontendApps = [],
    backendApps = [],
    lockHash = null,
    workspaceRelPaths = [],
    requiresMaintenance = false,
    requiresMigration = false,
    expectedState = null,
    nginxCandidatePath = null,
    nginxLiveSite = '/etc/nginx/sites-available/formdesk',
    nginxSitesEnabledDir = '/etc/nginx/sites-enabled',
    nginxHash = null,
    publicOrigin = 'https://111.231.23.215',
    webRoots = defaultWebRoots(),
    systemdDir = '/etc/systemd/system',
    opsDir = path.dirname(fileURLToPath(import.meta.url)),
    sqlitePaths = undefined,
    pgContainer = 'richer-postgres-1',
  } = config

  const backupFn = deps.createDeployBackup || createDeployBackup
  const runSystemctl = deps.runSystemctl || ((args) => runCmd('systemctl', args))
  const hasCustomNginxInstall = typeof deps.runNginxInstall === 'function'
  const runNginxInstall = deps.runNginxInstall || ((candidate, liveSite, backupPath, options = false) => {
    const args = [path.join(opsDir, 'install-nginx-config.sh'), candidate, liveSite, backupPath]
    if (options && typeof options === 'object' && options.restoreVerifiedSha256) {
      args.push('--restore-verified-sha256', options.restoreVerifiedSha256)
    } else if (options === true || (options && typeof options === 'object' && options.allowAdditions)) {
      args.push('--allow-managed-location-additions')
    }
    runCmd('bash', args)
  })
  const readLiveNginxConfig = deps.readLiveNginxConfig || (() => readFileSync(nginxLiveSite, 'utf8'))
  const runMaintenanceGen = deps.runMaintenanceGen || ((liveSite, outPath) => {
    runCmd('node', [path.join(opsDir, 'create-trada-maintenance-nginx.mjs'), liveSite, outPath])
  })
  const acquireStokaLock = deps.acquireStokaLock || (() => acquireStokaAdvisoryLock(pgContainer))
  const healthProbe = deps.healthProbe || ((appKey, port) => waitForLocalHealth(appKey, port))
  const verifyBackendRuntime = deps.verifyBackendRuntime || ((appKey, dir) => verifyBackendProcessIdentity(appKey, dir))
  const publicVerify = deps.publicVerify || verifyPublicEndpoints
  const depsLinker = deps.ensureAndLinkDeps || ensureAndLinkDeps

  const timings = {}
  const mark = (name, start) => { timings[name] = Date.now() - start }

  // 0. Under deploy.lock, verify baseline state & maintenance gate have not drifted since planning
  assertExpectedProductionState({
    deployRoot,
    expectedState,
    frontendApps,
    backendApps,
    nginxSitesEnabledDir,
  })

  const state = readExistingState(deployRoot)
  const ownAssetsIndex = readOwnAssetsIndex(deployRoot)

  // 1. Pure frontend fast path
  if (mode === 'frontend') {
    const t0 = Date.now()
    const swaps = []
    try {
      for (const appKey of frontendApps) {
        const stageDir = path.join(frontendStageRoot, appKey)
        const liveDir = webRoots[appKey]
        if (!liveDir) throw new Error(`Missing web root for ${appKey}`)
        swaps.push(swapFrontendDirectory({
          liveDir,
          stageDir,
          releaseId,
          label: appKey,
          previousOwnAssets: ownAssetsIndex[appKey] ?? null,
        }))
        if (appKey === 'passauth') {
          const selectorStage = path.join(frontendStageRoot, 'selector')
          if (existsSync(selectorStage)) {
            swaps.push(swapFrontendDirectory({
              liveDir: webRoots.selector,
              stageDir: selectorStage,
              releaseId,
              label: 'selector',
              previousOwnAssets: ownAssetsIndex.selector ?? null,
            }))
          }
        }
      }
    } catch (error) {
      rollbackFrontendSwaps(swaps)
      throw error
    }
    mark('frontendSwapMs', t0)

    const tVerify = Date.now()
    try {
      await publicVerify({ publicOrigin, frontendApps, backendApps: [], expectedCommit: commit })
    } catch (error) {
      rollbackFrontendSwaps(swaps)
      throw error
    }
    mark('verifyMs', tVerify)

    const nextOwnAssets = { ...ownAssetsIndex }
    for (const swap of swaps) nextOwnAssets[swap.label] = swap.ownAssets
    writeAtomicJson(path.join(deployRoot, 'frontend-own-assets.json'), nextOwnAssets, 0o644)

    const nextState = {
      ...state,
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      apps: { ...(state.apps || {}) },
    }
    for (const appKey of frontendApps) {
      nextState.apps[appKey] = {
        ...(nextState.apps[appKey] || {}),
        frontendCommit: commit,
      }
    }
    writeAtomicJson(path.join(deployRoot, 'state.json'), nextState, 0o644)
    return { ok: true, mode, releaseId, commit, frontendApps, backendApps: [], timings }
  }

  // 2. Backend / Full path
  if (!releaseDir || !existsSync(releaseDir)) {
    throw new Error(`Release directory missing: ${releaseDir}`)
  }

  // Acquire Stoka advisory lock (fail-closed) across the entire backup & restart window
  let stokaLock = null
  if (backendApps.includes('stoka')) {
    stokaLock = await acquireStokaLock()
  }

  try {
    // 2a. Ensure production deps cache & link into releaseDir
    const tDeps = Date.now()
    const depsResult = depsLinker({ deployRoot, releaseDir, lockHash, workspaceRelPaths })
    mark('depsMs', tDeps)

    // 2b. Maintenance gate (ONLY for --full or --confirm-risky-change migrations)
    const backupDir = path.join(deployRoot, 'backups')
    const nginxBackupPath = path.join(deployRoot, 'config-backups', `nginx-before-${releaseId}.conf`)
    const maintenanceConfPath = path.join(deployRoot, 'config-backups', `nginx-maintenance-${releaseId}.conf`)
    let maintenanceActive = false
    let nginxMutated = false
    let archivedPreDeployNginxSha256 = null
    let archivedMaintenanceNginxSha256 = null

    const verifyRestoredLiveNginx = ({ expectedSha256, expectMaintenanceGate }) => {
      const shouldVerifyLiveFile = !hasCustomNginxInstall ||
        typeof deps.readLiveNginxConfig === 'function' ||
        existsSync(nginxLiveSite)
      if (!shouldVerifyLiveFile) return
      const liveText = readLiveNginxConfig()
      const liveSha256 = sha256Buffer(Buffer.from(liveText, 'utf8'))
      if (liveSha256 !== expectedSha256) {
        throw new Error(`Restored live Nginx config digest mismatch: expected ${expectedSha256}, got ${liveSha256}`)
      }
      if (expectMaintenanceGate) {
        if (!liveText.includes('TRADA_MAINTENANCE_UNIVERSAL_GATE') || !liveText.includes('return 503')) {
          throw new Error('Restored live Nginx config is missing the expected 503 maintenance gate')
        }
        if (existsSync(nginxBackupPath)) {
          verifyPreservedNonTradaLocations(readFileSync(nginxBackupPath, 'utf8'), liveText, {
            allowMaintenanceGate: true,
          })
        }
      } else {
        if (liveText.includes('TRADA_MAINTENANCE_UNIVERSAL_GATE') || liveText.includes('TRADA_MAINTENANCE_GATE')) {
          throw new Error('Restored live Nginx config still contains an active 503 maintenance gate')
        }
        verifyPreservedNonTradaLocations(liveText, liveText)
      }
    }

    const restoreArchivedNginxConfig = ({ targetPath, expectedSha256, backupSlot, expectMaintenanceGate, label }) => {
      if (!targetPath || !existsSync(targetPath)) {
        throw new Error(`Archived Nginx ${label} file missing: ${targetPath}`)
      }
      if (!expectedSha256) {
        throw new Error(`Archived Nginx ${label} digest was not recorded during this deploy`)
      }
      const actualTargetSha256 = sha256File(targetPath)
      if (actualTargetSha256 !== expectedSha256) {
        throw new Error(`Archived Nginx ${label} digest mismatch: expected ${expectedSha256}, got ${actualTargetSha256}`)
      }
      runNginxInstall(targetPath, nginxLiveSite, backupSlot, { restoreVerifiedSha256: expectedSha256 })
      verifyRestoredLiveNginx({ expectedSha256, expectMaintenanceGate })
    }

    if (requiresMaintenance) {
      const tMaint = Date.now()
      mkdirSync(path.dirname(nginxBackupPath), { recursive: true, mode: 0o700 })
      runMaintenanceGen(nginxLiveSite, maintenanceConfPath)
      archivedMaintenanceNginxSha256 = sha256File(maintenanceConfPath)
      runNginxInstall(maintenanceConfPath, nginxLiveSite, nginxBackupPath, false)
      nginxMutated = true
      if (existsSync(nginxBackupPath)) {
        archivedPreDeployNginxSha256 = sha256File(nginxBackupPath)
      }
      maintenanceActive = true
      mark('maintenanceOnMs', tMaint)
    }

    // 2c. Single-pass consistent database snapshot backup
    // No service or migration has started yet; if backup fails, restore original Nginx config!
    const tBackup = Date.now()
    let backupResult
    try {
      stokaLock?.assertHeld?.()
      backupResult = await backupFn({
        mode: mode === 'full' ? 'full' : 'app',
        releaseId,
        apps: backendApps,
        backupRoot: backupDir,
        ...(sqlitePaths ? { sqlitePaths } : {}),
        pgContainer,
      })
    } catch (error) {
      if (maintenanceActive) {
        try {
          restoreArchivedNginxConfig({
            targetPath: nginxBackupPath,
            expectedSha256: archivedPreDeployNginxSha256,
            backupSlot: `${nginxBackupPath}.rb`,
            expectMaintenanceGate: false,
            label: 'pre-deploy config',
          })
        } catch (restoreError) {
          const backupMsg = error instanceof Error ? error.message : String(error)
          const restoreMsg = restoreError instanceof Error ? restoreError.message : String(restoreError)
          throw new Error(`Backup failed (${backupMsg}); Nginx pre-deploy config restore ALSO failed (${restoreMsg}) — 503 maintenance gate may still be active`)
        }
      }
      throw error
    }
    mark('backupMs', tBackup)

    const unitRollbacks = []
    const frontendSwaps = []
    const rollbackAllNonMigration = () => {
      const rollbackErrors = []
      for (const item of unitRollbacks) {
        try { restoreSystemdWorkingDir(item) } catch (err) {
          rollbackErrors.push(`systemd restore ${item.unit}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (unitRollbacks.length > 0) {
        try { runSystemctl(['daemon-reload']) } catch (err) {
          rollbackErrors.push(`systemctl daemon-reload: ${err instanceof Error ? err.message : String(err)}`)
        }
        for (const item of unitRollbacks) {
          try { runSystemctl(['restart', item.unit]) } catch (err) {
            rollbackErrors.push(`systemctl restart ${item.unit}: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }
      rollbackFrontendSwaps(frontendSwaps)
      if (nginxMutated) {
        try {
          restoreArchivedNginxConfig({
            targetPath: nginxBackupPath,
            expectedSha256: archivedPreDeployNginxSha256,
            backupSlot: `${nginxBackupPath}.rb`,
            expectMaintenanceGate: false,
            label: 'pre-deploy config',
          })
        } catch (err) {
          rollbackErrors.push(`Nginx pre-deploy restore failed: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      return rollbackErrors
    }

    // 2d. Switch systemd units & frontend directories
    const tSwitch = Date.now()
    try {
      stokaLock?.assertHeld?.()
      for (const appKey of backendApps) {
        const svc = SYSTEMD_SERVICES[appKey]
        if (!svc) throw new Error(`Unknown backend app: ${appKey}`)
        const unitPath = path.join(systemdDir, svc.unit)
        unitRollbacks.push({
          appKey,
          unit: svc.unit,
          ...updateSystemdWorkingDir(unitPath, releaseDir, svc.subdir),
        })
      }

      if (unitRollbacks.length > 0) {
        runSystemctl(['daemon-reload'])
        const ordered = [...unitRollbacks].sort((a, b) => (a.appKey === 'passauth' ? -1 : b.appKey === 'passauth' ? 1 : 0))
        for (const item of ordered) {
          runSystemctl(['restart', item.unit])
        }
      }

      for (const appKey of frontendApps) {
        const stageDir = path.join(frontendStageRoot || path.join(releaseDir, '.frontend-stage'), appKey)
        if (!existsSync(stageDir)) continue
        frontendSwaps.push(swapFrontendDirectory({
          liveDir: webRoots[appKey],
          stageDir,
          releaseId,
          label: appKey,
          previousOwnAssets: ownAssetsIndex[appKey] ?? null,
        }))
        if (appKey === 'passauth') {
          const selectorStage = path.join(frontendStageRoot || path.join(releaseDir, '.frontend-stage'), 'selector')
          if (existsSync(selectorStage)) {
            frontendSwaps.push(swapFrontendDirectory({
              liveDir: webRoots.selector,
              stageDir: selectorStage,
              releaseId,
              label: 'selector',
              previousOwnAssets: ownAssetsIndex.selector ?? null,
            }))
          }
        }
      }
    } catch (error) {
      if (!requiresMigration) {
        const rollbackErrors = rollbackAllNonMigration()
        if (rollbackErrors.length > 0) {
          const switchMsg = error instanceof Error ? error.message : String(error)
          throw new Error(`Switch failed (${switchMsg}); rollback FAILED: ${rollbackErrors.join('; ')}`)
        }
      }
      throw error
    }
    mark('switchMs', tSwitch)

    // 2e. Concurrent local health probes + live backend PID/cwd identity verification
    const tHealth = Date.now()
    const probeResults = await Promise.all(
      backendApps.map(appKey => healthProbe(appKey, SYSTEMD_SERVICES[appKey].port)),
    )
    const failedProbes = probeResults.filter(r => !r.ok)
    let runtimeIdentityError = null
    if (failedProbes.length === 0) {
      try {
        for (const appKey of backendApps) {
          verifyBackendRuntime(appKey, releaseDir)
        }
      } catch (error) {
        runtimeIdentityError = error instanceof Error ? error.message : String(error)
      }
    }
    mark('healthMs', tHealth)

    if (failedProbes.length > 0 || runtimeIdentityError) {
      const detail = runtimeIdentityError || failedProbes.map(f => f.error).join('; ')
      if (requiresMigration) {
        throw new Error(`Post-migration verification failed (${detail}); keeping 503 maintenance gate active — do NOT overwrite database automatically`)
      }
      const rollbackErrors = rollbackAllNonMigration()
      if (rollbackErrors.length > 0) {
        throw new Error(`Health/runtime probe failed (${detail}); rollback FAILED: ${rollbackErrors.join('; ')}`)
      }
      throw new Error(`Health/runtime probe failed and automatically rolled back to previous release: ${detail}`)
    }

    // 2f. Restore or install final Nginx config so public endpoints are reachable for verification
    if (maintenanceActive || nginxCandidatePath) {
      const tNginx = Date.now()
      mkdirSync(path.dirname(nginxBackupPath), { recursive: true, mode: 0o700 })
      const hasCandidate = Boolean(nginxCandidatePath && existsSync(nginxCandidatePath))
      const backupSlot = maintenanceActive ? `${nginxBackupPath}.final` : nginxBackupPath
      try {
        if (hasCandidate) {
          runNginxInstall(nginxCandidatePath, nginxLiveSite, backupSlot, true)
          nginxMutated = true
          if (!maintenanceActive && existsSync(nginxBackupPath)) {
            archivedPreDeployNginxSha256 = sha256File(nginxBackupPath)
          }
        } else {
          restoreArchivedNginxConfig({
            targetPath: nginxBackupPath,
            expectedSha256: archivedPreDeployNginxSha256,
            backupSlot,
            expectMaintenanceGate: false,
            label: 'pre-deploy config',
          })
        }
      } catch (error) {
        const nginxMsg = error instanceof Error ? error.message : String(error)
        if (requiresMigration) {
          throw new Error(`Post-migration Nginx cutover failed (${nginxMsg}); keeping 503 maintenance gate active — do NOT overwrite database automatically`)
        }
        const rollbackErrors = rollbackAllNonMigration()
        if (rollbackErrors.length > 0) {
          throw new Error(`Nginx cutover failed (${nginxMsg}); rollback FAILED: ${rollbackErrors.join('; ')}`)
        }
        throw new Error(`Nginx cutover failed and automatically rolled back to previous release: ${nginxMsg}`)
      }
      mark('nginxOffMs', tNginx)
    }

    // 2g. Concurrent public verification BEFORE committing current symlink or state.json!
    const tVerify = Date.now()
    try {
      await publicVerify({ publicOrigin, frontendApps, backendApps, expectedCommit: commit })
    } catch (error) {
      const verifyMsg = error instanceof Error ? error.message : String(error)
      if (requiresMigration) {
        try {
          restoreArchivedNginxConfig({
            targetPath: maintenanceConfPath,
            expectedSha256: archivedMaintenanceNginxSha256,
            backupSlot: `${nginxBackupPath}.regate`,
            expectMaintenanceGate: true,
            label: '503 maintenance gate',
          })
        } catch (restoreError) {
          const restoreMsg = restoreError instanceof Error ? restoreError.message : String(restoreError)
          throw new Error(`Post-migration public verification failed (${verifyMsg}); FAILED to restore 503 maintenance gate (${restoreMsg}) — database preserved, manual intervention required`)
        }
        throw new Error(`Post-migration public verification failed (${verifyMsg}); re-enabled 503 maintenance gate and preserved database`)
      }
      const rollbackErrors = rollbackAllNonMigration()
      if (rollbackErrors.length > 0) {
        throw new Error(`Public verification failed (${verifyMsg}); rollback FAILED: ${rollbackErrors.join('; ')}`)
      }
      throw new Error(`Public verification failed and automatically rolled back to previous release: ${verifyMsg}`)
    }
    mark('verifyMs', tVerify)

    // 2h. All verifications passed — commit current symlink, frontend-own-assets.json, and state.json
    const currentLink = path.join(deployRoot, 'current')
    let previousRelease = state.previousRelease || null
    if (mode === 'full') {
      if (existsSync(currentLink)) {
        try {
          const oldTarget = readlinkSync(currentLink)
          previousRelease = path.basename(oldTarget)
        } catch { /* ignore */ }
      }
      const tmpLink = `${currentLink}.tmp-${process.pid}`
      rmSync(tmpLink, { force: true })
      symlinkSync(releaseDir, tmpLink)
      renameSync(tmpLink, currentLink)
    }

    const ownAssetsPath = path.join(deployRoot, 'frontend-own-assets.json')
    if (mode === 'full') {
      const allowedAssetKeys = new Set([...ALL_APP_KEYS, 'selector'])
      const nextOwnAssets = {}
      for (const [key, assets] of Object.entries(ownAssetsIndex)) {
        if (allowedAssetKeys.has(key)) nextOwnAssets[key] = assets
      }
      for (const swap of frontendSwaps) nextOwnAssets[swap.label] = swap.ownAssets
      if (Object.keys(nextOwnAssets).length > 0 || existsSync(ownAssetsPath)) {
        writeAtomicJson(ownAssetsPath, nextOwnAssets, 0o644)
      }
    } else if (frontendSwaps.length > 0) {
      const nextOwnAssets = { ...ownAssetsIndex }
      for (const swap of frontendSwaps) nextOwnAssets[swap.label] = swap.ownAssets
      writeAtomicJson(ownAssetsPath, nextOwnAssets, 0o644)
    }

    const nextApps = mode === 'full' ? {} : { ...(state.apps || {}) }
    for (const appKey of ALL_APP_KEYS) {
      const prev = state.apps?.[appKey] || {}
      nextApps[appKey] = {
        frontendCommit: frontendApps.includes(appKey) ? commit : (prev.frontendCommit || state.fullBaselineCommit || commit),
        backendCommit: backendApps.includes(appKey) ? commit : (prev.backendCommit || state.fullBaselineCommit || commit),
        backendRelease: backendApps.includes(appKey) ? releaseId : (prev.backendRelease || state.currentRelease || releaseId),
      }
    }

    const nextState = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      currentRelease: mode === 'full' ? releaseId : (state.currentRelease || releaseId),
      previousRelease,
      fullBaselineCommit: mode === 'full' ? commit : (state.fullBaselineCommit || commit),
      nginxHash: nginxHash || state.nginxHash || null,
      apps: nextApps,
    }
    writeAtomicJson(path.join(deployRoot, 'state.json'), nextState, 0o644)

    if (mode === 'full') {
      for (const legacyFile of ['frontend-source.json', 'tooling-source.json', 'tooling-source.previous.json']) {
        const p = path.join(deployRoot, legacyFile)
        if (existsSync(p)) {
          try { unlinkSync(p) } catch { /* ignore */ }
        }
      }
    }

    return {
      ok: true,
      mode,
      releaseId,
      commit,
      frontendApps,
      backendApps,
      depsCacheHit: depsResult.cacheHit,
      backupDir: backupResult.backupDir || null,
      timings,
    }
  } finally {
    if (stokaLock) {
      await stokaLock.release()
    }
  }
}

function parseCliArgs(argv) {
  let configPath = null
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--config' && argv[i + 1]) configPath = argv[++i]
    else throw new Error(`Unknown argument: ${argv[i]}`)
  }
  if (!configPath) throw new Error('Usage: deploy-remote-apply.mjs --config <json-path>')
  return JSON.parse(readFileSync(configPath, 'utf8'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  applyRemoteDeploy(parseCliArgs(process.argv.slice(2)))
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`)
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })
}
