#!/usr/bin/env node
/** Brief, browser-free fixture smoke check. Starts and closes only owned loopback listeners. */
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Replay, freshOutput, repoRoot } from '../acceptance/runtime.mjs'

export async function main() {
  if (process.env.DATABASE_URL || !['', 'test', 'development'].includes(process.env.NODE_ENV ?? '')) {
    throw new Error('Refusing inherited database or production/staging environment')
  }
  const isolatedEnvironment = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'NODE_PATH']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]))
  process.env = { ...isolatedEnvironment, NODE_ENV: 'test' }
  const [{ startPassAuthFixture }, { startStokaFixture }, { startFolioFixture }, { runRealPermissions }] = await Promise.all([
    import('./backend-fixture.ts'), import('./stoka-fixture.ts'), import('../acceptance/folio-fixture.ts'), import('./permissions.ts'),
  ])
  const output = await freshOutput(resolve(repoRoot, '.codex-local/design-system-r1-20261023', `fixture-check-${Date.now()}-${randomBytes(4).toString('hex')}`))
  const run = new Replay(output, { screenshots: false })
  run.report.environment.headless = null
  run.report.environment.browser = 'not started: HTTP fixture check only'
  run.runCase = async (meta, execute) => {
    const result = { ...meta, checks: [], passed: false, pageErrors: [], unexpectedRequests: [] }
    run.report.cases.push(result)
    try { await execute(null, result); result.passed = true } catch (error) { result.failure = run.cleanError(error) }
    await run.save()
    return result
  }
  try {
    const stoka = await startStokaFixture(run)
    const folio = await startFolioFixture(run)
    const backend = await startPassAuthFixture(run, stoka)
    await runRealPermissions(run, backend, stoka, folio)
  } catch (error) { run.report.failure = run.cleanError(error) }
  finally {
    await run.close()
    run.report.browserClosed = true // no browser was launched
    run.report.passed = !run.report.failure && run.report.cases.length === 1 && run.report.cases[0].passed
      && run.report.cleanupErrors.length === 0
    await run.save()
  }
  console.log(JSON.stringify({ output, passed: run.report.passed, cases: run.report.cases.length,
    cleanupErrors: run.report.cleanupErrors.length }))
  if (!run.report.passed) process.exitCode = 1
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch(error => { console.error(error.message); process.exitCode = 1 })
