import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, mkdtempSync, realpathSync, rmSync, symlinkSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
const source = readFileSync(new URL('./folio-read-model-deploy.sh', import.meta.url), 'utf8')
const full = readFileSync(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
const fn = (text,name) => text.match(new RegExp('^'+name+'\\(\\) \\{[\\s\\S]*?^\\}', 'm'))[0]
test('atomic phase protocol has bounded writes; real SQL cases run in isolated PG CI', t => {
 t.diagnostic(execFileSync('python3', ['trada/tooling/scripts/ops/stoka-projection-lock.test.py'], { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }))
})
for (const mode of ['success','sql-failure','lost-session','wrong-scope']) test(`controller projection phase ${mode} preserves the correct failure boundary`, t => {
 const dir = realpathSync(mkdtempSync(path.join(tmpdir(),'phase-controller-')));t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const events=path.join(dir,'events')
 const script=`set -euo pipefail
 ${fn(source,'folio_read_model_allow_projections')}
 folio_read_model_requested=1; folio_read_model_fenced=1; maintenance_active=1
 ${mode==='wrong-scope'?'maintenance_active=0':''}
 assert_stoka_deploy_locks_held() { if [[ "${mode}" == lost-session && "\${stoka_projection_phase:-0}" == 1 ]]; then return 98; fi; }
 verify_stoka_projection_locks() { printf 'transition\n' >> '${events}'; [[ '${mode}' != sql-failure ]]; }
 trap 'rc=$?; if [[ $rc != 0 && "\${stoka_projection_phase_attempted:-0}" == 1 ]]; then printf "preserve-candidate\n" >> "${events}"; fi' EXIT
 folio_read_model_allow_projections
 [[ "$stoka_projection_phase" == 1 ]]
 printf 'folio-start\n' >> '${events}'
 `
 const run=spawnSync('bash',['-c',script],{encoding:'utf8'})
 const text=readFileSync(events,{encoding:'utf8',flag:'a+'})
 if(mode==='success'){assert.equal(run.status,0,run.stderr);assert.match(text,/transition\nfolio-start/)}
 else {assert.notEqual(run.status,0);assert.doesNotMatch(text,/folio-start/);if(mode!=='wrong-scope')assert.match(text,/preserve-candidate/)}
})
test('full controller verifies prerequisites before maintenance and preserves committed current after cleanup failure',()=>{
 assert.ok(full.indexOf('\nfolio_read_model_probe_preflight\n')<full.indexOf('\ncheckpoint preflight-complete'))
 assert.ok(full.indexOf('\nfolio_read_model_allow_projections\n')>full.indexOf('\ncheckpoint consumers-healthy'))
 assert.ok(full.indexOf('\nfolio_read_model_allow_projections\n')<full.indexOf('run_with_stoka_lock_watchdog sudo systemctl restart trada-folio'))
 assert.ok(full.indexOf('\nrun_with_stoka_lock_watchdog record_full_backend_baseline')<full.lastIndexOf('run_with_stoka_lock_watchdog install_final_nginx'))
 assert.match(fn(full,'handle_exit'),/readlink -f.*current_release_link/)
 assert.match(fn(full,'rollback_deployment'),/stoka_projection_phase_attempted/)
})


for (const committed of [false, true]) test(`real exit handler preserves ${committed ? 'committed runtime' : 'fenced candidate'} after failure`, t => {
 const dir=realpathSync(mkdtempSync(path.join(tmpdir(),'phase-exit-')));t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const candidate=path.join(dir,'candidate'),previous=path.join(dir,'previous'),current=path.join(dir,'current'),events=path.join(dir,'events')
 mkdirSync(candidate);mkdirSync(previous);symlinkSync(committed?candidate:previous,current)
 const script=`set -euo pipefail
 ${fn(full,'handle_exit')}
 ${fn(full,'release_identity_lifecycle_lock')}
 identity_lock_pid=''; identity_lock_input_fd=''
 deployment_stage=fixture; deployment_stage_start=0; deployment_timing_start=0
 current_release_link='${current}'; release_root='${candidate}'; rollback_root='${dir}'
 deployment_committed=0; reviewed_migration_release=0; folio_v2_marker_seen=0; folio_read_model_fenced=1
 stoka_retirement_active=0; stoka_retirement_traffic_may_open=0; maintenance_activation_failed=0
 mutation_started=1; stoka_lock_pid=123; stoka_lock_input_fd=8; deployment_interrupted=1
 terminate_stoka_guard_child() { :; }
 folio_read_model_preserve_failure() { printf 'preserve-maintenance\n' >> '${events}'; }
 rollback_deployment() { printf 'database-rollback\n' >> '${events}'; }
 cleanup_failed_release() { printf 'delete-candidate\n' >> '${events}'; }
 release_stoka_deploy_locks() { printf 'release-lock-session\n' >> '${events}'; }
 handle_exit 71
 `
 const result=spawnSync('bash',['-c',script],{encoding:'utf8'})
 assert.equal(result.status,71,result.stderr)
 const text=readFileSync(events,'utf8')
 assert.doesNotMatch(text,/database-rollback|delete-candidate/)
 assert.match(text,/release-lock-session/)
 if(committed) assert.doesNotMatch(text,/preserve-maintenance/)
 else assert.match(text,/preserve-maintenance/)
})
