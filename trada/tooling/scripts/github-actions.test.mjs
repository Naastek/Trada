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

test('PR and main push use four fixed lanes, exact SHAs and one fail-closed verification check', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  const scripts = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')).scripts

  assert.match(workflow, /^on:\n  pull_request:\n  push:\n    branches: \[main\]\n/m)
  assert.doesNotMatch(workflow, /workflow_dispatch|schedule:|pull_request_target/)
  assert.match(workflow, /^permissions:\n  contents: read\n/m)
  assert.deepEqual([...workflow.matchAll(/^  (preflight|shared|web|api|ops|verification):$/gm)].map(match => match[1]),
    ['preflight', 'shared', 'web', 'api', 'ops', 'verification'])
  assert.match(workflow, /cancel-in-progress: .*github\.event_name == 'pull_request'/)
  assert.match(workflow, /TRADA_FILE_SIZE_BASE: .*github\.event\.pull_request\.base\.sha .*github\.event\.before/)
  assert.ok(workflow.includes('github.event.pull_request.head.sha || github.sha'))
  assert.equal((workflow.match(/ref: .*github\.event\.pull_request\.head\.sha \|\| github\.sha/g) ?? []).length, 5)
  assert.equal((workflow.match(/uses: actions\/checkout@/g) ?? []).length, 5)
  assert.equal((workflow.match(/uses: actions\/setup-node@/g) ?? []).length, 5)
  assert.equal((workflow.match(/fetch-depth: 0/g) ?? []).length, 5)
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, 5)
  assert.equal((workflow.match(/node-version: 22\.16\.0/g) ?? []).length, 5)
  for (const line of workflow.split('\n').filter(line => line.includes('uses:'))) assert.match(line, /@[0-9a-f]{40}$/)
  assert.match(workflow, new RegExp('actions/checkout@' + checkoutSha))
  assert.match(workflow, new RegExp('actions/setup-node@' + setupNodeSha))
  assert.equal((workflow.match(/npm ci --dry-run --ignore-scripts/g) ?? []).length, 1)
  assert.equal((workflow.match(/- run: npm run check:file-size/g) ?? []).length, 1)
  assert.match(workflow, /git cat-file -e "\$BASE_SHA\^\{commit\}"/)
  assert.match(workflow, /git diff --check "\$BASE_SHA"/)
  assert.match(workflow, /--no-renames', '--name-only', '-z', '--diff-filter=ACDMRTUXB'/)
  assert.match(workflow, /if: github\.event_name == 'pull_request' && steps\.pr-scope\.outputs\.scope == 'docs'/)
  assert.match(workflow, /npm run verify:affected -- --base "\$BASE_SHA"/)
  assert.match(workflow, /if: needs\.preflight\.result == 'success' && needs\.preflight\.outputs\.scope == 'full'/)
  for (const name of ['shared', 'web', 'api', 'ops']) {
    assert.ok(workflow.includes('npm run verify:ci:' + name))
    assert.equal(typeof scripts['verify:ci:' + name], 'string', name)
  }
  assert.match(scripts['verify:ci:shared'], /build:packages.*lint:packages.*verify:architecture:prepared/)
  assert.match(scripts['verify:ci:web'], /build:packages.*lint:web.*test:web.*build:web:apps/)
  assert.match(scripts['verify:ci:api'], /build:packages.*lint:api.*test:api.*build:api:apps/)
  assert.match(scripts['verify:ci:ops'], /test:ops:core/)
  assert.match(workflow, /npm run verify:ci:extras -- --base "\$BASE_SHA"/)
  assert.match(scripts['verify:ci:extras'], /verify-affected\.mjs --supplemental/)
  const opsLane = workflow.split('  ops:\n')[1]?.split('  verification:\n')[0]
  assert.match(opsLane, /Verify pull request supplements\n        if: github\.event_name == 'pull_request'/)
  assert.match(workflow, /needs: \[preflight, shared, web, api, ops\]\n    if: always\(\)/)
  assert.doesNotMatch(workflow, /\bdeploy-production\b|secrets\.|\b(?:ssh|rsync|scp|curl|wget)\b/i)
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
    SHARED: 'success', WEB: 'success', API: 'success', OPS: 'success' }
  const run = values => spawnSync('bash', ['-e', '-u', '-o', 'pipefail', '-c', script],
    { env: { ...process.env, ...base, ...values }, encoding: 'utf8' })
  assert.equal(run({}).status, 0)
  for (const name of ['SHARED', 'WEB', 'API', 'OPS']) {
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      assert.notEqual(run({ [name]: result }).status, 0, name + '=' + result)
    }
  }
  for (const result of ['failure', 'cancelled', 'skipped', '']) {
    assert.notEqual(run({ PREFLIGHT: result }).status, 0, 'preflight=' + result)
  }
  assert.equal(run({ EVENT: 'pull_request', SCOPE: 'docs', SHARED: 'skipped', WEB: 'skipped', API: 'skipped', OPS: 'skipped' }).status, 0)
  assert.notEqual(run({ EVENT: 'push', SCOPE: 'docs', SHARED: 'skipped', WEB: 'skipped', API: 'skipped', OPS: 'skipped' }).status, 0)
  assert.notEqual(run({ EVENT: 'pull_request', SCOPE: 'docs', SHARED: 'success', WEB: 'skipped', API: 'skipped', OPS: 'skipped' }).status, 0)
  assert.notEqual(run({ SCOPE: '' }).status, 0)
})

test('PR scope classifier keeps Markdown fast and sends executable changes to every lane', async t => {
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
  const output = path.join(root, 'scope.txt')
  const classify = (since = base) => spawnSync(process.execPath, ['-', since, output], { cwd: root, input: classifier, encoding: 'utf8' })
  assert.equal(classify().status, 0)
  assert.equal(await readFile(output, 'utf8'), 'scope=docs\n')
  await writeFile(path.join(root, 'code.mjs'), 'export const changed = true\n')
  assert.equal(git('add', 'code.mjs').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'code').status, 0)
  assert.equal(classify().status, 0)
  assert.equal(await readFile(output, 'utf8'), 'scope=docs\nscope=full\n')
  const beforeTypechange = git('rev-parse', 'HEAD').stdout.trim()
  await rm(path.join(root, 'code.mjs'))
  await symlink('README.md', path.join(root, 'code.mjs'))
  await writeFile(path.join(root, 'docs', 'change.md'), 'docs updated\n')
  assert.equal(git('add', '-A').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'typechange').status, 0)
  assert.match(git('diff', '--no-renames', '--name-status', beforeTypechange).stdout, /T\tcode\.mjs/)
  assert.equal(classify(beforeTypechange).status, 0)
  assert.equal(await readFile(output, 'utf8'), 'scope=docs\nscope=full\nscope=full\n')
  await writeFile(path.join(root, 'source.mjs'), 'export const source = true\n')
  assert.equal(git('add', '-A').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'rename base').status, 0)
  const beforeRename = git('rev-parse', 'HEAD').stdout.trim()
  await rename(path.join(root, 'source.mjs'), path.join(root, 'renamed.md'))
  assert.equal(git('add', '-A').status, 0)
  assert.equal(git('-c', 'user.name=CI Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'rename to Markdown').status, 0)
  assert.match(git('diff', '--no-renames', '--name-status', beforeRename).stdout, /D\tsource\.mjs/)
  assert.equal(classify(beforeRename).status, 0)
  assert.equal(await readFile(output, 'utf8'), 'scope=docs\nscope=full\nscope=full\nscope=full\n')
})

test('CI supplements follow the real verifier plan beyond the fixed full gate', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-ci-supplements-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const scriptDir = path.join(root, 'trada/tooling/scripts')
  await mkdir(scriptDir, { recursive: true })
  for (const file of ['verify-affected.mjs', 'verification-groups.mjs', 'verification-dependencies.mjs', 'verification-runtime-impact.mjs', 'verification-risk.mjs']) {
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
  assert.equal(planned.scope, 'full')
  assert.equal(extras.scope, 'full')
  assert.deepEqual(extras.files, ['trada/tooling/scripts/ops/app-release-containers.test.mjs'])
  assert.deepEqual(extras.commands, planned.commands.filter(([command, args]) =>
    !(command === 'git' && args[0] === 'diff' && args[1] === '--check')
    && !(command === 'npm' && args[0] === 'run' && args[1] === 'verify:full')))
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
