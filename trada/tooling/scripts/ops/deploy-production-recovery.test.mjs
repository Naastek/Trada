import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { addPrebuiltControllerFixture } from './deploy-production-remote-fixtures.mjs'
import { runRemote, deployFixture, createCommittedDeployRepository, executable, launcherTransportEnv, productionDeployArgs } from './deploy-production-fixtures.mjs'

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
