#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve, relative, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Replay, freshOutput, loadPlaywright, provenance, repoRoot, sha256 } from './runtime.mjs'

const help = `Trada Design System browser acceptance (existing dependencies only)
Usage: node --import tsx trada/design-system/test/browser/acceptance/run.mjs [options]
  --suite compatibility|pilots|identity|all  Default: all
  --output <fresh-directory>               Default: a new OS temporary directory
  --playwright-module <path-or-specifier>  Default: TRADA_PLAYWRIGHT_MODULE or playwright
  --baseline <json>                       Required for compatibility/all suites
  --apps <comma-separated-manifest-keys>   Only with compatibility or identity; rejected for pilots/all
  --screenshots                           Opt-in local PNGs; default: no media/video
  --help
Playwright must already exist; a package specifier can resolve through NODE_PATH.
Every run uses new loopback ports, a fresh output receipt, empty envDir and synthetic API routes.
SQLite is retained in output/data; it is never source-controlled or removed by this runner.
No real login/OAuth/RBAC is claimed.\n`

export async function main(argv = process.argv.slice(2)) {
  const options = { suite: 'all', baseline: null, screenshots: false }
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index]
    if (key === '--help') { console.log(help); return }
    if (key === '--screenshots') { options.screenshots = true; continue }
    const fields = { '--suite': 'suite', '--output': 'output', '--playwright-module': 'playwrightModule', '--baseline': 'baseline', '--apps': 'apps' }
    if (!fields[key] || !argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error(`Unknown or incomplete option: ${key}\n${help}`)
    options[fields[key]] = argv[++index]
  }
  assert.ok(['compatibility', 'pilots', 'identity', 'all'].includes(options.suite), 'Unknown suite')
  assert.ok(!options.apps || ['compatibility', 'identity'].includes(options.suite), '--apps is supported only for compatibility or identity; pilots and all always run their complete matrix')
  assert.ok(!process.env.NODE_ENV || ['test', 'development'].includes(process.env.NODE_ENV), 'Refusing a production/staging environment')
  process.env.NODE_ENV = 'test'; process.env.VITE_DESIGN_MODE = 'false'
  // Release/proxy environment must never redirect this local acceptance to other services.
  for (const key of Object.keys(process.env)) if (key.endsWith('_DEV_SERVER_URL') || key === 'TRADA_RELEASE_COMMIT' || key === 'VITE_FOLIO_WEB_ORIGIN') delete process.env[key]
  const runtime = await loadPlaywright(options.playwrightModule), output = await freshOutput(options.output), run = new Replay(output, options)
  console.log(`Fresh replay output: ${output}`)
  const baselineApplicable = options.suite === 'compatibility' || options.suite === 'all'
  assert.ok(!baselineApplicable || options.baseline, '--baseline <json> is required for compatibility and all suites')
  const baselineAbsolute = baselineApplicable ? resolve(options.baseline) : null
  const baselineRelative = baselineApplicable ? relative(repoRoot, baselineAbsolute) : null
  const baselineLabel = !baselineApplicable ? null : baselineRelative.startsWith('../') || isAbsolute(baselineRelative) ? '<external-baseline>' : baselineRelative
  const safeArgv = [...argv]
  for (let index = 0; index < safeArgv.length; index++) {
    if (safeArgv[index] === '--output') safeArgv[++index] = '<fresh-output-directory>'
    else if (safeArgv[index] === '--playwright-module') safeArgv[++index] = '<existing-playwright-module>'
    else if (safeArgv[index] === '--baseline') safeArgv[++index] = baselineLabel
  }
  run.report.invocation = {
    suite: options.suite, apps: options.apps?.split(',') || null, screenshots: options.screenshots,
    safeArgv, outputPolicy: 'New directory only; old receipts are never overwritten',
    playwrightResolution: options.playwrightModule ? 'explicit-existing-module' : process.env.TRADA_PLAYWRIGHT_MODULE ? 'environment-existing-module' : 'node-resolution',
    baseline: { path: baselineLabel, applicable: baselineApplicable, sha256: null },
    effectiveEnvironment: { nodeEnv: 'test', viteMode: 'development', viteDesignMode: false, envDir: 'fresh-empty-directory', apiProxies: 'disabled' },
    commandTemplate: `node --import tsx trada/design-system/test/browser/acceptance/run.mjs --suite ${options.suite} --output "$RUN_OUTPUT" --playwright-module "$PLAYWRIGHT_MODULE"${options.apps ? ` --apps ${options.apps}` : ''}${baselineApplicable ? ' --baseline "$BASELINE_JSON"' : ''}${options.screenshots ? ' --screenshots' : ''}`,
  }

  let interrupted = false, signalReceived
  const interrupt = signal => { interrupted = true; signalReceived = signal; if (run.browser) void run.browser.close().catch(() => {}) }
  const onInt = () => interrupt('SIGINT'), onTerm = () => interrupt('SIGTERM')
  process.once('SIGINT', onInt); process.once('SIGTERM', onTerm)
  try {
    if (baselineApplicable) run.report.invocation.baseline.sha256 = sha256(await readFile(baselineAbsolute))
    run.report.provenanceBefore = await provenance()
    run.report.environment.playwright = { version: runtime.packageVersion, moduleSha256: runtime.moduleSha256 }
    run.browser = await runtime.chromium.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false })
    run.report.environment.browserVersion = run.browser.version()
    for (const suite of options.suite === 'all' ? ['compatibility', 'pilots', 'identity'] : [options.suite]) {
      if (interrupted) throw new Error(`Interrupted by ${signalReceived}`)
      const module = await import(`./${suite === 'identity' ? 'identity.ts' : `${suite}.mjs`}`)
      await module.replay(run)
    }
  } catch (error) { run.report.failure = run.cleanError(error) }
  finally {
    try {
      if (baselineApplicable && run.report.invocation.baseline.sha256 !== sha256(await readFile(baselineAbsolute))) run.report.failure ||= 'Compatibility baseline changed during replay.'
      run.report.provenanceAfter = await provenance()
      run.report.runnableInputsUnchanged = run.report.provenanceBefore?.runnableInputSha256 === run.report.provenanceAfter.runnableInputSha256
      if (!run.report.runnableInputsUnchanged) run.report.failure ||= 'Runnable inputs changed during replay; results cannot prove one source snapshot.'
    } catch (error) { run.report.failure ||= run.cleanError(error) }
    await run.close()
    if (run.report.failure || interrupted) { run.report.passed = false; await run.save() }
    process.removeListener('SIGINT', onInt); process.removeListener('SIGTERM', onTerm)
  }
  console.log(JSON.stringify({ output, passed: run.report.passed, cases: run.report.cases.length, failed: run.report.cases.filter(item => !item.passed).length, browserClosed: run.report.browserClosed, cleanupErrors: run.report.cleanupErrors.length }))
  if (!run.report.passed) process.exitCode = 1
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch(error => { console.error(error.message); process.exitCode = 1 })
