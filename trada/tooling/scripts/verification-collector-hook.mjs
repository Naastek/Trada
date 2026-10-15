// Both a Node test reporter and the temporary PATH launcher. Never installed globally.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

export default async function* nodeEvents(source) {
  yield JSON.stringify({ event: 'reporter-start', schema: 'trada-node-test-events/v1' }) + '\n'
  for await (const { type, data } of source) {
    if (!['test:enqueue', 'test:pass', 'test:fail', 'test:summary'].includes(type)) continue
    const { name, file, line, column, nesting, testNumber, skip, todo, duration_ms } = data
    yield JSON.stringify({ event: type, name, file, line, column, nesting, testNumber, skip, todo, durationMs: data.details?.duration_ms ?? duration_ms,
      failureType: data.details?.error?.failureType, summary: type === 'test:summary' ? data : undefined }) + '\n'
  }
  yield JSON.stringify({ event: 'reporter-end' }) + '\n'
}

export function captureInvocation(args, { root, output, node = process.execPath, env = process.env, spawnCommand = spawnSync, cwd = process.cwd() }) {
  const inside = cwd === root || cwd.startsWith(root + path.sep)
  const nodeTest = args.includes('--test')
  const vitestIndex = args.findIndex(arg => /(?:^|\/)vitest(?:\.mjs|\.js)?$/.test(arg))
  const vitest = vitestIndex >= 0 && args[vitestIndex + 1] === 'run'
  const nested = env.NODE_TEST_CONTEXT || env.VITEST || env.TRADA_CAPTURE_CHILD
  if (!inside || nested || (!nodeTest && !vitest)) return spawnCommand(node, args, { cwd, stdio: 'inherit', env })
  const directory = mkdtempSync(path.join(output, 'invocation-'))
  const invocation = { schema: 'trada-test-invocation/v1', cwd, originalArgs: args, runner: nodeTest ? 'node' : 'vitest',
    sourceId: env.TRADA_CAPTURE_SOURCE_ID, stage: env.TRADA_CAPTURE_STAGE, status: 'started', commandChangedOnlyForReporting: true }
  const save = () => writeFileSync(path.join(directory, 'invocation.json'), JSON.stringify(invocation, null, 2) + '\n')
  save()
  const childEnv = { ...env, TRADA_CAPTURE_CHILD: '1' }
  let runArgs = [...args]
  if (nodeTest) {
    invocation.inventory = { origin: 'execution-observed', independent: false, complete: false }
    if (args.some(arg => arg.startsWith('--test-reporter'))) {
      // Existing custom destination semantics are not rewritten.
      invocation.captureGap = 'explicit-node-reporter-not-instrumented'
    } else {
      runArgs.unshift('--test-reporter=tap', `--test-reporter=${fileURLToPath(import.meta.url)}`, '--test-reporter-destination=stdout', `--test-reporter-destination=${path.join(directory, 'node-events.jsonl')}`)
    }
  } else {
    invocation.inventory = { origin: 'execution-observed', independent: false, complete: false }
    // Do not import tests for discovery before the authoritative run.
    if (!args.some(arg => /^--reporter(?:s)?(?:=|$)|^--outputFile/.test(arg))) runArgs.push('--reporter=default', '--reporter=json', `--outputFile.json=${path.join(directory, 'vitest-results.json')}`)
    else invocation.captureGap = 'explicit-vitest-reporter-not-instrumented'
  }
  save()
  const start = performance.now()
  const result = spawnCommand(node, runArgs, { cwd, stdio: 'inherit', env: childEnv })
  invocation.status = result.signal ? 'cancelled' : result.status === 0 ? 'passed' : 'failed'
  invocation.exitCode = result.status; invocation.signal = result.signal ?? null
  invocation.durationMs = performance.now() - start
  try {
    if (nodeTest) {
      const events = readFileSync(path.join(directory, 'node-events.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse)
      const observed = events.filter(event => event.event === 'test:enqueue').map(event => ({ file: event.file, name: event.name, line: event.line, column: event.column, nesting: event.nesting }))
      writeFileSync(path.join(directory, 'observed-inventory.json'), JSON.stringify({ independent: false, complete: false, tests: observed }, null, 2) + '\n')
      invocation.reportEnded = events.at(-1)?.event === 'reporter-end'
      invocation.observedResults = events.filter(event => ['test:pass', 'test:fail'].includes(event.event)).length
      invocation.skippedOrTodo = events.filter(event => event.skip || event.todo).length
    } else {
      const report = JSON.parse(readFileSync(path.join(directory, 'vitest-results.json'), 'utf8'))
      const observed = report.testResults.flatMap(suite => suite.assertionResults.map(assertion => ({ file: suite.name, name: assertion.fullName })))
      writeFileSync(path.join(directory, 'observed-inventory.json'), JSON.stringify({ independent: false, complete: false, tests: observed }, null, 2) + '\n')
      invocation.observedResults = report.numTotalTests
      invocation.skippedOrTodo = (report.numPendingTests ?? 0) + (report.numTodoTests ?? 0)
      // Raw results are retained; observed names are not independent discovery.
    }
  } catch { invocation.captureGap ??= 'test-report-missing-or-unparseable' }
  save()
  return result
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = captureInvocation(process.argv.slice(2), { root: process.env.TRADA_CAPTURE_ROOT, output: process.env.TRADA_CAPTURE_INVOCATIONS })
    process.exitCode = result.status ?? 1
    if (result.signal) { process.kill(process.pid, result.signal) }
  } catch (error) { console.error(`Test evidence collection failed: ${error.message}`); process.exitCode = 1 }
}
