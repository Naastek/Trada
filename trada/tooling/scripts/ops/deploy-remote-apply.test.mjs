import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  acquireStokaAdvisoryLock,
  ALL_APP_KEYS,
  applyRemoteDeploy,
  ensureAndLinkDeps,
  STOKA_RESTORE_MAINTENANCE_LOCK_KEY,
  verifyBackendProcessIdentity,
  verifyPublicEndpoints,
} from './deploy-remote-apply.mjs'

const COMMIT_A = '1'.repeat(40)
const COMMIT_B = '2'.repeat(40)
const COMMIT_C = '3'.repeat(40)

function makeUnitFile(dir, name, workingDir) {
  const unitPath = path.join(dir, name)
  writeFileSync(unitPath, `[Unit]\nDescription=${name}\n[Service]\nWorkingDirectory=${workingDir}\nExecStart=/usr/bin/node index.js\n`)
  return unitPath
}

test('three consecutive frontend releases A -> B -> C preserve B (N-1) assets and evict A (N-2) assets', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-apply-fe-3gen-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    const webRoot = path.join(tmp, 'www', 'pacta')
    mkdirSync(deployRoot, { recursive: true })

    const runFrontendRelease = async (releaseId, commit, chunkName) => {
      const stageRoot = path.join(tmp, `stage-${releaseId}`)
      mkdirSync(path.join(stageRoot, 'pacta', 'assets'), { recursive: true })
      writeFileSync(path.join(stageRoot, 'pacta', 'index.html'), `index-${chunkName}`)
      writeFileSync(path.join(stageRoot, 'pacta', 'assets', chunkName), `content-${chunkName}`)
      return applyRemoteDeploy(
        {
          mode: 'frontend',
          releaseId,
          commit,
          deployRoot,
          frontendStageRoot: stageRoot,
          frontendApps: ['pacta'],
          webRoots: { pacta: webRoot },
          nginxSitesEnabledDir: null,
        },
        { publicVerify: async () => ({ verified: true }) },
      )
    }

    await runFrontendRelease('111111111111-20261202T010000Z-1', COMMIT_A, 'chunk-A.js')
    assert.equal(existsSync(path.join(webRoot, 'assets', 'chunk-A.js')), true)

    await runFrontendRelease('222222222222-20261202T010100Z-2', COMMIT_B, 'chunk-B.js')
    assert.equal(existsSync(path.join(webRoot, 'assets', 'chunk-B.js')), true)
    assert.equal(existsSync(path.join(webRoot, 'assets', 'chunk-A.js')), true)

    await runFrontendRelease('333333333333-20261202T010200Z-3', COMMIT_C, 'chunk-C.js')
    assert.equal(existsSync(path.join(webRoot, 'assets', 'chunk-C.js')), true)
    assert.equal(existsSync(path.join(webRoot, 'assets', 'chunk-B.js')), true)
    // A (N-2) must be evicted!
    assert.equal(existsSync(path.join(webRoot, 'assets', 'chunk-A.js')), false)

    const state = JSON.parse(readFileSync(path.join(deployRoot, 'state.json'), 'utf8'))
    assert.equal(state.apps.pacta.frontendCommit, COMMIT_C)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('frontend mode automatically rolls back to previous directory when public verify fails', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-apply-fe-rb-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    const webRoot = path.join(tmp, 'www', 'stoka')
    const stageRoot = path.join(tmp, 'stage')
    mkdirSync(deployRoot, { recursive: true })
    mkdirSync(webRoot, { recursive: true })
    writeFileSync(path.join(webRoot, 'index.html'), 'stable-v1')

    mkdirSync(path.join(stageRoot, 'stoka'), { recursive: true })
    writeFileSync(path.join(stageRoot, 'stoka', 'index.html'), 'broken-v2')

    await assert.rejects(
      () => applyRemoteDeploy(
        {
          mode: 'frontend',
          releaseId: '222222222222-20261202T010000Z-202',
          commit: COMMIT_B,
          deployRoot,
          frontendStageRoot: stageRoot,
          frontendApps: ['stoka'],
          webRoots: { stoka: webRoot },
          nginxSitesEnabledDir: null,
        },
        { publicVerify: async () => { throw new Error('401 check failed') } },
      ),
      /401 check failed/,
    )

    assert.equal(readFileSync(path.join(webRoot, 'index.html'), 'utf8'), 'stable-v1')
    assert.equal(existsSync(path.join(deployRoot, 'state.json')), false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('stale deploy plan aborts under lock before any mutation when production state drifted', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-apply-stale-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    mkdirSync(deployRoot, { recursive: true })
    writeFileSync(path.join(deployRoot, 'state.json'), JSON.stringify({
      schemaVersion: 1,
      currentRelease: '333333333333-20261202T010200Z-3',
      fullBaselineCommit: COMMIT_C,
      apps: { pacta: { frontendCommit: COMMIT_C, backendCommit: COMMIT_C } },
    }))

    let touched = false
    await assert.rejects(
      () => applyRemoteDeploy(
        {
          mode: 'frontend',
          releaseId: '222222222222-20261202T010100Z-2',
          commit: COMMIT_B,
          deployRoot,
          frontendStageRoot: path.join(tmp, 'stage'),
          frontendApps: ['pacta'],
          expectedState: {
            stateSource: 'state.json',
            currentRelease: '111111111111-20261202T010000Z-1',
            fullBaselineCommit: COMMIT_A,
            apps: { pacta: { frontendCommit: COMMIT_A } },
          },
          nginxSitesEnabledDir: null,
        },
        { publicVerify: async () => { touched = true; return { verified: true } } },
      ),
      /Stale deploy plan/,
    )
    assert.equal(touched, false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('pre-switch backup failure restores original Nginx config instead of leaving 503 active', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-apply-bakfail-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    const nextRelease = path.join(deployRoot, 'releases', '222222222222-20261202T010000Z-210')
    mkdirSync(nextRelease, { recursive: true })

    const nginxInstalls = []
    await assert.rejects(
      () => applyRemoteDeploy(
        {
          mode: 'full',
          releaseId: '222222222222-20261202T010000Z-210',
          commit: COMMIT_B,
          deployRoot,
          releaseDir: nextRelease,
          backendApps: ['pacta'],
          frontendApps: [],
          lockHash: 'deadbeef01234567',
          requiresMaintenance: true,
          requiresMigration: true,
          nginxSitesEnabledDir: null,
        },
        {
          ensureAndLinkDeps: () => ({ cacheHit: true }),
          runMaintenanceGen: (_live, outPath) => { writeFileSync(outPath, 'maintenance-conf') },
          runNginxInstall: (candidate, _live, backupPath) => {
            nginxInstalls.push(candidate)
            if (candidate.includes('nginx-maintenance-')) {
              writeFileSync(backupPath, 'original-nginx-conf')
            }
          },
          createDeployBackup: async () => { throw new Error('ENOSPC: disk full during pg_dump') },
        },
      ),
      /ENOSPC: disk full/,
    )

    assert.equal(nginxInstalls.length, 2)
    assert.match(nginxInstalls[0], /nginx-maintenance-/)
    assert.match(nginxInstalls[1], /nginx-before-/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('Stoka advisory lock failure aborts fail-closed before touching backup/systemd, and releases lock on exit', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-apply-stoka-lock-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    const systemdDir = path.join(tmp, 'systemd')
    const prevRelease = path.join(deployRoot, 'releases', '111111111111-20261201T010000Z-100')
    const nextRelease = path.join(deployRoot, 'releases', '222222222222-20261202T010000Z-203')
    mkdirSync(prevRelease, { recursive: true })
    mkdirSync(nextRelease, { recursive: true })
    mkdirSync(systemdDir, { recursive: true })
    makeUnitFile(systemdDir, 'trada-stoka.service', path.join(prevRelease, 'backend/apps/stoka'))

    let backupCalled = false
    await assert.rejects(
      () => applyRemoteDeploy(
        {
          mode: 'app',
          releaseId: '222222222222-20261202T010000Z-203',
          commit: COMMIT_B,
          deployRoot,
          releaseDir: nextRelease,
          backendApps: ['stoka'],
          lockHash: 'deadbeef01234567',
          systemdDir,
          nginxSitesEnabledDir: null,
        },
        {
          acquireStokaLock: async () => { throw new Error('Stoka restore/backup advisory lock is busy') },
          createDeployBackup: async () => { backupCalled = true; return {} },
        },
      ),
      /advisory lock is busy/,
    )
    assert.equal(backupCalled, false)

    // When lock succeeds, release() is always called even when later steps succeed
    let released = false
    const okRes = await applyRemoteDeploy(
      {
        mode: 'app',
        releaseId: '222222222222-20261202T010000Z-204',
        commit: COMMIT_B,
        deployRoot,
        releaseDir: nextRelease,
        backendApps: ['stoka'],
        lockHash: 'deadbeef01234567',
        systemdDir,
        nginxSitesEnabledDir: null,
      },
      {
        acquireStokaLock: async () => ({ release: async () => { released = true } }),
        ensureAndLinkDeps: () => ({ cacheHit: true }),
        createDeployBackup: async () => ({ skipped: false, backupDir: path.join(deployRoot, 'backups', 'ok') }),
        runSystemctl: () => {},
        healthProbe: async () => ({ appKey: 'stoka', ok: true, status: 200 }),
        verifyBackendRuntime: () => ({ appKey: 'stoka', pid: 1234 }),
        publicVerify: async () => ({ verified: true }),
      },
    )
    assert.equal(okRes.ok, true)
    assert.equal(released, true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('publicVerify failure rolls back non-migration backend and does NOT commit state.json; migration failure re-enables 503 gate', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-apply-pubfail-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    const systemdDir = path.join(tmp, 'systemd')
    const prevRelease = path.join(deployRoot, 'releases', '111111111111-20261201T010000Z-100')
    const nextRelease = path.join(deployRoot, 'releases', '222222222222-20261202T010000Z-205')
    mkdirSync(prevRelease, { recursive: true })
    mkdirSync(nextRelease, { recursive: true })
    mkdirSync(systemdDir, { recursive: true })
    const pactaUnit = makeUnitFile(systemdDir, 'trada-pacta.service', prevRelease)

    // 1. Non-migration publicVerify failure -> rolls back WorkingDirectory, state.json NOT written
    await assert.rejects(
      () => applyRemoteDeploy(
        {
          mode: 'app',
          releaseId: '222222222222-20261202T010000Z-205',
          commit: COMMIT_B,
          deployRoot,
          releaseDir: nextRelease,
          backendApps: ['pacta'],
          lockHash: 'deadbeef01234567',
          requiresMaintenance: false,
          requiresMigration: false,
          systemdDir,
          nginxSitesEnabledDir: null,
        },
        {
          ensureAndLinkDeps: () => ({ cacheHit: true }),
          createDeployBackup: async () => ({ skipped: false, backupDir: path.join(deployRoot, 'backups', 'b1') }),
          runSystemctl: () => {},
          healthProbe: async () => ({ appKey: 'pacta', ok: true, status: 200 }),
          verifyBackendRuntime: () => ({ appKey: 'pacta', pid: 4567 }),
          publicVerify: async () => { throw new Error('pacta anonymous 401 failed') },
        },
      ),
      /automatically rolled back/,
    )
    assert.match(readFileSync(pactaUnit, 'utf8'), new RegExp(`WorkingDirectory=${prevRelease}`))
    assert.equal(existsSync(path.join(deployRoot, 'state.json')), false)

    // 2. Migration publicVerify failure -> re-enables 503 maintenance gate, state.json NOT written
    const nginxInstalls = []
    await assert.rejects(
      () => applyRemoteDeploy(
        {
          mode: 'app',
          releaseId: '222222222222-20261202T010000Z-206',
          commit: COMMIT_B,
          deployRoot,
          releaseDir: nextRelease,
          backendApps: ['pacta'],
          lockHash: 'deadbeef01234567',
          requiresMaintenance: true,
          requiresMigration: true,
          systemdDir,
          nginxSitesEnabledDir: null,
        },
        {
          ensureAndLinkDeps: () => ({ cacheHit: true }),
          createDeployBackup: async () => ({ skipped: false, backupDir: path.join(deployRoot, 'backups', 'b2') }),
          runSystemctl: () => {},
          runMaintenanceGen: (_live, outPath) => { writeFileSync(outPath, 'maintenance-conf') },
          runNginxInstall: (candidate, _live, backupPath) => {
            nginxInstalls.push(candidate)
            if (candidate.includes('nginx-maintenance-')) writeFileSync(backupPath, 'orig-conf')
          },
          healthProbe: async () => ({ appKey: 'pacta', ok: true, status: 200 }),
          verifyBackendRuntime: () => ({ appKey: 'pacta', pid: 4568 }),
          publicVerify: async () => { throw new Error('pacta anonymous 401 failed') },
        },
      ),
      /re-enabled 503 maintenance gate/,
    )
    // Installed maintenance -> restored orig for verify -> re-enabled maintenance on verify failure
    assert.equal(nginxInstalls.length, 3)
    assert.match(nginxInstalls[0], /nginx-maintenance-/)
    assert.match(nginxInstalls[1], /nginx-before-/)
    assert.match(nginxInstalls[2], /nginx-maintenance-/)
    assert.equal(existsSync(path.join(deployRoot, 'state.json')), false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('ensureAndLinkDeps reuses cached node_modules while keeping @trada workspace symlinks release-local', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-deps-cache-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    const releaseDir = path.join(deployRoot, 'releases', 'r1')
    mkdirSync(releaseDir, { recursive: true })
    writeFileSync(path.join(releaseDir, 'package.json'), '{}')
    writeFileSync(path.join(releaseDir, 'package-lock.json'), '{}')

    let installs = 0
    const first = ensureAndLinkDeps({
      deployRoot,
      releaseDir,
      lockHash: 'abc1234567890000',
      runNpmCi: (stageDir) => {
        installs += 1
        mkdirSync(path.join(stageDir, 'node_modules', 'express'), { recursive: true })
        mkdirSync(path.join(stageDir, 'node_modules', '@trada'), { recursive: true })
        symlinkSync('../../trada/foundation/shared', path.join(stageDir, 'node_modules', '@trada', 'shared'))
      },
    })
    assert.equal(first.cacheHit, false)
    assert.equal(installs, 1)
    assert.equal(lstatSync(path.join(releaseDir, 'node_modules', 'express')).isSymbolicLink(), true)
    assert.equal(readlinkSync(path.join(releaseDir, 'node_modules', '@trada', 'shared')), '../../trada/foundation/shared')

    const releaseDir2 = path.join(deployRoot, 'releases', 'r2')
    mkdirSync(releaseDir2, { recursive: true })
    const second = ensureAndLinkDeps({
      deployRoot,
      releaseDir: releaseDir2,
      lockHash: 'abc1234567890000',
      runNpmCi: () => { installs += 1 },
    })
    assert.equal(second.cacheHit, true)
    assert.equal(installs, 1)
    assert.equal(existsSync(path.join(releaseDir2, 'node_modules', 'express')), true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('verifyBackendProcessIdentity parses systemctl show by property name regardless of MainPID/ActiveState order', () => {
  const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'trada-proc-id-')))
  try {
    const releaseDir = path.join(tmp, 'releases', 'r1')
    const stokaDir = path.join(releaseDir, 'backend', 'apps', 'stoka')
    mkdirSync(stokaDir, { recursive: true })

    // Production systemd outputs MainPID before ActiveState
    const ok = verifyBackendProcessIdentity('stoka', releaseDir, {
      runSystemctlShow: () => 'MainPID=2166172\nActiveState=active\n',
      readProcCwd: (pid) => {
        assert.equal(pid, 2166172)
        return stokaDir
      },
    })
    assert.equal(ok.pid, 2166172)
    assert.equal(ok.cwd, stokaDir)

    assert.throws(
      () => verifyBackendProcessIdentity('stoka', releaseDir, {
        runSystemctlShow: () => 'MainPID=2166172\nActiveState=active\n',
        readProcCwd: () => '/opt/trada/.trada-deploy/releases/old/backend/apps/stoka',
      }),
      /cwd mismatch/,
    )
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('acquireStokaAdvisoryLock checks restore barrier 821074002, fails closed on BUSY, and aborts cutover on mid-session disconnect', async () => {
  function makeFakeChild(onSql) {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.killed = false
    child.exitCode = null
    child.kill = () => { child.killed = true }
    child.stdin = {
      write: (sql) => { onSql(sql, child) },
      end: () => { child.exitCode = 0; child.emit('close', 0, null) },
    }
    return child
  }

  // 1. Busy when 821074002 is held -> rejects fail-closed and SQL must include 821074002
  let capturedSql = ''
  await assert.rejects(
    () => acquireStokaAdvisoryLock('richer-postgres-1', 5000, {
      spawnImpl: () => makeFakeChild((sql, child) => {
        capturedSql = sql
        queueMicrotask(() => child.stdout.emit('data', 'BUSY\n'))
      }),
    }),
    /advisory lock is busy/,
  )
  assert.match(capturedSql, new RegExp(`pg_try_advisory_lock\\(${STOKA_RESTORE_MAINTENANCE_LOCK_KEY}\\)`))

  // 2. Acquired LOCKED, then psql session disconnects before systemd switch -> aborts before restarting Stoka
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-stoka-drop-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    const systemdDir = path.join(tmp, 'systemd')
    const prevRelease = path.join(deployRoot, 'releases', '111111111111-20261201T010000Z-100')
    const nextRelease = path.join(deployRoot, 'releases', '222222222222-20261202T010000Z-209')
    mkdirSync(prevRelease, { recursive: true })
    mkdirSync(nextRelease, { recursive: true })
    mkdirSync(systemdDir, { recursive: true })
    makeUnitFile(systemdDir, 'trada-stoka.service', path.join(prevRelease, 'backend/apps/stoka'))

    let lockChild = null
    let systemctlCalled = false
    await assert.rejects(
      () => applyRemoteDeploy(
        {
          mode: 'app',
          releaseId: '222222222222-20261202T010000Z-209',
          commit: COMMIT_B,
          deployRoot,
          releaseDir: nextRelease,
          backendApps: ['stoka'],
          lockHash: 'deadbeef01234567',
          systemdDir,
          nginxSitesEnabledDir: null,
        },
        {
          acquireStokaLock: () => acquireStokaAdvisoryLock('richer-postgres-1', 5000, {
            spawnImpl: () => makeFakeChild((_sql, child) => {
              lockChild = child
              queueMicrotask(() => child.stdout.emit('data', 'LOCKED\n'))
            }),
          }),
          ensureAndLinkDeps: () => ({ cacheHit: true }),
          createDeployBackup: async () => {
            // Simulate PostgreSQL/psql connection drop right during backup, before restart!
            lockChild.exitCode = 2
            lockChild.emit('close', 2, null)
            return { skipped: false, backupDir: path.join(deployRoot, 'backups', 'ok') }
          },
          runSystemctl: () => { systemctlCalled = true },
        },
      ),
      /Stoka advisory lock session was lost before cutover/,
    )
    assert.equal(systemctlCalled, false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('legacy stale-plan guard detects frontend-source.json drift even when current symlink is unchanged', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-legacy-drift-'))
  try {
    const deployRoot = path.join(tmp, 'deploy')
    const relName = '111111111111-20261201T010000Z-100'
    const currentReleaseDir = path.join(deployRoot, 'releases', relName)
    mkdirSync(currentReleaseDir, { recursive: true })
    writeFileSync(path.join(currentReleaseDir, '.trada-release.json'), JSON.stringify({ source: { commit: COMMIT_A } }))
    symlinkSync(currentReleaseDir, path.join(deployRoot, 'current'))

    // Legacy incremental deploy updated stoka frontend to COMMIT_C in frontend-source.json without moving `current`
    writeFileSync(path.join(deployRoot, 'frontend-source.json'), JSON.stringify({
      frontends: { stoka: { commit: COMMIT_C } },
      backends: {},
    }))

    let touched = false
    await assert.rejects(
      () => applyRemoteDeploy(
        {
          mode: 'frontend',
          releaseId: '222222222222-20261202T010100Z-2',
          commit: COMMIT_B,
          deployRoot,
          frontendStageRoot: path.join(tmp, 'stage'),
          frontendApps: ['stoka'],
          expectedState: {
            stateSource: 'legacy',
            currentRelease: relName,
            fullBaselineCommit: COMMIT_A,
            apps: { stoka: { frontendCommit: COMMIT_A } },
          },
          nginxSitesEnabledDir: null,
        },
        { publicVerify: async () => { touched = true; return { verified: true } } },
      ),
      /Stale deploy plan: legacy stoka frontendCommit changed/,
    )
    assert.equal(touched, false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('verifyPublicEndpoints retries transient 503 during async nginx reload and fails closed if 503 persists', async () => {
  const attempts = new Map()
  const ok = await verifyPublicEndpoints({
    publicOrigin: 'https://example.test',
    frontendApps: ['folio'],
    backendApps: ['folio'],
    expectedCommit: COMMIT_B,
    retryTimeoutMs: 500,
    retryIntervalMs: 10,
    fetchImpl: async (url) => {
      const count = (attempts.get(url) || 0) + 1
      attempts.set(url, count)
      if (url.endsWith('/release-metadata.json') && count === 1) {
        return { status: 503, json: async () => ({}) }
      }
      if (url.endsWith('/release-metadata.json')) {
        return { status: 200, json: async () => ({ source: { commit: COMMIT_B } }) }
      }
      return { status: 401, json: async () => ({}) }
    },
  })
  assert.equal(ok.verified, true)
  assert.equal(attempts.get('https://example.test/trada/folio/release-metadata.json'), 2)

  await assert.rejects(
    () => verifyPublicEndpoints({
      publicOrigin: 'https://example.test',
      frontendApps: ['folio'],
      backendApps: [],
      expectedCommit: COMMIT_B,
      retryTimeoutMs: 60,
      retryIntervalMs: 10,
      fetchImpl: async () => ({ status: 503, json: async () => ({}) }),
    }),
    /folio release-metadata\.json returned HTTP 503/,
  )

  await assert.rejects(
    () => verifyPublicEndpoints({
      publicOrigin: 'https://example.test',
      frontendApps: ['folio'],
      backendApps: [],
      expectedCommit: COMMIT_B,
      retryTimeoutMs: 60,
      retryIntervalMs: 10,
      fetchImpl: async (url) => {
        if (url.endsWith('/release-metadata.json')) {
          return {
            status: 200,
            json: async () => ({ source: { commit: COMMIT_B, dirty: true } }),
          }
        }
        return { status: 401, json: async () => ({}) }
      },
    }),
    /must not report a dirty working tree in production/,
  )
})

function setupRealNginxHarness(tmp) {
  const binDir = path.join(tmp, 'fake-bin')
  mkdirSync(binDir, { recursive: true })
  const writeExe = (name, body) => {
    const file = path.join(binDir, name)
    writeFileSync(file, body)
    chmodSync(file, 0o755)
  }
  writeExe('sudo', '#!/usr/bin/env bash\n"$@"\n')
  writeExe('nginx', '#!/usr/bin/env bash\nexit 0\n')
  writeExe('systemctl', '#!/usr/bin/env bash\nexit 0\n')

  const opsDir = path.resolve('trada/tooling/scripts/ops')
  const postRetireConf = readFileSync('docs/ops/nginx-trada-dual-app.conf', 'utf8')
  const preRetireConf = postRetireConf.replace(
    '    location /trada/ {',
    `    location = /trada/buttercheck {
        return 308 /trada/buttercheck/$is_args$args;
    }

    location /trada/buttercheck/api/ {
        proxy_pass http://127.0.0.1:8798/api/;
    }

    location ~ ^/trada/buttercheck/assets/.*\\.mjs$ {
        root /path/to/trada-web-roots;
        try_files $uri =404;
    }

    location /trada/buttercheck/assets/ {
        root /path/to/trada-web-roots;
        try_files $uri =404;
    }

    location = /trada/buttercheck/release-metadata.json {
        root /path/to/trada-web-roots;
        try_files /buttercheck/release-metadata.json =404;
    }

    location /trada/buttercheck/ {
        root /path/to/trada-web-roots;
        try_files /buttercheck/index.html =404;
    }

    location /trada/ {`,
  )
  assert.ok(preRetireConf.includes('/trada/buttercheck/api/'))
  assert.ok(!postRetireConf.includes('/trada/buttercheck'))

  const runRealNginxInstall = (candidate, liveSite, backupPath, options = false) => {
    const args = [path.join(opsDir, 'install-nginx-config.sh'), candidate, liveSite, backupPath]
    if (options && typeof options === 'object' && options.restoreVerifiedSha256) {
      args.push('--restore-verified-sha256', options.restoreVerifiedSha256)
    } else if (options === true || (options && typeof options === 'object' && options.allowAdditions)) {
      args.push('--allow-managed-location-additions')
    }
    const res = spawnSync('bash', args, {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
    })
    if (res.status !== 0) {
      throw new Error(`install-nginx-config.sh failed (${res.status}): ${String(res.stderr || res.stdout).trim()}`)
    }
  }

  return { opsDir, preRetireConf, postRetireConf, runRealNginxInstall }
}

test('full retirement cutover restores archived pre-deploy Nginx or 503 maintenance gate on publicVerify failure, and surfaces restore failures loudly', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-apply-nginx-rb-'))
  try {
    const { opsDir, preRetireConf, postRetireConf, runRealNginxInstall } = setupRealNginxHarness(tmp)

    const makeFixture = (suffix) => {
      const sub = path.join(tmp, suffix)
      const deployRoot = path.join(sub, 'deploy')
      const systemdDir = path.join(sub, 'systemd')
      const prevRelease = path.join(deployRoot, 'releases', '111111111111-20261201T010000Z-100')
      const nextRelease = path.join(deployRoot, 'releases', '222222222222-20261204T010000Z-210')
      const nginxLiveSite = path.join(sub, 'live-formdesk.conf')
      const nginxCandidatePath = path.join(sub, 'candidate-formdesk.conf')
      mkdirSync(prevRelease, { recursive: true })
      mkdirSync(nextRelease, { recursive: true })
      mkdirSync(systemdDir, { recursive: true })
      const pactaUnit = makeUnitFile(systemdDir, 'trada-pacta.service', prevRelease)
      writeFileSync(nginxLiveSite, preRetireConf)
      writeFileSync(nginxCandidatePath, postRetireConf)
      const initialState = {
        schemaVersion: 1,
        currentRelease: '111111111111-20261201T010000Z-100',
        fullBaselineCommit: COMMIT_A,
        apps: {
          pacta: { frontendCommit: COMMIT_A, backendCommit: COMMIT_A, backendRelease: '111111111111-20261201T010000Z-100' },
          buttercheck: { frontendCommit: COMMIT_A, backendCommit: COMMIT_A, backendRelease: '111111111111-20261201T010000Z-100' },
        },
      }
      const initialOwnAssets = {
        pacta: ['pacta-old.js'],
        buttercheck: ['bc-old.js'],
        selector: ['selector-old.js'],
      }
      writeFileSync(path.join(deployRoot, 'state.json'), JSON.stringify(initialState, null, 2))
      writeFileSync(path.join(deployRoot, 'frontend-own-assets.json'), JSON.stringify(initialOwnAssets, null, 2))
      return { deployRoot, systemdDir, prevRelease, nextRelease, pactaUnit, nginxLiveSite, nginxCandidatePath, initialState, initialOwnAssets }
    }

    // 1. Non-migration publicVerify failure: forward cutover removed ButterCheck routes, rollback MUST restore preRetireConf cleanly
    {
      const fx = makeFixture('non-migration-rollback')
      let sawPostRetireDuringVerify = false
      await assert.rejects(
        () => applyRemoteDeploy(
          {
            mode: 'full',
            releaseId: '222222222222-20261204T010000Z-210',
            commit: COMMIT_B,
            deployRoot: fx.deployRoot,
            releaseDir: fx.nextRelease,
            backendApps: ['pacta'],
            frontendApps: [],
            lockHash: 'deadbeef01234567',
            requiresMaintenance: true,
            requiresMigration: false,
            nginxCandidatePath: fx.nginxCandidatePath,
            nginxLiveSite: fx.nginxLiveSite,
            nginxSitesEnabledDir: null,
            systemdDir: fx.systemdDir,
            opsDir,
          },
          {
            ensureAndLinkDeps: () => ({ cacheHit: true }),
            createDeployBackup: async () => ({ skipped: false, backupDir: path.join(fx.deployRoot, 'backups', 'b1') }),
            runSystemctl: () => {},
            runNginxInstall: runRealNginxInstall,
            healthProbe: async () => ({ appKey: 'pacta', ok: true, status: 200 }),
            verifyBackendRuntime: () => ({ appKey: 'pacta', pid: 4001 }),
            publicVerify: async () => {
              sawPostRetireDuringVerify = readFileSync(fx.nginxLiveSite, 'utf8') === postRetireConf
              throw new Error('simulated public endpoint failure')
            },
          },
        ),
        /Public verification failed and automatically rolled back/,
      )
      assert.equal(sawPostRetireDuringVerify, true)
      assert.equal(readFileSync(fx.nginxLiveSite, 'utf8'), preRetireConf)
      assert.match(readFileSync(fx.pactaUnit, 'utf8'), new RegExp(`WorkingDirectory=${fx.prevRelease}`))
      // Pre-deploy state.json and frontend-own-assets.json remain untouched after rollback
      assert.deepEqual(JSON.parse(readFileSync(path.join(fx.deployRoot, 'state.json'), 'utf8')), fx.initialState)
      assert.deepEqual(JSON.parse(readFileSync(path.join(fx.deployRoot, 'frontend-own-assets.json'), 'utf8')), fx.initialOwnAssets)
    }

    // 2. Migration publicVerify failure: forward cutover removed ButterCheck routes, failure MUST restore 503 maintenance gate
    {
      const fx = makeFixture('migration-regate')
      await assert.rejects(
        () => applyRemoteDeploy(
          {
            mode: 'full',
            releaseId: '222222222222-20261204T010000Z-211',
            commit: COMMIT_B,
            deployRoot: fx.deployRoot,
            releaseDir: fx.nextRelease,
            backendApps: ['pacta'],
            frontendApps: [],
            lockHash: 'deadbeef01234567',
            requiresMaintenance: true,
            requiresMigration: true,
            nginxCandidatePath: fx.nginxCandidatePath,
            nginxLiveSite: fx.nginxLiveSite,
            nginxSitesEnabledDir: null,
            systemdDir: fx.systemdDir,
            opsDir,
          },
          {
            ensureAndLinkDeps: () => ({ cacheHit: true }),
            createDeployBackup: async () => ({ skipped: false, backupDir: path.join(fx.deployRoot, 'backups', 'b2') }),
            runSystemctl: () => {},
            runNginxInstall: runRealNginxInstall,
            healthProbe: async () => ({ appKey: 'pacta', ok: true, status: 200 }),
            verifyBackendRuntime: () => ({ appKey: 'pacta', pid: 4002 }),
            publicVerify: async () => { throw new Error('post-migration verify failed') },
          },
        ),
        /re-enabled 503 maintenance gate/,
      )
      const restoredLive = readFileSync(fx.nginxLiveSite, 'utf8')
      assert.match(restoredLive, /TRADA_MAINTENANCE_UNIVERSAL_GATE/)
      assert.match(restoredLive, /return 503/)
      const archivedGate = readFileSync(path.join(fx.deployRoot, 'config-backups', 'nginx-maintenance-222222222222-20261204T010000Z-211.conf'), 'utf8')
      assert.equal(restoredLive, archivedGate)
    }

    // 3. Explicit error when non-migration Nginx restore fails (tampered archive MUST NOT be swallowed or falsely report rolled back)
    {
      const fx = makeFixture('non-migration-restore-error')
      const err = await applyRemoteDeploy(
        {
          mode: 'full',
          releaseId: '222222222222-20261204T010000Z-212',
          commit: COMMIT_B,
          deployRoot: fx.deployRoot,
          releaseDir: fx.nextRelease,
          backendApps: ['pacta'],
          frontendApps: [],
          lockHash: 'deadbeef01234567',
          requiresMaintenance: true,
          requiresMigration: false,
          nginxCandidatePath: fx.nginxCandidatePath,
          nginxLiveSite: fx.nginxLiveSite,
          nginxSitesEnabledDir: null,
          systemdDir: fx.systemdDir,
          opsDir,
        },
        {
          ensureAndLinkDeps: () => ({ cacheHit: true }),
          createDeployBackup: async () => ({ skipped: false, backupDir: path.join(fx.deployRoot, 'backups', 'b3') }),
          runSystemctl: () => {},
          runNginxInstall: runRealNginxInstall,
          healthProbe: async () => ({ appKey: 'pacta', ok: true, status: 200 }),
          verifyBackendRuntime: () => ({ appKey: 'pacta', pid: 4003 }),
          publicVerify: async () => {
            // Corrupt archived pre-deploy Nginx config so restore digest verification fails
            writeFileSync(path.join(fx.deployRoot, 'config-backups', 'nginx-before-222222222222-20261204T010000Z-212.conf'), 'corrupted')
            throw new Error('simulated verify failure')
          },
        },
      ).then(() => null, (e) => e)
      assert.ok(err instanceof Error)
      assert.match(err.message, /rollback FAILED/)
      assert.match(err.message, /digest mismatch/i)
      assert.doesNotMatch(err.message, /automatically rolled back/)
    }

    // 4. Explicit error when migration 503 maintenance gate restore fails (MUST NOT claim re-enabled 503)
    {
      const fx = makeFixture('migration-regate-error')
      const err = await applyRemoteDeploy(
        {
          mode: 'full',
          releaseId: '222222222222-20261204T010000Z-213',
          commit: COMMIT_B,
          deployRoot: fx.deployRoot,
          releaseDir: fx.nextRelease,
          backendApps: ['pacta'],
          frontendApps: [],
          lockHash: 'deadbeef01234567',
          requiresMaintenance: true,
          requiresMigration: true,
          nginxCandidatePath: fx.nginxCandidatePath,
          nginxLiveSite: fx.nginxLiveSite,
          nginxSitesEnabledDir: null,
          systemdDir: fx.systemdDir,
          opsDir,
        },
        {
          ensureAndLinkDeps: () => ({ cacheHit: true }),
          createDeployBackup: async () => ({ skipped: false, backupDir: path.join(fx.deployRoot, 'backups', 'b4') }),
          runSystemctl: () => {},
          runNginxInstall: runRealNginxInstall,
          healthProbe: async () => ({ appKey: 'pacta', ok: true, status: 200 }),
          verifyBackendRuntime: () => ({ appKey: 'pacta', pid: 4004 }),
          publicVerify: async () => {
            rmSync(path.join(fx.deployRoot, 'config-backups', 'nginx-maintenance-222222222222-20261204T010000Z-213.conf'))
            throw new Error('simulated migration verify failure')
          },
        },
      ).then(() => null, (e) => e)
      assert.ok(err instanceof Error)
      assert.match(err.message, /FAILED to restore 503 maintenance gate/)
      assert.doesNotMatch(err.message, /re-enabled 503 maintenance gate/)
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('full deploy rebuilds state.apps and frontend-own-assets.json from active manifest, pruning retired buttercheck while preserving selector', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'trada-apply-full-prune-'))
  try {
    const { opsDir, preRetireConf, postRetireConf, runRealNginxInstall } = setupRealNginxHarness(tmp)
    const deployRoot = path.join(tmp, 'deploy')
    const systemdDir = path.join(tmp, 'systemd')
    const prevRelease = path.join(deployRoot, 'releases', '111111111111-20261201T010000Z-100')
    const nextRelease = path.join(deployRoot, 'releases', '222222222222-20261204T020000Z-300')
    const stageRoot = path.join(nextRelease, '.frontend-stage')
    const nginxLiveSite = path.join(tmp, 'live-formdesk.conf')
    const nginxCandidatePath = path.join(tmp, 'candidate-formdesk.conf')
    mkdirSync(prevRelease, { recursive: true })
    mkdirSync(nextRelease, { recursive: true })
    mkdirSync(systemdDir, { recursive: true })
    writeFileSync(nginxLiveSite, preRetireConf)
    writeFileSync(nginxCandidatePath, postRetireConf)

    // Pre-retirement state.json & frontend-own-assets.json contain retired buttercheck key + shared selector
    const legacyApps = {
      buttercheck: { frontendCommit: COMMIT_A, backendCommit: COMMIT_A, backendRelease: '111111111111-20261201T010000Z-100' },
    }
    const legacyOwnAssets = {
      buttercheck: ['bc-legacy.js'],
      selector: ['selector-old.js'],
    }
    const webRoots = { selector: path.join(tmp, 'www', 'selector') }
    mkdirSync(path.join(webRoots.selector, 'assets'), { recursive: true })
    writeFileSync(path.join(webRoots.selector, 'index.html'), 'selector-v1')
    writeFileSync(path.join(webRoots.selector, 'assets', 'selector-old.js'), 'old-sel')

    for (const appKey of ALL_APP_KEYS) {
      legacyApps[appKey] = { frontendCommit: COMMIT_A, backendCommit: COMMIT_A, backendRelease: '111111111111-20261201T010000Z-100' }
      legacyOwnAssets[appKey] = [`${appKey}-old.js`]
      webRoots[appKey] = path.join(tmp, 'www', appKey)
      mkdirSync(path.join(webRoots[appKey], 'assets'), { recursive: true })
      writeFileSync(path.join(webRoots[appKey], 'index.html'), `${appKey}-v1`)
      writeFileSync(path.join(webRoots[appKey], 'assets', `${appKey}-old.js`), `old-${appKey}`)

      mkdirSync(path.join(stageRoot, appKey, 'assets'), { recursive: true })
      writeFileSync(path.join(stageRoot, appKey, 'index.html'), `${appKey}-v2`)
      writeFileSync(path.join(stageRoot, appKey, 'assets', `${appKey}-new.js`), `new-${appKey}`)
    }
    mkdirSync(path.join(stageRoot, 'selector', 'assets'), { recursive: true })
    writeFileSync(path.join(stageRoot, 'selector', 'index.html'), 'selector-v2')
    writeFileSync(path.join(stageRoot, 'selector', 'assets', 'selector-new.js'), 'new-sel')

    makeUnitFile(systemdDir, 'passauth.service', prevRelease)
    makeUnitFile(systemdDir, 'formdesk.service', prevRelease)
    makeUnitFile(systemdDir, 'trada-stoka.service', path.join(prevRelease, 'backend/apps/stoka'))
    makeUnitFile(systemdDir, 'seal.service', prevRelease)
    makeUnitFile(systemdDir, 'expenses.service', prevRelease)
    makeUnitFile(systemdDir, 'trada-richer.service', path.join(prevRelease, 'backend/apps/richer'))
    makeUnitFile(systemdDir, 'calculator.service', prevRelease)
    makeUnitFile(systemdDir, 'trada-folio.service', prevRelease)
    makeUnitFile(systemdDir, 'trada-label.service', prevRelease)
    makeUnitFile(systemdDir, 'trada-pacta.service', prevRelease)

    writeFileSync(path.join(deployRoot, 'state.json'), JSON.stringify({
      schemaVersion: 1,
      currentRelease: '111111111111-20261201T010000Z-100',
      fullBaselineCommit: COMMIT_A,
      apps: legacyApps,
    }, null, 2))
    writeFileSync(path.join(deployRoot, 'frontend-own-assets.json'), JSON.stringify(legacyOwnAssets, null, 2))

    const res = await applyRemoteDeploy(
      {
        mode: 'full',
        releaseId: '222222222222-20261204T020000Z-300',
        commit: COMMIT_B,
        deployRoot,
        releaseDir: nextRelease,
        frontendStageRoot: stageRoot,
        frontendApps: [...ALL_APP_KEYS],
        backendApps: [...ALL_APP_KEYS],
        lockHash: 'deadbeef01234567',
        requiresMaintenance: true,
        requiresMigration: false,
        nginxCandidatePath,
        nginxLiveSite,
        nginxSitesEnabledDir: null,
        webRoots,
        systemdDir,
        opsDir,
      },
      {
        acquireStokaLock: async () => ({ assertHeld: () => {}, release: async () => {} }),
        ensureAndLinkDeps: () => ({ cacheHit: true }),
        createDeployBackup: async () => ({ skipped: false, backupDir: path.join(deployRoot, 'backups', 'full-ok') }),
        runSystemctl: () => {},
        runNginxInstall: runRealNginxInstall,
        healthProbe: async (appKey) => ({ appKey, ok: true, status: 200 }),
        verifyBackendRuntime: (appKey) => ({ appKey, pid: 5000 }),
        publicVerify: async () => ({ verified: true }),
      },
    )

    assert.equal(res.ok, true)
    assert.equal(readFileSync(nginxLiveSite, 'utf8'), postRetireConf)

    const nextState = JSON.parse(readFileSync(path.join(deployRoot, 'state.json'), 'utf8'))
    assert.deepEqual(Object.keys(nextState.apps).sort(), [...ALL_APP_KEYS].sort())
    assert.equal('buttercheck' in nextState.apps, false)
    for (const appKey of ALL_APP_KEYS) {
      assert.equal(nextState.apps[appKey].frontendCommit, COMMIT_B)
      assert.equal(nextState.apps[appKey].backendCommit, COMMIT_B)
    }

    const nextOwnAssets = JSON.parse(readFileSync(path.join(deployRoot, 'frontend-own-assets.json'), 'utf8'))
    assert.equal('buttercheck' in nextOwnAssets, false)
    assert.deepEqual(nextOwnAssets.selector, ['selector-new.js'])
    assert.deepEqual(Object.keys(nextOwnAssets).sort(), [...ALL_APP_KEYS, 'selector'].sort())
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
