import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const workflowPath = fileURLToPath(new URL('../../../.github/workflows/verify.yml', import.meta.url))

const checkoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1'
const setupNodeSha = '820762786026740c76f36085b0efc47a31fe5020'

function laneCommands(workflow, name) {
  const lane = workflow.split(`  ${name}:\n`)[1]?.split(/^  [a-z]+:\n/m)[0]
  assert.ok(lane, `missing lane: ${name}`)
  // Only the PR supplemental step has its own condition; the fixed checks
  // must run in order and use the default fail-on-error step behavior.
  const fixed = lane.split('      - name: Verify pull request supplements\n')[0]
  assert.doesNotMatch(fixed, /^        if:|continue-on-error:|strategy:/m)
  return [...fixed.matchAll(/^(?:      - run:|        run:) (.+)$/gm)].map(match => match[1])
}

function laneScriptCommands(scripts, name) {
  return scripts[`verify:ci:${name}`].split(' && ').flatMap(command =>
    command === 'npm run test:ops:core' ? ['npm run build:packages',...scripts['test:ops:prepared'].replace('npm run test:ops:compiled',scripts['test:ops:compiled']).split(' && ')] : [command]).flatMap(command=>name==='ops' && command.includes('trada/tooling/scripts/scaffold-trada-app.test.mjs') ? ['npm run test:scaffold:core',command.replace('trada/tooling/scripts/scaffold-trada-app.test.mjs ','')] : [command])
}

test('CI step comparison detects omitted, reordered and conditionally skipped checks', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  const expected = laneCommands(workflow, 'web')
  const testStep = '      - name: Test web apps\n        run: npm run test:web:prepared\n'
  const buildStep = '      - name: Build web apps\n        run: npm run build:web:apps\n'
  assert.ok(workflow.includes(testStep + buildStep))
  assert.notDeepEqual(laneCommands(workflow.replace(testStep, ''), 'web'), expected)
  assert.notDeepEqual(laneCommands(workflow.replace(testStep + buildStep, buildStep + testStep), 'web'), expected)
  assert.throws(() => laneCommands(workflow.replace(testStep,
    testStep.replace('        run:', '        if: false\n        run:')), 'web'))
  assert.throws(() => laneCommands(workflow.replace(testStep,
    testStep.replace('        run:', '        continue-on-error: true\n        run:')), 'web'))
})

test('PR and main use reviewed scoped tasks while full retains every fixed lane', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  const scripts = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')).scripts

  assert.match(workflow, /^on:\n  pull_request:\n  push:\n    branches: \[main\]\n/m)
  assert.doesNotMatch(workflow, /pull_request_target/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /cron: '30 18 \* \* \*'/)
  assert.match(workflow, /max-parallel: 4/)
  assert.match(workflow, /^permissions:\n  contents: read\n/m)
  assert.deepEqual([...workflow.matchAll(/^  (preflight|shared|web|api|ops|recovery|verification):$/gm)].map(match => match[1]),
    ['preflight', 'shared', 'web', 'api', 'ops', 'recovery', 'verification'])
  assert.match(workflow, /cancel-in-progress: .*github\.event_name == 'pull_request'/)
  assert.match(workflow, /TRADA_FILE_SIZE_BASE: .*github\.event\.pull_request\.base\.sha .*github\.event\.before/)
  assert.ok(workflow.includes('github.event.pull_request.head.sha || github.sha'))
  assert.equal((workflow.match(/ref: .*github\.event\.pull_request\.head\.sha \|\| github\.sha/g) ?? []).length, 8)
  assert.equal((workflow.match(/uses: actions\/checkout@/g) ?? []).length, 8)
  assert.equal((workflow.match(/uses: actions\/setup-node@/g) ?? []).length, 8)
  assert.equal((workflow.match(/fetch-depth: 0/g) ?? []).length, 8)
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, 8)
  assert.equal((workflow.match(/node-version: 22\.16\.0/g) ?? []).length, 8)
  for (const line of workflow.split('\n').filter(line => line.includes('uses:'))) assert.match(line, /@[0-9a-f]{40}$/)
  assert.match(workflow, new RegExp('actions/checkout@' + checkoutSha))
  assert.match(workflow, new RegExp('actions/setup-node@' + setupNodeSha))
  assert.equal((workflow.match(/npm ci --dry-run --ignore-scripts/g) ?? []).length, 1)
  assert.equal((workflow.match(/- run: npm run check:file-size/g) ?? []).length, 1)
  assert.ok(workflow.includes("'cat-file', '-e'"))
  assert.ok(workflow.includes("['diff', '--check', base]"))
  assert.match(workflow, /--no-renames', '--name-only', '-z', '--diff-filter=ACDMRTUXB'/)
  assert.match(workflow, /if: steps\.plan\.outputs\.scope == 'docs'/)
  assert.match(workflow, /npm run verify:affected -- --base "\$BASE_SHA"/)
  assert.match(workflow, /if: needs\.preflight\.result == 'success' && needs\.preflight\.outputs\.scope == 'full'/)
  for (const name of ['shared', 'web', 'api', 'ops']) {
    assert.equal(typeof scripts['verify:ci:' + name], 'string', name)
    assert.deepEqual(laneCommands(workflow, name), [
      'npm ci',
      'sudo apt-get update && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y poppler-utils fonts-liberation',
      ...laneScriptCommands(scripts, name),
    ], `${name}: CI steps must preserve every command, argument and dependency order`)
  }
  assert.match(scripts['verify:ci:shared'], /build:packages.*lint:packages.*verify:architecture:prepared/)
  assert.match(scripts['verify:ci:web'], /build:packages.*lint:web.*test:web.*build:web:apps/)
  assert.match(scripts['verify:ci:api'], /build:packages.*lint:api.*test:api.*build:api:apps/)
  assert.match(scripts['verify:ci:ops'], /test:ops:core/)
  assert.match(workflow, /npm run verify:ci:extras -- --base "\$BASE_SHA"/)
  assert.match(scripts['verify:ci:extras'], /verify-affected\.mjs --supplemental/)
  const opsLane = workflow.split('  ops:\n')[1]?.split('  verification:\n')[0]
  assert.match(opsLane, /Verify pull request supplements\n        if: github\.event_name == 'pull_request'/)
  assert.match(workflow, /needs: \[preflight, scoped, shared, web, api, ops, recovery\]\n    if: always\(\)/)
  // Expanded ops steps name the existing deploy-production regression file.
  assert.doesNotMatch(workflow, /\bdeploy-production\b(?!\.test\.mjs)|secrets\.|\b(?:ssh|rsync|scp|curl|wget)\b/i)
})

function verificationScript(workflow) {
  const marker = '      - name: Require every planned check\n'
  const part = workflow.split(marker)[1]
  assert.ok(part, 'verification summary must exist')
  const body = part.split('        run: |\n')[1]
  assert.ok(body, 'verification summary must have a shell script')
  return body.split('\n').map(line => line.replace(/^          /, '')).join('\n')
}

test('verification summary rejects failed, cancelled and unexpectedly skipped lanes', async () => {
  const script = verificationScript(await readFile(workflowPath, 'utf8'))
  const base = { PREFLIGHT: 'success', EVENT: 'push', SCOPE: 'full',
    SHARED: 'success', WEB: 'success', API: 'success', OPS: 'success', RECOVERY:'success', SCOPED: 'skipped' }
  const run = values => spawnSync('bash', ['-e', '-u', '-o', 'pipefail', '-c', script],
    { env: { ...process.env, ...base, ...values }, encoding: 'utf8' })
  assert.equal(run({}).status, 0)
  for (const name of ['SHARED', 'WEB', 'API', 'OPS','RECOVERY']) {
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      assert.notEqual(run({ [name]: result }).status, 0, name + '=' + result)
    }
  }
  for (const result of ['failure', 'cancelled', 'skipped', '']) {
    assert.notEqual(run({ PREFLIGHT: result }).status, 0, 'preflight=' + result)
  }
  assert.equal(run({ EVENT: 'pull_request', SCOPE: 'docs', SHARED: 'skipped', WEB: 'skipped', API: 'skipped', OPS: 'skipped', RECOVERY:'skipped' }).status, 0)
  assert.equal(run({ EVENT: 'push', SCOPE: 'docs', SHARED: 'skipped', WEB: 'skipped', API: 'skipped', OPS: 'skipped', RECOVERY:'skipped' }).status, 0)
  const scoped = {SCOPE:'scoped',SCOPED:'success',SHARED:'skipped',WEB:'skipped',API:'skipped',OPS:'skipped',RECOVERY:'skipped'}
  assert.equal(run(scoped).status,0)
  for (const value of ['failure','cancelled','skipped','']) assert.notEqual(run({...scoped,SCOPED:value}).status,0)
  assert.notEqual(run({...scoped,API:'success'}).status,0)
  assert.notEqual(run({ EVENT: 'pull_request', SCOPE: 'docs', SHARED: 'success', WEB: 'skipped', API: 'skipped', OPS: 'skipped', RECOVERY:'skipped' }).status, 0)
  assert.notEqual(run({ SCOPE: '' }).status, 0)
})

test('independent preflight pins its base and cannot delegate a narrowed selector edit', async t => {
  const workflow = await readFile(workflowPath, 'utf8')
  const snippet = workflow.match(/node - "\$BASE_SHA" "\$GITHUB_OUTPUT" <<'NODE'\n([\s\S]*?)\n          NODE/)
  assert.ok(snippet)
  const classifier = snippet[1].split('\n').map(line => line.replace(/^          /, '')).join('\n')
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-ci-scope-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  assert.equal(git('init', '--quiet').status, 0)
  await writeFile(path.join(root, 'README.md'), 'base\n')
  assert.equal(git('add', '.').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base').status, 0)
  const base = git('rev-parse', 'HEAD').stdout.trim()
  await mkdir(path.join(root, 'docs'))
  await writeFile(path.join(root, 'docs', 'change.md'), 'docs\n')
  assert.equal(git('add', '.').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'docs').status, 0)
  for (const file of ['verify-affected.mjs','verification-ci-plan.mjs','verification-groups.mjs','verification-dependencies.mjs','verification-runtime-impact.mjs','verification-risk.mjs','verification-workspaces.mjs','verification-receipt.mjs']) {
    await mkdir(path.join(root,'trada/tooling/scripts'),{recursive:true})
    await writeFile(path.join(root,'trada/tooling/scripts',file),await readFile(new URL(file,import.meta.url)))
  }
  await mkdir(path.join(root,'trada/foundation/shared/src'),{recursive:true})
  await writeFile(path.join(root,'trada/foundation/shared/src/app-manifest.json'),await readFile(new URL('../../foundation/shared/src/app-manifest.json',import.meta.url)))
  assert.equal(git('add','.').status,0)
  assert.equal(git('-c','user.name=CI Test','-c','user.email=fixture@example.invalid','commit','--quiet','-m','fixture tools').status,0)
  const output = path.join(root, '.git/scope.txt')
  const docsBase = git('rev-parse','HEAD').stdout.trim()
  await writeFile(path.join(root,'docs','change.md'),'updated docs after tool fixture\n')
  const classify = (since = docsBase) => spawnSync(process.execPath, ['-', since, output], { cwd: root, input: classifier, encoding: 'utf8', env:{...process.env,EVENT:'pull_request'} })
  assert.equal(classify().status, 0)
  assert.deepEqual((await readFile(output,'utf8')).match(/^scope=.*$/gm),['scope=docs'])
  await writeFile(path.join(root, 'code.mjs'), 'export const changed = true\n')
  assert.equal(git('add', 'code.mjs').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'code').status, 0)
  assert.equal(classify().status, 0)
  assert.deepEqual((await readFile(output,'utf8')).match(/^scope=.*$/gm),['scope=docs','scope=full'])
  const beforeTypechange = git('rev-parse', 'HEAD').stdout.trim()
  await rm(path.join(root, 'code.mjs'))
  await symlink('README.md', path.join(root, 'code.mjs'))
  await writeFile(path.join(root, 'docs', 'change.md'), 'docs updated\n')
  assert.equal(git('add', '-A').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'typechange').status, 0)
  assert.match(git('diff', '--no-renames', '--name-status', beforeTypechange).stdout, /T\tcode\.mjs/)
  assert.notEqual(classify(beforeTypechange).status, 0)
  assert.deepEqual((await readFile(output,'utf8')).match(/^scope=.*$/gm),['scope=docs','scope=full'])
  await writeFile(path.join(root, 'source.mjs'), 'export const source = true\n')
  assert.equal(git('add', '-A').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'rename base').status, 0)
  const beforeRename = git('rev-parse', 'HEAD').stdout.trim()
  await rename(path.join(root, 'source.mjs'), path.join(root, 'renamed.md'))
  assert.equal(git('add', '-A').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'rename to Markdown').status, 0)
  assert.match(git('diff', '--no-renames', '--name-status', beforeRename).stdout, /D\tsource\.mjs/)
  assert.equal(classify(beforeRename).status, 0)
  assert.deepEqual((await readFile(output,'utf8')).match(/^scope=.*$/gm),['scope=docs','scope=full','scope=full'])
  await writeFile(path.join(root,'trada/tooling/scripts/verify-affected.mjs'),'invalid selector source')
  assert.equal(classify().status,0)
  assert.equal((await readFile(output,'utf8')).match(/^scope=.*$/gm).at(-1),'scope=full')
})

test('CI supplements follow the real verifier plan beyond the fixed full gate', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-ci-supplements-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const scriptDir = path.join(root, 'trada/tooling/scripts')
  await mkdir(scriptDir, { recursive: true })
  for (const file of ['verify-affected.mjs', 'verification-groups.mjs', 'verification-dependencies.mjs', 'verification-runtime-impact.mjs', 'verification-risk.mjs', 'verification-workspaces.mjs','verification-receipt.mjs']) {
    await writeFile(path.join(scriptDir, file), await readFile(new URL(file, import.meta.url)))
  }
  const manifestDir = path.join(root, 'trada/foundation/shared/src')
  await mkdir(manifestDir, { recursive: true })
  await writeFile(path.join(manifestDir, 'app-manifest.json'), await readFile(new URL('../../foundation/shared/src/app-manifest.json', import.meta.url)))
  const opsTest = path.join(scriptDir, 'ops/app-release-containers.test.mjs')
  await mkdir(path.dirname(opsTest), { recursive: true })
  await writeFile(opsTest, 'base\n')
  const prototype = path.join(root, 'docs/prototypes/user-guide/vite.config.mjs')
  await mkdir(path.dirname(prototype), { recursive: true })
  await writeFile(prototype, '')
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  assert.equal(git('init', '--quiet').status, 0)
  assert.equal(git('add', '.').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base').status, 0)
  const base = git('rev-parse', 'HEAD').stdout.trim()
  await writeFile(opsTest, 'changed\n')
  const cli = (...args) => spawnSync(process.execPath, ['trada/tooling/scripts/verify-affected.mjs', ...args], { cwd: root, encoding: 'utf8' })
  const full = cli('--json', '--base', base)
  const supplemental = cli('--supplemental-json', '--base', base)
  assert.equal(full.status, 0, full.stderr)
  assert.equal(supplemental.status, 0, supplemental.stderr)
  const planned = JSON.parse(full.stdout)
  const extras = JSON.parse(supplemental.stdout)
  assert.equal(planned.scope, 'checks')
  assert.equal(extras.scope, 'checks')
  assert.deepEqual(extras.files, ['trada/tooling/scripts/ops/app-release-containers.test.mjs'])
  assert.ok(extras.commands.every(([command,args]) => !(command === 'git' && args.includes('--check')) && !(command === 'npm' && args.includes('verify:full'))))
  assert.deepEqual(extras.commands.map(([command, args]) => [command, ...args].join(' ')), [
    'node --test --test-concurrency=1 trada/tooling/scripts/ops/app-release-containers.test.mjs',
    'node trada/tooling/scripts/verification-prototypes.mjs user-guide',
  ])
})

test('prebuilt rehearsal uses separate cold consumer, trusted same-run digest and no production access', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/prebuilt-release.yml', import.meta.url), 'utf8')
  assert.match(workflow, /contents: read/)
  assert.doesNotMatch(workflow, /secrets\.|\b(?:ssh|rsync|scp)\b|pull_request_target/)
  assert.match(workflow, /consumer:\n    needs: producer/)
  assert.match(workflow, /MANIFEST_SHA: \$\{\{ needs.producer.outputs.manifest-sha256 \}\}/)
  for (const line of workflow.split('\n').filter(line => line.includes('uses:'))) assert.match(line, /@[0-9a-f]{40}$/)
  assert.match(workflow, /version: v29\.1\.3/)
  assert.match(workflow, /"containerd-snapshotter":true/)
  assert.match(workflow, /node-version: 24\.19\.0/)
  assert.ok(workflow.indexOf('measurement before artifact download') < workflow.indexOf('actions/download-artifact@'))
  assert.ok(workflow.indexOf('Finish capacity measurement') < workflow.indexOf('docker pull postgres:16'))
  const script = await readFile(new URL('./diagnostics/prebuilt-rehearsal.py', import.meta.url), 'utf8')
  assert.match(script, /Consumer daemon must start with no images/)
  assert.match(script, /Source|sourceAllocatedBytes/)
})


test('deployment protocol uses only disposable PostgreSQL and never production credentials', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/deploy-protocol.yml', import.meta.url), 'utf8')
  assert.match(workflow, /^on:\n  pull_request:/m)
  assert.match(workflow, /^permissions:\n  contents: read/m)
  assert.match(workflow, /image: postgres:16/)
  assert.match(workflow, /127\.0\.0\.1:5432:5432/)
  assert.match(workflow, /timeout-minutes: 5/)
  assert.match(workflow, /TRADA_PROTOCOL_POSTGRES_FIXTURE: '1'/)
  assert.match(workflow, /persist-credentials: false/)
  assert.match(workflow, new RegExp(`actions/checkout@${checkoutSha}`))
  assert.doesNotMatch(workflow, /secrets\.|pull_request_target|workflow_dispatch|\b(?:ssh|rsync|scp)\b/)
})


test('full scaffold recovery uses two required isolated shards and retains the unpartitioned local suite',async()=>{
 const workflow=await readFile(workflowPath,'utf8'),scripts=JSON.parse(await readFile(new URL('../../../package.json',import.meta.url),'utf8')).scripts
 assert.match(workflow,/recovery:\n    needs: preflight\n    if: needs.preflight.result == 'success' && needs.preflight.outputs.scope == 'full'/)
 assert.match(workflow,/shard: \[0, 1\]/)
 assert.match(workflow,/TRADA_SCAFFOLD_RECOVERY_SHARD: \$\{\{ matrix.shard \}\}\/2/)
 assert.match(workflow,/run: npm run test:scaffold:recovery/)
 assert.match(scripts['test:scaffold:core'],/--test-skip-pattern/)
 assert.match(scripts['test:scaffold:recovery'],/--test-name-pattern/)
 assert.match(scripts['test:ops:compiled'],/--test-concurrency=2 trada\/tooling\/scripts\/scaffold-trada-app.test.mjs/)
})
