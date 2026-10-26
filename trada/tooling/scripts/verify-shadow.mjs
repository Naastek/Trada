#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { classifyChangedFiles, createVerificationPlan, loadAppManifest, loadDependencyContext } from './verify-affected.mjs'
import { assessVerificationRisk } from './verification-risk.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const fullCommand = ['npm', ['run', 'verify:full']]
export const expectedStages = ['verify:full', 'check:file-size', 'verify:architecture:prepared', 'build:packages', 'test:packages:prepared', 'test:tooling', 'test:web:prepared', 'test:api:prepared', 'test:ops:compiled', 'lint:prepared', 'lint:packages', 'lint:web:prepared', 'lint:api:prepared', 'build:web:apps', 'build:api:apps']

function git(args, cwd = root) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`Git input could not be resolved: ${args[0]}`)
  return result.stdout
}

export function snapshotInputs(base, cwd = root) {
  // NUL-delimited paths retain whitespace/newlines. --no-renames includes BOTH
  // the removed and added paths; a deleted auth file cannot become ordinary UI.
  const changed = git(['diff', '--no-renames', '--name-only', '-z', '--diff-filter=ACDMRTUXB', base], cwd)
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'], cwd)
  const files = [...new Set(`${changed}${untracked}`.split('\0').filter(Boolean))].sort()
  const hash = createHash('sha256').update(git(['rev-parse', 'HEAD'], cwd)).update(base)
  for (const file of files) {
    const location = path.join(cwd, file)
    let ancestor = cwd
    for (const segment of file.split('/')) {
      ancestor = path.join(ancestor, segment)
      if (lstatExists(ancestor) && lstatSync(ancestor).isSymbolicLink()) throw new Error('Cannot fingerprint a changed path through a symlink')
    }
    hash.update(JSON.stringify(file))
    // Never follow untracked symlinks outside the repository for fingerprints.
    if (!existsSync(location) && !lstatExists(location)) { hash.update('deleted'); continue }
    const stat = lstatSync(location)
    hash.update(String(stat.mode))
    if (!stat.isFile()) throw new Error('Cannot fingerprint a changed non-file input')
    hash.update(readFileSync(location))
  }
  return { head: git(['rev-parse', 'HEAD'], cwd).trim(), files, fingerprint: hash.digest('hex') }
}
function lstatExists(file) { try { lstatSync(file); return true } catch { return false } }

export function summarizeTimings(events) {
  const valid = event => event && Number.isInteger(event.pid) && event.pid > 0
    && Number.isInteger(event.parentPid) && event.parentPid > 0
    && typeof event.stage === 'string' && /^[a-zA-Z0-9:_-]+$/.test(event.stage)
    && Number.isFinite(event.at) && ['start', 'end'].includes(event.event)
    && (event.event !== 'end' || (Number.isFinite(event.durationMs) && event.durationMs >= 0 && Number.isInteger(event.exitCode)))
  const usable = events.filter(valid)
  const starts = usable.filter(event => event.event === 'start')
  const ends = usable.filter(event => event.event === 'end')
  let validPairs = usable.length === events.length
  const stages = starts.map(start => {
    const matchingEnds = ends.filter(event => event.pid === start.pid && event.stage === start.stage && event.parentPid === start.parentPid)
    const unique = starts.filter(event => event.pid === start.pid).length === 1
    const end = unique && matchingEnds.length === 1 && matchingEnds[0].at >= start.at
      && events.indexOf(matchingEnds[0]) > events.indexOf(start) ? matchingEnds[0] : null
    if (!end) validPairs = false
    return { stage: start.stage, pid: start.pid, parentPid: start.parentPid, status: end ? end.exitCode === 0 ? 'passed' : 'failed' : 'incomplete', durationMs: end?.durationMs ?? null, exitCode: end?.exitCode ?? null }
  })
  if (ends.some(end => !starts.some(start => start.pid === end.pid && start.stage === end.stage && start.parentPid === end.parentPid))) validPairs = false
  for (const stage of expectedStages) if (!starts.some(start => start.stage === stage)) stages.push({ stage, status: 'not-run-or-unobserved', durationMs: null, exitCode: null })
  return { stages, inclusiveDurations: true, complete: validPairs && stages.every(stage => stage.status === 'passed') }
}

export function runFullGate({ cwd = root, spawnCommand = spawnSync, env = process.env } = {}) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'trada-verification-timing-'))
  const timingFile = path.join(scratch, 'events.jsonl')
  writeFileSync(timingFile, '', { mode: 0o600 })
  const started = performance.now()
  let result
  try {
    try {
      result = spawnCommand(...fullCommand, { cwd, stdio: 'inherit', env: {
        ...env,
        NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import ${JSON.stringify(new URL('./verification-timing-hook.mjs', import.meta.url).href)}`.trim(),
        TRADA_VERIFICATION_TIMING_FILE: timingFile,
        TRADA_VERIFICATION_TIMING_ROOT: cwd,
      } })
    } catch { result = { status: null, signal: null, error: { code: 'SPAWN_THROW' } } }
    let events = []
    let parseError = false
    try { events = readFileSync(timingFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) } catch { parseError = true }
    const timings = summarizeTimings(events)
    return { command: fullCommand, status: result.status === 0 && !result.error && !result.signal ? 'passed' : 'failed', exitCode: result.status, signal: result.signal ?? null, errorCode: result.error?.code ?? null, durationMs: performance.now() - started, timings: { ...timings, complete: timings.complete && !parseError } }
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}

export function main(argv = process.argv.slice(2)) {
  const started = performance.now()
  let base = 'HEAD', reportPath, dryRun = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--json' || arg === '--dry-run') dryRun = true
    else if (arg === '--base' || arg === '--report') {
      const value = argv[++index]
      if (!value || value.startsWith('-')) throw new Error(`${arg} requires a value`)
      if (arg === '--base') base = value
      else reportPath = path.resolve(value)
    } else throw new Error(`Unknown argument: ${arg}`)
  }
  if (!dryRun && !reportPath) throw new Error('Execution requires --report <new-file.json>; --json is a dry run')
  if (reportPath) {
    reportPath = path.join(realpathSync(path.dirname(reportPath)), path.basename(reportPath))
    const realRoot = realpathSync(root)
    if (reportPath === realRoot || reportPath.startsWith(realRoot + path.sep)) throw new Error('Report must be outside the repository to keep verification inputs stable')
  }
  // Reserve a new receipt before running anything; never overwrite source/evidence.
  if (reportPath) writeFileSync(reportPath, JSON.stringify({ status: 'started' }) + '\n', { flag: 'wx', mode: 0o600 })
  const save = report => { if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n') }
  try {
    base = git(['rev-parse', '--verify', `${base}^{commit}`]).trim()
    const input = snapshotInputs(base)
    const manifest = loadAppManifest()
    const risk = assessVerificationRisk(input.files, manifest)
    const classification = classifyChangedFiles(input.files, manifest, { dependencyContext: loadDependencyContext(base) })
    const report = {
      version: 1, mode: 'shadow', base, input, node: process.version,
      risk,
      exploratoryCandidate: { classification, commands: createVerificationPlan(classification, manifest, { base }), eligibleForGate: false },
      effectiveScope: 'full', commands: [['git', ['diff', '--check', base]], fullCommand],
      comparison: { status: 'not-run', reason: 'No enumerated per-test full/selected result adapter yet; command selection is not coverage proof' },
      planningDurationMs: performance.now() - started,
      fullGate: { status: 'not-run' },
    }
    if (!dryRun) {
      const checkStarted = performance.now()
      const check = spawnSync('git', ['diff', '--check', base], { cwd: root, stdio: 'inherit' })
      report.whitespace = { exitCode: check.status, durationMs: performance.now() - checkStarted }
      if (check.status === 0) report.fullGate = runFullGate()
      const after = snapshotInputs(base)
      report.inputsStable = after.fingerprint === input.fingerprint
      report.status = check.status === 0 && report.fullGate.status === 'passed' && report.inputsStable ? 'full-gate-passed' : 'failed'
      if (report.status === 'failed') process.exitCode = check.status || report.fullGate.exitCode || 1
    } else report.status = 'planned'
    report.totalDurationMs = performance.now() - started
    save(report)
    console.log(JSON.stringify(report, null, 2))
    return report
  } catch (error) {
    save({ status: 'failed', reason: error.message, totalDurationMs: performance.now() - started })
    throw error
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error.message); process.exitCode = 1 }
}
