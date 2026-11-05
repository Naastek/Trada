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
import { failedReadModelRecoveryFixture, readModelControllerFixture, assertReadModelRecovery, runRemoteAsync, waitForPath, addPrebuiltControllerFixture } from './deploy-production-remote-fixtures.mjs'
import { runRemote, productionHead, deployFixture, createCommittedDeployRepository, executable, launcherTransportEnv, productionDeployArgs } from './deploy-production-fixtures.mjs'

test('formal failed-commit recovery runs the full controller and activates only the new SHA', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.equal(result.status, 0, result.stdout + result.stderr + await readFile(path.join(fixture.state, 'log'), 'utf8'))
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'active')
    assert.equal(journal.commit, productionHead)
    assert.equal(journal.previousBindings.at(-1).commit, fixture.failedCommit)
    assert.deepEqual(journal.history.map(item => item.phase), ['prepared', 'initializing', 'recovery-required', 'prepared', 'initializing', 'validating', 'active'])
    assert.equal(await realpath(path.join(fixture.remoteRoot, '.trada-deploy/current')), journal.releasePath)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.ok(log.indexOf('read-model-guard:prepare-failed-commit') < log.indexOf('systemctl:restart trada-folio'), log)
    assert.ok(log.indexOf('read-model:readiness') < log.lastIndexOf('nginx-install:final'), log)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('failed-commit recovery rejects wrong failed SHA before build or backup', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
    await writeFile(path.join(incoming, '.trada-folio-read-model-recovery'), 'e'.repeat(40) + '\n')
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.notEqual(result.status, 0)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'recovery-required')
    assert.equal(journal.commit, fixture.failedCommit)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /npm:|pg_dump|docker:.*build|systemctl:stop/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('failed-commit recovery tooling stage proves scene without changing journal or business', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
    await rm(path.join(incoming, '.trada-force-full'))
    await rm(path.join(incoming, '.trada-folio-read-model'))
    await writeFile(path.join(incoming, '.trada-tools-only'), '')
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'recovery-required')
    assert.equal(journal.commit, fixture.failedCommit)
    const receipt = await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/folio-recovery-topology.txt'), 'utf8')
    assert.match(receipt, /proof=systemd,docker,static-bytes,postgres,maintenance/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /npm:|systemctl:restart|docker:.*build|read-model-guard:prepare-failed-commit/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('failed-commit recovery preserves maintenance and old current after a post-CAS fault', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    const result = runRemote(fixture, 'folio-read-model-fenced', fixture.readModelEnv)
    assert.notEqual(result.status, 0)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'recovery-required')
    assert.equal(journal.commit, productionHead)
    assert.equal(journal.previousBindings.at(-1).commit, fixture.failedCommit)
    assert.equal(journal.previousRelease, fixture.remoteRoot)
    assert.equal(await realpath(path.join(fixture.remoteRoot, '.trada-deploy/current')), fixture.remoteRoot)
    await readFile(path.join(fixture.state, 'maintenance-active'))
    await assert.rejects(readFile(path.join(fixture.state, 'active-trada-folio')), /ENOENT/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest|retirement-database-restore/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('failed-commit recovery rejects static drift before build and keeps the failed journal', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    await writeFile(path.join(fixture.web.selector, 'index.txt'), 'drifted selector bytes\n')
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Recovery static bytes differ/)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.commit, fixture.failedCommit)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /npm:|pg_dump|docker:.*build/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model controller completes full cutover only after readiness and preserves a durable fence', async () => {
  const fixture = await readModelControllerFixture()
  try {
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.equal(result.status, 0, result.stderr)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'active')
    assert.deepEqual(journal.history.map(item => item.phase), ['prepared', 'initializing', 'validating', 'active'])
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.ok(log.indexOf('systemctl:stop trada-folio') < log.indexOf('secure-directory'), log)
    assert.ok(log.indexOf('install-fence') < log.indexOf('systemctl:restart trada-folio'), log)
    assert.ok(log.indexOf('projection-lock-transition') > log.indexOf('install-fence'), log)
    assert.ok(log.indexOf('projection-lock-transition') < log.indexOf('systemctl:restart trada-folio'), log)
    assert.ok(log.indexOf('read-model:readiness') > log.indexOf('projection-lock-transition'), log)
    assert.ok(log.indexOf('read-model:readiness') < log.lastIndexOf('nginx-install:final'), log)
    assert.doesNotMatch(await readFile(fixture.nginx, 'utf8'), /TRADA_MAINTENANCE_GATE/)
    assert.match(await readFile(path.join(fixture.cutover, 'runtime.env'), 'utf8'), /FOLIO_RUNTIME_MODE=read-model/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model committed release records bounded cleanup ownership after current switches', async () => {
  const fixture = await readModelControllerFixture()
  try {
    const obsolete = path.join(fixture.remoteRoot, '.trada-deploy/releases/obsolete-committed')
    await mkdir(obsolete, { recursive: true })
    await writeFile(path.join(obsolete, '.trada-release.json'), JSON.stringify({ source: { commit: 'a'.repeat(40), dirty: false } }))
    await writeFile(path.join(obsolete, '.trada-committed.json'), JSON.stringify({ schemaVersion: 1, root: obsolete, commit: 'a'.repeat(40), previousRelease: fixture.remoteRoot }))
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const current = await realpath(path.join(fixture.remoteRoot, '.trada-deploy/current'))
    const receipt = JSON.parse(await readFile(path.join(current, '.trada-committed.json'), 'utf8'))
    assert.equal(receipt.commit, productionHead)
    assert.equal(receipt.root, current)
    await assert.rejects(stat(obsolete), /ENOENT/)
    for (const live of Object.values(fixture.web)) {
      await readFile(path.join(live, 'index.txt'))
      await assert.rejects(stat(path.join(path.dirname(live), `.${path.basename(live)}.trada-old-test-release`)), /ENOENT/)
    }
    await readFile(path.join(fixture.cutover, 'pending.json'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release-quiesced/folio.sqlite'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model controller refuses missing probe configuration before maintenance', async () => {
  const fixture = await readModelControllerFixture()
  try {
    await writeFile(fixture.folioEnv, (await readFile(fixture.folioEnv, 'utf8')).replace(/^TRADA_INTERNAL_TOKEN=.*\n?/gm, ''))
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Folio internal probe failed/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:stop|projection-lock-transition/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model controller preserves maintenance if lock transition loses its session', async () => {
  const fixture = await readModelControllerFixture()
  try {
    const result = runRemote(fixture, '', { ...fixture.readModelEnv, TRADA_TEST_PROJECTION_PHASE_FAIL: '1' })
    assert.notEqual(result.status, 0)
    await assertReadModelRecovery(fixture)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /read-model:readiness|retirement-database-restore/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

for (const scenario of [
  { name: 'failure after fencing', failAt: 'folio-read-model-fenced', afterStart: false },
  { name: 'readiness false', ready: 'false', afterStart: true },
  { name: 'failure after maintenance release', failAt: 'maintenance-released', afterStart: true, afterOpen: true },
]) test(`read-model controller retains maintenance and recovery evidence on ${scenario.name}`, async () => {
  const fixture = await readModelControllerFixture()
  try {
    const result = runRemote(fixture, scenario.failAt ?? '', { ...fixture.readModelEnv, TRADA_TEST_READ_MODEL_READY: scenario.ready ?? 'true' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /read-model recovery required/)
    if (scenario.failAt) assert.match(result.stderr, new RegExp(`Injected deploy failure at ${scenario.failAt}`))
    else assert.match(result.stderr, /publication\/consumer readiness did not pass/)
    await assertReadModelRecovery(fixture, scenario)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model controller TERM after traffic opens reinstates maintenance without restarting old writer', async () => {
  const fixture = await readModelControllerFixture()
  let running
  try {
    running = runRemoteAsync(fixture, { ...fixture.readModelEnv, TRADA_TEST_READ_MODEL_BLOCK_AFTER_OPEN: '1' })
    await waitForPath(path.join(fixture.state, 'read-model-traffic-open-blocked'), 30_000)
    running.child.kill('SIGTERM')
    const result = await Promise.race([
      running.completion,
      new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Read-model TERM controller did not exit')), 15_000); timer.unref() }),
    ])
    assert.notEqual(result.code, 0)
    assert.match(result.stderr, /SIGTERM|interrupted|termination/i)
    assert.match(result.stderr, /read-model recovery required/)
    await assertReadModelRecovery(fixture, { afterStart: true, afterOpen: true })
  } finally {
    if (running?.child && running.child.exitCode === null) running.child.kill('SIGKILL')
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('prebuilt full release imports and rechecks both candidates while preserving normal backup and rollback gates', async () => {
  const fixture = await deployFixture()
  try {
    await addPrebuiltControllerFixture(fixture)
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:build /)
    assert.ok(log.indexOf('prebuilt:verify:bundle') < log.indexOf('npm:ci'))
    for (const app of ['stoka', 'richer']) {
      assert.ok(log.includes(`prebuilt:load:${app}`))
      const stable = log.indexOf(`docker:image tag trada-${app}-candidate:test-release`)
      assert.ok(stable > log.indexOf(`prebuilt:verify:${app}`))
    }
    assert.match(log, /backup|create-deploy-backups/)
    assert.match(log, /--no-deps --no-build app/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('explicit prebuilt import failure never falls back to a production image build or live switch', async () => {
  const fixture = await deployFixture()
  try {
    await addPrebuiltControllerFixture(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_PREBUILT_FAIL: 'richer' })
    assert.notEqual(result.status, 0)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /prebuilt:load:stoka/)
    assert.match(log, /prebuilt:load:richer/)
    assert.doesNotMatch(log, /docker:build |docker:image tag trada-.*-candidate/)
    assert.match(log, /docker:image rm trada-stoka-candidate:test-release/)
    const audit = path.join(fixture.remoteRoot, '.trada-deploy/prebuilt-imports/test-release')
    assert.equal(await readFile(path.join(audit, 'richer-attempt.json'), 'utf8'), '{}')
    assert.equal(await readFile(path.join(audit, 'manifest.json'), 'utf8'), '{}')
    assert.equal(await readFile(path.join(fixture.web.stoka, 'index.txt'), 'utf8'), 'old-stoka\n')
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('scoped image launcher validates and transports only its selected container archive',async()=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'trada-scoped-image-launcher-')))
 try{
  const bin=path.join(root,'bin'),key=path.join(root,'key.pem'),nginxConfig=path.join(root,'nginx.conf'),bundle=path.join(root,'bundle'),transportMarker=path.join(root,'transport.log')
  await mkdir(bin);await mkdir(bundle);await writeFile(key,'fixture');await writeFile(nginxConfig,'fixture nginx')
  await writeFile(path.join(bundle,'manifest.json'),'{}');await writeFile(path.join(bundle,'stoka.image.tar.gz'),'fixture archive')
  const committedDeploy=await createCommittedDeployRepository(root)
  const python=execFileSync('bash',['-lc','command -v python3'],{encoding:'utf8'}).trim()
  await executable(path.join(bin,'git'),'#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
  await executable(path.join(bin,'python3'),`#!/usr/bin/env bash
if [[ "${'$'}1" == *prebuilt-container-bundle.py ]]; then
 [[ "$*" == *'--apps stoka'* ]] || exit 87
 printf 'validated-stoka\\n' >> "$TRADA_TEST_TRANSPORT_MARKER"
 exit 0
fi
exec '${python}' "$@"
`)
  await executable(path.join(bin,'ssh'),'#!/usr/bin/env bash\ncat >/dev/null || true\nexit 0\n')
  await executable(path.join(bin,'rsync'),`#!/usr/bin/env bash
[[ "$*" != *--version* ]] || exit 1
source_dir="${'$'}{@: -2:1}";source_dir="${'$'}{source_dir%/}"
[[ -f "$source_dir/.trada-images/stoka.image.tar.gz" && ! -e "$source_dir/.trada-images/richer.image.tar.gz" && "$(cat "$source_dir/.trada-app-scope")" == stoka ]] || exit 88
printf 'transported-stoka\\n' >> "$TRADA_TEST_TRANSPORT_MARKER"
exit 23
`)
  const env=launcherTransportEnv({bin,committedDeploy,key,nginxConfig,root,transportMarker})
  const result=spawnSync('bash',[...productionDeployArgs(committedDeploy.head),'--app','stoka','--prebuilt-images',bundle,'--prebuilt-manifest-sha256','f'.repeat(64)],{encoding:'utf8',env})
  assert.equal(result.status,23,result.stderr)
  assert.equal(await readFile(transportMarker,'utf8'),'validated-stoka\ntransported-stoka\n')
 }finally{await rm(root,{recursive:true,force:true})}
})
