import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCiEvidence, evidenceDigest, inspectGithubEvidence, logDigest, testId } from './verification-ci-evidence.mjs'

// Synthetic evidence challenges, never archived CI receipts or gate proof.
const sha = 'a'.repeat(40)
const environment = { node: 'v22.16.0', npm: '10.9.2', image: 'ubuntu-24.04', imageVersion: '20261004.327.1', arch: 'x64' }
function fixture() {
  const target = { sha, environment }
  const run = { headSha: sha, runAttempt: 1, url: 'https://github.com/Naastek/Trada/actions/runs/123', status: 'completed', conclusion: 'failure', jobs: [{ databaseId: 1001, status: 'completed', conclusion: 'failure' }] }
  const log = `[command]/usr/bin/git log -1 --format=%H\n${sha}\nnode: v22.16.0\nnpm: 10.9.2\nImage: ubuntu-24.04\nVersion: 20261004.327.1\nAcquiring 22.16.0 - x64 from fixture\n> npm run verify:full\n`
  const tests = [testId('label', 'auth.test.ts', 'permits owner'), testId('label', 'auth.test.ts', 'denies other user')]
  const inventory = { schema: 'trada-test-inventory/v1', sha, environment, shards: [{ id: 'label', jobId: 1001, runner: 'vitest-json', root: '/workspace/label', tests }] }
  const inventoryDigest = evidenceDigest(inventory)
  const selection = { schema: 'trada-test-selection/v1', sha, environment, inventoryDigest, ids: [tests[0]] }
  const report = { numTotalTestSuites: 1, numPassedTestSuites: 0, numFailedTestSuites: 1, numPendingTestSuites: 0, numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, numPendingTests: 0, numTodoTests: 0, success: false,
    testResults: [{ name: '/workspace/label/auth.test.ts', message: '', status: 'failed', assertionResults: [{ fullName: 'permits owner', status: 'passed' }, { fullName: 'denies other user', status: 'failed' }] }] }
  const artifacts = [{ shardId: 'label', jobId: 1001, sha, environment, runUrl: run.url, runAttempt: 1, inventoryDigest, digest: evidenceDigest(report), report }]
  const logBinding = { schema: 'trada-ci-log-source/v1', runUrl: run.url, runAttempt: run.runAttempt, jobId: 1001, digest: logDigest(log), metadataDigest: evidenceDigest(run) }
  return { target, run, log, inventory, selection, artifacts, logBinding }
}

test('bound Vitest results detect a failed test outside selection without granting release authority', () => {
  const input = fixture(), result = compareCiEvidence(input)
  assert.equal(result.status, 'missed-failure')
  assert.deepEqual(result.observedOutsideFailures, [input.inventory.shards[0].tests[1]])
  assert.equal(result.eligibleForGate, false)
  input.selection.ids = input.inventory.shards[0].tests
  assert.equal(compareCiEvidence(input).status, 'no-missed-failure-observed')
})

test('all-pass observation still has no gate authority', () => {
  const input = fixture()
  input.run.conclusion = 'success'; input.run.jobs[0].conclusion = 'success'
  const report = input.artifacts[0].report
  report.numFailedTests = 0; report.numPassedTests = 2; report.success = true; report.numFailedTestSuites = 0; report.numPassedTestSuites = 1
  report.testResults[0].status = 'passed'; report.testResults[0].assertionResults[1].status = 'passed'
  input.artifacts[0].digest = evidenceDigest(report)
  input.logBinding.metadataDigest = evidenceDigest(input.run)
  const result = compareCiEvidence(input)
  assert.equal(result.status, 'no-missed-failure-observed')
  assert.equal(result.eligibleForGate, false)
})

const challenges = [
  ['old failed SHA cannot qualify new SHA', input => { input.target.sha = 'b'.repeat(40) }],
  ['old success cannot qualify new SHA', input => { input.run.conclusion = 'success'; input.target.sha = 'b'.repeat(40) }],
  ['different checkout', input => { input.log = input.log.replace(sha, 'b'.repeat(40)) }],
  ['different Node environment', input => { input.target.environment = { ...environment, node: 'v26.10.0' } }],
  ['missing runtime environment', input => { delete input.target.environment }],
  ['run cancelled', input => { input.run.conclusion = 'cancelled' }],
  ['job cancelled despite run completed', input => { input.run.jobs[0].conclusion = 'cancelled' }],
  ['log cancellation overrides success-shaped metadata', input => { input.log += '##[error]The operation was canceled.\n' }],
  ['no run attempt', input => { delete input.run.runAttempt }],
  ['wrong attempt artifact', input => { input.artifacts[0].runAttempt = 2 }],
  ['wrong run artifact', input => { input.artifacts[0].runUrl += '4' }],
  ['artifact SHA mismatch', input => { input.artifacts[0].sha = 'b'.repeat(40) }],
  ['artifact environment mismatch', input => { input.artifacts[0].environment = { ...environment, arch: 'arm64' } }],
  ['missing independent inventory', input => { delete input.inventory }],
  ['missing selection', input => { delete input.selection }],
  ['missing artifacts', input => { delete input.artifacts }],
  ['missing shard', input => { input.artifacts = [] }],
  ['duplicate shard', input => { input.artifacts.push(structuredClone(input.artifacts[0])) }],
  ['unknown shard', input => { input.artifacts.push({ ...input.artifacts[0], shardId: 'other' }) }],
  ['unsupported Node text runner', input => { input.inventory.shards[0].runner = 'node-text' }],
  ['tampered artifact', input => { input.artifacts[0].report.numTotalTests = 100 }],
  ['unknown selected test', input => { input.selection.ids.push('unknown') }],
  ['duplicate selection', input => { input.selection.ids.push(input.selection.ids[0]) }],
  ['dry-run full command is not execution', input => { input.log = input.log.replace('> npm run verify:full', '- npm run verify:full') }],
]
for (const [name, mutate] of challenges) test(name, () => {
  const input = fixture(); mutate(input)
  const result = compareCiEvidence(input)
  assert.equal(result.status, 'inconclusive')
  assert.equal(result.eligibleForGate, false)
})

for (const status of ['skipped', 'pending', 'todo', 'cancelled']) test(`test ${status} cannot prove complete comparison`, () => {
  const input = fixture(), report = input.artifacts[0].report
  report.testResults[0].assertionResults[1].status = status
  report.testResults[0].status = 'passed'; report.numFailedTests = 0; report.success = true
  report.numPendingTests = status === 'todo' ? 0 : 1; report.numTodoTests = status === 'todo' ? 1 : 0
  input.artifacts[0].digest = evidenceDigest(report)
  assert.equal(compareCiEvidence(input).status, 'inconclusive')
})

test('count loss, duplicate IDs, out-of-root suite and hook failures are inconclusive even with recomputed digest', () => {
  for (const mutate of [
    report => { report.numPassedTests = 5 },
    report => { report.testResults[0].assertionResults.pop() },
    report => { report.testResults[0].assertionResults[1].fullName = 'permits owner' },
    report => { report.testResults[0].name = '/other/auth.test.ts' },
    report => { report.testResults[0].name = '/workspace/label/../other/auth.test.ts' },
    report => { report.testResults[0].assertionResults[1].status = 'passed' },
  ]) {
    const input = fixture(); mutate(input.artifacts[0].report)
    input.artifacts[0].digest = evidenceDigest(input.artifacts[0].report)
    assert.equal(compareCiEvidence(input).status, 'inconclusive')
  }
})

test('GitHub text prefixes and ANSI are parsed; failure text is not promoted to a stable test ID', () => {
  const input = fixture()
  input.log = input.log.split('\n').map(text => `verification\tstep\t2026-10-09T09:00:00Z ${text}`).join('\n')
  input.log += '\nverification\tstep\t2026-10-09T09:00:01Z \u001b[31mnot ok 3 - denied-user test\u001b[0m'
  input.logBinding.digest = logDigest(input.log)
  const result = inspectGithubEvidence(input)
  assert.deepEqual(result.bindingGaps, [])
  assert.equal(result.observedFailures[0].identity, 'unbound-log-observation')
  assert.equal(result.perTestInventoryAvailableFromLog, false)
})

test('real archived failure line remains diagnostic with missing SHA/environment', () => {
  // Exact failure marker from the existing test-web.log; no invented metadata.
  const result = compareCiEvidence({ run: {}, target: { sha: '4f6212eb8cf35d0f1e1484a1aaad92c472965866' }, log: '✖ every runtime-enabled App implements and tests refresh-safe URL navigation (7.50425ms)\n' })
  assert.equal(result.status, 'inconclusive')
  assert.equal(result.inspection.observedFailures.length, 1)
  assert.deepEqual(result.observedOutsideFailures, [])
})


test('unmapped log failure cannot disappear behind selected assertion failure', () => {
  const input = fixture(); input.selection.ids = input.inventory.shards[0].tests
  input.log += 'not ok 9 - independent release failure\n'; input.logBinding.digest = logDigest(input.log)
  assert.ok(compareCiEvidence(input).gaps.includes('unmapped-log-failure'))
})

test('file hook error alongside a selected failed assertion stays inconclusive', () => {
  const input = fixture(); input.selection.ids = input.inventory.shards[0].tests
  input.artifacts[0].report.testResults[0].message = 'afterAll failed'
  input.artifacts[0].digest = evidenceDigest(input.artifacts[0].report)
  assert.equal(compareCiEvidence(input).status, 'inconclusive')
})

test('attempt 1 log cannot be relabeled as attempt 2 by changing result fields', () => {
  const input = fixture(); input.run.runAttempt = 2; input.artifacts[0].runAttempt = 2
  assert.ok(compareCiEvidence(input).gaps.includes('log-acquisition-binding-missing-or-mismatched'))
})

test('every run job needs its own complete shards and failed jobs need attributable failures', () => {
  for (const conclusion of ['success', 'failure']) {
    const input = fixture()
    input.run.jobs.push({ databaseId: 1002, status: 'completed', conclusion })
    input.logBinding.metadataDigest = evidenceDigest(input.run)
    assert.ok(compareCiEvidence(input).gaps.includes('job-shards-missing'))
  }
})


test('suite counters and assertion types must agree without equating nested suites to files', () => {
  const nested = fixture()
  nested.artifacts[0].report.numTotalTestSuites = 2
  nested.artifacts[0].report.numFailedTestSuites = 2
  nested.artifacts[0].digest = evidenceDigest(nested.artifacts[0].report)
  assert.equal(compareCiEvidence(nested).status, 'missed-failure')
  for (const mutate of [
    report => { delete report.numFailedTestSuites },
    report => { report.numPendingTestSuites = 1 },
    report => { report.numFailedTestSuites = 0; report.numPassedTestSuites = 1 },
    report => { report.testResults[0].assertionResults[0].fullName = 123 },
  ]) {
    const input = fixture(); mutate(input.artifacts[0].report)
    input.artifacts[0].digest = evidenceDigest(input.artifacts[0].report)
    assert.equal(compareCiEvidence(input).status, 'inconclusive')
  }
})


test('multiple jobs remain inconclusive even when every shard is present but only one log is bound', () => {
  const input = fixture(); input.selection.ids = input.inventory.shards[0].tests
  input.run.jobs.push({ databaseId: 1002, status: 'completed', conclusion: 'failure' })
  const shard = structuredClone(input.inventory.shards[0]); shard.id = 'second'; shard.jobId = 1002
  shard.tests = shard.tests.map(id => { const parts = JSON.parse(id); parts[0] = 'second'; return JSON.stringify(parts) })
  input.inventory.shards.push(shard); input.selection.ids.push(...shard.tests)
  const artifact = structuredClone(input.artifacts[0]); artifact.jobId = 1002; artifact.shardId = 'second'
  input.artifacts.push(artifact)
  input.selection.inventoryDigest = evidenceDigest(input.inventory)
  input.artifacts.forEach(item => { item.inventoryDigest = evidenceDigest(input.inventory) })
  input.logBinding.metadataDigest = evidenceDigest(input.run)
  assert.ok(compareCiEvidence(input).gaps.includes('multi-job-log-coverage-unsupported'))
})


test('global unhandled failures stay inconclusive alongside known selected failures', () => {
  const input = fixture(); input.selection.ids = input.inventory.shards[0].tests
  input.log += 'Vitest caught 1 unhandled error during the test run.\n'
  input.logBinding.digest = logDigest(input.log)
  assert.ok(compareCiEvidence(input).gaps.includes('unmapped-log-failure'))
})
