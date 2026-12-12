import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveVerifyConcurrency, runParallelPool, summarizeRealPostgresSuiteResults } from './verify.mjs'

const cli = fileURLToPath(new URL('./verify.mjs', import.meta.url))
test('incremental plans classify changes and include untracked files', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'trada-verify-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const git = path.join(dir, 'git')
  await writeFile(git, '#!/bin/sh\nif [ "$1" = diff ]; then printf "%s\\0" "$DIFF_FILE"; else printf "%s\\0" "$NEW_FILE"; fi\n')
  await chmod(git, 0o755)
  const plan = (diff, untracked = '') => {
    const result = spawnSync(process.execPath, [cli, '--base', 'fixture', '--json'], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DIFF_FILE: diff, NEW_FILE: untracked }, encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  assert.equal(plan('docs/development.md').scope, 'docs-only')
  const shell = plan('trada/tooling/scripts/ops/install-nginx-config.sh')
  assert.ok(shell.commands.some(command => command.includes('trada/tooling/scripts/ops/install-nginx-config.test.mjs')))
  assert.ok(!shell.commands.some(command => command.includes('trada/tooling/scripts/ops/install-nginx-config.sh')))
  const deleted = plan('trada/tooling/scripts/ops/removed.test.mjs')
  assert.ok(!deleted.commands.some(command => command.includes('trada/tooling/scripts/ops/removed.test.mjs')))
  const testOnly = plan('frontend/apps/seal/src/example.test.ts')
  assert.equal(testOnly.scope, 'affected')
  assert.deepEqual(testOnly.workspaces, ['frontend/apps/seal'])
  assert.ok(testOnly.commands.some(command => command.includes('test:run')))
  assert.equal(plan('package.json').scope, 'affected')
  assert.equal(plan('unknown/source.ts').scope, 'affected')
  const app = plan('docs/development.md', 'frontend/apps/seal/src/example.ts')
  assert.equal(app.scope, 'affected')
  assert.deepEqual(app.workspaces, ['frontend/apps/seal'])
  assert.ok(app.commands.some(command => command.includes('test:run')))
  assert.ok(app.commands.some(command => command.includes('build:workspace')))
  assert.ok(!app.commands.some(command => command.includes('check:architecture')))
  assert.deepEqual(plan('unknown/source.ts').unmapped, ['unknown/source.ts'])
  const shared = plan('packages/formdesk-domain/src/index.ts')
  assert.ok(shared.workspaces.includes('backend/apps/formdesk'))
  assert.ok(!shared.workspaces.includes('backend/apps/stoka'))
  const integration = plan('frontend/integrations/themePreference/index.tsx')
  assert.ok(integration.commands.some(command => command.includes('test:theme-integration')))
  const tradeLineage = plan('frontend/integrations/tradeLineage/sandboxEngine.ts')
  assert.ok(tradeLineage.commands.some(command => command.includes('frontend/integrations/tradeLineage/vitest.config.ts')))
})

test('valid root dependency and metadata changes retain known checks and report gaps', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-verify-dependencies-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (file, value) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), JSON.stringify(value))
  }
  for (const file of ['verify.mjs', 'verify-plan.mjs', 'verification-dependencies.mjs', 'path-ownership.mjs']) {
    await mkdir(path.join(root, 'trada/tooling/scripts'), { recursive: true })
    await copyFile(new URL(file, import.meta.url), path.join(root, 'trada/tooling/scripts', file))
  }
  const pkg = { name: 'fixture', private: true, workspaces: ['packages/consumer', 'packages/unrelated'], dependencies: { shared: '1' } }
  await put('package.json', pkg)
  await put('trada/foundation/shared/src/app-manifest.json', { apps: [] })
  await put('packages/consumer/package.json', { name: 'consumer', dependencies: { shared: '1' }, scripts: { test: 'node -e "console.log(12345)"' } })
  await put('packages/unrelated/package.json', { name: 'unrelated', scripts: { test: 'exit 99' } })
  const before = { lockfileVersion: 3, requires: false, packages: {
    '': pkg, 'packages/consumer': { dependencies: { shared: '1' } },
    'packages/unrelated': {}, 'node_modules/shared': { version: '1' },
  } }
  await put('package-lock.json', before)
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const base = git('rev-parse', 'HEAD')
  const run = (...args) => spawnSync(process.execPath, [path.join(root, 'trada/tooling/scripts/verify.mjs'), '--base', base, ...args], { encoding: 'utf8' })
  const after = structuredClone(before)
  after.packages['node_modules/shared'].version = '2'
  after.packages[''].dependencies.shared = '2'
  after.packages['node_modules/orphan'] = { version: '1' }
  await put('package.json', { ...pkg, dependencies: { shared: '2' } })
  await put('package-lock.json', after)
  let result = run('--json')
  assert.equal(result.status, 0, result.stderr)
  let plan = JSON.parse(result.stdout)
  assert.deepEqual(plan.workspaces, ['packages/consumer'])
  for (const reason of ['root-lock-entry', 'root-config:dependencies', 'root-dependency:node_modules/shared', 'unowned-dependency:node_modules/orphan']) assert.ok(plan.unmapped.includes(reason))
  result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /12345/)
  assert.match(result.stdout, /未映射检查入口/)
  // Metadata alone is valid but cannot be represented as a workspace check.
  await put('package.json', pkg)
  await put('package-lock.json', { ...before, requires: true })
  result = run('--json')
  assert.equal(result.status, 0, result.stderr)
  plan = JSON.parse(result.stdout)
  assert.deepEqual(plan.workspaces, [])
  assert.ok(plan.unmapped.includes('lock-metadata:requires'))
  // Metadata must not discard independently known consumers.
  after.requires = true
  await put('package-lock.json', after)
  result = run('--json')
  assert.equal(result.status, 0, result.stderr)
  plan = JSON.parse(result.stdout)
  assert.deepEqual(plan.workspaces, ['packages/consumer'])
  assert.ok(plan.unmapped.includes('lock-metadata:requires'))
  await put('package-lock.json', { lockfileVersion: 3, packages: [] })
  assert.notEqual(run('--json').status, 0)
})

test('resolveVerifyConcurrency respects env override and bounds CPU defaults', () => {
  assert.equal(resolveVerifyConcurrency({ envValue: '', cpuCount: 16 }), 4)
  assert.equal(resolveVerifyConcurrency({ envValue: '', cpuCount: 8 }), 4)
  assert.equal(resolveVerifyConcurrency({ envValue: '', cpuCount: 4 }), 2)
  assert.equal(resolveVerifyConcurrency({ envValue: '', cpuCount: 2 }), 1)
  assert.equal(resolveVerifyConcurrency({ envValue: '3', cpuCount: 16 }), 3)
  assert.equal(resolveVerifyConcurrency({ envValue: '1', cpuCount: 16 }), 1)
  assert.equal(resolveVerifyConcurrency({ envValue: '0', cpuCount: 8 }), 4)
  assert.equal(resolveVerifyConcurrency({ envValue: 'invalid', cpuCount: 8 }), 4)
})

test('runParallelPool bounds concurrency and stops claiming new items after failure', async () => {
  let active = 0
  let maxActive = 0
  const started = []
  let failed = false
  await runParallelPool(
    ['a', 'b', 'c', 'd', 'e'],
    2,
    async item => {
      started.push(item)
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 40))
      if (item === 'a') failed = true
      active -= 1
    },
    { shouldStop: () => failed },
  )
  assert.equal(maxActive, 2)
  assert.ok(started.length < 5, `expected pool to stop early after failure, got ${started.join(',')}`)
})

test('multi-workspace execution runs prerequisites first, preserves per-workspace order, runs bounded parallel pool, and reports failures clearly', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-verify-parallel-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (file, value) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value))
  }
  for (const file of ['verify.mjs', 'verify-plan.mjs', 'verification-dependencies.mjs', 'path-ownership.mjs']) {
    await mkdir(path.join(root, 'trada/tooling/scripts'), { recursive: true })
    await copyFile(new URL(file, import.meta.url), path.join(root, 'trada/tooling/scripts', file))
  }

  // Helper script executed by workspace npm scripts to record events & concurrency deterministically.
  await put('scripts/step.mjs', `
    import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
    import path from 'node:path'
    const [ws, stage] = process.argv.slice(2)
    const stateDir = process.env.VERIFY_TEST_STATE_DIR
    const activeDir = path.join(stateDir, 'active')
    mkdirSync(activeDir, { recursive: true })
    const logFile = path.join(stateDir, 'events.log')
    const sharedMarker = path.join(stateDir, 'shared-built.marker')
    if (ws === 'packages/shared' && stage === 'build') {
      writeFileSync(sharedMarker, 'built')
      appendFileSync(logFile, JSON.stringify({ ws, stage, type: 'done' }) + '\\n')
      process.exit(0)
    }
    if (!existsSync(sharedMarker)) {
      console.error('prerequisite packages/shared was not built before ' + ws + ':' + stage)
      process.exit(9)
    }
    const token = path.join(activeDir, ws.replaceAll('/', '_') + '-' + process.pid)
    writeFileSync(token, stage)
    const activeNow = readdirSync(activeDir).length
    appendFileSync(logFile, JSON.stringify({ ws, stage, type: 'start', activeNow }) + '\\n')
    await new Promise(resolve => setTimeout(resolve, stage === 'test' ? 180 : 30))
    rmSync(token, { force: true })
    if (process.env.FAIL_WS === ws && stage === 'test') {
      console.error('simulated failure in ' + ws)
      appendFileSync(logFile, JSON.stringify({ ws, stage, type: 'fail' }) + '\\n')
      process.exit(7)
    }
    appendFileSync(logFile, JSON.stringify({ ws, stage, type: 'done' }) + '\\n')
  `)

  const pkg = { name: 'fixture-parallel', private: true, workspaces: ['packages/*', 'frontend/apps/*'] }
  await put('package.json', pkg)
  await put('trada/foundation/shared/src/app-manifest.json', {
    apps: ['alpha', 'beta', 'gamma'].map(key => ({
      key,
      runtimeEnabled: true,
      frontend: { workspace: `frontend/apps/${key}` },
      backend: { workspace: `backend/apps/${key}` },
    })),
  })
  await put('packages/shared/package.json', {
    name: '@fixture/shared',
    scripts: {
      build: 'node ../../scripts/step.mjs packages/shared build',
      'test:prepared': 'node ../../scripts/step.mjs packages/shared test-prepared',
      'test:run': 'exit 88',
    },
  })
  await put('packages/shared/index.js', 'export const v = 1\n')
  for (const app of ['alpha', 'beta', 'gamma']) {
    await put(`frontend/apps/${app}/package.json`, {
      name: `@fixture/${app}`,
      dependencies: { '@fixture/shared': 'file:../../../packages/shared' },
      scripts: {
        lint: `node ../../../scripts/step.mjs frontend/apps/${app} lint`,
        'test:run': `node ../../../scripts/step.mjs frontend/apps/${app} test`,
        'build:workspace': `node ../../../scripts/step.mjs frontend/apps/${app} build`,
      },
    })
    await put(`frontend/apps/${app}/index.js`, `export const name = '${app}'\n`)
  }

  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init')
  const base = git('rev-parse', 'HEAD')

  // Touch shared package so all 3 app workspaces + packages/shared are selected
  await put('packages/shared/index.js', 'export const v = 2\n')

  const stateDirPass = path.join(root, '.state-pass')
  await mkdir(stateDirPass, { recursive: true })
  const runVerify = (extraArgs, extraEnv) => spawnSync(
    process.execPath,
    [path.join(root, 'trada/tooling/scripts/verify.mjs'), '--base', base, ...extraArgs],
    { encoding: 'utf8', env: { ...process.env, ...extraEnv } },
  )

  // Verify --json remains backwards-compatible and prefers *:prepared when available
  const jsonResult = runVerify(['--json'], { VERIFY_TEST_STATE_DIR: stateDirPass })
  assert.equal(jsonResult.status, 0, jsonResult.stderr)
  const plan = JSON.parse(jsonResult.stdout)
  assert.equal(plan.scope, 'affected')
  assert.deepEqual(plan.workspaces, ['frontend/apps/alpha', 'frontend/apps/beta', 'frontend/apps/gamma', 'packages/shared'])
  assert.ok(plan.commands[0].includes('./packages/shared') && plan.commands[0].includes('build'))
  assert.ok(plan.commands.some(cmd => cmd.includes('./packages/shared') && cmd.includes('test:prepared')))
  assert.ok(!plan.commands.some(cmd => cmd.includes('./packages/shared') && cmd.includes('test:run')))

  // Verify bounded parallel execution (concurrency=2)
  const passResult = runVerify([], { VERIFY_TEST_STATE_DIR: stateDirPass, TRADA_VERIFY_CONCURRENCY: '2' })
  assert.equal(passResult.status, 0, `${passResult.stdout}\n${passResult.stderr}`)
  const events = (await readFile(path.join(stateDirPass, 'events.log'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line))

  // Prerequisite build ran first before any workspace stage
  assert.deepEqual(events[0], { ws: 'packages/shared', stage: 'build', type: 'done' })
  // Concurrency peaked at 2 (parallel, bounded by TRADA_VERIFY_CONCURRENCY=2)
  const maxActive = Math.max(...events.filter(e => e.type === 'start').map(e => e.activeNow))
  assert.equal(maxActive, 2, `expected bounded peak concurrency of 2, observed ${maxActive}`)
  // Within each app workspace, lint -> test -> build ran strictly in order
  for (const app of ['alpha', 'beta', 'gamma']) {
    const ws = `frontend/apps/${app}`
    const doneStages = events.filter(e => e.ws === ws && e.type === 'done').map(e => e.stage)
    assert.deepEqual(doneStages, ['lint', 'test', 'build'])
  }

  // Verify failure reporting, non-zero exit code, and skipping remaining stages in failed workspace
  const stateDirFail = path.join(root, '.state-fail')
  await mkdir(stateDirFail, { recursive: true })
  const failResult = runVerify([], {
    VERIFY_TEST_STATE_DIR: stateDirFail,
    TRADA_VERIFY_CONCURRENCY: '2',
    FAIL_WS: 'frontend/apps/beta',
  })
  assert.equal(failResult.status, 7)
  assert.match(failResult.stderr, /\[frontend\/apps\/beta\]/)
  assert.match(failResult.stderr, /simulated failure in frontend\/apps\/beta/)
  assert.match(failResult.stderr, /test:run/)
  const failEvents = (await readFile(path.join(stateDirFail, 'events.log'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line))
  assert.ok(!failEvents.some(e => e.ws === 'frontend/apps/beta' && e.stage === 'build'))
})

test('summarizeRealPostgresSuiteResults accurately counts executed, failed, and skipped real PG tests', () => {
  const skippedOutput = [
    ' ✓ server/verifiedProfit.test.ts (8 tests) 120ms',
    ' ↓ server/arApPostgres.test.ts (14 tests | 14 skipped)',
  ].join('\n')
  const skippedSummary = summarizeRealPostgresSuiteResults(skippedOutput, 'backend/apps/richer')
  assert.equal(skippedSummary.totalExecuted, 0)
  assert.equal(skippedSummary.totalPassed, 0)
  assert.equal(skippedSummary.totalFailed, 0)
  assert.equal(skippedSummary.totalSkipped, 14)
  assert.equal(skippedSummary.suites[0].file, 'server/arApPostgres.test.ts')

  const executedOutput = [
    ' ✓ server/arApPostgres.test.ts (14 tests) 4.2s',
  ].join('\n')
  const executedSummary = summarizeRealPostgresSuiteResults(executedOutput, 'backend/apps/richer')
  assert.equal(executedSummary.totalExecuted, 14)
  assert.equal(executedSummary.totalPassed, 14)
  assert.equal(executedSummary.totalFailed, 0)
  assert.equal(executedSummary.totalSkipped, 0)

  const mixedOutput = [
    ' ❯ server/arApPostgres.test.ts (14 tests | 2 failed | 3 skipped) 2.1s',
  ].join('\n')
  const mixedSummary = summarizeRealPostgresSuiteResults(mixedOutput, 'backend/apps/richer')
  assert.equal(mixedSummary.totalExecuted, 11)
  assert.equal(mixedSummary.totalPassed, 9)
  assert.equal(mixedSummary.totalFailed, 2)
  assert.equal(mixedSummary.totalSkipped, 3)

  const noneSummary = summarizeRealPostgresSuiteResults(' ✓ server/other.test.ts (5 tests) 50ms', 'backend/apps/richer')
  assert.equal(noneSummary.suites.length, 0)
  assert.equal(noneSummary.totalExecuted, 0)
  assert.equal(noneSummary.totalSkipped, 0)
})
