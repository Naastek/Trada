// Register source-retention regressions in the existing local and CI Folio suite.
import './folio-release-retention.test.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { prepare, advance, readJournal } from './folio-read-model-cutover.mjs'
const here = path.dirname(fileURLToPath(import.meta.url))
const quote = value => `'${value.replaceAll("'", "'\\''")}'`
function fixture(primary = false) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'folio-deploy-')))
  const release = path.join(root, 'release'), previous = path.join(root, 'previous'), state = path.join(root, 'state')
  for (const dir of [release, previous, state, path.join(root, 'units'), path.join(root, 'backup'), path.join(root, 'bin'), path.join(release, 'backend/apps/folio/dist-server/server'), path.join(release, 'trada/tooling/scripts/ops')]) mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(release, 'package.json'), '{"type":"module"}')
  writeFileSync(path.join(release, '.trada-release.json'), JSON.stringify({ source: { commit: 'a'.repeat(40), dirty: false } }))
  writeFileSync(path.join(release, 'backend/apps/folio/dist-server/server/feishuClient.js'), 'export const loadFeishuConfig=()=>({})')
  writeFileSync(path.join(release, 'backend/apps/folio/dist-server/server/feishuReadClient.js'), `export const feishuSourceIdentity=()=>'${'b'.repeat(64)}'`)
  copyFileSync(path.join(here, 'folio-read-model-cutover.mjs'), path.join(release, 'trada/tooling/scripts/ops/folio-read-model-cutover.mjs'))
  writeFileSync(path.join(root, 'folio.sqlite'), 'isolated placeholder')
  writeFileSync(path.join(root, 'backup/folio.sqlite'), 'isolated consistent-backup placeholder')
  writeFileSync(path.join(root, 'backup/backup-manifest.json'), '{}')
  writeFileSync(path.join(root, 'folio.env'), 'TRADA_INTERNAL_TOKEN=synthetic-only-token\n')
  writeFileSync(path.join(root, 'bin/curl'), '#!/bin/bash\nprintf \'{"ready":%s}\' "${TEST_READY:-true}"\n', { mode: 0o755 })
  const installer = path.join(root, 'installer.mjs')
  writeFileSync(installer, `import {secureDirectory,installFence} from ${JSON.stringify(new URL('./folio-read-model-cutover.mjs', import.meta.url).href)};
const [command,...args]=process.argv.slice(2); const o={};for(let i=0;i<args.length;i+=2)o[args[i].slice(2)]=args[i+1];
const trust={root:${JSON.stringify(root)},uid:process.getuid(),gid:process.getgid()};
if(command==='secure-directory')secureDirectory(o.directory,trust);else {if(process.env.TEST_INSTALL_FAIL==='1')process.exit(91);installFence({journal:o.journal,guard:o.guard,dropIn:o['drop-in'],runtimeEnv:o['runtime-env'],database:o.database,source:o.source},trust)};`)
  if (primary) {
    writeFileSync(path.join(previous, '.trada-release.json'), JSON.stringify({ source: { commit: 'd'.repeat(40), dirty: false } }))
    const oldRelease = primary === 'recovery' ? path.join(root,'failed') : previous
    mkdirSync(oldRelease,{recursive:true}); writeFileSync(path.join(oldRelease,'.trada-release.json'),JSON.stringify({source:{commit:'d'.repeat(40),dirty:false}}))
    prepare(path.join(state, 'pending.json'), { releasePath: oldRelease, previousRelease: primary === 'recovery' ? previous : release, sqlitePath: path.join(root, 'folio.sqlite'), commit: 'd'.repeat(40), sourceIdentity: 'b'.repeat(64), backupDigest: 'c'.repeat(64) })
    advance(path.join(state, 'pending.json'), 'prepared', 'initializing'); advance(path.join(state, 'pending.json'), 'initializing', 'validating'); advance(path.join(state, 'pending.json'), 'validating', 'active')
    if (primary === 'upgrade' || primary === 'recovery') {
      const journalPath=path.join(state,'pending.json');const j=readJournal(journalPath)
      j.runtimeMode='primary';j.primaryRetained=path.join(root,'backup/folio-primary-original')
      if(primary==='upgrade')j.primaryBackupInitialized=true
      else {j.phase='recovery-required';j.history.push({phase:'recovery-required'})}
      writeFileSync(journalPath,JSON.stringify(j))
    }
    writeFileSync(path.join(state, 'primary-approved.json'), '[]')
    writeFileSync(path.join(release, 'backend/apps/folio/dist-server/server/primaryCutover.js'), `import{appendFileSync,readFileSync}from'node:fs';const mode=process.argv[2];const j=JSON.parse(readFileSync(process.env.FOLIO_READ_MODEL_JOURNAL,'utf8'));if(j.runtimeMode!=='primary'||j.phase!=='initializing')process.exit(94);appendFileSync(${JSON.stringify(path.join(root,'events'))},'primary:'+mode+':'+j.phase+'\\n');if(mode==='backup-configuration'&&process.env.TEST_PRIMARY_FAIL==='1')process.exit(95);`)
  }
  const script = `set -euo pipefail
export PATH=${quote(path.join(root, 'bin'))}:$PATH
release_root=${quote(release)}
previous_active_release=${quote(previous)}
confirmed_release_head=${quote('a'.repeat(40))}
folio_sqlite_path=${quote(path.join(root, 'folio.sqlite'))}
folio_env_file=${quote(path.join(root, 'folio.env'))}
quiesced_backup_root=${quote(path.join(root, 'backup'))}
systemd_unit_dir=${quote(path.join(root, 'units'))}
TRADA_FOLIO_CUTOVER_DIR=${quote(state)}
maintenance_active=1
maintenance_rollback_backup=${quote(path.join(root, 'rollback'))}
health_attempts=1
folio_v2_cutover=0
systemctl() { printf '%s\\n' "systemctl:$*" >> ${quote(path.join(root, 'events'))}; if [[ "$1" == is-active ]]; then return 1; fi; if [[ "$1" == stop && "\${TEST_STOP_FAIL:-}" == 1 ]]; then return 92; fi; }
sudo() {
 if [[ "$1" == node && "$2" == */folio-read-model-probe.mjs ]]; then
  [[ "\${3:-}" != wait || "\${5:-}" == "${primary && primary !== 'upgrade' ? 600 : 180}" ]] || return 93
  [[ "\${TEST_READY:-true}" == true ]] || return 1
  printf '{"ready":true}\\n'
 elif [[ "$1" == node && ( "\${3:-}" == secure-directory || "\${3:-}" == install-fence ) ]]; then
  shift 2; ${quote(process.execPath)} ${quote(installer)} "$@"
 else "$@"; fi
}
checkpoint() { printf '%s\\n' "checkpoint:$1" >> ${quote(path.join(root, 'events'))}; }
activate_trada_maintenance() { printf 'maintenance-attempt\\n' >> ${quote(path.join(root, 'events'))}; [[ "\${TEST_MAINTENANCE_FAIL:-}" != 1 ]]; }
require_systemd_unquoted_path() { [[ "$2" != *' '* ]]; }
source ${quote(path.join(here, 'folio-read-model-deploy.sh'))}
folio_read_model_requested=1
folio_read_model_fenced=1
folio_read_model_recovery_expected=${primary === 'recovery' ? quote('d'.repeat(40)) : "''"}
folio_read_model_prepare
printf 'consumers-healthy\\n' >> ${quote(path.join(root, 'events'))}
folio_primary_initialize
`
  return { root, release, state, script, journal: path.join(state, 'pending.json'), run(tail = '', env = {}) { return spawnSync('bash', ['-c', script + tail], { encoding: 'utf8', env: { ...process.env, ...env } }) }, close() { rmSync(root, { recursive: true, force: true }) } }
}
test('read-model deployment installs durable independent fence before allowing startup and opens only after readiness', () => {
  const f = fixture()
  try {
    const r = f.run('folio_read_model_verify_ready\n')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readJournal(f.journal).phase, 'active')
    const drop = readFileSync(path.join(f.root, 'units/trada-folio.service.d/90-read-model-fence.conf'), 'utf8')
    assert.match(drop, /ExecStartPre=.*guard\.mjs assert-start/)
    assert.ok(!drop.includes(f.release), 'guard must live outside the release directory')
    const events = readFileSync(path.join(f.root, 'events'), 'utf8')
    assert.ok(events.indexOf('daemon-reload') < events.indexOf('folio-read-model-fenced'))
    assert.match(events, /folio-read-model-ready/)
  } finally { f.close() }
})
test('failed fence installation leaves initialization unpermitted', () => {
  const f = fixture()
  try {
    const r = f.run('', { TEST_INSTALL_FAIL: '1' })
    assert.notEqual(r.status, 0)
    assert.equal(readJournal(f.journal).phase, 'prepared')
  } finally { f.close() }
})
test('failed publication readiness retains validating phase and never opens the journal', () => {
  const f = fixture()
  try {
    const r = f.run('folio_read_model_verify_ready\n', { TEST_READY: 'false' })
    assert.notEqual(r.status, 0)
    assert.equal(readJournal(f.journal).phase, 'validating')
  } finally { f.close() }
})
for (const env of [{ TEST_STOP_FAIL: '1' }, { TEST_MAINTENANCE_FAIL: '1' }]) test(`recovery attempts every protection after ${Object.keys(env)[0]}`, () => {
  const f = fixture()
  try {
    const r = f.run('folio_read_model_verify_ready\nmaintenance_active=0\nfolio_read_model_preserve_failure\n', env)
    assert.notEqual(r.status, 0)
    assert.equal(readJournal(f.journal).phase, 'recovery-required')
    const events = readFileSync(path.join(f.root, 'events'), 'utf8')
    assert.match(events, /maintenance-attempt/)
    assert.match(events, /systemctl:stop trada-folio/)
  } finally { f.close() }
})
test('recovery preflight requires the exact failed commit, old current, stopped Folio and maintenance before mutation', () => {
 const source = readFileSync(path.join(here, 'folio-read-model-deploy.sh'), 'utf8')
 assert.match(source, /inspect-recovery --journal/)
 assert.match(source, /j.phase!=="recovery-required"/)
 assert.match(source, /j.previousRelease!==process.argv\[2\]/)
 assert.match(source, /sudo cmp -s "\$folio_read_model_guard"/)
 assert.match(source, /MainPID --value/)
 assert.match(source, /read-model-recovery-maintenance .*'503'/)
 assert.ok(source.indexOf('maintenance_active=1\n    folio_read_model_fenced=1') < source.indexOf('folio_read_model_prepare()'))
 assert.match(source, /prepare_command=prepare-failed-commit/)
})
test('full controller arms persistent-cutover failure handling outside its guarded child and retains evidence', () => {
  const source = readFileSync(path.join(here, 'deploy-production-remote.sh'), 'utf8')
  assert.match(source, /folio_read_model_fenced=1; fi\nrun_with_stoka_lock_watchdog folio_read_model_prepare/)
  assert.match(source, /if \[\[ "\$status" != 0 && "\$folio_read_model_fenced" == 1 && "\$deployment_committed" != 1 \]\]; then\n    folio_read_model_preserve_failure/)
  assert.match(source, /Read-model candidate and rollback evidence retained/)
  assert.ok(source.indexOf('run_with_stoka_lock_watchdog folio_read_model_verify_ready') < source.lastIndexOf('run_with_stoka_lock_watchdog install_final_nginx'))
})

test('historical primary recovery cannot open traffic after backup initialization failure',()=>{
 const f=fixture('recovery')
 try {
  const result=f.run('folio_read_model_verify_ready\n',{TEST_PRIMARY_FAIL:'1'})
  assert.notEqual(result.status,0)
  assert.equal(readJournal(f.journal).runtimeMode,'primary')
  assert.equal(readJournal(f.journal).phase,'initializing')
  assert.doesNotMatch(readFileSync(path.join(f.root,'events'),'utf8'),/folio-read-model-ready/)
 }finally{f.close()}
})

for(const mode of ['upgrade','recovery'])test(`primary ${mode} is initialized before restart without a startup deadlock`,()=>{
 const f=fixture(mode)
 try {
  const r=f.run('folio_read_model_verify_ready\n');assert.equal(r.status,0,r.stderr)
  assert.equal(readJournal(f.journal).runtimeMode,'primary');assert.equal(readJournal(f.journal).phase,'active')
  const events=readFileSync(path.join(f.root,'events'),'utf8')
  assert.match(events,/primary:database-ready:initializing/)
  if(mode==='upgrade')assert.doesNotMatch(events,/primary:database:initializing|primary:backup-configuration:initializing/)
  else assert.match(events,/primary:backup-configuration:initializing/)
 }finally{f.close()}
})
test('full controller performs primary data writes only after the exact failed-candidate topology exists',()=>{
 const source=readFileSync(path.join(here,'deploy-production-remote.sh'),'utf8')
 const initialize=source.indexOf('run_with_stoka_lock_watchdog folio_primary_initialize')
 assert.ok(source.indexOf('checkpoint consumers-healthy')<initialize)
 assert.ok(initialize<source.indexOf('run_with_stoka_lock_watchdog sudo systemctl restart trada-folio'))
})

test('committed Folio static cleanup removes only this release old web trees, preserving live and recovery evidence', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'folio-static-retention-')))
  try {
    const live = path.join(root, 'formdesk'), old = path.join(root, '.formdesk.trada-old-release-1')
    const failed = path.join(root, '.formdesk.trada-old-failed'), evidence = path.join(root, 'rollback')
    for (const dir of [live, old, failed, evidence]) { mkdirSync(dir); writeFileSync(path.join(dir, 'proof'), 'preserve') }
    const script = `set -euo pipefail\nsource ${quote(path.join(here, 'folio-read-model-deploy.sh'))}\nsudo(){ "$@"; }\ndeployment_committed=1\nrelease_id=release-1\nformdesk_web_root=${quote(live)}\nformdesk_old=${quote(old)}\nfolio_read_model_cleanup_static\n`
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.throws(() => readFileSync(path.join(old, 'proof')), /ENOENT/)
    for (const dir of [live, failed, evidence]) assert.equal(readFileSync(path.join(dir, 'proof'), 'utf8'), 'preserve')
    assert.equal(spawnSync('bash', ['-c', script], { encoding: 'utf8' }).status, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Folio static cleanup rejects uncommitted or mismatched paths before deleting any tree', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'folio-static-retention-')))
  try {
    const old = path.join(root, '.formdesk.trada-old-release-1'), bad = path.join(root, 'live-seal')
    for (const dir of [old, bad]) { mkdirSync(dir); writeFileSync(path.join(dir, 'proof'), 'preserve') }
    for (const committed of [0, 1]) {
      const script = `set -euo pipefail\nsource ${quote(path.join(here, 'folio-read-model-deploy.sh'))}\nsudo(){ "$@"; }\ndeployment_committed=${committed}\nrelease_id=release-1\nformdesk_web_root=${quote(path.join(root, 'formdesk'))}\nformdesk_old=${quote(old)}\nseal_web_root=${quote(bad)}\nseal_old=${quote(bad)}\nfolio_read_model_cleanup_static\n`
      const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' })
      assert.notEqual(result.status, 0)
      for (const dir of [old, bad]) assert.equal(readFileSync(path.join(dir, 'proof'), 'utf8'), 'preserve')
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('prune_trada_release_images removes all candidate tags and keeps only the latest rollback pair without touching other repos', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'trada-image-prune-')))
  try {
    const logFile = path.join(root, 'docker.log')
    const deploySource = readFileSync(path.join(here, 'deploy-production-remote.sh'), 'utf8')
    const start = deploySource.indexOf('prune_trada_release_images() {')
    const end = deploySource.indexOf('\nprune_trada_stale_static_dirs() {', start)
    assert.ok(start > 0 && end > start)
    const fn = deploySource.slice(start, end)
    const script = `set -euo pipefail
${fn}
sudo() { "$@"; }
docker() {
  if [[ "$1" == image && "$2" == ls ]]; then
    case "$5" in
      trada-stoka-candidate) printf '%s\\n' trada-stoka-candidate:old-1 trada-stoka-candidate:new-2 ;;
      trada-richer-candidate) printf '%s\\n' trada-richer-candidate:old-1 ;;
      trada-stoka-rollback) printf '%s\\n' trada-stoka-rollback:aaaa11111111-20261124T010000Z-1 trada-stoka-rollback:bbbb22222222-20261125T020000Z-2 ;;
      trada-richer-rollback) printf '%s\\n' trada-richer-rollback:cccc33333333-20261124T010000Z-1 trada-richer-rollback:dddd44444444-20261125T020000Z-2 ;;
    esac
  elif [[ "$1" == image && "$2" == rm ]]; then
    printf '%s\\n' "$3" >> ${quote(logFile)}
  fi
}
prune_trada_release_images trada-stoka-rollback:bbbb22222222-20261125T020000Z-2 ''
`
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const removed = readFileSync(logFile, 'utf8').trim().split('\n').sort()
    assert.deepEqual(removed, [
      'trada-richer-candidate:old-1',
      'trada-richer-rollback:cccc33333333-20261124T010000Z-1',
      'trada-stoka-candidate:new-2',
      'trada-stoka-candidate:old-1',
      'trada-stoka-rollback:aaaa11111111-20261124T010000Z-1',
    ])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('cleanup_success_artifacts retains the rollback images created by the latest full release across consecutive releases', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'trada-cleanup-success-')))
  try {
    const releasesRoot = path.join(root, 'releases')
    const r1 = path.join(releasesRoot, 'aaaa11111111-20261125T010000Z-1')
    const r2 = path.join(releasesRoot, 'bbbb22222222-20261125T020000Z-2')
    const r3 = path.join(releasesRoot, 'cccc33333333-20261125T030000Z-3')
    const unitDir = path.join(root, 'units')
    const webRoot = path.join(root, 'www')
    for (const dir of [r1, r2, r3, unitDir, webRoot]) mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(r2, '.trada-retained-backend-roots'), '')
    writeFileSync(path.join(r3, '.trada-retained-backend-roots'), '')
    const stateFile = path.join(root, 'images.txt')
    writeFileSync(stateFile, [
      'trada-stoka-candidate:aaaa11111111-20261125T010000Z-1',
      'trada-stoka-rollback:aaaa11111111-20261125T010000Z-1',
      'trada-richer-candidate:aaaa11111111-20261125T010000Z-1',
      'trada-richer-rollback:aaaa11111111-20261125T010000Z-1',
      'stoka-app:latest',
      'trada-richer-app:latest',
      'cogentia-app:latest',
    ].join('\n') + '\n')
    const deploySource = readFileSync(path.join(here, 'deploy-production-remote.sh'), 'utf8')
    const start = deploySource.indexOf('prune_trada_release_images() {')
    const end = deploySource.indexOf('\nacquire_identity_lifecycle_lock() {', start)
    assert.ok(start > 0 && end > start)
    const fns = deploySource.slice(start, end)
    const script = `set -euo pipefail
${fns}
sudo() { "$@"; }
docker() {
  if [[ "$1" == image && "$2" == ls ]]; then
    grep "^$5:" ${quote(stateFile)} || true
  elif [[ "$1" == image && "$2" == rm ]]; then
    grep -Fxv -- "$3" ${quote(stateFile)} > ${quote(stateFile)}.tmp || true
    mv ${quote(stateFile)}.tmp ${quote(stateFile)}
  fi
}
releases_root=${quote(releasesRoot)}
systemd_unit_dir=${quote(unitDir)}
passauth_web_root=${quote(path.join(webRoot, 'passauth'))}
trada_selector_root=${quote(path.join(webRoot, 'selector'))}
formdesk_web_root=${quote(path.join(webRoot, 'formdesk'))}
seal_web_root=${quote(path.join(webRoot, 'seal'))}
expenses_web_root=${quote(path.join(webRoot, 'expenses'))}
richer_web_root=${quote(path.join(webRoot, 'richer'))}
calculator_web_root=${quote(path.join(webRoot, 'calculator'))}
folio_web_root=${quote(path.join(webRoot, 'folio'))}
buttercheck_web_root=${quote(path.join(webRoot, 'buttercheck'))}
label_web_root=${quote(path.join(webRoot, 'label'))}
stoka_web_root=${quote(path.join(webRoot, 'stoka'))}
for k in passauth selector formdesk seal expenses richer calculator folio buttercheck label stoka; do printf -v "\${k}_old" '%s' "${webRoot}/.\${k}.trada-old-none"; done

# First full release (r2) creates rollback tags for r1->r2
release_id=bbbb22222222-20261125T020000Z-2
release_root=${quote(r2)}
previous_active_release=${quote(r1)}
rollback_root=${quote(path.join(root, 'rb2'))}
stoka_candidate_image="trada-stoka-candidate:$release_id"
stoka_rollback_image="trada-stoka-rollback:$release_id"
richer_candidate_image="trada-richer-candidate:$release_id"
richer_rollback_image="trada-richer-rollback:$release_id"
stoka_rollback_tag_created=1
richer_rollback_tag_created=1
printf '%s\\n' "$stoka_candidate_image" "$stoka_rollback_image" "$richer_candidate_image" "$richer_rollback_image" >> ${quote(stateFile)}
cleanup_success_artifacts

# Second full release (r3) creates rollback tags for r2->r3
release_id=cccc33333333-20261125T030000Z-3
release_root=${quote(r3)}
previous_active_release=${quote(r2)}
rollback_root=${quote(path.join(root, 'rb3'))}
stoka_candidate_image="trada-stoka-candidate:$release_id"
stoka_rollback_image="trada-stoka-rollback:$release_id"
richer_candidate_image="trada-richer-candidate:$release_id"
richer_rollback_image="trada-richer-rollback:$release_id"
stoka_rollback_tag_created=1
richer_rollback_tag_created=1
printf '%s\\n' "$stoka_candidate_image" "$stoka_rollback_image" "$richer_candidate_image" "$richer_rollback_image" >> ${quote(stateFile)}
cleanup_success_artifacts
`
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const remaining = readFileSync(stateFile, 'utf8').trim().split('\n').sort()
    assert.deepEqual(remaining, [
      'cogentia-app:latest',
      'stoka-app:latest',
      'trada-richer-app:latest',
      'trada-richer-rollback:cccc33333333-20261125T030000Z-3',
      'trada-stoka-rollback:cccc33333333-20261125T030000Z-3',
    ])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
