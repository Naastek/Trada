#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFile, realpath, stat } from 'node:fs/promises'
import { resolve, dirname, relative, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Replay, freshOutput, loadPlaywright, provenance, repoRoot, sha256 } from './runtime.mjs'

const help = `Trada Design System browser acceptance (existing dependencies only)
Usage: node --import tsx trada/design-system/test/browser/acceptance/run.mjs [options]
  --suite compatibility|pilots|identity|all  Default: all
  --output <fresh-directory>               Default: a new OS temporary directory
  --playwright-module <path-or-specifier>  Default: TRADA_PLAYWRIGHT_MODULE or playwright
  --baseline <json>                       Default: docs/ui/design-system-evidence/before-measurements.json
  --apps <comma-separated-manifest-keys>   Only with compatibility or identity; rejected for pilots/all
  --screenshots                           Opt-in local PNGs; default: no media/video
  --verify-evidence [manifest.json]        Hash/count check only; no browser/server
  --help
Playwright must already exist; a package specifier can resolve through NODE_PATH.
Every run uses new loopback ports, a fresh output receipt, empty envDir and synthetic API routes.
SQLite is retained in output/data; it is never source-controlled or removed by this runner.
Historic imports and new replay results remain separate. No real login/OAuth/RBAC is claimed.\n`

export async function verifyEvidence(filename) {
  const manifestFile = resolve(filename), directory = dirname(manifestFile)
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
  assert.ok(Array.isArray(manifest.artifacts) && manifest.artifacts.length > 0, 'manifest.artifacts must be a nonempty array')
  const verified = []
  const names = new Set()
  const requiredFiles = ['before-measurements.json', 'after-measurements.json', 'pilot-results.json', 'identity-summary.json']
  const realDirectory = await realpath(directory)
  for (const item of manifest.artifacts) {
    assert.equal(typeof item.file, 'string'); assert.ok(!isAbsolute(item.file) && !names.has(item.file), 'Duplicate or absolute artifact path'); names.add(item.file)
    const file = resolve(directory, item.file), local = relative(directory, file)
    assert.ok(local !== '..' && !local.startsWith('../') && !isAbsolute(local), 'Artifact path escapes evidence directory')
    assert.ok(requiredFiles.includes(item.file), 'Only the four controlled JSON artifacts belong in this manifest')
    const realFile = await realpath(file), actualLocal = relative(realDirectory, realFile)
    assert.ok(actualLocal !== '..' && !actualLocal.startsWith('../') && !isAbsolute(actualLocal), 'Artifact symlink escapes evidence directory')
    assert.ok((await stat(file)).isFile()); const bytes = await readFile(file)
    assert.equal(bytes.length, item.controlled.bytes, `${item.file}: byte count`)
    assert.equal(sha256(bytes), item.controlled.sha256, `${item.file}: SHA-256`)
    verified.push(item.file)
  }
  assert.deepEqual([...names].sort(), requiredFiles.sort(), 'Manifest must hash every controlled JSON artifact')
  const before = JSON.parse(await readFile(resolve(directory, 'before-measurements.json'), 'utf8'))
  const after = JSON.parse(await readFile(resolve(directory, 'after-measurements.json'), 'utf8'))
  const pilots = JSON.parse(await readFile(resolve(directory, 'pilot-results.json'), 'utf8'))
  const identity = JSON.parse(await readFile(resolve(directory, 'identity-summary.json'), 'utf8'))
  assert.equal(before.length, 20); assert.equal(after.length, 20); assert.deepEqual(before, after)
  const historicalApps = [...new Set(before.map(item => item.app))]
  assert.equal(historicalApps.length, 10)
  const environments = [[1366, 'no-preference'], [1366, 'reduce'], [390, 'no-preference'], [390, 'reduce']]
  const compatibilityKeys = new Set(before.map(item => `${item.app}:${item.width}`))
  assert.equal(compatibilityKeys.size, 20)
  for (const app of historicalApps) for (const width of [1366, 390]) assert.ok(compatibilityKeys.has(`${app}:${width}`))
  for (const item of after) { assert.deepEqual(item.errors, []); assert.equal(item.overflow, false); assert.equal(Object.keys(item.measurements).length, 11) }
  assert.equal(pilots.length, 4)
  for (const [width, motion] of environments) {
    const rows = pilots.filter(item => item.width === width && item.reducedMotion === motion); assert.equal(rows.length, 1)
    const item = rows[0]
    for (const check of ['filter-empty-clear-focus', 'original-empty', 'slow-loading', 'status-sort', 'history-back-forward', 'URL-reload', 'row-detail-return', 'Richer-Folio-tab-return', 'error-retry', '403-no-list', 'no-write-entry', 'no-page-overflow']) {
      assert.ok(item.checks.includes(check), `Historical pilot lost required Folio/Richer assertion: ${check}`)
    }
    assert.deepEqual(item.errors, []); assert.deepEqual(item.unknown, []); assert.equal(item.folioOverflow, false)
    assert.deepEqual(item.folioScroll.before, item.folioScroll.after)
    if (motion === 'reduce') assert.equal(item.motion.animation, 'none')
  }
  assert.equal(identity.evidenceStatus, 'historical-import'); assert.equal(identity.currentReplay, false)
  assert.equal(identity.cases.length, 40); assert.equal(identity.originalBlockedCases.length, 4)
  assert.equal(identity.cases.filter(item => item.source === 'initial-run' && item.app !== 'seal').length, 36)
  assert.equal(identity.cases.filter(item => item.source === 'seal-completed-choice-supplement' && item.app === 'seal').length, 4)
  const identityApps = historicalApps.map(app => app === 'passauth' ? 'platform' : app)
  for (const app of identityApps) for (const width of [1366, 390]) for (const preview of [false, true]) {
    const rows = identity.cases.filter(item => item.app === app && item.width === width && item.isPreview === preview); assert.equal(rows.length, 1)
    const item = rows[0]; assert.equal(item.passed, true); assert.deepEqual(item.pageErrors, []); assert.deepEqual(item.externalRequests, [])
    const checks = preview ? ['actual-readonly-preview-hides-identity-actions-and-requests'] : ['actual-app-identity-entry-opens-single-settings-dialog', 'dialog-close', 'identity-401-closes-settings-and-raises-actual-app-session-gate']
    for (const check of checks) assert.ok(item.checks.includes(check), `Historical identity assertion missing: ${check}`)
    if (preview) assert.equal(item.apiCalls.filter(call => call.path.includes('feishu-identities') || call.path.endsWith('/identity-connections')).length, 0)
  }
  for (const width of [1366, 390]) for (const preview of [false, true]) {
    const rows = identity.originalBlockedCases.filter(item => item.app === 'seal' && item.width === width && item.isPreview === preview); assert.equal(rows.length, 1)
    const item = rows[0]; assert.equal(item.passed, false); assert.equal(item.source, 'initial-run')
    assert.equal(item.supersededForCoverageOnlyBy, 'seal-completed-choice-supplement'); assert.ok(item.failure?.reason)
  }
  return { verified, compatibilityCases: 20, pilotEnvironmentRecords: 4, pilotAppScenarios: 8, identityCases: 40, originalBlockedCases: 4 }
}

export async function main(argv = process.argv.slice(2)) {
  const options = { suite: 'all', baseline: resolve(repoRoot, 'docs/ui/design-system-evidence/before-measurements.json'), screenshots: false }
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index]
    if (key === '--help') { console.log(help); return }
    if (key === '--screenshots') { options.screenshots = true; continue }
    if (key === '--verify-evidence') { options.evidence = argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[++index] : resolve(repoRoot, 'docs/ui/design-system-evidence/evidence-manifest.json'); continue }
    const fields = { '--suite': 'suite', '--output': 'output', '--playwright-module': 'playwrightModule', '--baseline': 'baseline', '--apps': 'apps' }
    if (!fields[key] || !argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error(`Unknown or incomplete option: ${key}\n${help}`)
    options[fields[key]] = argv[++index]
  }
  if (options.evidence) { console.log(JSON.stringify(await verifyEvidence(options.evidence), null, 2)); return }
  assert.ok(['compatibility', 'pilots', 'identity', 'all'].includes(options.suite), 'Unknown suite')
  assert.ok(!options.apps || ['compatibility', 'identity'].includes(options.suite), '--apps is supported only for compatibility or identity; pilots and all always run their complete matrix')
  assert.ok(!process.env.NODE_ENV || ['test', 'development'].includes(process.env.NODE_ENV), 'Refusing a production/staging environment')
  process.env.NODE_ENV = 'test'; process.env.VITE_DESIGN_MODE = 'false'
  // Release/proxy environment must never redirect this local acceptance to other services.
  for (const key of Object.keys(process.env)) if (key.endsWith('_DEV_SERVER_URL') || key === 'TRADA_RELEASE_COMMIT' || key === 'VITE_FOLIO_WEB_ORIGIN') delete process.env[key]
  const runtime = await loadPlaywright(options.playwrightModule), output = await freshOutput(options.output), run = new Replay(output, options)
  console.log(`Fresh replay output: ${output}`)
  const baselineApplicable = options.suite === 'compatibility' || options.suite === 'all'
  const baselineAbsolute = resolve(options.baseline), baselineRelative = relative(repoRoot, baselineAbsolute)
  const baselineLabel = baselineRelative.startsWith('../') || isAbsolute(baselineRelative) ? '<external-baseline>' : baselineRelative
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
    commandTemplate: `node --import tsx trada/design-system/test/browser/acceptance/run.mjs --suite ${options.suite} --output "$RUN_OUTPUT" --playwright-module "$PLAYWRIGHT_MODULE"${options.apps ? ` --apps ${options.apps}` : ''}${options.baseline !== resolve(repoRoot, 'docs/ui/design-system-evidence/before-measurements.json') ? ' --baseline "$BASELINE_JSON"' : ''}${options.screenshots ? ' --screenshots' : ''}`,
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
