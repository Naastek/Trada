#!/usr/bin/env node
// Read-only archived evidence adapter. Never authorizes a gate or starts a test.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const shaPattern = /^[a-f0-9]{40}$/
const environmentKeys = ['node', 'npm', 'image', 'imageVersion', 'arch']
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
export const evidenceDigest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
const same = (left, right) => evidenceDigest(left ?? null) === evidenceDigest(right ?? null)
const environmentValid = value => value && environmentKeys.every(key => typeof value[key] === 'string' && value[key].length > 0)
export const logDigest = log => createHash('sha256').update(log).digest('hex')
export const testId = (shard, file, fullName) => JSON.stringify([shard, file, fullName])

function logLines(log) {
  return log.replace(/\u001b\[[0-9;]*m|\^\[\[[0-9;]*m/g, '').replace(/^\uFEFF/, '').split(/\r?\n/).map((raw, index) => {
    const timestamp = raw.match(/(?:^|\t)(\d{4}-\d\d-\d\dT\S+Z) (.*)$/)
    return { line: index + 1, text: timestamp ? timestamp[2] : raw, at: timestamp?.[1] ?? null }
  })
}

export function inspectGithubEvidence({ run, log, target, logBinding }) {
  const lines = logLines(log)
  const unique = pattern => [...new Set(lines.flatMap(({ text }) => { const match = text.match(pattern); return match ? [match[1]] : [] }))]
  const checkoutShas = lines.flatMap((line, index) => /\[command\].*git log -1 --format=%H$/.test(line.text) && shaPattern.test(lines[index + 1]?.text ?? '') ? [lines[index + 1].text] : [])
  const environment = {}
  for (const [key, pattern] of Object.entries({ node: /^node: (v\S+)$/, npm: /^npm: (\S+)$/, image: /^Image: (\S+)$/, arch: /Acquiring \S+ - (\S+) from / })) {
    const values = unique(pattern); environment[key] = values.length === 1 ? values[0] : null
  }
  const imageVersions = lines.flatMap((line, index) => /^Image: /.test(line.text) ? [lines[index + 1]?.text.match(/^Version: (\S+)$/)?.[1]].filter(Boolean) : [])
  environment.imageVersion = new Set(imageVersions).size === 1 ? imageVersions[0] : null
  const gaps = []
  if (!shaPattern.test(target?.sha ?? '') || !shaPattern.test(run?.headSha ?? '') || run.headSha !== target.sha) gaps.push('sha-mismatch-or-missing')
  if (checkoutShas.length !== 1 || checkoutShas[0] !== run.headSha) gaps.push('checkout-sha-unbound')
  if (!environmentValid(target?.environment) || !environmentValid(environment) || !same(environment, target.environment)) gaps.push('environment-mismatch-or-missing')
  if (!Number.isInteger(run?.runAttempt) || run.runAttempt < 1) gaps.push('run-attempt-missing')
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+$/.test(run?.url ?? '')) gaps.push('run-url-missing')
  if (run?.status !== 'completed' || !['success', 'failure'].includes(run?.conclusion)) gaps.push('run-incomplete-or-cancelled')
  const jobs = Array.isArray(run?.jobs) ? run.jobs : []
  if (jobs.length !== 1) gaps.push('multi-job-log-coverage-unsupported')
  const jobIds = jobs.map(job => job.databaseId)
  if (jobIds.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(jobIds).size !== jobIds.length) gaps.push('job-identity-missing-or-duplicate')
  if (logBinding?.schema !== 'trada-ci-log-source/v1' || logBinding.runUrl !== run?.url || logBinding.runAttempt !== run?.runAttempt
    || !jobIds.includes(logBinding.jobId) || logBinding.digest !== logDigest(log) || logBinding.metadataDigest !== evidenceDigest(run)) gaps.push('log-acquisition-binding-missing-or-mismatched')
  if (!jobs.length || jobs.some(job => job.status !== 'completed' || !['success', 'failure'].includes(job.conclusion))) gaps.push('job-incomplete-or-cancelled')
  if (!lines.some(line => line.text === '> npm run verify:full')) gaps.push('full-command-not-observed')
  if (lines.some(line => /##\[error\].*(?:cancel|timed out)/i.test(line.text))) gaps.push('log-cancelled')
  const observedFailures = lines.filter(line => /^(?:not ok \d+ - |\s*FAIL\s+|\s*✖\s+.+\([\d.]+m?s\)|.*Vitest caught \d+ unhandled|\s*Unhandled (?:Error|Rejection|Exception))/.test(line.text)).map(line => ({ line: line.line, label: line.text.trim(), identity: 'unbound-log-observation' }))
  return { schema: 'trada-ci-log-inspection/v1', eligibleForGate: false, runUrl: run?.url ?? null, headSha: run?.headSha ?? null, checkoutShas, environment,
    sourceDigests: { metadata: evidenceDigest(run), log: logDigest(log) },
    bindingGaps: gaps, observedFailures, perTestInventoryAvailableFromLog: false }
}

function decodeVitest(artifact, shard) {
  const report = artifact.report
  if (!report || !Array.isArray(report.testResults) || !Number.isInteger(report.numTotalTests) || report.numTotalTests < 1) throw new Error('vitest-report-missing')
  const suiteCounts = ['numTotalTestSuites', 'numPassedTestSuites', 'numFailedTestSuites', 'numPendingTestSuites']
  if (suiteCounts.some(key => !Number.isInteger(report[key]) || report[key] < 0)
    || report.numTotalTestSuites < report.testResults.length
    || report.numTotalTestSuites !== report.numPassedTestSuites + report.numFailedTestSuites + report.numPendingTestSuites
    || report.numPendingTestSuites > 0) throw new Error('vitest-suite-count-or-completion-mismatch')
  const results = []
  const root = shard.root?.replace(/\/$/, '')
  if (!root?.startsWith('/') || !shard.id) throw new Error('shard-root-missing')
  for (const suite of report.testResults) {
    if (typeof suite.name !== 'string' || !suite.name.startsWith(root + '/') || !Array.isArray(suite.assertionResults) || !['passed', 'failed'].includes(suite.status)) throw new Error('vitest-suite-invalid')
    if (typeof suite.message !== 'string' || suite.message.trim()) throw new Error('unmapped-suite-or-hook-failure')
    const file = suite.name.slice(root.length + 1)
    if (file.split('/').some(segment => segment === '..' || segment === '.')) throw new Error('vitest-path-invalid')
    for (const assertion of suite.assertionResults) {
      if (typeof assertion.fullName !== 'string' || !assertion.fullName.trim() || !['passed', 'failed', 'pending', 'skipped', 'todo'].includes(assertion.status)) throw new Error('vitest-assertion-invalid')
      results.push({ id: testId(shard.id, file, assertion.fullName), status: assertion.status })
    }
    if ((suite.status === 'failed') !== suite.assertionResults.some(assertion => assertion.status === 'failed')) throw new Error('unmapped-suite-or-hook-failure')
  }
  const count = status => results.filter(result => result.status === status).length
  if (report.numTotalTests !== results.length || report.numPassedTests !== count('passed') || report.numFailedTests !== count('failed')
    || report.numPendingTests !== count('pending') + count('skipped') || report.numTodoTests !== count('todo')) throw new Error('vitest-count-mismatch')
  if (report.success !== (count('failed') === 0 && report.numFailedTestSuites === 0) || (count('failed') > 0 && report.numFailedTestSuites === 0)) throw new Error('vitest-success-mismatch')
  return results
}

export function compareCiEvidence({ run, log, target, inventory, selection, artifacts, logBinding }) {
  const inspection = inspectGithubEvidence({ run, log, target, logBinding })
  const gaps = [...inspection.bindingGaps]
  if (inspection.observedFailures.length) gaps.push('unmapped-log-failure')
  const digest = inventory ? evidenceDigest(inventory) : null
  if (inventory?.schema !== 'trada-test-inventory/v1' || inventory.sha !== target?.sha || !same(inventory.environment, target?.environment)
    || !Array.isArray(inventory.shards) || !inventory.shards.length) gaps.push('independent-inventory-missing-or-mismatched')
  if (selection?.schema !== 'trada-test-selection/v1' || selection.sha !== target?.sha || !same(selection.environment, target?.environment)
    || selection.inventoryDigest !== digest || !Array.isArray(selection.ids)) gaps.push('selection-missing-or-mismatched')
  if (!Array.isArray(artifacts) || !artifacts.length) gaps.push('per-test-artifacts-missing')
  const expected = [], results = []
  const seenShards = new Set()
  for (const shard of inventory?.shards ?? []) {
    if (!shard.id || seenShards.has(shard.id) || !Array.isArray(shard.tests) || !shard.tests.length || shard.runner !== 'vitest-json') { gaps.push('inventory-shard-invalid-or-unsupported'); continue }
    seenShards.add(shard.id)
    if (!(run?.jobs ?? []).some(job => job.databaseId === shard.jobId)) gaps.push('inventory-job-unbound')
    if (shard.tests.some(id => typeof id !== 'string' || !id)) gaps.push('test-id-invalid')
    expected.push(...shard.tests)
    const matches = (artifacts ?? []).filter(artifact => artifact.shardId === shard.id)
    if (matches.length !== 1) { gaps.push(`shard-missing-or-duplicate:${shard.id}`); continue }
    const artifact = matches[0]
    if (artifact.jobId !== shard.jobId || artifact.sha !== target.sha || artifact.runUrl !== run.url || artifact.runAttempt !== run.runAttempt || !same(artifact.environment, target.environment)
      || artifact.inventoryDigest !== digest || !artifact.report || artifact.digest !== evidenceDigest(artifact.report)) { gaps.push(`artifact-binding-mismatch:${shard.id}`); continue }
    try {
      const decoded = decodeVitest(artifact, shard)
      if (!same([...shard.tests].sort(), decoded.map(result => result.id).sort())) gaps.push(`shard-test-inventory-mismatch:${shard.id}`)
      results.push(...decoded.map(result => ({ ...result, jobId: shard.jobId })))
    } catch (error) { gaps.push(`${error.message}:${shard.id}`) }
  }
  for (const job of run?.jobs ?? []) {
    if (!(inventory?.shards ?? []).some(shard => shard.jobId === job.databaseId)) gaps.push('job-shards-missing')
    const failed = results.some(result => result.jobId === job.databaseId && result.status === 'failed')
    if ((job.conclusion === 'failure') !== failed) gaps.push('job-result-contradiction-or-unmapped-failure')
  }
  if ((artifacts ?? []).some(artifact => !seenShards.has(artifact.shardId))) gaps.push('unknown-artifact-shard')
  const ids = results.map(result => result.id), selected = selection?.ids ?? []
  if (!expected.length || new Set(expected).size !== expected.length || new Set(ids).size !== ids.length || new Set(selected).size !== selected.length) gaps.push('empty-or-duplicate-test-inventory')
  if (selected.some(id => !expected.includes(id))) gaps.push('selected-test-unknown')
  if (!same([...expected].sort(), [...ids].sort())) gaps.push('incomplete-test-results')
  if (results.some(result => !['passed', 'failed'].includes(result.status))) gaps.push('tests-skipped-pending-or-todo')
  if (run?.conclusion === 'failure' && !results.some(result => result.status === 'failed')) gaps.push('unmapped-run-failure')
  if (run?.conclusion === 'success' && results.some(result => result.status === 'failed')) gaps.push('run-result-contradiction')
  const observedOutsideFailures = results.filter(result => result.status === 'failed' && !selected.includes(result.id)).map(result => result.id)
  return { schema: 'trada-shadow-comparison/v1', eligibleForGate: false, target, inspection,
    status: gaps.length ? 'inconclusive' : observedOutsideFailures.length ? 'missed-failure' : 'no-missed-failure-observed',
    gaps: [...new Set(gaps)], observedOutsideFailures, expectedTests: expected.length, parsedTests: results.length,
    limitation: 'Local archive integrity only; trusted CI acquisition and independent inventory are prerequisites, not established by matching hashes. No gate integration.' }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = {}
    for (let index = 2; index < process.argv.length; index += 2) {
      const key = process.argv[index], value = process.argv[index + 1]
      if (!['--run', '--log', '--target', '--inventory', '--selection', '--artifacts', '--log-binding'].includes(key) || !value || value.startsWith('-') || options[key]) throw new Error('Expected unique input file options: --run --log --target [--inventory --selection --artifacts]')
      options[key] = value
    }
    const json = key => options[key] ? JSON.parse(readFileSync(options[key], 'utf8')) : undefined
    if (!options['--run'] || !options['--log'] || !options['--target']) throw new Error('--run, --log and --target are required')
    const result = compareCiEvidence({ run: json('--run'), log: readFileSync(options['--log'], 'utf8'), target: json('--target'), logBinding: json('--log-binding'), inventory: json('--inventory'), selection: json('--selection'), artifacts: json('--artifacts') })
    console.log(JSON.stringify(result, null, 2))
    process.exitCode = result.status === 'inconclusive' ? 2 : result.status === 'missed-failure' ? 1 : 0
  } catch (error) { console.error(error.message); process.exitCode = 2 }
}
