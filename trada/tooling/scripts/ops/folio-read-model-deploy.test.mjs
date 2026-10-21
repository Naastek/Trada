import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { readJournal } from './folio-read-model-cutover.mjs'
const here = path.dirname(fileURLToPath(import.meta.url))
const quote = value => `'${value.replaceAll("'", "'\\''")}'`
function fixture() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'folio-deploy-')))
  const release = path.join(root, 'release'), previous = path.join(root, 'previous'), state = path.join(root, 'state')
  for (const dir of [release, previous, state, path.join(root, 'units'), path.join(root, 'backup'), path.join(root, 'bin'), path.join(release, 'backend/apps/folio/dist-server/server'), path.join(release, 'trada/tooling/scripts/ops')]) mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(release, 'package.json'), '{"type":"module"}')
  writeFileSync(path.join(release, '.trada-release.json'), JSON.stringify({ source: { commit: 'a'.repeat(40), dirty: false } }))
  writeFileSync(path.join(release, 'backend/apps/folio/dist-server/server/feishuClient.js'), 'export const loadFeishuConfig=()=>({})')
  writeFileSync(path.join(release, 'backend/apps/folio/dist-server/server/feishuReadClient.js'), `export const createFeishuReadClient=()=>({sourceIdentity:'${'b'.repeat(64)}'})`)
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
  [[ "\${3:-}" != wait || "\${5:-}" == 180 ]] || return 93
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
folio_read_model_prepare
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
