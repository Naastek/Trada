import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assessVerificationRisk, evaluateSelectionChallenge, riskCategories } from './verification-risk.mjs'
import { expectedStages, fullCommand, runFullGate, snapshotInputs, summarizeTimings } from './verify-shadow.mjs'
import { loadAppManifest } from './verify-affected.mjs'

const manifest = loadAppManifest()
const challenges = [
  ['ordinary UI does not prove closure', 'frontend/apps/label/src/App.tsx', 'app-ui', 'dependency-closure-unproven'],
  ['business owner', 'backend/apps/stoka/server/orders.ts', 'app-business', 'dependency-closure-unproven'],
  ['shared UI', 'trada/design-system/src/Button.tsx', 'shared-ui', 'dependency-closure-unproven'],
  ['local auth', 'backend/apps/label/server/auth.ts', 'identity', 'identity-path-requires-full'],
  ['shared session', 'trada/design-system/src/sessionGuard.ts', 'identity', 'identity-path-requires-full'],
  ['migration SQL', 'backend/apps/stoka/drizzle/0057_youthful_silver_centurion.sql', 'migration', 'schema-or-data-path-requires-full'],
  ['shell helper', 'scripts/ops/release-helper.sh', 'release-tooling', 'tooling-or-release-path-requires-full'],
  ['Docker input', 'backend/apps/stoka/Dockerfile', 'release-tooling', 'tooling-or-release-path-requires-full'],
  ['Folio HTTP invisible to imports', 'backend/apps/folio/server/consumerRoutes.ts', 'app-business', 'cross-app-http-or-projection-contract-not-proven'],
]
for (const [name, file, category, reason] of challenges) test(name, () => {
  const risk = assessVerificationRisk([file], manifest)
  assert.equal(risk.requiresFull, true)
  assert.ok(risk.categories.includes(category))
  assert.ok(risk.entries[0].reasons.includes(reason))
})
test('all six categories, unknown input and mixed changes stay conservative', () => {
  assert.deepEqual(assessVerificationRisk(challenges.map(item => item[1]), manifest).categories, [...riskCategories].sort())
  for (const file of ['new-global.css', 'trada/foundation/contracts/src/model.ts', 'package-lock.json']) assert.equal(assessVerificationRisk([file], manifest).requiresFull, true)
  const mixed = assessVerificationRisk(['README.md', challenges[0][1], challenges[3][1]], manifest)
  assert.equal(mixed.requiresFull, true)
  assert.ok(mixed.categories.includes('identity'))
})

test('missed-test challenges distinguish missed failures from incomplete evidence', () => {
  const fixture = { expectedIds: ['label/ui', 'label/denied', 'folio/consumer'], selectedIds: ['label/ui'], results: [{ id: 'label/ui', status: 'passed' }, { id: 'label/denied', status: 'failed' }, { id: 'folio/consumer', status: 'passed' }], fullCompleted: true }
  assert.deepEqual(evaluateSelectionChallenge(fixture), { status: 'missed-failure', missedFailures: ['label/denied'] })
  assert.equal(evaluateSelectionChallenge({ ...fixture, selectedIds: fixture.expectedIds }).status, 'no-missed-failure-observed')
  for (const patch of [
    { fullCompleted: false }, { results: fixture.results.slice(0, 2) },
    { results: [...fixture.results, fixture.results[0]] },
    { results: fixture.results.map(result => ({ ...result, status: 'skipped' })) },
    { results: fixture.results.map(result => ({ ...result, status: 'cancelled' })) },
    { expectedIds: [...fixture.expectedIds, 'label/ui'] }, { selectedIds: ['not-a-test'] },
  ]) assert.equal(evaluateSelectionChallenge({ ...fixture, ...patch }).status, 'inconclusive')
})

function fixture(callback) {
  const root = mkdtempSync(path.join(tmpdir(), 'trada-shadow-fixture-'))
  try { return callback(root) } finally { rmSync(root, { recursive: true, force: true }) }
}
function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
function init(root) {
  git(root, 'init', '--quiet')
  git(root, 'add', '.')
  git(root, '-c', 'user.name=Trada fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture')
}
function packageFile(root, scripts) { writeFileSync(path.join(root, 'package.json'), JSON.stringify({ private: true, scripts })) }

test('real npm timing observes nested lifecycle, preserves failure and marks unrun stages', () => fixture(root => {
  packageFile(root, { 'verify:full': 'npm run test && npm run lint', test: 'node -e "process.exit(7)"', lint: 'node -e "process.exit(0)"' })
  const report = runFullGate({ cwd: root, spawnCommand: (command, args, options) => spawnSync(command, args, { ...options, stdio: 'pipe' }) })
  assert.equal(report.exitCode, 7)
  assert.equal(report.status, 'failed')
  assert.equal(report.timings.stages.find(stage => stage.stage === 'test').status, 'failed')
  assert.equal(report.timings.stages.find(stage => stage.stage === 'lint').status, 'not-run-or-unobserved')
  assert.equal(report.timings.complete, false)
}))

test('spawn failures, exceptions, signals and missing telemetry cannot become timing success', () => fixture(root => {
  for (const result of [{ status: null, error: { code: 'ENOENT' } }, { status: null, signal: 'SIGTERM' }]) {
    const report = runFullGate({ cwd: root, spawnCommand: (...args) => { assert.deepEqual(args.slice(0, 2), fullCommand); return result } })
    assert.equal(report.status, 'failed')
    assert.equal(report.timings.complete, false)
  }
  assert.equal(runFullGate({ cwd: root, spawnCommand: () => { throw new Error('fixture') } }).errorCode, 'SPAWN_THROW')
  const successWithoutTiming = runFullGate({ cwd: root, spawnCommand: () => ({ status: 0 }) })
  assert.equal(successWithoutTiming.status, 'passed')
  assert.equal(successWithoutTiming.timings.complete, false)
  const partial = summarizeTimings([{ event: 'start', pid: 1, parentPid: 2, at: 1, stage: 'test' }])
  assert.equal(partial.stages[0].status, 'incomplete')
}))

test('rename/deletion, whitespace names, untracked inputs and dirty fingerprints', () => fixture(root => {
  mkdirSync(path.join(root, 'backend/apps/label/server'), { recursive: true })
  const old = 'backend/apps/label/server/auth.ts'
  writeFileSync(path.join(root, old), 'export const auth = true\n')
  init(root)
  renameSync(path.join(root, old), path.join(root, 'ordinary file.ts'))
  writeFileSync(path.join(root, 'new\nfile.ts'), 'value')
  const before = snapshotInputs('HEAD', root)
  assert.deepEqual(before.files, [old, 'new\nfile.ts', 'ordinary file.ts'])
  assert.ok(assessVerificationRisk(before.files, manifest).categories.includes('identity'))
  writeFileSync(path.join(root, 'ordinary file.ts'), 'different')
  assert.notEqual(snapshotInputs('HEAD', root).fingerprint, before.fingerprint)
}))

test('real CLI dry run and full gate failure receipt; never runs exploratory plan', () => fixture(root => {
  mkdirSync(path.join(root, 'trada/tooling/scripts'), { recursive: true })
  mkdirSync(path.join(root, 'trada/foundation/shared/src'), { recursive: true })
  for (const file of ['verify-shadow.mjs', 'verification-runtime-impact.mjs', 'verification-risk.mjs', 'verification-timing-hook.mjs', 'verify-affected.mjs', 'verification-groups.mjs', 'verification-dependencies.mjs']) copyFileSync(new URL(file, import.meta.url), path.join(root, 'trada/tooling/scripts', file))
  writeFileSync(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), JSON.stringify(manifest))
  packageFile(root, { 'verify:full': 'npm run test', test: 'node -e "process.exit(17)"', 'build:packages': 'node -e "process.exit(99)"' })
  init(root)
  writeFileSync(path.join(root, 'untracked.ts'), 'changed\n')
  const cli = (...args) => spawnSync(process.execPath, ['trada/tooling/scripts/verify-shadow.mjs', ...args], { cwd: root, encoding: 'utf8' })
  const dry = cli('--json')
  assert.equal(dry.status, 0, dry.stderr)
  const plan = JSON.parse(dry.stdout)
  assert.equal(plan.status, 'planned')
  assert.equal(plan.fullGate.status, 'not-run')
  assert.equal(plan.exploratoryCandidate.eligibleForGate, false)
  assert.deepEqual(plan.commands.at(-1), fullCommand)
  assert.notEqual(cli('--base', '--all', '--json').status, 0)
  assert.notEqual(cli('--base', 'missing-revision', '--json').status, 0)
  assert.notEqual(cli().status, 0)
  const forbidden = path.join(root, 'receipt.json')
  assert.notEqual(cli('--report', forbidden).status, 0)
  assert.equal(existsSync(forbidden), false)
  fixture(receipts => {
    const receipt = path.join(receipts, 'failure.json')
    const result = cli('--report', receipt)
    assert.equal(result.status, 17, result.stderr)
    const report = JSON.parse(readFileSync(receipt, 'utf8'))
    assert.equal(report.fullGate.exitCode, 17)
    assert.equal(report.inputsStable, true)
    assert.equal(report.comparison.status, 'not-run')
    const original = readFileSync(receipt, 'utf8')
    assert.notEqual(cli('--report', receipt).status, 0)
    assert.equal(readFileSync(receipt, 'utf8'), original)
  })
}))


test('full successful lifecycle is observed without replacing scripts or npm hooks', () => fixture(root => {
  const scripts = Object.fromEntries(expectedStages.map(stage => [stage, 'node -e "process.exit(0)"']))
  scripts['verify:full'] = 'npm run test && npm run lint && npm run build:web:apps && npm run build:api:apps'
  scripts.test = 'npm run check:file-size && npm run verify:architecture && npm run test:web && npm run test:api && npm run test:ops:core'
  scripts['verify:architecture'] = 'npm run test:packages'
  scripts['test:packages'] = 'npm run build:packages && npm run test:packages:prepared'
  scripts['test:packages:prepared'] = 'npm run test:tooling'
  scripts.lint = 'npm run lint:packages && npm run lint:web && npm run lint:api'
  scripts.pretest = 'node -e "require(\'fs\').writeFileSync(\'pretest-ran\', \'yes\')"'
  scripts.posttest = 'node -e "require(\'fs\').writeFileSync(\'posttest-ran\', \'yes\')"'
  packageFile(root, scripts)
  const report = runFullGate({ cwd: root, spawnCommand: (command, args, options) => spawnSync(command, args, { ...options, stdio: 'pipe' }) })
  assert.equal(report.status, 'passed')
  assert.equal(report.timings.complete, true)
  assert.ok(report.timings.stages.every(stage => stage.durationMs >= 0))
  assert.equal(existsSync(path.join(root, 'pretest-ran')), true)
  assert.equal(existsSync(path.join(root, 'posttest-ran')), true)
}))


test('fingerprints reject final and parent symlinks without reading external files', () => fixture(root => fixture(outside => {
  mkdirSync(path.join(root, 'directory'))
  writeFileSync(path.join(root, 'directory/tracked.ts'), 'tracked')
  writeFileSync(path.join(outside, 'tracked.ts'), 'external input')
  init(root)
  rmSync(path.join(root, 'directory'), { recursive: true })
  symlinkSync(outside, path.join(root, 'directory'))
  assert.throws(() => snapshotInputs('HEAD', root), /symlink/)
  rmSync(path.join(root, 'directory'))
  symlinkSync(path.join(outside, 'tracked.ts'), path.join(root, 'file.ts'))
  assert.throws(() => snapshotInputs('HEAD', root), /symlink/)
})))

test('missing, duplicate, orphan and malformed timing events never count as complete', () => {
  const events = expectedStages.flatMap((stage, index) => [
    { event: 'start', pid: index + 1, parentPid: 100, stage, at: 1 },
    { event: 'end', pid: index + 1, parentPid: 100, stage, at: 2, exitCode: 0, durationMs: 1 },
  ])
  assert.equal(summarizeTimings(events).complete, true)
  assert.ok(expectedStages.includes('check:file-size'))
  assert.equal(summarizeTimings(events.filter(event => event.stage !== 'check:file-size')).complete, false)
  for (const changed of [
    events.map(event => ({ ...event, durationMs: undefined })),
    events.map(event => ({ ...event, durationMs: -1 })),
    [...events, events[0]], [...events, events[1]], [null, ...events],
    [...events.slice(1)], [events[1], events[0], ...events.slice(2)],
    events.map(event => ({ ...event, at: event.event === 'end' ? 0 : 1 })),
  ]) assert.equal(summarizeTimings(changed).complete, false)
})
