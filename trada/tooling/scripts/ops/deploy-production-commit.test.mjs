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
import { remoteUrl, deployFixture, runRemote, deployBackupScript, executable, productionHead, createCommittedDeployRepository, productionDeployArgs, launcherTransportEnv } from './deploy-production-fixtures.mjs'
import { liveSnapshot } from './deploy-production-remote-fixtures.mjs'

test('success commits the release only after internal, edge and normal-TLS checks', async () => {
  const remote = await readFile(remoteUrl, 'utf8')
  const internalHealth = remote.lastIndexOf('127.0.0.1:3000/api/health')
  const finalNginx = remote.lastIndexOf('run_with_stoka_lock_watchdog install_final_nginx')
  const retiredEdgeHealth = remote.lastIndexOf('fapiao-retired-edge')
  const retiredLegacyEdgeHealth = remote.lastIndexOf('fapiaorule-retired-edge')
  const publicRetiredHealth = remote.lastIndexOf('public-fapiao-retired')
  const publicLegacyRetiredHealth = remote.lastIndexOf('public-fapiaorule-retired')
  const commitRelease = remote.indexOf('commit_current_release')

  assert.ok(internalHealth >= 0 && internalHealth < commitRelease)
  assert.ok(finalNginx >= 0 && finalNginx < retiredEdgeHealth && retiredEdgeHealth < retiredLegacyEdgeHealth)
  assert.ok(retiredLegacyEdgeHealth < commitRelease)
  assert.ok(publicRetiredHealth >= 0 && publicRetiredHealth < commitRelease)
  assert.ok(publicLegacyRetiredHealth >= 0 && publicLegacyRetiredHealth < commitRelease)
  assert.match(remote, /STOKA_INITIAL_ADMIN_PASSWORD/)
  assert.match(remote, /remove_legacy_stoka_initial_admin_password/)
  assert.match(remote, /systemctl enable seal/)
  assert.doesNotMatch(remote, /systemctl disable --now fapiaorule/)
  assert.match(remote, /systemctl enable expenses/)
  assert.match(remote, /systemctl enable calculator/)
  assert.match(remote, /systemctl enable trada-folio/)
  assert.match(remote, /install-nginx-config\.sh[\s\S]*--allow-managed-location-additions/)
  assert.match(remote, /systemd-analyze verify[\s\S]*passauth_unit_stage[\s\S]*seal_unit_stage[\s\S]*expenses_unit_stage/)
  assert.doesNotMatch(remote, /fapiaorule_unit_stage/)
  assert.doesNotMatch(remote, /WorkingDirectory="/)
  assert.doesNotMatch(remote, /EnvironmentFile="/)

  const sealUnit = remote.match(/SEAL_UNIT_CONTENT[\s\S]*?SEAL_UNIT_CONTENT_END/)?.[0] ?? remote
  assert.doesNotMatch(sealUnit, /SESSION_COOKIE_PATH/)
  const expensesUnit = remote.match(/EXPENSES_UNIT_CONTENT[\s\S]*?EXPENSES_UNIT_CONTENT_END/)?.[0] ?? remote
  assert.match(expensesUnit, /PLATFORM_AUTH_MODE=required/)
  assert.match(expensesUnit, /PORT=8794/)
  assert.match(expensesUnit, /EnvironmentFile=\$expenses_env_file_unit/)
  assert.match(expensesUnit, /Environment="EXPENSES_STORAGE_DIR=\$expenses_storage_dir_unit"/)
  assert.match(expensesUnit, /ReadWritePaths=.*"\$expenses_storage_dir_unit"/)
  assert.doesNotMatch(expensesUnit, /SESSION_COOKIE_PATH/)
  assert.ok(remote.lastIndexOf('public-expenses') < commitRelease)
  assert.ok(remote.lastIndexOf('public-calculator') < commitRelease)
  assert.ok(remote.lastIndexOf('public-folio') < commitRelease)
})

test('retired Fapiao artifacts refuse deployment without touching legacy data or current services', async () => {
  for (const artifact of ['legacy-installation', 'sqlite', '-wal', '-shm', '-journal', 'uploads', 'dangling-link', 'loaded-service']) {
    const fixture = await deployFixture({ legacyFapiao: artifact === 'legacy-installation' })
    try {
      fixture.args[22] = Buffer.from(fixture.fapiaoruleWeb).toString('base64')
      fixture.args[23] = Buffer.from(fixture.fapiaoruleSqlite).toString('base64')
      fixture.args[24] = Buffer.from(fixture.fapiaoruleStorage).toString('base64')
      await mkdir(path.dirname(fixture.fapiaoruleSqlite), { recursive: true })
      let residue
      if (artifact === 'sqlite' || artifact.startsWith('-')) {
        residue = `${fixture.fapiaoruleSqlite}${artifact === 'sqlite' ? '' : artifact}`
        await writeFile(residue, 'retired evidence retained')
      } else if (artifact === 'uploads') {
        await mkdir(fixture.fapiaoruleStorage)
      } else if (artifact === 'dangling-link') {
        await symlink(path.join(fixture.root, 'missing-target'), fixture.fapiaoruleSqlite)
      }
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', artifact === 'loaded-service'
        ? { TRADA_TEST_FAPIAO_LOAD_STATE: 'loaded' } : {})
      assert.notEqual(result.status, 0, artifact)
      assert.match(result.stderr, /Retired Fapiao/, artifact)
      assert.deepEqual(await liveSnapshot(fixture), before, artifact)
      if (residue) assert.equal(await readFile(residue, 'utf8'), 'retired evidence retained')
      const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
      assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:(restart|stop|disable|enable) /)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('retired Fapiao canonical residue refuses deployment when every optional path is empty', async () => {
  for (const canonicalPath of [
    '/var/www/fapiaorule', '/var/lib/fapiaorule/fapiaorule.sqlite',
    '/var/lib/fapiaorule/fapiaorule.sqlite-wal', '/var/lib/fapiaorule/fapiaorule.sqlite-shm',
    '/var/lib/fapiaorule/fapiaorule.sqlite-journal', '/var/lib/fapiaorule/uploads',
  ]) {
    const fixture = await deployFixture()
    try {
      assert.deepEqual(fixture.args.slice(22, 25), ['', '', ''])
      const residue = path.join(fixture.root, 'canonical-retired-residue')
      await writeFile(residue, 'retired evidence retained')
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', {
        TRADA_TEST_CANONICAL_FAPIAO_PATH: canonicalPath,
        TRADA_TEST_CANONICAL_FAPIAO_FIXTURE: residue,
      })
      assert.notEqual(result.status, 0, canonicalPath)
      assert.match(result.stderr, /Retired Fapiao artifact remains/, canonicalPath)
      assert.deepEqual(await liveSnapshot(fixture), before)
      assert.equal(await readFile(residue, 'utf8'), 'retired evidence retained')
      assert.doesNotMatch(await readFile(path.join(fixture.state, 'log'), 'utf8'),
        /nginx-install:maintenance|systemctl:(restart|stop|disable|enable) /)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('retired Fapiao backup commands are unavailable and create no artifacts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-retired-backup-cli-'))
  try {
    for (const mode of ['inventory', 'retirement-manifest']) {
      const result = spawnSync(process.execPath, [deployBackupScript, mode, '--directory', root], { encoding: 'utf8' })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /Usage:/)
      assert.deepEqual(await readdir(root), [])
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('later releases need no Fapiao retirement paths after the legacy unit and static root are gone', async () => {
  const fixture = await deployFixture({ legacyFapiao: false })
  try {
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.equal((await liveSnapshot(fixture)).fapiaoruleEnabled, 'not-found')
    await assert.rejects(
      stat(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/retirement')),
      /ENOENT/,
    )
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /fapiaorule-final-retirement|retirement\/fapiaorule\.sqlite/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('retired Fapiao route exposure rolls back and does not commit current release', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const currentPath = path.join(fixture.remoteRoot, '.trada-deploy/current')
    const currentBefore = await realpath(currentPath)
    const result = runRemote(fixture, '', { TRADA_TEST_RETIRED_ROUTE_STATUS: '200' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /fapiao-retired/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.equal((await liveSnapshot(fixture)).folioEnabled, 'not-found')
    await assert.rejects(readFile(path.join(fixture.units, 'trada-folio.service')), /ENOENT/)
    assert.equal(await realpath(currentPath), currentBefore)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked build failure performs zero live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'build')
    assert.notEqual(result.status, 0)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
    assert.doesNotMatch(log, /lock-session-start/)
    await assert.rejects(readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('Folio private env is mandatory before building or changing the live release', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    await rm(fixture.folioEnv)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Folio production env and config files must exist/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)|docker:.*\bbuild\b/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked late-health failure restores static roots, units, env, Seal enablement and old Stoka image', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'late-health')
    assert.notEqual(result.status, 0, result.stdout)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.equal((await liveSnapshot(fixture)).folioEnabled, 'not-found')
    await assert.rejects(readFile(path.join(fixture.units, 'trada-folio.service')), /ENOENT/)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /\/remote$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /docker:image tag old-image stoka-app:latest/)
    assert.match(log, /docker:.*\bup\b.*--no-build/)
    assert.match(log, /systemctl:disable seal/)
    assert.match(log, /lock-session-start/)
    assert.match(log, /lock-session-end/)
    assert.equal((log.match(/^nginx-install:maintenance$/gm) ?? []).length, 2, log)
    assert.equal((log.match(/nginx-install:final/g) ?? []).length, 1, log)
    const rollbackMaintenance = log.lastIndexOf('nginx-install:maintenance')
    const rollbackContainer = log.lastIndexOf('docker:image tag old-image stoka-app:latest')
    const nginxRestoreReload = log.lastIndexOf('systemctl:reload nginx')
    assert.ok(rollbackMaintenance >= 0 && rollbackContainer > rollbackMaintenance, log)
    assert.ok(nginxRestoreReload > rollbackContainer, log)
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('rollback restores an existing Folio service and its verified SQLite backup', async () => {
  const fixture = await deployFixture()
  try {
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-trada-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(path.join(fixture.state, 'active-trada-folio'), 'active\n')
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'late-health')
    assert.notEqual(result.status, 0, result.stdout)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:is-active --quiet trada-folio/)
    assert.match(log, /node:.*create-deploy-backups\.mjs sqlite .*--database-identity folio/)
    assert.match(log, /nginx-install:final/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('existing Folio service without SQLite database refuses release before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    await rm(path.join(fixture.root, 'folio-data/folio.sqlite'))
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-trada-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(path.join(fixture.state, 'active-trada-folio'), 'active\n')
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Folio production projection identity preflight failed/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('failed release accumulates and reports candidate and rollback image cleanup failures', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_IMAGE_CLEANUP: 'both' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /candidate image cleanup failed/i)
    assert.match(result.stderr, /rollback image cleanup failed/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /docker:image-rm-failed:trada-stoka-candidate:test-release/)
    assert.match(log, /docker:image-rm-failed:trada-stoka-rollback:test-release/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('rollback stops before restoring the old stack when the maintenance gate cannot be reactivated', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_MAINTENANCE_ROLLBACK: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /maintenance|Rollback incomplete/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /nginx-install:maintenance-attempt:2/)
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
    assert.doesNotMatch(log, /mv:.*\.trada-old-test-release .*\/web\/(?:passauth|selector|formdesk|seal|expenses|calculator)/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'),
      'utf8',
    )
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('every staged web and unit swap midpoint restores untouched live surfaces', async () => {
  for (const failAt of [
    'after-passauth-swap', 'after-selector-swap', 'after-formdesk-swap', 'after-seal-swap', 'after-expenses-swap', 'after-calculator-swap', 'before-stoka-static-swap', 'after-stoka-static-swap',
    'after-passauth-unit-swap', 'after-formdesk-unit-swap', 'after-seal-unit-swap', 'after-expenses-unit-swap', 'after-calculator-unit-swap',
  ]) {
    const fixture = await deployFixture()
    try {
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, failAt)
      assert.notEqual(result.status, 0, failAt)
      assert.deepEqual(await liveSnapshot(fixture), before, failAt)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('an early restore failure is accumulated even when later rollback checks succeed', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_RESTORE: '1' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Rollback incomplete/)
    assert.match(result.stderr, /Rollback evidence retained/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'), 'utf8')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:is-active --quiet seal/)
    assert.equal([...log.matchAll(/docker:.*\bup\b/g)].length, 3)
    assert.equal([...log.matchAll(/docker:compose -p richer .*\bup\b/g)].length, 2)
    assert.equal([...log.matchAll(/docker:compose -p stoka .*\bup\b/g)].length, 1)
    assert.doesNotMatch(log, /systemctl:reload nginx/)
    await readFile(path.join(fixture.state, 'maintenance-active'), 'utf8')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked successful deployment commits current release and removes only the legacy Stoka password', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    const after = await liveSnapshot(fixture)
    assert.ok(after.web.every((value) => value.startsWith('new-')))
    assert.ok(after.units.every((value) => value?.includes('/.trada-deploy/releases/test-release')))
    assert.doesNotMatch(after.units[2], /SESSION_COOKIE_PATH/)
    assert.doesNotMatch(after.env, /^STOKA_INITIAL_ADMIN_PASSWORD=/m)
    assert.match(after.env, /^STOKA_POSTGRES_PASSWORD=test-only$/m)
    assert.equal((await stat(path.join(fixture.remoteRoot, 'backend/apps/stoka/.env'))).mode & 0o777, 0o600)
    assert.equal(after.sealEnabled, 'enabled')
    assert.equal(after.expensesEnabled, 'enabled')
    assert.equal(after.calculatorEnabled, 'enabled')
    assert.equal(after.folioEnabled, 'enabled')
    assert.match(after.units.at(-1) ?? '', /backend\/apps\/folio run start/)
    assert.equal(after.fapiaoruleEnabled, 'not-found')
    assert.equal(after.fapiaoruleUnit, null)
    assert.equal(after.fapiaoruleActive, false)
    assert.equal(after.fapiaoruleStatic, null)
    assert.equal(after.dockerImage, 'new-image')
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json'), 'utf8')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /lock-session-start/)
    assert.match(log, /lock-session-end/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('explicit full release onboards ButterCheck when the previous eight-App runtime has no service or static root', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.web.buttercheck, { recursive: true, force: true })
    await rm(path.join(fixture.units, 'trada-buttercheck.service'), { force: true })
    await rm(path.join(fixture.state, 'active-trada-buttercheck'), { force: true })
    await rm(path.join(fixture.state, 'enabled-trada-buttercheck'), { force: true })

    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(await readFile(path.join(fixture.web.buttercheck, 'index.txt'), 'utf8'), /new-frontend\/apps\/buttercheck\/dist/)
    assert.match(await readFile(path.join(fixture.units, 'trada-buttercheck.service'), 'utf8'), /MemoryMax=1024M/)
    assert.equal((await readFile(path.join(fixture.state, 'enabled-trada-buttercheck'), 'utf8')).trim(), 'enabled')
    assert.equal((await readFile(path.join(fixture.state, 'active-trada-buttercheck'), 'utf8')).trim(), 'active')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:restart .*trada-buttercheck/)
    const initialize = log.indexOf('buttercheck/dist-server/server/initializePermissions.js')
    assert.ok(initialize >= 0 && initialize < log.search(/systemctl:restart .*trada-buttercheck/), log)
    assert.match(await readFile(path.join(fixture.units, 'trada-buttercheck.service'), 'utf8'), /buttercheck-permissions\.sqlite/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('failed first ButterCheck full release removes the newly created service and static root', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.web.buttercheck, { recursive: true, force: true })
    await rm(path.join(fixture.units, 'trada-buttercheck.service'), { force: true })
    await rm(path.join(fixture.state, 'active-trada-buttercheck'), { force: true })
    await rm(path.join(fixture.state, 'enabled-trada-buttercheck'), { force: true })

    const result = runRemote(fixture, 'after-buttercheck-unit-swap')
    assert.equal(result.status, 97, result.stderr)
    await assert.rejects(readFile(path.join(fixture.web.buttercheck, 'index.txt')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.units, 'trada-buttercheck.service')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.state, 'active-trada-buttercheck')), /ENOENT/)
    assert.equal((await readFile(path.join(fixture.state, 'enabled-trada-buttercheck'), 'utf8')).trim(), 'disabled')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('first Label full release creates an isolated unit and static root', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.web.label, { recursive: true, force: true })
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), /new-frontend\/apps\/label\/dist/)
    const unit = await readFile(path.join(fixture.units, 'trada-label.service'), 'utf8')
    assert.match(unit, /Environment=PORT=8799/)
    assert.match(unit, /EnvironmentFile=/)
    assert.match(unit, /backend\/apps\/label run start/)
    assert.equal((await readFile(path.join(fixture.state, 'enabled-trada-label'), 'utf8')).trim(), 'enabled')
    assert.equal((await readFile(path.join(fixture.state, 'active-trada-label'), 'utf8')).trim(), 'active')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /frontend-release-artifacts\.mjs candidate-paths/)
    assert.match(log, /--database-identity label --required-table label_user_templates|--optional-database-identities label/)
    assert.match(log, /systemctl:restart .*trada-label/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('missing private Label configuration blocks full release before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.labelEnv)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Label production env, runtime paths, and matching Folio service token are required/)
    assert.equal(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), 'old-label\n')
    await assert.rejects(readFile(path.join(fixture.units, 'trada-label.service')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('Label env cannot redirect the service to an unbacked SQLite path', async () => {
  const fixture = await deployFixture()
  try {
    await writeFile(fixture.labelEnv, 'SQLITE_PATH=/tmp/unbacked-label.sqlite\nFOLIO_BASE_URL=http://127.0.0.1:8797\nPLATFORM_AUTH_MODE=required\nPLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176\nPLATFORM_SESSION_COOKIE_NAME=passauth_session\nFOLIO_LABEL_TOKEN=synthetic-label-folio-token-0123456789\n', { mode: 0o600 })
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Label production env, runtime paths, and matching Folio service token are required/)
    assert.equal(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), 'old-label\n')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('missing Folio-side Label token blocks full release before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const folioEnv = await readFile(fixture.folioEnv, 'utf8')
    await writeFile(fixture.folioEnv, folioEnv.replace(/^FOLIO_LABEL_TOKEN=.*\n/m, ''), { mode: 0o600 })
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Label production env, runtime paths, and matching Folio service token are required/)
    assert.equal(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), 'old-label\n')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('first Label release refuses a dangling SQLite symlink before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    await symlink(path.join(fixture.root, 'missing-label.sqlite'), path.join(fixture.root, 'label-data/label.sqlite'))
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Label SQLite database path must not be a symbolic link/)
    assert.equal(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), 'old-label\n')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('failed first Label full release removes its new unit and static root', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.web.label, { recursive: true, force: true })
    const result = runRemote(fixture, 'after-label-unit-swap')
    assert.equal(result.status, 97, result.stderr)
    await assert.rejects(readFile(path.join(fixture.web.label, 'index.txt')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.units, 'trada-label.service')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.state, 'active-trada-label')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('successful deployment retains only the current and previous releases regardless of SHA ordering', async () => {
  const fixture = await deployFixture()
  const releases = path.join(fixture.remoteRoot, '.trada-deploy', 'releases')
  const previousRelease = path.join(releases, 'zz-previous-release')
  const staleReleases = [
    path.join(releases, 'zzz-stale-release'),
    path.join(releases, 'yyy-stale-release'),
  ]
  try {
    await Promise.all([
      mkdir(path.join(previousRelease, 'backend/apps/stoka'), { recursive: true }),
      mkdir(path.join(previousRelease, 'backend/apps/richer'), { recursive: true }),
      ...staleReleases.map((directory) => mkdir(directory, { recursive: true })),
    ])
    await writeFile(path.join(previousRelease, 'backend/apps/stoka/docker-compose.yml'), 'services: {}\n')
    await writeFile(path.join(previousRelease, 'backend/apps/richer/docker-compose.yml'), 'services: {}\n')
    await rm(path.join(fixture.remoteRoot, '.trada-deploy', 'current'))
    await symlink(previousRelease, path.join(fixture.remoteRoot, '.trada-deploy', 'current'))

    const result = runRemote(fixture)

    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual((await readdir(releases)).sort(), ['test-release', 'zz-previous-release'])
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('successful release reports cleanup failure with a warning and nonzero status without rollback', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_SUCCESS_CLEANUP: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /committed.*cleanup|cleanup.*operator attention/i)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /rm:injected-success-cleanup-failure/)
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment lock and systemd-unit uncertainty fail before any live mutation', async () => {
  for (const [name, env] of [
    ['lock', { TRADA_TEST_LOCK_CONFLICT: '1' }],
    ['running-job', { TRADA_TEST_RUNNING_JOB_CONFLICT: '1' }],
    ['systemd-unit', { TRADA_TEST_UNIT_VERIFY_FAIL: '1' }],
  ]) {
    const fixture = await deployFixture()
    try {
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', env)
      assert.notEqual(result.status, 0, name)
      if (name === 'running-job') {
        assert.match(result.stderr, /running restore or backup/i)
      }
      assert.deepEqual(await liveSnapshot(fixture), before, name)
      const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
      if (name === 'lock' || name === 'running-job') {
        assert.equal(log.match(/lock-session-start/g)?.length, 1, `${name}: ${log}`)
      }
      assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/, name)
      assert.doesNotMatch(log, /docker:.*\bup\b/, name)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('current-release commit failure rolls back while the Stoka deploy lock is still held', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_CURRENT_COMMIT: '1' })
    assert.notEqual(result.status, 0)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const rollbackIndex = log.lastIndexOf('docker:image tag old-image stoka-app:latest')
    const lockEndIndex = log.lastIndexOf('lock-session-end')
    assert.ok(rollbackIndex >= 0 && lockEndIndex > rollbackIndex, 'rollback must complete before lock release')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('lock-release failure after healthy commit preserves the committed release without rollback', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_LOCK_RELEASE_FAIL: '1' })
    assert.notEqual(result.status, 0)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('tools-only controller commits tooling identity without touching any live application surface', async () => {
  const fixture = await deployFixture()
  await executable(path.join(fixture.bin, 'node'), `#!/usr/bin/env bash\nif [[ \"$1\" == *verify-release-coverage.mjs ]]; then [[ \"\${3:-}\" == --installed ]]; exit $?; fi\nexec '${process.execPath}' \"$@\"\n`)
  try {
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    const incoming = path.join(deployRoot, 'incoming-test-release')
    const runtime = path.join(deployRoot, 'releases', 'runtime')
    await mkdir(runtime, { recursive: true })
    await rm(path.join(deployRoot, 'current'))
    await symlink(runtime, path.join(deployRoot, 'current'))
    await rm(path.join(incoming, '.trada-force-full'))
    await writeFile(path.join(incoming, '.trada-tools-only'), '')
    const toolPath = 'trada/tooling/scripts/ops/deploy-production-remote.sh'
    await writeFile(path.join(incoming, toolPath), await readFile(remoteUrl))
    const hashEntry = (bytes) => `100644:${createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')}`
    await mkdir(path.dirname(path.join(runtime, toolPath)), { recursive: true })
    await writeFile(path.join(runtime, toolPath), 'old tooling\n')
    const oldCommit = 'a'.repeat(40)
    for (const [root, commit] of [[runtime, oldCommit], [incoming, productionHead]]) {
      const bytes = await readFile(path.join(root, toolPath))
      await chmod(path.join(root, toolPath), 0o644)
      await writeFile(path.join(root, '.trada-source.json'), JSON.stringify({ schemaVersion: 1, commit, nginxHash: `sha256:${'e'.repeat(64)}`, files: { [toolPath]: hashEntry(bytes) } }))
      await writeFile(path.join(root, '.trada-release.json'), JSON.stringify({ source: { commit, dirty: false } }))
    }
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, new RegExp(`TRADA_DEPLOY_RESULT tooling - ${productionHead}`))
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.equal(await realpath(path.join(deployRoot, 'current')), runtime)
    const state = JSON.parse(await readFile(path.join(deployRoot, 'tooling-source.json'), 'utf8'))
    assert.equal(state.toolCommit, productionHead)
    assert.equal(state.runtimeCommit, oldCommit)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8').catch(() => '')
    assert.doesNotMatch(log, /npm:|nginx-install:|systemctl:(?:stop|start|restart)|pg_dump|docker:.*(?:build|up)/)
    assert.doesNotMatch(log, /frontend-release-artifacts\.mjs candidate-paths/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('controller refuses unavailable automatic baseline before build or live mutation', async () => {
  const fixture = await deployFixture()
  await executable(path.join(fixture.bin, 'node'), `#!/usr/bin/env bash\nif [[ \"$1\" == *verify-release-coverage.mjs ]]; then [[ \"\${3:-}\" == --installed ]]; exit $?; fi\nexec '${process.execPath}' \"$@\"\n`)
  try {
    const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
    await rm(path.join(incoming, '.trada-force-full'))
    await writeFile(path.join(incoming, '.trada-source.json'), JSON.stringify({ schemaVersion: 1, commit: productionHead, nginxHash: `sha256:${'e'.repeat(64)}`, files: { 'README.md': `100644:${'a'.repeat(40)}` } }))
    await writeFile(path.join(incoming, '.trada-release.json'), JSON.stringify({ source: { commit: productionHead, dirty: false } }))
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stdout + result.stderr, /production-source-baseline-unavailable/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8').catch(() => '')
    assert.doesNotMatch(log, /npm:|nginx-install:|systemctl:(?:stop|start|restart)|pg_dump/)
    assert.doesNotMatch(log, /frontend-release-artifacts\.mjs candidate-paths/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

for (const proofFails of [false, true]) {
  test(`launcher independently proves tooling-only state${proofFails ? ' and rejects failed proof' : ' without business probes'}`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'trada-tooling-launcher-'))
    try {
      const bin = path.join(root, 'bin'), key = path.join(root, 'key.pem'), nginxConfig = path.join(root, 'nginx.conf'), log = path.join(root, 'proof.log')
      await mkdir(bin)
      await writeFile(key, 'fixture-only'); await writeFile(nginxConfig, 'fixture nginx')
      const committedDeploy = await createCommittedDeployRepository(root)
      await executable(path.join(bin, 'git'), '#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
      await executable(path.join(bin, 'rsync'), '#!/usr/bin/env bash\n[[ "$*" != *--version* ]]\n')
      await executable(path.join(bin, 'ssh'), `#!/usr/bin/env bash
if [[ "$*" == *' proof '* ]]; then
  printf 'independent-proof\\n' >> "$TRADA_TEST_PUBLIC_LOG"
  [[ "$*" == *"$TRADA_TEST_COMMIT"* && "$*" == *'readlink -f'* ]] || exit 92
  exit ${proofFails ? 71 : 0}
fi
printf 'TRADA_DEPLOY_RESULT tooling - %s\\n' "$TRADA_TEST_COMMIT"
`)
      await executable(path.join(bin, 'curl'), '#!/usr/bin/env bash\nprintf unexpected-business-probe >> "$TRADA_TEST_PUBLIC_LOG"\nexit 91\n')
      const result = spawnSync('bash', [...productionDeployArgs(committedDeploy.head), '--tools-only'], {
        cwd: process.cwd(), encoding: 'utf8', env: { ...launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root, transportMarker: path.join(root, 'transport') }), TRADA_TEST_COMMIT: committedDeploy.head, TRADA_TEST_PUBLIC_LOG: log },
      })
      assert.equal(result.status, proofFails ? 71 : 0, result.stderr)
      assert.equal(await readFile(log, 'utf8'), 'independent-proof\n')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
}

test('installed maintenance coverage failure blocks the controller before build, backup or live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_COVERAGE_CONFLICT: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stdout + result.stderr, /release coverage mismatch/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /verify-release-coverage\.mjs .* --installed/)
    assert.doesNotMatch(log, /npm:|nginx-install:|systemctl:(?:stop|start|restart)|pg_dump|docker:.*(?:build|up)/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})
