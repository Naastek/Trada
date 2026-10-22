#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const digest = value => createHash('sha256').update(value).digest('hex')
const expanded = ['check:file-size', 'verify:architecture', 'test:web', 'test:api', 'test:ops:core', 'lint:packages', 'lint:web', 'lint:api', 'build:web:apps', 'build:api:apps']
const aggregates = {
  'verify:full': 'npm run test && npm run lint && npm run build:web:apps && npm run build:api:apps',
  test: 'npm run check:file-size && npm run verify:architecture && npm run test:web && npm run test:api && npm run test:ops:core',
  lint: 'npm run lint:packages && npm run lint:web && npm run lint:api',
}
function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`Git input unavailable: ${args[0]}`)
  return result.stdout
}
export function sourceIdentity(root) {
  const head = git(root, ['rev-parse', 'HEAD']).trim()
  const files = [...new Set(git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean))].sort()
  const entries = files.map(file => {
    let location = root
    for (const part of file.split('/')) {
      location = path.join(location, part)
      try { if (lstatSync(location).isSymbolicLink()) throw new Error('Changed/source symlink is not supported by content capture') }
      catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error }
    }
    if (!existsSync(location)) return { path: file, status: 'deleted' }
    const stat = lstatSync(location)
    if (!stat.isFile()) throw new Error('Source tree contains a non-file input')
    const bytes = readFileSync(location)
    return { path: file, executable: Boolean(stat.mode & 0o111), size: bytes.length, sha256: digest(bytes) }
  })
  const dirty = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).length > 0
  return { schema: 'trada-source-content/v1', baseHead: head, committedSha: dirty ? null : head, dirty, sourceId: digest(JSON.stringify(entries)), entries,
    limitations: ['Ignored dependencies/build outputs and external services are not part of this source digest', 'Before/after hashes detect changes, not concurrent changes later reverted'] }
}
export function fullStages(scripts) {
  const equivalent = Object.entries(aggregates).every(([name, command]) => scripts[name] === command && !scripts[`pre${name}`] && !scripts[`post${name}`])
  return { mode: equivalent ? 'expanded-equivalent-full' : 'opaque-original-full', commands: (equivalent ? expanded : ['verify:full']).map(name => ({ name, command: 'npm', args: ['run', name] })) }
}
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'"

export async function collectVerification({ root = repository, output, execute = false }) {
  root = realpathSync(root)
  output = path.join(realpathSync(path.dirname(path.resolve(output))), path.basename(output))
  if (output === root || output.startsWith(root + path.sep)) throw new Error('Collection output must be outside the source tree')
  mkdirSync(output, { mode: 0o700 }) // Exclusive directory, never resume or overwrite silently.
  const save = (name, value) => writeFileSync(path.join(output, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  const started = performance.now()
  let child, stopped = false
  const onSignal = signal => { stopped = true; if (child?.pid) { try { process.kill(-child.pid, signal) } catch {} } }
  const interrupt = () => onSignal('SIGINT'), terminate = () => onSignal('SIGTERM')
  const report = { schema: 'trada-local-verification-collection/v1', eligibleForGate: false, status: 'preparing', startedAt: new Date().toISOString(), output, stages: [] }
  save('collection.json', report)
  try {
    report.sourceBefore = sourceIdentity(root); save('source-before.json', report.sourceBefore)
    const npmVersion = spawnSync('npm', ['--version'], { cwd: root, encoding: 'utf8' })
    if (npmVersion.status !== 0) throw new Error('npm version could not be read')
    report.environment = { kind: 'local', node: process.version, nodeExecutable: process.execPath, npm: npmVersion.stdout.trim(), platform: process.platform, arch: process.arch, osRelease: os.release(), hostname: os.hostname() }
    const scripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts
    const plan = fullStages(scripts)
    report.plan = plan; report.stages = plan.commands.map(stage => ({ ...stage, status: 'not-run' }))
    if (!execute) { report.status = 'planned'; save('collection.json', report); return report }
    const bin = path.join(output, 'bin'), invocations = path.join(output, 'invocations')
    mkdirSync(bin); mkdirSync(invocations)
    const launcher = fileURLToPath(new URL('./verification-collector-hook.mjs', import.meta.url))
    const realNode = shellQuote(process.execPath)
    // Non-test commands must retain their PID/signal semantics. A JS launcher
    // spawning another Node breaks callers that signal a tar/node child by PID.
    writeFileSync(path.join(bin, 'node'), `#!/bin/sh
if [ -n "\${TRADA_CAPTURE_CHILD:-}" ] || [ -n "\${NODE_TEST_CONTEXT:-}" ] || [ -n "\${VITEST:-}" ]; then
  exec ${realNode} "$@"
fi
case "$PWD" in "$TRADA_CAPTURE_ROOT"|"$TRADA_CAPTURE_ROOT"/*) ;; *) exec ${realNode} "$@" ;; esac
vitest_next=0
for arg in "$@"; do
  if [ "$arg" = "--test" ] || { [ "$vitest_next" = 1 ] && [ "$arg" = "run" ]; }; then
    exec ${realNode} ${shellQuote(launcher)} "$@"
  fi
  vitest_next=0
  case "$arg" in */vitest|*/vitest.mjs|*/vitest.js) vitest_next=1 ;; esac
done
exec ${realNode} "$@"
`, { mode: 0o700 })
    const timing = path.join(output, 'npm-timings.jsonl'); writeFileSync(timing, '', { mode: 0o600 })
    // A new verification session must not inherit a parent test worker marker:
    // Node can otherwise treat --test as a worker and silently omit execution.
    const cleanEnv = { ...process.env }
    for (const key of ['NODE_TEST_CONTEXT', 'VITEST', 'VITEST_WORKER_ID', 'VITEST_POOL_ID', 'TRADA_CAPTURE_CHILD']) delete cleanEnv[key]
    const env = { ...cleanEnv, PATH: `${bin}:${process.env.PATH}`, TRADA_CAPTURE_ROOT: root, TRADA_CAPTURE_INVOCATIONS: invocations, TRADA_CAPTURE_SOURCE_ID: report.sourceBefore.sourceId,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${JSON.stringify(new URL('./verification-timing-hook.mjs', import.meta.url).href)}`.trim(), TRADA_VERIFICATION_TIMING_FILE: timing, TRADA_VERIFICATION_TIMING_ROOT: root }
    process.on('SIGINT', interrupt); process.on('SIGTERM', terminate)
    for (const [index, stage] of report.stages.entries()) {
      if (stopped) break
      stage.status = 'running'; stage.startedAt = new Date().toISOString(); stage.log = `${String(index + 1).padStart(2, '0')}-${stage.name.replaceAll(':', '-')}.log`
      report.status = 'running'; save('collection.json', report)
      console.log(`Starting ${stage.name}; log: ${path.join(output, stage.log)}`)
      const fd = openSync(path.join(output, stage.log), 'wx', 0o600), start = performance.now()
      let result
      try {
        result = await new Promise(resolve => {
          child = spawn(stage.command, stage.args, { cwd: root, env: { ...env, TRADA_CAPTURE_STAGE: stage.name }, stdio: ['ignore', fd, fd], detached: true })
          child.on('error', error => resolve({ code: null, signal: null, error: error.code }))
          child.on('exit', (code, signal) => resolve({ code, signal }))
        })
      } finally { closeSync(fd); child = null }
      Object.assign(stage, { status: stopped || result.signal ? 'cancelled' : result.code === 0 ? 'passed' : 'failed', exitCode: result.code, signal: result.signal, errorCode: result.error ?? null, durationMs: performance.now() - start, finishedAt: new Date().toISOString() })
      save('collection.json', report)
      console.log(`${stage.name}: ${stage.status}, ${(stage.durationMs / 1000).toFixed(1)}s`)
      if (stage.status !== 'passed') break
    }
    const invocationReports = readdirSync(invocations).map(name => JSON.parse(readFileSync(path.join(invocations, name, 'invocation.json'), 'utf8')))
    report.observations = { invocations: invocationReports.length, nodeInvocations: invocationReports.filter(item => item.runner === 'node').length, vitestInvocations: invocationReports.filter(item => item.runner === 'vitest').length,
      skippedOrTodo: invocationReports.reduce((sum, item) => sum + (item.skippedOrTodo ?? 0), 0), captureGaps: invocationReports.filter(item => item.captureGap || item.status === 'started'), independentNodeInventory: false,
      limitations: ['Node inventory is execution-observed, not independent', 'Direct process.execPath test launches and explicit custom reporters may bypass capture', 'No database/container/UX coverage inferred from exit status'] }
    const artifactPaths = readdirSync(invocations).flatMap(directory => readdirSync(path.join(invocations, directory)).map(file => path.join('invocations', directory, file)))
    artifactPaths.push('npm-timings.jsonl', ...report.stages.filter(stage => stage.log).map(stage => stage.log))
    save('artifacts.json', { sourceId: report.sourceBefore.sourceId, environment: report.environment, artifacts: artifactPaths.map(file => { const bytes = readFileSync(path.join(output, file)); return { path: file, size: bytes.length, sha256: digest(bytes) } }) })
    report.sourceAfter = sourceIdentity(root); save('source-after.json', report.sourceAfter)
    report.inputsStable = report.sourceBefore.sourceId === report.sourceAfter.sourceId && report.sourceBefore.baseHead === report.sourceAfter.baseHead
    report.status = report.inputsStable && report.stages.every(stage => stage.status === 'passed') ? 'full-commands-passed' : stopped ? 'cancelled' : 'failed'
    report.coverage = 'incomplete-for-shadow-selection-proof'
  } catch (error) { report.status = 'failed'; report.error = error.message }
  finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); report.totalDurationMs = performance.now() - started; report.finishedAt = new Date().toISOString(); save('collection.json', report) }
  return report
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    let output, execute = false
    for (let index = 2; index < process.argv.length; index++) {
      if (process.argv[index] === '--run') execute = true
      else if (process.argv[index] === '--out' && process.argv[index + 1] && !process.argv[index + 1].startsWith('-')) output = process.argv[++index]
      else throw new Error('Usage: verification-collect.mjs --out <new-directory> [--run]')
    }
    if (!output) throw new Error('--out is required; execution additionally requires --run')
    const report = await collectVerification({ output, execute })
    console.log(JSON.stringify({ status: report.status, output, sourceId: report.sourceBefore?.sourceId, committedSha: report.sourceBefore?.committedSha }, null, 2))
    process.exitCode = ['planned', 'full-commands-passed'].includes(report.status) ? 0 : 1
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
