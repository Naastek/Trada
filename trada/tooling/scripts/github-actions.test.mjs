import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { groupForFile } from './verification-groups.mjs'

const workflowPath = fileURLToPath(new URL('../../../.github/workflows/verify.yml', import.meta.url))

const checkoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1'
const setupNodeSha = '820762786026740c76f36085b0efc47a31fe5020'

test('PR verification workflow is least-privilege, pinned, and deploy-free', async () => {
  const workflow = await readFile(workflowPath, 'utf8')

  assert.match(workflow, /^on:\n  pull_request:\n/m)
  assert.doesNotMatch(workflow, /workflow_dispatch|push:|schedule:/)
  assert.match(workflow, /^permissions:\n  contents: read\n/m)
  assert.match(workflow, /^concurrency:\n  group: verify-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}\n/m)

  assert.match(workflow, new RegExp(`actions/checkout@${checkoutSha}`))
  assert.match(workflow, /fetch-depth: 0/)
  assert.match(workflow, /persist-credentials: false/)
  assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/)
  assert.match(workflow, new RegExp(`actions/setup-node@${setupNodeSha}`))
  assert.match(workflow, /node-version: 22\.16\.0/)
  assert.match(workflow, /cache: npm/)
  assert.match(workflow, /- run: npm ci/)
  assert.match(workflow, /apt-get install -y poppler-utils/)

  assert.match(workflow, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/)
  assert.match(workflow, /test -n "\$BASE_SHA"/)
  assert.match(workflow, /git cat-file -e "\$BASE_SHA\^\{commit\}"/)
  assert.match(workflow, /npm run verify:affected -- --base "\$BASE_SHA"/)

  assert.doesNotMatch(workflow, /\bdeploy-production\b/i)
  assert.doesNotMatch(workflow, /\bsecrets\./i)
  assert.doesNotMatch(workflow, /\b(?:ssh|rsync|scp)\b/i)
  assert.doesNotMatch(workflow, /\b(?:curl|wget)\b/i)
})


test('native diagnosis is same-repository opt-in and preserves immutable candidate identity', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  const diagnostic = workflow.split('  native-release-diagnostics:')[1]
  assert.ok(diagnostic)
  assert.match(diagnostic, /head\.repo\.full_name == github\.repository/)
  assert.match(diagnostic, /base\.ref == 'codex\/platform-integration'/)
  assert.match(diagnostic, /startsWith\(github\.event\.pull_request\.head\.ref, 'codex\/native-release-'\)/)
  assert.doesNotMatch(diagnostic, /cache:|continue-on-error:|pull_request_target|buildx/)
  assert.match(diagnostic, /upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/)
  assert.match(diagnostic, /if: always\(\)/)
  const root = new URL('../../../', import.meta.url)
  const script = fileURLToPath(new URL('trada/tooling/scripts/diagnostics/native-release.py', root))
  const harness = await readFile(script, 'utf8')
  assert.match(harness, /'--cpus', str\(min\(3, info\['NCPU'\]\)\)/)
  const target = 'f586ea9527d55e9e64970502eaa99d46c43520a1'
  const head = 'a'.repeat(40)
  const args = ['--base-sha', target, '--diagnostic-sha', head, '--output', '/unused-plan-only', '--plan']
  const result = spawnSync('python3', [script, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const plan = JSON.parse(result.stdout)
  assert.equal(plan.targetSha, target)
  assert.equal(plan.diagnosticHeadSha, head)
  assert.deepEqual(plan.stages, ['install', 'manifest-provenance', 'build', 'seal-layout', 'native-smoke', 'static-stage', 'stoka-image', 'richer-image'])
  const rejected = spawnSync('python3', [script, ...args.map(value => value === target ? head : value)], { encoding: 'utf8' })
  assert.equal(rejected.status, 2)
  assert.match(rejected.stderr, /immutable target\/base or diagnostic SHA mismatch/)
  for (const file of ['native-release.py', 'manifest-provenance.mjs', 'release-size-scan.py']) {
    assert.equal(groupForFile('trada/tooling/scripts/diagnostics/' + file), 'tooling')
  }
})

test('diagnostic timeout terminates descendants and cleanup continues after an error', () => {
  const script = fileURLToPath(new URL('./diagnostics/native-release.py', import.meta.url))
  const code = `
import importlib.util, pathlib, subprocess, sys, tempfile, time
spec=importlib.util.spec_from_file_location('diagnostic',sys.argv[1])
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as d:
    marker=pathlib.Path(d)/'descendant-ran'
    payload="import time,pathlib;time.sleep(0.7);pathlib.Path("+repr(str(marker))+").touch()"
    parent="import subprocess,sys,time;subprocess.Popen([sys.executable,'-c',"+repr(payload)+"]);time.sleep(10)"
    with open(pathlib.Path(d)/'log','w') as log:
        try: m.run_logged([sys.executable,'-c',parent],log,0.15)
        except subprocess.TimeoutExpired: pass
        else: raise AssertionError('timeout was ignored')
    time.sleep(0.8)
    assert not marker.exists(), 'descendant survived timeout'
    calls=[]
    def fake(command,**kwargs):
        calls.append(command)
        if command==['first']: raise subprocess.TimeoutExpired(command,1)
        return subprocess.CompletedProcess(command,0)
    m.run=fake
    receipt={}
    m.clean_resources([('first',['first']),('second',['second'])],receipt)
    assert receipt['first'] is False and receipt['second'] is True
    assert len(calls)==2
print('timeout and cleanup failure fixtures passed')
`
  const result = spawnSync('python3', ['-B', '-c', code, script], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})
